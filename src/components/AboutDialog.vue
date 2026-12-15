<script setup>
// 「关于卫星仿真平台」——交付级信息窗。
//
// 内核（Electron/Chromium）与运行平台曾单列一段「软件」，2026-08-16 用户定：不展示。
//
// 设备ID 行连点 5 次 = 刷新激活状态的「特定动作」之二（口径不变，由宿主传入 onTap）。
//
// 曾有过的两节，2026-09-10 用户定：不展示。
//   「安装包」固定下载地址 —— 装着平台的人不需要再下载平台；地址只留在小程序侧。
//   「第三方署名」—— 随包的地图 / 图标数据没有一项要求界面署名：Natural Earth 与 NASA Blue Marble
//   是 public domain，DataV.GeoAtlas 无署名条款，Noto Emoji（Apache-2.0）与 Lucide（ISC）只要求随分发
//   附带许可文本而非界面出字。出处记录在 docs/地图数据来源台账.md 与各消费处的代码注释里
//   （Icon.vue / stationSymbol.js / vehicleSymbol.js）。别国 ADM2 若真从 geoBoundaries 生成（CC BY / ODbL
//   逐国给），届时署名义务才出现，再把 ATTRIBUTION.json 接回来。
import { ref, computed, onUnmounted } from 'vue'
import Icon from './Icon.vue'
import AppDialog from './AppDialog.vue'
import logoUrl from '../assets/linklab-avatar-dark.png'
import LiteratureDialog from './LiteratureDialog.vue'
import { activation } from '../stores/activation'
import { byLang } from '../shared/i18n/lang.js'
import { getLang, onLangChange } from '../shared/i18n/runtime.js'
import { TZ_CREDIT } from '../viz/geo/tzCredit.js'

const props = defineProps({
  version: { type: String, default: '' },
  actText: { type: String, default: '' }
})
const emit = defineEmits(['close', 'refresh', 'tap'])

// 本组件里少数几处在 JS 里出字的串（授权档位/期限，见下）不经 DOM 呈现层，故得自己盯着语言变：
// 别的窗口切了语言会经 storage 事件传过来，本窗开着的对话框也要当场跟上。
const lang = ref(getLang())
const offLang = onLangChange((l) => { lang.value = l })
onUnmounted(offLang)

// 授权档位：签发端的档位码（perm / mN / yN / custom）翻成人话。
// 带数字的那两档在这里就按语言出字（不进 uiDict）：那需要一条「${n} 个月」式的开放槽位模式，
// 而首字面量为空的模式要落进 generic 全量试匹配，为两个词条给全平台加一道匹配开销不划算。
const planText = computed(() => {
  void lang.value                                  // 换语言即重算（byLang 自身不是响应式的）
  const p = String(activation.plan || '')
  if (!p) return '—'
  if (p === 'perm') return byLang('永久授权', 'Perpetual License')
  if (p === 'custom') return byLang('自定义期限', 'Custom Term')
  const m = /^m(\d{1,2})$/.exec(p); if (m) return byLang(`${Number(m[1])} 个月`, `${Number(m[1])} months`)
  const y = /^y(\d)$/.exec(p); if (y) return byLang(`${Number(y[1])} 年`, `${Number(y[1])} years`)
  return p
})
const ymd = (ms) => {
  if (!ms) return ''
  const d = new Date(ms), p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
const expiryText = computed(() => (void lang.value, activation.expiresAt ? ymd(activation.expiresAt) : byLang('永久', 'Perpetual')))

const copied = ref(false)
const showLiterature = ref(false)
async function copyId() {
  const id = activation.deviceId; if (!id) return
  try { await navigator.clipboard.writeText(id); copied.value = true; setTimeout(() => { copied.value = false }, 1200) } catch (e) { /* 无剪贴板权限 */ }
  emit('tap')
}

// 外壳是 AppDialog（Esc / 关闭钮关、打开即聚焦「关闭」、点遮罩不关）
</script>

<template>
  <AppDialog title="关于" :width="512" flush initial-focus=".about-ok" @close="emit('close')">
      <div class="body">
        <!-- 身份牌：标识 + 名称 + 版本 -->
        <div class="idcard" :title="TZ_CREDIT">
          <img class="mark" :src="logoUrl" alt="" draggable="false" />
          <div class="idtx">
            <div class="nm">卫星仿真平台</div>
            <div class="sub">面向 GSO / NGSO 卫星通信系统的链路预算与仿真分析软件</div>
          </div>
          <div v-if="version" class="vchip mono" data-i18n-skip>{{ version }}</div>
        </div>

        <section>
          <div class="sec">授权</div>
          <div class="kv">
            <div class="k">状态</div>
            <div class="v st" :class="activation.active ? 'on' : 'off'"><i class="dot"></i>{{ actText || '—' }}</div>
            <template v-if="activation.plan"><div class="k">授权档位</div><div class="v">{{ planText }}</div></template>
            <template v-if="activation.activatedAt">
              <div class="k">激活日期</div><div class="v mono" data-i18n-skip>{{ ymd(activation.activatedAt) }}</div>
            </template>
            <template v-if="activation.active"><div class="k">有效期至</div><div class="v mono">{{ expiryText }}</div></template>
            <div class="k">设备 ID</div>
            <div class="v idrow">
              <span class="id mono" data-i18n-skip>{{ activation.deviceId || '—' }}</span>
              <button v-if="activation.deviceId" class="cp" :title="copied ? '已复制' : '点击复制设备ID'" @click="copyId">
                <Icon :name="copied ? 'check' : 'copy'" :size="12" />{{ copied ? '已复制' : '复制' }}
              </button>
            </div>
          </div>
        </section>
      </div>

      <template #footer>
        <button class="adlg-ft-l guide" data-i18n-skip @click="showLiterature = true">
          <Icon name="book-open" :size="15" />{{ lang === 'en' ? 'Methods & references' : '计算方法与文献' }}
        </button>
        <button class="btn" :disabled="activation.busy" @click="emit('refresh')">{{ activation.busy ? '刷新中…' : '刷新激活状态' }}</button>
        <button class="btn primary about-ok" @click="emit('close')">关闭</button>
      </template>
  </AppDialog>
  <LiteratureDialog v-if="showLiterature" layer="pop" @close="showLiterature = false" />
</template>

<style scoped>
/* 与 MiniAboutDialog / MiniBindDialog / SettingsModal 同一套视觉语言 */
/* 外壳（遮罩 / 框体 / 题条 / 页脚）归 AppDialog；正文 flush，内距在 .body 自己管（身份牌要顶满通栏） */
.body { padding: 16px; display: flex; flex-direction: column; gap: 15px; }

/* 身份牌：贴着标题栏做成通栏报头（负外边距顶掉 .body 的内边距），不是浮在里面的一个方框；
   标识墨稿在深色主题下反相（与标题栏 .brand 同一口径） */
.idcard { display: flex; align-items: center; gap: 13px; margin: -16px -16px 0; padding: 15px 16px;
  background: var(--surface-2); border-bottom: 1px solid var(--border); }
.mark { height: 32px; width: auto; flex: none; user-select: none; -webkit-user-drag: none; }
:root[data-theme='dark'] .mark { filter: invert(1) brightness(1.06); }
.guide { background: none; border: 0; color: var(--accent-ui); cursor: pointer; font-size: var(--fs-3); padding: 4px 0; }
.guide:hover { text-decoration: underline; text-underline-offset: 3px; }
.idtx { min-width: 0; flex: 1; }
.nm { font-family: var(--font-serif); font-size: var(--fs-5); letter-spacing: var(--ls-tight); }
.sub { margin-top: 3px; font-size: var(--fs-3); color: var(--text-muted); }
.vchip { flex: none; align-self: flex-start; padding: 1px 7px; font-size: var(--fs-2); color: var(--text-muted);
  border: 1px solid var(--border-strong); background: var(--bg); border-radius: var(--r-ctl); }

.sec { font-size: var(--fs-2); letter-spacing: var(--ls-label); color: var(--text-faint); padding-bottom: 5px; margin-bottom: 9px; border-bottom: 1px solid var(--border); }
/* 键值两栏共用一根 76px 栏名轴（英文「Activated」不折行） */
.kv { display: grid; grid-template-columns: 76px 1fr; column-gap: 14px; row-gap: 7px; align-items: baseline; }
.k { font-size: var(--fs-3); color: var(--text-faint); }
.v { font-size: var(--fs-4); color: var(--text); min-width: 0; overflow-wrap: anywhere; }

.st { display: inline-flex; align-items: baseline; gap: 7px; }
.dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex: none; transform: translateY(-1px); }
.st.on { color: var(--ok); }
.st.off { color: var(--danger); }

.idrow { display: flex; align-items: center; gap: 10px; }
.id { user-select: text; }
.cp { display: inline-flex; align-items: center; gap: 4px; height: var(--h-ctl-sm); white-space: nowrap; padding: 0 7px; font-size: var(--fs-2); cursor: pointer;
  color: var(--text-muted); background: var(--bg); border: 1px solid var(--border-strong); border-radius: var(--r-ctl); }
.cp:hover { color: var(--text); border-color: var(--line-hover); }
</style>
