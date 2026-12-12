"use strict";

function createWorkbookWriter() {
  const encoder = new TextEncoder();
  const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const officeRels = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const packageRels = "http://schemas.openxmlformats.org/package/2006/relationships";
  const contentType = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const xmlHeader = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const maxRows = 1048576;
  const maxColumns = 16384;
  const maxCellLength = 32767;
  const maxLineBreaks = 253;
  const xmlByteLimit = 64 * 1024 * 1024;
  const xmlChunkSize = 64 * 1024;

  class WorkbookError extends Error {
    constructor(code, details = {}) {
      super(code);
      this.code = code;
      this.details = details;
    }
  }

  function cellText(value) {
    // SpreadsheetML also escapes carriage returns and literal _xHHHH_ sequences.
    return value.replace(/_(?=x[0-9a-fA-F]{4}_)/g, "_x005F_")
      .replace(/[&<>\u0000-\u0008\u000b-\u001f\ufffe\uffff]/g, (character) => {
        if (character === "&") return "&amp;";
        if (character === "<") return "&lt;";
        if (character === ">") return "&gt;";
        return `_x${character.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}_`;
      });
  }

  function columnName(index) {
    let letters = "";
    for (let column = index + 1; column > 0; column = Math.floor((column - 1) / 26)) {
      letters = String.fromCharCode(65 + ((column - 1) % 26)) + letters;
    }
    return letters;
  }

  function worksheet(records) {
    const chunks = [];
    const columns = [];
    let bytes = 0;
    let xml = `${xmlHeader}<worksheet xmlns="${spreadsheet}"><sheetData>`;
    let row = 0;

    function flush() {
      const chunk = encoder.encode(xml);
      bytes += chunk.length;
      if (bytes > xmlByteLimit) throw new WorkbookError("workbookSize");
      chunks.push(chunk);
      xml = "";
    }

    function append(fragment) {
      xml += fragment;
      if (xml.length >= xmlChunkSize) flush();
    }

    for (const { line, cells } of records) {
      row += 1;
      if (row > maxRows) throw new WorkbookError("workbookRows", { line });
      if (cells.length > maxColumns) throw new WorkbookError("workbookColumns", { line });
      for (let index = columns.length; index < cells.length; index += 1) columns.push(columnName(index));

      append(`<row r="${row}">`);
      if (!cells.length) append(`<c r="A${row}"/>`);
      cells.forEach((value, index) => {
        const details = { line, column: index + 1 };
        if (value.length > maxCellLength) throw new WorkbookError("workbookCellLength", details);
        if (value.length > maxLineBreaks && (value.match(/\r\n|[\r\n]/g)?.length ?? 0) > maxLineBreaks) {
          throw new WorkbookError("workbookCellLines", details);
        }
        const address = `${columns[index]}${row}`;
        if (value === "") append(`<c r="${address}"/>`);
        else append(`<c r="${address}" t="inlineStr"><is><t xml:space="preserve">${cellText(value)}</t></is></c>`);
      });
      append("</row>");
    }
    append("</sheetData></worksheet>");
    if (xml) flush();
    return chunks;
  }

  const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    return value;
  });

  function crc32(chunks) {
    let checksum = 0xffffffff;
    for (const chunk of chunks) {
      for (const byte of chunk) checksum = crcTable[(checksum ^ byte) & 255] ^ (checksum >>> 8);
    }
    return (checksum ^ 0xffffffff) >>> 0;
  }

  // Each part is stored without compression. Sizes are bounded well below ZIP32 limits.
  function zip(parts) {
    const files = [];
    const directory = [];
    let offset = 0;
    let directorySize = 0;

    for (const [path, chunks] of parts) {
      const name = encoder.encode(path);
      const size = chunks.reduce((total, chunk) => total + chunk.length, 0);
      const checksum = crc32(chunks);

      const localHeader = new Uint8Array(30 + name.length);
      const local = new DataView(localHeader.buffer);
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(12, 0x21, true); // DOS date, 1980-01-01.
      local.setUint32(14, checksum, true);
      local.setUint32(18, size, true);
      local.setUint32(22, size, true);
      local.setUint16(26, name.length, true);
      localHeader.set(name, 30);

      const directoryHeader = new Uint8Array(46 + name.length);
      const entry = new DataView(directoryHeader.buffer);
      entry.setUint32(0, 0x02014b50, true);
      entry.setUint16(4, 20, true);
      entry.setUint16(6, 20, true);
      entry.setUint16(14, 0x21, true);
      entry.setUint32(16, checksum, true);
      entry.setUint32(20, size, true);
      entry.setUint32(24, size, true);
      entry.setUint16(28, name.length, true);
      entry.setUint32(42, offset, true);
      directoryHeader.set(name, 46);

      files.push(localHeader, ...chunks);
      directory.push(directoryHeader);
      offset += localHeader.length + size;
      directorySize += directoryHeader.length;
    }

    const endRecord = new Uint8Array(22);
    const end = new DataView(endRecord.buffer);
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, parts.length, true);
    end.setUint16(10, parts.length, true);
    end.setUint32(12, directorySize, true);
    end.setUint32(16, offset, true);
    return new Blob([...files, ...directory, endRecord], { type: `${contentType}.sheet` });
  }

  return function writeWorkbook(records) {
    const xml = (body) => [encoder.encode(xmlHeader + body)];
    return zip([
      ["[Content_Types].xml", xml(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/>
        <Override PartName="/xl/workbook.xml" ContentType="${contentType}.sheet.main+xml"/>
        <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${contentType}.worksheet+xml"/>
      </Types>`)],
      ["_rels/.rels", xml(`<Relationships xmlns="${packageRels}">
        <Relationship Id="rId1" Type="${officeRels}/officeDocument" Target="xl/workbook.xml"/>
      </Relationships>`)],
      ["xl/workbook.xml", xml(`<workbook xmlns="${spreadsheet}" xmlns:r="${officeRels}">
        <sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets>
      </workbook>`)],
      ["xl/_rels/workbook.xml.rels", xml(`<Relationships xmlns="${packageRels}">
        <Relationship Id="rId1" Type="${officeRels}/worksheet" Target="worksheets/sheet1.xml"/>
      </Relationships>`)],
      ["xl/worksheets/sheet1.xml", worksheet(records)],
    ]);
  };
}

if (typeof module !== "undefined" && module.exports) module.exports = createWorkbookWriter;
