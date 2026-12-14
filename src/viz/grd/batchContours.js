// 与画面共用场、峰值、Whittaker、marching triangles 及交点细化。
// 在天线网格坐标取线，再逐顶点求 WGS84 交点。这样开线端点能落在地平上，
// 不受实时画质、热区、视口裁剪和屏幕上经度展开中心影响。
import {
  gridDir, gridXY, projectGrid, projectLimb, limbPoint, limbMargin, fieldDb, peakRefDb,
  bandGeometry, refineAtDens, edgeRefineFor, stitchLoops, groundLookAngles
} from './coverage.js'
import { whittakerBeam, upsampledPts, clampDensity } from './whittaker.js'
import { geodeticToEcef } from '../wgs84.js'
import { serializeItuGxt } from '../gxt/serialize.js'
import { serializeKml } from '../kml/serialize.js'

const wrap = x => x >= -180 && x < 180 ? x : ((x % 360) + 540) % 360 - 180
const equal = (a, b) => a[0] === b[0] && a[1] === b[1]
const msg = (o, zh, en) => o.lang === 'en' ? en : zh

// 经纬度只在最终写盘时量化，拼接使用比渲染细 1000 倍的端点键（约 5.6 mm）。
function projectChains(segments, igrid, basis) {
  const lines = []
  const dir = ([x, y]) => gridDir(igrid, x, y)
  const point = p => [wrap(p.lon) * 1000, p.lat * 1000]
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  function horizon(a, b) {
    for (let i = 0; i < 40; i++) {
      const m = mid(a, b)
      if (limbMargin(dir(m), basis) >= 0) a = m
      else b = m
    }
    return point(limbPoint(dir(a), basis))
  }
  function segment(a, b, p, q) {
    if (p.vis < 0 && q.vis < 0) {
      const m = mid(a, b), r = projectLimb(dir(m), basis)
      if (r.vis >= 0) { segment(a, m, p, r); segment(m, b, r, q) }
      return
    }
    const x = p.vis < 0 ? horizon(b, a) : point(p)
    const y = q.vis < 0 ? horizon(a, b) : point(q)
    if (!equal(x, y)) lines.push([x, y])
  }
  for (const [a, b] of segments) segment(a, b, projectLimb(dir(a), basis), projectLimb(dir(b), basis))
  return stitchLoops(lines).map(chain => {
    const head = chain[0], tail = chain.at(-1)
    if (Math.hypot(head[0] - tail[0], head[1] - tail[1]) < 0.00008) chain[chain.length - 1] = head
    return chain.map(([x, y]) => [x / 1000, y / 1000])
  })
}

// 跨经线的闭合线也保留为一条逻辑轮廓，由相邻的 LineString 组成，绝不补穿越地图的弦。
export function splitDateLine(path) {
  const parts = [[path[0]]]
  for (let i = 1; i < path.length; i++) {
    const [x, y] = path[i - 1], [u, v] = path[i]
    if (Math.abs(u - x) > 180) {
      const cut = x < 0 ? -180 : 180
      const lat = y + (v - y) * (cut - x) / (u + cut * 2 - x)
      if (x !== cut) parts.at(-1).push([cut, lat])
      parts.push([[-cut, lat]])
    }
    if (!equal(parts.at(-1).at(-1), path[i])) parts.at(-1).push(path[i])
  }
  return parts.filter(p => p.length > 1)
}

function hex(color) {
  const m = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(color)
  return m ? '#' + m.slice(1).map(v => Number(v).toString(16).padStart(2, '0')).join('') : color
}

// 每条曲线独立做 Ramer–Douglas–Peucker，误差按三维 ECEF 点到弦的距离计。
// 只在 ITU 点数超过上限且用户允许容差时启用，保持开线端点与闭环。
export function simplifyGxt(p, toleranceKm) {
  const xyz = p.map(([x, y]) => geodeticToEcef(x, y))
  const mark = new Uint8Array(p.length)
  const stack = [[0, p.length - 1]]
  while (stack.length) {
    const [i, j] = stack.pop()
    mark[i] = mark[j] = 1
    const a = xyz[i], b = xyz[j]
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2]
    const den = dx * dx + dy * dy + dz * dz || 1
    let best = -1, max = toleranceKm ** 2
    for (let k = i + 1; k < j; k++) {
      const x = xyz[k][0] - a[0], y = xyz[k][1] - a[1], z = xyz[k][2] - a[2]
      const t = Math.max(0, Math.min(1, (x * dx + y * dy + z * dz) / den))
      const d = (x - dx * t) ** 2 + (y - dy * t) ** 2 + (z - dz * t) ** 2
      if (d > max) { best = k; max = d }
    }
    if (best >= 0) stack.push([i, best], [best, j])
  }
  const out = p.filter((_, i) => mark[i])
  return equal(p[0], p.at(-1)) && out.length < 4 ? p : out
}

function peakPoint(beam, field, cfg, igrid, basis) {
  const { grid: g, an } = beam
  const az = g.XS + (field.maxIdx % g.NX) * (g.XE - g.XS) / (g.NX - 1)
  const el = g.YS + Math.floor(field.maxIdx / g.NX) * (g.YE - g.YS) / (g.NY - 1)
  const onAxis = an && cfg.pathLoss === 'none' &&
    (cfg.pol === 'RSS' || (!an.cp || an.basis === 'circ') && cfg.pol === 'P' + (an.coSlot || 1))
  const hit = projectLimb(onAxis ? gridDir(6, an.az, an.el) : gridDir(igrid, az, el), basis)
  return hit.vis >= 0 ? [[wrap(hit.lon), hit.lat]] : []
}

export function batchBeam(ctx, entry, o) {
  const { basis, igrid, settings: cfg, satName, antName, meta } = ctx
  if (!basis || ctx.noEph) throw new Error(msg(o, '星历不可用', 'Ephemeris unavailable'))
  const dens = clampDensity(cfg.whitDens)
  const pts = upsampledPts(entry.beam, dens)
  if (pts > 8e6) throw new RangeError(msg(o, '单波束网格超限 ', 'Beam grid exceeds limit ') + pts + ' > 8000000')
  const beam = whittakerBeam({ ...entry.beam, grid: { ...entry.beam.grid } }, dens)
  const { grid, P1, P2 } = beam
  const proj = cfg.pathLoss === 'none' ? null : projectGrid(grid, igrid, basis, null, null, true)
  const field = fieldDb({ P1, P2, NX: grid.NX, NY: grid.NY }, proj, { ...cfg, hNadir: meta.satAlt })
  const peak = peakRefDb(beam, field, cfg.pol, cfg.gainOffset, cfg.pathLoss)
  if (!Number.isFinite(peak)) throw new Error(msg(o, '无有效方向图数据', 'No valid field'))
  const ref = cfg.ctype === 'abs' ? 0 : cfg.ctype === 'relInput' ? +cfg.refDb || 0 : peak
  const levels = cfg.levels.map(l => ({ ...l, abs: +l.v + ref })).sort((a, b) => a.abs - b.abs)
  const values = levels.map(l => l.abs)
  const rf = !proj && refineAtDens(beam) ? edgeRefineFor(beam, field, values, cfg.pol, cfg.gainOffset) : null
  const { gx, gy } = gridXY(grid)
  const { lines } = bandGeometry({ ...field, lon: gx, lat: gy }, values, false, null, null, 1, rf)
  const contours = []
  const itu = o.format === 'gxt'
  const dg = itu ? 4 : o.digits
  for (let i = 0; i < lines.length; i++) {
    const l = levels[i]
    for (let p of projectChains(lines[i], igrid, basis)) {
      const closed = equal(p[0], p.at(-1))
      if (itu && !closed && [p[0], p.at(-1)].some(([x, y]) =>
        Math.abs(groundLookAngles(meta.satLon, meta.satLat, meta.satAlt, x, y).el) > 0.001)) {
        throw new Error(msg(o, 'GXT 未闭合等值线的端点不在地平线上', 'GXT open contour ends off horizon') + ' (' + l.v + ' dB)')
      }
      p = p.map(([x, y]) => [wrap(+x.toFixed(dg)), +y.toFixed(dg)]).filter((a, j, arr) => !j || !equal(a, arr[j - 1]))
      if (p.length < 2) continue
      if (closed && p.length < 4) throw new Error(msg(o, '坐标精度不足', 'Insufficient coordinate precision'))
      const c = { g: +l.v, abs: l.abs, color: hex(l.lineColor || l.color), name: l.name, p }
      if (!itu && (!closed || p.some(([x], j) => j && Math.abs(x - p[j - 1][0]) > 180))) c.parts = splitDateLine(p)
      contours.push(c)
    }
  }
  if (!contours.length) throw new Error(msg(o, '无有效等值线', 'No valid contours'))
  const bore = o.bore ? peakPoint(beam, field, cfg, igrid, basis) : []
  const result = { name: entry.name, seq: entry.seq, satName, antName, lon: wrap(meta.satLon), contours, bore, peak, epoch: o.epoch,
    ctype: cfg.ctype, refDb: cfg.refDb, pol: cfg.pol, gainOffset: cfg.gainOffset, pathLoss: cfg.pathLoss }
  if (itu) {
    const n = contours.reduce((s, c) => s + c.p.length, 0)
    if (o.tolerance > 0 && 2 * n >= Math.min(7840, 7967 - 10 * contours.length - 2 * bore.length)) {
      for (const c of contours) c.p = simplifyGxt(c.p, o.tolerance)
      result.simplified = true
    }
  }
  return result
}

export function batchFile(beams, o) {
  if (o.format === 'gxt') return serializeItuGxt(beams, o)
  return serializeKml(beams, { batch: true, digits: o.digits, colors: o.colors, name: beams[0].antName, fill: false,
    peakName: b => b.name + msg(o, ' 波束峰值点', ' peak') })
}
