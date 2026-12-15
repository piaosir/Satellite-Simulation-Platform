import assert from 'node:assert/strict'
import { computed, reactive } from 'vue'
import core from '../index.js'
import { buildParams, defaultForm } from '../../../src/linkbudget/params.js'
import { createGrdBinding, markGrdEdit } from '../../../src/linkbudget/grdBinding.js'

const node = { lon:0, lat:0, altKm:550, live:true }
const ant = { file:'test.grd', name:'A' }
const cfg = { pol:'RSS' }
let ok = true, id = 'a'
const row = {rxLongitude:'0',rxLatitude:'0',rxAltitude:'0.586',rxEIRP:'46',G_Ts:'2'}
const manual = {...row,rxEIRP:'41'}
const pending = []
const rows = [row, manual]
const binding = createGrdBinding({
  rows, defaults:{rxEIRP:'46',G_Ts:'2'}, satellite:()=>({id,grd:{eirpKey:'s|A'}}),
  resolve:()=>ok ? {node,ant,cfg} : null, defaultSite:()=>null,
  sample:(_s,_a,_c,pts)=>new Promise(resolve=>pending.push({resolve,pts}))
})
const refresh = async (value,force=false) => {
  const p = binding.refresh(force)
  if (pending.length) pending.shift().resolve([value])
  await p
}
await refresh(40)
assert.equal(row.rxEIRP,'40')
assert.equal(binding.isManual(row,'rxEIRP'),false)
assert.equal(binding.isManual(manual,'rxEIRP'),true)
assert.equal(manual.rxEIRP,'41')
row.rxLongitude = '20'
binding.invalidate()
assert.equal(row.rxEIRP,'')
assert.ok(binding.problem(row))
await refresh(null)
assert.equal(row.rxEIRP,'')
assert.equal(binding.problem(row),'')
assert.equal(binding.warning(row,'rxEIRP'),'超出波束覆盖')
assert.equal(binding.pattern(row,'rxEIRP').file,ant.file)
row.rxLongitude='0'
const first=binding.refresh(true)
const stale=pending.shift()
assert.equal(stale.pts[0].hKm,.586)
cfg.pol='P1'
await refresh(0,true)
stale.resolve([40]);await first
assert.equal(row.rxEIRP,'0')
assert.equal(binding.problem(row),'')
assert.equal(binding.warning(row,'rxEIRP'),'')
node.noEph=true
await refresh(40)
assert.equal(row.rxEIRP,'')
assert.equal(binding.problem(row),'')
assert.equal(binding.warning(row,'rxEIRP'),'方向图不可用')
assert.equal(binding.pattern(row,'rxEIRP'),null)
node.noEph=false
await refresh(40)
node.lon=10
await refresh(32.65)
assert.equal(row.rxEIRP,'32.65')
id='b'
await refresh(10)
assert.equal(row.rxEIRP,'10')
ok=false
await refresh(123)
assert.equal(row.rxEIRP,'')
assert.equal(binding.problem(row),'')
assert.equal(binding.pattern(row,'rxEIRP'),null)
assert.equal(manual.rxEIRP,'41')
assert.equal(binding.warning(manual,'rxEIRP'),'')
ok=true
const request=binding.refresh(true)
row.rxEIRP='46'
markGrdEdit(row,'rxEIRP')
pending.shift().resolve([222])
await request
assert.equal(row.rxEIRP,'46')
assert.equal(binding.isManual(row,'rxEIRP'),true)
await binding.refresh(true)
assert.equal(pending.length,0)
assert.equal(manual.rxEIRP,'41')
assert.equal(binding.problem(row),'')
assert.equal(binding.pattern(row,'rxEIRP'),null)

// 北京同址回环：失效一路不能影响另一路，整批读图失败不能沿用上次的增益。
const form = { ...defaultForm(), rsCode:'5/4' }
const site = reactive({ ...form })
const grd = { eirpKey:'rx', gtKey:'tx' }
let rx = 41
const both = createGrdBinding({
  rows:[site], defaults:form, satellite:()=>({grd}), defaultSite:()=>null,
  resolve:key=>key==='missing' ? null : {node,ant:{file:key}},
  sample:(_s,a)=>a.file==='tx' ? [6] : rx === undefined ? [] : [rx]
})
const budget = r => {
  const {satParams,linkParams} = buildParams(form,form,r,r)
  const result = core.computeLinkMode(satParams,linkParams,{mode:'margin'})
  assert.ok(result.success,result.message)
  return result.data.exact
}
await both.refresh()
assert.deepEqual([site.rxEIRP,site.G_Ts],['41','6'])
const rxPattern = computed(()=>both.pattern(site,'rxEIRP'))
rx = undefined
await both.refresh(true)
assert.equal(both.problem(site),'')
assert.deepEqual([site.rxEIRP,site.G_Ts],['','6'])
assert.equal(rxPattern.value,null)
assert.equal(both.pattern(site,'G_Ts').file,'tx')
assert.deepEqual(budget(site),budget({...form,G_Ts:'6'}))
rx = null
await both.refresh()
assert.equal(rxPattern.value.file,'rx')
assert.equal(both.problem(site),'')
assert.equal(both.warning(site,'rxEIRP'),'超出波束覆盖')
assert.equal(both.warning(site,'G_Ts'),'')
assert.deepEqual(budget(site),budget({...form,G_Ts:'6'}))
grd.eirpKey = grd.gtKey = 'missing'
both.invalidate()
assert.equal(both.problem(site),'')
assert.deepEqual([site.rxEIRP,site.G_Ts],['',''])
assert.deepEqual(budget(site),budget(form))
grd.eirpKey = 'rx'
rx = 44
await both.refresh()
assert.equal(site.rxEIRP,'44')
assert.equal(both.problem(site),'')
assert.equal(both.warning(site,'rxEIRP'),'')
console.log('方向图换星、手填、零值、无星历、波束外、乱序回包验证通过')
