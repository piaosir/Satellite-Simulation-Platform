// 覆盖图（GRD）逻辑 —— SATSOFT 模型：卫星 → 天线（命名覆盖）。支持多选卫星/天线。
// 选中的天线各成一层渲染到星座3D 的 scene/flat（独立图层）：所有选中天线画等值线；
// 当前聚焦(active)天线额外画分带填充。计算核心 src/viz/grd/{parse,coverage,colormap}.js。
import { ref, reactive, watch, nextTick } from 'vue'
import { reportError } from '../../shared/reportError.js'
import { errText } from '../../shared/errText.js'
import { groundTrackAt, groundTrackOffset, isGroundTrack } from '../../shared/groundTrackBore.js'
import { useContourSchemes } from './useContourSchemes.js'
import { createCoverageCapture } from './captureAntennas.js'
import { generatorOf, defaultGenerator } from './contourScheme.js'
import { parseGrd } from './parse.js'
import { sniffPatternFormat, foreignPatternToGrd } from './patFormats.js'
import { numericLabelGroup } from './contourLabels.js'
import { antennaBasis, antennaBasisEcef, beamBasisFrom, attAxesReadout, attBiasTags, POINT_KEYS, bumpPointRev, dirAzElAbout, dirToAzEl, azElGround, surfaceAzEl, projectGrid, projectGridShared, projShare, projectLimb, gridDir, gridDirs, fieldDb, bandGeometry, edgeRefineFor, refineAtDens, projectRefine, peakRefDb, stitchLoops } from './coverage.js'
import { boresightShellPoint } from './shellProj.js'
import { useAngleLines } from './useAngleLines.js'
import { angleLayer, beamContour, contourSegmentsFor } from './angleContours.js'
import { schemeColorsRGB, rgbCss, cssRgb } from './colormap.js'
import { parseLevelValues, levelValuesText, levelValues } from './levelTable.js'
import { whittakerBeam, upsampledPts, clampDensity } from './whittaker.js'   // Whittaker 插值密度（SATSOFT 同名项）
import { materialize as anMaterialize, parseRecord as anParseRecord, recordToText as anRecordText, isAnalyticText, AN_FILE_EXT } from './gaussStk.js'   // 解析高斯天线（存参数、现铺网格）
import { RS_GEO, A, B, E2, geodeticToEcef, geocentricToEcef, ecefToGeodetic, rayEllipsoid, isoElevationContourAt } from '../wgs84.js'
import { effective as displayQuality } from '../../stores/displayQuality.js'
import { appAlert } from '../../stores/alert.js'   // 应用内提示，替代会夺焦点的原生 alert
import { normEpoch, withTreeEpoch, needsTreeEpoch } from '../../shared/treeOrbitEpoch.js'   // 轨道根数星的历元（elements.epoch）口径

const perfNow = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())

const H = RS_GEO - A
const GEO_ALT = 35786              // GEO 轨道高度 km（预置星默认）：NASA 标称值（22,236 mi）
// 仰角线配色调色板（卫星属性）：新建/预置星按序分配，可逐星改色
const SAT_PALETTE = ['#66ddff', '#ffd24a', '#7cff8a', '#ff6fae', '#c78bff', '#ff9a5a', '#5ad1ff', '#ff5a5a']

const wrap180 = (x) => ((x % 360) + 540) % 360 - 180
// 合成 GRD 文本（含中文表头）→ latin1 字节流管线：导入 GRD 全程按 latin1 字节串收发（open/save/raw
// 均 latin1，导出时 toBytes 逐字符取低 8 位），字节保真。而合成文本是真正的 Unicode 串（表头有中文/
// 全角字符），直接交 latin1 save 会把多字节字符截成单字节乱码——导出的 .grd 表头即被写坏（数值区为
// ASCII 不受影响，但文件被污染）。此处先编码为 UTF-8 字节、以 latin1 字符串承载，使其符合管线的
// 「latin1 字节串」约定：存盘/读回/导出全程字节保真，落盘文件即标准 UTF-8 .grd。
function utf8BytesAsLatin1(s) {
  const b = new TextEncoder().encode(String(s == null ? '' : s))
  let o = ''
  for (let i = 0; i < b.length; i += 8192) o += String.fromCharCode.apply(null, b.subarray(i, i + 8192))
  return o
}
// 凸包（Andrew monotone chain），输入 [[x,y]...]，返回 CCW 顶点环（<3 点原样返回）。
function convexHullCCW(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (p.length < 3) return p
  const crs = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lo = []
  for (const q of p) { while (lo.length >= 2 && crs(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q) }
  const up = []
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && crs(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q) }
  lo.pop(); up.pop()
  return lo.concat(up)   // CCW
}
// 卫星可见地平弧（0°仰角线）的凸包，u=lon−satLon 解缠空间、CCW，供 bandGeometry 沿地平平滑裁剪覆盖填充。
// 只随卫星位置变 → 缓存到缓存条目 c（拖拽指向不动卫星位置，命中缓存）。失败返回 null（bandGeometry 回退半平面裁）。
function satHull(c) {
  const lon = c.meta.satLon, lat = c.meta.satLat || 0, alt = c.meta.satAlt
  const key = lon + ',' + lat + ',' + alt
  if (c._hull && c._hull.key === key) return c._hull.hull
  let hull = null
  // 采样点数 = 地平弧凸包顶点数：越地平的填充三角形按 clipToHull 裁到此环，环越密 → 外缘越接近真圆弧。
  // 2026-09-06 实测（361×361 全地球 GRD、4 波束、12 档）：跨地平因而要走 clipToHull 的三角形只占
  // 全部三角形的 1.24%（9358 / 76 万）—— 当年 120→80 的折中是在别的工况上量的，这里不成立。
  // 代价曲线（bandGeometry 整轮）：80→122ms · 120→120ms · 240→139ms · 360→163~196ms。
  // ★ 2026-09-06 分带填充 GPU 化之后这个折中的前提又变了一次：屏上 2D 那条路【根本不用 hull】
  //   （片元逐像素按 dot(P′,Ŝ′)≥1 精确判地平，见 flatmap/glField.js），hull 只剩 3D 与导出两个用户。
  //   于是「环密一点就拖慢在屏上拖拽」这条顾虑没了 —— 取 240：外缘比 100 点更贴真弧，代价
  //   （3D 每次重算 +19 ms、导出一次性）换的是【出图】上那一圈边缘。
  const arc = isoElevationContourAt(geodeticToEcef(lon, lat, alt), 0, 240)
  if (arc && arc.length >= 3) {
    const ring = convexHullCCW(arc.map((p) => [wrap180(p[0] - lon), p[1]]))
    if (ring.length >= 3) hull = { ring, satLon: lon }
  }
  c._hull = { key, hull }
  return hull
}

// hooks.getTargetEcef(id) → 目标星当前 ECEF（km）或 null：对星指向（boreType='sat'）用。
// hooks.getAttAxes(meta, st) → {z:[3], up:[3]}（标准 ECEF 单位矢量）或 null：姿态 + 挂点（boreType='att'）用，
//   宿主按当前仿真时刻 × 本体姿态律 × st.boreMount 解出，须自带分桶缓存、返回纯数组（逐波束热路径）。
//   可选附带（有就用，没有按缺省口径推）：law（实际生效的律，解不出退 nadir 时就是 'nadir'）、fallback（律退过）、
//   mount（实际生效的挂点 id）、src（该挂点 + 姿态律绑定内容的签名串）、body:{X,Y,Z}（本体三轴，指向误差绕它施加）。
// hooks.getMountOptions(antKey) → [{id, name, match}]、hooks.getAttLaw(antKey) → 律名：「挂点」下拉与读数用。
// hooks.attReady() → false = 宿主的本体绑定还在路上（启动时）：这时解出的是缺省挂点 / nadir 律，不据此写 attEquiv。缺省视为就绪。
// hooks.getBodyAttitude / setBodyAttitude / getBodyAttSeed / bodyTargetKey / bodyKeyLabel / openBodyEditor：「姿态 + 挂点」一节
//   就地改本星姿态律用（见下方 bodyAttitude 一段）；不给 = 面板不出姿态律那几行。
// 由宿主页注入——星历/时间轴都在页面手里，本模块不自己碰 SGP4。
export function useGrdCoverage(getScene, getFlat, isFlat = () => false, hooks = {}) {
  // 卫星树（唯一真相）：预置星(index) / 自定义星 / 星座关联星 共用同一数组。
  // 天线与仰角线按卫星 folder 归属。独立地面仰角线沿用 elevline 节点及其位置。
  const sats = ref([])              // 卫星节点数组
  const expanded = ref({})          // folder → 是否展开
  const selected = ref([])          // 已选天线 key 列表（folder|name）
  const active = ref('')            // 聚焦天线 key（设置/填充对象）
  const pendingActive = ref('')
  let activeRequest = 0
  const loading = ref(false)
  let loaded = false
  const cache = new Map()           // key → { meta, beams, settings, rec? }（rec = 解析天线的参数记录，gaussStk.js）
  // 解析天线记录的修订号：cache 不是响应式的，建 / 改解析天线都 +1，读 analyticRecordOf 的 computed 靠它醒
  const anRev = ref(0)
  // 聚焦天线【当前画面上】的峰值读数 { db, lon, lat, hit }：由图层构建顺手记下（对地/对星两个
  // 视图各自的构建器都写这里），面板 tip 直接读 → 与地图上标出来的那个点永远是同一个数。
  // hit = 峰值方向真打在那个面上（对地＝WGS84 椭球，对星＝那层壳）；false 时 lon/lat 只是
  // 地平/相切方向上的锚点，不是读数，坐标一律不显示。
  // meta.peakDb/meta.peak 是导入时按标称指向烘的，拖了指向就过时，故不再拿它当读数。
  // ★ 两个视图各存一份（ground / shell）：天线设置是共享的，改任一项两边的 recompute 都会醒来，
  //   共用一个槽位会互相冲刷 —— 面板按自己是哪个视图取自己那一份。
  const livePeak = ref({ ground: null, shell: null })
  const setLivePeak = (src, p) => { livePeak.value = { ...livePeak.value, [src]: p } }
  // 已存档但尚未加载到 cache 的天线设置（key → cfg）：恢复时从存档灌入，天线一经 ensureLoaded 即套用并移出。
  // 作用：清除绘图(selected 清空)/未绘制的天线，其设置依旧随 getState 回存到本地，不丢失（后续改数据库的过渡形态）。
  const pendingCfgs = new Map()

  const STEP = 1   // 电平间隔（固定 1 dB，用户不可见）
  // 默认 5 档：相对峰值 −1..−5；绝对模式（默认）下换算为 peakDb + (−1..−5) 的绝对值（无 peak 时退回相对数值）。
  // jet 配色按值自动分配（填充色与线色默认同色，可分别改）。
  // 一档的可选样式（SATSOFT Contour Levels 双击那一栏）：三项缺省 null = 跟全局（线宽 / 线型 / 填充透明度）
  const LV_BLANK = { name: '', labelT: null, color: '', lineColor: '', locked: false, lineSet: false, dash: null, width: null, fillAlpha: null }
  function defaultLevels(peakDb) {
    const abs = Number.isFinite(peakDb)
    const lv = [-1, -2, -3, -4, -5].map((v) => ({ v: abs ? +(peakDb + v).toFixed(2) : v, ...LV_BLANK }))
    recolorList(lv); return lv
  }
  // 按值升序分配 jet 色（外圈冷、内圈热）。locked 标记「用户手动配过色」的档：整档锁定，填充与线色
  // 都不再被 jet 重配（记忆到用户下次再改，增删档不抹手动色）。lineSet 表示线色已单独设定（改填充时不跟随）。
  function recolorList(lv, scheme = 'jet') {
    const n = lv.length; if (!n) return
    const cols = schemeColorsRGB(scheme, n)
    lv.map((_, i) => i).sort((a, b) => lv[a].v - lv[b].v).forEach((idx, rank) => {
      if (lv[idx].locked) return
      const css = rgbCss(cols[rank]); lv[idx].color = css; lv[idx].lineColor = css
    })
  }

  const s = reactive({
    fill: false, alpha: 0.78, line: true, lineWidth: 1.6, lineStyle: 'solid', lineAlpha: 1,   // 默认不填充（多天线/多星叠加时按需逐个开启）；alpha 只管填充，lineAlpha 只管等值线
    // ctype（SATSOFT Contour Type）：rel 相对峰值 | relInput 相对输入值(refDb) | abs 绝对。
    // labelAbs：相对档时数值标签印【绝对 dB】（SATSOFT 的 relative dB w/ absolute levels 两档）。
    ctype: 'abs', refDb: 0, labelAbs: false, levels: defaultLevels(), generator: defaultGenerator({ ctype: 'abs' }),
    pol: 'RSS', gainOffset: 0, pathLoss: 'none', whitDens: 1,   // whitDens：Whittaker 插值密度，1 = 关（见 whittaker.js）
    boreType: 'azel', boreLon: null, boreLat: 0, boreAz: 0, boreEl: 0, yaw: 0,
    boreSat: null, boreSatName: '',   // 对星指向（boreType='sat'/'satoff'）的目标星身份 + 显示名
    boreOffAz: 0, boreOffEl: 0,       // 对星跟踪 + 偏置（boreType='satoff'）：相对目标星方向的 az/el 偏置
    borePtLon: null, borePtLat: 0, borePtAlt: 550,   // 空间点指向（boreType='point'）：地心经纬度 + 高度 km
    boreLock: true,     // 指向锁定（默认开）：卫星移动时 boresight 钉在地面目标不动（天线重新指向）；关则随星下点平移
    // 姿态 + 挂点（boreType='att'，DESIGN2 §4）：视轴 = 本体姿态律 × 挂点（宿主经 hooks.getAttAxes 解出），
    //   boreMount  —— 挂点 id（绑定里 mounts[].id）；'' = 宿主的缺省口径（antennaRef 指向本天线的挂点 → 否则本体 +Z / up −Y）
    //   boreManual —— 切回「手动」时恢复哪一档（切进 att 时记下当时的 boreType；手动那组字段在 att 期间原样不动）
    // （等效手动指向 attEquiv 不在面板态里：它只存在逐天线 cfg 上，由宿主经 setAttEquiv 定时写回，见那里）
    boreMount: '', boreManual: 'azel',

    beamsToPlot: [0],   // 多波束 GRD：要绘制的波束序号（SATSOFT「Beams To Plot」多选；共用本天线同一套电平/极化设置）
    beamNames: {},      // 波束序号 → 自定义波束名（空=用默认「波束 N」）。地图标注与选波束列表均用此名，不再用天线名+波束名
    // 全局显示选项（与 GXT 一致；不随聚焦天线切换，对所有选中天线生效）：波束名 / 峰值点 / 峰值电平 / 数值标签
    // 默认四项全关：新天线导入即为干净地图（无波束名/峰值点/峰值电平/数值标注），需要时再逐项开启
    showName: false, nameSize: 16, showBore: false, boreSize: 0.5, showRay: false, showPeak: false, peakSize: 5, showVal: false, valSize: 12,
    // 数值标签排布（SATSOFT Contour Labels）：single 一档一个（现行默认，可拖）/ interval 沿线按间隔重复；
    // labelGap = 间隔，单位是「标签宽」（SATSOFT 的 Interval，默认 35）。labelWithName：有自定义名时印「值 名称」。
    // fontBold：三类标签（波束名 / 峰值电平 / 数值）共用的字重（SATSOFT Font Weight）。
    labelMode: 'single', labelGap: 35, labelWithName: false, fontBold: false,
    // 逐项颜色（对地/对星两视图同一套值；出厂值即从前写死在两个渲染器里的那几个：
    // 波束名/峰值点/数值标签白，峰值读数偏冷灰一档——读数是波束名的附属行，压一档才不抢它）
    nameColor: '#ffffff', boreColor: '#ffffff', peakColor: '#cfd6df', valColor: '#ffffff',
    // 波束射线样式（对地＝卫星↔峰值点连线，对星＝沿视轴射出的那条线；两视图同一套值）
    rayColor: '#ffb14a', rayWidth: 1.2, rayOpacity: 0.75
  })
  // 天线姿态基底，两大类五种指向来源：
  //  【对地指向】geo  —— 地表目标点
  //             azel —— 相对星下天底的固定 Az/El 偏置（可指深空）
  //  【对星指向】sat    —— 直指另一颗卫星（星间链路）。目标位置由宿主按【当前时间轴时刻】解算，故 basis 随时间走。
  //                        这是能表达「低轨打 GSO」这类【反天底】指向的模式：geo 只能瞄地表点，azel 的 El
  //                        虽然数学上能超过地平、但那是相对天底的固定偏置，不跟着目标星走。
  //             satoff —— sat 再叠一层相对目标星方向的 az/el 偏置（瞄目标星旁边某个方向；偏置 0 时严格等于 sat）
  //             point  —— 空间中一个【地心经纬度 + 高度】的定点（轨道壳层上的点）。与 geo 同为「钉住不动的
  //                        目标点、星动天线重指」，只是点不在地表——不依赖任何在场卫星，可自由拖。
  // 目标星解析不到（未在场 / 星历缺失）时退回天底，不让整层覆盖凭空消失。
  // ★ 公式本体在 coverage.beamBasisFrom（纯函数）：时段扫描要按任意时刻重建基底，两条路共用一份口径。
  //   这里只负责把「目标星身份 → 当前 ECEF」这一步经 hooks 解出来喂进去。
  //  【姿态 + 挂点】att —— 视轴 / up 由宿主按本体姿态律 × 挂点解出（hooks.getAttAxes，按仿真时刻分桶缓存、返回纯数组）。
  //                        解不到（没绑定 / 挂点删了 / 启动时绑定还没到）→ 退回天底，绑定一到签名变了自动重投影（basisKeyOf）。
  function beamBasis(meta, st) {
    if (st.boreType === 'att') return beamBasisFrom(meta, st, null, attAxesOf(meta, st))
    const T = (st.boreType === 'sat' || st.boreType === 'satoff') && st.boreSat && hooks.getTargetEcef
      ? hooks.getTargetEcef(st.boreSat) : null
    return beamBasisFrom(meta, st, T)
  }
  // att 档的挂点轴 {z, up}（标准 ECEF 单位矢量）或 null。宿主缺钩子 / 抛错一律 null（退天底，不让覆盖凭空消失）。
  // ★ 逐波束热路径（syncBeamProj / basisKeyOf / peakPoint / beamRefPos）会反复问同一根天线：缓存在宿主那边（100 ms 分桶），这里不再缓存。
  function attAxesOf(meta, st) {
    if (!hooks.getAttAxes || !meta) return null
    let r = null
    try { r = hooks.getAttAxes(meta, st) } catch { r = null }
    return r && Array.isArray(r.z) && r.z.length === 3 && Number.isFinite(r.z[0]) && Number.isFinite(r.z[1]) && Number.isFinite(r.z[2]) ? r : null
  }
  // 解算这组挂点轴用的星位（宿主随轴带回的 r.S，ECEF km）→ meta（等效指向 / 读数 / 落点用）。
  // ★ 有星历的星，宿主按【当前仿真时刻】SGP4 取位解姿态、不看 meta；而 c.meta 只在 tickLive 里刷新（画着的 / 性能表 / 对星那几根），
  //   聚焦了没勾选、画过又取消勾选的天线 meta 停在导入时 / 上次画的时刻。等效 az/el/ψ 是「相对该时刻星下点」的量：
  //   星位必须与轴同一时刻、同一颗星（与宿主 grdAttTick 取 ax.S 同口径），差 1 min 的 LEO 就差出 2–3°。
  //   S 与 meta 星位差 < 1 mm（固定星：宿主就是拿 meta 解的）→ 原样用 meta，不经大地坐标往返，固定星逐位不变。
  function attMetaOf(m, r) {
    const P = r && r.S
    if (!m || !Array.isArray(P) || P.length !== 3 || !Number.isFinite(P[0]) || !Number.isFinite(P[1]) || !Number.isFinite(P[2])) return m
    const M = geodeticToEcef(m.satLon, m.satLat || 0, m.satAlt)
    if (Math.hypot(P[0] - M[0], P[1] - M[1], P[2] - M[2]) < 1e-6) return m
    const g = ecefToGeodetic(P[0], P[1], P[2])
    if (!Number.isFinite(g.lon) || !Number.isFinite(g.lat) || !Number.isFinite(g.h)) return m
    return { ...m, satLon: g.lon, satLat: g.lat, satAlt: g.h }
  }
  // att 档此刻的「星位 + 基底」（聚焦天线读数 / 落点、等效指向共用）：轴与星位同一时刻
  function attBasisNow(m, st) {
    const ax = attAxesOf(m, st)
    const mm = attMetaOf(m, ax)
    return { ax, meta: mm, b: beamBasisFrom(mm, st, null, ax) }
  }
  // att 档的投影签名（z / up 取到 1e-6，≈ GEO 处 36 m）：签名变了才重投影。解不到给 'x'（退天底那一版）
  const attSigOf = (meta, st) => {
    const r = attAxesOf(meta, st)
    if (!r) return 'x'
    const q = (v) => Math.round(v * 1e6)
    const u = Array.isArray(r.up) && r.up.length === 3 ? r.up : [0, 0, 0]
    return q(r.z[0]) + ',' + q(r.z[1]) + ',' + q(r.z[2]) + ',' + q(u[0]) + ',' + q(u[1]) + ',' + q(u[2])
  }
  // 挂点下拉候选 / 姿态律名（面板读；宿主注入，缺省只有「缺省挂点」一项）。key 缺省 = 聚焦天线
  function mountOptions(key) {
    const k = key || active.value
    let r = null
    try { r = hooks.getMountOptions ? hooks.getMountOptions(k) : null } catch { r = null }
    return Array.isArray(r) && r.length ? r : [{ id: '', name: '', match: false }]
  }
  function attLaw(key) {
    const k = key || active.value
    try { return (hooks.getAttLaw && hooks.getAttLaw(k)) || 'nadir' } catch { return 'nadir' }
  }
  const attReady = () => { try { return !hooks.attReady || hooks.attReady() !== false } catch { return true } }
  // D9 等效手动指向的「来源签名」：决定 attEquiv 的全部【非时变】输入 —— 所选挂点 > 实际生效的挂点（所选的不在绑定里时宿主
  // 按缺省口径退：antennaRef 命中本天线的那副，否则本体 +Z）| 实际生效的姿态律（律退过记 '!'）| 旋转 Rot | 宿主给的绑定签名。
  // 链路预算回填指纹拼的是它（grdParam.grdFillBase）：随仿真时刻变的三个角不进指纹（否则每秒都「输入变了」冲掉手改值），
  // 输入一变签名跟着变 → 回填重取；早先按别的挂点 / 别的律写下的那份 attEquiv 签名对不上，新的一到指纹就变（自愈）。
  // 宿主没把 mount / law 随轴带回来时按它给的下拉候选与绑定律推（与宿主 grdMountIdFor 同一套退法）
  function attSrcSig(key, st, r) {
    const want = typeof st.boreMount === 'string' ? st.boreMount : ''
    let eff = r && typeof r.mount === 'string' ? r.mount : null
    if (eff == null) {
      const opts = mountOptions(key)
      const hit = opts.find((o) => o && o.id && o.match)
      eff = want && opts.some((o) => o && o.id === want) ? want : (hit ? hit.id : '')
    }
    const law = (r && typeof r.law === 'string' && r.law) || attLaw(key)
    return want + '>' + eff + '|' + law + (r && r.fallback ? '!' : '') + '|' + (Number(st.yaw) || 0)
      + (r && typeof r.src === 'string' && r.src ? '|' + r.src : '')
  }
  // 某根天线（缓存项 c）此刻的等效手动指向 {boreAz, boreEl, yaw, sig}（D9，纯数据）：与面板读数 attReadout 同一条式子
  // （attAxesReadout 回代 antennaBasisAzEl 与 att 基底同一基底，单测 modelAttPointing ⑤）。
  // 非 att 档 → undefined（不动）；姿态解不出 → null（渲染端此刻退天底 + Rot，采样器缺 attEquiv 也退天底 + Rot，两边同口径）
  function attEquivNow(key, c) {
    const st = c && c.settings, m = c && c.meta
    if (!st || !m || st.boreType !== 'att') return undefined
    const { ax: r, meta: mm, b } = attBasisNow(m, st)   // 星位取解算这组轴用的那个（attMetaOf），不取可能停着的 c.meta
    if (!r) return null
    const q = attAxesReadout(mm, b)
    if (!q || !Number.isFinite(q.az) || !Number.isFinite(q.el)) return null
    const r6 = (v) => Math.round(v * 1e6) / 1e6
    let yaw = Number.isFinite(q.psi) ? q.psi : (Number(st.yaw) || 0)   // 视轴 ∥ 地轴时 ψ 无定义：只剩 Rot 偏置（同 attEquivOf）
    yaw = ((yaw % 360) + 540) % 360 - 180; if (yaw === -180) yaw = 180
    return { boreAz: r6(q.az), boreEl: r6(q.el), yaw: r6(yaw), sig: attSrcSig(key, st, r) }
  }
  // 同步写回某根 att 档天线 cfg 上的 attEquiv（切档 / 换挂点 / 改 Rot 的那一拍、落盘前各走一次）：
  // 这样落盘的 attEquiv 恒与同一份 cfg 里的挂点 / Rot 对得上 —— 时钟停着（宿主的定时写回不跑）也一样
  function syncAttEquiv(key, c) {
    if (!c || !c.settings || c.settings.boreType !== 'att' || !attReady()) return
    const eq = attEquivNow(key, c)
    if (eq !== undefined) c.settings.attEquiv = eq
  }
  // 目标星当前是否解析得到（面板据此提示「目标星不在场」）
  const boreSatResolved = (st) => !!(st && (st.boreType === 'sat' || st.boreType === 'satoff') && st.boreSat && hooks.getTargetEcef && hooks.getTargetEcef(st.boreSat))
  // 当前聚焦天线 boresight 的地表落点（深空/对星/空间点则 null）：供 tip 显示与 geo↔azel 互换
  function boreGround() {
    const m = antMeta(); if (!m) return null
    if (s.boreType === 'sat' || s.boreType === 'satoff' || s.boreType === 'point') return null
    if (s.boreType === 'att') {   // 视轴随姿态律走：沿视轴射线交 WGS84 椭球（越地平 → null）；星位与轴同一时刻（attMetaOf）
      const { b } = attBasisNow(m, s)
      const P = rayEllipsoid(b.S, b.z)
      if (!P) return null
      const g = ecefToGeodetic(P[0], P[1], P[2])
      return { lon: g.lon, lat: g.lat }
    }
    if (s.boreType === 'azel') return azElGround(m.satLon, m.satLat || 0, m.satAlt, s.boreAz || 0, s.boreEl || 0)
    return { lon: s.boreLon == null ? m.satLon : s.boreLon, lat: s.boreLat || 0 }
  }
  // 当前聚焦天线的 boresight 方向（ECEF 单位矢量）与源星位置：拖拽/切模式取初值用
  function boreDir() {
    const m = antMeta(); if (!m) return null
    const b = beamBasis(m, s)
    return { S: b.S, d: b.z }
  }
  // 当前视轴打在半径 R 壳层上的落点 {lon, lat, altKm}（地心口径）：3D 拖拽据此定转动增益
  function boreTip(R) {
    const bd = boreDir()
    return bd ? boresightShellPoint(bd.S, bd.d, R) : null
  }

  // ==================== 天线视轴（boresight axis）====================
  // 一根天线【一条】线：从源星沿方向图坐标系的 z 轴（u=v=0 那个方向）射出去。
  // ★ 这不是「每个波束一条」——多波束天线的 94 个波束共用同一根反射面/同一个视轴，逐波束连线既不是
  //   物理上的一根轴，94 条粗线本身也是每帧几十次几何分配（94 波束下点播放就卡在这里）。
  //   要看单个波束打在哪，那是「峰值点」那个开关的事。
  // 目标轨道壳层的最近正交点；地表另用 WGS84 椭球求交。
  function axisHit(S, d, R) {
    const rS = Math.hypot(S[0], S[1], S[2]) || 1
    const b = 2 * (S[0] * d[0] + S[1] * d[1] + S[2] * d[2]), c = rS * rS - R * R
    const disc = b * b - 4 * c
    if (disc < 0) return null
    const sq = Math.sqrt(disc), t1 = (-b - sq) / 2, t2 = (-b + sq) / 2
    const t = t1 > 1e-6 ? t1 : (t2 > 1e-6 ? t2 : 0)
    if (!(t > 0)) return null
    return { rS, P: [S[0] + t * d[0], S[1] + t * d[1], S[2] + t * d[2]] }
  }
  // keys 里每根天线一条视轴。对地 R 为空，对星传最外一层壳层半径；
  // 交不着就退到 rS×1.15 的球，保证线一直看得见。
  function buildAxisRays(keys, R = null, flatPath = false) {
    if (!s.showRay) return []
    const D = 180 / Math.PI, out = []
    for (const key of (keys || [])) {
      // 直接取缓存算基底，不走 getPerfContext —— 后者顺带 map 出【全部波束】的清单（94 波束就是每帧
      // 94 个对象 + 94 次取名），而这里只要 S 和 z 两个矢量。拖拽热路径上这笔白账尤其贵。
      const c = cache.get(key); if (!c || !c.meta || !c.beams) continue
      if (ephGone(c.meta.folder)) continue                       // 关联星无星历：不画轴（同 buildLayer）
      const b0 = beamBasis(c.meta, c.settings)
      const S = b0.S, d = b0.z
      const rS = Math.hypot(S[0], S[1], S[2]) || 1
      const earth = rayEllipsoid(S, d)
      const hit = (R != null && axisHit(S, d, R)) || axisHit(S, d, rS * 1.15)
      const ground = earth && (R == null || !hit ||
        Math.hypot(...earth.map((v,i) => v-S[i])) < Math.hypot(...hit.P.map((v,i) => v-S[i])))
      const P = ground ? earth : hit?.P
      if (!P) continue
      const coordinates = p => ground ? ecefToGeodetic(...p) :
        { lon: Math.atan2(p[1], p[0]) * D, lat: Math.atan2(p[2], Math.hypot(p[0], p[1])) * D }
      const to = { ...coordinates(P), surface: !!ground, rKm: Math.hypot(...P) }
      const path = []
      if (flatPath) {
        for (let i = 0; i <= 48; i++) {
          const ll = coordinates(S.map((v,k) => v + (P[k]-v)*i/48))
          path.push([ll.lon, ll.lat])
        }
      }
      out.push({
        from: { lon: Math.atan2(S[1], S[0]) * D, lat: Math.asin(Math.max(-1, Math.min(1, S[2] / rS))) * D, rKm: rS },
        to, path,
        color: s.rayColor, width: s.rayWidth, opacity: s.rayOpacity
      })
    }
    return out
  }
  // 指向模式（STK 口径）＝ 底层 boreType(geo/azel)+boreLock 两字段的规范组合，UI 只暴露单一「模式」：
  //   目标跟踪 Targeted     = geo + 锁定：boresight 钉住固定经纬点，星动天线重指向、足迹中心不动（STK Targeted + Tracking Boresight）
  //   星下点跟随 Ground-track = geo + 不锁定：足迹随星下点平移、保持相对经纬偏置（本平台自有模式，STK 无对应项）
  //   本体固定 Fixed        = azel(不锁定)：相对天底固定 Az/El，星动足迹随之扫过地面（STK Fixed）
  //   天底 Nadir            = azel(不锁定) 且 Az=El=0：boresight 恒指星下点（Fixed 的特例）
  //   对星跟踪 Sat-track    = sat：boresight 直指另一颗卫星，随两星相对运动实时重指（星间链路；可指反天底）
  //   对星跟踪+偏置          = satoff：sat 再叠一层相对目标星方向的 az/el 偏置
  //   空间点 Space-point    = point：钉住空间中一个「地心经纬度 + 高度」的定点（不依赖在场卫星，可自由拖）
  // 后三者是【对星指向】，UI 里与前四者分作两个 optgroup。
  function boreModeOf() {
    if (s.boreType === 'att') return 'att'
    if (s.boreType === 'sat') return 'sat'
    if (s.boreType === 'satoff') return 'satoff'
    if (s.boreType === 'point') return 'point'
    if (s.boreType === 'azel') return (!s.boreAz && !s.boreEl) ? 'nadir' : 'fixed'
    return s.boreLock !== false ? 'target' : 'groundtrack'
  }
  // 切模式只改这两字段：boreType 变化交给既有 watch(s.boreType) 无缝换算当前指向（geo↔azel 不跳变）。
  // Nadir 需把 Az/El 归零、覆盖换算结果，故在 nextTick（换算 watch 冲刷之后）再置 0；持久化同样延到换算完成后，避免存到中间态。
  // 切到 point 前先按【当前指向】反推空间点，切到 satoff 前把偏置归零 —— 两处都保证换模式时指向不跳变。
  function setBoreMode(mode) {
    if (!antMeta()) return
    if (mode === 'target') { s.boreType = 'geo'; s.boreLock = true }
    else if (mode === 'groundtrack') { s.boreType = 'geo'; s.boreLock = false }
    else if (mode === 'fixed') { s.boreType = 'azel'; s.boreLock = false }
    else if (mode === 'nadir') { s.boreType = 'azel'; s.boreLock = false }
    else if (mode === 'sat') { s.boreType = 'sat'; s.boreLock = false }   // 目标星在 boreSat，另设
    else if (mode === 'satoff') { if (s.boreType !== 'satoff') { s.boreOffAz = 0; s.boreOffEl = 0 } s.boreType = 'satoff'; s.boreLock = false }
    else if (mode === 'point') { syncBorePoint(); s.boreType = 'point'; s.boreLock = false }
    else if (mode === 'att') { setBoreSource('att'); return }
    else return
    nextTick(() => { if (mode === 'nadir') { s.boreAz = 0; s.boreEl = 0 } persistActive() })
  }
  // 指向来源：'manual'（上面七种模式）| 'att'（姿态 + 挂点）。
  // 切进 att 只记下当时的 boreType（boreManual），手动那组字段（经纬 / az·el / 目标星 / 空间点 / 锁定）原样不动 ——
  // 切回来就是切走之前那一档、那一个指向，不经任何折算（boreType 的换算 watch 对 att 两头都放行）。
  // 拖拽波束在 att 档没有意义（视轴归姿态律管），切进来时顺手关掉。
  function setBoreSource(src) {
    if (!antMeta()) return
    if (src === 'att') {
      if (s.boreType === 'att') return
      if (dragBore.value) setDragBore(false)
      s.boreManual = s.boreType && s.boreType !== 'att' ? s.boreType : 'azel'
      s.boreType = 'att'
    } else {
      if (s.boreType !== 'att') return
      s.boreType = s.boreManual && s.boreManual !== 'att' ? s.boreManual : 'azel'
    }
    nextTick(() => persistActive())
  }
  // 选挂点（'' = 宿主缺省口径）。指向 watch 带着 boreMount，改了即重投影 + 回存
  function setBoreMount(id) {
    if (!antMeta()) return
    s.boreMount = typeof id === 'string' ? id : ''
  }
  // 「姿态 + 挂点」一节就地改本星的姿态律（面板 GrdAttitudeFields 用；key 缺省 = 聚焦天线）。全部转宿主 hooks：
  //   getBodyAttitude(antKey)  → { satKey, attitude:{law, params} } | null（本星绑定里的姿态律；读宿主的响应式版本号，绑定一变面板就醒）
  //   setBodyAttitude(antKey, attitude) → Promise<{ok, code?, errors}>（与已有绑定合并后落盘，先落本地缓存）
  //   getBodyAttSeed(meta)     → { X, Y, Z, S, gmstRad } | null（此刻的本体三轴 / 星位 / GMST：切到目标 / 惯性律时据此补内容，视轴不跳）
  //   bodyTargetKey(item)      → 本体身份键 | null（目标星搜索结果 → target 律的 satKey）
  //   bodyKeyLabel(satKey)     → 显示名
  //   openBodyEditor(antKey)   → 打开模型工作台「卫星」页（挂点表在那里编辑）
  // 姿态律改了不必这边手动重投影：宿主绑定一变就清掉挂点轴缓存并补一拍（tickLive 按挂点轴签名判 moved）。
  function bodyAttitude(key) {
    try { return hooks.getBodyAttitude ? hooks.getBodyAttitude(key || active.value) || null : null } catch { return null }
  }
  function setBodyAttitude(att, key) {
    if (!hooks.setBodyAttitude) return Promise.resolve({ ok: false, code: 'no-host', errors: [] })
    try { return Promise.resolve(hooks.setBodyAttitude(key || active.value, att)) } catch { return Promise.resolve({ ok: false, code: 'host', errors: [] }) }
  }
  function bodyAttSeed() {
    const m = antMeta()
    try { return m && hooks.getBodyAttSeed ? hooks.getBodyAttSeed(m) || null : null } catch { return null }
  }
  const attTargetKey = (item) => { try { return hooks.bodyTargetKey ? hooks.bodyTargetKey(item) || null : null } catch { return null } }
  const attKeyLabel = (satKey) => { try { return hooks.bodyKeyLabel ? hooks.bodyKeyLabel(satKey) || '' : '' } catch { return '' } }
  const bodyEditorOk = () => !!hooks.openBodyEditor
  function openBodyEditor(key) { try { if (hooks.openBodyEditor) hooks.openBodyEditor(key || active.value) } catch { /* 宿主打不开工作台：静默 */ } }
  // 「姿态 + 挂点」读数（聚焦天线；面板 boreTip 用）：{ law, cfgLaw, fallback, mount, az, el, psi, lon, lat, tags } —— 全是数字 / 标识，没有判定。
  // law = 实际生效的律（宿主随轴带回的；没带就是绑定里配的那条），cfgLaw = 绑定里配的；两者不同即律退过（目标 / 太阳解不出 → 对地定向）
  // tags = 滚转 / 俯仰 / 偏航偏置此刻各推动 Az / El / ψ 中的哪一个（coverage.attBiasTags；宿主没带本体轴 → null）
  function attReadout() {
    const m = antMeta(); if (!m || s.boreType !== 'att') return null
    const { ax, meta: mm, b } = attBasisNow(m, s)   // 与 attEquivNow 同一条式子、同一个星位
    const r = attAxesReadout(mm, b) || { az: null, el: null, psi: null }
    const P = rayEllipsoid(b.S, b.z)
    const g = P ? ecefToGeodetic(P[0], P[1], P[2]) : null
    const cfgLaw = attLaw()
    const law = (ax && typeof ax.law === 'string' && ax.law) || cfgLaw
    return { law, cfgLaw, fallback: !!(ax && ax.fallback), mount: s.boreMount || '', resolved: !!ax, az: r.az, el: r.el, psi: r.psi, lon: g ? g.lon : null, lat: g ? g.lat : null,
      bodyYaw: ax && Number.isFinite(ax.yawDeg) ? ax.yawDeg : null,   // 本体偏航（宿主随轴带回：nadir = 偏航偏置、yawSteer = 此刻的导引角）
      tags: ax ? attBiasTags(mm, b) : null }
  }
  // D9：宿主定时把「当前仿真时刻的等效手动指向」写回某根天线（不必是聚焦天线）。只写该天线 cfg 上的 attEquiv（纯数据），
  // 不碰其余指向字段、不碰面板态、不触发重投影（att 档的投影由姿态签名驱动）。还没载入的天线写进待恢复的那份 cfg。
  // 写的时候按该 cfg 此刻的挂点 / Rot / 生效律盖上来源签名 sig（见 attSrcSig）；宿主绑定没就绪（attReady false）不写。
  function setAttEquiv(key, eq) {
    if (!attReady()) return
    const v = eq && Number.isFinite(eq.boreAz) && Number.isFinite(eq.boreEl) && Number.isFinite(eq.yaw)
      ? { boreAz: +eq.boreAz, boreEl: +eq.boreEl, yaw: +eq.yaw } : null
    const c = cache.get(key)
    if (c && c.settings) {
      if (v && c.settings.boreType === 'att' && c.meta) v.sig = attSrcSig(key, c.settings, attAxesOf(c.meta, c.settings))
      c.settings.attEquiv = v
    } else {
      const p = pendingCfgs.get(key)
      if (p) p.attEquiv = v ? (p.attEquiv && typeof p.attEquiv.sig === 'string' ? { ...v, sig: p.attEquiv.sig } : v) : null
    }
  }
  // 按当前 boresight 方向反推空间点（打在「默认壳层」上，宿主可经 hooks.defaultBoreAlt 给高度；
  // 缺省沿用上次的 borePtAlt）。切到 point 模式与首次拖拽前调用，避免指向凭空跳到某个旧坐标。
  function syncBorePoint() {
    if (s.boreType === 'point' && s.borePtLon != null) return
    const alt = (hooks.defaultBoreAlt && hooks.defaultBoreAlt()) || s.borePtAlt || 550
    const bd = boreDir(); if (!bd) { s.borePtAlt = alt; return }
    const p = boresightShellPoint(bd.S, bd.d, A + alt)
    // 只在算得出有限值时才写：当前指向的经纬度被清空（v-model.number 落空串）时 basis 会退化成 NaN，
    // 写进去就成了「NaN°E」，之后每次投影都是空的、还救不回来。
    if (p && Number.isFinite(p.lon) && Number.isFinite(p.lat)) { s.borePtLon = +p.lon.toFixed(4); s.borePtLat = +p.lat.toFixed(4) }
    s.borePtAlt = alt
  }
  // 设定 / 清除对星指向的目标（id = 宿主认得的身份串，见 hooks.getTargetEcef；name 仅供显示）
  function setBoreSat(id, name) {
    if (!antMeta()) return
    s.boreSat = id || null
    s.boreSatName = name || ''
    if (id && s.boreType !== 'satoff') s.boreType = 'sat'
    persistActive()
    reproject(); recompute()
  }
  // 直接设定空间点指向（面板输入 / 3D 拖拽落点共用）
  function setBorePoint(lon, lat, altKm) {
    if (!antMeta()) return
    if (Number.isFinite(lon)) s.borePtLon = +lon.toFixed(4)
    if (Number.isFinite(lat)) s.borePtLat = +lat.toFixed(4)
    if (Number.isFinite(altKm)) s.borePtAlt = +altKm.toFixed(3)
    s.boreType = 'point'
  }

  // 加一档（电平值一律取整数）：
  //  · 无档时——绝对模式从「峰值减1向下取整」起，相对模式从 −1 起（相对峰值）；
  //  · 只有一档时——取「上一档减1向下取整」；
  //  · 多档时——沿最后两档趋势方向再走 1 dB（其余同旧逻辑），结果取整。
  // 之后整体 jet 重新配色（locked 手动配色档不受影响）。
  function addLevel() {
    const lv = s.levels
    const m = antMeta(), peak = m ? m.peakDb : NaN
    let v
    if (!lv.length) v = s.ctype !== 'abs' ? -1 : (Number.isFinite(peak) ? Math.floor(peak) - 1 : 50)
    else if (lv.length === 1) v = Math.floor(lv[0].v) - 1
    else { const dir = Math.sign(lv[lv.length - 1].v - lv[lv.length - 2].v) || (s.ctype === 'abs' ? 1 : -1); v = Math.floor(lv[lv.length - 1].v) + dir * STEP }
    lv.push({ v, ...LV_BLANK })
    recolorList(lv)
  }
  function removeLevel(i) { s.levels.splice(i, 1); recolorList(s.levels) }
  // 由指定 dB 值数组构造电平表（jet 自动配色）：波束合成设默认档用
  function levelsFromValues(vals) {
    const lv = vals.map((v) => ({ v, ...LV_BLANK }))
    recolorList(lv); return lv
  }
  // ---- 电平表工具条（SATSOFT Contour Levels 那一排）----
  function moveLevel(i, d) {
    const lv = s.levels, j = i + d
    if (i < 0 || i >= lv.length || j < 0 || j >= lv.length) return i
    const t = lv[i]; lv.splice(i, 1); lv.splice(j, 0, t)
    return j
  }
  // 当前行【之后】插入一档：值取与下一档的中点，没有下一档就照末两档的步长外推
  function insertLevel(i) {
    const lv = s.levels
    if (!lv.length) { addLevel(); return 0 }
    const at = Math.max(0, Math.min(i, lv.length - 1))
    const a = lv[at].v
    const b = lv[at + 1] ? lv[at + 1].v : a + (lv.length > 1 ? (lv[lv.length - 1].v - lv[lv.length - 2].v) : (s.ctype === 'abs' ? 1 : -1))
    lv.splice(at + 1, 0, { v: +((a + b) / 2).toFixed(2), ...LV_BLANK })
    recolorList(lv)
    return at + 1
  }
  // Default Line Thickness / Style 的 Apply：清掉每档的线宽 / 线型覆盖 → 全表回到跟全局
  function applyLineToAll() { for (const L of s.levels) { L.dash = null; L.width = null } }
  const levelsText = () => levelValuesText(s.levels.map((L) => L.v))
  function pasteLevels(txt) {
    const vs = parseLevelValues(txt); if (!vs.length) return 0
    s.levels = levelsFromValues(vs); return vs.length
  }
  // 生成器（SATSOFT Generate Contour Levels）：起始 / 间隔 / 档数 + 配色方案。
  // scheme='custom' —— 保留原表同序号那一档的手动色（少的按方案补），其余按方案重配。
  function generateLevels(start, step, count, scheme) {
    const old = s.levels
    const lv = levelValues(start, step, count).map((v) => ({ v, ...LV_BLANK }))
    const n = lv.length
    if (scheme === 'custom') {
      recolorList(lv)
      for (let i = 0; i < n && i < old.length; i++) { lv[i].color = old[i].color; lv[i].lineColor = old[i].lineColor; lv[i].locked = !!old[i].locked; lv[i].lineSet = !!old[i].lineSet }
    } else recolorList(lv, scheme)
    s.levels = lv
    return n
  }

  // 每个天线的独立设置（数据库）：除等仰角线(全局参考线)外的全部绘制设置都按天线保存，
  // 切换聚焦时载入该天线设置、编辑时回存，只有用户改动才变。bore 指向同样并入。
  // 全局显示选项的回存名单（不随聚焦天线走，整份存在快照的 disp 里；老快照缺的键落出厂值）
  const DISP_KEYS = ['showName', 'nameSize', 'nameColor', 'showBore', 'boreSize', 'boreColor', 'showRay', 'rayColor', 'rayWidth', 'rayOpacity',
    'showPeak', 'peakSize', 'peakColor', 'showVal', 'valSize', 'valColor', 'labelMode', 'labelGap', 'labelWithName', 'fontBold']
  const PA = ['ctype', 'refDb', 'labelAbs', 'pol', 'gainOffset', 'pathLoss', 'whitDens', 'fill', 'line', 'lineWidth', 'lineStyle', 'lineAlpha', 'alpha', 'boreType', 'boreLon', 'boreLat', 'boreAz', 'boreEl', 'yaw', 'boreLock', 'boreSat', 'boreSatName', 'boreOffAz', 'boreOffEl', 'borePtLon', 'borePtLat', 'borePtAlt', 'boreMount', 'boreManual']
  // attEquiv（D9 等效手动指向）不进 PA、也不进面板态 s：它只活在逐天线 cfg（c.settings）上，由 setAttEquiv 写、persistActive 不碰。
  // ★ 进了 s 的话每秒一次的写回会惊动所有深监听 grd.s 的地方（对星壳层 useShellCoverage 就是一个）白白重算
  const copyLevels = (lv) => lv.map((L) => ({ v: L.v, name: L.name || '', labelT: (L.labelT == null ? null : L.labelT), ...(L.labelOffsets && { labelOffsets: { ...L.labelOffsets } }), color: L.color, lineColor: L.lineColor || L.color, locked: !!L.locked, lineSet: !!L.lineSet, dash: L.dash || null, width: (L.width == null ? null : +L.width), fillAlpha: (L.fillAlpha == null ? null : +L.fillAlpha) }))
  function defaultSettings(satLon, satLat = 0, peakDb) {
    return { ctype: 'abs', refDb: 0, labelAbs: false, pol: 'RSS', gainOffset: 0, pathLoss: 'none', whitDens: 1, fill: false, line: true, lineWidth: 1.6, lineStyle: 'solid', lineAlpha: 1, alpha: 0.78,
      boreType: 'azel', boreLon: satLon == null ? null : satLon, boreLat: satLat || 0, boreAz: 0, boreEl: 0, yaw: 0, boreLock: true,
      boreSat: null, boreSatName: '', boreOffAz: 0, boreOffEl: 0,
      borePtLon: satLon == null ? null : satLon, borePtLat: satLat || 0, borePtAlt: 550,
      boreMount: '', boreManual: 'azel', attEquiv: null,
      beamsToPlot: [0], beamNames: {}, levels: defaultLevels(peakDb) }
  }
  // 老存档缺 boreMount / boreManual（二期之前的 cfg）：按 PA 直赋会装成 undefined，这里就地补成空串 / 'azel'
  function applySettings(cfg) { if (!cfg) return; s.generator = generatorOf(cfg, antMeta()?.peakDb); for (const k of PA) s[k] = cfg[k]; if (typeof s.boreMount !== 'string') s.boreMount = ''; if (!s.boreManual || s.boreManual === 'att') s.boreManual = 'azel'; if (!Number.isFinite(s.lineAlpha)) s.lineAlpha = 1; if (!s.lineStyle) s.lineStyle = 'solid'; if (!Number.isFinite(s.refDb)) s.refDb = 0; s.labelAbs = !!s.labelAbs; s.whitDens = clampDensity(s.whitDens); s.levels = copyLevels(cfg.levels || defaultLevels()); s.beamsToPlot = (cfg.beamsToPlot || []).slice(); s.beamNames = { ...(cfg.beamNames || {}) } }
  // 设置序列化（深拷贝 levels/beamsToPlot/beamNames/keptSets），供 getState 回存每个天线
  function serializeCfg(st) { return { ...st, ...(st.generator && { generator: { ...st.generator } }), levels: copyLevels(st.levels || []), beamsToPlot: (st.beamsToPlot || [0]).slice(), beamNames: { ...(st.beamNames || {}) }, keptSets: Array.isArray(st.keptSets) ? st.keptSets.slice() : null } }
  // 把存档 cfg 合到该天线一份完整 settings（缺省字段以 meta 默认补齐）
  function mergeCfg(meta, cfg) {
    return { ...defaultSettings(meta.satLon, meta.satLat || 0, meta.peakDb), ...cfg,
      ...(isGroundTrack(cfg) && groundTrackAt(cfg, meta, { lon: meta.satLon, lat: meta.satLat })),
      levels: cfg.levels ? copyLevels(cfg.levels) : defaultLevels(meta.peakDb),
      beamsToPlot: (cfg.beamsToPlot || []).slice(), beamNames: { ...(cfg.beamNames || {}) },
      keptSets: Array.isArray(cfg.keptSets) ? cfg.keptSets.slice() : null }
  }
  // 载入时按存档的「保留波束」裁剪 c.beams（波束删除功能持久化）：keptSets = 存活波束在【原始 GRD set 顺序】
  // 里的下标（升序）。此刻 c.beams 是刚从原始 GRD 全量重建（原始 set 顺序），据此过滤即还原删除后的紧凑波束
  // 数组；之后 beamsToPlot/beamNames 都以紧凑下标存取，与裁剪结果一一对应。单波束/无删除记录不动。
  function applyKeptSets(c, updateTree = true) {
    const keep = c.settings && c.settings.keptSets
    if (!Array.isArray(keep) || !keep.length) return       // 无删除记录：全量保留
    if (keep.length >= (c.beams || []).length) return       // 无需裁剪（已全量或数不符，兜底不动）
    const kept = keep.map((i) => c.beams[i]).filter(Boolean)
    if (!kept.length || kept.length === c.beams.length) return
    replaceBeams(c, kept, updateTree)
  }
  function replaceBeams(c, beams, updateTree = true) {
    const a = updateTree && findAnt(keyOf(c.meta.folder, c.meta.name))?.a
    // 仅在原文件未落盘且没有解析记录时保留内存原场。正常导入的大文件删束后仍可释放数组。
    if (a && !a.file && !c.rec && beams.length < c.beams.length) c.originalBeams ??= c.beams
    c.beams = beams
    const best = beams.reduce((a, b) => b.peakDb > a.peakDb ? b : a)
    const stats = { beams: beams.length, peakDb: best.peakDb, peak: best.peak }
    Object.assign(c.meta, stats)
    if (!updateTree) return
    if (a) Object.assign(a, stats)
    beamsRev.value++
  }
  // 天线一经加载即套用其待恢复设置（若有），并移出 pending（此后由 cache 接管、getState 从 cache 取最新）
  function restoreConfig(c, cfg, ops, key) {
    if (cfg) {
      c.settings = mergeCfg(c.meta, cfg)
      applyKeptSets(c, !!key)
      const nb = (c.beams || []).length
      c.settings.beamsToPlot = (c.settings.beamsToPlot || []).filter((i) => i < nb)
    }
    schemes.replay(c.settings, ops, key)
  }
  function applyPendingCfg(key) {
    const c = cache.get(key); if (!c || !c.meta) return
    restoreConfig(c, pendingCfgs.get(key), schemes.getDeferred(key), key)
    pendingCfgs.delete(key)
  }
  let _muteSync = false
  function copyPanelSettings(cfg, meta) {
    // 仅用户改动的轴需要重建偏置。逐帧同步先更新 cfg，面板回写时值相同。
    if (isGroundTrack(s)) {
      const offset = groundTrackOffset(s, meta)
      if (!isGroundTrack(cfg) || !Number.isFinite(cfg.boreDeltaLon) || s.boreLon !== cfg.boreLon) cfg.boreDeltaLon = offset.boreDeltaLon
      if (!isGroundTrack(cfg) || !Number.isFinite(cfg.boreDeltaLat) || s.boreLat !== cfg.boreLat) cfg.boreDeltaLat = offset.boreDeltaLat
    } else {
      delete cfg.boreDeltaLon
      delete cfg.boreDeltaLat
    }
    for (const k of PA) cfg[k] = s[k]
  }
  function activeSettings(key, cfg) {
    if (key !== active.value) return cfg
    const value = { ...cfg }
    copyPanelSettings(value, antMeta())
    return serializeCfg({ ...value, generator: s.generator, levels: s.levels, beamsToPlot: s.beamsToPlot, beamNames: s.beamNames })
  }
  // 全部天线（含未加载）：[{ key, sat, ant }]，供「应用到其它天线」的勾选列表
  function antList() {
    const out = []
    for (const sat of sats.value) for (const a of (sat.antennas || [])) out.push({ key: keyOf(sat.folder, a.name), sat: sat.satName || sat.folder, ant: a.name })
    return out
  }
  // 路损补偿在「天底 → 地平」之间的变化量（SATSOFT 把它印在 Path Loss 下拉右边）：
  // 20·lg(Rs_edge / h)，Rs_edge = √((R+h)² − R²)。GEO 1.32 dB、1200 km 10.6 dB，与手册一致。
  function pathLossSpanDb() {
    const m = antMeta(); const h = m ? +m.satAlt : NaN
    if (!(h > 0)) return NaN
    const rs = Math.sqrt((A + h) * (A + h) - A * A)
    return 20 * Math.log10(rs / h)
  }
  function persistActive() {     // 把当前面板设置回存到聚焦天线
    if (_muteSync) return
    const c = cache.get(active.value); if (!c || !c.settings) return
    // 指向字段真的变了（面板改值 / 切档 / 拖拽）→ 该天线的「用户改指向」计数 +1（程序性同步回存时值相同，不计；见 coverage.bumpPointRev）
    let ptMoved = false
    for (const k of POINT_KEYS) if (!Object.is(c.settings[k], s[k])) { ptMoved = true; break }
    copyPanelSettings(c.settings, c.meta)
    if (ptMoved) bumpPointRev(c.settings)
    c.settings.generator = generatorOf(s, c.meta.peakDb)
    c.settings.levels = copyLevels(s.levels)
    c.settings.beamsToPlot = s.beamsToPlot.slice()
    c.settings.beamNames = { ...s.beamNames }
    // att 档：切进来 / 换挂点 / 改 Rot 都走到这里 —— 当场按新设置重写 attEquiv，不等宿主的定时写回（时钟停着它不跑）
    syncAttEquiv(active.value, c)
  }

  const keyOf = (folder, name) => `${folder}|${name}`
  const findAnt = (key) => { const [f, n] = key.split('|'); const sat = sats.value.find((x) => x.folder === f); return sat && sat.antennas.find((a) => a.name === n) ? { sat, a: sat.antennas.find((a) => a.name === n) } : null }
  const isSelected = (folder, name) => selected.value.includes(keyOf(folder, name))
  const isActive = (folder, name) => active.value === keyOf(folder, name)
  const antMeta = () => { const c = cache.get(active.value); return c && c.meta }
  const activeName = () => active.value ? active.value.split('|')[1] : ''
  const schemes = useContourSchemes({ s, active, cache, pendingCfgs, antList, levelsFromValues,
    copyLevels, antMeta, ensureAntLoaded, recompute, activeSettings })
  const { schemeRev, schemePhysicsRev, canUndoScheme, schemeOf, readScheme, applyScheme, applySchemeTo, undoScheme } = schemes
  const beamsCount = () => { const m = antMeta(); return m ? m.beams : 0 }
  const toF32 = (a) => Float32Array.from(a, (v) => (v == null ? NaN : v))

  // 波束的【原始序号】（0-based，原始 GRD set 顺序）：删过波束后由 keptSets 映射，否则=紧凑下标。
  // 波束号/默认名永久绑定原始序号——删除波束不重排、不改名（命名对用户是身份标识）。
  const origIdx = (c, bi) => { const k = c.settings && c.settings.keptSets; return (Array.isArray(k) && k[bi] != null) ? k[bi] : bi }
  // 波束名：自定义优先，否则默认「波束 N」（N=原始序号+1；未删过的单波束天线退回天线名）。地图标注与选波束列表共用。
  const defBeamName = (c, bi) => ((c.beams.length > 1 || Array.isArray(c.settings && c.settings.keptSets)) ? `波束 ${origIdx(c, bi) + 1}` : (c.meta && c.meta.name) || `波束 ${bi + 1}`)
  const beamName = (c, bi) => { const o = c.settings && c.settings.beamNames; return (o && o[bi]) || defBeamName(c, bi) }
  // 重命名聚焦天线的第 i 个波束：写入响应式 s.beamNames（空/同默认=清除回退默认），回存并重绘。
  function renameBeam(i, name) {
    const c = cache.get(active.value); if (!c) return
    const nm = String(name == null ? '' : name).trim()
    const m = { ...s.beamNames }
    if (!nm || nm === defBeamName(c, i)) delete m[i]; else m[i] = nm
    s.beamNames = m
    persistActive(); recompute()
  }

  // ===== Beams To Plot（SATSOFT 多选波束）：作用于聚焦天线，共用其同一套电平/极化设置 =====
  // 波束删除计数器：cache 非响应式，删除波束后靠它驱动模板重取 activeBeams()（列表/波束数 v-if 即时刷新）
  const beamsRev = ref(0)
  // 波束列表是否显示：多波束，或删过波束（keptSets 存在）。删到只剩 1 个也保持显示——
  // 剩下的波束仍需改名、且要能看到其原始序号/名称；真正的单波束天线（从未删过）照旧不显示。
  const beamListOn = () => {
    void beamsRev.value
    const c = cache.get(active.value)
    return !!(c && c.beams && (c.beams.length > 1 || Array.isArray(c.settings && c.settings.keptSets)))
  }
  // 聚焦天线已载入的波束列表（{ i 紧凑下标, seq 原始波束号(1-based，删除不重排), label, peakDb }）；单波束天线返回 1 项。label 用波束名（可编辑）。
  const activeBeams = () => {
    void beamsRev.value   // 建立响应式依赖（见上）
    const c = cache.get(active.value); if (!c || !c.beams) return []
    return c.beams.map((b, i) => ({ i, seq: origIdx(c, i) + 1, label: (s.beamNames && s.beamNames[i]) || defBeamName(c, i), peakDb: b.peakDb }))
  }
  const isBeamOn = (i) => s.beamsToPlot.includes(i)
  // 整份写回。勾选列表的点 / 拖刷 / 连选 / 全选全部归到这一个咽喉（见 shared/ui/useCheckList.js）。
  // ★ 每赋值一次就是一整轮 recompute（94 波束下那是「点播放就卡」的大头，见 recompute 注释），故一次
  // 拖刷只落一批、不逐行落；集合没真变就原地返回，免得白跑一轮回存 + 重绘。
  function setBeamsToPlot(list) {
    const next = [...new Set(list)].filter((i) => Number.isInteger(i) && i >= 0).sort((a, b) => a - b)
    const cur = s.beamsToPlot || []
    if (cur.length === next.length && next.every((v, k) => cur[k] === v)) return
    s.beamsToPlot = next
  }

  // ===== 部分批量多选：按序号/名称筛选 + 对筛选结果 全选/取消/反选（如 94 波束里一次选 1-62）=====
  const beamQuery = ref('')
  const setBeamQuery = (q) => { beamQuery.value = (q == null ? '' : String(q)) }
  // 纯序号语法（"1-62"、"1,3,5"、"1-10,20-30"）→ 1-based 序号集合，否则 null（当作波束名文字搜索）
  function parseSeqSet(q) {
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
  // 按查询过滤聚焦天线波束：序号语法按【原始波束号】seq（删除波束后不重排），否则按波束名文字（大小写不敏感）。空查询=全部。
  function filteredBeams() {
    const all = activeBeams()
    const q = beamQuery.value.trim()
    if (!q) return all
    const seq = parseSeqSet(q)
    if (seq) return all.filter((b) => seq.has(b.seq))
    const ql = q.toLowerCase()
    return all.filter((b) => String(b.label).toLowerCase().includes(ql))
  }

  // ===== 波束删除：从聚焦天线永久移除若干波束（本地存档持久化，可重新导入原 GRD 恢复）=====
  // UI 入口：波束行尾小×（单个删除）/「(全选)」行小×（删除全部勾选波束）。
  // delSet：要删除的【紧凑下标】集合。裁剪 c.beams，并把 beamsToPlot/beamNames/keptSets 全部重映射到新紧凑
  // 下标，同步 meta / 卫星树节点的波束数与峰值，回存后重绘。至少保留 1 个波束。
  function deleteBeamsByIndex(delSet) {
    const c = cache.get(active.value); if (!c || !c.beams) return
    const n = c.beams.length
    const keepIdx = []
    for (let i = 0; i < n; i++) if (!delSet.has(i)) keepIdx.push(i)
    if (keepIdx.length === n) return                                  // 没选中任何要删的波束
    if (!keepIdx.length) { appAlert('至少保留一个波束'); return }
    // keptSets：当前紧凑下标 → 原始 GRD set 下标（首次删除前视作恒等映射）。删除后据此重建，供重载复原。
    const oldKept = (Array.isArray(c.settings.keptSets) && c.settings.keptSets.length === n)
      ? c.settings.keptSets : Array.from({ length: n }, (_, i) => i)
    const pos = new Map(); keepIdx.forEach((oi, ni) => pos.set(oi, ni))   // 旧紧凑下标 → 新紧凑下标
    const newBeams = keepIdx.map((i) => c.beams[i])
    const newKept = keepIdx.map((i) => oldKept[i])
    const oldNames = c.settings.beamNames || {}
    const newNames = {}
    for (const k in oldNames) { const oi = +k; if (pos.has(oi)) newNames[pos.get(oi)] = oldNames[k] }
    let newPlot = (c.settings.beamsToPlot || []).filter((i) => pos.has(i)).map((i) => pos.get(i)).sort((a, b) => a - b)
    if (newBeams.length === 1) newPlot = [0]     // 只剩单波束：默认绘制它（列表仍显示，可改名/看原始序号，也可取消勾选）
    // 落库：c.beams / keptSets / meta / 树节点
    c.settings.keptSets = newKept
    replaceBeams(c, newBeams)
    sats.value = [...sats.value]                 // 触发卫星树响应式刷新（波束数/峰值）
    // 同步面板反应式状态 → 回存 → 重绘（_muteSync 避免赋值途中被 watcher 提前回存）
    _muteSync = true; s.beamNames = { ...newNames }; s.beamsToPlot = newPlot.slice(); _muteSync = false
    persistActive()
    recompute()   // 筛选词保留：filteredBeams 按新列表自动刷新，便于连续删除
  }
  // 单个删除（波束行尾小×）
  function deleteBeam(i) {
    const c = cache.get(active.value); if (!c || !c.beams) return
    if (c.beams.length <= 1) { appAlert('至少保留一个波束'); return }
    deleteBeamsByIndex(new Set([i]))
  }
  // 删除全部勾选波束（「(全选)」行小×）：不能删空，至少保留一个。
  function deleteCheckedBeams() {
    const c = cache.get(active.value); if (!c || !c.beams) return
    const del = new Set(s.beamsToPlot)
    if (!del.size) return
    if (del.size >= c.beams.length) { appAlert('不能删除全部波束，至少保留一个'); return }
    deleteBeamsByIndex(del)
  }

  // ===== 卫星节点：增/删/改 + 仰角线属性 =====
  // 轮转取色：卫星颜色默认已改为白色，下列暂保留备用（当前未调用）；如需恢复彩色，把 normPreset/addSatellite 的 '#ffffff' 改回 nextElevColor() 即可
  let _colorSeq = 0
  const nextElevColor = () => SAT_PALETTE[_colorSeq++ % SAT_PALETTE.length]
  // 预置星（index）补齐统一节点字段：GEO 定点(lon,0,GEO_ALT)、仰角线默认关、卫星名默认开、颜色默认白
  const normPreset = (s) => ({ ...s, kind: 'preset', lat: 0, altKm: GEO_ALT, noradId: null, els: '5,10', elevColor: '#ffffff', elevShow: false, elevWidth: 0.7, elevLabelSize: 18, iconSize: 10, labelSize: 4, iconShow: true, labelShow: true, labelBold: false, elevLabelBold: false })

  // ===== 用户自定义卫星持久化（localStorage）=====
  // 覆盖分析里【添加的卫星】(custom/linked/orbit/elevline，非磁盘 index 的 preset) 只在内存 → 关闭重开丢失，
  // 且依赖它的波束合成组会成孤儿。存 localStorage：只存节点基本信息（不含天线——天线走磁盘 .grd + index() 重建）。
  // preset 星（loadIndex 从磁盘 index 重建）不存，避免与 index 重复；恢复时用户星与 index 星按 folder 去重合并（index 优先）。
  const SATS_KEY = 'globe3d/grdSats'
  const SAT_FIELDS = ['folder', 'satName', 'kind', 'lon', 'lat', 'altKm', 'noradId', 'ccRef', 'elements', 'els',
    'elevLabelMode', 'elevLabelPositions', 'elevColor', 'elevShow', 'elevWidth', 'elevLabelSize', 'iconSize', 'labelSize', 'iconShow', 'labelShow', 'labelBold', 'elevLabelBold']
  const bareSat = (s) => { const o = {}; for (const k of SAT_FIELDS) o[k] = s[k]; return o }
  function persistSats() {
    try { localStorage.setItem(SATS_KEY, JSON.stringify(sats.value.filter((s) => s && s.kind && s.kind !== 'preset').map(bareSat))) } catch { /* ignore */ }
  }
  // 包括未载入、未绘制的天线。目标星按 satIdOf 的 n:<NORAD> 记录。
  function *linkedNorads() {
    for (const n of sats.value) yield n.noradId
    const target = st => typeof st?.boreSat === 'string' && st.boreSat.startsWith('n:') ? st.boreSat.slice(2) : null
    yield target(s)
    for (const c of cache.values()) yield target(c.settings)
    for (const cfg of pendingCfgs.values()) yield target(cfg)
  }
  // 在星座、场景或天线树恢复后同步合成号。失效的身份保留，用于缺星历告警及用户重新绑定。
  function syncCustomLinks(resolve) {
    let changed = false
    for (const node of sats.value) {
      if (!node.noradId) continue
      const entry = resolve(node)
      if (!entry?.ccRef || (entry.ccRef === node.ccRef && entry.noradId === node.noradId)) continue
      node.ccRef = entry.ccRef
      node.noradId = entry.noradId
      changed = true
    }
    if (changed && loaded) persistSats()
    return changed
  }
  // 轨道根数星的历元跟着节点存（elements.epoch，ISO UTC 带 Z；口径见 shared/treeOrbitEpoch.js）。
  // 旧存档的根数没有历元 → 补上：自己带了能解的历元就规范成带 Z 的串；没带就沿用 prev（同一节点上已有的根数 ——
  //   restoreState 叠加时存档那份不带历元，不能冲掉 restoreSats 刚补上 / 用户改过的那个），再没有才取旧数据常量
  //   TREE_ORBIT_LEGACY_EPOCH —— 其它窗口读没迁移的节点也按这个常量，补写前后、窗口之间星位都不跳。
  // 已是规范串原样返回同一个对象（缓存签名不翻）；返回值 !== 入参 ⇔ 补过。
  function withEpoch(el, prev) {
    if (!el || typeof el !== 'object') return el || null
    if (!needsTreeEpoch(el)) return el
    if (normEpoch(el.epoch)) return withTreeEpoch(el)
    const pe = prev && typeof prev === 'object' ? normEpoch(prev.epoch) : null
    return pe ? { ...el, epoch: pe } : withTreeEpoch(el)
  }
  // 恢复时补过历元：页面在设置自动落盘装上之后据此补存一次 globe3d/settings（别的窗口读的是那一份），见 takeEpochMigrated
  let _epochMigrated = false
  function takeEpochMigrated() { const v = _epochMigrated; _epochMigrated = false; return v }
  // 从 localStorage 恢复用户星，合并进 sats（按 folder 去重：磁盘 index 星优先/带天线，本地星补齐缺失的）
  function restoreSats() {
    let arr = null
    try { arr = JSON.parse(localStorage.getItem(SATS_KEY) || '[]') } catch { /* ignore */ }
    if (!Array.isArray(arr) || !arr.length) return
    const have = new Set(sats.value.map((s) => s.folder))
    const add = []
    let mig = false
    for (const s of arr) {
      if (!s || !s.folder || have.has(s.folder)) continue
      have.add(s.folder)
      const elements = withEpoch(s.elements)
      if (elements && elements !== s.elements) mig = true
      add.push({
        folder: s.folder, satName: s.satName || '卫星', kind: s.kind || 'custom',
        lon: Number(s.lon) || 0, lat: Number(s.lat) || 0, altKm: Number(s.altKm) || GEO_ALT,
        noradId: s.noradId || null, ccRef: s.ccRef || null, elements, els: s.els != null ? s.els : '5,10',
        elevLabelMode: s.elevLabelMode || 'cardinal', elevLabelPositions: s.elevLabelPositions,
        elevColor: s.elevColor || (s.kind === 'elevline' ? '#000000' : '#ffffff'), elevShow: !!s.elevShow, elevWidth: Number(s.elevWidth) || 0.7,
        elevLabelSize: Number(s.elevLabelSize) || 18, iconSize: Number(s.iconSize) || 10, labelSize: Number(s.labelSize) || 4,
        iconShow: s.iconShow !== false, labelShow: s.labelShow !== false, labelBold: !!s.labelBold, elevLabelBold: !!s.elevLabelBold, antennas: []
      })
    }
    if (add.length) { sats.value = [...sats.value, ...add]; for (const s of add) expanded.value = { ...expanded.value, [s.folder]: true } }
    if (mig) { _epochMigrated = true; persistSats() }   // 补上的历元当场落盘：下次恢复读到的就是节点自己的
  }

  // 天线 key 的增删改广播：本模块自己那份 selected 就地维护，但【对星覆盖分析】另存一份 selected
  // （画哪些天线是它独有的），删天线/删卫星/改名一律要跟着走。两棵树共用同一份数据、任一棵树都能改，
  // 靠订阅比靠调用方记得同步可靠（早先只在对星那边包一层，从对地树删掉的天线会在对星留一个死 key）。
  const _keySubs = []
  function onTreeKeys(fn) {
    if (typeof fn !== 'function') return
    _keySubs.push(fn)
    return () => { const i = _keySubs.indexOf(fn); if (i >= 0) _keySubs.splice(i, 1) }
  }
  function emitTreeKeys(ev) { for (const f of _keySubs) { try { f(ev) } catch (e) { console.warn('onTreeKeys 订阅者抛错', e) } } }

  const angleLines = useAngleLines(selected, onTreeKeys, ensureAntLoaded, sats, 'ground')
  const satelliteHidden = node => !!node && !!hooks.satelliteHidden?.(node)
  function migrateElevationLines(nodes) {
    for (const node of nodes) {
      if (node.kind === 'elevline' || angleLines.list(node.folder, 'elevation').length) continue
      const values = String(node.els ?? '').split(/[\s,，;；]+/).map(Number.parseFloat).filter(Number.isFinite)
      if (!node.elevShow && values.length === 2 && values[0] === 5 && values[1] === 10) continue
      for (const angle of new Set(values)) {
        if (!(angle >= 0 && angle < 90)) continue
        angleLines.add(node.folder, 'elevation', { angle, show: !!node.elevShow, dash: 'solid',
          width: node.elevWidth || 0.7, opacity: angle === 0 ? 0.95 : 0.85,
          color: node.elevColor || '#000000', labelColor: node.elevColor || '#ffffff',
          labelSize: node.elevLabelSize || 18, labelBold: !!node.elevLabelBold })
      }
      node.elevShow = false
    }
    angleLines.editing.value = ''
  }

  // 同名加点号去重，作为节点唯一 key（folder）
  function genFolder(name) {
    const base = (name || '卫星').trim() || '卫星'
    let f = base, i = 1
    while (sats.value.some((x) => x.folder === f)) f = `${base}·${++i}`
    return f
  }
  // 往树里加一颗卫星：noradId 非空=星座关联星（位置随星历，由页面解算）；
  // 否则 elements 非空=轨道根数模拟星（位置由页面 SGP4 自行解算，随时间动）；都没有=固定 lon/lat/alt 自定义星。
  function addSatellite(draft) {
    const folder = genFolder(draft.name)
    const node = {
      folder, satName: (draft.name || '卫星').trim() || '卫星',
      kind: draft.noradId ? 'linked' : (draft.elements ? 'orbit' : 'custom'),
      lon: Number(draft.lon) || 0, lat: Number(draft.lat) || 0, altKm: Number(draft.altKm) || GEO_ALT,
      noradId: draft.noradId || null, ccRef: draft.ccRef || null,
      elements: withEpoch(draft.elements),   // 页面草稿恒带历元（新建 = 时间轴当前时刻）；兜底补齐
      els: draft.els != null ? draft.els : '5,10',
      elevColor: draft.color || '#ffffff', elevShow: false, elevWidth: Number(draft.elevWidth) || 0.7,
      elevLabelSize: Number(draft.elevLabelSize) || 18,
      iconSize: Number(draft.iconSize) || 10, labelSize: Number(draft.labelSize) || 4, iconShow: draft.iconShow !== false, labelShow: draft.labelShow !== false,
      labelBold: !!draft.labelBold, elevLabelBold: !!draft.elevLabelBold,
      antennas: []
    }
    sats.value = [...sats.value, node]
    expanded.value = { ...expanded.value, [folder]: true }
    persistSats()
    return node
  }
  // 独立仰角线：与「卫星」脱钩的最小节点——只画等仰角环，不显示图标/卫星名，不挂天线。
  // 复用同一棵 sats 树（渲染/存档/实时刷新全部现成），kind:'elevline' 只影响树行 UI 与编辑弹窗走哪条。
  function addElevLine(draft) {
    const folder = genFolder(draft.satName || draft.name || '等仰角线')
    const node = {
      folder, satName: (draft.satName || draft.name || '等仰角线').trim() || '等仰角线',
      kind: 'elevline',
      lon: Number(draft.lon) || 0, lat: Number(draft.lat) || 0, altKm: Number(draft.altKm) || GEO_ALT,
      noradId: null, elements: null,
      els: draft.els != null ? draft.els : '5,10',
      elevLabelMode: draft.elevLabelMode || 'cardinal',
      elevColor: draft.elevColor || draft.color || '#000000', elevShow: true, elevWidth: Number(draft.elevWidth) || 0.7,
      elevLabelSize: Number(draft.elevLabelSize) || 18,
      iconShow: false, labelShow: false, iconSize: 10, labelSize: 4, labelBold: false, elevLabelBold: !!draft.elevLabelBold,
      antennas: []
    }
    sats.value = [...sats.value, node]
    persistSats()
    return node
  }
  function updateSatellite(folder, patch) {
    const n = sats.value.find((x) => x.folder === folder); if (!n) return
    // 位置（经纬度/高度 或 轨道根数）变化 → 编辑后让该星天线覆盖图跟随重投影（仰角线由页面 redrawSats 处理）
    const rebound = 'noradId' in patch && String(patch.noradId) !== String(n.noradId)
    if (rebound && !('ccRef' in patch)) patch = { ...patch, ccRef: null }
    const moved = rebound || ('ccRef' in patch && patch.ccRef !== n.ccRef) || ('lon' in patch && Number(patch.lon) !== n.lon) || ('lat' in patch && Number(patch.lat) !== n.lat) || ('altKm' in patch && Number(patch.altKm) !== n.altKm) || ('elements' in patch)
    if ('elements' in patch) patch = { ...patch, elements: withEpoch(patch.elements, n.elements) }   // 补丁里的根数没带历元：沿用节点自己的（兜底）
    Object.assign(n, patch)
    if (moved) reprojectSat(folder)
    persistSats()
  }
  const setElev = (folder, patch) => updateSatellite(folder, patch)   // 仅改仰角线属性（els/elevColor/elevShow）
  // 删卫星：连带清掉其天线的选中/缓存（预置星也可删——仅本会话，重载后随 index 复现）
  function removeSatellite(folder) {
    const n = sats.value.find((x) => x.folder === folder); if (!n) return
    const gone = []
    for (const a of n.antennas) {
      const k = keyOf(folder, a.name)
      if (a.imported && a.file) { cancelAnWrite(a.file); try { window.api.coverageGrd.remove(a.file) } catch { /* ignore */ } }
      cache.delete(k); pendingCfgs.delete(k); schemes.remove(k)
      selected.value = selected.value.filter((x) => x !== k)
      if (active.value === k) active.value = ''
      gone.push(k)
    }
    emitTreeKeys({ type: 'remove', keys: gone, folder })
    sats.value = sats.value.filter((x) => x.folder !== folder)
    if (!active.value) { active.value = selected.value[0] || ''; loadActive() }
    persistSats()
    recompute()
  }
  // 删天线：从该星移除，并清掉其选中/聚焦/缓存
  function removeAntenna(folder, name) {
    const sat = sats.value.find((x) => x.folder === folder); if (!sat) return
    const key = keyOf(folder, name)
    const tgt = sat.antennas.find((a) => a.name === name)
    if (tgt && tgt.imported && tgt.file) { cancelAnWrite(tgt.file); try { window.api.coverageGrd.remove(tgt.file) } catch { /* ignore */ } }
    sat.antennas = sat.antennas.filter((a) => a.name !== name)
    cache.delete(key); pendingCfgs.delete(key); schemes.remove(key); loadErrors.delete(key)
    selected.value = selected.value.filter((k) => k !== key)
    if (active.value === key) { active.value = selected.value[0] || ''; loadActive() }
    emitTreeKeys({ type: 'remove', keys: [key] })
    recompute()
  }
  // 重命名天线：改名同时迁移其缓存键/选中键/聚焦键（名称即天线唯一标识，导入天线的存盘 file 不受影响）。
  // 返回 false=空名或同星重名（调用方据此提示并回退输入）。
  function renameAntenna(folder, oldName, newName) {
    const sat = sats.value.find((x) => x.folder === folder); if (!sat) return false
    const nm = String(newName || '').trim()
    if (!nm) return false
    if (nm === oldName) return true
    if (sat.antennas.some((a) => a.name === nm)) return false   // 同星重名
    const a = sat.antennas.find((x) => x.name === oldName); if (!a) return false
    const oldKey = keyOf(folder, oldName), newKey = keyOf(folder, nm)
    a.name = nm
    const c = cache.get(oldKey); if (c) { if (c.meta) c.meta.name = nm; cache.delete(oldKey); cache.set(newKey, c) }
    schemes.rename(oldKey, newKey)
    if (pendingCfgs.has(oldKey)) { pendingCfgs.set(newKey, pendingCfgs.get(oldKey)); pendingCfgs.delete(oldKey) }   // 迁移未加载天线的存档设置
    selected.value = selected.value.map((k) => (k === oldKey ? newKey : k))
    if (active.value === oldKey) active.value = newKey
    sats.value = [...sats.value]   // 触发卫星树响应式刷新（antennas 内属性变更）
    emitTreeKeys({ type: 'rename', from: oldKey, to: newKey })
    recompute()
    return true
  }

  async function loadIndex(autoSelect = true) {
    if (loaded) return
    try {
      const idx = await window.api.coverageGrd.index()
      sats.value = (((idx && idx.satellites) || [])).map(normPreset)
      restoreSats()   // 合并 localStorage 里的用户自定义星（磁盘 index 之外的），按 folder 去重
      migrateElevationLines(sats.value.filter(node => node.elevShow))
      loaded = true
      if (autoSelect && sats.value.length) {
        expanded.value[sats.value[0].folder] = true
        const a0 = sats.value[0].antennas[0]
        if (a0) {
          const key = await ensureLoaded(sats.value[0].folder, a0)   // 初次打开默认显示第一颗天线（此后编辑不再顺带改显示）
          if (!selected.value.includes(key)) selected.value = [...selected.value, key]
          await setActive(sats.value[0], a0)
        }
      }
    } catch (e) { console.error('coverageGrd index 失败', e) }
  }

  // ★ 同一根天线并发载入去重：恢复链（restoreState 载勾选 / 聚焦的天线）与城市层（perfWinHost.ensureAntLoaded）可能同时
  //   要同一根 —— 两份都跑完的话，后到的 cache.set 会把先到那份已套用（并删除）的存档设置冲成出厂值。
  const _inflight = new Map()
  function ensureLoaded(folder, a) {
    const key = keyOf(folder, a.name)
    if (cache.has(key)) return Promise.resolve(key)
    if (_inflight.has(key)) return _inflight.get(key)
    const p = loadAntenna(folder, a, key).finally(() => _inflight.delete(key))
    _inflight.set(key, p)
    return p
  }
  // 启动重载失败的天线：key → 原因。树上照列（文件可能只是暂时读不到），但标 ⚠ 并给出原因，勾选不出图时用户知道为什么
  const loadErrors = reactive(new Map())
  const loadErrorOf = (folder, name) => loadErrors.get(keyOf(folder, name)) || ''
  async function loadAntenna(folder, a, key) {
    // 导入天线：从存盘的原始 GRD 重建（解析与导入同源）。无 file（旧版仅内存导入）或读盘失败 → 不缓存，
    // 由调用方按 cache 缺失跳过（不抛出，避免中断整体恢复）。
    if (a.imported) {
      if (!a.file) return key
      try {
        const { text } = await window.api.coverageGrd.raw(a.file)
        // 解析天线（*.gauss.json）：盘上只有参数记录 → 按参数现铺网格（节点即精确值），其余与 GRD 同一条路
        const rec = (a.analytic || /\.gauss\.json$/i.test(a.file) || isAnalyticText(text)) ? anParseRecord(text) : null
        const g = rec ? anMaterialize(rec) : parseGrd(text)
        const sat = sats.value.find((x) => x.folder === folder) || { satName: a.sat || '', folder }
        const pos = Number.isFinite(a.satLon) ? { lon: a.satLon, lat: a.satLat || 0, altKm: a.satAlt } : null
        const ent = importedCacheEntry(sat, g, a.name, pos)   // 多波束：一并重建全部波束（按文件原始 set 顺序）
        const st0 = defaultSettings(ent.meta.satLon, ent.meta.satLat, ent.meta.peakDb)
        if (rec) Object.assign(st0, AN_BORE, { beamsToPlot: ent.beams.map((_, i) => i) })   // 没有存档设置时的出厂口径（同 createAnalyticAntenna）
        cache.set(key, { meta: ent.meta, beams: ent.beams, settings: st0, ...(rec ? { rec } : {}) })
        if (rec) anRev.value++
        applyPendingCfg(key)   // 套用存档设置（若有）
        loadErrors.delete(key)
      } catch (e) {
        loadErrors.set(key, errText(e) || '读取失败')
        reportError(`方向图「${a.name}」载入失败`, e)
      }
      return key
    }
    const c = presetEntry(await window.api.coverageGrd.get(a.file))
    cache.set(key, c)
    applyPendingCfg(key)
    c.beams[0].proj = projectGrid(c.meta.grid, c.meta.igrid, beamBasis(c.meta, c.settings), null, null, true)
    return key
  }
  // 预置天线保留原文件给出的经纬度 boresight，绘图与按需解码共用。
  function presetEntry(raw) {
    const settings = defaultSettings(raw.meta.satLon, raw.meta.satLat || 0, raw.meta.peakDb)
    settings.boreType = 'geo'; settings.boreLon = raw.meta.antenna.boreLon; settings.boreLat = raw.meta.antenna.boreLat
    const beam = { P1: toF32(raw.P1), P2: toF32(raw.P2), grid: raw.meta.grid, peakDb: raw.meta.peakDb, peak: raw.meta.peak }
    return { meta: { ...raw.meta, beams: 1 }, beams: [beam], settings }
  }

  // 点击天线名 → 仅设为聚焦/编辑对象，不改变其显示状态（显示与否只由勾选框 toggleAnt 控制，两者解耦）
  // opts.face === false：不转镜头（聚焦定位交给调用方，如页面按卫星当前位置自己定）；缺省照旧转到峰值点
  async function setActive(sat, a, opts = {}) {
    const request = ++activeRequest
    pendingActive.value = keyOf(sat.folder, a.name)
    loading.value = true
    try {
      const key = await ensureLoaded(sat.folder, a)
      const c = cache.get(key)
      if (request !== activeRequest || !c || !findAnt(key) || (opts.current && !opts.current())) return false
      active.value = key
      // beamsToPlot 越界保护（如旧存档波束数变化）：过滤掉不存在的波束。空保持空（= 不绘制任何波束）。
      const nb = (c.beams || []).length
      c.settings.beamsToPlot = (c.settings.beamsToPlot || []).filter((i) => i < nb)
      _muteSync = true; applySettings(c.settings); _muteSync = false   // 载入该天线已存的全部设置（含指向 / Beams To Plot）
      recompute()
      const sc = getScene()
      if (opts.face !== false && sc && c.meta.peak) sc.faceLonLat(c.meta.peak[0], c.meta.peak[1])
      return true
    } finally {
      if (request === activeRequest) { pendingActive.value = ''; loading.value = false }
    }
  }

  // 聚焦项切换后，把该天线已存设置载入面板（_muteSync 防止载入即回存）
  function loadActive() { const c = cache.get(active.value); if (c && c.settings) { _muteSync = true; applySettings(c.settings); _muteSync = false } }
  // 按 key 聚焦（快照恢复 / 对星覆盖分析同步聚焦用）：树里找不到该天线就原地不动。
  // 聚焦是【全局唯一】的——两个覆盖视图的设置区绑的都是 s（＝聚焦天线的编辑态），不许各聚焦各的。
  async function setActiveKey(key) { const info = findAnt(key); if (info) await setActive(info.sat, info.a) }

  // 勾选框 → 加入/移出选中集
  async function toggleAnt(sat, a) {
    const key = keyOf(sat.folder, a.name)
    if (selected.value.includes(key)) {
      selected.value = selected.value.filter((k) => k !== key)
      if (active.value === key) { active.value = selected.value[0] || ''; loadActive() }
      recompute()
    } else {
      await ensureLoaded(sat.folder, a)
      selected.value = [...selected.value, key]
      if (!active.value) { active.value = key; loadActive() }
      recompute()
    }
  }

  // 卫星行勾选 → 该星全部天线 全选/全不选
  async function toggleSatAll(sat) {
    const keys = sat.antennas.map((a) => keyOf(sat.folder, a.name))
    const allOn = keys.every((k) => selected.value.includes(k))
    if (allOn) {
      selected.value = selected.value.filter((k) => !keys.includes(k))
      if (!selected.value.includes(active.value)) { active.value = selected.value[0] || ''; loadActive() }
    } else {
      for (const a of sat.antennas) await ensureLoaded(sat.folder, a)
      const add = keys.filter((k) => !selected.value.includes(k))
      selected.value = [...selected.value, ...add]
      if (!active.value) { active.value = keys[0]; loadActive() }
    }
    recompute()
  }
  function satState(sat) {
    const keys = sat.antennas.map((a) => keyOf(sat.folder, a.name))
    const on = keys.filter((k) => selected.value.includes(k)).length
    return on === 0 ? 'none' : on === keys.length ? 'all' : 'some'
  }
  function toggleExpand(folder) { expanded.value = { ...expanded.value, [folder]: !expanded.value[folder] } }
  const isExpanded = (folder) => !!expanded.value[folder]

  // 指向(basis)签名：投影只随它变。azel 按 az/el，geo 按 lon/lat，sat 按【目标星当前位置】——
  // 对星指向下 basis 每个时刻都在变，签名必须带上目标坐标，否则缓存会把投影钉死在第一帧。
  const basisKeyOf = (c) => {
    const m = c.meta, b = c.settings
    let p
    // 姿态 + 挂点：视轴随姿态律按时刻走（偏航牵引下 GEO 固定星自己不动、足迹也在转）→ 签名带上挂点轴本身
    if (b.boreType === 'att') p = 'T' + (b.boreMount || '') + ',' + attSigOf(m, b)
    else if (b.boreType === 'sat' || b.boreType === 'satoff') {
      const T = b.boreSat && hooks.getTargetEcef ? hooks.getTargetEcef(b.boreSat) : null
      p = 'S' + (b.boreSat || '') + ',' + (T ? T[0].toFixed(3) + ',' + T[1].toFixed(3) + ',' + T[2].toFixed(3) : 'x')
      if (b.boreType === 'satoff') p += ',O' + (b.boreOffAz || 0) + ',' + (b.boreOffEl || 0)
    } else if (b.boreType === 'point') p = 'P' + (b.borePtLon == null ? m.satLon : b.borePtLon) + ',' + (b.borePtLat || 0) + ',' + (b.borePtAlt || 0)
    else if (b.boreType === 'azel') p = 'A' + (b.boreAz || 0) + ',' + (b.boreEl || 0)
    else p = 'G' + (b.boreLon == null ? m.satLon : b.boreLon) + ',' + (b.boreLat || 0)
    return p + ',' + (b.yaw || 0) + ',' + m.satLon + ',' + (m.satLat || 0) + ',' + (m.satAlt || 0)
  }
  // 最低绝对档（相对模式 = 峰值 + 最低相对值）：低于它的点无覆盖、不参与绘制。
  // 档值 → 绝对 dB：相对峰值 / 相对输入值 / 绝对三档（SATSOFT Contour Type）。三处取值（热区盒、
  // 分带、导出）必须走同一个，不然「最低档」与实际画的档对不上，热区盒会切掉本该画的一圈。
  const absOf = (peak, cfg, v) => (cfg.ctype === 'abs' ? v : (cfg.ctype === 'relInput' ? (+cfg.refDb || 0) + v : peak + v))
  const lowestAbs = (max, cfg) => { let lo = Infinity; for (const L of cfg.levels) { const a = absOf(max, cfg, L.v); if (a < lo) lo = a }; return lo }
  // 覆盖热区子矩形：db ≥ L0 的点的包围盒，各向外扩 1（含边界格的 <L0 角，等值线插值需要）。
  // db 与指向无关（pathLoss='none'），故拖拽中此盒不变 → 缓存。其余区域不投影/不三角化。
  function computeBox(db, NX, NY, L0) {
    let r0 = NY, r1 = -1, c0 = NX, c1 = -1
    for (let r = 0; r < NY; r++) { const rb = r * NX; for (let c = 0; c < NX; c++) { if (db[rb + c] >= L0) { if (r < r0) r0 = r; if (r > r1) r1 = r; if (c < c0) c0 = c; if (c > c1) c1 = c } } }
    if (r1 < 0) return { r0: 0, r1: -1, c0: 0, c1: -1 }   // 无覆盖：空盒（投影/三角化都不跑）
    return { r0: Math.max(0, r0 - 1), r1: Math.min(NY - 1, r1 + 1), c0: Math.max(0, c0 - 1), c1: Math.min(NX - 1, c1 + 1) }
  }
  // 取该波束在给定场/电平下的热区盒（按 field 引用 + L0 缓存）。pathLoss≠none 时 db 随指向变 → 不裁剪（返回 null）。
  // 峰值基准（相对档的 0 dB、热区盒最低档、峰值读数）：与性能指标表「相对峰值」同一份细化峰值（coverage.peakRefDb）
  const peakOf = (beam, field, cfg) => peakRefDb(beam, field, cfg.pol, cfg.gainOffset, cfg.pathLoss)
  // 细化顶点在本帧投影下的精确位置（掠地格子逐点求交，coverage.projectRefine）：随 (投影键, 细化表) 缓存在波束上
  function beamRefPos(c, beam, cfg, refine) {
    const cp = beam._refPos
    if (cp && cp.ref === refine && cp.pk === beam._projKey) return cp.pos
    const pos = projectRefine(refine, beam.grid, c.meta.igrid, beamBasis(c.meta, cfg), beam.proj, cp ? cp.pos : null)
    beam._refPos = { ref: refine, pk: beam._projKey, pos }
    return pos
  }
  function beamBox(beam, cfg, field) {
    if (cfg.pathLoss !== 'none' || !field) return null
    const L0 = lowestAbs(peakOf(beam, field, cfg), cfg)
    if (beam._box && beam._box.field === field && beam._box.L0 === L0) return beam._box.box
    const box = computeBox(field.db, field.NX, field.NY, L0)
    beam._box = { field, L0, box }
    return box
  }
  // 投影同步：当 (指向 + 热区盒) 变化时才重投影该波束，并原地复用其 proj 数组。
  // 只对「绘制中(beamsToPlot)」的波束调用 → HTS 只画 1/N 省 N 倍；热区盒进一步把每个波束的投影量降到覆盖区。
  // ★ 多波束天线：同一张网格的波束共用一份投影（coverage.projectGridShared，逐位同各自现算）—— 拖指向 / 播放每帧
  //   原来逐波束各投一遍，4 个同网格波束就是 4 遍。按网格签名在天线上各留一份共享表；格点过多（Whittaker 细网格）不共用，省内存
  const SHARE_MAX_PTS = 1.5e6
  function syncBeamProj(c, beam, cfg, field) {
    const box = beamBox(beam, cfg, field)
    const bk = basisKeyOf(c)
    const bkey = bk + '|' + (box ? `${box.r0}_${box.r1}_${box.c0}_${box.c1}` : 'F')
    if (beam._projKey === bkey) return
    const basis = beamBasis(c.meta, cfg)
    const g = beam.grid
    if (c.beams && c.beams.length > 1 && g && g.NX * g.NY <= SHARE_MAX_PTS) {
      const gsig = g.XS + ',' + g.YS + ',' + g.XE + ',' + g.YE + ',' + g.NX + ',' + g.NY
      if (!c._pjs) c._pjs = new Map()
      let sh = c._pjs.get(gsig)
      if (!sh) { sh = projShare(); c._pjs.set(gsig, sh) }
      beam.proj = projectGridShared(sh, bk + '|' + c.meta.igrid, g, c.meta.igrid, basis, box, beam.proj, true)
    } else beam.proj = projectGrid(beam.grid, c.meta.igrid, basis, box, beam.proj, true)   // limbOutside：越地平点延伸到地平外，供地平弧裁剪
    beam._projKey = bkey
  }
  function reproject() {
    const c = cache.get(active.value); if (!c) return
    persistActive()   // 回存该天线全部设置（含指向）
    const plot = (s.beamsToPlot || [])
    // 预投影绘制中的波束（拖拽每帧核心）：用已缓存的场算热区盒（拖拽中 pol/gain 不变 → 场稳定）
    const dens = densOf(active.value, c, c.settings, plot.filter((i) => i < c.beams.length))
    for (const bi of plot) { const beam = beamFor(c, c.settings, c.beams[bi], dens); if (beam) syncBeamProj(c, beam, c.settings, (c.settings.pathLoss === 'none' && beam._fld) ? beam._fld.field : null) }
  }

  // lab = 数值标签要印的数：绝对档恒是档值本身；相对档默认印相对值，勾了「绝对标签」则印绝对 dB。
  function absLevels(peak, cfg) {
    return cfg.levels.map((L, idx) => {
      const abs = absOf(peak, cfg, L.v)
      return { idx, abs, v: L.v, lab: (cfg.ctype !== 'abs' && cfg.labelAbs) ? +abs.toFixed(2) : L.v, name: L.name || '', labelT: (L.labelT == null ? null : L.labelT), labelOffsets: L.labelOffsets, color: L.color, lineColor: L.lineColor, dash: L.dash || null, width: (L.width == null ? null : +L.width), fillAlpha: (L.fillAlpha == null ? null : +L.fillAlpha) }
    })
  }

  const labelRevision = ref(0)
  function contourLabels(key, projection, segs, level, order, count) {
    return numericLabelGroup(segs, s, level, order, count, projection, (slot, offset) => {
      const cfg = cache.get(key)?.settings
      const row = (key === active.value ? s.levels : cfg?.levels)?.[level.idx]
      if (!row || row.v !== level.v) return
      row.labelOffsets = { ...row.labelOffsets, [slot]: offset }
      if (key === active.value) persistActive()
      else { labelRevision.value++; recompute() }
    })
  }
  // 单个波束 → 一个子图层（分带填充 + 等值线 + 峰值点）。相对峰值模式按【该波束自身峰值】算电平
  // （HTS 多点波束各自的 −3dB 圈），绝对模式所有波束共用同一绝对 dB。
  // 填充与等值线由 bandGeometry 一次性同源生成（逐三角形线性插值）：填充 = 各档环带多边形，
  // 线 = 相邻档公共边 → 二者精确重合；地平/接缝裁剪在 bandGeometry 内完成（无需再 clipSegsVisible）。
  // 方向图 dB 只随 极化/增益 变，与指向(投影)无关 → pathLoss='none' 时按 (pol,gain) 缓存到波束上，
  // 拖拽时直接复用，免去每帧整张网格的 log10 重算。pathLoss 依赖斜距(随指向变)，此时照常重算不缓存。
  function beamField(beam, cfg, hNadir) {
    const arg = { P1: beam.P1, P2: beam.P2, NX: beam.proj.NX, NY: beam.proj.NY }
    if (cfg.pathLoss !== 'none') return fieldDb(arg, beam.proj, { pol: cfg.pol, gainOffset: cfg.gainOffset, pathLoss: cfg.pathLoss, hNadir })
    const cc = beam._fld
    if (cc && cc.pol === cfg.pol && cc.gain === cfg.gainOffset) return cc.field
    const field = fieldDb(arg, beam.proj, { pol: cfg.pol, gainOffset: cfg.gainOffset, pathLoss: 'none' })
    beam._fld = { pol: cfg.pol, gain: cfg.gainOffset, field }
    return field
  }
  // ---- Whittaker 插值密度（SATSOFT Contour Dialog「Whittaker Interpolation Density」，1 = 关）----
  // 密度 N > 1：复场按周期 sinc 上采样成 N 倍细的网格（whittaker.js），下游投影 / 场 / 热区盒 / 分带 / 峰值全部在细网格上跑，
  // 与 SATSOFT 一样直接在细网格上做线性 marching squares —— 交点细化表在这一档不启用（N=5 时表要大 25 倍，肉眼无差）。
  // ★ 解析天线例外（coverage.refineAtDens）：细网格是按参数重铺的精确节点，细化表照建，线与表仍逐点精确。
  // 派生波束缓存在原波束上（beam._whit），换密度才重算；投影 / 场等缓存挂在派生对象自己身上。性能指标表仍按原网格取值。
  // 预算：绘制中的波束上采样后总点数 > WHIT_BUDGET 则本次按 1 画并提示一次（HTS 94 波束 × 密度 5 ≈ 7700 万点，内存吃不消）。
  const WHIT_BUDGET = 8e6
  const _whitWarned = new Set()
  function densOf(key, c, cfg, plot) {
    const N = clampDensity(cfg.whitDens)
    if (N <= 1) return 1
    let pts = 0
    for (const bi of plot) { const b = c.beams[bi]; if (b) pts += upsampledPts(b, N) }
    if (pts <= WHIT_BUDGET) return N
    const tag = key + '|' + N + '|' + plot.length
    if (!_whitWarned.has(tag)) { _whitWarned.add(tag); appAlert(`Whittaker 插值 ${N} 倍，${plot.length} 个波束共 ${(pts / 1e6).toFixed(1)} M 点，超出 ${WHIT_BUDGET / 1e6} M 上限，已使用原始网格`) }
    return 1
  }
  function beamFor(c, cfg, beam, dens) {
    if (!beam || !(dens > 1)) return beam
    const b = whittakerBeam(beam, dens)
    // 与载入时的原波束同款：先有一份全网格投影（beamField 读 proj.NX、路损读 slant），syncBeamProj 再按热区盒原地重投
    if (!b.proj) b.proj = projectGrid(b.grid, c.meta.igrid, beamBasis(c.meta, cfg), null, null, true)
    return b
  }
  // 对星视图（useShellCoverage）取派生波束：它自己按壳层 / 对地投影，不要这里的 proj
  function beamAtDensity(key, beam) {
    const c = cache.get(key); if (!c || !c.settings || !c.beams) return beam
    const cfg = c.settings, plot = (cfg.beamsToPlot || []).filter((i) => i < c.beams.length)
    const dens = densOf(key, c, cfg, plot)
    return dens > 1 ? whittakerBeam(beam, dens) : beam
  }
  // 峰值点 = 当前场的 argmax 格点【打在地球上的那个点】。★ 不能直接读 beam.proj.lon/lat[maxIdx]：
  // 那张投影是 limbOutside=true 投的，射线打不到椭球时返回的是「射线到地心的垂足」（rayEllipsoidMargin
  // 的 pRaw，停在地平外、高度可达几万 km），把它当地表点反算经纬度得到的是没有物理意义的量——
  // 其经度 ≈ 90°−离轴角，越往外拖反而越往回走，离轴超过 90° 直接翻到另一半球。原先只用 Number.isFinite
  // 把关，而垂足的经纬度永远有限，这道关从来不触发。
  // 故此处对 argmax 那一条射线单独求交（一根射线，白给）：hit=真打到椭球；打不到则退回该方向的
  // 地平点，只作波束名的锚（点与峰值电平一律不画）。顺带绕开「热区盒为空时 proj 未写、读到陈旧值」的坑。
  // 解析天线（beam.an）且无路损：峰值方向就是视轴本身（闭式），不取 argmax 格点（差半格）；有路损时场峰随斜距偏离视轴，照旧取格点。
  function peakPoint(c, cfg, beam, field) {
    if (!Number.isFinite(field.max)) return null
    let d
    if (beam.an && cfg.pathLoss === 'none') d = gridDir(6, beam.an.az, beam.an.el)
    else { const dirs = gridDirs(beam.grid, c.meta.igrid), o = field.maxIdx * 3; d = [dirs[o], dirs[o + 1], dirs[o + 2]] }
    const r = projectLimb(d, beamBasis(c.meta, cfg))
    if (!Number.isFinite(r.lon) || !Number.isFinite(r.lat)) return null
    return { lon: r.lon, lat: r.lat, hit: r.vis >= 0 }
  }
  // 该波束的【覆盖】（最低档以上）与地球有没有交集：逐格 (vis≥0 且 db≥L0)，命中即早退。
  // ★ 只能扫【热区盒之内】：proj 的四个数组是全网格长度，但 projectGrid 只写盒内格点，盒外留的是
  //   上一帧的陈旧值（首帧则是 Float32Array 的 0，而 vis=0 恰是「0°仰角线上」→ 会被误判成打到地球）。
  // db 与 proj.vis 在同一 NX×NY 上逐格对位（field 就是按 proj 的网格算的）。按 (场, L0, 投影) 缓存，
  // 拖拽/播放中场与投影不变则直接复用。空盒（r1<0，无覆盖）自然扫不出任何格点 → false。
  function footOnEarth(beam, field, L0) {
    const proj = beam.proj
    if (!proj || !proj.vis || !field || !field.db) return false
    const ck = beam._onE
    if (ck && ck.field === field && ck.L0 === L0 && ck.pk === beam._projKey) return ck.v
    const db = field.db, vis = proj.vis, NX = proj.NX, NY = proj.NY, bx = proj.box
    const r0 = bx ? bx.r0 : 0, r1 = bx ? bx.r1 : NY - 1, c0 = bx ? bx.c0 : 0, c1 = bx ? bx.c1 : NX - 1
    let v = false
    for (let row = r0; row <= r1 && !v; row++) {
      const rb = row * NX
      for (let col = c0; col <= c1; col++) { const k = rb + col; if (vis[k] >= 0 && db[k] >= L0) { v = true; break } }
    }
    beam._onE = { field, L0, pk: beam._projKey, v }
    return v
  }
  // 2D 走 GPU 网格着色时要的那份产物（见 flatmap/glField.js）：把已有的投影结果原样交出去，
  // 唯一新算的量是 lonU —— 经度绕【星下点】就近解缠（连续、不跨 ±180 断，与 loadTri 的逐三角解缠等价）。
  // ★ 一律【引用】proj / field 的 Float32Array，不拷贝也不经 Vue 响应式（响应式代理过不了结构化克隆，
  //   且这几条数组是热路径上原地复用的那几条，复制纯属白花时间）。
  function buildFieldMesh(c, cfg, beam, field, asc, box, stride, refine = null, pos = null) {
    const proj = beam.proj
    if (!proj || !proj.lon) return null
    const NX = proj.NX, NY = proj.NY, N = NX * NY
    const rA = box ? box.r0 : 0, rB = box ? Math.min(box.r1, NY - 1) : NY - 1
    const cA = box ? box.c0 : 0, cB = box ? Math.min(box.c1, NX - 1) : NX - 1
    if (rB < rA || cB < cA) return null
    let lonU = beam._lonU
    if (!lonU || lonU.length !== N) lonU = beam._lonU = new Float32Array(N)
    const lon = proj.lon, s0 = c.meta.satLon
    for (let row = rA; row <= rB; row++) {
      const rb = row * NX
      for (let col = cA; col <= cB; col++) { const q = rb + col; lonU[q] = s0 + wrap180(lon[q] - s0) }
    }
    const S = beamBasis(c.meta, cfg).S
    const nb = asc.length
    const levels = new Float32Array(nb), colors = new Float32Array(nb * 3), alphas = new Float32Array(nb)
    for (let i = 0; i < nb; i++) {
      levels[i] = asc[i].abs
      const rgb = cssRgb(asc[i].color)
      colors[i * 3] = rgb[0] / 255; colors[i * 3 + 1] = rgb[1] / 255; colors[i * 3 + 2] = rgb[2] / 255
      alphas[i] = asc[i].fillAlpha == null ? 1 : asc[i].fillAlpha    // 逐档填充透明度（缺省跟整层）
    }
    // satN：卫星 ECEF 逐分量除以 (A, A, B)。该归一坐标下椭球即单位球 → 片元判地平只是一次点积。
    // refine / pos：与 bandGeometry 同一张交点细化表与同一份精确位置（glField.buildMeshIndices 据此插顶点、按档扇形化，填充边界 = CPU 等值线）
    return { NX, NY, box, stride, lonU, lat: proj.lat, db: field.db, vis: proj.vis, satN: [S[0] / A, S[1] / A, S[2] / B], e2: E2, levels, colors, alphas, refine, pos }
  }
  // glMesh=true：2D 的分带填充走 GPU 网格着色 —— 此时 bandGeometry 只出等值线（省掉逐档裁剪与
  // 全部 Path2D 烘制），fillBands 置空，改送 fieldMesh。3D / 导出 / 投影档 / 无 WebGL2 一切照旧。
  function buildBeamLayer(key, bi, c, cfg, beam, name, glMesh) {
    const field = beamField(beam, cfg, c.meta.satAlt)
    const peakRef = peakOf(beam, field, cfg)
    const lv = absLevels(peakRef, cfg)
    const asc = [...lv].sort((a, b) => a.abs - b.abs)   // 升序档：外圈冷、内圈热（与 jet 配色一致）
    // 用新场算热区盒并确保投影覆盖它（权威同步：处理电平/极化变化导致盒变大、未过 reproject 的情形）
    const box = beamBox(beam, cfg, field)
    syncBeamProj(c, beam, cfg, field)
    const need = cfg.fill || cfg.line
    const wantFills = cfg.fill && !glMesh
    const stride = autoStride(beam, box, _viewVm)
    const ascAbs = asc.map((x) => x.abs)
    // 交点细化表（线 = 表，见 coverage.buildEdgeRefine）：无路损 + 全分辨率三角化时启用；按 (极化, 增益, 档) 缓存在
    // 波束上，拖拽 / 播放每帧零求根。★ 同一张表也交给 fieldMesh：等值线（CPU）与填充（GPU）的细化顶点必须是同一批。
    // Whittaker 密度 > 1：网格天线在细网格上直接线性 marching，不建细化表；解析天线（beam.an）照建 —— 见 refineAtDens
    const refine = (need && cfg.pathLoss === 'none' && stride === 1 && refineAtDens(beam)) ? edgeRefineFor(beam, field, ascAbs, cfg.pol, cfg.gainOffset) : null
    const pos = refine ? beamRefPos(c, beam, cfg, refine) : null
    // wantFills=cfg.fill：只画等值线时跳过逐档填充裁剪（关填充的大波束拖拽省一半三角化）；box：只三角化覆盖热区
    // ★ stride 必须与 fieldMesh 的索引生成用同一个值：等值线（CPU）与填充（GPU）要落在同一张三角网上。
    const geo = need ? bandGeometry({ lon: beam.proj.lon, lat: beam.proj.lat, vis: beam.proj.vis, db: field.db, NX: beam.proj.NX, NY: beam.proj.NY }, ascAbs, wantFills, box, wantFills ? satHull(c) : null, stride, refine, pos) : null
    // 分带填充：每档一个颜色 + 该档环带多边形（升序，逐层从外到内绘制，非嵌套→无重叠透明叠加）
    const fillBands = wantFills && geo ? asc.map((x, i) => ({ color: cssRgb(x.color), alpha: x.fillAlpha, verts: geo.fills[i].verts, counts: geo.fills[i].counts })).filter((b) => b.counts.length) : null
    const fieldMesh = (cfg.fill && glMesh) ? buildFieldMesh(c, cfg, beam, field, asc, box, stride, refine, pos) : null
    // 等值线按电平分组，显示数值时才拼环、生成可拖动锚点。
    const segGroups = cfg.line && geo
      ? asc.map((x, i) => {
        const segs = geo.lines[i]
        const labels = contourLabels(key, 'ground/' + bi, segs, x, i, asc.length)
        // idx = 该档在 cfg.levels 里的下标：restyleActive 改线宽 / 线型时按它认档（2D segPaths / 3D LineMaterial 都靠它）
        return { idx: x.idx, segs, color: x.lineColor, width: (x.width == null ? cfg.lineWidth : x.width), dash: (x.dash || cfg.lineStyle || null), ...labels }
      }).filter((g) => g.segs.length)
      : []
    // 峰值点（随指向/拖拽实时变化）：波束名标签贴在此处。hit=false（峰值方向越过地平）时
    // 这里只是该方向的地平点，仅作名字的锚——白点与峰值电平由渲染端按 hit 一律不画。
    // peak = 该点的峰值 dB（当前场峰值；随极化/增益/路损变）
    const pk = peakPoint(c, cfg, beam, field)
    // onEarth = 这个波束在地球上到底画没画出东西 ＝【最低档以上的覆盖与地球有交集】。为假时波束名
    // 不画：画面上这一层一条线一片色都没有，只留个孤零零的名字浮在洋面上，认不出是谁的。两种情形都归它管——
    //   · 波束整个越过地平（峰值方向打不到地球，b.lon/lat 只是地平点）
    //   · 峰值虽打在地球上，但整片场都低于最低档（绝对档位高于该波束峰值 / 无激励的空波束）
    // 反之「峰值越地平、只剩一弯裙边还在地球上」的擦地波束仍出名字，锚在地平点上（原有口径不动）。
    // 第一项是 O(1) 短路：峰值格点打到地球且峰值不低于最低档 → 必有覆盖，不必扫盒（正常波束都走这条）。
    const L0 = asc.length ? asc[0].abs : -Infinity
    const bore = pk ? { lon: pk.lon, lat: pk.lat, hit: pk.hit, onEarth: (pk.hit && field.max >= L0) || footOnEarth(beam, field, L0), satLon: c.meta.satLon, satLat: c.meta.satLat || 0, satAlt: c.meta.satAlt || H, peak: peakRef } : null
    return { fillBands, fieldMesh, segGroups, bore, name }
  }
  // 每个选中天线 → N 个子图层（按 Beams To Plot 选中的波束逐个出层）；所有子层共用该天线同一套设置。
  // 所有选中画线，每个【开启填充】的天线各自分带填充（多天线/多波束/多星可叠加）。
  // 2D 与 3D 同源同一份几何 { fillBands(各档环带多边形+色), segGroups(等值线段) }，均由 bandGeometry
  //   逐三角形线性插值生成 → 填充与线精确重合；地平/接缝裁剪在 bandGeometry 内完成（不再依赖位图/着色器取档）。
  function buildLayer(key) {
    const c = cache.get(key); if (!c || !c.beams) return []
    const cfg = c.settings   // 每层用自身保存的设置（聚焦层的实时编辑已由 watcher 回存到此）
    // satShown = 该天线所属卫星的「卫星名」是否显示：3D 连线(卫星↔峰值点)需 showBore 且 satShown 同时为真
    const node = sats.value.find((x) => x.folder === key.split('|')[0])
    // 关联星此刻解不出星历：一个波束也不画（不拿停着的旧星位出一张「看着像真的」覆盖）
    if (nodeEphGone(node)) { if (key === active.value) setLivePeak('ground', null); return [] }
    const satShown = !node || node.labelShow !== false
    const plot = selected.value.includes(key) ? (cfg.beamsToPlot || []).filter(i => i < c.beams.length) : []   // 全未选 → 不绘制任何波束
    // 分带填充的后端：只有「本次喂的是 2D」且渲染器回答 'gl' 时才改送网格。每次都问，不缓存
    //（导出会显式置位 setExporting、换投影档会改答案，缓存就会拿着过期结论出错产物）。
    const glMesh = isFlat() && (() => { const fl = flatField(); return !!(fl && fl.fieldBackend && fl.fieldBackend((cfg.levels || []).length) === 'gl') })()
    const dens = densOf(key, c, cfg, plot)   // Whittaker 插值密度（预算内才生效）
    const out = plot.map((bi) => {
      // 投影同步在 buildBeamLayer 内用新场完成（覆盖 reproject 未触及/新勾选的波束，且按热区盒裁剪）
      // 标注一律用波束名（自定义或默认「波束 N」）—— 不再用「天线名+波束名」形式
      const L = buildBeamLayer(key, bi, c, cfg, beamFor(c, cfg, c.beams[bi], dens), beamName(c, bi), glMesh)
      L.id = `${key}#${bi}`   // 稳定层 id（天线键|波束序号）：渲染层据此做拖拽增量更新（只重建聚焦天线层）
      // 填充 / 线不透明度是这根天线自己的（PA 里逐天线存）：层上带着，渲染端按层取 —— 不能用面板态 s 的那份整场套
      //（那是聚焦天线的值：多天线同显时一换聚焦，所有天线的透明度一起跳到新聚焦那根）
      L.alpha = Number.isFinite(+cfg.alpha) ? +cfg.alpha : 0.78
      L.lineAlpha = Number.isFinite(+cfg.lineAlpha) ? +cfg.lineAlpha : 1
      if (L.bore) L.bore.satShown = satShown
      return L
    })
    if (key === active.value) setLivePeak('ground', bestPeakOf(out))   // 面板 tip 的实时峰值读数（画面上标的就是它）
    const lines = angleLines.list(key)
    if (lines.some(line => line.show)) {
      const basis = beamBasis(c.meta, cfg)
      for (const line of lines) {
        if (!line.show) continue
        const segs = contourSegmentsFor(line, line, 'ground', [...basis.S, ...basis.z, line.angle], () => beamContour(basis, line.angle))
        if (segs.length) out.push(angleLayer(line.id, line, segs))
      }
    }
    return out
  }
  // 一批波束子层里峰值最高的那个 → { db, lon, lat, hit }（面板读数用；无波束/无场则 null）
  function bestPeakOf(layers) {
    let b = null
    for (const L of layers) { const o = L.bore; if (o && Number.isFinite(o.peak) && (!b || o.peak > b.peak)) b = o }
    return b ? { db: b.peak, lon: b.lon, lat: b.lat, hit: b.hit !== false } : null
  }

  const fieldOpts = () => ({ alpha: s.alpha, lineAlpha: s.lineAlpha, showBore: s.showBore, boreSize: s.boreSize, boreColor: s.boreColor, showRay: s.showRay, rayColor: s.rayColor, rayWidth: s.rayWidth, rayOpacity: s.rayOpacity, showName: s.showName, nameSize: s.nameSize, nameColor: s.nameColor, showPeak: s.showPeak, peakSize: s.peakSize, peakColor: s.peakColor, showVal: s.showVal, valSize: s.valSize, valColor: s.valColor, fontBold: s.fontBold })
  // 2D 平面图只有【一块】GRD 场（flatCoverage 的 fieldLayers 是整体替换），对地与对星两个视图都往那儿画，
  // 归属由宿主页按当前活动视图裁定（hooks.ownsFlatField）——不归自己时一律不碰 flat，3D 侧两条通道
  // (setCoverageField / setShellField) 各自独立、不受此限。
  // 不加这道闸的后果：天线设置是两视图共享的 grd.s，改任一项都会同时唤醒两边的 watcher，对星那份走
  // rAF 后到、把对地刚喂进去的层整体换掉（它自己的 selected 通常是空的 → 直接清空）。症状即「在平面图上
  // 点分带填充，覆盖闪一下就没了，切一次视图（feedFlat 重喂）又回来」。
  // 两道闸：归属（对星视图占场时不碰，见上）+ 活跃（3D 视图下画布不可见，Path2D 白烘一整套；
  // 「按 2D 出图」在 3D 视图下也要喂 flat，由宿主的 flatActive 放行——所以不能直接拿 isFlat 当闸）。
  const flatField = () => {
    if (hooks.ownsFlatField && !hooks.ownsFlatField()) return null
    if (hooks.flatActive && !hooks.flatActive()) return null
    return getFlat()
  }
  // ── 按屏定步长 + 按视区裁剪（两者都要「当前视图的屏上尺度」，故共用一处取值）─────────────
  // 取不到（视图没挂上 / 相机贴在球心内）一律退回全量老行为。
  function viewMetricsNow() {
    try {
      const v = isFlat() ? flatField() : getScene()
      return (v && v.viewMetrics) ? v.viewMetrics() : null
    } catch { return null }
  }
  // 一格（热区盒中心那一格）的经纬跨度，度。越地平格的跨度会被拉伸几十倍，拿它定步长会整片过粗，故取盒心。
  // 只随投影变（缩放不改它）→ 缩放结束时拿它 × 新的 pxPerDeg 复算步长，不必重建图层。
  function cellDegOf(beam, box) {
    const p = beam && beam.proj
    if (!p || !p.lat) return NaN
    const r = (box && box.r1 >= box.r0) ? ((box.r0 + box.r1) >> 1) : (p.NY >> 1)
    const c = (box && box.c1 >= box.c0) ? ((box.c0 + box.c1) >> 1) : (p.NX >> 1)
    const k0 = r * p.NX + Math.min(c, p.NX - 2), k1 = k0 + 1
    if (!(p.vis[k0] >= 0) || !(p.vis[k1] >= 0)) return NaN
    const dLat = p.lat[k1] - p.lat[k0]
    let dLon = p.lon[k1] - p.lon[k0]
    while (dLon > 180) dLon -= 360
    while (dLon < -180) dLon += 360
    return Math.hypot(dLat, dLon * Math.cos(p.lat[k0] * Math.PI / 180))
  }
  // 三角化步长：让一格投到屏上约 2 个【设备像素】—— 比这更细的格，棱角肉眼看不见。
  // 画质档里选的步长是【下限】（选了 1/2 就不会更细），自适应只往粗走且封顶 4。
  // 一格 ≥ 8 px 时无视画质档强制全分辨率：细化表只在 stride === 1 启用，否则放大到一格几十像素仍是旧的粗线。
  function strideOf(cellDeg, vm) {
    const base = displayQuality.value.gridStride || 1
    if (!vm || !(vm.pxPerDeg > 0) || !(cellDeg > 0)) return base
    const cellPx = cellDeg * vm.pxPerDeg
    if (!(cellPx > 0)) return base
    if (cellPx >= 8) return 1
    return Math.max(base, Math.min(4, Math.floor(2 / cellPx) || 1))
  }
  let _strideCells = null          // recompute 期间收集各波束的一格跨度（缩放结束时据此复算步长）
  function autoStride(beam, box, vm) {
    const cd = cellDegOf(beam, box)
    if (_strideCells) _strideCells.push(cd)
    return strideOf(cd, vm)
  }
  // 缩放结束：步长档位跨越了才整轮重建一次（不变则不动，保持 09-06「视区一动不整轮重建」的原则）。
  // 缩小时定下的 stride 2~4 放大后仍是这份、且细化被关掉 —— 转角 > 8° 的顶点占 34~84%，就是屏上看到的锯齿。
  let _strideDone = [], _strideSig = '', _zoomTimer = 0
  const strideSigOf = (cells, vm) => cells.map((cd) => strideOf(cd, vm)).join(',')
  function onZoomEnd() {
    if (_zoomTimer) clearTimeout(_zoomTimer)
    _zoomTimer = setTimeout(() => {
      _zoomTimer = 0
      if (!_strideDone.length) return
      if (strideSigOf(_strideDone, viewMetricsNow()) === _strideSig) return
      recompute()
    }, 180)
  }
  // ★ 2026-09-06 撤掉了「按视区裁剪三角化」：裁剪一旦生效，视区一动就必须整轮重建
  //   （这个文件一轮 280+ ms），而裁掉的那点三角形远远抵不上重建的代价 —— 净亏，实测卡到不能用。
  //   只留下按屏定步长这一条：它不需要任何重建触发，下一次自然重算时跟上即可。
  let _viewVm = null
  function refreshView() { _viewVm = viewMetricsNow() }

  function recompute() {
    const t0 = perfNow()
    refreshView()
    _strideCells = []
    // 2D 平面图盖住球面期间（scene 已 pause）不喂 3D：切回 3D 时由 applyFlat 补一次全量。
    const sc = isFlat() ? null : getScene(), fl = flatField()
    if (!sc && !fl) { _strideCells = null; _fullMs = 0; return }   // 两侧都不收（如 2D 下对星视图占着场）：几何白算，直接跳过
    // 聚焦（编辑中）天线排到最后 → 填充叠加时位于最上层，最醒目（其余按选中顺序在下）
    const ks = [...angleLines.drawnKeys.value].sort((a, b) => (a === active.value ? 1 : 0) - (b === active.value ? 1 : 0))
    if (!ks.includes(active.value)) setLivePeak('ground', null)   // 聚焦天线没画出来 → 面板读数留空，不留上一次的陈值
    // 每天线展开成 N 个波束子层；2D/3D 共用同一份（省一半重算）。逐天线记下这一轮的层 id / 步长格 / 输入签名，供播放时只重建动了的天线（recomputeMoved）
    const perKey = new Map(), layers = []
    for (const k of ks) {
      const c0 = _strideCells.length
      const ls = buildLayer(k)
      perKey.set(k, { c: cache.get(k), ids: ls.map((L) => L.id), cells: _strideCells.slice(c0), sig: liveSigOf(k) })
      for (const L of ls) layers.push(L)
    }
    for (const line of angleLines.elevations.value) {
      const source = angleLines.elevationSources.value.get(line.key)
      if (satelliteHidden(source)) continue
      const pos = source && liveOf(source)
      if (!pos) continue
      const segs = contourSegmentsFor(line, line, 'ground', [pos.lon, pos.lat, pos.altKm, line.angle], () => {
        const ring = isoElevationContourAt(geodeticToEcef(pos.lon, pos.lat, pos.altKm), line.angle, 720)
        return ring ? ring.slice(1).map((end, i) => [ring[i], end]) : []
      })
      if (segs.length) layers.push(angleLayer(line.id, line, segs))
    }
    const opts = fieldOpts()
    opts.rays = buildAxisRays(ks, null, !!fl)                   // 天线视轴：一根天线一条，打到地球上（见 buildAxisRays）
    // 增量更新：图层按 id 复用 GPU 缓冲，只有真消失的层才销毁（94 波束下这是「点播放就卡」的大头）
    if (sc) (sc.updateCoverageField || sc.setCoverageField)(layers, opts)
    if (fl) fl.setField(layers, opts)
    renderedAntennaLayers = perKey
    _strideDone = _strideCells || []; _strideCells = null; _strideSig = strideSigOf(_strideDone, _viewVm)
    _partial = (sc && !fl && sc.patchCoverageLayers) ? { sc, ks, perKey, gsig: JSON.stringify(s), hs: sc.covLabelStyle ? sc.covLabelStyle() : '' } : null
    _fullMs = perfNow() - t0            // 整轮耗时（几何 + GPU 重建都算在内）：面板读数用
  }
  // ★ 播放 / 实时每拍：只重建【动了的】天线的层（一根 LEO 关联天线在动，同屏不动的 GEO 多波束不再陪着整轮重算），
  //   其余天线的层原样留在场景里 —— 它们的输入一个没变，重建出来也与留着的逐一相同。任何一项拿不准就退回整轮 recompute：
  //   上一轮不是只喂 3D（2D 在看 / 在出图）、场景换了、选中集或叠放次序变了、全局显示设置变了、缩放让任何一层的步长档变了、
  //   底色变了（标注套边烘在贴图里，见 scene.covLabelStyle）、
  //   不动的天线自身设置 / 指向 / 星历状态 / 聚焦与否 变了、动了的天线这一轮出的层 id 与上一轮不同（波束增减、无星历撤层）。
  //   层序（li）沿用上一轮的分配（patchCoverageLayers 按 id 认旧层），与整轮重建时一致。
  let _partial = null
  let renderedAntennaLayers = new Map()
  const liveSigOf = (k) => {
    const c = cache.get(k)
    if (!c || !c.meta || !c.settings) return '-'
    const node = sats.value.find((x) => x.folder === k.split('|')[0])
    return JSON.stringify(c.settings) + '|' + basisKeyOf(c) + '|' + (!node || node.labelShow !== false) + '|' + nodeEphGone(node) + '|' + (k === active.value) + '|' + c.beams.length
  }
  function recomputeMoved(moved) {
    const P = _partial
    const sc = isFlat() ? null : getScene(), fl = flatField()
    if (!P || !sc || fl || sc !== P.sc) { recompute(); return }
    const t0 = perfNow()
    refreshView()
    const ks = [...angleLines.drawnKeys.value].sort((a, b) => (a === active.value ? 1 : 0) - (b === active.value ? 1 : 0))
    if (ks.length !== P.ks.length || ks.some((k, i) => k !== P.ks[i]) || JSON.stringify(s) !== P.gsig || strideSigOf(_strideDone, _viewVm) !== _strideSig ||
      (sc.covLabelStyle ? sc.covLabelStyle() : '') !== P.hs) { recompute(); return }
    for (const k of ks) {
      if (moved.has(k)) continue
      const e = P.perKey.get(k)
      if (!e || e.c !== cache.get(k) || e.sig !== liveSigOf(k)) { recompute(); return }
    }
    _strideCells = []
    const layers = []
    for (const k of ks) {
      if (!moved.has(k)) continue
      const e = P.perKey.get(k)
      const c0 = _strideCells.length
      const ls = buildLayer(k)
      const ids = ls.map((L) => L.id)
      if (!e || e.c !== cache.get(k) || ids.length !== e.ids.length || ids.some((id, i) => id !== e.ids[i])) { _strideCells = null; recompute(); return }
      e.cells = _strideCells.slice(c0); e.sig = liveSigOf(k)
      for (const L of ls) layers.push(L)
    }
    _strideCells = null
    const opts = fieldOpts()
    opts.rays = buildAxisRays(ks)
    sc.patchCoverageLayers(layers, opts)
    _strideDone = ks.flatMap((k) => P.perKey.get(k).cells); _strideSig = strideSigOf(_strideDone, _viewVm)
    _fullMs = perfNow() - t0
  }
  // ★ 【一帧一个时刻】：覆盖场的重算永远与星位在同一次调用里做完，绝不延后。
  //   曾经为了省算力把它推迟到「上次耗时 ×2」之后 —— 那等于画面上星在 t、覆盖场在 t−Δ，
  //   同一帧里两个时刻。用户一眼就看出来了：「覆盖场等卫星走一小段后才刷新，慢半拍」。
  //   省算力的活交给时钟去做：一拍算多久，下一拍就隔多久（见 simClockCore.nextDelayMs 的占用底线）——
  //   场景贵就整体放慢，星和场一起慢，永远对得上，而不是让场去追星。
  let _fullMs = 0
  // 拖拽热路径：只重算【聚焦天线】这一层，并只补丁【当前可见视图】（2D 或 3D，由 isFlat 决定）。
  // 其余天线层不变（拖拽不改它们的投影），另一视图在拖拽结束时由 recompute 一次性补齐 → 每帧工作量大幅下降。
  function recomputeActive() {
    if (!active.value || !angleLines.drawnKeys.value.includes(active.value)) return   // 未勾选显示的天线，编辑/拖拽时也不上图
    refreshView()
    const layers = buildLayer(active.value)
    // A patch only replaces named layers. Reconcile the whole field when a
    // contour disappears or reappears at the limb.
    const ids = renderedAntennaLayers.get(active.value)?.ids
    if (!ids || ids.length !== layers.length || layers.some((layer, i) => layer.id !== ids[i])) {
      recompute()
      return
    }
    const opts = fieldOpts()
    opts.rays = buildAxisRays(angleLines.drawnKeys.value, null, isFlat())   // 拖指向时视轴跟着转（一天线一条，全量重建也不贵）
    if (isFlat()) { const fl = flatField(); if (fl) fl.patchField(layers, opts) }
    else { const sc = getScene(); if (sc) sc.patchCoverageLayers(layers, opts) }
  }
  // 样式热路径：线宽 / 线型只改【现有图层】的样式，不重算几何、不重烘 Path2D、不重传 GPU 网格。
  // 每档取值与 buildBeamLayer 的 segGroups 同口径（每档覆盖优先，缺省跟全局）；图层按 id（天线键#波束序号）认，
  // 档按 segGroup.idx（cfg.levels 下标）认。只动当前可见视图，另一视图切换时由 applyFlat 的 recompute 补齐（与 recomputeActive 同策略）。
  // 原先线宽跟 fill / ctype 一起整轮 recompute：55 档时拖一格滑杆就是细化表 163 ms + bandGeometry 66 ms + 拼链 82 ms。
  function restyleActive() {
    const key = active.value
    const c = cache.get(key); if (!c || !c.settings || !selected.value.includes(key)) return
    const cfg = c.settings
    const byIdx = {}
    ;(cfg.levels || []).forEach((L, idx) => { byIdx[idx] = { width: (L.width == null ? cfg.lineWidth : +L.width), dash: (L.dash || cfg.lineStyle || null) } })
    const ids = (cfg.beamsToPlot || []).map((bi) => `${key}#${bi}`)
    if (isFlat()) { const fl = flatField(); if (fl && fl.restyleFieldLines) fl.restyleFieldLines(ids, byIdx) }
    else { const sc = getScene(); if (sc && sc.restyleCoverageLines) sc.restyleCoverageLines(ids, byIdx) }
  }
  // rAF 合帧的聚焦层重算（与拖拽同策略）：<input type=color> 的 @input 在挑色时高频连发，
  // 逐事件同步 recomputeActive 会把主线程打满 → 卡。合帧后一帧最多重算一次，挑色与拖拽同样顺滑。
  let _activeRaf = 0
  function scheduleRecomputeActive() {
    if (_activeRaf) return
    _activeRaf = requestAnimationFrame(() => { _activeRaf = 0; recomputeActive() })
  }

  // 卫星实时位置解算器（由页面注入：星座关联星按星历/时间轴解算星下点+高度）。
  // 未注入或非关联星 → 回退到节点静态 lon/lat/altKm。
  // ★ 关联星（node.noradId）解不出（星历缺 / 已陨落 / SGP4 报错 / 点序列越界）时注入函数给 null，这里如实返回 null ——
  //   不再静默退回节点里存的旧经纬高（那是上次弹窗提交时的位置，不是上一拍的活位置，覆盖会一声不吭跳过去）。
  //   调用方一律按「此刻无星位」处理：tickLive / reprojectSat 不挪、导入 / 新建拒绝、buildLayer 不画、getPerfContext 标 noEph。
  //   未注入（单测 / 页面挂钩之前）仍退静态值：没有解算器，谈不上「解不出」。
  let _livePosFn = null
  function setLivePos(fn) { _livePosFn = fn; _liveMemo.clear() }
  // 「此刻解不解得出」的逐拍备忘（folder → { gen, p }）：buildLayer / getPerfContext / buildAxisRays 逐天线问，一拍内同一颗星
  // 只真解一次；tickLive 每拍 _liveGen++ 整体作废。★ 只管判「有没有」—— 各调用点要的星位照旧现取，与改前逐位一致。
  const _liveMemo = new Map()
  let _liveGen = 0
  function liveOf(sat) {
    const p = _livePosFn && _livePosFn(sat)
    const out = (p && Number.isFinite(p.lon)) ? p : ((_livePosFn && sat.noradId) ? null : { lon: sat.lon, lat: sat.lat || 0, altKm: sat.altKm })
    if (sat.folder) _liveMemo.set(sat.folder, { gen: _liveGen, p: out })
    return out
  }
  // 关联星此刻解不出星历（本拍备忘，没问过就现解一次）。非关联星恒 false。
  function nodeEphGone(node) {
    if (!node || !node.noradId || !_livePosFn) return false
    const m = _liveMemo.get(node.folder)
    return (m && m.gen === _liveGen ? m.p : liveOf(node)) === null
  }
  function ephGone(folder) { return nodeEphGone(sats.value.find((x) => x.folder === folder)) }
  // 星历源「还没备好」的等待钩子（页面注入：启动头几秒搜索池还在建，此时关联星解不出只是池没到，不是没星历）。
  // fn() 返回 Promise（等池备好）或 null（已备好 / 没法再等）。导入 / 新建这类要【此刻星位】的入口先问一次再下「无星历」的结论 ——
  // SatCovPanel / FileManager 直接调 importGrd，放在这里一处收口，各入口都不用各自等。
  let _awaitEph = null
  function setEphReady(fn) { _awaitEph = typeof fn === 'function' ? fn : null }
  async function liveOfReady(sat) {
    let p = liveOf(sat)
    if (!p && sat && sat.noradId && _awaitEph) {
      try { await _awaitEph() } catch (e) { console.warn('星历源载入失败', e) }   // 载不成照「此刻解不出」处理
      p = liveOf(sat)
    }
    return p
  }
  // 星历源整份换了（页面换搜索池 / 自定义星座重建）：「解不解得出」的逐拍备忘作废，并按新源把【缓存里全部】天线的星位对一遍。
  // 光作废备忘不够：之前解不出的星，meta 里还是载入时的存盘星位 —— 下一次 recompute 就会把覆盖画在那儿（正是要去掉的静默旧位）；
  // 反过来刚丢了星历的，也得在这一拍标上 _noEph 撤图。故直接走一拍 tickLive（它先 _liveGen++），范围放大到全部已载入的天线。
  // 返回 tickLive 同款 { changed, moved }：页面据 moved 刷性能表 / 对星壳层（perfHost.onMoved 等），与时钟走一拍同口径；画着的层已当场重算。
  function invalidateLive() { return tickLive([...cache.keys()]) }
  // 把单个天线的覆盖投影平移到卫星新位置 p：指向随星下点平移（保留用户相对偏置），
  // 高度变化则足迹随之缩放。返回是否有变化。供实时跟踪与手改卫星信息共用。
  function moveCoverage(c, key, p) {
    const oLon = c.meta.satLon, oLat = c.meta.satLat || 0, oAlt = c.meta.satAlt || 0
    if (p.lon === oLon && (p.lat || 0) === oLat && (p.altKm || 0) === oAlt) return false
    const b = c.settings
    const locked = b.boreLock !== false   // 默认锁定：boresight 钉在地面目标，卫星动→天线重新指向，足迹中心不动
    if (locked) {
      // 锁定：geo 指向保持不动（不随星平移，basis 随新星位重算 → 天线自动重新指向同一地面点）。
      // azel 指向若有地面落点则钉成 geo（默认星下点 azel(0,0) 也就此锁定在初始目标）；越地平的深空指向无地面点可钉 → 保持 azel。
      if (b.boreType === 'azel') {
        const g = azElGround(oLon, oLat, oAlt, b.boreAz || 0, b.boreEl || 0)
        if (g) { b.boreType = 'geo'; b.boreLon = +g.lon.toFixed(4); b.boreLat = +g.lat.toFixed(4) }
      }
    } else if (b.boreType === 'geo') {
      // 不锁定（跟随卫星）：geo 指向随星下点平移，保留地面目标的相对偏置。azel 相对天底，星动自动跟随，无需平移。
      // 【对星指向】三型（sat/satoff/point）一律不在此平移：目标星有自己的星历，空间点是钉死的定点。
      Object.assign(b, groundTrackAt(b, c.meta, p))
    }
    c.meta.satLon = p.lon; c.meta.satLat = p.lat || 0; c.meta.satAlt = p.altKm
    for (const bm of c.beams) bm._projKey = null   // 标记投影过期 → 下次按热区盒重投影（只重算绘制中的波束）
    // 同步聚焦天线面板（锁定钉点 azel→geo、或不锁定平移都可能改了 boreType/lon/lat）；值未变则赋值为空操作、不触发指向 watch。
    if (key === active.value) { _muteSync = true; s.boreType = b.boreType; if (b.boreType === 'geo') { s.boreLon = b.boreLon; s.boreLat = b.boreLat } _muteSync = false }
    return true
  }
  // 实时跟踪：linked 星随星历/时间轴移动 → 平移各选中天线的覆盖投影。
  // 由页面在 refreshPositions（1s 实时 / 时间轴拖动）调用。
  // extra：额外要跟踪的天线 key（单个或数组）。这些天线的覆盖未必绘制在【对地】视图里（不在 selected），
  // 但性能指标表 / 对星覆盖分析仍要按当前星位取值，故也得随星移动其 meta，否则 getPerfContext 取到陈旧星位。
  // 返回 moved（本次真的动了的 key 集合），调用方据此各取所需——只有一个 perfMoved 布尔量不够用了。
  // live=true ＝ 连播拍（重算走节流闸）；false ＝ 用户离散动作（步进/拖游标/跳时刻）→ 当场重算。
  function tickLive(extra = null) {
    _liveGen++                                   // 新的一拍：「解不解得出」的备忘整体作废（见 liveOf）
    const groundKeys = angleLines.drawnKeys.value
    const keys = new Set(groundKeys)
    const extras = Array.isArray(extra) ? extra.filter(Boolean) : (extra ? [extra] : [])
    for (const k of extras) keys.add(k)
    if (!keys.size && !angleLines.movingElevation.value) return { changed: false, perfMoved: false, moved: null }
    let changed = false
    const moved = new Set()
    for (const key of keys) {
      const c = cache.get(key); if (!c || !c.meta) continue
      // 对星指向：即使源星不动，目标星在动 → basis 每刻都变，必须每拍重投影。
      // （源星是否跟踪由下面 moveCoverage 管，两者互不替代：低轨打 GSO 是两头都在动。）
      if (c.settings && (c.settings.boreType === 'sat' || c.settings.boreType === 'satoff') && c.settings.boreSat) {
        moved.add(key); if (groundKeys.includes(key)) changed = true
      }
      // 姿态 + 挂点：本体姿态随时刻在转（偏航牵引 / 对日 / 对目标）——固定星自己不动，足迹也得跟着转。
      // ★ 必须在下面「固定星 continue」之前：那道闸只认星位，放在后面 GEO 固定星的偏航就永远上不了图。
      //   按挂点轴签名比，没变（nadir 律的固定星）不标 moved，不白算。
      if (c.settings && c.settings.boreType === 'att') {
        const sig = attSigOf(c.meta, c.settings)
        if (sig !== c._attSig) { c._attSig = sig; moved.add(key); if (groundKeys.includes(key)) changed = true }
      }
      const node = sats.value.find((x) => x.folder === c.meta.folder)
      if (!node || (!node.noradId && !node.elements)) continue   // 仅星座关联星 / 轨道根数模拟星跟踪（固定星不动）
      const p = liveOf(node)
      // 关联星此刻无星历：不挪（没有可信星位），画着的覆盖 / 表撤下（buildLayer / getPerfContext 据同一份备忘）——
      // 只在进出「无星历」的那一拍标 moved / changed，停在那儿不白算
      if (!p) { if (!c._noEph) { c._noEph = true; moved.add(key); if (groundKeys.includes(key)) changed = true } continue }
      if (c._noEph) { c._noEph = false; moved.add(key); if (groundKeys.includes(key)) changed = true }
      if (moveCoverage(c, key, p)) { moved.add(key); if (groundKeys.includes(key)) changed = true }
    }
    // 仅绘制中的覆盖层变了才重绘；未绘制的性能表天线只需 meta 已更新。
    // 当场重算、不延后：星位与覆盖场必须是同一个时刻（见上面「一帧一个时刻」）。只重建动了的那几根（见 recomputeMoved）
    if (angleLines.movingElevation.value) recompute()
    else if (changed) recomputeMoved(moved)
    return { changed, perfMoved: extras.length ? moved.has(extras[0]) : false, moved }
  }
  // 手改卫星信息（经纬度/高度）后，该星全部天线的覆盖图随之平移/缩放（与仰角线一同变化）。
  // 已加载的天线即时重投影；导入天线同步存盘快照，未加载的下次按新位置重建。
  function reprojectSat(folder) {
    const node = sats.value.find((x) => x.folder === folder); if (!node) return
    const p = liveOf(node)
    if (!p) {   // 关联星此刻无星历：不挪、不改存盘星位；重绘一次把该星的覆盖撤下（buildLayer 不画）
      for (const a of node.antennas) { const c = cache.get(keyOf(folder, a.name)); if (c) c._noEph = true }
      recompute(); return
    }
    let changed = false
    for (const a of node.antennas) {
      const key = keyOf(folder, a.name)
      const c = cache.get(key)
      if (c?.meta) {
        if (moveCoverage(c, key, p)) changed = true
      } else if (a.imported && pendingCfgs.has(key) && Number.isFinite(a.satLon)) {
        // 冷天线的指向仍然相对旧星位。与已加载天线走相同换算，不为改星位解码整份 GRD。
        moveCoverage({ meta: a, settings: pendingCfgs.get(key), beams: [] }, null, p)
      }
      if (a.imported) { a.satLon = p.lon; a.satLat = p.lat || 0; a.satAlt = p.altKm }
    }
    if (changed) recompute()
  }

  // 导入 GRD：原生文件框 → 解析 → 在目标卫星下新建一个天线（名取自文件名，可后续改）
  const targetSat = () => { if (active.value) { const f = active.value.split('|')[0]; const s = sats.value.find((x) => x.folder === f); if (s) return s } return sats.value[0] }
  // 由解析结果 g 重建一个导入天线的缓存条目（含【全部波束】的投影/场/峰值 + 天线级 meta）。导入与
  // 重载（ensureLoaded）共用，保证两次结果一致。pos：卫星位置（导入时取实时星历；重载时取存盘位置）。
  // 一个 GRD（含 N 个 set）= 一个天线，N 个 set = N 个波束（SATSOFT 模型，由 Beams To Plot 多选绘制）。
  // 解析天线（g.sets[i].an，gaussStk.materialize 的产物）：beam.an 挂上 → 取值走闭式（coverage.samplePowAt），grid.exact 置位 →
  // 细化顶点逐点求交（coverage.projectRefine）；峰值 = g0（精确，照旧保留 3 位），落点 = 视轴射线交椭球（不取 argmax 格点）。
  function importedCacheEntry(sat, g, name, pos) {
    const p0 = pos || liveOf(sat)
    if (!p0) throw new Error('关联卫星当前无星历')
    const basis = antennaBasis(p0.lon, p0.lon, p0.lat || 0, 0, p0.lat || 0, p0.altKm)
    const beams = g.sets.map((set) => {
      const proj = projectGrid(set, g.igrid, basis, null, null, true)
      const grid = { XS: set.XS, YS: set.YS, XE: set.XE, YE: set.YE, NX: set.NX, NY: set.NY }
      if (set.an) {
        const r = projectLimb(gridDir(6, set.an.az, set.an.el), basis)
        const peak = r.vis >= 0 ? [+r.lon.toFixed(4), +r.lat.toFixed(4)] : null
        grid.exact = true
        return { P1: set.P1, P2: set.P2, c1re: set.c1re, c1im: set.c1im, c2re: set.c2re, c2im: set.c2im, an: set.an, grid, proj, peakDb: +set.an.g0.toFixed(3), peak }
      }
      const field = fieldDb({ P1: set.P1, P2: set.P2, NX: set.NX, NY: set.NY }, proj, { pol: 'RSS' })
      // 峰值落点：vis≥0 才是真打在椭球上。越地平时 proj 存的是「射线到地心的垂足」，
      // 拿它当地表点会把镜头飞到一个不存在的地方（这里只给 faceLonLat 定位用），故留空。
      const peak = proj.vis[field.maxIdx] >= 0 ? [+proj.lon[field.maxIdx].toFixed(4), +proj.lat[field.maxIdx].toFixed(4)] : null
      return { P1: set.P1, P2: set.P2, c1re: set.c1re, c1im: set.c1im, c2re: set.c2re, c2im: set.c2im, grid, proj, peakDb: +field.max.toFixed(3), peak }
    })
    // 天线整体峰值 = 各波束峰值的最大者（电平表默认值/聚焦定位用）
    const best = beams.reduce((a, b) => (b.peakDb > a.peakDb ? b : a), beams[0])
    const meta = {
      sat: sat.satName, folder: sat.folder, name, type: '', band: '', satLon: p0.lon, satLat: p0.lat || 0, satAlt: p0.altKm,
      igrid: g.igrid, icomp: g.icomp, ncomp: g.ncomp, beams: g.nset,
      antenna: { satLon: p0.lon, boreLon: p0.lon, boreLat: p0.lat || 0, yaw: 0 },
      peakDb: best.peakDb, peak: best.peak
    }
    return { meta, beams, peak: best.peak, peakDb: best.peakDb }
  }
  // 等待（星历源 / 文件框 / 存盘）之后按 folder 重取目标星：等待期间它可能已被删（树行 ✕ 一键删）。还拿等待前那个节点往下建，
  // 天线就挂在脱树的节点上 —— 照样入缓存 / 勾选 / 聚焦、画在图上、存了盘，树上却没有行可删（幽灵天线 + 孤儿文件）。
  const satAt = (folder) => sats.value.find((x) => x.folder === folder) || null
  // 导入 GRD 进行中（等星历源 → 文件框 → 逐个存盘）：再点一次不另起一轮。等星历源那段没有模态文件框挡着，
  // 不拦的话连点两下会在等完后先后弹两个文件框、同一文件入两副同名天线。
  let _importBusy = false
  // 返回新建天线的 key 列表（对星覆盖分析的树据此把新天线一并勾进【它自己那份】显示列表）
  // preset：拖进来的文件（[{ base, text } | { base, error }]）—— 给了就不再开文件框，其余与文件框导入同一条路
  async function importGrd(target, preset) {
    const t0 = target || targetSat()
    if (!t0) { appAlert('未选择卫星。'); return [] }
    if (_importBusy) return []
    const folder = t0.folder
    let sat = satAt(folder)
    if (!sat) { appAlert('目标卫星不存在'); return [] }
    _importBusy = true
    loading.value = true                                   // 等星历源那段就亮「载入中」（＋菜单已经关了，否则屏上看不出有导入在等）
    try {
      const pos = await liveOfReady(sat)                   // 导入按此刻星位建天线系，没有星位就不开文件框（星历源没备好先等它）
      sat = satAt(folder)
      if (!sat) { appAlert('目标卫星不存在'); return [] }
      if (!pos) { appAlert('关联卫星当前无星历'); return [] }
      const res = Array.isArray(preset) ? { files: preset } : await window.api.coverageGrd.open()
      if (!res || res.canceled) return []
      sat = satAt(folder)
      if (!sat) { appAlert('目标卫星不存在'); return [] }
      // 多选：每个文件 = 一个天线。兼容旧返回（单文件 {base,text}）。
      const files = res.files || (res.text ? [{ base: res.base, text: res.text }] : [])
      if (!files.length) { appAlert('读取失败：' + (res.error || '空文件')); return [] }
      const errs = [], warns = []   // 分开走：warns 不影响导入结果，混进 errs 会让成功的导入弹「导入失败」
      const added = []
      let lastKey = null, lastPeak = null
      for (const f of files) {
        if (f.error || !f.text) { errs.push((f.base || '文件') + '：' + (f.error || '空文件')); continue }
        // 外部格式（ACP4 #CAL1 / Eutelsat）先转成 GRASP 文本 —— 之后与原生 .grd 完全同一条路：
        // 落盘的是转换后的 .grd，故采样器/覆盖渲染/链路预算/STK 与 GRD 导出全部零改动。
        let text = f.text, src = 'grasp'
        const kind = sniffPatternFormat(text)
        if (kind !== 'grasp') {
          try {
            const c = foreignPatternToGrd(text)
            text = c.text; src = c.kind
            for (const w of c.warns || []) warns.push((f.base || '文件') + '：' + w)
          } catch (e) { errs.push((f.base || '文件') + '：' + e.message); continue }
        }
        let g
        try { g = parseGrd(text) } catch (e) { errs.push((f.base || '文件') + '：解析失败 ' + e.message); continue }
        let name = (f.base || 'GRD').replace(/\.(grd|pat|txt|ant|pattern)$/i, '')
        while (sat.antennas.some((a) => a.name === name)) name += '·'   // 重名加后缀
        let ent
        try { ent = importedCacheEntry(sat, g, name) } catch (e) { errs.push((f.base || '文件') + '：' + e.message); continue }   // 选文件期间关联星丢了星历
        const m = ent.meta
        // 原始 GRD 存盘（userData/coverage-grd-imported）；失败则仅本会话内有效，不阻断导入
        let file = null
        try { const r = await window.api.coverageGrd.save(f.base || name, text); file = r && r.file } catch (e) { reportError(`方向图「${name}」存盘失败，仅本次运行有效`, e) }
        // 存盘途中卫星被删：刚存的文件撤掉、不再入树；已入树的几副由 removeSatellite 连同文件清掉 → 一个 key 也不交回
        sat = satAt(folder)
        if (!sat) { if (file) { try { window.api.coverageGrd.remove(file) } catch { /* ignore */ } } return [] }
        while (sat.antennas.some((a) => a.name === name)) name += '·'   // 存盘途中同名的抢先入了树（同 createAnalyticAntenna）
        m.name = name
        const key = keyOf(sat.folder, name)
        // 多波束默认只画第 1 个波束（与 SATSOFT 一致：Beams To Plot 由用户按需多选/全选）。
        // 切勿默认全选——HTS 动辄 20+ 波束，一次性建几十个网格/提几十遍等值线会瞬时压垮 GPU（见 command_buffer 崩溃）。
        const settings = defaultSettings(m.satLon, m.satLat, m.peakDb)
        cache.set(key, { meta: m, beams: ent.beams, settings })
        // src：来源格式（'grasp' | 'acp4' | 'eutelsat'）。ACP4/Eutelsat 只有标量幅度、无相位无交叉极化，
        // 树上如实标出来源，天线行的 title 里说明 AR/XPD 对它们不可用。
        sat.antennas.push({ name, type: '', band: '', beams: m.beams, peakDb: ent.peakDb, peak: ent.peak, file, imported: true, src, satLon: m.satLon, satLat: m.satLat, satAlt: m.satAlt })
        selected.value = [...selected.value, key]
        added.push(key)
        lastKey = key; lastPeak = ent.peak
      }
      if (lastKey) {
        expanded.value = { ...expanded.value, [sat.folder]: true }
        active.value = lastKey                 // 聚焦最后导入的天线
        _muteSync = true; applySettings(cache.get(lastKey).settings); _muteSync = false
        recompute()
        const sc = getScene(); if (sc && lastPeak) sc.faceLonLat(lastPeak[0], lastPeak[1])
      }
      if (errs.length || warns.length) {
        appAlert([errs.length ? '部分文件导入失败：\n' + errs.join('\n') : '',
          warns.length ? '导入告警：\n' + warns.join('\n') : ''].filter(Boolean).join('\n\n'))
      }
      return added
    } finally { _importBusy = false; loading.value = false }
  }

  // 波束合成入树：把程序生成的 GRD 文本在指定卫星下建成一副「导入天线」，存盘原始文本后与手动
  // 导入完全同构（持久化/重载/多波束/性能表/链路预算/GXT·KML·小程序导出全部复用）。
  // 同名 = 重新生成：替换旧天线（旧盘上文件一并清理），已有的电平/极化等设置尽量保留。
  // opts: { ctype, levels:[dB...] }——合成波束默认相对模式（各波束自身相对峰值档，SATSOFT 观感）。
  async function importSynthGrd(folder, name, text, opts = {}) {
    let sat = satAt(folder)
    if (!sat) { appAlert('目标卫星不存在'); return null }
    loading.value = true
    try {
      const g = parseGrd(text)
      const key = keyOf(folder, name)
      const prev = cache.get(key)
      const prevCfg = prev && prev.settings ? serializeCfg(prev.settings) : null   // 重新生成时保留用户设置
      const sat0 = sat
      let pos = await liveOfReady(sat)                               // 星历源没备好先等它
      sat = satAt(folder)                                            // 等待期间卫星被删 → 不往脱树的节点里建（见 satAt）
      if (!sat) { appAlert('目标卫星不存在'); return null }
      if (sat !== sat0) pos = liveOf(sat)
      const ent = importedCacheEntry(sat, g, name, pos)              // 先建条目：关联星无星历在这里抛错，旧天线原样留着（不先删）
      if (sat.antennas.some((a) => a.name === name)) removeAntenna(folder, name)
      const m = ent.meta
      let file = null
      try { const r = await window.api.coverageGrd.save(name + '.grd', utf8BytesAsLatin1(text)); file = r && r.file } catch (e) { reportError(`方向图「${name}」存盘失败，仅本次运行有效`, e) }
      sat = satAt(folder)
      if (!sat) { if (file) { try { window.api.coverageGrd.remove(file) } catch { /* ignore */ } } appAlert('目标卫星不存在'); return null }   // 存盘途中卫星被删：刚存的文件撤掉
      let settings
      if (prevCfg) {
        settings = mergeCfg(m, { ...prevCfg, keptSets: null })
      }
      else {
        settings = defaultSettings(m.satLon, m.satLat, m.peakDb)
        if (opts.ctype) settings.ctype = opts.ctype
        if (Array.isArray(opts.levels) && opts.levels.length) settings.levels = levelsFromValues(opts.levels)
      }
      // 合成波束默认全部绘制：网格是逐波束局部小窗口，规模远小于导入 HTS 整幅网格，可承受
      settings.beamsToPlot = ent.beams.map((_, i) => i)
      cache.set(key, { meta: m, beams: ent.beams, settings })
      sat.antennas.push({ name, type: '', band: '', beams: m.beams, peakDb: ent.peakDb, peak: ent.peak, file, imported: true, synth: true, satLon: m.satLon, satLat: m.satLat, satAlt: m.satAlt })
      if (!selected.value.includes(key)) selected.value = [...selected.value, key]
      expanded.value = { ...expanded.value, [folder]: true }
      active.value = key
      _muteSync = true; applySettings(settings); _muteSync = false
      recompute()
      const sc = getScene(); if (sc && ent.peak) sc.faceLonLat(ent.peak[0], ent.peak[1])
      return key
    } catch (e) {
      console.error('波束合成入树失败', e)
      appAlert('波束合成失败：' + ((e && e.message) || e))
      return null
    } finally { loading.value = false }
  }

  // ===== 解析高斯天线（STK Gaussian，gaussStk.js）：盘上只存参数记录（*.gauss.json），载入时按参数现铺网格 =====
  // 与导入 / 合成 GRD 同构（同一个 cache 条目形状、同一棵树、同一套设置 / 存档 / 性能表 / 链路预算按文件取值），差别只有两处：
  //   · 波束带 an（闭式求值）、grid.exact（细化顶点逐点求交）—— 线与表都落在精确函数上；
  //   · 出厂指向 = 真·本体固定天底（azel(0,0) 且【不锁定】）：波束的 az/el 本就是天线系里的角，随星体走；
  //     旧的锁定缺省会在第一拍把天底钉成地面点（LEO 上就成了「目标跟踪」），对参数化天线是错的口径。
  const AN_BORE = Object.freeze({ boreType: 'azel', boreAz: 0, boreEl: 0, boreLock: false })
  // 缓存里存一份纯数据副本：调用方手里那份可能是面板的响应式对象（structuredClone 过不了 Proxy），之后还会被它接着改
  const plainRec = (r) => JSON.parse(JSON.stringify(r))
  // 新建：record = gaussStk.buildRecord 的产物；settings 只认 ctype / refDb / levels（levels 可给 dB 数组或电平对象数组）。
  // 同星重名加「·2」「·3」…；镜头不动（聚焦定位由页面决定）。关联星此刻无星历 → 抛「关联卫星当前无星历」。返回天线 key。
  async function createAnalyticAntenna(folder, { name, record, settings = {}, select = true, activate = true } = {}) {
    let sat = satAt(folder)
    if (!sat) throw new Error('目标卫星不存在')
    const g = anMaterialize(record)                               // 记录无效在此抛错（不留半截天线）
    const sat0 = sat
    let pos = await liveOfReady(sat)                              // 星历源（启动时的搜索池）没备好先等它，再下「无星历」的结论
    sat = satAt(folder)                                           // 等待期间卫星被删 → 不往脱树的节点里建（见 satAt）
    if (!sat) throw new Error('目标卫星不存在')
    if (sat !== sat0) pos = liveOf(sat)
    if (!pos) throw new Error('关联卫星当前无星历')
    const base = String(name == null ? '' : name).trim() || '天线'
    const uniq = () => { let nm = base, i = 1; while (sat.antennas.some((a) => a.name === nm)) nm = `${base}·${++i}`; return nm }
    let nm = uniq()
    const ent = importedCacheEntry(sat, g, nm, pos)
    let file = null
    try { const r = await window.api.coverageGrd.save(nm + AN_FILE_EXT, anRecordText(record)); file = r && r.file } catch (e) { reportError(`天线「${nm}」存盘失败，仅本次运行有效`, e) }
    sat = satAt(folder)
    if (!sat) { if (file) { try { window.api.coverageGrd.remove(file) } catch { /* ignore */ } } throw new Error('目标卫星不存在') }   // 存盘途中卫星被删：刚存的文件撤掉
    if (sat.antennas.some((a) => a.name === nm)) { nm = uniq(); ent.meta.name = nm }   // 存盘途中同名的抢先入了树
    const m = ent.meta
    const st = { ...defaultSettings(m.satLon, m.satLat, m.peakDb), ...AN_BORE }
    if (settings.ctype) st.ctype = settings.ctype
    if (settings.refDb != null && settings.refDb !== '' && Number.isFinite(+settings.refDb)) st.refDb = +settings.refDb
    const lv = settings.levels
    if (Array.isArray(lv) && lv.length) st.levels = typeof lv[0] === 'number' ? levelsFromValues(lv.map(Number)) : copyLevels(lv)
    st.beamsToPlot = ent.beams.map((_, i) => i)
    const key = keyOf(folder, nm)
    cache.set(key, { meta: m, beams: ent.beams, settings: st, rec: plainRec(record) })
    sat.antennas.push({ name: nm, type: '', band: '', beams: m.beams, peakDb: ent.peakDb, peak: ent.peak, file, imported: true, analytic: true, synth: !!record.owner, satLon: m.satLon, satLat: m.satLat, satAlt: m.satAlt })
    sats.value = [...sats.value]
    if (select && !selected.value.includes(key)) selected.value = [...selected.value, key]
    expanded.value = { ...expanded.value, [folder]: true }
    if (activate) { active.value = key; _muteSync = true; applySettings(st); _muteSync = false }
    anRev.value++
    recompute()
    return key
  }
  // 就地改：换参数不换身份（key / 文件名 / 树行 / 设置都不动）。天线系按该天线【此刻 meta 的星位】重铺，不重取活位置 —— 画面不跳。
  // 波束数变了 → 画全部波束、清波束名与删波束记录（旧下标已无意义）；没变 → 保留 Beams To Plot / 波束名 / 删波束记录。
  // 写盘合帧（见 queueAnWrite）。返回是否改成。
  function updateAnalyticAntenna(key, record) {
    const c = cache.get(key); if (!c || !c.rec || !c.meta) return false
    const info = findAnt(key); if (!info) return false
    let g
    try { g = anMaterialize(record) } catch (e) { console.warn('解析天线记录无效', e); return false }
    const ent = importedCacheEntry(info.sat, g, c.meta.name, { lon: c.meta.satLon, lat: c.meta.satLat || 0, altKm: c.meta.satAlt })
    const nOld = Array.isArray(c.rec.beams) ? c.rec.beams.length : c.beams.length
    c.rec = plainRec(record)
    c.beams = ent.beams
    Object.assign(c.meta, { beams: ent.meta.beams, peakDb: ent.meta.peakDb, peak: ent.meta.peak, igrid: ent.meta.igrid, icomp: ent.meta.icomp, ncomp: ent.meta.ncomp })
    // 逐天线的方向图修订号（挂在活的 meta 上，非响应式）：同 key 换了方向图 —— 对星表时段扫描据它标「输入已变」、游标表据它换新波束
    //（useSatPerfTable.winStaleFor / computeAtCursor）；全局那个 anRev ref 只管「有天线变了」，页面据它刷开着的表
    c.meta.anRev = (c.meta.anRev || 0) + 1
    const a = info.a
    a.beams = ent.meta.beams; a.peakDb = ent.peakDb; a.peak = ent.peak; a.synth = !!record.owner
    const st = c.settings
    if (st && nOld !== ent.beams.length) {
      st.beamsToPlot = ent.beams.map((_, i) => i); st.beamNames = {}; st.keptSets = null
      if (key === active.value) { _muteSync = true; s.beamsToPlot = st.beamsToPlot.slice(); s.beamNames = {}; _muteSync = false }
    } else applyKeptSets(c)                                            // 删过波束：新记录照旧按保留下标裁（同数目，下标仍指同一批）
    sats.value = [...sats.value]
    if (a.file) queueAnWrite(a.file, anRecordText(record))
    beamsRev.value++; anRev.value++
    if (key === active.value || selected.value.includes(key)) recompute()
    return true
  }
  // 解析天线的参数记录（深拷贝，改了不会漏进缓存）；非解析天线 / 未载入 → null。先读 anRev：computed 里调用随改随醒。
  function analyticRecordOf(key) {
    void anRev.value
    const c = cache.get(key)
    return c && c.rec ? plainRec(c.rec) : null
  }
  // 解析天线写盘：按文件合帧 —— 同一文件至多一笔在途；静默 250 ms 后补写最后一份（拖滑杆连发不逐次落盘，最后一份必落）。
  // 删天线 / 删卫星时撤掉待写（cancelAnWrite）：在途那笔写完若已撤，就再删一次，免得把删掉的文件写回来。
  const _anW = new Map()   // file → { text, busy, t, dead }
  function queueAnWrite(file, text) {
    let w = _anW.get(file)
    if (!w) { w = { text: null, busy: false, t: 0, dead: false }; _anW.set(file, w) }
    w.text = text
    if (w.t) clearTimeout(w.t)
    w.t = setTimeout(() => { w.t = 0; flushAnWrite(file) }, 250)
  }
  async function flushAnWrite(file) {
    const w = _anW.get(file); if (!w || w.busy || w.dead || w.text == null) return
    const text = w.text; w.text = null; w.busy = true
    try {
      const api = window.api && window.api.coverageGrd
      if (api && typeof api.overwrite === 'function') await api.overwrite(file, text)
      else console.warn('解析天线写盘接口缺失（coverageGrd.overwrite）', file)
    } catch (e) { console.warn('解析天线写盘失败', file, e) }
    w.busy = false
    if (w.dead) { _anW.delete(file); try { window.api.coverageGrd.remove(file) } catch { /* ignore */ } return }
    if (w.text != null) { if (!w.t) flushAnWrite(file) } else if (!w.t) _anW.delete(file)
  }
  function cancelAnWrite(file) {
    const w = _anW.get(file); if (!w) return
    if (w.t) { clearTimeout(w.t); w.t = 0 }
    w.text = null
    if (w.busy) w.dead = true; else _anW.delete(file)
  }

  // 拖拽波束：在方向(az/el)空间相对拖动。地表经纬度在地平附近非单调（过地平会回折，导致"拖不到地平线"），
  // 故改用「光标方向(夹到地平)的 az/el」做增量 → 单调、可一路拖到地平线；落在可见地表时松手转回 geo 便于精调。
  const dragBore = ref(false)
  function setDragBore(v) {
    // 姿态 + 挂点：视轴归姿态律管，拖了也会被下一拍的姿态冲掉 —— 不进拖拽模式（下面 beamDrag / shellDrag 也各挡一道）
    if (v && s.boreType === 'att') v = false
    dragBore.value = !!v
    const sc = getScene(), fl = getFlat(); if (sc) sc.setBeamDragMode(dragBore.value); if (fl) fl.setBeamDragMode(dragBore.value)
  }
  let _drag = null, _dragRaf = 0, _dragLL = null, _dragging = false

  const curAzEl = (m, lon, lat) => surfaceAzEl(m.satLon, m.satLat || 0, m.satAlt, lon, lat)
  // 把最近一次光标落点写成视轴（rAF 合帧的那一下；松手时还压在队列里就当场补一次）
  function applyBeamDrag() {
    if (!_drag || !_dragLL || s.boreType === 'att') return
    const m = antMeta(); if (!m) return
    const c = curAzEl(m, _dragLL.lon, _dragLL.lat)
    s.boreType = 'azel'
    s.boreAz = +(_drag.base.az + (c.az - _drag.cur0.az)).toFixed(3)
    s.boreEl = +(_drag.base.el + (c.el - _drag.cur0.el)).toFixed(3)
  }
  function beamDrag(ll, phase) {
    // 姿态 + 挂点：不接受拖拽（否则起拖那一下会把 att 静默改成 azel、松手再改成 geo）
    if (s.boreType === 'att') { if (_dragRaf) { cancelAnimationFrame(_dragRaf); _dragRaf = 0 } _drag = null; _dragging = false; return }
    if (phase === 'end') {   // 松手：退出拖拽态；boresight 落在可见地表则转回 geo（面板便于精调），地平外保持 azel
      // 最后一帧还压在 rAF 队列里就松手了（快拖快放）→ 先补一次，否则末位光标位置被丢掉、指向差一截；
      // 按下到松手不足一帧时整次拖动都在这一下里（同 shellDrag）
      if (_dragRaf) { cancelAnimationFrame(_dragRaf); _dragRaf = 0; applyBeamDrag() }
      _drag = null; _dragging = false
      if (s.boreType === 'azel') { const g = boreGround(); if (g) { s.boreType = 'geo'; s.boreLon = +g.lon.toFixed(4); s.boreLat = +g.lat.toFixed(4) } }
      recompute(); return
    }
    if (!active.value || !ll) return
    const m = antMeta(); if (!m) return
    if (phase === 'start') {
      _dragging = true
      // 锚点：当前 boresight 的 az/el（geo 模式由其落点换算）+ 起拖光标的 az/el
      const base = s.boreType === 'azel' ? { az: s.boreAz || 0, el: s.boreEl || 0 } : dirToAzEl(m.satLon, m.satLat || 0, m.satAlt, s.boreLon == null ? m.satLon : s.boreLon, s.boreLat || 0)
      _drag = { base, cur0: curAzEl(m, ll.lon, ll.lat) }
      _dragLL = null
      return
    }
    if (!_drag) return
    _dragLL = ll
    if (_dragRaf) return                       // rAF 节流：每帧最多重投影一次
    _dragRaf = requestAnimationFrame(() => { _dragRaf = 0; applyBeamDrag() })
  }

  // 拖拽波束【对星覆盖分析视图】：绕【源星】转视轴 —— 光标在屏幕上移动多少，视轴就绕相机的右/上轴转多少
  // （转量由 scene 的转台算成一个世界系四元数，见那边注释）。与对地拖拽（beamDrag 的 az/el 增量）同为
  // 【增量】式：起拖不跳变、转量随光标线性累加不封顶 → 空间里 4π 全向可达（反天底、背面都指得到）。
  //   早先按「光标落在某层壳上的点」绝对写入，方向被那层壳朝向相机的那半边圈死，出了那片就指不过去
  //   —— 那就是「错误限位」。
  // ll = { q: [x,y,z,w] } 自起拖以来的累计转动；R = 首层显示中的壳层地心半径，只用来定射线长度
  // （写空间点得有个距离，方向与它无关）。写回按模式分两种，都只改「指向哪儿」、不改模式性质：
  //   对星跟踪 / +偏置 → 反解成相对目标星方向的 az/el 偏置（保住对目标星的锁定，只是偏一点）
  //   其余四种         → 写空间点（切到 point 模式）——这是唯一能在空间里自由指的模式
  let _sdRaf = 0, _sdLL = null, _sd = null
  const SD_R2D = 180 / Math.PI
  const clamp1 = (x) => (x < -1 ? -1 : x > 1 ? 1 : x)
  const unit3 = (v) => { const n = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / n, v[1] / n, v[2] / n] }
  // v 绕四元数 q 转（与 THREE.Vector3.applyQuaternion 同一套展开）
  function applyQuat(v, q) {
    const qx = q[0], qy = q[1], qz = q[2], qw = q[3]
    const ix = qw * v[0] + qy * v[2] - qz * v[1]
    const iy = qw * v[1] + qz * v[0] - qx * v[2]
    const iz = qw * v[2] + qx * v[1] - qy * v[0]
    const iw = -qx * v[0] - qy * v[1] - qz * v[2]
    return unit3([
      ix * qw + iw * -qx + iy * -qz - iz * -qy,
      iy * qw + iw * -qy + iz * -qx - ix * -qz,
      iz * qw + iw * -qz + ix * -qy - iy * -qx
    ])
  }
  function shellDrag(ll, phase, R) {
    // 姿态 + 挂点：不接受拖拽（applyShellDrag 的缺省分支会 setBorePoint，悄悄把 att 改成 point 档）
    if (s.boreType === 'att') { if (_sdRaf) { cancelAnimationFrame(_sdRaf); _sdRaf = 0 } _dragging = false; _sdLL = null; _sd = null; return }
    if (phase === 'end') {
      // 最后一帧还压在 rAF 队列里就松手了（快拖快放）→ 先补一次，否则末位光标位置被丢掉、指向差一截
      if (_sdRaf) { cancelAnimationFrame(_sdRaf); _sdRaf = 0; applyShellDrag(_sd, _sdLL) }
      _dragging = false; _sdLL = null; _sd = null
      persistActive(); recompute(); return
    }
    if (!active.value || !ll || !ll.q) return
    const m = antMeta(); if (!m) return
    if (phase === 'start') {
      const bd = boreDir(); if (!bd) return
      // 射线长度：当前视轴打在这层壳上的斜距；打不到（指向深空）就退到「半个源星地心距」的量级
      const rS = Math.hypot(bd.S[0], bd.S[1], bd.S[2])
      const hit = boresightShellPoint(bd.S, bd.d, R || (A + 550))
      let L = rS * 0.5
      if (hit) {
        const P = geocentricToEcef(hit.lon, hit.lat, hit.altKm)
        const t = Math.hypot(P[0] - bd.S[0], P[1] - bd.S[1], P[2] - bd.S[2])
        if (t > 1) L = t
      }
      _dragging = true
      _sd = { S: bd.S, b0: bd.d, L }
      return
    }
    if (!_sd) return
    _sdLL = ll
    if (_sdRaf) return                       // rAF 节流：每帧最多重投影一次
    _sdRaf = requestAnimationFrame(() => { _sdRaf = 0; applyShellDrag(_sd, _sdLL) })
  }
  function applyShellDrag(sd, ll) {
    if (!sd || !ll || !ll.q || s.boreType === 'att') return
    const b = applyQuat(sd.b0, ll.q)                              // 新视轴（ECEF 单位）
    if (s.boreType === 'sat' || s.boreType === 'satoff') {
      const T = s.boreSat && hooks.getTargetEcef ? hooks.getTargetEcef(s.boreSat) : null
      if (T) {
        const ae = dirAzElAbout(antennaBasisEcef(sd.S, T, s.yaw || 0), b)
        s.boreOffAz = +ae.az.toFixed(3); s.boreOffEl = +ae.el.toFixed(3); s.boreType = 'satoff'
        return
      }
    }
    // 空间点＝视轴上距源星 L 处。落进地球里就沿视轴把它推到地面（只动距离不动方向，指向不受影响）
    let L = sd.L
    for (let i = 0; i < 40; i++) {
      const P = [sd.S[0] + L * b[0], sd.S[1] + L * b[1], sd.S[2] + L * b[2]]
      const r = Math.hypot(P[0], P[1], P[2])
      if (r >= A) {
        setBorePoint(Math.atan2(P[1], P[0]) * SD_R2D, Math.asin(clamp1(P[2] / (r || 1))) * SD_R2D, r - A)
        return
      }
      L *= 0.8
    }
  }

  const savedPosition = ({ satLon, satLat, satAlt }) => ({ satLon, satLat, satAlt })
  // 缓存：导出/恢复 GRD 面板状态（选中天线 / 聚焦 / 各天线全部设置 / 全局等仰角线）
  function getState() {
    persistActive()
    // 回存【所有已配置天线】的设置（不止当前绘制的）：未加载的沿用 pending 存档，已加载的取 cache 最新。
    // 这样「清除绘图」后 selected 为空，各天线设置仍完整保存到本地，重载即原样恢复。
    const cfgs = {}
    for (const [key, cfg] of pendingCfgs) cfgs[key] = JSON.parse(JSON.stringify(cfg))
    for (const [key, c] of cache) {
      if (!(c && c.settings)) continue
      // att 档的非聚焦天线：落盘前按此刻的姿态 / 绑定补写一次 attEquiv（宿主的定时写回只管画面上在用的那几根；
      // 绑定在工作台里改了、这根又没在画，靠这一步让盘上那份跟上）。聚焦天线 persistActive 已写过
      if (key !== active.value) syncAttEquiv(key, c)
      cfgs[key] = serializeCfg(c.settings)
    }
    // 卫星树：自定义/星座星完整定义 + 全部星的仰角线属性（预置星仅存仰角线，节点本身随 index 复现）
    // 导入天线（已存盘的原始 GRD）随卫星一并保存：重载时据 file 从盘上重建（预置天线由 index 复现，不存）
    const satsState = sats.value.map((s) => ({
      folder: s.folder, kind: s.kind, satName: s.satName,
      lon: s.lon, lat: s.lat, altKm: s.altKm, noradId: s.noradId, ...(s.ccRef && { ccRef: s.ccRef }), elements: s.elements || null,
      elevLabelMode: s.elevLabelMode, elevLabelPositions: s.elevLabelPositions,
      els: s.els, elevColor: s.elevColor, elevShow: s.elevShow, elevWidth: s.elevWidth, elevLabelSize: s.elevLabelSize, iconSize: s.iconSize, labelSize: s.labelSize, labelShow: s.labelShow !== false, iconShow: s.iconShow !== false, labelBold: !!s.labelBold, elevLabelBold: !!s.elevLabelBold,
      // src（来源格式 grasp/acp4/eutelsat）必须一起存：它是文件管理里那行「ACP4 / Eutelsat」标注与
      // 「AR/XPD 不适用」提示的唯一来源，漏了它重开软件后这两样就一声不吭地退回成「导入」。
      antennas: s.antennas.filter((a) => a.imported && a.file).map((a) => ({
        name: a.name, file: a.file, type: a.type || '', band: a.band || '', beams: a.beams, peakDb: a.peakDb, peak: a.peak,
        // tickLive 只更新缓存星位。与指向成对保存，重开时避免重复平移解锁的 geo 指向。
        ...savedPosition(cache.get(keyOf(s.folder, a.name))?.meta || a),
        imported: true, synth: !!a.synth, analytic: !!a.analytic, src: a.src || ''
      }))
    }))
    const disp = {}
    for (const k of DISP_KEYS) disp[k] = s[k]
    return { selected: selected.value.slice(), active: active.value, cfgs, contourOperations: schemes.snapshot(), sats: satsState, disp, angleLines: angleLines.getState() }
  }
  async function restoreState(st) {
    if (!st) return
    // 删束或切换绘制选择后立即恢复时，先让上一拍面板的 watcher 写完旧设置。
    await nextTick()
    // 全局显示选项（波束名/峰值点/数值标签）：先恢复，后续 recompute 即按此绘制
    if (st.disp) for (const k of DISP_KEYS) if (st.disp[k] != null) s[k] = k === 'rayColor' && !st.disp[k] ? '#ffb14a' : st.disp[k]   // 老快照缺的键保持出厂值
    // 先恢复卫星：自定义/星座关联星补建到树；所有星（含预置）叠加用户编辑（名称/位置/关联/仰角线）。
    // 预置星节点本身由 index 复现，这里仅叠加用户改过的字段；预置星 kind 始终保持 'preset'。
    if (Array.isArray(st.sats)) {
      let mig = false
      for (const ss of st.sats) {
        let node = sats.value.find((x) => x.folder === ss.folder)
        if (!node) {
          if (!ss.kind || ss.kind === 'preset') continue   // 预置星已不在 index（如已删/改版）→ 跳过
          const elements = withEpoch(ss.elements)
          if (elements && elements !== ss.elements) mig = true
          node = { folder: ss.folder, satName: ss.satName || '卫星', kind: ss.kind, antennas: [],
            lon: ss.lon, lat: ss.lat, altKm: ss.altKm, noradId: ss.noradId || null, elements,
            els: '5,10', elevColor: '#ffffff', elevShow: false, elevWidth: 0.7, elevLabelSize: 18, iconSize: 10, labelSize: 4, labelShow: true, iconShow: true, labelBold: false, elevLabelBold: false }
          sats.value = [...sats.value, node]
        }
        if (ss.satName) node.satName = ss.satName
        node.elevLabelMode = ss.elevLabelMode || 'cardinal'
        node.elevLabelPositions = ss.elevLabelPositions
        if (Number.isFinite(ss.elevWidth)) node.elevWidth = ss.elevWidth
        if (Number.isFinite(ss.elevLabelSize)) node.elevLabelSize = ss.elevLabelSize
        if (Number.isFinite(ss.iconSize)) node.iconSize = ss.iconSize
        if (Number.isFinite(ss.labelSize)) node.labelSize = ss.labelSize
        if (typeof ss.labelBold === 'boolean') node.labelBold = ss.labelBold
        if (typeof ss.elevLabelBold === 'boolean') node.elevLabelBold = ss.elevLabelBold
        if (typeof ss.labelShow === 'boolean') node.labelShow = ss.labelShow
        if (typeof ss.iconShow === 'boolean') node.iconShow = ss.iconShow
        if (Number.isFinite(ss.lon)) node.lon = ss.lon
        if (Number.isFinite(ss.lat)) node.lat = ss.lat
        if (Number.isFinite(ss.altKm)) node.altKm = ss.altKm
        node.noradId = ss.noradId || null
        node.ccRef = ss.ccRef || null
        if ('elements' in ss) {
          // 存档那份没带历元：沿用节点上已有的（restoreSats 刚补上的 / 本会话改过的），不冲掉
          const elements = withEpoch(ss.elements, node.elements)
          if (elements && elements !== ss.elements) mig = true
          node.elements = elements
        }
        if (ss.els != null) node.els = ss.els
        if (ss.elevColor) node.elevColor = ss.elevColor
        if (typeof ss.elevShow === 'boolean') node.elevShow = ss.elevShow
        if (ss.kind && ss.kind !== 'preset' && node.kind !== 'preset') node.kind = ss.kind
        // 重建该星下已存盘的导入天线（数据从盘上的原始 GRD 在 ensureLoaded 时解析）
        if (Array.isArray(ss.antennas)) {
          for (const aa of ss.antennas) {
            if (!aa || !aa.imported || !aa.file) continue
            const existing = node.antennas.find((x) => x.name === aa.name)
            if (existing) {
              // 同会话切回旧快照，指向与当时的星位也必须成对恢复。
              const key = keyOf(ss.folder, aa.name)
              if (existing.file === aa.file && st.cfgs?.[key] && Number.isFinite(aa.satLon)) {
                const pos = savedPosition(aa)
                Object.assign(existing, pos)
                const c = cache.get(key)
                if (c) {
                  Object.assign(c.meta, pos)
                  for (const b of c.beams) b._projKey = null
                }
              }
              continue
            }
            node.antennas.push({ name: aa.name, type: aa.type || '', band: aa.band || '', beams: aa.beams, peakDb: aa.peakDb, peak: aa.peak,
              file: aa.file, imported: true, synth: !!aa.synth, analytic: !!aa.analytic || /\.gauss\.json$/i.test(aa.file), src: aa.src || '', satLon: aa.satLon, satLat: aa.satLat, satAlt: aa.satAlt })
          }
        }
      }
      // 补过历元：globe3d/grdSats 当场落（索引没载成时树不全，不拿残树盖它）；globe3d/settings 由页面补存（takeEpochMigrated）
      if (mig) { _epochMigrated = true; if (loaded) persistSats() }
    }
    // 灌入【所有】已存档天线设置到 pending（含未绘制/清除绘图的）：天线一经加载即套用；getState 时一并回存 → 不丢失。
    pendingCfgs.clear()
    schemes.reload(st.contourOperations)
    if (st.cfgs) for (const key in st.cfgs) pendingCfgs.set(key, JSON.parse(JSON.stringify(st.cfgs[key])))
    // 已经在缓存里的天线当场套用：applyPendingCfg 只在天线【首次加载】时触发，启动恢复时 cache 是空的
    // 所以一直没露馅；一旦是会话中途恢复存档（cache 已有这些天线），存档设置就永远落不到它头上。
    for (const key of new Set([...pendingCfgs.keys(), ...schemes.deferredKeys()])) {
      const c = cache.get(key)
      if (!c) continue
      // 存档 keptSets 以原始 set 为基准。不能在已裁剪的数组上再次按原始下标筛选，
      // 同样长度的 [0,2] 与 [1,2] 也可能指向不同的场。同一子集复用缓存。
      const old = c.settings.keptSets, keep = pendingCfgs.get(key)?.keptSets
      if (old?.length && (old.length !== keep?.length || old.some((v, i) => v !== keep[i]))) {
        const info = findAnt(key)
        if (!info) continue
        if (c.rec || c.originalBeams) {
          // 解析天线的参数可能正在合帧写盘，优先使用缓存中的完整参数记录。
          const pos = { lon: c.meta.satLon, lat: c.meta.satLat || 0, altKm: c.meta.satAlt }
          const beams = c.rec ? importedCacheEntry(info.sat, anMaterialize(c.rec), info.a.name, pos).beams : c.originalBeams
          replaceBeams(c, beams)
        } else {
          cache.delete(key)
          await ensureLoaded(info.sat.folder, info.a) // 读盘同时应用待恢复配置，失败时保留 pending
          const loaded = cache.get(key)
          if (loaded && !keep?.length) replaceBeams(loaded, loaded.beams)
          continue
        }
      }
      applyPendingCfg(key)
    }
    await angleLines.restore(st.angleLines)
    if (!Array.isArray(st.angleLines) && Array.isArray(st.sats)) {
      const folders = new Set(st.sats.map(node => node.folder))
      migrateElevationLines(sats.value.filter(node => folders.has(node.folder)))
    }
    if (!Array.isArray(st.selected)) { recompute(); return }
    // 旧格式（全局设置 + bores）兜底：拼出该天线的 cfg
    const legacy = (key) => st.cfgs ? null : {
      ctype: st.ctype, pol: st.pol, gainOffset: st.gainOffset, pathLoss: st.pathLoss, fill: st.fill, line: st.line, lineWidth: st.lineWidth, alpha: st.alpha,
      ...(st.bores && st.bores[key] ? { boreType: st.bores[key].type, boreLon: st.bores[key].lon, boreLat: st.bores[key].lat, boreAz: st.bores[key].az, boreEl: st.bores[key].el, yaw: st.bores[key].yaw } : {}),
      levels: Array.isArray(st.levels) ? st.levels.map((L) => ({ v: L.v, color: L.color, lineColor: L.lineColor || L.color })) : null
    }
    const keys = []
    for (const key of st.selected) {
      const info = findAnt(key); if (!info) continue                      // 索引中已不存在（如内存导入的）跳过
      await ensureLoaded(info.sat.folder, info.a)                          // 内部 applyPendingCfg 已套用 st.cfgs[key]
      const c = cache.get(key); if (!c) continue
      const lc = legacy(key); if (lc) c.settings = mergeCfg(c.meta, lc)    // 旧格式：pending 为空，在此套用兜底 cfg
      const b = c.settings
      const basis = beamBasis(c.meta, b)
      for (const bm of c.beams) { bm.proj = projectGrid(bm.grid, c.meta.igrid, basis, null, null, true); bm._projKey = null }
      expanded.value = { ...expanded.value, [info.sat.folder]: true }
      keys.push(key)
    }
    selected.value = keys
    // ★ 聚焦与勾选是【两件事】（见 toggleAnt）：存档里的聚焦天线不一定在本视图的 selected 里 ——
    //   典型是只在「对星覆盖分析」里勾选画到壳层的那根。早先按 keys.includes 取，聚焦就落到了别的
    //   天线上，设置区（两视图共用、绑的就是聚焦天线的 s）显示与编辑的都成了另一根天线的设置，
    //   表现为「指向模式/目标星没保存」。故这里单独把它载进来，载不进才退回 keys[0]。
    let act = ''
    if (st.active && await ensureAntLoaded(st.active)) act = st.active
    active.value = act || keys[0] || ''
    if (active.value && cache.get(active.value)) { _muteSync = true; applySettings(cache.get(active.value).settings); _muteSync = false }
    recompute()
  }

  // 性能指标表取值上下文：某天线(key)的名义指向 basis + 当前「Beams To Plot」选中的波束（含数据/名/序号）
  // + 计算设置。供 usePerfTable 逐站调用 sampleBeamAt。该天线未加载缓存时返回 null。
  // ★ 关联星此刻解不出星历：照样返回上下文（不返回 null —— 「null = 没载入」，城市层等调用方见 null 会去 ensureAntLoaded 再重试，
  //   载入了还是 null 就原地打转），但 noEph:true、basis:null、beams:[] —— 不认这个标志的调用方拿到的是「没有波束可取值」，
  //   不会按停着的旧星位算出一张看着像真的表。
  // 性能表列【该天线现存的全部波束】（已删除的波束不再进表），不受「Beams To Plot」绘制选择影响；
  // 取值口径/指向仍跟随天线设置。覆盖该城市的波束由 filterOn(minDir) 过滤后显示（SATSOFT 口径）。
  // seq = 原始波束号（1-based，删除波束后不重排），与覆盖面板波束列表同一口径。
  const perfBeamsOf = (c) => c.beams.map((bm, bi) => ({ bi, seq: origIdx(c, bi) + 1, name: beamName(c, bi), peakDb: bm.peakDb, beam: bm }))
  // 上下文上挂一个【不可枚举】的 patternNow()：按这根天线的缓存条目现取方向图 { anRev, igrid, icomp, beams }（不看星历、不算基底）。
  // 给钉住一份 ctx 反复用的调用方（对星表时段扫描的游标表 winEnv）—— 解析天线就地改参（updateAnalyticAntenna）
  // 换的是 c.beams 整个数组，钉住的 ctx.beams 仍指旧波束；拿 anRev 比一下，变了就按它换新。捕获条目本身而非 key：改名不丢。
  // 不可枚举：JSON / 展开 / structuredClone 都不带它（ctx 不过 IPC，但别给以后留坑）。
  function withPattern(ctx, c) {
    Object.defineProperty(ctx, 'patternNow', {
      value: () => (c.beams && c.meta ? { anRev: c.meta.anRev || 0, igrid: c.meta.igrid, icomp: c.meta.icomp, beams: perfBeamsOf(c) } : null),
      enumerable: false
    })
    return ctx
  }
  const captureAntennas = createCoverageCapture({ sats, cache, pendingCfgs, liveOf: hooks.captureLiveOf || liveOf,
    activeSettings, getDeferred: schemes.getDeferred,
    defaultSettings, moveCoverage, attAxesOf, attMetaOf, hooks, perfBeamsOf, presetEntry, restoreConfig })
  // 时段分析不依赖绘图基底与当前时刻的星位。
  function analysisContext(key) {
    const c = cache.get(key)
    if (!c?.beams || !c.meta) return null
    return { key, meta: c.meta, settings: c.settings, igrid: c.meta.igrid, beams: perfBeamsOf(c), anRev: c.meta.anRev || 0 }
  }

  function getPerfContext(key) {
    const c = cache.get(key); if (!c || !c.beams) return null
    const folder = key.split('|')[0]
    const satIdx = sats.value.findIndex((x) => x.folder === folder)
    const node = satIdx >= 0 ? sats.value[satIdx] : null
    const antIdx = node ? node.antennas.findIndex((a) => a.name === key.split('|')[1]) : -1
    const ant = node?.antennas[antIdx]
    c.meta.src = ant?.src || (ant?.analytic ? 'analytic' : ant?.imported ? '' : 'preset')
    // anRev：这份上下文里 beams 对应的方向图修订号（解析天线就地改参 +1，见 updateAnalyticAntenna；其余天线恒 0）
    const anRev = c.meta.anRev || 0
    if (nodeEphGone(node)) {
      return withPattern({ key, igrid: c.meta.igrid, icomp: c.meta.icomp, basis: null, meta: c.meta, settings: c.settings, noEph: true, anRev,
        satNo: satIdx + 1, antNo: antIdx + 1, satName: (node && node.satName) || c.meta.sat || '', antName: key.split('|')[1], beams: [] }, c)
    }
    const basis = beamBasis(c.meta, c.settings)
    return withPattern({
      key, igrid: c.meta.igrid, icomp: c.meta.icomp, basis, meta: c.meta, settings: c.settings, anRev,
      satNo: satIdx + 1, antNo: antIdx + 1,
      satName: (node && node.satName) || c.meta.sat || '', antName: key.split('|')[1],
      beams: perfBeamsOf(c)
    }, c)
  }

  // 确保某天线已载入缓存（性能表对【非聚焦】天线取值前调用），返回是否就绪。
  async function ensureAntLoaded(key) {
    if (cache.has(key)) return true
    const info = findAnt(key); if (!info) return false
    await ensureLoaded(info.sat.folder, info.a)
    return cache.has(key)
  }

  // 导出当前【选中且绘制中】天线波束的等值线为 GXT 用数据（闭合环 + 增益）。供文件管理器「导出当前画面覆盖为 GXT」。
  // 复用绘制同款 bandGeometry，按各档拼成闭合环（stitchLoops）；相对模式记档值，绝对模式记绝对 dB。
  // 每条线另带该档的屏上线色 color / 档名 name，波束另带等值线类型与极化 / 增益偏置 / 路损设置和峰值电平 ——
  // 可编程波束地图的数据模型要用；GXT / KML 序列化器不认这些字段，菜单导出不受影响。
  function exportContours() {
    const out = []
    for (const key of selected.value) {
      const c = cache.get(key); if (!c || !c.beams) continue
      const cfg = c.settings
      const node = sats.value.find((x) => x.folder === key.split('|')[0])
      if (nodeEphGone(node)) continue                   // 关联星无星历：屏上不画，导出也不出（同 buildLayer）
      const plot = (cfg.beamsToPlot || []).filter((i) => i < c.beams.length)
      const dens = densOf(key, c, cfg, plot)
      for (const bi of plot) {
        const beam = beamFor(c, cfg, c.beams[bi], dens)   // 导出的线与屏上同一份网格（含 Whittaker 密度）
        const field = beamField(beam, cfg, c.meta.satAlt)
        const peakDb = peakOf(beam, field, cfg)
        const asc = [...absLevels(peakDb, cfg)].sort((a, b) => a.abs - b.abs)
        const box = beamBox(beam, cfg, field)
        syncBeamProj(c, beam, cfg, field)
        const ascAbs = asc.map((x) => x.abs), stride = displayQuality.value.gridStride || 1
        const refine = (cfg.pathLoss === 'none' && stride === 1 && refineAtDens(beam)) ? edgeRefineFor(beam, field, ascAbs, cfg.pol, cfg.gainOffset) : null   // 导出的线与屏上同一份细化
        const pos = refine ? beamRefPos(c, beam, cfg, refine) : null
        const geo = bandGeometry({ lon: beam.proj.lon, lat: beam.proj.lat, vis: beam.proj.vis, db: field.db, NX: beam.proj.NX, NY: beam.proj.NY }, ascAbs, false, box, null, stride, refine, pos)
        const contours = []
        asc.forEach((x, i) => {
          for (const loop of stitchLoops(geo.lines[i])) {
            if (loop.length >= 4) contours.push({ g: cfg.ctype === 'abs' ? +x.abs.toFixed(2) : x.v, p: loop.map((p) => [+p[0].toFixed(3), +p[1].toFixed(3)]), color: x.lineColor || x.color || '', name: x.name || '' })
          }
        })
        // 峰值点：与 buildBeamLayer 画面显示同源（随指向拖拽/极化/增益实时变化）。
        // 不用载入时烘焙的 c.meta.peak——那是天线级最佳波束的初始峰值：拖拽指向后过时，多波束时全部波束被写成同一点。
        // 峰值方向越过地平（hit=false）→ 地表上根本没有这个点，bore 留空，不往 GXT/KML 里写假坐标。
        const pp = peakPoint(c, cfg, beam, field)
        const pk = (pp && pp.hit) ? [+pp.lon.toFixed(4), +pp.lat.toFixed(4)] : null
        if (contours.length) out.push({
          name: beamName(c, bi), satName: (node && node.satName) || c.meta.sat || '', lon: c.meta.satLon, bore: pk ? [pk] : [], contours,
          antName: key.split('|')[1] || '', ctype: cfg.ctype, refDb: cfg.refDb, pol: cfg.pol, gainOffset: cfg.gainOffset, pathLoss: cfg.pathLoss,
          peak: Number.isFinite(peakDb) ? +peakDb.toFixed(2) : null
        })
      }
    }
    return out
  }

  function clearAll() { angleLines.clearDrawing(); selected.value = []; active.value = ''; const sc = getScene(), fl = flatField(); if (sc) sc.setCoverageField([], {}); if (fl) fl.setField([], {}) }
  // 一键清除绘图：抹掉地图上的填充/线，但保留各天线设置（数据库）与聚焦项 → 再次勾选天线即按原设置重绘。
  function clearDrawing() { angleLines.clearDrawing(); selected.value = []; const sc = getScene(), fl = flatField(); if (sc) sc.setCoverageField([], {}); if (fl) fl.setField([], {}) }

  watch(() => s.generator, persistActive, { deep: true })
  watch(() => s.ctype, () => {
    if (!_muteSync && !schemes.flushing()) Object.assign(s.generator, { start: defaultGenerator(s, antMeta()?.peakDb).start, step: -1 })
  }, { flush: 'sync' })
  watch(() => [s.fill, s.line, s.ctype, s.refDb, s.labelAbs, s.pol, s.gainOffset, s.pathLoss, s.whitDens], () => { persistActive(); if (!schemes.flushing()) recompute() }, { deep: true })
  // 线宽 / 线型是纯样式 → restyleActive（不重算几何）；线透明度早已是同类（下面的 setFieldLineAlpha）
  watch(() => [s.lineWidth, s.lineStyle], () => { persistActive(); if (!schemes.flushing()) restyleActive() })
  // 电平改动只影响聚焦天线这一层（persistActive 仅写 active）→ 走单层快路径 recomputeActive，只 patch 当前可见视图。
  // 另一视图（2D/3D）在切换时由 applyFlat 的 recompute 一次性补齐（与拖拽波束同策略，避免每次编辑全量重算所有选中层）。
  watch(() => s.levels, () => { persistActive(); if (!schemes.flushing()) scheduleRecomputeActive() }, { deep: true })   // 合帧：挑色高频连发不再卡（persistActive 同步保证状态最新，重算合到下一帧）
  watch(() => s.beamsToPlot, () => { persistActive(); recompute() }, { deep: true })   // Beams To Plot 多选变更 → 回存 + 重绘
  watch(() => [...angleLines.elevationSources.value.values()].map(sat => sat && [sat.lon, sat.lat, sat.altKm, sat.elements, sat.noradId]), recompute, { deep: true })
  watch(angleLines.rows, recompute, { deep: true })
  watch(active, () => { beamQuery.value = '' })   // 切换聚焦天线：清空波束筛选词（波束数/含义随天线变）
  // 填充 / 线不透明度（逐天线，见 buildLayer 的 L.alpha / L.lineAlpha）：滑杆热路径只改【聚焦天线】那几层，其余天线各留各的。
  // 换聚焦时这两个 watcher 也会触发（applySettings 载入了新天线的值）：只是把新聚焦那几层设成它们自己的值，画面不动。
  // 聚焦天线没勾选显示时没有层可改（原先照样整场一刀切，改一根没上图的天线会把画面上别的天线一起改掉）。
  const activeLayerIds = () => (selected.value.includes(active.value) ? (s.beamsToPlot || []).map((bi) => `${active.value}#${bi}`) : [])
  watch(() => s.alpha, (a) => { persistActive(); if (schemes.flushing()) return; const ids = activeLayerIds(); if (!ids.length) return; const sc = getScene(), fl = flatField(); if (sc) sc.setCoverageFieldAlpha(a, ids); if (fl) fl.setFieldAlpha(a, ids) })
  watch(() => s.lineAlpha, (a) => { persistActive(); if (schemes.flushing()) return; const ids = activeLayerIds(); if (!ids.length) return; const sc = getScene(), fl = flatField(); if (sc) sc.setCoverageLineAlpha(a, ids); if (fl) fl.setFieldLineAlpha(a, ids) })
  // 切换 boresight 类型：把当前指向无缝换算到另一种表示，避免跳变（geo→azel 取该地表点的 az/el；azel→geo 取落地点）
  watch(() => s.boreType, (nt, ot) => {
    if (_muteSync || _dragging || nt === ot) return   // 拖拽自行管理指向，不在此换算
    const m = antMeta(); if (!m) return
    // 对星指向另成一路：目标是一颗星或空间中一个定点，不是一个角度或地表点，geo↔azel 那套换算对它没有意义。
    // 从对星模式切回来时保留原有的 az/el 与经纬度（切换前存的那份），不做任何折算。
    // 姿态 + 挂点同理：视轴归姿态律管，切进 / 切出都不折算 —— 否则拿陈旧的 boreLon/Lat 冲掉手动档的 az/el（切回手动就对不上了）
    const off = (t) => t === 'sat' || t === 'satoff' || t === 'point' || t === 'att'
    if (off(nt) || off(ot)) return
    if (nt === 'azel') { const ae = dirToAzEl(m.satLon, m.satLat || 0, m.satAlt, s.boreLon == null ? m.satLon : s.boreLon, s.boreLat || 0); _muteSync = true; s.boreAz = +ae.az.toFixed(3); s.boreEl = +ae.el.toFixed(3); _muteSync = false }
    else { const g = azElGround(m.satLon, m.satLat || 0, m.satAlt, s.boreAz || 0, s.boreEl || 0); if (g) { _muteSync = true; s.boreLon = +g.lon.toFixed(4); s.boreLat = +g.lat.toFixed(4); _muteSync = false } }
    // ★ flush 'sync'：程序性同步（换聚焦 applySettings / moveCoverage 钉点）都是「_muteSync = true; 赋值; _muteSync = false」同步包起来的，
    //   缺省的 'pre' 要等到下一拍才回调，那时 _muteSync 早已复位 —— 换聚焦 azel 天线 → geo 天线，会拿 geo 天线陈旧的 az/el 冲掉它的目标点；
    //   锁定 azel 的星第一次移动，钉好的点又被按新星位的 az/el 重折一遍（钉点漂到新星下点）。同步回调才看得到那层静音。
  }, { flush: 'sync' })
  watch(() => s.boreLock, () => persistActive())   // 指向锁定开关：回存到聚焦天线设置（不改画面，下次卫星移动/编辑星位时生效）
  // 指向变化（geo 的 lon/lat 或 azel 的 az/el，含 yaw/类型）：reproject 只重投影聚焦天线；拖拽中走单层+单视图快路径，否则全量。
  watch(() => [s.boreLon, s.boreLat, s.boreAz, s.boreEl, s.yaw, s.boreType,
    s.boreOffAz, s.boreOffEl, s.borePtLon, s.borePtLat, s.borePtAlt, s.boreMount], () => {
    reproject(); _dragging ? recomputeActive() : recompute()
  })
  // 全局显示选项（波束名/峰值点/数值标签开关与字号）：仅影响标注层，重绘即可（不回存到天线设置）
  watch(() => DISP_KEYS.map((k) => s[k]), () => { if (!schemes.flushing()) recompute() })
  // 切换聚焦天线即退出拖拽波束：拖的是聚焦天线的指向，带着这个模式切到别的天线，下一拖就把新天线拖歪了（对地/对星两个视图共用这一个聚焦，故在此一处收口）
  watch(active, () => { if (dragBore.value) setDragBore(false) })

  return {
    sats, expanded, selected, active, pendingActive, loading, s, angleLines, liveOf,
    keyOf, isSelected, isActive, isExpanded, loadErrorOf, antMeta,
    contourLabels, labelRevision, activeName, beamsCount, satState, dragBore, boreGround, boreDir, boreTip, buildAxisRays, boreModeOf, setBoreMode,
    setBoreSat, boreSatResolved, setBorePoint, syncBorePoint, shellDrag, beamBasis,
    setBoreSource, setBoreMount, mountOptions, attLaw, attReadout, setAttEquiv, attReady,
    bodyAttitude, setBodyAttitude, bodyAttSeed, attTargetKey, attKeyLabel, bodyEditorOk, openBodyEditor,
    activeBeams, beamListOn, isBeamOn, setBeamsToPlot, renameBeam,
    beamQuery, setBeamQuery, filteredBeams,
    deleteBeam, deleteCheckedBeams, beamsRev,
    loadIndex, setActive, toggleAnt, toggleSatAll, toggleExpand, addLevel, removeLevel, moveLevel, insertLevel, levelsText, pasteLevels, generateLevels, applyLineToAll, schemeOf, readScheme, applyScheme, applySchemeTo, undoScheme, canUndoScheme, schemeRev, schemePhysicsRev, schemeFlushing: schemes.flushing, captureAntennas, antList, importGrd, importSynthGrd,
    createAnalyticAntenna, updateAnalyticAntenna, analyticRecordOf, anRev,
    addSatellite, addElevLine, updateSatellite, removeSatellite, removeAntenna, renameAntenna, setElev, onTreeKeys, takeEpochMigrated, linkedNorads, syncCustomLinks,
    setDragBore, beamDrag, getState, restoreState, recompute, onZoomEnd, clearAll, clearDrawing, setActiveKey, pathLossSpanDb, satelliteHidden,
    setLivePos, setEphReady, invalidateLive, tickLive, getPerfContext, analysisContext, ensureAntLoaded, exportContours,
    livePeak, setLivePeak, bestPeakOf, beamAtDensity
  }
}
