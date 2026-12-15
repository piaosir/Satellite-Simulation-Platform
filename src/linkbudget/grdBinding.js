import { shallowReactive } from 'vue'
import { numStrict } from '../shared/num.js'
import { antennaSampleSpec, grdFillBase, grdFillNeeded } from './grdParam.js'

const columns = [
  ['rxEIRP', 'eirpKey', 'rxLongitude', 'rxLatitude', 'rxAltitude'],
  ['G_Ts', 'gtKey', 'longitude', 'latitude', 'altitude']
]
export const isGrdCell = k => k === 'rxEIRP' || k === 'G_Ts'
const text = v => String(v ?? '').trim()

// 来源跟着行走，跨保存、撤销、复制仍有效。null 为明确手填，字符串为自动快照。
// 请求身份和指纹只活在当前会话，重开后自动值必须重新验证。
function setOrigin(row, key, value) {
  if (row._grdOrigin?.[key] !== value) row._grdOrigin = { ...row._grdOrigin, [key]: value }
}
export function markGrdEdit(row, key) {
  if (isGrdCell(key)) setOrigin(row, key, text(row[key]) ? null : '')
}

export function createGrdBinding({ rows, defaults, satellite, resolve, defaultSite, sample }) {
  const memory = new WeakMap()
  // 站表和地理场必须使用相同的来源判据。历史存档保留非缺省显式值。
  function isManual(row, key) {
    const origin = row._grdOrigin?.[key]
    const v = text(row[key])
    return !!v && (origin === null || (origin === undefined ? !grdFillNeeded(undefined, '', v, defaults[key]) : v !== origin))
  }
  function current(row, col, antennas) {
    const [key, route, x, y, height] = col
    const sat = satellite(row)
    const match = sat?.grd?.[route] || ''
    const origin = row._grdOrigin?.[key]
    if (isManual(row, key)) return null
    let entry = antennas.get(match)
    if (match && !entry) {
      const a = resolve(match)
      const spec = a && antennaSampleSpec(a.node, a.ant, a.cfg)
      // 使用本拍的实际星位和姿态，绘图颜色等无关参数不触发刷新。
      const base = spec && [grdFillBase(a.node, a.ant, a.cfg), spec.sat, spec.cfg.boreType === 'att' ? spec.cfg.attEquiv : null]
      entry = { a, base, spec }
      antennas.set(match, entry)
    }
    // 匹配丢失、无文件或无星历与未绑定相同。只清旧自动值，保留匹配以便恢复后重采。
    if (!entry?.spec) return { key, detached:true, auto:typeof origin === 'string', warning:match ? '方向图不可用' : '' }
    const fallback = !text(row[x]) && !text(row[y]) ? defaultSite() : null
    const lon = numStrict(row[x]) ?? fallback?.lon
    const lat = numStrict(row[y]) ?? fallback?.lat
    const hKm = text(row[height]) ? numStrict(row[height]) : fallback?.altitude
    const pt = {lon,lat,hKm}
    const fp = JSON.stringify([match, sat?.id, sat?.form?.orbitPosition, entry.base, pt])
    const invalid = !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || lon < -180 || lon > 360 || (text(row[height]) && !Number.isFinite(hKm))
    return { key, match, fp, pt, a:entry.a, spec:entry.spec, issue: invalid ? '站址无效' : '' }
  }
  function write(row, key, value) {
    row[key] = value
    setOrigin(row, key, value)
  }
  function plan(invalidateOnly, force) {
    const groups = new Map(), antennas = new Map()
    for (const row of rows) {
      // 即使单元格一直为空，采样失败与波束外之间的切换也要更新提示和地理图。
      if (!memory.has(row)) memory.set(row, shallowReactive({}))
      const cache = memory.get(row)
      for (const col of columns) {
        const key = col[0]
        const next = current(row, col, antennas)
        if (!next || next.detached) {
          if (!next?.warning) delete cache[key]
          else if (cache[key]?.warning !== next.warning || !cache[key]?.detached) cache[key] = next
          if (next?.auto && text(row[key])) write(row, key, '')
          continue
        }
        const old = cache[key]
        if (old?.fp === next.fp && (invalidateOnly || (!force && (old.pending || (old.value && old.value === text(row[key])))))) continue
        if (old?.fp !== next.fp || next.issue) write(row, key, '')
        const job = cache[key] = { ...next, row, col, pending:!invalidateOnly && !next.issue }
        if (!job.pending) continue
        if (!groups.has(next.match)) groups.set(next.match, [])
        groups.get(next.match).push(job)
      }
    }
    return groups
  }
  async function refresh(force = false) {
    const groups = plan(false, force)
    await Promise.all([...groups.values()].map(async jobs => {
      const {node,ant,cfg} = jobs[0].a
      let values
      try { values = await sample(node, ant, cfg, jobs.map(j => j.pt)) }
      catch (error) { console.warn('方向图采样失败', ant.file, error) }
      const available = Array.isArray(values) && values.length === jobs.length
      const antennas = new Map()
      jobs.forEach((job, i) => {
        const {row,key,col} = job
        // 对象身份保证 A → B → A、同址重复刷新、撤销换行都不能串用旧响应。
        const cache = memory.get(row)
        if (cache?.[key] !== job || current(row, col, antennas)?.fp !== job.fp) return
        // 空格交给引擎使用无方向图的缺省值。单站波束外仍可在地理扫描中逐点重采。
        const value = available && Number.isFinite(values[i]) ? String(values[i]) : ''
        const warning = value ? '' : available && values[i] === null ? '超出波束覆盖' : '方向图不可用'
        cache[key] = { ...job, pending:false, unavailable:!available, value, warning }
        write(row, key, value)
      })
    }))
    return groups.size > 0
  }
  function active(row, col) {
    const state = current(row, col, new Map())
    if (!state || state.detached) return null
    const job = memory.get(row)?.[state.key]
    if (job?.unavailable && job.fp === state.fp) return null
    return { state, job }
  }
  function pattern(row, key) {
    if (!row || !isGrdCell(key)) return null
    const spec = active(row, columns.find(col => col[0] === key))?.state.spec
    return spec ? { key, ...spec } : null
  }
  function warning(row, key) {
    const msg = memory.get(row)?.[key]?.warning
    return msg && !isManual(row, key) ? msg : ''
  }
  function problem(row) {
    for (const col of columns) {
      const binding = active(row, col)
      if (!binding) continue
      const { state, job } = binding
      if (state.issue) return state.issue
      if (job?.fp !== state.fp || job.pending || job.value !== text(row[state.key])) return '方向图待采样'
    }
    return ''
  }
  return { invalidate: () => plan(true, false), refresh, problem, isManual, pattern, warning }
}
