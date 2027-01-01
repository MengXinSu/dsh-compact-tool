// 纯函数：楼层划分、指纹、摘要渲染、脱敏。不依赖 DSH 运行时。
import crypto from 'node:crypto'

export function fp(text) {
  return crypto.createHash('sha1').update(String(text ?? ''), 'utf8').digest('hex').slice(0, 16)
}

export function normText(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim()
}

export function preview(text, n = 120) {
  const s = normText(text)
  return s.length > n ? s.slice(0, n) + '…' : s
}

export function blockText(block) {
  if (!block || typeof block !== 'object') return ''
  if (block.type === 'text') return String(block.text ?? '')
  if (block.type === 'tool-call') {
    let args = block.arguments ?? block.input ?? null
    try { args = typeof args === 'string' ? args : JSON.stringify(args) } catch { args = String(args) }
    return '[tool-call ' + String(block.name ?? '') + '] ' + String(args ?? '')
  }
  return ''
}

export function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(blockText).filter(Boolean).join('\n')
}

export function eventText(event) {
  if (!event) return ''
  const t = event.type
  if (t === 'user/message') return contentText(event.data?.content)
  if (t === 'assistant/message') return contentText(event.data?.message?.content)
  if (t === 'tool/result') return contentText(event.data?.message?.content)
  if (t === 'system/message') return contentText(event.data?.content)
  return ''
}

export function isRealUser(event) {
  return event?.type === 'user/message' && event.data?.source?.kind === 'user'
}

export function isCheckpoint(event) {
  return event?.type === 'user/message' && event.data?.source?.kind === 'compact-checkpoint'
}

export function isSystemHead(event) {
  return event?.type === 'system/message'
}

export function renderEventForArchive(event) {
  if (!event) return ''
  const body = eventText(event)
  if (!body) return ''
  if (event.type === 'user/message') return '[用户]\n' + body
  if (event.type === 'assistant/message') return '[助手]\n' + body
  if (event.type === 'tool/result') return '[工具结果]\n' + body
  return body
}

// 楼层 = 一条真实用户消息 + 其后直到下一条真实用户消息之前的全部节点。
// 真实用户消息判据：type==='user/message' && data.source.kind==='user'（排除注入、checkpoint）。
export function buildSurfaceView(session) {
  const nodes = Array.from(session.surface?.nodes ?? [])
  const events = new Map()
  const floors = []
  const leading = []
  let headSeq = null
  let current = null
  for (let i = 0; i < nodes.length; i++) {
    const seq = nodes[i]
    const event = session.eventAt(seq)
    events.set(seq, event)
    if (i === 0 && isSystemHead(event)) { headSeq = seq; continue }
    if (isRealUser(event)) {
      current = { floor: floors.length + 1, nodes: [seq], userSeq: seq }
      floors.push(current)
    } else if (current) {
      current.nodes.push(seq)
    } else {
      leading.push(seq)
    }
  }
  for (const f of floors) {
    f.userText = eventText(events.get(f.userSeq))
    f.userPreview = preview(f.userText, 120)
    f.messageCount = f.nodes.length
    f.replyText = f.nodes.slice(1).map((s) => eventText(events.get(s))).filter(Boolean).join('\n')
  }
  return { nodes, events, headSeq, leading, floors }
}

export function floorSig(floor, nextFloor) {
  return [fp(floor.userText), floor.messageCount, fp(floor.replyText), fp(nextFloor ? nextFloor.userText : '')].join(':')
}

export function anchorFpOf(view) {
  return view.floors.length ? fp(view.floors[0].userText) : ''
}

export function renderSummary(rev) {
  const lines = []
  lines.push('【上下文压缩摘要｜rev ' + rev.rev + '｜已压缩第 1–' + rev.throughFloor + ' 层】')
  if (rev.archiveDir) lines.push('原文归档：' + rev.archiveDir)
  lines.push(String(rev.overview ?? '').trim())
  lines.push('')
  lines.push('楼层索引：')
  for (const n of rev.floorNotes) lines.push('- 第 ' + n.floor + ' 层：' + n.about + (n.key ? '｜' + n.key : ''))
  lines.push('')
  lines.push('楼层正文：')
  for (const n of rev.floorNotes) {
    lines.push('### 第 ' + n.floor + ' 层' + (n.about ? ' · ' + n.about : '') + '\n' + String(n.body ?? '').trim())
    lines.push('')
  }
  lines.push('（第 1–' + rev.throughFloor + ' 层原文已移出上下文；需要原文可调用 extract_floors 按楼层提取）')
  return lines.join('\n')
}

const OVERVIEW_SKELETON = [
  '## Primary Request and Intent',
  '## Key Technical Concepts',
  '## Files and Code',
  '## Errors and Fixes',
  '## Pending Jobs',
  '## Current Work',
  '## Next Step',
  '## Critical Context',
  '## Lost Detail & Where To Recover',
].join('\n')

export function buildGuide(through, floors, total, extra) {
  const lines = []
  lines.push('【压缩规范｜本次压缩第 1–' + through + ' 层（当前上下文共 ' + total + ' 层）】')
  lines.push('')
  lines.push('一、overview（整体摘要）—— 按下面骨架写，标题保留英文：')
  lines.push(OVERVIEW_SKELETON)
  lines.push('要求：')
  lines.push('- 保留原文的东西不许转写：文件路径、命令、错误字符串、标识符、数值、函数签名。')
  lines.push('- 如果上下文里已有旧的压缩摘要，把它的要点合并进新摘要，不要原样搬运。')
  lines.push('- 只交最终文本，不要草稿，不要写「上下文被压缩过」以外的元叙述。')
  lines.push('- Lost Detail & Where To Recover 必须写：被压掉但可能还要用的关键原文片段 + 它的 seq 范围或归档位置，以及怎么取回（extract_floors 按楼层取回）。')
  lines.push('')
  lines.push('二、floor_notes —— 数组，必须覆盖第 1..' + through + ' 层的每一层，每项：')
  lines.push('- floor：楼层号（整数，从 1 连续）')
  lines.push('- about：一句话说清这层在干什么')
  lines.push('- key：这层必须记住的要点')
  lines.push('- body：这层压缩正文（必填）：用户说了什么 / 结论与决定 / 产出与参数 / 下一步，能独立阅读')
  lines.push('')
  lines.push('三、写完后，再次调用 compress_context，带上 through_floor、overview、floor_notes 写入。')
  if (extra && String(extra).trim()) {
    lines.push('')
    lines.push('【本次额外要求（优先于默认，但不要改骨架）】')
    lines.push(String(extra).trim())
  }
  lines.push('')
  lines.push('【第 1–' + through + ' 层清单】')
  for (const f of floors) {
    lines.push('- 第 ' + f.floor + ' 层｜' + f.messageCount + ' 条消息｜用户：' + f.userPreview)
  }
  return lines.join('\n')
}

export function redactSecrets(text) {
  let s = String(text ?? '')
  s = s.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED PEM]')
  s = s.replace(/\bBasic\s+[A-Za-z0-9+/=]{8,}/g, 'Basic [REDACTED]')
  s = s.replace(/\bghp_[A-Za-z0-9]{20,}\b/g, '[REDACTED]')
  s = s.replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED]')
  s = s.replace(/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED]')
  s = s.replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED]')
  s = s.replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*)\S+/gi, '$1[REDACTED]')
  return s
}
