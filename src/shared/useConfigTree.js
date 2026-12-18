// 配置列表树的操作层（五个工作台共用：GEO / NGSO / 再生式 / 端到端 / 雨衰）。
//
// 由来：这套逻辑原本在五个 App 里各抄了一份，于是同一件事有五种成色 ——
// 端到端那份漏了剪贴板与右键菜单、onMove 还把 dragId 原样透传给期待 id 的 IPC（拖拽整个失效），
// 另外三份则一致地缺「剪切文件夹」。收进一处后，改一次五窗同得。
//
// 分工：本模块只管【树本身】（增删改移、剪贴板、焦点、键盘、右键菜单状态）。
// 各窗自己的东西经 opts 注入：场景怎么序列化（serializeState/applyState）、脏态怎么判、
// 离开前怎么问（guardedLeave）、确认框长什么样（askConfirm）。
//
// ★ 存储已按工作台分家（configs.<ns>.json，见 electron/services/storage.js）：
//   listConfigs(ns) 拿到的就是本窗全部条目，不必再按 orbitType 过滤。
//   但配置的 state.orbitType 仍要照写 —— 瀑布表/报表按它分体制，那是另一件事。
import { ref, reactive, computed, shallowRef, nextTick } from 'vue'
import { newCfgName, newFolderName, copyNameOf } from './lbAutoName.js'

// 扁平数组 → 可见行（深度优先，折叠的文件夹不展开其子）。
// ConfigTree.vue 的渲染与这里的键盘导航必须走同一份，否则「↓ 到下一行」会跟眼睛看到的对不上。
export function flattenTree(items, expanded) {
  const list = items || []
  const ids = new Set(list.map((i) => i.id))
  const childrenOf = new Map()
  const roots = []
  for (const it of list) {
    const p = (it.parentId != null && ids.has(it.parentId)) ? it.parentId : null   // 孤儿容错
    if (p == null) roots.push(it)
    else { if (!childrenOf.has(p)) childrenOf.set(p, []); childrenOf.get(p).push(it) }
  }
  const out = []
  const walk = (arr, depth) => {
    for (const it of arr) {
      const kids = childrenOf.get(it.id) || []
      const isFolder = it.type === 'folder'
      out.push({ item: it, depth, isFolder, childCount: kids.length })
      if (isFolder && kids.length && expanded.has(it.id)) walk(kids, depth + 1)
    }
  }
  walk(roots, 0)
  return out
}

export function useConfigTree(opts) {
  const {
    ns,                     // 配置库命名空间：'geo' | 'ngso' | 'regen' | 'e2e' | 'rain'
    orbitType,              // 文件夹项上写的体制标记（过滤已不依赖它，留作回滚兜底与人工辨识）
    api,                    // window.api（浏览器里为 null：全部操作提示「需在桌面客户端中运行」）
    storageKey,             // 展开集的 localStorage 键
    toast = () => {},
    blankState,             // () => state：新建空白配置的内容
    serializeState,         // () => state：把当前工作区存下来
    applyState,             // (state) => void：把配置载入工作区
    setBaseline = () => {}, // () => void：重置脏态基线
    guardedLeave = async () => true,   // 离开已改动配置前的三选一，返回是否放行
    askConfirm = async () => true,     // (msg) => Promise<boolean>
    defaultCfgName = () => newCfgName(),  // 「保存为新配置」的预填名
    // 自动保存模式（链路预算四窗，2026-10-06；见 shared/useConfigAutosave.js）：工作区恒对应一份配置——
    //   · 新建的配置名字随内容（nameAuto：名字由自动保存按窗口的 defaultCfgName 写回）；改过名即钉死，清空名字交还自动命名；
    //   · 删配置先经 askConfirm（连同历史版本一起删，删了找不回）；
    //   · 删掉当前配置（或连它一起删的文件夹）就打开树序上相邻的一份，一份不剩则新建一份空白配置；
    //   · 复制当前配置取工作区现值（列表里那份可能还差最后不到 1 s 的改动）；「创建副本」一步建好并打开。
    // guardedLeave / setBaseline 照旧由窗口注入：自动保存窗口里它们分别是「先把改动写盘」与「以当前内容为已落盘基线」。
    // 雨衰 / 空间态势 / 日凌三窗不开，行为与此前逐字相同。
    autosave = false,
    prepareCopy,                        // 复制当前配置时等站址等异步输入就绪，不触发离开确认
    onNameAuto = () => {}              // (id) => void：某配置交还了自动命名（窗口据此当场重写当前配置的名字）
  } = opts

  const configs = ref([])
  const activeId = ref(null)      // 已载入到工作区的那一份
  const focusId = ref(null)       // 键盘与右键的落点（与 activeId 分离：右键别处不改变工作区）
  const expandedFolders = ref(new Set(JSON.parse(localStorage.getItem(storageKey) || '[]')))
  const editing = reactive({ id: null, name: '' })
  const cfgClip = shallowRef(null)   // { mode:'copy'|'cut', id, name, isFolder, state }；shallowRef 免得 state 被再代理
  const cfgDlg = reactive({ open: false, name: '' })

  const needApi = () => { if (!api) { toast('需在桌面客户端中运行'); return false } return true }
  const itemById = (id) => (id == null ? null : configs.value.find((c) => c.id === id) || null)
  const rows = computed(() => flattenTree(configs.value, expandedFolders.value))

  // —— 展开集 ——
  function persistExpanded() { try { localStorage.setItem(storageKey, JSON.stringify([...expandedFolders.value])) } catch (e) { /* 配额满等忽略 */ } }
  function toggleFolder(f) {
    const s = new Set(expandedFolders.value)
    if (s.has(f.id)) s.delete(f.id); else s.add(f.id)
    expandedFolders.value = s; persistExpanded()
  }
  function expandFolder(id) { if (id == null || expandedFolders.value.has(id)) return; const s = new Set(expandedFolders.value); s.add(id); expandedFolders.value = s; persistExpanded() }
  function expandAll() { expandedFolders.value = new Set(configs.value.filter((c) => c.type === 'folder').map((c) => c.id)); persistExpanded() }
  function collapseAll() { expandedFolders.value = new Set(); persistExpanded() }
  // 剪除已不存在的文件夹 id，防展开集无限膨胀
  function pruneExpanded() {
    const ids = new Set(configs.value.filter((c) => c.type === 'folder').map((c) => c.id))
    let changed = false
    const s = new Set(expandedFolders.value)
    for (const id of [...s]) if (!ids.has(id)) { s.delete(id); changed = true }
    if (changed) { expandedFolders.value = s; persistExpanded() }
  }

  // —— 载入 ——
  async function loadConfigs() {
    // 刷新失败时保留已加载的列表。清空会让当前工作区丢掉自动保存的目标。
    try {
      const items = api ? await api.store.listConfigs(ns) : []
      if (!Array.isArray(items)) throw new Error('配置列表不可用')
      configs.value = items
    } catch (e) { toast('读取配置列表失败：' + errText(e)); return }
    pruneExpanded()
  }
  // selfId：给某一项起名时不跟它自己比（自动命名每次写盘都会重算，不排除自己就会给自己加上「 2」）
  function uniqueCfgName(base, selfId = null) {
    const names = new Set(configs.value.filter((c) => selfId == null || c.id !== selfId).map((c) => c.name))
    if (!names.has(base)) return base
    let i = 2; while (names.has(base + ' ' + i)) i++
    return base + ' ' + i
  }
  function activeName() { const c = itemById(activeId.value); return c ? c.name : '' }

  // —— 选中 / 保存 ——
  function applyConfig(c) { if (!c) return; activeId.value = c.id; focusId.value = c.id; applyState(c.state); setBaseline() }
  async function selectConfig(c) {
    if (!c || c.id === activeId.value) { if (c) focusId.value = c.id; return }
    if (!(await guardedLeave())) return
    applyConfig(c)
  }
  function openSaveDlg() { if (!needApi()) return; cfgDlg.name = defaultCfgName(); cfgDlg.open = true }
  const errText = (e) => (e && e.message) || String(e)
  // IPC 也可能正常返回 null / locked。未拿到配置 id 时不切工作区、不重置基线。
  async function saveItem(payload) {
    try {
      const item = await api.store.saveConfig(ns, payload)
      if (!item?.id) throw new Error(item?.locked ? '软件未激活' : item?.error || '配置未写入')
      return item
    } catch (e) { toast('保存失败：' + errText(e)); return null }
  }
  // 父目录随副本一次存好。主库暂时不可用时，后备里已经有副本，
  // 只调整同级顺序的请求即使失败也不能让它从列表里消失。
  async function saveCopy(payload, anchorId, position) {
    const item = await saveItem(payload)
    if (!item) return null
    if (position) {
      try { await api.store.moveItem(ns, { id: item.id, parentId: payload.parentId, anchorId, position }) }
      catch { /* 沿用创建顺序 */ }
    }
    await loadConfigs()
    return itemById(item.id)
  }
  async function confirmCfgDlg() {
    const name = (cfgDlg.name || '').trim()
    if (!name) { toast('配置名称为空。'); return }
    const item = await saveItem({ name, state: serializeState() })
    if (!item) return
    cfgDlg.open = false
    await loadConfigs()
    activeId.value = item.id; focusId.value = item.id; setBaseline()
    toast('已保存配置：' + name)
  }
  // 当前工作区直接存成一份新配置并接上（不弹对话框；名字缺省走窗口的 defaultCfgName）。带上下文打开窗口时用：
  // 没有归属配置、又不是出厂空白的工作区先这样存一份留底，带来的内容再存成另一份——两份都不丢。返回新项，失败返回 null
  async function saveWorkspaceAs(name) {
    if (!needApi()) return null
    const item = await saveItem({ name: uniqueCfgName(String(name || '').trim() || defaultCfgName()), state: serializeState() })
    if (!item) return null
    await loadConfigs()
    activeId.value = item.id; focusId.value = item.id; setBaseline(); revealItem(item.id)
    return itemById(item.id)
  }
  // 返回是否真的存进去了——关窗守卫要按它决定放不放行
  async function updateConfig() {
    if (!api || !activeId.value) return false
    const c = itemById(activeId.value); if (!c) return false
    if (!(await saveItem({ id: c.id, name: c.name, state: serializeState() }))) return false
    setBaseline(); await loadConfigs(); toast('已保存修改到：' + c.name)
    return true
  }
  async function saveCurrent() { if (!needApi()) return; if (activeId.value) await updateConfig(); else openSaveDlg() }

  // —— 新建 ——
  async function addFolder(parentId = null) {
    if (!needApi()) return
    const item = await saveItem({ type: 'folder', name: uniqueCfgName(newFolderName()), parentId: parentId || null, orbitType })
    if (!item) return
    expandFolder(parentId)
    expandFolder(item.id)
    await loadConfigs()
    focusId.value = item.id; startRename(item)
  }
  async function addBlankConfig(parentId = null, name = '') {
    if (!needApi()) return
    if (!(await guardedLeave())) return
    const state = blankState()
    const item = await saveItem({
      name: name || uniqueCfgName(newCfgName()), ...(autosave ? { nameAuto: !name } : {}), state, parentId: parentId || null
    })
    if (!item) return
    expandFolder(parentId)          // 建在折叠文件夹里时不展开＝新配置当场「消失」
    await loadConfigs()
    activeId.value = item.id; focusId.value = item.id; applyState(state); setBaseline()
    toast('已添加空白配置')
    return item.id
  }

  // —— 自动保存模式：工作区恒对应一份配置 ——
  const allFolderIds = () => new Set(configs.value.filter((c) => c.type === 'folder').map((c) => c.id))
  // 展开某项的全部祖先：打开 / 新建在折叠文件夹里的配置时，树上看得见它
  function revealItem(id) {
    const byId = new Map(configs.value.map((c) => [c.id, c]))
    const s = new Set(expandedFolders.value)
    let changed = false
    let p = byId.get(id) && byId.get(id).parentId
    while (p != null && byId.has(p)) { if (!s.has(p)) { s.add(p); changed = true } p = byId.get(p).parentId }
    if (changed) { expandedFolders.value = s; persistExpanded() }
  }
  // 工作区挂上一份配置：preferId 还在就开它，否则按树序（全展开）开第一份配置；一份都没有就新建一份空白配置
  async function ensureActive(preferId = null) {
    const cur = itemById(activeId.value)
    if (cur && cur.type !== 'folder') return cur
    const order = flattenTree(configs.value, allFolderIds()).map((r) => r.item).filter((x) => x.type !== 'folder')
    const c = (preferId != null && order.find((x) => x.id === preferId)) || order[0] || null
    if (c) { applyConfig(c); revealItem(c.id); return c }
    if (!api) return null
    const state = blankState()
    const item = await saveItem({ name: uniqueCfgName(newCfgName()), ...(autosave ? { nameAuto: true } : {}), state, parentId: null })
    if (!item) return null
    await loadConfigs()
    activeId.value = item.id; focusId.value = item.id; applyState(state); setBaseline()
    return itemById(item.id)
  }
  // 删掉当前配置后接替它的那一份：树序（全展开）里它之后第一份不在被删集合里的配置，没有就往前找
  function successorOf(removed) {
    const order = flattenTree(configs.value, allFolderIds()).map((r) => r.item)
    const i = order.findIndex((x) => x.id === activeId.value)
    const ok = (x) => x && x.type !== 'folder' && !removed.has(x.id)
    for (let k = i + 1; k < order.length; k++) if (ok(order[k])) return order[k].id
    for (let k = i - 1; k >= 0; k--) if (ok(order[k])) return order[k].id
    return null
  }
  // 新建一份配置并打开（副本 / 历史版本另建副本共用）：先把当前配置的改动写盘，落在 anchorId 之后
  async function createAndOpen({ state, name, nameAuto = false, parentId = null, anchorId = null }) {
    if (!needApi() || !state) return null
    const origin = activeId.value
    if (!(await guardedLeave()) || activeId.value !== origin) return null
    // 当前工作区的副本等守卫完成站址、斜距和方向图回填后再取快照。历史版本则直接用传入的那份。
    if (typeof state === 'function') state = state()
    const n = await saveCopy({ name: uniqueCfgName(name || newCfgName()), ...(nameAuto ? { nameAuto: true } : {}), state, parentId }, anchorId, anchorId ? 'after' : null)
    if (n) { applyConfig(n); revealItem(n.id) }
    return n
  }
  // 「创建副本」：紧跟原项之后、打开副本（同 macOS「复制」取代「另存为」）；不动剪贴板。
  // 名字随内容的原项，副本也随内容；钉死名字的原项，副本叫「原名 副本」
  async function duplicateItem(c) {
    if (!c || c.type === 'folder') return
    const state = () => JSON.parse(JSON.stringify(c.id === activeId.value ? serializeState() : c.state))
    const auto = !!c.nameAuto
    const n = await createAndOpen({ state, name: auto ? c.name : copyNameOf(c.name), nameAuto: auto, parentId: c.parentId != null ? c.parentId : null, anchorId: c.id })
    if (n) toast('已创建副本：' + n.name)
  }

  // —— 改名 ——
  function startRename(c) {
    if (!c) return
    editing.id = c.id; editing.name = c.name
    nextTick(() => { const el = document.querySelector('.lb-tree-rename'); if (el) { el.focus(); el.select() } })
  }
  function cancelRename() { editing.id = null }
  async function commitRename() {
    const id = editing.id; if (id == null) return
    const c = itemById(id)
    const nm = (editing.name || '').trim()
    editing.id = null
    // 自动保存模式：名字清空 = 交还自动命名（同资源库条目的口径）
    if (autosave && c && !nm && c.type !== 'folder') {
      if (!c.nameAuto && await saveItem({ id: c.id, nameAuto: true })) {
        await loadConfigs(); onNameAuto(c.id); toast('已恢复自动命名')
      }
      return
    }
    // 只传 { id, name }：saveConfig 做 merge，既不动 state/parentId，又对文件夹（无 state）通用，且规避 Proxy 克隆报错。
    // 名字随内容的配置一经改名即钉死（nameAuto 置 false）
    if (c && nm && nm !== c.name && await saveItem({ id: c.id, name: nm, ...(c.nameAuto ? { nameAuto: false } : {}) })) {
      await loadConfigs(); toast('已改名：' + nm)
    }
  }

  // —— 删除 ——
  function forgetIds(removed) {
    const rset = removed instanceof Set ? removed : new Set(removed)
    if (activeId.value && rset.has(activeId.value)) { activeId.value = null; setBaseline() }
    if (focusId.value && rset.has(focusId.value)) focusId.value = null
    if (cfgClip.value && rset.has(cfgClip.value.id)) cfgClip.value = null
    if (rset.size) { const s = new Set(expandedFolders.value); for (const id of rset) s.delete(id); expandedFolders.value = s; persistExpanded() }
  }
  async function removeConfig(id) {
    if (!api || id == null) return
    // 自动保存模式先确认（行尾 ×、右键「删除」、Delete 键三条路都经这里）：删配置连它的历史版本一起删
    // （storage.deleteConfig → dropVersions），删的若是当前配置工作区还会当场换成相邻那一份——误点一下就整份找不回。
    // 确认框与删文件夹同一个（窗口注入的 askConfirm）。不开自动保存的窗口删了工作区内容还在、可重新保存，照旧直接删。
    if (autosave) {
      const c = itemById(id)
      if (!(await askConfirm(`删除配置「${c ? c.name : ''}」？其历史版本一并删除。`))) return
    }
    const next = (autosave && id === activeId.value) ? successorOf(new Set([id])) : null
    await api.store.deleteConfig(ns, id)
    forgetIds([id])
    await loadConfigs()
    if (autosave && activeId.value == null) await ensureActive(next)
  }
  // 级联删子项：非空先确认，并清掉受影响的 activeId / focus / 剪贴板 / 展开态
  async function removeFolder(folder) {
    if (!api || !folder) return
    const hasChildren = configs.value.some((c) => c.parentId === folder.id)
    if (hasChildren && !(await askConfirm(`删除文件夹「${folder.name}」及其中全部子项？此操作不可撤销。`))) return
    const sub = descendantsOf(folder.id)
    const next = (autosave && activeId.value != null && sub.has(activeId.value)) ? successorOf(sub) : null
    const removed = (await api.store.deleteFolder(ns, folder.id)) || [folder.id]
    forgetIds(removed)
    await loadConfigs()
    toast('已删除文件夹：' + folder.name)
    if (autosave && activeId.value == null) await ensureActive(next)
  }
  function onDeleteItem(item) { if (!item) return; if (item.type === 'folder') removeFolder(item); else removeConfig(item.id) }

  // —— 移动（拖拽 / 粘贴 / 移到根）——
  // 纯元数据操作，不载入、不走 guardedLeave（parentId 不入指纹，脏态与 baseline 不受影响）
  async function moveItem(id, parentId, anchorId, position) {
    if (!api || id == null) return
    await api.store.moveItem(ns, { id, parentId, anchorId, position })
    if (position === 'inside' && parentId) expandFolder(parentId)
    await loadConfigs()
  }
  // ★ ConfigTree emit 的是 dragId，IPC 那头解构的是 id —— 名字对不上就静默不动（端到端曾整条拖拽失效）
  async function onMove(payload) {
    if (!payload || !payload.dragId) return
    await moveItem(payload.dragId, payload.parentId, payload.anchorId, payload.position)
  }
  async function moveToRoot(item) {
    if (!item || item.parentId == null) return
    await moveItem(item.id, null, null, 'inside')
    toast('已移到根目录：' + item.name)
  }

  // —— 剪贴板 ——
  // 复制只对配置：文件夹要连整棵子树一起克隆，那是另一件事（且 state 深拷对文件夹无意义）。
  // 剪切两者皆可：它本质是 moveItem，根本不碰 state —— 早先把文件夹一并挡在门外，
  // 于是「把一个文件夹归到另一个文件夹下」只剩拖拽一条路，列表一长就等于做不到。
  function copyItem(c) {
    if (!c) return
    if (c.type === 'folder') { toast('文件夹仅能剪切，不能复制'); return }
    // 自动保存模式下复制当前配置取工作区现值：列表里那份可能还差最后不到 1 s 的改动
    const current = autosave && c.id === activeId.value
    const clip = { mode: 'copy', id: c.id, name: c.name, isFolder: false, nameAuto: !!(autosave && c.nameAuto), state: null }
    cfgClip.value = clip
    async function capture() {
      try {
        if (current && prepareCopy && !(await prepareCopy())) return
        if (cfgClip.value !== clip || (current && c.id !== activeId.value)) return
        clip.state = JSON.parse(JSON.stringify(current ? serializeState() : c.state))
        toast('已复制：' + c.name)
      } catch (e) { toast('复制失败：' + errText(e)) }
      finally { if (!clip.state && cfgClip.value === clip) cfgClip.value = null }
    }
    clip.ready = capture()
    return clip.ready
  }
  function cutItem(c) {
    if (!c) return
    cfgClip.value = { mode: 'cut', id: c.id, name: c.name, isFolder: c.type === 'folder', state: null }
    toast('已剪切：' + c.name + '（粘贴以换位置）')
  }
  // 复制=生成副本；剪切=移动原项。into=true 且目标是文件夹 → 放入其内；否则放到目标之后；无目标=根末尾。
  async function pasteConfig(targetId, into = false) {
    const clip = cfgClip.value
    if (!clip || !needApi()) return
    if (clip.mode === 'copy') {
      // Ctrl+C 后立即 Ctrl+V 时可能仍在查站址。后来的复制或剪切优先。
      await clip.ready
      if (clip !== cfgClip.value || !clip.state) return
    }
    const target = clip.mode === 'cut' && targetId === clip.id ? null : itemById(targetId)
    // 剪切文件夹时：落点在自己子树内即成环，storage 那头有兜底，这里先挡下来给个说法
    if (clip.mode === 'cut' && clip.isFolder && target && descendantsOf(clip.id).has(target.id)) {
      toast('不能把文件夹移进它自己的子级'); return
    }
    const inside = into && target?.type === 'folder'
    const parentId = inside ? target.id : target?.parentId ?? null
    const anchorId = inside ? null : target?.id ?? null
    const position = anchorId ? 'after' : 'inside'
    if (clip.mode === 'copy') {
      const item = await saveCopy({
        name: uniqueCfgName(clip.nameAuto ? clip.name : copyNameOf(clip.name)),
        ...(clip.nameAuto ? { nameAuto: true } : {}),
        state: JSON.parse(JSON.stringify(clip.state)), parentId
      }, anchorId, position)
      if (!item) return
      if (inside) expandFolder(parentId)
      focusId.value = item.id
    } else {
      await moveItem(clip.id, parentId, anchorId, position)
      if (cfgClip.value === clip) cfgClip.value = null
      focusId.value = clip.id
    }
    toast('已粘贴')
  }
  function descendantsOf(id) {
    const set = new Set([id])
    let grew = true
    while (grew) { grew = false; for (const it of configs.value) { if (it.parentId != null && set.has(it.parentId) && !set.has(it.id)) { set.add(it.id); grew = true } } }
    return set
  }
  // 粘贴的默认落点＝焦点项：焦点是文件夹就进去，是配置就排在它后面，什么都没选则落根末尾。
  // （早先键盘 Ctrl+V 固定粘到 activeId 旁边，与刚右键的那一项对不上号。）
  function pasteAtFocus() {
    const f = itemById(focusId.value)
    return pasteConfig(f ? f.id : null, !!(f && f.type === 'folder'))
  }

  // —— 右键菜单（位置修正在 ConfigTreeMenu 组件里做）——
  const ctxMenu = reactive({ open: false, x: 0, y: 0, id: null })
  const ctxItem = computed(() => itemById(ctxMenu.id))
  const ctxIsFolder = computed(() => !!(ctxItem.value && ctxItem.value.type === 'folder'))
  function openCtx(e, c) {
    e.preventDefault()
    ctxMenu.id = c ? c.id : null
    focusId.value = c ? c.id : null     // 右键即高亮：菜单弹出来时看得见在对哪一行操作
    ctxMenu.x = e.clientX; ctxMenu.y = e.clientY
    ctxMenu.open = true
  }
  function closeCtx() { ctxMenu.open = false }
  function ctxDo(fn) { ctxMenu.open = false; fn() }

  // —— 键盘 ——
  // 落点一律是 focusId。输入框/改名中一律放行给原生行为。
  function onCfgKey(e) {
    if (editing.id != null) return
    const t = e.target && e.target.tagName
    if (t === 'INPUT' || t === 'SELECT' || t === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return
    const cur = itemById(focusId.value)
    const list = rows.value

    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase()
      if (k === 'c') { if (cur) { copyItem(cur); e.preventDefault() } }
      else if (k === 'x') { if (cur) { cutItem(cur); e.preventDefault() } }
      else if (k === 'v') { if (cfgClip.value) { pasteAtFocus(); e.preventDefault() } }
      return
    }
    const idx = list.findIndex((r) => cur && r.item.id === cur.id)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!list.length) return
      const next = idx < 0 ? 0 : Math.min(list.length - 1, Math.max(0, idx + (e.key === 'ArrowDown' ? 1 : -1)))
      focusId.value = list[next].item.id
      e.preventDefault()
    } else if (e.key === 'ArrowRight') {
      if (cur && cur.type === 'folder' && !expandedFolders.value.has(cur.id)) { toggleFolder(cur); e.preventDefault() }
    } else if (e.key === 'ArrowLeft') {
      if (!cur) return
      if (cur.type === 'folder' && expandedFolders.value.has(cur.id)) toggleFolder(cur)
      else if (cur.parentId != null) focusId.value = cur.parentId    // 已折叠/非文件夹 → 跳到父级
      e.preventDefault()
    } else if (e.key === 'Enter') {
      if (cur && cur.type !== 'folder') { selectConfig(cur); e.preventDefault() }
      else if (cur) { toggleFolder(cur); e.preventDefault() }
    } else if (e.key === 'F2') {
      if (cur) { startRename(cur); e.preventDefault() }
    } else if (e.key === 'Delete') {
      if (cur) { onDeleteItem(cur); e.preventDefault() }
    }
  }

  return {
    // 状态
    configs, activeId, focusId, expandedFolders, editing, cfgClip, cfgDlg, ctxMenu, rows,
    // 载入 / 保存
    loadConfigs, uniqueCfgName, activeName, itemById,
    applyConfig, selectConfig, openSaveDlg, confirmCfgDlg, updateConfig, saveCurrent, saveWorkspaceAs,
    // 自动保存模式
    ensureActive, revealItem, createAndOpen, duplicateItem,
    // 树结构
    toggleFolder, expandFolder, expandAll, collapseAll, persistExpanded, pruneExpanded,
    addFolder, addBlankConfig, removeConfig, removeFolder, onDeleteItem, onMove, moveToRoot,
    startRename, commitRename, cancelRename,
    // 剪贴板
    copyItem, cutItem, pasteConfig, pasteAtFocus,
    // 右键 / 键盘
    ctxItem, ctxIsFolder, openCtx, closeCtx, ctxDo, onCfgKey
  }
}
