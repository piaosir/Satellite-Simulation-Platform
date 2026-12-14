// 显示档只参与墙钟读写。地区存 IANA 名，启动时同步初始化规则，恢复存档无需等地图加载。
import { ensureRules, zoneIndex, zoneOffset } from '../viz/geo/tzRules.js'

const rules = ensureRules()
export const TZ_REGIONS = Object.freeze([...rules.zones].sort())
export const isRegion = mode => zoneIndex(mode) >= 0
// 可选固定偏移的整点范围（真实存在的时区跨度：UTC−12 ~ UTC+14）
export const TZ_HOUR_MIN = -12
export const TZ_HOUR_MAX = 14

export function isFixedTz(mode) { return Number.isInteger(mode) && mode >= TZ_HOUR_MIN * 60 && mode <= TZ_HOUR_MAX * 60 }

// 存档 / 旧值 → 规范档位。'beijing'（NGSO 老档）折成固定 +8；越界或无法解释时退回 def。
export function normTzMode(v, def = 'local') {
  if (v === 'utc' || v === 'local' || isRegion(v)) return v
  if (v === 'beijing') return 480
  const n = Number(v)
  if ((typeof v === 'number' || (typeof v === 'string' && /^[-+]?\d+$/.test(v))) && isFixedTz(n)) return n || 'utc'
  return def
}

// 档位在某一时刻的偏移(分钟)。本机档必须【按该时刻】取：夏令时区里 7 月与 1 月差一小时，
// 拿 Date.now() 的偏移去格式化半年前的时刻会整体偏 1 h。
export function tzOffMin(mode, ms) {
  if (mode === 'utc') return 0
  if (Number.isFinite(mode)) return mode
  const t = Number.isFinite(ms) ? ms : Date.now()
  if (isRegion(mode)) return zoneOffset(zoneIndex(mode), t, true)
  return -new Date(t).getTimezoneOffset()
}

// 偏移(分钟) → 角标：0→'UTC'、480→'UTC+8'、−330→'UTC−5:30'（负号用 U+2212，与平台读数一致）
export function tzOffLabel(min) {
  const m = Math.round(Number(min) || 0)
  if (!m) return 'UTC'
  const a = Math.abs(m)
  return 'UTC' + (m < 0 ? '−' : '+') + Math.floor(a / 60) + (a % 60 ? ':' + String(a % 60).padStart(2, '0') : '')
}

// 档位角标（本机档＝该时刻的实际偏移，故半时区/夏令时都能如实标出）
export function tzTag(mode, ms) { return tzOffLabel(tzOffMin(mode, ms)) }

// 平移到「该档位的墙钟落在 UTC 字段上」的 Date：读它的 getUTC* 即得该档位的年月日时分秒。
// ★ 这是本文件的核心技巧 —— 一条路径同时覆盖 UTC / 本机 / 任意固定偏移，不再分支。
export function tzDate(ms, mode) { return new Date(ms + tzOffMin(mode, ms) * 60000) }

export function tzParts(ms, mode) {
  const d = tzDate(ms, mode)
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), ms: d.getUTCMilliseconds() }
}


// 从同一份规则取显式历史段和延伸段的所有可能偏移，供反解和稳定的候选列表共用。
const zoneOffsets = rules.segs.map(({ off, dst, tz }) => {
  const set = new Set(off)
  off.forEach((v, i) => set.add(v - dst[i]))
  if (tz) { set.add(tz.std.utoff / 60); set.add(tz.dst.utoff / 60) }
  return [...set]
})
export const TZ_OFFSETS = Object.freeze([...new Set([
  ...Array.from({ length: TZ_HOUR_MAX - TZ_HOUR_MIN + 1 }, (_, i) => (i + TZ_HOUR_MIN) * 60),
  ...zoneOffsets.flat().filter(isFixedTz)
])].sort((a, b) => a - b))

export const shortOffset = m => m ? tzOffLabel(m).slice(3) : '0'
export function parseOffset(text) {
  const v = String(text).trim().replace(/^UTC/i, '').replace('−', '-')
  if (/^utc$/i.test(String(text).trim()) || v === '0') return 0
  const m = /^([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(v)
  if (!m || +m[3] >= 60) return null
  const n = (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + Number(m[3] || 0))
  return isFixedTz(n) ? n || 0 : null
}

// 按每个候选偏移反推 UTC，再正算核对。无解为跳时，多解为回拨，不能由 Date 代选。
// 本机取墙钟附近的系统偏移，覆盖半小时切换和整日改历。
export function wallCandidates(mode, Y, Mo, D, h = 0, mi = 0, s = 0, ms = 0) {
  const d = new Date(0)
  d.setUTCFullYear(+Y, Mo - 1, +D)
  d.setUTCHours(+h, +mi, +s, +ms)
  const wall = d.getTime()
  if (!Number.isFinite(wall) || d.getUTCFullYear() !== +Y || d.getUTCMonth() + 1 !== +Mo || d.getUTCDate() !== +D) return []
  const offsets = mode === 'local'
    ? new Set([-36,-12,0,12,36].map(hr => tzOffMin(mode, wall + hr * 3600000)))
    : zoneOffsets[zoneIndex(mode)] || [tzOffMin(mode, wall)]
  return [...offsets].map(off => wall - off * 60000)
    .filter(t => t + tzOffMin(mode, t) * 60000 === wall).sort((a, b) => a - b)
}
export function tzToMs(mode, ...parts) {
  const times = wallCandidates(mode, ...parts)
  return times.length === 1 ? times[0] : NaN
}

// 日历轴允许日期溢出，跳时日取当地首个存在的刻度。
export function dayStart(mode, y, mo, day) {
  const d = new Date(Date.UTC(y, mo - 1, day))
  for (let i = 0; i <= 1440; i++, d.setUTCMinutes(d.getUTCMinutes()+1)) {
    const [t] = wallCandidates(mode, d.getUTCFullYear(), d.getUTCMonth()+1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes())
    if (Number.isFinite(t)) return t
  }
  return NaN
}

export function tzOptions(ms) {
  const out = [
    { value: 'local', label: '本机', tag: tzOffLabel(tzOffMin('local', ms)), fixed: false },
    { value: 'utc', label: 'UTC', tag: '', fixed: false }
  ]
  for (const h of TZ_OFFSETS) {
    if (!h) continue
    out.push({ value: h, label: tzOffLabel(h), tag: '', fixed: true })
  }
  return out
}
