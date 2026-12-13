// SG3 Rev8.3.0 cached worksheet values and SHA-256 are in fixtures/sg3-paths.json.
// Ranges C20:P83, C23:U86, K25:R114 (+ C25:J25/S25:T25), C21:R68, C23:O76, D28:AA81, C21:T84.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const data = require('./fixtures/sg3-paths.json')
const { interpolateP838, getCoefficients } = require('../utils/itu/p838.js')
const { calculateSinglePathRainAttenuation: rain, scaleRainAttenP618_14: scale, rainBeta } = require('../utils/itu/p618rain.js')
const { xpdTerms, rainXpd } = require('../utils/itu/p618xpd.js')
const { scintillation, deepTerms, shallowTerms } = require('../utils/itu/p618scint.js')
const { queryElevation } = require('../utils/elevation.js')
const { queryRainRate } = require('../utils/rainRate.js')
const { getPL, getPLAllMonths } = require('../data/nwet.js')
const { getMap, bilinear } = require('../data/ituMaps.js')
const { weightedExceedance, orbitalMargin } = require('../utils/ngsoElevStats.js')
const { exceedance } = require('../utils/itu/probability.js')
const max = {}
function check(label, value, ref, tolerance = 1e-9 * Math.abs(ref)) {
  const error = Math.abs(value - ref)
  assert.ok(Number.isFinite(value) && error <= tolerance, label + ' ' + value + ' vs ' + ref + ' ± ' + tolerance)
  max[label] = Math.max(max[label] || 0, error)
}
function columns(obj, keys, references) {
  keys.split(' ').forEach((key, i) => check(key, obj[key], references[i]))
}

for (const row of data['P.838-3 Sp.Att']) {
  const [, , , el, f, R, tau] = row
  const [k, alpha] = getCoefficients(f, tau, el)
  columns({ ...interpolateP838(f), k, alpha }, 'k_H k_V alpha_H alpha_V k alpha', row.slice(7))
  check('gammaR', k * R ** alpha, row.at(-1))
}

// A_Rain A18 explicitly requests the worksheet R0.01 for the formula check.
// Separately compare automatic P.837-8 gridded input with the workbook's P.837-7 Annex 1 method.
let mapDifference = 0, differentMethod = 0
for (const row of data['P.618-14 A_Rain']) {
  const [lat, lon, orbit, hs, f, el, tau, p, , R, , , , , , , , beta, Ap] = row
  const a = rain(R, f, tau, lat, lon, orbit, hs, el)
  check('hR', a.hR, row[8])
  columns(a, 'Ls LG gamma r001 v001 LE A001', row.slice(10))
  check('betaRain', rainBeta(p, lat, el), beta)
  check('A_Rain', scale(a.A001, p, lat, el), Ap)
  const grid = queryRainRate(lat, lon)
  assert.equal(grid.success, true)
  const auto = rain(grid.rainRate, f, tau, lat, lon, orbit, hs, el)
  const diff = Math.abs(scale(auto.A001, p, lat, el) - Ap)
  assert.ok(Number.isFinite(diff))
  if (Math.abs(grid.rainRate - R) <= 1e-9) assert.ok(diff < 0.001)
  if (diff > 0.001) differentMethod++
  mapDifference = Math.max(mapDifference, diff)
}

for (const row of data['P.618-14 A_Scint']) {
  const [lat, lon, hsKm, , f, el, D, eta, p, Nwet] = row
  const q = { lat, lon, hsKm, f, el, D, eta, p }
  const s = scintillation(q)
  columns(s, 'Nwet sigmaRef L x g sigma', row.slice(9))
  check('A_Scint', s.A, row.at(-1))
  check('A_Scint', scintillation({ ...q, Nwet }).A, row.at(-1))
  assert.equal(s.status, p === 0.01 ? 'sg3' : 'ok')
}

// The two low-angle sheets provide pL and path type C0, but omit hs and Nwet.
// Obtain the latter from P.1511 and P.453. For workbook angles <0.5°, check the
// equations independently AND require the public model to reject the angle.
const lowAngleDiff = {}
for (const deep of [true, false]) {
  const sheet = deep ? 'P.618-14 A_scint_Deep' : 'P.618-14 A_Scint_Shallow'
  const diff = lowAngleDiff[sheet] = { inRange: 0, differentSeason: 0, maxDb: 0 }
  for (const row of data[sheet]) {
    const [lat, lon, pL, month, f, el, p] = row
    const C0 = row[deep ? 10 : 11]
    const hsKm = queryElevation(lat, lon).altitude / 1000
    // SG3 uses the worst of all twelve monthly Beta maps (months 2, 6 and 4).
    // §2.4.2 instead selects seasonal months 2/5/8/11, or 5/8 beyond 60°.
    const allMonthPL = getPLAllMonths(lat, lon)
    check('pL', allMonthPL, pL)
    check('worst month pL', bilinear(getMap('p453_pl.bin'), lat, lon, month - 1), pL)
    const q = { lat, lon, pL: allMonthPL, f, el, p, hsKm, waterFraction: (C0 - 76) / 6 }
    assert.equal(deepTerms({ ...q, pL: undefined }, p).pL, getPL(lat, lon))
    if (!deep) Object.assign(q, { D: row[7], eta: row[8] })
    const base = deepTerms(q, p)
    const result = deep ? base : shallowTerms(q, p, base)
    check('thetaDeg', result.theta * 0.18 / Math.PI, row[deep ? 7 : 9])
    if (deep) columns(result, 'theta nu C0 Kw', row.slice(8))
    else {
      columns(result, 'theta C0 theta1 dA1 A2 dA2 numerator denominator dx theta2 alpha beta', row.slice(10))
      // Eq. (58) uses log10(e). The workbook uses e truncated to 2.7182818284.
      // Propagate just that difference through gamma = (A'2/A2 - alpha - 2 beta delta)/delta².
      const delta = result.theta2 - result.theta1
      check('workbookSlope', -59.5 * Math.log10(2.7182818284) / (1 + result.theta1), row[13])
      const gammaError = Math.abs(result.dA1 - row[13]) / (25 * delta ** 2)
      check('gammaCubic', result.gamma, row[22], gammaError + 1e-9 * Math.abs(row[22]))
    }
    check(sheet, result.A, row.at(-1))
    if (el < 0.5) assert.equal(scintillation(q).status, 'range')
    else {
      check(sheet, scintillation(q).A, row.at(-1))
      const auto = scintillation({ ...q, pL: undefined })
      // If seasonal pL shifts a deep row below 25 dB, the workbook has no D/η for shallow fading.
      if (deep && auto.status === 'missing') {
        assert.ok(deepTerms({ ...q, pL: undefined }, p).A < 25)
        continue
      }
      assert.ok(Number.isFinite(auto.A))
      diff.inRange++
      if (Math.abs(auto.pL - pL) > 1e-9) diff.differentSeason++
      else check('seasonal pL', auto.A, row.at(-1))
      diff.maxDb = Math.max(diff.maxDb, Math.abs(auto.A - row.at(-1)))
    }
  }
}

for (const row of data['P.618-14 XPD']) {
  const [, , , , p, f, el, tau, Ap] = row
  const terms = xpdTerms(Ap, f, tau, el, p)
  columns(terms, 'Cf Vf CA Ctau Ctheta Csigma XPDrain Cice XPD', row.slice(9))
  const actual = rainXpd(Ap, f, tau, el, exceedance(100 - p))
  if (el > 60) assert.equal(actual.status, 'range')
  else check('XPD', actual.XPD, row.at(-1))
}

// SG3 non-GSO: margin varies with slant range. The stored q_i are numerical
// inverses. Verify each against the forward model within 0.001 dB, then verify
// the annual weighted sum independently of the inversion resolution.
{
  const [lat, lon, hs, f, tau, orbit, margin, minEl, target, availability] = data.nonGSOsite
  const rows = data['P.618-14 A_Rain (non-GSO)'].slice(minEl)
  const R = queryRainRate(lat, lon).rainRate
  const bins = rows.map(([, w, , elDeg]) => ({ w: w / 100, elDeg }))
  const A001 = new Map(bins.map(({ elDeg }) => [elDeg, rain(R, f, tau, lat, lon, null, hs, elDeg).A001]))
  const attenAt = (el, p) => scale(A001.get(el), p, lat, el)
  const threshold = el => orbitalMargin(el, orbit, margin).margin
  const solve = offset => weightedExceedance({ bins, attenAt, threshold: el => threshold(el) + offset })
  const result = solve(0)
  let sum = 0
  for (const [index, row] of rows.entries()) {
    const [, w, normalized, el, distance, adjusted, q, contribution] = row
    check('w', w / result.visFrac, normalized)
    check('range', orbitalMargin(el, orbit, margin).slantKm, distance)
    check('margin', threshold(el), adjusted)
    check('A_Rain (non-GSO)', attenAt(el, q), adjusted, 0.001)
    check('inverse', attenAt(el, result.rows[index].q), adjusted)
    check('contribution', q * w / 100, contribution)
    sum += q * w / 100
  }
  check('sum', sum, target)
  check('availability', 100 - sum, availability)
  assert.ok(solve(+0.001).p <= target && target <= solve(-0.001).p)
  check('conditional', result.visibleP * result.visFrac, result.p)
  check('system', result.systemAvailability, result.visFrac * (100 - result.visibleP))
  console.log('SG3 non-GSO exceedance (%)', result.p, 'reference', target)
}

for (const f of [1, 2, 4.2, 6.175, 6.5, 11.75, 12.25, 14.25, 17.7, 19.7, 20.2, 27.5, 29.5, 30, 37.5, 40, 47.2, 50.2, 55]) {
  for (const el of [0.5, 4.99999, 5, 5.00001, 89.999999, 90]) {
    assert.deepEqual(getCoefficients(f, 'LHCP', el), getCoefficients(f, 'RHCP', el))
    assert.deepEqual(getCoefficients(f, 'V', el), getCoefficients(f, 'H', el, 90))
    for (const pol of ['H', 'V', 'C', 17.35]) {
      const a = rain(0.00001, f, pol, 0, -180, null, -0.4, el)
      assert.ok(Number.isFinite(a.A001) && a.A001 > 0)
    }
  }
}
assert.equal(rain(30, 56, 'H', 20, 179, null, 0, 20).status, 'range')
assert.equal(rain(null, 12, 'H', 20, 179, null, 0, 20).status, 'missing')
assert.equal(rain(0, 12, 'H', 20, 179, null, 0, 20).hR, rain(30, 12, 'H', 20, 179, null, 0, 20).hR)
assert.equal(rain(30, 12, 'H', 20, 179, null, 8, 20).A001, 0)
assert.equal(rainXpd(1, 12, 80, 70, 0.01).XPD, null)
assert.equal(rainXpd(1, 12, 80, 30, 0.0100001).XPD, null)
assert.equal(scintillation({ p: 0 }).A, 0)
assert.equal(scintillation({ p: 1, f: 2, el: 15 }).status, 'range')
assert.equal(scintillation({ p: 1, f: 20, el: 3, lat: 30, lon: 10, hsKm: 0 }).status, 'missing')
assert.equal(scintillation({ p: 1, f: 20, el: 45, D: 100, Nwet: 70 }).A, 0)
const site = { R001: 40, pol: 'H', lat: 30, lon: 110, altitude: 0, hR: 4 }
const a6 = rain(site.R001, 6, 'H', site.lat, site.lon, null, site.altitude, 30, 17, 4).A001
const x6 = rainXpd(a6, 6, 17, 30, 0.01).XPD
check('scaled XPD', rainXpd(1, 4, 17, 30, 0.01, site).XPD, x6 + 20 * Math.log10(1.5))
for (const [p, status] of [[0.001, 'total-only'], [0.01, 'sg3'], [0.0100001, 'ok'], [50, 'ok'], [50.00001, 'range']]) {
  assert.equal(scintillation({ p, f: 55, el: 5, D: 1, Nwet: 75 }).status, status)
}
console.log('SG3 max absolute errors:', max)
console.log('Seasonal pL vs SG3 all-month pL, in-range rows with complete inputs', lowAngleDiff)
console.log('P.837-8 R001 map vs SG3 P.837-7 Annex 1 R0.01, A_Rain difference (dB):', mapDifference, 'rows > 0.001 dB:', differentMethod)
