// 地图注记两张表的不变量：水域注记（src/viz/geo/waterNames.js）+ 岛链参考线（src/viz/geo/islandChains.js）。
// 运行：npm test
//
// 水域注记那张表是手写的经纬度，最容易犯的错就是「名字落到陆地上」——图上看是一个海名压在沙特境内，
// 而它又占着避让的位置，把真正该显示的名字挤掉。故这里拿 50m 底图的陆地面做一次逐点判定。
// 判据用的是【原始 NE 单元面】（topojson objects.units），与视角、归属解算无关：
// 主权画法怎么变，一个点是海是陆不变。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import geodesic from 'geographiclib-geodesic'
import { feature } from 'topojson-client'
import { WATERS, waterList, waterLabels } from '../../../src/viz/geo/waterNames.js'
import { CHAINS, chainList, CHAIN_DEF } from '../../../src/viz/geo/islandChains.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', '..')

let pass = 0, fail = 0
const ok = (name, cond, note) => {
  if (cond) { pass++; console.log('PASS  ' + name + (note ? '  (' + note + ')' : '')) }
  else { fail++; console.log('FAIL  ' + name + (note ? '  — ' + note : '')) }
}

// ---------- ① 表结构 ----------
ok('① 两档都非空', waterList('ocean').length > 0 && waterList('sea').length > 0,
  '大洋 ' + waterList('ocean').length + ' / 海域 ' + waterList('sea').length)

const badField = WATERS.filter((w) => !w.id || !w.zh || !w.en || !(w.tier === 'ocean' || w.tier === 'sea') ||
  !(w.px > 0) || !(w.lon >= -180 && w.lon <= 180) || !(w.lat >= -90 && w.lat <= 90))
ok('② 每条都有 id / 中英名 / 合法档位 / 正字号 / 合法经纬', badField.length === 0,
  badField.map((w) => w.zh).join(' ') || WATERS.length + ' 条全过')

// 同一 id 必须同名同档（太平洋标两处，两处得是同一个名字）
const byId = new Map()
const idConflict = []
for (const w of WATERS) {
  const p = byId.get(w.id)
  if (!p) { byId.set(w.id, w); continue }
  if (p.zh !== w.zh || p.en !== w.en || p.tier !== w.tier || p.px !== w.px) idConflict.push(w.id)
}
ok('③ 同 id 的多处标注同名同档同字号', idConflict.length === 0, idConflict.join(' ') || byId.size + ' 个 id')

// 反过来：同名不得占两个 id（否则勾选清单里会出现两行一模一样的字）
const nameOwner = new Map(), nameDup = []
for (const w of byId.values()) {
  if (nameOwner.has(w.zh) && nameOwner.get(w.zh) !== w.id) nameDup.push(w.zh)
  nameOwner.set(w.zh, w.id)
}
ok('④ 中文名不重复', nameDup.length === 0, nameDup.join(' ') || nameOwner.size + ' 个名字')

// 制图层级：大洋一律不小于任何海域（层级靠 px 给，见 waterNames.js 的注释）
const oMin = Math.min(...waterList('ocean').map((w) => w.px))
const sMax = Math.max(...waterList('sea').map((w) => w.px))
ok('⑤ 大洋字号不低于海域', oMin >= sMax, '大洋最小 ' + oMin + ' / 海域最大 ' + sMax)

// ---------- ⑥ 逐条显隐 ----------
const one = waterList('sea')[0]
ok('⑥ waterLabels 按 id 过滤', waterLabels('sea', { [one.id]: true }).every((w) => w.id !== one.id) &&
  waterLabels('sea').some((w) => w.id === one.id), '试关 ' + one.zh)
ok('⑦ waterList 按 id 去重', waterList('ocean').length < WATERS.filter((w) => w.tier === 'ocean').length,
  '大洋 ' + WATERS.filter((w) => w.tier === 'ocean').length + ' 处标注 → ' + waterList('ocean').length + ' 个名字')

// ---------- ⑧ 名字必须落在水面上 ----------
// 射线法：点在任一陆地环内即判陆地。环取 NE 50m 的国家单元面（含内环，但内环是飞地不是湖，
// 按外环判已足够——本表没有一条落在飞地里）。
const topo = JSON.parse(readFileSync(join(ROOT, 'src', 'viz', 'globe3d', 'data', 'basemap-50m.json'), 'utf8'))
const land = feature(topo, topo.objects.units)
const inRing = (ring, x, y) => {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}
const polys = []
for (const f of land.features) {
  const g = f.geometry
  if (!g) continue
  const list = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []
  for (const p of list) polys.push({ name: f.properties.name_en || f.properties.u, outer: p[0] })
}
const onLand = []
for (const w of WATERS) {
  const hit = polys.find((p) => inRing(p.outer, w.lon, w.lat))
  if (hit) onLand.push(w.zh + ' (' + w.lon + ',' + w.lat + ') → ' + hit.name)
}
ok('⑧ 每条注记都落在水面上', onLand.length === 0, onLand.join(' | ') || WATERS.length + ' 处全在水上（50m 陆地面 ' + polys.length + ' 环）')


// ---------- ⑨ 岛链 ----------
// 地物位置、各链端点和岛间采样分别检查，防止把线的采样密度当作定位精度。
ok('⑨ 三条岛链都在，且 id 不重复', CHAINS.length === 3 && new Set(CHAINS.map((c) => c.id)).size === 3,
  CHAINS.map((c) => c.zh + '(' + c.nodes.length + ' 个锚点 → ' + c.pts.length + ' 点)').join(' '))

const chBad = CHAINS.filter((c) => !c.id || !c.zh || !c.en || c.pts.length < 2 ||
  !(c.label[0] >= -180 && c.label[0] <= 180 && c.label[1] >= -90 && c.label[1] <= 90) ||
  c.pts.some(([lo, la]) => !(lo >= -180 && lo <= 180 && la >= -90 && la <= 90)))
ok('⑩ 每条都有中英名 / 合法锚点 / 合法顶点', chBad.length === 0, chBad.map((c) => c.zh).join(' ') || '3 条全过')

// 顶点加密：限制平面角距 —— 疏了的话 2D 的直线与 3D 的大圆会长成两个样子
let maxGap = 0, gapAt = ''
for (const c of CHAINS) {
  for (let i = 1; i < c.pts.length; i++) {
    let dx = c.pts[i][0] - c.pts[i - 1][0]
    if (dx > 180) dx -= 360; else if (dx < -180) dx += 360      // 第三岛链跨日界线
    const d = Math.hypot(dx, c.pts[i][1] - c.pts[i - 1][1])
    if (d > maxGap) { maxGap = d; gapAt = c.zh }
  }
}
ok('⑪ 顶点已加密（相邻间距 ≤ 0.25°）', maxGap <= 0.25 + 1e-9, '最大间距 ' + maxGap.toFixed(2) + '° @ ' + gapAt)

ok('⑫ chainList 按 id 过滤', chainList({ chain3: true }).length === 2 && chainList().length === 3, '试关第三岛链')
ok('⑬ 出厂样式齐备且是虚线', CHAIN_DEF.color && CHAIN_DEF.width > 0 && CHAIN_DEF.dash !== 'solid' && CHAIN_DEF.name === 'zh',
  CHAIN_DEF.color + ' / ' + CHAIN_DEF.width + ' / ' + CHAIN_DEF.dash)

// 名字锚点也得落在水上（线本身沿岛弧走，必然穿陆地，那不算问题）
const chOnLand = []
for (const c of CHAINS) {
  const hit = polys.find((p) => inRing(p.outer, c.label[0], c.label[1]))
  if (hit) chOnLand.push(c.zh + ' → ' + hit.name)
}
ok('⑭ 岛链名的锚点落在水面上', chOnLand.length === 0, chOnLand.join(' | ') || '3 处全在水上')

// ⑮ 地名点回归。基准是资料核对时保留的近似位置（度），与运行表分开维护。
// 用基准点选定 NE 1:1000 万的具体陆地面，防止迁移到邻岛。海岸被简化或环礁
// 中心落在水上时只验具名位置，不能把最近的其他岛当作目标。1 km 是回归阈值。
const reference = {
  // 第一岛链
  占守岛: [156.36, 50.75], 幌筵岛: [155.79, 50.36], 温祢古丹岛: [154.76, 49.44],
  越渇磨岛: [154.11, 48.82], 松轮岛: [153.22, 48.08], 计吐夷岛: [152.48, 47.34],
  新知岛: [152.05, 46.96], 得抚岛: [150.03, 45.96], 择捉岛: [147.82, 45.1],
  国后岛: [145.88, 44.15], 纳沙布岬: [145.82, 43.39], 钏路: [144.37, 42.98],
  襟裳岬: [143.25, 41.93], 尻屋崎: [141.46, 41.43], 魹崎: [142.07, 39.55],
  金华山: [141.57, 38.29], 犬吠埼: [140.87, 35.71], 野岛崎: [139.89, 34.9],
  御前崎: [138.23, 34.59], 大王崎: [136.9, 34.28], 潮岬: [135.75, 33.44],
  室户岬: [134.1757, 33.2447], 足摺岬: [133.02, 32.73], 都井岬: [131.35, 31.36],
  佐多岬: [130.66, 30.99], 屋久岛: [130.5, 30.33], 中之岛: [129.87, 29.85],
  宝岛: [129.21, 29.15], 奄美大岛: [129.33, 28.25], 德之岛: [128.95, 27.77],
  冲永良部岛: [128.61, 27.38], 与论岛: [128.43, 27.04], 冲绳岛: [127.95, 26.51],
  宫古岛: [125.33, 24.78], 石垣岛: [124.2, 24.4], 西表岛: [123.83, 24.33],
  与那国岛: [122.99, 24.46], 三貂角: [122, 25.01], 花莲: [121.6, 23.98],
  台东: [121.14, 22.76], 鹅銮鼻灯塔: [120.85, 21.9], 伊特巴雅特岛: [121.84, 20.76],
  巴丹岛: [121.96, 20.42], 巴布延岛: [121.95, 19.53], 恩加尼奥角: [122.13, 18.58],
  帕拉南: [122.43, 17.06], 卡西古兰: [122.12, 16.28], 巴莱尔: [121.56, 15.76],
  因方塔: [121.65, 14.74], 卡坦端内斯岛: [124.26, 13.79], 帕拉帕格: [125.11, 12.55],
  博龙岸: [125.43, 11.61], 迪纳加特岛: [125.59, 10.22], 苏里高: [125.5, 9.79],
  比斯利格: [126.32, 8.22], 圣奥古斯丁角: [126.19, 6.27], 巴卢特岛: [125.39, 5.4],
  巴西兰岛: [122.02, 6.58], 荷洛岛: [121.11, 6.01], 锡亚西岛: [120.86, 5.54],
  塔威塔威岛: [120, 5.2], 山打根: [118.12, 5.84], 古达: [116.82, 6.89],
  亚庇: [116.07, 5.97], 斯里巴加湾: [114.94, 4.89], 美里: [113.99, 4.4],
  民都鲁: [113.03, 3.17], 沐胶: [112.09, 2.89], 布鲁伊岛: [111.33, 2.58],
  拿督角: [109.6446, 2.0815],
  // 第二岛链
  伊豆大岛: [139.4, 34.74], 三宅岛: [139.52, 34.09], 御藏岛: [139.6, 33.88],
  八丈岛: [139.79, 33.11], 青岛: [139.77, 32.46], 须美寿岛: [140.05, 31.44],
  鸟岛: [140.3, 30.48], 聟岛: [142.14, 27.68], 父岛: [142.2141, 27.069],
  母岛: [142.15, 26.67], 北硫黄岛: [141.28, 25.43], 硫黄岛: [141.32, 24.79],
  南硫黄岛: [141.46, 24.23], '法拉隆-德帕哈罗斯': [144.89, 20.54], 马乌格群岛: [145.22, 20.02],
  阿松西翁岛: [145.4, 19.68], 阿格里汉岛: [145.67, 18.75], 帕甘岛: [145.77, 18.11],
  阿拉马甘岛: [145.84, 17.6], 萨里甘岛: [145.78, 16.69], 阿纳塔汉岛: [145.64, 16.36],
  塞班岛: [145.75, 15.19], 天宁岛: [145.63, 15.02], 罗塔岛: [145.2, 14.15],
  关岛: [144.75, 13.43], 乌利西环礁: [139.64, 9.95], 雅浦岛: [138.12, 9.52],
  恩古卢环礁: [137.48, 8.45], 凯扬埃尔岛: [134.72, 8.09], 巴伯尔道布岛: [134.57, 7.56],
  佩莱利乌岛: [134.23, 6.99], 安加尔岛: [134.13, 6.9], 摩罗泰岛: [128.44, 2.32],
  托贝洛: [128.0095, 1.7284], 韦达: [127.87, 0.33], 甘尼达拉姆港: [128.22, -0.77],
  // 第三岛链
  阿图岛: [172.91, 52.9], 谢米亚岛: [174.11, 52.72], 基斯卡岛: [177.46, 51.96],
  阿姆奇特卡岛: [178.98, 51.54], 塔纳加岛: [-177.93, 51.79], 阿达克岛: [-176.64, 51.78],
  阿特卡岛: [-174.45, 52.14], 尤纳斯卡岛: [-170.7, 52.63], 乌姆纳克岛: [-168.4, 53.22],
  乌纳拉斯卡岛: [-166.65, 53.67], 乌尼马克岛: [-164.19, 54.77], 考爱岛: [-159.53, 22.05],
  瓦胡岛: [-157.97, 21.43], 莫洛凯岛: [-157.01, 21.14], 毛伊岛: [-156.27, 20.77],
  夏威夷岛: [-155.66, 19.55], 金曼礁: [-162.4, 6.4], 帕迈拉环礁: [-162.055, 5.875],
  斯温斯岛: [-171.08, -11.06], 图图伊拉岛: [-170.72, -14.3], 瓦瓦乌岛: [-173.96, -18.62],
  利富卡岛: [-174.35, -19.82], 汤加塔布岛: [-175.18, -21.17], 拉乌尔岛: [-177.93, -29.27],
  麦考利岛: [-178.43, -30.23], 陶朗加: [176.17, -37.69], 惠灵顿: [174.78, -41.29],
}
const topo10 = JSON.parse(readFileSync(join(ROOT, 'src', 'viz', 'globe3d', 'data', 'basemap-10m.json'), 'utf8'))
const land10 = feature(topo10, topo10.objects.units)
const rings = []
for (const { geometry: g } of land10.features) {
  const list = g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : []
  for (const p of list) rings.push(p[0])
}
const geod = geodesic.Geodesic.WGS84
const nodes = CHAINS.flatMap(c => c.nodes)
const offIsland = []
let checkedLand = 0
for (const { zh, lon, lat } of nodes) {
  const pin = reference[zh]
  if (!pin) { offIsland.push(zh + ' 缺基准'); continue }
  const [x, y] = pin
  const target = rings.find(r => inRing(r, x, y))
  if (target) checkedLand++
  const distance = geod.Inverse(y, x, lat, lon).s12
  if (!(distance <= 1000) || (target && !inRing(target, lon, lat))) offIsland.push(zh)
}
const chNodeCount = nodes.length
ok('⑮ 具名位置与指定陆地面', offIsland.length === 0 && new Set(nodes.map(n => n.zh)).size === Object.keys(reference).length,
  offIsland.join(' | ') || chNodeCount + ' 个位置，其中 ' + checkedLand + ' 个另验指定陆地面')

// 甘尼达拉姆港与韦达同在哈马黑拉岛。巴占岛旧点也在陆地上，按任意陆地筛选会漏报。
const halmahera = rings.find(r => inRing(r, 127.87, 0.33))
const gane = CHAINS.find(c => c.id === 'chain2').nodes.at(-1)
ok('⑮b 第二岛链终点在哈马黑拉岛，排除巴占岛旧点',
  halmahera && inRing(halmahera, gane.lon, gane.lat) && !inRing(halmahera, 127.85, -0.78))

// ⑯ 锁定本项目采用的端点组合。
const CH_ENDS = {
  chain1: ['占守岛', '拿督角'],      // 千岛群岛 → 大巽他群岛（加里曼丹岛）
  chain2: ['伊豆大岛', '甘尼达拉姆港'],      // 伊豆群岛 → 哈马黑拉岛南部
  chain3: ['阿图岛', '惠灵顿']       // 阿留申群岛 → 新西兰
}
const endBad = CHAINS.filter((c) => {
  const e = CH_ENDS[c.id]
  return !e || c.nodes[0].zh !== e[0] || c.nodes[c.nodes.length - 1].zh !== e[1]
})
ok('⑯ 三条的首尾端点符合定义', endBad.length === 0,
  endBad.map((c) => c.zh + ' 现为 ' + c.nodes[0].zh + '→' + c.nodes[c.nodes.length - 1].zh).join(' | ') ||
  CHAINS.map((c) => c.nodes[0].zh + '→' + c.nodes[c.nodes.length - 1].zh).join(' / '))

// 同一条里地名不许重复，避免折返。
const dupNode = []
for (const c of CHAINS) {
  const seen = new Set()
  for (const n of c.nodes) { if (seen.has(n.zh)) dupNode.push(c.zh + '·' + n.zh); seen.add(n.zh) }
}
ok('⑰ 同一条里地名不重复', dupNode.length === 0, dupNode.join(' ') || chNodeCount + ' 个地名全过')

// ⑱ 按顺序找回每个原始锚点，逐段检查短测地线。直接按经纬度插值会在跨洋段偏离数十公里。
let maxStep = 0, maxOffset = 0
for (const c of CHAINS) {
  let j = 0, crossings = 0
  const atNode = n => j < c.pts.length && Math.hypot(c.pts[j][0] - n.lon, c.pts[j][1] - n.lat) < 1e-9
  let ordered = atNode(c.nodes[0])
  for (let i = 1; ordered && i < c.nodes.length; i++) {
    const a = c.nodes[i - 1], b = c.nodes[i]
    const line = geod.InverseLine(a.lat, a.lon, b.lat, b.lon)
    let previous = 0
    while (j + 1 < c.pts.length && !atNode(b)) {
      const [x, y] = c.pts[j], [u, v] = c.pts[++j]
      if (Math.abs(x - u) > 180) crossings++
      maxStep = Math.max(maxStep, geod.Inverse(y, x, v, u).s12)
      const s = geod.Inverse(a.lat, a.lon, v, u).s12
      if (!(s > previous && s <= line.s13 + 1e-5)) { ordered = false; break }
      const p = line.Position(s)
      maxOffset = Math.max(maxOffset, geod.Inverse(p.lat2, p.lon2, v, u).s12)
      previous = s
    }
    ordered = ordered && atNode(b)
  }
  ok('⑱ ' + c.zh + ' 依次经过全部锚点，跨缝次数正确',
    ordered && j === c.pts.length - 1 && crossings === (c.id === 'chain3' ? 2 : 0))
}
ok('⑲ WGS84 采样步长 ≤ 15 km，顶点偏离测地线 < 1 m', maxStep <= 15000.001 && maxOffset < 1,
  '最大步长 ' + maxStep.toFixed(2) + ' m，最大偏离 ' + maxOffset.toFixed(3) + ' m')

console.log('\n' + pass + ' passed, ' + fail + ' failed')
if (fail) process.exit(1)
