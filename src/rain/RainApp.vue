<script setup>
// 大气传播分析 独立窗口 —— 通用，面向所有种类卫星（仰角驱动）。
// Excel 式批量计算（每行一算例，所选结果以只读列进表）+ 右侧单算例细致分析（交互式坐标系 + SatMaster 版详情），
// 表脚按表序预览选中行，右侧曲线和详情跟随活动算例。
// 计算在主进程 core.calculateRainAttenuation（复用 ITU-R 传播模型），本组件负责采集/展示/配置持久化。
import { stateInKm } from '../shared/altitudeUnits.js'
import { ref, reactive, shallowRef, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { askConfirm } from '../shared/ui/useConfirm.js'   // 确认框（全平台一份）
import ConfirmDialog from '../components/ConfirmDialog.vue'
import ActivationLock from '../components/ActivationLock.vue'
import StationGrid from '../linkbudget/StationGrid.vue'   // 通用表格组件（Regen 先例：直接复用）
import LbCapFoot from '../components/LbCapFoot.vue'
import { resultRowIndices } from '../shared/lbResultSelection.js'
import { loadOrder, saveOrder, makeDragOrder } from '../shared/lbResultOrder.js'
import { createPreviewJob } from '../shared/lbPreview.js'
import ConfigTree from '../components/ConfigTree.vue'
import Icon from '../components/Icon.vue'
import LbResourceIcon from '../components/LbResourceIcon.vue'
import RainPlot from './RainPlot.vue'
import resultFields from './resultFields.json'
import RainDiversity from './RainDiversity.vue'
import WinStatusBar from '../components/WinStatusBar.vue'
import ConfigTreeMenu from '../components/ConfigTreeMenu.vue'
import LbVersionsDialog from '../components/LbVersionsDialog.vue'
import { useConfigTree } from '../shared/useConfigTree.js'
import { useConfigAutosave } from '../shared/useConfigAutosave.js'
import { useConfigVersions } from '../shared/useConfigVersions.js'
import { useNotice } from '../shared/useNotice.js'
import { reportError } from '../shared/reportError.js'
import { rainFields, rainResultOptions, GRID_GROUPS, RESULT_FIELDS, RESULT_KEYS, DEFAULT_RESULT_KEYS, LEGACY_KEYS, POL_LABEL, defaultRow, effectiveRow, buildRainCase } from './rainParams.js'
import { stableStringify } from '../shared/configDirty.js'
import { fmtGeoSlot } from '../shared/orbitClass.js'   // 轨位 °E/°W 折算（西经不再写成负°E）
import { byLang, curLang } from '../shared/i18n/lang.js'
import { halfStr } from '../shared/num.js'
import { fillStationGeo, manualGeoValue } from '../shared/lbDefaultSite.js'

const api = (typeof window !== 'undefined' && window.api) ? window.api.rainAttenuation : null
const winApi = (typeof window !== 'undefined' && window.api) || null   // 配置库（store.*）走总桥

// —— 全局选项 ——
const orbitMode = ref('geo')        // 'geo'（输入 GEO 轨位算仰角）| 'ngso'（轨道三要素 → P.618-14 §8 等效仰角）
const direction = ref('down')       // 'down' | 'up'（G/T 衰减 / DND 为下行专属）
const rainModel = ref('auto')       // 'auto'（经纬度→ITU-R P.837 自动填 R₀.₀₁）| 'manual'（手填）
// 多站汇总开关（底栏）：一处控三件事 —— 表加「多站」列组、底栏出多站设置、右栏换成多站结果。
// 关掉即完全回到单算例形态（表不变宽、右栏是曲线+详情），故不需要「页签」这一层。
const divOn = ref(false)
// 首次默认简化输入。该显示偏好不写入算例配置，也不触发重算。
const SIMPLE_KEY = 'rain/simplifiedInput'
const simplifiedInput = ref((() => { try { return localStorage.getItem(SIMPLE_KEY) !== '0' } catch { return true } })())
watch(simplifiedInput, on => { try { localStorage.setItem(SIMPLE_KEY, on ? '1' : '0') } catch { /* 仅本次生效 */ } })
// 只读字段：自动降雨模型 → R₀.₀₁ 只读（结果列由 f.ro 恒只读，不必列在此）
const readonlyKeys = computed(() => (rainModel.value === 'auto' ? ['rainRate'] : []))
// —— 全局几何（一颗星 / 一个星座对全表地球站，不再逐行填）——
const geoSatLon = ref('130.5')                                        // GEO 定点轨位（°E）
const ngsoOrbit = reactive({ alt: '550', incl: '53', minEl: '10' })   // NGSO 近圆轨道三要素

// 行 → 引擎入参的公共 opts（几何从全局注入）
function caseOpts() {
  return {
    direction: direction.value, orbitMode: orbitMode.value, rainModel: rainModel.value,
    satLon: geoSatLon.value,
    orbitAltKm: ngsoOrbit.alt, inclDeg: ngsoOrbit.incl, minElevDeg: ngsoOrbit.minEl
  }
}

// —— 算例表（每行一个完整算例；_id 用 'c' 前缀避免与 StationGrid 内部 'r' 前缀冲突）——
let _cid = 1
function mkCase(over) { return { ...defaultRow(), ...(over || {}), _id: 'c' + (_cid++) } }
const cases = reactive([mkCase()])

// —— 计算结果 ——
// 按行 _id 存，不按数组下标：算例表可插行/删行/上下移动，下标一变，「results[i] 配 cases[i]」
// 的对应就整体串位（右侧详情张冠李戴、表内雨衰挂错行）。_id 随行走，增删改序都不会错配。
// 也不写回行对象（与链路预算结果列同口径）：不进撤销快照、不惊动存档/脏检/过期 watcher。
const resultById = shallowRef({})    // { 行_id: 主进程返回的纯对象结果（IPC 克隆安全）}
// 整表计算时留底的入参（按行 _id，与 resultById 同一轮写入）：已有快照的行只认这一份。
// 曾按「当前行 + 当前全局几何」现组——算完再改可用度 / 频率 / 轨位，曲线按新入参重画，
// 标记点（取自结果）却还是旧的那一个，一张图上两套输入。现在改了输入只亮「输入已变」，重算才换。
const paramsById = shallowRef({})    // { 行_id: buildRainCase 出参（纯数据）}
const computing = ref(false)
const selectedId = ref(cases[0]._id)  // 右侧「单算例分析」当前所分析的算例 _id
const selectedRowIds = shallowRef([])
const selectedIndices = computed(() => resultRowIndices(cases, selectedRowIds.value, selectedId.value))
const hasResults = computed(() => cases.some((c) => resultById.value[c._id]))
const previewById = shallowRef({})
const resultFor = (id) => resultById.value[id] || previewById.value[id]?.result

// 窗内提示（shared/useNotice：普通 4 s · 导出带「打开 · 在文件夹中显示」· 失败常驻）
const N = useNotice()
const { toast, toastFile } = N
// 主进程保存处理器回的实际写入路径（新字段 path / paths；兼容旧的 filePath）
const outPath = (r) => (r && (r.path || (Array.isArray(r.paths) && r.paths[0]) || r.filePath)) || ''
// 算例表「导入 / 导出 Excel」的回执（StationGrid emit xlsxDone）
function onGridXlsx(r) { if (!r) return; if (r.kind === 'export') { if (r.path) toastFile('已导出 Excel', r.path); else toast('已导出 Excel') } else toast(`已导入 ${r.rows || 0} 行`) }
const baseName = (p) => String(p || '').split(/[\\/]/).pop()

// —— 结果过期提示（与链路预算同口径）：出结果后任何计算输入再变化 → 亮「输入已变」提醒重算 ——
// 输入变化不自动重算整表，选区预览也不改动上次计算的结果。
const resultsStale = ref(false)
watch([geoSatLon, ngsoOrbit, rainModel, cases], () => { if (hasResults.value) resultsStale.value = true }, { deep: true })

// —— 城市选址 + 经纬度自动填（复用链路预算 link:* 通道）——
const cities = ref([])
async function citySearch(kw) { try { return (api && await api.searchCities(kw)) || [] } catch (e) { return [] } }
// 与链路预算共用自动值来源标记，保留显式海拔和手动模式的降雨率（包括零）。
function autoGeo(row, skip) {
  if (rainModel.value === 'auto') row.rainRate = ''
  return fillStationGeo({ linkBudget: api }, row, 'longitude', 'latitude', 'rainRate', 'altitude', skip)
}

function geoPlaceholder(row, field) {
  if (!field.auto || resultsStale.value) return null
  const value = resultById.value[row._id]?.[field.key]
  return Number.isFinite(value) ? String(value) : null
}

function setRainModel(mode) {
  if (mode === rainModel.value) return
  rainModel.value = mode
  for (const row of cases) {
    if (mode === 'auto') {
      if (row.rainRate !== row._geoAuto?.rainRate) row._manualRainRate = row.rainRate
      autoGeo(row, row._siteAltitude != null ? new Set(['altitude']) : undefined)
    } else if (row._manualRainRate != null) {
      manualGeoValue(row, 'rainRate')
      row.rainRate = row._manualRainRate
      delete row._manualRainRate
    }
  }
}

// —— 多站总可用度 ——
// 设置与「计算」按钮都在中间栏底部，与单算例共用一个按钮、一盏「输入已变」灯：
// 一次点击先算整表单算例，多站开关打开时再顺带算一遍系统聚合。
const divResult = shallowRef(null)
const divOpt = reactive({
  // inputMode: 'atten' 由可承受衰减反解可用度 | 'avail' 直接读表内「可用度」列
  assumption: 'independent', inputMode: 'atten', target: 'rainAtten', nMin: '', tSwMin: '', nSwPerYear: ''
})

// 结果列与核心读数共用一份视图设置。暂时不可用的指标保留勾选，换回原模式时恢复。
const caseGridRef = ref(null)
const colPickOpen = ref(false)
const resultOrder = ref(loadOrder('rain/resultOrder', RESULT_FIELDS))
const resultKeys = ref((() => {
  try {
    const saved = JSON.parse(localStorage.getItem('rain/resultCols') || 'null')
    const keys = Array.isArray(saved) ? RESULT_KEYS.filter(k => saved.includes(k)) : []
    if (keys.length) return keys
  } catch { /* 使用默认列 */ }
  return DEFAULT_RESULT_KEYS.slice()
})())
watch(resultOrder, order => saveOrder('rain/resultOrder', order))
watch(resultKeys, keys => saveOrder('rain/resultCols', keys))
const colDrag = reactive({ key: '' })
const colDragH = makeDragOrder({ state: colDrag, getOrder: () => resultOrder.value, setOrder: order => { resultOrder.value = order } })
onBeforeUnmount(colDragH.end)
const fieldOpts = computed(() => ({
  simplified: simplifiedInput.value, ngso: orbitMode.value === 'ngso', direction: direction.value,
  diversity: divOn.value, assumption: divOpt.assumption, byAvail: divOpt.inputMode === 'avail', target: divOpt.target
}))
const resultOptions = computed(() => rainResultOptions(fieldOpts.value)
  .sort((a, b) => resultOrder.value.indexOf(a.key) - resultOrder.value.indexOf(b.key)))
const selectedResults = computed(() => {
  const selected = resultOptions.value.filter(f => resultKeys.value.includes(f.key))
  return selected.length ? selected : resultOptions.value.filter(f => f.key === 'rainAtten')
})
const fields = computed(() => rainFields({ ...fieldOpts.value, results: selectedResults.value }))
// 右键隐藏、冻结列也会改变表格实际显示的列和顺序。
const displayedResults = computed(() => caseGridRef.value?.visFields?.map(v => v.f).filter(f => f.result) ?? selectedResults.value)
const displayedKeys = computed(() => displayedResults.value.map(f => f.key))
function toggleResultKey(key) {
  const keys = new Set([...resultKeys.value, ...displayedKeys.value])
  if (displayedKeys.value.includes(key)) keys.delete(key)
  else {
    keys.add(key)
    caseGridRef.value?.showColumns([key])
  }
  resultKeys.value = [...keys]
}
function resetResultCols() {
  resultKeys.value = DEFAULT_RESULT_KEYS.slice()
  resultOrder.value = RESULT_KEYS.slice()
  caseGridRef.value?.showColumns(RESULT_KEYS)
}
// 逐站反解结果按行 _id 存（与单算例结果同口径，不写回行对象、不串位）
const divByRow = shallowRef({})
// 底栏输入框收的是字符串，出 IPC 前统一归一（留空 = 不传，引擎按缺省处理，不编数）
const nOrUndef = (v) => { const n = parseFloat(halfStr(v)); return Number.isFinite(n) ? n : undefined }

async function computeDiversity(ids) {
  const payload = JSON.parse(JSON.stringify(cases.map((row) => buildRainCase(row, caseOpts()))))
  const plain = {
    inputMode: divOpt.inputMode, assumption: divOpt.assumption,
    target: divOpt.target,
    nMin: nOrUndef(divOpt.nMin),
    tSwMin: nOrUndef(divOpt.tSwMin),
    nSwPerYear: nOrUndef(divOpt.nSwPerYear)
  }
  const r = await api.solveMultiSite(payload, plain)
  divResult.value = r || null
  // 逐站反解回填到表内两个结果列
  const m = {}
  if (r && Array.isArray(r.sites)) {
    r.sites.forEach((s, i) => {
      const id = ids[i]; if (!id) return
      const q = s.solve
      m[id] = q && q.state !== 'err'
        ? { availSolved: q.annualAvailability ?? q.availability, outagePct: q.outagePct, downtimeH: q.downtimeYear, _state: q.state, extrapolated: q.extrapolated }
        : { availSolved: null, downtimeH: null, _state: 'err' }
    })
  }
  divByRow.value = m
  if (r && r.error) return '多站计算失败：' + r.message
  return ''
}
// 多站设置也算「计算输入」：改了要亮灯，否则灯说谎
watch(divOpt, () => { if (hasResults.value || divResult.value) resultsStale.value = true }, { deep: true })
// 关掉多站开关：结果与表内反解列一并清掉，免得留着一份对不上当前形态的旧数
watch(divOn, (on) => { if (!on) { divResult.value = null; divByRow.value = {} } })
// 多站开着却还没有多站结果（单算例算完才勾上的多站）：右栏多站页空着、导出会退回批量结果页——
// 与「输入已变」同一盏灯、同一个补算条件。按状态推出而不是勾的那一下置灯：再取消勾选，
// 单算例结果仍对应当前输入，灯随之熄
const divMissing = computed(() => divOn.value && !divResult.value)

// —— 表内结果列取值（StationGrid 计算列口径：{ 行_id: { 列key: 值 } }）——
// 同时供表脚使用。选区预览只参与显示，不计入整表计算快照。
const extraValues = computed(() => {
  const out = {}
  for (const row of cases) {
    const r = resultFor(row._id)
    const d = divByRow.value[row._id]
    if (!r && !d) continue
    const o = {}
    for (const { key, digits, diversity } of selectedResults.value) {
      const src = diversity ? d : r
      const value = src?.[key]
      o[key] = src?.error ? '✕' : Number.isFinite(value) ? value.toFixed(digits) : '—'
    }
    out[row._id] = o
  }
  return out
})
// 结果列着色：该算例算不出来时标红（保留数值着色与报错诊断，不出文字判定）。
// 多站那两列走各自的反解状态：钳到定义域端点的标警示色（越界只标色 + title，不禁用）。
function cellClassFn(f, row) {
  if (!f.ro) return null
  if (f.diversity) {
    const d = divByRow.value[row._id]
    if (!d) return null
    if (d._state === 'err') return 'st-bad'
    if (d.extrapolated || d._state === 'bounded' || d._state === 'below' || d._state === 'above' || d._state === 'flat') return 'st-warn'
    return null
  }
  const r = resultFor(row._id)
  return r?.error ? 'st-bad' : r?.extrapolated ? 'st-warn' : null
}

// —— 计算（批量，一次 IPC）——
// 返回是否按当前输入算完了整表（逐例算不出的 ✕ 也算算完）：导出前补算要据此决定导不导（见 exportExcel）
async function compute() {
  if (!api) { toast('计算需在桌面客户端中运行'); return false }
  if (!cases.length) { toast('暂无算例。'); return false }
  // 全局几何先行校验（缺了会让全表统一报错，不如一句话说清）
  const pf = (v) => parseFloat(halfStr(v))
  if (orbitMode.value === 'ngso') {
    if (!(pf(ngsoOrbit.alt) > 0) || !Number.isFinite(pf(ngsoOrbit.incl)) || !Number.isFinite(pf(ngsoOrbit.minEl))) {
      toast('轨道高度 / 倾角 / 最低仰角未填写。'); return false
    }
  } else if (!Number.isFinite(pf(geoSatLon.value))) {
    toast('GEO 轨位未填写。'); return false
  }
  computing.value = true
  try {
    const ids = cases.map((row) => row._id)          // 先固定本轮行序：await 期间用户可能又增删了行
    const payload = cases.map((row) => buildRainCase(row, caseOpts()))
    const out = await api.computeBatch(payload)
    const arr = Array.isArray(out) ? out : []
    const m = {}, pm = {}
    ids.forEach((id, i) => { if (arr[i]) { m[id] = arr[i]; pm[id] = payload[i] } })
    resultById.value = m
    paramsById.value = pm   // 入参与结果同一轮落定：右栏曲线 / 详情按它画（见 paramsById 头注）
    const errs = arr.filter((r) => r && r.error).length
    // 多站开关打开时，同一次点击顺带把系统聚合算了（一个按钮、一盏灯）
    let divMsg = ''
    if (divOn.value) {
      if (!api.solveMultiSite) divMsg = '多站计算需在桌面客户端中运行'
      else divMsg = await computeDiversity(ids)
    }
    resultsStale.value = false
    toast(divMsg || (errs ? `完成，${errs}/${ids.length} 个算例计算失败（见表内 ✕）`
      : `完成，共 ${ids.length} 个算例${divOn.value ? ' · 多站汇总已出' : ''}`))
    return true
  } catch (e) { reportError('计算失败', e); resultById.value = {}; paramsById.value = {}; return false }
  finally { computing.value = false }
}
// 方向切换：下行/上行影响 G/T 衰减列，已算过则自动重算（单击即定，不存在「打一半」的中间态）
watch(direction, () => { if (direction.value === 'up' && divOpt.target === 'dnd') divOpt.target = 'totalAtten'; if (hasResults.value) compute() })
// 轨道类型切换：几何口径变了，已算过则重算
watch(orbitMode, () => { if (hasResults.value) compute() })
// —— 选中算例 → 表脚读数 + 活动行详情、曲线 ——
// 选中项按 _id 跟随，行被删/被移动都不会跳到别的算例；行没了则退到首行。
watch(() => cases.map((c) => c._id).join(','), () => {
  if (!cases.length) { selectedId.value = null; return }
  if (!cases.some((c) => c._id === selectedId.value)) selectedId.value = cases[0]._id
})
function onRowFocus(i, id) { if (id) selectedId.value = id }
function onRowSelection(ids) {
  selectedRowIds.value = ids
  // Ctrl 取消一行时，rowFocus 会先报刚取消的行。右侧只跟随仍在选区内的算例。
  if (ids.length && !ids.includes(selectedId.value)) selectedId.value = ids[0]
}
function selectCase(id) {
  const index = cases.findIndex((row) => row._id === id)
  if (index < 0) return
  caseGridRef.value?.selectRowAt(index)
  onRowSelection([id])
}

// 只补选区内尚无整表结果的算例。临时预览与整表快照隔离，不能让导出误以为已算完整表。
const previewActive = computed(() => !!api?.computeBatch && selectedRowIds.value.length > 0)
const previewInputs = computed(() => {
  if (!previewActive.value || computing.value) return []
  const opts = caseOpts()
  return selectedIndices.value.flatMap((i) => {
    const row = cases[i]
    return resultById.value[row._id] ? [] : [{ id: row._id, spec: buildRainCase(row, opts) }]
  })
})
const preview = createPreviewJob({
  // NGSO 每站都要积分仰角分布，逐站让出主进程，换行时只需等当前站算完。
  delay: 150, sizes: () => orbitMode.value === 'ngso' ? [1] : [8, 24, 48],
  count: () => previewInputs.value.length,
  build(i) {
    const item = previewInputs.value[i]
    return previewById.value[item.id] ? null : item
  },
  async send(specs) {
    let out
    try { out = await api.computeBatch(specs) }
    catch (e) { out = { message: e?.message || String(e) } }
    return specs.map((params, i) => ({ params, result: out?.[i] || { error: true, message: out?.message } }))
  },
  // rain:computeBatch 没有中断通道，选区变化后由预览作业丢弃旧批次。
  cancel: () => {},
  apply(batch) {
    const next = { ...previewById.value }
    for (const { id, r } of batch) next[id] = r
    previewById.value = next
  }
})
watch(previewInputs, (inputs) => {
  // 扩选、缩选和移动行时保留入参未变的读数，避免重置当前曲线的坐标轴和读数点。
  const keep = {}
  for (const { id, spec } of inputs) {
    const prev = previewById.value[id]
    if (prev && Object.keys(spec).every((k) => spec[k] === prev.params[k])) keep[id] = prev
  }
  previewById.value = keep
  preview.schedule()
})
onBeforeUnmount(() => preview.dispose())

const selectedCase = computed(() => cases.find((c) => c._id === selectedId.value) || null)
const selectedResult = computed(() => selectedCase.value && resultFor(selectedId.value))
const selectedPreview = computed(() => previewById.value[selectedId.value])
// 曲线面板入参：取计算时留底的那一份（与表内结果、右栏详情同一套输入），再把算出的仰角回灌进去，
// 好让「仰角」轴能标出当前取值点（计算时被全局几何覆盖）
const selectedParams = computed(() => {
  const row = selectedCase.value
  const p = row ? paramsById.value[row._id] || selectedPreview.value?.params : null
  if (!p) return null
  const r = selectedResult.value
  const elevation = (r && !r.error && r.elevation != null && Number.isFinite(+r.elevation)) ? +r.elevation : undefined
  return { ...p, elevation, rainRate: r?.rainRate ?? p.rainRate, tau: r?.tau }
})
const caseName = (c, i) => (c && c.stationName) || ('算例 ' + (i + 1))
const selName = computed(() => caseName(selectedCase.value, cases.findIndex((c) => c._id === selectedId.value)))

const rowReadouts = computed(() => {
  if (!displayedResults.value.length || (!selectedRowIds.value.length && !hasResults.value)) return []
  return selectedIndices.value.map((i) => {
    const row = cases[i], rowId = row._id, r = resultFor(rowId)
    const name = (paramsById.value[rowId] || previewById.value[rowId]?.params)?.stationName || caseName(row, i)
    const items = !r || r.error ? [] : displayedResults.value.map(f => ({
      key: f.key, label: f.label, unit: f.unit, value: extraValues.value[rowId][f.key],
      tip: r.warning || f.tip || f.label, bad: f.diversity && divByRow.value[rowId]?._state === 'err'
    }))
    return { rowId, no: i + 1, name, items, loading: !r && previewActive.value,
      err: r?.error ? r.message || '该算例无法计算' : '' }
  })
})

// SatMaster 版详情三段
const detail = computed(() => {
  const r = selectedResult.value, row = selectedCase.value
  if (!r || r.error || !row) return null
  const f = (v, d = 2, u = '') => (v == null || !Number.isFinite(+v)) ? '—' : ((+v).toFixed(d) + (u ? ' ' + u : ''))
  // 可用度：小数位跟着不可用度的量级走。固定 3 位会把 99.99999 显示成 100.000 —— 多少个 9
  // 正是这一栏唯一的信息量，不能被四舍五入吃掉
  const fa = (v) => {
    if (v == null || !Number.isFinite(+v)) return '—'
    const a = +v, u = 100 - a
    if (!(u > 0)) return '100 %'
    const s = a.toFixed(9)
    return s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') + ' %'
  }
  // 停时：h / min / s 自适应（同 RainDiversity 的 yearly）。5 个 9 以上按小时读全是 0.00
  const fh = (v) => {
    if (v == null || !Number.isFinite(+v)) return '—'
    const h = +v
    if (h >= 1) return h.toFixed(2) + ' h'
    const m = h * 60
    return m >= 1 ? (m.toFixed(2) + ' min') : ((m * 60).toFixed(2) + ' s')
  }
  const down = r.direction === 'down'
  const s = r.s8
  const p = selectedParams.value || {}
  const L = byLang
  const formatted = ([key, zh, en, unit, digits, bold]) => {
    const v = key.split('.').reduce((o, k) => o?.[k], r)
    const value = unit === 'h' ? fh(v) : unit === '%' ? fa(v) : f(v, digits, unit)
    let title = null
    if (key === 'scintillation') {
      const status = r.propagation?.scint?.status
      title = status === 'total-only' ? L('式 (48) 外推，仅用于总大气衰减', 'Equation (48) extrapolated for total attenuation only')
        : status === 'sg3' ? 'ITU-R SG3 Rev8.3.0' : 'ITU-R P.618-14 §2.4'
    }
    if (key === 'dnd') title = s ? 'P.618 §8 · P[AT − AG(clear) + Δ(G/T) > DND]' : 'AT − AG(clear) + Δ(G/T)'
    if (key === 'totalAtten') title = 'ITU-R P.618-14 §2.5 (65)–(68)'
    if (r.extrapolated && ['rainAtten','totalAtten','dnd','scintillation'].includes(key))
      title = L('雨衰采用 Weibull 外推，闪烁取 0.001% 边界值', 'Weibull rain tail with scintillation held at 0.001%')
    if (key === 'rainXPD') title = 'ITU-R P.618-14 §4.1, §4.3 · 4–55 GHz · θ ≤ 60° · p ∈ {0.001, 0.01, 0.1, 1}%'
    return [L(zh, en), value, bold, title]
  }
  return {
    input: [
      ['地球站', p.stationName || '—'],
      ['纬度', f(r.lat, 5, '°')],
      ['经度', f(r.lon, 5, '°')],
      [L('海拔高度', 'Height above mean sea level'), f(r.altitude, 6, 'km')],
      ...(s ? [[L('轨道高度', 'Orbital altitude'), f(s.orbitAltKm, 3, 'km')], [L('轨道倾角', 'Orbital inclination'), f(s.inclDeg, 3, '°')]]
        : [['GEO 轨位', r.satLon != null ? (fmtGeoSlot(Number(r.satLon)) || f(r.satLon, 3, '°E')) : '—']]),
      ['频率', f(r.freq, 4, 'GHz')],
      ['极化', POL_LABEL[r.polDisplay] || POL_LABEL[r.pol] || r.pol],
      [L('极化倾角', 'Polarization tilt angle'), f(r.tau, 3, '°')],
      [L('天线口径', 'Antenna diameter'), f(r.diameter, 3, 'm')],
      [L('天线口径效率', 'Antenna aperture efficiency'), f(r.efficiency, 2, '%')],
      [L('降雨率 R₀.₀₁', 'Rain rate R₀.₀₁'), f(r.rainRate, 4, 'mm/h')],
      [s ? '可见期可用度' : '年可用度', fa(r.availability)],
      [s ? L('可见期超越概率','Exceedance while visible') : L('年超越概率', 'Annual exceedance probability'), fa(r.unavailPct)],
      ...(down ? [[L('晴空系统噪声温度', 'Clear-sky system noise temperature'), f(r.systemNoiseTemp, 2, 'K')],
        [L('接收馈线损耗', 'Receive feeder loss'), f(r.feederLoss, 3, 'dB')]] : []),
      ['链路方向', down ? '下行' : '上行']
    ],
    look: s ? [
      [L('最小工作仰角', 'Minimum operating elevation'), f(s.minElevDeg, 3, '°')],
      ['可达最高仰角', f(s.maxElevDeg, 3, '°')],
      ['卫星可见时间占比', f(s.visFrac * 100, 5, '%')],
      [L('可见期间传播可用度', 'Propagation availability during visibility'), fa(s.conditionalAvailability)],
      [L('全时段系统可用度', 'Overall system availability'), fa(s.systemAvailability)],
      [L('总大气衰减等效仰角', 'Equivalent elevation for total atmospheric attenuation'), f(r.elevation, 3, '°')],
      [L('最小仰角总大气衰减', 'Total atmospheric attenuation at minimum elevation'), f(s.attenAtMinElev, 3, 'dB')]
    ] : [
      ['仰角', f(r.elevation, 3, '°')],
      ['方位角', f(r.azimuth, 3, '°')],
      ['星地斜距', f(r.slantRange, 3, 'km')]
    ],
    prop: resultFields.main.filter(([key]) => down || !['gtDegradation', 'dnd'].includes(key)).map(formatted),
    model: resultFields.details.map(formatted)
  }
})

// —— Excel 导出 ——
async function exportExcel() {
  if (!api) { toast('导出需在桌面客户端中运行'); return }
  if (computing.value) return
  // 导出讲【当前输入】（口径同链路预算四窗的导出前补算）：输入已变或还没算过，先按当前输入算一遍；
  // 算不成就不导 —— 文件里不许是新参数配旧雨衰值。原因 compute 已就地提示。
  // 多站开着却还没有多站结果（divMissing）同样先补算——不补，导出的就是批量结果页而非多站页
  if (resultsStale.value || !hasResults.value || divMissing.value) {
    if (!(await compute()) || !hasResults.value) return
  }
  try {
    const pf = (v) => { const x = parseFloat(halfStr(v)); return Number.isFinite(x) ? x : null }
    const divOut = (divOn.value && divResult.value && !divResult.value.error) ? JSON.parse(JSON.stringify(divResult.value)) : null
    const payload = {
      lang: curLang(),     // 导出文件的表头 / 表题 / 表注跟界面语言（report.buildRainAttenuationExcel）
      defaultName: divOut ? byLang('多站总可用度.xlsx', 'Multi-site Availability.xlsx') : byLang('大气传播分析结果.xlsx', 'Atmospheric Propagation Analysis Results.xlsx'),
      orbitMode: orbitMode.value,
      direction: direction.value,
      rainModel: rainModel.value,
      // 全局几何（进副标题；几何列已不逐行进表）
      geom: orbitMode.value === 'ngso'
        ? { orbitAltKm: pf(ngsoOrbit.alt), inclDeg: pf(ngsoOrbit.incl), minElevDeg: pf(ngsoOrbit.minEl) }
        : { satLon: pf(geoSatLon.value) },
      rows: cases.map(effectiveRow),
      // 报表按下标把 rows[i] 与 results[i] 配对 → 这里按当前行序摊平（未算出的行留 null 占位，不串位）
      results: JSON.parse(JSON.stringify(cases.map((c) => resultById.value[c._id] || null))),
      // 多站汇总打开且已算出 → 汇总页同步进导出（「多站汇总」sheet 替代批量结果页，三线表模板版式）
      div: divOut
    }
    const r = await api.exportExcel(payload)
    if (r && r.ok) { const fp = outPath(r); toastFile('已导出：' + baseName(fp), fp) }
    else if (r && !r.canceled) reportError('导出失败', r.error || '未知错误')
  } catch (e) { reportError('导出失败', e) }
}

// ========================= 配置持久化（与链路预算四窗同口径：配置树 + 自动保存 + 历史版本）=========================
// 2026-10-15 起取消「保存 / 另存」按钮与「是否保存」三选一：工作区恒对应配置列表里的一份配置，改动约 1 s 后写回
// （shared/useConfigAutosave.js），后悔药是历史版本（shared/useConfigVersions.js + LbVersionsDialog）。
// 树的增删改移 / 剪贴板 / 右键 / 键盘全在 shared/useConfigTree.js；这里只留本窗的场景序列化。
const STATE_KEY = 'rain/last'      // 只记「上次打开的是哪一份」；v1.5.1 及以前这里存的是整份场景（见 onMounted 的迁移）

const DROP_KEYS = new Set([...RESULT_KEYS, ...LEGACY_KEYS])
function serializeState() {
  // 剥离 _id、结果字段（不入存档，载入后待重算）与历史遗留列（几何已上提为全局、派生量已收进详情）
  const strip = (r) => { const o = {}; for (const k in r) if (k !== '_id' && !DROP_KEYS.has(k)) o[k] = r[k]; return o }
  return {
    orbitType: 'RAIN', altitudeUnit: 'km',
    orbitMode: orbitMode.value, direction: direction.value, rainModel: rainModel.value,
    satLon: geoSatLon.value,
    orbit: { alt: ngsoOrbit.alt, incl: ngsoOrbit.incl, minEl: ngsoOrbit.minEl },
    // 多站汇总的开关与设置随档走（结果不入档，载入后待重算）
    div: { on: divOn.value, inputMode: divOpt.inputMode, assumption: divOpt.assumption, target: divOpt.target, nMin: divOpt.nMin, tSwMin: divOpt.tSwMin, nSwPerYear: divOpt.nSwPerYear },
    // 浅拷贝仍会带上 _geoAuto 等嵌套的 Vue Proxy。存档和历史版本都需要独立、可跨 IPC 的快照。
    cases: JSON.parse(JSON.stringify(cases.map(strip))),
    // 存档里仍按下标记（_id 是会话内的临时键，不入档）
    selectedIdx: Math.max(0, cases.findIndex((c) => c._id === selectedId.value))
  }
}
// 旧存档迁移：几何列曾逐行进表（satLon / orbitAltitude / orbitInclination / minElevation），
// 现为全局参数 → 取首行值上提；行内所有已移除的键统一清除（见 rainParams.LEGACY_KEYS）。
function applyState(st) {
  st = stateInKm(st)
  if (!st || typeof st !== 'object') return
  // 换了一份内容：表格撤销栈里存的是上一份的行，不清的话一按撤销就把它整张灌进当前配置（表格不随配置重建）
  if (caseGridRef.value) caseGridRef.value.clearHistory()
  selectedRowIds.value = []
  previewById.value = {}
  if (st.orbitMode) orbitMode.value = st.orbitMode
  if (st.direction) direction.value = st.direction
  if (st.rainModel) rainModel.value = st.rainModel
  const first = (Array.isArray(st.cases) && st.cases[0]) || {}
  if (st.satLon != null && st.satLon !== '') geoSatLon.value = String(st.satLon)
  else if (first.satLon != null && first.satLon !== '') geoSatLon.value = String(first.satLon)
  if (st.orbit && typeof st.orbit === 'object') {
    if (st.orbit.alt != null) ngsoOrbit.alt = String(st.orbit.alt)
    if (st.orbit.incl != null) ngsoOrbit.incl = String(st.orbit.incl)
    if (st.orbit.minEl != null) ngsoOrbit.minEl = String(st.orbit.minEl)
  } else {
    if (first.orbitAltitude != null && first.orbitAltitude !== '') ngsoOrbit.alt = String(first.orbitAltitude)
    if (first.orbitInclination != null && first.orbitInclination !== '') ngsoOrbit.incl = String(first.orbitInclination)
    if (first.minElevation != null && first.minElevation !== '') ngsoOrbit.minEl = String(first.minElevation)
  }
  if (Array.isArray(st.cases) && st.cases.length) {
    cases.splice(0, cases.length, ...st.cases.map((r) => {
      const row = { ...defaultRow(), ...r, _id: 'c' + (_cid++) }
      if (rainModel.value === 'auto' && row._geoAuto?.rainRate !== row.rainRate) row.rainRate = ''
      if (String(row.polarization || '').toUpperCase() === 'C') row.polarization = 'RHCP'   // 旧存档圆极化 C → RHCP
      for (const k of DROP_KEYS) delete row[k]   // 历史遗留列 + 旧版曾写进行里的结果值（现为计算列）
      return row
    }))
  }
  // 多站汇总的开关与设置（旧存档无 div 字段 → 回到默认关闭，不沿用上一份配置的选择）
  const dv = (st.div && typeof st.div === 'object') ? st.div : {}
  divOn.value = !!dv.on
  divOpt.assumption = dv.assumption === 'p618' ? 'p618' : 'independent'
  divOpt.inputMode = dv.inputMode === 'avail' ? 'avail' : 'atten'
  divOpt.target = (dv.target === 'totalAtten' || dv.target === 'dnd') ? dv.target : 'rainAtten'
  if (direction.value === 'up' && divOpt.target === 'dnd') divOpt.target = 'totalAtten'
  divOpt.nMin = dv.nMin != null ? String(dv.nMin) : ''
  divOpt.tSwMin = dv.tSwMin != null ? String(dv.tSwMin) : ''
  divOpt.nSwPerYear = dv.nSwPerYear != null ? String(dv.nSwPerYear) : ''
  const si = (st.selectedIdx != null) ? Math.min(st.selectedIdx, Math.max(0, cases.length - 1)) : 0
  selectedId.value = cases[si] ? cases[si]._id : (cases[0] ? cases[0]._id : null)
  caseGridRef.value?.selectRowAt(cases[si] ? si : 0, { active: false })
  resultById.value = {}       // 载入配置后清空旧结果，待重新计算
  paramsById.value = {}       // 留底入参随结果一起清
  divResult.value = null      // 多站结果同样不跨配置存活
  divByRow.value = {}
  resultsStale.value = false
}
function blankState() { return { orbitType: 'RAIN', altitudeUnit: 'km', orbitMode: 'geo', direction: 'down', rainModel: 'auto', satLon: '130.5', orbit: { alt: '550', incl: '53', minEl: '10' }, div: { on: false, assumption: 'independent', inputMode: 'atten', target: 'rainAtten', nMin: '', tSwMin: '', nSwPerYear: '' }, cases: [defaultRow()], selectedIdx: 0 } }

// 指纹（只取内容，不含 selectedIdx 视图态）→ 自动保存据此判断要不要写盘（全局几何与多站设置属内容，计入）
function fingerprintOf(s) { return stableStringify({ orbitMode: s.orbitMode, direction: s.direction, rainModel: s.rainModel, satLon: s.satLon, orbit: s.orbit, div: s.div, cases: s.cases }) }
// 出厂空白的内容指纹（与 serializeState 同一口径：行按 applyState 补齐默认列、去掉结果 / 遗留列）
function blankFingerprint() {
  const b = blankState()
  return fingerprintOf({ ...b, cases: b.cases.map((r) => { const o = { ...defaultRow(), ...r }; for (const k of DROP_KEYS) delete o[k]; return o }) })
}
// 自动名与版本摘要共用首站和算例数。
function defaultCfgName() { return cfgLabelOf({ cases }) }
function cfgLabelOf(st) {
  const cs = (st && Array.isArray(st.cases)) ? st.cases : []
  return (cs[0]?.stationName ? cs[0].stationName + ' ' : '') + byLang(`大气传播分析 ${cs.length} 例`, `${cs.length} Atmospheric Propagation Case${cs.length === 1 ? '' : 's'}`)
}

const cfgTree = useConfigTree({
  ns: 'rain', orbitType: 'RAIN', api: winApi, storageKey: 'rain/expandedFolders',
  toast, blankState, serializeState, applyState, setBaseline, guardedLeave, askConfirm, defaultCfgName,
  autosave: true, onNameAuto: (id) => { if (id === activeId.value) autosave.flush() }
})
const {
  configs, activeId, focusId, expandedFolders, editing, cfgClip, ctxMenu,
  loadConfigs, uniqueCfgName, activeName, ensureActive, duplicateItem,
  toggleFolder, expandAll, collapseAll,
  addFolder, addBlankConfig, onDeleteItem, onMove, moveToRoot,
  startRename, commitRename, cancelRename, selectConfig,
  copyItem, cutItem, pasteConfig, ctxItem, ctxIsFolder, openCtx, closeCtx, onCfgKey
} = cfgTree
const autosave = useConfigAutosave({
  ns: 'rain', api: winApi, activeId, itemById: cfgTree.itemById, serialize: serializeState, fingerprint: fingerprintOf,
  autoName: defaultCfgName, uniqueName: uniqueCfgName, summarize: (st) => ({ label: cfgLabelOf(st) }), toast
})
const { error: saveError } = autosave
let stopAutosaveListen = null
onBeforeUnmount(() => { if (stopAutosaveListen) stopAutosaveListen(); autosave.dispose() })
const { verDlg, openVersions, restoreVersion, duplicateVersion } = useConfigVersions({
  ns: 'rain', api: winApi, tree: cfgTree, autosave, applyState,
  summarize: (st) => ({ label: cfgLabelOf(st) }), fingerprint: fingerprintOf, toast
})
// 场景一变就交给自动保存（防抖写回当前配置）；「上次打开的是哪一份」随 activeId 记一笔
watch([orbitMode, direction, rainModel, geoSatLon, ngsoOrbit, cases, divOn, divOpt], () => autosave.touch(), { deep: true })
watch(activeId, (id) => { try { localStorage.setItem(STATE_KEY, JSON.stringify({ activeId: id || null })) } catch (e) { /* 配额满等忽略 */ } })
// 一份配置刚载入工作区：以当前内容为已落盘基线（useConfigTree 在载入 / 新建后调）
function setBaseline() { autosave.attach() }
// 离开当前配置（切换 / 新建 / 副本）前：把没落盘的改动写进去；写不进去才问一句
async function guardedLeave() {
  if (await autosave.flush()) return true
  return await askConfirm(`「${activeName()}」的改动未能写入磁盘（${saveError.value}）。仍要离开？`)
}

// —— 左侧栏：配置列表（可拖宽 / 可收起；功能区「配置列表」与栏头 × 互为一对）——
const SIDE_KEY = 'rain/sideView'
const sideView = ref((() => { try { const v = localStorage.getItem(SIDE_KEY); return (v === 'configs' || v === '') ? v : 'configs' } catch (e) { return 'configs' } })())
watch(sideView, (v) => { try { localStorage.setItem(SIDE_KEY, v) } catch (e) { /* ignore */ } })
function toggleSide(v) { sideView.value = sideView.value === v ? '' : v }
const CFG_W_MIN = 180, CFG_W_MAX = 520
const configsWidth = ref((() => { try { const n = Number(localStorage.getItem('rain/configsWidth')); return Math.min(CFG_W_MAX, Math.max(CFG_W_MIN, Number.isFinite(n) && n > 0 ? n : 220)) } catch (e) { return 220 } })())
const sideResizing = ref(false)
function startResize(e) {
  const startX = e.clientX, startW = configsWidth.value
  sideResizing.value = true; document.documentElement.classList.add('ui-col-resize')
  const move = (ev) => { configsWidth.value = Math.min(CFG_W_MAX, Math.max(CFG_W_MIN, startW + ev.clientX - startX)) }
  const up = () => {
    sideResizing.value = false; document.documentElement.classList.remove('ui-col-resize')
    window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up)
    try { localStorage.setItem('rain/configsWidth', String(configsWidth.value)) } catch (e2) { /* ignore */ }
  }
  window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
}
// Ctrl+Enter = 计算（全部计算窗同一个键）
function onGlobalKey(e) {
  if (e.key === 'Escape' && colPickOpen.value) {
    colDragH.end()
    colPickOpen.value = false
    return
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing && !computing.value) { e.preventDefault(); compute() }
}
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKey))

// —— 主窗口带上下文打开（地图右键 / 卫星信息栏「分析 ▸ 大气传播分析」）——
// 几何是全局参数（一份配置一颗星 / 一个星座）：带来的星与当前几何不同 → 新建一份配置承接（当前配置的改动先落盘），
// 原配置不动；相同或没带星 → 只追加算例。GSO 星填定点轨位，非 GSO 星填近圆轨道高度 / 倾角
// （主窗口那一拍的值）。站址追加成算例并联动 autoGeo 补降雨 / 海拔；新建配置里那条出厂默认算例由站址顶替。
const _ctxQueue = []
let _ctxReady = false, _ctxChain = Promise.resolve()
function onToolContext(c) { if (!_ctxReady) { _ctxQueue.push(c); return } _ctxChain = _ctxChain.then(() => applyToolContext(c)).catch((e) => { reportError('载入地图带入的对象', e) }) }
function flushToolContext() { _ctxReady = true; for (const c of _ctxQueue.splice(0)) onToolContext(c) }
function isCurGeom(s) {
  if (s.geo) return orbitMode.value === 'geo' && s.slotLon != null && Math.abs(parseFloat(geoSatLon.value) - s.slotLon) < 0.05
  return orbitMode.value === 'ngso' && s.altKm != null && s.inclDeg != null &&
    Math.abs(parseFloat(ngsoOrbit.alt) - s.altKm) < 1 && Math.abs(parseFloat(ngsoOrbit.incl) - s.inclDeg) < 0.1
}
async function applyToolContext(c) {
  if (!c) return
  const s0 = c.sat, sites = c.sites || []
  // 带来的星取不到几何（导入星历表太短 / 坏表等，发送端给 geo=false 且高度 / 倾角为空）：不换几何、不新建配置，
  // 站照常追加到当前配置，只如实报一句——不能拿出厂 550 km / 53° 顶替还说「已载入」
  const geomOk = !!s0 && (s0.geo ? s0.slotLon != null : (s0.altKm != null && s0.inclDeg != null))
  const s = geomOk ? s0 : null, noGeo = !!s0 && !geomOk
  let fresh = false
  if (s && !isCurGeom(s)) {
    // 带来的星与当前几何不同：另建一份配置承接（当前配置的改动先落盘），原配置不动；
    // 新配置的名字随内容（自动命名），带来的几何 / 站直接写进它
    const st = blankState()
    if (s.geo) { st.orbitMode = 'geo'; if (s.slotLon != null) st.satLon = String(s.slotLon) }
    else {
      st.orbitMode = 'ngso'
      if (s.altKm != null) st.orbit.alt = String(s.altKm)
      if (s.inclDeg != null) st.orbit.incl = String(s.inclDeg)
    }
    const n = await cfgTree.createAndOpen({ state: st, nameAuto: true })
    if (!n) return
    fresh = true
  }
  if (sites.length) {
    const rows = sites.map((x) => {
      const row = mkCase({ stationName: x.name || '', longitude: String(x.lon), latitude: String(x.lat) })
      if (Number.isFinite(x.altM)) row._siteAltitude = row.altitude = String(x.altM / 1000)
      return row
    })
    const at = fresh ? 0 : cases.length
    cases.splice(at, fresh ? cases.length : 0, ...rows)
    const fills = []
    for (let i = at; i < at + rows.length; i++) fills.push(autoGeo(cases[i], cases[i]._siteAltitude != null ? new Set(['altitude']) : undefined))   // 取回响应式代理：异步回填才触发重绘
    // 等海拔 / 降雨率回填落定再往下走（autoGeo 自带 try/catch、从不 reject，取不到就原样留着）；回填值随后由自动保存落盘
    await Promise.all(fills)
  }
  const who = s0 ? (s0.name || '') : ''
  const noGeoTip = noGeo ? byLang(`未取到卫星几何：${who}`, `No satellite geometry: ${who}`) : ''
  toast((sites.length
    ? (noGeoTip ? noGeoTip + byLang('；', '; ') : '') + byLang(`已添加 ${sites.length} 个算例${who && !noGeo ? '（' + who + '）' : ''}`, `Added ${sites.length} case${sites.length === 1 ? '' : 's'}${who && !noGeo ? ' (' + who + ')' : ''}`)
    : (noGeoTip || byLang(`已载入卫星几何：${who}`, `Satellite geometry loaded: ${who}`))))
}
const _stopCtx = (typeof window !== 'undefined' && window.api && window.api.tools) ? window.api.tools.onContext(onToolContext) : null
onBeforeUnmount(() => { if (_stopCtx) _stopCtx() })

onMounted(async () => {
  try { cities.value = (api && await api.cities()) || [] } catch (e) { cities.value = [] }
  await loadConfigs()
  // 打开上次那份配置；它没了就开树上第一份，一份都没有就新建一份空白配置（工作区恒对应一份配置）。
  // 迁移：v1.5.1 及以前「上次会话」存的是整份场景（含没点保存的改动）——
  //   · 对应的配置还在：把那份改动接上，随即由自动保存写盘（写盘前先给它留一档「打开时」）；
  //   · 不属于任何配置、又不是出厂空白（旧版允许不存配置直接用）：存成一份新配置，免得升级后丢了。
  let last = null
  try { last = JSON.parse(localStorage.getItem(STATE_KEY) || 'null') } catch (e) { last = null }
  const hasScene = !!(last && Array.isArray(last.cases))
  if (hasScene && !last.activeId && fingerprintOf(last) !== blankFingerprint()) await cfgTree.createAndOpen({ state: last, nameAuto: true })
  await ensureActive(last && last.activeId)
  if (hasScene && last.activeId && last.activeId === activeId.value) { applyState(last); autosave.touch() }
  try { localStorage.setItem(STATE_KEY, JSON.stringify({ activeId: activeId.value || null })) } catch (e) { /* 配额满等忽略 */ }
  // 关窗：把挂起的写盘冲掉即放行；只有写不进磁盘时才问一句
  api?.onCloseRequested?.(async () => {
    const ok = await autosave.flush()
    if (!ok && !(await askConfirm(`「${activeName()}」的改动未能写入磁盘（${saveError.value}）。仍要关闭窗口？`))) return
    api.confirmClose()
  })
  stopAutosaveListen = autosave.listen()   // 窗口失焦 / 页面隐藏时立即写盘
  window.addEventListener('keydown', onGlobalKey)
  flushToolContext()   // 配置已载入：处理开窗时随窗带来的主窗口上下文
})
</script>

<template>
  <div class="lb-shell">
    <ActivationLock />
    <!-- 配置右键菜单（各工作台共用一份，条目与快捷键一致） -->
    <ConfigTreeMenu
      :menu="ctxMenu" :item="ctxItem" :is-folder="ctxIsFolder" :clip="cfgClip" :has-api="!!winApi" autosave
      @close="closeCtx" @rename="startRename" @new-folder="addFolder" @new-config="addBlankConfig"
      @cut="cutItem" @copy="copyItem" @paste="pasteConfig" @move-root="moveToRoot"
      @delete="onDeleteItem" @expand-all="expandAll" @collapse-all="collapseAll" @hide="sideView = ''"
      @duplicate="duplicateItem" @versions="(it) => openVersions(it.id)"
    />

    <div class="lb-body">
      <!-- ① 配置列表（可拖宽 / 可收起） -->
      <aside v-show="sideView === 'configs'" class="lb-col lb-side lb-configs" :class="{ resizing: sideResizing }" :style="{ width: configsWidth + 'px' }">
        <div class="lb-col-hd">
          <span class="lb-cfg-hd-t">配置列表</span>
          <span class="lb-cfg-acts">
            <button class="lb-mini lb-mini-ico" title="新建文件夹" :disabled="!winApi" @click="addFolder(null)"><Icon name="folder-plus" :size="12" /></button>
            <button class="lb-mini lb-mini-ico" title="添加空白配置" :disabled="!winApi" @click="addBlankConfig(null)"><Icon name="plus" :size="12" /></button>
            <button class="lb-mini lb-mini-ico" title="隐藏配置列表" @click="sideView = ''"><Icon name="x" :size="12" /></button>
          </span>
        </div>
        <div class="lb-col-bd" tabindex="0" @keydown="onCfgKey" @contextmenu="openCtx($event, null)">
          <ConfigTree
            :items="configs" :active-id="activeId" :focus-id="focusId" :editing-id="editing.id" :editing-name="editing.name"
            :expanded="expandedFolders"
            :cut-id="cfgClip && cfgClip.mode === 'cut' ? cfgClip.id : null"
            @select="selectConfig" @toggle="toggleFolder" @delete="onDeleteItem" @move="onMove" @focus="focusId = $event.id"
            @add-folder="addFolder" @add-config="addBlankConfig" @context="openCtx"
            @rename-start="startRename" @rename-input="editing.name = $event" @rename-commit="commitRename" @rename-cancel="cancelRename"
          />
        </div>
        <div class="lb-cfg-resizer" title="拖动调整栏宽" @mousedown.prevent="startResize($event)"></div>
      </aside>

      <!-- ② 功能区 + 参数条 + Excel 批量算例 -->
      <section class="lb-col lb-build">
        <div class="lbr">
          <div class="lbr-g">
            <div class="lbr-items">
              <button class="lbr-big primary" :disabled="computing || !cases.length" :title="`计算全部 ${cases.length} 个算例${divOn ? '并汇总多站可用度' : ''}（Ctrl+Enter）`" @click="compute">
                <svg viewBox="0 0 16 16" class="lbr-svg fill"><path d="M4 2.5 13 8 4 13.5z" /></svg>
                {{ computing ? '计算中…' : '计算' }}
              </button>
            </div>
            <div class="lbr-cap">计算</div>
          </div>
          <div class="lbr-g">
            <div class="lbr-items">
              <button class="lbr-big" :disabled="!winApi || !activeId" title="历史版本：自动留存于打开时、编辑中每 10 分钟、还原前" @click="openVersions(activeId)"><Icon name="history" :size="16" />历史版本</button>
              <button v-if="saveError" class="lbr-big lbx-savefail" :title="'配置未能写入磁盘：' + saveError + '。单击重试'" @click="autosave.flush()"><Icon name="alert-triangle" :size="16" />未写入</button>
              <button class="lbr-big" :class="{ on: sideView === 'configs' }" :aria-pressed="(sideView === 'configs') ? 'true' : 'false'" title="左侧栏显示「配置列表」" @click="toggleSide('configs')"><Icon name="panel-left" :size="16" />配置列表</button>
            </div>
            <div class="lbr-cap">文件</div>
          </div>
          <div class="lbr-g">
            <div class="lbr-items">
              <button class="lbr-big" :disabled="computing || !cases.length" title="导出批量结果 Excel（输入已变或未算过时先按当前输入补算）" @click="exportExcel"><Icon name="file-export" :size="16" />Excel</button>
            </div>
            <div class="lbr-cap">导出</div>
          </div>
        </div>

        <div class="rain-toolbar">
          <div class="rain-seg-grp">
            <span class="rain-seg-lb"><LbResourceIcon kind="sat" />轨道类型</span>
            <div class="seg" role="radiogroup" aria-label="轨道类型">
              <button type="button" class="sg" role="radio" :aria-checked="orbitMode === 'geo'" :class="{ on: orbitMode === 'geo' }" title="静止轨道：填定点轨位，各站仰角自动换算" @click="orbitMode = 'geo'">GEO</button>
              <button type="button" class="sg" role="radio" :aria-checked="orbitMode === 'ngso'" :class="{ on: orbitMode === 'ngso' }" title="非静止轨道（近圆 LEO/MEO）：填轨道高度/倾角/最低仰角，按 ITU-R P.618-14 §8 仰角加权反解各站等效仰角" @click="orbitMode = 'ngso'">NGSO</button>
            </div>
          </div>
          <!-- 全局几何：一颗星 / 一个星座对全表地球站，不逐行填 -->
          <div v-if="orbitMode === 'geo'" class="rain-seg-grp">
            <span class="rain-seg-lb">GEO 轨位</span>
            <label class="rain-geom" title="GEO 定点轨位（全局，各站共用；各站仰角由此换算）">
              <input v-model="geoSatLon" spellcheck="false" /><i>°E</i>
            </label>
          </div>
          <div v-else class="rain-seg-grp">
            <span class="rain-seg-lb">近圆轨道</span>
            <label class="rain-geom" title="轨道高度（km，近圆轨道）"><span>高度</span><input v-model="ngsoOrbit.alt" spellcheck="false" /><i>km</i></label>
            <label class="rain-geom" title="轨道倾角（°）"><span>倾角</span><input v-model="ngsoOrbit.incl" spellcheck="false" /><i>°</i></label>
            <label class="rain-geom" title="最低工作仰角（°）——§8 仰角分布的下界"><span>最低仰角</span><input v-model="ngsoOrbit.minEl" spellcheck="false" /><i>°</i></label>
          </div>
          <div class="rain-seg-grp">
            <span class="rain-seg-lb">链路方向</span>
            <div class="seg" role="radiogroup" aria-label="链路方向">
              <button type="button" class="sg" role="radio" :aria-checked="direction === 'down'" :class="{ on: direction === 'down' }" @click="direction = 'down'">下行</button>
              <button type="button" class="sg" role="radio" :aria-checked="direction === 'up'" :class="{ on: direction === 'up' }" @click="direction = 'up'">上行</button>
            </div>
          </div>
          <div class="rain-seg-grp">
            <span class="rain-seg-lb">降雨模型</span>
            <div class="seg" role="radiogroup" aria-label="降雨模型">
              <button type="button" class="sg" role="radio" :aria-checked="rainModel === 'auto'" :class="{ on: rainModel === 'auto' }" title="经纬度→ITU-R P.837 自动取 R₀.₀₁" @click="setRainModel('auto')">ITU-R 自动</button>
              <button type="button" class="sg" role="radio" :aria-checked="rainModel === 'manual'" :class="{ on: rainModel === 'manual' }" title="R₀.₀₁ 手工填写" @click="setRainModel('manual')">手动 (mm/h)</button>
            </div>
          </div>
          <label class="rain-sw" title="隐藏部分输入列，计算仍使用原值">
            <input v-model="simplifiedInput" type="checkbox" /><span>简化输入</span>
          </label>
          <div class="lbx-colpick-wrap">
            <button type="button" class="lb-mini" :aria-expanded="colPickOpen" @click="colPickOpen = !colPickOpen">
              结果列 <Icon name="chevron-down" :size="12" />
            </button>
            <div v-if="colPickOpen" class="lbx-colpick-mask" @click="colPickOpen = false" @wheel.prevent></div>
            <div v-if="colPickOpen" class="lbx-colpick" :class="{ dragging: !!colDrag.key }" role="group" aria-label="结果列">
              <label v-for="f in resultOptions" :key="f.key" class="lbx-colpick-i"
                     :class="{ dragging: colDrag.key === f.key }" :title="f.tip || f.label" @mousemove="colDragH.over($event, f.key)">
                <span class="lbx-colpick-grip" title="拖动调整列序" @mousedown.left.prevent.stop="colDragH.start($event, f.key)" @click.prevent.stop>
                  <Icon name="grip-vertical" :size="12" />
                </span>
                <input type="checkbox" :value="f.key" :checked="displayedKeys.includes(f.key)"
                       :disabled="displayedKeys.length === 1 && displayedKeys[0] === f.key" @change="toggleResultKey(f.key)" />
                <span>{{ f.label }}<i> ({{ f.unit }})</i></span>
              </label>
              <div class="lbx-ccf"><button type="button" class="lbx-ccf-btn" @click="resetResultCols">恢复默认</button></div>
            </div>
          </div>
        </div>

        <div class="rain-grid" :class="{ simplified: simplifiedInput }">
          <!-- 表格口径与链路表统一：两层表头分区（groups）+ 不冻结任何数据列（freeze-keys=false，
               全列随横滚；原先「地球站」列粘性固定，横滚时与其它列错位、和链路表也不一样） -->
          <StationGrid
            ref="caseGridRef" grid-id="rain.cases" :stations="cases" :fields="fields" :groups="GRID_GROUPS" :freeze-keys="false"
            single-site :focus-id="selectedId"
            @xlsx-done="onGridXlsx"
            :cities="cities" :city-search="citySearch" :auto-geo="autoGeo" :ghost-of="geoPlaceholder"
            :readonly-keys="readonlyKeys" :extra-values="extraValues" :cell-class="cellClassFn" label="算例"
            @selection-change="onRowSelection" @row-focus="onRowFocus"
          />
        </div>
        <LbCapFoot class="rain-readouts" :readouts="rowReadouts" :row-title="byLang('选中算例的计算结果', 'Results for selected cases')" />

        <!-- 多站汇总设置条：开关打开时这一条出设置，关掉只剩开关（「计算」在功能区） -->
        <div class="rain-foot">
          <label class="rain-sw" title="把整张算例表当站表：逐站取可用度（表内直接给，或由「可承受衰减」反解），聚合成系统总可用度；右栏换成汇总结果">
            <input v-model="divOn" type="checkbox" /><span>多站汇总</span>
          </label>

          <template v-if="divOn">
            <div class="rain-seg-grp">
              <span class="rain-seg-lb">输入</span>
              <div class="seg" role="radiogroup" aria-label="输入">
                <button type="button" class="sg" role="radio" :aria-checked="divOpt.inputMode === 'atten'" :class="{ on: divOpt.inputMode === 'atten' }" title="超越概率低于 0.001% 的雨衰为 Weibull 外推估算" @click="divOpt.inputMode = 'atten'">可承受衰减</button>
                <button type="button" class="sg" role="radio" :aria-checked="divOpt.inputMode === 'avail'" :class="{ on: divOpt.inputMode === 'avail' }" title="按年可用度计算" @click="divOpt.inputMode = 'avail'">站可用度</button>
              </div>
            </div>
            <label class="rain-geom" title="系统可用 = 至少这么多站不处于中断。留空按全部站数（一站倒系统即倒）">
              <span>最少可用</span><input v-model="divOpt.nMin" spellcheck="false" placeholder="全部" /><i>站</i>
            </label>
            <select v-model="divOpt.assumption" class="rain-sel" title="站间降雨相关性" @change="divOpt.target = 'rainAtten'">
              <option value="independent">独立中断</option>
              <option value="p618">P.618 双站分集</option>
            </select>
            <div v-if="divOpt.inputMode === 'atten' && divOpt.assumption !== 'p618'" class="rain-seg-grp">
              <span class="rain-seg-lb">可承受衰减</span>
              <!-- 表内那一列填的数，到底对标哪一项 —— 三档差值可达 4 dB，不说清同一个 12 dB 会算出不同的可用度 -->
              <select v-model="divOpt.target" class="rain-sel" title="可用度反解目标">
                <option value="rainAtten">降雨衰减</option>
                <option value="totalAtten">总大气衰减</option>
                <option v-if="direction === 'down'" value="dnd">下行总劣化量</option>
              </select>
            </div>
            <div class="rain-seg-grp">
              <span class="rain-seg-lb">切换</span>
              <label class="rain-geom" title="单次切换的业务中断时长"><span>时间</span><input v-model="divOpt.tSwMin" spellcheck="false" placeholder="时长" /><i>min</i></label>
              <label class="rain-geom" title="一年切换多少次。切换进不了联合概率模型（静态模型没有时间轴），仅作为独立可加项 U_sw = 次数 × 时间 / 525960，与站点中断项相加进年度总账"><span>次数</span><input v-model="divOpt.nSwPerYear" spellcheck="false" placeholder="次/年" /><i>次/年</i></label>
            </div>
          </template>
        </div>
      </section>

      <!-- ③ 结果栏：多站开关决定看哪一份 -->
      <section class="lb-col lb-result">
        <div class="lb-col-hd">
          <span class="lb-cfg-hd-t"><Icon name="droplets" :size="14" /> {{ divOn ? '多站汇总' : byLang('单站分析', 'Single-site analysis') }}</span>
          <template v-if="!divOn">
            <select :value="selectedId" class="rain-sel" title="选择要细致分析的算例（点表格中的行亦可）" @change="selectCase($event.target.value)">
              <option v-for="(c, i) in cases" :key="c._id" :value="c._id">{{ (i + 1) + ' · ' + caseName(c, i) }}</option>
            </select>
          </template>
        </div>
        <RainDiversity v-if="divOn" :result="divResult" :down="direction === 'down'" />
        <div v-else class="lb-result-bd">
          <div v-if="!selectedResult && previewActive" class="rain-ph">计算中…</div>
          <template v-else-if="!hasResults && !selectedResult">
            <div class="rain-ph">尚无计算结果。</div>
          </template>
          <template v-else-if="selectedResult && selectedResult.error">
            <div class="rain-err"><Icon name="alert-triangle" :size="12" /> {{ selectedResult.message || '该算例无法计算' }}</div>
          </template>
          <template v-else-if="!selectedResult">
            <div class="rain-ph">该算例（{{ selName }}）尚未计入上次计算。</div>
          </template>
          <template v-else-if="detail">
            <!-- 交互式坐标系（在详情上方）-->
            <RainPlot :params="selectedParams" :result="selectedResult" :station="selectedParams?.stationName || selName" @exported="(fp) => (fp ? toastFile('已导出：' + baseName(fp), fp) : toast('已导出'))" />

            <!-- SatMaster 版详细结果 -->
            <div class="rain-detail">
              <div class="rd-sec">
                <div class="rd-hd">输入参数</div>
                <div class="rd-row" v-for="row in detail.input" :key="row[0]"><span class="rd-k">{{ row[0] }}</span><span class="rd-v">{{ row[1] }}</span></div>
              </div>
              <div class="rd-sec">
                <div class="rd-hd"><LbResourceIcon kind="sat" />链路几何</div>
                <div class="rd-row" v-for="row in detail.look" :key="row[0]"><span class="rd-k">{{ row[0] }}</span><span class="rd-v">{{ row[1] }}</span></div>
              </div>
              <div class="rd-sec">
                <div class="rd-hd">传播结果</div>
                <div v-if="selectedResult.warning" class="rain-err">{{ selectedResult.warning }}</div>
                <div class="rd-row" :class="{ em: row[2] }" v-for="row in detail.prop" :key="row[0]" :title="row[3]"><span class="rd-k">{{ row[0] }}</span><span class="rd-v">{{ row[1] }}</span></div>
              </div>
              <details class="rd-sec">
                <summary class="rd-hd">{{ byLang('传播模型参数', 'Propagation model parameters') }}</summary>
                <div class="rd-row" v-for="row in detail.model" :key="row[0]"><span class="rd-k">{{ row[0] }}</span><span class="rd-v">{{ row[1] }}</span></div>
              </details>
            </div>
          </template>
        </div>
      </section>
    </div>

    <WinStatusBar :n="N" :busy="computing ? '计算中…' : ''" :stale="!!((resultsStale || divMissing) && (hasResults || divResult))" stale-title="计算输入已被修改，表内结果列与右栏数值对应修改前的参数">
      <span v-if="!api" class="lb-hint"><Icon name="alert-triangle" :size="12" /> 需在桌面客户端中运行</span>
    </WinStatusBar>

    <LbVersionsDialog v-model:open="verDlg.open" ns="rain" :cfg-id="verDlg.id" :cfg-name="verDlg.name" @restore="restoreVersion" @duplicate="duplicateVersion" />
    <ConfirmDialog />
  </div>
</template>

<style scoped>
/* 窗口骨架（.lb-shell / .lb-body / .lb-col / .lb-side / .lb-mini…）在 styles/lbworkbench.css，此处只留本窗的变体 */
.lb-shell { font-size: var(--fs-4); overflow: hidden; }

.lb-configs { background: var(--surface); }
.lb-result { width: 468px; flex: none; border-left: 1px solid var(--border); background: var(--surface); }


.rain-sel { font: inherit; font-size: var(--fs-3); padding: 3px 6px; border: 1px solid var(--field-border); border-radius: var(--r-ctl); background-color: var(--surface-2); color: var(--text); max-width: 220px; }

/* 参数条（轨道类型 / 几何 / 链路方向 / 降雨模型）：功能区之下、算例表之上 */
/* 窄栏下按整组换行、组内文字不折断（避免「链路方/向」「ITU-R 自/动」式中途断行） */
.rain-toolbar { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; padding: 6px 12px; border-bottom: 1px solid var(--border); background: var(--surface); }
.lbx-colpick-wrap { margin-left: auto; }
.lbx-colpick-wrap > .lb-mini { height: var(--h-ctl); white-space: nowrap; }
.lbx-colpick { width: max-content; max-height: min(60vh, 520px); }
.lbx-ccf { text-align: right; }
.rain-seg-grp { flex: none; display: inline-flex; align-items: center; gap: 7px; }
.rain-seg-lb { flex: none; white-space: nowrap; font-size: var(--fs-2); letter-spacing: var(--ls-label); color: var(--text-muted); text-transform: uppercase; }
/* 全局几何输入（GEO 轨位 / NGSO 轨道三要素）：与分段控件同高（--h-ctl，含描边），标签内嵌 + 单位后缀。
   它是输入框不是按钮：底色 / 描边 / 悬停 / 焦点跟全局输入框一套（field-*），焦点环描整个框而不是框里的裸 input */
.rain-geom { flex: none; display: inline-flex; align-items: center; gap: 5px; height: var(--h-ctl); box-sizing: border-box; padding: 0 7px 0 8px; border: 1px solid var(--field-border); border-radius: var(--r-ctl); background: var(--field-bg); }
.rain-geom:hover { border-color: var(--field-border-hover); }
.rain-geom:focus-within { border-color: var(--accent-ui); background: var(--field-bg); }
.rain-geom:has(input:focus-visible) { outline: 2px solid var(--accent-ui); outline-offset: -1px; }
.rain-geom input:focus-visible { outline: none !important; }
.rain-geom:has(input:disabled), .rain-geom:has(input[readonly]) { background: var(--field-disabled-bg); border-color: var(--border); }
.rain-geom span { font-size: var(--fs-2); color: var(--text-muted); white-space: nowrap; }
.rain-geom input { width: 48px; padding: 0; border: 0; background: transparent; color: var(--text); font: inherit; font-size: var(--fs-3); text-align: right; outline: none; font-variant-numeric: tabular-nums; }
.rain-geom i { font-style: normal; font-size: var(--fs-1); color: var(--text-faint); }

.rain-grid { flex: 1 1 auto; min-height: 0; min-width: 0; overflow: hidden; display: flex; padding: 8px; }
.rain-grid > * { flex: 1 1 auto; min-height: 0; min-width: 0; }
/* 简化时将单位放在列名下方，给降雨率和结果列留出空间，手动列宽不变。 */
.rain-grid.simplified :deep(.sg-cell:not(.sg-wset) .sg-v) { min-width: 62px; }
.rain-grid.simplified :deep(.sg-tbl th.sg-hcol.sg-num:not(.sg-wset)) { padding-left: 4px; }
.rain-grid.simplified :deep(.sg-hcol .sg-ht > i) { display: block; line-height: 1.25; }
.rain-readouts { flex: none; max-height: 32%; overflow: auto; margin: 0 8px 8px; }
/* 结果格算不出来时标红：走 lbworkbench.css 的 .sg-cell.st-bad（与链路表同一条规则），此处不再另写 */

/* 多站汇总设置条：窄窗口下按整组换行（组内不折断，与参数条同一套办法） */
.rain-foot { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 7px 12px; padding: 6px 12px; border-top: 1px solid var(--border); background: var(--surface); }
/* 简化输入与多站汇总开关 */
.rain-sw { flex: none; display: inline-flex; align-items: center; gap: 5px; cursor: pointer; user-select: none; white-space: nowrap; }
.rain-sw input { margin: 0; cursor: pointer; }
.rain-sw span { font-size: var(--fs-3); font-weight: 600; }
.rain-sel-sm { font-size: var(--fs-2); padding: 2px 4px; max-width: 74px; }

/* 结果栏 */
.lb-result-bd { flex: 1 1 auto; overflow: auto; padding: 10px; }
/* 空态（P14）：居中一句，距栏头底线 18px（外层 10 + 8） */
.rain-ph { color: var(--text-faint); font-size: var(--fs-3); line-height: 1.7; text-align: center; padding: 8px 6px; }
.rain-err { color: var(--danger); font-size: var(--fs-4); padding: 16px 8px; }

.rain-detail { margin-top: 12px; }
.rd-sec { margin-bottom: 12px; border: 1px solid var(--border); border-radius: var(--r-box); overflow: hidden; }
.rd-hd { padding: 5px 10px; font-size: var(--fs-2); letter-spacing: var(--ls-label); text-transform: uppercase; color: var(--text-muted); background: var(--surface-2); border-bottom: 1px solid var(--border); font-weight: 600; }
.rd-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 4px 10px; font-size: var(--fs-3); }
.rd-row + .rd-row { border-top: 1px solid color-mix(in srgb, var(--border) 55%, transparent); }
.rd-k { color: var(--text-muted); flex: 0 1 auto; }
.rd-v { font-family: var(--font-mono); color: var(--text); text-align: right; white-space: nowrap; }
.rd-row.em { background: color-mix(in srgb, var(--accent-ui) 6%, transparent); }
.rd-row.em .rd-k { color: var(--text); font-weight: 600; }
.rd-row.em .rd-v { color: color-mix(in srgb, var(--accent) 82%, var(--text)); font-weight: 600; }
summary.rd-hd { cursor: pointer; }

</style>
