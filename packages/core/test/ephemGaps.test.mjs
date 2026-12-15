// 第 4、5 项：同一组不连续地固星历，核对网格、逐站访问和 OEM 往返。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import formats from '../utils/ephemFormats.js'
import interp from '../utils/ephemInterp.js'
import normalize from '../utils/ephemNormalize.js'
import geometry from '../utils/ngsoGeometry.js'
import createExport from '../../../electron/services/ephemExport.js'
import { tableFrom } from '../../../src/viz/constellation/ephemTable.js'
import { setOverlays } from '../../../src/viz/constellation/satPos.js'
import { createCoverageRun } from '../../../src/viz/vis/coverageGrid.js'
import { accessWindows, timeCoverage } from '../../../src/viz/vis/visibility.js'

const now = new Date('2026-01-01T00:00:00Z')
const ms = s => +now + s * 1000
const times = { now, ccNow: new Date(ms(60)) }
const grid = { cells: [{ lat: 0, lon: 0 }], step: 1 }
function geo(arcs, x = 42164) {
  const t = arcs.flat().map(ms)
  return tableFrom(interp.buildTable({
    frame: 'FIXED', t, p: t.flatMap(() => [x, 0, 0]), v: t.flatMap(() => [0, 0, 0]),
    spans: arcs.map(a => a.map(ms)), interp: { method: 'hermite', samples: 2 }
  }))
}
function scan(entries, step = 600) {
  const run = createCoverageRun(entries, grid, times, { horizonSec: 1800, minElevDeg: 5, sampleSec: step, traceCells: [0] })
  while (run.ti < run.T) run.stepBatch(1)
  return run.finalize()
}
// 同刻双状态的内部顺延与源文件真的相差 1 ms，归一化后的时间列相同，访问结果必须不同。
for (const gapMs of [0, 1]) {
  const rows = [ms(0), ms(500), ms(500) + gapMs, ms(1800)].map((t, i) => ({
    ms: t, p: [42164, 0, 0], v: [0, 0, 0], cut: i === 2
  }))
  const r = normalize.normalizeRows(rows)
  const table = interp.buildTable({ ...r, frame: 'FIXED', boundaries: r.report.boundaries, interp: { method: 'hermite', samples: 2 } })
  const entries = [{ eph: tableFrom(table) }]
  const expected = gapMs ? [[0, 500], [500.001, 1800]] : [[0, 1800]]
  assert.deepEqual(scan(entries).trace[0], expected)
  const w = accessWindows(entries, grid.cells, times, 1800, 5)[0].windows
  assert.deepEqual(w.map(p => [p.startMs, p.endMs]), expected.map(s => s.map(ms)))
  const access = geometry.solveAccessWindows({ orbit: { type: 'ephem', table }, t0ISO: now.toISOString(), horizonHours: 0.5,
    station: { latDeg: 0, lonDeg: 0, minElevDeg: 5 } })
  assert.deepEqual(access.windows.map(p => [Date.parse(p.startISO), Date.parse(p.endISO)]), expected.map(s => s.map(ms)))
}
const a = [[0, 60], [540, 660], [1140, 1260], [1740, 1800]]
const b = [[60, 540], [660, 1140], [1260, 1740]]
for (const arcs of [a, b]) {
  const entries = [{ eph: geo(arcs) }]
  const station = timeCoverage(accessWindows(entries, grid.cells, times, 1800, 5), 30)
  for (const step of [600, 137, 60]) {
    const r = scan(entries, step)
    assert.deepEqual(r.trace[0], arcs)
    assert.equal(r.fom.count[0], arcs.length)
    assert.equal(r.fom.total[0], station.coveredMin)
    assert.equal(r.fom.percent[0], arcs === a ? 20 : 80)
    assert.equal(r.fom.revisit[0], station.maxGapMin)
  }
}
const union = scan([{ eph: geo(a) }, { eph: geo(b) }])
assert.deepEqual(union.trace[0], [[0, 1800]])
assert.equal(union.fom.nasset[0], 1)
assert.deepEqual(scan([{ eph: geo(b), _cc: true }]).trace[0], [[0, 480], [600, 1080], [1200, 1680]])
const hidden = geo([[0, 1800]], -42164)
hidden.satnum = 'GAP'
const short = [[80, 100], [150, 175]]
const ephem = (spans, x) => ({ type: 'ephem', table: geo(spans, x) })
const orbitB = ephem([[0, 1800]], 40000)
const spec = { orbitA: ephem(a), orbitB, t0ISO: now.toISOString(), horizonHours: 0.5 }
const isl = geometry.solveIslWorstCase(spec)
assert.equal(isl.visibility.totalWindows, 4)
assert.equal(isl.visibility.visibleMinutes, 6)
assert.equal(isl.visibility.visibleFrac, 0.2)
for (const [orbit, fraction] of [[spec.orbitA, 0.2], [{ type: 'circular', altKm: 550, inclDeg: 53 }, 1]]) {
  const same = geometry.solveIslWorstCase({ ...spec, orbitA: orbit, orbitB: orbit })
  assert.equal(same.feasible, false)
  assert.match(same.reason, /重合/)
  assert.equal(same.visibility.visibleFrac, fraction)
}
const series = geometry.sampleIslRangeSeries(spec)
assert.equal(series.stats.visibleFrac, isl.visibility.visibleFrac)
assert.equal(series.samples.filter(p => p.cut).length, 3)
assert.match(geometry.solveIslWorstCase({ ...spec, orbitB: ephem(b, 40000) }).reason, /不重叠/)
const es = { latDeg: 0, lonDeg: 0, minElevDeg: 5 }
const separated = [[0, 60], [60.4, 1800]]
const pair = geometry.solveMutualWorstCase({ ...spec, tx: es, rx: es, orbit: ephem(separated) })
const win = pair.search.mutualWindow
assert.ok(separated.some(([s, e]) => Date.parse(win.startISO) === ms(s) && Date.parse(win.endISO) === ms(e)))
setOverlays(new Map([['GAP', [geo(short)]]]))
try {
  assert.deepEqual(scan([{ eph: hidden }]).trace[0], short)
} finally { setOverlays(null) }

const dir = mkdtempSync(join(tmpdir(), 'ephem-gaps-'))
try {
  const item = { t: 'ephem', groupId: 'g', key: 'k', name: 'GEO', noradId: '803000' }
  async function roundTrip(tab, format, stepS, overlays = []) {
    const service = createExport({ customSats: {
      ephemLookup: () => tab, overlayTables: () => overlays, list: () => ({ groups: [{ id: 'g', sats: [item] }] })
    } })
    const file = join(dir, format + '.oem')
    const result = await service.run({ items: [item], sampling: 'grid', format, frame: 'FIXED', fromMs: ms(0), toMs: ms(1800), stepS }, { file })
    assert.ok(result.ok, result.error)
    const parsed = formats.parseEphemeris(readFileSync(file, 'utf8'))
    assert.deepEqual(parsed.errors, [])
    return parsed.sats[0]
  }
  for (const [stepS, arcs] of [[60, [[0, 20], [40, 120]]], [600, a], [600, b], [600, short]]) {
    const tab = geo(arcs)
    for (const format of ['ccsds-oem-kvn', 'ccsds-oem-xml']) {
      const sat = await roundTrip(tab, format, stepS)
      assert.deepEqual(sat.spans, arcs.map(a => a.map(ms)))
      const back = interp.buildTable(sat)
      for (let i = 0; i < sat.t.length; i++) {
        const ref = interp.evalTable(tab, sat.t[i])
        assert.ok(ref)
        assert.ok(Math.hypot(back.p[3*i] - ref.x, back.p[3*i+1] - ref.y, back.p[3*i+2] - ref.z) < 2e-9)
      }
      for (let i = 0; i <= 1800; i++) assert.equal(!!interp.evalTable(back, ms(i)), !!interp.evalTable(tab, ms(i)))
    }
  }

  // 一个粗步里三层取位源反复切换。优先表结束后应恢复次优表，最后才回本体。
  const base = geo([[0, 120]], -42164)
  base.satnum = 'GAP'
  const older = geo([[20, 100]]), newer = geo([[35, 45], [70, 80]], -41000)
  const overlays = [newer, older]
  setOverlays(new Map([['GAP', overlays]]))
  try {
    assert.deepEqual(scan([{ eph: base }]).trace[0], [[20, 35], [45, 70], [80, 100]])
  } finally { setOverlays(null) }
  const cuts = [0, 20, 35, 45, 70, 80, 100, 120].map(ms)
  const sources = [base, older, newer, older, newer, older, base]
  for (const format of ['ccsds-oem-kvn', 'ccsds-oem-xml']) {
    const sat = await roundTrip(base, format, 600, overlays)
    // 同刻双状态写出时使用同一物理时刻换帧，读回仅把时间索引错开。
    const firstOverlayY = sat.p[3 * sat.t.indexOf(cuts[1] + 1) + 1]
    assert.ok(Math.abs(firstOverlayY) < 2e-9, '地固系段首点随人为顺延偏移了 ' + firstOverlayY + ' km')
    assert.deepEqual(sat.meta.boundaries, cuts.slice(1, -1))
    const back = interp.buildTable(sat)
    for (const [i, source] of sources.entries()) {
      assert.deepEqual(sat.spans[i], [cuts[i] + (i ? 1 : 0), cuts[i + 1]])
      for (const side of [0, 1]) {
        const ref = interp.evalTable(source, cuts[i + side])
        const actual = interp.evalTable(back, sat.spans[i][side])
        assert.ok(Math.hypot(actual.x - ref.x, actual.y - ref.y, actual.z - ref.z) < 2e-9)
      }
    }
    const again = await roundTrip(back, format, 600)
    assert.deepEqual(again.meta.boundaries, sat.meta.boundaries)
    // 独立记录的 1 ms 间隔不是同刻双状态。
    const gap = await roundTrip(geo([[0, 20], [20.001, 120]]), format, 600)
    assert.deepEqual(gap.meta.boundaries, [])
    assert.deepEqual(gap.spans, [[ms(0), ms(20)], [ms(20) + 1, ms(120)]])
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
console.log('ephemGaps: OK')
