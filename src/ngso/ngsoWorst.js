import { numStrict } from '../shared/num.js'

// 每个候选的输入、解和报告快照必须来自同一次求解。只在旧引擎缺 exact 字段时读显示串。
function value(row, key) {
  const { data } = row
  return Object.hasOwn(data.exact || {}, key) ? data.exact[key] : numStrict(data[key])
}

export async function computeWorstCandidate(engine, candidates, satParams, linkParams, opt = {}) {
  const options = { ...opt, captureInputs: true }
  const failed = error => ({ success: false, message: error?.message || String(error) })
  const replies = [], lps = [], indexes = []
  for (const [i, cand] of candidates.entries()) {
    const { up, dn } = cand?.worst || {}
    if (![up, dn].every(path => Number.isFinite(path?.slantKm) && path.slantKm > 0 && Number.isFinite(path.elevDeg))) {
      replies[i] = failed('候选几何无效')
      continue
    }
    indexes.push(i)
    lps[i] = {
      ...linkParams,
      coupled: cand.coupled === true,
      distanceMode: 'slantRange', slantRange: up.slantKm, minElevation: up.elevDeg, pathAzimuth: up.azDeg,
      rxDistanceMode: 'slantRange', rxSlantRange: dn.slantKm, rxMinElevation: dn.elevDeg, rxPathAzimuth: dn.azDeg
    }
  }
  const single = () => Promise.all(indexes.map(async i => {
    try { replies[i] = await engine.computeModeNGSO(satParams, lps[i], options) }
    catch (e) { replies[i] = failed(e) }
  }))
  if (indexes.length && engine.computeModeNGSOBatch && (indexes.length > 1 || !engine.computeModeNGSO)) {
    try {
      const batch = await engine.computeModeNGSOBatch(satParams, indexes.map(i => lps[i]), options)
      indexes.forEach((i, n) => { replies[i] = batch?.[n] })
    } catch (e) {
      if (engine.computeModeNGSO) await single()
      else indexes.forEach(i => { replies[i] = failed(e) })
    }
  } else await single()
  const resource = !opt.mode || opt.mode === 'margin'
  const keys = resource ? ['uplinkCN', 'downlinkCN', 'powerUsageRatio', 'paRecommendationdBResult'] : ['linkmargin']
  const rows = [], failures = []
  for (let i = 0; i < candidates.length; i++) {
    const r = replies?.[i]
    if (!r?.success || !r.data || !keys.every(k => Number.isFinite(value(r, k))) ||
        (resource && !(value(r, 'powerUsageRatio') > 0))) {
      failures.push({ index: i, message: r?.message || '候选预算结果无效' })
    } else rows.push({ ...r, cand: candidates[i], lp: lps[i] })
  }
  const candidateStats = { total: candidates.length, valid: rows.length, complete: rows.length > 0 && !failures.length, failures }
  if (!rows.length) return { success: false, message: failures[0]?.message || '无共视候选', candidateStats }

  // 固定功放与两种功带平衡模式比较实际达成余量。设置余量时目标固定，沿用
  // 弱侧资源需求口径（平均 C/N 较低的方向，上行看功放、下行看功率占用）。
  let key = 'linkmargin'
  if (resource) {
    const sum = k => rows.reduce((s, r) => s + value(r, k), 0)
    key = sum('downlinkCN') < sum('uplinkCN') ? 'powerUsageRatio' : 'paRecommendationdBResult'
  }
  const selected = rows.reduce((a, b) => (resource ? value(b, key) > value(a, key) : value(b, key) < value(a, key)) ? b : a)
  if (candidateStats.complete) return { ...selected, candidateStats }
  // 硬错误仍然使完整最差解失败。保留有效子集的明细，禁止作为最差结果参与 SLA 和容量汇总。
  return { success: false, partial: selected, candidateStats,
    message: `有效候选 ${rows.length}/${candidates.length}，${failures[0].message}` }
}
