import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildReportModel } from '../../../src/shared/lbReport.js'
import { buildSlaReportModel } from '../../../src/shared/lbSlaReport.js'
import { buildCapModel } from '../../../src/shared/lbCapacity.js'
import { buildCapReportModel } from '../../../src/shared/lbCapReport.js'

const require = createRequire(import.meta.url)
const ExcelJS = require('exceljs')
const report = require('../../../electron/services/report.js')
const { buildSlaWorkbook } = require('../../../electron/services/reportSla.js')
const { buildCapWorkbook } = require('../../../electron/services/reportCap.js')
const { numericReading, matrixBlocks } = require('../../../electron/services/reportEngineering.js')
const text = (v) => v && v.richText ? v.richText.map((r) => r.text).join('') : String(v == null ? '' : v)
const rowOf = (ws, label) => {
  let hit
  ws.eachRow((row) => { if (!hit && text(row.getCell(1).value) === label) hit = row })
  assert.ok(hit, label)
  return hit
}
const open = async (buffer) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buffer); return wb }
const verifyPrint = (wb) => wb.worksheets.forEach((ws) => {
  assert.equal(ws.pageSetup.orientation, 'landscape')
  assert.equal(ws.pageSetup.fitToHeight, 0)
  assert.ok(ws.pageSetup.printArea && ws.headerFooter.oddFooter.includes('&P / &N'))
})

// Numeric display precision, fractions and absent readings survive serialization.
{
  const cell = {}
  numericReading(cell, '99.800'); assert.equal(cell.value, 99.8); assert.equal(cell.numFmt, '0.000')
  numericReading(cell, '1.20e-7'); assert.equal(cell.value, 1.2e-7); assert.equal(cell.numFmt, '0.00E+00')
  numericReading(cell, '3/4'); assert.equal(cell.value, '3/4')
  numericReading(cell, '0012'); assert.equal(cell.value, '0012')
  numericReading(cell, ''); assert.equal(cell.value, '—')
  numericReading(cell, '0.00', 0); assert.equal(cell.value, 0)
}

// Native Excel QA exposed detached section captions and a two-row capacity
// tail. Compact three-line tables move with their section/caption as one block;
// long tables retain their opening readings and their final three rows.
{
  const { engineeringPrintGroups, finishEngineeringWorkbook } = require('../../../electron/services/reportEngineering.js')
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Conventions')
  ws.columns = [{ width: 30 }, { width: 30 }]
  const merged = (row, text, heading = false) => {
    ws.mergeCells(row, 1, row, 2); ws.getCell(row, 1).value = text
    ws.getCell(row, 1).font = { size: heading ? 12 : 10, underline: heading }
  }
  merged(1, 'Report'); merged(2, 'Table 1  Conventions')
  const table = (start, end) => {
    for (let row = start; row <= end; row++) ws.getCell(row, 1).value = 'Reading ' + row
    ws.getCell(start, 1).border = { top: { style: 'medium' }, bottom: { style: 'thin' } }
    ws.getCell(end, 1).border = { bottom: { style: 'medium' } }
  }
  table(3, 7)
  merged(9, '2 Resource summary', true); merged(10, 'Table 2  Resources'); merged(11, 'Capacity summary (2 links)')
  table(12, 20)
  merged(22, '3 Long results', true); merged(23, 'Table 3  Results'); table(24, 42)
  const groups = engineeringPrintGroups(ws, 1)
  assert.ok(groups.some(([a, b]) => a === 9 && b === 20), 'A short table keeps the section, caption, note and final readings')
  assert.ok(groups.some(([a, b]) => a === 22 && b === 26), 'A long table keeps its first two readings with its heading')
  assert.ok(groups.some(([a, b]) => a === 40 && b === 42), 'Long-table tails contain at least three rows')
}
// Print pagination keeps section starts and short final tails together. Manual
// breaks survive XLSX serialization, with width fitting expressed as print scale.
{
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Grouped')
  ws.columns = [{ width: 44 }, { width: 13 }, { width: 16 }]
  for (let row = 1; row <= 42; row++) {
    ws.getCell(row, 1).value = 'Row ' + row
    ws.getRow(row).height = row <= 7 ? 20 : 22
  }
  ws.pageSetup = { paperSize: 9, orientation: 'landscape', fitToPage: true, printTitlesRow: '1:7',
    margins: { left: 0.3, right: 0.3, top: 0.45, bottom: 0.45, header: 0.15, footer: 0.2 } }
  ws._engineeringKeep = [[24, 26], [40, 42]]
  require('../../../electron/services/reportEngineering.js').paginateEngineeringSheet(ws)
  assert.deepEqual(ws.rowBreaks.map((b) => b.id), [23, 39])
  const buffer = await wb.xlsx.writeBuffer()
  const book = await open(buffer), sheet = book.getWorksheet('Grouped')
  assert.equal(sheet.pageSetup.fitToPage, false)
  assert.equal(sheet.pageSetup.scale, 100)
  // ExcelJS writes row breaks but its reader does not restore them; inspect the
  // saved OOXML that Excel itself uses for printing.
  const zip = await require('jszip').loadAsync(buffer)
  const xml = await zip.file('xl/worksheets/sheet1.xml').async('string')
  assert.ok(/<rowBreaks count="2"/.test(xml) && /<brk id="23"[^>]*man="1"/.test(xml) && /<brk id="39"[^>]*man="1"/.test(xml))
}

for (const lang of ['zh', 'en']) {
  const en = lang === 'en', label = en ? 'Margin' : '余量', input = en ? 'Frequency' : '频率'
  const links = Array.from({ length: 9 }, (_, index) => ({
    no: 11 + index, rowId: 'r' + index, txName: 'TX-' + index, rxName: 'RX-' + index,
    ok: true, data: { linkmargin: '2.40' }, error: '',
    inputs: [{ key: 'carrier', title: en ? 'Carrier' : '载波', rows: [{ label: input, value: '14.2500', unit: 'GHz' }, { label: 'MODCOD', value: 'QPSK 3/4', unit: '' }] }],
    segments: [{ no: '1', title: en ? 'Operating Conditions' : '工况', cols: 2, heads: en ? ['Clear sky', 'Rain'] : ['晴空', '降雨'],
      rows: [{ label, unit: 'dB', up: '2.40', down: '0.00', num: 2.4, numDown: 0, kind: 'margin' }] }], figures: []
  }))
  for (const orbitType of ['GEO', 'NGSO', 'REGEN', 'E2E']) {
    const model = buildReportModel({ lang, orbitType, regenMode: 'laser', links: structuredClone(links), doc: { title: en ? 'Engineering test' : '工程校验' } })
    report.enrichReportModel(model)
    const wb = await open(await report.buildReportWorkbook(model))
    const matrices = wb.worksheets.filter((ws) => ws.name.startsWith('Link_result'))
    assert.equal(matrices.length, 2, 'Large matrices paginate into readable link batches')
    const ws = matrices[0]
    for (const [i, sheet] of matrices.entries()) {
      assert.equal(sheet.views[0].xSplit || 0, 0)
      assert.equal(sheet.views[0].ySplit, 7)
      assert.equal(sheet.views[0].topLeftCell, 'A8')
      assert.equal(sheet.pageSetup.printTitlesRow, '1:7')
      assert.deepEqual([5, 6, 7].map(r => sheet.getCell(r, 1).value),
        en ? ['Link No.', 'Transmitter', 'Receiver'] : ['链路编号', '发射端', '接收端'])
      const batch = links.slice(i * 8, i * 8 + 8)
      assert.deepEqual(sheet.getRow(5).values.slice(3), batch.map(l => '#' + l.no))
      assert.deepEqual(sheet.getRow(6).values.slice(3), batch.map(l => l.txName))
      assert.deepEqual(sheet.getRow(7).values.slice(3), batch.map(l => l.rxName))
      assert.equal(sheet.getCell('B8').value, en ? 'Dimension' : '量纲')
      assert.equal(sheet.getCell('B8').alignment.horizontal, 'center')
    }
    const fr = rowOf(ws, input); assert.equal(fr.getCell(2).value, '(GHz)'); assert.equal(fr.getCell(3).value, 14.25); assert.equal(fr.getCell(3).numFmt, '0.0000')
    const mr = rowOf(ws, label + (en ? ' · Rain' : ' · 降雨')); assert.equal(mr.getCell(2).value, '(dB)'); assert.equal(mr.getCell(3).value, 0); assert.equal(mr.getCell(3).numFmt, '0.00')
    assert.equal(text(rowOf(ws, 'MODCOD').getCell(3).value), 'QPSK 3/4')
    assert.equal(wb.worksheets.length, 3, 'The requested overview precedes the preserved engineering matrices')
    assert.equal(wb.worksheets[0].name, en ? 'Overview' : '总览')
    assert.equal(wb.worksheets[0].getCell('B7').value, en ? 'Dimension' : '量纲')
    assert.deepEqual(ws.columns.map(c => c.width), [27, 13, ...Array(8).fill(8.75)])
    assert.deepEqual(matrices[1].columns.map(c => c.width), [27, 13, 8.75])
    assert.equal(ws.getCell('A3').font.name, '仿宋_GB2312'); assert.equal(ws.getCell('A3').font.size, 22)
    assert.equal(fr.getCell(3).font.name, '宋体'); assert.equal(fr.getCell(3).font.size, 10)
    assert.equal(mr.height, 12.95); assert.equal(mr.getCell(3).border.left.style, 'thin')
    assert.equal(mr.getCell(3).border.left.color.argb, 'FF000000')
    assert.equal(Object.keys(ws._merges).length, 0, 'The full Link_result retains the unmerged source layout')
    verifyPrint(wb)
    if (en) ws.eachRow((row) => row.eachCell((cell) => assert.ok(!/[一-鿿]/.test(text(cell.value)), text(cell.value))))
  }
  // A commitment brief shows the resolved value once, with no derivation.
  const sla = buildSlaReportModel({ lang, links: [{ no: 7, txName: 'TX', rxName: 'RX', ok: true,
    sla: { rows: [{ key: 'sysAvail', group: 'availability', groupLabel: en ? 'Availability' : '可用度', label: en ? 'System Availability' : '系统可用度',
      unit: '%', basis: '99.800', suggest: '99.700', adopt: '99.600', value: '99.600' }] } }] })
  const slaBook = await open(await buildSlaWorkbook(sla)), slaMatrix = slaBook.getWorksheet('SLA_result')
  assert.ok(slaMatrix)
  assert.equal(rowOf(slaMatrix, (en ? 'System Availability' : '系统可用度')).getCell(3).value, 99.6)
  assert.equal(rowOf(slaMatrix, (en ? 'System Availability' : '系统可用度')).getCell(3).numFmt, '0.000')
  assert.equal(slaBook.worksheets.length, 1)
  slaMatrix.eachRow((row) => row.eachCell((cell) => { assert.notEqual(cell.value, 99.8); assert.notEqual(cell.value, 99.7); assert.ok(!/Calculation basis|Suggested|计算依据|建议值/.test(text(cell.value))) }))
  const zeroSla = structuredClone(sla)
  zeroSla.links[0].sla.rows[0].value = '0.000'
  zeroSla.links[0].sla.rows[0].adopt = '0.000'
  const zeroSheet = (await open(await buildSlaWorkbook(zeroSla))).worksheets[0]
  const zero = rowOf(zeroSheet, en ? 'System Availability' : '系统可用度').getCell(3)
  assert.equal(zero.value, 0); assert.equal(zero.numFmt, '0.000', 'A zero commitment is neither blank nor replaced by a suggestion')
  const wide = structuredClone(sla)
  wide.doc.title = 'Satellite communications service level commitments for a customer project with a long descriptive title'
  wide.links[0].txName = 'Transmit station with a long full name'
  wide.links[0].sla.rows.push({ key: 'frequency', label: 'Frequency', unit: 'MHz', value: '14250.0000' })
  const wideSheet = (await open(await buildSlaWorkbook(wide))).worksheets[0]
  const frequency = rowOf(wideSheet, 'Frequency').getCell(3)
  assert.equal(frequency.value, 14250); assert.equal(frequency.numFmt, '0.0000')
  assert.equal(frequency.alignment.shrinkToFit, true, 'Long precision values fit the fixed reference column without ####')
  assert.ok(wideSheet.getRow(3).height > 37.5 && wideSheet.getCell('A3').isMerged, 'Only long titles receive enough full-width space')
  verifyPrint(slaBook)
  // Capacity output still preserves its authoritative arithmetic and precision.
  const cap = buildCapModel([{ no: 1, rowId: 'a', name: 'A-B', carrier: 'QPSK', ok: true, gkey: 's1', gname: 'SAT', tpBwMHz: 36, capKbps: 2000, bwKHz: 1350, pbwKHz: 1800 }], null, {})
  const capModel = buildCapReportModel({ lang, sections: [{ key: '', title: '', model: cap, noOf: () => 1 }] })
  const capBook = await open(await buildCapWorkbook(capModel)); verifyPrint(capBook)
  assert.equal(capBook.worksheets.length, 1)
  let rate
  capBook.worksheets[0].eachRow((row) => row.eachCell((cell) => { if (cell.value === 2000) rate = cell }))
  assert.ok(rate); assert.equal(rate.numFmt, '0.000')
}

// Identical labels in successive E2E hop contexts never overwrite each other.
{
  const blocks = matrixBlocks([{ segments: [{ no: 1, title: 'Chain', cols: 1, rows: [
    { kind: 'head', label: 'Segment 1' }, { kind: 'shead', label: 'Hop 1' }, { label: 'Range', unit: 'km', up: '100', num: 100 },
    { kind: 'shead', label: 'Hop 2' }, { label: 'Range', unit: 'km', up: '200', num: 200 },
    { kind: 'head', label: 'Segment 2' }, { kind: 'shead', label: 'Hop 1' }, { label: 'Range', unit: 'km', up: '300', num: 300 }
  ] }] }], 'en')
  assert.deepEqual(blocks[0].rows.map((row) => row.values[0].raw), [100, 200, 300])
  assert.equal(new Set(blocks[0].rows.map((row) => row.label)).size, 3)
}
// Mixed regenerative modules get separate matrices, preserving global IDs.
{
  const model = { lang: 'en', sections: [{ key: 'up', short: 'Uplink' }, { key: 'laser', short: 'ISL Optical' }],
    links: [{ sec: 0, no: 4, inputs: [{ title: 'RF', rows: [{ label: 'Frequency', unit: 'GHz', value: '30' }] }] },
      { sec: 1, no: 8, inputs: [{ title: 'Optical', rows: [{ label: 'Wavelength', unit: 'nm', value: '1550' }] }] }] }
  const wb = new ExcelJS.Workbook()
  require('../../../electron/services/reportEngineering.js').addEngineeringMatrices(wb, model)
  assert.equal(wb.worksheets.length, 2)
  assert.equal(text(wb.worksheets[1].getCell('C5').value), '#8')
  assert.equal(text(wb.worksheets[1].getCell('C6').value), '—')
  assert.equal(text(wb.worksheets[1].getCell('C7').value), '—')
  assert.equal(rowOf(wb.worksheets[1], 'Wavelength').getCell(3).value, 1550)
}
// Use the same unit before and after an eight-link matrix boundary. The
// power family starts at mW but its numeric base is W, unlike Hz/kHz/MHz.
{
  const wb = new ExcelJS.Workbook()
  const links = Array.from({ length: 9 }, (_, i) => {
    const unit = i === 8 ? 'W' : 'mW', rawUp = i === 8 ? 2 : 250.012345
    return { no: i + 1, segments: [{ id: 'resources', title: 'Resources', cols: 1, rows: [
      { id: 'paRecommendation', label: 'PA (' + unit + ')', key: 'pa', unit, rawUp, up: rawUp.toFixed(2) }
    ] }] }
  })
  require('../../../electron/services/reportEngineering.js').addEngineeringMatrices(wb, { lang: 'en', adaptUnits: true, links })
  assert.equal(rowOf(wb.worksheets[0], 'PA (W)').getCell(3).value, 250.012345 * 1e-3)
  assert.equal(rowOf(wb.worksheets[1], 'PA (W)').getCell(3).value, 2)
  assert.equal(links[0].segments[0].rows[0].unit, 'mW', 'The per-link snapshot keeps its local unit')
}
// Mixed optical and radio segments keep separate units. The optical margin
// uses the effective threshold once, including a nonzero implementation loss.
{
  const data = { linkType: 'chain', ledger: [], hops: [], weakestSegment: 2, e2eMarginResult: -0.1111,
    e2eBerResult: '1e-7', segments: [
      { no: 1, fromName: 'A', toName: 'B', cnResult: 6.8, thresholdEffResult: 6.8, marginResult: 0 },
      { no: 2, fromName: 'B', toName: 'C', laser: true, prxResult: -36, preqEffResult: -35.8889,
        demodLossResult: 0.6, marginResult: -0.1111 }
    ] }
  const link = { no: 1, data, ok: true }
  const model = buildReportModel({ lang: 'zh', orbitType: 'E2E', links: [link] })
  report.enrichReportModel(model)
  const s = link.segments.find((s) => s.id === 'segments')
  assert.equal(s.unitHeading, '实收 / 门限量纲')
  const rows = matrixBlocks([{ segments: [s] }], 'zh')[0].rows
  assert.deepEqual(rows.map((r) => r.unit), ['dB', 'dB', 'dB', 'dBm', 'dBm', 'dB'])
  assert.deepEqual(rows.map((r) => r.values[0].raw), [6.8, 6.8, 0, -36, -35.8889, -0.1111])
  assert.ok(!model.summary.metrics.some((r) => r.label.includes('BER') || r.label.includes('C/N')))
  const book = await open(await report.buildReportWorkbook(model))
  assert.deepEqual(book.worksheets.map(ws => ws.name), ['总览', 'Link_result'])
  const matrix = book.getWorksheet('Link_result')
  for (const row of rows) {
    const exported = rowOf(matrix, row.label)
    assert.equal(exported.getCell(2).value, '(' + row.unit + ')')
    assert.equal(exported.getCell(3).value, row.values[0].raw)
  }
}
// An E2E path can have directional hop data without directional segment columns.
// The middle ISL has no RF-chain row group, so the group number matters.
{
  const es = { kind: 'es', name: 'A', longitude: 116, latitude: 39, antennaDiameter: 9, antennaEfficiency: 65, powerW: 120, availability: 99.9 }
  const sat = { kind: 'regen', name: 'R', gt: 10, eirp: 28 }
  const route = { nodes: [es, sat, { ...sat, name: 'S' }, { ...es, name: 'B', antennaDiameter: 4.5, longitude: 110, latitude: 35 }],
    hops: [{ frequency: 14.25, polarization: 'V', slantRange: 39500, elevation: 25 },
      { link: 'rf', frequency: 23, rangeKm: 40000, islEirp: 45, islGT: 12, miscLoss: 1 },
      { frequency: 12.5, polarization: 'H', slantRange: 38800, elevation: 32 }],
    carrier: { infoRate: 2048, modulation: 'QPSK', fec: '3/4', ebno: 5.5, ber: 7, m: 1, bandwidthFactor: 1.2, rsCode: '188/204', noiseRatioMode: 'ebno' } }
  const run = require('../utils/linkChain').computeLinkChain(route)
  assert.ok(run.success, run.message)
  assert.deepEqual(run.data.hops.map(h => h.type), ['up', 'isl', 'down'])
  const link = { no: 1, ok: true, data: run.data }
  const model = buildReportModel({ lang: 'zh', orbitType: 'E2E', links: [link] })
  report.enrichReportModel(model)
  const buffer = await report.buildReportWorkbook(model)
  const book = await open(buffer)
  assert.deepEqual(book.worksheets.map(ws => ws.name), ['总览', 'Link_result'])
  const shared = book.getWorksheet('Link_result')
  const readings = (ws, suffix) => {
    const found = []
    ws.eachRow(r => { if (text(r.getCell(1).value).endsWith(' / ' + suffix)) found.push(r.getCell(3).value) })
    return found
  }
  assert.deepEqual(readings(shared, '频率'), [14.25, 23, 12.5])
  assert.deepEqual(readings(shared, '天线口径'), [9, 4.5])
  const cascade = link.segments.find(s => s.id === 'cascade')
  const matrix = matrixBlocks([{ segments: [cascade] }], 'zh')[0]
  const expected = []
  let path = []
  for (const row of cascade.rows) {
    if (row.kind === 'head') path = [row.label]
    else if (row.kind === 'shead') path[1] = row.label
    else {
      const caption = (row.sign ? row.sign + ' ' : '') + row.label
      expected.push([...path, caption].join(' / '))
    }
  }
  assert.deepEqual(matrix.rows.map(row => row.label), expected)
  const start = rowOf(shared, matrix.title.replace(/^计算结果 · /, '')).number
  assert.deepEqual(shared.getRows(start + 1, expected.length).map(row => row.getCell(1).text), expected)
}
{
  const link = { no: 1, ok: true, data: { linkType: 'isl', carrierTotalCN: 9, thresholdCN: 8,
    islManualGeomResult: '1', systemAvailabilityResult: 100, interruptionMinutes: 0,
    ebnoActualResult: 7, esnoActualResult: 8, islCIResult: 12, exact: { islCIResult: null } } }
  const model = buildReportModel({ lang: 'en', orbitType: 'REGEN', regenMode: 'isl', links: [link] })
  report.enrichReportModel(model)
  const labels = model.summary.metrics.map((r) => r.label).join(' ')
  assert.ok(labels.includes('ISL C/N') && labels.includes('Eb/N₀'))
  assert.doesNotMatch(labels, /C\/\(N\+I\)|Availability|Outage|Visibility/)
}
// NGSO stores each orbit and propagation pair on a single row and splits
// delay into two rows. Direction comes from the physical axis in both cases.
{
  const run = require('../utils/modeSolver').computeLinkModeNGSO({ frequencyBand: 'Ku' }, {
    longitude: 113.26, latitude: 23.13, rxLongitude: 110, rxLatitude: 25,
    centerFrequency: 14.25, rxCenterFrequency: 12.5, uplinkPolarization: 'V',
    minElevation: 10, rxMinElevation: 11, distanceMode: 'altitude', orbitAltitude: 8000, rxOrbitAltitude: 8100,
    uplinkAvailability: 99.9, rxDownlinkAvailability: 99.9, rainRate: 83, rxRainRate: 83, margin: 3,
    s8Mode: '1', s8OrbitAltKm: 8000, s8InclDeg: 45, s8MinElevUp: 10, s8MinElevDn: 11
  }, { mode: 'margin' })
  assert.ok(run.success, run.message)
  const link = { no: 1, data: run.data, ok: true }
  const model = buildReportModel({ lang: 'zh', orbitType: 'NGSO', links: [link] })
  report.enrichReportModel(model)
  const book = await open(await report.buildReportWorkbook(model))
  const get = label => rowOf(book.getWorksheet('Link_result'), label).getCell(3).value
  assert.deepEqual(['上行', '下行'].map(s => get(s + '轨道高度')), [8000, 8100])
  assert.equal(get('共同可见率'), run.data.exact.visibilityFactor * 100)
  assert.equal(get('上行传播时延'), run.data.exact.linkDelayUpResult)
  assert.equal(get('下行传播时延'), run.data.exact.linkDelayDownResult)
  for (const id of ['downlinkTotalAttenuationResult', 'uplinkAppliedAttenuationResult', 'uplinkStatDifference']) {
    const row = link.segments.find(s => s.id === 'propagation').rows.find(r => r.id === id)
    assert.deepEqual(['上行', '下行'].map(s => get(s + row.label)), [row.rawUp, row.rawDown])
  }
}
// One actual engine run exercises the shared detail builder, the IPC fallback
// for missing segments, a prebuilt legacy waterfall, and all editable exports.
{
  const { computeLinkMode } = require('../utils/modeSolver')
  const { buildWaterfallSegments } = require('../utils/waterfallBuilder')
  const { buildReportDocx } = require('../../../electron/services/reportDocx')
  const docText = async (bytes) => (await require('jszip').loadAsync(bytes)).file('word/document.xml').async('string')
  const input = { longitude: 112, latitude: 35, rxLongitude: 112, rxLatitude: 35,
    altitude: 0, rxAltitude: 0, antennaDiameter: 1.2, rxAntennaDiameter: 1.2,
    antennaEfficiency: 60, rxAntennaEfficiency: 60, centerFrequency: 14.25, rxCenterFrequency: 12.25,
    uplinkPolarization: 'RHCP', downlinkPolarization: 'LHCP', uplinkAvailability: 99.99,
    rxDownlinkAvailability: 99.99, rainRate: 80, rxRainRate: 80, infoRate: 2048, modulation: 'QPSK',
    fec: '3/4', ebno: 5.5, margin: 3, loopback: false }
  const run = (rate) => computeLinkMode({ frequencyBand: 'Ku', satelliteLongitude: 110.5 },
    { ...input, infoRate: rate }, { mode: 'margin', captureInputs: true }).data
  const data = run(2048), smaller = run(512)
  const old = buildWaterfallSegments({ results: data, orbitType: 'GEO', lang: 'zh' })
  const before = JSON.stringify(old)
  for (const lang of ['zh', 'en']) {
    const en = lang === 'en'
    const link = { no: 1, data, txName: 'A', rxName: 'B', solveMode: 'margin', inputs: [], figures: [], ok: true }
    const model = buildReportModel({ orbitType: 'GEO', lang, adaptUnits: en, links: [link,
      { ...link, no: 2, data: smaller, segments: old }, { ...link, no: 3, ok: false, error: 'TEST' }] })
    report.enrichReportModel(model)
    const snapshot = JSON.stringify(model.links.map((l) => l.segments))
    report.enrichReportModel(model)
    assert.equal(JSON.stringify(model.links.map((l) => l.segments)), snapshot, 'Repeated preparation adds no duplicate rows')
    assert.equal(JSON.stringify(old), before, 'A supplied original waterfall is read-only')
    const detail = (id) => link.segments.flatMap((s) => s.rows).find((r) => r.id === id)
    const weather = link.segments.find((s) => s.id === 'weather')
    assert.deepEqual(link.segments.slice(0, 7).map((s) => s.id), ['cascade', 'performance', 'resources', 'weather', 'availability', 'carrier', 'satellite'])
    assert.equal(link.segments.flatMap((s) => s.rows).filter((r) => r.id === 'linkDelayResult').length, 1)
    assert.equal(weather.cols, 3)
    assert.equal(weather.heads[2], en ? 'Change' : '差值')
    const delta = detail('weatherTotal')
    assert.equal(delta.rawTotal, delta.rawDown - delta.rawUp)
    assert.equal(model.links[2].segments.length, 0, 'No stale readings from a failed link')
    const book = await open(await report.buildReportWorkbook(model))
    const directions = en ? ['Uplink', 'Downlink'] : ['上行', '下行']
    const [overview, ws] = book.worksheets
    assert.deepEqual(book.worksheets.map(s => s.name), [en ? 'Overview' : '总览', 'Link_result'])
    assert.equal(overview.views[0].ySplit, 5)
    assert.equal(ws.views[0].ySplit, 7)
    assert.equal(ws.pageSetup.printTitlesRow, '1:7')
    assert.equal(ws.getCell('E5').value, '#3')
    assert.equal(ws.getCell('E6').value, 'A')
    assert.equal(ws.getCell('E7').value, 'B')
    assert.equal(rowOf(ws, en ? 'Calculation error' : '计算错误').getCell(5).value, 'TEST')
    assert.deepEqual(overview.columns.map(col => col.width), [en ? 36 : 27, 13, 15, 15, 15])
    assert.deepEqual(ws.columns.map(col => col.width), [27, 13, 8.75, 8.75, 8.75])
    for (const sheet of [overview, ws]) {
      sheet.getColumn(1).eachCell(cell => {
        assert.doesNotMatch(cell.text, /计算依据|Calculation references| · (上行|下行|合计|Uplink|Downlink|Total)$/)
        assert.equal(cell.formula, undefined, 'Operator signs remain literal text')
      })
    }
    const cascade = link.segments.find(s => s.id === 'cascade')
    const cn = cascade.rows.find(r => r.id === 'carrierTotalCN')
    const combined = rowOf(ws, cn.label)
    const inputs = en ? ['Uplink C/(N+I) input', 'Downlink C/(N+I) input'] : ['上行合成输入 C/(N+I)', '下行合成输入 C/(N+I)']
    assert.deepEqual(inputs.map(label => rowOf(ws, label).getCell(3).value), [cn.rawUp, cn.rawDown])
    assert.equal(combined.getCell(3).value, cn.rawTotal)
    const first = cascade.rows[0]
    assert.equal(rowOf(ws, first.label).getCell(3).value, first.rawUp)
    assert.ok(model.method.refGroups.length, 'Excel omits references without deleting them from other exports')
    assert.equal(JSON.stringify(model.links.map((l) => l.segments)), snapshot, 'Excel does not split the shared source for Word/PDF')
    verifyPrint(book)
    // Each numeric reading (including repeated values and 0) survives exactly
    // once with its unit and number format. Adaptive scale is tested separately.
    if (!en) {
      const key = (unit, c) => JSON.stringify([unit || '', c.value, c.numFmt])
      const blocks = matrixBlocks(model.links, lang)
      for (const i of [0, 1]) {
        const original = [], actual = []
        for (const row of blocks.flatMap(b => b.rows)) {
          const v = row.values[i]
          const cell = numericReading({}, v?.display, v?.raw)
          if (Number.isFinite(cell.value)) original.push(key(row.unit && '(' + row.unit + ')', cell))
        }
        ws.getColumn(3 + i).eachCell(c => {
          if (Number.isFinite(c.value)) actual.push(key(ws.getCell(c.row, 2).value, c))
        })
        assert.deepEqual(actual.sort(), original.sort())
      }
    }
    const used = rowOf(overview, en ? 'Power Usage Ratio' : '功率占用率')
    assert.equal(used.getCell(2).value, '(%)')
    assert.equal(rowOf(overview, en ? 'Combined C/(N+I)' : '合计 C/(N+I)').getCell(3).value, data.exact.carrierTotalCN)
    assert.equal(rowOf(overview, en ? 'Allocated Bandwidth' : '分配带宽').getCell(2).value, en ? '(MHz)' : '(kHz)')
    for (const metric of model.summary.metrics) {
      const row = rowOf(overview, metric.label.replace(/ \([^()]+\)$/, ''))
      assert.equal([row.getCell(1).text, row.getCell(2).text].filter(Boolean).join(' '), metric.label)
      if (Number.isFinite(metric.rawValues?.[0])) assert.equal(row.getCell(3).value, metric.rawValues[0])
    }
    assert.equal(used.getCell(3).value, data.exact.powerUsageRatio)
    assert.equal(used.getCell(3).numFmt, '0.00')
    assert.equal(used.getCell(5).value, '—')
    for (const id of ['powerCarrierLimit', 'bandwidthCarrierLimit', 'powerBandwidthRatio', 'balanceMargin',
      'netBitsPerSymbol', 'interruptionMinutes', 'upcResidual', 'uplinkPowerRatioResult', 'linkDelayUpResult',
      'uplinkIN', 'thermalNoisePower', 'ituPfdMarginResult', 'downlinkPowerRatioResult', 'linkDelayDownResult', 'downlinkIN']) {
      const row = detail(id)
      assert.ok(row, id)
      assert.equal(rowOf(ws, row.label).getCell(3).value, row.rawUp, id)
      assert.equal(rowOf(ws, row.label).getCell(5).value, '—', id + ' failed link')
    }
    for (const id of ['weatherUp', 'weatherDown', 'weatherTotal']) {
      const row = detail(id)
      weather.heads.forEach((head, i) => {
        const value = rowOf(ws, row.label + ' · ' + head).getCell(3)
        assert.equal(value.value, [row.rawUp, row.rawDown, row.rawTotal][i])
        assert.equal(value.numFmt, '0.00')
      })
    }
    const bandwidth = rowOf(ws, detail('allocBandwidthResult').label)
    assert.equal(bandwidth.getCell(2).value, en ? '(MHz)' : '(kHz)')
    assert.ok(Math.abs(bandwidth.getCell(4).value - smaller.exact.allocBandwidthResult / (en ? 1000 : 1)) < 1e-10)
    const xml = await docText(await buildReportDocx(model))
    assert.ok(xml.includes(en ? '>Dimension<' : '>量纲<'))
    assert.doesNotMatch(xml, />(?:Unit|单位)</)
    for (const label of [...weather.heads, detail('balanceMargin').label, detail('thermalNoisePower').label]) assert.ok(xml.includes(label))
    assert.ok(!xml.includes('SLA '), 'No SLA chapter by default')
    const brief = { lang, results: data, adaptUnits: en, solveMode: 'margin' }
    const briefBook = await open(await report.buildExcel(brief))
    assert.deepEqual(briefBook.worksheets.map(s => s.name), [en ? 'Link Budget' : '链路预算'])
    const [briefSheet] = briefBook.worksheets
    assert.equal(briefSheet.getCell('C4').value, en ? 'Dimension' : '量纲')
    assert.equal(briefSheet.pageSetup.printTitlesRow, '1:4')
    assert.equal(briefSheet.pageSetup.orientation, 'portrait')
    const frequency = detail('uplinkFrequencyResult')
    const names = directions.map(d => d + (en ? ' ' : '') + frequency.label)
    assert.deepEqual(names.map(label => rowOf(briefSheet, label).getCell(2).value), [frequency.rawUp, frequency.rawDown])
    assert.deepEqual(inputs.map(label => rowOf(briefSheet, label).getCell(2).value), [cn.rawUp, cn.rawDown])
    assert.equal(rowOf(briefSheet, detail('thermalNoisePower').label).getCell(2).value, detail('thermalNoisePower').rawUp)
    assert.equal(rowOf(briefSheet, detail('powerCarrierLimit').label).getCell(2).value, 0)
    const briefXml = await docText(await report.buildWord(brief))
    assert.ok(briefXml.includes(en ? '>Dimension<' : '>量纲<'))
    assert.ok(briefXml.includes(detail('thermalNoisePower').label))
  }
}
console.log('lbEngineeringReport: all passed')
