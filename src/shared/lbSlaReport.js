// 独立《服务等级指标（SLA）》报告的模型（渲染端组装，纯数据）。
//
// 与 lbReport.js 的分工：那边是【链路预算报告】的模型（级联、瀑布、图件、输入清单），这边只组
// SLA 那一份 —— 不取图、不组瀑布、不带输入清单。两个 Word/Excel 渲染器（reportSlaDocx.js /
// reportSla.js）都只认这里翻好的字，不各带一份字典（同 lbReport 的口径）。
//
// 口径：
//   ① 条款的值一律来自 lbSla.slaReportBlock（已按单位档格式化、已按 lang 翻好），本文件不算数；
//   ② definitions 只列【这份报告里真出现过的条款】—— 报告里没有的指标不该给读者一条定义；
//   ③ refs 同理，只列真用到的建议书/标准（月口径才有 P.841、有 DVB 链路才有 EN 302 307…）；
//   ④ 纯数字：定义与口径可以成段写（报告是交付文档不是界面），但一样禁「达标/合格/受限/满足」
//      一类文字判定 —— 见仓库根 CLAUDE.md。
//   ⑤ scan.rows / summary 里的数都是【数】，小数位由渲染器定（同瀑布段 fixedDecimals 的做法）。

import { reportSubject, labelBundle, schemeOf, schemeName, schemeSub, defaultDocInfo, translate, propagationUsage } from './lbReport.js'
import { num, qefOf } from './lbSla.js'
import { slaRefList } from './stdLedger.js'

/** 报告名：与全报告 §4 的章名一致（「服务等级指标（SLA）」），不叫「服务等级协议技术附件」 */
export function slaReportTitle(satName, lang, orbitType) {
  const en = lang === 'en'
  if (orbitType === 'E2E') return en ? 'End-to-End Link Service Level Metrics (SLA)' : '端到端链路服务等级指标（SLA）'
  return reportSubject(satName, lang) + (en ? 'Service Level Metrics (SLA)' : '服务等级指标（SLA）')
}

// —— 条款定义表 ——
// 每条 { key, term, definition, formula, period, basis }：
//   formula 用与依据列同一套符号（读者拿依据列的数代进来就能复算）；
//   period  随考核周期；basis 写标准编号，没有出处的（合同条款）留「—」，不编。
const D = (zh, en) => ({ zh, en })
const DEFS = {
  propAvail: {
    def: D('链路在给定时间百分比内不因传播（降雨衰减、云雾衰减、大气气体吸收衰减和对流层闪烁）中断的时间占比。',
      'Fraction of time the link is not interrupted by propagation effects (rain, cloud and gaseous attenuation and tropospheric scintillation).'),
    fml: 'A_传播 = 可见时间占比 × 各路径可用度的乘积（同站回环取较小值）',
    fmlEn: 'A_prop = visibility × product of path availabilities (minimum for same-site loopback)',
    basis: 'ITU-R P.618-14 / P.837-8 / P.838-3 / P.839-4 / P.840-9 / P.676-13 / P.2145-0 / P.453-14'
  },
  visAvail: {
    def: D('星间链路两端卫星几何互视的时间占比。', 'Fraction of time the two satellites of an inter-satellite link see each other geometrically.'),
    fml: 'A_互视 = T_互视 / T', fmlEn: 'A_vis = T_visible / T', basis: '—'
  },
  sysAvail: {
    def: D('传播、发信射频、收信射频、卫星与载荷（及基带/骨干网）各环节同时可用的时间占比，向下取标准档。',
      'Fraction of time the propagation path, the transmit and receive RF chains, the satellite and payload (and optionally the baseband/backbone) are all available; snapped down to a standard tier.'),
    fml: 'A = A_传播 × A_发信射频 × A_收信射频 × A_卫星与载荷 × A_基带骨干网',
    fmlEn: 'A = A_prop × A_txRF × A_rxRF × A_sat × A_backbone',
    basis: 'ITU-R S.579'
  },
  outageMin: {
    def: D('一个考核周期内允许的累计中断时长上限，由采用可用度换算。',
      'Upper bound on the cumulative outage time within one assessment period, derived from the adopted availability.'),
    fml: 'T_中断 = (100 − A) / 100 × T_周期', fmlEn: 'T_outage = (100 − A) / 100 × T_period', basis: '—'
  },
  settledBw: {
    def: D('转发器上按带宽与功率两本账取大者结算的带宽。', 'Transponder bandwidth billed as the larger of the bandwidth-limited and power-limited demands.'),
    fml: 'B_结算 = max(B_载波, 功率占用率比 × B_转发器)', fmlEn: 'B_settled = max(B_carrier, power ratio × B_transponder)', basis: '—'
  },
  cir: {
    def: D('设计可用度下、链路余量不小于零时的信息速率。', 'Information rate at the design availability with a link margin of not less than zero.'),
    fml: 'CIR = 符号速率 × 组合效率', fmlEn: 'CIR = symbol rate × combined efficiency',
    basis: '—'
  },
  mir: {
    def: D('ACM 在同一符号速率内切到晴空可支撑的最高效率档时的信息速率，保留同样的系统余量。',
      'Information rate when ACM switches, at the same symbol rate, to the highest-efficiency mode the clear-sky condition supports, keeping the same system margin.'),
    fml: 'Es/N₀(晴空) − 系统余量 ≥ 门限(档)', fmlEn: 'Es/N₀(clear sky) − system margin ≥ threshold(mode)',
    basis: '—'
  },
  owd: {
    def: D('信号自发信端到收信端的单程传输时延，不含地面段与排队。',
      'One-way transmission delay from the transmit end to the receive end, excluding the terrestrial segment and queuing.'),
    fml: 'T_单程 = Σ 路径距离 / c', fmlEn: 'T_one-way = Σ path range / c', basis: '—'
  },
  rtt: {
    def: D('一次往返的时延上限，计入两趟单程传输与调制解调的处理时延预留，向上取到 10 ms。',
      'Upper bound on round-trip delay, counting two one-way transmissions plus the modem processing allowance, rounded up to 10 ms.'),
    fml: 'RTT = ⌈2 × (T_单程 + T_处理) / 10⌉ × 10',
    fmlEn: 'RTT = ⌈2 × (T_one-way + T_proc) / 10⌉ × 10', basis: '—'
  },
  jitter: {
    def: D('相邻分组时延之差的上限，按合同约定给定。', 'Upper bound on the variation of packet delay, given by contract.'),
    fml: '—', fmlEn: '—', basis: '—'
  },
  berTarget: {
    def: D('载波配置中设定的解调门限对应的误码率。', 'Bit error ratio at which the demodulation threshold of the carrier configuration is defined.'),
    fml: '—', fmlEn: '—', basis: 'ITU-R S.1062'
  },
  blerTarget: {
    def: D('3GPP 载波配置中设定的目标块差错率；MCS 表的解调门限按它定义（首传，不含 HARQ 重传）。',
      'Target block error ratio set in the 3GPP carrier configuration; the MCS-table demodulation thresholds are defined at it (first transmission, without HARQ retransmission).'),
    fml: '—', fmlEn: '—', basis: '载波配置', basisEn: 'Carrier configuration'
  },
  loss: {
    def: D('可用时间内 IP 分组丢失比例的上限；中断时段不计入本项统计。只对 DVB 家族与未编码载波给出：3GPP NTN 载波的门限是首传 BLER 目标、未建 HARQ 重传模型，不给本项建议值。',
      'Upper bound on the proportion of IP packets lost within the available time; outage periods are excluded from this statistic. Given only for DVB-family and uncoded carriers: 3GPP NTN thresholds are first-transmission BLER targets and no HARQ retransmission model is applied, so no value is suggested.'),
    fml: 'p = 1 − (1 − FER)^N_f，N_f = ⌈8L / K⌉',
    fmlEn: 'p = 1 − (1 − FER)^N_f, N_f = ⌈8L / K⌉',
    basis: 'ITU-R S.1062'
  },
  respond: {
    def: D('自故障申告至响应的时限，按合同约定给定。', 'Time limit from fault report to response, given by contract.'),
    fml: '—', fmlEn: '—', basis: '—'
  },
  restore: {
    def: D('自故障申告至业务恢复的时限，按合同约定给定。', 'Time limit from fault report to service restoration, given by contract.'),
    fml: '—', fmlEn: '—', basis: '—'
  },
  sunOutage: {
    def: D('日凌引起下行热噪声 C/N 恶化达到 1 dB 的时间。',
      'Time with downlink thermal C/N degradation of at least 1 dB during solar transit.'),
    fml: 'ΔT_太阳 / T_系统 → C/N 恶化 ≥ 1 dB', fmlEn: 'ΔT_sun / T_sys → C/N degradation ≥ 1 dB', basis: 'ITU-R S.1525-1'
  },
  sunService: {
    def: D('日凌引起端到端 C/(N+I) 恶化达到晴空解调余量的时间。',
      'Time with end-to-end C/(N+I) degradation reaching the clear-sky demodulation margin during solar transit.'),
    fml: '10 lg(1 + N↓/(N+I) × ΔT/Tsys) ≥ M', fmlEn: '10 lg(1 + N↓/(N+I) × ΔT/Tsys) ≥ M',
    basis: 'ITU-R S.1525-1'
  },
  txFreq: {
    def: D('上行载波的中心频率与占用范围。', 'Uplink carrier centre frequency and occupied frequency range.'),
    fml: 'f_c ± B / 2', fmlEn: 'f_c ± B / 2', basis: '—'
  },
  txBw: {
    def: D('上行载波的分配带宽。', 'Allocated bandwidth of the uplink carrier.'),
    fml: 'B = 符号速率 × 带宽系数', fmlEn: 'B = symbol rate × bandwidth factor', basis: '—'
  },
  txEirp: {
    def: D('发信站在雨衰工况下的最大等效全向辐射功率，含上行功率控制抬升与容差。',
      'Maximum equivalent isotropically radiated power of the transmit station under rain, including the uplink power control increase and the tolerance.'),
    fml: 'EIRP_max = EIRP_晴空 + UPC + 容差', fmlEn: 'EIRP_max = EIRP_clear sky + UPC + tolerance', basis: '—'
  },
  txPsd: {
    def: D('发信站在 4 kHz 参考带宽内的最大功率谱密度，含上行功率控制抬升与容差。',
      'Maximum power spectral density of the transmit station in a 4 kHz reference bandwidth, including the uplink power control increase and the tolerance.'),
    fml: 'PSD_max = PSD + 10·lg(4000) + UPC + 容差', fmlEn: 'PSD_max = PSD + 10·lg(4000) + UPC + tolerance', basis: '—'
  },
  txPol: {
    def: D('上行载波的极化方式。', 'Polarisation of the uplink carrier.'), fml: '—', fmlEn: '—', basis: '—'
  },
  txXpd: {
    def: D('发信站天线的交叉极化隔离度下限，按运营商入网要求给定。',
      'Lower bound on the cross-polarisation isolation of the transmit antenna, given by the operator access requirements.'),
    fml: '—', fmlEn: '—', basis: '—'
  }
}

/**
 * 条款定义表：只列 keys 里真出现过的条款（顺序按 SLA_ITEMS 的排布，由调用方给的 keys 顺序定）。
 * @param keys  出现过的条款 key（端到端的 settledBw:0 这类按基名归并）
 */
export function slaDefinitions(keys, terms, lang, monthly, refs = [], ground = true) {
  const en = lang === 'en'
  const air = refs.map(r => r.id).filter(id => /^(ETSI EN 302 307|3GPP TS)/.test(id))
  const dvb = air.filter(id => id.startsWith('ETSI'))
  const period = en ? (monthly ? 'Worst month' : 'Annual mean') : (monthly ? '最坏月' : '年平均')
  const inTime = en ? 'Within available time' : '可用时间内'
  const PERIOD_OF = { propAvail: period, visAvail: period, sysAvail: period, outageMin: period, loss: inTime, sunOutage: en ? 'Annual' : '年', sunService: en ? 'Annual' : '年' }
  const out = []
  for (const k of keys) {
    const d = DEFS[k]
    if (!d) continue
    let basis = en ? (d.basisEn || d.basis) : d.basis
    if (k === 'cir' || k === 'mir') basis = air.join(' / ') || '—'
    if (k === 'loss') basis = [...dvb, d.basis].join(' / ')
    if (k === 'propAvail' && !ground) basis = '—'
    out.push({
      key: k,
      term: terms[k] || k,
      definition: en ? d.def.en : d.def.zh,
      formula: (monthly && ground && k === 'propAvail'
        ? (en ? 'Convert each propagation path with P.841. ' : '按 P.841 逐条换算星地路径。') : '') + (en ? d.fmlEn : d.fml),
      period: PERIOD_OF[k] || '—',
      basis
    })
  }
  return out
}

/** 免责事件里那三条合同惯例条款：只列名，不编数（日凌另有预计窗口，见逐链路详情） */
export function slaExclusions(lang) {
  return lang === 'en'
    ? ['Planned maintenance agreed by both parties', 'Force majeure', 'Customer-side equipment and operation']
    : ['经双方确认的计划维护', '不可抗力', '客户侧设备与操作原因']
}

// —— 引用标准 ——
// 只列这份报告真用到的：星地路径才有大气传播与最坏月换算，空口按各跳载波判定。
// 编号 / 版本 / 名称 / 用途一律从标准台账出（packages/core/data/standards.json 的 report.sla 与 sla 两栏，
// 经 shared/stdLedger.js），与链路预算报告的参考文献同一份。
// DVB 一条拆成 EN 302 307-1 V1.4.1（PER 10⁻⁷）与 -2 V1.4.1（FER 10⁻⁵）两份——两种 QEF 判据出自两份标准。

/** 引用标准表：只列真用到的（分组已铺平，报告里就是一张三列表） */
export function slaRefs(lang, o) {
  return slaRefList(o || {}, lang)
}

// 用原始出参区分各跳，避免从显示名、站名或不同制式共有的 TBS 值猜测体制。
function slaUsage(links, scheme) {
  const used = { ground: false, dvbS2: false, dvbS2x: false, nr: false, nbiot: false }
  const paths = []
  for (const l of links) {
    if (l.ok === false || !l.sla?.rows?.length) continue
    const d = l.data || {}
    paths.push(d)
    const mode = scheme.orbitType === 'REGEN' ? l.regenMode || d.linkType || scheme.regenMode : ''
    const hops = scheme.orbitType === 'E2E' ? d.hops : null
    const spaceOnly = hops?.length && hops.every(h => h.type === 'isl' || h.type === 'laser')
    if (mode !== 'isl' && mode !== 'laser' && !spaceOnly) used.ground = true
    if (mode === 'laser' || (spaceOnly && hops.every(h => h.type === 'laser'))) continue
    const keys = l.carrierKeys?.length ? l.carrierKeys : [l.carrierStd]
    for (let i = 0; i < Math.max(keys.length, d.carriers?.length || 0); i++) {
      if (d.segments?.[i]?.laser) continue
      const c = d.carriers?.[i] || (i === 0 ? d : {})
      const std = keys[i] || ''
      if (c.phyKindResult === 'nr') used.nr = true
      else if (c.phyKindResult === 'nbiot') used.nbiot = true
      else if (/^3GPP (NR-NTN|NTN NR)/i.test(std)) used.nr = true
      else if (/^3GPP (NB-IoT NTN|NTN NB-IoT)/i.test(std)) used.nbiot = true
      else if (/^DVB-S2/.test(std)) {
        // S2X 正常帧含 S2 遗留档，按实际调制和码率选表 13 或表 20a。
        const q = qefOf({ dvbStandard: std, modulation: c.modulationResult,
          fec: c.fecResult, modcodLabel: i === 0 ? l.modcod : '' })
        if (q?.kind === 'PER') used.dvbS2 = true
        if (q?.kind === 'FER') used.dvbS2x = true
      }
    }
  }
  return { ...used, ...propagationUsage(paths) }
}

// —— 逐链路的一句话摘要（卫星 / 载波 / 几何）——
// 数取引擎出参（与条款同源）；取不到的键留 null，渲染器按「—」出。
function summaryOf(l, calc) {
  const d = { ...l.data, ...l.data?.exact }
  const c = calc || {}
  const n = (k) => num(d[k])
  return {
    satellite: l.satellite || c.satelliteName || '',
    carrier: {
      infoRate: n('infoRateResult'),
      modcod: l.modcod || '',
      symbolRate: n('symbolRateResult'),
      bandwidth: n('allocBandwidthResult')
    },
    geometry: {
      elev: n('elevationResult') !== null ? n('elevationResult') : n('rxElevationResult'),
      slant: n('slantRangeResult') !== null ? n('slantRangeResult') : n('islRfDistResult')
    }
  }
}

// 档位扫描表：整列都取不到数的列由渲染器裁，这里只把数原样搬过去（不做格式化）
function scanOf(l) {
  const s = l.scan
  if (!s || !Array.isArray(s.rows) || !s.rows.length) return null
  const rows = s.rows.filter((r) => r && r.tag !== 'clear').map((r) => {
    const d = { ...r.data, ...r.data?.exact }
    return {
      tier: num(r.tier), comp: num(r.comp), up: num(r.up), dn: num(r.dn),
      uplinkRain: num(d.uplinkRainAttenuation), downlinkRain: num(d.downlinkRainAttenuationResult),
      margin: num(d.linkmargin), powerUsage: num(d.powerUsageRatio), bwUsage: num(d.bandwidthUsageRatio),
      outage: num(r.outage)
    }
  })
  return rows.length ? { pin: s.pin || null, rows } : null
}

/**
 * SLA 报告模型。
 * @param o {
 *   lang, adaptUnits, doc, appVersion, orbitType, regenMode, calc,
 *   slaParams  已翻好的参数行（lbSla.slaParamRows(...) 的产物）
 *   monthly    考核周期（0/1）
 *   links      [{ no, rowId, txName, rxName, ok, error, data, satellite, modcod,
 *                 sla（slaReportBlock 的产物）, scan（含 comp / outage 的档位行）, sunOutage }]
 *   definitions / refs  可选覆盖（缺省按本文件的表按 lang 组）
 * }
 */
export function buildSlaReportModel(o) {
  o = o || {}
  const lang = o.lang === 'en' ? 'en' : 'zh'
  const t = labelBundle(lang)
  const scheme = schemeOf(o.orbitType || 'GEO', o.regenMode || 'uplink')
  const calc = { satelliteName: o.calc?.satelliteName || '' }
  const monthly = !!num(o.monthly)
  const links = (o.links || []).map((l) => ({
    no: l.no, rowId: l.rowId, txName: l.txName || '', rxName: l.rxName || '',
    // 同一 rowId 可出现在多个再生模块。保留分节来源，不能用站名或编号猜方向。
    ...(scheme.orbitType === 'REGEN' ? { regenMode: l.regenMode || l.data?.linkType || '' } : {}),
    ok: !!l.ok, error: l.error || '',
    sla: l.sla || null,
    scan: scanOf(l),
    summary: summaryOf(l, calc),
    sunOutage: l.sunOutage || null,
    sunService: l.sunService || null
  }))
  const hasSla = links.some((l) => l.sla && l.sla.rows && l.sla.rows.length)

  // 条款定义只列真出现过的：端到端的 settledBw:0 / settledBw:1 归到 settledBw 一条
  const seen = []
  const terms = {}
  for (const l of links) {
    for (const r of ((l.sla && l.sla.rows) || [])) {
      const base = String(r.key).split(':')[0]
      if (!terms[base]) { terms[base] = r.label; seen.push(base) }
    }
  }
  const used = slaUsage(o.links || [], scheme)
  const refs = o.refs || slaRefs(lang, { monthly, used, hasDvb: o.hasDvb, hasNtn: o.hasNtn,
    sun: seen.includes('sunOutage') || seen.includes('sunService') })

  return {
    v: 1, kind: 'sla', lang, scheme, t, adaptUnits: !!o.adaptUnits, monthly,
    // 体制名按 lang 翻好随模型走（scheme 本身是描述子，label 恒中文——渲染器不该再去翻它）
    schemeText: schemeName(scheme, lang) + (schemeSub(scheme, lang) ? '　·　' + schemeSub(scheme, lang) : ''),
    doc: Object.assign({}, defaultDocInfo(scheme, calc.satelliteName, lang), o.doc, {
      title: (o.doc && o.doc.title) || slaReportTitle(calc.satelliteName, lang, scheme.orbitType),
      appVersion: o.appVersion || '',
      generatedAt: new Date().toISOString()
    }),
    calc,
    hasSla,
    slaParams: o.slaParams || [],
    links,
    definitions: o.definitions || slaDefinitions(seen, terms, lang, monthly, refs, used.ground),
    // 可用度构成（§5）：本体制计入哪几项各几次，与连乘时用的那一份同源（lbSla.slaComposition）
    composition: o.composition || [],
    exclusions: slaExclusions(lang),
    refs,
    unitMode: translate(o.adaptUnits ? '自适应' : '锁定', lang)
  }
}
