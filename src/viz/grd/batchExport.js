// 只从当前卫星生成任务清单，绝不选中、聚焦或展开天线。
export function batchTargets(sat, grd, scope, names) {
  if (scope === 'drawn' && grd.satelliteHidden?.(sat)) return []
  return (sat.antennas || []).filter(a => scope === 'all' ||
    (scope === 'drawn' ? grd.isSelected(sat.folder, a.name) : names.includes(a.name)))
    .map(a => ({ name: a.name, key: grd.keyOf(sat.folder, a.name) }))
}

function workerClient(signal) {
  const w = new Worker(new URL('./batchExport.worker.js', import.meta.url), { type: 'module' })
  let pending = null, failed = null
  const fail = err => { failed = err; pending?.reject(err); pending = null }
  const stop = () => { w.terminate(); fail(new DOMException('Cancelled', 'AbortError')) }
  signal.addEventListener('abort', stop, { once: true })
  w.onmessage = ({ data }) => {
    if (data.error) pending?.reject(new Error(data.error))
    else pending?.resolve(data)
    pending = null
  }
  w.onerror = e => fail(new Error(e.message || 'Worker error'))
  w.onmessageerror = () => fail(new Error('Worker message error'))
  return {
    send: payload => new Promise((resolve, reject) => {
      if (failed) return reject(failed)
      pending = { resolve, reject }
      w.postMessage(payload) // 原始数组可能是共享的地图缓存，绝不 transfer 这些 buffer
    }),
    close() { signal.removeEventListener('abort', stop); stop() }
  }
}

function fileStem(ctx, o, entry, part) {
  const fields = [ctx.antName]
  if (o.naming === 'full') fields.unshift(ctx.satName)
  if (o.split) fields.push(String(entry.seq), entry.name)
  if (part) fields.push(String(part).padStart(2, '0'))
  return fields.join('_')
}

// save 只在主进程已经认可写入后返回，确保 worker、渲染器、磁盘之间有背压。
// 取消不撤回已落盘的文件。未写完的天线、缓冲区及 worker 由 finally 丢弃。
export async function runCoverageBatch({ targets, grd, options, save, signal, progress, client = workerClient }) {
  const status = { total: targets.length, index: 0, beam: 0, beams: 0, files: 0, simplified: 0, label: '', cancelled: false, errors: [], nonGain:0 }
  const update = () => progress?.({ ...status, errors: status.errors.slice() })
  const error = (label, e) => {
    if (!signal.aborted) status.errors.push(label + ' · ' + (e?.message || String(e)))
    update()
  }
  const load = grd.captureAntennas(targets.map(t => t.key))
  const rpc = client(signal)
  const en = options.lang === 'en'
  const max = options.split ? 1 : options.format === 'gxt' ? 99 : Infinity
  try {
    for (const target of targets) {
      if (signal.aborted) break
      Object.assign(status, { label: target.name, beam: 0, beams: 0 })
      update()
      try {
        const c = await load(target.key, signal)
        if (signal.aborted) break
        if (!c || c.noEph || !c.basis) throw new Error(en ? 'Ephemeris unavailable' : '星历不可用')
        const entries = c.beams.filter(b => !options.checked || c.settings.beamsToPlot?.includes(b.bi))
        if (!entries.length) throw new Error(en ? 'No matching beams' : '无匹配波束')
        const { satName, antName, igrid, basis } = c
        // 尤其不要逐束再拷贝整副天线的 beamNames / labelOffsets。
        const { ctype, refDb, pol, gainOffset, pathLoss, whitDens } = c.settings
        if (options.format === 'gxt' && (pol.includes('/') || pathLoss !== 'none')) status.nonGain++
        const levels = c.settings.levels.map(({ v, color, lineColor, name }) => ({ v, color, lineColor, name }))
        const settings = { ctype, refDb, pol, gainOffset, pathLoss, whitDens, levels }
        const { satLon, satLat, satAlt } = c.meta
        const ctx = { satName, antName, igrid, basis, settings, meta: { satLon, satLat, satAlt } }
        status.beams = entries.length
        let count = 0, part = 0
        const flush = async entry => {
          if (!count || signal.aborted) return
          count = 0
          const stem = fileStem(c, options, entry, !options.split && entries.length > max ? ++part : 0)
          try {
            const { bytes } = await rpc.send({ op: 'flush', options })
            if (signal.aborted) return
            await save(stem, bytes)
            status.files++
          } catch (e) { error(stem, e) }
        }
        await rpc.send({ op: 'reset' })
        for (const b of entries) {
          if (signal.aborted) break
          status.label = target.name + ' / ' + b.seq + ' · ' + b.name
          update()
          try {
            const result = await rpc.send({ op: 'beam', ctx, entry: b, options })
            if (result.simplified) status.simplified++
            if (++count >= max) await flush(b)
          } catch (e) { error(status.label, e) }
          status.beam++
        }
        await flush()
      } catch (e) { error(target.name, e) }
      if (!signal.aborted) status.index++
      update()
    }
  } finally { rpc.close() }
  status.cancelled = signal.aborted
  return status
}
