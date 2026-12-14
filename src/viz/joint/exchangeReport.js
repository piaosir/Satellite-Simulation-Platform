import { comparisons } from './exchange.js'
import { criteria, patternExtrema, settings } from './terms.js'
import { iso } from './exchangeTime.js'

const date=ms=>Number.isFinite(ms)?new Date(Math.round(ms)):null
const asText=v=>typeof v==='object' && v ? JSON.stringify(v) : v
const secs=w=>(w.endMs-w.startMs)/1000
const stats={
  durationSec:'总时长 s',knownSec:'已知时长 s',unknownSec:'未知时长 s',coveredSec:'覆盖时长 s',ratio:'已知时段覆盖率',lower:'全段下界',upper:'全段上界',
  doubleSec:'双星 s',doubleKnownSec:'双星已知 s',doubleUnknownSec:'双星未知 s',doubleRatio:'双星覆盖率',doubleLower:'双星下界',doubleUpper:'双星上界',
  tripleSec:'三星 s',tripleKnownSec:'三星已知 s',tripleUnknownSec:'三星未知 s',tripleRatio:'三星覆盖率',tripleLower:'三星下界',tripleUpper:'三星上界',
  meanN:'平均中继数',maxN:'最大中继数',possibleMaxN:'可能最大中继数',countKnownSec:'数量已知 s',windowCount:'覆盖时段数',
  longestSec:'最长连续覆盖 s',meanSec:'平均连续覆盖 s',gapCount:'中断次数',gapSec:'累计中断 s',longestGapSec:'最长中断 s',gapStartMs:'最长中断开始 UTC',gapEndMs:'最长中断结束 UTC'
}
function statRow(s) {
  return Object.keys(stats).map(k=>k.endsWith('Ms') ? date(s[k]) : s[k]??null)
}
const time=['开始 UTC','结束 UTC','时长 s']
const arcHeaders=resources=>['用户星ID','资源ID','中继ID','天线名称','波束名称','极化',...time,'原始开始 UTC','原始结束 UTC','原始时长 s','候选时长 s',
  '原始峰值 UTC','最小离轴角 °',...patternExtrema(resources,zh=>zh).map(label=>label+' dB'),'最小星间斜距 km','最大星间斜距 km','起始约束','结束约束']
const span=w=>[date(w.startMs),date(w.endMs),secs(w)]
export function reportTables(s,external=[],scope='全部') {
  const plan=s.plan
  const arc=arcHeaders(s.resources)
  const tables={
    参数:[['参数','值'],['范围',scope],['模型版本',s.version],['样本数',s.samples],['耗时 ms',s.elapsedMs],
      ['开始 UTC',iso(s.startMs)],['结束 UTC',iso(s.endMs)],['时间基准','UTC [start,end)'],
      ...Object.entries(plan).filter(([k])=>!['startMs','endMs','resourceIds','targetIds'].includes(k)).map(([k,v])=>[k,asText(v)]),
      ...Object.entries(s.counts||{}).map(([k,v])=>['原任务 '+k,v])],
    对象与星历来源:[['类别','ID','名称','来源','轨道','组','NORAD','偏移 ms','资源ID','天线名称','波束名称','极化','指向','姿态','跟踪目标']],
    逐用户统计:[['用户星ID','名称',...Object.values(stats)]],
    逐中继统计:[['用户星ID','中继ID',...Object.values(stats)]],
    几何层:[['用户星ID','资源ID','类别',...time,'开始约束','结束约束']],
    原始弧段:[arc],候选弧段:[arc],
    联合窗:[['用户星ID',...time]],中断:[['用户星ID',...time]],未知:[['用户星ID',...time]],
    重叠:[['用户星ID','类别','中继组合',...time]],
    外部窗口:[['用户星ID','资源ID','业务',...time,'来源','行','原始开始','原始结束','外部用户','外部资源','类别','计划包','活动','状态','开始ID','结束ID','关联ID']],
    外部对照:[['用户星ID','资源ID','业务','交集 s','仅预测 s','仅外部 s','待定 s','外部 s','外部覆盖率']],
    对照区间:[['用户星ID','资源ID','业务','类别',...time]],
    计算诊断:[['用户星ID','资源ID','原因',...time]],
    采样:[['用户星ID','资源ID','样本数','计算截止 UTC','来源切换 UTC']]
  }
  const resources=new Map(s.resources.map(r=>[r.id,r]))
  for (const r of s.resources) tables.对象与星历来源.push(['中继',r.relayId,r.relayName,asText(r.source),asText(r.orbit),null,null,null,r.id,r.antenna,r.beam,r.pol,asText(r.settings),asText(r.attitudeSig),asText(r.track)])
  for (const u of [...s.users,...(s.excluded||[])]) {
    tables.对象与星历来源.push([u.paths?'用户':'未经过',u.id,u.name,asText(u.source),asText(u.orbit),u.group,u.noradId==null?null:String(u.noradId),u.offset])
    if (!u.paths) continue
    tables.逐用户统计.push([u.id,u.name,...statRow(u.stats)])
    for (const r of u.relays) tables.逐中继统计.push([u.id,r.relayId,...statRow(r.stats)])
    for (const [name,list] of [['联合窗',u.windows],['中断',u.gaps],['未知',u.unknown]]) for (const w of list) tables[name].push([u.id,...span(w)])
    for (const [name,list] of [['组合',u.overlaps],['两两',u.pairs]]) for (const w of list) tables.重叠.push([u.id,name,asText(w.relayIds),...span(w)])
    for (const p of u.paths) {
      const rid=p.resourceId,r=resources.get(rid)
      tables.采样.push([u.id,rid,p.samples,date(p.computedEndMs),p.sourceEvents?.map(iso).join(' / ')])
      for (const [kind,list] of [['视线',p.geometry],['遮挡',p.blocked],['未知',p.geometryUnknown]]) {
        for (const w of list||[]) tables.几何层.push([u.id,rid,kind,...span(w),w.startReason,w.endReason])
      }
      for (const [name,list] of [['原始弧段',p.raw],['候选弧段',p.candidates]]) for (const w of list) {
        tables[name].push([u.id,rid,p.relayId,r?.antenna,r?.beam,r?.pol,...span(w),date(w.rawStartMs),date(w.rawEndMs),
          (w.rawEndMs-w.rawStartMs)/1000,w.candidateSec,date(w.peakMs),w.minOff,w.minDir,w.maxDir,w.minRangeKm,w.maxRangeKm,w.startReason,w.endReason])
      }
      for (const d of p.diagnostics) tables.计算诊断.push([u.id,rid,d.reason,...span(d)])
    }
  }
  for (const [why,list] of [['未解析',s.missing],['身份冲突',s.conflict]]) for (const id of list||[]) tables.计算诊断.push([id,'',why])
  for (const r of external) tables.外部窗口.push([r.userId,r.resourceId,r.service,...span(r),r.source,r.line,r.startText,r.endText,r.externalUser,r.externalResource,r.kind,r.packageId,r.activityId,r.activityStatus,r.startId,r.endId,asText(r.associationIds)])
  for (const g of comparisons(s,external)) {
    const cols=[g.userId,g.resourceId,g.service]
    tables.外部对照.push([...cols,g.intersectionSec,g.onlyPredictedSec,g.onlyExternalSec,g.unresolvedSec,g.externalSec,g.ratio])
    for (const k of ['predicted','external','intersection','onlyPredicted','onlyExternal','unresolved']) {
      for (const w of g[k]) tables.对照区间.push([...cols,k,...span(w)])
    }
  }
  return tables
}

// Reuse the platform's jsPDF engine and embedded CJK font provider (font:pdf).
export async function summaryPdf(s,font,scope='全部') {
  if (!font) throw Error('缺少 PDF 中文字体')
  const {jsPDF}=await import('jspdf')
  const doc=new jsPDF({unit:'pt',format:'a4',compress:true})
  doc.addFileToVFS('joint.ttf',font)
  doc.addFont('joint.ttf','joint','normal')
  doc.setFont('joint')
  const d=v=>v==null?'—':v.toFixed(3), pct=v=>v==null?'—':d(v*100)+'%'
  let y=0,page=0
  function text(t,x=38,size=10) {
    doc.setFontSize(size)
    const clean=String(t).replace(/[\r\n\t]/g,' ')
    const c=doc.splitTextToSize(clean,518)[0]||''
    doc.text(c===clean?clean:c.slice(0,-2)+'…',x,y)
  }
  function next() {
    if (page++) doc.addPage()
    y=42
    doc.setTextColor('#144a60')
    text('对星覆盖分析  /  联合分析     '+scope,38,16)
    y=65
    text(iso(s.startMs)+'   —   '+iso(s.endMs))
    y=81
    const p=s.plan
    const criterion=criteria[p.mode]?.[0] || p.mode
    const threshold=['relative','absolute'].includes(p.mode) ? ' '+p.threshold+' dB' : ''
    const fields=settings.map(([key,label,,unit])=>label+' '+p[key]+' '+unit)
    text([criterion+threshold, ...fields.slice(0,2)].join('     '),38,9)
    y=96
    text(fields.slice(2).join('     '),38,9)
    y=112
    text('用户 '+s.users.length+'     资源 '+s.resources.length+'     样本 '+s.samples+'     原任务异常 '+s.counts.errors+'     未解析 '+s.counts.missing+'     冲突 '+s.counts.conflict)
    doc.setDrawColor('#9fb5bf');doc.line(38,122,556,122)
    doc.text(String(page),556,812,{align:'right'})
    y=146
  }
  next()
  for (const u of s.users) {
    if (y>676) next()
    const st=u.stats
    text(u.name+'  /  '+u.id,38,12)
    y+=19
    text('已知时段覆盖率 '+pct(st.ratio)+'     双星 '+pct(st.doubleRatio)+'     已知 '+d(st.knownSec)+' s     未知 '+d(st.unknownSec)+' s')
    y+=17
    text('联合覆盖 '+d(st.coveredSec)+' s     覆盖时段数 '+st.windowCount+'     中断 '+st.gapCount+'     最长中断 '+d(st.longestGapSec)+' s')
    y+=10
    doc.setFillColor('#e1e8ec');doc.rect(38,y,518,10,'F')
    for (const [list,color] of [[u.windows,'#087f80'],[u.unknown,'#cb8530']]) {
      doc.setFillColor(color)
      for (const w of list) doc.rect(38+518*(w.startMs-s.startMs)/(s.endMs-s.startMs),y,518*(w.endMs-w.startMs)/(s.endMs-s.startMs),10,'F')
    }
    y+=26
    const g=u.gaps.find(w=>w.startMs===st.gapStartMs)
    text(g?'最长中断    '+iso(g.startMs)+'   —   '+iso(g.endMs):'中断累计 '+d(st.gapSec)+' s')
    y+=16
    const ds=u.paths.flatMap(p=>p.diagnostics)
    text('诊断 '+ds.length+'     '+[...new Set(ds.map(x=>x.reason))].join(' · '))
    y+=28
  }
  return new Uint8Array(doc.output('arraybuffer'))
}
