import {computed,reactive,ref,shallowRef,watch,onBeforeUnmount,nextTick} from 'vue'
import {densifyGreatCircle} from '../../../packages/core/models/trajKinematics.mjs'
import {POINT_KEYS} from '../grd/coverage.js'
import {ecefToGeodetic} from '../wgs84.js'
import {cachedPositions,position} from './physics.js'
import {defaults,inSnapshot,runAnalysis,selection} from './run.js'
import {makeCatalog,antennaList,geometric,revision,capture,copy,hash} from './catalog.js'

const tick=()=>new Promise(resolve=>setTimeout(resolve,0))
export function useJoint(host) {
  const enabled=ref(false), loaded=ref(false), loading=ref(false), busy=ref(false)
  const plan=reactive(defaults()), view=reactive({sync:true,userId:'',tab:'timeline'})
  const result=shallowRef(null), external=shallowRef([]), progress=shallowRef(null)
  const modal=ref(''), filteredIds=ref(null), error=ref(''), stale=ref(false)
  const refresh=ref(0), patternRev=ref(0)
  let generation=0, loadToken=0, alive=true, stopped=false
  const catalog=computed(()=>{
    void refresh.value
    return loaded.value ? makeCatalog(host) : {rows:[],ids:new Map(),groups:[]}
  })
  const antennas=computed(()=>{
    void patternRev.value; void host.grd.anRev.value
    return loaded.value ? antennaList(host,catalog.value) : []
  })
  const geometry=computed(()=>catalog.value.rows.filter(o=>!o.unresolved).map(geometric))
  const resources=computed(()=>plan.mode==='geometry' ? geometry.value : antennas.value)
  const chosen=computed(()=>selection(plan.resourceIds,resources.value))
  const users=computed(()=>selection(plan.targetIds,catalog.value.rows))
  const missing=computed(()=>[...users.value.missing,...chosen.value.missing,...users.value.conflict,
    ...chosen.value.resolved.filter(r=>!r.relay || r.relay.conflict).map(r=>r.id)])
  const checkpoints=computed(()=>{
    if (!loaded.value) return ''
    void host.grd.active.value; void host.grd.schemePhysicsRev.value; void host.grd.s.pol
    for (const key of POINT_KEYS) void host.grd.s[key]
    host.version()
    return hash(JSON.stringify([plan,revision(host,chosen.value.resolved,catalog.value),
      users.value.resolved.map(o=>[o.id,o.offset,o.orbit])]))
  })
  function invalidate() {
    generation++; busy.value=false; progress.value=null
    if (result.value) stale.value=true
    if (modal.value==='export') modal.value=''
  }
  watch(checkpoints,(v,old)=>{if (v!==old) invalidate()},{flush:'post'})
  async function loadAntennas() {
    const id=++loadToken
    loading.value=true
    try {
      for (const n of host.grd.sats.value) for (const a of n.antennas || []) {
        if (id!==loadToken || !alive) return
        await host.grd.ensureAntLoaded(host.grd.keyOf(n.folder,a.name))
      }
    } finally {
      if (id===loadToken) {patternRev.value++;loading.value=false}
    }
  }
  async function load() {
    loading.value=true
    try {
      await host.ready()
      if (!alive) return
      loaded.value=true; refresh.value++
      if (plan.mode!=='geometry') await loadAntennas()
    } catch(e) {error.value=e.message} finally {loading.value=false}
  }
  watch(enabled,v=>{
    if (v) {
      if (plan.startMs==null) setRange('day')
      load()
    }
  })
  watch(()=>plan.mode,m=>{if (m!=='geometry' && enabled.value && loaded.value) loadAntennas()})
  watch(host.imports,()=>{if (enabled.value) load()})
  function setRange(type) {
    const [a,b]=host.range(type)
    if (!Number.isFinite(a) || !(b>a)) {error.value='起止时刻缺失';return}
    error.value=''
    plan.startMs=Math.round(a);plan.endMs=Math.round(b)
  }
  function request(mode,ids) {
    if (mode==='export' && (stale.value || !result.value)) return
    modal.value=mode;filteredIds.value=Array.isArray(ids) ? ids : null
  }
  function setExternal(list) {
    external.value=list
    modal.value=''
    view.tab='compare'
    if (list.length) view.userId=list[0].userId
  }
  function setTargets(ids) {
    plan.targetIds=ids.slice(); modal.value=''
  }
  function setMode(mode) {
    if ((mode==='geometry')!==(plan.mode==='geometry')) plan.resourceIds=[]
    plan.mode=mode
  }
  async function run(snapshotOnly=false) {
    if (busy.value || loading.value) return
    await nextTick()
    error.value=''
    if (!chosen.value.resolved.length || chosen.value.missing.length || chosen.value.resolved.some(x=>!x.relay || x.relay.conflict)) {
      error.value='中继资源缺失或冲突';return
    }
    if (!users.value.resolved.length) {error.value='暂无可识别的用户卫星';return}
    const id=++generation, initial=checkpoints.value, p=copy(plan), t=host.now()
    const cancelled=()=>stopped || generation!==id || !alive
    let captured
    try {
      stopped=false;busy.value=true
      progress.value={computed:0,total:p.targetIds.length}
      captured=capture(host,chosen.value.resolved,catalog.value)
      if (snapshotOnly) {
        const found=[],at=cachedPositions()
        for (const [i,user] of users.value.resolved.entries()) {
          if (cancelled()) return
          if (inSnapshot(user,captured.resources,t,p,at)) found.push(user.id)
          if (i%64===63) {progress.value={computed:i+1,total:p.targetIds.length};await tick()}
        }
        plan.selection='pick';plan.targetIds=found;plan.snapshotMs=t
        return
      }
      const snap=await runAnalysis({plan:p,resources:captured.resources,catalog:catalog.value.rows,
        version:initial,cancelled,progress:x=>{if (generation===id) progress.value=x}})
      if (generation!==id || initial!==checkpoints.value || !alive) return
      result.value=snap;stale.value=false
      if (!snap.users.some(x=>x.id===view.userId)) view.userId=snap.users[0]?.id || ''
      view.resourceId=''
      if (snap.cancelled) error.value='已取消'
    } catch(e) {if (generation===id) error.value=e.message}
    finally {captured?.dispose();if (id===generation) busy.value=false}
  }
  async function refine({startMs,endMs}) {
    Object.assign(plan,{startMs,endMs,stepSec:Math.min(0.5,plan.stepSec/4),tolMs:1})
    await run()
  }
  const cancel=()=>{stopped=true}
  function state() {return {enabled:enabled.value,plan:copy(plan),view:copy(view),external:external.value}}
  function restore(data) {
    invalidate();modal.value='';error.value=''
    for (const k of Object.keys(view)) delete view[k]
    for (const k of Object.keys(plan)) delete plan[k]
    Object.assign(view,{sync:true,userId:'',tab:'timeline'},data?.view || {})
    Object.assign(plan,defaults(),data?.plan || {})
    external.value=data?.external || []
    result.value=data?.snapshot || null
    // 跨机导入的历史窗只读，必须按当前映射重算后才能普通导出。
    stale.value=!!result.value
    enabled.value=!!data && data.enabled!==false
    if (enabled.value && loaded.value) load()
  }
  function links(ms) {
    const scene=[],flat=[], empty={scene,flat}
    if (!enabled.value || !host.active() || stale.value || !result.value || !view.sync) return empty
    const user=result.value.users.find(u=>u.id===view.userId)
    if (!user || ms<result.value.startMs || ms>=result.value.endMs) return empty
    const coord=o=>{
      const e=o && position(o.entry,ms+o.offset)
      if (!e) return null
      const {lat,lon,h}=ecefToGeodetic(...e.P)
      return {lat,lon,altKm:h}
    }
    const b=coord(catalog.value.ids.get(user.id))
    if (!b) return empty
    const seen=new Set()
    for (const p of user.paths) {
      if (seen.has(p.relayId) || (view.resourceId && p.resourceId!==view.resourceId && p.relayId!==view.resourceId)) continue
      const a=coord(catalog.value.ids.get(p.relayId))
      if (!a) continue
      const vis=p.candidates.some(w=>ms>=w.startMs && ms<w.endMs)
      const color=result.value.resources.find(r=>r.id===p.resourceId)?.color
      const line={id:'joint-'+p.resourceId,color,width:2,sel:false,dir:'off',ph:0,sats:[a,b],gpts:[],cands:[]}
      const hops=vis?[{a,b,vis}]:[]
      scene.push({...line,hops})
      flat.push({...line,hops:vis?[{pts:densifyGreatCircle([a,b],1).map(q=>[q.lon,q.lat]),vis}]:[]})
      if (vis) seen.add(p.relayId)
    }
    return {scene,flat}
  }
  watch([enabled,result,stale,()=>view.userId,()=>view.resourceId,()=>view.sync,host.active],()=>host.redraw(),{flush:'post'})
  onBeforeUnmount(()=>{alive=false;generation++;loadToken++})
  return reactive({enabled,plan,view,result,external,stale,loading,busy,progress,modal,filteredIds,error,
    catalog,resources,antennas,geometry,missing,load,run,refine,request,setMode,setExternal,setTargets,setRange,cancel,state,restore,links,
    selected:host.selected,importOrbit:host.importOrbit,now:host.now})
}
