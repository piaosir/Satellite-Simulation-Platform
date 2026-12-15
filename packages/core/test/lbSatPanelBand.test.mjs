// 资源库卫星编辑器：四窗字段、旧库频段与手填频率。运行 npm test -- lbSatPanelBand
import { ngsoSatFacts } from '../../../src/shared/lbSatFacts.js'
import { withoutRetiredKeys } from '../../../src/shared/lbRetiredKeys.js'
import { buildMiniConfig } from '../../../src/shared/lbMiniExport.js'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const require = createRequire(import.meta.url)
const { parse, compileScript } = require('@vue/compiler-sfc')
const VUE = require('@vue/runtime-core')
const { createRenderer, h, reactive, ref, nextTick, defineComponent } = VUE

let pass = 0, fail = 0
function ok(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (extra !== undefined && extra !== '' ? `  (${extra})` : ''))
  cond ? pass++ : fail++
}
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')

for (const file of ['linkbudget/params', 'ngso/ngsoParams', 'regen/regenParams', 'e2e/e2eParams']) {
  const P = await import('../../../src/' + file + '.js')
  const { SAT_FIELDS } = P
  ok(file + ' 卫星库无旧选项', !SAT_FIELDS.some(f => ['rainXpdMode', 'frequencyBand', 'art21Date', 'art21Res147'].includes(f.key)))
  if (file === 'linkbudget/params') ok('GSO 轨位为主参数', SAT_FIELDS.find(f => f.key === 'orbitPosition')?.hero)
  if (file === 'linkbudget/params' || file === 'ngso/ngsoParams') {
    const satForm = { frequencyBand: 'C', centerFrequency: '6', rxCenterFrequency: '19.45' }
    const m = buildMiniConfig({ P, mod: file.startsWith('ngso') ? 'NGSO' : 'GEO', forms: { satForm } })
    ok(file + ' 小程序导出保留混合频率、不带旧档位', !('frequencyBand' in m.satelliteParams) &&
      m.linkParams[1].centerFrequency === '6' && m.linkParams[1].rxCenterFrequency === '19.45')
    const old = reactive(withoutRetiredKeys({ frequencyBand: 'C', centerFrequency: '', rxCenterFrequency: '' }))
    const sat = structuredClone(P.splitForm(old).satParams)
    ok(file + ' 旧配置的缺省数值可通过 IPC', sat.rxNoiseDefaults?.receiver === 40 && !('frequencyBand' in sat))
  }
}

{
  const legacy = { frequencyBand: 'C', centerFrequency: '6', rxCenterFrequency: '19.45', uplinkPolarization: 'V', downlinkPolarization: 'H' }
  const { freq } = ngsoSatFacts({ form: legacy })
  ok('NGSO / 再生式工作台只列上行、下行与极化', freq.map(f => f.label).join(',') === '上行,下行,极化' &&
    freq.map(f => f.value).join(',') === '6,19.45,V/H')
  const clean = withoutRetiredKeys(legacy)
  ok('旧配置移除标签且不改显式频率', !('frequencyBand' in clean) && !('rxNoiseDefaults' in clean) &&
    clean.centerFrequency === '6' && clean.rxCenterFrequency === '19.45' && legacy.frequencyBand === 'C')
  const empty = withoutRetiredKeys({ frequencyBand: 'ExtC', centerFrequency: '', rxCenterFrequency: '' })
  ok('旧配置双空时保留历史噪温数值', !('frequencyBand' in empty) && empty.rxNoiseDefaults?.antenna === 30 && empty.rxNoiseDefaults?.receiver === 40)
  const e2e = withoutRetiredKeys({ frequencyBand: 'C', orbitClass: 'GSO' })
  ok('端到端卫星库只剥离旧字段', !('frequencyBand' in e2e) && !('rxNoiseDefaults' in e2e) && e2e.orbitClass === 'GSO')
}

// —— ① 静态：三窗库编辑器带 :key="cfg.id" ——
for (const [win, tag] of [
  ['src/linkbudget/LinkBudgetApp.vue', 'SatellitePanel'],
  ['src/ngso/NgsoLinkBudgetApp.vue', 'NgsoSatellitePanel'],
  ['src/regen/RegenLinkBudgetApp.vue', 'RegenSatPanel']
]) {
  const src = read(win)
  ok(`${win.split('/').pop()}：工作台及报告入口不再展示或生成频段`, !/frequencyBand|satelliteBand|sceneBand|:band=|label: ['"]频段/.test(src))
  const at = src.indexOf('<' + tag + ' ')
  const end = at < 0 ? -1 : src.indexOf('/>', at)
  const el = at < 0 || end < 0 ? '' : src.slice(at, end)
  ok(`${win.split('/').pop()}：<${tag}> 带 :key="cfg.id"`, /\s:key="cfg\.id"/.test(el), el.slice(0, 60))
}

// —— ② 真组件挂载 ——
// import 子句 → 从模块表取值的 const 声明（只认编译产物里那几种单行写法）
function bindImport(clause, spec) {
  const s = JSON.stringify(spec)
  let rest = clause.trim()
  const ns = /^\*\s+as\s+([\w$]+)$/.exec(rest)
  if (ns) return `const ${ns[1]} = __mod(${s})`
  const out = []
  const def = /^([A-Za-z_$][\w$]*)\s*(?:,\s*([\s\S]*))?$/.exec(rest)
  if (def) { out.push(`const ${def[1]} = __mod(${s}).default`); rest = (def[2] || '').trim() }
  const named = /^\{([^}]*)\}$/.exec(rest)
  if (named) {
    const list = named[1].split(',').map((x) => x.trim()).filter(Boolean).map((x) => x.replace(/\s+as\s+/, ': '))
    out.push(`const { ${list.join(', ')} } = __mod(${s})`)
  } else if (rest) throw new Error('无法解析的 import 子句：' + clause)
  return out.join('; ')
}
// SFC → 组件定义：编译脚本 → import / export 改写 → new Function 求值
async function loadPanel(rel, stubs) {
  const { descriptor, errors } = parse(read(rel), { filename: rel })
  if (errors.length) throw new Error(rel + ' 解析失败：' + errors[0])
  const code = compileScript(descriptor, { id: 'lbsp' }).content
  const specs = []
  const body = code.split('\n').map((line) => {
    const m = /^import\s+(.+?)\s+from\s+['"]([^'"]+)['"];?\s*$/.exec(line)
    if (m) { specs.push(m[2]); return bindImport(m[1], m[2]) }
    if (/^export default /.test(line)) return line.replace(/^export default /, '__exports.default = ')
    if (/^export (async function|function|const|let|class) /.test(line)) return line.replace(/^export /, '')
    if (/^(import|export)\b/.test(line)) throw new Error(rel + ' 编译产物里有未支持的 import / export：' + line)
    return line
  }).join('\n')
  const table = {}
  for (const spec of new Set(specs)) {
    if (spec === 'vue') { table[spec] = VUE; continue }
    if (stubs[spec]) { table[spec] = stubs[spec]; continue }
    if (/\.vue$/.test(spec)) { table[spec] = { default: {} }; continue }   // 子组件：不渲染模板，用不到
    const abs = join(ROOT, dirname(rel), spec)
    try { table[spec] = await import(pathToFileURL(abs).href) } catch (e) { throw new Error(`${rel} 的依赖 ${spec} 加载失败（需要时在本测试里补桩）：${e.message}`) }
  }
  const exp = {}
  new Function('__mod', '__exports', body)((spec) => table[spec], exp)   // eslint-disable-line no-new-func
  return { ...exp.default, render: () => null }
}

const POOL_STUB = { ensureSearchPool: async () => ({ all: [], customNames: [] }), findPoolByNorad: async () => null, orbitSpecOf: () => null }
const GEO_SLOT_STUB = { fmtGeoSlot: () => '', geoSlotOfOmm: () => '', geoSlotOfSatrec: () => '', geoLonAtEpoch: () => null, isGeoSatrec: () => false }
const PANELS = [
  {
    name: 'GSO SatellitePanel', file: 'src/linkbudget/SatellitePanel.vue', stubs: {},
    props: (c) => ({ form: c.form, fields: [], satTree: [], sel: c.grd, localFolder: 'lb:' + c.id })
  },
  {
    name: 'NGSO NgsoSatellitePanel', file: 'src/ngso/NgsoSatellitePanel.vue',
    stubs: { './satSearchPool.js': POOL_STUB, '../shared/geoSlot.js': GEO_SLOT_STUB },
    props: (c) => ({ form: c.form, fields: [], satTree: [], ngsoSat: c.ngsoSat, showTree: true, showSearch: true })
  },
  {
    name: '再生式 RegenSatPanel', file: 'src/regen/RegenSatPanel.vue',
    stubs: { '../ngso/satSearchPool.js': POOL_STUB, '../shared/geoSlot.js': GEO_SLOT_STUB },
    props: (c) => ({ form: c.form, fields: [], ngsoSat: c.ngsoSat, satTree: [] })
  }
]

// 无 DOM 的最小渲染器（只要组件生命周期与响应式，不画任何东西）
const nodeOps = {
  insert() {}, remove() {}, createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  setText() {}, setElementText() {}, parentNode: () => null, nextSibling: () => null, patchProp() {}
}
const { createApp } = createRenderer(nodeOps)
const tick = async () => { await nextTick(); await nextTick() }
// 两颗手填频率的库条目：Ku 星 14.0 / 12.25、C 星 5.925 / 3.7（都不等于各自频段的预设）
const mkSats = () => reactive([
  { id: 'sat1', form: { frequencyBand: 'Ku', centerFrequency: '14.0', rxCenterFrequency: '12.25' }, grd: { satFolder: '', eirpKey: '', gtKey: '', fpId: '', fpNo: '' }, ngsoSat: { mode: 'manual', orbit: null, name: '', noradId: null, folder: '' } },
  { id: 'sat2', form: { frequencyBand: 'C', centerFrequency: '5.925', rxCenterFrequency: '3.7' }, grd: { satFolder: '', eirpKey: '', gtKey: '', fpId: '', fpNo: '' }, ngsoSat: { mode: 'manual', orbit: null, name: '', noradId: null, folder: '' } }
])
const freqOf = (c) => `${c.form.centerFrequency}/${c.form.rxCenterFrequency}`

for (const P of PANELS) {
  const Panel = await loadPanel(P.file, P.stubs)
  // 父组件 = LbLibrary 的骨架：v-if="selected" 里 <slot :cfg="selected" />；keyed 决定插槽内容带不带 :key
  const mount = (sats, selId, keyed) => {
    let made = 0
    const Wrapped = { ...Panel, setup(props, ctx) { made++; return Panel.setup(props, ctx) } }
    const Lib = defineComponent({
      setup() {
        return () => {
          const c = sats.find((x) => x.id === selId.value) || sats[0]
          return c ? h('div', [h(Wrapped, { ...P.props(c), ...(keyed ? { key: c.id } : null) })]) : null
        }
      }
    })
    const app = createApp(Lib)
    app.config.warnHandler = () => {}
    app.mount({})
    return { app, made: () => made }
  }

  // a. 不加 key（故障现场的组件结构）：同一实例换 form，手填频率不变
  {
    const sats = mkSats(), selId = ref('sat1')
    const m = mount(sats, selId, false)
    await tick()
    selId.value = 'sat2'; await tick()
    ok(`${P.name}：同一实例换到 C 条目，手填频率不动`, freqOf(sats[1]) === '5.925/3.7', freqOf(sats[1]))
    selId.value = 'sat1'; await tick()
    ok(`${P.name}：再点回 Ku 条目，手填频率不动`, freqOf(sats[0]) === '14.0/12.25', freqOf(sats[0]))
    ok(`${P.name}：确是同一实例在换 form（复现故障结构）`, m.made() === 1, '实例数 ' + m.made())
    sats[0].form.frequencyBand = 'Ka'; await tick()
    ok(`${P.name}：旧频段变化不改手填频率`, freqOf(sats[0]) === '14.0/12.25', freqOf(sats[0]))
    m.app.unmount()
  }

  // b. 加 key（三窗现行结构）：换条目即重建
  {
    const sats = mkSats(), selId = ref('sat1')
    const m = mount(sats, selId, true)
    await tick()
    selId.value = 'sat2'; await tick()
    ok(`${P.name}（:key）：换到 C 条目即重建、手填频率不动`, m.made() === 2 && freqOf(sats[1]) === '5.925/3.7', `实例数 ${m.made()} · ${freqOf(sats[1])}`)
    sats[1].form.frequencyBand = 'Ku'; await tick()
    ok(`${P.name}（:key）：重建后旧字段不影响实际频率`, freqOf(sats[1]) === '5.925/3.7', freqOf(sats[1]))
    // 库从盘上重载（applyLibrary 整组换成新对象，id 不变）：组件不重建、form 换了身份，频段也不同——不是用户改频段
    sats.splice(0, sats.length, ...mkSats().map((c) => (c.id === 'sat2' ? { ...c, form: { frequencyBand: 'Ka', centerFrequency: '27.8', rxCenterFrequency: '17.9' } } : c)))
    await tick()
    ok(`${P.name}（:key）：库重载成新对象（同 id），新表单的手填频率不动`, m.made() === 2 && freqOf(sats[1]) === '27.8/17.9', `实例数 ${m.made()} · ${freqOf(sats[1])}`)
    m.app.unmount()
  }
}

console.log(`lbSatPanelBand：${pass} 通过，${fail} 失败`)
if (fail) process.exit(1)
