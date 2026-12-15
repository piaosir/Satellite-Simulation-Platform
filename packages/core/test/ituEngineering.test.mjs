// 逐项验证工程预算接口，严格 ITU 接口保留适用域。
import assert from 'node:assert/strict'
import itu from '../utils/itu/index.js'
import { distribution } from '../utils/itu/elevationDistribution.js'
import { setMapDirectory } from '../data/ituMaps.js'
import { fileURLToPath } from 'node:url'
import core from '../index.js'

const base = {lat:35, lon:112, hsKm:0, el:49.2, f:14.25, R001:80, pol:'C', D:1.2, eta:0.6, rangeKm:36000}
const calc = q => itu.budgetPropagation({availability:99.9, ...base, ...q})
const near = (a,b,t=1e-9) => assert.ok([a,b].every(Number.isFinite) && Math.abs(a-b) <= t, [a,b].join(' vs '))
function check(r) {
  for (const k of ['AG','AR','AC','AS','AT']) assert.ok(Number.isFinite(r[k]) && r[k]>=0, k+' at '+[r.el,r.hsKm,r.p])
  near(r.AT, r.AG + Math.hypot(r.AC+r.AR, r.AS))
  near(r.AG, r.gas.Ao+r.gas.Aw)
  if (r.AR > 0) {
    assert.ok(Number.isFinite(r.XPD), 'XPD at '+r.el)
    near(r.XPD, r.predictedXPD ?? r.estimatedXPD)
  } else assert.equal(r.XPD, null)
}
const wet = calc({el:69.4,p:0.5})
check(wet)
assert.equal(wet.predictedXPD, null)
assert.equal(wet.xpdStatus, 'estimated')
near(wet.el, 69.4)
const strict = itu.propagation({...base,el:69.4,p:0.5})
for (const key of ['AG','AR','AC','AS','AT']) near(wet[key],strict[key])
near(wet.sky.total, strict.sky.total)
assert.equal(strict.XPD, null)
const theta = calc({el:69.4,p:.1})
near(theta.XPD, itu.rainXpd(theta.AR,base.f,45,60,.1).XPD)
assert.equal(itu.rainXpd(theta.AR,base.f,45,69.4,.1).status, 'range')
const frequencies = [.1,.15,.4,.45,.9,1,1.5,1.6,2,2.2,2.6,3.4,3.7,3.8,3.99,4,4.01,5,6,8,10,12,14,18,20,26,30,40,50,55,60,75,90,100]
for (const f of frequencies) {
  const path = calc({f,el:43.86,availability:99.99})
  check(path)
  if (f<4 || f>55) {
    assert.ok(path.AG>0 && path.AC>0 && path.AS>0 && path.AR>0)
    assert.equal(path.scint.status,'estimated')
    assert.equal(path.xpdStatus,'estimated')
  }
  for (const el of [0.1,4.9,89.999]) check(calc({f,el}))
  check(calc({f,R001:0}))
}
for (const el of [-1,0]) assert.throws(()=>calc({el}),/仰角/)
// 高频只在链路预算按实际频率作工程估算；独立雨衰及严格传播保持原频域。
for (const f of [100.01,120,200,200.001,350,350.01,556.936,800,1000]) {
  const path = calc({f})
  check(path)
  assert.equal(path.highFrequencyEstimate,true)
  assert.equal(path.totalStatus,'estimated')
  near(path.rain.k,itu.getCoefficients(f,base.pol,base.el)[0])
  near(path.xpdEstimate.fTerms,f)
  assert.ok(path.AC > 0)
  assert.equal(path.cloudStatus,f>200 ? 'estimated' : 'ok')
  if (f>350) {
    assert.equal(path.gas.method,'annex1-layered')
    near(path.AG,itu.slantPathLayered(f,path.gas.apparent,base.hsKm,100).A)
  }
}
near(calc({f:200}).AC,calc({f:200.000001}).AC,1e-6)
for (const availability of [99.9,100]) {
  const extended = calc({f:1000.01,availability})
  check(extended)
  assert.equal(extended.highFrequencyEstimate, true)
  assert.notEqual(extended.AG,calc({f:1000,availability}).AG)
  if (availability < 100) {
    assert.ok(extended.rain.k > 0 && extended.AR > 0)
    assert.notEqual(extended.rain.k,calc({f:1000,availability}).rain.k)
    assert.ok(Number.isNaN(itu.getCoefficients(1000.01,base.pol,base.el)[0]))
  }
  const f=availability===100 ? 351 : 120
  assert.throws(()=>itu.propagation({...base,f,availability}),/频率/)
  assert.throws(()=>itu.propagation({...base,f,availability,engineering:true}),/频率/)
  const link={latitude:39.9,longitude:116.4,rxLatitude:39.9,rxLongitude:116.4,
    centerFrequency:120,rxCenterFrequency:120,uplinkAvailability:availability,rxDownlinkAvailability:availability,
    orbitAltitude:550,rxOrbitAltitude:550,minElevation:40,rxMinElevation:40}
  for(const engine of [core.computeLinkMode,core.computeLinkModeNGSO,core.computeRegenUplinkMode,core.computeRegenDownlinkMode]) {
    const {success,data,message}=engine({orbitPosition:110.5},link,{mode:'power',powerW:120})
    assert.ok(success,message)
    assert.ok(Number.isFinite(data.exact.linkmargin))
    if (engine!==core.computeRegenDownlinkMode) near(data.exact.wavelengthResult,0.299792458/120)
    if (engine!==core.computeRegenUplinkMode) near(data.exact.rxWavelengthResult,0.299792458/120)
    if (availability<100) assert.ok(data.uplinkHighFrequencyEstimate || data.downlinkHighFrequencyEstimate)
  }
}
for(const islFreq of [120,2000]) {
  const {success,data,message}=core.computeRegenIslMode({islHopDistance:2000,islFreq},{})
  assert.ok(success,message)
  near(data.exact.islRfFreqResult,islFreq)
  near(data.exact.islRfFslResult,itu.freeSpaceLoss(islFreq,2000))
}
for (const el of [.1,1,2,3,4,4.679,4.9,4.99,5,5.01,10,20,30,45,59.99,60,60.01,65,70,80,85,89,89.99,90]) {
  const r=calc({el})
  check(r)
  assert.equal(r.el,el)
  if(el<5) assert.equal(r.cloudStatus,'estimated')
}
for (const availability of [50,90,94,95,98,99,99.5,99.9,99.90001,99.95,99.99,99.999,99.9999,99.99999,100]) {
  const path=calc({availability})
  check(path)
  if (availability<95) assert.equal(path.xpdStatus,'clear')
}
for (const p of [1,.1,.01,.001]) for(const f of [3.8,4.5,6,14.25,55]) {
  const x=calc({p,f}).XPD
  for(const factor of [.9999999,1.0000001]) near(calc({p:p*factor,f}).XPD,x,1e-5)
}
for(const pol of ['H','V','RHCP','LHCP']) for(const R001 of [0,undefined,80]) check(calc({pol,R001}))
let previous = Infinity
for (const h of [-430,-50,-6.648,-6,0,1,100,586,1000,3000,5000,10000,20000,30000,40000,45000,46000,47000,47500,50000,80000,99999,100000]) {
  const hsKm=h/1000
  const r=calc({hsKm,f:60,p:0})
  check(r)
  check(calc({hsKm,el:4.85}))
  assert.equal(r.hsKm,hsKm)
  if(h<100000) {
    assert.ok(r.gas.T>150 && r.gas.T<350 && r.gas.P>0 && r.AG>0)
    if (h>=10000) {
      assert.ok(r.AG < previous)
      const ratio = Math.cos(itu.apparentMrad(5,hsKm)/1000)/Math.cos(5*Math.PI/180)
      near(Math.cos(r.gas.apparent*Math.PI/180),ratio*Math.cos(base.el*Math.PI/180))
      near(r.AG,itu.slantPathLayered(60,r.gas.apparent,hsKm,100).A)
      previous = r.AG
    }
  } else assert.equal(r.AT,0)
}
const low=calc({el:4.85,lat:40,lon:47.75,hsKm:-.006648,p:0})
assert.ok(low.AG>calc({el:4.85,lat:40,lon:47.75,p:0}).AG)
const basin=core.calculateRainAttenuation({lat:40,lon:47.75,satLon:120,pol:'C',freq:14.25,availability:100})
near(basin.altitude,-.0066484375)
near(basin.elevation,4.84903643154648)
near(itu.gaseousAttenuationSite({lat:40,lon:47.75,f:14.25,el:basin.elevation,hsKm:basin.altitude,pPct:0}).A,.80088676284927)
assert.ok(basin.gasAtten>0)
// 北京 60 GHz 复现，独立 5 m 等距天顶积分检验 P.676 的可变厚度分层。
const beijing={lat:39.9,lon:116.4,satLon:115.5,pol:'C',freq:60,availability:100,altitudeUnit:'km'}
for(const [altitude,atten] of [[30,.16269304],[45,.00306649],[46,.00258158],[47,.00220123],[47.5,.00204191]]) {
  const result=core.calculateRainAttenuation({...beijing,altitude})
  near(result.gasAtten,atten,1e-8)
  assert.ok(result.propagation.gas.T>220 && result.propagation.gas.T<275)
}
let integral=0
for (let h=47.0025;h<100;h+=.005) {
  const g=itu.specificAttenuation(60,itu.refPressure(h),itu.refTemperature(h),itu.refWaterVapourDensity(h))
  integral+=(g.gammaO+g.gammaW)*.005
}
const zenith=calc({hsKm:47,f:60,p:0,el:90})
near(zenith.AG,integral,.001*integral)
near(zenith.gas.T,269.68413085362585)
assert.equal(core.calculateRainAttenuation({...beijing,altitude:100}).totalAtten,0)
const polar=calc({lat:75,lon:0,el:4.6})
assert.equal(polar.scint.method,'turbulent-path')
check(polar)
for (const waterFraction of [0,.5,1]) {
  const l=calc({el:4.999999,waterFraction})
  const h=calc({el:5,waterFraction})
  near(l.AC,h.AC,1e-6)
  near(l.AS,h.AS,1e-5)
}
// 独立低角对照。等距中点直接积分 γ dh / sin(θ_local)，与生产实现的
// 非等距球壳弦长求和独立。路径不变量 n r cos(θ_local) 在站址求值。
function referenceColumn(f,el,hs) {
  const n = h => {
    const P=itu.refPressure(h), T=itu.refTemperature(h), e=itu.refWaterVapourDensity(h)*T/216.7
    return 1+1e-6*(77.6*(P-e)/T+72*e/T+375000*e/(T*T))
  }
  const impact = (6371+hs)*n(hs)*Math.cos(itu.apparentMrad(el,hs)/1000)
  const dh=(100-hs)/5000
  let Ao=0,Aw=0
  for(let k=0;k<5000;k++) {
    const h=hs+dh*(k+.5)
    const s=Math.sqrt(1-(impact/(6371+h)/n(h))**2)
    const g=itu.specificAttenuation(f,itu.refPressure(h),itu.refTemperature(h),itu.refWaterVapourDensity(h))
    Ao+=g.gammaO*dh/s
    Aw+=g.gammaW*dh/s
  }
  return {Ao,Aw}
}
for(const f of [14.25,60]) for (const el of [2,4.679,basin.elevation]) {
  const q={f,hsKm:basin.altitude,lat:40,lon:47.75,p:0}
  const ref=referenceColumn(f,el,q.hsKm), ref5=referenceColumn(f,5,q.hsKm)
  const at5=calc({...q,el:5}), here=calc({...q,el})
  for (const key of ['Ao','Aw']) near(here.gas[key]/at5.gas[key],ref[key]/ref5[key],.001)
}
const near5={lat:39.9,lon:116.4,R001:undefined}
for(const f of [14.25,54.99999,55,55.00001,60]) for (const p of [0,.1]) {
  const center=calc({...near5,el:5,f,p})
  for (const el of [4.999999,5.000001]) {
    const side=calc({...near5,el,f,p})
    near(side.AG,center.AG,center.AG*1e-6)
    if(f>54 && f<56) near(side.AG,calc({...near5,el,p,f:55}).AG,.003)
  }
}
// 氧气强吸收带可能使线性功率比溢出，固定实际功率仍需给出负余量。
for (const f of [14.25,55,60]) for (const av of [100,99.9]) for (const el of [4.679,4.9,4.99,4.999999,5,5.000001,5.01]) {
  const link={latitude:39.9,longitude:116.4,rxLatitude:39.9,rxLongitude:116.4,altitude:0,rxAltitude:0,
    orbitAltitude:550,rxOrbitAltitude:550,minElevation:el,rxMinElevation:el,centerFrequency:f,rxCenterFrequency:f,
    uplinkAvailability:av,rxDownlinkAvailability:av,antennaDiameter:1.2,rxAntennaDiameter:1.2,
    antennaEfficiency:60,rxAntennaEfficiency:60,uplinkPolarization:'RHCP',downlinkPolarization:'LHCP'}
  const r=core.computeLinkModeNGSO({frequencyBand:'Ku'},link,{mode:'power',powerW:120})
  assert.ok(r.success,r.message)
  assert.ok(Number.isFinite(r.data.exact.linkmargin))
  near(r.data.exact.paRecommendation,120,1e-7)
  if(f===60) assert.ok(r.data.exact.linkmargin < -3000)
}
const args={lat:23,lon:112,altitude:0,freq:20,pol:'C',diameter:1.2,efficiency:60,rainRate:80,availability:99.9,
  ngsoStat:true,orbitAltKm:550,inclDeg:53,minElevDeg:4.5}
const r=core.calculateRainAttenuation(args)
assert.ok(r.s8?.attenAtMinElev>0,r.message)
near(r.s8.overestimateAtMinElev,r.s8.attenAtMinElev-r.s8.atten)
assert.deepEqual(r,core.calculateRainAttenuation(args))
const strictOrbit=itu.propagation({...base,lat:23,el:4.5,p:.1,f:20,allowRainTail:true,
  orbit:{orbitAltKm:550,inclDeg:53,minElevDeg:4.5,binDeg:1}})
near(strictOrbit.AT,r.totalAtten)
assert.equal(strictOrbit.s8.attenAtMinElev,null)
assert.equal(strictOrbit.s8.overestimateAtMinElev,null)
assert.equal(strictOrbit.s8.ar.status,'ok')
assert.equal(itu.budgetXpd(calc({p:5.000001})), Infinity)
assert.ok(Number.isFinite(itu.budgetXpd(calc({p:5}))))
assert.throws(()=>distribution([{w:1}],[.001,.01],()=>null))
assert.throws(()=>calc({R001:'8bad'}))
assert.throws(()=>calc({el:4,pL:-1}))
assert.equal(itu.skyNoiseTemp(null),null)
assert.equal(itu.skyNoise({A_G:1,A_C:null}).total,null)
assert.throws(()=>itu.budgetXpd({xpdStatus:'missing',XPD:null}))
assert.throws(()=>itu.receiver(wet,{auto:false,feederDb:0,receiverK:0,antenna:0,gain:25}))
// 模拟数据缺失。晴空不依赖降雨或云图。缺失湿项时按气象量估算并保留其来源。
try {
  setMapDirectory(fileURLToPath(new URL('../../../resources/itu/not-found',import.meta.url)))
  const clear=calc({p:0,R001:undefined})
  assert.ok(clear.AG>0 && clear.AT===clear.AG && clear.R001===null)
  const partial=calc({})
  assert.ok(partial.AG>0 && partial.AS>0)
  assert.equal(partial.scint.status,'estimated')
  assert.equal(partial.AT,null)
  assert.equal(partial.totalStatus,'missing')
} finally {
  setMapDirectory(fileURLToPath(new URL('../../../resources/itu/',import.meta.url)))
}
assert.deepEqual(r,core.calculateRainAttenuation(args))
for(const lat of [0,23,35,55,88]) for(const f of [.1,.15,.45,.9,1,2,3.8,4,5,6,14,20,55,60,75,100])
  for(const el of [.1,.5,1,2,3,4,4.5,4.999,5,10,15,30,45,60,80,90])
    for(const p of [0,.00001,.0001,.001,.01,.1,.5,1,5,5.001,10,50]) check(calc({lat,f,el,p}))
console.log('ITU 工程预算边界、XPD 连续性、分层积分和 §8 缺测验证通过')
