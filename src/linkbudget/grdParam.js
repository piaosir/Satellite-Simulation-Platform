// 链路预算 · GRD 天线取值（卫星树 + Parameter 逐站采样）。
// 卫星树与各天线设置（指向 / 增益偏置 / 极化）由主窗口「星座3D」页持久化到
// localStorage('globe3d/settings').grd（同源共享，无需 IPC——与 StationGrid 读 markers 同法）。
// 导入天线的原始 GRD 存于 userData，经 window.api.coverageGrd.raw(file) 取回文本后用
// parseGrd 解析。取值口径对齐性能指标表 usePerfTable 的「Parameter」列（sampleBeamAt + 天线
// 增益偏置/极化），但填站值恒取【绝对】口径（rel 显示不影响物理 EIRP/G-T）。
// 注：GRD 解析+采样已下沉到主进程（electron/services/grd.js + packages/core/utils/grdSampler.js）。
// 渲染端不再读取/解析 243MB 文本，只通过 IPC 批量收发「经纬度 → dB」。
import { localTreeNodes } from '../shared/lbGrdImport.js'
import { groundTrackAt, isGroundTrack } from '../shared/groundTrackBore.js'

const GEO_ALT = 35786   // GEO 标称高度（km），与 useGrdCoverage 预置星一致
const api = typeof window !== 'undefined' ? window.api : null

// 读取主窗口持久化的卫星树：只保留含【已存盘导入天线】的卫星（预置 index 在本数据集为空）。
// 返回 { sats:[{folder,satName,lon,lat,altKm,antennas:[{name,file,beams,satLon,satLat,satAlt}]}], cfgs:{key→设置} }。
// 实时关联星(linked/orbit)：用主窗口写的 globe3d/grdLive 当前位置覆盖静态快照，做到「导入时取新位置」。
// 不追求持续实时——读取那一刻取最近一次缓存值即可（覆盖分析在跑时每 3s 刷新一次）。
export function loadSatTree() {
  // 仅当 GRD 设置 / 实时星位真正变化时才清缓存重解析；刷新时若数据未变直接复用，省掉整张 GRD 重解析。
  let rawSettings = '', rawLive = ''
  try { rawSettings = localStorage.getItem('globe3d/settings') || '' } catch (e) { rawSettings = '' }
  try { rawLive = localStorage.getItem('globe3d/grdLive') || '' } catch (e) { rawLive = '' }
  let grd = null
  try { grd = JSON.parse(rawSettings || 'null')?.grd } catch (e) { grd = null }
  let live = {}, gone = new Set()
  try {
    const j = JSON.parse(rawLive || 'null')
    live = (j && j.pos) || {}
    gone = new Set(Array.isArray(j && j.noEph) ? j.noEph.map(String) : [])
  } catch (e) { live = {}; gone = new Set() }
  const cfgs = grd?.cfgs || {}
  const sats = ((grd && grd.sats) || []).map((s) => {
    // 该星的实时位置：只认存盘树里【此刻仍是】关联星 / 轨道根数星的节点。grdLive 的条目按 folder 记，可能是旧的：
    // 3D 页在树里一颗实时星都没有时不再重写它（persistGrdLive 早退），「取消关联」改成固定星、或删了再以同名 folder 建一颗固定星，
    // 上一份 pos / noEph 就一直留着 —— 不按节点自身判的话，固定星会被旧星位顶掉、或被旧 noEph 判成「无星历」而整列不取值。
    const lp = (s.noradId || s.elements) ? live[s.folder] : undefined
    // 关联星此刻解不出星历（3D 页写进 noEph 一段）：仍是实时星（live，回填指纹照旧记 'live' 不翻），但此刻没有星位（noEph）——
    // 采样一律不取值（sampleAntennaParams / antennaSampleSpec），不拿存盘快照顶替。下面的 lon/lat/altKm 回退到存储值只作显示。
    // noEph 只由关联星（noradId）产生（轨道根数星恒解得出，见 treeLink.grdLivePayload）。
    const noEph = !lp && !!s.noradId && gone.has(String(s.folder))
    const lon = lp ? Number(lp.lon) : (Number(s.lon) || 0)
    const lat = lp ? Number(lp.lat) : (Number(s.lat) || 0)
    const altKm = lp ? Number(lp.altKm) : (Number(s.altKm) || GEO_ALT)
    // 天线快照与实时星位来自两次独立写入。更换采样星位时，随星下点移动的视轴也要投到同一时刻。
    if (lp || noEph) for (const a of s.antennas || []) {
      if (!a?.imported || !a.file) continue
      const cfg = cfgs[s.folder + '|' + a.name]
      if (isGroundTrack(cfg) && (Number.isFinite(a.satLon) || Number.isFinite(cfg.boreDeltaLon))) {
        Object.assign(cfg, groundTrackAt(cfg, a, { lon, lat }))
      }
    }
    return {
      folder: s.folder, satName: s.satName || s.folder, lon, lat, altKm, live: !!lp || noEph, noEph,
      antennas: ((s.antennas || []).filter((a) => a && a.imported && a.file)).map((a) => ({
        // 实时星：天线基底也用实时位置（覆盖天线记录里的快照 satLon/satLat/satAlt）
        name: a.name, file: a.file, beams: a.beams || 1,
        satLon: lp ? lon : a.satLon, satLat: lp ? lat : a.satLat, satAlt: lp ? altKm : a.satAlt
      }))
    }
  }).filter((s) => s.antennas.length)
  // 本模块（链路预算卫星编辑器「导入方向图」）自己导入的天线，挂在各卫星库条目名下，与上面这棵树并列可选。
  // 单独存于 lb/grdSats：globe3d/settings 由 3D 页整体快照覆盖式保存，写进去会被抹掉（见 lbGrdImport.js）。
  return { sats: sats.concat(localTreeNodes().filter((s) => s.antennas.length)), cfgs }
}

// 把天线的卫星几何（实时星优先）整理成主进程采样所需的 sat 对象。
function satOf(node, ant) {
  return {
    lon: Number.isFinite(ant.satLon) ? ant.satLon : node.lon,
    lat: Number.isFinite(ant.satLat) ? ant.satLat : (node.lat || 0),
    alt: Number.isFinite(ant.satAlt) ? ant.satAlt : (node.altKm || GEO_ALT)
  }
}

// 对外：把某天线整理成主进程采样所需的一份「取值规格」{ file, sat, cfg }（纯数据，可过 IPC）。
// 地理图的方向图联动要用它——那边是在主进程里逐格采样，渲染端只递这份规格，不亲自取值
// （见 LbSpacePane 的 geoSpec 与 core/utils/linkSweep.js 的 spec.geo）。口径与逐站回填一致。
// 关联星此刻无星历（node.noEph）→ null：地理图不按存盘旧星位铺方向图。
function specOf(node, ant, cfg) {
  if (!node || !ant || !ant.file) return null
  return { file: String(ant.file), sat: satOf(node, ant), cfg: cfg ? JSON.parse(JSON.stringify(cfg)) : {} }
}
export function antennaSampleSpec(node, ant, cfg) {
  return node && node.noEph ? null : specOf(node, ant, cfg)
}

// 对外：取某天线在【一批】经纬度上的「多波束最大 Parameter」（绝对 dB）。
// 解析+采样在主进程完成，一次 IPC 处理所有站点；返回与 points 等长同序的 (number|null)[]。
// 关联星此刻无星历（node.noEph）→ 全 null：调用方（fillFromAnt）把指纹退回原样、格子原样不动；
// 星历回来后指纹仍是那一份，与实时星位漂移同口径 —— 空格照常补，自动值走「刷新」重取，手改值不碰。
export async function sampleAntennaParams(node, ant, cfg, points) {
  const pts = points || []
  if (!api || !node || node.noEph || !ant || !ant.file) return pts.map(() => null)
  try {
    const vals = await api.linkBudget.grdSample({ file: ant.file, sat: satOf(node, ant), cfg: cfg || {}, points: pts })
    return Array.isArray(vals) ? vals : pts.map(() => null)
  } catch (e) {
    console.warn('GRD 采样失败', ant.file, e)
    return pts.map(() => null)
  }
}

// 采样真正吃的天线设置键——镜像 core/utils/grdSampler.js 的 makeSampleCtx（指向 / 极化 / 增益偏置 / 路径损耗 /
// 存活波束；lbGrdImport.test.mjs 拿采样器源码对拍这份清单）。设置对象里其余全是 3D 页的绘制项（等值线电平与
// 颜色 / 线宽 / 填充 / 要画哪些波束 / 波束改名…），改它们不该动链路表。
// attEquiv（D9）：「姿态 + 挂点」档由 3D 页按仿真时刻写回的等效手动指向 {boreAz, boreEl, yaw}，采样器照 azel 吃。
// borePt*：「空间点指向」档的那个点（地心球坐标）。对星跟踪（+ 偏置）两档采样器一律不取值（主进程拿不到目标星此刻的星位），
// 故目标星 boreSat 与偏置 boreOffAz / boreOffEl 采样器不读、不进清单 —— 那两档取不到值，指纹里有没有它们都不会引发回填
// （没取到值时 fillFromAnt 把指纹退回原样）；切出那两档时 boreType 本身已变、照常重取。
export const SAMPLE_CFG_KEYS = ['boreType', 'boreAz', 'boreEl', 'yaw', 'boreLon', 'boreLat', 'borePtLon', 'borePtLat', 'borePtAlt', 'attEquiv', 'pol', 'gainOffset', 'pathLoss', 'keptSets']
// 只在「空间点指向」档才进指纹的键：别的档采样器不读它们，切走后留在设置里的旧值不该让指纹翻动（同 attEquiv 只认 att 档）
const POINT_ONLY_KEYS = new Set(['borePtLon', 'borePtLat', 'borePtAlt'])

// 对外：某路天线的回填指纹「基底」（不含站址那一段）＝决定取值的输入里【用户能改的】那部分：
// 天线文件 + 采样吃的那几项设置 + 静态星位。
// ★ 实时关联星（node.live：星位来自 3D 页每 3 s 重写一次的 globe3d/grdLive）不把星位拼进去：GEO 日常漂移
//   ±0.1°、窗口每次获得焦点都重读一遍，拼进去等于「指纹随时会变」——下次任何触发（加行 / 改站址 / 刷新）
//   就把整列手改值冲掉。漂移对取值的影响远小于 0.1 dB；要按最新星位重取走「刷新」（force，见 grdFillNeeded）。
// ★ 「姿态 + 挂点」档（boreType 'att'）的 attEquiv【角度】同理不拼：它是仿真时刻的函数（偏航导引下每秒都在变，LEO 随星位变），
//   3D 页定时写回 —— 拼进去就是「指纹随时会变」。拼的是挂点 id + attEquiv 的来源签名 sig（3D 页写 attEquiv 时盖上的：
//   所选 / 实际生效的挂点、实际生效的姿态律、Rot，见 useGrdCoverage.attSrcSig）：
//     · 换挂点 / 改 Rot / 绑定里换了律 ⇒ 签名变 ⇒ 回填重取；
//     · 还没写过（null）→ 写上了、按旧挂点写的 → 按新挂点写的 ⇒ 签名也变 ⇒ 第一份对得上的 attEquiv 一到就自动重取一次
//       （不会拿「上一个挂点 / 天底退路」那一份取完值就钉死在表里）；
//     · 同一份输入下随时刻变的角度 ⇒ 签名不变 ⇒ 不重取（要按最新姿态重取走「刷新」）。
//   没盖签名的老值记 '?'。非 att 档 attEquiv 只是切走前留下的旧值、采样器不读，同样不拼（非 att 档的指纹与二期之前逐字相同）。
// ★ 关联星此刻无星历（node.noEph）：node.live 仍为真 → 星位照旧记 'live'，基底与有星历时逐字相同（指纹不因「暂时没星位」翻动）。
export function grdFillBase(node, ant, cfg) {
  const spec = specOf(node, ant, cfg)
  if (!spec) return ''
  const c = {}
  const isPoint = spec.cfg.boreType === 'point'
  for (const k of SAMPLE_CFG_KEYS) {
    if (k === 'attEquiv' || (POINT_ONLY_KEYS.has(k) && !isPoint)) continue
    if (spec.cfg[k] !== undefined && spec.cfg[k] !== null) c[k] = spec.cfg[k]
  }
  // 与实时星位一样，跟踪中变动的绝对角度不改变回填指纹。改动跟踪偏置仍会触发重算。
  if (node.live && isGroundTrack(spec.cfg) && Number.isFinite(spec.cfg.boreDeltaLon) && Number.isFinite(spec.cfg.boreDeltaLat)) {
    delete c.boreLon
    delete c.boreLat
    c.boreDeltaLon = spec.cfg.boreDeltaLon
    c.boreDeltaLat = spec.cfg.boreDeltaLat
  }
  const eq = spec.cfg.attEquiv
  const att = spec.cfg.boreType === 'att'
    ? { mount: typeof spec.cfg.boreMount === 'string' ? spec.cfg.boreMount : '', eq: eq && typeof eq === 'object' ? (typeof eq.sig === 'string' ? eq.sig : '?') : null }
    : null
  return JSON.stringify(att ? { file: spec.file, sat: node.live ? 'live' : spec.sat, cfg: c, att } : { file: spec.file, sat: node.live ? 'live' : spec.sat, cfg: c })
}

// 对外：链路表某一格该不该由自动取值改写（判据本身是纯函数，便于自测；用法见 LinkBudgetApp 的 fillFromAnt）。
// 回填是派生量：值由【匹配的天线 + 采样吃的天线设置 + 卫星几何 + 本行取值站址】唯一决定，故把这几项拼成
// 指纹 fp 逐行留底（会话态，不入场景），据此判：
//   · 指纹变了（prev 有值且不等）⇒ 输入都变了、旧值必然对不上 ⇒ 重算写回，不问那格是不是用户改过的
//     （口径同 NGSO/再生式斜距回填 refreshSlant、端到端几何建议值 scanGeoSeeds）
//   · 头一回见（prev === undefined —— 载入场景/分享包/复制来的行都是这一档）⇒ 只在【空格】或【还是
//     字段缺省值】时才填：存档里用户手改过的 EIRP / G·T 必须原样留着（「关掉再打开就被自动取值冲掉」
//     的那个坑）。代价是手填的数正好等于缺省值时仍会被改写，可忽略。
//   · 空格恒填 ⇒ 「清空该格」即恢复自动取值的手势。
//   · force（顶栏「刷新」）⇒ 现值就是本会话上次自动写进去的 auto ⇒ 肯定没被用户碰过 ⇒ 按最新星位 / 天线重取；
//     存档里载入、本会话没写过的格子（auto 为 undefined）刷新也不碰——分不清是不是手改的就当手改的。
export function grdFillNeeded(prev, fp, cur, def, force, auto) {
  const v = String(cur == null ? '' : cur).trim()
  if (v === '') return true
  if (force && auto !== undefined && v === String(auto).trim()) return true
  if (prev === undefined) return v === String(def == null ? '' : def).trim()
  return prev !== fp
}

// 单点便捷封装（保留旧调用点兼容）。
export async function sampleAntennaParam(node, ant, cfg, lon, lat) {
  const [v] = await sampleAntennaParams(node, ant, cfg, [{ lon, lat }])
  return v == null ? null : v
}
