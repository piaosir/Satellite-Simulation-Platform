import assert from 'node:assert/strict'
import Geographic from 'geographiclib-geodesic'
import {regionGrid,equalArea} from '../../../src/analysis/regionGrid.js'
import {evaluateGrid,runRegions} from '../../../src/analysis/regionRun.js'
import {matchedWeight,guarantee,baseWeight,serviceAreas,tails} from '../../../src/analysis/statistics.js'
import {makeSampler} from '../../../src/analysis/sampling.js'
import {antennaBasis} from '../../../src/viz/grd/coverage.js'
import {materializeBeam,anBeamOf} from '../../../src/viz/grd/gaussStk.js'

const rect=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h]]
const area=pts=>{
  const p=Geographic.Geodesic.WGS84.Polygon(false)
  for(const [lon,lat] of pts)p.AddPoint(lat,lon)
  return Math.abs(p.Compute(false,true).area/1e6)
}
const sum=g=>g.weights.reduce((a,b)=>a+b,0)
const close=(a,b,eps)=>assert.ok(Math.abs(a-b)<=eps,'expected '+b+' ± '+eps+', got '+a)
for(const pts of [rect(0,0,1,1),rect(0,70,1,1),rect(40,85,.0001,.0002),rect(0,-70,.002,6),
  [[179,40],[-179,40],[-179,41],[179,41]],[[0,80],[120,80],[-120,80]],
  [[-50,0],[50,0],[50,30],[0,20],[-50,30]]]){
  const g=regionGrid([{pts}],80)
  const diff=Math.abs(sum(g)/area(pts)-1)
  console.log('WGS84',pts[0],sum(g),area(pts),diff)
  assert.ok(diff<2e-6)
  assert.ok(g.weights.every(w=>w>0))
}
const equator=regionGrid([{pts:rect(0,0,1,1)}])
const antipodal=[{pts:[[179,-1],[-179,-1],[-179,1],[179,1]]},{pts:rect(-5,-5,10,10)}]
close(sum(regionGrid(antipodal,32))/antipodal.reduce((n,p)=>n+area(p.pts),0),1,2e-6)
const high=regionGrid([{pts:rect(0,70,1,1)}])
assert.ok(sum(high)/sum(equator)<.35)
const pts=rect(-2,-2,4,4),hole=rect(-1,-1,2,2)
const g=regionGrid([{pts}],128)
close(sum(regionGrid([{pts},{pts:hole},{pts}])),sum(g),1e-6)
close(sum(regionGrid([{pts,holes:[hole]}])),area(pts)-area(hole),0.04)
close(sum(regionGrid([{pts:rect(-8,0,2,2)},{pts:rect(6,0,2,2)}])),2*area(rect(6,0,2,2)),.03)
const half=evaluateGrid(g,{at:(lon)=>({visible:true,value:lon>0?2:1})},false)
const fraction=(d,lo)=>matchedWeight(d,{lo,mode:'ge'})/d.weight
close(fraction(half.d,2),.5,1e-10);close(half.d.sd,.5,1e-10)
const flat=evaluateGrid(g,{at:()=>({visible:true,value:14})},true)
close(fraction(flat.d,14),1,0);close(fraction(flat.d,15),0,0)
close(flat.d.mean,14,0);close(guarantee(flat.d,95),14,0)
const partial=evaluateGrid(g,{at:(lon,lat)=>({visible:lon>0,value:lon>0&&lat>0?4:null})},false)
close(partial.visible/partial.total,.5,1e-10)
close(partial.d.weight/partial.total,.25,1e-10)
const beam=(az,id,g0=40)=>{
  const an=anBeamOf({az,el:0,th3:1.5,g0,back:-30})
  const grid=materializeBeam(an,41)
  return {id,name:id,ctx:{basis:antennaBasis(0),settings:{pol:'RSS',pathLoss:'none',gainOffset:0,ctype:'abs'},meta:{src:'analytic'},igrid:6,icomp:3},bm:{beam:{...grid,grid}}}
}
const beams=[beam(-1,'W'),beam(1,'E')]
const [w,e,best]=makeSampler({beams,best:true,metric:'dir'})
for(const x of [-8,0,8])close(best.at(x,0).value,Math.max(w.at(x,0).value,e.at(x,0).value),1e-10)
assert.notEqual(best.at(-8,0).beamId,best.at(8,0).beamId)
// 联合覆盖按统一网格逐点取包络，含交叠的单元只算一次。
function regionRows(selected,regionMode,width=10,height=3,metric='dir'){
  const rows=[]
  runRegions({selection:{beams:selected,regionMode,metric,options:{efficiency:100,txDbw:10}},
    regions:[{name:'R',polygons:[{pts:rect(-width,-height,2*width,2*height)}]}],resolution:256},()=>{},r=>rows.push(r))
  return rows
}
const jointRows=regionRows(beams)
assert.equal(jointRows.length,1)
const [joint]=jointRows, individual=regionRows(beams,'individual')
assert.equal(individual.length,2)
assert.ok(individual.every(r=>!r.service))
assert.deepEqual(individual[0].values,regionRows([beams[0]])[0].values)
const level={mode:'ge',lo:33}
const summary=serviceAreas(joint,level)
const covered=r=>matchedWeight(r.d,level)
assert.deepEqual(joint.mesh.weights,individual[0].mesh.weights)
close(covered(joint)/joint.total,1,1e-12)
close(summary.overlap/joint.total,0.057733,1e-6)
close((covered(individual[0])+covered(individual[1])-summary.overlap)/joint.total,1,1e-12)
close(summary.areas.reduce((s,r)=>s+r.covered,0)/joint.total,1,1e-12)
for(const a of summary.areas)close(a.assigned/joint.total,.5,1e-10)
for(let i=0;i<joint.values.length;i++){
  const a=individual[0].values[i],b=individual[1].values[i]
  assert.equal(joint.values[i],Math.max(a,b))
  assert.equal(joint.service.owners[i],a>=b?0:1)
  assert.equal(joint.service.runnerUp[i],Math.min(a,b))
}
for(const p of [joint.low,joint.high])assert.equal(p.beamId,best.at(p.lon,p.lat).beamId)
const [eirp]=regionRows(beams,'joint',10,3,'eirp')
close(serviceAreas(eirp,{mode:'ge',lo:43}).overlap,summary.overlap,1e-8)
const [wide]=regionRows(beams,'joint',40,6)
const mass=tails(wide.d,33).above
close(mass/baseWeight(wide,'total'),.22564954,1e-7)
close(mass/baseWeight(wide,'valid'),.364185,1e-6)
close(mass/baseWeight(wide,'visible'),mass/wide.total,1e-12)
assert.ok(wide.service.owners.includes(-1))
assert.equal(guarantee(wide.d,95,false,wide.total),null)
// 绝对最强束 A 偏离峰值，而较弱的 B 几乎在峰顶。切换指标不能改变归属。
const unequal=[beam(0,'A',42),beam(1,'B',32)]
for(const metric of ['dir','rel','atten','xpd','ar','slope','gt','gain','eirp','param','pfd']){
  const options={efficiency:90,txDbw:5,temperature:250}
  const at=regionMode=>makeSampler({beams:unequal,metric,options,regionMode})[0].at(5.6,0)
  const sample=at('joint')
  assert.equal(sample.beamId,'A',metric)
  assert.equal(sample.value,at('individual').value,metric)
  if(metric==='atten')close(sample.value,5.28005,1e-5)
  if(metric==='xpd')assert.equal(sample.value,null)
}
const tied=makeSampler({beams:[beam(0,'first'),beam(0,'second')],metric:'dir',regionMode:'joint'})[0].at(0,0)
assert.equal(tied.beamId,'first')
assert.equal(tied.runnerUp,tied.value)
assert.equal(w.at(100,0).visible,false)
assert.equal(w.at(70,0).visible,true);assert.equal(w.at(70,0).value,null)
const nadir=[beam(0,'N')]
const pfd=makeSampler({beams:nadir,metric:'pfd',options:{efficiency:100,txDbw:10}})[0]
close(pfd.at(0,0).value,50-10*Math.log10(4*Math.PI*35786033**2),1e-8)
const horizon=evaluateGrid(regionGrid([{pts:rect(78,-1,6,2)}],64),w,false)
assert.ok(horizon.visible>0&&horizon.visible<horizon.total&&horizon.d.count===0)
for(const n of [32,64,128,256]){
  const start=performance.now(),mesh=regionGrid([{pts}],n),p=equalArea(mesh.center)
  const gaussian={at:(lon,lat)=>{const [x,y]=p.forward(lon,lat);return {visible:true,value:40-3*(x*x+y*y)/10000}}}
  const r=evaluateGrid(mesh,gaussian,true)
  const f=fraction(r.d,37), exact=Math.PI*10000/area(pts)
  const pct=guarantee(r.d,95)
  console.log('Convergence',n,mesh.weights.length,f,exact,pct,r.low.value,r.high.value,performance.now()-start)
  close(f,exact,0.5/n)
  close(r.high.value,40,1e-5)
  close(guarantee(r.d,10),40-3*.1*area(pts)/(1e4*Math.PI),5/n)
}
console.log('Region checks passed')
