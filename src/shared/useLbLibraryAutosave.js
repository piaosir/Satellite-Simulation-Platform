import { computed, nextTick, ref } from 'vue'
import { RETRY_MS } from './useConfigAutosave.js'
import { errText } from './errText.js'

// 四个预算窗口的资源库单独落盘。场景只保存条目 id，库的写入也必须收到成功回执。
export function useLbLibraryAutosave({ api, ns, serialize, autosave, toast, timers = { set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id) } }) {
  const error = ref('')
  let dirty = false, disposed = false, retry = 0
  let timer = null, readTimer = null, chain = Promise.resolve()
  let initial = null, edited = false

  // 读取失败和明确的空库要分开。无可用副本时静默重读，不能拿出厂条目覆盖原库。
  async function load(apply) {
    if (!api || disposed || edited) return
    let data
    try { data = await api.store.getLibrary(ns) }
    catch {
      if (disposed || edited) return
      initial ??= serialize()
      readTimer = timers.set(() => load(apply), RETRY_MS[Math.min(retry++, RETRY_MS.length - 1)])
      return
    }
    if (disposed || edited) return
    if (data) apply(data)
    initial = null
    retry = 0
    touch() // 空库初始化，已有库保存字段迁移
  }

  function schedule(delay) {
    timers.clear(timer)
    if (!disposed) timer = timers.set(flush, delay)
  }
  function touch() {
    if (!api || disposed) return
    edited = true
    timers.clear(readTimer)
    dirty = true
    schedule(500)
  }

  async function write() {
    // 写盘期间的编辑会重新置脏，关窗 / 并库调用者必须等到最新一份。
    while (dirty && !disposed) {
      timers.clear(timer)
      dirty = false
      try {
        const result = await api.store.saveLibrary(ns, serialize(), initial ? { initial } : undefined)
        if (result !== true) throw new Error(result?.locked ? '软件未激活' : result?.error || '写盘失败')
        error.value = ''
        retry = 0
      } catch (e) {
        dirty = true
        const first = !error.value
        error.value = '资源库保存失败：' + errText(e)
        if (first) toast(error.value)
        schedule(RETRY_MS[Math.min(retry++, RETRY_MS.length - 1)])
        return false
      }
    }
    return true
  }

  async function flush() {
    await nextTick() // 深监听先同步条目名并登记改动
    chain = chain.then(write, write)
    return chain
  }
  // 配置与资源库各有自己的计时器。手动重试、分享和关窗要检查两份回执。
  const saveError = computed(() => [autosave.error.value, error.value].filter(Boolean).join('；'))
  async function flushAll() {
    do {
      const libOk = await flush()
      const sceneOk = await autosave.flush()
      if (!libOk || !sceneOk) return false
    } while (dirty && !disposed)
    return true
  }
  function dispose() { disposed = true; timers.clear(timer); timers.clear(readTimer) }
  return { saveError, load, touch, flush, flushAll, dispose }
}
