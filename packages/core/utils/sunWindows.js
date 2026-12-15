'use strict'

// 只在连续轨道弧段内求极值和根。所有局部自变量均为当日浮点秒，
// 合并和归属用绝对 UTC 毫秒。与通用 findWindows 的等步长翻转判据相互独立。
const { fminBrent } = require('./access/accessCore.js')
const { approximateDec } = require('./sunAstronomy.js')
const { overlayVersion } = require('./orbitPos.js')
const DAY = 86400000, RAD = Math.PI / 180
let generation = 0
function reset() {
  generation++
  for (const k of Object.keys(stats)) stats[k] = 0
}
const stats = { propagations: 0, directions: 0, interpolations: 0 }
const clamp = x => Math.max(-1, Math.min(1, x))
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const dec = u => Math.asin(clamp(u[2])) / RAD

// 相同 spec 的缓存只含站址无关的地固位置。注入的自定义源与样本表按对象隔离。
// 不序列化数 MB 的 typed arrays，星历库变更及不同算法版本不能复用。
function trackFor(src, ctx, spec) {
  // 直接输入的采样数组可被原地编辑；仅当调用方显式固定轨道源（IPC 批次）
  // 才跨调用共享表缓存。普通 OMM/TLE/六根数按值建键。
  const store = !ctx?.orbitSource && (spec.samples || spec.table) ? null : ctx?.satTrack
  const key = ctx?.orbitSource || (store && JSON.stringify(spec))
  const version = overlayVersion()
  let track = store?.get(key)
  if (track && track.version === version && track.generation === generation) return track
  const samples = new Map()
  function point(ms, arc) {
    const cached = samples.get(ms)
    if (cached && cached.source === arc.source && cached.first === arc.firstMs) return cached.p
    stats.propagations++
    const p = src.posEcefKm(ms, arc)
    if (!p || !Number.isFinite(p[0] + p[1] + p[2])) return null
    samples.set(ms, { source: arc.source, first: arc.firstMs, p })
    if (samples.size > 32768) samples.delete(samples.keys().next().value)
    return p
  }
  // 局部四点三次插值，步长随近地点运动的特征时标 (1-e)^(3/2) 缩短。
  // 外部样本走自己的 Hermite/Lagrange 插值。源边界附近退回本弧直接传播。
  const h = Math.max(1, Math.floor((src.summary.inclDeg > 25 ? 120 : 240) *
    Math.pow(1 - (src.summary.ecc || 0), 1.5))) * 1000
  function at(ms, arc, out) {
    if (arc.kind !== 'sgp4' || !arc.source) return point(ms, arc)
    const t = Math.floor(ms / h) * h
    if (t - h < arc.start || t + 2 * h > arc.end || ms === t) return point(ms, arc)
    const a = point(t - h, arc), b = point(t, arc), c = point(t + h, arc), d = point(t + 2 * h, arc)
    if (!a || !b || !c || !d) return point(ms, arc)
    stats.interpolations++
    const u = (ms - t) / h
    const w0 = -u * (u - 1) * (u - 2) / 6, w1 = (u + 1) * (u - 1) * (u - 2) / 2
    const w2 = -(u + 1) * u * (u - 2) / 2, w3 = (u + 1) * u * (u - 1) / 6
    for (let i = 0; i < 3; i++) out[i] = w0 * a[i] + w1 * b[i] + w2 * c[i] + w3 * d[i]
    return out
  }
  track = { version, generation, at, point, src }
  if (store) {
    store.set(key, track)
    if (store.size > 3) store.delete(store.keys().next().value)
  }
  return track
}

function root(fn, a, b) {
  // a 在窗外，b 在窗内。对称中点消除只取内侧的偏差。
  while (Math.abs(b - a) > 0.002) {
    const m = (a + b) / 2
    if (fn(m) > 0) b = m
    else a = m
  }
  return (a + b) / 2
}

function extremum(fn, a, b, sign) {
  const e = fminBrent(x => sign * fn(x), a, b, 0.0005)
  const left = sign * fn(a), right = sign * fn(b)
  if (left < e.fx && left <= right) return a
  return right < e.fx ? b : e.x
}

// 每个平滑小段分别搜索凸起与凹陷，两端同号也可能存在两条边界。
// 仰角与角距分别求交，避免条件最小值的尖点移动真实最近接近时刻。
function positive(fn, a, b, visit, convexPeak = false) {
  const l = fn(a), r = fn(b)
  if (l > 0 && r > 0) {
    if (!convexPeak) {
      const dip = extremum(fn, a, b, 1)
      if (fn(dip) < 0) {
        visit(a, root(fn, dip, a))
        visit(root(fn, dip, b), b)
        return
      }
    }
    visit(a, b)
  } else if (l > 0) visit(a, root(fn, b, a))
  else if (r > 0) visit(root(fn, a, b), b)
  else {
    const peak = extremum(fn, a, b, -1)
    if (fn(peak) > 0) visit(root(fn, a, peak), root(fn, b, peak), peak)
  }
}

// 球面余弦公式给出经差的上界。一天内太阳视时相对匀速 360°/日的
// 漂移小于 0.2°，留 0.3° 兼顾极移、站心视差和舍入。枚举相邻三圈覆盖午夜。
function hourRanges(day, axis, cone, lo, hi, visit) {
  const c = Math.hypot(axis[0], axis[1]) * Math.cos(24 * RAD)
  if (cone >= 90 || c < 1e-8) return visit(lo, hi)
  const width = 240 * (0.3 + Math.acos(clamp(1 - 2 * Math.sin(cone * RAD / 2) ** 2 / c)) / RAD)
  if (width >= 43200) return visit(lo, hi)
  const center = ((day.ra0 - Math.atan2(axis[1], axis[0]) / RAD + 360) % 360) * 240
  for (let t = center - 86400; t < hi + width; t += 86400) {
    const a = Math.max(lo, t - width), b = Math.min(hi, t + width)
    if (a < b) visit(a, b)
  }
}

function stationDirection(p, stn, out) {
  const x = p[0] - stn[0], y = p[1] - stn[1], z = p[2] - stn[2]
  const range = Math.sqrt(x*x + y*y + z*z)
  out[0] = x / range; out[1] = y / range; out[2] = z / range
  return range
}

function search({ start, end, fixed, stn, up, track, radio, astro, sysTemp, degradationAt, checkAbort, pointingAzDeg = 0, pointingElDeg = 0, lon = 0 }) {
  const from = start - DAY, to = end + DAY
  const src = track?.src
  let arcs
  if (src?.arcs) arcs = src.arcs(from, to)
  else arcs = [{ start: Math.max(from, src?.span?.startMs ?? from), end: Math.min(to, src?.span?.endMs ?? to),
    speed: fixed ? 0 : 12, kind: fixed ? 'slot' : 'ephem' }]
  const covered = new Float64Array((end - start) / DAY)
  const windows = []
  const sun = [0, 0, 0], sat = [0, 0, 0], p = [0, 0, 0], axis = [0, 0, 0]
  let failed = false
  // 实际波束轴在站点 ENU 下偏离跟踪方向。两次转动的角度绝对值之和
  // 给出偏移的上界。仰角仍由未偏移的卫星几何方向计算。
  const da = pointingAzDeg * RAD, de = pointingElDeg * RAD
  const east = [-Math.sin(lon * RAD), Math.cos(lon * RAD), 0]
  const north = [-up[2] * east[1], up[2] * east[0], Math.hypot(up[0], up[1])]
  const offsetAxis = [0, 0, 0]
  function boresight(u) {
    if (!da && !de) return u
    const az = Math.atan2(dot(u, east), dot(u, north)) + da
    const el = Math.asin(clamp(dot(u, up))) + de
    const e = Math.sin(az) * Math.cos(el), n = Math.cos(az) * Math.cos(el), z = Math.sin(el)
    for (let k = 0; k < 3; k++) offsetAxis[k] = e * east[k] + n * north[k] + z * up[k]
    return offsetAxis
  }
  const offset = Math.abs(pointingAzDeg) + Math.abs(pointingElDeg)
  const bound = radio.maxUpperDeg + offset
  for (const arc of arcs) {
    for (let date = Math.floor(arc.start / DAY) * DAY; date < arc.end; date += DAY) {
      checkAbort?.()
      const a = Math.max(0, (arc.start - date) / 1000)
      const b = Math.min(86400, (arc.end - date) / 1000)
      if (date >= start && date < end) covered[(date - start) / DAY] += b - a
      const coarseDec = approximateDec(date)
      let day, model
      function piece(lo, hi) {
        let radius = 0, center = fixed
        if (!fixed) {
          const pos = track.point(date + (lo + hi) * 500, arc)
          if (!pos) {
            failed = true
            if (hi - lo > 300) {
              piece(lo, (lo + hi) / 2)
              piece((lo + hi) / 2, hi)
            }
            return
          }
          const rho = stationDirection(pos, stn, axis)
          // 整段卫星位置位于以中点为心，半径 Vmax·Δt/2 的球内。
          const ratio = arc.speed * (hi - lo) / (2 * rho)
          radius = ratio >= 1 ? 180 : Math.asin(ratio) / RAD
          center = axis
        }
        const d = dec(center)
        if (Math.abs(coarseDec - d) > radius + bound + 0.5) return
        day ||= astro.dayAt(date)
        if (d < day.decLo - radius - bound - 0.004 || d > day.decHi + radius + bound + 0.004) return
        hourRanges(day, center, radius + bound, lo, hi, (l, h) => {
          // 只对真实候选日反解射电门限。
          model ||= radio.modelAt(date, day.diam)
          if (!(model.thetaTh > 0)) return
          const limit = 4 * Math.sin(Math.min(180, model.thetaTh) * RAD / 2) ** 2
          const satAt = s => {
            if (fixed) return fixed
            const pos = track.at(date + s * 1000, arc, p)
            if (!pos) { failed = true; return null }
            stationDirection(pos, stn, sat)
            return sat
          }
          const sunAt = s => {
            stats.directions++
            return astro.direction(day, s, stn, sun)
          }
          // 平方弦长在零角距附近仍保留有效位，Brent 的二次插值也能快速收敛。
          const proximity = s => {
            const view = satAt(s)
            if (!view) return -10
            const u = boresight(view)
            const v = sunAt(s)
            return limit - ((u[0]-v[0])**2 + (u[1]-v[1])**2 + (u[2]-v[2])**2)
          }
          const elevation = s => { const u = satAt(s); return u ? dot(u, up) : -1 }
          // 与运行表保持相同的太阳中心可见界，约 −0.28648°。全盘开关，不加大气折射。
          const sunlight = s => dot(sunAt(s), up) + 0.005
          function append(x, y, peak) {
            if (!(x < y)) return
            const t = peak ?? extremum(proximity, x, y, -1)
            let best = t
            // 边界中点可能位于几何地平线外侧不足 1 ms，峰值须在可见侧。
            if (elevation(t) <= 0 || sunlight(t) <= 0 || proximity(t) <= 0) best = t + Math.sign((x+y)/2 - t) * Math.min(0.002, (y-x)/2)
            if (!(elevation(best) > 0 && sunlight(best) > 0 && proximity(best) > 0)) return
            const sep = 2 * Math.asin(Math.sqrt(Math.max(0, limit - proximity(best))) / 2) / RAD
            const cn = degradationAt(sep, model, sysTemp)
            const startMs = date + x * 1000, endMs = date + y * 1000
            const prev = windows[windows.length - 1]
            const w = { startMs, endMs, peakMs: date + best * 1000, sep, cn, model, arc, day }
            if (prev && startMs <= prev.endMs) {
              // 真空隙即使只有 1 ms 也保留。跨日流量可变，比较两侧实际恶化。
              if (cn > prev.cn || (cn === prev.cn && sep < prev.sep)) {
                w.startMs = prev.startMs
                windows[windows.length - 1] = w
              } else prev.endMs = endMs
            } else windows.push(w)
          }
          const clear = Math.asin(clamp(dot(center, up))) / RAD > radius + model.thetaTh + offset + 0.01
          function intersect(x, y, peak) {
            if (clear) return append(x, y, peak)
            // 可见性极大点未必是最近接近点。对裁切后的交集重新求极值。
            const visible = (i, j) => positive(sunlight, i, j, (a, b) => append(a, b))
            if (fixed) visible(x, y)
            else positive(elevation, x, y, visible)
          }
          const step = fixed ? 7200 : arc.kind === 'sgp4'
            ? Math.max(30, Math.floor(600 * (1 - (src.summary.ecc || 0)) ** 1.5))
            : Math.min(120, arc.source?.stepMs / 1000 || 120)
          for (let x = l; x < h;) {
            const next = Math.min(x + step, h)
            positive(proximity, x, next, intersect, fixed && model.thetaTh < 45)
            x = next
          }
        })
      }
      // 常规 GEO 用 3 小时球冠。高倾角、近地点和外部星历按速度界自适应缩小。
      const stride = fixed ? 86400 : arc.speed < 0.6 ? 10800 : arc.speed < 2 ? 3600 : 900
      for (let lo = a; lo < b; lo += stride) piece(lo, Math.min(lo + stride, b))
    }
  }
  const coverageDays = covered.filter(v => v > 0).length
  const partialDays = covered.filter(v => v > 0 && v < 86400 - 1e-8).length
  const records = windows.filter(w => w.startMs >= start && w.startMs < end)
  const truncated = windows.some(w => w.startMs === from && w.endMs > start || w.startMs < end && w.endMs === to)
  return { records, coverageDays, partialDays, scanDays: covered.length, failed, truncated, arcs }
}

module.exports = { trackFor, search, stats, reset }
