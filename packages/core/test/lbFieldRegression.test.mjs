import assert from 'node:assert/strict'
import core from '../index.js'
import sweep from '../utils/linkSweep.js'
import { buildNgsoScene, buildRegenScene, satForSide } from '../../../src/shared/lbLinkScene.js'
const satParams = { satelliteName:'Chinasat-6E', orbitPosition:115.5, frequencyBand:'Ku' }
const sites = [[115.51,40.4,.586], [113.56,17.46,0], [110.75,19.63,.015]]
const cases = [[0,1,27.6,11.5],[1,0,13.86,17.8],[2,0,14.25,18.27],[0,2,28,12.3]]
const opt = {mode:'balance'}
const specs = cases.map(([a,b,centerFrequency,rxCenterFrequency]) => {
  const [longitude,latitude,altitude] = sites[a], [rxLongitude,rxLatitude,rxAltitude] = sites[b]
  return {longitude,latitude,altitude,rxLongitude,rxLatitude,rxAltitude,altitudeUnit:'km',
    centerFrequency,rxCenterFrequency,uplinkPolarization:a===0?'L':'H',downlinkPolarization:a===0?'V':'R',uplinkAvailability:99.5,rxDownlinkAvailability:99.5}
})
const results = specs.map(l => core.computeLinkMode(satParams,l,opt))
for (const {data:d,message} of results) console.log(d ?
  [d.elevationResult,d.rxElevationResult,d.uplinkRainAttenuation,d.downlinkRainAttenuationResult,
    d.uplinkRainXPDResult,d.downlinkRainXPDResult,d.paRecommendation,d.linkmargin].join(' | ') : message)
const grids = []
for (const p of [99.5,99.9,100]) {
  const linkParams = {...specs[0],uplinkAvailability:p,rxDownlinkAvailability:p}
  const spec = {engine:'geo',satParams,linkParams,opt,autoGeo:true,
    x:{key:'rxLongitude',target:'link',min:110.5,max:120.5,steps:11},
    y:{key:'rxLatitude',target:'link',min:0,max:40,steps:41},
    geo:{sat:{lon:115.5,lat:0,alt:35786}}}
  const r = sweep.sweepLink2D(spec)
  console.log(p,r.ok,r.fail,r.masked,r.message)
  grids.push({spec,r})
}
assert.ok(Math.abs(results[0].data?.uplinkRainAttenuation-4.102)<.001)
assert.ok(Math.abs(results[0].data?.downlinkRainAttenuationResult-1.819)<.001)
for (const {data:d,success,message} of results) {
  assert.ok(success,message)
  for (const k of ['elevationResult','rxElevationResult','uplinkRainAttenuation','downlinkRainAttenuationResult','paRecommendation','linkmargin'])
    assert.ok(d[k] != null && Number.isFinite(+d[k]),k)
}
for (const {spec,r} of grids) {
  assert.deepEqual([r.ok,r.masked,r.fail],[451,0,0])
  const pinned = {mode:'power',powerW:r.pin.powerW}
  for (let j=0;j<41;j++) {
    const linkParams = {...spec.linkParams,rxLatitude:r.ys[j],rxRainRate:'',rxAltitude:''}
    const line = sweep.sweepLink({...spec,opt:pinned,linkParams})
    for (let i=0;i<11;i++) {
      const cell = r.series.linkmargin[j*11+i]
      const point = core.computeLinkMode(satParams,{...linkParams,rxLongitude:r.xs[i]},pinned)
      assert.ok(point.success,point.message)
      assert.ok(Math.abs(cell-line.series.linkmargin[i])<1e-8)
      assert.ok(Math.abs(cell-point.data.exact.linkmargin)<1e-8)
    }
  }
}

// 整批采样失败和波束外均按无图入算，几何不可见仍然留白。
const base = grids[0].spec
const pattern = {rx:{key:'rxEIRP',required:true,file:'test.grd'}}
const small = {...base,x:{...base.x,steps:2}, y:{...base.y,steps:2},geo:{...base.geo,pattern}}
// 旧窗口传入的不可用匹配等价于无图，保留几何筛选和站表参数。
for (const scan of [sweep.sweepLink, sweep.sweepLink2D]) {
  const input = {...small, x:{...small.x, max:220}, linkParams:{...small.linkParams,rxEIRP:43}}
  const noPattern = scan({...input,geo:base.geo})
  for (const rx of [{...pattern.rx,unavailable:true}, {key:'rxEIRP',required:true}]) {
    const result = scan({...input,geo:{...base.geo,pattern:{rx}}},{samplePattern:()=>assert.fail('无图不应调用采样')})
    assert.ok(result.ok > 0 && result.status.includes(1))
    assert.deepEqual(result.status,noPattern.status)
    assert.deepEqual(result.series.linkmargin,noPattern.series.linkmargin)
  }
}
// 工作点固定，基准站的 55 dBW 不能铺到方向图无数据的点。
const sampled = {...small,opt:{mode:'power',powerW:20},linkParams:{...small.linkParams,rxEIRP:'55'}}
const fallback = sweep.sweepLink2D({...sampled,geo:base.geo,linkParams:small.linkParams})
for (const samplePattern of [null,()=>{throw new Error('文件不可用')},()=>[40],()=>[NaN,NaN,NaN,NaN]]) {
  const result = sweep.sweepLink2D(sampled,{samplePattern})
  assert.deepEqual([result.ok,result.fail,result.masked,result.missing],[4,0,0,0])
  assert.deepEqual([...result.status],[0,0,0,0])
  assert.match(result.message,/方向图不可用/)
  assert.deepEqual(result.series.linkmargin,fallback.series.linkmargin)
  assert.ok(result.feas.every(Number.isFinite))
  assert.ok(result.series.siteAltitude.every(Number.isFinite))
}
const patternPartial = (_spec,points) => points.map(({lon,hKm})=>{
  assert.ok(Number.isFinite(hKm))
  return lon>115.5 ? null : 40
})
const partial = sweep.sweepLink2D(sampled,{samplePattern:patternPartial})
assert.deepEqual([...partial.status],[0,0,0,0])
assert.deepEqual([partial.maskBeam,partial.maskGeom,partial.fail],[0,0,0])
assert.match(partial.message,/超出波束覆盖 2 点/)
assert.notEqual(partial.series.linkmargin[0],fallback.series.linkmargin[0])
assert.equal(partial.series.linkmargin[1],fallback.series.linkmargin[1])
const line = sweep.sweepLink({...sampled, linkParams:{...sampled.linkParams,rxLatitude:0}}, {samplePattern:patternPartial})
assert.deepEqual([...line.status],[0,0])
assert.equal(line.series.linkmargin[1],partial.series.linkmargin[1])
assert.ok(Math.abs(line.series.linkmargin[0]-partial.series.linkmargin[0])<1e-8)
assert.equal(sweep.sweepLink({...small,x:{...small.x,min:'110.5°'}}).xs.length,0)
console.log('缺测、波束外、1D/2D 方向图联动通过')

// 真实星位下，站址变动既改变可见性，也改变预算的瞬时几何。
// 以平台快照解算器（satellite.js）逐点组参，独立复核扫描器的 WGS84 计算。
const orbit = {type:'snapshot',lonDeg:0,latDeg:0,altKm:550}
const ground = {lonDeg:0,latDeg:0,altKm:0,minElevDeg:0}
const start = core.solveNgsoMutualWorstCase({orbit,tx:ground,rx:ground})
const power = {mode:'power',powerW:100}
const params = {
  longitude:0,latitude:0,altitude:0,rxLongitude:0,rxLatitude:0,rxAltitude:0,altitudeUnit:'km',
  distanceMode:'slantRange',slantRange:550,minElevation:90,pathAzimuth:180,orbitAltitude:550,
  rxDistanceMode:'slantRange',rxSlantRange:550,rxMinElevation:90,rxPathAzimuth:180,rxOrbitAltitude:550
}
for (const [engine,side,solve] of [
  ['ngso','tx',core.computeLinkModeNGSO], ['ngso','rx',core.computeLinkModeNGSO],
  ['regen-up','tx',core.computeRegenUplinkMode], ['regen-down','rx',core.computeRegenDownlinkMode]
]) {
  const rx = side === 'rx'
  const sceneOf = geom => {
    const row = {data:solve(satParams,params,power).data,geom}
    const p = {linkParams:params,satParams}
    return engine === 'ngso' ? buildNgsoScene(row,p) : buildRegenScene(row,p,rx?'down':'up')
  }
  const sat = satForSide(sceneOf(start),side)
  assert.deepEqual(sat,{lon:0,lat:0,alt:550})
  const x = {key:rx?'rxLongitude':'longitude',target:'link',min:0,max:33,steps:4}
  const y = {key:rx?'rxLatitude':'latitude',target:'link',min:0,max:1,steps:2}
  const spec = {engine,satParams,linkParams:params,opt:power,x,y,geo:{sat}}
  const keys = rx ? ['rxElevationResult','rxAzimuthResult','rxSlantRangeResult','downlinkFSLResult','linkmargin']
    : ['elevationResult','azimuthResult','slantRangeResult','uplinkFSLResult','linkmargin']
  const grid = sweep.sweepLink2D(spec)
  assert.deepEqual([grid.ok,grid.maskGeom,grid.fail],[6,2,0],engine+' '+grid.message)
  for (const [j,latDeg] of grid.ys.entries()) {
    const line = sweep.sweepLink({...spec,linkParams:{...params,[y.key]:latDeg}})
    for (const [i,lonDeg] of grid.xs.entries()) {
      const site = {...ground,lonDeg,latDeg}
      const g = core.solveNgsoMutualWorstCase({orbit,tx:rx?ground:site,rx:rx?site:ground})
      const k = j*grid.nx+i
      assert.equal(grid.status[k],g.feasible?0:1)
      assert.equal(line.status[i],grid.status[k])
      if (!g.feasible) {
        assert.equal(line.series.linkmargin[i],null)
        assert.ok(Number.isNaN(grid.series.linkmargin[k]))
        continue
      }
      const leg = rx?g.worst.dn:g.worst.up
      const updated = rx
        ? {rxMinElevation:leg.elevDeg,rxPathAzimuth:leg.azDeg,rxSlantRange:leg.slantKm}
        : {minElevation:leg.elevDeg,pathAzimuth:leg.azDeg,slantRange:leg.slantKm}
      const point = solve(satParams,{...params,...updated,[x.key]:lonDeg,[y.key]:latDeg},power)
      assert.ok(point.success,point.message)
      for (const key of keys) {
        assert.ok(Math.abs(grid.series[key][k]-point.data.exact[key])<1e-7,[engine,side,key,lonDeg,latDeg].join(' '))
        assert.equal(grid.series[key][k],line.series[key][i])
      }
    }
  }
  // 22° 经差对应 1.005° 仰角，低仰角可算，只有设置 5° 工作门限后才应屏蔽。
  const gate = sweep.sweepLink({...spec,geo:{sat,minElev:{[side]:5}}})
  assert.deepEqual([...gate.status],[0,0,1,1])
  // 赤道站与卫星正好相切时，单点传播模型明确拒绝 0°。
  const horizon = Math.acos(6378.137/(6378.137+sat.alt))*180/Math.PI
  const edge = sweep.sweepLink({...spec,geo:{sat:{...sat,lon:horizon}},x:{...x,min:-1,max:1,steps:3}})
  assert.deepEqual([...edge.status],[1,1,0])
  const zero = solve(satParams,{...params,[rx?'rxMinElevation':'minElevation']:0},power)
  assert.ok(!zero.success && /仰角超出范围/.test(zero.message))
  // 手动几何仅给仰角、斜距或轨高。示意星不能用于筛选或改写预算。
  const schematic = sceneOf(null)
  assert.equal(schematic.schematicSat,true)
  assert.equal(satForSide(schematic,side),null)
  const fixed = sweep.sweepLink({...spec,geo:null})
  assert.deepEqual(fixed.series[keys[2]],[550,550,550,550])
}
// 600 km 空间站向下看 550 km 卫星，站高按旧米制传入。地面仰角门限不适用。
const spacecraft = {
  engine:'regen-up',satParams,opt:power,geo:{sat:{lon:0,lat:0,alt:550},minElev:{tx:10}},
  linkParams:{...params,altitudeUnit:'m',altitude:600000,distanceMode:'altitude'},
  x:{key:'longitude',min:0,max:60,steps:5}
}
const spaceLine = sweep.sweepLink(spacecraft)
assert.equal(spaceLine.series.elevationResult[0],-90)
assert.equal(spaceLine.series.slantRangeResult[0],50)
assert.deepEqual([...spaceLine.status],[0,0,0,4,1]) // 45° 穿过大气，60° 穿过地球
assert.match(spaceLine.message,/穿过大气层/)
for (const bad of [
  {...spacecraft,geo:{sat:{lon:0,lat:null,alt:550}}},
  {...spacecraft,linkParams:{...params,latitude:'2 deg'}}
]) {
  assert.deepEqual([...sweep.sweepLink(bad).status],[3,3,3,3,3])
}
console.log('NGSO 双向、再生式上下行实际星位逐点对照、手动几何隔离及空间终端通过')
