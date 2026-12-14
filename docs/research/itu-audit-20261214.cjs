// 从项目根目录执行 node docs/research/itu-audit-20261214.cjs <SG3 Rev 8.3.0 工作簿路径>
// 只读检查。读取官方工作簿缓存值，不载入项目测试样例，不改动传播模型。
const Excel = require('exceljs')
const { readFileSync } = require('node:fs')
const { createHash } = require('node:crypto')
const core = require('../../packages/core')
const itu = require('../../packages/core/utils/itu')
const { circularElevDistribution } = require('../../packages/core/utils/ngsoElevStats')
const rain = core.calculateRainAttenuation
const errors = {}
function compare(name, row, actual, expected) {
  if (![actual, expected].every(Number.isFinite)) throw Error([name,row,actual,expected].join(' '))
  const v = Math.abs(actual - expected)
  const r = errors[name] ??= { n: 0, max: 0, over001: 0, row: null }
  r.n++
  if (v > 0.001) r.over001++
  if (v > r.max) Object.assign(r, { max:v, row })
}
async function workbook(file) {
  const bytes = readFileSync(file)
  console.log('SHA256',createHash('sha256').update(bytes).digest('hex'))
  const book = new Excel.Workbook()
  await book.xlsx.load(bytes)
  const row = (name,i) => book.getWorksheet(name).getRow(i).values.map(x=>x?.result ?? x)
  // Isolate attenuation comparisons from XPD (checked separately below).
  const div = require('../../packages/core/utils/rainDiversity')
  const sh = book.getWorksheet('P.618-14 SD-JP')
  const value = id => { const c = sh.getCell(id); return Number(c.result ?? c.text) }
  const rows = Array.from({length:12},(_,j)=>21+j)
  for(let i=43;i<=54;i++) {
    const [a,b]=[['N','Q'],['O','R'],['P','S'],['U','V']][Math.floor((i-43)/3)]
    const j=i<52?21:24
    const fit=(col,k,t)=>({...div.fitRain(value('G'+k),p=>value(col+rows.find(r=>value('M'+r)===p))),threshold:value(t+i)})
    const r=div.jointOutage(fit(a,j,'D'),fit(b,j+1,'E'),value('J'+j))
    compare('diversity joint outage %',i,100*r.unavail,value('P'+i))
  }
  const rates = new Map()
  for (let i=23;i<=86;i++) {
    const [lat,lon,satLon,hsKm,f,el,tau,p,,R001] = row('P.618-14 A_Rain',i).slice(3)
    rates.set([lat,lon].join(','), R001)
    const q = {lat,lon,hsKm,f,el,tau,p,pol:'H',satLon,D:1,eta:.65}
    const ref = row('P.618-14 A_Rain',i)[21]
    compare('rain supplied',i,itu.propagation({...q,R001}).AR,ref)
    compare('rain auto',i,itu.propagation(q).AR,ref)
  }
  for(let i=20;i<=83;i++) {
    const v = row('P.838-3 Sp.Att',i)
    const [k,a]=itu.getCoefficients(v[7],v[9],v[6])
    compare('specific rain dB/km',i,k*v[8]**a,v[16])
  }
  for(let i=21;i<=84;i++) {
    const v=row('P.618-14 XPD',i)
    const xp=itu.rainXpd(v[11],v[8],v[10],v[9],v[7])
    if(v[9]<=60) compare('XPD supplied Ap',i,xp.XPD,v[20])
    else if(xp.status!=='range') throw Error('XPD elevation >60')
    if(i<=68) {
      const s=row('P.618-14 A_Scint',i)
      compare('scintillation',i,itu.scintillation({lat:s[3],lon:s[4],hsKm:s[5],f:s[7],el:s[8],D:s[9],eta:s[10],p:s[11]}).A,s[18])
    }
    if(i<=52) {
      const c=row('P.840-9 A_Clouds',i)
      compare('cloud',i,itu.calculateCloudAttenuation(c[6],c[7],c[5],c[3],c[4]),c[13])
    }
  }
  const a=row('P.676-13 A_Gas_A1_2.2.1a',23)
  compare('gas layered',23,itu.slantPathLayered(a[3],a[5],a[4],100).A,a[28])
  const b=row('P.676-13 A_Gas_A1_2.2.1b',24)
  for (const j of [0,32]) compare('gas layered',24,itu.slantPathLayered(b[j+3],b[j+6],b[j+4],b[j+5]).A,b[j+32])
  for(let i=24;i<=33;i++){
    const v=row('P.676-13 A_Gas_A2_INST',i)
    compare('gas instant',i,itu.slantPathInstant(v[6],v[10],v[3],v[5],v[9]).A,v[33])
  }
  for(let i=24;i<=100;i++) {
    const v=row('P.676-13 A_Gas_A2_STAT',i)
    const g=itu.gaseousAttenuationSite({lat:v[3],lon:v[4],hsKm:v[5],f:v[7],el:v[9],pPct:v[14],raw:true})
    for(const [field,col] of [['Ao',25],['Aw',40],['A',42]]) compare('annual gas '+field,i,g[field],v[col])
  }
  for(let i=26;i<=73;i++) {
    const [lat,lon,hsKm,satLon,f,el,D,eta,tau,p,,,AG,AC,AR,AS,AT]=row('P.618-14 Att_Tot',i).slice(3)
    const q={lat,lon,hsKm,satLon,f,el,D,eta,tau,p,pol:'H'}
    const R001=rates.get([lat,lon].join(','))
    if(!Number.isFinite(R001)) throw Error('missing R001')
    compare('total supplied components',i,itu.totalAtmosphere(p,AG,AC,AR,AS),AT)
    compare('total supplied rain rate',i,itu.propagation({...q,R001}).AT,AT)
    const auto=itu.propagation(q)
    compare('total auto',i,auto.AT,AT)
    const sat={rainXpdMode:'仅设备',orbitPosition:satLon,frequencyBand:'Ku'}
    const input={latitude:lat,longitude:lon,altitude:hsKm*1000,rxLatitude:lat,rxLongitude:lon,rxAltitude:hsKm*1000,
      antennaDiameter:D,rxAntennaDiameter:D,antennaEfficiency:eta*100,rxAntennaEfficiency:eta*100,
      centerFrequency:f,rxCenterFrequency:f,uplinkPolarization:'H',downlinkPolarization:'H',uplinkTilt:tau,downlinkTilt:tau,
      uplinkAvailability:100-p,rxDownlinkAvailability:100-p,rainRate:R001,rxRainRate:R001,
      orbitAltitude:550,rxOrbitAltitude:550,minElevation:el,rxMinElevation:el}
    const g=core.computeLinkMode(sat,input,{mode:'margin'}).data.exact
    const n=core.computeLinkModeNGSO(sat,input,{mode:'margin'}).data.exact
    const up=core.computeRegenUplinkMode(sat,input,{mode:'power',powerW:120}).data.exact
    const dn=core.computeRegenDownlinkMode(sat,input,{mode:'power'}).data.exact
    compare('GEO angle deg',i,g.elevationResult,el)
    const geoRef=itu.propagation({...q,R001,el:g.elevationResult}).AT
    for(const side of ['uplink','downlink']){
      const field=side+'TotalAttenuationResult'
      compare('GEO vs SG3',i,g[field],AT)
      compare('GEO same geometry',i,g[field],geoRef)
      compare('NGSO fixed angle',i,n[field],AT)
      compare('regen fixed angle',i,(side==='uplink'?up:dn)[field],AT)
    }
    const station={kind:'es',latitude:lat,longitude:lon,altitude:hsKm*1000,availability:100-p,rainRate:R001,
      antennaDiameter:D,antennaEfficiency:eta*100,rxAntennaEfficiency:eta*100,powerW:120}
    const hop={frequency:f,polarization:'H',tilt:tau,elevation:el,slantRange:39500,miscLoss:.3}
    const chain=core.computeLinkChain({nodes:[station,{kind:'regen',rainXpdMode:'仅设备',gt:2,eirp:42},{...station}],
      hops:[hop,{...hop}],carrier:{infoRate:2048,modulation:'QPSK',fec:'3/4',ebno:5.5}})
    if(!chain.success)throw Error(chain.message)
    for(const h of chain.data.hops)compare('chain fixed angle',i,h.propagation.AT,AT)
    const single=rain({lat,lon,altitude:hsKm*1000,freq:f,pol:'H',tau,diameter:D,efficiency:eta*100,elevation:el,availability:100-p,rainRate:R001})
    compare('standalone',i,single.totalAtten,AT)
    compare('total replacing only AR',i,itu.totalAtmosphere(p,auto.AG,auto.AC,AR,auto.AS),AT)
  }
  const [lat,lon,hsKm,satLon,f,el,D,eta,tau]=row('P.618-14 Att_Tot',81).slice(3)
  for(let i=88;i<=107;i++){
    const v=row('P.618-14 Att_Tot',i)
    const r=itu.propagation({lat,lon,hsKm,satLon,f,el,D,eta,tau,p:v[3],pol:'H'})
    for(const [field,j] of [['AS',6],['AR',7],['AC',8],['AG',9],['AT',11]])compare('CCDF '+field,i,r[field],v[j])
  }
  console.table(errors)
}
function orbitCheck(){
  const base={lat:23,lon:112,altitude:0,freq:20,pol:'C',ngsoStat:true,orbitAltKm:550,inclDeg:53,minElevDeg:10,diameter:1.2,efficiency:60,rainRate:80}
  const {bins,visFrac}=circularElevDistribution({latDeg:23,altKm:550,inclDeg:53,minElevDeg:10,binDeg:1})
  // 同一可见期权重和固定仰角函数，单独对雨衰按 §8 逐箱反解，禁止超域外推。
  const rows=bins.map(({w,elDeg})=>({w:w/visFrac,elDeg,A:itu.calculateSinglePathRainAttenuation(80,20,'C',23,112,null,0,elDeg).A001}))
  const ar=(r,p)=>itu.scaleRainAttenP618_14(r.A,p,23,r.elDeg)
  function inverse(fn,target,a,b) {
    if(fn(a)<target||fn(b)>target)throw Error('unbracketed')
    for(let i=0;i<46;i++){
      const m=(a+b)/2
      if(fn(m)>target)a=m
      else b=m
    }
    return (a+b)/2
  }
  const prob=db=>rows.reduce((sum,r)=>sum+r.w*inverse(p=>ar(r,p),db,.001,5),0)
  const a=Math.max(...rows.map(r=>ar(r,5)))+1e-9
  const b=Math.min(...rows.map(r=>ar(r,.001)))-1e-9
  for(const p of [.1,1]){
    const target=inverse(prob,p,a,b)
    const got=rain({...base,availability:100-p})
    const solved=core.solveAvailabilityForAtten(base,target,{target:'rainAtten'})
    console.log('NGSO',{p,bins:rows.length,target,displayed:got.rainAtten,actualP:prob(got.rainAtten),solverP:solved.outagePct})
  }
  // 固定仰角总衰减单独逐箱求解，排除总衰减插值误差对雨衰比较的影响。
  for (const p of [.1,1]) {
    const r=rain({...base,availability:100-p})
    const probAT=rows.reduce((s,row)=>{
      const fn=t=>rain({...base,ngsoStat:false,elevation:row.elDeg,availability:100-t}).totalAtten
      return s+row.w*inverse(fn,r.totalAtten,.001,50)
    },0)
    console.log('NGSO AT',{p,AT:r.totalAtten,probAT})
  }
  const median=rain({...base,availability:50})
  const censored=median.s8.at.unknownWeight
  console.log('NGSO median',{AT:median.totalAtten,censoredWeight:censored})
}
function cases(){
  const sat = { orbitPosition: 110.5, frequencyBand: 'Ku' }
  const input = { latitude: 35, longitude: 112, altitude: 0, rxLatitude: 35, rxLongitude: 112, rxAltitude: 0,
  antennaDiameter: 1.2, rxAntennaDiameter: 1.2, antennaEfficiency: 60, rxAntennaEfficiency: 60,
  centerFrequency: 14.25, rxCenterFrequency: 12.25, uplinkPolarization: 'RHCP', downlinkPolarization: 'LHCP',
  uplinkAvailability: 99.9, rxDownlinkAvailability: 99.9, rainRate: 80, rxRainRate: 80 }

  for(const a of [99.89999,99.9,99.90001,99.99]){
    const {data:d}=core.computeLinkMode(sat,{...input,uplinkAvailability:a,rxDownlinkAvailability:a},{mode:'margin'})
    const x=d.exact
    console.log('GEO',{a,xpd:x.uplinkRainXPDResult,status:d.uplinkRainXpdStatus,watts:x.paRecommendation,dominant:d.uplinkRainDominant,
      AT:x.downlinkTotalAttenuationResult,applied:x.downlinkAppliedAttenuationResult,xpi:x.effectiveXpolDownlinkFactorResult,wetGtLoss:x.gOverTdegradationResult,appliedGtLoss:x.appliedGtLossResult})
  }
  const ng={...input,orbitAltitude:550,rxOrbitAltitude:550,minElevation:90,rxMinElevation:90,altitude:5000,rxAltitude:5000}
  const d=core.computeLinkModeNGSO(sat,ng,{mode:'margin'}).data
  console.log('NGSO FSL',d.exact.uplinkFSLResult,itu.freeSpaceLoss(14.25,545))
  const q={lat:23,lon:112,altitude:0,freq:20,pol:'C',elevation:35,diameter:1.2,efficiency:60,rainRate:80,availability:99.9}
  const low=rain({...q,lat:0,lon:80,satLon:0,elevation:undefined,availability:100})
  const e=low.elevation
  const apparent=e+1/(1.728+0.5411*e+0.03723*e**2)
  console.log('GEO gas',e,apparent,low.gasAtten,itu.slantPathLayered(20,apparent,0,100).A)
  for(const v of [{},{altitude:10000},{availability:94},{availability:100},{elevation:4,waterFraction:0},{freq:2},{pol:'LCP'},{availability:99.999}]){
    const x=rain({...q,...v})
    console.log(v,{AG:x.gasAtten,AC:x.cloudAtten,AR:x.rainAtten,AS:x.scintillation,AT:x.totalAtten,XPD:x.rainXPD,tau:x.tau,warning:x.warning})
  }
}
async function run(){
  if(process.argv[2])await workbook(process.argv[2])
  orbitCheck()
  cases()
}
run().catch(err=>{console.error(err);process.exitCode=1})
