// 结果显示单位自适应 — 渲染端镜像（与 packages/core/utils/adaptiveUnits.js 同档位表同规则；
// Vite ESM 吃不了那份 CJS，两边改动须同步）。
// 线性族按数值大小挑档（0.5 W → 500 mW、2457.6 kHz → 2.4576 MHz）；
// 纯功率 dBW 在整组值 <0 dBW（<1 W）时改记 dBm。只用于显示层，不碰引擎口径。
// ★ 功率档位只有 mW 与 W 两档（无 µW / kW / MW）：<1 W 记 mW、≥1 W 记 W，与 dBW→dBm 同一条门限。
//
// ★ 换不换档由功能区「单位」档决定（shared/lbUnitMode.js，出厂【锁定】＝一律用引擎基准单位）：
//   pickColumn / fmtQty 的 adaptive 参数不传即跟随该档，显式传 true 表示这一路与显示档无关、
//   永远自适应——只有自动命名走这条（名字是数据，不该随一个显示开关被改写）。

import { isUnitAdaptive } from './lbUnitMode.js'

// 本次调用是否换档：不传 adaptive 跟随功能区「单位」档，显式布尔值就按它
const on = (adaptive) => (adaptive === undefined ? isUnitAdaptive() : !!adaptive)

const FAMILIES = {
  bitRate: [['bit/s', 1], ['kbit/s', 1e3], ['Mbit/s', 1e6], ['Gbit/s', 1e9]],
  baud: [['Bd', 1], ['kBd', 1e3], ['MBd', 1e6], ['GBd', 1e9]],
  Hz: [['Hz', 1], ['kHz', 1e3], ['MHz', 1e6], ['GHz', 1e9]],
  bps: [['bps', 1], ['kbps', 1e3], ['Mbps', 1e6], ['Gbps', 1e9]],
  sps: [['sps', 1], ['ksps', 1e3], ['Msps', 1e6], ['Gsps', 1e9]],
  cps: [['cps', 1], ['kcps', 1e3], ['Mcps', 1e6], ['Gcps', 1e9]],
  W: [['mW', 1e-3], ['W', 1]]
}
const UNIT_INDEX = {}
for (const fam of Object.keys(FAMILIES)) {
  for (const [u, f] of FAMILIES[fam]) UNIT_INDEX[u] = { fam, f }
}

// 按最大绝对值挑档位（尾数落在 [1,1000)）；单位不认识 / 无须换档返回 null
export function pickUnit(maxAbs, unit) {
  const info = UNIT_INDEX[unit]
  if (!info || !isFinite(maxAbs) || maxAbs <= 0) return null
  const base = maxAbs * info.f
  const steps = FAMILIES[info.fam]
  let chosen = steps[0]
  for (const s of steps) { if (base / s[1] >= 1) chosen = s }
  if (chosen[0] === unit) return null
  return { unit: chosen[0], factor: info.f / chosen[1] }
}

// 换档后的数值格式：最多 4 位小数并去尾零
export function fmtScaled(n) {
  return isFinite(n) ? String(parseFloat(n.toFixed(4))) : String(n)
}

// fmtQty 的「值与单位分开」版：给【可编辑】的格子用。
// fmtQty 把单位拼在数值后面，那对只读读数正好；可编辑的格子却必须把单位摆进单独一列，
// 且要知道换了几倍档 —— 否则用户在自适应档下按「2.048 Mbps」输入，存下去的却被当成 kbps。
// 返回 { text, unit, factor }：显示值 = 基准值 × factor，回存时除回去即可。
// ★ 只管线性族（kHz/kbps/ksps/W 一类）；dBW→dBm 那种偏移换算不在此列，一律 factor=1 原样返回。
export function fmtQtyParts(v, unit, adaptive) {
  const n = parseFloat(v)
  if (!isFinite(n)) return { text: '', unit: unit || '', factor: 1 }
  const p = on(adaptive) ? pickUnit(Math.abs(n), unit) : null
  if (!p) return { text: fmtScaled(n), unit: unit || '', factor: 1 }
  return { text: fmtScaled(n * p.factor), unit: p.unit, factor: p.factor }
}

// 同族线性单位换算 + dBW↔dBm（对比列把第二条链路换算到主链路单位用）；不可换返回 null
export function convertUnit(v, from, to) {
  if (!isFinite(v)) return null
  if (from === to) return v
  if (from === 'dBW' && to === 'dBm') return v + 30
  if (from === 'dBm' && to === 'dBW') return v - 30
  const aliases = { bps: 'bit/s', kbps: 'kbit/s', Mbps: 'Mbit/s', Gbps: 'Gbit/s', sps: 'Bd', ksps: 'kBd', Msps: 'MBd', Gsps: 'GBd' }
  const a = UNIT_INDEX[aliases[from] || from]
  const b = UNIT_INDEX[aliases[to] || to]
  if (!a || !b || a.fam !== b.fam) return null
  return v * a.f / b.f
}

// 一组同量纲数值（结果列一整列）共选一个显示单位；dBW 仅全组 <0 才转 dBm。
// 返回 { unit, conv } 或 null（保持原单位——「单位」档锁定时恒走这一路）
export function pickColumn(vals, unit, adaptive) {
  if (!on(adaptive)) return null
  const nums = (vals || []).filter((n) => isFinite(n))
  if (!nums.length) return null
  if (unit === 'dBW') {
    if (Math.max(...nums) < 0) return { unit: 'dBm', conv: (v) => v + 30 }
    return null
  }
  const p = pickUnit(Math.max(...nums.map(Math.abs)), unit)
  return p ? { unit: p.unit, conv: (v) => v * p.factor } : null
}

// 单值「数值 + 单位」直出（KPI 卡片用）：非数值原样带单位返回。
// 「单位」档锁定（或显式 adaptive=false）时数值原样、单位原样。
export function fmtQty(v, unit, adaptive) {
  const n = parseFloat(v)
  if (!isFinite(n)) return (v === undefined || v === null || v === '' ? '—' : String(v)) + (unit ? ' ' + unit : '')
  if (!on(adaptive)) return String(v) + (unit ? ' ' + unit : '')
  if (unit === 'dBW' && n < 0) return fmtScaled(n + 30) + ' dBm'
  const p = pickUnit(Math.abs(n), unit)
  return p ? fmtScaled(n * p.factor) + ' ' + p.unit : String(v) + (unit ? ' ' + unit : '')
}
