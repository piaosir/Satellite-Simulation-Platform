import { applyRowSla } from './lbSla.js'
import { applyRowCap } from './lbCapacity.js'

// 站址和方向图的来源要随配置保存，行 id、计算列等临时字段不保存。
const sourceKeys = new Set(['_geoAuto', '_siteAltitude', '_rxSiteAltitude', '_grdOrigin'])

// GSO、NGSO、再生式共用。嵌套值可能是 Vue Proxy，不能直接交给 IPC，
// 也不能让工作区、配置列表与「打开时」历史版本共享可变对象。
export function snapshotBudgetRow(row) {
  const out = {}
  for (const key of Object.keys(row)) {
    if (key.startsWith('_') && !sourceKeys.has(key)) continue
    const value = row[key]
    if (key === 'sla') applyRowSla(out, value)
    else if (key === 'cap') applyRowCap(out, value)
    else out[key] = value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value
  }
  return out
}
