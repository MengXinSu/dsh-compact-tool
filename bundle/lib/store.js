// 状态文件与归档写盘：原子写 + 进程内串行锁。
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export function resolveArchiveRoot(config) {
  const configured = config && config.archiveDir ? String(config.archiveDir).trim() : ''
  if (configured) return configured
  if (process.env.DSH_COMPACT_ARCHIVE_DIR) return process.env.DSH_COMPACT_ARCHIVE_DIR
  if (process.env.DSH_PROFILE_DIR) return path.join(process.env.DSH_PROFILE_DIR, 'compact-archive')
  return path.join(os.homedir(), '.dsh-compact-archive')
}

export function sessionDirName(sessionId) {
  return String(sessionId ?? 'unknown').slice(-8)
}

let chain = Promise.resolve()

export function withLock(fn) {
  const run = chain.then(fn, fn)
  chain = run.then(() => undefined, () => undefined)
  return run
}

export function stateFile(root) {
  return path.join(root, 'compression_state.json')
}

export async function readState(root) {
  const file = stateFile(root)
  let raw
  try {
    raw = await fsp.readFile(file, 'utf8')
  } catch (e) {
    if (e && e.code === 'ENOENT') return { version: 1, chats: {} }
    throw e
  }
  let st
  try {
    st = JSON.parse(raw)
  } catch (e) {
    throw new Error('compression_state.json 解析失败：' + (e?.message ?? e))
  }
  if (!st || typeof st !== 'object') throw new Error('compression_state.json 内容不合法')
  if (!st.chats || typeof st.chats !== 'object') st.chats = {}
  return st
}

export async function atomicWrite(file, text) {
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8)
  await fsp.writeFile(tmp, text, 'utf8')
  const back = await fsp.readFile(tmp, 'utf8')
  if (back !== text) { await fsp.unlink(tmp).catch(() => {}); throw new Error('回读校验失败：' + file) }
  await fsp.rename(tmp, file)
}

export async function writeState(root, state) {
  await atomicWrite(stateFile(root), JSON.stringify(state, null, 2))
}

export function archiveDirOf(root, sessionId, rev) {
  return path.join(root, sessionDirName(sessionId), 'rev-' + rev)
}

export async function writeArchive(root, sessionId, rev, floorTexts, manifest) {
  const dir = archiveDirOf(root, sessionId, rev)
  await fsp.mkdir(dir, { recursive: true })
  for (let i = 0; i < floorTexts.length; i++) {
    await atomicWrite(path.join(dir, 'floor-' + (i + 1) + '.txt'), floorTexts[i])
  }
  await atomicWrite(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  return dir
}

export async function readArchiveFloor(dir, floor) {
  try {
    return await fsp.readFile(path.join(dir, 'floor-' + floor + '.txt'), 'utf8')
  } catch (e) {
    if (e && e.code === 'ENOENT') return null
    throw e
  }
}

export async function saveRetrieval(root, sessionId, lo, hi, keyword, text) {
  const dir = path.join(root, sessionDirName(sessionId), 'retrieval')
  const ts = new Date().toISOString().replace(/[:.]/g, '-')
  const name = 'floors-' + lo + '-' + hi + (keyword ? '-kw' : '') + '-' + ts + '.txt'
  const file = path.join(dir, name)
  await atomicWrite(file, text)
  return file
}

export async function cleanupOld(root, days) {
  if (!days || days <= 0) return []
  const cutoff = Date.now() - days * 24 * 3600 * 1000
  const removed = []
  let sessions = []
  try { sessions = await fsp.readdir(root) } catch { return removed }
  for (const s of sessions) {
    const sdir = path.join(root, s)
    let stat
    try { stat = await fsp.stat(sdir) } catch { continue }
    if (!stat.isDirectory()) continue
    let entries = []
    try { entries = await fsp.readdir(sdir) } catch { continue }
    for (const e of entries) {
      if (!e.startsWith('rev-')) continue
      const d = path.join(sdir, e)
      try {
        const st = await fsp.stat(d)
        if (st.isDirectory() && st.mtimeMs < cutoff) {
          await fsp.rm(d, { recursive: true, force: true })
          removed.push(d)
        }
      } catch { /* ignore */ }
    }
  }
  return removed
}
