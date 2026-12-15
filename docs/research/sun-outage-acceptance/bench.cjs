// node --expose-gc docs/research/sun-outage-acceptance/bench.cjs
// 历史两份内核源码从 git 只读装入内存，通用 SGP4 与运行环境保持相同。
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { createRequire } = require('node:module')
const { performance } = require('node:perf_hooks')
const { cpus } = require('node:os')
const path = require('node:path')
const root = path.resolve(__dirname, '../../..')
const file = path.join(root, 'packages/core/utils/sunOutageCalculator.js')
const local = createRequire(file)
const current = require(file)
function oldModule(name, dep = local) {
  const body = execFileSync('git', ['show', '6b23807:packages/core/utils/' + name], { cwd: root, encoding: 'utf8' })
  const box = { exports: {} }
  new Function('module', 'require', body)(box, dep)
  return box.exports
}
const oldOrbit = oldModule('orbitSource.js')
const baseline = oldModule('sunOutageCalculator.js', id => id === './orbitSource.js' ? oldOrbit : local(id))
const orbit = { type: 'omm', noradId: '44067', epoch: '2026-09-16T07:28:42.354912', meanMotion: 1.00269682,
  ecc: 0.00142053, incl: 0.0493, raan: 315.955, argp: 106.5058, ma: 175.4334, bstar: 0, mdot: -0.34e-5, mddot: 0 }
function run(label, count, modify, rounds = 5) {
  const rows = Array.from({ length: count }, (_, i) => ({ lat: 18 + i*19%34 + i/100, lon: 85 + i*13%45,
    satLon: 110.5, year: 2026, customFreq: 12.5, diameter: 2.4, sysTemp: 150, f107: 120, ...modify(i) }))
  const batch = (engine, ctx) => rows.map(row => engine.calculateSunOutageSeasons(row, ctx))
  const ctx = () => ({ satTrack: new Map() })
  let expected
  for (const engine of [baseline, current]) {
    expected = batch(engine, ctx())
    for (const row of expected) for (const s of Object.values(row)) if (s) assert.equal(s.error, false, s.message)
  }
  const time = { old: [], cold: [], warm: [], heapMiB: [], rssMiB: [] }
  let stats, warm
  function previous() {
    const t = performance.now()
    batch(baseline, ctx())
    time.old.push(performance.now() - t)
  }
  function updated() {
    const context = ctx()
    current.clearSunCaches()
    global.gc?.()
    const start = process.memoryUsage()
    const t = performance.now()
    const a = batch(current, context)
    time.cold.push(performance.now() - t)
    const mem = process.memoryUsage()
    time.heapMiB.push((mem.heapUsed - start.heapUsed) / 1048576)
    time.rssMiB.push(mem.rss / 1048576)
    stats = current.sunStats()
    const u = performance.now()
    const b = batch(current, context)
    time.warm.push(performance.now() - u)
    warm = current.sunStats()
    for (const k in warm) warm[k] -= stats[k]
    assert.deepStrictEqual(a, expected)
    assert.deepStrictEqual(b, expected)
  }
  for (let n = 0; n < rounds; n++) {
    if (n % 2) { previous(); updated() }
    else { updated(); previous() }
  }
  const median = a => +a.sort((a, b) => a - b)[rounds >> 1].toFixed(3)
  const med = Object.fromEntries(Object.entries(time).map(([k, a]) => [k, median(a)]))
  const events = expected.flatMap(x => Object.values(x)).reduce((a, r) => a + (r?.eventCount || 0), 0)
  console.log(JSON.stringify({ label, count, rounds, events, ...med, speedup: +(med.old / med.cold).toFixed(2), stats, warmStats: warm }))
}
console.log(cpus()[0].model, process.version)
for (const n of [1, 8, 68, 100, 500]) run('Ku', n, () => ({}), n === 1 ? 11 : 5)
run('C geometric', 68, () => ({ customFreq: 3.8, diameter: 1.8, sysTemp: 65, criterion: 'geometric' }))
run('Ku different Tsys', 68, i => ({ sysTemp: 120 + i }))
run('OMM', 8, () => ({ orbit, seasons: ['autumnal'] }))
run('OMM 5 deg', 8, () => ({ orbit: { ...orbit, incl: 5 }, seasons: ['autumnal'] }))
