<script setup>
// 保留原窗口的输入框和布局。只在墙钟无解或多解时弹出诊断，不在组字或逐段输入期间落库。
import { getCurrentInstance, ref, computed, nextTick, watch, onBeforeUnmount } from 'vue'
import { inputCandidates } from '../shared/timeWindowInput.js'
import { fmtTzTime } from '../shared/tzText.js'
import { tzTag } from '../shared/tz.js'

defineOptions({ inheritAttrs: false })
// 诊断弹层与输入框是并列根节点，把宿主的 scoped 选择器只传到输入框。
const scopeId = getCurrentInstance().vnode.scopeId
const scope = scopeId ? { [scopeId]: '' } : {}
const props = defineProps({ value: String, tz: [String, Number], clearable: Boolean })
const emit = defineEmits(['commit', 'invalid'])
const field = ref(null), popup = ref(null), draft = ref(null), problem = ref(null), pos = ref({})
const value = computed(() => draft.value ?? props.value)
function reset() {
  draft.value = null
  emit('invalid', false)
  problem.value = null
}
function place() {
  if (!field.value || !popup.value) return
  const r = field.value.getBoundingClientRect(), b = popup.value.getBoundingClientRect()
  pos.value = { left: Math.max(4, Math.min(innerWidth - b.width - 4, r.left)) + 'px',
    top: Math.max(4, r.bottom + b.height + 5 > innerHeight ? r.top - b.height - 3 : r.bottom + 3) + 'px' }
}
function choose(ms) {
  reset()
  emit('commit', ms)
}
function commit() {
  const v = draft.value
  if (v == null) return
  if (v === props.value) return reset()
  if (v === '' && props.clearable && !field.value.validity.badInput) return choose(null)
  const times = inputCandidates(v, props.tz)
  if (times.length === 1) return choose(times[0])
  problem.value = times
  emit('invalid', true)
  nextTick(place)
}
function key(e) {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Escape') {
    if (draft.value == null && !problem.value) return
    reset()
    field.value.focus()
  }
  else if (e.key === 'Enter' && e.target === field.value) { commit(); nextTick(() => popup.value?.querySelector('button')?.focus()) }
  else if (['ArrowDown','ArrowUp'].includes(e.key) && problem.value?.length) {
    const items = [...popup.value.querySelectorAll('button')]
    items[(items.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
  } else return
  e.preventDefault(); e.stopPropagation()
}
watch(() => props.tz, reset)
watch(() => props.value, () => { if (document.activeElement !== field.value) reset() })
watch(problem, v => {
  if (v) { window.addEventListener('resize', place); window.addEventListener('scroll', place, true) }
  else detach()
})
function detach() { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
onBeforeUnmount(detach)
defineExpose({ focus: () => field.value?.focus(), reset, commit, invalid: () => problem.value != null })
</script>
<template>
  <input ref="field" type="datetime-local" step="1" v-bind="{ ...scope, ...$attrs }" :value="value" :aria-invalid="!!problem"
         @input="draft = $event.target.value; problem = null" @blur="commit" @keydown="key" />
  <Teleport to="body">
    <div v-if="problem" ref="popup" class="wall-error menu" :style="pos" role="alert" @keydown="key" @mousedown.prevent>
      <span v-if="!problem.length">当地时刻无效</span>
      <button v-for="ms in problem" :key="ms" type="button" class="btn" data-i18n-skip @click="choose(ms); field.focus()">{{ tzTag(tz,ms) }} · {{ fmtTzTime(ms,'utc') }} UTC</button>
    </div>
  </Teleport>
</template>
<style scoped>
.wall-error.menu { position: fixed; z-index: var(--z-dialog-pop); display: grid; gap: 4px; padding: 6px; max-width: calc(100vw - 8px); font-size: var(--fs-3); color: var(--warn); }
</style>
