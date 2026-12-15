import assert from 'node:assert/strict'
import core from '../index.js'
import itu from '../utils/itu/index.js'
import art from '../utils/itu/art21.js'
import ng from '../utils/linkCalculatorNGSO.js'
const near = (a,b,t=1e-6) => assert.ok(Number.isFinite(a) && Math.abs(a-b)<t, [a,b].join(' vs '))
const site={lat:23,lon:112,altitude:0,freq:20,pol:'C',diameter:1.2,efficiency:60,rainRate:80,elevation:35,availability:99.9}
const orbit={...site,ngsoStat:true,orbitAltKm:550,inclDeg:53,minElevDeg:10}
const rain=q=>core.calculateRainAttenuation(q)
const r=rain(orbit)
near(r.rainAtten,32.183486782630496,1e-5)
near(core.solveAvailabilityForAtten(orbit,6.26348389063452).outagePct,1)
near(core.solveAvailabilityForAtten(orbit,r.dnd,{target:'dnd'}).outagePct,.1)
assert.equal(rain({...orbit,availability:50}).totalAtten,null)
assert.equal(rain({...site,availability:94}).rainAtten,null)
assert.equal(rain({...site,availability:100}).downtimeYear,null)
near(rain({...site,pol:'LCP'}).rainXPD,rain(site).rainXPD)
const low=rain({...site,lat:0,lon:80,satLon:0,elevation:undefined,availability:100})
const lowSite={f:20,lat:0,lon:80,el:low.elevation,hsKm:0,pPct:0}
const lowRef=itu.slantPathLayered(20,itu.apparentMrad(low.elevation,0)*.18/Math.PI,0,100)
near(itu.gaseousAttenuationSite(lowSite).A,lowRef.A)
const reference5=itu.slantPathLayered(20,itu.apparentMrad(5,0)*.18/Math.PI,0,100)
const annual5=itu.gaseousAttenuationSite({...lowSite,el:5})
assert.equal(low.propagation.gas.method,'annex1-column')
near(low.oxygenAtten,annual5.Ao*lowRef.Ao/reference5.Ao)
near(low.waterAtten,annual5.Aw*lowRef.Aw/reference5.Aw)
near(low.gasAtten,low.oxygenAtten+low.waterAtten)
near(ng.slantRangeFromAltitude(550,90,5),545)
near(ng.altitudeFromSlantRange(545,90,5),550)
const pf=art.assessPfd({fGHz:18.7,deltaDeg:45,ctx:{orbit:'GSO',service:'FSS'},eirpDbw:71,slantRangeKm:36000,occBwHz:200e6})
near(pf.margin,-3.88185134443327)
near(pf.exceptionMargin,-.88185134443327)
const ctx={orbit:'NGSO',apogeeKm:30000,inclinationDeg:60,res147:false,service:'FSS'}
assert.equal(art.limitAt(19.5,10,ctx).limit,null)
assert.equal(art.limitAt(19.5,10,{...ctx,after2007:false}),null)
near(art.limitAt(19.5,10,{...ctx,after2007:true}).limit,-113.7777777778)

// A common GSO slot must give the same local polarization in both engines.
const sat = { orbitPosition:82, frequencyBand:'Ka' }
const link = {
  latitude:23, longitude:112, altitude:0, rxLatitude:23, rxLongitude:112, rxAltitude:0,
  antennaDiameter:1.2, rxAntennaDiameter:1.2, antennaEfficiency:60, rxAntennaEfficiency:60,
  centerFrequency:20, rxCenterFrequency:20, uplinkPolarization:'H', downlinkPolarization:'H',
  uplinkAvailability:99.9, rxDownlinkAvailability:99.9, rainRate:80, rxRainRate:80,
  orbitAltitude:550, rxOrbitAltitude:550, minElevation:10, rxMinElevation:10
}
const g = core.computeLinkMode(sat,link,{mode:'margin'}).data.exact
const station = {kind:'es',latitude:23,longitude:112,altitude:0,availability:99.9,rainRate:80,
  antennaDiameter:1.2,antennaEfficiency:60,rxAntennaEfficiency:60,powerW:120}
const hop = {frequency:20,polarization:'H',elevation:g.elevationResult,slantRange:39500,miscLoss:.3}
const chain = core.computeLinkChain({nodes:[station,{kind:'regen',gt:2,eirp:42,orbitClass:'GSO',orbitLongitude:'82'},{...station}],
  hops:[hop,{...hop}],carrier:{infoRate:2048,modulation:'QPSK',fec:'3/4',ebno:5.5}})
assert.ok(chain.success,chain.message)
for (const {propagation: h} of chain.data.hops) {
  near(h.tau,49.67042007803913)
  near(h.AR,g.uplinkRainAttenuation)
  near(h.XPD,g.uplinkRainXPDResult)
}
const single = core.computeLinkModeNGSO(sat,{...link,s8Mode:true,s8OrbitAltKm:550,s8InclDeg:53,
  s8MinElevUp:10,s8MinElevDn:10},{mode:'margin'}).data
near(+single.systemAvailabilityResult,99.9*single.uplinkS8.visFrac,1e-5)
near(single.exact.visibilityFactor,single.uplinkS8.visFrac,1e-6)
assert.ok(single.sameSitePropagation)
const high = core.computeLinkMode({...sat,orbitPosition:112},link,{mode:'margin'})
assert.ok(high.success,high.message)
assert.ok(high.data.exact.elevationResult>60)
assert.equal(high.data.uplinkRainXpdStatus,'estimated')
near(high.data.exact.uplinkEstimatedRainXPDResult,high.data.exact.uplinkRainXPDResult)
near(high.data.exact.uplinkRainXPDResult,itu.rainXpd(high.data.exact.uplinkRainAttenuation,
  20,high.data.exact.uplinkTiltResult,60,.1).XPD)
const override = core.computeLinkMode({...sat,orbitPosition:112,rainXpdMode:'仅设备'},link,{mode:'margin'})
assert.equal(override.success,true)
near(override.data.exact.paRecommendation,high.data.exact.paRecommendation)
assert.equal(itu.calculateRainXPD_P618_14(10,20,45,61,.1),null)
assert.ok(Number.isNaN(itu.scaleRainAttenP618_14(10,6,23,45)))
const continuous = core.computeLinkMode(sat,{...link,uplinkAvailability:99.90001},{mode:'margin'}).data
assert.equal(continuous.uplinkRainXpdStatus,'estimated')
near(continuous.exact.uplinkEstimatedRainXPDResult,g.uplinkRainXPDResult,.002)
assert.ok(continuous.exact.uplinkEstimatedRainXPDResult < g.uplinkRainXPDResult)
assert.ok(continuous.exact.appliedUplinkXpdBound == null)
const dry = core.computeLinkMode({orbitPosition:110.5,frequencyBand:'Ku'},{
  ...link,latitude:35,rxLatitude:35,centerFrequency:14.25,rxCenterFrequency:12.25,
  uplinkPolarization:'RHCP',downlinkPolarization:'LHCP',uplinkAvailability:99.99,rxDownlinkAvailability:99.99
},{mode:'margin'}).data
assert.ok(dry.uplinkRainDominant)
near(dry.exact.effectiveXpolDownlinkFactorResult,26)
assert.ok(dry.exact.wetXpolDownlinkFactorResult < 26)
assert.equal(dry.appliedDownlinkRainXpd,null)

// Equal paths at the same location have perfectly correlated rain.
const both = [{...site,rainProbability:4,attenBudgetDb:12},{...site,rainProbability:4,attenBudgetDb:12}]
const div = core.solveMultiSite(both,{assumption:'p618',nMin:1})
assert.ok(div.system,div.message)
near(div.system.pmf[1],0)
near(div.system.pmf.reduce((a,b)=>a+b,0),1)
assert.ok(core.solveMultiSite([site,site],{assumption:'p618'}).error)
const edge = art.assessPfd({fGHz:18.85,deltaDeg:45,ctx:{orbit:'GSO',service:'FSS'},eirpDbw:71,slantRangeKm:36000,occBwHz:200e6})
near(edge.bandMargin,pf.bandMargin+10*Math.log10(4))
assert.equal(rain({...orbit,availability:50}).elevation,null)
assert.ok(rain({...orbit,availability:50}).s8.at.unknownWeight>.99)
