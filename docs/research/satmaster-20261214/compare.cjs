// 项目根目录执行 node docs/research/satmaster-20261214/compare.cjs
// Satmaster Pro Mk10.6c DEMO，界面手录。首行是轨位、仰角、斜距。
// 后续为 Frequency v Atmospheric Losses 的频率和 Ag Ac As Ar Atot。
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { calculateLinkBudget } = require('../../../packages/core/utils/linkCalculator')
const { budgetPropagation } = require('../../../packages/core/utils/itu/propagation')
const sweep = `45 6.21 41010.86
4 .34 .02 1.11 .18 1.46
6 .39 .04 1.40 1 2.14
12 .74 .18 2.09 8.43 9.59
14 .98 .24 2.29 11.70 13.14
20 5.16 .47 2.81 21.91 27.72
20.2 5.71 .48 2.83 22.27 28.64
22.2 12.36 .58 2.98 26.02 39.12
22.5 12.65 .59 3.01 26.60 40.01
28 4.11 .89 3.41 37.85 43
30 3.76 1.01 3.55 42.11 47.02
38 4.73 1.55 4.06 58.99 65.40
40 5.33 1.69 4.18 63.05 70.21
50 15.77 2.46 4.74 81.83 100.19
52 29.29 2.62 4.85 85.27 117.32

65 20.86 39472.59
4 .10 .01 .26 .07 .38
6 .12 .01 .33 .49 .72
12 .22 .05 .50 4.14 4.45
14 .30 .07 .54 5.83 6.22
20 1.57 .14 .66 11.72 13.45
20.2 1.73 .15 .66 11.94 13.84
22.2 3.75 .18 .70 14.13 18.08
22.5 3.84 .18 .71 14.47 18.51
28 1.25 .27 .80 20.81 22.34
30 1.14 .31 .83 23.15 24.61
38 1.44 .47 .94 32.29 34.21
40 1.62 .51 .97 34.46 36.60
50 4.79 .75 1.10 44.35 49.90
52 8.89 .80 1.12 46.13 55.83

87.5 35.15 38170.15
4 .06 0 .15 .04 .22
6 .07 .01 .19 .31 .44
12 .14 .03 .28 3.02 3.21
14 .18 .04 .30 4.31 4.55
20 .97 .09 .37 8.89 9.96
20.2 1.07 .09 .37 9.06 10.23
22.2 2.32 .11 .39 10.80 13.23
22.5 2.38 .11 .39 11.06 13.56
28 .77 .17 .44 16.15 17.10
30 .71 .19 .46 18.05 18.95
38 .89 .29 .52 25.49 26.67
40 1 .32 .54 27.26 28.58
50 2.96 .46 .60 35.34 38.77
52 5.50 .49 .62 36.79 42.79

115.51 43.28 37536.50
4 .05 0 .12 .03 .18
6 .06 .01 .15 .26 .37
12 .12 .03 .22 2.73 2.89
14 .16 .04 .24 3.92 4.12
20 .81 .07 .30 8.19 9.08
20.2 .90 .08 .30 8.35 9.33
22.2 1.95 .09 .31 9.97 12.02
22.5 2 .09 .32 10.23 12.32
28 .65 .14 .36 15.03 15.82
30 .59 .16 .37 16.83 17.58
38 .75 .24 .42 23.90 24.89
40 .84 .27 .43 25.58 26.70
50 2.49 .39 .48 33.27 36.15
52 4.62 .41 .49 34.65 39.69`
// Availability v Atmospheric Losses，52 GHz，Ag 5.50，Ac 0.49。列为年可用度、As、Ar、Atot。
const avail = `99.999 1.17 114.99 120.99
99.998 1.05 101.14 107.14
99.997 .98 92.46 98.46
99.996 .94 86.19 92.19
99.995 .90 81.31 87.31
99.994 .88 77.34 83.34
99.993 .86 74.01 80.01
99.992 .84 71.15 77.15
99.991 .82 68.65 74.65
99.990 .81 66.44 72.44
99.980 .72 52.60 58.60
99.970 .67 45.21 51.21
99.960 .64 40.34 46.34
99.950 .62 36.79 42.79
99.940 .60 34.04 40.04
99.930 .58 31.82 37.82
99.920 .57 29.97 35.97
99.910 .55 28.41 34.41
99.900 .54 27.06 33.06
99.800 .48 19.28 25.28
99.700 .44 15.58 21.58
99.600 .41 13.31 19.31
99.500 .40 11.73 17.73
99.400 .38 10.56 16.56
99.300 .37 9.64 15.64
99.200 .36 8.90 14.90
99.100 .35 8.28 14.29
99 .34 7.76 13.77
98 .28 4.98 10.98
97 .25 3.78 9.79
96 .22 3.09 9.10
95 .20 2.64 8.64`

// P.838-3 表 5 公开舍入系数。独立复核不调用平台雨衰函数。
// https://www.itu.int/dms_pubrec/itu-r/rec/p/R-REC-P.838-3-200503-I!!PDF-E.pdf
const coeff = {
  4:[.0001071,1.6009,.0002461,1.2476],6:[.0007056,1.5900,.0004878,1.5728],
  12:[.02386,1.1825,.02455,1.1216],14:[.03738,1.1396,.04126,1.0646],
  20:[.09164,1.0568,.09611,.9847],28:[.2051,.9679,.1964,.9277],
  30:[.2403,.9485,.2291,.9129],38:[.4001,.8816,.3844,.8552],
  40:[.4431,.8673,.4274,.8421],50:[.6600,.8084,.6472,.7871],
  52:[.7020,.7987,.6901,.7783]
}
// 仅适用本批怀来算例。R0.01 取 SatMaster 显示值，雨高取平台 P.839 网格插值。
// 北纬超过 36 度，chi 和 beta 为 0。全部路径仰角大于 5 度。
// P.618-14 §2.2.1.1，P.838-3 式 (4)(5) 圆极化 τ=45°。
function circularRain(f,el,p){
  if(!coeff[f] || !p) return null
  const [kh,ah,kv,av]=coeff[f]
  const k=(kh+kv)/2, alpha=(kh*ah+kv*av)/(kh+kv)
  const gamma=k*32.189**alpha
  const rad=el*Math.PI/180, sin=Math.sin(rad)
  const ls=(4.117984-.560)/sin, lg=ls*Math.cos(rad)
  const r=1/(1+.78*Math.sqrt(lg*gamma/f)-.38*(1-Math.exp(-2*lg)))
  const lr=ls*Math.min(1,r)
  const v=1/(1+Math.sqrt(sin)*(31*(1-Math.exp(-el))*Math.sqrt(lr*gamma)/(f*f)-.45))
  const a=gamma*lr*v
  return a*(p/.01)**(-(.655+.033*Math.log(p)-.045*Math.log(a)))
}
const rows=[], names=['气体','云衰','闪烁','雨衰','总大气'], keys=['AG','AC','AS','AR','AT']
const header=['来源','纬度N','经度E','海拔km','轨位E','GHz','极化','口径m','效率%','年可用度%或晴空','SatMaster仰角','平台仰角','SatMaster斜距km','平台斜距km',
  ...names.flatMap(n=>['SatMaster','平台同轨位','差值同轨位','平台同仰角','差值同仰角'].map(s=>n+s+'dB')),
  '同仰角表5圆极化雨衰dB','同仰角当地水平极化试算雨衰dB']
const site={lat:40.41,lon:115.51,hsKm:.56,D:1,eta:.65,pol:'C'}
function compare(source,satLon,el,range,f,availability,sm,custom={},down=false){
  const q={...site,...custom,satLon,el,f,availability}
  const {lat,lon,hsKm,D,eta,pol}=q
  const fixed=budgetPropagation(q)
  const inp={latitude:lat,longitude:lon,altitude:hsKm*1000,antennaDiameter:D,antennaEfficiency:eta*100,
    centerFrequency:f,uplinkAvailability:availability,uplinkPolarization:pol,
    rxLatitude:lat,rxLongitude:lon,rxAltitude:hsKm*1000,rxAntennaDiameter:D,rxAntennaEfficiency:eta*100,
    rxCenterFrequency:f,rxDownlinkAvailability:availability,downlinkPolarization:pol}
  const result=calculateLinkBudget({orbitPosition:satLon},inp)
  assert.ok(result.success,result.message)
  const x=result.data.exact
  const native=budgetPropagation({...q,el:x.elevationResult})
  const prefix=down?'downlink':'uplink'
  const vs=['AtmosphericAttenuationResult','CloudAttenuation','ScintillationResult',down?'RainAttenuationResult':'RainAttenuation','TotalAttenuationResult'].map(n=>x[prefix+n])
  const [ag,ac,as,ar,at]=sm
  assert.ok(Math.abs(ag+Math.hypot(ac+ar,as)-at)<.022,source+' '+f+' '+availability)
  const ref=circularRain(f,el,fixed.p)
  const H=fixed.p?budgetPropagation({...q,pol:'H',tau:0}).AR:null
  const head=[source,lat,lon,hsKm,satLon,f,pol,D,eta*100,availability===100?'晴空':availability,el,x.elevationResult,range,x.slantRangeResult]
  const data=keys.flatMap((k,i)=>{
    assert.ok(Number.isFinite(vs[i])&&Math.abs(vs[i]-native[k])<1e-7)
    return [sm[i],vs[i],vs[i]-sm[i],fixed[k],fixed[k]-sm[i]]
  })
  rows.push({source,el,f,sm,vs,fixed,H,ref,line:[...head,...data,ref,H]})
}
const nums=s=>s.split('\n').map(l=>l.split(/\s+/).map(Number))
for(const block of sweep.split('\n\n')){
  const [geo,...points]=nums(block)
  assert.equal(points.length,14)
  for(const [f,...sm] of points)compare('扫频',...geo,f,99.95,sm)
}
for(const [a,s,r,t] of nums(avail)) compare('可用度',87.5,35.15,38170.15,52,a,[5.50,.49,s,r,t])
compare('GEO怀来上行雨',87.5,35.15,38170.15,52,99.999,[5.5,.49,.25,113.20,119.19],{D:13,eta:.48})
compare('GEO怀来上行晴',87.5,35.15,38170.15,52,100,[4.46,0,0,0,4.46],{D:13,eta:.48})
compare('GEO抚远下行晴',87.5,19.25,39633.22,20.2,100,[.57,0,0,0,.57],{lat:48,lon:134,hsKm:.048,D:1.2,eta:.6},true)
const csv=[header,...rows.map(r=>r.line)].map(row=>row.map(v=>typeof v==='number'?+v.toFixed(6):v).join(',')).join('\r\n')
fs.writeFileSync(path.join(__dirname,'comparison.csv'),'\uFEFF'+csv+'\r\n')
const max=a=>Math.max(...a.map(Math.abs))
const main=rows.filter(r=>r.source==='扫频')
for(const el of new Set(main.map(r=>r.el))){
  const a=main.filter(r=>r.el===el)
  console.log(el,'同仰角最大绝对差',keys.map((k,i)=>max(a.map(r=>r.fixed[k]-r.sm[i]))),'水平假设最大绝对差',max(a.map(r=>r.H-r.sm[3])))
}
const check=main.filter(r=>r.ref!=null)
console.log(check.length,'组独立复核，平台和 SatMaster 最大绝对差',max(check.map(r=>r.ref-r.fixed.AR)),max(check.map(r=>r.ref-r.sm[3])))
console.table(rows.filter(r=>r.f===30||r.f===52&&r.source!=='可用度'||r.source.startsWith('GEO')).map(r=>[r.el,r.f,r.sm[3],r.fixed.AR,r.ref,r.H,r.sm[4],r.vs[4]]))
