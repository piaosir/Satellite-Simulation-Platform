import { uiFontStack, DOC_FONT_STACK } from '../shared/lbFont.js'
import { PAPER } from '../shared/paperTheme.js'
import { compact, position, xTicks, yScale } from './plotScale.js'

export const LEFT = 48, RIGHT = 22
export const TOP = 14, BOTTOM = 39

function inks(ctx, paper) {
  if (paper) return { bg: PAPER.bg, text: PAPER.text, axis: PAPER.textMuted, grid: '#dedede', pick: PAPER.accentUi }
  const style = getComputedStyle(ctx.canvas)
  const css = name => style.getPropertyValue(name).trim()
  return { bg: css('--bg'), text: css('--text'), axis: css('--text-muted'), grid: css('--border'), pick: css('--accent-ui') }
}

// 屏幕和报告用同一批样点、可见曲线与缩放范围。纸上只保留固定读数，不导出悬停和框选。
export function drawPlot(ctx, width, height, model, paper = false) {
  const { points, lines, axisTitle, range, unit, stationPoint, probe, selection } = model
  const pal = inks(ctx, paper)
  const color = line => paper ? PAPER.series[line.slot] : line.color
  const stack = paper ? DOC_FONT_STACK : uiFontStack()
  const font = (size, weight = 400) => weight + ' ' + size + 'px ' + stack
  const left = paper ? 74 : LEFT, right = width - (paper ? 38 : RIGHT)
  const top = paper ? 88 : TOP, bottom = height - (paper ? 60 : BOTTOM)
  const w = right - left, h = bottom - top
  ctx.fillStyle = pal.bg
  ctx.fillRect(0, 0, width, height)
  if (!points.length || !range || w <= 0 || h <= 0) return
  const scale = yScale(points, lines)
  const X = x => left + position(x, range) * w
  const Y = y => bottom - (y - scale.min) / (scale.max - scale.min) * h
  function stroke(x1, y1, x2, y2) {
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke()
  }

  if (paper) {
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle'
    ctx.fillStyle = pal.text; ctx.font = font(21, 600)
    ctx.fillText(model.title, left, 24, w)
    ctx.font = font(15)
    lines.forEach((line, i) => {
      const x = left + w * i / lines.length
      ctx.strokeStyle = color(line); ctx.lineWidth = 3
      stroke(x, 56, x + 25, 56)
      const v = (probe || stationPoint)?.values[line.key]
      const label = line.label + (Number.isFinite(v) ? '  ' + v.toFixed(line.digits) + ' ' + unit : '')
      ctx.fillText(label, x + 34, 56, w / lines.length - 38)
    })
  }

  ctx.strokeStyle = pal.grid; ctx.fillStyle = pal.axis; ctx.lineWidth = 1
  ctx.font = font(paper ? 15 : 11)
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle'
  const count = Math.round((scale.max - scale.min) / scale.step)
  for (let i = 0; i <= count; i++) {
    const y = scale.min + i * scale.step
    stroke(left, Y(y), right, Y(y))
    ctx.fillText(compact(y), left - 7, Y(y), left - 10)
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'top'
  for (const t of xTicks(range, w, s => ctx.measureText(s).width, left, width - right)) {
    const x = left + t.px
    ctx.globalAlpha = t.label ? 1 : 0.38
    stroke(x, top, x, bottom)
    ctx.globalAlpha = 1
    if (!t.label) continue
    ctx.fillText(t.label, left + t.labelX, bottom + (paper ? 8 : 5))
  }
  ctx.strokeStyle = pal.axis
  stroke(left, top, left, bottom); stroke(left, bottom, right, bottom)
  ctx.fillStyle = pal.text; ctx.font = font(paper ? 16 : 12)
  ctx.textBaseline = 'bottom'
  ctx.fillText(axisTitle, (left + right) / 2, height - (paper ? 8 : 3))
  ctx.save()
  ctx.translate(paper ? 14 : 9, (top + bottom) / 2); ctx.rotate(-Math.PI / 2)
  ctx.textBaseline = 'middle'; ctx.fillText(unit, 0, 0); ctx.restore()

  // 缺测断线，孤立样点仍保留。尾段虚线与下一个非外推点之间也用虚线。
  const lw = paper ? 2.8 : 1.9
  ctx.lineJoin = 'round'
  const focus = lines.find(l => l.key === model.highlight)
  const combined = lines.some(l => l.key === 'totalAtten')
  for (const line of lines) {
    // 降雨与总衰减可能相差不到一个像素。保留真实纵坐标，让底层线的边缘仍然可见。
    ctx.globalAlpha = focus && line !== focus ? 0.18 : 1
    ctx.lineWidth = lw * (line === focus ? 1.6 : !focus && line.key === 'rainAtten' && combined ? 1.8 : 1)
    ctx.fillStyle = ctx.strokeStyle = color(line)
    ctx.beginPath()
    let prev = null, dashed = false
    for (let i = 0; i < points.length; i++) {
      const p = points[i], v = p.values[line.key]
      if (!Number.isFinite(v)) { prev = null; continue }
      const x = X(p.x), y = Y(v)
      if (!prev) {
        ctx.moveTo(x, y)
        if (!Number.isFinite(points[i + 1]?.values[line.key])) ctx.fillRect(x - lw, y - lw, lw * 2, lw * 2)
      } else {
        const tail = line.tail && (p.extrapolated || prev.extrapolated)
        if (dashed !== tail) {
          ctx.stroke(); ctx.beginPath()
          dashed = tail; ctx.setLineDash(tail ? [4 * lw, 2 * lw] : [])
          ctx.moveTo(X(prev.x), Y(prev.values[line.key]))
        }
        ctx.lineTo(x, y)
      }
      prev = p
    }
    ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1
  }

  function marker(point, filled) {
    if (!point || !Number.isFinite(point.x) || point.x < range.min || point.x > range.max) return
    const x = X(point.x)
    ctx.strokeStyle = filled ? pal.pick : pal.axis
    ctx.lineWidth = paper ? 1.5 : 1
    if (!filled) ctx.setLineDash([3, 3])
    stroke(x, top, x, bottom)
    ctx.setLineDash([])
    for (const line of lines) {
      if (focus && line !== focus) continue
      const y = point.values[line.key]
      if (!Number.isFinite(y)) continue
      ctx.strokeStyle = filled ? pal.bg : color(line)
      ctx.fillStyle = filled ? color(line) : pal.bg
      ctx.lineWidth = paper ? 2 : 1.5
      ctx.beginPath(); ctx.arc(x, Y(y), paper ? 5 : 3.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
    }
  }
  marker(stationPoint, false)
  marker(probe, true)
  if (selection) {
    ctx.fillStyle = pal.pick; ctx.globalAlpha = 0.14
    ctx.fillRect(X(selection[0].x), top, X(selection[1].x) - X(selection[0].x), h)
    ctx.globalAlpha = 1
  }
}
