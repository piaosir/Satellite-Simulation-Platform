// ITU-R P.618-14 §2.2.1.1. 输入角度 °，高度 km，频率 GHz，年超越概率 %。
const { getIsothermHeight } = require('../isothermHeight.js');
const { getCoefficients, polarizationTilt } = require('./p838.js');
const { normalizeP } = require('./probability.js');
const RAD = Math.PI / 180;

// Step 10，式 (8)。纬度取绝对值，指数中的 θ 是弧度，分段点为度。
function rainBeta(p, latDeg, elevDeg) {
  if (p >= 1 || Math.abs(latDeg) >= 36) return 0;
  const beta = -0.005 * (Math.abs(latDeg) - 36);
  return elevDeg >= 25 ? beta : beta + 1.8 - 4.25 * Math.sin(elevDeg * RAD);
}

function scaleRainAttenP618_14(A001, p, latDeg, elevDeg) {
  p = normalizeP(p);
  if (p === 0 || (p > 5 && p <= 50)) return 0; // 晴空，或 §2.5 式 (66) 不含降雨分量
  if (!(p >= 0.001 && p <= 5 && Number.isFinite(A001) && A001 >= 0)) return NaN;
  if (A001 === 0 || p === 0.01) return A001;
  const beta = rainBeta(p, latDeg, elevDeg);
  const exponent = -(0.655 + 0.033 * Math.log(p) - 0.045 * Math.log(A001)
                    - beta * (1 - p) * Math.sin(elevDeg * RAD));
  return A001 * (p / 0.01) ** exponent;
}

// ITU-R P.839-4 式 (1)，即使无降雨也保留实际雨高。
function rainHeightKm(latitude, longitude) {
  return getIsothermHeight(latitude, longitude) + 0.36;
}

// 式 (1)、(2)。实际路径高度差不超过零时不穿越雨层。
function rainSlantLength(deltaKm, el) {
  if (deltaKm <= 0) return 0;
  const s = Math.sin(el * RAD);
  return el >= 5 ? deltaKm / s : 2 * deltaKm / (Math.sqrt(s * s + 2 * deltaKm / 8500) + s);
}

// hR 可由独立验证、站址测量给定，缺省查官方地图。τ 为当地极化倾角。
function calculateSinglePathRainAttenuation(R001, freq, pol, latitude, longitude, orbitPos, altitude, elevOverride, tauDeg, hR) {
  let el = elevOverride;
  if (el == null && orbitPos != null) {
    const c = Math.cos(latitude * RAD) * Math.cos((orbitPos - longitude) * RAD);
    el = Math.atan2(c - 0.15127, Math.sqrt(1 - c * c)) / RAD;
  }
  // Steps 1–4，式 (1)–(3)
  const h0 = hR == null ? getIsothermHeight(latitude, longitude) : hR - 0.36;
  if (hR == null && Number.isFinite(h0)) hR = h0 + 0.36;
  const tau = polarizationTilt(pol, tauDeg);
  const out = { hR, h0, tau, A001: null, status: 'missing' };
  if (![el, hR, altitude, latitude, tau, R001, freq].every(Number.isFinite)) return out;
  if (!(el >= 0 && el <= 90 && freq >= 1 && freq <= 55 && R001 >= 0 && Math.abs(latitude) <= 90)) {
    return { ...out, status: 'range' };
  }
  const dh = hR - altitude;
  const s = Math.sin(el * RAD);
  const Ls = rainSlantLength(dh, el);
  const LG = el === 90 ? 0 : Ls * Math.cos(el * RAD);
  // Step 5，式 (4)，P.838-3 式 (1)
  const [k, alpha] = getCoefficients(freq, pol, el, tau);
  const gamma = k * R001 ** alpha;
  Object.assign(out, { status: 'ok', Ls, LG, k, alpha, gamma });
  if (dh <= 0 || R001 === 0) return { ...out, A001: 0, LE: 0 };

  // Steps 6–7，式 (5)。LG/cosθ 等于 Ls，天顶不再发生 0/0。
  const r001 = 1 / (1 + 0.78 * Math.sqrt(LG * gamma / freq) + 0.38 * Math.expm1(-2 * LG));
  const zeta = Math.atan2(dh, LG * r001) / RAD;
  const LR = zeta > el ? Ls * r001 : dh / s;
  const chi = Math.max(36 - Math.abs(latitude), 0);
  const term = -31 * Math.expm1(-el / (1 + chi)) * Math.sqrt(LR * gamma) / (freq * freq);
  const v001 = 1 / (1 + Math.sqrt(s) * (term - 0.45));
  // Steps 8–9，式 (6)、(7)
  const LE = LR * v001;
  return { ...out, r001, zeta, LR, chi, v001, LE, A001: gamma * LE };
}

module.exports = { scaleRainAttenP618_14, calculateSinglePathRainAttenuation, rainHeightKm, rainSlantLength, rainBeta };
