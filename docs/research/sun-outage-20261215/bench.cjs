// 仅在独立进程内装载内核副本，保留原引擎的日期、采样网格和求根容差以隔离性能变量。
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { performance } = require('node:perf_hooks')
const os = require('node:os')
const file = require.resolve('../../../packages/core/utils/sunOutageCalculator.js')
const original = require(file)
const { findWindows } = require('../../../packages/core/utils/eventWindows.js')
const source = readFileSync(file, 'utf8')
const rad = Math.PI / 180, turn = 2 * Math.PI
const az = v => Math.atan2(v[1], v[0])

// 求包住整天站星视线的球冠。把第一个方向作为球冠轴，按细表各顶点求最大角距。
// 小于半球的锥是凸集，表内线性插值不会跑出锥。这里只保证包含现有插值器的结果。
function cap(stn, fixed, fine) {
  if (fixed) return [fixed, 0]
  const a = fine[0] - stn[0], b = fine[1] - stn[1], c = fine[2] - stn[2]
  const norm = Math.hypot(a, b, c)
  const axis = [a/norm, b/norm, c/norm]
  let min = 1
  for (let i = 0; i < fine.length; i += 3) {
    const x = fine[i] - stn[0], y = fine[i+1] - stn[1], z = fine[i+2] - stn[2]
    min = Math.min(min, (x*axis[0]+y*axis[1]+z*axis[2])/Math.sqrt(x*x+y*y+z*z))
  }
  return [axis, Math.acos(min)]
}

function limited(day, threshold, stn, fixed, fine, fn, from, to, opts) {
  const full = () => findWindows(fn, from, to, opts)
  const [axis, radius] = cap(stn, fixed, fine)
  const theta = threshold * rad + radius
  if (!(theta > 0 && theta < Math.PI/2)) return full()
  // 1-cos(夹角) >= cos(δ1)cos(δ2)(1-cos(经差))。由此反解经差上限。
  const denom = Math.hypot(axis[0], axis[1]) * Math.cos(Math.max(Math.abs(day.decLo), Math.abs(day.decHi))*rad)
  const maxLon = Math.acos(1 - (1 - Math.cos(theta))/denom)
  const first = az(day.dir(0)), last = az(day.dir(86400))
  // 日内 RA 线性，GMST 的高阶变化远小于一个网格。接近日界或病态几何就回退。
  const swept = turn + Math.atan2(Math.sin(first-last), Math.cos(first-last))
  const mid = ((first-az(axis)+turn) % turn) * 86400/swept
  const step = opts.coarseStep
  const half = maxLon * 86400/swept + 2*step
  const guard = 86400 * Math.abs(1-turn/swept) + step
  if (!(mid - half > guard && mid + half < to - guard)) return full()
  return findWindows(fn, Math.floor((mid-half)/step)*step, Math.ceil((mid+half)/step)*step, opts)
}

function prototype(restrict) {
  const call = 'findWindows(fDay, 0, 86399,'
  assert.equal(source.split(call).length, 2, '内核已变更，需重新检查实验插入点')
  const body = restrict ? source.replace(call, 'limited(day, model.thetaTh, stn, satU, fine, fDay, 0, 86399,') : source
  const box = { exports: {} }
  const caches = []
  function memo(fn) {
    const cache = new Map()
    caches.push(cache)
    return (...args) => {
      const key = args.length === 1 ? args[0] : JSON.stringify(args)
      if (!cache.has(key)) cache.set(key, fn(...args))
      return cache.get(key)
    }
  }
  new Function('module', 'require', 'memo', 'limited', body + `
    solarPosition = memo(solarPosition)
    daySun = memo(daySun)
    outageModel = memo(outageModel)
  `)(box, createRequire(file), memo, limited)
  box.exports.reset = () => caches.forEach(c => c.clear())
  return box.exports
}

const engines = [original, prototype(false), prototype(true)]
const omm = { type: 'omm', noradId: '44067', epoch: '2026-09-16T07:28:42.354912',
  meanMotion: 1.00269682, ecc: 0.00142053, incl: 0.0493, raan: 315.955, argp: 106.5058,
  ma: 175.4334, bstar: 0, mdot: -0.34e-5, mddot: 0 }
function batch(engine, rows) {
  engine.reset?.()
  const ctx = { satTrack: new Map() }
  return rows.map(p => engine.calculateSunOutageSeasons(p, ctx))
}

function run(label, n, overrides, rounds = 5) {
  const rows = Array.from({ length: n }, (_, i) => ({
    lat: 18 + (i*19 % 34) + i/100, lon: 85 + i*13 % 45, satLon: 110.5,
    year: 2026, customFreq: 12.5, diameter: 2.4, sysTemp: 150, f107: 120,
    ...overrides(i)
  }))
  const expected = batch(original, rows)
  const records = expected.flatMap(r => Object.values(r).filter(Boolean))
  assert.ok(records.every(r => !r.error))
  // 先预热并比完整结果（含所有逐日字段）。每次计时重建批次缓存，不计断言时间。
  for (const e of engines) assert.deepStrictEqual(batch(e, rows), expected)
  const times = engines.map(() => [])
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < engines.length; i++) {
      const k = (r+i)%engines.length
      const start = performance.now()
      const result = batch(engines[k], rows)
      times[k].push(performance.now()-start)
      assert.deepStrictEqual(result, expected)
    }
  }
  const med = times.map(v => v.sort((a,b)=>a-b)[Math.floor(rounds/2)])
  console.log(label, n, 'sites', records.length, 'seasons', records.reduce((s,r)=>s+r.totalDays,0), 'rows',
    med.map(v=>v.toFixed(2)).join(' / '), 'ms', (med[0]/med[2]).toFixed(2)+'x')
}

console.log(os.cpus()[0].model, process.version, 'median: current / cache / cache+bound')
run('Ku', 1, () => ({}), 11)
run('Ku', 68, () => ({}))
run('C geometric', 68, () => ({ customFreq: 3.8, diameter: 1.8, sysTemp: 65, criterion: 'geometric' }))
run('Ku different Tsys', 68, i => ({ sysTemp: 120+i }))
run('OMM', 8, () => ({ orbit: omm, seasons: ['autumnal'] }))
run('OMM 5 deg', 8, () => ({ orbit: { ...omm, incl: 5 }, seasons: ['autumnal'] }))
