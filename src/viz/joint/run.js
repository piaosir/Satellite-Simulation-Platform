import { criteria, settings } from './terms.js'
import { scanResource, aggregate } from './engine.js'
import { cachedPositions, evaluator } from './physics.js'

export function defaults() {
  return {
    mode:'geometry', threshold:3, hEx:0, headSec:0, tailSec:0, minSec:0, stepSec:10, tolMs:1,
    resourceIds:[], targetIds:[], selection:'pick', startMs:null, endMs:null
  }
}

export function validate(p) {
  if (!Number.isFinite(p.startMs) || !Number.isFinite(p.endMs) || p.endMs <= p.startMs) throw new Error('分析时段无效')
  for (const [k,label] of [['threshold','门限'], ...settings]) {
    if (!Number.isFinite(p[k]) || (k!=='threshold' && p[k]<0)) throw new Error(label+'无效')
  }
  if (!Object.keys(criteria).includes(p.mode)) throw new Error('覆盖判据无效')
  if (!(p.stepSec>0 && p.tolMs>=1 && p.tolMs<p.stepSec*1000)) throw new Error('最大采样间隔或时段边界容差无效')
  if (p.mode==='relative' && p.threshold<0) throw new Error('最大允许衰减不能为负')
}

const identity = ({id,name,noradId,group,source,offset,orbit})=>({id,name,noradId,group,source,offset,orbit})
const info = ({id,relayId,relayName,antenna,beam,pol,color,source,relay,settings,meta,anRev,track,attitudeSig,igrid,patternDigest}) =>
  ({id,relayId,relayName,antenna,beam,pol,color,source,orbit:relay?.orbit,settings,meta,anRev,track:track && identity(track),attitudeSig,igrid,patternDigest})

export function selection(ids, items) {
  const byId=new Map(items.map(o=>[o.id,o]))
  const seen=new Set(), resolved=[], missing=[], conflict=[]
  let duplicate=0
  for (const id of ids) {
    if (seen.has(id)) { duplicate++; continue }
    seen.add(id)
    const obj=byId.get(id)
    if (!obj || obj.unresolved) missing.push(id)
    else if (obj.conflict) conflict.push(id)
    else resolved.push(obj)
  }
  return {resolved,missing,duplicate,conflict}
}

export function inSnapshot(user,resources,ms,plan,at) {
  for (const res of resources) {
    if (res.relayId===user.id) continue
    const {evalAt}=evaluator(res,user,{...plan,mode:plan.mode==='geometry'?'geometry':'domain'},at)
    const v=evalAt(ms)
    if (v.los && !v.reason && v.domain!==false) return true
  }
  return false
}

export async function runAnalysis({plan,resources,catalog,version,cancelled=()=>false,progress=()=>{}}) {
  validate(plan)
  const {startMs,endMs}=plan
  const t0=performance.now(), users=[], excluded=[], at=cachedPositions()
  const targets=selection(plan.targetIds,catalog)
  const pathsIn=selection(plan.resourceIds,resources)
  if (pathsIn.missing.length || pathsIn.conflict.length || !pathsIn.resolved.length) throw new Error('中继资源缺失或冲突')
  const active=pathsIn.resolved
  let samples=0, lastYield=t0
  const counts={total:plan.targetIds.length,computed:0,uncomputed:plan.targetIds.length,errors:0,duplicate:targets.duplicate,
    missing:targets.missing.length,conflict:targets.conflict.length,noEphemeris:0,self:0,excluded:0,partial:0}
  let stopped=false
  for (const user of targets.resolved) {
    if (cancelled()) { stopped=true; break }
    const paths=[], geom=new Map()
    for (const res of active) {
      if (res.relayId===user.id) continue
      if (!geom.has(res.relayId)) geom.set(res.relayId,new Map())
      const {evalAt,opts}=evaluator(res,user,plan,at,geom.get(res.relayId))
      const result=await scanResource(evalAt,startMs,endMs,{
        stepSec:plan.stepSec,tolMs:plan.tolMs,headSec:plan.headSec,tailSec:plan.tailSec,minSec:plan.minSec,
        ...opts,cancelled
      })
      samples+=result.samples
      paths.push({resourceId:res.id,relayId:res.relayId,...result})
      if (result.cancelled) { stopped=true; break }
    }
    // 用户的路径不完整时不能将已计算子网的中断冒充全网中断。
    if (stopped) {
      const visited=new Set(paths.map(p=>p.resourceId))
      for (const res of active) {
        if (res.relayId===user.id || visited.has(res.id)) continue
        const pending=await scanResource(()=>null,startMs,endMs,{cancelled:()=>true})
        paths.push({resourceId:res.id,relayId:res.relayId,...pending})
      }
      counts.partial++
    }
    if (!paths.length) { counts.self++; continue }
    const row={...identity(user),paths,...aggregate(paths,startMs,endMs)}
    if (paths.some(x=>x.diagnostics.some(d=>d.reason!=='已取消') || x.budgetHit)) counts.errors++
    if (paths.some(x=>x.diagnostics.some(d=>/星历断档/.test(d.reason)))) counts.noEphemeris++
    if (plan.selection==='pass' && !paths.some(x=>x.enteredDomain || x.unknown.length)) {
      excluded.push(identity(user)); counts.excluded++
    } else users.push(row)
    if (stopped) break
    counts.computed++
    counts.uncomputed=counts.total-counts.computed
    if (performance.now()-lastYield>25) {
      progress({...counts,samples})
      await new Promise(resolve=>setTimeout(resolve,0))
      lastYield=performance.now()
    }
  }
  progress({...counts,samples})
  return {startMs,endMs,plan,resources:active.map(info),users,excluded,counts,version,samples,
    missing:targets.missing,conflict:targets.conflict,cancelled:stopped,elapsedMs:Math.round(performance.now()-t0)}
}
