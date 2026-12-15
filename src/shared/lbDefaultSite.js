// 补值只作用于空格。历史配置里未记录来源的显式数值按手动输入处理。
// 已指定坐标但参数留空时，计算内核直接在该站址查询，禁止补零。
// 站址组：发 / 收两侧各一组（键名三窗一致；再生式发信站表只有发侧、收信站表只有收侧，调用方按表传 sides）
export const TX_SITE = Object.freeze({ lon: 'longitude', lat: 'latitude', rain: 'rainRate', alt: 'altitude' })
export const RX_SITE = Object.freeze({ lon: 'rxLongitude', lat: 'rxLatitude', rain: 'rxRainRate', alt: 'rxAltitude' })
export const BOTH_SITES = Object.freeze([TX_SITE, RX_SITE])

const blank = (v) => v == null || String(v).trim() === ''
const num = (v) => (!blank(v) && Number.isFinite(Number(v)) ? Number(v) : null)

// 默认站址的取值 → 存值字符串（与 fillGeoRow 写格的写法一致：String(数值)）；取不到为 null
function geoStr(geo, which) {
  const v = geo ? num(geo[which]) : null
  return v == null ? null : String(v)
}
const sideOfKey = (key, sides) => (sides || BOTH_SITES).find((s) => s.rain === key || s.alt === key) || null
const whichOf = (s, key) => (key === s.rain ? 'rainRate' : 'altitude')

// 这一侧是否按默认站址入算：经纬度两格都留空（引擎此时两项都取 DEFAULT_SITE）
export function siteDefaulted(row, side) {
  return !!row && blank(row[side.lon]) && blank(row[side.lat])
}

// 某格留空时实际入算的值：仅「该侧经纬度都留空 + 该格留空」时返回默认站址的 ITU 取值（字符串），其余 null（= 原口径）。
// 表格灰字占位与组参补值共用这一处。
export function defaultSiteValue(row, key, geo, sides) {
  const s = sideOfKey(key, sides)
  if (!s || !row || !blank(row[key]) || !siteDefaulted(row, s)) return null
  return geoStr(geo, whichOf(s, key))
}

// 行 → 入算行：补上默认站址的 R0.01% / 海拔后的浅拷贝；没有可补的格就原样返回同一个对象（入参逐位不变）
export function withDefaultSite(row, geo, sides) {
  if (!row || !geo) return row
  let out = null
  for (const s of (sides || BOTH_SITES)) {
    for (const key of [s.rain, s.alt]) {
      const v = defaultSiteValue(row, key, geo, [s])
      if (v == null) continue
      if (!out) out = { ...row }
      out[key] = v
    }
  }
  return out || row
}

// 出厂行：站址写着默认站址的经纬度时，把 R0.01% / 海拔按默认站址的取值写进去（取不到的那项保持原值）。就地改、返回同一行。
export function seedDefaultSite(row, geo, sides) {
  if (!row || !geo) return row
  const at = (v, d) => num(v) != null && num(v) === num(d)
  for (const s of (sides || BOTH_SITES)) {
    if (!(s.lat in row) && !(s.lon in row)) continue
    if (!at(row[s.lat], geo.lat) || !at(row[s.lon], geo.lon)) continue
    const r = geoStr(geo, 'rainRate'), a = geoStr(geo, 'altitude')
    writeAuto(row, s.rain, r)
    writeAuto(row, s.alt, a)
  }
  return row
}

// 「没动过的出厂行」判据用：v 是否正是 seedDefaultSite 给 key 写进去的那个值
export function isDefaultSiteSeed(key, v, geo, sides) {
  const s = sideOfKey(key, sides)
  if (!s) return false
  const g = geoStr(geo, whichOf(s, key))
  return g != null && String(v == null ? '' : v).trim() === g
}

// IPC 取值 → geo（{ lat, lon, rainRate, altitude }）；取不到 / 未激活（{ locked:true }）一律 null
export async function loadDefaultSiteGeo(api) {
  try {
    const lb = api && api.linkBudget
    if (!lb || typeof lb.defaultSiteGeo !== 'function') return null
    const g = await lb.defaultSiteGeo()
    if (!g || g.locked || num(g.lat) == null || num(g.lon) == null) return null
    return { lat: num(g.lat), lon: num(g.lon), rainRate: num(g.rainRate), altitude: num(g.altitude) }
  } catch (e) {
    return null
  }
}

// Persist the last automatic value. Immutable replacements keep undo snapshots
// and rows cloned by the grid independent. A manual edit detaches just that cell.
const pendingGeo = new WeakMap()
const heightTag = key => key === 'rxAltitude' ? '_rxSiteAltitude' : '_siteAltitude'

// 航点高度随对应站址更新。按侧保存，允许手工改成与自动值相同的数字。
export function importSiteHeight(row, key, metres) {
  if (!Number.isFinite(metres)) return
  manualGeoValue(row, key)
  row[heightTag(key)] = row[key] = String(metres / 1000)
}

export function manualGeoValue(row, key) {
  pendingGeo.get(row)?.delete(key)
  if (key === 'altitude' || key === 'rxAltitude') delete row[heightTag(key)]
  if (row._geoAuto?.[key] == null) return
  const auto = { ...row._geoAuto }
  delete auto[key]
  if (Object.keys(auto).length) row._geoAuto = auto
  else delete row._geoAuto
}

function writeAuto(row, key, value) {
  if (value == null || !blank(row[key])) return
  row[key] = value
  row._geoAuto = { ...row._geoAuto, [key]: value }
}

// 只等待仍然对应当前单元格的查询，先前站址的慢响应不参与本轮计算。
export async function waitForStationGeo(rows) {
  const jobs = new Set()
  for (const row of rows) {
    const cells = pendingGeo.get(row)
    if (cells) for (const job of cells.values()) jobs.add(job)
  }
  await Promise.all(jobs)
}

export async function fillStationGeo(api, row, lonK, latK, rainK, elevK, skip) {
  const keys = []
  if (!pendingGeo.has(row)) pendingGeo.set(row, new Map())
  const pending = pendingGeo.get(row)
  for (const key of [rainK, elevK]) {
    if (!key) continue   // 日凌只取海拔
    const wasAuto = row._geoAuto?.[key] != null && row[key] === row._geoAuto[key]
    pending.delete(key)
    if (skip?.has(key)) continue
    const imported = key === elevK && row[heightTag(key)] != null && row[key] === row[heightTag(key)]
    manualGeoValue(row, key)
    // Remove stale data before IPC so immediate calculations use the new site.
    if (wasAuto || imported) row[key] = ''
    if (blank(row[key])) keys.push(key)
  }
  const lat = num(row[latK]), lon = num(row[lonK])
  if (!keys.length || lat == null || lon == null || !api?.linkBudget?.geoFill) return
  // 失败仍保持留空，交给计算内核按当前坐标查图。不得把错误值记为自动值。
  let request
  try { request = Promise.resolve(api.linkBudget.geoFill(lat, lon)).catch(() => null) } catch { return }
  for (const key of keys) pending.set(key, request)
  const geo = await request
  const current = geo && !geo.locked && num(row[latK]) === lat && num(row[lonK]) === lon
  // A manual value typed while waiting for IPC (including zero) wins.
  for (const key of keys) {
    if (pending.get(key) !== request) continue
    pending.delete(key)
    if (current) writeAuto(row, key, geoStr(geo, key === rainK ? 'rainRate' : 'altitude'))
  }
}
