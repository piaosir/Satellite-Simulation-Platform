import { lineFeatures, crossovers, cutRipple } from './features.js'

// Reuse the host's GRD data without cloning an antenna into another process.
// Yield to input, rendering and task cancellation in short time slices.
export async function runSlices(iter, signal, onProgress) {
  let next = performance.now() + 8, progress = 0
  while (!signal.aborted) {
    const step = iter.next()
    if (step.done) return step.value
    if (Number.isFinite(step.value)) progress = step.value
    if (performance.now() >= next) {
      onProgress?.(progress)
      await new Promise(resolve => setTimeout(resolve, 0))
      next = performance.now() + 8
    }
  }
  throw new DOMException('Cancelled', 'AbortError')
}

export function* evaluateCut(path, samplers, config) {
  const x = path.distances(config)
  if (x.length * samplers.length > 5000000) throw Error('size')
  const lon = new Float64Array(x.length), lat = new Float64Array(x.length)
  for (let j = 0; j < x.length; ++j) {
    const p = path.point(x[j])
    lon[j] = p.lon; lat[j] = p.lat
    if (!(j % 256)) yield 5 * j / x.length
  }
  const lines = []
  let min = Infinity, max = -Infinity
  for (const s of samplers) {
    const y = new Float64Array(x.length)
    const ids = s.id === 'best' ? [] : null
    for (let i = 0; i < x.length; ++i) {
      const rec = s.at(lon[i], lat[i])
      y[i] = Number.isFinite(rec?.value) ? rec.value : NaN
      if (ids) ids.push(rec?.beamId)
      if (Number.isFinite(y[i])) { min = Math.min(min, y[i]); max = Math.max(max, y[i]) }
      if (!(i % (ids ? 8 : 128))) yield 5 + 65 * (lines.length + i / x.length) / samplers.length
    }
    const read = t => {
      const p = path.point(t)
      return s.at(p.lon, p.lat)
    }
    lines.push({ x, y, ids, read, id: s.id, name: s.name })
  }
  const data = { path, lines, x, lon, lat, min, max }
  if (!config.preview) data.events = yield* detect(data, config)
  return data
}

export function* detect({ lines, path }, config) {
  const events = []
  const push = (items, line, other) => {
    for (const item of items) {
      if (item.kind === 'switch') {
        line = lines.find(s => s.id === item.from)
        other = lines.find(s => s.id === item.to)
      }
      events.push({ ...item, ...path.point(item.x), name: line?.name, other: other?.name, best:line?.id === 'best' })
    }
  }
  for (let i = 0; i < lines.length; ++i) {
    yield 70 + 29 * i / lines.length
    const line = lines[i]
    push(yield* lineFeatures(line, config), line)
    if (!line.ids && i && !lines[i - 1].ids) push(yield* crossovers(lines[i - 1], line), lines[i - 1], line)
  }
  return events
}

export function* intervalRipples(lines, a, b) {
  const values = []
  for (const line of lines) values.push(yield* cutRipple(line, a, b))
  return values
}
