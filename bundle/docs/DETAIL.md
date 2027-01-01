# 上下文压缩（dsh-compact-tool）

给模型用的上下文压缩工具。把较早的对话楼层压缩成带楼层索引的摘要，落成 DSH 原生 checkpoint（compaction/summary + surface replace）。原文归档到文件，可撤回、可按楼层取回、可查状态。

## 工具

- `compress_context`：两步式。第一次只传 `through_floor`，返回压缩规范 `guide` 与第 1..N 层清单（不写入）；按规范写好 `overview` + 逐层 `floor_notes` 后，带上它们再调一次才写入。
- `undo_compression`：分叉式撤回——从压缩点之前的日志边界分叉出一个新会话（前缀与压缩前逐字一致，可命中旧缓存）；不重灌原文、不花 token，原会话保持压缩态。
- `extract_floors`：按楼层号从归档取回原文（只读）。
- `compression_status`：查看修订列表、生效 rev、楼层数、归档路径。

## 已知限制

- 撤回是分叉式：调用 DSH 自己的 sessionController.fork({ sessionId, atSeq: compaction/start 前一条 })——子会话日志前缀与压缩前逐字一致（可命中前缀缓存），原会话不回滚。
- 不顶掉 `ctx.compaction`：自动压缩、`/compact`、溢出恢复照旧。
- 归档目录默认在 `<DSH profile 目录>/compact-archive/`（没有 profile 环境变量时用 `~/.dsh-compact-archive`）。
- 压缩事务（compaction/start → compaction/summary → checkpoint user/message(replace) → compaction/end）由插件自实现，不依赖深导入 `@deepseek-ai/dsh-compaction-basic`。
- 设置页只有说明文字，配置项写死在默认值里（archiveDir / 保留 14 天 / 脱敏 / 内联上限 12000）。