<script setup>
import { ref,shallowRef,computed,watch,onBeforeUnmount } from 'vue'
import {POINT_KEYS} from '../viz/grd/coverage.js'
import { clock } from '../stores/simClock.js'
import {useLanguage, coverageMetricLabels} from './language.js'
import { hasVector,readyMetric,unitOf,usableBeam } from './sampling.js'
const t=useLanguage()
const props=defineProps({grd:Object,initialKey:String,modelValue:Object,region:Boolean})
const emit=defineEmits(['update:modelValue'])
const keys=ref([props.initialKey || props.grd.active.value].filter(Boolean))
const list=computed(()=>props.grd.antList())

const metric=ref('dir'),best=ref(true),selected=ref([]),beams=shallowRef([]),timeMs=ref(0),loading=ref(false),error=ref('')
const failures=ref([])
const regionMode=ref('joint')
const efficiency=ref(''),txDbw=ref(''),temperature=ref('')
let ticket=0, controller
async function load(){
  const rev=++ticket
  controller?.abort()
  controller=new AbortController()
  const previous=new Set(beams.value.map(b=>b.id)), ids=new Set(selected.value)
  error.value=''; failures.value=[]; loading.value=true
  try {
    const antennas=keys.value.slice(), next=[], checked=[], failed=[]
    const stamp=clock.tMs
    // 先在同一拍冻结所有天线，再逐个解码，避免大方向图同时载入。一次失败只影响对应对象。
    const read=props.grd.captureAntennas(antennas)
    for(const key of antennas){
      let source
      try { source=await read(key,controller.signal) }
      catch(e){
        if(rev!==ticket)return
        failed.push(key+' · '+e.message)
        continue
      }
      if(rev!==ticket) return
      const {beams:raw,...ctx}=source||{}
      if(!Array.isArray(raw)||!raw.length){
        failed.push(key+' · '+t('暂无波束','No beams'))
        continue
      }
      for(const bm of raw){
        const id=key+'#'+(bm?.seq??'?')
        if(!usableBeam(ctx,bm?.beam)){
          failed.push(id+' · '+t('波束数据不可用','Beam data unavailable'))
          continue
        }
        next.push({id,name:[ctx.satName,ctx.antName,bm.seq+' · '+bm.name].join(' / '),ctx,bm})
        if(previous.has(id)?ids.has(id):ctx.settings.beamsToPlot?.includes(bm.bi))checked.push(id)
      }
    }
    beams.value=next;selected.value=checked.length ? checked : next.slice(0,1).map(b=>b.id)
    failures.value=failed
    if(failed.length)error.value=(next.length?t('逐束 · ','Individual · '):'')+t('不可用','Unavailable')+' '+failed.length
    timeMs.value=stamp
  }catch(e){if(rev===ticket){error.value=e.message;beams.value=[];selected.value=[];timeMs.value=0}}
  finally{if(rev===ticket) loading.value=false}
}
// An epoch is deliberately frozen during playback. Refresh on data edits,
// ignoring movement of an unlocked earth-following boresight and all styles.
let reloadTimer
const offTree=props.grd.onTreeKeys?.(ev=>{
  if(ev.type==='remove')keys.value=keys.value.filter(k=>!ev.keys.includes(k))
  if(ev.type==='rename'&&keys.value.includes(ev.from))keys.value=keys.value.map(k=>k===ev.from?ev.to:k)
})
function dataSignature(){
  const g=props.grd, key=g.active.value, s=g.s
  const active=s&&keys.value.includes(key)
  const value=[g.anRev?.value,g.beamsRev?.value,g.schemePhysicsRev?.value]
  if(active)value.push(key,s.pol,s.pathLoss,s.ctype,s.refDb,s.gainOffset,s.beamNames,
    ...POINT_KEYS.map(k=>!s.boreLock&&['boreLat','boreLon'].includes(k)?null:s[k]))
  for(const sat of g.sats?.value||[])if(keys.value.some(k=>k.startsWith(sat.folder+'|')))
    value.push(sat.satName,sat.lon,sat.lat,sat.altKm,sat.elements,sat.noradId)
  return JSON.stringify(value)
}
watch([keys,dataSignature],([next],[prev]=[])=>{
  clearTimeout(reloadTimer)
  if(next!==prev)load()
  else{
    ticket++;controller?.abort();loading.value=true
    reloadTimer=setTimeout(load,120)
  }
},{immediate:true})
onBeforeUnmount(()=>{ticket++;controller?.abort();clearTimeout(reloadTimer);offTree?.()})
const chosen=computed(()=>beams.value.filter(b=>selected.value.includes(b.id)))
const warning=computed(()=>['ar','xpd'].includes(metric.value) && chosen.value.some(b=>!hasVector(b.ctx,b.bm.beam)))
const needsGain=computed(()=>['gain','eirp','gt','pfd'].includes(metric.value))
const ratio=computed(()=>chosen.value.some(b=>b.ctx.settings.pol.includes('/')))
const labels = computed(() => coverageMetricLabels(t, ratio.value))
const incompatible=computed(()=>metric.value==='param'&&new Set(chosen.value.map(({ctx})=>{
  const s=ctx.settings
  return [s.pol,s.pathLoss,s.ctype==='rel'].join('|')
})).size>1)
const blocked=computed(()=>ratio.value&&(needsGain.value||['rel','atten'].includes(metric.value)||
  (metric.value==='dir'&&chosen.value.some(b=>!b.ctx.settings.pol.includes('/')))))
const units=k=>ratio.value&&k==='dir'?'dB':unitOf(k)
// 缺少参与对象时仅保留逐束分析，避免把子集的最大值标为完整联合覆盖或最优服务。
const joint=computed(()=>props.region&&!failures.value.length&&chosen.value.length>1&&regionMode.value==='joint')
watch(()=>loading.value ? null : ({metric:metric.value,best:!props.region&&!failures.value.length&&best.value&&!incompatible.value,
  failures:failures.value.slice(),
  regionMode:props.region?(joint.value?'joint':'individual'):undefined,timeMs:timeMs.value,unit:units(metric.value),beams:chosen.value,
  options:{efficiency:efficiency.value,txDbw:txDbw.value,temperature:temperature.value}}),
  s=>{
    if(!s)return emit('update:modelValue',null)
    s.options.bestName=t('最优服务波束','Best service')
    emit('update:modelValue',s.beams.length && !blocked.value && !(joint.value&&incompatible.value) && readyMetric(s.metric,s.options) ? s : null)
  },{immediate:true})
</script>
<template>
  <div class="analysis-row">
    <select class="stretch" multiple :aria-label="t('天线','Antennas')" v-model="keys" style="height:56px">
      <option v-for="a in list" :value="a.key" :key="a.key">{{a.sat}} / {{a.ant}}</option>
    </select>
    <select class="stretch" multiple :disabled="loading" :aria-label="t('波束','Beams')" v-model="selected" style="height:56px">
      <option v-for="b in beams" :key="b.id" :value="b.id">{{b.name}}</option>
    </select>
    <button class="btn" @click="selected=beams.map(b=>b.id)">{{t('全选波束','All beams')}}</button>
    <button class="btn" :disabled="loading" @click="load">{{loading?'…':t('更新至当前时刻','Refresh epoch')}}</button>
  </div>
  <div class="analysis-row">
    <select v-if="region&&chosen.length>1&&!failures.length" v-model="regionMode" :aria-label="t('分析模式','Analysis mode')"
      :title="t('联合覆盖按各束绝对方向性系数逐点选束，极化比模式使用 RSS','Select by absolute directivity at each point, using RSS for polarization ratios')">
      <option value="joint">{{t('联合覆盖','Joint coverage')}}</option>
      <option value="individual">{{t('逐波束分析','Individual beams')}}</option>
    </select>
    <select v-model="metric" :aria-label="t('指标','Metric')">
      <option v-for="(label,k) in labels" :key="k" :value="k">{{label}} ({{units(k)}})</option>
    </select>
    <label v-if="needsGain" :title="t('输入方向性系数时使用天线效率，输入增益时设为 100%','Use 100% for a gain pattern')">{{t('天线效率','Efficiency')}} % <input type="number" min="0" max="100" v-model.number="efficiency"></label>
    <label v-if="['eirp','pfd'].includes(metric)">{{t('馈入功率','Input power')}} dBW <input type="number" v-model.number="txDbw"></label>
    <label v-if="metric==='gt'">{{t('系统温度','System temperature')}} K <input type="number" v-model.number="temperature" min="0"></label>
    <label v-if="!region&&chosen.length>1&&!incompatible&&!failures.length"><input type="checkbox" v-model="best">{{t('最优服务波束','Best service')}}</label>
    <span class="analysis-error" v-if="incompatible&&(!region||joint)">{{t('波束计算设置不一致','Incompatible parameters for envelope')}}</span>
    <span v-if="timeMs">{{new Date(timeMs).toISOString()}}</span>
    <span class="analysis-error" v-if="error" :title="failures.join('\n')">{{error}}</span>
    <span class="analysis-error" v-if="warning">{{t('部分波束缺少双极化复场','Missing dual-polarized fields')}}</span>
    <span class="analysis-error" v-if="blocked">{{t('极化比不适用','Incompatible polarization ratio')}}</span>
  </div>
</template>
