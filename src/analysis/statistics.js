// Area and station distributions share the same empirical (inclusive) tail definitions.
const finite = Number.isFinite
export function baseWeight(g, denominator) {
  return denominator==='valid'?g.d.weight:denominator==='visible'?g.visible:g.total
}

export function serviceColor(i) {
  return 'hsl('+Math.round((212+i*137.508)%360)+' 76% 48%)'
}

export function serviceAreas({mesh,values,service}, threshold) {
  const {owners,runnerUp,beams}=service
  const areas=beams.map(({name})=>({name,assigned:0,covered:0}))
  let overlap=runnerUp&&threshold.mode==='ge'?0:null
  for(let i=0;i<owners.length;i++){
    const row=areas[owners[i]]
    if(!row)continue
    const w=mesh.weights[i]
    row.assigned+=w
    if(matches(values[i],threshold)){
      row.covered+=w
      if(overlap!==null && runnerUp[i]>=threshold.lo)overlap+=w
    }
  }
  return {areas,overlap}
}
export function matches(v, { mode, lo, hi }) {
  if (!finite(v) || !finite(lo)) return false
  if (mode === 'ge') return v >= lo
  if (mode === 'le') return v <= lo
  if (!finite(hi) || hi < lo) return false
  return mode === 'in' ? v >= lo && v <= hi : v < lo || v > hi
}

function bound(xs, x, right = false) {
  let l = 0, r = xs.length
  while (l < r) {
    const m = (l + r) >>> 1
    if (xs[m] < x || (right && xs[m] === x)) l = m + 1
    else r = m
  }
  return l
}
export function tails({ x, sum, weight }, v) {
  const left = bound(x, v), right = bound(x, v, true)
  return { below: sum[right - 1] || 0, above: weight - (sum[left - 1] || 0) }
}
export function matchedWeight(d, t) {
  const a = tails(d, t.lo)
  if (t.mode === 'ge') return a.above
  if (t.mode === 'le') return a.below
  const inside = tails(d, t.hi).below + a.above - d.weight
  return Math.max(0, t.mode === 'in' ? inside : d.weight - inside)
}
// Weighted inverse empirical CDF. For an exact mass boundary the conventional
// median is the midpoint. Guarantees always use a sample value (never interpolate).
export function quantile(d, pct, median = false) {
  const { x, sum, weight } = d
  if (!x.length || !(pct >= 0 && pct <= 100)) return null
  const target = pct / 100 * weight
  const i = Math.min(x.length - 1, bound(sum, target))
  if (median && i + 1 < x.length && Math.abs(sum[i] - target) < weight * 1e-13) return (x[i] + x[i + 1]) / 2
  return x[i]
}
export function guarantee(d, pct, smaller = false, denominator = d.weight) {
  if (!d.x.length || !denominator || !(pct > 0 && pct <= 100)) return null
  const required = pct / 100 * denominator
  const eps = 8 * Number.EPSILON * d.weight
  if (required > d.weight + eps) return null
  const i = smaller ? bound(d.sum, required - eps) : bound(d.sum, d.weight - required + eps, true)
  return d.x[Math.min(d.x.length - 1, i)]
}
export function histogram(d, bins = 30) {
  if (!d.count) return []
  if (d.min === d.max) return [[d.min, d.max, d.weight]]
  const w = (d.max - d.min) / bins
  const a = Array.from({ length: bins }, (_, i) => [d.min + w * i, i === bins - 1 ? d.max : d.min + w * (i + 1), 0])
  for (let i = 0; i < d.x.length; i++) {
    a[Math.min(bins - 1, Math.floor((d.x[i] - d.min) / w))][2] += d.sum[i] - (d.sum[i - 1] || 0)
  }
  return a
}
export function distribution(values, weights = null, power = false) {
  const indices = new Uint32Array(values.length)
  let n = 0
  for (let i = 0; i < values.length; i++) {
    if (finite(values[i]) && (!weights || (finite(weights[i]) && weights[i] > 0))) indices[n++] = i
  }
  const order = indices.subarray(0, n).sort((a,b) => values[a] - values[b])
  const x = new Float64Array(n), sum = new Float64Array(n)
  const minIndex = order[0], maxIndex = order[n - 1]
  const min = values[minIndex] ?? null, max = values[maxIndex] ?? null
  let weight = 0, mean = 0, ss = 0, linear = 0, correction = 0, j = -1
  for (const i of order) {
    const v = values[i], w = weights ? weights[i] : 1
    const adjusted = w - correction, total = weight + adjusted
    correction = (total - weight) - adjusted
    weight = total
    const delta = v - mean
    mean += delta * w / weight
    ss += w * delta * (v - mean)
    if (power) linear += w * 10 ** ((v - max) / 10)
    if (v !== x[j]) x[++j] = v
    sum[j] = weight
  }
  const d = { count:n, invalid:values.length - n, weight, minIndex, maxIndex, min, max,
    mean:n ? mean : null, sd:n ? Math.sqrt(Math.max(0, ss / weight)) : null,
    range:n ? max - min : null, linear:power && n ? max + 10 * Math.log10(linear / weight) : null,
    x:x.subarray(0,j+1), sum:sum.subarray(0,j+1) }
  d.median = quantile(d,50,true)
  return d
}

export function stationGroups(rows, metric, best, selected = null) {
  const groups = new Map(), service = new Map(), stations = new Set()
  const filter = selected && new Set(selected)
  const score = r => r.serviceRss !== undefined && (metric==='ar'||metric==='xpol'||r.ratio) ? r.serviceRss : r.dir
  let records = 0
  for (const row of rows) {
    if (filter && !filter.has(row.beamNo)) continue
    const id = row.stationNo
    records++
    stations.add(id)
    if (!groups.has(row.beamNo)) groups.set(row.beamNo, new Map())
    groups.get(row.beamNo).set(id, row)
    const prev = service.get(id)
    if (!prev || (finite(score(row)) && (!finite(score(prev)) || score(row) > score(prev)))) service.set(id, row)
  }
  if (best && records) groups.set('best', service)
  return { stations:stations.size, records, groups:Array.from(groups, ([id, map]) => {
    const list = [...map.values()]
    const d = distribution(list.map(r => id === 'best' && !finite(score(r)) ? null : r[metric]))
    return { id, d, total:list.length, low:list[d.minIndex], high:list[d.maxIndex] }
  }) }
}
