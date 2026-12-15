<script setup>
import {ref,shallowRef,computed,watch,onBeforeUnmount} from 'vue'
import AnalysisWindow from './AnalysisWindow.vue'
import BeamPicker from './BeamPicker.vue'
import StatisticsPanel from './StatisticsPanel.vue'
import RegionOverlay from './RegionOverlay.vue'
import {useLanguage} from './language.js'
const props=defineProps({grd:Object,initialKey:String,polygons:Array,stage:Object,view:Function})
const emit=defineEmits(['close','locate'])
const t=useLanguage()
const available=computed(()=>props.polygons.filter(p=>p.pts?.length>=3))
const ids=ref(available.value.slice(0,1).map(p=>p.id)),merge=ref(false)
const selection=shallowRef(null),results=shallowRef([]),overlay=shallowRef(null),point=shallowRef(null)
const precision=ref('320'),n=ref(256),progress=ref(null),error=ref(''),ms=ref(0),config=ref([])
// 模式与网格调整会卸载统计面板，保留同一量纲、同一指标的门限以便复核。
const thresholds=new Map(),base=ref('total')
const fieldKey=computed(()=>selection.value?.metric+'|'+selection.value?.unit)
const displayRows=computed(()=>results.value.map(r=>r.service?{...r,name:r.region+' · '+t('联合覆盖','Joint coverage')}:r))
const polygons=computed(()=>available.value.filter(p=>ids.value.includes(p.id)).map(p=>({name:p.name||t('未命名多边形','Unnamed polygon'),pts:p.pts.map(([a,b])=>[a,b])})))
const size=computed(()=>precision.value==='custom'?n.value:+precision.value)
let worker
function cancel(){
  worker?.terminate();worker=null;progress.value=null
}
function clear(){
  cancel();overlay.value=point.value=null;results.value=[];error.value=''
}
watch([selection,polygons,merge,size],clear)
onBeforeUnmount(cancel)
function run(){
  clear()
  const s=selection.value, start=performance.now()
  const regions=merge.value?[{polygons:polygons.value,name:t('合并所选区域','Union')}]:polygons.value.map(p=>({name:p.name,polygons:[p]}))
  const w=worker=new Worker(new URL('./region.worker.js',import.meta.url),{type:'module'})
  const items=[],issues=[]
  let mesh
  progress.value=0
  config.value=[['UTC',new Date(s.timeMs).toISOString()],['N',size.value],['Union',String(merge.value)],['Options',JSON.stringify(s.options)],
    ['Mode',s.regionMode],...(s.regionMode==='joint'?[['Service','Max absolute directivity (RSS for ratios)']]:[]),
    ...s.failures.map(reason=>['Unavailable',reason]),
    ...polygons.value.flatMap(p=>p.pts.map(pt=>[p.name,pt.join(', ')])),
    ...s.beams.map(({name,ctx,bm})=>[name,JSON.stringify({id:ctx.key,beam:bm.seq,pol:ctx.settings.pol,gainOffset:ctx.settings.gainOffset,pathLoss:ctx.settings.pathLoss,ctype:ctx.settings.ctype,refDb:ctx.settings.refDb,basis:ctx.basis,igrid:ctx.igrid,icomp:ctx.icomp})])]
  function finish(){
    if(worker!==w)return
    cancel()
    results.value=items
    ms.value=Math.round(performance.now()-start)
    config.value.push(...issues.map(reason=>['Error',reason]))
    error.value=issues.length ? issues[0]+(issues.length>1?' (+'+(issues.length-1)+')':'') : ''
  }
  function fail(msg){issues.push(msg);finish()}
  w.onerror=e=>fail(e.message||'Worker')
  w.onmessage=({data})=>{
    if(worker!==w)return
    if(data.error)return fail(data.error)
    if(data.issue)issues.push(data.issue)
    if(data.progress!=null)progress.value=data.progress
    if(data.mesh)mesh=data.mesh
    if(data.row)items.push({...data.row,mesh})
    if(data.done)finish()
  }
  try {w.postMessage({selection:s,regions,resolution:size.value})} catch(e){fail(e.message)}
}
function locate(p){
  point.value=p
  if(p)emit('locate',p)
}
</script>
<template>
  <AnalysisWindow window-id="region" :title="t('区域性能分析','Polygon performance')" :height="690" :width="820" @close="emit('close')">
    <BeamPicker region :grd="grd" :initial-key="initialKey" v-model="selection"/>
    <div class="analysis-row">
      <select class="stretch" v-model="ids" multiple style="height:48px" :aria-label="t('多边形区域（Polygon）','Polygons')">
        <option v-for="p in available" :key="p.id" :value="p.id">{{p.name||t('未命名多边形','Unnamed polygon')}}</option>
      </select>
      <label><input type="checkbox" v-model="merge">{{t('合并所选区域','Union')}}</label>
      <select v-model="precision">
        <option value="128">{{t('快速','Quick')}} · 128</option>
        <option value="320">{{t('标准','Standard')}} · 320</option>
        <option value="512">{{t('精细','Fine')}} · 512</option>
        <option value="custom">{{t('自定义','Custom')}}</option>
      </select>
      <label v-if="precision==='custom'" :title="t('沿区域外接矩形长边划分的网格数','Grid cells on the longer side')">{{t('长边网格数','Grid size')}}<input type="number" v-model.number="n" min="4" max="1536"></label>
      <button v-if="progress==null" class="btn primary" :disabled="!selection||!polygons.length" @click="run">{{t('计算','Compute')}}</button>
      <template v-else><progress max="1" :value="progress"/><button class="btn" @click="cancel">{{t('取消','Cancel')}}</button></template>
      <span v-if="results.length">{{ms}} ms</span>
    </div>
    <div v-if="!available.length">{{t('暂无多边形。','No polygons.')}}</div>
    <div class="analysis-error" v-if="error">{{error}}</div>
    <StatisticsPanel v-if="results.length&&selection" area :title="t('区域性能分析','Polygon performance')" :groups="displayRows" :metric="selection.metric" :unit="selection.unit" :config="config"
      :initial-threshold="thresholds.get(fieldKey)" :initial-base="base" @threshold="v=>thresholds.set(fieldKey,v)" @base="v=>base=v"
      @overlay="v=>overlay=v" @locate="locate"/>
  </AnalysisWindow>
  <RegionOverlay v-if="stage&&(point||overlay)" :stage="stage" :view="view" :layer="overlay" :point="point"/>
</template>
