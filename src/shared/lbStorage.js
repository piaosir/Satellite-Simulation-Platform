import { onBeforeUnmount } from 'vue'
import { createLbLocalBackup } from './lbLocalBackup.js'
import { RETRY_MS } from './useConfigAutosave.js'

const clone = value => JSON.parse(JSON.stringify(value))
const configKey = id => 'config/' + id
const versionKey = id => 'versions/' + id
const now = () => new Date().toISOString()
const stamp = item => item?.updatedAt || item?.createdAt || ''
const kinds = ['es', 'carrier', 'sat']
const libraryIds = lib => Object.fromEntries(kinds.map(k => [k, (lib?.[k] || []).map(c => c.id)]))
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// 首次读取就遇到故障且没有本地副本时，保留真实库，合入故障期间编辑过的条目。
function mergeInitial(disk, initial, local) {
  if (!disk) return local
  const merged = { ...disk }
  for (const kind of kinds) {
    const items = new Map((disk[kind] || []).map(c => [c.id, c]))
    for (const c of local[kind] || []) {
      if (!equal(c, initial[kind]?.find(old => old.id === c.id))) items.set(c.id, c)
    }
    if (items.size) merged[kind] = [...items.values()]
  }
  return merged
}

// 每个预算窗口只有一个写入队列。主存储（桌面版为 IPC）失效时，独立的本机库
// 必须提交事务后才能放行切换/关窗。待补写记录跨重启保留，普通镜像只在读取失败时用。
export function createLbStore(primary, ns, { backup = createLbLocalBackup(), timers = { set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id) } } = {}) {
  let cache, chain = Promise.resolve(), disposed = false, timer = null, retry = 0
  const items = new Map()
  let knownIds = libraryIds(null)
  let backupReadable = true

  function schedule() {
    if (disposed || timer != null || !cache) return
    if (![...cache.values()].some(r => r.pending)) { retry = 0; return }
    timer = timers.set(() => { timer = null; enqueue(replay) }, RETRY_MS[Math.min(retry++, RETRY_MS.length - 1)])
  }
  function enqueue(fn) {
    const result = chain.then(async () => {
      if (!cache) {
        try { cache = await backup.read(ns) }
        catch { cache = new Map(); backupReadable = false }
        await replay()
      }
      return fn()
    })
    chain = result.then(schedule, schedule)
    return result
  }

  // 一次主写成功就足够。若主写失败，后备写入异常必须传给原自动保存守卫。
  async function persist(key, data, pending) {
    const record = { data, pending }
    // 读取后备失败时，不能拿主库的旧快照覆盖还没读到的离线改动。
    try { if (backupReadable || pending) await backup.put(ns, key, record) }
    catch (e) {
      if (pending) throw e
      // 旧的待补写记录不能在下次启动时覆盖刚成功的主写。
      if (cache.get(key)?.pending) await attempt(() => backup.remove(ns, key))
    }
    cache.set(key, record)
  }
  async function forget(key) {
    if (!cache.has(key)) return
    await attempt(() => backup.remove(ns, key))
    cache.delete(key)
  }
  async function forgetConfig(id) {
    items.delete(id)
    await forget(configKey(id))
    await forget(versionKey(id))
  }
  async function attempt(fn) {
    try { return await fn() } catch { return null }
  }
  async function readPrimary(method, scope = ns) {
    const result = await primary[method](scope, { strict: true, withSource: true })
    if (result?.locked || result === false || result === undefined) throw new Error('存储不可用')
    return typeof result?.fromBackup === 'boolean' ? result : { value: result, fromBackup: false }
  }

  async function writeConfig(item, op) {
    const key = configKey(item.id)
    // 只有明确新建的配置才允许 upsert，迟到的更新和改名不能复活已删除的配置。
    const fullReply = op.create || op.meta
    const result = fullReply
      ? await attempt(() => primary.saveConfig(ns, op.meta || item, { updateOnly: !!op.meta }))
      : await attempt(() => primary.updateConfigState(ns, item.id, {
        state: item.state, ...(op.rename ? { name: item.name, nameAuto: item.nameAuto } : {})
      }))
    if (result?.gone) {
      // 空列表表示用户已删除，整份文件消失则仍有本地副本可以恢复。
      const read = await attempt(() => readPrimary('listConfigs'))
      if (read?.missing && !op.create) {
        await restoreMirrors(read, item.id)
        return writeConfig(item, { create: true })
      }
      await forgetConfig(item.id)
      return result
    }
    const ok = fullReply ? result?.id === item.id : result?.ok === true
    let saved = item
    if (ok) saved = fullReply ? result : { ...item, updatedAt: result.updatedAt || item.updatedAt, name: result.name || item.name }
    // 之前的后备已经提交过，重试主存失败不需要再写同一份后备。
    const previous = cache.get(key)
    if (ok || !previous?.pending || previous.data !== item) await persist(key, saved, ok ? null : op)
    items.set(saved.id, saved)
    return { ok: true, updatedAt: saved.updatedAt, name: saved.name }
  }
  async function writeLibrary(data, options) {
    const previous = cache.get('library')
    const pending = previous?.pending || { knownIds, initial: options?.initial }
    let merged = data
    const ok = await attempt(async () => {
      if (pending.initial) {
        const disk = await readPrimary('getLibrary')
        merged = mergeInitial(disk.value, pending.initial, data)
      }
      return primary.saveLibrary(ns, merged, { knownIds: pending.knownIds })
    })
    if (ok === true) {
      await persist('library', merged, null)
      knownIds = libraryIds(data)
    } else if (previous?.data !== data) await persist('library', data, pending)
    return true
  }
  // 历史版本与场景分开排队，只在主库不可写期间保留本地版本，沿用 30 档上限。
  async function addVersion(id, version) {
    const key = versionKey(id)
    const queued = cache.get(key)?.data || []
    if (!queued.length && !cache.get(configKey(id))?.pending?.create) {
      const result = await attempt(() => primary.addVersion(ns, id, version))
      if (result?.id) return result
    }
    if (version.hash && queued[0]?.hash === version.hash) return queued[0]
    const item = { ...version, id: crypto.randomUUID(), t: now() }
    await persist(key, [item, ...queued].slice(0, 30), { id })
    return { id: item.id, kind: item.kind, t: item.t }
  }
  async function listVersions(id) {
    const pending = cache.get(versionKey(id))?.data || []
    const list = await attempt(() => primary.listVersions(ns, id))
    return [...pending.map(({ id, kind, t, name, meta }) => ({ id, kind, t, name, meta })),
      ...(Array.isArray(list) ? list : [])].slice(0, 30)
  }
  async function getVersion(id, verId) {
    const local = cache.get(versionKey(id))?.data.find(v => v.id === verId)
    return local ? clone(local) : primary.getVersion(ns, id, verId)
  }
  // 跨窗复制失败时，待追加内容记在目标库下。源窗口在线时重试，源窗口已关则由目标窗口接手。
  async function appendLibrary(scope, kind, entry) {
    const key = 'append/' + entry.id
    const ok = await attempt(() => primary.saveLibrary(scope, null, { append: { kind, entry } }))
    if (ok === true) {
      if (cache.has(key)) {
        await attempt(() => backup.remove(scope, key))
        cache.delete(key)
      }
    } else if (!cache.has(key)) {
      const record = { data: entry, pending: { scope, kind } }
      await backup.put(scope, key, record)
      cache.set(key, record)
    }
    return true
  }
  async function replayVersions(key, { data, pending }) {
    let remaining = data.length
    while (remaining) {
      const result = await attempt(() => primary.addVersion(ns, pending.id, data[remaining - 1]))
      if (!result?.id) break
      remaining--
    }
    if (!remaining) await forget(key)
    else if (remaining < data.length) await persist(key, data.slice(0, remaining), pending)
  }
  // 写一项就会重建主文件。先按同一份读取结果处理其余镜像，防止它们被误判为已删除。
  async function restoreMirrors(source, skipId) {
    if (!source?.fromBackup && !source?.missing) return
    const list = source.value
    const positions = new Map(list.map((item, i) => [item.id, i]))
    const extra = []
    for (const [key, { data, pending }] of cache) {
      if (!key.startsWith('config/') || pending || data.id === skipId) continue
      const i = positions.get(data.id)
      if (i == null) {
        await writeConfig(data, { create: true })
        extra.push(items.get(data.id) || data)
      } else if (stamp(data) > stamp(list[i])) {
        await writeConfig(data, { rename: true, meta: data.type === 'folder' ? { id: data.id, name: data.name } : null })
        list[i] = items.get(data.id) || data
      }
    }
    list.unshift(...extra.reverse())
  }
  async function replay() {
    // 先补资源库，再补引用这些条目的场景。每个 id 只补最后一份。
    const lib = cache.get('library')
    if (lib?.pending) await writeLibrary(lib.data)
    for (const [key, { data, pending }] of cache) {
      if (key.startsWith('append/')) await appendLibrary(pending.scope, pending.kind, data)
    }
    if (![...cache].some(([key, r]) => r.pending && (key.startsWith('config/') || key.startsWith('versions/')))) return
    const source = await attempt(() => readPrimary('listConfigs'))
    if (!Array.isArray(source?.value)) return
    await restoreMirrors(source)
    const byId = new Map(source.value.map(c => [c.id, c]))
    for (const [key, record] of cache) {
      if (!record.pending || !key.startsWith('config/')) continue
      const { pending, data } = record
      const disk = byId.get(data.id)
      const restore = !disk && (source.fromBackup || source.missing)
      if (!disk && !pending.create && !restore) {
        await forgetConfig(data.id)
        continue
      }
      if (disk && !pending.meta && stamp(disk) > stamp(data) && stamp(disk) !== pending.base) {
        // 故障期间别处已保存了更新的内容。旧草稿只留在历史中，不覆盖主档。
        if (!equal(disk.state, data.state) && !(await attempt(() => primary.addVersion(ns, data.id, {
          kind: 'auto', state: data.state, name: data.name
        })))?.id) continue
        await persist(key, disk, null)
        items.set(disk.id, disk)
        continue
      }
      await writeConfig(data, restore ? { create: true } : pending)
    }
    for (const [key, record] of cache) {
      if (!key.startsWith('versions/')) continue
      const id = record.pending.id
      if (cache.get(configKey(id))?.pending?.create) continue
      if (byId.has(id) || items.has(id)) await replayVersions(key, record)
      else if (!source.fromBackup && !source.missing) await forget(key)
    }
  }

  async function listConfigs() {
    const read = await attempt(() => readPrimary('listConfigs'))
    await restoreMirrors(read)
    const source = read?.value
    const online = Array.isArray(source)
    const list = online ? source.slice() : []
    const positions = new Map(list.map((item, i) => [item.id, i]))
    const extra = []
    for (const [key, record] of cache) {
      if (!key.startsWith('config/')) continue
      const item = record.data
      const i = positions.get(item.id)
      if (i == null) {
        if (!online || record.pending) extra.push(item)
        else await forgetConfig(item.id)
      } else if (record.pending) {
        list[i] = record.pending.meta ? { ...list[i], ...record.pending.meta }
          : { ...list[i], ...item, parentId: list[i].parentId }
      }
    }
    if (online) {
      for (const item of list) {
        const key = configKey(item.id), prev = cache.get(key)
        if (!prev || (!prev.pending && (stamp(prev.data) !== stamp(item) || prev.data.parentId !== item.parentId))) {
          await persist(key, item, null)
        }
      }
    }
    list.unshift(...extra.reverse())
    items.clear()
    for (const item of list) items.set(item.id, item)
    return clone(list)
  }
  async function saveConfig(cfg) {
    if (cfg.id && !items.has(cfg.id)) return primary.saveConfig(ns, cfg)
    const old = items.get(cfg.id)
    const id = cfg.id || crypto.randomUUID()
    const item = old ? { ...old, ...cfg, updatedAt: now() } : { ...cfg, id, createdAt: now() }
    const pending = cache.get(configKey(id))?.pending
    // 改名只并入元数据，不把列表里可能过期的场景写回。
    const meta = old && !cfg.state && (!pending || pending.meta) ? { ...pending?.meta, ...cfg } : null
    const r = await writeConfig(item, { create: !old || !!pending?.create, rename: true, meta, base: pending?.base || stamp(old) })
    return r.ok ? clone(items.get(id)) : null
  }
  async function updateConfigState(id, patch) {
    const key = configKey(id)
    const old = items.get(id)
    if (!old || old.type === 'folder') return primary.updateConfigState(ns, id, patch)
    const pending = cache.get(key)?.pending
    const item = { ...old, ...patch, updatedAt: now() }
    return writeConfig(item, { create: !!pending?.create, rename: !!pending?.rename || !!patch.name, base: pending?.base || stamp(old) })
  }
  async function getLibrary() {
    const cached = cache.get('library')
    let source
    try { source = await readPrimary('getLibrary') }
    catch (e) { if (!cached) throw e }
    let data = (cached?.pending || source?.fromBackup || !source?.value) && cached ? clone(cached.data) : source?.value
    // 另一个已打开的窗口可能刚刚给本窗写了后备条目。
    const local = await attempt(() => backup.read(ns, 'append/'))
    for (const [key, record] of local || []) {
      if (!key.startsWith('append/')) continue
      cache.set(key, record)
      const { kind } = record.pending
      data ??= {}
      data[kind] ??= []
      if (!data[kind].some(c => c.id === record.data.id)) data[kind].push(record.data)
    }
    knownIds = libraryIds(data)
    if (data && !cached?.pending && !equal(data, cached?.data)) await persist('library', data, null)
    return data ? clone(data) : null
  }
  async function remove(id, folder) {
    const result = await primary[folder ? 'deleteFolder' : 'deleteConfig'](ns, id)
    const ids = folder ? result : result === true ? [id] : []
    if (!Array.isArray(ids) || !ids.includes(id)) throw new Error('删除配置失败')
    for (const removed of ids) await forgetConfig(removed)
    return result
  }

  const store = { ...primary, appendLibrary: (...args) => enqueue(() => appendLibrary(...args)) }
  for (const [method, fn] of Object.entries({
    listConfigs, saveConfig, updateConfigState, getLibrary, saveLibrary: writeLibrary,
    addVersion, listVersions, getVersion,
    deleteConfig: id => remove(id, false), deleteFolder: id => remove(id, true)
  })) {
    store[method] = (scope, ...args) => {
      if (scope === ns) return enqueue(() => fn(...args))
      if (method === 'getLibrary') return enqueue(async () => {
        const result = await attempt(() => readPrimary(method, scope))
        if (result) return result.value
        const local = await attempt(() => backup.read(scope))
        return local?.get('library')?.data || null
      })
      return primary[method](scope, ...args)
    }
  }
  function dispose() {
    disposed = true
    timers.clear(timer)
    chain.then(() => backup.close())
  }
  return { store, dispose }
}

export function useLbApi(api, ns) {
  if (!api?.store) return api
  const { store, dispose } = createLbStore(api.store, ns)
  onBeforeUnmount(dispose)
  return { ...api, store }
}
