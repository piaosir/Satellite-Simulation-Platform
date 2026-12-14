<script setup>
// 雨衰函数交互式坐标系（canvas 2D）。纵轴为降雨衰减、总大气衰减或下行总劣化量 (dB)；横轴可选 可用度 / 频率 / 降雨率 / 仰角，
// 取值范围默认合理且可改；曲线经主进程 core.sweepRainAttenuation 计算；当前算例取值处标记 +
// 悬停读数；「导出 PNG」复用通用 file:save 通道（白底、含标题/坐标，适合放进用户报告）。
//
// 【可用度轴 = 不可用度对数刻度】线性刻度画不了高可用度：99.99 ~ 99.99999 在数轴上只占 0.01，
// 全挤在最右一格，刻度标签还会四舍五入成重复串（99.99 99.99 100.00 100.00）。改按
// u = 100 − 可用度 取对数等分后，99 / 99.9 / 99.99 / 99.999 / 99.9999 / 99.99999 各占等宽一段，
// 每多一个「9」宽度相同；取点也同步等比（sweep 传 spacing:'log-unavail'）。且雨衰对 p 是幂律，
// 取对数后曲线接近直线。其余三轴（频率 / 降雨率 / 仰角）仍是线性。
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { byLang } from '../shared/i18n/lang.js'
import fields from './resultFields.json'
import probability from '../../packages/core/utils/itu/probability.js'
import { halfStr } from '../shared/num.js'
import { uiFontStack, DOC_FONT_STACK } from '../shared/lbFont.js'
import { seriesColor } from '../shared/lbPlotTheme.js'
import { PAPER } from '../shared/paperTheme.js'

const props = defineProps({
  params: { type: Object, default: null },   // buildRainCase 输出（当前算例）
  result: { type: Object, default: null },   // 当前算例结果（取 rainAtten 作标记）
  station: { type: String, default: '' }
})
const emit = defineEmits(['exported'])   // 导出成功 → 宿主出回执（toastFile：带「打开 · 在文件夹中显示」）

const api = (typeof window !== 'undefined' && window.api) ? window.api.rainAttenuation : null
const exportFile = (typeof window !== 'undefined' && window.api) ? window.api.exportFile : null

const targets = fields.main.filter(([key]) => ['rainAtten', 'totalAtten', 'dnd'].includes(key))
const target = ref('rainAtten')
const targetLabel = computed(() => {
  const [, zh, en] = targets.find(([key]) => key === target.value)
  return byLang(zh, en)
})
watch(() => props.result?.direction, direction => {
  if (direction === 'up' && target.value === 'dnd') target.value = 'totalAtten'
})

// 横轴定义（dmin/dmax 为默认取值范围，可在界面改；log:true = 按不可用度取对数）
const AXES = {
  availability: { label: byLang('年可用度', 'Annual availability'), unit: '%', dmin: 99, dmax: 100 - probability.MIN_RAIN_P, log: true, cur: (p) => p.availability },
  frequency: { label: byLang('频率', 'Frequency'), unit: 'GHz', dmin: 1, dmax: 50, cur: (p) => p.freq },
  rainRate: { label: byLang('降雨率 R₀.₀₁', 'Rain rate R₀.₀₁'), unit: 'mm/h', dmin: 0, dmax: 150, cur: (p) => p.rainRate },
  elevation: { label: byLang('仰角', 'Elevation'), unit: '°', dmin: 5, dmax: 90, cur: (p) => p.elevation }
}
const axis = ref('availability')
const range = reactive({ min: AXES.availability.dmin, max: AXES.availability.dmax, steps: 120 })
watch(axis, (a) => { const A = AXES[a]; range.min = A.dmin; range.max = A.dmax })

const points = ref([])       // [{x, y}]
const loading = ref(false)
const hover = ref(null)      // {x, y, px, py}
const wrap = ref(null)
const canvas = ref(null)
let dpr = 1, cssW = 440, cssH = 240

// 屏幕态边距（导出态另有一套，见 drawTo）——悬停命中要与绘制同一份，故提到模块级
const PAD = { mL: 52, mR: 14, mT: 12, mB: 40 }

const curAxis = computed(() => AXES[axis.value])
const curX = computed(() => (props.params && curAxis.value) ? curAxis.value.cur(props.params) : null)
const curY = computed(() => Number.isFinite(props.result?.[target.value]) ? props.result[target.value] : null)

// 不将越界输入静默替换为模型端点。
const xr = computed(() => {
  const A = curAxis.value
  let mn = parseFloat(halfStr(range.min)), mx = parseFloat(halfStr(range.max))
  if (!Number.isFinite(mn) || !Number.isFinite(mx)) return null
  if (A.log && (mx > A.dmax || mn < (target.value === 'rainAtten' ? 95 : 50))) return null
  if (axis.value === 'frequency' && (mn < 1 || mx > 55)) return null
  if (axis.value === 'rainRate' && mn < 0) return null
  if (axis.value === 'elevation' && (mn <= 0 || mx > 90)) return null
  if (!(mx > mn)) return null
  return { mn, mx }
})

// 值 ⇄ 归一化横向位置 t ∈ [0,1]。线性轴按值等分；可用度轴按 u = 100 − 可用度 取对数等分。
function posOf(x, r, A) {
  if (!r || !Number.isFinite(x)) return null
  if (A.log) {
    const u1 = 100 - r.mn, u2 = 100 - r.mx, u = 100 - x
    if (!(u1 > 0) || !(u2 > 0) || !(u > 0)) return null
    return Math.log(u1 / u) / Math.log(u1 / u2)
  }
  return (x - r.mn) / (r.mx - r.mn || 1)
}

// 可用度读数：小数位跟着不可用度的量级走，再削掉补位的 0 —— 固定 2 位会把 99.99 与 99.99999
// 显示成同一个数，固定 7 位又让 99.9 拖一串 0
function trimZeros(s) { return s.indexOf('.') < 0 ? s : s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') }
function fmtAvail(a) {
  const u = 100 - a
  if (!(u > 0)) return '100'
  return trimZeros(a.toFixed(Math.min(9, Math.max(1, Math.ceil(-Math.log10(u)) + 1))))
}
// 线性轴：小数位由刻度间距定（窄区间也不会两格显示成同一个数），全轴统一位数不削尾零
function fmtLin(x, span) {
  const step = Math.abs(span) / 5
  return x.toFixed(Math.min(8, Math.max(0, Math.ceil(-Math.log10(step || 1)) + 1)))
}
function fmtX(x) {
  const A = curAxis.value, r = xr.value
  return A.log ? fmtAvail(x) : fmtLin(x, r ? (r.mx - r.mn) : 1)
}

let _sweepT = null, revision = 0
function scheduleSweep() { ++revision; hover.value = null; clearTimeout(_sweepT); _sweepT = setTimeout(runSweep, 180) }
async function runSweep() {
  const r = xr.value, token = revision
  if (!api || !props.params || !r) { points.value = []; loading.value = false; draw(); return }
  loading.value = true
  try {
    const res = await api.sweep(props.params, axis.value, {
      min: r.mn, max: r.mx, target: target.value,
      steps: Math.max(2, Math.min(400, parseInt(range.steps, 10) || 120)),
      spacing: curAxis.value.log ? 'log-unavail' : 'linear'
    })
    if (token !== revision) return
    points.value = (res && Array.isArray(res.points)) ? res.points : []
  } catch (e) { if (token === revision) points.value = [] }
  finally { if (token === revision) { loading.value = false; draw() } }
}
watch(() => props.params, scheduleSweep, { deep: true })
watch([axis, target, () => range.min, () => range.max, () => range.steps], scheduleSweep)

// —— 绘制 ——
// 当前算例标记（点 + 竖线 + 读数）：token --rp-mark（见样式 .rp），lbPlotTheme 分类第二槽（赭）同色相——
// 对图底 --surface 图形 ≥ 3:1、文字 ≥ 4.5:1（浅 #b05318 对 #f8f8f8 4.83:1、深 #d2792f 对 #1b1b1b 5.34:1）。
// 不借状态色：这个标记只是「在这里」，不是好坏。导出走纸色板的赭（白纸上 4.76:1）
function palette(forExport) {
  if (forExport) return { bg: PAPER.bg, axis: '#333', grid: '#e6e6e6', text: '#222', sub: '#666', curve: '#2563eb', marker: PAPER.series[1] }
  const cs = getComputedStyle(canvas.value || document.documentElement)
  const v = (n, f) => (cs.getPropertyValue(n) || '').trim() || f
  return {
    bg: 'transparent', axis: v('--text-muted', '#555'), grid: v('--border', '#ddd'),
    text: v('--text', '#222'), sub: v('--text-faint', '#888'),
    curve: v('--accent', '#2563eb'), marker: v('--rp-mark', seriesColor(1))
  }
}
function niceYMax(m) {
  if (!(m > 0)) return 1
  const pow = Math.pow(10, Math.floor(Math.log10(m)))
  const n = m / pow
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10
  return step * pow
}

// 横轴刻度。对数轴取 u 的 1/2/5 × 10^k —— 标签正好落在 99 / 99.9 / 99.99 … 这些「9」上；
// 挤得放不下就退到 1/5、再退到整十倍幂，仍放不下才等距抽稀。另给不带标签的次网格（m=1..9）。
function xTicksFor(r, A, ctx, pw, forExport) {
  const out = []
  if (!r) return out
  if (A.log) {
    const u1 = probability.exceedance(r.mn), u2 = probability.exceedance(r.mx)
    const kHi = Math.floor(Math.log10(u1)), kLo = Math.floor(Math.log10(u2))
    const build = (ms) => {
      const t = []
      for (let k = kHi; k >= kLo; k--) for (const m of ms) {
        const u = m * Math.pow(10, k)
        if (u <= u1 * (1 + 1e-9) && u >= u2 * (1 - 1e-9)) t.push({ v: 100 - u, label: (100 - u).toFixed(Math.max(0, -k)) })
      }
      return t
    }
    const gapOk = (t) => {
      if (t.length < 2) return true
      let w = 0, g = Infinity
      for (let i = 0; i < t.length; i++) {
        w = Math.max(w, ctx.measureText(t[i].label).width)
        if (i) g = Math.min(g, Math.abs(posOf(t[i].v, r, A) - posOf(t[i - 1].v, r, A)) * pw)
      }
      return g >= w + (forExport ? 24 : 12)
    }
    let ticks = null
    for (const ms of [[5, 2, 1], [5, 1], [1]]) { const t = build(ms); if (gapOk(t)) { ticks = t; break } }
    if (!ticks) {
      const all = build([1])
      const stride = Math.max(1, Math.ceil(all.length / Math.max(2, Math.floor(pw / 64))))
      ticks = all.filter((_, i) => i === 0 || i === all.length - 1 || (i % stride === 0 && i + stride <= all.length - 1))
    }
    // 区间窄到装不下一个 1/2/5 档（如 99.999–99.9991）时按位置等分兜底，否则轴上只剩一根刻度
    if (ticks.length < 2) {
      for (const n of [4, 3, 2]) {
        const t = []
        for (let i = 0; i <= n; i++) {
          const v = 100 - u1 * Math.pow(u2 / u1, i / n)
          t.push({ v, label: fmtAvail(v) })
        }
        if (gapOk(t)) { ticks = t; break }
        ticks = t
      }
    }
    // 次网格：十倍程内的 m×10^k，只画线不写字。密度跟着每十倍程摊到多少像素走 ——
    // 对数刻度上 9→8 只隔 0.05 个十倍程，窄了画满就是一条灰带
    const dw = pw / Math.max(1, kHi - kLo)
    const minors = dw >= 160 ? [9, 8, 7, 6, 5, 4, 3, 2] : dw >= 55 ? [5, 2] : null
    if (minors) {
      for (let k = kHi; k >= kLo; k--) for (const m of minors) {
        const u = m * Math.pow(10, k)
        if (u <= u1 && u >= u2) out.push({ v: 100 - u, minor: true })
      }
    }
    return out.concat(ticks)
  }
  const span = r.mx - r.mn
  for (let i = 0; i <= 5; i++) {
    const v = r.mn + span * i / 5
    out.push({ v, label: fmtLin(v, span) })
  }
  return out
}

function drawTo(ctx, W, H, forExport) {
  const pal = palette(forExport)
  ctx.clearRect(0, 0, W, H)
  if (forExport) { ctx.fillStyle = pal.bg; ctx.fillRect(0, 0, W, H) }
  // 导出时字号/线宽/边距整体放大，配合更高 DPI → 报告里清晰
  const FS = forExport ? 15 : 11, FSM = forExport ? 15 : 11, FST = forExport ? 19 : 14
  const LWg = forExport ? 1.2 : 1, LWa = forExport ? 1.8 : 1.2, LWc = forExport ? 3 : 2
  // 屏上跟界面（无衬线）、导出跟报告（衬线）—— canvas 取不到 CSS 变量，栈定义在 shared/lbFont.js。
  // 这张图的其余尺度（字号 / 线宽 / 边距）本来就已按 forExport 分两档，字体是最后一项没分的。
  const stack = forExport ? DOC_FONT_STACK : uiFontStack()
  const font = (px, w) => (w ? w + ' ' : '') + px + 'px ' + stack
  const mL = forExport ? 68 : PAD.mL, mR = forExport ? 22 : PAD.mR, mT = forExport ? 46 : PAD.mT, mB = forExport ? 54 : PAD.mB
  const pw = W - mL - mR, ph = H - mT - mB
  const A = curAxis.value
  const r = xr.value
  if (!r) return
  const pts = points.value.filter((p) => p && p.y != null && Number.isFinite(p.y))
  const ymax = niceYMax(Math.max(curY.value || 0, ...pts.map((p) => p.y), 0.001))
  const X = (x) => { const t = posOf(x, r, A); return t == null ? null : mL + t * pw }
  const Y = (y) => mT + ph - (y / (ymax || 1)) * ph

  if (forExport) {
    ctx.fillStyle = pal.text; ctx.font = font(FST, '600'); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
    ctx.fillText(targetLabel.value + ' vs ' + A.label + (props.station ? ('  ·  ' + props.station) : ''), mL, 30)
  }

  // 网格 + 刻度
  ctx.strokeStyle = pal.grid; ctx.fillStyle = pal.sub; ctx.lineWidth = LWg
  ctx.font = font(FS)
  const yTicks = 5
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle'
  for (let i = 0; i <= yTicks; i++) {
    const yv = ymax * i / yTicks, yy = Y(yv)
    ctx.beginPath(); ctx.moveTo(mL, yy); ctx.lineTo(W - mR, yy); ctx.stroke()
    ctx.fillText(yv.toFixed(Math.min(4, Math.max(0, Math.ceil(-Math.log10(ymax / yTicks)) + 1))), mL - (forExport ? 9 : 6), yy)
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'top'
  for (const t of xTicksFor(r, A, ctx, pw, forExport)) {
    const xx = X(t.v); if (xx == null) continue
    ctx.strokeStyle = pal.grid
    if (t.minor) {
      ctx.save(); ctx.globalAlpha = 0.4
      ctx.beginPath(); ctx.moveTo(xx, mT); ctx.lineTo(xx, mT + ph); ctx.stroke()
      ctx.restore(); continue
    }
    ctx.beginPath(); ctx.moveTo(xx, mT); ctx.lineTo(xx, mT + ph); ctx.stroke()
    ctx.fillStyle = pal.sub
    // 两端标签居中会顶出画布（99.99999 有 8 个字符），按半宽收进画布内
    const hw = ctx.measureText(t.label).width / 2
    ctx.fillText(t.label, Math.max(hw + 1, Math.min(xx, W - hw - 1)), mT + ph + (forExport ? 8 : 5))
  }

  // 轴线
  ctx.strokeStyle = pal.axis; ctx.lineWidth = LWa
  ctx.beginPath(); ctx.moveTo(mL, mT); ctx.lineTo(mL, mT + ph); ctx.lineTo(W - mR, mT + ph); ctx.stroke()

  // 轴标题
  ctx.fillStyle = pal.text; ctx.font = font(FS)
  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'
  ctx.fillText(A.label + ' (' + A.unit + ')', mL + pw / 2, H - (forExport ? 8 : 4))
  ctx.save(); ctx.translate(forExport ? 22 : 12, mT + ph / 2); ctx.rotate(-Math.PI / 2); ctx.textBaseline = 'middle'; ctx.fillText(targetLabel.value + ' (dB)', 0, 0, ph - 8); ctx.restore()

  // 曲线
  if (pts.length > 1) {
    ctx.strokeStyle = pal.curve; ctx.lineWidth = LWc; ctx.lineJoin = 'round'; ctx.beginPath()
    let prev = null, dashed = false
    for (const p of points.value) {
      if (p.y == null || !Number.isFinite(p.y)) { prev = null; continue }
      const xx = X(p.x); if (xx == null) { prev = null; continue }
      const yy = Y(p.y)
      if (!!p.extrapolated !== dashed) {
        ctx.stroke(); ctx.beginPath()
        dashed = !!p.extrapolated
        ctx.setLineDash(dashed ? [4 * LWc, 2 * LWc] : [])
        if (prev) ctx.moveTo(prev.x, prev.y)
      }
      if (!prev) ctx.moveTo(xx, yy)
      else ctx.lineTo(xx, yy)
      prev = { x: xx, y: yy }
    }
    ctx.stroke(); ctx.setLineDash([])
  }

  // 当前算例标记
  const mx = (curX.value != null && curY.value != null) ? X(curX.value) : null
  if (mx != null && mx >= mL - 0.5 && mx <= W - mR + 0.5) {
    const my = Y(curY.value)
    ctx.strokeStyle = pal.marker; ctx.lineWidth = forExport ? 1.4 : 1; ctx.setLineDash(forExport ? [5, 4] : [3, 3])
    ctx.beginPath(); ctx.moveTo(mx, mT + ph); ctx.lineTo(mx, my); ctx.lineTo(mL, my); ctx.stroke(); ctx.setLineDash([])
    ctx.fillStyle = pal.marker; ctx.beginPath(); ctx.arc(mx, my, forExport ? 5 : 3.5, 0, Math.PI * 2); ctx.fill()
    ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; ctx.font = font(FSM, '600')
    ctx.fillText(curY.value.toFixed(3) + ' dB', Math.min(mx + (forExport ? 9 : 6), W - mR - (forExport ? 82 : 65)), my - (forExport ? 7 : 5))
  }

  // 悬停十字
  if (!forExport && hover.value) {
    ctx.strokeStyle = pal.sub; ctx.lineWidth = 1; ctx.setLineDash([2, 3])
    ctx.beginPath(); ctx.moveTo(hover.value.px, mT); ctx.lineTo(hover.value.px, mT + ph); ctx.stroke(); ctx.setLineDash([])
    ctx.fillStyle = pal.curve; ctx.beginPath(); ctx.arc(hover.value.px, hover.value.py, 3, 0, Math.PI * 2); ctx.fill()
  }
}
function draw() {
  const cv = canvas.value; if (!cv) return
  const ctx = cv.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  drawTo(ctx, cssW, cssH, false)
}
function resize() {
  const cv = canvas.value, w = wrap.value; if (!cv || !w) return
  dpr = window.devicePixelRatio || 1
  // clientWidth 含 wrap 的 padding，不扣掉画布会顶出右边被 .rp 的 overflow 裁掉
  const cs = getComputedStyle(w)
  const inner = w.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0)
  cssW = Math.max(280, Math.floor(inner)); cssH = 240
  cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssH * dpr)
  cv.style.width = cssW + 'px'; cv.style.height = cssH + 'px'
  draw()
}

// 悬停读数：取横向位置最近的采样点（对数轴上按位置比按值近，否则读数总粘在高可用度那一端）
function onMove(e) {
  const cv = canvas.value, r = xr.value; if (!cv || !r || !points.value.length) return
  const A = curAxis.value
  const rect = cv.getBoundingClientRect()
  const pw = cssW - PAD.mL - PAD.mR, ph = cssH - PAD.mT - PAD.mB
  const t = Math.max(0, Math.min(1, (e.clientX - rect.left - PAD.mL) / (pw || 1)))
  let best = null, bd = Infinity
  for (const p of points.value) {
    if (p.y == null) continue
    const pt = posOf(p.x, r, A); if (pt == null) continue
    const d = Math.abs(pt - t)
    if (d < bd) { bd = d; best = { p, t: pt } }
  }
  if (!best) { hover.value = null; return }
  const ymax = niceYMax(Math.max(curY.value || 0, ...points.value.filter((p) => p.y != null).map((p) => p.y), 0.001))
  hover.value = { x: best.p.x, y: best.p.y, px: PAD.mL + best.t * pw, py: PAD.mT + ph - (best.p.y / (ymax || 1)) * ph }
  draw()
}
function onLeave() { hover.value = null; draw() }

// —— 导出 PNG ——
// file:save 写失败（文件被占用等）不抛、只回 {ok:false,error}：看返回值，失败就在按钮旁出错误本身
const expErr = ref('')
async function exportPng() {
  if (!exportFile) return
  expErr.value = ''
  try {
    // 高 DPI 导出（逻辑 880×470 × 3 → 2640×1410 物理像素），报告里放大也清晰
    const scale = 3
    const W = 880, H = 470
    const cv = document.createElement('canvas')
    cv.width = W * scale; cv.height = H * scale
    const ctx = cv.getContext('2d'); ctx.scale(scale, scale)
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'
    drawTo(ctx, W, H, true)
    const blob = await new Promise((res, rej) => cv.toBlob((b) => b ? res(b) : rej(new Error('toBlob 失败')), 'image/png'))
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const nm = targetLabel.value + '_' + AXES[axis.value].label + (props.station ? ('_' + props.station) : '') + '.png'
    const r = await exportFile({ defaultName: nm, data: bytes, filters: [{ name: 'PNG 图片', extensions: ['png'] }] })
    if (r && !r.ok && !r.canceled) expErr.value = '导出失败：' + (r.error || '')
    else if (r && r.ok) emit('exported', r.path || (Array.isArray(r.paths) && r.paths[0]) || r.filePath || '')
  } catch (e) { expErr.value = '导出失败：' + ((e && e.message) || e) }
}

let _ro = null
onMounted(() => {
  nextTick(() => { resize(); runSweep() })
  if (window.ResizeObserver && wrap.value) { _ro = new ResizeObserver(() => resize()); _ro.observe(wrap.value) }
  else window.addEventListener('resize', resize)
})
onBeforeUnmount(() => { if (_ro) _ro.disconnect(); else window.removeEventListener('resize', resize); clearTimeout(_sweepT) })

const hoverText = computed(() => hover.value
  ? (`${curAxis.value.label} ${fmtX(hover.value.x)} ${curAxis.value.unit} → ${targetLabel.value} ${hover.value.y.toFixed(3)} dB`)
  : '')
</script>

<template>
  <div class="rp">
    <div class="rp-bar">
      <select v-model="target" class="rp-sel" :title="targetLabel">
        <option v-for="[key, zh, en] in targets" :key="key" :value="key" :disabled="key === 'dnd' && result?.direction === 'up'">{{ byLang(zh, en) }}</option>
      </select>
      <span class="rp-lb">vs</span>
      <select v-model="axis" class="rp-sel">
        <option value="availability">年可用度</option>
        <option value="frequency">频率</option>
        <option value="rainRate">降雨率</option>
        <option value="elevation">仰角</option>
      </select>
      <span class="rp-rng">
        <input v-model="range.min" class="rp-inp" :class="{ wide: curAxis.log }" type="number" step="any" title="下限" />
        <span class="rp-dash">–</span>
        <input v-model="range.max" class="rp-inp" :class="{ wide: curAxis.log }" type="number" step="any" title="上限" />
        <span class="rp-unit">{{ curAxis.unit }}</span>
      </span>
      <span class="rp-flex"></span>
      <span v-if="!xr" class="rp-err">{{ byLang('扫描范围无效', 'Invalid sweep range') }}</span>
      <span v-if="expErr"  class="rp-err" :title="expErr">{{ expErr }}</span>
      <button class="rp-png" :disabled="!points.length" title="导出曲线为 PNG（用于报告）" @click="exportPng">导出 PNG</button>
    </div>
    <div ref="wrap" class="rp-canvas-wrap">
      <canvas ref="canvas" :title="byLang('虚线为雨衰外推估算', 'Dashed lines show extrapolated rain attenuation')" @mousemove="onMove" @mouseleave="onLeave"></canvas>
      <div v-if="loading" class="rp-loading">计算中…</div>
    </div>
    <div class="rp-foot">
      <span v-if="hoverText" class="rp-hover">{{ hoverText }}</span>
    </div>
  </div>
</template>

<style scoped>
.rp { --rp-mark: #b05318; border: 1px solid var(--border); border-radius: var(--r-box, 3px); overflow: hidden; background: var(--surface); }
:global(html[data-theme='dark']) .rp { --rp-mark: #d2792f; }
.rp-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 8px; border-bottom: 1px solid var(--border); background: var(--surface-2); }
.rp-lb { font-size: var(--fs-3); color: var(--text-muted); }
.rp-sel { max-width: 160px; font: inherit; font-size: var(--fs-3); padding: 2px 5px; border: 1px solid var(--field-border); border-radius: var(--r-ctl, 2px); background-color: var(--surface); color: var(--text); }
.rp-rng { display: inline-flex; align-items: center; gap: 3px; }
.rp-inp { width: 58px; font: inherit; font-size: var(--fs-3); padding: 2px 4px; border: 1px solid var(--field-border); border-radius: var(--r-ctl, 2px); background: var(--surface); color: var(--text); }
/* 可用度轴要放得下 99.99999（8 字符）+ 数字输入框自带的步进箭头 */
.rp-inp.wide { width: 96px; }
.rp-dash { color: var(--text-faint); }
.rp-unit { font-size: var(--fs-2); color: var(--text-faint); margin-left: 2px; }
.rp-flex { flex: 1 1 auto; }
.rp-png { font: inherit; font-size: var(--fs-3); height: var(--h-ctl); white-space: nowrap; padding: 0 9px; border: 1px solid var(--border); background: var(--surface); color: var(--text); border-radius: var(--r-ctl, 2px); cursor: pointer; }
.rp-png:hover:not(:disabled) { border-color: var(--accent); }
.rp-png:disabled { opacity: .5; cursor: default; }
.rp-err { color: var(--danger); font-size: var(--fs-1); max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rp-canvas-wrap { position: relative; padding: 4px; }
.rp-canvas-wrap canvas { display: block; width: 100%; }
.rp-loading { position: absolute; top: 8px; right: 12px; font-size: var(--fs-2); color: var(--text-faint); }
.rp-foot { padding: 4px 10px 6px; border-top: 1px solid var(--border); min-height: 20px; }
.rp-hover { font-size: var(--fs-2); font-family: var(--font-mono); color: var(--accent); }
</style>
