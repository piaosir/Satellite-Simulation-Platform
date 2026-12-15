// 每个候选的输入、解和报告快照必须来自同一次求解。只在旧引擎缺 exact 字段时读显示串。
function value(row, key) {
  const { data } = row
  return Object.hasOwn(data.exact || {}, key) ? data.exact[key] : parseFloat(data[key])
}

export async function computeWorstCandidate(engine, candidates, satParams, linkParams, opt) {
  const lps = candidates.map(({ worst: { up, dn }, coupled }) => ({
    ...linkParams,
    coupled: coupled === true,
    distanceMode: 'slantRange', slantRange: up.slantKm, minElevation: up.elevDeg, pathAzimuth: up.azDeg,
    rxDistanceMode: 'slantRange', rxSlantRange: dn.slantKm, rxMinElevation: dn.elevDeg, rxPathAzimuth: dn.azDeg
  }))
  const options = { ...opt, captureInputs: true }
  const replies = lps.length > 1 && engine.computeModeNGSOBatch
    ? await engine.computeModeNGSOBatch(satParams, lps, options)
    : await Promise.all(lps.map(lp => engine.computeModeNGSO(satParams, lp, options)))
  // 不能丢掉无解的候选，否则剩余点的最差值会给出乐观结果。
  for (let i = 0; i < lps.length; i++) {
    const r = replies?.[i]
    if (!r?.success || !r.data) return { success: false, message: r?.message || '链路预算计算失败' }
  }
  const rows = lps.map((lp, i) => ({ ...replies[i], cand: candidates[i], lp }))
  if (!rows.length) return { success: false, message: '无共视候选' }
  if (rows.length === 1) return rows[0]

  // 固定功放与两种功带平衡模式比较实际达成余量。设置余量时目标固定，沿用
  // 弱侧资源需求口径（平均 C/N 较低的方向，上行看功放、下行看功率占用）。
  const resource = !opt.mode || opt.mode === 'margin'
  let key = 'linkmargin'
  if (resource) {
    const sum = k => rows.reduce((s, r) => s + value(r, k), 0)
    key = sum('downlinkCN') < sum('uplinkCN') ? 'powerUsageRatio' : 'paRecommendationdBResult'
  }
  if (!rows.every(r => Number.isFinite(value(r, key)))) return { success: false, message: '候选预算结果无效' }
  return rows.reduce((a, b) => (resource ? value(b, key) > value(a, key) : value(b, key) < value(a, key)) ? b : a)
}
