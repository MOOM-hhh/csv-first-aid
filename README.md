# CSV First Aid

[简体中文](README.zh-CN.md)

Check CSV exports for missing values, uneven rows, and missing or repeated column names before importing or sharing them.

## Open in a browser

1. Use **Code → Download ZIP** on GitHub and extract the archive.
2. Open `web/index.html` in a current browser, then choose or drop a CSV or TSV. You can also try the built-in example.
3. Check the preview and issue line numbers. Use **Download Excel** to save the result as an `.xlsx` file.

Under **Issues**, filter by issue type and page through the results. Expand a line to see a preview of its source record. **Download issue CSV** saves all issues, or all matches when a type is selected. The report contains source line numbers, issue types, affected columns, and column counts. Reports use UTF-8 with a byte order mark and can be up to 64 MiB.

The browser version runs offline. It detects common separators and reads UTF-8 and UTF-16 with a byte order mark automatically. If the preview looks wrong, select the separator or encoding manually. GB18030/GBK, Big5, Shift_JIS, and Windows-1252 are available.

Excel receives each nonempty cell as text. This retains leading zeros, long IDs, dates as written, and values that look like formulas. Rows and cells are kept in their source order. The browser accepts files up to 10 MiB. Export also follows [Excel’s worksheet limits](https://support.microsoft.com/en-us/excel/excel-specifications-and-limits) and has a 64 MiB worksheet size limit.

## Command line

The command-line checker runs locally with Python 3.10 or newer and reads the input one record at a time.

```sh
git clone https://github.com/MOOM-hhh/csv-first-aid.git
cd csv-first-aid
python csvcheck.py examples/orders.csv
```

The example contains a blank region and an order with a missing column.

```text
Line 3 [blank_cells] Blank values in columns 2.
Line 4 [row_width] Expected 3 columns, found 2.
Checked 4 data rows and 3 columns. Issues: 2.
```

## Check your own file

```sh
python csvcheck.py export.csv
python csvcheck.py export.csv --delimiter ';'
python csvcheck.py export.tsv --delimiter tab --json --max-issues 10
```

- Save the input as UTF-8 with column names in the first record. A UTF-8 byte order mark and quoted multiline fields are supported.
- The checker trims whitespace when looking for blank values and repeated column names. Column names are compared case-sensitively.
- The report uses one-based physical line and column numbers. For multiline records, the line number points to the start of the record.
- Each data record with the wrong number of columns gets one issue. Each correctly sized record with blank cells gets one issue listing the affected columns.
- `--max-issues` limits how many details are printed while preserving the total count. The default is 20. Use `0` for a count-only report.

| Exit code | Result |
| --- | --- |
| `0` | The file passed the checks. |
| `1` | The report contains data quality issues. |
| `2` | An argument, file, encoding, or CSV parsing error occurred. Error details go to standard error. |

Run the command-line tests with `python -m unittest discover -s tests -v` and the browser logic tests with `node --test tests/test_browser.cjs` (Node.js 18+).

The browser smoke tests use an installed copy of Chrome and a loopback server. Install the test dependencies with `python -m pip install -r tests/requirements-browser.txt`, then run `python tests/browser_smoke.py`. Set `CSV_FIRST_AID_TEST_BROWSER` to `msedge` to test in Microsoft Edge.

Released under the [MIT License](LICENSE).
