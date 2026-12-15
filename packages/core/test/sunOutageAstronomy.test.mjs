// 站心太阳方向的离线独立快照。复现环境见 docs/research/sun-outage-acceptance/astronomy.md。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import astronomy from '../utils/sunAstronomy.js'

// 复用内核的 VSOP87 与时间函数，不向产品接口暴露其内部实现。
const file = createRequire(import.meta.url).resolve('../utils/sunOutageCalculator.js')
const m = { exports: {} }
const methods = new Function('require', 'module', 'exports', '__filename', '__dirname',
  readFileSync(file, 'utf8') + '\nreturn { solarPosition, gmst, deltaT }'
)(createRequire(file), m, m.exports, file, dirname(file))
const api = astronomy.createSunAstronomy(methods)
const { dayAt, direction, stats } = api
const DAY = 86400000
const arcsec = (a, b) => 2 * Math.asin(Math.hypot(...a.map((x, i) => x - b[i])) / 2) * 648000 / Math.PI

// Skyfield 1.53 + JPL DE440s + IERS finals2000A，WGS84 站地固坐标 km。
// 站点依次为北京、新加坡、悉尼、178°E、北纬 80°、8848 m 高站、赤道。
const cases = [
  [2026, 10, 9, 10800.555, [-2179.0908609578983, 4388.326881107298, 4069.8634977525053], [-0.6631073115044159, 0.7406006735080851, -0.10862474777303843]],
  [2024, 3, 20, 7200, [-1523.1410375805706, 6191.788413236189, 149.26173798222152], [-0.8817983264482474, 0.471626559013025, -0.0003167121781279333]],
  [2020, 9, 22, 4319.75, [-4646.057477032299, 2553.1358482217865, -3534.513557604669], [-0.9407473134372665, 0.3390902202479524, 0.0035092439015605545]],
  [2026, 9, 22, 86399.995, [-6374.251611271094, 222.59377119960052, 0], [-0.9994715534582842, 0.03250558686276528, 0.00002550277770888529]],
  [2016, 12, 31, 75000, [1007.2462295314368, 469.6866304782565, 6260.7247303323065], [-0.6117399853603369, -0.6877163906048039, -0.3909224429536319]],
  [1980, 6, 23, 42000, [303.2843907635846, 5636.420195367958, 2978.6993003872462], [0.9133219962374267, 0.0885516462232813, 0.3974940718300448]],
  [1995, 12, 31, 86399.999, [6378.137, 0, 0], [-0.9199340063654695, -0.01233295147011413, -0.3918792189443225]]
]
const stations = [[39.9042, 116.4074, 50], [1.35, 103.82, 0], [-33.87, 151.21, 55],
  [0, 178, 0], [80, 25, 1200], [27.98, 86.92, 8848], [0, 0, 0]]
const errors = cases.map(([y, month, d, sec, xyz, target], i) => {
  const ms = Date.UTC(y, month - 1, d)
  const day = dayAt(ms)
  assert.equal(day.eopSource, 'iers-observed')
  const out = []
  assert.strictEqual(direction(day, sec, xyz, out), out)
  assert.ok(Math.abs(Math.hypot(...out) - 1) < 1e-15)
  const topocentric = m.exports.sunTopocentricAt(ms + sec * 1000, ...stations[i])
  assert.ok(arcsec(out, topocentric) < 1e-7, '经纬高站心接口与 WGS84 站址换算不符')
  return arcsec(out, target)
})
console.log('站心方向与 DE440s 的偏差 (″)', errors.map(x => x.toFixed(4)))
assert.ok(Math.max(...errors) < 0.2, '站心方向误差超过 0.2″')

api.clear()
const march = Date.UTC(2024, 2, 20)
const a = dayAt(march), b = dayAt(march + DAY)
assert.equal(stats.solarPositions, 5)
assert.strictEqual(a.c, b.a)
assert.strictEqual(dayAt(march), a)
assert.equal(stats.solarPositions, 5)
assert.equal(a.utcToTT, 69.184)
assert.ok(Math.abs(a.dut1 + a.dut1Rate / 12 + 0.0091851417) < 0.000051)
assert.equal(a.diam, 0.53312 / a.R)
for (const station of [null, cases[1][4]]) {
  assert.ok(arcsec(direction(a, 86400, station, []), direction(b, 0, station, [])) < 1e-8)
}
api.clear()
assert.deepStrictEqual(a, dayAt(march))

const lastLeapDay = dayAt(Date.UTC(2016, 11, 31))
const following = dayAt(Date.UTC(2017, 0, 1))
assert.equal(following.utcToTT - lastLeapDay.utcToTT, 1)
assert.ok(Math.abs(lastLeapDay.dut1Rate) < 0.002)
assert.ok(Math.abs(following.dut1 - lastLeapDay.dut1 - lastLeapDay.dut1Rate - 1) < 1e-12)
assert.equal(dayAt(Date.UTC(1972, 5, 30)).dut1Rate, 0)
const eop = createRequire(import.meta.url)('../data/sunEop.json')
assert.equal(dayAt((eop.predictedMjd - 40587) * DAY).eopSource, 'iers-predicted')
for (const y of [1900, 1920, 1950, 1965, 1972, 2030, 2200]) {
  const day = dayAt(Date.UTC(y, 6, 1))
  assert.equal(day.eopSource, 'model')
  assert.equal(day.dut1, 0)
  assert.ok(Number.isFinite(day.utcToTT))
  assert.ok(direction(day, 12345, null, []).every(Number.isFinite))
}

// 确认低成本预筛保留足够余量，包括两个至日、春分赤经跨零和未来模型区间。
for (const y of [1900, 1972, 2024, 2026, 2200]) {
  for (let ms = Date.UTC(y, 0, 1); ms < Date.UTC(y + 1, 0, 1); ms += DAY) {
    const coarse = astronomy.approximateDec(ms)
    const day = dayAt(ms)
    assert.ok(Math.max(coarse - day.decLo, day.decHi - coarse) < 0.25)
    for (let t = 0; t <= 86400; t += 3600) {
      const dec = Math.asin(direction(day, t, null, [])[2]) * 180 / Math.PI
      assert.ok(dec >= day.decLo && dec <= day.decHi)
    }
  }
}
console.log('日凌天文时标、闰秒、缓存及跨季赤纬预筛检查完成')
