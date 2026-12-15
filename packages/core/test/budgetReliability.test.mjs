// 预算可靠性回归。无业务配置依赖，直接读随产品分发的 ITU-R 数据。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import core from '../index.js'
import geo from '../utils/ngsoGeometry.js'
import ngso from '../utils/linkCalculatorNGSO.js'
import physics from '../utils/itu/propagation.js'
import { budgetScintillation, scintillation } from '../utils/itu/p618scint.js'
import { validateFec } from '../utils/validator.js'
import { parseFrac, rateChain, ratioWarning } from '../../../src/shared/carrierRate.js'
import { budgetIndex, searchBudget, searchRows } from '../../../src/shared/lbBudgetDetails.js'
import * as g from '../../../src/regen/regenParams.js'
import { computeWorstCandidate } from '../../../src/ngso/ngsoWorst.js'

const mapDir = resolve('resources/itu')
const rd = name => readFileSync(resolve(mapDir, name + '.bin'))
core.loadFullPrecisionData({ mapDir, rain: rd('p837_r001_v2'), elev: rd('topo_v1'),
  vapor: rd('p836_rho_v1'), vapor2: rd('p836_v2'), cloud: rd('p840_logn_v1') })
const near = (x, y, tolerance = 1e-9) => assert.ok(Number.isFinite(x) && Number.isFinite(y) &&
  Math.abs(x - y) <= tolerance, x + ' ≠ ' + y)
function success(r) { assert.ok(r.success, r.message); return r.data }
const sat = { frequencyBand: 'Ku', orbitPosition: 110.5 }
const params = {
  longitude: 112, latitude: 35, rxLongitude: 112, rxLatitude: 35, altitude: 0, rxAltitude: 0,
  antennaDiameter: 1.2, rxAntennaDiameter: 1.2, antennaEfficiency: 60, rxAntennaEfficiency: 60,
  centerFrequency: 14.25, rxCenterFrequency: 12.25, uplinkPolarization: 'RHCP', downlinkPolarization: 'LHCP',
  rainRate: 80, rxRainRate: 80, uplinkPowerControl: '否', margin: 3
}
const at = a => ({ ...params, uplinkAvailability: a, rxDownlinkAvailability: a })
const margin = { mode: 'margin' }
const db = v => 10 * Math.log10(v)
const pow = v => 10 ** (v / 10)
const combine = (...v) => -db(v.reduce((s, x) => s + pow(-x), 0))

// LB-07。用名义工作点占用正推地面功率，不复用引擎的功放支路公式。
function closeOperatingPoint(x, backoff) {
  const clearLoss = x.uplinkTotalAttenuationResult - x.uplinkFadeResult
  const nominalPfd = x.SFDsResult - x.BOiResult + db(x.powerUsageRatio / 100)
  const nominalEirp = nominalPfd + db(4 * Math.PI * (1000 * x.slantRangeResult) ** 2) +
    clearLoss + x.uplinkMiscLossResult
  near(db(x.paRecommendation), nominalEirp - x.txAntennaGainResult + x.feederLossResult + backoff + x.UPCmarginResult)
  near(x.stationEIRPResult - x.uplinkFSLResult - x.uplinkAppliedAttenuationResult - x.uplinkMiscLossResult, x.uplinkCarrierLevel)
  near(x.arrivalPFDAtSatelliteResult, x.PFDcResult)
  near(x.transponderOutputEIRP, x.EIRPsResult - x.BOoResult + x.PFDcResult - x.SFDsResult + x.BOiResult)
  near(combine(x.uplinkThermalCN, x.uplinkInterferenceCN, x.downlinkThermalCN, x.downlinkInterferenceCN), x.carrierTotalCN)
  near(x.carrierTotalCN - x.thresholdCN, x.linkmargin)
  near(x.selectedPowerResult, x.nominalPowerResult + x.appliedUpcResult)
  near(x.paRecommendationdBResult, x.selectedPowerResult + backoff + x.UPCmarginResult - x.appliedUpcResult)
  near(x.uplinkFSLResult, 20 * Math.log10(4 * Math.PI * x.slantRangeResult * 1000 / x.wavelengthResult))
  near(x.txAntennaGainResult, db(.60 * (Math.PI * 1.2 / x.wavelengthResult) ** 2))
  near(x.rxAntennaGainResult, db(.60 * (Math.PI * 1.2 / x.rxWavelengthResult) ** 2))
  near(x.gOverTeResult, x.rxAntennaGainResult - x.rxFeederLossResult - db(x.systemNoiseTempKResult))
  near(x.appliedGTResult, x.gOverTeResult - db(x.appliedNoiseTempKResult / x.systemNoiseTempKResult))
  near(x.downlinkThermalCN, x.transponderOutputEIRP - x.downlinkAppliedPathLossResult + x.appliedGTResult + 228.6 - x.RXnoiseBW)
  near(x.uplinkThermalCN, x.uplinkCarrierLevel + x.satelliteGTResult + 228.6 - x.RXnoiseBW)
  for (const side of ['Uplink', 'Downlink']) {
    const leg = side.toLowerCase()
    const rain = x['applied' + side + 'RainXpd']
    near(x['effectiveXpol' + side + 'FactorResult'], rain == null ? 26 : combine(26, rain))
    near(x[leg + 'CN'], combine(x[leg + 'ThermalCN'], x[leg + 'InterferenceCN']))
    near(x['actual' + side + 'CT'], x[leg + 'CN'] + x.RXnoiseBW - 228.6)
  }
  near(x.carrierTotalCN0, x.carrierTotalCN + db(x.noiseBW * 1e3))
  near(x.ebnoActualResult, x.carrierTotalCN0 - db(x.infoRateResult * 1e3))
  near(x.esnoActualResult, x.carrierTotalCN0 - db(x.symbolRateResult * 1e3))
  near(x.bandwidthUsageRatio, x.allocBandwidthResult / (10 * x.transponderBandwidthResult))
  near(x.PowerBWResult, x.transponderBandwidthResult * 10 * x.powerUsageRatio)
  near(x.maxCarrierCount, Math.floor(100 / Math.max(x.bandwidthUsageRatio, x.powerUsageRatio)))
  near(x.interruptionMinutes, (100 - x.systemAvailabilityResult) * 365.25 * 24 * 60 / 100, 1e-7)
}
const baseline = [99.9, 99.90001, 99.90066, 99.90067].map(a => success(core.computeLinkMode(sat, at(a), margin)).exact)
console.log('LB-07 PA (W)', baseline.map(x => x.paRecommendation))
for (const x of baseline) closeOperatingPoint(x, 0)
for (const i of [1, 3]) near(db(baseline[i].paRecommendation / baseline[i - 1].paRecommendation), 0, 0.01)

// 重新搜到真正的交点，两侧主导工况必须相反，双向需求趋于同一值。
const solveAt = a => success(core.computeLinkMode(sat, at(a), margin))
let lo = 99.9, hi = 99.99
for (let i = 0; i < 36; i++) {
  const mid = (lo + hi) / 2
  if (solveAt(mid).uplinkRainDominant) hi = mid
  else lo = mid
}
const left = solveAt(lo - 1e-8), right = solveAt(hi + 1e-8)
assert.equal(left.uplinkRainDominant, false)
assert.equal(right.uplinkRainDominant, true)
for (const { exact: x } of [left, right]) near(x.uplinkPowerRatioResult, x.downlinkPowerRatioResult, .00001)
near(db(left.exact.paRecommendation / right.exact.paRecommendation), 0, .00001)
console.log('LB-07 cross', lo, hi, left.exact.paRecommendation, right.exact.paRecommendation)

// 固定几何，独立核对 GEO / NGSO、晴雨、同址回环、两种调功边界和两种平衡。
const x0 = baseline[0]
const fixed = { minElevation: x0.elevationResult, rxMinElevation: x0.rxElevationResult,
  distanceMode: 'slantRange', slantRange: x0.slantRangeResult, rxDistanceMode: 'slantRange', rxSlantRange: x0.rxSlantRangeResult }
for (const a of [99.9, 99.99]) {
  for (const loopback of [false, true]) {
    for (const [uplinkPowerControl, upcValue] of [['否'], ['是'], ['自定义', 0], ['自定义', 2], ['自定义', 30]]) {
      const lp = { ...at(a), loopback, uplinkPowerControl, upcValue, paBackoff: 1.25 }
      const d = success(core.computeLinkMode(sat, lp, margin))
      assert.equal(d.sameSitePropagation, loopback)
      near(d.exact.systemAvailabilityResult, loopback ? a : a * a / 100)
      const n = success(core.computeLinkModeNGSO(sat, { ...lp, ...fixed }, margin))
      near(n.exact.paRecommendation, d.exact.paRecommendation)
      const x = d.exact
      const reserve = uplinkPowerControl === '是' ? x.uplinkFadeResult : upcValue ?? 0
      near(x.UPCmarginResult, reserve)
      near(x.appliedUpcResult, loopback || d.uplinkRainDominant ? Math.min(x.uplinkFadeResult, reserve) : 0)
      for (const [result, engine, inputs, orbitType] of [[d, core.computeLinkMode, lp, 'GEO'], [n, core.computeLinkModeNGSO, { ...lp, ...fixed }, 'NGSO']]) {
        closeOperatingPoint(result.exact, 1.25)
        const reverse = success(engine(sat, inputs, { mode: 'power', powerW: x.paRecommendation }))
        near(reverse.exact.linkmargin, lp.margin)
        const segments = core.buildDetailedSegments({ results: result, orbitType })
        const cascade = segments.find(s => s.id === 'cascade').rows
        const read = (pattern, side) => cascade.find(r => pattern.test(r.label))?.[side]
        near(read(/功放回退/, 'rawUp'), lp.paBackoff)
        near(read(/上行 C.*热噪声/, 'rawUp'), x.uplinkThermalCN)
        near(read(/下行 C.*热噪声/, 'rawDown'), x.downlinkThermalCN)
        near(read(/上行干扰损失/, 'rawUp'), x.uplinkThermalCN - x.uplinkCN)
        near(read(/下行干扰损失/, 'rawDown'), x.downlinkThermalCN - x.downlinkCN)
        for (const row of cascade.filter(r => /干扰损失/.test(r.label))) assert.ok((row.rawUp ?? row.rawDown) >= 0)
      }
    }
  }
}
for (const [engine, lp] of [[core.computeLinkMode, at(99.90001)], [core.computeLinkModeNGSO, { ...at(99.90001), ...fixed }]]) {
  const balance = success(engine(sat, lp, { mode: 'balance' })).exact
  const over = success(engine(sat, lp, { mode: 'overbalance', overDb: 1.75 })).exact
  near(balance.PowerBWResult, balance.allocBandwidthResult)
  near(db(over.paRecommendation / balance.paRecommendation), 1.75)
  near(over.linkmargin - balance.linkmargin, 1.75)
  // FEC、帧效率即使同时超过 1 也照原值换算，输入预览与预算一致。
  for (const [fec, rsCode, symbolRate] of [
    ['3/4', '1', 1200], ['3/4', '1.25', 960], ['3/4', '5/4', 960],
    ['5/4', '1', 720], ['1.25', '6/5', 600], ['５/４', '１．２', 600]
  ]) {
    const carrier = { ...lp, infoRate: 1800, modulation: 'QPSK', fec, rsCode, m: 1, bandwidthFactor: 1.2 }
    const d = success(engine(sat, carrier, margin))
    assert.equal(d.fecResult, fec)
    assert.equal(d.rsCodeResult, rsCode)
    near(rateChain(carrier).symbol, symbolRate)
    near(d.exact.symbolRateResult, symbolRate)
    near(d.exact.allocBandwidthResult, symbolRate * 1.2)
  }
  // 雨天有效口径 D·√η 不变，增益和闪烁也应相同，不能把效率截到 100%。
  const high = success(engine(sat, { ...lp, antennaEfficiency: 101, rxAntennaEfficiency: 125 }, margin)).exact
  const equivalent = success(engine(sat, { ...lp, antennaEfficiency: 100, rxAntennaEfficiency: 100,
    antennaDiameter: lp.antennaDiameter * Math.sqrt(1.01), rxAntennaDiameter: lp.rxAntennaDiameter * Math.sqrt(1.25) }, margin)).exact
  near(high.earthAntennaEfficiencyResult, 101)
  near(high.rxAntennaEfficiencyResult, 125)
  for (const key of ['txAntennaGainResult', 'rxAntennaGainResult', 'uplinkScintillationResult', 'downlinkScintillationResult']) {
    near(high[key], equivalent[key])
  }
  for (const poison of [
    { fec: 0 }, { fec: '-5/4' }, { fec: '1/2x' }, { fec: '1/0' }, { rsCode: 0 }, { rsCode: -1 },
    { rsCode: '1/0' }, { rsCode: '5/4x' }, { antennaEfficiency: 0 }, { rxAntennaEfficiency: -1 },
    { antennaEfficiency: Infinity }, { rxAntennaEfficiency: NaN }, { rxAntennaDiameter: 0 }
  ]) {
    assert.equal(engine(sat, { ...lp, ...poison }, margin).success, false)
  }
}
const scintIn = { f: 14, el: 45, p: 0.1, eta: 1.25, D: 2, Nwet: 75 }
assert.equal(scintillation(scintIn).status, 'range')
near(budgetScintillation(scintIn).Deff, Math.sqrt(5))
for (const text of ['1.25', '5/4', '５/４']) {
  near(validateFec(text).value, 1.25)
  assert.equal(ratioWarning('FEC', parseFrac(text)), 'FEC > 1')
}
assert.equal(ratioWarning('FEC', 1), '')
for (const text of ['1/2x', '1/0', '-5/-4', '1/2/3', '1e309']) {
  assert.equal(validateFec(text).valid, false)
  assert.ok(Number.isNaN(parseFrac(text, 0.75)))
}
for (const bad of [null, '', '  ', '2.4km', Infinity]) {
  assert.throws(() => ngso.slantRangeFromAltitude(550, bad))
  assert.throws(() => ngso.altitudeFromSlantRange(bad, 10))
}

for (const h of [300, 500, 550, 800, 1000, 1200, 1500, 2000, 8000, 15000, 20200, 23000, 35786, 40000]) {
  const slant = ngso.slantRangeFromAltitude(h, 30)
  near(ngso.altitudeFromSlantRange(slant, 30), h)
  const link = { ...at(99.9), orbitAltitude: h, rxOrbitAltitude: h, minElevation: 30, rxMinElevation: 30 }
  const x = success(core.computeLinkModeNGSO(sat, link, margin)).exact
  near(x.slantRangeResult, slant)
  near(success(core.computeLinkModeNGSO(sat, link, { mode: 'power', powerW: x.paRecommendation })).exact.linkmargin, 3)
}
for (const pol of ['H', 'V', 'L', 'R']) {
  for (const rate of [0, '', 80]) {
    const link = { ...at(99.9), uplinkPolarization: pol, downlinkPolarization: pol, rxLongitude: 118, rxLatitude: 30,
      loopback: true, rainRate: rate, rxRainRate: rate }
    const result = success(core.computeLinkMode(sat, link, margin))
    assert.equal(result.sameSitePropagation, false)
    if (rate === 0) near(result.exact.uplinkRainAttenuation, 0)
    near(success(core.computeLinkMode(sat, link, { mode: 'power', powerW: result.exact.paRecommendation })).exact.linkmargin, 3)
  }
}

// 双端 60 GHz 低仰角链路的零余量所需瓦数溢出，但给定功率的真实余量有解。
const gas = { ...at(100), latitude: 39.9, longitude: 116.4, rxLatitude: 39.9, rxLongitude: 116.4,
  orbitAltitude: 550, rxOrbitAltitude: 550, minElevation: 5, rxMinElevation: 5, centerFrequency: 60, rxCenterFrequency: 60 }
const oxygen = success(core.computeLinkModeNGSO(sat, gas, { mode: 'power', powerW: 120 })).exact
near(oxygen.paRecommendation, 120)
assert.ok(oxygen.linkmargin < -3000)
near(oxygen.downlinkCarrierLevel + oxygen.appliedGTResult + 228.6 - oxygen.RXnoiseBW,
  oxygen.downlinkThermalCN)
assert.match(core.computeLinkModeNGSO(sat, gas, margin).message, /功率工作点超出数值范围/)

// 工程估算参与合成的雨致 XPD 在原始结果、瀑布、详情、检索中可追溯。
assert.equal(x0.uplinkPredictedRainXPDResult, x0.uplinkRainXPDResult)
for (const [engine, orbitType, lp] of [[core.computeLinkMode, 'GEO', at(99.90001)],
  [core.computeLinkModeNGSO, 'NGSO', { ...at(99.90001), ...fixed }]]) {
  const results = success(engine(sat, { ...lp, loopback: true }, margin))
  for (const lang of ['zh', 'en']) {
    const ctx = { results, orbitType, lang }
    const details = core.buildDetailedSegments(ctx)
    const original = core.buildWaterfallSegments(ctx)
    const hits = searchRows(searchBudget(budgetIndex(details, lang), 'XPD'), lang)
    for (const side of ['Uplink', 'Downlink']) {
      const leg = side.toLowerCase(), key = 'applied' + side + 'RainXpd'
      const value = results.exact[key]
      assert.equal(results[leg + 'PredictedRainXPDResult'], null)
      near(results.exact[leg + 'EstimatedRainXPDResult'], value)
      near(details.flatMap(s => s.rows).find(r => r.id === key).rawUp, value)
      assert.ok(original.flatMap(s => s.rows).some(r => r.id === key))
      assert.ok(hits.some(r => r.id === key))
      assert.ok(hits.some(r => /估算|estimate/i.test(r.label)))
    }
  }
}

// LB-05。除站址以外也扰动对向频率、几何、天线，以及原弯管反解所需的转发器带宽。
const f = g.defaultsFor
const carrier = f(g.CARRIER_FIELDS), es = f(g.ES_FIELDS)
const station = { ...es, feederLoss: 0, paBackoff: 0 }
const eirp = g.powerWToEirp(12, station, params)
near(g.eirpToPowerW(eirp, station, params), 12)
const highEffStation = { ...station, antennaEfficiency: 125 }
near(g.powerWToEirp(12, highEffStation, params), eirp + db(125 / +station.antennaEfficiency))
near(g.eirpToPowerW(eirp, highEffStation, params), 12 * +station.antennaEfficiency / 125)
assert.ok(Number.isNaN(g.eirpToPowerW('12 dBW', station, params)))
assert.ok(Number.isNaN(g.powerWToEirp(12, { ...station, feederLoss: '2dB' }, params)))
assert.ok(Number.isNaN(g.rxSystemNoiseTempDb(null, 30, 0)))
near(g.rxSystemNoiseTempDb(0, 30, 0), db(30))
const groundUp = g.buildRegenParams(f(g.SAT_FIELDS), carrier, f(g.TX_FIELDS), es)
const groundDown = g.buildRegenDownlinkParams(f(g.SAT_FIELDS), carrier, f(g.RX_FIELDS), es)
const rf = g.buildRegenIslParams(f(g.SAT_FIELDS), carrier, f(g.ISL_FIELDS))
rf.satParams.islHopDistance = 2000
const badUp = { centerFrequency: 0.45, latitude: 160, antennaEfficiency: 0, minElevation: -1, slantRange: 0 }
const badDn = { rxCenterFrequency: 0, rxLatitude: -102, rxAntennaDiameter: 0, rxMinElevation: -2, rxSlantRange: 0 }
const power = { mode: 'power', powerW: 12.345 }
for (const [engine, spec, extra, expected] of [
  [core.computeRegenUplinkMode, groundUp, badDn],
  [core.computeRegenDownlinkMode, groundDown, badUp, 9.899493229088783],
  [core.computeRegenIslMode, rf, { ...badUp, ...badDn }, 30.283760621447186]
]) {
  const { satParams, linkParams } = spec
  const initial = success(engine(satParams, linkParams, power))
  if (expected != null) near(initial.exact.linkmargin, expected)
  const original = physics.budgetPropagation
  const calls = []
  physics.budgetPropagation = req => { calls.push(req.f); return original(req) }
  try {
    const changed = success(engine({ ...satParams, transponderBandwidth: 0 }, { ...linkParams, ...extra }, power))
    assert.deepEqual(changed.exact, initial.exact)
    if (spec === rf) assert.deepEqual(calls, [])
    else assert.deepEqual([...new Set(calls)], [Number(spec === groundUp ? linkParams.centerFrequency : linkParams.rxCenterFrequency)])
  } finally { physics.budgetPropagation = original }
}

for (const [engine, key] of [[core.computeRegenUplinkMode, 'Uplink'], [core.computeRegenDownlinkMode, 'Downlink']]) {
  const lp = { ...at(99.90001), ...fixed, minElevation: 70, rxMinElevation: 70, uplinkPowerControl: '自定义', upcValue: 2 }
  const solved = engine(sat, lp, margin)
  const x = success(solved).exact
  const reverse = success(engine(sat, lp, { mode: 'power', powerW: x.paRecommendation, gtDb: solved.resolvedGT }))
  near(reverse.exact.linkmargin, 3)
  near(x['applied' + key + 'RainXpd'], x[key.toLowerCase() + 'EstimatedRainXPDResult'])
  near(x['effectiveXpol' + key + 'FactorResult'], combine(26, x['applied' + key + 'RainXpd']))
}
for (const invalid of [0, -1, Infinity, '23GHz']) {
  assert.equal(core.computeRegenIslMode({ ...rf.satParams, islFreq: invalid }, rf.linkParams).success, false)
  assert.equal(core.computeRegenLaserIslMode({ islHopDistance: 2000, wavelengthNm: invalid }).success, false)
}
const ground = { kind: 'es', latitude: 23, longitude: 112, altitude: 12.75, availability: 99.90001,
  rainRate: 80, antennaDiameter: 1.2, antennaEfficiency: 60, rxAntennaEfficiency: 60, powerW: 120 }
const hop = { frequency: 14.25, polarization: 'RHCP', elevation: 70, slantRange: 39500, miscLoss: .3 }
const chain = success(core.computeLinkChain({
  nodes: [ground, { kind: 'regen', gt: 2, eirp: 42, xpolUplinkFactor: 26, xpolDownlinkFactor: 26 }, { ...ground }],
  hops: [hop, { ...hop, frequency: 12.5 }], carrier: { infoRate: 2048, modulation: 'QPSK', fec: '3/4', ebno: 5.5 }
}))
const geometry = core.buildDetailedSegments({ results: chain, orbitType: 'E2E' }).find(s => s.id === 'geometry')
for (const [i, { propagation: p }] of chain.hops.entries()) {
  assert.equal(p.predictedXPD, null)
  near(p.estimatedXPD, p.appliedXPD)
  near(p.effectiveXPI, combine(26, p.appliedXPD))
  near(geometry.rows.find(r => r.id === '#geo' + (i + 1) + 'XPD（工作点）').rawUp, p.appliedXPD)
}

// LB-06。重算整日的实际候选，核对逐条与批量并制造单个硬错误。
const epoch = '2026-10-01T00:00:00Z'
const orbit = { type: 'elements', epoch, altKm: 1200, ecc: .06, incl: 0, raan: 0, argp: 0, ma: 0 }
const site = lonDeg => ({ lonDeg, latDeg: 0, altKm: 0, minElevDeg: 10 })
const { candidates } = geo.solveMutualWorstCase({ orbit, tx: site(0), rx: site(5), t0ISO: epoch, horizonHours: 24 })
assert.equal(candidates.length, 5)
near(candidates[2].worst.up.elevDeg, 89.43, 0.005)
const input = { longitude: 0, latitude: 0, altitude: 0, rxLongitude: 5, rxLatitude: 0, rxAltitude: 0,
  uplinkAvailability: 99.9, rxDownlinkAvailability: 99.9 }
const single = { computeModeNGSO: core.computeLinkModeNGSO }
const batch = { computeModeNGSOBatch: (s, lps, options) => lps.map(lp => single.computeModeNGSO(s, lp, options)) }
for (const opt of [margin, power]) {
  const run = engine => computeWorstCandidate(engine, candidates, sat, input, opt)
  const a = await run(single), b = await run(batch)
  assert.deepEqual(success(a).exact, success(b).exact)
  assert.equal(a.cand, b.cand)
  assert.equal(a.candidateStats.valid, 5)
  assert.equal(a.candidateStats.complete, true)
  const fallback = await run({ ...single, computeModeNGSOBatch: () => Promise.reject(new Error('批量通道中断')) })
  assert.deepEqual(success(fallback).exact, a.data.exact)
  const all = await run({ computeModeNGSOBatch: (s, lps, options) => {
    const replies = batch.computeModeNGSOBatch(s, lps, options)
    if (opt === margin) console.log('LB-06 candidate PA (W)', replies.map(r => success(r).exact.paRecommendation), 'selected', candidates.indexOf(a.cand) + 1)
    return replies
  } })
  assert.equal(all.cand, a.cand)
  const absent = await run({ computeModeNGSOBatch: () => candidates.map(() => ({ success: true,
    data: { exact: { linkmargin: null, paRecommendationdBResult: null }, linkmargin: '1', paRecommendationdBResult: '3' } })) })
  assert.equal(absent.candidateStats.valid, 0)
  assert.equal(absent.success, false)
  const invalid = await computeWorstCandidate(batch, [...candidates, null, { worst: { up: { elevDeg: null } } }], sat, input, opt)
  assert.equal(invalid.success, false)
  assert.equal(invalid.candidateStats.valid, 5)
  assert.deepEqual(invalid.candidateStats.failures.map(f => f.index), [5, 6])
  assert.equal(invalid.partial.cand, a.cand)
  const part = await run({ computeModeNGSO: (s, lp, options) => lp.minElevation > 89
    ? Promise.reject(new Error('数据不全')) : single.computeModeNGSO(s, lp, options) })
  assert.equal(part.success, false)
  assert.equal(part.candidateStats.valid, 4)
  assert.equal(part.candidateStats.complete, false)
  assert.equal(part.candidateStats.failures[0].index, 2)
  assert.ok(Number.isFinite(part.partial?.data?.exact?.linkmargin))
}
console.log('LB-05/06/07 budget reliability passed')
