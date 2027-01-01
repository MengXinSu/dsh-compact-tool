# dsh-compact-tool · DSH 自主压缩工具

给 DeepSeek Harness（DSH）用的上下文压缩插件：模型自己写摘要，落成 DSH 原生 checkpoint；原文归档到文件，可撤回、可按楼层取回、可查状态。带会话面板卡片与设置页。

> 设计取舍见 [docs/DESIGN.md](docs/DESIGN.md)。

## 工具（模型侧）

| 工具 | 作用 |
|---|---|
| `compress_context` | 两步式压缩。第一次只传 `through_floor`（不写入），返回压缩规范 `guide` 与第 1..N 层清单；按规范写好 `overview` + 逐层 `floor_notes` 后再调一次才写入。 |
| `undo_compression` | 分叉式撤回：从压缩点之前的日志边界分叉出一个新会话（前缀与压缩前逐字一致，可命中前缀缓存）；不重灌原文，原会话保持压缩态。 |
| `extract_floors` | 按楼层号从归档取回原文（只读，不改上下文）。 |
| `compression_status` | 查看修订列表、生效 rev、楼层数、归档路径。 |

## UI

- 会话面板「上下文压缩」卡片：默认一行状态（生效 rev / 已压楼层 / 节点数 / token），点开看原文归档路径、摘要正文、楼层索引、修订历史。
- 设置页：工具说明、默认配置、归档位置。

## 安装

把 `bundle/` 目录作为本地插件安装到 DSH profile（Plugins → Add plugin 选择目录）。依赖 `zod`（见 `bundle/package.json`）。

## 说明与限制

- 压缩事务（compaction/start → compaction/summary → checkpoint user/message(replace) → compaction/end）由插件自实现，不依赖深导入 `@deepseek-ai/dsh-compaction-basic`。
- 撤回是分叉式（调用 DSH 自己的 `sessionController.fork`）：子会话 = 压缩前状态，原会话不回滚。
- 不顶掉 `ctx.compaction`：自动压缩、`/compact`、溢出恢复照旧。
- 归档默认 `<DSH profile 目录>/compact-archive/`，否则 `~/.dsh-compact-archive/`；可用环境变量 `DSH_COMPACT_ARCHIVE_DIR` 指定。
- 设置页目前只有说明文字，配置项写在默认值里。

## 许可

MIT
