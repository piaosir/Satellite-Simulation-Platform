// 多历元合并必须与逐段独立扫描一致。node packages/core/test/ciNgsoEpochs.test.mjs
import assert from 'node:assert/strict'
import ci from '../utils/interference/ciNgso.js'
import ephem from '../utils/ephemInterp.js'
import createInterference from '../../../electron/services/interference.js'

const near = (a, b) => assert.ok(Number.isFinite(a) && Math.abs(a - b) < 1e-10, `${a} ≠ ${b}`)
const finish = run => {
  while (run.stepBatch(127) < run.T) {}
  return run.finalize()
}
const svc = createInterference()
const epoch = '2026-12-15T00:00:00Z'
const startMs = Date.parse(epoch)
const rx = { freqGHz: 12.5, diameterM: 4.5, efficiency: 0.65 }
const walker = (name, altKm, incl, n) => svc.resolveSats({
  source: 'walker', name, epoch, altKm, incl, planes: n, perPlane: n, phase: 1
}).sats
const epochs = ci.makeEpochs(startMs, 7 * 86400e3, 8, 66)
const opt = {
  station: { lat: 39.9042, lon: 116.4074, alt: 0, heightReference: 'msl' }, rx,
  wanted: { sats: walker('W', 1200, 53, 6), eirpDbW: 50, bandwidthHz: 36e6, polarization: 'H' },
  interferers: [{ id: 'i', sats: walker('I', 1300, 60, 5), eirpDensityDbWPerHz: -48, polarization: 'H' }],
  startMs, horizonSec: 1800, stepSec: 5, minElevDeg: 10, noise: { tSysK: 150 },
  satPattern: { mode: 'gaussian', pointing: 'nadir', beamwidth3dBDeg: 20, sidelobeFloorDb: -30, coFreqFactor: 1 },
  convergePct: 1, convergeTolDb: 0.2, epochSpanDays: 7, epochs, seed: 66
}
const scan = options => finish(ci.createNgsoCiMultiRun(options))
const multi = ci.createNgsoCiMultiRun(opt)
// 交错推进，其他扫描的建表、粗扫、细化均不能算到本次传播次数里。
multi.stepBatch(1)
const single = epochs.map(startMs => {
  const run = ci.createNgsoCiRun({ ...opt, startMs })
  run.stepBatch(run.T)
  const raw = run.collect()
  const result = run.finalize()
  for (const key of ['farSharePct', 'farShareNoPatternPct', 'satPatternReductionDb', 'perf']) {
    assert.deepEqual(raw[key], result[key])
  }
  return result
})
const result = finish(multi)
const base = scan({ ...opt, satPattern: { mode: 'none', coFreqFactor: 1 } })
const sum = fn => single.reduce((v, x) => v + fn(x), 0)
const mean = fn => sum(fn) / single.length
const power = x => 10 ** (x.perGroup[0].iAggDbW / 10)
const basePower = x => power(x) * 10 ** (x.satPatternReductionDb / 10)
const share = (weight, field) => sum(x => weight(x) * x[field]) / sum(weight)
assert.equal(result.samples, 2862)
assert.equal(result.samples, sum(x => x.samples))
assert.equal(result.noServingSamples, sum(x => x.noServingSamples))
near(result.satPatternReductionDb, base.perGroup[0].iAggDbW - result.perGroup[0].iAggDbW)
assert.ok(single[0].satPatternReductionDb > 25 && result.satPatternReductionDb < 6)
near(result.farSharePct, share(power, 'farSharePct'))
near(result.farShareNoPatternPct, share(basePower, 'farShareNoPatternPct'))
near(result.farShareNoPatternPct, base.farSharePct)
assert.equal(result.perf.totalPropagations, sum(x => x.perf.totalPropagations))
assert.equal(result.perf.screenPropagations, sum(x => x.perf.screenPropagations))
near(result.perf.screenKeptPct, mean(x => x.perf.screenKeptPct))
near(result.groups[0].keptPct, mean(x => x.groups[0].keptPct))
for (const key of ['screenKeptPct', 'screenPropagations']) assert.equal(multi.perf[key], result.perf[key])

const stats = result.epochStats
assert.deepEqual(stats.perEpoch, single.map(x => x.percentiles[1]))
const avg = mean(x => x.percentiles[1])
near(stats.ciWidthDb, 2 * 1.96 * Math.sqrt(mean(x => (x.percentiles[1] - avg) ** 2) / (epochs.length - 1)))
assert.equal(stats.firstBelowTolEpoch, 2)
assert.ok(stats.ciWidthDb > 11)
assert.equal(stats.converged, false)
assert.equal(stats.convergedAtEpoch, null)
assert.throws(() => ci.createNgsoCiMultiRun({ ...opt, convergePct: 101 }), /分位/)
assert.throws(() => ci.createNgsoCiMultiRun({ ...opt, convergeTolDb: Infinity }), /容差/)

// 同轨同相的另一星座保证发生穿越。细化要计入传播次数，但不能改变等权的功率样本池。
const aligned = {
  ...opt, epochs: epochs.slice(0, 2), horizonSec: 100,
  interferers: [{ ...opt.interferers[0], sats: opt.wanted.sats }]
}
const refined = scan(aligned)
const pieces = aligned.epochs.map(startMs => finish(ci.createNgsoCiRun({ ...aligned, startMs })))
assert.ok(refined.inlineRefined && pieces.every(x => x.inlineCount > 0))
assert.deepEqual(refined.inlineEvents, pieces.flatMap(x => x.inlineEvents))
assert.equal(refined.perf.totalPropagations, pieces[0].perf.totalPropagations + pieces[1].perf.totalPropagations)
const partial = ci.createNgsoCiRun({ ...aligned, startMs: aligned.epochs[0] })
partial.stepBatch(10)
partial.collect()
partial.stepBatch(partial.T)
const raw = partial.collect()
assert.ok(raw.refined.refinedSamples > 0)
assert.deepEqual(partial.finalize().perf, raw.perf)
near(raw.farSharePct, pieces[0].farSharePct)
near(raw.satPatternReductionDb, pieces[0].satPatternReductionDb)

// 三个粗步样本覆盖一段。地固定点星没有轨道平均运动，必走粗步事件路径。
const starts = Array.from({ length: 8 }, (_, i) => startMs + i * 600e3)
function fixed(xByEpoch) {
  const t = xByEpoch.flatMap((_, k) => [starts[k], starts[k] + 10e3, starts[k] + 20e3])
  const p = xByEpoch.flatMap(x => [0, 1, 2].flatMap(i => [Array.isArray(x) ? x[i] : x, 0, 0]))
  return [{ rec: ephem.buildTable({ frame: 'FIXED', t, p }) }]
}
const w = 42164, i = 41500
const fixedScan = (xs, ws = xs.map(() => w), extra = {}) => scan({
  station: { lat: 0, lon: 0, alt: 0 }, rx, epochs: starts.slice(0, xs.length),
  wanted: { sats: fixed(ws), eirpDensityDbWPerHz: -40 },
  interferers: [{ id: 'i', sats: fixed(xs), eirpDensityDbWPerHz: -48 }],
  horizonSec: 20, stepSec: 10, convergePct: 50, convergeTolDb: 0.2, ...extra
})
const coarse = fixedScan([i, i, -i])
assert.equal(coarse.inlineRefined, false)
assert.deepEqual(coarse.inlineEvents.map(x => [x.startMs, x.durationSec]), [[starts[0], 30], [starts[1], 30]])
assert.equal(coarse.perf.totalPropagations, 18)
assert.equal(coarse.noInterfererSamples, 3)
assert.equal(coarse.epochStats.perEpoch[2], Infinity)
assert.equal(fixedScan([-i, i]).farSharePct, 0)
assert.equal(fixedScan([-i, -i]).satPatternReductionDb, null)

// +∞、无服务星、单历元样本不足均不能借用前两段的窄区间。
const missing = fixedScan([i, i, i], [w, w, -w])
const short = fixedScan([i, i, i], [w, w, [w, -w, -w]])
assert.equal(short.epochStats.perEpoch[2], null)
assert.equal(missing.epochStats.sampledEpochCount, 2)
for (const { epochStats: s } of [coarse, missing, short]) {
  assert.equal(s.firstBelowTolEpoch, 2)
  assert.equal(s.ciWidthDb, null)
  assert.equal(s.converged, false)
  assert.equal(s.convergedAtEpoch, null)
}
const sparse = fixedScan(starts.map(() => i), starts.map((_, k) => k ? -w : w))
assert.equal(sparse.epochStats.sampledEpochCount, 1)
assert.equal(sparse.epochStats.lowResolution, true)
assert.deepEqual(sparse.epochStats.ciP, {})

// 第三段单独增加 0.2 dB 自由空间损耗，95% 区间宽先越出容差再回落。
const distances = [i, i, 6378.137 + (i - 6378.137) * 10 ** (0.2 / 20), i]
const again = fixedScan(distances).epochStats
assert.ok(again.ciWidthTrail[2] > 0.2 && again.ciWidthDb < 0.2)
assert.equal(again.firstBelowTolEpoch, 2)
assert.equal(again.converged, true)
assert.equal(again.convergedAtEpoch, 4)
assert.equal(fixedScan(distances, undefined, { convergeTolDb: again.ciWidthDb }).epochStats.converged, false)
console.log('PASS  NGSO 多历元功率、远区、传播计数、粗步穿越、置信区间与收敛')
