// dsh-compact-tool · Host 入口
import { createTools } from './lib/tools.js'
import { resolveArchiveRoot } from './lib/store.js'

export const name = 'dsh-compact-tool'

// tools：注册四个工具；tokenMeter：计价 + compactSurfaceRegion 的 meter；sessionProjections：给 UI 的 wire.view
export const inject = ['tools', 'tokenMeter', 'sessionProjections', 'sessions']

const DEFAULTS = {
  archiveDir: '',
  archiveRetentionDays: 14,
  requireLostDetailSection: true,
  redactSecrets: true,
  maxInlineChars: 12000,
}

function unwrapConfig(raw) {
  const out = { ...DEFAULTS }
  if (!raw || typeof raw !== 'object') return out
  for (const [key, value] of Object.entries(raw)) {
    out[key] = (value !== null && typeof value === 'object' && typeof value.get === 'function') ? value.get() : value
  }
  return out
}

const PROJECTION_KEY = 'dshCompactTool'

function summaryTextOf(summary) {
  if (typeof summary === 'string') return summary
  if (Array.isArray(summary)) return summary.map((b) => (b && typeof b === 'object' && b.type === 'text') ? String(b.text ?? '') : '').join('\n')
  return ''
}

function messageText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((b) => (b && typeof b === 'object' && b.type === 'text') ? String(b.text ?? '') : '').join('\n')
}

function parseFloorIndex(text) {
  const out = []
  const lines = String(text).split('\n')
  let inIdx = false
  for (const raw of lines) {
    const line = raw.trim()
    if (line === '楼层索引：') { inIdx = true; continue }
    if (!inIdx) continue
    if (!line) break
    const m = line.match(/^- 第 (\d+) 层：(.*)$/)
    if (!m) continue
    const parts = m[2].split('｜')
    out.push({ floor: Number(m[1]), about: parts[0] || '', key: parts.slice(1).join('｜') || '' })
  }
  return out
}

async function registerProjection(ctx, cfg) {
  const { z } = await import('zod')
  const floorSchema = z.object({ floor: z.number(), about: z.string(), key: z.string() })
  const histSchema = z.object({ rev: z.number(), throughFloor: z.number(), shadowedCount: z.number(), shadowedTokens: z.number() })
  const stateSchema = z.object({
    rev: z.number().nullable(),
    throughFloor: z.number().nullable(),
    shadowedCount: z.number(),
    shadowedTokens: z.number(),
    summary: z.string(),
    floors: z.array(floorSchema),
    archiveDir: z.string(),
    undone: z.boolean(),
    history: z.array(histSchema),
  })
  const viewSchema = z.object({
    active: z.boolean(),
    undone: z.boolean(),
    rev: z.number().nullable(),
    throughFloor: z.number().nullable(),
    shadowedCount: z.number(),
    shadowedTokens: z.number(),
    summary: z.string(),
    floors: z.array(floorSchema),
    archiveDir: z.string(),
    archiveRoot: z.string(),
    history: z.array(histSchema),
  })
  const archiveRoot = resolveArchiveRoot(cfg)
  const def = {
    key: PROJECTION_KEY,
    stateVersion: 2,
    stateSchema,
    init() { return { rev: null, throughFloor: null, shadowedCount: 0, shadowedTokens: 0, summary: '', floors: [], archiveDir: '', undone: false, history: [] } },
    apply(state, event) {
      if (!event || typeof event !== 'object') return state
      if (event.type === 'compaction/summary') {
        const data = event.data || {}
        const text = summaryTextOf(data.summary)
        if (text.indexOf('【上下文压缩摘要｜rev ') < 0) return state
        const m = text.match(/rev (\d+)｜已压缩第 1–(\d+) 层/)
        const am = text.match(/原文归档：([^\n]+)/)
        const rev = m ? Number(m[1]) : state.rev
        const throughFloor = m ? Number(m[2]) : state.throughFloor
        const shadowedCount = Array.isArray(data.shadowedSeqs) ? data.shadowedSeqs.length : state.shadowedCount
        const shadowedTokens = Number.isFinite(Number(data.shadowedTokenCount)) ? Number(data.shadowedTokenCount) : state.shadowedTokens
        const entry = { rev: rev ?? 0, throughFloor: throughFloor ?? 0, shadowedCount, shadowedTokens }
        const history = (Array.isArray(state.history) ? state.history : []).filter((h) => h.rev !== entry.rev)
        history.push(entry)
        return { rev, throughFloor, shadowedCount, shadowedTokens, summary: text, floors: parseFloorIndex(text), archiveDir: am ? am[1].trim() : '', undone: false, history }
      }
      if (event.type === 'user/message') {
        const src = event.data && event.data.source
        if (src && src.kind === 'context-compressor') {
          const t = messageText(event.data.content)
          if (t.indexOf('已撤回压缩 rev ') >= 0) return { ...state, undone: true }
        }
      }
      return state
    },
    wire: {
      viewSchema,
      view(state) {
        return { active: state.rev !== null && !state.undone, undone: state.undone, rev: state.rev, throughFloor: state.throughFloor, shadowedCount: state.shadowedCount, shadowedTokens: state.shadowedTokens, summary: state.summary || '', floors: Array.isArray(state.floors) ? state.floors : [], archiveDir: state.archiveDir || '', archiveRoot, history: Array.isArray(state.history) ? state.history : [] }
      },
    },
  }
  await ctx.sessionProjections.register(def)
}

export async function apply(ctx, config) {
  const cfg = unwrapConfig(config)
  const tools = createTools(ctx, cfg)
  for (const t of tools) ctx.tools.register(t)
  try {
    await registerProjection(ctx, cfg)
  } catch (e) {
    console.error('[dsh-compact-tool] projection register failed:', e && e.message ? e.message : e)
  }
}