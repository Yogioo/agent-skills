---
name: xlsx-cell-diff
description: xlsx 显示值 diff 与 overlay 合并。触发：源配置表格比对、xlsx 合并冲突、提交里有xlsx修改
---

# xlsx 显示值 diff

通过已安装的 `agent-tools` 运行本 CLI。按 **显示值** 比对、overlay **源配置**
工作簿；共享字符串下标、XML 前缀、used-range、列宽、主题不算变更。表格比对走
本 CLI，不走 GUI merger。

## 路由

**何时用：** 需要判断哪些工作簿有显示值变化、生成单元格级 diff / 三路冲突报告、
或把变更 overlay 到 local 模板。

**不要用：** 导表本身、GUI 合并、或把整份报告读进对话。

动词：`status`（哪些工作簿有变化）、`diff`（单元格级）、`conflicts`（三路只读）、
`merge`（叠到 local 模板）。输入三选一：`--left/--right`、`--commit`/`--range`、
或工作区对 HEAD。需要脚本化后续步骤时加 `--json`。

```powershell
Set-Location <repo>
agent-tools xlsx-cell-diff status
agent-tools xlsx-cell-diff diff --commit <sha> [--json]
agent-tools xlsx-cell-diff merge ... --resolve take-local|take-remote|<json>
```

`merge` 写成功、冲突（退出码 `4`）或结构拒绝（退出码 `5`）；仍有冲突或
行/列删除、sheet 增删、表头形状变化时不写目标文件。**行/列新增**（只有远端有、
base 没有）默认自动写：新行追加到表尾（样式抄上一数据行）、新列追加到最右（`<col>` 抄邻列，
`##var`/`##type`/`##` 表头一起带）。不想要就加 `--no-append`（退回退出码 `5`，只报不写）。
用户点名的一格交给 `officecli set <xlsx> <ref> --prop value="..."`。改过源配置后提醒人跑
仓库既有导表（DigitDoor：`LubanData/gen.bat`）；本 CLI 不导表。

`merge` 写完会回读自检：命中格等于期望值、其余格与 local 逐格一致，任何一条不成立就以
退出码 `5` 拒绝并且不留半个文件（先写 `*.tmp-<pid>` 再 rename）。

`--json` 的载荷超过 `--limit`（默认 16000 字节）时，stdout 只给一个指针
`{"spilled":true,"path":"...","bytes":N}`，真载荷在那个文件里——脚本要先跟这个指针再解析，
不要把 stdout 当载荷。文本模式同理（`Report too large; wrote <path>`）。

## 行身份（报告里的 `row` 是什么）

- 优先 `##var` 里的 `id` 列；没有就取标签列之后的**第一个字段**（Luban 主键约定，
  如 `DoorId`/`EnemyId`）。
- 该列有重复值（多行共键、或根本不是 key）就退回**行号** `R12`，并在 `--json` 的
  `warnings` 和文本输出的 `注意：` 行里说明。看到 `row` 是 `R12` 就别当业务 key 用。
- 无 Luban 表头（`##var`）的 sheet 一律行号对齐。

先安装本地 toolkit（`npm install -g <repo-or-tarball>`），再确认
`agent-tools xlsx-cell-diff --help` 的 flags 与退出码。
