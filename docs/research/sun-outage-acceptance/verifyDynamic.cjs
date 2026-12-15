// 同一根数、同一站心太阳方向及均匀盘模型，全年直接传播校验轨迹插值和搜索。
// 不以引擎返回的日期或角距选择对拍范围。--dense 将两档步长各减半。
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const vendor = require.resolve('../../../packages/core/vendor/satellite.js')
// 与直接传 Date 比较，分开保存 JD 的日和小数部分，消除大数相减引起的
// 约 40 微秒时间量化。极值处斜率为零，微小位置跳变也会移动最小值。
const { sgp4, gstime, eciToEcf } = new Function('module',
  readFileSync(vendor, 'utf8') + '\nreturn {sgp4,gstime,eciToEcf}')({})
const { sunTopocentricAt, sunNoiseTemp, calculateSunOutageSeasons } = require('../../../packages/core/utils/sunOutageCalculator.js')
const { orbitSource } = require('../../../packages/core/utils/orbitSource.js')
const { trackFor } = require('../../../packages/core/utils/sunWindows.js')
const start = Date.UTC(2026, 0, 1), end = Date.UTC(2027, 0, 1)
const dense = process.argv.includes('--dense')
const coarse = dense ? 30000 : 60000, fine = dense ? 500 : 1000
const RAD = Math.PI / 180
const base = { year: 2026, lat: 39.9042, lon: 116.4074, diameter: 2.4, customFreq: 12.5,
  sysTemp: 150, degThreshold: 1, f107: 120 }
const synthetic = (incl, ecc = 0.00142053) => ({
  type: 'omm', noradId: 44067, epoch: '2026-09-16T07:28:42.354912Z', meanMotion: 1.00269682,
  ecc, incl, raan: 315.9550, argp: 106.5058, ma: 175.4334, mdot: -0.0000034
})
const asia = {
  type: 'omm', noradId: 26107, epoch: '2026-11-26T04:01:09.014016Z', meanMotion: 1.00269139,
  ecc: 0.00050441, incl: 9.5046, raan: 56.4023, argp: 196.3912, ma: 337.602, mdot: -0.00000326
}
const cases = [
  ...[0.0493, 5, 6, 15, 55].map(incl => ({ orbit: synthetic(incl) })),
  { orbit: synthetic(55, 0.25) }, { orbit: synthetic(10, 0.45) },
  { orbit: asia, lat: 41.0082, lon: 28.9784 },
  { orbit: asia, lat: -5, lon: -179.5 }
]

function reference(p, src) {
  const rec = src.arcs(start, end)[0].source
  function continuous(ms) {
    const days = Math.floor(ms / 86400000)
    const jd = 2440587.5 + days
    const u = (ms - days * 86400000) / 86400000
    const pos = sgp4(rec, (jd - rec.jdsatepoch + u) * 1440).position
    const ecef = eciToEcf(pos, gstime(jd) + 360.98564736629 * RAD * u)
    return [ecef.x, ecef.y, ecef.z]
  }
  const lat = p.lat * RAD, lon = p.lon * RAD
  const nx = Math.cos(lat) * Math.cos(lon), ny = Math.cos(lat) * Math.sin(lon), nz = Math.sin(lat)
  const e2 = 0.00669437999014, n = 6378.137 / Math.sqrt(1 - e2 * nz * nz)
  const station = [nx * n, ny * n, nz * (1 - e2) * n]
  function sample(ms, grid = false) {
    const sat = grid ? src.posEcefKm(ms) : continuous(ms)
    const x = sat[0] - station[0], y = sat[1] - station[1], z = sat[2] - station[2]
    const s = sunTopocentricAt(ms, p.lat, p.lon)
    const cos = (x * s[0] + y * s[1] + z * s[2]) / Math.hypot(x, y, z)
    const sep = Math.acos(Math.min(1, Math.max(-1, cos))) / RAD
    // 仅限本批 Ku 参数，门限角 < 1.1°。可见性按逐时卫星仰角与原太阳中心界取交。
    const visible = x * nx + y * ny + z * nz > 0 && nx * s[0] + ny * s[1] + nz * s[2] > -0.005
    const db = sep < 1.2 && visible ? sunNoiseTemp({ utcMs: ms, diameterM: p.diameter,
      freqGHz: p.customFreq, sysTempK: p.sysTemp, f107: p.f107, offAxisDeg: sep }).gtLossDb : 0
    return { ms, sep, db, inside: db > p.degThreshold }
  }
  function boundary(a, b) {
    while (b.ms - a.ms > 1) {
      const mid = sample(Math.floor((a.ms + b.ms) / 2))
      if (mid.inside === a.inside) a = mid
      else b = mid
    }
    return (a.ms + b.ms) / 2
  }
  function closest(left, right, grid = false) {
    while (right - left > 6) {
      const h = Math.floor((right - left) / 3)
      if (sample(left + h, grid).sep < sample(right - h, grid).sep) right -= h
      else left += h
    }
    let best = sample(left, grid)
    for (let t = left + 1; t <= right; t++) {
      const y = sample(t, grid)
      if (y.sep < best.sep) best = y
    }
    return best
  }
  const rows = []
  function append(first, last) {
    const peak = closest(Math.ceil(first), Math.floor(last))
    const grid = closest(Math.ceil(first), Math.floor(last), true)
    rows.push({ startMs: first, endMs: last, peakMs: peak.ms, peakCNdegExact: peak.db, gridMs: grid.ms })
  }
  let a = sample(start), b = a, first
  assert.ok(!a.inside)
  while (b.ms < end) {
    const c = sample(Math.min(end, b.ms + (b.sep < 3 ? fine : coarse)))
    if (!b.inside && c.inside) first = boundary(b, c)
    else if (b.inside && !c.inside) append(first, boundary(b, c))
    else if (!a.inside && !b.inside && !c.inside && b.sep < 1.2 && b.sep < a.sep && b.sep <= c.sep) {
      // 若全窗位于两个密采样点之间，在角距极小点向两边解根。
      const peak = closest(a.ms, c.ms)
      if (peak.inside) append(boundary(a, peak), boundary(peak, c))
    }
    a = b
    b = c
  }
  assert.ok(!b.inside)
  return rows
}

console.log('steps (ms)', coarse, fine)
for (const spec of cases) {
  const p = { ...base, ...spec }
  const src = orbitSource(p.orbit)
  const ref = reference(p, src)
  const seasons = calculateSunOutageSeasons(p)
  const rows = [...seasons.vernal.dailyResults, ...seasons.autumnal.dailyResults]
  const track = trackFor(src, {}, p.orbit)
  const [arc] = src.arcs(start, end)
  let positionM = 0
  for (const row of ref) {
    for (let i = 0; i <= 16; i++) {
      const t = Math.round(row.startMs + (row.endMs - row.startMs) * i / 16)
      const actual = track.at(t, arc, [])
      const expected = src.posEcefKm(t)
      positionM = Math.max(positionM, 1000 * Math.hypot(...expected.map((x, j) => actual[j] - x)))
    }
  }
  const dates = items => items.map(x => new Date(x.startMs).toISOString().slice(0, 10))
  assert.deepEqual(dates(rows), dates(ref), JSON.stringify(spec))
  const worst = (k, field = k) => Math.max(0, ...rows.map((r, i) => Math.abs(r[k] - ref[i][field])))
  const result = { lat: p.lat, incl: p.orbit.incl, ecc: p.orbit.ecc,
    spring: seasons.vernal.dailyResults.length, autumn: seasons.autumnal.dailyResults.length,
    startMs: worst('startMs'), peakMs: worst('peakMs'), endMs: worst('endMs'),
    peakDb: worst('peakCNdegExact'), positionM, dateGridPeakMs: worst('peakMs', 'gridMs') }
  console.log(JSON.stringify(result))
  if (Math.max(result.startMs, result.peakMs, result.endMs) > 10 || positionM > 1) process.exitCode = 1
}
