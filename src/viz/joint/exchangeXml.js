// Restricted CSSM 1.0.0 profile. Do not resolve XML-supplied schema locations or entities.
import { SaxesParser } from 'saxes'
import { codeB, parseB, interval } from './exchangeTime.js'

const NS = 'urn:ccsds:schema:cssm:1.0.0'
const error = (n,s) => { throw Error('XML 第 ' + n.line + ' 行 ' + n.name + ' ' + s) }
function xml(text) {
  if (text.length > 8388608 || new TextEncoder().encode(text).length > 8388608) throw Error('XML 超过 8 MiB')
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw Error('禁用 XML DTD 和实体声明')
  const parser = new SaxesParser({xmlns:true})
  const stack = []
  let root, count=0
  parser.on('opentag', t => {
    const n = {name:t.local,line:parser.line,a:Object.create(null),children:[],text:''}
    if (t.uri !== NS) error(n,'命名空间不支持 ' + t.uri)
    if (stack.length >= 32 || ++count > 120000) error(n,'结构超过限制')
    for (const attr of Object.values(t.attributes)) if (!attr.uri) n.a[attr.local]=attr.value
    if (stack.length) stack.at(-1).children.push(n)
    else root=n
    stack.push(n)
  })
  parser.on('text', t => { if (stack.length) stack.at(-1).text+=t })
  parser.on('closetag', () => stack.pop())
  parser.write(text).close()
  return root
}
function attr(n,k,allowed) {
  const v=n.a[k]
  if (!v?.trim() || (allowed && !allowed.includes(v))) error(n,k + ' 缺失或无效')
  return v
}
const all = (n,k) => n.children.filter(c=>c.name===k)
function one(n,k) {
  const list=all(n,k)
  if (list.length!==1) error(n,k+' 数量无效')
  return list[0]
}
function clock(n,k) {
  try { return parseB(attr(n,k)) } catch(e) { error(n,e.message) }
}
function schedule(root,h) {
  attr(h,'inclusionType',['OVERLAP_INCLUSION','START_INCLUSION'])
  const status=attr(h,'status',['TEST','PROVISIONAL','OPERATIONAL','OTHER'])
  const ids=new Set(),rows=[]
  for (const pkg of all(root,'scheduledPackage')) {
    const packageId=attr(pkg,'scheduledPackageId'),externalUser=attr(pkg,'user')
    if (ids.has(packageId)) error(pkg,'重复计划包 ' + packageId)
    ids.add(packageId)
    const activities=all(pkg,'scheduledActivity')
    if (!activities.length) error(pkg,'缺少 scheduledActivity')
    for (const a of activities) {
      const site=attr(a,'siteRef'),antenna=attr(a,'apertureRef')
      const activityId=attr(a,'scheduledActivityId')
      const activityStatus=attr(a,'activityStatus',['COMMITTED','TENTATIVE','AVAILABLE','UNAVAILABLE'])
      const times=interval(clock(a,'beginningOfTrack'),clock(a,'endOfTrack'))
      const info=all(a,'serviceInfo')
      if (!info.length) error(a,'缺少 serviceInfo')
      for (const s of info) {
        const type=attr(s,'serviceType'),band=attr(s,'frequencyBand')
        rows.push({...times,kind:'schedule',line:s.line,status,activityId,activityStatus,packageId,
          externalUser,site,antenna,externalResource:site+'/'+antenna,service:type+' · '+band,
          type,band,startText:a.a.beginningOfTrack,endText:a.a.endOfTrack})
      }
    }
  }
  return {rows,ignored:0}
}
function comms(root,h) {
  const status=attr(h,'commsPlanningInfoStatus',['TEST','OPERATIONAL'])
  if (!all(one(h,'planningInfoTypeList'),'planningInfoType').some(n=>n.text.trim()==='COMMS')) error(h,'缺少 COMMS')
  const data=one(root,'commsPlanningInfoData')
  const refs=new Map(),ids=new Set(),groups=new Map(),rows=[]
  let ignored=0
  // Association references point to event identifiers, not a shared ID on start and end.
  for (const n of all(data,'commsPlanningInfoEventAssociation')) {
    const id=attr(n,'associationId')
    attr(n,'associationKind')
    for (const ref of all(n,'eventRef')) {
      const key=attr(ref,'ref')
      if (!refs.has(key)) refs.set(key,[])
      refs.get(key).push(id)
    }
  }
  for (const n of data.children) {
    if (n.name==='commsPlanningInfoEventAssociation') continue
    const identifier=n.a.identifier
    if (identifier) {
      if (ids.has(identifier)) error(n,'重复 identifier ' + identifier)
      ids.add(identifier)
    }
    const m=/^(occultation|fwdComms|retComms)(Start|End)Event$/.exec(n.name)
    if (!m) { ignored++; continue }
    attr(n,'type',['COMMS'])
    const kind=m[1],externalUser=attr(n,'user')
    if (kind==='occultation' && (attr(n,'celestialBody').toLowerCase()!=='earth' ||
      (n.a.occType && n.a.occType!=='CELESTIALBODY'))) { ignored++; continue }
    const time=one(n,'srvMgtEventTime'),a=one(n,'apertureReference')
    attr(time,'epochTimeSystem',['UTC'])
    const site=attr(a,'siteRef'),antenna=a.a.apertureRef||''
    const associationIds=(refs.get(identifier)||[]).sort()
    const key=JSON.stringify([kind,externalUser,site,antenna,associationIds])
    if (!groups.has(key)) groups.set(key,[])
    groups.get(key).push({n,isStart:m[2]==='Start',ms:clock(time,'absoluteTime'),stamp:time.a.absoluteTime,
      meta:{kind,site,antenna,externalUser,associationIds,status,externalResource:[site,antenna].filter(Boolean).join('/'),service:kind}})
  }
  for (const ref of refs.keys()) if (!ids.has(ref)) error(data,'未解析 eventRef ' + ref)
  for (const events of groups.values()) {
    let open=null
    for (const e of events.sort((a,b)=>a.ms-b.ms || Number(a.isStart)-Number(b.isStart))) {
      if (e.isStart && open || !e.isStart && !open) error(e.n,'事件配对冲突')
      if (e.isStart) open=e
      else {
        rows.push({...e.meta,...interval(open.ms,e.ms),startText:open.stamp,endText:e.stamp,line:open.n.line,
          startId:open.n.a.identifier,endId:e.n.a.identifier})
        open=null
      }
    }
    if (open) error(open.n,'缺少结束事件')
  }
  return {rows,ignored}
}
export function readCssm(text) {
  const root=xml(text),simple=root.name==='simpleSchedule'
  if (!simple && root.name!=='commsPlanningInfo') error(root,'不支持的 CSSM 消息')
  const h=one(root,root.name+'Header')
  attr(h,'originatingOrganization')
  clock(h,'generationTime')
  if (!/^[1-9]\d*$/.test(attr(h,'version'))) error(h,'version 无效')
  const result=simple ? schedule(root,h) : comms(root,h)
  for (const r of result.rows) r.header=h.a
  return result
}
function esc(v) {
  if (typeof v!=='string' || !v.trim() || /[\x00-\x1f]/.test(v)) throw Error('缺少有效的 CSSM 标识')
  return v.trim().replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;')
}
// A clipped edge or a loss of ephemeris is not a physical occultation event.
export const fullOccultations = path => (path?.blocked||[]).filter(w =>
  [w.startReason,w.endReason].every(v=>String(v).includes('地球遮挡') && !/边界|截断|断档/.test(v)))
export function writeOccultations(windows,{organization,user,site,antenna,generated=Date.now()}) {
  if (!windows.length) throw Error('无完整地球遮挡事件对')
  const out=['<?xml version="1.0" encoding="UTF-8"?>','<commsPlanningInfo xmlns="'+NS+'">',
    '  <commsPlanningInfoHeader originatingOrganization="'+esc(organization)+'" generationTime="'+codeB(generated)+'" version="1" commsPlanningInfoStatus="TEST">',
    '    <planningInfoTypeList><planningInfoType>COMMS</planningInfoType></planningInfoTypeList>',
    '  </commsPlanningInfoHeader>','  <commsPlanningInfoData>']
  let id=0
  for (const w of windows) {
    interval(Math.round(w.startMs),Math.round(w.endMs))
    for (const [edge,ms] of [['Start',w.startMs],['End',w.endMs]]) {
      const tag='occultation'+edge+'Event'
      out.push('    <'+tag+' identifier="occ'+(++id)+'" user="'+esc(user)+'" type="COMMS" celestialBody="Earth" occType="CELESTIALBODY">',
        '      <srvMgtEventTime epochTimeSystem="UTC" absoluteTime="'+codeB(ms)+'"/>',
        '      <apertureReference siteRef="'+esc(site)+'"'+(antenna ? ' apertureRef="'+esc(antenna)+'"' : '')+'/>',
        '    </'+tag+'>')
    }
  }
  return [...out,'  </commsPlanningInfoData>','</commsPlanningInfo>',''].join('\n')
}
