// P.840-9 §3.2, §4.2.1. Annual integrated cloud liquid water from Part 01.
const { getMap, bilinear } = require('../../data/ituMaps.js');
const CLOUD_MAP = 'p840_annual.bin';
const CLOUD_PROBABILITIES = Object.freeze([
  0.01, 0.02, 0.03, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2, 3, 5, 10, 20, 30, 50, 60, 70, 80, 90, 95, 99, 100
]);

// P.840-9 式(12)(14)(16) 的修正因子系数
const KL_A1 = 0.1522, KL_A2 = 11.51, KL_A3 = -10.4912;
const KL_F1 = -23.9589, KL_F2 = 219.2096;
const KL_S1 = 3.2991e3, KL_S2 = 2.7595e6;
const KL_T = 273.75; // K

/**
 * 反误差函数 erfinv（Giles 2010 近似），用于对数正态分位数反算
 */
function erfinv(x) {
  const w0 = -Math.log((1 - x) * (1 + x));
  let p, w;
  if (w0 < 5) {
    w = w0 - 2.5;
    p = 2.81022636e-08;
    p = 3.43273939e-07 + p * w;
    p = -3.5233877e-06 + p * w;
    p = -4.39150654e-06 + p * w;
    p = 0.00021858087 + p * w;
    p = -0.00125372503 + p * w;
    p = -0.00417768164 + p * w;
    p = 0.246640727 + p * w;
    p = 1.50140941 + p * w;
  } else {
    w = Math.sqrt(w0) - 3;
    p = -0.000200214257;
    p = 0.000100950558 + p * w;
    p = 0.00134934322 + p * w;
    p = -0.00367342844 + p * w;
    p = 0.00573950773 + p * w;
    p = -0.0076224613 + p * w;
    p = 0.00943887047 + p * w;
    p = 1.00167406 + p * w;
    p = 2.83297682 + p * w;
  }
  // Refine Giles's initial approximation by Newton's method. Evaluate erf as
  // exp(-z²) times its positive-term series to avoid alternating cancellation.
  const z = p * x;
  const q = 2 * z * z;
  let sum = 1, term = 1;
  for (let n = 1; n <= 100; n++) {
    term *= q / (2 * n + 1);
    sum += term;
    if (term < Number.EPSILON * sum) break;
  }
  return z + (x * Math.sqrt(Math.PI) / 2 * Math.exp(z * z) - z * sum);
}
function erfcinv(y) {
  return erfinv(1 - y);
}

/**
 * ITU-R P.840-9 §2 式(2)–(10) 比衰减系数 Kl（双 Debye 模型，≤200 GHz）
 *   Kl = 0.819·f / [ε″·(1+η²)]，η=(2+ε′)/ε″，单位 (dB/km)/(g/m³)
 * @param {number} f 频率 GHz
 * @param {number} T 温度 K（式 14 采用 273.75）
 */
function cloudSpecificAttenuation(f, T) {
  const theta = 300 / T;
  const d = theta - 1;
  const e0 = 77.66 + 103.3 * d;
  const e1 = 0.0671 * e0;
  const e2 = 3.52;
  const fp = 20.20 - 146 * d + 316 * d * d;  // 主弛豫频率 GHz
  const fs = 39.8 * fp;                       // 次弛豫频率 GHz
  const rp = f / fp, rs = f / fs;
  const eImag = f * (e0 - e1) / (fp * (1 + rp * rp)) +
                f * (e1 - e2) / (fs * (1 + rs * rs));
  const eReal = (e0 - e1) / (1 + rp * rp) +
                (e1 - e2) / (1 + rs * rs) + e2;
  const eta = (2 + eReal) / eImag;
  return 0.819 * f / (eImag * (1 + eta * eta));
}

/**
 * ITU-R P.840-9 云液态水质量吸收系数 K_L(f)，式(12)/(14)/(16)（三式相同）
 *   K_L(f) = K_l(f, T = 273.75 K) · [A1·e^(−(f−f1)²/σ1) + A2·e^(−(f−f2)²/σ2) + A3]
 *   A1 = 0.1522, A2 = 11.51, A3 = −10.4912；f1 = −23.9589, f2 = 219.2096；σ1 = 3.2991×10³, σ2 = 2.7595×10⁶
 * ValEx Rev 8.3.0「P.840-9 A_Clouds」K_L(6/15/30/45 GHz) = 0.0311277818545 / 0.190113349078 / 0.707853958387 / 1.44305988658。
 * @param {number} f 频率 GHz（1~200）
 * @returns {number} dB/(kg/m²)，即 dB/mm
 */
function cloudMassAbsorptionKL(f) {
  const corr = KL_A1 * Math.exp(-((f - KL_F1) * (f - KL_F1)) / KL_S1)
             + KL_A2 * Math.exp(-((f - KL_F2) * (f - KL_F2)) / KL_S2)
             + KL_A3;
  return cloudSpecificAttenuation(f, KL_T) * corr;
}

/**
 * 对数正态法求液态水柱含量 Lred(p)（P.840-9 §3.3 式 15，仅对数正态近似）
 *   Lred = exp(m + σ·√2·erfcinv(2p/Pclw))，p<Pclw；否则 0
 * @param {number} pPercent 超越概率 %
 * @param {{m:number,sigma:number,Pclw:number}} params Pclw 单位 %
 * @returns {number} kg/m²
 */
function cloudLWCFromLognormal(pPercent, params) {
  const Pclw = params.Pclw;
  if (params.dry || Pclw <= 0.02 || pPercent >= Pclw) return 0;  // 云出现概率不足 → 无云
  const arg = 2 * pPercent / Pclw;                 // ∈(0,2)
  return Math.exp(params.m + params.sigma * Math.SQRT2 * erfcinv(arg));
}

function isCloudReady() {
  return !!getMap(CLOUD_MAP);
}

// P.840-9 §4.2.1 a–d. First interpolate in space, then linearly in L vs log p.
// The raw CCDF has no data below 0.01%. The 5% rule belongs to P.618 §2.5.
function getLiquidWater(lat, lon, p) {
  if (!Number.isFinite(p) || p < 0.01 || p > 100) return NaN;
  const map = getMap(CLOUD_MAP);
  const i = CLOUD_PROBABILITIES.findIndex(v => v >= p);
  const high = CLOUD_PROBABILITIES[i];
  const upper = bilinear(map, lat, lon, i);
  if (p === high) return upper;
  const low = CLOUD_PROBABILITIES[i - 1];
  const lower = bilinear(map, lat, lon, i - 1);
  return lower + (upper - lower) * Math.log10(p / low) / Math.log10(high / low);
}

// P.840-9 §3.2 (13)–(14). p=0 is the explicit clear-sky engineering case.
function calculateCloudAttenuation(frequency, elevation, p, lat, lon, lFactor = 1) {
  if (p === 0) return 0;
  if (![frequency,elevation,lFactor].every(Number.isFinite) ||
      !(frequency >= 1 && frequency <= 200 && elevation >= 5 && elevation <= 90 &&
        lFactor >= 0 && lFactor <= 1)) return NaN;
  return cloudMassAbsorptionKL(frequency) * getLiquidWater(lat, lon, p) * lFactor /
    Math.sin(elevation * Math.PI / 180);
}

// 在 5° 以下延用 P.840 的垂直柱质量吸收，路径倍率用 P.2041 §4.3
// 的云层上下界和 P.618 的 8500 km 等效地球半径求球壳弦长。用同一云层
// 在 5° 的弦长归一，接续平面近似，避免 1/sin(el) 在地平线发散。
function budgetCloud(q, el, p, hR, fraction) {
  if (fraction === 0 || p === 0) return 0;
  if (!Number.isFinite(fraction) || (el < 5 && !Number.isFinite(hR))) return NaN;
  const { f, lat, lon, hsKm } = q;
  const high = q.highFrequencyBudget && f > 200;
  if (!q.engineering || (el >= 5 && f >= 1 && !high))
    return calculateCloudAttenuation(f, el, p, lat, lon, fraction);
  // 超过 200 GHz 后仅延用边界处的经验修正因子，双 Debye 比吸收仍用实际频率。
  // 直接外推式 (12) 的修正因子在约 725 GHz 会变成负数。
  const kl = high ? cloudSpecificAttenuation(f, KL_T) * (cloudMassAbsorptionKL(200) / cloudSpecificAttenuation(200, KL_T))
    : cloudMassAbsorptionKL(f);
  const vertical = kl * getLiquidWater(lat,lon,p) * fraction;
  const rad = Math.PI / 180;
  if (el >= 5) return vertical / Math.sin(el*rad);
  const base = Math.max(0,hR-hsKm);
  const top = Math.max(base,6-hsKm);
  const invLength = angle => {
    const s2 = Math.sin(angle*rad) ** 2;
    return Math.sqrt(s2+2*top/8500) + Math.sqrt(s2+2*base/8500);
  };
  return vertical * invLength(5) / (Math.sin(5*rad) * invLength(el));
}

module.exports = {
  erfinv, erfcinv, cloudSpecificAttenuation, cloudMassAbsorptionKL, cloudLWCFromLognormal,
  getLiquidWater, isCloudReady, CLOUD_PROBABILITIES, calculateCloudAttenuation, budgetCloud
};
