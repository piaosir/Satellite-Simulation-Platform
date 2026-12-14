<script setup>
import { computed, reactive, ref, onMounted, onBeforeUnmount } from 'vue'
import { useLanguage } from './language.js'
import Icon from '../components/Icon.vue'

const t = useLanguage()
const props = defineProps({
  windowId: { type: String, required: true },
  title: String,
  width: { type: Number, default: 780 },
  height: { type: Number, default: 645 }
})
defineEmits(['close'])

const storageKey = 'satsim.analysis.window.v1.' + props.windowId
const folded = ref(false)
const viewport = reactive({ width: innerWidth, height: innerHeight })
function updateViewport() {
  viewport.width = innerWidth
  viewport.height = innerHeight
}
onMounted(() => window.addEventListener('resize', updateViewport))
onBeforeUnmount(() => window.removeEventListener('resize', updateViewport))

function loadLayout() {
  try {
    const { x, y, width, height } = JSON.parse(localStorage.getItem(storageKey) || '{}')
    if ([x, y, width, height].every(Number.isFinite) && width > 0 && height > 0) {
      return { x, y, width, height }
    }
  } catch { /* 存储不可用或记录损坏时使用默认布局。 */ }
  return {
    x: Math.max(4, innerWidth - props.width - 16),
    y: Math.max(4, Math.min(90, innerHeight - props.height - 8)),
    width: props.width, height: props.height
  }
}
const layout = reactive(loadLayout())
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const minWidth = 440, minHeight = 230
// 折叠和视口变化只影响显示，保留用户设置的展开尺寸与位置。
const rect = computed(() => {
  const width = folded.value ? Math.min(300, viewport.width) : clamp(layout.width, minWidth, viewport.width)
  const height = folded.value ? Math.min(33, viewport.height) : clamp(layout.height, minHeight, viewport.height)
  return {
    width, height,
    x: clamp(layout.x, 0, viewport.width - width),
    y: clamp(layout.y, 0, viewport.height - height)
  }
})

let drag
function start(e, resize = false) {
  if (drag || e.button || e.target.closest('button')) return
  e.currentTarget.setPointerCapture(e.pointerId)
  drag = { id: e.pointerId, resize, startX: e.clientX, startY: e.clientY, ...rect.value }
}
function move(e) {
  if (drag?.id !== e.pointerId) return
  const dx = e.clientX - drag.startX, dy = e.clientY - drag.startY
  if (drag.resize) {
    layout.x = drag.x
    layout.y = drag.y
    layout.width = clamp(drag.width + dx, minWidth, viewport.width - drag.x)
    layout.height = clamp(drag.height + dy, minHeight, viewport.height - drag.y)
  } else {
    layout.x = clamp(drag.x + dx, 0, viewport.width - drag.width)
    layout.y = clamp(drag.y + dy, 0, viewport.height - drag.height)
  }
  drag.moved = true
}
function finish(e) {
  if (drag?.id !== e.pointerId) return
  if (drag.moved) {
    try { localStorage.setItem(storageKey, JSON.stringify(layout)) }
    catch { /* 存储不可用时仍保留本次调整。 */ }
  }
  drag = null
}
</script>
<template>
  <Teleport to="body">
    <section class="analysis-window" :class="{folded}" role="dialog" :aria-label="title"
      :style="{left:rect.x+'px',top:rect.y+'px',width:rect.width+'px',height:rect.height+'px'}"
      @pointermove="move" @lostpointercapture="finish"
      @mousedown.stop @keydown.esc.stop="$emit('close')" @keydown.stop @wheel.stop>
      <header @pointerdown="start" @dblclick="folded=!folded">
        <b>{{title}}</b>
        <button type="button" :title="t('折叠 / 展开','Collapse / Expand')" @click="folded=!folded" @dblclick.stop>{{folded?'□':'−'}}</button>
        <button type="button" :title="t('关闭','Close')" @click="$emit('close')"><Icon name="x" :size="13"/></button>
      </header>
      <div class="analysis-content" v-show="!folded"><slot/></div>
      <div v-if="!folded" class="analysis-resize" @pointerdown.prevent="start($event, true)"></div>
    </section>
  </Teleport>
</template>
<style>
.analysis-window{position:fixed;display:flex;flex-direction:column;box-sizing:border-box;z-index:calc(var(--z-dialog, 2000) - 2);overflow:hidden;background:var(--surface);border:1px solid var(--border-strong);box-shadow:var(--shadow-3);color:var(--text);font:12px var(--font-ui);border-radius:var(--r-card);--h-ctl:24px}
.analysis-resize{position:absolute;right:0;bottom:0;width:14px;height:14px;cursor:nwse-resize;touch-action:none;background:linear-gradient(135deg,transparent 58%,currentColor 58% 64%,transparent 64% 74%,currentColor 74% 80%,transparent 80%);opacity:.65}
.analysis-window>header{display:flex;align-items:stretch;flex-shrink:0;height:31px;background:var(--bg);cursor:move;touch-action:none;user-select:none;border-bottom:1px solid var(--border)}
.analysis-window>header b{flex:1;align-self:center;padding:0 10px}
.analysis-window>header button{width:36px;color:inherit;background:none;border:0}
.analysis-window>header button:hover{background:var(--border)}
.analysis-window>header button:last-child:hover{background:#c42b1c;color:white}
.analysis-content{min-height:0;flex:1;overflow:auto;padding:7px}
.analysis-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:5px}
.analysis-row label{display:inline-flex;align-items:center;gap:4px}
.analysis-row select,.analysis-row input:not([type=checkbox]){font:inherit;height:24px;padding:1px 4px;border:1px solid var(--border-strong);border-radius:var(--r-ctl);color:inherit;background:var(--bg);box-sizing:border-box;max-width:100%}
.analysis-row input[type=number]{width:75px}
.analysis-row .btn{padding:0 7px;height:24px;font-size:12px}
.analysis-error{color:var(--danger,#d55338)}
.analysis-row .stretch{flex:1;min-width:100px}
</style>
