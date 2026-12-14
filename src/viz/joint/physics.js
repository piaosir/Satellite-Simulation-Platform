// 联合分析用整条传播记录。估算几何与方向图共用相同 TEME 状态、地球转角和时间偏移。
import sat from '../constellation/satellite.js'
import { posAt, overlaysOf, propOf } from '../constellation/satPos.js'
import { A, B, ecefToGeodetic } from '../wgs84.js'
import { beamBasisFrom, boreSettingsAtPos, invGridDir, sampleBeamAtParam, refinedPeakDb } from '../grd/coverage.js'

const deg = 180 / Math.PI
export function tableBounds(entry, offset = 0) {
  const obj = propOf(entry)
  const times = []
  for (const t of [obj, ...(overlaysOf(obj) || [])]) {
    if (!t?.__ephem) continue
    if (t.sgA && t.sgB) {
      for (let i = 0; i < t.sgA.length; ++i) times.push(t.t[t.sgA[i]] - offset, t.t[t.sgB[i]] - offset)
    } else times.push(t.t[0] - offset, t.t[t.n-1] - offset)
  }
  return times
}

export function position(entry, ms) {
  if (!entry || !(entry.rec || entry.eph)) return null
  // 显示用的 1 s 端点容差不适用于窗口判据；叠加星历在真实有效域外回落本体。
  const pv = posAt(entry, ms, 0)
  if (!pv) return null
  const gmstRad = sat.gstime(new Date(ms))
  const {x,y,z} = sat.eciToEcf(pv.position, gmstRad)
  return Number.isFinite(x+y+z) ? { P:[x,y,z], pv, gmstRad, tMs:ms } : null
}

export function cachedPositions(limit = 120000) {
  const index = new Map()
  let count = 0
  return (obj, ms) => {
    if (!obj) return null
    if (count >= limit) { index.clear(); count = 0 }
    let cache = index.get(obj.id)
    if (!cache) index.set(obj.id, cache = new Map())
    if (cache.has(ms)) return cache.get(ms)
    const p = position(obj.entry, ms + (obj.offset || 0))
    cache.set(ms, p); count++
    return p
  }
}

export function gridScale(beam, igrid) {
  if (!beam?.grid) return {}
  const {XS,XE,YS,YE,NX,NY} = beam.grid
  const x = Math.max(Math.abs(XS), Math.abs(XE)), y = Math.max(Math.abs(YS), Math.abs(YE))
  const r = Math.hypot(x,y)
  // u/v 是方向余弦，无量纲，角域外接半径需先取 arcsin。球坐标格第二维为极角。
  const domRadDeg = beam.an?.nowin ? 90 : igrid === 1 ? Math.asin(Math.min(1,r))*deg : Math.min(90, igrid === 7 ? y : r)
  const cell = Math.min(Math.abs(XE-XS)/(NX-1), Math.abs(YE-YS)/(NY-1)) * (igrid === 1 ? deg : 1)
  return {domRadDeg, angStepDeg: Math.max(0.0001, Math.min(0.1, cell/2))}
}

// 椭球归一化后求有限线段最小半径，端点落入扩展椭球也判为遮挡。相切不穿透。
export function lineGeometry(S,P,h) {
  const a=A+h, b=B+h, x=S[0]/a, y=S[1]/a, z=S[2]/b
  const u=P[0]-S[0], v=P[1]-S[1], w=P[2]-S[2]
  const dx=u/a, dy=v/a, dz=w/b, q=dx*dx+dy*dy+dz*dz
  if (!(q > 0)) return {reason:'卫星位置重合'}
  const f=Math.max(0,Math.min(1,-(x*dx+y*dy+z*dz)/q))
  const losMargin=(x+f*dx)**2+(y+f*dy)**2+(z+f*dz)**2-1
  return {los:losMargin>=-32*Number.EPSILON,losMargin,rangeKm:Math.hypot(u,v,w)}
}

export function evaluator(resource,user,plan,at,geometry=new Map()) {
  const {relay,track,settings,meta,pattern,igrid,pol,attitude}=resource
  const peak=plan.mode==='relative' && pattern ? refinedPeakDb(pattern,pol) : null
  const events=[relay,user,track,...(resource.extraTargets || [])].flatMap(o=>o ? tableBounds(o.entry,o.offset) : [])
  const evalAt = ms => {
    const a=at(relay,ms), b=at(user,ms)
    if (!a || !b) return {reason:!a ? '中继卫星星历断档' : '用户卫星星历断档'}
    const S=a.P, P=b.P
    let geo=geometry.get(ms)
    if (!geo) {
      geo=lineGeometry(S,P,plan.hEx)
      if (geometry.size>40000) geometry.clear()
      geometry.set(ms,geo)
    }
    if (plan.mode==='geometry' || geo.reason) return geo
    if (plan.mode!=='domain' && (pol==='P1/P2' || pol==='P2/P1')) return {...geo,reason:'极化比不适用方向性门限'}
    if (!pattern?.grid || !settings || !meta || (plan.mode==='relative' && !Number.isFinite(peak))) return {...geo,reason:'缺少方向图或所选极化的峰值'}
    const st=settings
    const tgt=at(track,ms)?.P
    if (['sat','satoff'].includes(st.boreType) && (!tgt || Math.hypot(...tgt.map((v,i)=>v-S[i]))<1e-9)) return {...geo,reason:'跟踪目标丢失'}
    const axes=st.boreType==='att' ? attitude?.(a,ms) : null
    if (st.boreType==='att' && (!axes?.z || axes.fallback)) return {...geo,reason:axes?.fallback ? '姿态跟踪目标丢失' : '姿态解算失败'}
    const p=ecefToGeodetic(...S)
    const basis=beamBasisFrom({satLon:p.lon,satLat:p.lat,satAlt:p.h}, boreSettingsAtPos(st,meta,p),tgt,axes)
    const d=[basis.x,basis.y,basis.z].map(axis=>((P[0]-S[0])*axis[0]+(P[1]-S[1])*axis[1]+(P[2]-S[2])*axis[2])/geo.rangeKm)
    if (!d.every(Number.isFinite)) return {...geo,reason:'指向解算失败'}
    const xy=invGridDir(igrid,...d)
    const offDeg=Math.acos(Math.max(-1,Math.min(1,d[2])))*deg
    const r={...geo,d,offDeg,domain:false}
    if (!xy) return r
    const {XS,XE,YS,YE}=pattern.grid
    if (igrid===7 && xy[0]<XS && xy[0]+360<=XE) xy[0]+=360
    if (!pattern.an?.nowin) r.domainMargin=Math.min(xy[0]-Math.min(XS,XE),Math.max(XS,XE)-xy[0],xy[1]-Math.min(YS,YE),Math.max(YS,YE)-xy[1])
    const val=sampleBeamAtParam(pattern,xy,geo.rangeKm,{pol})
    if (!Number.isFinite(val?.db)) return r
    r.domain=true; r.dir=val.db
    if (plan.mode!=='domain') {
      r.thresholdMargin=plan.mode==='relative' ? val.db-peak+plan.threshold : val.db-plan.threshold
      r.threshold=r.thresholdMargin>=0
    }
    return r
  }
  return {evalAt,opts:{events,...gridScale(pattern,igrid)}}
}
