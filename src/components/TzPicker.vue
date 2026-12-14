<script setup>
// 触发器保留单根以继承各窗口的 scoped 样式，弹层脱离时间轴的容器查询边界。
import { ref, computed, nextTick, watch, onBeforeUnmount, useSlots } from 'vue'
import { tzOptions, tzTag, parseOffset, TZ_REGIONS, isRegion } from '../shared/tz.js'
import { fmtTzTime } from '../shared/tzText.js'
import { byLang } from '../shared/i18n/lang.js'

defineOptions({ inheritAttrs: false })
const props = defineProps({
  modelValue: { type: [String, Number], default: 'local' },
  ms: { type: Number, default: Date.now },
  align: { type: String, default: 'left' },
  gap: { type: Number, default: 4 },
  stations: { type: Array, default: () => [] }
})
const emit = defineEmits(['update:modelValue', 'open', 'close'])
const slots = useSlots()
const btn = ref(null), menu = ref(null), search = ref(null), list = ref(null)
const open = ref(false), query = ref('')
const pos = ref({}), tag = computed(() => tzTag(props.modelValue, props.ms))
const source = computed(() => isRegion(props.modelValue) ? props.modelValue : props.modelValue === 'local'
  ? byLang('本机', 'System') : props.modelValue === 'utc' ? 'UTC' : byLang('固定', 'Fixed'))
const pinned = computed(() => tzOptions(props.ms).slice(0, 2))
const rows = computed(() => {
  const q = query.value.trim().toLowerCase().replaceAll(' ', '_')
  const off = parseOffset(q)
  if (off != null) return off === 0 ? [] : [{ label: tzTag(off), value: off, fixed: true }]
  const fixed = tzOptions(props.ms).slice(2).filter(o => o.label.toLowerCase().includes(q))
  const stations = props.stations.filter(s => !q || (s.name + ' ' + s.zone).toLowerCase().includes(q))
    .map(s => ({ value: s.zone, label: s.name, station: true }))
  const zones = TZ_REGIONS.filter(name => name.toLowerCase().includes(q)).map(value => ({ label: value, value }))
  return [...stations, ...fixed, ...zones]
})
function place() {
  if (!menu.value || !btn.value) return
  const r = btn.value.getBoundingClientRect(), { width, height } = menu.value.getBoundingClientRect()
  const left = props.align === 'right' ? r.right - width : r.left
  const top = r.bottom + props.gap + height > innerHeight ? r.top - props.gap - height : r.bottom + props.gap
  pos.value = { left: Math.max(4, Math.min(left, innerWidth - width - 4)) + 'px', top: Math.max(4, top) + 'px' }
}
let observer
function close(refocus = true) {
  if (!open.value) return
  open.value = false
  observer?.disconnect()
  window.removeEventListener('resize', place)
  if (refocus) btn.value?.focus({ preventScroll: true })
  emit('close')
}
function toggle() {
  if (open.value) return close()
  query.value = ''
  open.value = true
  emit('open')
  nextTick(() => {
    if (!menu.value) return
    place()
    observer = new ResizeObserver(place)
    observer.observe(menu.value)
    window.addEventListener('resize', place)
    search.value?.focus()
    list.value?.querySelector('.on')?.scrollIntoView({ block: 'center' })
  })
}
function pick(v) { if (v !== '') { emit('update:modelValue', v); close() } }
function key(e) {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Escape') { e.preventDefault(); close(); return }
  if (!list.value) {
    const choices = [...menu.value.querySelectorAll('.ro-choice')]
    if (!choices.length) return
    const i = choices.indexOf(e.target)
    if (e.key === 'Enter' && i < 0) { e.preventDefault(); choices[0].focus() }
    if (i >= 0 && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault()
      choices[(i + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length].focus()
    }
    return
  }
  const options = [...menu.value.querySelectorAll('.tzp-i:enabled')]
  const i = options.indexOf(e.target)
  if (e.key === 'Enter' && e.target === search.value) {
    e.preventDefault()
    const first = rows.value.find(o => o.value !== '')
    if (parseOffset(query.value) === 0) pick('utc')
    else if (query.value && first) pick(first.value)
    return
  }
  if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return
  e.preventDefault()
  const j = i < 0 ? (query.value ? 2 : 0) : i + (e.key === 'ArrowUp' ? -1 : 1)
  if (j < 0) search.value.focus()
  else options[Math.min(j, options.length - 1)]?.focus()
}
watch(query, () => { if (list.value) list.value.scrollTop = 0 })
onBeforeUnmount(() => close(false))
defineExpose({ close })
</script>

<template>
  <span ref="btn" class="tzp" :class="{ open }" role="button" tabindex="0" aria-haspopup="dialog" :aria-expanded="open"
        :title="source + ' · ' + tag" v-bind="$attrs" @click="toggle"
        @keydown.self="e => { if (!e.isComposing && ['Enter', ' ', 'ArrowDown'].includes(e.key)) { e.stopPropagation(); e.preventDefault(); toggle() } }">
    <slot :tag="tag">{{ tag }}</slot>
    <Teleport to="body">
      <div v-if="open" class="tzp-mask" @mousedown.self="close(false)" @contextmenu.self.prevent="close(false)" @wheel.self.prevent>
        <div ref="menu" class="tzp-menu menu" role="dialog" tabindex="-1" :style="pos" @keydown.stop="key" @contextmenu.stop>
          <slot v-if="slots.head" name="head" :source="source" />
          <template v-else>
            <input ref="search" v-model="query" class="ci" type="search" placeholder="地区 / UTC±hh:mm" aria-label="时区" />
            <button v-for="o in pinned" :key="o.value" type="button" class="tzp-i" :class="{ on: o.value === modelValue }" @click="pick(o.value)">
              <span data-i18n-skip>{{ o.value === 'local' ? byLang('本机', 'System') + ' ' + o.tag : o.label }}</span><time>{{ fmtTzTime(ms,o.value) }}</time>
            </button>
            <div ref="list" class="tzp-list">
              <button v-for="(o,i) in rows" :key="i + ':' + o.value" type="button" class="tzp-i" :disabled="o.value === ''"
                      :class="{ on: o.value === modelValue && !o.station }" :title="o.label + (o.station ? ' · ' + o.value : '')" @click="pick(o.value)">
                <small>{{ o.station ? '地球站' : o.fixed ? '固定' : '地区' }}</small>
                <span data-i18n-skip>{{ o.label }}</span>
                <time v-if="o.value !== ''" data-i18n-skip>{{ !o.fixed ? tzTag(o.value,ms) + '  ' : '' }}{{ fmtTzTime(ms,o.value) }}</time>
                <span v-else>—</span>
              </button>
            </div>
          </template>
        </div>
      </div>
    </Teleport>
  </span>
</template>

<style scoped>
.tzp { cursor: pointer; user-select: none; }
.tzp-mask { position: fixed; inset: 0; z-index: calc(var(--z-dialog-pop) - 1); }
.tzp-menu.menu { position: fixed; z-index: var(--z-dialog-pop); min-width: 0; width: min(438px, 98vw); max-height: calc(100vh - 10px); padding: 7px; display: flex; flex-direction: column; overflow: auto; }
.tzp-menu.menu:has(.rogo) { width: max-content; max-width: 98vw; }
.tzp-menu input { margin-bottom: 5px; flex: none; }
.tzp-list { overflow-y: auto; max-height: 292px; border-top: 1px solid var(--border); margin-top: 3px; padding-top: 3px; }
.tzp-i { display: flex; flex: none; align-items: baseline; gap: 7px; width: 100%; font: inherit; font-size: var(--fs-3); text-align: left; padding: 5px 7px; cursor: pointer; background: transparent; color: var(--text); border: 0; border-radius: var(--r-box); white-space: nowrap; }
.tzp-i span { flex: 1; overflow: hidden; text-overflow: ellipsis; }
.tzp-i small { font-size: var(--fs-2); }
.tzp-i time { font: var(--fs-2) Arial, sans-serif; font-variant-numeric: tabular-nums; }
.tzp-i:hover { background: var(--accent-ui-weak); }
.tzp-i.on { background: #335878; color: #fff; }
.tzp-i:focus-visible { outline: 1px solid currentColor; outline-offset: -2px; }
</style>
