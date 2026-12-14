// Station height is MSL (km), D in m, eta a fraction, angles in degrees, f in GHz.
const { normalizeP, exceedance, MIN_RAIN_P, MIN_P618_P } = require('./probability.js');
const { fitRainTail, rainFromTail, binTail } = require('./rainTail.js');
const { calculateSinglePathRainAttenuation, scaleRainAttenP618_14 } = require('./p618rain.js');
const { rainXpd, calculatePolarizationAngle } = require('./p618xpd.js');
const { scintillation, scintFactor } = require('./p618scint.js');
const { skyNoise } = require('./p618sky.js');
const { calculateCloudAttenuation, getLiquidWater } = require('./p840.js');
const { gaseousAttenuationSite } = require('./gasSite.js');
const { queryRainRate } = require('../rainRate.js');
const { queryElevation } = require('../elevation.js');
const { getNwet } = require('../../data/nwet.js');
const { circularElevDistribution } = require('../ngsoElevStats.js');
const { isSpaceTerminal, spaceRay, spacePathError } = require('../stationGeometry.js');

const empty = x => x == null || (typeof x === 'string' && !x.trim());
function stationValue(value, lookup, key, lat, lon) {
  if (!empty(value) && Number.isFinite(+value)) return +value;
  const row = lookup(lat, lon);
  if (!row || !row.success || !Number.isFinite(row[key])) throw new Error(row?.error || '站址数据未就绪');
  return row[key];
}
const rainRateAt = (value, lat, lon) => stationValue(value, queryRainRate, 'rainRate', lat, lon);
// Legacy callers and P.1511 use metres. Explicit station heights follow the scene unit.
function altitudeAt(value, lat, lon, unit = 'm') {
  if (!empty(value) && Number.isFinite(+value)) return +value;
  const metres = stationValue(null, queryElevation, 'altitude', lat, lon);
  return unit === 'km' ? metres / 1000 : metres;
}

// ITU-R P.525-5 §2.2, space waves. Use the wavelength form to avoid a rounded dB constant.
function freeSpaceLoss(f, km) {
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
  const { f, lat, lon, hsKm, zeroInvalidHighGas } = q;
  return gaseousAttenuationSite({ f, el, lat, lon, hsKm, pPct, raw, zeroInvalidHighGas });
}

function fixed(q, compact = false) {
  const { f, el, lat, lon, hsKm, R001, pol, tau, D, eta, Nwet, p } = q;
  const clear = p === 0;
  const effectiveP = clear ? 50 : Math.max(5, p);
  const gas = gasAt(q, el, effectiveP);
  if (!Number.isFinite(gas.A)) throw new Error(gas.error || '气体吸收数据未就绪');
  const cloud = clear ? 0 : calculateCloudAttenuation(f, el, effectiveP, lat, lon);
  const rain = calculateSinglePathRainAttenuation(R001, f, pol, lat, lon, null, hsKm, el, tau);
  const extended = !clear && p < MIN_P618_P;
  const scale = pct => scaleRainAttenP618_14(rain.A001, pct, lat, el);
  if (extended) {
    rain.tail = fitRainTail(scale);
    if (!rain.tail) throw new RangeError('雨衰尾部拟合无效');
  }
  const AR = clear || p > 5 ? 0 : extended ? rainFromTail(rain.tail, p) : scale(p);
  // Extend only the rain term. Hold scintillation at the §2.5 boundary.
  const composeP = extended ? MIN_P618_P : p;
  const scint = clear ? { A: 0, status: 'clear' }
    : scintillation({ f, el, p:composeP, D, eta, Nwet, lat, lon, hsKm, pL: q.pL, waterFraction: q.waterFraction });
  const AT = totalAtmosphere(composeP, gas.A, cloud, AR, scint.A);
  if (compact) return AT;
  const raw = !clear && p >= 0.01 && p < 5;
  const rawGas = raw ? gasAt(q, el, p, true)
    : p >= 5 ? gas : null;
  const rawCloud = raw ? calculateCloudAttenuation(f, el, p, lat, lon) : p >= 5 ? cloud : null;
  const { XPD, status: xpdStatus } = p > 5 && rain.A001 > 0
    ? { XPD:null, status:'range' } : rainXpd(AR, f, tau, el, p,
    { R001, pol, lat, lon, altitude: hsKm, elevOverride: el, orbitPos: null, tauDeg: tau });
  const validCloud = Number.isFinite(cloud);
  const sky = validCloud ? skyNoise({ A_G: gas.A, A_C: cloud, A_R: AR, Ts: gas.T }) : null;
  const clearGas = clear ? gas : gasAt(q, el, 50);
  const clearSky = skyNoise({ A_G: clearGas.A, Ts: clearGas.T }).clear;
  const reason = !validCloud ? 'P.840 云雾衰减缺测或超出适用范围'
    : AT == null ? 'P.618 闪烁缺少输入或超出适用范围' : '';
  return { extrapolated:extended, noRain: totalAtmosphere(composeP, gas.A, cloud, 0, scint.A), clearGas: clearGas.A, clearSky, p, effectiveP, el, hsKm, R001, tau, rain, gas, rawGas, scint, Nwet, sky, reason,
    rawCloud: Number.isFinite(rawCloud) ? rawCloud : null,
    L: clear ? 0 : getLiquidWater(lat, lon, effectiveP),
    AG: gas.A, AR, AC: validCloud ? cloud : null, AS: scint.A, AT,
    XPD, xpdStatus };
}

const { distribution, nodes, rainNodes } = require('./elevationDistribution.js');
const distributions = new Map();

function orbital(q, orbit) {
  const { orbitAltKm, inclDeg, minElevDeg, binDeg } = orbit;
  const key = [q.allowRainTail, q.zeroInvalidHighGas, q.lat, q.lon, q.hsKm, q.R001, q.f, q.tau, q.D, q.eta, q.Nwet,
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
      let highGasFallback = false;
      if (base.AT != null) {
        for (const p of nodes) {
          const ar = p <= 5 ? rain(p) : 0;
          const gas = p <= 5 ? base.gas : gasAt(q, el, p);
          highGasFallback ||= gas.method === 'high-altitude-zero';
          const ag = gas.A;
          const ac = p <= 5 ? base.AC : calculateCloudAttenuation(q.f, el, p, q.lat, q.lon);
          const at = totalAtmosphere(p, ag, ac, ar, scintFactor(p) * base.scint.sigma);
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
      const scint = scintFactor(MIN_P618_P) * base.scint.sigma;
      const loss = ar => base.AG + Math.hypot(base.AC + ar, scint);
      const rainForLoss = x => Math.sqrt(Math.max(0, (x-base.AG)**2 - scint**2)) - base.AC;
      const dnd = ar => {
        const sky = skyNoise({ A_G:base.AG, A_C:base.AC, A_R:ar, Ts:base.gas.T });
        const delta = (sky.total - base.clearSky) / 10 ** ((q.feederLoss ?? 0)/10);
        return loss(ar) - base.clearGas + 10 * Math.log10(1 + delta/q.systemNoiseTemp);
      };
      // Above the rain layer, the high-altitude budget has no rain tail.
      // With AR = 0 and AG/AC/AS held at their boundaries, AT is capped
      // at this bin's first sample, even for p below 0.001%.
      const totalTail = highGasFallback && fit?.anchor === 0
        ? { capped: true, max: total[0] } : binTail(fit, loss, rainForLoss);
      return { w, rain, total, degradation, fit, dnd, totalTail };
    });
    const extended = q.allowRainTail;
    dist = { geo, AR:distribution(rows, rainNodes, (b,p) => b.rain(p),
      extended ? b => binTail(b.fit) : undefined) };
    if (rows.every(b => b.total.length)) {
      dist.AT = distribution(rows, nodes, (b,p,j) => b.total[j],
        extended ? b => b.totalTail : undefined);
      if (q.systemNoiseTemp) dist.dnd = distribution(rows, nodes, (b,p,j) => b.degradation[j],
        extended ? b => binTail(b.fit, b.dnd) : undefined);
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
      if (fixed({ ...q, el }, true) > at.value) a = el;
      else b = el;
    }
  } else b = a;
  const result = fixed({ ...q, el:b });
  result.extrapolated ||= !!(ar.extrapolated || at.extrapolated || dnd?.extrapolated);
  const min = fixed({ ...q, el:minElevDeg }, true);
  result.s8 = { ...orbit, visFrac:geo.visFrac, binCount:geo.bins.length, maxElevDeg:geo.maxElevDeg,
    elevEq:at.value == null ? null : b, atten:at.value, attenAtMinElev:min,
    overestimateAtMinElev:at.value == null ? null : min - at.value,
    clamped:at.value != null && Math.abs(result.AT - at.value) > 1e-8,
    conditionalAvailability:100-q.p, systemAvailability:geo.visFrac*(100-q.p), at, ar, dnd };
  result.AT = at.value;
  if (at.value == null) {
    result.reason ||= '总大气衰减分位数超出可确定范围';
    // There is no equivalent path when only the marginal AR can be recovered.
    for (const k of ['el','AG','AC','AS','AR','XPD','rawCloud','rawGas','sky','noRain','clearGas','clearSky','L']) result[k] = null;
    result.gas = { Ao:null, Aw:null };
    result.scint = { A:null, status:'unavailable' };
    result.rain = { hR:result.rain.hR };
    result.xpdStatus = 'missing';
  }
  return result;
}

// GEO and NGSO, including the ground legs of regenerative and multi-hop links.
function budgetPropagation(input) {
  if (isSpaceTerminal(input.hsKm)) {
    const { el, hsKm, f } = input;
    const p = input.p == null ? exceedance(input.availability) : normalizeP(input.p);
    if (!(p >= 0 && p <= 100)) throw new RangeError('年可用度超出范围');
    if (!(el >= -90 && el <= 90)) throw new RangeError('链路仰角超出范围');
    if (!(f > 0 && Number.isFinite(f))) throw new RangeError('工作频率超出传播模型范围');
    const error = spacePathError(spaceRay(input));
    if (error) throw new RangeError(error);
    // No terrestrial maps, rain XPD, or elevation statistics for this leg.
    const gas = { A: 0, Ao: 0, Aw: 0, method: 'space' };
    const sky = skyNoise({ A_G: 0 });
    return { space: true, p, el, hsKm, gas, rawGas: gas, rawCloud: 0, rain: { A001: 0 },
      scint: { A: 0, sigma: 0, status: 'space' }, AG: 0, AC: 0, AR: 0, AS: 0, AT: 0,
      clearGas: 0, clearSky: sky.clear, sky, noRain: 0, XPD: null, xpdStatus: 'clear',
      extrapolated: false, reason: '' };
  }
  return propagation({ ...input, allowRainTail: true, zeroInvalidHighGas: true });
}

function propagation(input) {
  const { f, el, lat, lon, pol, satLon } = input;
  const p = input.p == null ? exceedance(input.availability) : normalizeP(input.p);
  if (p !== 0 && !(p >= (input.allowRainTail ? MIN_RAIN_P : MIN_P618_P) && p <= 50))
    throw new RangeError(input.allowRainTail ? '年超越概率超出 0.00001%–50% 范围' : '超出 P.618 年超越概率范围');
  if (!(el > 0 && el <= 90)) throw new RangeError('链路仰角超出范围');
  if (!(f >= 1 && f <= (p ? 55 : 350))) throw new RangeError('工作频率超出传播模型范围');
  const R001 = rainRateAt(input.R001, lat, lon);
  if (!(R001 >= 0)) throw new RangeError('降雨率无效');
  const hsKm = input.hsKm ?? altitudeAt(null, lat, lon) / 1000;
  const q = { ...input, p, R001, hsKm, tau: localTilt(pol, lat, lon, satLon, input.tau),
    Nwet: getNwet(lat, lon) };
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

// A missing XPD is not clear weather. The lower tabulated percentile
// is a conservative bound, not an interpolation of the canting angles.
function budgetXpd(path, f, pol, lat, lon, placeholder = false) {
  // 再生式单向预算的另一侧仅作占位。
  if (placeholder === true) {
    path.xpdStatus = 'equipment';
    return Infinity;
  }
  if (path.xpdStatus === 'clear') return Infinity;
  if (Number.isFinite(path.XPD)) return path.XPD;
  // Budget-only estimate: keep the last specified canting and ice terms,
  // but evaluate the rain term at the requested fade depth (including 6 GHz scaling).
  if (path.p < MIN_P618_P && f >= 4 && path.extrapolated && path.xpdStatus === 'range') {
    let ar = path.AR;
    if (f >= 4 && f < 6) {
      const { A001 } = calculateSinglePathRainAttenuation(path.R001,6,pol,lat,lon,null,path.hsKm,path.el,path.tau);
      ar = rainFromTail(fitRainTail(p => scaleRainAttenP618_14(A001,p,lat,path.el)), path.p);
    }
    const estimate = rainXpd(ar, Math.max(6,f), path.tau, path.el, MIN_P618_P);
    if (Number.isFinite(estimate.XPD)) {
      path.xpdStatus = 'extrapolated';
      path.XPD = estimate.XPD - (f < 6 ? 20 * Math.log10(f/6) : 0);
      return path.XPD;
    }
  }
  const p = [1,0.1,0.01,0.001].find(v => v <= path.p);
  if (p != null && path.xpdStatus === 'range') {
    const ar = scaleRainAttenP618_14(path.rain.A001,p,lat,path.el);
    const bound = rainXpd(ar,f,path.tau,path.el,p,
      {R001:path.R001,pol,lat,lon,altitude:path.hsKm,tauDeg:path.tau});
    if (Number.isFinite(bound.XPD)) {
      path.xpdStatus = 'lower-bound';
      path.xpdBoundP = p;
      return bound.XPD;
    }
  }
  throw new RangeError('雨致 XPD 缺测或超出 P.618 适用范围');
}

// Temperatures referred to the receiver input. The 25 K spillover and
// 290 K feeder are equipment assumptions, independent of P.618 §3.
function receiver(path, options) {
  const { auto, antenna, feederDb, receiverK, gain } = options;
  const loss = 10 ** (feederDb / 10);
  const automatic = path.clearSky + 25;
  const antennaK = auto ? automatic : antenna;
  const clearK = antennaK / loss + 290 * (1 - 1 / loss) + receiverK;
  const wetK = clearK + (path.sky.total - path.clearSky) / loss;
  const clearDb = 10 * Math.log10(clearK);
  return { automatic, antennaK, clearK, wetK, clearDb, gt: gain - clearDb - feederDb,
    degradation: 10 * Math.log10(wetK / clearK) };
}

function pathResults(results, prefix, path, fsl, misc) {
  const { gas, rain, scint, sky, rawGas } = path;
  const values = {
    OxygenAttenuation: gas.Ao, WaterVapourAttenuation: gas.Aw,
    TotalPathLoss: fsl + path.AT + misc, SkyTemperature: sky.total, ClearSkyTemperature: path.clearSky,
    Exceedance: path.p, EffectiveProbability: path.effectiveP, StationAltitude: path.hsKm,
    XpdBoundP: path.xpdBoundP, RainRate: path.R001, Tilt: path.tau, Nwet: path.Nwet, CloudWater: path.L,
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
  results[prefix + 'RainXpdStatus'] = path.xpdStatus;
}
module.exports = { budgetXpd, receiver, freeSpaceLoss, stationValue, altitudeAt, rainRateAt, localTilt, propagation, budgetPropagation, totalAtmosphere, pathResults };
