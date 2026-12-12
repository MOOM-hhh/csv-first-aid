"""Exercise the browser UI and generated workbook with synthetic CSV data."""

import csv
import os
import unittest
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from zipfile import ZipFile

from openpyxl import load_workbook
from playwright.sync_api import expect, sync_playwright


WEB_ROOT = Path(__file__).resolve().parents[1] / "web"


class StaticFiles(SimpleHTTPRequestHandler):
    def log_message(self, _format, *_args):
        # Intentional file requests do not need to appear in the test log.
        pass


class BrowserSmokeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        server = ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticFiles, directory=WEB_ROOT))
        cls.addClassCleanup(server.server_close)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        cls.addClassCleanup(server.shutdown)
        cls.url = f"http://127.0.0.1:{server.server_port}/"

        playwright = sync_playwright().start()
        cls.addClassCleanup(playwright.stop)
        channel = os.environ.get("CSV_FIRST_AID_TEST_BROWSER", "chrome")
        cls.browser = playwright.chromium.launch(channel=channel)
        cls.addClassCleanup(cls.browser.close)
        print(f"Testing {channel} {cls.browser.version}", flush=True)

    def setUp(self):
        self.context = self.browser.new_context(
            locale="zh-CN", accept_downloads=True, viewport={"width": 390, "height": 844}
        )
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.page_errors = []
        self.page.on("pageerror", lambda error: self.page_errors.append(str(error)))
        response = self.page.goto(self.url)
        self.assertEqual(response.status, 200)
        expect(self.page.get_by_role("heading", name="检查 CSV 文件")).to_be_visible()

    def tearDown(self):
        self.assertEqual(self.page_errors, [])

    def choose(self, name, data):
        with self.page.expect_file_chooser() as event:
            self.page.get_by_role("button", name="选择文件").click()
        event.value.set_files({"name": name, "mimeType": "text/csv", "buffer": data})

    def download(self, expected_name):
        with self.page.expect_download() as event:
            self.page.get_by_role("button", name="下载 Excel").click()
        download = event.value
        self.assertEqual(download.suggested_filename, expected_name)
        path = download.path()
        with ZipFile(path) as archive:
            self.assertIsNone(archive.testzip(), "some workbook entries fail the ZIP checksum")
        with path.open("rb") as stream:
            return load_workbook(stream)

    def test_example_and_download_work_with_browser_offline(self):
        self.context.set_offline(True)
        self.page.get_by_role("button", name="试用示例").click()

        expect(self.page.locator("#rows")).to_have_text("3")
        expect(self.page.locator("#issue-count")).to_have_text("2")
        expect(self.page.locator("#issue-list")).to_contain_text("第 5 行")
        expect(self.page.locator("#preview-table")).to_contain_text("000128")
        self.assertTrue(self.page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"))
        workbook = self.download("example-orders.xlsx")
        self.addCleanup(workbook.close)
        table = workbook["Data"]
        self.assertEqual(table["A2"].value, "000128")
        self.assertEqual(table["C2"].value, "836123456789012345")
        self.assertIsNone(table["D4"].value)

    def test_legacy_csv_recovers_and_exports_cells_as_text(self):
        data = (
            "编号;跟踪号;日期;备注\n"
            '0000123;123456789012345678;01-02;"  <b>深圳</b> &\n第二行  "\n'
            "=1+1;000002;03-04;完成\n"
        )
        self.choose("legacy.csv", data.encode("gb18030"))
        expect(self.page.locator("#status")).to_contain_text("无法自动识别编码")
        expect(self.page.locator("#results")).to_be_hidden()
        self.page.locator("#encoding").select_option("gb18030")

        expect(self.page.locator("#format")).to_contain_text("分号")
        expect(self.page.locator("#issue-count")).to_have_text("0")
        expect(self.page.locator("#preview-table")).to_contain_text("<b>深圳</b>")
        expect(self.page.locator("#preview-table b")).to_have_count(0)
        workbook = self.download("legacy.xlsx")
        self.addCleanup(workbook.close)
        table = workbook["Data"]
        self.assertEqual(
            tuple(table.values),
            (
                ("编号", "跟踪号", "日期", "备注"),
                ("0000123", "123456789012345678", "01-02", "  <b>深圳</b> &\n第二行  "),
                ("=1+1", "000002", "03-04", "完成"),
            ),
        )
        self.assertTrue(all(cell.data_type == "s" for row in table for cell in row))

    def test_dropped_file_with_ambiguous_separator_needs_a_choice(self):
        file_drag = self.page.evaluate_handle(
            r"""() => {
                const transfer = new DataTransfer();
                transfer.items.add(new File(["a,b;c\n1,2;3\n"], "ambiguous.csv", {type: "text/csv"}));
                return transfer;
            }"""
        )
        self.addCleanup(file_drag.dispose)
        self.page.locator("#drop-zone").dispatch_event("drop", {"dataTransfer": file_drag})
        expect(self.page.locator("#status")).to_contain_text("有多种可能的分隔符")
        expect(self.page.locator("#results")).to_be_hidden()

        self.page.locator("#separator").select_option(";")
        expect(self.page.locator("#columns")).to_have_text("2")
        expect(self.page.locator("#preview-table")).to_contain_text("1,2")
        self.page.get_by_role("button", name="English").click()
        expect(self.page.get_by_role("heading", name="Check a CSV file")).to_be_visible()
        expect(self.page.get_by_role("button", name="Download Excel")).to_be_enabled()

    def test_issue_pages_expand_source_records_and_export_all_filtered_issues(self):
        self.context.set_offline(True)
        rows = ['id,note', 'first,"two\nlines"']
        rows.extend(f"batch-{index:02d}," for index in range(1, 23))
        rows.append("short")
        self.choose("batch.csv", "\n".join(rows).encode("utf-8"))
        expect(self.page.locator("#issue-count")).to_have_text("23")
        self.page.locator("#issue-filter").select_option("blankCells")
        expect(self.page.locator("#issue-summary")).to_have_text("显示第 1–20 条，共 22 条。")

        self.page.get_by_role("button", name="下一页").click()
        expect(self.page.locator("#issue-summary")).to_have_text("显示第 21–22 条，共 22 条。")
        expect(self.page.locator("#issue-list li")).to_have_count(2)
        self.page.locator("#issue-list summary").first.click()
        expect(self.page.get_by_text("batch-21", exact=True)).to_be_visible()
        expect(self.page.locator("#issue-list li").first).to_contain_text("第 24 行")

        with self.page.expect_download() as pending:
            self.page.get_by_role("button", name="下载筛选结果 CSV").click()
        self.assertEqual(pending.value.suggested_filename, "batch-issues.csv")
        with pending.value.path().open(encoding="utf-8-sig", newline="") as stream:
            filtered = list(csv.DictReader(stream))
        self.assertEqual(len(filtered), 22)
        self.assertEqual(filtered[0]["源文件行号"], "4")
        self.assertEqual(filtered[-1]["源文件行号"], "25")
        self.assertTrue(all(issue["涉及列"] == "2" for issue in filtered))

        self.page.locator("#issue-filter").select_option("all")
        expect(self.page.locator("#issue-summary")).to_have_text("显示第 1–20 条，共 23 条。")
        with self.page.expect_download() as pending:
            self.page.get_by_role("button", name="下载问题 CSV").click()
        with pending.value.path().open(encoding="utf-8-sig", newline="") as stream:
            all_issues = list(csv.DictReader(stream))
        self.assertEqual(len(all_issues), 23)
        self.assertEqual(all_issues[-1]["源文件行号"], "26")
        self.assertEqual(all_issues[-1]["应有列数"], "2")
        self.assertEqual(all_issues[-1]["实际列数"], "1")


if __name__ == "__main__":
    unittest.main(verbosity=2)
