import { overlaysOf, propOf } from '../constellation/satPos.js'
import { createBodyRuntime } from '../models/bodyRuntime.js'
import { POINT_KEYS, pointRevOf } from '../grd/coverage.js'
import { position } from './physics.js'

export const copy = value => JSON.parse(JSON.stringify(value))
const palette=['#2c9ed8','#e58b39','#20b488','#ad87e5','#de6684','#80ab38','#4583e4']
export function hash(s) {
  let h=2166136261
  for (let i=0;i<s.length;i++) h=Math.imul(h^s.charCodeAt(i),16777619)
  return (h>>>0).toString(36)
}
// 星历和方向图的数值数组均按不可变对象换版。内容散列按对象缓存，不随 UI 帧重算。
const digests=new WeakMap()
function digest(o,fields) {
  if (!o) return null
  if (digests.has(o)) return digests.get(o)
  let h=2166136261
  for (const k of fields) {
    const a=o[k]
    if (!a) continue
    const bytes=ArrayBuffer.isView(a) ? new Uint8Array(a.buffer,a.byteOffset,a.byteLength) : new TextEncoder().encode(JSON.stringify(a))
    for (const b of bytes) h=Math.imul(h^b,16777619)
  }
  const value=(h>>>0).toString(36)
  digests.set(o,value)
  return value
}
const summary = t=>({digest:digest(t,['t','p','v','sg']),ref:t.ref,frame:t.srcFrame,startMs:t.t0,endMs:t.t1,n:t.n,method:t.method,samples:t.samples})
const meanKeys=['jdsatepoch','inclo','nodeo','ecco','argpo','mo','no','bstar','ndot','nddot']
export function orbitRef(entry) {
  const o=propOf(entry)
  if (!o) return null
  if (o.__fix) return {ecefKm:o.__fix.r}
  const overlays=(overlaysOf(o)||[]).map(summary)
  if (o.__ephem) return {...summary(o),overlays}
  return {precision:entry.omm?.precision,mean:meanKeys.map(k=>o[k]),overlays}
}

// 目录与图层可能同时持有同一对象。先选明确导入的星历，再取全量目录；图层显隐不改变选择。
export function makeCatalog(host) {
  const rows=[], ids=new Map(), numbers=new Map(), groups=new Map()
  function addGroup(key,label,id) {
    if (!groups.has(key)) groups.set(key,{key,label,ids:new Set()})
    groups.get(key).ids.add(id)
  }
  for (const {entries,key,label,source,imported} of host.sources()) {
    for (const entry of entries) {
      if (!entry || entry._bound) continue
      const {name,noradId}=entry
      let id=host.id(entry)
      if (!id || id.startsWith('name:')) id='object:'+JSON.stringify([entry.group||key,name,hash(JSON.stringify(orbitRef(entry)))])
      const prev=ids.get(id)
      addGroup(key,label,id)
      if (prev) {
        if (imported && prev.imported && prev.entry!==entry && JSON.stringify(orbitRef(entry))!==JSON.stringify(prev.orbit)) prev.conflict=true
        continue
      }
      const row={id,name,noradId,group:label,source:source || (entry.eph ? entry.eph.srcFrame : entry.rec?.__fix?'ECEF':'SGP4'),
        imported,entry,offset:host.offset(entry)}
      Object.defineProperty(row,'orbit',{get:()=>orbitRef(entry)})
      ids.set(id,row);rows.push(row)
      if (noradId!=null) numbers.set(String(noradId),row)
    }
  }
  for (const g of host.groups()) for (const s of g.sats) {
    const o=numbers.get(String(s.id))
    const id=o?.id || 'norad:'+s.id
    if (!o && !ids.has(id)) {
      const missing={id,name:s.name||id,noradId:s.id,group:g.name,unresolved:true}
      ids.set(id,missing);rows.push(missing)
    }
    addGroup('s:'+g.id,g.name,id)
  }
  return {rows,ids,numbers,groups:[...groups.values()]}
}

export function antennaList(host,catalog) {
  const out=[]
  for (const n of host.grd.sats.value) {
    if (n.kind==='elevline') continue
    const relay=n.noradId ? catalog.numbers.get(String(n.noradId)) : catalog.ids.get('grdsat:'+n.folder)
    for (const a of n.antennas || []) {
      const key=host.grd.keyOf(n.folder,a.name)
      const ctx=host.grd.analysisContext(key)
      const base={relay,relayId:relay?.id || 'norad:'+n.noradId, relayName:n.satName,antenna:a.name,key,source:relay?.source}
      for (const b of ctx?.beams?.length ? ctx.beams : [null]) {
        const seq=b?.seq || 1
        out.push({...base,id:'beam:'+JSON.stringify([key,seq]),beam:b?.name || '#'+seq,
          seq,pol:ctx?.settings?.pol,pattern:b?.beam,igrid:ctx?.igrid,color:palette[out.length%palette.length]})
      }
    }
  }
  return out
}

export function geometric(o,i) {
  return {id:o.id,relayId:o.id,relayName:o.name,source:o.source,relay:o,color:palette[i%palette.length]}
}

export function resolveTrack(key,catalog) {
  if (!key) return
  if (key.startsWith('n:')) return catalog.numbers.get(key.slice(2))
  if (!key.startsWith('m:')) return catalog.ids.get(key)
  const match=catalog.rows.filter(x=>x.name===key.slice(2))
  return match.length===1 ? match[0] : undefined
}

const patternDigest=beam=>digest(beam,['an','grid','P1','P2','c1re','c1im','c2re','c2im'])
export function revision(host,rows,catalog) {
  return rows.map(row=>{
    if (!row.key) return [row.id,row.relay.orbit]
    const c=host.grd.analysisContext(row.key)
    const s=c?.settings
    if (!s) return [row.id,null]
    const mount=host.mount(row.relayId,row.key,s)
    const track=['sat','satoff'].includes(s.boreType) ? resolveTrack(s.boreSat,catalog) : null
    const target=s.boreType==='att' ? host.body.attitudeFor(row.relayId).params.target : null
    const beam=c.beams.find(b=>b.seq===row.seq)?.beam
    return [row.id,row.relayId,row.relay?.orbit,c.anRev,c.beams.map(b=>b.seq),pointRevOf(s),s.pol,
      host.pointing(s,c.meta),track?.orbit,target?.kind==='sat' && catalog.ids.get(target.satKey)?.orbit,
      patternDigest(beam),
      s.boreType==='att' ? host.body.bindSigOf(row.relayId,mount) : '']
  })
}

export function capture(host,rows,catalog) {
  // 隔离逐帧姿态缓存和本次扫描。目标星也按严格有效域传播。
  const body=createBodyRuntime({resolveTargetEcef:(key,t)=>{
    const o=catalog.ids.get(key)
    return o ? position(o.entry,t+o.offset)?.P : null
  }})
  body.setBindings(copy(host.body.bindingsAll()))
  const resources=rows.map(row=>{
    if (!row.key) return {...row}
    const c=host.grd.analysisContext(row.key)
    if (!c) return {...row,pattern:null}
    const settings=copy(Object.fromEntries(POINT_KEYS.map(k=>[k,c.settings[k]])))
    const {satLon,satLat,satAlt}=c.meta
    const mount=host.mount(row.relayId,row.key,settings)
    const target=body.attitudeFor(row.relayId)?.params?.target
    const tracking=['sat','satoff'].includes(settings.boreType)
    const pattern=c.beams.find(b=>b.seq===row.seq)?.beam
    return {...row,settings,meta:{satLon,satLat,satAlt},pol:c.settings.pol,anRev:c.anRev,
      pattern,patternDigest:patternDigest(pattern),
      track:tracking ? resolveTrack(settings.boreSat,catalog) : undefined,
      extraTargets:target?.kind==='sat' ? [catalog.ids.get(target.satKey)] : [],
      attitudeSig:body.bindSigOf(row.relayId,mount),
      attitude:(ctx,ms)=>body.mountAxesAt(row.relayId,mount,{...ctx,tMs:ms})}
  })
  return {resources,dispose:()=>body.dispose()}
}
