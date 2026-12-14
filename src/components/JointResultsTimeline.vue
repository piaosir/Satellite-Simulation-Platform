<script setup>
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import Icon from './Icon.vue'
import { appAlert } from '../stores/alert.js'
import { adjacentEvent, at, clamp, fraction, hitAt, midpoint, span, stamp, timelineRows, viewport, zoom } from '../viz/joint/view.js'
import { AXIS, ROW, paint } from '../viz/joint/viewCanvas.js'

const p = defineProps({
  snapshot: Object, groups: Object, view: Object, range: Object, comparisons: Array, tzMode: [String, Number],
  selected: Object, cursor: Number, t: Function, stale: Boolean
})
const emit = defineEmits(['pick', 'seek', 'choose', 'refine'])
const rows = computed(() => timelineRows(p.snapshot.users, p.groups, p.comparisons, p.view.userId, p.view.foldTracks, p.t))
const canvas = ref(null), scroller = ref(null), width = ref(0), height = ref(0), scroll = ref(0)
const left = computed(() => clamp(width.value * .2, 106, 222))
const plot = computed(() => Math.max(1, width.value - left.value))
const cursorX = computed(() => left.value + fraction(p.cursor, p.range) * plot.value)
const mode = ref('cursor')
const tip = ref('')
const box = ref(null)
let ro, mo, drag = null
const fmt = ms => stamp(ms, p.tzMode)
const info = w => fmt(w.startMs) + ' – ' + fmt(w.endMs) + ' · ' + (span(w) / 1000).toFixed(3) + ' s'
const selected = computed(() => p.selected && span(p.selected) > 0 ? p.selected : null)
function redraw() {
  if (!canvas.value) return
  paint(canvas.value, { width: width.value, height: height.value, left: left.value, rows: rows.value, scroll: scroll.value,
    range: p.range, tz: p.tzMode, selected: selected.value, ratio: window.devicePixelRatio || 1 })
}
function showUser(id) {
  const i = rows.value.findIndex(r => r.userId === id)
  if (i >= 0 && scroller.value) scroller.value.scrollTop = i * ROW
}
watch([rows, width, height, scroll, () => p.range, () => p.tzMode, selected], redraw, { flush:'post' })
watch(() => p.view.userId, showUser, { flush:'post' })
onMounted(() => {
  ro = new ResizeObserver(() => {
    width.value = scroller.value.clientWidth
    height.value = scroller.value.clientHeight
  })
  ro.observe(scroller.value)
  mo = new MutationObserver(redraw)
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme','data-skin','style'] })
  showUser(p.view.userId)
})
onBeforeUnmount(() => { ro?.disconnect(); mo?.disconnect() })
function reset() { p.view.range = null }
function jump(dir) {
  const related = rows.value.filter(row => row.userId === p.view.userId)
  // 主时钟按毫秒取整。保留上个命中的原始时间，以免同一亚毫秒边界重复命中。
  const from = Math.round(p.view.cursorMs) === p.cursor ? p.view.cursorMs : p.cursor
  const ms = adjacentEvent(related, from, dir)
  if (ms == null) return
  if (ms < p.range.startMs || ms > p.range.endMs) p.view.range = viewport(p.snapshot, ms - span(p.range) / 2, span(p.range))
  emit('seek', ms)
}
function wheel(e) {
  if (e.offsetX <= left.value && !e.ctrlKey) {
    scroller.value.scrollTop += e.deltaY
    return
  }
  const x = clamp((e.offsetX - left.value) / plot.value, 0, 1)
  if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
    p.view.range = viewport(p.snapshot, at((e.deltaX || e.deltaY) / plot.value, p.range), span(p.range))
  } else p.view.range = zoom(p.snapshot, p.range, x, Math.exp(clamp(e.deltaY * .003, -1.5, 1.5)))
}
function identify(e) {
  const y = e.offsetY - AXIS + scroll.value
  const row = e.offsetY < AXIS ? null : rows.value[Math.floor(y / ROW)]
  const x = clamp((e.offsetX - left.value) / plot.value, 0, 1)
  const ms = at(x, p.range)
  const kind = y % ROW > 16 ? 'gap' : y % ROW < 9 ? 'window' : ''
  const hit = row && hitAt(row, ms, span(p.range) / plot.value, kind)
  const event = hit && { ...hit.w, userId:row.userId, resourceId:row.resourceId, track:row.type, kind:hit.kind }
  return { row, x, ms, event }
}
function down(e) {
  if (e.button > 1) return
  const hit = identify(e)
  if (e.offsetX < left.value) {
    if (hit.row) {
      const row = hit.row
      emit('choose', row.userId, row.resourceId)
      if (row.type === 'union') p.view.foldTracks = row.open
    }
    return
  }
  const tool = e.shiftKey ? 'box' : e.button === 1 || e.altKey ? 'pan' : mode.value
  drag = { ...hit, tool, origin: p.range, moved:false }
  canvas.value.setPointerCapture(e.pointerId)
}
function move(e) {
  if (!drag) {
    const { event, row, ms } = identify(e)
    const label = row ? row.label + ' · ' + row.userId : ''
    tip.value = e.offsetX < left.value ? label : [label, event ? info(event) : fmt(ms)].filter(Boolean).join('\n')
    return
  }
  const x = clamp((e.offsetX - left.value) / plot.value, 0, 1)
  const delta = x - drag.x
  if (!drag.moved && Math.abs(delta) * plot.value < 3) return
  drag.moved = true
  if (drag.tool === 'box') box.value = { left: left.value + Math.min(x, drag.x) * plot.value + 'px', width: Math.abs(delta) * plot.value + 'px' }
  else if (drag.tool === 'pan') p.view.range = viewport(p.snapshot, at(-delta, drag.origin), span(drag.origin))
  else emit('seek', at(x, drag.origin))
}
function cancel() { drag = null; box.value = null }
function up(e) {
  if (!drag) return
  const { tool, moved, event, row, ms } = drag
  cancel()
  const end = identify(e).ms
  if (moved && tool === 'box' && end !== ms) p.view.range = viewport(p.snapshot, Math.min(ms, end), Math.abs(ms - end))
  if (moved) return
  if (event) emit('pick', event, false, ms >= event.startMs && ms < event.endMs ? ms : midpoint(event))
  else {
    if (row) emit('choose', row.userId, row.resourceId)
    emit('seek', ms)
  }
}
function focus(e) {
  if (e.offsetX < left.value) return
  const { event, x } = identify(e)
  if (event) emit('pick', event, true)
  else p.view.range = zoom(p.snapshot, p.range, x, .25)
}
async function png() {
  try {
    await nextTick()
    const out = canvas.value.cloneNode()
    // 临时画布也需要按当前主题解析 CSS 变量，与当前可视行和光标同时冻结。
    const opts = { width:width.value, height:height.value, left:left.value, rows:rows.value, scroll:scroll.value,
      range:p.range, tz:p.tzMode, selected:selected.value, ratio:2, cursor:p.cursor }
    out.style.display = 'none'
    canvas.value.parentNode.appendChild(out)
    try { paint(out, opts) } finally { out.remove() }
    const blob = await new Promise(resolve => out.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('PNG')
    const r = await window.api.exportFile({ defaultName:p.t('联合分析时间轴','Joint timeline') + '.png', data:new Uint8Array(await blob.arrayBuffer()), filters:[{ name:'PNG', extensions:['png'] }] })
    if (r?.error) appAlert(r.error)
  } catch (e) { appAlert(e.message) }
}
</script>

<template>
  <div class="jr-bar">
    <div class="seg">
      <button v-for="[key, icon, label] in [['cursor', 'cursor-arrow', t('游标', 'Cursor')], ['pan','move',t('平移','Pan')], ['box','square-dashed-mouse-pointer',t('框选放大','Zoom area')]]"
          :key="key" class="sg" :class="{on:mode===key}" :title="label" @click="mode=key"><Icon :name="icon" :size="13" /></button>
    </div>
    <button class="ibtn" :title="t('上一事件','Previous event')" @click="jump(-1)"><Icon name="chevron-left" :size="14" /></button>
    <button class="ibtn" :title="t('下一事件','Next event')" @click="jump(1)"><Icon name="chevron-right" :size="14" /></button>
    <button class="btn" @click="reset">{{ t('全局','Fit') }}</button>
    <button class="btn" :disabled="stale" :title="info(range)" @click="emit('refine')">{{ t('局部精算','Refine') }}</button>
    <button v-if="selected" class="jr-link jr-event" :title="info(selected)" @click="emit('pick', selected, true)"><Icon name="zoom-in" :size="12" /> {{ info(selected) }}</button>
    <span class="jr-space"></span>
    <span class="jr-legend"><i></i>{{ t('未知','Unknown') }}</span>
    <span class="jr-legend gap"><i></i>{{ t('中断','Gap') }}</span>
    <button class="btn" :disabled="stale" @click="png"><Icon name="camera" :size="13" /> PNG</button>
  </div>
  <div ref="scroller" class="jr-scroll" @scroll="scroll=$event.target.scrollTop">
    <div :style="{ height: Math.max(0, AXIS + ROW * rows.length) + 'px' }">
      <div class="jr-stage" :style="{height:height + 'px'}">
        <canvas ref="canvas" class="jr-timeline" :class="mode" :title="tip" @wheel.stop.prevent="wheel"
          @pointerdown.prevent="down" @pointermove="move" @pointerup="up" @pointercancel="cancel" @lostpointercapture="cancel" @dblclick="focus"></canvas>
        <i v-if="cursorX >= left && cursorX <= width" class="jr-marker" :style="{left:cursorX+'px'}"></i>
        <i v-if="box" class="jr-box" :style="box"></i>
      </div>
    </div>
  </div>
</template>

<style scoped>
.jr-scroll { min-height:0; flex:1; overflow:auto; }
.jr-stage { position:sticky; top:0; overflow:hidden; }
.jr-timeline { width:100%; height:100%; display:block; touch-action:none; cursor:col-resize; }
.jr-timeline.pan { cursor:grab; }
.jr-timeline.box { cursor:crosshair; }
.jr-marker, .jr-box { pointer-events:none; position:absolute; inset:21px auto 0; background:var(--warn); width:1.5px; }
.jr-marker::before { content:""; position:absolute; left:-4px; top:-5px; border:5px solid transparent; border-top-color:var(--warn); }
.jr-box { background:color-mix(in srgb,var(--accent-ui) 20%,transparent); border:1px solid var(--accent-ui); }
.jr-bar > .jr-event.jr-link { overflow:hidden; text-overflow:ellipsis; flex-shrink:1; min-width:86px; text-align:left; }
.jr-legend { color:var(--text-muted); font-size:var(--fs-2); margin-right:4px; }
.jr-legend i { display:inline-block; vertical-align:middle; width:14px; height:10px; margin-right:4px; background:repeating-linear-gradient(-45deg,var(--text-muted) 0 1px,transparent 1px 4px); }
.jr-legend.gap i { height:2px; background:var(--warn); }
.sg { display:inline-flex; align-items:center; }
</style>
