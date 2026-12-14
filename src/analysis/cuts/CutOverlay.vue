<script setup>
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'

const props = defineProps({
  stage: Object, view: Function, path: Object, markers: Array, nodes: Array,
  picking: Boolean, editable: Boolean
})
const emit = defineEmits(['pick', 'move', 'release'])
const svg = ref(null), d = ref('')
const positions = ref([]), cursors = ref([])
const samples = computed(() => {
  const path = props.path
  if (!path) return []
  return Array.from(path.distances({ count: Math.max(80, path.nodes.length, Math.min(1400, Math.ceil(path.km / 30))) }), path.point)
})
let frame, last = -Infinity, drag = null
function refresh(now) {
  frame = requestAnimationFrame(refresh)
  if (now - last < 32 || !svg.value) return
  last = now
  const renderer = props.view()
  if (!renderer?.screenOfLL) return
  const box = svg.value.getBoundingClientRect()
  const project = p => {
    const q = p && renderer.screenOfLL(p.lat, p.lon, 0)
    return q && { x: Math.round(q.x - box.left), y: Math.round(q.y - box.top) }
  }
  const place = (list, pts) => {
    const next = pts.map(project)
    if (list.value.length !== next.length || next.some((p, i) => p?.x !== list.value[i]?.x || p?.y !== list.value[i]?.y)) list.value = next
  }
  place(positions, props.nodes)
  place(cursors, props.markers)
  let previous, out = ''
  for (const p of samples.value) {
    const q = project(p)
    if (q) {
      const connect = previous && Math.abs(q.x - previous.x) < box.width / 2
      if (previous?.x !== q.x || previous?.y !== q.y) out += (connect ? 'L' : 'M') + q.x + ',' + q.y
    }
    previous = q
  }
  d.value = out
}
function press(e, index) {
  if (e.button !== 0 || !e.isPrimary) return
  if (props.picking) {
    const ll = props.view()?.lonLatAt(e.clientX, e.clientY)
    if (ll) emit('pick', ll)
  } else if (props.editable) {
    svg.value.setPointerCapture(e.pointerId)
    drag = { index, id: e.pointerId }
  }
}
function move(e) {
  if (e.pointerId !== drag?.id) return
  const ll = props.view()?.lonLatAt(e.clientX, e.clientY)
  if (ll) emit('move', drag.index, ll)
}
function release(e) {
  if (drag?.id !== e.pointerId) return
  drag = null
  emit('release')
}
onMounted(() => { frame = requestAnimationFrame(refresh) })
onBeforeUnmount(() => { cancelAnimationFrame(frame) })
</script>

<template>
  <Teleport v-if="stage" :to="stage">
    <svg ref="svg" class="cut-overlay" @pointermove.stop="move" @pointerup.stop="release"
         @pointercancel.stop="release" @lostpointercapture="release">
      <path :d="d" stroke="#18242f" stroke-width="4" fill="none" />
      <path :d="d" stroke="#ffed75" stroke-width="2" fill="none" />
      <template v-for="(p, i) in positions" :key="i">
        <g v-if="p" :transform="'translate(' + p.x + ' ' + p.y + ')'" :class="{ movable: editable }"
           @pointerdown.stop.prevent="press($event, i)">
          <circle r="8" stroke="#18242f" stroke-width="1.5" fill="#ffed75"/>
          <text y="3" font-size="10" text-anchor="middle" fill="#18242f">{{ i + 1 }}</text>
        </g>
      </template>
      <template v-for="(p, i) in cursors" :key="'m'+i">
        <g v-if="p" :transform="'translate(' + p.x + ' ' + p.y + ')'">
          <circle r="5" :fill="['#fff','#42dcff','#ff9b52'][i]" stroke="#18242f" stroke-width="2"/>
          <text v-if="i" x="7" y="-5" font-size="13" font-weight="700" stroke="#18242f" stroke-width="3"
                fill="#fff" paint-order="stroke">{{ i === 1 ? 'A' : 'B' }}</text>
        </g>
      </template>
      <rect v-if="picking" width="100%" height="100%" fill="transparent" class="pick" @pointerdown.stop.prevent="press"/>
    </svg>
  </Teleport>
</template>

<style scoped>
.cut-overlay { position:absolute; inset:0; width:100%; height:100%; z-index:2; pointer-events:none; user-select:none }
.movable { pointer-events:all; cursor:grab }
.pick { pointer-events:all; cursor:crosshair }
</style>
