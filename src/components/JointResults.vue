<script setup>
// 联合分析停靠区只消费不可变快照。列、时区、选择、缩放与游标不进入扫描依赖。
import { computed, ref, onBeforeUnmount, watch } from 'vue'
import Icon from './Icon.vue'
import JointResultsTimeline from './JointResultsTimeline.vue'
import JointResultsTable from './JointResultsTable.vue'
import { curLang } from '../shared/i18n/lang.js'
import { onLangChange } from '../shared/i18n/runtime.js'
import { tzTag } from '../shared/tz.js'
import { contains, focused, groupInfo, midpoint, span, stamp, viewport } from '../viz/joint/view.js'

const props = defineProps({
  snapshot: { type: Object, required: true },
  view: { type: Object, required: true },
  nowMs: Number, tzMode: { type: [String, Number], default: 'local' },
  comparisons: { type: Array, default: () => [] }, stale: Boolean
})
const emit = defineEmits(['seek', 'exchange', 'refine'])
const v = computed(() => props.view)
const lang = ref(curLang())
const T = (zh, en) => lang.value === 'en' ? en : zh
const offLang = onLangChange(() => { lang.value = curLang() })
const tabs = computed(() => [
  ['timeline', T('时间轴', 'Timeline')], ['arcs', T('弧段', 'Arcs')], ['gaps', T('中断', 'Gaps')],
  ['overlaps', T('重叠', 'Overlap')], ['stats', T('统计', 'Statistics')], ['compare', T('对照', 'Compare')]
])
const users = computed(() => props.snapshot.users)
const groups = computed(() => groupInfo(props.snapshot.resources))
const user = computed(() => users.value.find(u => u.id === v.value.userId) || users.value[0])
const stats = computed(() => user.value?.stats)
const range = computed(() => {
  const x = v.value.range
  const { startMs, endMs } = props.snapshot
  return x && span(x) > 0 && x.startMs >= startMs && x.endMs <= endMs ? x : { startMs, endMs }
})
const sync = computed(() => !props.stale && v.value.sync)
const cursor = computed(() => sync.value && Number.isFinite(props.nowMs) ? props.nowMs : v.value.cursorMs)
const visible = computed(() => user.value?.segments?.find(w => contains(w, cursor.value)))
const fmt = ms => stamp(ms, props.tzMode)
const pct = v => v == null ? '—' : (100 * v).toFixed(3) + '%'
const sec = v => v == null ? '—' : v.toFixed(3) + ' s'
const selected = ref(null)
const table = ref(null)
let frame = 0
watch([() => props.snapshot, v], ([snap, state], prior) => {
  if (frame) cancelAnimationFrame(frame)
  frame = 0
  selected.value = null
  state.sync ??= true
  state.minOverlapSec ??= 0
  state.userId = user.value?.id ?? ''
  if (!tabs.value.some(([k]) => k === state.tab)) state.tab = 'timeline'
  if (!Number.isFinite(state.cursorMs) || !contains(snap, state.cursorMs)) state.cursorMs = snap.startMs
  if (prior?.[0] && prior[0] !== snap) {
    state.range = null
    state.resourceId = ''
  }
}, { immediate: true })
watch(() => v.value.userId, () => {
  if (selected.value?.userId !== v.value.userId) selected.value = null
})
function choose(id, resourceId = '') {
  v.value.userId = id
  v.value.resourceId = resourceId
  v.value.foldTracks = false
}
function seek(ms) {
  if (!Number.isFinite(ms)) return
  const s = v.value
  s.cursorMs = ms
  if (!frame && s.sync && !props.stale) frame = requestAnimationFrame(() => {
    frame = 0
    if (s.sync && !props.stale) emit('seek', s.cursorMs, s.userId, s.resourceId || '')
  })
}
function toggleSync() {
  const ms = cursor.value
  v.value.sync = !v.value.sync
  seek(ms)
}
function pick(w, focus = false, ms) {
  choose(w.userId, w.resourceId)
  selected.value = w
  if (!(span(w) > 0)) return
  if (focus) {
    v.value.range = focused(props.snapshot, w)
    v.value.tab = 'timeline'
    v.value.folded = false
  }
  seek(ms ?? midpoint(w))
}
function jumpGap() {
  const w = user.value.gaps.reduce((a, b) => !a || span(a) < span(b) ? b : a, null)
  if (w) pick({ ...w, userId: user.value.id, kind: 'gap' }, true)
}
function exportAll() {
  emit('exchange', 'export', table.value?.filteredIds() || (user.value ? [user.value.id] : []))
}
const root = ref(null)
let drag = null
function startDrag(e) {
  const el = root.value
  drag = { y: e.clientY, height: el.clientHeight, max: el.parentElement.clientHeight }
  e.currentTarget.setPointerCapture(e.pointerId)
}
function resize(e) {
  if (!drag) return
  v.value.full = v.value.folded = false
  v.value.height = Math.min(drag.max, Math.max(170, drag.height + drag.y - e.clientY))
}
onBeforeUnmount(() => { offLang(); if (frame) cancelAnimationFrame(frame) })
</script>

<template>
  <section ref="root" class="joint-results" data-i18n-skip :style="{ height: v.folded ? 'auto' : v.full ? '100%' : (v.height || 258) + 'px' }"
           @pointerdown.stop @mousedown.stop @wheel.stop @click.stop @dblclick.stop>
    <div class="jr-grip" @pointerdown.left.prevent="startDrag" @pointermove="resize" @lostpointercapture="drag = null" @dblclick="v.full = !v.full; v.folded = false"></div>
    <div class="jr-bar jr-tabs">
      <div class="seg" role="tablist">
        <button v-for="[key, title] in tabs" :key="key" class="sg" role="tab" :aria-selected="v.tab === key" :class="{ on:v.tab === key }"
                :data-joint-tab="key" @click="v.tab = key; v.folded = false">{{ title }}</button>
      </div>
      <select v-memo="[users, user?.id]" class="ci jr-user" :value="user?.id" :title="user?.id" @change="choose($event.target.value)">
        <option v-for="u in users" :key="u.id" :value="u.id">{{ u.name }} · {{ u.id }}</option>
      </select>
      <span v-if="stale" class="jr-warn">{{ T('结果已过期', 'Outdated') }}</span>
      <span class="jr-space"></span>
      <button class="btn" :disabled="stale" @click="toggleSync" :class="{on:sync}" :title="T('同步主时钟', 'Sync main clock')">
        <Icon :name="sync ? 'link-2' : 'unlink-2'" :size="13" />{{ sync ? T('同步', 'Sync') : T('预览', 'Preview') }}
      </button>
      <button class="btn" :disabled="stale" @click="emit('exchange','external')"><Icon name="file-import" :size="13" />{{ T('外部窗口','Reference') }}</button>
      <button class="btn" :disabled="stale" @click="exportAll"><Icon name="file-export" :size="13" />{{ T('导出', 'Export') }}</button>
      <button class="ibtn" :title="T('放大 / 还原','Maximize / Restore')" @click="v.full = !v.full; v.folded = false"><Icon :name="v.full ? 'minus' : 'plus'" :size="14" /></button>
      <button class="ibtn" :title="T('折叠 / 展开','Collapse / Expand')" @click="v.folded = !v.folded"><Icon :name="v.folded ? 'chevron-up' : 'chevron-down'" :size="14" /></button>
    </div>
    <template v-if="!v.folded && user">
      <div class="jr-bar jr-stats">
        <span :title="T('已知时段内的联合覆盖率 · 全时段覆盖率上下界','Known time ratio · Full bounds') + ' ' + pct(stats.lower) + ' – ' + pct(stats.upper)">{{ T('联合覆盖率', 'Joint coverage') }} <b>{{ pct(stats.ratio) }}</b></span>
        <span :title="T('至少两颗中继卫星同时覆盖的时长占比','Ratio over known time for N ≥ 2')">N ≥ 2 <b>{{ pct(stats.doubleRatio) }}</b></span>
        <button class="jr-link" :disabled="!stats.gapCount" :title="fmt(stats.gapStartMs) + ' – ' + fmt(stats.gapEndMs)" @click="jumpGap">{{ T('最长中断','Longest gap') }} <b>{{ sec(stats.longestGapSec) }}</b></button>
        <span>{{ T('中断次数','Gaps') }} <b>{{ stats.gapCount }}</b></span>
        <span>{{ T('未知时长','Unknown time') }} <b>{{ sec(stats.unknownSec) }}</b></span>
        <span class="jr-space"></span>
        <span v-if="visible">N <b>{{ visible.relayIds.length }}{{ visible.unknownIds.length ? '–' + (visible.relayIds.length + visible.unknownIds.length) : '' }}</b></span>
        <span>{{ tzTag(tzMode, cursor) }} <b>{{ fmt(cursor) }}</b></span>
      </div>
      <JointResultsTimeline v-if="v.tab === 'timeline'" :snapshot="snapshot" :groups="groups" :view="v" :range="range" :comparisons="comparisons"
        :tz-mode="tzMode" :cursor="cursor" :selected="selected" :t="T" :stale="stale"
        @pick="pick" @seek="seek" @choose="choose" @refine="emit('refine', range)" />
      <JointResultsTable v-else :key="v.tab" ref="table" :snapshot="snapshot" :groups="groups" :view="v" :comparisons="comparisons"
        :tz-mode="tzMode" :selected="selected" :t="T" :stale="stale" @pick="pick" @choose="choose" />
    </template>
    <div v-else-if="!v.folded" class="jr-bar">{{ T('暂无用户卫星。', 'No user satellites.') }}</div>
  </section>
</template>

<style scoped>
.joint-results { pointer-events:auto; position:relative; max-height:100%; min-width:0; display:flex; flex-direction:column; flex:none; overflow:hidden; background:var(--bg); color:var(--text); border-top:1px solid var(--border-strong); font:var(--fs-3) var(--font-ui); --h-ctl:22px; user-select:none; }
.jr-grip { flex:none; height:6px; cursor:ns-resize; background:var(--surface); touch-action:none; }
.jr-grip::before { content:""; display:block; width:44px; height:2px; margin:2px auto; background:var(--border-strong); }
.jr-grip:hover { background:color-mix(in srgb,var(--accent-ui) 22%,var(--surface)); }
.joint-results :deep(.jr-bar) { flex:none; display:flex; align-items:center; gap:5px; white-space:nowrap; padding:4px 9px; overflow-x:auto; border-bottom:1px solid var(--border); background:var(--surface); scrollbar-width:thin; }
.joint-results :deep(.jr-bar > *) { flex-shrink:0; }
.joint-results :deep(.jr-space) { flex:1; }
.joint-results :deep(.btn), .jr-tabs .sg { padding:0 8px; gap:4px; font-size:var(--fs-3); }
.joint-results :deep(.jr-warn) { color:var(--warn); }
.joint-results :deep(.jr-stats) { color:var(--text-muted); gap:15px; font-size:var(--fs-2); padding:5px 12px; }
.jr-stats b { color:var(--text); font:500 var(--fs-3) var(--font-mono); }
.jr-tabs .jr-user { flex:none; width:clamp(100px,14vw,240px); }
.joint-results :deep(.jr-link) { background:none; border:none; color:inherit; font:inherit; cursor:pointer; padding:0; }
.joint-results :deep(.jr-link:hover:not(:disabled)), .jr-link:hover:not(:disabled) b { color:var(--accent); }
.jr-stats > span:first-child b { color:var(--accent); }
</style>
