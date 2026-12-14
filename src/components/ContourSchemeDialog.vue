<script setup>
import { computed, ref, shallowRef, onBeforeUnmount, watch } from 'vue'
import AppDialog from './AppDialog.vue'
import { byLang } from '../shared/i18n/lang.js'
import { onLangChange } from '../shared/i18n/runtime.js'
import { showExported } from '../stores/statusMsg.js'
import { ALL, LEVEL, GLOBAL, DISPLAY, COMPUTE, ROW, DEFAULT_FIELDS, BUILTINS,
  selectFields, validateScheme, builtinScheme } from '../viz/grd/contourScheme.js'

const { grd } = defineProps({ grd: { type: Object, required: true } })
const emit = defineEmits(['close'])
const lang = ref(0)
onBeforeUnmount(onLangChange(() => { lang.value++ }))
function tr(zh, en) { void lang.value; return byLang(zh, en) }
const labels = {
  v: ['电平数值', 'Levels (dB)'], name: ['电平名称', 'Level names'], color: ['填充颜色', 'Fill colors'],
  lineColor: ['线条颜色', 'Line colors'], dash: ['线型', 'Line styles'], width: ['线宽', 'Line widths'],
  fillAlpha: ['填充不透明度', 'Fill opacity'], generator: ['电平生成与配色', 'Generator & palette'],
  locked: ['颜色锁定', 'Color locks'], lineSet: ['独立线色', 'Separate line colors'],
  pol: ['极化分量', 'Polarization'], ctype: ['电平基准', 'Level reference'], refDb: ['参考电平', 'Reference (dB)'],
  labelAbs: ['标注绝对电平', 'Absolute labels'], gainOffset: ['增益偏置', 'Gain offset'], pathLoss: ['路径损耗', 'Path loss'],
  whitDens: ['插值倍数', 'Whittaker interpolation factor'], lineWidth: ['默认线宽', 'Default width'],
  lineStyle: ['默认线型', 'Default style'], lineAlpha: ['线条不透明度', 'Line opacity'],
  line: ['显示等值线', 'Show contours'], fill: ['按电平分区填色', 'Show fill'], alpha: ['填充不透明度', 'Fill opacity'],
  showVal: ['等值线标注', 'Contour labels'], valSize: ['标签字号', 'Label size'], valColor: ['标签颜色', 'Label color'],
  labelMode: ['标注方式', 'Placement'], labelGap: ['标注间距', 'Interval'], labelWithName: ['电平值与名称', 'Value and name'],
  fontBold: ['粗体', 'Bold'], showName: ['波束名', 'Beam name'], nameSize: ['波束名字号', 'Name size'],
  nameColor: ['波束名颜色', 'Name color'], showPeak: ['峰值电平', 'Peak level'], peakSize: ['峰值字号', 'Peak size'],
  peakColor: ['峰值颜色', 'Peak color'], showBore: ['峰值点', 'Peak point'], boreSize: ['峰值点大小', 'Point size'],
  boreColor: ['峰值点颜色', 'Point color'],
  standard: ['标准彩色', 'Standard color'], report: ['黑白技术报告', 'Monochrome report'],
  contrast: ['高对比度', 'High contrast'], minimal: ['简洁等值线', 'Minimal contours']
}
const groups = [
  { title: ['电平', 'Levels'], keys: LEVEL },
  { title: ['显示', 'Display'], keys: DISPLAY },
  { title: ['计算', 'Calculation'], keys: COMPUTE },
  { title: ['全局标注 · 对地与对星', 'Global labels · ground and shell'], keys: GLOBAL }
]
const shortcuts = [
  [DEFAULT_FIELDS, '仅显示样式', 'Styles only'], [LEVEL, '仅电平', 'Levels only'],
  [COMPUTE, '仅计算参数', 'Calculation only'], [ALL, '全选', 'All'], [[], '清空', 'Clear']
]

const error = ref(''), savedCount = ref(null)
const antennas = computed(() => grd.antList())
const key = ref(grd.active.value)
const templateId = ref(''), name = ref(''), loadedFile = shallowRef(null), filePicker = ref()
const source = shallowRef(null), fields = ref([]), match = ref('order')
const targets = ref([]), search = ref('')
const chosen = computed(() => new Set(targets.value))
const templates = shallowRef([])
const storageKey = 'satsim.grd.contourTemplates.v2'
try {
  const items = JSON.parse(localStorage.getItem(storageKey) || '[]')
  templates.value = items.map(x => ({ id: x.id, name: x.name, scheme: validateScheme(x.scheme) }))
} catch { error.value = tr('本地模板读取失败', 'Cannot load local templates') }
const userTemplate = computed(() => templates.value.find(x => x.id === templateId.value))
const fromAntenna = computed(() => !templateId.value)
const has = k => !!source.value?.fields.includes(k)
const canValue = computed(() => has('v') && has('ctype') && (source.value.ctype !== 'relInput' || has('refDb')) &&
  !fields.value.includes('v') && fields.value.some(k => ROW.includes(k)))
watch(canValue, ok => { if (!ok) match.value = 'order' })
const hasAntFields = computed(() => fields.value.some(k => !GLOBAL.includes(k)))
const tree = computed(() => {
  const q = search.value.toLowerCase().trim()
  const groups = new Map()
  for (const a of antennas.value) {
    if (fromAntenna.value && key.value === a.key) continue
    if (q && !(a.sat + ' ' + a.ant).toLowerCase().includes(q)) continue
    const folder = a.key.split('|')[0]
    if (!groups.has(folder)) groups.set(folder, { folder, name: a.sat, rows: [] })
    groups.get(folder).rows.push(a)
  }
  return [...groups.values()]
})
function setTargets(rows, on) {
  const next = new Set(targets.value)
  for (const a of rows) on ? next.add(a.key) : next.delete(a.key)
  targets.value = [...next]
}
function choose(same) {
  const folder = key.value.split('|')[0]
  targets.value = tree.value.filter(g => same == null || (g.folder === folder) === same).flatMap(g => g.rows.map(a => a.key))
}
function select(keys) { fields.value = keys.filter(has) }
function toggleGroup(keys, on) {
  const selected = new Set(fields.value)
  for (const k of keys.filter(has)) on ? selected.add(k) : selected.delete(k)
  fields.value = [...selected]
}
function preview(k) {
  const obj = source.value
  if (!has(k)) return ''
  const value = ROW.includes(k) ? (obj.builtin || obj.levels.map(l => l[k])) : GLOBAL.includes(k) ? obj.disp[k] : obj[k]
  return tr(...labels[k]) + ' · ' + JSON.stringify(value).slice(0, 1000)
}
let ticket = 0
onBeforeUnmount(() => { ticket++ })
async function changeSource(reset = true) {
  const my = ++ticket
  if (reset) error.value = ''
  savedCount.value = null
  source.value = null
  match.value = 'order'
  try {
    const id = templateId.value
    const next = fromAntenna.value ? await grd.readScheme(key.value) :
      id === 'file' ? loadedFile.value.scheme : userTemplate.value?.scheme || builtinScheme(id)
    if (my !== ticket) return
    source.value = next
    select(DEFAULT_FIELDS)
    if (fromAntenna.value) targets.value = targets.value.filter(k => k !== key.value)
    else if (!targets.value.length && grd.active.value) targets.value = [grd.active.value]
    name.value = userTemplate.value?.name || (id === 'file' ? loadedFile.value.name : '')
  } catch (e) { if (my === ticket) error.value = e.message }
}
changeSource(false)
function run(fn) {
  error.value = ''
  savedCount.value = null
  Promise.resolve().then(fn).catch(e => { error.value = e.message || String(e) })
}
function apply() {
  run(() => {
    const n = grd.applySchemeTo(targets.value, { source: source.value, fields: fields.value, match: match.value,
      sourceKey: fromAntenna.value ? key.value : null })
    savedCount.value = n
  })
}
function selected() { return selectFields(source.value, fields.value) }
function update(list) {
  localStorage.setItem(storageKey, JSON.stringify(list))
  templates.value = list
}
function save(rename) {
  run(() => {
    const title = name.value.trim()
    const id = rename ? templateId.value : crypto.randomUUID()
    if (!title || templates.value.some(x => x.name === title && x.id !== id)) throw new Error(tr('模板名为空或重复', 'Empty or duplicate name'))
    const item = { id, name: title, scheme: rename ? userTemplate.value.scheme : selected() }
    update(rename ? templates.value.map(x => x.id === id ? item : x) : [...templates.value, item])
    templateId.value = id
    if (!rename) changeSource()
  })
}
function remove() {
  run(() => {
    update(templates.value.filter(x => x.id !== templateId.value))
    templateId.value = ''
    changeSource()
  })
}
function openFile(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  run(async () => {
    if (file.size > 4194304) throw new Error(tr('文件超过 4 MiB', 'File exceeds 4 MiB'))
    const scheme = validateScheme(JSON.parse(await file.text()))
    loadedFile.value = { scheme, name: file.name.replace(/\.json$/i, '') }
    templateId.value = 'file'
    changeSource()
  })
}
function saveFile() {
  run(async () => {
    const base = (name.value.trim() || 'contours').replace(/[\\/:*?"<>|]+/g, '_')
    const result = await window.api.exportFile({ defaultName: base + '.json', data: JSON.stringify(selected(), null, 2),
      filters: [{ name: 'JSON', extensions: ['json'] }] })
    if (result?.ok) showExported(result.path || result.filePath)
    else if (!result?.canceled) throw new Error(result?.error || tr('导出失败', 'Export failed'))
  })
}
</script>

<template>
  <AppDialog :title="tr('等值线方案','Contour schemes')" :width="950" layer="pop" dialog-class="contour-schemes" @close="emit('close')">
    <div class="cs" data-i18n-skip>
      <div class="bar">
        <label>{{ tr('源天线','Source') }}</label>
        <select v-model="key" class="grow" @change="templateId = ''; changeSource()">
          <option v-for="a in antennas" :key="a.key" :value="a.key">{{ a.sat }} / {{ a.ant }}</option>
        </select>
        <label>{{ tr('方案','Scheme') }}</label>
        <select v-model="templateId" class="grow" @change="changeSource()">
          <option value="">{{ tr('源天线设置','Antenna settings') }}</option>
          <option v-if="loadedFile" value="file">{{ loadedFile.name }}.json</option>
          <optgroup :label="tr('内置','Built-in')"><option v-for="id in BUILTINS" :key="id" :value="id">{{ tr(...labels[id]) }}</option></optgroup>
          <optgroup v-if="templates.length" :label="tr('用户模板','My templates')"><option v-for="x in templates" :key="x.id" :value="x.id">{{ x.name }}</option></optgroup>
        </select>
        <input ref="filePicker" hidden type="file" accept=".json" @change="openFile" />
        <button class="btn" @click="filePicker.click()">{{ tr('载入 JSON','Load JSON') }}</button>
        <button class="btn" :disabled="!fields.length || !source" @click="saveFile">{{ tr('导出所选','Save selected') }}</button>
      </div>
      <div class="bar">
        <label>{{ tr('用户模板','My templates') }}</label>
        <input v-model="name" type="text" maxlength="100" class="grow" :placeholder="tr('模板名','Template name')" />
        <button class="btn" :disabled="!source || !fields.length || !name.trim()" @click="save(false)">{{ tr('保存所选为模板','Save selection as template') }}</button>
        <button class="btn" :disabled="!userTemplate || !name.trim()" @click="save(true)">{{ tr('重命名','Rename') }}</button>
        <button class="btn" :disabled="!userTemplate" @click="remove">{{ tr('删除','Delete') }}</button>
      </div>
      <div class="layout">
        <div class="options">
          <div class="bar">
            <button v-for="[keys, zh, en] in shortcuts" :key="en" class="btn" :disabled="keys.length > 0 && !keys.some(has)" @click="select(keys)">{{ tr(zh,en) }}</button>
            <span class="right">{{ fields.length }} / {{ source?.fields.length || 0 }}</span>
          </div>
          <fieldset v-for="group in groups" :key="group.title[0]" :disabled="!group.keys.some(has)">
            <legend>
              <label>
                <input type="checkbox" :checked="group.keys.some(has) && group.keys.filter(has).every(k => fields.includes(k))"
                  :indeterminate="group.keys.some(k => fields.includes(k)) && !group.keys.filter(has).every(k => fields.includes(k))"
                  @change="toggleGroup(group.keys, $event.target.checked)" />
                {{ tr(...group.title) }}
              </label>
            </legend>
            <div class="fields">
              <label v-for="k in group.keys" :key="k" :class="{ missing: !has(k) }" :title="preview(k)">
                <input type="checkbox" v-model="fields" :value="k" :disabled="!has(k)" />{{ tr(...labels[k]) }}
              </label>
            </div>
          </fieldset>
        </div>
        <div class="destination">
          <div class="bar">
            <strong>{{ tr('目标天线','Targets') }} · {{ targets.length }}</strong>
            <select v-model="match" class="right" :title="tr('按数值匹配需包含源电平和电平基准','Value matching requires levels and reference type')">
              <option value="order">{{ tr('按电平顺序','By order') }}</option>
              <option value="value" :disabled="!canValue">{{ tr('按电平数值','By level') }}</option>
            </select>
          </div>
          <input type="search" v-model="search" :placeholder="tr('搜索卫星 / 天线','Find satellite / antenna')" />
          <div class="bar">
            <button class="btn" @click="choose()">{{ tr('全选','All') }}</button>
            <button class="btn" @click="choose(true)">{{ tr('同一卫星','Same sat.') }}</button>
            <button class="btn" @click="choose(false)">{{ tr('其他卫星','Other sats.') }}</button>
            <button class="btn" @click="targets = []">{{ tr('清空','Clear') }}</button>
          </div>
          <div class="tree">
            <details v-for="g in tree" :key="g.folder" open>
              <summary>
                <input type="checkbox" :checked="g.rows.every(a => chosen.has(a.key))"
                  :indeterminate="g.rows.some(a => chosen.has(a.key)) && !g.rows.every(a => chosen.has(a.key))"
                  @change="setTargets(g.rows, $event.target.checked)" /> {{ g.name }} · {{ g.rows.length }}
              </summary>
              <label v-for="a in g.rows" :key="a.key" :title="a.ant" :class="{ chosen: chosen.has(a.key) }">
                <input type="checkbox" v-model="targets" :value="a.key" /><span>{{ a.ant }}</span>
              </label>
            </details>
          </div>
        </div>
      </div>
    </div>
    <template #footer>
      <div class="adlg-ft-l" data-i18n-skip>
        <button class="btn" :disabled="!grd.canUndoScheme.value" @click="grd.undoScheme(); savedCount = null; error = ''">{{ tr('撤销上次应用','Undo last apply') }}</button>
        <span v-if="error" role="alert" class="error">{{ error }}</span>
        <span v-else-if="savedCount !== null">{{ tr('已应用','Applied') }} · {{ savedCount }} {{ tr('副天线','antennas') }}{{ fields.some(k => GLOBAL.includes(k)) ? tr(' · 全局标注',' · Global labels') : '' }}</span>
      </div>
      <button class="btn" @click="emit('close')">{{ tr('关闭','Close') }}</button>
      <button class="btn primary" :disabled="!source || !fields.length || (hasAntFields && !targets.length)" @click="apply">{{ tr('应用','Apply') }}</button>
    </template>
  </AppDialog>
</template>

<style scoped>
.cs { font-size: var(--fs-3); }
.cs, .destination, .options { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.btn { font-size: var(--fs-3); white-space: nowrap; }
.cs .btn { padding: 0 9px; height: 26px; }
.grow { flex: 1 1 115px; }
.right { margin-left: auto; }
.cs select, .cs input:is([type=text],[type=search]) { height: 26px; min-width: 0; color: var(--text); background: var(--field-bg); border: 1px solid var(--field-border); border-radius: var(--r-ctl); padding: 0 7px; font: inherit; }
.layout { display: grid; grid-template-columns: minmax(0,1.86fr) minmax(260px,1fr); gap: 14px; border-top: 1px solid var(--border); margin-top: 4px; padding-top: 10px; }
fieldset { min-width: 0; padding: 3px 10px 7px; border: 1px solid var(--border); border-radius: var(--r-ctl); margin: 0; }
legend { padding: 0 5px; font-weight: 600; }
.fields { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 2px 8px; }
.cs label { display: flex; gap: 6px; align-items: center; min-height: 22px; }
label:has(input), summary { cursor: pointer; }
.missing, fieldset:disabled legend { color: var(--text-faint); }
.cs input[type=checkbox] { margin: 0; flex: none; }
.tree { flex: 1; height: 0; min-height: 185px; overflow: auto; border: 1px solid var(--border); border-radius: var(--r-ctl); }
.tree summary { padding: 4px 6px; background: var(--surface-2); font-weight: 600; overflow-wrap: anywhere; }
.tree input { vertical-align: middle; }
.tree label { padding: 2px 8px 2px 27px; }
.tree label:hover, .fields label:not(.missing):hover { background: var(--wash-hover); }
.tree span { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.chosen { background: color-mix(in srgb, var(--accent-ui) 12%, transparent); }
.error { color: var(--danger); overflow-wrap: anywhere; }
@media (max-width: 860px) { .fields { grid-template-columns: repeat(2,minmax(0,1fr)); } }
@media (max-width: 680px) { .layout { grid-template-columns: 1fr; } .tree { height: 200px; } }
</style>
