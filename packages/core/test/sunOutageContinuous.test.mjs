import assert from 'node:assert/strict'
import calc from '../utils/sunOutageCalculator.js'
import source from '../utils/orbitSource.js'
import { search } from '../utils/sunWindows.js'
import { createRadio, degradationAt } from '../utils/sunRadio.js'
import positions from '../utils/orbitPos.js'

const base = { year: 2026, season: 'autumnal', lat: 39.9042, lon: 116.4074, satLon: 130.5,
  customFreq: 12.5, diameter: 2.4, sysTemp: 150, degThreshold: 1, f107: 120 }
const solve = (params, ctx) => calc.calculateSunOutage({ ...base, ...params }, ctx)
const orbit = { type: 'omm', noradId: 44067, epoch: '2026-09-16T07:28:42.354912', meanMotion: 1.00269682,
  ecc: 0.00142053, incl: 0.0493, raan: 315.955, argp: 106.5058, ma: 175.4334, mdot: -0.0000034 }
const asia = { type: 'omm', noradId: 26107, epoch: '2026-11-26T04:01:09.014016Z', meanMotion: 1.00269139,
  ecc: 0.00050441, incl: 9.5046, raan: 56.4023, argp: 196.3912, ma: 337.602, mdot: -0.00000326 }
function check(r) {
  assert.equal(r.error, false, r.message)
  assert.equal(r.eventCount, r.dailyResults.length)
  assert.equal(r.totalExactSec, r.dailyResults.reduce((a, b) => a + b.durationExactSec, 0))
  let prev = -Infinity
  for (const w of r.dailyResults) {
    assert.ok(prev < w.startMs && w.startMs <= w.peakMs && w.peakMs <= w.endMs && w.startMs < w.endMs)
    assert.ok(w.satEl >= 0 && w.durationExactSec > 0)
    assert.equal(w.durationExactSec, (w.endMs - w.startMs) / 1000)
    prev = w.endMs
  }
  return r
}
const crossing = check(solve({ lat: 0, lon: 178, satLon: 178 }))
assert.equal(crossing.eventCount, 5)
assert.equal(crossing.dayCount, 6)
assert.ok(Math.abs(crossing.totalExactSec - 1960.5) < 1)
assert.ok(crossing.dailyResults.some(d => d.date !== d.endDate))
const wide = check(solve({ customFreq: 3.95, diameter: 0.6, sysTemp: 65 }))
assert.equal(wide.eventCount, 38)
assert.equal(wide.endDate, '2026-10-28')
const grazing = check(solve({ lat: 42.222 })).dailyResults.find(d => d.date === '2026-10-07')
assert.ok(grazing.durationExactSec > 0 && grazing.durationExactSec < 15)
assert.ok(grazing.peakCNdegExact > 1)
assert.ok(Math.abs(solve({ lat: 42.2059 }).dailyResults[0].durationExactSec - 29.7124) < 1)
const polar = check(solve({ lat: 70 }))
assert.ok(polar.eventCount > 0)
assert.ok(check(solve({ season: 'vernal', lat: -33, lon: 150 })).eventCount > 0)
// 固定 30° 角距窗，以便跨年、跨季的边界继续落在窗内。
const long = { lat: 0, lon: 180, satLon: 180, criterion: 'geometric', beamwidthDeg: 2 * 30 - 0.48 }
const both = calc.calculateSunOutageSeasons({ ...base, ...long })
const year = [...check(both.vernal).dailyResults, ...check(both.autumnal).dailyResults]
assert.equal(year.length, 365)
assert.equal(year.at(-1).endDate, '2027-01-01')
assert.ok(year.some(d => d.date === '2026-03-31' && d.endDate === '2026-04-01'))
assert.ok(year.at(-1).endMs < check(solve({ ...long, year: 2027, season: 'vernal' })).dailyResults[0].startMs)
for (const [incl, count] of [[5, 7], [6, 6], [15], [55]]) {
  const r = check(solve({ orbit: { ...orbit, incl } }))
  if (count) assert.equal(r.eventCount, count)
  assert.equal(r.scanDays, 184)
}
const rises = check(solve({ orbit: asia, lat: 41.0082, lon: 28.9784 }))
assert.ok(rises.satEl < 0)
assert.equal(rises.eventCount, 6)
const hidden = check(solve({ orbit: asia, lat: -5, lon: -179.5 }))
assert.equal(hidden.eventCount, 0)
assert.equal(hidden.status, 'no-event')
assert.equal(source.epochUTC(orbit.epoch), '2026-09-16T07:28:42.354Z')
assert.equal(source.epochUTC('2026-09-16T15:28:42.354+08:00'), source.epochUTC(orbit.epoch))
assert.ok(source.orbitSource({ ...orbit, type: 'elements', altKm: 35786, ecc: 0 }).posEcefKm(Date.UTC(2026, 9, 9)))
for (const bad of [{ lat: -91 }, { lon: 181 }, { satLon: NaN }, { year: 2026.5 }, { year: 2201 },
  { diameter: 0 }, { diameter: -0.1 }, { diameter: '' }, { lat: null }, { customFreq: 0 }, { customFreq: Infinity },
  { sysTemp: -1 }, { sysTemp: NaN }, { degThreshold: 0 }, { feederLossDb: -1 }, { f107: NaN },
  { orbit: { ...orbit, incl: 181 } }, { orbit: { ...orbit, epoch: '2026-02-30' } }, { orbit: { ...orbit, ecc: -1 } },
  { orbit: { ...orbit, meanMotion: Infinity } }, { orbit: { type: 'tle', line1: '1 ', line2: '2 ' } }]) {
  assert.equal(solve(bad).error, true, JSON.stringify(bad))
}
assert.notEqual(solve({ altitudeM: 5000 }).totalExactSec, solve({}).totalExactSec)
assert.notEqual(solve({ pointingElDeg: 0.2 }).peakRecord.peakMs, solve({}).peakRecord.peakMs)

// 两个同日有效弧段，只有部分日期覆盖，绝不能用插值跨越空隙。
const t0 = Date.UTC(2026, 9, 9, 2, 58, 4)
const lon = 130.5 * Math.PI / 180
const xyz = [42164.17 * Math.cos(lon), 42164.17 * Math.sin(lon), 0]
function table(gapMs) {
  const spans = [[t0 - 40000, t0], [t0 + gapMs, t0 + 50000]]
  const t = spans.flat()
  return { type: 'ephem', samples: { frame: 'Fixed', t, p: t.flatMap(() => xyz), spans } }
}
for (const gap of [1, 8000]) {
  const r = check(solve({ orbit: table(gap) }))
  assert.equal(r.status, 'partial')
  assert.equal(r.partialDays, 1)
  assert.equal(r.eventCount, 2)
  assert.equal(r.dayCount, 1)
  assert.equal(r.dailyResults[0].endMs, t0)
  assert.equal(r.dailyResults[1].startMs, t0 + gap)
  assert.equal(r.totalExactSec, 90 - gap / 1000)
}
assert.equal(solve({ orbit: table(1), season: 'vernal' }).status, 'no-ephemeris')
const ctx = { satTrack: new Map(), orbitSource: source.orbitSource(orbit) }
calc.clearSunCaches()
const cold = check(solve({ orbit }, ctx))
const count = calc.sunStats().propagations
assert.deepEqual(check(solve({ orbit }, ctx)), cold)
assert.equal(calc.sunStats().propagations, count)
assert.deepEqual(calc.calculateSunOutageSeasons({ ...base, orbit }, ctx).autumnal, cold)
positions.bumpOverlays()
assert.deepEqual(solve({ orbit }, ctx), cold)
assert.ok(calc.sunStats().propagations > count)
assert.ok(cold.dailyResults.every(w => w.epochAgeDays > 20 && w.epochAgeDays < 26))

// 保留原地心模型，以旧审查所用方向重放 6.823 s 样例，只替换事件求解策略。
{
  const lat = 42.2059 * Math.PI / 180, lon = base.lon * Math.PI / 180, slot = base.satLon * Math.PI / 180
  const up = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)]
  const e = 0.00669437999014, n = 6378.137 / Math.sqrt(1 - e * up[2] ** 2)
  const stn = [up[0] * n, up[1] * n, up[2] * n * (1 - e)]
  const v = [42164.17 * Math.cos(slot) - stn[0], 42164.17 * Math.sin(slot) - stn[1], -stn[2]]
  const fixed = v.map(x => x / Math.hypot(...v))
  const start = Date.UTC(2026, 9, 7)
  const astro = {
    dayAt(ms) {
      const s = calc.sunEcefAt(ms)
      return { ms, diam: calc.sunDiamDegAt(ms), decLo: -24, decHi: 24, ra0: Math.atan2(s[1], s[0]) * 180 / Math.PI }
    },
    direction: (day, sec, station, out) => calc.sunEcefAt(day.ms + sec * 1000, out)
  }
  const { records } = search({ start, end: start + 86400000, fixed, stn, up, astro, sysTemp: base.sysTemp,
    radio: createRadio(base), degradationAt })
  assert.equal(records.length, 1)
  assert.ok(Math.abs(records[0].endMs - records[0].startMs - 6823) < 6)
}

// 合成近地平线短弧，卫星在角距窗内升起或落下，边界须由仰角零点决定。
{
  const t = Date.UTC(2026, 8, 23, 5, 52, 35)
  for (const sign of [-1, 1]) {
    const src = {
      kind: 'ephem', span: { startMs: t - 40000, endMs: t + 40000 },
      summary: { periodMin: 1436.07, inclDeg: 1 },
      posEcefKm: ms => [6378.137 + sign * (ms - t) / 10000, 41678, 0]
    }
    const r = check(solve({ lat: 0, lon: 0, orbit: { type: 'ephem' } }, { orbitSource: src }))
    assert.equal(r.eventCount, 1)
    assert.ok(Math.abs(r.totalExactSec - 40) < 0.002)
    const d = r.peakRecord
    assert.ok(Math.abs((sign === 1 ? d.startMs : d.endMs) - t) < 2)
    assert.ok((d.peakMs - t) * sign > 0)
  }
}

// 两个升交点间断了整整一圈，不能据此推断周期。裸点列改写后须重新计算。
{
  const centers = [t0, t0 + 2 * 86164091]
  const spans = centers.map(c => [c - 600000, c + 600000])
  const t = centers.flatMap(c => Array.from({ length: 21 }, (_, i) => c + (i - 10) * 60000))
  const samples = { frame: 'Fixed', spans, t,
    p: t.flatMap((ms, i) => [xyz[0], xyz[1], 10 * Math.sin(2 * Math.PI * (ms - centers[Math.floor(i / 21)]) / 86164091)]) }
  const spec = { orbit: { type: 'ephem', samples } }, shared = { satTrack: new Map() }
  assert.ok(check(solve(spec, shared)).eventCount > 0)
  samples.p = t.flatMap(() => [0, 42164.17, 0])
  const changed = check(solve(spec, shared))
  assert.equal(changed.eventCount, 0)
  assert.deepEqual(changed, solve(spec))
}
{
  const t = [-1920, -1860, -1800, 1800, 1860, 1920].map(s => t0 + s * 1000)
  const samples = { t, p: t.flatMap(() => xyz), frame: 'Fixed' }
  assert.equal(check(solve({ orbit: { type: 'ephem', samples } })).eventCount, 0)
  samples.frame = 'BAD'
  assert.equal(solve({ orbit: { type: 'ephem', samples } }).error, true)
}
// 极区短暂日照落在角距窗内，最近接近点位于日出一侧。
{
  const r = check(solve({ lat: 75.72685266975299, lon: 0, satLon: 15, criterion: 'geometric', beamwidthDeg: 2 * 28 - 0.48 }))
  const w = r.dailyResults.find(d => d.date === '2026-11-01')
  assert.ok(w.peakMs - w.startMs < 10)
}
console.log('日凌连续 UTC、跨年、短窗、可见性、分段、参数校验和缓存一致性通过')
