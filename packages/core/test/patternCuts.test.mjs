import assert from 'node:assert/strict'
import { cutPath } from '../../../src/analysis/cuts/path.js'
import { lineFeatures, cutRipple, handovers, crossovers } from '../../../src/analysis/cuts/features.js'
import { evaluateCut, runSlices } from '../../../src/analysis/cuts/run.js'

function done(g) {
  for (;;) {
    const step = g.next()
    if (step.done) return step.value
  }
}
function near(a, b, tolerance = 1e-6) {
  assert.ok(Number.isFinite(a) && Math.abs(a - b) <= tolerance, 'expected ' + b + ' ± ' + tolerance + ', got ' + a)
}

const point = (lon, lat) => ({ lon, lat })
const leg = (a, b, mode = 'geodesic') => cutPath({ nodes: [a, b], mode })
// Published WGS84 test values, plus analytic ellipsoid limits.
const equator = leg(point(0, 0), point(90, 0))
near(equator.km, 6378.137 * Math.PI / 2, 1e-9)
near(equator.point(equator.km / 3).lon, 30)
const meridian = leg(point(100, 0), point(80, 90), 'meridian')
near(meridian.km, 10001.965729, 1e-6)
near(meridian.point(meridian.km / 2).lon, 100)
const inverse = leg(point(174.81, -41.32), point(-5.50, 40.96))
near(inverse.km, 19959.679267, 1e-6) // GeographicLib Wellington – Salamanca
const arc = leg(point(170, 60), point(-170, 60), 'parallel')
near(arc.km, 1116.0000314487, 1e-6) // 20° on the 60° N parallel
near(Math.abs(arc.point(arc.km / 2).lon), 180)
near(arc.point(arc.km / 2).lat, 60)
const geod = leg(point(170, 60), point(-170, 60))
assert.ok(geod.km < arc.km && geod.point(geod.km / 2).lat > 60.3)
const peak = cutPath({ mode: 'peak', peak: point(123, 45), azimuth: 90, length: 1000 })
near(peak.point(500).lon, 123)
near(peak.point(500).lat, 45)
assert.ok(peak.distances({ count: 20 }).includes(500))
const path = cutPath({ mode: 'geodesic', nodes: [point(0, 0), point(90, 0), point(90, 90)] })
near(path.km, 20020.719900, 1e-6)
assert.equal(path.distances({ count: 7 }).length, 7)
near(path.distances({ count: 7 })[3], equator.km)
near(path.distances({ spacing: 1500 })[7], equator.km)
assert.throws(() => path.distances({ count: 2 }))
assert.throws(() => path.distances({ spacing: 0.001 }))
assert.throws(() => leg(point(0, 1), point(0, 1)))
assert.throws(() => leg(point(0, -91), point(0, 1)))

function line(fn, count = 31) {
  const x = Array.from({ length: count }, (_, i) => 10 * i / (count - 1))
  return { x, y: x.map(t => fn(t) ?? NaN), read: t => ({ value: fn(t) }) }
}
const events = (list, kind, ref) => list.filter(e => e.kind === kind && (!ref || ref === e.ref))
const gaussian = x => 42 - 3 * ((x - 4.37) / 1.4) ** 2
for (const n of [9, 20, 64, 101, 1001]) {
  const beam = line(gaussian, n)
  const r = done(lineFeatures(beam, { threshold: 42 }))
  near(r[0].x, 4.37)
  near(r[0].y, 42)
  near(r[1].x, 10)
  near(r[1].y, gaussian(10))
  for (const d of [3, 6]) {
    const xs = events(r, 'cross', '-' + d)
    assert.equal(xs.length, 2)
    const w = 1.4 * Math.sqrt(d / 3)
    near(xs[0].x, 4.37 - w)
    near(xs[1].x, 4.37 + w)
    near(events(r, 'width', '-' + d)[0].width, 2 * w)
  }
  assert.equal(events(r, 'touch', 'T').length, 1)
  assert.equal(events(r, 'width', 'T').length, 0)
  near(done(cutRipple(beam, 5.7, 3.4)), 42 - gaussian(5.7))
}
const edgePeak = done(lineFeatures(line(x => 5 - (x - 0.08) ** 2, 11)))
near(edgePeak[0].x, 0.08)
const losses = done(lineFeatures(line(x => 42 - gaussian(x)), { direction: -1, reference: 0 }))
near(events(losses, 'width', '-3')[0].width, 2.8)
const offset = done(lineFeatures(line(x => -10 - x), { reference: 0 }))
assert.equal(events(offset, 'cross').length, 0)
const lobes = done(lineFeatures(line(x => Math.cos(2 * Math.PI * x), 257), { threshold: 0, drops: false }))
assert.equal(events(lobes, 'cross').length, 20)
assert.equal(events(lobes, 'width').length, 11)
near(events(lobes, 'width')[1].width, 0.5)
const gap = done(lineFeatures(line(x => x >= 4 && x <= 6 ? null : x), { threshold: 5, drops: false }))
assert.equal(events(gap, 'cross').length, 0)
near(events(gap, 'width')[0].width, 4)
const two = done(lineFeatures(line(x => x >= 4 && x <= 6 ? null : 1), { threshold: 0, drops: false }))
assert.equal(events(two, 'width').length, 2)
assert.deepEqual(done(lineFeatures(line(() => null))), [])
const a = line(x => 10 - (x - 2) ** 2, 50)
const b = line(x => 10 - (x - 8) ** 2, 50)
const cross = done(crossovers(a, b))
assert.equal(cross.length, 1)
near(cross[0].x, 5)
near(cross[0].y, 1)
assert.deepEqual(done(crossovers(a, a)), [])
assert.deepEqual(done(crossovers(a, line(x => Math.abs(x - 5) < 1 ? null : 10 - (x - 8) ** 2, 50))), [])
const winner = t => t < 4.61 ? 'A' : 'B'
const changes = done(handovers({ x: a.x, ids: a.x.map(winner), read: t => ({ value: t, beamId: winner(t) }) }))
near(changes[0].x, 4.61)
const triple = done(handovers({x:[0,10],ids:['A','B'],read:t=>({value:t,beamId:t<4?'A':t<6?'C':'B'})}))
assert.deepEqual(triple.map(e=>[e.from,e.to]),[['A','C'],['C','B']])
near(triple[0].x,4)
near(triple[1].x,6)
// Service quality can jump while the winning service score is continuous.
function switched(idAt, count = 6) {
  const read = t => ({ value: idAt(t) === 'B' ? 25 : 5, beamId: idAt(t) })
  const data = line(t => read(t).value, count)
  return { ...data, read, ids: data.x.map(idAt) }
}
const jump = switched(t => t < 4.4 ? 'A' : 'B')
for (const direction of [1, -1]) {
  const quality = done(lineFeatures(jump, { threshold: 10, drops: false, direction }))
  assert.equal(events(quality, 'cross').length, 0)
  const [span] = events(quality, 'width')
  near(span.x, direction > 0 ? 4.4 : 0)
  near(span.end, direction > 0 ? 10 : 4.4)
  near(span.width, direction > 0 ? 5.6 : 4.4)
}
// Middle service occupies part of a single cell and neither sample meets T.
const middle = switched(t => t < 4.4 ? 'A' : t < 5.4 ? 'B' : 'C')
const quality = done(lineFeatures(middle, { threshold: 10, drops: false }))
near(events(quality, 'width')[0].width, 1)
near(done(cutRipple(middle, 3.5, 6.5)), 20)

const ac = new AbortController()
const sampler = { id: 1, name: 'A', at: lon => ({ value: gaussian(lon / 9) }) }
const run = await runSlices(evaluateCut(equator, [sampler], { count: 101 }), ac.signal)
near(run.events[0].lon, 4.37 * 9)
near(run.events[0].lat, 0)
near(run.events[0].x, 4.37 / 10 * equator.km, 1e-4)
ac.abort()
await assert.rejects(runSlices(evaluateCut(path, [sampler], { count: 99 }), ac.signal), { name: 'AbortError' })
console.log('patternCuts: geodesics, extrema, contacts, gaps, ground widths and crossovers OK')
