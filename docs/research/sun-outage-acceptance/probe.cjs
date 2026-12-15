// 对照日内插值与直接逐点求 VSOP87，检查赤纬日历。文件不修改产品模块或其缓存。
const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { dirname } = require('node:path')
const { createSunAstronomy, approximateDec, earthSeries } = require('../../../packages/core/utils/sunAstronomy.js')
const file = require.resolve('../../../packages/core/utils/sunOutageCalculator.js')
const box = { exports: {} }
const methods = new Function('require', 'module', 'exports', '__filename', '__dirname',
  readFileSync(file, 'utf8') + '\nreturn { solarPosition, gmst, deltaT }'
)(createRequire(file), box, box.exports, file, dirname(file))
const { dayAt, direction, stats } = createSunAstronomy(methods)
const originalSeries = createSunAstronomy({ ...methods, solarPosition: jd => methods.solarPosition(jd) })
const DAY = 86400000, RAD = Math.PI / 180

function probe({ ms, station }) {
  return ms.map(t => {
    const d = Math.floor(t / DAY) * DAY, sec = (t - d) / 1000
    const day = dayAt(d)
    const topocentric = direction(day, sec, station, [])
    const noPole = { ...day, xp: 0, yp: 0, dxp: 0, dyp: 0 }
    const noPolarMotion = direction(noPole, sec, station, [])
    const interpolated = direction(noPole, sec, null, [])
    const u = sec / 86400, jd = d / DAY + 2440587.5 + u
    const s = methods.solarPosition(jd + day.utcToTT / 86400, earthSeries)
    const gast = methods.gmst(jd) + s.dpsi * Math.cos(s.eps0 * RAD)
      + 360.98564736629 * (day.dut1 + u * day.dut1Rate) / 86400
    const alpha = RAD * (s.ra - gast), delta = s.dec * RAD
    const direct = [Math.cos(alpha) * Math.cos(delta), Math.sin(alpha) * Math.cos(delta), Math.sin(delta)]
    const interpolationArcsec = Math.hypot(...direct.map((x, i) => x - interpolated[i])) * 3600 / RAD
    const legacyTerms = originalSeries.direction(originalSeries.dayAt(d), sec, station, [])
    return [topocentric, noPolarMotion, interpolationArcsec, legacyTerms]
  })
}

function benchmark() {
  const localRequire = createRequire(file)
  const load = new Function('require', 'module', 'exports', '__filename', '__dirname', readFileSync(file, 'utf8'))
  // 两个内存副本只切换地球级数。每轮清空日历与射电缓存，交替执行并取中位数。
  const engines = [true, false].map(short => {
    const m = { exports: {} }
    function imp(name) {
      const target = localRequire(name)
      if (!short || !name.endsWith('sunAstronomy.js')) return target
      return { ...target, createSunAstronomy: a => createSunAstronomy({ ...a, solarPosition: jd => a.solarPosition(jd) }) }
    }
    load(imp, m, m.exports, file, dirname(file))
    return m.exports
  })
  const base = { lat: 39.9042, lon: 116.4074, satLon: 130.5, year: 2026,
    diameter: 2.4, sysTemp: 150, customFreq: 12.5, f107: 120 }
  for (const p of [base, { ...base, customFreq: 3.95, diameter: 0.6, sysTemp: 65 }]) {
    const samples = [[], []]
    for (let r = 0; r < 81; r++) for (let i = 0; i < 2; i++) {
      const j = (i + r) % 2, engine = engines[j]
      engine.clearSunCaches()
      const t = performance.now()
      const result = engine.calculateSunOutageSeasons(p)
      const elapsed = performance.now() - t
      if (result.vernal.error || result.autumnal.error) throw Error('benchmark calculation failed')
      if (r >= 20) samples[j].push(elapsed)
    }
    console.log(p.customFreq, 'GHz, short / extended ms', samples.map(s => s.sort((a, b) => a - b)[30]))
  }
}

// 独立执行时遍历完整年份范围，核查廉价赤纬预筛包络。
if (require.main === module) {
  benchmark()
  let margin = Infinity, worst = 0, date = null
  for (let ms = Date.UTC(1900, 0, 1); ms < Date.UTC(2201, 0, 1); ms += DAY) {
    const day = dayAt(ms), dec = approximateDec(ms)
    const error = Math.max(day.decHi - dec, dec - day.decLo)
    if (error > worst) { worst = error; date = new Date(ms).toISOString() }
    for (let sec = 0; sec <= 86400; sec += 3600) {
      const d = Math.asin(direction(day, sec, null, [])[2]) / RAD
      margin = Math.min(margin, d - day.decLo, day.decHi - d)
    }
  }
  console.log({ worst, date, margin, stats })
  if (worst >= 0.25 || margin < 0) throw Error('赤纬预筛越界')
}
module.exports = { probe }
