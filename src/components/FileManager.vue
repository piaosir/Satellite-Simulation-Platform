<script setup>
import { ref, shallowRef, computed, onMounted, onBeforeUnmount, nextTick, watch, defineAsyncComponent } from 'vue'
import { askConfirm, confirmState, answerConfirm } from '../shared/ui/useConfirm.js'
import { fileBridge, bumpLibrary, bumpCustomSats, bumpOmmReplaced } from '../stores/fileBridge'
import { readCustomConstellationSummary, customConstellationsToOmmRecords, renameCustomConstellation } from '../viz/constellation/useCustomConstellations.js'
import { parseGxt, metaFromName } from '../viz/gxt/parse.js'
import { batchLibraryName, gxtBatchItems } from '../viz/gxt/batchImport.js'
import { parseGxtJson, isGxtJsonText } from '../viz/gxt/json.js'
import { parseKmlBeams } from '../viz/kml/parse.js'
import { loadSatNodes } from '../shared/freqPlanSats.js'
import { fmtGeoSlot } from '../shared/orbitClass.js'
import { serializeGxt } from '../viz/gxt/serialize.js'
import { serializeKml } from '../viz/kml/serialize.js'
import { unzipSync } from 'fflate'   // KMZ：包内的 doc.kml
import { grdToStkAzEl } from '../viz/grd/stkPattern.js'
import { grdToAcp4, grdToEutelsat } from '../viz/grd/patFormats.js'
import { repackGrdCommonGridParts } from '../viz/grd/synth.js'
import { isAnalyticText, parseRecord as parseAnRecord, toGrdText as anToGrdText } from '../viz/grd/gaussStk.js'
import { displaySatName } from '../viz/satName.js'
import { logMsg } from '../stores/log'
import { errText } from '../shared/errText.js'
import Icon from './Icon.vue'
import ExcelGrid from './ExcelGrid.vue'
import MiniSendDialog from './MiniSendDialog.vue'
import EphemImportDialog from './EphemImportDialog.vue'
import EphemExportDialog from './EphemExportDialog.vue'
// 可编程波束地图：对话框连同 Monaco 编辑器 / 脚本引擎只在打开时才拉取
const BeamScriptDialog = defineAsyncComponent(() => import('./BeamScriptDialog.vue'))
// 可编程导入（私有格式 / 第三方格式交给用户脚本解析）：同样按需拉取
const BeamImportDialog = defineAsyncComponent(() => import('./BeamImportDialog.vue'))
import { ensureSearchPool } from '../ngso/satSearchPool.js'
import { clock } from '../stores/simClock'
import { byLang, curLang } from '../shared/i18n/lang.js'
import { buildBeamMap } from '../shared/beamScript/model.js'
import { libraryBeamMapRaw } from '../shared/beamScript/coverageLib.js'
import { fpMiniItem } from '../shared/fpMiniExport.js'
import { useGridSelect } from '../viz/grd/useGridSelect.js'
import { exportSheets, importWorkbook } from '../shared/gridXlsx.js'
import { MODCOD_COLS, modcodGridCols, cellText as mcCellText, cellTip as mcCellTip, cellClass as mcCellClass, cellEditable as mcCellEditable,
  setCell, emptyRow, modcodSheets, modcodSheetNames, modcodFileName, standardsFromSheets, rejectedModulations } from '../shared/modcodTable.js'
import { MOD_FAMILIES, ordersOf, isValidOrderFor, composeModulation, parseModulation, modFactorOf } from '../shared/carrierRate.js'

const emit = defineEmits(['close'])
// tab：打开时停在哪一页。顶部搜索框「文件管理 ▸ 天线方向图」一类的定位入口显式传入；
// 不传（菜单 / 活动栏的「文件管理…」）则回到上次关掉时停的那一页 —— 这个对话框的常见用法是
// 反复回来改同一张表，每次都从轨道星历页重新点起是纯体力活。记在 localStorage（视图态，不入存档）。
const props = defineProps({ tab: { type: String, default: '' } })
const api = typeof window !== 'undefined' ? window.api : null
const TABS = ['omm', 'grd', 'freqplan', 'modcod', 'gxt']
const TAB_KEY = 'fileManager/tab'
const readPref = (k) => { try { return localStorage.getItem(k) || '' } catch { return '' } }
const writePref = (k, v) => { try { localStorage.setItem(k, String(v == null ? '' : v)) } catch { /* ignore */ } }
const tab = ref(TABS.includes(props.tab) ? props.tab : (TABS.includes(readPref(TAB_KEY)) ? readPref(TAB_KEY) : 'omm'))
watch(tab, (t) => writePref(TAB_KEY, t))
const msg = ref('')
// 导出回执：本条提示对应的已写出文件（页脚附「打开 · 在文件夹中显示」，口径同计算窗 NoticeLine：带文件的停 8 s）。
// 打开 / 显示走主进程白名单（只认本会话写过的文件）；旧主进程没有 api.files 时链接不出现。
const msgFile = ref('')
const hasFilesApi = !!(api && api.files)
let _msgT = null
// 面板内瞬时提示 + 落底部日志窗格（两者共用同一份文案，覆盖本文件全部 30 处导入/导出/删除反馈，无需逐处补记）
function flash(t, file) {
  clearTimeout(_msgT)
  msg.value = t; msgFile.value = file || ''
  logMsg(`文件管理：${t}`, /失败/.test(t) ? 'warn' : 'info')
  _msgT = setTimeout(() => { msg.value = ''; msgFile.value = '' }, file ? 8000 : 4000)
}
// 主进程保存处理器回的实际写入路径：path / paths（多文件取第一个），兼容旧字段 filePath
const outPath = (r) => (r && (r.path || (Array.isArray(r.paths) && r.paths[0]) || r.filePath)) || ''
// 导出成功的统一回执：「<前缀>：<路径>」+ 打开 / 在文件夹中显示
function flashSaved(r, head) { const p = outPath(r); flash((head || '已导出：') + p, p) }
function openOut() { const f = api && api.files; if (f && f.open && msgFile.value) Promise.resolve(f.open(msgFile.value)).catch(() => {}) }
function revealOut() { const f = api && api.files; if (f && f.reveal && msgFile.value) Promise.resolve(f.reveal(msgFile.value)).catch(() => {}) }

// 确认框：全平台一份（shared/ui/useConfirm.js，主窗 App.vue 挂 ConfirmDialog）。Esc 仍由本窗口的捕获阶段 onKey 先收、按「取消」了结
const ask = askConfirm

// latin1 字符串 → 原始字节（保真导出 GRD/GXT 二进制原文）
// ★ 不许写成 Uint8Array.from(s, fn)：带 mapfn 的 %TypedArray%.from 对可迭代源先走 IterableToList，
//   把整份字符串物化成【逐字符一个元素】的 JSArray；243 MB 的真实方向图 → 2.4 亿元素的 FixedArray，
//   渲染进程当场 FATAL「invalid array length」白屏（复现过）。逐字符写入没有中间数组。
const toBytes = (s) => {
  const str = String(s == null ? '' : s)
  const u = new Uint8Array(str.length)
  for (let i = 0; i < str.length; i++) u[i] = str.charCodeAt(i) & 0xff
  return u
}
function fmtTime(iso) {
  if (!iso) return '—'
  const d = new Date(iso); if (isNaN(d)) return '—'
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/* ===================== ① 星历 / OMM ===================== */
const OMM_LABELS = {
  starlink: 'Starlink', oneweb: 'OneWeb', kuiper: 'Kuiper', gps: 'GPS', beidou: '北斗',
  galileo: 'Galileo', qianfan: '千帆星座', guowang: '中国星网', geo: 'GEO 静止轨道',
  glonass: 'GLONASS', o3b: 'O3b', iridium: '铱星 Iridium', globalstar: 'Globalstar',
  stations: '空间站', planet: 'Planet', spire: 'Spire', active: '全部活跃卫星',
  gnss: 'GNSS 导航卫星', weather: '气象卫星', 'earth-resources': '地球资源观测卫星',
  sar: '合成孔径雷达（SAR）', science: '空间与地球科学卫星', amateur: '业余无线电卫星'
}
// 格式显示名（解析/序列化在主进程 core/utils/ommFormats.js 与 ephemFormats.js，这里只要标签）
const EPH_FMT = {
  'omm-csv': 'OMM CSV', 'omm-json': 'OMM JSON', 'omm-kvn': 'OMM KVN', 'omm-xml': 'OMM XML', tle: 'TLE', '3le': '3LE',
  'stk-e': 'STK .e', 'ccsds-oem-kvn': 'CCSDS OEM', 'ccsds-oem-xml': 'CCSDS OEM', sp3: 'SP3', 'cs-eph': '中国卫通 .eph', yuma: 'GPS 年历', sem: 'GPS 年历'
}
const ommRows = ref([])
const ommBusy = ref('')
// omm:list 回的是两类：17 个星座组（无 kind）与卫星编目 SATCAT（kind:'satcat'）——后者不是星座组，
// 走同一条取数链路但列在独立一节里（空间态势报告吃它，星座页不用）。
const satcatRow = ref(null)
async function loadOmm() {
  try {
    const all = api?.omm?.list ? await api.omm.list() : []
    ommRows.value = all.filter((r) => r.kind !== 'satcat')
    satcatRow.value = all.find((r) => r.kind === 'satcat') || null
  } catch { ommRows.value = []; satcatRow.value = null }
}
// 该组是否有可用数据（用户缓存或内置快照）；兼容旧主进程仅返回 exists 的情形。
const ommAvail = (row) => row.source ? row.source !== 'none' : !!row.exists
// 状态徽标：已缓存（用户联网下载）/ 内置（软件自带兜底快照）/ 未下载。
const ommStatus = (row) => (row.source === 'cache' || (!row.source && row.exists)) ? '已缓存' : (row.source === 'bundled' ? '内置' : '未下载')
async function importOmm(row) {
  if (!api?.omm?.import) return
  ommBusy.value = row.key
  try {
    const r = await api.omm.import(row.key)
    if (r && r.canceled) return
    if (r && r.ok) {
      // 编目是「空间目标」不是「卫星」：碎片与火箭体占大半，量词跟着换
      const isCat = row.kind === 'satcat'
      flash(`已替换「${isCat ? 'CelesTrak SATCAT' : (OMM_LABELS[row.key] || row.key)}」：${r.count} ${isCat ? '条编目' : '颗卫星'}`)
      bumpOmmReplaced(row.key)   // 星座页按新数据重载该组（及全部 / 其他并集、全量池、编目索引），不必重启
      await loadOmm()
    }
    else flash('导入失败：' + ((r && r.error) || '未知错误'))
  } finally { ommBusy.value = '' }
}
async function exportOmm(row) {
  if (!api?.omm?.export) return
  const r = await api.omm.export(row.key, 'omm-csv')
  if (r && r.canceled) return
  if (r && r.ok) flashSaved(r)
  else flash('导出失败：' + ((r && r.error) || '未知错误'))
}

/* ---- 自定义卫星（逐条配置：各自导入/导出/删除，无全局合并）----
   两类条目、与「星座地图 3D」星座列表同源：
   ① 自建星座（Walker，localStorage）——历元=场景历元；只读镜像(在「星座3D」增删)，可逐座导出星历；
   ② 导入组（每个导入的 OMM/TLE 文件 = 一组，主进程 custom.json）——历元=文件内；可逐组导出/删除。
   两类都并入链路预算搜索池；但地图「自定义卫星」分组只含 ②（导入库），① 在星座列表下方「自定义星座」
   区独立显隐（该分组只读 omm.customCsv，自建星座不在其中）。 */
const customGroups = ref([])        // 导入组 [{ id, name, importedAt, format, count, sats:[...] }]
const customConsts = ref([])        // 自建星座概览 [{ id, name, incl, count, color }]
const customBusy = ref(false)
const hasCustomAny = computed(() => customGroups.value.length > 0 || customConsts.value.length > 0)
// r.error = 库文件与备份都解析不出来（此时组列表为空，但那不是「库是空的」，主进程也会拒绝写入）
async function loadCustomGroups() { try { const r = api?.omm?.customList ? await api.omm.customList() : null; customGroups.value = (r && r.groups) || []; if (r && r.error) flash(r.error) } catch { customGroups.value = [] } }
function loadCustomConsts() { try { customConsts.value = readCustomConstellationSummary() } catch { customConsts.value = [] } }
// 汇总导入结果 → 一句反馈
function summarizeImport(r) {
  const parts = []
  if (r.groups) parts.push(`${r.groups} 组 / ${r.sats} 颗`)
  if (r.replaced) parts.push(`替换 ${r.replaced}`)
  if (r.invalid) parts.push(`无效 ${r.invalid}`)
  let msg = parts.length ? parts.join(' · ') : '无变化'
  const errs = (r.errors || []).filter(Boolean)
  const warns = (r.warnings || []).filter(Boolean)
  if (warns.length) msg += `；${warns.length} 条告警`
  if (errs.length) msg += `；${errs.length} 条失败：${errs[0]}${errs.length > 1 ? ' …' : ''}`
  return msg
}
// 导入：先预览（主进程按字节读、认编码、解析、逐星找「已有卫星」候选）；有点序列星（要选新建 / 对应已有卫星）或
// 有报错告警时弹导入对话框，纯平均根数且干净的文件一步落库（与星座 3D 页同一套口径）
const fmImport = ref(null)   // { previews, mode }
async function importCustom() {
  if (!api?.omm?.importPick) return
  customBusy.value = true
  try {
    const r = await api.omm.importPick()
    if (!r || r.canceled) return
    const list = (r.previews || []).filter(Boolean)
    if (!list.length) return
    if (list.some((p) => !p.ok || p.kind === 'ephem' || (p.warnings && p.warnings.length) || (p.errors && p.errors.length))) { fmImport.value = { previews: list, mode: 'import' }; return }
    await commitImport(list.map((p) => ({ token: p.token, name: p.name, label: p.fileName, binds: [] })))
  } finally { customBusy.value = false }
}
async function commitImport(list) {
  fmImport.value = null
  let r
  try { r = await api.omm.importCommit(list) } catch (e) { flash('导入失败：' + ((e && e.message) || e)); return }
  if (r && r.groups) { flash('导入星历：' + summarizeImport(r)); await loadCustomGroups(); bumpCustomSats() }
  else flash('导入失败：' + ((r && r.errors && r.errors[0]) || '未知错误'))
}
function cancelImport() {
  const p = fmImport.value
  fmImport.value = null
  const tokens = p ? p.previews.map((x) => x.token).filter((t) => t && t[0] === 'p') : []
  if (tokens.length && api?.omm?.importCancel) api.omm.importCancel(tokens)
}
// 改「对应已有卫星」（已导入的点序列组）
async function rebindGroup(g) {
  if (!api?.omm?.rebindPreview) return
  const pv = await api.omm.rebindPreview(g.id)
  if (!pv || !pv.ok) { flash((pv && pv.error) || '读取失败'); return }
  fmImport.value = { previews: [pv], mode: 'rebind' }
}
async function commitRebind(list) {
  const p = fmImport.value
  fmImport.value = null
  let n = 0
  for (const c of (list || [])) {
    const pv = p && p.previews.find((x) => x.token === c.token)
    if (!pv) continue
    for (let i = 0; i < pv.sats.length; i++) {
      const want = (c.binds && c.binds[i]) || null, cur = pv.sats[i].bind || null
      if ((want ? String(want.noradId) : '') === (cur ? String(cur.noradId) : '')) continue
      const r = await api.omm.ephemRebind(pv.groupId, pv.sats[i].key, want)
      if (r && r.ok) n++
      else flash(byLang('对应失败：', 'Mapping failed: ') + ((r && r.error) || byLang('未知错误', 'Unknown error')))
    }
  }
  if (n) { flash(`已更新 ${n} 颗的对应关系`); await loadCustomGroups(); bumpCustomSats() }
}
// 导入对话框「其它卫星…」：共享候选池（编目 + 自定义库 + 导入点序列星；不含自定义星座合成星）
async function searchSats(q) {
  const kw = String(q || '').trim().toLowerCase()
  if (!kw) return []
  let pool = null
  try { pool = await ensureSearchPool() } catch { pool = null }
  const out = [], seen = new Set()
  for (const r of ((pool && pool.all) || [])) {
    if (r.orbitType === 'elements') continue
    const id = String(r.noradId)
    if (seen.has(id)) continue
    if (!(String(r.name || '').toLowerCase().includes(kw) || id.startsWith(kw))) continue
    seen.add(id); out.push({ noradId: id, name: r.name, groupLabel: r.groupLabel || '' })
    if (out.length >= 30) break
  }
  return out
}
async function removeCustomGroup(g) {
  if (!(await ask(`删除导入组「${g.name}」（${g.count} 颗）？`))) return
  await api.omm.customRemove(g.id); await loadCustomGroups(); bumpCustomSats()
  flash(`已删除导入组「${g.name}」`)
}
// 导出：与星座 3D 页同一个对话框（任一格式；整组同格式、原始采样、全时段时逐字节吐导入原文）
const fmExport = ref(null)   // EphemExportDialog 的入参
const OMM_FIELDS = ['name', 'noradId', 'objectId', 'epoch', 'meanMotion', 'ecc', 'incl', 'raan', 'argp', 'ma', 'bstar', 'mdot', 'mddot']
function plainOmm(o) {
  const r = {}
  for (const k of OMM_FIELDS) if (o[k] != null) r[k] = typeof o[k] === 'number' ? o[k] : String(o[k])
  if (o.f && typeof o.f === 'object') r.f = { ...o.f }
  return r
}
function exportDefaults(nativeFrame) {
  const rg = clock.range
  const now = Math.floor(Number(clock.tMs || Date.now()) / 60000) * 60000
  const tl = rg && rg.stopMs > rg.startMs ? { timelineFromMs: rg.startMs, timelineToMs: rg.stopMs } : {}
  return Object.assign({ fromMs: tl.timelineFromMs != null ? tl.timelineFromMs : now, toMs: tl.timelineToMs != null ? tl.timelineToMs : now + 86400000, stepS: 60, nativeFrame: nativeFrame || '' }, tl)
}
// 逐组导出（导入组：文件历元；点序列按原始采样）
async function exportGroup(g) {
  let items = []
  if (g.kind === 'ephem') items = (g.sats || []).map((s) => ({ t: 'ephem', groupId: g.id, key: String(s.key), name: s.name, noradId: String(s.noradId) }))
  else {
    let recs = []
    try { recs = (await api.omm.customGroupRecords(g.id)) || [] } catch { recs = [] }
    items = recs.map((x) => ({ t: 'gp', rec: plainOmm(x), src: 'ci:' + g.id, name: x.name, noradId: String(x.noradId) }))
  }
  if (!items.length) { flash('该组无可导出的卫星'); return }
  const fr = g.kind === 'ephem' && g.sats && g.sats.length && g.sats.every((s) => s.frame === g.sats[0].frame) ? g.sats[0].frame : ''
  fmExport.value = { title: g.name, items, group: { kind: 'import', id: g.id, hidden: [] }, sourceFormat: g.format === 'sp3' ? '' : g.format, defaults: exportDefaults(fr) }
}
// 逐座导出（自建星座：场景历元，展开为 OMM 记录）
function exportConstellation(c) {
  let recs = []
  try { recs = customConstellationsToOmmRecords(c.id) } catch { recs = [] }
  if (!recs.length) { flash('该星座无可导出的卫星'); return }
  fmExport.value = { title: c.name, items: recs.map((x) => ({ t: 'gp', rec: plainOmm(x), src: 'cc_' + c.id, name: x.name, noradId: String(x.noradId) })), group: null, sourceFormat: '', defaults: exportDefaults('') }
}
function onExportDone(r) {
  if (!r) return
  if (r.ok) flash(`已导出 ${r.written} 颗：` + (r.files || []).map((f) => f.path).join('；'), outPath(r) || ((r.files || [])[0] || {}).path || '')
  else flash('导出失败：' + (r.error || '未知错误'))
}
// 导入组读数：颗数 · 格式 · 导入时间；点序列组另报对应到了哪颗已有卫星
const fmtGroupMeta = (g) => {
  const b = g.kind === 'ephem' ? (g.sats || []).filter((s) => s.bind) : []
  const tail = !b.length ? '' : (b.length === 1 ? ` · → ${b[0].bind.name || b[0].bind.noradId}` : ` · → ${b.length}`)
  return `${g.count} 颗 · ${EPH_FMT[g.format] || g.formatLabel || 'OMM'} · ${fmtTime(g.importedAt)}${tail}`
}

// —— 选中行 + 改名（与 Windows 资源管理器 / VS Code 同口径）——
// 单击行 = 选中；行尾 ✎ 或选中后按 F2 = 改名；改名框 Enter 提交、Esc 取消、失焦提交。
// 名字本身不再「一点就进改名」：单击是最常见的误触手势，点一下想选中却掉进编辑框。
// 行键同时作选中键与改名键：'k:'+自建星座id / 'g:'+导入组id / 'a:'+folder|天线名 / 'f:'+频率计划id / 'x:'+库键|folder|天线名（只选不改名）
const sel = ref('')
const ren = ref('')          // 正在改名的行键（同上）
const renVal = ref('')
let renOrig = ''
let renEl = null
const setRenEl = (el) => { if (el) renEl = el }   // 只收挂载：换行改名时旧框的卸载（传 null）可能排在新框挂载之后
function startRen(key, name) {
  ren.value = key; renVal.value = String(name == null ? '' : name); renOrig = renVal.value; sel.value = key
  nextTick(() => { try { if (renEl && renEl.isConnected) { renEl.focus(); renEl.select() } } catch { /* ignore */ } })
}
function cancelRen() { ren.value = '' }
// how：'enter' | 'blur'。名字为空 / 未改 → 原样退出。天线重名：回车留在框里重输，失焦则放弃本次改名。
async function commitRen(how) {
  const key = ren.value, name = renVal.value.trim()
  if (!key) return
  if (!name || name === renOrig) { ren.value = ''; return }
  const kind = key[0], id = key.slice(2)
  if (kind === 'a') {
    const hit = grdAntOfKey(id)
    if (!hit) { ren.value = ''; return }
    if (fileBridge.grd.renameAntenna(hit.sat.folder, hit.ant.name, name) === false) {
      flash('天线名为空或与同星其他天线重名')
      if (how === 'blur') ren.value = ''
      return
    }
    ren.value = ''; sel.value = 'a:' + hit.sat.folder + '|' + name
    grdRedraw(); return
  }
  ren.value = ''   // 先收起：下面是异步改名，期间再来一次失焦不能重复提交
  if (kind === 'k') {          // 自建星座：优先走活实例（失效缓存+重渲染），否则回退改 localStorage
    const cc = fileBridge.customConst
    if (cc && cc.update) cc.update(id, { name }); else renameCustomConstellation(id, name)
    loadCustomConsts(); bumpCustomSats()
  } else if (kind === 'g') {   // 导入组
    const r = await api.omm.customRename(id, name)
    if (!(r && r.ok)) { flash('改名失败：' + ((r && r.error) || '未知')); return }
    await loadCustomGroups(); bumpCustomSats()
  } else if (kind === 'f') {   // 频率计划
    await api.freqPlan.rename(id, name)
    await loadFreqPlans()
  } else return
  flash('已改名为「' + name + '」')
}
function onRenKey(e) {
  if (e.isComposing) return
  if (e.key === 'Enter') { e.preventDefault(); commitRen('enter') }
  else if (e.key === 'Escape') { e.preventDefault(); cancelRen() }
  e.stopPropagation()   // 这儿是打字：不冒到背后页面的快捷键上
}
// F2：改选中的那一行（只认当前页签里的行）
function renameSelected() {
  if (tab.value === 'modcod') { if (mcCur.value) { mcRename(mcCur.value); return true } return false }   // MODCOD 页：改当前标准
  const k = sel.value
  if (!k) return false
  const kind = k[0], id = k.slice(2)
  if (tab.value === 'omm' && kind === 'k') { const c = customConsts.value.find((x) => String(x.id) === id); if (c) { startRen(k, c.name); return true } }
  if (tab.value === 'omm' && kind === 'g') { const g = customGroups.value.find((x) => String(x.id) === id); if (g) { startRen(k, g.name); return true } }
  if (tab.value === 'grd' && kind === 'a') { const h = grdAntOfKey(id); if (h) { startRen(k, h.ant.name); return true } }
  if (tab.value === 'freqplan' && kind === 'f') { const e = fpRows.value.find((x) => String(x.id) === id); if (e) { startRen(k, e.name); return true } }
  return false
}

/* ===================== ② GRD（镜像 3D 页活树）===================== */
const grdApi = computed(() => fileBridge.grd)
const grdSats = computed(() => (fileBridge.grd ? fileBridge.grd.sats.value : []))
// GRD 树行经度：实时关联星跟随星历实时（与覆盖分析/编辑弹窗一致），固定星用其静态值。
function grdLonText(sat) {
  void fileBridge.liveTick   // 依赖实时 tick → 星动时本行重渲染
  const a = fileBridge.grdActions
  const p = a && a.livePos && a.livePos(sat.folder)
  // 关联星此刻解不出（星历里没有 / 越出时段 / 池还没就绪）→ 「—」：不拿存储值冒充当前经度（地图 / 覆盖此刻都当它没有星位）
  if (sat.noradId && a && a.livePos && !(p && Number.isFinite(p.lon))) return '— · '
  const lon = (p && Number.isFinite(p.lon)) ? p.lon : (sat.lon != null ? Number(sat.lon) : null)
  return lon != null ? fmtGeoSlot(lon) + ' · ' : ''   // °E/°W 折算（西经不再写成负°E）
}
// 改星后让 3D 场景里的卫星图标/仰角线同步刷新（3D 页注入的 redrawSats）
function grdRedraw() { const a = fileBridge.grdActions; if (a && a.redraw) a.redraw() }
const grdKeyOf = (sat, a) => `${sat.folder}|${a.name}`
async function importGrd(sat) { if (fileBridge.grd) await fileBridge.grd.importGrd(sat) }
async function removeGrdAnt(sat, a) {
  if (!fileBridge.grd) return
  const n = await lbRefCount((c) => antRefHit(c, sat.folder + '|' + a.name))
  if (await ask(n ? `删除天线「${a.name}」？正被 ${n} 个链路预算卫星条目引用。` : `删除天线「${a.name}」？`)) { fileBridge.grd.removeAntenna(sat.folder, a.name); grdRedraw() }
}
async function removeGrdSat(sat) {
  if (!fileBridge.grd) return
  const n = await lbRefCount((c) => satRefHit(c, sat.folder))
  if (await ask(n ? `删除卫星「${sat.satName}」及其全部天线？正被 ${n} 个链路预算卫星条目引用。` : `删除卫星「${sat.satName}」及其全部天线？`)) { fileBridge.grd.removeSatellite(sat.folder); grdRedraw() }
}

// —— 链路预算资源库里的卫星条目（userData/library.json 的 geo / ngso / regen / e2e 分区，经 store.getLibrary 只读）——
// 只用来在删除确认里报「被几个卫星条目引用」：删之前现读一次（链路预算窗口随改随存，缓存的会旧）。读不到按 0 计。
// 引用口径：GSO 条目的方向图匹配 grd.eirpKey / grd.gtKey（'<folder>|<天线名>'）与树选星 grd.satFolder、频率计划 grd.fpId；
// NGSO / 再生式 / 端到端条目的取星 ngsoSat.folder（v1.4.5 起这三窗只从树取轨道，不带方向图）。
const LB_LIB_NS = ['geo', 'ngso', 'regen', 'e2e']
async function lbSatEntries() {
  if (!api?.store?.getLibrary) return []
  const libs = await Promise.all(LB_LIB_NS.map(async (ns) => { try { return await api.store.getLibrary(ns) } catch { return null } }))
  const out = []
  libs.forEach((lib, i) => { for (const c of ((lib && lib.sat) || [])) if (c) out.push({ ns: LB_LIB_NS[i], c }) })
  return out
}
async function lbRefCount(pred) {
  try { return (await lbSatEntries()).filter((e) => pred(e.c, e.ns)).length } catch { return 0 }
}
const antRefHit = (c, key) => !!(c.grd && (c.grd.eirpKey === key || c.grd.gtKey === key))
const satRefHit = (c, folder) => {
  const g = c.grd
  if (g && (g.satFolder === folder || [g.eirpKey, g.gtKey].some((k) => String(k || '').startsWith(folder + '|')))) return true
  return !!(c.ngsoSat && c.ngsoSat.folder === folder)
}
// 确认文案里的引用数是运行时读数：0 不写。整串写死、不拼尾巴（词典按整串匹配，拼出来的串翻不了）

/* ===================== ②c 计算窗自存的方向图（链路预算 lb/grdSats · 干扰分析 ci/grdSats）=====================
   这两份库不进 3D 页天线树（3D 页整份快照式保存会抹掉外部写入，见 shared/lbGrdImport.js 文件头），
   过去在哪儿都看不见：卫星条目删了，盘上的 GRD 就成了孤儿。这里列出来、可导出、可删除。
   与链路预算 / 干扰分析窗口同源（同一份 localStorage）：写回后它们获焦即重读（LinkBudgetApp.reloadSatTree、
   useInterference.loadGrdTree 都挂在 window focus 上）；它们写入时本页经 storage 事件跟上。 */
const EXT_GRD_STORES = [{ key: 'lb/grdSats', label: '链路预算导入' }, { key: 'ci/grdSats', label: '干扰分析导入' }]
const extGrdRaw = ref({})        // 库键 → sats[]（原样）
const lbSatNames = ref(null)     // GSO 卫星库条目 id → 名称（null = 库读不到，不判「条目已删除」）
function readExtStore(key) {
  try {
    const st = JSON.parse(localStorage.getItem(key) || 'null')
    return (st && Array.isArray(st.sats) ? st.sats : []).filter((s) => s && s.folder)
  } catch { return [] }
}
function writeExtStore(key, sats) {
  try { localStorage.setItem(key, JSON.stringify({ sats })); return true } catch { return false }
}
async function loadExtGrd() {
  const o = {}
  for (const s of EXT_GRD_STORES) o[s.key] = readExtStore(s.key)
  extGrdRaw.value = o
  let lib = null
  try { lib = api?.store?.getLibrary ? await api.store.getLibrary('geo') : null } catch { lib = null }
  const names = {}
  for (const c of ((lib && lib.sat) || [])) if (c && c.id) names[c.id] = c.name || (c.form && c.form.satelliteName) || c.id
  lbSatNames.value = lib && Array.isArray(lib.sat) ? names : null
}
// 分组（只列有天线的节点；空库整组不出）
const extGrdGroups = computed(() => EXT_GRD_STORES.map((st) => ({
  ...st,
  nodes: (extGrdRaw.value[st.key] || []).map((s) => {
    const isLb = st.key === 'lb/grdSats' && String(s.folder).startsWith('lb:')
    const entryName = isLb && lbSatNames.value ? lbSatNames.value[String(s.folder).slice(3)] : undefined
    const satName = s.satName || s.folder
    const orphan = isLb && lbSatNames.value != null && entryName === undefined   // 挂靠的卫星条目已不在库里
    return {
      folder: s.folder, satName, orphan,
      // 卫星条目名：库里查得到就用条目名（链路预算资源库里看到的那个），否则用节点自带的星名
      label: orphan ? `（卫星条目已删除：${satName}）` : (entryName || satName),
      antennas: (s.antennas || []).filter((a) => a && a.file).map((a) => ({ name: a.name, file: a.file, beams: Number(a.beams) || 1, imported: true }))
    }
  }).filter((n) => n.antennas.length)
})).filter((g) => g.nodes.length))
const extKeyOf = (store, node, a) => 'x:' + store + '|' + node.folder + '|' + a.name
const fileBase = (f) => String(f || '').split(/[\\/]/).pop()
// 删除：确认 → 原始文件进回收站（主进程 coverageGrd.remove）→ 从库里摘掉这副天线（空节点不留）并写回。
// 文件删不掉就不动库，免得记录没了、文件还在盘上成了看不见的孤儿；别处还引用同一文件时只摘记录不删文件。
async function removeExtAnt(store, node, a) {
  const n = store === 'lb/grdSats' ? await lbRefCount((c, ns) => ns === 'geo' && antRefHit(c, node.folder + '|' + a.name)) : 0
  if (!(await ask(n ? `删除方向图「${a.name}」（${node.satName}）？正被 ${n} 个链路预算卫星条目引用。` : `删除方向图「${a.name}」（${node.satName}）？`))) return
  const sats = readExtStore(store)   // 现读：链路预算窗口可能刚写过
  const shared = (grdSats.value || []).some((s) => (s.antennas || []).some((x) => x && x.file === a.file)) ||
    EXT_GRD_STORES.some((st) => readExtStore(st.key).some((s) => (s.antennas || []).some((x) => x && x.file === a.file && !(st.key === store && s.folder === node.folder && x.name === a.name))))
  if (!shared && api?.coverageGrd?.remove) {
    let r
    try { r = await api.coverageGrd.remove(a.file) } catch (e) { flash(`删除失败：${errText(e)}`); return }
    if (r && r.ok === false && r.error) { flash(`删除失败：${r.error}`); return }
  }
  const nd = sats.find((s) => s.folder === node.folder)
  if (nd && Array.isArray(nd.antennas)) nd.antennas = nd.antennas.filter((x) => !(x && x.name === a.name))
  if (!writeExtStore(store, sats.filter((s) => s.folder !== node.folder || (s.antennas || []).length))) { flash('删除失败：本地存储写入失败'); return }
  await loadExtGrd()
  flash(`已删除方向图「${a.name}」`)
}
function onStorage(e) { if (!e || !e.key || EXT_GRD_STORES.some((s) => s.key === e.key)) loadExtGrd() }

// —— 添加 / 编辑卫星：直接复用覆盖分析「原版」卫星弹窗（含定位方式 / 星座关联，仅隐藏图标·字号·仰角线·颜色
//    等可视化项）。弹窗浮在文件管理器之上、与之共存（不关闭文件管理）。两处完全同一弹窗，行为一致。
function openAddGrdSat() {
  const a = fileBridge.grdActions
  if (!a || !a.openAddSat) { flash('主窗口未打开。'); return }
  a.openAddSat()
}
function openEditGrdSat(sat) {
  const a = fileBridge.grdActions
  if (!a || !a.openEditSat) { flash('主窗口未打开。'); return }
  a.openEditSat(sat.folder)
}
function grdSatModalOpen() { return !!fileBridge.grdActions?.isSatModalOpen?.() }
onBeforeUnmount(() => { if (grdSatModalOpen()) fileBridge.grdActions.closeSatModal() })

/* ===================== ②b 频率计划（挂在卫星下，与 GRD 天线平级）=====================
   宿主卫星树与 GRD 天线同源：3D 页在场时用活树（拿得到刚加的星），否则退到 localStorage 快照，
   使本页不依赖「必须先去过 3D 页」。编辑一律在独立窗口进行——这里只做文件级的增删改查。 */
const fpRows = ref([])
const fpBusy = ref(false)
async function loadFreqPlans() {
  try { fpRows.value = api?.freqPlan?.list ? await api.freqPlan.list() : [] } catch { fpRows.value = [] }
}
// 卫星清单：活树优先（含尚未持久化的新星），否则读快照
const fpSats = computed(() => {
  const live = fileBridge.grd ? fileBridge.grd.sats.value : null
  if (live && live.length) return live.map((s) => ({ folder: s.folder, satName: s.satName, lon: s.lon }))
  return loadSatNodes()
})
// 卫星 → 其下的频率计划；宿主已不在树中的单列，避免条目从界面上凭空消失
const fpGroups = computed(() => {
  const by = new Map()
  for (const e of fpRows.value) {
    const k = e.satFolder || ''
    if (!by.has(k)) by.set(k, [])
    by.get(k).push(e)
  }
  const out = fpSats.value.map((s) => ({ folder: s.folder, label: fpSatLabel(s), plans: by.get(s.folder) || [], sat: s }))
  for (const s of fpSats.value) by.delete(s.folder)
  for (const [k, plans] of by) out.push({ folder: k, label: k ? `（卫星已不在树中：${plans[0].satName || k}）` : '（未归属卫星）', plans, orphan: true })
  return out
})
function fpSatLabel(s) {
  const lon = Number(s.lon)
  return Number.isFinite(lon) && lon !== 0 ? `${s.satName}（${fmtGeoSlot(lon)}）` : s.satName   // 与 freqPlanSats.satLabel 同式（°E/°W）
}
function fmtFpMeta(e) {
  const parts = [e.band || '—', `${e.transponderCount} 转发器`]
  if (e.beamCount) parts.push(`${e.beamCount} 波束`)
  parts.push(fmtTime(e.updatedAt))
  return parts.join(' · ')
}
function openFreqPlanWin(planId) { api?.freqPlan?.open?.(planId || '') }
async function addFreqPlan(g) {
  if (!api?.freqPlan) return
  fpBusy.value = true
  try {
    const r = await api.freqPlan.save({ name: `${g.sat?.satName || '卫星'} 频率计划`, satFolder: g.folder, satName: g.sat?.satName || '', band: 'Ku', channels: [], los: [], beams: [] })
    if (r?.ok) { await loadFreqPlans(); openFreqPlanWin(r.id); flash('已新建频率计划，已在编辑窗口打开') }
  } finally { fpBusy.value = false }
}
async function removeFreqPlan(e) {
  const n = await lbRefCount((c) => !!(c.grd && c.grd.fpId === e.id))
  if (!(await ask(n ? `删除频率计划「${e.name}」？此操作不可撤销。正被 ${n} 个链路预算卫星条目引用。` : `删除频率计划「${e.name}」？此操作不可撤销。`))) return
  await api.freqPlan.remove(e.id)
  await loadFreqPlans()
  flash(`已删除「${e.name}」`)
}
async function exportFreqPlan(e) {
  const p = await api.freqPlan.get(e.id)
  if (!p) { flash('计划不存在'); return }
  const r = await api.freqPlan.exportFile('json', JSON.stringify(p, null, 2), p.name || '频率计划')
  if (r?.canceled) return
  if (r?.ok) flashSaved(r)
  else flash('导出失败：' + (r?.error || '未知错误'))
}
async function importFreqPlanJson() {
  const r = await api?.freqPlan?.importJson?.()
  if (!r || r.canceled) return
  await loadFreqPlans()
  flash(`导入 ${r.added} 份${r.replaced ? `，覆盖 ${r.replaced} 份` : ''}${r.errors?.length ? `，${r.errors.length} 份失败` : ''}`)
}
// —— 发送到小程序（频率计划）——
// 送出去的是【导出那一刻的版式】：小程序不重算 layout（那套口径 2026-07~08 连改三轮，照抄一份
// 必漂，见 shared/fpMiniExport.js 文件头），故平台把绘制指令连同解析结果一起打包。
// 计划改了要重发——这是「只能从仿真平台导入」这个定位下的应有代价。
const fpMiniOpen = ref(false)
const fpMiniPack = ref(null)     // { name, items }
const fpMiniConfigured = ref(false)
// 刻度是整份计划的属性（工作台那一个下拉，存 localStorage，与频率计划窗口同 origin）。
// 小程序侧【不给单位切换】——再给一个下拉就是第二个真相源，故导出时定死这一把尺子。
function freqPlanUnit() {
  try { return JSON.parse(localStorage.getItem('freqplan/opt') || '{}').unit || 'MHz' } catch { return 'MHz' }
}
async function sendFreqPlanToMini(e) {
  if (!api?.freqPlan) return
  fpBusy.value = true
  try {
    const p = await api.freqPlan.get(e.id)
    if (!p) { flash('计划不存在'); return }
    fpMiniPack.value = { name: p.name || e.name || '频率计划', items: [fpMiniItem(p, { unit: freqPlanUnit() })] }
    fpMiniOpen.value = true
  } catch (err) {
    flash('准备失败：' + ((err && err.message) || err))
  } finally { fpBusy.value = false }
}

// 行键里的 folder|天线名 → 天线树里的那颗星与那副天线（改名 / F2 用）
function grdAntOfKey(k) {
  for (const sat of grdSats.value) for (const a of (sat.antennas || [])) if (grdKeyOf(sat, a) === k) return { sat, ant: a }
  return null
}
// ── 方向图导出：GRASP GRD / STK / ACP4 / Eutelsat 四选一 ──
// 四条路都从落盘的原始 GRD 文本出发（外部格式在导入时已转成 GRASP，见 useGrdCoverage.importGrd）。
// 菜单用 position:fixed 落点 —— .tnode 有 overflow:hidden，行内绝对定位会被裁掉。
const expMenu = ref({ key: '', x: 0, y: 0, ant: null })
const EXP_FMTS = [
  { id: 'grd', label: 'GRASP GRD', ext: 'grd' },
  { id: 'stk', label: 'STK 外部方向图', ext: 'txt' },
  { id: 'acp4', label: 'ACP4', ext: 'pat' },
  { id: 'eutelsat', label: 'Eutelsat', ext: 'pat' }
]
function toggleExpMenu(ev, sat, a) {
  const k = grdKeyOf(sat, a)
  if (expMenu.value.key === k) { expMenu.value = { key: '', x: 0, y: 0, ant: null }; return }
  const r = ev.currentTarget.getBoundingClientRect()
  const h = EXP_FMTS.length * 26 + 10
  expMenu.value = { key: k, x: r.right, y: r.bottom + 4 + h > window.innerHeight ? r.top - 4 - h : r.bottom + 4, ant: a }
}
// text 收字符串或字符串分片数组；按 latin1 逐字节写盘（方向图管线全程「latin1 字节串」，
// 与旧的 toBytes 逐字符取低 8 位逐字节等价），大文本不在渲染端转字节、也不必拼成整串。
async function saveOut(text, defaultName, filters, msg) {
  const save = await api.exportFile({ defaultName, data: text, encoding: 'latin1', filters: [...filters, { name: '所有文件', extensions: ['*'] }] })
  if (save && save.ok) flashSaved(save, msg + '：')
  else if (save && save.error) flash('导出失败：' + save.error)
}
// 解析天线（*.gauss.json）盘上只有参数记录：导出前按参数现铺 GRASP 文本（带 SYNTHMETA，下面照合成件原路走）；其余原样
const grdTextOf = (text) => (isAnalyticText(text) ? anToGrdText(parseAnRecord(text)) : text)
async function doExport(fmt) {
  const a = expMenu.value.ant
  expMenu.value = { key: '', x: 0, y: 0, ant: null }
  if (!a) return
  if (!a.imported || !a.file) { flash('预置天线无原始方向图可导出'); return }
  try {
    if (fmt === 'grd') {
      // 真实导入件原样导出：保存框与拷贝全在主进程做，原文一个字节都不进渲染进程
      //（实测件 243 MB，搬进来再转字节就是本页那条白屏崩溃）。合成件回 { synth:true }，落到下面那条。
      // 解析天线不走字节拷贝（拷出去的是 JSON 参数，不是方向图）：直接落到下面现铺网格那条
      if (!/\.gauss\.json$/i.test(a.file)) {
        const cp = await api.coverageGrd.exportRaw(a.file, `${a.name}.grd`)
        if (!cp || !cp.synth) {                     // 只有「这是合成件」才继续往下；取消/出错/未激活都到此为止
          if (cp && cp.ok) flashSaved(cp)
          else if (cp && cp.error) flash('导出失败：' + cp.error)
          return
        }
      }
      // 合成的多馈源 .grd 各波束用各自小窗口，SATSOFT 会把全部波束摆到波束1处（见 repackGrdCommonGrid 注释）。
      // 导出前重打包到公共网格（各波束落真实位置）；分片写盘，不拼成一个整串。
      const rg = await api.coverageGrd.raw(a.file)
      const gt = grdTextOf(rg.text)
      let parts = [gt]
      if (gt && gt.includes('SYNTHMETA')) { try { parts = repackGrdCommonGridParts(gt) } catch (err) { console.warn('公共网格重打包失败，导出原始多窗口 .grd', err) } }
      return await saveOut(parts, `${a.name}.grd`, [{ name: 'GRASP 网格', extensions: ['grd'] }], '已导出')
    }
    const text = grdTextOf((await api.coverageGrd.raw(a.file)).text)
    if (fmt === 'stk') {
      const s = grdToStkAzEl(text, { name: a.name })
      return await saveOut(s.text, `${a.name}_STK.txt`, [{ name: 'STK 外部天线方向图', extensions: ['txt', 'pattern', 'ant'] }],
        `已导出 STK 方向图（${s.nx}×${s.ny} · ${s.nBeams} 波束 · 峰值 ${s.peakDbi.toFixed(1)} dBi）`)
    }
    if (fmt === 'acp4') {
      const s = grdToAcp4(text, { name: a.name })
      return await saveOut(s.text, `${a.name}.pat`, [{ name: 'ACP4 方向图', extensions: ['pat', 'txt'] }],
        `已导出 ACP4（${s.nBeams} 波束 · 峰值 ${s.peakDb.toFixed(1)} dB）`)
    }
    const s = grdToEutelsat(text, { name: a.name })
    return await saveOut(s.text, `${a.name}_EUT.pat`, [{ name: 'Eutelsat 方向图', extensions: ['pat', 'txt'] }],
      `已导出 Eutelsat（${s.nx}×${s.ny}${s.nBeams > 1 ? ` · ${s.nBeams} 波束取包络` : ''} · 峰值 ${s.peakDb.toFixed(1)} dB）`)
  } catch (e) { flash('导出失败：' + (e.message || e)) }
}
// 树上如实标出来源格式；ACP4/Eutelsat 只有标量幅度，AR/XPD 对它们无意义（说明放 title，不占版面）
const SRC_LABEL = { acp4: 'ACP4', eutelsat: 'Eutelsat' }
const srcLabel = (a) => (a.imported ? (SRC_LABEL[a.src] || '导入') : '预置')
// 整串写死不拼接 —— 词典按整串精确匹配，拼出来的串翻不了（见 uiDict.data.js 的约定）
const SRC_TITLE = {
  acp4: '由 ACP4 转入：该格式仅有标量幅度，无相位与交叉极化分量，轴比 AR 与 XPD 对本天线不适用',
  eutelsat: '由 Eutelsat 转入：该格式仅有标量幅度，无相位与交叉极化分量，轴比 AR 与 XPD 对本天线不适用'
}
const srcTitle = (a) => SRC_TITLE[a.src] || ''

/* ===================== ③ 覆盖图 / GXT（用户库）===================== */
const gxtIndex = ref({ satellites: [] })
// 内置覆盖（resources/coverage，软件自带的「默认 GXT 数据」）：只读展示 + 可导出为 GXT
const presetSats = ref([])
const gxtExpanded = ref({})
async function loadPreset() { try { presetSats.value = api?.coverage ? (((await api.coverage.index()) || {}).satellites || []).map((s) => ({ ...s, displayName: displaySatName(s.displayName) })) : [] } catch { presetSats.value = [] } }
function toggleSat(key) { gxtExpanded.value = { ...gxtExpanded.value, [key]: !gxtExpanded.value[key] } }
async function exportPresetBeam(satName, beam) {
  try {
    const j = await api.coverage.get(beam.file)
    const text = serializeGxt({ lon: j.lon != null ? j.lon : beam.lon, satName: j.sat || satName, bore: j.bore || [], contours: j.contours || [], beamId: beam.beam, emiRcp: 'E' })
    const save = await api.exportFile({ defaultName: `${j.sat || satName}_${beam.band}_${beam.beam}_${beam.type}.gxt`, data: text, filters: [{ name: 'GXT 等值线', extensions: ['gxt'] }] })
    if (save && save.ok) flashSaved(save)
    else if (save && save.error) flash('导出失败：' + save.error)
  } catch (e) { flash('导出失败：' + (e.message || e)) }
}
// 内置 + 用户库【按卫星名合并】成一棵树：同名内置/用户卫星合为一个节点，统一加波束/删除。
// 内置只读（软件自带），删除走 hidden 软隐藏；用户侧可增删。节点带 userSatId / presetFolder 双来源指针。
const allSats = computed(() => {
  const hiddenSats = new Set((gxtIndex.value.hidden && gxtIndex.value.hidden.sats) || [])
  const hiddenBeams = new Set((gxtIndex.value.hidden && gxtIndex.value.hidden.beams) || [])
  const byName = new Map(); const order = []
  const nodeFor = (name, lon) => {
    const k = String(name || '').toLowerCase()
    let n = byName.get(k)
    if (!n) { n = { key: 'g:' + k, name, lon, userSatId: null, presetFolder: null, beams: [] }; byName.set(k, n); order.push(n) }
    if (n.lon == null && lon != null) n.lon = lon
    return n
  }
  for (const s of (presetSats.value || [])) {
    if (hiddenSats.has(s.folder)) continue
    const n = nodeFor(s.displayName, s.lon); n.presetFolder = s.folder
    for (const b of (s.beams || [])) {
      if (hiddenBeams.has(b.key)) continue
      n.beams.push({ key: 'p:' + b.key, presetKey: b.key, name: b.beam, type: b.type, band: b.band, meta: ((b.gains || []).length) + ' 档', file: b.file, lon: b.lon, source: 'preset' })
    }
  }
  for (const s of (gxtIndex.value.satellites || [])) {
    const n = nodeFor(s.name, s.lon); n.userSatId = s.id
    for (const b of (s.beams || [])) {
      n.beams.push({ key: 'u:' + b.id, id: b.id, name: b.name, type: b.type, band: b.band, file: b.file, rawFile: b.rawFile, contours: b.contours, importedAt: b.importedAt, sourceFormat: b.sourceFormat, source: 'user' })
    }
  }
  return order.filter((n) => n.beams.length || n.userSatId)
})
// 给节点确保有用户侧卫星承载新波束（内置节点首次加波束时按同名建用户卫星）
async function ensureUserSat(node) {
  if (node.userSatId) return node.userSatId
  const r = await api.coverageGxt.ensureSat(node.name, node.lon)
  await loadGxt()
  return r.id
}
// 统一导出：内置走 exportPresetBeam，用户走 exportGxtBeam
async function exportBeam(sat, beam) {
  if (beam.source === 'preset') return exportPresetBeam(sat.name, { beam: beam.name, band: beam.band, type: beam.type, file: beam.file, lon: beam.lon != null ? beam.lon : sat.lon })
  return exportGxtBeam(beam)
}
// 导出为 KML（Google Earth 通用）：内置/用户同一条路径，从归一化数据重建（轨位/频段/类型写进 ExtendedData，可再导回来）
async function exportBeamKml(sat, beam) {
  if (!beam.file) { flash('该波束尚未导入数据'); return }
  try {
    const j = beam.source === 'preset' ? await api.coverage.get(beam.file) : await api.coverageGxt.get(beam.file)
    const lon = [j.lon, beam.lon, sat.lon].map(Number).find(Number.isFinite)
    const text = serializeKml(
      [{ name: beam.name, satName: j.sat || sat.name, lon, type: beam.type, band: beam.band, bore: j.bore || [], contours: j.contours || [] }],
      { name: `${sat.name} ${beam.name}` }
    )
    const save = await api.exportFile({ defaultName: `${sat.name}_${beam.name}.kml`, data: text, filters: [{ name: 'KML', extensions: ['kml'] }] })
    if (save && save.ok) flashSaved(save)
    else if (save && save.error) flash('导出失败：' + save.error)
  } catch (e) { flash('导出失败：' + (e.message || e)) }
}
const newSat = ref({ name: '', lon: '' })
const addBeamFor = ref('')          // 正在添加波束的卫星 id
const newBeam = ref({ name: '', type: 'EIRP', band: '' })
const SRC_TAG = { kml: 'KML', json: 'JSON', 'script:geojson': 'GeoJSON', 'script:csv-vertices': 'CSV', 'script:shapefile': 'Shapefile', 'script:mapinfo': 'MapInfo', 'script:constellation-opt': 'CONSTELLATION_OPT', 'script:gxt': 'GXT', 'script:kml': 'KML', 'script:gxt-json': 'JSON' }
const srcTag = (f) => { const k = String(f || ''); return SRC_TAG[k] || (k.startsWith('script:') ? k.slice(7) : '') }
async function loadGxt() { try { gxtIndex.value = api?.coverageGxt ? await api.coverageGxt.index() : { satellites: [] }; if (gxtIndex.value?.corrupt) flash('覆盖库索引损坏') } catch { gxtIndex.value = { satellites: [] } } }
// 扩展名兜底：老版 IPC 不返回 ext，且用户可能把 KML 存成别的后缀 —— 认文件头。
// 认的是 <kml> 根元素，不是 <?xml 声明：任何 XML 都以它开头，自家 XML 格式会被当成 KML 截走。
const isKmlFile = (f) => String(f.ext || '').toLowerCase() === 'kml' || /<(?:[\w.-]+:)?kml[\s>/]/i.test(String(f.text || '').slice(0, 4096))
const isJsonFile = (f) => String(f.ext || '').toLowerCase() === 'json' || isGxtJsonText(f.text)
const isGxtFile = (f) => String(f.ext || '').toLowerCase() === 'gxt' || /^\s*\[(FormatInfo|GeoMain|COHeader)\]/im.test(String(f.text || '').slice(0, 4096))
// GXT 结构 JSON（LinkLab 小程序云数据同款，见 viz/gxt/json.js）→ 导入条目的元信息。
// 卫星 / 频段 / 波束 / 类型先按文件名四段拆（云数据就是这么命名的，同一颗星的文件名前缀一致）；拆不出四段时
// 卫星名取文件里的 geoMain.satName，类型按 emiRcp（R = 接收 → G/T）。不留原文：再导出 GXT 由归一化数据重建。
function jsonMeta(f, parsed) {
  const meta = metaFromName(String(f.base || '').replace(/\.json$/i, ''))
  const four = !!meta.sat
  return {
    satName: (four && meta.sat) || parsed.satName || meta.name || '卫星',
    beamName: (four && meta.beam) || meta.name || '波束',
    band: (four && meta.band) || '',
    type: (four && (meta.type === 'EIRP' || meta.type === 'GT') && meta.type) || (parsed.emiRcp === 'R' ? 'GT' : 'EIRP')
  }
}
// 批量导入：多选文件 → 自动归类建星 / 建波束并导入，一次完成。
// GXT：本平台批量文件按 COHeader 拆束；其他文件沿用单束和文件名（卫星_频段_波束_类型）约定。
// KML / KMZ：一个文件可含多卫星多波束（文件夹树即层级），逐个建；不留原文，再导出由归一化数据重建。
// JSON：GXT 结构 JSON，一个文件 = 一个波束，归类口径见 jsonMeta。
// 其余（GeoJSON / CSV / Shapefile / MapInfo / 基带网管 CONSTELLATION_OPT / 用户自己的私有格式…）：交给脚本头部声明了
// 「//! match:」的导入脚本（用户脚本优先，其次内置模板，见 viz/beamScript/importDispatch.js）；脚本也认不出的，
// 打开「可编程导入」并带上这些文件，就地写 / 改一个解析脚本。
// ★ 内置解析器按文件头 / 扩展名认领，但认领不是定案：解析失败的同样交给导入脚本（自家 XML 被当成 KML、
//   含 "contours" 的私有 JSON 被当成 GXT 结构 JSON 时，就靠这一步落到真正认得它的脚本上），不在这里就地判失败。
const isKmzFile = (f) => String(f.ext || '').toLowerCase() === 'kmz'
function kmzText(f) {
  const ent = unzipSync(f.bytes)
  const names = Object.keys(ent).filter((k) => /\.kml$/i.test(k))
  const pick = names.find((k) => /(^|\/)doc\.kml$/i.test(k)) || names[0]
  if (!pick) throw new Error('KMZ 里没有 .kml')
  return new TextDecoder('utf-8').decode(ent[pick])
}
async function importGxtBatch() {
  const res = await api.coverageGxt.open({ bytes: true, any: true })
  if (!res || res.canceled) return
  const files = res.files || []
  const rest = []          // 内置解析器认不出、交给导入脚本的文件
  const items = [], errs = []
  const nativeTried = {}   // 文件名 → 解析失败的内置解析器（同名模板键）：交「可编程导入」时随文件带过去，那边挑脚本跳过它们
  // 内置解析器没认出：记下原因、交给导入脚本（与脚本没认出同一口径，见上方批量导入的说明）。没有字节的老 IPC 回包交不出去，只能判失败。
  const handOff = (f, tpl, e) => {
    const why = (f.base || '文件') + '：解析失败 ' + ((e && e.message) || e)
    if (!(f.bytes && f.bytes.length)) { errs.push(why); return }
    logMsg(why, 'warn')
    nativeTried[f.base] = [...(nativeTried[f.base] || []), 'b:' + tpl]
    rest.push({ name: f.base, bytes: f.bytes })
  }
  let skipPolys = 0
  for (const f of files) {
    if (f.error || (!f.text && !(f.bytes && f.bytes.length))) { errs.push((f.base || '文件') + '：' + (f.error || '空文件')); continue }
    if (isKmlFile(f) || isKmzFile(f)) {
      let r
      try { r = parseKmlBeams(isKmzFile(f) ? kmzText(f) : f.text) } catch (e) { handOff(f, 'kml', e); continue }
      skipPolys += r.polys
      const fb = metaFromName(String(f.base || '').replace(/\.kml$/i, ''))
      for (const b of r.beams) {
        const satName = b.satName || fb.sat || fb.name || '卫星'
        const beamName = b.beamId ? batchLibraryName(b) : (b.beamName || fb.beam || '波束')
        items.push({
          satName, lon: b.lon, beamName, type: b.type || 'EIRP', band: b.band || '',
          rawText: null, sourceName: f.base, sourceFormat: 'kml',
          json: { sat: satName, band: b.band || '', beam: beamName, type: b.type || 'EIRP', lon: b.lon, bore: b.bore, contours: b.contours }
        })
      }
      continue
    }
    if (isJsonFile(f) && isGxtJsonText(f.text)) {
      let parsed
      try { parsed = parseGxtJson(f.text) } catch (e) { handOff(f, 'gxt-json', e); continue }
      const m = jsonMeta(f, parsed)
      items.push({
        satName: m.satName, lon: parsed.lon, beamName: m.beamName, type: m.type, band: m.band,
        rawText: null, sourceName: f.base, sourceFormat: 'json',
        json: { sat: m.satName, band: m.band, beam: m.beamName, type: m.type, lon: parsed.lon, bore: parsed.bore, contours: parsed.contours }
      })
      continue
    }
    if (!isGxtFile(f)) { if (f.bytes) rest.push({ name: f.base, bytes: f.bytes }); else errs.push((f.base || '文件') + '：格式无法识别'); continue }
    let parsed
    try { parsed = parseGxt(f.text, { diagrams: true }) } catch (e) { handOff(f, 'gxt', e); continue }
    const batch = gxtBatchItems(f, parsed)
    if (batch) { items.push(...batch); continue }
    const meta = metaFromName(f.base)
    items.push({
      satName: meta.sat || meta.name, lon: parsed.lon, beamName: meta.beam || meta.name,
      type: meta.type || 'EIRP', band: meta.band || '', rawText: f.text, sourceName: f.base, sourceFormat: 'gxt',
      json: { sat: meta.sat, band: meta.band, beam: meta.beam, type: meta.type || 'EIRP', lon: parsed.lon, bore: parsed.bore, contours: parsed.contours }
    })
  }
  let unmatched = [], scriptTried = {}
  if (rest.length) {
    try {
      const { dispatchImport } = await import('../viz/beamScript/importDispatch.js')
      const d = await dispatchImport(rest, { lang: curLang() })
      items.push(...d.items)
      for (const l of d.logs) { logMsg(l.file + '：' + l.text, l.level === 'error' || l.level === 'warn' ? l.level : 'info'); if (l.level === 'error') errs.push(l.file + '：' + l.text) }
      unmatched = rest.filter((f) => d.unmatched.includes(f.name))
      scriptTried = d.tried || {}
    } catch (e) { errs.push('导入脚本运行失败：' + (e.message || e)); unmatched = rest }
  }
  // 谁都没认出的：带上试过的候选（内置解析器 + 导入脚本）打开「可编程导入」，那边自动挑脚本时跳过它们
  if (unmatched.length) { bimFiles.value = unmatched.map((f) => ({ ...f, tried: [...(nativeTried[f.name] || []), ...(scriptTried[f.name] || [])] })); bimOpen.value = true }
  if (!items.length) { if (!unmatched.length) flash('未能导入：' + (errs[0] || '没有可识别的波束地图文件')); return }
  const r = await api.coverageGxt.importBatch(JSON.parse(JSON.stringify(items)))
  await loadGxt(); bumpLibrary()
  // 自动展开本次涉及的卫星，便于查看（节点按名合并，key = 'g:'+小写名）
  const exp = { ...gxtExpanded.value }
  for (const it of items) exp['g:' + String(it.satName || '').toLowerCase()] = true
  gxtExpanded.value = exp
  const extra = [errs.length ? `${errs.length} 个失败` : '', unmatched.length ? `${unmatched.length} 个格式无法识别` : '', skipPolys ? `${skipPolys} 个多边形已跳过` : ''].filter(Boolean)
  flash(`导入 ${files.length} 个文件 → ${items.length} 个波束，新增 ${r.sats} 卫星 / ${r.beams} 波束` + (extra.length ? `（${extra.join('，')}）` : ''))
}
async function addGxtSat() {
  const name = newSat.value.name.trim(); if (!name) { flash('卫星名为空。'); return }
  const lon = newSat.value.lon === '' ? null : Number(newSat.value.lon)
  await api.coverageGxt.addSat(name, Number.isFinite(lon) ? lon : null)
  newSat.value = { name: '', lon: '' }; await loadGxt(); bumpLibrary()
}
const beamInput = ref(null)
const setBeamInput = (el) => { beamInput.value = el }
async function openAddBeam(node) {
  const id = await ensureUserSat(node)
  addBeamFor.value = addBeamFor.value === id ? '' : id
  newBeam.value = { name: '', type: 'EIRP', band: '' }
  // 表单出现后：若节点折叠则自动展开（否则表单藏在折叠区里），再程序化聚焦（等渲染落定，避免点不进）
  if (addBeamFor.value) {
    gxtExpanded.value = { ...gxtExpanded.value, [node.key]: true }
    await nextTick(); if (beamInput.value && beamInput.value.focus) beamInput.value.focus()
  }
}
async function addGxtBeam(node) {
  const id = node.userSatId || await ensureUserSat(node)
  const name = newBeam.value.name.trim() || '波束'
  await api.coverageGxt.addBeam(id, name, newBeam.value.type, newBeam.value.band.trim())
  addBeamFor.value = ''; await loadGxt(); bumpLibrary()
}
// 导入到指定波束：KML 含多个波束时只收第一个（目标波束是用户点定的，多的那些走批量导入才归得对位）
async function importGxtToBeam(node, beam) {
  const res = await api.coverageGxt.open()
  if (!res || res.canceled) return
  const files = res.files || []
  const f = files[0]
  if (!f || f.error || !f.text) { flash('读取失败：' + ((f && f.error) || '空文件')); return }
  const kml = isKmlFile(f)
  const asJson = !kml && isJsonFile(f)
  let parsed, rest = 0, rawText = (kml || asJson) ? null : f.text
  if (kml) {
    let r
    try { r = parseKmlBeams(f.text) } catch (e) { flash('KML 解析失败：' + (e.message || e)); return }
    const b = r.beams[0]; rest = r.beams.length - 1
    parsed = { lon: b.lon, bore: b.bore, contours: b.contours, band: b.band, type: b.type }
  } else if (asJson) {
    try { parsed = parseGxtJson(f.text) } catch (e) { flash('JSON 解析失败：' + (e.message || e)); return }
    parsed.type = jsonMeta(f, parsed).type
  } else {
    try { parsed = parseGxt(f.text, { diagrams: true }) } catch (e) { flash('GXT 解析失败：' + (e.message || e)); return }
    const batch = gxtBatchItems(f, parsed)
    if (batch) { parsed = batch[0].json; rawText = batch[0].rawText; rest = batch.length - 1 }
  }
  const meta = metaFromName(f.base)
  const json = {
    sat: node.name || meta.sat, band: beam.band || parsed.band || meta.band, beam: beam.name || meta.beam,
    type: parsed.type === 'dB' ? 'dB' : (beam.type || parsed.type || meta.type || 'EIRP'),
    lon: parsed.lon, bore: parsed.bore, contours: parsed.contours
  }
  const r = await api.coverageGxt.attach(node.userSatId, beam.id, {
    rawText, sourceName: f.base, sourceFormat: kml ? 'kml' : (asJson ? 'json' : 'gxt'), json, type: json.type, band: json.band
  })
  if (r && r.ok) { flash(`已导入 ${f.base}（${parsed.contours.length} 条等值线${rest > 0 ? `；文件中另有 ${rest} 个波束未收，用「导入 GXT / KML / JSON…」批量导` : ''}）`); await loadGxt(); bumpLibrary() }
  else flash('导入失败：' + ((r && r.error) || '未知'))
}
async function exportGxtBeam(beam) {
  if (!beam.rawFile && !beam.file) { flash('该波束尚未导入数据'); return }
  try {
    let text
    if (beam.rawFile) { const r = await api.coverageGxt.raw(beam.rawFile); text = r.text }
    else { const j = await api.coverageGxt.get(beam.file); text = serializeGxt({ lon: j.lon, satName: j.sat, bore: j.bore, contours: j.contours, beamId: beam.name }) }
    const save = await api.exportFile({ defaultName: `${beam.name || 'beam'}.gxt`, data: beam.rawFile ? toBytes(text) : text, filters: [{ name: 'GXT 等值线', extensions: ['gxt'] }] })
    if (save && save.ok) flashSaved(save)
    else if (save && save.error) flash('导出失败：' + save.error)
  } catch (e) { flash('导出失败：' + (e.message || e)) }
}
async function removeGxtSat(node) {
  const hasP = !!node.presetFolder, hasU = !!node.userSatId
  const msg = hasP && hasU ? `删除卫星「${node.name}」？自建波束将删除，内置波束将从列表隐藏。`
    : hasP ? `从列表隐藏内置卫星「${node.name}」？（不会删除软件自带数据）`
    : `删除卫星「${node.name}」及其全部波束？`
  if (!(await ask(msg))) return
  if (hasU) await api.coverageGxt.removeSat(node.userSatId)
  if (hasP) await api.coverageGxt.hidePreset('sat', node.presetFolder)
  await loadGxt(); bumpLibrary()
}
async function removeGxtBeam(node, beam) {
  if (!(await ask(`删除波束「${beam.name}」？` + (beam.source === 'preset' ? '（内置波束，仅从列表隐藏）' : '')))) return
  if (beam.source === 'user') await api.coverageGxt.removeBeam(node.userSatId, beam.id)
  else await api.coverageGxt.hidePreset('beam', beam.presetKey)
  await loadGxt(); bumpLibrary()
}

// 导出当前画面绘制的覆盖（GXT+GRD 来源）为 GXT 文件
const canExportCurrent = computed(() => !!fileBridge.collectGxt)
async function exportCurrentGxt() {
  if (!fileBridge.collectGxt) { flash('暂无覆盖。'); return }
  const beams = fileBridge.collectGxt()
  if (!beams || !beams.length) { flash('当前画面没有可导出的覆盖等值线'); return }
  // 多波束合并为一个多 diagram GXT：逐波束 serialize 后拼接（每波束独立 COHeader 区块）
  const blocks = beams.map((b, i) => serializeGxt({ ...b, beamId: b.name || (i + 1) }))
  const text = blocks.join('\r\n')
  const save = await api.exportFile({ defaultName: '当前覆盖.gxt', data: text, filters: [{ name: 'GXT 等值线', extensions: ['gxt'] }] })
  if (save && save.ok) flashSaved(save)
  else if (save && save.error) flash('导出失败：' + save.error)
}

// 可编程波束地图（components/BeamScriptDialog.vue）：库里的波束交给用户脚本，按自定义格式导出。
// 范围四档：整库（工具栏）/ 一颗卫星（卫星行）/ 一个波束（波束行）读覆盖库；「当前覆盖」走 3D 页同一份采集
//（fileBridge.collectBeamMap，与菜单「导出可编程波束地图…」一致）。库里的卫星名 / 频段 / 波束名 / 类型以树为准，
// 与本页「导出 GXT / KML」同口径；数据只读归一化件（GXT 原文不进脚本，gxt(data) 由归一化数据重建）。
const bsSnap = shallowRef(null)
const bsRecollect = shallowRef(null)
// 可编程导入（components/BeamImportDialog.vue）：bimFiles = 打开时带进去的输入文件（批量导入认不出的那些）
const bimOpen = ref(false)
const bimFiles = shallowRef([])
function openBeamImport() { bimFiles.value = []; bimOpen.value = true }
async function onBeamImported() { await loadGxt() }
const bsBusy = ref(false)
const bsAnyData = computed(() => allSats.value.some((n) => n.beams.some((b) => b.file)))
const canScriptCurrent = computed(() => !!fileBridge.collectBeamMap)
let _appVer = ''
async function appVersion() {
  if (!_appVer) { try { _appVer = String((api && api.app && api.app.version ? await api.app.version() : '') || '') } catch { /* 浏览器直跑无 IPC */ } }
  return _appVer
}
const firstLon = (...vs) => { for (const v of vs) { if (v == null || v === '') continue; const n = Number(v); if (Number.isFinite(n)) return n } return null }
// 范围 → 树上的卫星节点与波束。按键找：重新读取时树可能已变（重新导入 / 删除），以当时的树为准
function bsPick(scope) {
  const sats = allSats.value
  if (scope.kind === 'all') return { title: byLang('覆盖库', 'Coverage library'), list: sats.flatMap((n) => n.beams.map((b) => ({ n, b }))) }
  const n = sats.find((x) => x.key === scope.sat)
  if (!n) return { title: '', list: [] }
  if (scope.kind === 'sat') return { title: n.name, list: n.beams.map((b) => ({ n, b })) }
  const b = n.beams.find((x) => x.key === scope.beam)
  return { title: `${n.name}_${b ? b.name : ''}`, list: b ? [{ n, b }] : [] }
}
async function bsCollect(scope) {
  const { title, list } = bsPick(scope)
  const todo = list.filter(({ b }) => b.file)
  const beams = new Array(todo.length).fill(null)
  let failed = 0
  // 每个波束一次 IPC；整库可能上百个，分批并发
  for (let i = 0; i < todo.length; i += 16) {
    await Promise.all(todo.slice(i, i + 16).map(async ({ n, b }, j) => {
      try {
        const d = b.source === 'preset' ? await api.coverage.get(b.file) : await api.coverageGxt.get(b.file)
        if (!d || !Array.isArray(d.contours)) { failed++; return }
        beams[i + j] = { satName: n.name, lon: firstLon(d.lon, b.lon, n.lon), band: b.band || '', beam: b.name || '', type: b.type || 'EIRP', bore: d.bore || [], contours: d.contours }
      } catch { failed++ }
    }))
  }
  if (failed) flash(`${failed} 个波束读取失败`)
  return buildBeamMap(libraryBeamMapRaw(beams.filter(Boolean), { title, version: await appVersion(), simTime: clock.tMs, lang: curLang() }))
}
async function openBeamScript(scope) {
  if (bsSnap.value || bsBusy.value) return
  const re = scope.kind === 'drawing' ? fileBridge.collectBeamMap : () => bsCollect(scope)
  if (!re) { flash('暂无覆盖。'); return }
  bsBusy.value = true
  try {
    const snap = await re()
    if (scope.kind !== 'drawing' && !snap.beams.length) { flash('暂无波束数据。'); return }
    bsRecollect.value = re
    bsSnap.value = snap
  } catch (e) { flash('读取失败：' + ((e && e.message) || e)) }
  finally { bsBusy.value = false }
}

/* ===================== ④ MODCOD 表（调制编码标准库）=====================
   六张内置预设表（DVB-S / S2 / RCS2 / S2X / 3GPP NR-NTN / NB-IoT NTN）原先写死在
   packages/core/utils/constants.js 里，用户既加不了自家体制、也改不了某一档门限（各家调制解调器的
   实测门限与标准仿真值差一两个 dB 是常态）。这里把它做成可编辑的库：
     · 内置标准可改、可改名，改过的给「恢复默认」；★主进程只存【与内置表的差异】，
       没动过的标准照旧跟着软件版本走（否则用户改一条 DVB-S2，其余五张表就永远冻在这个版本上）；
     · 自定义标准可增删，key 用 usr: 前缀与内置分家，改名不会让已存配置里的 dvbStandard 指空；
     · 整库 ⇄ Excel：一个标准一张工作表，表名即标准名，故导入一份工作簿即可一次改多个标准 +
       一次新建多个自定义标准。导出走三线表版式（与链路预算报告里的表同款）。
   改完在链路预算各窗口点顶栏「刷新」即生效（那按钮本就重拉 link:baseband）。          */
// phy / meta 只对自建标准有意义（内置标准的这两项是标准属性，跟着版本走、不进改写层）
const MC_STORE_KEYS = ['key', 'label', 'rows', 'phy', 'meta']
const mcStds = ref([])            // [{ key, label, builtin, modified, rows:[{id,...}] }]
// 选中的标准同样记住（键 = 标准 key）：下次打开这一页直接回到上次改的那张表
const MC_SEL_KEY = 'fileManager/modcodStd'
const mcSel = ref(readPref(MC_SEL_KEY))
watch(mcSel, (k) => { if (k) writePref(MC_SEL_KEY, k) })
const mcReadOnly = ref(false)     // 库文件损坏：只读展示，不许写回去覆盖
let _mcRowSeq = 1
const mcNewRowId = () => 'mc' + (_mcRowSeq++)
const mcCur = computed(() => mcStds.value.find((s) => s.key === mcSel.value) || null)
const mcRows = () => (mcCur.value ? mcCur.value.rows : [])
// 「来源」格的悬停：内置 DVB 表另报 QEF 判据与核实状态（DVB_TABLE_META 的 qef / note，只进 title 不进版面）
const mcSrcTip = computed(() => {
  const m = (mcCur.value && mcCur.value.meta) || {}
  return ['门限那一列的出处（厂家实测报告、公开仿真、标准表…）', m.qef ? 'QEF ' + m.qef : '', m.note || ''].filter(Boolean).join('；')
})
// 体制骨架的候选项。与 packages/core/utils/modcodTables.js 的 PHY_KINDS 同值——那边是落库前的
// 归一化闸（只认 nr / nbiot），这里只是下拉。三项写死在这里而不走 IPC：它就是三个字面量。
const PHY_KINDS = [{ value: '', label: '无' }, { value: 'nr', label: 'NR' }, { value: 'nbiot', label: 'NB-IoT' }]

async function loadModcod() {
  if (!api?.modcod?.list) { mcStds.value = []; return }
  try {
    const r = await api.modcod.list()
    mcStds.value = ((r && r.standards) || []).map((s) => ({ ...s, rows: (s.rows || []).map((x) => ({ ...x, id: mcNewRowId() })) }))
    mcReadOnly.value = !!(r && r.readOnly)
    if (r && r.error) flash(r.error)
    if (!mcStds.value.some((s) => s.key === mcSel.value)) mcSel.value = mcStds.value.length ? mcStds.value[0].key : ''
  } catch { mcStds.value = [] }
}

// 落库：改一处存一处（与「编辑卫星实时生效」同口径），合并同一串键入
let _mcSaveT = null
function mcSave() {
  if (mcReadOnly.value) return
  clearTimeout(_mcSaveT)
  _mcSaveT = setTimeout(async () => {
    if (!api?.modcod?.save) return
    const payload = mcStds.value.map((s) => {
      const o = {}
      for (const k of MC_STORE_KEYS) {
        if (k === 'rows') o[k] = s.rows.map((r) => ({ ...r, id: undefined }))
        // ★ phy / meta 是对象：从深响应式的 mcStds 里直接取出来的是 Vue Proxy，过不了 IPC 的结构化克隆
        //   （DataCloneError，invoke 当场抛、库任何一格的修改都静默不落盘）。出 IPC 前现造纯数据。
        else if (k === 'phy' || k === 'meta') o[k] = s[k] ? JSON.parse(JSON.stringify(s[k])) : null
        else o[k] = s[k]
      }
      return o
    })
    let r
    try { r = await api.modcod.save(payload) }
    catch (e) { flash('MODCOD 保存失败：' + (e && e.message ? e.message : String(e))); return }
    if (!r || !r.ok) { flash('MODCOD 保存失败：' + ((r && r.error) || '未知错误')); return }
    // 只回填「改过没有」这一位：整份回填会在用户还在键入时把「1.」这类中间态归一掉
    for (const s of r.standards || []) { const l = mcStds.value.find((x) => x.key === s.key); if (l) l.modified = s.modified }
  }, 260)
}

// 标准级属性的写入（体制骨架 / 门限条件）。走与格子编辑同一条路：先压撤销栈再改，改完落库。
// 内置标准不许改这两项 —— 它们是标准属性，不是用户偏好。
function mcSetPhy(kind) {
  const cur = mcCur.value
  if (!cur || cur.builtin) return
  mcPushUndo()
  cur.phy = (kind === 'nr' || kind === 'nbiot') ? { kind } : null
  mcSave()
}
function mcSetMeta(key, raw) {
  const cur = mcCur.value
  if (!cur || cur.builtin) return
  const v = String(raw == null ? '' : raw).trim()
  mcPushUndo()
  const m = Object.assign({}, cur.meta || null)
  if (key === 'bler') { const n = parseFloat(v); if (isFinite(n) && n > 0 && n < 1) m.bler = n; else delete m.bler }
  else if (v) m[key] = v
  else delete m[key]
  cur.meta = Object.keys(m).length ? m : null
  mcSave()
}

/* ---- 撤销 / 重做：整库快照（六张表合起来也就几百行，够小）---- */
const mcUndoStack = [], mcRedoStack = []
const mcSnap = () => JSON.stringify(mcStds.value)
const mcApply = (s) => { mcStds.value = JSON.parse(s); if (!mcStds.value.some((x) => x.key === mcSel.value)) mcSel.value = mcStds.value[0]?.key || '' }
function mcPushUndo() { mcUndoStack.push(mcSnap()); if (mcUndoStack.length > 100) mcUndoStack.shift(); mcRedoStack.length = 0 }
function mcDropUndo() { mcUndoStack.pop() }
function mcUndo() { if (!mcUndoStack.length) return false; mcRedoStack.push(mcSnap()); mcApply(mcUndoStack.pop()); mcSave(); return true }
function mcRedo() { if (!mcRedoStack.length) return false; mcUndoStack.push(mcSnap()); mcApply(mcRedoStack.pop()); mcSave(); return true }

/* ---- 剪贴板：制表符 > 逗号 > 整行一格。★不退回「按空白切」——
   MODCOD 名恒含空格（'QPSK 3/4'、'MCS0  QPSK  120/1024'），按空白切会把一个名字拆成三格。 ---- */
const mcSplit = (t) => (t.includes('\t') ? t.split('\t') : (t.includes(',') ? t.split(',') : [t])).map((x) => x.trim())
const mcLines = (t) => String(t || '').split(/\r?\n/).filter((l) => l.trim() !== '')
function mcPasteBlock(anchorId, startKey, text) {
  const cur = mcCur.value; if (!cur) return 0
  const grid = mcLines(text).map(mcSplit); if (!grid.length) return 0
  const c0 = Math.max(0, MODCOD_COLS.findIndex((c) => c.key === startKey))
  let idx = anchorId ? cur.rows.findIndex((r) => r.id === anchorId) : cur.rows.length
  if (idx < 0) idx = cur.rows.length
  for (const cells of grid) {
    if (idx >= cur.rows.length) cur.rows.push(emptyRow(cur.rows[cur.rows.length - 1], mcNewRowId()))
    const row = cur.rows[idx]
    cells.forEach((v, i) => { const c = MODCOD_COLS[c0 + i]; if (c) setCell(row, c.key, v) })
    idx++
  }
  return grid.length
}
function mcPasteAppend(text) {
  const cur = mcCur.value; if (!cur) return 0
  const grid = mcLines(text).map(mcSplit); if (!grid.length) return 0
  for (const cells of grid) {
    const row = emptyRow(cur.rows[cur.rows.length - 1], mcNewRowId())
    cells.forEach((v, i) => { const c = MODCOD_COLS[i]; if (c) setCell(row, c.key, v) })
    cur.rows.push(row)
  }
  return grid.length
}

// 网格列＝带枚举 options 的那份：调制方式与门限口径只能从列表里挑。
// used 把「本表已用到的调制方式」并进候选，否则用 M 现造出来的档（如 1024QAM）会从它自己那格的下拉里消失。
const MC_GRID_COLS = modcodGridCols(() => mcRows().map((r) => r.modulation))
const mcGrid = useGridSelect({
  gridId: 'mc',
  rows: mcRows,
  cols: () => MC_GRID_COLS,
  cellText: mcCellText,
  // 编辑框里显示的原文＝屏上显示的那一串：门限口径列存的是 'esno'，双击进编辑却蹦出个内部值
  // 就没法照着改了。setCell 那头两种写法都认，故所见即所改。
  cellRaw: mcCellText,
  onEdit: (id, key, val) => { const r = mcRows().find((x) => x.id === id); if (r) setCell(r, key, val) },
  onClear: (cells) => cells.forEach(({ rowId, key }) => { const r = mcRows().find((x) => x.id === rowId); if (r) setCell(r, key, '') }),
  cellEditable: mcCellEditable,     // 扩频增益只在 Es/N₀ 行开放（见 shared/modcodTable.js）
  onPasteBlock: mcPasteBlock,
  onPasteAppend: mcPasteAppend,
  onInsertRows: (at, n) => {
    const cur = mcCur.value; if (!cur) return 0
    for (let k = 0; k < n; k++) cur.rows.splice(at + k, 0, emptyRow(cur.rows[Math.max(0, at - 1)], mcNewRowId()))
    return n
  },
  onDeleteRows: (ids) => {
    const cur = mcCur.value; if (!cur) return 0
    const s = new Set(ids), before = cur.rows.length
    cur.rows = cur.rows.filter((r) => !s.has(r.id))
    return before - cur.rows.length
  },
  pushUndo: mcPushUndo, dropUndo: mcDropUndo, refresh: mcSave, undo: mcUndo, redo: mcRedo
})
function mcAddRow() {
  const cur = mcCur.value; if (!cur) return
  mcPushUndo(); cur.rows.push(emptyRow(cur.rows[cur.rows.length - 1], mcNewRowId())); mcSave()
}

/* ---- 标准的增 / 删 / 改名 / 恢复默认 ---- */
// 自建标准的 key 与主进程同一套（usr: + 最小空号）；主进程仍会兜底去重
function mcNewKey() {
  const taken = new Set(mcStds.value.map((s) => s.key))
  let n = 1
  while (taken.has('usr:' + n)) n++
  return 'usr:' + n
}
function mcUniqLabel(base) {
  const taken = new Set(mcStds.value.map((s) => s.label))
  if (!taken.has(base)) return base
  let k = 2
  while (taken.has(base + ' ' + k)) k++
  return base + ' ' + k
}
function mcAddStd() {
  mcPushUndo()
  const s = { key: mcNewKey(), label: mcUniqLabel('自定义标准'), builtin: false, modified: false, rows: [] }
  mcStds.value.push(s); mcSel.value = s.key
  mcSave(); mcRename(s)
}
async function mcRemoveStd(s) {
  if (!s || s.builtin) return
  if (!(await ask(`删除标准「${s.label}」（${s.rows.length} 条 MODCOD）？已引用它的载波配置会失去该档快选，配置中已填好的值不受影响。`))) return
  mcPushUndo()
  mcStds.value = mcStds.value.filter((x) => x.key !== s.key)
  if (mcSel.value === s.key) mcSel.value = mcStds.value[0]?.key || ''
  mcSave(); flash(`已删除标准「${s.label}」`)
}
async function mcResetStd(s) {
  if (!s || !s.builtin || !s.modified) return
  if (!(await ask(`把「${s.label}」恢复为软件内置的出厂表？本标准下的改动将全部丢弃。`))) return
  const r = api?.modcod?.reset ? await api.modcod.reset(s.key) : null
  if (!r || !r.ok) { flash('恢复失败：' + ((r && r.error) || '未知错误')); return }
  mcUndoStack.length = 0; mcRedoStack.length = 0
  await loadModcod(); flash(`已恢复「${s.label}」的出厂表`)
}
// 标准改名：内置标准也允许（存的是 key，改名不影响已存配置的引用）
const mcEdit = ref('')
const mcVal = ref('')
const mcInputEl = ref(null)
const setMcInput = (el) => { mcInputEl.value = el }
function mcRename(s) { mcEdit.value = s.key; mcVal.value = s.label; nextTick(() => { const el = mcInputEl.value; if (el) { el.focus(); el.select() } }) }
function mcCancelRename() { mcEdit.value = ''; mcVal.value = '' }
function mcCommitRename() {
  const s = mcStds.value.find((x) => x.key === mcEdit.value)
  const nm = mcVal.value.trim()
  mcEdit.value = ''
  if (!s || !nm || nm === s.label) return
  if (mcStds.value.some((x) => x !== s && x.label === nm)) { flash(`已有名为「${nm}」的标准`); return }
  mcPushUndo(); s.label = nm; mcSave()
}

/* ---- 调制方式：按「制式族 + 星座阶数 M」现造一个（挂在枚举下拉的底部插槽里）----
   内置那 11 项覆盖不到用户自家的体制（如 1024QAM），但「随便打一串字」又是最坏的出路：
   调制因子查不到就静默按 2 bit/符号算。故给一条受约束的生成路径 —— 族只有三个、
   M 必须是该族允许的 2 的整数次幂，两条都满足才给「用」。 */
const mcGenFam = ref('psk')
const mcGenOrder = ref('4')
const mcGenName = computed(() => composeModulation(mcGenFam.value, Number(mcGenOrder.value)))
const mcGenBits = computed(() => modFactorOf(mcGenName.value))
const mcGenRange = computed(() => { const o = ordersOf(mcGenFam.value); return o[0] + '–' + o[o.length - 1] })
const mcGenBad = computed(() => !isValidOrderFor(mcGenFam.value, Number(mcGenOrder.value)))
// 打开下拉时按该格现有的值把族与 M 摆好（改一个已有档时不必从头选）
watch(() => mcGrid.pick.open, (on) => {
  if (!on || mcGrid.pick.ri < 0 || mcGrid.pick.ci < 0) return   // ★ 不能写 !pick.ri：第 1 行的下标就是 0
  const col = MC_GRID_COLS[mcGrid.pick.ci]
  if (!col || col.key !== 'modulation') return
  const row = mcRows()[mcGrid.pick.ri]
  const p = row ? parseModulation(row.modulation) : null
  if (p) { mcGenFam.value = p.family; mcGenOrder.value = String(p.order) }
})
function mcSetGenFam(k) {
  mcGenFam.value = k
  // 换族后原来的 M 可能不在新族的范围里（8 对 APSK 就不成立），钳到最近的合法档
  const o = ordersOf(k), cur = Number(mcGenOrder.value)
  if (!o.includes(cur)) mcGenOrder.value = String(o.reduce((b, x) => (Math.abs(x - cur) < Math.abs(b - cur) ? x : b), o[0]))
}

/* ---- 整库 ⇄ Excel ---- */
async function mcExport() {
  if (!mcStds.value.length) return
  const r = await exportSheets({
    defaultName: modcodFileName(), title: '导出 MODCOD 表',
    style: 'report', sheets: modcodSheets(mcStds.value)
  })
  if (r && r.canceled) return
  if (r && r.ok) flashSaved(r)
  else flash('导出失败：' + ((r && r.error) || '未知错误'))
}
async function mcImport() {
  if (mcReadOnly.value) { flash('MODCOD 库文件损坏，导入已取消'); return }
  const r = await importWorkbook({ title: '导入 MODCOD 表' })
  if (!r || r.canceled) return
  if (!r.ok) { flash('导入失败：' + (r.error || '未知错误')); return }
  const incoming = standardsFromSheets(r.sheets)
  if (!incoming.length) { flash('该工作簿中未读取到 MODCOD 数据'); return }
  // 按标准名对号入座：对得上的整表替换，对不上的新建为自定义标准。
  // ★ 两把尺子都要试 —— Excel 的表名不许超 31 字符、不许带 `: \ / ? * [ ]`，故长名/带这些字符的
  //   自定义标准导出时表名必被改写。只比字面量的话，「导出→原样导回」会凭空多出一个重名标准而不是
  //   覆盖原来那个。第二把尺子 modcodSheetNames 预演一遍导出名，把改写过的名字认回原标准。
  const byExportName = modcodSheetNames(mcStds.value)
  const hit = [], add = [], taken = new Set()
  for (const it of incoming) {
    let t = mcStds.value.find((s) => s.label === it.name) || byExportName.get(it.name) || null
    if (t && taken.has(t.key)) t = null   // 一份工作簿里两张表指向同一个标准：只认第一张，其余当新建
    if (t) { taken.add(t.key); hit.push({ target: t, rows: it.rows }) } else add.push(it)
  }
  const parts = []
  if (hit.length) parts.push(`覆盖 ${hit.length} 个已有标准（${hit.map((h) => h.target.label).join('、')}）`)
  if (add.length) parts.push(`新建 ${add.length} 个自定义标准（${add.map((a) => a.name).join('、')}）`)
  if (!(await ask(`将${parts.join('，')}。继续？`))) return
  mcPushUndo()
  for (const h of hit) h.target.rows = h.rows.map((x) => ({ ...x, id: mcNewRowId() }))
  for (const a of add) {
    mcStds.value.push({ key: mcNewKey(), label: mcUniqLabel(a.name || '导入标准'), builtin: false, modified: false, rows: a.rows.map((x) => ({ ...x, id: mcNewRowId() })) })
  }
  if (add.length) mcSel.value = mcStds.value[mcStds.value.length - 1].key
  else if (hit.length) mcSel.value = hit[0].target.key
  mcSave()
  const bad = rejectedModulations(incoming)
  const tail = bad.length ? `；${bad.length} 种调制方式不认得，相关行已跳过：${bad.slice(0, 3).join('、')}${bad.length > 3 ? ' …' : ''}` : ''
  flash(`已导入：${hit.length} 个覆盖 · ${add.length} 个新建 · 共 ${incoming.reduce((n, s) => n + s.rows.length, 0)} 条 MODCOD${tail}`)
}

const fpMiniDeviceId = ref('')
onMounted(() => {
  loadOmm(); loadCustomGroups(); loadCustomConsts(); loadGxt(); loadPreset(); loadFreqPlans(); loadModcod(); loadExtGrd()
  // 「发送到小程序」的凭证与本机ID（缺凭证时按钮仍在，点开即说明原因，不静默失效）
  api?.share?.configured?.().then((v) => { fpMiniConfigured.value = !!v }).catch(() => {})
  api?.app?.deviceId?.().then((v) => { fpMiniDeviceId.value = String(v || '') }).catch(() => {})
  window.addEventListener('storage', onStorage)
})
onBeforeUnmount(() => { window.removeEventListener('storage', onStorage); clearTimeout(_msgT) })
// 频率计划在独立窗口编辑，改动不会回推本页 —— 切回本页签时重新拉一次索引，
// 免得用户编辑完回来看到的还是旧的转发器数/更新时间。链路预算导入的方向图同理（卫星条目名在那边改）。
watch(tab, (t) => { if (t === 'freqplan') loadFreqPlans(); else if (t === 'grd') loadExtGrd() })

// F2 = 改名选中行（资源管理器口径）。捕获阶段收：文件管理开着时 F2 一律不漏给背后页面（星座栏的 F2 改名）。
// 例外：MODCOD 表格里的 F2 是「编辑单元格」，放给表格自己收，冒泡到 .dlg 再截停（onDlgKey）。
function onF2(e) {
  const t = e.target
  if (tab.value === 'modcod' && t && t.closest && t.closest('.mcgrid')) return
  if (bsSnap.value || bimOpen.value) return   // 可编程导出 / 导入开着：F2 归它（脚本改名 / 编辑器重命名符号）
  e.stopPropagation()
  if (e.isComposing || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
  if (t && t.matches && t.matches('input, textarea, select')) return
  if (confirmState.open || expMenu.value.key || fpMiniOpen.value || fmImport.value || fmExport.value) return   // 上面压着别的框
  if (renameSelected()) e.preventDefault()
}
function onDlgKey(e) { if (e.key === 'F2') e.stopPropagation() }

// Esc 由内到外逐层关：删除确认 → 导出菜单 → 发送到小程序 → 文件管理本身。捕获阶段先收，不漏给下面的画布；
// 输入法组字中的 Esc 是取消组字。发送到小程序开着时只拦住冒泡，关它交给它自己的 Esc（上传中它不关）；
// MODCOD 表格开着下拉 / 右键菜单时留给表格自己收；输入框里的 Esc 留给行内改名的「取消」。
function onKey(e) {
  // 卫星子弹窗由主界面持有，仍归文件管理这一层管理，Esc 先关它，F2 不改背后的文件。
  if (grdSatModalOpen()) {
    if (e.key === 'F2') { e.stopPropagation(); return }
    if (e.key === 'Escape' && !e.isComposing) { e.stopPropagation(); e.preventDefault(); fileBridge.grdActions.closeSatModal() }
    return
  }
  if (e.key === 'F2') { onF2(e); return }
  if (e.key !== 'Escape' || e.isComposing) return
  if (confirmState.open) { e.stopPropagation(); e.preventDefault(); answerConfirm(false); return }
  if (expMenu.value.key) { e.stopPropagation(); expMenu.value = { key: '', x: 0, y: 0, ant: null }; return }
  // 上面压着 AppDialog 外壳的框（发送到小程序 / 导入星历 / 导出星历）：Esc 归它（AppDialog 在冒泡段收），这里不拦也不关自己
  if (fpMiniOpen.value || fmImport.value || fmExport.value || bsSnap.value || bimOpen.value) return
  if (mcGrid.pick.open || mcGrid.menu.open) return
  if (e.target && e.target.matches && e.target.matches('input, textarea, select')) return
  e.stopPropagation()
  emit('close')
}
onMounted(() => window.addEventListener('keydown', onKey, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey, true))
</script>

<template>
  <div class="mask">
    <div class="dlg" role="dialog" aria-modal="true" @keydown="onDlgKey">
      <header class="dhd">
        <span class="dt">文件管理</span>
        <button class="winx" type="button" aria-label="关闭" title="关闭" @click="emit('close')">
          <Icon name="x" :size="12" />
        </button>
      </header>

      <div class="wrap">
        <nav class="rail">
          <button class="rb" :class="{ on: tab === 'omm' }" :aria-pressed="(tab === 'omm') ? 'true' : 'false'" @click="tab = 'omm'">轨道星历</button>
          <button class="rb" :class="{ on: tab === 'grd' }" :aria-pressed="(tab === 'grd') ? 'true' : 'false'" @click="tab = 'grd'">天线方向图</button>
          <button class="rb" :class="{ on: tab === 'freqplan' }" :aria-pressed="(tab === 'freqplan') ? 'true' : 'false'" @click="tab = 'freqplan'">频率计划</button>
          <button class="rb" :class="{ on: tab === 'modcod' }" :aria-pressed="(tab === 'modcod') ? 'true' : 'false'" @click="tab = 'modcod'">MODCOD 表</button>
          <button class="rb" :class="{ on: tab === 'gxt' }" :aria-pressed="(tab === 'gxt') ? 'true' : 'false'" @click="tab = 'gxt'">波束地图管理</button>
        </nav>

        <div class="pane" :class="{ fill: tab === 'modcod' }">
          <!-- ① OMM -->
          <section v-if="tab === 'omm'">
            <!-- 自定义卫星：逐条配置，各自导出/删除。自建星座(场景历元，只读镜像) + 导入组(文件历元) -->
            <div class="secbar">
              <span class="sect">自定义卫星</span>
              <span class="spacer"></span>
              <button class="mini imp" :disabled="customBusy" @click="importCustom">{{ customBusy ? '导入中…' : '导入星历' }}</button>
            </div>
            <div class="clist">
              <!-- ① 自建星座（Walker，历元=场景历元）：只读镜像，在「星座3D」增删；可逐座导出/改名 -->
              <div v-if="customConsts.length" class="csub">自建星座 · {{ customConsts.length }} 座 · 场景历元</div>
              <div v-for="c in customConsts" :key="'k' + c.id" class="crow" :class="{ on: sel === 'k:' + c.id }" @click="sel = 'k:' + c.id">
                <span class="cdot" :style="{ background: c.color }"></span>
                <input v-if="ren === 'k:' + c.id" class="ci cnmedit" :ref="setRenEl" v-model="renVal" @keydown="onRenKey" @blur="commitRen('blur')" />
                <template v-else>
                  <span class="cnm" data-i18n-skip>{{ c.name }}</span>
                  <span class="cmeta" title="在主窗口「星座」视图中管理">{{ c.incl.toFixed(1) }}° · {{ c.count }} 颗</span>
                  <span class="cops">
                    <button class="mini ghost icn" title="重命名（F2）" @click="startRen('k:' + c.id, c.name)"><Icon name="pencil" :size="12" /></button>
                    <button class="mini ghost" @click="exportConstellation(c)">导出</button>
                  </span>
                </template>
              </div>
              <!-- ② 导入组（每个 OMM/TLE 文件一组，历元=文件内）：逐组导出/删除/改名 -->
              <div v-if="customGroups.length" class="csub">导入组 · {{ customGroups.length }} 组 · 文件历元</div>
              <div v-for="g in customGroups" :key="'g' + g.id" class="crow" :class="{ on: sel === 'g:' + g.id }" @click="sel = 'g:' + g.id">
                <span class="cdot imp"></span>
                <input v-if="ren === 'g:' + g.id" class="ci cnmedit" :ref="setRenEl" v-model="renVal" @keydown="onRenKey" @blur="commitRen('blur')" />
                <template v-else>
                  <span class="cnm" data-i18n-skip>{{ g.name }}</span>
                  <span class="cmeta">{{ fmtGroupMeta(g) }}</span>
                  <span class="cops">
                    <button class="mini ghost icn" title="重命名（F2）" @click="startRen('g:' + g.id, g.name)"><Icon name="pencil" :size="12" /></button>
                    <button v-if="g.kind === 'ephem'" class="mini ghost" title="把组中的星对应到已有卫星（编目 / 自定义 / 别的导入星），或取消对应" @click="rebindGroup(g)">对应…</button>
                    <button class="mini ghost" @click="exportGroup(g)">导出</button>
                    <button class="mini del" @click="removeCustomGroup(g)">删除</button>
                  </span>
                </template>
              </div>
              <div v-if="!hasCustomAny" class="cempty">暂无自定义卫星。</div>
            </div>

            <div class="secbar top"><span class="sect">内置星座组</span></div>
            <table class="tbl">
              <thead><tr><th>星座组</th><th>卫星数</th><th>更新时间</th><th>状态</th><th></th></tr></thead>
              <tbody>
                <tr v-for="row in ommRows" :key="row.key">
                  <td class="nm">{{ OMM_LABELS[row.key] || row.key }}</td>
                  <td>{{ ommAvail(row) ? row.count : '—' }}</td>
                  <td class="dim">{{ fmtTime(row.mtime) }}</td>
                  <td><span class="badge" :class="{ off: !ommAvail(row), bundled: row.source === 'bundled' }">{{ ommStatus(row) }}</span></td>
                  <td class="ops">
                    <button class="mini" :disabled="ommBusy === row.key" @click="importOmm(row)">{{ ommBusy === row.key ? '导入中…' : '导入替换' }}</button>
                    <button class="mini ghost" :disabled="!ommAvail(row)" @click="exportOmm(row)">导出</button>
                  </td>
                </tr>
              </tbody>
            </table>

            <div class="secbar top"><span class="sect">卫星编目（SATCAT）</span></div>
            <table class="tbl">
              <thead><tr><th>编目</th><th>条数</th><th>数据时间</th><th>状态</th><th></th></tr></thead>
              <tbody>
                <tr v-if="satcatRow">
                  <td class="nm" title="CelesTrak 卫星编目：全部空间目标的所有者 / 类型 / 状态 / 发射与陨落日期 / 轨道概要">CelesTrak SATCAT</td>
                  <td>{{ ommAvail(satcatRow) ? satcatRow.count : '—' }}</td>
                  <td class="dim">{{ fmtTime(satcatRow.mtime) }}</td>
                  <td><span class="badge" :class="{ off: !ommAvail(satcatRow), bundled: satcatRow.source === 'bundled' }">{{ ommStatus(satcatRow) }}</span></td>
                  <td class="ops">
                    <button class="mini" :disabled="ommBusy === satcatRow.key" @click="importOmm(satcatRow)">{{ ommBusy === satcatRow.key ? '导入中…' : '导入替换' }}</button>
                    <button class="mini ghost" :disabled="!ommAvail(satcatRow)" @click="exportOmm(satcatRow)">导出</button>
                  </td>
                </tr>
                <tr v-else><td colspan="5" class="dim">尚无卫星编目。</td></tr>
              </tbody>
            </table>
          </section>

          <!-- ② GRD -->
          <section v-else-if="tab === 'grd'">
            <div v-if="!grdApi" class="empty-hint">GRD 数据尚未加载。</div>
            <template v-else>
              <div class="addbar sub">
                <button class="mini imp" @click="openAddGrdSat"><Icon name="plus" :size="12" /> 添加卫星</button>
              </div>
              <div v-if="!grdSats.length" class="empty-hint">暂无卫星。</div>
              <div v-else class="tree">
                <div v-for="sat in grdSats" :key="sat.folder" class="tnode">
                  <div class="trow sat">
                    <span class="tname">{{ sat.satName }}</span>
                    <span class="tcount">{{ grdLonText(sat) }}{{ sat.antennas.length }} 天线</span>
                    <span class="trops">
                      <button class="mini" @click="openEditGrdSat(sat)">编辑</button>
                      <button class="mini" title="导入 GRASP GRD / ACP4 / Eutelsat 方向图（可多选，每文件一根天线）" @click="importGrd(sat)"><Icon name="plus" :size="12" /> 导入方向图文件</button>
                      <button class="mini del" @click="removeGrdSat(sat)">删除卫星</button>
                    </span>
                  </div>
                  <div v-for="a in sat.antennas" :key="a.name" class="trow ant" :class="{ on: sel === 'a:' + grdKeyOf(sat, a) }" @click="sel = 'a:' + grdKeyOf(sat, a)">
                    <input v-if="ren === 'a:' + grdKeyOf(sat, a)" class="ci wide" :ref="setRenEl" v-model="renVal" @keydown="onRenKey" @blur="commitRen('blur')" />
                    <template v-else>
                      <span class="tname" data-i18n-skip>{{ a.name }}</span>
                      <span class="tmeta" :title="srcTitle(a)">{{ a.beams }} 波束 · {{ srcLabel(a) }}<template v-if="a.peakDb != null"> · 峰值 {{ Number(a.peakDb).toFixed(1) }} dB</template></span>
                      <span class="trops">
                        <button class="mini ghost icn" title="重命名（F2）" @click="startRen('a:' + grdKeyOf(sat, a), a.name)"><Icon name="pencil" :size="12" /></button>
                        <button class="mini ghost" :disabled="!a.imported" title="导出为 GRASP GRD / STK / ACP4 / Eutelsat" @click="toggleExpMenu($event, sat, a)">导出</button>
                        <button class="mini del" @click="removeGrdAnt(sat, a)">删除</button>
                      </span>
                    </template>
                  </div>
                  <div v-if="!sat.antennas.length" class="noant">暂无天线。</div>
                </div>
              </div>
            </template>
            <!-- 计算窗自存的方向图（链路预算 / 干扰分析导入）：不在天线树里，单列；可导出 / 删除。
                 不给改名：链路预算按「条目 folder|天线名」引用，改名即断匹配。 -->
            <template v-for="xg in extGrdGroups" :key="xg.key">
              <div class="secbar top"><span class="sect">{{ xg.label }}</span></div>
              <div class="tree">
                <div v-for="nd in xg.nodes" :key="nd.folder" class="tnode">
                  <div class="trow sat">
                    <span class="tname" :class="{ orphanname: nd.orphan }">{{ nd.label }}</span>
                    <span class="tcount">{{ nd.antennas.length }} 天线</span>
                  </div>
                  <div v-for="a in nd.antennas" :key="a.name" class="trow ant" :class="{ on: sel === extKeyOf(xg.key, nd, a) }" @click="sel = extKeyOf(xg.key, nd, a)">
                    <span class="tname" data-i18n-skip>{{ a.name }}</span>
                    <span class="tmeta">{{ a.beams }} 波束 · {{ fileBase(a.file) }}</span>
                    <span class="trops">
                      <button class="mini ghost" title="导出为 GRASP GRD / STK / ACP4 / Eutelsat" @click="toggleExpMenu($event, nd, a)">导出</button>
                      <button class="mini del" @click="removeExtAnt(xg.key, nd, a)">删除</button>
                    </span>
                  </div>
                </div>
              </div>
            </template>
          </section>

          <!-- ②b 频率计划 -->
          <section v-else-if="tab === 'freqplan'">
            <div class="addbar">
              <button class="mini imp" @click="openFreqPlanWin('')"><Icon name="layers" :size="12" /> 打开频率计划工作台</button>
              <button class="mini ghost" @click="importFreqPlanJson"><Icon name="file-import" :size="12" /> 导入 JSON…</button>
            </div>

            <div v-if="!fpSats.length && !fpRows.length" class="empty-hint">暂无卫星。</div>
            <div v-else class="tree">
              <div v-for="g in fpGroups" :key="g.folder || 'none'" class="tnode">
                <div class="trow sat">
                  <span class="tname" :class="{ orphanname: g.orphan }">{{ g.label }}</span>
                  <span class="tcount">{{ g.plans.length }} 份计划</span>
                  <span class="trops">
                    <button v-if="!g.orphan" class="mini" :disabled="fpBusy" @click="addFreqPlan(g)"><Icon name="plus" :size="12" /> 新建计划</button>
                  </span>
                </div>
                <div v-for="e in g.plans" :key="e.id" class="trow ant" :class="{ on: sel === 'f:' + e.id }" @click="sel = 'f:' + e.id" @dblclick="ren !== 'f:' + e.id && openFreqPlanWin(e.id)">
                  <input v-if="ren === 'f:' + e.id" class="ci wide" :ref="setRenEl" v-model="renVal" @keydown="onRenKey" @blur="commitRen('blur')" />
                  <template v-else>
                    <span class="tname" data-i18n-skip>{{ e.name }}</span>
                    <span class="tmeta">{{ fmtFpMeta(e) }}</span>
                    <span class="trops" @dblclick.stop>
                      <button class="mini" @click="openFreqPlanWin(e.id)">打开</button>
                      <button class="mini ghost icn" title="重命名（F2）" @click="startRen('f:' + e.id, e.name)"><Icon name="pencil" :size="12" /></button>
                      <button class="mini ghost" title="导出为 JSON（可交换 / 备份）" @click="exportFreqPlan(e)">导出</button>
                      <button class="mini ghost" :disabled="fpBusy" title="生成只读快照并上传，返回 8 位密钥；在小程序「工具栏 · 频率计划」输入该密钥即可查看。快照对应当前版式，计划变更后需重新发送" @click="sendFreqPlanToMini(e)">发送到小程序</button>
                      <button class="mini del" @click="removeFreqPlan(e)">删除</button>
                    </span>
                  </template>
                </div>
                <div v-if="!g.plans.length" class="noant">暂无频率计划。</div>
              </div>
            </div>
          </section>

          <!-- ④ MODCOD 表（调制编码标准库）-->
          <section v-else-if="tab === 'modcod'" class="mcsec">
            <div class="addbar">
              <button class="mini imp" @click="mcAddStd"><Icon name="plus" :size="12" /> 新建标准</button>
              <span class="spacer"></span>
              <button class="mini ghost" title="一个标准一张工作表，表名即标准名：名字对得上的整表替换，对不上的新建为自定义标准" @click="mcImport"><Icon name="file-import" :size="12" /> 导入 Excel…</button>
              <button class="mini ghost" :disabled="!mcStds.length" @click="mcExport">导出 Excel</button>
            </div>

            <div class="mctabs">
              <button v-for="s in mcStds" :key="s.key" class="mctab" :class="{ on: s.key === mcSel }" :aria-pressed="(s.key === mcSel) ? 'true' : 'false'"
                      :title="s.rows.length + ' 条 MODCOD'" @click="mcSel = s.key">
                <span data-i18n-skip>{{ s.label }}</span><i class="mcn">{{ s.rows.length }}</i>
                <em v-if="s.modified" class="mcmod" title="已改写"></em>
              </button>
            </div>

            <div v-if="!mcCur" class="empty-hint">暂无标准。</div>
            <template v-else>
              <div class="mcbar">
                <input v-if="mcEdit === mcCur.key" class="ci wide" :ref="setMcInput" v-model="mcVal"
                       @keydown.enter="mcCommitRename" @keydown.esc="mcCancelRename" @blur="mcCommitRename" />
                <template v-else>
                  <span class="mcname" data-i18n-skip>{{ mcCur.label }}</span>
                  <button class="mini ghost icn" title="重命名（F2）" @click="mcRename(mcCur)"><Icon name="pencil" :size="12" /></button>
                  <span v-if="mcCur.builtin" class="badge">内置</span>
                </template>
                <span class="spacer"></span>
                <button v-if="mcCur.builtin" class="mini ghost" :disabled="!mcCur.modified" @click="mcResetStd(mcCur)">恢复默认</button>
                <button v-else class="mini del" @click="mcRemoveStd(mcCur)">删除标准</button>
              </div>
              <!-- 标准级属性：体制骨架决定这张表的门限按什么口径用（3GPP 走每 RE SNR、噪声带宽 =
                   占用带宽），门限条件是厂家给表时随表附的那几项，只进 title 与报表，不参与计算。
                   内置标准的这两项是标准属性、跟着版本走，故只读。 -->
              <div class="mcstd">
                <label class="mcstd-f" title="该表门限采用的物理层口径：NR / NB-IoT 走每资源元素 SNR（噪声带宽 = 占用带宽），无 = 走 DVB 那条换算链">
                  <span class="mcstd-l">体制</span>
                  <select class="ci" :value="mcCur.phy ? mcCur.phy.kind : ''" :disabled="mcCur.builtin" @change="mcSetPhy($event.target.value)">
                    <option v-for="k in PHY_KINDS" :key="k.value" :value="k.value">{{ k.label }}</option>
                  </select>
                </label>
                <label class="mcstd-f" title="门限那一列对应的首传误块率目标（0.1 = 10%）"><span class="mcstd-l">BLER</span>
                  <input class="ci" :value="mcCur.meta && mcCur.meta.bler != null ? mcCur.meta.bler : ''" :readonly="mcCur.builtin"
                         placeholder="0.1" @change="mcSetMeta('bler', $event.target.value)" />
                </label>
                <label class="mcstd-f" title="门限那一列的信道条件（AWGN / NTN-TDL-D …）"><span class="mcstd-l">信道</span>
                  <input class="ci" :value="(mcCur.meta && mcCur.meta.channel) || ''" :readonly="mcCur.builtin"
                         placeholder="AWGN" @change="mcSetMeta('channel', $event.target.value)" />
                </label>
                <label class="mcstd-f" title="门限那一列的码块规模条件（小码块通常还要高 0.3~2.2 dB）"><span class="mcstd-l">码块</span>
                  <input class="ci" :value="(mcCur.meta && mcCur.meta.block) || ''" :readonly="mcCur.builtin"
                         placeholder="≥3000 bit" @change="mcSetMeta('block', $event.target.value)" />
                </label>
                <label class="mcstd-f wide" :title="mcSrcTip"><span class="mcstd-l">来源</span>
                  <input class="ci" :value="(mcCur.meta && mcCur.meta.source) || ''" :readonly="mcCur.builtin"
                         @change="mcSetMeta('source', $event.target.value)" />
                </label>
              </div>
              <ExcelGrid class="mcgrid" :grid="mcGrid" :cols="MC_GRID_COLS" :text="mcCellText" :cell-tip="mcCellTip" :cell-class="mcCellClass"
                         :head-tip="(c) => c.tip || c.label" empty-text="暂无 MODCOD。"
                         add-label="添加 MODCOD" del-label="删除所选行" @add="mcAddRow">
                <template #pick-foot="{ col, apply }">
                  <div v-if="col && col.key === 'modulation'" class="mcgen">
                    <div class="mcgen-r">
                      <button v-for="f in MOD_FAMILIES" :key="f.key" type="button" class="mcgen-f"
                              :class="{ on: mcGenFam === f.key }" :aria-pressed="(mcGenFam === f.key) ? 'true' : 'false'" @click="mcSetGenFam(f.key)">{{ f.label }}</button>
                    </div>
                    <div class="mcgen-r">
                      <label class="mcgen-m">M<input class="ci" v-model="mcGenOrder" @keydown.enter="mcGenName && apply(mcGenName)" /></label>
                      <span v-if="mcGenBad" class="mcgen-o bad">须为 {{ mcGenRange }} 内 2 的整数次幂</span>
                      <span v-else class="mcgen-o">{{ mcGenName }} · {{ mcGenBits }} bit/符号</span>
                      <button type="button" class="mini imp" :disabled="mcGenBad" @click="apply(mcGenName)">用</button>
                    </div>
                  </div>
                </template>
              </ExcelGrid>
            </template>
          </section>

          <!-- ③ GXT -->
          <section v-else-if="tab === 'gxt'">

            <div class="addbar">
              <button class="mini imp" title="GXT / KML / KMZ / GXT 结构 JSON 直接识别；GeoJSON / CSV / Shapefile / MapInfo / 基带网管 CONSTELLATION_OPT 及用户导入脚本声明过的格式按脚本识别；无法识别的文件转入可编程导入" @click="importGxtBatch">导入…</button>
              <button class="mini ghost" title="以脚本解析任意格式的波束地图文件（私有格式 / 第三方格式），导入覆盖库" @click="openBeamImport">可编程导入…</button>
              <span class="spacer"></span>
              <button class="mini ghost" :disabled="!bsAnyData || bsBusy" title="以脚本处理覆盖库中全部已导入数据的波束，按自定义格式导出" @click="openBeamScript({ kind: 'all' })">可编程导出…</button>
              <button class="mini ghost" :disabled="!canExportCurrent" title="将 3D 页当前绘制的覆盖（GXT/GRD 来源）转为 GXT 文件导出" @click="exportCurrentGxt">当前覆盖转为 GXT 导出</button>
              <button class="mini ghost" :disabled="!canScriptCurrent || bsBusy" title="以脚本处理 3D 页当前绘制的覆盖等值线、波束中心、多边形和标记，按自定义格式导出" @click="openBeamScript({ kind: 'drawing' })">当前覆盖可编程导出…</button>
            </div>
            <div class="addbar sub">
              <span class="dimnote">或手动新建：</span>
              <input class="ci" v-model="newSat.name" placeholder="卫星名" @keydown.enter="addGxtSat" />
              <input class="ci nar" v-model="newSat.lon" placeholder="经度°E" @keydown.enter="addGxtSat" />
              <button class="mini ghost" @click="addGxtSat"><Icon name="plus" :size="12" /> 空白卫星</button>
            </div>

            <div v-if="!allSats.length" class="empty-hint">暂无覆盖数据。</div>
            <div v-else class="tree">
              <div v-for="sat in allSats" :key="sat.key" class="tnode">
                <div class="trow sat clk" @click="toggleSat(sat.key)">
                  <span class="tw"><Icon name="chevron-down" class="disc" :class="{ shut: !(gxtExpanded[sat.key]) }" :size="12" /></span>
                  <span class="tname" data-i18n-skip>{{ sat.name }}</span>
                  <span class="tcount">{{ (sat.lon != null ? (fmtGeoSlot(Number(sat.lon)) || sat.lon + '°') + ' · ' : '') }}{{ sat.beams.length }} 波束</span>
                  <span class="trops" @click.stop>
                    <button class="mini" @click="openAddBeam(sat)"><Icon name="plus" :size="12" /> 波束</button>
                    <button class="mini ghost" :disabled="!sat.beams.some((b) => b.file) || bsBusy" title="以脚本处理该卫星全部已导入数据的波束，按自定义格式导出" @click="openBeamScript({ kind: 'sat', sat: sat.key })">可编程导出…</button>
                    <button class="mini del" @click="removeGxtSat(sat)">删除卫星</button>
                  </span>
                </div>
                <template v-if="gxtExpanded[sat.key]">
                  <div v-if="sat.userSatId && addBeamFor === sat.userSatId" class="addbeam">
                    <input class="ci" :ref="setBeamInput" v-model="newBeam.name" placeholder="波束名" @keydown.enter="addGxtBeam(sat)" />
                    <select class="ci nar" v-model="newBeam.type"><option>EIRP</option><option>GT</option></select>
                    <input class="ci nar" v-model="newBeam.band" placeholder="频段 Ku" @keydown.enter="addGxtBeam(sat)" />
                    <button class="mini" @click="addGxtBeam(sat)">确定</button>
                    <button class="mini ghost" @click="addBeamFor = ''">取消</button>
                  </div>
                  <div v-for="beam in sat.beams" :key="beam.key" class="trow ant">
                    <span class="tname" data-i18n-skip>{{ beam.name }}</span>
                    <span class="tmeta">
                      <template v-if="beam.source === 'preset'">{{ beam.type }}<template v-if="beam.band"> · {{ beam.band }}</template> · {{ beam.meta }}</template>
                      <template v-else-if="beam.file">{{ beam.type }}<template v-if="beam.band"> · {{ beam.band }}</template> · {{ beam.contours }} 等值线<template v-if="srcTag(beam.sourceFormat)"> · {{ srcTag(beam.sourceFormat) }}</template> · {{ fmtTime(beam.importedAt) }}</template>
                      <template v-else><span class="dim">未导入数据</span></template>
                    </span>
                    <span class="trops">
                      <button v-if="beam.source === 'user'" class="mini" @click="importGxtToBeam(sat, beam)">{{ beam.file ? '重新导入' : '导入 GXT / KML / JSON' }}</button>
                      <button class="mini ghost" :disabled="beam.source === 'user' && !beam.file" @click="exportBeam(sat, beam)">导出 GXT</button>
                      <button class="mini ghost" :disabled="!beam.file" @click="exportBeamKml(sat, beam)">导出 KML</button>
                      <button class="mini ghost" :disabled="!beam.file || bsBusy" @click="openBeamScript({ kind: 'beam', sat: sat.key, beam: beam.key })">可编程导出…</button>
                      <button class="mini del" @click="removeGxtBeam(sat, beam)">删除</button>
                    </span>
                  </div>
                  <div v-if="!sat.beams.length" class="noant">暂无波束。</div>
                </template>
              </div>
            </div>
          </section>
        </div>
      </div>

      <footer class="dft">
        <span class="msg" :title="msg">
          <span class="msg-t">{{ msg }}</span>
          <template v-if="msg && msgFile && hasFilesApi">
            <a class="msg-a" @click="openOut">打开</a><a class="msg-a" @click="revealOut">在文件夹中显示</a>
          </template>
        </span>
        <button class="ok" @click="emit('close')">关闭</button>
      </footer>
    </div>
    <EphemImportDialog v-if="fmImport" :previews="fmImport.previews" :mode="fmImport.mode" :search-sats="searchSats" :z="2200"
      @commit="(list) => (fmImport && fmImport.mode === 'rebind' ? commitRebind(list) : commitImport(list))" @close="cancelImport" />
    <EphemExportDialog v-if="fmExport" :title="fmExport.title" :items="fmExport.items" :group="fmExport.group" :source-format="fmExport.sourceFormat"
      :defaults="fmExport.defaults" :z="2200" @done="onExportDone" @close="fmExport = null" />
    <MiniSendDialog v-model:open="fpMiniOpen" :build="() => fpMiniPack || { name: '', items: [] }"
      :device-id="fpMiniDeviceId" :configured="fpMiniConfigured" @toast="flash" />
    <BeamScriptDialog v-if="bsSnap" :snapshot="bsSnap" :recollect="bsRecollect" layer="pop" @close="bsSnap = null" />
    <BeamImportDialog v-if="bimOpen" :files="bimFiles" layer="pop" @imported="onBeamImported" @close="bimOpen = false" />
    <template v-if="expMenu.key">
      <div class="expback menu-mask" @click="expMenu = { key: '', x: 0, y: 0, ant: null }"></div>
      <div class="expmenu menu" role="menu" :style="{ left: expMenu.x + 'px', top: expMenu.y + 'px' }">
        <button v-for="f in EXP_FMTS" :key="f.id" type="button" class="menu-item" role="menuitem" @click="doExport(f.id)">{{ f.label }}</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
/* 遮罩瞬时出现（压在画布上不做淡入）；框体 160ms 升入，出场瞬时 */
.mask { position: fixed; inset: 0; z-index: var(--z-dialog); background: var(--scrim); display: flex; align-items: center; justify-content: center; }
.dlg { position: relative; width: 980px; max-width: calc(100vw - 32px); height: 680px; max-height: calc(100vh - 64px); display: flex; flex-direction: column;
  background: var(--surface); border: 1px solid var(--border-strong); border-radius: var(--r-card); box-shadow: var(--shadow-3); overflow: hidden;
  animation: ui-dlg-in var(--dur-3) var(--ease-out); }
.dhd { display: flex; align-items: stretch; justify-content: space-between; border-bottom: 1px solid var(--border); }
.dt { font-family: var(--font-serif); font-size: var(--fs-5); padding: 12px 16px; align-self: center; }
/* Windows 风格关闭：整块矩形热区，悬停变红；右上内圆角 = 框体圆角 − 1px */
.winx { width: 44px; align-self: stretch; border: 0; background: transparent; color: var(--text-muted); cursor: pointer; display: flex; align-items: center; justify-content: center; transition: var(--t-state);
  border-top-right-radius: calc(var(--r-card) - 1px); }
.winx:hover { background: #c42b1c; color: #fff; }
.wrap { flex: 1; min-height: 0; display: flex; }
.rail { width: 128px; flex: none; padding: 8px; border-right: 1px solid var(--border); display: flex; flex-direction: column; gap: 2px; }
/* 左栏：悬停 = 灰底，选中 = 纸底 + 贴左缘 2px 机位色竖条（内阴影画，不占盒宽；左内距 13 = 原 2px 边 + 11，文字不动） */
.rb { display: flex; align-items: center; padding: 8px 11px 8px 13px; border: 0; background: transparent; color: var(--text-muted);
  text-align: left; cursor: pointer; border-radius: 0 var(--r-ctl) var(--r-ctl) 0; font-size: var(--fs-4); }
.rb:hover { background: var(--wash-hover); color: var(--text); }
.rb.on { background: var(--bg); color: var(--text); box-shadow: inset 2px 0 0 var(--accent-ui); transition-duration: 0s; }
/* 右内距 6 + 常驻滚动槽 10 = 16：换页签时内容不因滚动条出没而横跳 */
.pane { flex: 1; min-width: 0; overflow: auto; padding: 14px 6px 14px 16px; scrollbar-gutter: stable; }
.tbl { width: 100%; border-collapse: collapse; font-size: var(--fs-4); }
.tbl th { text-align: left; color: var(--text-faint); font-weight: 500; padding: 6px 8px; border-bottom: 1px solid var(--border-strong); font-size: var(--fs-3); }
.tbl td { padding: 7px 8px; border-bottom: 1px solid var(--border); color: var(--text); }
/* 三线表：表头线与末行线走结构色，行间细线维持；数量列右对齐等宽数字；首末列与上方分区标题 / 行 4px 缩进对齐 */
.tbl tbody tr:last-child td { border-bottom-color: var(--border-strong); }
.tbl th:nth-child(2), .tbl td:nth-child(2) { text-align: right; padding-right: 20px; font-variant-numeric: tabular-nums; }
.tbl th:first-child, .tbl td:first-child { padding-left: 4px; }
.tbl th:last-child, .tbl td:last-child { padding-right: 4px; }
.tbl td.nm { font-weight: 600; }
.tbl td.dim, .dim { color: var(--text-faint); }
.tbl td.dim[colspan] { font-size: var(--fs-3); }
.tbl td.ops { text-align: right; white-space: nowrap; }
.badge { font-size: var(--fs-2); padding: 1px 7px; border-radius: var(--r-ctl); border: 1px solid var(--border); background: transparent; color: var(--text-muted); }
.badge.off { color: var(--text-faint); }
/* 内置兜底快照：区别于「已缓存」（用户联网数据），用低调蓝调描边表示软件自带 */
.badge.bundled { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 45%, var(--border)); }
/* 统一低调描边按钮（去掉满屏亮色实心），主次靠位置与标签区分。一律 --h-ctl 定高，与同行输入框齐平；
   过渡与按下罩走全局 button 口径，这里不另写 */
.mini { height: var(--h-ctl); padding: 0 10px; margin-left: 6px; font-size: var(--fs-3); white-space: nowrap;
  display: inline-flex; align-items: center; justify-content: center; gap: 4px; cursor: pointer; border-radius: var(--r-ctl);
  background: var(--bg); border: 1px solid var(--border); color: var(--text-muted); }
.mini:hover { color: var(--text); border-color: var(--line-hover); }
.mini:disabled { opacity: .4; cursor: not-allowed; }
.mini:disabled:hover { color: var(--text-muted); border-color: var(--border); }
.mini.ghost { color: var(--text-muted); }
.mini.del { color: var(--text-muted); }
.mini.del:hover { color: var(--danger); border-color: var(--danger); }
.empty-hint { padding: 28px 12px; text-align: center; color: var(--text-faint); font-size: var(--fs-4); line-height: 1.7; }
.tree { display: flex; flex-direction: column; gap: 10px; }
.tnode { border: 1px solid var(--border); border-radius: var(--r-ctl); overflow: hidden; }
.trow { display: flex; align-items: center; gap: 10px; padding: 7px 10px; }
.trow.sat { background: var(--bg); border-bottom: 1px solid var(--border); }
.trow.ant { padding-left: 22px; border-bottom: 1px solid var(--border); }
.trow.ant:last-child { border-bottom: 0; }
.tname { font-size: var(--fs-4); color: var(--text); font-weight: 600; }
.trow.ant .tname { font-weight: 500; }
.tcount, .tmeta { font-size: var(--fs-3); color: var(--text-faint); }
.trops { margin-left: auto; white-space: nowrap; display: flex; }
/* 导出格式菜单：定位用 fixed —— .tnode 的 overflow:hidden 会裁掉行内绝对定位的浮层 */
/* 外观走 controls.css 的菜单基线（.menu / .menu-item / .menu-mask）；这里只留定位与宽度。
   入场只动 opacity / translate，不碰定位用的 transform: translateX(-100%) */
.expmenu { position: fixed; transform: translateX(-100%); min-width: 148px; animation-name: ui-float-in; }
.noant { padding: 8px 22px; font-size: var(--fs-3); color: var(--text-faint); }
.trow.sat.clk { cursor: pointer; }
.trow.sat.clk:hover { background: var(--surface); }
.tw { width: 12px; display: inline-flex; align-items: center; justify-content: center; color: var(--text-faint); flex: none; }
.addbar, .addbeam { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.addbar.sub { margin-top: -4px; margin-bottom: 14px; }
.mini.imp { margin-left: 0; color: var(--accent); border-color: var(--accent); }
/* 悬停填墨走主钮 token（深色压一档）；禁用态不填（原规则连禁用钮也填墨） */
.mini.imp:hover:not(:disabled) { background: var(--primary-fill); color: var(--primary-on); border-color: var(--primary-fill); }
.dimnote { font-size: var(--fs-2); color: var(--text-faint); }
.addbeam { padding: 8px 10px 8px 22px; background: var(--bg); border-bottom: 1px solid var(--border); margin: 0; }
/* 显式允许文本选择：全局 body 设了 user-select:none，继承到输入框在 Electron 的 Chromium 下会
   阻止「点击放置光标」（表现为点不进、只能程序聚焦）。这里强制恢复，保证可点击聚焦与选词。 */
/* 可输入域走 --field-* 一档（与装饰分隔线分开），悬停描边转深，与全平台输入框同口径 */
.ci { border: 1px solid var(--field-border); background-color: var(--field-bg); color: var(--text); padding: 5px 8px; outline: none; font-size: var(--fs-4); border-radius: var(--r-ctl); min-width: 0; user-select: text; -webkit-user-select: text; }
.ci:hover { border-color: var(--field-border-hover); }
.ci:focus { border-color: var(--accent-ui); }
.ci.nar { width: 96px; flex: none; }
.ci.wide { width: 150px; flex: none; }
/* MODCOD 改名框：与标准名（.mcname 左内距 4px）同起点 */
.mcbar .ci.wide { margin-left: 4px; }
/* 选中行（单击选中，F2 改名）：与配置树 / 左栏同一套——灰底 + 贴左缘 2px 机位色竖条（内阴影画，不占盒宽） */
.crow.on, .trow.ant.on { background: var(--surface-2); box-shadow: inset 2px 0 0 var(--accent-ui); }
/* 行尾 ✎：方形图标钮，与同行 .mini 等高 */
.mini.icn { width: var(--h-ctl); padding: 0; }
/* 宿主卫星已不在树中的频率计划：标黄而不隐藏——条目还在，只是需要重新指定卫星 */
.tname.orphanname { color: var(--warn); font-weight: 500; }
.addbar .ci:first-child { width: 180px; flex: none; }
.spacer { flex: 1; }
/* 应用内确认弹窗（覆盖在文件管理器之上，居中） */
.dft { display: flex; align-items: center; gap: 10px; padding: 12px 16px; border-top: 1px solid var(--border); }
.dft .msg { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; font-size: var(--fs-3); color: var(--text-muted); white-space: nowrap; }
.dft .msg-t { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
/* 导出回执的「打开 · 在文件夹中显示」：与计算窗通知条（NoticeLine .nl-a）同款链接 */
.dft .msg-a { flex: none; color: var(--accent-ui, var(--accent)); cursor: pointer; text-decoration: none; }
.dft .msg-a:hover { text-decoration: underline; }
.dft button { height: var(--h-ctl-lg); white-space: nowrap; padding: 0 18px; cursor: pointer; border-radius: var(--r-box); font-size: var(--fs-4); }
/* 主钮：墨色实底（走 token，深色压一档）；字色跟 --primary-on，禁写死 #fff。按下由全局按下罩提供 */
.ok { background: var(--primary-fill); border: 1px solid var(--primary-fill); color: var(--primary-on); font-weight: 600; }
.ok:hover:not(:disabled) { background: var(--primary-fill-hover); border-color: var(--primary-fill-hover); }
.ok:disabled { opacity: 1; background: var(--primary-fill-disabled); border-color: transparent; color: var(--primary-on); cursor: default; }
/* 自定义卫星：轻量分区（与星座列表同风格），非大块卡片。
   带按钮与不带按钮的分区标题条等高；标题字与下方行 / 表格首列同一根 4px 缩进线 */
.secbar { display: flex; align-items: center; gap: 8px; padding-bottom: 6px; margin-bottom: 8px; border-bottom: 1px solid var(--border); }
.secbar, .mcbar { min-height: calc(var(--h-ctl) + 6px); }
.secbar.top { margin-top: 18px; }
.sect { font-size: var(--fs-4); color: var(--text); font-weight: 600; }
.sect, .mcname { padding-left: 4px; }
.sctag { font-size: var(--fs-2); color: var(--text-faint); }
.secbar .mini { margin-left: 0; }
.clist { display: flex; flex-direction: column; }
.csub { font-size: var(--fs-2); color: var(--text-faint); padding: 8px 4px 4px; letter-spacing: var(--ls-tight); }
.crow { display: flex; align-items: center; gap: 8px; padding: 6px 4px; border-bottom: 1px solid var(--border); }
.crow:last-child { border-bottom: 0; }
.cdot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent-ui); flex: none; }
.cdot.imp { background: var(--text-muted); }
.cnm { font-size: var(--fs-4); color: var(--text); font-weight: 500; flex: none; max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ci.cnmedit { width: 200px; flex: none; padding: 3px 8px; }
.cmeta { font-size: var(--fs-3); color: var(--text-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cops { margin-left: auto; flex: none; display: flex; align-items: center; gap: 2px; }
.cops .mini { margin-left: 4px; }
.cempty { padding: 12px 4px; font-size: var(--fs-3); color: var(--text-faint); line-height: 1.6; }
/* 标准级属性行：体制骨架 + 门限条件四格。一行排开，来源那格吃掉剩余宽度 */
.mcstd { display: flex; align-items: center; gap: 10px; margin: 0 0 8px; flex-wrap: wrap; }
.mcstd-f { display: flex; align-items: center; gap: 5px; min-width: 0; }
.mcstd-f.wide { flex: 1 1 200px; }
.mcstd-f.wide .ci { flex: 1 1 auto; width: auto; }
.mcstd-l { font-size: var(--fs-2); color: var(--text-muted); white-space: nowrap; }
.mcstd .ci { width: 108px; font-size: var(--fs-2); }
/* 只能写 background-color：简写会把 select 的下拉箭头（background-image）一并清掉 */
.mcstd .ci[readonly], .mcstd select:disabled { color: var(--text-muted); background-color: var(--surface); }

/* MODCOD 表：标准页签在上、网格吃掉剩余高度（整页不滚，只网格自己滚——60 行的 S2X 表若跟着整页滚，
   列头一滚就没了）。故这一页的 .pane 关掉溢出，由 .mcsec 撑满并把高度让给网格。 */
.pane.fill { overflow: hidden; padding-right: 16px; scrollbar-gutter: auto; }   /* 本页不滚，不留滚动槽 */
.mcsec { height: 100%; display: flex; flex-direction: column; min-height: 0; }
.mctabs { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 10px; flex: none; }
.mctab { display: inline-flex; align-items: center; gap: 5px; padding: 0 10px; height: var(--h-ctl); cursor: pointer;
  background: var(--bg); border: 1px solid var(--border); color: var(--text-muted); border-radius: var(--r-ctl); font-size: var(--fs-3); }
.mctab:hover { color: var(--text); border-color: var(--accent-ui); }
.mctab.on { color: var(--text); border-color: var(--accent-ui); background: color-mix(in srgb, var(--accent-ui) 12%, transparent); }
.mctab .mcn { font-style: normal; color: var(--text-faint); font-size: var(--fs-2); }
.mctab .mcmod { width: 5px; height: 5px; border-radius: 50%; background: var(--accent-ui); }
.mcbar { display: flex; align-items: center; gap: 8px; padding-bottom: 6px; margin-bottom: 8px; border-bottom: 1px solid var(--border); flex: none; }
.mcbar .mini { margin-left: 0; }
.mcname { font-size: var(--fs-4); color: var(--text); font-weight: 600; }
.mcgrid { flex: 1; min-height: 0; overflow: auto; outline: none; border: 1px solid var(--border); border-radius: var(--r-ctl); }
/* 名称列：自动名（随调制 + 码率现拼）退一档墨色，自定义名正常色 —— 与载波面板速率链里「由锚点算出来的」那几格同一套语言；
   扩频增益列：非 Es/N₀ 行不适用，「—」再退一档 */
.mcgrid :deep(td.mc-auto .eg-v) { color: var(--text-muted); }
.mcgrid :deep(td.mc-na .eg-v) { color: var(--text-faint); }
/* 调制方式下拉底部的「按族 + 阶数现造」条（ExcelGrid 的 pick-foot 插槽，故不带 .mcgrid 前缀也进不到别处） */
.mcgen { flex: none; border-top: 1px solid var(--border); padding: 6px 8px; display: flex; flex-direction: column; gap: 5px; }
.mcgen-r { display: flex; align-items: center; gap: 5px; }
.mcgen-f { flex: 1; padding: 2px 0; border: 1px solid var(--border); background: var(--bg); color: var(--text-muted);
  border-radius: var(--r-ctl); font-size: var(--fs-2); cursor: pointer; }
.mcgen-f.on { border-color: var(--accent-ui); color: var(--text); background: color-mix(in srgb, var(--accent-ui) 14%, transparent); }
.mcgen-m { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-2); color: var(--text-faint); flex: none; }
.mcgen-m .ci { width: 56px; padding: 2px 6px; font-size: var(--fs-3); font-family: var(--font-mono); }
.mcgen-o { flex: 1; min-width: 0; font-size: var(--fs-2); color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mcgen-o.bad { color: var(--warn); }
.mcgen .mini { margin-left: 0; }
</style>
