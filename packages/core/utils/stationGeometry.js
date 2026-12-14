const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const WGS84_A = 6378.137;                 // 赤道半径 km
const WGS84_E2 = 6.694379990141316e-3;    // 第一偏心率平方 e² = f(2−f)
const GEO_ALT_KM = 35786;             // 静止轨道高度（42164.137 − Re），仅用于把轨位折成星下点
// Same upper boundary as the layered gas model. All lengths here are km.
const ATM_TOP_KM = 100;
const WGS84_B = WGS84_A * Math.sqrt(1 - WGS84_E2);
const isSpaceTerminal = h => Number.isFinite(h) && h >= ATM_TOP_KM;

// Minimize the scaled radius on the finite segment, not the infinite ray.
// In particular, looking straight down at a lower satellite can be unobstructed.
function segmentRadiusSquared(a, b, height) {
  const xy = WGS84_A + height, z = WGS84_B + height;
  const x0 = a.x / xy, y0 = a.y / xy, z0 = a.z / z;
  const dx = (b.x - a.x) / xy, dy = (b.y - a.y) / xy, dz = (b.z - a.z) / z;
  const d2 = dx * dx + dy * dy + dz * dz;
  const t = d2 ? Math.max(0, Math.min(1, -(x0 * dx + y0 * dy + z0 * dz) / d2)) : 0;
  return (x0 + t * dx) ** 2 + (y0 + t * dy) ** 2 + (z0 + t * dz) ** 2;
}

function spaceSegment(a, b) {
  if (Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-8) return 'coincident';
  if (segmentRadiusSquared(a, b, ATM_TOP_KM) >= 1 - 1e-12) return 'space';
  return segmentRadiusSquared(a, b, 0) <= 1 ? 'blocked' : 'atmosphere';
}

function spacePathError(kind) {
  return ({ coincident: '链路两端位置重合', blocked: '链路被地球遮挡',
    atmosphere: '视线穿过大气层，超出空间链路模型范围' })[kind];
}

// Reconstruct the other endpoint from a measured topocentric direction.
// With no azimuth (manual input), use the same spherical section as the
// manual altitude/range conversion and clamp the closest point to [0,d].
function spaceRay({ lat, lon, hsKm, el, azimuth, rangeKm }) {
  if (!(rangeKm > 1e-8 && Number.isFinite(rangeKm))) return 'coincident';
  const u = Math.sin(el * D2R), h = Math.cos(el * D2R);
  if (!Number.isFinite(azimuth)) {
    const r = WGS84_A + hsKm;
    const t = Math.min(rangeKm, Math.max(0, -r * u));
    const closest = Math.hypot(r + t * u, t * h) - WGS84_A;
    return closest <= 0 ? 'blocked' : closest < ATM_TOP_KM - 1e-8 ? 'atmosphere' : 'space';
  }
  const a = geodeticToEcef(lat, lon, hsKm);
  const e = h * Math.sin(azimuth * D2R), n = h * Math.cos(azimuth * D2R);
  const v = u * Math.cos(lat * D2R) - n * Math.sin(lat * D2R);
  return spaceSegment(a, {
    x: a.x + rangeKm * (v * Math.cos(lon * D2R) - e * Math.sin(lon * D2R)),
    y: a.y + rangeKm * (v * Math.sin(lon * D2R) + e * Math.cos(lon * D2R)),
    z: a.z + rangeKm * (u * Math.sin(lat * D2R) + n * Math.cos(lat * D2R))
  });
}

// Intersection with an orbit sphere. For a lower orbit select the first
// forward intersection. Without a direction the two heights alone are insufficient.
function rangeAtElevation(orbitKm, el, stationKm) {
  const r = WGS84_A + stationKm, s = WGS84_A + orbitKm;
  if (!(orbitKm > 0 && el >= -90 && el <= 90)) return null;
  const along = r * Math.sin(el * D2R);
  const disc = along * along + (s - r) * (s + r);
  if (disc < -1e-6) return null;
  const root = Math.sqrt(Math.max(0, disc));
  const near = -along - root;
  const d = near > 1e-8 ? near : -along + root;
  return d > 1e-8 ? d : null;
}

/** 大地坐标 → 地固直角坐标（km）。高度是**椭球面以上**的大地高，与 SGP4 出参的 height 同口径 */
function geodeticToEcef(latDeg, lonDeg, altKm) {
  const lat = latDeg * D2R, lon = lonDeg * D2R;
  const s = Math.sin(lat), c = Math.cos(lat);
  const N = WGS84_A / Math.sqrt(1 - WGS84_E2 * s * s);
  return {
    x: (N + altKm) * c * Math.cos(lon),
    y: (N + altKm) * c * Math.sin(lon),
    z: (N * (1 - WGS84_E2) + altKm) * s
  };
}

/**
 * 站 → 星的仰角 / 方位角 / 斜距。两端都用大地坐标给（星端＝星下点 + 轨道高度）。
 * @param {object} obs { lat, lon, altKm }
 * @param {object} satPos { lat, lon, altKm }
 * @returns { elevation, azimuth, rangeKm }；仰角为负即星在地平线以下（调用方自行判可见）
 */
function lookAngles(obs, satPos) {
  const o = geodeticToEcef(Number(obs.lat), Number(obs.lon), Number(obs.altKm) || 0);
  const s = geodeticToEcef(Number(satPos.lat), Number(satPos.lon), Number(satPos.altKm));
  const rx = s.x - o.x, ry = s.y - o.y, rz = s.z - o.z;
  const lat = Number(obs.lat) * D2R, lon = Number(obs.lon) * D2R;
  const sLat = Math.sin(lat), cLat = Math.cos(lat), sLon = Math.sin(lon), cLon = Math.cos(lon);
  const topS = sLat * cLon * rx + sLat * sLon * ry - cLat * rz;   // 南
  const topE = -sLon * rx + cLon * ry;                            // 东
  const topZ = cLat * cLon * rx + cLat * sLon * ry + sLat * rz;   // 天顶
  const rangeKm = Math.sqrt(rx * rx + ry * ry + rz * rz);
  const elevation = rangeKm > 0 ? Math.asin(Math.max(-1, Math.min(1, topZ / rangeKm))) * R2D : 0;
  const azimuth = ((Math.atan2(-topE, topS) * R2D + 180) % 360 + 360) % 360;
  return { elevation, azimuth, rangeKm };
}


function geoLook(lat,lon,satLon,altKm=0) {
  return lookAngles({lat,lon,altKm}, {lat:0,lon:satLon,altKm:GEO_ALT_KM});
}
module.exports = {geoLook,lookAngles,geodeticToEcef,GEO_ALT_KM, ATM_TOP_KM, isSpaceTerminal,
  spaceSegment, spacePathError, spaceRay, rangeAtElevation, segmentRadiusSquared};
