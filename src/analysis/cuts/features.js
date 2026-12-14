// Refine against the numerical sampler, never a line drawn between screen pixels.
const finite = Number.isFinite
const tol = 1e-8
const sign = y => Math.abs(y) <= tol ? 0 : Math.sign(y)
const valueAt = (line, x) => {
  const y = line.read(x)?.value
  return finite(y) ? y : NaN
}

// Bisection on a bracket. A missing value or a discontinuous jump cannot be
// labelled a crossing. The two endpoint values may have very different scales.
function zero(f, a, b, u, v) {
  if (sign(u) === 0) return a
  if (sign(v) === 0) return b
  if (u * v >= 0 || !finite(u) || !finite(v)) return null
  for (let k = 0; k < 56; ++k) {
    const x = (a + b) / 2
    if (x === a || x === b) break
    const y = f(x)
    if (!finite(y)) return null
    if (Math.abs(y) < 1e-10) return x
    if (Math.sign(y) === Math.sign(u)) { a = x; u = y }
    else { b = x; v = y }
  }
  return Math.min(Math.abs(u), Math.abs(v)) <= 1e-6 ? (Math.abs(u) < Math.abs(v) ? a : b) : null
}

function extremum(line, a, b, dir, p) {
  const ratio = (Math.sqrt(5) - 1) / 2
  const probe = x => {
    const y = valueAt(line, x)
    if (dir * (y - p.y) > 0) p = { x, y }
    return dir * y
  }
  let c = b - ratio * (b - a), d = a + ratio * (b - a)
  let u = probe(c), v = probe(d)
  for (let k = 0; k < 50 && b - a > 1e-8 && finite(u) && finite(v); ++k) {
    if (u > v) {
      b = d; d = c; v = u; c = b - ratio * (b - a); u = probe(c)
    } else {
      a = c; c = d; u = v; d = a + ratio * (b - a); v = probe(d)
    }
  }
  return p
}

function boundary(line, valid, missing) {
  let x = valid, y = valueAt(line, valid)
  for (let k = 0; k < 42 && Math.abs(missing - x) > 1e-7; k++) {
    const t = (x + missing) / 2, v = valueAt(line, t)
    if (!finite(v)) missing = t
    else { x = t; y = v }
  }
  return { x, y }
}

// Insert the extrema before looking for roots. Two crossings in the same
// interval, or one tangential contact, would otherwise disappear.
function* refined(line) {
  const { x, y } = line
  const extra = []
  let hi = null, lo = null
  function update(p) {
    if (!finite(p.y)) return
    if (!hi || p.y > hi.y) hi = p
    if (!lo || p.y < lo.y) lo = p
  }
  for (let i = 0; i < x.length; ++i) {
    if (!(i % 256)) yield
    if (!finite(y[i])) continue
    const p = { x: x[i], y: y[i] }
    update(p)
    let a = x[i - 1], b = x[i + 1]
    for (const j of [i - 1, i + 1]) {
      if (!finite(x[j]) || finite(y[j])) continue
      const edge = boundary(line, p.x, x[j])
      extra.push(edge); update(edge)
      if (j < i) a = edge.x
      else b = edge.x
      yield
    }
    const left = finite(y[i - 1]), right = finite(y[i + 1])
    if (!left || !right) {
      // Also search one-sided brackets when the actual peak is less than
      // half a sample from an endpoint or from the visibility boundary.
      for (const dir of [1, -1]) {
        const pt = extremum(line, a ?? p.x, b ?? p.x, dir, p)
        if (pt !== p) { extra.push(pt); update(pt) }
        yield
      }
    } else {
      const l = p.y - y[i - 1], r = p.y - y[i + 1]
      if ((l > 0 && r >= 0) || (l < 0 && r <= 0)) {
        const pt = extremum(line, a, b, Math.sign(l), p)
        if (pt !== p) { extra.push(pt); update(pt) }
        yield
      }
    }
  }
  // The service score can be continuous while the selected metric jumps.
  // Keep both one-sided measurements to bound widths and capture extrema,
  // even when a third winner lies entirely between samples.
  const switches = line.ids ? yield* handovers(line, p => {
    extra.push(p)
    update(p)
  }) : []
  extra.sort((a, b) => a.x - b.x)
  return { hi, lo, extra, switches }
}

function* merged(line, extra) {
  let k = 0
  for (let i = 0; i < line.x.length; i++) {
    while (k < extra.length && extra[k].x < line.x[i]) yield extra[k++]
    yield { x: line.x[i], y: line.y[i] }
  }
  while (k < extra.length) yield extra[k++]
}

function* intervals(line, extra, level, direction, kind, emit) {
  let start = null, prev = null, first = null, i = 0
  const close = x => {
    if (start != null && x - start > tol) emit({ kind: 'width', ref: kind, level, x: start, end: x, width: x - start })
    start = null
  }
  const hit = (x, k = 'cross') => emit({ kind: k, ref: kind, level, x, y: level })
  // Retain one contact for an isolated exact sample. A threshold plateau
  // contributes its two endpoints, never a spurious list of interior roots.
  function flush(next) {
    if (!first) return
    if (prev.x - first.x > tol) { hit(first.x, 'edge'); hit(prev.x, 'edge') }
    else hit(first.x, !next || !first.before ? 'edge' : next === first.before ? 'touch' : 'cross')
    first = null
  }
  for (const p of merged(line, extra)) {
    if (!(i++ % 256)) yield
    if (!finite(p.y)) {
      if (prev) { flush(); close(prev.x) }
      prev = null
      continue
    }
    p.s = sign(p.y - level) * direction
    if (!p.s) {
      if (!first) first = { ...p, before: prev?.s }
    } else flush(p.s)
    if (prev && p.s * prev.s < 0) {
      const root = zero(x => valueAt(line, x) - level, prev.x, p.x, prev.y - level, p.y - level)
      if (root != null) hit(root)
      if (p.s < 0) close(root ?? prev.x)
      else start = root ?? p.x
      yield
    } else if (p.s >= 0 && start == null) start = p.x
    else if (p.s < 0 && start != null) close(prev.x)
    prev = p
  }
  if (prev) { flush(); close(prev.x) }
}

export function* lineFeatures(line, { threshold, direction = 1, drops = true, reference } = {}) {
  const { hi, lo, extra, switches } = yield* refined(line)
  if (!hi) return switches
  const events = [{ kind: 'max', ...hi }, { kind: 'min', ...lo }]
  const emit = e => events.push(e)
  if (drops) for (const d of [3, 6]) {
    const base = reference ?? (direction === 1 ? hi.y : lo.y)
    yield* intervals(line, extra, base - direction * d, direction, '-' + d, emit)
  }
  if (finite(threshold)) yield* intervals(line, extra, threshold, direction, 'T', emit)
  return events.concat(switches)
}

// Exact cursor bounds are included. Re-evaluate local extrema near the bounds
// instead of relying on the nearest data rows for the peak-to-peak reading.
export function* cutRipple(line, from, to) {
  const a = Math.min(from, to), b = Math.max(from, to)
  const x = [a], y = [valueAt(line, a)]
  const ids = line.ids ? [line.read(a)?.beamId] : null
  for (let i = 0; i < line.x.length; ++i) {
    if (a < line.x[i] && line.x[i] < b) {
      x.push(line.x[i]); y.push(line.y[i])
      if (ids) ids.push(line.ids[i])
    }
    if (!(i % 512)) yield
  }
  x.push(b); y.push(valueAt(line, b))
  if (ids) ids.push(line.read(b)?.beamId)
  const { hi, lo } = yield* refined({ ...line, x, y, ids })
  return hi ? hi.y - lo.y : null
}

// Adjacent in the selected list. Service switching is computed independently
// using the sampler's winner, so XPD/AR are never used as service scores.
export function* crossovers(a, b) {
  const out = []
  const diff = x => valueAt(a, x) - valueAt(b, x)
  let prev = null, exact = null
  for (let i = 0; i < a.x.length; ++i) {
    if (!(i % 256)) yield
    const x = a.x[i], y = a.y[i] - b.y[i]
    if (!finite(y)) { prev = exact = null; continue }
    if (!sign(y)) { if (!exact) exact = { x, y: a.y[i] }; continue }
    if (prev && y * prev.y < 0) {
      const t = exact?.x ?? zero(diff, prev.x, x, prev.y, y)
      if (t != null) out.push({ x: t, y: valueAt(a, t), kind: 'crossover' })
      yield
    }
    prev = { x, y }
    exact = null
  }
  return out
}

export function* handovers(line, onSide) {
  const out = []
  for (let i = 1; i < line.x.length; ++i) {
    if (!(i % 256)) yield
    const from = line.ids[i - 1], to = line.ids[i]
    if (from == null || to == null || from === to) continue
    // A third serving beam can be discovered inside the bracket. Retain both
    // transitions in distance order. A visibility gap is not a handover.
    const stack = [[line.x[i - 1], line.x[i], from, to]]
    while (stack.length) {
      const [left, right, a, b] = stack.pop()
      const t = (left + right) / 2
      if (right - left < 1e-7 || t === left || t === right) {
        const y = valueAt(line, right)
        onSide?.({ x:left, y:valueAt(line, left) })
        onSide?.({ x:right, y })
        out.push({ kind:'switch', from:a, to:b, x:right, y })
        continue
      }
      const id = line.read(t)?.beamId
      if (id == null) continue
      if (id !== b) stack.push([t,right,id,b])
      if (id !== a) stack.push([left,t,a,id])
      yield
    }
  }
  return out
}
