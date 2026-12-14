import * as THREE from 'three'
import { SEL_MARK_COLOR, SEL_MARK_PAD, selHalf, strokeSelBrackets } from '../selMark.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import { createLinkLineMaterial, LINK_DASH_PERIOD } from './linkLineMaterial.js'   // 图上链路：线芯 + 末端箭头 + 流动虚线 + 屏幕像素虚线
import earcut from 'earcut'
import { ENV_R, envSphereParams } from '../env/envSphere.js'
import { ARCTIC_ISLAND_LAT, landColors, setLandPalette, getLandPalette } from '../landPalette.js'
// 注记描边色/粗细随底色现算：与 2D 平面图共用单一来源
import { haloColor, haloScale, IMAGERY_HALO, IMAGERY_SCALE } from '../labelHalo.js'
// 时区图层的配色 / 墨色档（与 2D 共用一份）
import { tzInkFor, TZ_W, TZ_PERIOD } from '../geo/tzStyle.js'
// 底图不再是「一份画好的国界」：面/线/标注/点选全部由主权解算层按归属实时算出（视角 = 一张归属表）
import { resolvedFeatures, resolvedLines, labelSet, ensureDetail, hasDetail, onPovChange } from '../geo/povResolver.js'
// 边界线显示规范（渲染次序 / 出厂样式 / 线型的屏幕像素图案 / 缩放淡出）：与 2D 平面图共用同一份
import { ORDER, BORDER_DEF, gridSpacing, gridLatitudes, DASH_PX, DASH_SCALE, BORDER_CLASSES, CFG_KEY, fadeFactor, admFade } from '../geo/borderStyle.js'
// 水域注记（大洋 + 海域）：与 2D 平面图共用同一份表
import { waterLabels } from '../geo/waterNames.js'
// 岛链参考线：与 2D 平面图共用同一份表
import { chainList, CHAIN_DEF, CHAIN_ORDER, CHAIN_LABEL_PX } from '../geo/islandChains.js'
import { antarcticaFillRings } from './antarctica.js'
import { densifyLonLat } from '../geo/lineGeom.js'
import { solarGeometry, terminatorRing, NIGHT_RAMP_GLSL, gmstOf } from '../terminator.js'
import { createSpaceFx, moonSceneState } from './spaceFx.js'
import { DOT_MASK_PARS } from './dotMaskHash.js'
import { moonPosition, moonBodyToEcef, sunDistanceKm } from '../lunar.js'
// 点标记序号徽标（圈 1、圈 2）：与 2D 平面图共用同一支画笔，两视图观感一致
import { paintNumBadge, BADGE_TEX_FILL, BADGE_R } from '../markers/numBadge.js'
// 标记符号（圆点/方块/三角/图钉…）：与 2D 平面图共用同一支画笔，两视图观感一致
import { markSymbolCanvas, texCenterY, symbolUp, symbolDown, MARK_TEX_FILL, PT_DOT_K } from '../markers/markSymbols.js'
// 地球站符号：与 2D 平面图共用同一份定义（原来两处各存一份逐字符相同的副本）
import { stationSvg, STATION_ANCHOR_X, STATION_ANCHOR_Y } from '../stationSymbol.js'
import { vehicleCanvas, vehicleBox } from '../vehicleSymbol.js'
// 影像瓦片金字塔（EPSG:4326 / GIBS 网格）：网格数学与取片缓存，与 2D 平面图共用同一份
import { TILE, span as tileSpan, tileBox, tileClip, pickZoom, getTile, isMissing, warm as warmTiles, MISS_TTL, tileGutter, tileImgSize } from '../imageryTiles.js'
import { IMAGE_RADIUS, createImageryPlanner } from './imageryPlan.js'
// 顶点级几何原语：与聚焦几何 Worker 共用同一份实现（别在这里再写一份）
import { spinDelta, rotateSpeedFor } from './earthSpin.js'
import { tauFor, dampingFor, ZOOM_TAU_MS } from './dragFollow.js'
import { orbitLeftMode } from '../../shared/mapToolNav.js'   // 工具态左键分工：按住 Shift 拖动才转地球（与 2D 同一口径）
import { ZOOM_REF_DIST, FOLLOW_ZOOM_DIST, FOLLOW_ICON_K, pointZoomK } from './zoomScale.js'
import { wheelNotches, stepZoomT } from '../../shared/wheelStep.js'
import { RE, LIFT, llaToVec, pushStripSegs, pushDashed, densifyArc, DASH_SPEC, FILL_R, FILL_CELL, slerpUnit, footprintFill, coneFace, createSink } from './focusLanes.js'
import { emitSwath3D } from '../constellation/focusSwath.js'
import { createAxesLayer } from './refAxes.js'   // 参考系轴（ECEF / J2000 / 赤道面）+ 聚焦卫星 RIC 三轴
import { onRedraw } from './redraw.js'   // 按需出帧：叠加层 / 宇宙空间异步到货的重画请求


// 画布文字（地名/大洋/波束标签）：无衬线，独立一档，【不跟】界面字体走
//（原为 global.css --font-ui 的手工镜像；2026-08-29 界面字体做成设置项后两者分家）。
// ★ 与 2D 平面图的 textFont 必须同栈 —— 同一个地名
// 在平面图与球面上是同一个字。刻意不跟 --font-doc 的衬线栈，理由见 flatmap/flatCoverage.js 那处注释。
const UI_FONT = '"Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif'

// 注记套边（casing）粗细 / 字号。与 2D 平面图 flatmap/flatCoverage.js 的 CASE_K / CASE_K_P / CASE_K_C
// **必须逐项同值** —— 同一个地名在平面图与球面上是同一个字，套边粗细也得是同一个。
// ★ 一律写成「比例 × 该画布的字号」，不要在某一处退回写死像素：各处的贴图字号并不相同
//   （地名 54 / 大洋名 40 / 覆盖标注按 hpx 折算），写死像素等于每处各是一个比例。
//   大洋名曾经就是写死的 4px（相当于 0.10×字号），比 2D 那份细三分之一。
const CASE_K = 0.15     // 默认档：国名 / 大洋名 / 波束名 / 数值 / 标记注记
const CASE_K_P = 0.13   // 一级行政区
const CASE_K_C = 0.11   // 二级行政区（字最小，套边最细）

// 渲染分辨率倍率上限：实际渲染不超过显示器物理像素密度的 SS_CAP 倍。
// 超出物理像素的超采样屏幕根本无法显示，纯属浪费 GPU——裁掉它对画质无影响（MSAA 仍负责边缘抗锯齿）。
// 低端办公机多为 DPR=1，由此把默认/高档位的 2~3× 超采样压到 ≤1.5×，片元着色负载按面积平方下降（≈省一半到四分之三）。
// HiDPI 屏（DPR≥1.5）取 min 后仍按原生密度渲染，保持锐利、不降画质。需要更多超采样可调大 SS_CAP。
const SS_CAP = 2
function capPixelRatio(n) {
  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1
  return Math.max(0.25, Math.min(n, dpr * SS_CAP, 4))
}


// 陆地配色（LAND/CHINA/ICE/基调方案/逐国覆盖）统一收拢到 ../landPalette.js（与 2D 平面图共用单一来源）
const OCEAN = '#15426b'

function unwrapRing(ring) {
  const out = new Array(ring.length)
  let prev = ring[0][0]
  out[0] = [prev, ring[0][1]]
  for (let i = 1; i < ring.length; i++) {
    let lon = ring[i][0]
    while (lon - prev > 180) lon -= 360
    while (lon - prev < -180) lon += 360
    out[i] = [lon, ring[i][1]]
    prev = lon
  }
  let s = 0; for (const p of out) s += p[0]
  const shift = -360 * Math.round((s / out.length) / 360)
  if (shift) for (const p of out) p[0] += shift
  return out
}

// 陆地填色：矢量几何（earcut 三角化 + 投影到球面），任何缩放级别都无限锐利、零虚化。
// 大三角形投影后会塌陷成弦切入球内，故按经纬度自适应细分到 ≤MAXSEG° 再投影，紧贴球面。
// ★ 索引网格：同一个多边形里相邻三角形共用顶点（earcut 的原顶点按序号、细分出来的中点按「两端点序号」各只建一次）。
//   原来逐三角形各推三个顶点，50m 档 143 万顶点；共用后顶点数与显存都降到约三分之一。
//   三角形的先后、每个三角形的顶点次序原样不变，共用的顶点就是原来那几份逐位相同的副本（同一组经纬、同一个式子）——
//   展开成非索引网格与改前逐位相同，画面逐像素不变。
//   顶点色仍是 Float32：改 Uint8 会把线性空间的颜色量化到 1/255，暗色输出到屏上差一两级，不是逐像素不变
function buildLandMesh(features) {
  const MAXSEG = 3            // 三角形最长边超过该度数就细分
  const positions = [], colors = [], index = []
  const col = new THREE.Color()
  // 争议叠加面（f.over）抬高 0.002%：它盖在宿主面上、等高会 z-fight。这个高差 ≈ 0.13 km，
  // 肉眼与视差都看不出，却足够让深度测试分出先后。
  let R = 1
  // 当前多边形的顶点表：pts[id] = [lon, lat]（earcut 原顶点 id = 序号，中点续在后面），out[id] = 输出顶点号，mids = 「a,b」→ 中点 id
  let pts = null, out = null, mids = null

  function vert(id) {
    let v = out[id]
    if (v === undefined) {
      const p = pts[id]
      const q = llaToVec(p[1], p[0], 0).multiplyScalar(R)   // 半径 1，贴在海洋球(0.999)之上
      v = positions.length / 3
      positions.push(q.x, q.y, q.z)
      colors.push(col.r, col.g, col.b)   // 颜色按「多边形」决定（北极岛屿整块冰白），不再逐顶点纬度渐变
      out[id] = v
    }
    return v
  }
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1])
  // 边中点：两端点谁先谁后都是同一个点（加法可交换，逐位相同），按无序端点对只建一次
  function mid(a, b) {
    const k = a < b ? a + ',' + b : b + ',' + a
    let m = mids.get(k)
    if (m === undefined) {
      const p = pts[a], q = pts[b]
      m = pts.length
      pts.push([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2])
      mids.set(k, m)
    }
    return m
  }
  // 细分到每条边 ≤MAXSEG° 再投影。关键：是否切分由「边自身长度」决定（而非三角形），
  // 相邻三角形共享边的端点/长度完全相同 -> 切分点一致 -> 无 T 形接缝（裂纹）。
  function emitTri(a, b, c, depth) {
    const A = pts[a], B = pts[b], C = pts[c]
    const sAB = dist(A, B) > MAXSEG, sBC = dist(B, C) > MAXSEG, sCA = dist(C, A) > MAXSEG
    const n = (sAB ? 1 : 0) + (sBC ? 1 : 0) + (sCA ? 1 : 0)
    if (n === 0 || depth >= 14) { index.push(vert(a), vert(b), vert(c)); return }
    const d = depth + 1
    if (n === 3) {
      const mAB = mid(a, b), mBC = mid(b, c), mCA = mid(c, a)
      emitTri(a, mAB, mCA, d); emitTri(mAB, b, mBC, d); emitTri(mCA, mBC, c, d); emitTri(mAB, mBC, mCA, d)
      return
    }
    if (n === 1) {
      if (sAB) { const m = mid(a, b); emitTri(a, m, c, d); emitTri(m, b, c, d) }
      else if (sBC) { const m = mid(b, c); emitTri(b, m, a, d); emitTri(m, c, a, d) }
      else { const m = mid(c, a); emitTri(c, m, b, d); emitTri(m, a, b, d) }
      return
    }
    // n === 2：切两条边，分成 3 个三角形，未切的那条边保持整段
    if (!sCA) { const m1 = mid(a, b), m2 = mid(b, c); emitTri(a, m1, m2, d); emitTri(a, m2, c, d); emitTri(m1, b, m2, d) }
    else if (!sAB) { const m1 = mid(b, c), m2 = mid(c, a); emitTri(b, m1, m2, d); emitTri(b, m2, a, d); emitTri(m1, c, m2, d) }
    else { const m1 = mid(c, a), m2 = mid(a, b); emitTri(c, m1, m2, d); emitTri(c, m2, b, d); emitTri(m1, a, m2, d) }
  }
  // 一个平铺坐标串（[lon, lat, lon, lat, …]）+ earcut 三角 → 一个多边形的顶点表，逐三角形细分输出
  function emitFlat(flat, tri) {
    pts = new Array(flat.length / 2); out = []; mids = new Map()
    for (let k = 0; k < pts.length; k++) pts[k] = [flat[k * 2], flat[k * 2 + 1]]
    for (let t = 0; t < tri.length; t += 3) emitTri(tri[t], tri[t + 1], tri[t + 2], 0)
  }
  // 三角化一个多边形（rings = [外环, 洞...]），先解缠并把洞对齐到外环窗口
  function addPolygon(rings) {
    const uw = rings.map(unwrapRing)
    const meanLon = (r) => { let s = 0; for (const p of r) s += p[0]; return s / r.length }
    const om = meanLon(uw[0])
    for (let i = 1; i < uw.length; i++) {
      const k = Math.round((om - meanLon(uw[i])) / 360)
      if (k) for (const p of uw[i]) p[0] += k * 360
    }
    const flat = [], holeIdx = []
    for (let r = 0; r < uw.length; r++) {
      if (r > 0) holeIdx.push(flat.length / 2)
      for (const p of uw[r]) { flat.push(p[0], p[1]) }
    }
    emitFlat(flat, earcut(flat, holeIdx))
  }

  features.forEach((f, i) => {
    const g = f.geometry
    if (!g) return
    const id = String(f.id)
    const idx = f.idx != null ? f.idx : i     // 取色序号按【归属】定，叠加面与其基础面取同一号 → 同一国恒同色
    R = f.over ? 1.00002 : 1
    // 南极洲：海岸线收口到南极点直接三角化（替代普通 addPolygon + −82° 极冠）。
    // 修复 50m 本土不填充（其本土被编码为退化外环+海岸线洞，earcut 得 0），并消除 −82° 极冠对海洋的污染与接缝。
    if (id === 'ATA') {
      col.set(landColors(id, idx).base)   // 南极洲：默认冰白，可被逐国覆盖改色
      for (const ring of antarcticaFillRings(f)) {
        const flat = []
        for (const p of ring) { flat.push(p[0], p[1]) }
        emitFlat(flat, earcut(flat, []))
      }
      return
    }
    const { base, arctic } = landColors(id, idx)
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates
    // 北极岛屿（多边形质心纬度 ≥ ARCTIC_ISLAND_LAT）整块染冰白：格陵兰本就冰白；
    // 加拿大北极群岛、俄罗斯北极诸岛、斯瓦尔巴等离散海岛 → 冰白；各大陆/阿拉斯加/冰岛(质心<65°) → 普通陆地。
    // 用户逐国设色时 arctic=用户色（整国一色，见 landPalette.js）。
    for (const rings of polys) {
      const o = rings[0]; let sy = 0; for (const p of o) sy += p[1]
      col.set((sy / o.length) >= ARCTIC_ISLAND_LAT ? arctic : base)
      addPolygon(rings)
    }
  })

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geo.setIndex(new THREE.BufferAttribute(new Uint32Array(index), 1))
  return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }))
}

// strokeK = 套边粗细 / 字号，取本文件顶部那三档（与 2D 的 CASE_K 三档逐项同值）。
// halo = 套边色、haloK = 粗细系数，都按当前底色现算（见 ../labelHalo.js）。★ 套边色是【烘进纹理】的，
// SpriteMaterial 的乘法着色改不动它 —— 底色换档时必须整份重烘，见 refreshHalo。
function makeLabelSprite(text, hpx, fill, strokeK = CASE_K, halo, haloK, bold) {
  const pad = 8, fs = 54   // 高分辨率纹理：放大后文字更锐利
  const strokePx = strokeK * fs * (haloK != null ? haloK : 1)
  // 字重与套边一样是【烘进纹理】的：改粗体只能整组重建（见 setLabelStyle），SpriteMaterial 改不动
  const font = `${bold ? 'bold ' : ''}${fs}px ${UI_FONT}`
  const c = document.createElement('canvas')
  let cx = c.getContext('2d')
  cx.font = font
  const w = Math.ceil(cx.measureText(text).width) + pad * 2
  c.width = w; c.height = fs + pad * 2
  cx = c.getContext('2d')
  cx.font = font
  cx.textBaseline = 'middle'; cx.textAlign = 'center'
  cx.lineJoin = 'round'; cx.miterLimit = 2
  cx.lineWidth = strokePx; cx.strokeStyle = halo || 'rgba(0,0,0,1)'   // 描边(casing)：strokePx 控粗细、halo 控色
  if (strokePx > 0) cx.strokeText(text, c.width / 2, c.height / 2)
  // 字面烘成纯白，颜色由 SpriteMaterial.color 着色（运行时可改）：白×色=色，黑色描边×色仍≈黑，casing 保留
  cx.fillStyle = '#ffffff'; cx.fillText(text, c.width / 2, c.height / 2)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  // depthTest 关：正面标签始终完整显示，不被球面裁切；背面由每帧半球剔除隐藏
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: fill || '#eef2f6', depthTest: false, depthWrite: false, transparent: true }))
  spr.scale.set((c.width / c.height) * hpx, hpx, 1)
  spr._base = spr.scale.clone()   // 基准尺寸（供地名字号缩放）
  spr._txtK = fs / c.height       // 画布里字本身占的高度比（其余是描边留白）：地名避让按字高钳位，不按整张画布
  spr._wK = (c.width - pad * 2) / c.width   // 同理，宽度也要去掉两边的描边留白，否则碰撞盒凭空胖一圈
  spr.renderOrder = 10
  return spr
}


// 国名标注：位置/字号/中英两套全部来自解算器的 labelSet（按归属合并，per-POV 改名与 hide 也在那里做）。
// 字号映射式子（线度 → 世界高度）与换源前一字不改。
function buildLabels(lang, detail, halo, haloK, bold) {
  const group = new THREE.Group()
  group.visible = false
  for (const l of labelSet(lang, detail)) {
    const hpx = Math.max(0.016, Math.min(0.030, 0.012 + l.ext * 0.0016))
    const spr = makeLabelSprite(l.name, hpx, undefined, CASE_K, halo, haloK, bold)
    spr.position.copy(llaToVec(l.lat, l.lon, 25))
    spr._dir = spr.position.clone().normalize()
    spr._pri = l.ext            // 地名避让的排队依据：大国先得位（见 updateLabels）
    group.add(spr)
  }
  return group
}

// 把各国多边形的所有环转成线段几何（贴在略高于球面处），作为「矢量轮廓」。
// 纹理里的描边在放大后会糊；矢量线在任何缩放级别都保持锐利。
// 距离抽稀：10m 海岸线点距 ~1km，远超所需；按 ~2.5km 抽稀，段数减半以上而肉眼无差。
function decimateRing(ring, minD) {
  if (ring.length < 3) return ring
  const out = [ring[0]]; let last = ring[0]
  for (let i = 1; i < ring.length - 1; i++) {
    const p = ring[i]
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= minD) { out.push(p); last = p }
  }
  out.push(ring[ring.length - 1])
  return out
}
// 矢量经纬网（半径略低于国界线，使国界压在网格之上）。step = 网格间隔（度，可调）。
// 返回【折线数组】而不是散段：这样能和五类边界线走同一套虚线机器（pushDashed / pushStripSegs），
// 于是经纬网也能选线型、虚线周期也随缩放恒定。3° 一段是为了贴住球面。
function graticuleLines(step) {
  const d = step > 0 ? step : 15
  const out = []
  const at = (lat, lon) => llaToVec(lat, lon, 0).multiplyScalar(1.0003)
  for (const lat of gridLatitudes(d)) {
    const line = []
    for (let lon = -180; lon <= 180; lon += 3) line.push(at(lat, lon))
    out.push(line)
  }
  for (let lon = -180; lon < 180; lon += d) {
    const line = []
    for (let lat = -87; lat <= 87; lat += 3) line.push(at(lat, lon))
    out.push(line)
  }
  return out
}

// 水域标记（大洋 / 海域）：斜体，区别于国家名。套边按【海色】那一档算——它画在海上，而海色与陆色是
// 两个独立设置项，同一档判到底会在「浅陆深海」这类组合上错一边。
// px = 表里那一条的制图层级（见 ../geo/waterNames.js），大洋 15 为基准、按比例折成世界高。
// ★ 字面烘【白】、颜色交给 SpriteMaterial.color：与国名/省名同一套路，否则用户改不动这一层的颜色
//   （原先把浅蓝直接烘进纹理，再乘 material.color 只会越乘越暗）。出厂色见 labelCfg。
function makeWaterLabel(text, halo, haloK, px, bold) {
  const pad = 10, fs = 40
  const c = document.createElement('canvas')
  let cx = c.getContext('2d')
  const font = `${bold ? 'bold ' : ''}italic ${fs}px ${UI_FONT}`
  cx.font = font
  const w = Math.ceil(cx.measureText(text).width) + pad * 2
  c.width = w; c.height = fs + pad * 2
  cx = c.getContext('2d')
  cx.font = font
  cx.textBaseline = 'middle'; cx.textAlign = 'center'
  cx.lineJoin = 'round'; cx.miterLimit = 2
  // 与国名同一档（CASE_K×字号）。原来是写死的 4px —— 该画布字号 40，相当于 0.10×，比 2D 那份细三分之一
  cx.lineWidth = CASE_K * fs * (haloK != null ? haloK : 1); cx.strokeStyle = halo || 'rgba(0,0,0,0.55)'
  cx.strokeText(text, c.width / 2, c.height / 2)
  cx.fillStyle = '#ffffff'; cx.fillText(text, c.width / 2, c.height / 2)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true }))
  const hpx = 0.034 * ((px || 15) / 15)
  spr.scale.set((c.width / c.height) * hpx, hpx, 1)
  spr._base = spr.scale.clone()
  spr._txtK = fs / c.height
  spr._wK = (c.width - pad * 2) / c.width
  spr.renderOrder = 9
  return spr
}

// 水域注记一档（'ocean' 大洋 | 'sea' 海域）：表在 ../geo/waterNames.js，与 2D 平面图同一份。
// off = { id: true } 即用户逐条关掉的那些，整份重建时按当前 off 过滤。
function buildWaterLabels(tier, lang, halo, haloK, off, bold) {
  const group = new THREE.Group()
  group.visible = false
  for (const w of waterLabels(tier, off)) {
    const spr = makeWaterLabel(lang === 'en' ? w.en : w.zh, halo, haloK, w.px, bold)
    spr.position.copy(llaToVec(w.lat, w.lon, 25))
    spr._dir = spr.position.clone().normalize()
    spr._pri = w.pri
    group.add(spr)
  }
  return group
}

export function createGlobeScene(container, quality = {}) {
  const w = container.clientWidth || 800, h = container.clientHeight || 600
  // 画质参数（见 stores/displayQuality.js）：pixelRatio 渲染分辨率倍率、msaa 抗锯齿、sphereSeg 海洋球细分、
  // mapDetail/mapThin 底图精度、fps 帧率上限。msaa 是上下文创建期参数，运行时不可改（由上层按 key 重挂载切换）。
  let pixelRatio = quality.pixelRatio || 3
  const sphereSeg0 = quality.sphereSeg || 128
  let fpsCap = quality.fps || 0
  // 用标准深度缓冲（保证 MSAA 抗锯齿生效，线条不闪）。各贴地线层用 depthWrite=false + renderOrder
  // 分层，避免互相 z-fighting，故不再需要对数深度缓冲（它会让 gl_FragDepth 失效从而破坏 MSAA）。
  // stencil：three r163 起默认不要模板缓冲，这里要 —— 聚焦星的轨迹面带面靠它压在覆盖圈填充之下、且自身
  //   多片不叠色（见 fillMesh 的 stencil 档）。截图导出走同一个 renderer（snapshot），故一并生效。
  const renderer = new THREE.WebGLRenderer({ antialias: quality.msaa !== false, powerPreference: 'high-performance', stencil: true })
  // updateStyle=false：不往 canvas 写内联 px 尺寸，CSS 100% 由容器控制。若写内联 px，
  // 亚像素舍入会反过来撑大布局，与外层滚动条形成「量尺寸→写尺寸」振荡回路（窗口化抖动）。
  renderer.setSize(w, h, false)
  // 清晰度：渲染分辨率倍率，封顶为「物理像素密度 × SS_CAP」（capPixelRatio）。运行时可经 setPixelRatio 热切。
  renderer.setPixelRatio(capPixelRatio(pixelRatio))
  container.appendChild(renderer.domElement)

  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x070b12)
  // near 0.1：最近可视面距相机 0.15 不裁切。far 120：覆盖拉远到 maxDistance(50) + 大轨道半径(GEO≈6.6/HEO 更大)，避免远端轨道被远裁剪面切掉露出黑底
  const camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 120)
  camera.position.copy(llaToVec(36, 104, 0).multiplyScalar(3.0))   // 默认以中国（约 104°E, 36°N）为中心
  // 标记/标签「随缩放联动」的基准相机距离：在此距离上标记=其设定的当前像素大小（≈默认贴合视角），
  // 拉近变大、拉远变小，与国家名/省名等世界尺寸地名同步缩放（取默认初始距离 3.0）。
  // 值在 zoomScale.js（单一真值源）：卫星 / 实体模型图标按同一把尺联动
  const LABEL_REF_DIST = ZOOM_REF_DIST
  const SAT_POINT_PX = 3.2   // 卫星点基准像素（基准距离上的屏幕大小，逐帧按缩放联动）
  // 「缩放联动」用的相机距离。跟随卫星时相机贴着主星（离地心 1.0x 个地球半径），照原式算等于放大 3 倍 ——
  // 星点 / 在轨点 / 标记全胀一圈。跟随期间按基准距离的 1/0.55 画（系数 0.55：星座点云 3.2 → 1.8 px，
  // 近景里退成背景上的细点，不再像一层雪盖在地球上）。不跟随时与原式逐字相同。系数在 zoomScale.js（其他聚焦星的模型图标同一把尺）
  function zoomDist() { return followDriver ? FOLLOW_ZOOM_DIST : camera.position.distanceTo(controls.target) }

  // 逐帧时间基准：与 rAF 回调的时间戳同一时间原点（loop 拿不到 now 时兜底）
  const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())

  // ===================== 按需出帧（脏标记）=====================
  // 空闲时不再逐帧整帧重画，只在「画面可能变了」时出帧：对外接口的调用（文件尾统一包一层）、出帧闸放行、
  // 指针 / 滚轮 / 相机变动、异步到货（贴图解码、影像底层、模型图标，见 redraw.js）都置脏；
  // 缩放缓动 / 拖动阻尼 / 流动虚线 / 瓦片补片 / 叠加层淡入淡出期间照旧连续出帧（见 loop）。
  // 跟随卫星不再一律连续出帧（体检 2026-10-16 性能 #3：画面静止也按帧率上限整帧画）：主星每拍挪一次 —— 页面每拍调
  // setFollowAnchor / 模型层接口（redrawOnCall → requestRedraw）都置脏；局部相机的拖动阻尼 / 滚轮缩放缓动由叠加层 busy() 报（modelLayer）。
  // 另留 1 Hz 兜底：漏挂的异步到货最多晚一秒补上。
  let needsRender = true, lastRenderT = 0
  // 切到 2D 平面图（pause）时帧缓冲缩到 1×1：2× 档 + MSAA 的默认帧缓冲有上百 MB，被平面图盖着时白占显存。resume 时复原
  let shrunk = false
  function invalidate() { needsRender = true }
  const offRedraw = onRedraw(invalidate)
  // 窗口失焦（在别的工作台窗口里操作）：除本窗相机交互外，帧率压到 ≤ BLUR_FPS，不与前台窗口抢 GPU
  const BLUR_FPS = 10
  let winBlur = typeof document !== 'undefined' && typeof document.hasFocus === 'function' ? !document.hasFocus() : false
  const onWinBlur = () => { winBlur = true }
  const onWinFocus = () => { winBlur = false; invalidate() }
  if (typeof window !== 'undefined') { window.addEventListener('blur', onWinBlur); window.addEventListener('focus', onWinFocus) }

  const controls = new OrbitControls(camera, renderer.domElement)
  // 粘滞跟随（仪器手感，见 dragFollow.js）：借 OrbitControls 自己的 damping 递推，但 dampingFactor 不是常数 ——
  // loop 里每帧按真实经过时间取 1 − e^{−dt/τ}，τ 由「拖拽阻尼」定（出厂 42 ms）。相机只逼近、不越过指针命令，
  // 松手后没有自由滑行；30 / 60 / 不限三档轨迹逐点相同。早先那份常数 0.08（≈208 ms @60fps、随帧率变）
  // 就是被判「滑溜」的根因之一，另一个是与距离无关的 rotateSpeed（见下）。
  controls.enableDamping = true
  // ★ 帧间恒为 0，只在 loop 里 update() 的那一刻设成 1 − e^{−dt/τ}、用完立刻归零：OrbitControls 在每个
  //   pointermove / touchmove 里自己也会 update() 一次，若那一次也施加，拖动中每帧就多施加了「鼠标回报次数」份
  //   —— 实测滞后只剩理论值的一半，且 125 Hz 与 1000 Hz 的鼠标手感不同（验证台 A7 抓出来的）。
  controls.dampingFactor = 0
  controls.minDistance = 1.02   // 贴到离地面 0.02 R（≈130 km）：进度条那 100→120% 的余量就在这一段
  controls.maxDistance = 50
  // 旋转灵敏度每帧在 loop 里按当前相机距离重算（见 earthSpin.rotateSpeedFor）。这里给个开场值，
  // 免得「还没出第一帧就先来一次 pointermove」那一下用的是别的数。
  controls.rotateSpeed = rotateSpeedFor(camera.position.length(), camera.fov)
  controls.enablePan = false    // 关掉平移：右键留给“标点”，避免误平移
  controls.enableZoom = false   // 自定义滚轮缩放（见下方 wheel）：指数步进 + 每帧缓动，手感更顺、不突兀
  // 跟随时间常数（秒）：出厂阻尼 50% → 42 ms；页面经 setDragDamping 推设置值。
  let followTau = tauFor(50)
  // 拖动中（OrbitControls 的 'start' → 'end'，只有真在转的拖动才发）：loop 据此临时解除帧率上限 ——
  // 仪器手感要的是「手一动画面就跟」，省电档的 30 fps 留给静止时。
  let dragging = false
  controls.addEventListener('start', () => { dragging = true; invalidate() })
  controls.addEventListener('end', () => { dragging = false; invalidate() })
  controls.addEventListener('change', invalidate)
  // 清掉 OrbitControls 里还没施加完的拖动命令（搜索定位 / 恢复视图这种【绝对】摆位之后，欠着的那一小段
  // 不该再往新姿态上加）。_sphericalDelta 是它的私有量，缺席就跳过 —— 残余最多几千分之一度，无害。
  function clearFollow() { const d = controls._sphericalDelta; if (d && typeof d.set === 'function') d.set(0, 0, 0) }

  // ★ 这里曾有 controls.autoRotate —— OrbitControls 的展示性匀速旋转，与仿真时钟无关（暂停时钟它照转、
  //   播放 ×3600 它也不快），不是自转。2026-09-21 整份删除，换成由时钟驱动的真自转（见 setEarthSpin）。

  // 滚轮缩放：维护一个「目标距离」，按指数步进（zoomTarget *= e^(deltaY·k)）——
  // 乘性步进天然就是梯度：离地球近时每格走得少（精细），远时每格走得多（快速）。
  // 每帧把实际距离向目标距离缓动逼近，连续顺滑；累积的滚动一次到位，不必狂滚。
  let zoomTarget = camera.position.length()
  // 缩放进度（底部状态栏进度条）：距离对数映射到 t，t=0 最远(缩小)、t=1.2 最近(放大)。
  // 对数映射 → 进度条每一格的“距离倍率”恒定，靠近地球时绝对步进更小，天然支持精细化缩放。
  // ★ 分两段：0–1 仍钉在原来的最近距离 D_T1=1.15 上（这一段与改之前逐格一致，老存档的 t 不漂）；
  //   1–1.2 是新加的贴地余量 1.15→minDistance。纯对数一路延到 120% 会要求距离 0.54 —— 在地心里面，做不到。
  const TMAX = 1.2, D_T1 = 1.15
  const _lnT1 = Math.log(D_T1), _lnMin = Math.log(controls.minDistance), _lnMax = Math.log(controls.maxDistance)
  const distToT = (d) => (d >= D_T1
    ? (_lnMax - Math.log(d)) / (_lnMax - _lnT1)
    : 1 + (_lnT1 - Math.log(d)) / (_lnT1 - _lnMin) * (TMAX - 1))
  const tToDist = (t) => {
    const tt = Math.max(0, Math.min(TMAX, t))
    return tt <= 1 ? Math.exp(_lnMax - tt * (_lnMax - _lnT1))
      : Math.exp(_lnT1 - (tt - 1) / (TMAX - 1) * (_lnT1 - _lnMin))
  }
  // 近裁剪面随距离走：贴到 1.02 时固定 near=0.1 会把整个地球裁掉（最近可视面才 0.02 远）。
  // 按「相机到球面的距离」取一档，既不裁又不至于把 far/near 拉到 12000 那种精度（z-fighting）。
  function syncNear(d) {
    const n = Math.max(0.004, Math.min(0.1, (d - 1) * 0.4))
    if (Math.abs(camera.near - n) < 1e-6) return
    camera.near = n; camera.updateProjectionMatrix()
  }
  let onZoom = null
  const reportZoom = () => { if (onZoom) onZoom(distToT(zoomTarget)) }
  // 一格滚轮走几个百分点（＝底部状态栏那条缩放读数的百分点数，与 ± 按钮的 0.01 同刻度）。
  // 改成在【t 空间】等步进而不是「距离乘一个固定倍率」：读数才是用户看得见、能跟设置值对上的那把尺子。
  let wheelPct = 3
  function setWheelStep(p) { if (Number.isFinite(p)) wheelPct = Math.max(1, Math.min(20, Math.round(p * 10) / 10)) }
  // 跟随卫星驱动（见 setFollowDriver）：有它时地球相机的位姿由它每帧写，本文件的缩放 / 旋转 / 点选星一律让路（工具态照常）。
  // ★ 声明提到滚轮监听之前：监听器闭包在建场期就注册了，读它的是后面的事件，但 let 必须先于任何读取点初始化。
  let followDriver = null
  // ===================== 跟随卫星：以主星为端点 / 从主星旁擦过的线的【近场】=====================
  // 跟随时地球相机离主星几十米，近裁剪面却在 25–450 km（modelLayer 的 driver.apply）：以主星为端点的线 —— 图上链路、
  // 可见性视线、GRD 天线视轴、对星射线 —— 近的那截整段被裁；剩下那截从主星旁看全落在线的消失点上，缩成远端一个点，
  // 跟随视角里等于没画（2026-10-08 用户实拍：链路不显示）。主星自己的轨道线 / 覆盖锥早已两段画（followFocus.js），这里推广到别的线：
  //   · 普通线（视线 / 视轴 / 射线）：地球这一趟照画（远截，受地球遮挡）；近截相对锚点（double 减完才落 float32）交模型层
  //     局部那一趟、按同一张近平面切开（overlay.setNearLines，与轨道线近截同一套）。端点落在主星旁（≤ FOLLOW_SNAP_RAY）的
  //     两趟都钉到锚点 —— GRD / 对星射线按地心经纬 + 半径落点，与锚点（大地经纬高）差到 25 km，近景里不钉就是一根离星几十公里的线。
  //   · 图上链路：整跳交局部那一趟（overlay.setNearLinks）—— 末端箭头要整跳的屏幕几何（远截在屏上不到 1 px，地球那一趟画不出箭头），
  //     地球遮挡在链路材质里逐片元求（occ）；地球那一趟不再画这几跳。终点是主星的跳由模型层把端点挪到本体外包盒上（tip.z = 3）。
  // followA：锚点（场景单位，double）；null = 没在跟随。页面每拍在推几何之前给（setFollowAnchor），进出跟随时各给一次。
  // 锚点一变，四路几何都记「欠一次重建」：本拍里谁被页面重推就当场按新锚点建，没被推的在出帧前按上次的入参补建（syncAnchored）。
  const FOLLOW_NEAR_R2 = 0.09 * 0.09       // 线段离锚点近于 0.09 个地球半径（≈ 573 km）：有一截落在地球相机近平面（≤ 450 km，含屏角余量）以内
  const FOLLOW_SNAP_RAY2 = 0.008 * 0.008   // 视线 / 视轴 / 射线端点离锚点 ≤ 51 km：就是主星本身
  const FOLLOW_SNAP_LINK2 = 5e-5 * 5e-5    // 链路的星端点离锚点 ≤ 320 m：就是主星（同一时刻同一星历，差在毫米级）
  let followA = null
  const anchoredDirty = { links: false, sel: false, cov: false, shell: false, bm: false }
  function setFollowAnchor(a) {
    const ok = Array.isArray(a) && a.length >= 3 && Number.isFinite(a[0]) && Number.isFinite(a[1]) && Number.isFinite(a[2])
    if (!ok && !followA) return
    if (ok && followA && followA.x === a[0] && followA.y === a[1] && followA.z === a[2]) return
    followA = ok ? new THREE.Vector3(a[0], a[1], a[2]) : null
    anchoredDirty.links = anchoredDirty.sel = anchoredDirty.cov = anchoredDirty.shell = anchoredDirty.bm = true
  }
  // 线段 ab 到锚点的最近距离²
  function segDist2A(a, b) {
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z
    const L2 = abx * abx + aby * aby + abz * abz
    let u = L2 > 0 ? ((followA.x - a.x) * abx + (followA.y - a.y) * aby + (followA.z - a.z) * abz) / L2 : 0
    u = u < 0 ? 0 : (u > 1 ? 1 : u)
    const dx = a.x + u * abx - followA.x, dy = a.y + u * aby - followA.y, dz = a.z + u * abz - followA.z
    return dx * dx + dy * dy + dz * dz
  }
  // 两点线（视线 / 视轴 / 射线）：端点就是主星的钉到锚点（就地改）
  function snapEndsA(a, b) {
    if (a.distanceToSquared(followA) <= FOLLOW_SNAP_RAY2) a.copy(followA)
    if (b.distanceToSquared(followA) <= FOLLOW_SNAP_RAY2) b.copy(followA)
  }
  // 近场普通线：按来源收（'sel' 可见性视线 / 'cov' GRD 天线视轴 / 'shell' 对星射线），合成一份交叉加层
  // near：Map('色|宽|透明度' → { color, width, opacity, s: 相对锚点的线段对收集器 })
  const nearLineSrc = new Map()
  function nearBucket(near, color, width, opacity) {
    const k = color + '|' + width + '|' + opacity
    let b = near.get(k)
    if (!b) {
      const s = createSink(256), A = followA
      b = { color, width, opacity, s, rel: { push6: (x, y, z, u, v, w) => s.push6(x - A.x, y - A.y, z - A.z, u - A.x, v - A.y, w - A.z) } }
      near.set(k, b)
    }
    return b.rel
  }
  function putNearLines(key, near) {
    const list = []
    if (near) for (const b of near.values()) if (b.s.n) list.push({ segs: b.s.a.slice(0, b.s.n), color: b.color, width: b.width, opacity: b.opacity })
    if (list.length) nearLineSrc.set(key, list)
    else if (!nearLineSrc.delete(key)) return
    pushNearLines()
  }
  function pushNearLines() {
    if (!overlay || !overlay.setNearLines) return
    const all = []
    for (const l of nearLineSrc.values()) for (const x of l) all.push(x)
    overlay.setNearLines(all.length ? all : null)
  }
  // 近场链路（整跳，见上）：一个 Group，场景单位、相对锚点；归本场景所有（换下来的在这里释放）
  let nearLinkGroup = null
  function putNearLinks(g) {
    const old = nearLinkGroup
    nearLinkGroup = g || null
    if (old === nearLinkGroup) return
    if (overlay && overlay.setNearLinks) overlay.setNearLinks(nearLinkGroup)
    if (old) old.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { lineMats.delete(o.material); retireMat(o.material) } })
  }
  // 链路整跳能不能交局部那一趟：要在跟随、且叠加层接得住（没有局部那一趟就照旧全在地球这一趟画）
  const nearLinksOk = () => !!(followA && overlay && overlay.setNearLinks)
  renderer.domElement.addEventListener('wheel', (e) => {
    e.preventDefault()
    if (followDriver) { if (followDriver.onWheel) followDriver.onWheel(e); return }   // 跟随时滚轮改局部相机距离
    const t1 = stepZoomT(distToT(zoomTarget), wheelNotches(e), wheelPct, TMAX)
    zoomTarget = Math.max(controls.minDistance, Math.min(controls.maxDistance, tToDist(t1)))
    reportZoom()
  }, { passive: false })
  // 按需出帧：按下 / 松开 / 按着拖动都置脏（工具态拖波束、拖标记等由页面回调再推几何，那条路走接口置脏；这里兜指针本身）。
  // 跟随时滚轮交给驱动（局部相机）：这一下置脏，之后的缩放缓动由叠加层 busy() 报（modelLayer 的 zoomBusy）
  renderer.domElement.addEventListener('wheel', invalidate, { passive: true })
  renderer.domElement.addEventListener('pointerdown', invalidate)
  renderer.domElement.addEventListener('pointerup', invalidate)
  renderer.domElement.addEventListener('pointermove', (e) => { if (e.buttons) invalidate() })

  let curW = w, curH = h

  // ---- 粗线（Line2/LineSegments2）：线宽以像素为单位、与 DPR 无关，高分辨率下也清晰不变细 ----
  const lineMats = new Set()
  function regMat(m) { m.resolution.set(curW, curH); lineMats.add(m); return m }
  // depthTest 开（被地球背面遮挡）、depthWrite 关（线之间不写深度 -> 不互相 z-fighting，靠 renderOrder 分层）
  function fatSegments(flat, color, width, opacity, order) {
    const g = new LineSegmentsGeometry(); g.setPositions(flat)
    const m = regMat(new LineMaterial({ color, linewidth: width, transparent: true, opacity, worldUnits: false, depthWrite: false }))
    const o = new LineSegments2(g, m); o.renderOrder = order || 0; return o
  }
  // 覆盖场等值线：逐组显式给的透明度(grp.opacity)优先，其次本层自带的(L.lineAlpha：GRD 每层是自己那根天线的设置)，
  // 再次整场设置(o.lineAlpha)，都没有才回落 0.95。
  // ★ 打 userData.covLine 标记 —— setCoverageLineAlpha 靠它认人。同一个 covFieldGroup 里还挂着
  //   天线视轴(covRayGroup，自有 rayOpacity)与峰值点十字，都是 LineMaterial，按材质类型一刀切会把它们一起调暗。
  // 对地(buildDeco) / 对星(buildShellDeco) 同一口径，改这里两边一起变。
  // 每档线型（SATSOFT Line Style）：dashed LineMaterial + computeLineDistances（不算线上距离就不显示虚线）。
  // 花样按线宽等比放大，与 2D 的 DASH_PX 同一比例。
  const COV_DASH = { dash: [0.006, 0.004], dashdot: [0.008, 0.003] }
  // 线宽 / 线型套到一条等值线上（建线 covContourLine 与热路径 restyleCoverageLines 共用）：虚线要 USE_DASH 宏 + 线上距离，
  // 切回实线去掉宏、dashed=false（材质 needsUpdate 才重编译）。线上距离算过一次记在 userData 上不重算。
  function applyCovLineStyle(ln, width, dash) {
    const m = ln.material, w0 = width || 1.2
    m.linewidth = w0
    const d = COV_DASH[dash]
    const had = !!(m.defines && m.defines.USE_DASH !== undefined)
    if (d) {
      const w = Math.max(0.6, w0) / 1.2
      m.dashed = true; m.dashSize = d[0] * w; m.gapSize = d[1] * w
      if (!had) { m.defines = { ...(m.defines || {}), USE_DASH: '' }; m.needsUpdate = true }
      if (!ln.userData.distDone) { ln.computeLineDistances(); ln.userData.distDone = true }
    } else if (had) {
      const df = { ...m.defines }; delete df.USE_DASH; m.defines = df; m.dashed = false; m.needsUpdate = true
    }
  }
  function covContourLine(flat, grp, o, L) {
    const la = (L && L.lineAlpha != null) ? L.lineAlpha : ((o && o.lineAlpha != null) ? o.lineAlpha : 0.95)
    // Keep the dash phase continuous along each projected arc, including
    // four-part dash-dot patterns. Separate visibility arcs have independent starts.
    if (L?.angleContour && DASH_SPEC[grp.dash]) {
      const sink = createSink(), pattern = DASH_SPEC[grp.dash]
      let points = [], length = 0
      const flush = () => {
        if (length > 0) {
          const period = pattern.reduce((a, b) => a + b, 0)
          const scale = Math.min(Math.max(0.6, grp.width) / 1.2, length / (12 * period))
          pushDashed(sink, points, pattern.map(v => v * scale))
        }
        points = []; length = 0
      }
      for (let i = 0; i < flat.length; i += 6) {
        const a = new THREE.Vector3().fromArray(flat, i), b = new THREE.Vector3().fromArray(flat, i + 3)
        if (points.length && !points[points.length - 1].equals(a)) flush()
        if (!points.length) points.push(a)
        points.push(b); length += a.distanceTo(b)
      }
      flush()
      return fatSegments(sink.view(), grp.color, grp.width, la, 6)
    }
    const ln = fatSegments(flat, grp.color != null ? grp.color : 0xffffff, grp.width || 1.2, grp.opacity != null ? grp.opacity : la, 6)
    ln.userData.covLine = true
    if (grp.idx != null) ln.userData.lvIdx = grp.idx   // 档下标（cfg.levels）：restyleCoverageLines 按它认档
    applyCovLineStyle(ln, grp.width, grp.dash)
    return ln
  }
  // 坐标轴图层（参考系轴 + 聚焦卫星 RIC 三轴）：线借本场景的粗线（线宽 / 分辨率随 lineMats 一起维护），字标逐帧定尺见 loop
  const axesLayer = createAxesLayer({ scene, fatSegments, lineMats, occluded: (P) => occludedByGlobe(P) })
  function fatStrip(vecs, color, width, opacity, order) {
    const flat = []; for (const v of vecs) { flat.push(v.x, v.y, v.z) }
    const g = new LineGeometry(); g.setPositions(flat)
    const m = regMat(new LineMaterial({ color, linewidth: width, transparent: true, opacity, worldUnits: false, depthWrite: false }))
    const o = new Line2(g, m); o.renderOrder = order || 0; return o
  }

  // 创建时直接按画质档的精度建：原来恒以 10m 建、再由 setMapDetail 异步换成 50m —— 进 3D 页白建一遍 10m 陆地网格
  // （老机约 1.3 s、峰值多三四百 MB）。那一档还没载进来（50m 是懒加载的独立 chunk）：陆地 / 边界线 / 国名先不建、也不出帧
  // （basemapPending，画布先清成背景色），载进来后由 rebuildBasemap 一次建成终态（见构造末尾）—— 与原来换档那一趟同一个函数
  const wantDetail0 = quality.mapDetail || '10m'
  let mapDetail0 = wantDetail0
  let basemapPending = !hasDetail(wantDetail0)
  let features = basemapPending ? [] : resolvedFeatures(mapDetail0)
  let mapThin = quality.mapThin != null ? quality.mapThin : 0.025
  let curLines = null           // 解算出的五组线缓存（换视角/换精度档时作废）
  let dashRefWpp = 0            // 上次建虚线时用的「每像素多少世界单位」，变化超过一档才重建
  // 海洋：纯色球（半径 0.998，留足与陆地细分塌陷下限 ~0.9995 的间隙，标准深度下不 z-fighting）
  // 海洋球：保留几何/材质引用，供 setOceanColor 改色、setSphereDetail 改细分段数
  const oceanMat = new THREE.MeshBasicMaterial({ color: OCEAN })
  let oceanMesh = new THREE.Mesh(new THREE.SphereGeometry(0.998, sphereSeg0, sphereSeg0), oceanMat)
  scene.add(oceanMesh)
  // 陆地：矢量三角网填色（零虚化，替代原 8192 纹理）。保留引用供 setMapDetail 重建。
  let landMesh = buildLandMesh(features)
  scene.add(landMesh)
  // 影像底图：整幅等经纬贴图，开启后【顶替】上面这两层（海色球 + 陆地三角网），边界线/地名/覆盖场照旧叠其上。
  // 与海洋球同半径 0.998、同细分段数 —— 两者互斥显示，几何一致才不会在切换时看出位移。
  // 贴图取向：图左=180°W、图上=90°N，与 SphereGeometry 的 uv 天然对齐，不需旋转（详见 viz/imagery.js）。
  let imageryMesh = null, imageryMat = null, imageryOn = false, imageryBright = 1
  // ── 影像瓦片档 ────────────────────────────────────────────────────────────
  // 整幅档是「一张贴图铺满整球」，受 GPU 纹理上限约束封死在 16384×8192 = 2.45 km/px；
  // 瓦片档按相机距离选级，近景达到离线金字塔最深级的分辨率。
  //
  // ★ 一片＝一个 SphereGeometry 扇区：three 的 phiStart/phiLength/thetaStart/thetaLength 正好是
  //   经度起止与极角起止，且分块几何的 uv 天然铺满 0–1 —— 不需要手搓顶点，也不需要改取向约定。
  //     phi   = (lon + 180)·π/180     （与 vecToLatLon 的 atan2(z,−x) 互逆）
  //     theta = (90 − lat)·π/180
  let imgSet = null, imgMaxZ = 7, imgBaseZ = 2
  let tileGroup = null                  // 细节层：随相机变化增删
  let baseGroup = null                  // 底层：L2 整层常驻，保证任何时刻都没有洞
  const tileMeshes = new Map()          // 'z/r/c' -> Mesh（细节层）
  const tileTexes = new Map()           // 'z/r/c' -> THREE.Texture（LRU，避免 pan 回头时重传显存）
  const TILE_BUDGET = 160
  const TEX_LIMIT = 200
  const TILE_ADD_PER_FRAME = 4
  const baseCount = Math.ceil(180 / tileSpan(imgBaseZ)) * Math.ceil(360 / tileSpan(imgBaseZ))
  const planImagery = createImageryPlanner()
  let lastPlan = null, pendingTiles = false, tileWork = false, retryAt = 0
  function tileReady() {
    if (!imgSet || destroyed) return
    tileWork = true
    invalidate()
  }

  // 瓦片纹理：gutter 靠 offset/repeat 裁掉。uv 0–1 → 纹素 [1, 513]/514，即内容区的两个边缘，
  // 于是 uv=0 处的双线性会把 gutter 那一列（邻片的最后一列）混进来 —— 缝上因此是连续的。
  function tileTexture(key, img, fx = 1, fy = 1) {
    let t = tileTexes.get(key)
    if (t) { tileTexes.delete(key); tileTexes.set(key, t); return t }
    t = new THREE.Texture(img)
    t.colorSpace = THREE.SRGBColorSpace
    // 底层大部分被高清片覆盖，保留三线性过滤。细节层限制斜视采样开销。
    t.anisotropy = key.startsWith(imgBaseZ + '/') ? 1 : Math.min(4, renderer.capabilities.getMaxAnisotropy())
    const g = tileGutter(imgSet), N = tileImgSize(imgSet)
    // 超出世界矩形的那一截补边同时从纹理窗口里剔掉（几何已由 tileClip 裁短，uv 得跟着缩）。
    // v 轴从北边往下量：图像顶行（=北）在 v=1 那一侧，故 offset.y 要从 1 减回去。
    // fx = fy = 1 时与旧值逐项相等：1 − (g + TILE)/N = (N − g − TILE)/N = g/N（N = TILE + 2g）。
    t.offset.set(g / N, 1 - (g + fy * TILE) / N)
    t.repeat.set(fx * TILE / N, fy * TILE / N)
    t.needsUpdate = true
    // 即使底层还不可见也按预算上传，避免最后一块就绪时集中上传整球。
    renderer.initTexture(t)
    tileTexes.set(key, t)
    return t
  }
  function trimTileTextures() {
    // ★ 逐出时【不能】碰到在用的就 break：LRU 头部很容易正好是当前可见的一片，一 break 就
    //   再也逐不动，纹理只增不减 —— 缩放时新片不断分配、旧片不还，显存越涨越紧，驱动开始
    //   同步回收，表现就是「越缩放越卡、卡到一顿一顿」。改成【跳过在用的继续往后扫】。
    if (tileTexes.size > TEX_LIMIT) {
      let over = tileTexes.size - TEX_LIMIT
      for (const k of tileTexes.keys()) {
        if (over <= 0) break
        if (tileMeshes.has(k) || baseGroup?.userData['B' + k]) continue   // 在用的跳过，不是停下
        tileTexes.get(k).dispose(); tileTexes.delete(k); over--
      }
    }
  }

  // 几何缓存：一片的形状只由 (z, row, spanX) 决定 —— 同一行里同宽的列都是同一个曲面片，差一个绕 Y 的旋转。
  // 于是每级每行只造一次几何，列靠 mesh.rotation.y 摆位。换级时原本要现造上百个 SphereGeometry
  // （L4 那档 140 片 × 33×33 顶点），这一步把它降到「每行一次」，是换级卡顿的大头之一。
  // 校验：SphereGeometry 的 x=−cos φ·sin θ、z=sin φ·sin θ，从 φ=0 绕 Y 转 a 后与直接取 φ=a 逐点相同。
  const geoCache = new Map()
  const GEO_LIMIT = 256
  // ★ 缓存键带 spanX：L0/L1 同一行里最后一列被 tileClip 裁短，一行会有两种宽度。
  //   纵向只由 row 决定（同一行的 spanY 相同），不入键。
  function tileGeometry(z, r, spanX, spanY) {
    const k = z + '/' + r + '/' + spanX
    let g = geoCache.get(k)
    if (g) { geoCache.delete(k); geoCache.set(k, g); return g }
    const b = tileBox(z, r, 0)
    // L2–L7 使用相同角距，父子层和相邻块的边界顶点重合，避免非共面三角形
    // 让低分辨率底层在高分辨率片之间穿出。低于 L2 时直接用常驻底层。
    const segX = Math.round(spanX / 0.5625)
    const segY = Math.round(spanY / 0.5625)
    g = new THREE.SphereGeometry(IMAGE_RADIUS, segX, segY,
      0, spanX * Math.PI / 180,
      (90 - b.north) * Math.PI / 180, spanY * Math.PI / 180)
    // SphereGeometry 默认在极点把 U 偏移半个网格，分片纹理不能越出自身边界。
    const uv = g.attributes.uv
    for (let i = 0; i < uv.count; i++) uv.setX(i, Math.max(0, Math.min(1, uv.getX(i))))
    geoCache.set(k, g)
    while (geoCache.size > GEO_LIMIT) { const kk = geoCache.keys().next().value; geoCache.get(kk).dispose(); geoCache.delete(kk) }
    return g
  }

  function makeTileMesh(z, r, c, img) {
    const q = tileClip(z, r, c)
    if (!q) return null                       // 整片都在世界矩形之外：不建
    const mat = new THREE.MeshBasicMaterial({ map: tileTexture(z + '/' + r + '/' + c, img, q.fx, q.fy) })
    mat.color.setScalar(imageryBright)
    const m = new THREE.Mesh(tileGeometry(z, r, q.spanX, q.spanY), mat)
    // 只有完整底球写深度。斜视时随坡度增大的多边形偏移会遮掉球面上的分带填充。
    // 不透明细节组在底球之后、其它图层之前按级别着色，球背由 FrontSide 剔除。
    if (z > imgBaseZ) {
      mat.depthTest = false
      mat.depthWrite = false
      m.renderOrder = z
    }
    m.userData = { z, r, c, key: z + '/' + r + '/' + c }
    m.rotation.y = (q.west + 180) * Math.PI / 180   // 列靠旋转摆位，几何本身按 φ=0 造好后共用
    return m
  }

  function dropTileMesh(key) {
    const m = tileMeshes.get(key)
    if (!m) return
    // ★ 只 dispose 材质：几何归 geoCache 管（同级同行的片共用一份），纹理归 tileTexes 管。
    //   这里若顺手 dispose 几何，会把还在被其它列使用的那一份销毁 —— 症状是同一行里零星几片变空白。
    tileGroup.remove(m); m.material.dispose()
    tileMeshes.delete(key)
  }

  // 每帧调用（可见瓦片未变时早退，正常帧几乎零开销）。
  let tileCostMs = 0                    // 上一次真干活那帧的耗时（诊断用，见 imageryStats）
  function updateImageryTiles(moving = false) {
    if (!imgSet || !imageryOn || !tileGroup) return
    const _t0 = performance.now()
    try { updateImageryTilesInner(moving) } finally { const d = performance.now() - _t0; if (d > 0.2) tileCostMs = d }
  }
  // 覆盖填充的视区几何。影像瓦片只共用设备像素尺度，裁剪改用 imageryPlan 的视锥。
  //   degPerPx = 每个【设备像素】的角分辨率。相机到最近地表 D−1，视野高 2(D−1)tan(fov/2)，
  //     1 个世界单位 = 1 个地球半径 = 1 弧度 = 57.2958°。传 CSS 像素会在高 DPR 屏上永远低选一级。
  //   (cLon,cLat) = 视轴与球面交点；alpha = 可见球冠半角(°) = 地平圈与视锥张角取小的那个，留 1.25 倍余量；
  //   north/south/dLon/full = 该球冠的经纬度外接框（full ＝ 跨极或整圈可见，此时经度不设限）。
  function viewSpanNow() {
    const D = camera.position.length()
    if (!(D > 1.0000001)) return null
    const hPx = Math.max(1, curH * (renderer.getPixelRatio() || 1))
    const degPerPx = 2 * (D - 1) * Math.tan(camera.fov * Math.PI / 360) / hPx * 180 / Math.PI
    const aspect = Math.max(0.2, curW / Math.max(1, curH))
    const diag = Math.tan(camera.fov * Math.PI / 360) * Math.hypot(1, aspect)
    // 跟随卫星时相机不朝地心（常斜看、看地平线）：「视轴落点 + 视锥张角」那套估算只罩住星下一小块，
    // 地平线方向会缺细节层。改取整个地平圈（相机能看见的球冠全集），片数护栏会自己降级。
    const alpha = (followDriver ? Math.acos(1 / D) : Math.min(Math.acos(1 / D), (D - 1) * diag * 1.25 + 0.02)) * 180 / Math.PI
    const p = camera.position.clone().normalize()
    const cLat = 90 - Math.acos(Math.max(-1, Math.min(1, p.y))) * 180 / Math.PI
    let cLon = Math.atan2(p.z, -p.x) * 180 / Math.PI - 180
    cLon = ((cLon % 360) + 540) % 360 - 180
    const north = Math.min(90, cLat + alpha), south = Math.max(-90, cLat - alpha)
    // 经度半宽：球面帽在纬度 φ 上的经度张角。跨极时退化为整圈。
    const cosF = Math.cos(Math.max(Math.abs(north), Math.abs(south)) * Math.PI / 180)
    const full = north >= 90 || south <= -90 || cosF <= 1e-6 || Math.sin(alpha * Math.PI / 180) >= cosF
    const dLon = full ? 180 : Math.asin(Math.min(1, Math.sin(alpha * Math.PI / 180) / cosF)) * 180 / Math.PI
    return { D, degPerPx, cLon, cLat, alpha, north, south, dLon, full }
  }
  function updateImageryTilesInner(moving) {
    const height = Math.max(1, curH * renderer.getPixelRatio())
    const distance = camera.position.length()
    if (!(distance > 1)) return
    const scale = 2 / camera.projectionMatrix.elements[5] / height * 180 / Math.PI
    const z = pickZoom((distance - 1) * scale, imgMaxZ)
    // 快速滚轮跨级时，中途层还没解码就会被替换。只复用已有纹理，进入目标级立即恢复取片。
    const crossing = moving && !followDriver && Math.abs(distance - zoomTarget) > (distance - 1) * 0.1 &&
      pickZoom((zoomTarget - 1) * scale, imgMaxZ) !== z
    const plan = planImagery(camera, height, z, TILE_BUDGET)
    const start = performance.now()
    if (plan === lastPlan && !tileWork && start < retryAt) return
    const viewChanged = lastPlan && plan !== lastPlan
    if (plan !== lastPlan) {
      for (const m of baseGroup.children) m.visible = plan.base.has(m.userData.key)
      lastPlan = plan
    }
    tileWork = pendingTiles = false
    retryAt = Infinity
    // 请求和上传分开计数。图片还在解码时由到货通知唤醒，只有积压的上传才需要连续出帧。
    // 程序控制的匀速自转不触发拖动事件，每帧只补一个新块，避免成批上传造成周期性抖动。
    const maxUploads = moving ? 2 : viewChanged ? 1 : TILE_ADD_PER_FRAME
    const maxMs = moving ? 2 : 5
    let uploads = 0, added = 0
    function acquire(key, z, r, c) {
      const cached = tileTexes.get(key)
      if (crossing && !cached && z > imgBaseZ) {
        tileWork = pendingTiles = true
        return null
      }
      const img = cached?.image || getTile(imgSet, z, r, c, tileReady)
      if (!img) {
        if (isMissing(imgSet, z, r, c)) retryAt = Math.min(retryAt, start + MISS_TTL)
        else pendingTiles = true
        return null
      }
      if (added >= 16 || (!cached && (uploads >= maxUploads || (uploads && performance.now() - start >= maxMs)))) {
        tileWork = pendingTiles = true
        return null
      }
      if (!cached) uploads++
      added++
      return img
    }

    if (baseGroup.children.length < baseCount) {
      const nr = Math.ceil(180 / tileSpan(imgBaseZ)), nc = Math.ceil(360 / tileSpan(imgBaseZ))
      for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
        const key = imgBaseZ + '/' + r + '/' + c
        if (baseGroup.userData['B' + key]) continue
        const img = acquire(key, imgBaseZ, r, c)
        if (!img) continue
        const m = makeTileMesh(imgBaseZ, r, c, img)
        if (!m) continue
        m.visible = plan.base.has(key)
        baseGroup.add(m); baseGroup.userData['B' + key] = m
      }
      applyBaseLayers()
      if (baseGroup.children.length < baseCount) return
    }

    const want = plan.detail
    const missing = new Set(), ancestors = new Set()
    for (const [key, t] of want) {
      if (tileMeshes.has(key)) continue
      const img = acquire(key, t.z, t.r, t.c)
      if (!img) {
        missing.add(key)
        for (let z = t.z - 1; z > imgBaseZ; z--) {
          const d = t.z - z
          ancestors.add(z + '/' + (t.r >> d) + '/' + (t.c >> d))
        }
        continue
      }
      const m = makeTileMesh(t.z, t.r, t.c, img)
      if (!m) continue
      tileGroup.add(m); tileMeshes.set(key, m)
    }
    // 逐块交接。旧片仅在和缺口有父子关系时保留，连续缩放也不积攒整套过时层级。
    let spare = TEX_LIMIT - baseCount - want.size
    for (const [key, m] of tileMeshes) {
      if (want.has(key)) continue
      const { z, r, c } = m.userData
      let keep = ancestors.has(key)
      for (let p = z - 1; !keep && missing.size && p > imgBaseZ; p--) {
        keep = missing.has(p + '/' + (r >> (z - p)) + '/' + (c >> (z - p)))
      }
      if (!keep || spare-- <= 0) dropTileMesh(key)
    }
    trimTileTextures()
  }
  function clearImageryTiles() {
    for (const key of [...tileMeshes.keys()]) dropTileMesh(key)
    if (baseGroup) {
      // 同 dropTileMesh：几何是 geoCache 的共享件，这里只还材质
      for (const m of [...baseGroup.children]) { baseGroup.remove(m); m.material.dispose() }
      baseGroup.userData = {}
    }
    for (const t of tileTexes.values()) t.dispose()
    tileTexes.clear()
    for (const g of geoCache.values()) g.dispose()
    geoCache.clear()
    pendingTiles = tileWork = false; lastPlan = null; retryAt = 0
  }
  // 注记套边：颜色与粗细都按【当前底色】现算（见 ../labelHalo.js）。陆上的注记按陆地基调、
  // 大洋名按海色；开了真彩影像则一律退回恒定近黑（影像深浅混杂，按单一底色算不成立）。
  const landBg = () => { const sc = getLandPalette().scheme; return sc === 'morandi' ? '#8fa89b' : sc }
  const curHalo = () => (imageryOn ? IMAGERY_HALO : haloColor(landBg()))
  const curHaloK = () => (imageryOn ? IMAGERY_SCALE : haloScale(landBg()))
  const seaBg = () => '#' + oceanMat.color.getHexString()
  const oceanHalo = () => (imageryOn ? IMAGERY_HALO : haloColor(seaBg()))
  const oceanHaloK = () => (imageryOn ? IMAGERY_SCALE : haloScale(seaBg()))
  // 已烘进纹理的那一套的签名：底色换档时靠它判「要不要整份重烘」
  const haloKey = () => curHalo() + '|' + curHaloK().toFixed(3) + '|' + oceanHalo() + '|' + oceanHaloK().toFixed(3)
  let haloNow = ''
  let sphereSegCur = sphereSeg0        // 当前海洋球/影像球细分段数（setSphereDetail 会改，影像球须跟着走）

  // 矢量边界线 + 矢量经纬网：粗线，放大/高分辨率下都锐利清晰。
  // 渲染序高于覆盖填充(5)+各类数据线(等值线/波束线/仰角线/轨迹线，统一 6)、低于点/标注：
  // 地理骨架贯穿覆盖区之上 → 覆盖与底图融为一体（平级），不再像贴纸浮在地图上面。depthWrite=false，纯绘制顺序。
  // 经纬网：与五类边界线同样是「一条可改样式、可关掉」的线，样式收在 borderCfg 的 grid* 里。
  // 间隔变了要重建几何（点是按间隔生成的），颜色/线宽/透明度/显隐直接改材质。
  let graticule = null, gridStepDrawn = 0
  // 球面全局构建几何，自动档最小 1°。
  const globeGridStep = wpp => Math.max(1, gridSpacing(borderCfg.gridStep, Math.PI / (180 * wpp)))
  function gridPos(wpp) {
    const px = DASH_PX[borderCfg.gridDash || 'solid']
    const pat = px ? px.map((v) => v * wpp) : null
    const sink = createSink()
    gridStepDrawn = globeGridStep(wpp)
    for (const line of graticuleLines(gridStepDrawn)) { if (pat) pushDashed(sink, line, pat); else pushStripSegs(sink, line) }
    return sink.view()
  }
  function buildGrid() {
    disposeFatLine(graticule)
    graticule = fatSegments(gridPos(worldPerPx()), borderCfg.gridColor, borderCfg.gridWidth, borderCfg.gridOpacity, ORDER.grid)
    graticule.visible = borderCfg.gridOn !== false
    scene.add(graticule)
  }
  // 五类边界线：coast / admin0 / indefinite / loc / claim，各自独立的颜色/线宽/透明度/线型。
  // 保留对象引用，供 setBorderStyle 运行时改样式；换精度档 / 换视角 / 改缩放档位时按需重建。
  const borderCfg = { ...BORDER_DEF }
  const borderLines = {}     // cls → LineSegments2（首次构建在 offPov 之后 —— classPos 依赖的几个 const 还没初始化）


  // ★ 地名懒烘：国名 / 水域名 / 岛链名三组只在【要显示】时才把字烘进画布纹理。出厂地名关着，原来启动时照样烘 600 多张、
  //   换底色 / 换精度档再整份重烘两三轮。关着时的重建只记一笔欠账（lazy*，连同那一刻的套边色 —— 套边是烘进纹理的，
  //   按欠账里的那一份烘，与当场烘出来的逐像素相同），显示时补烘。字号 / 颜色 / 字重 / 逐条显隐在补烘时按当前设置套上，
  //   它们一改本来就会触发重建或就地改材质，终态与当场烘的一致。
  // 国名：中、英两套（按需切换显隐），初始全隐
  let labelsZh = new THREE.Group(), labelsEn = new THREE.Group()
  labelsZh.visible = false; labelsEn.visible = false
  scene.add(labelsZh); scene.add(labelsEn)
  let lazyCountry = { halo: curHalo(), haloK: curHaloK() }
  // 水域注记：大洋 / 海域两档，各自中、英两套。档位与国名【分开】——用户可以只要洋名不要国名。
  // waterOff = { id: true } 逐条关掉的那些：它决定造哪几个精灵，故改它要整份重建这四组。
  let waterOff = {}
  let oceanZh = new THREE.Group(), oceanEn = new THREE.Group(), seaZh = new THREE.Group(), seaEn = new THREE.Group()
  for (const g of [oceanZh, oceanEn, seaZh, seaEn]) { g.visible = false; scene.add(g) }
  let lazyWater = { halo: oceanHalo(), haloK: oceanHaloK() }
  let waterMode = { ocean: 'off', sea: 'off' }
  // 岛链参考线：一条 LineSegments2（三条链共用一份几何）+ 一组名字精灵。默认整层不画。
  const chainCfg = { on: false, ...CHAIN_DEF }
  let chainOff = {}, chainLine = null, chainLabels = null, lazyChain = null
  haloNow = haloKey()
  function setLabelMode(mode) {   // 'zh' | 'en' | 'off'
    if ((mode === 'zh' || mode === 'en') && !basemapPending) { const L = lazyCountry; if (L) bakeCountryLabels(L.halo, L.haloK) }   // 底图档未到时由 rebuildBasemap 按档位烘
    labelsZh.visible = mode === 'zh'
    labelsEn.visible = mode === 'en'
  }
  const waterShown = () => waterMode.ocean === 'zh' || waterMode.ocean === 'en' || waterMode.sea === 'zh' || waterMode.sea === 'en'
  function applyWaterMode() {
    oceanZh.visible = waterMode.ocean === 'zh'; oceanEn.visible = waterMode.ocean === 'en'
    seaZh.visible = waterMode.sea === 'zh'; seaEn.visible = waterMode.sea === 'en'
  }
  // 水域注记档位：{ ocean, sea } 各自 'zh' | 'en' | 'off'（只给一个就只改那一个）
  function setWaterMode(m) {
    if (!m) return
    if (m.ocean != null) waterMode.ocean = m.ocean; if (m.sea != null) waterMode.sea = m.sea
    if (lazyWater && waterShown()) bakeWaterLabels(lazyWater.halo, lazyWater.haloK)   // 末尾自带 applyWaterMode
    else applyWaterMode()
  }
  // 水域注记逐条显隐：改的是「造不造这个精灵」，故整份重建（77 条，代价与一次换语言相当）
  function setWaterOff(o) { waterOff = { ...(o || {}) }; rebuildWaterLabels() }
  // 地名字号缩放：国家名(cf) 与 省名(pf) 与 地级市名(cityf) 与 大洋名(of) 与 海域名(sf) 分开
  let nameScaleC = 1, nameScaleP = 1, nameScaleCity = 1, nameScaleO = 1, nameScaleS = 1
  function applyNameScale(group, f) { if (group) group.traverse((c) => { if (c._base) c.scale.copy(c._base).multiplyScalar(f) }) }
  function setNameScale(cf, pf, cityf, of, sf) {
    nameScaleC = cf || 1; nameScaleP = pf != null ? pf : nameScaleC
    if (cityf != null) nameScaleCity = cityf
    if (of != null) nameScaleO = of
    if (sf != null) nameScaleS = sf
    applyNameScale(labelsZh, nameScaleC); applyNameScale(labelsEn, nameScaleC)
    applyNameScale(oceanZh, nameScaleO); applyNameScale(oceanEn, nameScaleO)
    applyNameScale(seaZh, nameScaleS); applyNameScale(seaEn, nameScaleS)
    applyNameScale(provinceLabels, nameScaleP)
    applyNameScale(cityLabels, nameScaleCity)
  }
  // 地名颜色/透明度：五档各自分开。字面已烘白 → 改 SpriteMaterial.color 即着色，opacity 控整体淡入淡出。
  // 省名标签懒加载，故同时存进 labelCfg，setProvinces 创建时套用。
  const labelCfg = {
    countryColor: '#eef2f6', countryOpacity: 1, provColor: '#ffe6a8', provOpacity: 1, cityColor: '#cdd6e0', cityOpacity: 1,
    oceanColor: '#96c3e6', oceanOpacity: 1, seaColor: '#86b0d4', seaOpacity: 1,
    countryBold: false, provBold: false, cityBold: false, oceanBold: false, seaBold: false   // 五档字重：烘进纹理，改了整组重建
  }
  function applyLabelStyle(group, color, opacity) {
    if (!group) return
    group.traverse((c) => { if (c.isSprite && c.material) { if (color != null) c.material.color.set(color); if (opacity != null) { c._baseOpacity = opacity; c.material.opacity = opacity } } })
  }
  function applyWaterStyle() {
    applyLabelStyle(oceanZh, labelCfg.oceanColor, labelCfg.oceanOpacity); applyLabelStyle(oceanEn, labelCfg.oceanColor, labelCfg.oceanOpacity)
    applyLabelStyle(seaZh, labelCfg.seaColor, labelCfg.seaOpacity); applyLabelStyle(seaEn, labelCfg.seaColor, labelCfg.seaOpacity)
  }
  function setLabelStyle(s) {
    if (!s) return
    // 字重是烘进纹理的（同套边色）：变了只能整组重建；颜色 / 透明度就地改材质。各重建函数会把当前
    // 字号 / 颜色 / 透明度 / 档位原样套回去，故改完 labelCfg 直接重建即可
    const flip = (k) => s[k] != null && !!s[k] !== !!labelCfg[k]
    const reC = flip('countryBold'), reP = flip('provBold'), reCity = flip('cityBold'), reW = flip('oceanBold') || flip('seaBold')
    Object.assign(labelCfg, s)
    if (reC) rebuildCountryLabels()
    else if (s.countryColor != null || s.countryOpacity != null) { applyLabelStyle(labelsZh, s.countryColor, s.countryOpacity); applyLabelStyle(labelsEn, s.countryColor, s.countryOpacity) }
    if (reP && lastProvData) setProvinces(lastProvData)
    else if (s.provColor != null || s.provOpacity != null) applyLabelStyle(provinceLabels, s.provColor, s.provOpacity)
    if (reCity && lastCityData) setCities(lastCityData)
    else if (s.cityColor != null || s.cityOpacity != null) applyLabelStyle(cityLabels, s.cityColor, s.cityOpacity)
    if (reW) rebuildWaterLabels()
    else if (s.oceanColor != null || s.oceanOpacity != null || s.seaColor != null || s.seaOpacity != null) applyWaterStyle()
  }
  // 大海颜色（限蓝色系）：直接改海洋球材质色
  function setOceanColor(c) { if (c) { oceanMat.color.set(c); refreshHalo() } }
  // 底图三层的互斥可见性。★ 陆地网格在 rebuildBasemap / setLandColors 里是「整份重建」的，
  // 新建出来的 mesh 恒 visible=true，故那两处末尾都必须回头调这里，否则一改配色/换精度档，
  // 矢量陆地就从影像底下钻出来盖住影像。
  function applyBaseLayers() {
    // 低级底球未就绪或离线包缺失时，保留矢量球面，避免首帧黑球。
    const ready = baseGroup && baseGroup.children.length === baseCount
    const on = imageryOn && (!!imageryMesh || (!!imgSet && ready))
    oceanMesh.visible = !on
    landMesh.visible = !on
    if (imageryMesh) imageryMesh.visible = on && !imgSet
    if (baseGroup) baseGroup.visible = on && !!imgSet
    if (tileGroup) tileGroup.visible = on && !!imgSet
  }
  // 影像底图。img=已解码的整幅等经纬 HTMLImageElement（见 viz/imagery.js），传 null 即卸载；
  // bright=亮度乘子：MeshBasicMaterial 的 color 对纹理是逐通道乘法，压暗是为了让叠在上面的
  // 边界线看得清 —— 满亮度的真彩影像会把冷蓝灰那族地物线整个吃掉（见 map-line-visual-hierarchy 的口径）。
  function setImagery(o) {
    if (!o) return
    if (o.bright != null) {
      imageryBright = Math.max(0.05, Math.min(2, Number(o.bright) || 1))
      if (imageryMat) imageryMat.color.setScalar(imageryBright)
      for (const m of tileMeshes.values()) m.material.color.setScalar(imageryBright)
      if (baseGroup) for (const m of baseGroup.children) m.material.color.setScalar(imageryBright)
    }
    if (o.maxZ != null && Number.isFinite(o.maxZ)) imgMaxZ = Math.max(0, Math.min(11, o.maxZ | 0))   // 上限 11：GIBS 的 31.25m 矩阵集到 L11（30.6 m/px），是其真彩天花板
    // 瓦片档：set 非空即接管，整幅档那张贴图连同它的显存一起放掉（两档不并存，省的就是那 716 MB）
    if (o.set !== undefined) {
      const next = o.set || null
      if (next !== imgSet) {
        clearImageryTiles()
        imgSet = next
        if (imgSet) {
          if (!baseGroup) { baseGroup = new THREE.Group(); baseGroup.userData = {}; baseGroup.renderOrder = -2; scene.add(baseGroup) }
          if (!tileGroup) { tileGroup = new THREE.Group(); tileGroup.renderOrder = -1; scene.add(tileGroup) }
          if (imageryMesh) {   // 换到瓦片档：整幅那张立刻释放，别两份显存并存
            scene.remove(imageryMesh); imageryMesh.geometry.dispose()
            if (imageryMat.map) imageryMat.map.dispose()
            imageryMat.dispose(); imageryMesh = null; imageryMat = null
          }
          warmTiles(imgSet, imgBaseZ, tileReady)
        }
      }
    }
    if (o.img !== undefined) {
      // 换源/卸载：旧纹理连同显存一起放掉，不 dispose 会累积。
      // 显存账：RGBA8 每像素 4 字节，含 mipmap 再 ×1.33 —— 8192×4096 ≈ 179 MB、16384×8192 ≈ 716 MB。
      // 16K 那一档确实重，故 8K 作为低配选项保留在源清单里，不是冗余。
      if (imageryMesh) {
        scene.remove(imageryMesh); imageryMesh.geometry.dispose()
        if (imageryMat.map) imageryMat.map.dispose()
        imageryMat.dispose(); imageryMesh = null; imageryMat = null
      }
      if (o.img) {
        // ★ 超出本机 GPU 纹理上限时先缩：WebGL 对超限纹理【不报错】，而是整颗球变黑 —— 最难查的一种。
        //   16384 是多数机器的 MAX_TEXTURE_SIZE，但集显/老驱动上是 8192，这一步不能省。
        const maxTex = renderer.capabilities.maxTextureSize || 8192
        let src = o.img
        const iw = o.img.naturalWidth || o.img.width, ih = o.img.naturalHeight || o.img.height
        if (iw > maxTex) {
          const w = maxTex, h = Math.max(1, Math.round(maxTex * ih / iw))
          const cv = document.createElement('canvas'); cv.width = w; cv.height = h
          cv.getContext('2d').drawImage(o.img, 0, 0, w, h)
          src = cv
        }
        const tex = new THREE.Texture(src)
        tex.colorSpace = THREE.SRGBColorSpace
        tex.anisotropy = renderer.capabilities.getMaxAnisotropy()   // 临边（视线掠过球面处）压缩极大，各向异性采样是唯一救法
        tex.needsUpdate = true
        imageryMat = new THREE.MeshBasicMaterial({ map: tex })
        imageryMat.color.setScalar(imageryBright)
        imageryMesh = new THREE.Mesh(new THREE.SphereGeometry(0.998, sphereSegCur, sphereSegCur), imageryMat)
        scene.add(imageryMesh)
      }
    }
    if (o.on != null) imageryOn = !!o.on
    refreshHalo()   // 影像开/关＝套边在「随底色」与「恒定近黑」之间切换
    applyBaseLayers()
  }

  // ===================== 显示画质：运行时可热切的项 =====================
  // 渲染分辨率倍率（超采样）：THREE setPixelRatio，封顶 4x、下限 0.25x。
  function setPixelRatio(n) {
    if (!Number.isFinite(n)) return
    pixelRatio = Math.max(0.25, Math.min(n, 4))   // 保留「用户请求值」备查
    if (capture) { capture.prevPR = capPixelRatio(pixelRatio); return }   // 视频出帧中：记下，endCapture 时生效
    renderer.setPixelRatio(capPixelRatio(pixelRatio))   // 实际渲染倍率按物理像素封顶
    if (!shrunk) renderer.setSize(curW, curH, false)    // 重设尺寸使新 DPR 生效；false：不写内联样式，见构造处注释（2D 期间缓冲留 1×1，resume 时按新倍率复原）
    for (const m of lineMats) m.resolution.set(curW, curH)
  }
  // 渲染帧率上限（0=每帧不限；30/60=节流省电）。在 loop 中据此跳帧。
  function setRenderFps(n) { fpsCap = Number.isFinite(n) && n > 0 ? n : 0 }
  // 海洋球细分段数：重建球几何（材质/颜色保留）。
  function setSphereDetail(seg) {
    const s = Math.max(16, Math.min(seg | 0 || 128, 256))
    sphereSegCur = s
    scene.remove(oceanMesh); oceanMesh.geometry.dispose()
    oceanMesh = new THREE.Mesh(new THREE.SphereGeometry(0.998, s, s), oceanMat)
    scene.add(oceanMesh)
    if (imageryMesh) {   // 影像球与海洋球同几何，一起换段数（材质/纹理保留）
      scene.remove(imageryMesh); imageryMesh.geometry.dispose()
      imageryMesh = new THREE.Mesh(new THREE.SphereGeometry(0.998, s, s), imageryMat)
      scene.add(imageryMesh)
    }
    applyBaseLayers()
  }
  // 释放一条粗线（LineSegments2）：移出场景 + 注销线材质 + dispose
  function disposeFatLine(o) {
    if (!o) return
    scene.remove(o)
    if (o.geometry) o.geometry.dispose()
    if (o.material) { lineMats.delete(o.material); o.material.dispose() }
  }
  // 底图精细化：'10m'(精细) / '50m'(粗)。换 topojson 源 → 重建陆地网格 + 国界/海岸线。
  // 50m 数据按需懒加载（避免拖慢首屏）。thin=边界抽稀阈值（度）。
  // 当前分辨率下「1 屏幕像素 ≈ 多少个地球半径」：透视投影下距相机 d 处 1 px 的世界长度
  // = 2 d tan(fov/2) / 高度像素。取球面近侧 d = 相机距地心 − 1。虚线周期与淡出档位都按它反推。
  function worldPerPx() {
    const d = Math.max(0.05, camera.position.length() - 1)
    return 2 * d * Math.tan(camera.fov * Math.PI / 360) / Math.max(1, curH)
  }
  const degPerPx = () => worldPerPx() * 180 / Math.PI
  const linesNow = () => (curLines || (curLines = resolvedLines(mapDetail0)))

  // 一类边界线的线段坐标：solid 直接连、其余按屏幕像素图案切虚线（先补密大圆，否则长弦会沉进地球）
  const BORDER_LIFT = 1.0004
  const _bp = []
  function classPos(cls, polys, wpp) {
    const kind = borderCfg[CFG_KEY[cls] + 'Dash'] || 'solid'
    const px = DASH_PX[kind]
    const pat = px ? px.map((v) => v * wpp * (DASH_SCALE[cls] || 1)) : null
    const sink = createSink()
    for (const poly of polys) {
      // ★ 两道加密分工不同，缺一不可：
      //   densifyLonLat 在经纬面里插点 —— 定的是「走向」，与 2D 的直线一致（沿纬线的
      //     边界就该贴着纬线走，大圆会北凸）；110m 档有 42 段沿纬线超 2°，最大偏 1.4 km。
      //   densifyArc 在球面上插点 —— 定的是「不沉球」；对 ≤1° 的段是 no-op。
      const line = densifyLonLat(mapThin > 0 ? decimateRing(poly, mapThin) : poly)
      if (line.length < 2) continue
      _bp.length = 0
      for (const q of line) _bp.push(llaToVec(q[1], q[0], 0).multiplyScalar(BORDER_LIFT))
      const dense = densifyArc(_bp)
      if (pat) pushDashed(sink, dense, pat); else pushStripSegs(sink, dense)
    }
    return sink.view()
  }
  function buildBorderLines() {
    if (basemapPending) return   // 底图档还没到：到了由 rebuildBasemap 建（这时问线会退到 10m 白算一遍）
    const wpp = worldPerPx()
    dashRefWpp = wpp
    const L = linesNow()
    for (const cls of BORDER_CLASSES) {
      disposeFatLine(borderLines[cls])
      const k = CFG_KEY[cls]
      const o = fatSegments(classPos(cls, L[cls], wpp), borderCfg[k + 'Color'], borderCfg[k + 'Width'], borderCfg[k + 'Opacity'], ORDER[cls])
      borderLines[cls] = o
      scene.add(o)
    }
  }
  // 缩放变了 → 只重建虚线类的几何（实线与缩放无关）。周期恒定靠这一步；6% 的死区避免逐帧重算。
  function refreshDashScale() {
    const wpp = worldPerPx()
    if (dashRefWpp > 0 && Math.abs(wpp - dashRefWpp) / dashRefWpp < 0.06) return
    dashRefWpp = wpp
    let L = null   // 有虚线类的边界线才取线（底图档未到时一条都没有，不去问解算器）
    for (const cls of BORDER_CLASSES) {
      const o = borderLines[cls]
      if (!o || !DASH_PX[borderCfg[CFG_KEY[cls] + 'Dash'] || 'solid']) continue
      if (!L) L = linesNow()
      o.geometry.dispose()
      const g = new LineSegmentsGeometry(); g.setPositions(classPos(cls, L[cls], wpp))
      o.geometry = g
    }
    if (graticule && (DASH_PX[borderCfg.gridDash || 'solid'] || gridStepDrawn !== globeGridStep(wpp))) {
      graticule.geometry.dispose()
      const g = new LineSegmentsGeometry(); g.setPositions(gridPos(wpp))
      graticule.geometry = g
    }
    if (chainLine && DASH_PX[chainCfg.dash || 'solid']) {
      chainLine.geometry.dispose()
      const g = new LineSegmentsGeometry(); g.setPositions(chainPos(wpp))
      chainLine.geometry = g
    }
  }
  // ---- 岛链参考线 ----
  // 顶点表已在经纬度平面加密过（见 ../geo/islandChains.js），这里再补一次大圆只是让长弦不沉进地球；
  // 两个视图的走向由那一步加密保证一致，不是靠这里。
  const _cp = []
  function chainPos(wpp) {
    const px = DASH_PX[chainCfg.dash || 'solid']
    const pat = px ? px.map((v) => v * wpp) : null
    const sink = createSink()
    for (const c of chainList(chainOff)) {
      _cp.length = 0
      for (const q of c.pts) _cp.push(llaToVec(q[1], q[0], 0).multiplyScalar(BORDER_LIFT))
      const dense = densifyArc(_cp)
      if (pat) pushDashed(sink, dense, pat); else pushStripSegs(sink, dense)
    }
    return sink.view()
  }
  function buildChainLine() {
    disposeFatLine(chainLine)
    chainLine = fatSegments(chainPos(worldPerPx()), chainCfg.color, chainCfg.width, chainCfg.opacity, CHAIN_ORDER)
    chainLine.visible = !!chainCfg.on
    scene.add(chainLine)
  }
  // 名字：与水域注记同一支画笔（斜体 + 按海色现算的套边），故换底色时跟着 rebuildLabels 一起重烘。
  // 名字不显示（整层关 / 名字关）时只记欠账（懒烘，见国名那段），setChains 显示时按欠账补烘
  const chainNamesShown = () => !!chainCfg.on && chainCfg.name !== 'off'
  function rebuildChainLabels() {
    if (!chainNamesShown()) { lazyChain = { halo: oceanHalo(), haloK: oceanHaloK() }; if (chainLabels) chainLabels.visible = false; return }
    bakeChainLabels(oceanHalo(), oceanHaloK())
  }
  function bakeChainLabels(halo, haloK) {
    lazyChain = null
    if (chainLabels) disposeLabelGroup(chainLabels)
    chainLabels = new THREE.Group()
    const en = chainCfg.name === 'en'
    for (const c of chainList(chainOff)) {
      const spr = makeWaterLabel(en ? c.en : c.zh, halo, haloK, CHAIN_LABEL_PX, !!chainCfg.nameBold)
      spr.position.copy(llaToVec(c.label[1], c.label[0], 25))
      spr._dir = spr.position.clone().normalize()
      spr._pri = 1e9
      spr.material.color.set(chainCfg.color)
      spr._baseOpacity = chainCfg.opacity
      spr.material.opacity = chainCfg.opacity
      spr.scale.copy(spr._base).multiplyScalar(chainCfg.nameSize || 1)
      chainLabels.add(spr)
    }
    chainLabels.visible = !!chainCfg.on && chainCfg.name !== 'off'
    scene.add(chainLabels)
  }
  // { on, off, color, width, opacity, dash, name, nameSize, nameBold }：只改给到的那几项。
  // 几何只在【逐条显隐】或【线型】变了时才重建，颜色/线宽/透明度就地改材质（同 setBorderStyle 的口径）。
  function setChains(o) {
    if (!o) return
    const reGeom = (o.off && JSON.stringify({ ...o.off }) !== JSON.stringify(chainOff)) || (o.dash != null && o.dash !== chainCfg.dash)
    const reLabel = reGeom || (o.name != null && o.name !== chainCfg.name) || (o.nameBold != null && !!o.nameBold !== !!chainCfg.nameBold)   // 字重烘进贴图，改了要重建
    if (o.off) chainOff = { ...o.off }
    for (const k of ['on', 'color', 'width', 'opacity', 'dash', 'name', 'nameSize', 'nameBold']) if (o[k] != null) chainCfg[k] = o[k]
    if (reGeom) buildChainLine()
    else if (chainLine) {
      const m = chainLine.material
      if (o.color != null) m.color.set(o.color)
      if (o.width != null) m.linewidth = o.width
      if (o.opacity != null) m.opacity = o.opacity
      chainLine.visible = !!chainCfg.on
    }
    if (chainLine) chainLine.visible = !!chainCfg.on
    if (reLabel) rebuildChainLabels()
    else if (chainLabels) {
      for (const s of chainLabels.children) {
        if (o.color != null) s.material.color.set(o.color)
        if (o.opacity != null) { s._baseOpacity = o.opacity; s.material.opacity = o.opacity }
        if (o.nameSize != null) s.scale.copy(s._base).multiplyScalar(o.nameSize || 1)
      }
      chainLabels.visible = !!chainCfg.on && chainCfg.name !== 'off'
    }
    if (lazyChain && chainNamesShown()) bakeChainLabels(lazyChain.halo, lazyChain.haloK)
  }
  // 缩放分级（1.6b 三）：全球视角下二级行政区完全淡出、一级降到 0.3，拉近后线性恢复。
  // 政治五类不参与 —— 国界在任何尺度都在。线淡出时名字跟着淡，否则会剩一地孤字。
  let fadeApplied = -1
  function applyFade() {
    const t = borderCfg.fade ? fadeFactor(degPerPx()) : 1
    if (Math.abs(t - fadeApplied) < 0.01) return
    fadeApplied = t
    const { adm1: f1, adm2: f2 } = admFade(t)
    if (provinceBorders) provinceBorders.material.opacity = borderCfg.provOpacity * f1
    if (cityBorders) cityBorders.material.opacity = borderCfg.cityOpacity * f2
    if (provinceLabels) provinceLabels.traverse((c) => { if (c.isSprite && c.material) c.material.opacity = (c._baseOpacity != null ? c._baseOpacity : 1) * f1 })
    if (cityLabels) cityLabels.traverse((c) => { if (c.isSprite && c.material) c.material.opacity = (c._baseOpacity != null ? c._baseOpacity : 1) * f2 })
  }
  // 换精度档 / 换视角 / 改用户覆写 走同一条重建通道：陆地三角网 + 五类边界线 + 国名标注
  function rebuildBasemap() {
    if (basemapPending) return   // 构造时的底图档还没到：到了统一建（见构造末尾），这期间的换视角 / 换档一并以那时的状态为准
    curLines = null
    features = resolvedFeatures(mapDetail0)
    scene.remove(landMesh); landMesh.geometry.dispose(); landMesh.material.dispose()
    landMesh = buildLandMesh(features); scene.add(landMesh)
    buildBorderLines()
    rebuildLabels()
    applyBaseLayers()   // 陆地是新建的 mesh，恒 visible → 影像模式下须重新压回去
    fadeApplied = -1
    invalidate()        // 换视角广播 / 异步换精度档都从这里进来，不经对外接口
  }
  const disposeLabelGroup = (g) => {
    scene.remove(g)
    g.traverse((c) => { if (c.material) { if (c.material.map) c.material.map.dispose(); c.material.dispose() } })
  }
  // 四组水域注记整份重烘（换套边色 / 换逐条显隐都走这里），重建后把字号、颜色、档位原样套回去。
  // 两档都关着：只记欠账（懒烘，见国名那段），显示时由 setWaterMode 按欠账补烘
  function rebuildWaterLabels() {
    if (!waterShown()) { lazyWater = { halo: oceanHalo(), haloK: oceanHaloK() }; return }
    bakeWaterLabels(oceanHalo(), oceanHaloK())
  }
  function bakeWaterLabels(halo, haloK) {
    lazyWater = null
    for (const g of [oceanZh, oceanEn, seaZh, seaEn]) disposeLabelGroup(g)
    oceanZh = buildWaterLabels('ocean', 'zh', halo, haloK, waterOff, labelCfg.oceanBold); scene.add(oceanZh)
    oceanEn = buildWaterLabels('ocean', 'en', halo, haloK, waterOff, labelCfg.oceanBold); scene.add(oceanEn)
    seaZh = buildWaterLabels('sea', 'zh', halo, haloK, waterOff, labelCfg.seaBold); scene.add(seaZh)
    seaEn = buildWaterLabels('sea', 'en', halo, haloK, waterOff, labelCfg.seaBold); scene.add(seaEn)
    applyNameScale(oceanZh, nameScaleO); applyNameScale(oceanEn, nameScaleO)
    applyNameScale(seaZh, nameScaleS); applyNameScale(seaEn, nameScaleS)
    applyWaterStyle()
    applyWaterMode()
  }
  // 国名两组整份重烘（换套边色 / 换字重都走这里），重建后把字号、颜色、档位原样套回去。
  // 国名关着：只记欠账（懒烘），显示时由 setLabelMode 按欠账补烘
  function rebuildCountryLabels() {
    const mode = labelsZh.visible ? 'zh' : labelsEn.visible ? 'en' : 'off'
    if (mode === 'off' || basemapPending) { lazyCountry = { halo: curHalo(), haloK: curHaloK() }; return }   // 底图档未到同理：到了由 rebuildBasemap 再烘
    bakeCountryLabels(curHalo(), curHaloK())
    setLabelMode(mode)
  }
  // 只烘不定显隐（两组烘完都是隐藏的，由调用方 setLabelMode 定档）
  function bakeCountryLabels(halo, haloK) {
    lazyCountry = null
    for (const g of [labelsZh, labelsEn]) disposeLabelGroup(g)
    labelsZh = buildLabels('zh', mapDetail0, halo, haloK, labelCfg.countryBold); scene.add(labelsZh)
    labelsEn = buildLabels('en', mapDetail0, halo, haloK, labelCfg.countryBold); scene.add(labelsEn)
    applyNameScale(labelsZh, nameScaleC); applyNameScale(labelsEn, nameScaleC)
    applyLabelStyle(labelsZh, labelCfg.countryColor, labelCfg.countryOpacity)
    applyLabelStyle(labelsEn, labelCfg.countryColor, labelCfg.countryOpacity)
  }
  function rebuildLabels() {
    rebuildCountryLabels()
    rebuildWaterLabels()
    rebuildChainLabels()   // 岛链名的套边也按海色烘进纹理，换底色时一起重烘
    haloNow = haloKey()
  }
  // 底色换了 → 套边色/粗细跟着变，而它是【烘进纹理】的，只能整份重烘。签名不变就不动
  // （同一色值反复推入、或改的是与套边无关的项，都不该触发几百张画布的重建）。
  function refreshHalo() {
    if (haloKey() === haloNow) return
    rebuildLabels()
    if (tzSpec3) { tzFillVer = -1; tzLineVer = -1; tzLabelVer = -1; setTzLayer(tzSpec3) }   // 时区层的墨色随底图明度两档
    if (lastProvData) setProvinces(lastProvData)
    if (lastCityData) setCities(lastCityData)
  }
  // 视角/用户覆写改动由解算器广播回来 —— 场景不关心是谁改的，一律整份重建
  const offPov = onPovChange(rebuildBasemap)
  buildBorderLines()   // 五类边界线首次构建（放在这里是因为 classPos 用到的 const 到此才初始化完）
  buildChainLine(); rebuildChainLabels()   // 岛链：同上（默认整层不可见）
  buildGrid()          // 经纬网同理：disposeFatLine / fatSegments 到此才可用

  async function setMapDetail(detail, thin) {
    const t = (thin != null) ? thin : mapThin
    const changedThin = t !== mapThin
    if (detail === mapDetail0 && !changedThin) return
    try { await ensureDetail(detail) }
    catch (e) { console.warn(detail + ' 底图加载失败，保持当前精度', e); return }
    mapDetail0 = detail; mapThin = t
    rebuildBasemap()
  }
  // 大地颜色（基调方案 + 逐国覆盖，与 2D 平面图同步）：写入公共色板状态后重建陆地三角网。
  // 颜色烘焙在顶点色里，改色必须重建；仅用户在设置面板操作时触发，代价可接受。
  function setLandColors(s) {
    setLandPalette(s)
    scene.remove(landMesh); landMesh.geometry.dispose(); landMesh.material.dispose()
    landMesh = buildLandMesh(features); scene.add(landMesh)
    applyBaseLayers()   // 同 rebuildBasemap：新 mesh 恒 visible，影像模式下须压回去
    refreshHalo()       // 陆地基调变了 → 套边色/粗细跟着算
  }

  // 一级行政区界 + 地名（按需由上层注入数据）。★ 可反复调用：多选国家时上层把各国的包并成一份重新喂进来，
  // 这里整层重建（原来是「建过就不再建」，多选做不了）。
  let provinceBorders = null, provinceLabels = null, lastProvData = null
  function disposeProvinces() {
    disposeFatLine(provinceBorders); provinceBorders = null
    if (provinceLabels) { scene.remove(provinceLabels); provinceLabels.traverse((c) => { if (c.material) { if (c.material.map) c.material.map.dispose(); c.material.dispose() } }); provinceLabels = null }
  }
  function setProvinces(data) {
    const wasVisible = provinceBorders ? provinceBorders.visible : false
    disposeProvinces()
    lastProvData = data || null      // 套边色是烘在纹理里的，底色换档时要按同一份数据重烘（见 refreshHalo）
    if (!data) return
    const pos = []
    for (const ring0 of (data.borders || [])) {
      // ★ 先在经纬面加密再投影：行政区界里沿纬线定义的那些段只给两个端点（加拿大
      //   60°N 从 −139.06° 到 −120° 是一整段 19°，AUS 单段 16.8°）。逐点直连的后果有两层：
      //   ① 直弦沉进球面 —— 60°N 那段中点沉到 R=1 的陆地面之下 84.7 km，看上去是「省界中间断掉」；
      //   ② 就算补了大圆也会北凸 38 km —— 沿纬线的边界不是大圆。两层得先后治：
      //   先 densifyLonLat 定走向（与 2D 一致），加密到 ≤1° 后弦垂 < 40 m，不必再补大圆。
      const ring = densifyLonLat(ring0)
      for (let i = 0; i + 1 < ring.length; i++) {
        const a = llaToVec(ring[i][1], ring[i][0], 0).multiplyScalar(1.0005)
        const b = llaToVec(ring[i + 1][1], ring[i + 1][0], 0).multiplyScalar(1.0005)
        pos.push(a.x, a.y, a.z, b.x, b.y, b.z)
      }
    }
    provinceBorders = fatSegments(pos, borderCfg.provColor, borderCfg.provWidth, borderCfg.provOpacity, ORDER.adm1)   // 压在覆盖之上、国界与海岸之下
    provinceBorders.visible = wasVisible; scene.add(provinceBorders)
    provinceLabels = new THREE.Group(); provinceLabels.visible = wasVisible
    for (const l of (data.labels || [])) {
      // 面积很小的行政区（港澳、直辖市）字号调小，否则名字比辖区还大
      const hpx = l.px != null ? l.px : 0.02
      const spr = makeLabelSprite(l.name, hpx, '#ffe6a8', CASE_K_P, curHalo(), curHaloK(), labelCfg.provBold)   // 一级行政区
      spr.position.copy(llaToVec(l.lat, l.lon, 25)); spr._dir = spr.position.clone().normalize(); spr._pri = l.pri; spr._rk = l.rk; spr._keep = !!l.keep
      if (l.dx || l.dy) admOffset(spr, l.dx, l.dy)
      provinceLabels.add(spr)
    }
    applyNameScale(provinceLabels, nameScaleP)   // 套用当前省名字号
    applyLabelStyle(provinceLabels, labelCfg.provColor, labelCfg.provOpacity)   // 套用当前省名颜色/透明度
    scene.add(provinceLabels)
  }
  function setProvincesVisible(v) { if (provinceBorders) provinceBorders.visible = !!v; if (provinceLabels) provinceLabels.visible = !!v }
  // 行政区名的屏幕偏移（dx / dy，单位 em = 字高，见 admPacks.mergePacks；港澳用）。精灵的 center 是按自身尺寸归一的锚点，
  // 故偏移换算成一个常数就定住了，与相机远近、字号倍率都无关：整张精灵宽 = ar × 高、字高 = _txtK × 高，
  // 右移 dx 个字高 ⇔ center.x 减 dx·_txtK/ar；center.y = 0 在底边，下移 dy 个字高 ⇔ center.y 加 dy·_txtK。
  // 碰撞盒那边（lbCollect）按同一偏移量（dx·字高像素）平移，两处口径一致。
  function admOffset(spr, dx, dy) {
    spr._dx = dx || 0; spr._dy = dy || 0
    const ar = spr._base.x / spr._base.y, k = spr._txtK || LB_TXT
    spr.center.set(0.5 - spr._dx * k / ar, 0.5 + spr._dy * k)
  }

  // 二级行政区界 + 地名（按需由上层注入数据，格式同一级行政区）。渲染序最低（ORDER.adm2）：压在一级行政区之下。
  let cityBorders = null, cityLabels = null, lastCityData = null
  function disposeCities() {
    disposeFatLine(cityBorders); cityBorders = null
    if (cityLabels) { scene.remove(cityLabels); cityLabels.traverse((c) => { if (c.material) { if (c.material.map) c.material.map.dispose(); c.material.dispose() } }); cityLabels = null }
  }
  function setCities(data) {
    const wasVisible = cityBorders ? cityBorders.visible : false
    disposeCities()
    lastCityData = data || null
    if (!data) return
    const pos = []
    for (const ring0 of (data.borders || [])) {
      const ring = densifyLonLat(ring0)   // 同 setProvinces：先定走向再投影（市界最长段 1.82°，但口径要一致）
      for (let i = 0; i + 1 < ring.length; i++) {
        const a = llaToVec(ring[i][1], ring[i][0], 0).multiplyScalar(1.0004)
        const b = llaToVec(ring[i + 1][1], ring[i + 1][0], 0).multiplyScalar(1.0004)
        pos.push(a.x, a.y, a.z, b.x, b.y, b.z)
      }
    }
    cityBorders = fatSegments(pos, borderCfg.cityColor, borderCfg.cityWidth, borderCfg.cityOpacity, ORDER.adm2)
    cityBorders.visible = wasVisible; scene.add(cityBorders)
    cityLabels = new THREE.Group(); cityLabels.visible = wasVisible
    for (const l of (data.labels || [])) {
      // 地级市名密集 → 基准字号偏小（小空间），整体再由 nameScaleCity 缩放；黑边尽量细但保留(2px)
      const spr = makeLabelSprite(l.name, l.px != null ? l.px : 0.012, labelCfg.cityColor, CASE_K_C, curHalo(), curHaloK(), labelCfg.cityBold)   // 二级行政区
      spr.position.copy(llaToVec(l.lat, l.lon, 16)); spr._dir = spr.position.clone().normalize(); spr._pri = l.pri; spr._rk = l.rk; spr._keep = !!l.keep
      if (l.dx || l.dy) admOffset(spr, l.dx, l.dy)
      cityLabels.add(spr)
    }
    applyNameScale(cityLabels, nameScaleCity)
    applyLabelStyle(cityLabels, labelCfg.cityColor, labelCfg.cityOpacity)
    scene.add(cityLabels)
  }
  function setCitiesVisible(v) { if (cityBorders) cityBorders.visible = !!v; if (cityLabels) cityLabels.visible = !!v }
  // 边界线样式（五类各：颜色 / 线宽 px / 透明度 / 线型；ADM1/ADM2：颜色 / 线宽 / 透明度）。
  // merge 到 borderCfg 后改对应材质 uniform；线型改了要重切虚线几何，故那一路走重建。
  // ADM1/ADM2 材质可能尚未创建（懒加载），故一律先存进 borderCfg，setProvinces/setCities 创建时套用。
  //
  // ★「改没改」一律与当前值【比值】，不能按「键在不在 st 里」判：调用方（页面的 applyBorderStyle）
  //   传的是整份样式快照 {...borderStyle}，每个键恒在，按「键在不在」判等于每次都判成【线型变了】+
  //   【间隔变了】—— 拖一下颜色滑块就把五类边界线的几何整份重切一遍（10m 档 48 万个点：逐点 llaToVec
  //   三角函数 + densifyArc 补密 + 虚线切段 + 五次 GPU 重传）再加一次经纬网重建。这就是「调颜色很卡」
  //   的根因。颜色 / 线宽 / 透明度本来就只是材质的事，几何一点不用动。
  function setBorderStyle(st) {
    if (!st) return
    const chg = (k) => st[k] != null && st[k] !== borderCfg[k]     // 必须在 Object.assign 之前问
    let reDash = false
    for (const cls of BORDER_CLASSES) if (chg(CFG_KEY[cls] + 'Dash')) reDash = true
    const reGrid = chg('gridStep') || chg('gridDash')
    Object.assign(borderCfg, st)
    if (reDash) buildBorderLines()   // 重建即按新 borderCfg 建材质，无需再逐个改
    else for (const cls of BORDER_CLASSES) {
      const k = CFG_KEY[cls], o = borderLines[cls]
      if (!o) continue
      const m = o.material
      if (st[k + 'Color'] != null) m.color.set(st[k + 'Color'])
      if (st[k + 'Width'] != null) m.linewidth = st[k + 'Width']
      if (st[k + 'Opacity'] != null) m.opacity = st[k + 'Opacity']
    }
    // 经纬网：间隔 / 线型变了重建几何，其余就地改材质 / 显隐
    if (graticule) {
      if (reGrid) buildGrid()
      else {
        const m = graticule.material
        if (st.gridColor != null) m.color.set(st.gridColor)
        if (st.gridWidth != null) m.linewidth = st.gridWidth
        if (st.gridOpacity != null) m.opacity = st.gridOpacity
        if (st.gridOn != null) graticule.visible = st.gridOn !== false
      }
    }
    if (provinceBorders) {
      const m = provinceBorders.material
      if (st.provColor != null) m.color.set(st.provColor)
      if (st.provWidth != null) m.linewidth = st.provWidth
    }
    if (cityBorders) {
      const m = cityBorders.material
      if (st.cityColor != null) m.color.set(st.cityColor)
      if (st.cityWidth != null) m.linewidth = st.cityWidth
    }
    fadeApplied = -1   // 透明度由 applyFade 统一落（它还要乘缩放淡出系数）
  }

  // ===================== 聚焦卫星显示样式（用户可自定义） =====================
  // 由 3D 页「显示设置 · 聚焦卫星」经 setFocusStyle 推入；setSelectionSet / setFocusSatLLA / 高亮环
  // 每次重建时读取（重建每拍都做，故改样式无需另开通道，页面改完再 commit 一次即可）。
  // 颜色一律 0xRRGGBB 数值（#hex 由调用方转好，环色例外——它画进 canvas 纹理，直接用 CSS 串）；
  // 线宽 = 屏幕像素；透明度 0~1；线型 solid | dash | dot。
  // 在轨点像素：略大于星点云(SAT_POINT_PX≈3.2)，压在细轨道之上、落在高亮环内；非主选小一档。
  const focusCfg = {
    orbOn: true, orbColor: 0x6f9fc8, orbWidth: 1.3, orbOpacity: 0.9, orbDash: 'solid',
    trkOn: true, trkColor: 0xe8c074, trkWidth: 1.6, trkOpacity: 1, trkDash: 'solid',
    trkMode: 'line', trkFillColor: 0xe8c074, trkFillOpacity: 0.3,   // 轨迹形式：line＝轨迹线；swath＝轨迹面（两缘按线样式描、带内按填充色/透明度）
    fpOn: true, fpColor: 0xb8e6fa, fpWidth: 1.6, fpOpacity: 1, fpDash: 'dash',
    fpFillColor: 0xb8e6fa, fpFillOpacity: 0,
    coneOn: false, coneFaceColor: 0xb8e6fa, coneFaceOpacity: 0.75,
    coneGenCount: 0, coneGenColor: 0xb8e6fa, coneGenWidth: 1, coneGenOpacity: 0.55, coneGenDash: 'solid',
    dotOn: true, dotPx: 13, subPx: 30, subColor: 0xffffff,
    ringOn: true, ringColor: '#ffd27a', ringPx: 26
  }
  // 出厂样式快照：可见性分析的「视线斜线 + 可见星点」借同一条通道呈现，但它不是聚焦星的轨道线，
  // 不该跟着聚焦样式一起变色/关掉 —— 那类条目标 raw:true，一律按这份出厂值画。
  const DEF_CFG = { ...focusCfg }
  function setFocusStyle(s) {
    if (!s) return
    const oldRing = focusCfg.ringColor
    Object.assign(focusCfg, s)
    if (focusCfg.ringColor !== oldRing) retintRing()
    // ★ 这里【不要】调 setOrbitRingSet() 去「就地重建」轨道圈：环现在由 setFocusLanes 产出，
    //   orbRingItems 恒为空，那个函数进去只会 disposeOrbRings() 然后早退 —— 轨道线当场消失，
    //   之后要么等调用方那次带 ringDirty 的 commit、要么等 TTL 到期才回得来（曾如此）。
    //   重建统一交给调用方：改样式后必跟一次 commitGeometry，且已置 ringDirty（见页面的 applyFocusStyle）。
    //   只有「关掉」是立刻的事，不必等下一拍。
    if (!focusCfg.orbOn) disposeOrbRings()
  }

  // 选中高亮：金色圆环（与 2D 星座地图一致），每颗聚焦星一个（主选略大一档，与在轨点/轨道线同一套主次口径）。
  // 画法＝贴图点层（见 buildPointLayers）：固定屏幕像素、一次 draw call、被地球挡住由深度测试自然剔除。
  // ★ 别退回「一星一个 Sprite + 每帧逐个反缩放/遮挡判定」：聚焦上千颗时那是几千个对象、几千次 draw call。
  function makeRingTexture(color) {
    const s = 128, c = document.createElement('canvas')
    c.width = c.height = s
    const x = c.getContext('2d')
    x.strokeStyle = color || '#ffd27a'; x.lineWidth = 9; x.shadowColor = 'rgba(0,0,0,0.6)'; x.shadowBlur = 4
    x.beginPath(); x.arc(s / 2, s / 2, s / 2 - 12, 0, Math.PI * 2); x.stroke()
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace
    // 与 makeDotTex 同一条理由：本贴图全局只此一份，而挂着它的点层（ringGroup / laneHlGroup）每拍随
    // 几何重建、每拍走一次 disposeGroup —— 不打这个标志就会被连带 dispose 掉，此后每帧再被 three
    // 重新上传一遍（画面看不出来，纯白烧）。释放由 retintRing 换色时显式做，不归 disposeGroup 管。
    t._shared = true
    return t
  }
  // 环色画进贴图（不是材质染色），换色即重画贴图；点层每拍随几何一起重建，故只需换掉贴图本身。
  let ringTex = makeRingTexture(focusCfg.ringColor)
  function retintRing() {
    const old = ringTex
    ringTex = makeRingTexture(focusCfg.ringColor)
    if (ringGroup) for (const o of ringGroup.children) o.material.map = ringTex
    if (laneHlGroup) for (const o of laneHlGroup.children) o.material.map = ringTex
    if (old) old.dispose()
  }
  let ringGroup = null

  // 选中卫星几何：轨道圈（3D）、星下点轨迹（贴地）、覆盖足迹圈（贴地）。
  // 球体不透明 + 默认深度测试 -> 背面线段被地球天然遮挡，无需手动分正/背面。
  let orbitLine = null, trackLine = null, footLine = null
  function disposeLine(l) { if (l) { scene.remove(l); l.geometry.dispose(); if (l.material) { lineMats.delete(l.material); l.material.dispose() } } }
  function lineFromLLA(points, color, opacity, width) {
    const pts = points.map((p) => llaToVec(p.lat, p.lon, p.altKm || 0))
    return fatStrip(pts, color, width || 1.4, opacity, 6)   // 与 GRD 等值线/Polygon 线同层(6)：覆盖填充(5)之上、国界省界(6.5+)之下
  }
  function setOrbit(points) {
    disposeLine(orbitLine); orbitLine = null
    if (points && points.length) { orbitLine = lineFromLLA(points, 0x6f9fc8, 0.75, 1.5); scene.add(orbitLine) }
  }
  function setGroundTrack(points) {
    disposeLine(trackLine); trackLine = null
    if (points && points.length) { trackLine = lineFromLLA(points.map((p) => ({ lat: p.lat, lon: p.lon, altKm: LIFT })), 0xe8c074, 1, 1.6); scene.add(trackLine) }
  }
  // 覆盖足迹画成虚线：示意性范围（非精确实测覆盖区），与星下点轨迹（实线，真实星下点）区分开。
  // footprintEllipsoid 固定按 72 段采样且首尾闭合 -> 隔段取一画一，得到 36 段均匀虚线、首尾自然衔接。
  function setFootprint(points) {
    disposeLine(footLine); footLine = null
    if (!points || points.length < 2) return
    const pts = points.map((p) => llaToVec(p.lat, p.lon, LIFT))
    const flat = []
    for (let i = 0; i + 1 < pts.length; i += 2) { const a = pts[i], b = pts[i + 1]; flat.push(a.x, a.y, a.z, b.x, b.y, b.z) }
    footLine = fatSegments(flat, 0xb8e6fa, 1.6, 1, 6); scene.add(footLine)   // 与 GRD 等值线/Polygon 线同层(6)
  }
  // 多选：一组卫星各自的轨道圈/星下点轨迹/覆盖足迹（按各自颜色），primary 更亮更粗。
  let selSetGroup = null, selDotGroup = null   // selDotGroup：选中星「在轨点」大号圆点层（压在细轨道之上，随缩放联动）
  function disposeSelSet() {
    if (selSetGroup) {
      for (const l of selSetGroup.children) { l.geometry.dispose(); if (l.material) { lineMats.delete(l.material); l.material.dispose() } }
      scene.remove(selSetGroup); selSetGroup = null
    }
    disposeGroup(selDotGroup); selDotGroup = null   // 精灵点用 disposeGroup（连同 canvas 贴图一起释放）
  }
  // 合批：同样式的线并进一条 LineSegments2，线对象数与聚焦颗数无关（默认样式下 3~4 条）。
  // 多选几百颗时重建与绘制都不再随颗数线性膨胀。Line2 内部本就把折线拆成相邻点对喂同一材质，
  // 故合批后画面与逐条画完全一致（颜色/线宽/透明度照旧，primary 仍自成一档以加粗加亮）。
  // 合批出来的半透明面（覆盖圈填充 / 覆盖锥锥面各一批）
  // stencil：'mark'＝画过的像素在模板里记 1（覆盖圈填充；自身多圈叠加照旧变深，那是覆盖重数）；
  //          'clip'＝模板已是 1 的像素不画、画过的记 1（轨迹面带面：不压到覆盖圈填充上、自身多片/多星不叠色）。
  //   两者 renderOrder 必须 mark < clip（透明物体按 renderOrder 先后画），模板每帧随 autoClear 清零。
  function fillMesh(pos, color, opacity, order, stencil) {
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    const mat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: Math.max(0, Math.min(1, opacity)), side: THREE.DoubleSide, depthWrite: false
    })
    if (stencil) {
      mat.stencilWrite = true; mat.stencilRef = 1; mat.stencilZPass = THREE.ReplaceStencilOp
      mat.stencilFunc = stencil === 'clip' ? THREE.NotEqualStencilFunc : THREE.AlwaysStencilFunc
    }
    const mesh = new THREE.Mesh(geo, mat)
    mesh.renderOrder = order
    return mesh
  }
  // 上一拍各桶的顶点数：这一拍照着预留，省掉 sink 从 8 KB 一路翻倍到上百 MB 的那串重分配拷贝
  //（几何逐拍几乎同量，估得准；估歪了也只是退回翻倍，不会出错）。
  const sinkHint = new Map()
  const hintedSink = (key) => createSink(Math.max(4096, sinkHint.get(key) || 0))
  // 选中星「在轨点」：合批成贴图点层，不再一星一个 Sprite。
  // ★ 与高亮环同一条理由（见 buildPointLayers 上方那段）：聚焦上千颗时逐个 Sprite 是几千个对象、
  //   每帧几千次 draw call，还要逐个反缩放 —— 取消颗数上限后这一层会先塌。
  // 外观逐样保留：底盘按星点原色染（disc 贴图是白的，靠材质 color 上色），白圈单独一层压在上面
  //（一张贴图做不到「盘染色、圈恒白」—— PointsMaterial 的 color 是整张贴图相乘）。
  let dotDiscTex = null, dotRingTex = null
  function makeDotTex(draw) {
    const s = 32, c = document.createElement('canvas'); c.width = c.height = s
    draw(c.getContext('2d'))
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace
    t._shared = true   // 两张贴图全局各一份：点层每拍重建，disposeGroup 认这个标志才不会把它们连带释放
    return t
  }
  // 星点原色是 CSS 串（satDotHex），点层材质要数值
  const hexOf = (c) => { if (Number.isFinite(c)) return c; const n = typeof c === 'string' ? parseInt(String(c).replace('#', ''), 16) : NaN; return Number.isFinite(n) ? n : 0x9fd0ef }
  const discTex = () => (dotDiscTex || (dotDiscTex = makeDotTex((x) => { x.beginPath(); x.arc(16, 16, 9, 0, Math.PI * 2); x.fillStyle = '#fff'; x.fill() })))
  const dotRing = () => (dotRingTex || (dotRingTex = makeDotTex((x) => { x.beginPath(); x.arc(16, 16, 9, 0, Math.PI * 2); x.lineWidth = 3; x.strokeStyle = 'rgba(255,255,255,0.92)'; x.stroke() })))
  // list: [{lat, lon, altKm, px, colorHex}]
  function buildDotLayer(list) {
    if (!list.length) return null
    const g = new THREE.Group()
    const disc = buildPointLayers(list, discTex(), 13, 0xffffff, 7, 0)
    const ring = buildPointLayers(list.map((q) => ({ lat: q.lat, lon: q.lon, altKm: q.altKm, px: q.px })), dotRing(), 13, 0xffffff, 7.1, 0)
    if (disc) g.add(disc)
    if (ring) g.add(ring)
    return g.children.length ? g : null
  }
  let selItems = null
  function setSelectionSet(items) {
    disposeSelSet()
    selItems = items || null; anchoredDirty.sel = false
    // 跟随中：可见性的视线斜线（raw 两点线）端点就是主星的钉到锚点，离主星近的另出一份近截（见 followA 那段）
    const near = followA ? new Map() : null
    if (!items || !items.length) { putNearLines('sel', null); return }
    selSetGroup = new THREE.Group()
    const dotList = []
    // 半透明面（覆盖圈填充 / 覆盖锥锥面）按「层序|色|透明度」分桶，最后各成一个几何体。
    // 层序：填充 4.2＝Polygon 区域填充(4)之上、GRD 覆盖场(5)之下（叠加区仍以覆盖图为准）；
    //       锥面 5.5＝覆盖场之上、数据线(6)之下（锥体悬在地表之上该盖住它罩的那块场，但线是标注不该被糊掉）。
    const faceBuckets = new Map()
    const faceBucket = (order, color, opacity, stencil) => {
      const key = order + '|' + color + '|' + opacity + '|' + (stencil || '')
      let b = faceBuckets.get(key)
      if (!b) { b = { order, color, opacity, stencil: stencil || null, pos: hintedSink('f' + key) }; faceBuckets.set(key, b) }
      return b.pos
    }
    // 按「色|宽|透明度」分桶合批：默认样式下轨道(主/非主) + 轨迹 + 足迹共 4 桶，与颗数无关
    const buckets = new Map()
    const bucket = (color, width, opacity) => {
      const key = color + '|' + width + '|' + opacity
      let b = buckets.get(key)
      if (!b) { b = { color, width, opacity, seg: hintedSink('l' + key) }; buckets.set(key, b) }
      return b.seg
    }
    for (const it of items) {
      const cfg = it.raw ? DEF_CFG : focusCfg   // raw=可见性的视线斜线/可见星点：钉出厂样式，不跟聚焦设置走
      // 轨道圈/星下点轨迹/覆盖足迹各自取设置里的色/宽/透明度/线型，多颗同时叠画；
      // primary 仅加粗加亮以区分聚焦星（不变色）：非主选按 0.77 宽、0.56 透明度收一档（=旧的 1.3→1.0 / 0.9→0.5）
      if (cfg.orbOn && it.orbit && it.orbit.length > 1) {
        const w = it.primary ? cfg.orbWidth : cfg.orbWidth * 0.77
        const op = it.primary ? cfg.orbOpacity : cfg.orbOpacity * 0.56
        const pts = it.orbit.map((p) => llaToVec(p.lat, p.lon, p.altKm || 0))
        const two = !!(near && it.raw && pts.length === 2)
        if (two) snapEndsA(pts[0], pts[1])
        pushDashed(bucket(cfg.orbColor, w, op), pts, cfg.orbDash)
        if (two && segDist2A(pts[0], pts[1]) < FOLLOW_NEAR_R2) pushDashed(nearBucket(near, cfg.orbColor, w, op), pts, cfg.orbDash)
      }
      if (cfg.trkOn && it.track && it.track.length > 1) {
        const seg = bucket(cfg.trkColor, cfg.trkWidth, cfg.trkOpacity)
        if (cfg.trkMode === 'swath' && it.swath && it.swath.K > 0) {
          // 轨迹面（页面 focusGeomOfRec 已用 focusSwath.buildSwath 算好带面 / 圆盘 / 轮廓）：轮廓按轨迹线样式描边；
          // 带面 4.21＝紧贴覆盖圈填充之上、模板 clip → 覆盖圈填充过的像素不再叠色
          emitSwath3D(it.swath, {
            edge: seg, dash: cfg.trkDash,
            fill: cfg.trkFillOpacity > 0 ? faceBucket(4.21, cfg.trkFillColor, cfg.trkFillOpacity, 'clip') : null
          })
        } else pushDashed(seg, densifyArc(it.track.map((p) => llaToVec(p.lat, p.lon, LIFT))), cfg.trkDash)
      }
      // 覆盖圈那一圈点：覆盖圈线与覆盖锥共用（关掉线只是不画线，锥还得靠它定底边）
      const ring = ((cfg.fpOn || cfg.coneOn) && it.footprint && it.footprint.length > 1)
        ? it.footprint.map((p) => llaToVec(p.lat, p.lon, LIFT)) : null
      if (ring && cfg.fpOn) {
        pushDashed(bucket(cfg.fpColor, cfg.fpWidth, cfg.fpOpacity), densifyArc(ring), cfg.fpDash)   // 补密只给【线】：填充/锥面各自有同款补密，ring 原样传下去
        if (cfg.fpFillOpacity > 0) footprintFill(ring, it.satPos, faceBucket(4.2, cfg.fpFillColor, cfg.fpFillOpacity, 'mark'))
      }
      // 覆盖锥：卫星本体 → 覆盖圈边界的锥面与母线。张角口径随覆盖圈定义走（波束全锥角 / 最低仰角）。
      // 只在 3D 球体画：等距圆柱图上锥面的正投影就是覆盖圈本身，画出来只是把那个圈再描一遍。
      if (cfg.coneOn && ring && it.satPos && Number.isFinite(it.satPos.altKm) && it.satPos.altKm > 0) {
        const apex = llaToVec(it.satPos.lat, it.satPos.lon, it.satPos.altKm)
        if (cfg.coneFaceOpacity > 0) coneFace(apex, ring, faceBucket(5.5, cfg.coneFaceColor, cfg.coneFaceOpacity))
        if (cfg.coneGenCount > 0) {
          const seg = bucket(cfg.coneGenColor, cfg.coneGenWidth, cfg.coneGenOpacity)
          const n = ring.length - 1                                  // 环首尾同点，取 n 个不重复方位
          const k = Math.max(1, Math.min(n, Math.round(cfg.coneGenCount)))
          for (let i = 0; i < k; i++) pushDashed(seg, [apex, ring[Math.round(i * n / k) % n]], cfg.coneGenDash)
        }
      }
      // 选中星「在轨点」：在卫星真实在轨位置画大号圆点，跟随星点原色。renderOrder 7 > 轨道线 6 → 同深度时点画在线之上，不被细轨道盖住；
      // makeDot 自带 depthTest 开 → 背面星点仍由不透明地球深度天然剔除（绝不能关 depthTest）。随缩放联动见 rescaleMarkers。
      // noDot：这颗星的在轨点已由优先级更高的一方画了（卫星标记归并，见 viz/constellation/satMarkMerge.js），只撤点、别的照画
      if (cfg.dotOn && !it.noDot && it.satPos && Number.isFinite(it.satPos.lat) && Number.isFinite(it.satPos.lon)) {
        dotList.push({
          lat: it.satPos.lat, lon: it.satPos.lon, altKm: it.satPos.altKm || 0,
          px: it.primary ? cfg.dotPx : Math.max(2, cfg.dotPx - 2),
          colorHex: hexOf(it.satPos.color)
        })
      }
    }
    for (const [k, b] of faceBuckets) { sinkHint.set('f' + k, b.pos.n); if (b.pos.n) selSetGroup.add(fillMesh(b.pos.view(), b.color, b.opacity, b.order, b.stencil)) }
    for (const [k, b] of buckets) { sinkHint.set('l' + k, b.seg.n); if (b.seg.n) selSetGroup.add(fatSegments(b.seg.view(), b.color, b.width, b.opacity, 6)) }
    scene.add(selSetGroup)
    selDotGroup = buildDotLayer(dotList)
    if (selDotGroup) scene.add(selDotGroup)
    putNearLines('sel', near)
  }
  // ===================== 聚焦星轨道圈：独立一层，每拍只设一次朝向 =====================
  // 轨道圈画的是【惯性系】里那条闭合曲线，逐拍变的只有地球转角。所以它单独成组：几何只在重建时建一次，
  // 之后每拍给整组设一个绕极轴的四元数就位 —— 顶点不动、不重传、逐顶点计算归零。
  // ★ 必须与足迹/填充/覆盖锥/在轨点/星下点轨迹分开：那几样要么钉在【地球】上、要么跟着卫星走，
  //   跟着环一起转就全错了（星下点轨迹尤其 —— 它算过一次就钉死在地面上，转它等于让轨迹在地上滑）。
  //   故本组只收轨道圈，setSelectionSet 那边的 it.orbit 留给对星聚焦/可见性那类逐拍现算的条目。
  // 上游口径见 viz/constellation/focusGeomCache.js。
  let orbRingGroup = null, orbRingItems = null, orbRingSpin = 0
  const ORB_AXIS = new THREE.Vector3(0, 1, 0)      // llaToVec 里 Y 是极轴（不是 Z）
  function disposeOrbRings() {
    if (!orbRingGroup) return
    for (const l of orbRingGroup.children) { l.geometry.dispose(); if (l.material) { lineMats.delete(l.material); l.material.dispose() } }
    scene.remove(orbRingGroup); orbRingGroup = null
  }
  // items=[{ lla:[{lat,lon,altKm}...], primary }]，经纬高按【参考 gmst】给；省略 items 则按上次那份重建
  //（改样式走这条：颜色/线宽/线型变了但几何没变，不必让上游把整批星的 SGP4 重推一遍）。
  function setOrbitRingSet(items) {
    if (items !== undefined) orbRingItems = items
    disposeOrbRings()
    if (!orbRingItems || !orbRingItems.length || !focusCfg.orbOn) return
    // 与 setSelectionSet 同一套合批口径：色恒定，只按「宽|透明度」分主/非主两桶
    const buckets = new Map()
    for (const it of orbRingItems) {
      if (!it || !it.lla || it.lla.length < 2) continue
      const w = it.primary ? focusCfg.orbWidth : focusCfg.orbWidth * 0.77
      const op = it.primary ? focusCfg.orbOpacity : focusCfg.orbOpacity * 0.56
      const k = w + '|' + op
      let b = buckets.get(k)
      if (!b) { b = { w, op, seg: hintedSink('o' + k) }; buckets.set(k, b) }
      pushDashed(b.seg, it.lla.map((p) => llaToVec(p.lat, p.lon, p.altKm || 0)), focusCfg.orbDash)
    }
    let any = false
    const g = new THREE.Group()
    for (const [k, b] of buckets) { sinkHint.set('o' + k, b.seg.n); if (b.seg.n) { g.add(fatSegments(b.seg.view(), focusCfg.orbColor, b.w, b.op, 6)); any = true } }
    if (!any) return
    g.quaternion.setFromAxisAngle(ORB_AXIS, orbRingSpin)
    orbRingGroup = g
    scene.add(orbRingGroup)
  }
  // 每拍一次：rad = 参考 gmst − 当前 gmst（地球东转 ΔGMST，环相对地球就该反着转这么多）
  function setOrbitRingSpin(rad) {
    orbRingSpin = Number.isFinite(rad) ? rad : 0
    if (orbRingGroup) orbRingGroup.quaternion.setFromAxisAngle(ORB_AXIS, orbRingSpin)
  }
  // ===================== 跟随卫星：主星的轨道线（精确、穿星而过、RTC）=====================
  // 跟随时相机贴着主星（几十米），环组里主选那条 orbP 是缓存的粗弦（弦垂可达 19 km、float32 绝对坐标）：从星上看全是折角，
  // 星也不在线上。页面按本拍现算一条精确的（viz/globe3d/followFocus.js：相对锚点，double 算完才落 float32）顶替它。
  // 物体摆在锚点上、顶点是相对量 —— MV 矩阵在 CPU 上按 double 乘出，平移分量只剩几十米，上传 float32 不丢精度。
  // 这里只画得到【近裁剪面以外】那截（地球这一趟，受地球遮挡）；以内那截由模型层在局部那一趟画（同一份顶点、同一张平面切开）。
  // spec：{ anchor:[x,y,z], segs: Float32Array（线段对，相对 anchor）| null } ＝ 跟随中（segs 空＝轨道线关着）；null ＝ 没在跟随
  let followOrb = null, followOrbOn = false
  function setFollowOrbit(spec) {
    if (followOrb) { scene.remove(followOrb); followOrb.geometry.dispose(); lineMats.delete(followOrb.material); followOrb.material.dispose(); followOrb = null }
    followOrbOn = !!spec
    if (orbRingGroup) for (const o of orbRingGroup.children) if (o.userData.orbP) o.visible = !followOrbOn
    if (!spec || !spec.segs || !spec.segs.length || !focusCfg.orbOn) return
    const o = fatSegments(spec.segs, focusCfg.orbColor, focusCfg.orbWidth, focusCfg.orbOpacity, 6)
    o.position.set(spec.anchor[0], spec.anchor[1], spec.anchor[2])
    o.frustumCulled = false
    scene.add(o)
    followOrb = o
  }
  // ===================== 聚焦星几何：预制顶点通道（Worker 池产出）=====================
  // 与 setSelectionSet 的分工：
  //   · setSelectionSet —— 逐拍现算的【少量】条目（对星覆盖聚焦特效、可见性叠加层），照旧「喂经纬度、这里算顶点」；
  //   · setFocusLanes   —— 聚焦选中集（可上万颗），顶点已在 Worker 里按【同一份】focusLanes 原语算好，
  //                        这里只建 BufferGeometry 上传，主线程逐顶点计算为零、逐颗建对象也为零。
  // shards: 每个分片一份 { orb, orbP, trk, fp, gen, fill, cone, sub, hl, hlP, dots:[{px,tint,n,buf}] }，
  //         其中 {n, buf} 是已 transfer 过来的 Float32Array 底层缓冲。
  // opt.ringBuild: 这一拍轨道圈几何有没有重建；没重建就不碰环组（它只需每拍设一次朝向）。
  let laneGroup = null, laneDotGroup = null, laneSubGroup = null, laneHlGroup = null
  function disposeLanes() {
    if (laneGroup) { for (const o of laneGroup.children) { o.geometry.dispose(); if (o.material) { lineMats.delete(o.material); retireMat(o.material) } } scene.remove(laneGroup); laneGroup = null }
    disposeGroup(laneDotGroup); laneDotGroup = null
    disposeGroup(laneSubGroup); laneSubGroup = null
    disposeGroup(laneHlGroup); laneHlGroup = null
  }
  const laneArr = (x) => (x && x.n > 0 ? new Float32Array(x.buf, 0, x.n) : null)
  // 一批预制顶点 → 一个 THREE.Points（材质口径与 buildPointLayers 逐字一致：屏幕像素尺寸 + 着色器里剔背面）
  // mask：在轨点这一层受「点精灵遮罩」管（见 setDotMask）；遮罩关着时与不传完全相同
  function lanePointsMat(tex, px, tint, mask) {
    const mat = cullBehindGlobe(new THREE.PointsMaterial({
      map: tex, color: tint, size: px, sizeAttenuation: false, transparent: true, depthTest: false, depthWrite: false, alphaTest: 0.02
    }))
    return mask && dotMaskOn ? maskPoints(mat, true) : mat
  }
  function lanePoints(pos, tex, px, tint, order, mask) {
    if (!pos) return null
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    const o = new THREE.Points(geo, lanePointsMat(tex, px, tint, mask))
    o.renderOrder = order; o._px = px
    return o
  }
  function setFocusLanes(shards, opt) {
    disposeLanes()
    if (opt && opt.ringBuild) disposeOrbRings()
    if (!shards || !shards.length) { if (opt && opt.ringBuild) orbRingItems = null; return }
    const c = focusCfg
    const g = new THREE.Group()
    const dotG = new THREE.Group(), subG = new THREE.Group(), hlG = new THREE.Group()
    const rg = (opt && opt.ringBuild) ? new THREE.Group() : null
    // ★ 线必须跨分片【合成一条】：同一 renderOrder 下 three 对透明物体按深度排序，物体个数一变排法就变 ——
    //   不合的话画面会随 Worker 数抖动（实测线交叉处 0.14% 像素）。合成后每条线通道恒是一个对象，
    //   与 setSelectionSet 那条老路逐像素一致，也与分成几片无关。线的数据量不大（7000 颗约 6 MB），合得起。
    // ★ 半透明【面】不必合：同一通道内颜色与透明度都相同，逐层混合的结果与先后无关，合了只是白拷贝一百 MB。
    const cat = (k) => {
      let n = 0
      for (const sh of shards) n += (sh[k] && sh[k].n) || 0
      if (!n) return null
      if (shards.length === 1) return laneArr(shards[0][k])
      const out = new Float32Array(n)
      let o = 0
      for (const sh of shards) { const a = laneArr(sh[k]); if (a) { out.set(a, o); o += a.length } }
      return out
    }
    const line = (grp, a, color, w, op) => { if (a) grp.add(fatSegments(a, color, w, op, 6)) }
    const face = (a, color, op, order, stencil) => { if (a) g.add(fillMesh(a, color, op, order, stencil)) }
    if (rg) {
      line(rg, cat('orb'), c.orbColor, c.orbWidth * 0.77, c.orbOpacity * 0.56)   // 非主选收一档（与 setSelectionSet 同口径）
      // 主选那条打上标记：跟随主星时让位给 setFollowOrbit 那条精确的（见那边）
      const aP = cat('orbP')
      if (aP) { const o = fatSegments(aP, c.orbColor, c.orbWidth, c.orbOpacity, 6); o.userData.orbP = true; o.visible = !followOrbOn; rg.add(o) }
    }
    line(g, cat('trk'), c.trkColor, c.trkWidth, c.trkOpacity)
    line(g, cat('fp'), c.fpColor, c.fpWidth, c.fpOpacity)
    line(g, cat('gen'), c.coneGenColor, c.coneGenWidth, c.coneGenOpacity)
    for (const sh of shards) {
      // 层序与 setSelectionSet 一致：填充 4.2（Polygon 之上、GRD 覆盖场之下）、锥面 5.5（覆盖场之上、数据线之下）
      face(laneArr(sh.fill), c.fpFillColor, c.fpFillOpacity, 4.2, 'mark')
      face(laneArr(sh.swath), c.trkFillColor, c.trkFillOpacity, 4.21, 'clip')   // 轨迹面带面：紧贴覆盖圈填充之上，模板 clip 不叠色
      face(laneArr(sh.cone), c.coneFaceColor, c.coneFaceOpacity, 5.5)
    }
    // ★ 点层与线同一条理由，也必须跨分片合成一个：这些图标半透明、且 depthTest 关（背面剔除在着色器里做），
    //   叠在一起时结果取决于画的先后；对象个数一随分片数变，three 对同 renderOrder 透明物体的深度排序就变，
    //   同一批星画出来的图便随 Worker 数抖动 —— 实测 400 颗密排 0.995% 的像素不一样（最大通道差 106），
    //   差异点全落在星下点图标 / 高亮环 / 在轨点这三层上。合并之后与单片（就地档）逐像素相同。
    //   在轨点按「像素大小|染色」分桶合（主选与非主选大小不同，是两个桶，不能混成一批）。
    const dotBuckets = new Map()
    for (const sh of shards) for (const d of (sh.dots || [])) {
      const a = laneArr(d)
      if (!a) continue
      const key = d.px + '|' + d.tint
      let b = dotBuckets.get(key)
      if (!b) { b = { px: d.px, tint: d.tint, parts: [], n: 0 }; dotBuckets.set(key, b) }
      b.parts.push(a); b.n += a.length
    }
    for (const b of dotBuckets.values()) {
      let pos = b.parts[0]
      if (b.parts.length > 1) { pos = new Float32Array(b.n); let o = 0; for (const a of b.parts) { pos.set(a, o); o += a.length } }
      const disc = lanePoints(pos, discTex(), b.px, b.tint, 7, true); if (disc) dotG.add(disc)
      const ring = lanePoints(pos, dotRing(), b.px, 0xffffff, 7.1, true); if (ring) dotG.add(ring)
    }
    { const o = lanePoints(cat('sub'), focusSatTexture(), Math.max(2, Number(c.subPx) || FOCUS_SAT_PX), Number.isFinite(c.subColor) ? c.subColor : 0xffffff, 17); if (o) subG.add(o) }
    const hpx = Math.max(2, Number(c.ringPx) || 26)
    { const o = lanePoints(cat('hl'), ringTex, hpx * 0.82, 0xffffff, 20); if (o) hlG.add(o) }
    { const o = lanePoints(cat('hlP'), ringTex, hpx, 0xffffff, 20); if (o) hlG.add(o) }
    if (g.children.length) { laneGroup = g; scene.add(g) }
    if (dotG.children.length) { laneDotGroup = dotG; scene.add(dotG) }
    if (subG.children.length) { laneSubGroup = subG; scene.add(subG) }
    if (hlG.children.length) { laneHlGroup = hlG; scene.add(hlG) }
    if (rg) { if (rg.children.length) { rg.quaternion.setFromAxisAngle(ORB_AXIS, orbRingSpin); orbRingGroup = rg; scene.add(rg) } orbRingItems = null }
  }
  function clearSelectionGeom() { setOrbit(null); setGroundTrack(null); setFootprint(null); setHighlight(null); disposeSelSet(); selItems = null; anchoredDirty.sel = false; putNearLines('sel', null); disposeLanes(); setOrbitRingSet(null) }

  // 正对给定方向。定位在轨目标时，相机要留在目标与近裁剪面之外。
  function faceTo(vec, minDistance = 0) {
    if (!vec || followDriver) return   // 跟随卫星期间相机归驱动管：由页面先退出跟随再摆位
    clearFollow()   // 搜索定位 / 聚焦：绝对摆位，丢掉欠着的拖动命令
    const dist = Math.max(camera.position.length(), minDistance)
    if (minDistance > 0) {
      controls.target.set(0, 0, 0)
      if (zoomTarget < minDistance) { zoomTarget = minDistance; reportZoom() }
    }
    camera.position.copy(vec).normalize().multiplyScalar(dist)
    controls.update()
  }
  // 键盘方向键：绕地心步进旋转（dAz 水平/经向、dPol 垂直/纬向，弧度）。保持相机距离，
  // phi 夹在两极附近避免翻面。与 faceTo 一样直接改相机位后 update()。
  const _rotSph = new THREE.Spherical()
  const _rotOff = new THREE.Vector3()
  // 绕地心步进旋转的球坐标数学（方向键 rotateBy 用）。返回 true 表示 φ 被两极钳住了。
  function spinCam(dAz, dPol) {
    _rotOff.copy(camera.position).sub(controls.target)
    _rotSph.setFromVector3(_rotOff)
    _rotSph.theta += (dAz || 0)
    const want = _rotSph.phi + (dPol || 0)
    _rotSph.phi = Math.max(1e-4, Math.min(Math.PI - 1e-4, want))
    _rotOff.setFromSpherical(_rotSph)
    camera.position.copy(controls.target).add(_rotOff)
    return _rotSph.phi !== want
  }
  function rotateBy(dAz, dPol) {
    if (!dAz && !dPol) return
    // 跟随卫星：方向键绕主星转局部相机（同左键拖），地球相机由驱动下一帧推出
    if (followDriver) { if (followDriver.rotateBy) followDriver.rotateBy(dAz, dPol); return }
    spinCam(dAz, dPol)
    controls.update()
  }
  function setDragDamping(p) { followTau = tauFor(p) }

  // ===================== 地球自转：惯性视角 / 相机跟随 =====================
  // 场景是【地固】的（地球网格静止，卫星 SGP4 → ECI → eciToEcf 落到地固系，晨昏线同一 GMST），
  // 所以「地球在转」这件事只能由相机来表达 —— 与 Cesium Sandcastle 的 ICRF 示例同一思路：
  // 场景照旧在地固系画，每拍给相机套一次 ECI↔ECEF 的增量。两档：
  //   'fixed'    相机跟随：相机固定在地固系，地面不动（逐位等于改造前不勾自转时的画面）
  //   'inertial' 惯性视角（出厂）：相机在地固系里以 −ΔGMST 绕极轴退 → 看上去地球东转 15.041°/h，
  //              GEO 星跟着地面走，LEO 轨道面 / 聚焦星轨道圈在屏上不动
  // ★ 轴与符号【照抄】聚焦星轨道圈：圈用 setFromAxisAngle(ORB_AXIS, 参考 gmst − 当前 gmst)，
  //   相机每拍累加 −(当前 − 上一拍)，两者同轴同号 —— 于是惯性档下轨道圈相对屏幕静止（这正是验收判据）。
  //   符号若写反，圈会以两倍速度反跑。
  let frameMode = 'fixed', lastGmst = null   // 出厂值在 stores/viewPrefs.js，建场后由页面 setFrameMode 推进来
  const _spinQ = new THREE.Quaternion()
  // 切档不跳：只记模式，增量从下一拍起施加（lastGmst 在两档都每拍记录）
  function setFrameMode(m) { frameMode = m === 'inertial' ? 'inertial' : 'fixed' }
  // 每拍一次，由 refreshPositions 调（两条分支都要调）。gmst = 本拍时刻的 gstime（弧度）。
  // ★ 只在时钟回调里施加，绝不在帧间插值 —— 插值就是「星在 t、地在 t+δ」同框，simClock 明令禁止。
  //   增量落在 holdFrames 闸内，与本拍星位同一帧上屏。
  // ★ 直接改 camera.position 即可：controls.update() 每帧都从 camera.position 重算球坐标，
  //   用户拖动的 _sphericalDelta 自然叠加在其上，无需碰 OrbitControls 的私有量。
  function setEarthSpin(gmst) {
    if (!Number.isFinite(gmst)) return
    if (frameMode === 'inertial' && lastGmst != null) {
      const d = spinDelta(lastGmst, gmst)   // wrapToPi：拖游标跳 3 天不转三圈（多转的整圈画面上不可区分）
      if (d) {
        _spinQ.setFromAxisAngle(ORB_AXIS, -d)
        if (followDriver && followSaved) {
          // 跟随卫星期间活相机归驱动管；惯性档照样累加到【进入前保存的位姿】上 —— 退出时地球不跳一个角度
          followSaved.pos.applyQuaternion(_spinQ)
          followSaved.target.applyQuaternion(_spinQ)
          followSaved.quat.premultiply(_spinQ)
        } else {
          camera.position.applyQuaternion(_spinQ)
          controls.target.applyQuaternion(_spinQ)   // target 恒为原点（enablePan=false），一并转只是为了通用
        }
      }
    }
    lastGmst = gmst
  }

  // ===================== GEO 卫星覆盖（仿小程序卫星覆盖，移到 3D 地球） =====================
  let covGroup = null
  // 覆盖用小标签（波束名）：白字描边，depthTest 开 -> 背面被地球遮挡
  function covLabelCanvas(text, color, bold) {
    const fs = 50, pad = 8, font = `${bold ? 'bold ' : ''}${fs}px ${UI_FONT}`, c = document.createElement('canvas')
    let x = c.getContext('2d'); x.font = font
    c.width = Math.ceil(x.measureText(text).width) + pad * 2; c.height = fs + pad * 2
    x = c.getContext('2d'); x.font = font; x.textBaseline = 'middle'; x.textAlign = 'center'
    // 文字描边套色(casing)：沿字形勾一圈与底色同调的窄边——专业制图标准，密集时也清晰，不用底色色块
    x.lineJoin = 'round'; x.miterLimit = 2
    x.lineWidth = CASE_K * fs * curHaloK(); x.strokeStyle = curHalo(); x.strokeText(text, c.width / 2, c.height / 2)   // 与 2D 的 CASE_K 同一档；色与粗细随底色
    x.fillStyle = color || '#ffffff'; x.fillText(text, c.width / 2, c.height / 2)
    return c
  }
  function makeCovLabel(text, hpx, color, bold) {
    const c = covLabelCanvas(text, color, bold)
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace
    const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: true, depthWrite: false, transparent: true }))
    const s = hpx || 0.03; spr.scale.set((c.width / c.height) * s, s, 1)
    return spr
  }
  // 标记层标注贴图缓存：setMarkers 每拍重建（仰角要刷新），站名与多半没变的仰角串不必每拍现画画布 + 上传纹理 ——
  // 200 站时这一项占主线程一成以上（strokeText）。键 = 文字 + 颜色 + 字重 + 套边色 / 粗细（随底色）；贴图打 _shared（disposeGroup 跳过），
  // 每轮 setMarkers 末尾放掉本轮没用到的。画法与 makeCovLabel 同一段 covLabelCanvas（画面逐像素不变）；别的调用方照旧每次现画。
  const mkLabelCache = new Map(), texUsedMkL = new Set()
  let mkLabelCaching = false
  function cachedCovLabel(text, hpx, color, bold, cache = mkLabelCache, used = texUsedMkL) {
    const key = text + '|' + (color || '#ffffff') + '|' + (bold ? 1 : 0) + '|' + curHalo() + '|' + curHaloK()
    used.add(key)
    let t = cache.get(key)
    if (!t) {
      const c = covLabelCanvas(text, color, bold)
      t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t._shared = true; t._lar = c.width / c.height
      cache.set(key, t)
    }
    const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: true, depthWrite: false, transparent: true }))
    const s = hpx || 0.03; spr.scale.set(t._lar * s, s, 1)
    return spr
  }
  // 峰值点标记＝细十字（对齐 SATSOFT §11.1 Contour Dialog 的 Beam Peak Label「+」）：叉心就是那个点，
  // 两条细臂不遮挡下面的等值线/填充——实心圆点会把它标的那一小块盖掉，且看不出准确落点在哪。
  // ★ 必须用 fatSegments 画，不能用贴图精灵：LineMaterial 的 linewidth 在 worldUnits:false 下是【屏幕
  //   像素】，放大只变长不变粗；贴图版的笔画是纹理里的固定比例，跟着尺寸一起放大，缩放几档后就成了一个
  //   又粗又笨的实心加号（SATSOFT 的十字自始至终是一根细线）。线宽与等值线同档，看上去就是「画在图上的
  //   一个十字」而不是贴上去的符号；也因此不再需要深色套边——等值线自己也没有。
  // 两条臂躺在当地切平面（东/北向），span = 十字全长（世界尺寸，与 makeCovLabel 的 hpx 同一套尺度）。
  // ★ 2D 平面图那份在 flatCoverage.drawFieldOverlays / cross()，尺寸律与线宽必须与此处一致。
  const CROSS_W = 1.3            // 十字线宽（屏幕 px），与等值线默认 1.2 同档
  const _cu = new THREE.Vector3(), _ce = new THREE.Vector3(), _cn = new THREE.Vector3()
  const _CY = new THREE.Vector3(0, 1, 0)
  function makeCovCross(anchor, span, color) {
    _cu.copy(anchor).normalize()
    _ce.crossVectors(_CY, _cu)
    if (_ce.lengthSq() < 1e-12) _ce.set(1, 0, 0)   // 正对极点：参考轴退化，换一根
    _ce.normalize()
    _cn.crossVectors(_cu, _ce).normalize()
    const h = span * 0.5
    const ex = _ce.x * h, ey = _ce.y * h, ez = _ce.z * h
    const nx = _cn.x * h, ny = _cn.y * h, nz = _cn.z * h
    return fatSegments([
      anchor.x - ex, anchor.y - ey, anchor.z - ez, anchor.x + ex, anchor.y + ey, anchor.z + ez,
      anchor.x - nx, anchor.y - ny, anchor.z - nz, anchor.x + nx, anchor.y + ny, anchor.z + nz
    ], color != null ? color : 0xffffff, CROSS_W, 1, 11)
  }
  // 十字全长 = boreSize × 此常量（世界尺寸）。默认 boreSize=0.5 → 0.012 ≈ 9 px，与默认峰值字号(5→7px)
  // 的比例正是 SATSOFT 图上那个「叉略大于读数字高」的观感。2D 侧同值（换算 px = 世界尺寸 × 750 × zf）。
  const BORE_SPAN = 0.024
  function clearCoverage() {
    if (!covGroup) return
    covGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { lineMats.delete(o.material); if (o.material.map) o.material.map.dispose(); o.material.dispose() } })
    scene.remove(covGroup); covGroup = null
  }
  // spec: { lines:[{p:[[lon,lat]...], color, width?, opacity?, closed?}], dots:[{lon,lat}], bores:[{lon,lat,satLon}], labels:[{lon,lat,text,hpx?,color?,alt?}], sats:[{lon,name}], dotR? }
  function setCoverage(spec) {
    clearCoverage()
    if (!spec) return
    const g = new THREE.Group()
    for (const ln of (spec.lines || [])) {
      if (!ln.p || ln.p.length < 2) continue
      const pts = ln.p.map(([lon, lat]) => llaToVec(lat, lon, 0).multiplyScalar(1.0005))
      if (ln.closed !== false) pts.push(pts[0].clone())
      g.add(fatStrip(pts, ln.color, ln.width || 1.6, ln.opacity != null ? ln.opacity : 0.95, 6))
    }
    // 波束中心 -> 所属卫星(GEO)的连线（多星时各成扇形；独立于选中/聚焦）
    for (const b of (spec.bores || [])) {
      if (b.satLon == null) continue
      g.add(fatStrip([llaToVec(0, b.satLon, 35786), llaToVec(b.lat, b.lon, 0).multiplyScalar(1.0012)], 0xffb14a, 1.0, 0.3, 5))
    }
    const dotR = spec.dotR || 0.007
    for (const d of (spec.dots || [])) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(dotR, 10, 10), new THREE.MeshBasicMaterial({ color: 0xffffff }))
      dot.position.copy(llaToVec(d.lat, d.lon, 0).multiplyScalar(1.0012)); g.add(dot)
    }
    for (const l of (spec.labels || [])) {
      const spr = makeCovLabel(l.text, l.hpx, l.color, !!l.bold)
      spr.position.copy(llaToVec(l.lat, l.lon, l.alt != null ? l.alt : 130)); spr.renderOrder = 12; g.add(spr)
    }
    // 卫星名称标签：贴在卫星正上方（sprite.center 上移，紧贴星点；不再画菱形本体，高亮由 selectSat 的环负责）
    for (const s of (spec.sats || [])) {
      if (s.lon == null || !s.name) continue
      const spr = makeCovLabel(s.name, undefined, undefined, !!s.bold)
      spr.position.copy(llaToVec(0, s.lon, 35786))
      spr.center.set(0.5, -0.45)
      spr.renderOrder = 13; g.add(spr)
    }
    covGroup = g; scene.add(g)
  }

  // ===================== 晨昏效果 / 晨昏线（地图设置 · 宇宙空间）=====================
  // 两件拆开：晨昏效果 = 夜区柔和压暗（setNightShade），晨昏线 = 分界线（setTerminator）。各自的网格 / 材质、各自清。
  //
  // 晨昏效果的几何是以「反日下点」为心、张角 90° 的球冠 —— 正好是 three.js SphereGeometry 的 thetaLength=π/2，
  // 零自定义三角化：建一个半球壳，再把它的 +Y 轴转到反日下点方向即可。球背面那半由深度测试自然剔除
  //（陆/海球写深度，夜区壳 depthWrite=false 只读），无需手工裁剪。
  // 壳上每个片元的不透明度按【太阳高度角 h】连续取，不是硬边半球罩：壳的局部 +Y 就是反日方向，故 sin h = −ŷ·p̂ ——
  // 着色器只用片元自己的局部坐标，不要太阳 uniform；h 从 0° 到 −18° 走 terminator.nightRamp 那条 smoothstep
  //（与平面图栅格逐字同一条曲线）。壳边（h = 0）不透明度恰为 0，与晨昏线严丝合缝、没有台阶。
  //
  // 渲染序 4.5：压在数据层（GRD 覆盖 5 / 等值线·波束·轨迹 6 / 经纬网 6.3 / 国界 6.5）【之下】。
  // 夜区是「打光」不是「数据」——它只该压暗底图，不该把覆盖场和等值线一起蒙灰、更不该盖住地理骨架。
  // 地球本身用 MeshBasicMaterial 不打光（见 :414），故这里走独立叠加层而非真实光照。
  //
  // ★ 半径与细分是【一对必须一起算】的参数，别单独调其中一个：
  //   陆地网格顶点严格在半径 1.0，但按 MAXSEG=3° 细分后三角形是弦，面心下陷到约 0.9996。
  //   夜区壳同理有弦切下陷 sag = 1 − cos(δ)，δ＝格子半对角。壳的【最低点】必须仍高于陆地的【最高点】1.0，
  //   否则两套疏密不同的球面剖分互相穿插 → 斜向摩尔纹条纹（v1.3.9 首版 R=1.0002 + 96×48 就是这么翻的：
  //   δ≈2.1° → 最低仅 0.99953，比陆地顶点还低 4.7e-4）。
  //   现取 R=1.0008 + 180×45：δ=√(1²+1²)=1.414° → sag=3.0e-4 → 最低 1.00050，比陆地高 5.0e-4，够。
  //   R 也不能一味加大：1.0008 相当于 5 km 高，再高地平处会看出夜区与地表错开的视差。
  //   另加 polygonOffset 朝相机偏一点作保险。这条不变式由 packages/core/test/terminatorRender.test.mjs 守着。
  const TERM_CAP_R = 1.0008, TERM_CAP_W = 180, TERM_CAP_H = 45
  const TERM_LINE_R = 1.0012   // 分界线：压在夜区壳之上（壳最高 1.0008），也远高于陆地
  const TERM_UP = new THREE.Vector3(0, 1, 0)
  let termGroup = null, termLine = null, termCap = null
  function clearTerminator() {
    if (!termGroup) return
    termGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { lineMats.delete(o.material); o.material.dispose() } })
    scene.remove(termGroup); termGroup = null; termLine = null; termCap = null
  }
  // 线：材质常驻（regMat 登记进 lineMats 由 resize 统一更新分辨率），几何每次重建——
  // 720 点的重建成本可忽略，且避免 LineGeometry.setPositions 反复换 buffer 留下不回收的 GPU 缓冲。
  // 晨昏线自带的夜区阴影（termCap）：硬边半球冠、整个夜半球一个不透明度 —— v1.4.13「夜区遮罩」原样。
  // 与晨昏效果的柔和壳同一副半径 / 细分（上面那条不变式）、同一渲染序 4.5；两者二选一由页面定
  //（晨昏效果勾着时这里收到 shadeOpacity 0），不叠两层。球冠几何只建一次，随时刻只改 quaternion。
  function ensureTerminator() {
    if (termGroup) return
    termGroup = new THREE.Group()
    termCap = new THREE.Mesh(
      new THREE.SphereGeometry(TERM_CAP_R, TERM_CAP_W, TERM_CAP_H, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: 0x0a1120, transparent: true, opacity: 0.42, depthWrite: false,
        side: THREE.FrontSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4   // FrontSide 的缘由见晨昏效果那段
      })
    )
    termCap.renderOrder = 4.5
    termCap.visible = false
    termGroup.add(termCap)
    termLine = new Line2(new LineGeometry(), regMat(new LineMaterial({
      color: 0xffd27a, linewidth: 1.2, transparent: true, opacity: 0.75, worldUnits: false, depthWrite: false
    })))
    termLine.renderOrder = 6.2
    termGroup.add(termLine)
    scene.add(termGroup)
  }
  // 晨昏线。date = UTC 时刻（跟随时间轴，非系统时钟）；传 null 清层。
  // opts: { lineColor, lineWidth, lineOpacity, shadeColor, shadeOpacity, steps }
  //   shadeOpacity > 0 才画夜区阴影（缺省不画）；line:false 同 null —— 老调用口径。晨昏效果的柔和夜区归 setNightShade
  function setTerminator(date, opts) {
    const o = opts || {}
    if (!date || o.line === false) { clearTerminator(); return }
    ensureTerminator()
    const sh = Number(o.shadeOpacity) > 0 ? Math.min(1, Number(o.shadeOpacity)) : 0
    termCap.visible = sh > 0
    if (sh > 0) {
      const { anti } = solarGeometry(date instanceof Date ? date : new Date(date))
      // SphereGeometry 的 theta 自 +Y 起算 → 把 +Y 转到反日下点方向，球冠即罩住整个夜半球
      termCap.quaternion.setFromUnitVectors(TERM_UP, llaToVec(anti.lat, anti.lon, 0).normalize())
      if (Number.isFinite(o.shadeColor)) termCap.material.color.setHex(o.shadeColor)
      termCap.material.opacity = sh
    }
    termLine.visible = !(o.lineOpacity <= 0)   // 线透明度 0（老存档「只开夜区遮罩」迁移过来的）：省一次画线
    const ring = terminatorRing(date, o.steps || 720)
    const flat = new Array((ring.length + 1) * 3)
    for (let i = 0; i <= ring.length; i++) {
      const p = ring[i % ring.length]   // 末点回到首点即闭合
      const v = llaToVec(p.lat, p.lon, 0).multiplyScalar(TERM_LINE_R)
      flat[i * 3] = v.x; flat[i * 3 + 1] = v.y; flat[i * 3 + 2] = v.z
    }
    termLine.geometry.dispose()
    const g = new LineGeometry(); g.setPositions(flat)
    termLine.geometry = g
    if (o.lineColor != null) termLine.material.color.setHex(o.lineColor)
    if (o.lineWidth != null) termLine.material.linewidth = o.lineWidth
    if (o.lineOpacity != null) termLine.material.opacity = o.lineOpacity
  }
  // —— 晨昏效果 ——
  // 颜色按 sRGB 原值进着色器（不走 THREE.Color 的线性化）：ShaderMaterial 的输出不做色彩空间换算，
  // 与原 MeshBasicMaterial 球冠「0x0a1120 就显示成 0x0a1120、在显示空间里按不透明度混合」同一口径，也与 2D 的 CSS 色同值。
  const NIGHT_VERT = 'varying vec3 vP;\nvoid main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }'
  const NIGHT_FRAG = 'uniform vec3 uColor;\nuniform float uOpacity;\nvarying vec3 vP;\n' + NIGHT_RAMP_GLSL +
    '\nvoid main() { gl_FragColor = vec4(uColor, uOpacity * nightRamp(-normalize(vP).y)); }'
  let nightMesh = null
  const _nsV = new THREE.Vector3()
  function clearNightShade() {
    if (!nightMesh) return
    scene.remove(nightMesh); nightMesh.geometry.dispose(); nightMesh.material.dispose(); nightMesh = null
  }
  // 球冠几何【只建一次】：它随时刻变的只有朝向，改 quaternion 即可（实时每秒一次、拖时间轴每帧一次）。
  // t：UTC 时刻（Date / 毫秒）或太阳方向（场景轴 [x,y,z] / Vector3）；null 清层。
  // o：{ color: 0xRRGGBB（sRGB，与平面图同值）, opacity: 0..1（夜区最深处的不透明度） }
  function setNightShade(t, o) {
    if (t == null || t === false) { clearNightShade(); return }
    if (!nightMesh) {
      nightMesh = new THREE.Mesh(
        new THREE.SphereGeometry(TERM_CAP_R, TERM_CAP_W, TERM_CAP_H, 0, Math.PI * 2, 0, Math.PI / 2),
        new THREE.ShaderMaterial({
          uniforms: { uColor: { value: new THREE.Vector3(0.012, 0.031, 0.078) }, uOpacity: { value: 0.72 } },
          vertexShader: NIGHT_VERT, fragmentShader: NIGHT_FRAG,
          transparent: true, depthWrite: false,
          // FrontSide（非 DoubleSide）：始终从球外看，只会看到壳的外面；用 DoubleSide 则地平附近掠射的
          // 视线会穿过壳两次、叠两遍 alpha，沿晨昏线压出一条更暗的假边。
          side: THREE.FrontSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4
        })
      )
      nightMesh.renderOrder = 4.5
      scene.add(nightMesh)
    }
    if (Array.isArray(t)) _nsV.set(-t[0], -t[1], -t[2])
    else if (t && t.isVector3) _nsV.copy(t).negate()
    else {
      const { anti } = solarGeometry(t instanceof Date ? t : new Date(t))
      _nsV.copy(llaToVec(anti.lat, anti.lon, 0))
    }
    // SphereGeometry 的 theta 自 +Y 起算 → 把 +Y 转到反日下点方向，球冠即罩住整个夜半球
    nightMesh.quaternion.setFromUnitVectors(TERM_UP, _nsV.normalize())
    if (o) {
      const u = nightMesh.material.uniforms
      if (Number.isFinite(o.color)) u.uColor.value.set(((o.color >> 16) & 255) / 255, ((o.color >> 8) & 255) / 255, (o.color & 255) / 255)
      if (Number.isFinite(o.opacity)) u.uOpacity.value = Math.max(0, Math.min(1, o.opacity))
    }
  }

  // ===================== 宇宙空间：星空 / 大气辉光 / 太阳 / 月球（见 spaceFx.js）=====================
  // o = null：总开关关 —— spaceFx 整个放掉、背景回到 0x070b12，地球那一趟之后一个像素都不多画（与没有这一层时逐像素相同）。
  // o = { date, stars: {gain}|null, planets: {gain}|null, atmo: {gain}|null, sun: {glare}|null, moon: {scale}|null }：总开关开 —— 背景纯黑太空，各件按各自开关懒建 / 拆。
  // 页面每拍带 date 调一次：太阳方向、GMST、月球位置与姿态取同一时刻（terminator.solarGeometry / gstime / lunar.js —— 与晨昏效果、晨昏线、星位同一口径）。
  // 画在第二趟（见 renderFrame）：普通球面视图与跟随卫星视图同一套，跟随只换相机。
  // 例外：大气辉光与月球挂进本场景、在地球那一趟里画（不透明队列、排在底图之后与一切透明数据层之前；spaceFx 放掉时一并摘走）。
  const BG_SPACE_OFF = 0x070b12
  let spaceFx = null
  function setSpace(o) {
    if (!o) {
      if (spaceFx) { spaceFx.dispose(); spaceFx = null; scene.background.setHex(BG_SPACE_OFF) }
      return
    }
    // 传地球场景：大气挂进来、在地球那一趟里画；夜区压暗程度给星空的自动曝光估画面亮度（晨昏效果关 = 0 = 地球全亮）
    if (!spaceFx) { spaceFx = createSpaceFx(renderer, scene, () => (nightMesh ? nightMesh.material.uniforms.uOpacity.value : 0)); scene.background.setHex(0x000000) }
    spaceFx.setStars(o.stars || null)
    spaceFx.setAtmosphere(o.atmo || null)
    spaceFx.setSun(o.sun || null)
    spaceFx.setMoon(o.moon || null)
    spaceFx.setPlanets(o.planets || null)
    if (o.date != null) {
      const d = o.date instanceof Date ? o.date : new Date(o.date)
      const sub = solarGeometry(d).sub
      // 月球（勾着才算）：月心与月面姿态换到场景轴（moonSceneState）
      const p = o.moon ? moonPosition(d) : null
      spaceFx.setTime(llaToVec(sub.lat, sub.lon, 0).normalize(), gmstOf(d), p ? moonSceneState(p, moonBodyToEcef(d, p), sunDistanceKm(d)) : null, d)
    }
  }

  // ===================== GRD 覆盖（独立图层：填充面 + 等值线，与烘焙 setCoverage 互不干扰） =====================
  // fillBands=[{color:[r,g,b], verts:Float64Array[x,y,...], counts:Int32Array}]（分带填充扁平几何，可空）；segGroups=[{segs:[[[lon,lat],[lon,lat]]...], color, width, opacity}]（逐档等值线，可空）；
  // opts={alpha}。整层一个 group，重设即整体替换。
  let covFieldGroup = null
  let covLayers = new Map()   // 层 id → { group, li }：每个覆盖层(天线·波束)独立子组，支持拖拽时按层增量重建
  let covOpts = {}
  function disposeCovGroup(grp) {
    grp.traverse((o) => {
      if (o.geometry) o.geometry.dispose()
      if (!o.material) return
      for (const m of (Array.isArray(o.material) ? o.material : [o.material])) {   // 分带填充逐档一个材质 → 材质是数组
        lineMats.delete(m); if (m.map) m.map.dispose(); m.dispose()
      }
    })
  }
  function clearCoverageField() {
    covRayList = null; anchoredDirty.cov = false; putNearLines('cov', null)   // 跟随时视轴的近截随它一起撤
    if (!covFieldGroup) return
    covRayGroup = null                 // 视轴子组挂在 covFieldGroup 下，随它一起被 disposeCovGroup 收走
    disposeCovGroup(covFieldGroup)
    scene.remove(covFieldGroup); covFieldGroup = null; covLayers = new Map()
  }

  // ===== STK Coverage 覆盖分析【专用通道】：独立于 GRD 覆盖场(setCoverageField/covFieldGroup)，互不覆写。=====
  // 一张 FOM 分带热力图（各胞元四角多边形上色），复用 makeFill/updateFill（贴球细分 + 持久缓冲）。
  // 静态快照：随算随画、不随时间轴每帧重建。renderOrder 略低于 GRD 覆盖(5) → 二者同显时 GRD 天线足迹在其上。
  let covGridGroup = null, covGridFill = null
  function clearCovGrid() {
    if (!covGridGroup) return
    disposeCovGroup(covGridGroup); scene.remove(covGridGroup); covGridGroup = null; covGridFill = null
  }
  function setCovGrid(layer, opts) {
    clearCovGrid()
    if (!layer || !layer.fillBands || !layer.fillBands.length) return
    const alpha = opts && opts.alpha != null ? opts.alpha : 0.82
    const g = new THREE.Group()
    covGridFill = makeFill(alpha)
    covGridFill.mesh.renderOrder = 4.9
    updateFill(covGridFill, layer.fillBands, alpha, 1.00058)
    g.add(covGridFill.mesh)
    covGridGroup = g; scene.add(g)
  }
  function setCovGridAlpha(a) { if (covGridFill) covGridFill.setAlpha(a) }

  // ===== 对星覆盖分析【轨道壳层专用通道】：波束打在球壳上的分带填充 + 等值线。=====
  // 与 GRD 对地覆盖(covFieldGroup)、STK Coverage(covGridGroup) 三条通道互不覆写，同屏可叠。
  // 层 L = { id, R(壳层地心半径 km), fillBands, segGroups, bore, name }：
  //   · 顶点是【地心】经纬度（壳层本就是地心球，llaToVec 也是纯地心球，两边同源，喂进去精确落在壳面）；
  //   · 且【已在参数域预细分】→ updateFill 走 preTess=true 跳过经纬度域细分（跨极点/接缝的坑见那边注释）。
  // ★ 场景单位：半径 1 = RE(6371 km 平均半径)，不是 WGS84 长半轴。故壳层半径一律由 R 现算，
  //   别拿「轨道高度」直接喂 llaToVec —— 两者差 7.137 km。
  let shellGroup = null, shellLayers = new Map(), shellOpts = {}
  const shellAlt = (R) => R - RE          // R(km) → 场景 llaToVec 的 altKm
  function clearShellField() {
    if (!shellGroup) return
    disposeCovGroup(shellGroup)           // 含 sprite 纹理（material.map）一并释放
    scene.remove(shellGroup); shellGroup = null; shellLayers.clear()
  }
  // 一层的装饰（等值线 + 数值/名称/峰值标签 + 峰值点）：与对地 buildDeco 同策略——相对填充轻量，每次重建。
  function buildShellDeco(L, o) {
    const out = []
    const la = shellAlt(L.R || RE)
    for (const grp of (L.segGroups || [])) {
      if (!grp.segs || !grp.segs.length) continue
      const flat = []
      for (const sg of grp.segs) {
        const a = llaToVec(sg[0][1], sg[0][0], la), b = llaToVec(sg[1][1], sg[1][0], la)
        flat.push(a.x, a.y, a.z, b.x, b.y, b.z)
      }
      out.push(covContourLine(flat, grp, o, L))
    }
    // 数值标签：每档一处（锚点由上游按等值线环给）
    if (o.showVal || L.angleLabel) for (const grp of (L.segGroups || [])) {
      if (grp.txt == null) continue
      for (const [i, an] of (grp.labels || []).entries()) {
        const lab = L.angleLabel
        const spr = makeCovLabel(String(grp.txt), (lab?.size || o.valSize || 12) / 533, lab?.color || o.valColor || '#ffffff', lab ? lab.bold : !!o.fontBold)
        const pos = llaToVec(an[1], an[0], la)
        pos.addScaledVector(pos.clone().normalize(), spr.scale.y * 0.6)
        spr.angleAnchor = grp.anchors?.[i]
        spr.position.copy(pos); spr.renderOrder = 12; out.push(spr)
      }
    }
    // 峰值点（峰值方向与壳层的交点）+ 波束名：与对地覆盖同款（细十字 + 上方两行），只是锚在壳面上。
    // ★ b.hit=false ＝ 峰值方向压根没打到这层壳（相切兜底点不是射线真正到达的位置）：
    //   十字与峰值电平一律不画，b.lon/lat 只留作波束名的锚。
    const b = L.bore
    if (b) {
      const hit = b.hit !== false
      const anchor = llaToVec(b.lat, b.lon, la)
      const span = (o.boreSize || 0.5) * BORE_SPAN
      const crossOn = o.showBore && hit
      const peakOn = o.showPeak && hit && b.peak != null
      const peakH = (o.peakSize || 5) / 533, nameH = (o.nameSize || 16) / 533
      const lift = (crossOn ? span * 0.5 : 0) + 0.0015
      // 连线不在这儿画：对星视图的射线是【天线视轴】那一条，由 setShellRays 单独出（波束打不到壳层时也得有）
      if (crossOn) out.push(makeCovCross(anchor, span, o.boreColor || '#ffffff'))
      if (peakOn) {
        const spr = makeCovLabel(b.peak.toFixed(2), peakH, o.peakColor || '#cfd6df', !!o.fontBold)
        spr.center.set(0.5, -(lift / peakH)); spr.position.copy(anchor); spr.renderOrder = 12; out.push(spr)
      }
      if (o.showName && L.name) {
        const spr = makeCovLabel(L.name, nameH, o.nameColor || '#ffffff', !!o.fontBold)
        spr.center.set(0.5, -((lift + (peakOn ? peakH * 1.15 : 0)) / nameH))
        spr.position.copy(anchor); spr.renderOrder = 13; out.push(spr)
      }
    }
    return out
  }
  // 一层实体 { group, fill(持久填充网格), deco }：填充原地写回既有缓冲，装饰重建（对地 ensureLayerEntry 同款）。
  function ensureShellEntry(L, o, prev) {
    let entry = prev
    if (!entry) entry = { group: new THREE.Group(), fill: null, deco: [] }
    else disposeDeco(entry)
    const R = L.R || RE
    const alpha = L.alpha != null ? L.alpha : (o.alpha != null ? o.alpha : 0.55)
    if (L.fillBands && L.fillBands.length) {
      if (!entry.fill) {
        entry.fill = makeFill(alpha)
        entry.fill.mesh.renderOrder = 4.7                      // 低于 GRD 对地覆盖(5)：同屏时地表足迹压在壳层之上
        entry.group.add(entry.fill.mesh)
      }
      updateFill(entry.fill, L.fillBands, alpha, R / RE, true) // 已在参数域预细分 → 跳过经纬度域细分
    } else if (entry.fill) { entry.fill.mesh.visible = false; entry.fill.geo.setDrawRange(0, 0) }
    const deco = buildShellDeco(L, o)
    for (const d of deco) entry.group.add(d)
    entry.deco = deco
    return entry
  }
  function setShellField(layers, opts) {
    clearShellField()
    shellOpts = opts || {}
    if (!(layers || []).length) return
    shellGroup = new THREE.Group()
    scene.add(shellGroup)
    updateShellField(layers, shellOpts)
  }
  // 全量【增量】更新：按层 id 复用上一轮实体（填充网格原地写回顶点缓冲，只重建线与标签），
  // 只有真正消失的 id 才销毁。
  // ★ 时间推进走这条，不走 setShellField —— 后者是整组销毁重建（每拍 makeFill + 全量上传 + 标签纹理
  //   重烘），正是对星视图「点播放就卡」的大头。两条路出来的画面逐字一致（层内容全由 L 定，与建层路径无关）。
  function updateShellField(layers, opts) {
    if (!shellGroup) { setShellField(layers, opts); return }
    if (opts) shellOpts = opts
    const o = shellOpts, seen = new Set()
    let auto = 0
    for (const L of (layers || [])) {
      const id = L.id != null ? L.id : '#' + auto++
      const prev = shellLayers.get(id)
      const entry = ensureShellEntry(L, o, prev)
      if (!prev) { shellLayers.set(id, entry); shellGroup.add(entry.group) }
      seen.add(id)
    }
    for (const [id, e] of [...shellLayers]) {
      if (seen.has(id)) continue
      shellGroup.remove(e.group); disposeCovGroup(e.group); shellLayers.delete(id)
    }
  }
  function setShellFieldAlpha(a) { for (const e of shellLayers.values()) if (e.fill) e.fill.setAlpha(a) }

  // 壳层参照网（稀疏球面经纬格网）：等值线悬在空中没有「面」的落点，画一层极淡的格网当参照。
  // 与场数据分开成组：改指向/电平时只重建场，参照网不动。
  // list=[{R, color}]（颜色随壳层，兼列表身份色）；style={ step, latMax, width, alpha, dash } 全局一份。
  //
  // 走粗线基建（LineSegments2 + LineMaterial）而不是 LineBasicMaterial：后者的 linewidth 在 WebGL 下
  // 恒等于 1 设备像素，线宽根本调不动。代价是材质要进 lineMats（resize 时统一刷 resolution），
  // 于是 clearShellGuides 必须显式 lineMats.delete —— 漏掉就是集合泄漏 + resize 后线宽失真。
  const GUIDE_SAMP = 5                          // 折线采样步（°）：与格网间隔无关，只管球面弧够圆滑
  const GUIDE_DASH = 0.02, GUIDE_GAP = 0.012    // 虚线尺寸：场景世界单位（球半径 1 = 6371 km）
  let shellGuideGroup = null
  function clearShellGuides() {
    if (!shellGuideGroup) return
    shellGuideGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { lineMats.delete(o.material); o.material.dispose() } })
    scene.remove(shellGuideGroup); shellGuideGroup = null
  }
  function setShellGuides(list, style) {
    clearShellGuides()
    if (!list || !list.length) return
    const st = style || {}
    const step = Number(st.step) > 0 ? Number(st.step) : 30
    const latMax = Number(st.latMax) > 0 ? Math.min(Number(st.latMax), 89) : 60
    const width = Number(st.width) > 0 ? Number(st.width) : 0.8
    const alpha = st.alpha != null && Number.isFinite(Number(st.alpha)) ? Number(st.alpha) : 0.14   // 别用 Number(null)=0：会把整层网调成全透明
    const nLon = Math.max(1, Math.round(360 / step))
    const nLat = Math.floor(latMax / step)      // 纬线 = 间隔的整倍数 ∩ ±latMax（0° 赤道恒在内）
    const g = new THREE.Group()
    for (const sh of list) {
      const la = shellAlt(sh.R), pos = []
      const push = (lat, lon) => { const v = llaToVec(lat, lon, la); pos.push(v.x, v.y, v.z) }
      for (let k = 0; k < nLon; k++) {                                   // 经线：全程 −90…90
        const lon = -180 + k * step
        for (let lat = -90; lat < 90; lat += GUIDE_SAMP) { push(lat, lon); push(lat + GUIDE_SAMP, lon) }
      }
      for (let i = -nLat; i <= nLat; i++) {                              // 纬线
        const lat = i * step
        for (let lon = -180; lon < 180; lon += GUIDE_SAMP) { push(lat, lon); push(lat, lon + GUIDE_SAMP) }
      }
      const geo = new LineSegmentsGeometry(); geo.setPositions(pos)
      const mat = regMat(new LineMaterial({
        color: new THREE.Color(sh.color != null ? sh.color : 0x6b8199),
        linewidth: width, transparent: true, opacity: alpha, worldUnits: false, depthWrite: false,
        dashed: !!st.dash, dashSize: GUIDE_DASH, gapSize: GUIDE_GAP
      }))
      const ls = new LineSegments2(geo, mat)
      if (st.dash) ls.computeLineDistances()    // 虚线必做：不算线上距离，USE_DASH 分支拿不到 vLineDistance，虚线不显示
      ls.renderOrder = 4.6; ls.frustumCulled = false
      g.add(ls)
    }
    shellGuideGroup = g; scene.add(g)
  }

  // 波束射线（对星覆盖分析）：从卫星沿天线视轴射出去的一条线。与「卫星↔峰值点」的连线不同，它
  // 【不依赖有没有画出覆盖】—— 波束转到空无一物的方向时，这条线就是唯一还看得见的把手（拖拽时全靠它）。
  // list = [{ from:{lon,lat,rKm}, to:{lon,lat,rKm}, color? }]：地心经纬度 + 地心半径 km（与壳层层同一口径，
  // 半径经 shellAlt(R)=R−RE 换算成场景高度；别拿「轨道高度」直接喂 llaToVec，两者差 7.137 km）。
  let shellRayGroup = null
  function clearShellRays() {
    if (!shellRayGroup) return
    shellRayGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { lineMats.delete(o.material); o.material.dispose() } })
    scene.remove(shellRayGroup); shellRayGroup = null
  }
  let shellRayList = null
  function setShellRays(list) {
    clearShellRays()
    shellRayList = list || null; anchoredDirty.shell = false
    const near = followA ? new Map() : null   // 跟随中：离主星近的射线另出一份近截（见 followA 那段）
    if (list && list.length) {
      const g = new THREE.Group()
      for (const ry of list) {
        if (!ry || !ry.from || !ry.to) continue
        const a = llaToVec(ry.from.lat || 0, ry.from.lon, shellAlt(ry.from.rKm || RE))
        const b = llaToVec(ry.to.lat || 0, ry.to.lon, ry.to.surface ? 0 : shellAlt(ry.to.rKm || RE))
        const col = new THREE.Color(ry.color != null ? ry.color : 0xffb14a), wd = ry.width != null ? ry.width : 1.2, op = ry.opacity != null ? ry.opacity : 0.75
        if (near) { snapEndsA(a, b); if (segDist2A(a, b) < FOLLOW_NEAR_R2) pushStripSegs(nearBucket(near, col.getHex(), wd, op), [a, b]) }
        g.add(fatStrip([a, b], col, wd, op, 6))
      }
      shellRayGroup = g; scene.add(g)
    }
    putNearLines('shell', near)
  }

  // ===== 图上链路（星座 3D 主窗「链路」视图；载荷由 viz/links/useMapLinks.compute 出）=====
  // list = [{ id, color:'#rrggbb', width, sel, dir, ph, hops:[{ a:{lat,lon,altKm}, b:{lat,lon,altKm}, vis, thin?, e, de }], sats:[{lat,lon,altKm}],
  //           gpts:[{lat,lon,altKm}], cands:[{lat,lon,altKm,sel,hi}] }]
  // 每跳一段视线（被地球背面遮挡）；不可见的跳屏幕像素虚线、变淡。线由链路专用材质画（globe3d/linkLineMaterial.js）：
  // 线芯 + 末端单箭头（dir：static 静止 / flow 箭头不动、线身淡底 + 流动虚线 / off 不画箭头），尺寸按屏幕像素恒定。
  // 箭头尖停在终点符号外沿：e = 终点身份（站 / 点按标记层那枚符号的外廓 markerDisc、载具按载具图标、星 / 代表点按链路小圆点），
  // 逐段写进实例属性 instanceTip；de = false 的段不画箭头（汇聚束只留最差那条，见 useMapLinks）。
  // 星节点一枚小圆点（链路里的星不一定在点云里）。
  // Polygon / 航迹节点（多个代表点）：thin = 一束子跳里不是最差的那些 —— 细一档淡一档、箭头小一号；每条链路按（主 / thin）×（可见 / 不可见）
  // 至多四批，一批一个 draw call（几十条子跳也不多出几十个对象）；gpts = 取到的代表点（链路色小圆点）；cands = 取点编辑器开着时
  // 该节点的全部候选点（空心圈 = 未取、实心点 = 已取、hi = 悬停的那个再套一圈）。点层走屏幕像素贴图点（同 buildPointLayers 口径：
  // 着色器里剔背面），套在子 Group 里 —— rescaleMarkers 只认 linkGroup 的直接子对象（精灵），点层不能吃 _px 缩放。
  // 每拍整份重建（链路数少）；选中 / 正在建的那条加粗提亮。精灵贴图从一开始就是定尺寸画布（同 vehicleTexture 那条教训）。
  let linkGroup = null, linkDotTex = null, linkRingTex = null
  // ── 每帧回填（syncLinkMats）：全部链路材质的 uZoomK（终点符号随缩放联动的那一档，箭头尖跟着让）；
  //    流动批次（dir = 'flow'）的 uOff：虚线沿信号方向匀速 LINK_FLOW_PX_S 屏幕 px/s 走，各链路按 ph 错开相位 ──
  // 每帧只改几个量，不重建任何东西。出视频帧 / 出图时虚线停下、线身实画（同静止档）：离线逐帧没有真实时间可言，按墙钟走会一帧一跳
  const LINK_FLOW_PX_S = 28
  let linkMats = []       // 全部链路材质
  let linkFlowMats = []   // [{ m, ph }]：流动批次的材质
  function linkZoomK() { return LABEL_REF_DIST / zoomDist() }
  // uIconK：终点星画着模型图标时，箭头让的是图标的包围圆 —— 与模型图标同一个联动系数（pointZoomK；跟随中是图标的跟随档，见 zoomScale.js）
  function linkIconK() { return followDriver ? FOLLOW_ICON_K : pointZoomK(zoomDist()) }
  function parkLinkFlow() {
    const zk = linkZoomK(), ik = linkIconK()
    for (const m of linkMats) { m.uniforms.uZoomK.value = zk; m.uniforms.uIconK.value = ik }
    for (const f of linkFlowMats) { f.m.uniforms.uOff.value = 0; f.m.uniforms.uFlow.value = 0 }
  }
  function syncLinkMats(tMs) {
    if (!linkMats.length) return
    if (capture) { parkLinkFlow(); return }
    const zk = linkZoomK(), ik = linkIconK()
    for (const m of linkMats) { m.uniforms.uZoomK.value = zk; m.uniforms.uIconK.value = ik }
    const P = LINK_DASH_PERIOD
    for (const f of linkFlowMats) {
      f.m.uniforms.uOff.value = ((tMs / 1000 * LINK_FLOW_PX_S + f.ph * P) % P + P) % P
      f.m.uniforms.uFlow.value = 1
    }
  }
  // ★ 流动不跟系统「减少动态效果」（prefers-reduced-motion）走：流动是用户在软件里主动选的（出厂静止），而 Windows 关了
  //   「动画效果」时 Electron 恒报 reduce —— 跟着它走，这台机器上流动就永远动不起来（2026-10-08 用户实测「流动效果没有」即此）
  function linkSpriteTex(kind) {
    const have = kind === 'ring' ? linkRingTex : linkDotTex
    if (have) return have
    const S = 64, c = document.createElement('canvas'); c.width = c.height = S
    const g = c.getContext('2d')
    g.lineJoin = 'round'; g.strokeStyle = 'rgba(8,12,18,0.85)'; g.fillStyle = '#ffffff'
    if (kind === 'ring') {   // 空心圈：深色外垫 + 白圈（由材质 color 着色）
      g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 12, 0, Math.PI * 2)
      g.lineWidth = 14; g.stroke()
      g.lineWidth = 7; g.strokeStyle = '#ffffff'; g.stroke()
    } else {
      g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 9, 0, Math.PI * 2)
      g.lineWidth = 8; g.stroke(); g.fill()
    }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t._shared = true
    if (kind === 'ring') linkRingTex = t; else linkDotTex = t
    return t
  }
  function clearLinks() {
    if (!linkGroup) return
    disposeGroup(linkGroup); linkGroup = null   // 材质延后一帧放（每拍重建：当场放会让点层程序逐拍重编，见 retireMat）
  }
  // 卫星终点画着模型图标吗（页面给：聚焦集里有模型、模型图标开着、不是跟随的主星）→ 图标像素（默认视角下）| 0
  let linkIconPx = null
  function setLinkIconPx(fn) { linkIconPx = typeof fn === 'function' ? fn : null }
  // 端点星画着模型图标时，箭头尖停在图标【此刻屏上轮廓】沿线的外沿（页面给：(链路身份键, 链路另一端的场景坐标) → 轮廓外沿离图标中心多少 px，
  // 图标没在画 → −1；口径见 iconBatch.edgePx）。原先只让图标的包围圆（z = 2，图标按包围半径定尺寸 ≈ 半翼展）：链路不顺着翼展过来时
  // 箭头停在星外一大截（2026-10-08 用户实拍：3D 视图聚焦两颗星，星间链路）。
  // 轮廓随视角 / 缩放 / 姿态 / 太阳翼转角变：建链时把这些端点登记进 linkIconEnds（批次几何里先填包围圆兜底），出帧前逐帧回填（syncLinkIcons）
  let linkIconEdge = null
  function setLinkIconEdge(fn) { linkIconEdge = typeof fn === 'function' ? fn : null }
  const linkDotR = (sel) => (sel ? 9 : 7) * 0.5 * 27 / 32   // 链路小圆点精灵的可见半径（随缩放联动前；圆 23 + 半描边 4，见 linkSpriteTex）
  let linkIconEnds = []
  // 端点是画着模型图标的星（linkEndTip 给的 z = 2）：登记进 list（{ seg, key, other（链路另一端，场景坐标）, dot, fb（包围圆兜底）}），
  // 建完批次后补上几何 / 属性名转进 linkIconEnds
  function noteIconEnd(e, sel, tp, other, list, seg) {
    if (tp[2] === 2 && linkIconEdge && e && e.key) list.push({ seg, key: e.key, other: other.clone(), dot: linkDotR(sel), fb: tp })
  }
  // 逐帧（出帧前、叠加层本帧 update 之后）：图标在画 → 屏幕恒定口径（z = 0）、半径 = 轮廓外沿（不小于链路小圆点：图标太小淡出时露出来的是它）；
  // 不在画了 → 回包围圆兜底。变化不到 0.25 px 不重传。近场批次连同模型层的端点快照 userData.orig 一起改（fixNearLinks 每拍从快照还原）。
  // ★ 只还原自己改过的（it.mine）：跟随时近场里钉到邻星的端点归模型层逐帧摆（邻星不在图标表里，这里问到 −1），不许拿兜底去盖它
  function syncLinkIcons() {
    const zk = linkZoomK()
    for (let n = 0; n < linkIconEnds.length; n++) {
      const it = linkIconEnds[n]
      const a = it.geo.attributes[it.attr]
      if (!a) continue
      const px = Number(linkIconEdge(it.key, it.other))
      if (!(px >= 0) && !it.mine) continue
      it.mine = px >= 0
      const x = px >= 0 ? 0 : it.fb[0], y = px >= 0 ? Math.max(px, it.dot * zk) : it.fb[1], z = px >= 0 ? 0 : it.fb[2]
      const T = a.array, j = it.seg * 4
      if (T[j] === x && T[j + 2] === z && Math.abs(T[j + 1] - y) < 0.25) continue
      T[j] = x; T[j + 1] = y; T[j + 2] = z
      a.needsUpdate = true
      const O = it.geo.userData.orig && it.geo.userData.orig[it.ok]
      if (O) { O[j] = x; O[j + 1] = y; O[j + 2] = z }
    }
  }
  // 链路端点 → 场景坐标：地面端抬到地球站锚点高度（同标记层），不被地表网格吃掉；空中端（卫星 / 飞行航迹代表点）按真实高度
  function linkEndVec(p) {
    const v = llaToVec(p.lat, p.lon, p.altKm > 0 ? p.altKm : 0)
    if (!(p.altKm > 0)) v.multiplyScalar(1.0012)
    return v
  }
  // 屏幕像素贴图点（同 buildPointLayers 的材质口径），list = [{lat,lon,altKm}]
  function linkPointLayer(list, tex, px, tint, order) {
    const pos = []
    for (const p of list) { if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue; const v = linkEndVec(p); pos.push(v.x, v.y, v.z) }
    if (!pos.length) return null
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    const mat = cullBehindGlobe(new THREE.PointsMaterial({ map: tex, color: tint, size: px, sizeAttenuation: false, transparent: true, depthTest: false, depthWrite: false, alphaTest: 0.02 }))
    const o = new THREE.Points(geo, mat)
    o.renderOrder = order
    return o
  }
  // 一批链路线（LineSegments2 + 链路专用材质，一个 draw call）：segs = [a, b, a, b, …]（Vector3）；
  // tips = 每段 4 个数 → 实例属性 instanceTip（终点符号圆 + 画不画箭头，见 linkLineMaterial.js 文件头）
  function linkLineBatch(segs, tips, o, tips0) {
    const pos = []
    for (const v of segs) pos.push(v.x, v.y, v.z)
    const geo = new LineSegmentsGeometry(); geo.setPositions(pos)
    geo.setAttribute('instanceTip', new THREE.InstancedBufferAttribute(new Float32Array(tips), 4))
    if (tips0) geo.setAttribute('instanceTip0', new THREE.InstancedBufferAttribute(new Float32Array(tips0), 4))   // 起点符号圆（近场 cut 用）
    const ls = new LineSegments2(geo, regMat(createLinkLineMaterial(o)))
    ls.renderOrder = o.order
    ls.frustumCulled = false
    linkMats.push(ls.material)
    return ls
  }
  // 箭头尖要让开的终点符号圆：[圆心在终点上方多少 px, 半径 px, 联动口径]（px 均为联动系数 = 1 时的值；口径见 linkLineMaterial.js 文件头：
  //   0 屏幕恒定 / 1 随标记缩放 uZoomK / 2 随模型图标缩放 uIconK）。
  //   站 / 点 = 标记层那枚符号（markerDisc：setMarkers 时按符号外廓记下，挂了模型的按模型图标外廓）；载具 = 载具图标；
  //   星 = 画着模型图标的让图标的包围圆（图标比链路小圆点大，原先箭头半截压在图标底下），否则链路小圆点精灵（随缩放联动）；
  //   代表点 = 链路小圆点贴图点（屏幕像素恒定）。小圆点的可见半径 = 半边 × 27/32（圆 23 + 半描边 4，见 linkSpriteTex）
  function linkEndTip(e, sel) {
    const k = e && e.k
    if (k === 'st' || k === 'pt') { const d = markerDisc.get(k + ':' + e.id); if (d) return [d.off, d.r, 1] }
    if (k === 'veh') return [0, (markCfg.tjIconOn !== false ? (markCfg.tjIconPx != null ? markCfg.tjIconPx : 26) : 0) * 0.42, 1]
    const dot = linkDotR(sel)
    if (k === 'sat' && e.key && linkIconPx) { const px = Number(linkIconPx(e.key)) || 0; if (px * 0.5 > dot) return [0, px * 0.5, 2] }
    return [0, dot, k === 'gp' ? 0 : 1]
  }
  let linkList = null
  function setLinks(list) {
    clearLinks()
    linkMats = []
    linkFlowMats = []
    linkList = Array.isArray(list) ? list : null; anchoredDirty.links = false
    linkIconEnds = []
    const nearOk = nearLinksOk()
    const ng = nearOk ? new THREE.Group() : null   // 跟随中离主星近的跳（整跳交局部那一趟，见 followA 那段）
    if (!Array.isArray(list) || !list.length) { putNearLinks(null); return }
    const g = new THREE.Group()
    for (const L of list) {
      if (!L || !Array.isArray(L.hops)) continue
      const col = new THREE.Color(L.color || '#3d8bff')
      const w = (Number(L.width) > 0 ? Number(L.width) : 1.2) * (L.sel ? 1.5 : 1)
      const dir = L.dir === 'off' || L.dir === 'flow' ? L.dir : (L.dir === 'static' ? 'static' : (L.arrows === false ? 'off' : 'static'))
      const flow = dir === 'flow'
      // 四批：主跳 可见 / 不可见，一束里非最差的子跳（thin）可见 / 不可见；每段带一组 instanceTip。跟随中另有同样四批的近场版（键尾 N）
      const groups = {}
      const grp = (k) => groups[k] || (groups[k] = { s: [], t: [], t0: [], ie: [], ie0: [] })
      for (const h of L.hops) {
        if (!h || !h.a || !h.b) continue
        const va = linkEndVec(h.a), vb = linkEndVec(h.b)
        const tp = linkEndTip(h.e, L.sel), de = h.de === false ? 0 : 1
        const key = (h.thin ? 't' : 'm') + (h.vis ? 'v' : 'd')
        if (nearOk && segDist2A(va, vb) < FOLLOW_NEAR_R2) {
          // 相对锚点（double 减完才落 float32）；端点就是主星的钉在原点。终点是主星：箭头让本体（tip.z = 3，模型层把端点挪到外包盒上）；
          // 起点是主星：线从本体里出来、深度自然藏住，不必让（起点圆半径 0 = 不切）；起点是别的符号：线芯从它外沿起画（tip0）
          const ea = va.distanceToSquared(followA) <= FOLLOW_SNAP_LINK2, eb = vb.distanceToSquared(followA) <= FOLLOW_SNAP_LINK2
          const q = grp(key + 'N')
          const t0 = ea || !h.s ? null : linkEndTip(h.s, L.sel)
          // 画着模型图标的星端：逐帧让图标轮廓（见 syncLinkIcons）。下一句就地把 va / vb 改成相对锚点，先登记（存的是绝对坐标）
          if (!eb) noteIconEnd(h.e, L.sel, tp, va, q.ie, q.t.length / 4)
          if (t0) noteIconEnd(h.s, L.sel, t0, vb, q.ie0, q.t0.length / 4)
          q.s.push(ea ? new THREE.Vector3() : va.sub(followA), eb ? new THREE.Vector3() : vb.sub(followA))
          if (eb) q.t.push(0, 0, 3, de); else q.t.push(tp[0], tp[1], tp[2], de)
          if (!t0) q.t0.push(0, 0, 0, 0)
          else q.t0.push(t0[0], t0[1], t0[2], 1)
        } else {
          const q = grp(key)
          noteIconEnd(h.e, L.sel, tp, va, q.ie, q.t.length / 4)   // 画着模型图标的星端：逐帧让图标轮廓（见 syncLinkIcons）
          q.s.push(va, vb)
          q.t.push(tp[0], tp[1], tp[2], de)
        }
      }
      for (const k of ['td', 'tv', 'md', 'mv', 'tdN', 'tvN', 'mdN', 'mvN']) {   // 先画淡的、后画主的（压在上面）
        const gq = groups[k]
        if (!gq || !gq.s.length) continue
        const thin = k[0] === 't', vis = k[1] === 'v', near = k.length > 2, ww = thin ? w * 0.7 : w
        // 箭头尺寸随线宽、细线放大（同 2D linkArrowDims）：线宽 1.2 → 长 9.1、半宽 3.6
        const o = {
          color: col, core: ww / 2, dash: !vis,
          coreA: vis ? (thin ? (L.sel ? 0.7 : 0.55) : (L.sel ? 1 : 0.9)) : (thin ? 0.3 : 0.45),
          arrow: dir !== 'off', arrowA: (thin ? 0.85 : 1) * (vis ? 1 : 0.5),
          arrowL: 6.5 + 2.2 * ww, arrowH: 2.4 + 1.0 * ww,
          flow: flow && vis,   // 不可见的跳不流（信号过不去）：线身照静止档、淡一档
          order: thin ? 10.55 : 10.6,
          occ: near, cut: near   // 近场：局部那一趟没有地球深度、画在终点符号之上（见 linkLineMaterial.js）
        }
        const ls = linkLineBatch(gq.s, gq.t, o, near ? gq.t0 : null)
        if (near) ng.add(ls); else g.add(ls)
        for (const p of gq.ie) linkIconEnds.push({ ...p, geo: ls.geometry, attr: 'instanceTip', ok: 't' })
        if (near) for (const p of gq.ie0) linkIconEnds.push({ ...p, geo: ls.geometry, attr: 'instanceTip0', ok: 't0' })
        if (o.flow) linkFlowMats.push({ m: ls.material, ph: Number(L.ph) || 0 })
      }
      for (const st of (L.sats || [])) {
        if (!st) continue
        const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: linkSpriteTex('dot'), color: col, depthWrite: false, transparent: true }))
        spr.position.copy(llaToVec(st.lat, st.lon, st.altKm > 0 ? st.altKm : 0))
        spr._px = L.sel ? 9 : 7
        spr.renderOrder = 10.7
        g.add(spr)
      }
      // 代表点与候选点：屏幕像素点层，套一层 Group 免得被 rescaleMarkers 当精灵缩放
      const pg = new THREE.Group()
      const hex = col.getHex()
      if (L.gpts && L.gpts.length) { const o = linkPointLayer(L.gpts, linkSpriteTex('dot'), L.sel ? 9 : 7, hex, 10.72); if (o) pg.add(o) }
      if (L.cands && L.cands.length) {
        const off = L.cands.filter((c) => c && !c.sel), on = L.cands.filter((c) => c && c.sel), hi = L.cands.filter((c) => c && c.hi)
        const a = linkPointLayer(off, linkSpriteTex('ring'), 13, hex, 10.74); if (a) pg.add(a)
        const b = linkPointLayer(on, linkSpriteTex('dot'), 11, hex, 10.76); if (b) pg.add(b)
        const c = linkPointLayer(hi, linkSpriteTex('ring'), 22, 0xffffff, 10.78); if (c) pg.add(c)
      }
      if (pg.children.length) g.add(pg)
    }
    linkGroup = g; scene.add(g)
    putNearLinks(ng && ng.children.length ? ng : null)
    syncLinkMats(performance.now())   // 缩放档与流动相位当场给（每拍整份重建，不等下一帧就接着上一份走）
    rescaleMarkers()                  // 精灵初始尺寸 / 朝向当场给（不等下一帧）
  }
  // 拾取辅助（「链路分析」图上点选 Polygon / 航迹 / 候选点用）：
  //   lonLatAt(x, y)          屏幕点落在地球上的经纬度 | null（点在地球外）
  //   screenOfLL(lat, lon, h) 经纬高（km）→ 屏幕坐标 { x, y }（client 像素）| null（在地球背面被挡住 / 相机背后）
  let _domRect = null, _domRectAt = -1e9
  function domRect() {
    const now = performance.now()
    if (!_domRect || now - _domRectAt > 16) { _domRect = renderer.domElement.getBoundingClientRect(); _domRectAt = now }
    return _domRect
  }
  function lonLatAt(clientX, clientY) { return pickGlobe(clientX, clientY) }
  function screenOfLL(lat, lon, altKm) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
    const P = linkEndVec({ lat, lon, altKm: Number(altKm) || 0 })
    if (occludedByGlobe(P)) return null
    const r = domRect(), s = projPx(P, r)
    if (!(s.z < 1)) return null
    return { x: s.x + r.left, y: s.y + r.top }
  }

  // ===== 环境场【专用通道】：一张等经纬贴图（ITU 降雨率/零度等温线/海拔…）+ 逐档等值线 =====
  // 连续场用贴图而不是分带多边形：一个 draw call、零细分，避开覆盖填充那条球面细分的老性能坑。
  //
  // 半径挑在【陆地网格(1.0) 与 岸线/国界(1.0004/1.0005) 之间】：场压住海陆填色，岸线国界仍压在场之上
  // ——与 2D 侧「地物线在场之上」的制图口径一致。renderOrder 4.5 < 覆盖网格 4.9 < GRD 覆盖 5。
  //
  // 贴图定向（phiStart/thetaStart 的推导见 ../env/envSphere.js，那里有对应的离屏单测——
  //「贴图偏 90°／上下颠倒」在代码里看不出来，只有把球建出来逐点比对才发现得了）。
  let envMesh = null, envTex = null, envKey = '', envLineGroup = null
  function clearEnvRaster() {
    if (envMesh) { scene.remove(envMesh); envMesh.geometry.dispose(); envMesh.material.dispose(); envMesh = null }
    if (envTex) { envTex.dispose(); envTex = null }
    envKey = ''
  }
  function setEnvRaster(canvas, opts) {
    const o = opts || {}
    if (!canvas) { clearEnvRaster(); return }
    const bb = o.bbox || { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 }
    const alpha = o.alpha != null ? o.alpha : 0.78
    const key = [bb.lonMin, bb.lonMax, bb.latMin, bb.latMax].join(',')
    if (envMesh && key !== envKey) { scene.remove(envMesh); envMesh.geometry.dispose(); envMesh.material.dispose(); envMesh = null }
    if (!envMesh) {
      const P = envSphereParams(bb)
      const geo = new THREE.SphereGeometry(P.radius, P.widthSeg, P.heightSeg, P.phiStart, P.phiLength, P.thetaStart, P.thetaLength)
      const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: alpha, depthWrite: false, side: THREE.FrontSide })
      envMesh = new THREE.Mesh(geo, mat); envMesh.renderOrder = 4.5; envMesh.frustumCulled = false
      scene.add(envMesh); envKey = key
    }
    if (envTex) envTex.dispose()
    envTex = new THREE.CanvasTexture(canvas)
    envTex.colorSpace = THREE.SRGBColorSpace
    // 分级填色要看得见档与档的硬边界（那条边界就是等值线）→ 放大时用最近邻，否则线性
    envTex.magFilter = o.smooth === false ? THREE.NearestFilter : THREE.LinearFilter
    envTex.minFilter = THREE.LinearMipmapLinearFilter
    envTex.anisotropy = renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 1
    envMesh.material.map = envTex
    envMesh.material.opacity = alpha
    envMesh.material.needsUpdate = true
  }
  function setEnvAlpha(a) { if (envMesh) envMesh.material.opacity = a }
  // 等值线：与 2D 同一份经纬折线，逐档一个 LineSegments2（整档打包成一条批，几百条线也只一个 draw call）
  function clearEnvContours() {
    if (!envLineGroup) return
    envLineGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { lineMats.delete(o.material); o.material.dispose() } })
    scene.remove(envLineGroup); envLineGroup = null
  }
  function setEnvContours(groups) {
    clearEnvContours()
    if (!groups || !groups.length) return
    const g = new THREE.Group()
    for (const grp of groups) {
      const flat = []
      for (const ln of (grp.lines || [])) {
        for (let i = 1; i < ln.length; i++) {
          const a = llaToVec(ln[i - 1][1], ln[i - 1][0], 0).multiplyScalar(ENV_R + 0.0001)
          const b = llaToVec(ln[i][1], ln[i][0], 0).multiplyScalar(ENV_R + 0.0001)
          flat.push(a.x, a.y, a.z, b.x, b.y, b.z)
        }
      }
      if (!flat.length) continue
      g.add(fatSegments(flat, new THREE.Color(grp.color || '#ffffff'), grp.width || 1, 1, 4.6))
    }
    envLineGroup = g; scene.add(g)
  }
  function clearEnv() { clearEnvRaster(); clearEnvContours() }

  // ===== 时区图层（视图「时区」；核心 ../geo/tzLayer.js，宿主 env/useTzLayer.js 推 spec）=====
  // 体例照 CIA 时区图（配色见 ../geo/tzStyle.js）：陆地按时区实色铺满、海区按航海带浅调铺满（球面上是一瓣瓣的经度带）。
  // 色块：一张网格，逐面三角化按多边形缓存（偏移变了只是换一组面重拼 + 换色，三角化不重做）；半径 TZ_FILL_R、
  //   renderOrder 4.4 —— 压在环境场贴图球（4.5）之下，与 2D「色块进静态快照、环境场栅格每帧压在上面」同一层序。
  //   半点区（印度 / 伊朗…）屏幕空间 45° 斜纹，与 2D 同一体例。
  // 界线：四类粗线（海上分界 / 陆上时区界 / 描亮外轮廓 / 日界线）压在国界之上、岛链之下。
  // 标注：屏幕恒定字号的精灵，接进地名避让（与岛链名同一层级、先于底图地名）；时刻文字随仿真时钟重烘（≤ 1 Hz）。
  // 悬停：与光标处同偏移的全部区域勾外轮廓，宿主 setTzHover 推几何。
  // ★ 半径与细分成对：色块最长边细分到 ≤2°，弦下垂 ≈ 1.5e-4，最低点仍高于陆地网格（1.0），不与陆地互穿出摩尔纹。
  const TZ_FILL_R = 1.0003, TZ_LINE_R = 1.00062, TZ_SEG = 2
  const TZ_ORDER = { sea: 6.705, land: 6.71, hi: 6.72, idl: 6.74, hover: 6.715 }   // 国界 6.70 之上、岛链 6.75 之下
  const TZ_PX1 = 14, TZ_PX2 = 11                         // 标注两行的屏幕字号（与 2D 同）
  let tzSpec3 = null, tzFillMesh = null, tzFillVer = -1, tzLineGroup = null, tzLineVer = -1
  let tzLabelGroup = null, tzLabelVer = -1, tzLabelsRef = null
  let tzHoverGroup = null, tzRanges = []
  const tzTexCache = new Map()                           // 标注纹理按文字共用（同一个「+8」全球只烘一张；材质逐精灵，地平淡出各管各）
  const TZ_SAME_GAP = 170                                // 同一连通区里的时区号在屏上至少隔这么远（px）才再标一处
  let tzTri = new WeakMap()                              // 多边形（tzLayer 缓存的环数组）→ 三角化结果
  const tzInk3 = () => tzInkFor(imageryOn, landBg(), tzSpec3 && tzSpec3.style ? tzSpec3.style.fillAlpha || 0 : 0)
  const TZ_FILL_MAT = new THREE.ShaderMaterial({
    // uAlpha = 色块不透明度：顶点色只记 0 / 1（有没有这一色），不透明度走 uniform —— 拖滑杆不重拼网格
    uniforms: { uPeriod: { value: TZ_PERIOD }, uAlpha: { value: 1.0 } },
    vertexShader: `attribute float aSelected; attribute vec4 aC1; attribute vec4 aC2; varying vec4 vC1; varying vec4 vC2;
      void main() { vC1 = aC1; vC2 = aC2;
        vec3 tint = vec3(0.174, 0.066, 0.012);
        vC1.rgb = mix(vC1.rgb, tint, aSelected * 0.125);
        vC2.rgb = mix(vC2.rgb, tint, aSelected * 0.125); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform float uPeriod; uniform float uAlpha; varying vec4 vC1; varying vec4 vC2;
      void main() {
        vec4 c = vC1;
        if (vC2.a > 0.0) {
          float stripe = abs(mod(gl_FragCoord.x - gl_FragCoord.y, uPeriod) - uPeriod * .5);
          c = mix(vC1, vC2, smoothstep(-.8, .8, stripe - uPeriod * .25));
        }
        c.a *= uAlpha;
        if (c.a <= 0.0) discard;
        gl_FragColor = c;
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, side: THREE.FrontSide
  })
  // 一个多边形（[外环, 洞…]，经纬）→ 球面三角网（位置 Float32、索引 Uint32），按 ≤2° 细分（与陆地网格同一做法）
  function tzTriangulate(poly) {
    let t = tzTri.get(poly)
    if (t) return t
    const uw = poly.map(unwrapRing)
    const meanLon = (r) => { let s = 0; for (const p of r) s += p[0]; return s / r.length }
    const om = meanLon(uw[0])
    for (let i = 1; i < uw.length; i++) { const k = Math.round((om - meanLon(uw[i])) / 360); if (k) for (const p of uw[i]) p[0] += k * 360 }
    const flat = [], holes = []
    for (let r = 0; r < uw.length; r++) { if (r > 0) holes.push(flat.length / 2); for (const p of uw[r]) flat.push(p[0], p[1]) }
    const tri = earcut(flat, holes)
    const pts = []; for (let i = 0; i < flat.length; i += 2) pts.push([flat[i], flat[i + 1]])
    const mids = new Map(), idx = []
    const mid = (a, b) => {
      const k = a < b ? a + ',' + b : b + ',' + a
      let m = mids.get(k)
      if (m === undefined) { m = pts.length; pts.push([(pts[a][0] + pts[b][0]) / 2, (pts[a][1] + pts[b][1]) / 2]); mids.set(k, m) }
      return m
    }
    const d = (a, b) => Math.hypot(pts[a][0] - pts[b][0], pts[a][1] - pts[b][1])
    const emit = (a, b, c, depth) => {   // 按边长细分：相邻三角形共用边的切分点一致，无 T 形缝
      const sAB = d(a, b) > TZ_SEG, sBC = d(b, c) > TZ_SEG, sCA = d(c, a) > TZ_SEG
      if ((!sAB && !sBC && !sCA) || depth >= 14) { idx.push(a, b, c); return }
      const n = depth + 1
      if (sAB && sBC && sCA) { const x = mid(a, b), y = mid(b, c), z = mid(c, a); emit(a, x, z, n); emit(x, b, y, n); emit(z, y, c, n); emit(x, y, z, n); return }
      if (sAB && !sBC && !sCA) { const m = mid(a, b); emit(a, m, c, n); emit(m, b, c, n); return }
      if (sBC && !sAB && !sCA) { const m = mid(b, c); emit(b, m, a, n); emit(m, c, a, n); return }
      if (sCA && !sAB && !sBC) { const m = mid(c, a); emit(c, m, b, n); emit(m, a, b, n); return }
      if (!sCA) { const m1 = mid(a, b), m2 = mid(b, c); emit(a, m1, m2, n); emit(a, m2, c, n); emit(m1, b, m2, n); return }
      if (!sAB) { const m1 = mid(b, c), m2 = mid(c, a); emit(b, m1, m2, n); emit(b, m2, a, n); emit(m1, c, m2, n); return }
      const m1 = mid(c, a), m2 = mid(a, b); emit(c, m1, m2, n); emit(c, m2, b, n); emit(m1, a, m2, n)
    }
    for (let i = 0; i < tri.length; i += 3) emit(tri[i], tri[i + 1], tri[i + 2], 0)
    const pos = new Float32Array(pts.length * 3)
    for (let i = 0; i < pts.length; i++) {
      const q = llaToVec(pts[i][1], pts[i][0], 0).multiplyScalar(TZ_FILL_R)
      pos[i * 3] = q.x; pos[i * 3 + 1] = q.y; pos[i * 3 + 2] = q.z
    }
    t = { pos, idx: new Uint32Array(idx) }
    tzTri.set(poly, t)
    return t
  }
  function tzClearFill() {
    if (tzFillMesh) { scene.remove(tzFillMesh); tzFillMesh.geometry.dispose(); tzFillMesh = null }
    tzFillVer = -1; tzRanges = []
  }
  const _tzCol = new THREE.Color()
  function tzLinearRGBA(hex, a) { _tzCol.set(hex); return [_tzCol.r, _tzCol.g, _tzCol.b, a] }
  function tzBuildFill() {
    tzClearFill()
    const S = tzSpec3
    if (!S) return
    tzFillVer = S.geomVer                 // 没有色块要画也记下版本：同一份几何不再反复进来
    if (!S.fills || !S.fills.length) return
    let nv = 0, ni = 0
    const parts = []
    for (const g of S.fills) for (const poly of g.polys) { const t = tzTriangulate(poly); parts.push([g, t]); nv += t.pos.length / 3; ni += t.idx.length }
    if (!nv) return
    const pos = new Float32Array(nv * 3), c1 = new Float32Array(nv * 4), c2 = new Float32Array(nv * 4), index = new Uint32Array(ni)
    let vo = 0, io = 0
    for (const [g, t] of parts) {
      tzRanges.push({ start: vo, end: vo+t.pos.length/3, off: g.off })
      const a = tzLinearRGBA(g.color, 1)                          // 不透明度在 uAlpha 里（见 TZ_FILL_MAT）
      const b = g.hatch ? tzLinearRGBA(g.hatch, 1) : [0, 0, 0, 0]
      const n = t.pos.length / 3
      pos.set(t.pos, vo * 3)
      for (let i = 0; i < n; i++) { c1.set(a, (vo + i) * 4); c2.set(b, (vo + i) * 4) }
      for (let i = 0; i < t.idx.length; i++) index[io + i] = t.idx[i] + vo
      vo += n; io += t.idx.length
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('aSelected', new THREE.BufferAttribute(new Uint8Array(nv), 1))
    geo.setAttribute('aC1', new THREE.BufferAttribute(c1, 4))
    geo.setAttribute('aC2', new THREE.BufferAttribute(c2, 4))
    geo.setIndex(new THREE.BufferAttribute(index, 1))
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1.01)
    tzFillMesh = new THREE.Mesh(geo, TZ_FILL_MAT)
    tzFillMesh.renderOrder = 4.4; tzFillMesh.frustumCulled = false
    // 斜纹周期按 CSS 像素恒定（gl_FragCoord 是渲染像素）：每次出帧前按当时的渲染倍率换算 —— 画质档、截图超采样换倍率都跟得上
    tzFillMesh.onBeforeRender = (r) => {
      const v = TZ_PERIOD * r.getPixelRatio()
      if (TZ_FILL_MAT.uniforms.uPeriod.value !== v) { TZ_FILL_MAT.uniforms.uPeriod.value = v; TZ_FILL_MAT.uniformsNeedUpdate = true }
    }
    scene.add(tzFillMesh)
  }
  // 线：四类各一个 LineSegments2（实线，不随缩放重切）
  function tzClearLines() {
    if (!tzLineGroup) return
    tzLineGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { lineMats.delete(o.material); o.material.dispose() } })
    scene.remove(tzLineGroup); tzLineGroup = null; tzLineVer = -1
  }
  function tzLinePos(polys) {
    const sink = createSink()
    for (const poly of polys) {
      const line = densifyLonLat(poly)
      if (line.length < 2) continue
      const vs = line.map((q) => llaToVec(q[1], q[0], 0).multiplyScalar(TZ_LINE_R))
      pushStripSegs(sink, densifyArc(vs))
    }
    return sink.view()
  }
  function tzBuildLines() {
    tzClearLines()
    const S = tzSpec3
    if (!S) return
    tzLineVer = S.lineVer
    if (!S.lines) return
    const ink = tzInk3()
    const sty = {
      sea: { color: ink.sea, width: TZ_W.sea, alpha: 1 },
      land: { color: ink.land, width: TZ_W.land, alpha: 1 },
      hi: { color: ink.hi, width: TZ_W.hi, alpha: 0.85 },
      idl: { color: ink.idl, width: TZ_W.idl, alpha: 1 }
    }
    const g = new THREE.Group()
    for (const cls of ['sea', 'land', 'hi', 'idl']) {
      const src = S.lines[cls] || []
      if (!src.length) continue
      const st = sty[cls]
      g.add(fatSegments(tzLinePos(src), new THREE.Color(st.color), Math.max(0.1, st.width), st.alpha, TZ_ORDER[cls]))
    }
    tzLineGroup = g; scene.add(g)
  }
  // 悬停外轮廓：鼠标处优先，低于选区和日界线
  function tzClearHover() {
    if (!tzHoverGroup) return
    tzHoverGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { lineMats.delete(o.material); o.material.dispose() } })
    scene.remove(tzHoverGroup); tzHoverGroup = null
  }
  function setTzHover(h) {
    tzClearHover()
    if (h && tzSpec3) {
      const g = new THREE.Group()
      if (h.lines.length) g.add(fatSegments(tzLinePos(h.lines), new THREE.Color(tzInk3().hi), .8, .4, TZ_ORDER.hover))
      if (h.near.length) g.add(fatSegments(tzLinePos(h.near), new THREE.Color(tzInk3().hi), TZ_W.hover, .82, TZ_ORDER.hover))
      tzHoverGroup = g; scene.add(g)
    }
    invalidate()
  }
  // 标注精灵：两行（偏移 / 星期 + 时分），字面与套边一起烘进纹理（关 mipmap，否则会糊）
  function tzLabelTex(t1, t2, bold, sea) {
    const ink = tzInk3()
    const f1 = 44, f2 = 40, pad = 10
    const c = document.createElement('canvas')
    let g = c.getContext('2d')
    const font1 = `${bold ? 'bold ' : ''}${f1}px ${UI_FONT}`, font2 = `${bold ? 'bold ' : ''}${f2}px ${UI_FONT}`
    g.font = font1; const w1 = g.measureText(t1).width
    g.font = font2; const w2 = t2 ? g.measureText(t2).width : 0
    c.width = Math.ceil(Math.max(w1, w2)) + pad * 2
    c.height = Math.ceil(t2 ? f1 + f2 * 1.05 : f1) + pad * 2
    g = c.getContext('2d')
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round'; g.miterLimit = 2
    const halo = ink.halo || curHalo()
    const line = (t, f, font, y, col) => { g.font = font; g.lineWidth = Math.max(2, f * (ink.halo ? .075 : .16)); g.strokeStyle = halo; g.strokeText(t, c.width / 2, y); g.fillStyle = col; g.fillText(t, c.width / 2, y) }
    const c1 = sea ? ink.sub : ink.text
    if (t2) { line(t1, f1, font1, pad + f1 * 0.5, c1); line(t2, f2, `${f2}px ${UI_FONT}`, pad + f1 + f2 * 0.55, ink.sub) } else line(t1, f1, font1, c.height / 2, c1)
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.generateMipmaps = false; tex.minFilter = THREE.LinearFilter
    return { tex, aspect: c.width / c.height, pxH: (t2 ? TZ_PX1 + TZ_PX2 * 1.05 : TZ_PX1) * (c.height / (t2 ? f1 + f2 * 1.05 : f1)) }
  }
  function tzClearLabels() {
    if (tzLabelGroup) {
      for (const s of tzLabelGroup.children) s.material.dispose()
      scene.remove(tzLabelGroup); tzLabelGroup = null; tzLabelVer = -1
    }
    for (const L of tzTexCache.values()) L.tex.dispose()
    tzTexCache.clear()
  }
  function tzBuildLabels() {
    tzClearLabels()
    const S = tzSpec3
    if (!S) return
    tzLabelVer = S.textVer; tzLabelsRef = S.labels
    if (!S.style || !S.style.labels || !S.labels || !S.labels.length) return
    const g = new THREE.Group()
    for (const l of S.labels) {
      const bold = !!S.style.bold || !!l.hi
      const tk = l.t1 + '|' + l.t2 + '|' + bold + '|' + l.sea
      let L = tzTexCache.get(tk)
      if (!L) { L = tzLabelTex(l.t1, l.t2, bold, l.sea); tzTexCache.set(tk, L) }
      const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: L.tex, depthTest: false, depthWrite: false, transparent: true }))
      spr.position.copy(llaToVec(l.lat, l.lon, 0).multiplyScalar(1.001))
      spr._dir = spr.position.clone().normalize()
      spr._tzR = (l.r || 0) * Math.PI / 180        // 连通区内切圆半径（球面弧度 ≈ 单位球上的世界长度）
      spr._tzPxH = L.pxH; spr._tzAspect = L.aspect; spr._pri = (l.hi ? 180 : 0) + (l.r || 0); spr._tzKey = l.cid; spr._tzSea = !!l.sea
      spr.renderOrder = 10
      g.add(spr)
    }
    tzLabelGroup = g; scene.add(g)
  }
  // 地名避让：屏幕恒定字号（世界高 = 像素高 × 距离 / 焦距），内切圆在屏上太小不标；与岛链名同层级排队
  function tzLbCollect(W, H, foc) {
    if (!tzLabelGroup) return
    // 透视相机不一定对准球心。四角射线都击中单位球且锚点在地平前方才显示。
    const ray = new THREE.Vector3(), d = camera.position.length()
    const edge = Math.sqrt(Math.max(0, d*d-1))
    const inside = (x,y) => {
      ray.set(2*x/W-1, 1-2*y/H, .5).unproject(camera).sub(camera.position).normalize()
      return -camera.position.dot(ray) > edge
    }
    const placed = new Map(), g2 = TZ_SAME_GAP * TZ_SAME_GAP   // 连通区号 → 已排进队的屏幕位置（精灵按内切圆大小降序）
    for (const s of tzLabelGroup.children) {
      // 只标正对视线的那一片：贴着地平的号挤成一圈、还斜着看不清（海区航海带更甚，门槛更高）
      const dot = s._dir.dot(camDir), thr = Math.max(1/d, s._tzSea ? .5 : .28)
      fadeLabel(s, dot - thr + 0.05)      // 门槛处淡入（与地名同一条淡出曲线，整体往里挪 thr）
      if (!s.visible) continue
      const dist = -lbV.copy(s.position).applyMatrix4(camera.matrixWorldInverse).z
      const hh = s._tzPxH * 0.5, hw = hh * s._tzAspect
      // 字基本落在这块区里：内切圆在屏上够字框半对角的 0.7 才标（与 2D 同）
      if (s._tzR * foc / Math.max(1e-6, dist) < Math.hypot(hw, hh) * 0.7) { s.visible = false; continue }
      const hW = s._tzPxH * dist / foc
      s.scale.set(hW * s._tzAspect, hW, 1)
      lbV.copy(s.position).project(camera)
      if (lbV.z > 1) { s.visible = false; continue }
      const x = (lbV.x * 0.5 + 0.5) * W, y = (0.5 - lbV.y * 0.5) * H
      if (dot <= 1/d || x < hw || x+hw > W || y < hh || y+hh > H ||
          !inside(x-hw,y-hh) || !inside(x+hw,y-hh) || !inside(x-hw,y+hh) || !inside(x+hw,y+hh)) { s.visible = false; continue }
      const near = placed.get(s._tzKey)
      if (near && near.some((q) => (q[0] - x) * (q[0] - x) + (q[1] - y) * (q[1] - y) < g2)) { s.visible = false; continue }
      if (near) near.push([x, y]); else placed.set(s._tzKey, [[x, y]])
      lbBuf.push({ s, tier: 0, keep: false, rk: 12, pri: s._pri || 0, x, y, hw, hh })
    }
  }
  function setTzLayer(spec) {
    const inkPrev = tzSpec3 ? tzInk3() : null
    tzSpec3 = spec || null
    if (!tzSpec3) { tzClearFill(); tzClearLines(); tzClearLabels(); tzClearHover(); invalidate(); return }
    TZ_FILL_MAT.uniforms.uAlpha.value = tzSpec3.style ? tzSpec3.style.fillAlpha || 0 : 0
    // 不透明度跨过 0.5 时线与字的墨色换档（见 tzInkFor）：线与标注重建，色块网格不动
    const inkChanged = inkPrev !== null && tzInk3() !== inkPrev
    // ★ 先判「几何变没变」再重建：重建会把版本号对齐，之后再判就永远是「只变了文字」，标注会带着旧位置拖 1 s
    const geomChanged = tzFillVer !== tzSpec3.geomVer || tzLineVer !== tzSpec3.lineVer
    if (tzFillVer !== tzSpec3.geomVer) tzBuildFill()
    if (tzFillMesh) {
      tzFillMesh.visible = TZ_FILL_MAT.uniforms.uAlpha.value > 0
      if (geomChanged) {
        const attr = tzFillMesh.geometry.getAttribute('aSelected')
        const selected = new Set(tzSpec3.hiOffs)
        for (const { off, start, end } of tzRanges) attr.array.fill(selected.has(off) ? 1 : 0, start, end)
        attr.needsUpdate = true
      }
    }
    if (tzLineVer !== tzSpec3.lineVer || inkChanged) tzBuildLines()
    // 时间层已按分钟合并；此处同步换字，暂停、倒放、离线出帧均不再排第二个延迟任务。
    if (inkChanged || tzLabelVer < 0 || tzSpec3.labels !== tzLabelsRef) tzBuildLabels()
    else tzLabelVer = tzSpec3.textVer
    invalidate()
  }
  function clearTz() { tzClearFill(); tzClearLines(); tzClearLabels(); tzClearHover(); tzTri = new WeakMap() }
  // 分带填充：与 2D 同源——直接用 bandGeometry 逐三角形切出的各档环带多边形（lon/lat）构网格。
  // 每个凸多边形扇形三角化，顶点色 = 该档颜色 → 填充边界即等值线、精确重合，无毛刺。地平/接缝裁剪
  // 已在 bandGeometry 内完成（多边形已切在 0°仰角线内、跨缝已解缠），无需再在着色器里 discard。
  // 持久化填充网格（拖拽热路径核心）：几何/材质/缓冲只建一次，每帧把新顶点【写回既有缓冲】并标记更新，
  // 仅在容量不足时才扩容重分配 → 不再每帧 new BufferGeometry/Material/Mesh 并整块重传 GPU（旧版每帧
  // dispose+重建是 GPU churn / command_buffer 崩溃风险的根因），同时内联 lla→vec 免去逐顶点 new Vector3。
  // 颜色【逐档进材质】而不是逐顶点属性，且不再建索引缓冲（原来写的是 idx[n]=n 的恒等映射，
  // 每 4 字节都在告诉 GPU「第 n 个顶点就是第 n 个顶点」）：每叶三角 84 B → 36 B。
  // 仍是一个 geometry、一份顶点缓冲、一次写回，只是按档切成 N 个 group、N 次 draw。
  function makeFill(alpha) {
    const geo = new THREE.BufferGeometry()
    // frustumCulled=false → 该网格的 boundingSphere 永不参与裁剪/拾取，故设一个固定大球占位，
    // updateFill 不再每帧 computeBoundingSphere（大波束十几万顶点的逐帧遍历，纯属浪费）。
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 2)
    const mats = []                                     // 与 mesh.material 是同一个数组实例，就地增删即生效
    const mesh = new THREE.Mesh(geo, mats); mesh.renderOrder = 5; mesh.frustumCulled = false
    mesh.userData.covFill = true                        // setCoverageFieldAlpha 靠这个标记认领（原来认 vertexColors）
    const fm = { geo, mats, mesh, posArr: null, vcap: 0, alpha: alpha != null ? alpha : 0.85 }
    // 整层透明度热路径：乘回逐档填充透明度（updateFill 记在材质 userData.bandA 上）——直接写 a 会把逐档透明度抹成同一个值，直到下次重建
    fm.setAlpha = (a) => { fm.alpha = a; for (const m of fm.mats) m.opacity = a * (m.userData.bandA != null ? m.userData.bandA : 1) }
    return fm
  }
  const _fillMat = (alpha) => new THREE.MeshBasicMaterial({ transparent: true, opacity: alpha, side: THREE.DoubleSide, depthWrite: false })
  const D2R_ = Math.PI / 180
  // 覆盖填充面片贴球细分：lon/lat 平面上的大三角形直接投到球面会塌成弦、切入不透明地球被深度剔除 → 3D 上
  // 表现为覆盖区里的斜向条纹（2D 平面图无深度/无球面，不受影响）。与陆地 buildLandMesh / Polygon 填充同口径：
  // 逐三角按最长边 >2° 二分细分后再投球面，使填充紧贴球面、任意图层抬升(li)下都不下沉。栈式 DFS 零分配。
  const _COV_MAXSEG2 = 4                     // 最长边阈值（度²）：≤2°；2° 弦下垂≈1.5e-4 < 填充抬升(≥6e-4)，不被地球吃
  const _covSub = new Float64Array(7 * 256)  // 细分 DFS 栈：每三角 7 float（ax,ay,bx,by,cx,cy,depth）
  // fillBands=[{color:[r,g,b], verts:Float64Array[x,y,...], counts:Int32Array(各多边形顶点数)}]（bandGeometry 扁平输出，零分配）。
  // 细分后叶三角输出【独立顶点】（不共享，索引顺序递增）；顶点数与数据相关 → 先数一遍精确定容量再写入
  // （两趟细分极廉价，远小于逐帧投影开销；持久缓冲仅在不足时 ×2 扩容，拖拽热路径不每帧重分配）。
  // preTess：调用方已把多边形细分好（对星覆盖的壳层层在【参数域】里细分——见 shellProj.tessellateFills），
  //   此时必须跳过下面这套【经纬度域】细分：壳层投影可能跨极点/跨 ±180°，在经纬度域里对半劈会横穿整个球。
  function updateFill(fm, fillBands, alpha, lift, preTess = false) {
    if (alpha != null) fm.alpha = alpha
    const St = _covSub
    let n = 0, triN = 0
    let pos = null
    const emitVert = (lon, lat) => {   // 内联 llaToVec(lat,lon,0)*lift（球半径 1）→ 免逐顶点 Vector3 分配
      const phi = (90 - lat) * D2R_, theta = (lon + 180) * D2R_, sp = Math.sin(phi), o3 = n * 3
      pos[o3] = -lift * sp * Math.cos(theta); pos[o3 + 1] = lift * Math.cos(phi); pos[o3 + 2] = lift * sp * Math.sin(theta)
      n++
    }
    const countLeaf = () => { triN++ }
    const emitLeaf = (ax, ay, bx, by, cx, cy) => { emitVert(ax, ay); emitVert(bx, by); emitVert(cx, cy) }
    // 逐三角最长边二分到 ≤2°，对每个叶三角调 leaf(ax,ay,bx,by,cx,cy)。栈满/超深兜底为不细分（图面退化不崩）。
    const subdivide = (ax, ay, bx, by, cx, cy, leaf) => {
      let sp = 0
      St[sp++] = ax; St[sp++] = ay; St[sp++] = bx; St[sp++] = by; St[sp++] = cx; St[sp++] = cy; St[sp++] = 0
      while (sp > 0) {
        const d = St[--sp], Cy = St[--sp], Cx = St[--sp], By = St[--sp], Bx = St[--sp], Ay = St[--sp], Ax = St[--sp]
        const ab = (Ax - Bx) * (Ax - Bx) + (Ay - By) * (Ay - By)
        const bc = (Bx - Cx) * (Bx - Cx) + (By - Cy) * (By - Cy)
        const ca = (Cx - Ax) * (Cx - Ax) + (Cy - Ay) * (Cy - Ay)
        const mx = ab > bc ? (ab > ca ? ab : ca) : (bc > ca ? bc : ca)
        if (d >= 14 || mx <= _COV_MAXSEG2 || sp + 14 > St.length) { leaf(Ax, Ay, Bx, By, Cx, Cy); continue }
        if (mx === ab) {
          const mX = (Ax + Bx) * 0.5, mY = (Ay + By) * 0.5
          St[sp++] = Ax; St[sp++] = Ay; St[sp++] = mX; St[sp++] = mY; St[sp++] = Cx; St[sp++] = Cy; St[sp++] = d + 1
          St[sp++] = mX; St[sp++] = mY; St[sp++] = Bx; St[sp++] = By; St[sp++] = Cx; St[sp++] = Cy; St[sp++] = d + 1
        } else if (mx === bc) {
          const mX = (Bx + Cx) * 0.5, mY = (By + Cy) * 0.5
          St[sp++] = Bx; St[sp++] = By; St[sp++] = mX; St[sp++] = mY; St[sp++] = Ax; St[sp++] = Ay; St[sp++] = d + 1
          St[sp++] = mX; St[sp++] = mY; St[sp++] = Cx; St[sp++] = Cy; St[sp++] = Ax; St[sp++] = Ay; St[sp++] = d + 1
        } else {
          const mX = (Cx + Ax) * 0.5, mY = (Cy + Ay) * 0.5
          St[sp++] = Cx; St[sp++] = Cy; St[sp++] = mX; St[sp++] = mY; St[sp++] = Bx; St[sp++] = By; St[sp++] = d + 1
          St[sp++] = mX; St[sp++] = mY; St[sp++] = Ax; St[sp++] = Ay; St[sp++] = Bx; St[sp++] = By; St[sp++] = d + 1
        }
      }
    }
    // 一趟遍历：扇形三角化每个多边形，逐三角细分后交 leaf（count/emit 复用）。
    // rec=true（第一趟）时顺带记下每档末尾的累计叶三角数 → 第二趟写完据此切 group。
    const bandTri = []
    const run = (leaf, rec) => {
      for (let bi = 0; bi < fillBands.length; bi++) {
        const fb = fillBands[bi]
        const verts = fb.verts, counts = fb.counts
        let vi = 0
        for (let j = 0; j < counts.length; j++) {
          const plen = counts[j]
          const a0x = verts[vi * 2], a0y = verts[vi * 2 + 1]
          for (let q = 1; q < plen - 1; q++) {
            const bx = verts[(vi + q) * 2], by = verts[(vi + q) * 2 + 1]
            const cx = verts[(vi + q + 1) * 2], cy = verts[(vi + q + 1) * 2 + 1]
            if (preTess) leaf(a0x, a0y, bx, by, cx, cy)
            else subdivide(a0x, a0y, bx, by, cx, cy, leaf)
          }
          vi += plen
        }
        if (rec) bandTri[bi] = triN
      }
    }
    triN = 0; bandTri.length = 0; run(countLeaf, true)   // 第一趟：数叶三角，精确定容量
    if (!triN) { fm.mesh.visible = false; fm.geo.clearGroups(); fm.geo.setDrawRange(0, 0); return }
    fm.mesh.visible = true
    const needV = triN * 3
    if (needV > fm.vcap) {                     // 扩容：×2 预留，避免拖拽中频繁重分配
      fm.vcap = needV * 2
      fm.posArr = new Float32Array(fm.vcap * 3)
      fm.geo.setAttribute('position', new THREE.BufferAttribute(fm.posArr, 3))
    }
    pos = fm.posArr
    n = 0; run(emitLeaf, false)                // 第二趟：只写顶点位置
    // 档数变了就增删材质；每档一个 group（start/count 取自第一趟的累计数），颜色写进材质
    while (fm.mats.length < fillBands.length) fm.mats.push(_fillMat(fm.alpha))
    while (fm.mats.length > fillBands.length) fm.mats.pop().dispose()
    fm.geo.clearGroups()
    let gs = 0
    for (let bi = 0; bi < fillBands.length; bi++) {
      const ge = (bandTri[bi] || 0) * 3, m = fm.mats[bi], c = fillBands[bi].color, ba = fillBands[bi].alpha
      m.userData.bandA = ba == null ? 1 : ba   // 逐档填充透明度：fm.setAlpha 改整层时乘回它
      m.opacity = fm.alpha * m.userData.bandA; m.color.setRGB(c[0] / 255, c[1] / 255, c[2] / 255)
      if (ge > gs) fm.geo.addGroup(gs, ge - gs, bi)
      gs = ge
    }
    fm.geo.setDrawRange(0, n)
    fm.geo.attributes.position.needsUpdate = true
  }
  // 一层的「装饰」子物体（等值线 + 数值/峰值/名称标签 + 峰值点/连线）：相对填充轻量，每次 patch 重建。
  function buildDeco(L, o, li) {
    const base = 1.0006 + li * 0.00012, lineLift = base + 0.00003
    const out = []
    for (const grp of (L.segGroups || [])) {
      if (!grp.segs || !grp.segs.length) continue
      const flat = []
      for (const sg of grp.segs) {   // 紧贴本层填充面之上，避免视差错位
        const a = llaToVec(sg[0][1], sg[0][0], 0).multiplyScalar(lineLift), b = llaToVec(sg[1][1], sg[1][0], 0).multiplyScalar(lineLift)
        flat.push(a.x, a.y, a.z, b.x, b.y, b.z)
      }
      out.push(covContourLine(flat, grp, o, L))
    }
    // 数值标签：每条等值线最上端点处各标一次档值（相对/绝对，文本由上游决定）。
    // billboard 朝向相机，下半部分会探入地球被遮挡 → 沿径向抬出约半个标签高度（随字号缩放），整块浮在地表之上。
    if (o.showVal || L.angleLabel) for (const grp of (L.segGroups || [])) {
      if (grp.txt == null) continue
      for (const [i, an] of (grp.labels || []).entries()) {
        const lab = L.angleLabel
        const spr = makeCovLabel(String(grp.txt), (lab?.size || o.valSize || 12) / 533, lab?.color || o.valColor || '#ffffff', lab ? lab.bold : !!o.fontBold)
        const pos = llaToVec(an[1], an[0], 50); pos.addScaledVector(pos.clone().normalize(), spr.scale.y * 0.6)
        spr.angleAnchor = grp.anchors?.[i]
        spr.position.copy(pos); spr.renderOrder = 12; out.push(spr)
      }
    }
    // 峰值点：细十字。读数与波束名都码在十字【上方】——SATSOFT 的排布是「波束名 / 峰值读数 / ＋」
    // 自上而下一摞（见手册 §11.1 与多波束例图），不是一上一下分置。
    // 用 billboard 的 center 在【屏幕方向】叠放（旧版按半径抬高，屏幕上几乎重合）。
    // ★ b.hit=false ＝ 峰值方向越过地平、地表上根本没有这个点：十字与峰值电平一律不画，
    //   b.lon/lat 此时只是该方向的地平点，仅用来把波束名锚在那弯残余足迹的边上。
    const b = L.bore
    if (b) {
      const hit = b.hit !== false
      // b.onEarth=false ＝ 波束整个越过地平，地表上这一层一条线一片色都没有 → 名字也不画。
      const named = o.showName && L.name && b.onEarth !== false
      // 峰值点锚（贴地）
      const anchor = llaToVec(b.lat, b.lon, 0).multiplyScalar(1.0012)
      // 文字锚：径向再抬出 ~45km。billboard 整体深度≈锚点深度，抬到球面之前 → 标签不再被地球模型遮挡；
      // depthTest 仍为真，背面波束的标签照常被球体隐藏。
      const labelAnchor = llaToVec(b.lat, b.lon, 45)
      const span = (o.boreSize || 0.5) * BORE_SPAN
      const crossOn = o.showBore && hit
      const peakOn = o.showPeak && hit && b.peak != null
      const peakH = (o.peakSize || 5) / 533, nameH = (o.nameSize || 16) / 533
      const lift = (crossOn ? span * 0.5 : 0) + 0.0015     // 让开十字上臂 + 一点空隙（世界尺寸）
      // 视轴不在这儿画：它是【一根天线一条】（opts.rays，由 buildAxisRays 出），不是逐波束的连线。
      // 原先每个波束层都画一条卫星→峰值点的粗线，94 波束就是每次重建 94 次几何分配 —— 播放时的卡顿大头之一。
      if (crossOn) out.push(makeCovCross(anchor, span, o.boreColor || '#ffffff'))
      // 峰值读数：十字【正上方】第一行。SATSOFT 只印数字不带单位（与等值线标注同体例），此处照办。
      if (peakOn) {
        const spr = makeCovLabel(b.peak.toFixed(2), peakH, o.peakColor || '#cfd6df', !!o.fontBold)
        spr.center.set(0.5, -(lift / peakH)); spr.position.copy(labelAnchor); spr.renderOrder = 12; out.push(spr)
      }
      // 波束名：再往上一行（读数在时让开它一行高，不在时直接贴十字上方）
      if (named) {
        const spr = makeCovLabel(L.name, nameH, o.nameColor || '#ffffff', !!o.fontBold)
        spr.center.set(0.5, -((lift + (peakOn ? peakH * 1.15 : 0)) / nameH))
        spr.position.copy(labelAnchor); spr.renderOrder = 13; out.push(spr)
      }
    }
    return out
  }
  function disposeDeco(entry) {
    for (const d of entry.deco) { entry.group.remove(d); if (d.geometry) d.geometry.dispose(); if (d.material) { lineMats.delete(d.material); if (d.material.map) d.material.map.dispose(); d.material.dispose() } }
    entry.deco = []
  }
  // layers=[{fillBands:[{color:[r,g,b], polys}]|null, segGroups, bore}]；多天线各一层(THREE.Group)。
  // 多层叠加：逐层抬升半径(li·step) 稳定层叠（末层=最上），半透明 alpha 混合；等值线略高于本层填充面。
  // li = 层序。entry={ group, li, fill(持久填充网格), deco(每次重建的线/标签/中心) }。
  function ensureLayerEntry(L, o, li, prev) {
    let entry = prev
    if (!entry) { entry = { group: new THREE.Group(), li, fill: null, deco: [] } }
    else { disposeDeco(entry); entry.li = li }
    entry.source = L
    const base = 1.0006 + li * 0.00012
    const alpha = L.alpha != null ? L.alpha : o.alpha   // 逐层填充不透明度（GRD：本层天线自己的设置），缺省跟整场 opts.alpha
    if (L.fillBands && L.fillBands.length) {
      if (!entry.fill) { entry.fill = makeFill(alpha); entry.group.add(entry.fill.mesh) }
      updateFill(entry.fill, L.fillBands, alpha, base)
    } else if (entry.fill) { entry.fill.mesh.visible = false; entry.fill.geo.setDrawRange(0, 0) }
    const deco = buildDeco(L, o, li)
    for (const d of deco) entry.group.add(d)
    entry.deco = deco
    return entry
  }
  function setCoverageField(layers, opts) {
    clearCoverageField()
    covOpts = opts || {}
    const g = new THREE.Group()
    ;(layers || []).forEach((L, li) => {
      const entry = ensureLayerEntry(L, covOpts, li, null)
      covLayers.set(L.id != null ? L.id : '#' + li, entry)
      g.add(entry.group)
    })
    covFieldGroup = g; scene.add(g)
    setCovRays(covOpts.rays)
  }
  // 天线视轴（对地视图）：一根天线一条，不随波束数增长。自成一个子组，拖拽指向时只换这一组
  // ——不能跟着波束层走：那样 94 波束就是 94 条线、每次重建 94 次几何分配。
  let covRayGroup = null, covRayList = null
  function clearCovRays() {
    if (!covRayGroup) return
    covRayGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { lineMats.delete(o.material); o.material.dispose() } })
    covRayGroup.parent && covRayGroup.parent.remove(covRayGroup)
    covRayGroup = null
  }
  function setCovRays(list) {
    clearCovRays()
    covRayList = list || null; anchoredDirty.cov = false
    const near = followA ? new Map() : null   // 跟随中：主星发出的视轴另出一份近截（见 followA 那段）
    if (covFieldGroup && list && list.length) {
      const g = new THREE.Group()
      for (const ry of list) {
        if (!ry || !ry.from || !ry.to) continue
        const a = llaToVec(ry.from.lat || 0, ry.from.lon, shellAlt(ry.from.rKm || RE))
        const b = llaToVec(ry.to.lat || 0, ry.to.lon, ry.to.surface ? 0 : shellAlt(ry.to.rKm || RE))
        const col = new THREE.Color(ry.color != null ? ry.color : 0xffb14a), wd = ry.width != null ? ry.width : 1.2, op = ry.opacity != null ? ry.opacity : 0.75
        if (near) { snapEndsA(a, b); if (segDist2A(a, b) < FOLLOW_NEAR_R2) pushStripSegs(nearBucket(near, col.getHex(), wd, op), [a, b]) }
        g.add(fatStrip([a, b], col, wd, op, 5))
      }
      covRayGroup = g; covFieldGroup.add(g)
    }
    putNearLines('cov', near)
  }
  // 拖拽热路径：只更新给定层（聚焦天线各波束）——填充网格原地写回顶点、装饰轻量重建，其余层 GPU 资源原样保留。
  function patchCoverageLayers(layers, opts) {
    if (!covFieldGroup) { setCoverageField(layers, opts); return }
    if (opts) covOpts = opts
    let nextLi = covLayers.size
    for (const L of (layers || [])) {
      const id = L.id != null ? L.id : '#' + nextLi
      const prev = covLayers.get(id)
      const li = prev ? prev.li : nextLi++
      const entry = ensureLayerEntry(L, covOpts, li, prev)
      if (!prev) { covLayers.set(id, entry); covFieldGroup.add(entry.group) }
    }
    if (opts && opts.rays) setCovRays(opts.rays)   // 拖指向时视轴要跟着转（一条线，重建不心疼）
  }
  // 全量【增量】更新：按 id 复用上一轮的图层实体（填充网格原地写回顶点缓冲，只重建线与标签），
  // 只有真正消失的 id 才销毁。
  // ★ 时间推进走这条，不走 setCoverageField —— 后者是整组销毁重建，94 波束就是每次 94 个球面细分
  //   网格重新分配 + 重新上传，正是「点播放就卡」的大头。两条路出来的画面逐字一致（层序仍由 li 定：
  //   半径抬升与 renderOrder 都按 li 算，与场景图里的子节点顺序无关）。
  function updateCoverageField(layers, opts) {
    if (!covFieldGroup) { setCoverageField(layers, opts); return }
    if (opts) covOpts = opts
    const seen = new Set()
    let li = 0
    for (const L of (layers || [])) {
      const id = L.id != null ? L.id : '#' + li
      const prev = covLayers.get(id)
      const entry = ensureLayerEntry(L, covOpts, li, prev)
      if (!prev) { covLayers.set(id, entry); covFieldGroup.add(entry.group) }
      seen.add(id); li++
    }
    for (const [id, e] of [...covLayers]) {
      if (seen.has(id)) continue
      covFieldGroup.remove(e.group); disposeCovGroup(e.group); covLayers.delete(id)
    }
    setCovRays(covOpts.rays)
  }
  // 线宽 / 线型（样式热路径，几何层 restyleActive 调）：只改现有 LineMaterial，不重建线几何。
  // ids=层 id 列表；byIdx=档下标 → { width, dash }（建线时把 segGroup.idx 记在 userData.lvIdx 上；对星壳层的线没带下标，不动）。
  function restyleCoverageLines(ids, byIdx) {
    if (!covFieldGroup) return
    const want = ids ? new Set(ids) : null
    for (const [id, e] of covLayers) {
      if (want && !want.has(id)) continue
      for (const d of (e.deco || [])) {
        const u = d.userData; if (!u || !u.covLine || u.lvIdx == null) continue
        const st = byIdx[u.lvIdx]; if (!st) continue
        applyCovLineStyle(d, st.width, st.dash)
      }
    }
  }
  // 等值线透明度：只动 LineMaterial（填充走 setCoverageFieldAlpha，两者互不影响）。
  // ids = 只改这几层（GRD 滑杆热路径：聚焦天线的各波束层 —— 透明度是逐天线的，层上带着 L.lineAlpha，下次重建自然是新值）；
  // 不给 ids = 整场（同步写回 covOpts，下一次增量重建 deco 时才不会退回旧值）。
  function setCoverageLineAlpha(a, ids) {
    if (!ids) covOpts = { ...covOpts, lineAlpha: a }
    const want = ids ? new Set(ids) : null
    for (const [id, e] of covLayers) {
      if (want && !want.has(id)) continue
      if (e.source) e.source.lineAlpha = a
      for (const d of e.deco) if (d.userData && d.userData.covLine) d.material.opacity = a
    }
  }
  // 填充透明度：同上，ids = 只改这几层。走 fm.setAlpha（乘回逐档填充透明度，不把它们抹平）。
  function setCoverageFieldAlpha(a, ids) {
    if (!covFieldGroup) return
    if (ids) { for (const id of ids) { const e = covLayers.get(id); if (e) { if (e.source) e.source.alpha = a; if (e.fill) e.fill.setAlpha(a) } } return }
    covOpts = { ...covOpts, alpha: a }
    for (const e of covLayers.values()) { if (e.source) e.source.alpha = a; if (e.fill) e.fill.setAlpha(a) }
    covFieldGroup.traverse((o) => { if (o.material && !(o.userData && o.userData.covFill) && o.material.uniforms && o.material.uniforms.uOpacity) o.material.uniforms.uOpacity.value = a })
  }

  // ===== 波束地图【专用通道】：覆盖库来源（GXT / KML / JSON / 脚本导入）的等值线多边形，按 GRD 同一种层格式画在地表 =====
  // 与 GRD 对地覆盖(covFieldGroup)、对星壳层(shellGroup)、STK Coverage(covGridGroup) 四条通道互不覆写，同屏可叠。
  // 层格式见 viz/beammap/layers.js；与 GRD 层只差一项：逐层填充不透明度 L.alpha（每个批次各一份，缺省跟 opts.alpha），
  // 线的透明度在线组上（grp.opacity，covContourLine 认）。装饰（线 / 标签 / 十字）与 GRD 共用 buildDeco，画法一字不差。
  // 填充 renderOrder 4.95：与 GRD 天线足迹同屏时压在其下。视轴（卫星 → 波束中心）走 opts.rays，与 GRD 同格式。
  let bmGroup = null, bmLayers = new Map(), bmOpts = {}
  let bmRayGroup = null, bmRayList = null
  function clearBeamMapField() {
    bmRayList = null; anchoredDirty.bm = false; putNearLines('bm', null)
    if (!bmGroup) return
    bmRayGroup = null                  // 挂在 bmGroup 下，随它一起收走
    disposeCovGroup(bmGroup)
    scene.remove(bmGroup); bmGroup = null; bmLayers = new Map()
  }
  function ensureBmEntry(L, o, li, prev) {
    let entry = prev
    if (!entry) entry = { group: new THREE.Group(), li, fill: null, deco: [] }
    else { disposeDeco(entry); entry.li = li }
    entry.source = L
    const base = 1.0006 + li * 0.00012
    const alpha = L.alpha != null ? L.alpha : (o.alpha != null ? o.alpha : 0.78)
    if (L.fillBands && L.fillBands.length) {
      if (!entry.fill) { entry.fill = makeFill(alpha); entry.fill.mesh.renderOrder = 4.95; entry.group.add(entry.fill.mesh) }
      updateFill(entry.fill, L.fillBands, alpha, base)
    } else if (entry.fill) { entry.fill.mesh.visible = false; entry.fill.geo.setDrawRange(0, 0) }
    const deco = buildDeco(L, o, li)
    for (const d of deco) entry.group.add(d)
    entry.deco = deco
    return entry
  }
  // 全量【增量】更新（同 updateCoverageField）：按 id 复用上一轮实体，填充网格原地写回，只重建线与标签；消失的 id 才销毁。
  function setBeamMapField(layers, opts) {
    bmOpts = opts || {}
    const list = layers || []
    if (!list.length && !(bmOpts.rays && bmOpts.rays.length)) { clearBeamMapField(); return }
    if (!bmGroup) { bmGroup = new THREE.Group(); scene.add(bmGroup) }
    const seen = new Set()
    let li = 0
    for (const L of list) {
      const id = L.id != null ? L.id : '#' + li
      const prev = bmLayers.get(id)
      const entry = ensureBmEntry(L, bmOpts, li, prev)
      if (!prev) { bmLayers.set(id, entry); bmGroup.add(entry.group) }
      seen.add(id); li++
    }
    for (const [id, e] of [...bmLayers]) {
      if (seen.has(id)) continue
      bmGroup.remove(e.group); disposeCovGroup(e.group); bmLayers.delete(id)
    }
    setBmRays(bmOpts.rays)
  }
  // 视轴：与 setCovRays 同一套（跟随时主星端的近截交叉加层，见 putNearLines）
  function setBmRays(list) {
    if (bmRayGroup) {
      bmRayGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { lineMats.delete(o.material); o.material.dispose() } })
      bmRayGroup.parent && bmRayGroup.parent.remove(bmRayGroup)
      bmRayGroup = null
    }
    bmRayList = list || null; anchoredDirty.bm = false
    const near = followA ? new Map() : null
    if (bmGroup && list && list.length) {
      const g = new THREE.Group()
      for (const ry of list) {
        if (!ry || !ry.from || !ry.to) continue
        const a = llaToVec(ry.from.lat || 0, ry.from.lon, shellAlt(ry.from.rKm || RE))
        const b = llaToVec(ry.to.lat || 0, ry.to.lon, ry.to.surface ? 0 : shellAlt(ry.to.rKm || RE))
        const col = new THREE.Color(ry.color != null ? ry.color : 0xffb14a), wd = ry.width != null ? ry.width : 1.2, op = ry.opacity != null ? ry.opacity : 0.75
        if (near) { snapEndsA(a, b); if (segDist2A(a, b) < FOLLOW_NEAR_R2) pushStripSegs(nearBucket(near, col.getHex(), wd, op), [a, b]) }
        g.add(fatStrip([a, b], col, wd, op, 5))
      }
      bmRayGroup = g; bmGroup.add(g)
    }
    putNearLines('bm', near)
  }

  // ===================== 卫星 / 仰角线（独立图层：等仰角线 + 星下点 + 星点，与 GXT/GRD 覆盖互不干扰） =====================
  // spec: { lines:[{p:[[lon,lat]...], color, width?, opacity?, closed?}], dots:[{lon,lat,color?,r?}],
  //         labels:[{lon,lat,text,hpx?,color?,alt?}], sats:[{lon,lat,altKm,name,color?}],
  //         fills:[{p:[[lon,lat]...]（未闭合外环）, color, opacity}]（Polygon 区域填充） }
  let satLayerGroup = null, treeSubGroup = null, treeDotGroup = null
  const treeNameSprites = []
  // 卫星层的标注（关联星仰角线的角度 / 星名，每拍随星位整层重建）：贴图走与标记层同一套缓存（cachedCovLabel，
  // 另开一份表），不再每拍每个标签现画一张画布、上传一次纹理 —— 画法同 makeCovLabel（covLabelCanvas），画面逐像素不变。
  // 贴图打 _shared，整层拆掉时不随精灵释放；本轮没用到的在 setSatLayer 末尾放掉，层清空时整表放掉
  const satLabelCache = new Map(), texUsedSat = new Set()
  function clearSatLayer() {
    disposeGroup(treeSubGroup); treeSubGroup = null
    disposeGroup(treeDotGroup); treeDotGroup = null
    treeNameSprites.length = 0
    if (!satLayerGroup) return
    satLayerGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { lineMats.delete(o.material); if (o.material.map && !o.material.map._shared) o.material.map.dispose(); o.material.dispose() } })
    scene.remove(satLayerGroup); satLayerGroup = null
  }
  function setSatLayer(spec) {
    clearSatLayer()
    texUsedSat.clear()
    if (!spec) { sweepTexCache(satLabelCache, texUsedSat, 0); return }
    const g = new THREE.Group()
    // Polygon 区域填充：lon/lat 平面 earcut 三角化，再按最长边二分递归细分贴球——大三角形的平面弦
    // 会切入地球内部被深度测试吃掉（与折线 densify 同一问题）。细分中点取 lon/lat 线性中点，与边界线
    // densifyDeg 的线性插值几何一致。
    for (const f of (spec.fills || [])) {
      if (!f.p || f.p.length < 3) continue
      const ring = unwrapRing(f.p)
      const flat = []
      for (const q of ring) flat.push(q[0], q[1])
      const idx = earcut(flat, [])
      if (!idx.length) continue
      const pos = []
      // 半径 1.00075 + 最长边 ≤2°：2° 弦的最大下垂 ≈R·θ²/8≈1.5e-4，最低点 1.0006 仍高于陆地面(1.0004)不被吃；
      // 又低于本层线(1.0008)。
      const push = (q) => { const v = llaToVec(q[1], q[0], 0).multiplyScalar(1.00075); pos.push(v.x, v.y, v.z) }
      const e2 = (u, w) => { const dx = u[0] - w[0], dy = u[1] - w[1]; return dx * dx + dy * dy }
      const mid = (u, w) => [(u[0] + w[0]) / 2, (u[1] + w[1]) / 2]
      const sub = (a, b, c, depth) => {
        const ab = e2(a, b), bc = e2(b, c), ca = e2(c, a), mx = Math.max(ab, bc, ca)
        if (depth >= 14 || mx <= 4) { push(a); push(b); push(c); return }   // 最长边 ≤2°
        if (mx === ab) { const m = mid(a, b); sub(a, m, c, depth + 1); sub(m, b, c, depth + 1) }
        else if (mx === bc) { const m = mid(b, c); sub(b, m, a, depth + 1); sub(m, c, a, depth + 1) }
        else { const m = mid(c, a); sub(c, m, b, depth + 1); sub(m, a, b, depth + 1) }
      }
      for (let t = 0; t < idx.length; t += 3) {
        const i0 = idx[t] * 2, i1 = idx[t + 1] * 2, i2 = idx[t + 2] * 2
        sub([flat[i0], flat[i0 + 1]], [flat[i1], flat[i1 + 1]], [flat[i2], flat[i2 + 1]], 0)
      }
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
      // 与 GRD 覆盖的叠加规则（2D/3D 统一）：填充画在覆盖场之前（renderOrder 4 < 覆盖 5）——
      // 叠加区只显示覆盖图颜色，Polygon 在该处只剩边线（边线 renderOrder 6 始终在覆盖之上）。
      // 半径 1.00075 仅为高于陆地面不被地形吃掉；混合先后由 renderOrder 决定，与半径无关（均不写深度）。
      const op = Math.max(0, Math.min(1, f.opacity != null ? f.opacity : 0.18))
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color: f.color != null ? f.color : 0x66ddff, transparent: true, opacity: op, side: THREE.DoubleSide, depthWrite: false
      }))
      mesh.renderOrder = 4
      g.add(mesh)
    }
    for (const ln of (spec.lines || [])) {
      if (!ln.p || ln.p.length < 2) continue
      const pts = ln.p.map(([lon, lat]) => llaToVec(lat, lon, 0).multiplyScalar(1.0008))
      if (ln.closed !== false) pts.push(pts[0].clone())
      g.add(fatStrip(pts, ln.color != null ? ln.color : 0x66ddff, ln.width || 1.4, ln.opacity != null ? ln.opacity : 0.92, 6))
    }
    for (const d of (spec.dots || [])) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(d.r || 0.009, 12, 12), new THREE.MeshBasicMaterial({ color: d.color != null ? d.color : 0xffd27a }))
      dot.position.copy(llaToVec(d.lat, d.lon, 0).multiplyScalar(1.002)); dot.renderOrder = 11; g.add(dot)   // 1.002：抬离陆地面(1.0004)，斜视角不被地表吃掉
    }
    for (const l of (spec.labels || [])) {
      const spr = cachedCovLabel(l.text, l.hpx, l.color, !!l.bold, satLabelCache, texUsedSat)
      spr.angleAnchor = l.angleAnchor
      spr.position.copy(llaToVec(l.lat, l.lon, l.alt != null ? l.alt : 60)); spr.renderOrder = 12
      // top：关深度测试（不被球面裁切/遮挡）+ _dir 半球剔除（转到背面由 updateLabels 淡出隐藏），
      // 与国家名/标记文字同一套策略；未标 top 的（如仰角线角度标注）维持原有开深度测试行为。
      if (l.top) { spr.material.depthTest = false; spr._dir = spr.position.clone().normalize() }
      g.add(spr)
    }
    const subs = [], orbitDots = []
    for (const s of (spec.sats || [])) {
      if (!Number.isFinite(s.lon) || !Number.isFinite(s.lat)) continue
      const px = (s.iconSize || 10) * 1.6
      if (s.groundIcon) subs.push({ lat: s.lat, lon: s.lon, px, colorHex: s.color })
      if (s.orbitDot) orbitDots.push({ lat: s.lat, lon: s.lon, altKm: s.altKm, px, colorHex: s.color })
      if (!s.name || s.labelShow === false) continue
      const spr = cachedCovLabel(s.name, (s.labelSize || 9) / 533, s.nameColor, !!s.labelBold, satLabelCache, texUsedSat)
      if (s.orbitDot != null) {
        // 按锚点判遮挡。贴地文字若逐像素测深，斜视时靠球心的笔画会被地球裁掉。
        spr.material.depthTest = false
        spr._px = (s.labelSize || 9) * 2
        spr._ar = spr.scale.x / spr.scale.y
        // 按字形描边下沿定位，扣除贴图底部留白。相同星名及字样只量一次。
        const tex = spr.material.map
        if (tex._bottomPad == null) {
          const ctx = tex.image.getContext('2d')
          const descent = ctx.measureText(s.name).actualBoundingBoxDescent + ctx.lineWidth / 2
          tex._bottomPad = Math.max(0, 0.5 - descent / tex.image.height)
        }
        const ground = s.iconShow !== false || s.focusSub ? llaToVec(s.lat, s.lon, 0).multiplyScalar(1.0012) : null
        // 可见性层接管图标时，星下点用该层的尺寸，在轨点用其出厂圆点尺寸。
        const dotPx = s.orbitDot ? px : (s.iconShow !== false ? DEF_CFG.dotPx : 0)
        treeNameSprites.push({ spr, orbit: llaToVec(s.lat, s.lon, s.altKm), ground, px, dotPx, focusSub: s.focusSub, focusDot: s.focusDot })
      }
      spr.position.copy(llaToVec(s.lat, s.lon, s.altKm != null ? s.altKm : 35786)); spr.renderOrder = 14; g.add(spr)
    }
    if (subs.length) {
      treeSubGroup = buildPointLayers(subs, focusSatTexture(), FOCUS_SAT_PX, 0xffffff, 17, 1.0012)
      scene.add(treeSubGroup)
    }
    treeDotGroup = buildDotLayer(orbitDots)
    if (treeDotGroup) scene.add(treeDotGroup)
    satLayerGroup = g; scene.add(g)
    sweepTexCache(satLabelCache, texUsedSat, 0)
  }

  // 把视角转到某经纬度正对（覆盖加载后定位用）
  function faceLonLat(lon, lat, altKm = 0) {
    const point = llaToVec(lat || 0, lon, altKm)
    const minDistance = altKm > 0 ? Math.min(controls.maxDistance, point.length() + 0.2) : 0
    faceTo(point, minDistance)
  }

  // ===================== 鼠标拾取经纬度 / 标记 / 轨迹 =====================
  // 渲染坐标(半径1) -> 经纬度（llaToVec 的逆）
  function vecToLatLon(p) {
    const lat = 90 - Math.acos(Math.max(-1, Math.min(1, p.y))) * 180 / Math.PI
    let lon = Math.atan2(p.z, -p.x) * 180 / Math.PI - 180
    lon = ((lon % 360) + 540) % 360 - 180
    return { lat, lon }
  }
  // 屏幕坐标 -> 地球表面经纬度（命中近侧半球），未命中返回 null
  function pickGlobe(clientX, clientY) {
    const r = domRect()
    const ndcv = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1)
    ray.setFromCamera(ndcv, camera)
    const o = ray.ray.origin, d = ray.ray.direction
    const b = 2 * o.dot(d), c = o.dot(o) - 1, disc = b * b - 4 * c
    if (disc < 0) return null
    const t = (-b - Math.sqrt(disc)) / 2
    if (t < 0) return null
    return vecToLatLon(o.clone().add(d.clone().multiplyScalar(t)))
  }
  // 拖拽波束（对地）/ 拖数值标签 专用拾取：命中地球取落点；未命中（光标推出地球轮廓）按
  // 【方位不变、极角钉在地平圈】给点，让拖拽贴着地平推到可见极限。
  // 别拿「射线对球心的最近趋近点」当兜底：那个点的极角是 90°−ψ，光标越往外拖落点反而往回缩，
  // 到轮廓处折返，拖起来像被弹回去。这里用显式的 (轴, 面内垂向) 分解，全程单调。
  function pickGlobeOrLimb(clientX, clientY) {
    const hit = pickGlobe(clientX, clientY)
    if (hit) return hit
    const r = domRect()
    const ndcv = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1)
    ray.setFromCamera(ndcv, camera)
    const o = ray.ray.origin, d = ray.ray.direction.clone().normalize()
    const D = o.length()
    if (!(D > 1)) return null
    const axis = o.clone().divideScalar(D)             // 地心 → 相机 单位矢量
    const cosPsi = -d.dot(axis)
    const perp = d.clone().addScaledVector(axis, cosPsi)
    const pl = perp.length()
    if (pl < 1e-9) return null
    perp.divideScalar(pl)
    const th = Math.acos(Math.min(1, 1 / D))           // 切点自轴起算的地心角（地平圈）
    return vecToLatLon(axis.multiplyScalar(Math.cos(th)).addScaledVector(perp, Math.sin(th)))
  }

  // ===== 对星覆盖分析的拖拽：绕【源星】转方向 =====
  // 不能沿用「光标落在某个球面上」那一套：源星常常根本不在画面里（GEO 源星在 6.6RE，相机看地球时它在视锥外），
  // 以它为心的拾取球也就无从抓起。这里改成【相机轴转台】：光标的屏幕位移 → 绕相机 右/上 轴转视轴，
  //   · 没有屏幕锚点，源星在不在画面里都能拖；
  //   · 转量随光标线性累加，不封顶 —— 4π 全向可达（一次拖不到就松开再拖，转角连续累加）；
  //   · 增益 = |相机→落点| / |源星→落点|，即「屏上转多少度、波束就跟着转多少度」的一阶跟手比例，
  //     GEO 打地球这类长射线增益 ≈0.36（拖得慢而准），近距离对星增益接近 1。
  // 回调给的是【世界系旋转四元数】而不是经纬度：指向是 3D 转动，用一个落点表达不了（少一个自由度）。
  let beamDragPivot = null, ttA = null
  const TT_GAIN = [0.12, 6]
  // 高度直接当场景高度用：这两个点只用来算增益（一个比值），差那 7 km 的 A/RE 口径无关紧要
  const llaVecOf = (p) => (p && Number.isFinite(p.lon) ? llaToVec(p.lat || 0, p.lon, p.altKm || 0) : null)
  // ★ 渲染系 → ECEF 的定轴换算（由 llaToVec 反推：渲染 (x,y,z) = ECEF (X, Z, −Y)，故反向是 (x, −z, y)）。
  //   转出去的四元数要作用在【ECEF 的视轴】上，轴不换算就是绕错轴转 —— 表现为「拖了半天只挪一点点、
  //   方向还不对」，且随卫星经度变化而变，极难从画面上看出来。
  const toEcefAxis = (v) => new THREE.Vector3(v.x, -v.z, v.y)
  function beginTurntable(clientX, clientY) {
    const S = llaVecOf(beamDragPivot && beamDragPivot.sat)
    if (!S) { ttA = null; return }
    const T = llaVecOf(beamDragPivot.tip)
    const L = T ? Math.max(1e-4, T.distanceTo(S)) : Math.max(1e-4, camera.position.distanceTo(S) * 0.5)
    const a = camera.position.distanceTo(T || S)
    ttA = {
      x: clientX, y: clientY,
      right: toEcefAxis(new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize()),
      up: toEcefAxis(new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize()),
      gain: Math.min(TT_GAIN[1], Math.max(TT_GAIN[0], a / L)),
      k: 2 * Math.tan(camera.fov * Math.PI / 360) / Math.max(1, renderer.domElement.getBoundingClientRect().height)
    }
  }
  const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion()
  function turntableQuat(clientX, clientY) {
    if (!ttA) return null
    const ax = Math.atan((clientX - ttA.x) * ttA.k) * ttA.gain        // 右拖 → 视轴朝屏幕右转
    const ay = Math.atan((clientY - ttA.y) * ttA.k) * ttA.gain        // 下拖 → 视轴朝屏幕下转
    _q1.setFromAxisAngle(ttA.up, -ax)
    _q2.setFromAxisAngle(ttA.right, -ay)
    _q1.multiply(_q2)
    return { q: [_q1.x, _q1.y, _q1.z, _q1.w] }
  }
  const pickDragStart = (x, y) => { if (!beamDragPivot) return pickGlobeOrLimb(x, y); beginTurntable(x, y); return turntableQuat(x, y) }
  const pickDragMove = (x, y) => (beamDragPivot ? turntableQuat(x, y) : pickGlobeOrLimb(x, y))
  let onHover = null, onRightClick = null
  function setOnHover(fn) { onHover = fn }
  function setOnRightClick(fn) { onRightClick = fn }
  // 拖拽波束模式：左键拖动地球时不旋转，改为回调经纬度（拖动 boresight）
  let beamDragMode = false, onBeamDrag = null, beamDragging = false
  // 协调区多边形 / 航迹绘制态：左键【单击】加一个点（同 QGIS 数字化 / SATSOFT §5.2）；左键按住拖过点击阈值 = 起笔，
  // 沿路径按屏幕像素阈值连续加点（徒手画）。转地球归 Shift + 左键拖动（工具态通则，见 toolLock）。右键加点仍并存。
  let polyDrawMode = false, onPolyDraw = null, polyDrawing = false, drawLX = 0, drawLY = 0
  let lastDrawClick = null   // 绘制态上一次单击 {x,y,t}：双击 = 两次单击落在同一处，第二下不重复加点
  let drawArm = null         // 绘制态左键按下的武装点 {x,y}：原地抬起 = 单击加点，拖过阈值 = 起笔（见 pointermove）
  // 宿主可限制拖波束的起拖区域。
  // 不给 = 恒接管。pressLock：这一下左键归工具 → 本次按压期间停旋转（OrbitControls 在 move 时才查 enableRotate）
  let beamDragHit = null, pressLock = false
  // 放置模式（波束合成）：左键点击（未拖动）在球面落点回调 onPlace(ll)
  let placeMode = false, onPlace = null
  // 工具态（页面经 setToolLock 给：任一地图工具开着）：左键归工具，转地球只认 Shift + 左键拖动（口径见 shared/mapToolNav.js）。
  // 本渲染器自己的模态（拖波束 / 绘制 / 放置 / 拖标记）开着也算，与页面那把锁取并集（toolOn）。
  // navPress：这一下是工具态里的 Shift + 左键 → 归地图，工具与点选都不接（抬起时清）
  let toolLock = false, navPress = false
  const POLY_DRAW_MIN2 = 14 * 14   // 相邻加点最小屏幕间距²（px）
  // 标记拖拽（点标记/地球站/航点）：状态先于 updateRotate 声明 —— 它读 markerDragging，setup 期被调到会撞 TDZ
  const HIT_MIN = 11    // 命中半径下限（屏幕 px）：与 2D 侧同值
  // 逐类开关：三类都只在各自的「调整位置 / 调点」态下为真，不在那个态里压住标记＝照常转地球（2D 侧同口径）。
  // 每项 true＝整类可拖 / false＝不可拖 / 字符串＝只认归属它的那些（航点＝所属航迹 id）
  let markerDragOn = { point: false, station: false, waypoint: false }
  let onMarkerDrag = null, markerDragging = null, markerGrab = null
  const markerDragAny = () => !!(markerDragOn.point || markerDragOn.station || markerDragOn.waypoint)
  const dragOk = (kind, owner) => { const v = markerDragOn[kind]; return v === true || (!!v && v === owner) }
  const toolOn = () => !!(toolLock || beamDragMode || polyDrawMode || placeMode || markerDragAny())
  // 按下那一刻「标记与光标」的经纬差：拖动期间保持这个差，标记不会先跳到光标底下再跟着走
  // （地球站/图钉这类立在锚点上的符号，抓的往往是形体上半，不保差就是按下即位移大半个图标）。2D 侧同口径。
  const shortLon = (d) => ((d + 540) % 360) - 180
  const dragLL = (ll) => (!ll || !markerGrab ? ll
    : { lat: Math.max(-90, Math.min(90, ll.lat + markerGrab.dLat)), lon: shortLon(ll.lon + markerGrab.dLon) })
  // 拖波束/绘制态/拖标记均停旋转。跟随卫星时左键转的是驱动的局部相机（地球控件已整个停用），同一把闸一并给它 ——
  // 不给的话工具态压住左键，局部相机照转、工具那头却收不到拖动
  const updateRotate = () => {
    const lock = !!(pressLock || markerDragging)
    controls.enableRotate = !lock
    if (followDriver && followDriver.setRotate) followDriver.setRotate(!lock)
  }
  function setBeamDragMode(v) { beamDragMode = !!v; if (!v) beamDragging = false; updateRotate(); renderer.domElement.style.cursor = beamDragMode ? 'move' : (polyDrawMode ? 'crosshair' : '') }
  function setOnBeamDrag(fn) { onBeamDrag = fn }
  // 拖拽的拾取方式：给 {sat:{lon,lat,altKm}, tip:{lon,lat,altKm}} → 绕源星转方向（对星覆盖分析，
  // tip=当前视轴落点，只用来定转动增益）；给 null → 回到地表落点拾取（对地覆盖分析）。
  function setBeamDragPivot(p) {
    beamDragPivot = (p && p.sat && Number.isFinite(p.sat.lon)) ? { sat: p.sat, tip: p.tip || null } : null
  }
  function setPolyDrawMode(v) { polyDrawMode = !!v; polyDrawing = false; drawArm = null; updateRotate(); renderer.domElement.style.cursor = polyDrawMode ? 'crosshair' : (beamDragMode ? 'move' : (placeMode ? 'crosshair' : '')) }
  // 放置模式（波束合成）：把「无拖动的左键点击」变为落点
  function setPlaceMode(v) { placeMode = !!v; renderer.domElement.style.cursor = placeMode ? 'crosshair' : (polyDrawMode ? 'crosshair' : (beamDragMode ? 'move' : '')) }
  function setOnPlace(fn) { onPlace = fn }
  function setOnPolyDraw(fn) { onPolyDraw = fn }
  // ===== 标记拖拽（点标记 / 地球站 / 航点：光标压在符号上按住即拖，球体此时不转）=====
  // 命中表由 setMarkers / setTrajectories 建（markerHits / trajHits），拖动回调
  // onMarkerDrag(target, lonlat, 'start'|'move'|'end')，target = { kind, id, tid? }。
  // ★ 命中半径按【图上真实画多大】折算屏幕像素（_px × zoomK），符号调大抓取区跟着大；
  //   下限 HIT_MIN 是手感底线：出厂圆点上屏只有 4px 宽，按真实尺寸判等于抓不住。
  const _mp = new THREE.Vector3()
  function markerAtScreen(clientX, clientY) {
    if (!markerDragAny()) return null
    const r = domRect()
    const mx = clientX - r.left, my = clientY - r.top
    const zoomK = LABEL_REF_DIST / zoomDist()   // 与 rescaleMarkers 同一把尺：跟随卫星时精灵按固定系数画，命中圈跟着
    let best = null, bd = Infinity
    // 航点在最下、地球站在最上 —— 与图上的压盖次序反过来找
    const all = markerHits.concat(trajHits)
    for (let i = all.length - 1; i >= 0; i--) {
      const h = all[i]
      if (!dragOk(h.kind, h.tid)) continue     // 没进「调整位置 / 调点」态：不可拖，也不参与命中
      if (occludedByGlobe(h.pos)) continue     // 转到地球背面的标记看不见，也不该被抓中
      _mp.copy(h.pos).project(camera)
      const sx = (_mp.x * 0.5 + 0.5) * r.width, sy = (-_mp.y * 0.5 + 0.5) * r.height
      const cy = sy - (h.off || 0) * zoomK     // 立在锚点上的符号：抓的是形体中心
      const hit = Math.max(HIT_MIN, (h.px || 6) * zoomK * 0.5 + 4)
      const dd = Math.hypot(sx - mx, cy - my)
      if (dd <= hit && dd < bd) { bd = dd; best = h }
    }
    return best
  }
  function endMarkerDrag() {
    if (!markerDragging) return
    const t = markerDragging; markerDragging = null; markerGrab = null; updateRotate()
    if (onMarkerDrag) onMarkerDrag(t, null, 'end')
  }
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (markerDragging) {
      const ll = pickGlobeOrLimb(e.clientX, e.clientY)
      if (ll && onMarkerDrag) onMarkerDrag(markerDragging, dragLL(ll), 'move')
      if (onHover) onHover(ll)
      return
    }
    // 悬停到可拖的标记上变手型（各模态自己的光标优先，不抢）
    if (!beamDragMode) {
      const onMk = markerDragAny() && !!markerAtScreen(e.clientX, e.clientY)
      if (onMk) renderer.domElement.style.cursor = 'move'
      else if (!polyDrawMode && !placeMode) renderer.domElement.style.cursor = ''
      else renderer.domElement.style.cursor = 'crosshair'
    }
    if (beamDragging) { const ll = pickDragMove(e.clientX, e.clientY); if (ll && onBeamDrag) onBeamDrag(ll, 'move') }
    // 绘制态按住拖过点击阈值（与 pointerup 判单击同一把 6 px）：起笔，第一个点落在按下处，之后按 POLY_DRAW_MIN2 节流加点
    if (drawArm && (e.buttons & 1) && Math.abs(e.clientX - drawArm.x) + Math.abs(e.clientY - drawArm.y) > 6) {
      const a = drawArm; drawArm = null
      polyDrawing = true; drawLX = a.x; drawLY = a.y
      try { renderer.domElement.setPointerCapture(e.pointerId) } catch { /* ignore */ }
      const ll = pickGlobe(a.x, a.y); if (ll && onPolyDraw) onPolyDraw(ll, 'start')
    }
    if (polyDrawing) { const dx = e.clientX - drawLX, dy = e.clientY - drawLY; if (dx * dx + dy * dy >= POLY_DRAW_MIN2) { drawLX = e.clientX; drawLY = e.clientY; const ll = pickGlobe(e.clientX, e.clientY); if (ll && onPolyDraw) onPolyDraw(ll, 'move') } }
    if (onHover) onHover(pickGlobe(e.clientX, e.clientY))
  })
  renderer.domElement.addEventListener('pointerleave', () => { if (onHover) onHover(null) })
  // 第三参 satIdx：右键正压在一颗星上时给它在渲染集里的下标（与左键点选同一套拾取，见 pickSatAt），否则 −1。
  // 老调用方只收两个参数，不受影响。跟随卫星期间不做星拾取（地球相机贴着主星，按地心距离折算的阈值失真）。
  // 第四参 entHit：右键正压在地球站 / 点标记 / 航迹载具（精灵或模型图标）上时给 entityAtScreen 的结果，否则 null（老调用方只收三个参数）。
  renderer.domElement.addEventListener('contextmenu', (e) => { e.preventDefault(); if (onRightClick) onRightClick(pickGlobe(e.clientX, e.clientY), { x: e.clientX, y: e.clientY }, followDriver ? -1 : pickSatAt(e.clientX, e.clientY), followDriver ? null : entityAtScreen(e.clientX, e.clientY, ['station', 'point', 'vehicle'])) })

  // ===== 贴图缓存清扫 =====
  // 标记的颜色/形状是【滑杆与色轮】调出来的：拖一次色轮 input 连发几十上百次，每个签名一张贴图，
  // 不清扫就是一路往显存里堆（128²/256² 一张，还都打了 _shared，disposeGroup 不会替它们收尸）。
  // 做法：每次重建标记层时记下本轮真正用到的签名，建完把没用到的当场 dispose —— 上一组的材质此时
  // 已被 disposeGroup 收掉，不会有人还引着它们。缓存小于 keep 时连扫都不扫（常态就三五个签名）。
  const texUsedMk = new Set(), texUsedTj = new Set()
  function sweepTexCache(cache, used, keep) {
    if (cache.size <= keep) return
    for (const [k, v] of cache) {
      if (used.has(k)) continue
      if (v && v.isTexture) v.dispose()
      else if (v && v.mat) { if (v.mat.map) v.mat.map.dispose(); v.mat.dispose() }   // dotCache 存的是 { mat }
      cache.delete(k)
    }
  }

  // 地球站图标（J4：精致立体卡塞格伦天线——淡填充碟面 + 边缘高光 + 四脚馈源 + 叉臂座架 + 落影），共用一张贴图
  let stationTex = null
  const STATION_TEX = 256        // 贴图边长：地球站上屏一般十几到几十 px，256 足够清晰
  function stationTexture() {
    if (!stationTex) {
      // ★ 贴图源从一开始就是一张【定尺寸】画布，SVG 解码回来只往里画一笔（不换 image）。
      //   原来那条「先挂一张空 THREE.Texture、onload 再把 image 换上去」的路会撞 WebGL 的不可变纹理：
      //   首帧上传的是空图（1×1 immutable storage），图片回来后 three 走 texSubImage2D 尺寸对不上 ——
      //   实测控制台连报 texSubImage2D: bad image data / Texture is immutable，地球站图标整个不出现，
      //   而且只在「首帧早于解码」时发作（主窗口启动慢常常侥幸躲过，换色新建的那张必中）。
      //   同 vehicleTexture 那条注释：这一层不能依赖「后面还会有帧来补传」。
      const c = document.createElement('canvas'); c.width = c.height = STATION_TEX
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t._shared = true
      const img = new Image()
      img.onload = () => { c.getContext('2d').drawImage(img, 0, 0, STATION_TEX, STATION_TEX); t.needsUpdate = true; invalidate() }
      img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(stationSvg())))
      stationTex = t
    }
    return stationTex
  }

  // 聚焦卫星图标（与 2D 平面图 drawSatIcon 同款矢量：双侧 3×2 太阳能板 + 中央星体），白色，复用一张贴图
  const FOCUS_SAT_SVG = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 120'>" +
    "<g fill='#ffffff' stroke='rgba(8,12,18,0.92)' stroke-width='4' stroke-linejoin='round' transform='rotate(-20 60 60)'>" +
    "<rect x='8' y='41' width='10' height='16' rx='3'/><rect x='21' y='41' width='10' height='16' rx='3'/><rect x='34' y='41' width='10' height='16' rx='3'/>" +
    "<rect x='8' y='63' width='10' height='16' rx='3'/><rect x='21' y='63' width='10' height='16' rx='3'/><rect x='34' y='63' width='10' height='16' rx='3'/>" +
    "<rect x='76' y='41' width='10' height='16' rx='3'/><rect x='89' y='41' width='10' height='16' rx='3'/><rect x='102' y='41' width='10' height='16' rx='3'/>" +
    "<rect x='76' y='63' width='10' height='16' rx='3'/><rect x='89' y='63' width='10' height='16' rx='3'/><rect x='102' y='63' width='10' height='16' rx='3'/>" +
    "<rect x='49' y='35' width='22' height='50' rx='10'/></g></svg>"
  let focusSatTex = null
  function focusSatTexture() {
    if (focusSatTex) return focusSatTex
    focusSatTex = new THREE.Texture(); focusSatTex.colorSpace = THREE.SRGBColorSpace
    const img = new Image(); img.onload = () => { focusSatTex.image = img; focusSatTex.needsUpdate = true; invalidate() }
    img.src = 'data:image/svg+xml;base64,' + btoa(FOCUS_SAT_SVG)
    return focusSatTex
  }
  // 航迹载具图标（船舶 / 飞机，与 2D 平面图同一份形状 → viz/vehicleSymbol.js）：单色件，按航迹色染。
  // 同（类型|色）共用一张贴图；打 _shared 标记，disposeGroup 见到就跳过 —— 航迹每改一次都重建整组，
  // 贴图不该跟着一起重造重传。
  const vehTexCache = new Map()
  function vehicleTexture(kind, ink) {
    const key = kind + '|' + ink
    texUsedTj.add(key)
    let t = vehTexCache.get(key)
    if (!t) {
      // ★ 现画在 canvas 上（同步），不走「SVG → Image → Texture」那条异步路：出图/离屏只渲有限
      //   几帧，图片没回来那一帧上传的是空图，后面又没有帧来补传，图标会整个不出现。
      t = new THREE.CanvasTexture(vehicleCanvas(kind, ink, 256))
      t.colorSpace = THREE.SRGBColorSpace; t._shared = true
      vehTexCache.set(key, t)
    }
    return t
  }
  // 圆点精灵：同色共用一份贴图 + 一份材质。多选聚焦几百颗时，每次刷新都为每颗现画一张 32px canvas
  // 并上传纹理是纯固定开销；缓存后同色只做一次。共享件打 _shared 标记，disposeGroup 见到就跳过。
  // （调用处只改 position/scale/renderOrder，从不改材质属性，故材质可安全共享。）
  const dotCache = new Map()
  function makeDot(hex) {
    texUsedTj.add('d|' + hex)
    let hit = dotCache.get('d|' + hex)
    if (!hit) {
      const s = 32, c = document.createElement('canvas'); c.width = c.height = s
      const x = c.getContext('2d')
      x.beginPath(); x.arc(16, 16, 9, 0, Math.PI * 2); x.fillStyle = hex; x.fill()
      x.lineWidth = 3; x.strokeStyle = 'rgba(255,255,255,0.92)'; x.stroke()
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t._shared = true
      const m = new THREE.SpriteMaterial({ map: t, depthTest: true, depthWrite: false, transparent: true }); m._shared = true
      hit = { mat: m }
      dotCache.set('d|' + hex, hit)
    }
    return new THREE.Sprite(hit.mat)
  }
  // 点标记序号徽标精灵（圈 1、圈 2）：贴图按编号缓存 —— setMarkers 每推进一拍就重建一次（仰角要刷新），
  // 同一串编号不必反复现画画布 + 上传纹理。贴图打 _shared，disposeGroup 见到就跳过（同 dotCache）。
  const badgeCache = new Map()
  const BADGE_TEX = 128          // 贴图边长：徽标上屏一般十几到几十 px，128 足够清晰且不占显存
  // ★ 缓存键＝编号 + 配色：只按编号存的话，改了盘色/圈色/字色仍会拿回旧贴图（改色像没生效）
  function badgeTexture(text, style) {
    const st = style || {}
    const key = text + '|' + (st.fill || '') + '|' + (st.fillOpacity != null ? st.fillOpacity : '') + '|' + (st.ring || '') + '|' + (st.ink || '')
    texUsedMk.add('b|' + key)
    let t = badgeCache.get('b|' + key)
    if (!t) {
      const c = document.createElement('canvas'); c.width = c.height = BADGE_TEX
      paintNumBadge(c.getContext('2d'), BADGE_TEX / 2, BADGE_TEX / 2, BADGE_TEX * BADGE_TEX_FILL, text, UI_FONT, st)
      t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t._shared = true
      badgeCache.set('b|' + key, t)
    }
    return t
  }
  // ★ depthTest 关 + 半球剔除（_dir）：与文字标签 / 地球站图标同策略。开着 depthTest 时整枚徽标按锚点
  //   （地表）深度参与测试，而精灵是【屏幕朝向】的平面 —— 靠视野中心那一侧的地球曲面比锚点更近，会把
  //   徽标啃掉一块（症状：每枚徽标朝球心那侧缺一角，越大越明显）。改为始终完整浮在地表之上，转到背面
  //   由 rescaleMarkers 按 _dir 隐藏/淡出。圆点没这毛病是因为它只有几个像素，啃掉那一圈看不出来。
  // ★ 材质逐枚新建（贴图仍按编号共享）：_dir 的近地平淡出要改 material.opacity，共享材质会被互相改写。
  function makeNumBadge(text, style) {
    return new THREE.Sprite(new THREE.SpriteMaterial({ map: badgeTexture(text, style), depthTest: false, depthWrite: false, transparent: true }))
  }

  let markersGroup = null, trajGroup = null, focusSatGroup = null
  // 标记拖拽命中表：setMarkers / setTrajectories 每次重建时一并重建。pos=世界坐标，
  // px=屏幕上的视觉直径，off=形体中心相对锚点的上移量（天线/图钉这类立在锚点上的符号，抓的是形体不是那一个像素）。
  let markerHits = [], trajHits = []
  // 站 / 点符号的外廓圆（'st:' / 'pt:' + id → { off: 圆心在锚点上方 px, r: 半径 px }，zoomK = 1 时的值）：图上链路的箭头尖让开它（linkEndTip）
  const markerDisc = new Map()
  // 材质延后到下一次出帧之后再释放（整组重建时）：旧材质当场 dispose 会让同键着色器程序的引用数先落到 0、three 立即删掉程序，
  // 下一帧新材质再整套重编（getProgramInfoLog 同步等链接）—— 时钟播放时标记层每拍重建一次，200 站实测占主线程三成。
  // 旧材质多活一帧，新材质就直接复用同一程序；画面逐像素不变。积压过多（长时间不出帧）就当场放掉。
  const _retiredMats = []
  function flushRetiredMats() { for (let i = 0; i < _retiredMats.length; i++) _retiredMats[i].dispose(); _retiredMats.length = 0 }
  function retireMat(m) { _retiredMats.push(m); if (_retiredMats.length > 8192) flushRetiredMats() }
  function disposeGroup(grp) { if (grp) { grp.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material && !o.material._shared) { lineMats.delete(o.material); if (o.material.map && !o.material.map._shared && o.material.map !== focusSatTex) o.material.map.dispose(); retireMat(o.material) } }); scene.remove(grp) } }
  // 聚焦卫星当前星下点图标（与 2D 同款，固定 30px 基准——与 2D sizes.satIcon 默认值一致，随 3D 缩放联动）；
  // depthTest 关 + _dir 半球剔除，复用地球站图标同一套策略，转到背面自动隐藏，不会被地球遮挡。
  // 屏幕像素固定尺寸的「贴图点层」：同贴图、同（大小|染色）的点合成一个 THREE.Points —— 一次 draw call。
  // sizeAttenuation:false ⇒ material.size 就是屏幕像素（three 内部已乘 pixelRatio）；点在地表/轨道高度之上，
  // 被地球挡住由深度测试自然剔除，不再需要逐帧 occludedByGlobe / _dir 半球剔除。
  // pts._px 记基准像素，供随缩放联动的层逐帧改 size（见 rescalePointLayers）。
  // 背面剔除：深度测试对「点」是按点心那一个深度整片比的 —— 贴近地表的星下点图标在地平附近会被
  // 地球啃掉半块（点心在地表之上、可屏幕方块压在更近的球面上）。故 depthTest 关掉，改在顶点着色器里
  // 做与 occludedByGlobe 逐字相同的判定：相机→该点的线段若先穿过单位球，就把点尺寸打到 0（＝不画）。
  // ★ 这是原来 Sprite 版「depthTest:false + 每帧 _dir 半球剔除 / occludedByGlobe」的等价物，
  //   放进 GPU 后与颗数无关，而且比半球判据更准（卫星在轨高度时地平之外仍可见的那圈也对）。
  const CULL_GLSL = `
    vec3 camToP = -cameraPosition + transformed;
    float qa = dot(camToP, camToP);
    float qb = 2.0 * dot(cameraPosition, camToP);
    float qc = dot(cameraPosition, cameraPosition) - 1.0;
    float disc = qb * qb - 4.0 * qa * qc;
    if (disc > 0.0) {
      float t0 = (-qb - sqrt(disc)) / (2.0 * qa);
      if (t0 > 0.0 && t0 < 1.0) gl_PointSize = 0.0;
    }
  `
  function cullBehindGlobe(mat) {
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace('#include <fog_vertex>', '#include <fog_vertex>' + CULL_GLSL)
    }
    mat.customProgramCacheKey = () => 'cullBehindGlobe'
    return mat
  }
  function buildPointLayers(list, tex, pxDefault, tintDefault, order, liftMul) {
    const buckets = new Map()
    for (const q of list) {
      const px = Number(q.px) > 0 ? Number(q.px) : pxDefault
      const tint = Number.isFinite(q.colorHex) ? q.colorHex : tintDefault
      const key = px + '|' + tint
      let b = buckets.get(key)
      if (!b) { b = { px, tint, pos: [] }; buckets.set(key, b) }
      const v = llaToVec(q.lat, q.lon, q.altKm || 0)
      if (liftMul) v.multiplyScalar(liftMul)
      b.pos.push(v.x, v.y, v.z)
    }
    if (!buckets.size) return null
    const g = new THREE.Group()
    for (const b of buckets.values()) {
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3))
      const mat = cullBehindGlobe(new THREE.PointsMaterial({
        map: tex, color: b.tint, size: b.px, sizeAttenuation: false,
        transparent: true, depthTest: false, depthWrite: false, alphaTest: 0.02
      }))
      const pts = new THREE.Points(geo, mat)
      pts.renderOrder = order; pts._px = b.px
      g.add(pts)
    }
    return g
  }
  const FOCUS_SAT_PX = 30   // 出厂基准（focusCfg.subPx 的默认值，仅作旧签名兜底）
  // p：单个 {lat,lon} 或数组（多选时每颗聚焦星各画一个图标，同款同大小，聚焦星区分靠轨道加粗+高亮环，图标本身不再分主次）
  // sizePx/colorHex 为全局默认（旧调用签名）；单点可用 q.px / q.colorHex 覆盖 —— 供聚焦星下点(白·30)
  // 与可见性可见星星下点(面板色·滑块大小)在同一 replace-all 通道里混绘（各自样式，互不覆盖）。
  function setFocusSatLLA(p, sizePx, colorHex) {
    disposeGroup(focusSatGroup); focusSatGroup = null
    const list = (Array.isArray(p) ? p : (p ? [p] : [])).filter((q) => q && Number.isFinite(q.lat) && Number.isFinite(q.lon))
    if (!list.length) return
    const pxG = Number(sizePx) > 0 ? Number(sizePx) : (Number(focusCfg.subPx) > 0 ? Number(focusCfg.subPx) : FOCUS_SAT_PX)   // 可选大小（可见性分析按其滑块传入；缺省取聚焦星设置）
    const tintG = Number.isFinite(colorHex) ? colorHex : (Number.isFinite(focusCfg.subColor) ? focusCfg.subColor : 0xffffff)      // 可选染色（默认取聚焦星设置；可见性传图标色 → 与 2D 一致）
    focusSatGroup = buildPointLayers(list, focusSatTexture(), pxG, tintG, 17, 1.0012)
    if (focusSatGroup) scene.add(focusSatGroup)
  }
  // 标签精灵里字高占整张的比例：makeCovLabel 字号 50、画布高 50+8×2=66，其余是留白。
  // 标注让位要按【字高】算，不是按精灵整高。2D 侧 flatCoverage 的同名常量必须同值。
  const MK_FONT_K = 50 / 66
  // 文字标签：depthTest 关 + 半球剔除 -> 不会被地球边缘裁掉一半，背面整体隐藏
  // dxPx：横向偏移（屏幕 px，>0 摆到锚点右侧、<0 左侧）—— 精灵宽度未知，故按 center.x 换算：
  // 右摆＝把精灵左边缘推到锚点右边 dxPx 处（center.x = −dxPx/W），左摆同理取右边缘。
  // op：用户设的标注透明度，存进 _op 供 rescaleMarkers 与近地平淡出相乘（直接写 material.opacity 会被它覆盖）。
  // bold：字重（烘进贴图；与 2D drawText 的 bold 同口径）。
  function labelSprite(text, lat, lon, color, centerY, px, dxPx, op, bold) {
    const spr = mkLabelCaching ? cachedCovLabel(text, 0.03, color || '#ffffff', !!bold) : makeCovLabel(text, 0.03, color || '#ffffff', !!bold)
    spr.material.depthTest = false
    spr.center.set(0.5, centerY != null ? centerY : -0.35)   // 文字浮在标记上方
    spr.position.copy(llaToVec(lat, lon, 0).multiplyScalar(1.0012))
    spr._dir = spr.position.clone().normalize()
    spr._px = px || 16; spr._ar = spr.scale.x / spr.scale.y; spr.renderOrder = 16
    if (dxPx) {
      const W = spr._px * spr._ar
      spr.center.x = dxPx > 0 ? -dxPx / W : 1 + (-dxPx) / W
    }
    if (op != null && op < 1) { spr._op = Math.max(0, op); spr.material.opacity = spr._op }
    return spr
  }
  // ===== 标记层样式（与 2D 平面图 flatCoverage 的 markCfg 同一份设置，由页面 setMarkStyle 推入）=====
  // 尺寸口径＝屏幕 px @默认视角（随缩放的联动在 rescaleMarkers 里统一乘 zoomK）。
  // 逐条覆盖（某个点/某个站自己的颜色与形状）由页面在载荷里解析好，逐条带在 item 上。
  const markCfg = {
    ptShape: 'circle', ptColor: '#ffd24a', ptOpacity: 1, ptDot: 3.5, ptEdge: 0.18, ptEdgeColor: '#ffffff',
    ptIdx: 16, idxFill: '#ffd24a', idxFillOpacity: 0.62, idxRing: '#ffffff', idxInk: '#1b1205',
    ptFont: 14, ptLabelColor: '#ffffff', ptLabelOpacity: 1, ptLabelPos: 'up', ptBold: false,
    stOpacity: 1, stIcon: 16, stFont: 17, stLabelColor: '#ffffff', stLabelOpacity: 1, stLabelPos: 'down', stBold: false,
    tjWidth: 2.2, tjOpacity: 0.95, tjDash: 'solid', tjDot: 4, tjIconOn: true, tjIconPx: 26,
    tjNameOn: false, tjNameFont: 13, tjNameColor: '#ffffff', tjNameBold: false,
    tjCurtain: true   // 飞行航迹「延伸到地面」垂幕（只 3D 有；航行航迹没有高度，不画）
  }
  function setMarkStyle(cfg) { Object.assign(markCfg, cfg || {}) }
  // 标记符号贴图：同（形状|色|透明度|描边）共用一张，改一个点的颜色不必把整层的贴图重造。
  // 打 _shared 标记，disposeGroup 见到就跳过（同 dotCache / vehTexCache）。材质仍逐枚新建 ——
  // 近地平淡出要改 material.opacity，共享材质会被互相改写（同 makeNumBadge 那条注释）。
  const symTexCache = new Map()
  function markSymbolTexture(o) {
    const key = o.shape + '|' + o.fill + '|' + (o.opacity != null ? o.opacity : 1) + '|' + o.edge + '|' + o.edgeColor
    texUsedMk.add(key)
    let t = symTexCache.get(key)
    if (!t) {
      t = new THREE.CanvasTexture(markSymbolCanvas(o, 128))
      t.colorSpace = THREE.SRGBColorSpace; t._shared = true
      symTexCache.set(key, t)
    }
    return t
  }
  function markSymbolSprite(o) {
    return new THREE.Sprite(new THREE.SpriteMaterial({ map: markSymbolTexture(o), depthTest: false, depthWrite: false, transparent: true }))
  }
  // points:[{id,lat,lon,label?,idx?,color?,shape?}]  stations:[{id,lat,lon,name?,color?,shape?}]
  // cfg：整层样式（可选，等价于先调 setMarkStyle）。逐条的颜色/形状由载荷带过来，缺省跟整层。
  function setMarkers(points, stations, cfg) {
    texUsedMkL.clear(); mkLabelCaching = true
    try { setMarkersBody(points, stations, cfg) } finally { mkLabelCaching = false }
    sweepTexCache(mkLabelCache, texUsedMkL, 0)
  }
  function setMarkersBody(points, stations, cfg) {
    if (cfg) setMarkStyle(cfg)
    const ptFont = markCfg.ptFont || 14, stIcon = markCfg.stIcon || 16, stFont = markCfg.stFont || 17
    // 点标记视觉直径（与 2D 同一换算）；精灵整张含留白，故 _px 要按占比放大回去
    const ptD = Math.max(0.5, (markCfg.ptDot != null ? markCfg.ptDot : 3.5) * PT_DOT_K)
    // 序号徽标直径（屏幕 px @100% 缩放，与 2D 同值）
    const idxD = markCfg.ptIdx != null ? markCfg.ptIdx : 16
    const ptPos = markCfg.ptLabelPos || 'up', stPos = markCfg.stLabelPos || 'down'
    disposeGroup(markersGroup); markersGroup = null
    markerHits = []; texUsedMk.clear(); markerDisc.clear()
    const g = new THREE.Group()
    for (const p of (points || [])) {
      const pos = llaToVec(p.lat, p.lon, 0).multiplyScalar(1.0012)
      const sh = markCfg.ptShape || 'circle'
      // p.idx 非空＝带序号：圆本身就是记号（圈心＝该点位置），不再另画圆点
      const mark = p.idx
        ? makeNumBadge(p.idx, { fill: p.color || markCfg.idxFill, fillOpacity: markCfg.idxFillOpacity, ring: markCfg.idxRing, ink: markCfg.idxInk })
        : markSymbolSprite({ shape: sh, fill: p.color || markCfg.ptColor, opacity: markCfg.ptOpacity, edge: markCfg.ptEdge, edgeColor: markCfg.ptEdgeColor })
      mark.position.copy(pos)
      mark._px = p.idx ? idxD / BADGE_TEX_FILL : ptD / MARK_TEX_FILL
      mark._ar = 1; mark.renderOrder = 15
      if (!p.idx) mark.center.set(0.5, texCenterY(sh))   // 图钉＝针尖锚在该点，其余形心锚
      mark._dir = pos.clone().normalize()   // 关了 depthTest，背面靠半球剔除隐藏（见 makeNumBadge）
      if (p.id) mark._mk = 'pt:' + p.id     // 挂了模型：按实体层权重与模型图标交叉淡化（见 rescaleMarkers）
      g.add(mark)
      // 符号外廓（与 2D entityGeom 同式）：off = 形体中心在锚点上方多少（图钉＝针尖锚，形心在上），w / h 选中括号宽高各算
      const eUp0 = p.idx ? idxD * BADGE_R : symbolUp(sh) * ptD, eDn0 = p.idx ? idxD * BADGE_R : symbolDown(sh) * ptD
      if (p.id) markerHits.push({ kind: 'point', id: p.id, pos, lat: p.lat, lon: p.lon, px: p.idx ? idxD : ptD,
        off: (eUp0 - eDn0) * 0.5, w: p.idx ? eUp0 + eDn0 : ptD, h: eUp0 + eDn0 })
      // 文字锚点让位：center.y 以精灵自身高度（＝其 _px）为单位，故把字心距离折回该单位。
      // 0.5−0.85=−0.35 就是原来圆点那档；换成大件符号时按其外沿外推，与 2D 同一条公式。
      // iconPx（有模型且模型层此刻会画它时页面才给）：按模型图标的有效外廓让位（没给时一次多余的运算都不做）。
      // 模型底贴锚点：斜视时向上长（上沿 ≤ iconPx）；正俯视时图标以锚点为心（下沿 ≈ iconPx / 2）—— 两头都让开
      const ip = p.iconPx > 0 ? p.iconPx : 0
      const eUp = ip ? Math.max(eUp0, ip) : eUp0, eDn = ip ? Math.max(eDn0, 0.5 * ip) : eDn0
      const hD = ptFont * 0.9
      const dU = Math.max(0.85 * ptFont, eUp + ptFont * MK_FONT_K * 0.7)
      const dD = Math.max(0.85 * hD, eDn + hD * MK_FONT_K * 0.63)
      const half0 = (p.idx ? idxD : ptD) * 0.5
      const half = ip ? Math.max(half0, 0.5 * ip) : half0
      if (p.id) markerDisc.set('pt:' + p.id, { off: (eUp - eDn) * 0.5, r: Math.max(eUp + eDn, half * 2) * 0.5 })
      if (p.label) {
        const c = markCfg.ptLabelColor, op = markCfg.ptLabelOpacity, bd = !!markCfg.ptBold
        if (ptPos === 'up') g.add(labelSprite(p.label, p.lat, p.lon, c, 0.5 - dU / ptFont, ptFont, 0, op, bd))
        else if (ptPos === 'down') g.add(labelSprite(p.label, p.lat, p.lon, c, 0.5 + dD / ptFont, ptFont, 0, op, bd))
        else g.add(labelSprite(p.label, p.lat, p.lon, c, 0.5, ptFont, (ptPos === 'right' ? 1 : -1) * (half + ptFont * MK_FONT_K * 0.42), op, bd))
      }
      // 聚焦卫星仰角：亮白，恒在符号下方（坐标也摆下方时让到第二行）
      if (p.el) g.add(labelSprite(p.el, p.lat, p.lon, '#ffffff', 0.5 + dD / hD + ((ptPos === 'down' && p.label) ? ptFont * 1.2 / hD : 0), hD, 0, null, !!markCfg.ptBold))
    }
    for (const s of (stations || [])) {
      const pos = llaToVec(s.lat, s.lon, 0).multiplyScalar(1.0012)
      // 关闭深度测试 + 半球剔除（_dir）：与文字标签同策略。地球站图标是「从地表立起」的精灵，开 depthTest 时
      // 整张图按锚点(地表)深度参与测试，低视角/近地平边缘处上半部分会被更近的地球曲面截断遮挡。改为始终完整浮于
      // 地表之上，转到背面时由 rescaleMarkers 按 _dir 自动隐藏/淡出（不会透出地球背面的站点）。
      const st = new THREE.Sprite(new THREE.SpriteMaterial({ map: stationTexture(), depthTest: false, depthWrite: false, transparent: true }))
      // 锚点＝符号里那颗白色址点：center.y 自底算，故取 1−STATION_ANCHOR_Y（2D 侧对应 y − si·ANCHOR_Y）
      st.center.set(STATION_ANCHOR_X, 1 - STATION_ANCHOR_Y); st._px = stIcon
      const up0 = stIcon * STATION_ANCHOR_Y, down0 = stIcon * (1 - STATION_ANCHOR_Y), half0 = stIcon * 0.5
      // iconPx（有模型且模型层此刻会画它）：文字按模型图标的有效外廓让位（斜视向上长、正俯视以锚点为心，同点标记）；命中表仍按精灵（不变）
      const ip = s.iconPx > 0 ? s.iconPx : 0
      const up = ip ? Math.max(up0, ip) : up0, down = ip ? Math.max(down0, 0.5 * ip) : down0, half = ip ? Math.max(half0, 0.5 * ip) : half0
      if (s.id) markerDisc.set('st:' + s.id, { off: (up - down) * 0.5, r: Math.max(up + down, half * 2) * 0.5 })
      if (markCfg.stOpacity < 1) { st._op = Math.max(0, markCfg.stOpacity); st.material.opacity = st._op }
      st.position.copy(pos); st._ar = 1; st._dir = pos.clone().normalize(); st.renderOrder = 15
      if (s.id) st._mk = 'st:' + s.id   // 挂了模型：按实体层权重与模型图标交叉淡化（见 rescaleMarkers）
      g.add(st)
      if (s.id) markerHits.push({ kind: 'station', id: s.id, pos, lat: s.lat, lon: s.lon, px: Math.max(up0 + down0, half0 * 2), off: (up0 - down0) * 0.5, w: half0 * 2, h: up0 + down0 })
      // 字要让开「符号落在锚点下方的那一截」（址点圆的下半），换算成各自字号的倍数加到 centerY 上
      const eF = stFont * 0.9
      if (s.name) {
        const c = markCfg.stLabelColor, op = markCfg.stLabelOpacity, bd = !!markCfg.stBold
        if (stPos === 'down') g.add(labelSprite(s.name, s.lat, s.lon, c, 0.82 + down / stFont, stFont, 0, op, bd))
        else if (stPos === 'up') g.add(labelSprite(s.name, s.lat, s.lon, c, 0.18 - up / stFont, stFont, 0, op, bd))
        else g.add(labelSprite(s.name, s.lat, s.lon, c, 0.5, stFont, (stPos === 'right' ? 1 : -1) * (half + stFont * MK_FONT_K * 0.42), op, bd))
      }
      // 聚焦卫星仰角：亮白，恒在名称下方那一档
      if (s.el) g.add(labelSprite(s.el, s.lat, s.lon, '#ffffff', ((stPos === 'down' && s.name) ? 1.87 : 0.82) + down / eF, eF, 0, null, !!markCfg.stBold))
    }
    markersGroup = g; scene.add(g)
    sweepTexCache(symTexCache, texUsedMk, 16); sweepTexCache(badgeCache, texUsedMk, 64)
  }
  function slerp(a, b, t) {
    const d = Math.max(-1, Math.min(1, a.dot(b))), ang = Math.acos(d)
    if (ang < 1e-6) return a.clone()
    const s = Math.sin(ang)
    return a.clone().multiplyScalar(Math.sin((1 - t) * ang) / s).add(b.clone().multiplyScalar(Math.sin(t * ang) / s))
  }
  // list:[{pts:[{lat,lon}], color, kind}]
  // sizes.trajDot / sizes.trajIconPx 同一把尺：都是【屏幕 px @100% 缩放】、同一档位区间，圆点按
  // 【该数的一半】作可见直径（等大时实心圆比图标那种镂空剪影重得多）。而精灵整张含留白
  // （makeDot：直径 18 的圆居中于 32 画布），故 _px 要按占比放大回去 —— 2D 侧直接按半径作画、
  // 无留白，两视图这才一样大（同 numBadge 的 BADGE_TEX_FILL 那套换算）。
  const DOT_SPRITE_FILL = 18 / 32
  // 飞行航迹按实际高度抬（2026-09-24「3D 视图上看到实际高度」）：线半径 trajR(h) = 1.0003 + h / 6371 km ——
  //   地面 0 m 贴在陆地网格（顶点 r = 1.0）之上 0.0003，巡航 10668 m ≈ 1.00197 ≈ 原来的 1.002；与实体层载具模型锚点 r = 1 + h/R 同斜率、
  //   只差 0.0003（≈1.9 km）。航点圆点 / 命中 / 载具精灵 / 航迹名在原半径上平移同一个量 liftD(h)（层间相对摆位不变）。
  //   航行航迹没有高度（载荷不带 line3 / ptAlts / headAltM），逐像素不变。
  const TRAJ_R0 = 1.0003, TRAJ_RE_M = 6371000
  const trajR = (h) => TRAJ_R0 + (Number.isFinite(h) ? h : 0) / TRAJ_RE_M
  const liftD = (h) => trajR(h) - 1.002
  // 「延伸到地面」垂幕：航迹线到地面之间一道半透明竖面（同 Google Earth 的 extrude），高度靠它才看得出来 ——
  //   真实比例下 10 km 只占地球半径 0.16 %，光一条抬高的线贴着地面几乎分不开。depthTest 开（被地球挡住的那半截不画）、不写深度，
  //   双面，压在航迹线（10.5）之下
  function trajCurtain(line, color, opacity) {
    const n = line.length, pos = new Float32Array(n * 6), idx = []
    for (let i = 0; i < n; i++) {
      const p = line[i], v = llaToVec(p.lat, p.lon, 0), top = trajR(p.altM)
      pos[i * 6] = v.x * TRAJ_R0; pos[i * 6 + 1] = v.y * TRAJ_R0; pos[i * 6 + 2] = v.z * TRAJ_R0
      pos[i * 6 + 3] = v.x * top; pos[i * 6 + 4] = v.y * top; pos[i * 6 + 5] = v.z * top
      if (i) { const a = 2 * (i - 1); idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2) }
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setIndex(idx)
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false }))
    mesh.renderOrder = 10.4
    return mesh
  }
  function setTrajectories(list, cfg) {
    if (cfg) setMarkStyle(cfg)
    const trajD = Math.max(0, (markCfg.tjDot != null ? markCfg.tjDot : 4) / 2)   // 视觉直径（2D 同一换算）
    const trajDotPx = trajD / DOT_SPRITE_FILL
    const vehOn = markCfg.tjIconOn !== false, vehPx = markCfg.tjIconPx != null ? markCfg.tjIconPx : 26
    const tjW = Math.max(0.1, markCfg.tjWidth != null ? markCfg.tjWidth : 2.2)
    const tjOp = Math.max(0, Math.min(1, markCfg.tjOpacity != null ? markCfg.tjOpacity : 0.95))
    const tjDash = markCfg.tjDash && markCfg.tjDash !== 'solid' ? markCfg.tjDash : null
    disposeGroup(trajGroup); trajGroup = null
    trajHits = []; texUsedTj.clear()
    vehSprites.clear()
    const g = new THREE.Group()
    for (const tr of (list || [])) {
      const pts = tr.pts || []
      // 飞行航迹：tr.line3 = 带实际高度的线（trajKinematics.trajLine3：大圆加密 + 剖面拐点），tr.ptAlts = 各航点实际高度（与 pts 对齐），
      // tr.headAltM = 航迹头高度（静止档载具停在那里）。没给就是航行 / 老载荷，走原来的画法
      const line3 = Array.isArray(tr.line3) && tr.line3.length > 1 ? tr.line3 : null
      const ptAlt = Array.isArray(tr.ptAlts) && tr.ptAlts.length === pts.length ? tr.ptAlts : null
      const headD = Number.isFinite(tr.headAltM) ? liftD(tr.headAltM) : 0
      // tr.line（运动档：trajKinematics.densifyGreatCircle 的 0.5° 大圆加密，与载具运动同一条大圆）给了就直接用它；没给走原来的逐段 slerp
      const verts = line3 ? line3.map((p) => llaToVec(p.lat, p.lon, 0).multiplyScalar(trajR(p.altM)))
        : (Array.isArray(tr.line) ? tr.line.map((p) => llaToVec(p.lat, p.lon, 0).multiplyScalar(1.002)) : [])
      if (!line3 && !Array.isArray(tr.line)) for (let i = 0; i + 1 < pts.length; i++) {
        const a = llaToVec(pts[i].lat, pts[i].lon, 0), b = llaToVec(pts[i + 1].lat, pts[i + 1].lon, 0)
        const steps = Math.max(2, Math.ceil(a.angleTo(b) / (2 * Math.PI / 180)))
        for (let s = 0; s <= steps; s++) verts.push(slerp(a, b, s / steps).multiplyScalar(1.002))
      }
      // ★ 航迹线 10.5：在地名（国家/省/市 10、大洋 9）【之上】，与本层的圆点(15)/载具图标(16)同侧 ——
      //   三样必须同侧，否则地名把线切断、圆点却浮在字上。曾经是 6（与 GRD 等值线/Polygon 线同层、
      //   压在国界之下），那一档让底图地名整段吃掉航迹，而线的连续性本身就是信息。2D 侧同口径
      //   （flatCoverage.drawTrajLayer 画在地名层之后）。仍低于覆盖标注(12/13)与卫星图标(14)。
      const tjColor = tr.color != null ? tr.color : 0xff5a5a
      if (verts.length > 1) {
        // 虚线档走「按世界弧长切段」那套机器（与轨道线/边界线同一支 pushDashed），实线仍是一条连续带
        if (tjDash) { const sink = createSink(Math.max(1024, verts.length * 6)); pushDashed(sink, verts, tjDash); g.add(fatSegments(sink.view(), tjColor, tjW, tjOp, 10.5)) }
        else g.add(fatStrip(verts, tjColor, tjW, tjOp, 10.5))
      }
      if (line3 && markCfg.tjCurtain !== false) g.add(trajCurtain(line3, tjColor, tjOp * 0.22))
      const wpR = (i) => (ptAlt ? trajR(ptAlt[i]) : 1.002)                   // 航点圆点 / 命中的半径（飞行按该航点实际高度）
      if (trajD > 0) {
        const dotHex = '#' + ((tr.dotColor != null ? tr.dotColor : tjColor) & 0xffffff).toString(16).padStart(6, '0')
        for (let i = 0; i < pts.length; i++) { const p = pts[i]; const dot = makeDot(dotHex); dot.position.copy(llaToVec(p.lat, p.lon, 0).multiplyScalar(wpR(i))); dot._px = trajDotPx; dot._ar = 1; dot.renderOrder = 15; g.add(dot) }
      }
      // 航点也可直接拖（与点标记/地球站同一条通道）：圆点关掉时按最小抓取区仍可抓
      if (tr.id) for (let i = 0; i < pts.length; i++) { const p = pts[i]; if (p.id) trajHits.push({ kind: 'waypoint', id: p.id, tid: tr.id, pos: llaToVec(p.lat, p.lon, 0).multiplyScalar(wpR(i)), lat: p.lat, lon: p.lon, px: trajD }) }
      // 航迹头（末航点）上的载具图标。depthTest 关 + _dir 半球剔除：同地球站图标那套，转到背面自动隐藏。
      if (vehOn && vehPx > 0 && pts.length) {
        const hd = pts[pts.length - 1]
        const pos = llaToVec(hd.lat, hd.lon, 0).multiplyScalar(1.0025 + headD)
        const ink = '#' + (hexOf(tr.iconColor != null ? tr.iconColor : (tr.color != null ? tr.color : 0xff5a5a)) & 0xffffff).toString(16).padStart(6, '0')
        const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: vehicleTexture(tr.kind === 'flight' ? 'flight' : 'sea', ink), depthTest: false, depthWrite: false, transparent: true }))
        spr.position.copy(pos); spr._px = vehPx; spr._ar = 1; spr._dir = pos.clone().normalize(); spr.renderOrder = 16
        // 朝向＝末段的大圆切向（3D 的航迹线是大圆，图标得贴着那条线；2D 那条线是经纬直连，故另算）。
        // 切向投到屏幕上的角度随镜头一转就变，这里只存世界向量，逐帧再求角（见 rescaleMarkers）。
        if (pts.length > 1) {
          const pv = llaToVec(pts[pts.length - 2].lat, pts[pts.length - 2].lon, 0).normalize()
          const hn = spr._dir
          const tan = pv.clone().addScaledVector(hn, -hn.dot(pv)).multiplyScalar(-1)   // 前一点 → 头 的切向
          if (tan.lengthSq() > 1e-12) spr._tan = tan.normalize()
        }
        // 登记：运动档由 updateVehicles 挪到当前位置；挂了模型时按实体层权重与模型图标交叉淡化（_mk）；拖放命中（entityAtScreen）
        if (tr.id) {
          spr._tid = tr.id; spr._veh = true; spr._mk = 'tr:' + tr.id; spr._vkind = tr.kind === 'flight' ? 'flight' : 'sea'
          vehSprites.set(tr.id, { spr, name: null })
        }
        g.add(spr)
      }
      // 航迹名（默认不画）：锚在航迹头上，让开载具图标那一截；与 2D 同一条摆位公式
      if (markCfg.tjNameOn && markCfg.tjNameFont > 0 && tr.name && pts.length) {
        const hd = pts[pts.length - 1], nf = markCfg.tjNameFont
        // iconPx（载具挂了模型且会画）：让开模型图标（飞机按盒心锚、半高；船按水线锚、整高）；没给时原式
        const dU = tr.iconPx > 0
          ? Math.max((vehOn ? vehPx : 0) * 0.5, tr.iconPx * (tr.kind === 'flight' ? 0.5 : 1)) + nf * MK_FONT_K * 0.7
          : (vehOn ? vehPx : 0) * 0.5 + nf * MK_FONT_K * 0.7
        const nm = labelSprite(tr.name, hd.lat, hd.lon, markCfg.tjNameColor, 0.5 - dU / nf, nf, 0, null, !!markCfg.tjNameBold)
        if (headD) nm.position.multiplyScalar((1.0012 + headD) / 1.0012)     // 飞行：随航迹头高度平移（方向不变，_dir 照旧）
        if (tr.id) {
          nm._tid = tr.id; nm._vehName = true
          const e = vehSprites.get(tr.id)
          if (e) e.name = nm; else vehSprites.set(tr.id, { spr: null, name: nm })
        }
        g.add(nm)
      }
    }
    trajGroup = g; scene.add(g)
    sweepTexCache(vehTexCache, texUsedTj, 8); sweepTexCache(dotCache, texUsedTj, 16)
  }
  // 性能指标表的城市层：指向误差框 + 城市标签。与 2D flatCoverage.drawCityBoxes 同一份载荷：
  //   [{ key, color, width, markOn, labelOn, labelPt, labelAlign, items:[{ lon, lat, ring, rect, text }] }]
  // 椭圆（ring）走粗线基建（线宽=屏幕 px，与航迹同 10.5 层，压在地名之上）；标签走 labelSprite（随缩放联动、背面剔除）。
  // ★ 矩形（rect = 半宽 / 半高，度）＝屏幕矩形（billboard）：四角每帧在 rescaleMarkers 里按相机重算，尺寸律与 2D 等距圆柱
  //   同一条 —— 半宽像素 = 度 × 星下点处的像素/度，所有城市同一像素尺寸、随缩放与地球同比例变，任何视角下四边水平竖直。
  //   depthTest 关（近地平的框半边会陷进球面），背面靠 _dir 半球剔除。
  // ★ 标签贴着框的边、留 CB_GAP 像素（不随缩放）：椭圆取框在该方向上的最远处（右/左＝极东/极西经度、纬度取城市；
  //   上/下＝极北/极南纬度、经度取城市）再按像素偏移；矩形的标签锚在城市上，偏移＝框的半宽/半高像素 + CB_GAP，
  //   框的像素尺寸随缩放在变，故也在 rescaleMarkers 里每帧改 sprite.center（见 _rectAl）。
  //   贴图四周有 8/70 的描边留白（makeLabelSprite pad=8、画布高 70），从间距里扣掉，字的边才是 CB_GAP。
  const CB_GAP = 3
  let cityBoxGroup = null
  // 屏幕矩形：Line2 四段闭合。位置先留 0，由 rescaleMarkers 每帧写进 instanceStart/instanceEnd 共用的交错缓冲
  //（原地改 + needsUpdate，不重建属性 —— 逐帧 setPositions 会把旧 GPU 缓冲留成泄漏）；包围球随之失效，关掉视锥剔除。
  function rectBillboard(center, hw, hh, hexc, width) {
    const g = new LineGeometry(); g.setPositions(new Array(15).fill(0))   // 5 点 → 4 段
    const m = regMat(new LineMaterial({ color: hexc, linewidth: width, transparent: true, opacity: 1, worldUnits: false, depthWrite: false, depthTest: false }))
    const o = new Line2(g, m); o.renderOrder = 10.5; o.frustumCulled = false
    o._rect = { hw, hh }; o._ctr = center.clone(); o._dir = center.clone().normalize()
    return o
  }
  function setCityBoxes(list) {
    disposeGroup(cityBoxGroup); cityBoxGroup = null
    if (!Array.isArray(list) || !list.length) return
    const g = new THREE.Group()
    for (const L of list) {
      const items = L.items || []
      if (!items.length) continue
      const hexc = hexOf(L.color || '#ff2a2a'), width = Math.max(0.1, Number(L.width) || 1.2), markOn = L.markOn !== false
      if (markOn) {
        for (const it of items) {
          if (it.rect) { g.add(rectBillboard(llaToVec(it.lat, it.lon, 0).multiplyScalar(1.0015), it.rect.w, it.rect.h, hexc, width)); continue }
          if (!it.ring || it.ring.length < 2) continue
          const verts = it.ring.map((p) => llaToVec(p[1], p[0], 0).multiplyScalar(1.0015))
          g.add(fatStrip(verts, hexc, width, 1, 10.5))
        }
      }
      if (L.labelOn !== false && L.labelPt > 0) {
        const px = L.labelPt * 4 / 3, al = L.labelAlign || 'right', color = L.color || '#ff2a2a', bd = !!L.labelBold
        const pad = px * 8 / 70, gp = Math.max(0.5, CB_GAP - pad)   // 字边到框边 = CB_GAP
        for (const it of items) {
          if (!it.text) continue
          if (markOn && it.rect) {
            // 矩形：锚在城市上，偏移随框此刻的像素尺寸每帧重算（rescaleMarkers 的 _rectAl 分支）；先按居中建出来
            const spr = labelSprite(it.text, it.lat, it.lon, color, 0.5, px, 0, null, bd)
            spr._rectAl = al; spr._rectHw = it.rect.w; spr._rectHh = it.rect.h; spr._gp = gp
            g.add(spr); continue
          }
          let lonR = it.lon, lonL = it.lon, latU = it.lat, latD = it.lat
          if (markOn && it.ring && it.ring.length > 1) {
            let dmax = 0, dmin = 0
            for (const p of it.ring) {
              const dl = ((p[0] - it.lon + 540) % 360) - 180
              if (dl > dmax) dmax = dl; if (dl < dmin) dmin = dl
              if (p[1] > latU) latU = p[1]; if (p[1] < latD) latD = p[1]
            }
            lonR = it.lon + dmax; lonL = it.lon + dmin
          }
          if (al === 'left') g.add(labelSprite(it.text, it.lat, lonL, color, 0.5, px, -gp, null, bd))
          else if (al === 'above') g.add(labelSprite(it.text, latU, it.lon, color, 0.5 - (gp + px * 0.5) / px, px, 0, null, bd))
          else if (al === 'below') g.add(labelSprite(it.text, latD, it.lon, color, 0.5 + (gp + px * 0.5) / px, px, 0, null, bd))
          else g.add(labelSprite(it.text, it.lat, lonR, color, 0.5, px, gp, null, bd))
        }
      }
    }
    cityBoxGroup = g; scene.add(g)
  }
  // 标记/轨迹精灵每帧随缩放「均匀」联动：屏幕像素 = 设定像素 × zoomK，zoomK = 基准距离/相机到目标距离。
  // 默认视角(相机距=LABEL_REF_DIST) zoomK=1 → 即其设定的原始像素大小；拉近 zoomK>1 变大、拉远变小，与地名同步。
  // 用「相机→目标」统一系数（而非各标记自身距离）→ 全部标记同屏幕大小，不再近大远小。带 _dir 的文字做半球剔除。
  const _pA = new THREE.Vector3(), _pB = new THREE.Vector3()   // rescaleMarkers 里投影用的临时件（project 会改原向量）
  function rescaleMarkers() {
    const tanH = Math.tan(camera.fov * 0.5 * Math.PI / 180) || 1
    const cd = camera.position.clone().normalize()
    const zoomK = LABEL_REF_DIST / zoomDist()
    // 城市矩形（屏幕矩形，见 setCityBoxes）：像素/度取星下点处 —— 相机到最近地表 D−1、视野高 2(D−1)tanH 占 curH 像素，
    // 1 弧度 = 1 世界单位 = 1 地球半径；某城市（距相机 dd）上「等价于星下点处 1° 的像素数」折成世界长度 = (π/180)·dd/(D−1)。
    const D = camera.position.length(), Dn = Math.max(1e-6, D - 1)
    const pxPerDeg = curH * (Math.PI / 180) / (2 * Dn * tanH)
    const me = camera.matrixWorld.elements
    const rx = me[0], ry = me[1], rz = me[2], ux = me[4], uy = me[5], uz = me[6]   // 相机的右 / 上（世界系）→ 矩形四边水平竖直
    const go = (grp) => {
      if (!grp) return
      for (const o of grp.children) {
        if (o._dir) {   // 文字标签：近地平淡出，避免边缘跳变
          const dot = o._dir.dot(cd)
          if (dot <= 0.05) { o.visible = false; continue }
          // ★ 用户设的透明度(_op)是底数，淡出系数乘在它上面 —— 直接写 1 会把「标注透明度」这一档整个吃掉
          const base = o._op != null ? o._op : 1
          o.visible = true; o.material.opacity = base * (dot >= 0.22 ? 1 : (dot - 0.05) / 0.17)
          // 挂了模型的标记精灵：模型淡入、精灵按 1 − 模型不透明度淡出（交叉淡入淡出）；权重恰为 1 时不多乘一次
          if (entProvider && o._mk) { const w = entProvider.weight(o._mk); if (w !== 1) { if (w <= 0.002) { o.visible = false; continue } o.material.opacity *= w } }
        }
        if (o._tan) {   // 载具图标：把「位置」与「位置+切向」投到屏幕求夹角 —— NDC 的 x/y 缩放不同，得先折回像素比例
          _pA.copy(o.position).project(camera)
          _pB.copy(o.position).addScaledVector(o._tan, 0.01).project(camera)
          const sx = (_pB.x - _pA.x) * curW, sy = (_pB.y - _pA.y) * curH
          if (sx * sx + sy * sy > 1e-9) o.material.rotation = Math.atan2(-sx, sy)   // 精灵自身「上」＝船首/机头
        }
        if (o._px) { const dd = camera.position.distanceTo(o.position); const h = o._px * zoomK * (2 * dd * tanH) / curH; o.scale.set(h * (o._ar || 1), h, 1) }
        if (o._rect) {   // 城市矩形：四角 = 城市 ± 右·w ± 上·h（世界长度按该城市距离折算 → 屏幕上恰为 度×像素/度）
          const c = o._ctr, s = (Math.PI / 180) * camera.position.distanceTo(c) / Dn
          const w = o._rect.hw * s, h = o._rect.hh * s
          const X = [
            c.x - rx * w - ux * h, c.y - ry * w - uy * h, c.z - rz * w - uz * h,   // 左下
            c.x + rx * w - ux * h, c.y + ry * w - uy * h, c.z + rz * w - uz * h,   // 右下
            c.x + rx * w + ux * h, c.y + ry * w + uy * h, c.z + rz * w + uz * h,   // 右上
            c.x - rx * w + ux * h, c.y - ry * w + uy * h, c.z - rz * w + uz * h    // 左上
          ]
          const buf = o.geometry.attributes.instanceStart.data, P = buf.array   // 4 段 × (起 xyz, 止 xyz)
          for (let i = 0; i < 4; i++) {
            const a = i * 3, b = ((i + 1) % 4) * 3, q = i * 6
            P[q] = X[a]; P[q + 1] = X[a + 1]; P[q + 2] = X[a + 2]; P[q + 3] = X[b]; P[q + 4] = X[b + 1]; P[q + 5] = X[b + 2]
          }
          buf.needsUpdate = true
        }
        if (o._rectAl) {   // 城市矩形的标签：偏移 = 框此刻的半宽/半高像素 + 间距，按字此刻的像素尺寸折成 center 分数
          const H = o._px * zoomK, W = H * (o._ar || 1)
          const dx = o._rectHw * pxPerDeg + o._gp, dy = o._rectHh * pxPerDeg + o._gp
          if (o._rectAl === 'left') o.center.set(1 + dx / W, 0.5)
          else if (o._rectAl === 'above') o.center.set(0.5, -dy / H)
          else if (o._rectAl === 'below') o.center.set(0.5, 1 + dy / H)
          else o.center.set(-dx / W, 0.5)
        }
      }
    }
    go(markersGroup); go(trajGroup); go(cityBoxGroup); go(linkGroup)   // 选中星在轨点已改合批点层，随缩放联动走 rescalePointLayers
  }
  // 贴图点层随缩放联动：与原精灵同口径（基准 px × LABEL_REF_DIST/相机距离），上限 256px 防越过
  // gl_PointSize 的硬件天花板。高亮环刻意不联动（固定屏幕大小，拉远也认得出选中的是哪颗）。
  function rescalePointLayers() {
    if (!focusSatGroup && !selDotGroup && !laneDotGroup && !laneSubGroup && !treeSubGroup && !treeDotGroup && !treeNameSprites.length) return
    const k = pointZoomK(zoomDist())   // 夹在 0.35 … 6（卫星模型图标顶替这层点，按同一系数联动，见 zoomScale.js）
    const go = (grp) => { if (grp) for (const o of grp.children) { if (o._px) o.material.size = Math.min(256, o._px * k); else if (o.children) for (const c of o.children) if (c._px) c.material.size = Math.min(256, c._px * k) } }
    // 在轨点是「底盘 + 白圈」两层套一个 Group，故 go 要下探一层。
    // ★ 高亮环（laneHlGroup / ringGroup）刻意【不】参与缩放联动 —— 它是固定屏幕尺寸的选中标记，
    //   跟着拉远缩小就成了看不见的小点（老通道的 ringGroup 本来也不在这条链上）。
    go(focusSatGroup); go(selDotGroup); go(laneDotGroup); go(laneSubGroup)
    go(treeSubGroup); go(treeDotGroup)
    const worldPerPixel = 2 * Math.tan(camera.fov * Math.PI / 360) / curH
    for (const { spr, orbit, ground, px, dotPx, focusSub, focusDot } of treeNameSprites) {
      // GEO 常在近景画框外。此时让同一个星名贴着星下点，拉远见到真星后再回到在轨点。
      const ndc = _pA.copy(orbit).project(camera)
      const inOrbitView = Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1 && Math.abs(ndc.z) <= 1 && !occludedByGlobe(orbit)
      const anchor = inOrbitView ? orbit : ground
      spr.visible = !!anchor && (inOrbitView || !occludedByGlobe(anchor))
      if (!spr.visible) continue
      spr.position.copy(anchor)
      const markerPx = inOrbitView ? (focusDot ? focusCfg.dotPx : dotPx) : (focusSub ? focusCfg.subPx : px)
      // 在轨点白圈外径为 21/32；星下点旋转后的太阳翼连描边离中心约 37/120。
      const radius = Math.min(256, markerPx * k) * (inOrbitView ? 10.5 / 32 : 37 / 120)
      const labelPx = spr._px * Math.max(0.75, k)
      spr.center.set(0.5, radius > 0 ? spr.material.map._bottomPad - (radius + 1) / labelPx : 0.5)
      const depth = -_pA.copy(spr.position).applyMatrix4(camera.matrixWorldInverse).z
      const h = labelPx * Math.max(0, depth) * worldPerPixel
      spr.scale.set(h * spr._ar, h, 1)
    }
  }

  let satPoints = null
  const satVertex = new THREE.Vector3()
  // 隐藏点云也禁用拾取。更换点云时沿用显隐状态。
  let satPointsOn = true
  function setSatPointsVisible(v) {
    satPointsOn = v !== false
    if (satPoints) satPoints.visible = satPointsOn
  }
  // positions: [{lat,lon,altKm}]；colors（可选）: Float32Array 长度 = positions.length*3 的逐点 RGB(0..1)。
  // 传 colors 时启用逐点顶点色（自定义星座按面/按星座上色）；不传则沿用统一的默认星点色。
  function setSatellites(positions, colors) {
    const n = positions.length
    const useColors = !!colors && colors.length === n * 3
    // 颗数或着色模式变了才更换对象。精确长度保证拾取下标、遮罩与渲染集一致。
    let geo = satPoints?.geometry
    if (!geo || geo.attributes.position.count !== n || !!geo.attributes.color !== useColors) {
      if (satPoints) {
        scene.remove(satPoints)
        geo.dispose()
        retireMat(satPoints.material)
        satPoints = null
      }
      if (!n) return
      geo = new THREE.BufferGeometry()
      const attr = () => new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage)
      geo.setAttribute('position', attr())
      if (useColors) geo.setAttribute('color', attr())
      satPoints = new THREE.Points(geo, satPointsMat(useColors))
      satPoints.visible = satPointsOn
      scene.add(satPoints)
    }
    const { position, color } = geo.attributes
    for (let i = 0; i < n; i++) {
      const p = positions[i]
      llaToVec(p.lat, p.lon, p.altKm, satVertex).toArray(position.array, i * 3)
    }
    position.needsUpdate = true
    // 视锥剔除和 Points.raycast 都会缓存包围球，星位变了需按本拍重新求界。
    geo.boundingSphere = null
    if (color) { color.array.set(colors); color.needsUpdate = true }
  }
  function satPointsMat(useColors) {
    const mat = useColors
      ? new THREE.PointsMaterial({ size: SAT_POINT_PX, sizeAttenuation: false, vertexColors: true })
      : new THREE.PointsMaterial({ color: 0x9fd0ef, size: SAT_POINT_PX, sizeAttenuation: false })
    return dotMaskOn ? maskPoints(mat, false) : mat
  }

  // ===================== 点精灵遮罩：模型图标接管的聚焦星不再画点 =====================
  // 球面图标模式（modelLayer）给聚焦星画 3D 模型后，同一位置的星座点 / 在轨点就成了「模型底下露出来的一个点」。
  // 逐拍按颗数重建缓冲去掉它们既贵又没法淡入淡出，故在 GPU 上遮：着色器里按顶点位置查锚点哈希表（dotMaskHash.js，
  // 颗数不设上限 —— 原来是 uniform 数组逐顶点比对至多 32 个锚点），命中就按该图标的透明度 × 尺寸系数压透明度
  // （在轨点，跟模型的 300 ms 交叉淡入淡出同步）或直接不画（星座点云，不透明）。
  // ★ 只有 setDotMask(true) 之后建的材质才带这段着色器；关着时材质、着色器、画面与改动前逐字相同。
  //   表与参数每帧由 overlay.dotMask() 给（见 renderFrame），uniform 对象全体共享、就地改值。
  const dotMaskU = { uDmTab: { value: null }, uDmInst: { value: null }, uDmBits: { value: -1 }, uDmTwb: { value: 0 }, uDmIwb: { value: 0 }, uDmZk: { value: 1 } }
  let dotMaskOn = false
  // 锚点与顶点都是 llaToVec(大地纬经高) 的同一算式（页面 / 聚焦几何 Worker 各算一份，存成 float32），
  // 差在 1e-7 量级；阈值 2e-5 个地球半径（≈127 m）远小于任意两颗星的间距
  const MASK_V = (fade) => `
    vMaskA = dotMaskAt( transformed );
    ${fade ? '' : 'if (vMaskA < 0.5) gl_PointSize = 0.0;'}
  `
  function maskPoints(mat, fade) {
    const prev = mat.onBeforeCompile
    const prevKey = mat.customProgramCacheKey()
    mat.onBeforeCompile = (shader, r) => {
      if (prev) prev.call(mat, shader, r)
      for (const k in dotMaskU) shader.uniforms[k] = dotMaskU[k]
      shader.vertexShader = DOT_MASK_PARS + 'varying float vMaskA;\n' +
        shader.vertexShader.replace('#include <fog_vertex>', '#include <fog_vertex>' + MASK_V(fade))
      shader.fragmentShader = 'varying float vMaskA;\n' +
        shader.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.a *= vMaskA;')
    }
    mat.customProgramCacheKey = () => prevKey + '|dotMask' + (fade ? 'F' : 'K')
    return mat
  }
  // 开 / 关遮罩：现有的星座点云与在轨点当场换材质（时钟停着时不会有下一拍来重建它们）
  function setDotMask(on) {
    on = !!on
    if (on === dotMaskOn) return
    dotMaskOn = on
    if (!on) dotMaskU.uDmBits.value = -1
    if (satPoints) {
      const old = satPoints.material
      satPoints.material = satPointsMat(!!old.vertexColors)
      satPoints.material.size = old.size
      old.dispose()
    }
    if (laneDotGroup) for (const o of laneDotGroup.children) {
      const old = o.material
      o.material = lanePointsMat(old.map, o._px, old.color.getHex(), true)
      o.material.size = old.size
      old.dispose()
    }
  }
  // p：{lat,lon,altKm,primary?} 或其数组 / null（清空）。每颗聚焦星一个环，primary=false 的收小一档。
  // ★ 这条通道现在只剩「对星覆盖分析聚焦特效」的环在用（聚焦选中集那批已并进 setFocusLanes 的 hl/hlP）。
  //   故【不受】focusCfg.ringOn 门控：那个开关管的是聚焦星自己的高亮环，关掉它不该把对星分析点亮的
  //   源星/目标星一并抹掉（那是另一个功能的呈现）。颜色与大小仍跟着设置走 —— 同一件东西该长一个样。
  function setHighlightLLA(p) {
    disposeGroup(ringGroup); ringGroup = null
    const list = (Array.isArray(p) ? p : (p ? [p] : [])).filter((q) => q && Number.isFinite(q.lat) && Number.isFinite(q.lon))
    if (!list.length) return
    const px = Math.max(2, Number(focusCfg.ringPx) || 26)
    const pts = list.map((q) => ({ lat: q.lat, lon: q.lon, altKm: q.altKm, px: q.primary === false ? px * 0.82 : px }))
    ringGroup = buildPointLayers(pts, ringTex, px, 0xffffff, 20, 1)
    if (ringGroup) scene.add(ringGroup)
  }
  // 旧签名（Vector3 列表 / null）：现仅 clearSelectionGeom 用来清空
  function setHighlight(vec) { if (!vec || (Array.isArray(vec) && !vec.length)) { disposeGroup(ringGroup); ringGroup = null } }

  // 拾取卫星：非拖拽的点击 -> 离光标最近、且未被地球遮挡的星点
  const ray = new THREE.Raycaster()
  let onPick = null
  function setOnPick(fn) { onPick = fn }
  // 渲染集之外、却被别的功能画在球上的星（聚焦星所属集被关掉、可见性结果、天线树关联星、对星覆盖目标星…）：
  // 宿主在点击那一刻吐 [{ lat, lon, altKm, ref }]，命中后 ref 原样交回 onPick 第四参。只在点击时调用，不进逐帧。
  let pickExtras = null
  function setPickExtras(fn) { pickExtras = typeof fn === 'function' ? fn : null }
  const PICK_PX = 14
  function pickExtraAt(clientX, clientY) {
    if (!pickExtras) return null
    let list = null
    try { list = pickExtras() } catch { list = null }
    if (!list || !list.length) return null
    const r = domRect()
    const mx = clientX - r.left, my = clientY - r.top
    let best = null, bd = Infinity
    for (const x of list) {
      if (!x || !Number.isFinite(x.lat) || !Number.isFinite(x.lon) || !Number.isFinite(x.altKm)) continue
      const P = llaToVec(x.lat, x.lon, x.altKm)
      if (occludedByGlobe(P)) continue
      const s = projPx(P, r)
      if (!(s.z < 1)) continue   // 相机背后
      const dd = Math.hypot(s.x - mx, s.y - my)
      if (dd <= Math.max(PICK_PX, x.pickRadius || 0) && dd < bd) { bd = dd; best = { ref: x.ref, point: P.clone(), dist: dd } }
    }
    return best
  }

  // 相机到 P 的视线是否在到达 P 之前先穿过地球（即 P 在地球背面被挡住）
  function occludedByGlobe(P) {
    const C = camera.position
    const dx = P.x - C.x, dy = P.y - C.y, dz = P.z - C.z
    const a = dx * dx + dy * dy + dz * dz
    const b = 2 * (C.x * dx + C.y * dy + C.z * dz)
    const c = C.x * C.x + C.y * C.y + C.z * C.z - 1
    const disc = b * b - 4 * a * c
    if (disc <= 0) return false
    const sq = Math.sqrt(disc), EPS = 1e-4
    const t1 = (-b - sq) / (2 * a), t2 = (-b + sq) / (2 * a)
    return (t1 > EPS && t1 < 1 - EPS) || (t2 > EPS && t2 < 1 - EPS)
  }

  // 屏幕点 → 离光标最近、且未被地球挡住的星（renderEntries 下标）；没有返回 −1。
  // 左键点选与右键菜单共用这一份：命中半径随相机距离缩放，保持屏幕上 ~14px 的固定手感；点云关着就不拾取。
  function pickSatAt(clientX, clientY) {
    if (!satPoints || !satPoints.visible) return -1   // 点云关着就不拾取（见 setSatPointsVisible）
    const r = domRect()
    const v = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1)
    const tanHalf = Math.tan(camera.fov * 0.5 * Math.PI / 180) || 1
    const dist = camera.position.distanceTo(controls.target)
    ray.params.Points.threshold = Math.max(0.01, Math.min(0.4, 14 * 2 * dist * tanHalf / curH))
    ray.setFromCamera(v, camera)
    const hits = ray.intersectObject(satPoints)
    // 取离视线最近、且不在地球背面的星点
    let best = null
    for (const hit of hits) {
      if (occludedByGlobe(hit.point)) continue
      if (!best || hit.distanceToRay < best.distanceToRay) best = hit
    }
    lastPickPoint = best ? best.point : null
    return best ? best.index : -1
  }
  let lastPickPoint = null

  function pickSatelliteAt(x, y) {
    const index = pickSatAt(x, y)
    const extra = pickExtraAt(x, y)
    if (index < 0) return extra ? { index: -1, point: extra.point, ref: extra.ref } : null
    if (extra) {
      // 射线命中点投影后就在光标上，要用星点本身的位置比较屏幕距离。
      const pos = satPoints.geometry.getAttribute('position')
      const rect = domRect(), p = projPx(new THREE.Vector3().fromBufferAttribute(pos, index), rect)
      if (Math.hypot(p.x + rect.left - x, p.y + rect.top - y) > extra.dist) {
        return { index: -1, point: extra.point, ref: extra.ref }
      }
    }
    return { index, point: lastPickPoint }
  }

  let downX = 0, downY = 0
  // 左键归不归地图（转地球）在按下那一刻定：按 mapToolNav 的口径给地球控件（跟随时给局部控件）挑 LEFT 那一档。
  // ★ 捕获阶段：同一元素上捕获监听先于冒泡监听触发（Chromium 89+），OrbitControls 自己的 pointerdown 读 mouseButtons 之前就已设好
  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.pointerType === 'touch') return
    const left = orbitLeftMode(toolOn(), e) === 'pan' ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE
    controls.mouseButtons.LEFT = left
    if (followDriver && followDriver.setLeftButton) followDriver.setLeftButton(left)
  }, true)
  renderer.domElement.addEventListener('pointerdown', (e) => {
    downX = e.clientX; downY = e.clientY
    navPress = false; drawArm = null
    // 工具态：Shift + 左键归地图（捕获阶段已让地球 / 局部控件按 Shift 进旋转态），工具一概不接；
    // 不按 Shift 的左键归工具 —— 工具没接手（按在空白处）地球也不转，pressLock 管到抬起
    if (e.button === 0 && toolOn()) {
      if (e.shiftKey) { navPress = true; return }
      pressLock = true; updateRotate()
    }
    // 跟随卫星期间照常接：工具态（拖标记 / 拖波束 / 绘制）压过局部轨道控件，与不跟随时压过地球控件同一口径
    // （闸门见 updateRotate；拾取用的是地球相机，跟随时它的位姿由驱动每帧写好，射线照样落在地球上）。不在工具态里 → 这里什么也不做，左键归局部控件
    // ★ 排在绘制态/放置态【之前】：那两个是「按下即落点」，而光标正压在一枚可拖的标记上时，
    //   要的多半是把它挪一挪，不是在它身上再叠一个点（2D 侧同口径）。
    if (markerDragAny() && e.button === 0 && !beamDragMode) {
      const h = markerAtScreen(e.clientX, e.clientY)
      if (h) {
        const t = { kind: h.kind, id: h.id, tid: h.tid }
        markerDragging = t; updateRotate()
        try { renderer.domElement.setPointerCapture(e.pointerId) } catch { /* ignore */ }
        const ll = pickGlobeOrLimb(e.clientX, e.clientY)
        markerGrab = (ll && Number.isFinite(h.lat)) ? { dLat: h.lat - ll.lat, dLon: shortLon(h.lon - ll.lon) } : null
        if (ll && onMarkerDrag) onMarkerDrag(t, dragLL(ll), 'start')
        return
      }
    }
    const hitOk = (fn) => { if (!fn) return true; try { return !!fn(e.clientX, e.clientY) } catch { return true } }
    if (beamDragMode && e.button === 0 && hitOk(beamDragHit)) { beamDragging = true; pressLock = true; updateRotate(); const ll = pickDragStart(e.clientX, e.clientY); if (ll && onBeamDrag) onBeamDrag(ll, 'start') }
    else if (polyDrawMode && e.button === 0) drawArm = { x: e.clientX, y: e.clientY }   // 绘制态：先武装 —— 原地抬起 = 单击加点，拖过阈值 = 起笔（见 pointermove）
  })
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (pressLock) { pressLock = false; updateRotate() }
    drawArm = null
    if (navPress) { navPress = false; return }   // 工具态里 Shift + 左键转地球的那一下：不加点、不放置、不选星
    if (markerDragging) { try { renderer.domElement.releasePointerCapture(e.pointerId) } catch { /* ignore */ } endMarkerDrag(); return }   // 拖标记结束，不当作选星
    if (polyDrawing) { polyDrawing = false; try { renderer.domElement.releasePointerCapture(e.pointerId) } catch { /* ignore */ } if (onPolyDraw) onPolyDraw(null, 'end'); return }   // 绘制笔画结束（显式释放捕获，勿只靠隐式）；不当作选星
    if (beamDragging) { beamDragging = false; if (onBeamDrag) onBeamDrag(null, 'end'); return }   // 拖波束结束，不当作选星
    if (e.button !== 0) return   // 仅左键当作选星；右键（标点）/中键不改变聚焦
    // 拖动（旋转）-> 不当作点击
    if (Math.abs(e.clientX - downX) + Math.abs(e.clientY - downY) > 6) return
    // 绘制态：左键单击 = 加一个点（不选星）；同一处的连击（双击）只算一下
    if (polyDrawMode) {
      const now = performance.now(), lc = lastDrawClick
      lastDrawClick = { x: e.clientX, y: e.clientY, t: now }
      if (lc && now - lc.t < 400 && Math.abs(e.clientX - lc.x) + Math.abs(e.clientY - lc.y) <= 4) return
      const ll = pickGlobe(e.clientX, e.clientY); if (ll && onPolyDraw) onPolyDraw(ll, 'click')
      return
    }
    // 放置模式：左键点击 = 在球面落点放置（波束合成），不当作选星。跟随卫星期间同样生效（排在下面那道闸之前）
    if (placeMode) { const ll = pickGlobe(e.clientX, e.clientY); if (ll && onPlace) onPlace(ll); return }
    if (followDriver) return     // 跟随卫星期间左键点选停用（点空白会清聚焦，等于把跟随目标撤掉）
    if (!onPick) return
    const cloud = !!(satPoints && satPoints.visible)   // 点云关着：点云不拾取（见 setSatPointsVisible），额外画出来的星照拾
    const hit = pickSatelliteAt(e.clientX, e.clientY)
    const addToSel = e.ctrlKey || e.metaKey || e.shiftKey   // 按住 Ctrl/Cmd/Shift 点选=加入多选
    if (hit) onPick(hit.index, hit.point, addToSel, hit.ref)
    else if (cloud) onPick(-1, null, addToSel)
  })
  // 指针被取消（触控/系统抢占）：复位绘制笔画并释放捕获，避免残留捕获截走之后的点击（输入框点不进）。
  renderer.domElement.addEventListener('pointercancel', (e) => {
    if (pressLock) { pressLock = false; updateRotate() }
    navPress = false; drawArm = null
    if (markerDragging) endMarkerDrag()
    if (polyDrawing) { polyDrawing = false; if (onPolyDraw) onPolyDraw(null, 'end') }
    try { renderer.domElement.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
  })

  const camDir = new THREE.Vector3()
  // 标签：近地平处用透明度平滑淡出（而非硬切换显隐），消除旋转时边缘的闪烁/跳变。
  // dot>0.22 全显；0.05~0.22 线性淡出；<0.05 隐藏。
  function fadeLabel(s, dot) {
    if (dot <= 0.05) { s.visible = false; return }
    s.visible = true
    // 地平淡出系数 × 用户设定的基准透明度（_baseOpacity，默认 1）：二者相乘，使透明度设置不被每帧淡出覆盖
    const base = s._baseOpacity != null ? s._baseOpacity : 1
    s.material.opacity = (dot >= 0.22 ? 1 : (dot - 0.05) / 0.17) * base
  }
  // ============ 地名避让（与 2D flatmap/flatCoverage 同一套口径与常量）============
  // 精灵是「世界尺寸」的：地球放大多少，字就跟着放大多少，位置也同比拉开 —— 整幅版面是相似放大，
  // 重叠率与缩放【无关】。英国那 232 个地方议会区的名字，转到眼前放到最大，还是糊成一坨。
  // 两条一起才管用：① 把字的屏幕高钳进 [LB_MIN, LB_MAX] —— 有了上限，放大才真的腾出地方；
  //                ② 屏幕空间贪心避让 —— 按「层级 + _pri」排队摆位，撞上已摆的就隐藏。
  // ★ 下限是「太小就不画」，不是「撑大到这个数」：字号倍率能调到 0.1，撑大就等于把那个档位废掉。
  // 门槛压到 2.5px：倍率是用户自己设的，设成 0.2 就是要那一片小字，这一层只拦真正的单像素噪点。
  //（曾取 5px，配上出厂的省名 0.6 / 市名 0.2 倍率，等于把中国地级市这一层在低倍下整层关掉。）
  const LB_DROP = 2.5, LB_MAX = 22    // 低于 LB_DROP 像素不画，高于 LB_MAX 像素封顶
  const LB_DROP_KEEP = 1.2            // 常显标注的下限只剩物理的那一条：再小连一个像素都画不出
  const LB_TXT = 54 / 70              // 精灵画布里字本身占的高度比（makeLabelSprite：字号 54 / 画布高 70）
  // 碰撞盒按【字】不按【整张精灵画布】：画布四周有描边留白，拿它当盒子等于每个名字凭空胖三成，
  // 挤掉的全是港澳这种「小而重要」的邻居。半高 0.5 em（CJK 字面框正好一个 em）+ 半像素间隙。
  const LB_HK = 0.5, LB_PADX = 1, LB_PADY = 0.5
  // ★ 标注一律钉在单元质心上，不做「撞了挪一格」的候选位偏移：位置准确是第一位的，
  //   名字挪出辖区比少显示一个更糟。位置不动，改成【允许适度重叠】：判定盒按下面两个系数收缩，
  //   相邻名字可以互相侵入这么多而仍然都画。横向放 35%、纵向只放 12%（上下压住笔画就废了）。
  //   与 2D flatCoverage 同一组标定值，改动请两边一起改。
  const LB_OVX = 0.65, LB_OVY = 0.88
  const LB_SLOT = 64                  // 占位表网格边长（px）
  const lbSlots = new Map()
  const lbV = new THREE.Vector3()
  const lbBuf = []
  const lbRange = (x0, y0, x1, y1, fn) => {
    for (let i = Math.floor(x0 / LB_SLOT); i <= Math.floor(x1 / LB_SLOT); i++) {
      for (let j = Math.floor(y0 / LB_SLOT); j <= Math.floor(y1 / LB_SLOT); j++) if (fn(i + ',' + j)) return true
    }
    return false
  }
  // 一层：先按半球淡出定去留，再投影 + 钳字号，收进待摆队列（层级序由调用顺序保证）
  function lbCollect(grp, nameScale, tier, W, H, foc) {
    if (!grp || !grp.visible) return
    for (const s of grp.children) {
      if (s._dir) fadeLabel(s, s._dir.dot(camDir))
      if (!s.visible || !s._base) continue
      const dist = camera.position.distanceTo(s.position)
      // ★ 封顶只作用于【相机拉近带来的增长】，不作用于【用户拉的字号倍率】：倍率是用户的直接意图，
      //   拉了就得跟着走；封顶要管的是「拉近时字与间距同比涨、避让永远腾不出地方」那件事。
      //   故先按倍率 1.0 算屏幕高、对它封顶，再把倍率乘回去。
      const pxH0 = s._base.y * foc / Math.max(1e-6, dist)         // 倍率 1.0 时整张精灵的屏幕高
      const txt0 = pxH0 * (s._txtK || LB_TXT)
      const kk = (txt0 > LB_MAX ? LB_MAX / txt0 : 1) * nameScale
      const pxH = pxH0 * kk                                       // 实际屏幕高（已含封顶与倍率）
      const txt = pxH * (s._txtK || LB_TXT)                       // 其中字本身的高
      if (txt < (s._keep ? LB_DROP_KEEP : LB_DROP)) { s.visible = false; continue }   // 太小：不画，也不占位
      s.scale.set(s._base.x * kk, s._base.y * kk, 1)
      lbV.copy(s.position).project(camera)
      if (lbV.z > 1) { s.visible = false; continue }
      // 行政区名的屏幕偏移（admOffset 把它烘进了 center，这里碰撞盒同步平移；单位 em = 字高 txt）
      const x = (lbV.x * 0.5 + 0.5) * W + (s._dx || 0) * txt, y = (0.5 - lbV.y * 0.5) * H + (s._dy || 0) * txt
      const sprH = pxH, sprW = (s.scale.x / s.scale.y) * sprH             // 整张精灵的屏幕尺寸
      const hw = sprW * (s._wK != null ? s._wK : 1) * 0.5 * LB_OVX + LB_PADX   // 碰撞盒只算字，不算描边留白
      const hh = sprH * (s._txtK || LB_TXT) * LB_HK * LB_OVY + LB_PADY
      if (x + hw < 0 || x - hw > W || y + hh < 0 || y - hh > H) { s.visible = false; continue }
      lbBuf.push({ s, tier, keep: !!s._keep, rk: s._rk != null ? s._rk : 12, pri: s._pri || 0, x, y, hw, hh })
    }
  }
  function updateLabels() {
    camDir.copy(camera.position).normalize()
    const r = renderer.domElement
    const W = r.clientWidth || 1, H = r.clientHeight || 1
    const foc = H / (2 * Math.tan(camera.fov * Math.PI / 360))   // 焦距（像素）：世界高 × foc / 距离 = 屏幕高
    lbBuf.length = 0; lbSlots.clear()
    // 层级序（与 2D flatCoverage 的摆位次序同口径）：岛链 → 大洋 → 国家 → 海域 → 一级 → 二级
    lbCollect(chainLabels, chainCfg.nameSize || 1, 0, W, H, foc)
    tzLbCollect(W, H, foc)   // 时区标注：用户特意打开的层，与岛链名同层级、先于底图地名
    lbCollect(oceanZh, nameScaleO, 1, W, H, foc); lbCollect(oceanEn, nameScaleO, 1, W, H, foc)
    lbCollect(labelsZh, nameScaleC, 2, W, H, foc); lbCollect(labelsEn, nameScaleC, 2, W, H, foc)
    lbCollect(seaZh, nameScaleS, 3, W, H, foc); lbCollect(seaEn, nameScaleS, 3, W, H, foc)
    lbCollect(provinceLabels, nameScaleP, 4, W, H, foc)
    lbCollect(cityLabels, nameScaleCity, 5, W, H, foc)
    lbBuf.sort((a, b) => ((b.keep ? 1 : 0) - (a.keep ? 1 : 0)) || (a.tier - b.tier) || (a.rk - b.rk) || (b.pri - a.pri))
    const lbFree = (x0, y0, x1, y1) => !lbRange(x0, y0, x1, y1, (k) => {
      const arr = lbSlots.get(k)
      if (!arr) return false
      for (const q of arr) if (x0 < q[2] && x1 > q[0] && y0 < q[3] && y1 > q[1]) return true
      return false
    })
    for (const e of lbBuf) {
      const x0 = e.x - e.hw, y0 = e.y - e.hh, x1 = e.x + e.hw, y1 = e.y + e.hh
      // 常显（KEEP_ISO 的国家）：不判碰撞，挤到也画；但照常登记占位，免得别人再压上来
      if (!e.keep && !lbFree(x0, y0, x1, y1)) { e.s.visible = false; continue }
      lbRange(x0, y0, x1, y1, (k) => { let a = lbSlots.get(k); if (!a) lbSlots.set(k, a = []); a.push([x0, y0, x1, y1]); return false })
    }
    // 卫星/仰角线/Polygon 独立图层里带 _dir 的标签（如 Polygon 名称数值）：只做半球淡出，不参与地名避让
    // —— 那些是用户数据，该显示就得显示，不能被底图地名挤掉。
    if (satLayerGroup && satLayerGroup.visible) for (const s of satLayerGroup.children) if (s._dir) fadeLabel(s, s._dir.dot(camDir))
  }

  const zoomDir = new THREE.Vector3()
  let raf = 0, lastFrameT = 0, running = true, frameHold = 0
  let lastLoopT = 0   // 上一次【真正出帧】的时间戳：粘滞跟随与缩放缓动都按真实经过时间走，跳帧/停帧不会多补
  let camMoved = false   // 上一出帧里相机（方位/极角）动过：跟随尚未停稳 → 下一帧不受帧率上限约束
  // 上次出帧以来有时钟拍掐过出帧（holdFrames）：这段帧间隔里装着拍耗时（SGP4 + 聚焦几何 Worker），不是 GPU 帧时 ——
  // 报给叠加层的性能样本记 0（跟随自动降档只认干净间隔；播放时按需出帧一拍一帧，间隔几乎全是拍耗时）
  // ★ 记 2 帧：拍后第一帧要上传本拍新建的几何 / 星点缓冲、Vue 也刚改过 DOM，这份出帧成本落在它与下一帧之间 ——
  //   只作废第一段间隔的话，第二段仍装着拍的连带开销，拍率接近帧率一半时干净样本几乎全是它
  let loopTaint = 0
  // 出帧闸：一拍里星位是同步算的、聚焦几何要等 Worker 回来，中间若出一帧就成了「星在 t、轨道在 t−Δ」——
  // 那正是 simClock「一次时钟回调 = 一个时刻的完整画面」明令禁止的。故整拍期间不出帧，画面停在上一拍的完整状态。
  // ★ 计数不是布尔：simClock 的 emit() 已是 async，而 setTime/stepBy/pause 那几个入口是「发了不等」，
  //   于是「拖游标」与「定时器那一拍」会并发跑两趟 refreshPositions，各自持一次闸。用布尔的话先算完
  //   的那趟一放行，另一趟还在算，出的正是这道闸要防的半拍画面。计数则要等最后一趟收工才放行。
  //   下限钳到 0：万一有不成对的 release，也只是提早放行，不会把闸永久压死。
  function holdFrames(on) { if (on) loopTaint = 2; frameHold = on ? frameHold + 1 : Math.max(0, frameHold - 1); if (!frameHold) invalidate() }
  function loop(now) {
    if (!running) return   // 已暂停（切到 2D 平面图）：停掉 rAF 链，不再空转渲染被盖住的球面
    raf = requestAnimationFrame(loop)
    if (frameHold) return
    // 帧率上限（省电）只管静止画面：拖动中、跟随还没停稳、缩放还在缓动 → 每个 rAF 都出帧（仪器手感：
    // 手一动画面就跟，30 fps 的省电档不该让拖动一顿一顿）。未到间隔则跳过本帧（留 1ms 余量避免临界抖动）。
    // 叠加层（模型图标淡入淡出 / 跟随视图里拖局部相机）在动也算 busy。跟随时相机不再以地心为靶，
    // 「半径 vs zoomTarget」那一项没有意义，只看叠加层自己报的。不接叠加层时与改动前逐字相同。
    const camBusy = !followDriver && (dragging || camMoved || Math.abs(camera.position.distanceTo(controls.target) - zoomTarget) > 1e-4)
    const busy = camBusy || !!(overlay && overlay.busy()) || !!(entOverlay && entOverlay.busy())
    // 窗口失焦：本窗相机交互之外一律按 ≤ BLUR_FPS 节流（叠加层淡入、跟随、流动虚线、时钟每拍都算在内）
    if (winBlur && !camBusy) { if (now && (now - lastFrameT) < (1000 / (fpsCap > 0 ? Math.min(fpsCap, BLUR_FPS) : BLUR_FPS) - 1)) return }
    else if (fpsCap > 0 && !busy && now && (now - lastFrameT) < (1000 / fpsCap - 1)) return
    lastFrameT = now || 0
    // dt 取【真正出帧】之间的间隔并钳到 100 ms —— 掉帧不该补出一大跳
    const tNow = now || nowMs()
    const dtSec = lastLoopT ? Math.min(0.1, Math.max(0, (tNow - lastLoopT) / 1000)) : 0
    const smpSec = loopTaint > 0 ? 0 : dtSec
    if (loopTaint > 0) loopTaint--
    lastLoopT = tNow
    let cur
    if (followDriver) {
      // 跟随卫星：地球相机的位姿 / near / far 由驱动从局部相机推出（见 modelLayer）。地球那一套
      // controls.update（会把相机 lookAt 回地心）、缩放缓动、syncNear 一律不跑。
      followDriver.apply(camera, dtSec)
      camMoved = false
      cur = zoomDist()
    } else {
      // 粘滞跟随：这一帧施加剩余拖动命令的 1 − e^{−dt/τ}（见 dragFollow.js）。τ=0 即 1:1 直连。
      controls.dampingFactor = dampingFor(dtSec, followTau)
      const az0 = controls.getAzimuthalAngle(), po0 = controls.getPolarAngle()
      controls.update()   // 旋转（半径在此保持不变）
      controls.dampingFactor = 0   // 归零：pointermove 里的那次 update() 不施加（见 controls 初始化处）
      camMoved =Math.abs(controls.getAzimuthalAngle() - az0) > 1e-7 || Math.abs(controls.getPolarAngle() - po0) > 1e-7
      cur = camera.position.distanceTo(controls.target)
      // 距离感知的旋转灵敏度：每像素转角 = 屏幕中心处地面每像素位移 / 半径（见 earthSpin.rotateSpeedFor）。
      // 贴地时每像素转得少、拉远时多 —— 抓住的地面点始终跟着指针走，不再「贴地时地面在指针下飞过」。
      controls.rotateSpeed = rotateSpeedFor(cur, camera.fov)
      // 滚轮缩放缓动：把当前半径向 zoomTarget 逼近。比例按真实经过时间取 1 − e^{−dt/τz}（τz=84 ms，
      // 60 fps 下逐帧等于改造前的 0.18），30 fps / 144 Hz 下手感与之相同。
      if (Math.abs(cur - zoomTarget) > 1e-4) {
        const next = cur + (zoomTarget - cur) * dampingFor(dtSec, ZOOM_TAU_MS / 1000)
        zoomDir.copy(camera.position).sub(controls.target).normalize()
        camera.position.copy(controls.target).addScaledVector(zoomDir, next)
      }
      syncNear(cur)   // 每帧无条件跟一次（内部等值即返回）：恢复视图/直接 setZoom 落在贴地档时也不会漏
    }
    // 按需出帧：上面的相机递推照每帧走（阻尼残量、dt 序列与连续出帧时逐帧相同），下面的整帧更新 + 绘制只在
    // 置脏 / 相机在动 / 有连续动画（流动虚线、瓦片补片、叠加层淡入淡出）/ 1 Hz 兜底到点时才做。
    // 跟随不再算连续动画（静止时同样按需，性能 #3）：主星每拍挪动走接口置脏；局部相机这一帧动没动按 apply 之后的叠加层 busy() 判
    // （上面那次 busy 是上一帧 apply 的结果，差一帧）—— 拖动阻尼 / 缩放缓动的每一帧都出，停稳即回落到按需
    const followBusy = !!followDriver && !!(overlay && overlay.busy())
    const live = busy || camMoved || followBusy || linkFlowMats.length > 0 ||
      (tileWork && !!imgSet && imageryOn && !!tileGroup) || (tNow - lastRenderT) >= 1000
    if (!needsRender && !live) return
    needsRender = false
    // 卫星点随缩放联动：基准距离上 SAT_POINT_PX，拉近变大、拉远变小；下限 0.5×/上限 4× 钳制保证可见且不过大
    if (satPoints) satPoints.material.size = SAT_POINT_PX * Math.max(0.5, Math.min(4, LABEL_REF_DIST / cur))
    // 高亮环：贴图点层本身就是固定屏幕像素 + 深度测试遮挡，逐帧无事可做（原来是每颗一次反缩放 + 遮挡射线）
    rescalePointLayers()
    // 实体模型层先于标记精灵更新：精灵的交叉淡化权重（entProvider.weight）要本帧新的；落点高亮环跟着它本帧的屏幕缓存摆
    if (entOverlay) entOverlay.update(dtSec, camera, curW, curH, zoomDist())
    if (dropHl) placeDropRing()
    syncLinkMats(now || performance.now())   // 图上链路：箭头让位的缩放档 + 流动虚线的相位
    rescaleMarkers()
    axesLayer.update(camera, curH, !!followDriver)   // 坐标轴字标定尺 / 遮挡、RIC 三轴屏幕定长
    updateLabels()
    refreshDashScale()   // 虚线周期按屏幕像素恒定：缩放跨过一档就重切
    applyFade()          // 一/二级行政区随缩放淡入淡出
    updateImageryTiles(camBusy || camMoved || followBusy) // 影像瓦片 LOD：可见集合没变时靠签名早退，正常帧近乎零开销
    if (overlay) overlay.update(dtSec, camera, curW, curH, smpSec)
    renderFrame()
  }

  // ===================== 统一出帧口：地球场景 + 叠加层（模型图标 / 跟随视图）=====================
  // loop / resize / snapshot 三处出帧都走这里（原先各写一次 renderer.render）。叠加层不存在或为空时
  // 就是一句 renderer.render(scene, camera) —— 与改动前逐像素相同（验证台 .modelharness/w8 逐像素比对）。
  // 叠加层接口：{ update(dtSec, camera, w, h, smpSec?), render(renderer, camera, w, h), isEmpty(), busy(), dispose(),
  //   smpSec：干净的帧间隔（这段间隔里没有时钟拍掐过出帧，否则 0；loop 之外的补画不给）—— 只当性能样本用
  //   renderUnder?(renderer, camera, w, h) → bool   // 画「地球之下」的背景（星空 / 太阳盘），返回 true 表示已清屏并画好，
  //                                                  //   地球场景这一趟就不再清颜色（背景色让给它）
  //   dotMask?() → {tab, inst, bits, twb, iwb, zk} | null,   // 点精灵遮罩的哈希表 / 实例表（见 setDotMask、dotMaskHash.js）
  //   sunVisibility?() → 0..1 }                     // 叠加层里的东西挡住太阳的程度（1 = 没挡）：乘进宇宙空间的眩光
  let overlay = null
  function setOverlay(o) {
    overlay = o || null
    if (!overlay) { dotMaskU.uDmBits.value = -1; return }
    // 跟随近场（见 followA 那段）：换了叠加层就把现有的近截 / 近场链路交给它
    pushNearLines()
    if (nearLinkGroup && overlay.setNearLinks) overlay.setNearLinks(nearLinkGroup)
  }
  // ===================== 标记实体模型层（entityLayer.js）的具名插槽 =====================
  // entOverlay：{ update, render, isEmpty, busy, dispose, screenOf?(key) → [x, y, r] | null }——画在宇宙空间主趟之后、卫星模型层之前
  //   （独立一趟、先清深度：地面件图标是屏幕定尺的符号，不与地球比深度；卫星图标那一趟再清一次深度，画在实体图标之上）。
  // entProvider：{ weight(key) → 0..1, hitTest(sx, sy) → key | null }——标记精灵按键（_mk：'st:' / 'pt:' / 'tr:' + id）乘权重，
  //   模型淡入、精灵淡出（交叉淡入淡出，与卫星那套点精灵遮罩同一意图）；权重恰为 1 时一次多余的乘法都不做。
  // 两者都为 null（没有实体层 / 页面没接）时，下面每一处改动执行的浮点运算与改动前逐一相同。
  let entOverlay = null, entProvider = null
  function setEntityOverlay(o) { entOverlay = o || null }
  function setEntityProvider(p) { entProvider = p || null }
  // 航迹载具精灵登记（setTrajectories 重建时重建）：航迹 id → { spr: 载具精灵 | null, name: 航迹名精灵 | null }
  const vehSprites = new Map()
  // 运动档载具（页面每拍、以及每次 setTrajectories 之后各调一次；只含运动档，静止档不传、精灵原位不动）：
  // list = [{ id, lat, lon, tan: [x, y, z] | null, altM? }]。位置与 llaToVec 同式、就地写（零分配），切向拷进 _tan（逐帧投到屏幕求角）；
  // altM（飞行载具此刻的实际高度）→ 精灵与航迹名随之抬（liftD，同 setTrajectories）。
  function updateVehicles(list) {
    if (!Array.isArray(list) || !vehSprites.size) return
    for (let i = 0; i < list.length; i++) {
      const it = list[i]
      if (!it) continue
      const e = vehSprites.get(it.id)
      if (!e) continue
      const lat = +it.lat, lon = +it.lon
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue
      const phi = (90 - lat) * Math.PI / 180, theta = (lon + 180) * Math.PI / 180
      const x = -Math.sin(phi) * Math.cos(theta), y = Math.cos(phi), z = Math.sin(phi) * Math.sin(theta)
      // it.altM：飞行载具此刻的实际高度（航行不带 → 0，与改前逐位同路）
      const d = Number.isFinite(it.altM) ? liftD(it.altM) : 0
      if (e.spr) {
        e.spr.position.set(x, y, z).multiplyScalar(1.0025 + d)
        if (e.spr._dir) e.spr._dir.copy(e.spr.position).normalize()
        const t = it.tan
        if (t && Number.isFinite(t[0]) && Number.isFinite(t[1]) && Number.isFinite(t[2]) && (t[0] * t[0] + t[1] * t[1] + t[2] * t[2]) > 1e-24) {
          if (!e.spr._tan) e.spr._tan = new THREE.Vector3()
          e.spr._tan.set(t[0], t[1], t[2]).normalize()
        }
      }
      if (e.name) {
        e.name.position.set(x, y, z).multiplyScalar(1.0012 + d)
        if (e.name._dir) e.name._dir.copy(e.name.position).normalize()
      }
    }
  }
  // ---- 拖放命中（不受「调整位置」门控）：模型图标 → 地球站 / 点标记 → 载具 → 卫星 ----
  const _ep = new THREE.Vector3()
  const ENT_KIND_OF = { 'st:': 'station', 'pt:': 'point', 'tr:': 'vehicle' }
  const entWant = (kinds, k) => !Array.isArray(kinds) || kinds.indexOf(k) >= 0
  const vecArr = (v) => [v.x, v.y, v.z]
  function projPx(P, r) {   // 世界点 → 画布 CSS 像素（_ep 被改写）
    _ep.copy(P).project(camera)
    return { x: (_ep.x * 0.5 + 0.5) * r.width, y: (-_ep.y * 0.5 + 0.5) * r.height, z: _ep.z }
  }
  function entityAtScreen(clientX, clientY, kinds) {
    if (followDriver) return null
    const r = domRect()
    const mx = clientX - r.left, my = clientY - r.top
    const zoomK = LABEL_REF_DIST / camera.position.distanceTo(controls.target)
    const cd = camera.position.clone().normalize()
    // ① 模型图标（实体层按本帧屏幕缓存命中）
    if (entProvider && entProvider.hitTest) {
      const key = entProvider.hitTest(mx, my)
      const kind = key ? ENT_KIND_OF[key.slice(0, 3)] : null
      if (kind && entWant(kinds, kind)) {
        const id = key.slice(3)
        let pos = null
        if (kind === 'vehicle') { const e = vehSprites.get(id); if (e && e.spr) pos = vecArr(e.spr.position) }
        else { for (const h of markerHits) if (h.kind === kind && h.id === id) { pos = vecArr(h.pos); break } }
        const so = entOverlay && entOverlay.screenOf ? entOverlay.screenOf(key) : null
        return { kind, id, pos, px: so ? so[2] * 2 : 28 }
      }
    }
    // ② 地球站 / 点标记（压盖次序反过来找：地球站在上）
    if (entWant(kinds, 'station') || entWant(kinds, 'point')) {
      let best = null, bd = Infinity
      for (let i = markerHits.length - 1; i >= 0; i--) {
        const h = markerHits[i]
        if (!entWant(kinds, h.kind)) continue
        if (occludedByGlobe(h.pos)) continue
        if (_ep.copy(h.pos).normalize().dot(cd) <= 0.05) continue
        const s = projPx(h.pos, r)
        const cy = s.y - (h.off || 0) * zoomK
        const hit = Math.max(HIT_MIN, (h.px || 6) * zoomK * 0.5 + 4)
        const dd = Math.hypot(s.x - mx, cy - my)
        if (dd <= hit && dd < bd) { bd = dd; best = h }
      }
      if (best) return { kind: best.kind, id: best.id, pos: vecArr(best.pos), px: (best.px || 6) * zoomK }
    }
    // ③ 航迹载具（航迹头 / 运动档当前位置的精灵）
    if (entWant(kinds, 'vehicle') && vehSprites.size) {
      const vehPx = markCfg.tjIconPx != null ? markCfg.tjIconPx : 26
      let best = null, bd = Infinity
      for (const [id, e] of vehSprites) {
        const spr = e.spr
        if (!spr || !spr.visible) continue
        if (occludedByGlobe(spr.position)) continue
        const s = projPx(spr.position, r)
        const hit = Math.max(HIT_MIN, vehPx * zoomK * 0.5 + 4)
        const dd = Math.hypot(s.x - mx, s.y - my)
        if (dd <= hit && dd < bd) { bd = dd; best = { kind: 'vehicle', id, pos: vecArr(spr.position), px: vehPx * zoomK } }
      }
      if (best) return best
    }
    // ④ 卫星（与左键点选同一套拾取；点云关着就没有）
    if (entWant(kinds, 'sat')) {
      const idx = pickSatAt(clientX, clientY)
      if (idx >= 0) return { kind: 'sat', idx, pos: lastPickPoint ? vecArr(lastPickPoint) : null, px: 20 }
    }
    return null
  }
  // ---- 拖放落点 / 选中高亮（四角括号）：屏幕恒定大小（精灵常驻复用；每帧按目标实体【当前】屏幕位置摆，见 placeDropRing）----
  // 贴图按【实际屏幕尺寸 × DPR】现画（画法与 2D 同一副，见 viz/selMark.js）：描边是 1–2px 的细线，
  // 固定贴图再缩放会糊、粗细随大小飘；框大小 / 颜色 / DPR 变了才重画（框半边长取整像素，重画很少）
  let dropHl = null, dropRing = null, dropRingKey = '', dropRingW = 0, dropRingH = 0
  function dropRingTexture(hw, hh, color) {
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1))
    const cw = 2 * (hw + SEL_MARK_PAD), ch = 2 * (hh + SEL_MARK_PAD)
    const key = hw + '|' + hh + '|' + color + '|' + dpr
    if (key === dropRingKey) return
    const c = document.createElement('canvas'); c.width = Math.ceil(cw * dpr); c.height = Math.ceil(ch * dpr)
    const x = c.getContext('2d')
    x.scale(c.width / cw, c.height / ch)
    strokeSelBrackets(x, cw / 2, ch / 2, hw, hh, color)
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace
    if (dropRing.material.map) dropRing.material.map.dispose()
    dropRing.material.map = t; dropRing.material.needsUpdate = true
    dropRingKey = key; dropRingW = cw; dropRingH = ch
  }
  // hit = entityAtScreen 的结果或 null；o.color = 括号色（缺省 SEL_MARK_COLOR）
  function setDropHighlight(hit, o) {
    if (!hit) { dropHl = null; if (dropRing) dropRing.visible = false; return }
    dropHl = { kind: hit.kind, id: hit.id, idx: hit.idx, px: Number(hit.px) > 0 ? Number(hit.px) : 24, pos: Array.isArray(hit.pos) ? hit.pos.slice() : null, color: (o && o.color) || SEL_MARK_COLOR }
    if (!dropRing) {
      dropRing = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, depthWrite: false, transparent: true, sizeAttenuation: false, toneMapped: false }))
      dropRing.renderOrder = 20; dropRing.frustumCulled = false; dropRing.visible = false
      scene.add(dropRing)
    }
    placeDropRing()
  }
  // 目标实体此刻的屏幕外接框（中心 cx / cy + 宽高 w / h，宽高各算 —— 括号贴它）：模型图标画着就按模型包围盒八角投影
  // （实体层 screenBoxOf；取不到回落包围圆直径），否则按精灵（站符号按外廓、载具剪影按转角后的外接框）
  function dropTargetScreen(r) {
    const h = dropHl, zoomK = LABEL_REF_DIST / zoomDist()
    const key = h.kind === 'station' ? 'st:' + h.id : (h.kind === 'point' ? 'pt:' + h.id : (h.kind === 'vehicle' ? 'tr:' + h.id : ''))
    const so = key && entOverlay && entOverlay.screenOf ? entOverlay.screenOf(key) : null
    let P = null, spr = null, cx = 0, cy = 0, w = h.px, hgt = h.px
    if (h.kind === 'vehicle') { const e = vehSprites.get(h.id); if (e && e.spr) { spr = e.spr; P = spr.position } }
    else if (h.kind === 'station' || h.kind === 'point') {
      for (const m of markerHits) {
        if (m.kind !== h.kind || m.id !== h.id) continue
        P = m.pos
        if (!so) { const s = projPx(P, r); cx = s.x; cy = s.y - (m.off || 0) * zoomK; w = (m.w || m.px || 6) * zoomK; hgt = (m.h || m.px || 6) * zoomK }
        break
      }
    }
    if (!P && h.pos) P = _ep.set(h.pos[0], h.pos[1], h.pos[2]).clone()
    if (!P) return null
    if (so) {
      const b = entOverlay.screenBoxOf ? entOverlay.screenBoxOf(key) : null
      if (b) { cx = (b[0] + b[2]) / 2; cy = (b[1] + b[3]) / 2; w = b[2] - b[0]; hgt = b[3] - b[1] }
      else { cx = so[0]; cy = so[1]; w = hgt = so[2] * 2 }
    } else if (h.kind === 'vehicle' || h.kind === 'sat') {
      const s = projPx(P, r); cx = s.x; cy = s.y
      if (h.kind === 'vehicle') {
        // 精灵 material.rotation 逆时针为正，剪影外接框按顺时针口径（与 2D drawVehicle 同参）
        const vb = vehicleBox(spr && spr._vkind, (markCfg.tjIconPx != null ? markCfg.tjIconPx : 26) * zoomK, spr ? -spr.material.rotation : 0)
        cx += vb.cx; cy += vb.cy; w = vb.w; hgt = vb.h
      }
    }
    return { P, cx, cy, w, h: hgt }
  }
  function placeDropRing() {
    if (!dropRing) return
    if (!dropHl || followDriver) { dropRing.visible = false; return }
    const r = { width: curW, height: curH }
    const t = dropTargetScreen(r)
    if (!t || occludedByGlobe(t.P)) { dropRing.visible = false; return }
    // 屏幕点 → 与目标同深度的世界点（先投影取 NDC 深度，再按屏幕中心反投影）
    _ep.copy(t.P).project(camera)
    _ep.set(t.cx / curW * 2 - 1, 1 - t.cy / curH * 2, _ep.z).unproject(camera)
    dropRing.position.copy(_ep)
    dropRingTexture(Math.round(selHalf(t.w)), Math.round(selHalf(t.h)), dropHl.color)
    // sizeAttenuation:false 的精灵：屏幕像素 = scale · P11 · H / 2；整张贴图 = dropRingW × dropRingH 个 CSS 像素
    const k = 2 * Math.tan(camera.fov * Math.PI / 360) / Math.max(1, curH)
    dropRing.scale.set(dropRingW * k, dropRingH * k, 1)
    dropRing.visible = true
  }
  // 跟随锚点变了、本拍里又没被页面重推的那几路（见 followA 那段）：出帧前按上次的入参、新锚点补建一次
  function syncAnchored() {
    if (anchoredDirty.links) setLinks(linkList)
    if (anchoredDirty.sel) setSelectionSet(selItems)
    if (anchoredDirty.cov) setCovRays(covRayList)
    if (anchoredDirty.shell) setShellRays(shellRayList)
    if (anchoredDirty.bm) setBmRays(bmRayList)
  }
  function renderFrame() {
    lastRenderT = nowMs()
    if (anchoredDirty.links || anchoredDirty.sel || anchoredDirty.cov || anchoredDirty.shell || anchoredDirty.bm) syncAnchored()
    if (linkIconEnds.length && linkIconEdge) syncLinkIcons()   // 图上链路：画着模型图标的星端，箭头让图标此刻的轮廓（叠加层本帧 update 之后）
    const ov = overlay && !overlay.isEmpty() ? overlay : null
    if (dotMaskOn) {
      const m = ov && ov.dotMask ? ov.dotMask() : null
      if (m && m.bits >= 0 && m.tab && m.inst) {
        dotMaskU.uDmTab.value = m.tab; dotMaskU.uDmInst.value = m.inst
        dotMaskU.uDmBits.value = m.bits; dotMaskU.uDmTwb.value = m.twb; dotMaskU.uDmIwb.value = m.iwb; dotMaskU.uDmZk.value = m.zk
      } else dotMaskU.uDmBits.value = -1
    }
    // 宇宙空间 · 大气辉光挂在地球场景里（不透明队列、底图之后、一切透明数据层之前 —— 数据层叠在它上面不被染色），
    // 它的标高 / 视轴 / 环带半径要在这一趟之前按本帧相机摆好（见 spaceFx.js ③）
    if (spaceFx) spaceFx.prepare(camera, curW, curH)
    if (ov && ov.renderUnder && ov.renderUnder(renderer, camera, curW, curH)) {
      // 背景已由叠加层画好：地球这一趟只清深度与模板（模板缓冲原本随 autoClear 每帧清零，聚焦轨迹面带靠它）
      const bg = scene.background
      scene.background = null
      renderer.autoClear = false
      renderer.clear(false, true, true)
      renderer.render(scene, camera)
      renderer.autoClear = true
      scene.background = bg
    } else renderer.render(scene, camera)
    // 宇宙空间（见 setSpace）：总开关关着时 spaceFx 为 null，上面的 prepare 与下面两处一个都不走 —— 与没有这一层时逐像素相同。
    // 主趟在地球之后、叠加层之前（遮挡球 → 银河 → 恒星 → 日面；大气已在地球那一趟里）；眩光在叠加层之后（跟随时主星模型挡太阳，系数由叠加层给）
    if (spaceFx) spaceFx.renderMain(renderer, camera, curW, curH)
    // 标记实体模型（地球站 / 点 / 载具图标）：独立一趟、先清深度；在卫星模型层之前（卫星图标那一趟再清一次深度，画在上面）
    if (entOverlay && !entOverlay.isEmpty()) entOverlay.render(renderer, camera, curW, curH)
    if (ov) ov.render(renderer, camera, curW, curH)
    if (spaceFx) spaceFx.renderGlare(renderer, camera, curW, curH, ov && ov.sunVisibility ? ov.sunVisibility() : 1)
    if (_retiredMats.length) flushRetiredMats()   // 上一轮整组重建换下来的材质：新材质已拿到程序，这时放掉不再触发重编
  }

  // ===================== 跟随卫星：驱动接管地球相机 =====================
  // d = { apply(camera, dtSec)（每帧写地球相机位姿与 near/far）, onWheel(e), attach?(domElement), detach?(), dispose?(),
  //       setRotate?(on)（左键转局部相机的闸，见 updateRotate）, setLeftButton?(b)（左键那一档，见 orbitLeftMode）, rotateBy?(dAz, dPol)（方向键） }。
  // 有驱动时：地球 OrbitControls 停用（enabled=false —— updateRotate 只动 enableRotate，碰不到它）、滚轮与方向键转给驱动、
  // 左键点选星停用；工具态（拖波束 / 绘制 / 拖标记 / 放置）照常，经 setRotate 压过局部控件。
  // faceTo / faceLonLat / setView / setZoom 一律忽略（页面要摆位先退出跟随）。
  // 退出（传 null）：相机回到进入前的位姿；惯性档下这期间的 ΔGMST 已由 setEarthSpin 累加在保存的位姿上。
  let followSaved = null
  function setFollowDriver(d) {
    d = d || null
    if (d === followDriver) return
    if (followDriver) {
      const old = followDriver
      followDriver = null
      if (old.detach) old.detach()
    }
    if (d) {
      if (!followSaved) {
        followSaved = {
          pos: camera.position.clone(), quat: camera.quaternion.clone(), target: controls.target.clone(),
          near: camera.near, far: camera.far, zoomTarget
        }
      }
      followDriver = d
      controls.enabled = false
      clearFollow()
      if (d.attach) d.attach(renderer.domElement)
      updateRotate()   // 进跟随时工具态可能已开着（拖波束等）：局部控件一接上就带着这把闸
    } else if (followSaved) {
      const s = followSaved
      followSaved = null
      camera.position.copy(s.pos); camera.quaternion.copy(s.quat); controls.target.copy(s.target)
      camera.near = s.near; camera.far = s.far; camera.updateProjectionMatrix()
      zoomTarget = s.zoomTarget
      controls.enabled = true
      clearFollow()
      controls.update()
      camMoved = false
      reportZoom()
    }
  }
  // 构造时的底图档还没载进来（见 basemapPending）：出帧闸多压一道、画布先清成背景色（与舞台底色同色，不露黑），
  // 那一档到了按它一次建成陆地 / 边界线 / 国名再放行。载入失败按 10m 建（同原来 setMapDetail 失败时「保持 10m」的口径）
  let destroyed = false
  function clearToBg() {
    const c0 = renderer.getClearColor(new THREE.Color()), a0 = renderer.getClearAlpha()
    renderer.setClearColor(scene.background, 1); renderer.clear(true, true, true); renderer.setClearColor(c0, a0)
  }
  if (basemapPending) {
    frameHold++
    clearToBg()
    ensureDetail(wantDetail0).catch((e) => {
      console.warn(wantDetail0 + ' 底图加载失败，按 10m 建', e)
      if (mapDetail0 === wantDetail0) mapDetail0 = '10m'
    }).then(() => {
      if (destroyed || !basemapPending) return
      basemapPending = false
      rebuildBasemap()
      frameHold = Math.max(0, frameHold - 1)
      invalidate()
    })
  }
  loop()
  // 渲染循环暂停/恢复（切 2D/3D 时由页面调用）：切到 2D 平面图后 3D 画布被盖住，仍每帧渲染整球
  // + 覆盖大网格纯属浪费主线程/GPU，还拖慢 2D。pause 停掉 rAF 链；resume 立即补画一帧并续帧。
  // 暂停时帧缓冲缩到 1×1（平面图画布不透明、整个盖住球面，看不见；视频出帧期间不缩），resume 先复原尺寸再同步补画一帧。
  // pause(shrinkAfterMs)：省略 / ≤0 = 当场缩缓冲；>0 = 只停 rAF，缩缓冲推迟到 shrinkAfterMs 之后再隔一帧 ——
  //   setSize 会当场清空画布，盖在上面的平面图若还在淡入（opacity 过渡），缩早了就从黑里淡入。推迟期间 resume 则取消。
  // resume：缓冲刚复原（setSize 已清空画布）而出帧闸正压着（播放某拍在等聚焦几何 / 底图档未到）时，loop 不会出帧 →
  //   当场补一帧（底图档未到则同 resize 清成背景色），不让切回 3D 黑一段。
  let shrinkTimer = 0, shrinkRaf = 0
  function cancelDeferredShrink() {
    if (shrinkTimer) { clearTimeout(shrinkTimer); shrinkTimer = 0 }
    if (shrinkRaf) { cancelAnimationFrame(shrinkRaf); shrinkRaf = 0 }
  }
  function pause(shrinkAfterMs) {
    if (!running) return
    running = false; cancelAnimationFrame(raf); raf = 0
    cancelDeferredShrink()
    const ms = Number(shrinkAfterMs)
    if (!(ms > 0)) { shrinkBuffers(); return }
    shrinkTimer = setTimeout(() => {
      shrinkTimer = 0
      shrinkRaf = requestAnimationFrame(() => { shrinkRaf = 0; if (!running && !destroyed) shrinkBuffers() })
    }, ms)
  }
  function resume() {
    if (running) return
    running = true
    cancelDeferredShrink()
    const wasShrunk = shrunk
    unshrinkBuffers(); invalidate()
    if (wasShrunk && frameHold && !capture) { if (basemapPending) clearToBg(); else renderFrame() }
    loop()
  }
  function shrinkBuffers() { if (shrunk || capture) return; shrunk = true; renderer.setSize(1, 1, false) }
  function unshrinkBuffers() { if (!shrunk) return; shrunk = false; renderer.setSize(curW, curH, false) }

  function resize() {
    if (capture) return   // 视频出帧中：尺寸由 beginCapture 定死，容器尺寸变了等 endCapture 时一并补上
    _domRect = null
    const ww = container.clientWidth, hh = container.clientHeight
    if (!ww || !hh) return
    curW = ww; curH = hh
    camera.aspect = ww / hh; camera.updateProjectionMatrix()
    if (!shrunk) renderer.setSize(ww, hh, false)   // false：不写内联样式，见构造处注释（2D 期间缓冲留 1×1，resume 时按新尺寸复原）
    for (const m of lineMats) m.resolution.set(ww, hh)   // 粗线宽度依赖分辨率
    if (overlay) overlay.update(0, camera, curW, curH)   // 局部相机的 aspect / 叠加层线宽分辨率跟着换
    if (entOverlay) entOverlay.update(0, camera, curW, curH, zoomDist())   // 实体图标按像素定尺：画布高变了跟着重算
    axesLayer.update(camera, curH, !!followDriver)   // 坐标轴同理（箭头像素尺度 / 字标排位按新的 curH）
    invalidate()
    if (shrunk) return
    if (basemapPending) { clearToBg(); return }   // 底图档未到：不出缺陆地的帧，清成背景色等它
    renderFrame()   // 立即补画一帧，避免 setSize 清空缓冲后等到下帧才重绘 → 黑一下
  }
  // 出图：把渲染分辨率临时抬到 factor 倍取一帧，返回 PNG 字节。机位/图层/主题一概不动 → 所见即所得。
  //
  // 只动 setPixelRatio，**不动 lineMats 的 resolution**：LineMaterial 的线半宽 = linewidth/resolution.y
  // 个 NDC，而 resolution 记的是 CSS 尺寸，于是画布放大多少线就跟着粗多少，缩回原尺寸看与屏幕一模一样。
  // 把 resolution 一并乘上倍率等于把线钉死在「设备像素 linewidth」——出的图里岸线/轨道细如发丝，
  // 链路视图 3D 踩过这个坑（见 viz/lbglobe/linkGlobe.js 的 snapshot）。卫星点（PointsMaterial）由
  // three 自己乘 pixelRatio、标记/标签按 curH 折算世界尺寸，都跟着等比放大，无需另行处理。
  //
  // 地名/波束标签的纹理是 fs=54 的高分辨率画布（见 makeLabelSprite），屏上约 4 倍过采样：
  // 4× 出图正好 1:1 最锐 —— 这也是出图倍率封顶 4× 的原因之一（菜单里 6× 那档已删，见 exportGlobeShot）。
  // factor=倍率；targetW=想要的输出像素宽（4K/8K 这类档位），给了它就按当前画布宽折算成倍率。
  // ★ 3D 这条上「请求多少」和「拿到多少」经常不是一回事（帧缓冲 ~32 MPix 天花板，见下面的退让循环），
  //   故返回值里的 w/h/factor 一律是【实际渲出来的】，调用方据此写文件名，不要回显请求值。
  function renderWithoutHover() {
    const group = tzHoverGroup
    if (group) group.visible = false
    try { renderFrame() } finally { if (group) group.visible = true }
  }
  async function snapshot(factor, targetW) {
    const cv = renderer.domElement
    const gl = renderer.getContext()
    unshrinkBuffers()   // 2D 期间（缓冲缩成 1×1）也能出 3D 图：先复原，出完若仍暂停再缩回去（见 finally）
    // 先按驱动的帧缓冲上限收一道：超过 MAX_RENDERBUFFER_SIZE / MAX_TEXTURE_SIZE 必然分配失败
    const maxDim = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 8192, gl.getParameter(gl.MAX_TEXTURE_SIZE) || 8192)
    const req = targetW > 0 ? targetW / Math.max(1, curW) : (factor || 4)
    let s = Math.max(1, Math.min(req, maxDim / Math.max(curW, curH)))
    const prev = renderer.getPixelRatio()
    let cap = null, w = 0, h = 0
    try {
      // 显存不够分这么大一块（MSAA 下还要乘采样数）时浏览器不报错，而是把 drawingBuffer 悄悄收小、
      // canvas.width 照旧 —— 取回来的就是一张被拉伸的糊图。比对两者，不一致就重来一档：
      // 宁可倍率打折（实际倍率随返回值出去，文件名如实写），也不出一张看不出哪里不对的错图。
      //
      // 下一档不是盲目减半，而是照「浏览器把缓冲收到了多大」直接折算（留 2% 余量）——它其实已经
      // 把上限告诉我们了。盲目退让要试七八轮，每轮都真去申请一块大缓冲，反把显存压得更紧：
      // 实测 900×560 的画布请求 40× 时，退让法一路试到 3.8× 还在被收（前面几轮的巨块还没还干净）。
      // 折算法一两轮到位。谈不拢就退到 1×（屏幕原尺寸必然分得出来）。
      // ★ 下一档就取 fit，不再与 s × 0.8 取小：被收小时 fit 必小于 s（缓冲比画布小），一定有进展；
      //   多乘的那个 0.8 只会把超限不到 25% 的请求白白压低 —— 1900×1150 上请求 4× 原来只拿到 3.2×。
      for (let i = 0; ; i++) {
        renderer.setPixelRatio(s)
        if (s <= 1 || (gl.drawingBufferWidth === cv.width && gl.drawingBufferHeight === cv.height)) break
        const fit = Math.min(gl.drawingBufferWidth / curW, gl.drawingBufferHeight / curH) * 0.98
        s = (i >= 4 || !(fit > 1)) ? 1 : fit
      }
      // 影像瓦片按【出图分辨率】重新选级并等片到位（同 2D 那条的 ensureImagery）：选级看的是设备像素
      // （viewSpanNow 取 curH × pixelRatio），沿用屏上那一级、放大几倍出图，影像就比矢量层糊一截。
      // 一轮只建 TILE_ADD_PER_FRAME 片、片还在路上时 pendingTiles 为真 → 轮询到它落地；封顶 6 s，到点按已到的出图。
      if (imgSet && imageryOn && tileGroup) {
        tileWork = true
        const t0 = performance.now()
        for (;;) {
          updateImageryTiles()
          if (!pendingTiles || performance.now() - t0 > 6000) break
          await new Promise((r) => setTimeout(r, 30))
        }
      }
      // 精灵/标签的世界尺寸由 rescaleMarkers 按当前机位算：出图前补一次，免得恰好一帧都没画过
      // （窗口在后台被 rAF 节流）时精灵还停在上一次的尺寸上。实体层先于精灵（交叉淡化权重要新的）。
      if (entOverlay) entOverlay.update(0, camera, curW, curH, zoomDist())
      parkLinkFlow()   // 链路的流动虚线停下、线身实画出图（下一帧 loop 接着流）
      rescalePointLayers(); rescaleMarkers(); updateLabels(); axesLayer.update(camera, curH, !!followDriver)
      // 模型图标的抽稀档按【出图像素】当场重选：选档量的是屏上 CSS px 的误差（≤ 1 px），沿用屏上那一档放大 s 倍出图，
      // 折面、被裁掉的小部件跟着放大 s 倍。finally 里调回 1（下一帧按屏上重选）
      if (overlay && overlay.setLodScale) overlay.setLodScale(s)
      if (overlay) overlay.update(0, camera, curW, curH)   // 叠加层同理（图标按像素定尺、局部相机同步）
      renderWithoutHover()
      w = cv.width; h = cv.height
      // toBlob 在调用当场就把画布位图拷走（编码才是异步的），故 finally 里改回倍率不影响这一张。
      cap = new Promise((res, rej) => cv.toBlob((b) => b ? res(b) : rej(new Error('画布取图失败')), 'image/png'))
    } finally {
      renderer.setPixelRatio(prev)
      if (overlay && overlay.setLodScale) overlay.setLodScale(1)
      if (running) renderFrame()   // 改倍率会清空缓冲：立刻补画一帧，避免屏幕闪一下黑
      else shrinkBuffers()
    }
    const blob = await cap
    return { bytes: new Uint8Array(await blob.arrayBuffer()), w, h, factor: s }
  }

  // ===================== 视频出帧（逐帧离线渲染，见 viz/video/useVideoExport.js）=====================
  // beginCapture：渲染尺寸换成「整个舞台 / 标注缩放」的 CSS 尺寸 × 渲染倍率。相机视锥不动 —— 与屏上同一个取景，
  //   出帧后由调用方从中裁出取景框；标注缩放 u>1 时 CSS 尺寸缩小 u 倍，按 CSS px 定尺的线宽 / 地名 / 图标相对画面就大 u 倍。
  //   rAF 出帧停掉（frameHold 计数 +1），由导出循环逐帧 captureFrame；屏上画布这段时间按出片尺寸画、被拉伸，由页面的导出遮罩盖住。
  //   返回实际分到的帧缓冲：超过 ~32 MPix 时浏览器会悄悄收小（同 snapshot），调用方据此降超采样或报错。
  // captureFrame：把 loop 里每帧的那些更新按「这一刻」做一遍 —— 不做阻尼 / 缓动（离线逐帧没有真实时间可言，
  //   缩放缓动没走完就直接落到目标）；影像瓦片等到位（封顶 waitMs）；出一帧并在【同一个任务里】把画布交给 draw 回调
  //   （preserveDrawingBuffer=false，过了这个任务缓冲就可能被清掉）。
  // endCapture：倍率与尺寸复位到容器（期间被挡下的 resize 一并补上），恢复 rAF 出帧。
  // o.view = { x, y, w, h }（渲染 CSS 坐标、y 向下）：只出取景框那一块 —— 画布缩成取景框，视口仍按整舞台（cssW × cssH）铺开、
  //   平移到取景框原点（WebGL 视口可越出画布，界外的片元自然被裁掉）。投影矩阵、curW/curH、线宽分辨率、精灵 / 图标的像素口径
  //   与整舞台出图逐一相同，各层（宇宙空间 / 实体 / 模型 / 坐标轴）不必知道「只出了一块」；帧缓冲只有取景框 × 倍率那么大。
  //   默认帧缓冲上的剪裁框（实体描边合成按整舞台给）同样要平移 —— 出帧期间给 renderer.setScissor 套一层平移，endCapture 摘掉。
  //   视口超过 MAX_VIEWPORT_DIMS 时 GL 会悄悄夹小（投影就错了）：判为 ok=false，调用方降超采样或报错。
  let capture = null
  function beginCapture(o) {
    if (capture) endCapture()
    shrunk = false   // 出帧期间尺寸由下面定死（2D 期间缩成 1×1 的缓冲随之放开），endCapture 若仍暂停再缩回去
    const cssW = Math.max(1, Number(o.cssW) || curW), cssH = Math.max(1, Number(o.cssH) || curH), pr = Math.max(0.25, Number(o.pixelRatio) || 1)
    const v = o.view && o.view.w > 0 && o.view.h > 0 ? o.view : null
    capture = { prevPR: renderer.getPixelRatio(), scissor0: null }
    frameHold++
    curW = cssW; curH = cssH
    camera.aspect = cssW / cssH; camera.updateProjectionMatrix()
    // 先按目标尺寸、再换像素比：setPixelRatio 会按「当时的」尺寸立即重分配画布 —— 反过来就先按整舞台 × pr 临时开一张大画布
    // （取景框缩到 20–30% 时 pr 到 6–12，请求可上亿像素，与「显存只取决于成片分辨率」相反）
    renderer.setSize(v ? v.w : cssW, v ? v.h : cssH, false)
    renderer.setPixelRatio(pr)
    for (const m of lineMats) m.resolution.set(cssW, cssH)
    let vpOk = true
    const gl = renderer.getContext(), cv = renderer.domElement
    if (v) {
      const ox = -v.x, oy = -(cssH - v.y - v.h)          // 整舞台左下角相对画布左下角（three 的视口 / 剪裁原点在左下）
      renderer.setViewport(ox, oy, cssW, cssH)
      const orig = renderer.setScissor
      capture.scissor0 = orig
      // 数字参数 = 按整舞台给的框 → 平移；Vector4 = getScissor 读回的现值（已平移过）→ 原样还回去
      renderer.setScissor = function (x, y, w, h) { return typeof x === 'number' ? orig.call(this, x + ox, y + oy, w, h) : orig.call(this, x, y, w, h) }
      const mv = gl.getParameter(gl.MAX_VIEWPORT_DIMS)
      vpOk = !mv || (Math.round(cssW * pr) <= mv[0] && Math.round(cssH * pr) <= mv[1])
    }
    return { w: cv.width, h: cv.height, bufW: gl.drawingBufferWidth, bufH: gl.drawingBufferHeight, ok: vpOk && gl.drawingBufferWidth === cv.width && gl.drawingBufferHeight === cv.height }
  }
  async function captureFrame(o = {}) {
    if (!capture) throw new Error('不在出帧状态')
    if (followDriver) followDriver.apply(camera, 0)
    else {
      const d0 = camera.position.distanceTo(controls.target)
      if (Math.abs(d0 - zoomTarget) > 1e-4) {
        zoomDir.copy(camera.position).sub(controls.target).normalize()
        camera.position.copy(controls.target).addScaledVector(zoomDir, zoomTarget)
      }
      syncNear(zoomTarget)
      camera.updateMatrixWorld()
    }
    if (satPoints) satPoints.material.size = SAT_POINT_PX * Math.max(0.5, Math.min(4, LABEL_REF_DIST / zoomDist()))
    rescalePointLayers()
    if (entOverlay) entOverlay.update(0, camera, curW, curH, zoomDist())
    rescaleMarkers()
    axesLayer.update(camera, curH, !!followDriver)
    updateLabels()
    refreshDashScale()
    applyFade()
    if (imgSet && imageryOn && tileGroup) {
      const t0 = performance.now(), cap = Number.isFinite(o.waitMs) ? o.waitMs : 4000
      for (;;) {
        updateImageryTiles()
        if (!pendingTiles || performance.now() - t0 > cap) break
        await new Promise((r) => setTimeout(r, 25))
      }
    }
    // 模型图标抽稀档按出帧像素（渲染倍率 = 超采样）逐帧当场重选，同 snapshot；endCapture 调回 1
    if (overlay && overlay.setLodScale) overlay.setLodScale(renderer.getPixelRatio())
    if (overlay) overlay.update(0, camera, curW, curH)
    renderWithoutHover()
    if (typeof o.draw === 'function') o.draw(renderer.domElement)
  }
  function endCapture() {
    if (!capture) return
    const c = capture
    capture = null
    if (c.scissor0) renderer.setScissor = c.scissor0
    renderer.setPixelRatio(c.prevPR)
    if (overlay && overlay.setLodScale) overlay.setLodScale(1)
    frameHold = Math.max(0, frameHold - 1)
    invalidate()
    resize()
    if (!running) shrinkBuffers()
  }

  function destroy() {
    destroyed = true
    clearImageryTiles()
    offPov()            // 退订主权解算层的广播：不退的话卸载后的场景仍会被换视角触发重建
    offRedraw()         // 同理：退订按需出帧的重画总线、摘掉窗口焦点监听
    if (typeof window !== 'undefined') { window.removeEventListener('blur', onWinBlur); window.removeEventListener('focus', onWinFocus) }
    clearEnv()          // 贴图/几何不随 renderer.dispose 走，显式释放（切页面重挂载时会反复走这里）
    clearSatLayer()
    clearTz(); TZ_FILL_MAT.dispose()   // 时区图层同理
    clearTerminator()   // 同上：夜区球壳几何 + 线材质（materials 还挂在 lineMats 里）也要显式还
    clearShellField(); clearShellGuides()   // 对星覆盖壳层：标签用的 canvas 贴图同样不随 dispose 走
    clearBeamMapField()                      // 波束地图：同上（标签贴图 + 线材质）
    // 图上链路（含跟随近场那份）。★ 原来这里还释放一张 linkArrowTex —— 方向标改末端箭头时那张贴图连同声明一起删了，
    //   这一句没跟着改：卸载时抛 ReferenceError，后面的 cancelAnimationFrame / renderer.dispose / 摘画布全没跑（旧场景的 rAF 一直空转）
    setLinks(null); if (linkRingTex) { linkRingTex.dispose(); linkRingTex = null } if (linkDotTex) { linkDotTex.dispose(); linkDotTex = null }
    nearLineSrc.clear()
    disposeOrbRings(); disposeLanes()   // 轨道圈与预制顶点各自成组：几何/线材质不随 renderer.dispose 走
    clearNightShade()
    axesLayer.dispose()   // 坐标轴图层：字标贴图与线材质不随 renderer.dispose 走
    if (spaceFx) { spaceFx.dispose(); spaceFx = null }   // 宇宙空间：星空底图贴图 / 星表 / 大气与日面的几何材质都不随 renderer.dispose 走
    // 叠加层（模型层）归页面所有、由页面先 dispose；这里只断开引用，驱动的指针监听一并摘掉
    if (followDriver) { const d = followDriver; followDriver = null; if (d.detach) d.detach() }
    followSaved = null; overlay = null
    // 实体模型层同理归页面所有（页面先 dispose）；这里断开引用、收掉落点高亮环
    entOverlay = null; entProvider = null; dropHl = null; vehSprites.clear()
    if (dropRing) { scene.remove(dropRing); if (dropRing.material.map) dropRing.material.map.dispose(); dropRing.material.dispose(); dropRing = null; dropRingKey = '' }
    cancelAnimationFrame(raf); controls.dispose(); flushRetiredMats(); for (const t of mkLabelCache.values()) t.dispose(); mkLabelCache.clear(); for (const t of satLabelCache.values()) t.dispose(); satLabelCache.clear(); renderer.dispose()
    // 当场交还 WebGL 上下文：dispose 只放 three 管的对象，上下文本身（连同显存）要等画布被垃圾回收才释放 ——
    // 切页 / 切 MSAA 整页重挂载时每拨一次就多压一份。dispose 已摘掉 three 自己的 contextlost 监听，这里丢上下文不会再触发它
    try { renderer.forceContextLoss() } catch { /* 拿不到 WEBGL_lose_context：等画布回收 */ }
    if (renderer.domElement.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement)
  }

  const api = {
    setSatellites, setLabelMode, setHighlight, setHighlightLLA, setOnPick,
    coveragePickLayers: () => [
      ...[...bmLayers.values()].sort((a, b) => a.li - b.li).map((e) => ({ layer: e.source, options: bmOpts, source: 'beammap' })),
      ...[...covLayers.values()].sort((a, b) => a.li - b.li).map((e) => ({ layer: e.source, options: covOpts, source: 'antenna' }))
    ],
    setOrbit, setGroundTrack, setFootprint, setSelectionSet, setFocusLanes, setOrbitRingSet, setOrbitRingSpin, setFollowOrbit, setFollowAnchor, clearSelectionGeom,
    setCoverage, clearCoverage, setCoverageField, updateCoverageField, patchCoverageLayers, clearCoverageField, setCoverageFieldAlpha, setCoverageLineAlpha, restyleCoverageLines, setCovGrid, clearCovGrid, setCovGridAlpha,
    setShellField, updateShellField, clearShellField, setShellFieldAlpha, setShellGuides, clearShellGuides, setShellRays, clearShellRays: () => setShellRays(null),
    setBeamMapField, clearBeamMapField,
    setLinks, clearLinks: () => setLinks(null), setLinkIconPx, setLinkIconEdge, lonLatAt, screenOfLL,
    setTerminator, clearTerminator,
    setRefAxes: axesLayer.setRefAxes, setRefAxesJ2000: axesLayer.setJ2000Axes, setSatTriad: axesLayer.setSatTriad,
    setEnvRaster, setEnvAlpha, setEnvContours, clearEnv,
    setTzLayer,
    setTzHover,
    setSatLayer, clearSatLayer, faceLonLat, setProvinces, setProvincesVisible, setCities, setCitiesVisible, setBorderStyle, setNameScale, setLabelStyle, setWaterMode, setWaterOff, setChains, setOceanColor, setLandColors, setImagery,
    // 影像瓦片诊断：当前选了哪一级、细节层挂了几片、底层几片。瓦片 LOD 出问题时（糊、露洞、
    // 级别不跟随缩放）光看画面分不清是「没选到级」还是「选到了但没画上」，这个出口就是那把尺子。
    imageryStats: () => ({
      set: imgSet, maxZ: imgMaxZ, detail: tileMeshes.size, base: baseGroup ? baseGroup.children.length : 0,
      // 整幅档那张贴图的实际像素（16K / 8K；超出纹理上限时是缩过的那张）—— 视图 · 卫星图顶没顶上看这里
      full: imageryMat && imageryMat.map && imageryMat.map.image ? [imageryMat.map.image.naturalWidth || imageryMat.map.image.width, imageryMat.map.image.naturalHeight || imageryMat.map.image.height] : null,
      tex: tileTexes.size, geo: geoCache.size, costMs: +tileCostMs.toFixed(1), pending: pendingTiles,
      dist: +camera.position.length().toFixed(4),
      z: imgSet ? pickZoom(2 * (camera.position.length() - 1) * Math.tan(camera.fov * Math.PI / 360) / Math.max(1, curH * (renderer.getPixelRatio() || 1)) * 180 / Math.PI, imgMaxZ) : null,
      levels: [...new Set([...tileMeshes.keys()].map((k) => k.split('/')[0]))].sort()
    }),
    setPixelRatio, setRenderFps, setSphereDetail, setMapDetail, holdFrames,
    // 覆盖填充用：屏上尺度（见 viewSpanNow），供 useGrdCoverage.autoStride 按屏定三角化步长。
    viewMetrics: () => {
      const V = viewSpanNow()
      if (!V) return null
      return { pxPerDeg: V.degPerPx > 0 ? 1 / V.degPerPx : 0 }
    },
    setMarkers, setTrajectories, setCityBoxes, setMarkStyle, setFocusSatLLA, setFocusStyle,
    // 布尔＝三类一起开关；对象＝逐类开关 { point, station, waypoint }（页面按「调整位置 / 调点」态给，
    // 每项 true / false / 归属 id，见 dragOk）
    setMarkerDrag: (v) => {
      const o = (v && typeof v === 'object') ? v : { point: !!v, station: !!v, waypoint: !!v }
      const norm = (x) => (typeof x === 'string' ? x : !!x)
      markerDragOn = { point: norm(o.point), station: norm(o.station), waypoint: norm(o.waypoint) }
      if (markerDragging && !dragOk(markerDragging.kind, markerDragging.tid)) { markerDragging = null; markerGrab = null; updateRotate() }
    },
    setOnMarkerDrag: (fn) => { onMarkerDrag = fn }, setSatPointsVisible, setOnHover, setOnRightClick, setBeamDragMode, setOnBeamDrag, setBeamDragPivot, setPolyDrawMode, setOnPolyDraw, setPlaceMode, setOnPlace,
    setBeamDragHit: (fn) => { beamDragHit = typeof fn === 'function' ? fn : null },
    // 工具态开关（页面：任一地图工具开着）：开着时左键归工具、Shift + 左键拖动才转地球（见 toolLock）
    setToolLock: (v) => { toolLock = !!v },
    faceTo, rotateBy, setFrameMode, setEarthSpin, setDragDamping, setWheelStep, resize, pause, resume, snapshot, destroy,
    isPaused: () => !running,   // 切到 2D 平面图后暂停着：页面据此省掉只给 3D 用的每拍计算（点云星位）
    // 覆盖层标注（波束名 / 数值 / 峰值）烘进贴图的套边签名：变了说明已画着的标注该重烘（GRD 层「只重建动了的天线」据此判能不能留旧层）
    covLabelStyle: () => curHalo() + '|' + curHaloK(),
    beginCapture, captureFrame, endCapture, isCapturing: () => !!capture,
    // 显卡上限（视频取景框「只出一块」时视口按整舞台铺开，不能超过 MAX_VIEWPORT_DIMS）
    glLimits: () => { const gl = renderer.getContext(), v = gl.getParameter(gl.MAX_VIEWPORT_DIMS); return { maxViewport: v ? [v[0], v[1]] : [16384, 16384] } },
    // 缩放进度条接口：getZoom 读当前进度、setZoom 设到进度 t、setOnZoom 注册滚轮缩放回填回调
    getZoom: () => distToT(zoomTarget),
    setZoom: (t) => { if (followDriver) return; zoomTarget = Math.max(controls.minDistance, Math.min(controls.maxDistance, tToDist(t))); syncNear(zoomTarget) },
    setOnZoom: (fn) => { onZoom = fn },
    // 完整视图记忆：相机朝向(单位方向)+缩放进度 t。getView 读、setView 复原（朝向+距离）。
    // 跟随卫星期间读到的是进入前的那个视图（存视图不会存成跟随机位）
    getView: () => { const p = followSaved ? followSaved.pos : camera.position; return { x: p.x, y: p.y, z: p.z, t: distToT(followSaved ? followSaved.zoomTarget : zoomTarget) } },
    // —— 模型层 / 跟随卫星（见 modelLayer.js）——
    setOverlay, setFollowDriver, setDotMask, pickSatAt, setPickExtras, pickExtraAt, pickSatelliteAt,
    // —— 标记实体模型层（见 entityLayer.js）：出帧插槽、精灵遮罩、拖放命中与高亮、运动档载具 ——
    setEntityOverlay, setEntityProvider, entityAtScreen, setDropHighlight, updateVehicles,
    // —— 地图设置 · 宇宙空间：星空 / 大气 / 太阳（setSpace）、晨昏效果（setNightShade）、晨昏线（setTerminator）三路各自独立 ——
    setSpace, setNightShade,
    _spaceFx: () => spaceFx,   // 只读：验证台量帧时 / 读数用（别在外面改它的状态，一律走 setSpace）
    isFollowing: () => !!followDriver,
    getCamera: () => camera,   // 只读：模型层按它算图标尺度 / 遮挡（别改它的位姿，跟随时由驱动写）
    getRenderInfo: () => ({ w: curW, h: curH, pixelRatio: renderer.getPixelRatio() }),
    setView: (v) => {
      if (!v || followDriver) return
      clearFollow()   // 恢复视图：绝对摆位，丢掉欠着的拖动命令
      if (Number.isFinite(v.t)) zoomTarget = Math.max(controls.minDistance, Math.min(controls.maxDistance, tToDist(v.t)))
      if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
        const d = Math.hypot(v.x, v.y, v.z) || 1
        camera.position.set(v.x / d * zoomTarget, v.y / d * zoomTarget, v.z / d * zoomTarget)
        controls.update()
      }
    },
    contourDragTargets() {
      const targets = []
      function collect(spr) {
        if (!spr.angleAnchor || !spr.visible) return
        const alt = (spr.position.length() - 1) * RE
        const depth = -_pA.copy(spr.position).applyMatrix4(camera.matrixWorldInverse).z
        if (depth <= 0) return
        const px = domRect().height * camera.projectionMatrix.elements[5] / (2 * depth)
        targets.push({ anchor: spr.angleAnchor, width: spr.scale.x * px, height: spr.scale.y * px,
          project: ([lon, lat]) => screenOfLL(lat, lon, alt),
          preview([lon, lat]) { spr.position.copy(llaToVec(lat, lon, alt)); invalidate() } })
      }
      for (const layers of [covLayers, shellLayers]) {
        for (const entry of layers.values()) for (const obj of entry.deco) collect(obj)
      }
      for (const obj of satLayerGroup?.children || []) collect(obj)
      return targets
    },
    invalidate   // 按需出帧：页面 / 验证台自己动了场景之外的东西、要求补画一帧
  }
  // 按需出帧：对外接口一调用就置脏 —— 页面改了什么，下一帧就画出来，不必逐个函数记「这个改了画面」。
  // 只读 / 拾取 / 自己出帧的成员除外：它们不改画面，有的还会被高频调用（每次都逼出一帧就失去了按需的意义）。
  const NO_DIRTY = new Set(['lonLatAt', 'screenOfLL', 'imageryStats', 'viewMetrics', 'glLimits', 'getZoom', 'getView', 'coveragePickLayers', '_spaceFx',
    'contourDragTargets', 'isFollowing', 'getCamera', 'getRenderInfo', 'pickSatAt', 'pickExtraAt', 'pickSatelliteAt', 'entityAtScreen', 'isCapturing',
    'snapshot', 'captureFrame', 'pause', 'resume', 'destroy', 'invalidate', 'isPaused', 'covLabelStyle'])
  for (const k of Object.keys(api)) {
    const f = api[k]
    if (typeof f !== 'function' || NO_DIRTY.has(k)) continue
    api[k] = function (...args) { needsRender = true; return f.apply(this, args) }
  }
  return api
}
