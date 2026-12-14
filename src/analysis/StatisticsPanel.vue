<script setup>
import {ref,computed,watch} from 'vue'
import {useLanguage} from './language.js'
import {quantile,guarantee,matchedWeight,tails,histogram,baseWeight,serviceAreas,serviceColor} from './statistics.js'
import {lowerIsBetter} from './sampling.js'
import {saveCsv,saveWorkbook} from './export.js'
import DistributionChart from './DistributionChart.vue'
const props=defineProps({groups:Array,area:Boolean,unit:String,metric:String,config:Array,title:String,initialThreshold:Object,initialBase:String})
const emit=defineEmits(['locate','overlay','threshold','base'])
const t=useLanguage(), custom=ref(50), denominator=ref(props.initialBase||'total'), active=ref(0)
const lower=computed(()=>lowerIsBetter(props.metric))
const threshold=ref({mode:lower.value?'le':'ge',lo:0,hi:10,...props.initialThreshold}), on=ref(false),off=ref(false)
const zones=ref(false),overlap=ref(false),missing=ref(false)
watch(lower,smaller=>{threshold.value.mode=smaller?'le':'ge'})
watch(denominator,value=>emit('base',value))
const interval=computed(()=>['in','out'].includes(threshold.value.mode))
const valid=computed(()=>Number.isFinite(threshold.value.lo)&&(!interval.value||Number.isFinite(threshold.value.hi)&&threshold.value.hi>=threshold.value.lo))
watch(threshold,value=>{if(valid.value)emit('threshold',{...value})},{deep:true})
const target=computed(()=>props.groups[active.value])
const basis=g=>baseWeight(g,denominator.value)
const joint=computed(()=>!!target.value?.service)
const showOverlap=computed(()=>!!target.value?.service?.runnerUp&&threshold.value.mode==='ge')
const breakdown=computed(()=>{
  const q={...threshold.value}
  return joint.value&&valid.value?serviceAreas(target.value,q):null
})
const serviceHeader=computed(()=>[t('服务波束','Serving beam'),t('分区面积','Assigned area')+' km²',t('占总面积','Share of total')+' %',t('覆盖面积','Covered area')+' km²'])
function serviceRows(g,summary){
  return summary.areas.map(a=>[a.name,a.assigned,ratio(a.assigned,g.total),a.covered])
}
const amount=computed(()=>props.area?'km²':t('站','sites'))
const headings=computed(()=>[
  props.area?t('区域 / 波束','Region / Beam'):t('波束','Beam'),t('覆盖率','Coverage')+' %',props.area?t('覆盖面积','Covered area')+' km²':t('覆盖站点数','Covered sites'),
  t('总计','Total')+' '+amount.value,...(props.area?[t('可见','Visible')+' km²',t('有效','Valid')+' km²',t('无数据','No data')+' km²',t('不可见','Hidden')+' km²']:[]),
  t('有效样本数','Valid samples'),t('无效样本数','Invalid samples'),t('最小值','Min'),t('最大值','Max'),t('平均值','Mean'),t('标准差','Std dev'),t('中位数','Median'),t('极差','Range'),
  ...(props.groups.some(g=>g.d.linear!=null)?[t('功率平均','Power mean')+' dB']:[]),
  ...[90,95,99,custom.value].map(p=>t('保证值','Guarantee')+' '+p+'%'),'P'+custom.value,
  ...[t('最差','Worst'),t('最佳','Best')].flatMap(k=>[k+' °E',k+' °N',...(joint.value?[k+t('点波束',' beam')]:props.area?[]:[k+' #'])]),
  ...(props.area?[t('网格生成耗时','Grid time')+' ms',t('采样耗时','Sampling time')+' ms']:[])
])
function ratio(a,b){return b?100*a/b:null}
function best(g,good){return good!==lower.value?g.high:g.low}
const rows=computed(()=>props.groups.map(g=>{
  const d=g.d, a=valid.value?matchedWeight(d,threshold.value):null, b=basis(g)
  const lo=g.low?.value??d.min,hi=g.high?.value??d.max
  return [g.name,a==null?null:ratio(a,b),a,g.total,
    ...(props.area?[g.visible,d.weight,Math.max(0,g.visible-d.weight),Math.max(0,g.total-g.visible)]:[]),
    d.count,d.invalid,lo,hi,d.mean,d.sd,d.median,d.count?hi-lo:null,
    ...(props.groups.some(x=>x.d.linear!=null)?[d.linear]:[]),
    ...[90,95,99,custom.value].map(p=>guarantee(d,p,lower.value,b)),quantile(d,custom.value),
    ...[false,true].flatMap(ok=>{const p=best(g,ok);return [p?.lon,p?.lat,...(g.service?[p?.beam]:props.area?[]:[p?.stationNo])]}),
    ...(props.area?[g.meshMs,g.ms]:[])]
}))
const fmt=n=>Number.isFinite(n)?String(+n.toPrecision(7)):n??'—'
function curves(){
  const data=[['Series',props.unit||props.metric,'≤ '+amount.value,'≥ '+amount.value,'CDF %','CCDF %','Base','Base '+amount.value]]
  for(const g of props.groups){
    const d=g.d
    // Display/export curve knots at every distinct observation up to the worksheet budget.
    const stride=Math.max(1,Math.ceil(d.x.length*props.groups.length/200000))
    for(let i=0;i<d.x.length;i+=stride){
      const x=d.x[i],{above,below}=tails(d,x)
      data.push([g.name,x,below,above,ratio(below,basis(g)),ratio(above,basis(g)),denominator.value,basis(g)])
      if(i+stride>=d.x.length&&i<d.x.length-1)i=d.x.length-1-stride
    }
  }
  return data
}
function xlsx(){
  const q=threshold.value
  const sheets={
    Config:[['Key','Value'],...props.config,['metric',props.metric],['unit',props.unit],['threshold',q.mode],['lo',q.lo],['hi',interval.value?q.hi:null],['denominator',denominator.value],['percentile',custom.value]],
    Results:[headings.value,...rows.value],
    Percentiles:[['Series','P %',props.unit],...props.groups.flatMap(g=>Array.from({length:101},(_,i)=>[g.name,i,quantile(g.d,i)]))],
    Distribution:curves(),
    Histogram:[['Series','From','To',amount.value],...props.groups.flatMap(g=>histogram(g.d).map(row=>[g.name,...row]))]
  }
  if(joint.value){
    sheets.Service=[['Region',...serviceHeader.value]]
    if(showOverlap.value)sheets.Overlap=[['Region','≥ 2 beams (km²)']]
    for(const g of props.groups){
      const summary=g===target.value?breakdown.value:serviceAreas(g,q)
      for(const row of serviceRows(g,summary))sheets.Service.push([g.region,...row])
      if(showOverlap.value)sheets.Overlap.push([g.region,summary.overlap])
    }
  }
  saveWorkbook(props.title,sheets)
}
function raw(){
  const g=target.value
  const s=g.service
  const data=[['Lon °E','Lat °N','km²',props.unit,...(s?['Serving beam']:[]),...(s?.runnerUp?['2nd ('+props.unit+')']:[])]]
  for(let i=0;i<g.values.length;i++){
    const row=[g.mesh.lon[i],g.mesh.lat[i],g.mesh.weights[i],Number.isFinite(g.values[i])?g.values[i]:null]
    if(s)row.push(s.beams[s.owners[i]]?.name)
    if(s?.runnerUp)row.push(Number.isFinite(s.runnerUp[i])?s.runnerUp[i]:null)
    data.push(row)
  }
  saveCsv(g.name,data)
}
watch(()=>props.groups.map(g=>g.id).join(','),()=>{active.value=0})
watch(active,()=>{if(props.area)emit('locate',null)})
watch(()=>[target.value,on.value,off.value,zones.value,overlap.value,missing.value,...Object.values(threshold.value)],()=>{
  const multi=showOverlap.value&&overlap.value
  emit('overlay',valid.value && (on.value||off.value||zones.value||multi||missing.value) && target.value?
    {row:target.value,on:on.value,off:off.value,zones:zones.value,overlap:multi,missing:missing.value,threshold:{...threshold.value}}:null)
})
</script>
<template>
  <div class="analysis-row">
    <label>{{t('门限','Threshold')}} <select v-model="threshold.mode">
      <option value="ge">≥</option><option value="le">≤</option>
      <option value="in">{{t('区间内','Inside')}}</option><option value="out">{{t('区间外','Outside')}}</option>
    </select></label>
    <input v-model.number="threshold.lo" type="number" step="any">
    <input v-if="interval" v-model.number="threshold.hi" type="number" step="any">{{unit}}
    <label>{{t('统计基数','Base')}} <select v-model="denominator" :aria-label="t('统计基数','Base')">
      <option value="total">{{area?t('总面积','Total area'):t('站点数','Sites')}}</option>
      <option v-if="area" value="visible">{{t('可见面积','Visible area')}}</option>
      <option value="valid">{{area?t('有效面积','Valid area'):t('有效站点','Valid sites')}}</option>
    </select></label>
    <label>{{t('百分位数','Percentile')}} <input type="number" min="0" max="100" v-model.number="custom">%</label>
    <span v-if="!valid" class="analysis-error">{{t('门限无效','Invalid threshold')}}</span>
    <button class="btn" :disabled="!valid" @click="xlsx">Excel</button>
    <button class="btn" @click="saveCsv(title,[headings,...rows])">CSV</button>
    <button class="btn" @click="saveCsv(title+' CDF',curves())">{{t('曲线','Curves')}} CSV</button>
  </div>
  <DistributionChart :title="title+' · '+metric" :groups="groups" :unit="unit" :threshold="threshold" :area="area" :denominator="denominator" @threshold="v=>threshold.lo=v"/>
  <div v-if="target" class="analysis-row">
    <select class="stretch" v-model="active"><option v-for="(g,i) in groups" :key="g.id" :value="i">{{g.name}}</option></select>
    <span :title="t('百分位数按有效样本计算，保证值按所选统计基数计算','Valid quantile / guarantee on selected base')">P{{custom}} {{fmt(quantile(target.d,custom))}} · {{t('保证值','Guarantee')}} {{fmt(guarantee(target.d,custom,lower,basis(target)))}} {{unit}}</span>
    <button v-for="ok in [false,true]" :key="String(ok)" class="btn" :title="best(target,ok)?.beam" :disabled="!best(target,ok)" @click="emit('locate',best(target,ok))">{{ok?t('最佳点','Best'):t('最差点','Worst')}} {{best(target,ok)?.city}}</button>
    <template v-if="area">
      <label v-if="joint"><input type="checkbox" v-model="zones">{{t('服务分区','Service areas')}}</label>
      <label v-if="showOverlap" :title="t('至少两束达到门限的区域','At least two beams at or above threshold')"><input type="checkbox" v-model="overlap"><span style="color:#ac4ada">■</span>{{t('重叠','Overlap')}} {{fmt(breakdown?.overlap)}} km²</label>
      <label><input type="checkbox" v-model="missing"><span style="color:#8795a5">■</span>{{t('无效样本','Invalid samples')}}</label>
      <label><input type="checkbox" v-model="on"> <span style="color:#00b48b">■</span>{{t('覆盖','Covered')}}</label>
      <label><input type="checkbox" v-model="off"> <span style="color:#ef8052">■</span>{{t('未覆盖','Uncovered')}}</label>
      <button class="btn" @click="on=off=zones=overlap=missing=false;emit('locate',null)">{{t('清除图层','Clear layer')}}</button>
      <button class="btn" @click="raw">{{t('采样点','Samples')}} CSV</button>
    </template>
  </div>
  <div class="stats-scroll">
    <table><thead><tr><th v-for="(h,i) in headings" :key="i">{{h}}</th></tr></thead>
      <tbody><tr v-for="(row,i) in rows" :key="i" @click="active=i" :class="{chosen:i===active}">
        <td v-for="(v,j) in row" :key="j" :title="String(v??'')">{{fmt(v)}}</td>
      </tr></tbody>
    </table>
  </div>
  <div v-if="breakdown" class="stats-scroll service-areas">
    <table><thead><tr><th v-for="h in serviceHeader" :key="h">{{h}}</th></tr></thead>
      <tbody><tr v-for="(row,i) in serviceRows(target,breakdown)" :key="i">
        <td v-for="(v,j) in row" :key="j" :title="String(v??'')"><span v-if="!j" :style="{color:serviceColor(i)}">■ </span>{{fmt(v)}}</td>
      </tr></tbody>
    </table>
  </div>
</template>
<style scoped>
.stats-scroll{overflow:auto;max-height:245px;background:var(--bg);border:1px solid var(--border)}
.service-areas{margin-top:6px;max-height:180px}
.service-areas tbody tr{cursor:default}
table{border-spacing:0;white-space:nowrap;text-align:right;font-variant-numeric:tabular-nums;font-size:12px;width:100%}
th,td{padding:5px 8px;border-right:1px solid var(--border);border-bottom:1px solid var(--border)}
th{position:sticky;top:0;background:var(--surface);z-index:2}
tr>*:first-child{position:sticky;left:0;background:var(--surface);text-align:left;max-width:225px;text-overflow:ellipsis;overflow:hidden}
th:first-child{z-index:3}
tbody tr{cursor:pointer}
.chosen td,tr:hover td{background:color-mix(in srgb,var(--accent-ui) 14%, var(--surface))}
</style>
