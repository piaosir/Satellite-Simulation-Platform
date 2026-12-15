import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildSlaReportModel } from '../../../src/shared/lbSlaReport.js'
import { useLbReport } from '../../../src/shared/useLbReport.js'
import { buildCapReportModel } from '../../../src/shared/lbCapReport.js'
import { buildCapModel, CAP_PBW } from '../../../src/shared/lbCapacity.js'
import { deriveSla, slaReportBlock, setAllInclude, setInclude } from '../../../src/shared/lbSla.js'
import { fmtQtyParts } from '../../../src/shared/adaptUnits.js'

const require = createRequire(import.meta.url)
const { buildCompactReport, effectiveSlaValue } = require('../../../electron/services/reportCompact.js')
const JSZip = require('jszip')
const deepFreeze = (x) => { if (x && typeof x === 'object' && !Object.isFrozen(x)) { Object.freeze(x); Object.values(x).forEach(deepFreeze) } return x }

assert.equal(effectiveSlaValue({ value: 0, adopt: '9', suggest: '8' }), '0')
assert.equal(effectiveSlaValue({ value: '', adopt: 0, suggest: '8' }), '0')
assert.equal(effectiveSlaValue({ adopt: '', suggest: '0.000' }), '0.000')
assert.equal(effectiveSlaValue({}), '—')

function slaModel(lang) {
  const en = lang === 'en'
  return buildSlaReportModel({
    lang, monthly: 1, calc: { satelliteName: 'SAT-A', frequencyBand: 'Ku' }, doc: { docNo: 'SLA-1', org: 'CUSTOMER', date: '2026-11-14' },
    links: [{ no: 1, txName: 'TX', rxName: 'RX', ok: true, data: {}, sla: { rows: [
      { key: 'sysAvail', groupLabel: en ? 'Availability' : '可用度', label: en ? 'System availability' : '系统可用度', unit: '%', value: '99.700', adopt: '99.600', suggest: '99.500', basis: 'CALC_BASIS_SECRET' },
      { key: 'cir', groupLabel: en ? 'Rate' : '速率', label: 'CIR', unit: 'kbps', value: 0, suggest: '1000', basis: 'CALC_BASIS_SECRET' },
      { key: 'extra', groupLabel: en ? 'Other' : '其他', label: en ? 'Custom metric' : '自定义指标', unit: 'ms', value: '7.00', basis: 'CALC_BASIS_SECRET' }
    ] } }, { no: 2, txName: 'TX', rxName: 'RX-2', ok: true, data: {}, sla: { rows: [
      { key: 'sysAvail', groupLabel: en ? 'Availability' : '可用度', label: en ? 'System availability' : '系统可用度', unit: '%', value: '99.950', basis: 'CALC_BASIS_SECRET' },
      { key: 'cir', groupLabel: en ? 'Rate' : '速率', label: 'CIR', unit: 'kbps', adopt: '2048.000', suggest: '512', basis: 'CALC_BASIS_SECRET' }
    ] } }],
    definitions: [{ definition: 'DEFINITION_SECRET', formula: 'FORMULA_SECRET' }], refs: [{ title: 'REFERENCE_SECRET' }],
    composition: [{ label: 'COMPOSITION_SECRET', count: 8, value: '99.99' }], slaParams: [{ label: 'PARAMETER_SECRET', value: '1' }]
  })
}

for (const lang of ['zh', 'en']) {
  const m = slaModel(lang), before = JSON.stringify(m)
  deepFreeze(m)
  const brief = buildCompactReport(m)
  assert.equal(JSON.stringify(m), before, 'The compact report does not modify the calculation snapshot')
  assert.equal(brief.tables.length, 1)
  assert.equal(brief.landscape, false)
  const table = brief.tables[0], rows = table.rows.filter((r, i) => !table.groupRows[i])
  assert.equal(rows.length, 3, 'All selected terms are retained, including custom terms outside the former three-metric summary')
  assert.deepEqual(rows.map((r) => r.slice(1)), [['%', '99.700', '99.950'], ['kbps', '0', '2048.000'], ['ms', '7.00', '—']])
  assert.ok(brief.meta.some((r) => /最坏月|Worst month/.test(r.value)))
  assert.ok(!/CALC_BASIS_SECRET|DEFINITION_SECRET|FORMULA_SECRET|REFERENCE_SECRET|COMPOSITION_SECRET|PARAMETER_SECRET/.test(JSON.stringify(brief)))
  assert.ok(!/basis|suggest|scan|formula|composition|definitions/.test(JSON.stringify(brief)))
  if (lang === 'en') assert.ok(!/[\u4e00-\u9fff]/.test(JSON.stringify(brief)))
}

const duplicate = { kind: 'sla', lang: 'en', links: [{ no: 1, txName: 'A', rxName: 'B', sla: { rows: [
  { key: 'k', label: 'Repeated', unit: 'ms', value: '1' },
  { key: 'k', label: 'Repeated', unit: 'ms', value: '2' },
  { key: 'k', label: 'Different unit', unit: 's', value: '3' }
] } }] }
assert.deepEqual(buildCompactReport(duplicate).tables[0].rows.map((r) => r.slice(-1)[0]), ['1', '2', '3'], 'Repeated keys and unlike units cannot overwrite a selected commitment')
const many = { ...duplicate, links: Array.from({ length: 13 }, (_, i) => ({ ...duplicate.links[0], no: i + 1 })) }
const batches = buildCompactReport(many)
assert.deepEqual(batches.tables.map((t) => t.head.length), [8, 8, 3])
assert.equal(batches.tables.reduce((n, t) => n + t.head.length - 2, 0), 13, 'Large reports continue without dropping links')
assert.equal(batches.landscape, true)

// A hand-adopted zero, a calculated delay and a proposed service level must
// survive the same projection used by the brief and the main report.
{
  const make = (no, rate, adopt) => {
    const data = { infoRateResult: '1', linkDelayResult: '0.2', exact: {
      infoRateResult: rate, linkDelayResult: 0.234567, systemAvailabilityResult: 1.998,
      uplinkAvailabilityResult: 99.9, visibilityFactor: .02
    } }
    const d = deriveSla({ orbitType: 'REGEN', regenMode: 'uplink', data })
    let selection = setAllInclude({}, d, false)
    for (const key of ['propAvail', 'sysAvail', 'owd', 'cir']) selection = setInclude(selection, key, true)
    selection.adopt = adopt
    return { no, sla: slaReportBlock(d, selection, {}, 'en', (v, u) => fmtQtyParts(v, u, true)) }
  }
  const links = [make(1, 512.1234, { sysAvail: 0 }), make(2, 2048, {})]
  const [table] = buildCompactReport({ kind: 'sla', lang: 'en', links }).tables
  const row = label => table.rows.find(r => r[0].includes(label))
  assert.equal(row('System availability · Adopted')[2], '0.000')
  assert.equal(row('System availability · Proposed')[2], '—')
  assert.equal(row('Annual availability incl. visibility')[2], '1.998')
  assert.equal(row('One-way propagation delay · Calculated')[2], '0.235')
  assert.equal(row('Round-trip'), undefined)
  assert.deepEqual(row('(CIR)').slice(1), ['Mbit/s', '0.5121', '2.048'])
  const idx = table.rows.findIndex(r => r[0].includes('(CIR)'))
  assert.equal(table.rawRows[idx][2], 512.1234 * .001)
  const alone = make(1, 512, { sysAvail: 99.99997, cir: 512.1234 })
  const [chunk] = buildCompactReport({ kind: 'sla', lang: 'en', links: [alone], scaleLinks: [alone, links[1]] }).tables
  assert.deepEqual(chunk.rows.find(r => r[0].includes('(CIR)')).slice(1), ['Mbit/s', '0.5121234'])
  assert.equal(chunk.rows.find(r => r[0].includes('System availability · Adopted'))[2], '99.99997')
  const manual = deriveSla({ orbitType: 'REGEN', regenMode: 'laser',
    data: { islManualGeomResult: '1', islDelayResult: '1.0', exact: { linkDelayResult: .998123, systemAvailabilityResult: 100 } } })
  assert.equal(manual.items.owd.suggest, .998123)
  assert.equal(manual.items.visAvail, undefined)
  const chain = deriveSla({ orbitType: 'E2E', data: {
    hops: [{ type: 'up', frequencyResult: '14.250', exact: { frequencyResult: 14.250123 } }],
    transponders: [{ carrierBandwidthResult: '1.123', exact: { carrierBandwidthResult: 1.12345 } }]
  }, scan: { rows: [{ tier: 99.9, data: { linkmargin: '-0.00', exact: { linkmargin: -0.001 } } }] } })
  assert.equal(chain.items.txFreq.suggest, 14.250123 * 1000)
  assert.equal(chain.items['settledBw:0'].suggest, 1.12345)
  assert.equal(chain.feasibleTier, null)
  for (const path of [{ segments: [{ laser: true }] }, { carriers: [{}, { phyKindResult: 'NR' }] }]) {
    const mixed = deriveSla({ orbitType: 'E2E', data: { e2eBerResult: '4×10⁻⁷', ...path } })
    assert.equal(mixed.items.berTarget, undefined)
    assert.equal(mixed.items.loss, undefined)
  }
}

{
  const item = { no: 1, rowId: 'a', name: 'TX → RX', ok: true, gkey: 'A', gname: 'TP-1', cap: { n: 3 },
    data: { powerUsageRatio: '300.53', PowerBWResult: '108192', exact: {
      transponderBandwidthResult: 36, powerUsageRatio: 300.53333, bandwidthUsageRatio: 4.9384, maxCarrierCount: 0,
      infoRateResult: 2048, allocBandwidthResult: 1777.838297, PowerBWResult: 108192.0005
    } } }
  const model = buildCapModel([item], { tp: { A: { bwKHz: 18000 } } })
  const brief = buildCompactReport(buildCapReportModel({ lang: 'en', sections: [{ model }] }))
  const [summary, single, limits, allocated] = brief.tables
  assert.ok(!summary.rows.some(r => /limit|Max. carriers/.test(r[0])))
  assert.deepEqual(limits.rows[0].slice(-3), ['0', '20', '0'])
  assert.deepEqual(single.rawRows[0].slice(1), [2048, 1777.838297, 108192.0005, 4.9384, 300.53333])
  assert.deepEqual(allocated.rawRows[0].slice(2, 6), [3, 6144, 1777.838297 * 3, 108192.0005 * 3])
  assert.equal(allocated.rawRows[0][6], 1777.838297 * 3 / 18000 * 100)
  const missing = structuredClone(item)
  missing.data.exact.PowerBWResult = null
  const [g] = buildCapModel([item, missing]).groups
  assert.ok(g.pbwKHz === null && g.pwPct === null && g.billKHz === null)
  const regen = buildCapModel([item], null, { pbw: CAP_PBW.NONE, availDefault: false })
  const regenTables = buildCompactReport(buildCapReportModel({ lang: 'en', sections: [{ model: regen }] })).tables
  assert.ok(!/Transponder|Power|HPA|theoretical/.test(JSON.stringify(regenTables)))
}

function capModel(lang) {
  const en = lang === 'en'
  const source = buildCapModel([
    { no: 1, rowId: 'a', name: 'TX → RX', carrier: 'QPSK', gkey: 's1', gname: 'SAT-A', ok: true, tpBwMHz: 36, capKbps: 2048, bwKHz: 14000, pbwKHz: 1000 },
    { no: 2, rowId: 'b', name: 'TX → RX-2', carrier: 'QPSK', gkey: 's1', gname: 'SAT-A', ok: true, tpBwMHz: 36, capKbps: 4096, bwKHz: 1500, pbwKHz: 2000, cap: { n: 2 } },
    { no: 3, rowId: 'c', name: 'NOT INCLUDED', gkey: 's2', gname: 'SAT-B', ok: true, tpBwMHz: 36, capKbps: 500, bwKHz: 500, pbwKHz: 500, cap: { off: true } }
  ], {}, { pbw: CAP_PBW.SUM })
  return buildCapReportModel({ lang, doc: { title: en ? 'Capacity summary' : '容量汇总' }, calc: { satelliteName: 'SAT-A', frequencyBand: 'Ku' }, sections: [{ key: '', model: source }] })
}

for (const lang of ['zh', 'en']) {
  const m = capModel(lang), before = JSON.stringify(m), brief = buildCompactReport(deepFreeze(m))
  assert.equal(JSON.stringify(m), before)
  assert.deepEqual(brief.tables[0].rows, m.sections[0].matrix.rows, 'The exact resource totals, precision and unavailable markers are retained')
  const assignments = brief.tables.at(-1)
  assert.equal(assignments.rows.length, 2)
  assert.deepEqual(assignments.rows.map((r) => r[2]), ['1', '2'])
  assert.ok(assignments.rows.every((r) => !/Subtotal|小计|NOT INCLUDED/.test(r.join(' '))))
  assert.ok(!/definition|formula/.test(JSON.stringify(brief)))
  assert.ok(brief.notes.some((s) => s.includes('#3')), 'Excluded link identifiers remain explicit')
  if (lang === 'en') assert.ok(!/[\u4e00-\u9fff]/.test(JSON.stringify(brief)))
}

const { buildSlaDocx } = require('../../../electron/services/reportSlaDocx.js')
const { buildCapDocx } = require('../../../electron/services/reportCapDocx.js')
const { buildSlaWorkbook } = require('../../../electron/services/reportSla.js')
const { buildCapWorkbook } = require('../../../electron/services/reportCap.js')
const { Workbook } = require('exceljs')
const resultSheet = async (bytes, name, tables) => {
  const wb = new Workbook()
  await wb.xlsx.load(bytes)
  assert.deepEqual(wb.worksheets.map(s => s.name), [name])
  const [ws] = wb.worksheets
  assert.equal(ws.views[0].state, 'normal')
  assert.equal(ws.pageSetup.orientation, 'landscape')
  const columns = Math.max(3, ...tables.map(t => t.head.length))
  assert.equal(ws.columns.length, columns, 'Size the sheet to the widest table without reserving blank link columns')
  assert.equal(ws.columnCount, columns)
  ws.columns.forEach((column, i) => {
    const max = i === 0 ? 28 : name === 'SLA_result' && i === 1 ? 8.875 : 14
    assert.ok(column.width > 0 && column.width <= max, name + ' column ' + column.letter + ' width ' + column.width)
  })
  assert.equal(ws.pageSetup.printArea, 'A1:' + ws.getColumn(ws.columnCount).letter + ws.rowCount)
  return ws
}

{
  await resultSheet(await buildSlaWorkbook(duplicate), 'SLA_result', buildCompactReport(duplicate).tables)
  const ws = await resultSheet(await buildSlaWorkbook(many), 'SLA_result', batches.tables)
  const headers = ws.getSheetValues().flat().filter(v => typeof v === 'string' && v.startsWith('#'))
  assert.deepEqual(headers, many.links.map(l => '#' + l.no), 'All three SLA batches keep the global identifiers')
  assert.equal(ws.getColumn(1).values.filter(v => v === 'Link No.').length, 3)
  assert.equal(ws.getSheetValues().flat().filter(v => v === 'A → B').length, many.links.length)
}

// An adopted value and a proposal for the same metric share a single Excel
// row, without hiding a second occurrence, a sub-item or an explicit zero.
{
  const mixed = { kind: 'sla', lang: 'zh', links: ['adopted', 'proposed'].map((valueKind, i) => ({
    no: 11 + i, txName: '站 ' + i, rxName: 'B', sla: { rows: [
      { key: 'sysAvail', label: '系统可用度', unit: '%', value: i ? '99.950' : '0.000', valueKind },
      { key: 'delay', label: '时延', sub: 'P95', unit: 'ms', value: '12.00', valueKind: 'estimate' },
      { key: 'delay', label: '时延', sub: 'P95', unit: 'ms', value: '15.00', valueKind: 'target' }
    ] }
  })) }
  const ws = await resultSheet(await buildSlaWorkbook(mixed), 'SLA_result', buildCompactReport(mixed).tables)
  assert.deepEqual(ws.getRow(6).values.slice(3), ['#11', '#12'])
  assert.deepEqual(ws.getRow(7).values.slice(1), ['指标', '单位', '站 0 → B', '站 1 → B'])
  assert.deepEqual(ws.getRow(8).values.slice(1), ['系统可用度', '%', 0, 99.95])
  assert.equal(ws.getCell('C8').numFmt, '0.000')
  assert.deepEqual(ws.getRows(9, 2).map(r => r.values.slice(1)), [['时延 P95', 'ms', 12, 12], ['时延 P95', 'ms', 15, 15]])
}

// Regenerative links share the SLA matrix in report order. Resource summaries
// retain their supplied section titles, even when modules reuse row IDs.
for (const lang of ['zh', 'en']) {
  const en = lang === 'en'
  const labels = en ? ['Downlink', 'ISL RF', 'Uplink', 'ISL Optical'] : ['下行', '星间微波', '上行', '星间激光']
  const modes = ['downlink', 'isl', 'uplink', 'laser']
  const options = { lang, orbitType: 'REGEN', regenMode: modes, adaptUnits: true }
  const link = (regenMode, i) => ({
    no: i + 1, rowId: 'shared', txName: 'TX' + i, rxName: 'RX' + i, regenMode, ok: true,
    sla: { rows: [
      { key: 'jitter', label: 'Jitter', value: i === 2 ? '0.00' : String(i + 1), unit: 'ms', valueKind: 'adopted' },
      { key: 'cir', label: 'CIR', value: i === 2 ? '512' : '2.048', unit: i === 2 ? 'kbit/s' : 'Mbit/s',
        baseValue: i === 2 ? 512 : 2048, baseUnit: 'kbit/s', factor: i === 2 ? 1 : 0.001 }
    ] }
  })
  const links = [...modes.map(link), { no: 5, rowId: 'empty', regenMode: 'laser' }]
  // Exercise the same section flattening and IPC snapshot as the workbench.
  let sla
  const flow = useLbReport({
    orbitType: 'REGEN', calc: () => ({}), appVersion: () => 'test', defaultName: () => 'SLA',
    sections: () => modes.map(key => ({ key, links: links.filter(l => l.regenMode === key) })),
    slaFor: l => l.sla, setError: msg => assert.fail(msg), toast: () => {},
    api: { report: { exportReport: async ({ model }) => { sla = deepFreeze(model); return { ok: true } } } }
  })
  await flow.runSlaReport({ lang, formats: ['xlsx'], doc: {} })
  assert.deepEqual(sla.links.map(l => l.no), [1, 2, 3, 4, 5])
  const capSections = modes.map((key, i) => ({
    key, title: labels[i], noOf: id => id === 'off' ? 6 : i + 1,
    model: key === 'laser' ? null : buildCapModel([
      { no: 1, rowId: 'shared', name: 'TX' + i, gkey: 'A', gname: 'SAT', ok: true, capKbps: 512 + i, bwKHz: 100 + i, cap: { n: i + 1 } },
      ...(i ? [] : [{ no: 2, rowId: 'off', name: 'Off', gkey: 'A', ok: true, cap: { off: true } }])
    ], {}, { pbw: CAP_PBW.NONE, availDefault: false })
  }))
  const cap = deepFreeze(buildCapReportModel({ ...options, sections: capSections }))
  for (const [model, build, name] of [[sla, buildSlaWorkbook, 'SLA_result'], [cap, buildCapWorkbook, 'Capacity_result']]) {
    const original = buildCompactReport(model)
    const ws = await resultSheet(await build(model), name, original.tables)
    assert.equal(ws.getCell('A3').text, model.doc.title)
    const firstCol = ws.getColumn(1).values
    for (const note of original.notes) assert.equal(firstCol.filter(v => v === note).length, 1)
    if (model.kind === 'sla') {
      const title = en ? 'SLA metrics' : 'SLA 指标'
      assert.deepEqual(firstCol.filter(v => v?.startsWith(title)), [title])
      assert.equal(ws.getCell('A6').value, en ? 'Link No.' : '链路编号')
      assert.deepEqual(ws.getRow(6).values.slice(3), ['#1', '#2', '#3', '#4', '#5'])
      assert.deepEqual(ws.getRow(7).values.slice(3), ['TX0 → RX0', 'TX1 → RX1', 'TX2 → RX2', 'TX3 → RX3', '— → —'])
      assert.deepEqual(ws.getRow(8).values.slice(1), ['Jitter', 'ms', 1, 2, 0, 4, '—'])
      assert.equal(ws.getCell('E8').numFmt, '0.00')
      assert.deepEqual(ws.getRow(9).values.slice(2), ['Mbit/s', 2.048, 2.048, .512, 2.048, '—'])
      assert.ok(original.notes.some(s => s.includes('#5')))
    } else {
      const title = en ? 'Resource summary' : '资源汇总'
      const starts = []
      ws.getColumn(1).eachCell(c => { if (c.text.startsWith(title + ' · ')) starts.push(c.row) })
      assert.deepEqual(starts.map(r => ws.getCell(r, 1).text), labels.slice(0, 3).map(s => title + ' · ' + s))
      const values = ws.getSheetValues()
      starts.forEach((r, i) => {
        const block = values.slice(r, starts[i + 1]).flat().join(' ')
        assert.ok(block.includes('#' + (i + 1) + ' TX' + i), 'Each module keeps the global link number')
        assert.ok(!modes.some((_, j) => i !== j && block.includes('TX' + j)))
      })
      const block = values.slice(starts[2]).flat()
      assert.ok(block.join(' ').includes('#3×3'))
      assert.ok(block.join(' ').includes('Mbit/s'))
      assert.ok(block.includes(514 * 3 * .001))
      assert.ok(original.notes.some(s => s.includes('#6')))
    }
    assert.deepEqual(buildCompactReport(model), original, 'Word and PDF keep the unchanged, complete projection')
  }
  const single = buildSlaReportModel({ ...options, links: [links[2], { ...links[4], regenMode: 'downlink' }] })
  const singleSheet = await resultSheet(await buildSlaWorkbook(single), 'SLA_result', buildCompactReport(single).tables)
  assert.equal(singleSheet.getCell('C6').value, '#3')
  assert.equal(singleSheet.getCell('C7').value, 'TX2 → RX2')
  const two = buildCapReportModel({ ...options, sections: [capSections[2], capSections[0]] })
  const pair = await resultSheet(await buildCapWorkbook(two), 'Capacity_result', buildCompactReport(two).tables)
  assert.ok(pair.getColumn(1).values.some(v => v?.endsWith(' · ' + labels[2])))
  assert.ok(pair.getColumn(1).values.some(v => v?.endsWith(' · ' + labels[0])))
}
for (const lang of ['zh', 'en']) for (const [model, build] of [[slaModel(lang), buildSlaDocx], [capModel(lang), buildCapDocx]]) {
  const zip = await JSZip.loadAsync(await build(model))
  const xml = await zip.file('word/document.xml').async('string')
  assert.equal((xml.match(/<w:sectPr>/g) || []).length, 1, 'A short brief is one flowing section, without standalone cover or contents')
  assert.ok(!/CALC_BASIS_SECRET|DEFINITION_SECRET|FORMULA_SECRET|REFERENCE_SECRET|COMPOSITION_SECRET|PARAMETER_SECRET/.test(xml))
  assert.ok(!xml.includes('TOC ') && !xml.includes('w:pageBreakBefore'))
  assert.ok(xml.includes('<w:tblHeader/>'), 'Tables repeat their column headings on a natural continuation page')
  if (model.kind === 'sla') assert.ok(xml.includes('99.700') && xml.includes('2048.000') && xml.includes('7.00'))
}
console.log('PASS compact SLA commitments and capacity briefs: all selected values, zero/precision, continuation, no calculation leakage, and flowing Word output')
