// 复现 CV-03..06。使用自建两波束文件、两点 TEME 星历、Vue 组件和实际性能表宿主，不读工作区业务配置。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync,mkdtempSync,writeFileSync,utimesSync,rmSync,renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import createGrd from '../../../electron/services/grd.js'
import { parseGrd } from '../../../src/viz/grd/parse.js'
import { createRenderer, nextTick } from 'vue'
import { parse, compileScript } from 'vue/compiler-sfc'
import sampler from '../utils/grdSampler.js'
import { usePerfTable, perfDefaultOpts } from '../../../src/viz/grd/usePerfTable.js'
import { perfGeomOf,useSatPerfTable } from '../../../src/viz/grd/useSatPerfTable.js'
import { setOverlays } from '../../../src/viz/constellation/satPos.js'
import { createPerfWinHost } from '../../../src/viz/grd/perfWinHost.js'
import { makeSampler } from '../../../src/analysis/sampling.js'
import { runRegions } from '../../../src/analysis/regionRun.js'
import { tableFrom } from '../../../src/viz/constellation/ephemTable.js'
import sat from '../../../src/viz/constellation/satellite.js'
import { A } from '../../../src/viz/wgs84.js'
import { antennaBasis, sampleBeamAt, fieldDb, projectGrid } from '../../../src/viz/grd/coverage.js'

globalThis.localStorage ??= { getItem() { return null }, setItem() {} }
globalThis.requestAnimationFrame = fn => { fn(0); return 0 }
globalThis.cancelAnimationFrame = () => {}
globalThis.window = { addEventListener() {}, removeEventListener() {},
  api: { coverageGrd: { save: async file => ({ file }) } } }
const { useGrdCoverage } = await import('../../../src/viz/grd/useGrdCoverage.js')
const close = (a,b,tol=1e-8) => assert.ok(Number.isFinite(a) && Number.isFinite(b) && Math.abs(a-b)<=tol, a+' vs '+b)
const tick = () => new Promise(resolve => setTimeout(resolve,0))
function pattern(count=2) {
  const out=['test','++++','1',count+' 3 2 6',...Array(count).fill('0 0')]
  for(let i=0;i<count;i++) {
    out.push('-5 -5 5 5','21 21 0')
    for(let y=-10;y<=10;y++) for(let x=-10;x<=10;x++){
      const a=10**((40-i*3-3*(x*x+y*y)/4)/20)
      out.push(a+' 0 0 0')
    }
  }
  return out.join('\n')+'\n'
}
const loaded=sampler.loadBin(sampler.buildBin(pattern()))
const cfg={pol:'RSS',gainOffset:0,boreType:'geo',boreLon:0,boreLat:0,boreLock:true,pathLoss:'relative',ctype:'abs'}
const opts=perfDefaultOpts()
opts.cols.param=true
const perf=usePerfTable()
const at=(ctx,lon,lat)=>perf.computeRows(ctx,opts,[{lon,lat}]).rows[0].param
const region=(ctx,lon,lat)=>makeSampler({metric:'param',beams:[{ctx,bm:ctx.beams[0]}]})[0].at(lon,lat).value
test('CV03 天底与偏轴点 · 主进程、逐束、对地表和区域分析',()=>{
  const hs=[300,500,550,800,1000,1200,1500,2000,8000,15000,20200,23000,35786,40000]
  console.log('星下点',hs.map(alt=>sampler.sampleMax(loaded,{lon:0,lat:0,alt},cfg,0,0)))
  for (const alt of hs) {
    const lon=179.99,lat=alt%3===0?0:48
    const s={lon,lat,alt},settings={...cfg,boreLon:lon,boreLat:lat}
    const basis=antennaBasis(lon,lon,lat,0,lat,alt)
    const ctx={basis,settings,igrid:6,icomp:3,meta:{satLon:lon,satLat:lat,satAlt:alt},
      beams:loaded.beams.map((beam,bi)=>({bi,beam}))}
    close(sampler.sampleMax(loaded,s,settings,lon,lat),40)
    for(const x of [lon,-179.96]){
      const val=at(ctx,x,lat)
      close(region(ctx,x,lat),val)
      close(sampler.sampleMax(loaded,s,settings,x,lat),val,0.005001)
      close(sampler.sampleAll(loaded,s,settings,x,lat).values[0],val,0.005001)
    }
  }
})
test('主进程严格模式区分网格域外、数据故障、缺测和真实零点',()=>{
  const dir=mkdtempSync(join(tmpdir(),'coverage-'))
  try{
    const service=createGrd(dir)
    const file='a.grd', path=join(dir,file)
    const req={strict:true,file,cfg,sat:{lon:0,lat:0,alt:550},points:[{lon:0,lat:0},{lon:90,lat:0},{lon:null,lat:0},{lon:0,lat:''},{lon:0,lat:0,hKm:null}]}
    assert.throws(()=>service.sample(req))
    writeFileSync(path,pattern())
    assert.deepEqual(service.sample(req),[40,null,null,null,null])
    const beam=loaded.beams[0],basis=antennaBasis(0,0,0,0,0,550)
    for (const [lon,lat,hKm] of [[null,0,0],[0,null,0],[0,0,null],[0,0,NaN],[0,0,'']]) {
      assert.equal(sampleBeamAt(beam,6,basis,lon,lat,{...cfg,hNadir:550,hKm}),null)
    }
    for(const hKm of [-.43,-.006,0,.586,10,47,100]){
      const param=sampleBeamAt(beam,6,basis,0,0,{...cfg,hNadir:550,hKm})
      const points=[{lon:0,lat:0,hKm}]
      close(service.sample({...req,points})[0],param.db,.005001)
      close(service.sampleBeams({...req,points}).values[0][0],param.db,.005001)
    }
    assert.equal(service.sample({...req,points:[{lon:180,lat:0,hKm:10}]})[0],null)
    for(const bad of [{sat:{lon:null,lat:0,alt:550}},{sat:{lon:0,alt:null}},
      {cfg:{...cfg,keptSets:[]}},{cfg:{...cfg,boreType:'sat'}},{cfg:{...cfg,boreType:'att'}}]){
      assert.throws(()=>service.sample({...req,...bad}))
    }
    const replacement=join(dir,'b.grd')
    writeFileSync(replacement,pattern(1).replace('100 0 0 0','10 0 0 0'))
    // 用户通过外部文件管理器替换成修改时间更旧的文件，原有磁盘缓存不能复用。
    utimesSync(replacement,1,1)
    renameSync(replacement,path)
    assert.equal(service.sample(req)[0],20)
    assert.equal(createGrd(dir).sample(req)[0],20)
    // 二进制是派生缓存。其损坏时重新解析原始文件，原始文件也损坏则仍然报错。
    writeFileSync(path+'.grdbin','corrupt')
    assert.equal(service.sample(req)[0],20)
    writeFileSync(path,'broken')
    assert.throws(()=>service.sample(req))
  }finally{rmSync(dir,{recursive:true,force:true})}
})
test('损坏网格在解析时隔离，缺少斜距或参考高度时禁止输出未经修正的增益',()=>{
  const original=pattern(1)
  for(const txt of [original.replace('100 0 0 0','100 0 NaN 0'),original.replace('-5 -5 5 5','-5 -5 -5 5'),
    original.replace('21 21 0','21.5 21 0'),original.replace('100 0 0 0','100 0 0')]){
    for(const parse of [parseGrd,sampler.parseGrd])assert.throws(()=>parse(txt))
  }
  const set={P1:[1],P2:[0],NX:1,NY:1}
  assert.ok(Number.isNaN(fieldDb(set,{slant:[0]},{...cfg,hNadir:550}).db[0]))
  assert.ok(Number.isNaN(fieldDb(set,{slant:[550]},cfg).db[0]))
})

async function fixture(count=2,whitDens=1,hooks={}) {
  const state={live:{lon:0,lat:0,altKm:550},flat:false}
  const sc={faceLonLat(){},setCoverageField(ls){state.layers=ls},patchCoverageLayers(ls){state.layers=ls}}
  const fl={setField(ls){state.flatLayers=ls}}
  const grd=useGrdCoverage(()=>sc,()=>state.flat?fl:null,()=>state.flat,hooks)
  grd.setLivePos(node=>node.noradId?state.live:null)
  const node=grd.addSatellite({name:'LEO',noradId:98765,...state.live})
  const key=await grd.importSynthGrd(node.folder,'A',pattern(count))
  Object.assign(grd.s,{...cfg,whitDens,fill:true,levels:[{v:30,color:'#00ff00'}]})
  await nextTick()
  grd.recompute()
  return {grd,key,state}
}
for(const [n,dens] of [[1,1],[2,1],[2,3]]) test('CV04 移星首帧 '+n+' 束 × '+dens,async()=>{
  const {grd,key,state}=await fixture(n,dens)
  close(state.layers[0].bore.peak,40,1e-5)
  state.live={...state.live,lon:10}
  grd.tickLive()
  const ctx=grd.getPerfContext(key),v=at(ctx,0,0)
  const first=structuredClone(state.layers)
  const initialExport=grd.exportContours()
  grd.recompute()
  console.log('首次 / 重绘 / 表',first[0].bore.peak,state.layers[0].bore.peak,v)
  close(v,40+20*Math.log10(550/Math.hypot(A*Math.sin(Math.PI/18),550+A*(1-Math.cos(Math.PI/18)))),1e-6)
  close(first[0].bore.peak,v,1e-5)
  assert.deepEqual(first,state.layers)
  state.flat=true
  grd.recompute()
  assert.deepEqual(first,state.flatLayers)
  const contours=grd.exportContours()
  close(contours[0].peak,v,0.005001)
  assert.deepEqual(initialExport,contours)
})
test('CV04 沿轨高度变化、返回原位置、经度接缝、手动与姿态指向、两种路损',async()=>{
  let yaw=0
  const {grd,key,state}=await fixture(2,1,{
    getAttAxes(m){
      const base=antennaBasis(m.satLon,m.satLon,m.satLat,yaw,m.satLat,m.satAlt)
      return {z:base.z,up:base.y,S:base.S}
    }
  })
  for(const boreType of ['geo','azel','att']){
    for(const pathLoss of ['relative','absolute']){
      Object.assign(grd.s,{boreType,boreLock:false,boreLon:state.live.lon,boreLat:state.live.lat,boreAz:0,boreEl:0,pathLoss})
      await nextTick()
      for(const [lon,lat,altKm] of [[179.99,72,710],[-179.99,75,1260],[10,30,1200],[0,0,550]]){
        yaw+=3
        state.live={lon,lat,altKm}
        grd.tickLive()
        const ctx=grd.getPerfContext(key)
        for(const [i,b] of ctx.beams.entries()){
          const beam=b.beam,g=beam.grid
          const projection=projectGrid(g,ctx.igrid,ctx.basis,null,null,true)
          const field=fieldDb({...beam,NX:g.NX,NY:g.NY},projection,{...ctx.settings,hNadir:altKm})
          close(state.layers[i].bore.peak,field.max)
          assert.deepEqual(beam.proj.slant,projection.slant)
        }
      }
    }
  }
})

test('CV04 静止源星下细微的姿态变化与目标位移也用新投影',async()=>{
  let d=0
  const {grd,key}=await fixture(1,1,{
    getAttAxes:()=>({z:[-Math.cos(d),Math.sin(d),0],up:[0,0,1]}),
    getTargetEcef:()=>[A+100,d*1000,0]
  })
  for(const boreType of ['att','sat']){
    d=0
    Object.assign(grd.s,{boreType,boreSat:'other'})
    await nextTick()
    grd.tickLive()
    d=4e-7
    assert.ok(grd.tickLive().moved.has(key),boreType)
    const ctx=grd.getPerfContext(key),beam=ctx.beams[0].beam
    const projection=projectGrid(beam.grid,ctx.igrid,ctx.basis,null,null,true)
    assert.deepEqual(beam.proj.lon,projection.lon,boreType)
  }
})

// 只编译脚本，用 Vue 自身的组件生命周期驱动选择与刷新，测试无需浏览器或真实星历文件。
async function mountPicker(grd,key,region) {
  const url=new URL('../../../src/analysis/BeamPicker.vue',import.meta.url)
  const {descriptor}=parse(readFileSync(url,'utf8'))
  const code=compileScript(descriptor,{id:'picker'}).content.replace(/from\s*['"]([^'"]+)['"]/g,
    (_,id)=>'from '+JSON.stringify(id.startsWith('.')?new URL(id,url).href:import.meta.resolve(id)))
  const component=(await import('data:text/javascript,'+encodeURIComponent(code))).default
  const result={values:[]}
  const app=createRenderer({insert(){},remove(){},createComment(){return {}}}).createApp(
    {...component,render(){return null}},{grd,region,initialKey:key,'onUpdate:modelValue':s=>result.values.push(s)})
  result.state=app.mount({}).$.setupState
  result.close=()=>app.unmount()
  await tick()
  return result
}
for(const isRegion of [true,false]) test('CV05 故障天线隔离 '+(isRegion?'区域':'剖面'),async()=>{
  const {grd,key,state}=await fixture()
  const fixed=grd.addSatellite({name:'fixed',lon:0,lat:0,altKm:550})
  const good=await grd.importSynthGrd(fixed.folder,'B',pattern())
  state.live=null
  grd.tickLive()
  const picker=await mountPicker(grd,good,isRegion)
  try{
    assert.equal(picker.state.beams.length,2)
    picker.state.keys=[key,good]
    await tick()
    assert.equal(picker.state.beams.length,2)
    assert.ok(picker.state.error)
    const choice=picker.values.at(-1)
    assert.equal(choice.beams.length,2)
    assert.equal(choice.failures.length,1)
    assert.ok(choice.failures[0].includes(key))
    assert.equal(choice.best,false)
    if(isRegion)assert.equal(choice.regionMode,'individual')
    assert.equal(makeSampler({...choice,best:true,regionMode:'joint'}).length,2)
    state.live={lon:0,lat:0,altKm:550}
    grd.tickLive()
    await picker.state.load()
    assert.equal(picker.state.beams.length,4)
    assert.equal(picker.state.error,'')
    assert.equal(picker.values.at(-1).failures.length,0)
    if(isRegion)assert.equal(picker.values.at(-1).regionMode,'joint')
    else assert.ok(picker.values.at(-1).best)
  }finally{picker.close()}
})
test('CV05 多区域一个无效时独立保留其余区域',async()=>{
  const {grd,key}=await fixture()
  const ctx=grd.getPerfContext(key)
  const selection={beams:ctx.beams.map((bm,id)=>({id,name:String(id),ctx,bm})),metric:'param',regionMode:'individual'}
  const valid={pts:[[-.05,0],[.05,0],[0,.05]]}
  const regions=[valid,{pts:[[0,101],[.05,0],[0,0]]},valid].map((p,i)=>({name:String(i),polygons:[p]}))
  const rows=[],errors=[]
  runRegions({selection,regions,resolution:8},()=>{},row=>rows.push(row),e=>errors.push(e))
  assert.deepEqual(rows.map(x=>x.region),['0','0','2','2'])
  assert.equal(errors.length,1)
  const run=(beams,failures=[])=>{
    rows.length=errors.length=0
    runRegions({selection:{...selection,beams,failures,regionMode:'joint'},regions,resolution:8},()=>{},row=>rows.push(row),e=>errors.push(e))
  }
  run(selection.beams)
  assert.equal(rows.length,2)
  assert.ok(rows.every(r=>r.service.beams.length===2))
  assert.equal(errors.length,1)
  run([...selection.beams,{name:'bad',bm:{beam:null},ctx}])
  assert.equal(rows.length,4)
  assert.ok(rows.every(r=>!r.service))
  assert.equal(errors.length,2)
  assert.ok(errors.some(e=>e.includes('bad')))
  run(selection.beams,['missing'])
  assert.equal(rows.length,4)
  assert.ok(rows.every(r=>!r.service))
  const invalid={...ctx,basis:{...ctx.basis,S:[NaN,0,0]}}
  run([...selection.beams,{...selection.beams[0],name:'geometry',ctx:invalid}])
  assert.equal(rows.length,4)
  assert.ok(rows.every(r=>!r.service))
  assert.ok(errors.some(e=>e.includes('geometry')))
  const merged=[]
  runRegions({selection,regions:[{name:'union',polygons:regions.flatMap(r=>r.polygons)}],resolution:8},()=>{},r=>merged.push(r),e=>errors.push(e))
  assert.equal(merged.length,0)
  assert.ok(errors.some(e=>e.includes('union')))
})
test('CV06 当前无星历时的航点端点、越界、无时间点、星历替换',async()=>{
  const {grd,key,state}=await fixture(1)
  state.live=null
  grd.tickLive()
  assert.equal(grd.getPerfContext(key).basis,null)
  const t=Date.parse('2026-12-14T00:00:00+08:00'),end=t+10000
  function source(lon){
    return {eph:tableFrom({t:[t,end],p:[t,end].flatMap(ms=>{
      const angle=sat.gstime(new Date(ms))+lon*Math.PI/180
      return [(A+550)*Math.cos(angle),(A+550)*Math.sin(angle),0]
    })})}
  }
  let rec=source(0),onAct,patch
  const api={open:async()=>({id:'one'}),list:async()=>[],onClosed(){},onAct(fn){onAct=fn},push:async(_,m)=>{patch=m.patch}}
  const model=usePerfTable()
  model.setOptsOf(key,opts)
  model.setStationsOf(key,[t-1,t,end,end+1,null].map((tMs,i)=>({id:String(i),city:String(i),lon:0,lat:0,tMs})))
  const host=createPerfWinHost({api,grd,perf:model,scene:()=>null,flat:()=>null,
    markers:()=>({}),polygons:()=>[],timeLabel:()=>'',tzMode:()=> 'utc',
    perfGeomEnv:()=>({srcRec:rec}),satcovTimes:()=>({now:new Date(end+1000)})})
  await host.attach()
  try{
    const id=await host.open('ground',key)
    onAct({id,key,kind:'ground',type:'ready'})
    await tick()
    console.log('各行',patch.rows.map(r=>r.param))
    assert.equal(patch.rows.length,5)
    assert.equal(patch.ctxBeams.length,1)
    for(const i of [0,3,4])assert.equal(patch.rows[i].param,null)
    for(const i of [1,2])close(patch.rows[i].param,40,1e-6)
    rec=source(10)
    host.refreshGround(key);await tick()
    close(patch.rows[1].param,32.65,.01)
    rec.eph.satnum='98765'
    setOverlays({'98765':[source(0).eph]})
    host.refreshGround(key);await tick()
    close(patch.rows[1].param,40,.000001)
    setOverlays(null)
    host.refreshGround(key);await tick()
    close(patch.rows[1].param,32.65,.01)
    const ctx=grd.getPerfContext(key)
    const shell=useSatPerfTable()
    shell.setActiveKey(key)
    const times={now:new Date(t-60000),ccNow:new Date(t)}
    const clockArgs=[]
    const geom=perfGeomOf({...ctx,settings:{...ctx.settings,boreType:'att'}},times,
      {srcRec:{...rec,_cc:true},attAt:(...args)=>{clockArgs.push(args);return null}})
    close(geom.srcMetaAt(t-60000).satLon,10,.000001)
    assert.equal(geom.srcMetaAt(t-60001),null)
    assert.equal(geom.basisAt(t-60000,geom.srcMetaAt(t-60000)),null)
    assert.deepEqual(clockArgs,[[t-60000,t]])
    for (const axes of [{}, {z:[0,0,0]}, {z:[0,NaN,1]}]) {
      const bad=perfGeomOf({...ctx,settings:{...ctx.settings,boreType:'att'}},times,{srcRec:rec,attAt:()=>axes})
      assert.equal(bad.basisAt(t,bad.srcMetaAt(t)),null)
    }
    shell.win.startMs=t
    shell.win.durH=.02
    await shell.computeWindows(ctx,null,[{name:'target',...source(0)}],times,[],0,{srcRec:rec})
    assert.ok(shell.session(key).winInfo.value)
    assert.equal(shell.session(key).ctxBeams.value.length,1)
    rec=null
    host.refreshGround(key);await tick()
    assert.ok(patch.rows.every(r=>r.param===null))
    state.live={lon:0,lat:0,altKm:550}
    host.onMoved(grd.tickLive().moved)
    await tick()
    assert.ok(patch.rows.slice(0,4).every(r=>r.param===null))
    close(patch.rows[4].param,40)
  }finally{host.detach();setOverlays(null)}
})
