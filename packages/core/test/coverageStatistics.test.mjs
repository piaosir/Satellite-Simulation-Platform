import assert from 'node:assert/strict'
import { distribution, quantile, guarantee, matchedWeight, tails, histogram, stationGroups } from '../../../src/analysis/statistics.js'
import { makeSampler } from '../../../src/analysis/sampling.js'
import { antennaBasis } from '../../../src/viz/grd/coverage.js'
import { usePerfTable } from '../../../src/viz/grd/usePerfTable.js'

function eq(a,b){assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-10, a+' vs '+b)}
const d=distribution([4,2,1,3,Infinity,NaN,null])
eq(d.mean,2.5);eq(d.sd,Math.sqrt(1.25));eq(d.median,2.5)
assert.equal(d.count,4);assert.equal(d.invalid,3)
const empty=distribution([])
assert.equal(quantile(empty,50),null)
assert.equal(guarantee(empty,95),null)
const a=distribution([10,10,0],[45,50,5],true)
eq(a.linear,10*Math.log10(9.55));eq(a.mean,9.5)
eq(guarantee(a,95),10);eq(guarantee(a,99),0);eq(guarantee(a,5,true),0)
assert.equal(guarantee(a,95,false,200),null)
eq(quantile(a,5),0);eq(quantile(a,95),10)
assert.deepEqual(tails(a,10),{below:100,above:95})
for(const [mode,n] of Object.entries({in:95,out:5,le:100,ge:95}))eq(matchedWeight(a,{mode,lo:10,hi:10}),n)
eq(histogram(a,10).reduce((s,r)=>s+r[2],0),100)
const rows=[{stationNo:1,beamNo:2,dir:3,ar:0},{stationNo:1,beamNo:1,dir:4,ar:1},{stationNo:2,beamNo:1,dir:null,ar:null}]
const st=stationGroups(rows,'ar',true)
assert.equal(st.stations,2);assert.equal(st.records,3)
assert.equal(st.groups.at(-1).d.invalid,1);eq(st.groups.at(-1).d.mean,1)
assert.deepEqual(stationGroups(rows,'dir',false,[2]),stationGroups(rows.slice(0,1),'dir',false))
const ratioRows=rows.slice(0,2).map((r,i)=>({...r,ratio:true,serviceRss:12-i}))
eq(stationGroups(ratioRows,'dir',true).groups.at(-1).d.mean,3)
eq(stationGroups(ratioRows,'ar',true).groups.at(-1).d.mean,0)
const re=new Float32Array(25).fill(10),z=new Float32Array(25)
const b={P1:new Float32Array(25).fill(100),P2:z,c1re:re,c1im:z,c2re:z,c2im:z,grid:{XS:-5,XE:5,YS:-5,YE:5,NX:5,NY:5}}
const bm={bi:0,seq:1,name:'A',beam:b}
const ctx={key:'S|A',basis:antennaBasis(0),settings:{pol:'RSS',pathLoss:'relative',gainOffset:7,ctype:'rel'},meta:{src:'acp4',satLon:0,satLat:0,satAlt:35786.033},igrid:6,icomp:3,beams:[bm]}
const p=usePerfTable()
const opts={sameAsAnt:true,cols:{dir:true,xpol:true,ar:true,slope:true,param:true},polAuto:true}
function table(){return p.computeRows(ctx,opts,[{id:'a',lon:1,lat:2}]).rows[0]}
function at(metric,options={}){return makeSampler({beams:[{id:'a',ctx,bm}],metric,options})[0].at(1,2).value}
for(const src of ['acp4','eutelsat']){
  ctx.meta.src=src
  assert.equal(at('ar'),null);assert.equal(at('xpd'),null)
  assert.equal(table().xpol,null,src+' scalar must not produce XPD')
  assert.equal(table().ar,null)
}
ctx.meta.src='grasp'
b.c2re=new Float32Array(25).fill(1);b.P2=new Float32Array(25).fill(1);ctx.icomp=2
for(const k of ['dir','slope','xpd','ar','param'])eq(at(k),table()[k==='xpd'?'xpol':k])
eq(at('xpd'),20)
eq(at('ar'),20*Math.log10(11/9))
eq(at('gain',{efficiency:50}),10*Math.log10(50.5))
assert.equal(at('eirp'),null)
eq(at('gt',{efficiency:100,temperature:101}),0)
eq(at('eirp',{efficiency:100,txDbw:10}),10+10*Math.log10(101))
ctx.settings.pol='P2'
bm.beam={...b,P2:z,c2re:z}
eq(at('ar'),0);eq(at('xpd'),400)
eq(table().ar,0);eq(table().xpol,400)
ctx.settings={pol:'RSS',ctype:'abs',pathLoss:'relative',gainOffset:0}
ctx.basis=antennaBasis(0,0,0,0,0,550)
ctx.meta.satAlt=550
eq(makeSampler({beams:[{id:'a',ctx,bm}],metric:'param'})[0].at(0,0).value,20)
eq(p.computeRows(ctx,opts,[{id:'leo',lon:0,lat:0}]).rows[0].param,20)
console.log('Coverage statistics, service and scalar/vector sample checks passed')
