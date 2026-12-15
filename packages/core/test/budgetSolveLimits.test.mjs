// 再生式干扰上限、固定工作点扫描与功带平衡回代。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import * as regen from '../../../src/regen/regenParams.js'
import * as ngso from '../../../src/ngso/ngsoParams.js'
import { altFromSlant } from '../../../src/shared/slantRange.js'
import { solveAdv } from '../../../src/shared/advBalance.js'
import { reportDiagnosticTranslator } from '../../../src/shared/lbReportDiagnostics.js'

const require = createRequire(import.meta.url)
const { computeRegenUplinkMode: up, computeRegenDownlinkMode: down } = require('../utils/linkCalculatorRegen')
const { computeLinkMode: geo, computeLinkModeNGSO: ng } = require('../utils/modeSolver')
const { sweepLink, sweepLink2D, scanSlaTiers } = require('../utils/linkSweep')
const { resourceMetrics, isBalanceExtreme, balanceMarginOf } = require('../utils/budgetMetrics')
const translate = await reportDiagnosticTranslator('en')
const mapDir = fileURLToPath(new URL('../../../resources/itu/', import.meta.url))
const read = name => readFileSync(join(mapDir, name))
require('../index').loadFullPrecisionData({
  mapDir, rain: read('p837_r001_v2.bin'), elev: read('topo_v1.bin'),
  vapor: read('p836_rho_v1.bin'), vapor2: read('p836_v2.bin'), cloud: read('p840_logn_v1.bin')
})
const near = (v, expected) => assert.ok(Math.abs(v - expected) < 1e-10, `${v} ≠ ${expected}`)
const altitude = altFromSlant(12000, 10, 0)
const manual = {
  distanceMode: 'slantRange', rxDistanceMode: 'slantRange', slantRange: 12000, rxSlantRange: 12000,
  orbitAltitude: altitude, rxOrbitAltitude: altitude
}

function noSolution(result, code) {
  assert.equal(result.success, false)
  assert.equal(result.code, code)
  assert.equal(result.data, undefined)
  assert.equal(result.resolvedGT, undefined)
  assert.equal(result.resolvedMargin, undefined)
  assert.doesNotMatch(translate(result.message), /[\u4e00-\u9fff]/)
}

// 无法确定基准工作点时，不能改用设备值或把逐点重解作为固定工作点。
function checkScan(spec) {
  const common = {
    ...spec, keys: ['linkmargin'],
    x: { key: 'rxLatitude', min: 10, max: 20, steps: 3 },
    y: { key: 'rxLongitude', min: 110, max: 115, steps: 3 }
  }
  for (const sweep of [sweepLink, sweepLink2D]) {
    const r = sweep(common)
    assert.equal(r.ok, 0)
    assert.deepEqual(r.series, {})
    assert.match(r.message, /无解/)
  }
  const sla = scanSlaTiers({ ...common, samples: [{ up: 99.9, dn: 99.9 }] })
  assert.equal(sla.pin, null)
  assert.deepEqual(sla.rows, [])
  assert.match(sla.message, /无解/)
}

// 晴空、QPSK 3/4、RS 188/204。独立用码率推导 C/N 门限，以四个线性干扰分量求上限。
const threshold = 5.5 + 10 * Math.log10(2 * 3 / 4 * 188 / 204)
const f = regen.defaultsFor
for (const [run, target, factors] of [[up, 3, [30, 9, 26, 24]], [down, 12, [30, 25, 26, 21]]]) {
  const uplink = run === up
  const build = uplink ? regen.buildRegenParams : regen.buildRegenDownlinkParams
  const { satParams, linkParams } = build(
    { ...f(regen.SAT_FIELDS), ...(uplink ? { adjUplinkFactor: 9 } : {}) },
    { ...f(regen.CARRIER_FIELDS), calcMode: 'margin', margin: String(target) },
    f(uplink ? regen.TX_FIELDS : regen.RX_FIELDS), f(regen.ES_FIELDS))
  Object.assign(linkParams, manual)
  const opt = { mode: 'margin', captureInputs: true }
  const fail = run(satParams, linkParams, opt)
  noSolution(fail, 'INTERFERENCE_LIMIT')
  const ci = -10 * Math.log10(factors.reduce((sum, db) => sum + 10 ** (-db / 10), 0))
  near(fail.thresholdCN, threshold)
  near(fail.interferenceCN, ci)
  near(fail.maxMargin, ci - threshold)
  assert.equal(fail.targetMargin, target)
  const at = margin => run(satParams, { ...linkParams, margin }, opt)
  noSolution(at(fail.maxMargin), 'INTERFERENCE_LIMIT')
  const other = { ...satParams, [uplink ? 'aciDownlinkFactor' : 'aciUplinkFactor']: 5 }
  assert.deepEqual(run(other, linkParams, opt), fail)
  for (const margin of [uplink ? 1 : 11, fail.maxMargin - 1e-7]) {
    const solved = at(margin)
    assert.ok(solved.success, solved.message)
    near(solved.data.exact.linkmargin, margin)
    const pin = uplink ? { powerW: solved.data.exact.paRecommendation } : { gtDb: solved.resolvedGT }
    const replay = run(other, linkParams, { mode: 'power', ...pin })
    near(replay.data.exact.linkmargin, margin)
  }
  const spec = { engine: uplink ? 'regen-up' : 'regen-down', satParams, linkParams, opt }
  checkScan(spec)
  // 目标余量轴本身在改变工作点，有解和无解的点必须分别处理。
  const curve = sweepLink({ ...spec, x: { key: '_margin', min: target - 2, max: target, steps: 2 } })
  near(curve.series.linkmargin[0], target - 2)
  assert.equal(curve.series.linkmargin[1], null)
}

// NGSO 北京站大雨场景。用给定余量的预算独立反算平衡点，核对功放和各类扫描。
const g = ngso.defaultsFor
const rain = ngso.buildParams({ ...g(ngso.SAT_FIELDS), centerFrequency: '30', rxCenterFrequency: '20' },
  g(ngso.CARRIER_FIELDS), g(ngso.TX_FIELDS), g(ngso.RX_FIELDS), g(ngso.ES_FIELDS), g(ngso.ES_FIELDS))
Object.assign(rain.linkParams, manual, {
  altitude: 0, rxAltitude: 0, rainRate: 40, rxRainRate: 40, uplinkAvailability: 99.99, rxDownlinkAvailability: 99.99
})
const ref = ng(rain.satParams, rain.linkParams, { mode: 'margin' })
const x = ref.data.exact
const root = ref.resolvedMargin + 10 * Math.log10(x.allocBandwidthResult / x.PowerBWResult)
assert.ok(root < -50)
const restored = ng(rain.satParams, { ...rain.linkParams, margin: root }, { mode: 'margin' }).data.exact
near(restored.PowerBWResult / restored.allocBandwidthResult, 1)
near(resourceMetrics(ref.data).balanceMargin, root)
near(resourceMetrics(ref.data).balancePower, restored.paRecommendation)
const balanced = ng(rain.satParams, rain.linkParams, { mode: 'balance' })
assert.ok(balanced.success, balanced.message)
near(balanced.resolvedMargin, root)
near(balanced.data.exact.paRecommendation, restored.paRecommendation)
const grouped = solveAdv({ base: 'balance', picked: [{
  carrierId: 'c', bwKHz: x.allocBandwidthResult, pbwKHz: x.PowerBWResult, marginDb: ref.resolvedMargin
}] })
assert.ok(grouped.ok, grouped.message)
near(grouped.carriers[0].toDb, root)
const spec = {
  ...rain, engine: 'ngso', opt: { mode: 'balance' }, keys: ['linkmargin'],
  x: { key: 'rxLatitude', min: 10, max: 20, steps: 3 },
  y: { key: 'rxLongitude', min: 110, max: 115, steps: 3 }
}
for (const [sweep, count] of [[sweepLink, 3], [sweepLink2D, 9]]) {
  const scan = sweep(spec)
  assert.equal(scan.ok, count, scan.message)
  near(scan.pin.powerW, restored.paRecommendation)
  assert.ok(scan.series.linkmargin.every(Number.isFinite))
}
const sla = scanSlaTiers({ ...spec, samples: [{ up: 99.9, dn: 99.9 }] })
near(sla.pin.powerW, restored.paRecommendation)
assert.equal(sla.rows.length, 1)
assert.ok(sla.rows[0].ok, sla.rows[0].message)

// 用 Eb/N₀ 门限平移平衡点。±50 dB 只影响提示，超发按完整平衡点叠加。
// ±4000 dB 时，零余量对应的线性功率不可表示，最终平衡工作点仍然有限。
for (const run of [geo, ng]) {
  const sat = { frequencyBand: 'Ku', orbitPosition: 110.5 }
  const site = { longitude: 113, latitude: 23, rxLongitude: 112, rxLatitude: 24, ...manual, ebno: 6 }
  const anchor = run(sat, site, { mode: 'balance' }).resolvedMargin
  for (const edge of [-50, 50, -50.001, 50.001, -4000, 4000]) {
    const p = { ...site, ebno: site.ebno + anchor - edge, margin: 1e300 }
    for (const overDb of [0, 1.5]) {
      const opt = { mode: overDb ? 'overbalance' : 'balance', overDb }
      const r = run(sat, p, opt)
      assert.ok(r.success, r.message)
      near(r.resolvedMargin, edge + overDb)
      near(r.data.exact.PowerBWResult / r.data.exact.allocBandwidthResult, 10 ** (overDb / 10))
      near(resourceMetrics(r.data).balanceMargin, edge)
      assert.equal(isBalanceExtreme(r.resolvedMargin - (r.data.exact.overDb ?? 0)), Math.abs(edge) > 50)
    }
  }
  const power = run(sat, { ...site, margin: 1e300 }, { mode: 'power', powerW: 10 })
  near(power.data.exact.paRecommendation, 10)
  assert.equal(run(sat, site, { mode: 'power', powerW: Infinity }).success, false)
  // 门限极端到机器精度无法分辨平衡点时，回代失败仍不返回伪解。
  noSolution(run(sat, { ...site, ebno: 1e300 }, { mode: 'balance' }), 'NO_BALANCE')
  for (const overDb of [NaN, Infinity, -Infinity]) {
    noSolution(run(sat, site, { mode: 'overbalance', overDb }), 'NO_BALANCE')
  }
}

assert.equal(balanceMarginOf(Number.MAX_VALUE, -Number.MAX_VALUE), null)
assert.equal(resourceMetrics({ powerUsageRatio: 0, bandwidthUsageRatio: 1, linkmargin: -35 }).balanceMargin, null)
for (const overDb of [4000, -4000]) {
  const r = solveAdv({ picked: [{ carrierId: 'c', bwKHz: 1234, pbwKHz: 1500, marginDb: 1 }], overDb })
  assert.equal(r.ok, false)
  assert.equal(r.carriers[0].toDb, undefined)
}
console.log('再生式反解、固定工作点与功带平衡回代检查通过')
