// node docs/research/sun-outage-20261215/events.cjs [--dense] [--detail]
// 同模型事件搜索核查。沿用引擎的太阳方向、噪温与轨道源，独立计算几何、可见性和连续窗口。
// 毫秒是二分求根的分辨率。未与实站观测或独立太阳星历比较，不能据此推断绝对预报精度。
const { calculateSunOutage, sunEcefAt, sunNoiseTemp } = require('../../../packages/core/utils/sunOutageCalculator.js')
const { orbitSource } = require('../../../packages/core/utils/orbitSource.js')

const base = {
  lat: 39.9042, lon: 116.4074, satLon: 130.5, year: 2026, season: 'autumnal',
  diameter: 2.4, band: 'Ku', customFreq: 12.5, sysTemp: 150, degThreshold: 1, f107: 120
}
// sunOutageModes.test.mjs 的 9 月样例，倾角改为 5° / 6°，仅作合成测试。
const tilted = incl => ({
  type: 'omm', noradId: 44067, epoch: '2026-09-16T07:28:42.354912Z', meanMotion: 1.00269682,
  ecc: 0.00142053, incl, raan: 315.9550, argp: 106.5058, ma: 175.4334, mdot: -0.0000034
})
// 固定 resources/omm/csv_geo.csv.gz 的 ASIASTAR 快照，排除目录更新影响。
// 用同一组根数向前回推，仅检查引擎自身是否一致，未校核历史真实轨迹。
const asiaStar = {
  type: 'omm', noradId: 26107, epoch: '2026-11-26T04:01:09.014016Z', meanMotion: 1.00269139,
  ecc: 0.00050441, incl: 9.5046, raan: 56.4023, argp: 196.3912, ma: 337.602, mdot: -0.00000326
}
const rad = Math.PI / 180
const day = 86400000
const equinox = Date.parse('2026-09-23T00:00:00Z')
const dense = process.argv.includes('--dense')
const detail = process.argv.includes('--detail')
const coarseMs = dense ? 60000 : 120000
const fineMs = dense ? 1000 : 2000
const iso = t => new Date(t).toISOString()
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

function geometry(p) {
  const lat = p.lat * rad, lon = p.lon * rad
  const up = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)]
  const e2 = 0.00669437999014
  const n = 6378.137 / Math.sqrt(1 - e2 * up[2] ** 2)
  const station = [n * up[0], n * up[1], n * (1 - e2) * up[2]]
  const fixed = [42164.17 * Math.cos(p.satLon * rad), 42164.17 * Math.sin(p.satLon * rad), 0]
  const src = p.orbit && orbitSource(p.orbit)
  return t => {
    const sat = src ? src.posEcefKm(t) : fixed
    if (!sat) throw new Error('传播失败 ' + iso(t))
    const d = [sat[0] - station[0], sat[1] - station[1], sat[2] - station[2]]
    const length = Math.sqrt(dot(d, d))
    const sun = sunEcefAt(t)
    const separation = Math.acos(Math.min(1, Math.max(-1, dot(d, sun) / length))) / rad
    return { separation, satEl: Math.asin(dot(d, up) / length) / rad, sunSin: dot(sun, up) }
  }
}

// 整段 UTC 轴连续扫描。仅对本组用例在夹角 < 3°（Ku）或 < 9°（C）附近加密，
// 分别覆盖约 1° / 7.1° 门限，预留量大于这些轨道在 120 s 内的角位移。--dense 将两种步长都减半。
function reference(p, at, begin, finish) {
  const guard = p.band === 'C' ? 9 : 3
  const loss = (t, g) => sunNoiseTemp({
    utcMs: t, offAxisDeg: g.separation, diameterM: p.diameter,
    freqGHz: p.customFreq, sysTempK: p.sysTemp, f107: p.f107
  }).gtLossDb
  // 太阳沿用引擎的地平线口径。卫星按每一时刻的几何仰角判断。
  const inside = (t, g = at(t)) => g.satEl > 0 && g.sunSin > -0.005 &&
    g.separation < guard && loss(t, g) > p.degThreshold
  const windows = []
  let start = null, previous = begin
  if (inside(begin) || inside(finish)) throw new Error('参考区间两端须在窗口外')
  for (let t = begin; t <= finish;) {
    const g = at(t)
    const active = start !== null
    if (inside(t, g) !== active) {
      let a = previous, b = t
      while (b - a > 1) {
        const m = Math.floor((a + b) / 2)
        if (inside(m) === active) a = m
        else b = m
      }
      if (!active) start = b
      else {
        // 起止均取窗口内侧的整毫秒。短窗内按最小夹角求峰值。
        let l = start, h = a
        while (h - l > 3) {
          const u = Math.floor((2 * l + h) / 3), v = Math.floor((l + 2 * h) / 3)
          if (at(u).separation < at(v).separation) h = v
          else l = u
        }
        const peak = Math.round((l + h) / 2), best = at(peak)
        windows.push({ start: iso(start), end: iso(a), durationSec: (a - start) / 1000,
          peak: iso(peak), peakSatEl: best.satEl, peakDb: loss(peak, best) })
        start = null
      }
    }
    previous = t
    t += g.separation < guard ? fineMs : coarseMs
  }
  if (start !== null) throw new Error('参考窗口未闭合')
  return windows
}

const sum = rows => Number(rows.reduce((s, d) => s + d.durationSec, 0).toFixed(3))
const longest = rows => rows.reduce((x, y) => !x || y.durationSec > x.durationSec ? y : x, null)
function compare(name, overrides, days = 30, onlyDate = null) {
  const p = { ...base, ...overrides }
  const at = geometry(p)
  const r = calculateSunOutage(p)
  const begin = onlyDate ? Date.parse(onlyDate) : equinox - days * day
  const finish = onlyDate ? begin + day : equinox + (days + 1) * day
  const rows = (r.dailyResults || []).filter(d => !onlyDate || d.date === onlyDate)
  const peakEl = rows.map(d => at(Date.parse(d.date + 'T' + d.peakTimeUTC + 'Z')).satEl)
  const windows = reference(p, at, begin, finish)
  return { name, referenceStart: iso(begin), referenceEndExclusive: iso(finish),
    engine: r.error ? { error: r.message, satEl: r.satEl } : {
      records: rows.length, totalSec: sum(rows), longestSec: longest(rows)?.durationSec ?? 0,
      first: rows[0]?.date, last: rows.at(-1)?.date, satEl: r.satEl,
      belowHorizonPeaks: peakEl.filter(x => x < 0).length, rows: detail ? rows : undefined
    },
    reference: { events: windows.length, totalSec: sum(windows), first: windows[0]?.start,
      last: windows.at(-1)?.end, longest: longest(windows), windows: detail ? windows : undefined }
  }
}

console.log(JSON.stringify({ base, coarseMs, fineMs, results: [
  compare('北京定轨', {}),
  compare('跨 UTC 零时', { lat: 0, lon: 178, satLon: 178 }),
  compare('北京 C 频段', { band: 'C', customFreq: 3.95, sysTemp: 65, diameter: 0.6 }, 67),
  compare('合成倾角 5°', { orbit: tilted(5) }, 45),
  compare('合成倾角 6°', { orbit: tilted(6) }, 45),
  compare('擦边单日', { lat: 42.2059 }, 30, '2026-10-07'),
  compare('分点正午在地平线下', { orbit: asiaStar, lat: 41.0082, lon: 28.9784 }),
  compare('事件期间在地平线下', { orbit: asiaStar, lat: -5, lon: -179.5 })
] }, null, 2))
