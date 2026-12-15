// 桌面预算窗口的创建参数以及端到端链路条的真实模板。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import { createGrdBinding } from '../../../src/linkbudget/grdBinding.js'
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
