<script>
// 行 _id 生成器放模块级：组件切换标签会 v-if 卸载/重挂载，若计数器写在 <script setup> 内则每次归零，
// 新行 _id（'r1','r2'…）便和数组里保留的旧行撞车 → :key 重复 → Vue 带 key 的 diff 错乱（幽灵行/选区
// 错位，即“0 个发信站却仍显示数据行、暂无发信站与数据行并存”的现象）。模块级计数器全局单调、跨挂载不重置。
let _rowSeq = 1
</script>

<script setup>
import { stationPasteRows } from '../shared/altitudeUnits.js'
import { ref, reactive, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import Icon from '../components/Icon.vue'
import LbResourceIcon from '../components/LbResourceIcon.vue'
import { markGrdEdit, isGrdCell } from '../linkbudget/grdBinding.js'
import { importSiteHeight, manualGeoValue } from '../shared/lbDefaultSite.js'
import { defaultsFor } from './ngsoParams.js'
import { toHalf, halfStr, numStrict } from '../shared/num.js'   // 数字列输入/粘贴归一全角→半角，避免全角减号令负数经纬度等被吞
import { cityName, cityNameKeys } from '../shared/cityName.js'   // 城市名是数据、呈现层翻不到：英文界面下导入列表与写进站名的一律取英文名
import StationImportDialog from '../components/StationImportDialog.vue'
import SitePicker from '../components/SitePicker.vue'
import { byLang } from '../shared/i18n/lang.js'
import CityPicker from '../components/CityPicker.vue'   // 导入站址对话框（与性能指标表「典型城市」同一份）
import { pointFallbackName, stationFallbackName } from '../shared/markerNames.js'   // 无名标记兜底名（全平台一个口径）
import { validateValue, invalidTitle, limitWarning } from '../shared/lbValidate.js'
import { sheetModel, exportSheets, importWorkbook, pickSheet, sheetToRecords, sheetToTsv, safeFileName, colLabel, sameNameKeys } from '../shared/gridXlsx.js'   // 表格 ⇄ Excel（与 ExcelGrid 系同一套）
import { reportError } from '../shared/reportError.js'

// ★ 本文件与 src/ngso/StationGrid.vue 逐字相同、只差上面 defaultsFor 那一行 import（两份 params 的 defaultsFor 同一实现）；
//   packages/core/test/stationGridSync.test.mjs 盯着。改一份就整份拷到另一份（再把那行 import 改回去）。
//
// 发信/收信站群 Excel 式电子表格：单元格框选（拖拽）、Ctrl+C/X/V 复制/剪切/粘贴（TSV，序号列选中时按整行；
// Ctrl+Shift+C 连表头）、填充柄 / Ctrl+D 向下填充、Ctrl+Shift++ / Ctrl+- 插入 / 删除行、「＋增加」在聚焦行下方插入行、
// 多选行批量删除/设值、清空、撤销/重做（单格键入也算一步）、导入 / 导出 Excel、逐行选址、点列头选整列。
const props = defineProps({
  stations: { type: Array, required: true },
  fields: { type: Array, required: true },
  cities: { type: Array, default: () => [] },
  label: { type: String, default: '' },
  autoGeo: { type: Function, default: null },
  // 站型钩子 (row, kind, item)：「导入站址」导入标记层的地球站时，站带天线口径 / 天线罩（item.diaM / item.radome）就交给宿主
  // 按站型对号地球站库（shared/lbStationType.js）；不传 = 只写站址（雨衰 / 日凌等没有地球站库的表）
  siteType: { type: Function, default: null },
  roLabel: { type: String, default: '' },          // 只读末列标题（EIRP / G/T）
  roUnit: { type: String, default: '' },
  roValues: { type: Object, default: () => ({}) },  // { _id: 计算值 }，计算后回填
  citySearch: { type: Function, default: null },     // (关键词)→Promise<城市[]>：支持城市名/省份/拼音缩写检索
  selectOptions: { type: Object, default: () => ({}) }, // { 字段key: [选项…] }，覆盖该 select 字段的静态 options（用于运行时动态选项，如载波信号库）
  // 库引用列（{ 字段key: 资源库子栏key }，如 { basebandId: 'carrier', stationId: 'station' }）：这些 select
  // 列的值是资源库条目 id，格内与下拉项各挂一个「编辑参数」钮，点击 emit('editLib', 子栏key, 条目id)，
  // 由 App 展开资源库、切到该子栏并选中该条目——与卫星分区节头「编辑参数」同一去处。不传即空表，行为不变。
  libFields: { type: Object, default: () => ({}) },
  addLibConfig: { type: Function, default: null },   // (子栏 key) → 新条目 id
  // 动态只读字段（按字段 key）：这些字段**可选中/可复制但不可编辑**（雨衰计算的结果列 / GEO 模式的
  // 仰角 / 自动降雨模型的 R0.01）。加法式：不传即空数组，链路预算 GEO/NGSO/Regen 行为完全不变。
  readonlyKeys: { type: Array, default: () => [] },
  // 计算列（f.ro 字段）的值来源：{ 行_id: { 字段key: 值 } }。计算列不存行数据（避免结果写回触发
  // 存档/过期 watcher 的连锁），显示/复制一律取此映射；未算出显示 '—'。
  extraValues: { type: Object, default: null },
  // 两层表头：列组行。传 [{ key, label }]，字段按 f.group 归组（相邻同组并为一个跨列头）。
  groups: { type: Array, default: null },
  // 单元格附加 class 钩子 (field, row) => class：结果列按合格/超限着色等
  cellClass: { type: Function, default: null },
  cellWarning: { type: Function, default: null },
  showImport: { type: Boolean, default: true },        // 导入城市库/点标记/地球站/航迹——纯地理点导入；星间链路（星→星，无经纬度）表关掉
  singleSite: Boolean,                                // 每行一个站址，首项填当前行，其余插入新行
  // 单元格「第二行小字」钩子 (field, row) => string|null：在单元格值下方渲染一行只读小字
  // （链路表用它把实时 EIRP/G·T 挂到「地球站配置」格下方，替代原独立列）；返回空即不加第二行。
  cellSub: { type: Function, default: null },
  // 工具条「导入 Excel / 导出 Excel」：缺省开。导出＝当前可见列 + 表头；导入＝按表头名对列（认不出表头按列位置），
  // 从当前行起覆盖、超出则加行，整批一步撤销。
  showXlsx: { type: Boolean, default: true },
  // 工具条挂到别处（选择器，如分节头的动作区）：链路预算三窗把它并进「链路表」节头，与节头动作同一行；
  // 挂过去后不再报总行数（节头自带计数）。留空 = 原位（雨衰 / 日凌）。
  barTo: { type: String, default: '' },
  // 行右键菜单扩展口：[{ label, icon?, disabled?, run(rowIndex) }]，渲染在菜单末尾（前面一条分隔线），
  // 单元格右键与序号列右键都有，rowIndex＝右键落在的那一行。label 是中文原文（界面语言切换走 DOM 呈现层，
  // 与本菜单其它项同一机制：词条进 src/shared/i18n/uiDict.data.js）；disabled 可为布尔或 (rowIndex) => 布尔。
  rowMenuExtra: { type: Array, default: () => [] },
  // 单元格「行内尾标」钩子 (field, row) => string|null：跟在单元格值后面、同一行的一枚淡色小字
  // （链路表用它把发信站实时算出的功放功率贴在「地球站配置」名之后，正在第二行小字 EIRP 之上）；返回空即不加。
  cellTag: { type: Function, default: null },
  // 单元格「占比填充条」钩子 (field, row) => 0..1 或 null：在格底画按值比例的数据条
  // （链路表功率/带宽占用列）；返回 null / 非正数即不画，>1 封顶铺满（超限着色由 cellClass 的 st-bad 接手）。
  cellFill: { type: Function, default: null },
  // 出厂冻结「关键列」（首列起到城市列 / frozen 前缀的粘性左固定列）——只是缺省值，用户可在表内自行改冻结到哪一列。
  freezeKeys: { type: Boolean, default: true },
  // 冻结列的记忆键（各表一个，如 'lb.links'）：非空才把用户改过的冻结位置记进 localStorage。
  // 留空＝不记忆（行为与旧版一致）。
  gridId: { type: String, default: '' },
  // 当前行的行 _id（＝表脚「本行读数」/「详细预算」正在讲的那一行），由宿主传入，序号格据此点亮。
  // 不取组件内部的 range.fr：点列头 / 粘贴 / Ctrl+A / 整行选择几条路径会直接改写它且不 emit rowFocus，
  // 绑它就会出现「表里标这行、读数写那行」。留空即不标。
  focusId: { type: String, default: '' },
  // 灰字占位钩子 (row, field) => string|null：留空格「实际入算值」不是静态 f.def 时由宿主给（链路预算：站址经纬度留空时
  // R0.01% / 海拔按默认站址的 ITU 取值，见 shared/lbDefaultSite.js）；返回 null / '' 即回退 f.def。不传＝行为不变。
  ghostOf: { type: Function, default: null },
})
// selectionChange (行_id[])：整行勾选或单元格范围覆盖的行，按表格顺序；支持 Ctrl 离散选择
// rowFocus (行下标, 行_id)：聚焦行变化（链路表联动详细预算）
// editLib (资源库子栏key, 条目id)：库引用列的「编辑参数」钮 → App 导航到资源库该条目
// xlsxDone ({ kind: 'import' | 'export', path, rows })：Excel 导入 / 导出完成（宿主可接通知条「打开 · 在文件夹中显示」）
const emit = defineEmits(['rowFocus', 'editLib', 'xlsxDone', 'selectionChange'])
// 某列是否只读（按字段 key 判定，动态；f.ro 计算列恒只读）
const isReadonlyCol = (c) => { const f = props.fields[c]; return !!(f && (f.ro || props.readonlyKeys.includes(f.key))) }
// 计算列取值（extraValues 映射）
const roVal = (s, f) => { const m = props.extraValues && props.extraValues[s._id]; const v = m ? m[f.key] : undefined; return v == null || v === '' ? '—' : v }
// 占比填充条宽度（0..1）：钩子缺省或返回非正/非数即不画；>1 封顶（宽度铺满，超限着色走 st-bad）
const fillFrac = (f, s) => { if (!props.cellFill) return null; const v = props.cellFill(f, s); return typeof v === 'number' && isFinite(v) && v > 0 ? Math.min(1, v) : null }
// 占比填充条色阶（四档，阈值 25/50/75%）：按未封顶的原始占比取档，>75%（含超 100%）统一落 lv4。
// 档位类挂在 .sg-fillbar 上，色值 --lb-lv1..4 见 lbworkbench.css
const fillLv = (f, s) => { const v = props.cellFill ? props.cellFill(f, s) : 0; return v > 0.75 ? 'lv4' : v > 0.5 ? 'lv3' : v > 0.25 ? 'lv2' : 'lv1' }
// 数值格校验：坏格（「36 MHz」「12,5」、超出字段 min/max）挂 st-bad（与结果列超限同一套红字）+ sg-inv（细红框），
// 悬停 title 写状态与字段范围（「超出范围 0.1–100 GHz」）。口径与计算前预校验同一处（shared/lbValidate.js）。
// 只看可编辑的数值列：计算列 / 只读字段由系统回填，不归用户改。按行对象索引，模板里 O(1) 取。
const badMap = computed(() => {
  const m = new Map()
  const nf = props.fields.filter((f, c) => f.type === 'num' && !f.ro && !isReadonlyCol(c))
  if (!nf.length) return m
  for (const s of props.stations) {
    for (const f of nf) {
      const res = validateValue(f, s[f.key])
      if (!res) continue
      let row = m.get(s); if (!row) { row = new Map(); m.set(s, row) }
      row.set(f.key, invalidTitle(f, res))
    }
  }
  return m
})
const warningOf = (s, f) => limitWarning(f, s[f.key], s) || props.cellWarning?.(f, s) || ''
const badTitle = (s, f) => badMap.value.get(s)?.get(f.key) || warningOf(s, f)
// 列组表头：按可见字段的 f.group 相邻归并成跨列头（组标签取 groups prop）
const headerGroups = computed(() => {
  if (!props.groups || !props.groups.length) return null
  const byKey = Object.fromEntries(props.groups.map((g) => [g.key, g]))
  const nfz = frozenVisCount.value
  const out = []
  visFields.value.forEach(({ f }, vi) => {
    const g = f.group || ''
    const last = out[out.length - 1]
    // 冻结边界处强制断开：跨边界的组头没法「一半粘住一半随滚」，得拆成两个 th。组名留在左半（冻结那半）——
    // 组标签本就左对齐、拆点在它右边，未横滚时与拆之前逐像素一样；横滚起来组名就跟着冻结列一起钉住。
    // 右半留空是 Excel 里合并单元格跨过冻结线的同款做法。
    if (last && last.g === g && vi !== nfz) { last.span++; return }
    out.push({ g, label: byKey[g]?.label || '', kind: byKey[g]?.kind, span: 1, vi, fz: vi < nfz, dup: !!(last && last.g === g) })
  })
  for (let i = 0; i < out.length; i++) {
    out[i].gend = i < out.length - 1 && out[i + 1].g !== out[i].g      // 分区线只画在真正的组末列（拆出来的接缝不算）
  }
  return out
})
// 组边界列：某可见列的下一可见列不同组 → 该列即「组末列」（整表末列不算，右边没有下一个组）。
// 分区线画在组末列的右框上（.sg-gend）——那里本就有一根格线，加深它即可，不必新增一根。
const groupEndCols = computed(() => {
  const out = new Set()
  if (!props.groups || !props.groups.length) return out
  const vis = visFields.value
  for (let i = 0; i < vis.length - 1; i++) {
    if ((vis[i].f.group || '') !== (vis[i + 1].f.group || '')) out.add(vis[i].c)
  }
  return out
})
const isGroupEnd = (c) => groupEndCols.value.has(c)
// 同名列的侧别：链路表发、收两侧都有「地球站配置」「经度」「可用度」…，离开表头的列组行（导出 Excel 的首行、
// 复制带表头、批量设值的字段下拉）就分不清是哪一侧。同名的那几列借列组名（groups prop：发信站 / 收信站）作前缀，
// 不重名的列一律不加，表头与改动前逐字一致。重名按全部字段算（含隐藏列 / 计算列，口径见 gridXlsx.sameNameKeys）。
const groupLabelOf = (f) => {
  if (!f || !f.group || !props.groups) return ''
  const g = props.groups.find((x) => x.key === f.group)
  return (g && g.label) || ''
}
const sameNameSet = computed(() => sameNameKeys(props.fields))
const sideOf = (f) => (f && sameNameSet.value.has(f.key) ? groupLabelOf(f) : '')
// 批量设值字段下拉的项名：「收信站 · 经度」（带空格的「 · 」是界面复合串的写法，DOM 翻译层按组合模式逐段译）
const batchLabel = (f) => { const s = sideOf(f); return s ? s + ' · ' + f.label : f.label }
// 导入时另认「表名·标签」：本表本身就是某一侧的站表时（再生式的发信站群 / 收信站群，label = 发信站 / 收信站），
// 链路表导出的「发信站·经度」正是本表的「经度」，「收信站·经度」则对不上、不会被错收进来
const tableAlias = (f) => (props.label ? [...(f.alias || []), colLabel({ label: f.label, groupLabel: props.label })] : f.alias)

const root = ref(null)
// 站址组（名称+经纬度三键一组）：链路表一行可含发/收两个站址组（f.city='tx'/'rx' 各一组）。
// 城市字段可显式声明配对键（f.lonKey/f.latKey）；未声明（单站址旧表）回退全表正则探测，行为不变。
const geoGroups = computed(() => {
  const legacyLon = (props.fields.find((f) => /longitude/i.test(f.key)) || {}).key
  const legacyLat = (props.fields.find((f) => /latitude/i.test(f.key)) || {}).key
  return props.fields.filter((f) => f.city).map((f) => ({ name: f.key, lon: f.lonKey || legacyLon, lat: f.latKey || legacyLat, kind: f.city }))
})
// 某键所属的站址组（名称/经度/纬度任一命中）
const geoOfKey = (key) => geoGroups.value.find((g) => g.name === key || g.lon === key || g.lat === key) || null
const nCol = computed(() => props.fields.length)
// 出厂冻结数（原始列下标口径）：优先取字段显式 frozen 标记的「前缀连续段」长度（列与城市字段位置解耦，
// 可任意调列序仍固定冻结几列，再生式站表在用）；无 frozen 标记时回退旧启发式——从第一列起冻结到
// 「名称/城市」字段（含）为止（例如发信站表把「载波信号配置」放在「地球站位置」前面，两列都需要冻结；
// 收信站表只有「地球站位置」一列，冻结数即为 1）。freezeKeys=false（链路表）：出厂不冻结任何数据列
// （序号列 sg-sel 仍单独粘性固定，属行手柄不算数据列）。
const cityFieldIdx = computed(() => props.fields.findIndex((f) => f.city))
const frozenPrefix = computed(() => { let n = 0; for (const f of props.fields) { if (f.frozen) n++; else break } return n })
const defFrozen = computed(() => (!props.freezeKeys ? 0 : (frozenPrefix.value > 0 ? frozenPrefix.value : (cityFieldIdx.value >= 0 ? cityFieldIdx.value + 1 : 1))))
// 出厂关键列恒按 90px 窄宽度排版（.sg-kw），与「当前冻不冻结」解耦——临时取消冻结不该让这几列忽然变宽。
const isNarrowKey = (c) => c < defFrozen.value
// 只读列(EIRP/G·T)作为「可选不可编辑」的最后一列：可框选/复制，但不可编辑/粘贴/填充。
const roCol = computed(() => (props.roLabel ? props.fields.length : -1))   // 只读列列号，无则 -1
const isRO = (c) => c === roCol.value

// —— 隐藏/显示列（仅折叠显示，不动数据与字段集；序号列、名称列 c=0、只读列不可隐藏）——
const hiddenCols = ref([])                       // 按键隐藏，增减或重排结果列不影响其他列
// 宿主折叠列仍可按表头导入、参与选址回填；「显示所有列」只取消用户手动隐藏。
const isHidden = (c) => props.fields[c]?.gridHidden || hiddenCols.value.includes(props.fields[c]?.key)
// 显示序：钉住的整体提到最左（内部仍按字段原序），其余照旧。vi＝显示位，冻结偏移与选区都按它取。
const visFields = computed(() => {
  const on = [], off = []
  props.fields.forEach((f, c) => { if (!isHidden(c)) (pinnedSet.value.has(f.key) ? on : off).push({ f, c }) })
  return on.concat(off).map((o, vi) => ({ f: o.f, c: o.c, vi }))
})
const visColCount = computed(() => visFields.value.length + 1 + (props.roLabel ? 1 : 0))   // 含序号列与只读列
// 可选区中「可见」的列下标，**按显示序**：可见字段列（冻结的在前）+（如有）只读末列。
// 全表的选区/复制/粘贴/填充/左右导航一律以它的次序为准——否则钉住的列被提到最左之后，
// 框出来的一片和复制出来的一片就对不上了。
const visSelCols = computed(() => {
  const out = visFields.value.map((v) => v.c)
  if (props.roLabel) out.push(props.fields.length)
  return out
})
const dpMap = computed(() => { const m = new Map(); visSelCols.value.forEach((c, i) => m.set(c, i)); return m })
const dp = (c) => { const i = dpMap.value.get(c); return i === undefined ? -1 : i }   // 原始列下标 → 显示位（隐藏列 -1）

// ============ 冻结列：纯呈现层，不动数据、不动任何取值 ============
// 不是 Excel 的「冻结窗格」（那个只能冻最左边连续一段），是 Airtable / AG Grid 那套**固定列**：
// 任选一组列钉住，钉住的整体提到最左并按字段原序排，原位置不再有它——链路表要的「发信站位置 +
// 收信站位置一起钉住、中间的经纬度方位俯仰随滚」，只有这个模型表达得出来。
// 存的是一组**字段 key**（不是列数）：隐藏了中间某列、或父组件调了列序之后，仍钉在同一批列上。
// null＝用户没设过（走出厂值），[]＝用户显式取消了全部冻结。
const host = ref(null)             // 组件根：冻结线覆盖条的定位基准（不在滚动容器里，故不随横滚跑）
const fzStore = props.gridId ? 'sg/freeze/' + props.gridId : ''
const pinned = ref((() => {
  if (!fzStore) return null
  try {
    const raw = localStorage.getItem(fzStore)
    if (raw == null) return null
    if (raw === '') return []
    if (raw[0] === '[') { const a = JSON.parse(raw); return Array.isArray(a) ? a.filter((k) => typeof k === 'string') : null }
    const oc = props.fields.findIndex((f) => f.key === raw)          // 旧存法：单个 key ＝「冻结到这一列（含左侧）」
    return oc < 0 ? null : props.fields.slice(0, oc + 1).map((f) => f.key)
  } catch (e) { return null }
})())
watch(pinned, (v) => {
  if (!fzStore) return
  try { v == null ? localStorage.removeItem(fzStore) : localStorage.setItem(fzStore, JSON.stringify(v)) } catch (e) { /* 配额满等忽略 */ }
})
// 出厂冻结集：出厂关键列那一段（freezeKeys=false 时为空）
const pinnedKeys = computed(() => (pinned.value == null ? props.fields.slice(0, defFrozen.value).map((f) => f.key) : pinned.value))
const pinnedSet = computed(() => new Set(pinnedKeys.value))
const isPinned = (c) => { const f = props.fields[c]; return !!f && pinnedSet.value.has(f.key) }
// 冻结列数（**可见列**口径）＝显示序最前那一段。至少留一列随滚：全冻结等于没冻结，还会把滚动区压没。
const frozenVisCount = computed(() => Math.min(visFields.value.filter((v) => pinnedSet.value.has(v.f.key)).length, Math.max(0, visFields.value.length - 1)))
// 冻结列的原始列下标集合。isKeyCol 沿用旧名与旧语义（「这一列粘住、不随横滚」），
// 表内其它逻辑（ensureVisible / 样式）照旧问它即可。
const frozenSet = computed(() => new Set(visFields.value.slice(0, frozenVisCount.value).map((v) => v.c)))
const isKeyCol = (c) => frozenSet.value.has(c)
// 写入冻结集：恒按字段原序存（先钉后钉不影响冻结区内的排列），并保证至少留一列随滚
function setPinned(keys) {
  const want = new Set(keys)
  const visKeys = props.fields.filter((f, c) => !isHidden(c)).map((f) => f.key)
  if (visKeys.length && visKeys.every((k) => want.has(k))) want.delete(visKeys[visKeys.length - 1])
  pinned.value = props.fields.filter((f) => want.has(f.key)).map((f) => f.key)
}
// 拖冻结条：把**显示序**最前 n 列钉住（滚动区第一列就在线的右边，拖到哪儿钉到哪儿）
function setFreeze(n) { setPinned(visFields.value.slice(0, Math.max(0, Math.min(n, visFields.value.length - 1))).map((v) => v.f.key)) }
function unfreeze() { setPinned([]) }
// 「冻结此列」作用集＝选区跨过的列（只读末列不参与）；整选区都已冻结时按钮翻成「取消冻结此列」
const pinTargets = computed(() => selCols.value.filter((c) => c < props.fields.length))
const pinAllOn = computed(() => pinTargets.value.length > 0 && pinTargets.value.every(isPinned))
const canPin = computed(() => pinTargets.value.length > 0 && (pinAllOn.value || pinTargets.value.some((c) => !isPinned(c))))
function togglePin() {
  const keys = pinTargets.value.map((c) => props.fields[c].key)
  if (!keys.length) return
  const next = new Set(pinnedKeys.value)
  if (pinAllOn.value) for (const k of keys) next.delete(k)
  else for (const k of keys) next.add(k)
  setPinned(next)
}

// —— 冻结列的左偏移：实测列宽逐列累加 ——
// 列宽随内容 / 字号 / 中英文变，写死必错位。量出来后以 CSS 变量挂在 <table> 上：宽度一变只改这一个
// 元素的 style，不惊动成千上万个格子（每个格的 left 是常量串 var(--sgfN)，不因宽度变化重渲染）。
const fzOff = ref([34])            // [序号列宽, +第1冻结列宽, …]，长度＝冻结列数+1
const fzW = computed(() => fzOff.value[Math.min(frozenVisCount.value, fzOff.value.length - 1)] || 0)
const fzVars = computed(() => {
  const o = {}
  fzOff.value.forEach((v, i) => { o['--sgf' + i] = v.toFixed(2) + 'px' })
  o['--sg-fzw'] = fzW.value.toFixed(2) + 'px'
  return o
})
const fzStyle = (vi) => ({ left: 'var(--sgf' + vi + ')' })
// 冻结线覆盖条的几何（相对 .sg，故与横滚无关——冻结区右缘在屏幕上本就是个定值）：
// 高度取 clientHeight，天然让开底部横向滚动条。
const fzBar = reactive({ x: 0, top: 0, h: 0 })
const fzScrolled = ref(false)      // 横滚起来才投影，表明线下面压着内容（Excel 同款）
function onScroll() { const el = root.value; if (el) fzScrolled.value = el.scrollLeft > 0; rzLastX = -1 }
const fzHeadCells = () => {
  const el = root.value
  return el ? { idx: el.querySelector('thead tr.sg-hrow th.sg-sel'), ths: el.querySelectorAll('thead tr.sg-hrow th.sg-hcol') } : null
}
function measureFrozen() {
  const el = root.value; if (!el) return
  const { idx, ths } = fzHeadCells()
  let x = idx ? idx.getBoundingClientRect().width : 34     // rect 而非 offsetWidth：整数取整会攒出 1px 缝
  const offs = [x]
  const n = Math.min(frozenVisCount.value, ths.length)
  for (let i = 0; i < n; i++) { x += ths[i].getBoundingClientRect().width; offs.push(x) }
  const cur = fzOff.value
  if (cur.length !== offs.length || offs.some((v, i) => Math.abs(v - cur[i]) > 0.05)) fzOff.value = offs
  fzBar.x = el.offsetLeft + el.clientLeft + x
  fzBar.top = el.offsetTop + el.clientTop
  fzBar.h = el.clientHeight
}
// 只盯序号列与各冻结列自己的尺寸：它们一变宽（内容/字号/语言）就重量，代价与表体规模无关
let fzRO = null
function reobserveFrozen() {
  const el = root.value
  if (!fzRO || !el) return
  fzRO.disconnect()
  fzRO.observe(el)                                     // 容器本身：接住窗口缩放（覆盖条高度/拖动上限）
  const { idx, ths } = fzHeadCells()
  if (idx) fzRO.observe(idx)
  for (let i = 0; i < Math.min(frozenVisCount.value, ths.length); i++) fzRO.observe(ths[i])
}
watch([frozenVisCount, visFields], () => nextTick(() => { reobserveFrozen(); measureFrozen() }))
watch(() => props.stations.length, () => nextTick(measureFrozen))
onMounted(() => {
  fzRO = new ResizeObserver(() => measureFrozen())
  nextTick(() => { reobserveFrozen(); measureFrozen(); onScroll() })
})
onBeforeUnmount(() => { if (fzRO) { fzRO.disconnect(); fzRO = null } endFzDrag() })

// —— 列宽：用户拖过的列才定宽，其余仍由浏览器按内容自适应（auto 布局）——
// 记忆同冻结列：按 gridId 落 localStorage['sg/widths/<gridId>']，键＝字段 key（隐藏 / 调序 / 增减结果列后仍认得同一列）。
// 定宽走 CSS 变量：<table> 上挂 --sgw<原始列号>，该列每个格的内联 style 只是常量串 var(--sgw<c>)——
// 拖动时只改 table 一个元素的 style，格子逐帧 diff 到的都是同一串，不落 DOM 写。
// ★ auto 布局下列宽 = max(表头定宽, 各格内容最小宽)，只给 th 定宽往窄拖会纹丝不动：格内 .sg-v / .sg-sub
//   与表头文字 .sg-ht 也随之定宽（见 .sg-wset 规则），装不下的按省略号裁——这才是「拖得动」的那一半。
const MIN_COL_W = 36
const wStore = props.gridId ? 'sg/widths/' + props.gridId : ''
const colW = ref((() => {
  if (!wStore) return {}
  try {
    const o = JSON.parse(localStorage.getItem(wStore) || 'null')
    const out = {}
    if (o && typeof o === 'object') for (const k of Object.keys(o)) { const v = Number(o[k]); if (Number.isFinite(v) && v >= MIN_COL_W) out[k] = Math.round(v) }
    return out
  } catch (e) { return {} }
})())
function saveWidths() {
  if (!wStore) return
  try { Object.keys(colW.value).length ? localStorage.setItem(wStore, JSON.stringify(colW.value)) : localStorage.removeItem(wStore) } catch (e) { /* 配额满等忽略 */ }
}
const widthOfCol = (c) => { const f = props.fields[c]; return f ? (colW.value[f.key] || 0) : 0 }
const hasW = (c) => widthOfCol(c) > 0
const anyW = computed(() => Object.keys(colW.value).length > 0)
const tblVars = computed(() => {
  const o = { ...fzVars.value }
  props.fields.forEach((f, c) => { const w = colW.value[f.key]; if (w) o['--sgw' + c] = w + 'px' })
  return o
})
// 格 / 表头的内联 style：冻结列的 left + 定宽列的 --sgw，都是常量串（宽度本体在 <table> 上）
const colStyle = (c, vi) => {
  const fz = isKeyCol(c), w = hasW(c)
  if (!fz && !w) return null
  const s = fz ? fzStyle(vi) : {}
  if (w) s['--sgw'] = 'var(--sgw' + c + ')'
  return s
}
// 恢复按内容自适应＝删掉定宽（auto 布局本身就是「按内容定宽」，不必再量文本）
function autoFitCol(c) {
  const f = props.fields[c]
  if (!f || !colW.value[f.key]) return
  const n = { ...colW.value }; delete n[f.key]; colW.value = n; saveWidths()
}
function autoFitAll() { if (anyW.value) { colW.value = {}; saveWidths() } }
// —— 列边界线拖拽（Excel 手感）——
// 光标压到任一列的右边界线 ±RZ_TOL 内就转 col-resize：表头两行与数据行上都行（不是只有表头格里靠右那一小条）；
// 按下即开拖——在滚动容器的 capture 阶段截住，不进格子的框选 / 列头的整列选择；拖动时列宽实时改、
// 另有一条贯穿整表高的引导线跟着光标（.sg-rzline，同冻结预览线画法）；双击边界线＝恢复按内容自适应；
// 被拖的列若在「整列选中」的选区里，选区内各列一起设成同一宽度（Excel：选中多列后拖任一条边界）。
// 冻结区右缘那条线归冻结条 .sg-fzbar（浮在容器之上先接到鼠标），拖它是改冻结位置不是改列宽。
const RZ_TOL = 4
const rz = reactive({ on: false, c: -1, hover: -1, x: 0 })
let rzX0 = 0, rzW0 = 0, rzRight0 = 0, rzNext = 0, rzRaf = 0, rzCols = [], rzLastX = -1
// 光标处最近的列边界 { c: 原始列下标, right: 边界线 clientX }；不在任何边界 ±RZ_TOL 内、或压在格内控件上 → null
function rzHit(e) {
  const t = e.target
  if (!t || !t.closest) return null
  const cell = t.closest('td, th')
  if (!cell || cell.classList.contains('sg-sel') || cell.classList.contains('sg-gpad') || cell.classList.contains('sg-ro')) return null
  if (t.closest('button, .sg-caret, .sg-handle, .sg-libed, .sg-cap.editing')) return null
  const { ths } = fzHeadCells()
  const vf = visFields.value
  let best = null
  for (let i = 0; i < ths.length && i < vf.length; i++) {
    const r = ths[i].getBoundingClientRect()
    if (r.width <= 0) continue
    const d = Math.abs(e.clientX - r.right)
    if (d <= RZ_TOL && (!best || d < best.d)) best = { c: vf[i].c, right: r.right, d }
  }
  return best
}
// 与被拖列同宽的那批列：整列选区里拖其中一条边界 → 选区内全部列；否则只有这一列
const rzGroupOf = (c) => (colHeadSel(c) ? visFields.value.filter((o) => colHeadSel(o.c)).map((o) => o.c) : [c])
function onRzMove(e) {
  if (rz.on || e.buttons) return             // 拖动中 / 按着键（框选、填充、列选）不改悬停态
  if (e.clientX === rzLastX) return          // 纵向滚动/移动不必重量：列边界是竖线，只跟 x 走（横滚会挪边界，见 onScroll）
  rzLastX = e.clientX
  const h = rzHit(e)
  rz.hover = h ? h.c : -1
}
function onRzLeave() { if (!rz.on) rz.hover = -1; rzLastX = -1 }
function onRzDownCap(e) {
  if (e.button !== 0 || rz.on) return
  const h = rzHit(e); if (!h) return
  e.preventDefault(); e.stopPropagation()
  if (editing.value) endEdit()
  const th = fzHeadCells().ths[visFields.value.findIndex((o) => o.c === h.c)]
  rz.on = true; rz.c = h.c; rz.hover = h.c
  rzX0 = e.clientX; rzRight0 = h.right; rzW0 = th ? th.getBoundingClientRect().width : widthOfCol(h.c); rzNext = 0
  rz.x = fzHost(rzRight0)
  rzCols = rzGroupOf(h.c)
  document.body.style.cursor = 'col-resize'
  window.addEventListener('mousemove', onResizeMove)
  window.addEventListener('mouseup', onResizeUp)
}
function onRzDblCap(e) {
  if (e.button !== 0) return
  const h = rzHit(e); if (!h) return
  e.preventDefault(); e.stopPropagation()
  for (const c of rzGroupOf(h.c)) autoFitCol(c)
}
function onResizeMove(e) {
  rzNext = Math.max(MIN_COL_W, Math.round(rzW0 + e.clientX - rzX0))
  rz.x = fzHost(rzRight0 + rzNext - rzW0)      // 引导线＝边界线的新位置：跟光标走，撞到最小宽就停在那
  if (!rzRaf) rzRaf = requestAnimationFrame(() => { rzRaf = 0; if (rz.on) setColWidths(rzCols, rzNext) })
}
function onResizeUp() {
  window.removeEventListener('mousemove', onResizeMove)
  window.removeEventListener('mouseup', onResizeUp)
  if (rzRaf) { cancelAnimationFrame(rzRaf); rzRaf = 0 }
  document.body.style.cursor = ''
  if (rz.on && rzNext) setColWidths(rzCols, rzNext)   // 只点没拖：不定宽
  rz.on = false; rz.c = -1; rz.hover = -1; rzCols = []
  saveWidths()
}
function setColWidths(cols, px) {
  const n = { ...colW.value }
  for (const c of cols) { const f = props.fields[c]; if (f) n[f.key] = Math.max(MIN_COL_W, Math.round(px)) }
  colW.value = n
}
onBeforeUnmount(onResizeUp)

// —— 拖动冻结线改冻结位置（Excel 拖冻结条）——
// 按下即把横滚归零：冻结区本就钉着不动，归零后「待冻的那几列」全在眼前，往左往右都落得到实处；
// 不归零的话，已滚出视野的列在屏幕上没有落点，往右拖会一格也走不动。
const fzDrag = reactive({ on: false, x: 0, n: 0 })
let fzCands = []
function fzHost(clientX) { const h = host.value; return h ? clientX - h.getBoundingClientRect().left : clientX }
function fzBuildCands() {
  const el = root.value; if (!el) return []
  const { idx, ths } = fzHeadCells()
  const x0 = el.offsetLeft + el.clientLeft
  let x = idx ? idx.getBoundingClientRect().width : 34
  const out = [{ n: 0, x: x0 + x }]
  const lim = el.clientWidth * 0.7                       // 冻结区不许吃掉七成视野，否则滚动区无处可看
  for (let i = 0; i < ths.length - 1; i++) {
    x += ths[i].getBoundingClientRect().width
    if (x > lim) break
    out.push({ n: i + 1, x: x0 + x })
  }
  return out
}
function onFzDown(e) {
  if (e.button !== 0) return
  e.preventDefault()
  const el = root.value; if (!el) return
  el.scrollLeft = 0
  fzCands = fzBuildCands()
  fzDrag.on = true; fzDrag.n = frozenVisCount.value; fzDrag.x = fzBar.x
  window.addEventListener('mousemove', onFzMove)
  window.addEventListener('mouseup', onFzUp)
  window.addEventListener('keydown', onFzKey, true)
}
function onFzMove(e) {
  if (!fzDrag.on || !fzCands.length) return
  const px = fzHost(e.clientX)
  let best = fzCands[0]
  for (const c of fzCands) if (Math.abs(c.x - px) < Math.abs(best.x - px)) best = c
  fzDrag.n = best.n; fzDrag.x = best.x
}
function onFzUp() { const n = fzDrag.n; endFzDrag(); setFreeze(n) }
function onFzKey(e) { if (e.key === 'Escape') { e.stopPropagation(); endFzDrag() } }   // Esc 取消，保持原冻结位
function endFzDrag() {
  fzDrag.on = false
  window.removeEventListener('mousemove', onFzMove)
  window.removeEventListener('mouseup', onFzUp)
  window.removeEventListener('keydown', onFzKey, true)
}

const firstVisSelCol = () => (visSelCols.value.length ? visSelCols.value[0] : 0)
const lastVisSelCol = () => { const v = visSelCols.value; return v.length ? v[v.length - 1] : 0 }
// 从列 c 朝 dir(±1) 取下一可见可选列；c 自身隐藏时取该方向最近可见列
function visColAfter(c, dir) {
  const vis = visSelCols.value
  if (!vis.length) return c
  const i = dp(c)
  if (i >= 0) return vis[Math.max(0, Math.min(vis.length - 1, i + dir))]
  return dir >= 0 ? vis[0] : vis[vis.length - 1]      // c 已隐藏：贴到该方向的端点
}
// Tab/Shift+Tab：走到本行末列换到下一行首列（反向亦然），与 Excel 一致——旧版夹在末列原地不动，
// 一行填到头就得手动回首列。到表尾/表首无处可换时保持原地。
function tabMove(back) {
  const vis = visSelCols.value
  if (!vis.length) return
  const i = dp(range.fc)
  if (!back && i === vis.length - 1) { if (range.fr < props.stations.length - 1) setFocus(range.fr + 1, vis[0], false); return }
  if (back && i === 0) { if (range.fr > 0) setFocus(range.fr - 1, vis[vis.length - 1], false); return }
  setFocus(range.fr, visColAfter(range.fc, back ? -1 : 1), false)
}
// 取单元格文本（复制用）：只读列取其计算值；select 字段取显示名（而非内部存值 id）——这样复制出去
// 看到的就是名字，粘贴回来时 normalizeFieldValue() 也能按名字正确匹配回对应选项，名字和值的口径统一。
function cellText(s, c) { return isRO(c) ? (props.roValues[s._id] != null ? props.roValues[s._id] : '') : displayValue(s, props.fields[c]) }
// select 字段选项：优先用父组件传入的动态选项（如载波信号库），否则用字段静态 options。
// 选项元素可以是普通字符串，也可以是 { value, label }（用于值与显示名不同，如载波信号配置 id→名称）。
function fieldOptions(f) { return props.selectOptions[f.key] || f.options || [] }
const optVal = (o) => (o && typeof o === 'object') ? o.value : o
const optLabel = (o) => (o && typeof o === 'object') ? o.label : o
// 该列是否为库引用列 → 返回其资源库子栏 key（'carrier'/'station'/'sat'），否则 null
const libOf = (f) => (f && f.type === 'select' ? (props.libFields[f.key] || null) : null)
// 库引用和组参同序：id、旧名称、第一份。删除后显示、勾选和编辑都跟随实际回退项，不回写旧场景。
function selectedOption(row, f) {
  const value = row[f.key] ?? ''
  const opts = fieldOptions(f)
  if (!libOf(f)) return opts.find((o) => optVal(o) === value)
  if (value === '') return opts[0]
  return opts.find((o) => optVal(o) === value) || opts.find((o) => optLabel(o) === value) || opts[0]
}
function selectedValue(row, f) {
  return optVal(selectedOption(row, f)) ?? row[f.key] ?? ''
}
// 格内「编辑参数」钮：先把焦点落到本格（详细预算随之切到该行），再让 App 导航到资源库的对应条目。
function editLibCell(r, c) {
  const f = props.fields[c]
  const lib = libOf(f)
  if (!lib) return
  if (editing.value) endEdit()
  setFocus(r, c, false)
  emit('editLib', lib, selectedValue(props.stations[r], f))
}
// 下拉项内「编辑参数」钮：编辑的是该选项对应的条目，**不改变本行选择**（选值仍走点标签本身）
function editLibOpt(o) {
  const f = ddField.value
  const lib = libOf(f)
  if (!lib) return
  const v = optVal(o)
  endEdit()   // 关下拉、收编辑态（select 的 endEdit 只做值归一，本行选择未动）
  emit('editLib', lib, v == null ? '' : v)
}
// 单元格显示值：select 字段按选项表把存值换算成展示名，其余原样。
function displayValue(s, f) {
  if (f.ro) return roVal(s, f)   // 计算列：显示/复制一律取 extraValues 映射
  if (f.type !== 'select') return s[f.key]
  const hit = selectedOption(s, f)
  return hit ? optLabel(hit) : s[f.key]
}
// 单元格留空时「浅显示」的默认值（占位提示，对标 Handsontable placeholder + placeholderCellClassName）：
// 值真为空且该字段有非空默认值时返回其显示文本，否则 ''。params.js 的 f.def 即引擎 pickNum 的「空→默认」
// 回退值（口径严格对齐），故这里显示的就是留空实际会按之计算的值——让用户一眼看到默认，不必去猜。
// 灰字仅为提示、非真实数据：复制/导出仍取空（cellText 走 displayValue，与 Excel 占位一致）。
function gridDisplay(s, f) {
  const v = ghost(s, f) || displayValue(s, f)
  const automatic = v === s._geoAuto?.[f.key] || !String(s[f.key] ?? '').trim()
  if (!f.auto || !automatic || !v || !Number.isFinite(Number(v))) return v
  const n = Number(v)
  return n !== 0 && Math.abs(n) < 0.001 ? n.toPrecision(3) : String(Number(n.toFixed(3)))
}
function ghost(s, f) {
  if (f.ro) return ''   // 计算列无默认占位
  const v = s[f.key]
  if (v != null && String(v).trim() !== '') return ''
  if (props.ghostOf) { const g = props.ghostOf(s, f); if (g != null && g !== '') return String(g) }
  if (f.def == null || f.def === '') return ''
  if (f.type === 'select') { const hit = fieldOptions(f).find((o) => optVal(o) === f.def); return hit ? optLabel(hit) : f.def }
  return f.def
}
// 写入 select 字段时做一次归一化：粘贴/批量设值/直接键入这些路径拿到的是「自由文本」，
// 用户很可能填的是看到的显示名（如载波信号配置名）而不是内部存值(id)——原样存进去会匹配不上任何选项，
// 表现为「只认下拉框选的，手动打/粘贴名字不算数」。这里按显示名兜底换算成正确的存值；
// 已经是合法存值、或非 select 字段，原样返回。
function normalizeFieldValue(f, raw) {
  if (f.type !== 'select') return raw
  const opts = fieldOptions(f)
  if (opts.some((o) => optVal(o) === raw)) return raw
  const s = String(raw == null ? '' : raw).trim()
  const hit = opts.find((o) => String(optLabel(o)).trim() === s)
  return hit ? optVal(hit) : raw
}
// Preserve the source coordinates for automatic map queries and calculation.
const isLatLonKey = (key) => geoGroups.value.some((g) => g.lon === key || g.lat === key)
function clampLatLon(val) {
  const s = String(val == null ? '' : val).trim()
  if (s === '') return s
  const n = Number(toHalf(s))                                                        // 全角减号/数字归一，负数经纬度可解
  return Number.isFinite(n) ? String(n) : val
}

// 城市名归一：去全部空白（含全角空格）+ 小写。库内城市名不带行政后缀（是「北京」不是「北京市」），
// 故再给一个去后缀的宽松键，让 Excel 里常见的「北京市 / 香港特别行政区」也能对上（库名无这些后缀，不会引入歧义）。
const cityKey = (s) => String(s == null ? '' : s).replace(/\s+/g, '').toLowerCase()
const cityKeyLoose = (s) => cityKey(s).replace(/(?:特别行政区|自治区|地区|市)$/, '')
// 按名字查城市库：先归一后精确匹配，再退一步用去后缀的宽松键。查不到返回 null（不猜、不模糊，免得静默写错坐标）。
// 中英两名都比（cityNameKeys）：英文界面导入写进去的是「Beijing」，中文界面是「北京」，从 Excel 粘来的两种都可能。
function findCityByName(name) {
  const k = cityKey(name)
  if (!k) return null
  const list = props.cities
  const hitBy = (key) => list.find((c) => cityNameKeys(c).some((n) => cityKey(n) === key)) || null
  const hit = hitBy(k)
  if (hit) return hit
  const lk = cityKeyLoose(name)
  return (lk && lk !== k) ? hitBy(lk) : null
}
// 地球站名称命中城市库 → 自动带入该城市经纬度（写入所属站址组）。
// keep：本轮已显式带入经/纬度的键（整行粘贴/填充场景）——名字反查不得覆盖它们。
// 返回经纬度是否真的被改写（命中但坐标本就一致时返回 false）；调用方据此联动 autoGeo 补降雨/海拔，
// 避免无谓重算把手改的降雨率/海拔冲掉，也免得整表粘贴时打出成百次无用的 geoFill。
function applyCityByName(row, g, keep) {
  if (!g || !props.cities.length) return false
  const hit = findCityByName(row[g.name])
  if (!hit) return false
  let changed = false
  for (const [key, val] of [[g.lon, hit.lon], [g.lat, hit.lat]]) {
    if (!key || val == null || (keep && keep.has(key))) continue
    const v = clampLatLon(val)
    if (row[key] !== v) { row[key] = v; changed = true }
  }
  return changed
}
// 粘贴/填充/批量设值写完一行后统一收口：把本轮写进「地球站位置」列的名字按城市库反查经纬度
// （不覆盖本轮显式带入的经纬度），命中改写的站址组并入 coordKinds，由调用方联动 autoGeo 补降雨/海拔
// ——批量写入路径与单格编辑（endEdit）口径一致：填名字即带出站址。
function applyCityForNames(row, nameKinds, keepCoord, coordKinds) {
  for (const kind of nameKinds) {
    const g = geoGroups.value.find((x) => x.kind === kind)
    if (g && applyCityByName(row, g, keepCoord)) coordKinds.add(kind)
  }
}

// —— 撤销/重做 ——
// 一步＝一次批量操作，或一次单元格提交（Excel 口径）：单格编辑在进入编辑时记下整表快照（_editSnap），
// 提交时值真的变了才把那份快照压栈——由此触发的联动回填（站名 → 经纬度、经纬度 → 降雨率 / 海拔，含 autoGeo
// 异步写回）都落在这一步里，Ctrl+Z 一次全撤。
const undoStack = ref([]); const redoStack = ref([])
const snapshot = () => props.stations.map((s) => ({ ...s }))
function restore(snap) { props.stations.splice(0, props.stations.length, ...snap.map((s) => ({ ...s }))) }
function pushSnap(snap) { undoStack.value.push(snap); if (undoStack.value.length > 100) undoStack.value.shift(); redoStack.value = [] }
function pushUndo() { pushSnap(snapshot()) }
function undo() { if (!undoStack.value.length) return; redoStack.value.push(snapshot()); restore(undoStack.value.pop()) }
function redo() { if (!redoStack.value.length) return; undoStack.value.push(snapshot()); restore(redoStack.value.pop()) }
// 宿主载入 / 切换配置时调：栈里是上一份配置的行快照，留着的话一按撤销就把那份表整个灌进当前配置
// （链路预算四窗是自动保存，约 1 s 后就写进当前配置）。表格组件不随配置重建，栈只能由宿主显式清。
function clearSelection() { sel.value = {}; rangeActive.value = false }
function clearHistory() { undoStack.value = []; redoStack.value = []; clearSelection() }
defineExpose({ clearHistory, clearSelection, selectRowAt, visFields, showColumns })

// —— 行多选（行级批量）——
const sel = ref({})
const selectedRows = computed(() => props.stations.filter((s) => sel.value[s._id]))
const allSelected = computed(() => props.stations.length > 0 && props.stations.every((s) => sel.value[s._id]))
function toggleAll() { rangeActive.value = 'rows'; const v = !allSelected.value; const m = {}; if (v) for (const s of props.stations) m[s._id] = true; sel.value = m }

// —— 增删行 ——
// 新行＝纯空行（各列留空，不带 北京/默认口径 等默认值，由用户自行填写或粘贴）；_id 由模块级计数器保证全局唯一。
function makeRow() { const row = {}; for (const f of props.fields) row[f.key] = ''; row._id = 'r' + (_rowSeq++); return row }
// 「＋ 增加」：默认 Excel 式在当前聚焦行的下方插入一行（纯空行）；atEnd=true（表尾「增加一行」）恒追加到末尾。
// 焦点落到新行的「地球站位置」列，便于直接键入站名。
function addRow(atEnd) {
  const at = atEnd === true ? props.stations.length : (props.stations.length ? Math.min(props.stations.length, range.fr + 1) : 0)
  pushUndo()
  props.stations.splice(at, 0, makeRow())
  sel.value = {}
  setFocus(at, cityFieldIdx.value >= 0 ? cityFieldIdx.value : firstVisSelCol(), false)
}
function removeRow(i) { pushUndo(); const id = props.stations[i]._id; props.stations.splice(i, 1); delete sel.value[id] }
function removeSelected() {
  if (!selectedRows.value.length) return
  pushUndo()
  const ids = new Set(selectedRows.value.map((s) => s._id))
  for (let i = props.stations.length - 1; i >= 0; i--) if (ids.has(props.stations[i]._id)) props.stations.splice(i, 1)
  sel.value = {}
}
function clearAll() { if (!props.stations.length) return; pushUndo(); props.stations.splice(0, props.stations.length); sel.value = {}; range.ar = range.fr = 0; range.ac = range.fc = firstVisSelCol() }

// ============ 电子表格单元格选区 ============
const rangeActive = ref(false)
const range = reactive({ ar: 0, ac: 0, fr: 0, fc: 0 }) // anchor / focus (行,列)
watch(() => props.stations.length, length => {
  const last = Math.max(0, length - 1)
  range.fr = Math.min(range.fr, last)
  range.ar = Math.min(range.ar, last)
}, { flush: 'sync' })
const editing = ref(null) // { r, c }
let dragging = false
const r0 = computed(() => Math.min(range.ar, range.fr))
const r1 = computed(() => Math.max(range.ar, range.fr))
// 列边界一律走显示位（dp）：range.ac/fc 仍存**原始列下标**（钉/取消钉之后焦点跟着那一列走），
// 但「谁在选区里」「按什么次序遍历」都由显示序说了算。
const dp0 = computed(() => { const a = dp(range.ac), b = dp(range.fc); return Math.min(a < 0 ? 0 : a, b < 0 ? 0 : b) })
const dp1 = computed(() => Math.max(dp(range.ac), dp(range.fc)))
const selCols = computed(() => visSelCols.value.slice(dp0.value, dp1.value + 1))   // 选区跨过的列，按显示序
const c0 = computed(() => (selCols.value.length ? selCols.value[0] : 0))           // 选区最左/最右列（显示序）
const c1 = computed(() => (selCols.value.length ? selCols.value[selCols.value.length - 1] : 0))
const inSel = (r, c) => { if (r < r0.value || r > r1.value) return false; if (selectedRows.value.length && !sel.value[props.stations[r]?._id]) return false; const i = dp(c); return i >= dp0.value && i <= dp1.value }
// Explicit row selection takes precedence over its bounding cell rectangle (Ctrl can leave gaps).
const resultRowIds = computed(() => selectedRows.value.length || rangeActive.value === 'rows'
  ? selectedRows.value.map((s) => s._id)
  : rangeActive.value ? props.stations.slice(r0.value, r1.value + 1).map((s) => s._id) : [])
const resultRowSet = computed(() => new Set(resultRowIds.value))
watch(resultRowIds, (ids) => emit('selectionChange', ids))

const isFocus = (r, c) => r === range.fr && c === range.fc
const isEditing = (r, c) => editing.value && editing.value.r === r && editing.value.c === c

function setFocus(r, c, extend) {
  rangeActive.value = true
  r = Math.max(0, Math.min(props.stations.length - 1, r))
  if (dp(c) < 0) c = firstVisSelCol()          // 落到隐藏列/越界列上就贴回可见区（显示序下不能再按数值夹）
  const rowChanged = range.fr !== r || (props.singleSite && props.focusId !== props.stations[r]?._id)
  range.fr = r; range.fc = c
  if (!extend) { range.ar = r; range.ac = c }
  // 聚焦行变化通知父组件（链路表：联动下方「详细预算」切到该行链路）
  if (rowChanged && props.stations[r]) emit('rowFocus', r, props.stations[r]._id)
}
// 聚焦格的常驻捕获输入框（导航/编辑共用同一个真实 <input>，见模板 .sg-cap）：焦点始终落在它上，
// 中文输入法从首个拼音字母起就有真实可编辑目标，不再吞首字母。RO 列等无捕获框的格退回聚焦容器本身。
function capEl() { return root.value ? root.value.querySelector('input.sg-cap') : null }
// 取焦点一律 preventScroll —— 原生 focus() 会顺手把元素「滚进视野」，而它不认 sticky：序号列/冻结列/表头
// 在它眼里是普通内容，只要格子进了滚动容器的内容盒就收工，于是刚点的格被滚到序号列底下；更糟的是它会
// 连所有可滚祖先一起滚（分节流 .lbx-flow），点一格整页乱跳、底部横条自己跑。滚动改由 ensureVisible() 接管。
function focusGrid() {
  nextTick(() => {
    const el = capEl()
    if (el) el.focus({ preventScroll: true })
    else if (root.value) root.value.focus({ preventScroll: true })
    ensureVisible()
  })
}
// —— 聚焦格可见性（Excel 口径：只补差额的最小滚动）——
// sticky 覆盖层（左：序号列+冻结列；上：表头；右：只读末列）按「可视内容区」内缩掉，聚焦格才不会藏在它们后面；
// 用 clientWidth/clientHeight 而非 rect 宽高，滚动条占位也自然扣除。鼠标框选/拖填充期间不介入（光标本就在格上）。
function stickyPads() {
  const el = root.value
  const idx = el.querySelector('thead tr.sg-hrow th.sg-sel')
  const head = el.querySelector('thead')
  const ro = props.roLabel ? el.querySelector('thead th.sg-ro') : null
  return {
    left: fzW.value || (idx ? idx.offsetWidth : 34),   // 实测的序号列+冻结列总宽，与 <table> 上的 --sg-fzw 同一口径
    top: head ? head.offsetHeight : 0,
    right: ro ? ro.offsetWidth : 0
  }
}
function ensureVisible(c) {
  if (dragging || fill.active || rowDragging || colDragging) return
  const el = root.value; if (!el) return
  const cell = el.querySelector('.sg-cell.focus'); if (!cell) return
  const col = c == null ? range.fc : c
  const pad = stickyPads()
  const cr = cell.getBoundingClientRect(), sr = el.getBoundingClientRect()
  // 点行号时选区铺到末列，但用户仍在看原来的列；Ctrl 加选也要保持横滚位置。
  if (!(isKeyCol(col) || isRO(col) || rangeActive.value === 'rows')) {
    const vl = sr.left + pad.left, vr = sr.left + el.clientWidth - pad.right
    let dx = 0
    if (cr.right > vr) dx = cr.right - vr
    if (cr.left - dx < vl) dx = cr.left - vl     // 格比可视区还宽时靠左对齐（与 Excel 一致）
    if (dx) el.scrollLeft += dx
  }
  const vt = sr.top + pad.top, vb = sr.top + el.clientHeight
  let dy = 0
  if (cr.bottom > vb) dy = cr.bottom - vb
  if (cr.top - dy < vt) dy = cr.top - vt
  if (dy) el.scrollTop += dy
}
// 滚轮（Excel 口径）：竖滚只管纵向，横滚只认 Shift+滚轮/触控板横向手势。
// 表内纵向滚不动时（分节流里站表按内容自适应高、纵滚统一交给页面）把竖滚原样转给最近的可滚祖先——
// 因为 Chromium 对「只有横向能滚」的容器会把竖滚折成横滚，那是「底部横条自己乱跑」的另一半原因；
// 祖先也滚不动就直接吞掉（Excel 到底了就是不动），绝不拿竖滚去挪横条。
let _wheelAnc = null
function scrollableAncestorY(el) {
  if (_wheelAnc && _wheelAnc.isConnected && _wheelAnc.contains(el) && _wheelAnc.scrollHeight - _wheelAnc.clientHeight > 1) return _wheelAnc
  for (let p = el.parentElement; p; p = p.parentElement) {
    const ov = getComputedStyle(p).overflowY
    if ((ov === 'auto' || ov === 'scroll') && p.scrollHeight - p.clientHeight > 1) { _wheelAnc = p; return p }
  }
  return null
}
function onWheel(e) {
  const el = root.value
  if (!el || e.ctrlKey || e.shiftKey) return                                  // 缩放 / Shift 横滚：交给原生
  const dy = e.deltaY
  if (!dy || e.deltaX === 0 || Math.abs(e.deltaX) >= Math.abs(dy)) return     // 纯竖滚滚轮或横向手势：交给原生合成线程（仅触控板竖滑夹带微小 deltaX 时拦下转交祖先纵滚，防底部横条漂移）
  const room = el.scrollHeight - el.clientHeight
  if (room > 1 && (dy > 0 ? el.scrollTop < room - 1 : el.scrollTop > 1)) return   // 表内还能纵滚：原生
  e.preventDefault()
  const anc = scrollableAncestorY(el)
  if (anc) anc.scrollTop += dy * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? anc.clientHeight : 1)
}

function onDown(r, c, e) {
  if (isEditing(r, c)) return
  e.preventDefault()
  if (editing.value) endEdit()          // 点击其它格＝提交当前编辑（归一化/城市联动照跑），与 Excel 一致
  if (!e.shiftKey) sel.value = {}        // 普通点击收起整行勾选，选区归一（避免单元格选区与整行勾选并存）
  setFocus(r, c, e.shiftKey)
  dragging = true
  focusGrid()
}
function onEnter(r, c) {
  if (fill.active) { fill.toR = Math.max(fill.r1, r); return }   // 填充柄拖拽：只向下跟踪行
  if (dragging) setFocus(r, c, true)
}
function onUp() {
  if (fill.active) { fill.active = false; applyFill() }
  dragging = false; rowDragging = false; colDragging = false
  stopAutoScroll()
}

// 拖拽（框选/填充/选行）到容器边缘时自动滚动，使底部滚动条跟随。
// 速度按越界距离渐进（Excel 式加速：贴着边缘慢慢挪、甩远了快滚），旧版恒定 16px/帧一碰边就窜出去。
let scrollRAF = null, scrollVX = 0, scrollVY = 0
const edgeVel = (over) => Math.min(30, 2 + over * 0.45)
function onDragMove(e) {
  if (!(dragging || fill.active || rowDragging || colDragging)) { stopAutoScroll(); return }
  const el = root.value; if (!el) return
  const r = el.getBoundingClientRect(), edge = 28
  const right = r.left + el.clientWidth, bottom = r.top + el.clientHeight   // 扣掉滚动条占位，鼠标压在横条上不算越界
  scrollVX = e.clientX > right - edge ? edgeVel(e.clientX - (right - edge)) : (e.clientX < r.left + edge ? -edgeVel((r.left + edge) - e.clientX) : 0)
  scrollVY = e.clientY > bottom - edge ? edgeVel(e.clientY - (bottom - edge)) : (e.clientY < r.top + edge ? -edgeVel((r.top + edge) - e.clientY) : 0)
  if ((scrollVX || scrollVY) && !scrollRAF) scrollRAF = requestAnimationFrame(autoScrollTick)
}
function autoScrollTick() {
  const el = root.value
  if (!el || !(dragging || fill.active || rowDragging || colDragging) || (!scrollVX && !scrollVY)) { scrollRAF = null; return }
  el.scrollLeft += scrollVX; el.scrollTop += scrollVY
  scrollRAF = requestAnimationFrame(autoScrollTick)
}
function stopAutoScroll() { scrollVX = scrollVY = 0; if (scrollRAF) { cancelAnimationFrame(scrollRAF); scrollRAF = null } }

// —— 序号列：点击/长按拖拽框选行 ——
let rowDragging = false, rowAnchor = 0
let colDragging = false, colAnchor = 0
// 宿主从表外切换算例时，同步折叠原选区和 Shift 锚点，保留外部控件的键盘焦点。
let externalFocus = false
function selectRowAt(index, { active = true } = {}) {
  if (!props.stations[index]) return
  sel.value = {}
  externalFocus = true
  // 载入配置只恢复落点，不把旧选区带过去或触发预览。
  rangeActive.value = active
  range.ar = range.fr = rowAnchor = index
  range.ac = range.fc = active && range.ac === range.fc && dp(range.fc) >= 0 ? range.fc : firstVisSelCol()
  nextTick(() => { externalFocus = false; ensureVisible() })
}
function selectRowRange(a, b) {
  const lo = Math.min(a, b), hi = Math.min(Math.max(a, b), props.stations.length - 1), m = {}
  for (let r = lo; r <= hi; r++) m[props.stations[r]._id] = true
  sel.value = m
}
// 整行勾选(sel)后把单元格选区(range)同步铺到这些行的全部列——这样 Ctrl+C/X/V、Delete 等快捷键都按整行生效
// （否则它们只认单元格选区，会对上一次遗留的某个格误操作）。与右键 onIdxContext 已有的做法一致。
function syncRangeToRows() { const idx = selectedRowIdx(); if (idx.length) selectFullRows(idx[0], idx[idx.length - 1]) }
// 整行选择走 selectFullRows 直写 range，不经 setFocus，所以要在这里自己报聚焦行（Excel：点行头即活动行）。
// Shift 扩选与拖刷不报：Excel 里活动格留在锚点行。
function emitRowFocus(i) { const s = props.stations[i]; if (s) emit('rowFocus', i, s._id) }
function onRowDown(i, e) {
  rangeActive.value = 'rows'
  e.preventDefault()
  if (editing.value) endEdit()
  if (e.ctrlKey || e.metaKey) {   // Ctrl+点：增/减单行（离散多选）
    sel.value = { ...sel.value, [props.stations[i]._id]: !sel.value[props.stations[i]._id] }
    rowAnchor = i; syncRangeToRows(); emitRowFocus(i); focusGrid(); return
  }
  rowDragging = true
  if (e.shiftKey) selectRowRange(rowAnchor, i)     // Shift：从锚点行扩展（与 Excel 一致），不改锚点
  else { rowAnchor = i; sel.value = { [props.stations[i]._id]: true } }
  syncRangeToRows(); if (!e.shiftKey) emitRowFocus(i); focusGrid()
}
function onRowEnter(i) { if (rowDragging) { selectRowRange(rowAnchor, i); syncRangeToRows() } }

// —— 列头：点击/拖拽选整列（与 Excel 一致；序号列与只读列不参与）——
function selectCols(a, b) {
  rangeActive.value = true
  const vis = visSelCols.value
  const ia = dp(a) < 0 ? 0 : dp(a), ib = dp(b) < 0 ? 0 : dp(b)
  const lo = vis[Math.min(ia, ib)], hi = vis[Math.max(ia, ib)], last = Math.max(0, props.stations.length - 1)
  if (lo === undefined || hi === undefined) return
  sel.value = {}
  range.ar = last; range.ac = lo; range.fr = 0; range.fc = hi   // 铺满整列：锚点底行、焦点顶行
}
function onHeaderDown(c, e) {
  e.preventDefault()
  if (editing.value) endEdit()
  if (!props.stations.length) return
  colDragging = true
  if (e.shiftKey) selectCols(colAnchor, c)
  else { colAnchor = c; selectCols(c, c) }
  focusGrid()
}
function onHeaderEnter(c) { if (colDragging) selectCols(colAnchor, c) }
// 列头右键：进「整列模式」——右键列不在选区内就只选该列；菜单只留列相关项（冻结/隐藏/清列）
function onHeaderContext(c, e) {
  e.preventDefault(); if (editing.value) endEdit(); sel.value = {}; menu.c = c; menu.r = -1
  if (!(dp(c) >= dp0.value && dp(c) <= dp1.value)) { colAnchor = c; selectCols(c, c) }
  focusGrid(); openMenu(e, 'col')
}
// 列头高亮：当前选区铺满全部行且覆盖该列时（点列头/Ctrl+A/Ctrl+Space 都会命中）
const colHeadSel = (c) => props.stations.length > 0 && r0.value === 0 && r1.value === props.stations.length - 1 && dp(c) >= dp0.value && dp(c) <= dp1.value

// —— Excel 填充柄（选区右下角黑色方块）：拖动/双击向下填充【整个选区的列】，按选中行循环复制，与 Excel 一致 ——
const fill = reactive({ active: false, r0: 0, r1: 0, d0: 0, d1: 0, toR: 0 })   // d0/d1＝列的**显示位**区间
const inFill = (r, c) => { if (!fill.active) return false; const i = dp(c); return i >= fill.d0 && i <= fill.d1 && r > fill.r1 && r <= fill.toR }
const isFillAnchor = (r, c) => r === r1.value && c === c1.value   // 选区右下角 = 填充柄所在格
function onFillDown(e) {
  e.stopPropagation(); e.preventDefault()
  editing.value = null
  fill.active = true; fill.r0 = r0.value; fill.r1 = r1.value; fill.d0 = dp0.value; fill.d1 = dp1.value; fill.toR = r1.value
  focusGrid()
}
// 把选区(r0..r1 × cols)按行循环向下填到 toR（只读列跳过）；并把选区扩展到填充范围。
// cols 是**按显示序**的列下标数组（钉住的列被提到最左，遍历次序必须与屏幕一致）。
const editPattern = (row, key) => { if (props.gridId === 'lb.links') markGrdEdit(row, key) }
function fillDownTo(r0_, r1_, cols, toR) {
  const lo = r1_ + 1, hi = toR
  if (hi < lo || !cols.length) return
  pushUndo()
  const srcN = r1_ - r0_ + 1
  for (let r = lo; r <= hi; r++) {
    const row = props.stations[r]; const srcRow = props.stations[r0_ + ((r - lo) % srcN)]
    const coordKinds = new Set()       // 填充改动了哪些站址组的经纬度 → 按组联动 autoGeo（与粘贴/单格编辑口径一致）
    const filledAuto = new Set()       // 填充已显式带入的降雨/海拔列：重算时跳过，不覆盖填充值
    const nameKinds = new Set()        // 填充写了哪些站址组的「地球站位置」→ 按名字反查城市库带出经纬度
    const keepCoord = new Set()        // 本轮显式填入的经/纬度键：名字反查不得覆盖
    for (const c of cols) {
      if (isRO(c) || isReadonlyCol(c)) continue
      const f = props.fields[c]; const v = srcRow[f.key]
      const g = geoOfKey(f.key)
      const nonEmpty = String(v == null ? '' : v).trim() !== ''
      if (g && f.key === g.name) { if (nonEmpty) nameKinds.add(g.kind) }
      else if (g) { if (row[f.key] !== v) coordKinds.add(g.kind); if (nonEmpty) keepCoord.add(f.key) }
      if (f.auto && nonEmpty) { filledAuto.add(f.key); manualGeoValue(row, f.key) }
      row[f.key] = v
      editPattern(row, f.key)
    }
    applyCityForNames(row, nameKinds, keepCoord, coordKinds)
    if (props.autoGeo) for (const kind of coordKinds) props.autoGeo(row, filledAuto, kind)
  }
  range.ar = r0_; range.ac = cols[0]; range.fr = hi; range.fc = cols[cols.length - 1]
}
function applyFill() { fillDownTo(fill.r0, fill.r1, visSelCols.value.slice(fill.d0, fill.d1 + 1), fill.toR) }
// 双击填充柄 → 从选区底部向下填到最后一行（整个选区的列）
function onFillDbl(e) {
  e.stopPropagation()
  if (r1.value >= props.stations.length - 1) return
  fillDownTo(r0.value, r1.value, selCols.value, props.stations.length - 1)
}

let _editOrig = null   // 进入编辑时的原值：用于判断名称是否真的改动（避免无改动失焦时误覆盖经纬度）
let _editSnap = null   // 进入编辑时的整表快照：提交时值真的变了才压进撤销栈（单格提交＝一步）
const sameVal = (a, b) => (a == null ? '' : String(a)) === (b == null ? '' : String(b))
// F2/双击进入编辑：select 字段弹原生下拉；其余字段把原值带入常驻捕获框、光标置末尾（插入而非整体替换，与 Excel 一致）。
// 直接键入/输入法进入编辑不走这里——它们由 .sg-cap 的 @input/@compositionstart（onCapInput/onCapCompStart）就地翻成编辑态，
// 使中文输入法从第一个拼音字母起就落在真实 <input> 内，不丢首字母。
function startEdit(r, c) {
  if (isRO(c) || isReadonlyCol(c)) return   // 只读列 / 只读字段不可编辑
  const f = props.fields[c]
  if (f.type === 'select') { openDropdown(r, c); return }   // select：委托自建下拉列表（替代原生 <select>）
  _editOrig = props.stations[r][f.key]
  _editSnap = snapshot()
  editing.value = { r, c, typed: false }
  nextTick(() => {
    const el = capEl()
    if (!el) return
    el.value = _editOrig == null ? '' : String(_editOrig)   // 带出原值供编辑
    el.focus({ preventScroll: true })
    if (el.setSelectionRange) { const n = el.value.length; try { el.setSelectionRange(n, n) } catch (e) { /* ignore */ } }
  })
}
function endEdit() {
  closeDropdown()
  if (editing.value) {
    const { r, c } = editing.value
    const f = props.fields[c]
    const row = props.stations[r]
    if (f && (editing.value.geoTyped || row[f.key] !== _editOrig)) editPattern(row, f.key)
    if (f?.auto && (editing.value.geoTyped || row[f.key] !== _editOrig)) manualGeoValue(row, f.key)
    if (f && f.type === 'select') row[f.key] = normalizeFieldValue(f, row[f.key])
    const g = f && geoOfKey(f.key)
    if (g && f.key === g.name) {
      // 名称真的改动且命中城市库 → 带入该站址组经纬度，并联动 autoGeo 重算降雨/海拔
      if (row[f.key] !== _editOrig && applyCityByName(row, g) && props.autoGeo) props.autoGeo(row, undefined, g.kind)
    } else if (g && props.autoGeo) {
      if (row[f.key] !== _editOrig) props.autoGeo(row, undefined, g.kind)   // 仅坐标真的改动才重算降雨/海拔，避免 Enter/Tab 掠过未改坐标时清掉手改值
    }
    // 值真的变了才算一步（F2 进去原样回车 / 下拉点回原项不压栈）；联动回填已在上面跑完，同属这一步
    if (_editSnap && f && row && !sameVal(row[f.key], _editOrig)) pushSnap(_editSnap)
  }
  editing.value = null; _editOrig = null; _editSnap = null
  const el = capEl(); if (el) el.value = ''   // 复位捕获框为空，供下次「键入即替换」
  focusGrid()
}
// Esc 取消编辑：还原编辑前的值，不提交、不做归一化/城市联动（与 Excel 一致）
function cancelEdit() {
  closeDropdown()
  if (editing.value) {
    const { r, c } = editing.value; const f = props.fields[c]
    if (f) props.stations[r][f.key] = _editOrig
  }
  editing.value = null; _editOrig = null; _editSnap = null
  const el = capEl(); if (el) el.value = ''
  focusGrid()
}
// Backspace（Excel）：清空活动格并进入编辑——Enter / 失焦提交（算一步），Esc 还原。select 列没有可编辑文本，等同 Delete。
function clearAndEdit(r, c) {
  if (isRO(c) || isReadonlyCol(c) || !props.stations[r]) return
  const f = props.fields[c]
  if (f.type === 'select') { clearSel(); return }
  _editOrig = props.stations[r][f.key]
  _editSnap = snapshot()
  props.stations[r][f.key] = ''
  editing.value = { r, c, typed: true }
  nextTick(() => { const el = capEl(); if (el) { el.value = ''; el.focus({ preventScroll: true }) } })
}
// 常驻捕获框 / 原生下拉的键盘处理。导航态（未进入编辑）不接管——交还冒泡给容器 onKey 做方向/命令键；
// 编辑态才处理提交/取消/跳格。组字中（isComposing/229）一律放行，让 Enter/Esc 去确认/取消输入法候选，勿误提交单元格。
function onCapKey(e) {
  if (!editing.value) return
  if (e.isComposing || e.keyCode === 229) return
  if (dd.open) { onDropdownKey(e); e.stopPropagation(); return }   // 下拉列表打开中：键盘交给列表模型（上下移高亮/Enter·Tab 提交/Esc 取消/字符前缀跳转）
  if (e.key === 'Enter') { endEdit(); setFocus(range.fr + (e.shiftKey ? -1 : 1), range.fc); e.preventDefault() }   // Shift+Enter 上移
  else if (e.key === 'Escape') { cancelEdit(); e.preventDefault() }
  else if (e.key === 'Tab') { endEdit(); tabMove(e.shiftKey); e.preventDefault() }
  e.stopPropagation()
}
// 在聚焦格里开始键入 / 输入法组字：把常驻捕获框就地翻成编辑态（首字母已落在真实 input 内，输入法不丢字）。
// 首次进入时记下原值 _editOrig（供名称→城市 / 经纬度→autoGeo 的改动判定）；捕获框进入编辑前为空 → 键入即替换。
function beginCapEdit(r, c) {
  if (editing.value || isRO(c)) return
  _editOrig = props.stations[r][props.fields[c].key]
  _editSnap = snapshot()
  editing.value = { r, c, typed: true }
}
function onCapCompStart(r, c) {
  if (isReadonlyCol(c)) return   // 只读字段：忽略输入法组字
  if (props.fields[c].type === 'select') { if (!dd.open) openDropdown(r, c); return }   // select：组字即开组合框（输入用于过滤）
  beginCapEdit(r, c)
}
function onCapInput(e, r, c) {
  if (isReadonlyCol(c)) { e.target.value = ''; return }   // 只读字段：不接受键入
  const f = props.fields[c]
  if (f.type === 'select') {   // select＝组合框：输入即开列表并作为过滤词（不写行，提交时才落值）
    if (!dd.open) openDropdown(r, c, e.target.value)
    else { dd.query = e.target.value; dd.active = 0 }
    return
  }
  beginCapEdit(r, c)
  // 数字列即时归一全角→半角（尤其全角减号－ U+FF0D），使存值恒为半角 → 经纬度/增益等负数不被 Number() 吞；文本列原样
  if (editing.value && (f.auto || isGrdCell(f.key))) editing.value.geoTyped = true
  if (editing.value) props.stations[r][f.key] = f.type === 'num' ? halfStr(e.target.value) : e.target.value
}
function onCapBlur() {
  if (!editing.value) return                                     // 导航态失焦：不处理
  if (dd.open) return                                            // 下拉列表打开中：失焦由 onDocDown 统一裁决（点列表内选项已用 mousedown.prevent 保住焦点，不算失焦）
  endEdit()                                                      // 文本编辑失焦提交（与 Excel 一致）
}
// 导航态下捕获框已获焦：屏蔽它的原生复制/剪切/粘贴，交回 onKey 的整块（多格/整行）剪贴板逻辑，避免与之双写或落进单格；
// 编辑态放行 → 单元格内文本正常复制/粘贴。
function onCapClip(e) { if (!editing.value) e.preventDefault() }
// 容器（RO 列等无捕获框时的后备焦点持有者）意外获得焦点 → 转交给捕获框，保证输入法有真实编辑目标
function onRootFocus() { if (editing.value) return; const el = capEl(); if (el) el.focus({ preventScroll: true }) }

// ============ 自建下拉编辑器（select 字段）：替换原生 <select> ============
// 为什么弃用原生 <select>：其下拉是 Chromium/OS 级弹层，几何在 .sg-scroll 滚动 + sticky 表头 + 冻结列 + Windows
// 分数缩放(1.25/1.5)/zoomFactor 下「绘制」与「命中测试」按不同取整对齐，行高仅 ~18px 时错位≥一行 → 点「卫星2」却
// 命中上一行「卫星1」；且错选发生在原生弹层内、任何 JS 事件之前，@change/@blur 只能读到已错的值，无从拦截（历史两次修补皆治标）。
// 自建 DOM 列表：每个选项是真实节点、各自 @mousedown.prevent 提交自身绑定的值——点谁提交谁，与网格同一坐标系，结构上根除错位。
// 列表 Teleport 到 body 脱离滚动裁剪与 sticky 层叠；fixed + 编辑格实时 rect 定位；键盘焦点始终留在 .sg-cap（不移入列表，消除「弹出即失焦」）。
// 对标 AG Grid richSelect / Handsontable autocomplete / Univer / x-spreadsheet / Radix / Headless UI——均不用原生 <select>。
// 组合框（select＝可选可输入）：dd.query 为输入过滤词。单点选择走列表、批量录入走打字，两者兼得。
const dd = reactive({ open: false, r: -1, c: -1, active: -1, flip: false, style: {}, query: '' })
const ddEl = ref(null)
const ddField = computed(() => (dd.c >= 0 && dd.c < props.fields.length ? props.fields[dd.c] : null))
const ddOptions = computed(() => (ddField.value ? fieldOptions(ddField.value) : []))
// 过滤：按输入词对显示名/存值做「包含」匹配（忽略大小写）；空输入=全表。
const ddFiltered = computed(() => {
  const all = ddOptions.value
  const q = (dd.query || '').trim().toLowerCase()
  if (!q) return all
  return all.filter((o) => String(optLabel(o)).toLowerCase().includes(q) || String(optVal(o)).toLowerCase().includes(q))
})
// 新增只在显式点击或按 Enter 时执行，不参与选项筛选、粘贴和失焦提交。
const ddCanAdd = computed(() => !!props.addLibConfig && !!libOf(ddField.value))
function addDropdownConfig() {
  if (ddCanAdd.value) commitDropdown(props.addLibConfig(libOf(ddField.value)))
}
const ddCurrent = computed(() => {
  if (!ddField.value || !props.stations[dd.r]) return ''
  return selectedValue(props.stations[dd.r], ddField.value)
})

// seed：以某初值打开（打字/组字进入时把已输入内容带进过滤框）；无 seed=纯选择打开，输入框空、占位显示当前值、全表并高亮当前项。
function openDropdown(r, c, seed) {
  if (isRO(c)) return
  const f = props.fields[c]
  if (!f || f.type !== 'select') return
  if (editing.value && !(editing.value.r === r && editing.value.c === c)) endEdit()
  _editOrig = props.stations[r][f.key]
  _editSnap = snapshot()
  editing.value = { r, c, typed: false }
  setFocus(r, c, false)   // 确保编辑格==聚焦格：组合框输入靠本格的 .sg-cap，二者必须重合（editing 先置好，watch 不会抢焦）
  const cur = selectedValue(props.stations[r], f)
  dd.r = r; dd.c = c; dd.open = true; dd.flip = false
  dd.query = seed == null ? '' : String(seed)
  const all = fieldOptions(f)
  dd.active = dd.query ? 0 : Math.max(0, all.findIndex((o) => optVal(o) === cur))   // 空输入预高亮当前值；打字则高亮首个匹配
  window.addEventListener('scroll', onDropdownReflow, true)   // capture：接住 .sg-scroll 容器不冒泡的滚动
  window.addEventListener('resize', onDropdownReflow)
  window.addEventListener('mousedown', onDocDown, true)
  nextTick(() => {
    const el = capEl()
    if (el) { el.value = dd.query; el.focus({ preventScroll: true }); if (el.setSelectionRange) { const n = el.value.length; try { el.setSelectionRange(n, n) } catch (e) { /* ignore */ } } }
    positionDropdown(); scrollActive()
  })
}
function closeDropdown() {
  if (!dd.open) return
  dd.open = false; dd.r = dd.c = dd.active = -1; dd.style = {}; dd.query = ''
  window.removeEventListener('scroll', onDropdownReflow, true)
  window.removeEventListener('resize', onDropdownReflow)
  window.removeEventListener('mousedown', onDocDown, true)
}
// 从编辑格实时 rect 定位（fixed=视口坐标，天然免疫 scrollLeft/Top 与 sticky 偏移，勿手动加 scrollTop）；下方空间不足且上方够则上翻并夹高
function positionDropdown() {
  const cell = root.value && root.value.querySelector('.sg-cell.editing')
  const pop = ddEl.value
  if (!cell || !pop) return
  const cr = cell.getBoundingClientRect(), gap = 2, vh = window.innerHeight, ph = pop.offsetHeight
  let top = cr.bottom + gap, flip = false
  if (top + ph > vh - 8 && cr.top - gap - ph > 8) { top = cr.top - gap - ph; flip = true }
  const maxH = Math.max(72, Math.round(flip ? (cr.top - gap - 8) : (vh - top - 8)))
  dd.flip = flip
  dd.style = { left: Math.round(cr.left) + 'px', top: Math.round(top) + 'px', minWidth: Math.round(cr.width) + 'px', maxHeight: maxH + 'px' }
}
// 网格滚动/窗口变化：重定位；编辑格被滚出可视网格 → 放弃本次编辑（还原原值）收起，避免把半截输入误提交
function onDropdownReflow() {
  if (!dd.open) return
  const cell = root.value && root.value.querySelector('.sg-cell.editing')
  if (!cell || !root.value) { cancelEdit(); return }
  const cr = cell.getBoundingClientRect(), sr = root.value.getBoundingClientRect()
  if (cr.bottom < sr.top || cr.top > sr.bottom || cr.right < sr.left || cr.left > sr.right) { cancelEdit(); return }
  positionDropdown()
}
// 文档级按下（capture 先于 td/caret 的 mousedown）：点在列表内或当前编辑格内交给各自 handler；点其它处＝提交当前解析值收起
function onDocDown(e) {
  if (!dd.open) return
  if (ddEl.value && ddEl.value.contains(e.target)) return
  const cell = root.value && root.value.querySelector('.sg-cell.editing')
  if (cell && cell.contains(e.target)) return
  commitDropdown(ddCommitValue())
}
function onCaretDown(r, c) {
  if (isReadonlyCol(c)) return   // 只读 select 字段：不弹下拉
  if (dd.open && dd.r === r && dd.c === c) { commitDropdown(ddCommitValue()); return }   // 再点当前 caret＝提交并收起
  if (editing.value) endEdit()
  sel.value = {}
  setFocus(r, c, false)
  openDropdown(r, c)
}
function onOptDown(o) { commitDropdown(optVal(o)) }   // 点选项：提交该选项自身绑定的值（点谁提交谁）
// 提交解析：优先取当前高亮的过滤项；无过滤项（打了字但无匹配）则把输入文本按显示名兜底归一为存值（支持自由录入）。
function ddCommitValue() {
  const filtered = ddFiltered.value
  if (ddCanAdd.value && (dd.active === -1 || (!dd.query && optVal(filtered[dd.active]) === ddCurrent.value))) return _editOrig
  if (filtered.length && dd.active >= 0 && dd.active < filtered.length) return optVal(filtered[dd.active])
  return normalizeFieldValue(props.fields[dd.c], dd.query == null ? '' : dd.query)
}
function commitDropdown(val) {
  if (dd.r >= 0 && dd.c >= 0) props.stations[dd.r][props.fields[dd.c].key] = val
  endEdit()   // 归一化（合法存值原样）+清编辑态+关弹层+回焦捕获框
}
function scrollActive() {
  nextTick(() => { const el = ddEl.value; if (!el) return; const a = el.querySelector('.sg-opt.active'); if (a && a.scrollIntoView) a.scrollIntoView({ block: 'nearest', inline: 'nearest' }) })
}
// 列表键盘模型（自持，跨浏览器/Electron 一致）：上下移高亮；Enter/Tab 提交并按网格约定移动焦点；Esc 取消还原；
// 可打印字符/Backspace/左右键不拦截 → 落进 .sg-cap 输入框驱动过滤（@input→onCapInput 更新 dd.query）；空输入时 Home/End 跳首末项。
function onDropdownKey(e) {
  const opts = ddFiltered.value, n = opts.length
  const first = ddCanAdd.value ? -1 : 0
  if (ddCanAdd.value && dd.active === -1 && e.key === 'Enter') { e.preventDefault(); addDropdownConfig(); return }
  if (e.key === 'ArrowDown') { if (n) dd.active = Math.min(n - 1, dd.active + 1); scrollActive(); e.preventDefault(); return }
  if (e.key === 'ArrowUp') { dd.active = Math.max(first, dd.active - 1); scrollActive(); e.preventDefault(); return }
  if (e.key === 'Home' && !dd.query) { dd.active = first; scrollActive(); e.preventDefault(); return }
  if (e.key === 'End' && !dd.query) { if (n) dd.active = n - 1; scrollActive(); e.preventDefault(); return }
  if (e.key === 'Enter') { props.stations[dd.r][props.fields[dd.c].key] = ddCommitValue(); const fr = range.fr, fc = range.fc; endEdit(); setFocus(fr + (e.shiftKey ? -1 : 1), fc); e.preventDefault(); return }
  if (e.key === 'Tab') { props.stations[dd.r][props.fields[dd.c].key] = ddCommitValue(); endEdit(); tabMove(e.shiftKey); e.preventDefault(); return }
  if (e.key === 'Escape') { cancelEdit(); e.preventDefault(); return }
}

function clearSel() {
  pushUndo()
  for (let r = r0.value; r <= r1.value; r++) {
    const row = props.stations[r]
    const changed = new Set()
    for (const c of selCols.value) {
      if (isRO(c) || isReadonlyCol(c)) continue
      const f = props.fields[c]
      if (f.auto) manualGeoValue(row, f.key)
      if (isLatLonKey(f.key)) changed.add(geoOfKey(f.key).kind)
      row[f.key] = ''
      editPattern(row, f.key)
    }
    for (const kind of changed) props.autoGeo?.(row, undefined, kind)
  }
}
// 列头文本（带表头复制用）：与界面表头同款「标签 (单位)」，同名列带侧别（「收信站·经度 (°E)」），
// 与导出 Excel 的首行同一写法，导回来 gridXlsx.findHeader 认得
const colHead = (c) => (isRO(c)
  ? props.roLabel + (props.roUnit ? ' (' + props.roUnit + ')' : '')
  : colLabel({ key: props.fields[c].key, label: props.fields[c].label, unit: props.fields[c].unit, groupLabel: sideOf(props.fields[c]) }))
// withHeader（Ctrl+Shift+C / 右键「复制（含表头）」）：首行连列头一起复制，与 ExcelGrid 同口径
function copyRange(withHeader) {
  const lines = []
  if (withHeader) lines.push(selCols.value.map(colHead).join('\t'))
  for (let r = r0.value; r <= r1.value; r++) {
    const row = []
    for (const c of selCols.value) row.push(cellText(props.stations[r], c) ?? '')   // 按显示序，含只读列（取其计算值）
    lines.push(row.join('\t'))
  }
  try { navigator.clipboard.writeText(lines.join('\n')) } catch (e) { /* ignore */ }
}
// 制表符分列、换行分行的文本块 → 二维数组（末尾空行去掉）
function parseTsv(text) {
  if (!text) return []
  const rows = String(text).replace(/\r/g, '').split('\n'); if (rows.length && rows[rows.length - 1] === '') rows.pop()
  return stationPasteRows(rows.map(r => r.split('\t')))
}
// 把一组 [原始列下标, 原始串] 写进一行（粘贴 / 导入 Excel 共用口径）：只读列跳过；经纬度归一化、select 按显示名归一；
// 写了「地球站位置」就按城市库带出经纬度（不覆盖本轮显式给的经纬度）；经纬度变了按站址组联动 autoGeo（跳过本轮显式给的降雨 / 海拔）。
function writeCells(row, pairs) {
  const coordKinds = new Set()       // 该行哪些站址组的经纬度被改动 → 按组联动 autoGeo 重算降雨/海拔
  const givenAuto = new Set()        // 本轮已显式带入的降雨/海拔列（如整行复制）：重算时跳过，不覆盖带入值
  const nameKinds = new Set()        // 本轮写了哪些站址组的「地球站位置」→ 按名字反查城市库带出经纬度
  const keepCoord = new Set()        // 本轮显式写入的经/纬度键：名字反查不得覆盖（整行复制时带入值优先）
  for (const [c, src] of pairs) {
    if (src === undefined || c === undefined || c < 0 || isRO(c) || isReadonlyCol(c)) continue
    const f = props.fields[c]
    if (!f) continue
    const v = isLatLonKey(f.key) ? clampLatLon(src) : normalizeFieldValue(f, src)
    const g = geoOfKey(f.key)
    const nonEmpty = String(v == null ? '' : v).trim() !== ''
    if (g && f.key === g.name) { if (nonEmpty) nameKinds.add(g.kind) }
    else if (g) { if (row[f.key] !== v) coordKinds.add(g.kind); if (nonEmpty) keepCoord.add(f.key) }
    if (f.auto && nonEmpty) { givenAuto.add(f.key); manualGeoValue(row, f.key) }
    row[f.key] = v
    editPattern(row, f.key)
  }
  applyCityForNames(row, nameKinds, keepCoord, coordKinds)
  if (props.autoGeo) for (const kind of coordKinds) props.autoGeo(row, givenAuto, kind)
}
// 从第 sr 行、第 sd 个显示位起，把 grid 铺成 outR × outC（源块 gR 行 × gC 列循环；某行短了缺的格不写）；
// 超出表尾加行。整块一步撤销。
function pasteGrid(grid, sr, sd, outR, outC, gC) {
  const gR = grid.length
  if (!gR || !outR || !outC) return 0
  sr = Math.max(0, Math.min(sr, props.stations.length))   // 空表 / 选区越界：从表尾接着写
  pushUndo()
  for (let i = 0; i < outR; i++) {
    const r = sr + i
    if (r >= props.stations.length) props.stations.push(makeRow())
    const row = props.stations[r]
    const src = grid[i % gR]
    const pairs = []
    for (let j = 0; j < outC; j++) pairs.push([visSelCols.value[sd + j], src[j % gC]])   // 按显示序往右铺，与屏幕上看到的一致
    writeCells(row, pairs)
  }
  range.ar = sr; range.ac = visSelCols.value[sd]
  range.fr = Math.min(props.stations.length - 1, sr + outR - 1)
  range.fc = visSelCols.value[Math.min(visSelCols.value.length - 1, sd + outC - 1)]
  return outR
}
async function pasteRange() {
  let text = ''
  try { text = await navigator.clipboard.readText() } catch (e) { return }
  const grid = parseTsv(text)
  if (!grid.length) return
  const gR = grid.length, gC = grid[0].length
  const empty = !props.stations.length
  const sr = empty ? 0 : r0.value, sd = empty ? 0 : dp0.value            // 起点：行下标 + 列的**显示位**
  // Excel 平铺：目标选区比剪贴板大、且行列都是整数倍时，把源块循环铺满整个选区（如复制 1 格铺满一片）
  const selR = r1.value - r0.value + 1, selC = dp1.value - dp0.value + 1
  const tile = !empty && (selR > gR || selC > gC) && selR % gR === 0 && selC % gC === 0
  pasteGrid(grid, sr, sd, tile ? selR : gR, tile ? selC : gC, gC)
}
// 文本块（制表符分列、换行分行）从第 atRow 行、第 atDisp 个显示位起写入（缺省：选区左上角）；超出表尾加行，
// 整块一步撤销。返回写入的行数。导入 Excel 认不出表头时走这条（按列位置，与「从 Excel 复制粘贴」逐字一致）。
function pasteText(text, atRow, atDisp) {
  const grid = parseTsv(text)
  if (!grid.length) return 0
  const w = Math.max(...grid.map((r) => r.length))
  return pasteGrid(grid, atRow == null ? r0.value : atRow, atDisp == null ? dp0.value : atDisp, grid.length, w, w)
}

// —— Excel 文件进出（主进程 grid:importXlsx / grid:exportXlsx，模型与表头匹配见 shared/gridXlsx.js）——
// 导出：当前可见列（显示序，含只读末列）+ 表头「标签 (单位)」，同名列带侧别「收信站·经度 (°E)」；select 列写显示名，
// 数值列合法的写成真数字（Excel 里可算），不合法的原样写成文本（不替用户「修」成别的数）；计算列未算出（—）留空。
async function exportXlsx() {
  if (editing.value) endEdit()
  if (!props.stations.length) return
  const cols = visSelCols.value.map((c) => (isRO(c)
    ? { key: '\u0000ro', label: props.roLabel, unit: props.roUnit, num: false, align: 'right', c }
    : { key: props.fields[c].key, label: props.fields[c].label, unit: props.fields[c].unit, groupLabel: sideOf(props.fields[c]), num: false, align: (props.fields[c].type === 'num' || props.fields[c].ro) ? 'right' : undefined, c }))
  const value = (s, col) => {
    let v = cellText(s, col.c)
    if (v === '—' && (isRO(col.c) || props.fields[col.c].ro)) return null
    if (v == null || String(v).trim() === '') return null
    if (col.align === 'right') { const n = numStrict(v); if (typeof n === 'number' && Number.isFinite(n)) return n }
    return String(v)
  }
  const sheet = sheetModel({ name: props.label || 'Sheet1', cols, rows: props.stations, value })
  const name = safeFileName(props.label || '表格', '表格') + '.xlsx'
  let r = null
  try { r = await exportSheets({ defaultName: name, title: '导出 Excel', sheets: [sheet] }) } catch (e) { reportError('导出 Excel', e); return }
  if (!r || r.canceled) return
  if (!r.ok) { reportError('导出 Excel', r.error); return }
  emit('xlsxDone', { kind: 'export', path: r.filePath || r.path || '', rows: props.stations.length })
}
// 导入：按表头名对列（列序随便、未知列忽略、缺的列不动）；认不出表头就按列位置从首个显示列起铺（同粘贴）。
// 同名列：带侧别的表头（「收信站·经度」）按侧别对；不带侧别的老文件按出现次序依次对到发、收两侧（见 findHeader）。
// 侧别写法对每一列都登记（groupLabel 给全）——导出时只有同名列带前缀，多认几个名字不会错认。
// 从当前行起逐行覆盖，超出表尾加行；整批一步撤销；写完选中导入的那几行。
async function importXlsx() {
  if (editing.value) endEdit()
  let res = null
  try { res = await importWorkbook({ title: '导入 Excel' }) } catch (e) { reportError('导入 Excel', e); return }
  if (!res || res.canceled) return
  if (!res.ok) { reportError('导入 Excel', res.error); return }
  const idx = new Map()
  const cols = []
  props.fields.forEach((f, c) => { if (!f.ro && !isReadonlyCol(c)) { idx.set(f.key, c); cols.push({ key: f.key, label: f.label, unit: f.unit, alias: tableAlias(f), groupLabel: groupLabelOf(f) }) } })
  const sheet = pickSheet(res.sheets, cols)
  if (!sheet) { reportError('导入 Excel', '该工作簿中没有数据', { level: 'warn' }); return }
  const at = props.stations.length ? r0.value : 0
  const { records } = sheetToRecords(sheet, cols)
  let n = 0
  if (records) {
    if (records.length) {
      pushUndo()
      records.forEach((rec, i) => {
        const r = at + i
        if (r >= props.stations.length) props.stations.push(makeRow())
        writeCells(props.stations[r], Object.keys(rec).map((k) => [idx.get(k), rec[k]]))
      })
      n = records.length
    }
  } else n = pasteText(sheetToTsv(sheet), at, 0)
  if (!n) { reportError('导入 Excel', '该工作簿中没有数据', { level: 'warn' }); return }
  sel.value = {}
  range.ar = at; range.ac = firstVisSelCol(); range.fr = Math.min(props.stations.length - 1, at + n - 1); range.fc = lastVisSelCol()
  focusGrid()
  emit('xlsxDone', { kind: 'import', path: res.filePath || '', rows: n })
}

// Ctrl+D（Excel）：选区多行 → 用选区首行填满其下各行；只选一行 → 用上一行填这一行。只读列跳过，选区不变，一步撤销。
function fillDownKey() {
  const cols = selCols.value
  if (!cols.length || !props.stations.length) return
  const a = r0.value, b = r1.value
  const keep = { ar: range.ar, ac: range.ac, fr: range.fr, fc: range.fc }
  if (b > a) fillDownTo(a, a, cols, b)
  else if (a > 0) fillDownTo(a - 1, a - 1, cols, a)
  else return
  Object.assign(range, keep)
}
// Ctrl+Shift++（Excel）：在选区上方插入同样多的行；空表插一行
function insertRowsKey() { if (props.stations.length) insertAbove(); else insertRowsAt(0, 1) }

// —— 整行复制/剪切：当「序号列选中了整行」时，Ctrl+C/X 跨全部列作用于这些整行 ——
function fullRowTSV(i) { return visSelCols.value.map((c) => cellText(props.stations[i], c) ?? '').join('\t') }   // 按显示序，与整行粘贴同一次序
function copyRows(idx, withHeader) {
  const lines = idx.map(fullRowTSV)
  if (withHeader) lines.unshift(visSelCols.value.map(colHead).join('\t'))
  try { navigator.clipboard.writeText(lines.join('\n')) } catch (e) { /* ignore */ }
}
function cutRows(idx) {
  copyRows(idx)                                   // 整行剪切＝移动语义：复制后删除这些行（可 Ctrl+V 到别处；可撤销）
  const set = new Set(idx.map((i) => props.stations[i]._id))
  pushUndo()
  for (let i = props.stations.length - 1; i >= 0; i--) if (set.has(props.stations[i]._id)) props.stations.splice(i, 1)
  sel.value = {}
  if (props.stations.length) setFocus(Math.min(idx[0], props.stations.length - 1), firstVisSelCol(), false)
}
// 复制/剪切统一入口：序号列选中整行时按整行、否则按单元格选区——键盘 Ctrl+C/X 与右键菜单共用，口径一致
function smartCopy(withHeader) { const ri = selectedRowIdx(); ri.length ? copyRows(ri, withHeader === true) : copyRange(withHeader === true) }
function smartCut() { const ri = selectedRowIdx(); ri.length ? cutRows(ri) : cutRange() }
// 单元格导航（方向键/Enter/Tab/Home/End/翻页）收起整行勾选，回到单选，与 Excel 一致
function collapseRowSel() { if (selectedRows.value.length) sel.value = {} }

function onKey(e) {
  if (editing.value) return
  if (e.isComposing || e.keyCode === 229) return   // 输入法（中文）组字中：交给 IME，勿吞首字/误触发覆盖编辑
  const mod = e.ctrlKey || e.metaKey
  // 撤销 / 重做 / 粘贴 / 插删行在空表上也要能用（「清空」之后 Ctrl+Z 撤回来、Ctrl+V 贴进来），故在空表守卫之前
  if (mod && (e.key === 'z' || e.key === 'Z')) { if (e.shiftKey) redo(); else undo(); e.preventDefault(); return }
  if (mod && (e.key === 'y' || e.key === 'Y')) { redo(); e.preventDefault(); return }
  if (mod && (e.key === 'v' || e.key === 'V')) { pasteRange(); e.preventDefault(); return }
  // Excel：Ctrl+Shift++（主键盘上是 Shift+=）/ 小键盘 Ctrl++ 插入行，Ctrl+- 删除行（键位同 ExcelGrid）。
  // 一律 preventDefault——放过去会落到窗口缺省菜单，变成整页缩放。
  if (mod && (e.key === '+' || (e.shiftKey && e.key === '='))) { insertRowsKey(); e.preventDefault(); return }
  if (mod && e.key === '-') { if (props.stations.length) deleteCtxRows(); e.preventDefault(); return }
  if (!props.stations.length) return
  if (mod && (e.key === 'c' || e.key === 'C')) { smartCopy(e.shiftKey); e.preventDefault(); return }   // Ctrl+Shift+C 连表头
  if (mod && (e.key === 'x' || e.key === 'X')) { smartCut(); e.preventDefault(); return }
  if (mod && (e.key === 'd' || e.key === 'D')) { fillDownKey(); e.preventDefault(); return }           // Excel Ctrl+D 向下填充
  if (mod && (e.key === 'a' || e.key === 'A')) { rangeActive.value = true; sel.value = {}; range.ar = 0; range.ac = firstVisSelCol(); range.fr = props.stations.length - 1; range.fc = lastVisSelCol(); e.preventDefault(); return }
  if (mod && e.key === 'Home') { collapseRowSel(); setFocus(0, firstVisSelCol(), e.shiftKey); e.preventDefault(); return }
  if (mod && e.key === 'End') { collapseRowSel(); setFocus(props.stations.length - 1, lastVisSelCol(), e.shiftKey); e.preventDefault(); return }
  if (mod && e.key === ' ') { selectCols(c0.value, c1.value); e.preventDefault(); return }   // Ctrl+Space：选中当前选区跨过的整列
  if (mod) {   // Ctrl+方向：跳到数据区边缘（链路表数据连续，等价于首/末行、首/末列），加 Shift 为扩选——与 Excel 一致
    const a = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key]
    if (a) {
      collapseRowSel()
      const r = a[0] ? (a[0] < 0 ? 0 : props.stations.length - 1) : range.fr
      const c = a[1] ? (a[1] < 0 ? firstVisSelCol() : lastVisSelCol()) : range.fc
      setFocus(r, c, e.shiftKey); e.preventDefault()
    }
    return
  }
  if (e.key === 'F2') { startEdit(range.fr, range.fc); e.preventDefault(); return }
  if (e.key === 'Enter') { collapseRowSel(); setFocus(range.fr + (e.shiftKey ? -1 : 1), range.fc); e.preventDefault(); return }   // Excel：Enter 下移、Shift+Enter 上移（编辑用 F2/双击/直接键入）
  if (e.key === 'Tab') { collapseRowSel(); tabMove(e.shiftKey); e.preventDefault(); return }
  if (e.key === 'Delete') { clearSel(); e.preventDefault(); return }
  // Backspace（Excel）：单格＝清空并进入编辑；多格 / 整行选区＝清空选区（同 Delete）
  if (e.key === 'Backspace') {
    if (r0.value === r1.value && selCols.value.length === 1 && !selectedRows.value.length) clearAndEdit(range.fr, range.fc)
    else clearSel()
    e.preventDefault(); return
  }
  if (e.key === 'Home') { collapseRowSel(); setFocus(range.fr, firstVisSelCol(), e.shiftKey); e.preventDefault(); return }
  if (e.key === 'End') { collapseRowSel(); setFocus(range.fr, lastVisSelCol(), e.shiftKey); e.preventDefault(); return }
  if (e.key === 'PageUp' || e.key === 'PageDown') { collapseRowSel(); const PAGE = 12; setFocus(range.fr + (e.key === 'PageUp' ? -PAGE : PAGE), range.fc, e.shiftKey); e.preventDefault(); return }
  if (e.shiftKey && e.key === ' ') {   // Shift+Space：把当前选区所在行选为整行
    selectFullRows(r0.value, r1.value); const m = {}; for (let r = r0.value; r <= r1.value; r++) m[props.stations[r]._id] = true; sel.value = m; e.preventDefault(); return
  }
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { moveRows(e.key === 'ArrowUp' ? -1 : 1); e.preventDefault(); return }
  const arrow = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key]
  if (arrow) { collapseRowSel(); setFocus(range.fr + arrow[0], arrow[1] ? visColAfter(range.fc, arrow[1]) : range.fc, e.shiftKey); e.preventDefault(); return }
  // 可见字符 / 输入法：不在此合成编辑，也不 preventDefault——放行让按键自然落进聚焦格里那个已获焦的常驻捕获框 .sg-cap，
  // 由其 @input/@compositionstart 就地进入编辑。这样中文输入法组字从第一个字母起就有真实目标，不再吞首字母。
}

// 聚焦格变化（键盘导航 / 鼠标框选 / 增行 / 粘贴 / 填充 / 移动行等任意来源）后，把键盘焦点移到新聚焦格的常驻捕获框，
// 让输入法始终有真实编辑目标；编辑中不抢焦点。RO 列等无捕获框的格退回容器本身，保证导航链不断。
watch(() => [range.fr, range.fc], () => {
  if (editing.value || externalFocus) return
  nextTick(() => {
    const el = capEl()
    if (el) el.focus({ preventScroll: true })
    else if (root.value) root.value.focus({ preventScroll: true })
    ensureVisible()
  })
})

onMounted(() => { window.addEventListener('mouseup', onUp); window.addEventListener('mousemove', onDragMove) })
onBeforeUnmount(() => { window.removeEventListener('mouseup', onUp); window.removeEventListener('mousemove', onDragMove); stopAutoScroll(); closeDropdown() })

// 链路预算按发 / 收端预览后统一提交，雨衰和日凌从当前行批量选址。
const budgetSites = computed(() => geoGroups.value.some(g => g.kind === 'tx' || g.kind === 'rx'))
const imp = reactive({ open: false, targetSide: null, side: '', at: null, lastId: null, addedN: 0, filledN: 0 })
const impExtra = ref([])
const focusGeo = computed(() => {
  const field = props.fields[range.fc]
  return props.stations.length && field && (budgetSites.value || field.city) ? geoOfKey(field.key) : null
})
const sideLabel = kind => kind === 'rx' ? '收信站' : kind === 'tx' ? '发信站' : '地球站'
const importLabel = computed(() => props.singleSite ? byLang('选址', 'Site') : geoGroups.value.length > 1 ? '导入收发站址' : '导入站址')
const importIcon = computed(() => props.singleSite ? 'map-pin' : 'plus')
const importTitle = kind => props.singleSite ? byLang('选择站址', 'Select site') : kind ? '导入站址到' + sideLabel(kind) : importLabel.value
const impNote = computed(() => [imp.filledN && `本次已填 ${imp.filledN} 行`, imp.addedN && `已添加 ${imp.addedN} 行`].filter(Boolean).join(' · '))
function readMarkers() { try { return JSON.parse(localStorage.getItem('globe3d/markers') || 'null') || {} } catch (e) { return {} } }
// 标记分区：点标记 / 地球站各一组，航迹按整条各成一组（每个航点一项，名取「航迹名#序号」）；空组不列
function markerSections() {
  const mk = readMarkers()
  const groups = []
  const pts = (mk.points || []).map((p, i) => ({ id: 'pt:' + (p.id || i), name: String(p.name || '').trim() || pointFallbackName(i), lon: p.lon, lat: p.lat }))
  const sts = (mk.stations || []).map((s, i) => ({ id: 'st:' + (s.id || i), name: String(s.name || '').trim() || stationFallbackName(i), lon: s.lon, lat: s.lat, diaM: s.diaM, radome: s.radome === true, pwrW: s.pwrW }))
  if (pts.length) groups.push({ id: 'points', name: '点标记', nameEn: 'Points', items: pts })
  if (sts.length) groups.push({ id: 'stations', name: '地球站', nameEn: 'Earth Stations', items: sts })
  ;(mk.trajectories || []).forEach((t, k) => {
    const items = (t.pts || []).map((p, j) => ({ id: 'tr:' + (t.id || k) + ':' + j, name: (t.name || '航迹') + '#' + (j + 1), lon: p.lon, lat: p.lat }))
    if (items.length) groups.push({ id: 'traj:' + (t.id || k), name: t.name || '航迹', nameEn: t.name || 'Track', items })
  })
  return groups.length ? [{ label: '标记', labelEn: 'Markers', groups }] : []
}
const nearLL = (a, b) => { const x = parseFloat(halfStr(a)); return Number.isFinite(x) && Math.abs(x - b) < 1e-4 }
function impHas(lon, lat) {
  const g = geoGroups.value.find((x) => x.kind === imp.side) || geoGroups.value[0] || null
  if (!g || !g.lon || !g.lat) return false
  return props.stations.some((s) => nearLL(s[g.lon], lon) && nearLL(s[g.lat], lat))
}
function sitePlaceholder(row, key) {
  const field = props.fields.find(f => f.key === key)
  return field ? String(ghost(row, field) ?? '') : ''
}
function openImport(kind, at = null, targetSide = kind) {
  if (props.singleSite) {
    // 右栏下拉也能切换当前算例，两个选址入口都跟随它。
    const current = props.stations.findIndex(row => row._id === props.focusId)
    at = current >= 0 ? current : range.fr
  }
  imp.targetSide = targetSide
  imp.side = kind || geoGroups.value[0]?.kind
  imp.at = at == null || !props.stations.length ? null : Math.min(Math.max(0, at), props.stations.length - 1)
  imp.lastId = null
  imp.addedN = 0
  imp.filledN = 0
  if (!budgetSites.value && !props.singleSite) impExtra.value = markerSections()
  imp.open = true
}
function openImportAt() {
  openImport(focusGeo.value?.kind, props.stations.length ? range.fr : null, null)
}
function closeImport() {
  imp.open = false
  if (imp.lastId == null) return
  const g = geoGroups.value.find(g => g.kind === imp.side)
  const index = props.stations.findIndex(row => row._id === imp.lastId)
  if (index >= 0 && g) {
    if (props.singleSite) sel.value = {}
    setFocus(index, props.fields.findIndex(f => f.key === g.name), false)
  }
}
function writeSite(row, g, item) {
  if ('name' in item) row[g.name] = cityName(item)
  if (g.lon && 'lon' in item) row[g.lon] = clampLatLon(item.lon)
  if (g.lat && 'lat' in item) row[g.lat] = clampLatLon(item.lat)
  const altKey = g.kind === 'rx' ? 'rxAltitude' : 'altitude'
  const hasHeight = Number.isFinite(item.altM) && props.fields.some(f => f.key === altKey)
  if (hasHeight) importSiteHeight(row, altKey, item.altM)
  if ('lon' in item || 'lat' in item) props.autoGeo?.(row, hasHeight ? new Set([altKey]) : undefined, g.kind)
  if (item.diaM != null || item.radome === true || item.pwrW != null) props.siteType?.(row, g.kind, item)
}
function newImportRow() {
  return geoGroups.value.length > 1 ? makeRow() : { ...defaultsFor(props.fields), _id: 'r' + (_rowSeq++) }
}
function writeImportRows(entries) {
  if (!entries.length) return
  pushUndo()
  // 单站址表一次性插入新行，只复用当前行，避免覆盖下方已有算例。
  if (props.singleSite) {
    const first = entries[0].index
    const keep = first < props.stations.length ? 1 : 0
    if (entries.length > keep) props.stations.splice(first + keep, 0, ...entries.slice(keep).map(newImportRow))
    imp.addedN += entries.length - keep
    imp.filledN += keep
  }
  for (const entry of entries) {
    const { sites } = entry
    const index = Math.min(entry.index, props.stations.length)
    if (index === props.stations.length) {
      props.stations.push(newImportRow())
      imp.addedN++
    } else if (!props.singleSite) imp.filledN++
    const row = props.stations[index]
    for (const g of geoGroups.value) if (sites[g.kind]) writeSite(row, g, sites[g.kind])
    imp.lastId = row._id
  }
}
function applyBudgetSites(entries, side) {
  imp.side = side
  writeImportRows(entries)
  closeImport()
}
function importItems(items) {
  const start = imp.at ?? props.stations.length
  writeImportRows(items.map((item, i) => ({ index: start + i, sites: { [imp.side]: item } })))
  if (imp.at != null) imp.at += items.length
}

// —— 批量设值（选中行）——
const batch = reactive({ open: false, key: '', value: '' })
const batchFields = computed(() => props.fields.filter(f => !f.ro && !f.gridHidden))
function openBatch() {
  if (!selectedRows.value.length || !batchFields.value.length) return
  batch.key = batchFields.value[0].key; batch.value = ''; batch.open = true
}
function addBatchConfig() {
  batch.value = props.addLibConfig(libOf(batchField.value))
  doBatch()
}
function doBatch() {
  if (props.readonlyKeys.includes(batch.key) || !batchFields.value.some(f => f.key === batch.key)) { batch.open = false; return }
  pushUndo()
  const v = isLatLonKey(batch.key) ? clampLatLon(batch.value) : normalizeFieldValue(batchField.value, batch.value)
  const bg = geoOfKey(batch.key)
  const isNameKey = !!bg && batch.key === bg.name   // 批量设的是「地球站位置」→ 按名字反查城市库带出经纬度
  for (const s of selectedRows.value) {
    const coordChanged = isLatLonKey(batch.key) && s[batch.key] !== v
    if (batchField.value?.auto) manualGeoValue(s, batch.key)
    s[batch.key] = v
    editPattern(s, batch.key)
    const cityHit = isNameKey && applyCityByName(s, bg)
    if ((coordChanged || cityHit) && props.autoGeo && bg) props.autoGeo(s, undefined, bg.kind)   // 批量设经纬度/站名同样联动重算降雨/海拔
  }
  batch.open = false
}
const batchField = computed(() => props.fields.find((f) => f.key === batch.key) || props.fields[0])

// ============ 右键菜单（Excel 式）：复制/剪切/粘贴/清除内容 · 插入/删除行 · 隐藏列/清除整列 ============
// mode: cell | row | col（列头右键不出行操作）；c＝右键落在哪一列（列宽菜单项用）；r＝右键落在哪一行（rowMenuExtra 用，列头为 -1）
const menu = reactive({ open: false, x: 0, y: 0, mode: 'cell', c: -1, r: -1 })
function openMenu(e, mode) {
  const extra = mode === 'col' ? 0 : props.rowMenuExtra.length
  menu.x = Math.min(e.clientX, window.innerWidth - 200)     // 防贴右/下边溢出
  menu.y = Math.max(4, Math.min(e.clientY, window.innerHeight - (mode === 'col' ? 240 : 470 + (extra ? 10 + 30 * extra : 0))))
  menu.mode = mode || 'cell'
  menu.open = true
}
// 扩展菜单项的可用态：disabled 可为布尔或 (rowIndex) => 布尔
const extraOff = (it) => (typeof it.disabled === 'function' ? !!it.disabled(menu.r) : !!it.disabled)
function runExtra(it) { const r = menu.r; menu.open = false; if (it && typeof it.run === 'function' && r >= 0) it.run(r) }
function menuDo(fn) { menu.open = false; fn() }
function selectedRowIdx() { const out = []; props.stations.forEach((s, i) => { if (sel.value[s._id]) out.push(i) }); return out }
function selectFullRows(lo, hi) { range.ar = lo; range.fr = hi; range.ac = firstVisSelCol(); range.fc = lastVisSelCol() }
// 单元格右键：进入「单元格模式」——清行勾选；右键落在选区外则选区跳到该格（与 Excel 一致）
function onCellContext(r, c, e) {
  e.preventDefault(); if (editing.value) endEdit(); sel.value = {}; menu.c = c; menu.r = r   // 右键＝先提交在编的格（同点别的格），撤销步不丢
  if (!inSel(r, c)) setFocus(r, c, false)
  focusGrid(); openMenu(e, 'cell')
}
// 序号列右键：进入「整行模式」——右键行在已选外则只选该行；并让单元格选区覆盖选中行整行
function onIdxContext(i, e) {
  e.preventDefault(); if (editing.value) endEdit(); menu.c = -1; menu.r = i
  if (!sel.value[props.stations[i]._id]) sel.value = { [props.stations[i]._id]: true }
  const idx = selectedRowIdx()
  if (idx.length) selectFullRows(Math.min(...idx), Math.max(...idx))
  emitRowFocus(i)
  focusGrid(); openMenu(e, 'row')
}

// 复制/剪切/粘贴/清除内容复用电子表格选区逻辑（copyRange/pasteRange/clearSel 已有）
function cutRange() { copyRange(); clearSel() }

// —— 插入/删除行：行集 = 已勾选行（整行模式）否则单元格选区所在行（单元格模式）——
function targetRowIdx() {
  const s = selectedRowIdx()
  if (s.length) return s
  const out = []; for (let r = r0.value; r <= r1.value; r++) out.push(r); return out
}
function insertRowsAt(at, count) {
  pushUndo()
  const rows = []; for (let k = 0; k < count; k++) rows.push(makeRow())   // 纯空行（与「＋ 增加」一致）
  props.stations.splice(at, 0, ...rows)
  sel.value = {}; selectFullRows(at, at + count - 1)
}
function insertAbove() { const idx = targetRowIdx(); if (idx.length) insertRowsAt(Math.min(...idx), idx.length) }
function insertBelow() { const idx = targetRowIdx(); if (idx.length) insertRowsAt(Math.max(...idx) + 1, idx.length) }
function deleteCtxRows() {
  if (!props.stations.length) return
  const idx = targetRowIdx().slice().sort((a, b) => b - a)   // 从后往前删，下标不串位
  pushUndo()
  for (const i of idx) { const s = props.stations[i]; if (s) { delete sel.value[s._id]; props.stations.splice(i, 1) } }
  sel.value = {}
  if (props.stations.length) {   // 删完让选区落在下方接替的整行上（保持整行语义，连续删除体验连贯）
    const at = Math.min(idx[idx.length - 1], props.stations.length - 1)
    selectFullRows(at, at); sel.value = { [props.stations[at]._id]: true }
  }
}

// —— 行上移/下移（整行顺序交换）：行集 = 已勾选行，否则单元格选区所在行；须连续 ——
function targetRowIdxSorted() { return targetRowIdx().slice().sort((a, b) => a - b) }
function isContiguousIdx(idx) { for (let i = 1; i < idx.length; i++) if (idx[i] !== idx[i - 1] + 1) return false; return true }
const canMoveUp = computed(() => { const idx = targetRowIdxSorted(); return idx.length > 0 && isContiguousIdx(idx) && idx[0] > 0 })
const canMoveDown = computed(() => { const idx = targetRowIdxSorted(); return idx.length > 0 && isContiguousIdx(idx) && idx[idx.length - 1] < props.stations.length - 1 })
function moveRows(dir) {
  const idx = targetRowIdxSorted()
  if (!idx.length || !isContiguousIdx(idx)) return
  const lo = idx[0], hi = idx[idx.length - 1]
  if (dir < 0 && lo <= 0) return
  if (dir > 0 && hi >= props.stations.length - 1) return
  pushUndo()
  if (dir < 0) { const row = props.stations.splice(lo - 1, 1)[0]; props.stations.splice(hi, 0, row) }
  else { const row = props.stations.splice(hi + 1, 1)[0]; props.stations.splice(lo, 0, row) }
  // 行勾选选区(sel)按 _id 跟随，移动后自动仍指向同一批行，无需重设；这里只需把单元格选区同步到新位置
  selectFullRows(lo + dir, hi + dir)
  focusGrid()
}
function moveUp() { moveRows(-1) }
function moveDown() { moveRows(1) }

// —— 列：隐藏/显示、清除整列内容。列集 = 单元格选区跨过的列 ——
function targetColIdx() { return selCols.value.slice() }   // 选区跨过的列，按显示序
const canHideSel = computed(() => targetColIdx().some((c) => c < props.fields.length && !isNarrowKey(c) && !isHidden(c)))
function hideCols() {
  const add = targetColIdx().filter((c) => c < props.fields.length && !isNarrowKey(c) && !isHidden(c))   // 序号列、出厂关键列、只读列不可隐藏
  if (!add.length) return
  const prev = visSelCols.value
  hiddenCols.value = [...hiddenCols.value, ...add.map(c => props.fields[c].key)]
  snapHiddenSelection(prev)
}
// 焦点/锚点被隐藏时，贴到原显示位（含冻结列的显示顺序）。
function snapHiddenSelection(prev = []) {
  const vis = visSelCols.value
  if (!vis.length) return
  const snap = c => dp(c) >= 0 ? c : vis[Math.max(0, Math.min(prev.indexOf(c), vis.length - 1))]
  range.ac = snap(range.ac); range.fc = snap(range.fc)
}
function showColumns(keys) {
  hiddenCols.value = hiddenCols.value.filter(key => !keys.includes(key))
}
watch(visSelCols, (vis, prev) => {
  if (!props.fields.some(f => f.gridHidden || f.result)) return
  // 若用户之前隐藏了全部基础列，收起时至少恢复一列。
  if (!vis.length) {
    const first = props.fields.find(f => !f.gridHidden)
    if (first) showColumns([first.key])
  }
  if (editing.value && dp(editing.value.c) < 0) endEdit()
  snapHiddenSelection(prev)
}, { immediate: true })
function unhideAll() { hiddenCols.value = [] }
// 工具条「更多」命令下拉：选一项即执行，随即复位到「更多」
function runMore(e) {
  const v = e.target.value
  e.target.value = ''
  if (v === 'importXlsx') importXlsx()
  else if (v === 'exportXlsx') exportXlsx()
  else if (v === 'batch') openBatch()
  else if (v === 'removeSel') removeSelected()
  else if (v === 'clear') clearAll()
  else if (v === 'unhide') unhideAll()
}
function clearColContents() {
  const cols = targetColIdx().filter((c) => c < props.fields.length && !isRO(c))
  if (!cols.length || !props.stations.length) return
  pushUndo()
  for (const c of cols) { const key = props.fields[c].key; for (const s of props.stations) s[key] = '' }
}
</script>

<template>
  <div ref="host" class="sg">
    <!-- 工具条：常用动作直出（增加行 / 导入站址 / 撤销重做 / 上下移 / 冻结列），低频动作收进「更多」命令下拉，
         一行装得下、窄栏不再折行。给了 barTo 就挂到那里（defer：等目标节点上屏再挂） -->
    <Teleport :to="barTo || 'body'" :disabled="!barTo" defer>
    <div class="sg-bar" :class="{ inhd: !!barTo }">
      <span v-if="!barTo || selectedRows.length" class="sg-count"><template v-if="!barTo">{{ stations.length }} 个{{ label }}</template><template v-if="selectedRows.length"><template v-if="!barTo"> · </template>选中 {{ selectedRows.length }} 行</template></span>
      <span class="sg-sp"></span>
      <button class="sg-btn" title="在聚焦行下方插入一行（表为空则新建首行）" @click="addRow()"><Icon name="plus" :size="12" /> 增加行</button>
      <button v-if="showImport && (singleSite || budgetSites || focusGeo)" class="sg-btn" :title="importTitle()" aria-haspopup="dialog" @click="openImportAt"><Icon :name="importIcon" :size="12" /> {{ importLabel }}</button>
      <button class="sg-btn sg-ico" :disabled="!undoStack.length" title="撤销" @click="undo"><Icon name="undo-2" :size="12" /></button>
      <button class="sg-btn sg-ico" :disabled="!redoStack.length" title="重做" @click="redo"><Icon name="redo-2" :size="12" /></button>
      <button class="sg-btn sg-ico" :disabled="!canMoveUp" title="上移一行（Alt+↑）" @click="moveUp"><Icon name="arrow-up" :size="12" /></button>
      <button class="sg-btn sg-ico" :disabled="!canMoveDown" title="下移一行（Alt+↓）" @click="moveDown"><Icon name="arrow-down" :size="12" /></button>
      <button class="sg-btn sg-ico" :class="{ on: pinAllOn }" :aria-pressed="pinAllOn ? 'true' : 'false'" :disabled="!canPin"
              :title="(pinAllOn ? '取消冻结当前列' : '把当前列钉在左侧，横滚时不动') + (frozenVisCount ? '（当前冻结 ' + frozenVisCount + ' 列）' : '')"
              @click="togglePin"><Icon name="panel-left" :size="12" /></button>
      <select class="cmd-sel sg-more" value="" title="更多表格操作" @change="runMore">
        <option value="" hidden>更多</option>
        <option v-if="showXlsx" value="importXlsx">导入 Excel</option>
        <option v-if="showXlsx" value="exportXlsx" :disabled="!stations.length">导出 Excel</option>
        <option value="batch" :disabled="!selectedRows.length">批量设值</option>
        <option value="removeSel" :disabled="!selectedRows.length">删除选中</option>
        <option value="clear" :disabled="!stations.length">清空</option>
        <option v-if="hiddenCols.length" value="unhide">显示隐藏列（{{ hiddenCols.length }}）</option>
      </select>
    </div>
    </Teleport>

    <div ref="root" class="sg-scroll" :class="{ 'rz-hover': rz.hover >= 0 || rz.on }" tabindex="0" @keydown="onKey" @focus="onRootFocus" @wheel="onWheel" @scroll.passive="onScroll"
         @mousemove="onRzMove" @mouseleave="onRzLeave" @mousedown.capture="onRzDownCap" @dblclick.capture="onRzDblCap">
      <table class="sg-tbl" :class="{ 'has-g': headerGroups }" :style="tblVars">
        <thead>
          <!-- 列组行（两层表头首行）：字段按 f.group 相邻归并跨列。冻结段那半随冻结列一起粘住，其余仅顶部吸附（横滚时组名随普通列滚动属预期） -->
          <tr v-if="headerGroups" class="sg-ghd">
            <th class="sg-sel sg-gpad"></th>
            <th v-for="(g, gi) in headerGroups" :key="gi" :colspan="g.span" class="sg-gcol"
                :class="['g-' + g.g, { 'sg-gend': g.gend, 'sg-fz': g.fz }]" :style="g.fz ? fzStyle(g.vi) : null">
              <span v-if="!g.dup" class="sg-glbl"><LbResourceIcon v-if="g.kind" :kind="g.kind" />{{ g.label }}</span>
            </th>
            <th v-if="roLabel" class="sg-gcol"></th>
          </tr>
          <tr class="sg-hrow">
            <th class="sg-sel"><input type="checkbox" :checked="allSelected" @change="toggleAll" /></th>
            <th v-for="({ f, c, vi }) in visFields" :key="f.key" class="sg-hcol"
                :class="{ 'sg-fz': isKeyCol(c), 'sg-kw': isNarrowKey(c), 'sg-wset': hasW(c), colsel: colHeadSel(c), 'sg-gend': isGroupEnd(c), 'sg-num': f.type === 'num' }"
                :style="colStyle(c, vi)" :title="f.tip || f.label"
                @mousedown.left="onHeaderDown(c, $event)" @mouseenter="onHeaderEnter(c)" @contextmenu.prevent="onHeaderContext(c, $event)">
              <span class="sg-ht"><LbResourceIcon v-if="f.resourceKind || libFields[f.key]" :kind="f.resourceKind || libFields[f.key]" />{{ f.label }}<i v-if="f.unit"> ({{ f.unit }})</i>
              <!-- 站址组锚点列（地球站位置）：列头内联导入钮，点击按该侧（f.city='tx'/'rx'）打开导入 -->
              <button v-if="showImport && f.city" class="sg-himp" :title="importTitle(f.city)" :aria-label="importTitle(f.city)" aria-haspopup="dialog"
                      @mousedown.left.stop @click.stop="openImport(f.city, budgetSites && stations.length ? range.fr : null)"><Icon :name="importIcon" :size="12" /></button></span>
            </th>
            <th v-if="roLabel" class="sg-ro">{{ roLabel }}<i v-if="roUnit"> ({{ roUnit }})</i></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(s, i) in stations" :key="s._id || i" :class="{ on: sel[s._id], cur: resultRowIds.length ? resultRowSet.has(s._id) : !!focusId && s._id === focusId }">
            <td class="sg-sel" :title="'拖拽序号可框选行 · 右键插入/删除行'" @mousedown.left="onRowDown(i, $event)" @mouseenter="onRowEnter(i)" @contextmenu.prevent="onIdxContext(i, $event)"><span class="sg-idx">{{ i + 1 }}</span></td>
            <td v-for="({ f, c, vi }) in visFields" :key="f.key"
                class="sg-cell" :class="[{ 'sg-fz': isKeyCol(c), 'sg-kw': isNarrowKey(c), 'sg-wset': hasW(c), 'ro-field': isReadonlyCol(c), 'sg-num': f.type === 'num', sel: inSel(i, c), focus: isFocus(i, c), editing: isEditing(i, c), fillp: inFill(i, c), 'sg-gend': isGroupEnd(c), 'st-bad': !!badTitle(s, f), 'sg-inv': !!badTitle(s, f) }, cellClass ? cellClass(f, s) : null]"
                :style="colStyle(c, vi)" :title="badTitle(s, f) || null"
                @mousedown.left="onDown(i, c, $event)" @mouseenter="onEnter(i, c)" @dblclick="startEdit(i, c)" @contextmenu.prevent="onCellContext(i, c, $event)">
              <!-- 占比填充条（单色半透明，无格底衬色）：最先渲染画在格底（::after 按 --fill 比例铺色，档位类 lv1..lv4 定色），后继 .sg-v 抬为 relative 浮于其上（样式在 lbworkbench.css） -->
              <span v-if="fillFrac(f, s) != null" class="sg-fillbar" :class="fillLv(f, s)" :style="{ '--fill': (fillFrac(f, s) * 100).toFixed(2) + '%' }"></span>
              <!-- 聚焦格常驻捕获输入框：导航态透明覆盖在值上（pointer-events:none 让鼠标框选穿透 td），
                   键入/输入法组字即翻成可见编辑框——中文输入法从首字母起就落在真实 <input>，不吞首字母。
                   select 字段：编辑态不套 editing 皮肤（保持透明导航态），选择改由自建下拉列表(sg-dd)承接，
                   绕开原生 <select> 弹层在滚动/sticky/冻结列 + Windows 分数缩放下的「点谁选上一个」坐标错位。 -->
              <template v-if="isFocus(i, c)">
                <input class="sg-cap" :class="{ editing: isEditing(i, c), combo: f.type === 'select', mono: f.type === 'num' }" tabindex="-1" :readonly="isReadonlyCol(c)"
                       :placeholder="!isEditing(i, c) ? '' : (f.type === 'select' ? (displayValue(s, f) || ghost(s, f) || '输入或选择…') : ghost(s, f))"
                       @input="onCapInput($event, i, c)" @compositionstart="onCapCompStart(i, c)"
                       @keydown="onCapKey" @blur="onCapBlur"
                       @copy="onCapClip" @cut="onCapClip" @paste="onCapClip" />
                <span v-if="!(isEditing(i, c) && f.type === 'select')" class="sg-v" :class="{ mono: f.type === 'num', 'has-caret': f.type === 'select', ph: ghost(s, f) }">{{ gridDisplay(s, f) }}<i v-if="cellTag && cellTag(f, s)" class="sg-tag">{{ cellTag(f, s) }}</i></span>
                <span v-if="f.type === 'select'" class="sg-caret" aria-hidden="true" :class="{ open: isEditing(i, c) }"
                      @mousedown.left.stop.prevent="onCaretDown(i, c)"><Icon name="chevron-down" :size="12" /></span>
              </template>
              <template v-else>
                <span class="sg-v" :class="{ mono: f.type === 'num', 'has-caret': f.type === 'select', ph: ghost(s, f) }">{{ gridDisplay(s, f) }}<i v-if="cellTag && cellTag(f, s)" class="sg-tag">{{ cellTag(f, s) }}</i></span>
                <span v-if="f.type === 'select'" class="sg-caret" aria-hidden="true"
                      @mousedown.left.stop.prevent="onCaretDown(i, c)"><Icon name="chevron-down" :size="12" /></span>
              </template>
              <!-- 库引用列（载波信号配置 / 地球站配置 / 卫星）格内「编辑参数」钮：悬停或聚焦本格才现形，
                   点击直达资源库该条目（与卫星分区节头「编辑参数」同一去处）。悬停才显＝不常占格宽，
                   现形时是不透明小钮盖住值的尾部（Airtable 展开记录钮的做法），列宽不因它变化。 -->
              <button v-if="libOf(f)" type="button" class="sg-libed"
                      :title="'到资源库编辑「' + displayValue(s, f) + '」的参数'"
                      @mousedown.left.stop.prevent @click.stop="editLibCell(i, c)"><Icon name="pencil" :size="12" /></button>
              <!-- 单元格第二行小字（只读）：链路表「地球站配置」下方挂实时 EIRP/G·T。导航态透明捕获框(inset:0)不遮它、编辑 select 时才盖住，均属预期 -->
              <span v-if="warningOf(s, f)" class="sg-sub sg-warning">{{ warningOf(s, f) }}</span>
              <span v-else-if="cellSub && cellSub(f, s)" class="sg-sub">{{ cellSub(f, s) }}</span>
              <span v-if="isFillAnchor(i, c) && !isEditing(i, c)" class="sg-handle" title="拖动/双击向下填充" @mousedown.left.stop.prevent="onFillDown" @dblclick.stop="onFillDbl"></span>
            </td>
            <td v-if="roLabel" class="sg-ro mono sg-cell" :class="{ sel: inSel(i, fields.length), focus: isFocus(i, fields.length), fillp: inFill(i, fields.length) }"
                @mousedown.left="onDown(i, fields.length, $event)" @mouseenter="onEnter(i, fields.length)" @contextmenu.prevent="onCellContext(i, fields.length, $event)">
              {{ roValues[s._id] != null ? roValues[s._id] : '—' }}
              <span v-if="isFillAnchor(i, fields.length)" class="sg-handle" title="拖动/双击向下填充" @mousedown.left.stop.prevent="onFillDown" @dblclick.stop="onFillDbl"></span>
            </td>
          </tr>
          <tr v-if="!stations.length"><td :colspan="visColCount" class="sg-empty">暂无{{ label }}</td></tr>
          <!-- 表尾追加行（Notion 式）：常驻，点击在表尾加一行；行中插入仍走右键菜单 -->
          <tr class="sg-addrow"><td :colspan="visColCount"><button type="button" class="sg-addlbl" title="在表尾追加一行" @mousedown.stop @click="addRow(true)"><Icon name="plus" :size="12" /> 增加一行</button></td></tr>
        </tbody>
      </table>
    </div>

    <!-- 冻结线：钉在冻结区右缘的覆盖条。放在滚动容器之外——冻结区右缘在屏幕上本就是个定值，
         这样它永远不必跟着滚动重算位置。本体即 Excel 那根可拖的冻结条，双击取消冻结。 -->
    <div v-if="frozenVisCount" class="sg-fzbar" :class="{ scrolled: fzScrolled, drag: fzDrag.on }"
         :style="{ left: fzBar.x + 'px', top: fzBar.top + 'px', height: fzBar.h + 'px' }"
         :title="'已冻结 ' + frozenVisCount + ' 列 · 拖动改冻结位置 · 双击取消冻结'"
         @mousedown="onFzDown" @dblclick="setFreeze(0)"></div>
    <div v-if="fzDrag.on" class="sg-fzprev" :style="{ left: fzDrag.x + 'px', top: fzBar.top + 'px', height: fzBar.h + 'px' }"></div>
    <div v-if="rz.on" class="sg-rzline" :style="{ left: rz.x + 'px', top: fzBar.top + 'px', height: fzBar.h + 'px' }"></div>

    <StationImportDialog v-if="imp.open && budgetSites" :groups="geoGroups" :stations="stations" :initial-side="imp.side" :target-side="imp.targetSide" :start-row="imp.at" :placeholder="sitePlaceholder" :format-coordinate="clampLatLon"
                         :apply-city-by-name="applyCityByName" @apply="applyBudgetSites" @close="closeImport" />
    <SitePicker v-else-if="imp.open && singleSite" multiple @pick="importItems" @close="closeImport" />
    <CityPicker v-else-if="imp.open" title="导入站址" :has="impHas" dup :extra="impExtra" :note="impNote" @add="importItems" @close="closeImport">
      <template v-if="imp.at != null" #bar><span class="sg-imp-next">下一条 → 第 {{ imp.at + 1 }} 行</span></template>
    </CityPicker>

    <!-- 批量设值 -->
    <div v-if="batch.open" class="sg-mask" @click="batch.open = false">
      <div class="sg-box sg-box-sm" @click.stop>
        <div class="sg-box-hd">批量设值（应用到选中的 {{ selectedRows.length }} 行）</div>
        <div class="sg-batch">
          <select v-model="batch.key" class="sg-search"><option v-for="f in batchFields" :key="f.key" :value="f.key">{{ batchLabel(f) }}</option></select>
          <!-- select 字段的批量值：可输入筛选（datalist）也可下拉选，输入显示名即可，doBatch 里 normalizeFieldValue 归一为存值 -->
          <template v-if="batchField.type === 'select'">
            <input v-model="batch.value" class="sg-search" list="sg-batch-opts" placeholder="输入或选择…（可输入筛选）" autocomplete="off" />
            <datalist id="sg-batch-opts"><option v-for="o in fieldOptions(batchField)" :key="optVal(o)" :value="optLabel(o)" /></datalist>
            <button v-if="addLibConfig && libOf(batchField) && !readonlyKeys.includes(batch.key)" type="button" class="sg-btn" @click="addBatchConfig"><Icon name="plus" :size="12" />新增配置并应用</button>
          </template>
          <input v-else v-model="batch.value" class="sg-search" :placeholder="'值（' + (batchField.unit || '') + '）'" />
        </div>
        <div class="sg-box-ft"><button class="sg-btn" @click="batch.open = false">取消</button><button class="sg-btn primary" @click="doBatch">应用</button></div>
      </div>
    </div>

    <!-- 右键菜单（Excel 式） -->
    <div v-if="menu.open" class="sg-ctx-mask menu-mask" @click="menu.open = false" @contextmenu.prevent="menu.open = false">
      <div class="sg-ctx menu" role="menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }" @click.stop @contextmenu.stop.prevent>
        <button class="sg-ctx-i menu-item" role="menuitem" @click="menuDo(smartCopy)"><span>复制</span><kbd class="menu-kbd">Ctrl+C</kbd></button>
        <button class="sg-ctx-i menu-item" role="menuitem" @click="menuDo(() => smartCopy(true))"><span>复制（含表头）</span><kbd class="menu-kbd">Ctrl+Shift+C</kbd></button>
        <button class="sg-ctx-i menu-item" role="menuitem" @click="menuDo(smartCut)"><span>剪切</span><kbd class="menu-kbd">Ctrl+X</kbd></button>
        <button class="sg-ctx-i menu-item" role="menuitem" @click="menuDo(pasteRange)"><span>粘贴</span><kbd class="menu-kbd">Ctrl+V</kbd></button>
        <button class="sg-ctx-i menu-item" role="menuitem" @click="menuDo(clearSel)"><span>清除内容</span><kbd class="menu-kbd">Del</kbd></button>
        <button class="sg-ctx-i menu-item" role="menuitem" :disabled="r1 === 0" @click="menuDo(fillDownKey)"><span>向下填充</span><kbd class="menu-kbd">Ctrl+D</kbd></button>
        <template v-if="menu.mode !== 'col'">
        <div class="sg-ctx-sep menu-sep" role="separator"></div>
        <button class="sg-ctx-i menu-item" role="menuitem" @click="menuDo(insertAbove)"><span>在上方插入行</span><kbd class="menu-kbd">Ctrl+Shift++</kbd></button>
        <button class="sg-ctx-i menu-item" role="menuitem" @click="menuDo(insertBelow)">在下方插入行</button>
        <button class="sg-ctx-i menu-item danger" role="menuitem" @click="menuDo(deleteCtxRows)"><span>删除行</span><kbd class="menu-kbd">Ctrl+-</kbd></button>
        <div class="sg-ctx-sep menu-sep" role="separator"></div>
        <button class="sg-ctx-i menu-item" role="menuitem" :disabled="!canMoveUp" @click="menuDo(moveUp)"><span>上移一行</span><kbd class="menu-kbd">Alt+↑</kbd></button>
        <button class="sg-ctx-i menu-item" role="menuitem" :disabled="!canMoveDown" @click="menuDo(moveDown)"><span>下移一行</span><kbd class="menu-kbd">Alt+↓</kbd></button>
        </template>
        <div class="sg-ctx-sep menu-sep" role="separator"></div>
        <button class="sg-ctx-i menu-item" role="menuitem" :disabled="!canPin" title="把该列钉在左侧，横滚时不动（钉住的列并排排在最左边）" @click="menuDo(togglePin)">{{ pinAllOn ? '取消冻结此列' : '冻结此列' }}</button>
        <button class="sg-ctx-i menu-item" role="menuitem" :disabled="!frozenVisCount" @click="menuDo(unfreeze)">取消全部冻结</button>
        <div class="sg-ctx-sep menu-sep" role="separator"></div>
        <button class="sg-ctx-i menu-item" role="menuitem" :disabled="!canHideSel" @click="menuDo(hideCols)">隐藏列</button>
        <button v-if="hiddenCols.length" class="sg-ctx-i menu-item" role="menuitem" @click="menuDo(unhideAll)">显示所有列（{{ hiddenCols.length }}）</button>
        <button class="sg-ctx-i menu-item" role="menuitem" @click="menuDo(clearColContents)">清除整列内容</button>
        <div class="sg-ctx-sep menu-sep" role="separator"></div>
        <button class="sg-ctx-i menu-item" role="menuitem" :disabled="!hasW(menu.c)" title="恢复该列按内容自适应宽度" @click="menuDo(() => autoFitCol(menu.c))">自动列宽</button>
        <button class="sg-ctx-i menu-item" role="menuitem" :disabled="!anyW" title="恢复全部列按内容自适应宽度" @click="menuDo(autoFitAll)">全部列自适应</button>
        <!-- 宿主挂的行级菜单项（rowMenuExtra），作用于右键落在的那一行 -->
        <template v-if="menu.mode !== 'col' && menu.r >= 0 && rowMenuExtra.length">
          <div class="sg-ctx-sep menu-sep" role="separator"></div>
          <button v-for="(it, k) in rowMenuExtra" :key="'x' + k" class="sg-ctx-i menu-item" role="menuitem" :disabled="extraOff(it)" @click="runExtra(it)"><span class="sg-ctx-ex"><Icon v-if="it.icon" :name="it.icon" :size="12" />{{ it.label }}</span></button>
        </template>
      </div>
    </div>

    <!-- 自建下拉编辑器：DOM 选项列表 + Teleport 到 body（脱离 .sg-scroll 溢出裁剪与 sticky/冻结列层叠上下文）。
         每个选项各自绑定其值并 @mousedown.prevent 提交——点谁提交谁，从结构上根除原生 <select> 弹层坐标错位「点卫星2却选中卫星1」。 -->
    <Teleport to="body">
      <div v-if="dd.open" ref="ddEl" class="sg-dd" :class="{ flip: dd.flip }" :style="dd.style" role="listbox" @contextmenu.prevent>
        <div v-if="ddCanAdd" class="sg-opt sg-opt-add" :class="{ active: dd.active === -1 }" role="option" aria-selected="false"
             @mousedown.left.prevent="addDropdownConfig" @mouseenter="dd.active = -1">
          <Icon name="plus" :size="12" /><span>新增配置</span>
        </div>
        <div v-for="(o, oi) in ddFiltered" :key="optVal(o)" class="sg-opt"
             :class="{ active: oi === dd.active, sel: optVal(o) === ddCurrent }"
             role="option" :aria-selected="optVal(o) === ddCurrent"
             @mousedown.left.prevent="onOptDown(o)" @mouseenter="dd.active = oi">
          <Icon class="sg-opt-ck" name="check" :size="12" />
          <span class="sg-opt-lb">{{ optLabel(o) }}</span>
          <!-- 库引用列：每个选项挂「编辑参数」钮（悬停现形）→ 直达资源库该条目，不改变本行选择。
               走 mousedown.stop：选项本身用 mousedown 提交选值，不 stop 会先把这项选上 -->
          <button v-if="libOf(ddField)" type="button" class="sg-opt-ed" :title="'到资源库编辑「' + optLabel(o) + '」的参数（不改变本行选择）'"
                  @mousedown.left.stop.prevent="editLibOpt(o)"><Icon name="pencil" :size="12" /></button>
        </div>
        <div v-if="!ddFiltered.length" class="sg-opt sg-opt-empty">{{ ddOptions.length ? '无匹配 · 回车录入「' + dd.query + '」' : '无选项' }}</div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.sg { position: relative; display: flex; flex-direction: column; min-height: 0; height: 100%; }
.sg-bar { display: flex; align-items: center; gap: 6px; padding: 4px 2px 6px; flex: none; flex-wrap: wrap; }
/* 挂进分节头（barTo）：不再自带上下内距、不折行，与节头动作同一行 */
.sg-bar.inhd { display: inline-flex; padding: 0; gap: 4px; flex-wrap: nowrap; }
.sg-bar.inhd .sg-sp { display: none; }
.sg-btn.sg-ico { padding: 0 5px; }
.sg-more { font: inherit; font-size: var(--fs-2); height: var(--h-ctl); padding: 0 4px; border-radius: var(--r-ctl, 2px); }
.sg-count { font-size: var(--fs-2); color: var(--text-muted); }
.sg-sp { flex: 1; }
.sg-btn { font: inherit; font-size: var(--fs-2); height: var(--h-ctl); white-space: nowrap; padding: 0 8px; cursor: pointer; background: var(--bg); color: var(--text-muted); border: 1px solid var(--border); border-radius: var(--r-ctl, 2px); display: inline-flex; align-items: center; justify-content: center; gap: 4px; }
.sg-btn:hover:not(:disabled) { color: var(--text); border-color: var(--border-strong); }
.sg-btn:disabled { opacity: .4; cursor: not-allowed; }
.sg-btn.primary { background: var(--accent-fill); color: var(--accent-on); border-color: var(--accent-fill); }
/* 主按钮悬停：加深一档机位色，字色钉 --bg（通用 .sg-btn 悬停会把字染成 --text，蓝底黑字） */
.sg-btn.primary:hover:not(:disabled) { color: var(--accent-on); background: var(--accent-fill-hover); border-color: var(--accent-fill-hover); }
/* 切换钮按下态（冻结列：当前列已钉住）—— 与 controls.css 的 .btn.on 同一种实底；原先只换描边色，混在十几颗一次性命令钮里看不出是开着的 */
.sg-btn.on, .sg-btn.on:hover:not(:disabled) { color: var(--sel-on); background: var(--sel-fill); border-color: var(--sel-fill); }

.sg-scroll { flex: 1; overflow: auto; overscroll-behavior-x: contain; border: 1px solid var(--border); border-radius: var(--r-box, 3px); outline: none; }
.sg-tbl { border-collapse: separate; border-spacing: 0; font-size: var(--lb-fs, 11px); white-space: nowrap; }
.sg-tbl th, .sg-tbl td { border-right: 1px solid var(--border); border-bottom: 1px solid var(--border); background: var(--bg); box-sizing: border-box; }
/* 表头：白底 + 栏目线（与结果三线表同语言），仍不透明以便 sticky 悬浮时盖住滚过的行 */
/* —— 表内层级总表（动任一处 z-index 都先对照这里）——
     0 普通数据格 .sg-cell   < 1 聚焦/编辑格   < 2 冻结数据格（序号列/名称列/只读末列）
   < 3 字段表头行            < 4 列组表头行    < 5 冻结列表头格   < 6 列组行的序号角格与冻结组头格
   （冻结线覆盖条 .sg-fzbar 在滚动容器之外，与本表无关）
   前提是 .sg-cell 自成层叠上下文（见下方 z-index:0）：格内浮层（下拉箭头/填充柄/捕获输入框 z3–6）
   只在格内互相排序。否则它们会越过 td 直接与表头比大小——滚动时小箭头、填充柄浮在标题行上面。 */
/* 只有左内距 6px（= 数据格 .sg-v 的内距）：列头文字与列值左缘对齐（原 7px 错开 1px）；
   右内距 8px，左右合计仍 14px——由列头撑宽的列不变窄，右侧各列不左移 */
.sg-tbl th { position: sticky; top: 0; z-index: 3; padding: 3px 8px 3px 6px; font-weight: 600; color: var(--text-muted); text-align: left; background: var(--bg); }
.sg-tbl thead tr:last-child th { border-bottom: 1px solid var(--lb-rule); }
/* —— 两层表头（列组行）与分区区分度 ——
   组行贴顶、字段行整体下移一行高（20px，与下方 top 同步）；序号角格(sg-gpad)抬高层级盖住横滚组名。
   分区（发信站 / 收信站 / 计算结果）不填底色，靠**线的层级差**：普通格线 --border(#e2e2dd)，
   分区线 --lb-rule(#8a8a87)，对比度差三倍多，密排表里一眼可辨。曾试过 booktabs 的减墨路子
   （撤通栏线改分段 cmidrule + 组间留一道空白列距），在这种全格线密排表里读起来是「少画了根格线」
   而非「这里是分区」，已否决——留白当分隔符的前提是稀疏排版，勿再重来。
   组标题原为 --text-faint，比它管辖的列头(--text-muted)还淡、层级倒挂，一并提到 muted/700。 */
.sg-tbl.has-g thead tr.sg-ghd th { top: 0; height: 20px; padding: 2px 8px 2px 6px; font-size: var(--fs-1); font-weight: 700; letter-spacing: var(--ls-caps); color: var(--text-muted); z-index: 4; border-bottom: 1px solid var(--lb-rule); }
.sg-tbl.has-g thead tr.sg-ghd th.sg-gpad { z-index: 6; }
.sg-tbl.has-g thead tr:not(.sg-ghd) th { top: 20px; }
.sg-glbl { display: inline-flex; align-items: center; vertical-align: middle; }
.sg-glbl .lb-resource-icon { width: 14px; }
/* 分区线：画在**组末列的右框**（组行为跨列 th、表体为该列每个格），而不是组首列的左框——
   border-collapse:separate 下相邻格的左右框不合并，走左框会与前一列的右框并排成一淡一深两条线。
   加深既有格线则始终只有一根，表宽也不变。 */
.sg-tbl th.sg-gend, .sg-tbl td.sg-gend { border-right: 1px solid var(--lb-rule); }
/* 列头内联导入钮（站址组锚点列「地球站位置」）：点击按该侧打开导入 */
.sg-himp { display: inline-flex; align-items: center; justify-content: center; margin-left: 5px; padding: 1px 3px; vertical-align: -2px; cursor: pointer; background: transparent; color: var(--text-faint); border: 1px solid var(--border); border-radius: var(--r-ctl, 2px); }
.sg-himp:hover { color: var(--accent); border-color: var(--border-strong); }
/* 表尾「＋ 增加一行」；标签横滚时粘住左缘 */
/* 表尾「＋ 增加一行」：点击区**只是标签本身**，不是整行——整行热区紧挨底部横向滚动条，够一下滚动条就白加一行。
   标签横滚时粘住左缘；行本体只作留白，不吃点击。 */
.sg-addrow td { padding: 2px 8px; color: var(--text-muted); user-select: none; }
.sg-addlbl { position: sticky; left: 8px; display: inline-flex; align-items: center; gap: 4px; font: inherit; font-size: inherit; height: var(--h-ctl); white-space: nowrap; padding: 0 7px; cursor: pointer; color: var(--text-faint); background: transparent; border: 1px solid transparent; border-radius: var(--r-ctl, 2px); }
.sg-addlbl:hover { color: var(--accent); border-color: var(--border); background: var(--surface); }
.sg-tbl th.sg-hcol { cursor: pointer; }
/* 数值列（f.type==='num'：数值输入列与数值结果列）右对齐、表头同侧；文本列 / 下拉列仍左对齐（对照 ExcelGrid 的 td.n）。
   表头内距左右互换（右 6 = 数据格 .sg-v 的内距）：列头文字与列值右缘对齐。占用数据条仍从左铺（.sg-fillbar 不受影响） */
.sg-tbl th.sg-hcol.sg-num { text-align: right; padding-left: 8px; padding-right: 6px; }
.sg-tbl td.sg-num .sg-v { text-align: right; }
.sg-tbl th.sg-hcol:hover { color: var(--text); }
/* 选中列表头与 ExcelGrid 同一色（机位色 22% 兑纸色，仍不透明——sticky 表头要盖住滚过的行） */
.sg-tbl th.colsel { background: color-mix(in srgb, var(--accent-ui) 22%, var(--bg)); color: var(--text); }
.sg-tbl th i { color: var(--text-faint); font-style: normal; font-weight: 400; }
.sg-tbl tbody tr.on > td { background: var(--surface-2); }
/* 冻结：选择列(固定 40px) + 名称区(从首列冻结到城市/名称字段，可能不止 1 列，left 由 keyColStyle() 按列动态算) */
.sg-tbl th.sg-sel, .sg-tbl td.sg-sel { position: sticky; left: 0; z-index: 2; width: 34px; min-width: 34px; max-width: 34px; padding: 3px 2px; text-align: center; white-space: nowrap; }
.sg-tbl thead th.sg-sel { z-index: 5; }
/* 表头全选框按行高居中（基线对齐时比同行列头文字低 1–2px） */
.sg-tbl th.sg-sel input[type="checkbox"] { vertical-align: middle; }
.sg-tbl td.sg-sel { cursor: pointer; user-select: none; }
.sg-tbl td.sg-sel:hover { background: var(--wash-hover); }
.sg-tbl tbody tr.on > td.sg-sel { background: var(--accent-fill); }
.sg-tbl tbody tr.on > td.sg-sel .sg-idx { color: var(--accent-on); font-weight: 700; }
/* 当前行＝把它的序号格整格点亮成「活动行表头」（Excel 活动行列表头、Calc 行号表头恒高亮的老惯例）：
   只动 34px 序号格，数据格一个像素不改，结果列的红字与档位色不受影响。
   ★ 走实底而不是淡底：accent-ui 14% 兑白恰好落在 --surface-2（勾选行那档灰）的明度上，浅色主题里
     两个通道撞在一起等于白做；实底（--accent-fill）+ --accent-on 的字两套主题都一眼看见，也与表脚 / 节头那两枚
     同款小标（.lbx-rr-no / .lbx-sec-no）严格同形。实底块一律 --accent-fill / --accent-on 成对取，不拿 --accent-ui（那是线与字的档）。
   ★ 写在 tr.on 两条之后：同特异度、后来居上，既被勾选又是当前行的那行才显示当前态。
   ★ 特异度也压得过 td.sg-sel:hover，鼠标扫过当前行的序号格不会把标记洗掉。 */
.sg-tbl tbody tr.cur > td.sg-sel { background: var(--accent-fill); }
.sg-tbl tbody tr.cur > td.sg-sel .sg-idx { color: var(--accent-on); font-weight: 700; }
.sg-idx { color: var(--text-faint); font-size: var(--fs-1); display: block; }
/* —— 冻结列（Excel 冻结窗格）——
   .sg-fz    粘住不随横滚；左偏移由 <table> 上的 --sgfN 给（实测列宽逐列累加，见 measureFrozen）
   .sg-kw    出厂关键列的窄宽度，与「当前冻不冻结」解耦——临时取消冻结不该让这几列忽然变宽
   冻结线本身不画在格上：格子右框已有一根 1px 线，再画一根就叠成 2px；改由覆盖条 .sg-fzbar 正压其上。 */
.sg-tbl th.sg-fz, .sg-tbl td.sg-fz { position: sticky; z-index: 2; }
.sg-tbl thead th.sg-fz { z-index: 5; }
.sg-tbl.has-g thead tr.sg-ghd th.sg-fz { z-index: 6; }
.sg-tbl th.sg-kw, .sg-tbl td.sg-kw { width: 90px; min-width: 90px; }
/* —— 列宽（用户拖过的列 .sg-wset，见 colW）——
   th 定宽（border-box）；格内值 / 第二行小字与表头文字随之定宽、装不下按省略号裁。auto 布局下列宽 =
   max(定宽, 各格内容最小宽)，内容不跟着定宽的话往窄拖纹丝不动。宽度值只挂在 <table> 的 --sgw<c> 上，
   格子引用 var(--sgw)（常量串）。规则放在 .sg-kw 之后：同特异度，定过宽的出厂关键列以定宽为准。 */
.sg-tbl th.sg-wset { width: var(--sgw); min-width: var(--sgw); max-width: var(--sgw); }
.sg-ht { display: block; overflow: hidden; text-overflow: ellipsis; }
.sg-tbl th.sg-wset .sg-ht { width: calc(var(--sgw) - 15px); }   /* 左6+右8内边距+1px右框 */
.sg-tbl td.sg-wset .sg-v, .sg-tbl td.sg-wset .sg-sub { box-sizing: border-box; width: calc(var(--sgw) - 1px); min-width: 0; }
/* 列边界线拖拽：光标压在边界 ±4px 内整个容器转 col-resize（格子自带的 cell / pointer 光标要 !important 才压得过）；
   拖动中 .sg-rzline 是跟着光标走、贯穿整表高的引导线（同冻结预览线画法，放在滚动容器之外） */
.sg-scroll.rz-hover, .sg-scroll.rz-hover * { cursor: col-resize !important; }
.sg-rzline { position: absolute; width: 2px; margin-left: -1px; z-index: 9; pointer-events: none; background: var(--accent); opacity: .85; }
/* 单元格：普通格不建层叠上下文（避免全表数百格逐格生成独立 Paint Chunk 拖慢页面滚动合成），
   仅聚焦/编辑格抬到 z-index:1 自成层叠上下文，把捕获框(.sg-cap z3–5)关在格内。 */
.sg-cell { position: relative; padding: 0; cursor: cell; user-select: none; vertical-align: top; }
/* Excel 填充柄：聚焦格右下角黑色方块，悬停为十字光标 */
.sg-handle { position: absolute; right: -2px; bottom: -2px; width: 6px; height: 6px; background: var(--accent); border: 1px solid var(--bg); cursor: crosshair; z-index: 1; }
.sg-cell.focus .sg-handle { z-index: 6; }
.sg-cell.fillp { outline: 1px dashed var(--accent); outline-offset: -1px; }
.sg-v { display: block; padding: 2.5px 6px; min-width: 76px; min-height: 19px; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; }
.sg-kw .sg-v { min-width: 78px; }
.sg-v.mono { font-family: var(--font-mono); }
/* 留空默认值与表单占位、编辑态统一使用预算提示色，不叠加透明度。 */
.sg-v.ph { color: var(--lb-placeholder, var(--text-faint)); }
/* 行内尾标（如「地球站配置」名之后的实时功放功率）：跟在值后同一行，与第二行小字同一档字号/色阶——
   读数性质相同（都是随输入实时回填的算出量），只是一个贴在名后、一个另起一行。 */
.sg-tag { margin-left: 6px; font-style: normal; font-size: max(10px, calc(var(--lb-fs, 11px) - 2px)); color: var(--text-faint); }
/* 单元格第二行只读小字（如「地球站配置」下的实时 EIRP/G·T）：更小更淡、等宽、不吃鼠标（点击落到 td 选中本格） */
.sg-sub { display: block; padding: 0 6px 2px; margin-top: -1px; font-size: max(10px, calc(var(--lb-fs, 11px) - 2px)); line-height: 1.3; color: var(--text-faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; }
.sg-cell.sel { background: color-mix(in srgb, var(--accent-ui) 12%, var(--bg)); }
/* 聚焦/编辑格抬一层（仍低于冻结列与表头）：让填充柄那 2px 出檐、编辑框边框压过相邻格 */
.sg-cell.focus, .sg-cell.editing { z-index: 1; }
.sg-cell.focus { outline: 2px solid var(--accent); outline-offset: -2px; }
.sg-tbl tbody tr.on > td.sg-cell.sel { background: color-mix(in srgb, var(--accent-ui) 16%, var(--surface-2)); }
.sg-i { width: 100%; font: inherit; font-size: var(--fs-3); padding: 3px 5px; border: 0; border-radius: 0; background: var(--surface); color: var(--text); }
.sg-i.mono { font-family: var(--font-mono); }
.sg-i:focus { outline: none; }
/* 聚焦格常驻捕获输入框：始终存在并持有键盘/输入法焦点。导航态透明覆盖在值上、pointer-events:none 让鼠标框选穿透到 td；
   一旦键入/输入法组字即翻成不透明可见编辑框。核心作用：中文输入法从第一个拼音字母起就有真实 <input> 目标，不再吞首字母。 */
.sg-cap { position: absolute; inset: 0; width: 100%; height: 100%; box-sizing: border-box; margin: 0; border: 0; border-radius: 0; padding: 2.5px 6px; font: inherit; line-height: normal; background: transparent; color: transparent; caret-color: transparent; pointer-events: none; z-index: 3; }
.sg-cap.mono { font-family: var(--font-mono); }
.sg-cap:focus { outline: none; }
.sg-cap.editing { background: var(--surface); color: var(--text); caret-color: var(--text); pointer-events: auto; z-index: 5; }
.sg-cap.editing::placeholder { color: var(--lb-placeholder, var(--text-faint)); opacity: 1; }   /* 编辑空格时输入框内仍浅显默认值，键入即消 */
.sg-act { position: sticky; right: 0; z-index: 2; white-space: nowrap; padding: 0 4px; text-align: center; width: 86px; min-width: 86px; }
.sg-tbl thead th.sg-act { z-index: 5; }
.sg-mini { font: inherit; font-size: var(--fs-2); padding: 2px 6px; margin: 2px 1px; cursor: pointer; background: var(--surface-2); color: var(--text-muted); border: 1px solid var(--border); border-radius: var(--r-ctl, 2px); }
.sg-mini:hover { color: var(--text); border-color: var(--border-strong); }
.sg-mini.del:hover { color: var(--danger); border-color: var(--danger); }
.sg-empty { padding: 12px; text-align: center; color: var(--text-faint); }
/* 只读末列（EIRP / G/T，计算后回填）——冻结在右侧 */
.sg-tbl th.sg-ro, .sg-tbl td.sg-ro { position: sticky; right: 0; z-index: 2; width: 1%; white-space: nowrap; text-align: right; padding: 2.5px 8px; border-left: 1px solid var(--border-strong); background: var(--bg); color: var(--text); }
.sg-tbl thead th.sg-ro { z-index: 5; }
.sg-tbl td.sg-ro.mono { font-family: var(--font-mono); }
/* 只读列可框选/复制：选中高亮（基样式更具体，需在此覆写） */
.sg-tbl td.sg-ro.sel { background: color-mix(in srgb, var(--accent-ui) 12%, var(--surface)); }
.sg-tbl tbody tr.on > td.sg-ro.sel { background: color-mix(in srgb, var(--accent-ui) 16%, var(--surface-2)); }
/* 只读字段单元格 ro-field：可选中/可复制但不可编辑（雨衰结果列 / GEO仰角 / 自动降雨率）。
   淡底 + 默认光标区分于可编辑格；选中态仍以强调色高亮以便复制。 */
.sg-tbl td.sg-cell.ro-field { background: color-mix(in srgb, var(--surface-2) 40%, var(--bg)); color: var(--text-muted); cursor: default; }
.sg-tbl td.sg-cell.ro-field.sel { background: color-mix(in srgb, var(--accent-ui) 14%, var(--surface)); color: var(--text); }
.sg-cap[readonly] { cursor: default; }
.sg-hint { flex: none; margin: 6px 2px 0; font-size: var(--fs-2); color: var(--text-faint); }

/* 冻结条：7px 可拖热区（Excel 拖冻结条），::before 是那根 1px 线（正压在格子右框上，不叠成 2px），
   ::after 在横滚起来后向右投一道浅影——影子告诉你线底下还压着内容。投影不逐格画：一格一个 box-shadow 会在每行接缝处断开。 */
.sg-fzbar { position: absolute; width: 7px; margin-left: -3px; z-index: 8; cursor: col-resize; }
.sg-fzbar::before { content: ''; position: absolute; left: 2px; top: 0; bottom: 0; width: 1px; background: var(--lb-rule, var(--border-strong)); }
.sg-fzbar:hover::before, .sg-fzbar.drag::before { background: var(--accent); }
.sg-fzbar::after { content: ''; position: absolute; left: 3px; top: 0; bottom: 0; width: 8px; pointer-events: none; opacity: 0; transition: opacity var(--dur-2);
  background: linear-gradient(to right, color-mix(in srgb, var(--text) 15%, transparent), transparent); }
.sg-fzbar.scrolled::after { opacity: 1; }
/* 拖动中的落点预览线（松手才真冻结，与 Excel 拖冻结条一致） */
.sg-fzprev { position: absolute; width: 2px; margin-left: -1px; z-index: 9; pointer-events: none; background: var(--accent); }

/* 对话框口径（spec P6）：遮罩全软件一档 --scrim、瞬时出现；框体 160ms 入场 */
.sg-mask { position: fixed; inset: 0; z-index: var(--z-dialog); display: flex; align-items: center; justify-content: center; background: var(--scrim); }
.sg-box { width: 380px; max-height: 72vh; display: flex; flex-direction: column; background: var(--bg); border: 1px solid var(--border-strong); border-radius: var(--r-card, 4px); box-shadow: var(--shadow-3); overflow: hidden; animation: ui-dlg-in var(--dur-3) var(--ease-out); }
.sg-box-sm { width: 320px; }
.sg-box-hd { padding: 10px 12px; font-size: var(--fs-2); font-weight: 600; letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--text-muted); background: var(--surface-2); border-bottom: 1px solid var(--border); }
.sg-search { margin: 10px 12px; padding: 6px 9px; font: inherit; font-size: var(--fs-3); background-color: var(--field-bg); color: var(--text); border: 1px solid var(--field-border); border-radius: var(--r-ctl, 2px); }
.sg-search:focus { outline: none; border-color: var(--accent-ui); }
.sg-imp-next { margin-bottom: 8px; color: var(--text-muted); font-size: var(--fs-2); }
.sg-batch { display: flex; flex-direction: column; }
.sg-box-ft { display: flex; justify-content: flex-end; gap: 8px; padding: 4px 12px 12px; }

/* 右键菜单（Excel 式）：满屏遮罩拦截点击关闭 + 浮层菜单 */
/* 外观走 controls.css 的菜单基线（.menu / .menu-item / .menu-kbd / .menu-sep / .menu-mask），这里只留定位、宽度与快捷键等宽字 */
.sg-ctx { position: fixed; min-width: 168px; }
.sg-ctx-i kbd { font-family: var(--font-code); }
.sg-ctx-ex { display: inline-flex; align-items: center; gap: 6px; }
/* 坏数值格（st-bad 红字之外）：一圈细红框，聚焦外框（outline）照常压在上面 */
.sg-cell.sg-inv { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--danger) 60%, transparent); }
.sg-cell .sg-warning, .sg-cell.sg-inv .sg-cap.editing, .sg-cell.sg-inv .sg-v.ph { color: var(--danger); }

/* select 单元格下拉指示 chevron：单击即开的热区，聚焦格内层级高于透明捕获框(.sg-cap z3) */
/* top = 首行中线（.sg-v 上内距 2.5px + 半个 1.3 行高）减去自身半高 9px，随 --lb-fs 走；不写 translateY(-50%) 免掉逐格合成变换节点 */
.sg-caret { position: absolute; right: 2px; top: max(0.5px, calc(.65em - 6.5px)); display: inline-flex; align-items: center; justify-content: center; width: 15px; height: 18px; color: var(--text-faint); cursor: pointer; pointer-events: auto; transition: color var(--dur-2); }
.sg-cell.focus .sg-caret { z-index: 6; }
.sg-cell:hover .sg-caret, .sg-cell.focus .sg-caret { color: var(--text-muted); }
.sg-caret.open { color: var(--accent); transform: scaleY(-1); }
.sg-v.has-caret { padding-right: 18px; }
/* 库引用列格内「编辑参数」钮：常态 display:none 不建盒不进绘制树，悬停/聚焦本格才现形——现形时是一枚不透明小钮，
   浮在值尾部之上（Airtable 悬停「展开记录」钮的做法）。这样列宽与普通 select 列一致，不必为一个
   偶尔按一次的钮长期让出 16px。竖直上与 chevron 同基线（首行中线减自身半高 8px），横向排在它左边。 */
.sg-libed { position: absolute; right: 17px; top: max(1.5px, calc(.65em - 5.5px)); display: none; align-items: center; justify-content: center; width: 16px; height: 16px; padding: 0; cursor: pointer; color: var(--text-faint); background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-ctl, 2px); box-shadow: var(--shadow-1); }
.sg-cell:hover .sg-libed, .sg-cell.focus .sg-libed { display: inline-flex; }
.sg-cell.focus .sg-libed { z-index: 6; }
.sg-libed:hover { color: var(--accent); border-color: var(--border-strong); }
.sg-cap.combo { padding-right: 20px; }   /* 组合框输入：右留位给 chevron，打字不压住箭头 */
/* 自建下拉列表（Teleport 到 body，fixed 定位；层级高于 sticky 表头/冻结列 z4，低于模态遮罩 z200） */
/* Teleport 到 body 在 .lb-shell 之外，字体/字号显式跟数据区（衬线栈 + --lb-fs） */
.sg-dd { position: fixed; z-index: var(--z-dialog-pop); min-width: 96px; max-height: 320px; padding: 3px; overflow-y: auto; background: var(--bg); border: 1px solid var(--border-strong); border-radius: var(--r-box, 3px); box-shadow: var(--shadow-2); font-size: var(--lb-fs, 11px); }
.sg-dd.flip { box-shadow: var(--shadow-2); }
.sg-opt { display: flex; align-items: center; gap: 6px; padding: 5px 8px; cursor: pointer; border-radius: var(--r-ctl, 2px); color: var(--text); white-space: nowrap; user-select: none; }
.sg-opt:hover { background: var(--wash-hover); }
.sg-opt.active { background: color-mix(in srgb, var(--accent-ui) 16%, var(--bg)); }
.sg-opt.sel { color: var(--accent); font-weight: 600; }
.sg-opt-add { position: sticky; top: -3px; z-index: 1; color: var(--accent); background: var(--bg); border-bottom: 1px solid var(--border); }
.sg-opt-add:hover { background: var(--surface-2); }
.sg-opt:not(.sg-opt-add) { scroll-margin-top: 28px; }
.sg-opt-ck { flex: none; width: 12px; color: var(--accent); }
.sg-opt:not(.sel) .sg-opt-ck { visibility: hidden; }   /* 占位对齐，未选中项留白 */
.sg-opt-lb { flex: 1; overflow: hidden; text-overflow: ellipsis; }
/* 下拉项内「编辑参数」钮：悬停/高亮该项才现形（与导入面板条目的 ⇄ 钉钮同一手法）。
   用 visibility 而非 display：位置常驻，列表宽度不随鼠标跳动。 */
.sg-opt-ed { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; margin-left: 2px; padding: 0; visibility: hidden; cursor: pointer; color: var(--text-faint); background: transparent; border: 1px solid transparent; border-radius: var(--r-ctl, 2px); }
.sg-opt:hover .sg-opt-ed, .sg-opt.active .sg-opt-ed { visibility: visible; }
.sg-opt-ed:hover { color: var(--accent); background: var(--wash-hover); border-color: var(--border); }
.sg-opt-empty { color: var(--text-faint); cursor: default; justify-content: center; }
.sg-opt-empty:hover { background: transparent; }
</style>
