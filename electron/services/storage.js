// 本地存储服务（主进程）。当前以 JSON 文件实现，零原生依赖、可即时验证；
// 接口与 SQLite 版一致，后续打包阶段可换 better-sqlite3（需 electron-rebuild）而不动调用方。
const fs = require('fs')
const path = require('path')
const { writeJsonAtomic, readJsonSafe } = require('./jsonStore')

let baseDir = null
function dir() {
  if (!baseDir) {
    // 延迟取 userData：app 须就绪。测试环境可用 SATSIM_DATA_DIR 覆盖。
    const { app } = require('electron')
    baseDir = process.env.SATSIM_DATA_DIR || path.join(app.getPath('userData'), 'data')
  }
  fs.mkdirSync(baseDir, { recursive: true })
  return baseDir
}
function file(name) { return path.join(dir(), name) }
// 只检查库的容器形状，不限制旧配置的字段。语法合法的 null / {} 等错型内容同样要回退备份。
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isRecordList = (v) => Array.isArray(v) && v.every(isRecord)
function storeFormat(name) {
  if (name === 'library.json') return isRecord
  if (name === 'configs.json') return Array.isArray   // 旧库的空条目由 belongsTo 过滤
  if (name.startsWith('configs.') || name.startsWith('versions' + path.sep)) return isRecordList
}
function readStore(name, def) { return readJsonSafe(file(name), def, storeFormat(name)) }
// 有独立本地后备的窗口需要区分「新装空库」和「主备都读不出」，其他调用保留原有缺省值。
function read(name, def, options, transform) {
  const { value: raw, corrupt, fromBackup = false, missing = false } = readStore(name, def)
  if (corrupt && options?.strict) throw new Error(`[storage] ${name} 与其备份均无法读取`)
  const value = transform ? transform(raw) : raw
  return options?.withSource === true ? { value, fromBackup, missing } : value
}
// 仅配置、资源库和版本启用同步刷盘，避免给高频设置写入增加开销。
function write(name, val, fromBackup) {
  writeJsonAtomic(file(name), val, 2, { flush: !!storeFormat(name), fromBackup })
}

// ---- 读-改-写专用：读不出来就【不许写】 ----
// jsonStore 早就把 corrupt 标志算好了（注释里也写明「调用方据此拒写」），但这里一路只取 .value，
// 于是「主文件与 .bak 同时读不出」（杀毒/备份软件占用锁文件、外部半截写、磁盘瞬时错）会被当成
// 空库：{...空, ...本次改动} 整份覆盖回去 —— 一次瞬时读失败就把整份 settings.json / configs.json
// 抹成只剩这次改的那几个键。settings 尤其致命：deviceId 和 activationLic 一起没了，
// 客户凭空变成一台全新的未激活设备；而时钟锚每分钟落盘一次，等于每天 1440 次机会踩这颗雷。
// 修法：读到 corrupt 就放弃这次写（返回 null），等下一次读得出来时再写。数据宁可不更新，不能丢。
function mutate(name, def, fn) {
  const { value, corrupt, fromBackup } = readStore(name, def)
  if (corrupt) {
    console.warn(`[storage] ${name} 与其 .bak 均无法解析，本次写入已放弃（不拿空库覆盖既有数据）`)
    return null
  }
  const next = fn(value, fromBackup)
  if (next === undefined) return null
  write(name, next, fromBackup)
  return next
}
function genId() { return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) }

// ---- 历史记录 ----
function listHistory() { return read('history.json', []) }
function addHistory(rec) {
  const list = listHistory()
  const item = { id: genId(), createdAt: new Date().toISOString(), ...rec }
  list.unshift(item)
  write('history.json', list.slice(0, 500))
  return item
}
function deleteHistory(id) { write('history.json', listHistory().filter((r) => r.id !== id)); return true }
function clearHistory() { write('history.json', []); return true }

// ---- 配置预设（按工作台命名空间分家：configs.<ns>.json）----
// 早先五个工作台（GEO / NGSO / 再生式 / 端到端 / 雨衰）共用一份 configs.json，各自靠 orbitType
// 过滤出自己那批。两个后果：
//   ① moveItem 会 filter+splice 重排【整份】数组 —— 某窗拖一下，另外四窗的条目顺序跟着动；
//   ② mutate 是读-改-写，五个窗口能同时开着，后写的整份覆盖先写的（写盘窗口内的改动直接丢）。
// 故按工作台拆成五份独立文件，各窗只读写自己那份，互不见面。
// 后来又添了两个不是「链路预算」的工作台（雨衰、空间态势），但拆库的理由一模一样，故同一套机制。
// ssa 的 orbitType 写作 'SSA' 只是为了复用 belongsTo 这套归属判定 —— 空间态势报告与轨道体制无关，
// 而且它是拆库【之后】才有的功能，旧 configs.json 里绝不可能有它的条目，migrateNs 必然拆出空表。
// sun（日凌预报）同理：'SUN' 也只是归属标记，且同样是拆库之后才有的工作台。
// ci（干扰分析）/ pfd（PFD Mask）2026-10-15 起有配置列表：同样是拆库之后才有，旧库拆出必为空表；'CI' / 'PFD' 只是归属标记。
const CFG_NS = ['geo', 'ngso', 'regen', 'e2e', 'rain', 'ssa', 'sun', 'ci', 'pfd']
const NS_ORBIT = { geo: 'GEO', ngso: 'NGSO', regen: 'REGEN', e2e: 'E2E', rain: 'RAIN', ssa: 'SSA', sun: 'SUN', ci: 'CI', pfd: 'PFD' }
function cfgFile(ns) {
  // 未知命名空间宁可抛错：静默回退到某一份就是把 A 窗的配置写进 B 窗的库，比报错难查得多
  if (!CFG_NS.includes(ns)) throw new TypeError(`[storage] 未知的配置命名空间：${ns}`)
  return `configs.${ns}.json`
}
// 旧库归属判定：与各窗口拆分前的 loadConfigs 过滤【逐字一致】，保证迁移前后各窗看到的列表不变。
// GEO 是历史默认体制（老配置无 orbitType 字段），故用白名单——切忌写成「排除其余四种」的黑名单：
// 每新增一种体制都会漏网串进 GEO。
function belongsTo(it, ns) {
  if (!it) return false
  if (it.type === 'folder') return it.orbitType === NS_ORBIT[ns]
  if (ns === 'geo') return !it.state || !it.state.orbitType || it.state.orbitType === 'GEO'
  return !!(it.state && it.state.orbitType === NS_ORBIT[ns])
}
// 首次访问某命名空间：从旧 configs.json 拆出属于它的那批。旧文件只读不动，留作回滚兜底。
// 拆完把指向本命名空间之外的 parentId 清成 null —— 跨库的父级引用在新文件里必然悬空。
// 判在场要连 .bak 一起看：主文件被外部删掉而备份还在时，重迁会拿旧库盖掉 readJsonSafe 本可恢复的那份。
function migrateNs(ns, options) {
  const f = cfgFile(ns)
  if (fs.existsSync(file(f)) || fs.existsSync(file(f) + '.bak')) return
  const legacy = read('configs.json', null, { strict: options?.strict })
  if (!Array.isArray(legacy)) return                 // 全新安装：不建文件，首次写入时自然创建
  const mine = legacy.filter((it) => belongsTo(it, ns))
  const ids = new Set(mine.map((it) => it.id))
  write(f, mine.map((it) => (it.parentId != null && !ids.has(it.parentId)) ? { ...it, parentId: null } : it))
}
function listConfigs(ns, options) {
  migrateNs(ns, options)
  return read(cfgFile(ns), [], options, list => migrateConfigList(ns, list))
}
// 读配置时的就地迁移（同 migrateLibrary：只改返回的这一份，窗口下次存场景时落盘；幂等）：
//   端到端的载波挂在链节点上（state.chains[].nodes[].carrier），不在资源库里 —— 套用 v1 内置 MODCOD 表、
//   之后没手改过的 DVB-S2 / S2X 门限在这里一并订正（2026-10-17，见 modcodTables.migrateCarrierForm）。
function migrateConfigList(ns, list) {
  if (ns !== 'e2e' || !Array.isArray(list)) return list
  try {
    const mt = require('../../packages/core/utils/modcodTables.js')
    for (const it of list) {
      const chains = it && it.state && Array.isArray(it.state.chains) ? it.state.chains : null
      if (!chains) continue
      for (const c of chains) {
        for (const n of (c && Array.isArray(c.nodes) ? c.nodes : [])) {
          const patch = n && n.carrier ? mt.migrateCarrierForm(n.carrier) : null
          if (patch) Object.assign(n.carrier, patch)
        }
      }
    }
  } catch (e) { console.warn('[storage] 端到端载波 MODCOD 迁移跳过：' + (e && e.message)) }
  return list
}
// 跨命名空间总览（主窗口「配置管理」页用）：只读，不提供跨库写入
function listAllConfigs() { return CFG_NS.map((ns) => ({ ns, items: listConfigs(ns) })) }
// 同 setSettings 走 mutate：配置库是用户的活儿，被空库整份覆盖等于场景全丢。
// 读不出来时返回 null / false，调用方（IPC → 渲染端）据此提示保存失败，总好过静默清空。
function saveConfig(ns, cfg, options) {
  migrateNs(ns)
  let out = null
  mutate(cfgFile(ns), [], (list, fromBackup) => {
    if (cfg.id) {
      const i = list.findIndex((c) => c.id === cfg.id)
      if (i >= 0) { list[i] = { ...list[i], ...cfg, updatedAt: new Date().toISOString() }; out = list[i]; return list }
    }
    if (options?.updateOnly) {
      if (!fromBackup) out = { gone: true }
      return undefined
    }
    const item = { id: genId(), createdAt: new Date().toISOString(), ...cfg }
    list.unshift(item); out = item; return list
  })
  return out
}
// 自动保存专用（链路预算四窗）：只更新已有配置的 state（可顺带改自动名），【不新建】。
// saveConfig 是 upsert 且会沿用传入的 id —— 删掉当前配置时若还有一次防抖写盘挂着，用它就会以原 id
// 把刚删的配置原样写回来。这里查无此项一律返回 { gone:true }，什么都不写。
// patch：{ state, name?, nameAuto? }；name 只在非空时生效（自动名由渲染端算好传来）。
function updateConfigState(ns, id, patch) {
  migrateNs(ns)
  const p = patch || {}
  let out = null, gone = false
  const r = mutate(cfgFile(ns), [], (list, fromBackup) => {
    const i = list.findIndex((c) => c && c.id === id && c.type !== 'folder')
    // 较旧的备份可能还没有这项。交给独立后备重试，不能误当成用户主动删除。
    if (i < 0) { gone = !fromBackup; return undefined }
    const next = { ...list[i], state: p.state, updatedAt: new Date().toISOString() }
    if (typeof p.name === 'string' && p.name.trim()) next.name = p.name.trim()
    if (typeof p.nameAuto === 'boolean') next.nameAuto = p.nameAuto
    list[i] = next; out = next
    return list
  })
  if (gone) return { ok: false, gone: true }
  if (r === null || !out) return { ok: false, error: '配置库文件与其备份均无法读取，未写入' }
  return { ok: true, updatedAt: out.updatedAt, name: out.name }
}
function deleteConfig(ns, id) {
  migrateNs(ns)
  const ok = mutate(cfgFile(ns), [], (list) => list.filter((c) => c.id !== id)) !== null
  if (ok) dropVersions(ns, [id])
  return ok
}
// 按给定 id 顺序重排本命名空间；未列出的保持原相对序追加在后
function reorderConfigs(ns, ids) {
  migrateNs(ns)
  return mutate(cfgFile(ns), [], (list) => {
    const byId = new Map(list.map((c) => [c.id, c]))
    const ordered = []
    for (const id of (ids || [])) { const c = byId.get(id); if (c) { ordered.push(c); byId.delete(id) } }
    for (const c of list) if (byId.has(c.id)) ordered.push(c)
    return ordered
  }) || listConfigs(ns)
}
// 归一化父级：缺省/null/undefined 一律视作 null（根）
function pid(x) { return x && x.parentId != null ? x.parentId : null }
// 收集某项的全部后代 id（沿 parentId 子树，含该项自身）
function subtreeIds(list, id) {
  const set = new Set([id])
  let grew = true
  while (grew) { grew = false; for (const c of list) { if (c.parentId != null && set.has(c.parentId) && !set.has(c.id)) { set.add(c.id); grew = true } } }
  return set
}
// 锚点式移动配置/文件夹：把 id 项挪到 anchorId 之 before/after（同级），或放入 parentId 文件夹内(position='inside')。
// 单次读-改-写原子落盘；因数组相对序即同级序，紧贴锚点插入即保证顺序正确、其余组不动。
function moveItem(ns, id, parentId, anchorId, position) {
  migrateNs(ns)
  let bail = null
  const next = mutate(cfgFile(ns), [], (list) => {
    const it = list.find((c) => c.id === id)
    if (!it) { bail = list; return undefined }                 // 返回 undefined = 不写盘（见 mutate）
    const anchor = anchorId ? list.find((c) => c.id === anchorId) : null
    const newParent = position === 'inside' ? (parentId != null ? parentId : null) : (anchor ? pid(anchor) : (parentId != null ? parentId : null))
    // 环路兜底：文件夹不能移进它自己的子孙（含自身）
    if (it.type === 'folder' && newParent != null && subtreeIds(list, id).has(newParent)) { bail = list; return undefined }
    const rest = list.filter((c) => c.id !== id)
    it.parentId = newParent
    let insertAt
    if (position !== 'inside' && anchor) {
      const ai = rest.findIndex((c) => c.id === anchorId)
      insertAt = ai < 0 ? rest.length : (position === 'before' ? ai : ai + 1)
    } else {
      // inside / 无锚点：追加到同父组末尾（保持文件夹内新入项排在后面）
      let last = -1
      for (let i = 0; i < rest.length; i++) if (pid(rest[i]) === newParent) last = i
      insertAt = last < 0 ? rest.length : last + 1
    }
    rest.splice(insertAt, 0, it)
    return rest
  })
  return next || bail || listConfigs(ns)
}
// 级联删除文件夹及其全部后代（沿 parentId 子树）；返回被删 id 数组。普通配置传入亦可（等价单删）。
function deleteFolder(ns, id) {
  migrateNs(ns)
  let removed = new Set()
  const next = mutate(cfgFile(ns), [], (list) => {
    removed = subtreeIds(list, id)
    return list.filter((c) => !removed.has(c.id))
  })
  if (next === null) return []
  dropVersions(ns, Array.from(removed))
  return Array.from(removed)
}

// ---- 配置的历史版本（链路预算四窗自动保存的后悔药）----
// 一份配置一个文件 versions/<ns>/<配置 id>.json：[{ id, t, kind, name, meta, hash, state }, …]，新的在前。
//   · 不并进 configs.<ns>.json —— 那份每次自动保存都要整写，历史混在里头就跟着一起重写；
//   · 也不全窗合成一份 —— 30 档 × 几十份配置的场景能到几十 MB，每次留档整写一遍会卡住主进程。
// kind：'open' 打开时 / 'auto' 定时 / 'restore' 还原前。hash 由渲染端按场景指纹算：与最新一档相同就不重复留档。
const VERSION_CAP = 30
// 配置 id 由 genId 生成（[0-9a-z-]）；旧库 / 导入件万一带了别的字符，一律折成 _，不许拼出目录穿越
// 历史版本的命名空间 = 配置列表那几个 + 频率计划（频率计划不进 configs.*.json，但照样按计划 id 留档，口径同链路预算）
const VER_NS = [...CFG_NS, 'freqplan']
function verFile(ns, cfgId) {
  if (!VER_NS.includes(ns)) throw new TypeError(`[storage] 未知的版本命名空间：${ns}`)
  return path.join('versions', ns, String(cfgId).replace(/[^A-Za-z0-9_-]/g, '_') + '.json')
}
function readVersions(ns, cfgId) { const v = read(verFile(ns, cfgId), []); return Array.isArray(v) ? v : [] }
function listVersions(ns, cfgId) {
  return readVersions(ns, cfgId).map((v) => ({ id: v.id, t: v.t, kind: v.kind, name: v.name || '', meta: v.meta || null }))   // 清单不带 state（还原时再取）
}
function getVersion(ns, cfgId, verId) {
  return readVersions(ns, cfgId).find((v) => v.id === verId) || null
}
function addVersion(ns, cfgId, v) {
  if (!cfgId || !v || !v.state) return null
  const f = verFile(ns, cfgId)
  fs.mkdirSync(path.dirname(file(f)), { recursive: true })
  let out = null
  mutate(f, [], (list0) => {
    const list = Array.isArray(list0) ? list0 : []
    if (v.hash && list[0] && list[0].hash === v.hash) { out = list[0]; return undefined }   // 与最新一档相同
    // 离线留档补写时沿用原 id 和时间。重复回执不能再插一份，也不能让已打开的版本清单失效。
    const replay = typeof v.id === 'string' && /^[a-f0-9-]{36}$/.test(v.id) && typeof v.t === 'string' && Number.isFinite(Date.parse(v.t))
    if (replay) {
      const existing = list.find(entry => entry.id === v.id)
      if (existing) { out = existing; return undefined }
    }
    const item = { id: replay ? v.id : genId(), t: replay ? v.t : new Date().toISOString(), kind: String(v.kind || 'auto'), name: String(v.name || ''), meta: v.meta || null, hash: String(v.hash || ''), state: v.state }
    out = item
    return [item, ...list].slice(0, VERSION_CAP)
  })
  return out ? { id: out.id, t: out.t, kind: out.kind } : null
}
// 配置删了，它的历史一并删（连 .bak，不留孤儿）
function dropVersions(ns, ids) {
  for (const id of ids || []) {
    const f = file(verFile(ns, id))
    for (const p of [f, f + '.bak', f + '.tmp', f + '.bak.tmp']) { try { fs.rmSync(p, { force: true }) } catch (e) { /* 删不掉下次再说，不拦删配置 */ } }
  }
}

// ---- 链路预算全局资源库（地球站/卫星/载波，按体制命名空间 geo/ngso/regen/e2e 各一套）----
// 库脱离场景配置全局存放：场景（configs.json 里的 state）只存站址行 + 库条目 id 引用。
function getLibrary(ns, options) {
  return read('library.json', {}, options, all => migrateLibrary((ns && all[ns]) || null))
}
// 读库时的就地迁移（只改内存里这一份，窗口下次存库时落盘；幂等，迁过的条目再读不再变）：
//   载波条目里早先从 v1 内置 MODCOD 表套用进来、之后没手改过的 DVB-S2 / S2X 门限 → ETSI 原表订正值
//   （2026-10-17，判据与边界见 packages/core/utils/modcodTables.js 的 migrateCarrierForm）。迁移出错不挡读库。
function migrateLibrary(lib) {
  if (!lib || !Array.isArray(lib.carrier)) return lib
  try {
    const mt = require('../../packages/core/utils/modcodTables.js')
    for (const c of lib.carrier) {
      const patch = c && c.form ? mt.migrateCarrierForm(c.form) : null
      if (patch) Object.assign(c.form, patch)
    }
  } catch (e) { console.warn('[storage] 载波 MODCOD 迁移跳过：' + (e && e.message)) }
  return lib
}
const LIB_GROUPS = ['es', 'sat', 'carrier']
// 本窗口整库保存时，保留从其他窗口复制进来、尚未加载过的条目。已加载却没提交的就是用户删除的。
function mergeLibrary(old, data, knownIds) {
  if (!isRecord(old) || !isRecord(knownIds) || !isRecord(data)) return data
  const next = { ...data }
  for (const kind of LIB_GROUPS) {
    if (!Array.isArray(old[kind]) || !Array.isArray(knownIds[kind])) continue
    const items = Array.isArray(data[kind]) ? data[kind] : []
    const seen = new Set([...knownIds[kind], ...items.map(item => item?.id)])
    const extra = []
    for (const item of old[kind]) {
      if (!item?.id || seen.has(item.id)) continue
      seen.add(item.id)
      extra.push(item)
    }
    if (extra.length) next[kind] = [...items, ...extra]
  }
  return next
}
function saveLibrary(ns, data, options) {
  if (!ns) return false
  const append = options?.append
  if (append !== undefined && (!LIB_GROUPS.includes(append?.kind) || !isRecord(append.entry) ||
      typeof append.entry.id !== 'string' || !append.entry.id.trim())) return false
  let duplicate = false
  const result = mutate('library.json', {}, (all) => {
    if (!append) return { ...all, [ns]: mergeLibrary(all[ns], data, options?.knownIds) }
    // 跨窗「复制到」只提交单条。读取和追加在同一次同步事务中完成，重试不重复追加。
    const { kind, entry } = append
    const old = all[ns] ?? {}
    const items = old[kind] ?? []
    if (!isRecord(old) || !Array.isArray(items)) return undefined
    if (items.some(item => item?.id === entry.id)) { duplicate = true; return undefined }
    return { ...all, [ns]: { ...old, [kind]: [...items, entry] } }
  })
  return duplicate || result !== null
}

// ---- 应用设置 ----
function getSettings() { return read('settings.json', {}) }
// 走 mutate：读不出来就不写（见 mutate 注释）。这是全库唯一被后台定时器高频调用的写入口
// （activation.js 的时钟锚每 10 分钟一次 + 每次心跳落激活书），也是唯一能在用户毫无察觉时丢数据的。
// 内容不变就不写：激活书轮询每分钟都把同一份激活书再存一遍，原子写（tmp + .bak + rename）次次惊动杀软。
// 判据是「补丁里每个键与现值序列化后相同」——相同则整份写出去也与磁盘上逐字节一样，跳过不改变任何读到的内容
function setSettings(patch) {
  const same = (cur) => !!cur && typeof cur === 'object' && !!patch && typeof patch === 'object' && Object.keys(patch).every((k) => JSON.stringify(patch[k]) === JSON.stringify(cur[k]))
  return mutate('settings.json', {}, (cur) => (same(cur) ? undefined : { ...cur, ...patch })) || getSettings()
}

module.exports = {
  listHistory, addHistory, deleteHistory, clearHistory,
  listConfigs, listAllConfigs, saveConfig, updateConfigState, deleteConfig, reorderConfigs, moveItem, deleteFolder,
  listVersions, getVersion, addVersion, dropVersions,
  getLibrary, saveLibrary,
  getSettings, setSettings,
  _dir: dir
}
