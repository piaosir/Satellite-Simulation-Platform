<script setup>
// 天线设置四区（Beams To Plot / 参数 / 电平 / 填充 / 指向 / 显示选项）—— 「对地覆盖分析」与
// 「对星覆盖分析」【同一份 UI】。
//
// 这两个视图本来就共用同一份编辑态（grd.s：改哪边都同步，见 useShellCoverage 文件头），
// 界面却各写各的，很快就长歪成两套控件。故整块抽到这里：两边 import 同一个组件，
// 逐像素一致，且以后只有一处要改。变体只影响【文案】，不影响控件与口径：
//   variant='ground' —— 对地覆盖分析（拖拽落点是地表）
//   variant='shell'  —— 对星覆盖分析（拖拽落点是轨道壳层）
import { ref, reactive, computed, watch, nextTick, onBeforeUnmount, inject } from 'vue'
import Icon from './Icon.vue'
import ContourSchemeDialog from './ContourSchemeDialog.vue'
import { SCHEME_NAMES } from '../viz/grd/colormap.js'
import { isSecOpen, registerSecOpener, toggleSec } from '../stores/panelSections'
import { useCheckList } from '../shared/ui/useCheckList.js'
import { byLang } from '../shared/i18n/lang.js'
import { onLangChange } from '../shared/i18n/runtime.js'
import GaussModelFields from './GaussModelFields.vue'
import GrdAttitudeFields from './GrdAttitudeFields.vue'   // 「姿态 + 挂点」档的本体姿态律（改的是本星绑定，见该组件头注）
import { LAW_NAMES } from '../viz/models/attEdit.js'
import { recordWithModel, synthOwned } from '../viz/grd/treeLink.js'

const props = defineProps({
  grd: { type: Object, required: true },            // useGrdCoverage 活实例
  variant: { type: String, default: 'ground' },     // 'ground' | 'shell'
  // 对星跟踪的目标星搜索（宿主注入，全量：星座目录 + 卫星组 + 自定义星座）：
  //   async (q, limit) => { items: [{ name, noradId, group, tag }], total }   total = 不截断的命中总数
  satSearch: { type: Function, default: null },
  section: { type: String, default: 'all' } // all | design | contours
})
// 本组件是多根（四个 .sec 平铺进宿主侧栏，不套壳）→ 关掉属性透传，免得宿主的 scoped 标记
// 找不到唯一根节点而在控制台刷「Extraneous non-props attributes」。样式各自 scoped，不靠透传。
defineOptions({ inheritAttrs: false })
// open-synth(groupId)：天线仿真产出的解析天线，「在天线仿真中编辑」转给宿主（切视图 + 选中那个组）
const emit = defineEmits(['open-synth', 'show-parameters'])
const grd = props.grd
const st = grd.s
const isShell = computed(() => props.variant === 'shell')

const tabs = [
  { key: 'pointing', label: '指向' },
  { key: 'beams', label: '波束与方向图' },
  { key: 'levels', label: '电平' },
  { key: 'style', label: '样式' }
]
if (isShell.value) tabs.unshift({ key: 'shells', label: '轨道壳层' })
const tabKey = 'coverage-antenna-tab/' + props.variant
const preferredTab = ref(isShell.value ? 'shells' : 'pointing')
const tab = computed(() => isShell.value && !grd.antMeta() ? 'shells' : preferredTab.value)
if (props.section === 'all') {
  try {
    const saved = localStorage.getItem(tabKey)
    if (tabs.some(item => item.key === saved)) preferredTab.value = saved
  } catch { /* Optional UI preference. */ }
}
const tabBar = ref(null)
const inInspector = computed(() => props.section === 'all')
const showBeams = computed(() => !inInspector.value || tab.value === 'beams')
const showLevels = computed(() => !inInspector.value || tab.value === 'levels')
const showStyle = computed(() => !inInspector.value || tab.value === 'style')
const showPointing = computed(() => !inInspector.value || tab.value === 'pointing')
function selectTab(key) {
  preferredTab.value = key
  try { localStorage.setItem(tabKey, key) } catch { /* Optional UI preference. */ }
  const viewport = tabBar.value?.nextElementSibling
  if (viewport) viewport.scrollTop = 0
}
if (isShell.value && inInspector.value) {
  for (const key of ['satcov-shell', 'satcov-guides']) {
    onBeforeUnmount(registerSecOpener(key, () => { emit('show-parameters'); selectTab('shells') }))
  }
}
if (inInspector.value) {
  onBeforeUnmount(registerSecOpener(isShell.value ? 'shell-antenna-settings' : 'ground-antenna-settings', () => {
    emit('show-parameters')
    if (tab.value === 'shells') selectTab('pointing')
  }))
}
function tabKeys(e, index) {
  if (!grd.antMeta()) return
  const last = tabs.length - 1
  const next = { ArrowLeft: (index + last) % tabs.length, ArrowRight: (index + 1) % tabs.length, Home: 0, End: last }[e.key]
  if (next === undefined) return
  e.preventDefault()
  e.stopPropagation()
  selectTab(tabs[next].key)
  tabBar.value.querySelectorAll('[role="tab"]')[next].focus()
}

// ================= 方向图（解析高斯天线才有）=================
// 记录随 anRev 醒（analyticRecordOf 内部先读它）；非解析天线 → null，整节不出。
// 树上建的（owner null）→ 就地编辑；波束合成产出的（owner beamsynth）→ 只读，改参数回波束合成。
// ★ 只读的前提是那个组【还在世且正驱动这根天线】（synthOwned）：组删了（removeGroup 不动已生成的天线）、
//   或记录从别的工作区带过来（组存 localStorage、天线在盘上），owner 就是死条子 → 当作无主、就地可改，
//   否则这根天线就再也没有地方能改参数了。在世与否由宿主页判：inject('synthOwnerLive')(groupId, key)，
//   它读 bs.groups，本组件的 computed 随组增删自动重算；没有宿主提供 → 保守按在世。
const synthOwnerLive = inject('synthOwnerLive', null)
const anRec = computed(() => {
  const k = grd.active.value
  return k && typeof grd.analyticRecordOf === 'function' ? grd.analyticRecordOf(k) : null
})
const anOwned = computed(() => synthOwned(anRec.value, grd.active.value, synthOwnerLive))
// 编辑草稿（每个方向图模型一份：树上建的只有一份；死 owner 留下的多设置天线逐份可改）：输入即改它（界面不等写盘回来），
// 100 ms 合帧后整份记录交给 updateAnalyticAntenna。
// 草稿只在「换了聚焦天线」或「没有待提交改动时记录 / 归属从别处变了」才重同步 —— 否则自己刚打的值会被旧记录顶回去。
const anDrafts = reactive([])
const anErr = ref('')
let anKey = '', anTimer = 0, anPending = false
function anFlush() {
  if (anTimer) { clearTimeout(anTimer); anTimer = 0 }
  if (!anPending) return
  anPending = false
  const key = anKey
  const rec = grd.analyticRecordOf ? grd.analyticRecordOf(key) : null
  if (!rec || rec.model === 'aperture' || synthOwned(rec, key, synthOwnerLive)) return   // 口径照射记录不在这里改
  // 走到这里还带 owner 的必是死条子：落盘时抹掉，树上的 synth 标记与生成时的接管判定随之归位（它从此是树上的天线）
  let rec2 = rec.owner ? { ...rec, owner: null } : rec
  try {
    const n = Math.min(anDrafts.length, (rec.models || []).length)
    for (let i = 0; i < n; i++) rec2 = recordWithModel(rec2, i, { ...anDrafts[i] })
    if (rec2 === rec) return
  } catch (e) { anErr.value = '方向图参数无效'; return }
  anErr.value = ''
  grd.updateAnalyticAntenna(key, rec2)
}
function onAnModel(i, next) {
  if (!anDrafts[i]) return
  Object.assign(anDrafts[i], next)
  anPending = true
  if (anTimer) clearTimeout(anTimer)
  anTimer = setTimeout(anFlush, 100)
}
watch([anRec, anOwned], ([rec, owned]) => {
  const k = grd.active.value
  if (k !== anKey) { anFlush(); anKey = k; anErr.value = '' }   // 换天线：上一根的待提交改动先落给上一根
  else if (anPending) return
  const list = rec && !owned && rec.model !== 'aperture' && Array.isArray(rec.models) ? rec.models.map((m) => ({ ...m })) : []
  anDrafts.splice(0, anDrafts.length, ...list)
}, { immediate: true })
onBeforeUnmount(anFlush)

// ---- 电平配色：css(rgb) ↔ #hex（<input type=color> 只认后者）----
function lvHex(css) { const m = /(\d+)\D+(\d+)\D+(\d+)/.exec(css || ''); if (!m) return '#ffffff'; const h = (n) => (+n).toString(16).padStart(2, '0'); return '#' + h(m[1]) + h(m[2]) + h(m[3]) }
const toCss = (x) => `rgb(${parseInt(x.slice(1, 3), 16)},${parseInt(x.slice(3, 5), 16)},${parseInt(x.slice(5, 7), 16)})`
// 填充色：未单独设过线色时线色跟随（一次挑色两处同步）；locked=用户手动配色，不再被 jet 重排覆盖
function setLevelColor(i, e) { const css = toCss(e.target.value); const L = st.levels[i]; L.color = css; if (!L.lineSet) L.lineColor = css; L.locked = true }
function setLineColor(i, e) { const css = toCss(e.target.value); const L = st.levels[i]; L.lineColor = css; L.lineSet = true; L.locked = true }

// ================= Beams To Plot：勾选＝要绘制的波束 =================
// 多选交互（点 / 按住拖刷 / Shift 连选 / 键盘）整套抽在 shared/ui/useCheckList.js，与两张性能指标表的
// 「波束筛选」是同一份口径 —— 见那份文件头。本文件只管接线与改名。
//
// ★ 改名不再走「点名字」。原来整行是 <label>、名字是常驻 <input>：在名字里拖选文字、松手落在行上时，
//   click 的目标就成了 <label>，那一下正好把这个波束勾掉 —— 「想改名却被选中/取消选中」的根因。
//   现在名字是纯文本，整行都归勾选；改名是显式入口（行尾铅笔 / F2），两件事再不共用同一次点击。
const bpEl = ref(null)
const bRows = computed(() => grd.filteredBeams())     // 当前筛选视图（一次渲染只算一遍）
const bCount = computed(() => grd.activeBeams().length)
const bp = useCheckList({
  rows: () => bRows.value,
  idOf: (b) => b.i,
  isOn: (i) => grd.isBeamOn(i),
  current: () => st.beamsToPlot,
  commit: (ids) => grd.setBeamsToPlot(ids),
  el: () => bpEl.value,
  beforeDown: () => { if (editBeam.value) commitRenameBeam() }   // 正改着别的行 → 先落库
})
// 摊到顶层：模板里只有顶层的 ref/computed 会自动解包（bp 是普通对象，bp.cur 在模板里还是个 ref）
const { isOn: beamOn, onCount: bOnCount, allOn: bAllOn, anyOn: bAnyOn, painting: bPainting, cur: bCur, onRowDown: bDown, onHeadDown: bAllDown } = bp

// ---- 内联改名：只在被显式打开的那一行渲染 <input>，草稿走 v-model ----
// （常驻 input 时得靠草稿缓冲挡住实时时钟每秒一次的 :value 强制回写；只在编辑行渲染就没这回事了。）
const editBeam = ref(''), editBeamVal = ref(''), bnmEl = ref(null)
const beamEditKey = (b) => grd.active.value + '#' + b.i
function startRenameBeam(b) {
  editBeam.value = beamEditKey(b); editBeamVal.value = b.label
  // ref 挂在 v-for 里 → Vue 收成数组（v-if 之下只会有一个元素）；两种形态都兜住
  nextTick(() => { const r = bnmEl.value, el = Array.isArray(r) ? r[0] : r; if (el) { el.focus(); el.select() } })
}
function commitRenameBeam() {
  const key = editBeam.value; if (!key) return
  const i = +key.split('#')[1]
  const b = bRows.value.find((x) => x.i === i)
  editBeam.value = ''
  if (b && editBeamVal.value !== b.label) grd.renameBeam(i, editBeamVal.value)   // 未改名则跳过，省一次冗余重绘
  editBeamVal.value = ''
}
function cancelRenameBeam() {
  editBeam.value = ''; editBeamVal.value = ''
  if (bpEl.value) bpEl.value.focus({ preventScroll: true })
}
// 回车 / Tab：落库并接着改下一行（94 波束连着起名，不必每行都去点一次铅笔）
function renameStep(d) {
  const key = editBeam.value; if (!key) return
  const i = +key.split('#')[1]
  const at = bRows.value.findIndex((x) => x.i === i)
  commitRenameBeam()
  const nxt = at >= 0 ? bRows.value[at + d] : null
  if (nxt) { bp.cur.value = at + d; bp.ensureVisible(at + d); startRenameBeam(nxt) }
  else if (bpEl.value) bpEl.value.focus({ preventScroll: true })
}
// 失焦落库。★ 必须按行核对 editBeam：renameStep 已经把编辑位挪到下一行了，被移除的旧 input 这时才
// 冒出 blur —— 不核对就会把刚打开的下一行编辑器一起关掉。
function onNameBlur(b) { if (editBeam.value === beamEditKey(b)) commitRenameBeam() }
function onNameKey(e) {
  if (e.key === 'Enter') { e.preventDefault(); renameStep(1) }
  else if (e.key === 'Tab') { e.preventDefault(); renameStep(e.shiftKey ? -1 : 1) }
  else if (e.key === 'Escape') { e.preventDefault(); cancelRenameBeam() }
  e.stopPropagation()     // 这儿是打字：空格是空格，别冒到列表按键上翻勾选
}
// F2 改名当前行（列表拿着焦点时）；其余按键交给多选口径
function bKey(e) {
  if (e.key === 'F2') { e.preventDefault(); const b = bRows.value[bp.cur.value]; if (b) startRenameBeam(b); return }
  bp.onKey(e)
}
// 切换聚焦天线：刷选暂态与改名都属于上一根天线，就地丢掉
watch(() => grd.active.value, () => { bp.reset(); editBeam.value = ''; editBeamVal.value = '' })

// ---- 电平名内联改名：草稿缓冲 ----
// 实时时钟与星动每秒触发整组件重渲染，Vue 会把 :value 强制写回 <input>、吞掉未提交的输入。
// 故编辑期间 :value 一律取草稿（editLv/editLvVal），失焦或回车才落库。
const editLv = ref(''), editLvVal = ref('')
const lvDefaultText = (L) => String(L.v)      // 无自定义名时的灰字＝该档在地图上的数值标签文字（所见即所得）
function startRenameLv(i, L) { editLv.value = String(i); editLvVal.value = L.name || '' }
function inputRenameLv(i, v) { editLv.value = String(i); editLvVal.value = v }
function commitRenameLv(i) {
  if (editLv.value === '') return
  const L = st.levels[i], nm = editLvVal.value.trim()
  if (L && nm !== (L.name || '')) L.name = nm    // 未改则跳过（改 levels 会触发 watch(s.levels) 回存+重绘）
  editLv.value = ''; editLvVal.value = ''
}

// 路损补偿从天底到地平的变化量（SATSOFT 印在 Path Loss 下拉右边的读数）
const plSpan = computed(() => { const d = grd.pathLossSpanDb(); return Number.isFinite(d) ? d.toFixed(2) + ' dB' : '' })

// ---- 电平表：当前行 / 行内样式 / 工具条 / 生成器（SATSOFT Contour Levels 那一栏）----
const curLv = ref(0)          // 工具条作用的那一行
const styLv = ref(-1)         // 展开样式编辑的那一行
const LV_DASH = [['', '沿用全局'], ['solid', '实线'], ['dash', '虚线'], ['dot', '点线'], ['dashdot', '点划线']]
const hasSty = (L) => !!(L.dash || L.width != null || L.fillAlpha != null)
function lvMove(d) { curLv.value = grd.moveLevel(curLv.value, d); styLv.value = -1 }
function lvInsert() { curLv.value = grd.insertLevel(curLv.value); styLv.value = -1 }
async function lvCopy() { try { await navigator.clipboard.writeText(grd.levelsText()) } catch (e) { /* 无剪贴板权限 */ } }
async function lvPaste() {
  let t = ''
  try { t = await navigator.clipboard.readText() } catch (e) { return }
  if (grd.pasteLevels(t)) { curLv.value = 0; styLv.value = -1 }
}
// 数字输入：清空 = 回到「跟全局」（null），故不能用 v-model.number（空串会落成 0）
const lvNum = (L, k, v, lo, hi) => { const x = String(v).trim(); L[k] = x === '' ? null : Math.max(lo, Math.min(hi, +x || 0)) }
const gen = computed(() => st.generator)
const schemeOpen = ref(false)
const schemeTitle = computed(() => { void langTick.value; return byLang('等值线方案', 'Contour schemes') })
function lvGenerate() { grd.generateLevels(gen.value.start, gen.value.step, gen.value.count, gen.value.scheme); curLv.value = 0; styLv.value = -1 }

// ---- 指向 ----
const boreMode = computed({ get: () => grd.boreModeOf(), set: (m) => grd.setBoreMode(m) })
const boreCoord = key => computed({
  get: () => boreMode.value === 'groundtrack' && Number.isFinite(st[key]) ? +st[key].toFixed(4) : st[key],
  set: value => { st[key] = value }
})
const boreLon = boreCoord('boreLon'), boreLat = boreCoord('boreLat')
const satResolved = computed(() => grd.boreSatResolved(st))
const focusBoreSat = inject('focusBoreSat', null)
const isSatMode = computed(() => st.boreType === 'sat' || st.boreType === 'satoff')
// ---- 指向来源：手动（上面七种模式）/ 姿态 + 挂点（DESIGN2 §4）----
// 挂点候选与姿态律名由宿主注入（grd.mountOptions / grd.attLaw 转宿主 hooks；老宿主没注入就退到 inject 那一份）
const injMountOpts = inject('grdMountOptions', null)
const injAttLaw = inject('grdAttLaw', null)
const isAtt = computed(() => st.boreType === 'att')
const boreSrc = computed({ get: () => (isAtt.value ? 'att' : 'manual'), set: (v) => grd.setBoreSource && grd.setBoreSource(v) })
// 「缺省」（''）的实际去向与宿主口径一致：antennaRef 指向本天线的挂点 → 否则本体 +Z（up 本体 −Y）
// ★ 选项整条挂 data-i18n-skip（挂点名是用户数据，呈现层不许翻），所以里面我们自己拼的那几个字（「缺省 · 」前缀 /
//   「本体 +Z」/「已不在绑定里」）呈现层也够不着 —— 按平台语言在这里就地出（byLang），换语言经 langTick 重算
const langTick = ref(0)
onBeforeUnmount(onLangChange(() => { langTick.value++ }))
const mountOpts = computed(() => {
  void langTick.value
  const key = grd.active.value
  const raw = (grd.mountOptions ? grd.mountOptions(key) : (injMountOpts ? injMountOpts(key) : null)) || []
  const list = raw.filter((o) => o && typeof o.id === 'string')
  const hit = list.find((o) => o.id && o.match)
  const bodyZ = byLang('本体 +Z', 'Body +Z')
  const defName = (o) => (hit ? byLang('默认 · ', 'Default · ') + (hit.name || hit.id) : ((o && o.name) || bodyZ))
  const out = list.map((o) => (o.id ? { id: o.id, name: o.name || o.id, match: !!o.match } : { id: '', name: defName(o), match: false }))
  if (!out.some((o) => o.id === '')) out.unshift({ id: '', name: defName(null), match: false })
  // 存下的挂点已不在绑定里（工作台删了 / 改了 id）：照实列出来，宿主那边按缺省口径退。
  // 宿主的绑定还在路上（启动时 attReady false，候选只有缺省一项）时不下「已不在绑定里」这个判断：只列 id 本身，绑定一到（bodyVer 变）重算
  const cur = typeof st.boreMount === 'string' ? st.boreMount : ''
  const ready = !grd.attReady || grd.attReady() !== false
  if (cur && !out.some((o) => o.id === cur)) out.push(ready ? { id: cur, name: cur + byLang('（已解除绑定）', ' (no longer bound)'), match: false, gone: true } : { id: cur, name: cur, match: false })
  return out
})
const mountSel = computed({ get: () => (typeof st.boreMount === 'string' ? st.boreMount : ''), set: (v) => grd.setBoreMount && grd.setBoreMount(v) })
// 律名进读数行（.tip 不挂 skip，呈现层按 uiDict 翻；律名表与「姿态律」下拉同一份，见 attEdit.js）
const lawName = (law) => LAW_NAMES[law] || LAW_NAMES.nadir
// 律本身就在上面的「姿态律」下拉里，读数不再重复写律名；只有律退过（目标 / 太阳解不出 → 对地定向）才照实写成状态。
// 实际生效的律由宿主随轴带回（没带就按绑定律）
const attLawText = (r) => {
  const k = grd.active.value
  const cfg = (r && r.cfgLaw) || (grd.attLaw ? grd.attLaw(k) : (injAttLaw ? injAttLaw(k) : 'nadir'))
  const eff = (r && r.law) || cfg
  return (r && r.fallback && eff !== cfg) ? `${lawName(cfg)}无法解算，已回退至${lawName(eff)}` : ''
}
// 目标星搜索：★全量（星座目录 / 卫星组 / 自定义星座），不限于在场的星——搜到即可跟踪。
// 结果区与主界面搜索、卫星组管理器【同款】：一行一颗（星名 + 「来源 · NORAD」副行）、可滚动、
// 条数上限同量级（60），底下一行照实报命中总数——只列一小截又不说总数，用户分不清「就这几颗」与「被截了」。
// 目录是懒加载的（首次可能要等几秒），故搜索是异步的：防抖 200 ms + 序号守卫（只认最后一次输入的结果，
// 否则先发后到的旧结果会盖掉新词的候选）。
const bq = ref('')
const bcand = ref([])
const bTotal = ref(0)
const bBusy = ref(false)
let bSeq = 0, bTimer = null
watch(bq, (v) => {
  const q = String(v || '').trim()
  if (bTimer) { clearTimeout(bTimer); bTimer = null }
  bSeq++                                   // 作废在途结果（清空输入时尤其重要）
  if (!q) { bcand.value = []; bTotal.value = 0; bBusy.value = false; return }
  bBusy.value = true
  bTimer = setTimeout(async () => {
    const seq = bSeq
    let r = { items: [], total: 0 }
    try { r = (props.satSearch ? await props.satSearch(q, 60) : null) || { items: [], total: 0 } } catch { r = { items: [], total: 0 } }
    if (seq !== bSeq) return
    bcand.value = r.items || []; bTotal.value = r.total || 0; bBusy.value = false
  }, 200)
})
onBeforeUnmount(() => { if (bTimer) clearTimeout(bTimer) })
function pickBoreSat(e) { grd.setBoreSat(e.noradId ? 'n:' + e.noradId : 'm:' + e.name, e.name); bq.value = '' }
// 读数行：各模式各报各的口径（对地报地表落点，对星报目标星/空间点），不硬套「经纬度」一种说法。
// 数字一律走 fx：数字输入框被清空时 v-model.number 落下的是空串，直接 .toFixed 会当场抛错、整块侧栏白屏。
// 负零（−1e-16 这类取整后为 0 的数）去掉负号：天底上的视轴 Az 不该读成「-0.000°」
const fx = (v, n = 2) => {
  if (!(Number.isFinite(+v) && v !== '' && v !== null)) return '—'
  const s = (+v).toFixed(n)
  return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s
}
// 「姿态 + 挂点」读数一份两用：读数行（boreTip）与偏置标签上的 Az / El / ψ 标注（attTags）。
// 先读 livePeak：图层每重建一拍（星动 / 改姿态 / 改挂点）就醒一次 —— 与读数行原先的依赖同一个节拍
const attR = computed(() => { void grd.livePeak.value; return isAtt.value && grd.attReadout ? grd.attReadout() : null })
// 三个标注没变就交回同一个对象：子组件 props 不变、不跟着每拍重渲染
const attTags = computed((prev) => {
  const t = attR.value && attR.value.tags
  if (!t) return null
  return prev && prev.roll === t.roll && prev.pitch === t.pitch && prev.yaw === t.yaw ? prev : t
})
const boreTip = computed(() => {
  const m = grd.antMeta(); if (!m) return ''
  // 峰值读数取【当前画面上】标出来的那个峰值点（grd.livePeak，两个视图各一份），与地图所见同源。
  // 不再用导入时烘的 meta.peak —— 那是标称指向下的落点，拖了指向就过时。
  // hit=false（峰值方向越过地平 / 没打到那层壳）→ 地表上根本没有这个点，只报 dB 不报坐标。
  // 该天线此刻没画出来（无实时读数）→ 退回天线自身的峰值 dB，同样不报坐标。
  const lp = grd.livePeak.value[isShell.value ? 'shell' : 'ground']
  const tail = lp
    ? ` · 峰值 ${fx(lp.db)} dB` + (lp.hit ? ` @ ${fx(lp.lon)},${fx(lp.lat)}` : '')
    : (Number.isFinite(+m.peakDb) ? ` · 峰值 ${fx(m.peakDb)} dB` : '')
  // 姿态 + 挂点：（律退过才有的状态）+ 视轴在星下天底系的 Az/El（与「本体固定」档同一口径）+ 钟向角 ψ（含「旋转 Rot」）
  // + 偏航导引此刻的本体偏航角（随时刻变的量，下拉里看不到）+ 视轴落点。Az/El/ψ 正是写给链路预算 / 主进程采样器的等效手动指向（attEquiv）
  if (isAtt.value) {
    const r = attR.value
    if (!r || !r.resolved) return '姿态无法解算，已回退至天底' + tail
    const fb = attLawText(r)
    const yaw = r.law === 'yawSteer' && Number.isFinite(r.bodyYaw) ? ` · 本体偏航 ${fx(r.bodyYaw, 2)}°` : ''
    return (fb ? fb + ' · ' : '') + `视轴 Az ${fx(r.az, 3)}° El ${fx(r.el, 3)}° · ψ ${fx(r.psi, 2)}°` + yaw
      + (r.lon != null ? ` · 指向 ${fx(r.lon)}°E, ${fx(r.lat)}°N` : ' · 视轴未与地表相交') + tail
  }
  if (isSatMode.value) {
    const off = st.boreType === 'satoff' ? ` · 偏置 ${fx(st.boreOffAz || 0)}°/${fx(st.boreOffEl || 0)}°` : ''
    return (st.boreSat ? (satResolved.value ? '指向 ' + (st.boreSatName || '目标卫星') : '目标卫星不可用，已指向天底') : '未选目标卫星') + off + tail
  }
  if (st.boreType === 'point') {
    return `指向空间点 ${fx(st.borePtLon == null ? m.satLon : st.borePtLon)}°E, ${fx(st.borePtLat || 0)}°N @ ${fx(st.borePtAlt || 0, 0)} km${tail}`
  }
  const g = grd.boreGround()
  return (g ? `指向 ${fx(g.lon)}°E, ${fx(g.lat)}°N` : '视轴未与地表相交') + `（星下点经度 ${m.satLon}°E）` + tail
})
</script>

<template>
  <template v-if="grd.antMeta() || (inInspector && isShell)">
    <div v-if="inInspector" ref="tabBar" class="antenna-tabs" role="tablist" aria-label="天线设置" data-sec="grd-set">
      <button v-for="(item, index) in tabs" :key="item.key" type="button" role="tab"
              :id="variant + '-tab-' + item.key" :aria-controls="variant + '-antenna-panel'" :aria-selected="tab === item.key"
              :disabled="!grd.antMeta() && item.key !== 'shells'" :tabindex="tab === item.key ? 0 : -1" @click="selectTab(item.key)" @keydown="tabKeys($event, index)">{{ item.label }}</button>
    </div>
    <div :class="{ 'antenna-tab-panel': inInspector, 'embedded-sections': !inInspector }" :id="inInspector ? variant + '-antenna-panel' : undefined"
         :role="inInspector ? 'tabpanel' : undefined" :aria-labelledby="inInspector ? variant + '-tab-' + tab : undefined">
    <slot v-if="tab === 'shells' && inInspector" name="shells" />
    <div v-if="showBeams || showLevels" class="sec">
      <template v-if="showBeams">
        <!-- 方向图（解析高斯天线独有，排在本天线设置带的第一小节）：树上建的就地改；波束合成产出的只读，回波束合成改 -->
        <!-- 口径照射记录（model:'aperture'，多馈源口径照射档产物）只能在天线仿真里改：这里不出 STK 参数行，无主时整节不出 -->
        <template v-if="section !== 'contours' && anRec && (anRec.model !== 'aperture' || anOwned)">
          <div class="sect" data-sec="grd-model"><span>方向图</span>
            <button type="button" v-if="anOwned" class="lnk" title="该天线由天线仿真生成，参数须在天线仿真中修改" @click.stop="emit('open-synth', anRec.owner.groupId)">在天线仿真中编辑</button>
          </div>
          <template v-if="anRec.model !== 'aperture' && !anOwned">
            <template v-for="(m, i) in anDrafts" :key="m.id || i">
              <div v-if="anDrafts.length > 1" class="gm-h" data-i18n-skip>{{ m.name || ('#' + (i + 1)) }}</div>
              <GaussModelFields :model="m" @update="(next) => onAnModel(i, next)" />
            </template>
            <div v-if="anErr" class="anerr">{{ anErr }}</div>
          </template>
          <template v-else-if="anRec.model !== 'aperture'">
            <template v-for="(m, i) in anRec.models" :key="m.id || i">
              <div v-if="anRec.models.length > 1" class="gm-h" data-i18n-skip>{{ m.name || ('#' + (i + 1)) }}</div>
              <GaussModelFields :model="m" readonly />
            </template>
          </template>
        </template>
        <template v-if="section !== 'design' && (grd.beamListOn() || (inInspector && !anRec && bCount > 0))">
          <div class="sect"><span>绘制波束 · {{ bCount }} 个</span></div>
          <input class="ci bq search-field" :value="grd.beamQuery.value" placeholder="搜索：波束名，或序号 1-62、1,3,5、1-10,20-30" @input="e => grd.setBeamQuery(e.target.value)" />
          <!-- 整行都是勾选热区，按住左键拖＝刷选（长按多选）；名字是纯文本，改名走行尾铅笔 / F2。
               复选框只当显示件（CSS 里 pointer-events:none），指针交互一律归行处理。 -->
          <div
            ref="bpEl" class="bplist" :class="{ painting: bPainting }" tabindex="0"
            title="单击切换选择，拖动批量选择，Shift 连选，Ctrl+A 全选，F2 重命名"
            @keydown="bKey"
          >
            <div class="brow ball" @mousedown="bAllDown">
              <input type="checkbox" :checked="bAllOn()" :indeterminate="bAnyOn() && !bAllOn()" />
              <span class="balln">{{ grd.beamQuery.value.trim() ? '(全选搜索结果)' : '(全选)' }}</span>
              <span class="bpk">{{ bOnCount }}/{{ bCount }}</span>
              <span class="bacts">
                <button type="button" v-if="bOnCount && bCount > 1" class="del ibtn sm danger" :title="`删除勾选的 ${bOnCount} 个波束（可重新导入原方向图文件恢复）`" @mousedown.stop @click.stop.prevent="grd.deleteCheckedBeams()"><Icon name="x" :size="12" /></button>
              </span>
            </div>
            <div
              v-for="(b, bi) in bRows" :key="b.seq"
              class="brow bitem" :class="{ on: beamOn(b.i), cur: bCur === bi, editing: editBeam === grd.active.value + '#' + b.i }"
              :title="`原始波束号 ${b.seq} · 峰值 ${b.peakDb.toFixed(1)} dB`"
              @mousedown="bDown($event, bi)"
            >
              <input type="checkbox" :checked="beamOn(b.i)" />
              <span class="bseq">{{ b.seq }}</span>
              <input
                v-if="editBeam === grd.active.value + '#' + b.i"
                ref="bnmEl" class="bnm-in" v-model="editBeamVal" spellcheck="false"
                @mousedown.stop @keydown="onNameKey" @blur="onNameBlur(b)"
              />
              <span v-else class="bnm" :title="b.label" data-i18n-skip>{{ b.label }}</span>
              <span v-if="bCount === 1" class="bpk">{{ b.peakDb.toFixed(1) }}</span>
              <span class="bacts">
                <button type="button" class="ibtn sm" title="重命名波束（地图标注同步用此名）· 快捷键 F2" @mousedown.stop @click.stop.prevent="startRenameBeam(b)"><Icon name="pencil" :size="12" /></button>
                <button type="button" v-if="bCount > 1" class="del ibtn sm danger" title="删除该波束（可重新导入原方向图文件恢复）" @mousedown.stop @click.stop.prevent="grd.deleteBeam(b.i)"><Icon name="x" :size="12" /></button>
              </span>
            </div>
            <div v-if="!bRows.length" class="empty">无匹配波束</div>
          </div>
        </template>
      </template>
      <template v-if="section !== 'design' && showLevels">
        <!-- 单波束解析天线：方向图小节之后直接接取值参数，补一个小标题隔开（多波束有 Beams To Plot 隔着） -->
        <div v-if="anRec && !grd.beamListOn()" class="sect"><span>电平计算</span></div>
        <div class="srow"><label>极化分量</label><select v-model="st.pol" title="P1 和 P2 为方向图中的两个极化分量，RSS 为两分量的功率合成"><option value="P1">第一分量（P1）</option><option value="P2">第二分量（P2）</option><option value="RSS">双极化合成（RSS）</option><option value="P1/P2">极化比 P1/P2</option><option value="P2/P1">极化比 P2/P1</option></select></div>
        <div class="srow"><label>电平基准</label>
          <span role="radiogroup" class="seg sm"><button type="button" role="radio" :aria-checked="!!(st.ctype === 'rel')" class="sg" :class="{ on: st.ctype === 'rel' }" @click="st.ctype = 'rel'">相对峰值</button><button type="button" role="radio" :aria-checked="!!(st.ctype === 'relInput')" class="sg" :class="{ on: st.ctype === 'relInput' }" @click="st.ctype = 'relInput'">自定参考</button><button type="button" role="radio" :aria-checked="!!(st.ctype === 'abs')" class="sg" :class="{ on: st.ctype === 'abs' }" @click="st.ctype = 'abs'">绝对值</button></span>
        </div>
        <div v-if="st.ctype === 'relInput'" class="srow sub"><label>参考电平</label><input class="ci" type="number" step="0.5" v-model.number="st.refDb" title="各级电平值均相对此参考电平" /><span class="u">dB</span></div>
        <label v-if="st.ctype !== 'abs'" class="chk2"><input type="checkbox" v-model="st.labelAbs" /><span title="地图标注绝对电平，电平表仍使用相对值">标注绝对电平</span></label>
        <div class="srow"><label>增益偏置</label><input class="ci" type="number" step="0.5" v-model.number="st.gainOffset" /><span class="u">dB</span></div>
        <div class="srow"><label>路径损耗</label><select v-model="st.pathLoss"><option value="none">无</option><option value="relative">相对衰减 (h/Rs)²</option><option value="absolute">功率通量密度</option></select><span class="u">{{ plSpan }}</span></div>
        <div class="srow"><label>插值倍数</label><input class="ci" type="number" min="1" max="10" step="1" v-model.lazy.number="st.whitDens" title="Whittaker 插值。设为 1 时使用原始网格，设为 N 时沿两个方向分别加密至 N 倍" /></div>

        <div class="sect"><span>等值线电平</span><button type="button" class="lnk contour-scheme-open" data-i18n-skip @click="schemeOpen = true">{{ schemeTitle }}</button></div>
        <ContourSchemeDialog v-if="schemeOpen" :grd="grd" @close="schemeOpen = false" />
        <div class="glv">
          <!-- 表头落在表内、用与数据行同一套列宽 —— 原来是一串靠右的「填充 · 线 · 值 · 绝对」，
               飘在表格右上角，压根不在它命名的那几列头上，两个色块也分不出谁是填充谁是线。 -->
          <div class="glvtb">
            <button type="button" class="ibtn sm" title="上移此级电平" @click="lvMove(-1)"><Icon name="arrow-up" :size="12" /></button>
            <button type="button" class="ibtn sm" title="下移此级电平" @click="lvMove(1)"><Icon name="arrow-down" :size="12" /></button>
            <button type="button" class="ibtn sm" title="在下方插入一级电平" @click="lvInsert()"><Icon name="plus" :size="12" /></button>
            <button type="button" class="ibtn sm" title="复制全部电平值到剪贴板" @click="lvCopy()"><Icon name="copy" :size="12" /></button>
            <button type="button" class="ibtn sm" title="从剪贴板粘贴电平值（空格 / 逗号 / 换行分隔）" @click="lvPaste()"><Icon name="clipboard" :size="12" /></button>
          </div>
          <div class="glvhd" aria-hidden="true"><span class="h-clr">填充</span><span class="h-clr" title="线色">线</span><span class="h-val">电平 (dB)</span><span class="h-nm">名称</span><span class="h-del"></span><span class="h-del"></span></div>
          <template v-for="(L, i) in st.levels" :key="i">
            <div class="glvrow" :class="{ cur: curLv === i }" @mousedown="curLv = i">
              <input class="lvclr" type="color" title="填充色" :value="lvHex(L.color)" @input="e => setLevelColor(i, e)" />
              <input class="lvclr" type="color" title="线色" :value="lvHex(L.lineColor)" @input="e => setLineColor(i, e)" />
              <input class="lvval" type="number" step="0.5" v-model.number.lazy="L.v" />
              <input class="lvabs lvname" :class="{ named: !!L.name }"
                :value="editLv === String(i) ? editLvVal : (L.name || lvDefaultText(L))"
                :title="L.name ? '自定义等值线标注，清空后显示电平值' : '自定义等值线标注，默认显示电平值'"
                @click.stop @focus="startRenameLv(i, L)" @input="e => inputRenameLv(i, e.target.value)"
                @keydown.enter="e => e.target.blur()" @blur="commitRenameLv(i)" />
              <button type="button" :aria-pressed="(hasSty(L)) ? 'true' : 'false'" class="ibtn sm" :class="{ on: hasSty(L) }" title="单独设置此级线型、线宽和填充不透明度，留空沿用全局设置" @click.stop="styLv = styLv === i ? -1 : i"><Icon name="sliders-horizontal" :size="12" /></button>
              <button type="button" class="del ibtn sm danger" title="删除此级电平" @click.stop="grd.removeLevel(i)"><Icon name="x" :size="12" /></button>
            </div>
            <div v-if="styLv === i" class="glvsty">
              <div class="srow"><label>线型</label>
                <select :value="L.dash || ''" @change="e => L.dash = e.target.value || null"><option v-for="d in LV_DASH" :key="d[0]" :value="d[0]">{{ d[1] }}</option></select>
              </div>
              <div class="srow"><label>线宽</label><input class="ci" type="number" step="0.1" min="0.1" max="8" placeholder="沿用全局" :value="L.width == null ? '' : L.width" @change="e => lvNum(L, 'width', e.target.value, 0.1, 8)" /></div>
              <div class="srow"><label>填充不透明度</label><input class="ci" type="number" step="0.05" min="0" max="1" placeholder="沿用全局" :value="L.fillAlpha == null ? '' : L.fillAlpha" @change="e => lvNum(L, 'fillAlpha', e.target.value, 0, 1)" /></div>
            </div>
          </template>
          <button type="button" class="glvadd" @click="grd.addLevel()"><Icon name="plus" :size="12" /> 添加电平</button>
        </div>
        <div class="glvgen" data-sec="电平生成">
          <div class="srow"><label>起始电平</label><input class="ci" type="number" step="0.5" v-model.number="gen.start" /><span class="u">dB</span></div>
          <div class="srow"><label>电平间隔</label><input class="ci" type="number" step="0.5" v-model.number="gen.step" /><span class="u">dB</span></div>
          <div class="srow"><label>电平级数</label><input class="ci" type="number" step="1" min="1" max="64" v-model.number="gen.count" /></div>
          <div class="srow"><label>配色</label>
            <select v-model="gen.scheme"><option v-for="n in SCHEME_NAMES" :key="n" :value="n">{{ n }}</option><option value="custom">自定义</option></select>
          </div>
          <button type="button" class="glvadd" title="根据起始电平、间隔和级数重新生成电平表" @click="lvGenerate()"><Icon name="refresh-cw" :size="12" /> 生成电平</button>
        </div>
        <div class="srow"><label>线宽</label><input class="rng" type="range" min="0.1" max="8" step="0.01" v-model.number="st.lineWidth" /><span class="u">{{ st.lineWidth.toFixed(2) }}</span></div>
        <div class="srow"><label>线型</label>
          <select v-model="st.lineStyle"><option value="solid">实线</option><option value="dash">虚线</option><option value="dot">点线</option><option value="dashdot">点划线</option></select>
          <button type="button" class="btn ghost sm" title="用当前线宽和线型覆盖各级单独设置" @click="grd.applyLineToAll()">应用到各级</button>
        </div>
        <div class="srow"><label>线条不透明度</label><input class="rng" type="range" min="0" max="1" step="0.01" v-model.number="st.lineAlpha" title="仅调整等值线的不透明度" /><span class="u">{{ fx(st.lineAlpha) }}</span></div>
      </template>
    </div>

    <template v-if="section !== 'design'">
    <div v-if="showStyle" class="sec">
      <label class="chk2"><input type="checkbox" v-model="st.fill" /><span>按电平分区填色（Fill Contours）</span></label>
      <label class="chk2"><input type="checkbox" v-model="st.line" /><span>显示等值线</span></label>
      <div class="srow sub"><label>填充不透明度</label><input class="rng" type="range" min="0" max="1" step="0.01" v-model.number="st.alpha" /><span class="u">{{ st.alpha.toFixed(2) }}</span></div>
    </div>

    <div v-if="showPointing" class="sec">
      <div v-if="!inInspector" class="sect acc" :class="{ open: isSecOpen('grd-bore') }" @click="toggleSec('grd-bore')" role="button" tabindex="0" :aria-expanded="isSecOpen('grd-bore') ? 'true' : 'false'" @keydown.enter.self.prevent="toggleSec('grd-bore')" @keydown.space.self.prevent="toggleSec('grd-bore')"><Icon name="chevron-down" class="disc" :class="{ shut: !isSecOpen('grd-bore') }" :size="12" /><span>天线视轴（Boresight）</span>
        <span class="lnk" :class="{ on: grd.dragBore.value, dis: isAtt }" :title="isAtt ? '视轴随卫星姿态和天线安装方向变化，无法手动拖动' : (isShell ? '在轨道壳层上拖动指向点。跟踪卫星时调整指向偏置' : '在地图上拖动波束以调整天线指向')" @click.stop="isAtt || grd.setDragBore(!grd.dragBore.value)"><Icon v-if="grd.dragBore.value" name="check" :size="12" /> 拖动波束</span>
      </div>
      <div v-else class="sect"><span>天线视轴（Boresight）</span>
        <button type="button" class="lnk" :disabled="isAtt" :aria-pressed="grd.dragBore.value" :class="{ on: grd.dragBore.value, dis: isAtt }" :title="isAtt ? '视轴随卫星姿态和天线安装方向变化，无法手动拖动' : (isShell ? '在轨道壳层上拖动指向点。跟踪卫星时调整指向偏置' : '在地图上拖动波束以调整天线指向')" @click.stop="isAtt || grd.setDragBore(!grd.dragBore.value)"><Icon v-if="grd.dragBore.value" name="check" :size="12" /> 拖动波束</button>
      </div>
      <template v-if="inInspector || isSecOpen('grd-bore')">
        <!-- 两大类：对地指向瞄地面/相对天底，对星指向瞄空间（目标星或空间定点，可指反天底）。
             同一份指向设置两视图共用，故两边下拉必须给全，缺项会让另一视图选出来的模式在这里显示空白。 -->
        <div class="srow"><label>指向来源</label>
          <div role="radiogroup" class="seg">
            <button type="button" role="radio" :aria-checked="!!(boreSrc === 'manual')" class="sg" :class="{ on: boreSrc === 'manual' }" title="按下面的指向模式手动给定" @click="boreSrc = 'manual'">手动</button>
            <button type="button" role="radio" :aria-checked="!!(boreSrc === 'att')" class="sg" :class="{ on: boreSrc === 'att' }" title="卫星姿态和天线安装方向共同决定视轴，切回手动时恢复原指向" @click="boreSrc = 'att'">跟随卫星姿态</button>
          </div>
        </div>
        <!-- ★ att 自成一支：下面手动那条 v-if / v-else-if / v-else 链整块包进 v-else，att 不会掉进末尾的 az/el 分支。
             顺序即运动链由外到内：本体姿态律（本星的，GrdAttitudeFields）→ 挂点（天线装在本体哪儿）→ 绕视轴转角（绕视轴） -->
        <template v-if="isAtt">
          <GrdAttitudeFields :grd="grd" :sat-search="satSearch" :axis-tags="attTags" />
          <div class="srow"><label>天线安装点</label>
            <select v-model="mountSel" title="默认使用模型中与本天线关联的挂点，未关联时沿卫星本体 +Z 轴指向">
              <option v-for="o in mountOpts" :key="o.id || '_def'" :value="o.id" data-i18n-skip>{{ o.name }}</option>
            </select>
            <button type="button" v-if="grd.bodyEditorOk && grd.bodyEditorOk()" class="ibtn sm" title="在模型工作台「卫星」页编辑挂点与姿态律" @click="grd.openBodyEditor()"><Icon name="external-link" :size="12" /></button>
          </div>
        </template>
        <template v-else>
        <div class="srow"><label>指向模式</label>
          <select v-model="boreMode">
            <optgroup :label="byLang('对地指向', 'Earth pointing')">
              <option value="target">跟踪地面目标</option>
              <option value="groundtrack">随星下点移动</option>
              <option value="fixed">本体固定（Az/El）</option>
              <option value="nadir">指向天底（Nadir）</option>
            </optgroup>
            <optgroup :label="byLang('空间目标指向', 'Space targets')">
              <option value="sat">跟踪目标卫星</option>
              <option value="satoff">带偏置跟踪卫星</option>
              <option value="point">指向空间点</option>
            </optgroup>
          </select>
        </div>
        <template v-if="st.boreType === 'geo'">
          <div class="srow"><label>经度</label><input class="ci" type="number" step="0.5" v-model.number="boreLon" /><span class="u">°E</span></div>
          <div class="srow"><label>纬度</label><input class="ci" type="number" step="0.5" v-model.number="boreLat" /><span class="u">°N</span></div>
        </template>
        <template v-else-if="st.boreType === 'point'">
          <div class="srow"><label>经度</label><input class="ci" type="number" step="0.5" v-model.number="st.borePtLon" /><span class="u">°E</span></div>
          <div class="srow"><label>纬度</label><input class="ci" type="number" step="0.5" v-model.number="st.borePtLat" /><span class="u">°N</span></div>
          <div class="srow"><label>高度</label><input class="ci" type="number" step="10" min="0" v-model.number="st.borePtAlt" title="指向点的轨道高度（地心球面 r = 6378.137 + 该值，与轨道壳层同口径）" /><span class="u">km</span></div>
        </template>
        <template v-else-if="isSatMode">
          <div class="srow"><label>目标卫星</label>
            <button v-if="focusBoreSat && satResolved" type="button" class="tgtnm lnk" title="聚焦" @click="focusBoreSat(st.boreSat)"><span data-i18n-skip>{{ st.boreSatName || st.boreSat }}</span></button>
            <span v-else class="tgtnm" :class="{ bad: st.boreSat && !satResolved }">{{ st.boreSatName || '未选择' }}</span>
            <button type="button" v-if="st.boreSat" class="del ibtn sm danger" title="清除目标卫星" @click="grd.setBoreSat(null, '')"><Icon name="x" :size="12" /></button>
          </div>
          <div class="srow"><input class="ci search-field" v-model="bq" placeholder="搜索目标卫星：卫星名 / NORAD / 星座 / 卫星组" /></div>
          <div v-if="bq.trim()" class="sres">
            <div v-if="bBusy" class="sres-e">搜索中…</div>
            <div v-else-if="!bcand.length" class="sres-e">无匹配卫星。</div>
            <template v-else>
              <div class="sres-list">
                <div v-for="e in bcand" :key="e.noradId || e.name" class="sitem" @click="pickBoreSat(e)">
                  <div class="nm" :title="e.name" data-i18n-skip>{{ e.name }}</div>
                  <div class="sub">{{ e.tag }}<template v-if="e.noradId && !e.syn"><template v-if="e.tag"> · </template>NORAD {{ e.noradId }}</template></div>
                </div>
              </div>
              <div class="sres-n">{{ bTotal > bcand.length ? `命中 ${bTotal} 颗 · 列出前 ${bcand.length}` : `${bTotal} 颗` }}</div>
            </template>
          </div>
          <template v-if="st.boreType === 'satoff'">
            <div class="srow"><label>方位偏置 Az</label><input class="ci" type="number" step="0.1" v-model.number="st.boreOffAz" /><span class="u">°</span></div>
            <div class="srow"><label>俯仰偏置 El</label><input class="ci" type="number" step="0.1" v-model.number="st.boreOffEl" /><span class="u">°</span></div>
          </template>
        </template>
        <template v-else>
          <div class="srow"><label>方位角 Az</label><input class="ci" type="number" step="0.5" v-model.number="st.boreAz" /><span class="u">°</span></div>
          <div class="srow"><label>俯仰角 El</label><input class="ci" type="number" step="0.5" v-model.number="st.boreEl" /><span class="u">°</span></div>
        </template>
        </template>
        <div class="srow"><label>绕视轴转角</label><input class="ci" type="number" step="1" v-model.number="st.yaw" /><span class="u">°</span></div>
        <div class="tip">{{ boreTip }}</div>
      </template>
    </div>

    <div v-if="showStyle" class="sec">
      <div class="sect acc" :class="{ open: isSecOpen('grd-disp', false) }" @click="toggleSec('grd-disp', false)" role="button" tabindex="0" :aria-expanded="isSecOpen('grd-disp', false) ? 'true' : 'false'" @keydown.enter.self.prevent="toggleSec('grd-disp', false)" @keydown.space.self.prevent="toggleSec('grd-disp', false)"><Icon name="chevron-down" class="disc" :class="{ shut: !isSecOpen('grd-disp', false) }" :size="12" /><span>显示选项</span><span class="editing" title="对所有选中天线生效">全局</span></div>
      <template v-if="isSecOpen('grd-disp', false)">
        <!-- 每项自带一枚色块（钉在行尾成一列）：色块是该项的从属参数，与字号/大小同进退——勾上才出现。
             ★ 必须放在 <label class="chk2"> 里面：取色框属于 interactive content，点它不会触发 label 的
               activation behavior（即不会误切勾选），而放到 label 外就得另起一层 flex 容器，行距那三条
               `.sec > * + *` 规则也跟着要改。 -->
        <label class="chk2"><input type="checkbox" v-model="st.fontBold" /><span title="波束名 / 峰值电平 / 数值标签共用">标签粗体</span></label>
        <label class="chk2"><input type="checkbox" v-model="st.showName" /><span>显示波束名</span><input v-if="st.showName" class="clr sw" type="color" v-model="st.nameColor" title="波束名颜色（对地与对星共用）" /></label>
        <div v-if="st.showName" class="srow sub"><label>字号</label><input class="rng" type="range" min="0.5" max="32" step="0.1" v-model.number="st.nameSize" /><span class="u">{{ fx(st.nameSize, 1) }}</span></div>
        <label class="chk2"><input type="checkbox" v-model="st.showBore" /><span title="峰值方向与地表或轨道壳层的交点">显示峰值点</span><input v-if="st.showBore" class="clr sw" type="color" v-model="st.boreColor" title="峰值点十字颜色（对地与对星共用）" /></label>
        <div v-if="st.showBore" class="srow sub"><label>大小</label><input class="rng" type="range" min="0.1" max="3" step="0.01" v-model.number="st.boreSize" /><span class="u">{{ fx(st.boreSize, 2) }}</span></div>
        <label class="chk2"><input type="checkbox" v-model="st.showRay" /><span title="从卫星沿天线方向图的参考方向（u = v = 0）绘制视轴">显示天线视轴</span><input v-if="st.showRay" class="clr sw" type="color" v-model="st.rayColor" title="视轴颜色（对地与对星共用）" /></label>
        <template v-if="st.showRay">
          <div class="srow sub"><label>线宽</label><input class="rng" type="range" min="0.1" max="6" step="0.01" v-model.number="st.rayWidth" /><span class="u">{{ fx(st.rayWidth, 2) }}</span></div>
          <div class="srow sub"><label>不透明度</label><input class="rng" type="range" min="0.05" max="1" step="0.01" v-model.number="st.rayOpacity" /><span class="u">{{ fx(st.rayOpacity) }}</span></div>
        </template>
        <label class="chk2"><input type="checkbox" v-model="st.showPeak" /><span title="峰值电平计入所选极化、增益偏置和路径损耗">显示峰值电平</span><input v-if="st.showPeak" class="clr sw" type="color" v-model="st.peakColor" title="峰值电平读数颜色（对地与对星共用）" /></label>
        <div v-if="st.showPeak" class="srow sub"><label>字号</label><input class="rng" type="range" min="0.5" max="30" step="0.1" v-model.number="st.peakSize" /><span class="u">{{ fx(st.peakSize, 1) }}</span></div>
        <label class="chk2"><input type="checkbox" v-model="st.showVal" /><span>显示等值线标注</span><input v-if="st.showVal" class="clr sw" type="color" v-model="st.valColor" title="等值线标注颜色（对地与对星共用）" /></label>
        <div v-if="st.showVal" class="srow sub"><label>字号</label><input class="rng" type="range" min="0.5" max="30" step="0.1" v-model.number="st.valSize" /><span class="u">{{ fx(st.valSize, 1) }}</span></div>
        <div v-if="st.showVal" class="srow sub"><label>标注方式</label><select v-model="st.labelMode" title="可在图上沿线拖动标注"><option value="single">单点标注</option><option value="interval">沿线等距标注</option></select></div>
        <div v-if="st.showVal && st.labelMode === 'interval'" class="srow sub"><label>标注间距</label><input class="ci" type="number" step="1" min="2" max="200" v-model.number="st.labelGap" title="标注间距以标签宽度为单位" /></div>
        <label v-if="st.showVal" class="chk2 sub"><input type="checkbox" v-model="st.labelWithName" /><span title="同时标注电平值和自定义名称">电平值与名称</span></label>
      </template>
    </div>
    </template>
    </div>
  </template>
</template>

<style scoped>
.embedded-sections { display: contents; }
.antenna-tabs { flex: none; display: flex; background: var(--surface); border-bottom: 1px solid var(--border); }
.antenna-tab-panel { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-gutter: stable; }
.antenna-tabs button { flex: 1 1 auto; min-width: 0; padding: 6px 3px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--text-muted); font: inherit; cursor: pointer; }
.antenna-tabs button:hover { background: var(--surface-2); color: var(--text); }
.antenna-tabs button[aria-selected="true"] { color: var(--accent-ui); border-bottom-color: currentColor; font-weight: 600; }
.antenna-tabs button:focus-visible { outline-offset: -3px; }

/* span / div 改成 <button> 后仍沿用本地外观的几类：先清 UA 内距与描边，外观由下方各自规则给 */
:where(button).glvadd, :where(button).lnk { margin: 0; padding: 0; border: 0; background: none; color: inherit; text-align: inherit; }
/* 与「对地覆盖分析」侧栏（ConstellationMap3D.vue）逐条同源：本组件在两个视图里各挂一次，
   宿主页的 scoped 样式进不来，故这里自带一份。改动请两处对照，别只改一边。 */
.sec { padding: 12px 16px; border-bottom: 1px solid var(--border); }
/* —— 竖向节奏：只有这三条 ——
   相邻两件之间恒 8px；小标题上方拉开 12、下方收紧 6。原来是各件各给单边 margin：
   .srow 只给下、.chk2 只给上 —— 两者相邻时中间那道缝谁也不出，实测 0px（勾选行与它的
   参数行、电平表与线宽行，四处），另有 6/9/16 三种杂值（9 还是内联写死的）。
   ★ 同一套行距共三份：本文件、SatCovPanel.vue、宿主页 ConstellationMap3D.vue。前两处的 .sec
   里只有这套通用行，故写成 `> * + *`；宿主页的 .sec 还装着波束合成 / 可见性分析那些自带间距的
   块（.bs-* / .vis-*），一刀切会把它们撑开，那份改成把同样的间距挂回 .srow/.sect/.chk2 各自的
   margin 上 —— 结果一致，写法不同。改这里请三处对照。 */
.sec > * + * { margin-top: 8px; }
.sec > * + .sect { margin-top: 12px; }
.sec > .sect + * { margin-top: 6px; }
/* ★ 换行 + 「标签列是下限不是定宽」的口径在 styles/controls.css 的 .srow 里，四份副本同改 */
.srow { --srow-lab: 70px; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
.srow label { color: var(--text-muted); min-width: var(--srow-lab); max-width: 100%; flex: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* ② 勾选行的从属参数（透明度属于「显示等值线」、字号属于「显示波束名」…）：缩进 19px，
   标签正好落在父行文字的起跑线上（复选框 13 + gap 6）；标签列同步由 70 收到 51 —— 两者相加
   仍是 70，故控件列一动不动，三列网格不破。 */
.srow.sub { --srow-lab: 51px; padding-left: 19px; }
.srow select, .srow .ci { flex: 1; min-width: 0; border: 1px solid var(--field-border); background-color: var(--field-bg); padding: 0 7px; font-size: var(--fs-3); outline: none; color: var(--text); }
/* 下拉框的可读下限：挤到装不下最长选项时整件掉到下一行，而不是裁掉选项名 */
.srow select { min-width: 116px; }
.srow .ci:disabled { background: var(--surface); color: var(--text-muted); cursor: not-allowed; border-style: dashed; }
/* ③ 读数列：钉宽 + 右对齐 + 等宽数字。原来 .u 宽度随文字走（dB / ° / 0.56 / 5 各不同），
   而滑杆是 flex:1 —— 读数宽一格滑杆就短一格，逐行长短不一。钉住之后所有滑杆等长。 */
.srow .u { flex: none; min-width: 34px; text-align: right; color: var(--text-muted); font-variant-numeric: tabular-nums; }
/* 标题 / 行尾动作层级（与宿主页 .sect 逐字同源）：标题墨色，行尾动作浅灰、悬停转墨加下划线，开着的动作转机位色 */
.sect { display: flex; align-items: center; color: var(--text); }
.sect.acc { cursor: pointer; user-select: none; gap: 5px; }
/* 展开箭头静止取最浅一档（同宿主页 .sect.acc .app-icon）；标题转墨后若随 .sect 继承，悬停反而变浅 */
.sect.acc .app-icon { flex: none; color: var(--text-faint); }
.sect .lnk { margin-left: auto; color: var(--text-muted); cursor: pointer; font-size: var(--fs-3); transition: color var(--dur-1) linear; }
.sect .lnk:hover { color: var(--text); text-decoration: underline; text-underline-offset: 2px; }
.sect .lnk.on { color: var(--accent-ui); font-weight: 600; text-decoration: none; }
/* 姿态 + 挂点档：拖拽波束不可用（视轴归姿态律），压到最浅一档、不给悬停反馈 */
.sect .lnk.dis, .sect .lnk.dis:hover { color: var(--text-faint); cursor: default; text-decoration: none; }
.sect.acc .lnk .app-icon { color: inherit; }
.sect .lnk ~ .lnk { margin-left: 12px; }
/* 可点标题整条是命中区：负外边距把悬停底色向两侧各伸 6px，外边距 + 内距净值仍是原 12 / 6，文字不动。
   本文件没有 .sect 基础外边距（靠 .sec > * + * 兄弟节奏），故按兄弟关系拆成四条 */
.sect.acc { margin-inline: -6px; padding: 3px 6px; border-radius: var(--r-box); transition: background-color var(--dur-1) linear; }
.sec > * + .sect.acc { margin-top: 9px; }
.sec > .sect.acc + * { margin-top: 3px; }
.sec > .sect.acc:first-child { margin-top: -3px; }
/* 收起时标题是 .sec 的最后一件：吃回底部 3px 内距，收起的分区不因这条色带变高 */
.sec > .sect.acc:last-child { margin-bottom: -3px; }
.sect.acc:hover { background: color-mix(in srgb, var(--text) 5%, transparent); }
.sect.acc:active { background: color-mix(in srgb, var(--text) 9%, transparent); transition-duration: 0s; }
/* 指在行尾动作上时整条不亮（点的是动作，不是展开）；须在 hover / active 之后 */
.sect.acc:has(.lnk:hover, .layersw:hover, .lnk:active, .layersw:active) { background: transparent; }
.sect.acc:hover > .app-icon.disc { color: var(--text-muted); }
.sect .editing { margin-left: auto; font-size: var(--fs-1); font-weight: 600; color: var(--accent); border: 1px solid color-mix(in srgb, var(--accent) 55%, transparent); border-radius: var(--r-ctl); padding: 1px 6px; }
.chk2 { display: flex; align-items: center; gap: 6px; cursor: pointer; }
/* 整行都是 label 命中区：指在文字上时复选框也给悬停反馈（同宿主页） */
.chk2:hover > input[type=checkbox]:not(:checked):not(:disabled) { border-color: var(--field-border-hover); }
.chk2:hover > input[type=checkbox]:checked:not(:disabled) { background: var(--accent-fill-hover); border-color: var(--accent-fill-hover); }
/* 勾选行行尾的色块：推到最右成一列。行文字长到要换行时它跟着掉行，不挤压文字。 */
.chk2 > .clr.sw { margin-left: auto; }
.empty { color: var(--text-faint); padding: 4px 0; }
/* 方向图节：多模型（波束合成产出）时逐块的小标题；参数非法的状态行 */
.gm-h { font-size: var(--fs-2); color: var(--text-muted); font-weight: 600; }
.anerr { font-size: var(--fs-2); color: var(--danger); }
.tip { color: var(--text-faint); font-size: var(--fs-2); line-height: 1.5; }
.rng { flex: 1; min-width: 0; }
.ci.bq { width: 100%; border: 1px solid var(--field-border); background: var(--field-bg); padding: 3px 6px; font-size: var(--fs-3); outline: none; color: var(--text); }
/* 行内图标钮走 .ibtn.sm；负外边距让 20px 命中框不撑高所在行 */
.bacts .ibtn, .glvrow .ibtn, .glvtb .ibtn { margin: -2px 0; }
.ibtn.del:hover:not(:disabled) { color: var(--danger); }
/* GRD 电平表 */
.glv { border: 1px solid var(--border); border-radius: var(--r-ctl); }
/* 电平表头：与 .glvrow 同一套列宽（20 / 20 / 66 / flex / 删除），内距对齐到各列输入框的文字起点 */
.glvhd { display: flex; align-items: center; gap: 5px; padding: 4px 6px 3px; border-bottom: 1px solid var(--border); color: var(--text-faint); font-size: var(--fs-1); white-space: nowrap; }
.glvhd > span { overflow: hidden; }
.glvhd .h-clr { flex: none; width: 20px; }
.glvhd .h-val { flex: none; width: 66px; padding-left: 7px; }
.glvhd .h-nm { flex: 1; min-width: 0; padding-left: 6px; }
.glvhd .h-del { flex: none; width: 13px; }
/* 电平表工具条（上移 / 下移 / 插入 / 复制 / 粘贴）：钉在表头之上，与表同宽 */
.glvtb { display: flex; align-items: center; gap: 2px; padding: 3px 4px; border-bottom: 1px solid var(--border); }
/* 当前行：工具条作用的那一档 */
.glvrow.cur { background: var(--surface-2); }
/* 行内样式编辑（线型 / 线宽 / 填充透明度）：缩进一档挂在该行之下 */
.glvsty { padding: 2px 6px 4px 22px; border-bottom: 1px solid var(--border); }
.glvsty .srow { padding: 2px 0; }
.glvsty .srow label { width: 72px; }
/* 电平生成器（起始 / 间隔 / 档数 / 配色） */
.glvgen { margin-top: 4px; border: 1px solid var(--border); border-radius: var(--r-ctl); }
.glvgen .srow { padding: 3px 6px; }
.glvgen .srow label { width: 56px; }
.glvrow { display: flex; align-items: center; gap: 5px; padding: 3px 6px; }
.glvrow + .glvrow { border-top: 1px solid var(--border); }
.glvrow .lvclr { width: 20px; height: 18px; }
.glvrow .lvval { width: 66px; flex: none; background: var(--field-bg); border: 1px solid var(--field-border); color: var(--text); font-size: var(--fs-3); padding: 2px 6px; font-family: var(--font-mono); }
.glvrow .lvabs { flex: 1; color: var(--text-faint); font-family: var(--font-mono); font-size: var(--fs-2); }
/* 电平灰色列改可编辑名：默认透明看似纯文字，hover/focus 现边框；有自定义名时字色转常规 */
.glvrow .lvname { min-width: 0; border: 1px solid transparent; background: transparent; padding: 2px 5px; border-radius: var(--r-ctl); outline: none; }
.glvrow .lvname:hover { border-color: var(--field-border-hover); }
.glvrow .lvname:focus { border-color: var(--accent-ui); background: var(--field-bg); color: var(--text); }
.glvrow .lvname.named { color: var(--text); }
.glvadd { display: block; width: 100%; padding: 4px 7px; text-align: center; color: var(--text-muted); cursor: pointer; font-size: var(--fs-3); border-top: 1px solid var(--border); }
.glvadd:hover { color: var(--accent); background: var(--wash-hover); }
/* Beams To Plot 多波束多选列表（SATSOFT 风格）：勾选＝要绘制。整行都是勾选热区，按住拖＝刷选。
   position:relative 是给 offsetTop 定基准的（拖刷按行的 offsetTop 二分查行，见脚本 bIdxAt）。 */
.bplist { position: relative; border: 1px solid var(--border); border-radius: var(--r-ctl); max-height: 300px; min-height: 48px; overflow-y: auto; resize: vertical; outline: none; }
.bplist:focus-visible { box-shadow: inset 0 0 0 1px var(--accent-ui); }
.brow { display: flex; align-items: center; gap: 6px; padding: 2px 7px; cursor: default; font-size: var(--fs-3); user-select: none; }
.brow + .brow { border-top: 1px solid var(--border); }
.brow:hover { background: var(--wash-hover); }
.brow.on { background: color-mix(in srgb, var(--accent-ui) 13%, transparent); }
.brow.on:hover { background: color-mix(in srgb, var(--accent-ui) 20%, transparent); }
.brow.cur { outline: 1px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: -1px; }
/* 复选框只当显示件：所有指针交互都归行 —— 否则原生勾选框自带的那次切换会与刷选各翻一遍、互相抵消 */
.brow input[type=checkbox] { pointer-events: none; }
.brow .bnm { flex: 1; min-width: 0; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 1px 4px; border: 1px solid transparent; }
.brow.on .bnm { color: var(--text); }
.brow .bnm-in { flex: 1; min-width: 0; border: 1px solid var(--accent-ui); background: var(--field-bg); color: var(--text); font-size: var(--fs-3); padding: 1px 4px; border-radius: var(--r-ctl); outline: none; }
/* 行上的 user-select:none 会继承进来，把「在名字里拖选一段文字」也一起禁掉 —— 编辑框里要放开 */
.brow .bnm-in { user-select: text; }
.brow .bseq { flex: none; min-width: 20px; text-align: right; color: var(--text-faint); font-family: var(--font-mono); font-size: var(--fs-2); }
.brow .bpk { flex: none; color: var(--text-faint); font-family: var(--font-mono); font-size: var(--fs-2); }
/* 行尾操作位：常占位不常显（悬停该行 / 该行正改名时才现身）—— 出现时不推动名字列，也不在
   94 行上铺一整列小×。刷选途中一律藏起来：光标正扫过一行行，图标跟着闪没有意义。 */
.bacts { flex: none; display: inline-flex; align-items: center; gap: 2px; visibility: hidden; }
.brow:hover .bacts, .brow.editing .bacts { visibility: visible; }
.bplist.painting .bacts { visibility: hidden; }
/* Excel 式「(全选)」主行：置顶 sticky、随列表滚动常驻；三态复选框（全/半/无） */
.brow.ball { position: sticky; top: 0; z-index: 1; background: var(--bg); border-bottom: 1px solid var(--border); }
.brow.ball + .brow { border-top: 0; }
.brow .balln { flex: 1; color: var(--text); font-weight: 600; }
/* 对星指向：目标星名与候选片 */
.tgtnm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); }
.tgtnm.bad { color: var(--warn); }
button.tgtnm { text-align: left; color: var(--accent-ui); cursor: pointer; font: inherit; }
button.tgtnm:hover { text-decoration: underline; }
/* 目标星搜索结果：与主界面搜索下拉（.search .panel/.item）、卫星组管理器同款——
   一行一颗、星名 + 「来源 · NORAD」副行、可滚动，底下一行命中读数。 */
.sres { border: 1px solid var(--border); background: var(--bg); }
.sres-list { max-height: 210px; overflow-y: auto; }
.sitem { padding: 4px 8px; border-bottom: 1px solid var(--border); cursor: pointer; }
.sitem:last-child { border-bottom: 0; }
.sitem:hover { background: color-mix(in srgb, var(--accent) 12%, transparent); }
.sitem .nm { font-size: var(--fs-3); color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sitem .sub { font-size: var(--fs-2); color: var(--text-faint); font-family: var(--font-mono); }
.sres-e { padding: 6px 8px; font-size: var(--fs-3); color: var(--text-faint); }
.sres-n { padding: 3px 8px; border-top: 1px solid var(--border); font-size: var(--fs-1); color: var(--text-faint); font-family: var(--font-mono); }
</style>
