import { compareWindows } from './engine.js'
import { interval } from './exchangeTime.js'

export function comparisons(snapshot,external=[]) {
  if (!snapshot) return []
  const users=new Map(snapshot.users.map(u=>[u.id,u])), groups=new Map(), out=[]
  for (const row of external) {
    const key=JSON.stringify([row.userId,row.resourceId,row.service,row.kind==='occultation'])
    if (!groups.has(key)) groups.set(key,[])
    groups.get(key).push(row)
  }
  for (const rows of groups.values()) {
    const {userId,resourceId,service,kind}=rows[0]
    const user=users.get(userId)
    if (!user) continue
    const path=resourceId ? user.paths.find(p=>p.resourceId===resourceId) : null
    if (resourceId && !path) continue
    const predicted=kind==='occultation' ? path?.blocked : path ? path.candidates : user.windows
    if (!predicted) continue
    const unknown=kind==='occultation' ? path.geometryUnknown : path ? path.unknown : user.unknown
    out.push({userId,resourceId,service,...compareWindows(predicted,rows,snapshot.startMs,snapshot.endMs,unknown)})
  }
  return out
}

export function writeSnapshot(plan,external,snapshot) {
  return JSON.stringify({format:'joint-coverage',version:1,time:'UTC-ms',interval:'[start,end)',plan:snapshot?.plan || plan,external,snapshot})
}
export function readSnapshot(text) {
  const result=JSON.parse(text,(key,v)=>{
    if (['__proto__','prototype','constructor'].includes(key)) throw Error('不支持的 JSON 属性')
    return v
  })
  const bad=()=>{throw Error('联合分析 JSON 字段无效')}
  if (!result || typeof result!=='object') bad()
  const {format,version,plan,external,snapshot}=result
  if (format!=='joint-coverage' || version!==1 || result.time!=='UTC-ms' || result.interval!=='[start,end)') throw Error('联合分析 JSON 版本无效')
  const id=v=>typeof v==='string'&&!!v.trim()
  const ids=list=>Array.isArray(list)&&list.every(id)
  const finite=Number.isFinite
  const time=v=>finite(v)&&Math.abs(v)<=8640000000000000
  if (!ids(plan?.targetIds) || !ids(plan?.resourceIds) || !['geometry','domain','relative','absolute'].includes(plan.mode)) bad()
  if (plan.startMs!=null && !time(plan.startMs) || plan.endMs!=null && !time(plan.endMs)) bad()
  for (const k of ['stepSec','tolMs','headSec','tailSec','minSec','hEx','threshold']) if (!finite(plan[k])) bad()
  const check=(list,diagnostic=false)=>{
    if (!Array.isArray(list)) bad()
    for (const w of list) {
      if (!time(w?.startMs) || !time(w.endMs)) bad()
      // Diagnostics may describe a single instant. Physical intervals cannot.
      if (!diagnostic || w.startMs!==w.endMs) interval(w.startMs,w.endMs)
      if (diagnostic && !id(w.reason)) bad()
    }
  }
  check(external)
  for (const w of external) if (!id(w.userId)||typeof w.resourceId!=='string'||!id(w.service)) bad()
  if (snapshot) {
    interval(snapshot.startMs,snapshot.endMs)
    if (snapshot.startMs!==plan.startMs || snapshot.endMs!==plan.endMs || snapshot.plan?.mode!==plan.mode) bad()
    if (!Array.isArray(snapshot.users)||!Array.isArray(snapshot.resources)||!snapshot.counts) bad()
    const users=new Set(),resources=new Map()
    for (const r of snapshot.resources) {
      if (!id(r?.id)||!id(r.relayId)||resources.has(r.id)) bad()
      resources.set(r.id,r.relayId)
    }
    const stats=s=>{
      for (const k of ['durationSec','knownSec','unknownSec','coveredSec','gapCount','windowCount']) if (!finite(s?.[k])) bad()
      for (const v of Object.values(s)) if (v!==null && !finite(v)) bad()
    }
    for (const u of snapshot.users) {
      if (!id(u?.id)||users.has(u.id)||!Array.isArray(u.paths)||!Array.isArray(u.relays)) bad()
      users.add(u.id)
      stats(u.stats)
      for (const field of ['windows','gaps','unknown','overlaps','pairs','segments']) check(u[field])
      for (const field of ['overlaps','pairs','segments']) for (const w of u[field]) if (!ids(w.relayIds)) bad()
      for (const w of u.segments) if (!ids(w.unknownIds)) bad()
      for (const p of u.paths) {
        if (!id(p?.relayId)||resources.get(p.resourceId)!==p.relayId) bad()
        for (const field of ['raw','candidates','unknown','geometry','geometryUnknown','blocked']) check(p[field])
        check(p.diagnostics,true)
      }
      for (const r of u.relays) {
        if (!id(r?.relayId)) bad()
        stats(r.stats)
        for (const field of ['windows','gaps','unknown']) check(r[field])
      }
    }
  }
  return {plan,external,snapshot}
}
export function missingRefs({plan,external,snapshot},catalog,resources) {
  const users=new Set(catalog.map(x=>x.id)),source=new Set(resources.map(x=>x.id))
  const targets=new Set([...plan.targetIds,...external.map(r=>r.userId),...(snapshot?.users||[]).map(u=>u.id)])
  const paths=new Set([...plan.resourceIds,...external.map(r=>r.resourceId),...(snapshot?.resources||[]).map(r=>r.id)])
  return [...Array.from(targets).filter(id=>!users.has(id)).map(id=>({id,type:'user'})),
    ...Array.from(paths).filter(id=>id&&!source.has(id)).map(id=>({id,type:'resource'}))]
}

// Names are display-only. A bare NORAD reference may resolve to more than one object.
export function groupMappings(rows,users,target=false) {
  const byId=new Map(),byNorad=new Map(),groups=new Map()
  for (const u of users) {
    if (!byId.has(u.id)) byId.set(u.id,[])
    byId.get(u.id).push(u)
    if (u.noradId==null||u.noradId==='') continue
    const id=String(u.noradId)
    if (!byNorad.has(id)) byNorad.set(id,[])
    byNorad.get(id).push(u)
  }
  for (const row of rows) {
    const {externalUser='',externalResource='',service='',kind=''}=row
    const key=JSON.stringify([externalUser,externalResource,service,kind])
    if (!groups.has(key)) {
      const found=byId.get(externalUser)||(target && byNorad.get(externalUser))||[]
      const conflict=found.length>1 || !!found[0]?.conflict
      const hit=!conflict&&found[0]
      const path=hit?.paths?.find(p=>p.resourceId===externalResource)
      groups.set(key,{externalUser,externalResource,kind,original:service,service:service||'Reference',
        userId:hit?.id||'',resourceId:path?.resourceId??null,conflict,rows:[]})
    }
    groups.get(key).rows.push(row)
  }
  return [...groups.values()]
}
export function mappedWindows(groups,source) {
  return groups.flatMap(g=>g.rows.map(w=>({...w,source,userId:g.userId,resourceId:g.resourceId,
    originalService:w.service,service:g.service.trim()})))
}
