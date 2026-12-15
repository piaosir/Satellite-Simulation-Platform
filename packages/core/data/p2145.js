/** ITU-R P.2145-0 Annex Tables 1, 2, 4 and 5, annual statistics only.
 * See scripts/build-itu-p2145.py for the lossless grid format.
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const directory = path.resolve(__dirname, '../../../resources/itu/p2145');
const strips = new Map();
const tiles = new Map();
let fields, probabilities, tileSize;

function init() {
  if (fields) return;
  const meta = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  if (meta.version !== 1 || meta.shape[0] !== 721 || meta.shape[1] !== 1441 ||
      meta.fields.length !== 102 || meta.probabilityPct.length !== 22 || meta.tile !== 48) {
    throw new Error('P.2145 数据格式错误');
  }
  tileSize = meta.tile;
  probabilities = meta.probabilityPct;
  fields = new Map(meta.fields.map(({ name, scale }, i) => [name, { i, scale }]));
}

// Keep two full latitude strips compressed and up to 32 decoded tiles (~30 MiB).
// readFileSync works from Electron ASAR without unpacking or copying to temp.
function lru(cache, key, max, read) {
  let result = cache.get(key);
  if (result) cache.delete(key);
  else {
    result = read();
    if (cache.size >= max) cache.delete(cache.keys().next().value);
  }
  cache.set(key, result);
  return result;
}

function readTile(y, x) {
  const strip = lru(strips, y, 2, () => fs.readFileSync(path.join(directory, y + '.bin')));
  const start = strip.readUInt32LE(4 * x), end = strip.readUInt32LE(4 * (x + 1));
  const width = tileSize + (x === 29 ? 1 : 0);
  const cells = width * (tileSize + (y === 14 ? 1 : 0));
  const count = fields.size * cells;
  const planes = zlib.inflateSync(strip.subarray(start, end), { maxOutputLength: 4 * count });
  if (planes.length !== 4 * count) throw new Error('P.2145 数据长度错误');
  const data = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const diff = planes[i] | (planes[i + count] << 8) | (planes[i + 2 * count] << 16) | (planes[i + 3 * count] << 24);
    data[i] = diff + (i % width ? data[i - 1] : 0);
  }
  return { width, cells, data };
}

function point(row, col) {
  const y = Math.min(14, Math.floor(row / tileSize));
  const x = Math.min(29, Math.floor(col / tileSize));
  const { width, cells, data } = lru(tiles, y * 30 + x, 32, () => readTile(y, x));
  const pos = (row - y * tileSize) * width + col - x * tileSize;
  return (name) => {
    const { i, scale } = fields.get(name);
    return data[i * cells + pos] / scale;
  };
}

// ITU-R P.2145-0 Annex §2.1(a-h), §2.2(a-f). Height is geometric km AMSL.
// Correct all four grid points separately, including those below sea level.
// No extrapolation of a probability outside the published CCDF.
function annualClimate(lat, lon, hsKm, p) {
  // 地表图给出距地面 2 m 的气温统计；不把线性温度改正外推到高于所有地表的位置。
  if (![lat, lon, hsKm, p].every(Number.isFinite) || Math.abs(lat) > 90 || p < 0.01 || p > 99 ||
      hsKm < -0.5 || hsKm >= 9) {
    throw new RangeError('P.2145 年统计参数超出范围');
  }
  init();
  let lng = lon % 360;
  if (lng > 180) lng -= 360;
  if (lng < -180) lng += 360;
  const y = (90 + lat) * 4, x = (180 + lng) * 4;
  const row = Math.min(719, Math.floor(y)), col = Math.min(1439, Math.floor(x));
  const dy = y - row, dx = x - col;
  const hi = probabilities.findIndex(q => q >= p);
  const lo = probabilities[hi] === p ? hi : hi - 1;
  const low = String(probabilities[lo]).replace('.', '');
  const high = String(probabilities[hi]).replace('.', '');
  const t = lo === hi ? 0 : Math.log(p / probabilities[lo]) / Math.log(probabilities[hi] / probabilities[lo]);
  const points = [];
  for (let i = 0; i < 4; i++) {
    const w = (i & 1 ? dx : 1 - dx) * (i & 2 ? dy : 1 - dy);
    if (!w) continue;
    const get = point(row + (i >> 1), col + (i & 1));
    const dh = hsKm - get('Z_ground');
    const moisture = Math.exp(-dh / get('VSCH'));
    points.push({
      w, get, dT: get('TSCH') * dh,
      P: Math.exp(-dh / get('PSCH')), T: 1, RHO: moisture, V: moisture, kV: 1, lambdaV: moisture
    });
  }
  function interpolate(key, tag) {
    let value = 0;
    const name = tag ? key + '_' + tag : key;
    for (const pt of points) {
      const offset = key === 'T' && tag !== 'std' ? pt.dT : 0;
      value += pt.w * (pt.get(name) * pt[key] + offset);
    }
    return value;
  }
  function quantile(key) {
    const a = interpolate(key, low);
    return lo === hi ? a : a + t * (interpolate(key, high) - a);
  }
  const P = interpolate('P', 'mean'), T = interpolate('T', 'mean'), rhoMean = interpolate('RHO', 'mean');
  const Pp = quantile('P'), Tp = quantile('T'), rho = quantile('RHO');
  const c = {
    P, T, rhoMean, VMean: interpolate('V', 'mean'), e: rhoMean * T / 216.7,
    Pp, Tp, rho, V: quantile('V'), ep: rho * Tp / 216.7,
    PStd: interpolate('P', 'std'), TStd: interpolate('T', 'std'),
    rhoStd: interpolate('RHO', 'std'), VStd: interpolate('V', 'std'),
    kV: interpolate('kV'), lambdaV: interpolate('lambdaV')
  };
  if (!Object.values(c).every(Number.isFinite) || !(T>150 && T<350 && Tp>150 && Tp<350 &&
      P>c.e && c.e>=0 && Pp>c.ep && c.ep>=0 && c.V>=0 && c.VMean>=0))
    throw new RangeError('P.2145 地表气象统计无效');
  return c;
}

module.exports = { annualClimate };
