<script setup>
import {ref,shallowRef,computed,watch,onBeforeUnmount} from 'vue'
import AnalysisWindow from './AnalysisWindow.vue'
import StatisticsPanel from './StatisticsPanel.vue'
import {stationGroups} from './statistics.js'
import {useLanguage} from './language.js'
const props=defineProps({rows:Array,filtered:Array,selected:Array,cols:Array,colUnit:Function,loadAll:Function,stamp:String,filteredByDir:Boolean})
const emit=defineEmits(['close','locate'])
const t=useLanguage()
const fields=computed(()=>props.cols.filter(c=>['dir','param','ar','xpol','slope','minPt','maxPt','gsEl','gsAz','scAz','scEl','u','v'].includes(c.key)))
const metric=ref('dir'),scope=ref('filtered'),best=ref(true),beams=ref([]),error=ref('')
watch(fields,choices=>{
  if(!choices.some(c=>c.key===metric.value))metric.value=choices[0]?.key||'dir'
},{immediate:true})
const all=shallowRef(null)
let rev=0
async function refresh(){
  const token=++rev
  error.value=''
  all.value=null
  if(scope.value!=='all'||!props.filteredByDir){all.value=null;return}
  try{const data=await props.loadAll(); if(rev===token)all.value=data}
  catch(e){if(rev===token)error.value=e.message}
}
watch([scope,()=>props.filteredByDir,()=>props.rows],refresh)
onBeforeUnmount(()=>rev++)
const source=computed(()=>scope.value==='all'?(props.filteredByDir?all.value||[]:props.rows):scope.value==='selected'?props.selected:props.filtered)
const numbers=computed(()=>[...new Set(source.value.map(r=>r.beamNo))].sort((a,b)=>a-b))
watch(()=>numbers.value.join(','),()=>{beams.value=numbers.value.slice()},{immediate:true})
const empty={groups:[],stations:0,records:0}
const result=shallowRef(empty),progress=ref(null),workerError=ref('')
let worker
function stop(){
  worker?.terminate()
  worker=null
  progress.value=null
}
onBeforeUnmount(stop)
function calculate([rows,key,includeBest,selected]){
  stop()
  workerError.value=''
  if(rows.length<10000){
    result.value=stationGroups(rows,key,includeBest,selected)
    return
  }
  result.value=empty
  progress.value=0
  const w=worker=new Worker(new URL('./station.worker.js',import.meta.url),{type:'module'})
  let i=0
  function send(){
    if(i===rows.length){
      w.postMessage({metric:key,best:includeBest,selected:selected.slice()})
      return
    }
    const batch=[],end=Math.min(rows.length,i+3000)
    for(;i<end;i++){
      const r=rows[i]
      batch.push({i,stationNo:r.stationNo,beamNo:r.beamNo,dir:r.dir,ratio:r.ratio,serviceRss:r.serviceRss,[key]:r[key]})
    }
    progress.value=i/rows.length
    w.postMessage({batch})
  }
  w.onerror=e=>{if(worker===w){stop();workerError.value=e.message}}
  w.onmessage=({data})=>{
    if(worker!==w)return
    if(data.next)return send()
    for(const g of data.result.groups){
      g.low=rows[g.low?.i]
      g.high=rows[g.high?.i]
    }
    result.value=data.result
    stop()
  }
  send()
}
watch([source,metric,best,beams],calculate,{immediate:true})
const groups=computed(()=>result.value.groups.map(g=>({...g,name:g.id==='best'?t('最优服务波束','Best service'):t('波束 ','Beam ')+g.id})))
const unit=computed(()=>props.colUnit(fields.value.find(c=>c.key===metric.value)))
const config=computed(()=>[['Scope',scope.value],['Sites',result.value.stations],['Records',result.value.records],['Beams',beams.value.join(',')],['Time',props.stamp]])
</script>
<template>
  <AnalysisWindow window-id="station" :title="t('性能表统计分析','Performance table analysis')" @close="emit('close')">
    <div class="analysis-row">
      <select v-model="scope">
        <option value="all">{{t('全部站点','All stations')}}</option>
        <option value="filtered">{{t('当前筛选','Filtered stations')}}</option>
        <option value="selected">{{t('选中站点','Selected stations')}}</option>
      </select>
      <button v-if="scope==='all'&&filteredByDir" class="btn" @click="refresh">{{t('刷新','Refresh')}}</button>
      <select v-model="metric"><option v-for="c in fields" :key="c.key" :value="c.key">{{c.label}} {{colUnit(c)}}</option></select>
      <select class="stretch" style="height:49px" multiple v-model="beams"><option v-for="b in numbers" :key="b" :value="b">{{t('波束','Beam')}} {{b}}</option></select>
      <button class="btn" @click="beams=numbers.slice()">{{t('全选','All')}}</button>
      <label><input type="checkbox" v-model="best">{{t('最优服务波束','Best service')}}</label>
      <span>{{result.stations}} {{t('站','sites')}} · {{result.records}} {{t('条','records')}}</span>
    </div>
    <div v-if="error||workerError" class="analysis-error">{{error||workerError}}</div>
    <div v-if="progress!=null" class="analysis-row"><progress :value="progress" max="1"/><button class="btn" @click="stop">{{t('取消','Cancel')}}</button></div>
    <StatisticsPanel v-if="groups.length" :groups="groups" :unit="unit" :metric="metric" :config="config" :title="t('性能表统计分析','Performance table analysis')" @locate="p=>emit('locate',p)"/>
    <div v-else-if="progress==null">{{t('暂无数据。','No data.')}}</div>
  </AnalysisWindow>
</template>
