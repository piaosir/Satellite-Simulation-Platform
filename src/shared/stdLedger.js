// 标准台账的读取口（纯 ESM，渲染端与 Node 测试同用）。
//
// 台账本体是 packages/core/data/standards.json：标准编号、版本、实现条款、数据版本、ValEx 状态。
// 两份交付报告的参考文献都从这里出，不再各自硬编码一张表：
//   · 链路预算报告「引用建议书与标准」—— lbReport.methodology → reportRefGroups
//   · 服务等级指标报告「引用标准」     —— lbSlaReport.slaRefs → slaRefList
// 口径（与 lbReport 方法学章节同一条）：只列【本次计算实际用到的方法】，版本写引擎实现的那一版；
// 用途一栏按条款现拼（只拼本体制真走到的条款：§8 只在 NGSO / 再生式出现）。没实现的、没用到的、
// 没核实的不进报告（台账里照样记着，report 缺键即可）。

import LEDGER from '../../packages/core/data/standards.json' with { type: 'json' }

export const STANDARDS = LEDGER.standards
export const STD_GROUPS = LEDGER.groups
// references 补充其他模块的规范、论文和数据源，不参与 ValEx 状态统计。
const sources = [...STANDARDS, ...LEDGER.references]
const byId = new Map(sources.map((s) => [s.id, s]))
export const stdById = (id) => byId.get(id) || null

// 链路预算报告里各组的先后
const LB_GROUP_ORDER = ['prop', 'link', 'reg', 'orbit', 'air', 'sun']

/**
 * 链路预算报告的「用到了哪些」条件。
 * @param ctx { orbitType 'GEO'|'NGSO'|'REGEN'|'E2E', regenModes [..], used }
 *   used = 各链路载波 / 引擎出参归纳出的使用情况（lbReport.usedStandards）：
 *          { dvbS2, dvbS2x, rcs2, nr, nbiot, airborne, s8, laser, spaceOnly }；缺省（null）= 不知道载波 —— 按改前口径列
 *          DVB-S2 / S2X 与 3GPP 两族（RCS2 与机载按「没用到」处理，宁少不多）。
 */
export function lbConditions(ctx) {
  const c = ctx || {}
  const ot = c.orbitType || 'GEO'
  const modes = Array.isArray(c.regenModes) ? c.regenModes : []
  const u = c.used || null
  const ground = ot === 'REGEN' ? modes.some(m => m === 'uplink' || m === 'downlink') : !(ot === 'E2E' && u?.spaceOnly)
  return {
    // 有星地跳才有大气传播：再生式只装了星间 / 激光模块时整组传播不出
    ground,
    gasLayered: ground && u?.gasLayered !== false,
    gasStatistics: ground && u?.gasStatistics !== false,
    rainTail: ground && !!c.rainTail,
    laser: (ot === 'REGEN' && modes.includes('laser')) || (ot === 'E2E' && !!u?.laser),
    sun: !!c.sun,
    // 链路预算报告不列下行 PFD 限值校核及其专用引用。
    pfd: false,
    orbit: ot === 'NGSO' || ot === 'REGEN' || ot === 'E2E',
    airborne: ground && u?.airborne === true,
    dvbS2: u ? !!u.dvbS2 : true,
    dvbS2x: u ? !!u.dvbS2x : true,
    rcs2: !!(u && u.rcs2),
    nr: u ? !!u.nr : true,
    nbiot: u ? !!u.nbiot : true
  }
}

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)
// 印在报告里的编号：label（字符串，或按语言分的 { zh, en }），缺省即 id
const printedId = (s, lang) => (!s.label ? s.id : typeof s.label === 'string' ? s.label : (lang === 'en' ? s.label.en : s.label.zh) || s.id)
/** 用途一栏：本体制走到的条款，「§2.2 雨衰；§2.4.1 …」 */
export function useText(s, orbitType, lang, used) {
  const en = lang === 'en'
  if (s.use) return s.use[en ? 'en' : 'zh']
  const parts = (s.clauses || [])
    .filter(c => !c.guideOnly || orbitType === '*')
    .filter((c) => !c.only || orbitType === '*' || c.only.includes(orbitType))
    .filter((c) => !c.when || used?.[c.when] !== false)
    .map((c) => {
      const ref = en ? (c.refEn || c.ref) : c.ref
      const txt = en ? c.en : c.zh
      return ref ? ref + ' ' + txt : txt
    })
  return en ? cap(parts.join(' · ')) : parts.join(' · ')
}

// 兼容 P618、P.618、EN302307 和全角输入。关键词可跨编号、题名、条款和中英文检索。
const normalize = (s) => s.normalize('NFKD').toLowerCase().replace(/[\p{M}\s.\-–—]/gu, '')
export function literatureEntries() {
  return Object.keys(STD_GROUPS).flatMap(group => sources
    .filter(s => s.group === group && s.valex !== '未实现' && s.guide !== false)
    .map(s => {
      const use = { zh: useText(s, '*', 'zh'), en: useText(s, '*', 'en') }
      const index = normalize([s.id, s.version, ...Object.values(STD_GROUPS[group]), s.title.zh, s.title.en,
        use.zh, use.en, s.keywords, ...s.links.map(l => l.name)].join(' '))
      return { id: s.id, group, title: s.title, use, links: s.links, index }
    }))
}

export function searchLiterature(entries, query) {
  const terms = query.trim().split(/\s+/).map(normalize).filter(Boolean)
  return entries.filter(e => terms.every(t => e.index.includes(t)))
}

function reportItem(s, lang, orbitType, used) {
  const l = lang === 'en' ? 'en' : 'zh'
  // 链路预算中的日凌项来自 SLA 的射电计算，几何窗口另由日凌工具出具。
  const use = s.report.lb === 'sun' ? s.sla[l] : useText(s, orbitType, l, used)
  return { id: printedId(s, l), sourceId: s.id, title: s.title[l], use }
}

/**
 * 链路预算报告的参考文献（分组）。id 用于印刷，sourceId 用于在主进程按台账查链接。
 * @param ctx 同 lbConditions
 */
export function reportRefGroups(ctx, lang) {
  const en = lang === 'en'
  const cond = lbConditions(ctx)
  const ot = (ctx && ctx.orbitType) || 'GEO'
  const out = []
  for (const g of LB_GROUP_ORDER) {
    const items = sources
      .filter((s) => s.group === g && s.report && s.report.lb && cond[s.report.lb])
      .map((s) => reportItem(s, lang, ot, ctx?.used))
    if (items.length) out.push({ group: en ? STD_GROUPS[g].en : STD_GROUPS[g].zh, items })
  }
  return out
}

/**
 * SLA 报告的引用标准。used 按本次报告各跳细分，兼容旧调用方显式指定整族。
 * @param o { monthly, hasDvb, hasNtn, used, sun }
 */
export function slaRefList(o, lang) {
  const en = lang === 'en'
  const opt = o || {}
  const ground = opt.used?.ground !== false
  const include = (s) => {
    switch (s.report?.sla) {
      case 'always': return s.group !== 'prop' || ground
      case 'monthly': return ground && !!opt.monthly
      case 'airborne': return ground && !!opt.used?.airborne
      case 'rainTail': return ground && !!opt.used?.rainTail
      case 'gasLayered': return ground && !!opt.used?.gasLayered
      case 'gasStatistics': return ground && opt.used?.gasStatistics !== false
      case 'sun': return !!opt.sun
      case 'dvb': return opt.hasDvb ?? opt.used?.[s.report.lb]
      case 'ntn': return opt.hasNtn ?? (s.doc.startsWith('3GPP TS 36.') ? opt.used?.nbiot : opt.used?.nr)
      default: return false
    }
  }
  // 次序：传播 → 月口径 → DVB → NTN → 指标口径基准（与改前 lbSlaReport 的 REFS 分组同序）
  const rank = (s) => (s.group === 'prop' ? 0 : s.report.sla === 'monthly' ? 1 : s.report.sla === 'dvb' ? 2 : s.report.sla === 'ntn' ? 3 : 4)
  return sources
    .filter(include)
    .map((s, i) => ({ s, i }))
    .sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i)
    .map(({ s }) => ({
      ...reportItem(s, lang, ''),
      use: s.sla ? (en ? s.sla.en : s.sla.zh) : useText(s, '', lang)
    }))
}
