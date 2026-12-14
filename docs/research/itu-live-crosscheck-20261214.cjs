// 从项目根目录运行 node docs/research/itu-live-crosscheck-20261214.cjs <SG3 Rev 8.3.0.xlsx>
// 核查工具。只读工作簿和生产模块。合成气象帧使用单独的临时目录。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { createHash } = require('node:crypto')
const { Workbook } = require('exceljs')
const core = require('../../packages/core')
const live = require('../../packages/core/utils/liveField')
const instant = core.computeInstantAtten
const { calculateRainAttenuation: rain, solveAvailabilityForAtten: solve, solveMultiSite } =
  require('../../packages/core/utils/rainAttenuation')
const { geoSatPos } = require('../../packages/core/utils/instantAtten')
const { geoidUndulation } = require('../../packages/core/utils/elevation')
const { lookAngles } = require('../../packages/core/utils/stationGeometry')
const { assessPfd } = require('../../packages/core/utils/itu/art21')
const { budgetXpd, worstMonth } = require('../../packages/core/utils/itu')
const base = { lat:23, lon:112, freq:20, pol:'C', altKm:0, elevation:35,
  met:{ tC:25, pMslHpa:1010, rh:.8, rainMmH:50, precipType:'rain' }, cloudLKgM2:.3 }

async function workbook(file) {
  const bytes = fs.readFileSync(file)
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    'e2d8d864c80f59752318548cdd75d818792b44574da6e41dbdc5cb722aab7546')
  const book = new Workbook()
  await book.xlsx.load(bytes)
  const read = (name,i) => book.getWorksheet(name).getRow(i).values.map(c => c?.result ?? c)
  const stats = {}
  function compare(key,i,x,y) {
    assert.ok(Number.isFinite(x) && Number.isFinite(y), key+' '+i)
    const e = Math.abs(x-y)
    const s = stats[key] ??= { count:0, max:0, row:i }
    s.count++
    if (e > s.max) Object.assign(s,{max:e,row:i})
  }
  for (let i=20; i<=83; i++) {
    const v=read('P.838-3 Sp.Att',i)
    const r=instant({...base,lat:v[3],lon:v[4],freq:v[7],pol:'H',tau:v[9],
      elevation:v[6],met:{...base.met,rainMmH:v[8]}})
    compare('P838 gamma (dB/km)',i,r.gammaR,v[16])
  }
  for (let i=23; i<=86; i++) {
    const v=read('P.618-14 A_Rain',i)
    const q={...base,lat:v[3],lon:v[4],altKm:v[6],freq:v[7],elevation:v[8],
      pol:'H',tau:v[9],met:{...base.met,rainMmH:v[12]}}
    const r=instant(q)
    compare('P839 hR (km)',i,r.hR,v[11])
    compare('P618 Ls (km)',i,r.Ls,v[13])
    // 这两项只检验相同雨强下的积分。工作簿没有实况斜路径真值。
    compare('uniform vs gamma*Ls (dB)',i,r.rainDb,v[15]*v[13])
    compare('constant field vs gamma*Ls (dB)',i,
      instant({...q,pathModel:'field',azimuth:10,rainAt:()=>v[12]}).rainDb,v[15]*v[13])
    if(i===84) {
      const auto=rain({lat:q.lat,lon:q.lon,altitude:q.altKm*1000,elevation:q.elevation,
        freq:q.freq,pol:q.pol,tau:q.tau,availability:100-v[10]})
      console.log('SG3 84', {R:v[12],autoR:auto.rainRate,A:v[21],autoA:auto.rainAtten})
    }
  }
  for(let i=24; i<=33; i++) {
    const v=read('P.676-13 A_Gas_A2_INST',i)
    // 海拔置零使输入总气压等于表内站压，检查湿度换算在内的整个入口。
    const r=instant({...base,freq:v[6],elevation:v[10],met:{
      ...base.met,pMslHpa:v[3],rh:v[4]/100,tC:v[5]-273.15}})
    compare('e (hPa)',i,r.e,v[7])
    compare('rho (g/m3)',i,r.rho,v[9])
    compare('P676 instant (dB)',i,r.gasDb,v[33])
  }
  for(let i=21; i<=52; i++) {
    const v=read('P.840-9 A_Clouds',i)
    const r=instant({...base,freq:v[6],elevation:v[7],cloudLKgM2:v[12]})
    compare('P840 given L (dB)',i,r.cloudDb,v[13])
  }
  console.table(stats)
}

const bbox={latMin:35,latMax:35.25,lonMin:112,lonMax:112.25}
const site={lat:35.125,lon:112.1,altKm:0}
const options={frame:0,pts:[site],satLon:110.5,freq:20,pol:'C'}
async function weather() {
  const cube={nx:2,ny:2,step:.25,nt:1,times:[0],bbox,vars:{
    tC:[0,0,0,0],rain:[0,20,0,20],ptype:[0,2,0,2]}}
  for(const pathModel of ['uniform','field']) {
    const {ptype,rainMmH,rainDb}=live.samplePoints(cube,{...options,pathModel}).rows[0]
    console.log('snow edge',{pathModel,ptype,rainMmH,rainDb})
  }
  // 从解码器出口注入只有气温的有效帧，经过真正的 GFS 适配器和站点插值。
  const net=require('../../electron/services/netFetch')
  const grib=require('../../packages/core/utils/grib2')
  const {request}=net, {decodeAll}=grib
  const dir=fs.mkdtempSync(join(tmpdir(),'itu-gfs-'))
  try {
    net.request=async()=>({status:200,body:Buffer.from('GRIB000000000000')})
    grib.decodeAll=()=>[{cat:0,param:0,surfType:103,prodTmpl:0,ni:2,nj:2,
      lat1:35.25,lat2:35,lon1:112,lon2:112.25,di:.25,dj:.25,values:Array(4).fill(293.15)}]
    const gfs=require('../../electron/services/gfs')(dir)
    const m=await gfs.loadCube({bbox,hours:1,stepH:1,res:.25})
    assert.ok(!m.error,m.error)
    const {rainMmH,rainDb,ptype}=live.samplePoints(gfs.getCube(),options).rows[0]
    console.log('without PRATE',{rainMmH,rainDb,ptype})
  } finally {
    net.request=request
    grib.decodeAll=decodeAll
    fs.rmSync(dir,{recursive:true,force:true})
  }
  const q={...base,elevation:undefined,pol:'H'}
  for(const sat of [{satLon:82},{satPos:geoSatPos(82)},{satPos:geoSatPos(82),tau:49.67042007803913}]) {
    const {elevation,tau,rainDb,totalDb}=instant({...q,...sat})
    console.log('GEO H',{elevation,tau,rainDb,totalDb})
  }
}

function boundaries() {
  const q={lat:1.35,lon:103.82,altitude:0,freq:20,elevation:13,pol:'C',diameter:1.2,efficiency:60}
  const at=p=>rain({...q,availability:100-p})
  const target=at(.002)
  for(const p of [.001,.002,.01,6]) {
    const r=at(p), path=r.propagation
    const used=budgetXpd(path,q.freq,q.pol,q.lat,q.lon)
    console.log('XPD',{p,AR:path.AR,XPD:r.rainXPD,used,status:path.xpdStatus,substitute:path.xpdBoundP})
  }
  for (const key of ['rainAtten','totalAtten','dnd']) {
    const db=target[key]
    const result=solve(q,db,{target:key})
    let a=.004,b=.01
    assert.ok(at(a)[key]>db && at(b)[key]<db)
    for(let i=0;i<42;i++) {
      const m=(a+b)/2
      if(at(m)[key]>db) a=m
      else b=m
    }
    console.log(key,{R:target.rainRate,at001:at(.001)[key],at002:db,at003:at(.003)[key],
      state:result.state,secondP:b,secondDb:at(b)[key]})
  }
  const multi=solveMultiSite([{...q,attenBudgetDb:target.rainAtten},{...q,lon:104,attenBudgetDb:10}],
    {nMin:1,target:'rainAtten',assumption:'independent'})
  console.log('sites',{states:multi.sites.map(s=>s.solve?.state),used:multi.activeCount,unavail:multi.system?.unavail})
  const leo=rain({...q,lat:23,lon:112,ngsoStat:true,minElevDeg:10,
    orbitAltKm:550,inclDeg:53,availability:99.9,rainRate:80})
  console.log('NGSO 0.1%',{AR:leo.rainAtten,pathAR:leo.propagation.AR,AT:leo.totalAtten,
    dnd:leo.dnd,pathDnd:leo.totalAtten-leo.propagation.clearGas+leo.gtDegradation})
  for(const minElevDeg of [89,90]) {
    const r=rain({...q,ngsoStat:true,minElevDeg,orbitAltKm:550,inclDeg:53,availability:99.9})
    console.log('NGSO',{minElevDeg,el:r.elevation,vis:r.s8?.visFrac,AR:r.rainAtten})
  }
  for(const fGHz of [11.69,11.705]) {
    const v=assessPfd({fGHz,deltaDeg:30,ctx:{orbit:'GSO',service:'FSS',latDeg:35,lonDeg:112},
      eirpDbw:50,slantRangeKm:38000,occBwHz:36e6})
    console.log('PFD',{fGHz,limit:v.limit,margin:v.margin,ref:v.refBwHz})
  }
  const N=geoidUndulation(q.lat,q.lon)
  const dist=h=>lookAngles({lat:q.lat,lon:q.lon,altKm:h},{lat:q.lat,lon:q.lon,altKm:550}).rangeKm
  console.log('height',{N,msl:dist(0),ellipsoid:dist(N/1000),diffDb:20*Math.log10(dist(0)/dist(N/1000))})
  console.table([.001,.1,3,30,50,100].map(p=>({p,worstMonth:worstMonth(p)})))
}

async function main(){
  if(process.argv[2]) await workbook(process.argv[2])
  await weather()
  boundaries()
}
main().catch(e=>{console.error(e);process.exitCode=1})
