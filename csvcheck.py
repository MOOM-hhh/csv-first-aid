"""Check a headered CSV file without modifying it."""

import argparse
import csv
import json
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import TextIO


@dataclass(frozen=True)
class Issue:
    line: int
    code: str
    message: str


@dataclass
class Report:
    max_issues: int
    rows_checked: int = 0
    columns: int = 0
    issue_count: int = 0
    issues: list[Issue] = field(default_factory=list)

    def add(self, line: int, code: str, message: str) -> None:
        self.issue_count += 1
        if len(self.issues) < self.max_issues:
            self.issues.append(Issue(line, code, message))


class InvalidCSV(ValueError):
    """The CSV reader could not parse a record."""


def check_csv(stream: TextIO, delimiter: str, max_issues: int) -> Report:
    reader = csv.reader(stream, delimiter=delimiter, strict=True)
    report = Report(max_issues)
    line = 1
    try:
        header = next(reader, None)
        if not header:
            report.add(line, "missing_header", "The first record must contain column names.")
            return report

        report.columns = len(header)
        first_columns: dict[str, int] = {}
        for column, value in enumerate(header, start=1):
            name = value.strip()
            if not name:
                report.add(line, "blank_header", f"Column {column} has no name.")
            elif name in first_columns:
                first = first_columns[name]
                report.add(line, "duplicate_header", f"Columns {first} and {column} share a name.")
            else:
                first_columns[name] = column

        while True:
            line = reader.line_num + 1
            row = next(reader, None)
            if row is None:
                break

            report.rows_checked += 1
            if len(row) != report.columns:
                report.add(line, "row_width", f"Expected {report.columns} columns, found {len(row)}.")
                continue

            blank_columns = [str(column) for column, value in enumerate(row, start=1) if not value.strip()]
            if blank_columns:
                columns = ", ".join(blank_columns)
                report.add(line, "blank_cells", f"Blank values in columns {columns}.")
    except csv.Error as error:
        raise InvalidCSV(f"Could not parse the record starting on line {line}. {error}") from error

    return report


def parse_delimiter(value: str) -> str:
    if value == "tab":
        return "\t"
    if len(value) != 1 or value in '\r\n\x00"':
        raise argparse.ArgumentTypeError("use one delimiter character or 'tab'")
    return value


def parse_limit(value: str) -> int:
    try:
        limit = int(value)
    except ValueError as error:
        raise argparse.ArgumentTypeError("use a non-negative integer") from error
    if limit < 0:
        raise argparse.ArgumentTypeError("use a non-negative integer")
    return limit


def print_report(report: Report, as_json: bool) -> None:
    if as_json:
        print(json.dumps({
            "rows_checked": report.rows_checked,
            "columns": report.columns,
            "issue_count": report.issue_count,
            "issues": [asdict(issue) for issue in report.issues],
        }, indent=2))
        return

    for issue in report.issues:
        print(f"Line {issue.line} [{issue.code}] {issue.message}")
    hidden = report.issue_count - len(report.issues)
    if hidden:
        print(f"Additional issues omitted: {hidden}")
    print(f"Checked {report.rows_checked} data rows and {report.columns} columns. Issues: {report.issue_count}.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Find common problems in a headered UTF-8 CSV file.")
    parser.add_argument("file", type=Path, help="CSV file to check")
    parser.add_argument("--delimiter", default=",", type=parse_delimiter, help="field separator, or 'tab' (default: comma)")
    parser.add_argument("--json", action="store_true", help="print a JSON report")
    parser.add_argument("--max-issues", default=20, type=parse_limit, help="limit reported details, or use 0 for counts only (default: 20)")
    args = parser.parse_args()

    try:
        with args.file.open(encoding="utf-8-sig", newline="") as stream:
            report = check_csv(stream, args.delimiter, args.max_issues)
    except UnicodeDecodeError:
        print("Could not decode the file as UTF-8.", file=sys.stderr)
        return 2
    except (InvalidCSV, OSError) as error:
        print(error, file=sys.stderr)
        return 2

    print_report(report, args.json)
    return 1 if report.issue_count else 0


if __name__ == "__main__":
    sys.exit(main())
