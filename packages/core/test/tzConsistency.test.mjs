// 同一时刻穿过地图、时间轴、手填 / 粘贴和工作簿，检查真实数值及图层失效范围。
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { ref, nextTick, toRef } from 'vue'
import { tzParts, tzOffMin, parseOffset, TZ_OFFSETS, dayStart } from '../../../src/shared/tz.js'
import { parseTzText, fmtTzTimeOff } from '../../../src/shared/tzText.js'
import { computeRuler } from '../../../src/shared/tlRuler.js'
import { sheetModel, sheetToRecords } from '../../../src/shared/gridXlsx.js'
import { useMarkerTable, trajsFromSheets, TRAJ_SHEET_COLS, TRAJ_SHEET_OPT_COLS } from '../../../src/viz/markers/useMarkerTable.js'
import { registerTzDetail, stationZones } from '../../../src/viz/geo/tzLayer.js'
import { registerDetail } from '../../../src/viz/geo/povResolver.js'
import { useTzLayer } from '../../../src/viz/env/useTzLayer.js'
import { view, toggleImagery, toggleTimeZones } from '../../../src/stores/view.js'

const require = createRequire(import.meta.url)
const { readGridWorkbook, buildGridWorkbook } = require('../../../electron/services/gridXlsx.js')
const ExcelJS = require('exceljs')
const parseTime = (s, ref) => parseTzText(s, 480, ref)
const t = Date.UTC(2026, 6, 1, 12, 30)
const texts = [new Date(t).toISOString(), new Date(t+123).toISOString()]
const trajectories = ref([{ id: 'a', kind: 'sea', pts: [] }])
let id = 0
const table = useMarkerTable({ trajectories, stations: ref([]), points: ref([]), newId: () => String(++id), parseTime, sync() {} })
assert.equal(table.wpPasteAppend('a', '经度\t纬度\t时间\n120\t30\t'+texts[0]+'\n121\t31\t'+texts[1]), 2)
const route = trajectories.value[0]
assert.equal(route.t0Ms, t)
assert.equal(route.pts[1].tMs, t+123)
table.wpUpdate('a', route.pts[1].id, { tMs: '2026-07-01 15:00:00.321 +02:30' })
assert.equal(route.pts[1].tMs, t+321)

const dir = mkdtempSync(join(tmpdir(), 'tz-cells-'))
try {
  const file = join(dir,'times.xlsx')
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('航迹')
  ws.addRow(['经度','纬度','时间'])
  ws.addRow([120,30,new Date(t)])
  ws.addRow([121,31,texts[0]])
  ws.addRow([122,32,texts[1]])
  await wb.xlsx.writeFile(file)
  const { sheets } = await readGridWorkbook(file)
  const cols = [...TRAJ_SHEET_COLS, TRAJ_SHEET_OPT_COLS[1]]
  const { records } = sheetToRecords(sheets[0], cols)
  const expected = [t-8*3600000,t,t+123]
  assert.deepEqual(records.map(r => parseTime(r.tMs)), expected)
  const [tr] = trajsFromSheets(sheets, { parseTime })
  assert.deepEqual([tr.t0Ms,tr.pts[1].tMs,tr.pts[2].tMs], expected)
  const model = ['航迹','对地性能','气象'].map(name => sheetModel({ name, cols, rows: records.map((r,i) => ({ ...r, tMs: fmtTzTimeOff(expected[i], 'America/New_York') })) }))
  writeFileSync(file, await buildGridWorkbook({ sheets: model }))
  const back = await readGridWorkbook(file)
  assert.equal(back.sheets.length, 3)
  for (const sheet of back.sheets) assert.deepEqual(sheetToRecords(sheet,cols).records.map(r => parseTime(r.tMs)), expected)
} finally { rmSync(dir, { recursive:true, force:true }) }

for (const text of ['+530','+5:30','+05:30','UTC+0530']) assert.equal(parseOffset(text),330)
for (const text of ['+14:01','−12:01','+5:60','+','+9999']) assert.equal(parseOffset(text),null)
assert.equal(dayStart('utc', 1969, 12, 32), 0)
const ny = 'America/New_York'
const ruler = computeRuler({ W:1200, wMin:240, wStart:0, anchorMs:Date.UTC(2026,10,1,4), hp:1,
  lw:s => s.length*5, snapX:Math.round, parts:m => tzParts(m, ny), tzOffMin:m => tzOffMin(ny,m), tagSides:[] })
for (const label of ['01:00 −4','01:00 −5']) assert.ok(ruler.labels.some(l => l.label === label),label)

const data = path => JSON.parse(readFileSync(new URL('../../../src/viz/'+path, import.meta.url)))
registerDetail('50m', data('globe3d/data/basemap-50m.json'))
registerTzDetail('50m', data('geo/tz/tz-50m.json'))
const stations = await stationZones([{ lat:42.65,lon:-73.76 },{ lat:0,lon:-145 },{ lat:NaN,lon:10 }])
assert.deepEqual(stations.map(s => s.zone),[ny,'',''])
const jan = Date.UTC(2026,0,15,12), jul = Date.UTC(2026,6,15,12)
const layer = useTzLayer({ on:toRef(view,'timeZones'), nowMs:() => jan })
toggleTimeZones()
await new Promise(resolve => setImmediate(resolve))
assert.ok(layer.counts.value[825])
layer.tick(jul)
assert.ok(layer.counts.value[-150])
for (const off of Object.keys(layer.counts.value)) assert.ok(TZ_OFFSETS.includes(+off),off)
const a = layer.currentSpec()
layer.togglePick(825)
layer.togglePick(480)
await nextTick()
const b = layer.currentSpec()
assert.equal(b.fills,a.fills)
assert.notEqual(b.lineVer,a.lineVer)
assert.equal(layer.counts.value[825] || 0,0)
layer.bold.value = false
layer.localTime.value = true
await nextTick()
const c = layer.currentSpec()
assert.equal(b.lines,c.lines)
assert.equal(a.geomVer,c.geomVer)
assert.notEqual(b.textVer,c.textVer)
layer.alpha.value = 0.4
await nextTick()
assert.equal(layer.currentSpec().labels,c.labels)
layer.tick(jul+60000)
layer.tick(jul)
assert.equal(layer.currentSpec().labels.find(l => l.off===480).t2,'20:00')
layer.labels.value = false
await nextTick()
assert.deepEqual(layer.picks.value,[480,825])
assert.deepEqual([view.imagery,layer.on.value],[false,true])
toggleImagery()
assert.deepEqual([view.imagery,layer.on.value],[true,false])
await nextTick()
assert.equal(layer.currentSpec(),null)
toggleTimeZones()
assert.deepEqual([view.imagery,layer.on.value],[false,true])
toggleTimeZones()
assert.deepEqual([view.imagery,layer.on.value],[false,false])
toggleImagery()
toggleImagery()
assert.deepEqual([view.imagery,layer.on.value],[false,false])
layer.dispose()
console.log('tzConsistency 通过')
