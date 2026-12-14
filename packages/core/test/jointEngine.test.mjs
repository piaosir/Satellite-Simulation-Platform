// 对星联合分析，纯区间 / 事件扫描 / 独立 1 s 轨道对拍。
import assert from 'node:assert/strict'
import { aggregate, compareWindows, mergeWindows, scanResource } from '../../../src/viz/joint/engine.js'
import { defaults, runAnalysis } from '../../../src/viz/joint/run.js'
import sat from '../../../src/viz/constellation/satellite.js'
import { posAtMs, posAt } from '../../../src/viz/constellation/satPos.js'
import { losBlocked } from '../../../src/viz/grd/shellProj.js'
import { geodeticToEcef, A, B } from '../../../src/viz/wgs84.js'

const ms = seconds => seconds * 1000
const w = (a, b) => ({ startMs: ms(a), endMs: ms(b) })
const path = (relayId, ...candidates) => ({ relayId, candidates })
const near = (actual, expected, tol) => assert.ok(Math.abs(actual - expected) <= tol, actual + ' vs ' + expected + ' ± ' + tol)
const total = list => list.reduce((s, x) => s + (x.endMs - x.startMs) / 1000, 0)
const report = (paths, end = 100) => aggregate(paths, 0, ms(end))

// T01、T02。同一时刻先除去全部旧事件，再加入全部新事件，投影上没有零长空档。
{
  const a = path('A', w(80, 90), w(0, 30))
  const b = path('B', w(20, 55), w(60, 80))
  const r = report([a, b])
  assert.deepEqual(r.gaps, [w(55, 60), w(90, 100)])
  assert.deepEqual(r.windows, [w(0, 55), w(60, 90)])
  assert.equal(r.stats.coveredSec, 85)
  assert.equal(r.stats.doubleSec, 10)
  assert.equal(r.stats.gapSec, 15)
  assert.equal(r.stats.longestGapSec, 10)
  assert.equal(r.stats.gapStartMs, 90000)
  assert.equal(r.stats.meanN, .95)
  assert.deepEqual(report([a, a, a, b]).stats, r.stats)
  assert.deepEqual(mergeWindows([w(15, 50), w(-1, 15), w(30, 40), w(50.00001, 120)], 0, 100000), [w(0, 50), w(50.00001, 100)])
  const triple = report([a, b, path('C', w(22, 27))])
  assert.equal(triple.stats.doubleSec, 10)
  assert.equal(triple.stats.tripleSec, 5)
  assert.equal(triple.stats.maxN, 3)
  assert.equal(total(triple.pairs), 20)
  assert.equal(total(triple.overlaps), 10)
  assert.equal(triple.pairs.find(x => x.relayIds.join('') === 'AB').endMs, 30000)
  assert.deepEqual(triple.overlaps.map(x => x.relayIds.join('')), ['AB', 'ABC', 'AB'])
  assert.equal(report([]).relays.length, 0)
}

// T03。持续可见、全遮挡、提前取消、预算耗尽，均须保留正确的分母。
const day = ms(86400)
{
  const fixed = await scanResource(() => ({ los: true, d: [0, 0, 1], rangeKm: 34567 }), 0, day)
  const r = report([fixed], 86400)
  assert.equal(r.stats.ratio, 1)
  assert.equal(fixed.raw[0].minRangeKm, 34567)
  assert.equal(fixed.budgetHit, false)
  assert.equal(fixed.computedEndMs, day)
  assert.equal(r.gaps.length, 0)
  assert.ok(fixed.samples < 10000)
  const dark = await scanResource(() => ({ los: false }), 0, day)
  assert.deepEqual(report([dark], 86400).gaps, [w(0, 86400)])
  console.log('T03 静止全天采样数', fixed.samples)
  for (const cancel of [false, true]) {
    const limited = await scanResource(() => ({ los: true }), 0, day, cancel
      ? { yieldEvery: 10, cancelled: (() => { let n = 0; return () => ++n > 1 })() }
      : { maxSamples: 10 })
    assert.equal(limited.cancelled, cancel)
    assert.equal(limited.budgetHit, !cancel)
    assert.equal(limited.samples, 11 - Number(!cancel))
    const partial = report([limited], 86400)
    assert.equal(partial.stats.knownSec, limited.computedEndMs / 1000)
    assert.equal(partial.stats.ratio, 1)
    assert.ok(partial.stats.unknownSec > 0)
    assert.equal(partial.gaps.length, 0)
    assert.equal(limited.raw[0].endReason, '计算截断')
  }
}

// T04。缓变、相反判据在同一步内交接、门限擦边、极窄波束、反复穿越。
{
  const direction = deg => [Math.sin(deg * Math.PI / 180), 0, Math.cos(deg * Math.PI / 180)]
  const hr = ms(3600)
  for (const invert of [false, true]) {
    const r = await scanResource(t => ({
      los: (t >= ms(100) && t < ms(160)) !== invert, d: direction(t * 1e-9)
    }), 0, hr)
    near(total(invert ? r.blocked : r.candidates), 60, 0.001)
  }
  const two = await scanResource(t => ({ los: t >= 5100, domain: t < 5120 }), 0, 20000)
  near(total(two.raw), .02, .001)
  assert.equal(two.raw[0].startReason, '地球遮挡')
  assert.equal(two.raw[0].endReason, '方向图范围')
  const simultaneous = await scanResource(t => ({ los: t >= 5100, threshold: t >= 5100 }), 0, 20000)
  assert.equal(simultaneous.raw[0].startReason, '地球遮挡、方向性门限')
  const grazing = await scanResource(t => {
    const f = 1 - ((t - 1334) / 12) ** 2
    return { los: true, threshold: f >= 0, thresholdMargin: f, dir: f + 30 }
  }, 0, 20000)
  near(total(grazing.raw), .024, .001)
  near(grazing.raw[0].peakMs, 1334, 1)
  near(grazing.raw[0].maxDir, 31, .001)
  const touch = await scanResource(t => ({ los: true, threshold: t === 10000, thresholdMargin: -((t - 10000) ** 2) }), 0, 20000)
  assert.deepEqual(touch.raw, [])
  const narrow = await scanResource(t => {
    const a = (t - 2537) / 1000
    return { los: true, d: direction(a), domain: Math.abs(a) <= .01 }
  }, 0, 20000, { angStepDeg: .004, domRadDeg: .02 })
  near(total(narrow.raw), .02, .001)
  assert.ok(narrow.samples < 500)
  const fine = await scanResource(t => ({
    los: true, threshold: Math.cos(t * Math.PI / 50) > 0
  }), 0, 1000, { stepSec: .01, tolMs: .1 })
  assert.equal(fine.raw.length, 11)
  near(total(fine.raw), .5, .001)
  const missed = await scanResource(() => ({ los: true, threshold: false }), 0, hr)
  assert.equal(missed.enteredDomain, true)
  assert.equal(missed.raw.length, 0)
}

// T07。已知有一路可见即为联合可见。二重覆盖的分母独立于联合覆盖。
{
  const gap = await scanResource(t => t > 40000 && t < 60000 ? null : { los: true },
    0, 100000, { events: [60000, 40000, 40000] })
  const first = { relayId: 'A', ...gap }
  const r = report([first])
  assert.equal(r.stats.coveredSec, 80)
  assert.equal(r.stats.knownSec, 80)
  assert.equal(r.stats.unknownSec, 20)
  assert.equal(r.stats.ratio, 1)
  assert.equal(r.stats.lower, .8)
  assert.equal(r.stats.upper, 1)
  assert.equal(r.stats.gapSec, 0)
  assert.deepEqual(r.unknown, [w(40, 60)])
  assert.equal(first.raw[0].endReason.includes('星历边界'), true)
  const patched = report([first, path('B', w(0, 100))])
  assert.equal(patched.stats.coveredSec, 100)
  assert.equal(patched.stats.doubleSec, 80)
  assert.equal(patched.stats.doubleKnownSec, 80)
  assert.equal(patched.stats.doubleRatio, 1)
  assert.equal(patched.stats.doubleUpper, 1)
  assert.equal(patched.stats.doubleLower, .8)
  assert.equal(patched.stats.tripleUnknownSec, 0)
  assert.equal(report([first, path('A', w(40, 60))]).stats.doubleSec, 0)
  const att = await scanResource(t => ({ los: t < 60000, reason: '姿态解算失败' }), 0, 100000, { events: [60000] })
  assert.equal(total(att.geometry), 60)
  assert.equal(total(att.unknown), 60)
  assert.equal(total(att.blocked), 40)
  assert.equal(total(att.diagnostics), 100)
  const bad = await scanResource(() => null, 0, 100000)
  const absent = report([bad])
  assert.equal(absent.stats.ratio, null)
  assert.equal(absent.stats.meanN, null)
  assert.equal(absent.stats.maxN, null)
  assert.deepEqual(absent.gaps, [])
}

// T09。同资源跨星历来源先连通再扣时，跨资源分别过滤。
{
  const scan = minSec => scanResource(() => ({ los: true }), 0, 100000, {
    events: [1000, 30000, 50000], headSec: 10, tailSec: 5, minSec
  })
  const a = await scan(85)
  assert.equal(a.raw.length, 1)
  assert.ok(a.raw[0].headAssumption)
  assert.equal(a.candidates[0].candidateSec, 85)
  assert.deepEqual(report([a]).windows, [w(10, 95)])
  assert.deepEqual((await scan(86)).candidates, [])
  const short = await Promise.all([true, false].map(async side => ({
    relayId: 'A',
    ...await scanResource(t => ({ los: (t < 50000) === side }), 0, 100000, { minSec: 60 })
  })))
  assert.deepEqual(report(short).windows, [])
}

// T10。交集和差集按去重、裁剪后的区间计算，外部窗口不改变预测。
{
  const x = compareWindows([w(10, 40)], [w(25, 55), w(25, 55)], 0, 100000)
  assert.deepEqual([x.intersectionSec, x.onlyPredictedSec, x.onlyExternalSec, x.ratio], [15, 15, 15, .5])
  const partial = compareWindows(x.predicted, x.external, 0, 100000, [w(50, 60)])
  assert.equal(partial.onlyExternalSec, 10)
  assert.equal(partial.unresolvedSec, 5)
}

// ISS 根数取自 modelAttPointing.test.mjs。两条路径共享同一传播模型与物理输入。
// 事件路径用 posAtMs 与 shellProj 二次方程；密采样用 posAt(Date) 与归一椭球最近点。
const L1 = '1 25544U 98067A   26230.54791667  .00016717  00000-0  10270-3 0  9004'
const L2 = '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391 56354'
const t0 = Date.UTC(2026, 7, 18, 12)
const sources = [100, -140, -20].map(lon => geodeticToEcef(lon, 0, 35786))
const paths = []
for (const S of sources) {
  const iss = sat.twoline2satrec(L1, L2)
  const result = await scanResource(t => {
    const jd = t / 86400000 + 2440587.5
    const pos = posAtMs(iss, t, jd).position
    const { x, y, z } = sat.eciToEcf(pos, sat.gstime(jd))
    return { los: !losBlocked(S, [x, y, z]) }
  }, t0, t0 + day)
  paths.push({ relayId: 'ABC'[paths.length], ...result })
}
const dense = sources.map(() => ({ visible: 0, double: 0, gap: 0, longest: 0 }))
const iss = sat.twoline2satrec(L1, L2)
for (let second = 0; second < 86400; second++) {
  const date = new Date(t0 + ms(second))
  const { x, y, z } = sat.eciToEcf(posAt(iss, date).position, sat.gstime(date))
  let n = 0
  for (const [i, S] of sources.entries()) {
    const u = S[0] / A, v = S[1] / A
    const dx = x / A - u, dy = y / A - v, dz = z / B
    const f = Math.max(0, Math.min(1, -(u * dx + v * dy) / (dx * dx + dy * dy + dz * dz)))
    if (Math.hypot(u + f * dx, v + f * dy, f * dz) >= 1) n++
    const s = dense[i]
    if (n) { s.visible++; s.gap = 0 } else { s.gap++; s.longest = Math.max(s.longest, s.gap) }
    if (n >= 2) s.double++
  }
}
const refs = [[57.788, 0, 2535], [90.332, 23.696, 969], [100, 71.065, 0]]
const resources = sources.map((r, i) => {
  const id = 'ABC'[i]
  return { id, relayId: id, relay: { id, entry: { rec: { __fix: { r } } } } }
})
for (const [i, d] of dense.entries()) {
  const plan = { ...defaults(), startMs: t0, endMs: t0 + day, resourceIds: resources.slice(0, i + 1).map(r => r.id), targetIds: ['ISS'] }
  const snapshot = await runAnalysis({ plan, resources, catalog: [{ id: 'ISS', entry: { rec: iss } }] })
  const live = snapshot.users[0].stats
  const production = [live.ratio * 100, live.doubleRatio * 100, live.longestGapSec]
  assert.equal(live.unknownSec, 0)
  const s = aggregate(paths.slice(0, i + 1), t0, t0 + day).stats
  const event = [s.ratio * 100, s.doubleRatio * 100, s.longestGapSec]
  const reference = [d.visible / 864, d.double / 864, d.longest]
  console.log('ABC'.slice(0, i + 1), '应用采样数', snapshot.samples, '应用', production, '二次方程', event, '独立 1s', reference)
  for (let k = 0; k < 3; k++) {
    near(production[k], reference[k], k === 2 ? 2 : .05)
    near(production[k], refs[i][k], k === 2 ? 2 : .05)
    near(event[k], reference[k], k === 2 ? 2 : .05)
    near(event[k], refs[i][k], k === 2 ? 2 : .05)
  }
}
console.log('联合分析 T01–04、T07、T09、T10、ISS 数值对拍通过')
