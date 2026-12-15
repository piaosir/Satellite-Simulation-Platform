// 同一互视窗下的候选排序、单星透明转发共视和年统计。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import core from '../index.js'
import geo from '../utils/ngsoGeometry.js'
import { computeWorstCandidate } from '../../../src/ngso/ngsoWorst.js'
import * as n from '../../../src/ngso/ngsoParams.js'
import * as e from '../../../src/e2e/e2eParams.js'
import { autoGeoMinElev } from '../../../src/e2e/e2eChainEdit.js'
import { reconcileChainAvailability } from '../../../src/e2e/e2eResults.js'
import { applyPfdOrbit } from '../../../src/shared/lbTreeOrbit.js'
import { resolveGeoT0ISO } from '../../../src/shared/geoT0.js'
import { pf } from '../../../src/shared/num.js'
import { s8LinkParams } from '../../../src/shared/s8Params.js'

const mapDir = resolve('resources/itu')
const rd = name => readFileSync(resolve(mapDir, name + '.bin'))
core.loadFullPrecisionData({ mapDir, rain: rd('p837_r001_v2'), elev: rd('topo_v1'),
  vapor: rd('p836_rho_v1'), vapor2: rd('p836_v2'), cloud: rd('p840_logn_v1') })
const epoch = '2026-10-01T00:00:00Z'
const orbit = { type: 'elements', epoch, altKm: 550, ecc: 0, incl: 0, raan: 0, argp: 0, ma: 0 }
const site = (lonDeg, latDeg = 0, minElevDeg = 10) => ({ lonDeg, latDeg, altKm: 0, minElevDeg })
const spec = { orbit, tx: site(0), rx: site(15), t0ISO: epoch, horizonHours: 24 }
const geom = geo.solveMutualWorstCase(spec)
assert.ok(geom.feasible && geom.candidates.length > 1)
const g = n.defaultsFor
const { satParams, linkParams } = n.buildParams({ ...g(n.SAT_FIELDS), orbitAltitude: 550, orbitInclination: 0 },
  g(n.CARRIER_FIELDS), g(n.TX_FIELDS), g(n.RX_FIELDS), g(n.ES_FIELDS), g(n.ES_FIELDS))
Object.assign(linkParams, { latitude: 0, longitude: 0, altitude: 0, rxLatitude: 0, rxLongitude: 15, rxAltitude: 0,
  antennaDiameter: 0.2, rxAntennaDiameter: 0.6, rxEIRP: 30 })
const input = { ...linkParams, ...s8LinkParams(geom, { minElevUp: 10, minElevDn: 10 }) }
const power = { mode: 'power', powerW: 0.1 }
const engine = { computeModeNGSO: core.computeLinkModeNGSO }
const batch = { computeModeNGSOBatch: (sat, lps, opt) => lps.map(lp => core.computeLinkModeNGSO(sat, lp, opt)) }
for (const opt of [power, { mode: 'balance' }, { mode: 'overbalance', overDb: 2.5 }]) {
  const margins = geom.candidates.map(({ worst: { up, dn } }) => {
    const r = core.computeLinkModeNGSO(satParams, { ...input,
      distanceMode: 'slantRange', slantRange: up.slantKm, minElevation: up.elevDeg, pathAzimuth: up.azDeg,
      rxDistanceMode: 'slantRange', rxSlantRange: dn.slantKm, rxMinElevation: dn.elevDeg, rxPathAzimuth: dn.azDeg }, opt)
    assert.ok(r.success, r.message)
    return r.data.exact.linkmargin
  })
  if (opt === power) assert.ok(margins[0] > 5 && margins.at(-1) < -2)
  for (const api of [batch, engine]) {
    const r = await computeWorstCandidate(api, geom.candidates, satParams, input, opt)
    assert.ok(r.success, r.message)
    assert.equal(r.data.exact.linkmargin, Math.min(...margins))
    assert.equal(r.cand, geom.candidates[margins.indexOf(Math.min(...margins))])
    assert.equal(r.lp.slantRange, r.cand.worst.up.slantKm)
    assert.equal(r.effectiveInputs.linkParams.margin, r.resolvedMargin)
  }
}
const two = geom.candidates.slice(0, 2)
const reply = x => ({ success: true, data: { linkmargin: x.toFixed(2), exact: { linkmargin: x } } })
const select = (...rows) => computeWorstCandidate({ computeModeNGSOBatch: () => rows }, two, satParams, input, power)
assert.equal((await select(reply(0.004), reply(-0.002))).cand, two[1])
assert.equal((await select(reply(5), { success: false, message: '无解' })).success, false)
assert.equal((await select(reply(5))).success, false)

// 两球冠相交也不一定共视，交集须在轨道可达纬度带内。
const circular = { type: 'circular', altKm: 550, inclDeg: 53 }
const pairs = [{ tx: site(0), rx: site(60) }, { tx: site(179), rx: site(-179) },
  { tx: site(0), rx: site(20, 0, 60) }, { tx: site(0), rx: site(20) }]
assert.deepEqual(geo.solveMutualWorstCaseBatch({ orbit: circular, pairs }).map(r => r.feasible), [false, true, false, true])
for (const inclDeg of [0, 180, 53]) {
  const r = geo.solveMutualWorstCase({ orbit: { ...circular, inclDeg }, tx: site(0, 14), rx: site(20, 14) })
  assert.equal(r.feasible, inclDeg === 53)
}
const far = { ...linkParams, rxLongitude: 60 }
for (const p of [far, { ...far, ...s8LinkParams(geom, { minElevUp: 10, minElevDn: 10 }),
  distanceMode: 'slantRange', rxDistanceMode: 'slantRange', slantRange: 1800, rxSlantRange: 1800 }]) {
  const r = core.computeLinkModeNGSO(satParams, p, power)
  assert.equal(r.success, false)
  assert.match(r.message, /共同可见/)
}
// 手动斜距按分项输入估算，不能借用轨道库旧值否决。
assert.ok(core.computeLinkModeNGSO(satParams, { ...far, distanceMode: 'slantRange', rxDistanceMode: 'slantRange',
  slantRange: 12000, rxSlantRange: 12000 }, power).success)

// 自动档实际接线，使用同一颗星和两个不同门限，手动斜距不得参与。
const row = { nodes: [{ ...e.newEsNode('A'), latitude: '0', longitude: '0', carrier: e.defaultCarrier() },
  e.newSatNode('txp', 'S'), { ...e.newEsNode('B'), latitude: '0', longitude: '60' }],
  hops: [{ ...e.newHop(), elevation: '10', slantRange: '1000' }, { ...e.newHop(), frequency: '12.5', elevation: '12', slantRange: '2000' }] }
const entries = { es: () => ({ form: { ...e.defaultsFor(e.ES_FIELDS), antennaDiameter: '0.6', opPowerW: '1' } }),
  sat: () => ({ form: { ...e.defaultsFor(e.SAT_FIELDS), orbitClass: 'NGSO', orbitAltitude: '550', orbitInclination: '0' },
    ngsoSat: { mode: 'search', orbit } }) }
const source = readFileSync(resolve('src/e2e/E2eLinkBudgetApp.vue'), 'utf8')
const body = source.slice(source.indexOf('const stationGeoOf = '), source.indexOf('const solvedHop ='))
const solve = new Function('api', 'hopTypeOf', 'satOrbitOf', 'resolveGeoT0ISO', 'geoT0Mode', 'geoT0ISO',
  'geoHorizonHours', 'pf', 'autoGeoMinElev', 'applyPfdOrbit', body + '\nreturn solveChainGeometry')(
  { linkBudget: { ngsoGeometry: geo.solveMutualWorstCase } }, e.hopTypeOf, () => e.orbitSpecOf(entries.sat(), []),
  resolveGeoT0ISO, { value: 'fixed' }, { value: epoch }, { value: 24 }, pf, autoGeoMinElev, applyPfdOrbit)
const impossible = e.buildChain(row, entries)
assert.match((await solve(row, impossible)).error, /无共视/)
assert.equal(core.computeLinkChain(impossible).success, false)
assert.equal(row.hops[0].slantRange, '1000')
row.nodes[2].longitude = '5'
const expected = geo.solveMutualWorstCase({ ...spec, rx: site(5, 0, 12) })
for (const [tx, rx] of [[100, 100], [99, 100], [99, 99]]) {
  row.nodes[0].availability = String(tx)
  row.nodes[2].availability = String(rx)
  const chain = e.buildChain(row, entries)
  const { solved } = await solve(row, chain)
  assert.ok(solved[0].tISO && solved[0].tISO === solved[1].tISO)
  assert.equal(chain.hops[0].slantRange, expected.worst.up.slantKm)
  assert.equal(chain.hops[1].slantRange, expected.worst.dn.slantKm)
  const result = core.computeLinkChain(chain)
  assert.ok(result.success, result.message)
  const displayed = reconcileChainAvailability(result.data, chain)
  for (const key of ['systemAvailabilityResult', 'interruptionMinutes', 'interruptionHours']) {
    assert.equal(displayed[key], result.data[key])
    if (rx === 100) {
      assert.equal(displayed[key], '')
      assert.equal(displayed.exact[key], null)
    }
  }
  if (rx === 99) assert.equal(displayed.systemAvailabilityResult, '98.01000')
}
const legacy = (type, value) => reconcileChainAvailability({ hops: [{ type, availabilityResult: value }] }, { hops: [{}] })
assert.equal(legacy('up', '100').systemAvailabilityResult, '')
assert.equal(legacy('down', '99.8').systemAvailabilityResult, '99.80000')
assert.equal(legacy('isl', '100').systemAvailabilityResult, '100.00000')
console.log('NGSO candidate ranking, mutual visibility and E2E availability passed')
