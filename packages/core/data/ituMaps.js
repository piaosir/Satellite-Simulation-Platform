// P.1144-13 Annex 1 §1. Binary grids retain the source row order and decimal scale.
// Electron injects resources/itu. Node tests and workers resolve it from this module.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');

let folder = join(__dirname, '../../../resources/itu');
let manifest;
let revision = 0;
const cache = new Map();
const mapRevision = () => revision;

function setMapDirectory(dir) {
  revision++;
  folder = dir;
  manifest = null;
  cache.clear();
}

function getMap(name, buffer) {
  if (buffer !== undefined) revision++;
  if (buffer === undefined && cache.has(name)) return cache.get(name);
  try {
    manifest ??= JSON.parse(readFileSync(join(folder, 'maps.json'), 'utf8')).files;
    const meta = manifest[name];
    const Type = { '<u2': Uint16Array, '<u4': Uint32Array, '<i2': Int16Array, '<f8': Float64Array }[meta.dtype];
    const [count, rows, cols] = meta.shape;
    const b = buffer === undefined ? readFileSync(join(folder, name)) : Buffer.from(buffer);
    if (b.byteLength !== Type.BYTES_PER_ELEMENT * count * rows * cols ||
        createHash('sha256').update(b).digest('hex') !== meta.sha256) {
      throw new Error(name + ' 数据校验失败');
    }
    const grid = { data: new Type(b.buffer, b.byteOffset, count * rows * cols), cols, rows, ...meta };
    cache.set(name, grid);
    return grid;
  } catch (e) {
    // No coarse map or zero-valued substitute. A new directory / injection retries.
    cache.set(name, null);
    if (buffer !== undefined) throw e;
    return null;
  }
}

function longitude(lon, start = -180) {
  if (lon >= start && lon < start + 360) return lon;
  return start + ((lon - start) % 360 + 360) % 360;
}

function bilinear(grid, lat, lon, layer = 0) {
  if (!grid || !Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon)) return NaN;
  const { data, rows, cols, scale } = grid;
  const y = (lat - grid.latitude[0]) / grid.step[0];
  const x = (longitude(lon, grid.longitude[0]) - grid.longitude[0]) / grid.step[1];
  const i = Math.min(rows - 2, Math.floor(y)), j = Math.min(cols - 2, Math.floor(x));
  const a = y - i, b = x - j;
  const n = (layer * rows + i) * cols + j;
  // Zero-weight neighbours may be missing (Part 14 mL and sL).
  const lo = blend(data[n], data[n + 1], b);
  const hi = blend(data[n + cols], data[n + cols + 1], b);
  return blend(lo, hi, a) / scale;
}

function blend(left, right, weight) {
  return weight === 0 ? left : weight === 1 ? right : left * (1 - weight) + right * weight;
}

module.exports = { setMapDirectory, getMap, longitude, bilinear, mapRevision };
