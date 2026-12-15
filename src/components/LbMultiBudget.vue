<script setup>
import { ref, watch, onBeforeUnmount, toRaw, markRaw } from 'vue'
import WaterfallTable from '../linkbudget/WaterfallTable.vue'
import LbBudgetDetails from './LbBudgetDetails.vue'
import { createBudgetWaterfallLoader } from '../shared/budgetWaterfallLoader.js'

const props = defineProps({
  rows: { type: Array, required: true }, // { rowId, no, name, data, err }
  lang: { type: String, default: 'zh' },
  orbitType: { type: String, required: true },
  adaptive: { type: Boolean, default: false },
  showViz: { type: Boolean, default: false },
  canLocate: Boolean
})
const emit = defineEmits(['locate'])
const tz = defineModel('tz', { default: 'utc' })
const docs = ref([])
const loader = createBudgetWaterfallLoader((data, options) =>
  window.api.linkBudget.waterfall(JSON.parse(JSON.stringify({ results: data, ...options }))))
let prevKey = ''
watch(() => [props.rows, props.lang, props.adaptive, props.orbitType, props.showViz], () => {
  const rows = props.rows.map((row) => ({ ...row, data: toRaw(row.data) }))
  const nextKey = JSON.stringify([props.lang, props.adaptive, props.orbitType, props.showViz,
    rows.map(r => [r.rowId, r.no, r.name, r.err, r.txName, r.rxName])])
  if (nextKey === prevKey && rows.length === docs.value.length && rows.every((r, i) =>
    r.data === toRaw(docs.value[i]?.data) && r.geom === toRaw(docs.value[i]?.geom) &&
    r.effectiveInputs === toRaw(docs.value[i]?.effectiveInputs))) return
  prevKey = nextKey
  const views = new Map(docs.value.map(d => [d.rowId, d.view]))
  docs.value = rows.map((row) => ({ ...row, segments: [], loading: !!row.data,
    view: views.get(row.rowId) || { tab: 'common', query: '' } }))
  loader.update(rows, { lang: props.lang, orbitType: props.orbitType, adaptUnits: props.adaptive, detail: !props.showViz },
    (i, result) => { Object.assign(docs.value[i], result, { segments: result.segments ? markRaw(result.segments) : [] }) })
}, { immediate: true })
onBeforeUnmount(() => loader.dispose())
</script>

<template>
  <div class="lbx-multi-budget">
    <section v-for="doc in docs" :key="doc.rowId" class="lbx-budget-row">
      <div class="lbx-budget-hd"><b class="lbx-rr-no">#{{ doc.no }}</b><span data-i18n-skip>{{ doc.name }}</span></div>
      <div v-if="doc.err" class="lb-err">{{ doc.err }}</div>
      <div v-else-if="doc.loading" class="lb-placeholder">正在加载…</div>
      <div v-else-if="!doc.segments.length" class="lb-placeholder">该行尚未计算</div>
      <div v-else class="lbx-doc" :class="{ 'e2-doc': orbitType === 'E2E' }">
        <div class="lbx-doc-main"><WaterfallTable :segments="doc.segments" pick="cascade" :lang="lang" /></div>
        <div class="lbx-doc-ref">
          <WaterfallTable v-if="showViz && !doc.geom" :segments="doc.segments" pick="rest" :lang="lang" />
          <LbBudgetDetails v-else v-model:view="doc.view" :segments="doc.segments" :lang="lang" :orbit-type="orbitType"
            :chart-segments="showViz ? doc.segments : null" :geometry="doc.geom" v-model:tz="tz"
            :can-locate="canLocate" @locate="emit('locate', doc)" />
        </div>
      </div>
    </section>
  </div>
</template>
