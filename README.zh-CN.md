# CSV First Aid

[English](README.md)

在导入或分享 CSV 之前，检查空值、列数不一致、列名缺失和列名重复等常见问题。

## 用浏览器检查

1. 在 GitHub 点击 **Code → Download ZIP** 下载并解压仓库。
2. 用最新版浏览器打开 `web/index.html`，选择或拖入 CSV、TSV 文件，也可以先试用内置示例。
3. 查看表格预览和问题行号。点击**下载 Excel**，可将表格保存为 `.xlsx` 文件。

在**发现的问题**中，可以按类型筛选、翻页，并点开行号预览对应的原始记录。选择**全部问题**可下载完整问题清单，选中某一类型则可下载该类型的全部结果。清单包含源文件行号、问题类型、涉及列和列数，使用带 BOM 的 UTF-8 CSV 格式，最大为 64 MiB。

浏览器版可离线运行。它会自动识别常见分隔符和 UTF-8、带字节顺序标记的 UTF-16。如果预览显示乱码或错列，可以手动选择编码或分隔符。可选编码包括 GB18030/GBK、Big5、Shift_JIS 和 Windows-1252。

导出时，每个非空单元格都按文本保存，保留编号前面的零、长数字、日期原文和形似公式的内容。行列保持原有顺序。浏览器版接收最大 10 MiB 的文件，导出遵循 [Excel 的工作表限制](https://support.microsoft.com/en-us/excel/excel-specifications-and-limits)，工作表体积上限为 64 MiB。

## 命令行用法

命令行版在本地逐条读取记录，需要 Python 3.10 或更新版本。

```sh
git clone https://github.com/MOOM-hhh/csv-first-aid.git
cd csv-first-aid
python csvcheck.py examples/orders.csv
```

示例文件里有一条订单的地区为空，另一条订单少了一列。

```text
Line 3 [blank_cells] Blank values in columns 2.
Line 4 [row_width] Expected 3 columns, found 2.
Checked 4 data rows and 3 columns. Issues: 2.
```

## 检查自己的文件

```sh
python csvcheck.py export.csv
python csvcheck.py export.csv --delimiter ';'
python csvcheck.py export.tsv --delimiter tab --json --max-issues 10
```

- 将文件保存为 UTF-8，并把列名放在第一条记录。支持带 BOM 的 UTF-8 文件，以及用引号包裹的跨行字段。
- 检查空值和重复列名时会去除字段两端的空白。比较列名时区分大小写。
- 行号和列号从 1 开始。跨行记录报告其在源文件中的起始行号。
- 列数不一致的记录报告一条问题。列数正确且包含空值的记录也报告一条，并标出所有空值所在的列。
- `--max-issues` 控制显示的问题详情数，总计仍然包含所有问题。默认显示 20 条，设为 `0` 时只显示统计。

| 退出码 | 含义 |
| --- | --- |
| `0` | 文件通过检查。 |
| `1` | 报告中有数据质量问题。 |
| `2` | 参数、文件读取、编码或 CSV 解析失败。错误详情输出到标准错误。 |

运行 `python -m unittest discover -s tests -v` 可验证命令行功能，运行 `node --test tests/test_browser.cjs` 可验证浏览器版逻辑（需要 Node.js 18 或更新版本）。

端到端测试使用已安装的 Chrome 和本机测试服务器。先运行 `python -m pip install -r tests/requirements-browser.txt` 安装测试依赖，再运行 `python tests/browser_smoke.py`。将环境变量 `CSV_FIRST_AID_TEST_BROWSER` 设为 `msedge` 即可改用 Microsoft Edge。

本项目采用 [MIT 许可证](LICENSE)。
