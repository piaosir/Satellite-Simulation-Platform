// 日凌引擎 v5.2 两档新口径（utils/sunOutageCalculator.js + utils/orbitSource.js）：
//   星历档（params.orbit → SGP4 两级采样 + 日内插值）与纯几何档（criterion:'geometric'）。
// 金标准 test/sunOutage.test.mjs 对拍的是定轨档，本文件只管新增的两档、ctx 缓存与返回形状。
// ★ 本文件不许放宽金标准，也不许改夹具——定轨档路径逐位不变是这次改造的前提。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { parseOMMCsv } from '../../../src/viz/constellation/tle.js'
import { geoLonAtEpoch } from '../../../src/shared/geoSlot.js'
import { observerOf } from '../utils/access/accessCore.mjs'

const require = createRequire(import.meta.url)
const { calculateSunOutage, calculateSunOutageSeasons, solarFluxAt, solarTempAt, solarTempLegacy, equinoxDateOf, couplingAt, sunTopocentricAt, sunDiamDegAt } = require('../utils/sunOutageCalculator.js')
const { orbitSource, jdToMs } = require('../utils/orbitSource.js')
const sat = require('../vendor/satellite.js')

const sec = (s) => { const [h, m, x] = s.split(':').map(Number); return h * 3600 + m * 60 + x }
const SIDEREAL_SEC = 86164.0905          // 一个恒星日：经度差 → 时角差的换算

// 保留原漂移界使用的 9 月 16 日根数和暴露问题的 11 月 26 日根数。
// 分别摘自 4912e32、e6f34ac 的 resources/omm/csv_geo.csv.gz，独立于随包目录的更新。
const [omm, later] = parseOMMCsv(`OBJECT_NAME,OBJECT_ID,EPOCH,MEAN_MOTION,ECCENTRICITY,INCLINATION,RA_OF_ASC_NODE,ARG_OF_PERICENTER,MEAN_ANOMALY,EPHEMERIS_TYPE,CLASSIFICATION_TYPE,NORAD_CAT_ID,ELEMENT_SET_NO,REV_AT_EPOCH,BSTAR,MEAN_MOTION_DOT,MEAN_MOTION_DDOT
ZHONGXING-6C,2019-012A,2026-09-16T07:28:42.354912,1.00269682,.00142053,0.0493,315.9550,106.5058,175.4334,0,U,44067,999,2765,0,-.34E-5,0
ZHONGXING-6C,2019-012A,2026-11-26T12:25:27.623712,1.00274895,.000173,0.0462,15.9615,116.6411,249.6459,0,U,44067,999,2836,0,-.324E-5,0`)

const specOf = (s, over) => Object.assign({
  type: 'omm', noradId: s.noradId, epoch: s.epoch,
  meanMotion: Number(s.meanMotion), ecc: Number(s.ecc), incl: Number(s.incl),
  raan: Number(s.raan), argp: Number(s.argp), ma: Number(s.ma),
  bstar: Number(s.bstar), mdot: Number(s.mdot), mddot: Number(s.mddot)
}, over || {})
const SPEC = specOf(omm)

// 历元处星下点经度（与 src/shared/geoSlot.js geoLonAtEpoch 同一算法）
const recEp = sat.omm2satrec(omm)
const SLOT = geoLonAtEpoch(recEp)

// 北京 / Ku / 2.4 m，2026 秋分（分点 09-23，与历元只差 7 天）
const BASE = { lat: 39.9042, lon: 116.4074, diameter: 2.4, band: 'Ku', customFreq: 12.5, sysTemp: 150, year: 2026, season: 'autumnal', degThreshold: 1 }

/* ── 2. 星历 vs 定轨一致性 ───────────────────────────────────────────────
 * ★ 任务书原估「峰值时刻差 ≤ 120 s」是按「卫星停在历元轨位不动」估的，实测 204 s：
 *   这颗星的平均运动 1.00269682 rev/day 比恒星日慢，东西漂移 −0.0152°/天，而北京站的
 *   秋季日凌落在 10-07~10-11（站→星方向赤纬为负，太阳要等到分点后半个月才走到），
 *   距历元 21~25 天 → 卫星已西漂 0.55~0.75°，换成时角就是 130~180 s。这是星历档要算出来的
 *   物理量本身，不是插值误差。所以这里把上界放到 300 s，另加一条真正的不变式：
 *   峰值时刻差应当等于「经度差 → 时角差」，偏差 ≤ 60 s（余量留给太阳自身的运动与倾角摆动）。
 */
{
  const slot = calculateSunOutage({ ...BASE, satLon: SLOT })
  const eph = calculateSunOutage({ ...BASE, orbit: SPEC })
  assert.equal(slot.error, false)
  assert.equal(eph.error, false)
  assert.equal(slot.satSource, 'slot')
  assert.equal(eph.satSource, 'ephemeris')
  assert.equal(eph.model.noradId, String(omm.noradId))
  assert.ok(Math.abs(eph.totalDays - slot.totalDays) <= 1, `天数 ${eph.totalDays} vs ${slot.totalDays}`)

  // ★ 恶化差原判据「≤ 0.2 dB」是拍的数，不是物理上界（2026-10-06 拆开量过；v1.4.13 起这条就卡在 0.200 上红着）：
  //   峰值处时角对齐，夹角 θ = |δ☉ − δ星|，故星历档与定轨档的恶化差全由【站心南北偏差 Δδ】决定（星历星 vs 定轨星的
  //   站心赤纬差：倾角项 + 偏心率半径项，东西漂移只占千分之一度），日凌边缘斜率 ~20 dB/°；171 颗受控 GEO 这个差 0~2.8 dB，
  //   中星 6C 每换一版 omm 快照数值就变——判据不能拟合某一版的数值。改成两条容差由式子算出的不变式（Δδ 由 SGP4 直取，与引擎无关）：
  //   ① 夹角差 = ±Δδ：夹角无符号，先按太阳与星的站心赤纬定号，σe·θe − σs·θs = Δδ☉ − Δδ（Δδ☉ = 两个峰值时刻之间太阳赤纬的变化，带号），
  //      容差 0.001（两次 θ 取 3 位小数）+ 0.001（求根 / 日内插值）；
  //   ② 恶化差 ≤ max|D′|·(|Δδ| + |Δδ☉| + 0.002) + 0.01（两次恶化取 2 位小数）。D(θ) 按引擎同一口径逐日重建（70λ/D 波束、
  //      当日正午太阳视直径 sunDiamDegAt、该日亮温 solarTempAt、couplingAt），max|D′| 在两夹角之间（各外扩 0.002°）取；
  //      重建得对不对另用 ③ 核：引擎给的恶化与 D(引擎给的夹角) 只差舍入。
  //   变异（2026-10-06）：引擎丢掉卫星 z 分量时 ① 差出倾角项（~0.016°）当场抓住；旧判据只看到 0.12 dB 会放过。
  const D2R = Math.PI / 180, R_GEO_KM = 42164.17, A_KM = 6378.137, E2 = 0.00669437999014
  const la = BASE.lat * D2R, lo = BASE.lon * D2R, Nn = A_KM / Math.sqrt(1 - E2 * Math.sin(la) ** 2)
  const STN = [Nn * Math.cos(la) * Math.cos(lo), Nn * Math.cos(la) * Math.sin(lo), Nn * (1 - E2) * Math.sin(la)]   // 与引擎 stationXYZ 同式（高 0）
  const topoDec = (x, y, z) => Math.atan2(z - STN[2], Math.hypot(x - STN[0], y - STN[1])) / D2R                      // 站心赤纬（°）
  const decSlot = topoDec(R_GEO_KM * Math.cos(SLOT * D2R), R_GEO_KM * Math.sin(SLOT * D2R), 0)
  const sunDec = (ms) => { const s = sunTopocentricAt(ms, BASE.lat, BASE.lon); return Math.asin(s[2] / Math.hypot(s[0], s[1], s[2])) / D2R }
  const msOf = (date, hms) => Date.parse(date + 'T' + hms + 'Z')
  const FREQ = BASE.customFreq, THB = 20.98547 / (FREQ * BASE.diameter)

  let worstDt = 0, worstDb = 0, worstResid = 0, shared = 0
  let worstGeo = -Infinity, worstGeoResid = 0, worstDbExcess = -Infinity, worstFit = -Infinity, maxDdec = 0
  for (const r of eph.dailyResults) {
    const q = slot.dailyResults.find((z) => z.date === r.date)
    if (!q) continue
    shared++
    const dt = sec(r.peakTimeUTC) - sec(q.peakTimeUTC)
    worstDt = Math.max(worstDt, Math.abs(dt))
    // 卫星比定轨轨位偏西 Δlon → 太阳要多转 Δlon 才对上，峰值时刻晚 Δlon/360×恒星日
    const expect = (SLOT - r.satLon) / 360 * SIDEREAL_SEC
    worstResid = Math.max(worstResid, Math.abs(dt - expect))
    // ① 夹角差 = ±Δδ。夹角是无符号的 |δ☉ − δ星|：太阳恰在当天穿过卫星赤纬时，两档峰值夹角落在零点两侧（折叠），
    //   此时 |θe − θs| ≠ |Δδ|、θe + θs = |Δδ|（10-08 版快照中星 6C 的 10-09：0.019° 与 0.028°，Δδ = −0.047°）。
    //   所以按太阳与星的站心赤纬给两档夹角定号，再比带号式。
    const te = msOf(r.date, r.peakTimeUTC), ts = msOf(q.date, q.peakTimeUTC)
    const pe = sat.eciToEcf(sat.propagate(recEp, new Date(te)).position, sat.gstime(new Date(te)))
    const dDec = topoDec(pe.x, pe.y, pe.z) - decSlot
    const dSunS = sunDec(te) - sunDec(ts), dSun = Math.abs(dSunS)
    const se = Math.sign(sunDec(te) - (decSlot + dDec)) || 1, ss = Math.sign(sunDec(ts) - decSlot) || 1
    const geoResid = Math.abs((se * r.peakSeparation - ss * q.peakSeparation) - (dSunS - dDec))
    worstGeo = Math.max(worstGeo, geoResid - 0.002); worstGeoResid = Math.max(worstGeoResid, geoResid)
    maxDdec = Math.max(maxDdec, Math.abs(dDec))
    // ② 恶化差 ≤ max|D′|·(|Δδ| + |Δδ☉| + 0.002) + 0.01
    const thD = sunDiamDegAt(Date.parse(r.date + 'T00:00:00Z'))
    const Tb = solarTempAt(FREQ, eph.model.f107, thD, eph.model.solarModel)
    const D = (th) => 10 * Math.log10(1 + Tb * couplingAt(Math.max(0, th), THB, thD) / BASE.sysTemp)
    const a = Math.min(r.peakSeparation, q.peakSeparation) - 0.002, b = Math.max(r.peakSeparation, q.peakSeparation) + 0.002
    let slope = 0
    for (let th = a; th <= b + 1e-12; th += 0.0005) slope = Math.max(slope, Math.abs(D(th + 0.0002) - D(th - 0.0002)) / 0.0004)
    const dDb = Math.abs(r.peakCNdeg - q.peakCNdeg)
    worstDb = Math.max(worstDb, dDb)
    worstDbExcess = Math.max(worstDbExcess, dDb - (slope * (Math.abs(dDec) + dSun + 0.002) + 0.01))
    // ③ D(θ) 重建与引擎同口径：恶化 − D(夹角) 只差舍入（夹角 0.0005° × 斜率 + 恶化 0.005 dB）
    for (const z of [q, r]) worstFit = Math.max(worstFit, Math.abs(z.peakCNdeg - D(z.peakSeparation)) - (slope * 0.0005 + 0.006))
  }
  assert.ok(shared >= 3, '两档共有的事件日太少：' + shared)
  assert.ok(worstDt <= 300, `峰值时刻差 ${worstDt}s`)
  assert.ok(worstResid <= 60, `时刻差与经度漂移不相符，残差 ${worstResid.toFixed(0)}s`)
  assert.ok(worstGeo <= 0, `夹角差与站心南北偏差 Δδ 不相符：残差 ${worstGeoResid.toFixed(4)}°（超出容差 ${worstGeo.toFixed(4)}°）`)
  assert.ok(worstFit <= 0, `按引擎口径重建的 D(θ) 与引擎给的恶化对不上（超出舍入 ${worstFit.toFixed(3)} dB）——② 的斜率上界因此不可信`)
  assert.ok(worstDbExcess <= 0, `峰值恶化差 ${worstDb.toFixed(3)} dB 超出 max|D′|·Δδ 上界 ${worstDbExcess.toFixed(3)} dB`)
  console.log(`  星历 vs 定轨：共有 ${shared} 天，峰值时刻差 ≤ ${worstDt}s（扣掉经度漂移后残差 ${worstResid.toFixed(0)}s）、` +
    `恶化差 ≤ ${worstDb.toFixed(3)} dB（站心南北偏差 |Δδ| ≤ ${maxDdec.toFixed(4)}°，夹角差残差 ≤ ${worstGeoResid.toFixed(4)}°）`)
}

// 11 月根数反推至 10 月，实际站心方向已偏离历元定轨方向。逐秒直接求两种输入
// 各自的峰值，不使用引擎的插值表、搜索窗或峰值时间来选取比较范围。
{
  const rec = sat.omm2satrec(later)
  const rad = Math.PI / 180, lon = geoLonAtEpoch(rec) * rad
  const station = observerOf(BASE.lat, BASE.lon, 0)
  const fixed = { x: 42164.17 * Math.cos(lon), y: 42164.17 * Math.sin(lon), z: 0 }
  for (const params of [{ orbit: specOf(later) }, { satLon: lon / rad }]) {
    const result = calculateSunOutage({ ...BASE, ...params })
    assert.equal(result.error, false)
    assert.equal(result.dailyResults.length, 5)
    const cosSeparation = ms => {
      const d = new Date(ms)
      const p = params.orbit ? sat.eciToEcf(sat.propagate(rec, d).position, sat.gstime(d)) : fixed
      const x = p.x - station.ox, y = p.y - station.oy, z = p.z - station.oz
      const sun = sunTopocentricAt(ms, BASE.lat, BASE.lon)
      return (x * sun[0] + y * sun[1] + z * sun[2]) / (Math.hypot(x, y, z) * Math.hypot(...sun))
    }
    // 对两种卫星位置独立复算端点夹角，避免只验证舍入后的门限字段。
    const geometry = calculateSunOutage({ ...BASE, ...params, criterion: 'geometric', includeRadio: false })
    const threshold = (70 * 0.299792458 / (BASE.customFreq * BASE.diameter) + 0.48) / 2
    assert.ok(geometry.eventCount > 0)
    for (const event of geometry.dailyResults) {
      for (const ms of [event.startMs, event.endMs]) {
        const sep = Math.acos(cosSeparation(ms)) / rad
        assert.ok(Math.abs(sep - threshold) < 1e-5, geometry.satSource + ' ' + event.date + ' ' + sep)
      }
    }
    for (const day of result.dailyResults) {
      const midnight = Date.parse(day.date + 'T00:00:00Z')
      let best = -Infinity, peak
      for (let second = 2 * 3600; second <= 4 * 3600; second++) {
        const dot = cosSeparation(midnight + second * 1000)
        if (dot > best) { best = dot; peak = second }
      }
      assert.equal(sec(day.peakTimeUTC), peak, day.date + ' ' + result.satSource)
    }
  }
}

/* ── 插值保真：60 s 细表插值 vs 逐秒 propagate ─────────────────────────
 * 「不许逐秒算 SGP4」这条口径能成立，全靠这一条：倾角 5° 的 GSO，60 s 线性插值的位置误差
 * 不到 10 m，从 42 000 km 外看是 1e-5° 量级，比求根容差 0.5 s 对应的太阳位移（≈0.002°）小两个量级。
 */
{
  const src = orbitSource(specOf(omm, { incl: 5 }))
  const dayJD = Math.floor(2461336) + 0.5
  const base = jdToMs(dayJD)
  const fine = []
  for (let i = 0; i <= 1440; i++) fine.push(src.posEcefKm(base + i * 60000))
  let maxKm = 0
  for (let s = 0; s < 86400; s += 37) {
    const x = s / 60, i0 = Math.min(1439, Math.floor(x)), fr = x - i0
    const A = fine[i0], B = fine[i0 + 1]
    const t = src.posEcefKm(base + s * 1000)
    maxKm = Math.max(maxKm, Math.hypot(
      A[0] + (B[0] - A[0]) * fr - t[0],
      A[1] + (B[1] - A[1]) * fr - t[1],
      A[2] + (B[2] - A[2]) * fr - t[2]))
  }
  const degErr = maxKm / 42164 * 180 / Math.PI
  assert.ok(maxKm < 0.05, `60 s 插值位置误差 ${maxKm.toFixed(4)} km`)
  assert.ok(degErr < 2e-4, `60 s 插值视角误差 ${degErr.toExponential(2)}°`)
  console.log(`  60 s 插值（倾角 5°）：位置误差 ≤ ${(maxKm * 1000).toFixed(1)} m → 视角 ${degErr.toExponential(2)}°`)
}

/* ── 3. 倾斜 GSO 差异 ─────────────────────────────────────────────────
 * 倾角 0.05° → 5°，其余根数不动：星下点赤纬一天摆 ±5°，日凌落在完全不同的日子。
 * 任务书写的是「至少有一天峰值时刻差 > 60 s」；实测两档连事件日期都不重合（定轨 10-07~10-11、
 * 倾斜 10-20~10-23），那是比时刻差更强的差异，这里按「日期集合不同 或 有一天时刻差 > 60 s」判。
 */
{
  const slot = calculateSunOutage({ ...BASE, satLon: SLOT })
  const tilt = calculateSunOutage({ ...BASE, orbit: specOf(omm, { incl: 5 }) })
  assert.equal(tilt.error, false)
  assert.ok(tilt.totalDays > 0, '倾斜 GSO 应仍有日凌事件')
  assert.ok(Math.abs(tilt.model.inclDeg - 5) < 1e-3, 'model.inclDeg = ' + tilt.model.inclDeg)
  const dSlot = new Set(slot.dailyResults.map((d) => d.date))
  const dTilt = new Set(tilt.dailyResults.map((d) => d.date))
  const sameDates = dSlot.size === dTilt.size && [...dSlot].every((d) => dTilt.has(d))
  const bigShift = tilt.dailyResults.some((r) => {
    const q = slot.dailyResults.find((z) => z.date === r.date)
    return q && Math.abs(sec(r.peakTimeUTC) - sec(q.peakTimeUTC)) > 60
  })
  assert.ok(!sameDates || bigShift, '倾角 5° 的结果与定轨档没有可见差异')
  console.log(`  倾角 5°：${tilt.totalDays} 天（${tilt.dailyResults[0].date} 起），定轨档 ${slot.totalDays} 天（${slot.dailyResults[0].date} 起）`)
}

/* ── 4. 非同步轨道拒算 ───────────────────────────────────────────────── */
{
  const r = calculateSunOutage({ ...BASE, orbit: specOf(omm, { meanMotion: 2 }) })
  assert.equal(r.error, true)
  assert.match(r.message, /GSO/)
}

/* ── 5. 纯几何档 ─────────────────────────────────────────────────────── */
{
  const deg = calculateSunOutage({ ...BASE, satLon: SLOT })
  const geo = calculateSunOutage({ ...BASE, satLon: SLOT, criterion: 'geometric' })
  assert.equal(geo.error, false)
  assert.equal(geo.model.criterion, 'geometric')
  assert.equal(geo.model.thresholdAngleSource, 'itu-s1525-1-annex2')
  assert.equal(deg.model.thresholdAngleSource, 'degradation')
  assert.equal(geo.beamWidth, 0.7)
  assert.equal(geo.thresholdAngle, 0.59)
  const historical = calculateSunOutage({ ...BASE, satLon: SLOT, criterion: 'geometric', legacyCalculation: true })
  assert.equal(historical.model.thresholdAngleSource, 'beamwidth')
  assert.equal(historical.thresholdAngle, historical.beamWidth)
  assert.equal(geo.model.degThreshold, 1, 'degThreshold 在几何档下不参与定窗，但要原样回显')
  for (const d of geo.dailyResults) {
    assert.equal(d.thresholdDeg, geo.thresholdAngle, d.date + ' 每日门限角')
    assert.ok(d.peakSeparation <= d.thresholdDeg + 1e-9, d.date + ' 峰值夹角越界')
  }
  // 两档的日期集合是子集/超集关系，逐日时长同向
  const narrower = geo.thresholdAngle < deg.thresholdAngle
  const dg = new Set(deg.dailyResults.map((d) => d.date))
  const gg = new Set(geo.dailyResults.map((d) => d.date))
  const [small, big] = narrower ? [gg, dg] : [dg, gg]
  for (const d of small) assert.ok(big.has(d), '日期集合不是子集：' + d)
  for (const g of geo.dailyResults) {
    const q = deg.dailyResults.find((z) => z.date === g.date)
    if (!q) continue
    if (narrower) assert.ok(g.durationSec <= q.durationSec + 1, g.date + ' 几何档时长应更短')
    else assert.ok(g.durationSec >= q.durationSec - 1, g.date + ' 几何档时长应更长')
  }
  console.log(`  纯几何：θ_th = ${geo.thresholdAngle}°，θ_3dB = ${geo.beamWidth}°（恶化门限档 ${deg.thresholdAngle}°），${geo.totalDays} 天 / ${deg.totalDays} 天`)
}

/* ── 6. 批量：seasons 选择 + ctx 轨迹缓存 ────────────────────────────── */
{
  const one = calculateSunOutageSeasons({ ...BASE, satLon: SLOT, seasons: ['vernal'] })
  assert.ok(one.vernal && one.vernal.error === false)
  assert.equal(one.autumnal, null)
  const both = calculateSunOutageSeasons({ ...BASE, satLon: SLOT })
  assert.ok(both.vernal && both.autumnal, '不传 seasons 应回两季')
  assert.equal(both.vernal.seasonName, '春分')
  assert.equal(both.autumnal.seasonName, '秋分')

  const ctx = { satTrack: new Map(), orbitSource: orbitSource(SPEC) }
  const t0 = process.hrtime.bigint()
  const r1 = calculateSunOutage({ ...BASE, orbit: SPEC }, ctx)
  const ms1 = Number(process.hrtime.bigint() - t0) / 1e6
  const t1 = process.hrtime.bigint()
  const r2 = calculateSunOutage({ ...BASE, lat: 43.8256, lon: 87.6168, orbit: SPEC }, ctx)   // 乌鲁木齐
  const ms2 = Number(process.hrtime.bigint() - t1) / 1e6
  assert.equal(r1.error, false)
  assert.equal(r2.error, false)
  assert.ok(ms2 < ms1 * 0.3, `轨迹缓存未生效：首站 ${ms1.toFixed(0)} ms、次站 ${ms2.toFixed(0)} ms`)
  console.log(`  ctx 轨迹缓存：首站 ${ms1.toFixed(0)} ms → 次站 ${ms2.toFixed(0)} ms`)
}

/* ── 7. 返回形状：定轨档除新增字段外与改前逐键相同 ───────────────────── */
{
  const OLD_TOP = ['error', 'seasonName', 'equinoxDate', 'beamWidth', 'thresholdAngle', 'satAz', 'satEl',
    'frequency', 'totalDays', 'startDate', 'endDate', 'maxDurationSec', 'maxDurationStr',
    'peakRecord', 'dailyResults', 'model']
  const NEW_TOP = ['satSource', 'satLonEff', 'coverageDays', 'partialDays', 'scanDays',
    'totalExactSec', 'dayCount', 'eventCount', 'status']
  const OLD_MODEL = ['degThreshold', 'sysTemp', 'solarTemp', 'solarTempSource', 'f107', 'diameter',
    'beamWidth3dB', 'sunDiameter', 'boresightDeg']
  const NEW_MODEL = ['satSource', 'noradId', 'epoch', 'epochAgeDays', 'inclDeg', 'ephemSpan', 'criterion', 'thresholdAngleSource',
    // v5.3 太阳亮温：模型档 + F10.7 的出处（IPC 层查好传进来，引擎只回显）
    'solarModel', 'f107Source', 'f107At', 'f107FetchedAt', 'f107Low', 'f107High', 'f107Product',
    'altitudeM', 'pointingAzDeg', 'pointingElDeg', 'feederLossDb', 'noiseReference', 'noiseShare',
    'mainBeamEfficiency', 'patternKind', 'ringCount', 'apertureEfficiency', 'propagationLossDb', 'marginDb', 'fluxBound',
    'referenceMs', 'eopSource', 'dut1', 'eopVersion', 'ephemWarnings', 'propagationFailed']
  const OLD_DAY = ['date', 'dateBJT', 'startTimeUTC', 'endTimeUTC', 'peakTimeUTC', 'startTimeBJT', 'endTimeBJT',
    'peakTimeBJT', 'durationSec', 'durationStr', 'peakSeparation', 'peakCNdeg', 'thresholdDeg',
    'intensity', 'intensityClass', 'isPeak', 'startMs', 'peakMs', 'endMs', 'durationExactSec',
    'peakDate', 'peakDateBJT', 'endDate', 'endDateBJT', 'peakSeparationExact', 'peakCNdegExact',
    'peakServiceDeg', 'satAz', 'satEl', 'epochAgeDays', 'orbitKind', 'eopSource', 'solarTemp', 'f107',
    'f107Source', 'f107At', 'f107FetchedAt', 'f107Low', 'f107High', 'f107Product']

  const r = calculateSunOutage({ ...BASE, satLon: SLOT })
  assert.deepEqual(Object.keys(r).sort(), [...OLD_TOP, ...NEW_TOP].sort())
  assert.deepEqual(Object.keys(r.model).sort(), [...OLD_MODEL, ...NEW_MODEL].sort())
  assert.deepEqual(Object.keys(r.dailyResults[0]).sort(), OLD_DAY.slice().sort())
  assert.equal(r.model.satSource, 'slot')
  assert.equal(r.model.noradId, null)
  assert.equal(r.model.ephemSpan, null)
  assert.equal(r.coverageDays, 184)
  assert.equal(r.satLonEff, SLOT)

  // 星历档：逐日多一列 satLon
  const e = calculateSunOutage({ ...BASE, orbit: SPEC })
  assert.deepEqual(Object.keys(e.dailyResults[0]).sort(), [...OLD_DAY, 'satLon'].sort())

  // JSON 往返：不许有 NaN / undefined / 函数（IPC 要过结构化克隆）
  for (const x of [r, e]) {
    const round = JSON.parse(JSON.stringify(x))
    assert.deepEqual(round, JSON.parse(JSON.stringify(round)))
    const walk = (o, at) => {
      for (const [k, v] of Object.entries(o)) {
        assert.ok(typeof v !== 'function', at + k + ' 是函数')
        assert.ok(v !== undefined, at + k + ' 是 undefined')
        assert.ok(typeof v !== 'number' || Number.isFinite(v), at + k + ' 是 NaN/Infinity')
        if (v && typeof v === 'object') walk(v, at + k + '.')
      }
    }
    walk(x, '')
    assert.doesNotThrow(() => structuredClone(x))
  }
}

/* ── 8. 轨道源缝：假源 = 理想 GEO 常量位置 → 与定轨档逐日相同 ──────────
 * 这条既证明「两级采样 + 插值」这条路径本身不引入误差，也钉死引擎对轨道源的依赖
 * 只有 summary / span / posEcefKm / lonAt 这几个成员（换成别的实现不必改引擎）。
 */
const R_GEO = 42164.17
const idealGeo = (lonDeg) => {
  const lo = lonDeg * Math.PI / 180
  return [R_GEO * Math.cos(lo), R_GEO * Math.sin(lo), 0]
}
const fakeSource = (lonDeg, span) => ({
  kind: 'ephem',
  summary: { periodMin: 1436.07, inclDeg: 0, ecc: 0, epochIso: '2026-01-01T00:00:00.000Z' },
  span: span || null,
  posEcefKm: (ms) => (span && (ms < span.startMs || ms > span.endMs) ? null : idealGeo(lonDeg)),
  lonAt: (ms) => (span && (ms < span.startMs || ms > span.endMs) ? NaN : lonDeg)
})
{
  const LON = 130.5
  const slot = calculateSunOutage({ ...BASE, satLon: LON })
  const fake = calculateSunOutage({ ...BASE, orbit: { type: 'ephem', noradId: 'FAKE' } }, { orbitSource: fakeSource(LON) })
  assert.equal(fake.error, false)
  assert.equal(fake.satSource, 'ephemeris')
  assert.equal(fake.totalDays, slot.totalDays, '假源天数应与定轨档相同')
  assert.equal(fake.coverageDays, 184)
  for (let i = 0; i < slot.dailyResults.length; i++) {
    const a = slot.dailyResults[i], b = fake.dailyResults[i]
    assert.equal(b.date, a.date)
    for (const k of ['startTimeUTC', 'peakTimeUTC', 'endTimeUTC']) {
      assert.ok(Math.abs(sec(b[k]) - sec(a[k])) <= 1, `${a.date} ${k} 差 ${sec(b[k]) - sec(a[k])}s`)
    }
    assert.ok(Math.abs(b.peakCNdeg - a.peakCNdeg) <= 0.01 + 1e-9, a.date + ' 恶化差')
  }
  console.log(`  假源（理想 GEO 常量位置）：${fake.totalDays} 天与定轨档逐日一致`)
}

/* ── 9. 覆盖区间：区间外采样返回 null → 只算区间内的天 ──────────────── */
{
  const probe = calculateSunOutage({ ...BASE, satLon: 130.5 })
  // 分点日 UT 零时的 JD（引擎的扫描基准）→ 覆盖分点日前后各 10 天（末日要采到次日 0 时，故 +11）
  const eqDayMs = Date.parse(probe.equinoxDate + 'T00:00:00Z')
  const span = { startMs: eqDayMs - 10 * 86400e3, endMs: eqDayMs + 11 * 86400e3 }
  const r = calculateSunOutage({ ...BASE, orbit: { type: 'ephem' } }, { orbitSource: fakeSource(130.5, span) })
  assert.equal(r.error, false)
  assert.equal(r.coverageDays, 21, 'coverageDays = ' + r.coverageDays)
  assert.deepEqual(r.model.ephemSpan, { start: new Date(span.startMs).toISOString(), end: new Date(span.endMs).toISOString() })

  // 上面那段区间不含北京站的事件日（秋季日凌落在分点后半个月），事件截断要另找一段覆盖事件的区间才验得到：
  // 覆盖「首个事件日 − 1 天 ~ 峰值日」，看事件是否被如实截掉一头
  const pk = probe.peakRecord.date, d0 = probe.dailyResults[0].date
  const span2 = { startMs: Date.parse(d0 + 'T00:00:00Z') - 86400e3, endMs: Date.parse(pk + 'T00:00:00Z') + 86400e3 }
  const r2 = calculateSunOutage({ ...BASE, orbit: { type: 'ephem' } }, { orbitSource: fakeSource(130.5, span2) })
  assert.equal(r2.error, false)
  assert.ok(r2.totalDays > 0 && r2.totalDays < probe.totalDays, `截断后事件 ${r2.totalDays} 天（全程 ${probe.totalDays} 天）`)
  for (const d of r2.dailyResults) {
    const t = Date.parse(d.date + 'T00:00:00Z')
    assert.ok(t >= span2.startMs && t + 86400e3 <= span2.endMs, '事件日落在覆盖区间外：' + d.date)
    const q = probe.dailyResults.find((z) => z.date === d.date)
    assert.ok(Math.abs(sec(d.peakTimeUTC) - sec(q.peakTimeUTC)) <= 1, d.date + ' 区间内的天应与全程一致')
  }
  console.log(`  覆盖区间：184 天里 ${r.coverageDays} 天有星历；截到 ${r2.coverageDays} 天时事件由 ${probe.totalDays} 天减到 ${r2.totalDays} 天，区间内逐日不变`)
}

/* ── 10. 性能读数（只打印，不断言——机器差异大） ─────────────────────── */
{
  const t0 = process.hrtime.bigint()
  calculateSunOutage({ ...BASE, satLon: SLOT })
  const msSlot = Number(process.hrtime.bigint() - t0) / 1e6
  const ctx = { satTrack: new Map(), orbitSource: orbitSource(SPEC) }
  const t1 = process.hrtime.bigint()
  calculateSunOutage({ ...BASE, orbit: SPEC }, ctx)
  const msFirst = Number(process.hrtime.bigint() - t1) / 1e6
  const t2 = process.hrtime.bigint()
  calculateSunOutage({ ...BASE, orbit: SPEC }, ctx)
  const msHit = Number(process.hrtime.bigint() - t2) / 1e6
  console.log(`  耗时：定轨 ${msSlot.toFixed(1)} ms/季 · 星历首算 ${msFirst.toFixed(0)} ms · 缓存命中 ${msHit.toFixed(0)} ms`)
}

/* ── 11. v5.3 太阳亮温：野边山回归谱本身 ──────────────────────────────────
 * 系数是终值（docs/research/solar-flux-fit/coef.json），这里只验模型的三条硬性质：
 * 恒等锚点、对 RSTN 独立台站的交叉验证、以及固定 F10.7 下 T_b 随频率单调下降。
 */
const D_1AU = 2 * 0.26656                        // 1 AU 太阳视直径 °（与引擎同一常量）
{
  for (const F of [67, 100, 120, 200]) {
    assert.ok(Math.abs(solarFluxAt(2.8, F) - F) < 1e-9, `2.8 GHz 恒等锚点破了：F=${F} → ${solarFluxAt(2.8, F)}`)
  }

  // RSTN 三站 2026-09-16 正午实测（附录 A 表 3；F10.7 同日 DRAO 观测约 100）
  const RSTN = [[4.995, (147 + 141 + 131) / 3], [8.8, (270 + 258) / 2], [15.4, 542]]
  for (const [f, obs] of RSTN) {
    const dev = Math.abs(solarFluxAt(f, 100) / obs - 1)
    assert.ok(dev <= 0.06, `${f} GHz 对 RSTN 实测偏差 ${(dev * 100).toFixed(1)}% > 6%`)
  }

  for (const F of [67, 120, 200]) {
    let prev = Infinity, bad = 0
    for (let f = 1; f <= 300; f += 0.05) {
      const t = solarTempAt(f, F, D_1AU)
      if (t > prev + 1e-9) { bad = f; break }
      prev = t
    }
    assert.equal(bad, 0, `F=${F} 时 T_b 在 ${bad} GHz 处不再单调下降`)
  }

  // 17 GHz 以上的锚定：35 / 80 GHz 用的是 NoRP 手册的标定常量，静日亮温必须落回文献量级
  const t17 = solarTempAt(17, 67, D_1AU), t35 = solarTempAt(35, 67, D_1AU), t300 = solarTempAt(300, 67, D_1AU)
  assert.ok(t17 > 10000 && t17 < 10800, '静日 17 GHz 亮温 ' + t17.toFixed(0))
  assert.ok(Math.abs(t35 - 9380) <= 50, '静日 35 GHz 亮温 ' + t35.toFixed(0))
  assert.ok(t300 > 6000 && t300 < 6300, '静日 300 GHz 亮温 ' + t300.toFixed(0))
  console.log(`  v5.3 谱：静日 17/35/300 GHz = ${t17.toFixed(0)} / ${t35.toFixed(0)} / ${t300.toFixed(0)} K，RSTN 三频偏差 ≤ 6%`)
}

/* ── 12. legacy 档与改前逐位相同 ────────────────────────────────────────
 * 三个数是改造【之前】从当前代码里跑出来的（f = 3.95 / 12.5 / 19.45，F10.7 = 120，视直径 0.533°）。
 * 金标准 sunOutage.test.mjs 整批用例靠的就是这条路径，这里把内核单独钉一遍。
 */
{
  const PIN = [[3.95, 42225.483066733854], [12.5, 10554.607261465262], [19.45, 8055.10335116402]]
  for (const [f, k] of PIN) {
    assert.equal(solarTempLegacy(f, 120, 0.533), k, `legacy ${f} GHz`)
    assert.equal(solarTempAt(f, 120, 0.533, 'legacy'), k, `solarTempAt legacy 分派 ${f} GHz`)
  }
  const a = calculateSunOutage({ ...BASE, satLon: SLOT, solarModel: 'legacy' })
  const b = calculateSunOutage({ ...BASE, satLon: SLOT, solarModel: 'legacy', f107: 120 })
  assert.equal(a.model.solarModel, 'legacy')
  assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), 'legacy 档下显式传 F10.7=120 与不传应逐位相同')
}

/* ── 13. 缺省档 vs legacy：Ku 12.5 GHz 高 15~40%，F10.7 出处如实回显 ──── */
{
  const norp = solarTempAt(12.5, 120, D_1AU)
  const leg = solarTempLegacy(12.5, 120, D_1AU)
  const up = norp / leg - 1
  assert.ok(up > 0.15 && up < 0.40, `Ku 12.5 GHz 缺省档比 legacy 高 ${(up * 100).toFixed(1)}%（应在 15~40%）`)

  const r = calculateSunOutage({ ...BASE, satLon: SLOT })
  assert.equal(r.model.solarModel, 'norp', '缺省档应是 norp')
  assert.equal(r.model.f107Source, 'default', '没传 f107Meta 时来源是 default')
  assert.equal(r.model.f107, 120)
  assert.equal(r.model.f107At, null)
  assert.equal(r.model.f107Low, null)

  const META = { source: 'predicted', at: '2026-09', fetchedAt: '2026-09-21T03:00:00.000Z', low: 120.4, high: 137 }
  const m = calculateSunOutage({ ...BASE, satLon: SLOT, f107: 129.6, f107Meta: META })
  assert.equal(m.model.f107, 129.6)
  assert.equal(m.model.f107Source, META.source)
  assert.equal(m.model.f107At, META.at)
  assert.equal(m.model.f107FetchedAt, META.fetchedAt)
  assert.equal(m.model.f107Low, META.low)
  assert.equal(m.model.f107High, META.high)

  // F10.7 真的进了算式：谷底 / 峰年的太阳亮温与窗口天数都该跟着走
  const lo = calculateSunOutage({ ...BASE, satLon: SLOT, f107: 70 })
  const hi = calculateSunOutage({ ...BASE, satLon: SLOT, f107: 200 })
  assert.ok(hi.model.solarTemp > lo.model.solarTemp, 'F10.7 高的那档太阳亮温应更高')
  assert.ok(hi.totalDays >= lo.totalDays, 'F10.7 高的那档事件天数不应更少')
  console.log(`  缺省档：Ku 12.5 GHz 比 legacy 高 ${(up * 100).toFixed(1)}%；F10.7 70→200 时 ${lo.model.solarTemp}→${hi.model.solarTemp} K、${lo.totalDays}→${hi.totalDays} 天`)
}

/* ── 14. equinoxDateOf：与 calculateSunOutage 回的分点日逐字相同 ───────── */
{
  for (const y of [2019, 2026, 2033]) {
    for (const s of ['vernal', 'autumnal']) {
      const r = calculateSunOutage({ ...BASE, satLon: SLOT, year: y, season: s })
      assert.equal(equinoxDateOf(y, s), r.equinoxDate, `${y} ${s} 分点日`)
    }
  }
  console.log(`  equinoxDateOf：2019 / 2026 / 2033 两季共 6 个分点日与引擎逐字相同`)
}

console.log('sunOutageModes: 星历档 / 纯几何档 / ctx 缓存 / 返回形状 / 轨道源缝 / v5.3 太阳亮温 全部通过')
