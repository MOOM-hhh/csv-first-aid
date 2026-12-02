# CSV First Aid

[简体中文](README.zh-CN.md)

Check CSV exports for missing values, uneven rows, and missing or repeated column names before importing or sharing them. The tool runs locally with Python 3.10 or newer and reads the input one record at a time.

## Quick start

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

Run the tests with `python -m unittest discover -s tests -v`.

Released under the [MIT License](LICENSE).
