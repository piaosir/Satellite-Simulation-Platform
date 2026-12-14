// Ground terminals only. ITU-R P.676-13 Annex 2 §1.2 / §2.3 and P.2145-0
// annual maps. A high station remains a surface station at the supplied AMSL.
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
function unavailable(error) {
  return { A: null, Ao: null, Aw: null, error, method: null };
}

// Budget convention only. Do not cache this as a P.676 prediction or
// propagate invalid temperature/pressure estimates into the noise budget.
function zeroGas(hSurf, pGas) {
  return { A: 0, Ao: 0, Aw: 0, hSurf, agl: 0, pGas, method: 'high-altitude-zero' };
}

/**
 * f in GHz, el geometric elevation in degrees, hsKm height AMSL, pPct annual
 * exceedance percentage. raw:true requests the standalone gas quantile.
 * P/T/rhoMean/VMean/e are annual means (e from P.676-13 Table 3);
 * Pp/Tp/rho/V/ep use the selected probability. All pressures are hPa.
 */
function gaseousAttenuationSite({ f, el, lat, lon, hsKm, pPct, raw = false, zeroInvalidHighGas = false }) {
  if (![f, el, lat, lon, pPct].every(Number.isFinite) || Math.abs(lat) > 90 ||
      el < 0 || el > 90 || f < 1 || f > 350) return unavailable('P.676 参数超出范围');
  const hs = hsKm ?? terrainKm(lat, lon);
  if (!Number.isFinite(hs)) return unavailable('P.1511 海拔高度缺失');
  const pGas = raw ? pPct : gasProbability(pPct);
  if (!(pGas >= 0.01 && pGas <= 99)) return unavailable('气体吸收超越概率超出范围');
  const key = [f, el, lat, lon, hs, pGas].join('|');
  if (cache.has(key)) return cache.get(key);

  let climate;
  try {
    climate = annualClimate(lat, lon, hs, pGas);
  } catch (err) {
    return unavailable('P.2145 气象数据不可用');
  }
  let gas;
  if (el >= 5) {
    // P.676-13 (32–34), (40–41). Do not substitute a median for a mean.
    const { P, T, rhoMean, Pp, Tp, rho, V } = climate;
    gas = p676.slantPathStatistical({ f, el, P, T, rho: rhoMean, Pp, Tp, rhop: rho, V });
  } else {
    // P.676-13 Annex 1 §2.2.1 (11–19b) explicitly permits P.835-7 Annex 1
    // in the absence of sounding data. A reference profile is not a CCDF.
    if (hs >= 100 && zeroInvalidHighGas) return zeroGas(hs, pGas);
    if (hs < 0 || hs >= 100) return unavailable('P.676 分层射线路径高度超出范围');
    gas = p676.slantPathLayered(f, require('./p618scint.js').gasElevation(el, hs), hs, 100);
  }
  if (![gas.Ao, gas.Aw, gas.A].every(v => Number.isFinite(v) && v >= 0)) {
    // The statistical model can fail at different heights for different
    // frequencies and percentiles. Check that changing only height resolves it.
    if (zeroInvalidHighGas && hs > 0 && (hs >= 100 || Number.isFinite(
      gaseousAttenuationSite({ f, el, lat, lon, hsKm: 0, pPct, raw }).A
    ))) return zeroGas(hs, pGas);
    return unavailable('P.676 气体衰减无效');
  }
  const out = Object.freeze({
    ...climate, ...gas, pGas, hSurf: hs, agl: 0,
    method: el >= 5 ? 'annex2-stat' : 'annex1-layered',
    profile: el >= 5 ? 'P.2145-0' : 'P.835-7 Annex 1'
  });
  if (cache.size >= 4000) cache.clear();
  cache.set(key, out);
  return out;
}

module.exports = { gasProbability, terrainKm, gaseousAttenuationSite };
