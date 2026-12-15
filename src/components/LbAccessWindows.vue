<script setup>
import { computed } from 'vue'
import { instant } from '../ngso/geometryDetails.js'
import { tzTag } from '../shared/tz.js'

const props = defineProps({ geometry: Object, lang: String, tz: [String, Number] })
const isl = computed(() => !!props.geometry.islGeo)
const entries = computed(() => (isl.value ? props.geometry.islGeo.visibility : props.geometry.access)?.windows || [])
const en = computed(() => props.lang === 'en')
const zone = ms => props.tz === 'utc' ? 'UTCG' : tzTag(props.tz, ms)
// 跨越夏令时边界时逐个标时区，避免一次回拨产生两个同名的时间点。
const zoneHeader = computed(() => {
  const offsets = new Set()
  for (const w of entries.value) {
    for (const ms of [Date.parse(w.startISO), Date.parse(w.endISO)]) {
      if (Number.isFinite(ms)) offsets.add(zone(ms))
    }
    if (offsets.size > 1) return ''
  }
  return offsets.size ? ' (' + [...offsets][0] + ')' : ''
})
function time(iso) {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return '—'
  return instant(ms, props.tz) + (zoneHeader.value ? '' : ' ' + zone(ms))
}
const fmt = n => Number.isFinite(n) ? n.toFixed(2) : '—'
</script>

<template>
  <section v-if="entries.length" class="windows">
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>{{ en ? 'Start' : '开始' }}{{ zoneHeader }}</th>
          <th>{{ en ? 'End' : '结束' }}{{ zoneHeader }}</th>
          <th>{{ en ? 'Duration' : '时长' }} (min)</th>
          <th>{{ isl ? (en ? 'Max. range (km)' : '最大距离 (km)') : (en ? 'Peak elevation (°)' : '峰值仰角 (°)') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(w, i) in entries" :key="i">
          <th scope="row">{{ i + 1 }}</th>
          <td :title="w.startISO">{{ time(w.startISO) }}</td>
          <td :title="w.endISO">{{ time(w.endISO) }}</td>
          <td :class="{ clipped: w.clipped }" :title="w.clipped ? (en ? 'Clipped window' : '窗口已截断') : ''">{{ fmt(w.durationMin) }}</td>
          <td>{{ fmt(isl ? w.maxRangeKm : w.peakElevDeg) }}</td>
        </tr>
      </tbody>
    </table>
  </section>
</template>

<style scoped>
.windows { grid-column: 1/-1; max-height: 23em; overflow: auto; border-bottom: 2px solid var(--lb-rule-strong); }
table { width: 100%; border-spacing: 0; font: inherit; text-align: left; line-height: 1.5; white-space: nowrap; }
td, th { padding: 1px .8em 1px 1px; text-align: left; }
thead th { position: sticky; top: 0; background: var(--bg); border-bottom: 2px solid var(--lb-rule-strong); }
tbody th { font-weight: 400; color: var(--text-muted); }
tbody tr:hover { background: var(--surface); }
.clipped { color: var(--warn); }
</style>
