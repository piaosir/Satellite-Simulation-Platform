<script setup>
import { computed, ref, watch, nextTick } from 'vue'
import Icon from './Icon.vue'
import ExcelGrid from './ExcelGrid.vue'
import { useGridSelect } from '../viz/grd/useGridSelect.js'
import { exportSheets, sheetModel } from '../shared/gridXlsx.js'
import { appAlert } from '../stores/alert.js'
import { columns, display, ordered, sections, tableRows } from '../viz/joint/viewTable.js'
import { span } from '../viz/joint/view.js'
const p = defineProps({
  snapshot:Object, view:Object, groups:Object, tzMode:[String,Number], comparisons:Array, t:Function, selected:Object, stale:Boolean
})
const emit = defineEmits(['pick','choose'])
const choices = computed(() => sections(p.view.tab,p.t))
const section = computed({
  get:() => choices.value.some(([k]) => k === p.view[p.view.tab+'Section']) ? p.view[p.view.tab+'Section'] : choices.value[0][0],
  set:value => { p.view[p.view.tab+'Section'] = value }
})
const page = ref(0), size = 60
const query = ref(''), popup = ref(false)
const activeOnly = ref(!['stats','compare'].includes(p.view.tab))
const available = computed(() => columns(section.value, p.snapshot.plan.mode === 'geometry', p.t, p.snapshot.resources))
const hidden = computed(() => p.view.hidden?.[section.value] || [])
function toggle(key) {
  const set = new Set(hidden.value)
  if (set.has(key)) set.delete(key)
  else if (cols.value.length > 1) set.add(key)
  p.view.hidden = { ...p.view.hidden, [section.value]:[...set] }
}
const cols = computed(() => available.value.filter(c => !hidden.value.includes(c.key)))
const format = (r,c) => display(r,c,p.tzMode)
const headTip = c => {
  if (section.value === 'candidates' && ['peakMs','minOff','minDir','maxDir','minRangeKm','maxRangeKm','startReason','endReason'].includes(c.key)) {
    return p.t('按对应的原始弧段取值','For the original untrimmed arc')
  }
  if (c.pct && c.key.toLowerCase().includes('ratio') && section.value !== 'summary') return p.t('分母为能够判断是否达到该覆盖重数的总时长','Denominator is known time for this multiplicity')
  if (c.time) return p.t('当前显示时区 · 导出 UTC','Current display time zone · UTC export')
  return c.label
}
const source = computed(() => {
  const users = activeOnly.value ? p.snapshot.users.filter(u => u.id === p.view.userId) : p.snapshot.users
  return tableRows(section.value, users, p.groups, p.comparisons, p.t)
})
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  const min = p.view.tab === 'overlaps' ? Math.max(0, Number(p.view.minOverlapSec) || 0) : 0
  return source.value.filter(r => (!min || r.seconds >= min) && (!q || available.value.some(c => format(r,c).toLowerCase().includes(q))))
})
const sorted = computed(() => ordered(filtered.value,grid.sort.value,cols.value))
const pages = computed(() => Math.max(1,Math.ceil(filtered.value.length / size)))
const pageRows = computed(() => sorted.value.slice(page.value * size, (page.value+1) * size))
const grid = useGridSelect({ gridId:'joint-' + p.view.tab, readOnly:true, rows:() => pageRows.value, cols:() => cols.value, cellText:format, sortValue:(r,c) => r[c.key] })
watch([filtered,grid.sort], () => { page.value = 0 })
watch(section, () => { grid.clearSort(); popup.value = false; query.value = '' })
watch(pageRows, () => {
  grid.sel.value = { ar:-1, ac:-1, ri:-1, ci:-1 }
  nextTick(() => { if (grid.bodyEl.value) grid.bodyEl.value.scrollTop = 0 })
})
function activate(row, focus) {
  if (!row) return
  if (span(row) > 0) emit('pick',row,focus)
  else {
    emit('choose',row.userId,row.resourceId)
    if (focus) p.view.tab = 'timeline'
  }
}
function selectRow(e,focus) {
  const tr = e.target.closest('tbody tr')
  if (tr) activate(grid.rows.value[tr.sectionRowIndex],focus)
}
const rowClass = row => {
  const s = p.selected
  return row.userId === p.view.userId && (!row.startMs || (s && s.startMs === row.startMs && s.endMs === row.endMs &&
    (s.resourceId || '') === (row.resourceId || ''))) ? 'jr-active' : ''
}
const filteredIds = () => Array.from(new Set(filtered.value.map(r => r.userId)))
defineExpose({filteredIds})
async function save() {
  try {
    const title = choices.value.find(([k]) => k === section.value)[1]
    const sheet = sheetModel({ name:title, cols:grid.visCols.value, rows:sorted.value, value:(row,col) => {
      const x = row[col.key]
      if (x == null) return null
      if (col.time) return new Date(Math.round(x)).toISOString()
      if (col.pct) return 100*x
      return x
    } })
    const r = await exportSheets({ defaultName:p.t('联合分析','Joint coverage') + '_' + title + '.xlsx', title:p.t('导出筛选表','Export filtered table'), sheets:[sheet] })
    if (r?.error) appAlert(r.error)
  } catch (e) { appAlert(e.message) }
}
</script>

<template>
  <div class="jr-bar jr-gridbar">
    <select v-if="choices.length > 4" v-model="section" class="ci"><option v-for="[k,label] in choices" :key="k" :value="k">{{ label }}</option></select>
    <div v-else class="seg">
      <button v-for="[k,label] in choices" :key="k" class="sg" :class="{on:section===k}" @click="section=k">{{ label }}</button>
    </div>
    <label class="jr-ck"><input type="checkbox" v-model="activeOnly">{{ t('当前用户卫星','Current user') }}</label>
    <label v-if="view.tab==='overlaps'">{{ t('最短重叠时长','Min. overlap') }} <input type="number" class="ci jr-num" step=".1" min="0" v-model.lazy.number="view.minOverlapSec"> s</label>
    <input v-model="query" class="ci jr-query" type="search" :placeholder="t('筛选','Filter')">
    <button class="btn" :class="{on:popup}" @click="popup=!popup"><Icon name="table" :size="13" />{{ t('显示列','Columns') }}</button>
    <button class="ibtn" :title="t('复制选区（含表头）','Copy selection with headers')" :disabled="grid.sel.value.ri<0" @click="grid.copySel(true)"><Icon name="copy" :size="13" /></button>
    <button class="btn" :title="t('导出筛选结果 · 所有页','Export filtered rows on all pages')" :disabled="stale || !filtered.length" @click="save">XLSX</button>
    <span class="jr-space"></span>
    <span>{{ filtered.length }} / {{ source.length }}</span>
    <template v-if="pages>1">
      <button class="ibtn" :disabled="!page" @click="page--"><Icon name="chevron-left" :size="13" /></button>
      {{ page+1 }} / {{ pages }}
      <button class="ibtn" :disabled="page+1>=pages" @click="page++"><Icon name="chevron-right" :size="13" /></button>
    </template>
  </div>
  <div class="jr-grid" @click="selectRow($event,false)" @dblclick="selectRow($event,true)">
    <ExcelGrid :grid="grid" :cols="cols" :text="format" :row-class="rowClass" :cell-tip="format" :head-tip="headTip" :empty-text="t('暂无数据。','No data.')">
      <template #cell="{row,col}">
        <i v-if="col.key==='relay' && row.color" class="jr-swatch" :style="{background:row.color}"></i>
        <button v-if="col.key==='user' && span(row)>0" class="ibtn jr-locate" :title="t('定位并放大','Locate and zoom')" @mousedown.stop @click.stop="activate(row,true)"><Icon name="zoom-in" :size="12" /></button>
        {{ format(row,col) }}
      </template>
    </ExcelGrid>
    <div v-if="popup" class="jr-fields" @click.stop>
      <label v-for="c in available" :key="c.key" class="jr-ck"><input type="checkbox" :checked="!hidden.includes(c.key)" :disabled="cols.length===1 && cols[0].key===c.key" @change="toggle(c.key)">{{ c.label }}</label>
    </div>
  </div>
</template>

<style scoped>
.jr-grid { flex:1; min-height:0; position:relative; overflow:hidden; }
.jr-grid :deep(.eg-scroll) { height:100%; }
.jr-grid :deep(.jr-active > td) { box-shadow:inset 0 -1px var(--accent-ui); }
.jr-fields { position:absolute; z-index:40; inset:0 0 auto; padding:7px 10px; max-height:100%; overflow:auto; background:var(--surface); display:flex; flex-wrap:wrap; gap:7px 16px; border-bottom:1px solid var(--border); box-sizing:border-box; }
.jr-ck { display:inline-flex; align-items:center; gap:5px; cursor:pointer; }
.jr-gridbar > select { flex:none; width:125px; }
.jr-gridbar .jr-num { flex:none; width:62px; }
.jr-gridbar .jr-query { flex:none; width:clamp(80px,11vw,165px); }
.jr-swatch { display:inline-block; width:7px; height:9px; margin-right:4px; }
.jr-locate { width:16px; height:16px; margin-right:4px; vertical-align:middle; }
</style>
