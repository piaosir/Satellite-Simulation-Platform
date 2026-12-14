<script setup>
import WallTimeInput from './WallTimeInput.vue'
import {computed} from 'vue'
import { criteria, settings } from '../viz/joint/terms.js'
import {tzDate,tzTag} from '../shared/tz.js'
import {byLang as T} from '../shared/i18n/lang.js'
import JointPicker from './JointPicker.vue'
import Icon from './Icon.vue'
const props=defineProps({joint:Object,tz:[String,Number]})
const j=props.joint, p=j.plan
const counts=computed(()=>j.busy ? j.progress : j.result?.counts)
const groupList=computed(()=>{
  if (p.mode==='geometry') return j.catalog.groups
  const map=new Map()
  for (const r of j.resources) {
    if (!map.has(r.relayId)) map.set(r.relayId,{key:r.relayId,label:r.relayName,ids:new Set()})
    map.get(r.relayId).ids.add(r.id)
  }
  return [...map.values()]
})
const settingTips = {
  hEx:T('将地球参考椭球向外扩展此高度后判断星间视线遮挡。设为 0 时仅考虑地球本身','Expand the reference ellipsoid by this height for the line-of-sight test. Zero uses the Earth alone.'),
  minSec:T('从原始弧段两端扣除预留时间后，保留的弧段须达到此时长','Minimum duration after subtracting both margins'),
  tolMs:T('细化已检测到的覆盖起止时刻时采用的时间容差','Tolerance for refining detected coverage boundaries')
}
function time(ms) {return Number.isFinite(ms)?tzDate(ms,props.tz).toISOString().slice(0,23):''}
function selectMap(relay) {
  const key=relay?'resourceIds':'targetIds'
  const sat=new Set(j.selected())
  const ids=relay ? j.resources.filter(r=>sat.has(r.relayId)).map(x=>x.id) : [...sat]
  p[key]=[...new Set(p[key].concat(ids))]
}
</script>
<template>
<div class="joint-settings">
  <div class="scroll">
    <div class="actions">
      <button class="btn" @click="j.importOrbit"><Icon name="file-import" :size="13"/>{{ T('导入星历','Orbits') }}</button>
      <button class="btn" @click="j.request('json')">{{ T('方案','Plan') }} JSON</button>
    </div>
    <section>
      <header>{{ T('覆盖判据','Criteria') }}</header>
      <select class="criterion" :value="p.mode" @change="j.setMode($event.target.value)">
        <option v-for="([cn,en],mode) in criteria" :key="mode" :value="mode">{{ T(cn,en) }}</option>
      </select>
      <label v-if="['relative','absolute'].includes(p.mode)">{{ p.mode==='relative'?T('最大允许衰减','Max. drop from peak'):T('方向性门限','Threshold') }}
        <input class="ci" type="number" v-model.number="p.threshold" step="0.5" :min="p.mode==='relative'?0:undefined"/><span>dB</span>
      </label>
    </section>
    <section>
      <header>{{ T('中继资源','Relays') }}<button class="lnk" @click="selectMap(true)">+ {{ T('添加地图所选','Map selection') }}</button></header>
      <JointPicker relay :beam="p.mode!=='geometry'" :key="p.mode==='geometry'" :rows="j.resources" :groups="groupList" v-model:ids="p.resourceIds"/>
    </section>
    <section>
      <header>{{ T('用户卫星','User satellites') }}
        <button class="lnk" @click="selectMap(false)">+ {{ T('添加地图所选','Map selection') }}</button>
        <button class="lnk" @click="j.request('targets')">{{ T('目标列表','Target list') }}</button>
      </header>
      <JointPicker :rows="j.catalog.rows" :groups="j.catalog.groups" v-model:ids="p.targetIds"/>
      <div class="actions">
        <select v-model="p.selection" :title="T('在所选分析时段内筛选目标，保留可见性未知的卫星','Filter targets over the analysis interval and keep satellites with unknown visibility')"><option value="pick">{{ T('手动选择','Manual') }}</option><option value="pass">{{p.mode==='geometry'?T('时段内可见','Visible in interval'):T('曾进入方向图范围','Within pattern')}}</option></select>
        <button class="btn" :disabled="j.busy || j.loading" @click="j.run(true)" :title="T('按当前仿真时刻筛选已选卫星，更新目标列表。筛选时不使用电平门限','Filter selected satellites at the current simulation time without applying a level threshold')">{{p.mode==='geometry'?T('保留可见卫星','Keep visible now'):T('保留范围内卫星','Keep in pattern')}}</button>
      </div>
      <div class="problem" v-if="j.missing.length">{{T('待映射','Unmapped')}} {{j.missing.length}}<div v-for="id in j.missing" :key="id">{{id}}</div></div>
    </section>
    <section>
      <header>{{ T('分析时段','Analysis interval') }}<small>{{tzTag(tz,p.startMs)}} · {{((p.endMs-p.startMs)/36e5).toFixed(3)}} h</small></header>
      <div class="actions">
        <button class="btn" @click="j.setRange('main')">{{ T('主时间轴','Timeline') }}</button>
        <button class="btn" @click="j.setRange('io')">{{ T('入点至出点','In / out') }}</button>
        <button class="btn" @click="j.setRange('day')">24 h</button>
      </div>
      <label v-for="k in ['startMs','endMs']" :key="k">{{k==='startMs'?T('起始时刻','Start'):T('结束时刻','End')}}
        <WallTimeInput :tz="tz" step="0.001" :value="time(p[k])" clearable @commit="p[k]=$event"/>
      </label>
    </section>
    <section>
      <header>{{ T('几何与精度','Geometry & precision') }}</header>
      <label v-for="[k,cn,en,u] in settings" :key="k" :title="settingTips[k]">{{T(cn,en)}}<input class="ci" type="number" v-model.number="p[k]" :min="k==='tolMs'?1:0" :step="k==='tolMs'?1:0.1"/><span>{{u}}</span></label>
    </section>
  </div>
  <footer>
    <div v-if="j.error" class="problem">{{j.error}}</div>
    <div v-if="counts && (!j.stale || j.busy)" class="counts">{{T('已计算','Done')}} {{counts.computed}} / {{counts.total}} · {{T('未计算','Pending')}} {{counts.total-counts.computed}}<template v-if="counts.partial"> · {{T('部分完成','Partial')}} {{counts.partial}}</template> · {{T('异常','Errors')}} {{counts.errors||0}}</div>
    <div v-if="j.result && !j.stale && !j.busy" class="counts">{{T('缺少星历','No ephemeris')}} {{counts.noEphemeris}} · {{T('重复','Duplicates')}} {{counts.duplicate}} · {{T('冲突','Conflicts')}} {{counts.conflict}} · {{T('未解析','Missing')}} {{counts.missing}}</div>
    <progress v-if="j.busy" :value="counts?.computed" :max="counts?.total || 1"/>
    <div class="actions">
      <button v-if="j.busy" class="btn" @click="j.cancel">{{ T('取消','Cancel') }}</button>
      <button v-else class="btn primary run" :disabled="j.loading" @click="j.run()">{{j.loading?T('载入中','Loading'):T('开始扫描','Start scan')}}</button>
      <button class="btn" :disabled="!j.result || j.stale" @click="j.request('external')">{{ T('对照','Compare') }}</button>
      <button class="btn" :disabled="!j.result || j.stale" @click="j.request('export')">{{ T('导出','Export') }}</button>
    </div>
  </footer>
</div>
</template>
<style scoped>
.joint-settings {display:flex;flex:1;min-height:0;flex-direction:column;background:var(--surface);font-size:var(--fs-2);color:var(--text)}
.scroll {flex:1;overflow:auto;min-height:0;padding:4px 10px 12px}
.actions,header,label {display:flex;align-items:center;gap:6px;margin:5px 0}
.actions>* {flex:1;min-width:0}
section,footer {border-top:1px solid var(--border);margin-top:8px;padding-top:4px}
header {font-size:var(--fs-3);font-weight:600;min-height:20px}
header>*:first-child,label>input {margin-left:auto}
label>span {width:24px;color:var(--text-muted)}
label>input[type=number] {width:41%;text-align:right}
label>input[type=datetime-local] {min-width:0;flex:1;font-variant-numeric:tabular-nums}
small,.counts {color:var(--text-muted);font-size:var(--fs-1);font-weight:400;line-height:1.6}
.criterion,progress {width:100%}
:deep(select),:deep(input:not([type=checkbox])) {border:1px solid var(--border);background:var(--surface-2);color:var(--text);font-size:var(--fs-2);border-radius:4px;height:25px;padding:1px 4px}
footer {padding:5px 10px;margin:0}
.problem {color:var(--danger);max-height:95px;overflow:auto;overflow-wrap:anywhere}
.btn {display:flex;align-items:center;justify-content:center;gap:4px;font-size:var(--fs-2)}
</style>
