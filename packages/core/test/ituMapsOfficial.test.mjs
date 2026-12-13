// ITU-R SG3 ValEx Rev 8.3.0. The fixture records workbook sheet names,
// source columns and row numbers. No site values are supplied to the queries.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const fixtures = require('./fixtures/itu-maps-valex.json')
const { getMap, setMapDirectory } = require('../data/ituMaps.js')
const { getNwet, getPL, getPLAllMonths } = require('../data/nwet.js')
const { getIsothermHeight } = require('../utils/isothermHeight.js')
const { queryRainRate } = require('../utils/rainRate.js')
const { queryElevation, geoidUndulation } = require('../utils/elevation.js')
const { calculateCloudAttenuation, cloudMassAbsorptionKL, getLiquidWater, CLOUD_PROBABILITIES } = require('../utils/itu/p840.js')
const dir = fileURLToPath(new URL('../../../resources/itu/', import.meta.url))
const manifest = require('../../../resources/itu/maps.json')
for (const name of Object.keys(manifest.files)) assert.ok(getMap(name), name)
assert.deepEqual(CLOUD_PROBABILITIES, manifest.files['p840_annual.bin'].layers.slice(0, -2))
// The official P.837-7 precomputed R001 table is bit-identical in -8.
// ValEx rows 22–61 use the full monthly method and are a different prediction.
const rain = manifest.files['p837_r001_v2.bin']
assert.equal(rain.sources[0].sha256, rain.identicalSource.sha256)
assert.equal(rain.sources[0].sha256, '360cc6fa81df0403ba00a881cc2e0d58cd67123187dd3244f79273bdb330e553')

function check(sheet, count, columns, tolerance, calculate) {
  const { cases, first } = fixtures[sheet]
  assert.equal(cases.length, count)
  let worst = 0
  for (const [i, row] of cases.entries()) {
    const actual = calculate(...row)
    const expected = row[columns]
    const error = Math.abs(actual - expected)
    assert.ok(error <= tolerance, sheet + ' row ' + (i + first) + ': ' + actual + ' vs ' + expected)
    worst = Math.max(worst, error)
  }
  console.log(sheet, count, calculate.name, 'max |Δ|', worst)
}

check('P.453-14 Nwet', 8, 2, 1e-10, getNwet)
check('P.837-7 Rp', 8, 2, 1e-10, (lat, lon) => queryRainRate(lat, lon).rainRate)
check('P.839-4 Rain_Height', 8, 2, 1e-12, getIsothermHeight)
check('P.839-4 Rain_Height', 8, 3, 1e-12, (lat, lon) => getIsothermHeight(lat, lon) + 0.36)
check('P.1511 TOPO', 15, 2, 1e-8, (lat, lon) => queryElevation(lat, lon).altitude)
check('P.1511 TOPO', 15, 3, 1e-8, geoidUndulation)
check('P840_9_L', 36, 3, 1e-12, getLiquidWater)
check('P.840-9 A_Clouds', 32, 5, 1e-12, (lat, lon, p, f) => cloudMassAbsorptionKL(f))
check('P.840-9 A_Clouds', 32, 6, 1e-12, getLiquidWater)
check('P.840-9 A_Clouds', 32, 7, 1e-12, (lat, lon, p, f, el) => calculateCloudAttenuation(f, el, p, lat, lon))

for (const lat of [-90, -45, 0, 45, 90]) {
  for (const query of [getNwet, getIsothermHeight, geoidUndulation,
    (a, b) => queryElevation(a, b).altitude, (a, b) => queryRainRate(a, b).rainRate,
    (a, b) => getLiquidWater(a, b, 5)]) {
    assert.ok(Number.isFinite(query(lat, 180)))
    assert.equal(query(lat, 180), query(lat, -180))
    assert.equal(query(lat, 359), query(lat, -1))
  }
}
assert.ok(queryElevation(31.5, 35.5).altitude < 0)
assert.ok(queryElevation(28, 86.9).altitude > 5000)
assert.equal(queryRainRate(23, 30).rainRate, 0)
assert.equal(queryRainRate(23, 30).success, true)
assert.ok(Number.isNaN(getLiquidWater(45, 0, 0.00999)))
assert.ok(Number.isNaN(calculateCloudAttenuation(20, 4.99999, 5, 45, 0)))
assert.ok(Number.isFinite(calculateCloudAttenuation(20, 5, 5, 45, 0)))
assert.ok(Number.isNaN(calculateCloudAttenuation(201, 5, 5, 45, 0)))
setMapDirectory(resolve(dir, 'missing'))
assert.equal(queryRainRate(23, 30).success, false)
assert.ok(Number.isNaN(queryRainRate(23, 30).rainRate))
assert.ok(Number.isNaN(getLiquidWater(45, 0, 1)))
assert.equal(queryElevation(45, 0).success, false)
setMapDirectory(dir)
assert.equal(queryRainRate(23, 30).success, true)

// P.453-14 Beta_XX_v1.txt, independent source cells at 45°N/0° and 75°N/0°.
// P.618-14 (50) uses four months or two months, not the all-month maximum.
assert.equal(getPL(45, 0), 6.51083)
assert.equal(getPLAllMonths(45, 0), 6.51083)
assert.equal(getPL(75, 0), 0.0)
assert.equal(getPLAllMonths(75, 0), 0.0527417)
