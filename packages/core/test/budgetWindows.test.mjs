// 桌面预算窗口的创建参数以及端到端链路条的真实模板。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import { createRenderer, nextTick } from 'vue'
import { createGrdBinding } from '../../../src/linkbudget/grdBinding.js'
import { useE2eZoom } from '../../../src/e2e/useE2eZoom.js'
const read = path => readFileSync(new URL('../../../'+path, import.meta.url),'utf8').replaceAll('\r\n','\n')
const main = read('electron/main.js')
const starts = [...main.matchAll(/openTool\(\w+, \{ key: '([^']+)'[^\n]+startMaximized: true/g)].map(m=>m[1]).sort()
assert.deepEqual(starts,['e2e','linkbudget','ngso','regen'])
const openTool = main.match(/function openTool\([\s\S]*?\n\}/)[0]
for(const remembered of [true,false]){
  const actions=[]
  class Win {
    constructor(opt){actions.push(opt.show)}
    maximize(){actions.push('maximize')}
    show(){actions.push('show')}
    on(){}
    isMinimized(){return false}
    isDestroyed(){return false}
    focus(){actions.push('focus')}
  }
  const S={geometry:()=>({maximized:remembered,opt:{}}), remember(){},kit:{watch(){}}}
  const create=Function('BrowserWindow','winShell','winTheme','join','__dirname','app','loadPage','bindDevTools','_toolWins','return '+openTool)(
    Win,()=>S,{winBg:()=>''},()=>'', '',{},()=>{},()=>{},new Set())
  const w = create(null,{startMaximized:true},{})
  assert.deepEqual(actions,[false,'maximize','show'])
  assert.equal(create(w,{startMaximized:true},{}),w)
  assert.deepEqual(actions,[false,'maximize','show','focus'])
}
// 仅待采样时显示缺测，波束外和失效匹配使用站表的默认占位。
const geoView=read('src/linkbudget/LinkBudgetApp.vue')
const rows = []
const binding = createGrdBinding({rows,defaults:{},satellite:r=>r,defaultSite:()=>({lon:0,lat:0}),
  resolve:key=>key==='X|A' ? {node:{lon:0},ant:{file:'a.grd'}} : null,
  sample:(_s,_a,_c,pts)=>pts.map(()=>null)})
const placeholder=Function('grdBinding','defaultSiteValue','defSite',geoView.match(/const ghostOf = \(row, f\) => \{[\s\S]*?\n\}/)[0]+'\nreturn ghostOf')(binding,()=>null,{value:null})
for (const [key,route] of [['rxEIRP','eirpKey'],['G_Ts','gtKey']]) {
  const row = {grd:{[route]:'X|A'}}
  rows.push(row)
  binding.invalidate()
  assert.equal(placeholder(row,{key}),'—')
  await binding.refresh()
  assert.equal(placeholder(row,{key}),null)
  assert.equal(binding.warning(row,key),'超出波束覆盖')
  for (const match of ['X|missing','']) {
    row.grd[route]=match
    binding.invalidate()
    assert.equal(placeholder(row,{key}),null)
  }
}
const source=read('src/e2e/ChainStrip.vue')
const {descriptor:d}=parse(source)
const script=compileScript(d,{id:'chain'})
assert.deepEqual(compileTemplate({source:d.template.content,filename:'ChainStrip.vue',id:'chain',compilerOptions:{bindingMetadata:script.bindings}}).errors,[])
const summary=Function('props','numStrict','return '+source.slice(source.indexOf('function nodeSummary'),source.indexOf('const nodeTypeLabel')))({satVal:(nd,key)=>nd.ov[key]},Number)
for(const [kind,key,label] of [['txp','eirpSat','EIRPs'],['regen','eirp','EIRP']]){
  assert.deepEqual(summary({kind,ov:{[key]:52,gt:2}}),[[label,'52 dBW'],['G/T','2 dB/K']])
  assert.deepEqual(summary({kind,ov:{[key]:0,gt:-10.2}}),[[label,'0 dBW'],['G/T','-10.2 dB/K']])
}
assert.doesNotMatch(d.styles[0].content,/text-overflow:\s*ellipsis|line-clamp/)
console.log('预算窗口默认最大化、窗口复用、节点参数独立显示验证通过')

// 模块创建后立刻开算，没有等待 300 ms 的机会。执行组件中实际的刷新函数和组参前代码。
import { slantWgs84Max } from '../../../src/shared/slantRange.js'
for (const [view, regen] of [['ngso/NgsoLinkBudgetApp',false], ['regen/RegenLinkBudgetApp',true]]) {
  const vue = read('src/'+view+'.vue')
  const start = vue.indexOf(regen ? 'async function computeModule(mode)' : 'async function compute()')
  const prefix = vue.slice(vue.indexOf(regen ? "if (mode === 'uplink' || mode === 'downlink')" : 'await waitForStationGeo(linkRows)',start),
    vue.indexOf(regen ? 'genAtStart[mode]' : 'const gen0 = _inGen',start))
  assert.ok(prefix.includes('await nextTick()'))
  const sides = [{latKey:'latitude',staAltKey:'altitude',eKey:'minElevation',dKey:'slantRange'},
    {latKey:'rxLatitude',staAltKey:'rxAltitude',eKey:'rxMinElevation',dKey:'rxSlantRange'}]
  const row={_id:'1',latitude:39.9042,rxLatitude:30,altitude:10,rxAltitude:0,minElevation:10,rxMinElevation:20}
  const rx = regen ? {...row,_id:'2'} : row
  const env={linkRows:[row],txStations:[row],rxStations:[rx],MANUAL_SIDES:sides,MANUAL_TX:sides[0],MANUAL_RX:sides[1],
    geoManual:{value:true},pf:parseFloat,satOfRow:()=>({form:{orbitAltitude:1200}}),satConfigs:[{}],rowsOf:()=>[row],
    effRow:r=>r,effSide:r=>r,slantWgs84Max,_slantT:null,nextTick:async()=>{},isSpaceTerminal:()=>false,
    waitForStationGeo:async()=>{await Promise.resolve();row.altitude=.047911}}
  const fn=Function(...Object.keys(env),[
    vue.match(/const rowSlant = .*\n/)[0],vue.slice(vue.indexOf('const slantSig ='),vue.indexOf('let _slantT')),
    'return async function(mode){',prefix,'}'
  ].join('\n'))(...Object.values(env))
  await fn('uplink')
  assert.equal(row.slantRange,slantWgs84Max(39.9042,.047911,10,1200).toFixed(2))
  assert.equal(rx.rxSlantRange,slantWgs84Max(30,0,20,1200).toFixed(2))
  row.slantRange='2300'
  await fn('uplink')
  assert.equal(row.slantRange,'2300')
  rx.rxMinElevation=60
  await fn('downlink')
  assert.equal(rx.rxSlantRange,slantWgs84Max(30,0,60,1200).toFixed(2))
}
console.log('NGSO 与再生式首次计算、手填保留、换仰角立即计算通过')

// 端到端的缩放只写本窗比例，桌面页面缩放与纯浏览器 CSS 缩放不能叠加。
{
  const storage = new Map([['lb/fontSize', '17'], ['e2e/zoom', '80']])
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)
  } })
  globalThis.window = new EventTarget()
  const { createApp } = createRenderer({ insert() {}, remove() {}, createComment: () => ({}) })
  let state
  const mount = setter => {
    const app = createApp({ setup() { state = useE2eZoom(setter); return () => null } })
    app.mount({})
    return app
  }
  const key = async value => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key: value, ctrlKey: true })
    window.dispatchEvent(event)
    await nextTick()
    return event.defaultPrevented
  }
  try {
    const factors = []
    const desktop = mount(factor => factors.push(factor))
    assert.deepEqual([factors.at(-1), state.cssScale.value], [0.8, 1])
    assert.ok(await key('+'))
    assert.equal(factors.at(-1), 0.9)
    for (let i = 0; i < 10; i++) state.stepZoom(1)
    await nextTick()
    assert.equal(factors.at(-1), 1.5)
    await key('0')
    assert.equal(factors.at(-1), 1)
    desktop.unmount()
    assert.equal(await key('-'), false)
    const browser = mount()
    for (let i = 0; i < 6; i++) state.stepZoom(-1)
    await nextTick()
    assert.deepEqual([state.cssScale.value, storage.get('e2e/zoom'), storage.get('lb/fontSize')], [0.7, '70', '17'])
    browser.unmount()
  } finally {
    delete globalThis.window
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  }
}
