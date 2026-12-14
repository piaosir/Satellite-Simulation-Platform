// GXT 序列化器 —— 把等值线数据写回 SATSOFT/GRASP 的 GXT 文本（与 parse.js 互逆）。
// 入参 data: { lon, satName, bore:[[lon,lat]...]|[{lon,lat,gain}], contours:[{ g, p:[[lon,lat]...] }],
//              beamId, emiRcp }。用于：① 导出用户库里的 GXT；② 把当前画面绘制的覆盖导出为 GXT。
// 可选头字段（缺省即历来的写法，菜单导出逐字节不变；可编程波束地图的 gxt() 透传）：
//   adm        主管部门代码，定宽 3 字符（缺省 'G'）     polarDisc  极化鉴别（缺省 'X'）
//   reason     原因码（缺省 'C'）                       digits     坐标小数位（缺省 3）
const fx = (n, d) => (Number.isFinite(n) ? n.toFixed(d) : (0).toFixed(d))

export function serializeGxt(data = {}) {
  return serializeBlock(data, false)
}

function serializeBlock(data, itu, first = true, count = 1) {
  const lon = Number.isFinite(data.lon) ? data.lon : 0
  const satName = (data.satName || 'Satellite Name').toString()
  // 波束中心：[lon, lat] 或带电平的 [lon, lat, gain]（parse.js 读出的口径），或 { lon, lat, gain }
  const bore = (data.bore || []).map((b) => Array.isArray(b) ? { lon: b[0], lat: b[1], gain: Number.isFinite(b[2]) ? b[2] : NaN } : { lon: b.lon, lat: b.lat, gain: b.gain })
  const contours = (data.contours || []).filter((c) => c && c.p && c.p.length >= 2)
  const dg = Number.isInteger(data.digits) && data.digits >= 0 && data.digits <= 10 ? data.digits : 3
  const pt = (p) => `${fx(p[0], dg)};${fx(p[1], dg)}`
  const adm = data.adm != null && String(data.adm) !== '' ? String(data.adm).padEnd(3).slice(0, 3) : 'G  '

  const out = []
  if (first) {
    out.push('[FormatInfo]')
    out.push('format_ver=1')
    out.push('')
    out.push('[GeoMain]')
    out.push(`adm=${adm}`)
    out.push(`sat_name=${satName}`)
    out.push(`long_nom=${lon.toFixed(itu ? 2 : 3)}`)
    out.push(`n_diag=${count}`)
    out.push('')
  }
  if (itu) out.push('# ' + JSON.stringify(data.source).replace(/[^\x20-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')))
  out.push('[COHeader]')
  out.push(`beam_id=${data.beamId != null ? data.beamId : 1}`)
  out.push(`emi_rcp=${data.emiRcp || 'E'}`)
  out.push(`polar_disc=${data.polarDisc || 'X'}`)
  out.push(`reason=${data.reason || 'C'}`)
  out.push(`n_bore=${bore.length}`)
  out.push(`n_cont=${contours.length}`)
  out.push('')

  bore.forEach((b, i) => {
    out.push(`[B${i + 1}]`)
    if (Number.isFinite(b.gain)) out.push(`gain=${b.gain.toFixed(2)}`)
    out.push(`${itu ? 'p' : 'p1'}=${pt([b.lon, b.lat])}`)
  })
  if (bore.length) out.push('')

  contours.forEach((c, i) => {
    out.push(`[C${i + 1}]`)
    out.push(`gain=${itu ? Number(c.g).toFixed(2) : Number(c.g)}`)
    out.push(`n_point=${c.p.length}`)
    c.p.forEach((p, j) => out.push(`p${j + 1}=${pt(p)}`))
    out.push('')
  })

  return out.join('\r\n')
}

// ITU-R Preface, Section III, Ch. 2 §4.2–4.3. 一次只写一个 GeoMain，
// 各波束的 COHeader/B/C 编号分别从 1 起。旧菜单和脚本仍走 serializeGxt。
export function serializeItuGxt(diagrams, { adm, satName, emiRcp, polarDisc, reason }) {
  if (!diagrams.length || diagrams.length > 99) throw new RangeError('n_diag ∉ [1,99]')
  if (!/^[A-Z0-9]{1,3}$/.test(adm) || !/^[\x20-\x7e]{1,30}$/.test(satName) || !satName.trim() ||
      !/^[ER]$/.test(emiRcp) || !/^[CX]$/.test(polarDisc) || !/^[ACNBP]$/.test(reason)) throw new RangeError('GXT GeoMain / COHeader')
  const ids = new Set()
  return diagrams.map((b, i) => {
    const beamId = String(b.seq)
    if (!/^\d{1,8}$/.test(beamId) || ids.has(beamId)) throw new RangeError('GXT beam_id')
    ids.add(beamId)
    if (!Number.isFinite(b.lon) || Math.abs(b.lon) > 180 || b.lon !== diagrams[0].lon || b.satName !== diagrams[0].satName) throw new RangeError('GXT long_nom / sat_name')
    const valid = ([x, y]) => Number.isFinite(x) && Math.abs(x) <= 180 && Number.isFinite(y) && Math.abs(y) <= 90
    if (!b.bore.every(valid) || b.bore.length > 99 || !b.contours.length || b.contours.length > 99) throw new RangeError('GXT n_bore / n_cont')
    const np = b.contours.reduce((n, c) => n + c.p.length, 0)
    if (np * 2 >= Math.min(7840, 7967 - 10 * b.contours.length - 2 * b.bore.length)) throw new RangeError('GXT n_point (' + np + ')')
    const contours = b.contours.map(c => {
      if (c.p.length < 2 || !c.p.every(valid)) throw new RangeError('GXT p')
      const g = +(c.abs - b.peak).toFixed(2)
      if (!Number.isFinite(g) || g < -99.99 || g > 0) throw new RangeError('GXT gain (' + g + ')')
      return { ...c, g }
    })
    // 注释保留完整名称和原电平口径，不占用定宽的 beam_id，也不增加格式外字段。
    const { seq, antName, name, peak, ctype, refDb, pol, gainOffset, pathLoss } = b
    const source = { format: 'satsim.gxt.v1', satName: b.satName, epoch: b.epoch, antName, seq, name, peak, ctype, refDb, pol, gainOffset, pathLoss }
    return serializeBlock({ source, satName, adm, lon: b.lon, emiRcp, polarDisc, reason, contours, beamId,
      bore: b.bore.map(([x, y]) => [x, y, 0]), digits: 4 }, true, i === 0, diagrams.length)
  }).join('\r\n')
}
