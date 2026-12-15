// ITU-R P.838-3, Tables 1–4. Each row is [a_j, b_j, c_j] for the Gaussian sum in log10(f/GHz).
const KH = [
  [-5.33980, -0.10008, 1.13098],
  [-0.35351,  1.26970, 0.45400],
  [-0.23789,  0.86036, 0.15354],
  [-0.94158,  0.64552, 0.16817]
];
const KV = [
  [-3.80595,  0.56934, 0.81061],
  [-3.44965, -0.22911, 0.51059],
  [-0.39902,  0.73042, 0.11899],
  [ 0.50167,  1.07319, 0.27195]
];
const AH = [
  [-0.14318,  1.82442, -0.55187],
  [ 0.29591,  0.77564,  0.19822],
  [ 0.32177,  0.63773,  0.13164],
  [-5.37610, -0.96230,  1.47828],
  [16.1721,  -3.29980,  3.43990]
];
const AV = [
  [ -0.07771, 2.33840,  -0.76284],
  [  0.56727, 0.95545,   0.54039],
  [ -0.20238, 1.14520,   0.26809],
  [-48.2991,  0.791669,  0.116226],
  [ 48.5833,  0.791459,  0.116479]
];

function fit(table, x, m, c) {
  let y = 0;
  for (const [a, b, width] of table) y += a * Math.exp(-(((x - b) / width) ** 2));
  return y + m * x + c;
}

const cache = new Map();
// 保留历史函数名。P.838-3 式 (2)、(3) 对任意频率直接求值。
function interpolateP838(freq, extrapolate = false) {
  if (!(freq >= 1 && (freq <= 1000 || (extrapolate === true && Number.isFinite(freq))))) return null;
  if (cache.has(freq)) return cache.get(freq);
  const x = Math.log10(freq);
  const result = Object.freeze({
    k_H: 10 ** fit(KH, x, -0.18961, 0.71147),
    k_V: 10 ** fit(KV, x, -0.16398, 0.63297),
    alpha_H: fit(AH, x, 0.67849, -1.95537),
    alpha_V: fit(AV, x, -0.053739, 0.83433)
  });
  if (cache.size >= 4096) cache.clear();
  cache.set(freq, result);
  return result;
}

// τ 相对于站址当地水平面。卫星坐标系的线极化需由调用者先转换到当地参考系。
function isCircular(pol) {
  const label = String(pol).trim().toUpperCase();
  return ['C', 'L', 'R', 'LHCP', 'RHCP', 'LCP', 'RCP', '圆极化', '左旋圆极化', '右旋圆极化'].includes(label);
}
function polarizationTilt(pol, tauDeg) {
  if (typeof pol === 'number') return pol;
  const label = String(pol).trim().toUpperCase();
  if (isCircular(label)) return 45;
  if (Number.isFinite(tauDeg)) return tauDeg;
  if (label === 'V' || label === '垂直线极化') return 90;
  if (label === 'H' || label === '水平线极化') return 0;
  return NaN;
}

// ITU-R P.838-3 式 (4)、(5)。
function getCoefficients(freq, pol, elevationDeg = 0, tauDeg, extrapolate = false) {
  const entry = interpolateP838(freq, extrapolate);
  if (!entry) return [NaN, NaN];
  const { k_H, k_V, alpha_H, alpha_V } = entry;
  const tau = polarizationTilt(pol, tauDeg);
  const weight = tau === 45 ? 0 : Math.cos(elevationDeg * Math.PI / 180) ** 2 * Math.cos(tau * Math.PI / 90);
  const k = (k_H + k_V + (k_H - k_V) * weight) / 2;
  const alpha = (k_H * alpha_H + k_V * alpha_V + (k_H * alpha_H - k_V * alpha_V) * weight) / (2 * k);
  return [k, alpha];
}

// 只为读取旧频点表的外部调用方保留。传播计算不使用此表。
const P838_TABLE = Object.freeze(Object.fromEntries(
  Array.from({ length: 55 }, (_, i) => [i + 1, interpolateP838(i + 1)])
));
function findClosestFrequency(freq) {
  return Math.min(55, Math.max(1, Math.ceil(freq - 0.5)));
}

module.exports = { isCircular, P838_TABLE, findClosestFrequency, interpolateP838, getCoefficients, polarizationTilt };
