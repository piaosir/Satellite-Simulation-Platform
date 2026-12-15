// Ground sites use P.676-13 Annex 2 and P.2145 annual maps when applicable.
// A P.835 profile integral is an estimate, not an annual gas quantile.
const p676 = require('./p676.js');
const { annualClimate } = require('../../data/p2145.js');
const elevation = require('../elevation.js');

// ITU-R P.618-14 §2.5 (68). p = 0 is the platform's engineering clear-sky
// case, using median gas absorption. It is not a zero-percent quantile.
function gasProbability(pPct) {
  if (pPct === 0) return 50;
  if (!(pPct >= 0.001 && pPct <= 50)) return null;
  return Math.max(pPct, 5);
}

function terrainKm(lat, lon) {
  const result = elevation.queryElevation(lat, lon);
  return result?.success && Number.isFinite(result.altitude) ? result.altitude / 1000 : null;
}

const cache = new Map();
const profiles = new Map();
function unavailable(error) {
  return { A: null, Ao: null, Aw: null, error, method: null };
}

function layeredElevation(el,hs) {
  const { apparentMrad } = require('./p618scint.js');
  const rad = Math.PI/180;
  if (el <= 5) return apparentMrad(el,hs)/(1000*rad);
  // 高仰角的分层路径仍需站端视仰角。按平行分层 Snell 定律，
  // n_s cos(θ_app) = n_top cos(θ_geo)。用 P.834 (14) 在 5° 求等效
  // 折射率比，避免把低角近似直接外推到天顶（会产生 >90° 的视仰角）。
  const ratio = Math.cos(apparentMrad(5,hs)/1000)/Math.cos(5*rad);
  return Math.acos(ratio*Math.cos(el*rad))/rad;
}

function referencePath(f, el, hs, highFrequencyBudget) {
  // Reference layers are independent of p, lat and lon. Share the integral
  // across raw/clear/annual queries and all probabilities of an orbit bin.
  const key = [f, el, hs].join('|');
  if (profiles.has(key)) return profiles.get(key);
  const apparent = layeredElevation(el,hs);
  const gas = p676.slantPathLayered(f, apparent, hs, 100, undefined, highFrequencyBudget);
  const { P, T, rho } = p676.anchoredProfile()(hs);
  const path = { ...gas, P, T, rhoMean:rho, e:rho*T/216.7, apparent };
  if (profiles.size >= 4000) profiles.clear();
  profiles.set(key, path);
  return path;
}

/**
 * f in GHz, el geometric elevation in degrees, hsKm height AMSL, pPct annual
 * exceedance percentage. raw:true requests the standalone gas quantile.
 * P/T/rhoMean/VMean/e are annual means (e from P.676-13 Table 3);
 * Pp/Tp/rho/V/ep use the selected probability. All pressures are hPa.
 */
function gaseousAttenuationSite({ f, el, lat, lon, hsKm, pPct, raw = false, engineering = false, airborne = false, highFrequencyBudget = false }) {
  if (![f, el, lat, lon, pPct].every(Number.isFinite) || Math.abs(lat) > 90 ||
      el < 0 || el > 90 || f < (engineering ? 0.1 : 1) || (!highFrequencyBudget && f > 350)) return unavailable('P.676 参数超出范围');
  const hs = hsKm ?? terrainKm(lat, lon);
  if (!Number.isFinite(hs)) return unavailable('P.1511 海拔高度缺失');
  const pGas = raw ? pPct : gasProbability(pPct);
  if (!(pGas >= 0.01 && pGas <= 99)) return unavailable('气体吸收超越概率超出范围');
  if (hs < -0.5 || hs >= 100) return unavailable('P.676 分层射线路径高度超出范围');
  const key = [f, el, lat, lon, hs, pGas, engineering, airborne].join('|');
  if (cache.has(key)) return cache.get(key);

  let climate, gas;
  let reason = hs >= 9 || airborne ? 'altitude' : f < 1 || f > 350 ? 'frequency' : el < 5 ? 'elevation' : null;
  if (!reason) {
    try {
      climate = annualClimate(lat, lon, hs, pGas);
    } catch (err) {
      if (!engineering) return unavailable('P.2145 气象数据不可用');
      reason = 'climate';
    }
  }
  const valid = g => [g.Ao, g.Aw, g.A].every(v => Number.isFinite(v) && v >= 0);
  if (!reason) {
    // P.676-13 (32–34), (40–41). Do not substitute a median for a mean.
    const { P, T, rhoMean, Pp, Tp, rho, V } = climate;
    gas = p676.slantPathStatistical({ f, el, P, T, rho: rhoMean, Pp, Tp, rhop: rho, V });
    if (!valid(gas)) {
      if (!engineering) return unavailable('P.676 气体衰减无效');
      reason = 'stat-invalid';
    }
  }
  if (reason) {
    // P.676-13 Annex 1 §2.2.1 (11–19b) explicitly permits P.835-7 Annex 1
    // in the absence of sounding data. A reference profile is not a CCDF.
    climate = null;
    gas = referencePath(f, el, hs, highFrequencyBudget);
    if (!valid(gas)) return unavailable('P.676 分层气体衰减无效');
    if (engineering && reason === 'elevation') {
      // 低仰角的标准廓线给出各气体的路径倍率，却没有该站年度水汽柱。
      // 对每种气体令 γ_site(h,p)≈c(p)γ_ref(h)，由 5° 的 Annex 2 统计
      // 光学厚度定标 c。积分线性使 c 与传播方向无关。保留两项独立倍率，
      // 避免在 5° 突然切换站址和季节。严格 Annex 1 接口仍直接给参考廓线。
      const site = gaseousAttenuationSite({ f,el:5,lat,lon,hsKm:hs,pPct:pGas,raw:true,engineering });
      if (site.method === 'annex2-stat') {
        const ref = referencePath(f,5,hs);
        if (!(ref.Ao>0 && ref.Aw>0)) return unavailable('P.676 参考气柱无效');
        const Ao = site.Ao * (gas.Ao/ref.Ao), Aw = site.Aw * (gas.Aw/ref.Aw);
        gas = { Ao, Aw, A:Ao+Aw, apparent:gas.apparent, layers:gas.layers,
          P:site.P, T:site.T, rhoMean:site.rhoMean, e:site.e, VMean:site.VMean,
          Pp:site.Pp, Tp:site.Tp, rho:site.rho, ep:site.ep, V:site.V };
        if (!valid(gas)) return unavailable('P.676 气柱衰减无效');
        reason = 'column';
      }
    }
  }
  const out = Object.freeze({
    ...climate, ...gas, pGas, hSurf: hs, agl: 0,
    method: reason === 'column' ? 'annex1-column' : reason ? 'annex1-layered' : 'annex2-stat',
    status: reason ? 'estimated' : 'ok', reason,
    profile: reason === 'column' ? 'P.835-7 / P.2145-0' : reason ? 'P.835-7 Annex 1' : 'P.2145-0'
  });
  if (cache.size >= 4000) cache.clear();
  cache.set(key, out);
  return out;
}

module.exports = { gasProbability, terrainKm, gaseousAttenuationSite };
