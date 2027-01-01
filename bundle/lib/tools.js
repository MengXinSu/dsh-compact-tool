// 四个工具：compress_context / undo_compression / extract_floors / compression_status。
// 工具定义直接写成 ToolDefinition 形状（不经 defineTool / schemastery），参数用 JSON Schema。
import crypto from 'node:crypto'
import path from 'node:path'
import * as core from './core.js'
import * as store from './store.js'

function text(value) { return [{ type: 'text', text: String(value ?? '') }] }
function fail(msg) { return { ok: false, text: msg } }

const OUTPUT = { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => text(v?.text ?? '') }

let compactionModule = null
async function loadCompaction() {
  if (!compactionModule) {
    compactionModule = await import('@deepseek-ai/dsh-compaction-basic/src/region.ts')
  }
  return compactionModule
}

function translateCompactionError(err) {
  const msg = String(err?.message ?? err ?? '')
  if (/already in progress/i.test(msg)) return '自动压缩正在跑（会话压缩锁被占），等下一轮再试。'
  if (/no open turn/i.test(msg)) return '当前没有开着的 turn，压缩只能在 turn 内调用。'
  if (/not found in surface/i.test(msg)) return '切口失效：选中的节点已不在 surface 上（surface 变了），请重新调用 compress_context(through_floor) 拿最新清单。'
  if (/balanced boundary/i.test(msg)) return '切口不合法：选中的区间会劈开 tool-call / tool-result 配对（' + msg + '）。'
  if (/includes the protected initial system message/i.test(msg)) return '选区包含了受保护的 system 头。'
  if (/summary is not smaller/i.test(msg)) return '压不出收益：摘要文本 ≥ 被压内容。把摘要写短一些再试。'
  if (/surface changed|no longer a valid replacement target|selected span changed|was rewritten|changed before summarization/i.test(msg)) return '压缩期间 surface 变了（有新的节点写入），请重试。'
  return '压缩失败：' + msg
}


// 自己复刻 compactSurfaceRegion 的压缩事务（深导入 @deepseek-ai/dsh-compaction-basic 解析不到）：
// compaction/start → compaction/summary → checkpoint user/message(replace) → compaction/end。
const CHECKPOINT_PREAMBLE = 'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint.'
async function runCompaction(ctx, session, startSeq, endSeq, rendered) {
  const all = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
  // 锁：从尾部回扫，compaction/start 无配对即视为在跑
  for (let i = all.length - 1; i >= 0; i--) {
    const ev = all[i]
    if (!ev) continue
    if (ev.type === 'compaction/start') throw new Error('compaction already in progress; the session compaction lock is already active')
    if (ev.type === 'compaction/end') break
  }
  let openTurn = null
  for (let i = all.length - 1; i >= 0; i--) {
    const ev = all[i]
    if (!ev) continue
    if (ev.type === 'turn/start') { openTurn = ev.data?.turn ?? null; break }
    if (ev.type === 'turn/end') break
  }
  if (openTurn === null) throw new Error('compactRegion: no open turn — automatic compaction events must be enclosed in a turn')
  const nodes = Array.from(session.surface?.nodes ?? [])
  const si = nodes.indexOf(startSeq)
  const ei = nodes.indexOf(endSeq)
  if (si < 0) throw new Error('compactRegion: start seq ' + startSeq + ' not found in surface')
  if (ei < 0) throw new Error('compactRegion: end seq ' + endSeq + ' not found in surface')
  if (ei < si) throw new Error('compactRegion: start seq is after end seq on the surface')
  if (si === 0) { const head = session.eventAt(nodes[0]); if (head && head.type === 'system/message') throw new Error('compactRegion: the selected range includes the protected initial system message') }
  const shadowedSeqs = nodes.slice(si, ei + 1)
  const compactionId = crypto.randomUUID()
  const lifecycle = { compactionId, turn: openTurn }
  const startEvent = session.append('compaction/start', lifecycle)
  try {
    const measure = ctx.tokenMeter.measure(session)
    const nodeMap = new Map(measure.nodes.map((n) => [n.seq, n]))
    let shadowedRoute = 0
    let shadowedHeur = 0
    for (const s of shadowedSeqs) { const n = nodeMap.get(s); if (n) { shadowedRoute += n.tokens || 0; shadowedHeur += n.heuristicTokens || 0 } }
    const content = [
      { type: 'text', text: CHECKPOINT_PREAMBLE + '\n\n<compacted-summary>' },
      { type: 'text', text: rendered },
      { type: 'text', text: '</compacted-summary>' },
    ]
    const checkpointMessage = { id: crypto.randomUUID(), role: 'user', content, source: { kind: 'compact-checkpoint', compactionId } }
    const est = ctx.tokenMeter.estimateMessage(checkpointMessage)
    if (est >= shadowedRoute) throw new Error('summary is not smaller than the shadowed content (' + est + ' estimated framed tokens >= ' + shadowedRoute + ')')
    const summaryEvent = session.append('compaction/summary', { compactionId, summary: [{ type: 'text', text: rendered }], shadowedRange: { start: startSeq, end: endSeq }, shadowedSeqs: [...shadowedSeqs], shadowedTokenCount: shadowedHeur, provider: 'dsh-compact-tool', model: 'model-written' })
    session.append('user/message', checkpointMessage, { surfaceOp: { op: 'replace', startSeq, endSeq }, sourceEventSeqs: [startEvent.seq, summaryEvent.seq, ...shadowedSeqs] })
    const endEvent = session.append('compaction/end', lifecycle)
    return { compactionId, shadowedSeqs: [...shadowedSeqs], shadowedTokenCount: shadowedHeur, shadowedRoute, endSeq: endEvent.seq, summarySeq: summaryEvent.seq, checkpointTokens: est }
  } catch (e) {
    try { session.append('compaction/end', { ...lifecycle, error: String(e?.message ?? e) }) } catch { /* ignore */ }
    throw e
  }
}

export function createTools(ctx, cfg) {
  const pending = new Map()

  const compressTool = {
    name: 'compress_context',
    description: '把较早的对话楼层压缩成带楼层索引的摘要，并落成 DSH 原生 checkpoint（释放上下文）。两步式：① 第一次只传 through_floor（不写入）→ 返回压缩规范 guide 与第 1..N 层清单；② 按规范写好 overview 与逐层 floor_notes 后，带上它们再调一次才写入。原文会归档到文件，可撤回、可按楼层取回。触发权在梦新：他说压才压。',
    parameters: {
      type: 'object',
      properties: {
        through_floor: { type: 'integer', description: '压到第几层（当前上下文口径，从 1 起；必须小于当前上下文总楼层数，最后一层是当前轮不能压）' },
        overview: { type: 'string', description: '整体摘要（第二步必填；按第一次调用返回的 guide 骨架写）' },
        floor_notes: {
          type: 'array',
          description: '逐层压缩笔记（第二步必填），必须覆盖第 1..through_floor 每一层',
          items: {
            type: 'object',
            properties: {
              floor: { type: 'integer', description: '楼层号（从 1 连续）' },
              about: { type: 'string', description: '一句话说清这层在干什么' },
              key: { type: 'string', description: '这层必须记住的要点' },
              body: { type: 'string', description: '这层压缩正文：用户说了什么 / 结论与决定 / 产出与参数 / 下一步' },
            },
            required: ['floor', 'about', 'key', 'body'],
            additionalProperties: false,
          },
        },
        extra_requirements: { type: 'string', description: '本次额外保留要求（可选）' },
      },
      required: ['through_floor'],
    },
    output: OUTPUT,
    async execute(args, exec) {
      args = args || {}
      const agent = exec.agent
      if (!agent || !agent.session) return fail('compress_context 只能在 agent 的工具调用里执行（缺 exec.agent）。')
      const session = agent.session
      const sessionId = String(session.id ?? 'unknown')
      const view = core.buildSurfaceView(session)
      const total = view.floors.length
      const through = Number(args.through_floor)
      if (!Number.isInteger(through) || through < 1) return fail('through_floor 必须是 ≥ 1 的整数（当前上下文共 ' + total + ' 层）。')
      if (total === 0) return fail('当前上下文没有可压的楼层（没有真实用户消息）。')
      if (through >= total) return fail('through_floor 必须小于当前上下文楼层数（共 ' + total + ' 层）——最后一层是当前轮，不能一起压掉。')

      const overview = typeof args.overview === 'string' ? args.overview.trim() : ''
      const rawNotes = Array.isArray(args.floor_notes) ? args.floor_notes : []
      if (!overview && rawNotes.length === 0) {
        const sigs = view.floors.slice(0, through).map((f, i) => core.floorSig(f, view.floors[i + 1]))
        pending.set(sessionId, { through, anchorFp: core.anchorFpOf(view), sigs })
        return { ok: true, text: core.buildGuide(through, view.floors.slice(0, through), total, args.extra_requirements) }
      }
      if (!overview) return fail('缺少 overview（整体摘要）。按第一次调用返回的 guide 写好后再调用。')
      if (rawNotes.length === 0) return fail('缺少 floor_notes（逐层压缩笔记，必须覆盖第 1..' + through + ' 层）。')
      if (rawNotes.length !== through) return fail('floor_notes 必须覆盖第 1..' + through + ' 层（需要 ' + through + ' 项，收到 ' + rawNotes.length + ' 项）。')
      const notes = []
      for (let i = 0; i < through; i++) {
        const n = rawNotes[i] || {}
        const floor = Number(n.floor)
        if (floor !== i + 1) return fail('floor_notes 必须按顺序严格覆盖 1..' + through + '（第 ' + (i + 1) + ' 项 floor=' + floor + '）。')
        const about = String(n.about ?? '').trim()
        const key = String(n.key ?? '').trim()
        const body = String(n.body ?? '').trim()
        if (!about) return fail('第 ' + (i + 1) + ' 层缺 about。')
        if (!key) return fail('第 ' + (i + 1) + ' 层缺 key。')
        if (!body) return fail('第 ' + (i + 1) + ' 层缺 body（压缩正文）。')
        notes.push({ floor, about, key, body })
      }
      if (cfg.requireLostDetailSection !== false && !/lost\s*detail/i.test(overview)) {
        return fail('overview 缺少「Lost Detail & Where To Recover」一节（见 guide 的骨架）。')
      }
      const pend = pending.get(sessionId)
      if (pend) {
        const sigs = view.floors.slice(0, through).map((f, i) => core.floorSig(f, view.floors[i + 1]))
        const same = pend.through === through && pend.anchorFp === core.anchorFpOf(view) && pend.sigs.length === sigs.length && pend.sigs.every((s, i) => s === sigs[i])
        if (!same) return fail('楼层内容在两次调用之间变了（或 through_floor 与第一次不一致）。请重新调用 compress_context(through_floor) 拿最新清单。')
      }

      const nodes = view.nodes
      const startIdx = view.headSeq !== null ? 1 : 0
      const lastFloor = view.floors[through - 1]
      const endIdx = nodes.indexOf(lastFloor.nodes[lastFloor.nodes.length - 1])
      if (endIdx < 0 || endIdx < startIdx) return fail('选区计算失败：找不到合法切口。')
      const startSeq = nodes[startIdx]
      const endSeq = nodes[endIdx]

      const root = store.resolveArchiveRoot(cfg)
      let prevRev = 0
      try {
        const st = await store.readState(root)
        const chat = st.chats[sessionId]
        if (chat && Array.isArray(chat.revisions) && chat.revisions.length) prevRev = chat.revisions[chat.revisions.length - 1].rev || 0
        if (chat && typeof chat.nextRev === 'number') prevRev = Math.max(prevRev, chat.nextRev - 1)
      } catch { /* 首次或状态文件缺失，从 0 开始 */ }
      const rev = prevRev + 1
      const archiveDir = store.archiveDirOf(root, sessionId, rev)
      const rendered = core.renderSummary({ rev, throughFloor: through, overview, floorNotes: notes, archiveDir })

      let beforeMeasure
      try { beforeMeasure = ctx.tokenMeter.measure(session) } catch (e) { return fail('tokenMeter.measure 失败：' + (e?.message ?? e)) }
      const before = beforeMeasure.surfaceTokens
      let result
      try {
        result = await runCompaction(ctx, session, startSeq, endSeq, rendered)
      } catch (e) {
        return fail(translateCompactionError(e))
      }
      let after = before
      try { after = ctx.tokenMeter.measure(session).surfaceTokens } catch { /* ignore */ }
      const shadowedSeqs = result.shadowedSeqs
      const shadowedRoute = result.shadowedRoute
      const checkpointTokens = Math.max(0, shadowedRoute - (before - after))
      const net = before - after

      const floorTexts = view.floors.slice(0, through).map((f) => f.nodes.map((s) => core.renderEventForArchive(view.events.get(s))).filter(Boolean).join('\n\n'))
      const manifest = { rev, throughFloor: through, createdAt: Date.now(), sessionId, floorNotes: notes.map((n) => ({ floor: n.floor, about: n.about, key: n.key })) }
      let savedDir = ''
      let savedError = ''
      try { savedDir = await store.writeArchive(root, sessionId, rev, floorTexts, manifest) } catch (e) { savedError = String(e?.message ?? e) }
      let stateError = ''
      try {
        await store.withLock(async () => {
          const s = await store.readState(root)
          const c = s.chats[sessionId] ?? (s.chats[sessionId] = { revisions: [] })
          if (!Array.isArray(c.revisions)) c.revisions = []
          c.revisions.push({
            rev, createdAt: Date.now(), throughFloor: through, overview, floorNotes: notes,
            anchorFp: core.anchorFpOf(view),
            floorSig: view.floors.slice(0, through).map((f, i) => core.floorSig(f, view.floors[i + 1])),
            compactionId: result.compactionId, savedDir, savedError,
          })
          c.nextRev = rev + 1
          await store.writeState(root, s)
        })
      } catch (e) { stateError = String(e?.message ?? e) }
      pending.delete(sessionId)
      try { await store.cleanupOld(root, Number(cfg.archiveRetentionDays ?? 14)) } catch { /* ignore */ }

      const out = []
      out.push('已压缩第 1–' + through + ' 层：' + shadowedSeqs.length + ' 个节点，约 ' + shadowedRoute + ' token → 替换文本约 ' + checkpointTokens + ' token，净省 ' + net + ' token')
      out.push('rev ' + rev + '｜原文归档：' + (savedDir || '（归档失败：' + savedError + '）'))
      if (stateError) out.push('（状态写入失败：' + stateError + '）')
      return { ok: true, text: out.join('\n') }
    },
  }

  const undoTool = {
    name: 'undo_compression',
    description: '撤回最近一次（或最近 steps 次）上下文压缩：不重灌原文（不花 token），而是从压缩点之前的日志边界分叉出一个新会话——新会话的上下文前缀与压缩前逐字一致，能命中原来的前缀缓存；原会话保持压缩后的状态。',
    parameters: { type: 'object', properties: { steps: { type: 'integer', description: '撤销最近几步，默认 1' } } },
    output: OUTPUT,
    async execute(args, exec) {
      args = args || {}
      const agent = exec.agent
      if (!agent || !agent.session) return fail('undo_compression 只能在 agent 的工具调用里执行。')
      const session = agent.session
      const sessionId = String(session.id ?? 'unknown')
      const root = store.resolveArchiveRoot(cfg)
      const steps = Number.isInteger(args.steps) && args.steps > 0 ? args.steps : 1
      let st
      try { st = await store.readState(root) } catch (e) { return fail(String(e?.message ?? e)) }
      const chat = st.chats[sessionId]
      if (!chat || !Array.isArray(chat.revisions) || chat.revisions.length === 0) return fail('当前会话没有可撤销的压缩记录。')
      const take = Math.min(steps, chat.revisions.length)
      const popped = chat.revisions.slice(-take)
      const first = popped[0]
      const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
      const startEv = events.find((e) => e.type === 'compaction/start' && e.data && e.data.compactionId === first.compactionId)
      if (!startEv) return fail('找不到 rev ' + first.rev + ' 对应的 compaction/start 事件，无法定位压缩前的分叉点。')
      // 抄 DSH 自己的 fork 逻辑：sessionController.fork({ sessionId, atSeq }) →
      // 内部走 source.data.fork(childId, {at}) + agents.createFromData + 预设 compose + workspace.attachSession。
      const controller = typeof ctx.get === 'function' ? ctx.get('sessionController') : ctx.sessionController
      if (!controller || typeof controller.fork !== 'function') return fail('当前运行时没有提供 sessionController.fork，无法做分叉式撤回。')
      const boundary = startEv.seq - 1
      if (boundary < 0) return fail('压缩点之前没有事件，无法分叉。')
      let forkRes
      try { forkRes = await controller.fork({ sessionId, atSeq: boundary }) } catch (e) { return fail('分叉失败：' + (e?.message ?? e)) }
      const childId = String(forkRes && forkRes.sessionId ? forkRes.sessionId : '')
      if (!childId) return fail('分叉失败：sessionController.fork 没有返回 sessionId。')

      let copied = false
      try {
        await store.withLock(async () => {
          const s = await store.readState(root)
          const c = s.chats[sessionId]
          if (c) s.chats[childId] = JSON.parse(JSON.stringify(c))
          await store.writeState(root, s)
          copied = true
        })
      } catch (e) { /* 状态复制失败不影响分叉本身 */ }
      return {
        ok: true,
        text: [
          '已分叉式撤回：在压缩前（rev ' + first.rev + ' 之前，边界 seq ' + boundary + '）分叉出新会话 ' + childId + '。',
          '新会话的上下文前缀与压缩前一致（同一个 log 前缀，只少掉最后一步），能命中原来的前缀缓存，不会把原文当新输入重新计费。',
          '原会话保持压缩后的状态不变。请到会话列表打开新会话继续。' + (copied ? '' : '（提示：归档状态没复制过去，extract_floors 在新会话里可能不可用）'),
        ].join('\n'),
      }
    },
  }

  const extractTool = {
    name: 'extract_floors',
    description: '按楼层号从归档里取回被压缩的原文（只读，不改 surface）。默认返回正文；keyword 只返回命中行；save=true 写到文件返回路径；max_chars 超出截断。',
    parameters: {
      type: 'object',
      properties: {
        from_floor: { type: 'integer', description: '起始楼层（从 1 起）' },
        to_floor: { type: 'integer', description: '结束楼层（含）' },
        keyword: { type: 'string', description: '只返回包含该关键词的行（带行号）' },
        save: { type: 'boolean', description: '把取回的文本写到文件并返回路径' },
        max_chars: { type: 'integer', description: '内联返回的最大字符数，默认 12000' },
      },
      required: ['from_floor', 'to_floor'],
    },
    output: OUTPUT,
    async execute(args, exec) {
      args = args || {}
      const agent = exec.agent
      if (!agent || !agent.session) return fail('extract_floors 只能在 agent 的工具调用里执行。')
      const sessionId = String(agent.session.id ?? 'unknown')
      const root = store.resolveArchiveRoot(cfg)
      let st
      try { st = await store.readState(root) } catch (e) { return fail(String(e?.message ?? e)) }
      const chat = st.chats[sessionId]
      const rev = chat && Array.isArray(chat.revisions) && chat.revisions.length ? chat.revisions[chat.revisions.length - 1] : null
      if (!rev) return fail('当前会话没有压缩记录，没有归档可取。')
      const from = Number(args.from_floor)
      const to = Number(args.to_floor)
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > rev.throughFloor) {
        return fail('楼层范围不合法：可用 1..' + rev.throughFloor + '（当前生效 rev ' + rev.rev + '）。')
      }
      const dir = rev.savedDir || path.join(root, store.sessionDirName(sessionId), 'rev-' + rev.rev)
      let content = ''
      for (let k = from; k <= to; k++) {
        const t = await store.readArchiveFloor(dir, k)
        if (t === null) return fail('归档缺失：floor-' + k + '.txt 不存在（' + dir + '）。')
        content += (content ? '\n\n' : '') + '===== 第 ' + k + ' 层 =====\n' + t
      }
      const keyword = typeof args.keyword === 'string' && args.keyword.trim() ? args.keyword.trim() : ''
      let out = content
      if (keyword) {
        const kw = keyword.toLowerCase()
        const picked = []
        const linesArr = content.split('\n')
        let lastHeader = ''
        for (let i = 0; i < linesArr.length; i++) {
          const line = linesArr[i]
          if (line.startsWith('===== 第 ')) { lastHeader = line; continue }
          if (line.toLowerCase().includes(kw)) {
            if (lastHeader) { picked.push(lastHeader); lastHeader = '' }
            picked.push('L' + (i + 1) + ': ' + line)
          }
        }
        out = picked.length ? picked.join('\n') : '（未命中关键词「' + keyword + '」，共 ' + linesArr.length + ' 行 / ' + content.length + ' 字）'
      }
      if (cfg.redactSecrets !== false) out = core.redactSecrets(out)
      const maxChars = Number.isInteger(args.max_chars) && args.max_chars > 0 ? args.max_chars : Number(cfg.maxInlineChars ?? 12000)
      let truncated = false
      if (out.length > maxChars) { out = out.slice(0, maxChars) + '\n\n…（已截断，全文 ' + content.length + ' 字。用 keyword 定位，或 save=true 导出全文）'; truncated = true }
      let savedPath = ''
      if (args.save === true) {
        try { savedPath = await store.saveRetrieval(root, sessionId, from, to, keyword, out) } catch (e) { return fail('写入召回文件失败：' + (e?.message ?? e)) }
      }
      const head = '楼层 ' + from + '–' + to + '（rev ' + rev.rev + '）' + (truncated ? '｜已截断' : '') + (savedPath ? '｜已存：' + savedPath : '')
      return { ok: true, text: head + '\n' + out }
    },
  }

  const statusTool = {
    name: 'compression_status',
    description: '查看当前会话的上下文压缩状态：修订列表（rev、压缩到的楼层、时间、overview 预览、归档路径）、生效 rev、当前上下文楼层数、数据库总楼层数。',
    parameters: { type: 'object', properties: {} },
    output: OUTPUT,
    async execute(_args, exec) {
      const agent = exec.agent
      if (!agent || !agent.session) return fail('compression_status 只能在 agent 的工具调用里执行。')
      const session = agent.session
      const sessionId = String(session.id ?? 'unknown')
      const root = store.resolveArchiveRoot(cfg)
      let st = { chats: {} }
      let readError = ''
      try { st = await store.readState(root) } catch (e) { readError = String(e?.message ?? e) }
      const chat = st.chats?.[sessionId]
      const revs = chat && Array.isArray(chat.revisions) ? chat.revisions : []
      const view = core.buildSurfaceView(session)
      let dbTotal = null
      try {
        const all = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
        dbTotal = all.filter((e) => core.isRealUser(e)).length
      } catch { /* ignore */ }
      const out = []
      out.push('当前上下文楼层数：' + view.floors.length + (dbTotal !== null ? '｜会话日志总楼层数：' + dbTotal : ''))
      out.push('生效 rev：' + (revs.length ? revs[revs.length - 1].rev : '无') + '｜修订数：' + revs.length)
      for (const r of revs) {
        out.push('- rev ' + r.rev + '｜压到第 ' + r.throughFloor + ' 层｜' + new Date(r.createdAt).toISOString() + '｜overview：' + String(r.overview ?? '').replace(/\s+/g, ' ').slice(0, 80) + (r.savedDir ? '｜归档：' + r.savedDir : ''))
      }
      if (readError) out.push('（状态读取失败：' + readError + '）')
      return { ok: true, text: out.join('\n') }
    },
  }

  return [compressTool, undoTool, extractTool, statusTool]
}