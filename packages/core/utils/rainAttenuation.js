// 独立雨衰计算入口。所有扫描、反解和多站计算都通过 calculateRainAttenuation 进入统一传播内核。
const geo = require('./linkCalculator.js');
const itu = require('./itu/index.js');
const { CONSTANTS } = require('./constants.js');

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

// GEO 站星斜距（余弦定理，km）——纯信息量，供详情「Path distance to satellite」显示
function geoSlantRange(lat, lon, satLon) {
  const latR = lat * D2R;
  const dLon = (lon - satLon) * D2R;
  const cosT = Math.cos(latR) * Math.cos(dLon);
  const Re = CONSTANTS.EARTH_RADIUS;
  const Ro = CONSTANTS.EARTH_RADIUS + CONSTANTS.SATELLITE_ALTITUDE;
  return Math.sqrt(Re * Re + Ro * Ro - 2 * Re * Ro * cosT);
}

// 旧调用入口保留参数和结果形状。等效仰角以 §8 积分后的总大气衰减确定。
function s8EquivalentElevation(q = {}) {
  try {
    const path = itu.propagation({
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
function calculateRainAttenuation(p) {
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
  let altM, R001;
  const rainAuto = p.rainRate == null || String(p.rainRate).trim() === '';
  try {
    altM = itu.altitudeAt(p.altitude, lat, lon);
    R001 = itu.rainRateAt(p.rainRate, lat, lon);
  } catch (e) { return { error: true, message: e.message }; }
  const altKm = altM / 1000;
  const satLon = (p.ngsoStat || p.satLon === '' || p.satLon === null || p.satLon === undefined) ? null : num(p.satLon);
  const hasGeo = satLon !== null && Number.isFinite(satLon);

  // NGSO 统计口径（ITU-R P.618-14 §8）：仰角不再是一个输入数，而是由「轨道高度 + 倾角 + 最低仰角」
  // 的长期仰角分布加权反解出的等效仰角。
  const ngsoStat = !!p.ngsoStat;
  const orbitAltKm = num(p.orbitAltKm);
  const inclDeg = num(p.inclDeg);
  const minElevDeg = num(p.minElevDeg);

  const pct = itu.exceedance(availability);

  // —— 仰角：优先直接输入；否则由 GEO satLon 反算。方位/斜距仅 GEO 便捷路径给出 ——
  let elevation = num(p.elevation);
  let azimuth = null, slantRange = null;
  if (hasGeo) {
    const look = geo.calculateSatelliteAngle(lat, lon, satLon);
    azimuth = Number.isFinite(look.azimuth) ? look.azimuth : null;
    if (!Number.isFinite(elevation)) elevation = look.elevation;
    slantRange = geoSlantRange(lat, lon, satLon);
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
  try {
    path = itu.propagation({ f: freq, el: elevation, pol, tau: p.tau, satLon, lat, lon, hsKm: altKm,
      D: diameter, eta: efficiency / 100, p: pct, R001, pL: p.pL, waterFraction: p.waterFraction,
      orbit: ngsoStat ? { orbitAltKm, inclDeg, minElevDeg, binDeg: num(p.s8BinDeg, 1) } : null });
  } catch (e) { return { error: true, message: e.message }; }
  elevation = path.el;
  s8Info = path.s8 || null;
  const { AG: gasAtten, AC: cloudAtten, AR: rainAtten, AS: scintillation, AT: totalAtten,
    XPD: rainXPD, tau, rain: { hR: rainHeight } } = path;
  const precipAtten = cloudAtten == null ? null : rainAtten + cloudAtten;
  let gtDegradation = null, noiseIncrease = null, dnd = null, rainNoiseTemp = null;
  if (direction === 'down' && path.sky) {
    rainNoiseTemp = path.sky.precip;
    const deltaK = (path.sky.total - path.clearSky) / 10 ** (feederLoss / 10);
    gtDegradation = 10 * Math.log10((systemNoiseTemp + deltaK) / systemNoiseTemp);
    noiseIncrease = gtDegradation;
    dnd = totalAtten == null ? null : totalAtten - path.clearGas + gtDegradation;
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
    rawCloud: path.rawCloud, rawGas: path.rawGas?.A ?? null, propagation: path, altitude: altM,
    warning: path.reason,
    rainNoiseTemp, noiseIncrease, dnd, gtDegradation, rainXPD,
    // 可用度 / 停时
    unavailPct: pct, ...availabilityStats(pct)
  };
}

// ============================================================================
// 反解：给定「该站能承受多大衰减」→ 求可用度
// ============================================================================
// 正向是 A(p)：给时间百分比 p 求衰减。反解是它的数值反函数 p(A)。
//
// 纯雨衰按 P.618-14 式 (8)，总大气衰减与下行总劣化量按 §2.5。
const PCT_MIN = 0.001;
const PCT_MAX = 5;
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

  const warn = [];
  let calls = 0;
  let lastFull = null;
  // 一次正向求值：**只改时间百分比**，别的一个字段都不动。
  const evalAt = (pct) => {
    calls++;
    const r = calculateRainAttenuation(Object.assign({}, p, { availability: 100 - pct }));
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
      state, ...availabilityStats(pct),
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

  // 括号区间。GEO 路径下仰角固定、A(p) 由标度式的幂律严格单调递减，端点已经把根夹住了，
  // 无需粗扫（省 40 次引擎调用，整表反解快 5 倍）。只有 NGSO §8 路径要粗扫：等效仰角随 p 变，
  // 而雨衰对仰角本就非单调（本仓已踩过这个坑），可能出现多个根。
  let brackets;
  if (!p?.ngsoStat) {
    if (upper === PCT_MAX) brackets = [[PCT_MIN, upper]];
    else {
      // P.618 §2.5 式 (65) 和 (66) 在 5% 可能不连续。分段夹根，不在跳变处制造解。
      const right = 5 + 1e-12;
      const at5 = g(5);
      if (at5 == null) return { state: 'err', message: '求根区间内计算失败' };
      if (at5 === 0) return wrap(5, 'ok', 0, 1, 0);
      if (at5 < 0) brackets = [[PCT_MIN, 5]];
      else {
        const beyond = g(right);
        if (beyond == null || beyond < 0) return { state: 'err', message: '门限位于衰减分布间断区间' };
        brackets = [[right, upper]];
      }
    }
  } else {
    const N = 40;
    const xs = [], gs = [];
    for (let i = 0; i < N; i++) {
      const t = i / (N - 1);
      const pct = i === N - 1 ? upper : PCT_MIN * Math.pow(upper / PCT_MIN, t);
      xs.push(pct); gs.push(g(pct));
    }
    if (upper > PCT_MAX) {
      const next = xs.findIndex(x => x > 5);
      xs.splice(next, 0, 5, 5 + 1e-12);
      gs.splice(next, 0, g(5), g(5 + 1e-12));
    }
    brackets = [];
    for (let i = 1; i < xs.length; i++) {
      const a = gs[i - 1], b = gs[i];
      if (a == null || b == null) continue;
      if (a === 0) brackets.push([xs[i - 1], xs[i - 1]]);
      else if (xs[i - 1] === 5 && xs[i] > 5) continue;
      else if ((a > 0 && b < 0) || (a < 0 && b > 0)) brackets.push([xs[i - 1], xs[i]]);
    }
  }
  const rootCount = brackets.length;
  if (!rootCount) return { state: 'err', message: '门限位于衰减分布间断区间' };
  if (rootCount > 1) warn.push('multiRoot');

  // 多根时取**最大** p 的那个根：A(p) 是「被超过 p% 时间的衰减」，本该是单调的
  // 反 CCDF；出现多根说明 §8 等效仰角把它弄成了非单调。最大根是衰减最终落到
  // 门限以下的那一点，P(A>门限) ≈ 该 p，既更接近 CCDF 定义也更保守（不高报可用度）。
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
      if (Math.abs(xb - xa) <= 1e-12) break;
    }
  }
  if (Math.abs(fx) > tol) return { state: 'err', message: '衰减反解未收敛' };
  const final = evalAt(x);
  if (final.error || Math.abs(final.v - A) > tol) return { state: 'err', message: '求根迭代中计算失败' };
  return wrap(final.r.unavailPct, 'ok', final.v - A, rootCount, iter);
}

/**
 * 曲线扫描：固定其余参数，扫某一自变量 → [{x, y=雨衰(dB)}]，供交互式坐标系绘制。
 * @param {object} p     基准算例参数（同 calculateRainAttenuation）
 * @param {string} axis  'availability' | 'frequency' | 'rainRate' | 'elevation'
 * @param {object} range { min, max, steps, spacing }
 *   spacing 'log-unavail'（仅可用度轴）：按不可用度 u = 100 − 可用度 等比取点。
 *   高可用度区间线性取点等于白扫——99.99 ~ 99.99999 里 120 个线性点有 119 个落在 99.999 之前，
 *   最后一个「9」只剩一个点，曲线在末端全靠直线连；等比取点则每个「9」都摊到同样多的点。
 */
function sweepRainAttenuation(p, axis, range) {
  range = range || {};
  const steps = Math.max(2, Math.min(400, Math.round(num(range.steps, 120))));
  const min = num(range.min), max = num(range.max);
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return { axis, points: [] };
  const u1 = 100 - min, u2 = 100 - max;
  const logU = range.spacing === 'log-unavail' && axis === 'availability' && u1 > 0 && u2 > 0;
  const points = [];
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    // 两端取原值，不让 100 − u 的浮点往返把区间端点挪掉（标记点正好落在端点时要对得上）
    const x = (i === 0) ? min : (i === steps - 1) ? max
      : logU ? (100 - u1 * Math.pow(u2 / u1, t)) : (min + (max - min) * t);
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
    const r = calculateRainAttenuation(q);
    const value = !r.error ? (SOLVE_TARGETS[range.target] || SOLVE_TARGETS.rainAtten)(r) : null;
    const y = Number.isFinite(value) ? value : null;
    points.push({ x, y });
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
      out.atten = {
        rain: at.rainAtten,
        total: at.totalAtten,
        dnd: at.dnd == null ? null : at.dnd,
        elevation: at.elevation, rainRate: at.rainRate
      };
    } else out.warn.push('propagationUnavailable');
    return out;
  });

  const active = sites.filter((s) => Number.isFinite(s.solve?.outagePct));
  const nMin = num(opt.nMin, active.length);

  const result = { assumption: "independent", sites, nMin, activeCount: active.length, target, inputMode: byAvail ? 'avail' : 'atten', warn: [] };
  if (!active.length) { result.warn.push('noSites'); return result; }

  if (!Number.isInteger(nMin) || nMin < 1 || nMin > active.length) {
    return { ...result, error: true, message: '最少可用站数超出参与站数范围' };
  }
  // —— 系统聚合：P(中断站数 ≥ L)，各站中断按相互独立计（口径见 rainDiversity.js 文件头）——
  result.system = div.aggregate(active.map((s) => s.solve.outagePct), nMin);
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
