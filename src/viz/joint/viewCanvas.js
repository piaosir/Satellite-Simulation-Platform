import { fraction, project, stamp, ticks } from './view.js'
import { tzTag } from '../../shared/tz.js'

export const AXIS = 26
export const ROW = 25

// 一块可视区画布，滚动仅绘制相交行。标记在条带的上下缘独立绘制，不能改数据或用命中范围代替真实宽度。
export function paint(canvas, { width, height, left, range, rows, scroll, tz, selected, cursor, T, ratio }) {
  if (!(width && height)) return
  const style = getComputedStyle(canvas)
  const token = name => style.getPropertyValue('--' + name).trim()
  const dim = token('text-muted'), text = token('text'), bg = token('bg')
  const strong = token('accent-ui'), line = token('border'), warning = token('warn')
  const font = token('fs-2') + ' ' + token('font-ui')
  const mono = token('fs-2') + ' ' + token('font-mono')
  const plot = width - left
  const g = canvas.getContext('2d')
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  g.scale(ratio, ratio)
  const rect = (color, x, y, w, h, opacity = 1) => {
    g.fillStyle = color
    g.globalAlpha = opacity
    g.fillRect(x, y, w, h)
    g.globalAlpha = 1
  }
  const label = (s, color, x, y, max) => {
    let val = String(s)
    if (max && g.measureText(val).width > max) {
      while (val.length && g.measureText(val + '…').width > max) val = val.slice(0, -1)
      val += '…'
    }
    g.fillStyle = color
    g.fillText(val, x, y)
  }
  g.textBaseline = 'middle'
  rect(bg, 0, 0, width, height)
  rect(token('surface'), 0, 0, width, AXIS)
  rect(line, left - 1, 0, 1, height)
  rect(line, 0, AXIS - 1, width, 1)
  g.font = mono
  label(stamp(range.startMs, tz).slice(0, 10) + ' ' + tzTag(tz, range.startMs), dim, 8, AXIS / 2, left - 13)
  let last = left - 5
  for (const tick of ticks(range, plot, tz)) {
    const x = left + tick.x
    const half = g.measureText(tick.label).width / 2
    const x0 = Math.max(left + 5, Math.min(x - half, width - 4 - half * 2))
    if (x0 > last && x0 + half * 2 <= width) {
      label(tick.label, dim, x0, AXIS / 2)
      last = x0 + half * 2 + 6
    }
    rect(line, Math.round(x), AXIS - 4, 1, height, .75)
  }
  g.save()
  g.beginPath()
  g.rect(0, AXIS, width, height - AXIS)
  g.clip()
  for (let i = Math.floor(scroll / ROW); i < rows.length; i++) {
    const row = rows[i]
    const y = i * ROW + AXIS - scroll
    if (y >= height) break
    const union = row.type === 'union', color = row.color || strong
    if (union) rect(strong, 0, y, width, ROW, .07)
    rect(line, 0, y + ROW - 1, width, 1, .7)
    g.font = font
    const indent = row.type === 'beam' ? 34 : 19
    if (union) label(row.open ? '▾' : '▸', text, 6, y + 12)
    else rect(color, indent - 11, y + 8, 6, 8)
    label(row.label, union ? text : dim, indent, y + 12, left - indent - 5)
    g.save()
    g.beginPath()
    g.rect(left, y, plot, ROW)
    g.clip()
    const marks = []
    for (const w of row.windows || []) {
      const p = project(w, range, plot)
      if (!p) continue
      const x = p.x + left
      if (p.tick) { marks.push([color, x, y + 2, 12]); continue }
      if (row.type === 'external' || row.type === 'onlyExternal') {
        g.lineWidth = 1.5
        g.strokeStyle = color
        g.setLineDash([5, 2])
        g.strokeRect(x, y + 7, p.length, 10)
        g.setLineDash([])
      } else {
        rect(color, x, y + 6, p.length, 12, union ? .92 : .79)
        if (row.type === 'intersection') rect(text, x, y + 11, p.length, 2)
      }
    }
    for (const w of row.unknown || []) {
      const p = project(w, range, plot)
      if (!p) continue
      const x = p.x + left
      if (p.tick) { marks.push([dim, x, y + 4, 16]); continue }
      rect(dim, x, y + 5, p.length, 14, .23)
      g.save()
      g.beginPath()
      g.rect(x, y + 5, p.length, 14)
      g.clip()
      g.beginPath()
      for (let d = -12; d < p.length; d += 5) {
        g.moveTo(x + d, y + 19)
        g.lineTo(x + d + 12, y + 5)
      }
      g.strokeStyle = dim
      g.stroke()
      g.restore()
    }
    for (const w of row.gaps || []) {
      const p = project(w, range, plot)
      if (!p) continue
      const x = left + p.x
      if (p.tick) marks.push([warning, x, y + 13, 10])
      else rect(warning, x, y + 20, p.length, 2, .85)
    }
    for (const [col, x, top, h] of marks) rect(col, x, top, 1, h)
    if (selected?.userId === row.userId && (selected.resourceId || '') === (row.resourceId || '') &&
      (!selected.track || selected.track === row.type) && (selected.track || union || !!selected.resourceId)) {
      const p = project(selected, range, plot)
      if (p) {
        const x = left + p.x
        rect(text, x, y + 3, p.length, 1)
        rect(text, x, y + 3, 1, 18)
        rect(text, x + p.length, y + 3, 1, 18)
      }
    }
    g.restore()
  }
  g.restore()
  if (cursor >= range.startMs && cursor <= range.endMs) rect(warning, left + fraction(cursor, range) * plot, AXIS - 5, 1.5, height)
}
