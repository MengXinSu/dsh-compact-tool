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
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
          name: 'conversation.session.panel.section', id: 'dsh-compact-tool', order: 20, label: () => '上下文压缩',
        }, CompactCard))
      },
    }
  },
})