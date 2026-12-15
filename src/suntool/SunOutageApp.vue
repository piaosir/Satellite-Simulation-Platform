<script setup>
// 日凌预报（GSO）独立窗口 —— 与雨衰计算页同一范式的三栏工作台：
//   左「配置列表」（configs.sun.json，ConfigTree 三件套）· 中「站表」（StationGrid，一行一站）·
//   右「结果」（按站 × 季，读数卡 + 逐日表）。
// 计算由主进程调用 core.calculateSunOutageSeasons。按 UTC 事件的绝对时间做显示、定位与导出。
import { ref, reactive, shallowRef, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { askConfirm } from '../shared/ui/useConfirm.js'   // 确认框（全平台一份）
import ConfirmDialog from '../components/ConfirmDialog.vue'
import ActivationLock from '../components/ActivationLock.vue'
import Icon from '../components/Icon.vue'
import LbResourceIcon from '../components/LbResourceIcon.vue'
import StationGrid from '../linkbudget/StationGrid.vue'
import ConfigTree from '../components/ConfigTree.vue'
import ConfigTreeMenu from '../components/ConfigTreeMenu.vue'
import TzPicker from '../components/TzPicker.vue'
import WinStatusBar from '../components/WinStatusBar.vue'
import LbVersionsDialog from '../components/LbVersionsDialog.vue'
import { useNotice } from '../shared/useNotice.js'
import { reportError } from '../shared/reportError.js'
import { errText } from '../shared/errText.js'
import { useConfigTree } from '../shared/useConfigTree.js'
import { useConfigAutosave } from '../shared/useConfigAutosave.js'
import { useConfigVersions } from '../shared/useConfigVersions.js'
import { stableStringify } from '../shared/configDirty.js'
import { fillStationGeo } from '../shared/lbDefaultSite.js'
import { tzParts, normTzMode } from '../shared/tz.js'
import { byLang, curLang } from '../shared/i18n/lang.js'
import { numStrict } from '../shared/num.js'
import { epochMs } from '../shared/epochMs.js'
import { fmtGeoSlot, isSynchronousPeriod } from '../shared/orbitClass.js'
import { SAT_PRESETS } from '../linkbudget/satPresets.js'
import { ensureSearchPool, findPoolByNorad, orbitSpecOf, slotLonOf } from '../ngso/satSearchPool.js'
import {
  sunFields, GRID_GROUPS, RESULT_DIGITS, SEASONS, SEASON_CN, normSeasons,
  defaultRow, blankState, normState, bandOf,
  normSatName, matchSat, SAT_SOURCE_LABEL, ORBIT_TYPE, ORBIT_INLINE_MAX
} from './sunParams.js'
import { sunInputs, computeSunRows, sunSection, sunExport } from './sunResults.js'

const api = (typeof window !== 'undefined' && window.api) ? window.api.sunOutage : null
const STATE_KEY = 'sun/last'      // 只记「上次打开的是哪一份」；v1.5.1 及以前存的是整份场景（见 onMounted 的迁移）
const winApi = (typeof window !== 'undefined' && window.api) || null   // 配置库（store.*）走总桥
const p2 = (n) => String(n).padStart(2, '0')
const pf = numStrict
const fx = (v, d) => (v == null || !Number.isFinite(+v)) ? '—' : (+v).toFixed(d)

// ============ 窗内提示（shared/useNotice：普通 4 s · 导出带「打开 · 在文件夹中显示」· 失败常驻）============
const N = useNotice()
const { toast, toastFile } = N
// 主进程保存处理器回的实际写入路径（新字段 path / paths；兼容旧的 filePath）
const outPath = (r) => (r && (r.path || (Array.isArray(r.paths) && r.paths[0]) || r.filePath)) || ''
// 站表「导入 / 导出 Excel」的回执（StationGrid emit xlsxDone）
function onGridXlsx(r) { if (!r) return; if (r.kind === 'export') { if (r.path) toastFile('已导出 Excel', r.path); else toast('已导出 Excel') } else toast(`已导入 ${r.rows || 0} 行`) }
const baseName = (p) => String(p || '').split(/[\\/]/).pop()

// ============ 显示时区（窗口偏好，不进配置）============
const tzMode = ref(normTzMode(localStorage.getItem('sun/tz'), 'local'))
watch(tzMode, (v) => { try { localStorage.setItem('sun/tz', String(v)) } catch (e) { /* ignore */ } })

// ============ 三栏宽度 ============
const CFG_W_MIN = 170, CFG_W_MAX = 460, RES_W_MIN = 360, RES_W_MAX = 760
const numLS = (k, d) => { const v = Number(localStorage.getItem(k)); return Number.isFinite(v) && v > 0 ? v : d }
const configsWidth = ref(Math.min(CFG_W_MAX, Math.max(CFG_W_MIN, numLS('sun/configsWidth', 230))))
const resultWidth = ref(Math.min(RES_W_MAX, Math.max(RES_W_MIN, numLS('sun/resultWidth', 540))))
const cfgResizing = ref(false)
const resResizing = ref(false)
function startResize(which, e) {
  const right = which === 'res'
  const w = right ? resultWidth : configsWidth
  const min = right ? RES_W_MIN : CFG_W_MIN, max = right ? RES_W_MAX : CFG_W_MAX
  const startX = e.clientX, startW = w.value
  const flag = right ? resResizing : cfgResizing
  flag.value = true; document.body.style.cursor = 'col-resize'; document.body.style.userSelect = 'none'
  const move = (ev) => { const d = (ev.clientX - startX) * (right ? -1 : 1); w.value = Math.min(max, Math.max(min, startW + d)) }
  const up = () => {
    flag.value = false; document.body.style.cursor = ''; document.body.style.userSelect = ''
    window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up)
    try { localStorage.setItem(right ? 'sun/resultWidth' : 'sun/configsWidth', String(w.value)) } catch (e2) { /* ignore */ }
  }
  window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
}

// ============ 全局量（一份配置一颗星）============
const sat = reactive({ name: 'CHINASAT 6C', noradId: '', source: 'slot', slotLon: '130.5', orbit: null, epoch: '', inclDeg: null, groupLabel: '' })
const year = ref(String(new Date().getFullYear()))
const seasons = ref(SEASONS.slice())
const criterion = reactive({ mode: 'degradation', degDb: '1' })
const DEG_PRESETS = ['0.5', '1', '3']

function toggleSeason(s) {
  const has = seasons.value.includes(s)
  if (has && seasons.value.length === 1) return   // 至少留一枚：点最后一枚不响应
  seasons.value = normSeasons(has ? seasons.value.filter((x) => x !== s) : seasons.value.concat(s))
}
const seasonOn = (s) => seasons.value.includes(s)

// ============ 站表 ============
let _sid = 1
function mkRow(over) { return { ...defaultRow(), ...(over || {}), _id: 's' + (_sid++) } }
const stations = reactive([mkRow()])
const fields = computed(() => sunFields(seasons.value, criterion.mode))
function ghostOf(row, f) {
  if (f.key === 'altitude') return '0'
  if (f.key === 'frequency') return bandOf(row.band).freq
  if (f.key === 'sysTemp') return bandOf(row.band).sysTemp
}
const cities = ref([])
async function citySearch(kw) { try { return (api && await api.searchCities(kw)) || [] } catch (e) { return [] } }
// 日凌直接用表内海拔计算，取输入快照和离开配置前需等待地形回填。
const geoFills = new Set()
function autoGeo(row, skip) {
  const task = fillStationGeo(winApi, row, 'longitude', 'latitude', null, 'altitude', skip)
  geoFills.add(task)
  return task.finally(() => geoFills.delete(task))
}
async function flushGeo() {
  while (geoFills.size) await Promise.all(geoFills)
}

// ============ 结果（按行 _id 存，绝不按下标）============
const resultById = shallowRef({})     // { 行_id: { vernal: r|null, autumnal: r|null } }
const computing = ref(false)
const progress = ref('')
const resultsStale = ref(false)
const hasResults = computed(() => stations.some((r) => resultById.value[r._id]))
const selectedId = ref(stations[0]._id)

const calculated = shallowRef(null)

// ============ F10.7 数据（顶栏读数）============
// 太阳亮温按野边山回归谱 + F10.7 算出来，F10.7 由主进程从 NOAA SWPC 取。
// 这一行只报【本机这份 SWPC 数据的时间与来源】；点一下硬刷一遍全链路。
// 刷新完不自动重算 —— 结果卡里那一行写的是算的时候用的值。
const sfStatus = shallowRef(null)
const sfBusy = ref(false)
// 非空 = 最近一次手动刷新没取到新数据：读数行如实挂「更新失败」，原因在悬停 title（不弹框）
const sfFail = ref('')
const sfFresh = (s) => !!(s && (s.source === 'network' || s.source === 'cloud'))
async function loadSolarFlux() {
  if (!api || !api.solarFlux) return
  const before = sfStatus.value
  try {
    const s = await api.solarFlux()
    sfStatus.value = s
    // 后台那一轮（主进程开窗 / 算完顺手刷）换到了新数据：撤掉上次手动刷新留下的失败标记
    if (sfFail.value && sfFresh(s) && (!before || before.fetchedAt !== s.fetchedAt)) sfFail.value = ''
  } catch (e) { /* 取不到就不显示这一行 */ }
}
async function refreshSolarFlux() {
  if (!api || !api.solarFluxRefresh || sfBusy.value) return
  sfBusy.value = true
  const before = sfStatus.value
  try {
    const s = await api.solarFluxRefresh()
    sfStatus.value = s
    // 主进程刷新失败不抛、照样回 status（数据仍是原来那份）。强制刷新真成功时来源必是直连 / 云镜像，
    // 且不会与刷新前那份直连 / 云镜像数据同一时间。
    const ok = sfFresh(s) && !(sfFresh(before) && before.fetchedAt === s.fetchedAt)
    sfFail.value = ok ? '' : (s && s.offline ? byLang('离线', 'Offline') : byLang('SWPC 与云镜像均不可用', 'SWPC and cloud mirror unavailable'))
  } catch (e) { sfFail.value = errText(e) }
  finally { sfBusy.value = false }
}
const SF_SRC = { network: ['直连', 'Direct'], cloud: ['云镜像', 'Cloud mirror'], cache: ['本地缓存', 'Local cache'], bundled: ['内置快照', 'Bundled snapshot'] }
const sfText = computed(() => {
  const s = sfStatus.value
  if (!s || !s.source) return ''
  const src = SF_SRC[s.source] ? byLang(SF_SRC[s.source][0], SF_SRC[s.source][1]) : s.source
  const d = s.fetchedAt ? String(s.fetchedAt).slice(0, 10) : '—'
  return `${d} · ${src}`
})
// F10.7 的来源词表（结果卡里那一行；与主进程 solarFluxPick 的 source 一一对应）
const F107_SRC = {
  daily: ['观测', 'Observed'], forecast45: ['45 天预报', '45-day forecast'],
  monthly: ['观测月均', 'Monthly mean'], predicted: ['预测', 'Predicted'],
  'predicted-tail': ['预测末值', 'Predicted (tail)'], default: ['缺省', 'Default']
}
function f107Line(m) {
  if (!m || !(m.f107 > 0)) return ''
  const s = F107_SRC[m.f107Source] ? byLang(F107_SRC[m.f107Source][0], F107_SRC[m.f107Source][1]) : (m.f107Source || '')
  return `F10.7 ${m.f107} · ${s}${m.f107At ? ' ' + m.f107At : ''}`
}

// 取消期间不显示半张结果表。重新计算前的已完成快照仍可查看。
let activeJob = null
function cancelCompute() {
  activeJob?.abort()
  activeJob = null
  computing.value = false
  progress.value = ''
}
onBeforeUnmount(cancelCompute)
const inputs = [sat, year, seasons, criterion, stations]
watch(inputs, () => {
  if (hasResults.value) resultsStale.value = true
}, { deep: true })

// 两季不一致的值并列显示，任一季报错不遮挡另一季。
const extraValues = computed(() => {
  const out = {}
  for (const row of stations) {
    const r = resultById.value[row._id]
    if (!r) continue
    const good = SEASONS.map(s => r[s]).filter(q => q && !q.error)
    const o = {}
    for (const k of ['satAz', 'satEl', 'thresholdAngle']) {
      o[k] = good.length ? [...new Set(good.map(q => fx(q[k], RESULT_DIGITS[k])))].join(' / ') : '✕'
    }
    for (const [s, dk, mk] of [['vernal', 'vDays', 'vMax'], ['autumnal', 'aDays', 'aMax']]) {
      const q = r[s]
      if (!q) continue
      o[dk] = q.error ? '✕' : String(q.dayCount ?? q.totalDays)
      o[mk] = q.error ? '✕' : (Math.round((q.peakRecord?.durationExactSec ?? q.maxDurationSec) / 6) / 10).toFixed(RESULT_DIGITS[mk])
    }
    out[row._id] = o
  }
  return out
})
function cellClassFn(f, row) {
  return f.ro && extraValues.value[row._id]?.[f.key] === '✕' ? 'st-bad' : null
}

async function compute() {
  if (!api) { toast('计算需在桌面客户端中运行'); return false }
  if (!stations.length) { toast('暂无地球站。'); return false }
  if (computing.value) return false
  const job = activeJob = new AbortController()
  computing.value = true
  let stop
  try {
    if (geoFills.size) await flushGeo()
    if (job !== activeJob || !stations.length) return false
    // 仅在快照取定后监听，避免海拔回填取消本次计算。
    stop = watch(inputs, cancelCompute, { deep: true, flush: 'sync', once: true })
    const snapshot = sunInputs(sat, year.value, seasons.value, criterion, stations)
    const showProgress = (n, count) => {
      progress.value = byLang('计算中… ', 'Computing… ') + n + '/' + count
    }
    showProgress(0, snapshot.rows.length)
    const acc = await computeSunRows(api, snapshot.rows, job.signal, showProgress)
    if (job !== activeJob) return false
    calculated.value = snapshot
    resultById.value = acc
    resultsStale.value = false
    loadSolarFlux()
    const errs = Object.values(acc).filter(r => snapshot.seasons.some(s => r[s].error)).length
    const n = snapshot.rows.length
    toast(errs ? byLang('计算异常 ' + errs + '/' + n + ' 站', 'Calculation errors at ' + errs + '/' + n + ' stations')
      : byLang('完成，共 ' + n + ' 个地球站', 'Done, ' + n + ' stations'))
    return true
  } catch (e) {
    if (job === activeJob) {
      reportError('计算失败', e)
      resultsStale.value = hasResults.value
    }
    return false
  } finally {
    stop?.()
    if (job === activeJob) {
      activeJob = null
      computing.value = false
      progress.value = ''
    }
  }
}
const calcText = computed(() => {
  const n = stations.length
  const s = seasons.value.length === 2 ? byLang('两季', 'both') :
    byLang(SEASON_CN[seasons.value[0]], seasons.value[0] === 'vernal' ? 'spring' : 'autumn')
  return byLang(`计算（${n} 站 · ${s}）`, `Compute (${n} sta · ${s})`)
})

// ============ 卫星检索 ============
const kw = ref('')
const searchOpen = ref(false)
const poolRecs = shallowRef(null)
const poolLoading = ref(false)
const poolErr = ref('')
let poolVersion = ''
async function ensurePool(force = false) {
  if (poolLoading.value) return
  poolLoading.value = true; poolErr.value = ''
  try {
    // 点序列清单没有周期。选中后由内核按实际星历判别，不能在此一律当作非同步轨道过滤。
    const meta = await winApi?.omm?.customList?.()
    const version = JSON.stringify(meta?.groups || [])
    const res = await ensureSearchPool(force || (!!poolVersion && poolVersion !== version))
    poolVersion = version
    poolRecs.value = (res.all || []).filter(r => r.orbitType === 'ephem' || isSynchronousPeriod(1440 / Number(r.meanMotion)))
  } catch (e) {
    poolErr.value = ((e && e.message) || String(e))
  } finally { poolLoading.value = false }
}
// 候选 = 星历池（GEO/IGSO）∪ 预设表，按规范化名去重、池记录优先（预设名留作检索别名）
const candidates = computed(() => {
  const out = [], seen = new Map()
  for (const r of (poolRecs.value || [])) {
    const key = r.orbitType === 'ephem' ? JSON.stringify(r.ref) : normSatName(r.name)
    if (seen.has(key)) continue
    const rec = { ...r, _key: key, src: 'pool' }
    seen.set(key, rec); out.push(rec)
  }
  for (const p of SAT_PRESETS) {
    const key = normSatName(p.name)
    const hit = seen.get(key)
    if (hit) { hit.presetName = p.name; continue }
    const rec = { name: p.name, noradId: '', presetName: p.name, slotLon: Number(p.position), _key: key, src: 'preset' }
    seen.set(key, rec); out.push(rec)
  }
  return out
})
const searchRes = computed(() => {
  const q = kw.value.trim()
  if (!q) return []
  const hit = []
  for (const r of candidates.value) { if (matchSat(r, q)) { hit.push(r); if (hit.length >= 60) break } }
  return hit.map((r) => {
    const lon = r.src === 'preset' ? Number(r.slotLon) : slotLonOf(r)
    const incl = Number(r.incl) || 0
    return { ...r, _slot: Number.isFinite(lon) ? lon : NaN, _igso: incl >= 5 }
  })
})
function onSearchFocus() { ensurePool(); searchOpen.value = true }
function onSearchBlur() { setTimeout(() => { searchOpen.value = false }, 150) }
function pickSat(rec) {
  searchOpen.value = false
  let orbit = null
  if (rec.src !== 'preset') {
    try { orbit = orbitSpecOf(rec) } catch { toast('该卫星的轨道类型无法用于日凌计算'); return }
  }
  sat.name = rec.name
  sat.groupLabel = rec.groupLabel || ''
  if (rec.src === 'preset') {
    sat.noradId = ''; sat.orbit = null; sat.epoch = ''; sat.inclDeg = null; sat.source = 'slot'
  } else {
    sat.noradId = String(rec.noradId || '')
    sat.orbit = orbit
    sat.epoch = rec.epoch || ''
    sat.inclDeg = rec.incl == null ? null : Number(rec.incl)
    if (rec.orbitType === 'ephem' || Number(rec.incl) >= 5 || Number(rec.ecc) > 0.01) sat.source = 'ephemeris'
  }
  sat.slotLon = Number.isFinite(rec._slot) ? rec._slot.toFixed(2) : ''
  kw.value = ''
}
async function refreshOrbit() {
  if (!sat.noradId) return
  const id = sat.noradId
  await ensurePool(true)
  if (poolErr.value) { reportError('更新失败', poolErr.value); return }
  const rec = await findPoolByNorad(id, sat.orbit?.ccRef)
  if (sat.noradId !== id) return
  if (!rec) { toast('星历库中未找到该卫星'); return }
  try { sat.orbit = orbitSpecOf(rec) } catch (e) { toast('该卫星的轨道类型无法用于日凌计算'); return }
  sat.epoch = rec.epoch || ''
  sat.inclDeg = Number(rec.incl) || 0
  const lon = slotLonOf(rec)
  if (Number.isFinite(lon)) sat.slotLon = lon.toFixed(2)
  toast(byLang('已刷新星历', 'Ephemeris refreshed'))
}
const canEphem = computed(() => !!sat.orbit)
function setSatSource(s) {
  if (s === 'ephemeris' && !canEphem.value) return
  sat.source = s
}

// —— 主窗口带上下文打开（地图右键 / 卫星信息栏「分析 ▸ 日凌预报」）——
// 一份配置一颗星：带来的星不是当前这颗 → 新建一份配置承接（当前配置有没存的改动照常先问），原配置不动；
// 是同一颗 → 只追加站。星取自星历池（按 NORAD，与搜索选星同一出口 pickSat）；池里没有就按定点经度（轨位法）。
// 站址追加成行；新建的配置里那条出厂默认行由站址行顶替。开窗时配置未载入则排队。
const _ctxQueue = []
let _ctxReady = false, _ctxChain = Promise.resolve()
function onToolContext(c) { if (!_ctxReady) { _ctxQueue.push(c); return } _ctxChain = _ctxChain.then(() => applyToolContext(c)).catch((e) => { reportError('载入地图带入的对象', e) }) }
function flushToolContext() { _ctxReady = true; for (const c of _ctxQueue.splice(0)) onToolContext(c) }
const ctxNameKey = (s) => String(s || '').trim().toLowerCase()
const isCurSat = (s) => (s.noradId ? String(sat.noradId) === String(s.noradId) : ctxNameKey(sat.name) === ctxNameKey(s.name))
async function applyToolContext(c) {
  if (!c) return
  const s = c.sat, sites = c.sites || []
  let fresh = false
  if (s && !isCurSat(s)) {
    // 带来的是另一颗星：另建一份配置承接（当前配置的改动先落盘），原配置不动；
    // 新配置名字随内容（星名 + 年份），带来的星 / 站直接写进它
    const n = await cfgTree.createAndOpen({ state: blankState(), nameAuto: true })
    if (!n) return
    fresh = true
    let rec = null
    if (s.noradId) {
      try {
        await ensurePool()
        rec = await findPoolByNorad(s.noradId)
      } catch (e) { rec = null }
    }
    if (rec) {
      const lon = slotLonOf(rec)
      pickSat({ ...rec, _slot: Number.isFinite(lon) ? lon : (s.slotLon != null ? s.slotLon : NaN) })
    } else {
      // 池里没有（离线 / 天线树虚拟星的合成号）：不记编号，免得之后「刷新星历」按一个查不到的号去找
      Object.assign(sat, { name: s.name || sat.name, noradId: '', orbit: null, epoch: '', inclDeg: null, groupLabel: '', source: 'slot' })
      sat.slotLon = s.slotLon != null ? s.slotLon.toFixed(2) : ''
    }
  }
  if (sites.length) {
    const rows = sites.map((x) => {
      const row = mkRow({ stationName: x.name || '', longitude: String(x.lon), latitude: String(x.lat) })
      if (Number.isFinite(x.altM)) row._siteAltitude = row.altitude = String(x.altM / 1000)
      return row
    })
    const at = fresh ? 0 : stations.length
    stations.splice(at, fresh ? stations.length : 0, ...rows)
    await Promise.all(rows.map((row, i) => autoGeo(stations[at + i], row._siteAltitude != null ? new Set(['altitude']) : undefined)))
  }
  toast((sites.length
    ? byLang(`已添加 ${sites.length} 个地球站（${sat.name}）`, `Added ${sites.length} station${sites.length === 1 ? '' : 's'} (${sat.name})`)
    : byLang(`已载入卫星：${sat.name}`, `Satellite loaded: ${sat.name}`)))
}
const _stopCtx = (typeof window !== 'undefined' && window.api && window.api.tools) ? window.api.tools.onContext(onToolContext) : null
onBeforeUnmount(() => { if (_stopCtx) _stopCtx() })
const slotText = computed(() => fmtGeoSlot(pf(sat.slotLon)) || (sat.slotLon ? sat.slotLon + '°E' : '—'))
// 历元只给出日期，各次峰值与历元的有符号时差见事件表。
function localStamp(ms) {
  if (!Number.isFinite(ms)) return '—'
  const t = tzParts(ms, tzMode.value)
  return t.y + '-' + p2(t.mo) + '-' + p2(t.d) + ' ' + p2(t.h) + ':' + p2(t.mi)
}
const epochRead = computed(() => {
  if (sat.source !== 'ephemeris' || !sat.epoch) return null
  const ms = epochMs(sat.epoch)
  if (!Number.isFinite(ms)) return null
  return { stamp: localStamp(ms), incl: fx(sat.inclDeg, 2) }
})
const spanRead = computed(() => {
  if (sat.source !== 'ephemeris') return null
  const span = !resultsStale.value && sections.value.find(x => x.r.model?.ephemSpan)?.r.model.ephemSpan
  if (span) return { start: localStamp(epochMs(span.start)), end: localStamp(epochMs(span.end)) }
  if (sat.orbit?.type === 'ephem') return { start: localStamp(sat.orbit.t0), end: localStamp(sat.orbit.t1) }
  return null
})

// ============ 结果栏 ============
watch(() => stations.map((s) => s._id).join(','), () => {
  if (!stations.length) { selectedId.value = null; return }
  if (!stations.some((s) => s._id === selectedId.value)) selectedId.value = stations[0]._id
})
function onRowFocus(i, id) { if (id) selectedId.value = id }
const selRow = computed(() => stations.find((s) => s._id === selectedId.value) || null)
const selResult = computed(() => (selRow.value && resultById.value[selRow.value._id]) || null)
const stationLabel = (row, i) => `${i + 1} · ${(row.stationName || '').trim() || byLang('地球站', 'Station')}`
// 每一季分别处理，不用春分状态推断秋分。
const sections = computed(() => {
  const r = selResult.value
  if (!r) return []
  return SEASONS.filter(s => r[s]).map(s => {
    const q = r[s]
    const data = sunSection(q, tzMode.value)
    const rows = data.rows
    const span = rows.length ? rows[0].date + ' ~ ' + rows[rows.length - 1].endDate : '—'
    return { key: s, label: SEASON_CN[s], r: q, data, span, hasAge: rows.some(d => Number.isFinite(d.epochAgeDays)) }
  })
})
const degClass = (v) => (v >= 10 ? 'v-danger' : v >= 3 ? 'v-warn' : 'v-ok')

const sceneApi = winApi?.scene?.cmd ? winApi.scene : null
async function locateInMain(d) {
  if (!sceneApi || !d || resultsStale.value || !calculated.value) return
  const { sat: target, rows } = calculated.value
  const site = rows.find(r => r.id === selectedId.value)?.name || byLang('地球站', 'Station')
  try {
    await sceneApi.cmd('seekClock', { tMs: d.peakMs })
    if (target.noradId || target.name) {
      await sceneApi.cmd('focusSat', target.noradId ? { norad: String(target.noradId), name: target.name } : { name: target.name })
    }
    await sceneApi.cmd('markTime', { t0: d.startMs, t1: d.endMs, label: byLang('日凌 ', 'Sun outage ') + site, src: 'suntool' })
  } catch (e) { reportError('在主窗口定位', e) }
}

// ============ 导出 ============
function exportPayload() {
  return sunExport(calculated.value, resultById.value, tzMode.value, curLang())
}
const fileBase = computed(() => `${byLang('日凌预报', 'Sun Outage Forecast')}_${(sat.name || '').trim() || slotText.value}_${year.value}`)
async function runExport(kind) {
  if (!api || computing.value) return
  // 导出讲【当前输入】（口径同链路预算四窗的导出前补算）：输入已变或还没算过，先按当前输入算一遍；
  // 算不成就不导 —— 文件里不许是新参数配旧日凌窗口。原因 compute 已就地提示。
  if (resultsStale.value || !hasResults.value) {
    if (!(await compute()) || !hasResults.value) return
  }
  if (resultsStale.value || computing.value || !calculated.value) return
  const p = exportPayload()
  p.defaultName = `${fileBase.value}.${kind === 'excel' ? 'xlsx' : kind === 'word' ? 'docx' : 'ics'}`
  const fn = kind === 'excel' ? api.exportExcel : kind === 'word' ? api.exportWord : api.exportIcs
  if (!fn) { toast('导出需在桌面客户端中运行'); return }
  try {
    const r = await fn(p)
    if (r && r.ok) { const fp = outPath(r); toastFile(byLang('已导出：', 'Exported: ') + baseName(fp), fp) }
    else if (r && !r.canceled) reportError('导出失败', r.error)
  } catch (e) { reportError('导出失败', e) }
}

// ============ 配置持久化（configs.sun.json，ns='sun'）============
// 星历正文 ≤ 4 KB 内嵌配置（OMM / elements 都远小于此）—— 离线打开旧配置也能按当时的根数重算，
// 「刷新星历」才换；超过 4 KB 的（将来的外部星历）只存引用 { type, ref }，正文不搬进配置。
function satOrbitForSave() {
  const o = sat.orbit
  if (!o) return null
  if (o.ref) return o
  return JSON.stringify(o).length <= ORBIT_INLINE_MAX ? o : { type: o.type, ref: null }
}
function serializeState() {
  return normState({
    orbitType: ORBIT_TYPE, altitudeUnit: 'km', name: '',
    sat: { name: sat.name, noradId: sat.noradId, source: sat.source, slotLon: sat.slotLon, orbit: satOrbitForSave(), epoch: sat.epoch, inclDeg: sat.inclDeg, groupLabel: sat.groupLabel },
    year: year.value, seasons: seasons.value,
    criterion: { mode: criterion.mode, degDb: criterion.degDb },
    stations: stations.map((r) => { const o = {}; for (const k in r) if (k !== '_id') o[k] = r[k]; return o })
  })
}
// 站表组件（StationGrid）：载入配置时要清它的撤销 / 重做栈
const stationGridRef = ref(null)
function applyState(st) {
  cancelCompute()
  // 换了一份内容：表格撤销栈里存的是上一份的行，不清的话一按撤销就把它整张灌进当前配置（表格不随配置重建）
  if (stationGridRef.value) stationGridRef.value.clearHistory()
  const s = normState(st)
  // orbit 原样落回（含将来的 { type, ref } 引用形状）：引用怎么解析是主进程 resolveOrbitSpec 的事，窗口不碰
  Object.assign(sat, s.sat)
  year.value = s.year
  seasons.value = s.seasons.slice()
  criterion.mode = s.criterion.mode; criterion.degDb = s.criterion.degDb
  stations.splice(0, stations.length, ...s.stations.map((r) => mkRow(r)))
  selectedId.value = stations[0] ? stations[0]._id : null
  calculated.value = null
  resultById.value = {}        // 换一份配置就把结果撤掉（重算是秒级的）
  resultsStale.value = false
}

// —— 配置自动保存（与链路预算四窗同口径，2026-10-15 起取消「保存 / 另存」）——
// 工作区恒对应配置列表里的一份配置，改动约 1 s 后写回；后悔药是历史版本。
function fingerprintOf(st) { return stableStringify(normState(st)) }
// 自动名（名字随内容的配置用）：星名（或轨位）+ 年份，按平台语言出字
function defaultCfgName() {
  const who = (sat.name || '').trim() || slotText.value
  return byLang(`${who} 日凌 ${year.value}`, `${who} Sun Outage ${year.value}`)
}
function cfgLabelOf(st) {
  const n = normState(st)
  const who = ((n.sat && n.sat.name) || '').trim() || (n.sat && n.sat.slotLon != null && n.sat.slotLon !== '' ? (fmtGeoSlot(Number(n.sat.slotLon)) || '') : '')
  return byLang(`${who} 日凌 ${n.year} · ${n.stations.length} 站`, `${who} Sun Outage ${n.year} · ${n.stations.length} sta`)
}
function setBaseline() { autosave.attach() }
async function guardedLeave() {
  await flushGeo()
  if (await autosave.flush()) return true
  return await askConfirm(`「${cfgTree.activeName()}」的改动未能写入磁盘（${saveError.value}）。仍要离开？`)
}

const cfgTree = useConfigTree({
  ns: 'sun', orbitType: ORBIT_TYPE, api: winApi, storageKey: 'sun/cfgExpanded',
  toast, blankState, serializeState, applyState, setBaseline, guardedLeave, askConfirm, defaultCfgName,
  autosave: true, onNameAuto: (id) => { if (id === activeId.value) autosave.flush() }
})
const {
  configs, activeId, focusId, expandedFolders, editing, cfgClip, ctxMenu,
  loadConfigs, uniqueCfgName, selectConfig, ensureActive, duplicateItem,
  toggleFolder, expandAll, collapseAll,
  addFolder, addBlankConfig, onDeleteItem, onMove, moveToRoot,
  startRename, commitRename, cancelRename,
  copyItem, cutItem, pasteConfig, ctxItem, ctxIsFolder, openCtx, closeCtx, onCfgKey
} = cfgTree
const autosave = useConfigAutosave({
  ns: 'sun', api: winApi, activeId, itemById: cfgTree.itemById, serialize: serializeState, fingerprint: fingerprintOf,
  autoName: defaultCfgName, uniqueName: uniqueCfgName, summarize: (st) => ({ label: cfgLabelOf(st) }), toast
})
const { error: saveError } = autosave
let stopAutosaveListen = null
onBeforeUnmount(() => { if (stopAutosaveListen) stopAutosaveListen(); autosave.dispose() })
const { verDlg, openVersions, restoreVersion, duplicateVersion } = useConfigVersions({
  ns: 'sun', api: winApi, tree: cfgTree, autosave, applyState, summarize: (st) => ({ label: cfgLabelOf(st) }), fingerprint: fingerprintOf, toast
})
watch([sat, year, seasons, criterion, stations], () => autosave.touch(), { deep: true })
watch(activeId, (id) => { try { localStorage.setItem(STATE_KEY, JSON.stringify({ activeId: id || null })) } catch (e) { /* 配额满等忽略 */ } })

// 左侧栏「配置列表」显隐（功能区「配置列表」与栏头 × / 右键「隐藏配置列表」互为一对；记住上次）
const showConfigs = ref((() => { try { return localStorage.getItem('sun/showConfigs') !== '0' } catch (e) { return true } })())
watch(showConfigs, (v) => { try { localStorage.setItem('sun/showConfigs', v ? '1' : '0') } catch (e) { /* ignore */ } })
// Ctrl+Enter = 计算（全部计算窗同一个键）
function onGlobalKey(e) {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing && !computing.value) { e.preventDefault(); compute() }
}
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKey))

onMounted(async () => {
  // 城市库全量：StationGrid 拿它做「站名 → 经纬度」反查（CityPicker 自己走 window.api.linkBudget，与本窗口无关）
  try { cities.value = (api && await api.cities()) || [] } catch (e) { cities.value = [] }
  loadSolarFlux()          // 不 await：这一行只是读数，开窗不必等它
  await loadConfigs()
  // 打开上次那份配置；它没了就开树上第一份，一份都没有就新建一份空白配置（工作区恒对应一份配置）。
  // 迁移：v1.5.1 及以前「上次会话」存的是整份场景——对应的配置还在就接上那份改动；不属于任何配置、
  // 又不是出厂空白的（旧版允许不存配置直接用）存成一份新配置，免得升级后丢了。
  let last = null
  try { last = JSON.parse(localStorage.getItem(STATE_KEY) || 'null') } catch (e) { last = null }
  const hasScene = !!(last && Array.isArray(last.stations))
  if (hasScene && !last.activeId && fingerprintOf(last) !== fingerprintOf(blankState())) await cfgTree.createAndOpen({ state: last, nameAuto: true })
  await ensureActive(last && last.activeId)
  if (hasScene && last.activeId && last.activeId === activeId.value) { applyState(last); autosave.touch() }
  try { localStorage.setItem(STATE_KEY, JSON.stringify({ activeId: activeId.value || null })) } catch (e) { /* 配额满等忽略 */ }
  // 关窗：把挂起的写盘冲掉即放行；只有写不进磁盘时才问一句
  api?.onCloseRequested?.(async () => {
    await flushGeo()
    const ok = await autosave.flush()
    if (!ok && !(await askConfirm(`「${cfgTree.activeName()}」的改动未能写入磁盘（${saveError.value}）。仍要关闭窗口？`))) return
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
    <ConfigTreeMenu
      :menu="ctxMenu" :item="ctxItem" :is-folder="ctxIsFolder" :clip="cfgClip" :has-api="!!winApi" autosave
      @close="closeCtx" @rename="startRename" @new-folder="addFolder" @new-config="addBlankConfig"
      @cut="cutItem" @copy="copyItem" @paste="pasteConfig" @move-root="moveToRoot"
      @delete="onDeleteItem" @expand-all="expandAll" @collapse-all="collapseAll" @hide="showConfigs = false"
      @duplicate="duplicateItem" @versions="(it) => openVersions(it.id)"
    />


    <div class="lb-body">
      <!-- ① 配置列表 -->
      <aside v-show="showConfigs" class="lb-col lb-side lb-configs" :class="{ resizing: cfgResizing }" :style="{ width: configsWidth + 'px' }">
        <div class="lb-col-hd">
          <span class="lb-cfg-hd-t">配置列表</span>
          <span class="lb-cfg-acts">
            <button class="lb-mini lb-mini-ico" title="新建文件夹" :disabled="!winApi" @click="addFolder(null)"><Icon name="folder-plus" :size="12" /></button>
            <button class="lb-mini lb-mini-ico" title="新建配置" :disabled="!winApi" @click="addBlankConfig(null)"><Icon name="plus" :size="12" /></button>
            <button class="lb-mini lb-mini-ico" title="隐藏配置列表" @click="showConfigs = false"><Icon name="x" :size="12" /></button>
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
        <div class="lb-cfg-resizer" title="拖动调整栏宽" @mousedown.prevent="startResize('cfg', $event)"></div>
      </aside>

      <!-- ② 站表 -->
      <section class="lb-col lb-build">
        <div class="lbr">
          <div class="lbr-g">
            <div class="lbr-items">
              <button class="lbr-big primary" :disabled="!api || !stations.length" :title="computing ? '取消' : calcText + '（Ctrl+Enter）'" @click="computing ? cancelCompute() : compute()">
                <svg viewBox="0 0 16 16" class="lbr-svg fill"><path :d="computing ? 'M3 3H13V13H3Z' : 'M4 2.5 13 8 4 13.5z'" /></svg>
                {{ computing ? '取消' : '计算' }}
              </button>
            </div>
            <div class="lbr-cap">计算</div>
          </div>
          <div class="lbr-g">
            <div class="lbr-items">
              <button class="lbr-big" :disabled="!winApi || !activeId" title="历史版本：自动留存于打开时、编辑中每 10 分钟、还原前" @click="openVersions(activeId)"><Icon name="history" :size="16" />历史版本</button>
              <button v-if="saveError" class="lbr-big lbx-savefail" :title="'配置未能写入磁盘：' + saveError + '。单击重试'" @click="autosave.flush()"><Icon name="alert-triangle" :size="16" />未写入</button>
              <button class="lbr-big" :class="{ on: showConfigs }" :aria-pressed="showConfigs ? 'true' : 'false'" title="左侧栏显示「配置列表」" @click="showConfigs = !showConfigs"><Icon name="panel-left" :size="16" />配置列表</button>
            </div>
            <div class="lbr-cap">文件</div>
          </div>
          <div class="lbr-g">
            <div class="lbr-items">
              <button class="lbr-big" :disabled="!api || computing || !stations.length" title="导出 Excel 日凌时间表（每季一张工作表）" @click="runExport('excel')"><Icon name="file-export" :size="16" />Excel</button>
              <button class="lbr-big" :disabled="!api || computing || !stations.length" title="导出 Word 报告（逐站一节）" @click="runExport('word')"><Icon name="file-text" :size="16" />Word</button>
              <button class="lbr-big" :disabled="!api || computing || !stations.length" title="RFC 5545 iCalendar，Outlook / Google / Apple 日历直接导入，含提前 1 天与 30 分钟提醒" @click="runExport('ics')"><Icon name="calendar" :size="16" />ICS</button>
            </div>
            <div class="lbr-cap">导出</div>
          </div>
          <div v-if="sfText || sfFail" class="lbr-g">
            <div class="lbr-items">
              <button class="lbr-big" :class="{ spin: sfBusy }" :disabled="sfBusy" title="重新联网取 SWPC 太阳射电流量" @click="refreshSolarFlux">
                <Icon name="refresh-cw" :size="16" />
                刷新
              </button>
              <div class="so-reads">
                <div class="so-read-l"><span class="so-read-k">F10.7</span><b data-i18n-skip>{{ sfText || '—' }}</b></div>
                <div v-if="sfFail" class="so-read-l so-sf-err" :title="sfFail">更新失败</div>
              </div>
            </div>
            <div class="lbr-cap">数据</div>
          </div>
          <div class="lbr-g">
            <div class="lbr-items">
              <TzPicker v-model="tzMode" title="逐日表与报告的时标（ICS 日历事件恒用 UTC，导入后由日历软件换算）" />
            </div>
            <div class="lbr-cap">时区</div>
          </div>
        </div>
        <div class="rain-toolbar">
          <div class="rain-seg-grp so-sat">
            <span class="rain-seg-lb"><LbResourceIcon kind="sat" />卫星</span>
            <label class="so-search">
              <input v-model="kw" class="search-field" placeholder="名称 / NORAD" spellcheck="false" @focus="onSearchFocus" @blur="onSearchBlur" />
              <div v-if="searchOpen && (kw.trim() || poolLoading || poolErr)" class="so-drop">
                <div v-if="poolLoading" class="so-drop-i dim">载入星历…</div>
                <div v-else-if="poolErr" class="so-drop-i dim" data-i18n-skip>{{ poolErr }}</div>
                <div v-for="r in searchRes" :key="r._key + r.noradId" class="so-drop-i" @mousedown.prevent="pickSat(r)">
                  <b data-i18n-skip>{{ r.name }}</b>
                  <span class="so-d" data-i18n-skip>·</span>
                  <span v-if="r.src === 'preset'" class="so-tag">预设</span>
                  <span v-else class="so-n" data-i18n-skip>{{ r.noradId }}</span>
                  <template v-if="r._slot === r._slot"><span class="so-d" data-i18n-skip>·</span><span class="so-n" data-i18n-skip>{{ fmtGeoSlot(r._slot) }}</span></template>
                  <span v-if="r._igso" class="so-tag igso">IGSO</span>
                  <span v-if="r.groupLabel" class="so-g" data-i18n-skip>{{ r.groupLabel }}</span>
                </div>
                <div v-if="kw.trim() && !searchRes.length && !poolLoading" class="so-drop-i dim">无匹配卫星</div>
              </div>
            </label>
            <label class="rain-geom so-name" title="卫星名称（检索到的星取编目名，可改）"><input v-model="sat.name" spellcheck="false" /></label>
            <div class="seg" role="radiogroup" aria-label="取星">
              <button type="button" class="sg" role="radio" :aria-checked="sat.source === 'slot'" :class="{ on: sat.source === 'slot' }" title="定轨：按轨位把卫星当理想地球静止轨道" @click="setSatSource('slot')">{{ SAT_SOURCE_LABEL.slot }}</button>
              <button type="button" class="sg" role="radio" :aria-checked="sat.source === 'ephemeris'" :class="{ on: sat.source === 'ephemeris' }" :disabled="!canEphem"
                      :title="canEphem ? '逐时刻插值或传播，SGP4 不含轨道保持机动' : '需先检索到带星历的卫星'"
                      @click="setSatSource('ephemeris')">{{ SAT_SOURCE_LABEL.ephemeris }}</button>
            </div>
            <label class="rain-geom" :title="sat.source === 'ephemeris' ? '历元星下点经度（星历档下由根数计算得出）' : '定点轨位（东经为正，西经为负）'">
              <span>轨位</span><input v-model="sat.slotLon" :readonly="sat.source === 'ephemeris'" spellcheck="false" /><i>°E</i>
            </label>
          </div>
          <div v-if="epochRead" class="so-read">
            <span class="so-read-k">历元</span><b data-i18n-skip>{{ epochRead.stamp }}</b>
            <span class="so-d" data-i18n-skip>·</span><span class="so-read-k">倾角</span><b data-i18n-skip>{{ epochRead.incl }}°</b>
            <button v-if="sat.orbit && sat.orbit.type === 'omm'" class="lb-mini" title="按 NORAD 回星历库重取根数" @click="refreshOrbit">刷新星历</button>
          </div>
          <div v-if="spanRead" class="so-read">
            <span class="so-read-k">星历覆盖</span><b data-i18n-skip>{{ spanRead.start }} ~ {{ spanRead.end }}</b>
          </div>
        </div>

        <div class="rain-toolbar">
          <div class="rain-seg-grp">
            <span class="rain-seg-lb">年份</span>
            <label class="rain-geom"><input v-model="year" spellcheck="false" inputmode="numeric" /></label>
          </div>
          <div class="rain-seg-grp">
            <span class="rain-seg-lb">分点</span>
            <span class="chips">
              <button v-for="s in SEASONS" :key="s" type="button" class="btn sm" :class="{ on: seasonOn(s) }" :aria-pressed="(seasonOn(s)) ? 'true' : 'false'" @click="toggleSeason(s)">{{ SEASON_CN[s] }}</button>
            </span>
          </div>
          <div class="rain-seg-grp">
            <span class="rain-seg-lb">判据</span>
            <div class="seg" role="radiogroup" aria-label="判据">
              <button type="button" class="sg" role="radio" :aria-checked="criterion.mode === 'degradation'" :class="{ on: criterion.mode === 'degradation' }" title="恶化门限：D(θ) = 10·lg(1 + ΔT(θ)/T_sys) ≥ D_th" @click="criterion.mode = 'degradation'">恶化门限</button>
              <button type="button" class="sg" role="radio" :aria-checked="criterion.mode === 'geometric'" :class="{ on: criterion.mode === 'geometric' }" title="门限角取 3 dB 全宽" @click="criterion.mode = 'geometric'">纯几何</button>
              <button type="button" class="sg" role="radio" :aria-checked="criterion.mode === 'service'" :class="{ on: criterion.mode === 'service' }" title="端到端 C/(N+I) 恶化达到晴空余量" @click="criterion.mode = 'service'">业务中断</button>
            </div>
            <label v-if="criterion.mode === 'degradation'" class="rain-geom"><input v-model="criterion.degDb" placeholder="1" spellcheck="false" /><i>dB</i></label>
            <span v-if="criterion.mode === 'geometric'" class="so-read-k" data-i18n-skip>θ_th = θ_3dB</span>
            <span v-else-if="criterion.mode === 'degradation'" class="seg nseg" role="radiogroup" aria-label="门限预设">
              <button v-for="p in DEG_PRESETS" :key="p" type="button" class="sg" role="radio" :aria-checked="criterion.degDb === p" :class="{ on: criterion.degDb === p }" @click="criterion.degDb = p">{{ p }} dB</button>
            </span>
          </div>
        </div>

        <div class="rain-grid">
          <StationGrid
            ref="stationGridRef" grid-id="sun.stations" :stations="stations" :fields="fields" :groups="GRID_GROUPS" :freeze-keys="false"
            single-site :focus-id="selectedId"
            @xlsx-done="onGridXlsx"
            :cities="cities" :city-search="citySearch" :auto-geo="autoGeo" :ghost-of="ghostOf"
            :extra-values="extraValues" :cell-class="cellClassFn" label="地球站"
            @row-focus="onRowFocus"
          />
        </div>

      </section>

      <!-- ③ 结果 -->
      <aside class="lb-col lb-result" :class="{ resizing: resResizing }" :style="{ width: resultWidth + 'px' }">
        <div class="lb-cfg-resizer so-res-resizer" title="拖动调整栏宽" @mousedown.prevent="startResize('res', $event)"></div>
        <div class="lb-col-hd">
          <span class="lb-cfg-hd-t"><Icon name="sun" :size="14" /> 结果</span>
          <select v-model="selectedId" class="rain-sel">
            <option v-for="(row, i) in stations" :key="row._id" :value="row._id" data-i18n-skip>{{ stationLabel(row, i) }}</option>
          </select>
        </div>
        <div class="lb-result-bd">
          <!-- 不挂 data-i18n-skip：引擎报错串是固定文案，交给呈现层查词典（词条在 uiDict.data.js 的 EXACT）。
               词典里没有的串原样返回，与挂 skip 时的表现一致。 -->
          <template v-if="sections.length">
            <section v-for="sec in sections" :key="sec.key" class="so-sec">
              <h3 class="so-sec-t"><span>{{ sec.label }}</span> <b data-i18n-skip>{{ sec.r.equinoxDate }}</b></h3>
              <div v-if="sec.data.error" class="rain-err">{{ sec.data.error }}</div>
              <template v-else>
                <div v-if="sec.r.status === 'partial'" class="rain-err">
                  <span>{{ sec.r.model.propagationFailed ? '轨道传播失败' : '星历覆盖不完整' }}</span>
                  <b data-i18n-skip>{{ sec.r.coverageDays }}/{{ sec.r.scanDays }} d</b>
                  <template v-if="sec.r.partialDays"> · <span>部分覆盖</span> <b data-i18n-skip>{{ sec.r.partialDays }} d</b></template>
                </div>
                <div v-if="sec.r.status === 'insufficient-range'" class="rain-err">搜索范围不足</div>
                <div v-for="warning in sec.r.model.ephemWarnings" :key="warning" class="rain-err">{{ warning }}</div>
                <div class="cards">
                  <div class="card"><i>日凌区间</i><b data-i18n-skip>{{ sec.span }}</b></div>
                  <div class="card"><i>事件次数 / UTC 天数</i><b data-i18n-skip>{{ sec.data.eventCount }} / {{ sec.data.days }}</b></div>
                  <div class="card"><i>累计时长</i><b data-i18n-skip>{{ fx(sec.data.totalSec / 60, 2) }} min</b></div>
                  <div class="card"><i>单次最长</i><b data-i18n-skip>{{ sec.data.rows.find(d => d.isPeak)?.durStr || sec.r.maxDurationStr }}</b></div>
                  <div class="card" title="分点日模型"><i>主轴对准恶化上限</i><b data-i18n-skip>{{ sec.r.model.boresightDeg }} dB</b></div>
                  <div class="card" title="实测半功率全宽，缺省 70λ/D"><i>3 dB 波束宽</i><b data-i18n-skip>{{ sec.r.model.beamWidth3dB }}°</b></div>
                  <div class="card" title="分点日模型"><i>门限角</i><b data-i18n-skip>{{ sec.r.thresholdAngle }}°</b></div>
                  <div v-if="sec.r.satAz != null" class="card" :title="localStamp(sec.r.model.referenceMs)"><i>卫星指向</i><b data-i18n-skip>Az {{ sec.r.satAz }}° · El {{ sec.r.satEl }}°</b></div>
                  <div class="card" v-if="sec.r.model.criterion === 'service'"><i>晴空余量</i><b data-i18n-skip>{{ sec.r.model.marginDb }} dB</b></div>
                  <div class="card" v-else><i>判据</i><b data-i18n-skip>{{ sec.r.model.criterion === 'geometric' ? 'θ_th = θ_3dB' : '≥' + sec.r.model.degThreshold + ' dB' }}</b></div>
                  <div class="card"><i>接收系统噪声温度</i><b data-i18n-skip>{{ sec.r.model.sysTemp }} K</b></div>
                  <div class="card" title="分点日模型"><i>太阳亮温</i><b data-i18n-skip>{{ sec.r.model.solarTemp }} K</b><span v-if="f107Line(sec.r.model)" class="card-u" data-i18n-skip>{{ f107Line(sec.r.model) }}</span></div>
                  <div v-if="sec.r.satSource === 'ephemeris' && sec.r.satLonEff != null" class="card" :title="localStamp(sec.r.model.referenceMs)"><i>星下点</i><b data-i18n-skip>{{ sec.r.satLonEff }}°E</b></div>
                </div>
                <div v-if="sec.data.rows.length" class="tblwrap">
                  <table class="tbl">
                    <thead>
                      <tr>
                        <th class="c">#</th>
                        <th>日期</th>
                        <th class="r">开始 <span data-i18n-skip>({{ sec.data.tzLabel }})</span></th>
                        <th class="r">峰值</th>
                        <th class="r">结束</th>
                        <th class="r">时长</th>
                        <th class="r">峰值恶化 dB</th>
                        <th v-if="sec.r.model.criterion === 'service'" class="r">C/(N+I) Δ dB</th>
                        <th class="r">最小夹角 °</th>
                        <th v-if="sceneApi" class="c"></th>
                        <th v-if="sec.hasAge" class="r" title="事件峰值时刻减轨道历元">距历元 d</th>
                        <th class="r">F10.7</th>
                        <th class="r">T☉ K</th>
                        <th class="r">θ_th °</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="d in sec.data.rows" :key="d.startMs" :class="{ peak: d.isPeak }">
                        <td class="c mono">{{ d.no }}</td>
                        <td class="mono" data-i18n-skip>{{ d.date }}<span v-if="d.isPeak" class="star" title="单次最长"> <Icon name="star" :size="12" /></span></td>
                        <td class="r mono" data-i18n-skip>{{ d.startDisp }}</td>
                        <td class="r mono strong" :title="d.orbitLabel" data-i18n-skip>{{ d.peakDisp }}</td>
                        <td class="r mono" data-i18n-skip>{{ d.endDisp }}</td>
                        <td class="r mono" data-i18n-skip>{{ d.durStr }}</td>
                        <td class="r mono" :class="degClass(d.peakDb)" data-i18n-skip>{{ d.peakDb }}</td>
                        <td v-if="sec.r.model.criterion === 'service'" class="r mono" data-i18n-skip>{{ fx(d.serviceDb, 2) }}</td>
                        <td class="r mono" data-i18n-skip>{{ d.sep }}</td>
                        <td v-if="sceneApi" class="c so-loc-td">
                          <button class="so-loc" title="在主窗口定位" :disabled="resultsStale || computing" @click="locateInMain(d)"><Icon name="locate-fixed" :size="12" /></button>
                        </td>
                        <td v-if="sec.hasAge" class="r mono" data-i18n-skip>{{ fx(d.epochAgeDays, 2) }}</td>
                        <td class="r mono" :title="[f107Line(d), d.f107Product, d.f107FetchedAt].filter(Boolean).join(' · ')" data-i18n-skip>{{ fx(d.f107, 2) }}</td>
                        <td class="r mono" data-i18n-skip>{{ fx(d.solarTemp, 0) }}</td>
                        <td class="r mono" data-i18n-skip>{{ fx(d.thresholdAngle, 3) }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <div v-else-if="!sec.r.status || sec.r.status === 'no-event'" class="so-empty"><p>本季无满足判据的日凌事件。</p></div>
              </template>
            </section>
          </template>
          <div v-else class="so-empty"><p>尚无计算结果。</p></div>
        </div>
      </aside>
    </div>

    <WinStatusBar :n="N" :busy="progress || (computing ? '计算中…' : '')" :stale="resultsStale" stale-title="计算输入已被修改，结果对应修改前的参数">
      <span v-if="!api" class="lb-hint"><Icon name="alert-triangle" :size="12" /> 需在桌面客户端中运行</span>
    </WinStatusBar>
    <LbVersionsDialog v-model:open="verDlg.open" ns="sun" :cfg-id="verDlg.id" :cfg-name="verDlg.name" @restore="restoreVersion" @duplicate="duplicateVersion" />
    <ConfirmDialog />
  </div>
</template>

<style scoped>
/* 窗口骨架（.lb-shell / .lb-body / .lb-col / .lb-side / .lb-mini…）在 styles/lbworkbench.css，此处只留本窗的变体 */
.lb-shell { font-size: var(--fs-4); overflow: hidden; }

.lb-configs { flex: none; border-right: 1px solid var(--border); background: var(--surface); }
.lb-result { flex: none; border-left: 1px solid var(--border); background: var(--surface); }

/* 结果栏贴窗口右沿，拖宽缝在左缘（startResize 的取负与之配套） */
.so-res-resizer { right: auto; left: 0; }

/* 功能区「数据」组的读数（F10.7 太阳射电流量）：运行时数据，口径在 title */
.so-reads { display: flex; flex-direction: column; justify-content: center; gap: 2px; padding: 0 4px; font-size: var(--fs-2); }
.so-read-l { display: flex; align-items: baseline; gap: 5px; white-space: nowrap; }
.so-read-l b { font-weight: 400; color: var(--text); font-family: var(--font-mono); }
.so-sf-err { color: var(--danger); }
.lbr-big.spin .app-icon { animation: ui-spin .7s linear infinite; transform-origin: 50% 50%; }
/* 逐日表行尾「在主窗口定位」：无框图标钮，悬停才显形 */
.tbl td.so-loc-td { padding: 0 4px; }
.so-loc { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 20px; padding: 0; border: 1px solid transparent; border-radius: var(--r-ctl); background: none; color: var(--text-faint); cursor: pointer; }
.so-loc:hover { color: var(--text); border-color: var(--border); background: var(--surface); }
.rain-sel { font: inherit; font-size: var(--fs-3); padding: 3px 6px; border: 1px solid var(--field-border); border-radius: var(--r-ctl); background-color: var(--surface-2); color: var(--text); margin-left: auto; max-width: 220px; }

/* 工具栏（两行：卫星 / 时间与判据） */
.rain-toolbar { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; padding: 6px 12px; border-bottom: 1px solid var(--border); background: var(--surface); }
/* 第二条工具条（年份 / 分点 / 判据）无栏头可对，保持原 8px 节奏：两行 = 8+24+8+24+8+1 = 73 */
.rain-toolbar + .rain-toolbar { padding-top: 8px; padding-bottom: 8px; }
.rain-seg-grp { flex: none; display: inline-flex; align-items: center; gap: 7px; }
.rain-seg-lb.nocap { text-transform: none; }
.rain-seg-lb { flex: none; white-space: nowrap; font-size: var(--fs-2); letter-spacing: var(--ls-label); color: var(--text-muted); text-transform: uppercase; }
/* 几何框是输入框不是按钮：与分段同高（--h-ctl，含描边）；底色 / 描边 / 悬停 / 焦点跟全局输入框一套（field-*），
   焦点环描整个框而不是框里的裸 input */
.rain-geom { flex: none; display: inline-flex; align-items: center; gap: 5px; height: var(--h-ctl); box-sizing: border-box; padding: 0 7px 0 8px; border: 1px solid var(--field-border); border-radius: var(--r-ctl); background: var(--field-bg); }
.rain-geom:hover { border-color: var(--field-border-hover); }
.rain-geom:focus-within { border-color: var(--accent-ui); background: var(--field-bg); }
.rain-geom:has(input:focus-visible) { outline: 2px solid var(--accent-ui); outline-offset: -1px; }
.rain-geom input:focus-visible { outline: none !important; }
.rain-geom:has(input:disabled), .rain-geom:has(input[readonly]) { background: var(--field-disabled-bg); border-color: var(--border); }
.rain-geom span { font-size: var(--fs-2); color: var(--text-muted); white-space: nowrap; }
.rain-geom input { width: 62px; padding: 0; border: 0; background: transparent; color: var(--text); font: inherit; font-size: var(--fs-3); text-align: right; outline: none; font-variant-numeric: tabular-nums; }
.rain-geom input:disabled, .rain-geom input[readonly] { color: var(--text-faint); }
.rain-geom i { font-style: normal; font-size: var(--fs-1); color: var(--text-faint); }
.so-name input { width: 132px; text-align: left; }
.chips { display: inline-flex; gap: 5px; }

/* 卫星检索 */
.so-sat { position: relative; }
.so-search { position: relative; display: inline-flex; }
.so-search input { font: inherit; font-size: var(--fs-3); height: var(--h-ctl); width: 150px; padding: 0 8px; border: 1px solid var(--field-border); border-radius: var(--r-ctl); background-color: var(--field-bg); color: var(--text); outline: none; }
.so-drop { position: absolute; top: calc(100% + 3px); left: 0; min-width: 380px; max-height: 300px; overflow-y: auto; z-index: var(--z-pop); background: var(--bg); border: 1px solid var(--border-strong); box-shadow: var(--shadow-2); border-radius: var(--r-box); padding: 3px; animation: ui-float-in var(--dur-2) var(--ease-out); }
.so-drop-i { display: flex; align-items: baseline; gap: 5px; padding: 4px 8px; cursor: pointer; font-size: var(--fs-3); color: var(--text-muted); border-radius: var(--r-ctl); white-space: nowrap; }
.so-drop-i:hover { background: var(--wash-hover); color: var(--text); }
.so-drop-i.dim { color: var(--text-faint); cursor: default; }
.so-drop-i b { font-weight: 600; color: var(--text); }
.so-d { color: var(--text-faint); }
.so-n { font-family: var(--font-mono); color: var(--text-faint); }
.so-g { margin-left: auto; color: var(--text-faint); font-size: var(--fs-2); }
.so-tag { font-size: var(--fs-1); padding: 0 5px; border: 1px solid var(--border); border-radius: var(--r-ctl); color: var(--text-faint); }
.so-tag.igso { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 45%, transparent); }

/* 读数行（含运行时数据，口径说明在 title） */
.so-read { flex: none; display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-3); color: var(--text-muted); }
.so-read-k { font-size: var(--fs-2); color: var(--text-faint); white-space: nowrap; }
.so-read b { font-family: var(--font-mono); font-weight: 400; color: var(--text); }

.rain-grid { flex: 1 1 auto; min-height: 0; min-width: 0; overflow: hidden; display: flex; padding: 8px; }
.rain-grid > * { flex: 1 1 auto; min-height: 0; min-width: 0; }

/* 结果栏 */
.lb-result-bd { flex: 1 1 auto; overflow: auto; padding: 10px; }
.so-sec + .so-sec { margin-top: 18px; border-top: 1px solid var(--border); padding-top: 14px; }
.so-sec-t { margin: 0 0 8px; font-family: var(--font-serif); font-size: var(--fs-5); font-weight: 600; color: var(--text); }
.so-sec-t b { font-family: var(--font-mono); font-weight: 400; font-size: var(--fs-3); color: var(--text-faint); margin-left: 6px; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 6px; margin-bottom: 12px; }
.card { border: 1px solid var(--border); background: var(--bg); padding: 6px 9px; border-radius: var(--r-ctl); display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.card i { font-style: normal; font-size: var(--fs-1); color: var(--text-faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card-u { font-size: var(--fs-1); color: var(--text-faint); font-family: var(--font-mono); overflow-wrap: anywhere; }
.card b { font-weight: 600; font-size: var(--fs-3); color: var(--text); font-family: var(--font-mono); }

/* 540 px 默认栏优先呈现到最小夹角，跨日时间、英文与逐事件模型可横滚。 */
.tblwrap { overflow-x: auto; }
.tbl { width: 100%; min-width: 520px; border-collapse: collapse; font-size: var(--fs-3); }
.tbl td, .tbl th { white-space: nowrap; }
.tbl th { text-align: left; color: var(--text-muted); font-weight: 500; border-top: 2px solid var(--border-strong); border-bottom: 1px solid var(--border-strong); padding: 5px 4px; }
.tbl td { padding: 4px; border-bottom: 1px solid var(--border); }
.tbl tr:last-child td { border-bottom: 2px solid var(--border-strong); }
.tbl .r { text-align: right; }
.tbl .c { text-align: center; }
.tbl .mono { font-family: var(--font-mono); }
.tbl .strong { font-weight: 600; }
.tbl tr.peak td { background: var(--surface-2); }
.star { color: var(--warn); }
.v-ok { color: var(--ok); }
.v-warn { color: var(--warn); }
.v-danger { color: var(--danger); }

/* 空态（P14）：居中一句，距栏头底线 18px（外层 10 + 8） */
.so-empty { padding: 8px 6px; text-align: center; color: var(--text-faint); font-size: var(--fs-3); line-height: 1.7; }
.so-empty p { margin: 0; }
.rain-err { color: var(--danger); font-size: var(--fs-4); padding: 16px 8px; }

</style>
