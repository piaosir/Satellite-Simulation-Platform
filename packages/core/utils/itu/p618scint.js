// ITU-R P.618-14 §§2.4.1–2.4.3. f GHz，el 自由空间仰角 °，D m，η 取 0–1，p 年超越概率 %。
const { normalizeP, exceedance } = require('./probability.js');
const RAD = Math.PI / 180;
const unavailable = status => ({ A: null, status });

function climate(q, key) {
  if (Number.isFinite(q[key])) return q[key];
  if (![q.lat, q.lon].every(Number.isFinite)) return null;
  const maps = require('../../data/nwet.js');
  return key === 'Nwet' ? maps.getNwet(q.lat, q.lon) : maps.getPL(q.lat, q.lon);
}

// ITU-R P.834-9 §4.3 式 (12)–(14)，以 km 和度计算，再转换为 mrad。
function apparentMrad(el, h) {
  return 1000 * RAD * (el + 1 / (
    1.728 + 0.5411 * el + 0.03723 * el ** 2 +
    h * (0.1815 + 0.06272 * el + 0.01380 * el ** 2) +
    h ** 2 * (0.01727 + 0.008288 * el)
  ));
}

function gasElevation(el, hsKm) {
  return el < 5 ? apparentMrad(el, hsKm) / (1000 * RAD) : el;
}
function scintFactor(p) {
  const logP = Math.log10(p);
  return -0.061 * logP ** 3 + 0.072 * logP ** 2 - 1.71 * logP + 3;
}

function highAngle(q, el, p, engineering = false) {
  const { f, D, eta = 0.5 } = q;
  // 工程预算允许等效口径效率大于 100%，直接用于计算有效口径。
  const extended = f < 4 || f > 55 || eta > 1;
  if (extended && !engineering) return unavailable('range');
  const Nwet = climate(q, 'Nwet');
  if (![Nwet, D, eta].every(Number.isFinite)) return unavailable('missing');
  if (D <= 0 || eta <= 0 || Nwet < 0) return unavailable('range');
  // §2.4.1 Steps 3–7，式 (42)–(47)
  const s = Math.sin(el * RAD);
  const sigmaRef = 0.0036 + 0.0001 * Nwet;
  const L = 2000 / (Math.sqrt(s * s + 2.35e-4) + s);
  const Deff = Math.sqrt(eta) * D;
  const x = 1.22 * Deff ** 2 * f / L;
  const zeta = 11 / 6 * Math.atan2(1, x);
  const g = x >= 7 ? 0 : Math.sqrt(Math.max(0,
    3.86 * (x * x + 1) ** (11 / 12) * Math.sin(zeta) - 7.08 * x ** (5 / 6)
  ));
  const sigma = sigmaRef * f ** (7 / 12) * g / s ** 1.2;
  // 式 (48) 正文 0.01 < p ≤ 50，SG3 Rev8.3.0 A_Scint 与 Att_Tot 包含 0.01%。
  // §2.5 合成范围延至 0.001%，此段沿用式 (48) 的外推单独标记，不能当作 §2.4.1 域内值。
  const a = scintFactor(p);
  const status = extended ? 'estimated' : p < 0.01 ? 'total-only' : p === 0.01 ? 'sg3' : 'ok';
  return { A: a * sigma, status, Nwet, sigmaRef, L, Deff, x, g, sigma, a };
}

// §2.4.2，式 (50)–(56)。pL 为 P.453 地表最低 100 m 折射率梯度 < −100 N-unit/km 的时间百分比。
// 低站址所需的水域/沿岸路径占比 r 无法只由单点经纬度推断，缺参时返回未计算。
function deepTerms(q, p) {
  const { lat, el, hsKm, f, waterFraction, worstMonth } = q;
  const pL = climate(q, 'pL');
  if (![lat, hsKm, pL].every(Number.isFinite)) return unavailable('missing');
  if (hsKm <= 0.7 && !Number.isFinite(waterFraction)) return unavailable('missing');
  if (Math.abs(lat) > 90 || pL <= 0 || pL > 100 || waterFraction < 0 || waterFraction > 1) return unavailable('range');
  const C0 = hsKm > 0.7 ? 70 : 76 + 6 * waterFraction;
  const CLat = Math.min(7, Math.max(0, Math.abs(lat) - 53));
  const Kw = pL ** 1.5 * 10 ** ((C0 + CLat) / 10);
  const sign = Math.abs(lat) <= 45 ? 1 : -1;
  const nu = -1.8 - 5.6 * Math.log10(1.1 + sign * Math.abs(Math.cos(2 * lat * RAD)) ** 0.7);
  const theta = apparentMrad(el, hsKm);
  const slope = worstMonth ? 55 : 59.5;
  const intercept = 10 * Math.log10(Kw) - (worstMonth ? 0 : nu) + 9 * Math.log10(f) - 10 * Math.log10(p);
  const A = intercept - slope * Math.log10(1 + theta);
  return { A, theta, nu, C0, CLat, pL, Kw, slope, intercept, status: 'ok' };
}

// §2.4.3，式 (57)–(64)。对数衰落深度的三次插值同时匹配 25 dB 和 5° 两端函数值与导数。
function shallowTerms(q, p, deep, engineering = false) {
  const { theta, intercept, slope } = deep;
  const theta1 = 10 ** ((intercept - 25) / slope) - 1;
  const dA1 = -slope * Math.LOG10E / (1 + theta1);
  const top = highAngle(q, 5, p, engineering);
  if (top.A == null) return top;
  const { A: A2, x, Deff } = top;
  const theta2 = apparentMrad(5, q.hsKm);
  if (A2 <= 0 || theta < theta1 || theta > theta2 || theta2 <= theta1) return unavailable('range');
  const e = 5 * RAD;
  const zeta = 11 / 6 * Math.atan2(1, x);
  const u = 1 + x * x;
  const numerator = 1770 * u + 2123 * x ** (1 / 6) * u ** (11 / 12) * (Math.cos(zeta) - x * Math.sin(zeta));
  const denominator = 12 * x ** (1 / 6) * u * (354 * x ** (5 / 6) - 193 * u ** (11 / 12) * Math.sin(zeta));
  const dx = 1.22 * Deff ** 2 * q.f / 2000 *
    (Math.sin(e) / Math.sqrt(Math.sin(e) ** 2 + 2.35e-4) + 1) * Math.cos(e);
  const dA2 = A2 * (numerator / denominator * dx - 1.2 / Math.tan(e)) / 1000;
  const delta = theta2 - theta1;
  const alpha = dA1 / 25;
  const beta = (Math.log(A2 / 25) - alpha * delta) / delta ** 2;
  const gamma = (dA2 - A2 * (alpha + 2 * beta * delta)) / (A2 * delta ** 2);
  const t = theta - theta1;
  const A = 25 * Math.exp(alpha * t + beta * t * t + gamma * t * t * (theta - theta2));
  return { ...deep, Nwet: top.Nwet, theta1, dA1, A2, dA2, numerator, denominator, dx, theta2,
    alpha, beta, gamma, A, status: top.status };
}

// 工程接口沿用真实 f 的 Fresnel 孔径平均及 f^(7/12)，保留严格公式的频率限制。
// 未知水域比例时，C0 取表 3 的水域端点（r=1 使 Kw 最大）。不把此情形
// 当成已知地貌，也不声称插值后的衰落一定是上界。
function budgetScintillation(q) {
  const {el, p, f} = q;
  if (el >= 5) return highAngle(q, el, p, true);
  const assumeWater = q.hsKm <= 0.7 && q.waterFraction == null;
  const deep = deepTerms(assumeWater ? {...q,waterFraction:1} : q,p);
  if (Number.isFinite(deep.A)) {
    const r = deep.A >= 25 ? deep : shallowTerms(q,p,deep,true);
    if (Number.isFinite(r.A)) {
      if (assumeWater || el<0.5 || f<1 || f>45) r.status = 'estimated';
      return { ...r, assumedWaterFraction:assumeWater ? 1 : null };
    }
  }
  // pL 不可用或 25 dB 与 5° 之间没有可插值区间时，以式(43)的
  // 有限湍流路径长度之比代替平面余割之比，保持 5° 的式(47)结果。
  const top = highAngle(q,5,p,true);
  if (top.A == null) return top;
  const s = Math.sin(el*RAD);
  const L = 2000 / (Math.sqrt(s*s+2.35e-4)+s);
  return {A:top.A*(L/top.L)**1.2, status:'estimated', method:'turbulent-path', L};
}

function scintillation(q) {
  const { f, el } = q;
  const p = normalizeP(q.p);
  if (p === 0) return { A: 0, status: 'clear' };
  if (![f, el, p].every(Number.isFinite)) return unavailable('missing');
  if (p < 0.001 || p > 50 || el < 0.5 || el > 90) return unavailable('range');
  if (el >= 5) return highAngle(q, el, p);
  if (f < 1 || f > 45) return unavailable('range');
  const deep = deepTerms(q, p);
  return deep.A == null || deep.A >= 25 ? deep : shallowTerms(q, p, deep);
}

function calculateScintillationFading(f, el, D, availability, eta, Nwet, site) {
  const r = scintillation({ ...site, f, el, D, p: exceedance(availability), eta, Nwet });
  return r.status === 'total-only' ? null : r.A;
}

module.exports = { gasElevation, scintFactor, calculateScintillationFading, scintillation, budgetScintillation, apparentMrad, deepTerms, shallowTerms };
