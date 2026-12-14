// KML 序列化器 —— 把等值线数据导出为标准 Google KML（OGC KML 2.2，Google Earth/Google Maps 通用格式）。
// 入参与 gxt/serialize.js 的 serializeGxt 同源：beams=[{ name, satName, lon, bore, contours:[{g,p:[[lon,lat]...]}] }]。
// 按卫星→波束建 Folder 树；波束中心落 Point（target 图钉），每条等值线落 Polygon（outerBoundaryIs 闭合环），
// 按增益强弱套用与 3D 页 gainHex 同一套蓝→红渐变着色。
const clamp01 = (v) => Math.max(0, Math.min(1, v))
// HSL(蓝→红) -> 'rrggbb'
function gainRgb(t) {
  const h = (1 - clamp01(t)) * 240 / 360, s = 0.9, l = 0.55, a = s * Math.min(l, 1 - l)
  const f = (n) => { const k = (n + h * 12) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)) }
  const hx = (v) => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0')
  return hx(f(0)) + hx(f(8)) + hx(f(4))
}
// KML 颜色为 aabbggrr（8 位十六进制：透明度+蓝+绿+红，与常见 rrggbb 顺序相反）
const kmlColor = (rrggbb, alpha) => alpha + rrggbb.slice(4, 6) + rrggbb.slice(2, 4) + rrggbb.slice(0, 2)
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
// <ExtendedData>：KML 标准的结构化元信息位。写卫星轨位 / 频段 / 类型 / 增益档，
// 让「导出 KML → 再导入覆盖库」（kml/parse.js 的 parseKmlBeams）能原样还原，不必从中文名称里猜。
// 无数值的环（g = null，覆盖边界之类）的增益档写 GAIN_NONE：不写的话再导入时只剩 Placemark 名（= 波束名）可猜，
// 整份被当成「无增益档」拒收，纯数字波束名（「12」）还会被读成 12 dB。parse.js 认同一个词。
const GAIN_NONE = 'none'
function extDataXml(pairs) {
  const rows = pairs.filter(([, v]) => v != null && String(v).trim() !== '')
  if (!rows.length) return []
  return ['<ExtendedData>', ...rows.map(([k, v]) => `<Data name="${k}"><value>${esc(v)}</value></Data>`), '</ExtendedData>']
}
// 环坐标：lon,lat,0 空格分隔；首尾不同则补首点闭合（LinearRing 要求闭合环）
function ringCoords(pts, digits = 6, close = true) {
  if (!pts || pts.length < 2) return ''
  const first = pts[0], last = pts[pts.length - 1]
  const all = close && (first[0] !== last[0] || first[1] !== last[1]) ? [...pts, first] : pts
  return all.map((p) => `${Number(p[0]).toFixed(digits)},${Number(p[1]).toFixed(digits)},0`).join(' ')
}

// Polygon（协调区多边形）→「样式定义 + Placemark 列表」片段。polys=[{ name, value, color:'#rrggbb', pts:[[lon,lat]...] }]。
// idPrefix 让 combined 场景（与覆盖等值线同 Document）样式 id 不与覆盖档位样式撞车。
// 每个多边形一个 Placemark：名称+数值进 name/description（数值含义与单位由协调材料约定，软件不做定义），
// 按多边形自身颜色描边 + 浅填充。忽略顶点数 <3 的记录。
function polyFragment(polys = [], idPrefix = 'pg') {
  const styleDefs = [], placemarks = []
  ;(polys || []).forEach((pg, i) => {
    const pts = pg && pg.pts
    if (!pts || pts.length < 3) return
    const sid = idPrefix + i
    const m = /^#?([0-9a-fA-F]{6})$/.exec(String(pg.color || ''))
    const rgb = m ? m[1].toLowerCase() : 'ff5a5a'
    const hasVal = pg.value != null && String(pg.value).trim() !== ''
    const name = [pg.name, hasVal ? pg.value : ''].filter((x) => x != null && String(x).trim() !== '').join('：')
    styleDefs.push(
      `<Style id="${sid}">`,
      `<LineStyle><color>${kmlColor(rgb, 'ff')}</color><width>2</width></LineStyle>`,
      `<PolyStyle><color>${kmlColor(rgb, '33')}</color><fill>1</fill><outline>1</outline></PolyStyle>`,
      '</Style>'
    )
    const desc = []
    if (hasVal) desc.push('数值：' + pg.value)
    if (pg.satName != null && String(pg.satName).trim() !== '') desc.push('卫星：' + pg.satName)
    if (pg.satLon != null && String(pg.satLon).trim() !== '') desc.push('轨道位置：' + pg.satLon + '°E')
    placemarks.push(
      '<Placemark>',
      `<name>${esc(name || 'Polygon')}</name>`,
      ...(desc.length ? [`<description>${esc(desc.join('　'))}</description>`] : []),
      `<styleUrl>#${sid}</styleUrl>`,
      '<Polygon>',
      '<tessellate>1</tessellate>',
      '<altitudeMode>clampToGround</altitudeMode>',
      '<outerBoundaryIs><LinearRing><coordinates>', ringCoords(pts), '</coordinates></LinearRing></outerBoundaryIs>',
      '</Polygon>',
      '</Placemark>'
    )
  })
  return { styleDefs, placemarks }
}

// Polygon 单独导出：每个多边形一个 Placemark（保留名称/数值/颜色），直接挂在 Document 下。
export function serializePolysKml(polys = [], opts = {}) {
  const { styleDefs, placemarks } = polyFragment(polys)
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2">',
    '<Document>',
    `<name>${esc(opts.name || 'Polygon')}</name>`,
    ...styleDefs,
    ...placemarks,
    '</Document>',
    '</kml>'
  ].join('\r\n')
}

// opts（缺省即历来的写法，菜单导出逐字节不变；可编程波束地图的 kml() 透传）：
//   name          文档名（缺省「覆盖图」）           polys        协调区多边形（见 polyFragment）
//   colors        'gradient' 按增益渐变（缺省）| 'drawn' 用等值线自带的 color（屏上那一档的颜色）
//   lineWidth     线宽（缺省 2）    fillOpacity  填充不透明度 0–1（缺省 0.2）    fill  是否填充（缺省 true）
//   contourName(c, b) / peakName(b)   自定义等值线 / 波束中心的 Placemark 名称
const HEX6 = /^#?[0-9a-fA-F]{6}$/
export function serializeKml(beams = [], opts = {}) {
  const docName = opts.name || '覆盖图'
  const digits = Number.isInteger(opts.digits) && opts.digits >= 0 && opts.digits <= 10 ? opts.digits : 6
  const lw = Number.isFinite(opts.lineWidth) && opts.lineWidth >= 0 ? opts.lineWidth : 2
  const fa = Number.isFinite(opts.fillOpacity) ? Math.round(clamp01(opts.fillOpacity) * 255).toString(16).padStart(2, '0') : '33'
  const fillOn = opts.fill === false ? 0 : 1
  const styleDefs = []
  const styleSeen = new Set()
  const satFolders = []

  const bySat = new Map()
  for (const b of (beams || [])) {
    const key = b.satName || '卫星'
    if (!bySat.has(key)) bySat.set(key, [])
    bySat.get(key).push(b)
  }

  for (const [satName, sbeams] of bySat) {
    const beamFolders = []
    for (const b of sbeams) {
      const contours = (b.contours || []).filter((c) => c && c.p && c.p.length >= 2)
      const gains = contours.filter((c) => c.g != null).map((c) => Number(c.g)).filter(Number.isFinite)   // 无数值的环（g = null）不进渐变量程
      const gmin = gains.length ? Math.min(...gains) : 0
      const gmax = gains.length ? Math.max(...gains) : 1
      const placemarks = []

      for (const bp of (b.bore || [])) {
        const lon = Array.isArray(bp) ? bp[0] : bp.lon
        const lat = Array.isArray(bp) ? bp[1] : bp.lat
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue
        placemarks.push(
          '<Placemark>',
          `<name>${esc(typeof opts.peakName === 'function' ? opts.peakName(b) : `${b.name || '波束'} 波束中心`)}</name>`,
          '<styleUrl>#boreStyle</styleUrl>',
          '<Point>',
          `<coordinates>${lon.toFixed(digits)},${lat.toFixed(digits)},0</coordinates>`,
          '</Point>',
          '</Placemark>'
        )
      }

      for (const c of contours) {
        const t = gmax > gmin ? (Number(c.g) - gmin) / (gmax - gmin) : 1
        const rgb = (opts.colors === 'drawn' && HEX6.test(String(c.color || ''))) ? String(c.color).replace('#', '').toLowerCase() : gainRgb(t)
        const sid = 'g' + rgb
        if (!styleSeen.has(sid)) {
          styleSeen.add(sid)
          styleDefs.push(
            `<Style id="${sid}">`,
            `<LineStyle><color>${kmlColor(rgb, 'ff')}</color><width>${lw}</width></LineStyle>`,
            `<PolyStyle><color>${kmlColor(rgb, fa)}</color><fill>${fillOn}</fill><outline>1</outline></PolyStyle>`,
            '</Style>'
          )
        }
        placemarks.push(
          '<Placemark>',
          `<name>${esc(typeof opts.contourName === 'function' ? opts.contourName(c, b) : (c.g == null ? (b.name || '') : `${c.g} dB`))}</name>`,
          `<styleUrl>#${sid}</styleUrl>`,
          ...extDataXml([['gain', c.g == null ? GAIN_NONE : c.g], ...(opts.batch ? [['absoluteDb', c.abs], ['levelName', c.name]] : [])]),
          // 不把地平、网格边界切断的开线强行首尾连成伪轮廓。跨日界线的段在 ±180° 配对断开。
          ...(opts.batch && c.parts ? [
            '<MultiGeometry>',
            ...c.parts.map((p) => `<LineString><tessellate>1</tessellate><altitudeMode>clampToGround</altitudeMode><coordinates>${ringCoords(p, digits, false)}</coordinates></LineString>`),
            '</MultiGeometry>'
          ] : [
            '<Polygon>',
            '<tessellate>1</tessellate>',
            '<altitudeMode>clampToGround</altitudeMode>',
            '<outerBoundaryIs><LinearRing><coordinates>', ringCoords(c.p, digits), '</coordinates></LinearRing></outerBoundaryIs>',
            '</Polygon>'
          ]),
          '</Placemark>'
        )
      }

      const extra = opts.batch ? [['satsimBatch', 1], ['beamId', b.seq], ['antenna', b.antName], ['peakDb', b.peak], ['epoch', b.epoch],
        ['contourType', b.ctype], ['referenceDb', b.refDb], ['polarization', b.pol], ['gainOffset', b.gainOffset], ['pathLoss', b.pathLoss]] : []
      beamFolders.push('<Folder>', `<name>${esc(b.name || '波束')}</name>`, ...extDataXml([['type', b.type], ['band', b.band], ...extra]), ...placemarks, '</Folder>')
    }
    const satLon = sbeams.map((b) => Number(b.lon)).find((v) => Number.isFinite(v))
    satFolders.push('<Folder>', `<name>${esc(satName)}</name>`, ...extDataXml([['satLon', satLon]]), ...beamFolders, '</Folder>')
  }

  // 协调区多边形（可选）：与覆盖等值线合到同一 Document，按各自颜色/名称渲染（所见即所得）。
  const pf = polyFragment(opts.polys || [], 'pg')
  const polyFolderLines = pf.placemarks.length ? ['<Folder>', '<name>协调区多边形</name>', ...pf.placemarks, '</Folder>'] : []

  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2">',
    '<Document>',
    `<name>${esc(docName)}</name>`,
    '<Style id="boreStyle"><IconStyle><Icon><href>http://maps.google.com/mapfiles/kml/shapes/target.png</href></Icon></IconStyle></Style>',
    ...styleDefs,
    ...pf.styleDefs,
    ...satFolders,
    ...polyFolderLines,
    '</Document>',
    '</kml>'
  ]
  return out.join('\r\n')
}
