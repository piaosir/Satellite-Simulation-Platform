// ITU-R P.676-13 气体吸收（itu/p676.js + itu/gasSite.js）测试。运行：npm test
//
// 外部金标准：ITU-R SG3 验证算例 ValEx Rev 8.3.0 的 P.676-13 全部六张表（fixtures/itu-valex-8.3.0/p676-13.json）：
//   SpAtt 350 个频点（Annex 1 逐线 γo / γw）、A_Gas_A1_2.2.1a/b 三例（分层射线）、A2_INST 10 例、
//   A2_STAT 年 77 + 月 77 例、A2_Weib 15 例。A2_STAT / Weib 的气象输入取表内给定值（P.2145），故验的是公式本身。
// 关键不变式：
//   ① 六张表全部逐例达标（相对容差 1e-9；仅分层路径长度另计 2e-12 km 的绝对容差）。
//   ② 引擎取值口径（gasSite）：p = 100 − 可用度；p < 5% 取 A_G(5%)（P.618-14 式 68），晴空取 50%；
//      θ ≥ 5° 走 Annex 2 统计法，θ < 5° 走 Annex 1 分层射线；统计参数取 P.2145-0。
//   ③ 旧闭式（P.676-9/10 式 22/23）已不在任何路径上：SpAtt 12 GHz 的 γw 与旧口径相差 > 10%。
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', '..')
const p676 = require('../utils/itu/p676.js')
const gs = require('../utils/itu/gasSite.js')
const wv = require('../data/waterVaporGrid.js')
const lc = require('../utils/linkCalculator.js')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (extra ? `  (${extra})` : ''))
  cond ? pass++ : fail++
}
const rel = (a, b) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-300)
const V = JSON.parse(readFileSync(join(HERE, 'fixtures', 'itu-valex-8.3.0', 'p676-13.json'), 'utf8')).sheets

console.log('=== ITU-R P.676-13（ValEx Rev 8.3.0）===\n')

// ① SG3 ValEx Rev 8.3.0. Cached Excel numbers are used without rounding.
// Keep errors for unlike quantities separate, particularly dB and dB/km.
const { P676_PART1, P676_PART2 } = require('../utils/p676Data.js')
const errors = new Map()
function check(group, actual, expected, absTol = 0) {
  if (!errors.has(group)) errors.set(group, { count: 0, abs: 0, rel: 0, bad: 0 })
  const m = errors.get(group)
  m.count++
  const error = Math.abs(actual - expected)
  m.abs = Math.max(m.abs, error)
  m.rel = Math.max(m.rel, rel(actual, expected))
  if (!Number.isFinite(actual) || !Number.isFinite(expected) || error > absTol + 1e-9 * Math.abs(expected)) {
    if (!m.bad) console.error('First mismatch', group, m.count, actual, expected)
    m.bad++
  }
}
function compareValues(group, actual, expected) {
  if (actual.length !== expected.length) throw Error(group + ' column count')
  actual.forEach((value, i) => check(group, value, expected[i]))
}
const [pDry, pressureVapour, temperature] = V.spAtt.input
ok('SpAtt C34:F383 and E19:I28, N19:R28', V.spAtt.rows.length === 350 && V.spAtt.examples.length === 5)
for (const [f, go, gw, g] of V.spAtt.rows) {
  const o = p676.gammaOxygen(f, pDry, pressureVapour, temperature)
  const w = p676.gammaWaterVapour(f, pDry, pressureVapour, temperature)
  compareValues('SpAtt γo, γw, γ (dB/km)', [o, w, o + w], [go, gw, g])
}
// SG3 also tabulates first-line strength and shape separately at five frequencies.
// These are internal to the spectrum sum, so evaluate eqs. (3)–(9) independently.
const { OXYGEN_LINES, WATER_VAPOUR_LINES } = require('../utils/itu/p676Lines.js')
for (const [f, no, nw, go, gw, so, fo, width, sw, fw] of V.spAtt.examples) {
  const [oxygenF, a1, a2, a3, a4, a5, a6] = OXYGEN_LINES[0]
  const [waterF, b1, b2, b3, b4, b5, b6] = WATER_VAPOUR_LINES[0]
  const theta = 300 / temperature
  const unbroadened = b3 * 1e-4 * (pDry * theta ** b4 + b5 * pressureVapour * theta ** b6)
  const shape = (fi, df, shift) => [fi - f, fi + f].reduce((sum, x) =>
    sum + (df - shift * x) / (x * x + df * df), 0) * f / fi
  const oxygenWidth = Math.hypot(a3 * 1e-4 * (pDry * theta ** (0.8 - a4) + 1.1 * pressureVapour * theta), 0.0015)
  const waterWidth = 0.535 * unbroadened + Math.sqrt(0.217 * unbroadened ** 2 + 2.1316e-12 * waterF ** 2 / theta)
  const common = (pDry + pressureVapour) * theta ** 0.8
  compareValues('SpAtt first-line parameters', [
    a1 * 1e-7 * pDry * theta ** 3 * Math.exp(a2 * (1 - theta)),
    shape(oxygenF, oxygenWidth, (a5 + a6 * theta) * 1e-4 * common),
    5.6e-4 * common,
    b1 * 0.1 * pressureVapour * theta ** 3.5 * Math.exp(b2 * (1 - theta)),
    shape(waterF, waterWidth, 0)
  ], [so, fo, width, sw, fw])
  const o = p676.gammaOxygen(f, pDry, pressureVapour, temperature)
  const w = p676.gammaWaterVapour(f, pDry, pressureVapour, temperature)
  compareValues('SpAtt N″', [o / (0.182 * f), w / (0.182 * f)], [no, nw])
  compareValues('SpAtt examples (dB/km)', [o, w], [go, gw])
}

// The public profile callback receives the actual midpoint selected by the
// integrator. Reconstruct the ray independently from each official layer
// thickness and its calculated index. The workbook does not give Ao and Aw
// separately for these three paths, so integrate its component columns as well.
ok('A1 2.2.1a/b path count', V.annex1.rows.length === 3)
V.annex1.rows.forEach(([f, lower, upper, el, total, bending], index) => {
  const rows = V.annex1.layers[index]
  const reference = p676.anchoredProfile()
  let previousAngle, invariant, height = lower, bend = 0, oxygen = 0, water = 0, count = 0
  const result = p676.slantPathLayered(f, el, lower, upper, h => {
    const [i, delta, radius, rMid, bottom, mid, P, T, rho, pd, e, n, beta, alpha, length, go, gw, g] = rows[count++]
    const layer = reference(h)
    const sp = p676.specificAttenuation(f, layer.P, layer.T, layer.rho)
    const eta = p676.refractiveIndex(sp.p, sp.e, layer.T)
    const r = 6371 + height
    check('A1 layer number', i, count + (index === 0 ? 0 : 488))
    check('A1 layer thickness (km)', 2 * (h - height), delta)
    compareValues('A1 geometry (km)', [r, 6371 + h, height, h], [radius, rMid, bottom, mid])
    compareValues('A1 pressure (hPa)', [layer.P, sp.p, sp.e], [P, pd, e])
    check('A1 temperature (K)', layer.T, T)
    check('A1 water vapour (g/m³)', layer.rho, rho)
    check('A1 refractive index', eta, n)
    compareValues('A1 specific attenuation (dB/km)', [sp.gammaO, sp.gammaW, sp.gammaO + sp.gammaW], [go, gw, g])
    invariant ??= eta * r * Math.cos(el * Math.PI / 180)
    const b = Math.asin(invariant / (eta * r))
    const a = Math.asin(r * Math.sin(b) / (r + delta))
    compareValues('A1 angles (rad)', [b, a], [beta, alpha])
    if (previousAngle != null) bend += b - previousAngle
    previousAngle = a
    // Rationalized eq. (17) avoids subtracting two Earth-scale distances.
    const d = delta * (2 * r + delta) / ((r + delta) * Math.cos(a) + r * Math.cos(b))
    check('A1 length (km)', d, length, 2e-12)
    oxygen += length * go
    water += length * gw
    height += delta
    return layer
  })
  ok('A1 ' + V.annex1.layerRanges[index], count === [922, 182, 434][index] && result.layers === count && rows.length === count)
  check('A1 bending (rad)', bend, bending)
  compareValues('A1 components (dB)', [result.Ao, result.Aw], [oxygen, water])
  check('A1 total (dB)', result.A, total)
})

ok('A2_INST C24:AG33', V.a2Inst.rows.length === 10)
for (const [P, T, f, rho, el, total, e, pd, go, ao, bo, co, dox, ho, oz, Ao, gw, hw, wz, Aw] of V.a2Inst.rows) {
  const r = p676.slantPathInstant(f, el, P, T, rho)
  const sp = p676.specificAttenuation(f, P, T, rho)
  compareValues('A2_INST pressure (hPa)', [sp.e, sp.p], [e, pd])
  compareValues('A2_INST coefficients', p676.interpPart(P676_PART1, f), [ao, bo, co, dox])
  compareValues('A2_INST heights (km)', [r.ho, r.hw], [ho, hw])
  compareValues('A2_INST specific attenuation (dB/km)', [r.gammaO, r.gammaW], [go, gw])
  compareValues('A2_INST components (dB)', [r.ho * r.gammaO, r.hw * r.gammaW, r.Ao, r.Aw], [oz, wz, Ao, Aw])
  check('A2_INST total (dB)', r.A, total)
}
for (const key of ['a2StatAnnual', 'a2StatMonthly']) {
  ok(key + ' rows', V[key].rows.length === 77)
  for (const [f, el, P, T, rho, Pp, Tp, rhop, Vp, total, e, pd, go, ao, bo, co, dox, ho, oz, Ao, av, bv, cv, dv, kw, wz, Aw] of V[key].rows) {
    const r = p676.slantPathStatistical({ f, el, P, T, rho, Pp, Tp, rhop, V: Vp })
    const sp = p676.specificAttenuation(f, P, T, rho)
    compareValues(key + ' pressure (hPa)', [sp.e, sp.p], [e, pd])
    compareValues(key + ' coefficients', [...p676.interpPart(P676_PART1, f), ...p676.interpPart(P676_PART2, f)], [ao, bo, co, dox, av, bv, cv, dv])
    check(key + ' gammaO (dB/km)', r.gammaO, go)
    check(key + ' ho (km)', r.ho, ho)
    check(key + ' Kw', r.Kw, kw)
    compareValues(key + ' components (dB)', [r.ho * r.gammaO, r.Kw * Vp, r.Ao, r.Aw], [oz, wz, Ao, Aw])
    check(key + ' total (dB)', r.A, total)
  }
}
ok('A2_Weib rows', V.a2Weibull.rows.length === 15)
for (const [f, P, T, rho, p, lam, k, Az, av, bv, cv, dv, kw, el, Aw] of V.a2Weibull.rows) {
  compareValues('A2_Weib coefficients', [...p676.interpPart(P676_PART2, f), p676.waterVapourMassAbsorption(f, P, T, rho)], [av, bv, cv, dv, kw])
  check('A2_Weib zenith (dB)', p676.weibullWaterVapour(f, 90, P, T, rho, p, lam, k), Az)
  if (typeof el === 'number') check('A2_Weib slant (dB)', p676.weibullWaterVapour(f, el, P, T, rho, p, lam, k), Aw)
}
for (const [group, m] of errors) ok(group, m.bad === 0, JSON.stringify(m))

// ③ 旧闭式已出局：12 GHz γw 逐线 vs 旧式(23) 相差 > 10%
{
  // 旧 P.676-9/10 式 (23)，仅作对照
  const rp = 1023.22288878634 / 1013.25, rt = 288.15 / 288.15, rho = 7.5, f = 12
  const eta1 = 0.955 * rp * Math.pow(rt, 0.68) + 0.006 * rho
  const g = (fi) => 1 + ((f - fi) / (f + fi)) ** 2
  const old = (3.98 * eta1 / ((f - 22.235) ** 2 + 9.42 * eta1 * eta1) * g(22) + 11.96 * eta1 / ((f - 183.31) ** 2 + 11.14 * eta1 * eta1)
    + 0.081 * eta1 / ((f - 321.226) ** 2 + 6.29 * eta1 * eta1) + 3.66 * eta1 / ((f - 325.153) ** 2 + 9.22 * eta1 * eta1)
    + 25.37 * eta1 / (f - 380) ** 2 + 17.4 * eta1 / (f - 448) ** 2 + 844.6 * eta1 / (f - 557) ** 2 * g(557)
    + 290 * eta1 / (f - 752) ** 2 * g(752) + 8.3328e4 * (0.735 * rp + 0.0353 * rho) / (f - 1780) ** 2 * g(1780)) * f * f * rho * 1e-4
  const now = p676.gammaWaterVapour(12, 1013.25, 9.97288878634, 288.15)
  ok('旧闭式 γw(12 GHz) 比逐线偏高 > 10%（已弃用）', old / now - 1 > 0.10, `${(100 * (old / now - 1)).toFixed(1)}%`)
}

// 瞬时口径包装（实时气象分支用）
{
  const z = lc.calculateAtmosphericAttenuation(20, undefined, 1005, 293, 12)
  ok('不给仰角 = 天顶（Annex 2 §1.1 + §2.1）', rel(z, p676.slantPathInstant(20, 90, 1005, 293, 12).A) < 1e-12, z.toFixed(4))
  ok('θ = 30° = Annex 2 瞬时法', rel(lc.calculateAtmosphericAttenuation(20, 30, 1005, 293, 12), p676.slantPathInstant(20, 30, 1005, 293, 12).A) < 1e-12)
  // 瞬时包装不知道柱水汽，分层廓线水汽标高取 P.835 的 2 km，与 Annex 2 方法 1 的 h_w 不是同一个假设，
  // 另有平地 1/sinθ 与球面路径之差。
  const a499 = lc.calculateAtmosphericAttenuation(20, 4.99, 1005, 293, 12), a5 = lc.calculateAtmosphericAttenuation(20, 5, 1005, 293, 12)
  ok('5° 两侧（分层射线 vs Annex 2）相差 < 15%', Math.abs(a499 / a5 - 1) < 0.15, `${a499.toFixed(3)} / ${a5.toFixed(3)} dB`)
  const a0 = lc.calculateAtmosphericAttenuation(20, 0, 1005, 293, 12), a2 = lc.calculateAtmosphericAttenuation(20, 2, 1005, 293, 12)
  ok('低仰角单调：0° > 2° > 4.99°', a0 > a2 && a2 > a499, `${a0.toFixed(2)} / ${a2.toFixed(2)} / ${a499.toFixed(2)} dB`)
}

// ② 引擎取值口径
{
  ok('p 档：晴空 0 → 50%，0.1 → 5%，4.99 → 5%，10 → 10%，100 → 超范围',
    gs.gasProbability(0) === 50 && gs.gasProbability(0.1) === 5 && gs.gasProbability(4.99) === 5 && gs.gasProbability(10) === 10 && gs.gasProbability(100) === null)

  // P.2145 独立于 P.836
  const fb = gs.gaseousAttenuationSite({ f: 20, el: 40, lat: 23.13, lon: 113.26, hsKm: 0.02, pPct: 0.1 })
  ok('P.836 未注入时亦能查询 P.2145 年度 CCDF', fb.method === 'annex2-stat' && fb.A > 0, `${fb.A.toFixed(3)} dB`)

  const BIN = join(ROOT, 'resources/itu/p836_v2.bin')
  if (existsSync(BIN)) {
    const b = readFileSync(BIN)
    wv.setDataV2(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
    const site = { f: 20, el: 40, lat: 23.13, lon: 113.26, hsKm: 0.02 }
    const at = (pPct, el) => gs.gaseousAttenuationSite(Object.assign({}, site, { pPct }, el === undefined ? {} : { el }))
    const r01 = at(0.1), r5 = at(5), r10 = at(10), r50 = at(50), rc = at(0)
    ok('θ ≥ 5° 走 Annex 2 统计法', r5.method === 'annex2-stat')
    ok('p < 5% 取 A_G(5%)（P.618-14 式 68）', r01.A === r5.A)
    ok('晴空（可用度 100%）取 50% 中值', rc.A === r50.A && rc.pGas === 50)
    ok('A_G 随 p 增大而减小（5% > 10% > 50%）', r5.A > r10.A && r10.A > r50.A, `${r5.A.toFixed(3)} / ${r10.A.toFixed(3)} / ${r50.A.toFixed(3)} dB`)
    ok('水汽项 = K_w·V(p)/sinθ', rel(r5.Aw, p676.waterVapourMassAbsorption(20, r5.P, r5.T, r5.rhoMean) * r5.V / Math.sin(40 * Math.PI / 180)) < 1e-12)
    const low = at(5, 3)
    ok('θ < 5° 走 Annex 1 分层射线', low.method === 'annex1-layered' && low.A > r5.A, `${low.A.toFixed(2)} dB @3°`)
    // Below 5° the published standard profile is independent of the requested CCDF.
    for (const p of [0, 5]) {
      const a = at(p, 4.999), b = at(p, 5)
      const reference = p676.slantPathLayered(site.f, require('../utils/itu/p618scint.js').gasElevation(4.999,site.hsKm), site.hsKm, 100)
      ok(`P.676 分层 / 统计法适用边界 p=${p}`, a.A === reference.A && b.method === 'annex2-stat')
    }
    // 广州 Ka 20 GHz 晴空：旧口径（ρ90 干端）只有 ~0.41 dB @ 62.7°；新口径用 V(50%) 中值
    const geo = gs.gaseousAttenuationSite({ f: 20, el: 62.74, lat: 23.13, lon: 113.26, hsKm: 0.02, pPct: 0 })
    ok('广州 20 GHz 晴空气体衰减落在 0.6~1.2 dB（旧 ρ90 口径 0.41 dB 偏干）', geo.A > 0.6 && geo.A < 1.2, `${geo.A.toFixed(3)} dB`)
  } else {
    ok('p836_v2.bin 缺失（跳过统计法断言）', true)
  }
}

console.log(`\n=== ${pass} passed, ${fail} failed ===`)
process.exit(fail ? 1 : 0)
