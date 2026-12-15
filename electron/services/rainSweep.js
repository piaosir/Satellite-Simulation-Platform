'use strict'

const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')
const kind = 'rain:sweep'

// 单次扫描独占线程，结束后释放仰角分布缓存及 ITU 栅格。ituMaps 以自身目录定位 resources/itu。
if (!isMainThread && workerData?.kind === kind) {
  const { p, axis, range } = workerData
  const { sweepRainAttenuation } = require('../../packages/core/utils/rainAttenuation')
  parentPort.postMessage(sweepRainAttenuation(p, axis, range))
}

function createRainSweep(core) {
  const active = new WeakMap()
  return ({ sender }, p, axis, range) => {
    // 新图即使切回了快速扫描，也要停掉上一次仍在执行的 NGSO 扫描。
    active.get(sender)?.()
    const canceled = { axis, points: [], canceled: true }
    const failed = err => ({ axis, points: [], error: true, message: err.message || String(err) })
    if (sender.isDestroyed?.()) return canceled
    try {
      if (!p?.ngsoStat || axis === 'elevation' || range?.multi !== true) {
        return core().sweepRainAttenuation(p || {}, axis, range || {})
      }
      const worker = new Worker(__filename, { workerData: { kind, p, axis, range } })
      return new Promise(resolve => {
        function finish(result) {
          if (active.get(sender) !== cancel) return
          active.delete(sender)
          sender.removeListener('destroyed', cancel)
          resolve(result)
        }
        function cancel() {
          finish(canceled)
          worker.terminate()
        }
        active.set(sender, cancel)
        sender.once('destroyed', cancel)
        worker.once('message', finish)
        worker.once('error', err => finish(failed(err)))
        worker.once('exit', code => finish(failed(`传播计算线程异常退出（${code}）`)))
      })
    } catch (err) { return failed(err) }
  }
}

module.exports = { createRainSweep }
