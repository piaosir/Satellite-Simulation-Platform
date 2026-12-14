import { ref, nextTick } from 'vue'
import { ALL, COMPUTE, DISPLAY, GLOBAL, ROW, DEFAULT_FIELDS, KIND, generatorOf,
  selectFields, validateScheme, makeOperation, restoreOperation, patchContours } from './contourScheme.js'

const copy = o => JSON.parse(JSON.stringify(o))
const props = fields => fields.filter(k => COMPUTE.includes(k) || DISPLAY.includes(k) || k === 'generator')
const pick = (s, keys) => Object.fromEntries(keys.map(k => [k, s[k]]))
const withRows = fields => fields.some(k => ROW.includes(k))

export function useContourSchemes({ s, active, cache, pendingCfgs, antList, levelsFromValues,
  copyLevels, antMeta, ensureAntLoaded, recompute, activeSettings }) {
  const schemeRev = ref(0), schemePhysicsRev = ref(0), canUndoScheme = ref(false)
  const deferred = new Map()
  let last = null, flushing = false

  // 无参数保留历史程序接口。所有文件操作、跨天线应用一律走 v2。
  function schemeOf(fields) {
    if (fields) return selectFields(s, fields, s, antMeta()?.peakDb)
    return { kind: KIND, v: 1, levels: copyLevels(s.levels), ...pick(s, [...COMPUTE, ...DISPLAY]), disp: pick(s, GLOBAL) }
  }
  async function readScheme(key) {
    if (key === active.value) return schemeOf(ALL)
    const pending = pendingCfgs.get(key)
    let cfg = cache.get(key)?.settings
    if (!cfg && pending?.levels && !deferred.has(key)) {
      // 旧工程可能缺字段。需要元数据时只载入用户指定的这一副源天线。
      if ([...DISPLAY, ...COMPUTE].every(k => pending[k] != null) && pending.generator) cfg = pending
    }
    if (!cfg) {
      if (!await ensureAntLoaded(key)) throw new Error(key)
      cfg = cache.get(key).settings
    }
    return selectFields(cfg, ALL, s, cache.get(key)?.meta.peakDb)
  }
  function record(cfg, fields) {
    return { ...copy(pick(cfg, props(fields))), ...(withRows(fields) ? { levels: copyLevels(cfg.levels) } : {}) }
  }
  function restore(cfg, before, fields) {
    for (const k of props(fields)) {
      if (Object.hasOwn(before, k)) cfg[k] = before[k]
      else delete cfg[k]
    }
    if (!before.levels) return
    if (fields.includes('v')) cfg.levels = before.levels
    else for (const [i, row] of cfg.levels.entries()) {
      const old = before.levels[i]
      if (old && old.v === row.v) Object.assign(row, pick(old, fields.filter(k => ROW.includes(k))))
    }
  }
  // 指向/波束字段不经面板回灌。多个 Vue watcher 在本轮只回存，绘图由批次统一执行一次。
  function refresh(fields, touched) {
    flushing = true
    const cfg = touched.has(active.value) && cache.get(active.value)?.settings
    if (cfg) {
      for (const k of props(fields)) s[k] = k === 'generator' ? generatorOf(cfg, antMeta()?.peakDb) : cfg[k]
      if (withRows(fields)) s.levels = copyLevels(cfg.levels)
    }
    schemeRev.value++
    if (fields.some(k => COMPUTE.includes(k) && k !== 'labelAbs')) schemePhysicsRev.value++
    nextTick(() => { flushing = false })
    recompute()
  }
  function applySchemeTo(keys, options = {}) {
    const source = options.source ? validateScheme(options.source) : schemeOf(ALL)
    const fields = options.fields || DEFAULT_FIELDS.filter(k => source.fields.includes(k))
    if (!fields.length || fields.some(k => !source.fields.includes(k))) return 0
    const op = makeOperation(source, fields, options.match)
    const skip = options.source ? options.sourceKey : active.value
    const targets = new Set()
    if (fields.some(k => !GLOBAL.includes(k))) {
      const available = new Set(antList().map(a => a.key))
      for (const key of keys || []) if (key !== skip && available.has(key)) targets.add(key)
      if (!targets.size) return 0
    }
    const before = new Map(), globals = pick(s, fields.filter(k => GLOBAL.includes(k)))
    for (const key of targets) {
      const entry = cache.get(key)
      const cfg = entry?.settings || pendingCfgs.get(key)
      if (!cfg?.levels || deferred.has(key)) {
        // 不知道出厂峰值、指向或默认波束时只记录稀疏操作，首次载入后顺序回放。
        const queue = deferred.get(key) || []
        before.set(key, { queued: true })
        deferred.set(key, [...queue, op])
        continue
      }
      if (key === active.value && entry) {
        const current = activeSettings(key, cfg)
        for (const k of props(fields)) cfg[k] = current[k]
        if (withRows(fields)) cfg.levels = current.levels
      }
      before.set(key, record(cfg, fields))
      patchContours(cfg, op, levelsFromValues)
    }
    Object.assign(s, op.scheme.disp || {})
    last = { fields: [...fields], globals, before }
    canUndoScheme.value = true
    refresh(fields, targets)
    return targets.size
  }
  // 兼容老的单方案载入 API。未绑定天线时可以还原 v1 的标签位置作单独编辑，永远不向目标天线传播。
  function applyScheme(o) {
    let source
    try { source = validateScheme(o, true) } catch { return false }
    if (active.value && cache.has(active.value)) {
      applySchemeTo([active.value], { source, fields: source.fields })
    } else {
      patchContours(s, makeOperation(source, source.fields), levelsFromValues)
      if (o.v === 1 && source.fields.includes('v')) s.levels.forEach((l, i) => { l.labelT = o.levels[i].labelT ?? null })
      Object.assign(s, source.disp || {})
    }
    return true
  }
  function undoScheme() {
    if (!last) return false
    const { fields, globals, before } = last
    for (const [key, state] of before) {
      if (state.queued) {
        const queue = deferred.get(key) || []
        if (queue.length > 1) deferred.set(key, queue.slice(0, -1))
        else deferred.delete(key)
      } else {
        const cfg = cache.get(key)?.settings || pendingCfgs.get(key)
        if (cfg) restore(cfg, state, fields)
      }
    }
    last = null
    canUndoScheme.value = false
    Object.assign(s, globals)
    refresh(fields, before)
    return true
  }
  function replay(cfg, queue, key) {
    if (!queue?.length) return
    queue.forEach((op, i) => {
      if (key && i === queue.length - 1 && last?.before.get(key)?.queued) last.before.set(key, record(cfg, last.fields))
      patchContours(cfg, op, levelsFromValues)
    })
    if (key) deferred.delete(key)
  }
  function remove(key) { deferred.delete(key); last?.before.delete(key) }
  function rename(from, to) {
    for (const map of [deferred, last?.before]) if (map?.has(from)) {
      map.set(to, map.get(from))
      map.delete(from)
    }
  }
  // 一个批次无论有多少副冷天线，在工程 JSON 中都只存一次操作体。
  function snapshot() {
    if (!deferred.size) return {}
    const ids = new Map(), operations = [], targets = {}
    for (const [key, queue] of deferred) {
      targets[key] = queue.map(op => {
        if (!ids.has(op)) {
          ids.set(op, operations.length)
          operations.push(copy(op))
        }
        return ids.get(op)
      })
    }
    return { version: 1, operations, targets }
  }
  function reload(data) {
    last = null
    canUndoScheme.value = false
    deferred.clear()
    if (!data || data.version !== 1 || !Array.isArray(data.operations)) return
    const ops = data.operations.map(restoreOperation)
    for (const [key, indices] of Object.entries(data.targets || {})) {
      if (Array.isArray(indices) && indices.length && indices.every(i => Number.isInteger(i) && ops[i])) {
        deferred.set(key, indices.map(i => ops[i]))
      }
    }
  }
  return { schemeRev, schemePhysicsRev, canUndoScheme, schemeOf, readScheme, applyScheme, applySchemeTo, undoScheme,
    flushing: () => flushing, getDeferred: key => deferred.get(key), replay, remove, rename, reload,
    snapshot, deferredKeys: () => deferred.keys() }
}
