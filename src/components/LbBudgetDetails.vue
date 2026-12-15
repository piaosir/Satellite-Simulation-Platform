<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { budgetIndex, budgetLayout, searchBudget, searchRows } from '../shared/lbBudgetDetails.js'
import { ngsoGeometryDetails } from '../ngso/geometryDetails.js'
import { regenGeometryDetails } from '../regen/geometryDetails.js'
import WaterfallTable from '../ngso/WaterfallTable.vue'
import LbDetailTable from './LbDetailTable.vue'
import LbAccessWindows from './LbAccessWindows.vue'
import Icon from './Icon.vue'
import TzPicker from './TzPicker.vue'

const props = defineProps({
  segments: Array, lang: String, orbitType: String, geometry: Object, canLocate: Boolean, chartSegments: Array
})
const emit = defineEmits(['locate'])
const tz = defineModel('tz', { default: 'utc' })
// 单选由窗口保留查找状态，多选每行各有一份。
const view = defineModel('view', { default: () => ({ tab: 'common', query: '' }) })
const en = computed(() => props.lang === 'en')
const orbit = computed(() => {
  if (!props.geometry) return []
  if (props.orbitType === 'REGEN') return regenGeometryDetails(props.geometry, props.lang, tz.value)
  return ngsoGeometryDetails(props.geometry, props.lang, tz.value)
})
const model = computed(() => budgetLayout(props.segments, props.lang, props.orbitType, orbit.value))
const isChain = computed(() => model.value.type === 'chain')
const index = computed(() => budgetIndex(props.segments, props.lang, orbit.value))
const tabs = computed(() => props.chartSegments
  ? model.value.tabs.filter(t => t.id === 'common' || t.id === 'orbit') : model.value.tabs)
const searching = computed(() => !!view.value.query.trim())
const matches = computed(() => searchRows(searchBudget(index.value, view.value.query), props.lang))
const directional = computed(() => matches.value.some(hit => hit.directional))
const withValue = computed(() => !directional.value || matches.value.some(hit => !hit.directional))
const root = ref(null), input = ref(null)
const placeholder = computed(() => en.value ? 'Find parameter' : '查找参数')
const tab = computed(() => tabs.value.some(t => t.id === view.value.tab) ? view.value.tab : 'common')
watch(model, m => {
  if (props.segments.length && !m.tabs.some(t => t.id === view.value.tab)) view.value = { ...view.value, tab: 'common' }
})

let savedScroll = null
function rememberScroll() {
  if (savedScroll) return
  const el = root.value?.closest('.lbx-flow') || document.scrollingElement
  savedScroll = { el, top: el.scrollTop }
}
function setQuery(query) {
  if (query.trim() && !searching.value) rememberScroll()
  view.value = { ...view.value, query }
  if (!query.trim() && savedScroll) {
    const { el, top } = savedScroll
    savedScroll = null
    nextTick(() => { if (el.isConnected) el.scrollTop = top })
  }
}
function select(id) {
  savedScroll = null
  view.value = { query: '', tab: id }
}
function shortcut(e) {
  if (e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey) return
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
    if (!input.value || e.target !== input.value && e.target.closest('input,textarea,[contenteditable=true]')) return
    e.preventDefault()
    e.stopPropagation()
    rememberScroll()
    input.value.focus({ preventScroll: true })
    input.value.select()
    input.value.scrollIntoView({ block: 'nearest' })
  } else if ((searching.value || savedScroll) && e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    setQuery('')
  }
}
// 快捷键只在本条预算内冒泡。级联区没有可聚焦控件，鼠标点击后让本条预算获得焦点。
let doc
function focusDoc(e) {
  if (!e.target.closest('.finder,button,input,select,textarea,a,[tabindex]:not(.lbx-doc),[contenteditable=true]')) doc.focus({ preventScroll: true })
}
onMounted(() => {
  doc = root.value.closest('.lbx-doc') || root.value
  doc.tabIndex = -1
  doc.addEventListener('keydown', shortcut)
  doc.addEventListener('click', focusDoc)
})
onBeforeUnmount(() => {
  doc?.removeEventListener('keydown', shortcut)
  doc?.removeEventListener('click', focusDoc)
  doc?.removeAttribute('tabindex')
})
</script>

<template>
  <div ref="root" class="details" :class="{ english: en, chain: isChain }" data-i18n-skip>
    <template v-if="segments.length">
      <div v-if="!chartSegments" class="blocks">
        <LbDetailTable v-for="(b, i) in model.head" :key="i" :block="b" compact />
      </div>
      <nav>
        <button v-for="t in tabs" :key="t.id" type="button"
          :aria-pressed="!searching && t.id === tab" @click="select(t.id)">{{ t.label }}</button>
        <div class="finder" @click="input?.focus({ preventScroll: true })">
          <Icon name="search" :size="13" />
          <input ref="input" type="search" :placeholder="placeholder" :aria-label="placeholder" :value="view.query"
            @input="setQuery($event.target.value)" />
          <button v-if="view.query" type="button" class="clear" :aria-label="en ? 'Clear search' : '清空查找'"
            @mousedown.prevent @click="setQuery('')">×</button>
          <span v-else>Ctrl+F</span>
        </div>
      </nav>
      <section v-if="searching" class="matches">
        <header><b>{{ view.query }}</b><span>{{ matches.length }} {{ en ? 'results' : '项' }}</span></header>
        <div v-if="matches.length" class="results" :class="{ directional, bilateral: !withValue }">
          <div class="result headings">
            <span>{{ en ? 'Parameter' : '字段' }}</span><span>{{ en ? 'Source' : '来源' }}</span>
            <template v-if="directional">
              <span>{{ en ? 'Uplink' : '上行' }}</span><span>{{ en ? 'Downlink' : '下行' }}</span>
            </template>
            <span v-if="withValue">{{ en ? 'Value' : '数值' }}</span><span>{{ en ? 'Unit' : '单位' }}</span>
          </div>
          <div v-for="(hit, i) in matches" :key="i" class="result" :data-field="hit.id">
            <span>{{ hit.label }}</span><span class="source" :title="hit.source">{{ hit.location }}</span>
            <template v-if="hit.directional">
              <b v-for="(v, j) in hit.values" :key="j" :class="{ bad: v.bad }" :title="v.title">
                <span class="leg">{{ v.head }}</span> {{ v.text }}
              </b>
              <span v-if="withValue"></span><span>{{ hit.unit }}</span>
            </template>
            <template v-else-if="hit.values.length === 1">
              <b class="single" :class="{ bad: hit.values[0].bad }" :title="hit.values[0].title">{{ hit.values[0].text }}</b>
              <span>{{ hit.unit }}</span>
            </template>
            <div v-else class="values">
              <template v-for="(v, j) in hit.values" :key="j">
                <span v-if="!v.empty" :title="v.title">
                  {{ v.head }} <b :class="{ bad: v.bad }">{{ v.text }}</b> {{ v.unit }}
                </span>
              </template>
            </div>
          </div>
        </div>
      </section>
      <WaterfallTable v-else-if="tab === 'common' && chartSegments" :segments="chartSegments" pick="rest" :lang="lang" />
      <div v-else-if="tab === 'common'" class="blocks">
        <LbDetailTable v-for="(b, i) in model.common" :key="i" :block="b" compact />
      </div>
      <div v-else class="blocks">
        <div v-for="(group, i) in model.pages[tab]" :key="i" class="group">
          <LbDetailTable v-for="(b, j) in group" :key="j" :block="b" :compact="isChain || tab === 'orbit'">
            <div v-if="b.id === 'orbitAccess'" class="orbit-actions">
              <button v-if="canLocate && b.locate" type="button" class="lb-mini"
                :title="en ? 'Focus the satellite at t* and mark the search interval' : '聚焦 t* 时刻的卫星并标记搜索时窗'"
                @click="emit('locate')"><Icon name="locate-fixed" :size="12" />{{ en ? 'Locate in main window' : '在主窗口定位' }}</button>
              <TzPicker v-if="b.tzLabel" v-model="tz" :ms="b.refMs" align="right" class="lb-mini">{{ b.tzLabel }}</TzPicker>
            </div>
          </LbDetailTable>
        </div>
        <LbAccessWindows v-if="tab === 'orbit' && orbitType === 'REGEN'" :geometry="geometry" :tz="tz" :lang="lang" />
      </div>
    </template>
  </div>
</template>

<style scoped>
.details { container: details / inline-size; color: var(--text); font-variant-numeric: tabular-nums; user-select: text; }
.blocks { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.08em 2.4em; align-items: start; }
.group { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1em; min-width: 0; }
.group:only-child { grid-column: 1/-1; }
.orbit-actions { display: flex; flex-wrap: wrap; margin-left: auto; gap: .45em; align-items: center; }
.orbit-actions .lb-mini { font-size: .95em; }
nav { display: flex; flex-wrap: wrap; align-items: center; gap: .2em 1.8em; margin: .55em 0; border-bottom: 1px solid var(--lb-rule); }
nav button {
  color: var(--text-muted); line-height: 1.5; padding: .25em 0; font-weight: 400; border: 0;
  background: none; border-bottom: 2px solid transparent; border-radius: 0; box-shadow: none; cursor: pointer;
}
nav button:hover, nav button[aria-pressed=true] { color: var(--accent-ui); }
nav button[aria-pressed=true] { border-color: currentColor; font-weight: 700; }
.finder {
  display: flex; align-items: center; margin: .25em 0 .35em auto; gap: .4em; padding: 0 .55em;
  border: 1px solid var(--border-strong, var(--lb-rule)); border-radius: var(--r-ctl);
  width: 14em; max-width: 100%; color: var(--text-faint); background: var(--field-bg);
}
.finder:focus-within { border-color: var(--accent-ui); color: var(--accent-ui); }
.finder span { font-size: calc(var(--lb-fs) - 1px); white-space: nowrap; }
.finder .clear { padding: 0; border: 0; width: 1.4em; color: var(--accent-ui); }
.finder input::-webkit-search-cancel-button { display: none; }
.finder input[type=search] {
  flex: 1; min-width: 0; width: 0; font-size: inherit; height: 1.8em; padding: 0;
  border: none; background: none; color: var(--text); box-shadow: none; outline: none;
}
.matches { border-bottom: 2px solid var(--lb-rule-strong); overflow-wrap: anywhere; color: var(--text-muted); }
header { display: flex; justify-content: space-between; gap: 1em; padding: 2px 1px 3px; border-bottom: 2px solid var(--lb-rule-strong); }
header b { color: var(--text); font-size: calc(var(--lb-fs) + 1px); }
header span { flex-shrink: 0; }
.results { display: grid; text-align: left; grid-template-columns: 1fr 1fr minmax(8em, 1.2fr) 5em; column-gap: 1em; }
.directional { grid-template-columns: 1.2fr 1fr repeat(3, 6.4em) 5em; }
.bilateral { grid-template-columns: 1.2fr 1fr repeat(2, 6.4em) 5em; }
.result { display: grid; grid-column: 1/-1; grid-template-columns: subgrid; align-items: baseline; line-height: 1.5; padding: 1px; }
.result.headings { border-bottom: 1px solid var(--lb-rule); font-weight: 600; }
.single { grid-column: -3; }
.leg { display: none; }
.result:hover { background: var(--surface); }
.source { color: var(--text-faint); }
.values { grid-column: 3/-1; display: flex; gap: 0 1.25em; flex-wrap: wrap; }
.result b { color: var(--text); font-weight: 400; }
.result .bad { color: var(--danger); font-weight: 700; }
@container details (max-width: 104em) {
  .chain .blocks:has(.many) { grid-template-columns: minmax(0, 1fr); }
}
@container details (max-width: 61em) {
  .blocks { grid-template-columns: minmax(0, 1fr); }
  nav { column-gap: 1em; }
}
@container details (max-width: 42em) {
  .results { display: block; }
  .result.headings { display: none; }
  .result { display: flex; flex-wrap: wrap; gap: 0 .75em; border-bottom: 1px solid var(--lb-rule-soft); }
  .leg { display: inline; color: var(--text-muted); }
}
</style>
