<script setup>
import { computed, ref, shallowRef, onBeforeUnmount } from 'vue'
import { curLang } from '../shared/i18n/lang.js'
import { onLangChange } from '../shared/i18n/runtime.js'
import { groupMappings,mappedWindows,missingRefs,readSnapshot,writeSnapshot } from '../viz/joint/exchange.js'
import { intFiles,readInt,timeMs,iso } from '../viz/joint/exchangeTime.js'
import { readCssm,fullOccultations,writeOccultations } from '../viz/joint/exchangeXml.js'
import { autoMap,csv,csvRows,headers,mapRows,template,xlsx,xlsxSheets } from '../viz/joint/exchangeTable.js'
import { reportTables,summaryPdf } from '../viz/joint/exchangeReport.js'

const props=defineProps({
  mode:String, snapshot:Object, plan:Object, filteredIds:Array, external:{type:Array,default:()=>[]},
  resources:{type:Array,default:()=>[]}, catalog:{type:Array,default:()=>[]}
})
const emit=defineEmits(['close','restore','targets','external'])
const lang=ref(curLang())
const T=(zh,en)=>lang.value==='en'?en:zh
onBeforeUnmount(onLangChange(()=>{lang.value=curLang()}))
const target=props.mode==='targets',reference=props.mode==='external'
const title=computed(()=>({targets:T('目标名单','Target list'),external:T('外部窗口','Reference intervals'),
  export:T('导出联合分析','Export results'),json:T('方案与快照','Plan & snapshot')})[props.mode])
const file=shallowRef(null), table=shallowRef([]), sheets=shallowRef([]), sheet=ref(0), mapping=ref({})
const groups=ref([]), errors=ref([]), ignored=ref(0), archive=shallowRef(null), missing=ref([])
const busy=ref(false), problem=ref(''), needsEpoch=ref(false), epoch=ref(''), append=ref(true), page=ref(0)
const count=computed(()=>groups.value.reduce((n,g)=>n+g.rows.length,0))
const conflicts=computed(()=>groups.value.filter(g=>g.conflict).length)
const unresolved=computed(()=>groups.value.filter(g=>!g.userId || (reference && (g.resourceId===null || !g.service.trim()))).length)
const users=computed(()=>target?props.catalog:props.snapshot?.users||[])
const resourceMap=computed(()=>new Map((props.snapshot?.resources||[]).map(r=>[r.id,r])))
const userMap=computed(()=>new Map(users.value.map(u=>[u.id,u])))
const label=r=>[r?.relayName,r?.antenna,r?.beam,r?.pol].filter(Boolean).join(' / ')
const sourceName=()=>file.value.name+(sheets.value.length?'#'+sheets.value[sheet.value].name:'')
const formats=['XLSX','CSV','JSON','STK .int','CCSDS 902.2','PDF']
const format=ref('XLSX'),filtered=ref(false),relative=ref(false),track=ref('all'),xmlUser=ref(''),xmlPath=ref('')
const identifiers=ref({organization:'',user:'',site:'',antenna:''})
const selected=computed(()=>{
  const s=props.snapshot
  if (!s || !filtered.value) return s
  const ids=new Set(props.filteredIds)
  return {...s,users:s.users.filter(u=>ids.has(u.id)),excluded:[],missing:[],conflict:[],scope:'filtered'}
})
const events=computed(()=>fullOccultations(userMap.value.get(xmlUser.value)?.paths.find(p=>p.resourceId===xmlPath.value)))
const epochDefault=computed(()=>Number.isFinite(props.snapshot?.startMs)?iso(props.snapshot.startMs):'')
const keyNames=computed(()=>T(headers,{user:'User ID',resource:'Resource ID',service:'Service',start:'Start UTC',end:'End UTC'}))
const visible=computed(()=>groups.value.slice(10*page.value,10*(page.value+1)))
const userSearch=ref(''),userPage=ref(0)
const matches=computed(()=>{
  const q=userSearch.value.trim().toLowerCase()
  return q ? users.value.filter(u=>[u.id,u.name,u.noradId].join(' ').toLowerCase().includes(q)) : users.value
})
const userOptions=computed(()=>matches.value.slice(100*userPage.value,100*(userPage.value+1)))
function resetRows() {
  groups.value=[]; errors.value=[]; ignored.value=0; page.value=0
}
async function safe(fn) {
  if (busy.value) return
  problem.value=''; busy.value=true
  try { await fn() } catch(e) { problem.value=e.message||String(e) } finally { busy.value=false }
}
function mapInput() {
  resetRows()
  problem.value=''
  try {
    const {rows,errors:issues}=mapRows(table.value,mapping.value,target)
    errors.value=issues
    groups.value=groupMappings(rows,users.value,target)
  } catch(e) { problem.value=e.message }
}
function chooseTable(rows) {
  if (!rows.length) throw Error(T('空表','Empty table'))
  table.value=rows
  mapping.value=autoMap(rows[0])
  if (target) for (const k of ['start','end','service','resource']) mapping.value[k]=-1
  mapInput()
}
function changeSheet() {
  table.value=[]; resetRows()
  safe(()=>chooseTable(sheets.value[sheet.value].read()))
}
async function load() {
  resetRows()
  sheets.value=[]; table.value=[]; sheet.value=0; archive.value=null; missing.value=[]
  needsEpoch.value=false
  const f=file.value
  if (!f) return
  if (f.size>64*1024*1024) throw Error(T('文件超过 64 MiB','File exceeds 64 MiB'))
  const data=new Uint8Array(await f.arrayBuffer())
  if (props.mode!=='json' && data[0]===80 && data[1]===75) {
    sheets.value=await xlsxSheets(data)
    sheet.value=Math.max(0,sheets.value.findIndex(s=>s.name===(target?'目标名单':'外部窗口')))
    if (!sheets.value.length) throw Error(T('暂无工作表','No worksheets'))
    return chooseTable(sheets.value[sheet.value].read())
  }
  const text=new TextDecoder('utf-8',{fatal:true}).decode(data)
  if (props.mode==='json') {
    const a=readSnapshot(text)
    missing.value=missingRefs(a,props.catalog,props.resources)
    archive.value=a
    return
  }
  let rows
  if (reference && /^\s*</.test(text)) {
    const result=readCssm(text)
    ignored.value=result.ignored
    rows=result.rows
  } else if (reference && /^stk\.v\./i.test(text)) {
    needsEpoch.value=!/^\s*(ScenarioEpoch|DateUnitAbrv)\b/im.test(text)
    if (needsEpoch.value && !epoch.value) return
    rows=readInt(text,needsEpoch.value?timeMs(epoch.value):undefined)
  } else return chooseTable(csvRows(text))
  if (!rows.length) throw Error(T('无可导入窗口','No supported intervals'))
  groups.value=groupMappings(rows,users.value)
}
function changeFile(e) {
  file.value=e.target.files[0]
  e.target.value=''
  epoch.value=''
  safe(load)
}
function done(event,data) { emit(event,data); emit('close') }
function apply() {
  if (archive.value) return done('restore',archive.value)
  if (target) return done('targets',[...new Set(groups.value.map(g=>g.userId))])
  done('external',[...(append.value?props.external:[]),...mappedWindows(groups.value,sourceName())])
}
async function save(ext,data,name='联合分析') {
  const r=await window.api.exportFile({defaultName:name+'.'+ext,data,filters:[{name:ext.toUpperCase(),extensions:[ext]}]})
  if (!r.ok && !r.canceled) throw Error(r.error||'导出失败')
  return r.ok
}
async function sample(ext) {
  const data=template(target)
  return save(ext,ext==='xlsx'?await xlsx(data):csv(Object.values(data)[0]),title.value+'模板')
}
async function output() {
  const s=selected.value,scope=filtered.value?'筛选结果':'全部'
  const ids=new Set(s.users.map(u=>u.id))
  const ext=props.external.filter(w=>!filtered.value||ids.has(w.userId))
  let files
  if (format.value==='STK .int') files=intFiles(s,relative.value,track.value)
  else if (format.value==='CSV') files=Object.entries(reportTables(s,ext,scope)).map(([name,rows])=>({filename:name+'.csv',text:csv(rows)}))
  if (files) {
    const r=await window.api.exportFiles({files})
    if (!r.ok && !r.canceled) throw Error(r.error||'导出失败')
    if (r.ok) emit('close')
    return
  }
  let ok
  if (format.value==='JSON') ok=await save('json',writeSnapshot(props.plan,ext,s))
  if (format.value==='XLSX') ok=await save('xlsx',await xlsx(reportTables(s,ext,scope)))
  if (format.value==='PDF') ok=await save('pdf',await summaryPdf(s,(await window.api.pdfFonts()).cjk,scope))
  if (format.value==='CCSDS 902.2') ok=await save('xml',writeOccultations(events.value,identifiers.value),'Earth-occultation')
  if (ok) emit('close')
}
</script>

<template>
  <Teleport to="body">
    <div class="jx-back" @keydown.esc.stop="!busy && emit('close')" @click.self="!busy && emit('close')">
      <section class="jx" role="dialog" aria-modal="true" :aria-label="title">
        <header><strong>{{ title }}</strong><button :disabled="busy" @click="emit('close')">×</button></header>
        <main>
          <template v-if="mode==='export'">
            <label>{{ T('格式','Format') }}
              <select v-model="format"><option v-for="f in formats" :key="f">{{ f }}</option></select>
            </label>
            <label>{{ T('范围','Scope') }}
              <select v-model="filtered" @change="xmlUser='';xmlPath=''">
                <option :value="false">{{ T('全部','All') }} · {{ snapshot.users.length }}</option>
                <option v-if="filteredIds" :value="true">{{ T('筛选结果','Filtered') }} · {{ filteredIds.length }}</option>
              </select>
            </label>
            <template v-if="format==='STK .int'">
              <label>{{ T('轨道','Tracks') }}
                <select v-model="track"><option value="all">{{ T('全部','All') }}</option>
                  <option value="resource">{{ T('按资源','Resource') }}</option>
                  <option value="union">{{ T('联合覆盖时段','Joint coverage') }}</option>
                  <option value="gaps">{{ T('中断','Gaps') }}</option></select>
              </label>
              <label>{{ T('时间','Time') }}<select v-model="relative">
                <option :value="false">UTCG</option><option :value="true">ScenarioEpoch + s</option></select></label>
            </template>
            <template v-if="format==='CCSDS 902.2'">
              <div v-if="snapshot.plan.hEx!==0" class="issue">{{ T('最低掠地高度非零','Nonzero minimum grazing altitude') }}</div>
              <template v-else>
                <label>{{ T('用户卫星','User') }}<select v-model="xmlUser" @change="xmlPath=''"><option value="">—</option>
                  <option v-for="u in selected.users" :key="u.id" :value="u.id">{{ u.name }} · {{ u.id }}</option></select></label>
                <label>{{ T('资源','Resource') }}<select v-model="xmlPath"><option value="">—</option>
                  <option v-for="p in userMap.get(xmlUser)?.paths" :key="p.resourceId" :value="p.resourceId">{{ label(resourceMap.get(p.resourceId)) }} · {{ p.resourceId }}</option></select></label>
                <div>TEST · {{ T('完整地球遮挡事件','Complete Earth occultations') }} {{ events.length }}</div>
                <label v-for="[k,n] of [['organization','originatingOrganization'],['user','user'],['site','siteRef'],['antenna','apertureRef']]" :key="k" title="SANA">
                  {{ n }}{{ k==='antenna'?'':' *' }}<input v-model.trim="identifiers[k]">
                </label>
              </template>
            </template>
          </template>
          <template v-else>
            <div class="tools">
              <label class="pick"><input type="file" hidden :disabled="busy" :accept="target?'.csv,.xlsx':reference?'.csv,.xlsx,.int,.xml':'.json'" @change="changeFile">{{ T('选择文件','Choose file') }}</label>
              <span class="file">{{ file?.name }}</span>
              <button v-if="mode==='json'" @click="safe(()=>save('json',writeSnapshot(plan,external,null),title))">{{ T('导出方案','Save plan') }}</button>
              <template v-else>
                <button v-for="f in ['xlsx','csv']" :key="f" @click="safe(()=>sample(f))">{{ f.toUpperCase() }} {{ T('模板','template') }}</button>
              </template>
            </div>
            <template v-if="archive">
              <div>{{ archive.plan.mode }} · {{ T('目标','Targets') }} {{ archive.plan.targetIds.length }} · {{ T('资源','Resources') }} {{ archive.plan.resourceIds.length }} · {{ T('结果','Results') }} {{ archive.snapshot?.users.length||0 }}</div>
              <details v-if="missing.length" class="issue" open><summary>{{ T('待映射','Unresolved') }} {{ missing.length }}</summary>
                <div v-for="item in missing" :key="item.type+item.id">{{ item.type }} · {{ item.id }}</div>
              </details>
            </template>
            <div v-if="needsEpoch" class="tools">
              <label>ScenarioEpoch <input v-model="epoch" :placeholder="epochDefault" @input="resetRows"></label>
              <button @click="epoch=epochDefault;safe(load)">{{ T('分析起始时刻','Analysis start') }}</button>
              <button @click="safe(load)">{{ T('映射','Map') }}</button>
            </div>
            <label v-if="sheets.length">{{ T('工作表','Sheet') }}
              <select v-model="sheet" @change="changeSheet"><option v-for="(s,i) in sheets" :key="s.name" :value="i">{{ s.name }}</option></select>
            </label>
            <div v-if="table.length" class="tools">
              <label v-for="k in target?['user']:Object.keys(headers)" :key="k">{{ keyNames[k] }}
                <select v-model="mapping[k]" @change="mapInput"><option :value="-1">—</option>
                  <option v-for="(h,i) in table[0].fields" :key="i" :value="i">{{ h }}</option></select>
              </label>
            </div>
            <div v-if="reference && external.length" class="tools">
              <select v-model="append"><option :value="true">{{ T('追加','Append') }}</option><option :value="false">{{ T('替换','Replace') }}</option></select>
              <button @click="done('external',[])">{{ T('清空外部窗口','Clear references') }} · {{ external.length }}</button>
            </div>
            <div v-if="ignored">{{ T('不支持的事件','Unsupported events') }} {{ ignored }}</div>
            <details v-if="errors.length" open class="issue"><summary>{{ T('错误行','Invalid rows') }} {{ errors.length }}</summary>
              <div v-for="err in errors" :key="err">{{ err }}</div>
            </details>
            <template v-if="groups.length">
              <div v-if="users.length>100 && (!target || unresolved)" class="tools">
                <input type="search" v-model="userSearch" :placeholder="T('用户卫星 / 编号','User / ID')" @input="userPage=0">
                <button :disabled="!userPage" @click="userPage--">‹</button>{{ userPage+1 }} / {{ Math.max(1,Math.ceil(matches.length/100)) }}
                <button :disabled="(userPage+1)*100>=matches.length" @click="userPage++">›</button>
              </div>
              <div class="tools">
                {{ T('记录','Rows') }} {{ count }} · {{ T('待映射','Unresolved') }} {{ unresolved }}
                <span v-if="target">{{ T('重复','Duplicates') }} {{ count-groups.length }} · {{ T('冲突','Conflicts') }} {{ conflicts }}</span>
                <template v-if="groups.length>10"><button :disabled="!page" @click="page--">‹</button>{{ page+1 }} / {{ Math.ceil(groups.length/10) }}<button :disabled="(page+1)*10>=groups.length" @click="page++">›</button></template>
              </div>
              <div v-for="(g,i) in visible" :key="i" class="maprow">
                <span :title="[g.externalUser,g.externalResource,g.original].join(' / ')">{{ [g.externalUser,g.externalResource,g.original].filter(Boolean).join(' / ')||'—' }} · {{ g.rows.length }}</span>
                <select v-model="g.userId" @change="g.resourceId=null">
                  <option value="">{{ T('用户卫星','User') }}</option>
                  <option v-if="g.userId && (target || !userOptions.some(u=>u.id===g.userId))" :value="g.userId">{{ userMap.get(g.userId)?.name }} · {{ g.userId }}</option>
                  <template v-if="!target || !g.userId">
                    <option v-for="u in userOptions" :key="u.id" :value="u.id" :disabled="!!u.conflict">{{ u.name }} · {{ u.id }}</option>
                  </template>
                </select>
                <template v-if="reference">
                  <select v-model="g.resourceId">
                    <option :value="null">{{ T('资源','Resource') }}</option>
                    <option v-if="g.kind!=='occultation'" value="">{{ T('联合','Union') }}</option>
                    <option v-for="p in userMap.get(g.userId)?.paths" :key="p.resourceId" :value="p.resourceId">{{ label(resourceMap.get(p.resourceId)) }} · {{ p.resourceId }}</option>
                  </select>
                  <input v-model="g.service" :title="T('业务','Service')">
                </template>
              </div>
            </template>
          </template>
          <div v-if="problem" class="issue">{{ problem }}</div>
        </main>
        <footer>
          <button :disabled="busy" @click="emit('close')">{{ T('取消','Cancel') }}</button>
          <button v-if="mode==='export'" class="primary" :disabled="busy || format==='CCSDS 902.2' && (snapshot.plan.hEx!==0 || !events.length || !identifiers.user || !identifiers.site || !identifiers.organization)" @click="safe(output)">{{ T('导出','Export') }}</button>
          <button v-else class="primary" :disabled="busy || !archive && (!count || !!unresolved)" @click="apply">{{ errors.length?T('导入有效行','Import valid rows'):T('导入','Import') }}</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.jx-back { position:fixed; inset:0; z-index:20000; display:grid; place-items:center; background:#07182766; -webkit-app-region:no-drag; }
.jx { width:min(720px,92vw); color:var(--text); background:var(--surface); font-size:var(--fs-2); border:1px solid var(--border-strong); border-radius:9px; box-shadow:0 12px 44px #0004; }
.jx :is(header,footer),.tools,.maprow,.jx label { display:flex; align-items:center; gap:7px; }
.jx header,.jx footer { padding:9px 14px; justify-content:space-between; border-bottom:1px solid var(--border); }
.jx footer { justify-content:flex-end; border-bottom:none; border-top:1px solid var(--border); }
.jx main { max-height:68vh; overflow:auto; display:grid; grid-template-columns:minmax(0,1fr); gap:10px; padding:15px; overflow-wrap:anywhere; }
.jx :is(select,button,input) { color:inherit; font:inherit; background:var(--field-bg); border:1px solid var(--field-border); border-radius:var(--r-ctl); min-height:var(--h-ctl); padding:2px 7px; min-width:0; box-sizing:border-box; }
.jx main>label { justify-content:space-between; }
.jx main>label :is(select,input) { width:60%; }
.jx button { cursor:pointer; }
.jx button:hover { background:var(--wash-hover); }
.jx button:disabled { opacity:.45; cursor:default; }
.jx button.primary { background:var(--accent); color:var(--on-accent,#fff); }
.tools { flex-wrap:wrap; }
.tools select { max-width:142px; }
.tools .pick { cursor:pointer; border:1px solid var(--field-border); border-radius:var(--r-ctl); padding:4px 7px; }
.tools .file { flex:1; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.maprow>* { flex:1; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.jx .issue { color:var(--warn); max-height:140px; overflow:auto; }
</style>
