// 在同一个 JS 执行拍冻结星位、目标与姿态。惰性解码的天线不加入绘图缓存。
// 已有场只共享原始 TypedArray（只读，禁止 transfer），不共享投影或插值缓存。
import { beamBasisFrom } from './coverage.js'
import { decodePattern } from './capturePattern.js'
import { byLang } from '../../shared/i18n/lang.js'

function readPattern(data, signal) {
  if (typeof Worker === 'undefined') return decodePattern(data)
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./capturePattern.worker.js', import.meta.url), { type: 'module' })
    const abort = () => finish(null, new DOMException('Cancelled', 'AbortError'))
    function finish(value, error) {
      worker.terminate()
      signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(value)
    }
    if (signal?.aborted) return abort()
    signal?.addEventListener('abort', abort, { once: true })
    worker.onerror = e => finish(null, new Error(e.message || 'GRD Worker'))
    worker.onmessage = ({ data }) => finish(data.result, data.error && new Error(data.error))
    worker.postMessage(data)
  })
}

function stripGrid({ XS, YS, XE, YE, NX, NY, exact }) {
  return { XS, YS, XE, YE, NX, NY, exact }
}
function stripBeam({ grid, P1, P2, c1re, c1im, c2re, c2im, an, peakDb, peak }) {
  return { grid: stripGrid(grid), P1, P2, c1re, c1im, c2re, c2im, an: an && structuredClone(an), peakDb, peak: peak?.slice() }
}

const copy = o => o && JSON.parse(JSON.stringify(o))
const missing = () => new Error(byLang('方向图不存在', 'Pattern not found'))
export function createCoverageCapture({ sats, cache, pendingCfgs, liveOf, activeSettings, getDeferred,
  defaultSettings, moveCoverage, attAxesOf, attMetaOf, hooks, perfBeamsOf, presetEntry, restoreConfig }) {
  return keys => {
    const readers = new Map(), positions = new Map(), targets = new Map()
    const folders = new Map(sats.value.map((sat, i) => [sat.folder, i]))
    const indices = new Map()
    function capture(key) {
      const [folder, name] = key.split('|')
      const si = folders.get(folder)
      const sat = sats.value[si]
      if (!sat) throw missing()
      if (!indices.has(folder)) indices.set(folder, new Map(sat.antennas.map((a, i) => [a.name, i])))
      const ai = indices.get(folder).get(name)
      if (ai == null) throw missing()
      const a = copy(sat.antennas[ai])
      const identity = { key, satName: sat.satName || folder, antName: name, satNo: si + 1, antNo: ai + 1 }
      if (!positions.has(folder)) positions.set(folder, copy(liveOf(sat)))
      const p = positions.get(folder)
      if (!p || !Number.isFinite(p.lon) || !Number.isFinite(p.lat) || Math.abs(p.lat)>90 || !Number.isFinite(p.altKm) || !(p.altKm > 0)) throw new Error(byLang('卫星星历不可用', 'Satellite ephemeris unavailable'))
      const entry = cache.get(key)
      const frozen = entry && { meta: copy({ ...entry.meta, grid: entry.meta.grid && stripGrid(entry.meta.grid) }), beams: entry.beams.map(stripBeam) }
      const stored = copy(entry ? activeSettings(key, entry.settings) : pendingCfgs.get(key))
      const pending = getDeferred(key)?.slice()
      const source = a.src || (a.analytic ? 'analytic' : a.imported ? '' : 'preset')
      let axes = null, target = null
      if (stored?.boreType === 'att') {
        axes = copy(attAxesOf({ folder, name, satLon: p.lon, satLat: p.lat || 0, satAlt: p.altKm }, stored))
        if (!axes) throw new Error(byLang('姿态或挂点不可用', 'Attitude or mount unavailable'))
      } else if (['sat', 'satoff'].includes(stored?.boreType)) {
        const id = stored.boreSat
        if (!targets.has(id)) targets.set(id, id && hooks.getTargetEcef?.(id)?.slice())
        target = targets.get(id)
        if (target?.length !== 3 || !target.every(Number.isFinite)) throw new Error(byLang('目标卫星星历不可用', 'Target ephemeris unavailable'))
      }
      return async signal => {
        if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
        let c
        if (frozen) {
          c = { meta: copy(frozen.meta), beams: frozen.beams.map(stripBeam), settings: copy(stored) }
        } else {
          if (!a.file) throw missing()
          if (!a.imported) c = presetEntry(await window.api.coverageGrd.get(a.file))
          else {
            const { text } = await window.api.coverageGrd.raw(a.file)
            c = await readPattern({ text, analytic: !!a.analytic || /\.gauss\.json$/i.test(a.file) }, signal)
            Object.assign(c.meta, { satLon: a.satLon ?? p.lon, satLat: a.satLat ?? p.lat ?? 0, satAlt: a.satAlt ?? p.altKm })
            c.settings = defaultSettings(c.meta.satLon, c.meta.satLat, c.meta.peakDb)
            if (c.model) Object.assign(c.settings, { boreLock: false, beamsToPlot: c.beams.map((_, i) => i) })
          }
          if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
          restoreConfig(c, stored, pending, false)
        }
        Object.assign(c.meta, { name, folder, sat: identity.satName, src: source })
        moveCoverage(c, null, p)
        if (axes) c.meta = attMetaOf(c.meta, axes)
        const { igrid, icomp, anRev = 0 } = c.meta
        return { ...identity, meta: c.meta, igrid, icomp, anRev, basis: beamBasisFrom(c.meta, c.settings, target, axes),
          settings: c.settings, beams: perfBeamsOf(c) }
      }
    }
    for (const key of new Set(keys)) {
      try { readers.set(key, capture(key)) } catch (e) { readers.set(key, async () => { throw e }) }
    }
    return async (key, signal) => {
      if (!readers.has(key)) throw missing()
      return readers.get(key)(signal)
    }
  }
}
