'use strict'

// 多块 IPC 复用同一个工作线程。库版本和流量快照由主进程绑定，线程不接触磁盘上的用户库。
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')
const positions = require('../../packages/core/utils/orbitPos')
const { needsRadio } = require('../../packages/core/utils/sunRadio')
const kind = 'sun-outage'
const canceled = () => Object.assign(Error('日凌计算已取消'), { canceled: true })

function serve() {
  const calc = require('../../packages/core/utils/sunOutageCalculator')
  const { orbitSource } = require('../../packages/core/utils/orbitSource')
  const contexts = new Map(), overlays = new Map()
  let version, snapshot
  positions.setOverlayResolver(id => overlays.get(id))
  parentPort.on('message', ({ id, rows, entries, flux, flag, revision, single }) => {
    try {
      if (flux !== undefined) snapshot = flux
      if (revision !== version) {
        contexts.clear()
        positions.bumpOverlays()
        version = revision
      }
      const checkAbort = () => { if (Atomics.load(flag, 0)) throw canceled() }
      overlays.clear()
      const batch = entries.map(({ key, spec, tables, norad }) => {
        if (tables?.length) overlays.set(norad, tables)
        let entry = contexts.get(key)
        if (entry) contexts.delete(key)
        else {
          try {
            const source = orbitSource(spec)
            entry = { spec, orbitSource: source, satTrack: new Map() }
          } catch {
            // 交由引擎逐季生成对应的错误，不影响同批其他站点。
            return { spec }
          }
        }
        contexts.set(key, entry)
        if (contexts.size > 3) contexts.delete(contexts.keys().next().value)
        return entry
      })
      // 轨道源构建完后再统一计算，保证同一批里每个 NORAD 都能解析叠加表。
      const out = rows.map(row => {
        checkAbort()
        const entry = row.orbit == null ? null : batch[row.orbit]
        const ctx = entry ? { ...entry, checkAbort } : { checkAbort }
        const params = { ...row, orbit: entry?.spec, fluxSnapshot: snapshot }
        return single ? calc.calculateSunOutage(params, ctx) : calc.calculateSunOutageSeasons(params, ctx)
      })
      parentPort.postMessage({ id, out })
    } catch (e) { parentPort.postMessage({ id, error: e.message || String(e) }) }
  })
}
if (!isMainThread && workerData?.kind === kind) serve()

function createSunBatch(customSats, solarFlux, refreshFlux) {
  const jobs = new Map(), pending = new Map()
  let worker, counter = 0, lastFlux
  function startWorker() {
    const w = new Worker(__filename, { workerData: { kind } })
    lastFlux = undefined
    w.on('message', ({ id, error, out }) => {
      const promise = pending.get(id)
      if (!promise) return
      pending.delete(id)
      if (!pending.size) w.unref()
      if (error) promise.reject(Error(error))
      else promise.resolve(out)
    })
    const close = err => {
      if (worker !== w) return
      worker = null
      for (const p of pending.values()) p.reject(err)
      pending.clear()
    }
    w.on('error', close)
    w.on('exit', () => close(Error('日凌计算线程已退出')))
    return w
  }
  function send(payload, flux) {
    worker ||= startWorker()
    const id = ++counter
    return new Promise((resolve, reject) => {
      worker.ref()
      pending.set(id, { resolve, reject })
      try {
        worker.postMessage({ ...payload, id, flux: flux === lastFlux ? undefined : flux })
        lastFlux = flux
      } catch (e) {
        pending.delete(id)
        if (!pending.size) worker.unref()
        reject(e)
      }
    })
  }
  function cancel(sender, batchId) {
    const key = sender.id + '/' + batchId
    const job = jobs.get(key)
    if (!job) return false
    Atomics.store(job.flag, 0, 1)
    jobs.delete(key)
    return true
  }
  async function compute(sender, list, options, single = false) {
    const { batchId, first, last } = options || {}
    const key = batchId ? sender.id + '/' + batchId : null
    let job = key && jobs.get(key)
    if (key && !first && !job) throw canceled()
    if (!key || first) {
      if (job) cancel(sender, batchId)
      job = { revision: positions.overlayVersion(), flag: new Int32Array(new SharedArrayBuffer(4)) }
      if (key) {
        jobs.set(key, job)
        // 限制未发尾块的挂起会话。异常关窗也不无限保留快照。
        if (jobs.size > 32) {
          const oldest = jobs.keys().next().value
          Atomics.store(jobs.get(oldest).flag, 0, 1)
          jobs.delete(oldest)
        }
      }
    }
    function check() {
      if (Atomics.load(job.flag, 0) || sender.isDestroyed?.()) throw canceled()
      if (job.revision !== positions.overlayVersion()) throw Error('星历已更新，日凌计算已作废')
    }
    try {
      check()
      const entries = [], indices = new Map()
      const rows = list.map(p => {
        const orbit = p?.orbit
        if (!orbit) return { ...p, orbit: null }
        // 大表走库引用，直接给的可变样本不以 ref 或对象地址冒充内容版本。
        // JSON 会把 NaN、Infinity 都编码成 null，必须绕过可命中的有效键。
        const unique = orbit.table || orbit.samples || Object.values(orbit).some(v => typeof v === 'number' && !Number.isFinite(v))
        const k = unique ? 'inline/' + (++counter) : JSON.stringify(orbit)
        if (!indices.has(k)) {
          const ref = orbit.ref
          const raw = ref && !ref.key && ref.satId ? { ...orbit, ref: { ...ref, key: ref.satId } } : orbit
          const spec = ref ? customSats.resolveOrbitSpec(raw) : orbit
          const norad = positions.normId(spec.type === 'tle' ? String(spec.line1 || '').slice(2, 7) : spec.noradId)
          const tables = norad ? positions.overlaysOf({ satnum: norad }) : null
          indices.set(k, entries.length)
          entries.push({ key: k, spec, norad, tables })
        }
        return { ...p, orbit: indices.get(k) }
      })
      // 仅在首个需要射电计算的块冻结流量。纯几何任务不读快照，也不触发后台刷新。
      if (job.flux === undefined && rows.some(needsRadio)) job.flux = solarFlux.snapshot() ?? null
      const result = await send({ rows, entries, revision: job.revision, flag: job.flag, single }, job.flux ?? null)
      check()
      if (key && last) jobs.delete(key)
      if ((!key || last) && job.flux !== undefined) refreshFlux?.()
      return single ? result[0] : result
    } catch (e) {
      if (key && jobs.get(key) === job) jobs.delete(key)
      throw e
    }
  }
  return { compute, cancel }
}
module.exports = { createSunBatch }
