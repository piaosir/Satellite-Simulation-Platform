// 日凌预报 —— 扁平字段 schema + 全局量的默认 / 规范化 / 引擎入参组装（纯逻辑，不碰 DOM）。
// 站表供通用表格组件 StationGrid 驱动，字段键与其消费口径一致：
//   { key, label, unit?, type, options?, city?, def?, ro?, group? }
//   city:true → 名称列自带「选址」入口，与工具栏共用 SitePicker
//   ro:true   → 计算列：值走 extraValues 映射，不写回行、不进撤销与存档
//
// 全局量（一份配置一颗星、一个年份、一套判据）不进表，由窗口持有：
//   卫星（定轨轨位 / 星历）· 年份 · 分点多选 · 判据（恶化门限 dB / 纯几何 / 业务中断）
// ★ 太阳亮温不再是入参：引擎按野边山回归谱和批次内的逐日 F10.7 算出来。
//   引擎侧的 solarTemp 覆盖仍在（第三方口径对齐用），界面不给入口，buildSpec 也不产这个键。
// 引擎入参在 buildSpec 里组装 —— 出 IPC 的一律是纯数据（Vue Proxy 过不了结构化克隆）。

import { numStrict } from '../shared/num.js'
import { inRange } from '../shared/lbValidate.js'
import { byLang } from '../shared/i18n/lang.js'

// 频段默认（freq = 典型下行频率 GHz，日凌影响接收链路；sysTemp = 典型系统噪温 K，仅作未填时的兜底）。
// ★ 这是引擎 BAND_PARAMS 的 ESM 镜像，两处改动须同步 —— packages/core/test/sunParams.test.mjs
//   用 createRequire 读引擎那张表逐键比对，漏同步立刻红。
// 引擎表里还有 ExtKu（与 Ku 只差 5 K），本表不列：两档并存只是徒增一列选项，引擎侧保留不动。
export const BAND_DEFAULTS = {
  C: { freq: 3.95, sysTemp: 65 },
  Ku: { freq: 12.50, sysTemp: 150 },
  Ka: { freq: 19.45, sysTemp: 270 },
  Q: { freq: 40.00, sysTemp: 450 }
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
  diameter: { key: 'diameter', label: '口径', unit: 'm', type: 'num', min: 0, minEx: true, def: '2.4', group: 'ant' },
  beamwidthDeg: {
    key: 'beamwidthDeg', label: '3 dB 波束宽', unit: '°', type: 'num', min: 0, minEx: true, max: 180, def: '', group: 'ant',
    title: '实测半功率全宽，缺省 70λ/D'
  },
  mainBeamEfficiency: {
    key: 'mainBeamEfficiency', label: '主瓣效率', type: 'num', min: 0, minEx: true, max: 1, def: '1', group: 'ant',
    title: '主瓣功率占总辐射功率的比例，范围 (0, 1]'
  },
  sysTemp: {
    key: 'sysTemp', label: '接收系统噪声温度', unit: 'K', type: 'num', min: 0, minEx: true, def: '', group: 'rx',
    title: '晴空系统噪温，参考面由噪温参考面列指定。缺省 C 65 / Ku 150 / Ka 270 / Q 450 K'
  },
  noiseReference: {
    key: 'noiseReference', label: '噪温参考面', type: 'select', group: 'rx', def: 'receiver',
    options: [{ value: 'receiver', label: '接收机输入端' }, { value: 'antenna', label: '天线端' }]
  },
  feederLossDb: {
    key: 'feederLossDb', label: '接收馈线损耗', unit: 'dB', type: 'num', min: 0, def: '0', group: 'rx',
    title: '仅在接收机输入端对太阳温升计入馈线损耗'
  },
  propagationLossDb: {
    key: 'propagationLossDb', label: '传播损耗', unit: 'dB', type: 'num', min: 0, def: '0', group: 'rx',
    title: '太阳信号的大气衰减，不含自由空间损耗'
  },
  marginDb: { key: 'marginDb', label: '晴空余量', unit: 'dB', type: 'num', min: 0, minEx: true, def: '', group: 'rx' },
  noiseShare: {
    key: 'noiseShare', label: '下行噪声占比', type: 'num', min: 0, minEx: true, max: 1, def: '1', group: 'rx',
    title: '下行热噪声占端到端总噪声与干扰的比例，范围 (0, 1]'
  }
}

// 两层表头的列组（与雨衰页 / 链路表同一套分区语言）
export const GRID_GROUPS = [
  { key: 'site', label: '站址', kind: 'station' },
  { key: 'ant', label: '天线' },
  { key: 'rx', label: '接收' },
  { key: 'res', label: '计算结果' }
]

const INPUT_FIELDS = Object.values(F)

// 计算结果列（ro:true）。季列只在该季被选时出现 —— 故字段集是随 seasons 变的 computed。
const RES_COMMON = [
  { key: 'satAz', label: '方位', unit: '°', type: 'num', def: '', result: true, ro: true, group: 'res', digits: 2 },
  { key: 'satEl', label: '仰角', unit: '°', type: 'num', def: '', result: true, ro: true, group: 'res', digits: 2 },
  { key: 'thresholdAngle', label: '门限角', unit: '°', type: 'num', def: '', result: true, ro: true, group: 'res', digits: 3 }
]
const RES_SEASON = {
  vernal: [
    { key: 'vDays', label: '春分·天数', title: 'UTC', type: 'num', def: '', result: true, ro: true, group: 'res', digits: 0 },
    { key: 'vMax', label: '春分·单次最长', unit: 'min', type: 'num', def: '', result: true, ro: true, group: 'res', digits: 1 }
  ],
  autumnal: [
    { key: 'aDays', label: '秋分·天数', title: 'UTC', type: 'num', def: '', result: true, ro: true, group: 'res', digits: 0 },
    { key: 'aMax', label: '秋分·单次最长', unit: 'min', type: 'num', def: '', result: true, ro: true, group: 'res', digits: 1 }
  ]
}

export function sunFields(seasons, mode = 'degradation') {
  const res = RES_COMMON.slice()
  for (const s of normSeasons(seasons)) res.push(...RES_SEASON[s])
  // StationGrid 的列头 title 读取 tip 属性。
  return INPUT_FIELDS.filter(f => mode === 'service' || !['marginDb', 'noiseShare'].includes(f.key)).concat(res)
    .map(f => f.title ? { ...f, tip: f.title } : f)
}

// 全部结果列键与小数位（回填时按 key 取）
const ALL_RES = RES_COMMON.concat(RES_SEASON.vernal, RES_SEASON.autumnal)
export const RESULT_KEYS = ALL_RES.map((f) => f.key)
export const RESULT_DIGITS = Object.fromEntries(ALL_RES.map((f) => [f.key, f.digits == null ? 2 : f.digits]))
// 站表的存档输入列
export const INPUT_KEYS = INPUT_FIELDS.map((f) => f.key)

// 默认行（结果列是计算列，不进行数据）
export function defaultRow() {
  const o = {}
  for (const f of INPUT_FIELDS) o[f.key] = f.def
  return o
}

const isBlank = (v) => v == null || String(v).trim() === ''
const DEFAULTS = Object.fromEntries(INPUT_FIELDS.map((f) => [f.key, f.def]))

/**
 * 行对象 → 实际入算的行：留空列按该列 def 回退；频率 / T_sys 留空按【该行频段】的典型值回退。
 * 表里的灰字占位随频段走，导出参数也使用回退后的实际计算值。
 */
export function effectiveRow(row) {
  const o = { ...(row || {}) }
  for (const k of INPUT_KEYS) if (isBlank(o[k])) o[k] = DEFAULTS[k]
  if (isBlank(o.altitude)) o.altitude = '0'   // 未指定海拔且地形不可用时沿用原计算缺省值
  const bd = bandOf(o.band)
  if (isBlank(row && row.frequency)) o.frequency = String(bd.freq)
  if (isBlank(row && row.sysTemp)) o.sysTemp = String(bd.sysTemp)
  return o
}

/**
 * 行 + 全局量 → 引擎入参（纯数据，structuredClone 安全）。
 * globals：{ satSource:'slot'|'ephemeris', slotLon, orbit, year, seasons, criterion:{mode,degDb} }
 * ★ 给了 orbit 就走星历档、satLon 让位；两者都不给由引擎报错，不在这里编数。
 * ★ 不产 solarTemp 键：太阳亮温由引擎按 F10.7 自己算。
 */
export function buildSpec(row, globals) {
  const g = globals || {}
  const e = effectiveRow(row)
  // 进 IPC 前拒绝部分解析，也避免 JSON 将 NaN / Infinity 降为 null 后误用缺省值。
  const labels = { degThreshold: '恶化门限', year: '年份', satLon: '轨位', criterion: '判据' }
  const invalid = key => { throw new RangeError(byLang((F[key]?.label || labels[key] || key) + '无效', 'Invalid parameter · ' + key)) }
  const check = (v, key, valid) => {
    const x = numStrict(v)
    if (!Number.isFinite(x) || (valid && !valid(x))) invalid(key)
    return x
  }
  const field = key => check(e[key], key, x => inRange(F[key], x))
  const c = g.criterion || {}
  if (!BAND_KEYS.includes(e.band)) invalid('band')
  if (!['receiver', 'antenna'].includes(e.noiseReference)) invalid('noiseReference')
  const mode = c.mode || 'degradation'
  if (!['geometric', 'degradation', 'service'].includes(mode)) invalid('criterion')
  const spec = {
    lat: field('latitude'),
    lon: field('longitude'),
    altitudeM: field('altitude') * 1000,
    diameter: field('diameter'),
    band: e.band,
    customFreq: field('frequency'),
    sysTemp: field('sysTemp'),
    feederLossDb: field('feederLossDb'),
    noiseReference: e.noiseReference,
    mainBeamEfficiency: field('mainBeamEfficiency'),
    propagationLossDb: field('propagationLossDb'),
    year: check(g.year, 'year', x => Number.isInteger(x) && x >= 1900 && x <= 2200),
    seasons: normSeasons(g.seasons),
    criterion: mode,
    degThreshold: mode === 'degradation' && !isBlank(c.degDb) ? check(c.degDb, 'degThreshold', x => x > 0) : 1
  }
  if (!isBlank(e.beamwidthDeg)) spec.beamwidthDeg = field('beamwidthDeg')
  if (mode === 'service') {
    spec.marginDb = field('marginDb')
    spec.noiseShare = field('noiseShare')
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
    criterion: { mode: 'degradation', degDb: '1' },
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
  const cr = (s.criterion && typeof s.criterion === 'object') ? s.criterion : {}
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
    // 老存档里的 criterion.solarTemp 直接丢（与 SSA 处理 pinOwner 同法）：太阳亮温已不是入参，
    // 留着只会让「载入 → 再序列化」的指纹带上一个再也不参与计算的键。
    criterion: {
      mode: ['geometric', 'service'].includes(cr.mode) ? cr.mode : 'degradation',
      degDb: str(cr.degDb, b.criterion.degDb)
    },
    // 结果列不入档。输入列缺的键一律空串，入算时按 effectiveRow 回退。
    stations: (rows.length ? rows : [defaultRow()]).map((r) => {
      const o = {}
      for (const k of INPUT_KEYS) o[k] = str(r && r[k] != null ? r[k] : '')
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
