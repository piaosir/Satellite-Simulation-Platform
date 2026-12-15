import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileScript, parse } from '@vue/compiler-sfc'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { selectedSites, stationImportPlan, stationSiteGroups, stationSources } from '../../../src/shared/stationImport.js'
import { createSiteLookup } from '../../../src/e2e/e2eSites.js'
import { buildRainCase, defaultRow, rainFields } from '../../../src/rain/rainParams.js'
import { buildSpec, normState } from '../../../src/suntool/sunParams.js'
import core from '../index.js'
import { waitForStationGeo, fillStationGeo } from '../../../src/shared/lbDefaultSite.js'

const markers = {
  points: [{ lon: '', lat: 0 }, { lon: 0, lat: 0, color: '#123456' }],
  stations: [{ id: 's', name: 'A', lon: 80, lat: 20, diaM: 5, radome: true }],
  trajectories: [
    { id: 't', name: 'Sea', kind: 'sea', pts: [{ lon: 100, lat: 20 }] },
    { id: 'f', name: 'Air', kind: 'flight', color: '#abcdef', pts: [{ lon: 0, lat: 20, altM: 1000 }, { lon: 1, lat: 20, altM: 1500 }] }
  ]
}
const polygon = { id: 'p', name: 'P', pts: [[20, 30], [0, 0], [20, 30]] }
const catalog = stationSources(markers, { polys: [polygon] }, { markStyle: { tjSea: '#123123' } })
assert.equal(catalog.pts.length, 1)
assert.equal(catalog.pts[0].legend.text, 2)
assert.equal(catalog.pts[0].legend.badge.fill, '#123456')
assert.deepEqual(catalog.trajs.map(t => [t.legend.icon, t.legend.color]), [['ship', '#123123'], ['plane', '#abcdef']])
assert.equal(stationSources(markers, [], { mkPtIdxShow: false, markStyle: { ptShape: 'square' } }).pts[0].legend.shape, 'square')
assert.deepEqual(stationSources({}, [polygon]).polygons, catalog.polygons)
const [station, ...flight] = selectedSites(catalog, { sts: ['s'], trajs: ['f'] })
assert.equal(station.diaM, 5)
assert.equal(station.radome, true)
assert.deepEqual(flight.map(s => [s.name, s.altM, s.legend.icon]), [['Air#1', 1000, 'plane'], ['Air#2', 1500, 'plane']])
const vertices = selectedSites(catalog, { polygons: ['p'] })
assert.deepEqual(vertices.map(v => [v.name, v.lon, v.lat]), [['P#1', 20, 30], ['P#2', 0, 0], ['P#3', 20, 30]])

// 端到端按节点单选，航点编号、高度和闭合顶点与站址表批量导入一致。
const mapGroups = stationSiteGroups(catalog)
assert.deepEqual(mapGroups.map(g => [g.id, g.items.length]), [['pts', 1], ['sts', 1], ['trajs', 3], ['polygons', 3]])
assert.equal(mapGroups[0].items[0].name, '点标记2')
assert.equal(mapGroups[1].items[0].legend.type, 'station')
assert.deepEqual(mapGroups[2].items.map(i => [i.name, i.altM]), [['Sea#1', undefined], ['Air#1', 1000], ['Air#2', 1500]])
assert.deepEqual(mapGroups[3].items.map(i => i.name), vertices.map(v => v.name))
const ids = mapGroups.flatMap(g => g.items.map(i => i.id))
assert.equal(new Set(ids).size, ids.length)

// 同坐标从地面换到空中或换回地面时，前一次回包不能覆盖当前读数。
const node = { kind: 'es', _id: 'a', longitude: '0', latitude: '20', altitude: '1', rainRate: '0' }
const chain = { nodes: [node] }
const pending = []
const lookup = createSiteLookup([chain], (lat, lon) => new Promise(resolve => pending.push({ lat, lon, resolve })), 0)
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
lookup.scanSites('prime')
lookup.scanSites('live')
await tick()
assert.equal(pending.length, 0)
lookup.scanSite(node, 'all')
await tick()
lookup.scanSite(node, 'all', true)
lookup.scanSites('live')
pending.shift().resolve({ altitude: 0.02, rainRate: 20 })
await tick()
assert.equal(node.rainRate, '0')
assert.equal(pending.length, 1)
pending.shift().resolve({ altitude: 0.03, rainRate: 42 })
await tick()
assert.deepEqual([node.altitude, node.rainRate], ['1', '42'])
lookup.scanSite(node, 'all')
node.rainRate = '27'
await tick()
pending.shift().resolve({ altitude: 0.03, rainRate: 99 })
await tick()
assert.deepEqual([node.altitude, node.rainRate], ['0.03', '27'])
node.longitude = '-1'
lookup.scanSites('live')
node.longitude = '-12'
lookup.scanSites('live')
await tick()
assert.deepEqual(pending.map(p => [p.lon, p.lat]), [[-12, 20]])
chain.nodes = []
lookup.scanSites('live')
pending.shift().resolve({ rainRate: 99 })
await tick()
assert.equal(node.rainRate, '27')
lookup.dispose()

const imported = { ...node, _id: 'flight', altitude: '8.5' }
const batch = createSiteLookup([{ nodes: [imported] }], async () => ({ rainRate: 51, altitude: 0.07 }))
batch.scanSites('live', new Set(['flight']))
await batch.flushSites()
assert.deepEqual([imported.altitude, imported.rainRate], ['8.5', '51'])
batch.dispose()

const groups = ['tx', 'rx'].map(kind => ({ kind, name: kind, lon: kind + 'Lon', lat: kind + 'Lat' }))
const rows = [{ tx: 'A', rx: 'B' }, { tx: 'C' }, { rxLon: 0 }, {}]
const plan = (picks, mode = 'fill') => stationImportPlan(groups, rows, picks, mode, 2)
assert.deepEqual(plan({ rx: vertices }).rows.map(r => r.index), [1, 3, 4])
const fanOut = plan({ tx: [station], rx: vertices })
assert.equal(fanOut.mismatch, false)
assert.deepEqual(fanOut.rows.map(r => r.index), [3, 4, 5])
assert.ok(fanOut.rows.every(r => r.sites.tx === station))
assert.deepEqual(plan({ tx: vertices, rx: [station] }, 'append').rows.map(r => r.index), [4, 5, 6])
assert.deepEqual(plan({ tx: flight, rx: flight }, 'current').rows.map(r => [r.index, r.sites.rx.name]), [[2, 'Air#1'], [3, 'Air#2']])
assert.equal(plan({ tx: flight, rx: vertices }).mismatch, true)
assert.deepEqual(stationImportPlan(groups, rows, { rx: flight }, 'current', 99).rows.map(r => r.index), [3, 4])

// 执行组件实际的 setup，子组件用空壳，SSR 提供 Vue 生命周期。
async function setupComponent(path, props, emit) {
  const file = new URL('../../../src/' + path, import.meta.url)
  const descriptor = parse(readFileSync(file, 'utf8')).descriptor
  const script = compileScript(descriptor, { id: 'station-import' }).content.replace(/from '([^']+)'/g, (_, spec) => {
    const url = spec === 'vue' ? import.meta.resolve('vue') : spec.endsWith('.vue')
      ? 'data:text/javascript,export default {}' : new URL(spec, file).href
    return 'from ' + JSON.stringify(url)
  })
  const { default: component } = await import('data:text/javascript;base64,' + Buffer.from(script).toString('base64'))
  let state
  await renderToString(createSSRApp({ setup(_, context) {
    state = component.setup(props, emit ? { ...context, emit } : context)
    return () => h('div')
  } }))
  return state
}
async function preview(items) {
  const state = await setupComponent('components/StationImportDialog.vue', {
    groups, stations: [{ rx: 'A', rxLon: '1', rxLat: '2' }], initialSide: 'rx',
    formatCoordinate: String, placeholder: () => '', applyCityByName: () => false
  })
  state.add(items)
  return state
}
const clear = await preview([station, flight[0]])
clear.grid.sel.value = { ar: 0, ri: 1, ac: 3, ci: 5 }
clear.grid.clearRange()
assert.deepEqual(clear.submission.value.rows.map(row => row.sites.rx.name), ['', '', flight[0].name])
const paste = await preview(flight.slice(0, 1))
paste.pasteBlock(1, 'rx', '\t\t\nC\t30\t40')
const edited = paste.submission.value.rows
assert.deepEqual(edited.map(row => [row.index, row.sites.rx.name]), [[0, ''], [1, 'C']])
assert.equal(edited[1].sites.rx.lon, '30')
assert.equal(edited[1].sites.rx.altM, undefined)
const equipment = await preview([station])
equipment.changeCell(2, 'rx', 'Alias')
assert.equal(equipment.submission.value.rows.at(-1).sites.rx.diaM, 5)
equipment.changeCell(2, 'rxLat', '42')
assert.equal(equipment.submission.value.rows.at(-1).sites.rx.diaM, undefined)

// 站表跨组勾选按点击顺序提交，端到端仍取单个站址。
globalThis.window = { addEventListener() {}, removeEventListener() {} }
globalThis.localStorage = { getItem: () => null }
const events = []
const capture = (...args) => events.push(args)
const multi = await setupComponent('components/SitePicker.vue', { multiple: true }, capture)
const picker = await setupComponent('components/CityPicker.vue', {
  single: false, siteMode: true, tableCities: [], has: () => false, extra: [{ groups: mapGroups }]
}, (event, items) => event === 'add' ? multi.pick(items) : capture(event))
const key = key => picker.onListKey({ key, preventDefault() {}, stopPropagation() {} })
picker.pickGroup('x0:polygons')
key(' ')
picker.pickGroup('x0:sts')
key(' ')
assert.equal(events.length, 0)
key('Enter')
assert.deepEqual(events[0][1].map(s => s.name), ['P#1', 'A'])
assert.deepEqual(events[1], ['close'])
const single = await setupComponent('components/SitePicker.vue', { multiple: false }, capture)
single.pick([station])
assert.deepEqual(events.at(-1), ['pick', station])

// 雨衰的选址以当前算例为准。先从工具栏选航点，再从列头换到同坐标的地面站。
const cases = [{ ...defaultRow(), _id: 'a' }, { ...defaultRow(), _id: 'b', frequency: '19', rainRate: '0' }]
const api = { linkBudget: { geoFill: async () => ({ altitude: 0.03, rainRate: 50 }) } }
const fills = []
const grid = await setupComponent('linkbudget/StationGrid.vue', {
  singleSite: true, focusId: 'b', stations: cases, fields: rainFields(), freezeKeys: false,
  autoGeo(row, skip) { fills.push(fillStationGeo(api, row, 'longitude', 'latitude', 'rainRate', 'altitude', skip)) }
})
async function pick(...sites) {
  grid.importItems(sites)
  grid.closeImport()
  await Promise.all(fills.splice(0))
}
grid.openImportAt()
await pick(mapGroups[2].items[1])
assert.equal(cases.length, 2)
assert.equal(cases[0].stationName, '北京')
assert.deepEqual([cases[1].stationName, cases[1].longitude, cases[1].latitude, cases[1].altitude], ['Air#1', '0', '20', '1'])
assert.equal(buildRainCase(cases[1]).altitude, 1)
grid.openImport(true)
await pick({ name: '地面', lon: 0, lat: 20 })
assert.deepEqual([cases.length, cases[1].altitude, cases[1].rainRate, cases[1].frequency], [2, '0.03', '0', '19'])
grid.undo()
assert.deepEqual([cases[1].stationName, cases[1].altitude], ['Air#1', '1'])
cases.push({ ...defaultRow(), _id: 'c', stationName: '原站' })
grid.openImportAt()
await pick(...events[0][1], flight[1])
assert.deepEqual(cases.map(r => r.stationName), ['北京', 'P#1', 'A', 'Air#2', '原站'])
assert.deepEqual(cases.slice(1, 4).map(r => [r.altitude, r.rainRate]), [['0.03', '0'], ['0.03', '50'], ['1.5', '50']])
grid.undo()
assert.deepEqual(cases.map(r => r._id), ['a', 'b', 'c'])
grid.clearAll()
grid.openImport(true)
await pick(...mapGroups[3].items)
assert.deepEqual(cases.map(row => row.stationName), ['P#1', 'P#2', 'P#3'])
assert.equal(new Set(cases.map(r => r._id)).size, 3)

// 日凌复用雨衰的选址入口。航点高度随配置恢复，换回地面站时不沿用飞行高度。
const sunApp = readFileSync(new URL('../../../src/suntool/SunOutageApp.vue', import.meta.url), 'utf8')
const sunTag = sunApp.match(/<StationGrid\b[^>]*>/)?.[0] || ''
assert.match(sunTag, /\bsingle-site\b/)
assert.match(sunTag, /:focus-id="selectedId"/)
assert.match(sunTag, /:auto-geo="autoGeo"/)
let computedSpecs
window.api = { ...api, sunOutage: { computeBatch: async specs => {
  computedSpecs = specs
  return specs.map(() => ({ vernal: {}, autumnal: {} }))
} } }
const sun = await setupComponent('suntool/SunOutageApp.vue', {})
const { stations } = sun
stations.push(sun.mkRow({ frequency: '19', diameter: '3.5' }))
const sunGrid = await setupComponent('linkbudget/StationGrid.vue', {
  singleSite: true, focusId: 's2', stations, fields: sun.fields.value, freezeKeys: false, readonlyKeys: [], autoGeo: sun.autoGeo
})
const sunSpec = () => buildSpec(stations[1], { year: 2026, slotLon: 130.5 })
sunGrid.openImportAt()
sunGrid.importItems([mapGroups[2].items[2]])
sunGrid.closeImport()
assert.deepEqual(stations.map(r => r.stationName), ['北京', 'Air#2'])
assert.deepEqual([sunSpec().lon, sunSpec().lat, sunSpec().altitudeM], [1, 20, 1500])
stations[1] = { ...normState({ stations }).stations[1], _id: 's2' }
sunGrid.openImport(true)
sunGrid.importItems([mapGroups[3].items[1]])
sunGrid.closeImport()
await sun.flushGeo()
assert.deepEqual(stations.map(r => r.stationName), ['北京', 'P#2'])
assert.deepEqual([sunSpec().altitudeM, sunSpec().customFreq, sunSpec().diameter], [30, 19, 3.5])
const saved = sun.serializeState()
assert.deepEqual(saved.stations[1]._geoAuto, { altitude: '0.03' })
assert.ok(!('rainRate' in stations[1]) && !('null' in stations[1]))
sunGrid.undo()
assert.equal(sunSpec().altitudeM, 1500)
stations[1].altitude = '0.25'
assert.equal(normState({ stations }).stations[1]._siteAltitude, undefined)

// 重开后自动海拔随站址更新，整批回填后才能取计算快照，手填零值保持不变。
stations[1] = { ...saved.stations[1], _id: 's2' }
stations.push(sun.mkRow({ stationName: '原站', altitude: '0' }))
const replies = []
api.linkBudget.geoFill = (lat, lon) => new Promise(resolve => replies.push({ lat, lon, resolve }))
sunGrid.openImportAt()
sunGrid.importItems([station, flight[0], vertices[0]])
sunGrid.closeImport()
assert.deepEqual(stations.map(r => r.stationName), ['北京', 'A', 'Air#1', 'P#1', '原站'])
assert.deepEqual(replies.map(r => [r.lon, r.lat]), [[80, 20], [20, 30]])
const computing = sun.compute()
replies[1].resolve({ altitude: 0.42 })
await tick()
assert.equal(computedSpecs, undefined)
replies[0].resolve({ altitude: 1.23 })
assert.equal(await computing, true)
sun.N.clearNotice()
assert.deepEqual(computedSpecs.map(r => r.altitudeM), [0, 1230, 1000, 420, 0])
sunGrid.undo()
assert.deepEqual(stations.map(r => r.stationName), ['北京', 'P#2', '原站'])
sunGrid.writeCells(stations[1], [[sun.fields.value.findIndex(f => f.key === 'altitude'), '0']])
sunGrid.openImport(true)
sunGrid.importItems([station])
sunGrid.closeImport()
await sun.flushGeo()
assert.equal(stations[1].altitude, '0')
assert.equal(replies.length, 2)
const manual = sun.serializeState()
assert.equal(normState(manual).stations[1]._geoAuto, undefined)
const old = normState({ stations: [{ ...manual.stations[1], altitude: '0' }] })
assert.deepEqual(old.stations[0]._geoAuto, { altitude: '0' })
assert.deepEqual(normState(old), old)
sun.applyState(old)
api.linkBudget.geoFill = async () => ({ altitude: -0.04, rainRate: 11 })
await sun.autoGeo(stations[0])
assert.equal(stations[0].altitude, '-0.04')
await sun.applyToolContext({ sites: [station, flight[0]] })
sun.N.clearNotice()
assert.deepEqual(stations.map(row => row.altitude), ['-0.04', '-0.04', '1'])
// 真实预算双站表。换站后立即开算仍需等当前站址的查图，不得把 10 km 留给地面站。
for (const path of ['linkbudget/StationGrid.vue','ngso/StationGrid.vue']) {
  const row = { _id:'a' }
  const paired = await setupComponent(path, {
    stations: [row], fields: [{key:'altitude'},{key:'rxAltitude'}],
    autoGeo(r,skip,side) {
      const keys = side === 'rx' ? ['rxLongitude','rxLatitude','rxRainRate','rxAltitude'] : ['longitude','latitude','rainRate','altitude']
      fillStationGeo({linkBudget:{geoFill:async (lat,lon)=>core.geoAutoFill(lat,lon,'km')}},r,...keys,skip)
    }
  })
  for (const kind of ['tx','rx']) {
    const g = kind === 'tx' ? {kind,lon:'longitude',lat:'latitude',name:'earthStationLocation'} : {kind,lon:'rxLongitude',lat:'rxLatitude',name:'rxEarthStationLocation'}
    const alt = kind === 'tx' ? 'altitude' : 'rxAltitude'
    paired.writeSite(row,g,{name:'航点',lon:100,lat:10,altM:10000})
    assert.equal(row[alt],'10')
    paired.writeSite(row,g,{name:'北京',lon:116.4074,lat:39.9042})
    assert.equal(row[alt],'')
    await waitForStationGeo([row])
    assert.equal(Number(row[alt]).toFixed(6),'0.047911')
  }
  assert.equal(row.altitude,row.rxAltitude)
  assert.equal(row.rainRate,row.rxRainRate)
}
delete globalThis.window
delete globalThis.localStorage
console.log('PASS station import sources, legends, pairing and destination rows')
