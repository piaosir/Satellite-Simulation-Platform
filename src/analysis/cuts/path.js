// All distances in km, geodetic coordinates in degrees. Only the parallel has
// a linear longitude parameter. A WGS84 line is cached for every other leg.
import geodesic from 'geographiclib-geodesic'

const earth = geodesic.Geodesic.WGS84
const rad = Math.PI / 180
const wrap = x => ((x + 180) % 360 + 360) % 360 - 180
const ll = p => ({ lon: p.lon2, lat: p.lat2 })
export const isCoordinate = p => Number.isFinite(p?.lon) && Math.abs(p.lon) <= 180 &&
  Number.isFinite(p?.lat) && Math.abs(p.lat) <= 90

export function cutPath({ mode, nodes, peak, azimuth, length }) {
  const legs = []
  let km = 0
  function append(size, point) {
    if (!(size > 1e-10 && Number.isFinite(size))) throw Error('distance')
    legs.push({ start: km, size, point })
    km += size
  }
  if (mode === 'peak') {
    if (!isCoordinate(peak)) throw Error('peak')
    if (!Number.isFinite(azimuth) || !Number.isFinite(length) || length <= 0 || length > 40000) throw Error('distance')
    const line = earth.Line(peak.lat, peak.lon, azimuth)
    const point = x => ll(line.Position(x * 1000))
    // Force a sample through the peak even for an even sample count.
    append(length / 2, x => point(x - length / 2))
    append(length / 2, point)
    nodes = [point(-length / 2), { ...peak }, point(length / 2)]
  } else {
    if (!Array.isArray(nodes) || nodes.length < 2 || !nodes.every(isCoordinate)) throw Error('coordinate')
    nodes = nodes.map(p => ({ lat: p.lat, lon: p.lon }))
    if (mode === 'parallel') {
      const [a, b] = nodes
      b.lat = a.lat
      // Follow the shorter arc except that -180 -> +180 means a whole turn.
      const dl = Math.abs(b.lon - a.lon) > 180 && Math.abs(b.lon - a.lon) < 360 ? wrap(b.lon - a.lon) : b.lon - a.lon
      const phi = a.lat * rad
      const f = 1 / 298.257223563
      const r = 6378.137 * Math.cos(phi) / Math.sqrt(1 - f * (2 - f) * Math.sin(phi) ** 2)
      const size = Math.abs(dl * rad * r)
      append(size, x => ({ lat: a.lat, lon: wrap(a.lon + dl * x / size) }))
    } else {
      if (mode === 'meridian') nodes[1].lon = nodes[0].lon
      if (mode !== 'meridian' && mode !== 'geodesic') throw Error('coordinate')
      for (let i = 1; i < nodes.length; ++i) {
        const a = nodes[i - 1], b = nodes[i]
        const line = earth.InverseLine(a.lat, a.lon, b.lat, b.lon)
        append(line.s13 / 1000, x => ll(line.Position(x * 1000)))
      }
    }
  }
  function point(x) {
    let left = 0, right = legs.length
    while (left + 1 < right) {
      const mid = (left + right) >> 1
      if (legs[mid].start > x) right = mid
      else left = mid
    }
    return legs[left].point(x - legs[left].start)
  }
  function distances({ count, spacing }) {
    // Each vertex occurs exactly once. In spacing mode, use the requested
    // step on each leg with a possible shorter remainder at the endpoint.
    const n = legs.length
    if (spacing != null ? !Number.isFinite(spacing) || spacing <= 0 : !Number.isInteger(count) || count <= n) throw Error('sampling')
    const intervals = legs.map(({ size }) => spacing != null ? Math.ceil(size / spacing) : 1 + (count - 1 - n) * size / km)
    if (spacing == null) {
      const fractions = intervals.map((v, i) => ({ i, f: v - Math.floor(v) })).sort((a, b) => b.f - a.f)
      const spare = count - 1 - intervals.reduce((sum, v) => sum + Math.floor(v), 0)
      for (let i = 0; i < spare; i++) intervals[fractions[i].i]++
    }
    const total = 1 + intervals.reduce((sum, v) => sum + Math.floor(v), 0)
    if (total > 500000) throw Error('size')
    const result = new Float64Array(total)
    let index = 0
    legs.forEach(({ size, start }, i) => {
      const m = Math.floor(intervals[i])
      for (let j = 0; j < m; j++) result[index++] = start + (spacing != null ? spacing * j : size * j / m)
    })
    result[index] = km
    return result
  }
  return { km, nodes, point, distances }
}
