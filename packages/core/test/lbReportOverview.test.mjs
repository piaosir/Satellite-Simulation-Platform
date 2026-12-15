import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ExcelJS = require('exceljs')
const { buildReportWorkbook } = require('../../../electron/services/report.js')
const { buildReportDocx } = require('../../../electron/services/reportDocx.js')
const JSZip = require('jszip')
const plain = (v) => v?.richText ? v.richText.map((r) => r.text).join('') : String(v ?? '')

for (const lang of ['zh', 'en']) {
  const en = lang === 'en', links = Array.from({ length: 6 }, (_, i) => ({
    no: i + 11, sec: i === 1 ? 1 : 0, txName: 'TX-' + i, rxName: 'RX-' + i,
    error: i === 2 ? 'Unavailable geometry' : '', data: i === 2 ? null : { linkmargin: '0.000' },
    inputs: [{ title: 'Terminal', rows: [{ label: 'Input ' + i, value: '1.230', unit: 'W' }] }],
    segments: [{ title: 'Received level', cols: 1, rows: [{ label: 'Reading ' + i, up: '-1.234', rawUp: -1.234123, unit: 'dBW' }] }],
    figures: [], sla: { rows: [
      { key: 'cir', label: 'CIR', unit: 'kbps', value: i ? (2048 + i).toFixed(3) : '0.000', valueKind: 'adopted' },
      { key: 'rtt', label: 'RTT', sub: 'P95', unit: 'ms', value: '200', valueKind: 'target' },
      { key: 'ber', label: 'BER', value: '1.0e-7', valueKind: 'estimate' },
      { key: 'jitter', label: 'Jitter', unit: 'ms', value: '15', valueKind: 'proposed' }
    ] }
  }))
  const cap = { head: ['Resources', ...Array.from({ length: 12 }, (_, i) => 'RESOURCE-' + i)],
    rows: [[en ? 'Capacity (Mbit/s)' : 'Capacity（Mbit/s）', ...Array.from({ length: 12 }, (_, i) => (i + 100).toFixed(3))]],
    rawRows: [[null, ...Array.from({ length: 12 }, (_, i) => i + 100.000123)]] }
  const firstSummary = { metrics: [{ label: 'C/N (dB)', values: ['12.340', '—', '0.000', '1.20e-7', '14.250'],
    rawValues: [12.340123, null, 0, 1.2e-7, 14.249987] }], cap }
  const secondSummary = { metrics: [{ label: 'Optical power (dBm)', values: ['-14.2500'] },
    { label: 'C/(N+I)', values: ['0'] }, { label: '上行 C/(N+I)（含 ISL） (dB)', values: ['12.00'] }],
    stats: [{ label: 'Total capacity', value: '2.048 Mbit/s' }] }
  const model = { lang, doc: { title: en ? 'Link budget report' : '链路预算报告', docNo: 'LB-1' }, t: {}, hasSla: true,
    scheme: { orbitType: 'REGEN', regenMode: 'uplink' }, links,
    sections: [{ title: en ? 'Uplink' : '上行', summary: firstSummary }, { title: en ? 'Optical ISL' : '星间激光', summary: secondSummary }] }
  const before = JSON.stringify(model)
  const book = new ExcelJS.Workbook(); await book.xlsx.load(await buildReportWorkbook(model))
  const ws = book.worksheets[0]
  assert.deepEqual(book.worksheets.map(sheet => sheet.name), [en ? 'Overview' : '总览', ...model.sections.map(s => 'Link_result ' + s.title)])
  assert.equal(ws.views[0].state, 'frozen')
  assert.equal(ws.views[0].ySplit, 5)
  assert.equal(ws.views[0].xSplit, 2)
  assert.equal(ws.getCell('A3').value, model.doc.title)
  assert.equal(ws.getCell('A4').value, model.doc.docNo)
  assert.equal(ws.getCell('A5').text, en ? 'Key link results' : '链路主要结果')
  ws.eachRow(row => row.eachCell({ includeEmpty: true }, cell => {
    assert.ok(!cell.fill || cell.fill.pattern === 'none', 'Overview must have no fill at ' + cell.address)
  }))
  const slaLabels = ['CIR', 'RTT P95', 'BER', 'Jitter']
  for (const [i, sheet] of book.worksheets.entries()) {
    const labels = sheet.getColumn(1).values
    assert.deepEqual(labels.filter(v => /^(CIR|RTT|BER|Jitter)\b/.test(v)), slaLabels, 'Excel retains SLA sublabels and omits only the value source')
    const members = i === 0 ? links : links.filter(l => l.sec === i - 1)
    const cir = labels.indexOf('CIR')
    const numbers = sheet.getRow(cir - 2)
    assert.equal(numbers.getCell(1).value, en ? 'Link No.' : '链路编号')
    assert.equal(numbers.getCell(2).text, '')
    assert.deepEqual(numbers.values.slice(3), members.map(l => '#' + l.no))
    assert.deepEqual(sheet.getRow(cir - 1).values.slice(1), [en ? 'Metric' : '指标', en ? 'Dimension' : '量纲',
      ...members.map(l => l.txName + ' → ' + l.rxName)])
    assert.equal(sheet.getCell(cir, 2).value, '(kbps)')
    assert.deepEqual(sheet.getRow(cir).values.slice(3), members.map(l => Number(l.sla.rows[0].value)))
  }
  for (const [i, sheet] of book.worksheets.slice(1).entries()) {
    assert.equal(sheet.views[0].state, 'frozen')
    assert.equal(sheet.views[0].ySplit, 7)
    assert.equal(sheet.pageSetup.printTitlesRow, '1:7')
    assert.deepEqual([5, 6, 7].map(r => sheet.getCell(r, 1).value),
      en ? ['Link No.', 'Transmitter', 'Receiver'] : ['链路编号', '发射端', '接收端'])
    assert.deepEqual(sheet.columns.map(c => c.width), [27, 13, ...links.filter(l => l.sec === i).map(() => 8.75)])
    const labels = sheet.getColumn(1).values
    links.filter(l => l.sec === i).forEach((link, j) => {
      const col = j + 3
      assert.equal(sheet.getCell(5, col).value, '#' + link.no)
      assert.equal(sheet.getCell(6, col).value, link.txName)
      assert.equal(sheet.getCell(7, col).value, link.rxName)
      if (link.error) {
        assert.equal(sheet.getCell(8, 1).value, en ? 'Calculation error' : '计算错误')
        assert.equal(sheet.getCell(8, col).value, link.error)
        return
      }
      const input = labels.indexOf('Input ' + (link.no - 11)), reading = labels.indexOf('Reading ' + (link.no - 11))
      assert.ok(input > 0 && reading > input)
      assert.equal(sheet.getCell(input, 2).value, '(W)')
      assert.equal(sheet.getCell(input, col).value, 1.23)
      assert.equal(sheet.getCell(reading, 2).value, '(dBW)')
      assert.equal(sheet.getCell(reading, col).value, -1.234123)
      assert.equal(sheet.getCell(reading, col).numFmt, '0.000')
    })
  }
  assert.equal(JSON.stringify(model), before, 'Excel formatting leaves the Word and PDF snapshot intact')
  const matching = (label) => {
    const out = []
    ws.eachRow((row) => { if (plain(row.getCell(1).value) === label) out.push(row) })
    return out
  }
  const matrix = matching('C/N')
  assert.equal(matrix.length, 2, 'More than four links continue in the same batches used by Word')
  assert.deepEqual(matrix.map((row) => [3, 4, 5, 6].map((c) => row.getCell(c).value)), [[12.340123, '—', 0, 1.2e-7], [14.249987, null, null, null]])
  assert.equal(matrix[0].getCell(3).numFmt, '0.000'); assert.equal(matrix[0].getCell(5).numFmt, '0.000')
  assert.equal(matrix[0].getCell(6).numFmt, '0.00E+00')
  for (const row of matrix) {
    const head = ws.getRow(row.number - 1)
    assert.equal(head.getCell(2).value, en ? 'Dimension' : '量纲')
    assert.equal(row.getCell(2).value, '(dB)')
    assert.equal(row.getCell(2).alignment.horizontal, 'center')
    assert.equal(row.getCell(3).alignment.horizontal, 'right')
  }
  assert.deepEqual(ws.getRow(matrix[0].number - 2).values.slice(3), ['#11', '#13', '#14', '#15'], 'Interleaved module members retain their actual global IDs, including failed links')
  assert.deepEqual(ws.getRow(matrix[0].number - 1).values.slice(3), [0, 2, 3, 4].map(i => 'TX-' + i + ' → RX-' + i))
  assert.equal(ws.getRow(matrix[1].number - 2).getCell(3).value, '#16')
  assert.deepEqual(matching('Optical power')[0].values.slice(2), ['(dBm)', -14.25])
  assert.equal(matching('C/(N+I)')[0].getCell(2).value, null)
  assert.deepEqual(matching('上行 C/(N+I)（含 ISL）')[0].values.slice(2), ['(dB)', 12])
  assert.deepEqual(matching('Total capacity')[0].values.slice(2), ['(Mbit/s)', 2.048])
  const capacities = matching('Capacity').filter(row => typeof row.getCell(3).value === 'number')
  assert.equal(capacities.length, 2, 'Wide resource summaries continue without shrinking or discarding columns')
  assert.deepEqual(capacities.flatMap(row => ws.getRow(row.number - 1).values.slice(3)), cap.head.slice(1))
  assert.deepEqual(capacities.flatMap(row => row.values.slice(3)), cap.rawRows[0].slice(1))
  assert.ok(capacities.every(row => row.getCell(2).value === '(Mbit/s)' && row.getCell(3).numFmt === '0.000'))
  const cir = matching('CIR')[0]
  assert.deepEqual(cir.values.slice(2), ['(kbps)', 0, 2049, 2050, 2051, 2052, 2053])
  assert.equal(cir.getCell(3).value, 0); assert.equal(cir.getCell(3).numFmt, '0.000', 'SLA uses the same resolved zero and precision as Word')
  assert.equal(ws.getCell('A3').font.name, '仿宋_GB2312'); assert.equal(ws.getCell('A3').font.size, 22)
  assert.equal(ws.getCell('A3').font.color.argb, 'FF0000FF')
  assert.equal(ws.getCell('A5').font.color.argb, 'FF000080'); assert.equal(ws.getCell('A5').font.underline, true)
  assert.equal(matrix[0].getCell(3).font.name, '宋体'); assert.equal(matrix[0].getCell(3).font.size, 10)
  assert.deepEqual(ws.columns.map(c => c.width), [en ? 36 : 27, 13, ...Array(8).fill(12)], 'The wide resource summary still needs all ten columns')
  assert.equal(ws.pageSetup.orientation, 'landscape'); assert.equal(ws.pageSetup.fitToHeight, 0)
  assert.ok(ws.pageSetup.printArea && ws.headerFooter.oddFooter.includes('&P / &N'))
  const xml = await (await JSZip.loadAsync(await buildReportDocx(model))).file('word/document.xml').async('string')
  const sources = en ? ['Adopted', 'Target', 'Calculated', 'Proposed'] : ['采纳', '目标', '计算', '建议']
  const wordLabels = ['CIR', 'RTT · P95', 'BER', 'Jitter']
  wordLabels.forEach((label, i) => assert.ok(xml.includes(label + ' · ' + sources[i]), 'Word retains the SLA source for ' + label))
  for (const s of ['12.340', '0.000', '1.20e-7', '14.250', '-14.2500', ...cap.head]) assert.ok(xml.includes(s), 'Word retains the same source result: ' + s)
}
console.log('lbReportOverview: all passed')
