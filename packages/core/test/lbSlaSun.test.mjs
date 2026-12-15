import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { num, berExpOf, slaSunSpecs, sunOutageSummary, deriveSla, slaReportBlock } from '../../../src/shared/lbSla.js'
import { buildSlaReportModel } from '../../../src/shared/lbSlaReport.js'
const require = createRequire(import.meta.url)
const { computeLinkMode } = require('../utils/modeSolver.js')
const { calculateSunOutageSeasons } = require('../utils/sunOutageCalculator.js')
const { buildSlaWorkbook } = require('../../../electron/services/reportSla.js')
const { buildSlaDocx } = require('../../../electron/services/reportSlaDocx.js')
const { Workbook } = require('exceljs')
const JSZip = require('jszip')
const close = (a, b, tol = 1e-10) => assert.ok(Math.abs(a - b) < tol, a + ' vs ' + b)
const lp = { rxLatitude: 31.2304, rxLongitude: 121.4737, uplinkAvailability: '99.90', rxDownlinkAvailability: '99.90' }
const params = { satParams: {}, linkParams: lp, opt: { mode: 'margin' } }
for (const rxFeederLoss of [0, 0.5, 1, 2]) {
  const geo = computeLinkMode({}, { ...lp, rxFeederLoss }, params.opt)
  assert.ok(geo.success)
  const { sunOutage, sunService } = slaSunSpecs(geo.data, params, 2026)
  const d = geo.data.exact
  assert.equal(sunOutage.feederLossDb, rxFeederLoss)
  assert.equal(sunService.feederLossDb, rxFeederLoss)
  assert.equal(sunOutage.propagationLossDb, d.downlinkClearGasResult)
  assert.equal(sunService.sysTemp, d.systemNoiseTempKResult)
  assert.equal(sunOutage.altitudeM, d.downlinkStationAltitudeResult * 1000)
  // 独立线性功率域重建晴空 (N+I)/C，检查端到端实际噪声与门限。
  const inv = db => 10 ** (-db / 10)
  const up = inv(d.uplinkThermalCN) * inv(d.uplinkAppliedAttenuationResult) / inv(d.uplinkClearGasResult)
  const down = inv(d.downlinkThermalCN) * inv(d.downlinkAppliedAttenuationResult) /
    inv(d.downlinkClearGasResult) * inv(d.appliedGtLossResult)
  const other = up + inv(d.uplinkInterferenceCN) + inv(d.downlinkInterferenceCN)
  close(sunService.noiseShare, down / (down + other))
  close(sunService.marginDb, 10 * Math.log10(inv(d.thresholdCN) / (down + other)))
  const raw = calculateSunOutageSeasons(sunService)
  for (const season of Object.values(raw)) {
    assert.ok(!season.error)
    for (const event of season.dailyResults) {
      const endToEnd = -10 * Math.log10(other + down / inv(event.peakCNdegExact))
      assert.ok(endToEnd <= d.thresholdCN)
      close(event.peakServiceDeg, sunService.marginDb + d.thresholdCN - endToEnd, 0.0051)
    }
  }
  const missing = slaSunSpecs({ ...geo.data, exact: { ...d, thresholdCN: 100 } }, params)
  assert.ok(missing.sunOutage && !missing.sunService)
}
const geo = computeLinkMode({}, lp, params.opt)
const station = { year: 2026, lat: 0, lon: 178, satLon: 178, customFreq: 12.5, sysTemp: 150, diameter: 2.4 }
const result = calculateSunOutageSeasons(station)
const sum = sunOutageSummary(result)
const a = sum.autumnal
assert.equal(a.days, 6)
assert.equal(a.eventCount, 5)
close(a.minutes, result.autumnal.totalExactSec / 60)
const event = a.rows.find(r => r.date !== r.endDate)
assert.ok(event && event.dateBJT === event.endDateBJT)
const z = ms => new Date(Math.round(ms / 1000) * 1000).toISOString().slice(0, 19).replace('T', ' ')
assert.equal(event.date + ' ' + event.startUTC, z(event.startMs))
assert.equal(event.peakDate + ' ' + event.peakUTC, z(event.peakMs))
assert.equal(event.endDate + ' ' + event.endUTC, z(event.endMs))
assert.equal(event.dateBJT + ' ' + event.startBJT, z(event.startMs + 28800000))
const partial = sunOutageSummary({ vernal: { error: true }, autumnal: result.autumnal })
assert.equal(partial.vernal, null)
assert.deepEqual(partial.autumnal, a)
const gaps = sunOutageSummary({ vernal: { error: true }, autumnal: {
  ...result.autumnal, status: 'partial', coverageDays: 81, partialDays: 1, scanDays: 184 } })
const lower = deriveSla({ data: geo.data, params, ok: true, orbitType: 'GEO', sunOutage: gaps })
assert.equal(lower.items.sunOutage.suggest, a.minutes)
assert.match(lower.items.sunOutage.sub, /1\/2.*80\/184.*≥/)
assert.equal(sunOutageSummary({ vernal: { dailyResults: [], dayCount: 0 } }).vernal.minutes, 0)
for (const bad of [null, '', ' ', '1.2.3', '3 dB', '0x10', Infinity, NaN]) {
  assert.equal(num(bad), null)
  assert.equal(berExpOf(bad), null)
  assert.equal(sunOutageSummary({ vernal: { dailyResults: [{ durationExactSec: bad, durationSec: 60 }] } }), null)
}
assert.equal(num('－３．５'), -3.5)
assert.equal(sunOutageSummary({ vernal: { dailyResults: [{ durationSec: 0 }] } }).vernal.minutes, 0)
const absent = key => ({ ...geo.data, exact: { ...geo.data.exact, [key]: null } })
assert.equal(slaSunSpecs(absent('uplinkAppliedAttenuationResult'), params).sunService, undefined)
assert.equal(slaSunSpecs(absent('downlinkClearGasResult'), params), null)
const times = [Date.parse('2026-12-31T23:58:59Z'), Date.parse('2027-01-01T00:00:02Z'), Date.parse('2027-01-01T00:03:27Z')]
const yearEnd = sunOutageSummary({ autumnal: { dailyResults: [
  { startMs: times[0], peakMs: times[1], endMs: times[2], durationSec: 268 }
] } }).autumnal.rows[0]
assert.equal(yearEnd.date, '2026-12-31')
assert.equal(yearEnd.dateBJT, '2027-01-01')
assert.equal(yearEnd.endDate, '2027-01-01')
const service = sunOutageSummary(calculateSunOutageSeasons({ ...station, criterion: 'service', marginDb: 3, noiseShare: 0.57 }))
const derived = deriveSla({ data: geo.data, params, ok: true, orbitType: 'GEO', sunOutage: sum, sunService: service })
close(derived.items.sunService.suggest, service.vernal.minutes + service.autumnal.minutes)
close(derived.items.sunOutage.suggest, sum.vernal.minutes + sum.autumnal.minutes)
assert.ok(derived.items.sunService.suggest < derived.items.sunOutage.suggest)
for (const lang of ['zh', 'en']) {
  const link = { no: 1, txName: 'A', rxName: 'B', sunService: service, sunOutage: sum, ok: true, data: geo.data,
    sla: slaReportBlock(derived, {}, {}, lang) }
  const model = buildSlaReportModel({ lang, links: [link] })
  const wb = new Workbook()
  await wb.xlsx.load(await buildSlaWorkbook(model))
  const ws = wb.getWorksheet('SLA_result')
  const row = ws.getSheetValues().find(r => r?.[1] === z(event.startMs))
  assert.ok(row)
  close(row[2], event.durationExactSec)
  assert.ok(row[3].endsWith(event.peakUTC))
  assert.equal(row[4], z(event.endMs))
  assert.equal(row[5], z(event.startMs + 28800000))
  const zip = await JSZip.loadAsync(await buildSlaDocx(model))
  const xml = await zip.file('word/document.xml').async('string')
  for (const text of [row[1], row[3], row[4], row[5], event.durationExactSec.toFixed(3),
    lang === 'en' ? 'Sun service outage' : '日凌业务中断']) assert.ok(xml.includes(text), text)
}
console.log('PASS SLA 真实链路晴空余量、热噪声占比、跨日合计、中英文 Excel 与 Word')
