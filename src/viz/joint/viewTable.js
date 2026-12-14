import { comparisonKinds, span, stamp } from './view.js'
import { patternExtrema } from './terms.js'

export function sections(tab, T) {
  switch (tab) {
    case 'arcs': return [['candidates',T('候选弧段','Candidate arcs')],['raw',T('原始弧段','Raw arcs')],['windows',T('联合覆盖时段','Joint coverage')],['diagnostics',T('诊断','Diagnostics')]]
    case 'gaps': return [['gaps',T('联合中断','Joint gaps')],['relayGaps',T('按中继卫星','By relay')],['unknown',T('未知','Unknown')]]
    case 'overlaps': return [['overlaps',T('中继组合','Relay sets')],['pairs',T('两两重叠','Relay pairs')]]
    case 'stats': return [['users',T('按用户卫星','By user')],['relays',T('按中继卫星','By relay')],['diagnostics',T('诊断','Diagnostics')]]
    default: return [['summary',T('汇总','Summary')],...comparisonKinds(T),['unresolved',T('未知','Unknown')]]
  }
}

export function columns(section, geometry, T, resources = []) {
  const text = (key, label, w=120) => ({ key, label, w })
  const num = (key, label, unit, fix=3) => ({ key, label, unit, num:true, fix, w:120 })
  const sec = (key, label) => num(key, label, 's')
  const time = (key, label) => ({ ...text(key, label, 176), time:true })
  const pct = (key, label) => ({ ...num(key,label,'%'), pct:true })
  const cols = [text('user', T('用户卫星','User satellite'))]
  const relay = text('relay', T('中继卫星','Relay'))
  const res = geometry ? [relay] : [relay, text('antenna',T('天线名称','Antenna name')), text('beam',T('波束名称','Beam name')), text('pol',T('极化','Polarization'),100)]
  const edges = [time('startMs',T('起始时刻','Start')),time('endMs',T('结束时刻','End'))]
  const seconds = sec('seconds',T('时长','Duration'))
  if (['users','relays'].includes(section)) {
    if (section === 'relays') cols.push(relay)
    cols.push(pct('ratio',T('已知时段覆盖率','Coverage')),sec('durationSec',T('分析时长','Duration')),sec('knownSec',T('已知时长','Known time')),sec('unknownSec',T('未知时长','Unknown time')),
      sec('coveredSec',T('覆盖时长','Covered time')),pct('lower',T('全段下界','Lower bound')),pct('upper',T('全段上界','Upper bound')),
      num('windowCount',T('覆盖时段数','Windows'),'',0),sec('longestSec',T('最长连续覆盖','Longest arc')),sec('meanSec',T('平均连续覆盖','Mean arc')),
      num('gapCount',T('中断次数','Gaps'),'',0),sec('gapSec',T('累计中断','Total gaps')),sec('longestGapSec',T('最长中断','Max gap')),
      time('gapStartMs',T('最长中断开始','Max gap start')),time('gapEndMs',T('最长中断结束','Max gap end')))
    if (section === 'users') {
      for (const [k,n] of [['double',2],['triple',3]]) {
        const title = 'N ≥ ' + n
        cols.push(sec(k+'Sec',title),pct(k+'Ratio',title),sec(k+'UnknownSec',title + T(' 未知',' unknown')),
          pct(k+'Lower',title + T(' 下界',' lower')),pct(k+'Upper',title + T(' 上界',' upper')))
      }
      cols.push(num('meanN',T('平均中继数','Mean N')),sec('countKnownSec',T('中继数已知时长','N known')),num('maxN',T('最大中继数','Max N'),'',0),num('possibleMaxN',T('中继数上限','Possible max N'),'',0))
    }
  } else if (['raw','candidates'].includes(section)) {
    cols.push(...res,...edges,sec('rawSec',T('原始时长','Raw duration')),sec('candidateSec',T('候选时长','Candidate time')))
    if (!geometry) cols.push(time('peakMs',T('原始峰值时刻','Raw peak')),num('minOff',T('最小离轴角','Min off-axis'),'°'),...patternExtrema(resources,T).map((label,i)=>({...num(i?'maxDir':'minDir',label,'dB'),w:152})))
    cols.push(num('minRangeKm',T('最小星间斜距','Min range'),'km'),num('maxRangeKm',T('最大星间斜距','Max range'),'km'),
      text('startReason',T('起始约束','Start constraint'),178),text('endReason',T('结束约束','End constraint'),178))
    if (section === 'candidates') cols.push(time('rawStartMs',T('原始起始','Raw start')),time('rawEndMs',T('原始结束','Raw end')))
  } else if (section === 'diagnostics') cols.push(...res,...edges,seconds,text('reason',T('原因','Cause'),230))
  else if (section === 'pairs' || section === 'overlaps') cols.push(text('relay',T('中继组合','Relay set'),225),num('n',T('中继数','Relays'),'',0),...edges,seconds)
  else if (section === 'relayGaps') cols.push(relay,...edges,seconds)
  else if (['gaps','windows','unknown'].includes(section)) cols.push(...edges,seconds)
  else {
    cols.push(...res,text('service',T('业务','Service')))
    if (section === 'summary') {
      cols.push(sec('externalSec',T('外部','External')),sec('intersectionSec',T('交集','Intersection')),sec('onlyPredictedSec',T('仅预测','Predicted only')),
        sec('onlyExternalSec',T('仅外部','External only')),sec('unresolvedSec',T('未知','Unknown')),pct('ratio',T('外部覆盖率','External coverage')))
    } else cols.push(...edges,seconds)
  }
  cols.push(text('userId',T('用户卫星 ID','User ID')))
  if (cols.some(c => c.key === 'relay')) cols.push(text('resourceId',T('资源 ID','Resource ID')))
  return cols
}

export function tableRows(section, users, groups, comparisons, T) {
  const out = []
  const put = (user, w, fields = {}) => {
    const row = { ...w, ...fields, id:out.length, userId:user.id, user:user.name }
    if (span(w) > 0) row.seconds = span(w) / 1000
    out.push(row)
  }
  const relayName = id => groups.byRelay.get(id)?.relayName || id
  const resource = id => {
    const r = groups.byId.get(id)
    return { relay:r?.relayName || (id || T('联合','Union')), antenna:r?.antenna, beam:r?.beam, color:r?.color, pol:r?.pol, resourceId:id }
  }
  if (['summary','external','intersection','predicted','onlyPredicted','onlyExternal','unresolved'].includes(section)) {
    const index = new Map(users.map(u => [u.id,u]))
    for (const c of comparisons) {
      const u = index.get(c.userId)
      if (!u) continue
      const fields = { ...resource(c.resourceId), service:c.service, track:section }
      if (section === 'summary') put(u,c,fields)
      else for (const w of c[section] || []) put(u,w,fields)
    }
    return out
  }
  for (const u of users) {
    if (section === 'users') put(u,u.stats)
    else if (section === 'relays' || section === 'relayGaps') {
      for (const r of u.relays) {
        const x = groups.byRelay.get(r.relayId)
        const fields = { relay:relayName(r.relayId), relayId:r.relayId, color:x?.color, resourceId:x?.antenna || x?.beam ? r.relayId : x?.id, track:'relay' }
        if (section === 'relays') put(u,r.stats,fields)
        else for (const w of r.gaps) put(u,w,fields)
      }
    } else if (section === 'pairs' || section === 'overlaps') {
      for (const w of u[section]) put(u,w,{ n:w.relayIds.length, relay:w.relayIds.map(relayName).join(' + ') })
    } else if (['diagnostics','raw','candidates'].includes(section)) {
      for (const p of u.paths) for (const w of p[section]) {
        const rawSec = (w.rawEndMs - w.rawStartMs) / 1000
        put(u,w,{...resource(p.resourceId), rawSec})
      }
    } else for (const w of u[section]) put(u,w,{ kind:section, track:'union' })
  }
  return out
}

// 全部行排序之后才分页，保留未知值为空。不能让各页独自找“最短中断”。
export function ordered(rows, sort, cols) {
  const { key, dir } = sort
  if (!dir || !cols.some(c => c.key === key)) return rows
  const text = new Intl.Collator('zh-Hans-CN', {numeric:true,sensitivity:'base'})
  return [...rows].sort((a,b) => {
    const x = a[key], y = b[key]
    if (x == null || y == null) return (x == null) - (y == null)
    return dir * (typeof x === 'number' ? x - y : text.compare(x,y))
  })
}

export function display(row, col, tz) {
  const x = row[col.key]
  if (x == null || (typeof x === 'number' && !Number.isFinite(x))) return ''
  if (col.time) return stamp(x, tz)
  if (col.num) return (x * (col.pct ? 100 : 1)).toFixed(col.fix)
  return String(x)
}
