"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const csv = require("../web/csv.js")();
const writeWorkbook = require("../web/xlsx.js")();

test("decode recognizes Unicode markers and offers a strict legacy encoding override", () => {
  const utf8 = Uint8Array.from([0xef, 0xbb, 0xbf, 0x61]);
  const utf16le = Uint8Array.from([0xff, 0xfe, 0x2d, 0x4e]);
  const utf16be = Uint8Array.from([0xfe, 0xff, 0x4e, 0x2d]);
  const gb18030 = Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4]);

  assert.deepEqual(csv.decode(utf8, "auto"), { text: "a", encoding: "utf-8" });
  assert.deepEqual(csv.decode(utf16le, "auto"), { text: "中", encoding: "utf-16le" });
  assert.deepEqual(csv.decode(utf16be, "auto"), { text: "中", encoding: "utf-16be" });
  assert.throws(() => csv.decode(gb18030, "auto"), { code: "encodingError" });
  assert.deepEqual(csv.decode(gb18030, "gb18030"), { text: "中文", encoding: "gb18030" });
  assert.throws(() => csv.decode(Uint8Array.from([0x61, 0]), "auto"), { code: "notText" });
});

test("delimiter detection uses parsed records and asks about ambiguous cases", () => {
  assert.equal(csv.guessSeparator('city;price;note\r\n深圳;12,50;"east,\r\nriver"\r\n'), ";");
  assert.equal(csv.guessSeparator("name\tvalue\r1\t2\r"), "\t");
  assert.equal(csv.guessSeparator('name|"description, count"\na|"ok, checked"'), "|");
  assert.equal(csv.guessSeparator("a,b;c\nx,y\nx,y"), ",");
  assert.equal(csv.guessSeparator("header\nv1\nv2"), ",");
  assert.throws(() => csv.guessSeparator("a,b;c\n1,2;3"), {
    code: "ambiguousSeparator", details: { choices: [",", ";"] },
  });
  assert.throws(() => csv.guessSeparator('a;"broken'), {
    code: "unclosedQuote", details: { line: 1, column: 2 },
  });
});

test("parsing preserves quoted newlines and trailing cells with physical line numbers", () => {
  const input = csv.records('id,note\r\n001,"one\r\nsecond ""quote"""\r\n\r002,', ",");
  assert.deepEqual(Array.from(input, ({ line, cells }) => ({ line, cells })), [
    { line: 1, cells: ["id", "note"] },
    { line: 2, cells: ["001", 'one\r\nsecond "quote"'] },
    { line: 4, cells: [] },
    { line: 5, cells: ["002", ""] },
  ]);
  assert.throws(() => csv.inspect('a,b\r\n1,"second\r\nline" extra\r\n', ","), {
    code: "afterQuote", details: { line: 2, column: 2 },
  });
});

test("issue details and preview are bounded while counts cover every row", () => {
  const data = 'id, id ,\r\n1,"two\r\nlines", \r\n2,short\r\n' + "3,,\r\n".repeat(25);
  const report = csv.inspect(data, ",");
  assert.equal(report.rows, 27);
  assert.equal(report.issueCount, 29);
  assert.equal(report.issues.length, 20);
  assert.equal(report.preview.length, 9);
  assert.deepEqual(report.issues.slice(0, 4).map(({ line, code }) => [line, code]), [
    [1, "duplicateHeader"], [1, "blankHeader"], [2, "blankCells"], [4, "rowWidth"],
  ]);
  assert.deepEqual(csv.inspect("\n1,2", ",").issues, [{ line: 1, code: "missingHeader" }]);
});

async function storedZipEntries(blob) {
  const zip = Buffer.from(await blob.arrayBuffer());
  const entries = new Map();
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const length = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extra = zip.readUInt16LE(offset + 28);
    const start = offset + 30 + nameLength + extra;
    const name = zip.toString("utf8", offset + 30, offset + 30 + nameLength);
    entries.set(name, zip.toString("utf8", start, start + length));
    offset = start + length;
  }
  assert.equal(zip.readUInt32LE(offset), 0x02014b50);
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  return entries;
}

test("Excel export retains text values, source order, and XML-sensitive characters", async () => {
  const data = 'id;tracking;date;note\r\n00123;123456789012345678;01-02;"<a>&\r\n _x0041_ "\r\n=1+1;;\r\n';
  const blob = writeWorkbook(csv.records(data, ";"));
  assert.equal(blob.type, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  const entries = await storedZipEntries(blob);
  assert.deepEqual([...entries.keys()], [
    "[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/worksheets/sheet1.xml",
  ]);
  const sheet = entries.get("xl/worksheets/sheet1.xml");
  assert.match(sheet, /r="A2" t="inlineStr"><is><t xml:space="preserve">00123<\/t>/);
  assert.match(sheet, /r="B2" t="inlineStr"><is><t xml:space="preserve">123456789012345678<\/t>/);
  assert.match(sheet, /r="C2" t="inlineStr"><is><t xml:space="preserve">01-02<\/t>/);
  assert.match(sheet, /&lt;a&gt;&amp;_x000D_\n _x005F_x0041_ <\/t>/);
  assert.match(sheet, /r="A3" t="inlineStr"><is><t xml:space="preserve">=1\+1<\/t>/);
  assert.match(sheet, /<c r="C3"\/>/);
  assert.doesNotMatch(sheet, /<f[ >]/);
});

test("export refuses Excel limits with the source record location", () => {
  const header = { line: 1, cells: ["id"] };
  assert.throws(() => writeWorkbook([header, { line: 3, cells: ["z".repeat(32768)] }]), {
    code: "workbookCellLength", details: { line: 3, column: 1 },
  });
  assert.throws(() => writeWorkbook([header, { line: 5, cells: ["\r\n".repeat(254)] }]), {
    code: "workbookCellLines", details: { line: 5, column: 1 },
  });
  assert.throws(() => writeWorkbook([header, { line: 2, cells: Array(16385).fill("") }]), {
    code: "workbookColumns", details: { line: 2 },
  });
});
