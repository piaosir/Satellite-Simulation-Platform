// 可见性分析（复刻 STK Access / Coverage）—— 组合式逻辑层（仿 useBeamSynth）。
// 职责：面板状态 + 目标点归约 + 单时刻可见性计算（recompute）+ 地图叠加 spec（overlaySpec）+ KPI 摘要 + 结果排序。
// 卫星集来源可选（satSrc）：''=当前显示的星（跟随星座视图）| 'g:<key>'=内置分组（g:custom=自定义卫星）| 's:<id>'=卫星组 | 't:tree'=卫星天线树。
// 非空来源由宿主异步解析成 entries 缓存，getSatSet 统一吐当前生效的集；本面板不自持临时组。
// 纯几何在 visibility.js；本层只做编排与宿主接线，宿主能力全经参数注入。
//
// 交付节奏：P1 = 瞬时可见（本文件）。P2 时段表 / P3 覆盖热力图 复用同一「选目标 → 算仰角」地基。
//
// 星历点序列星：ents 一律带上 eph（瞬时 / 过境走 satPos.propOf；覆盖核只读 rec，故覆盖 ents 的 rec 直接放 propOf 的传播体）。
import { ref, shallowRef, computed, watch, toRaw } from 'vue'
import sat from '../constellation/satellite.js'
// 航迹目标的载具位置（排得出时刻的航迹：起始 + 速度 / 航点定了时刻）；相对路径，node 单测直接 import 本文件时也解析得到
import { trajStateAt, makeTrajState, trajEndMs } from '../../../packages/core/models/trajKinematics.mjs'
import { overlaysOf, propOf } from '../constellation/satPos.js'
import { computeVisibility, accessWindows, orbitCanReach, ringCentroid, timeCoverage, accessMinDetectMs } from './visibility.js'
import { makeCoverageGrid, createCoverageRun, buildCoverageFillBands, estimateCoverageWork, fomMeta, COVERAGE_FOMS } from './coverageGrid.js'
import { schemeColorsRGB } from '../grd/colormap.js'
import { geoSlotOfSatrec } from '../../shared/geoSlot.js'
import { normTzMode } from '../../shared/tz.js'

const KEY = 'globe3d/visibility'

// 叠加层配色：目标=冷 cyan（观测者/参考，避开告警暖黄，不与 --warn 打架）、可见星=绿(--ok)、悬停=亮白(--accent)
const TARGET_HEX = 0x35c7e0
const TARGET_PX = 5              // 目标点圆点半径（屏幕 px）：观测参考点，收敛到与拖拽手柄同档，不喧宾夺主盖过可见星
const VIS_HEX = 0x4caf82
const VIS_CSS = '#4caf82'
const HL_HEX = 0xefeae0

// 轨道类别（按轨道高度粗分）：供 KPI 分布与结果表标签
export const orbitClass = (altKm) => (!Number.isFinite(altKm) ? '—' : altKm < 2000 ? 'LEO' : altKm < 34000 ? 'MEO' : altKm < 37000 ? 'GEO' : 'HEO')

export function useVisibility({
  getStations, getPoints, getTrajectories, getPolys, getSatSet,
  calcAt, ccTimeAt, isCustomEntry, refresh, drawCov, setCovAlpha
}) {
  const clampN = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)
  const open = ref(false)
  const satSrc = ref('')             // 卫星集来源：''=当前显示 | 'g:<key>'=内置分组 | 's:<id>'=卫星组 | 't:tree'=卫星天线树（解析在宿主）
  const minElev = ref(5)             // 仰角门限（度）
  const targetKind = ref('')         // 'station' | 'point' | 'traj' | 'poly'
  const targetId = ref('')
  const results = ref([])            // 可见星清单（最近一次 recompute，已按仰角降序）
  const hoveredId = ref('')          // 悬停行 → 地图高亮该星（brush-and-link）
  const sortKey = ref('elev')        // 结果表排序：'elev' | 'range' | 'name' | 'class'
  const iconSize = ref(12)           // 星下点图标大小（星多时调小缓解重叠）
  const showName = ref(false)        // 显示卫星名（默认关——Starlink 等星多时名字会糊成一片）
  const nameSize = ref(10)           // 卫星名字号（显示名字时可调）
  const nameBold = ref(false)        // 卫星名粗体（与字号同走 satLayer.sats 的 labelBold）
  const iconColor = ref('#4caf82')   // 星下点图标 / 名字颜色（可自定义；3D 与 2D 一致）
  const showLines = ref(true)        // 3D 目标→卫星视线连线（星多时连线糊成扇面，可关）
  // ACCESS 时段过境（P2）
  const mode = ref('now')            // 'now'=瞬时可见 | 'access'=时段过境
  const horizonH = ref(24)           // 时段时窗（小时）
  const accessRows = shallowRef([])   // 过境窗口 [{noradId,name,group,windows}]：整份替换、不深度代理
  const accessResults = computed(() => accessStale.value ? [] : accessRows.value)
  const accessBusy = ref(false)
  const accessMsg = ref('')
  const accessHorizonMin = ref(24 * 60)   // 上次计算【实际使用】的时窗（分）——clamp 后的真值，供时间覆盖分母与甘特横轴（不随输入框漂移）
  const accessBaseMs = ref(0)             // 上次计算的时窗起点（绝对 ms，=按下「计算过境」时的仿真时钟）；0=尚未计算。表格/时间轴/导出的绝对时刻全锚在它上
  const followTimeline = ref(false)
  const accessTz = ref('local')           // 过境时刻显示时区档位：'local' 本机 | 'utc' | 数字＝固定偏移(分)，口径见 shared/tz.js（导出 Excel 恒双时区，此档位只管屏上）
  const accOrder = ref('time')            // 过境表行序：'time'=全星按 AOS 混排（带日期分隔）| 'sat'=按星分组（与甘特同序）
  const accessScanned = ref(0)            // 上次计算实际扫描的候选星数（粗筛后），供导出摘要
  // ==================== 覆盖分析（Coverage / FOM）——「覆盖」模式（复刻 STK Coverage，与 access 同级）====================
  const covRegionKind = ref('global')   // 区域：'global' 全球 | 'bounds' 自定义边界 | 'poly' Polygon 区域
  const covLatMin = ref(-60), covLatMax = ref(60), covLonMin = ref(-180), covLonMax = ref(180)
  const covPolyId = ref('')             // poly 区域选中的 Polygon id
  const covStep = ref(5)                // 网格步长（度）
  const covHorizonH = ref(6)            // 分析时窗（小时）——覆盖计算重，默认比 access 短
  const covSample = ref(60)             // 时间采样步长（秒）
  const covFom = ref('percent')         // 当前显示的 FOM
  const covScheme = ref('turbo')        // 配色方案
  const covAlpha = ref(0.82)            // 热力图透明度
  const covBands = ref(12)              // 分带档数
  const covBusy = ref(false)
  const covMsg = ref('')
  const covResult = shallowRef(null)    // 结果：{ N, cells, step, T, sampleSec, minElevDeg, satActive, fom:{...} }（重数据，整体替换、不深度响应）
  const covData = computed(() => covStale.value ? null : covResult.value)

  // ---- 航迹目标随时刻移动（2026-09-24）：航迹排得出时刻（起始 + 速度，或航点定了时刻）时，目标 = 那一刻载具所在的一点
  //      （飞行带实际高度，观测者按大地高算仰角）；排不出时刻的航迹照旧是整条航线的航点串（任一点可见即算可见）----
  const _vst = makeTrajState()
  function movingTraj() {
    if (targetKind.value !== 'traj' || !targetId.value) return null
    const t = (getTrajectories() || []).find((x) => x.id === targetId.value)
    if (!t) return null
    const raw = toRaw(t)
    return Number.isFinite(trajEndMs(raw)) ? raw : null
  }
  function vehicleTargetAt(t, tMs, st) {
    trajStateAt(t, tMs, st)
    return st.ok ? [{ lat: st.lat, lon: st.lon, altKm: t.kind === 'flight' ? st.altM / 1000 : 0 }] : []
  }

  // ---- 目标点集归约（站/点=1 个；航迹=点串或此刻载具那一点；Polygon=质心）----
  function targetPoints() {
    const kind = targetKind.value, id = targetId.value
    if (!kind || !id) return []
    if (kind === 'station') { const s = (getStations() || []).find((x) => x.id === id); return s && Number.isFinite(s.lat) && Number.isFinite(s.lon) ? [{ lat: s.lat, lon: s.lon }] : [] }
    if (kind === 'point') { const p = (getPoints() || []).find((x) => x.id === id); return p && Number.isFinite(p.lat) && Number.isFinite(p.lon) ? [{ lat: p.lat, lon: p.lon }] : [] }
    if (kind === 'traj') {
      const mt = movingTraj()
      if (mt) return vehicleTargetAt(mt, calcAt().getTime(), _vst)
      const t = (getTrajectories() || []).find((x) => x.id === id); return t && Array.isArray(t.pts) ? t.pts.filter((q) => Number.isFinite(q.lat) && Number.isFinite(q.lon)).map((q) => ({ lat: q.lat, lon: q.lon })) : []
    }
    // Polygon 的代表点 = 球面面积质心（建链模块 pgCentroid 同一口径；跨日界线成立，凹多边形落区外改取区内点）
    if (kind === 'poly') { const pg = (getPolys() || []).find((x) => x.id === id); const c = pg && Array.isArray(pg.pts) ? ringCentroid(pg.pts) : null; return c ? [c] : [] }
    return []
  }
  const hasTarget = computed(() => !!(targetKind.value && targetId.value))

  // 跟踪几何定义而非逐拍位置。航迹在仿真时钟推进时仍按计算时的时窗解释，改航点或排程才失效。
  function polygonPoints(id) {
    const pg = id && (getPolys() || []).find((x) => x.id === id)
    return Array.isArray(pg?.pts) ? pg.pts.map((q) => Array.isArray(q) ? [q[0], q[1]] : [q?.lon, q?.lat]) : []
  }
  const targetGeometry = computed(() => {
    const kind = targetKind.value, id = targetId.value
    if (!kind || !id) return ''
    if (kind === 'poly') return JSON.stringify(polygonPoints(id))
    if (kind === 'traj') {
      const t = (getTrajectories() || []).find((x) => x.id === id)
      return t ? JSON.stringify([t.kind, t.t0Ms, t.speedKmh, t.cruiseAltM, t.climbRateMs, t.glideDeg, t.model?.id,
        (t.pts || []).map((q) => [q.lat, q.lon, q.altM, q.tMs])]) : ''
    }
    return JSON.stringify(targetPoints())
  })

  // ---- 卫星集（getSatSet 按 satSrc 吐当前生效的集）----
  const satCount = ref(0)   // recompute 里实时更新（集本体非响应式，computed 追踪不到其变化）
  // 换星历时同号卫星会换传播体。只比较传播体及叠加表身份，避免序列化整张星历表或 SGP4 每拍更新的中间量。
  const propIds = new WeakMap()
  let nextPropId = 0
  function propId(prop) {
    if (!prop) return 0
    const obj = toRaw(prop)
    if (!propIds.has(obj)) propIds.set(obj, ++nextPropId)
    return propIds.get(obj)
  }
  const satSignature = computed(() => JSON.stringify((getSatSet() || []).map((e) => {
    const p = propOf(e)
    return [e.noradId, e.ccRef, propId(p), p?.jdsatepoch, p?.__fix?.r, overlaysOf(p)?.map(propId)]
  })))

  // ---- 计算可见性（单时刻）----
  function recompute() {
    if (!open.value) { results.value = []; satCount.value = 0; return }
    const src = getSatSet() || []
    satCount.value = src.length
    // 恢复面板时卫星集仍在加载，宿主的站址/点标记库也可能尚未初始化。
    if (!src.length || mode.value === 'coverage') { results.value = []; return }
    const tp = targetPoints()
    if (!tp.length) { results.value = []; return }
    const now = calcAt(), gmst = sat.gstime(now)
    const ccNow = ccTimeAt(now), ccGmst = sat.gstime(ccNow)
    // slot＝GEO 定点标注（geoSlotOfSatrec 结果缓存在 rec 上，逐拍重算只是一次属性读取），随结果行透传到表/叠加层
    // eph＝星历点序列星的采样表（没有 rec；computeVisibility 经 propOf 取位）
    const ents = src.map((e) => ({ rec: e.rec, eph: e.eph, name: e.name, noradId: e.noradId, group: e.group, slot: geoSlotOfSatrec(e.rec), _cc: !!isCustomEntry(e) }))
    results.value = computeVisibility(ents, tp, { now, gmst, ccNow, ccGmst }, Number(minElev.value) || 0)
  }

  // ---- 结果表排序视图（recompute 已按仰角降序；此处按用户选择重排展示，不改底层）----
  const sortedResults = computed(() => {
    const rs = results.value.slice(), k = sortKey.value
    if (k === 'range') rs.sort((a, b) => a.rangeKm - b.rangeKm)
    else if (k === 'name') rs.sort((a, b) => String(a.name).localeCompare(String(b.name)))
    else if (k === 'class') rs.sort((a, b) => (b.altKm || 0) - (a.altKm || 0))
    return rs   // 'elev' 保持底层仰角降序
  })

  // ---- KPI 摘要（当前可见数、最高仰角星、轨道类别分布）----
  const kpi = computed(() => {
    const rs = results.value
    if (!rs.length) return { count: 0, top: null, classes: [] }
    const cm = {}
    for (const r of rs) { const c = orbitClass(r.altKm); cm[c] = (cm[c] || 0) + 1 }
    const classes = ['LEO', 'MEO', 'GEO', 'HEO'].filter((c) => cm[c]).map((c) => ({ c, n: cm[c] }))
    return { count: rs.length, top: rs[0], classes }
  })

  // ---- ACCESS KPI：时间覆盖（严口径）——全部过境窗口在相对时间轴上【合并去重】后的可见时长 ÷ 实际时窗 ----
  // 附最长中断（含首尾）与过境计数。纯汇总，随 accessResults 变，不触发重算。
  // minDetectS = 本次过境检测的最短可检出过境时长（s）：唯一访问引擎的峰值精炼精度决定，结果区只出这个数
  const accessKpi = computed(() => {
    const tc = timeCoverage(accessResults.value, accessHorizonMin.value)
    let passes = 0
    for (const s of accessResults.value) passes += (s.windows || []).length
    return { ...tc, sats: accessResults.value.length, passes, minDetectS: accessMinDetectMs() / 1000 }
  })

  // ---- 极坐标 sky 图：方位=角向(自正北顺时针)、仰角=离心(天顶在圆心、地平在外圈)；viewBox 100×100、中心(50,50)、R=44 ----
  const skyPoints = computed(() => results.value.map((r) => {
    const rr = 44 * Math.max(0, 90 - r.elevDeg) / 90, a = r.azDeg * Math.PI / 180
    return { noradId: r.noradId, name: r.name, x: 50 + rr * Math.sin(a), y: 50 - rr * Math.cos(a), hi: r.elevDeg >= 45 }
  }))
  const skyThrR = computed(() => 44 * Math.max(0, 90 - (Number(minElev.value) || 0)) / 90)

  // 地图叠加提供目标点、星名与 2D 星下点图标；可见星的 3D 星下点、在轨点和视线由宿主 computeVisibilityGeometry 提交。
  // key＝卫星身份串（宿主 satIdOf 同一口径）：宿主按它与聚焦 / 天线树卫星的图标归并（viz/constellation/satMarkMerge.js）
  function overlaySpec() {
    if (!open.value || mode.value === 'coverage') return null   // 覆盖模式：只留热力图，不画目标点/可见星标记
    const dots = [], sats = []
    for (const t of targetPoints()) dots.push({ lon: t.lon, lat: t.lat, color: TARGET_HEX, px: TARGET_PX, r: TARGET_PX * 0.0018 })
    const hid = String(hoveredId.value || '')
    const m = /^#?([0-9a-f]{6})$/i.exec(String(iconColor.value || '')), iconHex = m ? parseInt(m[1], 16) : VIS_HEX
    for (const r of results.value) {
      if (!Number.isFinite(r.subLon) || !Number.isFinite(r.subLat)) continue
      const hot = hid && String(r.noradId) === hid
      const nm = r.slot ? r.name + ' ' + r.slot : r.name   // GEO 星地图标签带定点经度
      sats.push({ lon: r.subLon, lat: r.subLat, altKm: r.altKm, name: (showName.value || hot) ? nm : '', color: hot ? HL_HEX : iconHex, nameColor: hot ? '#efeae0' : (iconColor.value || VIS_CSS), iconSize: Number(iconSize.value) || 12, labelSize: Number(nameSize.value) || 10, labelBold: !!nameBold.value, labelShow: showName.value || hot, iconShow: true, key: r.noradId ? 'n:' + r.noradId : 'm:' + r.name })
    }
    return (dots.length || sats.length) ? { dots, sats } : null
  }
  // 悬停某行 → 地图高亮该星（brush-and-link）
  function setHover(noradId) { const v = noradId == null ? '' : String(noradId); if (v !== hoveredId.value) { hoveredId.value = v; refresh() } }

  function setTarget(kind, id) { targetKind.value = kind || ''; targetId.value = id || '' }
  function setSort(k) { sortKey.value = k }

  // ---- ACCESS：几何粗筛（剔到不了目标纬度的星）→ 分帧扫描过境（不冻结 UI + 进度）。大星座（Starlink ~1 万）也能算。----
  const ACCESS_MAX_SATS = 20000   // 粗筛后仍超此数才拦（防极端）；分帧异步避免长扫描冻结页面
  let _accToken = 0               // 取消令牌：重复点击/参数变时作废上一次分帧扫描
  // 「计算过境」那一刻的输入快照：结果表 / 导出 Excel 的目标名、门限、卫星集一律读它，不读界面当前值
  // （否则改了目标或门限后不重算就导出，表头写着新目标、数据却是旧目标的过境——张冠李戴）。
  // 输入指纹与快照不符 → accessStale 亮「输入已变」。
  const accessMeta = shallowRef(null)
  const accessInput = computed(() => JSON.stringify([targetKind.value, targetId.value, targetGeometry.value, Number(minElev.value) || 0, Number(horizonH.value) || 24, satSrc.value]) + satSignature.value)
  const accessStale = computed(() => !!accessMeta.value && !accessBusy.value && accessMeta.value.sig !== accessInput.value)
  function computeAccess(extra) {
    // 连无效的新请求也必须取消旧批次，否则前一次定时器会把旧结果写回。
    const token = ++_accToken
    accessBusy.value = false; accessRows.value = []; accessMeta.value = null; accessScanned.value = 0
    const tp = targetPoints()
    if (!tp.length) { accessMsg.value = '未选择分析目标。'; return }
    const srcAll = getSatSet()
    if (!srcAll?.length) { accessMsg.value = srcAll ? '卫星集为空' : ''; return }
    // 移动的航迹目标：扫描时窗里每一刻取载具那一点（观测者按真实时刻缓存在 accessWindows 里）
    const mt = movingTraj()
    const mst = makeTrajState()
    const targetsAt = mt ? (tMs) => vehicleTargetAt(mt, tMs, mst) : null
    // 几何粗筛按【最容易够到】的那一点（|纬度| 最小）：点串 / 移动目标上任一点可见即算可见，只看第一点会误杀
    const route = mt ? (mt.pts || []).filter((q) => q && Number.isFinite(q.lat) && Number.isFinite(q.lon)) : []
    const pool = route.length ? route : tp
    // 大圆段在同一半球内往极向拱，最低 |纬度| 在端点；跨赤道的段中途经过 0°
    const crossEq = route.some((q, i) => i > 0 && (q.lat < 0) !== (route[i - 1].lat < 0))
    const tgtLat = crossEq ? 0 : pool.reduce((a, q) => (Math.abs(q.lat) < Math.abs(a) ? q.lat : a), pool[0].lat)
    const me = Number(minElev.value) || 0
    const src = srcAll.filter((e) => orbitCanReach(e.rec, tgtLat, me))   // 几何粗筛（不传播）
    if (src.length > ACCESS_MAX_SATS) { accessMsg.value = `候选 ${src.length} 颗，超过上限。`; return }
    accessBusy.value = true; accessMsg.value = `扫描过境… 0 / ${src.length}`
    const now = calcAt(), ccNow = ccTimeAt(now)
    const H = Math.max(0.5, Math.min(168, Number(horizonH.value) || 24)) * 3600
    accessHorizonMin.value = H / 60   // 钉住本次实际时窗（输入框超范围被 clamp 时，分母/横轴仍与窗口口径一致）
    accessBaseMs.value = now.getTime()   // 钉住时窗起点：绝对时刻 = 起点 + 相对分钟（cc 星的窗口也按此轴换算，与甘特同轴）
    accessScanned.value = src.length
    const sig = accessInput.value
    accessMeta.value = {
      ...extra, sig, targetKind: targetKind.value, targetId: targetId.value, minElev: me, tp0: { lat: tp[0].lat, lon: tp[0].lon },
      satSrc: satSrc.value, satMembers: srcAll.map((e) => ({ noradId: String(e.noradId ?? ''), name: String(e.name || '') }))
    }
    if (!src.length) { accessBusy.value = false; accessMsg.value = '卫星集中没有轨道能覆盖该目标纬度的星'; return }
    // slot=GEO 定点标注，透传到过境表；eph=星历点序列表（accessWindows 经 propOf 取位）
    const ents = src.map((e) => ({ rec: e.rec, eph: e.eph, name: e.name, noradId: e.noradId, group: e.group, slot: geoSlotOfSatrec(e.rec), _cc: !!isCustomEntry(e) }))
    const BATCH = 400, out = []
    let i = 0
    const stepFn = () => {
      if (token !== _accToken) return   // 已被新的计算作废
      if (sig !== accessInput.value) { accessBusy.value = false; accessMeta.value = null; accessMsg.value = '输入已变'; return }
      try {
        const part = accessWindows(ents.slice(i, i + BATCH), tp, { now, ccNow }, H, me, { targetsAt })   // 唯一访问引擎：自适应步长，没有固定粗扫步长
        for (const s of part) out.push(s)
      } catch (e) { accessMsg.value = '计算失败：' + ((e && e.message) || e); accessBusy.value = false; accessMeta.value = null; return }
      i += BATCH
      if (i < ents.length) { accessMsg.value = `扫描过境… ${i} / ${ents.length}`; setTimeout(stepFn, 0) }
      else {
        out.sort((a, b) => a.windows[0].startMs - b.windows[0].startMs)
        accessRows.value = out; accessBusy.value = false
        accessMsg.value = out.length ? '' : `未来 ${Math.round(H / 3600)}h 内没有过境（门限 ${me}°）`
      }
    }
    setTimeout(stepFn, 20)
  }
  function setMode(m) { mode.value = (m === 'access' || m === 'coverage') ? m : 'now'; recompute(); drawCovNow(); refresh(); persist() }

  // ---- 覆盖分析（Coverage / FOM）：撒网格 → 对每胞元跑资产集可见性 → 汇成 FOM → 分帧异步（进度+取消）→ 热力图 ----
  const COV_MAX_WORK = 2.5e8   // 散射法计算量上限（≈传播×10 + 扫描）：超过请缩小（防冻结）。~对应上千万次传播、几十秒封顶
  let _covToken = 0
  const boundValue = (v) => v == null || String(v).trim() === '' ? NaN : Number(v)
  function covRegionValue() {
    const kind = covRegionKind.value
    if (kind === 'bounds') return { kind, latMin: boundValue(covLatMin.value), latMax: boundValue(covLatMax.value), lonMin: boundValue(covLonMin.value), lonMax: boundValue(covLonMax.value) }
    if (kind === 'poly') return { kind, id: covPolyId.value, poly: polygonPoints(covPolyId.value) }
    return { kind }
  }
  const covDomain = (d, meta) => (meta.fixedDomain ? meta.fixedDomain : null)
  const covBandsFor = (meta) => (meta.binary ? 2 : (Number(covBands.value) || 12))
  function covLayer() {
    const d = covData.value
    if (!d) return null
    const meta = fomMeta(covFom.value), values = d.fom[covFom.value]
    if (!values) return null
    const { fillBands, lo, hi } = buildCoverageFillBands({ cells: d.cells, step: d.step }, values, { scheme: covScheme.value, bands: covBandsFor(meta), domain: covDomain(d, meta), zeroTransparent: meta.zeroTransparent })
    return { id: 'covfom', name: 'Coverage', fillBands, alpha: Number(covAlpha.value) || 0.82, lo, hi, unit: meta.unit }
  }
  // 依当前模式/数据把热力图画上（或清掉）——统一出口，随算随画、切模式即显隐。
  // 不看面板开没开：热力图是算出来的场景内容（同对星壳层 / 环境场），离开视图照留，收走走「清除」（clearCoverage）
  function drawCovNow() {
    if (!drawCov) return
    drawCov((mode.value === 'coverage' && covData.value) ? covLayer() : null)
  }
  // 覆盖分析同口径：计算那一刻的参数指纹，参数改了不重算 → 「输入已变」
  const covInput = computed(() => JSON.stringify([covRegionValue(), Number(covStep.value) || 5, Number(covHorizonH.value) || 6, Number(covSample.value) || 60, Number(minElev.value) || 0, satSrc.value]) + satSignature.value)
  const covSig = ref('')
  const covStale = computed(() => !!covResult.value && covSig.value !== covInput.value)
  watch(covStale, drawCovNow)
  function computeCoverage() {
    const token = ++_covToken
    covBusy.value = false; covResult.value = null; drawCovNow()
    const region = covRegionValue()
    if (region.kind === 'poly' && !region.id) { covMsg.value = '未选择多边形。'; return }
    const grid = makeCoverageGrid(region, Number(covStep.value) || 5)
    if (grid.invalid) { covMsg.value = region.kind === 'poly' ? '多边形无效。' : '区域边界无效。'; return }
    if (!grid.cells.length) { covMsg.value = '该区域内没有网格单元。'; return }
    const srcAll = getSatSet()
    if (!srcAll?.length) { covMsg.value = srcAll ? '卫星集为空' : ''; return }
    const me = Number(minElev.value) || 0
    const horizonSec = clampN(Number(covHorizonH.value) || 6, 0.1, 168) * 3600
    const sampleSec = clampN(Number(covSample.value) || 60, 5, 600)
    const T0 = Math.floor(horizonSec / sampleSec) + 1
    if (estimateCoverageWork(grid.cells.length, srcAll.length, horizonSec, sampleSec) > COV_MAX_WORK) {
      covMsg.value = `计算量过大（${grid.cells.length.toLocaleString('en-US')} 格 × ${srcAll.length.toLocaleString('en-US')} 星 × ${T0.toLocaleString('en-US')} 采样）。`
      return
    }
    covSig.value = covInput.value
    covBusy.value = true; covMsg.value = `覆盖计算… 0 / ${T0}`
    const now = calcAt(), ccNow = ccTimeAt(now)
    // rec＝传播体：覆盖核只读 e.rec（orbitCanReach 对星历表按「不剔除」、posAt 认表），星历点序列星放 propOf 的表
    const ents = srcAll.map((e) => ({ rec: propOf(e), name: e.name, noradId: e.noradId, group: e.group, _cc: !!isCustomEntry(e) }))
    let run
    try { run = createCoverageRun(ents, grid, { now, ccNow }, { horizonSec, minElevDeg: me, sampleSec }) } catch (e) { covBusy.value = false; covMsg.value = '计算失败：' + ((e && e.message) || e); return }
    const T = run.T, perSample = Math.max(1, grid.cells.length * Math.max(1, run.activeCount))
    const BATCH = clampN(Math.round(3e6 / perSample), 1, 60)
    const stepFn = () => {
      if (token !== _covToken) return   // 已被新一次计算 / 取消作废
      if (covSig.value !== covInput.value) { covBusy.value = false; covMsg.value = '输入已变'; return }
      let done
      try { done = run.stepBatch(BATCH) } catch (e) { covBusy.value = false; covMsg.value = '计算失败：' + ((e && e.message) || e); return }
      if (done < T) { covMsg.value = `覆盖计算… ${done} / ${T}`; setTimeout(stepFn, 0) }
      else {
        covResult.value = run.finalize(); covBusy.value = false
        covMsg.value = covResult.value.satActive ? '' : '卫星集中没有轨道能覆盖该区域的星'
        drawCovNow()
      }
    }
    setTimeout(stepFn, 20)
  }
  function cancelCoverage() { _covToken++; covBusy.value = false; covMsg.value = '' }
  // 清除覆盖：作废在算的 + 丢结果 + 抹热力图（保留区域/网格/时窗等参数，可重新计算）
  function clearCoverage() { _covToken++; covBusy.value = false; covResult.value = null; covMsg.value = ''; drawCovNow() }
  // 图例 / KPI（随 FOM/配色/数据变，不触发重算）
  const covLegend = computed(() => {
    const d = covData.value
    if (!d) return null
    const meta = fomMeta(covFom.value), values = d.fom[covFom.value], dom = covDomain(d, meta)
    let lo, hi
    if (dom) { lo = dom[0]; hi = dom[1] } else {
      lo = Infinity; hi = -Infinity
      for (let i = 0; i < d.N; i++) { const v = values[i]; if (v !== v) continue; if (meta.zeroTransparent && v <= 1e-9) continue; if (v < lo) lo = v; if (v > hi) hi = v }
      if (!(lo <= hi)) { lo = 0; hi = 1 }
    }
    if (hi <= lo) hi = lo + 1
    const bands = covBandsFor(meta)
    return { lo, hi, bands, colors: schemeColorsRGB(covScheme.value, bands), unit: meta.unit, label: meta.label, time: !!meta.time }
  })
  // 覆盖模式 KPI。两个面积加权的百分比，口径必须分清（同为「%」但含义差一个量级）：
  //   timePct（时间覆盖 · 严口径）= Σ w·percent_i / Σ w —— 每格「被覆盖的时间占比」再按面积加权，
  //     即整个区域 × 整个时窗的【时空占比】；从不覆盖的格按 0 计入，不剔除。
  //   coverPct（覆盖面积 · 松口径）= 时窗内【曾经】被覆盖过的面积占比 —— 一格只被掠过一瞬也算满，
  //     故恒 ≥ timePct，只能回答「够不够得着」，不能当覆盖率用。
  //   worstPct = 全网格最小的时间覆盖（最差点），最严的那个读数：为 0 说明区域内存在从不被覆盖的点。
  // 加权用 cos φ（等经纬网格胞元面积 ∝ cos φ）。min/max/mean 仍按【当前选中的 FOM】统计（供图例读数）。
  const covKpi = computed(() => {
    const d = covData.value
    if (!d) return null
    const meta = fomMeta(covFom.value), values = d.fom[covFom.value], simple = d.fom.simple, pctF = d.fom.percent, cells = d.cells
    let wCov = 0, wTot = 0, wTime = 0, worst = Infinity, mn = Infinity, mx = -Infinity, sum = 0, cnt = 0
    for (let i = 0; i < d.N; i++) {
      const w = Math.cos(cells[i].lat * Math.PI / 180)
      wTot += w; if (simple[i] > 0) wCov += w
      const p = pctF[i]; if (p === p) { wTime += w * p; if (p < worst) worst = p }
      const v = values[i]; if (v !== v) continue
      if (meta.zeroTransparent && v <= 1e-9) continue
      if (v < mn) mn = v; if (v > mx) mx = v; sum += v; cnt++
    }
    return {
      timePct: wTot > 0 ? wTime / wTot : 0, worstPct: worst < Infinity ? worst : 0,
      coverPct: wTot > 0 ? wCov / wTot * 100 : 0,
      min: cnt ? mn : 0, max: cnt ? mx : 0, mean: cnt ? sum / cnt : 0, cells: d.N, unit: meta.unit, label: meta.label,
      minDetectS: Number.isFinite(d.minDetectSec) ? d.minDetectSec : null   // 区间精确核的最短可检出过境时长（s），随采样步长平方缩小
    }
  })

  // ---- 生命周期 ----
  function openPanel() { open.value = true; load(); recompute(); refresh(); drawCovNow() }
  // 关面板（真离开可见性视图；收起侧栏不走这里，见宿主按 sideCtx 的进出）：只撤目标点 / 可见星这层逐拍叠加。
  // 在算的覆盖不取消、热力图不撤 —— 原先这里作废令牌、清热力图，切走一下几十秒的覆盖计算就白算了，进度读数还停在半截
  function close() { open.value = false; hoveredId.value = ''; refresh() }

  watch([minElev, targetKind, targetId, targetGeometry], () => { if (open.value) { recompute(); refresh() } })
  watch([minElev, targetKind, targetId], persist)
  watch(satSrc, () => persist())   // 来源变：解析与重算在宿主（异步取星历），这里只存
  watch([accessTz, followTimeline, accOrder], () => persist()) // 时区/行序显示偏好：纯呈现层，只存不算
  watch([iconSize, showName, nameSize, nameBold, iconColor, showLines], () => { refresh(); persist() })   // 星下点样式/连线变：只重绘（不重算）+ 存
  watch([covFom, covScheme, covBands], () => { drawCovNow(); persist() })            // 换指标/配色/档数：只重建热力图（不重算）
  watch(covAlpha, () => { if (setCovAlpha) setCovAlpha(Number(covAlpha.value) || 0.82); persist() })
  watch([covRegionKind, covLatMin, covLatMax, covLonMin, covLonMax, covPolyId, covStep, covHorizonH, covSample], () => persist())   // 区域/参数变：仅存（需手动点「计算」）

  // ---- 持久化（目标选择 + 门限 + 排序 + 覆盖分析参数）----
  let _loaded = false
  function load() {
    if (_loaded) return
    _loaded = true
    try {
      const d = JSON.parse(localStorage.getItem(KEY) || 'null')
      if (d && typeof d === 'object') {
        if (Number.isFinite(d.minElev)) minElev.value = d.minElev
        if (typeof d.targetKind === 'string') targetKind.value = d.targetKind
        if (typeof d.targetId === 'string') targetId.value = d.targetId
        if (typeof d.sortKey === 'string') sortKey.value = d.sortKey
        if (Number.isFinite(d.iconSize)) iconSize.value = d.iconSize
        if (typeof d.showName === 'boolean') showName.value = d.showName
        if (Number.isFinite(d.nameSize)) nameSize.value = d.nameSize
        if (typeof d.nameBold === 'boolean') nameBold.value = d.nameBold
        if (typeof d.iconColor === 'string' && /^#[0-9a-f]{6}$/i.test(d.iconColor)) iconColor.value = d.iconColor
        if (typeof d.showLines === 'boolean') showLines.value = d.showLines
        if (typeof d.satSrc === 'string' && /^(|[gst]:[\w-]+)$/.test(d.satSrc)) satSrc.value = d.satSrc
        if (['now', 'access', 'coverage'].includes(d.mode)) mode.value = d.mode   // 记住上次模式（别每次都回瞬时可见）
        followTimeline.value = d.followTimeline === true
        if (d.accessTz != null) accessTz.value = normTzMode(d.accessTz, accessTz.value)
        if (d.accOrder === 'time' || d.accOrder === 'sat') accOrder.value = d.accOrder
        const c = d.cov
        if (c && typeof c === 'object') {
          if (['global', 'bounds', 'poly'].includes(c.regionKind)) covRegionKind.value = c.regionKind
          for (const [k, field] of Object.entries({ latMin: covLatMin, latMax: covLatMax, lonMin: covLonMin, lonMax: covLonMax })) {
            if (k in c) field.value = Number.isFinite(c[k]) ? c[k] : ''
          }
          if (typeof c.polyId === 'string') covPolyId.value = c.polyId
          if (Number.isFinite(c.step)) covStep.value = c.step
          if (Number.isFinite(c.horizonH)) covHorizonH.value = c.horizonH
          if (Number.isFinite(c.sample)) covSample.value = c.sample
          if (COVERAGE_FOMS.some((f) => f.key === c.fom)) covFom.value = c.fom
          if (typeof c.scheme === 'string') covScheme.value = c.scheme
          if (Number.isFinite(c.alpha)) covAlpha.value = c.alpha
          if (Number.isFinite(c.bands)) covBands.value = c.bands
        }
      }
    } catch { /* ignore */ }
  }
  function persist() {
    try {
      localStorage.setItem(KEY, JSON.stringify({
        minElev: Number(minElev.value) || 0, targetKind: targetKind.value, targetId: targetId.value, sortKey: sortKey.value, mode: mode.value, accessTz: accessTz.value, followTimeline: followTimeline.value, accOrder: accOrder.value,
        iconSize: Number(iconSize.value) || 12, showName: !!showName.value, nameSize: Number(nameSize.value) || 10, nameBold: !!nameBold.value, iconColor: iconColor.value,
        showLines: !!showLines.value, satSrc: satSrc.value,
        cov: {
          regionKind: covRegionKind.value, latMin: boundValue(covLatMin.value), latMax: boundValue(covLatMax.value), lonMin: boundValue(covLonMin.value), lonMax: boundValue(covLonMax.value),
          polyId: covPolyId.value, step: Number(covStep.value) || 5, horizonH: Number(covHorizonH.value) || 6, sample: Number(covSample.value) || 60,
          fom: covFom.value, scheme: covScheme.value, alpha: Number(covAlpha.value) || 0.82, bands: Number(covBands.value) || 12
        }
      }))
    } catch { /* ignore */ }
  }

  return {
    open, minElev, targetKind, targetId, results, sortedResults, hoveredId, sortKey,
    hasTarget, satCount, kpi, skyPoints, skyThrR,
    mode, horizonH, accessResults, accessBusy, accessMsg, accessHorizonMin, accessBaseMs, accessTz, followTimeline, accOrder, accessScanned, accessKpi, computeAccess, setMode, accessMeta, accessStale, covStale,
    iconSize, showName, nameSize, nameBold, iconColor, showLines, satSrc,
    // 覆盖分析（Coverage）
    covRegionKind, covLatMin, covLatMax, covLonMin, covLonMax, covPolyId, covStep, covHorizonH, covSample,
    covFom, covScheme, covAlpha, covBands, covBusy, covMsg, covData, covLegend, covKpi,
    computeCoverage, cancelCoverage, clearCoverage, covFoms: COVERAGE_FOMS,
    targetPoints, recompute, overlaySpec, setHover, setTarget, setSort, openPanel, close
  }
}
