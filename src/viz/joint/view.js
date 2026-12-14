// 时间轴使用绝对毫秒。像素只参与绘制、命中与导航，不写回区间。
import { tzParts, tzOffMin } from '../../shared/tz.js'
import { mergeWindows } from './engine.js'

export const span = w => w.endMs - w.startMs
export const midpoint = w => w.startMs + span(w) / 2
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
export const fraction = (t, w) => (t - w.startMs) / span(w)
export const at = (x, w) => w.startMs + x * span(w)
export const contains = (w, t) => w.startMs <= t && t < w.endMs

export function viewport(bounds, startMs, length) {
  const width = Math.min(span(bounds), Math.max(5, length))
  const t = clamp(startMs, bounds.startMs, bounds.endMs - width)
  return { startMs: t, endMs: t + width }
}
export function zoom(bounds, current, anchor, scale) {
  const width = clamp(span(current) * scale, 5, span(bounds))
  return viewport(bounds, at(anchor, current) - anchor * width, width)
}
export function focused(bounds, w) {
  const width = Math.max(5, span(w) * 2)
  return viewport(bounds, midpoint(w) - width / 2, width)
}
export function project(w, range, width) {
  if (w.endMs <= range.startMs || w.startMs >= range.endMs || !(span(w) > 0)) return null
  const x = Math.max(0, fraction(w.startMs, range)) * width
  const length = (Math.min(range.endMs, w.endMs) - Math.max(range.startMs, w.startMs)) * width / span(range)
  return { x, length, tick: length < 1 }
}

// 小于一像素的空档独占下缘刻线，窄窗独占上缘刻线；密集事件优先找对应刻线，再找实际命中。
export function hitAt(row, t, msPerPx, side = '') {
  let near = null, exact = null, score = Infinity
  for (const [kind, windows] of [['window', row.windows], ['unknown', row.unknown], ['gap', row.gaps]]) {
    for (const w of windows || []) {
      if (contains(w, t)) exact = { kind, w }
      const d = Math.abs(midpoint(w) - t) / msPerPx
      if (span(w) < msPerPx * 4 && d <= 4 && d < score && (!side || side === kind)) {
        score = d
        near = { kind, w }
      }
    }
  }
  return side ? near || exact : exact || near
}

export function adjacentEvent(rows, t, dir) {
  let found = null
  for (const row of rows) for (const list of [row.windows, row.unknown, row.gaps]) {
    for (const w of list || []) for (const ms of [w.startMs, w.endMs]) {
      if ((ms - t) * dir > 0 && (found == null || (ms - found) * dir < 0)) found = ms
    }
  }
  return found
}

const pad = n => String(n).padStart(2, '0')
export function stamp(ms, tz, detail = 'full') {
  if (!Number.isFinite(ms)) return ''
  const p = tzParts(Math.round(ms), tz)
  const day = pad(p.mo) + '-' + pad(p.d)
  const hm = pad(p.h) + ':' + pad(p.mi)
  const hms = hm + ':' + pad(p.s)
  const precise = hms + '.' + String(p.ms).padStart(3, '0')
  if (detail === 'date') return day + ' ' + hm
  if (detail === 'time') return hms
  if (detail === 'ms') return precise
  return p.y + '-' + day + ' ' + precise
}

const scales = [
  1, 2, 5, 10, 20, 50, 100, 200, 500,
  ...[1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 604800].map(x => x * 1000)
]
export function ticks(range, width, tz) {
  const duration = span(range)
  const cross = stamp(range.startMs, tz).slice(0, 10) !== stamp(range.endMs, tz).slice(0, 10)
  const interval = duration * (cross || duration < 30000 ? 116 : 90) / Math.max(1, width)
  const step = scales.find(x => x >= interval) || Math.ceil(interval / 86400000) * 86400000
  const off = tzOffMin(tz, range.startMs) * 60000
  const start = Math.ceil((range.startMs + off) / step) * step - off
  const detail = step < 1000 || duration < 30000 ? 'ms' : (cross && step >= 60000) || duration >= 86400000 ? 'date' : 'time'
  const out = []
  for (let ms = start; ms <= range.endMs; ms += step) {
    out.push({ ms, label: stamp(ms, tz, detail), x: fraction(ms, range) * width })
  }
  return out
}

export function groupInfo(resources) {
  const byId = new Map(), byRelay = new Map()
  for (const r of resources) {
    byId.set(r.id, r)
    if (!byRelay.has(r.relayId)) byRelay.set(r.relayId, r)
  }
  return { byId, byRelay }
}

// 波束轨道也需要短空档刻线。与联合轨道一样，未知段永远不作中断。
function pathGaps(user, path) {
  const startMs = user.segments[0]?.startMs
  const endMs = user.segments.at(-1)?.endMs
  let last = startMs
  const gaps = []
  for (const w of mergeWindows([...path.candidates, ...path.unknown],startMs,endMs)) {
    if (last < w.startMs) gaps.push({startMs:last, endMs:w.startMs})
    last = w.endMs
  }
  if (last < endMs) gaps.push({startMs:last,endMs})
  return gaps
}

export function timelineRows(users, resources, comparisons, selected, collapsed, T) {
  const out = [], refs = new Map()
  for (const c of comparisons) {
    if (!refs.has(c.userId)) refs.set(c.userId, [])
    refs.get(c.userId).push(c)
  }
  for (const u of users) {
    const userId = u.id, open = selected === userId && !collapsed
    out.push({ label: u.name + ' · ' + T('联合', 'Union'), userId, type: 'union', open, windows: u.windows, unknown: u.unknown, gaps: u.gaps })
    if (!open) continue
    for (const relay of u.relays) {
      const r = resources.byRelay.get(relay.relayId)
      const paths = u.paths.filter(p => p.relayId === relay.relayId)
      const single = paths.length === 1 && !r?.beam && !r?.antenna
      out.push({ ...relay, label: r?.relayName || relay.relayId, userId, type: 'relay', resourceId: single ? paths[0].resourceId : relay.relayId, color: r?.color })
      if (!single) for (const p of paths) {
        const x = resources.byId.get(p.resourceId)
        out.push({ label: [x?.antenna, x?.beam, x?.pol].filter(Boolean).join(' · ') || p.resourceId, type: 'beam', color: x?.color, userId, resourceId: p.resourceId, windows: p.candidates, unknown: p.unknown, gaps:pathGaps(u,p) })
      }
    }
    for (const c of refs.get(userId) || []) {
      const r = resources.byId.get(c.resourceId)
      const name = [r?.relayName, r?.antenna, r?.beam, c.service].filter(Boolean).join(' · ')
      const base = { userId, resourceId: c.resourceId, color: r?.color }
      for (const [type, label] of comparisonKinds(T)) {
        out.push({ ...base, type, label: label + (name ? ' · ' + name : ''), windows: c[type] })
      }
      if (c.unresolved?.length) out.push({ ...base, type:'unresolved', label:T('未确定','Unknown') + (name ? ' · ' + name : ''), unknown:c.unresolved })
    }
  }
  return out
}

export function comparisonKinds(T) {
  return [['external', T('外部', 'External')], ['predicted', T('预测', 'Predicted')], ['intersection', T('交集', 'Intersection')], ['onlyPredicted', T('仅预测', 'Predicted only')], ['onlyExternal', T('仅外部', 'External only')]]
}
