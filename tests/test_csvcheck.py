"""Exercise the CLI with input files and check its output and exit status."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "csvcheck.py"


class CSVCheckTests(unittest.TestCase):
    def run_check(self, data: bytes, *options: str) -> subprocess.CompletedProcess[str]:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "input file.csv"
            path.write_bytes(data)
            return subprocess.run(
                [sys.executable, str(SCRIPT), str(path), *options],
                capture_output=True,
                text=True,
                check=False,
            )

    def test_utf8_bom_crlf_and_quoted_comma(self) -> None:
        data = '\ufeffcity,note\r\n深圳,"east, river"\r\n'.encode("utf-8")
        result = self.run_check(data, "--json")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {
            "rows_checked": 1, "columns": 2, "issue_count": 0, "issues": [],
        })

    def test_reports_header_issues_and_uses_physical_lines(self) -> None:
        data = b'code, code ,\r\n1,"quoted\r\nvalue", \r\n2,short\r\n'
        result = self.run_check(data, "--json")
        self.assertEqual(result.returncode, 1, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["rows_checked"], 2)
        self.assertEqual(report["issue_count"], 4)
        self.assertEqual([(issue["code"], issue["line"]) for issue in report["issues"]], [
            ("duplicate_header", 1), ("blank_header", 1), ("blank_cells", 2), ("row_width", 4),
        ])
        self.assertNotIn("quoted", result.stdout)

    def test_blank_and_long_rows_count_as_width_issues(self) -> None:
        result = self.run_check(b"a,b\n\n1,2,3\n", "--json")
        self.assertEqual(result.returncode, 1, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["rows_checked"], 2)
        self.assertEqual([issue["code"] for issue in report["issues"]], ["row_width", "row_width"])

    def test_delimiters(self) -> None:
        for delimiter, data in [(";", b"a;b\n1;2\n"), ("tab", b"a\tb\n1\t2\n")]:
            with self.subTest(delimiter=delimiter):
                result = self.run_check(data, "--delimiter", delimiter, "--json")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout)["columns"], 2)

    def test_limit_preserves_total(self) -> None:
        for limit in (0, 1):
            with self.subTest(limit=limit):
                result = self.run_check(b"a,b\n1,\n,2\n", "--max-issues", str(limit), "--json")
                self.assertEqual(result.returncode, 1, result.stderr)
                report = json.loads(result.stdout)
                self.assertEqual(report["issue_count"], 2)
                self.assertEqual(len(report["issues"]), limit)

    def test_empty_file_reports_missing_header(self) -> None:
        result = self.run_check(b"", "--json")
        self.assertEqual(result.returncode, 1, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["rows_checked"], 0)
        self.assertEqual([(issue["code"], issue["line"]) for issue in report["issues"]], [("missing_header", 1)])

    def test_invalid_csv_is_an_error_at_the_record_start(self) -> None:
        result = self.run_check(b'a,b\n1,"unclosed\ncontinued\n', "--json")
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, "")
        self.assertIn("starting on line 2", result.stderr)

    def test_invalid_utf8_is_an_error(self) -> None:
        result = self.run_check(b"a,b\n1,\xff\n")
        self.assertEqual(result.returncode, 2)
        self.assertIn("UTF-8", result.stderr)

    def test_invalid_options_are_errors(self) -> None:
        for options in [("--delimiter", "::"), ("--max-issues", "-1")]:
            with self.subTest(options=options):
                result = self.run_check(b"a,b\n1,2\n", *options)
                self.assertEqual(result.returncode, 2)
                self.assertIn("error", result.stderr)
