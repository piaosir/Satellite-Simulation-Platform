// 性能指标表（SATSOFT Performance Table）：独立站点库 + 逐站取值 + 选项（列/过滤/口径/城市设置）。
// 站点库与地图标记解耦（可一键导入标记）；每个天线一张表，站点列表（stationsByAnt）与选项（optsByAnt）
// 都逐表独立 —— 一张表改城市不牵动别的表，新表从空白起。跨表复用走「城市组」预设（全表共享的库）。
// 取值内核见 src/viz/grd/coverage.js：sampleBeamAt（反向采样方向图）、tiltBasis（指向误差扫描）。
//
// ★ 2026-09-15 起表的界面搬进独立窗口（src/perf/GroundPerfWin.vue），本模块同时在两处实例化：
//   · 宿主（3D 页）那份只当【持久化桶 + 取值器】：stationsByAnt / optsByAnt / cityGroups 随页面快照存盘，
//     computeRows 按弹窗发来的城市与选项算行；
//   · 弹窗里那份是【编辑模型】：城市网格的增删改 / 撤销重做 / 粘贴解析 / 城市组操作都在本地同步完成
//     （ExcelGrid 的回调要当场拿到行数），改完把整份城市列表 / 选项发回宿主。
//   两处共用同一份代码，口径不会岔开；宿主侧靠 stationsOf / setStationsOf / setOptsOf 逐 key 读写桶，
//   不再借 activeKey 切表。
import { sheetToRecords } from '../../shared/gridXlsx.js'
import { numStrict } from '../../shared/num.js'
import { kmToMetres, metreHeader } from '../../shared/altitudeUnits.js'
import { ref, computed } from 'vue'
import { sourceSatellite, antennaName, satelliteAngles, performanceMetrics, visiblePerfColumns } from './perfColumns.js'
import { sampleBeamAt, perturbSpacecraft, dirToAzEl, groundLookAngles, axialRatioDb, refinedPeakDb, gridDir } from './coverage.js'
import { coPolIndexOf, peakTiltRad, xpdAt } from './polKernel.js'   // 极化内核（E-03）：Xpol 的共极化判定 / τ 旋转
import { cityNameKeys } from '../../shared/cityName.js'   // 城市名反查中英两名都收（英文界面填的是 Beijing）
import { lonLatPasteKeys } from '../../shared/pasteLonLat.js'
import { AP_MODEL } from './apertureModel.js'

// Scalar imports may contain zero-padded complex arrays. These do not encode
// a measured cross component. Analytic Gaussian models are scalar as well.
export function scalarPattern(meta,beam) {
  return ['acp4','eutelsat'].includes(meta?.src) || meta?.ncomp === 1 ||
    !!(beam.an && beam.an.kind !== AP_MODEL)
}

let _seq = 1
const newId = () => 'st' + Date.now().toString(36) + (_seq++)
// 空串/空白必须判 null：Number('')===0，否则 Excel 复制块里的空单元格会把经纬度悄悄写成 0
const num = v => { const n = numStrict(v); return Number.isFinite(n) ? n : null }

// 全列定义（顺序即列序）。num=右对齐数字列，fix=小数位。默认显示集见 defaultOpts。
const COL_DEFS = [
  { key: 'no', label: '序号', w: 44, num: true },
  { key: 'satNo', label: '卫星号', w: 60, num: true },
  sourceSatellite,
  { key: 'antNo', label: '天线号', w: 60, num: true },
  antennaName,
  { key: 'beamNo', label: '波束号', w: 56, num: true },
  { key: 'stationNo', label: '站号', w: 48, num: true },
  { key: 'country', label: '国家', w: 76 },
  { key: 'city', label: '城市', w: 88 },
  { key: 'desig', label: '代号', w: 72 },
  // 时间 / 高度（2026-09-24，航迹航点导入带进来，也可手填）：有时刻的行按那一刻的星位 / 指向取值，有高度的行按空中那一点取值。
  // 两列插在经纬度【之前】—— 粘贴解析按「末两列 = 经度、纬度」认坐标，列序不能破
  { key: 'tMs', label: '时间', w: 148, time: true, tip: '经过该点的时刻（显示时区）；有时刻的行按该时刻的星位与指向取值，留空按当前仿真时刻' },
  { key: 'altM', label: '高度', w: 84, num: true, fix: 4, unit: 'km', tip: '点的大地高（航迹航点为实际高度）；方向图取值与 G/S、S/C 视角都按该高度，留空为地面' },
  { key: 'lon', label: '经度', w: 128, num: true, fix: 2, unit: '°E', tip: '东经为正，负值表示西经' },
  { key: 'lat', label: '纬度', w: 128, num: true, fix: 2, unit: '°N', tip: '北纬为正，负值表示南纬' },
  ...satelliteAngles(2),
  { key: 'gsAz', label: '站端方位角', w: 100, num: true, fix: 2, unit: '°', tip: '从站点看卫星的方位角（G/S Az），从正北顺时针量取' },
  { key: 'gsEl', label: '站端仰角', w: 90, num: true, fix: 2, unit: '°', tip: '从站点看卫星的仰角（G/S El），低于当地水平面时为负值' },
  { key: 'u', label: 'u', w: 62, num: true, fix: 4 },                    // 方向余弦，无量纲
  { key: 'v', label: 'v', w: 62, num: true, fix: 4 },                    // 方向余弦，无量纲
  ...performanceMetrics
]

// 列分组（仅供选项弹窗排版）
const COL_GROUPS = [
  { title: '标识', keys: ['satNo', 'satName', 'antNo', 'antName', 'beamNo', 'stationNo'] },
  { title: '站点', keys: ['country', 'city', 'desig', 'tMs', 'altM', 'lon', 'lat'] },
  { title: '几何', keys: ['scAz', 'scEl', 'gsAz', 'gsEl', 'u', 'v'] },
  { title: '性能', keys: performanceMetrics.map(c => c.key) }
]

// 城市输入网格的可编辑列（弹窗与粘贴解析共用同一份列序；末两列恒为经纬度）
export const STATION_COLS = [
  { key: 'country', label: '国家' },
  { key: 'city', label: '城市' },
  { key: 'desig', label: '代号' },
  { key: 'tMs', label: '时间' },
  { key: 'altM', label: '高度', num: true, unit: 'km', alias: ['海拔', '海拔高度', 'Altitude', 'Height'] },
  { key: 'lon', label: '经度', num: true, unit: '°E', alias: ['longitude'] },
  { key: 'lat', label: '纬度', num: true, unit: '°N', alias: ['latitude'] }
]
const EDIT_COLS = STATION_COLS.map(c => c.key)
export const validStationCoords = (lon, lat) => validCoord('lon', num(lon)) && validCoord('lat', num(lat))
const coordinate = (k, value) => validCoord(k, num(value)) ? num(value) : null
const validCoord = (k, v) => Number.isFinite(v) && (k === 'lon' ? v >= -180 && v <= 360 : Math.abs(v) <= 90)

// TSV 必须先分列后修剪，首尾制表符也占一格。CSV 保留引号内逗号和双引号。
function stationGrid(text, block) {
  const lines = String(text ?? '').split(/\r\n?|\n/).filter(line => line.trim())
  const tsv = lines.some(line => line.includes('\t'))
  const rows = lines.map(line => {
    if (tsv) return line.split('\t').map(x => x.trim())
    if (!line.includes(',')) return block ? [line.trim()] : line.trim().split(/\s+/)
    const cells = []
    let field = '', quoted = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === '"') {
        if (quoted && line[i+1] === '"') { field += '"'; i++ }
        else quoted = !quoted
      } else if (ch === ',' && !quoted) { cells.push(field.trim()); field = '' }
      else field += ch
    }
    cells.push(field.trim())
    // 定位粘贴单个带逗号的城市名时保留原文。
    return block && lines.length === 1 && cells.length === 2 && cells.every(Boolean) && cells.some(v => num(v) == null) ? [line.trim()] : cells
  })
  const { records, header } = sheetToRecords({ rows }, STATION_COLS)
  if (!header) {
    // 只复制高度列时也要认出米制表头。
    const h = rows[0]?.[0]
    if (rows[0]?.length === 1 && /^(?:altM|(?:高度|海拔|altitude|height)\s*[(（\[])/i.test(h)) {
      return { grid: rows.slice(1).map(([v]) => [metreHeader(h) && num(v) != null ? num(v)/1000 : v]), keys: ['altM'] }
    }
    return { grid: rows }
  }
  const keys = header.keys.filter(Boolean)
  return { grid: records.map(rec => keys.map(k => rec[k])), keys }
}
// 城市行的时刻 / 高度：有限数才留，其余一律 null（老存档、标记导入的行没有这两个字段）
const finOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
// 两行是否同一点：坐标 ±1e-4° 且时刻一致（都没有，或差 < 1 s）—— 航迹往返经过同一处、时刻不同的两行不算重复
const sameSpot = (s, lon, lat, tMs) => Number.isFinite(s.lon) && Number.isFinite(s.lat) && Math.abs(s.lon - lon) < 1e-4 && Math.abs(s.lat - lat) < 1e-4 &&
  (Number.isFinite(s.tMs) ? Number.isFinite(tMs) && Math.abs(s.tMs - tMs) < 1000 : !Number.isFinite(tMs))

function defaultOpts() {
  const cols = {}
  for (const c of COL_DEFS) cols[c.key] = false
  // 默认列对标 SATSOFT 只读性能表：No / Beam No / City / Desig / Lon / Lat / Dir / Parameter / Min·Max Pointing
  for (const k of ['no', 'beamNo', 'city', 'desig', 'lon', 'lat', 'gsAz', 'gsEl', 'dir', 'param', 'minPt', 'maxPt']) cols[k] = true
  return {
    cols,
    // 覆盖过滤默认关：结果表列出每座城市对全部波束的取值；勾上「仅覆盖波束」才只留方向性≥阈值的波束
    // （单波束→1 行，重叠区→数行）。老快照里由旧出厂默认落下的 filterOn:true 在 restoreState 里一次性归零。
    filterOn: false, minDir: 0,                  // 过滤：低于最低方向性的记录不显示
    sameAsAnt: true, pol: 'RSS', unit: 'dB', pathLoss: 'none', gainOffset: 0,   // 参数计算口径
    // Xpol C/I 的极化口径（SATSOFT §3.4.5 Polarization Auto Rotation）：共极化分量（auto = 各波束峰值处占优者，可钉死 P1/P2）；
    // 线极化旋转角 τ 自动 = 各波束峰值处极化椭圆倾角，关掉自动则用 polTauDeg（相对共极化轴，°）
    coPol: 'auto', polAuto: true, polTauDeg: 0,
    // 指向误差（SATSOFT Cities 页「Pointing Error」）：方位/俯仰/偏航各自【全幅】(°)，取值时按半幅 ±输入/2 用
    // → 既驱动 Min/Max Pointing 列，也定地图上每座城市的指向误差框的大小
    pointAz: 0, pointEl: 0, pointYaw: 0,
    beamSel: null,                                // 波束筛选：null=全部波束（默认，等同不筛选）；否则=选中的 bi 数组，仅这些波束进表
    // 城市设置（SATSOFT §4.2.2 Cities：Label / Marker），随本表的选项逐天线存
    cityLabelOn: true, cityLabelType: 'city', cityLabelAlign: 'right', cityLabelPt: 8, cityLabelBold: false,   // 标签：显示 / 城市名或代号 / 摆位 / 字号(pt) / 粗体
    cityMarkOn: true, cityMarkType: 'rect', cityMarkColor: '#ff2a2a', cityMarkWidth: 1.2,  // 标记：显示 / 矩形或椭圆 / 颜色 / 线宽(px)
    // 地图上这张表的城市层（标记 + 标签）总开关：对地覆盖分析树里「性能指标表」行的眼睛。与表窗口开没开无关，
    // 关了两样都不画；只关其一仍走上面两个 *On。出厂关；不进「记住上次选择」模板（新天线的表恒从关起）。
    cityShow: false
  }
}

// ===== 纯函数（弹窗 / 宿主两边都要用，不依赖实例）=====
export const PERF_COL_DEFS = COL_DEFS
export const PERF_COL_GROUPS = COL_GROUPS
export const PERF_EDIT_COLS = EDIT_COLS
export const perfDefaultOpts = defaultOpts
export const perfVisibleColumns = (o, defs = COL_DEFS) => visiblePerfColumns(defs, o)
// 波束筛选：纯序号语法（"1-62"/"1,3,5"/"1-10,20-30"）→ 1-based 序号集合，否则 null（当作波束名文字搜索）
function parseBeamSeq(q) {
  const set = new Set()
  for (const part of q.split(/[,，\s]+/)) {
    if (!part) continue
    const m = part.match(/^(\d+)\s*[-~]\s*(\d+)$/)
    if (m) { const a = +m[1], b = +m[2]; for (let i = Math.min(a, b); i <= Math.max(a, b); i++) set.add(i) }
    else if (/^\d+$/.test(part)) set.add(+part)
    else return null
  }
  return set.size ? set : null
}
// 按搜索词过滤波束：序号语法按 1-based 序号(bi+1)，否则按波束名（大小写不敏感）。空词=全部。
export function filterBeamsByQuery(all, query) {
  const q = String(query || '').trim()
  if (!q) return all
  const seq = parseBeamSeq(q)
  if (seq) return all.filter((b) => seq.has(b.seq || b.bi + 1))   // 序号语法按原始波束号（与覆盖面板同口径）
  const ql = q.toLowerCase()
  return all.filter((b) => String(b.name).toLowerCase().includes(ql))
}
export const beamSelOn = (o, bi) => !o || o.beamSel == null || o.beamSel.includes(bi)   // beamSel=null 视为全选
// 规整：选中集 == 全集 → 回退 null（默认/不筛选，存盘更干净）；否则升序数组
export function normBeamSel(allBi, arr) {
  const s = new Set(arr)
  if (allBi.length && allBi.every((i) => s.has(i))) return null
  return [...s].sort((a, b) => a - b)
}
export const beamSelIdsOf = (o, allBi) => (!o || o.beamSel == null ? allBi.slice() : o.beamSel.slice())   // 当前勾选集（null＝全集，摊开成数组）
// 选项合并：老快照 / 弹窗发来的对象缺的键一律补默认值（新加的城市设置键就是这么进老存档的）
export function fillOpts(o) {
  const base = defaultOpts()
  const c = o && typeof o === 'object' ? o : {}
  return { ...base, ...c, cols: { ...base.cols, ...(c.cols || {}) }, beamSel: Array.isArray(c.beamSel) ? c.beamSel.slice() : null }
}
// 一座城市在地图上的标签文字（SATSOFT Label Type：designator / city）
export function cityLabelText(s, type) {
  const city = String(s.city == null ? '' : s.city).trim(), desig = String(s.desig == null ? '' : s.desig).trim()
  return type === 'desig' ? (desig || city) : (city || desig)
}

// 波束峰值处的极化参照 { co, tilt }（共极化分量号 + Ludwig-3 倾角，polKernel 按 beam 记忆化；与指向无关）。
// icomp 1（θφ）要峰值节点的方位角 → 由网格坐标经 igrid 公式还原方向。
export function beamPolRef(beam, igrid, icomp) {
  const g = beam.grid
  const dirAt = (idx) => {
    const NX = g.NX, col = idx % NX, row = (idx / NX) | 0
    return gridDir(igrid, g.XS + col * (g.XE - g.XS) / (NX - 1), g.YS + row * (g.YE - g.YS) / (g.NY - 1))
  }
  return { co: coPolIndexOf(beam), tilt: peakTiltRad(beam, icomp, dirAt) }
}
// 单点 Xpol C/I（dB）：dc = 带复场的样本 { comp, u, v }（u,v = 天线系方向余弦 → 方位角 φ，icomp 1 换 Ludwig-3 用）；
// 没有复场（预置烘焙天线只有功率）→ 退回共极化 / 交叉极化功率比 powDb = [P1 dB | null, P2 dB | null]（τ 只能取 0）。
// o = 表选项（coPol / polAuto / polTauDeg）。对地表与对星表共用。
export function perfXpolDb(beam, igrid, icomp, dc, powDb, o) {
  const ref = beamPolRef(beam, igrid, icomp)
  if (dc && dc.comp) return xpdAt(icomp, dc.comp, Math.atan2(dc.v, dc.u), ref, o)
  if (!powDb) return null
  const co = o && o.coPol === 'P1' ? 1 : o && o.coPol === 'P2' ? 2 : ref.co
  const a = co === 2 ? powDb[1] : powDb[0], b = co === 2 ? powDb[0] : powDb[1]
  if (a == null && b == null) return null
  if (b == null) return 400
  if (a == null) return -400
  return Math.max(-400, Math.min(400, a - b))
}
// 对地表的取值包装：d = 本行已取的 Dir 样本（带 comp 则直接用）；否则补取一次 RSS 复场样本 / 两分量功率
function xpolAt(beam, igrid, icomp, B, s, hKm, d, o) {
  let dc = d && d.comp ? d : null
  if (!dc) { const r = sampleBeamAt(beam, igrid, B, s.lon, s.lat, { pol: 'RSS', gainOffset: 0, pathLoss: 'none', hKm, wantComp: true }); if (r && r.comp) dc = r }
  if (dc) return perfXpolDb(beam, igrid, icomp, dc, null, o)
  const a = sampleBeamAt(beam, igrid, B, s.lon, s.lat, { pol: 'P1', gainOffset: 0, pathLoss: 'none', hKm })
  const b = sampleBeamAt(beam, igrid, B, s.lon, s.lat, { pol: 'P2', gainOffset: 0, pathLoss: 'none', hKm })
  return perfXpolDb(beam, igrid, icomp, null, [a ? a.db : null, b ? b.db : null], o)
}

// 瞬时视图中 noEph 保留空波束列表。时标数据仍可独立使用原始方向图，禁止恢复旧星位基底。
export function timedPattern(ctx) {
  if (!ctx?.noEph || !ctx.patternNow) return ctx
  const pattern = ctx.patternNow()
  if (!pattern) return ctx
  const timed = { ...ctx, ...pattern, basis: null }
  Object.defineProperty(timed, 'patternNow', { value: ctx.patternNow })
  return timed
}

export function usePerfTable() {
  // 站点库【逐表独立】：天线 key → [{ id, country, city, desig, lon, lat }]。
  // 曾是全表共享的一份，改一处所有天线的表跟着变；现在一根天线一份，各录各的。
  // 跨表复用走「城市组」（命名预设，仍是全表共享的库）或从标记/Excel 导入。
  const stationsByAnt = ref({})
  const activeKey = ref('')    // 当前打开的那张表（宿主开表/切表时经 setActiveKey 设；''=没开表）
  const NO_ST = []             // 没开表时 stations 的只读空值（恒定引用，免得每次读都换一个数组）
  const stations = computed({
    get: () => (activeKey.value && stationsByAnt.value[activeKey.value]) || NO_ST,
    set: (v) => { if (activeKey.value) stationsByAnt.value = { ...stationsByAnt.value, [activeKey.value]: v || [] } }
  })
  const rows = ref([])         // 当前天线的计算结果（compute 填充）
  const ctxInfo = ref(null)    // { satName, antName, beams }
  const ctxBeams = ref([])     // 当前天线全部波束 [{ bi, name, peakDb }]（compute 填充）——供选项面板「波束筛选」列表
  const beamQuery = ref('')    // 波束筛选搜索词（瞬态，不存盘；开表/切表时清空）
  const query = ref('')        // 表内查询（国家/城市/代号）
  const optsByAnt = ref({})    // 天线 key → 选项（独立保存）
  const hidden = ref({})       // 已手动隐藏的行 id（站#波束）→ true；行为派生数据，仅内存态不存盘
  const cityGroups = ref([])   // 城市组（命名预设列表）：[{ id, name, cities:[{country,city,desig,lon,lat}] }]；全表共享、随页面快照存盘

  // 「记住上次选择」模板：新表继承列、计算口径和指向误差；方向性阈值使用新表默认值。
  // beamSel（波束筛选）不入模板：波束因天线而异，继承会张冠李戴，新表恒为「全部波束」。随页面快照持久化。
  let optsTemplate = null
  function cloneOpts(o) { return JSON.parse(JSON.stringify(o)) }
  function newOptsFromTemplate() {
    const base = defaultOpts()
    if (!optsTemplate) return base
    return {
      ...base, ...cloneOpts(optsTemplate), cols: { ...base.cols, ...(optsTemplate.cols || {}) },
      beamSel: null, cityShow: base.cityShow, filterOn: base.filterOn, minDir: base.minDir
    }
  }
  function getOpts(key) {
    if (!key) return defaultOpts()
    if (!optsByAnt.value[key]) optsByAnt.value[key] = newOptsFromTemplate()
    return optsByAnt.value[key]
  }
  const hasOpts = (key) => !!(key && optsByAnt.value[key])
  // 弹窗发回的整份选项落桶（缺键补默认）。返回落下去的那份（响应式，供 watcher）。
  function setOptsOf(key, o) {
    if (!key) return null
    optsByAnt.value = { ...optsByAnt.value, [key]: fillOpts(o) }
    return optsByAnt.value[key]
  }
  // 把某天线当前选项记成模板（供下一个新天线继承）。beamSel 剔除。页面在选项变化时调用。
  function rememberOpts(key) {
    const o = key && optsByAnt.value[key]; if (!o) return
    optsTemplate = cloneOpts({ ...o, beamSel: null })
  }
  // 逃生口：把某天线选项重置为出厂默认（选项弹窗「恢复默认」按钮）。
  function resetOpts(key) {
    if (!key) return
    optsByAnt.value = { ...optsByAnt.value, [key]: defaultOpts() }
  }
  const visibleColumns = perfVisibleColumns
  // 城市层总开关（树里「性能指标表」行的眼睛，出厂关）。cityShowOf 只读不建桶：模板里逐行读，渲染期不能往响应式桶里造键。
  const cityShowOf = (key) => { const o = key && optsByAnt.value[key]; return !!o && o.cityShow === true }
  function setCityShow(key, on) { if (!key) return; getOpts(key).cityShow = !!on }

  // ===== 逐 key 读写站点桶（宿主侧：不必借 activeKey 切表）=====
  const stationsOf = (key) => (key && stationsByAnt.value[key]) || NO_ST
  // 弹窗发回的整份城市列表落桶：保留弹窗给的 id（结果行 id = 站 id#波束，两边要对得上），缺的补一个
  function setStationsOf(key, list) {
    if (!key) return
    const seen = new Set()
    const out = (Array.isArray(list) ? list : []).map((s) => {
      let id = s && s.id ? String(s.id) : ''
      if (!id || seen.has(id)) id = newId()
      seen.add(id)
      return { id, country: String(s.country == null ? '' : s.country), city: String(s.city == null ? '' : s.city), desig: String(s.desig == null ? '' : s.desig), lon: coordinate('lon', s.lon), lat: coordinate('lat', s.lat), tMs: finOrNull(s.tMs), altM: finOrNull(s.altM) }
    })
    stationsByAnt.value = { ...stationsByAnt.value, [key]: out }
  }
  // 宿主推来的城市组整份替换（弹窗侧的镜像；组 id 沿用宿主的，两边对得上）
  function setCityGroups(list) {
    cityGroups.value = (Array.isArray(list) ? list : []).filter((g) => g && Array.isArray(g.cities)).map((g) => ({
      id: g.id || gid(), name: String(g.name || '城市组'),
      cities: g.cities.map((c) => ({ country: c.country || '', city: c.city || '', desig: c.desig || '', lon: coordinate('lon', c.lon), lat: coordinate('lat', c.lat), tMs: finOrNull(c.tMs), altM: finOrNull(c.altM) }))
    }))
  }

  // 时间文本 → UTC ms：弹窗按显示时区装解析器（setTimeParser）；数字（ms）原样收。返回 null = 清空、undefined = 认不出（保留原值）
  let timeParser = null
  function setTimeParser(fn) { timeParser = typeof fn === 'function' ? fn : null }
  function timeOf(v) {
    if (v == null) return null
    if (typeof v === 'number') return Number.isFinite(v) ? v : null
    const s = String(v).trim()
    if (!s) return null
    const ms = timeParser ? timeParser(s) : NaN
    return Number.isFinite(ms) ? ms : undefined
  }

  // ===== 站点库 CRUD =====
  function setCoord(s, key, val) {
    const v = num(val)
    s[key] = key === 'altM' || validCoord(key, v) ? v : null
  }
  // Excel/链路预算式「增加行」：在 at 处插入一行空站（经纬度留空，填好后才参与取值）。返回新站。
  function addEmptyStation(at) {
    if (!activeKey.value) return null              // 没开表＝没有哪张表收得下（stations 的 setter 此时是空转），返回值不许撒谎
    const s = { id: newId(), country: '', city: '', desig: '', lon: null, lat: null, tMs: null, altM: null }
    const list = [...stations.value]
    const i = (at == null || at < 0 || at > list.length) ? list.length : at
    list.splice(i, 0, s)
    stations.value = list
    return s
  }
  function updateStation(id, patch) {
    const s = stations.value.find((x) => x.id === id); if (!s) return
    if ('lon' in patch) setCoord(s, 'lon', patch.lon)
    if ('lat' in patch) setCoord(s, 'lat', patch.lat)
    if ('altM' in patch) setCoord(s, 'altM', patch.altM)
    if ('tMs' in patch) { const t = timeOf(patch.tMs); if (t !== undefined) s.tMs = t }
    for (const k of ['country', 'city', 'desig']) if (k in patch) s[k] = String(patch[k] == null ? '' : patch[k])
    stations.value = [...stations.value]
  }
  function removeStation(id) { stations.value = stations.value.filter((x) => x.id !== id) }
  // 批量追加（典型城市 / 城市库选点）：[{country,city,desig,lon,lat}]，有坐标的按 ±1e-4 去重。返回新增数。
  function addStations(list, { keepCoincident = false } = {}) {
    if (!activeKey.value) return 0
    const exists = (lon, lat) => stations.value.some((s) => Number.isFinite(s.lon) && Number.isFinite(s.lat) && Math.abs(s.lon - lon) < 1e-4 && Math.abs(s.lat - lat) < 1e-4)
    const add = []
    for (const c of (list || [])) {
      const lon = num(c.lon), lat = num(c.lat)
      if (!validCoord('lon', lon) || !validCoord('lat', lat)) continue
      if (!keepCoincident && (exists(lon, lat) || add.some((a) => Math.abs(a.lon - lon) < 1e-4 && Math.abs(a.lat - lat) < 1e-4))) continue
      add.push({ id: newId(), country: String(c.country || ''), city: String(c.city || ''), desig: String(c.desig || ''), lon, lat, tMs: null, altM: null })
    }
    if (add.length) stations.value = [...stations.value, ...add]
    return add.length
  }

  // ===== 城市名 → 经纬度自动补全（与 GEO 链路预算 StationGrid.applyCityByName 同口径）=====
  // 城市库（约 360 座国内城市）由页面在打开性能表时经 IPC 载入并 setCities 注入；
  // 键=城市名（去空白、小写），中英两名各建一条——英文界面里用户填进「城市」列的是「Beijing」。
  const cityGeo = new Map()   // 归一名 → { lon, lat }；非响应式，仅供查表
  function setCities(list) {
    cityGeo.clear()
    for (const c of (list || [])) {
      if (!c || c.name == null) continue
      const lon = num(c.lon), lat = num(c.lat)
      if (!validCoord('lon', lon) || !validCoord('lat', lat)) continue
      for (const n of cityNameKeys(c)) cityGeo.set(String(n).trim().toLowerCase(), { lon, lat })
    }
  }
  // 命中即填：站点的城市名精确命中城市库 → 写入其经纬度（覆盖原值，与链路预算一致）。返回是否命中。
  // 仅供「单格编辑城市名」路径调用（见 onEdit）；粘贴/批量导入不触发，避免覆盖随行粘贴的经纬度。
  function applyCityGeo(id) {
    if (!cityGeo.size) return false
    const s = stations.value.find((x) => x.id === id); if (!s) return false
    const name = String(s.city == null ? '' : s.city).trim()
    if (!name) return false
    const hit = cityGeo.get(name.toLowerCase())
    if (!hit) return false
    s.lon = hit.lon; s.lat = hit.lat
    stations.value = [...stations.value]
    return true
  }
  // 城市库晚于用户输入到达时的一次性补扫：城市库（IPC 异步）载入前若已键入城市名，applyCityGeo 因表空而落空，
  // 之后重键同名又不触发（值未变）。故 setCities 后调此补扫，为「经纬度仍空」且城市名命中的行补填。返回补填行数。
  // 只填经纬度为空的行 → 幂等，且不覆盖随行粘贴/导入的经纬度（保持「粘贴不自动补全」不变式）。
  function applyCityGeoAll() {
    if (!cityGeo.size) return 0
    let n = 0
    for (const s of stations.value) {
      if (Number.isFinite(s.lon) && Number.isFinite(s.lat)) continue
      const name = String(s.city == null ? '' : s.city).trim(); if (!name) continue
      const hit = cityGeo.get(name.toLowerCase()); if (!hit) continue
      s.lon = hit.lon; s.lat = hit.lat; n++
    }
    if (n) stations.value = [...stations.value]
    return n
  }

  // ===== 撤销/重做（以站点库为唯一数据源，行是派生的；调用方在每次用户操作前 pushUndo 一次）=====
  const undoStack = [], redoStack = []
  const canUndo = ref(false), canRedo = ref(false)
  const _sync = () => { canUndo.value = undoStack.length > 0; canRedo.value = redoStack.length > 0 }
  const _snap = () => ({ stations: stations.value.map((s) => ({ ...s })), hidden: { ...hidden.value } })
  const _apply = (s) => { stations.value = s.stations.map((x) => ({ ...x })); hidden.value = { ...s.hidden } }
  function pushUndo() { undoStack.push(_snap()); if (undoStack.length > 100) undoStack.shift(); redoStack.length = 0; _sync() }
  function dropUndo() { undoStack.pop(); _sync() }   // 操作未实际改动 → 丢弃刚压入的快照（不动 redo）
  function undo() { if (!undoStack.length) return false; redoStack.push(_snap()); _apply(undoStack.pop()); _sync(); return true }
  function redo() { if (!redoStack.length) return false; undoStack.push(_snap()); _apply(redoStack.pop()); _sync(); return true }
  function clearHistory() { undoStack.length = 0; redoStack.length = 0; _sync() }

  // 开表 / 切表：把 stations 指到这根天线自己那份（没有就现开一份空的）。
  // 撤销栈与隐藏行都是【上一张表的】派生态，必须一起丢：撤销栈存的是整份站点列表，
  // 留着的话在新表里按一次 Ctrl+Z 就会把上一张表的城市贴过来。
  function setActiveKey(key) {
    const k = key || ''
    if (k === activeKey.value) return
    activeKey.value = k
    if (k && !stationsByAnt.value[k]) stationsByAnt.value = { ...stationsByAnt.value, [k]: [] }
    hidden.value = {}
    clearHistory()
  }

  // 有表头按列名，无表头兼容旧表的「末两列为经纬度」。
  function parsePasted(text) {
    const { grid, keys } = stationGrid(text, false)
    const out = []
    for (const cells of grid) {
      if (!keys && cells.length < 2) continue
      const map = keys || [...EDIT_COLS.slice(0, cells.length - 2), 'lon', 'lat']
      const rec = Object.fromEntries(map.map((key, i) => [key, cells[i]]))
      const lon = num(rec.lon), lat = num(rec.lat)
      if (!validCoord('lon', lon) || !validCoord('lat', lat)) continue
      out.push({ country: rec.country || '', city: rec.city || '', desig: rec.desig || '',
        lon, lat, tMs: timeOf(rec.tMs) ?? null, altM: kmToMetres(rec.altM) })
    }
    return out
  }
  function addStationsBulk(text) {
    if (!activeKey.value) return 0
    const parsed = parsePasted(text); if (!parsed.length) return 0
    const add = parsed.map((p) => ({ id: newId(), country: p.country, city: p.city, desig: p.desig, lon: p.lon, lat: p.lat, tMs: p.tMs, altM: p.altM }))
    stations.value = [...stations.value, ...add]
    return add.length
  }

  // Excel 式「定位粘贴」：以选中单元格为左上锚点，粘贴块按列向右、按行向下填充，
  // 超出现有站点的行自动新建。startKey 决定起始列，列序固定见 EDIT_COLS。
  function setStationCell(s, key, val) {
    if (key === 'lon' || key === 'lat' || key === 'altM') setCoord(s, key, key === 'altM' ? kmToMetres(val) : val)
    else if (key === 'tMs') { const t = timeOf(val); if (t !== undefined) s.tMs = t }
    else s[key] = String(val == null ? '' : val)
  }
  function pasteBlock(startId, startKey, text) {
    if (!activeKey.value) return 0
    const { grid, keys: header } = stationGrid(text, true); if (!grid.length) return 0
    const c0 = Math.max(0, EDIT_COLS.indexOf(startKey))
    // 时间 / 高度插在经纬度前：v1.4.13 列序的窄块（「国家 / 城市 / 代号 / 经度 / 纬度」）按「末两格 = 经纬度」落位，
    // 否则纬度进了高度、经纬度留空（覆盖已有行时坐标不换、名字换了）——见 shared/pasteLonLat.js；其余块照旧按位置
    const fullLegacy = c0 <= 2 && grid.every(r => r.length === 5 - c0 &&
      r.slice(-2).every(v => v === '' || num(v) != null) && r.slice(-2).some(v => num(v) != null))
    const legacyKeys = [...EDIT_COLS.slice(c0, 3), 'lon', 'lat']
    const compact = !grid.some(r => !r.at(-1)) && lonLatPasteKeys(EDIT_COLS, EDIT_COLS[c0], grid, { textKeys: ['country', 'city', 'desig'] })
    const keysOf = header ? () => header : fullLegacy ? () => legacyKeys : compact ||
      ((cells) => cells.map((_, ci) => EDIT_COLS[c0 + ci]))
    const list = [...stations.value]
    let idx = startId ? list.findIndex((s) => s.id === startId) : list.length
    if (idx < 0) idx = list.length
    grid.forEach((cells, ri) => {
      let s = list[idx + ri]
      if (!s) { s = { id: newId(), country: '', city: '', desig: '', lon: null, lat: null, tMs: null, altM: null }; list[idx + ri] = s }
      const keys = keysOf(cells)
      cells.forEach((val, ci) => { const key = keys[ci]; if (key) setStationCell(s, key, val) })
    })
    stations.value = list.filter(Boolean)
    return grid.length
  }
  function clearStations() { stations.value = []; hidden.value = {} }
  // 仅隐藏当前行（站×波束），不影响同站其他波束行；id 稳定 → recompute 后仍生效。
  function removeRow(id) { if (id != null) hidden.value = { ...hidden.value, [id]: true } }

  // ===== 城市组（把当前城市列表存成命名预设，随时载入/追加/覆盖，供不同天线的性能表复用）=====
  const gid = () => 'cg' + Date.now().toString(36) + (_seq++)
  const snapCities = () => stations.value.map((s) => ({ country: s.country || '', city: s.city || '', desig: s.desig || '', lon: s.lon, lat: s.lat, tMs: finOrNull(s.tMs), altM: finOrNull(s.altM) }))
  const findGroup = (id) => cityGroups.value.find((x) => x.id === id) || null
  // 存当前城市列表为新组。空列表不存（返回 null）；名称去空白，空名给默认名。返回新组 id。
  function addCityGroup(name) {
    if (!stations.value.length) return null
    const nm = String(name == null ? '' : name).trim() || ('城市组 ' + (cityGroups.value.length + 1))
    const g = { id: gid(), name: nm, cities: snapCities() }
    cityGroups.value = [...cityGroups.value, g]
    return g.id
  }
  function renameCityGroup(id, name) {
    const nm = String(name == null ? '' : name).trim(); if (!nm) return false
    const g = findGroup(id); if (!g) return false
    g.name = nm; cityGroups.value = [...cityGroups.value]; return true
  }
  function overwriteCityGroup(id) {
    const g = findGroup(id); if (!g) return false
    g.cities = snapCities(); cityGroups.value = [...cityGroups.value]; return true
  }
  function removeCityGroup(id) { cityGroups.value = cityGroups.value.filter((x) => x.id !== id) }
  // 载入组 = 用该组城市替换当前列表（新建行 id）。调用方负责 pushUndo（一次 Ctrl+Z 可还原）。返回载入的城市数。
  function loadCityGroup(id) {
    if (!activeKey.value) return 0
    const g = findGroup(id); if (!g) return 0
    stations.value = (g.cities || []).map((c) => ({ id: newId(), country: c.country || '', city: c.city || '', desig: c.desig || '', lon: coordinate('lon', c.lon), lat: coordinate('lat', c.lat), tMs: finOrNull(c.tMs), altM: finOrNull(c.altM) }))
    hidden.value = {}
    return stations.value.length
  }
  // 追加组到当前列表：有坐标的行按 ±1e-4 去重（与从标记导入同口径，带时刻的行连时刻一起比），无坐标的行（仅城市名）一律追加。
  // 调用方负责 pushUndo。返回新增数。
  function appendCityGroup(id) {
    if (!activeKey.value) return 0
    const g = findGroup(id); if (!g) return 0
    const add = []
    for (const c of (g.cities || [])) {
      const lon = num(c.lon), lat = num(c.lat), tMs = finOrNull(c.tMs)
      if (!validCoord('lon', lon) || !validCoord('lat', lat)) continue
      if (stations.value.some((s) => sameSpot(s, lon, lat, tMs))) continue
      add.push({ id: newId(), country: c.country || '', city: c.city || '', desig: c.desig || '', lon, lat, tMs, altM: finOrNull(c.altM) })
    }
    if (add.length) stations.value = [...stations.value, ...add]
    return add.length
  }

  // 从地图标记导入：地球站 name → 城市；点标记 → 仅经纬度。±1e-4 去重。返回新增条数。
  function importFromMarkers(points = [], mkStations = []) {
    if (!activeKey.value) return 0
    const exists = (lon, lat) => stations.value.some((s) => sameSpot(s, lon, lat, null))
    const add = []
    for (const p of mkStations) { const lon = num(p.lon), lat = num(p.lat); if (!validCoord('lon', lon) || !validCoord('lat', lat) || exists(lon, lat)) continue; add.push({ id: newId(), country: '', city: (p.name || '').trim() || '地球站', desig: '', lon, lat, tMs: null, altM: null }) }
    for (const p of points) { const lon = num(p.lon), lat = num(p.lat); if (!validCoord('lon', lon) || !validCoord('lat', lat) || exists(lon, lat)) continue; add.push({ id: newId(), country: '', city: '', desig: '', lon, lat, tMs: null, altM: null }) }
    if (add.length) stations.value = [...stations.value, ...add]
    return add.length
  }

  // 从地图航迹导入：每个航点 → 一座城市，城市名取「航迹名#序号」；航点带排程时刻 / 实际高度的一并带进来（宿主按航迹排程算好，
  // 导入时拷贝一份，之后改航迹不回灌 —— 与经纬度同一口径）。坐标 ±1e-4 且时刻一致才算重复（往返经过同一处的两行都留）。返回新增条数。
  function importFromTrajectories(trajectories = []) {
    if (!activeKey.value) return 0
    const add = []
    for (const t of trajectories) {
      const nm = ((t && t.name) || '航迹').trim() || '航迹'
      const pts = (t && t.pts) || []
      pts.forEach((p, j) => {
        const lon = num(p.lon), lat = num(p.lat), tMs = finOrNull(p.tMs)
        if (!validCoord('lon', lon) || !validCoord('lat', lat) || stations.value.some((s) => sameSpot(s, lon, lat, tMs)) || add.some((s) => sameSpot(s, lon, lat, tMs))) return
        add.push({ id: newId(), country: '', city: nm + '#' + (j + 1), desig: '', lon, lat, tMs, altM: finOrNull(p.altM) })
      })
    }
    if (add.length) stations.value = [...stations.value, ...add]
    return add.length
  }

  // ===== 逐站取值 =====
  // 指向误差 → 增益波动（物理最准：在误差区上【真实重采样方向图取极值】，非一阶线性化）。
  // 线性化(旧法)在峰值附近梯度→0 会误判 Min≈Max≈base，漏掉「偏指必掉增益」的二阶跌落，且强制对称；
  // 真实搜索：以名义姿态为中心，在【椭圆】误差区边界（半轴 Az×El，周上 N 点）× yaw 端点{−,0,+} 各采一次，
  //   加中心点（捕获峰值落在区内的情形）→ 取实采 dB 相对中心的最小/最大偏移 lo≤0≤hi。
  // 扰动经 perturbSpacecraft 施加于卫星刚体姿态；站点经纬度不动 → 斜距/增益偏置/路损在各采样间恒定，
  //   故 lo/hi 是纯方向图波动，与 rel/增益偏置等常数无关 → Min=baseDb+lo、Max=baseDb+hi（可不对称）。
  // 误差区固定为椭圆（TICRA 默认指向误差区），不再提供形状选项。
  const PT_N = 24       // 椭圆边界采样点数
  function pointMinMax(beam, igrid, basis, lon, lat, opts, baseDb, dAz, dEl, dYaw) {
    if (baseDb == null) return { min: null, max: null }
    if (!(dAz > 0) && !(dEl > 0) && !(dYaw > 0)) return { min: baseDb, max: baseDb }
    const at = (az, el, yaw) => {
      const b = (az || el || yaw) ? perturbSpacecraft(basis, az, el, yaw) : basis
      const r = sampleBeamAt(beam, igrid, b, lon, lat, opts)
      return r ? r.db : null
    }
    const center = at(0, 0, 0)
    if (center == null) return { min: baseDb, max: baseDb }
    let lo = 0, hi = 0
    const acc = (db) => { if (db == null) return; const d = db - center; if (d < lo) lo = d; if (d > hi) hi = d }
    const offs = []   // (Az,El) 椭圆边界偏移（半轴 dAz×dEl）
    for (let i = 0; i < PT_N; i++) { const t = (2 * Math.PI * i) / PT_N; offs.push([dAz * Math.cos(t), dEl * Math.sin(t)]) }
    const yaws = dYaw > 0 ? [0, dYaw, -dYaw] : [0]
    for (const [a, e] of offs) for (const y of yaws) acc(at(a, e, y))
    if (dYaw > 0) { acc(at(0, 0, dYaw)); acc(at(0, 0, -dYaw)) }   // 纯 yaw 端点（dAz=dEl=0 时的极值）
    return { min: baseDb + lo, max: baseDb + hi }
  }

  // 波束真峰值 dB（抛物线顶点细化）：本体在 coverage.refinedPeakDb —— 覆盖的相对档 / 峰值读数与这里的「相对峰值」
  // 扣减基准同一份数（按 beam×pol 记忆化，峰值与指向无关）。

  // 纯取值：给定天线上下文、选项与城市列表 → { rows, ctxInfo, ctxBeams }。不碰任何响应式状态，
  // 宿主按弹窗发来的城市与选项逐 key 调它；compute 只是把结果落进当前表的那层薄包装。
  // ctxAt（可选）：tMs → { basis, meta } | null —— 带时刻的行按那一刻的星位 / 天线基底取值（宿主按 useSatPerfTable.perfGeomOf 装，
  //   同一时刻只解一次）；解不出（关联星该时刻无星历）的行照出、值留空。不给 ctxAt 时时刻只作一列读数。
  // 行带高度（altM）→ 方向图取值、G/S 与 S/C 视角都按空中那一点（coverage.sampleBeamAt 的 hKm）。
  // cache（可选）：{ map: Map } —— 带时刻行的取值与仿真时钟无关，宿主按「天线 + 设置 + 选项 + 星历」指纹持有一份，
  //   指纹变了换新 map；命中的行直接拼行不再采方向图（时钟每拍只重算不带时刻的行）。本次没用到的条目清掉。
  function computeRows(ctx, opts, stationList, ctxAt = null, cache = null) {
    if (!ctx) return { rows: [], ctxInfo: null, ctxBeams: [] }
    if (ctxAt && !ctx.beams.length) ctx = timedPattern(ctx)
    const o = opts || defaultOpts()
    const ctxBeamsOut = ctx.beams.map((b) => ({ bi: b.bi, seq: b.seq || b.bi + 1, name: b.name, peakDb: b.peakDb }))   // 供选项面板波束筛选列表（含波束名/峰值）；seq=原始波束号（删除波束后不重排）
    const beamAllow = Array.isArray(o.beamSel) ? new Set(o.beamSel) : null                  // null=全部波束（默认，不筛选）；否则仅这些 bi 进表
    const st = ctx.settings, same = o.sameAsAnt, igrid = ctx.igrid, icomp = ctx.icomp, basis = ctx.basis, meta = ctx.meta
    const polD = same ? st.pol : o.pol
    const dirOpts = { pol: polD, gainOffset: 0, pathLoss: 'none' }                                        // 纯方向性
    const parOpts = { pol: polD, gainOffset: same ? st.gainOffset : o.gainOffset, pathLoss: same ? st.pathLoss : o.pathLoss }  // 参数口径
    const rel = same && st.ctype === 'rel'
    const want = (k) => o.cols[k]
    const wantPt = want('minPt') || want('maxPt'), wantGeo = want('scAz') || want('scEl'), wantGS = want('gsAz') || want('gsEl')
    // Parameter 单位换算（仅自定义口径时生效；Same as Antenna 恒为 dB）
    const unitOf = (db) => (same || o.unit === 'dB') ? db : (o.unit === 'power' ? Math.pow(10, db / 10) : Math.pow(10, db / 20))

    const out = []; let no = 1
    const atCache = new Map()                                                               // 时刻 → { basis, meta } | null（一次取值内同一时刻只解一次）
    const rowCache = cache && cache.map instanceof Map ? cache.map : null, used = rowCache ? new Set() : null
    ;(stationList || []).forEach((s, si) => {
      if (!validCoord('lon', s.lon) || !validCoord('lat', s.lat)) return   // 空行/经纬度未填全：不参与取值（行号 stationNo 仍按输入区行计）
      const tMs = Number.isFinite(s.tMs) ? s.tMs : null, altM = Number.isFinite(s.altM) ? s.altM : null
      const timed = tMs != null && typeof ctxAt === 'function'
      const head = { satNo: ctx.satNo, satName: ctx.satName, antNo: ctx.antNo, antName: ctx.antName, stationNo: si + 1, country: s.country, city: s.city, desig: s.desig, tMs, altM, lon: s.lon, lat: s.lat }
      const ck = timed && rowCache ? tMs + '|' + altM + '|' + s.lon + '|' + s.lat : null
      if (ck) {
        used.add(ck)
        const hit = rowCache.get(ck)
        if (hit) { for (const v of hit) out.push({ id: s.id + '#' + v.bi, no: no++, ...head, ...v.vals }); return }
      }
      const vals = ck ? [] : null
      // 该行的星位 / 基底：带时刻且给了 ctxAt → 那一刻的；否则当前上下文。解不出 → 行照出、值留空
      let B = basis, M = meta, blank = !basis || !!ctx.noEph
      if (timed) {
        let g = atCache.get(tMs)
        if (g === undefined) { try { g = ctxAt(tMs) || null } catch { g = null } atCache.set(tMs, g) }
        blank = !g?.basis || !g.meta
        if (!blank) { B = g.basis; M = g.meta }
      }
      const hKm = altM != null ? altM / 1000 : 0
      const dOpts = hKm ? { ...dirOpts, hKm } : dirOpts
      const pOpts = { ...parOpts, hKm, hNadir:M?.satAlt }
      const geo = wantGeo && !blank ? dirToAzEl(M.satLon, M.satLat || 0, M.satAlt, s.lon, s.lat, hKm) : null
      const gls = wantGS && !blank ? groundLookAngles(M.satLon, M.satLat || 0, M.satAlt, s.lon, s.lat, hKm) : null   // 地球站看卫星的方位/仰角
      for (const bm of ctx.beams) {
        if (beamAllow && !beamAllow.has(bm.bi)) continue                                     // 波束筛选：未选中的波束不进表
        const d = blank ? null : sampleBeamAt(bm.beam, igrid, B, s.lon, s.lat, (want('ar') || want('xpol')) ? { ...dOpts, wantComp: true } : dOpts)
        const dir = d ? d.db : null
        if (o.filterOn && (dir == null || dir < o.minDir)) continue                                       // 最低方向性过滤
        const p = !blank && (want('param') || wantPt) ? sampleBeamAt(bm.beam, igrid, B, s.lon, s.lat, pOpts) : null
        let param = p ? p.db : null
        if (param != null && rel) { const pk = refinedPeakDb(bm.beam, polD); param = Number.isFinite(pk) ? param-pk : null }
        // Min/Max Pointing：误差区上真实重采样取极值（见 pointMinMax），以 param 为中心。
        // 输入按【全幅误差】解释：实际半幅 = 输入/2（与 SATSOFT 一致，输入 0.06 → 用 ±0.03）。
        const pt = wantPt && !blank ? pointMinMax(bm.beam, igrid, B, s.lon, s.lat, pOpts, param, o.pointAz / 2, o.pointEl / 2, o.pointYaw / 2) : { min: null, max: null }
        // Xpol C/I（SATSOFT §3.4.5）= 共极化 / 交叉极化（dB，波束内为正）。共极化分量按该波束峰值处占优者判定（可钉死）；
        // 线极化基（icomp 1/3）先统一到 Ludwig-3 再按 τ 旋转：E1 = P1·cosτ + P2·sinτ、E2 = P2·cosτ − P1·sinτ（polKernel.xpdAt）。
        // 旧实现恒取 P1 − P2：共极化在分量 2 的文件（EIRP_OK1 / 300_X02G 全部波束）报成 −45 dB（E-03）。
        let xpol = null
        const scalar = scalarPattern(meta,bm.beam)
        // A component null can coexist with a valid orthogonal field.
        const ratio = polD === 'P1/P2' || polD === 'P2/P1'
        const vector = !blank && (ratio || want('xpol') || want('ar'))
          ? polD === 'RSS' ? d : sampleBeamAt(bm.beam, igrid, B, s.lon, s.lat, { pol:'RSS', wantComp:!scalar, hKm })
          : null
        if (want('xpol') && !blank && !scalar) xpol = xpolAt(bm.beam, igrid, icomp, B, s, hKm, vector, o)
        // Slope = 方向性对指向角的梯度幅值（前向差分，δ=0.1°）
        let slope = null
        if (want('slope') && dir != null) { const dd = 0.1; const ga = sampleBeamAt(bm.beam, igrid, perturbSpacecraft(B, dd, 0, 0), s.lon, s.lat, dOpts); const ge = sampleBeamAt(bm.beam, igrid, perturbSpacecraft(B, 0, dd, 0), s.lon, s.lat, dOpts); if (ga && ge) slope = Math.hypot(ga.db - dir, ge.db - dir) / dd }
        // AR 轴比：由复场相位算（预置烘焙天线无 comp → null）
        const ar = !scalar && want('ar') && vector?.comp ? axialRatioDb(vector.comp, icomp) : null
        const v = {
          beamNo: bm.seq || bm.bi + 1,   // 波束号=原始 GRD 序号（删除波束后不重排）
          scAz: geo ? geo.az : null, scEl: geo ? geo.el : null,
          gsAz: gls ? gls.az : null, gsEl: gls ? gls.el : null, u: d ? d.u : null, v: d ? d.v : null,
          dir, param: param == null ? null : unitOf(param), minPt: pt.min, maxPt: pt.max, xpol, slope, ar,
          inPattern: d != null, serviceRss: vector?.db ?? null, ratio
        }
        if (vals) vals.push({ bi: bm.bi, vals: v })
        out.push({ id: s.id + '#' + bm.bi, no: no++, ...head, ...v })
      }
      if (vals) rowCache.set(ck, vals)
    })
    if (rowCache) for (const k of rowCache.keys()) if (!used.has(k)) rowCache.delete(k)
    return { rows: out, ctxInfo: { satName: ctx.satName, antName: ctx.antName, beams: ctx.beams.length }, ctxBeams: ctxBeamsOut }
  }

  function compute(ctx, opts) {
    if (!ctx) { rows.value = []; ctxInfo.value = null; ctxBeams.value = []; return }
    const r = computeRows(ctx, opts, stations.value)
    ctxBeams.value = r.ctxBeams
    rows.value = r.rows
    ctxInfo.value = r.ctxInfo
  }

  // 表内查询：国家/城市/代号 模糊（大小写不敏感）；空查询=全部。
  const filteredRows = computed(() => {
    const h = hidden.value
    const base = rows.value.filter((r) => !h[r.id])
    const q = query.value.trim().toLowerCase()
    if (!q) return base
    return base.filter((r) => [r.country, r.city, r.desig].some((v) => String(v || '').toLowerCase().includes(q)))
  })

  // ===== 持久化（逐天线站点库 + 各天线选项随页面快照存盘；表为派生数据不存）=====
  function getState() {
    const sb = {}
    for (const k of Object.keys(stationsByAnt.value)) {
      const list = stationsByAnt.value[k]
      if (!list || !list.length) continue                                     // 空表不写进快照
      // 时刻 / 高度只在有值时写（没有这两列的老表，快照与改前逐字相同）
      sb[k] = list.map((s) => {
        const o = { country: s.country, city: s.city, desig: s.desig, lon: s.lon, lat: s.lat }
        if (Number.isFinite(s.tMs)) o.tMs = s.tMs
        if (Number.isFinite(s.altM)) o.altM = s.altM
        return o
      })
    }
    return {
      stationsByAnt: sb,
      optsByAnt: JSON.parse(JSON.stringify(optsByAnt.value)),
      optsTemplate: optsTemplate ? cloneOpts(optsTemplate) : null,
      filterDefault: 'off',   // 标记：本快照已按「仅覆盖波束默认关」存；没有它的老快照恢复时把 filterOn 一次性归零
      cityDefault: 'off',     // 同上：眼睛（cityShow）出厂关，没有标记的快照恢复时一次性归零
      cityGroups: cityGroups.value.map((g) => ({
        name: g.name,
        cities: (g.cities || []).map((c) => {
          const o = { country: c.country, city: c.city, desig: c.desig, lon: c.lon, lat: c.lat }
          if (Number.isFinite(c.tMs)) o.tMs = c.tMs
          if (Number.isFinite(c.altM)) o.altM = c.altM
          return o
        })
      }))
    }
  }
  function restoreState(st) {
    if (!st) return
    clearHistory()
    activeKey.value = ''
    hidden.value = {}
    const mkSt = (s) => ({ id: newId(), country: s.country || '', city: s.city || '', desig: s.desig || '', lon: coordinate('lon', s.lon), lat: coordinate('lat', s.lat), tMs: finOrNull(s.tMs), altM: finOrNull(s.altM) })
    // 老快照（没有 filterDefault 标记）：filterOn:true 是旧出厂默认落下的、分不清是不是用户勾的 → 一次性归零；阈值保留
    const legacyFilter = st.filterDefault !== 'off', legacyCity = st.cityDefault !== 'off'
    const fill = (o) => { const f = fillOpts(o); if (legacyFilter) f.filterOn = false; if (legacyCity) f.cityShow = false; return f }
    if (st.optsByAnt && typeof st.optsByAnt === 'object') {
      const m = {}
      for (const k of Object.keys(st.optsByAnt)) m[k] = fill(st.optsByAnt[k])
      optsByAnt.value = m
    }
    optsTemplate = (st.optsTemplate && typeof st.optsTemplate === 'object')
      ? { ...fill(st.optsTemplate), beamSel: null }
      : null
    // 站点库：新快照逐天线存；老快照（st.stations）是全表共享的一份 → 原样复制给每一根【开过表的】天线
    // （optsByAnt 的键就是开过表的天线，故必须在它之后恢复），此后各表各改各的。
    if (st.stationsByAnt && typeof st.stationsByAnt === 'object') {
      const m = {}
      for (const k of Object.keys(st.stationsByAnt)) m[k] = (st.stationsByAnt[k] || []).map(mkSt)
      stationsByAnt.value = m
    } else if (Array.isArray(st.stations) && st.stations.length) {
      const m = {}
      for (const k of Object.keys(optsByAnt.value)) m[k] = st.stations.map(mkSt)
      stationsByAnt.value = m
    } else stationsByAnt.value = {}
    cityGroups.value = Array.isArray(st.cityGroups)
      ? st.cityGroups.filter((g) => g && Array.isArray(g.cities)).map((g) => ({
          id: gid(), name: String(g.name || '城市组'),
          cities: g.cities.map((c) => ({ country: c.country || '', city: c.city || '', desig: c.desig || '', lon: coordinate('lon', c.lon), lat: coordinate('lat', c.lat), tMs: finOrNull(c.tMs), altM: finOrNull(c.altM) }))
        }))
      : []
  }

  // ===== 波束筛选（选项面板；默认 beamSel=null 即全部波束 = 不筛选，与旧行为一致）=====
  function filteredBeams() { return filterBeamsByQuery(ctxBeams.value, beamQuery.value) }
  const allBi = () => ctxBeams.value.map((b) => b.bi)
  const beamOn = beamSelOn
  const beamSelIds = (o) => (o ? beamSelIdsOf(o, allBi()) : [])          // 当前勾选集（null＝全集，摊开成数组）
  // 整份写回。勾选列表的点 / 拖刷 / 连选 / 全选全部归到这一个咽喉（见 shared/ui/useCheckList.js）：
  // 一次拖刷只落一批，不是逐行落一次 —— 每落一次就要整轮重建这张表。
  const setBeamSel = (o, ids) => { if (o) o.beamSel = normBeamSel(allBi(), [...new Set(ids)]) }

  return {
    stations, stationsByAnt, rows, filteredRows, ctxInfo, query, optsByAnt, canUndo, canRedo, setActiveKey, activeKey,
    colDefs: COL_DEFS, colGroups: COL_GROUPS, getOpts, hasOpts, setOptsOf, visibleColumns, rememberOpts, resetOpts, cityShowOf, setCityShow,
    stationsOf, setStationsOf, setCityGroups,
    addEmptyStation, updateStation, removeStation, removeRow, clearStations, addStationsBulk, addStations, pasteBlock, importFromMarkers, importFromTrajectories,
    setTimeParser, setCities, applyCityGeo, applyCityGeoAll,
    cityGroups, addCityGroup, renameCityGroup, overwriteCityGroup, removeCityGroup, loadCityGroup, appendCityGroup,
    ctxBeams, beamQuery, filteredBeams, beamOn, beamSelIds, setBeamSel,
    pushUndo, dropUndo, undo, redo, compute, computeRows, getState, restoreState
  }
}
