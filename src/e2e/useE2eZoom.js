import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const KEY = 'e2e/zoom'
export const MIN_ZOOM = 70
export const MAX_ZOOM = 150
const STEP = 10

function readZoom() {
  try {
    const n = Number(localStorage.getItem(KEY))
    if (n >= MIN_ZOOM && n <= MAX_ZOOM && n % STEP === 0) return n
  } catch { /* 本地存储不可用 */ }
  return 100
}

export function useE2eZoom(setZoomFactor) {
  const zoom = ref(readZoom())
  // 桌面端用 Chromium 的页面缩放，弹窗、菜单、鼠标坐标随页面一起换算。
  // 纯浏览器预览没有 preload，只有此时需要在工作台内换算 CSS 坐标。
  const cssScale = computed(() => setZoomFactor ? 1 : zoom.value / 100)
  watch(zoom, (value, previous) => {
    setZoomFactor?.(value / 100)
    if (previous != null) {
      try { localStorage.setItem(KEY, String(value)) } catch { /* ignore */ }
    }
  }, { immediate: true })

  function stepZoom(direction) {
    zoom.value = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom.value + direction * STEP))
  }
  function onKey(e) {
    if (e.defaultPrevented || e.isComposing || !(e.ctrlKey || e.metaKey) || e.altKey) return
    if (e.key === '+' || e.key === '=') stepZoom(1)
    else if (e.key === '-') stepZoom(-1)
    else if (e.key === '0') zoom.value = 100
    else return
    e.preventDefault()
  }
  function onWheel(e) {
    if (!e.ctrlKey || !e.deltaY || e.defaultPrevented) return
    e.preventDefault()
    stepZoom(-Math.sign(e.deltaY))
  }
  onMounted(() => {
    window.addEventListener('keydown', onKey)
    window.addEventListener('wheel', onWheel, { passive: false })
  })
  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKey)
    window.removeEventListener('wheel', onWheel)
  })
  return { zoom, cssScale, stepZoom }
}
