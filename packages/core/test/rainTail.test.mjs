import assert from 'node:assert/strict'
import core from '../index.js'
import itu from '../utils/itu/index.js'
import tail from '../utils/itu/rainTail.js'
import regen from '../utils/linkCalculatorRegen.js'
import ExcelJS from 'exceljs'
import report from '../../../electron/services/report.js'

const close = (a, b, eps = 1e-9) => assert.ok(Number.isFinite(a) && Math.abs(a-b) < eps, [a,b].join(' vs '))
const site = {lat:39.9042, lon:116.4074, freq:12.5, satLon:110.5, pol:'C', diameter:3.7, efficiency:60, feederLoss:0.2}
const calc = (availability, extra) => core.calculateRainAttenuation({...site, availability, ...extra})
const edge = calc(99.999), six = calc(99.9999), seven = calc(99.99999)
assert.equal(edge.extrapolated, false)
assert.equal(seven.extrapolated, true)
assert.equal(seven.unavailPct, 0.00001)
close(seven.downtimeYear * 3600, 3.15576)
close(seven.propagation.AS, edge.propagation.AS)
assert.equal(seven.rainXPD, null)
assert.equal(seven.scintillation, null)
assert.ok(Number.isNaN(itu.scaleRainAttenP618_14(10, 0.00001, 39, 35)))
assert.equal(itu.totalAtmosphere(0.00001, 1, 2, 3, 4), null)
assert.equal(calc(99.999991).error, true)
assert.equal(calc(100).downtimeYear, null)
assert.equal(calc(100).rainAtten, 0)
assert.equal(calc(99.99999, {rainRate:0}).rainAtten, 0)
assert.equal(calc(99.99999, {altitude:9000}).rainAtten, 0)
assert.ok(six.rainAtten > edge.rainAtten && seven.rainAtten > six.rainAtten)
close(calc(99.999000000001).rainAtten, edge.rainAtten, 1e-7)

// Independent check using base-10 return times (P.1057-7 Annex 3).
const slope = Math.log(edge.rainAtten / calc(99.998).rainAtten) / Math.log(5 / Math.log10(50000))
for (const [r,n] of [[six,6], [seven,7]]) {
  close(r.rainAtten, edge.rainAtten * (n / 5) ** slope, 1e-8)
  close(tail.binTail(r.propagation.rain.tail).probability(r.rainAtten), r.unavailPct, 1e-13)
}
const tropical = calc(99.99999, {lat:0, lon:100, elevation:15, freq:30, rainRate:100})
assert.ok(tropical.propagation.rain.tail.refP > 0.01)
assert.ok(tropical.rainAtten > tropical.propagation.rain.tail.anchor)
const {points} = core.sweepRainAttenuation(site,'availability',{min:99.999,max:99.99999,steps:101,spacing:'log-unavail'})
assert.equal(points.length,101)
assert.equal(points[0].extrapolated,false)
assert.equal(points.at(-1).y,seven.rainAtten)
assert.ok(points.every((v,i) => !i || v.y > points[i-1].y))

const orbit = {...site, ngsoStat:true, orbitAltKm:550, inclDeg:53, minElevDeg:10}
for (const base of [site, orbit, {...orbit, lat:23, lon:112, freq:20, rainRate:80}]) {
  for (const av of [99.999,99.9999,99.999973,99.99999]) {
    const r = calc(av,base)
    for (const target of ['rainAtten','totalAtten','dnd']) {
      const s = core.solveAvailabilityForAtten(base,r[target],{target})
      assert.equal(s.state,'ok',s.message)
      close(s.availability,av,1e-10)
      if (av === 99.99999) {
        assert.equal(s.extrapolated,true)
        assert.equal(core.solveAvailabilityForAtten(base,r[target]+1,{target}).state,'above')
      }
    }
  }
}
const sites = [site, {...site,lat:32}].map(s => ({...s, availability:99.99999, rainProbability:4}))
const div = core.solveMultiSite(sites,{inputMode:'avail',assumption:'independent',nMin:1})
close(div.system.unavail,1e-14,1e-25)
const joint = core.solveMultiSite(sites,{inputMode:'avail',assumption:'p618',nMin:1})
assert.ok(joint.system?.unavail > 0,joint.message)
const same = core.solveMultiSite([sites[0],sites[0]],{inputMode:'avail',assumption:'p618',nMin:1})
close(same.system.unavail,1e-7,1e-14)
for (const target of ['rainAtten','totalAtten','dnd']) {
  const result = core.sweepRainAttenuation(orbit,'availability',{min:99.9999,max:99.99999,steps:3,target})
  close(result.points.at(-1).y,calc(99.99999,orbit)[target])
}
const sat = {orbitPosition:110.5,frequencyBand:'Ku'}
const input = {latitude:site.lat,longitude:site.lon,rxLatitude:site.lat,rxLongitude:site.lon,
  antennaDiameter:3.7,rxAntennaDiameter:3.7,antennaEfficiency:60,rxAntennaEfficiency:60,
  uplinkAvailability:99.99999,rxDownlinkAvailability:99.99999,centerFrequency:12.5,rxCenterFrequency:12.5,
  uplinkPolarization:'RHCP',downlinkPolarization:'LHCP',loopback:true,
  orbitAltitude:550,rxOrbitAltitude:550,minElevation:seven.elevation,rxMinElevation:seven.elevation}
for (const engine of [core.computeLinkMode,core.computeLinkModeNGSO]) {
  const r = engine(sat,input,{mode:'margin'})
  assert.ok(r.success,r.message)
  assert.equal(r.data.uplinkRainExtrapolated,true)
  assert.equal(r.data.uplinkRainXpdStatus,'extrapolated')
  close(r.data.exact.uplinkRainAttenuation,seven.rainAtten)
  assert.ok(+r.data.interruptionHours > 0)
  const orbitType = engine === core.computeLinkMode ? 'GEO' : 'NGSO'
  const rows = core.buildWaterfallSegments({results:r.data,orbitType}).flatMap(s => s.rows)
  for (const id of ['uplinkAvailabilityResult','downlinkAvailabilityResult']) {
    const row = rows.find(row => row.id === id)
    assert.equal(row.up,'99.99999')
    assert.equal(row.num,99.99999)
  }
}
for (const r of [regen.computeRegenUplinkMode(sat,input,{mode:'power',powerW:120}),
  regen.computeRegenDownlinkMode(sat,input,{mode:'power'})]) {
  assert.ok(r.success,r.message)
  assert.equal(r.data.systemAvailabilityResult,'99.99999')
  close(+r.data.interruptionHours,0.0008766)
}
const station = {kind:'es',latitude:site.lat,longitude:site.lon,altitude:20,availability:99.99999,
  rainRate:60,antennaDiameter:3.7,antennaEfficiency:60,rxAntennaEfficiency:60,powerW:120}
const hop = {frequency:12.5,polarization:'RHCP',elevation:35,slantRange:39500,miscLoss:0.3}
const chain = core.computeLinkChain({nodes:[station,{kind:'regen',gt:2,eirp:42},{...station}],
  hops:[hop,{...hop}],carrier:{infoRate:2048,modulation:'QPSK',fec:'3/4',ebno:5.5}})
assert.ok(chain.success,chain.message)
assert.equal(chain.data.systemAvailabilityResult,'99.99998')
assert.ok(chain.data.hops.every(h => h.propagation.extrapolated))
for (const lang of ['zh','en']) {
  const book = new ExcelJS.Workbook()
  const buffer = await report.buildRainAttenuationExcel({lang,rows:[{stationName:'A'}],results:[seven]})
  await book.xlsx.load(buffer)
  const row = book.worksheets[0].getRow(5).values
  assert.ok(row.includes(99.99999) && row.includes(0.00001) && row.includes(seven.rainAtten))
  assert.match(JSON.stringify(book.worksheets[1].getSheetValues()),/Weibull/)
}
console.log('Rain tail, inversion, NGSO mixture, diversity, link budgets and Excel verified')
