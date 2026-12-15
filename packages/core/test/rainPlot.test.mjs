import assert from 'node:assert/strict'
import fields from '../../../src/rain/resultFields.json' with { type: 'json' }
import { AXES, scanRange, position, closestPoint, sweepOptions, xTicks, yScale } from '../../../src/rain/plotScale.js'
import { plotGroups, plotFields, reading, summarize, sweepCsv } from '../../../src/rain/plotSeries.js'
import core from '../index.js'

const zh = a => a
const up = plotGroups(false, zh).flatMap(g => g.keys)
const down = plotGroups(true, zh)
const defs = plotFields(fields, zh, false)
assert.ok(['dnd', 'gtDegradation', 'rainNoiseTemp'].every(k => !up.includes(k)))
for (const g of down) {
  assert.ok(g.keys.length <= 3)
  assert.equal(new Set(g.keys.map(k => defs[k].unit)).size, 1)
}
assert.equal(defs.skyTemp.unit, 'K')
assert.equal(defs.waterAtten.digits, 5)
assert.equal(plotFields(fields, zh, true).unavailPct.title, '可见期超越概率')

const range = scanRange('availability', '９９', '99.99999')
assert.ok(Math.abs(position(99.99, range) - 0.4) < 1e-10)
assert.equal(position(99.99999, range), 1)
assert.equal(scanRange('availability', 99, 100), null)
assert.equal(scanRange('frequency', 1, '12GHz'), null)
assert.equal(scanRange('frequency', 1, 56), null)
assert.equal(scanRange('elevation', 0, 90), null)
assert.equal(scanRange('rainRate', '', 10), null)
assert.equal(scanRange('rainRate', 0, 0), null)
assert.equal(scanRange('rainRate', 0, 100).min, 0)
const site = { lat: 39.9, lon: 116.4, satLon: 130.5, freq: 12.5, availability: 99.9, direction: 'down' }
const layouts = [[275, 6, 48, 22], [360, 6, 48, 22], [768, 8, 74, 38], [1188, 6, 48, 22]]
function labels(r, [width, size, left, right] = layouts[1]) {
  const measure = s => s.length * size
  const ticks = xTicks(r, width, measure, left, right)
  assert.ok(ticks.every((t, i) => i === 0 || t.x > ticks[i - 1].x))
  const visible = ticks.filter(t => t.label)
  assert.equal(visible[0].x, r.min)
  assert.equal(visible.at(-1).x, r.max)
  let edge = -Infinity
  for (const t of visible) {
    assert.equal(Number(t.label), t.x)
    assert.equal(t.px, position(t.x, r) * width)
    const half = measure(t.label) / 2
    assert.ok(t.labelX - half >= edge + 12)
    assert.ok(t.labelX - half >= -left && t.labelX + half <= width + right)
    edge = t.labelX + half
  }
  return visible.map(t => t.x)
}
const expected = {
  availability: [99, 99.9, 99.99, 99.999, 99.9999, 99.99999],
  frequency: [1, 10, 20, 30, 40, 50],
  elevation: [5, 15, 30, 45, 60, 75, 90],
  rainRate: [0, 25, 50, 75, 100, 125, 150]
}
const baseline = core.calculateRainAttenuation(site)
for (const [axis, { key, min, max }] of Object.entries(AXES)) {
  const r = scanRange(axis, min, max)
  assert.deepEqual(labels(r), expected[axis])
  assert.ok(labels(r, layouts.at(-1)).length > labels(r).length)
  // 用同一组采样点核对侧栏、PNG 和放大图。低密度扫描也应命中刻度与算例。
  for (const statistical of axis === 'elevation' ? [false] : [false, true]) {
    const options = sweepOptions(r, baseline[key], statistical)
    const { points } = core.sweepRainAttenuation(site, axis, options)
    assert.ok(points.some(p => p.x === baseline[key]))
    assert.ok(points.every((p, i) => i === 0 || p.x > points[i - 1].x))
    if (statistical) assert.ok(points.length <= options.steps + 1)
    else if (!r.log) {
      const xs = new Set(points.map(p => p.x))
      for (let x = min; x <= max; x += AXES[axis].sampleStep) assert.ok(xs.has(x))
    }
    for (const layout of layouts) for (const x of labels(r, layout)) {
      assert.equal(closestPoint(points, position(x, r), r).x, x)
    }
  }
}
const narrow = scanRange('availability', 99.999, 99.9991)
assert.deepEqual(labels(narrow), [99.999, 99.99902, 99.99904, 99.99906, 99.99908, 99.9991])
for (const r of [narrow, scanRange('availability', 50, 99.99999), scanRange('availability', 99.72, 99.983),
  scanRange('availability', 99.91745958, 99.99938103), scanRange('frequency', 12.345, 12.346),
  scanRange('frequency', 12.3456781, 12.3456784), scanRange('rainRate', 3.14, 121.07)]) {
  const options = sweepOptions(r, null, true)
  const { points } = core.sweepRainAttenuation(site, r.axis, options)
  for (const layout of layouts) for (const x of labels(r, layout)) assert.ok(points.some(p => p.x === x))
}
// 同一采样位附近的两个锚点及靠近端点的算例都不能被覆盖。
const crowded = core.sweepRainAttenuation(site, 'frequency', {
  ...sweepOptions(scanRange('frequency', 1, 50), 1.01, true), steps: 3
})
assert.deepEqual(crowded.points.map(p => p.x), [1, 1.01, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50])

const { points } = core.sweepRainAttenuation(site, 'availability', {
  ...range, multi: true, steps: 11, spacing: 'log-unavail', anchors: [99.9, 99.99, 99.999]
})
const base = closestPoint(points, 0.2, range), cursor = closestPoint(points, 0.401, range)
assert.equal(base.x, 99.9)
assert.equal(cursor.x, 99.99)
const [rain, time] = summarize(points, [defs.rainAtten, defs.downtimeYear], base, cursor)
assert.equal(rain.initial, core.calculateRainAttenuation(site).rainAtten.toFixed(3))
assert.equal(rain.b, '+' + (cursor.values.rainAtten - base.values.rainAtten).toFixed(3))
assert.equal(time.initial, '8.77 h')
assert.equal(time.a, '52.60 min')
assert.equal(time.b, '-7.89 h')
assert.equal(reading(defs.downtimeYear, points.at(-1).values.downtimeYear), '3.16 s')
const [scint] = summarize(points, [defs.scintillation], base, null)
// 低于 0.01% 的闪烁用于总衰减，单独显示时留空。
assert.equal(scint.maxX, 99.99)
assert.equal(summarize(points, [defs.scintillation], base, points.at(-1))[0].b, '—')
assert.ok(yScale([{ values: { x: 0 } }], [{ key: 'x' }]).max > 0)
assert.ok(yScale([{ values: { x: -0.05, y: 90 } }], [{ key: 'x' }]).min <= -0.05)
const csv = sweepCsv(points, { title: '年可用度', unit: '%' }, [defs.skyTemp, defs.scintillation], '雨衰外推')
const rows = csv.trimEnd().split('\r\n')
assert.match(rows[0], /^\uFEFF"年可用度 \(%\)","天空噪声温度 \(K\)"/)
assert.equal(rows.length, points.length + 1)
assert.equal(rows.at(-1), [99.99999, points.at(-1).values.skyTemp, '', 1].join(','))
console.log('单站图表的图组、区间、刻度、定位、差值和采样导出已验证')
