<script setup>
// 表选项（对地 / 对星共用一套）：显示列 / 波束筛选 / 过滤 / 参数计算。
// 指向误差不在这里 —— 它属于城市设置（SATSOFT Cities 页）；对星表没有城市，仍留在本对话框。
// opts 是调用方传进来的响应式对象，这里直接改它（调用方的镜像 watcher 负责发回主窗口）。
import { ref, computed, watch } from 'vue'
import { useCheckList } from '../shared/ui/useCheckList.js'
import { filterBeamsByQuery, beamSelOn, beamSelIdsOf, normBeamSel } from '../viz/grd/usePerfTable.js'
import PwDialog from './PwDialog.vue'

const props = defineProps({
  title: { type: String, default: '性能表选项' },
  sub: { type: String, default: '' },
  opts: { type: Object, required: true },
  colDefs: { type: Array, required: true },
  colGroups: { type: Array, required: true },
  ctxBeams: { type: Array, default: () => [] },
  unitChoice: { type: Boolean, default: false },    // 对地表有 Parameter 单位（dB / 功率 / 电压）
  pointing: { type: Boolean, default: false },      // 对星表：指向误差留在这里
  thresholdLabel: { type: String, default: '方向性门限' }
})
const emit = defineEmits(['close', 'reset'])
const o = computed(() => props.opts)
const colDef = (k) => props.colDefs.find((c) => c.key === k)
const colLabel = (k) => { const c = colDef(k); return c ? c.label + (c.unit ? '(' + c.unit + ')' : '') : k }
const colNa = (k) => { const c = colDef(k); return !!(c && c.na) }

// 波束筛选：点 / 按住拖刷 / Shift 连选 / 键盘（shared/ui/useCheckList.js）
const beamQuery = ref('')
const bEl = ref(null)
const bRows = computed(() => filterBeamsByQuery(props.ctxBeams, beamQuery.value))
const allBi = () => props.ctxBeams.map((b) => b.bi)
const bp = useCheckList({
  rows: () => bRows.value,
  idOf: (b) => b.bi,
  isOn: (bi) => beamSelOn(o.value, bi),
  current: () => beamSelIdsOf(o.value, allBi()),
  commit: (ids) => { o.value.beamSel = normBeamSel(allBi(), [...new Set(ids)]) },
  el: () => bEl.value
})
watch(() => props.ctxBeams, () => bp.reset())
const isOn = (bi) => beamSelOn(o.value, bi)
</script>

<template>
  <PwDialog :title="title" :sub="sub" :width="700" @close="emit('close')">
    <div class="po-body">
      <section class="po-card po-cols">
        <div class="po-ct">显示列</div>
        <div class="po-scroll">
          <div v-for="g in colGroups" :key="g.title" class="po-grp">
            <div class="po-gt">{{ g.title }}</div>
            <label v-for="k in g.keys" :key="k" class="po-ck" :title="colDef(k)?.tip" :class="{ dis: colNa(k) }">
              <input type="checkbox" v-model="o.cols[k]" :disabled="colNa(k)" />
              <span>{{ colLabel(k) }}<em v-if="colNa(k)"> *</em></span>
            </label>
          </div>
        </div>
      </section>
      <div class="po-right">
        <section v-if="ctxBeams.length > 1" class="po-card">
          <div class="po-ct">波束筛选</div>
          <input class="ci bq search-field" v-model="beamQuery" placeholder="搜索：波束名，或序号 1-62、1,3,5、1-10,20-30" />
          <div ref="bEl" class="bplist" :class="{ painting: bp.painting.value }" tabindex="0" title="单击切换选择，拖动批量选择，Shift 连选，Ctrl+A 全选" @keydown="bp.onKey">
            <div class="brow ball" @mousedown="bp.onHeadDown">
              <input type="checkbox" :checked="bp.allOn()" :indeterminate.prop="bp.anyOn() && !bp.allOn()" />
              <span class="balln">{{ beamQuery.trim() ? '(全选搜索结果)' : '(全选)' }}</span>
              <span class="bpk">{{ bp.onCount.value }}/{{ ctxBeams.length }}</span>
            </div>
            <div v-for="(b, i) in bRows" :key="b.seq" class="brow bitem" :class="{ on: isOn(b.bi), cur: bp.cur.value === i }" @mousedown="bp.onRowDown($event, i)">
              <input type="checkbox" :checked="isOn(b.bi)" />
              <span class="bseq">{{ b.seq }}</span>
              <span class="pbnm" :title="b.name" data-i18n-skip>{{ b.name }}</span>
              <span class="bpk">{{ b.peakDb == null ? '—' : b.peakDb.toFixed(1) }}</span>
            </div>
            <div v-if="!bRows.length" class="empty">无匹配波束</div>
          </div>
        </section>
        <section class="po-card">
          <div class="po-ct">过滤</div>
          <label class="po-chk"><input type="checkbox" v-model="o.filterOn" /><span>隐藏低于门限的记录</span></label>
          <div class="po-row"><label>{{ thresholdLabel }}</label><input class="ci" type="number" step="0.5" v-model.lazy.number="o.minDir" :disabled="!o.filterOn" /><span class="u">dB</span></div>
        </section>
        <section class="po-card">
          <div class="po-ct">电平计算</div>
          <label class="po-chk"><input type="checkbox" v-model="o.sameAsAnt" /><span>沿用天线设置</span></label>
          <template v-if="!o.sameAsAnt">
            <div class="po-row"><label>极化分量</label><select v-model="o.pol" title="P1 和 P2 为方向图中的两个极化分量，RSS 为两分量的功率合成"><option value="P1">第一分量（P1）</option><option value="P2">第二分量（P2）</option><option value="RSS">双极化合成（RSS）</option><option value="P1/P2">极化比 P1/P2</option><option value="P2/P1">极化比 P2/P1</option></select></div>
            <div v-if="unitChoice" class="po-row"><label>单位</label><span role="radiogroup" class="seg seg2"><button type="button" role="radio" :aria-checked="!!(o.unit === 'dB')" class="sg" :class="{ on: o.unit === 'dB' }" @click="o.unit = 'dB'">dB</button><button type="button" role="radio" :aria-checked="!!(o.unit === 'power')" class="sg" :class="{ on: o.unit === 'power' }" @click="o.unit = 'power'">功率</button><button type="button" role="radio" :aria-checked="!!(o.unit === 'voltage')" class="sg" :class="{ on: o.unit === 'voltage' }" @click="o.unit = 'voltage'">电压</button></span></div>
            <div class="po-row"><label>路径损耗</label><select v-model="o.pathLoss"><option value="none">无</option><option value="relative">相对衰减 (h/Rs)²</option><option value="absolute">功率通量密度</option></select></div>
            <div class="po-row"><label>增益偏置</label><input class="ci" type="number" step="0.5" v-model.lazy.number="o.gainOffset" /><span class="u">dB</span></div>
          </template>
        </section>
        <section class="po-card">
          <div class="po-ct">交叉极化载干比（Xpol C/I）</div>
          <div class="po-row"><label>共极化</label><select v-model="o.coPol" title="自动选择每个波束峰值处功率较大的分量，也可指定 P1 或 P2"><option value="auto">自动</option><option value="P1">P1</option><option value="P2">P2</option></select></div>
          <label class="po-chk" title="线极化：按极化椭圆倾角 τ 旋转后取 E1/E2（E1 = P1·cosτ + P2·sinτ，SATSOFT §3.4.5）；自动 = 各波束峰值处的倾角。圆极化不旋转"><input type="checkbox" :checked="o.polAuto !== false" @change="o.polAuto = $event.target.checked" /><span>自动旋转</span></label>
          <div class="po-row"><label>旋转角 τ</label><input class="ci" type="number" step="any" v-model.lazy.number="o.polTauDeg" :disabled="o.polAuto !== false" title="相对共极化轴的线极化旋转角" /><span class="u">°</span></div>
        </section>
        <section v-if="pointing" class="po-card">
          <div class="po-ct">指向误差（全幅）</div>
          <div class="po-row"><label>方位角 Az</label><input class="ci" type="number" step="any" min="0" v-model.lazy.number="o.pointAz" /><span class="u">°</span></div>
          <div class="po-row"><label>俯仰角 El</label><input class="ci" type="number" step="any" min="0" v-model.lazy.number="o.pointEl" /><span class="u">°</span></div>
          <div class="po-row"><label>偏航角 Yaw</label><input class="ci" type="number" step="any" min="0" v-model.lazy.number="o.pointYaw" /><span class="u">°</span></div>
        </section>
      </div>
    </div>
    <template #foot>
      <button type="button" class="po-reset btn" title="将本表选项恢复为默认值" @click="emit('reset')">恢复默认</button>
      <button type="button" class="save btn primary" @click="emit('close')">完成</button>
    </template>
  </PwDialog>
</template>
