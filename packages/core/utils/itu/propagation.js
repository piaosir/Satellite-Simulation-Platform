// Station height is MSL (km), D in m, eta a fraction, angles in degrees, f in GHz.
const { normalizeP, exceedance } = require('./probability.js');
const { calculateSinglePathRainAttenuation, scaleRainAttenP618_14 } = require('./p618rain.js');
const { rainXpd, calculatePolarizationAngle } = require('./p618xpd.js');
const { scintillation } = require('./p618scint.js');
const { skyNoise } = require('./p618sky.js');
const { calculateCloudAttenuation, getLiquidWater } = require('./p840.js');
const { gaseousAttenuationSite } = require('./gasSite.js');
const { queryRainRate } = require('../rainRate.js');
const { queryElevation } = require('../elevation.js');
const { getNwet } = require('../../data/nwet.js');
const { circularElevDistribution } = require('../ngsoElevStats.js');

const empty = x => x == null || (typeof x === 'string' && !x.trim());
function stationValue(value, lookup, key, lat, lon) {
  if (!empty(value) && Number.isFinite(+value)) return +value;
  const row = lookup(lat, lon);
  if (!row || !row.success || !Number.isFinite(row[key])) throw new Error(row?.error || '站址数据未就绪');
  return row[key];
}
const rainRateAt = (value, lat, lon) => stationValue(value, queryRainRate, 'rainRate', lat, lon);
const altitudeAt = (value, lat, lon) => stationValue(value, queryElevation, 'altitude', lat, lon);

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
  if (/^(?:C|R|L|RHCP|LHCP)$/i.test(pol)) return 45;
  if (!empty(tau) && Number.isFinite(+tau)) return +tau;
  const skew = Number.isFinite(satLon) ? calculatePolarizationAngle(lon, lat, satLon) : 0;
  return skew + (pol === 'V' ? 90 : 0);
}

function fixed(q, compact = false) {
  const { f, el, lat, lon, hsKm, R001, pol, tau, D, eta, Nwet, p } = q;
  const clear = p === 0;
  const effectiveP = clear ? 50 : Math.max(5, p);
  const gas = gaseousAttenuationSite({ f, el, lat, lon, hsKm, pPct: effectiveP });
  if (!Number.isFinite(gas.A)) throw new Error(gas.error || '气体吸收数据未就绪');
  const cloud = clear ? 0 : calculateCloudAttenuation(f, el, effectiveP, lat, lon);
  const rain = calculateSinglePathRainAttenuation(R001, f, pol, lat, lon, null, hsKm, el, tau);
  const AR = clear || p > 5 ? 0 : scaleRainAttenP618_14(rain.A001, p, lat, el);
  const scint = clear ? { A: 0, status: 'clear' }
    : scintillation({ f, el, p, D, eta, Nwet, lat, lon, hsKm, pL: q.pL, waterFraction: q.waterFraction });
  const AT = totalAtmosphere(p, gas.A, cloud, AR, scint.A);
  if (compact) return AT;
  const raw = !clear && p >= 0.01 && p < 5;
  const rawGas = raw ? gaseousAttenuationSite({ f, el, lat, lon, hsKm, pPct: p, raw: true })
    : p >= 5 ? gas : null;
  const rawCloud = raw ? calculateCloudAttenuation(f, el, p, lat, lon) : p >= 5 ? cloud : null;
  const { XPD, status: xpdStatus } = rainXpd(AR, f, tau, el, p,
    { R001, pol, lat, lon, altitude: hsKm, elevOverride: el, orbitPos: null, tauDeg: tau });
  const validCloud = Number.isFinite(cloud);
  const sky = validCloud ? skyNoise({ A_G: gas.A, A_C: cloud, A_R: AR, Ts: gas.T }) : null;
  const clearGas = clear ? gas : gaseousAttenuationSite({ f, el, lat, lon, hsKm, pPct: 50 });
  const clearSky = skyNoise({ A_G: clearGas.A, Ts: clearGas.T }).clear;
  const reason = !validCloud ? 'P.840 云雾衰减缺测或超出适用范围'
    : AT == null ? 'P.618 闪烁缺少输入或超出适用范围' : '';
  return { noRain: totalAtmosphere(p, gas.A, cloud, 0, scint.A), clearGas: clearGas.A, clearSky, p, effectiveP, el, hsKm, R001, tau, rain, gas, rawGas, scint, Nwet, sky, reason,
    rawCloud: Number.isFinite(rawCloud) ? rawCloud : null,
    L: clear ? 0 : getLiquidWater(lat, lon, effectiveP),
    AG: gas.A, AR, AC: validCloud ? cloud : null, AS: scint.A, AT,
    XPD, xpdStatus };
}

// P.618-14 §8 a–f. Integrate the distribution of AT itself. Each row stores
// samples of P(AT > a | elevation); the 5% change of branch is a discontinuity.
const distributions = new Map();
function orbital(q, orbit) {
  const { orbitAltKm, inclDeg, minElevDeg, binDeg } = orbit;
  const key = [q.lat, q.lon, q.hsKm, q.R001, q.f, q.tau, q.D, q.eta, q.Nwet, q.pL, q.waterFraction,
    orbitAltKm, inclDeg, minElevDeg, binDeg].join('/');
  let dist = distributions.get(key);
  if (!dist) {
    const geo = circularElevDistribution({ latDeg: q.lat, altKm: orbitAltKm, inclDeg, minElevDeg, binDeg });
    if (!geo.bins?.length) throw new Error(geo.message || '卫星不可见');
    const nodes = [];
    for (let j = 0; j <= 128; j++) nodes.push(j === 128 ? 5 : 0.001 * 5000 ** (j / 128));
    nodes.push(5 + 1e-12);
    for (let j = 1; j <= 64; j++) nodes.push(5 * 10 ** (j / 64));
    const rows = geo.bins.map(({ w, elDeg }) => {
      const a = nodes.map(p => fixed({ ...q, el: elDeg, p }, true));
      if (a.some(v => v === null)) throw new Error('工作仰角区间超出总大气衰减模型范围');
      return { w, a };
    });
    dist = { rows, nodes, geo };
    if (distributions.size >= 64) distributions.clear();
    distributions.set(key, dist);
  }
  const { rows, nodes, geo } = dist;
  function above(a, x) {
    if (x >= a[0]) return 0;
    if (x < a[a.length - 1]) return 50;
    let lo = 0, hi = nodes.length - 1;
    while (hi - lo > 1) {
      const j = (lo + hi) >> 1;
      if (a[j] > x) lo = j;
      else hi = j;
    }
    return nodes[lo] * (nodes[hi] / nodes[lo]) ** ((a[lo] - x) / (a[lo] - a[hi]));
  }
  const weight = rows.reduce((s, r) => s + r.w, 0);
  let low = 0, high = Math.max(...rows.map(r => r.a[0]));
  for (let i = 0; i < 50; i++) {
    const x = (low + high) / 2;
    const p = rows.reduce((s, r) => s + r.w * above(r.a, x), 0) / weight;
    if (p >= q.p) low = x;
    else high = x;
  }
  // Report a representative path at the integrated *total* level; components
  // at this angle are not marginal quantiles of the individual impairments.
  let a = minElevDeg, b = geo.maxElevDeg;
  for (let i = 0; i < 48; i++) {
    const el = (a + b) / 2;
    if (fixed({ ...q, el }, true) > high) a = el;
    else b = el;
  }
  const result = fixed({ ...q, el: b });
  const min = fixed({ ...q, el: minElevDeg }, true);
  result.s8 = { ...orbit, visFrac: geo.visFrac, binCount: rows.length, maxElevDeg: geo.maxElevDeg,
    elevEq: b, atten: high, attenAtMinElev: min, overestimateAtMinElev: min - high,
    clamped: Math.abs(result.AT - high) > 1e-8, conditionalAvailability: 100 - q.p,
    systemAvailability: geo.visFrac * (100 - q.p) };
  result.AT = high;
  return result;
}

function propagation(input) {
  const { f, el, lat, lon, pol, satLon } = input;
  const p = input.p == null ? exceedance(input.availability) : normalizeP(input.p);
  if (p !== 0 && !(p >= 0.001 && p <= 50)) throw new RangeError('超出 P.618 年超越概率范围');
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
  const geo = circularElevDistribution({ latDeg: lat, altKm: orbitAltKm, inclDeg, minElevDeg, binDeg });
  if (!geo.bins?.length) throw new Error(geo.message || '卫星不可见');
  clear.s8 = { ...input.orbit, degenerate: 'clearsky', elevEq: el, visFrac: geo.visFrac,
    binCount: geo.bins.length, maxElevDeg: geo.maxElevDeg, conditionalAvailability: 100,
    systemAvailability: geo.visFrac * 100, atten: clear.AT,
    attenAtMinElev: fixed({ ...q, el: minElevDeg }, true) };
  return clear;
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
    Exceedance: path.p, EffectiveProbability: path.effectiveP, StationAltitude: path.hsKm * 1000,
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
  results[prefix + 'RainXpdStatus'] = path.xpdStatus;
}
module.exports = { receiver, freeSpaceLoss, stationValue, altitudeAt, rainRateAt, localTilt, propagation, totalAtmosphere, pathResults };
