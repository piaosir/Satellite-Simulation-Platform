// 单站扫描 IPC 使用真实工作线程和 ITU 栅格，窗口生命周期由 EventEmitter 代替。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import core from '../index.js'
import { createRainSweep } from '../../../electron/services/rainSweep.js'

const site = { lat: 39.9042, lon: 116.4074, satLon: 130.5, freq: 12.5, availability: 99.9 }
const orbit = { ...site, ngsoStat: true, orbitAltKm: 550, inclDeg: 53, minElevDeg: 10 }
const range = { min: 99, max: 99.999, steps: 2, multi: true, anchors: [99.9] }
const a = { sender: new EventEmitter() }, b = { sender: new EventEmitter() }
const sweep = createRainSweep(() => core)
const cancel = { axis: 'availability', points: [], canceled: true }

// 同一窗口连续扫描，旧任务立刻作废。另一个窗口的销毁不能清除本窗口的新任务。
const first = sweep(a, orbit, 'availability', range)
const latest = sweep(a, orbit, 'availability', range)
const other = sweep(b, orbit, 'availability', range)
assert.equal(a.sender.listenerCount('destroyed'), 1)
b.sender.emit('destroyed')
assert.deepEqual(await first, cancel)
assert.deepEqual(await other, cancel)
assert.equal(b.sender.listenerCount('destroyed'), 0)
const out = await latest
assert.equal(a.sender.listenerCount('destroyed'), 0)
assert.deepEqual(out, core.sweepRainAttenuation(orbit, 'availability', range))
assert.ok(Number.isFinite(out.points[1].values.totalAtten))

// GEO、单仰角及旧版单指标保持原同步路径，同样能取消后台扫描。
for (const [params, axis, settings] of [
  [site, 'availability', range],
  [orbit, 'elevation', { ...range, min: 10, max: 30 }],
  [orbit, 'availability', { ...range, multi: false }]
]) {
  const stale = sweep(a, orbit, 'availability', range)
  assert.deepEqual(sweep(a, params, axis, settings), core.sweepRainAttenuation(params, axis, settings))
  assert.deepEqual(await stale, cancel)
  assert.equal(a.sender.listenerCount('destroyed'), 0)
}

// 工作线程抛错仍返回原 IPC 错误结构，调用方可区分取消与失败。
const bad = await sweep(a, orbit, 'availability', { ...range, steps: { toString: null } })
assert.equal(bad.error, true)
assert.ok(bad.message)
assert.deepEqual(bad.points, [])
assert.equal(a.sender.listenerCount('destroyed'), 0)
console.log('NGSO 多指标扫描、窗口隔离、任务取消与线程清理已验证')
