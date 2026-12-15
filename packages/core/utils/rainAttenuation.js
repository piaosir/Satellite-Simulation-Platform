// 独立雨衰计算入口。所有扫描、反解和多站计算都通过 calculateRainAttenuation 进入统一传播内核。
const geo = require('./linkCalculator.js');
const itu = require('./itu/index.js');

const D2R = Math.PI / 180;
const HOURS_PER_YEAR = 8766; // 365.25 d

function num(v, d = NaN) {
  if (v == null || (typeof v === 'string' && !v.trim())) return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

// 年度和最坏月统一使用百分数，停时以小时为单位。
function availabilityStats(pct) {
  if (!Number.isFinite(pct)) return {
    availability: null, outagePct: null, downtimeYear: null, worstMonthAvail: null, downtimeWorstMonth: null
  };
  const pw = itu.worstMonth(pct);
  return {
    availability: 100 - pct, outagePct: pct, downtimeYear: pct / 100 * HOURS_PER_YEAR,
    worstMonthAvail: 100 - pw, downtimeWorstMonth: pw / 100 * (HOURS_PER_YEAR / 12)
  };
}

// 旧调用入口保留参数和结果形状。等效仰角以 §8 积分后的总大气衰减确定。
function s8EquivalentElevation(q = {}) {
  try {
    const path = itu.propagation({
      allowRainTail: true, engineering:true,
      lat: q.lat, lon: q.lon, f: q.freq, pol: String(q.pol || 'C').toUpperCase(), tau: q.tau,
      hsKm: q.altKm, R001: q.R001, p: q.p, el: q.minElevDeg,
      D: q.diameter ?? q.D ?? 1, eta: q.eta ?? (q.efficiency ?? 60) / 100,
      waterFraction: q.waterFraction, pL: q.pL,
      orbit: { orbitAltKm: q.orbitAltKm, inclDeg: q.inclDeg, minElevDeg: q.minElevDeg, binDeg: q.binDeg ?? 1 }
    });
    return { elevEq: path.el, info: path.s8 };
  } catch (e) { return { error: true, message: e.message }; }
}

/**
 * 单算例雨衰及配套传播量。
 * @param {object} p 入参：
 *   lat, lon            地球站纬/经度（度）
 *   elevation           链路仰角（度，主几何输入；给了 satLon 可缺省由其反算）
 *   satLon              GEO 定点经度（度，选填，仅便捷换算仰角 + 出方位/斜距）
 *   freq                频率（GHz）
 *   pol                 极化 'V' | 'H' | 'C'
 *   diameter            天线口径（m）
 *   efficiency          天线效率（%）
 *   availability        年可用度（%）
 *   rainRate            R₀.₀₁ 降雨率（mm/h，留空查图，显式零为零）
 *   tau                 相对于当地水平面的极化倾角（°）
 *   systemNoiseTemp     晴空系统噪温（K，仅下行 G/T 衰减需要）
 *   direction           'up' | 'down'（G/T 衰减 / DND 为下行专属）
 * @returns {object} 扁平结果（number，UI/Excel 负责格式化）；仰角缺失时 { error, message }
 */
function calculateRainAttenuation(p, inverse = null) {
  return evaluateRain(p, inverse);
}

function evaluateRain(p, inverse, solverPct, sweepTarget) {
  if (!inverse?.target) inverse = null;
  p = p || {};
  const lat = num(p.lat), lon = num(p.lon);
  const freq = num(p.freq);
  const pol = String(p.pol || 'C').toUpperCase();
  const polDisplay = p.polDisplay ? String(p.polDisplay).toUpperCase() : pol;   // 原始极化标识（RHCP/LHCP 等），供显示
  const diameter = num(p.diameter, 1);
  const efficiency = num(p.efficiency, 60);       // %
  const availability = num(p.availability, 99);   // %
  const systemNoiseTemp = num(p.systemNoiseTemp, 120);
  const feederLoss = num(p.feederLoss, 0);   // dB：天空噪声折算到接收机参考点用
  const direction = (p.direction === 'up') ? 'up' : 'down';
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { error: true, message: '缺少经纬度' };
  if (Math.abs(lat) > 90) return { error: true, message: '纬度超出范围' };
  if (!Number.isFinite(freq) || freq <= 0) return { error: true, message: '缺少有效频率' };
  if (direction === 'down' && (!(systemNoiseTemp > 0) || feederLoss < 0)) {
    return { error: true, message: '晴空系统噪声温度或接收馈线损耗无效' };
  }
  let altInput, R001;
  const rainAuto = p.rainRate == null || String(p.rainRate).trim() === '';
  try {
    altInput = itu.altitudeAt(p.altitude, lat, lon, p.altitudeUnit);
    R001 = itu.rainRateAt(p.rainRate, lat, lon,availability);
  } catch (e) { return { error: true, message: e.message }; }
  const altKm = p.altitudeUnit === 'km' ? altInput : altInput / 1000;
  const satLon = (p.ngsoStat || p.satLon === '' || p.satLon === null || p.satLon === undefined) ? null : num(p.satLon);
  const hasGeo = satLon !== null && Number.isFinite(satLon);

  // NGSO 统计口径（ITU-R P.618-14 §8）：仰角不再是一个输入数，而是由「轨道高度 + 倾角 + 最低仰角」
  // 的长期仰角分布加权反解出的等效仰角。
  const ngsoStat = !!p.ngsoStat;
  const orbitAltKm = num(p.orbitAltKm);
  const inclDeg = num(p.inclDeg);
  const minElevDeg = num(p.minElevDeg);

  // The solver works in p directly. Avoid cancellation in 100-(100-p).
  const pct = solverPct == null ? itu.exceedance(availability) : itu.normalizeP(solverPct);

  // —— 仰角：优先直接输入；否则由 GEO satLon 反算。方位/斜距仅 GEO 便捷路径给出 ——
  let elevation = num(p.elevation);
  let azimuth = null, slantRange = null;
  if (hasGeo) {
    const look = geo.calculateSatelliteAngle(lat, lon, satLon, altKm);
    azimuth = Number.isFinite(look.azimuth) ? look.azimuth : null;
    if (!Number.isFinite(elevation)) elevation = look.elevation;
    slantRange = look.rangeKm;
  }

  // —— NGSO：§8 等效仰角覆盖直接输入的仰角 ——
  let s8Info = null;
  if (ngsoStat) {
    const miss = !Number.isFinite(orbitAltKm) || orbitAltKm <= 0 ? '轨道高度'
      : !Number.isFinite(inclDeg) ? '轨道倾角'
      : !Number.isFinite(minElevDeg) ? '最低仰角' : null;
    if (miss) return { error: true, message: `缺少${miss}（NGSO 统计口径需要 轨道高度 / 轨道倾角 / 最低仰角）` };
    elevation = minElevDeg;
  }

  if (!Number.isFinite(elevation)) {
    return { error: true, message: '缺少仰角（直接填仰角，或填 GEO 轨位自动换算）' };
  }
  if (elevation <= 0) {
    return { error: true, message: '卫星在地平线以下（仰角 ' + elevation.toFixed(1) + '°）', elevation };
  }
  if (elevation > 90) {
    return { error: true, message: '仰角需在 0~90° 之间（当前 ' + elevation.toFixed(1) + '°）', elevation };
  }

  // —— 雨衰：A(0.01%) → 目标 p%（第 8 参注入仰角，几何与轨道类型解耦）——
  let path;
  const quantileOnly = ngsoStat && pct && sweepTarget ? TARGET_KEYS[sweepTarget] : null;
  try {
    path = itu.propagation({ allowRainTail:true, engineering:true, f: freq, el: elevation, pol, tau: p.tau, satLon, lat, lon, hsKm: altKm,
      D: diameter, eta: efficiency / 100, p: pct, R001, inverse, quantileOnly, feederLoss,
      systemNoiseTemp: direction === 'down' ? systemNoiseTemp : undefined, pL: p.pL, waterFraction: p.waterFraction,
      orbit: ngsoStat ? { orbitAltKm, inclDeg, minElevDeg, binDeg: num(p.s8BinDeg, 1) } : null });
  } catch (e) { return { error: true, message: e.message }; }
  if (inverse) return path;
  if (quantileOnly) return { [sweepTarget]:path.value, extrapolated:path.extrapolated };
  elevation = path.el;
  s8Info = path.s8 || null;
  const { AG: gasAtten, AC: cloudAtten, AR: pathRain, AS: pathScint, AT: totalAtten,
    predictedXPD: rainXPD, estimatedXPD: estimatedRainXPD, tau, rain: { hR: rainHeight } } = path;
  const rainAtten = pct > 5 ? null : s8Info?.ar ? s8Info.ar.value : pathRain;
  const scintillation = path.scint.status === 'total-only' ? null : pathScint;
  const precipAtten = cloudAtten == null || rainAtten == null ? null : pathRain + cloudAtten;
  let gtDegradation = null, noiseIncrease = null, dnd = s8Info?.dnd?.value ?? null, rainNoiseTemp = null;
  if (direction === 'down' && path.sky && (!ngsoStat || totalAtten != null)) {
    rainNoiseTemp = path.sky.precip;
    const deltaK = (path.sky.total - path.clearSky) / 10 ** (feederLoss / 10);
    gtDegradation = 10 * Math.log10((systemNoiseTemp + deltaK) / systemNoiseTemp);
    noiseIncrease = gtDegradation;
    dnd = s8Info?.dnd ? s8Info.dnd.value : totalAtten == null ? null : totalAtten - path.clearGas + gtDegradation;
  }

  return {
    // 回显输入 / 几何（NGSO 统计口径下 elevation = §8 等效仰角，s8 给出其来源与诊断量）
    lat, lon, elevation, azimuth, slantRange, satLon: hasGeo ? satLon : null,
    s8: s8Info,
    freq, pol, polDisplay, diameter, efficiency, systemNoiseTemp, feederLoss, direction,
    rainRate: R001, rainRateAuto: rainAuto, rainHeight, tau,
    // 传播结果
    gasAtten, scintillation, cloudAtten, rainAtten, precipAtten, totalAtten, totalAttenItu: totalAtten,
    oxygenAtten: path.gas.Ao, waterAtten: path.gas.Aw, skyTemp: path.sky?.total ?? null,
    rawCloud: path.rawCloud, rawGas: path.rawGas?.A ?? null, propagation: path, altitude: altKm, altitudeUnit: 'km',
    extrapolated: path.extrapolated, totalStatus:path.totalStatus,
    warning: path.reason || (pct > 5 ? '独立雨衰超出概率范围' :
      s8Info?.ar?.status === 'bounded' ? '雨衰分位数超出可确定范围' : ''),
    rainNoiseTemp, noiseIncrease, dnd, gtDegradation, rainXPD, estimatedRainXPD, xpdStatus:path.xpdStatus,
    // 可用度 / 停时
    unavailPct: pct || null, ...availabilityStats(pct || null),
    ...(ngsoStat ? { annualAvailability:s8Info.systemAvailability,
      downtimeYear:pct ? HOURS_PER_YEAR*(1-s8Info.systemAvailability/100) : null,
      worstMonthAvail:null, downtimeWorstMonth:null } : {})
  };
}

// ============================================================================
// 反解：给定「该站能承受多大衰减」→ 求可用度
// ============================================================================
// 正向是 A(p)：给时间百分比 p 求衰减。反解是它的数值反函数 p(A)。
//
// P.618-14 式 (8) 和 §2.5 的标准下限仍为 0.001%，更小概率用工程尾部。
const PCT_MIN = itu.MIN_RAIN_P;
const PCT_MAX = 5;
const TARGET_KEYS = { rainAtten:'AR', totalAtten:'AT', dnd:'dnd' };
const SOLVE_TARGETS = {
  rainAtten: r => r.rainAtten,
  totalAtten: r => r.totalAtten,
  dnd: r => r.dnd
};

/**
 * 反解可用度：已知该站链路能承受 targetDb 的衰减，求一年中有多少时间是通的。
 *
 * @param {object} p          同 calculateRainAttenuation 的入参（availability 一项会被本函数覆盖）
 * @param {number} targetDb   可承受衰减门限（dB）
 * @param {object} [opts]     { target:'rainAtten'|'totalAtten'|'dnd', tolDb, maxIter }
 * @returns {object} {
 *   availability, outagePct, downtimeYear, worstMonthAvail, downtimeWorstMonth,
 *   errDb, iterations, rootCount, state, bounds, elevation, warn[]
 * }
 *   state: 'ok'    落在定义域内的解
 *          'below' 门限低于分布下界，未计算
 *          'above' 门限高于分布上界，未计算
 *          'flat'  A(p) 在整个定义域上几乎不随 p 变（无雨算例），无从反解
 *          'err'   正向计算本身报错
 */
function solveAvailabilityForAtten(p, targetDb, opts) {
  opts = opts || {};
  const upper = ['totalAtten', 'dnd'].includes(opts.target) ? 50 : PCT_MAX;
  if (opts.target != null && !Object.prototype.hasOwnProperty.call(SOLVE_TARGETS, opts.target)) {
    return { state: 'err', message: '衰减目标无效' };
  }
  const pick = SOLVE_TARGETS[opts.target] || SOLVE_TARGETS.rainAtten;
  const tol = num(opts.tolDb, 1e-9);
  const maxIter = Math.max(10, Math.round(num(opts.maxIter, 80)));
  const A = num(targetDb);
  if (!Number.isFinite(A)) return { state: 'err', message: '缺少可承受衰减' };

  if (p?.ngsoStat) {
    const target = opts.target || 'rainAtten';
    const key = TARGET_KEYS[target];
    const x = calculateRainAttenuation({...p,availability:99.9}, {target:key, db:A});
    if (x.error) return {state:'err',message:x.message};
    const state = x.flat ? 'flat' : x.above ? 'above' : x.p == null ? 'bounded' : 'ok';
    const annualAvailability = state === 'ok' ? (100-x.p)*x.visFrac : null;
    return {state, target, targetDb:A, bounds:x, extrapolated:x.extrapolated, warn:state==='ok'?[]:[state],
      ...availabilityStats(state==='ok'?x.p:null), annualAvailability,
      downtimeYear:annualAvailability == null ? null : HOURS_PER_YEAR*(1-annualAvailability/100),
      worstMonthAvail:null, downtimeWorstMonth:null, rootCount:state==='ok'?1:0, iterations:0,
      calls:1, errDb:state==='ok'?0:null};
  }
  const warn = [];
  let calls = 0;
  let lastFull = null;
  // 一次正向求值：**只改时间百分比**，别的一个字段都不动。
  const evalAt = (pct) => {
    calls++;
    const r = evaluateRain(p, null, pct);
    if (!r || r.error) return { error: true, message: (r && r.message) || '计算失败' };
    lastFull = r;
    const v = pick(r);
    return Number.isFinite(v) ? { v, r } : { error: true, message: r.warning || '目标量在本方向下不可用' };
  };

  const hi = evalAt(PCT_MIN);   // p 最小 → 衰减最大
  if (hi.error) return { state: 'err', message: hi.message };
  const lo = evalAt(upper);   // p 最大 → 衰减最小
  if (lo.error) return { state: 'err', message: lo.message };

  const bounds = { pctMin: PCT_MIN, pctMax: upper, attenAtPctMin: hi.v, attenAtPctMax: lo.v };
  const span = hi.v - lo.v;

  const wrap = (pct, state, errDb, rootCount, iterations) => {
    return {
      state, ...availabilityStats(pct), extrapolated: pct != null && pct < itu.MIN_P618_P,
      errDb, rootCount, iterations, calls, bounds, warn,
      elevation: lastFull ? lastFull.elevation : null,
      rainRate: lastFull ? lastFull.rainRate : null,
      target: opts.target || 'rainAtten', targetDb: A
    };
  };

  // 不把边界数值当成域外门限的解，更不能把无解作为零不可用度参与多站聚合。
  if (span === 0) { warn.push('flat'); return wrap(null, 'flat', null, 0, 0); }
  if (A < lo.v) { warn.push('belowRange'); return wrap(null, 'below', null, 0, 0); }
  if (A > hi.v) { warn.push('aboveRange'); return wrap(null, 'above', null, 0, 0); }
  if (A === hi.v) { lastFull = hi.r; return wrap(PCT_MIN, 'ok', 0, 1, 0); }
  if (A === lo.v) return wrap(upper, 'ok', 0, 1, 0);

  const g = (pct) => { const e = evalAt(pct); return e.error ? null : e.v - A; };

  let brackets;
  const edge = g(itu.MIN_P618_P);
  if (edge == null) return { state: 'err', message: '求根区间内计算失败' };
  if (edge === 0) return wrap(itu.MIN_P618_P, 'ok', 0, 1, 0);
  if (edge < 0) brackets = [[PCT_MIN, itu.MIN_P618_P]];
  else if (upper === PCT_MAX) brackets = [[itu.MIN_P618_P, upper]];
  else {
    // P.618 §2.5 式 (65) 和 (66) 在 5% 可能不连续。分段夹根，不在跳变处制造解。
    const right = 5 + 1e-12;
    const at5 = g(5);
    if (at5 == null) return { state: 'err', message: '求根区间内计算失败' };
    if (at5 === 0) return wrap(5, 'ok', 0, 1, 0);
    if (at5 < 0) brackets = [[itu.MIN_P618_P, 5]];
    else {
      const beyond = g(right);
      if (beyond == null || beyond < 0) return { state: 'err', message: '门限位于衰减分布间断区间' };
      brackets = [[right, upper]];
    }
  }
  const rootCount = brackets.length;
  const [bl, br] = brackets[brackets.length - 1];

  // Illinois 试位法：普通试位法在一端饱和时会单侧停滞（收敛慢一个量级）
  let xa = bl, xb = br;
  let fa = g(xa), fb = g(xb);
  if (fa == null || fb == null) return { state: 'err', message: '求根区间内计算失败' };
  let x = xa, fx = fa, iter = 0;
  if (fa === 0) { x = xa; fx = 0; }
  else if (fb === 0) { x = xb; fx = 0; }
  else {
    let side = 0;
    for (iter = 0; iter < maxIter; iter++) {
      x = xb - fb * (xb - xa) / (fb - fa);
      if (!Number.isFinite(x) || x <= Math.min(xa, xb) || x >= Math.max(xa, xb)) x = 0.5 * (xa + xb);
      fx = g(x);
      if (fx == null) return { state: 'err', message: '求根迭代中计算失败' };
      if (Math.abs(fx) <= tol) break;
      if ((fx > 0) === (fa > 0)) {
        xa = x; fa = fx;
        if (side === -1) fb *= 0.5;      // 同侧连续命中 → 保留端的 f 折半
        side = -1;
      } else {
        xb = x; fb = fx;
        if (side === 1) fa *= 0.5;
        side = 1;
      }
      if (Math.abs(xb - xa) <= Number.EPSILON * Math.abs(x)) break;
    }
  }
  if (Math.abs(fx) > tol) return { state: 'err', message: '衰减反解未收敛' };
  const final = evalAt(x);
  if (final.error || Math.abs(final.v - A) > tol) return { state: 'err', message: '求根迭代中计算失败' };
  return wrap(itu.exceedance(final.r.availability), 'ok', final.v - A, rootCount, iter);
}

// 只传绘图和读数需要的数值，避免每个采样点都跨 IPC 携带传播模型的中间结果。
const SWEEP_FIELDS = [
  'rainAtten', 'totalAtten', 'dnd', 'gtDegradation', 'gasAtten', 'cloudAtten', 'scintillation',
  'oxygenAtten', 'waterAtten', 'skyTemp', 'clearSky', 'rainNoiseTemp', 'unavailPct',
  'downtimeYear', 'worstMonthAvail', 'downtimeWorstMonth', 'annualAvailability', 'elevation'
];

function sweepValues(r) {
  const values = {};
  for (const key of SWEEP_FIELDS) {
    const v = key === 'clearSky' ? r.propagation?.clearSky : r[key];
    values[key] = !r.error && Number.isFinite(v) ? v : null;
  }
  return values;
}

function sweepSamples(axis, min, max, range) {
  const steps = Math.max(2, Math.min(400, Math.round(num(range.steps, 120))));
  // 最宽的可用度区间横跨近七个数量级，需容纳每级 1/2/5 刻度和算例。
  const anchors = Array.isArray(range.anchors) ? range.anchors.slice(0, 24) : [];
  // 先恢复概率节点，避免 100 − 99.99999 的消减误差传递到每个整十倍锚点。
  const u1 = anchors.length ? itu.exceedance(min) : 100 - min;
  const u2 = anchors.length ? itu.exceedance(max) : 100 - max;
  const logU = range.spacing === 'log-unavail' && axis === 'availability' && u1 > 0 && u2 > 0;
  // 先算步长，避免 0.25 GHz、0.5° 等精确可表示的横坐标在 CSV 中带浮点尾数。
  const step = (max - min) / (steps - 1);
  const xs = [];
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    // 两端取原值，不让 100 − u 的浮点往返把区间端点挪掉（标记点正好落在端点时要对得上）
    const x = (i === 0) ? min : (i === steps - 1) ? max
      : logU ? (100 - u1 * Math.pow(u2 / u1, t)) : (min + step * i);
    xs.push(x);
  }
  if (!anchors.length) return xs;
  const snapped = new Set();
  for (const a of anchors) {
    if (!Number.isFinite(a) || a <= min || a >= max) continue;
    if (range.snapAnchors === true) {
      // 按扫描坐标找最近的采样位，避免 NGSO 为每条刻度线再算一次分布。
      // 两个锚点落在同一采样位时都保留，且不移动区间端点。
      const t = logU ? Math.log(u1 / itu.exceedance(a)) / Math.log(u1 / u2) : (a - min) / (max - min);
      const i = Math.round(t * (steps - 1));
      if (i > 0 && i < steps - 1 && !snapped.has(i)) {
        xs[i] = a;
        snapped.add(i);
      } else xs.push(a);
      continue;
    }
    // 等比分点与输入值可能只差几个浮点末位。此时保留精确锚点，不挪动两端。
    const tol = 4 * Number.EPSILON * Math.max(1, Math.abs(a));
    const index = xs.findIndex(x => Math.abs(a - x) <= tol);
    if (index < 0) xs.push(a);
    else if (index > 0 && index < steps - 1) xs[index] = a;
  }
  return [...new Set(xs)].sort((a, b) => a - b);
}

/**
 * 曲线扫描：固定其余参数，扫某一自变量 → [{x, y, extrapolated, values?}]。
 * @param {object} p     基准算例参数（同 calculateRainAttenuation）
 * @param {string} axis  'availability' | 'frequency' | 'rainRate' | 'elevation'
 * @param {object} range { min, max, steps, spacing, target, multi, anchors, snapAnchors }
 *   spacing 'log-unavail'（仅可用度轴）：按不可用度 u = 100 − 可用度 等比取点。
 *   multi 为 true 时一次计算各指标；anchors 提供至多 24 个关键横坐标。
 *   snapAnchors 为 true 时优先用关键横坐标替换最近的内部采样点。
 */
function sweepRainAttenuation(p, axis, range) {
  range = range || {};
  const min = num(range.min), max = num(range.max);
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return { axis, points: [] };
  const multi = range.multi === true;
  const points = [];
  for (const x of sweepSamples(axis, min, max, range)) {
    const q = Object.assign({}, p);
    if (axis === 'availability') q.availability = x;
    else if (axis === 'frequency') q.freq = x;
    else if (axis === 'rainRate') q.rainRate = x;
    else if (axis === 'elevation') {
      // 直接扫仰角（GEO 也用 x 覆盖轨位反算值）。仰角轴与 §8 等效仰角互斥——扫的就是「单仰角下
      // 雨衰随仰角怎么变」，故本轴关掉 NGSO 统计口径，否则 x 会被 §8 解出的等效仰角原样盖掉。
      q.elevation = x; q.ngsoStat = false;
      q.tau = itu.localTilt(q.pol || 'C', num(q.lat), num(q.lon), p.ngsoStat ? undefined : num(q.satLon), q.tau);
      q.satLon = undefined;
    }
    // NGSO 单曲线仍可只反解指定分位数；多曲线需与单站详情相同的完整传播结果。
    const r = multi ? calculateRainAttenuation(q) : evaluateRain(q, null, null, range.target || 'rainAtten');
    const value = !r.error ? (SOLVE_TARGETS[range.target] || SOLVE_TARGETS.rainAtten)(r) : null;
    const y = Number.isFinite(value) ? value : null;
    const point = { x, y, extrapolated: !!r.extrapolated };
    if (multi) point.values = sweepValues(r);
    points.push(point);
  }
  return { axis, points };
}

// ============================================================================
// 多站总可用度：把「逐站可用度（直接给 / 由可承受衰减反解）→ 纯概率论聚合」串成一次调用
// ============================================================================
// 数学在 rainDiversity.js（纯函数、不认识引擎），本函数只做编排与口径对接。

/**
 * 多站总可用度。
 * @param {Array} cases 每站一个：calculateRainAttenuation 的入参 + { attenBudgetDb, name }
 * @param {object} opt {
 *   inputMode,                  // 'atten' 由可承受衰减反解（默认）| 'avail' 直接读各站可用度
 *   nMin,                       // 最少可用站数（默认 = 全部参与站，即一站倒系统即倒）
 *   target,                     // 反解目标量 'rainAtten'|'totalAtten'|'dnd'
 *   tSwMin, uBudgetPct, nSwPerYear   // 切换预算
 * }
 */
function solveMultiSite(cases, opt) {
  opt = opt || {};
  const div = require('./rainDiversity.js');
  const list = Array.isArray(cases) ? cases : [];
  const target = opt.target || 'rainAtten';

  // 输入方式：'atten' 由「可承受衰减」反解可用度（默认）；'avail' 直接读各站「可用度」列。
  // 'avail' 下不碰反解，各站不可用度就是 100 − 可用度 —— 纯概率论入口，零传播模型假设。
  const byAvail = opt.inputMode === 'avail';

  const correlated = opt.assumption === 'p618' || (opt.assumption == null && list.length === 2 &&
    list.every(c=>num(c.rainProbability)>0));
  const sites = list.map((c, i) => {
    const name = c.stationName || ('站 ' + (i + 1));
    const budget = num(c.attenBudgetDb);
    const availIn = num(c.availability);
    const out = {
      idx: i, name,
      lat: num(c.lat), lon: num(c.lon),
      attenBudgetDb: Number.isFinite(budget) ? budget : null,
      availInputPct: Number.isFinite(availIn) ? availIn : null,
      solve: null, atten: null, warn: []
    };

    if (byAvail) {
      // 直接给可用度：不反解，按输入值直接构造与反解同形的结果对象
      if (!(availIn >= 0 && availIn <= 100)) { out.warn.push('noAvail'); return out; }
      const pct = itu.exceedance(availIn);
      out.solve = {
        state: 'given', ...availabilityStats(pct),
        errDb: null, rootCount: 1, warn: []
      };
    } else {
      if (!Number.isFinite(budget)) { out.warn.push('noBudget'); return out; }
      out.solve = solveAvailabilityForAtten(c, budget, { target });
      if (out.solve.state !== 'ok') { out.warn.push(out.solve.state); return out; }
    }

    // 该站工作点（= 它自己的不可用度对应的时间百分比）上的三档衰减，两种输入方式都给：
    //   反解模式下三档里有一档就是用户填的门限，另两档是同一工作点的换算；
    //   直接给可用度模式下，三档就是「这个可用度需要多大余量」的答案。
    const at = calculateRainAttenuation(Object.assign({}, c, { availability: out.solve.availability }));
    if (at && !at.error) {
      out.solve.extrapolated = at.extrapolated;
      out.atten = {
        rain: at.rainAtten,
        total: at.totalAtten,
        dnd: at.dnd == null ? null : at.dnd,
        elevation: at.elevation, rainRate: at.rainRate
      };
      if (byAvail && c.ngsoStat && at.s8) {
        out.solve.annualAvailability = at.s8.visFrac * availIn;
        out.solve.downtimeYear = HOURS_PER_YEAR * (1-out.solve.annualAvailability/100);
      }
    } else {
      out.warn.push('propagationUnavailable');
      if (byAvail && c.ngsoStat) out.solve = null;
    }
    return out;
  });

  const active = sites.filter((s) => Number.isFinite(s.solve?.outagePct));
  const nMin = num(opt.nMin, active.length);

  const result = { assumption: "independent", sites, nMin, activeCount: active.length, target, inputMode: byAvail ? 'avail' : 'atten', warn: [] };
  if (correlated) {
    result.assumption='p618';
    if (list.length !== 2 || target !== 'rainAtten' || list.some(c=>c.ngsoStat))
      return {...result,error:true,message:'P.618 双站分集需要两条固定路径的雨衰门限'};
    if (active.length !== 2) return {...result,error:true,message:'双站雨衰门限缺失或超出概率范围'};
  }
  if (sites.some(s => s.solve?.state === 'bounded')) {
    return {...result,error:true,message:'站点中断概率仅有上下界'};
  }
  if (!active.length) { result.warn.push('noSites'); return result; }

  if (!Number.isInteger(nMin) || nMin < 1 || nMin > active.length) {
    return { ...result, error: true, message: '最少可用站数超出参与站数范围' };
  }
  // —— 系统聚合：P(中断站数 ≥ L)，各站中断按相互独立计（口径见 rainDiversity.js 文件头）——
  if (correlated) {
    try {
      const fits=list.map((c,i)=>{
        const station = active[i];
        // The Weibull tail already supplies a marginal probability. A
        // second log-normal fit would change the prescribed availability.
        if (station.solve.extrapolated) {
          const rainPct = num(c.rainProbability);
          if (!(rainPct > station.solve.outagePct && rainPct < 100)) throw new RangeError('缺少有效年降雨概率');
          return { rainPct, threshold:station.atten?.rain, conditional:station.solve.outagePct / rainPct };
        }
        const path=calculateRainAttenuation({...c,availability:99.99,direction:'up'});
        if (path.error) throw new Error(path.message);
        const A=p=>itu.scaleRainAttenP618_14(path.propagation.rain.A001,p,path.lat,path.elevation);
        const fit=div.fitRain(num(c.rainProbability),A);
        fit.threshold=byAvail ? station.atten?.rain : station.attenBudgetDb;
        return fit;
      });
      const [a,b]=active;
      const h=Math.sin((a.lat-b.lat)*D2R/2)**2+Math.cos(a.lat*D2R)*Math.cos(b.lat*D2R)*Math.sin((a.lon-b.lon)*D2R/2)**2;
      const km=2*6371*Math.asin(Math.sqrt(Math.min(1,Math.max(0,h))));
      result.system=div.jointOutage(...fits,km,nMin);
      result.assumption='p618';
    } catch(e) { return {...result,error:true,message:e.message}; }
  } else {
    result.system = div.aggregate(active.map(s=>s.solve.annualAvailability != null
      ? 100-s.solve.annualAvailability : s.solve.outagePct), nMin);
  }
  result.system.names = active.map((s) => s.name);

  // —— 切换：独立可加项，直接并进年度总账 ——
  // U_sw = 次数 × 单次时长 / 全年分钟数。它进不了联合概率模型（静态模型没有时间轴），
  // 只能这样相加。已知偏保守：系统已中断的时段里也在计切换，这部分被算了两遍。
  if (opt.tSwMin != null || opt.uBudgetPct != null || opt.nSwPerYear != null) {
    const sw = div.switchBudget({
      tSwMin: opt.tSwMin, uBudgetPct: opt.uBudgetPct, nSwPerYear: opt.nSwPerYear
    });
    if (sw.error) return { ...result, ...sw };
    if (Number.isFinite(sw.switchUnavailPct)) {
      sw.unavail = sw.switchUnavailPct / 100;
      sw.total = Math.min(1, result.system.unavail + sw.unavail);
    }
    result.switch = sw;
  }
  return result;
}

module.exports = {
  calculateRainAttenuation, sweepRainAttenuation, s8EquivalentElevation,
  solveAvailabilityForAtten, solveMultiSite, PCT_MIN, PCT_MAX
};
