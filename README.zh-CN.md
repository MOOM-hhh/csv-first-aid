# CSV First Aid

[English](README.md)

在导入或分享 CSV 之前，检查空值、列数不一致、列名缺失和列名重复等常见问题。工具逐条读取记录，在本地运行，只需要 Python 3.10 或更新版本。

## 快速上手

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

用 `python -m unittest discover -s tests -v` 运行测试。

本项目采用 [MIT 许可证](LICENSE)。
