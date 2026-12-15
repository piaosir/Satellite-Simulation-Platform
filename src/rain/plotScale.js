import probability from '../../packages/core/utils/itu/probability.js'
import { numStrict } from '../shared/num.js'

// 可用度按 u = 100 − a 等比取点。扫描、读数、框选和导出使用相同的坐标变换。
export const AXES = {
  availability: { key: 'availability', unit: '%', min: 99, max: 100 - probability.MIN_RAIN_P, log: true },
  frequency: { key: 'freq', unit: 'GHz', min: 1, max: 50, sampleStep: 0.25 },
  rainRate: { key: 'rainRate', unit: 'mm/h', min: 0, max: 150, sampleStep: 1 },
  elevation: { key: 'elevation', unit: '°', min: 5, max: 90, sampleStep: 0.5 }
}

export function scanRange(axis, lower, upper) {
  const min = numStrict(lower), max = numStrict(upper)
  if (!Number.isFinite(min) || !Number.isFinite(max) || !(max > min)) return null
  // 可用度 50%–95% 仍有总大气衰减等结果，独立雨衰由内核留空。
  if (axis === 'availability' && (min < 50 || max > AXES.availability.max)) return null
  if (axis === 'frequency' && (min < 1 || max > 55)) return null
  if (axis === 'rainRate' && min < 0) return null
  if (axis === 'elevation' && (min <= 0 || max > 90)) return null
  return { axis, min, max, log: !!AXES[axis].log }
}

export function position(x, range) {
  const { min, max, log } = range
  if (x === min) return 0
  if (x === max) return 1
  return log ? Math.log((100 - min) / (100 - x)) / Math.log((100 - min) / (100 - max))
    : (x - min) / (max - min)
}

export function closestPoint(points, t, range) {
  let best = null, distance = Infinity
  for (const p of points) {
    const d = Math.abs(position(p.x, range) - t)
    if (d < distance) { best = p; distance = d }
  }
  return best
}

export function compact(v, digits = 9) {
  return Number.isFinite(v) ? String(Number(v.toFixed(digits))) : '—'
}

// 先选数值，再按画布宽度排标签。侧栏、放大图和 PNG 共用同一组候选值。
function xGrid({ axis, min, max, log }) {
  const major = [], detail = [], minor = []
  const hi = probability.exceedance(min), lo = probability.exceedance(max)
  if (log && hi / lo >= 10 * (1 - 1e-10)) {
    for (let k = Math.floor(Math.log10(hi)); k >= Math.floor(Math.log10(lo)); k--) {
      for (let m = 9; m >= 1; m--) {
        const x = 100 - m * 10 ** k
        if (x <= min || x >= max) continue
        if (m === 1) major.push(x)
        else if (m === 5 || m === 2) detail.push(x)
        else minor.push(x)
      }
    }
  } else {
    // 窄可用度区间也按十进制选值，绘制和取点仍按不可用度对数定位。
    const raw = (max - min) / 6
    const base = 10 ** Math.floor(Math.log10(raw))
    const steps = [1, 2, 2.5, 5, 10].map(n => n * base)
    if (axis === 'elevation') steps.push(15)
    const step = steps.reduce((a, b) => Math.abs(a - raw) <= Math.abs(b - raw) ? a : b)
    const divisions = step === 15 ? 3 : 2
    const small = step / divisions
    if (!(small > 0)) return { major, detail, minor }
    const first = Math.floor(min / small)
    const count = Math.ceil((max - min) / small)
    for (let i = 1; i <= count; i++) {
      const x = Number(((first + i) * small).toPrecision(15))
      if (x <= min || x >= max) continue
      if ((first + i) % divisions === 0) major.push(x)
      else detail.push(x)
    }
  }
  return { major, detail, minor }
}

export function sweepOptions(range, currentX, statistical) {
  const { axis, min, max, log } = range
  const { major, detail } = xGrid(range)
  // 窄区间可能不跨整数量级，模型分界仍要有精确读数。
  const values = [currentX, ...(log ? [95, 99, 99.9, 99.99, 99.999, 99.9999] : []), ...major, ...detail]
  const anchors = [...new Set(values.filter(x => Number.isFinite(x) && x > min && x < max))]
  const defaults = AXES[axis]
  let steps = 121
  if (statistical) steps = log ? 41 : 25
  else if (!log && min === defaults.min && max === defaults.max) steps = (max - min) / defaults.sampleStep + 1
  return { min, max, multi: true, anchors, snapAnchors: log || statistical, spacing: log ? 'log-unavail' : 'linear', steps }
}

export function xTicks(range, width, measure, left = Infinity, right = Infinity) {
  const { major, detail, minor } = xGrid(range)
  const ticks = []
  const labels = []
  // 端点保留输入精度。用画布边缘校正后的文字位置避让，局部冲突只省略当前标签。
  function add(x, level) {
    const endpoint = level === 'end'
    const px = position(x, range) * width
    if (!endpoint && ticks.some(t => Math.abs(t.px - px) < 9)) return
    const tick = { x, px }
    ticks.push(tick)
    if (level === 'minor') return
    const label = String(x), half = measure(label) / 2
    const center = Math.max(half + 1 - left, Math.min(px, width + right - half - 1))
    const gap = level === 'detail' ? 50 : 32
    if (!endpoint && labels.some(t => Math.abs(t.center - center) < Math.max(gap, t.half + half + 12))) return
    labels.push({ center, half })
    tick.label = label
    tick.labelX = center
  }
  add(range.min, 'end')
  add(range.max, 'end')
  for (const x of major) add(x, 'major')
  for (const x of detail) add(x, 'detail')
  if (minor.length && width / Math.log10((100 - range.min) / (100 - range.max)) >= 160) {
    for (const x of minor) add(x, 'minor')
  }
  return ticks.sort((a, b) => a.x - b.x)
}

export function yScale(points, lines) {
  let min = 0, max = 0
  for (const p of points) for (const { key } of lines) {
    const v = p.values[key]
    if (Number.isFinite(v)) { min = Math.min(min, v); max = Math.max(max, v) }
  }
  if (max === min) return { min: 0, max: 1, step: 0.2 }
  const raw = (max - min) / 5
  const base = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(v => v * base >= raw) * base
  return { min: Math.floor(min / step) * step, max: Math.ceil(max / step) * step, step }
}
