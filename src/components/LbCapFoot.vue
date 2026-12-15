<script setup>
import { computed, ref, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
// 链路表（链路表/发信站群/收信站群/星间链路群）分区脚注，四窗共用：「核心计算结果」按选中行顺序叠加。
// 存在意义：结果列多了要横滚才看得全，而用户看的往往就是刚点的那一行——
// 于是把该行的结果（口径/列序同「结果列」勾选）就地摊平在表脚，点哪行看哪行，不动表也不横滚。
// ★ 原先这里还有上一行「容量汇总」，2026-10-16 起搬进独立弹窗（功能区「导出 › 容量」，见 LbCapDialog）：
//   那一行把各转发器的功率带宽直接相加（多星时不对应任何一只转发器的功带平衡），也没有可用资源可对照。
// 样式见 styles/lbworkbench.css（.lbx-capblk / .lbx-rowline）。
const props = defineProps({
  // 单行兼容接口 { no, name, err, items:[{ key, label, value, unit, tip, bad }] }；null = 不出读数行
  readout: { type: Object, default: null },
  readouts: { type: Array, default: null },
  rowTitle: { type: String, default: '选中行的计算结果，按表格行序显示（指标随「结果列」勾选）' }
})

// 标签与数值分别取最大宽度，让同一列的数值起点一致。被测元素保留内容宽度，
// 字号、语言或单位变化时由 ResizeObserver 重新测量。
const rows = computed(() => props.readouts || (props.readout ? [props.readout] : []))
const gridEl = ref(null)
let ro = null
function measure() {
  const g = gridEl.value
  if (!g) return
  let labelW = 0, valueW = 0
  const lines = g.querySelectorAll('.lbx-rr-grid')
  const limit = Math.min(lines.length, 4)
  for (let i = 0; i < limit; i++) {
    for (const it of lines[i].querySelectorAll('.lbx-rr-i')) {
      const l = it.querySelector('.lbx-rr-l'), v = it.querySelector('.lbx-rr-v')
      labelW = Math.max(labelW, l?.offsetWidth || 0)
      valueW = Math.max(valueW, v?.offsetWidth || 0)
    }
  }
  const headW = Math.max(148, g.querySelector('.lbx-cap-t')?.offsetWidth || 0)
  // 8px 引导线、两道 5px 间距，另留 1px 给取整误差。
  g.style.setProperty('--lbx-rr-w', (labelW + valueW + 8 + 10 + 1) + 'px')
  g.style.setProperty('--lbx-rr-value-w', valueW + 'px')
  g.style.setProperty('--lbx-rr-head-w', headW + 'px')
}
function observe() {
  if (!ro) return
  ro.disconnect()
  const g = gridEl.value
  if (!g) return
  const title = g.querySelector('.lbx-cap-t')
  if (title) ro.observe(title)
  const firstLine = g.querySelector('.lbx-rr-grid')
  if (firstLine) for (const el of firstLine.querySelectorAll('.lbx-rr-l, .lbx-rr-v')) ro.observe(el)
}
onMounted(() => { ro = new ResizeObserver(measure); nextTick(() => { observe(); measure() }) })
onBeforeUnmount(() => { if (ro) { ro.disconnect(); ro = null } })
watch(rows, () => nextTick(() => { observe(); measure() }))
</script>

<template>
  <div v-if="rows.length" ref="gridEl" class="lbx-capblk lbx-capfoot">
    <!-- 左栏＝标题 + 行号/站对（定宽），右栏＝指标网格：等宽格「标签…数值」，次序同「结果列」 -->
    <div v-for="readout in rows" :key="readout.rowId || readout.no" class="lbx-rowline" :title="rowTitle">
      <div class="lbx-rr-hd">
        <span class="lbx-cap-t">核心计算结果</span>
        <span class="lbx-rr-id" :title="readout.name || ''"><b class="lbx-rr-no">#{{ readout.no }}</b><em v-if="readout.name" data-i18n-skip>{{ readout.name }}</em></span>
      </div>
      <div v-if="readout.err" class="lbx-rr-err">{{ readout.err }}</div>
      <div v-else-if="readout.items.length" class="lbx-rr-grid">
        <span v-for="it in readout.items" :key="it.key" class="lbx-rr-i" :title="it.tip">
          <span class="lbx-rr-l">{{ it.label }}</span><span class="lbx-rr-ld"></span>
          <span class="lbx-rr-v" :class="{ bad: it.bad }">{{ it.value }}<i v-if="it.unit">{{ it.unit }}</i></span>
        </span>
      </div>
      <span v-else class="lbx-rr-none">{{ readout.loading ? '计算中…' : '该行尚未计算' }}</span>
    </div>
  </div>
</template>
