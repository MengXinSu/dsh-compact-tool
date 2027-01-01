// dsh-compact-tool · Client 入口：会话面板可展开 checkpoint 查看器 + 设置页
window.__ModuleLoader__.load({
  id: '@local/dsh-compact-tool',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const box = { padding: '10px 12px', borderRadius: 10, border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', fontSize: 13, lineHeight: 1.6 }
    const muted = { color: 'var(--dsw-alias-label-secondary)' }
    const sec = { fontSize: 12, marginTop: 10, marginBottom: 4, color: 'var(--dsw-alias-label-secondary)' }
    const pre = { margin: '4px 0 0', padding: '8px 10px', borderRadius: 8, background: 'var(--dsw-alias-bg-layer-2)', maxHeight: 260, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, lineHeight: 1.55, fontFamily: 'inherit' }
    const scroll = { maxHeight: 200, overflow: 'auto', fontSize: 12, paddingRight: 2 }
    const floorRow = { display: 'flex', alignItems: 'flex-start', gap: 8, padding: '5px 8px', marginBottom: 4, borderRadius: 6, background: 'rgba(127,127,127,0.16)', border: '1px solid rgba(127,127,127,0.12)' }
    const floorNo = { flex: 'none', fontSize: 11, lineHeight: '18px', padding: '0 6px', borderRadius: 4, background: 'rgba(127,127,127,0.28)', opacity: 0.9, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
    const histRow = { padding: '3px 8px', marginBottom: 3, borderRadius: 6, background: 'rgba(127,127,127,0.12)', fontSize: 12 }
    const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' }
    function fmt(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',') }

    function CompactCard(props) {
      const useProj = props && props.useProjection
      const v = typeof useProj === 'function' ? useProj('dshCompactTool') : undefined
      const [open, setOpen] = React.useState(false)
      const kids = []
      kids.push(h('div', {
        key: 'hd', role: 'button', 'aria-expanded': open, onClick: () => setOpen(!open),
        style: { display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', userSelect: 'none' },
      }, h('span', { style: { fontWeight: 600 } }, '自主压缩工具'),
        h('span', { style: { marginLeft: 'auto', fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, open ? '收起 ▴' : '展开 ▾')))

      if (!v) { kids.push(h('div', { key: 'w', style: Object.assign({}, muted, { marginTop: 4 }) }, '等待 Host 投影（dshCompactTool）…')); return h('div', { style: box }, kids) }
      const active = !!v.active
      const undone = !!v.undone
      if (active) kids.push(h('div', { key: 's', style: Object.assign({}, muted, { marginTop: 4 }) }, '生效 rev ' + v.rev + '｜已压第 1–' + v.throughFloor + ' 层｜' + v.shadowedCount + ' 个节点｜约 ' + fmt(v.shadowedTokens) + ' token'))
      else if (undone) kids.push(h('div', { key: 's', style: Object.assign({}, muted, { marginTop: 4 }) }, '已撤回（最近一次 rev ' + v.rev + '）'))
      else kids.push(h('div', { key: 's', style: Object.assign({}, muted, { marginTop: 4 }) }, '暂无压缩记录。模型可用 compress_context 两步式压缩较早的楼层。'))

      if (open && (active || undone) && v.summary) {
        let dir = v.archiveDir || ''
        if (!dir && v.archiveRoot && props.sessionId && v.rev) dir = String(v.archiveRoot).replace(/[\\/]+$/, '') + '\\' + String(props.sessionId).slice(-8) + '\\rev-' + v.rev
        if (dir) kids.push(h('div', { key: 'dir', style: Object.assign({}, muted, { marginTop: 8, fontSize: 12, wordBreak: 'break-all' }) }, '原文归档：', h('span', { style: mono }, dir)))
        kids.push(h('div', { key: 'sh', style: sec }, '摘要正文'))
        kids.push(h('pre', { key: 'sum', style: pre }, v.summary))
        if (v.floors && v.floors.length) {
          kids.push(h('div', { key: 'fh', style: sec }, '楼层索引（' + v.floors.length + ' 层）'))
          kids.push(h('div', { key: 'fl', style: scroll }, v.floors.map((f) => h('div', { key: f.floor, style: floorRow },
            h('span', { style: floorNo }, '第 ' + f.floor + ' 层'),
            h('span', { style: { flex: 1, minWidth: 0, lineHeight: 1.5 } }, f.about, f.key ? h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, '｜' + f.key) : null)))))
        }
        if (v.history && v.history.length) {
          kids.push(h('div', { key: 'hh', style: sec }, '修订历史'))
          kids.push(h('div', { key: 'hl' }, v.history.map((x) => h('div', { key: x.rev, style: histRow },
            'rev ' + x.rev + '｜压到第 ' + x.throughFloor + ' 层｜' + x.shadowedCount + ' 个节点｜约 ' + fmt(x.shadowedTokens) + ' token' + (x.rev === v.rev ? '｜当前' : '')))))
        }
      }
      return h('div', { style: box }, kids)
    }
    function SettingsPage() {
      const page = { maxWidth: 720, padding: '4px 2px', color: 'var(--dsw-alias-label-primary)', fontSize: 13, lineHeight: 1.75 }
      const h2 = { fontSize: 14, fontWeight: 600, margin: '16px 0 6px' }
      const item = { margin: '2px 0' }
      const code = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 12 }
      return h('div', { style: page },
        h('div', { style: muted }, '模型自主压缩上下文：compress_context 两步式写入原生 checkpoint；支持撤回（副本式恢复）、按楼层取回原文、查看状态。'),
        h('div', { style: h2 }, '工具'),
        h('div', { style: item }, h('span', { style: code }, 'compress_context'), '：两步式。先只传 through_floor 拿 guide + 楼层清单（不写入）；按规范写好 overview + floor_notes 后再调一次才写入。'),
        h('div', { style: item }, h('span', { style: code }, 'undo_compression'), '：分叉式撤回——从压缩点之前的日志边界分叉出一个新会话（上下文前缀与压缩前逐字一致，可命中旧缓存）；不重灌原文、不花 token，原会话保持压缩态。'),
        h('div', { style: item }, h('span', { style: code }, 'extract_floors'), '：按楼层号从归档取回原文（只读），支持 keyword / save / max_chars。'),
        h('div', { style: item }, h('span', { style: code }, 'compression_status'), '：查看修订列表、生效 rev、楼层数、归档路径。'),
        h('div', { style: h2 }, '默认配置'),
        h('div', { style: item }, '归档保留 14 天（懒清理）· 要求 overview 含 Lost Detail 节 · 返回内容脱敏 · 内联取回上限 12000 字'),
        h('div', { style: h2 }, '归档位置'),
        h('div', { style: item }, 'DSH_COMPACT_ARCHIVE_DIR 环境变量，否则 <DSH profile 目录>/compact-archive/，再否则 ~/.dsh-compact-archive/'),
        h('div', { style: h2 }, '说明'),
        h('div', { style: item, color: 'var(--dsw-alias-label-secondary)' }, '不顶掉 ctx.compaction：自动压缩、/compact、溢出恢复照旧。压缩后原文归档可随时 extract_floors 取回。'),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
          name: 'conversation.session.panel.section', id: 'dsh-compact-tool', order: 20, label: () => '上下文压缩',
        }, CompactCard))
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'dsh-compact-tool', order: 70, label: () => '自主压缩工具',
        }, SettingsPage))
      },
    }
  },
})