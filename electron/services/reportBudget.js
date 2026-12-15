// Main-process handoff. Prepare this once for every format, including callers
// that hold a pre-existing waterfall. Never depend on the renderer's active tab.
const { buildDetailedSegments } = require('../../packages/core/utils/waterfallBuilder')

const order = ['performance', 'resources', 'weather', 'segments', 'availability', 'carrier', 'satellite',
  'geometry', 'propagation', 'psd', 'pfd', 'noise', 'interference', 'isl', 'rfchain', 'transponder', 'demod']
const rank = (seg) => seg.role === 'cascade' || seg.id === 'cascade' ? -1
  : order.includes(seg.id) ? order.indexOf(seg.id) : order.length
const timing = ['uplinkAvailabilityResult', 'downlinkAvailabilityResult', 'islVisibleFracResult',
  'visibleAvailability', 'visibilityPct', 'systemAvailabilityResult', 'interruptionMinutes', 'interruptionHours',
  'invisibleHours', 'visibleOutageMinutes', 'linkDelayUpResult', 'linkDelayDownResult', 'islDelayResult',
  'linkDelayResult', 'propDelayResult', 'procDelayResult', 'e2eDelayResult', 'estimatedRTT']
const priority = ['carrierTotalCN', 'islPerHopCNResult', 'thresholdCN', 'laserPrxResult', 'laserPreqResult',
  'ebnoActualResult', 'esnoActualResult', 'snrActualResult', 'carrierTotalCN0', 'carrierThresholdCN0',
  'carrierTotalCT', 'carrierThresholdCT', 'targetMargin', 'linkmargin']
const position = (r) => priority.includes(r.id) ? priority.indexOf(r.id) : priority.length

// In a linear document the same common indicators form successive tables.
// Reuse the values as-is. NGSO stores the two one-way legs on a single row.
function reportSegments(segments, lang) {
  const en = lang === 'en', readings = new Map(), out = []
  for (const s of segments) {
    if (s.id === 'segments' && s.heads?.length === 3 && s.rows.some((r) => r.colUnits)) {
      out.push({ ...s, unitHeading: en ? 'Rx / threshold dimension' : '实收 / 门限量纲',
        axisHeads: [s.heads[0], s.heads[1], en ? 'Hop margin' : '跳余量'] })
      continue
    }
    if (!['performance', 'satellite', 'geometry'].includes(s.id)) { out.push(s); continue }
    const rows = []
    for (const r of s.rows) {
      if (!timing.includes(r.id)) { rows.push(r); continue }
      if (s.cols === 2 && r.id === 'linkDelayUpResult') {
        const up = { ...r, label: en ? 'Uplink propagation delay' : '上行传播时延', down: '', rawDown: null, numDown: null }
        readings.set(r.id, up)
        readings.set('linkDelayDownResult', { ...up, id: 'linkDelayDownResult',
          label: en ? 'Downlink propagation delay' : '下行传播时延', up: r.down, rawUp: r.rawDown, num: r.numDown })
      } else if (!readings.has(r.id)) readings.set(r.id, r)
    }
    if (s.id === 'performance') rows.sort((a, b) => position(a) - position(b))
    if (rows.length) out.push({ ...s, rows })
  }
  if (readings.size) out.push({ id: 'availability', detailed: true, title: en ? 'Availability and delay' : '可用度与时延',
    cols: 1, rows: timing.map((id) => readings.get(id)).filter(Boolean) })
  return out.sort((a, b) => rank(a) - rank(b))
}

function prepareBudgetDetails(model) {
  const lang = model.lang === 'en' ? 'en' : 'zh'
  const orbitType = model.scheme?.orbitType || 'GEO'
  for (const link of model.links || []) {
    if (!link) continue
    if (link.error || !link.data) { link.segments = []; continue }
    // Old saved regeneration results sometimes omit linkType. Resolve it by
    // section, never by a rowId, a translated label or the first active mode.
    const mode = model.sections?.[link.sec]?.regenMode || model.scheme?.regenMode
    const results = orbitType === 'REGEN' && !link.data.linkType && mode
      ? { ...link.data, linkType: mode } : link.data
    try {
      const segments = buildDetailedSegments({
        results, lang, orbitType, adaptUnits: model.adaptUnits === true,
        effectiveInputs: link.effectiveInputs, mode: link.solveMode,
        txLocation: String(link.txName || ''), rxLocation: String(link.rxName || '')
      }, link.segments?.length ? link.segments : undefined)
      // Keep the original § identifiers and all rows of the cascade intact.
      link.segments = reportSegments(segments, lang)
    } catch (err) {
      throw new Error((lang === 'en' ? 'Unable to prepare budget details for link #' : '无法生成链路预算明细 #')
        + link.no + ': ' + (err.message || String(err)))
    }
  }
}

function splitColumns(table, count) {
  if (!table?.head?.length || !table.rows?.length) return []
  if (table.head.length <= count + 1) return [table]
  const parts = []
  for (let from = 1; from < table.head.length; from += count) {
    const slice = (row) => [row[0], ...row.slice(from, from + count)]
    parts.push({ ...table, head: slice(table.head), rows: table.rows.map(slice), rawRows: table.rawRows?.map(slice) })
  }
  return parts
}

// 方向仅影响 Excel 的显示文字，行的匹配仍按原始维度和单位进行。
const isCascade = seg => seg.id === 'cascade' || seg.role === 'cascade'
function excelSegmentTitle(seg) {
  const title = seg.title || ''
  return isCascade(seg) ? title.replace(/\s*(?:（上行\s*\/\s*下行\s*\/\s*合计）|\(Up\s*\/\s*Down\s*\/\s*Total\))$/i, '') : title
}

function excelRowLabel(seg, row, head) {
  const sign = row.sign ? row.sign + ' ' : ''
  const label = row.label || ''
  if (!head || !(seg.cols > 1)) return sign + label
  const direction = /^(上行|下行|Uplink|Downlink)$/i.test(head)
  if (isCascade(seg) && (direction || /^(合计|Total)$/i.test(head))) {
    // 合成行有三项独立读数。两个输入可能包含星间段，不能用前面的检查点替代。
    if (direction && row.id === 'carrierTotalCN') {
      return sign + (/^[A-Z]/i.test(head) ? head + ' C/(N+I) input' : head + '合成输入 C/(N+I)')
    }
    return sign + label
  }
  if (!direction) return sign + label + ' · ' + head
  if (label.toLowerCase().startsWith(head.toLowerCase())) return sign + label
  const space = /^[A-Z]/i.test(head) || /^[A-Z0-9]/i.test(label) ? ' ' : ''
  return sign + head + space + label
}

// The original three-column brief still has a public IPC endpoint.
function briefLink(payload) {
  const link = { no: 1, data: payload.results, effectiveInputs: payload.effectiveInputs, solveMode: payload.solveMode }
  prepareBudgetDetails({ lang: payload.lang, links: [link], adaptUnits: payload.adaptUnits })
  return link
}

function briefRows(payload, { excel = false } = {}) {
  const link = briefLink(payload)
  const en = payload.lang === 'en'
  const rows = []
  for (const seg of link.segments) {
    const title = excel ? excelSegmentTitle(seg) : seg.title
    rows.push({ label: (seg.no ? '§' + seg.no + '  ' : '') + title, section: true })
    const heads = seg.heads?.length === seg.cols ? seg.heads : en ? ['Uplink', 'Downlink', 'Total'] : ['上行', '下行', '合计']
    for (const row of seg.rows) {
      const label = (row.sign ? row.sign + ' ' : '') + row.label
      if (['head', 'shead'].includes(row.kind)) { rows.push({ label, kind: row.kind, section: true }); continue }
      for (let i = 0; i < seg.cols; i++) {
        const value = row[['up', 'down', 'total'][i]]
        if (value == null || value === '') continue
        const name = excel ? excelRowLabel(seg, row, heads[i]) : seg.cols > 1 ? label + ' · ' + heads[i] : label
        rows.push({ label: name, value, kind: row.kind,
          unit: row.colUnits?.[i] ?? row.unit, raw: row[['rawUp', 'rawDown', 'rawTotal'][i]] })
      }
    }
  }
  return rows
}

module.exports = { prepareBudgetDetails, splitColumns, briefRows, segmentRank: rank, excelRowLabel, excelSegmentTitle }
