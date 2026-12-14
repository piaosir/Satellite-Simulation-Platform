// 扫描一个用户星 × 一个资源。采样器只给物理量与各自的判据，不能用合成 on 替代。
// 时间步长控制检出能力；tolMs 仅控制已夹住的开关边界。输出不保存逐样本数组。
export const SCAN_DEFAULTS = Object.freeze({
  stepSec: 10, tolMs: 1, angStepDeg: 0.1, domRadDeg: 180,
  maxSamples: 1000000, yieldEvery: 1500, headSec: 0, tailSec: 0, minSec: 0
})

const RAD2DEG = 180 / Math.PI
const finite = Number.isFinite
const pause = () => new Promise(resolve => setTimeout(resolve, 0))
const stop = Symbol('scan stopped')
const ANALYSIS = '分析边界', SOURCE = '星历边界', TRUNCATED = '计算截断', BLOCK = '地球遮挡'
const angular = (a, b) => 2 * RAD2DEG * Math.asin(Math.min(1,
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 2))

function sample(r, ms) {
  const los = typeof r?.los === 'boolean' ? r.los : null
  const reason = r?.reason || (los == null ? '星历断档' : '')
  const domain = r?.domain !== false, threshold = r?.threshold !== false
  const on = !los ? (los === null ? null : false) : reason ? null : domain && threshold
  const d = r?.d
  return {
    ms, los, reason, domain, threshold, on, d,
    offDeg: r?.offDeg ?? (d ? Math.atan2(Math.hypot(d[0], d[1]), d[2]) * RAD2DEG : null),
    rangeKm: r?.rangeKm, dir: r?.dir, losMargin: r?.losMargin,
    domainMargin: r?.domainMargin, thresholdMargin: r?.thresholdMargin
  }
}

const changed = (p, q) => p.los !== q.los || p.domain !== q.domain ||
  p.threshold !== q.threshold || p.reason !== q.reason

// 边界落在已采到的精确零点时保留它。否则相邻两侧的二分中点会把一次相切摊开成非零短窗。
function atRoot(p, q) {
  return (p.los !== q.los && p.losMargin === 0) ||
    (p.domain !== q.domain && p.domainMargin === 0) ||
    (p.threshold !== q.threshold && p.thresholdMargin === 0)
}

function constraint(p, q, cut) {
  const causes = new Set(cut ? [cut] : [])
  if (p && q) {
    if (p.los !== q.los) causes.add(p.los == null || q.los == null ? SOURCE : BLOCK)
    if (p.reason !== q.reason) {
      if (p.reason) causes.add(p.reason)
      if (q.reason) causes.add(q.reason)
    }
    if (!p.reason && !q.reason) {
      if (p.domain !== q.domain) causes.add('方向图范围')
      if (p.threshold !== q.threshold) causes.add('方向性门限')
    }
  }
  return [...causes].join('、')
}

function extrema(w, p) {
  if (finite(p.dir)) {
    if (w.maxDir == null || p.dir > w.maxDir) { w.maxDir = p.dir; w.peakMs = p.ms }
    if (w.minDir == null || p.dir < w.minDir) w.minDir = p.dir
  }
  if (finite(p.rangeKm)) {
    if (w.minRangeKm == null || p.rangeKm < w.minRangeKm) w.minRangeKm = p.rangeKm
    if (w.maxRangeKm == null || p.rangeKm > w.maxRangeKm) w.maxRangeKm = p.rangeKm
  }
  if (finite(p.offDeg) && (w.minOff == null || p.offDeg < w.minOff)) w.minOff = p.offDeg
}

// 三点割线斜率之差给出二次插值的极值位置。只在该位置重算真实物理量，
// 曲线本身不参与开窗。支持非均匀采样，尤其是接近角步长下限的情况。
function vertex(p, q, r, key) {
  const a = p[key], b = q[key], c = r[key]
  if (!finite(a) || !finite(b) || !finite(c)) return null
  const h = q.ms - p.ms, k = r.ms - q.ms
  const m = (b - a) / h, n = (c - b) / k
  if (m === n) return null
  const x = q.ms - (h + m * (h + k) / (n - m)) / 2
  return p.ms < x && x < r.ms ? x : null
}

export async function scanResource(evalAt, startMs, endMs, options = {}) {
  if (!finite(startMs) || !finite(endMs) || !(endMs > startMs)) throw new RangeError('分析时段无效')
  const o = { ...SCAN_DEFAULTS, ...options }
  for (const k of ['stepSec', 'tolMs', 'angStepDeg', 'maxSamples', 'yieldEvery']) {
    if (!finite(o[k]) || !(o[k] > 0)) throw new RangeError('扫描参数无效 ' + k)
  }
  for (const k of ['headSec', 'tailSec', 'minSec']) {
    if (!finite(o[k]) || o[k] < 0) throw new RangeError('扣时参数无效 ' + k)
  }
  const raw = [], candidates = [], unknown = [], diagnostics = []
  const geometry = [], geometryUnknown = [], blocked = []
  const step = o.stepSec * 1000, tol = o.tolMs
  if (startMs + step === startMs || endMs - step === endMs) throw new RangeError('步长低于时间分辨率')
  const cuts = [...new Set([startMs, ...(o.events || []).filter(t => finite(t) && t > startMs && t < endMs), endMs])]
    .sort((a, b) => a - b)
  let samples = 0, budgetHit = false, cancelled = false, minStepHit = false, nextYield = o.yieldEvery
  let last = null, computedEndMs = startMs, cut = ANALYSIS, enteredDomain = false

  function read(ms) {
    if (samples >= o.maxSamples) { budgetHit = true; throw stop }
    samples++
    return sample(evalAt(ms), ms)
  }
  function consume(p, to) {
    const from = computedEndMs
    if (!(to > from)) return
    if (p.los && p.domain && !p.reason) enteredDomain = true
    const edge = !last || cut || changed(last, p)
    const reason = edge ? constraint(last, p, cut) : ''
    const geomReason = edge ? cut || (p.los == null || last?.los == null ? SOURCE : BLOCK) : ''
    // 相同状态跨事件点仍连续，但保留来源断点。切掉两端的保护时间只在合并后做一次。
    function record(list, active, why) {
      const prev = list.at(-1)
      if (!active) {
        if (prev && prev.endMs === from && !prev.endReason) prev.endReason = why
        return null
      }
      if (prev && prev.endMs === from) { prev.endMs = to; return prev }
      const w = { startMs: from, endMs: to, startReason: why, endReason: '' }
      list.push(w)
      return w
    }
    record(geometry, p.los === true, geomReason)
    record(blocked, p.los === false, geomReason)
    record(geometryUnknown, p.los == null, geomReason)
    record(unknown, p.on == null, reason)
    const w = record(raw, p.on, reason)
    if (w) extrema(w, p)
    if (p.reason) {
      const diag = diagnostics.at(-1)
      if (diag?.endMs === from && diag.reason === p.reason) diag.endMs = to
      else diagnostics.push({ startMs: from, endMs: to, reason: p.reason })
    }
    cut = ''
    last = p
    computedEndMs = to
  }

  // 只比较联合开关会漏掉「先解除遮挡、随后出域」中间的短窗，故检查判据向量。
  // 当两个不同判据同时翻转时递归追踪两侧，直至各自的边界均被夹住。
  function* trace(a, p, b, q) {
    if (samples >= nextYield) {
      yield
      nextYield = samples + o.yieldEvery
      if (o.cancelled?.()) { cancelled = true; throw stop }
    }
    const t = (a + b) / 2, dt = b - a
    const canSplit = t > a && t < b
    const turn = p.d && q.d && angular(p.d, q.d) >
      Math.max(o.angStepDeg, (Math.min(p.offDeg, q.offDeg) - o.domRadDeg) * 0.4)
    if (turn && dt <= Math.max(2, tol)) minStepHit = true
    if (canSplit && ((turn && dt > Math.max(2, tol)) || (dt > tol && changed(p, q)))) {
      const m = read(t)
      yield* trace(a, p, t, m)
      yield* trace(t, m, b, q)
      return
    }
    consume(p, changed(p, q) ? (atRoot(p, q) ? a : atRoot(q, p) ? b : t) : t)
    consume(q, b)
  }

  function* cell(a, p, b, q) {
    const t = (a + b) / 2
    if (t <= a || t >= b) { consume(p, b); return }
    const m = read(t)
    const probes = [{ t, p: m }]
    // 检查短擦边与物理极值，尤其是整个粗步两端和中点均在同一侧的情形。
    for (const key of ['losMargin', 'domainMargin', 'thresholdMargin', 'dir', 'rangeKm', 'offDeg']) {
      const x = vertex(p, m, q, key)
      if (x == null || x - a <= tol || b - x <= tol || probes.some(z => Math.abs(z.t - x) <= tol)) continue
      probes.push({ t: x, p: read(x) })
    }
    probes.sort((u, v) => u.t - v.t)
    for (const z of probes) {
      yield* trace(a, p, z.t, z.p)
      a = z.t; p = z.p
    }
    yield* trace(a, p, b, q)
  }

  try {
    for (let i = 1; i < cuts.length; i++) {
      const left = cuts[i - 1], right = cuts[i]
      cut = i === 1 ? ANALYSIS : SOURCE
      // 表尾有效点为闭端点。断点两侧分别取内侧极限，排除孤立端点造成的假窗。
      const eps = Math.min(tol / 8, 0.05, (right - left) / 8, step / 8)
      if (o.cancelled?.()) { cancelled = true; throw stop }
      let a = left, p = read(left + eps)
      while (a < right) {
        const b = Math.min(a + 2 * step, right)
        const q = read(b === right ? right - eps : b)
        for (const _ of cell(a, p, b, q)) await pause()
        p = q; a = b
      }
    }
  } catch (e) {
    if (e !== stop) throw e
  }
  for (const list of [raw, geometry, unknown, geometryUnknown, blocked]) {
    const prev = list.at(-1)
    if (prev && !prev.endReason) prev.endReason = computedEndMs < endMs ? TRUNCATED : ANALYSIS
  }
  if (computedEndMs < endMs) {
    const rest = { startMs: computedEndMs, endMs, startReason: TRUNCATED, endReason: ANALYSIS }
    unknown.push(rest)
    geometryUnknown.push({ ...rest })
    diagnostics.push({ startMs: computedEndMs, endMs, reason: cancelled ? '已取消' : '达到采样次数上限' })
  }
  if (minStepHit) diagnostics.push({ startMs, endMs: computedEndMs, reason: '角步长超限' })

  for (const w of raw) {
    w.rawStartMs = w.startMs
    w.rawEndMs = w.endMs
    const a = w.startMs + o.headSec * 1000, b = w.endMs - o.tailSec * 1000
    w.candidateSec = b > a && b - a >= o.minSec * 1000 ? (b - a) / 1000 : 0
    if (w.startMs === startMs && o.headSec > 0) {
      w.headAssumption = '从分析起始时刻扣除起始预留时间'
      w.startReason += '、' + w.headAssumption
    }
    // 物理极值属于原始弧段，扣时后仍保留同一份原始测算。
    if (w.candidateSec > 0) candidates.push({ ...w, startMs: a, endMs: b })
  }
  return {
    raw, candidates, unknown, diagnostics, samples, computedEndMs,
    budgetHit, cancelled, minStepHit, geometry, geometryUnknown, blocked, enteredDomain,
    sourceEvents: cuts.slice(1, -1)
  }
}
