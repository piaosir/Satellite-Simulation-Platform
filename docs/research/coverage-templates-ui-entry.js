import { createApp, h, ref, nextTick } from 'vue'
import { createPinia } from 'pinia'
import '../../src/styles/global.css'
import { setTheme } from '../../src/stores/theme.js'
import { setLang } from '../../src/shared/i18n/runtime.js'
import { useGrdCoverage } from '../../src/viz/grd/useGrdCoverage.js'
import GrdSetSections from '../../src/components/GrdSetSections.vue'

// Isolated test data. The GRD parser, two coverage settings variants and dialog run unmodified.
const raw = ['Field', '++++', '1', '2 3 2 6', '0 0', '0 0']
for (const dx of [0, 1]) {
  raw.push('-4 -4 4 4', '9 9 0')
  for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) {
    const E = 10 ** ((40 - 3 * ((x - dx) ** 2 + y * y)) / 20)
    raw.push(E + ' 0 ' + E * 0.02 + ' 0')
  }
}
const files = new Map()
window.api = { coverageGrd: {
  save: async (file, content) => { files.set(file, content); return { file } },
  raw: async file => ({ text: files.get(file) })
}, exportFile: async ({ data }) => { window.savedJSON = JSON.parse(data); return { canceled: true } } }
const variant = ref('ground')
const grd = useGrdCoverage(() => null, () => null)
async function init() {
  setTheme('light')
  setLang('zh')
  for (const [name, lon, ants] of [['GEO 87.5°E', 87.5, ['Ku East', 'Ku West', 'Ka 01']], ['GEO 115°E', 115, ['Ka 02', 'Ka 03', 'Ku 04']]]) {
    const sat = grd.addSatellite({ name, lon })
    for (const ant of ants) await grd.importSynthGrd(sat.folder, ant, raw.join('\n') + '\n')
  }
  const key = grd.antList()[0].key
  await grd.setActiveKey(key)
  // 单独创建冷加载副本验证解析 Worker 不会碰绘图缓存。
  const frozen = useGrdCoverage(() => null, () => null)
  frozen.sats.value = JSON.parse(JSON.stringify(grd.sats.value))
  const decoded = await frozen.captureAntennas([key])(key)
  if (decoded.beams.length !== 2 || frozen.getPerfContext(key) || !decoded.beams[0].beam.c1re.length) throw Error('GRD Worker')
  grd.s.lineWidth = 3.4
  grd.s.pol = 'P1'
  grd.s.gainOffset = 2.25
  await nextTick()
  const app = createApp({ render: () => h('div', { style: { width: '360px' } }, h(GrdSetSections, { key: variant.value, variant: variant.value, grd })) })
  app.use(createPinia())
  app.mount('#app')
  Object.assign(window, { grd, variant, setLang, setTheme })
}
init()
