// ITU-R P.618-14 §4.1、§4.3。τ 与 P.838-3 同为相对站址当地水平面的极化倾角。
const { scaleRainAttenP618_14, calculateSinglePathRainAttenuation } = require('./p618rain.js');
const { normalizeP } = require('./probability.js');
const RAD = Math.PI / 180;

function calculatePolarizationAngle(stationLon, stationLat, satLon) {
  // GEO 线极化相对当地水平的转角按 180° 周期表示。赤道正下点采用零旋转约定。
  const dl = ((stationLon - satLon) % 360) * RAD;
  const a = Math.atan2(Math.sin(dl), Math.tan(stationLat * RAD)) / RAD;
  return a > 90 ? a - 180 : a < -90 ? a + 180 : a;
}

// §4.1 Step 8 后说明：4~6 GHz 先按同路径、同倾角重新计算 6 GHz 雨衰，再标度 XPD。
function rainAttenAt6GHz(p, elevDeg, ctx, tauDeg = ctx?.tauDeg) {
  if (!ctx || !(ctx.R001 > 0)) throw new Error('4~6 GHz 的雨致 XPD 缺少重算雨衰参数 rainCtx');
  const { A001 } = calculateSinglePathRainAttenuation(
    ctx.R001, 6, ctx.pol, ctx.lat, ctx.lon, ctx.orbitPos, ctx.altitude, elevDeg, tauDeg, ctx.hR
  );
  return scaleRainAttenP618_14(A001, p, ctx.lat, elevDeg);
}

// 式 (75) 仅规定以下四个时间百分比。先消除可用度换算引入的浮点误差，不擅自向相邻概率档取整。
const CANTING = new Map([[1, 0], [0.1, 5], [0.01, 10], [0.001, 15]]);

// §4.1 式 (71)–(78)。分离纯公式可独立核对 SG3 工作簿中超出正文仰角范围的行。
function xpdTerms(Ap, f, tau, el, p) {
  const Cf = f < 9 ? 60 * Math.log10(f) - 28.3 :
    f < 36 ? 26 * Math.log10(f) + 4.1 : 35.9 * Math.log10(f) - 11.3;
  const Vf = f < 9 ? 30.8 * f ** -0.21 : f < 20 ? 12.8 * f ** 0.19 :
    f < 40 ? 22.6 : 13 * f ** 0.15;
  const CA = Vf * Math.log10(Ap);
  const Ctau = -10 * Math.log10(1 - 0.484 * (1 + Math.cos(4 * tau * RAD)));
  const Ctheta = -40 * Math.log10(Math.cos(el * RAD));
  const Csigma = 0.0053 * CANTING.get(p) ** 2;
  const XPDrain = Cf - CA + Ctau + Ctheta + Csigma;
  const Cice = XPDrain * (0.3 + 0.1 * Math.log10(p)) / 2;
  return { Cf, Vf, CA, Ctau, Ctheta, Csigma, XPDrain, Cice, XPD: XPDrain - Cice };
}

function rainXpd(Ap, f, tau, el, p, rainCtx) {
  p = normalizeP(p);
  if (Ap === 0 || p === 0) return { status: 'clear', XPD: null };
  if (![Ap, f, tau, el, p].every(Number.isFinite)) return { status: 'missing', XPD: null };
  if (Ap < 0 || f < 4 || f > 55 || el < 0 || el > 60 || !CANTING.has(p)) {
    return { status: 'range', XPD: null };
  }
  if (f < 6) {
    const ap6 = rainAttenAt6GHz(p, el, rainCtx, tau);
    if (!(ap6 > 0)) return { status: 'missing', XPD: null };
    const terms = xpdTerms(ap6, 6, tau, el, p);
    // §4.3 式 (79)，相同倾角时极化项约掉。
    return { ...terms, status: 'scaled', ap6, XPD: terms.XPD - 20 * Math.log10(f / 6) };
  }
  return { ...xpdTerms(Ap, f, tau, el, p), status: 'ok' };
}

// 旧接口 Infinity 仅作为干扰功率和中的缺省项；对外使用 rainXpd 的数值与状态。
function calculateRainXPD_P618_14(Ap, f, tau, el, p, rainCtx) {
  const out = rainXpd(Ap, f, tau, el, p, rainCtx);
  return out.status === 'clear' ? Infinity : out.XPD;
}

module.exports = { calculatePolarizationAngle, rainAttenAt6GHz, calculateRainXPD_P618_14, rainXpd, xpdTerms };
