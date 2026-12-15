// 地面日凌的站心太阳视方向。星侧 sunEcefAt 仍只提供地心方向，星上视差由调用方处理。
'use strict'

const { taiMinusUtc, TT_MINUS_TAI, DAY_MS, jdFromMs } = require('./timeSystems')
const eop = require('../data/sunEop.json')
const { lbr } = require('../data/sunEarth.json')

const RAD = Math.PI / 180
const MAS = RAD / 3600000
const AU_KM = 149597870.7
const SPIN_OVER_C = 7.292115e-5 / 299792.458
const UT1_RATE = 360.98564736629 * RAD / 86400
const FIRST_LEAP_TABLE_DAY = Date.UTC(1972, 0, 1)
const EOP_START = (eop.firstMjd - 40587) * DAY_MS
const EOP_END = EOP_START + (eop.daily.length / 3 - 1) * DAY_MS

// VSOP87D，地球日心黄道坐标（日期分点）。IMCCE 原件按 1900–2200 年内
// 的最大单项幅值截断，来源及阈值见数据头和验收目录 build_earth.py。
function series(powers, tau) {
  let value = 0
  for (let k = powers.length - 1; k >= 0; k--) {
    const terms = powers[k]
    let sum = 0
    for (let i = 0; i < terms.length; i += 3) {
      sum += terms[i] * Math.cos(terms[i + 1] + terms[i + 2] * tau)
    }
    value = value * tau + sum
  }
  return value
}

function earthSeries(tau) {
  return [series(lbr[0], tau), series(lbr[1], tau), series(lbr[2], tau)]
}

function remember(map, key, value, size) {
  if (map.size >= size) map.delete(map.keys().next().value)
  map.set(key, value)
  return value
}

// 仅用于排除不可能的候选日。USNO Computing Approximate Solar Coordinates，
// 以当日正午为中心；调用方另留日内赤纬变化、站心视差和近似式误差的裕量。
const estimates = new Map()
function approximateDec(ms) {
  const saved = estimates.get(ms)
  if (saved !== undefined) return saved
  const d = ms / DAY_MS - 10957 // 2000-01-01 正午 UTC
  const g = (357.529 + 0.98560028 * d) * RAD
  const l = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * RAD
  const epsilon = (23.439 - 0.00000036 * d) * RAD
  return remember(estimates, ms, Math.asin(Math.sin(epsilon) * Math.sin(l)) / RAD, 1024)
}

// 无 UTC 闰秒表的历史日期按 UT1 近似，TT−UT1 用 Espenak & Meeus 分段多项式。
function historicalDeltaT(y) {
  if (y < 1920) {
    const t = y - 1900
    return -2.79 + t * (1.494119 + t * (-0.0598939 + t * (0.0061966 - 0.000197 * t)))
  }
  if (y < 1941) {
    const t = y - 1920
    return 21.20 + t * (0.84493 + t * (-0.076100 + 0.0020936 * t))
  }
  if (y < 1961) {
    const t = y - 1950
    return 29.07 + t * (0.407 + t * (-1 / 233 + t / 2547))
  }
  const t = y - 1975
  return 45.45 + t * (1.067 + t * (-1 / 260 - t / 718))
}

// 日界取值。UT1=UTC+DUT1，TT=UTC+(TAI−UTC)+32.184，ΔT=TT−UT1。
// 超出 IERS 预测期时不把固定的最后一个 DUT1 一直外推，也不预设未来闰秒。
function timeAtMidnight(ms, deltaT) {
  const index = (ms - EOP_START) / DAY_MS
  if (ms >= EOP_START && ms <= EOP_END) {
    const i = 3 * index
    const utcToTT = taiMinusUtc(ms) + TT_MINUS_TAI
    const dut1 = eop.daily[i] / 1e4
    return {
      utcToTT, dut1, xp: eop.daily[i + 1] * MAS, yp: eop.daily[i + 2] * MAS,
      source: index + eop.firstMjd < eop.predictedMjd ? 'iers-observed' : 'iers-predicted'
    }
  }
  const t = new Date(ms)
  const year = t.getUTCFullYear()
  const y = year + (ms - Date.UTC(year, 0, 1)) / (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1))
  const utcToTT = ms < FIRST_LEAP_TABLE_DAY ? historicalDeltaT(y)
    : ms > EOP_END ? deltaT(y) : taiMinusUtc(ms) + TT_MINUS_TAI
  return { utcToTT, dut1: 0, xp: 0, yp: 0, source: 'model' }
}

function createSunAstronomy({ solarPosition, gmst, deltaT }) {
  const days = new Map()
  const midnights = new Map()
  const stats = { solarPositions: 0 }

  // 在每天匀转 360° 的参考系内插值三维位置。节点之间只有缓慢变化的
  // 均时差、赤纬和距离，没有赤经跨 0° 的跳变，也无需在求根热路径算恒星时。
  function node(ms, utcToTT, noon) {
    const jd = jdFromMs(ms)
    const s = solarPosition(jd + utcToTT / 86400, earthSeries)
    stats.solarPositions++
    const gast = gmst(jd) + s.dpsi * Math.cos(s.eps0 * RAD)
    const angle = (s.ra - gast + (noon ? 180 : 0)) * RAD
    const xy = s.R * Math.cos(s.dec * RAD)
    return {
      x: xy * Math.cos(angle), y: xy * Math.sin(angle), z: s.R * Math.sin(s.dec * RAD),
      R: s.R, dec: s.dec
    }
  }

  function midnight(ms) {
    let rec = midnights.get(ms)
    if (!rec) {
      const time = timeAtMidnight(ms, deltaT)
      rec = remember(midnights, ms, { time, pos: node(ms, time.utcToTT, false) }, 1024)
    }
    return rec
  }

  function dayAt(ms) {
    const existing = days.get(ms)
    if (existing) return existing
    const start = midnight(ms)
    const end = midnight(ms + DAY_MS)
    const t = start.time, u = end.time
    // Unix 毫秒不表示 23:59:60。闰秒导致的 DUT1 跳变只在次日 00:00 生效，
    // 日内插值先去掉这一跳，避免把 1 秒平摊到全天。
    const step = ms >= FIRST_LEAP_TABLE_DAY && ms < EOP_END && u.utcToTT !== t.utcToTT
      ? taiMinusUtc(ms + DAY_MS) - taiMinusUtc(ms) : 0
    const model = t.source === 'model' || u.source === 'model'
    const dt = u.utcToTT - t.utcToTT - step
    const a = start.pos
    const b = node(ms + DAY_MS / 2, t.utcToTT + dt / 2, true)
    const c = step ? node(ms + DAY_MS, u.utcToTT - step, false) : end.pos
    const day = {
      a, b, c, R: b.R, diam: 0.53312 / b.R,
      utcToTT: t.utcToTT, dut1: t.dut1, dut1Rate: u.dut1 - t.dut1 - (model ? 0 : step),
      xp: t.xp, yp: t.yp, dxp: u.xp - t.xp, dyp: u.yp - t.yp,
      // 任一节点使用外推就标为模型，末端节点使用预报也保守地标为预报。
      eopSource: model ? 'model' : u.source,
      ra0: (Math.atan2(a.y, a.x) - t.dut1 * UT1_RATE) / RAD,
      // 半日采样覆盖至日附近的赤纬极值，额外保留 0.001° 曲率与极移裕量。
      decLo: Math.min(a.dec, b.dec, c.dec) - 0.001,
      decHi: Math.max(a.dec, b.dec, c.dec) + 0.001
    }
    return remember(days, ms, day, 768)
  }

  // 二次 Lagrange 插值，再恢复 UTC 日转角及 UT1 修正。
  function direction(day, sec, stn, out) {
    const u = sec / 86400
    const l0 = (1 - u) * (1 - 2 * u), l1 = 4 * u * (1 - u), l2 = u * (2 * u - 1)
    const a = day.a, b = day.b, c = day.c
    const i = l0 * a.x + l1 * b.x + l2 * c.x
    const j = l0 * a.y + l1 * b.y + l2 * c.y
    const k = l0 * a.z + l1 * b.z + l2 * c.z
    const theta = 2 * Math.PI * u + UT1_RATE * (day.dut1 + u * day.dut1Rate)
    const co = Math.cos(theta), si = Math.sin(theta)
    const p = co * i + si * j, q = co * j - si * i
    // 极移一阶旋转 Rx(yp) Ry(xp)，二阶项在微角秒量级。
    const xp = day.xp + u * day.dxp, yp = day.yp + u * day.dyp
    let x = p + xp * k, y = q - yp * k, z = k - xp * p + yp * q
    if (stn) {
      // 地心位置 (AU) 减 WGS84 站址，另加自转引起的周日光行差 v/c。
      // 地球公转光行差已在 solarPosition 中计算，不能重复添加。
      const aberr = SPIN_OVER_C * (l0 * a.R + l1 * b.R + l2 * c.R)
      x -= stn[0] / AU_KM + stn[1] * aberr
      y -= stn[1] / AU_KM - stn[0] * aberr
      z -= stn[2] / AU_KM
    }
    const r = 1 / Math.sqrt(x * x + y * y + z * z)
    out[0] = x * r
    out[1] = y * r
    out[2] = z * r
    return out
  }

  function clear() {
    days.clear()
    midnights.clear()
    estimates.clear()
    stats.solarPositions = 0
  }
  return { dayAt, direction, clear, stats, eopVersion: eop.sha256 }
}

module.exports = { createSunAstronomy, approximateDec, earthSeries }
