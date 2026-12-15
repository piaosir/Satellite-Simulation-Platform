// Engineering workbook presentation. All readings come from the report snapshot;
// this module lays them out without recalculating or borrowing reference values.
const { splitColumns, segmentRank, excelRowLabel, excelSegmentTitle } = require('./reportBudget')
const { wrapCount, cellText } = require('./reportAutofit')
const { buildCompactReport, effectiveSlaValue } = require('./reportCompact')
const { FAMILIES, fmtScaled, pickColumn } = require('../../packages/core/utils/adaptiveUnits')

const INK = 'FF0000FF', PURPLE = 'FF000080', RULE = 'FF000000'
// Primary visual reference: the supplied 1.xlsm / Link_result sheet. Keep its
// compact label-unit-link matrix, blue 22pt title and underlined section labels;
// external company examples inform content structure, not a replacement theme.
const MATRIX_WIDTHS = { parameter: 27, unit: 13, link: 8.75 }
const MAX_LINKS = 8
const MAX_COLUMNS = MAX_LINKS + 2
const MATRIX_HEADER_END = 7

// A、B 固定为参数和量纲。总览每组最多四条链路，给长读数和站名多留一点空间。
function matrixColumns(ws, count, { parameter, link } = MATRIX_WIDTHS) {
  ws.columns = [{ width: parameter }, { width: MATRIX_WIDTHS.unit },
    ...Array.from({ length: count - 2 }, () => ({ width: link }))]
  ws._referenceLast = count
  ws._referenceFrame = true
}
const REF_FONT = '宋体', REF_HEADING = '仿宋_GB2312', REF_ROW_HEIGHT = 12.95
const THIN = { style: 'thin', color: { argb: RULE } }
const plain = (v) => v && v.richText ? v.richText.map((r) => r.text).join('') : String(v == null ? '' : v)
const NUMBER = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/

const dimensionText = unit => unit && !/^\(.*\)$/.test(unit) ? '(' + unit + ')' : unit

// Word/PDF 的摘要和容量表把量纲附在参数名末尾。Excel 只拆末尾的量纲，
// 保留 C/(N+I)、（含 ISL）等参数名中的括号，不改动共享快照。
function metricColumns(label, unit) {
  const suffix = /(?:\s+\(([^()]+)\)|（([^（）]+)）)\s*$/.exec(label)
  if (!suffix) return [label, dimensionText(unit)]
  return [label.slice(0, suffix.index), dimensionText(unit || suffix[1] || suffix[2])]
}

function capacityMatrixParts(cap, heading) {
  return splitColumns(cap, MAX_LINKS).map(part => ({
    head: [part.head[0], heading, ...part.head.slice(1)],
    rows: part.rows.map(([label, ...values]) => [...metricColumns(label), ...values]),
    rawRows: part.rawRows?.map(row => [null, null, ...row.slice(1)]),
    align: ['left', 'center']
  }))
}

// 总览、明细沿用同一套 SLA 读数，明细按全篇选档。仅指标矩阵的 B 列是量纲，
// 日凌窗口等附表的 B 列仍为原始读数。
function slaMatrixTables(model, links) {
  if (!model.hasSla) return []
  const batch = links ? { links, scaleLinks: model.links } : {}
  const { tables } = buildCompactReport({ ...model, kind: 'sla', ...batch }, { excel: true })
  for (const table of tables) {
    if (!table.numberRow) continue
    for (const row of table.rows) row[1] = dimensionText(row[1])
  }
  return tables
}

// Retain display precision while leaving readings usable for sorting/formulas.
// Fractions, IDs with leading zeroes, unavailable markers and mixed text stay text.
function numericReading(cell, display, raw) {
  const text = display == null ? '' : String(display)
  const explicit = typeof raw === 'number' && Number.isFinite(raw)
  if (explicit || NUMBER.test(text.trim())) {
    const n = explicit ? raw : Number(text)
    if (Number.isFinite(n)) {
      cell.value = n
      const match = /^[-+−]?\d+(?:\.(\d+))?([eE][-+]?\d+)?$/.exec(text.trim())
      if (match) {
        const places = Math.min(12, (match[1] || '').length)
        const fmt = '0' + (places ? '.' + '0'.repeat(places) : '') + (match[2] ? 'E+00' : '')
        cell.numFmt = text.startsWith('+') ? '+' + fmt + ';-' + fmt + ';' + fmt : fmt
      }
      return cell
    }
  }
  cell.value = text || '—'
  return cell
}

function reportSections(model) {
  if (Array.isArray(model.sections) && model.sections.length > 1) {
    return model.sections.map((s, i) => ({ ...s, links: (model.links || []).filter((l) => l.sec === i) }))
  }
  return [{ title: '', short: '', links: model.links || [] }]
}

// The same result can arrive in Hz/kHz/MHz or dBW/dBm in adaptive mode.
// Choose one scale for the whole section before splitting it across sheets.
// Use unrounded readings and leave the per-link Word/PDF snapshot untouched.
const units = new Map(Object.entries(FAMILIES).flatMap(([family, list]) =>
  list.map(([unit, factor]) => [unit, { family, factor, base: list.find(([, f]) => f === 1)[0] }])))
const axes = [['up', 'rawUp'], ['down', 'rawDown'], ['total', 'rawTotal']]
function matrixLinks(links) {
  const groups = new Map()
  const copies = links.map((l) => ({ ...l, segments: (l.segments || []).map((seg) => ({ ...seg,
    rows: (seg.rows || []).map((r) => {
      const unit = units.get(r.unit)
      if (!r.id || r.colUnits || (!unit && r.unit !== 'dBW' && r.unit !== 'dBm')) return r
      const fields = axes.filter(([, raw]) => Number.isFinite(r[raw]))
      if (!fields.length || axes.some(([k, raw]) => !Number.isFinite(r[raw]) && ![undefined, null, '', '—', '-'].includes(r[k]))) return r
      const copy = { ...r }
      const id = JSON.stringify([seg.id, r.id, r.key, unit?.family || 'dBW'])
      if (!groups.has(id)) groups.set(id, [])
      groups.get(id).push({ row: copy, unit, fields })
      return copy
    })
  })) }))
  for (const group of groups.values()) {
    if (group.every(({ row }) => row.unit === group[0].row.unit)) continue
    const base = group[0].unit?.base || 'dBW'
    const converted = group.map(({ row, unit, fields }) => fields.map(([, raw]) =>
      unit ? row[raw] * unit.factor : row[raw] - (row.unit === 'dBm' ? 30 : 0)))
    const scale = pickColumn(converted.flat(), base, true)
    group.forEach(({ row, fields }, i) => {
      const next = scale?.unit || base
      row.label = row.label.replace('(' + row.unit + ')', '(' + next + ')')
      row.unit = next
      fields.forEach(([display, raw], j) => {
        const n = converted[i][j]
        row[raw] = scale ? scale.conv(n) : n
        row[display] = Math.abs(row[raw]) < 0.001 ? String(+row[raw].toPrecision(5)) : fmtScaled(row[raw])
      })
    })
  }
  return copies
}

// A row identity contains its block, hierarchy, occurrence and unit. Repeated
// hop labels and unlike operating conditions therefore cannot overwrite a row.
function matrixBlocks(links, lang, inputPrefix) {
  const en = lang === 'en'
  const blocks = new Map()
  const block = (key, title, rank) => {
    if (!blocks.has(key)) blocks.set(key, { title, rank, rows: [], byKey: new Map() })
    return blocks.get(key)
  }
  links.forEach((link, li) => {
    const inputSeen = new Map(), segmentSeen = new Map()
    const standards = (link.carrier && link.carrier.stds) || []
    if (standards.length) {
      const out = block('input:carrier:0', (inputPrefix || (en ? 'Inputs · ' : '输入参数 · ')) + (en ? 'Carrier and modulation' : '载波与调制'), -3)
      add(out, '$carrier-standard', en ? 'Standard' : '标准', '', li, standards.join(' / '), null)
    }
    for (const b of link.inputs || []) {
      const base = b.key || b.title || 'input'
      const occ = inputSeen.get(base) || 0; inputSeen.set(base, occ + 1)
      const inputTitle = (b.title || '').replace(/^(上行|下行)\s*·\s*/, '$1').replace(/^(Uplink|Downlink)\s*·\s*/i, '$1 ')
      const out = block('input:' + base + ':' + occ, (inputPrefix || (en ? 'Inputs · ' : '输入参数 · ')) + inputTitle,
        b.key === 'sat' ? -4 : b.key === 'carrier' ? -3 : -2)
      const seen = new Map()
      for (const row of b.rows || []) {
        const baseKey = JSON.stringify([row.label, row.unit || ''])
        const index = seen.get(baseKey) || 0; seen.set(baseKey, index + 1)
        add(out, baseKey + ':' + index, row.label, row.unit, li, row.value, null)
      }
    }
    for (const seg of link.segments || []) {
      const base = seg.id || seg.key || JSON.stringify([seg.no || '', seg.title || ''])
      const occ = segmentSeen.get(base) || 0; segmentSeen.set(base, occ + 1)
      const out = block('result:' + base + ':' + occ, (en ? 'Results · ' : '计算结果 · ') + (seg.no ? '§' + seg.no + '  ' : '') + excelSegmentTitle(seg), segmentRank(seg))
      const cols = seg.cols || 1
      const heads = Array.isArray(seg.axisHeads) && seg.axisHeads.length === cols ? seg.axisHeads
        : Array.isArray(seg.heads) && seg.heads.length === cols ? seg.heads
        : cols >= 3 ? (en ? ['Uplink', 'Downlink', 'Total'] : ['上行', '下行', '合计'])
          : cols === 2 ? (en ? ['Uplink', 'Downlink'] : ['上行', '下行']) : ['']
      let parent = '', child = ''
      const seen = new Map()
      for (const row of seg.rows || []) {
        if (row.kind === 'head') { parent = row.label || ''; child = ''; continue }
        if (row.kind === 'shead') { child = row.label || ''; continue }
        const values = [row.up, row.down, row.total], nums = [row.rawUp ?? row.num, row.rawDown ?? row.numDown, row.rawTotal ?? row.numTotal]
        heads.forEach((head, vi) => {
          const title = [parent, child, excelRowLabel(seg, row, head)].filter(Boolean).join(' / ')
          const unit = row.colUnits?.[vi] ?? row.unit ?? ''
          const baseKey = JSON.stringify([parent, child, row.id || '', row.label, row.sign || '', head, unit])
          const index = seen.get(baseKey) || 0; seen.set(baseKey, index + 1)
          add(out, baseKey + ':' + index, title, unit, li, values[vi], nums[vi], ['base', 'sub', 'chk', 'kpi', 'margin'].includes(row.kind))
        })
      }
    }
  })
  function add(out, key, label, unit, li, display, raw, strong) {
    if (!out.byKey.has(key)) {
      const row = { label, unit: unit || '', values: Array(links.length).fill(null), strong: !!strong }
      out.byKey.set(key, row); out.rows.push(row)
    }
    const row = out.byKey.get(key)
    row.values[li] = { display, raw }
  }
  return [...blocks.values()].sort((a, b) => a.rank - b.rank).map(({ title, rows }) => ({ title, rows: rows.filter((row) => row.values.some((v) => v && (
    (v.display != null && String(v.display) !== '') || (typeof v.raw === 'number' && Number.isFinite(v.raw))
  ))) })).filter((b) => b.rows.length)
}

function addEngineeringMatrices(wb, model, options = {}) {
  const en = model.lang === 'en', doc = model.doc || {}, maxLinks = MAX_LINKS
  const dimension = model.t?.unit || (en ? 'Dimension' : '量纲')
  const sections = reportSections(model)
  const names = new Set(wb.worksheets.map((ws) => ws.name.toLowerCase()))
  for (const [si, section] of sections.entries()) {
    const suffix = sections.length > 1 ? ' ' + (section.short || section.title || si + 1) : ''
    const readings = model.adaptUnits ? matrixLinks(section.links) : section.links
    for (let start = 0; start < readings.length; start += maxLinks) {
      const links = readings.slice(start, start + maxLinks)
      const batch = section.links.length > maxLinks ? ' ' + (Math.floor(start / maxLinks) + 1) : ''
      let name = ((options.name || 'Link_result') + suffix + batch).replace(/[\\/?*[\]:']/g, ' ').slice(0, 31)
      const baseName = name
      for (let n = 2; names.has(name.toLowerCase()); n++) name = baseName.slice(0, 27) + '~' + n
      names.add(name.toLowerCase())
      const ws = wb.addWorksheet(name, { views: [{ showGridLines: false, state: 'frozen',
        ySplit: MATRIX_HEADER_END, topLeftCell: 'A' + (MATRIX_HEADER_END + 1) }] })
      ws.properties.tabColor = { argb: INK }
      const capacity = start !== 0 || !model.capacity?.length ? []
        : sections.length > 1 ? [model.capacity[si]] : model.capacity
      const parts = capacity.flatMap(table => capacityMatrixParts(table, dimension))
      const end = Math.max(links.length + 2, ...parts.map(t => t.head.length))
      matrixColumns(ws, end)
      const cell = (r, c, value, opts = {}) => {
        const at = ws.getCell(r, c); at.value = value == null || value === '' ? null : value
        at.font = { name: opts.head ? REF_HEADING : REF_FONT, size: opts.size || 10, bold: !!opts.bold, color: { argb: opts.color || RULE } }
        at.alignment = { horizontal: c === 1 ? 'left' : c === 2 ? 'center' : 'right', vertical: 'middle', wrapText: false }
        return at
      }
      const title = options.title || doc.title || (en ? 'Link Budget Results' : '链路预算计算结果')
      cell(3, 1, title, { head: true, size: 22, bold: true, color: INK }); ws.getRow(3).height = 37.5
      cell(4, 1, [doc.org, doc.docNo, doc.date, section.title].filter(Boolean).join('    '), { head: true, size: 14, bold: true }); ws.getRow(4).height = 28.5
      const headers = [
        [en ? 'Link No.' : '链路编号', link => '#' + link.no],
        [en ? 'Transmitter' : '发射端', link => link.txName || '—'],
        [en ? 'Receiver' : '接收端', link => link.rxName || '—']
      ]
      let r = MATRIX_HEADER_END - headers.length + 1
      for (const [label, value] of headers) {
        cell(r, 1, label, { head: true })
        for (let c = 3; c <= end; c++) {
          const link = links[c - 3]
          const at = cell(r, c, link ? value(link) : null)
          at.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
          at.border = { left: THIN, ...(c < end ? { right: THIN } : {}), ...(r === MATRIX_HEADER_END ? { bottom: THIN } : {}) }
        }
        ws.getRow(r++).height = REF_ROW_HEIGHT
      }
      ws._engineeringKeep = []
      ws._referenceHeadings = new Set()
      if (links.some((l) => l.error)) {
        cell(r, 1, en ? 'Calculation error' : '计算错误', { head: true, color: 'FFB00020' })
        links.forEach((l, i) => cell(r, i + 3, l.error || '—', { color: l.error ? 'FFB00020' : RULE })); ws.getRow(r++).height = 26
      }
      const opticalOnly = model.scheme?.orbitType === 'REGEN' && (section.regenMode || model.scheme?.regenMode) === 'laser'
      const blocks = matrixBlocks(opticalOnly ? links.map((l) => ({ ...l, carrier: null })) : links, model.lang, options.inputPrefix)
      for (const b of blocks) {
        const bandRow = r
        ws._referenceHeadings.add(r)
        const heading = cell(r, 1, b.title.replace(/^(?:输入参数|计算结果|Inputs|Results)\s*[·:]\s*/, ''), { head: true, bold: true, size: 12, color: PURPLE })
        heading.font = { ...heading.font, underline: true }
        // The original repeats units in column B at the opening, not at every
        // group. Later headings can flow naturally over the empty header cells.
        if (b === blocks[0]) cell(r, 2, dimension, { head: true, bold: true, size: 12, color: PURPLE }).font.underline = true
        for (let c = 1; c <= end; c++) ws.getCell(r, c).border = { bottom: THIN }
        ws.getRow(r++).height = 17.25
        for (const row of b.rows) {
          cell(r, 1, row.label); cell(r, 2, dimensionText(row.unit))
          row.values.forEach((v, i) => {
            const at = cell(r, i + 3, '')
            numericReading(at, v && v.display, v && v.raw)
          })
          for (let c = 3; c <= end; c++) ws.getCell(r, c).border = { left: THIN, ...(c < end ? { right: THIN } : {}) }
          ws.getRow(r++).height = REF_ROW_HEIGHT
        }
        for (let c = 1; c <= end; c++) ws.getCell(r - 1, c).border = { ...ws.getCell(r - 1, c).border, bottom: THIN }
        ws._engineeringKeep.push([bandRow, bandRow + Math.min(2, b.rows.length)])
      }
      for (const table of slaMatrixTables(model, links)) r = appendReferenceTable(ws, r, table, end)
      for (const part of parts) r = appendReferenceTable(ws, r, {
        ...part, title: model.t?.capacity || (en ? 'Capacity' : '容量汇总')
      }, end)
      if (r > MATRIX_HEADER_END + 4) ws._engineeringKeep.push([r - 3, r - 1])
      options.matrixFigures?.(wb, ws, links, model, r, end)
      ws._engineeringMatrix = true
    }
  }
}

// Excel ignores manual row breaks while "fit to pages" is enabled. On sheets
// needing keep-together groups, use an equivalent width-derived print scale and
// paginate the actual row heights. This changes printing only, never cell data.
function paginateEngineeringSheet(ws, options = {}) {
  const setup = ws.pageSetup
  const landscapeA3 = setup.paperSize === 8
  const portrait = setup.orientation === 'portrait'
  const widthPt = landscapeA3 ? 1190.55 : portrait ? 595.28 : 841.89
  const heightPt = landscapeA3 ? 841.89 : portrait ? 841.89 : 595.28
  const margins = setup.margins
  const availableWidth = widthPt - 72 * (margins.left + margins.right)
  const columnCount = Math.max(1, ws._referenceLast || 0, ws.actualColumnCount || ws.columnCount || 1)
  let contentWidth = 0
  // Excel uses the workbook's default font for character widths. A 7 px
  // digit clips the last resource column when printed with the Song theme.
  const digit = ws._referenceFrame ? 8 : 7
  for (let col = 1; col <= columnCount; col++) contentWidth += ((ws.getColumn(col).width || 8.43) * digit + 5) * 0.75
  let scale = Math.max(10, Math.min(options.maxScale || 100, Math.floor(availableWidth / Math.max(1, contentWidth) * 100)))
  const usable = heightPt - 72 * (margins.top + margins.bottom) - 16
  const headerEnd = setup.printTitlesRow ? Number(String(setup.printTitlesRow).split(':').pop()) || 0 : 0
  const height = (r) => ws.getRow(r).height || ws.properties.defaultRowHeight || 15
  const sum = (start, end) => { let total = 0; for (let row = start; row <= end; row++) total += height(row); return total }
  const headerHeight = sum(1, headerEnd)
  setup.fitToPage = false
  setup.scale = scale
  const capacity = usable / (scale / 100)
  const keep = (ws._engineeringKeep || [])
    .filter(([start, end]) => start > headerEnd && end >= start)
    .map((range) => [...range]).sort((a, b) => a[0] - b[0])
  const merged = []
  for (const range of keep) {
    const previous = merged[merged.length - 1]
    if (previous && previous[1] >= range[0]) previous[1] = Math.max(previous[1], range[1])
    else merged.push(range)
  }
  const byStart = new Map(merged.map(([start, end]) => [start, end]))
  let used = headerHeight
  for (let row = headerEnd + 1; row <= ws.rowCount;) {
    let end = byStart.get(row) || row
    // Very long custom tables can exceed one page. Keep their first rows and
    // allow the remainder to flow rather than forcing an impossible page.
    if (sum(row, end) > capacity - headerHeight) end = Math.min(end, row + 2)
    const groupHeight = sum(row, end)
    if (used + groupHeight > capacity && used > headerHeight) {
      ws.getRow(row - 1).addPageBreak()
      used = headerHeight
    }
    used += groupHeight
    row = end + 1
  }
}

function addSlaEngineeringMatrices(wb, model) {
  const en = model.lang === 'en'
  const links = (model.links || []).map((link) => {
    const blocks = new Map()
    for (const row of (link.sla && link.sla.rows) || []) {
      const group = row.group || row.groupLabel || 'SLA'
      if (!blocks.has(group)) blocks.set(group, { key: group, title: row.groupLabel || group, rows: [] })
      const label = row.label + (row.sub ? ' ' + row.sub : '')
      blocks.get(group).rows.push({ label, unit: row.unit, value: effectiveSlaValue(row) })
    }
    return { ...link, inputs: [...blocks.values()], segments: [] }
  })
  addEngineeringMatrices(wb, { ...model, links }, { name: 'SLA_result', title: en ? 'SLA Engineering Results' : 'SLA 工程指标结果', inputPrefix: 'SLA · ', keepCompact: false })
}

// Three-line engineering tables already carry their structural rules. Preserve
// their captions/first readings, and keep compact tables on one printed page.
// This also covers older detail writers without changing their data or cells.
function engineeringPrintGroups(ws, headerEnd) {
  const groups = []
  const populated = (row) => ws.getRow(row).values.some((v) => plain(v).trim())
  for (let row = headerEnd + 1; row <= ws.rowCount; row++) {
    const cell = ws.getCell(row, 1), border = cell.border || {}
    if (cell.isMerged && cell.font?.underline && cell.font?.size >= 12 && plain(cell.value).trim()) {
      let end = row, following = 0
      while (end < ws.rowCount && following < 2) { end++; if (populated(end)) following++ }
      groups.push([row, end])
    }
    if (border.top?.style !== 'medium' || border.bottom?.style !== 'thin') continue
    let end = row
    while (end < ws.rowCount && ws.getCell(end, 1).border?.bottom?.style !== 'medium') {
      if (end > row && ws.getCell(end, 1).border?.top?.style === 'medium') { end--; break }
      end++
    }
    let start = row
    // At most three merged preceding rows: section, caption and optional note.
    for (let n = 0; n < 3 && start > headerEnd + 1; n++) {
      const previous = ws.getCell(start - 1, 1)
      if (!previous.isMerged || !plain(previous.value).trim()) break
      start--
    }
    groups.push([start, end - row <= 10 ? end : Math.min(end, row + 2)])
    if (end - row > 10) groups.push([Math.max(row + 1, end - 2), end])
  }
  return groups
}

// 保持紧凑列宽。按宋体全角/半角宽度和英文整词换行估计所需的行高。
function referenceLines(value, size, width) {
  const available = Math.max(3, width - .6)
  const unitsPerLine = available * 7 / (size * .67)
  const lines = value.split('\n').reduce((sum, part) => {
    const units = [...part].reduce((n, c) => n + (/[\u2e80-\uffff]/.test(c) ? 2 : 1), 0)
    return sum + Math.max(1, Math.ceil(units / unitsPerLine))
  }, 0)
  return Math.max(lines, wrapCount(value, size, available))
}

function fitReferenceRows(ws, first = 3) {
  const last = ws.columns.length
  const fullWidth = ws.columns.reduce((sum, col) => sum + col.width, 0)
  ws.eachRow(row => {
    const n = row.number
    if (n < first) return
    const heading = n < first + 2 || ws._referenceHeadings?.has(n)
    const at = row.getCell(1)
    // 开篇的单位格必须保留。其余长标题可借用同行的空格。
    const span = heading && (at.isMerged || row.getCell(2).value == null)
    let height = row.height || REF_ROW_HEIGHT
    row.eachCell(cell => {
      if (cell.type === 1 || cell.value == null) return
      const width = cell.isMerged || span ? fullWidth : ws.getColumn(cell.col).width
      const size = cell.font?.size || (first === 1 ? 11 : 10)
      const value = cellText(cell)
      const number = typeof cell.value === 'number'
      const unit = (ws._engineeringMatrix && cell.col === 2 && /^\(.+\)$/.test(value)) ||
        (first === 1 && cell.col === 3)
      const shortCode = cell.col > 1 && !ws._referenceTableHeads?.has(n) &&
        value.length <= width + 1 && /^[\x20-\x7e]+$/.test(value)
      if (number || (unit && value.length <= 11) || shortCode) {
        // 部分查看器不执行缩小适应。按显示串预留数字宽度，保留原值与小数位。
        if (number && /^0(?:\.0+)?$/.test(cell.numFmt)) {
          const fit = Math.max(7, Math.floor((width * 8 - 6) * 3 / value.length) / 2)
          if (fit < size) cell.font = { ...cell.font, size: fit }
        }
        cell.alignment = { ...cell.alignment, shrinkToFit: true, wrapText: false }
        return
      }
      const count = referenceLines(value, size, width)
      if (count > 1) {
        if (span && !cell.isMerged) ws.mergeCells(n, 1, n, last)
        cell.alignment = { ...cell.alignment, vertical: 'middle', wrapText: true }
        height = Math.max(height, count * size * 1.4 + (heading ? 4 : 1))
      }
    })
    row.height = Math.min(409, height)
  })
}

// 总览、Link_result 和独立 SLA 使用同样的表头。编号始终取自对应批次的全局链路编号。
function writeReferenceHeader(ws, r, head, numberRow, style = {}) {
  ws._referenceTableHeads ||= new Set()
  const rule = style.rule || THIN
  for (const values of numberRow ? [numberRow, head] : [head]) {
    ws._referenceTableHeads.add(r)
    values.forEach((label, i) => {
      const cell = ws.getCell(r, i + 1)
      // 长路径在箭头处折行，避免站名末尾的编号单独占一行。
      const longPath = numberRow && values === head && i >= 2 && referenceLines(label, 10, ws.getColumn(i + 1).width) > 2
      cell.value = longPath ? label.replace(' → ', '\n→\n') : label === '' ? null : label
      cell.font = { name: REF_FONT, size: 10, bold: true, color: { argb: style.color || RULE } }
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
      cell.border = { top: rule, bottom: rule, ...(i && (i > 1 || values !== numberRow) ? { left: rule } : {}) }
    })
    ws.getRow(r++).height = style.height || REF_ROW_HEIGHT
  }
  return r
}

function appendReferenceTable(ws, start, table, last) {
  if (!table.head?.length || !table.rows?.length) return start
  const put = (r, c, value, head = false, raw) => {
    const cell = ws.getCell(r, c)
    if (value === null || value === undefined || value === '') cell.value = null
    else numericReading(cell, value, raw)
    cell.font = { name: head ? REF_HEADING : REF_FONT, size: head ? 12 : 10, bold: !!head, color: { argb: head ? PURPLE : RULE }, ...(head ? { underline: true } : {}) }
    cell.alignment = { horizontal: c === 1 ? 'left' : table.align?.[c - 1] || 'right', vertical: 'middle', wrapText: false }
    return cell
  }
  let r = start
  ws._referenceHeadings ||= new Set()
  ws._referenceHeadings.add(r)
  put(r, 1, table.title || '', true); ws.getRow(r++).height = 17.25
  r = writeReferenceHeader(ws, r, table.head, table.numberRow)
  const header = r - 1
  table.rows.forEach((values, ri) => {
    const group = !!table.groupRows?.[ri]
    if (group) {
      const next = table.groupRows.findIndex((flag, index) => index > ri && flag)
      const count = (next < 0 ? table.rows.length : next) - ri
      ws._engineeringKeep = [...(ws._engineeringKeep || []), [r, r + (count <= 10 ? count - 1 : 2)]]
    }
    values.forEach((value, ci) => {
      const cell = put(r, ci + 1, value, false, table.rawRows?.[ri]?.[ci])
      if (group) cell.font = { name: REF_HEADING, size: 10, bold: true, underline: true, color: { argb: RULE } }
      cell.border = ci ? { left: THIN, ...(ci < table.head.length - 1 ? { right: THIN } : {}) } : {}
    })
    ws.getRow(r++).height = REF_ROW_HEIGHT
  })
  for (let c = 1; c <= Math.min(last, table.head.length); c++) ws.getCell(r - 1, c).border = { ...ws.getCell(r - 1, c).border, bottom: THIN }
  ws._engineeringKeep = [...(ws._engineeringKeep || []), [start, table.rows.length <= 24 ? r - 1 : Math.min(r - 1, header + 2)]]
  return r
}

function addCompactReferenceSheet(wb, model) {
  const compact = buildCompactReport(model, { excel: true })
  const sla = model.kind === 'sla'
  const ncol = Math.max(3, ...compact.tables.map((table) => table.head.length))
  const ws = wb.addWorksheet(sla ? 'SLA_result' : 'Capacity_result', { views: [{ showGridLines: false }] })
  ws.columns = sla ? [{ width: MATRIX_WIDTHS.parameter }, { width: MATRIX_WIDTHS.unit },
    ...Array.from({ length: ncol - 2 }, () => ({ width: 12 }))]
    : [{ width: MATRIX_WIDTHS.parameter }, ...Array.from({ length: ncol - 1 }, () => ({ width: 12 }))]
  ws._referenceFrame = true; ws._referenceLast = ncol; ws._compactReport = true
  ws.getCell(3, 1).value = compact.title
  ws.getCell(3, 1).font = { name: REF_HEADING, size: 22, bold: true, color: { argb: INK } }
  ws.getCell(3, 1).alignment = { horizontal: 'left', vertical: 'middle' }
  ws.getRow(3).height = 37.5
  // A single context line replaces covers, duplicated scope tables and notes.
  ws.getCell(4, 1).value = compact.meta.map((m) => m.label + ': ' + m.value).join('    ')
  ws.getCell(4, 1).font = { name: REF_HEADING, size: 10, color: { argb: RULE } }
  ws.getRow(4).height = 20
  if (!sla) {
    // The title and identifiers can span unused header cells; only a genuinely
    // long heading is merged so it remains inside the compact print area.
    ws.mergeCells(3, 1, 3, ncol); ws.mergeCells(4, 1, 4, ncol)
    ws.getCell(3, 1).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
    ws.getCell(4, 1).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
    const titleUnits = [...String(ws.getCell(3, 1).value)].reduce((n, c) => n + (/[\u2e80-\uffff]/.test(c) ? 2 : 1), 0)
    if (titleUnits > 56) ws.getRow(3).height = 52
    if (String(ws.getCell(4, 1).value).length > 120) ws.getRow(4).height = 28
  }
  let r = 5
  for (const table of compact.tables) r = appendReferenceTable(ws, r, table, ncol)
  for (const note of compact.notes || []) {
    ws.mergeCells(r, 1, r, ncol); ws.getCell(r, 1).value = note
    ws.getCell(r, 1).font = { name: REF_FONT, size: 10, color: { argb: RULE } }
    ws.getCell(r, 1).alignment = { vertical: 'middle', wrapText: true }; ws.getRow(r++).height = REF_ROW_HEIGHT
  }
  return ws
}

// Apply the measured Link_result defaults, without the older global autofit
// which raised every body row from 12.95pt to 18–30pt and changed the fonts.
function finishEngineeringWorkbook(wb, model) {
  wb.worksheets.forEach((ws) => {
    const last = ws._referenceLast || Math.max(1, ws.actualColumnCount || ws.columnCount || 1)
    ws.properties.defaultRowHeight = REF_ROW_HEIGHT
    ws.getRow(1).height = REF_ROW_HEIGHT; ws.getRow(2).height = REF_ROW_HEIGHT
    fitReferenceRows(ws)
    ws.eachRow((row) => row.eachCell((cell) => { if (cell.type !== 1 && !cell.fill) cell.fill = { type: 'pattern', pattern: 'none' } }))
    const logo = require('./reportLogoImage').fitLogo((model.doc || {}).logo, 140, 46)
    if (logo) {
      ws.getRow(1).height = Math.max(REF_ROW_HEIGHT, logo.height * .75 + 4)
      ws.getRow(2).height = 4
    }
    ws.pageSetup = { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
      horizontalCentered: true,
      ...(ws._engineeringMatrix ? { printTitlesRow: '1:' + MATRIX_HEADER_END } : {}),
      printArea: 'A1:' + ws.getColumn(last).letter + ws.rowCount,
      margins: { left: .748031496062992, right: .748031496062992, top: .669291338582677, bottom: .708661417322835, header: .511811023622047, footer: .511811023622047 } }
    // A brief normally fits one page, and uses a second only when required.
    // Full engineering matrices flow continuously instead of keeping every
    // short section as a page-sized block.
    ws.headerFooter = { oddFooter: '&R&P / &N' }
    let maxScale = 100
    if (ws._compactReport) {
      const totalHeight = Array.from({ length: ws.rowCount }, (_, i) => ws.getRow(i + 1).height || REF_ROW_HEIGHT).reduce((a, b) => a + b, 0)
      const usableHeight = 595.28 - 72 * (.669291338582677 + .708661417322835) - 16
      // A few wrapped English header words must not create a two-row second
      // page. A modest print-only fit preserves source fonts/columns/rows.
      if (totalHeight <= usableHeight / .9) maxScale = Math.min(100, Math.floor(usableHeight / Math.max(1, totalHeight) * 100))
    }
    paginateEngineeringSheet(ws, { maxScale })
    ws.properties.tabColor = ws.properties.tabColor || { argb: INK }
  })
  try {
    const theme = require('exceljs/lib/xlsx/xml/theme1.js')
    wb._themes = { theme1: String(theme).replace(/<a:latin typeface="(?:Calibri|Cambria)"\/>/g, '<a:latin typeface="宋体"/>').replace(/<a:ea typeface=""\/>/g, '<a:ea typeface="宋体"/>') }
  } catch (_) { /* Explicit reference fonts are already stored on every cell. */ }
}

module.exports = { numericReading, matrixBlocks, metricColumns, capacityMatrixParts, slaMatrixTables, MAX_COLUMNS, matrixColumns, fitReferenceRows, writeReferenceHeader,
  addEngineeringMatrices, addSlaEngineeringMatrices, addCompactReferenceSheet, finishEngineeringWorkbook, paginateEngineeringSheet, engineeringPrintGroups }
