// Customer-facing SLA and capacity briefs. This is a projection of the report
// snapshot, not a second calculation or a source of service promises.
const has = (v) => v !== null && v !== undefined && String(v).trim() !== ''
const S = (v) => has(v) ? String(v) : '—'
const list = (v) => Array.isArray(v) ? v : []

function effectiveSlaValue(row) {
  // value is already resolved by slaReportBlock. Old saved snapshots may only
  // contain adopt/suggest; a real zero is an explicit value in every format.
  return S(has(row.value) ? row.value : has(row.adopt) ? row.adopt : row.suggest)
}

function slaTables(model, excel) {
  const en = model.lang === 'en', links = list(model.links), tables = []
  const records = [], byKey = new Map()
  const origin = en
    ? { adopted: 'Adopted', target: 'Target', estimate: 'Calculated', proposed: 'Proposed' }
    : { adopted: '采纳', target: '目标', estimate: '计算', proposed: '建议' }
  // 先统一同一条款在所有链路上的显示档。只换算带有基准单位和原值的新快照。
  const scales = new Map()
  const quantityKey = row => JSON.stringify([row.key, row.baseUnit])
  for (const link of list(model.scaleLinks || links)) for (const row of list(link.sla?.rows)) {
    if (!row.baseUnit || !Number.isFinite(row.baseValue) || !(row.factor > 0)) continue
    const key = quantityKey(row)
    if (!scales.has(key) || scales.get(key).factor > row.factor) scales.set(key, row)
  }
  links.forEach((link, li) => {
    const occurrences = new Map()
    for (const row of list(link.sla && link.sla.rows)) {
      const scale = scales.get(quantityKey(row))
      const unit = scale?.unit || row.unit || ''
      // Excel 同一指标的一行可以并列各链路的生效值，保留分组、子项、单位和重复项。
      const qualifier = excel ? row.group || row.groupLabel : row.valueKind
      const base = JSON.stringify([row.key || '', row.label || '', row.sub || '', unit, qualifier || ''])
      const occurrence = occurrences.get(base) || 0
      occurrences.set(base, occurrence + 1)
      const key = base + ':' + occurrence
      let record = byKey.get(key)
      if (!record) {
        const label = excel ? [S(row.label), row.sub].filter(has).join(' ')
          : [S(row.label), row.sub, origin[row.valueKind]].filter(has).join(' · ')
        record = { label,
          unit, group: row.groupLabel || '', values: Array(links.length).fill(null), raw: Array(links.length).fill(null) }
        byKey.set(key, record); records.push(record)
      }
      if (scale && scale.factor !== row.factor && Number.isFinite(row.baseValue)) {
        const v = row.baseValue * scale.factor
        record.raw[li] = v
        record.values[li] = String(row.valueKind === 'adopted' ? Number(v.toPrecision(15)) : Number(v.toFixed(4)) || v)
      } else {
        record.raw[li] = Number.isFinite(row.rawValue) ? row.rawValue : null
        record.values[li] = effectiveSlaValue(row)
      }
    }
  })
  // 长站名在主报告的 A4 纵向版心中仍应完整。给英文单词和站名留足列宽。
  const isLong = name => String(name || '').length > 10 || /[a-zA-Z]{8}/.test(name)
  const batchSize = links.some(l => isLong(l.txName) || isLong(l.rxName)) ? 4 : 6
  const groups = [...new Set(records.map(r => r.group))]
  records.sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group))
  for (let from = 0; from < links.length; from += batchSize) {
    const batch = links.slice(from, from + batchSize), rows = [], groupRows = [], rawRows = []
    let group = ''
    for (const r of records) {
      const values = r.values.slice(from, from + batch.length)
      if (values.every(v => v == null)) continue
      if (r.group && r.group !== group) {
        group = r.group; rows.push([group, '', ...batch.map(() => '')]); groupRows.push(true)
        rawRows.push(Array(batch.length + 2).fill(null))
      }
      rows.push([r.label, r.unit, ...values.map(S)])
      rawRows.push([null, null, ...r.raw.slice(from, from + batch.length)])
      groupRows.push(false)
    }
    if (!rows.length) continue
    const numbers = batch.map(l => '#' + S(l.no))
    const paths = batch.map(l => [l.txName, l.rxName].map(S).join(' → '))
    tables.push({
      title: en ? 'SLA metrics' : 'SLA 指标',
      ...(excel ? { numberRow: [en ? 'Link No.' : '链路编号', '', ...numbers] } : {}),
      head: [en ? 'Metric' : '指标', model.t?.unit || (en ? 'Dimension' : '量纲'), ...paths.map((path, i) => excel ? path : numbers[i] + ' ' + path)],
      rows, groupRows, rawRows,
      widths: [en ? 28 : 30, en ? 16 : 10, ...batch.map(() => (en ? 56 : 60) / batch.length)],
      align: ['left', excel ? 'center' : 'left', ...batch.map(() => 'right')]
    })
  }
  return tables
}

// 仅为所选日凌条款带出逐次窗口。主报告矩阵若只有汇总行则保留原版式。
// 起、峰、止分开取日期。相邻时刻跨日时，后两个时刻也带完整日期。
function slaSunTables(links, en) {
  const out = []
  const stamp = (date, time, ref) => has(time) ? ((date && date !== ref ? date + ' ' : '') + time) : '—'
  const fixed = (v, n) => Number.isFinite(v) ? v.toFixed(n) : '—'
  for (const link of links) {
    for (const key of ['sunOutage', 'sunService']) {
      const term = list(link.sla?.rows).find(r => r.key === key)
      if (!term) continue
      const service = key === 'sunService', rows = [], rawRows = []
      let limit
      for (const season of ['vernal', 'autumnal']) {
        const part = link[key]?.[season]
        if (!part) continue
        limit = part.model?.degThreshold ?? limit
        for (const d of list(part.rows)) {
          const duration = d.durationExactSec ?? d.durationSec
          const peak = service ? d.peakServiceDeg : d.peakCNdeg
          rows.push([
            stamp(d.date, d.startUTC), fixed(duration, 3),
            stamp(d.peakDate, d.peakUTC, d.date), stamp(d.endDate, d.endUTC, d.date),
            stamp(d.dateBJT, d.startBJT), stamp(d.peakDateBJT, d.peakBJT, d.dateBJT),
            stamp(d.endDateBJT, d.endBJT, d.dateBJT), fixed(peak, 2),
            fixed(d.f107, 2), fixed(d.solarTemp, 0), fixed(d.thresholdDeg, 3)
          ])
          rawRows.push([null, duration, null, null, null, null, null, peak, d.f107, d.solarTemp, d.thresholdDeg])
        }
      }
      if (!rows.length) continue
      out.push({
        title: ['#' + S(link.no), term.label, term.sub, Number.isFinite(limit) ? fixed(limit, 2) + ' dB' : ''].filter(has).join(' · '),
        head: en ? ['Start UTC', 's', 'Peak UTC', 'End UTC', 'Start UTC+8', 'Peak UTC+8', 'End UTC+8', 'Peak dB', 'F10.7', 'Tb K', 'θ °']
          : ['开始 UTC', '秒', '峰值 UTC', '结束 UTC', '开始 北京时', '峰值 北京时', '结束 北京时', '峰值 dB', 'F10.7', '亮温 K', '门限角 °'],
        rows, rawRows, groupRows: [],
        widths: [12, 8, 10, 10, 12, 10, 10, 7, 7, 7, 7],
        align: ['left', 'right', 'left', 'left', 'left', 'left', 'left', 'right', 'right', 'right', 'right']
      })
    }
  }
  return out
}

function capacityTables(model) {
  const en = model.lang === 'en', tables = [], assignmentRows = []
  const sections = list(model.sections)
  for (const section of sections) {
    const matrix = section.matrix || {}, head = list(matrix.head)
    // A matrix can have many resource columns; continuation blocks repeat the
    // parameter column without changing the original group/total ordering.
    for (let from = 1; from < head.length; from += 6) {
      const headers = [head[0], ...head.slice(from, from + 6)]
      tables.push({
        title: [en ? 'Resource summary' : '资源汇总', model.multi ? section.title : ''].filter(has).join(' · '),
        head: headers, rows: list(matrix.rows).map((row) => [row[0], ...row.slice(from, from + 6)]),
        rawRows: list(matrix.rawRows).map((row) => [null, ...row.slice(from, from + 6)]),
        widths: [34, ...headers.slice(1).map(() => 66 / (headers.length - 1))],
        align: ['left', ...headers.slice(1).map(() => 'right')], groupRows: []
      })
    }
    if (section.allocations?.length) {
      for (const table of section.allocations) {
        tables.push({ ...table, title: [table.title, model.multi ? section.title : ''].filter(has).join(' · ') })
      }
      continue
    }
    // 旧快照没有单载波原值，只保留已有的链路分配。
    for (const group of list(section.detail)) {
      list(group.rows).forEach((row, i) => {
        if (list(group.keyRows)[i] || (!has(row[0]) && /^(?:小计|Subtotal)$/i.test(String(row[1] || '')))) return
        assignmentRows.push([
          [row[0], row[1]].filter(has).join(' '),
          [model.multi ? section.title : '', group.name].filter(has).join(' · '),
          S(row[3])
        ])
      })
    }
  }
  if (assignmentRows.length) tables.push({
    title: en ? 'Link resource allocation' : '链路资源分配',
    head: [en ? 'Link' : '链路', en ? 'Resource group' : '资源组', en ? 'Carriers' : '载波数'],
    rows: assignmentRows, widths: [48, 36, 16], align: ['left', 'left', 'right'], groupRows: []
  })
  return tables
}

function buildCompactReport(model = {}, { excel = false } = {}) {
  const en = model.lang === 'en', sla = model.kind === 'sla', doc = model.doc || {}, calc = model.calc || {}
  const L = (zh, eng) => en ? eng : zh
  const t = model.t || {}, meta = [], notes = []
  const add = (label, value) => { if (has(value)) meta.push({ label, value: String(value) }) }
  add(t.docNo || L('编号', 'Document No.'), doc.docNo)
  add(t.org || L('编制单位', 'Organisation'), doc.org)
  add(t.date || L('日期', 'Date'), doc.date)
  add(t.satellite || L('卫星', 'Satellite'), calc.satelliteName)
  add(t.band || L('频段', 'Band'), calc.frequencyBand)
  if (sla) {
    add(t.period || L('考核周期', 'Assessment period'), model.monthly ? (t.periodMonth || L('最坏月', 'Worst month')) : (t.periodYear || L('年平均', 'Annual mean')))
    const missing = list(model.links).filter((l) => !list(l.sla && l.sla.rows).length).map((l) => '#' + S(l.no))
    if (missing.length) notes.push(L('无 SLA 指标的链路：', 'Links without SLA metrics: ') + missing.join(', '))
  } else {
    for (const row of list(model.scope)) {
      if (['列入链路', 'Links included'].includes(row[0])) add(row[0], row[1])
      if (['未列入链路', 'Links not included', '计算失败链路', 'Links failed'].includes(row[0]) && has(row[1])) notes.push(row[0] + ': ' + row[1])
    }
  }
  const tables = sla ? slaTables(model, excel) : capacityTables(model)
  if (sla && !model.scaleLinks) tables.push(...slaSunTables(list(model.links), en))
  return {
    title: doc.title || (sla ? L('服务等级指标（SLA）', 'Service level metrics (SLA)') : L('容量汇总', 'Capacity summary')),
    meta, tables, notes,
    landscape: tables.some((table) => table.head.length > 6)
  }
}

module.exports = { buildCompactReport, effectiveSlaValue, slaSunTables }
