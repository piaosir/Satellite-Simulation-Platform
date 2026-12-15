// P.2041 云柱和闪烁闸，P.676 分层路径与地面站统计法的分离。
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const p2041 = require('../utils/itu/p2041.js')
const gs = require('../utils/itu/gasSite.js')
const core = require('../index.js')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (extra ? `  (${extra})` : ''))
  cond ? pass++ : fail++
}
const quiet = (fn) => { const l = console.log; console.log = () => {}; try { return fn() } finally { console.log = l } }

console.log('=== ITU-R P.2041-1 机载终端 ===\n')

// §4.3 / §4.5 判据
{
  ok('云柱：雨高以下 100%', p2041.cloudLiquidFraction(2, 4.5) === 1 && p2041.cloudLiquidFraction(4.5, 4.5) === 1)
  ok('云柱：雨高→6 km 线性（5.25 km 处 50%）', Math.abs(p2041.cloudLiquidFraction(5.25, 4.5) - 0.5) < 1e-12)
  ok('云柱：6 km 及以上 0', p2041.cloudLiquidFraction(6, 4.5) === 0 && p2041.cloudLiquidFraction(10, 4.5) === 0)
  ok('云柱：雨高已高于 6 km 时过雨高即 0', p2041.cloudLiquidFraction(6.3, 6.2) === 0 && p2041.cloudLiquidFraction(6.1, 6.2) === 1)
  ok('闪烁：雨高以下照算、以上忽略', p2041.scintillationApplies(4, 4.5) && !p2041.scintillationApplies(4.6, 4.5))
}

const rd = (f) => readFileSync(join(ROOT, 'resources/itu', f))
const haveData = ['p837_r001_v2.bin', 'topo_v1.bin', 'p836_v2.bin', 'p840_logn_v1.bin'].every((f) => existsSync(join(ROOT, 'resources/itu', f)))
if (haveData) {
  quiet(() => core.loadFullPrecisionData({ rain: rd('p837_r001_v2.bin'), elev: rd('topo_v1.bin'), vapor: rd('p836_rho_v1.bin'), vapor2: rd('p836_v2.bin'), cloud: rd('p840_logn_v1.bin') }))

  // 高空不再对地表气象做线性外推。直接从实际机高积分。
  {
    const g0 = gs.gaseousAttenuationSite({ f: 20, el: 62.74, lat: 23.13, lon: 113.26, hsKm: 0.02, pPct: 0.5 })
    const g10 = gs.gaseousAttenuationSite({ f: 20, el: 62.74, lat: 23.13, lon: 113.26, hsKm: 10, pPct: 0.5 })
    ok('地面气象取站址海拔', g10.agl === 0 && g10.hSurf === 10)
    ok('氧气与水汽分项闭合', Math.abs(g10.Ao + g10.Aw - g10.A) < 1e-12)
    ok('10 km：P.835 参考大气、无虚假年分位数', g10.method === 'annex1-layered' && g10.V == null &&
      g10.Aw < g0.Aw * 0.1 && Math.abs(g10.rhoMean - 7.5*Math.exp(-5))<1e-10)
    // 离地不足 0.1 km 按地面站（楼顶天线 / 手填海拔与平滑地形之差），且门限两侧无可见跳变
    const ter = gs.terrainKm(39.9, 116.4)
    const lo = gs.gaseousAttenuationSite({ f: 20, el: 40, lat: 39.9, lon: 116.4, hsKm: ter + 0.0999, pPct: 0 })
    const hi = gs.gaseousAttenuationSite({ f: 20, el: 40, lat: 39.9, lon: 116.4, hsKm: ter + 0.1001, pPct: 0 })
    ok('离地 < 0.1 km 按地面站（离地高度出 0）', lo.agl === 0 && hi.agl === 0)
    ok('0.1 km 门限两侧气体衰减相差 < 1%', Math.abs(hi.A / lo.A - 1) < 0.01, `${lo.A.toFixed(4)} / ${hi.A.toFixed(4)} dB`)
    ok('10 km：气体总衰减 < 0.15 dB（地面约 1 dB）', g10.A < 0.15 && g0.A > 0.8, `${g0.A.toFixed(3)} → ${g10.A.toFixed(3)} dB`)
  }

  const KA = { frequencyBand: 'Ka', orbitPosition: 95 } // 广州仰角在 P.618 雨致 XPD 适用范围内
  const base = {
    centerFrequency: 30, rxCenterFrequency: 20, latitude: 39.9, longitude: 116.4, uplinkAvailability: 100,
    rxLatitude: 23.13, rxLongitude: 113.26, rxRainRate: 83, rxDownlinkAvailability: 99.5,
    rxAntennaDiameter: 0.6, rxAntennaEfficiency: 60, rxFeederLoss: 0.3, rxReceiverNoiseTemp: 75,
    rxAntennaNoiseTempMode: '自动', downlinkPolarization: 'L'
  }
  const run = (altM, sat = KA) => quiet(() => core.computeLinkMode(sat, Object.assign({}, base, { rxAltitude: altM }), { mode: 'power', powerW: 10 })).data
  const g = run(core.geoAutoFill(23.13, 113.26).altitude || 0), a = run(10000)
  ok('机高 10 km：P.2041 §4.3–4.5 超过云顶和雨高', a.exact.downlinkRainAttenuationResult === 0 &&
    a.exact.downlinkCloudAttenuation === 0 && a.exact.downlinkScintillationResult === 0 &&
    a.downlinkCloudStatus === 'above-cloud' && a.downlinkScintillationStatus === 'above-rain')
  ok('高站 10 km：系统噪温约 120 K（晴空系统噪温）', +a.systemNoiseTempKResult > 115 && +a.systemNoiseTempKResult < 130 && +g.systemNoiseTempKResult > +a.systemNoiseTempKResult,
    `${g.systemNoiseTempKResult} → ${a.systemNoiseTempKResult} K`)
  const dCN = +a.downlinkThermalCN - +g.downlinkThermalCN
  const high = run(10000, { ...KA, orbitPosition: 110.5 })
  ok('高站 10 km（99.5%，功放固定 10 W）：110.5°E 下行热噪 C/N > 17 dB，95°E 相对地面提高超过 10 dB', +high.downlinkThermalCN > 17 && dCN > 10,
    `110.5°E ${high.downlinkThermalCN} dB，95°E 地面 ${g.downlinkThermalCN} → 10 km ${a.downlinkThermalCN} dB`)
  ok('地面站：云柱 100%、闪烁照算（与机载修正无关）', +g.downlinkCloudAttenuation > 0.2 && +g.downlinkScintillationResult > 0.1,
    `云 ${g.downlinkCloudAttenuation}、闪烁 ${g.downlinkScintillationResult} dB`)

  // 雨衰页同一判据
  const rp = core.calculateRainAttenuation({ lat: 23.13, lon: 113.26, satLon: 110.5, freq: 20, pol: 'C', diameter: 0.6, efficiency: 60, availability: 99.5, altitude: 10000, systemNoiseTemp: 150, direction: 'down' })
  ok('雨衰页 10 km：云雨闪烁与预算一致、气体分层积分', rp.rainAtten === 0 && rp.cloudAtten === 0 &&
    rp.scintillation === 0 && rp.gasAtten>0 && rp.gasAtten<0.15 &&
    Math.abs(rp.gasAtten-high.exact.downlinkAtmosphericAttenuationResult)<1e-9, `气体 ${rp.gasAtten.toFixed(3)} dB`)
} else {
  ok('随包数据缺失', false)
}

console.log(`\n=== ${pass} passed, ${fail} failed ===`)
process.exit(fail ? 1 : 0)
