import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const require = createRequire(import.meta.url)
const { annualClimate } = require('../data/p2145.js')
const { gaseousAttenuationSite } = require('../utils/itu/gasSite.js')
const { weibullWaterVapour } = require('../utils/itu/p676.js')
const { OXYGEN_LINES, WATER_VAPOUR_LINES } = require('../utils/itu/p676Lines.js')
const { P676_PART1, P676_PART2 } = require('../utils/p676Data.js')
const fixture = require('./fixtures/itu-valex-8.3.0/p2145-0.json')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

// All published Part 1/2 coefficients and Annex 1 Tables 1/2, parsed independently
// from ITU TXT and PDF. Hash the numeric rows in source order (not source whitespace).
const grids = [OXYGEN_LINES.concat(WATER_VAPOUR_LINES), P676_PART1, P676_PART2]
for (const [i, grid] of grids.entries()) assert.equal(digest(JSON.stringify(grid)), fixture.coefficients[i].gridSha256)
const dir = new URL('../../../resources/itu/p2145/', import.meta.url)
const meta = JSON.parse(readFileSync(new URL('manifest.json', dir)))
assert.equal(Object.keys(meta.files).length, 15)
for (const [file, expected] of Object.entries(meta.files)) assert.equal(digest(readFileSync(new URL(file, dir))), expected)

const errors = {}
function compare(group, actual, expected) {
  assert.equal(actual.length, expected.length)
  for (const [i, value] of actual.entries()) {
    const err = Math.abs(value - expected[i])
    const rel = err / Math.abs(expected[i])
    const stats = errors[group] ??= { n: 0, maxRelative: 0, maxAbsolute: 0 }
    stats.n++
    stats.maxRelative = Math.max(stats.maxRelative, rel)
    stats.maxAbsolute = Math.max(stats.maxAbsolute, err)
    assert.ok(Number.isFinite(value) && rel <= 1e-9, [group, i, value, expected[i], rel].join(' '))
  }
}

// SG3 Rev 8.3.0, P.2145 CLIMATIC_MAPS_GAS_ATT rows 23–101, cases 1/2.
// Monthly maps (case 3) are outside the annual link-budget input domain.
for (const [lat, lon, hs, p, ...expected] of fixture.annual) {
  const c = annualClimate(lat, lon, hs, p)
  compare('P.2145', [c.rhoMean, c.P, c.T, c.VMean, c.rho, c.Pp, c.Tp, c.V, c.kV, c.lambdaV], expected)
}

// P.676 A_Gas_A2_STAT rows 24–100. Only station geometry, frequency and
// probability are input. No workbook meteorology is passed to production.
for (const [lat, lon, hsKm, f, el, pPct, gammaO, ho, Ao, Kw, Aw, A] of fixture.stat) {
  const g = gaseousAttenuationSite({ lat, lon, hsKm, f, el, pPct, raw: true })
  compare('P.676 coefficients', [g.gammaO, g.ho, g.Kw], [gammaO, ho, Kw])
  compare('P.676 dB', [g.Ao, g.Aw, g.A], [Ao, Aw, A])
  assert.equal(g.A, g.Ao + g.Aw)
}

// P.676 A_Gas_A2_Weib rows 21–35, including both poles and longitude endpoints.
for (const [lat, lon, hs, p, f, lambda, k, zenith] of fixture.weib) {
  const c = annualClimate(lat, lon, hs, p)
  compare('Weibull', [c.lambdaV, c.kV], [lambda, k])
  compare('Weibull dB', [weibullWaterVapour(f, 90, c.P, c.T, c.rhoMean, p, c.lambdaV, c.kV)], [zenith])
}

const station = { lat: 31.5, lon: 35.5, hsKm: -0.4, f: 19.7, el: 30, pPct: 0.001 }
const normal = gaseousAttenuationSite(station)
assert.equal(normal.pGas, 5)
assert.equal(normal.hSurf, -0.4)
assert.equal(normal.agl, 0)
assert.equal(gaseousAttenuationSite({ ...station, raw: true }).A, null)
const belowSea = gaseousAttenuationSite({ ...station, el: 2 })
assert.equal(belowSea.method,'annex1-layered')
assert.equal(belowSea.hSurf,-0.4)
assert.ok(belowSea.A > gaseousAttenuationSite({ ...station, el: 2, hsKm:0 }).A)
assert.throws(()=>annualClimate(40,112,47,50),/P\.2145/)
assert.equal(gaseousAttenuationSite({ ...station, f: 350.01 }).A, null)
assert.deepEqual(annualClimate(-30.125, -180, 0.7, 0.75), annualClimate(-30.125, 180, 0.7, 0.75))
console.log('SG3 Rev 8.3.0 annual gas', errors)
