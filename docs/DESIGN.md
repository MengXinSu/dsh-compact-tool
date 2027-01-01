> 历史设计稿，记录设计取舍；probes/ 与 ref/ 未随仓库发布。

# DSH 自主压缩工具 · 设计稿 v3

> 2027-01-01。在 v2（`DESIGN.md`）基础上，合并 GitHub `MengXinSu/operit-context-compressor` v0.5.0 的完整设计，并用上 DSH 全开放的宿主 API（原生压缩事务、sessionQuery、sessionProjections、Client UI 插槽）。
> 状态：**已落地（2027-01-01）**——实现与设计稿的偏差见 §9。事实依据：v2 §3 + `ref/VERIFIED-API.md` + `ref/UNDO-FEASIBILITY.md` + `ref/ARCHIVE-FEASIBILITY.md` + `probes/FINDINGS-P1-P5.md`（均按 44.11.5，已用 cordis_inspect 复核服务在运行期存在）。

## 设计拍板（2027-01-01）

- **形状：一个工具、两次调用（2027-01-01 二次确认）**。第一次 `compress_context({through_floor})` 只读，返回 guide（压缩规范）+ 第 1..N 层清单；模型按规范写好 `overview` + 逐层 `floor_notes` 后，第二次带上它们才写入。guide 随第一次调用按需返回，不常驻工具描述。§2.1 的两步式恢复有效（同为一个工具的两次调用）。
- **撤回：副本式恢复 + extract 只读**。undo_compression 把归档原文 append 回 surface 并 replace 掉 checkpoint 单节点；extract_floors 只返回原文、不动 surface。
- **UI：全做**（会话面板 section + 设置页 + conversation.chat.node 摘要卡片）。但**先明确需求再开干**。
- 其余默认：工具名 `compress_context`（Operit 同名，备选 `compact_context`）；带 `/compress` 命令；取回按楼层号。

## 0. 一句话

模型自己写摘要（不调第二次模型）→ 经自实现的压缩事务（复刻 `compactSurfaceRegion`）落成 DSH 原生 checkpoint → 被压原文归档成文件 → 可撤回（副本式恢复）、可按楼层取回、可查状态 → 有会话面板和设置页 UI。

## 1. 相对 Operit 版，DSH 版多出来的东西

| 能力 | Operit v0.5.0 | DSH v3 |
|---|---|---|
| 压缩落地 | 发送前钩子替换 preparedHistory，只在当次生效，不进聊天界面 | `compactSurfaceRegion` 真实事务（compaction/start → compaction/summary → checkpoint user/message → compaction/end），持久化、可重放 |
| UI | 摘要不进聊天界面，只有发送前替换 | 原生 checkpoint 可被 DSH 识别（`compactCheckpointSource`）；再加会话面板 section、设置页、可选 chat node 卡片 |
| 状态来源 | 插件自己写 compression_state.json | session log 是唯一事实源；`sessionProjections` 从事件 fold（`wire.view` 给客户端），插件 JSON 只作派生缓存 |
| 原文 | 插件自己存 retrieval/*.txt | durable log 完整（`readSession` / `readEvent` / `listEvents` / `traceEvent`），归档文件是额外副本，便于读/导出/防 pruner |
| 计价 | 字符估算 | `ctx.tokenMeter.measure(session)`（route-priced）+ `estimateMessage` |
| 人机命令 | 无 | `ctx.commands.register`（`/compress`） |
| 并发锁 | 插件 withStateLock | 宿主 compaction 锁（compaction/start…end）+ `assertNoActiveCompaction` |

## 2. 工具（模型侧，4 个）

### 2.1 `compress_context` —— 两步式

参数：`through_floor: int`（必填）、`overview?: string`、`floor_notes?: Array<{floor, about, key, body}>`、`extra_requirements?: string`。

- **第一步**（只传 `through_floor`）：不写入。返回 `guide`（压缩规范：overview 骨架 + floor_notes 要求）与 `floors`（第 1..through_floor 层的清单 `[{floor, user_preview, message_count}]`）。
- **第二步**（带上 `overview` + `floor_notes`）：校验 → 归档 → `compactSurfaceRegion` 写入 → 返回账本（压掉多少节点/token、替换文本 token、净省、保留尾部、归档路径、rev）。

校验：`floor_notes` 严格覆盖 1..through_floor 且 `body` 非空；`through_floor` 必须小于当前上下文楼层数（当前轮永不压）；锚点指纹 + 逐层 floorSig 对得上；读取不完整直接拒绝。

写入后的摘要文本（沿用 Operit 的渲染结构）：

```
【上下文压缩摘要｜rev {rev}｜已压缩第 1–{N} 层】
{overview}

楼层索引：
- 第 1 层：{about}｜{key}
...

楼层正文：
### 第 1 层 · {about}
{body}
...

（第 1–{N} 层原文已移出上下文；需要原文可调用 extract_floors 按楼层提取）
```

overview 的默认骨架用 v2 的 9 节（含 `Lost Detail & Where To Recover`），因为 DSH 的会话以技术工作为主；`extra_requirements` 追加在规范之后，不改骨架。

### 2.2 `undo_compression({steps?})`

DSH 没有宿主级逆操作（UNDO-FEASIBILITY 第 1 节：SurfaceOp 只有 append / replace，replace 是一段换成一个节点）。所以「撤回」= 副本式恢复（R1）：

- 把该 rev 归档的原文作为新的 `user/message` append 回 surface；
- 用一条 `replace` 覆盖掉对应 checkpoint 单节点（可选，默认做）；
- 弹出修订栈（steps 默认 1）。

返回值里必须写人话提醒：原文会重新计入上下文（省下的 token 烧回来）；可能触发自动压缩；UI 会出现一条注入消息；log 留痕，不是无痕 revert。
「只看不还」走 `extract_floors`（不动 surface）。

### 2.3 `extract_floors({from_floor, to_floor, scope?, include?, keyword?, save?, max_chars?})`

按楼层号召回原文。默认 `include=text` 只返回正文（用户消息 + 助手文本）；`include=tools|all` 带工具调用/结果（DSH 的 durable log 完整，不像 Operit 宿主把工具调用清掉）；`keyword` 只返回命中行；`save=true` 落 txt 返回路径；内联限 `max_chars`（默认 12000）超出截断；脱敏。`scope=context` 按当前压缩口径，`scope=all` 按整会话楼层。

### 2.4 `compression_status()`

返回：revisions 列表（rev、through_floor、created_at、overview_preview、anchor_fp、has_floor_sig、archive_path、stale、stale_reason）、active_rev、total_floors、db_total_floors、anchor_floor_in_db、anchor_known、complete、read_error。

## 3. UI（Client 插件）

| 位置 | 插槽 | 内容 |
|---|---|---|
| 会话面板 | `conversation.session.panel.section` | 「上下文压缩」卡片（可展开 checkpoint 查看器）：默认一行状态（rev / 已压 1–N 层 / 节点数 / token）；展开看原文归档路径、摘要正文（滚动区）、楼层索引（小卡片 + 楼层号徽标）、修订历史。id `dsh-compact-tool`，order 20 |
| 设置页 | `settings.section` | 静态说明：四个工具、默认配置、归档位置、与 ctx.compaction 的关系。id `dsh-compact-tool`，order 70。**无可编辑配置表单**（schemastery Config 去掉后写死 DEFAULTS） |
| 聊天流 | 原生 checkpoint 行（DSH 自带） | **不做**：`conversation.chat.node` 的 `compaction` key 已被内置渲染器占用，注册会 shadow 官方 UI |

原则（照 practices.md / user-actions.md）：UI 用 React 组件 + `--dsw-alias-*` 主题 token，不 iframe、不碰 DOM；每个操作在 Host 服务里实现一次，UI 通过 Client-callable Host 入口（`@Remote` 或 session 命令）调用，工具走同一个方法；客户端拿 session 派生状态用 Host projection 的 `wire.view`，不在客户端 fold 事件。

## 4. 数据与状态

- 唯一事实源：session log（`compaction/start` / `compaction/summary` / checkpoint `user/message` / `compaction/end`）。
- `sessionProjections` 注册一个 unit：从 log fold 出「当前生效 rev、已压楼层、净省 token、stale」，`stateVersion` 随字段变化 bump；Client 通过 `wire.view` 拿。
- 归档：`<data dir>/compact-archive/<sessionId>/rev-<n>/`，每楼层一个 txt（≤ 8000 字符，卡在 pruner 的 thresholdChars 8192 之下，读回来不会被宿主折叠）；索引 `compression_state.json`（rev、throughFloor、floorNotes、anchorFp、floorSig、archivePath、createdAt）。
- 写盘：原子写（临时文件 → 回读校验 → rename）+ 进程内串行锁；只在压缩完成态写一次；懒清理 >14 天旧文件，无定时器。
- 脱敏统一模块（PEM / Basic / ghp_ / github_pat_ / AKIA …），工具/返回值/UI 走同一套。

## 5. 安全校验（照 Operit v0.5.0）

- `anchorFp`：第 1 层用户消息指纹；已有摘要轮时沿用其 metadata 的 anchorFp。
- `floorSig`：`fp(user):count:fp(reply):fp(nextUser)`，逐层核对。
- 对不上 → 保留原历史、标 stale、写 debug log（只写不读）。
- `through_floor` 必须 < 当前上下文楼层数（当前轮永不压）。
- 净收益：`compactSurfaceRegion` 自带硬校验（framed checkpoint ≥ shadowed route tokens → 抛错）。
- 读取不完整 `complete=false` 不当全量；错误翻成人话返回，不炸 turn。

## 6. 与现有机制的关系

- 不顶掉 `ctx.compaction`：自动压缩、溢出恢复、`/compact` 照旧。
- 自动压缩正在跑 → 返回「等下一轮」（`assertNoActiveCompaction`）。
- 可选 `/compress` 人类命令（`ctx.commands.register`），与 `/compact` 区分：那个是引擎替你摘要，这个是我重写。

## 7. 验证结果（2027-01-01）

1. 深导入 `.ts`：**解析不到**（`ERR_MODULE_NOT_FOUND '@deepseek-ai/dsh-compaction-basic'`）→ 自实现压缩事务（见 §9）。
2. `ctx.compaction`：未用到（最终形状不需要）。
3. 归档 fs 写入：可用，rev 1 落在 `<home>/.dsh-compact-archive/<session>/rev-1/`（DSH_PROFILE_DIR 未设 → 回落到 ~/.dsh-compact-archive）。
4. `sessionProjections` + wire.view + slot 渲染：**通过**（stateVersion 2；卡片实时数字、展开查看器都实机验过）。
5. 原生 checkpoint：DSH 把它识别为 checkpoint（新上下文以「This is an automatically generated checkpoint…」开头）。

## 8. 待拍板事项（历史记录）

| # | 决策 | 我的推荐 |
|---|---|---|
| D1 | 形状：Operit 两步式（through_floor + overview + floor_notes）还是 v2 零参数一步式？ | 两步式：可索引、可校验、可按楼层取回 |
| D2 | 撤回：接受副本式恢复（非无痕 revert）？ | 接受；同时保留 extract_floors 的「只看不还」 |
| D3 | 工具名：compress_context（与 Operit 同名）还是 compact_context？ | compress_context |
| D4 | 要不要 `/compress` 人类命令？ | 要 |
| D5 | UI 首批范围：会话面板 section + 设置页；chat node 卡片要不要？ | 先做前两个，chat node 二期 |

## 9. 实现状态与偏差（2027-01-01 落地）

已实现并验证：
- 四个工具：compress_context（两步式）、undo_compression、extract_floors、compression_status。
- 压缩事务自实现（`bundle/lib/tools.js` 的 `runCompaction`，复刻 region.ts）：回扫事件确认无未配对 compaction/start、取 turn/start 的 openTurn → append compaction/start {compactionId, turn} → tokenMeter.measure 取 shadowedRoute、estimateMessage(checkpoint) 必须小于 shadowedRoute → append compaction/summary {compactionId, summary:[{type:'text',text}], shadowedRange:{start,end}, shadowedSeqs, shadowedTokenCount, provider:'dsh-compact-tool', model:'model-written'} → append user/message checkpoint（content = CHECKPOINT_PREAMBLE + <compacted-summary> + 正文 + </compacted-summary>，source:{kind:'compact-checkpoint',compactionId}，surfaceOp:{op:'replace',startSeq,endSeq}，sourceEventSeqs:[start.seq, summary.seq, ...shadowedSeqs]）→ append compaction/end {compactionId, turn}；失败时 append compaction/end 带 error。
- 真实压缩：rev 1 压第 1–15 层，492 节点，405329 → 2721 token，净省 402608。
- 投影：key `dshCompactTool`，stateVersion 2，字段 rev/throughFloor/shadowedCount/shadowedTokens/summary/floors/archiveDir/undone/history（view 另带 archiveRoot/active）。摘要文本从 rev 2 起带一行 `原文归档：<dir>`。
- 摘要文本渲染结构同 §2.1（header + 原文归档 + overview + 楼层索引 + 楼层正文 + 结尾提示）。

偏差 / 未做：
- 配置：无 schemastery Config，DEFAULTS 写死（archiveDir ''、archiveRetentionDays 14、requireLostDetailSection true、redactSecrets true、maxInlineChars 12000）；设置页只有静态说明，无可编辑项。
- `/compress` 人类命令：**未实现**（ctx.commands.register 没接）。
- extract_floors 参数：只有 from_floor/to_floor/keyword/save/max_chars（无 scope/include）。
- conversation.chat.node 卡片：不做（shadow 官方）。
- 撤回（2027-01-01 改定）：旧的「副本式恢复」已废弃（会把原文当新输入重灌，烧 token）。现为分叉式：调 DSH 自己的 `ctx.get('sessionController').fork({ sessionId, atSeq: compaction/start.seq - 1 })` → 子会话日志前缀与压缩前逐字一致（可命中前缀缓存），父会话保持压缩态。实测：rev 2 撤回 → 子会话 session-<uuid>，前缀 seq 与父会话逐条一致 + session/end-seed + forked closers。运行时 ctx.sessions 无 fork/create；ctx.agents.create 只建空会话。