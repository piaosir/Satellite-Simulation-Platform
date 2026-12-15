// 报告生成服务（主进程，Node）。从链路结果生成 Word / Excel；返回 Buffer 由调用方写盘。
// 移植自小程序云函数（docx / exceljs）。PDF 因需内嵌中文字体，后续单独处理。
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
  HeadingLevel, WidthType, AlignmentType, BorderStyle, TableLayoutType, VerticalAlign,
  Tab, TabStopType, BookmarkStart, BookmarkEnd, BuilderElement
} = require('docx')
const ExcelJS = require('exceljs')
const { numericReading, paginateEngineeringSheet, metricColumns, capacityMatrixParts, slaMatrixTables, matrixColumns,
  fitReferenceRows, writeReferenceHeader } = require('./reportEngineering')
const adaptiveUnits = require('../../packages/core/utils/adaptiveUnits.js')
// 列宽/行高自适应：各表的宽高常数按「常见内容」定，遇到长站名 / 长标签 / 英文导出会被截断，
// 故写盘前整本过一遍，只把装不下的列与行放大到刚好装下（只增不减，版式不变）。
const { autofitBook, maxLineUnits } = require('./reportAutofit')

const { prepareBudgetDetails, briefRows } = require('./reportBudget')
const { resultNumber: rawResult } = require('../../packages/core/utils/budgetMetrics')
const { primaryUrl, referenceRows, referencesById, wordReferences, appendExcelReferences } = require('./references')

function brief(payload) {
  const { params = {}, meta = {}, results } = payload
  const en = payload.lang === 'en'
  return {
    title: meta.title || (en ? 'Satellite Link Budget Report' : '卫星链路预算报告'),
    sheet: en ? 'Link Budget' : '链路预算',
    head: [en ? 'Parameter' : '环节', en ? 'Value' : '数值', strFor(payload.lang).unit],
    context: [(en ? 'Satellite ' : '卫星 ') + (params.satelliteName || '—'),
      new Date().toLocaleString(en ? 'en-US' : 'zh-CN')].join(' · '),
    refs: referencesById(['ITU-R P.525-5', 'ITU-R P.618-14', 'ITU-R P.676-13', 'ITU-R P.837-8',
      'ITU-R P.838-3', 'ITU-R P.840-9', 'ITU-R P.839-4',
      ...(results?.uplinkAirborne || results?.downlinkAirborne ? ['ITU-R P.2041-1'] : []),
      ...(results?.uplinkRainExtrapolated || results?.downlinkRainExtrapolated ? ['ITU-R P.1057-7'] : [])], payload.lang)
  }
}

function briefRow(values, header = false, section = false) {
  return new TableRow({ tableHeader: header, cantSplit: true, children: values.map((value, i) => new TableCell({
    width: { size: [62, 22, 16][i], type: WidthType.PERCENTAGE },
    margins: { left: 70, right: 70 },
    children: [new Paragraph({
      keepNext: header || section, alignment: i === 1 ? AlignmentType.RIGHT : AlignmentType.LEFT,
      children: [new TextRun({ text: String(value ?? ''), bold: header || section, size: 20 })]
    })]
  })) })
}

async function buildWord(payload) {
  const b = brief(payload)
  const doc = new Document({
    styles: wordStyles(),
    sections: [{
      children: [
        new Paragraph({ text: b.title, heading: HeadingLevel.HEADING_1 }),
        new Paragraph({ children: [new TextRun({ text: b.context, size: 18, color: '666666' })] }),
        new Paragraph({ text: '' }),
        new Table({ width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [briefRow(b.head, true), ...briefRows(payload).map((r) => briefRow([r.label, r.value, r.unit], false, r.section))] }),
        new Paragraph({ text: '' }),
        ...wordReferences(b.refs, payload.lang === 'en', true)
      ]
    }]
  })
  return Packer.toBuffer(doc)
}

async function buildExcel(payload) {
  const b = brief(payload)
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet(b.sheet)
  ws.mergeCells('A1:C1')
  ws.getCell('A1').value = b.title
  ws.getCell('A1').font = { name: FNT, size: 14, bold: true }
  ws.mergeCells('A2:C2')
  ws.getCell('A2').value = b.context
  ws.addRow([])
  ws.addRow(b.head).font = { name: FNT, bold: true }
  ws._engineeringKeep = []
  for (const r of briefRows(payload, { excel: true })) {
    const row = ws.addRow([r.label, null, r.unit])
    if (r.section) ws._engineeringKeep.push([row.number, row.number + 1])
    else numericReading(row.getCell(2), r.value, r.raw)
    row.font = { name: FNT, bold: !!r.section }
  }
  ws.columns = [{ width: 27 }, { width: 11 }, { width: 13 }]
  appendExcelReferences(ws, b.refs, payload.lang === 'en')
  fitReferenceRows(ws, 1)
  ws.pageSetup = { ...ws.pageSetup, paperSize: 9, orientation: 'portrait', fitToWidth: 1, fitToHeight: 0,
    printTitlesRow: '1:4', printArea: 'A1:C' + ws.rowCount }
  paginateEngineeringSheet(ws)
  return applyBookFont(wb).xlsx.writeBuffer()
}

// ===== 链路预算工作台的表格件（供交付级报告复用）=====
// 这一段维护三样东西：链路汇总的指标矩阵（summaryRows / summaryMetrics，横表与纵表都由它转置而来）、
// 瀑布段的三线表表体（writeSegmentBlocks，与屏幕「详细预算」同一份 segments），以及 NGSO / 再生式的
// 「几何关系」STK 版式表。报告的装配在文件末尾的 buildReportWorkbook。
// 标签中英文由 lang('zh'|'en') 控制；瀑布段的标签翻译在 packages/core 的 waterfallBuilder.js 的 WF_DICT
// （与结果区实时瀑布同源，避免两处译法不一致），此文件只维护汇总/几何表自己的列头译法。
// 导出文档字体（模板《技术文档标准模板.docx》口径，也是用户明确要求）：
// 西文与数字一律 Times New Roman；中文正文宋体、中文标题与题注黑体。
// 字体常量与 xlsx 的中西文归位同出一处（electron/services/xlsxFont.js）——通用表格导出也用那一份
const { FNT, SONG, HEI, TITLE, hasCjk, applyBookFont } = require('./xlsxFont')
// CJK 是「这格是中文正文」的语义别名（本文件里用得极多，故保留旧名）
const CJK = SONG

// Word（docx）的字体分「西文 / 东亚」两栏，故分别指定：西文 Times New Roman、中文宋体。
// 正文默认样式 + 各级标题都要指（标题默认吃主题字体 Calibri Light，不覆盖会漏网）。
// 主窗口旧页 buildWord 使用模板字体。日凌时间表的中文面随结果区。
function wordStyles(fonts) {
  const F = fontsOf({ fonts })
  const run = { font: { ascii: F.latin, hAnsi: F.latin, cs: F.latin, eastAsia: F.cjkBody } }
  return {
    default: {
      document: { run }, title: { run },
      heading1: { run }, heading2: { run }, heading3: { run },
      heading4: { run }, heading5: { run }, heading6: { run }
    }
  }
}

const MED = { style: 'medium', color: { argb: 'FF000000' } }
const THIN = { style: 'thin', color: { argb: 'FF000000' } }
const HAIR = { style: 'hair', color: { argb: 'FF999999' } }

// 中英文字符串表（链路汇总表头/标题等）。英文措辞对齐卫星通信工程报告的学术/行业惯用语，并与
// WF_DICT（瀑布详情表）的译法保持一致（如 Allocated Bandwidth / Link Margin / System Availability 等），
// 避免同一份工作簿里术语不统一。
const STR = {
  zh: {
    // 汇总表头两行：载波套的标准 + 调制编码（文本行，不参与单位自适应）
    carrierStd: '标准', modcod: '调制编码',
    paRecW: '功放建议功率 (W)', paRecDbw: '功放建议功率电平 (dBW)', paActW: '功放工作输出功率 (W)',
    linkMargin: '链路余量 (dB)', allocBw: '分配带宽 (kHz)', powerBw: '功率等效带宽 (kHz)',
    bwUsage: '带宽占用率 (%)', pwUsage: '功率占用率 (%)',
    upCN: '上行 C/(N+I) (dB)', downCN: '下行 C/(N+I) (dB)', totalCN: '合计 C/(N+I) (dB)', thresholdCN: '门限 C/N (dB)',
    ebno: 'Eb/(N₀+I₀) (dB)', esno: 'Es/(N₀+I₀) (dB)', snr: 'SNR (dB)', psd: '下行 EIRP 谱密度 (dBW/Hz)', avail: '系统可用度 (%)', availUp: '上行可用度 (%)',
    specEff: '频谱效率 (bit/s/Hz)', capacity: '容量 (Mbit/s)',
    calcFailed: '计算失败：',
    capHeader: (n, failed) => `容量汇总（${n} 条链路${failed ? ` · ${failed} 条失败已排除` : ''}）`,
    totalCap: '总容量', totalBw: '总带宽', totalPbw: '总功率等效带宽', avgEff: '平均频谱效率',
    param: '参数', uplink: '上行', downlink: '下行', total: '合计', value: '数值', unit: '量纲',
    // 再生式各体制汇总表专属列头（上行/下行/星间微波/星间激光按信号流向裁剪，避免整列空白）
    satGtDn: '收信站 G/T (dB/K)', satEirpDn: '下行载波 EIRP (dBW)', availDown: '下行可用度 (%)',
    islFreq: '星间频率 (GHz)', islDist: '星间距离 (km)', islTxEirp: '发射卫星 EIRP (dBW)',
    islRxGt: '接收卫星 G/T (dB/K)', islCN: '星间 C/(N+I) (dB)', islVis: '互视可见度 (%)', availSys: '系统可用度 (%)',
    laserDist: '星间距离 (km)', laserTxPower: '发射光功率 (dBm)', laserPrx: '接收光功率 (dBm)',
    laserPreq: '所需接收功率 (dBm)', laserDoppler: '相干多普勒 (GHz)', dataRate: '信息比特率 (kbit/s)',
    // 端到端（第四窗）汇总列头：链是一串节点，指标按「构成 → 逐跳结算 → 链级性能 → 时延」四段排
    e2eNodes: '节点数', e2eHops: '跳数', e2eSegs: '段数', e2eWeakest: '最小余量跳',
    e2eWeakCN: '最弱跳 C/(N+I) (dB)', e2eMargin: '端到端余量 (dB)', e2eBer: '端到端 BER',
    e2eOutage: '年中断 (min)', e2ePropDelay: '传播时延 (ms)', e2eProcDelay: '处理时延 (ms)', e2eDelay: '端到端时延 (ms)',
    geo: {
      sheetName: '几何关系',
      title: 'NGSO 卫星—地球站几何关系报告',
      subtitle: (sat, prop, date) => `卫星 ${sat} · 传播器 ${prop} · ${date}`,
      attrHead: '场景与轨道属性',
      kSat: '卫星', kProp: '传播器', kFrame: '坐标系', kEpoch: '场景历元 t0', kHorizon: '搜索时窗', kTimeSys: '时标',
      frameVal: 'TEME（轨道传播）· WGS84 椭球（站址）', timeSysVal: 'UTCG（协调世界时·格里高利）',
      elemHead: '轨道根数', elemStatic: '历元静态', elemVirtual: '虚拟圆轨道',
      a: '半长轴 a', e: '偏心率 e', i: '倾角 i', raan: '升交点赤经 Ω', argp: '近地点幅角 ω', ma: '平近点角 M',
      mm: '平均运动 n', period: '轨道周期 T', peri: '近地点高度', apo: '远地点高度', norad: '卫星编号 (NORAD)',
      accHead: '互视访问窗口（两站同刻可见）',
      accNo: '#', accLink: '链路', accPair: '发信站 → 收信站',
      accStart: '起始 (UTCG)', accStop: '结束 (UTCG)', accDur: '持续 (min)', accTypical: '典型时刻 t* (UTCG)',
      accClip: ' (clipped)',
      accNA: '手动 / 静态轨道：几何为历元无关的最差工况或星下点静态几何，无时间访问窗口。',
      aerHead: '站星几何（斜距 / 仰角 / 覆盖）',
      aerLink: '链路', aerDir: '方向', aerStn: '地球站', aerLat: '纬度 (°)', aerLon: '经度 (°)', aerMinEl: '最低仰角 (°)',
      aerEl: '仰角 (°)', aerRange: '斜距 (km)', aerSatAlt: '卫星高度 (km)', aerHalf: '覆盖半角 (°)', aerCovR: '覆盖半径 (km)', aerPass: '过境时长 (min)',
      dirUp: '↑ 上行', dirDn: '↓ 下行', resident: '∞',
      dynHead: '卫星运动与多普勒',
      dynLink: '链路', dynVi: '轨道速度·惯性 (km/s)', dynVg: '相对地面速度 (km/s)',
      dynDu: '上行多普勒 (kHz)', dynDd: '下行多普勒 (kHz)', dynDelay: '单程时延 (ms)', dynEst: ' ·估算',
      infeasHead: '不可行链路', infeasReason: '原因',
      foot: '几何口径：选星取单一典型时刻 t*（SGP4/SDP4 同一物理瞬间，两站同刻可见、仰角尽量贴近各自最低）；手动圆轨道取每站「≥ 自身最低仰角」处的最大斜距（闭式球面）。覆盖半角 λ = arccos((Re/r)·cosε) − ε，覆盖半径 = Re·λ，过境时长 = 2λ/|ω_s − ω_E·cos i|。Re = 6378.137 km，μ = 398600.4418 km³/s²。'
    }
  },
  en: {
    carrierStd: 'Standard', modcod: 'MODCOD',
    paRecW: 'Recommended PA Power (W)', paRecDbw: 'Recommended PA power level (dBW)', paActW: 'Actual PA Output (W)',
    linkMargin: 'Link Margin (dB)', allocBw: 'Allocated Bandwidth (kHz)', powerBw: 'Power-equivalent bandwidth (kHz)',
    bwUsage: 'Bandwidth Usage Ratio (%)', pwUsage: 'Power Usage Ratio (%)',
    upCN: 'Uplink C/(N+I) (dB)', downCN: 'Downlink C/(N+I) (dB)', totalCN: 'Combined C/(N+I) (dB)', thresholdCN: 'Threshold C/N (dB)',
    ebno: 'Eb/(N₀+I₀) (dB)', esno: 'Es/(N₀+I₀) (dB)', snr: 'SNR (dB)', psd: 'Downlink EIRP spectral density (dBW/Hz)', avail: 'System Availability (%)', availUp: 'Uplink Availability (%)',
    specEff: 'Spectral Efficiency (bit/s/Hz)', capacity: 'Capacity (Mbit/s)',
    calcFailed: 'Calculation Failed: ',
    capHeader: (n, failed) => `Capacity Summary (${n} link${n > 1 ? 's' : ''}${failed ? `, ${failed} failed excluded` : ''})`,
    totalCap: 'Total Capacity', totalBw: 'Total Bandwidth', totalPbw: 'Total Power-equivalent bandwidth', avgEff: 'Average Spectral Efficiency',
    param: 'Parameter', uplink: 'Uplink', downlink: 'Downlink', total: 'Total', value: 'Value', unit: 'Dimension',
    // Per-scheme regenerative summary column heads (trimmed by signal flow to avoid all-blank columns)
    satGtDn: 'Rx Station G/T (dB/K)', satEirpDn: 'Downlink carrier EIRP (dBW)', availDown: 'Downlink Availability (%)',
    islFreq: 'ISL Frequency (GHz)', islDist: 'Inter-Sat Range (km)', islTxEirp: 'Tx Sat EIRP (dBW)',
    islRxGt: 'Rx Sat G/T (dB/K)', islCN: 'ISL C/(N+I) (dB)', islVis: 'Mutual Visibility (%)', availSys: 'System Availability (%)',
    laserDist: 'Inter-Sat Range (km)', laserTxPower: 'Tx Optical Power (dBm)', laserPrx: 'Rx Optical Power (dBm)',
    laserPreq: 'Required Rx Power (dBm)', laserDoppler: 'Coherent Doppler (GHz)', dataRate: 'Information bit rate (kbit/s)',
    // End-to-end (fourth workbench) summary column heads
    e2eNodes: 'Nodes', e2eHops: 'Hops', e2eSegs: 'Segments', e2eWeakest: 'Minimum-margin hop',
    e2eWeakCN: 'Weakest-Hop C/(N+I) (dB)', e2eMargin: 'End-to-End Margin (dB)', e2eBer: 'End-to-End BER',
    e2eOutage: 'Annual Outage (min)', e2ePropDelay: 'Propagation Delay (ms)', e2eProcDelay: 'Processing Delay (ms)', e2eDelay: 'End-to-End Delay (ms)',
    geo: {
      sheetName: 'Geometry',
      title: 'NGSO Satellite–Facility Geometry Report',
      subtitle: (sat, prop, date) => `Satellite ${sat} · Propagator ${prop} · ${date}`,
      attrHead: 'Scenario & Orbit Attributes',
      kSat: 'Satellite', kProp: 'Propagator', kFrame: 'Coordinate Frame', kEpoch: 'Scenario Epoch t0', kHorizon: 'Search Horizon', kTimeSys: 'Time System',
      frameVal: 'TEME (orbit) · WGS84 ellipsoid (facility)', timeSysVal: 'UTCG (UTC · Gregorian)',
      elemHead: 'Orbital Elements', elemStatic: 'Epoch', elemVirtual: 'Virtual Circular',
      a: 'Semi-major Axis a', e: 'Eccentricity e', i: 'Inclination i', raan: 'RAAN Ω', argp: 'Arg. of Perigee ω', ma: 'Mean Anomaly M',
      mm: 'Mean Motion n', period: 'Orbital Period T', peri: 'Perigee Altitude', apo: 'Apogee Altitude', norad: 'Satellite (NORAD)',
      accHead: 'Mutual-Visibility Access (Both Stations Simultaneously Visible)',
      accNo: '#', accLink: 'Link', accPair: 'Tx → Rx',
      accStart: 'Start (UTCG)', accStop: 'Stop (UTCG)', accDur: 'Duration (min)', accTypical: 'Typical Instant t* (UTCG)',
      accClip: ' (clipped)',
      accNA: 'Manual / static orbit: epoch-independent worst-case or sub-satellite static geometry — no time-domain access window.',
      aerHead: 'Satellite Geometry (Range / Elevation / Coverage)',
      aerLink: 'Link', aerDir: 'Dir', aerStn: 'Facility', aerLat: 'Lat (°)', aerLon: 'Lon (°)', aerMinEl: 'Min El (°)',
      aerEl: 'Elevation (°)', aerRange: 'Range (km)', aerSatAlt: 'Sat Alt (km)', aerHalf: 'Cov. Half-Angle (°)', aerCovR: 'Cov. Radius (km)', aerPass: 'Max Pass (min)',
      dirUp: '↑ Up', dirDn: '↓ Dn', resident: '∞',
      dynHead: 'Satellite Dynamics & Doppler',
      dynLink: 'Link', dynVi: 'Orbital Vel · Inertial (km/s)', dynVg: 'Ground-Relative Vel (km/s)',
      dynDu: 'Uplink Doppler (kHz)', dynDd: 'Downlink Doppler (kHz)', dynDelay: 'One-Way Delay (ms)', dynEst: ' · est.',
      infeasHead: 'Infeasible Links', infeasReason: 'Reason',
      foot: "Geometry basis: selected satellites use a single typical instant t* (same physical SGP4/SDP4 moment, both stations visible with elevations near their minimums); manual circular orbits use each station's max slant range at its own min elevation (closed-form spherical). Coverage half-angle λ = arccos((Re/r)·cosε) − ε, coverage radius = Re·λ, max pass = 2λ/|ω_s − ω_E·cos i|. Re = 6378.137 km, μ = 398600.4418 km³/s²."
    }
  }
}
const strFor = (lang) => (lang === 'en' ? STR.en : STR.zh)

// 再生式「几何关系」sheet 专属文案（复用 STR.geo 的属性/根数/AER/多普勒列头，仅补再生式特有措辞）：
// 地面—空间（上行/下行）与 空间—空间（星间微波/激光）两套版式各取所需。
const RGEO = {
  zh: {
    groundTitle: (isUp) => `再生式${isUp ? '上行' : '下行'} 卫星—地球站 几何关系报告`,
    spaceTitle: (isLaser) => `再生式星间链路（${isLaser ? '激光' : '微波'}） 两星几何关系报告`,
    subGround: (sat, prop, date) => `卫星 ${sat} · 传播器 ${prop} · ${date}`,
    subSpace: (grp, extra, prop, date) => `卫星群 ${grp} · ${extra} · 传播器 ${prop} · ${date}`,
    staUp: '发信站', staDn: '收信站', station: '地球站',
    frameGround: 'TEME（轨道传播）· WGS84 椭球（站址）', frameSpace: 'TEME（轨道传播）· ECEF 地心（星间几何）',
    // 地面—空间：访问窗口 / AER / 多普勒
    accHead: '访问窗口（满足最低仰角的全部过境）',
    accNo: '#', accLink: '链路', accStart: '起始 (UTCG)', accStop: '结束 (UTCG)', accDur: '持续 (min)',
    accPeakEl: '峰值仰角 (°)', accPeakRange: '峰值斜距 (km)', accPeak: '峰值时刻 (UTCG)',
    accNAg: '手动圆轨道 / 静态星：几何为历元无关最差工况或星下点静态几何，无时间访问窗口。',
    aerHead: '站星几何（最差工况：斜距 / 仰角 / 覆盖）',
    dynHead: '卫星运动与多普勒', dynSat: '卫星', dynDop: '最大多普勒 (kHz)', dynDelay: '单程时延 (ms)',
    // 空间—空间：属性 / 两星根数 / 互视窗 / 最差几何 / 两星运动
    kAtm: '大气余量', kBlock: 'LOS 遮挡半径 R_block', kIslFreq: '星间频率', kLambda: '波长 λ',
    elem2Head: '两星轨道根数', endTx: '发射星', endRx: '接收星', end: '端', sat: '卫星',
    pairArrow: (a, b) => `${a} → ${b}`,
    mAccHead: '互视访问窗口（两星同刻互视）', mAccPair: '发射星 → 接收星', mAccMaxR: '窗口最大距离 (km)',
    mAccNA: '手动圆轨道 / 快照星：几何为历元无关最差工况，无时间访问窗口。',
    worstHead: '星间几何（最差工况）', wPair: '发射星 → 接收星', wRange: '星间距离 (km)',
    wTxAlt: '发射星高度 (km)', wRxAlt: '接收星高度 (km)', wCentral: '地心夹角 (°)', wGraz: 'LOS 掠地高度 (km)',
    wDelay: '单程时延 (ms)', wRR: '距离变化率 (km/s)', wDopRf: '最大多普勒 (kHz)', wDopOpt: '相干多普勒 Δf (GHz)', wVis: '互视可见度 (%)',
    dyn2Head: '两星运动（惯性系 / 相对地面速度）', dTxVi: '发射星·惯性 (km/s)', dRxVi: '接收星·惯性 (km/s)',
    dTxVg: '发射星·对地 (km/s)', dRxVg: '接收星·对地 (km/s)', dRR: '距离变化率 (km/s)',
    a: '半长轴 a (km)', e: '偏心率 e', i: '倾角 i (°)', raan: 'Ω (°)', period: '周期 T (min)',
    peri: '近地点 (km)', apo: '远地点 (km)', norad: 'NORAD',
    footGround: '几何口径：选星取单一典型时刻 t*（SGP4/SDP4 同一物理瞬间，站星仰角贴近最低仰角）；手动圆轨道取「≥ 最低仰角」处的最大斜距（闭式球面）；静态星取星下点固定几何。覆盖半角 λ = arccos((Re/r)·cosε) − ε，覆盖半径 = Re·λ，过境时长 = 2λ/|ω_s − ω_E·cos i|。多普勒取全时窗峰值径向速率 × f/c。Re = 6378.137 km。',
    footSpace: '几何口径：双星各自 SGP4/SDP4 传播至 ECEF，星间距离/掠地/夹角取互视样本中最大星间距离（最大 FSL → 最差工况）；距离变化率取全时窗峰值（中心差分，帧无关）。互视判据：LOS 线段最近地心距 ≥ Re + 大气余量（R_block）。微波多普勒 = |ṙ|·f/c；激光相干多普勒 Δf = |ṙ|·c/λ ÷ ... 取光频 c/λ 折算。Re = 6378.137 km。'
  },
  en: {
    groundTitle: (isUp) => `Regenerative ${isUp ? 'Uplink' : 'Downlink'} Satellite–Facility Geometry Report`,
    spaceTitle: (isLaser) => `Regenerative Inter-Satellite (${isLaser ? 'Laser' : 'Microwave'}) Two-Body Geometry Report`,
    subGround: (sat, prop, date) => `Satellite ${sat} · Propagator ${prop} · ${date}`,
    subSpace: (grp, extra, prop, date) => `Constellation ${grp} · ${extra} · Propagator ${prop} · ${date}`,
    staUp: 'Tx Station', staDn: 'Rx Station', station: 'Facility',
    frameGround: 'TEME (orbit) · WGS84 ellipsoid (facility)', frameSpace: 'TEME (orbit) · ECEF geocentric (inter-sat)',
    accHead: 'Access Windows (All Passes Above Min Elevation)',
    accNo: '#', accLink: 'Link', accStart: 'Start (UTCG)', accStop: 'Stop (UTCG)', accDur: 'Duration (min)',
    accPeakEl: 'Peak El (°)', accPeakRange: 'Peak Range (km)', accPeak: 'Peak Instant (UTCG)',
    accNAg: 'Manual circular / static satellite: epoch-independent worst-case or sub-satellite static geometry — no time-domain access window.',
    aerHead: 'Satellite Geometry (Worst Case: Range / Elevation / Coverage)',
    dynHead: 'Satellite Dynamics & Doppler', dynSat: 'Satellite', dynDop: 'Max Doppler (kHz)', dynDelay: 'One-Way Delay (ms)',
    kAtm: 'Atmospheric Margin', kBlock: 'LOS Block Radius R_block', kIslFreq: 'ISL Frequency', kLambda: 'Wavelength λ',
    elem2Head: 'Two-Body Orbital Elements', endTx: 'Tx Sat', endRx: 'Rx Sat', end: 'End', sat: 'Satellite',
    pairArrow: (a, b) => `${a} → ${b}`,
    mAccHead: 'Mutual-Visibility Access (Both Satellites Simultaneously Visible)', mAccPair: 'Tx Sat → Rx Sat', mAccMaxR: 'Window Max Range (km)',
    mAccNA: 'Manual circular / snapshot satellite: epoch-independent worst-case — no time-domain access window.',
    worstHead: 'Inter-Satellite Geometry (Worst Case)', wPair: 'Tx Sat → Rx Sat', wRange: 'Inter-Sat Range (km)',
    wTxAlt: 'Tx Sat Alt (km)', wRxAlt: 'Rx Sat Alt (km)', wCentral: 'Geocentric Angle (°)', wGraz: 'LOS Graze Alt (km)',
    wDelay: 'One-Way Delay (ms)', wRR: 'Range Rate (km/s)', wDopRf: 'Max Doppler (kHz)', wDopOpt: 'Coherent Doppler Δf (GHz)', wVis: 'Mutual Visibility (%)',
    dyn2Head: 'Two-Body Dynamics (Inertial / Ground-Relative Velocity)', dTxVi: 'Tx · Inertial (km/s)', dRxVi: 'Rx · Inertial (km/s)',
    dTxVg: 'Tx · Ground (km/s)', dRxVg: 'Rx · Ground (km/s)', dRR: 'Range Rate (km/s)',
    a: 'Semi-major a (km)', e: 'Ecc. e', i: 'Incl. i (°)', raan: 'Ω (°)', period: 'Period T (min)',
    peri: 'Perigee (km)', apo: 'Apogee (km)', norad: 'NORAD',
    footGround: 'Geometry basis: selected satellites use a single typical instant t* (same SGP4/SDP4 moment, elevation near min); manual circular orbits use max slant range at min elevation (closed-form spherical); static satellites use fixed sub-satellite geometry. Coverage half-angle λ = arccos((Re/r)·cosε) − ε, radius = Re·λ, max pass = 2λ/|ω_s − ω_E·cos i|. Doppler = window-peak range rate × f/c. Re = 6378.137 km.',
    footSpace: 'Geometry basis: each satellite propagated by SGP4/SDP4 to ECEF; inter-sat range / graze / angle taken at the max inter-sat range among mutually visible samples (max FSL → worst case); range rate is the window peak (central difference, frame-independent). Visibility: LOS segment min geocentric distance ≥ Re + atmospheric margin (R_block). Microwave Doppler = |ṙ|·f/c; laser coherent Doppler Δf uses optical frequency c/λ. Re = 6378.137 km.'
  }
}
const rgeoFor = (lang) => (lang === 'en' ? RGEO.en : RGEO.zh)

function setRowBorder(ws, rowNumber, fromCol, toCol, edges) {
  for (let c = fromCol; c <= toCol; c++) {
    const cell = ws.getCell(rowNumber, c)
    const b = Object.assign({}, cell.border)
    if (edges.top) b.top = edges.top
    if (edges.bottom) b.bottom = edges.bottom
    cell.border = b
  }
}
// 数字单元格：能转数字则存数字（右对齐、可排序/计算），否则原样（'—'/'✕'/字符串）
function numOrText(v) {
  if (v === undefined || v === null || v === '' || v === '—' || v === '✕') return v == null ? '' : v
  const n = Number(v)
  return Number.isFinite(n) && String(v).trim() !== '' ? n : v
}

// 速率直接取本载波的信息速率，避免以已舍入的频谱效率和带宽反算。
function capKbpsOf(d) {
  return rawResult(d, 'infoRateResult') ?? NaN
}
// 汇总块自适应单位（与工作台 UI 同规则）：容量 kbps→Mbps→Gbps；带宽 kHz→MHz→GHz
function fmtCapText(kbps) {
  const n = Number(kbps)
  if (!isFinite(n) || n <= 0) return '0 kbit/s'
  if (n >= 1e6) return (n / 1e6).toFixed(3) + ' Gbit/s'
  if (n >= 1e3) return (n / 1e3).toFixed(3) + ' Mbit/s'
  return n.toFixed(n >= 100 ? 1 : 2) + ' kbit/s'
}
function fmtBwText(khz) {
  const n = Number(khz)
  if (!isFinite(n) || n <= 0) return '0 kHz'
  if (n >= 1e6) return (n / 1e6).toFixed(3) + ' GHz'
  if (n >= 1e3) return (n / 1e3).toFixed(3) + ' MHz'
  return n.toFixed(n >= 100 ? 1 : 3) + ' kHz'
}

// —— 汇总表头两行：标准 / 调制编码（四窗同列）——
// 「标准」引擎不认识（选一条 MODCOD 只是把八个值整套填进表单，见 utils/modcodTables.js），故由各窗
// 从载波表单带来（link.carrier.stds，端到端逐跳一份，见 shared/useLbReport.js）；「调制编码」取引擎回显——
// 与详细预算「载波」段同一组出参（modulationResult / fecResult），表里写的一定是这次真正算过的那一档，
// 用户套完 MODCOD 又手改调制的情形也如实。
// 3GPP 行前缀体制内序号（NR 的 MCS 序号 / NB-IoT 的 I_TBS）；NB-IoT 的码率是引擎按当前 I_SF / I_RU
// 现算的有效码率（MODCOD 表那一列只是 I_SF/I_RU = 0 那一格的值），口径同 waterfallBuilder 的载波段。
function modcodTextOf(d, lang) {
  if (!d) return ''
  const ntn = !!d.phyKindResult, nr = d.phyKindResult === 'nr'
  const mod = String(d.modulationResult == null ? '' : d.modulationResult).trim()
  const fecRaw = (ntn && !nr) ? d.phyCodeRateResult : d.fecResult
  const fec = String(fecRaw == null ? '' : fecRaw).trim()
  const mcs = String((lang === 'en' ? d.phyMcsEnResult : d.phyMcsResult) || '').trim()
  // NR 的回显是「表1 · MCS 7」，表名已由「标准」行说了，这里只留 MCS 序号；NB-IoT 回显的是 I_TBS 本身
  const idx = !ntn || !mcs ? '' : (nr ? mcs.split('·').pop().trim() : 'I_TBS ' + mcs)
  const mf = [mod, fec].filter(Boolean).join(' ')
  return [idx, mf].filter(Boolean).join(' · ')
}
// 一条链路的逐跳出参：端到端的 data.carriers[] 一跳一份（再生节点之后可换调制），其余体制就是 data 本身
const carrierSegsOf = (d) => (d && Array.isArray(d.carriers) && d.carriers.length ? d.carriers : [d])
// 逐跳文本并成一格：各跳相同写一次，不同按跳序用「 / 」并列，缺值写「—」
function joinSegs(list) {
  const arr = (list || []).map((s) => (s == null || String(s).trim() === '' ? '—' : String(s).trim()))
  if (!arr.length) return '—'
  return arr.every((s) => s === arr[0]) ? arr[0] : arr.join(' / ')
}
function carrierIdRows(t, lang) {
  return [
    { label: t.carrierStd, text: true, get: (l) => joinSegs((l && l.carrier && l.carrier.stds) || []) },
    { label: t.modcod, text: true, get: (l) => joinSegs(l && l.data ? carrierSegsOf(l.data).map((d) => modcodTextOf(d, lang)) : []) }
  ]
}

// 摘要与矩阵分别携带显示串和同单位未舍入值。新增派生项只从共享明细取数。
const field = (label, key, digits) => ({ label, key, digits, raw: (l) => rawResult(l.data, key) })
const detailRow = (l, id, group = 'availability') => l.segments?.find((s) => s.id === group)?.rows.find((r) => r.id === id)
const fromDetail = (label, id, digits) => ({
  label, key: id, digits, optional: true,
  raw: (l) => detailRow(l, id)?.rawUp ?? detailRow(l, id)?.num ?? null
})
const capacityMetric = (t) => ({ label: t.capacity, digits: 3, raw: (l) => capKbpsOf(l.data) / 1000 })
function regenSummaryRows(t, mode, lang) {
  const en = lang === 'en'
  const margin = field(t.linkMargin, 'linkmargin', 2)
  if (mode === 'laser') return [
    field(t.laserDist, 'laserDistResult'), field(t.laserTxPower, 'laserTxPowerResult'),
    field(t.laserPrx, 'laserPrxResult', 2), field(t.laserPreq, 'laserPreqResult', 2), margin,
    field(t.laserDoppler, 'laserDopplerResult'), fromDetail(t.islVis, 'islVisibleFracResult')
  ]
  const radio = [margin, field(t.allocBw, 'allocBandwidthResult'), field(t.specEff, 'spectralEfficiencyResult'),
    capacityMetric(t), field(t.thresholdCN, 'thresholdCN', 4), field(t.ebno, 'ebnoActualResult', 2), field(t.esno, 'esnoActualResult', 4)]
  if (mode === 'isl') {
    const hasCI = (l) => rawResult(l.data, 'islCIResult') !== null
    const withNoise = radio.flatMap((r) => {
      if (r.key !== 'ebnoActualResult' && r.key !== 'esnoActualResult') return [r]
      return [{ ...r, label: r.key === 'ebnoActualResult' ? 'Eb/N₀ (dB)' : 'Es/N₀ (dB)', optional: true, raw: (l) => hasCI(l) ? null : r.raw(l) },
        { ...r, optional: true, raw: (l) => hasCI(l) ? r.raw(l) : null }]
    })
    return [
      field(t.islFreq, 'islRfFreqResult'), field(t.islDist, 'islRfDistResult'),
      field(t.islTxEirp, 'islRfEirpResult'), field(t.islRxGt, 'islRfGtResult'),
      { label: en ? 'ISL C/N (dB)' : '星间 C/N (dB)', key: 'carrierTotalCN', optional: true, digits: 4,
        raw: (l) => hasCI(l) ? rawResult(l.data, 'islPerHopThermalCNResult') : rawResult(l.data, 'carrierTotalCN') },
      { label: t.islCN, key: 'carrierTotalCN', optional: true, digits: 4, raw: (l) => hasCI(l) ? rawResult(l.data, 'carrierTotalCN') : null },
      ...withNoise, fromDetail(t.islVis, 'islVisibleFracResult')
    ]
  }
  if (mode === 'downlink') return [
    field(t.satGtDn, 'gOverTeResult'), field(t.downCN, 'carrierTotalCN', 4), ...radio,
    field(t.psd, 'satellitePSDResult'), field(t.satEirpDn, 'EIRPsResult')
  ]
  return [field(t.paRecW, 'paRecommendation', 2), field(t.paRecDbw, 'paRecommendationdBResult', 2),
    field(t.paActW, 'selectedPowerWResult', 2), field(t.upCN, 'carrierTotalCN', 4), ...radio,
    field(en ? 'Uplink EIRP spectral density (dBW/Hz)' : '上行 EIRP 谱密度 (dBW/Hz)', 'stationPSDResult')]
}

function e2eSummaryRows(t, lang) {
  const en = lang === 'en'
  // 门限和实收量必须属于同一最小余量跳。光学段的实际所需光功率已含实现损失。
  const weakest = (l) => l.data.segments?.find((s) => s.weakest || s.no === l.data.weakestSegment)
  const weak = (label, key, optical) => ({ label, key, optional: true, digits: 2, raw: (l) => {
    const segment = weakest(l)
    return !!segment?.laser === optical ? rawResult(segment, key) : null
  } })
  return [
    field(t.e2eNodes, 'nodeCount'), field(t.e2eHops, 'segmentCount'), field(t.e2eSegs, 'hopCount'),
    field(t.dataRate, 'infoRateResult'), field(t.allocBw, 'allocBandwidthResult'), field(t.specEff, 'spectralEfficiencyResult'),
    field(t.e2eWeakest, 'weakestSegment'),
    { ...field(t.e2eWeakCN, 'carrierTotalCN', 2), optional: true, raw: (l) => weakest(l)?.laser ? null : rawResult(l.data, 'carrierTotalCN') },
    { ...field(t.thresholdCN, 'thresholdCN', 2), optional: true, raw: (l) => weakest(l)?.laser ? null : rawResult(l.data, 'thresholdCN') },
    weak(en ? 'Effective threshold (dB)' : '有效门限 (dB)', 'thresholdEffResult', false),
    weak(t.laserPrx, 'prxResult', true), weak(en ? 'Required optical power incl. loss (dBm)' : '实际所需光功率 (dBm)', 'preqEffResult', true),
    { label: en ? 'Implementation loss (dB)' : '实现损失 (dB)', optional: true, digits: 2, raw: (l) => rawResult(weakest(l), 'demodLossResult') },
    field(t.e2eMargin, 'e2eMarginResult', 2), field(t.avail, 'systemAvailabilityResult', 5),
    fromDetail(t.e2eOutage, 'interruptionMinutes'),
    { label: en ? 'End-to-end design BER' : '端到端设计 BER', get: (l) => detailRow(l, 'e2eBerResult', 'performance')?.up ?? '—', text: true, optional: true },
    field(t.e2ePropDelay, 'propDelayResult', 3), field(t.e2eProcDelay, 'procDelayResult', 3), field(t.e2eDelay, 'e2eDelayResult', 3)
  ]
}

function summaryRows(t, orbitType, mode, lang) {
  const en = lang === 'en', regen = orbitType === 'REGEN'
  const rows = regen && mode === 'laser' ? [] : carrierIdRows(t, lang)
  if (orbitType === 'E2E') return rows.concat(e2eSummaryRows(t, lang))
  if (regen) rows.push(...regenSummaryRows(t, mode, lang))
  else rows.push(
    field(t.paRecW, 'paRecommendation', 2), field(t.totalCN, 'carrierTotalCN', 4),
    field(t.thresholdCN, 'thresholdCN', 4), field(t.linkMargin, 'linkmargin', 2),
    field(t.pwUsage, 'powerUsageRatio', 2), field(t.bwUsage, 'bandwidthUsageRatio', 2),
    field(t.paRecDbw, 'paRecommendationdBResult', 2), field(t.paActW, 'selectedPowerWResult', 2),
    field(t.allocBw, 'allocBandwidthResult'), field(t.powerBw, 'PowerBWResult'),
    field(t.specEff, 'spectralEfficiencyResult'), capacityMetric(t),
    field(t.upCN, 'uplinkCN', 4),
    { ...field(en ? 'Uplink C/(N+I) incl. ISL (dB)' : '上行 C/(N+I)（含 ISL） (dB)', 'uplinkWithIslCN', 4),
      optional: true, raw: (l) => rawResult(l.data, 'islHopsResult') > 0 ? rawResult(l.data, 'uplinkWithIslCN') : null },
    field(t.downCN, 'downlinkCN', 4), field(t.ebno, 'ebnoActualResult', 2), field(t.esno, 'esnoActualResult', 4),
    field(t.psd, 'satellitePSDResult')
  )
  const single = (l) => !!detailRow(l, 'visibilityPct')
  const avail = regen && mode === 'uplink' ? t.availUp : regen && mode === 'downlink' ? t.availDown : t.avail
  rows.push(
    { label: avail, key: 'systemAvailabilityResult', optional: true, digits: 5, raw: (l) => single(l) || String(l.data.islManualGeomResult) === '1'
      ? null : rawResult(l.data, 'systemAvailabilityResult') },
    fromDetail(en ? 'Visibility (%)' : '可见率 (%)', 'visibilityPct', 5),
    fromDetail(en ? 'Propagation availability while visible (%)' : '可见期传播可用度 (%)', 'visibleAvailability', 5),
    { label: en ? 'Estimated annual availability (%)' : '全年估计可用度 (%)', key: 'systemAvailabilityResult', optional: true, digits: 5,
      raw: (l) => single(l) ? rawResult(l.data, 'systemAvailabilityResult') : null },
    fromDetail(t.e2eOutage, 'interruptionMinutes'),
    { label: en ? 'One-way propagation delay (ms)' : '单程传播时延 (ms)', key: 'linkDelayResult', digits: 3, optional: true,
      raw: (l) => rawResult(l.data, 'linkDelayResult') }
  )
  return rows
}

const focusKeys = new Set(['carrierTotalCN', 'thresholdCN', 'powerUsageRatio', 'bandwidthUsageRatio',
  'systemAvailabilityResult', 'interruptionMinutes', 'linkDelayResult', 'laserPrxResult', 'laserPreqResult',
  'weakestSegment', 'thresholdEffResult', 'prxResult', 'preqEffResult', 'propDelayResult'])
function summaryMetrics(rows, links, adaptive) {
  const metrics = []
  for (const row of rows) {
    const valid = (l) => !!l?.data && !l.error
    if (row.text) {
      const values = links.map((l) => valid(l) ? row.get(l) : '—')
      if (!row.optional || values.some((v) => v !== '—')) metrics.push({ label: row.label, values })
      continue
    }
    const raw = links.map((l) => valid(l) ? row.raw(l) : null)
    const numbers = raw.filter(Number.isFinite)
    if (row.optional && !numbers.length) continue
    const m = /^(.*)\((\S+)\)\s*$/.exec(row.label)
    const scale = m && adaptiveUnits.pickColumn(numbers, m[2], adaptive)
    const label = scale ? m[1] + '(' + scale.unit + ')' : row.label
    const rawValues = raw.map((v) => Number.isFinite(v) ? (scale ? scale.conv(v) : v) : null)
    const values = rawValues.map((v) => {
      if (v === null) return '—'
      if (scale) return Math.abs(v) < 0.001 ? String(+v.toPrecision(5)) : adaptiveUnits.fmtScaled(v)
      if (row.key === 'interruptionMinutes' && Math.abs(v) < 1 || row.digits === 5 && v > 99.999 && v < 100) return v.toFixed(7)
      if (row.digits != null) return v.toFixed(row.digits)
      return String(Math.abs(v) < 0.001 ? +v.toPrecision(5) : +v.toFixed(4))
    })
    metrics.push({ key: row.key, label, values, rawValues, focus: focusKeys.has(row.key) })
  }
  return metrics
}
// 瀑布段渲染辅助（与小程序 exportLinkBudget 同口径：黑白三线表）
// 列头：段自带 heads（工况对照「晴空 / 降雨」、端到端逐跳汇总「C/(N+I) / 跳余量」，builder 已按语言出字）优先，
// 长度对不上列数才按列数取「上行 / 下行 / 合计」——与屏幕 WaterfallTable.headsOf、Word segTable 同一判据
const valueHeaders = (cols, t, seg) => ((seg && Array.isArray(seg.heads) && seg.heads.length === cols)
  ? seg.heads
  : cols >= 3 ? [t.uplink, t.downlink, t.total] : cols >= 2 ? [t.uplink, t.downlink] : [t.value])
const rowValues = (row, cols) => (cols >= 3 ? [row.up || '', row.down || '', row.total || ''] : cols >= 2 ? [row.up || '', row.down || ''] : [row.up || ''])
// 机读数值（waterfallBuilder 在行上挂的 num/numDown/numTotal，严格解析、语言无关）：
// 有值就直接写数值单元格，免得再去 Number() 反解已格式化的显示串。null＝这一格不是纯数值
// （'QPSK'、'3/4'、'1×10⁻⁷' 一类），退回 numOrText 走原来的文本/数值判定。
const rowNums = (row, cols) => (cols >= 3 ? [row.num, row.numDown, row.numTotal] : cols >= 2 ? [row.num, row.numDown] : [row.num])
// 段题注：core 编好的章节号（§1…§n）随段带出，屏幕「详细预算」区与本表同号同序，
// 交叉核对时说「§5 第二行」两边都能对上。旧记录/未编号的构建器没有 no，退回纯标题。
const segCaption = (seg) => (seg && seg.no ? '§' + seg.no + '  ' + (seg.title || '') : (seg && seg.title) || '')
const labelWithSign = (row) => (row.sign ? row.sign + ' ' : '') + (row.label || '')

// 瀑布段落的表体（题注 + 三线表），从第 r 行起写，返回写完后的下一行。
// 抽成独立一支供两处调用：旧版「详细计算结果」分表与新版报告的链路详情表——
// 两处画出来的必须是同一种表，否则同一份数据在两个文件里长得不一样。
// opts.fixedDecimals：按显示串的小数位给数字格式。数值单元格写的是【数】（要能在 Excel 里继续算），
// 而 Excel 的 General 会把 3.50 印成 3.5、0.00 印成 0 —— 端到端级联刻意把每一格钉成两位小数
// （单列密排，小数点要排成列，见 waterfallBuilder 的同一条注记），General 一印就把这条对齐拆了。
// ★ 只在端到端打开：三窗的显示串由 _fmt 去过尾零，本来就与 General 印出来的一样，
//   多这一句只会平白改动它们的输出，故整条挂在开关后面（默认关＝三窗逐字节不变）。
function writeSegmentBlocks(ws, segments, t, startRow, opts) {
  const fixedDecimals = !!(opts && opts.fixedDecimals)
  let r = startRow
  for (const seg of (segments || [])) {
    if (!seg || !seg.rows || !seg.rows.length) continue
    const cols = seg.cols || 1
    const vh = valueHeaders(cols, t, seg)
    const totalCols = 2 + vh.length
    // 段题注：模板 表号格式（黑体 10.5pt 居中，在表上方）
    ws.mergeCells(r, 1, r, totalCols)
    const cap = ws.getCell(r, 1); cap.value = segCaption(seg)
    cap.font = { name: HEI, size: RSTY.size.caption }; cap.alignment = { horizontal: 'center', vertical: 'middle' }; ws.getRow(r).height = 24; r++
    // 表头（三线表：不加粗、不加底纹，中文黑体）。★ 对齐随数据列：参数列靠左、数值列靠右、单位列靠左，
    // 与下面的数据行逐列同一对齐——居中的表头压在左/右对齐的数据上看着就是没对齐（用户 2026-09-07）。
    const headerTexts = [t.param, ...vh, t.unit]
    headerTexts.forEach((h, i) => {
      const cell = ws.getCell(r, i + 1); cell.value = h
      cell.font = { name: HEI, size: RSTY.size.table }
      cell.alignment = { horizontal: i === 0 || i === headerTexts.length - 1 ? 'left' : 'right', vertical: 'middle' }
    })
    setRowBorder(ws, r, 1, totalCols, { top: MED, bottom: THIN }); ws.getRow(r).height = 20; r++
    // 数据行
    const dataRows = seg.rows
    dataRows.forEach((row, ri) => {
      const isLast = ri === dataRows.length - 1
      const vals = rowValues(row, cols)
      const nums = rowNums(row, cols)
      // 端到端级联的两级分组行（kind head=段 / shead=跳·透明转发·收发站）：整行只有标签，
      // 数值列恒空。三线表不许底纹，故与本文件其它分组行（参考文献的类别行）同一手法——中文换黑体
      // 不加粗（黑体已是重字面，再加粗会被合成成假粗体糊成一团）；段标题上方另切一条栏目线。
      // ★ 不认识的 kind 一律走普通行分支照常写出，一行都不许丢。
      const isGroup = row.kind === 'head' || row.kind === 'shead'
      const strong = ['base', 'sub', 'chk', 'kpi', 'margin'].indexOf(row.kind) > -1
      const lc = ws.getCell(r, 1); lc.value = labelWithSign(row)
      lc.font = { name: isGroup ? HEI : CJK, size: RSTY.size.table, bold: strong, color: { argb: 'FF1A1A1A' } }
      lc.alignment = { horizontal: 'left', vertical: 'middle' }
      vals.forEach((v, vi) => {
        const isTotalCol = cols >= 3 && vi === 2
        const cell = ws.getCell(r, 2 + vi)
        const n = nums[vi]
        cell.value = (n === null || n === undefined) ? numOrText(v) : n
        if (fixedDecimals && typeof cell.value === 'number') {
          const dec = (String(v == null ? '' : v).split('.')[1] || '').length
          if (dec > 0 && dec <= 6) cell.numFmt = '0.' + '0'.repeat(dec)
        }
        cell.font = { name: FNT, size: RSTY.size.table, bold: strong || isTotalCol }; cell.alignment = { horizontal: 'right', vertical: 'middle' }
      })
      const uc = ws.getCell(r, totalCols); uc.value = row.unit || ''
      uc.font = { name: FNT, size: RSTY.size.table, color: { argb: 'FF555555' } }; uc.alignment = { horizontal: 'left', vertical: 'middle' }
      const edges = {}
      // 段标题行（head）上方 0.75pt 栏目线——它是表内最强的一层分组；跳标题（shead）只换字体不画线，
      // 十来跳各画一条会把表切成一堆横带。首行不画（表头下沿已有一条）。
      if (row.kind === 'head') { if (ri > 0) edges.top = THIN } else if (['sub', 'margin'].indexOf(row.kind) > -1) edges.top = HAIR
      if (isLast) edges.bottom = MED
      if (edges.top || edges.bottom) setRowBorder(ws, r, 1, totalCols, edges)
      ws.getRow(r).height = 18
      r++
    })
    r++
  }
  return r
}

// UTCG 时标（STK 口径）：把 ISO 时刻格式化为「1 Jul 2026 00:12:34.567」（英文月缩写，毫秒三位），
// 无论中/英文导出均用此格式——「对标 STK」即以其 UTCG 时间表述为准。
const UTCG_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
function utcg(iso) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (isNaN(d.getTime())) return '—'
  const p = (n, w) => String(n).padStart(w || 2, '0')
  return `${d.getUTCDate()} ${UTCG_MON[d.getUTCMonth()]} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}.${p(d.getUTCMilliseconds(), 3)}`
}

// 传播器/几何算法名本地化：SGP4/SDP4 通用；手动/静态的中文名在英文导出时译出。
function propLabel(method, lang) {
  if (lang !== 'en') return method || '—'
  return ({ '闭式球面': 'Closed-form spherical', '静态几何': 'Static geometry' })[method] || method || '—'
}

// ③ NGSO 几何关系（STK 版式，单独一张 sheet；仅 orbitType==='NGSO' 生成）。
// 把 NGSO 特色几何量——互视访问窗口、时变斜距/仰角、卫星高度、覆盖半角/半径、过境时长、
// 轨道速度、多普勒、单程时延、轨道根数——从平台单一真值源（ngsoGeometry：选星=典型时刻 t*，
// 手动=闭式球面，静止/快照=静态几何）汇总为对标 STK 的报告表。轨道根数在多链路间共享（同一卫星），
// 故只列一次；t*/互视窗/斜距/高度等随站对不同而逐链路列出。station 经纬/最低仰角由 txGeo/rxGeo 透传。
function buildNgsoGeometrySheet(wb, links, params, meta, lang) {
  if (!links || !links.length) return
  const g = strFor(lang).geo
  const NCOL = 12
  const ws = wb.addWorksheet(g.sheetName, { views: [{ showGridLines: false }] })
  ws.columns = [{ width: 6 }, { width: 15 }, { width: 20 }, { width: 16 }, { width: 16 }, { width: 13 },
    { width: 16 }, { width: 13 }, { width: 13 }, { width: 14 }, { width: 13 }, { width: 13 }]
  let r = 1

  // —— 单元格辅助 ——
  const num = (rr, c, x, dp, bold) => {
    const cell = ws.getCell(rr, c); const v = (x == null || !isFinite(x)) ? null : Number(x)
    cell.value = v == null ? '—' : v
    if (v != null) cell.numFmt = dp > 0 ? '0.' + '0'.repeat(dp) : '0'
    cell.font = { name: FNT, size: RSTY.size.table, bold: !!bold }; cell.alignment = { horizontal: 'right', vertical: 'middle' }
  }
  const str = (rr, c, text, align, o) => {
    o = o || {}; const cell = ws.getCell(rr, c)
    cell.value = text == null ? '' : text
    cell.font = { name: o.font || (o.hei ? HEI : CJK), size: o.size || RSTY.size.table, bold: !!o.bold, color: o.color ? { argb: o.color } : undefined }
    cell.alignment = { horizontal: align || 'left', vertical: 'middle', wrapText: !!o.wrap }
  }
  const section = (text, span) => {
    ws.mergeCells(r, 1, r, span); const cell = ws.getCell(r, 1)
    cell.value = text; cell.font = { name: HEI, size: RSTY.size.h1 }; cell.alignment = { horizontal: 'left', vertical: 'middle' }
    ws.getRow(r).height = 24; r++
  }
  // 表头先按居中写下，表收口（tend）时再逐列改成与数据列相同的对齐（数值列靠右、文字列靠左）
  let headAt = 0
  const thead = (labels) => {
    headAt = r
    labels.forEach((lb, i) => str(r, i + 1, lb, 'center', { hei: true, size: RSTY.size.tableDense, wrap: true }))
    setRowBorder(ws, r, 1, labels.length, { top: MED, bottom: THIN }); ws.getRow(r).height = 30; r++
  }
  const tend = (span) => {
    setRowBorder(ws, r - 1, 1, span, { bottom: MED })
    if (headAt) alignHeadToBody(ws, headAt, 1, span, r - 1)
    headAt = 0
  }
  const kv = (label, value, unit, valFont) => {
    ws.mergeCells(r, 1, r, 2); str(r, 1, label, 'left', {})
    ws.mergeCells(r, 3, r, 5); str(r, 3, value, 'left', { font: valFont || FNT })
    str(r, 6, unit || '', 'left', { font: FNT, color: 'FF555555' })
    ws.getRow(r).height = 18; r++
  }
  const kvNum = (label, v, dp, unit) => {
    ws.mergeCells(r, 1, r, 2); str(r, 1, label, 'left', {})
    ws.mergeCells(r, 3, r, 5); num(r, 3, v, dp)
    str(r, 6, unit || '', 'left', { font: FNT, color: 'FF555555' })
    ws.getRow(r).height = 18; r++
  }

  // 参考几何（共享轨道根数 / 传播器 / 场景历元）：优先取首个可行链路
  const refLink = links.find((l) => l.geom && l.geom.feasible) || links.find((l) => l.geom) || null
  const refGeom = refLink ? refLink.geom : null
  const propName = refGeom ? propLabel(refGeom.method, lang) : '—'
  const paren = lang === 'en' ? [' (', ')'] : ['（', '）']

  // —— 标题 + 副标题 ——
  ws.mergeCells(r, 1, r, NCOL)
  const tc = ws.getCell(r, 1); tc.value = g.title
  tc.font = { name: HEI, size: RSTY.size.docTitle }; tc.alignment = { horizontal: 'center', vertical: 'middle' }; ws.getRow(r).height = 28; r++
  ws.mergeCells(r, 1, r, NCOL)
  const sc = ws.getCell(r, 1)
  sc.value = g.subtitle(params.satelliteName || '—', propName, new Date().toLocaleString())
  sc.font = { name: CJK, size: RSTY.size.table, color: { argb: 'FF666666' } }; sc.alignment = { horizontal: 'center', vertical: 'middle' }; ws.getRow(r).height = 18; r++
  r++

  // —— 场景与轨道属性（全局属性，STK 口径）——
  section(g.attrHead, 6)
  const coupledLinks = links.filter((l) => l.geom && l.geom.feasible && l.geom.coupled)
  const cgSearch = coupledLinks.length ? coupledLinks[0].geom.search : null
  kv(g.kSat, params.satelliteName || '—', '', CJK)
  kv(g.kProp, propName, '')
  kv(g.kFrame, g.frameVal, '', CJK)
  if (cgSearch) {
    kv(g.kEpoch, utcg(cgSearch.t0ISO), 'UTCG')
    kv(g.kHorizon, cgSearch.horizonHours != null ? String(cgSearch.horizonHours) : '—', 'h')
  }
  kv(g.kTimeSys, g.timeSysVal, '', CJK)
  r++

  // —— 轨道根数（同一卫星，多链路共享，只列一次）——
  if (refGeom && refGeom.elements) {
    const el = refGeom.elements
    section(`${g.elemHead}${paren[0]}${el.satnum == null ? g.elemVirtual : g.elemStatic}${paren[1]}`, 6)
    kvNum(g.a, el.a, 3, 'km'); kvNum(g.e, el.e, 6, ''); kvNum(g.i, el.iDeg, 4, '°')
    kvNum(g.raan, el.raanDeg, 4, '°'); kvNum(g.argp, el.argpDeg, 4, '°'); kvNum(g.ma, el.maDeg, 4, '°')
    kvNum(g.mm, el.meanMotionRevDay, 6, 'rev/day'); kvNum(g.period, el.periodMin, 3, 'min')
    kvNum(g.peri, el.perigeeAltKm, 1, 'km'); kvNum(g.apo, el.apogeeAltKm, 1, 'km')
    if (el.satnum) kv(g.norad, String(el.satnum), '')
    r++
  }

  // —— 互视访问窗口（STK Access 版式；仅选星耦合几何有时域窗）——
  const feasLinks = links.filter((l) => l.geom && l.geom.feasible)
  section(g.accHead, 7)
  if (coupledLinks.length) {
    thead([g.accNo, g.accLink, g.accPair, g.accStart, g.accStop, g.accDur, g.accTypical])
    coupledLinks.forEach((l, idx) => {
      const s = l.geom.search || {}, w = s.mutualWindow || {}
      str(r, 1, String(idx + 1), 'center', { font: FNT, size: RSTY.size.table })
      str(r, 2, l.coord, 'center', { font: FNT, size: RSTY.size.table })
      str(r, 3, `${l.txName || ''} → ${l.rxName || ''}`, 'left', { size: RSTY.size.table, wrap: true })
      str(r, 4, utcg(w.startISO), 'center', { font: FNT, size: RSTY.size.tableDense, wrap: true })
      str(r, 5, utcg(w.endISO) + (w.clipped ? g.accClip : ''), 'center', { font: FNT, size: RSTY.size.tableDense, wrap: true })
      num(r, 6, w.durationMin, 2)
      str(r, 7, utcg(s.typicalISO), 'center', { font: FNT, size: RSTY.size.tableDense, wrap: true })
      ws.getRow(r).height = 26; r++
    })
    tend(7)
  } else if (feasLinks.length) {
    ws.mergeCells(r, 1, r, NCOL); str(r, 1, g.accNA, 'left', { size: RSTY.size.table, color: 'FF666666', wrap: true }); ws.getRow(r).height = 20; r++
  }
  r++

  // —— 站星几何（斜距 / 仰角 / 覆盖；每链路 上行·下行 两行）——
  if (feasLinks.length) {
    section(g.aerHead, NCOL)
    thead([g.aerLink, g.aerDir, g.aerStn, g.aerLat, g.aerLon, g.aerMinEl, g.aerEl, g.aerRange, g.aerSatAlt, g.aerHalf, g.aerCovR, g.aerPass])
    feasLinks.forEach((l) => {
      const w = l.geom.worst || {}
      const dirs = [
        { dir: g.dirUp, geo: l.txGeo || {}, side: w.up || {}, name: l.txName },
        { dir: g.dirDn, geo: l.rxGeo || {}, side: w.dn || {}, name: l.rxName }
      ]
      dirs.forEach((d, ri) => {
        str(r, 1, ri === 0 ? l.coord : '', 'center', { font: FNT, size: RSTY.size.table })
        str(r, 2, d.dir, 'center', { size: RSTY.size.tableDense, color: 'FF1A1A1A' })
        str(r, 3, d.geo.name || d.name || '', 'left', { size: RSTY.size.table, wrap: true })
        num(r, 4, d.geo.lat, 4); num(r, 5, d.geo.lon, 4); num(r, 6, d.geo.minEl, 2)
        num(r, 7, d.side.elevDeg, 2); num(r, 8, d.side.slantKm, 2); num(r, 9, d.side.altKm, 1)
        num(r, 10, d.side.coverageHalfAngleDeg, 3); num(r, 11, d.side.coverageRadiusKm, 1)
        if (d.side.maxPassMin == null) str(r, 12, g.resident, 'right', { font: FNT, size: RSTY.size.tableDense, color: 'FF888888' })
        else num(r, 12, d.side.maxPassMin, 2)
        ws.getRow(r).height = 18; r++
      })
    })
    tend(NCOL)
    r++

    // —— 卫星运动与多普勒 ——
    const anyEst = feasLinks.some((l) => l.geom.dopplerEstimate)
    section(g.dynHead, 6)
    thead([g.dynLink, g.dynVi, g.dynVg + (anyEst ? g.dynEst : ''), g.dynDu + (anyEst ? g.dynEst : ''), g.dynDd + (anyEst ? g.dynEst : ''), g.dynDelay])
    feasLinks.forEach((l) => {
      const w = l.geom.worst || {}
      str(r, 1, l.coord, 'center', { font: FNT, size: RSTY.size.table })
      num(r, 2, w.speedInertialKmS, 3)
      num(r, 3, w.speedGroundRelKmS, 3)
      num(r, 4, w.maxDopplerUpHz != null ? w.maxDopplerUpHz / 1000 : null, 3)
      num(r, 5, w.maxDopplerDnHz != null ? w.maxDopplerDnHz / 1000 : null, 3)
      num(r, 6, w.oneWayDelayMs, 3)
      ws.getRow(r).height = 18; r++
    })
    tend(6)
    r++
  }

  // —— 不可行链路（列出原因，避免几何表里被静默漏掉）——
  const infeas = links.filter((l) => l.geom && !l.geom.feasible)
  if (infeas.length) {
    section(g.infeasHead, NCOL)
    str(r, 1, g.accLink, 'center', { bold: true, size: RSTY.size.tableDense })
    ws.mergeCells(r, 2, r, 3); str(r, 2, g.accPair, 'left', { bold: true, size: RSTY.size.tableDense })
    ws.mergeCells(r, 4, r, NCOL); str(r, 4, g.infeasReason, 'left', { bold: true, size: RSTY.size.tableDense })
    setRowBorder(ws, r, 1, NCOL, { top: MED, bottom: THIN }); ws.getRow(r).height = 20; r++
    infeas.forEach((l) => {
      str(r, 1, l.coord, 'center', { font: FNT, size: RSTY.size.table })
      ws.mergeCells(r, 2, r, 3); str(r, 2, `${l.txName || ''} → ${l.rxName || ''}`, 'left', { size: RSTY.size.table, wrap: true })
      ws.mergeCells(r, 4, r, NCOL); str(r, 4, l.geom.reason || '—', 'left', { size: RSTY.size.table, color: 'FF666666', wrap: true })
      ws.getRow(r).height = 20; r++
    })
    setRowBorder(ws, r - 1, 1, NCOL, { bottom: MED })
    r++
  }

  // —— 方法学脚注 ——
  ws.mergeCells(r, 1, r, NCOL)
  const fc = ws.getCell(r, 1); fc.value = g.foot
  fc.font = { name: CJK, size: RSTY.size.tableDense, color: { argb: 'FF999999' } }; fc.alignment = { horizontal: 'left', vertical: 'top', wrapText: true }
  ws.getRow(r).height = 48
}

// ============================================================================
// 再生式「几何关系」sheet（STK 三线表版式）——四体制分两族：
//   地面—空间（上行/下行）：站星 AER + 访问窗口 + 轨道根数 + 卫星运动/多普勒
//   空间—空间（星间微波/激光）：两星互视几何（最差工况）+ 互视窗 + 两星根数 + 两星运动
// 单独成 sheet 集中呈现几何（详情表仍保留瀑布式几何段，两者并存，与 NGSO 版式一致）。
// ============================================================================
// 几何 sheet 通用写入器：内含行指针 r，封装 STK 版式三线表小工具（数字/文本/分节/表头/键值/标题/脚注）。
function makeGeoWriter(ws, ncol) {
  const w = { ws, r: 1, ncol }
  w.num = (c, x, dp, bold) => {
    const cell = ws.getCell(w.r, c); const v = (x == null || !isFinite(x)) ? null : Number(x)
    cell.value = v == null ? '—' : v
    if (v != null) cell.numFmt = dp > 0 ? '0.' + '0'.repeat(dp) : '0'
    cell.font = { name: FNT, size: RSTY.size.table, bold: !!bold }; cell.alignment = { horizontal: 'right', vertical: 'middle' }
  }
  w.str = (c, text, align, o) => {
    o = o || {}; const cell = ws.getCell(w.r, c)
    cell.value = text == null ? '' : text
    cell.font = { name: o.font || (o.hei ? HEI : CJK), size: o.size || RSTY.size.table, bold: !!o.bold, color: o.color ? { argb: o.color } : undefined }
    cell.alignment = { horizontal: align || 'left', vertical: 'middle', wrapText: !!o.wrap }
  }
  w.section = (text, span) => {
    w._head = 0   // 新一节：上一张表若没收口（空表），它的表头就不再参与对齐
    ws.mergeCells(w.r, 1, w.r, span || ncol); const cell = ws.getCell(w.r, 1)
    cell.value = text; cell.font = { name: HEI, size: RSTY.size.h1 }; cell.alignment = { horizontal: 'left', vertical: 'middle' }
    ws.getRow(w.r).height = 24; w.r++
  }
  // 表头先按居中写下，rowEnd 收口时再逐列改成与数据列相同的对齐（数值列靠右、文字列靠左）
  w._head = 0
  w.thead = (labels) => {
    w._head = w.r
    labels.forEach((lb, i) => w.str(i + 1, lb, 'center', { hei: true, size: RSTY.size.tableDense, wrap: true }))
    setRowBorder(ws, w.r, 1, labels.length, { top: MED, bottom: THIN }); ws.getRow(w.r).height = 30; w.r++
  }
  w.kv = (label, value, unit, valFont) => {
    ws.mergeCells(w.r, 1, w.r, 2); w.str(1, label, 'left', {})
    ws.mergeCells(w.r, 3, w.r, 5); w.str(3, value, 'left', { font: valFont || FNT })
    w.str(6, unit || '', 'left', { font: FNT, color: 'FF555555' })
    ws.getRow(w.r).height = 18; w.r++
  }
  w.kvNum = (label, v, dp, unit) => {
    ws.mergeCells(w.r, 1, w.r, 2); w.str(1, label, 'left', {})
    ws.mergeCells(w.r, 3, w.r, 5); w.num(3, v, dp)
    w.str(6, unit || '', 'left', { font: FNT, color: 'FF555555' })
    ws.getRow(w.r).height = 18; w.r++
  }
  w.title = (title, subtitle) => {
    ws.mergeCells(w.r, 1, w.r, ncol)
    const tc = ws.getCell(w.r, 1); tc.value = title
    tc.font = { name: HEI, size: RSTY.size.docTitle }; tc.alignment = { horizontal: 'center', vertical: 'middle' }; ws.getRow(w.r).height = 28; w.r++
    ws.mergeCells(w.r, 1, w.r, ncol)
    const sc = ws.getCell(w.r, 1); sc.value = subtitle
    sc.font = { name: CJK, size: RSTY.size.table, color: { argb: 'FF666666' } }; sc.alignment = { horizontal: 'center', vertical: 'middle' }; ws.getRow(w.r).height = 18; w.r++
    w.r++
  }
  w.foot = (text) => {
    ws.mergeCells(w.r, 1, w.r, ncol)
    const fc = ws.getCell(w.r, 1); fc.value = text
    fc.font = { name: CJK, size: RSTY.size.caption, color: { argb: 'FF999999' } }; fc.alignment = { horizontal: 'left', vertical: 'top', wrapText: true }
    ws.getRow(w.r).height = 56; w.r++
  }
  w.rowEnd = (span) => {
    setRowBorder(ws, w.r - 1, 1, span || ncol, { bottom: MED })
    if (w._head) alignHeadToBody(ws, w._head, 1, span || ncol, w.r - 1)
    w._head = 0
  }
  w.gap = () => { w.r++ }
  return w
}

// —— 地面—空间几何（再生式上行 / 下行）——单站每链路，direction 决定取 up/dn 侧几何与上/下行多普勒。
function buildRegenGroundGeometrySheet(wb, links, params, meta, lang, direction) {
  if (!links || !links.length) return
  const g = strFor(lang).geo, rg = rgeoFor(lang)
  const isUp = direction !== 'downlink'
  const sideKey = isUp ? 'up' : 'dn'
  const dopKey = isUp ? 'maxDopplerUpHz' : 'maxDopplerDnHz'
  const staRole = isUp ? rg.staUp : rg.staDn
  const NCOL = 11
  const ws = wb.addWorksheet((meta && meta.sheetName) || g.sheetName, { views: [{ showGridLines: false }] })
  ws.columns = [{ width: 6 }, { width: 18 }, { width: 14 }, { width: 14 }, { width: 13 }, { width: 13 }, { width: 14 }, { width: 13 }, { width: 13 }, { width: 14 }, { width: 13 }]
  const W = makeGeoWriter(ws, NCOL)
  // 链路编号取「全链路数组中的稳定序号」（与汇总表 #N 一致），各表统一引用 l._no —— 避免各表按各自
  // 过滤子集(feas/withAcc/infeas)重新从 1 计数造成同一链路跨表串号、可行/不可行编号相撞。
  // 分节报告传进来的是该节的子集，全篇序号在 l.no 上，照抄它；没有才按位置编。
  links.forEach((l, i) => { l._no = l.no || (i + 1) })
  const feas = links.filter((l) => l.geom && l.geom.feasible)
  const refGeom = (feas[0] && feas[0].geom) || (links.find((l) => l.geom) || {}).geom || null
  const propName = refGeom ? propLabel(refGeom.method, lang) : '—'
  const paren = lang === 'en' ? [' (', ')'] : ['（', '）']

  W.title(rg.groundTitle(isUp), rg.subGround(params.satelliteName || '—', propName, new Date().toLocaleString()))

  // 场景与轨道属性
  W.section(g.attrHead, 6)
  const search = refGeom ? refGeom.search : null
  W.kv(g.kProp, propName, '')
  W.kv(g.kFrame, rg.frameGround, '', CJK)
  if (search) { W.kv(g.kEpoch, utcg(search.t0ISO), 'UTCG'); W.kv(g.kHorizon, search.horizonHours != null ? String(search.horizonHours) : '—', 'h') }
  W.kv(g.kTimeSys, g.timeSysVal, '', CJK)
  W.gap()

  // 轨道根数（按卫星去重：单星→键值块；多星→逐星一行表）
  const elemMap = new Map()
  for (const l of feas) {
    if (!l.geom.elements) continue
    const key = (l.satName || '') + '|' + (l.geom.elements.satnum == null ? '' : l.geom.elements.satnum)
    if (!elemMap.has(key)) elemMap.set(key, { name: l.satName || params.satelliteName || '—', el: l.geom.elements })
  }
  const elemList = [...elemMap.values()]
  if (elemList.length === 1) {
    const el = elemList[0].el
    W.section(`${g.elemHead}${paren[0]}${el.satnum == null ? g.elemVirtual : g.elemStatic}${paren[1]}`, 6)
    W.kvNum(g.a, el.a, 3, 'km'); W.kvNum(g.e, el.e, 6, ''); W.kvNum(g.i, el.iDeg, 4, '°')
    W.kvNum(g.raan, el.raanDeg, 4, '°'); W.kvNum(g.argp, el.argpDeg, 4, '°'); W.kvNum(g.ma, el.maDeg, 4, '°')
    W.kvNum(g.mm, el.meanMotionRevDay, 6, 'rev/day'); W.kvNum(g.period, el.periodMin, 3, 'min')
    W.kvNum(g.peri, el.perigeeAltKm, 1, 'km'); W.kvNum(g.apo, el.apogeeAltKm, 1, 'km')
    if (el.satnum) W.kv(g.norad, String(el.satnum), '')
    W.gap()
  } else if (elemList.length > 1) {
    W.section(g.elemHead, NCOL)
    W.thead([rg.sat, rg.a, rg.e, rg.i, rg.raan, rg.period, rg.peri, rg.apo, rg.norad])
    elemList.forEach((it) => {
      const el = it.el
      W.str(1, it.name, 'left', { size: RSTY.size.table, wrap: true })
      W.num(2, el.a, 3); W.num(3, el.e, 6); W.num(4, el.iDeg, 4); W.num(5, el.raanDeg, 4)
      W.num(6, el.periodMin, 3); W.num(7, el.perigeeAltKm, 1); W.num(8, el.apogeeAltKm, 1)
      W.str(9, el.satnum == null ? '—' : String(el.satnum), 'right', { font: FNT, size: RSTY.size.table })
      ws.getRow(W.r).height = 18; W.r++
    })
    W.rowEnd(9); W.gap()
  }

  // 访问窗口（满足最低仰角的全部过境；无窗则示意几何注记）
  const withAcc = feas.filter((l) => l.access && Array.isArray(l.access.windows) && l.access.windows.length)
  W.section(rg.accHead, 9)
  if (withAcc.length) {
    W.thead([rg.accNo, rg.accLink, rg.station, rg.accStart, rg.accStop, rg.accDur, rg.accPeakEl, rg.accPeakRange, rg.accPeak])
    let n = 0
    withAcc.forEach((l, li) => {
      const wins = l.access.windows.slice(0, 12)
      wins.forEach((wd) => {
        n++
        W.str(1, String(n), 'center', { font: FNT, size: RSTY.size.table })
        W.str(2, '#' + l._no, 'center', { font: FNT, size: RSTY.size.table })
        W.str(3, (l.staGeo && l.staGeo.name) || l.satName || '', 'left', { size: RSTY.size.table, wrap: true })
        W.str(4, utcg(wd.startISO), 'center', { font: FNT, size: RSTY.size.tableDense, wrap: true })
        W.str(5, utcg(wd.endISO) + (wd.clipped ? g.accClip : ''), 'center', { font: FNT, size: RSTY.size.tableDense, wrap: true })
        W.num(6, wd.durationMin, 2); W.num(7, wd.peakElevDeg, 2); W.num(8, wd.peakSlantKm, 1)
        W.str(9, utcg(wd.peakISO), 'center', { font: FNT, size: RSTY.size.tableDense, wrap: true })
        ws.getRow(W.r).height = 26; W.r++
      })
    })
    W.rowEnd(9)
  } else if (feas.length) {
    ws.mergeCells(W.r, 1, W.r, NCOL); W.str(1, rg.accNAg, 'left', { size: RSTY.size.table, color: 'FF666666', wrap: true }); ws.getRow(W.r).height = 20; W.r++
  }
  W.gap()

  // 站星几何（最差工况：斜距 / 仰角 / 覆盖）
  if (feas.length) {
    W.section(rg.aerHead, NCOL)
    W.thead([g.aerLink, rg.station, g.aerLat, g.aerLon, g.aerMinEl, g.aerEl, g.aerRange, g.aerSatAlt, g.aerHalf, g.aerCovR, g.aerPass])
    feas.forEach((l, li) => {
      const side = (l.geom.worst && l.geom.worst[sideKey]) || {}
      const sta = l.staGeo || {}
      W.str(1, '#' + l._no, 'center', { font: FNT, size: RSTY.size.table })
      W.str(2, sta.name || l.satName || '', 'left', { size: RSTY.size.table, wrap: true })
      W.num(3, sta.lat, 4); W.num(4, sta.lon, 4); W.num(5, sta.minEl, 2)
      W.num(6, side.elevDeg, 2); W.num(7, side.slantKm, 2); W.num(8, side.altKm, 1)
      W.num(9, side.coverageHalfAngleDeg, 3); W.num(10, side.coverageRadiusKm, 1)
      if (side.maxPassMin == null) W.str(11, g.resident, 'right', { font: FNT, size: RSTY.size.tableDense, color: 'FF888888' })
      else W.num(11, side.maxPassMin, 2)
      ws.getRow(W.r).height = 18; W.r++
    })
    W.rowEnd(NCOL); W.gap()

    // 卫星运动与多普勒
    const anyEst = feas.some((l) => l.geom.dopplerEstimate)
    W.section(rg.dynHead, 6)
    W.thead([g.aerLink, rg.dynSat, g.dynVi, g.dynVg + (anyEst ? g.dynEst : ''), rg.dynDop + (anyEst ? g.dynEst : ''), rg.dynDelay])
    feas.forEach((l, li) => {
      const wrs = l.geom.worst || {}
      W.str(1, '#' + l._no, 'center', { font: FNT, size: RSTY.size.table })
      W.str(2, l.satName || params.satelliteName || '', 'left', { size: RSTY.size.table, wrap: true })
      W.num(3, wrs.speedInertialKmS, 3); W.num(4, wrs.speedGroundRelKmS, 3)
      W.num(5, wrs[dopKey] != null ? wrs[dopKey] / 1000 : null, 3); W.num(6, wrs.oneWayDelayMs, 3)
      ws.getRow(W.r).height = 18; W.r++
    })
    W.rowEnd(6); W.gap()
  }

  // 不可行链路
  const infeas = links.filter((l) => l.geom && !l.geom.feasible)
  if (infeas.length) {
    W.section(g.infeasHead, NCOL)
    W.str(1, g.accLink, 'center', { bold: true, size: RSTY.size.tableDense })
    ws.mergeCells(W.r, 2, W.r, 3); W.str(2, rg.station, 'left', { bold: true, size: RSTY.size.tableDense })
    ws.mergeCells(W.r, 4, W.r, NCOL); W.str(4, g.infeasReason, 'left', { bold: true, size: RSTY.size.tableDense })
    setRowBorder(ws, W.r, 1, NCOL, { top: MED, bottom: THIN }); ws.getRow(W.r).height = 20; W.r++
    infeas.forEach((l, li) => {
      W.str(1, '#' + l._no, 'center', { font: FNT, size: RSTY.size.table })
      ws.mergeCells(W.r, 2, W.r, 3); W.str(2, (l.staGeo && l.staGeo.name) || l.satName || '', 'left', { size: RSTY.size.table, wrap: true })
      ws.mergeCells(W.r, 4, W.r, NCOL); W.str(4, (l.geom && l.geom.reason) || '—', 'left', { size: RSTY.size.table, color: 'FF666666', wrap: true })
      ws.getRow(W.r).height = 20; W.r++
    })
    W.rowEnd(NCOL); W.gap()
  }

  W.foot(rg.footGround)
}

// —— 空间—空间几何（再生式星间微波 / 激光）——每链路两星（发射星→接收星）互视最差工况。
function buildRegenSpaceGeometrySheet(wb, links, params, meta, lang, isLaser) {
  if (!links || !links.length) return
  // 手动几何：星间距离由用户逐条给定，压根没有解算出来的几何 —— 整张表不出，不留空表头
  if (!links.some((l) => l.islGeo)) return
  const g = strFor(lang).geo, rg = rgeoFor(lang)
  const NCOL = 12
  const ws = wb.addWorksheet((meta && meta.sheetName) || g.sheetName, { views: [{ showGridLines: false }] })
  ws.columns = [{ width: 6 }, { width: 22 }, { width: 16 }, { width: 13 }, { width: 13 }, { width: 12 }, { width: 13 }, { width: 12 }, { width: 14 }, { width: 15 }, { width: 13 }, { width: 12 }]
  const W = makeGeoWriter(ws, NCOL)
  // 链路编号取全链路数组稳定序号（与汇总表 #N 一致），各表统一引用 l._no，避免跨表串号/编号相撞。
  // 分节报告传进来的是该节的子集，全篇序号在 l.no 上，照抄它；没有才按位置编。
  links.forEach((l, i) => { l._no = l.no || (i + 1) })
  const feas = links.filter((l) => l.islGeo && l.islGeo.feasible)
  const ref = (feas[0] && feas[0].islGeo) || (links.find((l) => l.islGeo) || {}).islGeo || null
  const propName = ref ? (lang === 'en' ? (ref.method || '—') : (ref.method || '—')) : '—'
  const rs = ref ? ref.search : null
  const extra = isLaser
    ? `${rg.kLambda} ${rs && rs.freqGHz ? (2.99792458e8 / rs.freqGHz).toFixed(0) : '—'} nm`
    : `${rg.kIslFreq} ${rs && rs.freqGHz ? rs.freqGHz : '—'} GHz`

  W.title(rg.spaceTitle(isLaser), rg.subSpace(params.satelliteName || '—', extra, propName, new Date().toLocaleString()))

  // 场景与几何属性
  W.section(g.attrHead, 6)
  W.kv(g.kProp, propName, '')
  W.kv(g.kFrame, rg.frameSpace, '', CJK)
  if (rs) {
    W.kv(g.kEpoch, utcg(rs.t0ISO), 'UTCG')
    W.kv(g.kHorizon, rs.horizonHours != null ? String(rs.horizonHours) : '—', 'h')
    W.kvNum(rg.kAtm, rs.atmMarginKm, 1, 'km'); W.kvNum(rg.kBlock, rs.blockRadiusKm, 1, 'km')
    if (isLaser) W.kvNum(rg.kLambda, rs.freqGHz ? 2.99792458e8 / rs.freqGHz : null, 0, 'nm')
    else W.kvNum(rg.kIslFreq, rs.freqGHz, 3, 'GHz')
  }
  W.kv(g.kTimeSys, g.timeSysVal, '', CJK)
  W.gap()

  // 两星轨道根数（每链路两行：发射星 / 接收星）
  W.section(rg.elem2Head, NCOL)
  W.thead([g.aerLink, rg.end, rg.sat, rg.a, rg.e, rg.i, rg.raan, rg.period, rg.peri, rg.apo, rg.norad])
  feas.forEach((l, li) => {
    const ends = [
      { tag: rg.endTx, el: l.islGeo.elements && l.islGeo.elements.tx, name: l.txName },
      { tag: rg.endRx, el: l.islGeo.elements && l.islGeo.elements.rx, name: l.rxName }
    ]
    ends.forEach((en, ri) => {
      const el = en.el || {}
      W.str(1, ri === 0 ? '#' + l._no : '', 'center', { font: FNT, size: RSTY.size.table })
      W.str(2, en.tag, 'center', { size: RSTY.size.tableDense, color: 'FF1A1A1A' })
      W.str(3, en.name || '', 'left', { size: RSTY.size.table, wrap: true })
      W.num(4, el.a, 3); W.num(5, el.e, 6); W.num(6, el.iDeg, 4); W.num(7, el.raanDeg, 4)
      W.num(8, el.periodMin, 3); W.num(9, el.perigeeAltKm, 1); W.num(10, el.apogeeAltKm, 1)
      W.str(11, el.satnum == null ? '—' : String(el.satnum), 'right', { font: FNT, size: RSTY.size.table })
      ws.getRow(W.r).height = 18; W.r++
    })
  })
  if (feas.length) W.rowEnd(NCOL)
  W.gap()

  // 互视访问窗口
  const withWin = feas.filter((l) => l.islGeo.visibility && Array.isArray(l.islGeo.visibility.windows) && l.islGeo.visibility.windows.length)
  W.section(rg.mAccHead, 7)
  if (withWin.length) {
    W.thead([rg.accNo, g.aerLink, rg.mAccPair, rg.accStart, rg.accStop, rg.accDur, rg.mAccMaxR])
    let n = 0
    withWin.forEach((l, li) => {
      l.islGeo.visibility.windows.slice(0, 12).forEach((wd) => {
        n++
        W.str(1, String(n), 'center', { font: FNT, size: RSTY.size.table })
        W.str(2, '#' + l._no, 'center', { font: FNT, size: RSTY.size.table })
        W.str(3, rg.pairArrow(l.txName || '', l.rxName || ''), 'left', { size: RSTY.size.table, wrap: true })
        W.str(4, utcg(wd.startISO), 'center', { font: FNT, size: RSTY.size.tableDense, wrap: true })
        W.str(5, utcg(wd.endISO) + (wd.clipped ? g.accClip : ''), 'center', { font: FNT, size: RSTY.size.tableDense, wrap: true })
        W.num(6, wd.durationMin, 2); W.num(7, wd.maxRangeKm, 1)
        ws.getRow(W.r).height = 26; W.r++
      })
    })
    W.rowEnd(7)
  } else if (feas.length) {
    ws.mergeCells(W.r, 1, W.r, NCOL); W.str(1, rg.mAccNA, 'left', { size: RSTY.size.table, color: 'FF666666', wrap: true }); ws.getRow(W.r).height = 20; W.r++
  }
  W.gap()

  // 星间几何（最差工况）
  if (feas.length) {
    W.section(rg.worstHead, NCOL)
    W.thead([g.aerLink, rg.wPair, rg.wRange, rg.wTxAlt, rg.wRxAlt, rg.wCentral, rg.wGraz, rg.wDelay, rg.wRR, isLaser ? rg.wDopOpt : rg.wDopRf, rg.wVis])
    feas.forEach((l, li) => {
      const wrs = l.islGeo.worst || {}
      const vis = l.islGeo.visibility || {}
      W.str(1, '#' + l._no, 'center', { font: FNT, size: RSTY.size.table })
      W.str(2, rg.pairArrow(l.txName || '', l.rxName || ''), 'left', { size: RSTY.size.table, wrap: true })
      W.num(3, wrs.rangeKm, 1); W.num(4, wrs.txAltKm, 1); W.num(5, wrs.rxAltKm, 1)
      W.num(6, wrs.centralAngleDeg, 3); W.num(7, wrs.grazAltKm, 1); W.num(8, wrs.oneWayDelayMs, 3)
      W.num(9, wrs.rangeRateKmS, 4)
      W.num(10, wrs.maxDopplerHz != null ? (isLaser ? wrs.maxDopplerHz / 1e9 : wrs.maxDopplerHz / 1000) : null, isLaser ? 3 : 2)
      W.num(11, vis.visibleFrac != null ? vis.visibleFrac * 100 : null, 2)
      ws.getRow(W.r).height = 18; W.r++
    })
    W.rowEnd(NCOL); W.gap()

    // 两星运动（惯性系 / 相对地面速度）
    W.section(rg.dyn2Head, 6)
    W.thead([g.aerLink, rg.dTxVi, rg.dRxVi, rg.dTxVg, rg.dRxVg, rg.dRR])
    feas.forEach((l, li) => {
      const wrs = l.islGeo.worst || {}
      W.str(1, '#' + l._no, 'center', { font: FNT, size: RSTY.size.table })
      W.num(2, wrs.txSpeedKmS, 3); W.num(3, wrs.rxSpeedKmS, 3)
      W.num(4, wrs.txGroundSpeedKmS, 3); W.num(5, wrs.rxGroundSpeedKmS, 3); W.num(6, wrs.rangeRateKmS, 4)
      ws.getRow(W.r).height = 18; W.r++
    })
    W.rowEnd(6); W.gap()
  }

  // 不可行链路
  const infeas = links.filter((l) => l.islGeo && !l.islGeo.feasible)
  if (infeas.length) {
    W.section(g.infeasHead, NCOL)
    W.str(1, g.accLink, 'center', { bold: true, size: RSTY.size.tableDense })
    ws.mergeCells(W.r, 2, W.r, 4); W.str(2, rg.mAccPair, 'left', { bold: true, size: RSTY.size.tableDense })
    ws.mergeCells(W.r, 5, W.r, NCOL); W.str(5, g.infeasReason, 'left', { bold: true, size: RSTY.size.tableDense })
    setRowBorder(ws, W.r, 1, NCOL, { top: MED, bottom: THIN }); ws.getRow(W.r).height = 20; W.r++
    infeas.forEach((l, li) => {
      W.str(1, '#' + l._no, 'center', { font: FNT, size: RSTY.size.table })
      ws.mergeCells(W.r, 2, W.r, 4); W.str(2, rg.pairArrow(l.txName || '', l.rxName || ''), 'left', { size: RSTY.size.table, wrap: true })
      ws.mergeCells(W.r, 5, W.r, NCOL); W.str(5, (l.islGeo && l.islGeo.reason) || '—', 'left', { size: RSTY.size.table, color: 'FF666666', wrap: true })
      ws.getRow(W.r).height = 20; W.r++
    })
    W.rowEnd(NCOL); W.gap()
  }

  W.foot(rg.footSpace)
}

// 再生式几何 sheet 分派：上行/下行→地面-空间；星间微波/激光→空间-空间。
function buildRegenGeometrySheet(wb, links, params, meta, lang, regenMode) {
  if (regenMode === 'isl') return buildRegenSpaceGeometrySheet(wb, links, params, meta, lang, false)
  if (regenMode === 'laser') return buildRegenSpaceGeometrySheet(wb, links, params, meta, lang, true)
  return buildRegenGroundGeometrySheet(wb, links, params, meta, lang, regenMode === 'downlink' ? 'downlink' : 'uplink')
}

// ============================ 交付级链路预算报告（.xlsx）============================
// 模型由渲染进程按 src/shared/lbReport.js 组装（元信息 / 逐链路结果 / 瀑布段 / 输入清单 / 图件），
// 主进程在此补一段 summary（链路汇总的横表与纵表所共用的指标矩阵、容量统计），随后两条渲染路径
// 共吃这一份模型：本文件出 .xlsx，src/report/* + printToPDF 出 .pdf。
// summary 由主进程补而不是渲染端自己算——那几张表的列定义、单位自适应与中英译法早已在本文件
// 维护着（summaryRows / summaryMetrics / STR），往渲染端镜像一份必然漂移。
//
// 版式照《技术文档标准模板.docx》：全篇三线表（顶/底 1.5pt、栏目线 0.75pt，无竖线、无底纹），
// 西文与数字 Times New Roman、中文正文宋体、中文标题与题注黑体，表题在表上方、图题在图下方；
// 不写任何达标/判定一类的文字结论（纯数字口径），读者从数字里读结论。

// 指标矩阵：一行一个指标、跨全部链路取值（单位已按整行共选档位换算好）。
// 横表（一行一链路）与纵表（一行一指标）是它的两种转置，两张表因此不可能对不上。
// 报告的分节视图（三个渲染器共用）：
//   分节模型（再生式一份配置装了几个模块，links[i].sec 指向 model.sections）→ 各节带自己的 links / summary；
//   不分节 → 一个匿名节（整份 links + model.summary），single 为真时渲染器照旧不出节标题、不改编号。
// ★ 只有一节时不算「多模块」：一份只装了上行的再生式配置，出来的文件与改版前逐字节一样。
function sectionsOf(model) {
  const links = model.links || []
  const secs = Array.isArray(model.sections) && model.sections.length ? model.sections : null
  const regenMode = (model.scheme && model.scheme.regenMode) || 'uplink'
  if (!secs || secs.length < 2) {
    return [{ key: secs ? secs[0].key : '', title: '', short: '', regenMode: secs ? (secs[0].regenMode || regenMode) : regenMode,
      links, summary: model.summary || { metrics: [], stats: [] }, single: true }]
  }
  return secs.map((s, i) => ({
    key: s.key, title: s.title || '', short: s.short || '', regenMode: s.regenMode || regenMode,
    links: links.filter((l) => l && l.sec === i), summary: s.summary || { metrics: [], stats: [] }, single: false
  }))
}

function enrichReportModel(model) {
  prepareBudgetDetails(model)
  const lang = model.lang === 'en' ? 'en' : 'zh'
  const t = strFor(lang)
  const links = model.links || []
  const orbitType = (model.scheme && model.scheme.orbitType) || 'GEO'
  const regenMode = (model.scheme && model.scheme.regenMode) || 'uplink'
  // 分节：各节按自己的模式出汇总（上行 / 下行 / 星间的指标行本就各不相同，混在一张表里整列空白）
  const secs = Array.isArray(model.sections) && model.sections.length ? model.sections : null
  if (secs) secs.forEach((s, i) => { s.summary = summarize(links.filter((l) => l && l.sec === i), orbitType, s.regenMode || regenMode, t, lang, model.adaptUnits === true) })
  model.summary = summarize(links, orbitType, regenMode, t, lang, model.adaptUnits === true)
  // 容量汇总（§2，2026-10-16 起 GSO / NGSO / 再生式）：渲染端交来逐转发器的表（标签已按语言、数已按单位档，
  // 见 shared/lbCapacity.capReportBlock），取代 summarize 里那几行跨转发器直接相加的统计——功率带宽是
  // 「功率占用 × 本转发器带宽」，各星分母不同，那几行在多星时会把一个没有物理意义的总数印进交付文件。
  // 模型里没有 capacity（端到端 / 旧调用方）就照旧出统计行。
  if (Array.isArray(model.capacity)) {
    const capAt = (i) => {
      const b = model.capacity[i]
      return (b && Array.isArray(b.rows) && b.rows.length) ? { note: b.note || '', head: Array.isArray(b.head) ? b.head : [], rows: b.rows, rawRows: b.rawRows } : null
    }
    const put = (sum, cap) => { sum.cap = cap; sum.stats = []; sum.statsTitle = '' }
    if (secs) secs.forEach((s, i) => put(s.summary, capAt(i)))
    // 不分节 / 只有一节：渲染器读 model.summary（见 sectionsOf）
    if (!secs || secs.length < 2) put(model.summary, capAt(0))
  }
  // SLA 建议矩阵（§4）：条款（含单位）做行、链路做列，格里是采用值（留空即建议值）。
  // 条款清单取【各链路条款的并集，按首次出现的次序】—— 端到端的「结算带宽」逐透明星一行，
  // 链与链的行数本就不同；按首链的清单裁一刀会把别的链的条款默默扔掉。
  // 标签/数值都是渲染端翻好格式化好的（见 shared/lbSla.js 的 slaReportBlock），此处只做转置。
  model.slaMatrix = buildSlaMatrix(links, lang)
  return model
}

// 一批链路的汇总：逐参数对照的指标矩阵 + 容量统计（分节时每节各算一份）
function summarize(links, orbitType, regenMode, t, lang, adaptive) {
  const rows = summaryRows(t, orbitType, regenMode, lang)
  // 3GPP NTN 的门限口径叫 SNR（每资源元素信噪比），与 Es/N₀ 是同一个数、同一个字段。
  // 整份报告里【每一条】链路都是 3GPP 载波时，这一行改用 SNR 这个名字；只要还混着 DVB 链路就仍写
  // Es/N₀ —— 两者数值相同，而 Es/N₀ 是跨体制都成立的那个名字，混排时用它才不会误导。
  const done = links.filter((l) => l.data && !l.error)
  const allSnr = done.length > 0 && done.every((l) => rawResult(l.data, 'snrThresholdEffResult') !== null)
  if (allSnr) for (const r of rows) if (r.key === 'esnoActualResult') r.label = t.snr
  const metrics = summaryMetrics(rows, links, adaptive)

  const stats = []
  // 端到端：只出「总容量」= Σ 各链业务信息速率。业务速率在一条链上全程守恒（再生节点解调重调后
  // 速率不变），求和是实打实的服务总量；而带宽/功率占用逐跳各不相同（各跳体制可换、各透明星各占各的），
  // 加不出一个链级的数——不编造，那两行整体不出（口径同 linkChain.js「不出链级功率/带宽占比」）。
  if (orbitType === 'E2E') {
    if (done.length) {
      const rates = done.map((l) => capKbpsOf(l.data))
      if (rates.every(Number.isFinite)) stats.push({ label: t.totalCap, value: fmtCapText(rates.reduce((a, b) => a + b, 0)) })
    }
  } else if (done.length && regenMode !== 'laser') {
    let bwKHz = 0, capKbps = 0, pbwKHz = 0
    for (const l of done) {
      bwKHz += rawResult(l.data, 'allocBandwidthResult') ?? NaN
      capKbps += capKbpsOf(l.data)
      // 功率带宽 = 功率占用 × 转发器带宽（kHz）。再生式排除在外：星上解调再调制、转发器不参与，
      // 其结果里的 PowerBWResult 是弯管引擎按占位转发器参数透传出来的（见 linkCalculatorRegen.js 文件头），
      // 与 regenSummaryRows 四体制都不列功率带宽、工作台再生式窗口不出该项同一口径。
      pbwKHz += orbitType === 'REGEN' ? NaN : rawResult(l.data, 'PowerBWResult') ?? NaN
    }
    if (Number.isFinite(capKbps)) stats.push({ label: t.totalCap, value: fmtCapText(capKbps) })
    if (Number.isFinite(bwKHz)) stats.push({ label: t.totalBw, value: fmtBwText(bwKHz) })
    // 总功率带宽：转发器资源占用的另一维，与总带宽并列（口径同工作台「容量汇总」）
    if (Number.isFinite(pbwKHz)) stats.push({ label: t.totalPbw, value: fmtBwText(pbwKHz) })
    if (bwKHz > 0 && Number.isFinite(capKbps)) stats.push({ label: t.avgEff, value: (capKbps / bwKHz).toFixed(3) + ' bit/s/Hz' })
  }
  return {
    metrics,
    stats,
    statsTitle: done.length ? t.capHeader(done.length, links.length - done.length) : '',
    doneCount: done.length,
    failCount: links.length - done.length
  }
}

function buildSlaMatrix(links, lang) {
  const order = []
  const seen = new Map()   // key → { key, group, groupLabel, label, sub, unit, values: [] }
  for (const l of links) {
    for (const r of ((l && l.sla && l.sla.rows) || [])) {
      const rec = seen.get(r.key)
      if (rec) {
        // 同一行在不同链路上说的不是同一颗星（端到端逐透明星那几行）→ 名字退回条款名本身，
        // 不给一行数据挂上只对第一条链成立的星名；单位不一致同理退回空
        if (rec.sub !== (r.sub || '')) rec.sub = ''
        if (rec.unit !== r.unit) rec.unit = ''
        continue
      }
      const add = { key: r.key, group: r.group, groupLabel: r.groupLabel, label: r.label, sub: r.sub || '', unit: r.unit, values: [] }
      seen.set(r.key, add); order.push(add)
    }
  }
  if (!order.length) return null
  for (const l of links) {
    const by = {}
    for (const r of ((l && l.sla && l.sla.rows) || [])) by[r.key] = r
    for (const rec of order) { const r = by[rec.key]; rec.values.push(r ? r.value : '') }
  }
  // 分组行（组名各出一次，按条款次序）：三线表不许底纹，层次靠黑体不加粗给
  const rows = []
  const wrap = (u) => (lang === 'en' ? ' (' + u + ')' : '（' + u + '）')
  let cur = ''
  for (const rec of order) {
    if (rec.groupLabel && rec.groupLabel !== cur) { cur = rec.groupLabel; rows.push({ group: true, label: cur }) }
    rows.push({ group: false, label: rec.label + (rec.sub ? '　' + rec.sub : '') + (rec.unit ? wrap(rec.unit) : ''), values: rec.values })
  }
  return { rows }
}

// PNG 的宽高：IHDR 就在头 24 字节里（8 字节签名 + 4 长度 + 4 'IHDR' + 4 宽 + 4 高），
// 无需解码整张图。报告里按版心宽等比缩放贴图要用它。
function pngSizeOf(dataUrl) {
  try {
    const b64 = String(dataUrl).split(',').pop()
    const buf = Buffer.from(b64.slice(0, 64), 'base64')
    const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20)
    return (w > 0 && h > 0) ? { w, h } : null
  } catch (e) { return null }
}

// —— 模板版式（《技术文档标准模板.docx》，参数见 electron/services/reportStyle.js）——
// 全篇一律三线表：顶线 / 底线 1.5pt、栏目线 0.75pt，无竖线、无底纹；字号 16/14/12/10.5pt 四档。
const { TPL: RSTY, fontsOf } = require('./reportStyle')
// 给一片区域画三线表（模板「三线表」样式）：顶线 1.5pt、栏目线 0.75pt（表头下沿）、底线 1.5pt，
// 无竖线、无底纹。headRow 那一行另作表头处理：中文黑体，对齐随它那一列的数据走（见 bodyAlignOf）。
//
// 表头为什么用黑体而不是模板写的宋体：模板的表头靠 Word 的行距与单元格边距把它与数据行分开，
// Excel 里没有那两样，只剩一条 0.75pt 的栏目线，表头会糊进数据里。黑体是模板自己的字体
// （标题与题注即用它），不引入模板以外的东西，又刚好补上这一档视觉分隔。不加粗、不加底纹。
function bookBox(ws, r1, c1, r2, c2, headRow) {
  for (let c = c1; c <= c2; c++) {
    const top = ws.getCell(r1, c)
    top.border = Object.assign({}, top.border, { top: MED })
    const bot = ws.getCell(r2, c)
    bot.border = Object.assign({}, bot.border, { bottom: MED })
    if (!headRow) continue
    const h = ws.getCell(headRow, c)
    h.border = Object.assign({}, h.border, { bottom: THIN })
    if (hasCjk(String(h.value == null ? '' : h.value))) h.font = Object.assign({}, h.font, { name: HEI })
    // ★ 表头随数据列对齐。合并区的从属格跳过：它与主格共用同一份样式对象，改一个等于改一片
    if (h.type !== ExcelJS.ValueType.Merge) {
      h.alignment = Object.assign({}, h.alignment, {
        horizontal: bodyAlignOf(ws, headRow, c, r2) || (h.alignment && h.alignment.horizontal) || 'left',
        vertical: 'middle', wrapText: true
      })
    }
  }
}

// 表头随数据列对齐（用户 2026-09-07 定，三个渲染器同一口径：Word 见 reportDocxKit、PDF 见 lbreport.css）：
// 逐列数一遍表体里各格的水平对齐，多数者即这一列表头的对齐——数值列靠右、文字列靠左。
// 居中的表头压在左/右对齐的数据上，看着就是「标题和数值没对齐」。
// 合并格（主格与从属格）不计票——通栏的分组行 / 跨列的名称段说的不是「这一列」；空格不计票；
// 整列没票时返回 null，调用方保留写表头时给的对齐。
function bodyAlignOf(ws, headRow, c, r2) {
  const votes = {}
  for (let r = headRow + 1; r <= r2; r++) {
    const d = ws.getCell(r, c)
    if (d.isMerged) continue
    const v = d.value
    if (v == null || v === '') continue
    const a = d.alignment && d.alignment.horizontal
    if (!a) continue
    votes[a] = (votes[a] || 0) + 1
  }
  let best = null
  for (const a of Object.keys(votes)) if (best === null || votes[a] > votes[best]) best = a
  return best
}
// 一张表收口时把表头逐列改成与数据列相同的对齐（几何关系 sheet 的 thead 走这里；bookBox 自带）
function alignHeadToBody(ws, headRow, c1, c2, r2) {
  for (let c = c1; c <= c2; c++) {
    const h = ws.getCell(headRow, c)
    if (h.type === ExcelJS.ValueType.Merge) continue
    const a = bodyAlignOf(ws, headRow, c, r2)
    if (a) h.alignment = Object.assign({}, h.alignment, { horizontal: a })
  }
}

// 表格式贴图：按目标显示宽等比缩放，返回占掉的行数（Excel 的图浮在格子上，不占行高，
// 不主动推进行号的话后面的内容会被图压住）。
const XLS_ROW_PX = 20
function placeImage(wb, ws, dataUrl, atRow, dispW) {
  const size = pngSizeOf(dataUrl)
  if (!size) return 0
  const w = dispW, h = Math.round(dispW * size.h / size.w)
  const id = wb.addImage({ base64: dataUrl, extension: 'png' })
  ws.addImage(id, { tl: { col: 0.15, row: atRow - 0.85 }, ext: { width: w, height: h } })
  return Math.ceil(h / XLS_ROW_PX) + 1
}

// Keep each selected workbench figure and its caption below the matrix that
// owns the link. Explicit row heights reserve actual space for Excel drawings.
function matrixFigures(wb, ws, links, model, start, end) {
  const en = model.lang === 'en'
  const available = ws.columns.reduce((sum, col) => sum + col.width * 7, 0) - 12
  let r = start
  for (const link of links) {
    if (link.error || !link.data) continue
    for (const [i, figure] of (link.figures || []).entries()) {
      const size = figure?.dataUrl && pngSizeOf(figure.dataUrl)
      if (!size) continue
      const width = Math.floor(Math.min(600, available, size.w * 340 / size.h))
      const count = placeImage(wb, ws, figure.dataUrl, r, width)
      if (!count) continue
      for (let j = 0; j < count; j++) ws.getRow(r + j).height = XLS_ROW_PX * .75
      const at = r + count
      ws.mergeCells(at, 1, at, end)
      const cell = ws.getCell(at, 1)
      cell.value = (en ? 'Figure ' : '图 ') + link.no + '-' + (i + 1) + '  ' + (figure.title || '')
      cell.font = { name: '宋体', size: 10, bold: true }
      cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
      ws.getRow(at).height = 18
      ws._engineeringKeep.push([r, at])
      r = at + 1
    }
  }
}

// —— 左侧自定义 logo ——
// 参考工作簿把标志放在 A1 左侧；reportEngineering 在标题前两行
// 预留真实图片高度，因此更换横版 / 竖版标志都不会覆盖第 3 行标题。
//
// ★ 偏移必须写 nativeColOff / nativeRowOff（EMU），不能用 exceljs 的小数 col：
//   它把「一个列宽单位」当 10000 EMU 折算，而真值是 ≈ 66675（7 px × 9525），
//   小数锚点因此会把图往左搬 6.7 倍——logo 会贴在倒数第二列的左边缘上。
const EMU_PX = 9525
function placeLogo(wb, ws, logo, ncol) {
  const C = RSTY.cover
  const image = require('./reportLogoImage').fitLogo(logo, C.logoWpx, C.logoMaxHpx)
  if (!image) return
  const { width: w, height: h } = image
  const id = wb.addImage({ buffer: image.data, extension: 'png' })
  ws.addImage(id, {
    tl: { nativeCol: 0, nativeColOff: 0, nativeRow: 0, nativeRowOff: 3 * EMU_PX },
    ext: { width: w, height: h },
    editAs: 'oneCell'
  })
}

// —— 主报告表（第一张 sheet）——
function buildMasterSheet(wb, model, t, L) {
  const links = model.links || []
  // 分节视图：再生式一份配置装了几个模块时每节各一张对照表 / 统计表；不分节就是一个匿名节，
  // 节标题不出、表号不变（single）。
  const secs = sectionsOf(model)
  const multi = secs.length > 1
  let tno = 0                        // 表号全文连续（与 Word / PDF 同一套编法）
  const nextNo = () => ++tno
  // 版心列数：本表最宽的一张是「逐参数对照」——一行一个指标、一列一条链路，故右端 = 1 + 链路数
  // （参考/常数/索引三张都在 8 列以内，另按 refLast 自行收窄）。分节标题与横线按此跨列，
  // 不能按指标数跨（那是转置前的横表口径，会把横线拉到表格外面去）。
  const NCOL = Math.max(6, 1 + links.length)
  const ws = wb.addWorksheet(L.master, { views: [{ showGridLines: false }] })
  // 列宽只给个起点：第 1 列同时承着指标名 / 常数名 / 序号，宽度由导出前的 autofit 按实际内容定。
  ws.columns = [{ width: 12 }, { width: 20 }, { width: 20 },
    ...Array.from({ length: Math.max(3, NCOL - 3) }, () => ({ width: 15 }))]
  let r = 1
  const doc = model.doc || {}

  const str = (row, col, text, align, o) => {
    o = o || {}
    const c = ws.getCell(row, col)
    c.value = text == null ? '' : text
    // 字体名同时是「中文用哪一档」的意图标记：黑体=标题与题注、宋体=正文与表内文字，
    // 西文与数字一律 TNR（混排格在写盘前由 applyBookFont 拆成富文本，见文件上半段）。
    c.font = { name: o.font || (o.hei ? HEI : CJK), size: o.size || RSTY.size.table, bold: !!o.bold, color: o.color ? { argb: o.color } : undefined }
    c.alignment = { horizontal: align || 'left', vertical: 'middle', wrapText: !!o.wrap }
    return c
  }
  // 章节标题：模板 标题 1（黑体 14pt）。下沿那条线是章的收口，不是表格的线。
  const section = (text) => {
    r++
    ws.mergeCells(r, 1, r, NCOL)
    str(r, 1, text, 'left', { hei: true, size: RSTY.size.h1 })
    setRowBorder(ws, r, 1, NCOL, { bottom: THIN })
    ws.getRow(r).height = 26; r++
  }
  // 表题：模板 表号格式（黑体 10.5pt 居中，在表**上方**）。跨整幅——它是一句话，
  // 不跨的话自适应会按这句话的长短去撑表格第 1 列。
  const tableCap = (no, title) => {
    ws.mergeCells(r, 1, r, NCOL)
    str(r, 1, model.lang === 'en' ? `Table ${no}  ${title}` : `${L.table} ${no}　${title}`, 'center', { hei: true, size: RSTY.size.caption })
    ws.getRow(r).height = 18; r++
  }

  // 报告头：模板 文档标题（黑体 16pt 居中）
  ws.mergeCells(r, 1, r, NCOL)
  // 报告标题固定 Arial + 黑体、20pt、加粗（reportStyle.TPL.title），不随对话框的字体三档走
  str(r, 1, doc.title || L.master, 'center', { font: TITLE, size: RSTY.title.size, bold: RSTY.title.bold })
  ws.getRow(r).height = 30; r++
  // 摘要行：体制 · 编号 · 编制单位 · 日期。Excel 没有封面，这一行就是它唯一的上下文。
  // 体制名已不含「链路预算」四字（见 lbReport.js 的 SCHEME_NAME），与上面的报告名不重复。
  ws.mergeCells(r, 1, r, NCOL)
  const en = model.lang === 'en'
  const summaryLine = [
    (en ? model.scheme.labelEn : model.scheme.label) + ((en ? model.scheme.subLabelEn : model.scheme.subLabel) ? '　·　' + (en ? model.scheme.subLabelEn : model.scheme.subLabel) : ''),
    doc.docNo, doc.org, doc.date
  ].filter(Boolean).join('　·　')
  str(r, 1, summaryLine, 'center', { size: RSTY.size.table, color: 'FF666666' })
  ws.getRow(r).height = 18; r++

  // 二级标题：模板 标题 2（黑体 12pt）
  const subsec = (text) => {
    r++
    ws.mergeCells(r, 1, r, NCOL)
    str(r, 1, text, 'left', { hei: true, size: RSTY.size.h2 })
    ws.getRow(r).height = 22; r++
  }

  // 逐参数对照（纵表：一行一个指标、每条链路一列——多条链路并排比对同一项）
  // 分节：每个模块一张（上行 / 下行 / 星间的指标行本就各不相同），小节号 1.n 与模块次序对应
  section('1　' + L.compare)
  secs.forEach((s, si) => {
    if (multi) subsec('1.' + (si + 1) + '　' + s.title)
    tableCap(nextNo(), L.compare + (multi ? '　·　' + s.title : ''))
    str(r, 1, L.param, 'left', { size: RSTY.size.tableDense })
    // 链路列的表头靠右：它下面是右对齐的数值（表头随数据列对齐；bookBox 收口时还会按表体再核一次）
    s.links.forEach((l, li) => str(r, 2 + li, '#' + (l.no || li + 1) + '\n' + (l.txName || '') + ' → ' + (l.rxName || ''), 'right', { size: RSTY.size.tableDense, wrap: true }))
    const cmpHead = r
    ws.getRow(r).height = 34; r++
    s.summary.metrics.forEach((m) => {
      str(r, 1, m.label, 'left', { size: RSTY.size.table })
      m.values.forEach((v, li) => {
        const c = ws.getCell(r, 2 + li); numericReading(c, v)
        c.font = { name: FNT, size: RSTY.size.table }; c.alignment = { horizontal: 'right', vertical: 'middle' }
      })
      ws.getRow(r).height = 18; r++
    })
    if (s.summary.metrics.length) bookBox(ws, cmpHead, 1, r - 1, 1 + s.links.length, cmpHead)
    if (multi) r++
  })

  // 容量与统计（分节：各节各一张；没有统计的节——星间激光——整个不出）
  // GSO / NGSO / 再生式交来逐转发器的表（summary.cap：参数做行、转发器做列，≥ 2 组时末列合计）；
  // 端到端仍是两列的统计行（summary.stats）
  const withStats = secs.filter((s) => s.summary.cap || (s.summary.stats && s.summary.stats.length))
  if (withStats.length) {
    section('2　' + L.capacity)
    for (const s of withStats) {
      const cap = s.summary.cap
      if (multi) subsec('2.' + (secs.indexOf(s) + 1) + '　' + s.title)
      tableCap(nextNo(), L.capacity + (multi ? '　·　' + s.title : ''))
      // 题注跨整幅（它是一句话，不是表格的第一列——不跨的话自适应会把第 1 列按这句话的长短撑宽）
      const note = cap ? cap.note : s.summary.statsTitle
      if (note) {
        ws.mergeCells(r, 1, r, NCOL)
        str(r, 1, note, 'left', { size: RSTY.size.table, color: 'FF666666' })
        ws.getRow(r).height = 18; r++
      }
      if (cap) {
        // 转发器列的表头靠右：它下面是右对齐的数值（同 §1 逐参数对照）
        const capHead = r
        cap.head.forEach((h, ci) => str(r, 1 + ci, h, ci ? 'right' : 'left', { size: RSTY.size.tableDense, wrap: true }))
        ws.getRow(r).height = 20; r++
        for (const row of cap.rows) {
          str(r, 1, row[0], 'left', { size: RSTY.size.table })
          row.slice(1).forEach((v, ci) => {
            const c = ws.getCell(r, 2 + ci); numericReading(c, v)
            c.font = { name: FNT, size: RSTY.size.table }; c.alignment = { horizontal: 'right', vertical: 'middle' }
          })
          ws.getRow(r).height = 18; r++
        }
        bookBox(ws, capHead, 1, r - 1, cap.head.length, capHead)
      } else {
        const stHead = r
        for (const st of s.summary.stats) {
          str(r, 1, st.label, 'left', { size: RSTY.size.table })
          str(r, 2, st.value, 'right', { font: FNT, size: RSTY.size.table, bold: true })
          ws.getRow(r).height = 19; r++
        }
        bookBox(ws, stHead, 1, r - 1, 2)
      }
      if (multi) r++
    }
  }

  // 计算模型与参考（编号 3：与 Word / PDF 的总报告章节号一一对应，三份文件的「§1 逐参数对照」
  // 说的必须是同一张表。Excel 专有的「详情索引」是工作簿的导航件，不占章节号，附在最后。）
  // 三小节：3.1 计算链路与口径（逐段方法学说明）· 3.2 引用建议书与标准 · 3.3 物理常数与基准。
  const mth = model.method || { basis: [], refGroups: [], constants: [] }
  section('3　' + L.refs)

  subsec('3.1　' + L.mBasis)
  for (const b of mth.basis) {
    ws.mergeCells(r, 1, r, NCOL)
    str(r, 1, b.title, 'left', { hei: true, size: RSTY.size.table })
    ws.getRow(r).height = 18; r++
    ws.mergeCells(r, 1, r, NCOL)
    str(r, 1, b.text, 'left', { size: RSTY.size.table, wrap: true })
    // 说明段的行高交给导出前的 autofit 按最终列宽排版数出来（合并单元格不会自动长高，
    // 这里只给一个单行的起点）
    ws.getRow(r).height = 18
    r += 2
  }

  subsec('3.2　' + L.mRefs)
  tableCap(nextNo(), L.mRefs)
  const refHead = r
  const refLast = Math.min(NCOL, 8)
  // 建议书名（英文动辄百来字符）单占一列会被挤成七八行，故名称与用途各占一段：名称 2..refMid、
  // 用途 refMid+1..refLast，两段宽度相当。
  const refMid = Math.min(refLast - 1, Math.max(2, Math.round((1 + refLast) / 2)))
  const refCols = (row) => {
    if (refMid > 2) ws.mergeCells(row, 2, row, refMid)
    if (refLast > refMid + 1) ws.mergeCells(row, refMid + 1, row, refLast)
  }
  str(r, 1, L.mId, 'left', { size: RSTY.size.table })
  refCols(r)
  str(r, 2, L.mTitle, 'left', { size: RSTY.size.table })
  str(r, refMid + 1, L.mUse, 'left', { size: RSTY.size.table })
  ws.getRow(r).height = 19; r++
  for (const g of mth.refGroups) {
    ws.mergeCells(r, 1, r, refLast)
    // 类别行（三组标准的分界）：三线表不许底纹，改用黑体把它与条目行分开
    str(r, 1, g.group, 'left', { hei: true, size: RSTY.size.table })
    ws.getRow(r).height = 18; r++
    for (const ref of g.items) {
      str(r, 1, ref.id, 'left', { font: FNT, size: RSTY.size.table, wrap: true })
      refCols(r)
      str(r, 2, ref.title, 'left', { size: RSTY.size.table, wrap: true })
      str(r, refMid + 1, ref.use, 'left', { size: RSTY.size.table, color: 'FF333333', wrap: true })
      ws.getRow(r).height = 30; r++
    }
  }
  bookBox(ws, refHead, 1, r - 1, refLast, refHead)

  subsec('3.3　' + L.mConst)
  tableCap(nextNo(), L.mConst)
  const cHead = r
  // 表头随数据列对齐：名称左 / 符号居中 / 数值右 / 单位左 / 出处左（与下面各行同一份）
  ;[L.param, L.mSymbol, L.mValue, L.unit, L.mSrc].forEach((h, i) => str(r, i + 1, h, ['left', 'center', 'right', 'left', 'left'][i], { size: RSTY.size.table }))
  ws.getRow(r).height = 19; r++
  for (const c of mth.constants) {
    str(r, 1, c.name, 'left', { size: RSTY.size.table })
    str(r, 2, c.symbol, 'center', { font: FNT, size: RSTY.size.table })
    str(r, 3, c.value, 'right', { font: FNT, size: RSTY.size.table })
    str(r, 4, c.unit, 'left', { font: FNT, size: RSTY.size.table })
    str(r, 5, c.src, 'left', { size: RSTY.size.table, color: 'FF333333', wrap: true })
    ws.getRow(r).height = 18; r++
  }
  bookBox(ws, cHead, 1, r - 1, 5, cHead)

  // SLA 建议（编号 4）：条款（含单位）做行、链路做列，格里是采用值（留空即建议值）。
  // 末尾附一行 SLA 参数表（报文长度 / 处理时延预留 / 容差 / 隔离度）——它们是几条建议值的换算入参。
  // 没有任何链路带 sla ⇒ 整节不出、表号不占（口径与 Word / PDF 一致）。
  const slaM = model.hasSla ? model.slaMatrix : null
  if (slaM && slaM.rows.length) {
    section('4　' + L.sla)
    tableCap(nextNo(), L.sla)
    const sHead = r
    str(r, 1, L.slaTerm, 'left', { size: RSTY.size.tableDense })
    links.forEach((l, li) => str(r, 2 + li, '#' + (l.no || li + 1) + '\n' + (l.txName || '') + ' → ' + (l.rxName || ''), 'right', { size: RSTY.size.tableDense, wrap: true }))
    ws.getRow(r).height = 34; r++
    for (const row of slaM.rows) {
      if (row.group) {
        // 分组行（五个条款组的分界）：三线表不许底纹，改用黑体把它与条目行分开（同 3.2 的类别行）
        ws.mergeCells(r, 1, r, Math.max(2, 1 + links.length))
        str(r, 1, row.label, 'left', { hei: true, size: RSTY.size.table })
        ws.getRow(r).height = 18; r++
        continue
      }
      str(r, 1, row.label, 'left', { size: RSTY.size.table })
      row.values.forEach((v, li) => {
        const c = ws.getCell(r, 2 + li); numericReading(c, v)
        c.font = { name: FNT, size: RSTY.size.table }; c.alignment = { horizontal: 'right', vertical: 'middle' }
      })
      ws.getRow(r).height = 18; r++
    }
    bookBox(ws, sHead, 1, r - 1, 1 + links.length, sHead)
    const sp = model.slaParams || []
    if (sp.length) {
      r++
      ws.mergeCells(r, 1, r, NCOL)
      str(r, 1, L.slaParams + '　' + sp.map((x) => `${x.label} ${x.value}${x.unit ? ' ' + x.unit : ''}`).join('　·　'),
        'left', { size: RSTY.size.table, color: 'FF666666' })
      ws.getRow(r).height = 18; r++
    }
  }

  // 详情索引：点一下跳到该链路的详情表。
  // 「站对」一栏铺到倒数第二列、跳转链接放末列：站名长起来（尤其英文导出）时，若仍挤在第 2 列，
  // 自适应会把第 2 列一路撑宽，而上面对照表的数值列正共用着这几列——一张表的长名字不该让另一张表变形。
  section(L.index)
  const idxHead = r
  const idxNameEnd = Math.max(2, NCOL - 1)
  const idxName = (text, o) => {
    if (idxNameEnd > 2) ws.mergeCells(r, 2, r, idxNameEnd)
    str(r, 2, text, 'left', o)
  }
  const headOpt = { size: RSTY.size.table }
  str(r, 1, L.no, 'center', headOpt)
  idxName(L.link, headOpt)
  str(r, NCOL, L.detail, 'left', headOpt)
  ws.getRow(r).height = 19; r++
  // 分节：每节先一行模块名（黑体，三线表不许底纹），再列该节的链路
  for (const s of secs) {
    if (multi) {
      ws.mergeCells(r, 1, r, NCOL)
      str(r, 1, s.title, 'left', { hei: true, size: RSTY.size.table })
      ws.getRow(r).height = 18; r++
    }
    s.links.forEach((l, li) => {
      str(r, 1, String(l.no || li + 1), 'center', { font: FNT, size: RSTY.size.table })
      idxName((l.txName || '') + ' → ' + (l.rxName || ''), { size: RSTY.size.table })
      const c = ws.getCell(r, NCOL)
      c.value = { formula: `HYPERLINK("#'${l.sheetName}'!A1","${(l.sheetName || '').replace(/"/g, '')}")`, result: l.sheetName }
      c.font = { name: CJK, size: RSTY.size.table, color: { argb: 'FF15619B' }, underline: true }
      c.alignment = { horizontal: 'left', vertical: 'middle' }
      ws.getRow(r).height = 19; r++
    })
  }
  if (links.length) bookBox(ws, idxHead, 1, r - 1, NCOL, idxHead)
}

// —— 单链路详情表 ——
// 自包含：输入参数（可复算）→ 详细计算结果（瀑布三线表）→ 图件。
// 输入参数只在 Excel 的详情表里全列；PDF 的详情页是屏幕排版的复刻（表 ‖ 图），输入另立附录。
function writeReportLinkSheet(wb, ws, link, model, t, L) {
  const MAXCOL = 5
  ws.columns = [{ width: 32 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 10 }]
  let r = 1
  const str = (row, col, text, align, o) => {
    o = o || {}
    const c = ws.getCell(row, col)
    c.value = text == null ? '' : text
    c.font = { name: o.font || (o.hei ? HEI : CJK), size: o.size || RSTY.size.table, bold: !!o.bold, color: o.color ? { argb: o.color } : undefined }
    c.alignment = { horizontal: align || 'left', vertical: 'middle', wrapText: !!o.wrap }
  }
  const section = (text) => {
    r++
    ws.mergeCells(r, 1, r, MAXCOL)
    str(r, 1, text, 'left', { hei: true, size: RSTY.size.h1 })   // 模板 标题 1：黑体 14pt
    setRowBorder(ws, r, 1, MAXCOL, { bottom: THIN }); ws.getRow(r).height = 26; r++
  }
  // 题注：模板 表号格式 / 图号格式（黑体 10.5pt 居中）。跨整幅——它是一句话，
  // 占着参数列会把参数列按题注的长短撑宽。
  const caption = (text) => {
    ws.mergeCells(r, 1, r, MAXCOL)
    str(r, 1, text, 'center', { hei: true, size: RSTY.size.caption })
    ws.getRow(r).height = 18; r++
  }

  ws.mergeCells(r, 1, r, MAXCOL)
  str(r, 1, '#' + link.no + '　' + (link.txName || '') + ' → ' + (link.rxName || ''), 'center', { hei: true, size: RSTY.size.docTitle })
  ws.getRow(r).height = 28; r++
  ws.mergeCells(r, 1, r, MAXCOL)
  // 分节报告：副标题里写这条链路所属模块的名字（「计算方式」那一格在输入清单的「计算设置」块里逐条已有）
  const secTitle = linkSectionTitle(model, link)
  const sub = [(model.calc && model.calc.satelliteName),
    secTitle || (model.calc && model.calc.mode), (model.doc && model.doc.docNo)].filter(Boolean).join('　·　')
  str(r, 1, sub, 'center', { size: RSTY.size.table, color: 'FF666666' }); ws.getRow(r).height = 18; r++

  if (link.error) {
    r++
    ws.mergeCells(r, 1, r, MAXCOL)
    str(r, 1, t.calcFailed + link.error, 'left', { size: 11, color: 'FFB00000', wrap: true })
    ws.getRow(r).height = 22
    return
  }

  // 输入参数。表号按「链路序号-块序号」编（表 3-2 = 第 3 条链路的第 2 块输入），
  // 与图号同一套编法，读者从题注就知道它属于哪条链路。
  if (link.inputs && link.inputs.length) {
    section(L.inputs)
    link.inputs.forEach((blk, bi) => {
      caption(model.lang === 'en' ? `Table ${link.no}-${bi + 1}  ${blk.title}` : `${L.table} ${link.no}-${bi + 1}　${blk.title}`)
      const hb = r
      str(r, 1, L.param, 'left', { size: RSTY.size.table })
      str(r, 2, L.value, 'right', { size: RSTY.size.table })
      str(r, 3, L.unit, 'left', { size: RSTY.size.table })
      ws.getRow(r).height = 19; r++
      for (const row of blk.rows) {
        str(r, 1, row.label, 'left', { size: RSTY.size.table })
        const vc = ws.getCell(r, 2); numericReading(vc, row.value)
        vc.font = { name: FNT, size: RSTY.size.table }; vc.alignment = { horizontal: 'right', vertical: 'middle' }
        str(r, 3, row.unit, 'left', { font: FNT, size: RSTY.size.table, color: 'FF333333' })
        ws.getRow(r).height = 18; r++
      }
      bookBox(ws, hb, 1, r - 1, 3, hb)
      r++
    })
  }

  // 详细计算结果（与屏幕「详细预算」同一份 segments）
  section(L.results)
  // Preserve the snapshot's displayed precision for every scheme while retaining numeric cells.
  r = writeSegmentBlocks(ws, link.segments, t, r, { fixedDecimals: true })

  // SLA 建议：条款 / 计算依据 / 建议值 / 采用值 / 单位 五列三线表。
  // 表号按「链路序号-块序号」编（接在输入参数各块之后），与图号同一套编法。
  const slaRows = (link.sla && link.sla.rows) || []
  if (slaRows.length) {
    section(L.sla)
    const bi = (link.inputs || []).length + 1
    caption(model.lang === 'en' ? `Table ${link.no}-${bi}  ${L.sla}` : `${L.table} ${link.no}-${bi}　${L.sla}`)
    const hb = r
    ;[L.slaTerm, L.slaBasis, L.slaSuggest, L.slaAdopt, L.unit].forEach((h, i) => str(r, i + 1, h, i === 0 ? 'left' : 'right', { size: RSTY.size.table }))
    ws.getRow(r).height = 19; r++
    let grp = ''
    for (const row of slaRows) {
      if (row.groupLabel && row.groupLabel !== grp) {
        grp = row.groupLabel
        ws.mergeCells(r, 1, r, MAXCOL)
        str(r, 1, grp, 'left', { hei: true, size: RSTY.size.table })
        ws.getRow(r).height = 18; r++
      }
      str(r, 1, row.label + (row.sub ? '　' + row.sub : ''), 'left', { size: RSTY.size.table })
      str(r, 2, row.basis, 'right', { font: FNT, size: RSTY.size.table, color: 'FF333333' })
      str(r, 3, row.suggest, 'right', { font: FNT, size: RSTY.size.table })
      str(r, 4, row.adopt, 'right', { font: FNT, size: RSTY.size.table })
      for (let col = 2; col <= 4; col++) numericReading(ws.getCell(r, col), [row.basis, row.suggest, row.adopt][col - 2])
      str(r, 5, row.unit, 'left', { font: FNT, size: RSTY.size.table, color: 'FF333333' })
      ws.getRow(r).height = 18; r++
    }
    bookBox(ws, hb, 1, r - 1, MAXCOL, hb)
    r++
  }

  // 图件（与图上「出图」按钮出的是同一张）。图题在图**下方**——模板「图号格式」的口径，
  // 也是中文出版惯例（表题在上、图题在下）。
  const figs = (link.figures || []).filter((f) => f && f.dataUrl)
  if (figs.length) {
    section(L.figures)
    figs.forEach((f, i) => {
      const cap = model.lang === 'en' ? `Figure ${link.no}-${i + 1}  ${f.title || ''}` : `${L.figure} ${link.no}-${i + 1}　${f.title || ''}`
      r += placeImage(wb, ws, f.dataUrl, r, 460)
      caption(cap)
      r++
    })
  }
}

// 分节报告里这条链路所属模块的名字（只有一节时为空：不分节的文件一个字都不多）
function linkSectionTitle(model, link) {
  const secs = Array.isArray(model.sections) && model.sections.length > 1 ? model.sections : null
  if (!secs || !link || link.sec == null) return ''
  const s = secs[link.sec]
  return (s && s.title) || ''
}

// sheet 名：Excel 上限 31 字符，且 : \ / ? * [ ] 不合法；重名自动加尾号
function sheetNameFor(link, used) {
  const raw = ('#' + link.no + ' ' + (link.txName || '') + '-' + (link.rxName || ''))
    .replace(/[\\/?*[\]:']/g, ' ').trim()
  let base = raw.slice(0, 31) || ('#' + link.no)
  let name = base, k = 2
  while (used[name]) name = base.slice(0, 28) + '~' + (k++)
  used[name] = true
  return name
}

// The overview reads the exact metric/capacity projections used by Word's
// "Key link results" section. Styling remains the Excel Link_result template.
function addReportOverviewSheet(wb, model) {
  const en = model.lang === 'en', L = model.t || {}, doc = model.doc || {}
  const strings = strFor(model.lang)
  const param = L.param || strings.param, dimension = L.unit || strings.unit
  const rule = { style: 'thin', color: { argb: 'FFB5C4D4' } }
  const headerStyle = { rule, color: 'FF17365D', height: 18 }
  const sections = sectionsOf(model).map(section => ({
    ...section, capacities: capacityMatrixParts(section.summary.cap, dimension)
  }))
  const sla = slaMatrixTables(model)
  const last = Math.max(3, ...sla.map(t => t.head.length), ...sections.map(s => Math.max(
    Math.min(4, s.links.length) + 2, ...s.capacities.map(t => t.head.length))))
  const ws = wb.addWorksheet(en ? 'Overview' : '总览', { views: [{ showGridLines: false, state: 'frozen', ySplit: 5,
    ...(last > 6 ? { xSplit: 2, topLeftCell: 'C6' } : {}) }] })
  matrixColumns(ws, last, { parameter: en ? 36 : 27, link: last === 3 ? 24 : last > 6 ? 12 : 15 })
  ws._referenceHeadings = new Set(); ws._engineeringKeep = []
  const put = (r, c, value, heading = false, raw) => {
    const cell = ws.getCell(r, c)
    if (value === null || value === undefined || value === '') cell.value = null
    else numericReading(cell, value, raw)
    cell.font = { name: heading ? '仿宋_GB2312' : '宋体', size: heading ? 12 : 10,
      bold: heading, color: { argb: heading ? 'FF000080' : 'FF000000' }, ...(heading ? { underline: true } : {}) }
    cell.alignment = { horizontal: c === 1 ? 'left' : 'right', vertical: 'middle', wrapText: false }
    return cell
  }
  put(3, 1, doc.title || (en ? 'Link Budget Results' : '链路预算计算结果'), true).font = {
    name: '仿宋_GB2312', size: 22, bold: true, color: { argb: 'FF0000FF' }
  }
  ws.getRow(3).height = 37.5
  put(4, 1, [doc.org, doc.docNo, doc.date].filter(Boolean).join('    ')).font = { name: '仿宋_GB2312', size: 14, bold: true }
  ws.getRow(4).height = 28.5
  let r = 5, headingStart = null
  const heading = (title) => {
    if (headingStart === null) headingStart = r
    ws.mergeCells(r, 1, r, last)
    put(r, 1, title, true); ws._referenceHeadings.add(r)
    ws.getRow(r++).height = 21
  }
  const table = ({ head, rows, groupRows = [], rawRows = [], numberRow, align = [] }) => {
    if (!head.length || !rows.length) return
    const start = headingStart === null ? r : headingStart
    headingStart = null
    r = writeReferenceHeader(ws, r, head, numberRow, headerStyle)
    const header = r - 1
    rows.forEach((values, ri) => {
      values.forEach((value, ci) => {
        const cell = put(r, ci + 1, value, false, rawRows[ri]?.[ci])
        if (align[ci]) cell.alignment = { ...cell.alignment, horizontal: align[ci] }
        if (groupRows[ri]) cell.font = { name: '仿宋_GB2312', size: 10, bold: true, underline: true }
        if (ci >= 2) cell.border = { left: rule }
      })
      ws.getRow(r++).height = 15
    })
    head.forEach((_, ci) => { const cell = ws.getCell(r - 1, ci + 1); cell.border = { ...cell.border, bottom: rule } })
    ws._engineeringKeep.push([start, rows.length <= 30 ? r - 1 : Math.min(r - 1, header + 2)])
    if (rows.length > 10) ws._engineeringKeep.push([r - 3, r - 1])
    ws.getRow(r++).height = 7
  }
  heading(en ? 'Key link results' : '链路主要结果')
  for (const section of sections) {
    if (section.title) heading(section.title)
    const metrics = section.summary.metrics || []
    // Match Word's four-link batches, including failed/unavailable columns.
    for (let from = 0; from < section.links.length; from += 4) {
      const part = section.links.slice(from, from + 4)
      const numbers = part.map(l => '#' + l.no)
      const paths = part.some(l => l.txName || l.rxName) && part.map(l => [l.txName, l.rxName].filter(Boolean).join(' → ') || '—')
      if (metrics.length) table({
        numberRow: paths ? [en ? 'Link No.' : '链路编号', '', ...numbers] : null,
        head: [param, dimension, ...(paths || numbers)], align: ['left', 'center'],
        rows: metrics.map(m => [...metricColumns(m.label, m.unit), ...m.values.slice(from, from + part.length)]),
        rawRows: metrics.map(m => [null, null, ...(m.rawValues || []).slice(from, from + part.length)])
      })
    }
    if (section.capacities.length) {
      heading(L.capacity || (en ? 'Capacity' : '容量汇总'))
      section.capacities.forEach(table)
    } else if (section.summary.stats?.length) {
      heading(L.capacity || (en ? 'Capacity' : '容量汇总'))
      // 端到端及旧快照的统计值以「数值 量纲」存储。只拆数值，缺失标记保持原样。
      table({ head: [param, dimension, L.value || strings.value], align: ['left', 'center'],
        rows: section.summary.stats.map(({ label, value }) => {
          const match = /^([+-]?\d+(?:\.\d+)?)\s+(\S+)$/.exec(value)
          return match ? [label, '(' + match[2] + ')', match[1]] : [label, '', value]
        }) })
    }
  }
  for (const block of sla) {
    heading(block.title); table(block)
  }
  appendExcelReferences(ws, referenceRows(model), en)
  return ws
}

async function buildReportWorkbook(model) {
  const { addEngineeringMatrices, finishEngineeringWorkbook } = require('./reportEngineering')
  const lang = model.lang === 'en' ? 'en' : 'zh'
  // 旧快照可能没有链路编号。只补齐导出副本，保留各节的全局编号。
  const links = (model.links || []).map((link, i) => link.no ? link : { ...link, no: i + 1 })
  model = { ...model, links }

  const wb = new ExcelJS.Workbook()
  wb.creator = (model.doc && model.doc.org) || (lang === 'en' ? 'Satellite Link Budget Workbench' : '卫星链路预算工作台')
  wb.title = (model.doc && model.doc.title) || ''
  wb.created = new Date()

  addReportOverviewSheet(wb, model)
  // Keep the supplied Link_result engineering matrices as the detailed view.
  addEngineeringMatrices(wb, model, { matrixFigures })
  finishEngineeringWorkbook(wb, model)
  // logo 使用上传文件的实际比例，贴在参考模板左上角。
  const logo = model.doc && model.doc.logo
  if (logo && logo.dataUrl) wb.eachSheet((ws) => placeLogo(wb, ws, logo, Math.max(1, ws.actualColumnCount || ws.columnCount || 1)))
  // 此出口严格保留用户 Link_result 字体，不再套用 Word 字体档。
  return wb.xlsx.writeBuffer()
}

// ===== 日凌预报报告（Word，交付级）=====
// 渲染端按平台显示时区逐个端点换算，主进程只排版。
// 新版模型与状态归属站 × 季，逐事件数据以峰值当天为准；旧版模型仍可从站级读取。
function soKV(k, v) {
  return new TableRow({ children: [
    new TableCell({ width: { size: 30, type: WidthType.PERCENTAGE }, children: [new Paragraph({ children: [new TextRun({ text: String(k), size: 18, color: '666666' })] })] }),
    new TableCell({ width: { size: 70, type: WidthType.PERCENTAGE }, children: [new Paragraph({ children: [new TextRun({ text: String(v), size: 18 })] })] })
  ] })
}
// 太阳亮温与 F10.7 来源（季模型和事件日分别显示）。
const SO_F107_SRC = {
  daily: '观测', forecast45: '45 天预报', monthly: '观测月均',
  predicted: '预测', 'predicted-tail': '预测末值', default: '缺省'
}
const SO_F107_SRC_EN = {
  daily: 'observed', forecast45: '45-day forecast', monthly: 'observed monthly mean',
  predicted: 'predicted', 'predicted-tail': 'last predicted value', default: 'default'
}
// 日凌三件导出（Word / Excel / ICS）的语言：payload.lang（渲染端 curLang()，主进程兜底读发起窗口）
const soEn = (p) => !!(p && p.lang === 'en')
const soNum = (v, d, u) => (v == null || !Number.isFinite(+v)) ? '—' : ((+v).toFixed(d) + (u ? ' ' + u : ''))
function soModel(st, sea, d) {
  const m = sea.model || st
  const flux = d && Object.hasOwn(d, 'f107') ? d : m
  return {
    solarTemp: d?.solarTemp ?? m.solarTemp,
    f107: flux.f107, f107At: flux.f107At, f107Source: flux.f107Source,
    f107Product: flux.f107Product, f107FetchedAt: flux.f107FetchedAt,
    threshold: d?.thresholdAngle ?? sea.thresholdAngle ?? st.thresholdAngle,
    az: d?.satAz ?? sea.satAz ?? st.satAz, el: d?.satEl ?? sea.satEl ?? st.satEl
  }
}
function soSunTempText(m, en) {
  const temp = soNum(m.solarTemp, 0, 'K')
  if (!(m.f107 > 0)) return temp
  const src = (en ? SO_F107_SRC_EN : SO_F107_SRC)[m.f107Source] || m.f107Source
  return [temp, 'F10.7 ' + m.f107, src, m.f107At, m.f107Product, m.f107FetchedAt].filter(Boolean).join(' · ')
}
function soCriterion(crit, en) {
  if (crit.mode === 'geometric') return en ? 'Geometric' : '纯几何'
  return (en ? 'C/N degradation' : 'C/N 恶化') + ' ≥ ' + (crit.degDb || 1) + ' dB'
}
// 门限角取计算结果，避免从已经舍入的波束宽重算。历史复算沿用其原始门限。
function soEventCriterion(crit, en, sea, model) {
  const label = soCriterion(crit, en)
  const threshold = soNum(model.threshold, 3, '°')
  if (crit.mode === 'geometric' && sea.model?.thresholdAngleSource === 'itu-s1525-1-annex2') {
    return label + ' · ITU-R S.1525-1 ' + (en ? 'Annex 2' : '附件 2') + ' · θ_th = (θ_3dB + 0.48°)/2 = ' + threshold
  }
  return label + ' · θ_th ' + threshold
}
function soWindowLabel(geometric, en) {
  if (geometric) return en ? 'Start / closest approach / end ' : '开始 / 最小夹角时刻 / 结束 '
  return en ? 'Start/peak/end ' : '起峰止 '
}
// 日期批注和日历共用几何量。接收参数及射电模型仅用于旧恶化判据报告。
function soEventMetric(geometric, d, en) {
  return geometric ? (en ? 'Minimum separation ' : '最小夹角 ') + soNum(d.sep, 3, '°') : 'ΔC/N ' + d.peakDb + ' dB'
}
function soReceiver(st, en) {
  const plane = st.noiseReference === 'antenna' ? (en ? 'Antenna' : '天线端') : (en ? 'Receiver input' : '接收机输入端')
  return plane + ' · ' + st.sysTemp + ' K · ' + (en ? 'Feeder loss ' : '馈损 ') + (st.feederLossDb ?? 0) +
    ' dB · ' + (en ? 'Atmospheric loss ' : '大气衰减 ') + (st.propagationLossDb ?? 0) + ' dB · ' +
    (en ? 'Main beam efficiency ' : '主瓣效率 ') + (st.mainBeamEfficiency ?? 1)
}
function soIssue(sea, en) {
  if (sea.model?.propagationFailed) return en ? 'Orbit propagation failed' : '轨道传播失败'
  if (sea.status === 'partial') {
    const counts = sea.scanDays ? ' · ' + sea.coverageDays + '/' + sea.scanDays + ' d' +
      (sea.partialDays ? (en ? ' · Partial days ' : ' · 部分覆盖 ') + sea.partialDays + ' d' : '') : ''
    return (en ? 'Partial ephemeris coverage' : '星历覆盖不完整') + counts
  }
  if (sea.status === 'insufficient-range') return en ? 'Insufficient search range' : '搜索范围不足'
  if (sea.status === 'no-ephemeris') return en ? 'No ephemeris' : '无可用星历'
  return sea.error || ''
}
function soOrbit(d, en) {
  if (d.orbitKind === 'overlay') return en ? 'Ephemeris overlay' : '叠加星历'
  if (d.orbitKind === 'ephem') return en ? 'Ephemeris file' : '星历文件'
  if (d.orbitKind === 'sgp4') return 'SGP4 · Δt ' + soNum(d.epochAgeDays, 2, 'd')
  return ''
}
function soAntenna(st, sea, en) {
  return (en ? 'Altitude ' : '海拔 ') + soNum(st.altitudeM ?? 0, 2, 'm') + ' · ' + st.freq + ' GHz · ' +
    st.diameter + ' m · θ_3dB ' + soNum(sea.beamWidth ?? st.beamWidth, 3, '°')
}
function soUtcWindow(d) {
  const time = (date, hms) => (date || d.dateUTC) + ' ' + hms
  return [time(d.dateUTC, d.startUtc), time(d.peakDateUTC, d.peakUtc), time(d.endDateUTC, d.endUtc)].join(' / ')
}

// Word 和日历复用结果栏的显示串。跨日日期、每个端点的夏令时偏移均已在 sunSection 中处理。
function soScheduleLabels(en) {
  return en ? ['Date', 'Start time', 'Closest approach', 'End time', 'Duration']
    : ['日期', '开始时刻', '最小夹角时刻', '结束时刻', '时长']
}
function soScheduleValues(d) {
  return [d.dateDisp || d.date, d.startDisp, d.peakDisp, d.endDisp, d.durStr]
}
function soScheduleIssues(sea, en) {
  return [soIssue(sea, en), ...(sea.model?.ephemWarnings || [])].filter(Boolean)
}
function soSeason(sn, en) {
  if (sn === 'vernal') return en ? 'Vernal equinox' : '春分'
  return en ? 'Autumnal equinox' : '秋分'
}

// 日凌时间表按结果区浅色样式排版。内部链接回到本季标题，悬停时可查原始读数。
function soScheduleWord(p, seasons, stations, en) {
  const sat = p.sat || {}
  const page = { size: { width: 11906, height: 16838 }, margin: { top: 1080, bottom: 1080, left: 1153, right: 1153 } }
  const width = page.size.width - page.margin.left - page.margin.right
  const labels = soScheduleLabels(en)
  const columns = labels.map(() => width / labels.length)
  const border = { style: BorderStyle.SINGLE, size: 4, color: 'DADADA' }
  const font = { ascii: FNT, hAnsi: FNT, cs: FNT, eastAsia: p.fonts?.cjkBody || (en ? 'DengXian' : '等线') }
  const run = (text, options = {}) => new TextRun({ text: String(text ?? ''), font, color: '292929', size: 22, ...options })
  const kids = []
  function heading(level, text, right, mark) {
    const title = run(text, { size: [0, 34, 27, 23][level], bold: true })
    const children = mark ? [new BookmarkStart('SunSeason' + mark, mark), title, new BookmarkEnd(mark)] : [title]
    if (right) children.push(new TextRun({ children: [new Tab()] }), run(right, { size: level === 1 ? 24 : 20, color: '505050', bold: false }))
    kids.push(new Paragraph({
      heading: HeadingLevel['HEADING_' + level], keepNext: true, keepLines: true,
      spacing: { before: [0, 0, 300, 200][level], after: level === 3 ? 95 : 30 },
      tabStops: [{ type: TabStopType.RIGHT, position: width }], children
    }))
  }
  const status = (text, keepNext = false, empty = false) => new Paragraph({
    spacing: { before: 40, after: 80 }, keepNext, alignment: empty ? AlignmentType.CENTER : AlignmentType.LEFT,
    children: [run(text, { size: 20, color: empty ? '707070' : '9C5751' })]
  })
  function tableRow(values, { mark, tips, peak, keepNext } = {}) {
    const header = !mark
    return new TableRow({ tableHeader: header, cantSplit: true, children: values.map((text, i) => {
      const accent = peak && i === 4
      const value = run(text, header ? { color: '505050', size: 21, bold: true }
        : accent ? { bold: true, color: '4475A7' } : {})
      // docx 的 InternalHyperlink 未暴露 w:tooltip。
      const content = tips?.[i] ? new BuilderElement({
        name: 'w:hyperlink', attributes: {
          anchor: { key: 'w:anchor', value: 'SunSeason' + mark },
          tooltip: { key: 'w:tooltip', value: tips[i] }
        }, children: [value]
      }) : value
      return new TableCell({
        width: { size: columns[i], type: WidthType.DXA }, verticalAlign: VerticalAlign.CENTER,
        shading: header ? { fill: 'F3F3F3' } : undefined,
        children: [new Paragraph({
          alignment: AlignmentType.CENTER, keepNext: header || keepNext,
          spacing: { before: 0, after: 0, line: 270 }, children: [content]
        })]
      })
    }) })
  }
  const satellite = [...new Set([sat.name, sat.slotText].filter(Boolean))].join('  ')
  const year = p.year == null ? '' : p.year + (en ? ' ' : ' 年')
  heading(1, year + (en ? 'Sun Outage Forecast' : '日凌预报'), satellite)
  let mark = 0
  for (const st of stations) {
    const sections = seasons.filter(sn => st[sn])
    const zones = new Set(sections.map(sn => st[sn].tzLabel).filter(Boolean))
    const common = zones.size > 1 ? '' : [...zones][0] || p.tzLabel || 'UTC'
    // 常见短表让本站两季同页。长表可跨页，逐页重复表头。
    const together = sections.reduce((n, sn) => n + (st[sn].rows?.length || 0), 0) <= 14
    heading(2, st.name || (en ? 'Earth station' : '地球站'), common)
    if (st.error && !sections.some(sn => !st[sn].error)) {
      kids.push(status(st.error))
      continue
    }
    for (const sn of sections) {
      const sea = st[sn]
      const rows = sea.error ? [] : sea.rows || []
      heading(3, soSeason(sn, en), common ? '' : sea.tzLabel, ++mark)
      const issues = soScheduleIssues(sea, en)
      const nextSeason = together && sn !== sections.at(-1)
      for (const issue of issues) kids.push(status(issue, rows.length > 0 || nextSeason))
      if (!rows.length) {
        if (!issues.length) kids.push(status(en ? 'No sun transits this season.' : '本季无日凌事件。', nextSeason, true))
        continue
      }
      const span = sea.model?.ephemSpan
      const dateTip = [sat.noradId && 'NORAD ' + sat.noradId, span && span.start + ' ~ ' + span.end].filter(Boolean).join(' · ')
      const body = rows.map((d, i) => {
        const m = soModel(st, sea, d)
        const peakTip = [
          soEventMetric(true, d, en), soOrbit(d, en),
          'Az ' + soNum(m.az, 2, '°') + ' · El ' + soNum(m.el, 2, '°'),
          soAntenna(st, sea, en), soEventCriterion(p.criterion, en, sea, m)
        ].filter(Boolean).join(' · ')
        return tableRow(soScheduleValues(d), {
          mark, tips: { 0: dateTip, 2: peakTip, 4: soNum(d.durSec, 3, 's') }, peak: d.isPeak,
          keepNext: nextSeason || (rows.length <= 14 && i + 1 < rows.length)
        })
      })
      kids.push(new Table({
        width: { size: width, type: WidthType.DXA }, layout: TableLayoutType.FIXED, columnWidths: columns,
        margins: { top: 85, bottom: 85, left: 60, right: 60 },
        borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border },
        rows: [tableRow(labels), ...body]
      }))
    }
  }
  const ids = ['VSOP87', 'IERS TN 21']
  if (stations.some(st => seasons.some(sn => st[sn]?.model?.thresholdAngleSource === 'itu-s1525-1-annex2'))) {
    ids.unshift('ITU-R S.1525-1')
  }
  if (stations.some(st => seasons.some(sn => st[sn]?.rows?.some(d => d.orbitKind === 'sgp4')))) ids.push('AIAA 2006-6753')
  kids.push(...wordReferences(referencesById(ids, p.lang), en, true))
  const doc = new Document({
    styles: wordStyles({ latin: FNT, cjkBody: font.eastAsia }),
    sections: [{ properties: { page }, children: kids }]
  })
  return Packer.toBuffer(doc)
}

function soTd(text, opts) {
  opts = opts || {}
  return new TableCell({ children: [new Paragraph({
    alignment: opts.align === 'right' ? AlignmentType.RIGHT : opts.align === 'center' ? AlignmentType.CENTER : AlignmentType.LEFT,
    children: [new TextRun({ text: String(text), bold: !!opts.bold, size: 18 })]
  })] })
}

// 日凌 Word 报告（多站 × 多季）。payload 由渲染端组装，逐日行已带按显示时区平移好的显示串
// （dateDisp / startDisp / peakDisp / endDisp）—— 主进程只排版不算时刻，不再按经度推时区。
// ★ 没有「强度」列：那是文字判定（见仓库根 CLAUDE.md）。
async function buildSunOutageWord(payload) {
  const p = payload || {}
  const sat = p.sat || {}
  const seasons = (Array.isArray(p.seasons) && p.seasons.length ? p.seasons : ['vernal', 'autumnal'])
    .filter((x) => x === 'vernal' || x === 'autumnal')
  const stations = Array.isArray(p.stations) ? p.stations : []
  const tzLabel = p.tzLabel || 'UTC'
  const crit = p.criterion || {}
  const en = soEn(p)
  if (crit.mode === 'geometric') return soScheduleWord(p, seasons, stations, en)
  // 旧版恶化判据载荷仍使用带接收参数的报告。
  const L = (zh, e) => (en ? e : zh)
  const f = soNum
  const fmtLL = (lat, lon) => `${Math.abs(Number(lat) || 0).toFixed(4)}°${(Number(lat) || 0) >= 0 ? 'N' : 'S'}, ${Math.abs(Number(lon) || 0).toFixed(4)}°${(Number(lon) || 0) >= 0 ? 'E' : 'W'}`
  const par = (s) => (en ? ` (${s})` : `（${s}）`)
  // 定轨、轨道根数和外部星历
  const srcTxt = (() => {
    if (sat.source !== 'ephemeris') return `${L('定轨 · 轨位', 'Orbital slot ·')} ${sat.slotText || '—'}`
    if (sat.spanText) return `${L('星历文件 · 覆盖', 'Ephemeris file · span')} ${sat.spanText}`
    if (sat.orbitType === 'ephem') return L('星历文件', 'Ephemeris file') + (sat.noradId ? ' · NORAD ' + sat.noradId : '')
    return `${L('星历 · 历元', 'Ephemeris · epoch')} ${sat.epoch ? String(sat.epoch).replace('T', ' ').slice(0, 16) : '—'}` +
      (sat.noradId ? ` · NORAD ${sat.noradId}` : '') +
      (sat.inclDeg != null ? ` · ${L('倾角', 'inclination')} ${Number(sat.inclDeg).toFixed(2)}°` : '')
  })()

  const header = new TableRow({ children: [
    soTd(L('序号', 'No.'), { bold: true, align: 'center' }), soTd(L('日期', 'Date'), { bold: true }),
    soTd(L('开始', 'Start'), { bold: true, align: 'right' }),
    soTd(L('峰值', 'Peak'), { bold: true, align: 'right' }),
    soTd(L('结束', 'End'), { bold: true, align: 'right' }), soTd(L('时长', 'Duration'), { bold: true, align: 'right' }),
    soTd('ΔC/N (dB)', { bold: true, align: 'right' }),
    soTd('F10.7 · T☉ (K) · θ_th (°)', { bold: true, align: 'right' }),
    ...(sat.source === 'ephemeris' ? [soTd(L('轨道 · 距历元', 'Orbit · Age'), { bold: true })] : [])
  ] })

  const kids = [
    new Paragraph({ text: L('日凌预报报告', 'Sun Outage Forecast Report'), heading: HeadingLevel.HEADING_1 }),
    new Paragraph({ children: [new TextRun({
      text: en
        ? `${sat.name || '—'} (${sat.slotText || '—'}) · ${p.year != null ? p.year : ''}`
        : `${sat.name || '—'}（${sat.slotText || '—'}）· ${p.year != null ? p.year : ''}`,
      size: 20, color: '444444'
    })] }),
    new Paragraph({ text: '' })
  ]

  for (const st of stations) {
    kids.push(new Paragraph({ text: st.name || L('地球站', 'Earth station'), heading: HeadingLevel.HEADING_2 }))
    kids.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [
      soKV(L('地球站', 'Earth station'), `${st.name || '—'}${par(fmtLL(st.lat, st.lon))}`),
      soKV(L('卫星', 'Satellite'), `${sat.name || '—'} · ${srcTxt}`),
      soKV(L('海拔高度', 'Altitude'), f(st.altitudeM ?? 0, 2, 'm')),
      soKV(L('频率 / 口径', 'Frequency / diameter'), (st.band || '') + ' ' + st.freq + ' GHz · ' + st.diameter + ' m'),
      soKV(L('判据', 'Criterion'), soCriterion(crit, en)),
      soKV(L('接收系统噪声温度', 'Receive system noise temperature'), soReceiver(st, en))
    ] }))
    if (st.error && !seasons.some(sn => st[sn] && !st[sn].error)) {
      kids.push(new Paragraph({ children: [new TextRun({ text: String(st.error), size: 18, color: '9c5751' })] }))
      kids.push(new Paragraph({ text: '' }))
      continue
    }
    for (const sn of seasons) {
      const sea = st[sn]
      if (!sea) continue
      const cn = soSeason(sn, en)
      const rows = Array.isArray(sea.rows) ? sea.rows : []
      const issue = soIssue(sea, en)
      const count = sea.eventCount ?? rows.length
      const total = sea.totalSec ?? rows.reduce((n, ev) => n + (ev.durSec ?? ev.durMin * 60), 0)
      const stat = [
        count + L(' 次', ' events'), sea.days + L(' 个 UTC 日', ' UTC days'),
        L('累计 ', 'Total ') + f(total, 2, 's'), L('单次最长 ', 'Longest event ') + f(sea.maxMin, 1, 'min')
      ]
      const text = [cn, sea.equinoxDate, issue, ...(sea.error ? [] : stat)].filter(Boolean).join(' · ')
      kids.push(new Paragraph({ children: [new TextRun({ text, bold: true, size: 20 })] }))
      if (sea.error) continue
      const m = soModel(st, sea)
      const span = sea.model?.ephemSpan
      const ref = sea.model?.referenceMs
      kids.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [
        ...(span ? [soKV(L('星历覆盖', 'Ephemeris span'), span.start + ' ~ ' + span.end)] : []),
        soKV(L('指向', 'Pointing'), 'Az ' + f(m.az, 2, '°') + ' · El ' + f(m.el, 2, '°') +
          (Number.isFinite(ref) ? ' · ' + new Date(ref).toISOString() : '')),
        soKV(L('3 dB 波束宽 / 分点门限角', 'Beamwidth / equinox threshold'), f(sea.beamWidth ?? st.beamWidth, 3, '°') + ' / ' + f(m.threshold, 3, '°')),
        soKV(L('分点日太阳亮温', 'Equinox brightness temperature'), soSunTempText(m, en)),
        soKV(L('时标', 'Time scale'), sea.tzLabel || tzLabel)
      ] }))
      if (!rows.length) { kids.push(new Paragraph({ text: '' })); continue }
      kids.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [header, ...rows.map((d, i) => new TableRow({ children: [
        soTd(i + 1, { align: 'center' }),
        soTd(String(d.dateDisp || '') + (d.isPeak ? ' ★' : ''), { bold: !!d.isPeak }),
        soTd(d.startDisp || '', { align: 'right' }),
        soTd(d.peakDisp || '', { align: 'right', bold: !!d.isPeak }),
        soTd(d.endDisp || '', { align: 'right' }),
        soTd(d.durStr || f(d.durMin, 1, 'min'), { align: 'right' }),
        soTd(d.peakDb, { align: 'right' }),
        soTd([d.f107 ?? m.f107 ?? '—', d.solarTemp ?? m.solarTemp ?? '—', d.thresholdAngle ?? m.threshold ?? '—'].join(' · '), { align: 'right' }),
        ...(sat.source === 'ephemeris' ? [soTd(soOrbit(d, en))] : [])
      ] }))] }))
      kids.push(new Paragraph({ text: '' }))
    }
  }

  kids.push(new Paragraph({ children: [new TextRun({
    text: L(
      '太阳站心视位置采用 VSOP87 和 IAU 1980 章动。日面按均匀盘与高斯主瓣卷积，3 dB 波束全宽取输入值或 70λ/D。太阳亮温来自 NoRP 回归谱和 F10.7，17 GHz 以上按 35、80 GHz 标定锚点外推。SGP4 外推不包含轨道保持机动。',
      'Solar positions use topocentric VSOP87 with IAU 1980 nutation. A uniform solar disc is convolved with a Gaussian beam of the specified full 3 dB width or 70λ/D. Brightness follows the NoRP regression on F10.7, extrapolated above 17 GHz from calibration at 35 and 80 GHz. SGP4 excludes station-keeping manoeuvres.'
    ),
    size: 16, color: '999999'
  })] }))

  kids.push(...wordReferences(referencesById(['VSOP87', 'IERS TN 21', 'NoRP', 'NOAA SWPC'], p.lang), en, true))
  const doc = new Document({ styles: wordStyles(p.fonts), sections: [{ children: kids }] })
  return Packer.toBuffer(doc)
}

// ============================ 大气传播分析 批量结果 Excel（通用，面向各类卫星）============================
// payload：{ direction:'down'|'up', rainModel:'auto'|'manual', rows:[算例输入行], results:[core 结果] }。
// Sheet1「大气传播分析结果」= 每行一个算例（输入 + 计算结果就地并排）；每算例再出一张 SatMaster 版详情表。
const POL_CN = { V: '垂直线极化 (V)', H: '水平线极化 (H)', C: '圆极化 (C)', RHCP: '右旋圆极化 (RHCP)', LHCP: '左旋圆极化 (LHCP)' }
const POL_EN = { V: 'Vertical (V)', H: 'Horizontal (H)', C: 'Circular (C)', RHCP: 'Right-hand circular (RHCP)', LHCP: 'Left-hand circular (LHCP)' }
const rainFields = require('../../src/rain/resultFields.json')
const rainFmt = digits => digits ? '0.' + '0'.repeat(digits) : '0'

function rainDetailRows(r, row, down, en) {
  const L = (zh, e) => (en ? e : zh)
  const POL = en ? POL_EN : POL_CN
  const s = r.s8
  const fields = schema => schema.filter(([key]) => down || !['dnd', 'gtDegradation'].includes(key))
    .map(([key, zh, english, unit, digits]) => {
      const value = key.split('.').reduce((obj, k) => obj?.[k], r)
      return [L(zh, english), Number.isFinite(value) ? value : '—', unit, rainFmt(digits)]
    })
  return [
    [L('输入参数', 'Inputs'), null, null],
    [L('地球站', 'Earth station'), row.stationName || '—', ''],
    [L('地球站纬度', 'Earth station latitude'), r.lat, '°', '0.00000'],
    [L('地球站经度', 'Earth station longitude'), r.lon, '°', '0.00000'],
    [L('海拔高度', 'Height above mean sea level'), r.altitude, 'km', '0.000000'],
    ...(s ? [
      [L('轨道高度', 'Orbital altitude'), s.orbitAltKm, 'km'],
      [L('轨道倾角', 'Orbital inclination'), s.inclDeg, '°']
    ] : [[L('GEO 轨位', 'GEO orbital slot'), r.satLon ?? '—', '°E']]),
    [L('频率', 'Frequency'), r.freq, 'GHz', '0.0000##'],
    [L('极化', 'Polarization'), POL[r.polDisplay] || POL[r.pol] || r.polDisplay || r.pol || '—', ''],
    [L('极化倾角', 'Polarization tilt angle'), r.tau, '°', '0.000'],
    [L('天线口径', 'Antenna diameter'), r.diameter, 'm'],
    [L('天线口径效率', 'Antenna aperture efficiency'), r.efficiency, '%'],
    [L('降雨率 R₀.₀₁', 'Rain rate R₀.₀₁'), r.rainRate, 'mm/h', '0.0000##'],
    [L('年可用度', 'Annual availability'), r.availability, '%', '0.000#####'],
    [L('年超越概率', 'Annual exceedance probability'), r.unavailPct, '%', '0.000#####'],
    ...(down ? [
      [L('晴空系统噪声温度', 'Clear-sky system noise temperature'), r.systemNoiseTemp, 'K'],
      [L('接收馈线损耗', 'Receive feeder loss'), r.feederLoss, 'dB', '0.000']
    ] : []),
    [L('链路方向', 'Link direction'), down ? L('下行', 'Downlink') : L('上行', 'Uplink'), ''],
    [L('链路几何', 'Link geometry'), null, null],
    ...(s ? [
      [L('最小工作仰角', 'Minimum operating elevation'), s.minElevDeg, '°'],
      [L('可达最高仰角', 'Maximum reachable elevation'), s.maxElevDeg, '°'],
      [L('卫星可见时间占比', 'Satellite visibility'), Number.isFinite(s.visFrac) ? s.visFrac * 100 : null, '%', '0.00000'],
      [L('可见期间传播可用度', 'Propagation availability during visibility'), s.conditionalAvailability, '%', '0.000#####'],
      [L('全时段系统可用度', 'Overall system availability'), s.systemAvailability, '%', '0.000#####'],
      [L('仰角增量宽度', 'Elevation bin width'), s.binDeg, '°'],
      [L('仰角增量个数', 'Elevation bin count'), s.binCount, ''],
      [L('总大气衰减等效仰角', 'Equivalent elevation for total atmospheric attenuation'), r.elevation, '°', '0.000'],
      [L('最小仰角总大气衰减', 'Total atmospheric attenuation at minimum elevation'), s.attenAtMinElev, 'dB', '0.000']
    ] : [
      [L('仰角', 'Elevation'), r.elevation, '°', '0.000'],
      [L('方位角', 'Azimuth'), r.azimuth ?? '—', '°', '0.000'],
      [L('星地斜距', 'Slant range'), r.slantRange ?? '—', 'km', '0.000']
    ]),
    [L('传播结果', 'Propagation results'), null, null],
    ...fields(rainFields.main),
    [L('传播模型参数', 'Propagation model parameters'), null, null],
    ...fields(rainFields.details)
  ]
}

// 《三线表模板_TimesNewRoman_11pt.xlsx》（用户 Excel 文档模板）口径的表格工厂 —— 雨衰导出全簿统一用这一套：
// 全表 11 磅；表题在表上方居中加粗（表 N  标题，表号逐 sheet 自增）；顶线/底线 medium、表头下栏目线 thin；
// 无竖线、无表体内部横线、无底纹；表注在底线下方以「注：」起首；首列左对齐缩进 1，其余列居中；同列小数位一致。
// lang：'en' 时表题写「Table N」、表注以「Note: 」起首（雨衰 / 过境导出跟界面语言；缺省中文，版式不变）
function tplSheet(ws, startNo, lang) {
  const en = lang === 'en'
  let rn = 1
  let tableNo = startNo || 0   // 起始表号（跨 sheet 连号的调用方传上一张的号；缺省从表 1 起）
  return {
    // 页首标题（模板「使用说明」页样式：加粗 13 磅、左对齐），下带一空行
    heading(text) {
      const c = ws.getCell(rn, 1)
      c.value = text; c.font = { name: CJK, size: 13, bold: true }
      ws.getRow(rn).height = 27.75
      rn += 2
    },
    caption(text, span) {
      ws.mergeCells(rn, 1, rn, span)
      tableNo++
      const c = ws.getCell(rn, 1)
      c.value = en ? `Table ${tableNo}  ${text}` : `表 ${tableNo}  ${text}`
      c.font = { name: CJK, size: 11, bold: true }
      c.alignment = { horizontal: 'center', vertical: 'middle' }
      ws.getRow(rn).height = 25.5
      rn++
    },
    headRow(cells) {
      cells.forEach((h, i) => {
        const c = ws.getCell(rn, i + 1)
        c.value = h
        c.font = { name: typeof h === 'number' ? FNT : CJK, size: 11 }
        c.alignment = i === 0
          ? { horizontal: 'left', vertical: 'middle', indent: 1 }
          : { horizontal: 'center', vertical: 'middle', wrapText: true }
      })
      setRowBorder(ws, rn, 1, cells.length, { top: MED, bottom: THIN })
      ws.getRow(rn).height = 21.75
      rn++
    },
    // fmts[i]：该列数字的小数位格式（模板：同列小数位一致）；'—' / 文本原样入格；Date 值配日期格式（如 'yyyy-mm-dd hh:mm:ss'）
    dataRow(vals, fmts) {
      vals.forEach((v, i) => {
        const c = ws.getCell(rn, i + 1)
        c.value = typeof v === 'number' && !Number.isFinite(v) ? '—' : v
        if (fmts && fmts[i] && (typeof v === 'number' || v instanceof Date)) c.numFmt = fmts[i]
        c.font = { name: typeof v === 'number' ? FNT : CJK, size: 11 }
        c.alignment = i === 0
          ? { horizontal: 'left', vertical: 'middle', indent: 1 }
          : { horizontal: 'center', vertical: 'middle' }
      })
      ws.getRow(rn).height = 19.5
      rn++
    },
    // 表体最后一行的底线（medium）
    endTable(span) { setRowBorder(ws, rn - 1, 1, span, { bottom: MED }) },
    note(text, span) {
      ws.mergeCells(rn, 1, rn, span)
      const c = ws.getCell(rn, 1)
      c.value = (en ? 'Note: ' : '注：') + text
      c.font = { name: CJK, size: 11 }
      c.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true, indent: 1 }
      // 行高按折行数估：合并区可容纳字符数 ≈ 跨列宽度之和 ÷ 2（中文全角）
      const wSum = Array.from({ length: span }, (_, i) => ws.getColumn(i + 1).width || 10).reduce((a, b) => a + b, 0)
      ws.getRow(rn).height = Math.max(19.5, Math.ceil((text.length + 2) / Math.max(10, wSum / (en ? 1.1 : 2.1))) * 16 + 4)
      rn++
    },
    skip(n) { rn += (n == null ? 1 : n) }
  }
}

async function buildRainAttenuationExcel(payload) {
  const { direction = 'down', rainModel = 'auto', orbitMode = 'geo', rows = [], results = [] } = payload || {}
  const down = direction !== 'up'
  const dv = payload && payload.div
  const hasDiv = !!(dv && !dv.error && dv.activeCount && dv.system)
  const lang = payload && payload.lang === 'en' ? 'en' : 'zh'
  const en = lang === 'en'
  const L = (zh, e) => (en ? e : zh)
  const tailNote = L('超越概率低于 0.001% 时，雨衰按 Weibull 分布外推，合成闪烁取 0.001% 处的值。该区间为工程估算，超出 P.618-14 预测范围。',
    'Below 0.001% exceedance, rain attenuation uses a Weibull tail and scintillation is held at 0.001%. These estimates are outside the P.618-14 prediction range.')
  const wb = new ExcelJS.Workbook()
  wb.creator = L('卫星仿真平台', 'Satellite Simulation Platform'); wb.created = new Date()

  // —— Sheet 1：批量结果（每行一个算例，三线表模板版式）。多站汇总打开时不出（其数据已被「多站汇总」页覆盖）——
  if (!hasDiv) {
    // 冻结线钉在表头行（页首标题 1 + 空行 2 + 表题 3 + 表头 4）
    const ws = wb.addWorksheet(L('大气传播分析结果', 'Atmospheric Propagation Results'), { views: [{ showGridLines: false, state: 'frozen', ySplit: 4, xSplit: 1 }] })
    const isNgso = orbitMode === 'ngso'
    const cols = [
      { k: 'stationName', h: L('地球站', 'Earth station'), w: 14, text: true },
      { k: 'latitude', h: L('纬度 (°)', 'Latitude (°)'), w: 12 },
      { k: 'longitude', h: L('经度 (°)', 'Longitude (°)'), w: 12 },
      { k: 'altitude', h: L('海拔高度 (km)', 'Height above mean sea level (km)'), w: 16, res: true, fmt: '0.000000' },
      { k: 'elevation', h: isNgso ? L('总大气衰减等效仰角 (°)', 'Equivalent elevation for total atmospheric attenuation (°)') : L('仰角 (°)', 'Elevation (°)'), w: 15, res: true, fmt: '0.000' },
      { k: 'frequency', h: L('频率 (GHz)', 'Frequency (GHz)'), w: 12 },
      { k: 'polarization', h: L('极化', 'Polarization'), w: 12, text: true },
      { k: 'tau', h: L('极化倾角 (°)', 'Polarization tilt angle (°)'), w: 12, res: true, fmt: '0.000' },
      { k: 'rainRate', h: L('降雨率 R₀.₀₁ (mm/h)', 'Rain rate R₀.₀₁ (mm/h)'), w: 18, res: true, fmt: '0.0000##' },
      { k: 'availability', h: isNgso ? L('可见期可用度 (%)','Availability while visible (%)') : L('年可用度 (%)', 'Annual availability (%)'), w: 14, res: true, fmt: '0.000#####' },
      ...(isNgso ? [{ k:'annualAvailability', h:L('全年系统可用度 (%)','Annual service availability (%)'),w:18,res:true,fmt:'0.000#####' }] : []),
      { k: 'unavailPct', h: isNgso ? L('可见期超越概率 (%)','Exceedance while visible (%)') : L('年超越概率 (%)', 'Annual exceedance probability (%)'), w: 16, res: true, fmt: '0.000#####' },
      ...(down ? [{ k: 'systemNoiseTemp', h: L('晴空系统噪声温度 (K)', 'Clear-sky system noise temperature (K)'), w: 18 }] : []),
      ...rainFields.main.filter(([key]) => down || !['dnd', 'gtDegradation'].includes(key))
        .map(([k, zh, english, unit, digits]) => ({ k, h: L(zh, english) + ' (' + unit + ')', w: 18, res: true, fmt: rainFmt(digits) }))
    ]
    const ncol = cols.length
    cols.forEach((c, i) => { ws.getColumn(i + 1).width = c.w })
    const fmts = cols.map((c) => c.fmt || '')
    const T = tplSheet(ws, 0, lang)
    T.heading(L('大气传播分析结果', 'Atmospheric Propagation Analysis Results'))
    T.caption(L('大气传播分析批量结果', 'Batch atmospheric propagation results'), ncol)
    T.headRow(cols.map((c) => c.h))
    rows.forEach((row, ri) => {
      const r = results[ri] || {}
      const vals = cols.map((c) => {
        const v = c.res ? (r.error ? '✕' : (r[c.k] ?? '—')) : row[c.k]
        return c.text ? (v == null ? '' : v) : numOrText(v)
      })
      T.dataRow(vals, fmts)
    })
    if (rows.length) T.endTable(ncol)
    // 全局几何：优先 payload.geom（新导出）；缺则从首个成功结果兜底（r.s8 / r.satLon）
    const gm = (payload && payload.geom) || {}
    const firstOk = results.find((x) => x && !x.error) || {}
    const s8i = firstOk.s8 || {}
    const gv = (v, d) => (v == null || !Number.isFinite(+v)) ? '—' : (+v).toFixed(d)
    const geomTxt = en
      ? (isNgso
        ? `NGSO near-circular ${gv(gm.orbitAltKm != null ? gm.orbitAltKm : s8i.orbitAltKm, 0)} km, inclination ${gv(gm.inclDeg != null ? gm.inclDeg : s8i.inclDeg, 1)}°, minimum elevation ${gv(gm.minElevDeg != null ? gm.minElevDeg : s8i.minElevDeg, 1)}° (ITU-R P.618-14 §8 separate weighting of each impairment)`
        : `GEO ${gv(gm.satLon != null ? gm.satLon : firstOk.satLon, 1)}°E (elevation from orbital slot)`)
      : isNgso
      ? `NGSO 近圆 ${gv(gm.orbitAltKm != null ? gm.orbitAltKm : s8i.orbitAltKm, 0)} km、倾角 ${gv(gm.inclDeg != null ? gm.inclDeg : s8i.inclDeg, 1)}°、最低仰角 ${gv(gm.minElevDeg != null ? gm.minElevDeg : s8i.minElevDeg, 1)}°（ITU-R P.618-14 §8 各损伤量超越概率分别加权）`
      : `GEO ${gv(gm.satLon != null ? gm.satLon : firstOk.satLon, 1)}°E（按轨位计算仰角）`
    if (en) T.note(`Orbit: ${geomTxt}; link direction: ${down ? 'downlink' : 'uplink'}; rain model: ${rainModel === 'auto' ? 'ITU-R P.837-8 automatic' : 'manual'}; ${rows.length} cases.`, ncol)
    else T.note(`轨道：${geomTxt}；链路方向：${down ? '下行' : '上行'}；降雨模型：${rainModel === 'auto' ? 'ITU-R P.837-8 自动' : '手动'}；共 ${rows.length} 个算例。`, ncol)
    if (results.some(r => r?.extrapolated)) T.note(tailNote, ncol)
  }

  // —— 多站汇总 sheet（「多站汇总」打开并算出时才有 payload.div）——
  // 版式按《三线表模板_TimesNewRoman_11pt》（用户 Excel 文档模板）：全表 11 磅；表题在表上方
  // 居中加粗（表 N  标题）；顶线/底线 medium、表头下栏目线 thin；无竖线、无表体内部横线、无底纹；
  // 表注在底线下方以「注：」起首、左对齐缩进 1；首列左对齐缩进 1，其余列居中；同列小数位一致。
  // 概率和时长以原始数值写入，精度、科学计数法仅由 Excel 数字格式控制。
  if (hasDiv) {
    const sys = dv.system
    const sw = dv.switch || null
    const byAvail = dv.inputMode === 'avail'
    const dsites = Array.isArray(dv.sites) ? dv.sites : []
    const TGT = en
      ? { rainAtten: 'rain attenuation', totalAtten: 'total atmospheric attenuation', dnd: 'total downlink degradation' }
      : { rainAtten: '降雨衰减', totalAtten: '总大气衰减', dnd: '下行总劣化量' }
    const HOURS = 8766
    const fineFmt = v => v > 0 && v < 1e-4 ? '0.000E+00' : '0.000000'
    const fx2 = (v, d) => (v == null || !Number.isFinite(+v)) ? '—' : (+v).toFixed(d)
    const nOrDash = (v) => (v == null || !Number.isFinite(+v)) ? '—' : +v
    const mcols = Math.max(byAvail ? 6 : 7, (Array.isArray(sys.pmf) ? sys.pmf.length : 0) + 1, 5)
    const mws = wb.addWorksheet(L('多站汇总', 'Multi-site Summary'), { views: [{ showGridLines: false }] })
    mws.getColumn(1).width = 18
    mws.getColumn(2).width = 24
    for (let ci = 3; ci <= mcols; ci++) mws.getColumn(ci).width = 14
    const T = tplSheet(mws, 0, lang)
    T.heading(sys.assumption === 'p618' ? 'ITU-R P.618-14 §2.2.4.1' : L('多站可用度（独立中断）', 'Multi-site availability (independent outages)'))

    // —— 表 1  逐站可用度 ——
    const siteHead = [L('站', 'Site')]
    if (!byAvail) siteHead.push(L('可承受 (dB)', 'Margin (dB)'))
    siteHead.push(L('可用度 (%)', 'Availability (%)'), L('年不可用时间 (h)', 'Annual outage (h)'), L('降雨衰减 (dB)', 'Rain attenuation (dB)'), L('总大气衰减 (dB)', 'Total atmospheric attenuation (dB)'))
    if (down) siteHead.push(L('下行总劣化量 (dB)', 'Total downlink degradation (dB)'))
    T.caption(L('逐站可用度', 'Per-site availability'), siteHead.length)
    T.headRow(siteHead)
    // 小数位与结果页逐列同口径（可用度 5 位——2 位会把 99.99 与 99.999 显示成同一个数）
    const siteFmts = ['']
    if (!byAvail) siteFmts.push('0.000')
    siteFmts.push('0.00000', '0.0000000', '0.000', '0.000')
    if (down) siteFmts.push('0.000')
    dsites.forEach((s) => {
      const okS = s.solve && s.solve.state !== 'err'
      const vals = [s.name]
      if (!byAvail) vals.push(nOrDash(s.attenBudgetDb))
      vals.push(
        okS ? nOrDash(s.solve.annualAvailability ?? s.solve.availability) : '—',
        okS ? nOrDash(s.solve.downtimeYear) : '—',
        s.atten ? nOrDash(s.atten.rain) : '—',
        s.atten ? nOrDash(s.atten.total) : '—'
      )
      if (down) vals.push(nOrDash(s.atten?.dnd))
      T.dataRow(vals, siteFmts)
    })
    T.endTable(siteHead.length)
    if (!byAvail) T.note(en ? `Availability inferred from ${TGT[dv.target] || dv.target}.` : `可用度由${TGT[dv.target] || dv.target}门限反解。`, siteHead.length)
    if (dsites.some(s => s.solve?.extrapolated)) T.note(tailNote, siteHead.length)
    T.skip()

    // —— 表 2  系统可用度（级联：P(S≥L) 逐项 → Σ → 切换 → 合计；闭账规则与结果页一致）——
    T.caption(en ? `System availability (${sys.M} sites · at least ${sys.nMin} available)` : `系统可用度（参与 ${sys.M} 站 · 最少可用 ${sys.nMin}）`, 5)
    T.headRow([L('项', 'Item'), L('算式', 'Formula'), L('不可用度 (%)', 'Unavailability (%)'), L('可用度 (%)', 'Availability (%)'), L('年不可用时间 (h)', 'Annual outage (h)')])
    const casRow = (label, formula, v) => {
      const num = v != null && Number.isFinite(v)
      T.dataRow(
        [label, formula, num ? v * 100 : '—', num ? 100 - v * 100 : '—', num ? v * HOURS : '—'],
        ['', '', fineFmt(v * 100), '0.000000', fineFmt(v * HOURS)]
      )
    }
    if (Array.isArray(sys.pmf) && sys.unavail > 0) {
      let shown = 0, lastJ = Math.max(0, sys.L) - 1, nTail = 0
      for (let j = Math.max(0, sys.L); j < sys.pmf.length; j++) {
        const v = sys.pmf[j]
        if (!(v >= sys.unavail * 1e-4) || nTail >= 6) break
        casRow(en ? `Exactly ${j} sites out` : `恰好中断 ${j} 站`, `P(S=${j})`, v)
        shown += v; lastJ = j; nTail++
      }
      const rest = sys.unavail - shown
      if (rest >= sys.unavail * 1e-4) casRow(en ? `Remaining j ≥ ${lastJ + 1}` : `其余 j ≥ ${lastJ + 1}`, `ΣP(S≥${lastJ + 1})`, rest)
    }
    casRow(L('站点中断', 'Site outage'), `P(S≥${sys.L}) = Σ`, sys.unavail)
    if (sw && sw.unavail != null) casRow(L('切换', 'Switchover'), `${fx2(sw.nSwPerYear, 0)} × ${fx2(sw.tSwMin, 3)} min ÷ 525960`, sw.unavail)
    if (sw && sw.total != null) casRow(L('合计', 'Total'), L('站点中断 + 切换', 'site outage + switchover'), sw.total)
    T.endTable(5)
    if (sys.assumption === 'p618') T.note('ITU-R P.618-14 (27)–(36)', 5)
    else if (en) T.note('System unavailability = P(number of simultaneously failed sites ≥ L), L = participating sites − minimum available sites + 1; site outages are treated as independent (Poisson–binomial tail probability).'
      + (sw ? ' Switchover U_sw = count × duration per switchover ÷ 525960 min, added to site outage as an independent term to give the total.' : ''), 5)
    else T.note('系统不可用度 = P(同时中断的站数 ≥ L)，L = 参与站数 − 最少可用站数 + 1，各站中断按相互独立计（Poisson–binomial 尾概率）。'
      + (sw ? '切换 U_sw = 次数 × 单次时长 ÷ 525960 min，作独立可加项与站点中断相加为合计。' : ''), 5)
    T.skip()

    // —— 表 3  中断站数分布 ——
    if (Array.isArray(sys.pmf)) {
      T.caption(L('中断站数分布', 'Distribution of failed sites'), sys.pmf.length + 1)
      T.headRow([L('同时中断站数 j', 'Simultaneously failed sites j')].concat(sys.pmf.map((_, j) => j)))
      const distFmts = ['']
      const distVals = [L('占比 (%)', 'Share (%)')]
      sys.pmf.forEach((v) => {
        distVals.push(Number.isFinite(v) ? v * 100 : '—')
        distFmts.push(fineFmt(v * 100))
      })
      T.dataRow(distVals, distFmts)
      T.endTable(sys.pmf.length + 1)
      T.note(en ? `Sum of columns j ≥ ${sys.L} = site outage.` : `j ≥ ${sys.L} 各列之和 = 站点中断。`, sys.pmf.length + 1)
      T.skip()
    }

    // —— 表 4  切换预算 ——
    if (sw) {
      T.caption(L('切换预算', 'Switchover budget'), 3)
      T.headRow([L('项', 'Item'), L('数值', 'Value'), L('单位', 'Unit')])
      T.dataRow([L('切换时间', 'Switchover time'), nOrDash(sw.tSwMin), 'min'], ['', '0.000', ''])
      T.dataRow([L('切换次数', 'Switchovers'), nOrDash(sw.nSwPerYear), L('次/年', '/yr')], ['', '0', ''])
      T.dataRow([L('切换不可用度', 'Switchover unavailability'), sw.unavail == null ? '—' : sw.unavail * 100, '%'], ['', fineFmt(sw.unavail * 100), ''])
      T.dataRow([L('切换年不可用时间', 'Switchover annual outage'), sw.unavail == null ? '—' : sw.unavail * HOURS, 'h'], ['', fineFmt(sw.unavail * HOURS), ''])
      T.endTable(3)
    }
  }

  const paths = results.filter(r => r && !r.error && r.propagation?.gas?.method !== 'space')
  if (paths.length) {
    const ids = ['ITU-R P.618-14', 'ITU-R P.676-13', 'ITU-R P.838-3', 'ITU-R P.839-4', 'ITU-R P.840-9',
      'ITU-R P.453-14', 'ITU-R P.1144-13']
    if (paths.some(r => r.rainRateAuto ?? (rainModel === 'auto'))) ids.push('ITU-R P.837-8')
    if (paths.some(r => r.worstMonthAvail != null)) ids.push('ITU-R P.841-7')
    if (paths.some(r => r.propagation?.gas?.method?.startsWith('annex1'))) ids.push('ITU-R P.835-7')
    if (paths.some(r => ['annex2-stat', 'annex1-column'].includes(r.propagation?.gas?.method))) ids.push('ITU-R P.2145-0')
    if (paths.some(r => r.propagation?.airborne)) ids.push('ITU-R P.2041-1')
    if (paths.some(r => r.extrapolated)) ids.push('ITU-R P.1057-7')
    appendExcelReferences(wb.worksheets[0], referencesById(ids, lang), en)
  }

  // —— 每算例详情 sheet（三线表模板版式：三段各成一张 项/数值/单位 表）——
  const used = {}
  rows.forEach((row, ri) => {
    const r = results[ri]; if (!r || r.error) return
    const base = String(row.stationName || (L('算例', 'Case ') + (ri + 1))).replace(/[\\/?*[\]:]/g, ' ').slice(0, 24)
    let name = ((ri + 1) + ' ' + base).slice(0, 31); let k = 2
    while (used[name]) { name = ((ri + 1) + ' ' + base).slice(0, 28) + '~' + k; k++ }
    used[name] = true
    const ds = wb.addWorksheet(name, { views: [{ showGridLines: false }] })
    ds.getColumn(1).width = en ? 58 : 32; ds.getColumn(2).width = 20; ds.getColumn(3).width = 10
    const T = tplSheet(ds, 0, lang)
    T.heading(L('大气传播分析明细 · ', 'Atmospheric Propagation Details · ') + (row.stationName || (L('算例', 'Case ') + (ri + 1))))
    let open = false
    for (const [label, value, unit, format] of rainDetailRows(r, row, down, en)) {
      if (value === null && unit === null) {          // 分段标记 → 上一张表收底线，起新表
        if (open) { T.endTable(3); T.skip() }
        T.caption(label, 3)
        T.headRow([L('项', 'Item'), L('数值', 'Value'), L('单位', 'Unit')])
        open = true
        continue
      }
      T.dataRow([label, numOrText(value), unit || ''], ['', format || '', ''])
    }
    if (open) T.endTable(3)
    if (r.warning) T.note(r.warning, 3)
    if (r.extrapolated) T.note(tailNote, 3)
    else if (r.propagation?.scint?.status === 'total-only') {
      T.note(L('式 (48) 外推，仅用于总大气衰减。', 'Equation (48) extrapolated for total attenuation only.'), 3)
    }
  })

  return applyBookFont(wb).xlsx.writeBuffer()
}

// ==================== 日凌预报 · ICS 日历事件 ====================
// 多站 × 多季进一份日历。事件时刻恒用 UTC（导入方自动换算本地时区）；描述里的本地时刻用渲染端
// 按显示时区平移好的串 —— 主进程不再按经度推时区。UID 含 星-站-日期：重复导入时日历自动更新而非重复。
// ★ 没有「强度」一行：那是文字判定（见仓库根 CLAUDE.md）。
// 抽成纯函数（不碰 dialog / fs / core）是为了能单测，验证台也调同一份。
function sunOutageIcsEvents(payload) {
  const p = payload || {}
  const sat = p.sat || {}
  const seasons = (Array.isArray(p.seasons) && p.seasons.length ? p.seasons : ['vernal', 'autumnal'])
    .filter((x) => x === 'vernal' || x === 'autumnal')
  const stations = Array.isArray(p.stations) ? p.stations : []
  const en = soEn(p)
  const satName = sat.name || sat.slotText || (en ? 'Satellite' : '卫星')
  const satKey = sat.noradId || sat.slotText || 'sat'
  const crit = p.criterion || {}
  const geometric = crit.mode === 'geometric'
  const windowLabel = soWindowLabel(geometric, en)
  const labels = soScheduleLabels(en)
  const f4 = v => soNum(v, 4)
  const out = []
  const seen = new Map()
  const L = (zh, english) => en ? english : zh
  for (const st of stations) {
    const stnName = st.name || L('地球站', 'Earth station')
    for (const sn of seasons) {
      const sea = st[sn]
      if (!sea || !Array.isArray(sea.rows)) continue
      const tz = sea.tzLabel || p.tzLabel || 'UTC'
      for (const d of sea.rows) {
        const m = soModel(st, sea, d)
        // 首个窗口沿用历史 UID，重复坐标或同一 UTC 日内的后续事件才添加序号。
        const key = 'so-' + satKey + '-' + f4(st.lat) + '-' + f4(st.lon) + '-' + d.dateUTC
        const count = (seen.get(key) || 0) + 1
        seen.set(key, count)
        const who = satName + ' @ ' + stnName
        const location = stnName + ' (' + f4(st.lat) + ', ' + f4(st.lon) + ')'
        // 跨夏令时的显示串已逐端点带偏移，不再给摘要追加整季的两个偏移。
        const peak = d.peakDisp + (d.peakDisp?.includes(' UTC') ? '' : ' (' + tz + ')')
        const utc = windowLabel + '(UTC) ' + soUtcWindow(d)
        const metric = soEventMetric(geometric, d, en)
        const schedule = geometric ? [
          ...soScheduleValues(d).map((value, i) => labels[i] + L('：', ': ') + value + (i === 0 ? ' (' + tz + ')' : '')),
          metric, ...soScheduleIssues(sea, en)
        ] : []
        const details = [
          L('卫星：', 'Satellite: ') + satName + (sat.slotText && sat.slotText !== satName ? ' (' + sat.slotText + ')' : ''),
          L('地球站：', 'Earth station: ') + location + ' · Az ' + soNum(m.az, 2, '°') + ' · El ' + soNum(m.el, 2, '°'),
          (!geometric || tz !== 'UTC') && utc,
          !geometric && tz !== 'UTC' && windowLabel + '(' + tz + ') ' + d.date + ' ' + [d.startDisp, d.peakDisp, d.endDisp].join(' / '),
          !geometric && L('时长 ', 'Duration ') + (d.durStr || (d.durMin + ' min')) + ' · ' + metric,
          soEventCriterion(crit, en, sea, m),
          soAntenna(st, sea, en),
          !geometric && soReceiver(st, en),
          soOrbit(d, en),
          !geometric && soSunTempText(m, en),
          !geometric && soIssue(sea, en)
        ].filter(Boolean)
        out.push({
          uid: key + (count === 1 ? '' : '-' + count) + '@satsim-platform',
          date: d.dateUTC, endDate: d.endDateUTC, start: d.startUtc, end: d.endUtc,
          startMs: d.startMs, peakMs: d.peakMs, endMs: d.endMs,
          summary: L('日凌 ', 'Sun outage ') + who + (geometric ? L(' · 最小夹角时刻 ', ' · closest approach ') : L(' · 峰值 ', ' · peak ')) +
            peak + (geometric ? '' : ' · −' + d.peakDb + ' dB'),
          description: [schedule.join('\n'), details.join('\n')].filter(Boolean).join('\n\n'),
          location: stnName,
          categories: en ? ['SUN OUTAGE'] : ['日凌', 'SUN OUTAGE'],
          alarms: [
            { minutesBefore: 1440, description: L('明日日凌：', 'Sun outage tomorrow: ') + who },
            { minutesBefore: 30, description: L('30 分钟后日凌开始：', 'Sun outage starts in 30 minutes: ') + who }
          ]
        })
      }
    }
  }
  return out
}

// ==================== 日凌预报导出（运行版《日凌时间表》Excel）====================
// 版式照用户给的运行原件《CH12_C_全球_1.8m.xls》（中星12号 87.5°E · C 频段全球波束 · 1.8 m ·
// 2026 秋季，68 站 1094 天）逐项量出来复刻。★ 不是三线表：这一张是发给值班与客户的时间表。
//
//   R1  A1:I1 合并  「{卫星}  {年}年{春季|秋季}日凌时间表」 华文楷体 24 磅粗 居中 行高 34.5
//   R2  A2:I2 合并  「卫星名称:{卫星}    东经{轨位}度」      华文楷体 16 磅粗 居中 行高 22.5
//   R3  表头        序号/地点/经度/纬度/天线尺寸（米）/日期/开始时间/结束时间/持续时间（分）
//                                                          华文楷体 12 磅粗 居中 行高 16.5
//   R4+ 数据        等线 11 磅 居中 行高 14；★ 站信息列 A–E 按站纵向合并（一站一块）
//   全表每格四边细实线（不是三线）、无底纹、不冻结、不筛选、网格线保持显示
//   列宽 8.45 8.45 8.45 8.45 10 12 9 9 10
//   日期真日期值 yyyy-mm-dd；开始/结束是【带秒的】时间序列值，由 hh:mm 只显示到分（与原件一致）；
//   持续时间 = round(真实秒/60) 的整数分 —— 原件里 14:10~14:17 那天写的是 8 而不是 7，
//   正是因为它取的是真实时长（460 s = 7.67 min）而不是两个显示值相减。
//
// ★ 不调 applyBookFont：那一支把中西文归位成 宋体 + Times New Roman，会把原件的 华文楷体/等线 冲掉。
// ★ 不调 autofitBook：列宽行高都是原件量出来的定值，自适应会把版式改走样。
//   唯一的例外是「地点」列 —— 站名超过原件那批四字名（8.45 字符）时只增不减地放宽，截断是丢信息。
const SO_SEASON_TABLE = { vernal: '春季', autumnal: '秋季' }
const SO_FONT_TITLE = '华文楷体'
const SO_FONT_BODY = '等线'
const SO_COL_W = [8.45, 8.45, 8.45, 8.45, 10, 12, 9, 9, 10]
const SO_COL_W_EN = [6, 10, 11, 10, 13, 12, 9, 9, 15]     // 英文表头更长：只放宽装得下表头的那几列
const SO_HEAD = ['序号', '地点', '经度', '纬度', '天线尺寸（米）', '日期', '开始时间', '结束时间', '持续时间（分）']
const SO_HEAD_EN = ['No.', 'Site', 'Longitude', 'Latitude', 'Antenna (m)', 'Date', 'Start', 'End', 'Duration (min)']
const SO_SEASON_TABLE_EN = { vernal: 'Spring', autumnal: 'Autumn' }
const SO_NCOL = 9

// 轨位 → 「东经87.5度」/「西经61度」（原件副标题的写法；尾随零去掉）；英文 → 「87.5°E」
function soLonText(lon, en) {
  const v = Number(lon)
  if (!Number.isFinite(v)) return ''
  const n = ((v % 360) + 540) % 360 - 180
  const a = Math.round(Math.abs(n) * 100) / 100
  if (en) return String(a) + '°' + (n >= 0 ? 'E' : 'W')
  return (n >= 0 ? '东经' : '西经') + String(a) + '度'
}
// 'yyyy-mm-dd' → 真日期值（UTC 分量入格；已在渲染端按显示时区平移好，此处不再动）
function soDateVal(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''))
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : (s == null ? '' : String(s))
}
// 当天 0 时起的秒 → Excel 时间序列值（0~1，保留秒；hh:mm 只显示到分）
function soTimeVal(sec) {
  const n = Number(sec)
  return Number.isFinite(n) ? (((n % 86400) + 86400) % 86400) / 86400 : '—'
}
const SO_THIN = { style: 'thin', color: { argb: 'FF000000' } }
const soBoxAll = (ws, r1, c1, r2, c2) => {
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      ws.getCell(r, c).border = { top: SO_THIN, left: SO_THIN, bottom: SO_THIN, right: SO_THIN }
    }
  }
}
const SO_MID = { horizontal: 'center', vertical: 'middle' }

// 一季一张表
function soSeasonSheet(wb, payload, season) {
  const sat = payload.sat || {}
  const year = payload.year != null ? payload.year : ''
  const en = soEn(payload)
  const crit = payload.criterion || {}
  const geometric = crit.mode === 'geometric'
  const seasonCn = (en ? SO_SEASON_TABLE_EN : SO_SEASON_TABLE)[season] || ''
  const satName = sat.name || sat.slotText || (en ? 'Satellite' : '卫星')
  // ★ views 必须显式给：exceljs 不写 <sheetViews> 时，Excel 打开会把【整表行高按 2/3 缩掉】
  //   （34.5 → 23、22.5 → 15、14 → 9.4；用 Excel 重存一遍，ht 真就被改写成 23）。
  //   本仓库别的 Excel 出口都顺手带了 views（多是 showGridLines:false），所以从没撞上这一条。
  //   原件的网格线是开着的，故这里给 true —— 要的只是让 <sheetViews> 这个元素存在。
  const ws = wb.addWorksheet(en ? `${seasonCn} ${year}`.trim() : `${year}年${seasonCn}`, { views: [{ showGridLines: true }] })
  // ★ 必须显式写 defaultColWidth：exceljs 把宽度 9 当成默认值，等于 9 的列它【不写 <col>】，
  //   而 Excel 自己的默认列宽是 8.43 —— 于是原件里宽度 9 的「开始时间 / 结束时间」两列打开后
  //   渲染成 8.43，与原件差 0.57 字符。写进 <sheetFormatPr defaultColWidth="9"> 后，这两列
  //   不写 <col> 也照 9 渲染。列宽数组照旧（其余列的宽度都不是 9，各自照写 <col>）。
  ws.properties.defaultColWidth = 9
  const colW = en ? SO_COL_W_EN : SO_COL_W
  colW.forEach((w, i) => { ws.getColumn(i + 1).width = w })

  // R1 页首标题
  ws.mergeCells(1, 1, 1, SO_NCOL)
  const t = ws.getCell(1, 1)
  t.value = en ? `${satName}  ${seasonCn} ${year} Sun Outage Schedule` : `${satName}  ${year}年${seasonCn}日凌时间表`
  // 值班表保留九列与日期真值。只有使用附件 2 门限的季表才链接该建议书。
  if (geometric && payload.stations?.some(s => s[season]?.model?.thresholdAngleSource === 'itu-s1525-1-annex2')) {
    t.value = { text: t.value, hyperlink: primaryUrl('ITU-R S.1525-1'), tooltip: 'ITU-R S.1525-1 · ' + (en ? 'Annex 2' : '附件 2') }
  }
  t.font = { name: SO_FONT_TITLE, size: 24, bold: true }
  t.alignment = SO_MID
  ws.getRow(1).height = 34.5

  // R2 副标题
  ws.mergeCells(2, 1, 2, SO_NCOL)
  const st = ws.getCell(2, 1)
  st.value = (en
    ? `Satellite: ${satName}    ${soLonText(sat.slotLon != null ? sat.slotLon : NaN, true)}`
    : `卫星名称：${satName}    ${soLonText(sat.slotLon != null ? sat.slotLon : NaN)}`).trimEnd()
  st.font = { name: SO_FONT_TITLE, size: 16, bold: true }
  st.alignment = SO_MID
  ws.getRow(2).height = 22.5

  // R3 表头
  ;(en ? SO_HEAD_EN : SO_HEAD).forEach((h, i) => {
    const c = ws.getCell(3, i + 1)
    c.value = h
    c.font = { name: SO_FONT_TITLE, size: 12, bold: true }
    c.alignment = SO_MID
  })
  ws.getRow(3).height = 16.5

  // R4+ 逐站一块
  const issues = []
  let rn = 4, no = 0, wideB = colW[1]
  for (const s of (payload.stations || [])) {
    const sea = s[season]
    const rows = (sea && Array.isArray(sea.rows)) ? sea.rows : []
    const issue = sea && soIssue(sea, en)
    if (issue) issues.push(s.name + ' · ' + issue)
    if (!rows.length) continue                   // 该季无事件的站不出块（与原件一致）
    no++
    const top = rn
    for (const d of rows) {
      // 跨日行保留实际日差，按本地日历日期计算，夏令时的 23/25 小时日不影响日差。
      const roll = d.endDate ? (Date.parse(d.endDate) - Date.parse(d.date)) / 86400e3 : 0
      const vals = [
        no, s.name == null ? '' : String(s.name), numOrText(s.lon), numOrText(s.lat), numOrText(s.diameter),
        soDateVal(d.date), soTimeVal(d.startSec), roll > 0 ? roll + soTimeVal(d.endSec) : soTimeVal(d.endSec),
        Number.isFinite(Number(d.durSec)) ? Math.round(Number(d.durSec) / 60) : numOrText(d.durMin)
      ]
      const fmtEnd = roll ? 'hh:mm"' + (roll > 0 ? '+' : '') + roll + '"' : 'hh:mm'
      const fmts = ['', '', '0.00', '0.00', '', 'yyyy-mm-dd', 'hh:mm', fmtEnd, '0']
      vals.forEach((v, i) => {
        const c = ws.getCell(rn, i + 1)
        c.value = v
        if (fmts[i] && (typeof v === 'number' || v instanceof Date)) c.numFmt = fmts[i]
        c.font = { name: SO_FONT_BODY, size: 11 }
        c.alignment = SO_MID
      })
      // 时间表只有九列。保留原值类型与行列布局，日期批注补足最小夹角时刻、时区和判据。
      if (Number.isFinite(d.startMs)) {
        const m = soModel(s, sea, d)
        ws.getCell(rn, 6).note = [
          soWindowLabel(geometric, en) + '(UTC) ' + soUtcWindow(d),
          sea.tzLabel === 'UTC' ? '' : (sea.tzLabel || payload.tzLabel) + ' · ' + [d.date, d.startDisp, d.peakDisp, d.endDisp].join(' '),
          soNum(d.durSec, 3, 's') + ' · ' + soEventMetric(geometric, d, en),
          soEventCriterion(crit, en, sea, m),
          soOrbit(d, en),
          !geometric && soSunTempText(m, en)
        ].filter(Boolean).join('\n')
        if (rn === top) ws.getCell(rn, 2).note = [soAntenna(s, sea, en), !geometric && soReceiver(s, en)].filter(Boolean).join('\n')
      }
      ws.getRow(rn).height = 14
      rn++
    }
    // 站信息列（序号 / 地点 / 经度 / 纬度 / 天线尺寸）按站纵向合并；只有一天时不合并（单格不能合并）
    if (rn - 1 > top) for (let c = 1; c <= 5; c++) ws.mergeCells(top, c, rn - 1, c)
    const nm = String(s.name == null ? '' : s.name)
    wideB = Math.max(wideB, Math.ceil((maxLineUnits(nm, 11) + 1.3) * 10) / 10)
  }
  if (issues.length) t.note = issues.join('\n')
  ws.getColumn(2).width = wideB               // 地点列只增不减：站名截断是丢信息
  soBoxAll(ws, 1, 1, Math.max(3, rn - 1), SO_NCOL)
  return ws
}

function buildSunOutageExcel(payload) {
  const p = payload || {}
  const seasons = (Array.isArray(p.seasons) && p.seasons.length ? p.seasons : ['vernal', 'autumnal'])
    .filter((x) => x === 'vernal' || x === 'autumnal')
  const wb = new ExcelJS.Workbook()
  wb.creator = soEn(p) ? 'Satellite Simulation Platform' : '卫星仿真平台'; wb.created = new Date()
  for (const s of seasons) soSeasonSheet(wb, p, s)
  if (!wb.worksheets.length) soSeasonSheet(wb, p, 'vernal')   // 一季都没选：出个空表，别给个零张表的工作簿
  return wb.xlsx.writeBuffer()
}

// ==================== 可见性分析 · 时段过境导出 ====================
// 《三线表模板_TimesNewRoman_11pt.xlsx》版式，三张工作表：摘要（项目/数值/单位）、过境明细
// （两级表头含辅助线：UTC 组与本地组各 开始/结束/峰值，真日期值 + 同列统一数字格式）、逐星汇总。
// 时刻语义：payload 只送相对分钟（startMin…，与屏上甘特同一根相对轴）+ 时窗起点 baseMs，
// 绝对时刻在此重建 —— UTC 列 = baseMs + 相对分；本地列按事件取偏移（旧 IPC 使用 tzOffsetMin）。xlsx 的日期序列号没有
// 时区概念（exceljs 按 Date 的 UTC 分量入格），本地墙钟只能靠平移伪装，这是标准做法。
const DT_FMT = 'yyyy-mm-dd hh:mm:ss'
async function buildVisAccessExcel(payload, timeZones) {
  const p = payload || {}
  const lang = p.lang === 'en' ? 'en' : 'zh'
  const en = lang === 'en'
  const L = (zh, e) => (en ? e : zh)
  const base = p.baseMs == null ? NaN : Number(p.baseMs)
  if (!Number.isFinite(base)) throw new Error('缺少时窗起点。')
  const { tzOffMin, tzTag: tag, normTzMode, isRegion } = timeZones || await import('../../src/shared/tz.js')
  const mode = normTzMode(p.tzMode, null)
  const tzTag = mode === 'local' ? L('本机', 'System local') : isRegion(mode) ? mode
    : mode != null ? tag(mode, base) : String(p.tzTag || L('本地', 'Local'))
  const utcAt = min => new Date(base + Math.round(min * 60000))
  const locAt = min => {
    const ms = utcAt(min).getTime()
    const off = mode == null ? Number(p.tzOffsetMin) || 0 : tzOffMin(mode, ms)
    return new Date(ms + off * 60000)
  }
  const duration = w => (utcAt(w.endMin) - utcAt(w.startMin)) / 60000
  const sats = Array.isArray(p.sats) ? p.sats : []
  const kpi = p.kpi || {}, tgt = p.target || {}
  const H = Number(p.horizonMin) || 0
  const anySlot = sats.some((s) => s && s.slot)
  const anyTrunc = sats.some((s) => ((s && s.windows) || []).some((w) => w.truncated))
  const wb = new ExcelJS.Workbook()
  wb.creator = L('卫星仿真平台', 'Satellite Simulation Platform'); wb.created = new Date()

  // 明细行序＝全星按 AOS 混排（时间线视角）；逐星视角在「逐星汇总」表，两个视角各占一张
  const flat = []
  for (const s of sats) for (const w of (s.windows || [])) flat.push({ s, w })
  flat.sort((a, b) => a.w.startMin - b.w.startMin)

  const llTxt = (lat, lon) => (Number.isFinite(lat) && Number.isFinite(lon))
    ? Math.abs(lat).toFixed(4) + '°' + (lat >= 0 ? 'N' : 'S') + ', ' + Math.abs(lon).toFixed(4) + '°' + (lon >= 0 ? 'E' : 'W')
    : '—'

  // —— Sheet 1 摘要（项目 / 数值 / 单位）——
  {
    const ws = wb.addWorksheet(L('摘要', 'Summary'), { views: [{ showGridLines: false }] })
    ws.getColumn(1).width = 26; ws.getColumn(2).width = 24; ws.getColumn(3).width = 8
    ws.pageSetup = { fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
    const T = tplSheet(ws, 0, lang)
    T.heading(L('时段过境分析', 'Pass Analysis'))
    T.caption(L('过境分析摘要', 'Pass analysis summary'), 3)
    T.headRow([L('项目', 'Item'), L('数值', 'Value'), L('单位', 'Unit')])
    const rowsA = [
      [L('分析目标', 'Target'), String(tgt.name || '—'), ''],
      [L('目标坐标', 'Target coordinates'), llTxt(tgt.lat, tgt.lon), ''],
      [L('卫星集', 'Satellite set'), String(p.satSet || '—'), ''],
      [L('扫描卫星数', 'Satellites scanned'), Number(p.scanned) || 0, L('颗', ''), '0'],
      [L('最低仰角', 'Minimum elevation'), Number(p.minElevDeg) || 0, '°', '0'],
      [L('时窗起点 (UTC)', 'Window start (UTC)'), utcAt(0), '', DT_FMT],
      [L('时窗终点 (UTC)', 'Window end (UTC)'), utcAt(H), '', DT_FMT],
      [L('时窗起点 (', 'Window start (') + tzTag + ')', locAt(0), '', DT_FMT],
      [L('时窗终点 (', 'Window end (') + tzTag + ')', locAt(H), '', DT_FMT],
      [L('时窗长度', 'Window length'), H / 60, 'h', '0.0'],
      [L('有过境的卫星', 'Satellites with passes'), Number(kpi.sats) || 0, L('颗', ''), '0'],
      [L('过境次数', 'Passes'), Number(kpi.passes) || 0, L('次', ''), '0'],
      [L('时间覆盖', 'Time coverage'), Number(kpi.pct) || 0, '%', '0.00'],
      [L('合计可视时长', 'Total visible time'), Number(kpi.coveredMin) || 0, 'min', '0.0'],
      [L('最长中断', 'Longest gap'), Number(kpi.maxGapMin) || 0, 'min', '0.0'],
      [L('中断段数', 'Gaps'), Number(kpi.gapCount) || 0, L('段', ''), '0']
    ]
    for (const r of rowsA) T.dataRow([r[0], r[1], r[2]], ['', r[3] || '', ''])
    T.endTable(3)
    if (en) T.note('Time coverage = visible time of all pass windows merged on the timeline ÷ window (simultaneous visibility counted once); the longest gap includes the window start and end; passes truncated by the window count only the part inside it. Local time = ' + tzTag + ' (display time zone selected at export).', 3)
    else T.note('时间覆盖＝全部过境窗口在时间轴上合并重叠后的可视时长 ÷ 时窗（多星同时可见只计一次）；最长中断含时窗首尾；被时窗截断的过境只计窗内一段。本地时间＝' + tzTag + '（导出时所选的显示时区档位）。', 3)
  }

  // —— Sheet 2 过境明细（两级表头，模板「三线表-含辅助线」版式）——
  {
    const ws = wb.addWorksheet(L('过境明细', 'Pass Details'), { views: [{ showGridLines: false, state: 'frozen', ySplit: 3 }] })
    ws.pageSetup = { fitToPage: true, fitToWidth: 1, fitToHeight: 0, orientation: 'landscape' }
    const single1 = [{ h: L('序号', 'No.'), w: 6, fmt: '0' }, { h: L('卫星', 'Satellite'), w: 16, left: true }, { h: 'NORAD', w: 9 }]
    if (anySlot) single1.push({ h: L('轨道位置', 'Orbital slot'), w: 10 })
    const single2 = [{ h: L('时长 (min)', 'Duration (min)'), w: 10, fmt: '0.0' }, { h: L('最高仰角 (°)', 'Max elevation (°)'), w: 12, fmt: '0.0' }]
    if (anyTrunc) single2.push({ h: L('备注', 'Note'), w: 12 })
    const nCol = single1.length + 6 + single2.length
    const fmts = [...single1.map((s) => s.fmt || ''), ...Array(6).fill(DT_FMT), ...single2.map((s) => s.fmt || '')]
    let cc = 1
    for (const s of single1) ws.getColumn(cc++).width = s.w
    for (let i = 0; i < 6; i++) ws.getColumn(cc++).width = 19
    for (const s of single2) ws.getColumn(cc++).width = s.w
    // 表题（全簿连号：摘要=表 1，此表=表 2）
    ws.mergeCells(1, 1, 1, nCol)
    const cap = ws.getCell(1, 1)
    cap.value = en ? 'Table 2  ' + (tgt.name ? tgt.name + ' ' : '') + 'pass window details' : '表 2  ' + (tgt.name ? tgt.name + ' ' : '') + '过境窗口明细'
    cap.font = { name: CJK, size: 11, bold: true }
    cap.alignment = { horizontal: 'center', vertical: 'middle' }
    ws.getRow(1).height = 25.5
    // 两级表头：单列头竖向合并（2..3 行）；时区组头横跨 3 列，组下辅助线（THIN）由整行下边线给出，只在组头下方可见
    const headCell = (r, col, text, left) => {
      const cell = ws.getCell(r, col)
      cell.value = text
      cell.font = { name: CJK, size: 11 }
      cell.alignment = left ? { horizontal: 'left', vertical: 'middle', indent: 1, wrapText: true } : { horizontal: 'center', vertical: 'middle', wrapText: true }
    }
    const GH = en ? ['Start', 'End', 'Peak'] : ['开始时间', '结束时间', '峰值时刻']
    cc = 1
    for (const s of single1) { ws.mergeCells(2, cc, 3, cc); headCell(2, cc, s.h, !!s.left); cc++ }
    for (const gh of ['UTC', L('本地时间 (', 'Local time (') + tzTag + ')']) {
      ws.mergeCells(2, cc, 2, cc + 2); headCell(2, cc, gh)
      for (let i = 0; i < 3; i++) headCell(3, cc + i, GH[i])
      cc += 3
    }
    for (const s of single2) { ws.mergeCells(2, cc, 3, cc); headCell(2, cc, s.h); cc++ }
    setRowBorder(ws, 2, 1, nCol, { top: MED, bottom: THIN })
    setRowBorder(ws, 3, 1, nCol, { bottom: THIN })
    ws.getRow(2).height = 21.75; ws.getRow(3).height = 21.75
    // 数据行
    let rn = 4
    flat.forEach((it, idx) => {
      const s = it.s, w = it.w
      const vals = [idx + 1, s.name, s.noradId]
      if (anySlot) vals.push(s.slot || '')
      vals.push(utcAt(w.startMin), utcAt(w.endMin), utcAt(w.peakMin), locAt(w.startMin), locAt(w.endMin), locAt(w.peakMin))
      vals.push(duration(w), Number(w.peakEl) || 0)
      if (anyTrunc) vals.push(w.truncated ? L('截至时窗末', 'Cut at window end') : '')
      vals.forEach((v, i) => {
        const cell = ws.getCell(rn, i + 1)
        cell.value = (v === '' || v == null) ? null : v
        cell.font = { name: (typeof v === 'number' || v instanceof Date) ? FNT : CJK, size: 11 }
        cell.alignment = i === 1 ? { horizontal: 'left', vertical: 'middle', indent: 1 } : { horizontal: 'center', vertical: 'middle' }
        if (fmts[i] && (typeof v === 'number' || v instanceof Date)) cell.numFmt = fmts[i]
      })
      ws.getRow(rn).height = 19.5
      rn++
    })
    setRowBorder(ws, Math.max(3, rn - 1), 1, nCol, { bottom: MED })
    // 表注（模板：底线下方、「注：」起首、左对齐缩进 1）
    ws.mergeCells(rn, 1, rn, nCol)
    const nt = ws.getCell(rn, 1)
    nt.value = en
      ? 'Note: AOS (start) / LOS (end) = times the elevation crosses the ' + (Number(p.minElevDeg) || 0) + '° threshold; peak = time of maximum elevation within the window; local time = ' + tzTag + '; “Cut at window end” = the pass extends beyond the window and is truncated.'
      : '注：AOS（开始）/ LOS（结束）＝仰角穿越门限 ' + (Number(p.minElevDeg) || 0) + '° 的时刻；峰值时刻＝该窗内最高仰角时刻；本地时间＝' + tzTag + '；「截至时窗末」＝过境延伸到时窗外、按时窗截断。'
    nt.font = { name: CJK, size: 11 }
    nt.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true, indent: 1 }
    ws.getRow(rn).height = 33.75
  }

  // —— Sheet 3 逐星汇总 ——
  {
    const ws = wb.addWorksheet(L('逐星汇总', 'Per-satellite Summary'), { views: [{ showGridLines: false, state: 'frozen', ySplit: 2 }] })
    ws.pageSetup = { fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
    const cols = [
      { h: L('序号', 'No.'), w: 6, fmt: '0' }, { h: L('卫星', 'Satellite'), w: 16 }, { h: 'NORAD', w: 9 },
      ...(anySlot ? [{ h: L('轨道位置', 'Orbital slot'), w: 10 }] : []),
      { h: L('过境次数', 'Passes'), w: 9, fmt: '0' }, { h: L('合计可视 (min)', 'Total visible (min)'), w: 13, fmt: '0.0' }, { h: L('最长单次 (min)', 'Longest pass (min)'), w: 13, fmt: '0.0' },
      { h: L('最高仰角 (°)', 'Max elevation (°)'), w: 12, fmt: '0.0' }, { h: L('首次 AOS (UTC)', 'First AOS (UTC)'), w: 19, fmt: DT_FMT }, { h: L('末次 LOS (UTC)', 'Last LOS (UTC)'), w: 19, fmt: DT_FMT }
    ]
    cols.forEach((c0, i) => { ws.getColumn(i + 1).width = c0.w })
    const rowFmts = cols.map((c0) => c0.fmt || '')
    const T = tplSheet(ws, 2, lang)   // 接着明细连号：表 3
    T.caption(L('逐星过境汇总', 'Per-satellite pass summary'), cols.length)
    T.headRow(cols.map((c0) => c0.h))
    sats.forEach((s, i) => {
      const wl = s.windows || []
      let tot = 0, maxDur = 0, maxEl = 0, first = Infinity, last = -Infinity
      for (const w of wl) {
        tot += duration(w)
        maxDur = Math.max(maxDur, duration(w))
        if (w.peakEl > maxEl) maxEl = w.peakEl
        if (w.startMin < first) first = w.startMin
        if (w.endMin > last) last = w.endMin
      }
      const vals = [i + 1, s.name, s.noradId]
      if (anySlot) vals.push(s.slot || '')
      vals.push(wl.length, tot, maxDur, maxEl, first < Infinity ? utcAt(first) : '—', last > -Infinity ? utcAt(last) : '—')
      T.dataRow(vals, rowFmts)
    })
    T.endTable(cols.length)
    if (en) T.note('Rows ordered by each satellite’s first pass; total visible = sum of that satellite’s window durations (windows of one satellite do not overlap); first AOS / last LOS are the satellite’s first and last boundaries within the window, in UTC.', cols.length)
    else T.note('行序＝各星首次过境先后；合计可视＝该星各窗时长之和（同星窗口不重叠）；首次 AOS / 末次 LOS 为该星在时窗内的首末边界，UTC。', cols.length)
  }

  return applyBookFont(wb).xlsx.writeBuffer()
}

module.exports = {
  buildWord, buildExcel, buildSunOutageWord, buildSunOutageExcel, sunOutageIcsEvents, buildRainAttenuationExcel, buildVisAccessExcel,
  enrichReportModel, buildReportWorkbook, sectionsOf, linkSectionTitle, referenceRows,
  // 独立《服务等级指标（SLA）》报告的 Excel 出口（reportSla.js）复用这几件：只加导出，实现一个字不动。
  // 版式必须与全报告一致（三线表 / 表头随数据列对齐 / logo / 中西文分家），照抄一份必然漂移。
  applyBookFont, placeLogo, bookBox, numOrText, strFor, buildSlaMatrix, sheetNameFor,
  autofitBook, RSTY, FNT, CJK, HEI, TITLE
}
