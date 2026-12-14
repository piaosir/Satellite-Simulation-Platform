// Run independently of Electron, node --expose-gc docs/research/coverage-cuts-bench.mjs
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {antennaBasis} from '../../src/viz/grd/coverage.js'
import {anBeamOf,materializeBeam} from '../../src/viz/grd/gaussStk.js'
import {makeSampler} from '../../src/analysis/sampling.js'
import {cutPath} from '../../src/analysis/cuts/path.js'
import {runSlices,evaluateCut} from '../../src/analysis/cuts/run.js'

async function bench(n,count) {
  global.gc?.()
  const heap=()=>{ const { heapUsed,arrayBuffers }=process.memoryUsage();return (heapUsed+arrayBuffers)/1048576 }
  const base=heap()
  const ctx={ basis:antennaBasis(105),igrid:6,icomp:3,meta:{src:'gaussian'},settings:{pol:'RSS'} }
  const beams=Array.from({length:n},(_,i)=>{
    const an=anBeamOf({az:n===1?0:4*(i/(n-1)-0.5),el:0,th3:2.1,g0:38.66,back:-30})
    const grid=materializeBeam(an,101)
    return {ctx,id:i,name:String(i),bm:{beam:{...grid,grid}}}
  })
  const samplers=makeSampler({metric:'dir',best:true,beams})
  const path=cutPath({mode:'peak',peak:{lon:105,lat:0},azimuth:90,length:4000})
  let before=performance.now(),longest=0,peak=heap()
  const start=before
  const tick=()=>{
    const now=performance.now()
    longest=Math.max(longest,now-before); before=now; peak=Math.max(peak,heap())
  }
  const data=await runSlices(evaluateCut(path,samplers,{count,threshold:35}),new AbortController().signal,tick)
  tick()
  const switches=data.events.filter(e=>e.kind==='switch')
  assert.equal(switches.length,n-1)
  console.log({beams:n,count,events:data.events.length,switches:switches.length,ms:+(before-start).toFixed(1),peakDeltaMiB:+(peak-base).toFixed(1),maxYieldGapMs:+longest.toFixed(2)})
}
if(process.argv.length===4) await bench(+process.argv[2],+process.argv[3])
else for(const [n,count] of [[1,10001],[10,10001],[100,10001],[1,100001]]) {
  const result=spawnSync(process.execPath,['--expose-gc',process.argv[1],n,count],{stdio:'inherit'})
  assert.equal(result.status,0)
}
