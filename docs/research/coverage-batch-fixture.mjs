import { createApp, ref, h } from 'vue'
import '../../src/styles/global.css'
import GrdBatchExport from '../../src/components/GrdBatchExport.vue'
import { setLang } from '../../src/shared/i18n/runtime.js'
import { useGrdCoverage } from '../../src/viz/grd/useGrdCoverage.js'
import { freshModel, buildRecord } from '../../src/viz/grd/gaussStk.js'
import { batchTargets, runCoverageBatch } from '../../src/viz/grd/batchExport.js'

const g = useGrdCoverage(() => null, () => null)
const sat = g.addSatellite({ name: 'GEO 110.5°E', lon: 110.5 })
for (const [name, list] of [['Ku-East', [-2, 0, 2]], ['Ku-West', [-4, -5]]]) {
  const record = buildRecord({ models: [freshModel({ id: 'm' })], beams: list.map(az => ({ az, el: 0, model: 'm' })) })
  await g.createAnalyticAntenna(sat.folder, { name, record, activate: name === 'Ku-East', select: name === 'Ku-East' })
}
const saved = JSON.stringify(g.getState())
const grd = useGrdCoverage(() => null, () => null)
await grd.restoreState(JSON.parse(saved))
const before = JSON.stringify(grd.getState())
const format = ref('kml')
createApp({ render: () => format.value && h(GrdBatchExport, {
  sat: grd.sats.value.find(s => s.folder === sat.folder), grd, format: format.value, timeMs: Date.UTC(2026, 11, 14), onClose: () => { format.value = '' }
}) }).mount('#app')
window.fixture = {
  async bench(n) {
    const model = useGrdCoverage(() => null, () => null)
    const node = model.addSatellite({ name: 'GEO', lon: 0 })
    const beams = Array.from({ length: n }, (_, i) => ({ az: (i % 10 - 4) / 2, el: Math.floor(i / 10) / 2, model: 'm' }))
    const record = buildRecord({ models: [freshModel({ id: 'm' })], beams })
    await model.createAnalyticAntenna(node.folder, { name: 'Test', record, activate: false, select: false })
    const targets = batchTargets(node, model, 'all')
    const options = { format: 'kml', digits: 6, colors: 'drawn', bore: true, lang: 'en' }
    const { token } = await window.api.coverageBatch.begin(options)
    let t0 = performance.now(), last = t0, longest = 0, bytes = 0, ticks = 0
    function tick() {
      const t = performance.now()
      longest = Math.max(longest, t - last)
      last = t
      ticks++
    }
    const timer = setInterval(tick, 10)
    try {
      const result = await runCoverageBatch({ targets, grd: model, options, signal: new AbortController().signal,
        save: (stem, data) => { bytes += data.length; return window.api.coverageBatch.write(token, stem, data) }
      })
      tick()
      return { files: result.files, errors: result.errors.length, ms: Math.round(last - t0), maxGapMs: +longest.toFixed(1), ticks, bytes }
    } finally { clearInterval(timer); await window.api.coverageBatch.end(token) }
  },
  unchanged: () => before === JSON.stringify(grd.getState()),
  reopen() { document.documentElement.dataset.theme = 'dark'; setLang('en'); format.value = 'gxt' },
  set(index, value) {
    const el = document.querySelectorAll('.batch select')[index]
    el.value = value
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
}
