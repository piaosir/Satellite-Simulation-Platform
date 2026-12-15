// Only system-wide quantities belong in the chain comparison table and formula pool.
// Hop C/N, carrier MODCOD, satellite power and station parameters stay in the detailed budget.
export const E2E_RESULT_DEFS = [
  { key: 'e2eMarginResult', label: '端到端余量', unit: 'dB', tip: '各跳独立解调，端到端余量取各跳余量的最小值' },
  { key: 'systemAvailabilityResult', label: '系统可用度', unit: '%', tip: '在各段独立假设下，系统可用度为各段可用度之积' },
  { key: 'e2eBerResult', label: '端到端 BER', unit: '', scientific: true, tip: '低误比特率下以各跳设计误比特率之和近似' },
  { key: 'e2eDelayResult', label: '端到端时延', unit: 'ms' },
  { key: 'propDelayResult', label: '传播时延', unit: 'ms' },
  { key: 'interruptionMinutes', label: '年不可用时间', unit: 'min' },
  { key: 'interruptionHours', label: '年不可用时间（小时）', unit: 'h' },
  { key: 'totalDistanceResult', label: '全链路总距离', unit: 'km' },
  // 列设置和公式沿用 hopCount。引擎的 segments 以解调节点划分，每个区间是一跳。
  { key: 'hopCount', sourceKey: 'segmentCount', label: '总跳数', unit: '', tip: '以再生卫星和地面转接站为分界的跳数' }
]
export const E2E_DEFAULT_RESULT_KEYS = ['e2eMarginResult', 'systemAvailabilityResult', 'e2eBerResult', 'e2eDelayResult']

const numeric = (v) => v == null || String(v).trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v)
const superscripts = { '⁻': '-', '⁺': '+', '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' }
export function systemBerValue(v) {
  return numeric(String(v ?? '').replace(/×10([⁻⁺⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (_, exp) => 'e' + [...exp].map((c) => superscripts[c]).join('')))
}
export function e2eSystemResultData(data) {
  if (!data) return null
  const out = {}
  for (const def of E2E_RESULT_DEFS) {
    const value = data[def.sourceKey ?? def.key]
    out[def.key] = def.scientific ? systemBerValue(value) : numeric(value)
  }
  const distances = (data.hops || []).map((hop) => numeric(hop.distanceResult))
  out.totalDistanceResult = distances.length && distances.every((v) => v !== null) ? Number(distances.reduce((a, b) => a + b, 0).toFixed(2)) : null
  return out
}

// Reconcile the result with this calculation's exact segment inputs before any view or report consumes it.
// In particular, an RF/laser segment's specified availability must not disappear in a backend echo.
export function reconcileChainAvailability(data, chain) {
  if (!data || !Array.isArray(data.hops) || !data.hops.length) return data
  // exact 中的 null 表示晴空算例没有年统计，不能用逐段显示串重建。
  const fields = ['systemAvailabilityResult', 'interruptionMinutes', 'interruptionHours']
  const hasAnnual = fields.every(key => numeric(data[key]) !== null)
  let clear = fields.some(key => data.exact?.[key] === null)
  const avails = data.hops.map((hop, i) => {
    const j = hop.index ?? i
    const station = hop.type === 'up' ? chain?.nodes?.[j] : hop.type === 'down' ? chain?.nodes?.[j + 1] : null
    const full = Object.hasOwn(hop.exact || {}, 'availabilityResult') ? numeric(hop.exact.availabilityResult) : numeric(station?.availability)
    const value = full ?? numeric(hop.availabilityResult)
    // 旧回包：100% 的星地输入是晴空，纯星间段则可取 100%。若只剩五位显示串，
    // 它也可能由 99.999996 舍入而来，优先相信已有的完整汇总。
    if (hop.type === 'up' || hop.type === 'down') {
      if (!Object.hasOwn(data.exact || {}, 'systemAvailabilityResult') &&
          (full === 100 || (!hasAnnual && value === 100))) clear = true
    }
    return value
  })
  let changed = false
  const hops = data.hops.map((hop, i) => {
    if (hop.type !== 'isl' && hop.type !== 'laser') return hop
    const input = chain?.hops?.[hop.index ?? i]
    if (!input) return hop
    const raw = input.availability
    const value = raw == null || String(raw).trim() === '' ? 100 : numeric(raw)
    if (value == null || value < 0 || value > 100) return hop
    // 回显只有五位小数；修复旧回包时，乘积仍须使用本次输入的完整精度。
    avails[i] = value
    if (numeric(hop.availabilityResult) !== Number(value.toFixed(5)) ||
        (Object.hasOwn(hop.exact || {}, 'availabilityResult') && numeric(hop.exact.availabilityResult) !== value)) changed = true
    return { ...hop, availabilityResult: value.toFixed(5), exact: { ...hop.exact, availabilityResult: value } }
  })
  if (clear) return {
    ...data, hops, systemAvailabilityResult: '', interruptionMinutes: '', interruptionHours: '',
    exact: { ...data.exact, systemAvailabilityResult: null, interruptionMinutes: null, interruptionHours: null }
  }
  // 正确回包的汇总由引擎用未舍入值计算，不能再用逐段显示值反算覆盖它。
  if (!changed && hasAnnual) return { ...data, hops }
  if (avails.some((v) => v == null || v < 0 || v > 100)) return { ...data, hops }
  const availability = (!changed ? numeric(data.exact?.systemAvailabilityResult) : null) ??
    avails.reduce((product, v) => product * v / 100, 100)
  const hours = (100 - availability) / 100 * 365.25 * 24
  const format = (key, value, dp) => value.toFixed(Math.max(dp, Math.min(13, String(data[key] ?? '').split('.')[1]?.length || 0)))
  return {
    ...data, hops,
    systemAvailabilityResult: format('systemAvailabilityResult', availability, 5),
    interruptionMinutes: format('interruptionMinutes', hours * 60, 2),
    interruptionHours: format('interruptionHours', hours, 2),
    exact: { ...data.exact, systemAvailabilityResult: availability, interruptionMinutes: hours * 60, interruptionHours: hours }
  }
}
