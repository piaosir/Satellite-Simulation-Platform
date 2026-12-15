<script setup>
import { ref, shallowRef, computed, watch, onBeforeUnmount } from 'vue'
import AnalysisWindow from '../analysis/AnalysisWindow.vue'
import BeamPicker from '../analysis/BeamPicker.vue'
import CutPlot from '../analysis/cuts/CutPlot.vue'
import CutOverlay from '../analysis/cuts/CutOverlay.vue'
import { cutPath, isCoordinate } from '../analysis/cuts/path.js'
import { evaluateCut, detect, intervalRipples, runSlices } from '../analysis/cuts/run.js'
import { makeSampler, lowerIsBetter, powerMetric } from '../analysis/sampling.js'
import { saveWorkbook, saveCsv, savePng } from '../analysis/export.js'
import { useLanguage, coverageMetricLabels } from '../analysis/language.js'

defineProps({ grd:Object, view:Function, stage:Object, initialKey:String })
defineEmits(['close'])
const t = useLanguage()
const bestLabel = computed(() => t('最优服务波束','Best service'))
const lineName = line => line.id === 'best' ? bestLabel.value : line.name
const title = computed(() => t('方向图剖面分析', 'Pattern cuts'))
const fmt = (v, n = 4) => Number.isFinite(v) ? String(+v.toFixed(n)) : '—'
const selection = shallowRef(null), data = shallowRef(null), plot = ref(null)
const samplers = computed(() => selection.value ? makeSampler(selection.value) : [])
const metric = computed(() => selection.value?.metric)
const unit = computed(() => selection.value?.unit)
const field = computed(() => coverageMetricLabels(t, unit.value === 'dB')[metric.value])
const modes = computed(() => ({
  geodesic:t('测地线 / 折线','Geodesic / polyline'), meridian:t('经线','Meridian'),
  parallel:t('纬线','Parallel'), peak:t('经过峰值点','Through peak')
}))
const mode = ref('peak'), azimuth = ref(90), length = ref(3000), centerId = ref('')
const nodes = ref([{ lon:80, lat:20 }, { lon:130, lat:40 }])
const count = ref(501), spacing = ref(10), byStep = ref(false), threshold = ref('')
const hover = ref(null), pins = ref([null,null]), nextPin = ref(0), hidden = ref(new Set())
const dragging = ref(false), pick = ref(''), first = ref(null), busy = ref(false), progress = ref(0)
const error = ref(''), ripples = shallowRef([]), page = ref(0), filter = ref('')
const center = computed(() => samplers.value.find(s => s.id === centerId.value) ?? samplers.value[0])
const config = computed(() => ({
  mode:mode.value, nodes:nodes.value.map(({lon,lat}) => ({lon,lat})), length:length.value, azimuth:azimuth.value,
  peak:mode.value === 'peak' ? center.value?.peak : undefined
}))
const geometry = computed(() => {
  try { return { path:cutPath(config.value) } }
  catch (e) { return { error:e.message } }
})
const path = computed(() => geometry.value.path)
const mapNodes = computed(() => first.value ? [first.value] : path.value?.nodes ?? (mode.value === 'peak' ? [] : nodes.value.map(p => isCoordinate(p) ? p : null)))
const markerPositions = computed(() => [hover.value,...pins.value].map(x => x == null ? null : path.value?.point(x)))
const limit = computed(() => Number.isFinite(threshold.value) ? threshold.value : undefined)
const features = computed(() => ({
  threshold:limit.value,
  drops:powerMetric(metric.value) || metric.value === 'atten',
  reference:['rel','atten'].includes(metric.value) ? 0 : undefined,
  direction:lowerIsBetter(metric.value) ? -1 : 1
}))
const sampling = computed(() => byStep.value ? { spacing:spacing.value } : { count:count.value })
const errors = computed(() => ({
  coordinate:t('经纬度或节点数无效','Invalid coordinate or node count'),
  peak:t('峰值方向与地表无交点','Peak does not intersect Earth'),
  distance:t('剖面长度或方位无效','Invalid path length or azimuth'),
  sampling:t('采样间距或点数无效','Invalid spacing or sample count'),
  size:t('超过采样上限（50 万个采样点或 500 万个采样值）','Limit exceeded (500k points or 5M values)'),
  storage:t('方案保存失败','Could not save the preset')
}))
const valid = computed(() => data.value && Number.isFinite(data.value.min))
const complete = computed(() => !busy.value && valid.value && !!data.value.events)
function clearPins() { pins.value = [null,null]; nextPin.value = 0 }
function pin(x) {
  const p = [...pins.value]
  p[nextPin.value] = x
  nextPin.value = 1 - nextPin.value
  pins.value = p
}
function toggle(i) {
  const h = new Set(hidden.value)
  if (h.has(i)) h.delete(i)
  else h.add(i)
  hidden.value = h
}
function reading(line, x) { return x == null ? null : line.read(x)?.value }
const legend = computed(() => (data.value?.lines || []).map((line, i) => {
  const a = reading(line, pins.value[0]), b = reading(line, pins.value[1])
  return { name:lineName(line), a, b, delta:Number.isFinite(a) && Number.isFinite(b) ? b-a : null,
    ripple:ripples.value[i], y:reading(line,hover.value) }
}))
const dual = computed(() => pins.value.every(Number.isFinite))
let intervalTask, task, timer
function cancel() {
  clearTimeout(timer)
  task?.abort(); intervalTask?.abort()
  busy.value = false
}
function schedule(onlyFeatures = false) {
  cancel()
  error.value = ''; page.value = 0
  if (!selection.value || !path.value) { data.value = null; return }
  const prev = data.value
  const reuse = onlyFeatures && prev?.events && prev.path === path.value
  if (!reuse && !dragging.value) data.value = null
  busy.value = true
  progress.value = reuse ? 70 : 0
  const ac = task = new AbortController()
  timer = setTimeout(async () => {
    const preview = dragging.value
    const spec = { ...features.value, ...(preview ? { count: Math.max(81,path.value.nodes.length) } : sampling.value), preview }
    try {
      const iterator = reuse ? detect(prev, spec) : evaluateCut(path.value, samplers.value, spec)
      const result = await runSlices(iterator, ac.signal, p => { progress.value = Math.floor(p) })
      if (ac.signal.aborted) return
      data.value = reuse ? { ...prev, events:result } : result
    } catch (e) {
      if (!ac.signal.aborted) { data.value = null; error.value = e.message }
    } finally {
      if (!ac.signal.aborted) busy.value = false
    }
  }, dragging.value ? 0 : 95)
}
watch([path, selection, sampling, dragging], () => {
  clearPins(); hover.value = null
  schedule()
})
watch(limit, () => schedule(true))
watch(selection, () => { hidden.value = new Set() })
watch([data,pins], async () => {
  intervalTask?.abort(); ripples.value = []
  if (!dual.value || !data.value?.events) return
  const ac = intervalTask = new AbortController()
  try {
    const values = await runSlices(intervalRipples(data.value.lines,...pins.value), ac.signal)
    if (!ac.signal.aborted) ripples.value = values
  } catch (e) { if (!ac.signal.aborted) error.value = e.message }
})
onBeforeUnmount(cancel)

function stopPicking() { pick.value = ''; first.value = null }
function changeMode() {
  stopPicking()
  if (mode.value === 'parallel' || mode.value === 'meridian') {
    nodes.value = [nodes.value[0], nodes.value.at(-1)]
    constrain()
  }
}
function constrain() {
  if (mode.value === 'parallel') nodes.value[1].lat = nodes.value[0].lat
  if (mode.value === 'meridian') nodes.value[1].lon = nodes.value[0].lon
}
function coord(p) { return { lon:p.lon, lat:p.lat } }
function mapCoord(p) { return { lon:+p.lon.toFixed(7), lat:+p.lat.toFixed(7) } }
function move(i,ll) {
  dragging.value = true
  ll = mapCoord(ll)
  if (mode.value === 'parallel') nodes.value[0].lat = ll.lat
  if (mode.value === 'meridian') nodes.value[0].lon = ll.lon
  nodes.value[i] = coord(ll)
  constrain()
}
function pickPoint(ll) {
  ll = mapCoord(ll)
  if (pick.value === 'append') nodes.value.push(coord(ll))
  else if (!first.value) { first.value = coord(ll); return }
  else {
    if (mode.value === 'peak') mode.value = 'geodesic'
    nodes.value = [first.value,coord(ll)]
    constrain()
  }
  stopPicking()
}
function manualNode() {
  const a = nodes.value.at(-1)
  nodes.value.push({ lon:a.lon + (a.lon > 179 ? -1 : 1), lat:a.lat })
}
function freePath() {
  nodes.value = path.value.nodes.map(coord)
  mode.value = 'geodesic'
  stopPicking()
}

const key = 'satsim.grd.cuts.v1'
function presets() {
  try {
    const list = JSON.parse(localStorage.getItem(key) || '[]')
    if (Array.isArray(list)) return list.filter(p => p && typeof p.name === 'string' &&
      Object.hasOwn(modes.value,p.mode) && Array.isArray(p.nodes) && p.nodes.length >= 2 && p.nodes.every(isCoordinate))
  } catch {}
  return []
}
const library = ref(presets()), choice = ref(''), name = ref('')
function restore() {
  const p = library.value.find(v => v.name === choice.value)
  name.value = choice.value
  if (!p) return
  stopPicking()
  nodes.value = p.nodes.map(coord)
  mode.value = p.mode; changeMode()
  length.value = p.length; azimuth.value = p.azimuth
  byStep.value = p.byStep; count.value = p.count; spacing.value = p.spacing
  threshold.value = p.threshold
  centerId.value = p.centerId || ''
}
const conflict = computed(() => library.value.some(v => v.name === name.value.trim() && v.name !== choice.value))
function save(op) {
  const list = [...library.value]
  const i = list.findIndex(v => v.name === choice.value)
  const next = name.value.trim()
  if (op === 'delete') list.splice(i,1)
  else if (op === 'rename') list[i] = { ...list[i], name:next }
  else {
    const item = { name:next, mode:mode.value, nodes:nodes.value.map(coord), length:length.value, azimuth:azimuth.value,
      count:count.value, byStep:byStep.value, spacing:spacing.value, threshold:threshold.value, centerId:center.value?.id }
    if (i >= 0 && next === choice.value) list[i] = item
    else list.push(item)
  }
  try {
    localStorage.setItem(key, JSON.stringify(list))
    library.value = list
    name.value = choice.value = op === 'delete' ? '' : next
    error.value = ''
  } catch { error.value = 'storage' }
}
const labels = computed(() => ({
  min:t('最小值','Minimum'),max:t('峰值','Peak'),cross:t('交点','Crossing'),touch:t('相切','Contact'),edge:t('边界','Edge'),
  width:t('连续宽度','Width'),crossover:t('波束交叉','Crossover'),switch:t('服务切换','Handover')
}))
const columns = computed(() => [t('波束','Beam'), t('特征','Feature'), t('门限','Threshold'), 'km','°E','°N',
  unit.value, t('终点 km','End km'), t('宽度 km','Width km')])
function cells(e) {
  return [e.best ? bestLabel.value : e.other ? e.name + ' → ' + e.other : e.name, labels.value[e.kind] + (e.ref ? ' ' + e.ref : ''),
    e.level,e.x,e.lon,e.lat,e.y,e.end,e.width]
}
const filtered = computed(() => (data.value?.events || []).filter(e => !filter.value || e.kind === filter.value))
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / 60)))
const shown = computed(() => filtered.value.slice(page.value * 60,(page.value + 1) * 60))
function download(type) {
  const d = data.value, file = name.value.trim() || title.value
  if (type === 'png') return savePng(file,plot.value.image())
  const events = [columns.value,...d.events.map(cells)]
  if (type === 'events') return saveCsv(file + '-' + t('特征','Features'),events)
  const curves = [['km','°E','°N',...d.lines.map(s => lineName(s) + ' (' + unit.value + ')')]]
  const best = d.lines.find(line => line.ids)
  if (best) curves[0].push(t('服务波束 ID','Serving beam ID'))
  for (let i = 0; i < d.x.length; ++i) {
    const row = [d.x[i],d.lon[i],d.lat[i],...d.lines.map(s => Number.isFinite(s.y[i]) ? s.y[i] : null)]
    if (best) row.push(best.ids[i])
    curves.push(row)
  }
  if (type === 'csv') return saveCsv(file,curves)
  const s = selection.value
  const config = [[t('参数','Parameter'),t('值','Value')], ['UTC',new Date(s.timeMs).toISOString()], [t('指标','Metric'),field.value], [t('模式','Mode'),modes.value[mode.value]],
    [t('门限','Threshold'),limit.value], ['km',d.path.km], ['N',d.x.length], ['Δ km',byStep.value ? spacing.value : null],
    ['A km',pins.value[0]], ['B km',pins.value[1]], ...Object.entries(s.options),
    ...s.failures.map(reason => [t('不可用','Unavailable'),reason])]
  if (mode.value === 'peak') config.push(['Az °',azimuth.value], ['ID',center.value?.id])
  const beams = [
    ['ID',t('波束','Beam'),'Pol','Δ dB','Path loss','Contour type'],
    ...s.beams.map(b => { const st = b.ctx.settings; return [b.id,b.name,st.pol,st.gainOffset,st.pathLoss,st.ctype] })]
  return saveWorkbook(file,{
    [t('配置','Configuration')]:config,
    [t('曲线','Curves')]:curves,
    [t('节点','Nodes')]:[['#','°E','°N'],...d.path.nodes.map((p,i) => [i+1,p.lon,p.lat])],
    [t('波束','Beams')]:beams,
    [t('特征','Features')]:events,
    [t('游标','Cursors')]:[[t('波束','Beam'),'A','B','B − A',t('峰峰值','Ripple')],...legend.value.map(r => [r.name,r.a,r.b,r.delta,r.ripple])]
  })
}
</script>

<template>
  <CutOverlay :stage="stage" :view="view" :path="first ? null : path" :nodes="mapNodes" :markers="markerPositions"
    :picking="!!pick" :editable="mode!=='peak'" @pick="pickPoint" @move="move" @release="dragging=false" />
  <AnalysisWindow window-id="cuts" :title="title" :width="795" :height="710" @close="$emit('close')">
    <BeamPicker v-model="selection" :grd="grd" :initial-key="initialKey" />
    <div class="cuts" data-i18n-skip>
      <div class="analysis-row">
        <select v-model="choice" class="stretch" @change="restore">
          <option value="">{{ t('剖面方案','Cut presets') }}</option>
          <option v-for="p in library" :key="p.name">{{ p.name }}</option>
        </select>
        <input class="stretch" maxlength="80" v-model="name" :placeholder="t('方案名','Preset name')" />
        <button class="btn" :disabled="!name.trim() || conflict || !path" @click="save('save')">
          {{ choice && choice !== name.trim() ? t('另存','Save as') : t('保存','Save') }}
        </button>
        <button class="btn" :disabled="!choice || !name.trim() || choice === name.trim() || conflict" @click="save('rename')">{{ t('重命名','Rename') }}</button>
        <button class="btn" :disabled="!choice" @click="save('delete')">{{ t('删除','Delete') }}</button>
      </div>
      <div class="analysis-row">
        <select v-model="mode" @change="changeMode"><option v-for="(v,k) in modes" :key="k" :value="k">{{ v }}</option></select>
        <button class="btn" :class="{ primary:pick }" @click="pick ? stopPicking() : pick='pair'">
          {{ pick ? t('取消取点','Cancel pick') + (first ? ' 1/2' : '') : t('地图取点','Pick endpoints') }}
        </button>
        <template v-if="mode==='peak'">
          <select class="stretch" :value="center?.id" @change="centerId=$event.target.value">
            <option v-for="s in samplers.filter(s=>s.id!=='best')" :key="s.id" :value="s.id">{{s.name}}</option>
          </select>
          <label :title="t('以峰值点的正北方向为起点，顺时针量取','Clockwise from north at peak')">{{t('方位角','Bearing')}} °<input type="number" v-model.number="azimuth" /></label>
          <label>{{t('剖面长度','Length')}} (km)<input type="number" min="0" max="40000" v-model.number="length" /></label>
          <button class="btn" :disabled="!path" @click="freePath">{{t('转换为折线','To polyline')}}</button>
        </template>
        <template v-else-if="mode==='geodesic'">
          <button class="btn" :disabled="!!pick" @click="pick='append'">{{ t('在地图上追加节点','Append on map') }}</button>
          <button class="btn" @click="manualNode">+ {{ t('节点','Node') }}</button>
        </template>
      </div>
      <div v-if="mode!=='peak'" class="analysis-row nodes">
        <div v-for="(p,i) in nodes" :key="i" class="node">
          <span>{{ i+1 }}</span>
          <label>°E<input type="number" min="-180" max="180" step="any" :disabled="i>0 && mode==='meridian'" v-model.number="p.lon" @input="constrain"/></label>
          <label>°N<input type="number" min="-90" max="90" step="any" :disabled="i>0 && mode==='parallel'" v-model.number="p.lat" @input="constrain"/></label>
          <button v-if="nodes.length>2" class="btn" @click="nodes.splice(i,1)">×</button>
        </div>
      </div>
      <div class="analysis-row">
        <select v-model="byStep">
          <option :value="false">{{t('采样点数','Samples')}}</option><option :value="true">{{t('采样间距 (km)','Step km')}}</option>
        </select>
        <input v-if="byStep" v-model.number="spacing" type="number" min="0" step="any">
        <input v-else v-model.number="count" type="number" min="2" max="500000">
        <label :title="features.reference===0 ? t('−3 / −6 dB 相对方向图峰值','−3 / −6 dB from pattern peak') : t('−3 / −6 dB 相对剖面峰值','−3 / −6 dB from cut peak')">
          {{ t('门限','Threshold') }} {{ features.direction<0?'≤':'≥' }}
          <input type="number" v-model.number="threshold" step="any">{{unit}}
        </label>
        <span v-if="path">{{ fmt(path.km,3) }} km</span>
        <button v-if="busy" class="btn" @click="cancel();data=null">{{ t('取消','Cancel') }} {{ progress }}%</button>
        <button v-else class="btn" :disabled="!selection" @click="schedule()">{{t('重新计算','Run')}}</button>
        <span class="stretch"></span>
        <button class="btn" :disabled="!complete" @click="download('xlsx')">Excel</button>
        <button class="btn" :disabled="!complete" @click="download('csv')">CSV</button>
        <button class="btn" :disabled="!complete" @click="download('png')">PNG</button>
      </div>
      <div v-if="error || (selection && geometry.error)" class="analysis-error">{{ errors[error || geometry.error] || error }}</div>
      <template v-if="valid">
        <div class="graph">
          <CutPlot ref="plot" :data="data" :title="field" :best-label="bestLabel" :unit="unit" :hidden="hidden" :pins="pins" :threshold="limit"
            @hover="hover=$event" @pin="pin"/>
        </div>
        <div class="analysis-row cursors">
          <button class="btn" @click="plot.reset()">{{ t('恢复缩放','Reset zoom') }}</button>
          <button v-for="(p,i) in pins" :key="i" class="btn" :class="{primary:nextPin===i}" @click="nextPin=i">{{ i?'B':'A' }} {{fmt(p)}} km</button>
          <button class="btn" @click="clearPins">{{ t('清除游标','Clear') }}</button>
          <span v-if="dual">Δ {{fmt(pins[1]-pins[0])}} km</span>
          <span v-if="hover!=null">{{fmt(hover)}} km · {{fmt(markerPositions[0]?.lon)}}°E {{fmt(markerPositions[0]?.lat)}}°N</span>
        </div>
        <div class="legend">
          <button v-for="(r,i) in legend" :key="i" :class="{ muted:hidden.has(i) }" @click="toggle(i)">
            <i :style="{background:plot?.color(i)}"></i>{{r.name}}
            <span v-if="hover!=null">{{fmt(r.y)}} {{unit}}</span>
            <span v-if="pins[0]!=null">A {{fmt(r.a)}}</span><span v-if="pins[1]!=null">B {{fmt(r.b)}}</span>
            <span v-if="dual">Δ {{fmt(r.delta)}} · {{t('峰峰值','Ripple')}} {{fmt(r.ripple)}} {{unit}}</span>
          </button>
        </div>
        <template v-if="complete">
          <div class="analysis-row features">
            <select v-model="filter" @change="page=0">
              <option value="">{{t('全部特征','All features')}}</option>
              <option v-for="(v,k) in labels" :key="k" :value="k">{{v}}</option>
            </select>
            <span>{{filtered.length}}</span>
            <button class="btn" @click="download('events')">{{t('特征 CSV','Feature CSV')}}</button>
            <template v-if="pages>1">
              <button class="btn" :disabled="page<1" @click="page--">‹</button>
              <span>{{page+1}} / {{pages}}</span>
              <button class="btn" :disabled="page+1===pages" @click="page++">›</button>
            </template>
          </div>
          <div class="results">
            <table>
              <thead><tr><th v-for="(c,i) in columns" :key="i">{{c}}</th></tr></thead>
              <tbody><tr v-for="(e,j) in shown" :key="j" @click="pin(e.x)">
                <td v-for="(v,i) in cells(e)" :key="i" :title="String(v??'')">{{i<2 ? v : fmt(v)}}</td>
              </tr></tbody>
            </table>
          </div>
        </template>
      </template>
      <div v-else-if="data && !busy" class="analysis-error">{{t('剖面无有效数据。','No valid cut samples.')}}</div>
    </div>
  </AnalysisWindow>
</template>

<style scoped>
.cuts { font-variant-numeric:tabular-nums; display:flex; flex-direction:column; min-height:calc(100% - 93px) }
.nodes { max-height:86px; overflow:auto }
.node { display:flex; gap:5px; align-items:center }
.node input[type=number] { width:118px }
.graph { flex:1 0 190px; display:flex; min-height:190px }
.graph :deep(.cut-plot) { height:auto }
.cursors { margin:5px 0 2px }
.legend { display:flex; flex-wrap:wrap; gap:2px 12px; max-height:74px; overflow:auto }
.legend button { display:flex; align-items:center; flex-wrap:wrap; gap:5px; color:inherit; border:0; padding:2px 0; font:inherit; background:none; cursor:pointer }
.legend i { width:18px; height:3px }
.legend span { font-weight:600 }
.legend .muted { opacity:.5; text-decoration:line-through }
.features { margin-top:5px }
.results { max-height:156px; overflow:auto; border:1px solid var(--border); background:var(--bg) }
table { text-align:right; border-collapse:separate; border-spacing:0; width:100%; white-space:nowrap }
th,td { padding:3px 6px; max-width:190px; text-overflow:ellipsis; overflow:hidden; border-bottom:1px solid var(--border) }
th { position:sticky; top:0; background:var(--surface-2) }
th:first-child,td:first-child { text-align:left }
tbody tr:hover { background:var(--accent-ui-weak); cursor:pointer }
</style>
