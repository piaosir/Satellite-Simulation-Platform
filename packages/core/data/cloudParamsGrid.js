// ITU-R P.840-9 §3.3 (15)–(16), §4.2.2. Lognormal approximation for
// synthesis. Long-term attenuation uses Part 01 directly in itu/p840.js.
const { getMap, bilinear, longitude } = require('./ituMaps.js');
const LOGN = 'p840_logn_v1.bin';
const EXPECTED_SIZE = 3 * 721 * 1441 * 8;

function setData(buffer) {
  return !!getMap(LOGN, buffer);
}

function isReady() {
  return !!getMap(LOGN);
}

function getParams(lat, lon) {
  const grid = getMap(LOGN);
  const Pclw = bilinear(grid, lat, lon, 2);
  if (!Number.isFinite(Pclw)) return null;
  // §3.3 Note: use zero attenuation if a contributing node has PL ≤ 0.02%.
  // mL and sL may be NaN there. Keep missing values distinct from zeros.
  const y = (lat + 90) * 4, x = (longitude(lon) + 180) * 4;
  const base = 2 * grid.rows * grid.cols;
  let dry = false;
  for (let i = Math.floor(y); i <= Math.ceil(y); i++) {
    for (let j = Math.floor(x); j <= Math.ceil(x); j++) {
      if (grid.data[base + i * grid.cols + j] <= 0.02) dry = true;
    }
  }
  return { m: bilinear(grid, lat, lon), sigma: bilinear(grid, lat, lon, 1), Pclw, dry };
}

module.exports = { setData, isReady, getParams, EXPECTED_SIZE };
