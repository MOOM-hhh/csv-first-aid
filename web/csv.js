"use strict";

function createCsvReader() {
  const separators = [",", ";", "\t", "|"];
  const previewRows = 9;
  const previewColumns = 10;
  const detailLimit = 20;
  const sampleRecords = 20;
  const inputLimit = 10 * 1024 * 1024;

  class CsvError extends Error {
    constructor(code, details = {}) {
      super(code);
      this.code = code;
      this.details = details;
    }
  }

  function decode(buffer, selectedEncoding) {
    const bytes = new Uint8Array(buffer);
    let encoding = selectedEncoding;
    if (encoding === "auto") {
      if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = "utf-16le";
      else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = "utf-16be";
      else encoding = "utf-8";
    }

    let text;
    try {
      text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      throw new CsvError("encodingError", { encoding: selectedEncoding });
    }
    if (text.includes("\0")) throw new CsvError("notText");
    return { text, encoding };
  }

  function newlineWidth(text, offset) {
    if (text[offset] === "\r") return text[offset + 1] === "\n" ? 2 : 1;
    return text[offset] === "\n" ? 1 : 0;
  }

  function* records(text, separator) {
    let offset = 0;
    let line = 1;

    while (offset < text.length) {
      const startLine = line;
      const cells = [];
      let quotedFields = 0;
      const blankLine = newlineWidth(text, offset);
      if (blankLine) {
        offset += blankLine;
        line += 1;
        yield { line: startLine, cells, quotedFields };
        continue;
      }

      while (true) {
        if (text[offset] === '"') {
          const start = ++offset;
          while (offset < text.length) {
            if (text[offset] === '"') {
              if (text[offset + 1] !== '"') break;
              offset += 2;
            } else {
              const width = newlineWidth(text, offset);
              if (width) line += 1;
              offset += width || 1;
            }
          }
          if (offset === text.length) {
            throw new CsvError("unclosedQuote", { line: startLine, column: cells.length + 1 });
          }
          const value = text.slice(start, offset).replace(/""/g, '"');
          offset += 1;
          if (offset < text.length && text[offset] !== separator && !newlineWidth(text, offset)) {
            throw new CsvError("afterQuote", { line: startLine, column: cells.length + 1 });
          }
          cells.push(value);
          quotedFields += 1;
        } else {
          const start = offset;
          while (offset < text.length && text[offset] !== separator && !newlineWidth(text, offset)) offset += 1;
          cells.push(text.slice(start, offset));
        }

        if (text[offset] !== separator) break;
        offset += 1;
      }

      const width = newlineWidth(text, offset);
      if (width) {
        offset += width;
        line += 1;
      }
      yield { line: startLine, cells, quotedFields };
    }
  }

  function guessSeparator(text) {
    const candidates = [];
    let headerError;

    for (const separator of separators) {
      const input = records(text, separator);
      let header;
      let sampled = 0;
      let matching = 0;
      let quotedFields = 0;
      try {
        header = input.next().value;
        if (!header || header.cells.length < 2) continue;
        quotedFields = header.quotedFields;
        for (let i = 0; i < sampleRecords; i += 1) {
          const row = input.next().value;
          if (!row) break;
          if (!row.cells.length) continue;
          sampled += 1;
          if (row.cells.length === header.cells.length) {
            matching += 1;
            quotedFields += row.quotedFields;
          }
        }
      } catch (error) {
        if (!(error instanceof CsvError)) throw error;
        if (!header) {
          if (error.details.column > 1) headerError ??= error;
          continue;
        }
        sampled += 1;
      }
      candidates.push({ separator, score: sampled ? matching / sampled : 0, quotedFields });
    }

    if (!candidates.length) {
      if (headerError) throw headerError;
      return ",";
    }
    const best = Math.max(...candidates.map(({ score }) => score));
    const consistent = candidates.filter(({ score }) => score === best);
    const mostQuoted = Math.max(...consistent.map(({ quotedFields }) => quotedFields));
    const choices = consistent.filter(({ quotedFields }) => quotedFields === mostQuoted).map(({ separator }) => separator);
    if (choices.length > 1) throw new CsvError("ambiguousSeparator", { choices });
    return choices[0];
  }

  function inspect(text, separator) {
    const input = records(text, separator);
    const header = input.next().value;
    const report = {
      rows: 0, columns: header?.cells.length ?? 0, widest: 0, issueCount: 0,
      issues: [], preview: [], croppedValues: false, hasHeader: Boolean(header?.cells.length),
    };

    function addIssue(issue) {
      report.issueCount += 1;
      if (report.issues.length < detailLimit) report.issues.push(issue);
    }

    function addPreview({ line, cells }) {
      report.widest = Math.max(report.widest, cells.length);
      if (report.preview.length >= previewRows) return;
      const visible = cells.slice(0, previewColumns).map((cell) => {
        if (cell.length <= 180) return cell;
        report.croppedValues = true;
        return cell.slice(0, 180).replace(/[\ud800-\udbff]$/, "") + "…";
      });
      report.preview.push({ line, cells: visible });
    }

    if (!report.hasHeader) {
      addIssue({ line: 1, code: "missingHeader" });
      return report;
    }
    addPreview(header);

    const names = new Map();
    header.cells.forEach((cell, index) => {
      const name = cell.trim();
      const column = index + 1;
      if (!name) addIssue({ line: 1, code: "blankHeader", column });
      else if (names.has(name)) addIssue({ line: 1, code: "duplicateHeader", first: names.get(name), column });
      else names.set(name, column);
    });

    for (const row of input) {
      report.rows += 1;
      addPreview(row);
      if (row.cells.length !== report.columns) {
        addIssue({ line: row.line, code: "rowWidth", expected: report.columns, actual: row.cells.length });
        continue;
      }
      const blank = [];
      let blankCount = 0;
      row.cells.forEach((cell, index) => {
        if (cell.trim()) return;
        blankCount += 1;
        if (blank.length < detailLimit) blank.push(index + 1);
      });
      if (blankCount) {
        addIssue({ line: row.line, code: "blankCells", columns: blank, count: blankCount });
      }
    }
    return report;
  }

  return { CsvError, decode, guessSeparator, inspect, records, inputLimit };
}

if (typeof module !== "undefined" && module.exports) module.exports = createCsvReader;
