// 只编排预算快照和可选的轨道快照。工况、门限及统计来自 buildDetailedSegments。
import { waterfallHeads } from './lbWaterfallTsv.js'
import { lbDocT } from './lbDocI18n.js'

const columns = ['up', 'down', 'total']
const raw = ['rawUp', 'rawDown', 'rawTotal']
const blank = { text: '', title: '' }
const overuse = new Set(['powerUsageRatio', 'bandwidthUsageRatio', 'uplinkPowerRatioResult', 'downlinkPowerRatioResult'])
const count = new Set(['powerCarrierLimit', 'bandwidthCarrierLimit', 'maxCarrierCount'])
const margin = new Set(['balanceMargin', 'linkmargin', 'e2eMarginResult', 'ituPfdMarginResult', 'weatherMargin'])

function highlight(r, index, n) {
  // 中文字段键不随显示语言变化。可容纳载波数在部分快照中只有 num。
  if (r.labelZh === '可容纳同类载波数') return (n ?? r.num) === 0
  if (!Number.isFinite(n)) return false
  if (overuse.has(r.id) || r.labelZh === '转发器功率占比' || r.labelZh === '转发器带宽占比') return n > 100
  if (count.has(r.id)) return n === 0
  if (r.segNo != null) return index === 2 && n < -1e-10
  // 工况差值为负不等于余量为负。
  return index !== 2 && n < -1e-10 &&
    (margin.has(r.id) || r.labelZh === '跳余量' || /^hop\d+\.ituPfd.*MarginResult$/.test(r.id))
}

function cell(r, index, digits, signed = false) {
  if (!r) return blank
  const n = r[raw[index]]
  const present = Number.isFinite(n)
  let text = r[columns[index]]
  if (present && digits != null) {
    text = n.toFixed(digits)
    if (Number(text) === 0) text = text.replace(/^-/, '')
    if (signed && Number(text) > 0) text = '+' + text
  }
  if (text === '' || text == null || text === '-') text = '—'
  const bad = highlight(r, index, n)
  return { text, title: [r.label, present ? n : text, r.colUnits?.[index] || r.unit].filter(v => v !== '' && v != null).join(' '), bad }
}

const unit = r => r?.unit === '米' ? 'm' : r?.unit || ''
const finiteCell = v => v && v.text !== '—' && v.text !== ''
function row(label, cells, u, strong = false, id = '') {
  return { label, cells, unit: u, strong, id }
}
function table(title, rows, heads = [], meta = '', no = null) {
  rows = rows.filter(Boolean)
  if (!rows.length) return null
  return { title, rows, heads, meta, no, cols: heads.length || 1 }
}
function pairs(title, left, right, meta, no) {
  const a = left.filter(Boolean), b = right.filter(Boolean)
  if (!a.length || !b.length) return table(title, [...a, ...b], [], meta, no)
  return { title, halves: [a, b], meta, no }
}

// 新增字段按快照顺序保留在首尾两组之间。
function orderFields(fields, first, last = []) {
  return [...first, ...[...fields].filter(k => !first.includes(k) && !last.includes(k)), ...last]
}
// 每张表独立按跳号、段号或转发器号建列。段号可能不连续，且各列的可用字段不同。
// groupOf 的 labelZh 不受界面语言和单位换档影响，后补的 hopN.* 行用字段键对齐。
const chainField = r => r.labelZh || r.id.replace(/^hop\d+\./, '')
function chainTable(source, title, include = () => true, firstKeys = [], lastKeys = []) {
  if (!source) return null
  const groups = new Map(), fields = new Map()
  for (const r of source.rows) {
    if (r.kind === 'shead') {
      groups.set(r.groupNo, r.label)
      continue
    }
    const key = chainField(r)
    if (!include(key, r)) continue
    if (!fields.has(key)) fields.set(key, new Map())
    fields.get(key).set(r.groupNo, r)
  }
  const cols = [...groups.keys()].filter(no => [...fields.values()].some(field => field.has(no)))
  if (!cols.length) cols.push(undefined) // 同体制射频链共用一份载波参数，没有分组头。
  const body = []
  for (const key of orderFields(fields.keys(), firstKeys, lastKeys)) {
    const field = fields.get(key)
    if (!field) continue
    const first = field.values().next().value
    const mixed = new Set([...field.values()].map(unit)).size > 1
    const cells = cols.map(no => {
      const r = field.get(no)
      if (!r) return { text: '—' }
      const c = cell(r, 0)
      if (mixed && finiteCell(c) && unit(r)) c.text += ' ' + unit(r)
      return { ...c, id: r.id }
    })
    const strong = ['总路径损耗', '本段 C/(N+I)', '可容纳同类载波数', '跳余量', '工作点 G/T'].includes(key)
    const label = key === '功放输出功率(W)' ? first.label.replace(/\s*\((m?W|kW)\)$/, '') : first.label
    body.push(row(label, cells, mixed ? '' : unit(first), strong, first.id))
  }
  const full = cols.map(no => groups.get(no)).filter(Boolean)
  // 保留方向和真实序号，完整的站星名称由悬停、逐跳汇总和级联主表给出。
  if (full.length < 2) return table(title || source.title, body, [], full[0] || '', source.no)
  const heads = full.map(h => source.id === 'transponder' ? h : h.split(/：|: /, 1)[0])
  return { ...table(title || source.title, body, heads, '', source.no), grouped: true, headTitles: full }
}

function chainLayout(byId, t, availability, head, common, add) {
  const perf = byId.get('performance')
  const stats = new Map(perf?.rows.map(r => [r.id, r]))
  const timing = new Set(['systemAvailabilityResult', 'interruptionMinutes', 'interruptionHours', 'propDelayResult', 'procDelayResult', 'e2eDelayResult', 'estimatedRTT'])
  const counts = ['#节点数', '#跳数', '#段数']
  const meta = counts.map(id => stats.get(id)).filter(Boolean).map(r => r.label + ' ' + r.up).join('　·　')
  const perfRow = r => {
    const label = r.id === 'thresholdCN' ? t('最小余量跳门限 C/N', 'C/N threshold at minimum margin') : r.label
    return row(label, [cell(r, 0)], unit(r), ['e2eMarginResult', 'e2eDelayResult', 'systemAvailabilityResult'].includes(r.id), r.id)
  }
  if (perf) {
    const order = ['#最弱跳', 'weakestReceived', 'thresholdCN', 'weakestDemodLoss', 'weakestThreshold', 'e2eBerResult']
    const primary = orderFields(stats.keys(), order, ['e2eMarginResult'])
      .filter(id => stats.has(id) && !counts.includes(id) && !timing.has(id)).map(id => stats.get(id))
    head.push(table(perf.title, primary.map(perfRow), [], meta, perf.no),
      table(availability, perf.rows.filter(r => timing.has(r.id)).map(perfRow)))
  }

  // 有效门限已经包含实现损失。跳余量直接取计算快照，不用已舍入的显示值反算。
  const sg = byId.get('segments')
  if (sg?.rows.length) {
    const mixed = new Set(sg.rows.map(r => !!r.laser)).size > 1
    const quantity = r => r.laser ? 'P_rx' : 'C/(N+I)'
    const receivedHead = t('实收', 'Received') + (mixed ? '' : ' ' + quantity(sg.rows[0]))
    const summary = table(sg.title, sg.rows.map(r => {
      const received = [0, 1].map(i => {
        const c = cell(r, i)
        if (finiteCell(c)) c.text += ' ' + (r.colUnits?.[i] || r.unit)
        return c
      })
      const loss = { text: Number.isFinite(r.implLoss) ? r.implLoss.toFixed(2) : '—' }
      const label = r.label + (mixed ? '　' + quantity(r) : '')
      return row(label, [...received, loss, { ...cell(r, 2), emphasis: true }], '', false, r.id)
    }), [receivedHead, t('有效门限', 'Effective threshold'), t('实现损失 (dB)', 'Impl. loss (dB)'), t('跳余量 (dB)', 'Margin (dB)')], '', sg.no)
    if (summary) common.push({ ...summary, wide: true })
  }
  const geometry = byId.get('geometry')
  const txp = chainTable(byId.get('transponder'))
  const carrier = chainTable(byId.get('carrier'))
  const demod = chainTable(byId.get('demod'))
  const rf = chainTable(byId.get('rfchain'))
  const position = ['频率', '星地距离', '星间距离', '对卫星仰角', '链路时延(单程·分段)', '自由空间损耗']
  const basics = [...position, '总大气衰减', '总路径损耗', '载波 EIRP', '到达端通量密度', '入射光功率通量密度',
    '本段 C/N（热噪声）', '本段 C/(N+I)']
  const withInterference = new Set(geometry?.rows.filter(r => r.labelZh === '本段 C/(N+I)').map(r => r.groupNo))
  const overview = (key, r) => basics.includes(key) && !(key === '本段 C/N（热噪声）' && withInterference.has(r.groupNo))
  common.push(chainTable(geometry, t('逐段关键参数', 'Segment overview'), overview, basics), txp || carrier || demod)
  // 互补筛选保证新增的逐段字段仍能在明细找到。
  const path = [...position, '晴空气体吸收', '氧气吸收衰减', '水汽吸收衰减', '大气气体吸收衰减',
    '降雨衰减', '云雾衰减', '对流层闪烁衰落深度', '其他路径损耗', '总大气衰减', '总路径损耗']
  const reception = ['载波 EIRP', '载波占用带宽', '发射端功率谱密度', '自由空间到达 PFD', '到达通量密度（晴天）',
    '到达端通量密度', '自由空间光功率通量密度', '入射光功率通量密度']
  const ratios = ['本段 C/N（热噪声）', '本段 C/I', '本段 C/(N+I)']
  add('carrier', carrier ? t('载波与解调', 'Carrier & demodulation') : t('逐跳解调', 'Demodulation'), [carrier], [demod])
  add('propagation', t('传播与接收', 'Propagation & Rx'),
    [chainTable(geometry, t('几何与传播损耗', 'Geometry & path loss'), key => path.includes(key), path)],
    [chainTable(geometry, t('功率、通量与接收', 'Power, flux & reception'), key => !path.includes(key), reception, ratios)])
  add('power', rf && txp ? t('收发与转发器', 'RF & transponders') : (rf || txp)?.title, [rf], [txp])
}

export function budgetLayout(segments, lang = 'zh', orbitType = 'GEO', orbit = []) {
  const t = (zh, en) => lang === 'en' ? en : zh
  const heading = lbDocT(lang)
  const byId = new Map(segments.map(s => [s.id, s]))
  const perf = byId.get('performance')
  const type = orbitType === 'E2E' ? 'chain' : perf?.linkType || ''
  const down = type === 'downlink', ground = type === 'uplink' || down
  const no = key => byId.get(key)?.no
  const rows = key => byId.get(key)?.rows || []
  const index = new Map()
  for (const s of segments) {
    if (s.role === 'cascade') continue
    for (const r of s.rows) if (!index.has(r.id)) index.set(r.id, r)
  }
  const get = id => index.get(id)
  const v = (id, digits = 2, col = 0, signed = false) => cell(get(id), col, digits, signed)
  function text(id, digits, col = 0, withUnit = false) {
    const c = v(id, digits, col)
    return finiteCell(c) ? c.text + (withUnit && unit(get(id)) ? ' ' + unit(get(id)) : '') : ''
  }
  const join = (...parts) => parts.filter(Boolean).join('　·　')
  function one(id, label, digits = 2, col = 0, strong = false) {
    const r = get(id)
    if (!r) return null
    return row(label || r.label, [v(id, digits, col, id === 'powerBandwidthRatio')], unit(r), strong, id)
  }
  function dual(id, label, digits = 2, strong = false) {
    const r = get(id)
    return r && row(label || r.label, [v(id, digits), v(id, digits, 1)], unit(r), strong, id)
  }
  function compare(a, b, label, digits = 2, strong = false, signed = false) {
    if (!get(a) && !get(b)) return null
    const x = v(a, digits, 0, signed), y = v(b, digits, 0, signed)
    const ua = unit(get(a)), ub = unit(get(b))
    if (ua && ub && ua !== ub) {
      return row(label, [{ ...x, text: x.text + ' ' + ua }, { ...y, text: y.text + ' ' + ub }], '', strong, a)
    }
    return row(label, [x, y], ua || ub, strong, a || b)
  }
  const asTable = (s, list = s?.rows, title, prefix = true) => {
    if (!s) return null
    return table(title || s.title, list.map(r => ({
      ...row(r.label, columns.slice(0, s.cols).map((_, i) => cell(r, i)), unit(r), false, r.id),
      section: r.kind === 'shead' || r.kind === 'head', title: r.title, timestamp: r.timestamp
    })), waterfallHeads(s).map(heading), s.meta || '', prefix && s.no)
  }
  const original = (id, ...args) => asTable(byId.get(id), ...args)
  const ud = [t('上行', 'Uplink'), t('下行', 'Downlink')]
  const tabs = [{ id: 'common', label: t('常用', 'Common') }]
  const pages = {}
  const add = (id, label, left, right = []) => {
    const groups = [left.filter(Boolean), right.filter(Boolean)].filter(group => group.length)
    if (!groups.length) return
    tabs.push({ id, label })
    pages[id] = groups
  }
  const intersat = type === 'isl' || type === 'laser'
  const availability = t('可用度与时延', 'Availability & delay')
  const head = [], common = []
  const finish = () => ({ head: head.filter(Boolean), common: common.filter(Boolean), pages, tabs, type })
  if (type === 'chain') {
    chainLayout(byId, t, availability, head, common, add)
    return finish()
  }
  const ngso = orbitType === 'NGSO'
  const orbitFields = new Set(orbit.flat().flatMap(s => s.rows.map(r => r.id)))
  if (orbit.length) {
    const groups = orbit.map(group => group.map(s => {
      const block = asTable(s)
      // 上、下行传播时延按方向并列。RTT 属于整条链路，沿用预算快照的值。
      if (block && (ngso || ground)) {
        const extra = ngso && s.id === 'orbitStation' ? dual('linkDelayUpResult', null, null)
          : s.id === (ngso ? 'orbitMotion' : 'orbitStation') ? one('estimatedRTT', null, null) : null
        if (extra) {
          block.rows.push(extra)
          orbitFields.add(extra.id)
        }
      }
      return block && { ...block, id: s.id, refMs: s.refMs, tzLabel: s.tzLabel, locate: s.locate }
    }))
    // 多选图表模式传入的是原始瀑布段，未必带 performance.linkType。
    const isl = intersat || orbit.flat().some(s => s.id === 'orbitRange')
    add('orbit', isl ? t('星间几何', 'ISL geometry') : t('卫星几何', 'Satellite geometry'), ...groups)
  }
  const delay = one('linkDelayResult', t('单程传播', 'One way'), 2, 0, true)
  const rtt = one('estimatedRTT', t('估算 RTT', 'Est. RTT'))
  const single = !!get('visibilityPct')
  const annual = one('systemAvailabilityResult', single ? t('全年估计可用度', 'Annual est.') : t('系统可用度', 'System'), 5, 0, true)
  const outage = one('interruptionMinutes', t('年中断', 'Annual outage'), 2, 0, true)
  const visibilityRows = [one('visibilityPct', null, 5), annual && { ...annual, strong: false },
    one('invisibleHours', t('年不可见时长', 'Annual time out of view')),
    one('visibleOutageMinutes', t('可见期内年传播中断', 'Annual in-view outage')),
    one('interruptionHours', t('年中断合计', 'Annual outage'), 2, 0, true)]
  const visibleMeta = single ? t('可见期传播可用度 ', 'In-view availability ') + text('visibleAvailability', 5, 0, true) : ''
  const performanceName = t('性能与余量', 'Performance & margin')
  const carrierName = t('载波与调制参数', 'Carrier & modulation')
  const geoName = t('几何与天线', 'Geometry & antenna')
  const powerName = t('功率与通量', 'Power & flux')
  const carrierTab = pages.orbit ? t('载波与天线', 'Carrier & antenna') : t('载波与几何', 'Carrier & geometry')
  const rxName = t('接收机输入', 'Receiver input')
  const opThreshold = [t('工作点', 'Operating'), t('门限', 'Threshold')]
  const mode = perf?.solveMode
  const given = mode === 'margin'
  const ntn = !!get('phyBlerResult')
  const snr = !!get('snrActualResult')
  const thermalOnly = type === 'isl' && !get('islCIResult')
  const cn = type === 'isl' ? 'islPerHopCNResult' : ground ? type + 'CN' : 'carrierTotalCN'
  const cn0 = type === 'isl' ? 'actualIslCN0' : ground ? (down ? 'actualDownlinkCN0' : 'actualUplinkCN0') : 'carrierTotalCN0'
  const perfRows = [
    compare(cn, 'thresholdCN', thermalOnly ? 'C/N' : 'C/(N+I)', 4),
    compare('ebnoActualResult', 'ebnoResult', thermalOnly ? 'Eb/N₀' : 'Eb/(N₀+I₀)', ground ? 4 : 2),
    snr ? compare('snrActualResult', 'snrThresholdEffResult', 'SNR', 4) : compare('esnoActualResult', 'esnoResult', thermalOnly ? 'Es/N₀' : 'Es/(N₀+I₀)', 4),
    compare(cn0, 'carrierThresholdCN0', thermalOnly ? 'C/N₀' : 'C/(N₀+I₀)', 4),
    !type && compare('carrierTotalCT', 'carrierThresholdCT', t('合成等效 C/T', 'Equiv. C/T')),
    compare('targetMargin', null, t('给定余量', 'Target margin')),
    compare('overDb', null, t('平衡下超发量', 'Above balance')),
    get('linkmargin') && row(ground && !given ? (down ? t('下行余量', 'DL margin') : t('上行余量', 'UL margin')) : get('linkmargin').label,
      [given && !get('targetMargin') ? blank : v('linkmargin', ground ? 4 : 2), given && !get('targetMargin') ? v('linkmargin') : blank], 'dB', true, 'linkmargin')
  ]
  const performance = table(ground ? t((down ? '下行' : '上行') + '性能与余量', (down ? 'Downlink' : 'Uplink') + ' performance') : performanceName, perfRows, opThreshold, '', no('performance'))
  const fixed = t('固定 EIRP、C/I', 'Fixed EIRP, C/I')
  const weatherName = t('工况对照', 'Weather comparison')
  const modulation = text('modulationResult', null)
  const fec = text('phyCodeRateResult', null) || text('fecResult', null)
  const ber = text(ntn ? 'phyBlerResult' : 'berResult', null, 0, true)
  const carrierMeta = join(text('phyKindResult', null), modulation, fec && 'FEC ' + fec, ber && (t('目标 ', 'Target ') + (ntn ? 'BLER ' : 'BER ') + ber))
  const info = one('infoRateResult', t('信息速率', 'Info rate'), null)
  const symbol = one('symbolRateResult', t('符号速率', 'Symbol rate'))
  const frame = one('rsCodeResult', t('帧效率', 'Frame eff.'), null)
  const alloc = one('allocBandwidthResult', ntn ? t('信道带宽', 'Channel BW') : t('分配带宽', 'Alloc. BW'))
  const noiseBW = ntn ? 'noiseBwResult' : 'noiseBW'
  const bw = one(noiseBW, ntn ? t('占用带宽', 'Occupied BW') : t('噪声带宽', 'Noise BW'))
  const factor = one('bandwidthFactor', t('带宽系数', 'BW factor'))
  const rate = one('carrierRateResult', t('编码后速率', 'Coded rate'))
  const efficiency = one('spectralEfficiencyResult', t('频谱效率', 'Spectral eff.'), 3)
  const carrier = pairs(carrierName,
    ntn ? [info, one('phyDirTextResult', null, null) || one('phyDirTextEnResult', null, null), one('phyBandResult', null, null),
      one('phyUnitsResult', null, null), one('phySpanResult', null, null), one('phyRepResult', null, null)]
      : ground ? [info, symbol, frame] : [info, rate, symbol, one('ChipRateResult', t('码片速率', 'Chip rate')), frame, one('modulationFactorResult', t('每符号比特数', 'Bits/symbol'), null)],
    ntn ? [alloc, bw, one('phyScsResult', null, null), one('phyMcsResult', null, null) || one('phyMcsEnResult', null, null), one('phyTbsResult', null, null), efficiency]
      : ground ? [alloc, bw, factor] : [alloc, bw, one('PowerBWResult', t('功率等效带宽', 'PEB')), factor, one('netBitsPerSymbol', t('净比特/符号', 'Net bits/sym'), 4), efficiency],
    carrierMeta, no('carrier'))
  const outsideOrbit = id => rows(id).filter(r => !orbitFields.has(r.id))
  if (intersat) {
    const laser = type === 'laser'
    const timers = new Set(['islVisibleFracResult', 'systemAvailabilityResult', 'interruptionMinutes', 'interruptionHours', 'estimatedRTT'])
    const signal = rows('performance').filter(r => !timers.has(r.id))
    head.push(laser ? original('performance', signal) : performance,
      table(availability, [one('islVisibleFracResult', null, 5), annual, outage, one('islDelayResult', t('单程传播', 'One way'), 3) || delay, rtt]))
    const path = original('geometry', outsideOrbit('geometry'), pages.orbit ? t('链路参数', 'Link parameters') : undefined)
    if (laser) {
      common.push(original('carrier'), original('geometry'))
      add('carrier', t('光学终端与功率', 'Optical terminals & power'), [original('carrier')], [path, original('performance')])
    } else {
      const geometry = pairs(byId.get('geometry')?.title,
        [one('islRfDistResult', null, null), one('islTxAltResult'), one('islRxAltResult'), one('islCentralAngleResult')],
        [one('islDelayResult', null, 3) || delay, one('islGrazAltResult'), one('islRangeRateResult', null, 4), one('islDopplerResult', null, 3)],
        text('islRfFreqResult', null, 0, true), no('geometry'))
      const noiseIds = new Set(['islPerHopThermalCNResult', 'islCIResult', 'islIN', 'islInterferenceLossResult'])
      const noise = original('performance', signal.filter(r => noiseIds.has(r.id)), t('噪声与干扰', 'Noise & interference'))
      common.push(carrier, original('resources'), geometry, noise)
      add('carrier', t('载波与收发', 'Carrier & terminals'), [original('carrier'), path, noise],
        [original('resources'), original('performance', rows('performance').filter(r => !noiseIds.has(r.id)))])
    }
    return finish()
  }
  head.push(performance)
  const receiver = table(rxName, [
    one('appliedGTResult', t('工作点 G/T', 'Operating G/T')),
    one('appliedNoiseTempKResult', t('工作点系统噪声温度', 'System temperature')),
    one('rxInputDbm', t('输入载波功率', 'Input carrier power')),
    one('thermalNoiseDensity', t('热噪声谱密度', 'Thermal noise density')),
    one('thermalNoisePower', t('带内热噪声功率', 'In-band noise')),
    one('downlinkThermalCN', t('下行热噪声 C/N', 'Downlink thermal C/N'), 2, 0, true)
  ], [], join(t('收信站', 'Rx'), text(noiseBW, 2, 0, true)), no('noise'))
  const pfd = table(byId.get('pfd')?.title, rows('pfd').filter(r => r.id !== 'ituPfdRowResult').map(r => {
    const key = r.id === 'ituPfdMarginResult'
    return row(r.label, [cell(r, 0, r.id === 'ituPfdRefBandwidth' ? null : 2, key)], unit(r), key, r.id)
  }), [], join(t('单载波', 'Per carrier'), text('ituPfdRowResult', null)))
  const geometry = original('geometry', outsideOrbit('geometry'), pages.orbit ? t('站址与天线', 'Site & antenna') : geoName)
  const prop = t('传播损耗', 'Propagation loss')
  const rain = new Set(['ExceedanceResult', 'RainRateResult', 'EffectiveLengthResult', 'Rain001Result'].map(id => (down ? 'downlink' : 'uplink') + id))
  const precipitation = original('propagation', rows('propagation').filter(r => rain.has(r.id)), t('降雨路径', 'Rain path'), false)
  const loss = original('propagation', rows('propagation').filter(r => !rain.has(r.id) && !r.id.endsWith('TiltResult')))
  const weatherDelta = table(t('工况增量', 'Change from clear sky'), rows('weather').filter(r => r.id.endsWith('Cost')).map(r => one(r.id, r.label, 2, 1)), [], t('相对晴空', 'vs. clear sky'), no('weather'))
  const propagationTab = t(down || !ground ? '传播与接收' : '传播', down || !ground ? 'Propagation & Rx' : 'Propagation')
  const interferenceTab = t('干扰与极化', 'Interference & pol.')
  const satellite = original('satellite', outsideOrbit('satellite'))
  const frequency = (down ? 'downlink' : 'uplink') + 'FrequencyResult'
  if (ground) {
    const dir = t(down ? '下行' : '上行', down ? 'DL ' : 'UL ')
    const visible = one(type + 'AvailabilityResult', null, 5)
    head.push(single
      ? table(t('单星可用度', 'Single-satellite availability'), visibilityRows, [], visibleMeta)
      : table(availability, [visible, annual, outage, delay, rtt]))
    const weatherId = down ? 'weatherDown' : 'weatherUp'
    const height = one(down ? 'orbitAltitudeResult' : 'orbitAltitudeUpResult', t('轨道高度', 'Altitude'), null)
    const diameter = one(down ? 'rxAntennaDiameterResult' : 'earthAntennaDiameterResult', t('口径', 'Diameter'))
    const min = one(type + 'MinAttenuation', t('最低仰角', 'At min. elevation'))
    common.push(
      pairs(weatherName, [one(weatherId, t('晴空 C/(N+I)', 'Clear C/(N+I)')), one(type + 'ThermalCN', dir + t('热噪 C/N', 'thermal C/N')), one('weatherMargin', t('晴空余量', 'Clear margin'))],
        [one(weatherId, t('工作点值', 'Operating'), 2, 1), one(type + 'InterferenceLossResult', dir + t('干扰损失', 'interference loss')), one('weatherMargin', t('工作点余量', 'Op. margin'), 2, 1)], fixed, no('weather')),
      pairs(geoName, [height, one(down ? 'rxSlantRangeResult' : 'slantRangeResult', t('星地斜距', 'Slant range')), one(down ? 'rxAntennaGainResult' : 'txAntennaGainResult', t('天线增益', 'Gain'))],
        [one(down ? 'rxElevationResult' : 'elevationResult', t('仰角', 'Elevation')), one('linkDelayResult', t('单程时延', 'Delay'), 3), diameter],
        join(text(frequency, null, 0, true), text(type + 'PolarizationResult', null)), no('geometry')),
      carrier,
      pairs(t(down ? '下行与通量密度' : '发射与通量密度', 'EIRP & flux density'),
        [one(down ? 'EIRPsResult' : 'stationEIRPResult', 'EIRP'), one(down ? 'arrivalPFDAtGroundResult' : 'arrivalPFDAtSatelliteResult', t('工作点 PFD', 'Op. PFD')), one(type + 'FreePFDResult', t('自由空间 PFD', 'Free PFD'))],
        [one(down ? 'satellitePSDResult' : 'stationPSDResult', t('EIRP 谱密度', 'EIRP density')), one(type + 'ClearPFDResult', t('晴空 PFD', 'Clear PFD')), one('psdBandwidthResult', t('载波带宽', 'Carrier BW'))],
        !down && get('paRecommendation') ? (given ? t('建议功率 ', 'Required PA ') : t('给定功率 ', 'Specified PA ')) + text('paRecommendation', null, 0, true) : '', no('psd')),
      pairs(min ? t('总大气衰减', 'Atmospheric loss') : prop, [min || one(type + 'FSLResult'), one(type + 'StatDifference', t('衰减差值', 'Difference')) ||
        one(down ? 'downlinkRainAttenuationResult' : 'uplinkRainAttenuation', t('降雨衰减', 'Rain'))],
      [one(type + 'StatAttenuation', t('统计值', 'Statistical')) || one(type + 'TotalAttenuationResult', t('总大气衰减', 'Atmospheric')), one(type + 'TotalPathLossResult', t('总路径损耗', 'Path loss'))],
      min ? 'P.618 §8' : '', no('propagation')),
      down ? receiver : pairs(t('卫星接收', 'Satellite reception'), [one('satelliteGTResult', t('星上 G/T', 'Satellite G/T')), one('uplinkCarrierLevel', t('到达电平', 'Carrier level'))],
        [one('uplinkInterferenceCN', t('等效 C/I', 'Equiv. C/I')), one('uplinkCN0Result', t('热噪 C/N₀', 'Thermal C/N₀'))], text('orbitAltitudeUpResult', null, 0, true), no('satellite'))
    )
    add('carrier', carrierTab, [original('carrier')], [geometry, satellite])
    add('propagation', propagationTab, [loss, precipitation], [original('noise'), original('weather')])
    add('interference', interferenceTab, [original('performance')], [original('interference'), original('propagation', rows('propagation').filter(r => r.id.endsWith('TiltResult')))])
    add('power', t(down ? '功率与通量' : '发射与通量', 'Power & flux'), [original('resources'), receiver], [original('psd'), pfd])
    return finish()
  }

  const ratio = one('powerBandwidthRatio', t('功带比', 'Power/BW ratio'))
  function scalar(id, label, digits, right = false, bold = false) {
    const r = one(id, label, digits)
    if (r && given && id === 'paRecommendation') r.cells[0].emphasis = true
    if (r) return { ...r, cells: right ? [blank, ...r.cells] : [...r.cells, blank], strong: bold }
  }
  head.push(table(t('资源占用', 'Resource usage'), [
    compare('powerUsageRatio', 'bandwidthUsageRatio', t('单载波占用', 'Per carrier')),
    compare('powerCarrierLimit', 'bandwidthCarrierLimit', t('同型载波上限', 'Carrier limit'), 0),
    scalar('paRecommendation', mode === 'power' ? get('paRecommendation')?.label : t('功放建议功率', 'Required HPA'), 2),
    scalar('selectedPowerWResult', t('功放工作输出', 'HPA output'), 2),
    scalar('powerBandwidthRatio', t('功率占用率 / 带宽占用率', 'Power / BW usage'), 2),
    scalar('maxCarrierCount', t('最大载波数', 'Max. carriers'), 0, true, true)
  ], [t('功率', 'Power'), t('带宽', 'Bandwidth')], '', no('resources')))
  const weather = table(weatherName, rows('weather').filter(r => !r.id.endsWith('Cost')).map(r =>
    row(r.label, [cell(r, 0, 2), cell(r, 1, 2), cell(r, 2, 2, true)], r.unit, r.id === 'weatherMargin', r.id)),
  [t('晴空', 'Clear'), t('工作点', 'Op.'), t('差值', 'Δ')], fixed, no('weather'))
  const upTime = one('linkDelayUpResult', t('上行时延', 'UL delay'))
  const downTime = ngso ? one('linkDelayUpResult', t('下行时延', 'DL delay'), 2, 1) : one('linkDelayDownResult', t('下行时延', 'DL delay'))
  const times = pairs(availability,
    single ? visibilityRows : [one('uplinkAvailabilityResult', t('上行可用度', 'Uplink'), 5), one('downlinkAvailabilityResult', t('下行可用度', 'Downlink'), 5), annual, outage],
    [upTime, downTime, delay, rtt], single ? visibleMeta : annual && !ngso ? t('年统计 · 按输入估计', 'Annual estimate') : '')
  const upFade = one('uplinkFadeResult', t('上行雨致增量', 'UL rain rise'))
  const upc = one('UPCmarginResult', t('UPC 设置量', 'UPC setting'))
  const residual = one('upcResidual', t('补偿后残余', 'Residual'))
  const balance = one('balanceMargin', t('功带平衡余量', 'Balance margin'))
  const heightId = ngso ? 'orbitAltitudeUpResult' : 'orbitAltitudeResult'
  const height = ngso ? [text(heightId, null), text(heightId, null, 1)].filter(Boolean).join(' / ') : ''
  const transponder = pairs(t('卫星与转发器', 'Satellite & transponder'), [
    one('EIRPsResult', t('饱和 EIRP', 'Sat. EIRP'), 2, ngso ? 1 : 0), one('SFDsResult', t('卫星 SFD', 'SFD')),
    one('BOiResult', t('输入回退 IBO', 'IBO')), one('uplinkPowerRatioResult', t('上行雨功率需求', 'UL rain power')), upFade, residual
  ], [one('satelliteGTResult', t('星上 G/T', 'Satellite G/T')), ngso && height ? row(t('轨高 上/下', 'Alt. UL/DL'), [{ text: height }], unit(get(heightId))) : one(heightId, t('轨道高度', 'Altitude'), null),
    one('BOoResult', t('输出回退 OBO', 'OBO'), 2, ngso ? 1 : 0), one('downlinkPowerRatioResult', t('下行雨功率需求', 'DL rain power')), upc, balance],
  join(text('orbitPositionResult', null, 0, true), text('transponderBandwidthResult', null, 0, true)), no('satellite'))
  const city = rows('geometry').find(r => r.id === '#城市')
  const geoHeads = ud.map((name, i) => [name, city?.[columns[i]]].filter(v => v && v !== '—').join(' · '))
  const geo = table(geoName, [
    dual(frequency, t('中心频率', 'Center frequency'), null), dual('uplinkPolarizationResult', t('极化方式', 'Polarization'), null),
    dual('elevationResult', t('仰角', 'Elevation')), dual('azimuthResult', t('方位角', 'Azimuth')),
    dual('slantRangeResult', t('星地斜距', 'Slant range')), dual('uplinkStationAltitudeResult', t('地球站海拔', 'Site altitude')),
    dual('earthAntennaDiameterResult', t('天线口径', 'Diameter')), dual('earthAntennaEfficiencyResult', t('口径效率', 'Efficiency')),
    dual('beamWidthResult', t('半功率波束宽度', 'HPBW'), 3), dual('txAntennaGainResult', t('天线增益', 'Gain'), 2, true)
  ], geoHeads, '', no('geometry'))
  const prediction = get('downlinkTotalAttenuationResult')
  const applied = get('uplinkAppliedAttenuationResult') || get('uplinkTotalAttenuationResult')
  const appliedPath = get('uplinkAppliedPathLossResult') || get('uplinkTotalPathLossResult')
  const propagation = table(prop, [
    dual('uplinkFSLResult', t('自由空间损耗', 'Free-space loss')), dual('uplinkRainRateResult', t('降雨率 R₀.₀₁', 'Rain rate R₀.₀₁')),
    dual('uplinkAtmosphericAttenuationResult', t('气体吸收', 'Gas absorption')),
    dual('uplinkRainAttenuation', t('降雨衰减（预测）', 'Rain (predicted)')), dual('uplinkCloudAttenuation', t('云雾衰减', 'Cloud & fog')),
    dual('uplinkScintillationResult', t('对流层闪烁', 'Scintillation')), dual('uplinkMiscLossResult', t('其他路径损耗', 'Other path loss')),
    prediction && dual(prediction.id, t('总大气衰减（预测）', 'Atmos. (predicted)')),
    applied && dual(applied.id, t('总大气衰减（工作点）', 'Atmos. (applied)'), 2, true),
    appliedPath && dual(appliedPath.id, get('downlinkTotalPathLossResult') ? t('总路径损耗（工作点）', 'Path loss (applied)') : undefined, 2, true)
  ], ud, '', no('propagation'))
  const ref = text('ituPfdRefBandwidth', null, 0, true)
  const flux = table(t('功率谱与通量密度', 'PSD & flux density'), [
    dual('stationEIRPResult', t('载波 EIRP', 'Carrier EIRP')), dual('stationPSDResult', t('EIRP 谱密度', 'EIRP density')),
    dual('uplinkFreePFDResult', t('自由空间 PFD', 'Free-space PFD')), dual('uplinkClearPFDResult', t('晴空到达 PFD', 'Clear-sky PFD')),
    dual('arrivalPFDAtSatelliteResult', t('工作点到达 PFD', 'Operating PFD')),
    get('ituPfdMarginResult') && row(t('下行 PFD 余量', 'DL PFD margin') + (ref ? '（' + ref + '）' : ''), [{ text: '—' }, v('ituPfdMarginResult', 2, 0, true)], 'dB', true)
  ], ud, '', no('psd'))
  common.push(weather, times, carrier, transponder, geo, propagation, flux, receiver)
  if (ngso) common.push(original('isl'), original('propagation', rows('propagation').filter(r => /StatAttenuation|StatDifference|MinAttenuation/.test(r.id)), t('总大气衰减', 'Atmospheric loss'), false))

  const powerBalance = table(t('功带平衡', 'Power & bandwidth balance'), [one('PowerBWResult'), alloc, ratio, balance, one('balancePower')], [], t('单载波', 'Per carrier'))
  const control = table(t('上行功率控制', 'Uplink power control'), [upFade, upc, one('appliedUpcResult'), residual && { ...residual, strong: true }], [], '', no('weather'))
  const separateOrbit = ngso && pages.orbit
  add('carrier', carrierTab, [original('carrier'), !separateOrbit && powerBalance], [geometry, control])
  add('propagation', propagationTab, [loss, precipitation], [original('noise'), weatherDelta, original('isl')])
  const thermal = table(t('噪声与干扰', 'Noise & interference'), [
    compare('uplinkThermalCN', 'downlinkThermalCN', t('热噪声 C/N', 'Thermal C/N')), compare('uplinkInterferenceCN', 'downlinkInterferenceCN', t('等效 C/I', 'Equiv. C/I')),
    compare('uplinkInterferenceLossResult', 'downlinkInterferenceLossResult', t('干扰损失', 'Interference loss')),
    compare('actualUplinkCN0', 'actualDownlinkCN0', 'C/(N₀+I₀)'), compare('uplinkCN', 'downlinkCN', 'C/(N+I)', 2, true),
    one('uplinkWithIslCN') && scalar('uplinkWithIslCN', get('uplinkWithIslCN').label, 2)
  ], ud, t('本载波', 'Carrier'))
  const inRatio = table(t('等效干噪比', 'Interference to noise'), [compare('uplinkIN', 'downlinkIN', 'I/N', 2, false, true)], ud, t('本载波', 'Carrier'))
  const components = table(t('干扰分项', 'Interference breakdown'), [
    compare('aciUplinkCN0Result', 'aciDownlinkCN0Result', t('邻道 ACI C/I₀', 'ACI C/I₀')),
    compare('adjUplinkCN0Result', 'adjDownlinkCN0Result', t('邻星 ASI C/I₀', 'ASI C/I₀')),
    compare('xpolUplinkCN0Result', 'xpolDownlinkCN0Result', t('交叉极化 XPI C/I₀', 'XPI C/I₀')),
    compare('hpaIntermodCN0Result', 'xpdrIntermodCN0Result', t('互调 IM C/I₀', 'IM C/I₀'))
  ], ud, t('转发器参考', 'Transponder ref.'), no('interference'))
  const estimated = [get('uplinkRainXPDResult'), get('downlinkRainXPDResult')].some(r => /估算|estimated/i.test(r?.label))
  const pol = table(t('极化', 'Polarization'), [dual('uplinkPolarizationResult', null, null), dual('uplinkTiltResult', t('极化倾角', 'Tilt')),
    compare('uplinkRainXPDResult', 'downlinkRainXPDResult', estimated
      ? t('雨致 XPD（含估算）', 'Rain XPD (includes estimates)') : t('雨致 XPD（预测）', 'Predicted rain XPD')),
    compare('appliedUplinkRainXpd', 'appliedDownlinkRainXpd', t('XPD（工作点）', 'Applied XPD')),
    compare('wetXpolUplinkFactorResult', 'wetXpolDownlinkFactorResult', t('有效 XPI（预测）', 'Predicted effective XPI')),
    compare('effectiveXpolUplinkFactorResult', 'effectiveXpolDownlinkFactorResult', t('有效 XPI（工作点）', 'Effective XPI'))], ud)
  const appliedDown = table(t('下行传播与接收', 'Downlink propagation & Rx'), [
    prediction && row(t('总大气衰减', 'Atmospheric loss'), [cell(prediction, 1, 2), cell(applied, 1, 2)], 'dB'),
    get('downlinkTotalPathLossResult') && row(t('总路径损耗', 'Path loss'), [v('downlinkTotalPathLossResult', 2, 1), v(appliedPath?.id, 2, 1)], 'dB'),
    compare('gOverTdegradationResult', 'appliedGtLossResult', t('接收 G/T 劣化', 'G/T degradation')),
    compare('wetGTResult', 'appliedGTResult', t('接收 G/T', 'Receiver G/T')),
    compare('wetSystemNoiseTempKResult', 'appliedNoiseTempKResult', t('系统噪声温度', 'System temperature')),
    compare('wetXpolDownlinkFactorResult', 'effectiveXpolDownlinkFactorResult', t('有效 XPI', 'Effective XPI'))
  ], [t('预测', 'Predicted'), t('工作点', 'Operating')])
  add('interference', interferenceTab, [thermal, inRatio, components], [pol, appliedDown])
  // 额定功率与工作输出可分处 1 W 两侧。只有同档时才把单位提到列头。
  const powerUnits = (a, b) => new Set([unit(get(a)), unit(get(b))].filter(Boolean))
  const levels = powerUnits('paRecommendationdBResult', 'selectedPowerResult')
  const watts = powerUnits('paRecommendation', 'selectedPowerWResult')
  const uniform = levels.size === 1 && watts.size === 1
  const powerRow = (db, w, label) => uniform
    ? (get(db) || get(w)) && row(label, [v(db), v(w)], '', false, db)
    : compare(db, w, label)
  const powers = table(t('发射功率', 'Transmit power'), [
    powerRow('paRecommendationdBResult', 'paRecommendation', mode === 'power' ? t('给定功率', 'Specified HPA') : t('功放建议值', 'Recommended HPA')),
    powerRow('selectedPowerResult', 'selectedPowerWResult', t('工作输出', 'HPA output'))
  ], [t('电平', 'Level') + (uniform ? ' / ' + [...levels][0] : ''),
    t('功率', 'Power') + (uniform ? ' / ' + [...watts][0] : '')])
  add('power', powerName, [satellite, powers, separateOrbit && powerBalance], [original('psd'), pfd, receiver])
  return finish()
}

// 独立于页签建立索引，保留列义、原段号和端到端段标题。NFKC 同时处理上下标、全角字符。
function normalize(value) {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/[\s/·_()（）+−-]/g, '')
}
const aliases = [
  [/降雨|雨高|雨致.*XPD|雨衰/i, '降雨衰减 雨衰 rain fade attenuation'],
  [/pfd|通量/i, 'pfd 功率通量密度 power flux density'],
  [/功放|paRecommendation|selectedPower/i, '功放 功率放大器 hpa amplifier'],
  [/可用度|availability/i, '可用度 可用率 availability uptime'],
  [/可见率|visibility|visiblefrac/i, '可见率 互视率 可见度 visibility'],
  [/衰减|attenuation/i, '衰减 attenuation'],
  [/余量|margin/i, '余量 裕量 margin'],
  [/noise|噪声/i, '噪声 噪温 noise'],
  [/eirp/i, 'eirp 等效全向辐射功率'],
  [/upc|功控/i, '功控 上行功率控制 upc'],
  [/rtt|delay|时延/i, '时延 延迟 delay'],
  [/带宽|bandwidth/i, '带宽 bandwidth bw'],
  [/功带比|powerBandwidthRatio/i, '功率占用率/带宽占用率 功带比'],
  [/g\/t|gOverT/i, 'g/t gt 品质因数'],
  [/C\/\(N₀\+I₀\)/i, 'c/n0 cn₀'],
  [/C\/\(N\+I\)|C\/N/i, 'c/n 载噪比'],
  [/Eb\/\(N₀/i, 'eb/n0'], [/Es\/\(N₀/i, 'es/n0'],
  [/symbol|符号/i, '符号 码元 symbol'],
  [/hpbw|半功率/i, '波束宽度 hpbw'],
  [/工作点|applied|operating/i, '工作点 operating'],
  [/干扰|interference/i, '干扰 interference']
]
export function budgetIndex(segments, lang, orbit = []) {
  const t = lbDocT(lang)
  const index = []
  const geometry = orbit.flat()
  const geometryNames = geometry.some(s => s.id === 'orbitRange') ? ['星间几何', 'ISL geometry'] : ['卫星几何', 'Satellite geometry']
  const originals = new Map()
  for (const s of [...segments, ...geometry]) {
    const extraGeometry = geometry.includes(s)
    const heads = waterfallHeads(s).map(t)
    const source = (s.no ? '§' + s.no + ' ' : '') + s.title
    let section = ''
    for (const r of s.rows) {
      if (['head', 'shead'].includes(r.kind)) { section = r.label; continue }
      // 一些干扰分项的历史键叫 *CN0Result，物理含义却是 C/I₀。技术键不作模糊匹配。
      const names = [r.key, r.label, r.labelEn].filter(Boolean).join(' ')
      const extra = aliases.filter(([re]) => re.test(names + ' ' + r.id)).map(([, a]) => a)
      const keys = [names, ...extra, section, s.title, s.titleZh, s.titleEn, ...heads].map(normalize)
      if (extraGeometry) {
        keys.push(...geometryNames.map(normalize))
        // 与预算重复的量只追加查找别名，保留原表编号和列义。
        const existing = originals.get(r.id)
        if (existing) { existing.keys.push(...keys); continue }
      }
      const u = unit(r) || (r.timestamp && s.tzLabel) || ''
      const values = columns.slice(0, s.cols).map((name, i) => ({
        ...cell(r, i), head: heads[i], unit: r.colUnits?.[i] || u, empty: r[name] == null || r[name] === ''
      }))
      const location = [s.no && '§' + s.no, s.title.replace(/[（(].*$/, '').trim(), section].filter(Boolean).join(' ')
      index.push({
        keys, id: r.id, label: r.label, source, location, values, unit: u, gt: /g\/t|gOverT/i.test(names),
        directional: s.cols === 2 && !s.heads?.length
      })
      if (geometry.length && !extraGeometry && s.role !== 'cascade') originals.set(r.id, index.at(-1))
    }
  }
  return index
}

export function searchBudget(index, query) {
  const parts = query.trim().split(/\s+/).map(normalize).filter(Boolean)
  if (!parts.length) return []
  return index.filter(item => parts.every(q => q === 'gt' ? item.gt : item.keys.some(k => k.includes(q))))
}

// 检索仍逐项进行。仅当两个方向都命中时合列，定向检索不带出另一侧。
export function searchRows(hits, lang) {
  const up = hits.find(r => r.id === 'uplinkRainXPDResult')
  const down = hits.find(r => r.id === 'downlinkRainXPDResult')
  if (!up || !down || up.source !== down.source || up.unit !== down.unit) return hits
  const t = lbDocT(lang)
  const estimated = [up, down].some(r => /估算|estimated/i.test(r.label))
  const pair = { ...up, label: estimated
    ? (lang === 'en' ? 'Rain XPD (includes estimates)' : '雨致 XPD（含估算）')
    : (lang === 'en' ? 'Predicted rain XPD' : '雨致 XPD（预测）'),
    directional: true, values: [{ ...up.values[0], head: t('上行') }, { ...down.values[0], head: t('下行') }] }
  return hits.filter(r => r !== down).map(r => {
    if (r === up) return pair
    if (r.id !== 'rainNoiseTempResult') return r
    return { ...r, directional: true, values: [
      { ...blank, head: t('上行') }, { ...r.values[0], head: t('下行') }
    ] }
  })
}
