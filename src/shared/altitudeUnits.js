import { numStrict } from './num.js'

// 未标单位的旧预算场景以米保存站高。只转换站高和相应的自动取值快照，保留空格与数值类型。
export function stateInKm(state) {
  if (!state || typeof state !== 'object' || state.altitudeUnit === 'km') return state
  function convert(value, key) {
    if (Array.isArray(value)) return value.map(v => convert(v))
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, convert(v, k)]))
    }
    if ((key === 'altitude' || key === 'rxAltitude' || key === '_siteAltitude' || key === '_rxSiteAltitude') &&
        (typeof value === 'number' || (typeof value === 'string' && value.trim())) && Number.isFinite(+value)) {
      return typeof value === 'string' ? String(+value / 1000) : value / 1000
    }
    return value
  }
  return { ...convert(state), altitudeUnit: 'km' }
}

// 旧版表头显式标米时才转换，无单位的输入与当前表格一致。
export const metreHeader = label => /(?:[(（\[]\s*(?:m|米)\s*[)）\]]|^altM)\s*$/i.test(String(label))
export function kmToMetres(value) {
  const km = numStrict(value)
  return km != null && Number.isFinite(km * 1000) ? km * 1000 : null
}

export function stationPasteRows(grid) {
  const header = grid[0] || []
  const height = h => /(?:海拔(?:高度)?|高度|altitude|height above mean sea level|height)\s*[(（\[]|^altM$/i.test(String(h).trim())
  if (grid.length > 1 && header.some(height)) {
    grid.shift()
    header.forEach((h, i) => {
      if (height(h) && metreHeader(h)) {
        for (const row of grid) if (row[i] != null && String(row[i]).trim() && Number.isFinite(+row[i])) row[i] = String(+row[i] / 1000)
      }
    })
  }
  return grid
}
