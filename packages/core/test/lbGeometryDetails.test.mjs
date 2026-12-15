import assert from 'node:assert/strict'
import geo from '../utils/ngsoGeometry.js'
import { ngsoGeometryDetails } from '../../../src/ngso/geometryDetails.js'
import { regenGeometryDetails } from '../../../src/regen/geometryDetails.js'
import { regenHopGeometry } from '../../../src/regen/regenModeScope.js'
import { budgetIndex, budgetLayout, searchBudget } from '../../../src/shared/lbBudgetDetails.js'

// 同一小时跨纽约夏令时回拨；西经、南纬，收发两站斜距和多普勒刻意不同。
const span = { t0ISO: '2026-11-01T05:52:12.123Z', horizonHours: 1 }
const orbit = { type: 'elements', altKm: 20200, incl: 55, ecc: 0.01, raan: 215, argp: 140, ma: 57, epoch: span.t0ISO, noradId: 26407 }
const tx = { lonDeg: -89, latDeg: -16, minElevDeg: 10, altKm: 0, freqGHz: 14.25 }
const rx = { lonDeg: -63, latDeg: -18, minElevDeg: 5, altKm: 0, freqGHz: 12.25 }
const g = geo.solveMutualWorstCase({ orbit, tx, rx, ...span })
assert.ok(g.feasible, g.reason)
const delay = km => (km / 299792.458 * 1000).toFixed(3)
function read(model, input, lang = 'zh', tz = 'utc') {
  const before = structuredClone(input)
  const groups = model(input, lang, tz)
  const layout = budgetLayout([], lang, model === ngsoGeometryDetails ? 'NGSO' : 'REGEN', groups)
  const blocks = layout.pages.orbit.flat()
  const access = blocks.filter(b => b.id === 'orbitAccess')
  assert.equal(access.length, 1)
  const fields = Object.fromEntries(budgetIndex([], lang, groups).map(r => [r.id, r]))
  const rows = Object.fromEntries(blocks.flatMap(b => b.rows.map(r => [r.id, r])))
  assert.deepEqual(input, before)
  return { access: access[0], fields, values: id => rows[id].cells.map(c => c.text) }
}

const ngso = read(ngsoGeometryDetails, g, 'zh', 'America/New_York')
assert.equal(ngso.access.locate, true)
assert.equal(ngso.access.refMs, Date.parse(g.search.typicalISO))
assert.deepEqual(ngso.values('orbitWindowStart'), ['1 Nov 2026 01:52:12.123'])
assert.deepEqual(ngso.values('orbitWindowEnd'), ngso.values('orbitWindowStart'))
assert.equal(ngso.fields.orbitWindowStart.unit, 'UTC−4')
assert.equal(ngso.fields.orbitWindowEnd.unit, 'UTC−5')
assert.match(ngso.values('orbitSubPoint')[0], /^\d+\.\d{3}°W, \d+\.\d{3}°S$/)
const w = g.worst
assert.deepEqual(ngso.values('linkDelayResult'), [delay(w.up.slantKm + w.dn.slantKm)])
assert.deepEqual(ngso.values('maxDopplerUplinkResult'), [w.maxDopplerUpHz, w.maxDopplerDnHz].map(hz => (hz / 1000).toFixed(3)))

// 分程取预算的上、下行原值，单程总时延与 RTT 不能挂在上行列。
const snapshot = [
  { id: 'geometry', title: '几何与天线', cols: 2, rows: [
    { id: 'elevationResult', label: '对卫星仰角', up: w.up.elevDeg.toFixed(2), down: w.dn.elevDeg.toFixed(2), unit: '°' },
    { id: 'txAntennaGainResult', label: '天线增益', up: '45', down: '33', unit: 'dBi' }
  ] },
  { id: 'satellite', title: '卫星参数', cols: 2, rows: [
    { id: 'linkDelayUpResult', label: '单程传播时延', up: delay(w.up.slantKm), down: delay(w.dn.slantKm), unit: 'ms' },
    { id: 'estimatedRTT', label: '估算 RTT', up: '324.5752', down: '', unit: 'ms' }
  ] }
]
const groups = ngsoGeometryDetails(g)
const before = structuredClone([snapshot, groups])
const model = budgetLayout(snapshot, 'zh', 'NGSO', groups)
assert.deepEqual(model.tabs.slice(0, 3).map(tab => tab.label), ['常用', '卫星几何', '载波与天线'])
const fields = page => model.pages[page].flat().flatMap(b => b.rows)
assert.deepEqual(fields('carrier').map(r => r.id), ['txAntennaGainResult'])
assert.deepEqual(fields('orbit').find(r => r.id === 'linkDelayUpResult').cells.map(c => c.text), [delay(w.up.slantKm), delay(w.dn.slantKm)])
assert.deepEqual(fields('orbit').find(r => r.id === 'estimatedRTT').cells.map(c => c.text), ['324.5752'])
const index = budgetIndex(snapshot, 'zh', groups)
assert.equal(searchBudget(index, '卫星几何 仰角').filter(r => r.id === 'elevationResult').length, 1)
assert.equal(searchBudget(index, 'RAAN')[0].id, 'orbitRaan')
assert.deepEqual([snapshot, groups], before)
assert.equal(budgetLayout(snapshot, 'zh', 'NGSO').tabs[1].label, '载波与几何')

// 再生式单跳沿用同一份非对称几何，避免镜像站让错取另一侧的回归漏检。
for (const down of [false, true]) {
  const side = down ? 'dn' : 'up'
  const geom = regenHopGeometry(structuredClone(g), side)
  const access = geo.solveAccessWindows({ orbit, station: down ? rx : tx, ...span })
  const doc = read(regenGeometryDetails, { geom, access, linkType: down ? 'downlink' : 'uplink' }, 'en', 480)
  assert.equal(doc.access.tzLabel, 'UTC+8')
  assert.deepEqual(doc.values('orbitSearchStart'), ['1 Nov 2026 13:52:12.123'])
  assert.deepEqual(doc.values(down ? 'rxSlantRangeResult' : 'slantRangeResult'), [w[side].slantKm.toFixed(2)])
  assert.deepEqual(doc.values('linkDelayResult'), [delay(w[side].slantKm)])
  const id = down ? 'maxDopplerDownlinkResult' : 'maxDopplerUplinkResult'
  assert.equal(doc.fields[id].unit, 'kHz')
  const hz = down ? w.maxDopplerDnHz : w.maxDopplerUpHz
  assert.deepEqual(doc.values(id), [(hz / 1000).toFixed(3)])
}

for (const laser of [false, true]) {
  const orbitA = laser ? { type: 'circular', altKm: 20000, inclDeg: 45 }
    : { type: 'snapshot', lonDeg: -82, latDeg: -14, altKm: 35786 }
  const islGeo = geo.solveIslWorstCase({ orbitA, orbitB: orbit, freqGHz: laser ? 299792458 / 1550 : 23, ...span })
  assert.ok(islGeo.feasible, islGeo.reason)
  const doc = read(regenGeometryDetails, { islGeo, linkType: laser ? 'laser' : 'isl', txName: 'A', satName: 'B' })
  assert.equal(doc.access.locate, !islGeo.representative)
  assert.equal(doc.access.tzLabel, 'UTCG')
  assert.deepEqual(doc.values('islDelayResult'), [delay(islGeo.worst.rangeKm)])
  const id = laser ? 'laserDopplerResult' : 'islDopplerResult'
  assert.equal(doc.fields[id].unit, laser ? 'GHz' : 'kHz')
  assert.deepEqual(doc.values(id), [(islGeo.worst.maxDopplerHz / (laser ? 1e9 : 1e3)).toFixed(3)])
  assert.deepEqual(doc.fields.orbitSatnum.values.map(v => v.head), ['发射', '接收'])
  assert.deepEqual(doc.values('orbitSatnum'), ['—', '26407'])
}
console.log('PASS: NGSO and regenerative geometry, single-hop delay, Doppler units, time zones and immutable snapshots')
