// ITU-R P.1511-3 §§1.1, 2.2. TOPO.dat is already above mean sea level.
// EGM2008 is a separate geoid undulation, never added to the station altitude
// used for rain-path or meteorological height corrections.
const { getMap, longitude } = require('../data/ituMaps.js');
const TOPO = 'topo_v1.bin';

function setFullPrecisionElevation(buffer) {
  getMap(TOPO, buffer);
}

function isElevationReady() {
  return !!getMap(TOPO);
}

// ITU-R P.1144-13 Annex 1 §2, K(δ) with a = −0.5.
function kernel(d) {
  const a = Math.abs(d);
  return a <= 1 ? 1 + a * a * (1.5 * a - 2.5)
    : a < 2 ? -0.5 * (a - 1) * (a - 2) ** 2 : 0;
}

function bicubic(grid, lat, lon) {
  if (!grid || !Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon)) return NaN;
  // The ITU supplement supplies padded rows and columns, including the
  // longitude shift across a pole. TOPO is cell-centred, EGM2008 is not.
  const pad = (grid.rows - 2161) / 2;
  const y = (90 - lat) * 12 + pad, x = (longitude(lon) + 180) * 12 + pad;
  const i = Math.floor(y) - 1, j = Math.floor(x) - 1;
  let value = 0;
  for (let r = i; r < i + 4; r++) {
    let row = 0;
    for (let c = j; c < j + 4; c++) row += grid.data[r * grid.cols + c] * kernel(x - c);
    value += row * kernel(y - r);
  }
  return value / grid.scale;
}

function queryElevation(lat, lon) {
  if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon)) {
    return { success: false, error: '无效的经纬度' };
  }
  const grid = getMap(TOPO);
  if (!grid) return { success: false, error: '海拔数据未就绪' };
  return { success: true, altitude: bicubic(grid, lat, lon), source: 'ITU-R P.1511-3', precision: '5′' };
}

function geoidUndulation(lat, lon) {
  return bicubic(getMap('egm2008.bin'), lat, lon);
}

module.exports = { setFullPrecisionElevation, isElevationReady, queryElevation, geoidUndulation };
