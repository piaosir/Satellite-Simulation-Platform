// Station height is MSL (km), D in m, eta a fraction, angles in degrees, f in GHz.
const { normalizeP, exceedance, MIN_RAIN_P, MIN_P618_P } = require('./probability.js');
const { fitRainTail, rainFromTail, binTail } = require('./rainTail.js');
const { calculateSinglePathRainAttenuation, scaleRainAttenP618_14 } = require('./p618rain.js');
const { rainXpd, estimateRainXpd, calculatePolarizationAngle } = require('./p618xpd.js');
const { scintillation, budgetScintillation, scintFactor } = require('./p618scint.js');
const { skyNoise } = require('./p618sky.js');
const { budgetCloud, getLiquidWater } = require('./p840.js');
const { gaseousAttenuationSite, terrainKm } = require('./gasSite.js');
const { cloudLiquidFraction, scintillationApplies } = require('./p2041.js');
const { queryRainRate } = require('../rainRate.js');
const { queryElevation } = require('../elevation.js');
const { getNwet } = require('../../data/nwet.js');
const { mapRevision } = require('../../data/ituMaps.js');
const { circularElevDistribution } = require('../ngsoElevStats.js');
const { isSpaceTerminal, spaceRay, spacePathError } = require('../stationGeometry.js');

const empty = x => x == null || (typeof x === 'string' && !x.trim());
function stationValue(value, lookup, key, lat, lon) {
  if (!empty(value)) {
    if ((typeof value === 'number' || typeof value === 'string') && Number.isFinite(+value)) return +value;
    throw new RangeError(key === 'altitude' ? '海拔高度无效' : '降雨率无效');
  }
  const row = lookup(lat, lon);
  if (!row || !row.success || !Number.isFinite(row[key])) throw new Error(row?.error || '站址数据未就绪');
  return row[key];
}
function rainRateAt(value,lat,lon,availability) {
  if (empty(value) && availability === 100) {
    const row = queryRainRate(lat,lon);
    return row.success && Number.isFinite(row.rainRate) ? row.rainRate : null;
  }
  return stationValue(value,queryRainRate,'rainRate',lat,lon);
}
// Legacy callers and P.1511 use metres. Explicit station heights follow the scene unit.
function altitudeAt(value, lat, lon, unit = 'm') {
  if (!empty(value)) return stationValue(value, queryElevation, 'altitude', lat, lon);
  const metres = stationValue(null, queryElevation, 'altitude', lat, lon);
  return unit === 'km' ? metres / 1000 : metres;
}

// ITU-R P.525-5 §2.2, space waves. Use the wavelength form to avoid a rounded dB constant.
function freeSpaceLoss(f, km) {
  if (![f,km].every(Number.isFinite) || !(f>0 && km>0)) throw new RangeError('频率或斜距无效');
  return 20 * Math.log10(4 * Math.PI * km * 1000 * f / 0.299792458);
}

// P.618-14 §2.5 (65)–(68). p=0 is the application's clear-sky scenario.
function totalAtmosphere(p, AG, AC, AR, AS) {
  p = normalizeP(p);
  if (!Number.isFinite(AG)) return null;
  if (p === 0) return AG;
  if (!(p >= 0.001 && p <= 50) || ![AC, AS].every(Number.isFinite) ||
      (p <= 5 && !Number.isFinite(AR))) return null;
  return AG + Math.hypot(AC + (p <= 5 ? AR : 0), AS);
}

function localTilt(pol, lat, lon, satLon, tau) {
  if (require('./p838.js').isCircular(pol)) return 45;
  if (!empty(tau) && Number.isFinite(+tau)) return +tau;
  const skew = Number.isFinite(satLon) ? calculatePolarizationAngle(lon, lat, satLon) : 0;
  return skew + (String(pol).toUpperCase() === 'V' || pol === '垂直线极化' ? 90 : 0);
}

function gasAt(q, el, pPct, raw = false) {
  const { f, lat, lon, hsKm, engineering, airborne, highFrequencyBudget } = q;
  return gaseousAttenuationSite({ f, el, lat, lon, hsKm, pPct, raw, engineering, airborne, highFrequencyBudget });
}

function scintAt(q, el, p, hR) {
  if (p === 0) return { A:0, status:'clear' };
  if (q.airborne && scintillationApplies(q.hsKm,hR) === false)
    return { A:0, sigma:0, status:'above-rain' };
  const method = q.engineering ? budgetScintillation : scintillation;
  const result = method({...q,el,p});
  if (q.estimatedNwet && Number.isFinite(result.A)) {
    result.status = 'estimated';
    result.nwetSource = q.estimatedNwet;
  }
  return result;
}

function fixed(q, compact = false) {
  const { f, el, lat, lon, hsKm, R001, pol, tau, Nwet, p } = q;
  const clear = p === 0;
  const effectiveP = clear ? 50 : Math.max(5, p);
  const gas = gasAt(q, el, effectiveP);
  if (!Number.isFinite(gas.A)) throw new Error(gas.error || '气体吸收数据未就绪');
  const rain = calculateSinglePathRainAttenuation(R001, f, pol, lat, lon, null, hsKm, el, tau, undefined, q.engineering, q.highFrequencyBudget);
  const fraction = q.airborne ? cloudLiquidFraction(hsKm,rain.hR) : 1;
  const cloud = clear ? 0 : budgetCloud(q, el, effectiveP, rain.hR, fraction);
  const extended = !clear && p < MIN_P618_P;
  const scale = pct => scaleRainAttenP618_14(rain.A001, pct, lat, el);
  if (extended) {
    rain.tail = fitRainTail(scale);
    if (!rain.tail) throw new RangeError('雨衰尾部拟合无效');
  }
  const AR = clear || p > 5 ? 0 : extended ? rainFromTail(rain.tail, p) : scale(p);
  // Extend only the rain term. Hold scintillation at the §2.5 boundary.
  const composeP = extended ? MIN_P618_P : p;
  const scint = scintAt(q,el,composeP,rain.hR);
  const AT = totalAtmosphere(composeP, gas.A, cloud, AR, scint.A);
  if (compact) return AT;
  const raw = !clear && p >= 0.01 && p < 5;
  const rawGas = raw ? gasAt(q, el, p, true)
    : p >= 5 ? gas : null;
  const rawCloud = raw ? budgetCloud(q, el, p, rain.hR, fraction) : p >= 5 ? cloud : null;
  const ctx = { R001, pol, lat, lon, altitude:hsKm, hR:rain.hR, tauDeg:tau, highFrequencyBudget:q.highFrequencyBudget };
  const strict = rainXpd(AR, f, tau, el, p, ctx);
  const estimate = q.engineering && strict.status === 'range'
    ? estimateRainXpd(AR, f, tau, el, p, ctx) : null;
  const xpdStatus = estimate ? (extended ? 'extrapolated' : 'estimated') : strict.status;
  const validCloud = Number.isFinite(cloud);
  const sky = validCloud && Number.isFinite(AR) ? skyNoise({ A_G: gas.A, A_C: cloud, A_R: AR, Ts: gas.T }) : null;
  const clearGas = clear ? gas : gasAt(q, el, 50);
  const clearSky = skyNoise({ A_G: clearGas.A, Ts: clearGas.T }).clear;
  const reason = !Number.isFinite(AR) ? 'P.618 雨衰缺测或超出适用范围'
    : !validCloud ? 'P.840 云雾衰减缺测或超出适用范围'
    : AT == null ? 'P.618 闪烁缺少输入或超出适用范围' : '';
  const cloudStatus = clear ? 'clear' : !validCloud ? 'missing' : fraction===0 ? 'above-cloud'
    : el < 5 || f < 1 || f > 200 || fraction < 1 ? 'estimated' : 'ok';
  // 晴空的 Annex 2 统计法可直接用至 350 GHz。高频雨衰、闪烁和分层参考大气为工程估算。
  const highFrequencyEstimate = q.highFrequencyBudget && (!clear || gas.status === 'estimated');
  const totalStatus = !Number.isFinite(AT) ? 'missing' : highFrequencyEstimate ? 'estimated' : clear ? 'clear' :
    extended || q.airborne || gas.status==='estimated' || cloudStatus==='estimated' ||
    scint.status==='estimated' || scint.status==='total-only' || rain.status==='estimated' ? 'estimated' : 'ok';
  return { ...(highFrequencyEstimate ? { highFrequencyEstimate:true } : {}), extrapolated:extended, totalStatus, noRain: totalAtmosphere(composeP, gas.A, cloud, 0, scint.A), clearGas: clearGas.A, clearSky, p, effectiveP, el, hsKm, R001, tau, rain, gas, rawGas, scint, Nwet, sky, reason,
    rawCloud: Number.isFinite(rawCloud) ? rawCloud : null,
    airborne:q.airborne, fraction, cloudStatus,
    L: clear || fraction === 0 ? 0 : validCloud ? fraction*getLiquidWater(lat, lon, effectiveP) : null,
    AG: gas.A, AR:Number.isFinite(AR) ? AR : null, AC: validCloud ? cloud : null, AS: scint.A, AT,
    XPD: strict.XPD ?? estimate?.XPD ?? null, xpdStatus,
    predictedXPD:strict.XPD, estimatedXPD:estimate?.XPD ?? null, xpdEstimate:estimate };
}

const { distribution, nodes, rainNodes } = require('./elevationDistribution.js');
const distributions = new Map();

function orbital(q, orbit) {
  const { orbitAltKm, inclDeg, minElevDeg, binDeg } = orbit;
  const key = [mapRevision(), q.allowRainTail, q.engineering, q.airborne, q.lat, q.lon, q.hsKm, q.R001, q.f, q.tau, q.D, q.eta, q.Nwet,
    q.systemNoiseTemp, q.feederLoss, q.pL, q.waterFraction, orbitAltKm, inclDeg, minElevDeg, binDeg].join('/');
  let dist = distributions.get(key);
  if (!dist) {
    const geo = circularElevDistribution({ latDeg:q.lat, altKm:orbitAltKm, inclDeg,
      minElevDeg, binDeg, stationKm:q.hsKm });
    if (!geo.bins?.length) throw new Error(geo.message || '卫星不可见');
    // Below 5%, gas and cloud are fixed at 5% (67,68). Store independent
    // samples for each target, preserving the jump just above 5%.
    const rows = geo.bins.map(({ w, elDeg: el }) => {
      const base = fixed({ ...q, el, p: 5 });
      const rain = p => scaleRainAttenP618_14(base.rain.A001, p, q.lat, el);
      const total = [], degradation = [];
      // §2.4.2–3 的低仰角衰落不满足 A(p)=a(p)σ，必须按概率节点重算。
      const scintAtP = p => Number.isFinite(base.scint.sigma)
        ? scintFactor(p) * base.scint.sigma : scintAt(q,el,p,base.rain.hR).A;
      if (base.AT != null) {
        for (const p of nodes) {
          const ar = p <= 5 ? rain(p) : 0;
          const gas = p <= 5 ? base.gas : gasAt(q, el, p);
          const ag = gas.A;
          const ac = p <= 5 ? base.AC : budgetCloud(q, el, p, base.rain.hR, base.fraction);
          const at = totalAtmosphere(p, ag, ac, ar, scintAtP(p));
          if (!Number.isFinite(at)) throw new RangeError('仰角箱总大气衰减不可用');
          total.push(at);
          if (q.systemNoiseTemp) {
            const sky = skyNoise({ A_G:ag, A_C:ac, A_R:ar, Ts:base.gas.T });
            const delta = (sky.total - base.clearSky) / 10 ** ((q.feederLoss ?? 0)/10);
            degradation.push(at - base.clearGas + 10 * Math.log10(1 + delta/q.systemNoiseTemp));
          }
        }
      }
      const fit = q.allowRainTail && fitRainTail(rain);
      if (!total.length) return { w, rain, total, degradation, fit };
      const scint = scintAtP(MIN_P618_P);
      const loss = ar => base.AG + Math.hypot(base.AC + ar, scint);
      const rainForLoss = x => Math.sqrt(Math.max(0, (x-base.AG)**2 - scint**2)) - base.AC;
      const dnd = ar => {
        const sky = skyNoise({ A_G:base.AG, A_C:base.AC, A_R:ar, Ts:base.gas.T });
        const delta = (sky.total - base.clearSky) / 10 ** ((q.feederLoss ?? 0)/10);
        return loss(ar) - base.clearGas + 10 * Math.log10(1 + delta/q.systemNoiseTemp);
      };
      // AR=0 时，AG、AC、AS 已按工程尾部规则保持边界，故 AT 和 DND
      // 在 p < 0.001% 同时达到上限。不能在 §8 反解中把此段误报为缺测。
      const capped = fit?.anchor === 0;
      const totalTail = capped
        ? { capped: true, max: total[0] } : binTail(fit, loss, rainForLoss);
      const noiseTail = q.systemNoiseTemp && (capped
        ? { capped: true, max: degradation[0] } : binTail(fit,dnd));
      const deterministic = base.gas.method === 'annex1-layered' && base.fraction===0 && base.scint.status==='above-rain';
      return { w, rain, total, degradation, fit, noiseTail, totalTail, deterministic, estimated:base.totalStatus==='estimated' };
    });
    const extended = q.allowRainTail;
    dist = { geo, estimated:rows.some(r=>r.estimated), AR:distribution(rows, rainNodes, (b,p) => b.rain(p),
      extended ? b => binTail(b.fit) : undefined) };
    if (rows.every(b => b.total.length)) {
      dist.AT = distribution(rows, nodes, (b,p,j) => b.total[j],
        extended ? b => b.totalTail : undefined);
      if (q.systemNoiseTemp) dist.dnd = distribution(rows, nodes, (b,p,j) => b.degradation[j],
        extended ? b => b.noiseTail : undefined);
    }
    if (distributions.size >= 20) distributions.clear();
    distributions.set(key, dist);
  }
  const { geo } = dist;
  // Sweeps require one marginal quantile, no representative path or other targets.
  if (q.quantileOnly) return dist[q.quantileOnly]?.quantile(q.p) ?? { value:null };
  if (q.inverse) {
    const curve = dist[q.inverse.target];
    if (!curve) throw new Error('该损伤量超出模型范围');
    const inverse = curve.probability(q.inverse.db);
    if (curve.ceiling === 0) return { ...inverse, flat:true, visFrac:geo.visFrac };
    if (inverse.p != null && inverse.p < MIN_RAIN_P) {
      if (inverse.p >= MIN_RAIN_P - 1e-13) inverse.p = MIN_RAIN_P;
      else return { ...inverse, p:null, above:true, pctMin:MIN_RAIN_P, visFrac:geo.visFrac };
    }
    return { ...inverse, flat:curve.ceiling === 0, visFrac:geo.visFrac };
  }
  const at = dist.AT?.quantile(q.p) ?? { value:null, status:'range' };
  const ar = dist.AR.quantile(q.p);
  const dnd = dist.dnd?.quantile(q.p);
  // A representative path is for decomposition only. Never use its AR
  // or DND as the standalone percentile.
  let a = minElevDeg, b = geo.maxElevDeg;
  if (at.value != null) {
    for (let i = 0; i < 48; i++) {
      const el = (a + b) / 2;
      const trial = fixed({ ...q, el }, true);
      if (!Number.isFinite(trial)) throw new RangeError('等效仰角反解缺少衰减数据');
      if (trial > at.value) a = el;
      else b = el;
    }
  } else b = a;
  const result = fixed({ ...q, el:b });
  result.extrapolated ||= !!(ar.extrapolated || at.extrapolated || dnd?.extrapolated);
  const min = fixed({ ...q, el:minElevDeg }, true);
  result.s8 = { ...orbit, visFrac:geo.visFrac, binCount:geo.bins.length, maxElevDeg:geo.maxElevDeg,
    elevEq:at.value == null ? null : b, atten:at.value, attenAtMinElev:min,
    overestimateAtMinElev:[min, at.value].every(Number.isFinite) ? min - at.value : null,
    clamped:[result.AT, at.value].every(Number.isFinite) && Math.abs(result.AT - at.value) > 1e-8,
    conditionalAvailability:100-q.p, systemAvailability:geo.visFrac*(100-q.p), at, ar, dnd };
  result.AT = at.value;
  if (result.extrapolated || dist.estimated) result.totalStatus = 'estimated';
  if (at.value == null) {
    result.totalStatus = 'missing';
    result.reason ||= '总大气衰减分位数超出可确定范围';
    // There is no equivalent path when only the marginal AR can be recovered.
    for (const k of ['el','AG','AC','AS','AR','XPD','rawCloud','rawGas','sky','noRain','clearGas','clearSky','L']) result[k] = null;
    result.gas = { Ao:null, Aw:null };
    result.scint = { A:null, status:'unavailable' };
    result.rain = { hR:result.rain.hR, status:'missing' };
    result.xpdStatus = 'missing';
    result.predictedXPD = result.estimatedXPD = result.xpdEstimate = null;
  }
  return result;
}

// GEO and NGSO, including the ground legs of regenerative and multi-hop links.
function budgetPropagation(input) {
  if (isSpaceTerminal(input.hsKm)) {
    const { el, hsKm, f } = input;
    const p = input.p == null ? exceedance(input.availability) : normalizeP(input.p);
    if (!(p >= 0 && p <= 100)) throw new RangeError('年可用度超出范围');
    if (!(Number.isFinite(el) && el >= -90 && el <= 90)) throw new RangeError('链路仰角超出范围');
    if (!(f > 0 && Number.isFinite(f))) throw new RangeError('工作频率超出传播模型范围');
    const error = spacePathError(spaceRay(input));
    if (error) throw new RangeError(error);
    // No terrestrial maps, rain XPD, or elevation statistics for this leg.
    return spacePropagation(p, el, hsKm);
  }
  return propagation({ ...input, allowRainTail: true, engineering:true }, true);
}

function spacePropagation(p,el,hsKm) {
  const gas = { A:0, Ao:0, Aw:0, method:'space', status:'space' };
  const sky = skyNoise({A_G:0});
  return { space:true, p, el, hsKm, gas, rawGas:gas, rawCloud:0, rain:{ A001:0, status:'space' },
    scint:{ A:0, sigma:0, status:'space' }, AG:0, AC:0, AR:0, AS:0, AT:0,
    clearGas:0, clearSky:sky.clear, sky, noRain:0, XPD:null, xpdStatus:'clear',
    predictedXPD:null, estimatedXPD:null, cloudStatus:'space', totalStatus:'space', extrapolated:false, reason:'' };
}

function propagation(input, linkBudget = false) {
  const { f, el, lat, lon, pol, satLon } = input;
  const p = input.p == null ? exceedance(input.availability) : normalizeP(input.p);
  if (p !== 0 && !(p >= (input.allowRainTail ? MIN_RAIN_P : MIN_P618_P) && p <= 50))
    throw new RangeError(input.allowRainTail ? '年超越概率超出 0.00001%–50% 范围' : '超出 P.618 年超越概率范围');
  if (!(Number.isFinite(el) && el > 0 && el <= 90)) throw new RangeError('链路仰角超出范围');
  // 仅链路预算启用高频估算。超过 1000 GHz 时气体和雨衰系数也属于外推。
  const highFrequencyBudget = linkBudget && f > 100;
  const maxGHz = p ? (input.engineering ? 100 : 55) : 350;
  if (!(Number.isFinite(f) && f >= (input.engineering ? 0.1 : 1) && (highFrequencyBudget || f <= maxGHz)))
    throw new RangeError('工作频率超出传播模型范围');
  if (![lat,lon].every(Number.isFinite) || Math.abs(lat)>90) throw new RangeError('站址坐标无效');
  if (input.waterFraction != null && !(Number.isFinite(input.waterFraction) && input.waterFraction>=0 && input.waterFraction<=1))
    throw new RangeError('水域比例无效');
  if (input.pL != null && !(Number.isFinite(input.pL) && input.pL>=0 && input.pL<=100))
    throw new RangeError('折射率梯度概率无效');
  // 独立雨衰仅指定正仰角，不要求卫星斜距。空间站向外的射线不穿大气。
  // 实际预算另在 budgetPropagation 中对两端的有限线段校验遮挡。
  if (input.engineering && isSpaceTerminal(input.hsKm) && !input.orbit) return spacePropagation(p,el,input.hsKm);
  const R001 = rainRateAt(input.R001, lat, lon,100-p);
  if (R001 !== null && R001 < 0) throw new RangeError('降雨率无效');
  const hsKm = input.hsKm ?? altitudeAt(null, lat, lon) / 1000;
  // 没有站型的历史数据按地形判别。1 km 离地容差避免把城市楼顶和
  // P.1511 格网平滑误差当作机载终端。高于所有地形时无需再查地形。
  const terrain = input.engineering && hsKm > 0.5 && hsKm < 9 ? terrainKm(lat,lon) : null;
  const airborne = !!input.engineering && (hsKm>=9 || (Number.isFinite(terrain) && hsKm-terrain>1));
  const q = { ...input, p, R001, hsKm, airborne, highFrequencyBudget, tau: localTilt(pol, lat, lon, satLon, input.tau),
    Nwet: getNwet(lat, lon) };
  if (input.engineering && p && !Number.isFinite(q.Nwet)) {
    // P.453-14 (4)。缺中值格网时，从站址年均 T/e 或参考大气推算湿项。
    const gas = gasAt(q,el,50);
    q.Nwet = require('../metSnapshot.js').nWet(gas.e,gas.T-273.15);
    q.estimatedNwet = gas.profile;
  }
  if (!input.orbit) return fixed(q);
  if (p) return orbital(q, input.orbit);
  const clear = fixed(q);
  const { orbitAltKm, inclDeg, minElevDeg, binDeg } = input.orbit;
  const geo = circularElevDistribution({ latDeg: lat, altKm: orbitAltKm, inclDeg, minElevDeg, binDeg, stationKm:hsKm });
  if (!geo.bins?.length) throw new Error(geo.message || '卫星不可见');
  clear.s8 = { ...input.orbit, degenerate: 'clearsky', elevEq: el, visFrac: geo.visFrac,
    binCount: geo.bins.length, maxElevDeg: geo.maxElevDeg, conditionalAvailability: null,
    systemAvailability: null, atten: clear.AT,
    attenAtMinElev: fixed({ ...q, el: minElevDeg }, true) };
  return clear;
}

// Infinity denotes the absence of rain interference only, never a missing estimate.
function budgetXpd(path) {
  if (path.xpdStatus === 'clear') return Infinity;
  if (Number.isFinite(path.XPD)) return path.XPD;
  throw new RangeError('雨致 XPD 缺测或超出 P.618 适用范围');
}

// Temperatures referred to the receiver input. The 25 K spillover and
// 290 K feeder are equipment assumptions, independent of P.618 §3.
function receiver(path, options) {
  const { auto, antenna, feederDb, receiverK, gain } = options;
  if (![feederDb,receiverK,path.clearSky,path.sky?.total].every(Number.isFinite) ||
      (!auto && !Number.isFinite(antenna)))
    throw new RangeError('接收系统噪温无效');
  const loss = 10 ** (feederDb / 10);
  const automatic = path.clearSky + 25;
  const antennaK = auto ? automatic : antenna;
  const clearK = antennaK / loss + 290 * (1 - 1 / loss) + receiverK;
  const wetK = clearK + (path.sky.total - path.clearSky) / loss;
  if (![clearK,wetK].every(k => Number.isFinite(k) && k>0)) throw new RangeError('接收系统噪温无效');
  const clearDb = 10 * Math.log10(clearK);
  return { automatic, antennaK, clearK, wetK, clearDb, gt: gain - clearDb - feederDb,
    degradation: 10 * Math.log10(wetK / clearK) };
}

function pathResults(results, prefix, path, fsl, misc) {
  const { gas, rain, scint, sky, rawGas } = path;
  const values = {
    OxygenAttenuation: gas.Ao, WaterVapourAttenuation: gas.Aw,
    TotalPathLoss: [fsl,path.AT,misc].every(Number.isFinite) ? fsl + path.AT + misc : null,
    SkyTemperature: sky?.total, ClearSkyTemperature: path.clearSky,
    Exceedance: path.p, EffectiveProbability: path.effectiveP, StationAltitude: path.hsKm,
    PredictedRainXPD: path.predictedXPD, EstimatedRainXPD: path.estimatedXPD,
    RainRate: path.R001, Tilt: path.tau, Nwet: path.Nwet, CloudWater: path.L,
    MeanPressure: gas.P, MeanTemperature: gas.T, MeanDensity: gas.rhoMean, MeanVapour: gas.VMean,
    Pressure: gas.Pp, Temperature: gas.Tp, Density: gas.rho, Vapour: gas.V, VapourPressure: gas.ep,
    RawPressure: rawGas?.Pp, RawTemperature: rawGas?.Tp, RawDensity: rawGas?.rho, RawVapour: rawGas?.V,
    RawCloud: path.rawCloud, RawGas: rawGas?.A, Sigma: scint.sigma, ApertureFactor: scint.g,
    Isotherm: rain.h0, RainK: rain.k, RainAlpha: rain.alpha, SpecificRain: rain.gamma,
    RainSlant: rain.Ls, RainProjection: rain.LG, HorizontalFactor: rain.r001,
    VerticalFactor: rain.v001, EffectiveLength: rain.LE, Rain001: rain.A001
  };
  for (const [name, value] of Object.entries(values)) {
    results[prefix + name + 'Result'] = Number.isFinite(value) ? value : null;
  }
  results[prefix + 'ScintillationStatus'] = scint.status;
  results[prefix + 'RainExtrapolated'] = path.extrapolated;
  // 传递传播模型实际采用的高空修正，报告无需按舍入后的站高重新判别。
  if (path.airborne) results[prefix + 'Airborne'] = true;
  results[prefix + 'RainXpdStatus'] = path.xpdStatus;
  results[prefix + 'GasMethod'] = gas.method;
  if (path.highFrequencyEstimate) results[prefix + 'HighFrequencyEstimate'] = true;
  results[prefix + 'TotalAttenuationStatus'] = path.totalStatus;
  results[prefix + 'CloudStatus'] = path.cloudStatus;
  results[prefix + 'RainStatus'] = rain.status;
}
module.exports = { budgetXpd, receiver, freeSpaceLoss, stationValue, altitudeAt, rainRateAt, localTilt, propagation, budgetPropagation, totalAtmosphere, pathResults };
