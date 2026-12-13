// ITU-R P.837-8 Annex 1, Note 1. R₀.₀₁ is a one-minute point rainfall
// rate exceeded for 0.01% of an average year (mm/h).
const { getMap, bilinear } = require('../data/ituMaps.js');
const R001 = 'p837_r001_v2.bin'; // Historic filename, format verified via maps.json.

function setFullPrecisionData(buffer) {
  getMap(R001, buffer);
}

function isFullDataReady() {
  return !!getMap(R001);
}

function queryRainRate(lat, lon) {
  const grid = getMap(R001);
  const rainRate = bilinear(grid, lat, lon);
  if (!Number.isFinite(rainRate)) {
    return { success: false, rainRate: NaN, error: grid ? '无效的经纬度' : '降雨率数据未就绪' };
  }
  return { success: true, rainRate, source: 'ITU-R P.837-8', precision: '0.125°' };
}

function calculateRainRate(lat, lon) {
  return { ...queryRainRate(lat, lon), distance: 0, nearestPoint: { lat, lon }, isEquatorialZone: false };
}

const getNearestCityInfo = calculateRainRate;

function estimateRainRate(lat, lon, oldRainRate) {
  const result = calculateRainRate(lat, lon);
  if (!result.success) return result;
  return { ...result, calculatedRainRate: result.rainRate, changed: oldRainRate !== result.rainRate };
}
/**
 * Haversine距离计算函数 (保留，其他模块可能引用)
 */
function haversine(lat1, lon1, lat2, lon2) {
  var R = 6371e3;
  var φ1 = lat1 * Math.PI / 180;
  var φ2 = lat2 * Math.PI / 180;
  var Δφ = (lat2 - lat1) * Math.PI / 180;
  var Δλ = (lon2 - lon1) * Math.PI / 180;
  var a = Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
          Math.cos(φ1) * Math.cos(φ2) *
          Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

module.exports = {
  estimateRainRate,
  calculateRainRate,
  haversine,
  getNearestCityInfo,
  setFullPrecisionData,
  isFullDataReady,
  queryRainRate
};
