// 对照相同轨道经各文件格式读入后的真实日凌窗口，覆盖解析、建表、传播和定窗。
import assert from 'node:assert/strict'
import ommFormats from '../utils/ommFormats.js'
import ephemFormats from '../utils/ephemFormats.js'
import calc from '../utils/sunOutageCalculator.js'

const base = { year: 2026, season: 'autumnal', lat: 39.9042, lon: 116.4074,
  customFreq: 12.5, diameter: 2.4, sysTemp: 150, degThreshold: 1, f107: 120 }
function solve(input) {
  const r = calc.calculateSunOutage({ ...base, ...input })
  assert.equal(r.error, false, r.message)
  return r
}
function compareEvents(a, b, name) {
  assert.equal(a.length, b.length)
  let maxMs = 0
  for (const [i, event] of a.entries()) {
    const ref = b[i]
    for (const key of ['startMs', 'peakMs', 'endMs']) {
      const delta = Math.abs(event[key] - ref[key])
      maxMs = Math.max(maxMs, delta)
      // 两次独立定窗的毫秒级求根误差和 TLE 日期小数转毫秒的量化。
      assert.ok(delta < 5, name + ' ' + i + ' ' + key + ' Δ ' + delta + ' ms')
    }
    assert.ok(Math.abs(event.durationExactSec - ref.durationExactSec) < 0.005)
    assert.ok(Math.abs(event.peakCNdegExact - ref.peakCNdegExact) < 1e-5)
    assert.ok(Math.abs(event.peakSeparationExact - ref.peakSeparationExact) < 1e-6)
    assert.equal(event.date, ref.date)
    assert.equal(event.peakDate, ref.peakDate)
    assert.equal(event.endDate, ref.endDate)
  }
  console.log(name + ' · ' + a.length + ' events · max |Δt| ' + maxMs.toFixed(4) + ' ms')
}

// TLE 固定字段会压缩精度，故用同一份两行文本解析出的 OMM 作基准。
const seed = { noradId: '44067', epoch: '2026-09-16T07:28:42.354912', meanMotion: 1.00269682,
  ecc: 0.00142053, incl: 0.0493, raan: 315.955, argp: 106.5058, ma: 175.4334,
  mdot: -0.0000034, bstar: 0, mddot: 0 }
const text = ommFormats.serializeEphemeris([seed], 'tle')
const parsed = ommFormats.parseTleText(text)
assert.deepEqual(parsed.errors, [])
assert.deepEqual(parsed.warnings, [])
assert.equal(parsed.records.length, 1)
const { tleLines: [line1, line2], ...record } = parsed.records[0]
const tle = solve({ orbit: { type: 'tle', line1, line2 } })
const omm = solve({ orbit: { ...record, type: 'omm' } })
assert.equal(tle.status, 'ok')
assert.equal(omm.status, 'ok')
assert.equal(omm.eventCount, 5)
assert.equal(omm.model.epoch, '2026-09-16T07:28:42.354Z')
assert.ok(tle.dailyResults.every(d => d.orbitKind === 'sgp4' && d.epochAgeDays > 20 && d.epochAgeDays < 26))
compareEvents(tle.dailyResults, omm.dailyResults, 'TLE / OMM')

// 以地固定轨构造 21 个一分钟间隔的样本。短弧完整覆盖该日窗口，未覆盖其余日期。
const fixed = solve({ satLon: 130.5 })
const reference = fixed.dailyResults.filter(d => d.date === '2026-10-09')
assert.equal(reference.length, 1)
const center = Date.UTC(2026, 9, 9, 2, 58, 4)
const t = Array.from({ length: 21 }, (_, i) => center + (i - 10) * 60000)
const lon = 130.5 * Math.PI / 180
const xyz = [42164.17 * Math.cos(lon), 42164.17 * Math.sin(lon), 0]
const sat = { name: 'GSO', frame: 'FIXED', t, p: t.flatMap(() => xyz), v: t.flatMap(() => [0, 0, 0]) }
// SP3 只有读入接口。构造 UTC 标时、IGS20 坐标、定宽公里列的 SP3-c 文本。
const stamp = ms => new Date(ms).toISOString().slice(0, 19).replace(/[-T:]/g, ' ') + '.00000000'
const point = 'PC01' + [...xyz, 0].map(x => x.toFixed(6).padStart(14)).join('')
const sp3 = ['#cP' + stamp(t[0]) + '      21 ORBIT IGS20 FIT TEST', '## 0 0 60.00000000 0 0.0',
  '+    1   C01', '%c cc cc UTC', ...t.flatMap(ms => ['*  ' + stamp(ms), point]), 'EOF'].join('\n')
for (const format of ['stk-e', 'ccsds-oem-kvn', 'ccsds-oem-xml', 'sp3']) {
  const raw = format === 'sp3' ? sp3 : ephemFormats.serializeEphemeris([sat], format, { frame: 'FIXED', createdMs: t[0] })
  const data = ephemFormats.parseEphemeris(raw)
  assert.equal(data.format, format)
  assert.deepEqual(data.errors, [])
  assert.deepEqual(data.warnings, [])
  assert.equal(data.sats.length, 1)
  const samples = data.sats[0]
  assert.equal(samples.frame, 'FIXED')
  assert.deepEqual(Array.from(samples.t), t)
  const r = solve({ orbit: { type: 'ephem', samples } })
  assert.equal(r.status, 'partial')
  assert.equal(r.coverageDays, 1)
  assert.equal(r.partialDays, 1)
  assert.equal(r.eventCount, 1)
  assert.equal(r.dailyResults[0].orbitKind, 'ephem')
  assert.deepEqual(r.model.ephemSpan, { start: new Date(t[0]).toISOString(), end: new Date(t.at(-1)).toISOString() })
  compareEvents(r.dailyResults, reference, format + ' / slot')
}
