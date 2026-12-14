<script setup>
import { ref, computed, watch } from 'vue'
import { byLang as T } from '../shared/i18n/lang.js'
import Icon from './Icon.vue'
const props=defineProps({rows:Array,groups:Array,ids:Array,beam:Boolean,relay:Boolean})
const emit=defineEmits(['update:ids'])
const query=ref(''),group=ref(''),page=ref(0),only=ref(false)
const size=40
const pending=ref(null)
const selected=computed(()=>new Set(pending.value || props.ids))
watch(()=>props.ids,()=>{pending.value=null},{flush:'sync'})
const subset=computed(()=>props.groups.find(g=>g.key===group.value))
const filtered=computed(()=>{
  const q=query.value.trim().toLowerCase()
  return props.rows.filter(o=>(!only.value || selected.value.has(o.id))
    && (!subset.value || subset.value.ids.has(o.id))
    && (!q || [o.name,o.relayName,o.antenna,o.beam,o.noradId,o.id,o.group].join(' ').toLowerCase().includes(q)))
})
const pages=computed(()=>Math.max(1,Math.ceil(filtered.value.length/size)))
watch([query,group,only],()=>page.value=0)
watch(pages,n=>page.value=Math.min(page.value,n-1))
const rows=computed(()=>filtered.value.slice(page.value*size,(page.value+1)*size))
function change(list,on) {
  const ids=new Set(selected.value)
  for (const o of list) on ? ids.add(o.id) : ids.delete(o.id)
  pending.value=[...ids]
  emit('update:ids',pending.value)
}
const branch=(o,ant)=>filtered.value.filter(r=>ant ? r.key===o.key : r.relayId===o.relayId)
function toggleBranch(o,ant) {
  const list=branch(o,ant)
  change(list,!list.every(r=>selected.value.has(r.id)))
}
</script>
<template>
  <div class="jp">
    <div class="line">
      <input type="search" v-model="query" :placeholder="T('名称 / 编号','Name / ID')" />
      <select v-model="group"><option value="">{{ T('全部分组','All groups') }}</option>
        <option v-for="g in groups" :value="g.key" :key="g.key">{{ g.label }} · {{ g.ids.size }}</option>
      </select>
    </div>
    <div class="line">
      <button @click="change(filtered,true)">{{ T('全选','All') }}</button>
      <button @click="emit('update:ids',[])">{{ T('清空','Clear') }}</button>
      <button :class="{on:only}" @click="only=!only">{{ T('已选','Selected') }} {{ ids.length }}</button>
      <span>{{ filtered.length }}</span>
      <template v-if="pages>1"><button :disabled="!page" @click="page--">‹</button>{{ page+1 }}/{{ pages }}<button :disabled="page+1>=pages" @click="page++">›</button></template>
    </div>
    <div class="list" :key="page">
      <template v-for="(o,i) in rows" :key="o.id">
        <button v-if="beam && rows[i-1]?.relayId!==o.relayId" class="branch" @click="toggleBranch(o,false)"><Icon name="satellite" :size="13" />{{ o.relayName }}</button>
        <button v-if="beam && rows[i-1]?.key!==o.key" class="branch ant" @click="toggleBranch(o,true)">↳ {{ o.antenna }} · {{ o.pol }}</button>
        <label :class="{beam,invalid:o.unresolved || o.conflict || (beam && !o.pattern)}" :title="o.id+' · '+(o.source || '')">
          <input type="checkbox" :value="o.id" :checked="selected.has(o.id)" @change="change([o],$event.target.checked)">
          <i v-if="relay" :style="{background:o.color}"></i>
          <b data-i18n-skip>{{ o.beam || o.relayName || o.name }}</b>
          <small data-i18n-skip>{{ o.unresolved ? T('未解析','Missing') : o.conflict ? T('标识冲突','Conflict') : beam ? (o.pattern ? '#'+o.seq : T('缺少方向图','Missing pattern')) : o.noradId || o.relay?.noradId || o.id }}</small>
        </label>
      </template>
      <div v-if="!rows.length">{{ T('暂无匹配项。','No objects.') }}</div>
    </div>
  </div>
</template>
<style scoped>
.jp { display:grid;gap:4px;min-width:0 }
.line,label,.branch { display:flex;align-items:center;gap:5px;min-width:0 }
.line>span { flex:1;text-align:right;color:var(--text-muted) }
.line>input,.line>select { flex:1;width:0 }
button { color:var(--text-muted);background:none;border:none;cursor:pointer;padding:2px 3px;font:inherit;font-size:var(--fs-2) }
button:disabled {opacity:.4}
button.on,button:hover {color:var(--accent-ui)}
.list { overflow:auto;max-height:145px;padding:2px 5px;background:var(--surface-2);border-radius:4px }
label,.branch { height:23px;cursor:pointer;font-size:var(--fs-2) }
.branch {color:var(--text);font-weight:600}
.ant {margin-left:10px;font-weight:400}
.beam {padding-left:24px}
label:hover {background:var(--accent-ui-wash)}
i {height:8px;width:8px;border-radius:50%}
b,small {overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:400}
small {margin-left:auto;color:var(--text-muted);max-width:48%;font-size:var(--fs-1)}
.invalid small {color:var(--danger)}
</style>
