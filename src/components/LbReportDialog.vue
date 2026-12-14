<script setup>
// 「导出报告」对话框（GSO / NGSO / 再生式三窗共用）。
//
// 它管两件事：① 封面与页眉页脚要写的那几行元信息（报告编号 / 项目 / 编制单位 / 编制·校核·审核 /
// 密级），② 这一次导出的口径（出哪几种文件、带不带图）。元信息按窗口记在本地，下次打开就在——
// 同一个项目的报告要连着出好几份，每份都重填一遍编号和单位是不能忍的。
//
// 报告语言独立于平台语言；工程师可以使用熟悉的界面，向客户出具另一种语言的报告。
import { reactive, ref, computed, watch, onBeforeUnmount } from 'vue'
import Icon from './Icon.vue'
import AppDialog from './AppDialog.vue'
import { DOC_FIELDS, defaultDocInfo, schemeOf, schemeName, schemeSub, translate, reportTitlePinKey, resolveReportTitle, pinReportTitle } from '../shared/lbReport.js'
import { slaReportTitle } from '../shared/lbSlaReport.js'
import { capReportTitle } from '../shared/lbCapReport.js'
import { reportClassification } from '../shared/lbReportDiagnostics.js'
import { REPORT_FONT_DEF, reportFontOf, normReportFontSel, reportFontOptions, composeReportFonts, reportFontLabel } from '../shared/lbReportFont.js'
// 台标的栅格化与存取（2026-09-16 从本文件搬进 shared/reportLogo.js，零行为改动）：
// 空间态势报告那个导出对话框要用同一枚台标——它存的是全局键，抄一份必然漂移。
import { fileToPng, urlToPng, saveLogo, loadLogo, createLogoSelection } from '../shared/reportLogo.js'
import appLogoUrl from '../assets/logo.png'

const props = defineProps({
  open: { type: Boolean, default: false },
  // 'full' = 链路预算报告（原样）；'sla' = 独立的《服务等级指标（SLA）》报告：
  // 不取图、没有「含服务等级指标」那个开关，标题另走 slaReportTitle。
  // 元信息（编号 / 密级 / 单位 / logo）与全报告【共用同一存储键】——同一个项目连着出两份文件，
  // 不该填两遍；只有标题的自动命名各存一份（改过一次就钉死，两份报告的名字本就不同）。
  // 'cap' = 独立的《容量汇总》报告：口径同 'sla'（不取图），标题走 capReportTitle。
  variant: { type: String, default: 'full' },
  lang: { type: String, default: 'zh' },
  orbitType: { type: String, default: 'GEO' },
  // 再生式：一个 key（只讲一段链路）或一组 key（一份配置装了几个计算模块，报告按模块分节；抬头把各段并列）
  regenMode: { type: [String, Array], default: 'uplink' },
  // 分节读数 [{ key, label, count }]：装了哪些模块、各几条链路（再生式多模块时给；其余窗口不传）
  sections: { type: Array, default: null },
  satName: { type: String, default: '' },
  // 频段仅用于查找对应的手动标题。
  band: { type: String, default: '' },
  linkCount: { type: Number, default: 0 },
  // 图表区当前是否显示：关着的时候图取不到（组件根本没挂），据此提示并默认不勾「含图」
  vizAvailable: { type: Boolean, default: true },
  // 有「列入」条款的链路数：为 0 时「含服务等级指标（SLA）」整项不出现
  slaCount: { type: Number, default: 0 },
  storeKey: { type: String, default: 'lb' },
  busy: { type: Boolean, default: false },
  // { text, done, total }：导出过程中的进度，由上层逐条链路推进
  progress: { type: Object, default: null }
})
const emit = defineEmits(['close', 'submit'])

const t = computed(() => (s) => translate(s, props.lang))
const exportLang = ref(props.lang === 'en' ? 'en' : 'zh')
const scheme = computed(() => schemeOf(props.orbitType, props.regenMode))
const schemeText = computed(() => schemeName(scheme.value, props.lang) + (schemeSub(scheme.value, props.lang) ? '　·　' + schemeSub(scheme.value, props.lang) : ''))

const isSla = computed(() => props.variant === 'sla')
const isCap = computed(() => props.variant === 'cap')
// 单出的那两份（SLA / 容量）：不取图、没有「含服务等级指标」那个开关
const isSub = computed(() => isSla.value || isCap.value)
const KEY = computed(() => props.storeKey + '/report/doc')
const OPT_KEY = computed(() => props.storeKey + (isSla.value ? '/sla/opt' : isCap.value ? '/cap/opt' : '/report/opt'))
// 标题的自动命名各存一份：全报告叫「…链路预算报告」、SLA 版「…服务等级指标（SLA）」、容量版「…容量汇总」
const TITLE_KEY = computed(() => props.storeKey + (isSla.value ? '/report/slaTitle' : isCap.value ? '/report/capTitle' : '/report/title'))
let titleLang = exportLang.value
const defTitle = (lang = exportLang.value) => (isSla.value
  ? slaReportTitle(props.satName, props.band, lang, scheme.value.orbitType)
  : isCap.value
    ? capReportTitle(props.satName, props.band, lang)
    : defaultDocInfo(scheme.value, props.satName, lang, props.band).title)
// logo 存**全局**键（'lb/report/logo'，见 shared/reportLogo.js）：台标是一家单位的，
// 不是某个体制窗口的——传一次以后各窗口都认，除非用户自己换掉或移除。
// 报告字体（三档：西文与数字 / 中文正文 / 中文标题与题注）：按窗口各存各的、与本窗的元信息同前缀——
// GSO / NGSO / 再生式 / 端到端互相独立（用户 2026-09-07 定的）；全报告与 SLA 报告共用（同一个窗口
// 交出去的文件一套字体）。出厂 = 模板口径（Times New Roman / 宋体 / 黑体），见 shared/lbReportFont.js。
const FONT_KEY = computed(() => props.storeKey + '/report/font')
const font = reactive({ ...REPORT_FONT_DEF })
const fontOpts = ref({ latin: [], cjk: [] })   // 打开时再列（要探一遍本机装了哪些字体）

const doc = reactive(defaultDocInfo(scheme.value, props.satName, props.lang, props.band))
const opt = reactive({ xlsx: true, docx: true, pdf: true, figures: true, sla: true })

const pinKey = (lang = exportLang.value) => reportTitlePinKey(defTitle(lang), props.satName, props.band, lang)

// —— 左侧 logo ——
// Excel 每张工作表左上、Word/PDF 左侧页眉。选图 → PNG dataURL 的
// 栅格化与存取都在 shared/reportLogo.js（矢量图也在那里转成 PNG：xlsx 与 docx 的图只吃位图）。
const logoErr = ref('')
const logoInput = ref(null)
const logoName = ref('')
const logoPending = ref(false)
const logoSelection = createLogoSelection({
  apply: (logo, name) => { doc.logo = logo; logoName.value = name; saveLogo(logo, name) },
  pending: (value) => { logoPending.value = value },
  error: (err) => { logoErr.value = t.value('图片读取失败') + '：' + ((err && err.message) || String(err)) }
})

async function pickLogo(e) {
  const file = e.target.files && e.target.files[0]
  if (e.target) e.target.value = ''      // 同一个文件连选两次也要触发 change
  if (!file) return
  logoErr.value = ''
  await logoSelection.select(() => fileToPng(file), file.name)
}
const clearLogo = () => { logoErr.value = ''; logoSelection.clear() }
// 「用平台标志」只在用户主动选择时替换自己的报告标志。
// 用的是本软件自己的标志（src/assets/logo.png，同「关于」窗口那一枚），不涉任何第三方品牌；
// 换成本单位的台标仍走「选择图片」，两个入口写的是同一个全局键 lb/report/logo。
async function useAppLogo() {
  logoErr.value = ''
  await logoSelection.select(() => urlToPng(appLogoUrl, 'logo.png'), t.value('平台标志'))
}

function loadSaved() {
  logoSelection.cancel()
  let savedOptions = null
  try { savedOptions = JSON.parse(localStorage.getItem(OPT_KEY.value) || 'null') } catch (e) { /* default */ }
  exportLang.value = savedOptions && ['zh', 'en'].includes(savedOptions.lang) ? savedOptions.lang : (props.lang === 'en' ? 'en' : 'zh')
  titleLang = exportLang.value
  const base = defaultDocInfo(scheme.value, props.satName, exportLang.value, props.band)
  base.title = defTitle()
  let saved = null
  try { saved = JSON.parse(localStorage.getItem(KEY.value) || 'null') } catch (e) { saved = null }
  for (const f of DOC_FIELDS) {
    // 日期每次取今天；其余（编号、项目、单位、签署）沿用上次填的
    doc[f.key] = (f.key === 'title' || f.key === 'date') ? base[f.key] : ((saved && saved[f.key]) || base[f.key])
  }
  doc.classification = reportClassification(doc.classification, exportLang.value)
  // logo 从全局键取（与本窗口的元信息分开存），各窗口共用同一枚
  const lg = loadLogo()
  doc.logo = lg.logo
  logoName.value = lg.name
  logoErr.value = ''
  // 报告名称按「自动命名」的规矩走（同资源库条目名，见 shared/lbAutoName.js）：用户没改过就随
  // 当前卫星/体制重算，改过就钉住——只钉在当时那个自动名名下，换了卫星 / 频段 / 语言就回到新的自动名
  // （见 lbReport.resolveReportTitle）。
  let ttl = null
  try { ttl = JSON.parse(localStorage.getItem(TITLE_KEY.value) || 'null') } catch (e) { ttl = null }
  doc.title = resolveReportTitle(ttl, base.title, pinKey())
  // 输出选项只记用户自己勾的值：图表区关着 / 一条 SLA 条款都没有时，界面上那一项被动置灰（figOn / slaCount），
  // 但不改写这里的值——否则关一次图表区导一份报告，此后「含图」就一直是空的
  try {
    const o = savedOptions
    if (o) { opt.xlsx = o.xlsx !== false; opt.docx = o.docx !== false; opt.pdf = o.pdf !== false; opt.figures = o.figures !== false; opt.sla = o.sla !== false }
  } catch (e) { /* 用默认 */ }
  // 报告字体：本窗上次选的（键认不出就回出厂档）；候选表按本机可用性现列（三个出厂档恒在列）
  let fs = null
  try { fs = JSON.parse(localStorage.getItem(FONT_KEY.value) || 'null') } catch (e) { fs = null }
  Object.assign(font, normReportFontSel(fs))
  fontOpts.value = reportFontOptions()
}

// 元信息落盘。提交时要存，关闭时也要存——十栏填完手一滑关掉了，再打开还在，不用从头填。
function persist() {
  try {
    // logo 不进这一份（它在全局键里，见 saveLogo）——否则三个窗口各存一份同样的图，白白撑爆配额。
    // 标题另存（两份报告的自动命名各走各的），故这一份里把它剔掉。
    localStorage.setItem(KEY.value, JSON.stringify(Object.assign({}, doc, { logo: null, title: undefined })))
    let ttl = null
    try { ttl = JSON.parse(localStorage.getItem(TITLE_KEY.value) || 'null') } catch (e) { ttl = null }
    localStorage.setItem(TITLE_KEY.value, JSON.stringify(pinReportTitle(ttl, defTitle(), doc.title, pinKey())))
    localStorage.setItem(OPT_KEY.value, JSON.stringify({ lang: exportLang.value, xlsx: opt.xlsx, docx: opt.docx, pdf: opt.pdf, figures: opt.figures, sla: opt.sla }))
    localStorage.setItem(FONT_KEY.value, JSON.stringify(normReportFontSel(font)))
  } catch (e) { /* 存不下不影响导出 */ }
}

// 关闭只走这一条路：右上角 ✕ / 取消 / Esc（外壳 AppDialog，生成中 closable=false）。点遮罩不关——在输入框里
// 选中文字拖到框外松手、或拽「备注」右下角的缩放把手拖出边界，都会让 click 落在遮罩上，一关就是十栏白填。
function close() {
  if (props.busy) return
  logoSelection.cancel()
  persist()
  emit('close')
}
watch(() => props.open, (v) => { if (v) loadSaved(); else logoSelection.cancel() }, { immediate: true })
onBeforeUnmount(() => logoSelection.cancel())
function changeExportLang() {
  // 语言切换前保存当前标题的定制值，再恢复目标语言自己的标题。
  let stored = null
  try { stored = JSON.parse(localStorage.getItem(TITLE_KEY.value) || 'null') } catch (e) { /* default */ }
  stored = pinReportTitle(stored, defTitle(titleLang), doc.title, pinKey(titleLang))
  try { localStorage.setItem(TITLE_KEY.value, JSON.stringify(stored)) } catch (e) { /* in-memory export still works */ }
  doc.title = resolveReportTitle(stored, defTitle(), pinKey())
  doc.classification = reportClassification(doc.classification, exportLang.value)
  titleLang = exportLang.value
}

const canSubmit = computed(() => (opt.xlsx || opt.docx || opt.pdf)
  && props.linkCount > 0 && !props.busy && !logoPending.value && (!isSla.value || props.slaCount > 0))
// 「包含图件」的生效值：图表区关着时取不到图，勾选框显示为未勾且置灰，用户原先的选择（opt.figures）原样留着
const figOn = computed(() => !!opt.figures && props.vizAvailable)
const figHint = computed(() => {
  if (!props.vizAvailable) return t.value('图表区已关闭（功能区「视图 → 图表」），本次导出没有图')
  return t.value('逐条链路生成地理场图与链路视图（每条都要重跑一次网格扫描，链路多时较慢）')
})
const slaHint = computed(() => {
  if (!props.slaCount) return t.value('没有任何链路勾选了 SLA 条款')
  return t.value('服务等级指标（SLA）')
})

function submit() {
  if (!canSubmit.value) return
  persist()
  emit('submit', {
    variant: props.variant,
    lang: exportLang.value,
    // 报告字体随元信息一起进模型（三档都是出厂值时为 null：主进程走模板默认）
    doc: Object.assign(JSON.parse(JSON.stringify(doc)), { fonts: composeReportFonts(font) }),
    formats: [opt.xlsx ? 'xlsx' : null, opt.docx ? 'docx' : null, opt.pdf ? 'pdf' : null].filter(Boolean),
    withFigures: !isSub.value && figOn.value,
    // 「含 SLA」交用户的选择，有没有条款留到导出前补算之后再判（useLbReport.run）：没算过 / 已过期的链路
    // 此刻还没有条款，按此刻的条款数判就会把补算后本该有的那一节漏掉
    withSla: isSla.value ? true : isCap.value ? false : !!opt.sla
  })
}
const labelOf = (f) => (props.lang === 'en' ? f.labelEn : f.label)
const fontName = (f) => reportFontLabel(f, props.lang)
// 页脚那一行的读数：「Times New Roman + 宋体 / 黑体」（西文 + 中文正文 / 中文标题）
const fontText = computed(() => `${fontName(reportFontOf('latin', font.latin))} + ${fontName(reportFontOf('cjkBody', font.cjkBody))} / ${fontName(reportFontOf('cjkHead', font.cjkHead))}`)
</script>

<template>
  <AppDialog :open="open" :width="560" flush :closable="!busy" @close="close">
      <template #title><span class="rd-t"><Icon name="file-export" :size="12" />{{ t(isSla ? '导出 SLA 报告' : isCap ? '导出容量报告' : '导出报告') }}</span></template>
      <template #head><span class="rd-scheme">{{ schemeText }}</span></template>

      <div class="rd-bd">
        <label class="rd-f rd-language">
          <span class="rd-l">{{ t('语言') }}</span>
          <select v-model="exportLang" class="rd-in rd-sel" data-i18n-skip :disabled="busy" @change="changeExportLang">
            <option value="zh">中文</option>
            <option value="en">English</option>
          </select>
        </label>
        <!-- 元信息：封面与页眉页脚照此写 -->
        <div class="rd-grid">
          <label v-for="f in DOC_FIELDS" :key="f.key" class="rd-f" :class="{ wide: f.wide }">
            <span class="rd-l">{{ labelOf(f) }}</span>
            <textarea v-if="f.area" v-model="doc[f.key]" class="rd-in rd-area" rows="2" :disabled="busy"></textarea>
            <input v-else v-model="doc[f.key]" class="rd-in" type="text" :disabled="busy" />
          </label>
        </div>

        <!-- 台标：三种格式均位于左侧。
             选过一次就记住，三个窗口共用，下次打开直接在。 -->
        <div class="rd-sec">LOGO</div>
        <div class="rd-logo">
          <div class="rd-logo-box" :title="props.lang === 'en' ? 'Report logo on the left' : '报告左侧标志'">
            <img v-if="doc.logo && doc.logo.dataUrl" :src="doc.logo.dataUrl" alt="" />
            <Icon v-else name="image" :size="16" />
          </div>
          <button class="rd-btn" :disabled="busy" @click="logoInput && logoInput.click()">{{ t(doc.logo ? '更换' : '选择图片') }}</button>
          <button class="rd-btn" :disabled="busy" :title="t('用本软件自己的标志（与「关于」窗口同一枚）')" @click="useAppLogo">{{ t('平台标志') }}</button>
          <button class="rd-btn" :disabled="busy || (!doc.logo && !logoPending)" @click="clearLogo">{{ t('移除') }}</button>
          <span v-if="doc.logo" class="rd-logo-name">{{ logoName }}<template v-if="logoName">　</template>{{ doc.logo.w }} × {{ doc.logo.h }} px</span>
          <input
            ref="logoInput" class="rd-file" type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml,.svg" @change="pickLogo" />
        </div>
        <div v-if="logoErr" class="rd-err">{{ logoErr }}</div>

        <!-- 报告字体：三档各选一款，按窗口记住（GSO / NGSO / 再生式 / 端到端互相独立） -->
        <template v-if="opt.docx || opt.pdf">
        <div class="rd-sec">{{ t('字体') }}</div>
        <div class="rd-fonts">
          <label class="rd-f">
            <span class="rd-l">{{ t('西文') }}</span>
            <select v-model="font.latin" class="rd-in rd-sel" data-i18n-skip :disabled="busy">
              <option v-for="f in fontOpts.latin" :key="f.key" :value="f.key" :style="{ fontFamily: f.stack }">{{ fontName(f) }}</option>
            </select>
          </label>
          <label class="rd-f">
            <span class="rd-l">{{ t('中文正文') }}</span>
            <select v-model="font.cjkBody" class="rd-in rd-sel" data-i18n-skip :disabled="busy">
              <option v-for="f in fontOpts.cjk" :key="f.key" :value="f.key" :style="{ fontFamily: f.stack }">{{ fontName(f) }}</option>
            </select>
          </label>
          <label class="rd-f">
            <span class="rd-l">{{ t('中文标题') }}</span>
            <select v-model="font.cjkHead" class="rd-in rd-sel" data-i18n-skip :disabled="busy">
              <option v-for="f in fontOpts.cjk" :key="f.key" :value="f.key" :style="{ fontFamily: f.stack }">{{ fontName(f) }}</option>
            </select>
          </label>
        </div>
        </template>

        <div class="rd-sec">{{ t('输出') }}</div>
        <div class="rd-opts">
          <label class="rd-ck">
            <input v-model="opt.xlsx" type="checkbox" :disabled="busy" />Excel（.xlsx）
          </label>
          <label class="rd-ck">
            <input v-model="opt.docx" type="checkbox" :disabled="busy" />Word（.docx）
          </label>
          <label class="rd-ck">
            <input v-model="opt.pdf" type="checkbox" :disabled="busy" />PDF（.pdf）
          </label>
          <label v-if="!isSub" class="rd-ck" :class="{ off: !vizAvailable }" :title="figHint">
            <input type="checkbox" :checked="figOn" :disabled="busy || !vizAvailable" @change="opt.figures = $event.target.checked" />{{ t('包含图件') }}
          </label>
          <!-- 一条条款都没勾时整项不出现：留一个永远点不动的灰选项在这儿，只会让人反复去点它 -->
          <label v-if="!isSub && slaCount" class="rd-ck" :title="slaHint">
            <input v-model="opt.sla" type="checkbox" :disabled="busy" />{{ t('含服务等级指标（SLA）') }}
          </label>
        </div>
        <!-- 分节读数：各模块几条链路（模块名单独成节点，DOM 翻译按整串查表才对得上） -->
        <div v-if="sections && sections.length" class="rd-hint rd-secs">
          <span v-for="(s, i) in sections" :key="s.key || i" class="rd-sec-i"><span>{{ s.label }}</span> <b>{{ s.count }}</b></span>
        </div>
        <div class="rd-hint">{{ linkCount }} {{ t('条链路') }}　·　<template v-if="opt.docx || opt.pdf">{{ t('字体') }} {{ fontText }}　·　</template>{{ t('语言') }} {{ exportLang === 'en' ? 'English' : '中文' }}</div>

        <div v-if="progress" class="rd-prog">
          <div class="rd-bar"><i :style="{ width: (progress.total ? Math.round(progress.done / progress.total * 100) : 0) + '%' }"></i></div>
          <div class="rd-ptext">{{ progress.text }}<span v-if="progress.total"> · {{ progress.done }}/{{ progress.total }}</span></div>
        </div>
      </div>

      <template #footer>
        <button class="btn" :disabled="busy" @click="close">{{ t('取消') }}</button>
        <button class="btn primary" :disabled="!canSubmit" @click="submit">
          {{ busy ? t('生成中…') : t('生成报告') }}
        </button>
      </template>
  </AppDialog>
</template>

<style scoped>
/* 外壳归 AppDialog，宽一档——元信息有十栏要填。
   字体走界面字体（--font-ui，AppDialog 给定）：这是填表界面，不会原样进入交付文档，衬线只留给交付文档本身 */
.rd-t { display: inline-flex; align-items: center; gap: 6px; }
/* 题条里关闭钮前的体制读数 */
.rd-scheme { flex: 0 1 auto; min-width: 0; align-self: center; padding: 0 10px; color: var(--text-faint); font-size: var(--fs-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rd-bd { padding: 12px; }
.rd-language { margin-bottom: 10px; max-width: 160px; }
.rd-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 7px 10px; }
.rd-f { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.rd-f.wide { grid-column: 1 / -1; }
.rd-l { font-size: var(--fs-2); color: var(--text-muted); }
.rd-in {
  font: inherit; font-size: var(--fs-3); padding: 3px 6px; min-width: 0;
  background: var(--field-bg); color: var(--text); border: 1px solid var(--field-border); border-radius: var(--r-ctl, 2px);
}
.rd-in:focus { outline: none; border-color: var(--accent-ui); }
.rd-area { resize: vertical; line-height: 1.45; }
.rd-sec {
  margin: 12px 0 6px; padding-bottom: 3px; font-size: var(--fs-2); font-weight: 700; color: var(--text);
  border-bottom: 1px solid var(--lb-rule, var(--border));
}
.rd-logo { display: flex; align-items: center; gap: 8px; }
.rd-fonts { display: grid; grid-template-columns: repeat(3, 1fr); gap: 7px 10px; }
.rd-sel { padding: 2px 4px; }
.rd-logo-box {
  display: flex; align-items: center; justify-content: center;
  width: 92px; height: 34px; padding: 2px; flex: 0 0 auto;
  color: var(--text-faint); background: var(--surface-2);
  border: 1px solid var(--border); border-radius: var(--r-ctl, 2px);
}
.rd-logo-box img { max-width: 100%; max-height: 100%; object-fit: contain; }
.rd-logo-name { font-size: var(--fs-2); color: var(--text-faint); font-variant-numeric: tabular-nums; }
.rd-file { display: none; }
.rd-err { margin-top: 5px; font-size: var(--fs-2); color: var(--danger); }
.rd-opts { display: flex; gap: 16px; flex-wrap: wrap; }
.rd-ck { display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-3); color: var(--text); cursor: pointer; }
.rd-ck.off { color: var(--text-faint); cursor: not-allowed; }
.rd-ck input { margin: 0; }
.rd-hint { margin-top: 5px; font-size: var(--fs-2); color: var(--text-faint); line-height: 1.5; }
.rd-secs { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: 8px; }
.rd-sec-i { white-space: nowrap; }
.rd-sec-i b { font-weight: 600; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.rd-prog { margin-top: 10px; }
.rd-bar { height: 3px; background: var(--surface-2); border: 1px solid var(--border); border-radius: var(--r-ctl); overflow: hidden; }
.rd-bar i { display: block; height: 100%; background: var(--accent); transition: width .2s linear; }
.rd-ptext { margin-top: 4px; font-size: var(--fs-2); color: var(--text-muted); }
/* 正文里的小钮（台标选择 / 平台标志 / 移除）：定高 --h-ctl */
.rd-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: var(--h-ctl);
  font: inherit; font-size: var(--fs-2); line-height: 1; padding: 0 12px; cursor: pointer;
  background: var(--bg); color: var(--text-muted); border: 1px solid var(--border); border-radius: var(--r-ctl, 2px);
}
.rd-btn:hover:not(:disabled) { color: var(--text); border-color: var(--border-strong); }
.rd-btn:disabled { opacity: .45; cursor: not-allowed; }
</style>
