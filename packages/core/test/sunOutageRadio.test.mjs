import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const radio = require('../utils/sunRadio.js')
const { calculateSunOutage } = require('../utils/sunOutageCalculator.js')
const { f107AtDay } = require('../utils/solarFluxPick.js')
const close = (a, b, tol = 1e-10) => assert.ok(Math.abs(a - b) < tol, a + ' vs ' + b)
const at = Date.UTC(2026, 2, 20)
const diam = 0.53312
const base = { freq: 12.5, diameter: 2.4, sysTemp: 150 }
const station = { ...base, lat: 39.9042, lon: 116.4074, satLon: 110.5, year: 2026, season: 'vernal' }
const model = extra => radio.createRadio({ ...base, ...extra }).modelAt(at, diam)
const k = radio.couplingAt

// 数值完整性，独立 ncx2 对照见 docs/research/sun-outage-acceptance/coupling.py。
for (const [freq, d] of [[3.95, 0.6], [12.5, 2.4], [19.45, 4.5], ...[9, 18, 34, 50].map(d => [40, d])]) {
  const width = 20.98547 / (freq * d)
  close(k(0, width, diam), -Math.expm1(-Math.LN2 * (diam / width) ** 2), 2e-15)
  let previous = 1
  for (let i = 0; i <= 5000; i++) {
    const v = k(i / 10000, width, diam)
    assert.ok(v >= 0 && v <= previous, [width, i, v, previous].join('/'))
    previous = v
  }
}
close(k(0, 1e6, diam) / (Math.LN2 * (diam / 1e6) ** 2), 1, 1e-12)
close(k(0.1, 1e-5, diam), 1)
close(k(diam / 2, 1e-5, diam), 0.5, 1e-5)
close(k(0.4, 1e-5, diam), 0)

// 只按解析轴上解验算馈线、额外传播损耗，以及天线端与接收机端是否等价。
const m0 = model({})
const onAxis = m0.Tb * (1 - Math.exp(-Math.LN2 * (diam / m0.thetaB) ** 2))
let last = Infinity
for (const feederLossDb of [0, 0.5, 1, 2]) {
  const L = 10 ** (feederLossDb / 10)
  const m = model({ feederLossDb })
  close(m.dTmax, onAxis / L)
  close(radio.degradationAt(0, m, 150), 10 * Math.log10(1 + onAxis / L / 150))
  const receiver = calculateSunOutage({ ...station, feederLossDb })
  const antenna = calculateSunOutage({ ...station, feederLossDb, noiseReference: 'antenna', sysTemp: 150 * L })
  close(receiver.totalExactSec, antenna.totalExactSec, 0.001)
  assert.ok(receiver.totalExactSec < last)
  last = receiver.totalExactSec
}
close(model({ propagationLossDb: 1.25, mainBeamEfficiency: 0.87 }).dTmax, onAxis * 0.87 / 10 ** 0.125)
const aperture = model({ apertureEfficiency: 0.55 })
const g = 0.55 * (Math.PI * 2.4 * 12.5 / 0.299792458) ** 2
const omega = Math.PI * (Math.PI * m0.thetaB / 180) ** 2 / (4 * Math.LN2)
close(aperture.dTmax / onAxis, g * omega / (4 * Math.PI))
// 附件 2 §3.5 取固定 0.48°，不随当日射电盘径变化。预筛与求根须共用同一门限。
for (const [beamwidthDeg, expected] of [[0.1, 0.29], [0.45, 0.465], [0.48, 0.48], [1.2, 0.84]]) {
  const geometry = radio.createRadio({ ...base, beamwidthDeg, criterion: 'geometric' })
  close(geometry.maxUpperDeg, expected)
  for (const disk of [0.52, 0.54]) {
    close(geometry.upperDeg(at, disk), expected)
    close(geometry.modelAt(at, disk).thetaTh, expected)
  }
}
// 绝对实测环带。对轴上球冠面积及偏轴球面环积分作独立复核。
const radialPattern = [{ outerDeg: 0.25, gainDbi: 48 }, { outerDeg: 0.5, gainDbi: 40 }]
const measured = model({ radialPattern })
const radians = Math.PI / 180
const cap = d => Math.sin(d * radians / 2) ** 2
const axisFraction = cap(0.25) * 10 ** 4.8 + (cap(diam / 2) - cap(0.25)) * 1e4
close(measured.dTmax, axisFraction * measured.Tb)
let ringSum = 0
const dr = 0.5 * radians / 50000
const d = 0.39 * radians
for (let i = 0; i < 50000; i++) {
  const r = dr * (i + 0.5)
  const x = (Math.cos(diam * radians / 2) - Math.cos(r) * Math.cos(d)) / (Math.sin(r) * Math.sin(d))
  const arc = 2 * Math.acos(Math.max(-1, Math.min(1, x)))
  ringSum += (i < 25000 ? 10 ** 4.8 : 1e4) * Math.sin(r) * arc * dr / (4 * Math.PI)
}
close(measured.measured.coupling(0.39, diam), ringSum, 1e-7)
close(radio.degradationAt(measured.thetaTh, measured, 150), 1, 1e-8)
const real = calculateSunOutage({ ...station, radialPattern })
assert.ok(real.eventCount > 0 && structuredClone(real).eventCount === real.eventCount)
assert.throws(() => model({ radialPattern, mainBeamEfficiency: 0.9 }), RangeError)
assert.throws(() => model({ radialPattern: [{ outerDeg: 1, gainDbi: 50 }] }), RangeError)
assert.throws(() => model({ radialPattern: [{ outerDeg: 0.1, gainDbi: 40 }, { outerDeg: 0.2, gainDbi: 41 }] }), RangeError)
for (const args of [{ sysTemp: NaN }, { freq: 0 }, { diameter: -1 }, { beamwidthDeg: -1 }, { beamwidthDeg: 181 },
  { noiseReference: 'unknown' }, { feederLossDb: -1 }, { propagationLossDb: Infinity }, { degThreshold: 0 },
  { criterion: 'service' }, { criterion: 'service', marginDb: 0 }, { noiseShare: 0 }, { noiseShare: 1.01 },
  { apertureEfficiency: 0.98 }, { apertureEfficiency: 0.6, mainBeamEfficiency: 0.9 }, { mainBeamEfficiency: 1.1 },
  { f107: -1 }, { solarTemp: '1xx' }]) assert.throws(() => model(args), RangeError)
const m = model({ criterion: 'service', marginDb: 2.7, noiseShare: 0.38 })
close(radio.serviceDegradationAt(m.thetaTh, m, 150), 2.7, 1e-8)
assert.ok(radio.degradationAt(m.thetaTh, m, 150) > 2.7)
assert.ok(m.thetaTh < m0.thetaTh)
assert.equal(model({ criterion: 'service', marginDb: 30 }).thetaTh, -1)

// 逐 UTC 日版本快照与来源，各层不允许跨日串值；月均观测覆盖后不再依赖滚动短报。
const snapshot = { fetchedAt: '2026-02-22T00:00:00Z', products: {
  daily30: { at: '2026-03-21T00:00:00Z', data: { '2026-03-20': 205 } },
  forecast45: { data: { '2026-03-20': 185, '2026-03-21': 190 } },
  monthly: { data: { '2026-01': 135 } },
  predicted: { data: { '2026-03': { f: 130, lo: 100, hi: 160 } } }
} }
const daily = f107AtDay(snapshot, at)
assert.equal(daily.source, 'daily')
assert.equal(daily.f107, 205)
assert.equal(daily.fetchedAt, snapshot.products.daily30.at)
assert.equal(f107AtDay(snapshot, at + 86400e3).source, 'forecast45')
assert.equal(f107AtDay(snapshot, '2026-01-21').source, 'monthly')
assert.equal(f107AtDay(snapshot, '2026-03-05').source, 'predicted')
assert.equal(f107AtDay(snapshot, '2028-03-05').source, 'predicted-tail')
assert.equal(f107AtDay(snapshot, '2035-03-05').source, 'default')
assert.equal(f107AtDay(null, at).f107, 120)
const data = { ...require('../../../resources/space-weather/solar-flux.json'),
  history: require('../../../resources/space-weather/solar-daily.json') }
assert.equal(f107AtDay(data, '2016-09-19').product, 'DRAO')
const r = calculateSunOutage({ ...station, fluxSnapshot: data })
assert.ok(new Set(r.dailyResults.map(d => d.f107)).size > 1)
for (const d of r.dailyResults) {
  const day = new Date(d.peakMs).toISOString().slice(0, 10)
  assert.equal(d.f107At, day)
  assert.equal(d.f107, f107AtDay(data, day).f107)
  const explicit = calculateSunOutage({ ...station, f107: d.f107 })
  close(explicit.dailyResults.find(t => t.date === day).durationExactSec, d.durationExactSec, 0.002)
}
const bounds = ['low', 'nominal', 'high'].map(fluxBound =>
  calculateSunOutage({ ...station, fluxBound, fluxSnapshot: snapshot }).totalExactSec)
assert.ok(bounds[0] < bounds[1] && bounds[1] < bounds[2])
const changed = structuredClone(snapshot)
changed.products.daily30.data['2026-03-20'] = 250
assert.equal(model({ fluxSnapshot: changed }).f107, 250)
assert.equal(model({ fluxSnapshot: snapshot }).f107, 205)
assert.equal(model({ fluxSnapshot: snapshot, f107: 77 }).f107, 77)
assert.equal(model({ fluxSnapshot: snapshot, solarTemp: 8000 }).Tb, 8000)
radio.clearRadioCache()
const cold = model({ fluxSnapshot: snapshot })
assert.equal(radio.radioStats.thresholds, 1)
assert.deepEqual(model({ fluxSnapshot: snapshot }), cold)
assert.equal(radio.radioStats.thresholds, 1)
model({ fluxSnapshot: changed })
assert.equal(radio.radioStats.thresholds, 2)
changed.products.daily30.at = '2026-03-22T00:00:00Z'
changed.products.daily30.data['2026-03-20'] = 201
assert.equal(model({ fluxSnapshot: changed }).f107, 201)
const svc = require('../../../electron/services/solarFlux.js')
assert.equal(svc.f107For('2026-03-20', null, { data: snapshot }).f107, 205)
assert.equal(svc.f107For('2026-03-20', null, { data: changed }).f107, 201)
assert.equal(svc.f107For('2016-09-19', null, { data }).product, 'DRAO')
console.log('PASS 日凌射电模型 · 35,007 点、温度参考面、业务余量、逐日流量与预测界限')
