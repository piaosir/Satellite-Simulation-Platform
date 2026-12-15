// 独立日凌预报按站心夹角定窗，波束宽由下行频率和口径估算。
// 站表、配置与批量导入共用这份字段定义。旧配置的射电参数和手填波束宽不再入算。

import { numStrict } from '../shared/num.js'
import { inRange } from '../shared/lbValidate.js'
import { byLang } from '../shared/i18n/lang.js'

// 频段典型下行频率（GHz），与引擎 BAND_PARAMS 的 freq 保持一致。
export const BAND_DEFAULTS = {
  C: { freq: 3.95 },
  Ku: { freq: 12.50 },
  Ka: { freq: 19.45 },
  Q: { freq: 40.00 }
}
export const BAND_KEYS = ['C', 'Ku', 'Ka', 'Q']
export const bandOf = (k) => BAND_DEFAULTS[k] || BAND_DEFAULTS.Ku

export const SEASONS = ['vernal', 'autumnal']
export const SEASON_CN = { vernal: '春分', autumnal: '秋分' }
// 取星来源标签（Word 参数表 / Excel 表题 / 读数行共用；第三档留给将来的外部星历文件）
export const SAT_SOURCE_LABEL = { slot: '定轨', ephemeris: '星历', ephemFile: '星历文件' }

// 分点多选归一：保持 春分 → 秋分 的固定顺序，非法值剔除。
// ★ 空数组被拒（回落两季）：一个分点都不选算不出任何东西，界面上也点不到那一步（最后一枚不响应）。
export function normSeasons(v) {
  const want = Array.isArray(v) ? v : []
  const out = SEASONS.filter((s) => want.includes(s))
  return out.length ? out : SEASONS.slice()
}

// ── 站表字段字典 ──────────────────────────────────────────────────────────
const F = {
  stationName: { key: 'stationName', label: '地球站', resourceKind: 'station', type: 'text', def: '北京', city: true, group: 'site' },
  longitude: { key: 'longitude', label: '经度', unit: '°E', type: 'num', min: -180, max: 180, def: '116.4074', group: 'site' },
  latitude: { key: 'latitude', label: '纬度', unit: '°N', type: 'num', min: -90, max: 90, def: '39.9042', group: 'site' },
  altitude: { key: 'altitude', label: '海拔高度', unit: 'km', type: 'num', min: -1, max: 100, def: '', auto: 'elev', group: 'site' },
  band: { key: 'band', label: '频段', type: 'select', options: BAND_KEYS, def: 'Ku', group: 'ant' },
  frequency: {
    key: 'frequency', label: '频率', unit: 'GHz', type: 'num', min: 0, minEx: true, def: '', group: 'ant',
    title: '接收频率（日凌影响接收链路）。留空按频段典型下行值：C 3.95 / Ku 12.5 / Ka 19.45 / Q 40 GHz'
  },
  diameter: {
    key: 'diameter', label: '口径', unit: 'm', type: 'num', min: 0, minEx: true, def: '2.4', group: 'ant'
  }
}

// 两层表头的列组（与雨衰页 / 链路表同一套分区语言）
export const GRID_GROUPS = [
  { key: 'site', label: '站址', kind: 'station' },
  { key: 'ant', label: '天线' }
]

const INPUT_FIELDS = Object.values(F)
export const INPUT_KEYS = INPUT_FIELDS.map((f) => f.key)

export function sunFields() {
  return INPUT_FIELDS.map(f => ({ ...f, tip: f.title }))
}

export function defaultRow() {
  const o = {}
  for (const f of INPUT_FIELDS) o[f.key] = f.def
  return o
}

const isBlank = (v) => v == null || String(v).trim() === ''
const DEFAULTS = Object.fromEntries(INPUT_FIELDS.map((f) => [f.key, f.def]))

// 换地球站时只替换空值、出厂值或上次选址带入的口径，保留用户另填的值。
export function applySiteDiameter(row, _kind, site) {
  const d = numStrict(site.diaM)
  if (!(d > 0 && d <= 1000)) return
  if (isBlank(row.diameter) || row.diameter === F.diameter.def || row.diameter === row._siteDiameter) {
    row._siteDiameter = row.diameter = String(d)
  }
}

/**
 * 留空列回退到字段默认值，频率留空时使用所选频段的典型下行频率。
 * 表里的灰字占位随频段走，导出参数也使用回退后的实际计算值。
 */
export function effectiveRow(row) {
  const o = {}
  for (const k of INPUT_KEYS) o[k] = isBlank(row?.[k]) ? DEFAULTS[k] : row[k]
  if (isBlank(o.altitude)) o.altitude = '0'
  if (isBlank(o.frequency)) o.frequency = String(bandOf(o.band).freq)
  return o
}

/**
 * 行 + 全局量 → 引擎入参（纯数据，structuredClone 安全）。
 * globals：{ satSource:'slot'|'ephemeris', slotLon, orbit, year, seasons }
 */
export function buildSpec(row, globals) {
  const g = globals || {}
  const e = effectiveRow(row)
  // 进 IPC 前拒绝部分解析，也避免 JSON 将 NaN / Infinity 降为 null 后误用缺省值。
  const labels = { year: '年份', satLon: '轨位' }
  const invalid = key => {
    const error = new RangeError(byLang((F[key]?.label || labels[key] || key) + '无效', 'Invalid parameter · ' + key))
    error.field = key
    throw error
  }
  const check = (v, key, valid) => {
    const x = numStrict(v)
    if (!Number.isFinite(x) || (valid && !valid(x))) invalid(key)
    return x
  }
  const field = key => check(e[key], key, x => inRange(F[key], x))
  if (!BAND_KEYS.includes(e.band)) invalid('band')
  const spec = {
    lat: field('latitude'),
    lon: field('longitude'),
    altitudeM: field('altitude') * 1000,
    diameter: field('diameter'),
    band: e.band,
    customFreq: field('frequency'),
    year: check(g.year, 'year', x => Number.isInteger(x) && x >= 1900 && x <= 2200),
    seasons: normSeasons(g.seasons),
    criterion: 'geometric',
    includeRadio: false
  }
  if (g.satSource === 'ephemeris' && g.orbit) {
    spec.orbit = JSON.parse(JSON.stringify(g.orbit, (key, value) => {
      if (typeof value === 'number' && !Number.isFinite(value)) invalid('orbit.' + key)
      return value
    }))
  } else {
    spec.satLon = check(g.slotLon, 'satLon', x => inRange(F.longitude, x))
  }
  return spec
}

/**
 * 分点时刻的近似（Meeus Ch.27 的 JDE0 均值式，不含 Table 27.C 的周期修正 —— 误差 < 0.02 天）。
 * 只给读数行的「距分点 n 天」用；真正定窗的分点由引擎按完整式算，两者不共用。
 */
export function equinoxApproxMs(year, season) {
  const Y = (Number(year) - 2000) / 1000
  if (!Number.isFinite(Y)) return NaN
  const jde = season === 'vernal'
    ? 2451623.80984 + 365242.37404 * Y + 0.05169 * Y * Y - 0.00411 * Y * Y * Y - 0.00057 * Y * Y * Y * Y
    : 2451810.21715 + 365242.01767 * Y - 0.11575 * Y * Y + 0.00337 * Y * Y * Y + 0.00078 * Y * Y * Y * Y
  return (jde - 2440587.5) * 86400e3
}

// ── 卫星别名 ──────────────────────────────────────────────────────────────
// CelesTrak 把中星编目成 ZHONGXING-6C / ZHONGXING-10R（少数叫 CHINASAT 9B / CHINASAT 16 (SJ-13)），
// 而 satPresets 里全是 CHINASAT n。搜「中星 6C」「CHINASAT 6C」「ZHONGXING-6C」都要命中同一条，
// 预设与池记录规范化名相同也要合并（池记录优先）—— 靠下面这张表与两个规范化函数。
export const SAT_ALIASES = [
  { zh: '中星', en: ['CHINASAT', 'ZHONGXING'] },
  { zh: '亚太', en: ['APSTAR'] },
  { zh: '亚洲卫星', en: ['ASIASAT'] },
  { zh: '天通', en: ['TIANTONG'] }
]

/** 规范化名：大写、去括注、ZHONGXING- → CHINASAT、折叠分隔符为单空格 */
export function normSatName(s) {
  let t = String(s == null ? '' : s).toUpperCase()
  t = t.replace(/[（(][^）)]*[）)]/g, ' ')            // 去括注：CHINASAT 16 (SJ-13) → CHINASAT 16
  t = t.replace(/ZHONGXING[-\s_]*/g, 'CHINASAT ')
  t = t.replace(/[\s\-_]+/g, ' ').trim()
  return t
}
/** 紧凑名（连空格也去掉）：用于「中星6C」这类不带空格的查询 */
export const tightName = (s) => normSatName(s).replace(/\s+/g, '')

/** 查询词扩展：中英互通（中星/CHINASAT/ZHONGXING 等价，亚太/APSTAR 同理） */
export function expandQuery(q) {
  const raw = String(q == null ? '' : q).trim()
  if (!raw) return []
  const up = raw.toUpperCase()
  const out = new Set([up])
  for (const a of SAT_ALIASES) {
    const all = [a.zh, ...a.en]
    for (const k of all) {
      const K = k.toUpperCase()
      if (up.includes(K)) for (const t of all) out.add(up.split(K).join(t.toUpperCase()))
    }
  }
  return [...out]
}

/** 一条候选是否命中查询：名称 / 别名 / 预设名 / NORAD / 组标签，中英别名互通、紧凑名兜底 */
export function matchSat(rec, q) {
  const qs = expandQuery(q)
  if (!qs.length || !rec) return false
  const hay = [rec.name, rec.altName, rec.presetName, rec.noradId, rec.groupLabel]
    .filter((x) => x != null && x !== '').map(String)
  if (!hay.length) return false
  const tight = hay.map(tightName)
  for (const x of qs) {
    const xu = x.toUpperCase()
    if (hay.some((h) => h.toUpperCase().includes(xu))) return true
    const xt = tightName(x)
    if (xt && tight.some((h) => h.includes(xt))) return true
  }
  return false
}

// ── 配置 state ────────────────────────────────────────────────────────────
export const ORBIT_TYPE = 'SUN'
// 星历内嵌配置的字节上限：OMM / elements 都远小于此；超了只存引用（本期不会出现，见任务书 §12）
export const ORBIT_INLINE_MAX = 4096

export function blankState() {
  return {
    orbitType: ORBIT_TYPE,
    altitudeUnit: 'km',
    name: '',
    sat: { name: 'CHINASAT 6C', noradId: '', source: 'slot', slotLon: '130.5', orbit: null, epoch: '', inclDeg: null, groupLabel: '' },
    year: String(new Date().getFullYear()),
    seasons: SEASONS.slice(),
    stations: [defaultRow()]
  }
}

const str = (v, d = '') => (v == null ? d : String(v))

/**
 * 任意来源的 state → 规范化 state（幂等：normState(normState(x)) 与 normState(x) 逐键相同）。
 * 载入旧配置、恢复工作状态、存盘前都走它，于是「序列化 → 载入 → 再序列化」指纹必然相等。
 */
export function normState(st) {
  const s = (st && typeof st === 'object') ? st : {}
  const b = blankState()
  const sat = (s.sat && typeof s.sat === 'object') ? s.sat : {}
  // orbit 原样保留（含将来的 { type, ref } 引用形状，不解析）；只做纯数据化
  let orbit = null
  if (sat.orbit && typeof sat.orbit === 'object') {
    try { orbit = JSON.parse(JSON.stringify(sat.orbit)) } catch { orbit = null }
  }
  const source = (sat.source === 'ephemeris' && orbit) ? 'ephemeris' : 'slot'
  const rows = Array.isArray(s.stations) ? s.stations : []
  return {
    orbitType: ORBIT_TYPE,
    altitudeUnit: 'km',
    name: str(s.name),
    sat: {
      name: str(sat.name, b.sat.name),
      noradId: str(sat.noradId),
      source,
      slotLon: str(sat.slotLon, b.sat.slotLon),
      orbit,
      epoch: str(sat.epoch),
      inclDeg: Number.isFinite(Number(sat.inclDeg)) && sat.inclDeg !== null && sat.inclDeg !== '' ? Number(sat.inclDeg) : null,
      groupLabel: str(sat.groupLabel)
    },
    year: str(s.year, b.year),
    seasons: normSeasons(s.seasons),
    // 只读当前站表列，忽略旧配置的判据及天线、接收系统附加参数。
    stations: (rows.length ? rows : [defaultRow()]).map((r) => {
      const o = {}
      for (const k of INPUT_KEYS) o[k] = str(r && r[k] != null ? r[k] : '')
      if (o.diameter && o.diameter === r?._siteDiameter) o._siteDiameter = o.diameter
      // 保存来源，换站时刷新地形或航点高度，保留手填值（包括零）。
      if (!isBlank(o.altitude)) {
        if (o.altitude === r?._siteAltitude) o._siteAltitude = o.altitude
        // 旧日凌表的初始行和新导入行都写死为 '0'。保留原值，换站时再查地形。
        else if (o.altitude === r?._geoAuto?.altitude || (s.altitudeUnit == null && r?.altitude === '0')) {
          o._geoAuto = { altitude: o.altitude }
        }
      }
      return o
    })
  }
}
