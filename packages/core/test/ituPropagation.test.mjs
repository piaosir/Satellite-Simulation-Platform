// ITU-R SG3 CG-3M3J-13-ValEx-Rev8.3.0.xlsx, P.618-14 Att_Tot C26:S73.
// The A_Rain sheet supplies the P.837-7 Annex 1 rates for the same eight sites.
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
const require = createRequire(import.meta.url)
const itu = require('../utils/itu/index.js')
const core = require('../index.js')
const rows = require('./fixtures/sg3-att-tot.json')
const rainRows = require('./fixtures/sg3-paths.json')['P.618-14 A_Rain']
function close(x, y, tol = 1e-9) {
  assert.ok([x, y].every(Number.isFinite) && Math.abs(x - y) <= tol, x + ' vs ' + y)
}
let formula = 0, automatic = 0, matched = 0, outside = 0
assert.equal(rows.length, 48)
for (const [lat, lon, hsKm, satLon, f, el, D, eta, tau, p, Ao, Aw, AG, AC, AR, AS, AT] of rows) {
  const fromTerms = itu.totalAtmosphere(p, AG, AC, AR, AS)
  close(fromTerms, AT, 1e-9 * AT)
  formula = Math.max(formula, Math.abs(fromTerms - AT))
  const site = { lat, lon, hsKm, satLon, f, el, D, eta, tau, p, pol: 'H' }
  const R001 = rainRows.find(r => r[0] === lat && r[1] === lon)[9]
  const direct = itu.propagation({ ...site, R001 })
  close(direct.AT, AT, 0.001)
  matched = Math.max(matched, Math.abs(direct.AT - AT))
  const auto = itu.propagation(site)
  close(auto.gas.Ao, Ao, 0.001)
  close(auto.gas.Aw, Aw, 0.001)
  close(auto.AC, AC, 0.001)
  close(auto.AS, AS, 0.001)
  const delta = Math.abs(auto.AT - AT)
  if (delta > 0.001) {
    outside++
    assert.ok(Math.abs(auto.R001 - R001) > 1e-9)
    close(itu.totalAtmosphere(p, auto.AG, auto.AC, AR, auto.AS), AT, 0.001)
  }
  automatic = Math.max(automatic, delta)
}
console.log('SG3 Att_Tot (48), max dB', { formula, matched, automatic, outside })
for (const p of [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10, 50]) {
  assert.equal(itu.exceedance(100 - p), p)
  for (const sign of [-1, 1]) assert.equal(itu.normalizeP(p + sign * 1e-10), p + sign * 1e-10)
}
assert.equal(itu.totalAtmosphere(0.0001, 1, 2, 3, 4), null)
close(itu.totalAtmosphere(5, 1, 2, 3, 4), 1 + Math.sqrt(41))
close(itu.totalAtmosphere(5.000001, 1, 2, 3, 4), 1 + Math.sqrt(20))
close(itu.worstMonth(100), 100)
close(itu.worstMonth(0.000001), 0.000012)
close(itu.worstMonth(10), 28.5 * 3 ** -0.13)
const base = { lat: 23, lon: 112, el: 35, hsKm: 0, D: 1.2, eta: 0.6, pol: 'C', f: 14.25, p: 0.1 }
for (const f of [4.2, 6.175, 6.5, 11.75, 12.25, 14.25, 17.7, 19.7, 20.2, 27.5, 29.5, 30, 37.5, 40, 47.2, 50.2]) {
  for (const [lat, lon, hsKm] of [[0, 179.99, 0], [23, 112, 0.02], [31, 35.5, -0.4], [32, 90, 5], [70, -179, 0], [90, 0, 0]]) {
    const r = itu.propagation({ ...base, f, lat, lon, hsKm })
    close(r.AT, r.AG + Math.hypot(r.AC + r.AR, r.AS))
    close(r.AG, r.gas.Ao + r.gas.Aw)
    assert.equal(r.gas.hSurf, hsKm)
  }
}
for (const el of [5, 5.001, 89.999999, 90]) assert.ok(itu.propagation({ ...base, el }).AT > 0)
for (const f of [1.5, 2.1]) assert.equal(itu.propagation({ ...base, f }).AT, null)
const dry = itu.propagation({ ...base, R001: 0 })
assert.ok(dry.AR === 0 && dry.AG > 0 && dry.AC > 0 && dry.AS > 0)
const clear = itu.propagation({ ...base, p: 0 })
assert.equal(clear.AT, clear.AG)
assert.equal(clear.AS, 0)
assert.equal(itu.propagation({ ...base, el: 4.999 }).AT, null)
assert.throws(() => itu.propagation({ ...base, p: 0.0001 }), RangeError)
const sat = { orbitPosition: 95, frequencyBand: 'Ku' }
const input = { latitude: 23, longitude: 112, altitude: 12.75, rxLatitude: 23, rxLongitude: 112, rxAltitude: 12.75,
  antennaDiameter: 1.2, rxAntennaDiameter: 1.2, antennaEfficiency: 60, rxAntennaEfficiency: 60,
  centerFrequency: 14.25, rxCenterFrequency: 14.25, uplinkPolarization: 'RHCP', downlinkPolarization: 'LHCP',
  uplinkAvailability: 99.9, rxDownlinkAvailability: 99.9, rainRate: 80, rxRainRate: 80 }
const g = core.computeLinkMode(sat, input, { mode: 'margin' }).data
const el = g.exact.elevationResult
const fixed = { ...input, orbitAltitude: 550, rxOrbitAltitude: 550, minElevation: el, rxMinElevation: el }
const n = core.computeLinkModeNGSO(sat, fixed, { mode: 'margin' }).data
const standalone = core.calculateRainAttenuation({ lat: 23, lon: 112, altitude: 12.75, freq: 14.25, pol: 'C',
  elevation: el, diameter: 1.2, efficiency: 60, rainRate: 80, availability: 99.9 })
const regen = require('../utils/linkCalculatorRegen.js')
const up = regen.computeRegenUplinkMode(sat, fixed, { mode: 'power', powerW: 120 }).data
const dn = regen.computeRegenDownlinkMode(sat, fixed, { mode: 'power' }).data
// 已保存的卫星即使选过「仅设备」，星地段也必须合成 P.618 雨致去极化。
const legacySat = { ...sat, rainXpdMode: '仅设备' }
const wetXpi = -10 * Math.log10(10 ** (-26 / 10) + 10 ** (-standalone.rainXPD / 10))
const bothSides = ['wetXpolUplinkFactorResult', 'wetXpolDownlinkFactorResult']
for (const [engine, keys] of [
  [core.computeLinkMode, bothSides],
  [core.computeLinkModeNGSO, bothSides],
  [regen.computeRegenUplinkMode, ['effectiveXpolUplinkFactorResult']],
  [regen.computeRegenDownlinkMode, ['effectiveXpolDownlinkFactorResult']]
]) {
  const r = engine(legacySat, fixed, { mode: 'power', powerW: 120 })
  assert.ok(r.success, r.message)
  for (const key of keys) close(r.data.exact[key], wetXpi)
  if (keys === bothSides) {
    const x = r.data.exact
    close(x.effectiveXpolUplinkFactorResult, x.appliedUplinkRainXpd == null ? 26 : wetXpi)
    close(x.effectiveXpolDownlinkFactorResult, x.appliedDownlinkRainXpd == null ? 26 : wetXpi)
  }
}
// Budget rows report the AS used in AT, including extrapolation and the rain-tail boundary.
for (const [engine, orbitType] of [[core.computeLinkMode, 'GEO'], [core.computeLinkModeNGSO, 'NGSO']]) {
  for (const [uplinkAvailability, rxDownlinkAvailability] of [[99.995, 99.99999], [99.999, 100], [100, 99.999]]) {
    const r = engine(sat, { ...fixed, uplinkAvailability, rxDownlinkAvailability }, { mode: 'margin' })
    assert.ok(r.success, r.message)
    const rows = core.buildWaterfallSegments({ results: r.data, orbitType }).flatMap(s => s.rows)
    const row = rows.find(v => v.id === 'uplinkScintillationResult')
    assert.ok(row, orbitType + ' scintillation row')
    const x = r.data.exact
    for (const [side, availability, shown, rain] of [
      ['uplink', uplinkAvailability, row.num, x.uplinkRainAttenuation],
      ['downlink', rxDownlinkAvailability, row.numDown, x.downlinkRainAttenuationResult]
    ]) {
      const as = x[side + 'ScintillationResult']
      const p = availability === 100 ? 0 : Math.max(0.001, itu.exceedance(availability))
      close(as, itu.scintillation({ ...base, el, p }).A)
      close(shown, as, 0.000051)
      close(x[side + 'TotalAttenuationResult'], x[side + 'AtmosphericAttenuationResult'] +
        Math.hypot(rain + x[side + 'CloudAttenuation'], as))
    }
  }
}
for (const [key, term] of Object.entries({ AtmosphericAttenuationResult: 'AG', CloudAttenuation: 'AC',
  ScintillationResult: 'AS', RainAttenuation: 'AR', TotalAttenuationResult: 'AT' })) {
  const value = standalone.propagation[term]
  const uk = 'uplink' + key, dk = 'downlink' + key + (term === 'AR' ? 'Result' : '')
  for (const x of [g.exact[uk], n.exact[uk], g.exact[dk], n.exact[dk], up.exact[uk], dn.exact[dk]]) close(x, value)
}
for (const d of [g, n]) {
  const x = d.exact
  close(x.uplinkCarrierLevel, x.stationEIRPResult - x.uplinkAppliedPathLossResult)
  close(x.downlinkCarrierLevel, x.transponderOutputEIRP - x.downlinkFSLResult - x.downlinkAppliedAttenuationResult - x.downlinkMiscLossResult)
  close(10 ** (-x.carrierTotalCN / 10), 10 ** (-x.uplinkCN / 10) + 10 ** (-x.downlinkCN / 10), 1e-10)
}
for (const [d, side] of [[g, 'Uplink'], [n, 'Downlink'], [up, 'Uplink'], [dn, 'Downlink']]) {
  const x = d.exact
  close(x['actual' + side + 'CN0'], x[side.toLowerCase() + 'CN'] + x.RXnoiseBW)
  close(x['actual' + side + 'CT'], x['actual' + side + 'CN0'] - 228.6)
  close(x.carrierTotalCN0, x.carrierTotalCN + x.RXnoiseBW)
}
const pin = core.computeLinkMode(sat, input, { mode: 'power', powerW: g.exact.paRecommendation })
close(pin.resolvedMargin, g.exact.linkmargin)
console.log('Propagation boundaries, cross-engine and power closure OK')

// Use the same paths through a multi-hop transaction, structured-clone (IPC) and parameter scan.
const ground = { kind: 'es', latitude: 23, longitude: 112, altitude: 12.75, availability: 99.9,
  rainRate: 80, antennaDiameter: 1.2, antennaEfficiency: 60, rxAntennaEfficiency: 60, powerW: 120 }
const hop = { frequency: 14.25, polarization: 'RHCP', elevation: el, slantRange: 39500, miscLoss: 0.3 }
const chain = core.computeLinkChain({
  nodes: [ground, { kind: 'regen', rainXpdMode: '仅设备', gt: 2, eirp: 42 }, { ...ground }],
  hops: [hop, { ...hop }], carrier: { infoRate: 2048, modulation: 'QPSK', fec: '3/4', ebno: 5.5 }
})
assert.ok(chain.success, chain.message)
for (const item of chain.data.hops) {
  assert.ok(!item.propagation.airborne)
  assert.equal(item.propagation.xpdStatus, 'ok')
  close(item.propagation.XPD, standalone.rainXPD)
  for (const term of ['AG','AC','AR','AS','AT']) close(item.propagation[term], standalone.propagation[term])
  close(item.propagation.AO + item.propagation.AW, item.propagation.AG)
}

// High platforms use a P.835 reference profile from their actual altitude.
// Check separate engines, §8, §4.3–4.5 P.2041 gates and the space boundary.
const high = { ...fixed, altitude: 50000, rxAltitude: 60000, uplinkAvailability: 99.999, rxDownlinkAvailability: 99.99999 }
const stats = { ...high, s8Mode: true, s8OrbitAltKm: 550, s8InclDeg: 53, s8MinElevUp: 10, s8MinElevDn: 10 }
for (const [engine, params, orbitType, sides] of [
  [core.computeLinkMode, high, 'GEO', ['uplink', 'downlink']],
  [core.computeLinkModeNGSO, high, 'NGSO', ['uplink', 'downlink']],
  [core.computeLinkModeNGSO, stats, 'NGSO', ['uplink', 'downlink']],
  [regen.computeRegenUplinkMode, high, 'REGEN', ['uplink']],
  [regen.computeRegenDownlinkMode, high, 'REGEN', ['downlink']]
]) {
  const r = engine(sat, params, { mode: 'power', powerW: 120 })
  assert.ok(r.success, r.message)
  const x = r.data.exact
  const rows = core.buildWaterfallSegments({ results: r.data, orbitType }).find(s => s.id === 'propagation').rows
  const row = rows.find(v => v.id === sides[0] + 'ScintillationResult')
  for (const [i, side] of sides.entries()) {
    assert.equal(r.data[side + 'Airborne'], true)
    for (const term of ['OxygenAttenuation', 'WaterVapourAttenuation', 'AtmosphericAttenuation'])
      assert.ok(x[side + term + 'Result'] > 0)
    const ag = x[side+'AtmosphericAttenuationResult']
    close(ag, x[side+'OxygenAttenuationResult'] + x[side+'WaterVapourAttenuationResult'])
    if (params.s8Mode) assert.ok(r.data[side + 'S8'].applied)
    const as = x[side + 'ScintillationResult']
    assert.equal(as,0)
    assert.equal(x[side+'CloudAttenuation'],0)
    close(i ? row.numDown : row.num, as, 0.000051)
    close(x[side + 'TotalAttenuationResult'], ag, 1e-8)
    close(x[side + 'ClearSkyTemperatureResult'], itu.skyNoise({A_G:ag,Ts:x[side+'MeanTemperatureResult']}).clear)
  }
}
const mixed = core.computeLinkMode(sat, { ...input, rxAltitude: 60000, rxDownlinkAvailability: 100 }, { mode: 'margin' })
assert.ok(mixed.success, mixed.message)
assert.ok(!mixed.data.uplinkAirborne)
assert.equal(mixed.data.downlinkAirborne, true)
close(mixed.data.exact.uplinkAtmosphericAttenuationResult, g.exact.uplinkAtmosphericAttenuationResult)
assert.ok(mixed.data.exact.downlinkTotalAttenuationResult > 0)
assert.equal(mixed.data.exact.downlinkScintillationResult, 0)
const highPath = { ...base, hsKm: 60 }
close(itu.budgetPropagation(highPath).rawGas.A,itu.slantPathLayered(highPath.f,highPath.el,60,100).A)
assert.ok(itu.budgetPropagation({ ...highPath, el: 3, p: 0 }).AG > 0)
close(itu.propagation(highPath).AG,itu.budgetPropagation(highPath).AG)
assert.ok(itu.budgetPropagation({ ...highPath, el: 3, hsKm: -0.4, p: 0 }).AG > 0)
const highBand = itu.budgetPropagation({ ...highPath, f: 351 })
assert.equal(highBand.highFrequencyEstimate, true)
close(highBand.AG, itu.slantPathLayered(351, highBand.gas.apparent, 60, 100).A)
const extendedBand = itu.budgetPropagation({ ...highPath, f: 1001 })
assert.equal(extendedBand.highFrequencyEstimate, true)
assert.ok(extendedBand.AG > 0)
assert.throws(() => itu.slantPathLayered(1001, highBand.gas.apparent, 60, 100), /范围/)
const highBandChain = core.computeLinkChain({
  nodes: [ground, { kind: 'regen', gt: 2, eirp: 42 }, { ...ground }],
  hops: [{ ...hop, frequency: 120 }, hop], carrier: { infoRate: 2048, modulation: 'QPSK', fec: '3/4', ebno: 5.5 }
})
assert.ok(highBandChain.success, highBandChain.message)
assert.equal(highBandChain.data.hops[0].propagation.highFrequencyEstimate, true)
assert.equal(highBandChain.data.hops[1].propagation.highFrequencyEstimate, undefined)
const highStation = { ...ground, altitude: 60000, availability: 99.99999 }
const highChain = core.computeLinkChain({
  nodes: [highStation, { kind: 'regen', gt: 2, eirp: 42 }, { ...highStation }],
  hops: [hop, { ...hop }], carrier: { infoRate: 2048, modulation: 'QPSK', fec: '3/4', ebno: 5.5 }
})
assert.ok(highChain.success, highChain.message)
for (const { propagation: path, scintResult } of highChain.data.hops) {
  assert.equal(path.airborne, true)
  assert.ok(path.AO>0 && path.AW>0)
  close(path.AG, path.AO+path.AW)
  assert.equal(path.AS,0)
  close(+scintResult, path.AS, 0.00051)
  close(path.AT, path.AG + Math.hypot(path.AC, path.AS))
}
const keys = ['uplinkTotalAttenuationResult','downlinkTotalAttenuationResult','uplinkScintillationResult','uplinkCloudAttenuation']
const sweep = require('../utils/linkSweep.js').sweepLink({ engine: 'geo', satParams: sat, linkParams: input,
  x: { key: 'antennaDiameter', min: 1.2, max: 1.3, steps: 2 }, keys })
assert.equal(sweep.ok, 2)
for (const key of keys) close(sweep.series[key][0], g.exact[key])
for (const [d, orbitType] of [[g, 'GEO'], [n, 'NGSO']]) {
  const results = structuredClone(d)
  const rows = core.buildWaterfallSegments({ results, orbitType }).find(s => s.id === 'cascade').rows
  const losses = rows.filter(r => r.kind === 'loss' && r.label === '总大气衰减')
  assert.equal(losses.length, 2)
  close(+losses[0]._raw, d.exact.uplinkAppliedAttenuationResult)
  close(+losses[1]._raw, d.exact.downlinkAppliedAttenuationResult)
  assert.ok(!rows.some(r => r.kind === 'loss' && /气体吸收|云雾|降雨衰减|闪烁/.test(r.label)))
}
