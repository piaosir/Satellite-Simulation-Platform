// 同一批输入经内核、显示时区和三条报告出口，回读最终文件内容。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildSpec, defaultRow, normState } from '../../../src/suntool/sunParams.js'
import { sunInputs, computeSunRows, eventTimes, sunSection, sunExport } from '../../../src/suntool/sunResults.js'

const require = createRequire(import.meta.url)
const ExcelJS = require('exceljs')
const JSZip = require('jszip')
const { calculateSunOutageSeasons } = require('../utils/sunOutageCalculator.js')
const { buildSunOutageExcel, buildSunOutageWord, sunOutageIcsEvents } = require('../../../electron/services/report.js')
const { buildIcs } = require('../utils/icsBuilder.js')
const fluxSnapshot = require('../../../resources/space-weather/solar-flux.json')

const seasons = ['vernal', 'autumnal']
const sat = { name: 'GSO', slotLon: '110.5', source: 'slot' }
const G = { year: '2026', seasons, slotLon: sat.slotLon }
const station = { ...defaultRow(), _id: 'r1', stationName: 'Beijing', altitude: '0.046' }
const old = buildSpec(normState({ stations: [{ band: 'C' }] }).stations[0], G)
assert.deepEqual([old.customFreq, old.sysTemp, old.feederLossDb, old.altitudeM, old.noiseReference], [3.95, 65, 0, 0, 'receiver'])
assert.equal(old.degThreshold, 1)
for (const field of ['diameter', 'frequency', 'sysTemp', 'beamwidthDeg', 'mainBeamEfficiency']) {
  for (const val of [0, -1, Infinity, NaN, '8.0x', '1,2', '0x6', '1e999']) {
    assert.throws(() => buildSpec({ ...station, [field]: val }, G), RangeError)
  }
}
for (const bad of [{ longitude: 181 }, { latitude: -91 }, { feederLossDb: -1 }, { propagationLossDb: -1 }, { altitude: -2 }, { band: 'x' }, { noiseReference: 'plane' }]) {
  assert.throws(() => buildSpec({ ...station, ...bad }, G), RangeError)
}
for (const bad of [{ year: '2026y' }, { year: 2026.5 }, { year: 2210 }, { slotLon: -181 }, { criterion: { degDb: 0 } }, { criterion: { mode: 'service' } }]) {
  assert.throws(() => buildSpec(station, { ...G, ...bad }), RangeError)
}
const service = buildSpec({ ...station, marginDb: 3, noiseShare: .5, beamwidthDeg: .6, feederLossDb: 1 }, { ...G, criterion: { mode: 'service' } })
assert.equal(service.marginDb, 3)
assert.equal(service.altitudeM, 46)
assert.equal(service.noiseShare, .5)
assert.equal(service.beamwidthDeg, .6)
assert.equal(service.feederLossDb, 1)

// 第九站进入下一次 IPC。原始输入的后续修改不能污染算例，取消后不得交付已完成的块。
const draft = Array.from({ length: 9 }, (_, i) => ({ ...station, _id: 's' + i }))
const pick = { ...sat }
const snap = sunInputs(pick, '2026', seasons, {}, draft)
draft[8].frequency = 40
pick.slotLon = 20
const chunks = [], updates = []
const api = {
  async computeBatch(specs, options) {
    chunks.push(options)
    return specs.map(p => calculateSunOutageSeasons({ ...p, fluxSnapshot }))
  }
}
const results = await computeSunRows(api, snap.rows, new AbortController().signal, (i, n) => updates.push([i, n]))
assert.deepEqual(updates, [[8, 9], [9, 9]])
assert.ok(chunks[0].first && !chunks[0].last && !chunks[1].first && chunks[1].last)
assert.equal(chunks[0].batchId, chunks[1].batchId)
assert.deepEqual(results.s0, results.s8)
assert.equal(snap.sat.slotLon, 110.5)
assert.equal(snap.rows[8].spec.customFreq, 12.5)
const canceled = new AbortController()
let stopped = ''
await assert.rejects(computeSunRows({ ...api, cancel(id) { stopped = id } }, snap.rows, canceled.signal, () => canceled.abort()), { name: 'AbortError' })
assert.equal(chunks.length, 3)
assert.equal(chunks[2].batchId, stopped)
assert.notEqual(chunks[0].batchId, stopped)
await assert.rejects(computeSunRows({ async computeBatch() { return [] } }, snap.rows, new AbortController().signal, () => {}))
const inFlight = new AbortController()
let finish
const pending = computeSunRows({ computeBatch: () => new Promise(resolve => { finish = resolve }) }, snap.rows, inFlight.signal, () => assert.fail('stale progress'))
inFlight.abort()
finish(Object.values(results).slice(0, 8))
await assert.rejects(pending, { name: 'AbortError' })

const two = { ...snap, rows: snap.rows.slice(0, 1) }
const p = sunExport(two, results, 'utc', 'zh')
const st = p.stations[0]
assert.notEqual(st.vernal.model.f107, st.autumnal.model.f107)
assert.notEqual(st.vernal.model.solarTemp, st.autumnal.model.solarTemp)
const unfolded = str => str.replace(/\r\n /g, '')
const render = async (payload, name) => {
  const xlsx = await buildSunOutageExcel(payload)
  const docx = await buildSunOutageWord(payload)
  const events = sunOutageIcsEvents(payload)
  const ics = buildIcs({ name, events })
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(xlsx)
  const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml').async('string')
  if (process.env.SATSIM_SUN_EXPORT_DIR) {
    const dir = process.env.SATSIM_SUN_EXPORT_DIR
    await mkdir(dir, { recursive: true })
    for (const [ext, bytes] of Object.entries({ xlsx, docx, ics })) await writeFile(join(dir, name + '.' + ext), bytes)
  }
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75)
  assert.equal(new Set(events.map(e => e.uid)).size, events.length)
  return { sheets: workbook.worksheets, xml, events, ics: unfolded(ics) }
}
const docs = await render(p, 'seasons')
for (const [index, key] of seasons.entries()) {
  const q = st[key], sw = docs.sheets[index]
  assert.equal(sw.actualColumnCount, 9)
  assert.equal(sw.actualRowCount, 3 + q.eventCount)
  assert.ok(docs.xml.includes('F10.7 ' + q.model.f107))
  assert.ok(docs.xml.includes(q.model.solarTemp + ' K'))
  assert.ok(docs.xml.includes(q.thresholdAngle.toFixed(3) + ' °'))
  assert.equal(q.totalSec, results.s0[key].totalExactSec)
  for (const [j, ev] of q.rows.entries()) {
    const original = results.s0[key].dailyResults[j]
    const actual = docs.events.find(e => e.peakMs === original.peakMs)
    assert.equal(actual.startMs, original.startMs)
    assert.equal(actual.endMs, original.endMs)
    assert.equal(ev.durSec, original.durationExactSec)
    const modelData = [original.f107, original.solarTemp, original.thresholdDeg].join(' · ')
    assert.ok(docs.xml.includes(modelData))
    for (const text of [actual.description, sw.getCell(j + 4, 6).note]) {
      assert.ok(text.includes('F10.7 ' + original.f107))
      assert.ok(text.includes(original.solarTemp + ' K'))
      assert.ok(text.includes(original.thresholdDeg.toFixed(3) + ' °'))
      assert.ok(text.includes(original.peakTimeUTC))
    }
    assert.equal(sw.getCell(j + 4, 9).value, Math.round(ev.durSec / 60))
  }
}
const partial = sunExport(two, { s0: { vernal: { error: true, status: 'no-ephemeris' }, autumnal: results.s0.autumnal } }, 480, 'en')
const mixed = await render(partial, 'partial')
assert.equal(mixed.sheets[0].actualRowCount, 3)
assert.match(mixed.sheets[0].getCell('A1').note, /No ephemeris/)
assert.equal(mixed.sheets[1].actualRowCount, 3 + st.autumnal.eventCount)
assert.match(mixed.xml, /No ephemeris/)
assert.ok(mixed.xml.includes('F10.7 ' + st.autumnal.model.f107))
assert.equal(mixed.events.length, st.autumnal.eventCount)
assert.ok(!/[一-龥]/.test(mixed.xml + mixed.ics))

// 两条独立星历短弧和真实 OMM 分别驱动导出。短弧中间的 8 s 不可填补。
const center = Date.UTC(2026, 9, 9, 2, 58, 4)
const spans = [[center - 40000, center], [center + 8000, center + 50000]]
const lon = 130.5 * Math.PI / 180
const xyz = [42164.17 * Math.cos(lon), 42164.17 * Math.sin(lon), 0]
const external = { type: 'ephem', ref: { groupId: 'g1', key: 'test' } }
const fromFile = sunInputs({ name: 'GSO', source: 'ephemeris', orbit: external }, 2026, seasons, {}, [station])
assert.deepEqual(fromFile.rows[0].spec.orbit, external)
const resolved = { ...external, samples: { frame: 'Fixed', t: spans.flat(), p: spans.flat().flatMap(() => xyz), spans } }
const arcs = calculateSunOutageSeasons({ ...fromFile.rows[0].spec, orbit: resolved })
assert.equal(arcs.vernal.status, 'no-ephemeris')
assert.equal(arcs.autumnal.status, 'partial')
assert.equal(arcs.autumnal.totalExactSec, 82)
const segmented = await render(sunExport(fromFile, { r1: arcs }, 'utc', 'en'), 'ephemeris')
assert.equal(segmented.events.length, 2)
assert.match(segmented.xml, /Partial ephemeris coverage · 1\/184 d/)
assert.ok(segmented.xml.includes(arcs.autumnal.model.ephemSpan.start))
assert.ok(segmented.sheets[1].getCell('A1').note.includes('Partial days 1 d'))
assert.ok(segmented.sheets[1].getCell('F4').note.includes('Ephemeris file'))
assert.ok(segmented.ics.includes('Ephemeris file'))
const orbit = { type: 'omm', noradId: 44067, epoch: '2026-09-16T07:28:42.354912', meanMotion: 1.00269682,
  ecc: 0.00142053, incl: 0.0493, raan: 315.955, argp: 106.5058, ma: 175.4334, mdot: -0.0000034 }
const tracked = sunInputs({ name: '44067', noradId: '44067', source: 'ephemeris', orbit, epoch: orbit.epoch }, 2026, ['autumnal'], {}, [station])
const moving = calculateSunOutageSeasons(tracked.rows[0].spec)
const propagated = await render(sunExport(tracked, { r1: moving }, 'utc', 'en'), 'sgp4')
assert.ok(propagated.events.length)
for (const [i, d] of moving.autumnal.dailyResults.entries()) {
  const age = 'SGP4 · Δt ' + d.epochAgeDays.toFixed(2) + ' d'
  assert.ok(propagated.xml.includes(age) && propagated.events[i].description.includes(age))
  assert.ok(propagated.sheets[0].getCell(i + 4, 6).note.includes(age))
}

const business = sunInputs(sat, 2026, ['vernal'], { mode: 'service' }, [{ ...station, marginDb: 3, noiseShare: .5, feederLossDb: 1 }])
const budget = calculateSunOutageSeasons(business.rows[0].spec)
const interruption = await render(sunExport(business, { r1: budget }, 'utc', 'en'), 'margin')
assert.ok(interruption.events.length)
assert.ok(interruption.sheets[0].getCell('B4').note.includes('Feeder loss 1 dB'))
assert.ok(interruption.xml.includes('ΔC/(N+I) ≥ 3 dB') && interruption.xml.includes('Feeder loss 1 dB'))
for (const [i, ev] of budget.vernal.dailyResults.entries()) {
  assert.ok(interruption.events[i].description.includes('ΔC/(N+I) ' + ev.peakServiceDeg + ' dB'))
  assert.ok(interruption.sheets[0].getCell(i + 4, 6).note.includes('ΔC/(N+I) ' + ev.peakServiceDeg + ' dB'))
  assert.ok(ev.peakCNdeg > ev.peakServiceDeg && ev.peakServiceDeg >= 3)
}

// 日期变更线实算。与东八区显示、日历 RFC 5545 UTC 端点、Excel 跨日序列、Word 逐项核对。
const input = sunInputs({ ...sat, slotLon: 178 }, 2026, ['autumnal'], {}, [{ ...station, altitude: 0, longitude: 178, latitude: 0 }])
const raw = calculateSunOutageSeasons({ ...input.rows[0].spec, f107: 120 })
const midnight = sunExport(input, { r1: raw }, 'utc', 'zh')
const windows = midnight.stations[0].autumnal
assert.equal(windows.eventCount, 5)
assert.equal(windows.days, 6)
const utc = await render(midnight, 'midnight')
const bjt = sunSection(raw.autumnal, 480)
const stamp = ms => new Date(Math.round(ms / 1000) * 1000).toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z'
for (const [i, e] of raw.autumnal.dailyResults.entries()) {
  const day = windows.rows[i]
  assert.equal(day.date, e.date)
  assert.equal(day.endDate, e.endDate)
  assert.equal(bjt.rows[i].peakDate, e.peakDateBJT)
  assert.equal(bjt.rows[i].peakDisp, e.peakTimeBJT)
  assert.equal(bjt.rows[i].endDisp, e.endTimeBJT)
  assert.ok(utc.ics.includes('DTSTART:' + stamp(e.startMs)))
  assert.ok(utc.ics.includes('DTEND:' + stamp(e.endMs)))
  assert.ok(utc.ics.includes('X-SATSIM-PEAK-MS:' + e.peakMs))
  assert.ok(utc.xml.includes(day.endDisp))
  const cell = utc.sheets[0].getCell(i + 4, 8)
  const offset = (cell.value.getTime() - Date.UTC(1899, 11, 30)) / 1000
  assert.equal(offset, day.endSec + (e.endDate === e.date ? 0 : 86400))
}

// 构造跨年、小于 1 s、同日多窗、夏令时切换和旧字段回退。
function edge(start, duration, peak = duration / 2) {
  const startMs = Date.parse(start)
  return { startMs, peakMs: startMs + peak * 1000, endMs: startMs + duration * 1000,
    durationExactSec: duration, peakCNdeg: 2, peakSeparation: 0.1, durationStr: duration + 's' }
}
const dst = { dailyResults: [edge('2026-03-08T06:59:00Z', 120), edge('2026-11-01T05:59:00Z', 120)] }
const local = sunSection(dst, 'America/New_York').rows
assert.equal(local[0].startDisp, '01:59:00 UTC−5')
assert.equal(local[0].endDisp, '03:01:00 UTC−4')
assert.equal(local[1].startDisp, '01:59:00 UTC−4')
assert.equal(local[1].endDisp, '01:01:00 UTC−5')
assert.equal(local[1].durSec, 120)
const transitions = await render({ ...p, seasons: ['vernal'], stations: [{ ...st, vernal: sunSection({ ...dst, model: st.vernal.model, dayCount: 2 }, 'America/New_York') }] }, 'dst')
for (const [i, row] of local.entries()) {
  for (const value of [row.startDisp, row.peakDisp, row.endDisp]) {
    assert.ok(transitions.xml.includes(value))
    assert.ok(transitions.ics.includes(value))
    assert.ok(transitions.sheets[0].getCell(i + 4, 6).note.includes(value))
  }
  assert.equal(transitions.sheets[0].getCell(i + 4, 9).value, 2)
}
const oldWindow = eventTimes({ date: '2026-12-31', startTimeUTC: '23:59:58', peakTimeUTC: '00:00:01', endTimeUTC: '00:00:04' })
assert.deepEqual(oldWindow, { startMs: Date.UTC(2026, 11, 31, 23, 59, 58), peakMs: Date.UTC(2027, 0, 1, 0, 0, 1), endMs: Date.UTC(2027, 0, 1, 0, 0, 4) })
const testRows = [edge('2026-12-31T19:00:00Z', .1), edge('2026-12-31T23:59:58Z', 6)]
const fixture = sunSection({ dailyResults: testRows, dayCount: 2, model: st.autumnal.model }, 'utc')
const repeated = await render({ ...midnight, stations: [{ ...st, name: 'A🛰️'.repeat(30), autumnal: fixture }] }, 'multi')
assert.equal(repeated.events.length, 2)
assert.ok(repeated.xml.includes('2027-01-01 00:00:01'))
assert.ok(repeated.xml.includes('19:00:00.100'))
assert.ok(repeated.ics.includes('DTEND:20270101T000004Z'))
assert.ok(repeated.ics.includes('DTEND:20261231T190001Z'))
assert.ok(repeated.ics.includes('A🛰️'.repeat(30)))
assert.ok(repeated.ics.includes('X-SATSIM-END-MS:' + testRows[0].endMs))
console.log('sunOutageExports: snapshots, cancel, model parameters, DST, Excel, Word and ICS OK')
