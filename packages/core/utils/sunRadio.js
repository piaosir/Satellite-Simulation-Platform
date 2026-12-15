// 日凌地面射电模型。NoRP 与 legacy 亮温按既有实现保留。
const { f107AtDay } = require('./solarFluxPick.js');
const RAD = Math.PI / 180;
var LN2_4 = 4 * Math.LN2;
var KB = 1.380649e-23;      // 玻尔兹曼常数 J/K（SI 定义值）
var SFU = 1e-22;            // 1 sfu = 1e-22 W/m²/Hz
var F_REF = 2.8;            // F10.7 测量频率 GHz（10.7cm）
var T_FLOOR = 6000;         // 光球层亮温 floor K（高频极限）
var SPEC_ALPHA = 1.8;       // 频谱指数：拟合公开静太阳测量（10.7GHz≈1e4K、5GHz≈2e4K），适用 3~50GHz
var F107_DEFAULT = 120;
const radioStats = { convolutions: 0, thresholds: 0 };
const beams = new Map();
const thresholds = new Map();
let snapshots = new WeakMap();

function clearRadioCache() {
  beams.clear();
  thresholds.clear();
  snapshots = new WeakMap();
  radioStats.convolutions = radioStats.thresholds = 0;
}

function save(map, limit, key, value) {
  if (map.size >= limit) map.delete(map.keys().next().value);
  map.set(key, value);
  return value;
}

// X=a·r²，Y=a·θ²，归一高斯在偏心圆盘里的概率为 ncx2.cdf(2X,2,2Y)。
// 按非中心参数作 Poisson 混合，K=e^(-Y)·Σ Y^k/k! · P(Pois(X)>k)。
// 反向累加尾概率，无“1−接近1”消差。仅 X≤16 用此展开，尾项远小于双精度舍入。
function poissonBeam(x) {
  const n = Math.ceil(x + 12 * Math.sqrt(x) + 18);
  const c = new Float64Array(n);
  let p = Math.exp(-x), invFact = 1;
  for (let k = 0; k < n; k++) c[k] = p *= x / (k + 1);
  for (let k = n - 2; k >= 0; k--) c[k] += c[k + 1];
  c[0] = -Math.expm1(-x);
  for (let k = 1; k < n; k++) c[k] *= invFact /= k;
  return y => {
    if (y > 1100) return 0; // (√Y−√X)² > 850，连最近盘缘都下溢。
    let s = c[n - 1];
    for (let k = n - 2; k >= 0; k--) s = s * y + c[k];
    const e = Math.exp(-0.5 * y);
    return e * (e * s);
  };
}

// 标准正态右尾 Q(z), z>=0。小参数展开 Φ−1/2，大参数用 Mills 连分式。
function normalTail(z) {
  if (z > 38.6) return 0;
  const zz = z * z, density = Math.exp(-zz / 2) / Math.sqrt(2 * Math.PI);
  if (z < 3) {
    let s = z, term = z;
    for (let k = 3; k < 92; k += 2) {
      term *= zz / k;
      s += term;
      if (term < 1e-17 * s) break;
    }
    return 0.5 - density * s;
  }
  let cf = 0;
  for (let k = 52; k > 0; k--) cf = k / (z + cf);
  return density / (z + cf);
}

// [0,1] Gauss-Legendre 节点与权重。节点只生成一次，避免打包数表。
function gaussLegendre(n) {
  const rule = [];
  for (let i = 0; i < n; i++) {
    let z = Math.cos(Math.PI * (i + 0.75) / (n + 0.5)), grad;
    for (let iter = 0; iter < 16; iter++) {
      let a = 1, b = z;
      for (let k = 2; k <= n; k++) [a, b] = [b, ((2 * k - 1) * z * b - (k - 1) * a) / k];
      grad = n * (z * b - a) / (z * z - 1);
      if (Math.abs(b / grad) < 2e-16) break;
      z -= b / grad;
    }
    rule.push([(1 + z) / 2, 1 / ((1 - z * z) * grad * grad)]);
  }
  return rule;
}
let gl;

// 窄束用标准差为单位沿弦积分。h 为弦半长，单条弦包含的高斯概率随偏轴单调减。
// y=R sin(t) 消除盘缘的根号奇性；|y|>10 的总概率 <2e-23。
function chordBeam(x) {
  const R = Math.sqrt(2 * x), tMax = Math.asin(Math.min(1, 10 / R));
  const axis = -Math.expm1(-x);
  const nodes = gl ||= gaussLegendre(40);
  let sum = 0;
  const chords = nodes.map(([t, w]) => {
    const y = R * Math.sin(tMax * t), h = 2 * R * Math.sin(tMax * t / 2) ** 2;
    const wt = w * (R - h) * Math.exp(-y * y / 2);
    sum += wt * (1 - 2 * normalTail(R - h));
    return [h, wt]; // 存圆心弦与该弦的半长差，远窄于日面时不损失有效位。
  });
  return (d, edge) => {
    if (edge < -9) return 1; // 盘外尾概率 ≤ exp(-81/2)
    if (edge > 38.6) return 0;
    let s = 0;
    for (const [h, wt] of chords) {
      const near = edge + h, far = d + (R - h);
      const q = normalTail(Math.abs(near));
      s += wt * ((near < 0 ? 1 - q : q) - normalTail(far));
    }
    return axis * (s / sum);
  };
}

function couplingAt(thetaDeg, thetaB, thetaD) {
  radioStats.convolutions++;
  const offset = Math.abs(thetaDeg), r = thetaD / 2;
  const scale = Math.sqrt(2 * LN2_4) / thetaB;
  const x = (r * scale) ** 2 / 2;
  if (offset === 0 || x === 0) return -Math.expm1(-x);
  const beam = beams.get(x) || save(beams, 256, x, x <= 16 ? poissonBeam(x) : chordBeam(x));
  const d = offset * scale;
  return x <= 16 ? beam(d * d / 2) : beam(d, (offset - r) * scale);
}

/**
 * 太阳亮温 K（全日面均匀盘等效）· v5.1 原式，v5.3 起降为 legacy 档：
 *   T_b(2.8GHz) = F10.7·sfu·λ²/(2k·Ω_d) —— 由当日太阳视直径的立体角换算，
 *   与耦合计算共用同一盘径 → 小源区 ΔT∝流量，盘径选取误差自相抵消；
 *   T_b(f) = 6000 + (T_b(2.8)−6000)·(2.8/f)^1.8 谱外推。
 * ★ 一个数字都不许改：金标准与「与改前逐位一致」的场合靠它。
 */
function solarTempLegacy(freqGHz, f107, sunDiamDeg) {
  var th = sunDiamDeg * RAD;
  var omega = Math.PI / 4 * th * th;                 // 均匀盘立体角 sr
  var lam = 0.299792458 / F_REF;                     // 2.8GHz 波长 m
  var t28 = f107 * SFU * lam * lam / (2 * KB * omega);
  return T_FLOOR + Math.max(0, t28 - T_FLOOR) * Math.pow(F_REF / freqGHz, SPEC_ALPHA);
}

/* ------------------------------------------------------------
 * v5.3 缺省档：野边山（NoRP）1~17 GHz 逐日流量对 F10.7 的回归谱
 * 系数为终值，出处 docs/research/solar-flux-fit/（fit.mjs / coef.json），别重新拟合。
 * ---------------------------------------------------------- */
// S_f(F) = a_f + b_f·F（sfu；F 为 DRAO 观测的 F10.7）。2.8 GHz 即 F10.7 自身，恒等锚点。
var SOLAR_ANCHORS = [
  { f: 1.0,  a: -1.979,   b: 0.70334 },
  { f: 2.0,  a: -10.643,  b: 0.94073 },
  { f: 2.8,  a: 0,        b: 1       },
  { f: 3.75, a: 17.318,   b: 0.88345 },
  { f: 9.4,  a: 210.379,  b: 0.68094 },
  { f: 17.0, a: 592.284,  b: 0.45292 }
];
var F_QUIET = 67;                 // 静日 F10.7（太阳周谷底典型值）
var B_HIGH = 0.45292;             // 17 GHz 以上的活动增量斜率：沿用 17 GHz 的 b（流量恒定外推）
var SUN_DIAM_1AU = 2 * 0.26656;   // 1 AU 处太阳视直径 °（959.63″ 视半径的两倍，与扫描里同一常量）
var OMEGA_1AU = Math.PI / 4 * (SUN_DIAM_1AU * RAD) * (SUN_DIAM_1AU * RAD);   // 1 AU 光学盘立体角 sr
// 静日谱在 17 / 35 / 80 GHz 的三个锚（35 / 80 来自 NoRP 手册 man_v04e §2 的绝对标定常量）
var S_Q_HIGH = [
  { f: 17, s: SOLAR_ANCHORS[5].a + SOLAR_ANCHORS[5].b * F_QUIET },
  { f: 35, s: 2400 },
  { f: 80, s: 9000 }
];
var T_Q_80 = 9000 * SFU * (0.299792458 / 80) * (0.299792458 / 80) / (2 * KB * OMEGA_1AU);   // ≈ 6731 K

/** 两个锚点之间按 log S – log f 线性插值 */
function logInterp(f, f1, s1, f2, s2) {
  var t = Math.log(f / f1) / Math.log(f2 / f1);
  return Math.exp(Math.log(s1) + t * (Math.log(s2) - Math.log(s1)));
}

/**
 * 太阳全日面射电流量 S(f, F10.7)，单位 sfu。
 * f ≤ 17 GHz：逐频回归锚点（S = a + b·F）之间 log-log 插值；f < 1 GHz 取 1 GHz 锚点值。
 * f > 17 GHz：静日谱 S_q(f)（≤80 GHz 走 35 / 80 两个标定锚，>80 GHz 由 T_q(f) 反算）
 *             + 活动增量 b₁₇·(F − F_QUIET)（流量恒定，换成亮温即 ∝ f⁻²）。
 */
function solarFluxAt(fGHz, f107) {
  var F = Number(f107);
  if (!(F > 0)) F = F107_DEFAULT;
  var f = Number(fGHz);
  if (!(f > 0)) f = F_REF;
  var sOf = function (k) { return SOLAR_ANCHORS[k].a + SOLAR_ANCHORS[k].b * F; };
  var last = SOLAR_ANCHORS.length - 1;
  if (f <= SOLAR_ANCHORS[0].f) return Math.max(0, sOf(0));          // 1 GHz 以下：取 1 GHz 锚点值
  if (f <= SOLAR_ANCHORS[last].f) {
    for (var i = 1; i <= last; i++) {
      if (f <= SOLAR_ANCHORS[i].f) {
        return Math.max(0, logInterp(f, SOLAR_ANCHORS[i - 1].f, Math.max(1e-6, sOf(i - 1)),
                                        SOLAR_ANCHORS[i].f,     Math.max(1e-6, sOf(i))));
      }
    }
  }
  var sq;
  if (f <= S_Q_HIGH[2].f) {
    var j = f <= S_Q_HIGH[1].f ? 1 : 2;
    sq = logInterp(f, S_Q_HIGH[j - 1].f, S_Q_HIGH[j - 1].s, S_Q_HIGH[j].f, S_Q_HIGH[j].s);
  } else {
    // 80 GHz 以上：静日亮温向光球层 floor 收敛 → 反算成流量（1 AU 盘，与 T_q 的定义域一致）
    var lamQ = 0.299792458 / f;
    var tq = T_FLOOR + (T_Q_80 - T_FLOOR) * (S_Q_HIGH[2].f / f);
    sq = tq * 2 * KB * OMEGA_1AU / (lamQ * lamQ * SFU);
  }
  return Math.max(0, sq + B_HIGH * (F - F_QUIET));
}

/**
 * 太阳亮温 K（全日面均匀盘等效）：T_b = S(f, F10.7)·sfu·λ²/(2k·Ω_d)。
 * Ω_d 取【当日】太阳视直径的立体角，与耦合计算共用同一盘径（小源区流量守恒，盘径误差自相抵消）。
 * model：'legacy' 走 v5.1 原式（逐位不变），其余一律 v5.3 回归谱。
 */
function solarTempAt(freqGHz, f107, sunDiamDeg, model) {
  if (model === 'legacy') return solarTempLegacy(freqGHz, f107, sunDiamDeg);
  var th = sunDiamDeg * RAD;
  var omega = Math.PI / 4 * th * th;                 // 当日均匀盘立体角 sr
  var lam = 0.299792458 / freqGHz;                   // 观测频率波长 m
  return solarFluxAt(freqGHz, f107) * SFU * lam * lam / (2 * KB * omega);
}

function read(value, fallback, key, min = 0, max = Infinity, zero = false) {
  if (value == null || (typeof value === 'string' && !value.trim())) value = fallback;
  if (value === null) return value;
  if (!['number', 'string'].includes(typeof value) || !Number.isFinite(+value) ||
      +value > max || (zero ? +value < min : +value <= min)) {
    throw new RangeError('日凌参数无效 ' + key);
  }
  return +value;
}

function member(value, allowed, key) {
  if (value == null || value === '') return allowed[0];
  if (!allowed.includes(value)) throw new RangeError('日凌参数无效 ' + key);
  return value;
}

// 可选的实测接收主瓣：每一项是从上一外缘到本外缘的环带平均绝对增益。
// 单调环带可写成同心球冠指示函数的非负和，故与均匀太阳盘卷积仍然单调。
// 峰值包络（S.465 等）不保证全空间功率归一，也不能表示随方位变化的波谷。
const capFraction = degrees => Math.sin(degrees * RAD / 2) ** 2;
function measuredBeam(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 4096) throw new RangeError('实测方向图无效');
  let previous = 0, lastGain = Infinity, width = 0, power = 0;
  const rings = [];
  for (const row of rows) {
    const r = read(row?.outerDeg, undefined, 'outerDeg', previous, 90);
    const db = read(row?.gainDbi, undefined, 'gainDbi', -Infinity);
    const g = 10 ** (db / 10);
    if (!Number.isFinite(g) || !(g > 0 && g <= lastGain)) throw new RangeError('实测主瓣增益须单调不增');
    power += g * (capFraction(r) - capFraction(previous));
    rings.push({ r, g });
    if (g >= rings[0].g / 2) width = 2 * r;
    previous = r;
    lastGain = g;
  }
  if (!(power > 0 && power <= 1 + 1e-12)) throw new RangeError('实测主瓣积分功率超出范围');
  // 在球面上求两盘交叠面积 / 4π。半角公式与 L'Huilier 球面超避免直接相减近 1 的余弦。
  function overlap(r, sun, d) {
    if (d >= r + sun) return 0;
    if (d <= Math.abs(r - sun)) return capFraction(Math.min(r, sun));
    const a = r * RAD, b = sun * RAD, c = d * RAD;
    const t = (a + b + c) / 2;
    const u = Math.max(0, t - a), v = Math.max(0, t - b), w = Math.max(0, t - c);
    const U = Math.sin(u), V = Math.sin(v), W = Math.sin(w), S = Math.sin(t);
    const alpha = 2 * Math.atan2(Math.sqrt(U * W), Math.sqrt(S * V));
    const beta = 2 * Math.atan2(Math.sqrt(V * W), Math.sqrt(S * U));
    const excess = 4 * Math.atan(Math.sqrt(Math.tan(t / 2) * Math.tan(u / 2) * Math.tan(v / 2) * Math.tan(w / 2)));
    return Math.max(0, alpha * capFraction(r) + beta * capFraction(sun) - excess / 2) / Math.PI;
  }
  return {
    width, power, ringCount: rings.length,
    upper(sun, ratio) {
      // 盘内峰值乘太阳盘立体角给出积分上界。自外向内找可能触发门限的最外圈。
      const required = 1 / (ratio * capFraction(sun));
      for (let i = rings.length - 1; i >= 0; i--) if (rings[i].g >= required) return rings[i].r + sun;
      return -1;
    },
    coupling(d, diam) {
      radioStats.convolutions++;
      let k = 0;
      for (let i = 0; i < rings.length; i++) {
        const delta = rings[i].g - (rings[i + 1]?.g ?? 0);
        if (delta) k += delta * overlap(rings[i].r, diam / 2, Math.abs(d));
      }
      return k;
    }
  };
}

// 旧调用方即使按几何定窗也会取峰值恶化。独立时间表显式关闭射电计算。
function needsRadio(p) {
  return p?.criterion !== 'geometric' || p.includeRadio !== false;
}

// 70λ/D，频率用 GHz，口径用 m，结果为半功率全宽（度）。
const beamwidth = (freq, diameter) => 20.98547 / (freq * diameter);

// ITU-R S.1525-1 附件 2 §3.5 的中心穿越总角宽为 B + 0.48°。
// 连续搜索比较两中心的角距，取该总角宽的一半。这里的固定光学直径与射电盘径独立。
const geometricThreshold = thetaB => (thetaB + 0.48) / 2;

function createGeometric(freq, diameter) {
  const thetaB = beamwidth(freq, diameter);
  if (!(thetaB > 0 && Number.isFinite(thetaB))) throw new RangeError('日凌参数超出数值范围');
  const model = { criterion: 'geometric', thetaB, thetaTh: geometricThreshold(thetaB) };
  return { maxUpperDeg: model.thetaTh, modelAt: () => model };
}

function settings(p) {
  const freq = read(p.freq ?? p.customFreq, undefined, 'customFreq');
  const diameter = read(p.diameter, undefined, 'diameter');
  const sysTemp = read(p.sysTemp, undefined, 'sysTemp');
  const measured = p.radialPattern == null ? null : measuredBeam(p.radialPattern);
  const thetaB = read(p.beamwidthDeg, measured?.width ?? beamwidth(freq, diameter), 'beamwidthDeg');
  if (thetaB > 180 && p.beamwidthDeg) throw new RangeError('日凌参数无效 beamwidthDeg');
  const criterion = member(p.criterion, ['degradation', 'geometric', 'service'], 'criterion');
  const degThreshold = criterion === 'service' ? read(p.marginDb, undefined, 'marginDb') : read(p.degThreshold, 1, 'degThreshold');
  const noiseShare = read(p.noiseShare, 1, 'noiseShare', 0, 1);
  const noiseReference = member(p.noiseReference, ['receiver', 'antenna'], 'noiseReference');
  const feederLossDb = read(p.feederLossDb, 0, 'feederLossDb', 0, Infinity, true);
  const propagationLossDb = read(p.propagationLossDb, 0, 'propagationLossDb', 0, Infinity, true);
  let mainBeamEfficiency = read(p.mainBeamEfficiency, 1, 'mainBeamEfficiency', 0, 1);
  const apertureEfficiency = read(p.apertureEfficiency, null, 'apertureEfficiency', 0, 1);
  if (measured && (apertureEfficiency != null || mainBeamEfficiency !== 1)) throw new RangeError('实测增益已含天线效率');
  if (apertureEfficiency != null) {
    // G=η_ap(πD/λ)²，主瓣占全空间功率比例 G·Ω_gauss/(4π)。不能再乘第二次效率。
    if (p.mainBeamEfficiency != null) throw new RangeError('天线效率重复');
    const gain = apertureEfficiency * (Math.PI * diameter * freq / 0.299792458) ** 2;
    mainBeamEfficiency = gain * (thetaB * RAD) ** 2 / (4 * LN2_4);
    if (!(mainBeamEfficiency > 0 && mainBeamEfficiency <= 1)) throw new RangeError('波束宽度与天线效率不符');
  }
  const lossDb = propagationLossDb + (noiseReference === 'receiver' ? feederLossDb : 0);
  const transfer = mainBeamEfficiency * 10 ** (-lossDb / 10);
  // 业务判据用晴空余量，额外下行热噪声只占合成 N+I 中的 noiseShare。
  const dTth = sysTemp * Math.expm1(degThreshold * Math.LN10 / 10) / (criterion === 'service' ? noiseShare : 1);
  if (!(transfer > 0 && dTth > 0 && Number.isFinite(dTth))) throw new RangeError('日凌参数超出数值范围');
  return { freq, diameter, sysTemp, thetaB, criterion, degThreshold, noiseShare, measured,
    noiseReference, feederLossDb, propagationLossDb, mainBeamEfficiency, apertureEfficiency, transfer, dTth };
}

// 积分区域面积 × 最大密度。θ>r 时盘内每点离波束轴至少 θ−r。
function upper(s, Tb, diam) {
  if (s.criterion === 'geometric') return geometricThreshold(s.thetaB);
  if (s.measured) return s.measured.upper(diam / 2, Tb * s.transfer / s.dTth);
  const r = diam / 2, a = LN2_4 / (s.thetaB * s.thetaB);
  const q = Tb * s.transfer / s.dTth;
  if (q <= 1 || q * a * r * r <= 1) return -1;
  return r + Math.sqrt(Math.log(q * a * r * r) / a);
}

function buildModel(s, Tb, thetaD) {
  const { thetaB, dTth, transfer } = s;
  const effective = Tb * transfer;
  const dTmax = effective * (s.measured ? s.measured.coupling(0, thetaD) : couplingAt(0, thetaB, thetaD));
  let thetaTh = -1;
  if (s.criterion === 'geometric') thetaTh = geometricThreshold(thetaB);
  else if (dTmax > dTth) {
    const ratio = dTth / effective;
    const key = thetaB + '|' + thetaD + '|' + ratio;
    // 实测图可能很大，不把整张表复制到全局缓存键。
    thetaTh = s.measured ? undefined : thresholds.get(key);
    if (thetaTh === undefined) {
      radioStats.thresholds++;
      let lo = 0, hi = upper(s, Tb, thetaD);
      if (!Number.isFinite(hi)) throw new RangeError('日凌门限角超出数值范围');
      for (let i = 0; i < 56 && hi - lo > 1e-10; i++) {
        const mid = (lo + hi) / 2;
        const k = s.measured ? s.measured.coupling(mid, thetaD) : couplingAt(mid, thetaB, thetaD);
        if (k > ratio) lo = mid;
        else hi = mid;
      }
      thetaTh = (lo + hi) / 2;
      if (!s.measured) save(thresholds, 8192, key, thetaTh);
    }
  }
  return { ...s, thetaD, Tb, dTmax, thetaTh };
}

// 兼容星侧太阳噪温与既有调用签名。
function outageModel(freq, diameter, sysTemp, solarTemp, degThreshold, sunRadDeg, criterion, options = {}) {
  const s = settings({ ...options, freq, diameter, sysTemp, degThreshold, criterion });
  const model = buildModel(s, solarTemp, 2 * sunRadDeg);
  // 仅显式复算旧版定轨表时保留原全宽门限。
  if (options.legacyCalculation && criterion === 'geometric') model.thetaTh = s.thetaB;
  return model;
}

function degradationAt(sepDeg, model, sysTemp, share = 1) {
  const k = model.measured ? model.measured.coupling(sepDeg, model.thetaD) : couplingAt(sepDeg, model.thetaB, model.thetaD);
  const dT = model.Tb * (model.transfer ?? 1) * k;
  return 10 * Math.log10(1 + share * dT / sysTemp);
}

function serviceDegradationAt(sepDeg, model, sysTemp) {
  return degradationAt(sepDeg, model, sysTemp, model.noiseShare);
}

function dailyFlux(snapshot) {
  const data = snapshot.data || snapshot;
  const products = data.products || {};
  const version = [data.fetchedAt, data.history?.at, products.daily30?.at, products.forecast45?.at,
    products.monthly?.at, products.predicted?.at].join('|');
  const hit = snapshots.get(data);
  if (hit?.version === version) return hit;
  let max = F107_DEFAULT;
  const add = f => { if (Number.isFinite(f) && f > max) max = f; };
  for (const p of Object.values(data.products || {})) {
    for (const v of Object.values(p?.data || {})) {
      add(v); add(v?.f); add(v?.hi); add(v?.lo);
    }
  }
  for (const list of Object.values(data.history?.years || {})) for (const v of list) add(v);
  const days = new Map();
  const cache = { version, max, at: ms => days.get(ms) || save(days, 1500, ms, Object.freeze(f107AtDay(data, ms))) };
  snapshots.set(data, cache);
  return cache;
}

// 以 UTC 日期为常值段，日界处由事件搜索层分别求窗后合并。
// 预测月有可信上下限时可传 fluxBound='low'/'high' 分别重算，日值、末值外推不附加臆测区间。
function createRadio(params) {
  const s = settings(params);
  const solarModel = member(params.solarModel, ['norp', 'legacy'], 'solarModel');
  const fluxBound = member(params.fluxBound, ['nominal', 'low', 'high'], 'fluxBound');
  const manual = read(params.solarTemp, null, 'solarTemp');
  const f107 = read(params.f107, null, 'f107');
  const fixed = params.f107Meta || { source: 'default', at: null, fetchedAt: null, low: null, high: null };
  const flux = manual == null && f107 == null && params.fluxSnapshot ? dailyFlux(params.fluxSnapshot) : null;
  function val(meta) {
    if (f107 != null) return f107;
    const f = meta[fluxBound];
    if (meta.source === 'predicted' && fluxBound !== 'nominal' && f > 0 && Number.isFinite(f)) return f;
    return meta.f107 ?? F107_DEFAULT;
  }
  const temp = (f, diam) => manual ?? solarTempAt(s.freq, f, diam, solarModel);
  // 1900–2200 年期间地日距离在 0.97–1.03 AU 内。亮温取最小光学盘，
  // 积分上界取最大盘，二者反向放宽，避免预筛漏掉擦边事件。
  const hottest = temp(flux ? flux.max : val(fixed), SUN_DIAM_1AU / 1.03);
  const maxUpperDeg = upper(s, hottest, SUN_DIAM_1AU / 0.97);
  if (!Number.isFinite(maxUpperDeg) || !Number.isFinite(hottest)) throw new RangeError('日凌参数超出数值范围');
  return {
    maxUpperDeg,
    upperDeg(ms, diam) {
      return upper(s, temp(val(flux ? flux.at(ms) : fixed), diam), diam);
    },
    modelAt(ms, diam) {
      const meta = flux ? flux.at(ms) : fixed;
      const f = val(meta);
      const model = buildModel(s, temp(f, diam), diam);
      return { ...model, solarModel, fluxBound, f107: manual == null ? f : null, f107Meta: meta };
    }
  };
}

module.exports = {
  solarFluxAt, solarTempAt, solarTempLegacy, couplingAt, outageModel,
  degradationAt, serviceDegradationAt, needsRadio, createGeometric, createRadio, clearRadioCache, radioStats,
  SUN_DIAM_1AU, F107_DEFAULT
};
