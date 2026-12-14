<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import AppDialog from './AppDialog.vue'
import { getLang, onLangChange } from '../shared/i18n/runtime.js'
import { batchTargets, runCoverageBatch } from '../viz/grd/batchExport.js'

const props = defineProps({ grd: Object, sat: Object, format: String, timeMs: Number })
defineEmits(['close'])
const language = ref(getLang())
const off = onLangChange(l => { language.value = l })
const t = (zh, en) => language.value === 'en' ? en : zh
const scope = ref('all'), names = ref([]), checked = ref(false)
const format = ref(props.format), naming = ref('antenna'), collision = ref('rename')
const zip = ref(false), split = ref(false), bore = ref(true), colors = ref('drawn'), digits = ref(6)
const satName = ref((props.sat.satName || '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 30) || 'SAT')
const adm = ref('G'), emiRcp = ref('E'), polarDisc = ref('C'), reason = ref('C'), tolerance = ref(0.1)
const targets = computed(() => batchTargets(props.sat, props.grd, scope.value, names.value))
const allowed = computed(() => targets.value.length && (format.value === 'kml' ||
  (/^[A-Z0-9]{1,3}$/.test(adm.value) && /^[\x20-\x7e]{1,30}$/.test(satName.value.trim()) &&
   Number.isFinite(tolerance.value) && tolerance.value >= 0)))
const busy = ref(false), status = ref(null), failure = ref(''), output = ref(''), epoch = ref('')
const pct = computed(() => {
  const s = status.value
  return s ? Math.min(100, (s.index + (s.beams && s.beam < s.beams ? s.beam / s.beams : 0)) / s.total * 100) : 0
})
let controller = null
function stop() { controller?.abort() }
onBeforeUnmount(() => { stop(); off() })
function showOutput() { window.api.files.open(output.value) }
function verify(response) {
  if (response?.locked) throw new Error(t('导出不可用', 'Export unavailable'))
  return response
}

async function start() {
  if (busy.value || !allowed.value) return
  busy.value = true
  controller = new AbortController()
  const signal = controller.signal
  status.value = null
  failure.value = output.value = epoch.value = ''
  const api = window.api.coverageBatch
  const options = {
    format: format.value, split: split.value, checked: checked.value, lang: language.value, naming: naming.value,
    colors: colors.value, digits: digits.value, bore: bore.value, collision: collision.value, zip: zip.value,
    adm: adm.value, emiRcp: emiRcp.value, polarDisc: polarDisc.value, reason: reason.value,
    tolerance: tolerance.value, satName: satName.value.trim(), stem: props.sat.satName + '_' + format.value
  }
  let token
  try {
    const session = verify(await api.begin(options))
    token = session.token
    if (!token || signal.aborted) return
    if (Number.isFinite(props.timeMs)) epoch.value = options.epoch = new Date(props.timeMs).toISOString()
    status.value = await runCoverageBatch({ grd: props.grd, targets: targets.value.slice(), options, signal,
      save: async (stem, bytes) => verify(await api.write(token, stem, bytes)),
      progress: s => { status.value = s }
    })
  } catch (e) { failure.value = e.message || String(e) }
  finally {
    if (token) {
      try {
        const receipt = verify(await api.end(token))
        if (receipt.count) output.value = receipt.dir
      } catch (e) {
        failure.value = e.message || String(e)
        if (options.zip && status.value) status.value.files = 0
      }
    }
    busy.value = false
    controller = null
  }
}
</script>

<template>
  <AppDialog :title="t('批量导出', 'Batch export') + ' · ' + sat.satName" :width="570" :closable="!busy" @close="$emit('close')">
    <fieldset class="batch" :disabled="busy">
      <label>{{ t('天线范围', 'Antennas') }}
        <select v-model="scope">
          <option value="all">{{ t('本星全部天线', 'All on this satellite') }}</option>
          <option value="manual">{{ t('指定天线', 'Selected antennas') }}</option>
          <option value="drawn">{{ t('已绘制的天线', 'Drawn antennas') }}</option>
        </select>
      </label>
      <label>{{ t('波束范围', 'Beams') }}
        <select v-model="checked">
          <option :value="false">{{ t('全部有效波束', 'All available beams') }}</option>
          <option :value="true">{{ t('已选波束', 'Checked beams') }}</option>
        </select>
      </label>
      <div v-if="scope === 'manual'" class="list">
        <label v-for="a in sat.antennas" :key="a.name"><input type="checkbox" v-model="names" :value="a.name">{{ a.name }}</label>
      </div>
      <label>{{ t('文件格式', 'File format') }}
        <select v-model="format"><option value="kml">KML</option><option value="gxt">ITU GXT</option></select>
      </label>
      <label>{{ t('命名规则', 'File name') }}
        <select v-model="naming">
          <option value="antenna">{{ t('天线名', 'Antenna') }}</option>
          <option value="full">{{ t('卫星名_天线名', 'Satellite_Antenna') }}</option>
        </select>
      </label>
      <label>{{ t('重名文件', 'Conflicts') }}
        <select v-model="collision">
          <option value="rename">{{ t('自动编号', 'Auto-number') }}</option>
          <option value="skip">{{ t('跳过并报告', 'Skip and report') }}</option>
        </select>
      </label>
      <label>{{ t('文件拆分', 'One file per') }}
        <select v-model="split" :title="format === 'gxt' ? t('每个文件最多包含 99 幅方向图', 'Up to 99 diagrams per file') : ''">
          <option :value="false">{{ t('按天线拆分', 'Antenna') }}</option>
          <option :value="true">{{ t('按波束拆分', 'Beam') }}</option>
        </select>
      </label>
      <template v-if="format === 'kml'">
        <label>{{ t('等值线配色', 'Line colors') }}
          <select v-model="colors">
            <option value="drawn">{{ t('当前配色', 'Current colors') }}</option>
            <option value="gradient">{{ t('增益渐变', 'Gain gradient') }}</option>
          </select>
        </label>
        <label>{{ t('坐标小数位数', 'Decimals') }}
          <select v-model.number="digits"><option v-for="n in [3,4,5,6,7,8]" :key="n" :value="n">{{ n }}</option></select>
        </label>
      </template>
      <template v-else>
        <label :title="t('sat_name，最多 30 个 ASCII 字符', 'sat_name, up to 30 ASCII characters')">{{ t('卫星网络名', 'Network name') }}
          <input v-model="satName" maxlength="30" pattern="[\x20-\x7e]{1,30}" required>
        </label>
        <label title="adm">{{ t('主管部门代码', 'Administration') }}
          <input v-model.trim="adm" maxlength="3" pattern="[A-Z0-9]{1,3}" required>
        </label>
        <label title="emi_rcp">{{ t('收发类型', 'Tx / Rx') }}
          <select v-model="emiRcp"><option value="E">{{ t('发射（E）', 'Transmit (E)') }}</option><option value="R">{{ t('接收（R）', 'Receive (R)') }}</option></select>
        </label>
        <label title="polar_disc">{{ t('极化类型', 'Polarization') }}
          <select v-model="polarDisc"><option value="C">{{ t('共极化（C）', 'Co-polar (C)') }}</option><option value="X">{{ t('交叉极化（X）', 'Cross-polar (X)') }}</option></select>
        </label>
        <label title="reason">{{ t('通知原因', 'Reason') }}
          <select v-model="reason"><option v-for="r in 'ACNBP'" :key="r">{{ r }}</option></select>
        </label>
        <label :title="t('仅在顶点数超限时简化等值线，设为 0 可关闭简化。坐标保留 4 位小数，电平相对于峰值。', 'Only over the point limit. Set 0 to disable. Four decimals, levels relative to peak.')">
          {{ t('简化容差 (km)', 'Tolerance km') }}<input v-model.number="tolerance" type="number" min="0" step="0.01" required>
        </label>
      </template>
      <label class="check"><input type="checkbox" v-model="bore">{{ t('包含波束峰值点', 'Include beam peaks') }}</label>
      <label class="check"><input type="checkbox" v-model="zip">{{ t('ZIP 打包', 'ZIP archive') }}</label>
    </fieldset>
    <div v-if="status" class="summary">
      <progress :value="pct" max="100"></progress>
      <div v-if="busy">{{ status.label }}　{{ status.beam }} / {{ status.beams }}</div>
      <div>{{ status.cancelled ? t('已取消', 'Cancelled') : '' }}　{{ t('天线', 'Antennas') }} {{ status.index }} / {{ status.total }}　{{ t('文件', 'Files') }} {{ status.files }}　{{ t('错误', 'Errors') }} {{ status.errors.length }}　<template v-if="status.simplified">{{ t('简化波束', 'Simplified beams') }} {{ status.simplified }}</template></div>
      <div v-if="epoch">{{ epoch }}</div>
      <div v-if="status.nonGain" class="errors">{{t('GXT 中以非增益指标表示的相对电平','GXT includes relative non-gain fields')}} · {{status.nonGain}}</div>
      <div v-if="status.errors.length" class="errors"><div v-for="(line, i) in status.errors" :key="i">{{ line }}</div></div>
    </div>
    <div v-if="failure" class="errors" role="alert">{{ failure }}</div>
    <template #footer>
      <div class="adlg-ft-l">
        <button v-if="output" class="btn" type="button" :title="output" @click="showOutput">{{ t('打开目录', 'Open folder') }}</button>
        <span v-else>{{ t('天线', 'Antennas') }} {{ targets.length }} / {{ sat.antennas.length }}</span>
      </div>
      <button v-if="busy" type="button" class="btn" @click="stop">{{ t('取消', 'Cancel') }}</button>
      <template v-else>
        <button type="button" class="btn" @click="$emit('close')">{{ t('关闭', 'Close') }}</button>
        <button type="button" class="btn primary" :disabled="!allowed" @click="start">{{ t('选择目录并导出…', 'Choose folder and export…') }}</button>
      </template>
    </template>
  </AppDialog>
</template>

<style scoped>
.batch { border: 0; margin: 0; padding: 0; min-width: 0; display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 9px 16px; }
.batch label { display: flex; gap: 6px; align-items: center; min-width: 0; font-size: var(--fs-3); }
.batch > label:not(.check) { display: grid; grid-template-columns: 86px minmax(0,1fr); color: var(--text-muted); }
.batch select, .batch input:not([type=checkbox]) { min-width: 0; width: 100%; height: 26px; padding-left: 6px; font-size: var(--fs-3); border: 1px solid var(--field-border); border-radius: var(--r-ctl); background-color: var(--field-bg); color: var(--text); }
.batch input:invalid { border-color: var(--danger); }
.list { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 6px; border: 1px solid var(--border); max-height: 150px; overflow: auto; overflow-wrap: anywhere; padding: 8px; }
.summary { margin-top: 10px; font-size: var(--fs-3); color: var(--text-muted); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.summary progress { width: 100%; height: 8px; accent-color: var(--accent); }
.errors { overflow: auto; max-height: 126px; margin-top: 6px; color: var(--danger); overflow-wrap: anywhere; }
@media (max-width: 550px) { .batch, .list { grid-template-columns: minmax(0,1fr); } }
</style>
