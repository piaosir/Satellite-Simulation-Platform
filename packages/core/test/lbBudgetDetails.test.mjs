// 同一个计算快照的无图表明细、检索、TSV 与有图表原段。
import assert from 'node:assert/strict'
import core from '../index.js'
import { e2eSystemResultData } from '../../../src/e2e/e2eResults.js'
import { budgetLayout, budgetIndex, searchBudget, searchRows } from '../../../src/shared/lbBudgetDetails.js'
import { waterfallTsv } from '../../../src/shared/lbWaterfallTsv.js'
import { lbDocT } from '../../../src/shared/lbDocI18n.js'
import { requestBudgetDocument } from '../../../src/shared/budgetWaterfallLoader.js'

const sat = { frequencyBand: 'Ku', orbitPosition: 110.5 }
const params = {
  longitude: 112, latitude: 35, rxLongitude: 112, rxLatitude: 35, altitude: 0, rxAltitude: 0,
  antennaDiameter: 1.2, rxAntennaDiameter: 1.2, antennaEfficiency: 60, rxAntennaEfficiency: 60,
  centerFrequency: 14.25, rxCenterFrequency: 12.25, uplinkPolarization: 'RHCP', downlinkPolarization: 'LHCP',
  uplinkAvailability: 99.99, rxDownlinkAvailability: 99.99, rainRate: 80, rxRainRate: 80,
  infoRate: 2048, modulation: 'QPSK', fec: '3/4', ebno: 5.5, margin: 3
}
const geo = core.computeLinkMode(sat, params, { mode: 'margin', captureInputs: true })
assert.ok(geo.success)
const api = { linkBudget: { waterfall(ctx) {
  const original = core.buildWaterfallSegments(ctx)
  const details = core.buildDetailedSegments(ctx, original)
  return ctx.detail === 'both' ? { original, details } : details
} } }
const request = (result, lang, adaptive = false) =>
  requestBudgetDocument(api, { ...result, txName: 'A', rxName: 'B' }, 'GEO', lang, adaptive)
for (const lang of ['zh', 'en']) {
  for (const adaptive of [true, false]) {
    const { original, details } = await request(geo, lang, adaptive)
    const tsv = waterfallTsv(details, lbDocT(lang))
    const before = JSON.stringify(details)
    const layout = budgetLayout(details, lang, 'GEO')
    assert.deepEqual(layout.head.map(b => b.no), [8, 11])
    assert.deepEqual(layout.common.map(b => b.no), [9, undefined, 1, 4, 2, 3, 5, 6])
    assert.deepEqual(layout.tabs.map(b => b.id), ['common', 'carrier', 'propagation', 'interference', 'power'])
    assert.deepEqual(layout.head[0].rows[0].cells.map(c => c.text), ['9.9062', '6.9062'])
    assert.deepEqual(layout.head[1].rows[1].cells.map(c => c.text), ['0', '20'])
    assert.equal(layout.head[1].rows[0].cells[0].bad, true)
    assert.deepEqual(layout.common[0].rows.at(-1).cells.map(c => c.text), ['3.81', '3.00', '-0.81'])
    assert.equal(layout.common.at(-1).rows.at(-1).cells[0].text, '12.10')
    const index = budgetIndex(details, lang)
    const query = q => searchBudget(index, q)
    for (const q of ['雨衰', '降雨衰减', 'G/T', 'GT', 'C/N0', 'C/N₀', 'EIRP', 'PFD', '功放', 'UPC', '可用度', 'rain attenuation', 'noise temperature', '功带比', 'Eb/N₀']) {
      assert.ok(query(q).length > 0, q)
    }
    for (const s of details) {
      for (const r of s.rows) {
        if (r.kind === 'head' || r.kind === 'shead') continue
        const match = query(r.label).find(item => item.id === r.id && item.source.endsWith(s.title))
        assert.ok(match, s.id + '/' + r.id + ' ' + r.label)
        assert.equal(match.values.length, s.cols)
      }
    }
    assert.deepEqual(query('C/N0'), query('C/N₀'))
    assert.ok(query('C/I0').length && query('C/N0').every(x => !query('C/I0').includes(x)))
    assert.deepEqual(query('GT'), query('G/T'))
    assert.ok(query('GT').every(r => !/length/i.test(r.id)))
    const rain = searchRows(query('雨衰'), lang)
    assert.equal(rain.length, 7)
    assert.deepEqual(rain.find(r => r.id === 'uplinkRainXPDResult').values.map(v => v.text), ['15.369', '17.169'])
    assert.equal(query('none-this-time').length, 0)
    assert.equal(JSON.stringify(details), before)
    assert.equal(tsv, waterfallTsv(details, lbDocT(lang)))
    assert.ok(tsv.includes(lang === 'en' ? 'Clear Sky\tOperating Point\tChange' : '晴空\t工作点\t差值'))
    assert.ok(tsv.includes('3.81\t3.00\t-0.81\tdB'))
    const cascade = s => waterfallTsv(s.filter(g => g.role === 'cascade'), lbDocT(lang))
    assert.equal(cascade(details), cascade(original))
    assert.equal(original.find(s => s.id === 'weather').cols, 2)
  }
}
const negative = await request(core.computeLinkMode(sat, params, { mode: 'power', powerW: 0.4 }), 'zh')
assert.equal(budgetLayout(negative.details).head[0].rows.at(-1).cells[0].bad, true)
const backedOff = core.computeLinkMode(sat, { ...params, paBackoff: 6 }, { mode: 'power', powerW: 1.1 })
const mixedPower = budgetLayout((await request(backedOff, 'zh', true)).details).pages.power[0].at(-1)
assert.deepEqual(mixedPower.rows.map(r => r.cells.map(c => c.text)), [['0.41 dBW', '1.10 W'], ['24.41 dBm', '276.31 mW']])
const rf = { ...sat, islHopDistance: 4600, islEirp: 45, islGT: 12, islFreq: 23, islMiscLoss: 1 }
for (const ci of [null, 20]) {
  const { data } = core.computeRegenIslMode({ ...rf, islCI: ci }, { ...params, orbitAltitude: 550, rxOrbitAltitude: 550 }, { visibilityPct: null })
  const model = budgetLayout(core.buildDetailedSegments({ results: data, orbitType: 'REGEN' }), 'zh', 'REGEN')
  assert.equal(model.head[0].rows[0].label, ci ? 'C/(N+I)' : 'C/N')
}
const laser = core.computeRegenLaserIslMode({ islHopDistance: 4600, txOpticsEff: 0.8, rxOpticsEff: 0.78 }, { visibilityPct: null })
const details = core.buildDetailedSegments({ results: laser.data, orbitType: 'REGEN' })
const optical = budgetLayout(details, 'zh', 'REGEN')
assert.equal(optical.type, 'laser')
assert.equal(searchBudget(budgetIndex(details, 'zh'), 'C/N').length, 0)
assert.equal(searchBudget(budgetIndex(details, 'zh'), '光学效率').filter(r => r.values[0].unit === '%').length, 2)
// 透明卫星连接上、下行两段。只有在地面转接站再次解调，才进入下一跳。
const station = { kind: 'es', name: 'A', longitude: 116, latitude: 39, antennaDiameter: 9, antennaEfficiency: 65, powerW: 120, availability: 99.9 }
const transparent = { kind: 'txp', name: 'S', gt: 2, eirpSat: 46, sfdRef: -84, sfdGtRef: 0, transponderBandwidth: 36, BOi: 6, BOo: 3 }
const up = { frequency: 14.25, polarization: 'V', slantRange: 39500, elevation: 25 }
const down = { frequency: 12.5, polarization: 'H', slantRange: 38800, elevation: 32 }
const carrier = { infoRate: 2048, modulation: 'QPSK', fec: '3/4', ebno: 5.5, ber: 7, m: 1, bandwidthFactor: 1.2, rsCode: '188/204', noiseRatioMode: 'ebno' }
for (const n of [1, 2]) {
  const relay = n === 2 ? [{ ...station, name: 'C' }, { ...transparent, name: 'T' }] : []
  const nodes = [station, transparent, ...relay, { ...station, name: 'B' }]
  const hops = n === 2 ? [up, down, up, down] : [up, down]
  const run = core.computeLinkChain({ nodes, hops, carrier })
  assert.ok(run.success, run.message)
  assert.equal(e2eSystemResultData(run.data).hopCount, n)
  for (const lang of ['zh', 'en']) {
    const snapshot = core.buildDetailedSegments({ results: run.data, orbitType: 'E2E', lang })
    const view = budgetLayout(snapshot, lang, 'E2E')
    assert.equal(view.head[0].meta, lang === 'zh'
      ? `节点数 ${nodes.length}　·　跳数 ${n}　·　段数 ${2 * n}`
      : `Nodes ${nodes.length}　·　Hops ${n}　·　Segments ${2 * n}`)
    assert.equal(view.common[0].title, lang === 'zh' ? '逐跳汇总' : 'Per-Hop Summary')
    assert.equal(view.common[0].rows.length, n)
    assert.equal(view.common[1].title, lang === 'zh' ? '逐段关键参数' : 'Segment overview')
    assert.equal(view.common[1].heads.length, 2 * n)
  }
}

const mixed = core.computeLinkChain({
  nodes: ['A', 'R', 'B'].map((name, i) => ({ kind: 'regen', name, gt: 10, eirp: 28, demodLossDb: i * 1.3 })),
  hops: [{ link: 'rf', frequency: 23, rangeKm: 40000, islEirp: 45, islGT: 12, miscLoss: 1 },
    { link: 'laser', rangeKm: 4600, laser: { txOpticsEff: 0.8, rxOpticsEff: 0.78 }, availability: 99.9 }],
  carrier
})
const chain = core.buildDetailedSegments({ results: mixed.data, orbitType: 'E2E' })
const before = structuredClone(chain)
const layout = budgetLayout(chain, 'zh', 'E2E')
const summary = layout.common[0]
assert.equal(summary.rows[0].cells[0].text.endsWith(' dB'), true)
assert.equal(summary.rows[1].cells[0].text.endsWith(' dBm'), true)
assert.equal(summary.rows[1].cells[1].text.endsWith(' dBm'), true)
assert.equal(summary.rows[1].cells[2].text, '2.60')
assert.equal(summary.rows[1].cells[3].bad, true)
assert.equal(summary.rows[1].cells[0].bad, false)
assert.deepEqual(layout.tabs.map(t => t.id), ['common', 'carrier', 'propagation'])
assert.deepEqual(layout.pages.propagation[0][0].heads, ['1 星间微波', '2 星间激光'])
assert.deepEqual(layout.pages.propagation[0][0].rows.find(r => r.label === '频率').cells.map(c => c.text), ['23', '—'])
assert.deepEqual(chain, before)
assert.ok(waterfallTsv(chain).includes('跳余量 (dB)\t实收与门限单位'))

// 每个实际的逐跳/逐段值只进一张明细表，保留原始快照的精度和单位。
for (const lang of ['zh', 'en']) {
  const snapshot = core.buildDetailedSegments({ results: mixed.data, orbitType: 'E2E', lang, adaptUnits: true })
  const tsv = waterfallTsv(snapshot)
  const model = budgetLayout(snapshot, lang, 'E2E')
  const fields = Object.values(model.pages).flat(2).flatMap(b => b.rows.flatMap(r =>
    r.cells.filter(c => c.id).map(c => [c.id, c.text, r.unit])))
  const source = snapshot.filter(s => ['carrier', 'geometry', 'demod'].includes(s.id))
    .flatMap(s => s.rows.filter(r => r.kind !== 'shead').map(r => [r.id, r.up, r.unit]))
  assert.deepEqual(fields.sort(), source.sort())
  assert.equal(waterfallTsv(snapshot), tsv)
}

// 非连续段号、不同单位和独立转发器列，不能错位或用上一个数补空。
const group = (groupNo, label, items) => [
  { kind: 'shead', groupNo, label },
  ...items.map(([labelZh, up, unit]) => ({ groupNo, labelZh, label: labelZh, up: String(up), rawUp: up, unit, id: '#' + groupNo + labelZh }))
]
const sample = budgetLayout([
  { id: 'geometry', rows: [...group(1, '1 星地上行：A → B', [['频率', 14, 'GHz'], ['对卫星仰角', 30, '°']]),
    ...group(3, '3 星间微波：B → C', [['频率', 800, 'MHz']])] },
  { id: 'transponder', rows: group(2, '2 C', [['转发器功率占比', 103, '%'], ['可容纳同类载波数', 0, '']]) }
], 'zh', 'E2E')
const [hops, transponder] = sample.common
assert.deepEqual(hops.heads, ['1 星地上行', '3 星间微波'])
assert.equal(hops.rows[0].unit, '')
assert.deepEqual(hops.rows[0].cells.map(c => c.text), ['14 GHz', '800 MHz'])
assert.equal(hops.rows[1].cells[1].text, '—')
assert.ok(transponder.rows.every(r => r.cells[0].bad))
console.log('PASS: budget layout, bilingual search index, mixed units, immutable snapshots and complete TSV')
