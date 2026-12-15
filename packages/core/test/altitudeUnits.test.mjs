import assert from 'node:assert/strict'
import { stateInKm, kmToMetres, stationPasteRows } from '../../../src/shared/altitudeUnits.js'
import { sheetToRecords } from '../../../src/shared/gridXlsx.js'
import rain from '../utils/rainAttenuation.js'
import * as geo from '../../../src/linkbudget/params.js'
import * as ngso from '../../../src/ngso/ngsoParams.js'
import * as regen from '../../../src/regen/regenParams.js'
import { buildRainCase } from '../../../src/rain/rainParams.js'
import { NODE_ES_FIELDS, serializeChainsState } from '../../../src/e2e/e2eParams.js'
import { toMiniParams } from '../../../src/shared/lbMiniExport.js'

const tx = { altitude: '30000' }, rx = { rxAltitude: '0.047' }
for (const p of [geo, ngso, regen]) {
  assert.equal(p.TX_FIELDS.find(f => f.key === 'altitude').unit, 'km')
  assert.equal(p.RX_FIELDS.find(f => f.key === 'rxAltitude').unit, 'km')
}
for (const p of [geo, ngso]) {
  const lp = p.buildParams({}, {}, tx, rx).linkParams
  assert.deepEqual([lp.altitudeUnit, +lp.altitude, +lp.rxAltitude], ['km', 30000, 0.047])
  const mini = toMiniParams(p, { txStation: tx, rxStation: rx }).linkParams
  assert.deepEqual([mini.altitude, mini.rxAltitude], [30000000, 47])
}
for (const [params, active, inactive, height] of [
  [regen.buildRegenParams({}, {}, tx), 'altitude', 'rxAltitude', 30000],
  [regen.buildRegenDownlinkParams({}, {}, rx), 'rxAltitude', 'altitude', .047]
]) {
  const lp = params.linkParams
  assert.deepEqual([lp.altitudeUnit, +lp[active]], ['km', height])
  // 单向再生没有镜像站。对向站高缺席，防止改回虚拟段。
  assert.equal(Object.hasOwn(lp, inactive), false)
}
assert.equal(buildRainCase(tx).altitudeUnit, 'km')
assert.equal(NODE_ES_FIELDS.find(f => f.key === 'altitude').unit, 'km')
assert.equal(serializeChainsState([], 'auto').altitudeUnit, 'km')

const legacy = {
  links: [{ altitude: '30000000', rxAltitude: '-50', orbitAltitude: 550, _geoAuto: { rxAltitude: '-50' } }],
  chains: [{ nodes: [{ altitude: 47 }, { altitude: '' }] }],
  cases: [{ altitude: null }, { altitude: '0' }]
}
const km = stateInKm(legacy)
assert.equal(km.links[0].altitude, '30000')
assert.equal(km.links[0].rxAltitude, '-0.05')
assert.equal(km.links[0]._geoAuto.rxAltitude, '-0.05')
assert.equal(km.links[0].orbitAltitude, 550)
assert.deepEqual(km.chains[0].nodes, [{ altitude: 0.047 }, { altitude: '' }])
assert.deepEqual(km.cases, legacy.cases)
assert.equal(legacy.links[0].altitude, '30000000')
assert.equal(stateInKm(km), km)
assert.equal(kmToMetres(''), null)
assert.equal(kmToMetres(10.668), 10668)

assert.deepEqual(stationPasteRows([['发信站·海拔高度 (m)', '收信站·海拔高度 (km)'], ['47', '30000']]), [['0.047', '30000']])

const cols = ['altitude', 'rxAltitude'].map(key => ({ key, label: '海拔高度', unit: 'km' }))
const { records } = sheetToRecords({ rows: [
  ['海拔高度（米）', '海拔高度 (km)'], ['30000000', 30000], [47, -0.05], ['', 0]
] }, cols)
assert.deepEqual(records, [{ altitude: '30000', rxAltitude: '30000' }, { altitude: '0.047', rxAltitude: '-0.05' }, { altitude: '', rxAltitude: '0' }])

const site = { lat: 30, lon: 120, elevation: 35, freq: 14, rainRate: 40, availability: 99.99 }
const r = rain.calculateRainAttenuation({ ...site, altitudeUnit: 'km', altitude: 0.047 })
assert.ok(!r.error, r.message)
assert.equal(r.altitude, 0.047)
assert.equal(r.propagation.hsKm, 0.047)
assert.equal(r.propagation.AT, rain.calculateRainAttenuation({ ...site, altitude: 47 }).propagation.AT)
