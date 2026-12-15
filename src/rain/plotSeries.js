import { compact } from './plotScale.js'

// 同图至多三条同量纲曲线。大气分项来自单站传播结果，不能相加代替总大气衰减。
const groups = [
  ['overview', '综合对比', 'Overview', ['rainAtten', 'totalAtten', 'dnd']],
  ['atmosphere', '衰减分项', 'Components', ['gasAtten', 'cloudAtten', 'scintillation']],
  ['gas', '气体吸收', 'Gas absorption', ['gasAtten', 'oxygenAtten', 'waterAtten']],
  ['sky', '天空噪温', 'Sky noise', ['skyTemp', 'clearSky', 'rainNoiseTemp']],
  ['down', '下行劣化', 'Downlink', ['dnd', 'gtDegradation', 'totalAtten']]
]

const labels = {
  rainAtten: ['降雨衰减', 'Rain'], totalAtten: ['总大气衰减', 'Total attenuation'],
  dnd: ['下行总劣化', 'Downlink loss'], gtDegradation: ['G/T 劣化', 'G/T loss'],
  scintillation: ['闪烁', 'Scintillation'], gasAtten: ['气体吸收', 'Gas'],
  oxygenAtten: ['氧气吸收', 'Oxygen'], waterAtten: ['水汽吸收', 'Water vapour'],
  cloudAtten: ['云雾衰减', 'Cloud and fog'], skyTemp: ['天空噪温', 'Sky noise'],
  clearSky: ['晴空噪温', 'Clear sky'], rainNoiseTemp: ['云雨噪温增量', 'Cloud + rain ΔT'],
  unavailPct: ['超越概率', 'Exceedance'], downtimeYear: ['年不可用时间', 'Annual outage'],
  worstMonthAvail: ['最坏月可用度', 'Worst month'], downtimeWorstMonth: ['最坏月不可用时间', 'Monthly outage'],
  annualAvailability: ['全时段可用度', 'Overall availability'], elevation: ['等效仰角', 'Equivalent elevation']
}

export function plotGroups(down, lang) {
  return groups.filter(([key]) => down || key !== 'down').map(([key, zh, en, keys]) => ({
    key, label: lang(zh, en), keys: keys.filter(k => down || (k !== 'dnd' && k !== 'rainNoiseTemp'))
  }))
}

export function plotFields(fields, lang, ngso) {
  const defs = [...fields.main,
    ['clearSky', '晴空天空噪声温度', 'Clear-sky noise temperature', 'K', 3],
    ['rainNoiseTemp', '云雾与降雨噪声温度增量', 'Cloud and rain noise temperature increment', 'K', 3],
    ['unavailPct', ngso ? '可见期超越概率' : '年超越概率', ngso ? 'Exceedance while visible' : 'Annual exceedance probability', '%', 9],
    ['annualAvailability', '全时段系统可用度', 'Overall system availability', '%', 9],
    ['elevation', '总大气衰减等效仰角', 'Equivalent elevation for total attenuation', '°', 4]
  ]
  return Object.fromEntries(defs.filter(([key]) => labels[key]).map(([key, zh, en, unit, digits]) => [
    key, { key, label: lang(...labels[key]), title: lang(zh, en), unit, digits,
      tail: ['rainAtten', 'totalAtten', 'dnd', 'gtDegradation', 'skyTemp', 'rainNoiseTemp'].includes(key) }
  ]))
}

// 停时随量级换算，差值始终用原始小时数相减。百分数差值按百分点显示。
export function reading(field, v, delta = false) {
  if (!Number.isFinite(v)) return '—'
  let s
  if (field.unit === 'h') {
    const hours = Math.abs(v)
    const [factor, unit] = hours >= 1 ? [1, 'h'] : hours >= 1 / 60 ? [60, 'min'] : [3600, 's']
    s = (v * factor).toFixed(2) + ' ' + unit
  } else if (field.unit === '%' || field.axis) s = compact(v, field.digits)
  else s = v.toFixed(field.digits)
  if (parseFloat(s) === 0) return s.replace(/^-/, '')
  return delta && v > 0 ? '+' + s : s
}

export function summarize(points, fields, baseline, probe) {
  return fields.map(field => {
    const value = p => field.axis ? p?.x : p?.values[field.key]
    const initial = value(baseline)
    let a, b, minX, maxX
    if (probe) {
      a = value(probe)
      if (Number.isFinite(initial) && Number.isFinite(a)) b = a - initial
    } else {
      for (const p of points) {
        const v = value(p)
        if (!Number.isFinite(v)) continue
        if (a == null || v < a) { a = v; minX = p.x }
        if (b == null || v > b) { b = v; maxX = p.x }
      }
    }
    return { ...field, initial: reading(field, initial), a: reading(field, a), b: reading(field, b, !!probe), minX, maxX }
  })
}

// CSV 的第一列为横坐标，活动图组优先，其他指标按原始精度随表导出。
export function sweepCsv(points, axis, fields, tailLabel) {
  const headers = [axis, ...fields].map(f => '"' + (f.title + ' (' + f.unit + ')').replaceAll('"', '""') + '"')
  const rows = [headers.concat(tailLabel).join(',')]
  for (const p of points) {
    const numbers = [p.x, ...fields.map(f => p.values[f.key])].map(v => Number.isFinite(v) ? v : '')
    rows.push(numbers.concat(p.extrapolated ? 1 : 0).join(','))
  }
  return '\uFEFF' + rows.join('\r\n') + '\r\n'
}
