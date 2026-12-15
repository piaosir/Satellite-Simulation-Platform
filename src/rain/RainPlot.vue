<script setup>
// 单站各图组共用一次传播扫描。换图组、筛选曲线和固定读数均不触发 IPC。
import { ref, shallowRef, reactive, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import AppDialog from '../components/AppDialog.vue'
import Icon from '../components/Icon.vue'
import { curLang } from '../shared/i18n/lang.js'
import { seriesColor } from '../shared/lbPlotTheme.js'
import fields from './resultFields.json'
import { AXES, scanRange, position, closestPoint, sweepOptions } from './plotScale.js'
import { plotGroups, plotFields, reading, summarize, sweepCsv } from './plotSeries.js'
import { drawPlot, LEFT, RIGHT, TOP, BOTTOM } from './plotCanvas.js'

const props = defineProps({
  params: { type: Object, default: null },
  result: { type: Object, default: null },
  station: { type: String, default: '' }
})
const emit = defineEmits(['exported'])
const api = globalThis.window?.api?.rainAttenuation
const exportFile = globalThis.window?.api?.exportFile
const locale = ref(curLang())
const L = (zh, en) => locale.value === 'en' ? en : zh
const expanded = ref(false)
const table = ref(false)
const down = computed(() => props.result?.direction === 'down')
const ngso = computed(() => !!props.params?.ngsoStat)
const axis = ref('availability')
const fixedElevation = computed(() => ngso.value && axis.value === 'elevation')
const statistical = computed(() => ngso.value && !fixedElevation.value)
const axisLabels = computed(() => ({
  availability: ngso.value ? L('可见期可用度', 'Availability while visible') : L('年可用度', 'Annual availability'),
  frequency: L('频率', 'Frequency'), rainRate: L('降雨率 R₀.₀₁', 'Rain rate R₀.₀₁'),
  elevation: ngso.value ? L('单路径仰角', 'Path elevation') : L('仰角', 'Elevation')
}))
const ranges = reactive(Object.fromEntries(Object.entries(AXES).map(([k, v]) => [k, { min: v.min, max: v.max }])))
const range = computed(() => ranges[axis.value])
const xr = computed(() => scanRange(axis.value, range.value.min, range.value.max))
const xField = computed(() => {
  const title = axisLabels.value[axis.value]
  const label = ngso.value && axis.value === 'availability' ? L('可见期可用度', 'Visible availability') : title
  // 框选也沿用读数精度，细小区间要能区分相邻采样点。
  const span = xr.value ? xr.value.max - xr.value.min : 1
  const digits = Math.max(axis.value === 'availability' ? 8 : 6, Math.min(14, 3 - Math.floor(Math.log10(span))))
  return { ...AXES[axis.value], axis: true, label, title, digits }
})
const axisTitle = computed(() => xField.value.label + ' (' + xField.value.unit + ')')
const currentX = computed(() => props.result?.[xField.value.key] ?? props.params?.[xField.value.key])
function resetRange() {
  const { min, max } = xField.value
  Object.assign(range.value, { min, max })
}

const groupKey = ref('overview')
const groups = computed(() => plotGroups(down.value, L))
const group = computed(() => groups.value.find(g => g.key === groupKey.value) || groups.value[0])
const metrics = computed(() => plotFields(fields, L, statistical.value))
const visibleTargets = computed(() => group.value.keys.map(key => [key, metrics.value[key]]))
const hidden = ref([])
const highlight = ref(null)
const palette = shallowRef([0, 1, 2].map(seriesColor))
const series = computed(() => visibleTargets.value.map(([, field], slot) => ({ ...field, slot, color: palette.value[slot] })))
const lines = computed(() => series.value.filter(line => !hidden.value.includes(line.key)))
watch(down, () => {
  groupKey.value = group.value.key
  hidden.value = []
})
watch(groupKey, () => { hidden.value = []; highlight.value = null })
function toggleLine(key) {
  if (hidden.value.includes(key)) hidden.value = hidden.value.filter(k => k !== key)
  else if (lines.value.length > 1) hidden.value.push(key)
  else hidden.value = []
}

const points = shallowRef([])
const loading = ref(false)
const error = ref('')
const expErr = ref('')
const hover = shallowRef(null)
const pinned = shallowRef(null)
const probe = computed(() => pinned.value || hover.value)
const drag = shallowRef(null)
const selection = shallowRef(null)
const canvas = ref(null)
const wrap = ref(null)
const grid = ref(null)
const hasData = computed(() => points.value.some(p => lines.value.some(l => Number.isFinite(p.values[l.key]))))
const stationPoint = computed(() => {
  const x = currentX.value
  if (!Number.isFinite(x)) return null
  // NGSO §8 的边缘分位数不能当作单条路径上的实测点。仰角扫描在等效仰角重算该路径。
  if (fixedElevation.value) return points.value.find(p => p.x === x) || null
  const r = props.result
  return { x, values: { ...r, clearSky: r?.propagation?.clearSky } }
})
const summary = computed(() => {
  const rows = [xField.value, ...series.value]
  if (axis.value === 'availability') {
    rows.push(metrics.value.unavailPct, metrics.value.downtimeYear,
      statistical.value ? metrics.value.annualAvailability : metrics.value.worstMonthAvail)
  } else if (statistical.value) rows.push(metrics.value.elevation)
  return summarize(points.value, rows, stationPoint.value, probe.value)
})
function extremeTitle(x) {
  return Number.isFinite(x) ? axisTitle.value + ' = ' + reading(xField.value, x) : ''
}
const tailTitle = computed(() => L('虚线为雨衰外推估算', 'Dashed lines show extrapolated rain attenuation'))
const plotTitle = computed(() => [props.station, ngso.value ? 'NGSO' : 'GEO',
  down.value ? L('下行', 'Downlink') : L('上行', 'Uplink'), group.value.label].filter(Boolean).join(' · '))

let timer, revision = 0
function scheduleSweep() {
  const id = ++revision
  clearTimeout(timer)
  points.value = []
  pinned.value = hover.value = selection.value = drag.value = null
  expErr.value = error.value = ''
  if (grid.value) grid.value.scrollTop = 0
  loading.value = !!(xr.value && api && props.params)
  if (loading.value) timer = setTimeout(() => runSweep(id), 160)
}

async function runSweep(id) {
  try {
    const options = sweepOptions(xr.value, currentX.value, statistical.value)
    const res = await api.sweep(props.params, axis.value, options)
    if (id !== revision || res?.canceled) return
    if (res?.error) throw new Error(res.message)
    points.value = res?.points || []
  } catch (e) {
    if (id === revision) error.value = e.message || L('扫描失败', 'Sweep failed')
  } finally {
    if (id === revision) loading.value = false
  }
}
watch([() => props.params, axis, xr], scheduleSweep)

function drawModel(paper) {
  const marker = paper ? pinned.value : probe.value
  const legendPoint = marker || stationPoint.value
  const readout = legendPoint ? axisTitle.value + ' = ' + reading(xField.value, legendPoint.x) : ''
  return {
    points: points.value, range: xr.value, lines: lines.value, unit: series.value[0].unit,
    axisTitle: axisTitle.value, title: [plotTitle.value, readout].filter(Boolean).join('   ·   '),
    stationPoint: stationPoint.value, probe: marker, selection: paper ? null : selection.value,
    highlight: paper ? null : highlight.value
  }
}
function draw() {
  const cv = canvas.value
  if (!cv || table.value || !cv.clientWidth || !cv.clientHeight) return
  const w = cv.clientWidth, h = cv.clientHeight, dpr = window.devicePixelRatio || 1
  if (cv.width !== Math.round(w * dpr)) cv.width = Math.round(w * dpr)
  if (cv.height !== Math.round(h * dpr)) cv.height = Math.round(h * dpr)
  const ctx = cv.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  drawPlot(ctx, w, h, drawModel(false))
}
let ro, observer
watch(wrap, (el, prev) => {
  if (prev) ro?.unobserve(prev)
  if (el) ro?.observe(el)
  draw()
}, { flush: 'post' })
watch([points, lines, probe, selection, table, axisTitle, highlight], draw, { flush: 'post' })
onMounted(() => {
  ro = new ResizeObserver(draw)
  ro.observe(wrap.value)
  observer = new MutationObserver(() => { locale.value = curLang(); palette.value = [0, 1, 2].map(seriesColor) })
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-skin', 'lang', 'style'] })
  window.addEventListener('resize', draw)
  scheduleSweep()
})
onBeforeUnmount(() => {
  ++revision; clearTimeout(timer)
  ro?.disconnect(); observer?.disconnect()
  window.removeEventListener('resize', draw)
})

function sample(e, clamp = false) {
  if (!xr.value || !points.value.length) return null
  const rect = canvas.value.getBoundingClientRect()
  const t = (e.clientX - rect.left - LEFT) / (rect.width - LEFT - RIGHT)
  if (!clamp && (t < 0 || t > 1 || e.clientY < rect.top + TOP || e.clientY > rect.bottom - BOTTOM)) return null
  return closestPoint(points.value, Math.min(1, Math.max(0, t)), xr.value)
}
function startDrag(e) {
  if (e.button !== 0 || !e.isPrimary) return
  const p = sample(e)
  if (!p) return
  canvas.value.setPointerCapture(e.pointerId)
  drag.value = { p, x: e.clientX }
}
function move(e) {
  if (drag.value) {
    const p = sample(e, true)
    selection.value = p && Math.abs(e.clientX - drag.value.x) >= 6 ? [drag.value.p, p] : null
  } else if (!pinned.value) hover.value = sample(e)
}
function pin(p) {
  pinned.value = pinned.value === p ? null : p
  hover.value = null
}
function endDrag(e) {
  if (!drag.value) return
  move(e)
  const pair = selection.value
  if (pair && pair[0] !== pair[1]) {
    const [a, b] = pair.map(p => Number(reading(xField.value, p.x))).sort((a, b) => a - b)
    if (b > a) Object.assign(range.value, { min: a, max: b })
  } else pin(drag.value.p)
  cancelDrag()
}
function cancelDrag() { drag.value = selection.value = null }
function onKey(e) {
  if (!points.value.length) return
  if (e.key === 'Escape' && (drag.value || pinned.value)) {
    e.stopPropagation(); cancelDrag(); pin(null); return
  }
  if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return
  e.preventDefault()
  const pts = points.value
  const t = stationPoint.value ? position(stationPoint.value.x, xr.value) : 0
  const i = pts.indexOf(probe.value || closestPoint(pts, t, xr.value))
  const j = e.key === 'Home' ? 0 : e.key === 'End' ? pts.length - 1 : i + (e.key === 'ArrowRight' ? 1 : -1)
  pinned.value = pts[Math.max(0, Math.min(pts.length - 1, j))]
  hover.value = null
  if (table.value) revealRow()
}
function revealRow() {
  nextTick(() => grid.value?.querySelector('.picked')?.scrollIntoView({ block: 'nearest' }))
}
watch([table, expanded], () => {
  cancelDrag(); hover.value = null
  if (table.value && pinned.value) revealRow()
})

// 导出快照固定在点击时的站、区间和图组。PNG 采用报告纸色，CSV 保留全部指标和外推标志。
async function exportPlot(ext) {
  if (!exportFile || !points.value.length) return
  expErr.value = ''
  const name = [props.station, group.value.label, xField.value.label].filter(Boolean).join('_') + '.' + ext
  try {
    let data
    if (ext === 'png') {
      const cv = document.createElement('canvas')
      cv.width = 2640; cv.height = 1410
      const ctx = cv.getContext('2d')
      ctx.scale(3, 3)
      drawPlot(ctx, 880, 470, drawModel(true), true)
      const blob = await new Promise(resolve => cv.toBlob(resolve, 'image/png'))
      if (!blob) throw new Error(L('图像生成失败', 'PNG encoding failed'))
      data = new Uint8Array(await blob.arrayBuffer())
    } else {
      const keys = new Set(groups.value.flatMap(g => g.keys))
      keys.add('unavailPct').add('downtimeYear')
      if (statistical.value) keys.add('annualAvailability').add('elevation')
      else keys.add('worstMonthAvail').add('downtimeWorstMonth')
      const cols = [...group.value.keys, ...[...keys].filter(k => !group.value.keys.includes(k))]
      data = new TextEncoder().encode(sweepCsv(points.value, xField.value, cols.map(k => metrics.value[k]), L('雨衰外推', 'Rain extrapolation')))
    }
    const r = await exportFile({ defaultName: name, data, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] })
    if (r && !r.ok && !r.canceled) expErr.value = r.error || L('导出失败', 'Export failed')
    else if (r?.ok) emit('exported', r.path || r.paths?.[0] || r.filePath || '')
  } catch (e) { expErr.value = e.message || String(e) }
}
</script>

<template>
  <component :is="expanded ? AppDialog : 'div'" v-bind="expanded ? { title: plotTitle, width: 'min(1260px, 94vw)', flush: true } : {}" @close="expanded = false">
    <div class="rp" :class="{ enlarged: expanded }">
      <div class="rp-bar">
        <div class="rp-tools">
          <select v-model="groupKey" class="rp-group" :aria-label="L('指标组', 'Metric group')" :title="group.label">
            <option v-for="g in groups" :key="g.key" :value="g.key">{{ g.label }}</option>
          </select>
          <select v-model="axis" class="rp-axis" :aria-label="L('横轴', 'Horizontal axis')" :title="axisTitle">
            <option v-for="(label, key) in axisLabels" :key="key" :value="key">{{ label }}</option>
          </select>
          <span class="rp-spacer"></span>
          <div class="rp-mode">
            <button :aria-pressed="!table" :aria-label="L('曲线', 'Plot')" :title="L('曲线', 'Plot')" @click="table = false"><Icon name="chart-line" :size="14" /></button>
            <button :aria-pressed="table" :aria-label="L('采样数据', 'Samples')" :title="L('采样数据', 'Samples')" @click="table = true"><Icon name="table" :size="14" /></button>
          </div>
          <button :disabled="!hasData" :title="L('导出可见曲线', 'Export visible curves')" @click="exportPlot('png')">PNG</button>
          <button :disabled="!points.length" :title="L('导出全部采样指标', 'Export all sampled metrics')" @click="exportPlot('csv')">CSV</button>
          <button v-if="!expanded" :aria-label="L('放大图表', 'Enlarge chart')" :title="L('放大图表', 'Enlarge chart')" @click="expanded = true">
            <Icon name="zoom-in" :size="14" />
          </button>
        </div>
        <div class="rp-range">
          <input v-model="range.min" type="text" inputmode="decimal" :title="L('下限', 'Minimum')" :aria-label="L('下限', 'Minimum')" />
          <span>–</span>
          <input v-model="range.max" type="text" inputmode="decimal" :title="L('上限', 'Maximum')" :aria-label="L('上限', 'Maximum')" />
          <span>{{ xField.unit }}</span>
          <button :title="L('恢复默认范围', 'Reset range')" :aria-label="L('恢复默认范围', 'Reset range')" @click="resetRange"><Icon name="rotate-ccw" :size="13" /></button>
          <span class="rp-spacer"></span>
          <span v-if="!xr" class="rp-err">{{ L('扫描范围无效', 'Invalid range') }}</span>
          <span v-else-if="loading">{{ L('计算中…', 'Calculating…') }}</span>
          <span v-else-if="points.length">{{ points.length }} {{ L('点', 'samples') }}</span>
        </div>
      </div>

      <div v-if="error || expErr" class="rp-err" role="alert">{{ error || expErr }}</div>
      <div class="rp-legend">
        <button v-for="line in series" :key="line.key" :aria-pressed="!hidden.includes(line.key)"
          @mouseenter="highlight = line.key" @mouseleave="highlight = null"
          :title="line.title + ' (' + line.unit + ') · ' + L('切换曲线显示', 'Toggle curve')"
          @click="toggleLine(line.key)">
          <i :style="{ background: line.color }"></i>{{ line.label }}
        </button>
      </div>
      <div ref="wrap" class="rp-body">
        <canvas v-show="!table" ref="canvas" tabindex="0" :aria-label="plotTitle + ' · ' + axisTitle"
          :title="tailTitle + ' · ' + L('单击固定读数，拖动放大区间，方向键逐点移动', 'Click to pin, drag to zoom, arrow keys to step')"
          @pointerdown="startDrag" @pointermove="move" @pointerleave="hover = null"
          @pointerup="endDrag" @pointercancel="cancelDrag" @lostpointercapture="cancelDrag" @keydown="onKey"></canvas>
        <div v-if="table" ref="grid" class="rp-grid" tabindex="0" @keydown="onKey" @mouseleave="hover = null">
          <table>
            <thead><tr>
              <th>{{ axisTitle }}</th>
              <th v-for="line in lines" :key="line.key" :title="line.title">{{ line.label }} ({{ line.unit }})</th>
            </tr></thead>
            <tbody>
              <tr v-for="p in points" :key="p.x" :class="{ picked: probe === p, base: stationPoint?.x === p.x }"
                :title="p.extrapolated ? tailTitle : ''" @mouseenter="hover = p" @click="pin(p)">
                <td :class="{ tail: p.extrapolated }">{{ reading(xField, p.x) }}</td>
                <td v-for="line in lines" :key="line.key">{{ reading(line, p.values[line.key]) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="!loading && xr && !error && !hasData" class="rp-empty">{{ L('暂无曲线数据。', 'No curve data.') }}</div>
      </div>

      <table class="rp-readout">
        <thead><tr>
          <th>{{ L('指标', 'Metric') }}</th>
          <th :title="fixedElevation ? L('在等效仰角按单路径重算', 'Single path evaluated at equivalent elevation') : ''">
            {{ fixedElevation ? L('等效仰角', 'At equiv. el.') : L('算例', 'Case') }}
          </th>
          <th>
            <button v-if="pinned" class="rp-pin" :title="L('取消固定', 'Unpin')" @click="pin(null)"><Icon name="pin" :size="12" />{{ L('固定值', 'Pinned') }}</button>
            <template v-else>{{ probe ? L('读数', 'Cursor') : L('采样最小值', 'Sample min') }}</template>
          </th>
          <th :title="probe ? L('读数减算例值，百分数之差按百分点计', 'Reading minus case, percentages in percentage points') : ''">
            {{ probe ? L('差值', 'Delta') : L('采样最大值', 'Sample max') }}
          </th>
        </tr></thead>
        <tbody>
          <tr v-for="row in summary" :key="row.key" :class="{ muted: hidden.includes(row.key), coordinate: row.axis }">
            <th :title="row.title"><i v-if="row.color" :style="{ background: row.color }"></i>{{ row.label }}<small v-if="row.unit !== 'h'"> ({{ row.unit }})</small></th>
            <td>{{ row.initial }}</td>
            <td :class="{ reading: probe }" :title="extremeTitle(row.minX)">{{ row.a }}</td>
            <td :title="extremeTitle(row.maxX)">{{ row.b }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </component>
</template>

<style scoped>
.rp { border: 1px solid var(--border); border-radius: var(--r-box); overflow: hidden; background: var(--bg); font-size: var(--fs-3); font-variant-numeric: tabular-nums; }
.rp-bar { display: flex; flex-direction: column; gap: 6px; padding: 7px 8px; border-bottom: 1px solid var(--border); background: var(--surface); }
.rp-tools, .rp-range, .rp-mode, .rp-legend { display: flex; align-items: center; gap: 5px; }
.rp-range { color: var(--text-muted); font-size: var(--fs-2); }
.rp-bar select, .rp-bar input { font: inherit; min-width: 0; color: var(--text); padding-left: 6px; border: 1px solid var(--field-border); background-color: var(--field-bg); border-radius: var(--r-ctl); }
.rp-group { width: 108px; }
.rp-axis { width: 132px; }
.rp-bar input { width: 98px; padding-right: 6px; text-align: right; font: var(--fs-3) var(--font-mono); }
.rp-spacer { flex: 1; }
.rp button { display: inline-flex; align-items: center; justify-content: center; flex: none; gap: 4px; padding: 0 6px; height: var(--h-ctl); font: inherit; font-size: var(--fs-2); white-space: nowrap; cursor: pointer; color: var(--text); border-radius: var(--r-ctl); background: transparent; border: 1px solid transparent; }
.rp-bar button { background: var(--field-bg); border-color: var(--border); }
.rp button:disabled { opacity: .45; cursor: default; }
.rp button:hover:not(:disabled) { background: var(--raised-hover); border-color: var(--field-border-hover); }
.rp-mode { gap: 0; }
.rp-mode button:first-child { border-top-right-radius: 0; border-bottom-right-radius: 0; }
.rp-mode button:last-child { border-top-left-radius: 0; border-bottom-left-radius: 0; }
.rp .rp-mode button[aria-pressed="true"] { background: var(--accent-fill); border-color: var(--accent-fill); color: var(--accent-on); }
.rp-err { color: var(--danger); font-size: var(--fs-2); padding: 4px 8px; overflow-wrap: anywhere; }
.rp-legend { justify-content: center; flex-wrap: wrap; padding: 4px 2px 2px; }
.rp-legend button { font-size: var(--fs-3); }
.rp-legend i { width: 17px; height: 3px; border-radius: 1px; }
.rp-legend button[aria-pressed="false"] { color: var(--text-muted); text-decoration: line-through; }
.rp-legend button[aria-pressed="false"] i, .muted i { opacity: .3; }
.rp-body { position: relative; height: 236px; }
.rp-body canvas { width: 100%; height: 100%; display: block; cursor: crosshair; touch-action: none; outline-offset: -2px; }
.rp-empty { position: absolute; inset: 0; display: grid; place-items: center; pointer-events: none; color: var(--text-muted); }
.rp table { width: 100%; border-collapse: collapse; line-height: 1.3; user-select: text; }
.rp th, .rp td { text-align: right; white-space: nowrap; padding: 4px 7px; border-top: 1px solid color-mix(in srgb, var(--border) 65%, transparent); }
.rp td { font-family: var(--font-mono); }
.rp th { font-weight: 400; color: var(--text-muted); }
.rp thead th { background: var(--surface); font-size: var(--fs-2); height: 25px; }
.rp-readout { table-layout: fixed; }
.rp-readout th:first-child { width: 34%; text-align: left; overflow: hidden; text-overflow: ellipsis; }
.rp-readout td { padding-inline: 4px 7px; }
.rp-readout i { display: inline-block; margin-right: 5px; width: 7px; height: 7px; border-radius: 50%; }
.rp-readout small { font-size: var(--fs-2); color: var(--text-muted); }
.rp-readout .muted td { color: var(--text-muted); }
.rp-readout .reading, .rp-readout .rp-pin { color: var(--accent-ui); font-weight: 600; }
.rp-readout .rp-pin { padding: 0; height: var(--h-ctl-sm); }
.rp-readout .coordinate { background: var(--accent-ui-wash); }
.rp-grid { overflow: auto; height: 100%; outline-offset: -2px; }
.rp-grid th { position: sticky; top: 0; white-space: normal; }
.rp-grid tbody { cursor: pointer; }
.rp-grid .picked, .rp-grid tbody tr:hover { background: var(--accent-ui-weak); }
.rp-grid .base { font-weight: 600; }
.rp-grid .tail { text-decoration: underline dashed; text-underline-offset: 3px; }
.rp.enlarged { display: flex; flex-direction: column; height: min(82vh, 950px); border: 0; }
.enlarged .rp-body { flex: 1; min-height: 190px; }
.enlarged .rp-bar { flex-direction: row; align-items: center; padding: 9px 14px; gap: 24px; }
.enlarged .rp-tools { flex: 1; }
.enlarged select { width: 180px; }
.enlarged .rp-range { gap: 8px; }
.enlarged .rp-legend { gap: 28px; padding-top: 8px; }
.enlarged th, .enlarged td { padding-inline: 18px; }
.enlarged .rp-readout th:first-child { width: 25%; }
</style>
