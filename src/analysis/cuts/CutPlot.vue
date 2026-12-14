<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
const props = defineProps({
  data: Object, hidden: Set, unit: String, pins: Array, threshold: Number, title: String, bestLabel: String
})
const emit = defineEmits(['hover', 'pin'])
const canvas = ref(null), zoom = ref(null), dark = ref(false), hover = ref(null)
let geometry, observer, themeWatcher, frame
const color = i => 'hsl(' + Math.round((210 + 139 * i) % 360) + ', 75%, ' + (dark.value ? 69 : 39) + '%)'
const visible = computed(() => props.data.lines.map((s, i) => ({ s, i })).filter(({ i }) => !props.hidden.has(i)))
const fmt = x => Number.isFinite(x) ? String(+x.toPrecision(6)) : '—'

function plot(c, w, h, ratio, exporting) {
  const { min, max, path } = props.data
  const [start, end] = zoom.value ?? [0, path.km]
  const span = Math.max(0.2, max - min)
  const low = min - span * .06, high = max + span * .06
  const g = c.getContext('2d')
  const cols = Math.max(1, Math.floor(w / 230))
  const footer = exporting ? Math.ceil(visible.value.length / cols) * 18 + 12 : 0
  c.width = Math.floor(w * ratio); c.height = Math.floor((h + footer) * ratio)
  g.scale(ratio, ratio)
  const css = getComputedStyle(canvas.value)
  g.fillStyle = css.getPropertyValue('--bg'); g.fillRect(0, 0, w, h + footer)
  const fg = css.getPropertyValue('--text')
  const top = 29, bottom = h - 24, left = 70, right = w - 62
  const px = x => left + (x - start) / (end - start) * (right - left)
  const py = y => bottom - (y - low) / (high - low) * (bottom - top)
  if (!exporting) geometry = { start, end, left, right, top, bottom, px }
  g.font = '12px system-ui'
  g.fillStyle = fg
  g.fillText(props.title + ' (' + props.unit + ')', 9, 15)
  g.fillText('km', right + 39, bottom + 16)
  if (!Number.isFinite(min)) return
  g.textAlign = 'center'
  g.lineWidth = 1
  g.strokeStyle = css.getPropertyValue('--border')
  g.beginPath()
  const n = Math.max(2, Math.floor((right - left) / 90))
  for (let i = 0; i <= n; ++i) {
    const x = start + (end - start) * i / n
    g.moveTo(px(x), top); g.lineTo(px(x), bottom)
    g.fillText(fmt(x), px(x), bottom + 16)
  }
  g.textAlign = 'right'
  for (let i = 0; i <= 5; ++i) {
    const v = low + (high - low) * i / 5
    g.moveTo(left, py(v)); g.lineTo(right, py(v))
    g.fillText(fmt(v), left - 6, py(v) + 4, left - 9)
  }
  g.stroke()
  g.save()
  g.beginPath(); g.rect(left, top, right - left, bottom - top); g.clip()
  if (Number.isFinite(props.threshold)) {
    g.strokeStyle = css.getPropertyValue('--danger'); g.setLineDash([5, 3])
    g.beginPath(); g.moveTo(left, py(props.threshold)); g.lineTo(right, py(props.threshold)); g.stroke()
    g.setLineDash([])
  }
  // Group by device pixel. Preserve the first/last and both extrema in
  // traversal order. Missing samples always break the path inside a bucket.
  for (const { s, i } of visible.value) {
    g.lineWidth = s.id === 'best' ? 2.6 : 1.55
    g.strokeStyle = color(i)
    if (s.id === 'best') g.setLineDash([7, 4])
    g.beginPath()
    let open = false, k = 0
    function add(j) {
      const x = px(s.x[j]), y = py(s.y[j])
      if (open) g.lineTo(x, y)
      else { open = true; g.moveTo(x, y) }
    }
    while (k + 1 < s.x.length && s.x[k + 1] < start) k++
    while (k < s.x.length && (k === 0 || s.x[k - 1] <= end)) {
      if (!Number.isFinite(s.y[k])) { open = false; k++; continue }
      const ix = Math.floor(px(s.x[k]) * ratio), first = k
      let lo = k, hi = k
      k++
      while (k < s.x.length && Math.floor(px(s.x[k]) * ratio) === ix && Number.isFinite(s.y[k])) {
        if (s.y[k] < s.y[lo]) lo = k
        if (s.y[k] > s.y[hi]) hi = k
        k++
      }
      add(first)
      if (k - first > 2) { add(Math.min(lo, hi)); add(Math.max(lo, hi)) }
      if (k - first > 1) add(k - 1)
    }
    g.stroke(); g.setLineDash([])
  }
  g.restore()
  props.pins.forEach((t, i) => {
    if (t == null || t < start || t > end) return
    g.strokeStyle = g.fillStyle = i ? '#dc792a' : '#00a1c4'
    g.lineWidth = 1.5
    g.beginPath(); g.moveTo(px(t), top); g.lineTo(px(t), bottom); g.stroke()
    g.fillText(i ? 'B' : 'A', px(t) + 4, top - 4)
  })
  if (exporting) {
    g.textAlign = 'left'
    visible.value.forEach(({ s, i }, k) => {
      const x = 8 + (k % cols) * w / cols, y = h + Math.floor(k / cols) * 18 + 15
      g.fillStyle = color(i); g.fillRect(x, y - 7, 16, 3)
      g.fillStyle = fg; g.fillText(s.id === 'best' ? props.bestLabel : s.name, x + 21, y, w / cols - 33)
    })
  }
}
function paint() {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => {
    const c = canvas.value
    if (c?.clientWidth) plot(c, c.clientWidth, c.clientHeight, window.devicePixelRatio, false)
  })
}
function image() {
  const out = document.createElement('canvas')
  plot(out, Math.max(920, canvas.value.clientWidth), 360, 2, true)
  return out
}
function seek(e) {
  const { start, end, left, right } = geometry
  const x = Math.max(left, Math.min(right, e.offsetX))
  return { x, km: start + (x - left) * (end - start) / (right - left) }
}
function move(e) {
  if (!geometry) return
  hover.value = seek(e)
  emit('hover', hover.value.km)
}
function clearHover() { hover.value = null; emit('hover', null) }
function wheel(e) {
  if (!geometry) return
  const { start, end } = geometry
  const km = props.data.path.km, t = seek(e).km
  const width = Math.min(km, Math.max(km / 1000, (end - start) * (e.deltaY > 0 ? 1.3 : 1 / 1.3)))
  const x = Math.max(0, Math.min(km - width, t - (t - start) * width / (end - start)))
  zoom.value = [x, x + width]
  clearHover()
}
function reset() { zoom.value = null; clearHover() }
watch(() => props.data, reset)
watch([() => props.data, () => props.hidden, () => props.pins, () => props.threshold, () => props.title, zoom, dark], paint)
onMounted(() => {
  observer = new ResizeObserver(paint); observer.observe(canvas.value)
  const theme = () => { dark.value = document.documentElement.dataset.theme === 'dark'; paint() }
  themeWatcher = new MutationObserver(theme)
  themeWatcher.observe(document.documentElement, { attributes:true, attributeFilter:['data-theme', 'data-skin'] })
  theme()
})
onBeforeUnmount(() => { observer?.disconnect(); themeWatcher?.disconnect(); cancelAnimationFrame(frame) })
defineExpose({ image, reset, color })
</script>
<template>
  <div class="cut-plot">
    <canvas ref="canvas" @pointermove="move" @pointerleave="clearHover" @wheel.prevent.stop="wheel"
            @click="geometry && emit('pin', seek($event).km)" />
    <div v-if="hover" class="hair" :style="{ left:hover.x+'px' }"></div>
  </div>
</template>
<style scoped>
.cut-plot { position:relative; border:1px solid var(--border); width:100%; min-height:184px; height:100% }
canvas { display:block; width:100%; height:100%; position:absolute; cursor:crosshair }
.hair { position:absolute; top:29px; bottom:24px; width:1px; background:var(--text-muted); pointer-events:none }
</style>
