"use strict";

function createCsvReader() {
  const separators = [",", ";", "\t", "|"];
  const previewRows = 9;
  const previewColumns = 10;
  const issuePageSize = 20;
  const issueColumnLimit = 20;
  const reportByteLimit = 64 * 1024 * 1024;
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

  function previewRecord({ line, cells }, affectedColumns = []) {
    const selected = new Set(affectedColumns.slice(0, previewColumns - 1));
    for (let column = 1; column <= cells.length && selected.size < previewColumns; column += 1) {
      selected.add(column);
    }
    const columns = Array.from(selected).sort((a, b) => a - b);
    let croppedValues = false;
    const visible = columns.map((column) => {
      const cell = cells[column - 1];
      if (cell.length <= 180) return cell;
      croppedValues = true;
      return cell.slice(0, 180).replace(/[\ud800-\udbff]$/, "") + "…";
    });
    return { line, cells: visible, columns, totalColumns: cells.length, croppedValues };
  }

  function* blankColumns(cells) {
    for (let index = 0; index < cells.length; index += 1) {
      if (!cells[index].trim()) yield index + 1;
    }
  }

  function* findings(text, separator, visitRecord) {
    const input = records(text, separator);
    const header = input.next().value;
    if (!header?.cells.length) {
      yield { issue: { line: 1, code: "missingHeader" } };
      return;
    }
    visitRecord?.(header, true);

    const names = new Map();
    for (const [index, cell] of header.cells.entries()) {
      const column = index + 1;
      const name = cell.trim();
      if (!name) {
        yield { issue: { line: header.line, code: "blankHeader", column }, row: header };
      } else if (names.has(name)) {
        yield { issue: { line: header.line, code: "duplicateHeader", first: names.get(name), column }, row: header };
      } else names.set(name, column);
    }

    const width = header.cells.length;
    for (const row of input) {
      visitRecord?.(row, false);
      if (row.cells.length !== width) {
        yield { issue: { line: row.line, code: "rowWidth", expected: width, actual: row.cells.length }, row };
        continue;
      }
      const columns = [];
      let count = 0;
      for (const column of blankColumns(row.cells)) {
        count += 1;
        if (columns.length < issueColumnLimit) columns.push(column);
      }
      if (count) yield { issue: { line: row.line, code: "blankCells", columns, count }, row };
    }
  }

  function issueDetail(issue, row) {
    if (!row) return issue;
    const affected = issue.columns ?? [issue.first, issue.column].filter(Boolean);
    return { ...issue, record: previewRecord(row, affected) };
  }

  function inspect(text, separator) {
    const report = {
      rows: 0, columns: 0, widest: 0, issueCount: 0, issueCounts: {},
      issues: [], preview: [], croppedValues: false, hasHeader: false,
    };

    function addRecord(row, isHeader) {
      if (isHeader) {
        report.hasHeader = true;
        report.columns = row.cells.length;
      } else report.rows += 1;
      report.widest = Math.max(report.widest, row.cells.length);
      if (report.preview.length < previewRows) {
        const visible = previewRecord(row);
        report.preview.push(visible);
        report.croppedValues ||= visible.croppedValues;
      }
    }

    for (const { issue, row } of findings(text, separator, addRecord)) {
      report.issueCount += 1;
      report.issueCounts[issue.code] = (report.issueCounts[issue.code] ?? 0) + 1;
      if (report.issues.length < issuePageSize) report.issues.push(issueDetail(issue, row));
    }
    return report;
  }

  function issuePage(text, separator, filter, offset) {
    const issues = [];
    let matched = 0;
    for (const { issue, row } of findings(text, separator)) {
      if (filter !== "all" && issue.code !== filter) continue;
      if (matched++ < offset) continue;
      issues.push(issueDetail(issue, row));
      if (issues.length === issuePageSize) break;
    }
    return issues;
  }

  function columnRanges(positions) {
    const ranges = [];
    let first;
    let last;
    const addRange = () => ranges.push(first === last ? String(first) : first + "–" + last);
    for (const position of positions) {
      if (first === undefined) first = position;
      else if (position !== last + 1) {
        addRange();
        first = position;
      }
      last = position;
    }
    if (first !== undefined) addRange();
    return ranges.join(", ");
  }

  function csvLine(fields) {
    return fields.map((field) => {
      const value = String(field ?? "");
      return /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
    }).join(",") + "\r\n";
  }

  function issueReport(text, separator, filter, { headings, names }) {
    const encoder = new TextEncoder();
    const chunks = [];
    let bytes = 0;
    let pending = "\uFEFF" + csvLine(headings);

    function flush() {
      const chunk = encoder.encode(pending);
      bytes += chunk.length;
      if (bytes > reportByteLimit) throw new CsvError("issueReportSize");
      chunks.push(chunk);
      pending = "";
    }

    for (const { issue, row } of findings(text, separator)) {
      if (filter !== "all" && issue.code !== filter) continue;
      let columns = issue.column;
      if (issue.code === "blankCells") columns = columnRanges(blankColumns(row.cells));
      else if (issue.code === "duplicateHeader") columns = columnRanges([issue.first, issue.column]);
      pending += csvLine([issue.line, names[issue.code], columns, issue.expected, issue.actual]);
      if (pending.length >= 64 * 1024) flush();
    }
    if (pending) flush();
    return new Blob(chunks, { type: "text/csv;charset=utf-8" });
  }

  return { CsvError, decode, guessSeparator, inspect, records, inputLimit, issuePage, issuePageSize, issueReport };
}

if (typeof module !== "undefined" && module.exports) module.exports = createCsvReader;
