import {antennaBasis} from '../../src/viz/grd/coverage.js'
import {anBeamOf,materializeBeam} from '../../src/viz/grd/gaussStk.js'

window.benchmark=async count=>{
  const ctx={basis:antennaBasis(0),meta:{src:'analytic'},settings:{pol:'RSS',pathLoss:'none',gainOffset:0,ctype:'abs'},igrid:6,icomp:3}
  const beams=Array.from({length:count},(_,i)=>{
    const an=anBeamOf({az:count===1?0:4*Math.cos(2*Math.PI*i/count),el:count===1?0:4*Math.sin(2*Math.PI*i/count),th3:7,g0:37,back:-30})
    const grid=materializeBeam(an,101)
    return {id:String(i),name:String(i),ctx,bm:{beam:{...grid,grid}}}
  })
  const data={selection:{metric:'dir',beams,regionMode:'joint'},regions:[{name:'Wide',polygons:[{pts:[[-50,-35],[50,-35],[50,35],[-50,35]]}]}],resolution:400}
  const w=new Worker(new URL('../../src/analysis/region.worker.js',import.meta.url),{type:'module'})
  let mesh,results=[],gap=0,ticks=0
  const start=performance.now()
  let last=start
  const tick=()=>{const now=performance.now();gap=Math.max(gap,now-last);last=now;ticks++}
  const timer=setInterval(tick,10)
  try{
    await new Promise((resolve,reject)=>{
      w.onmessage=({data})=>{
        if(data.error) reject(Error(data.error))
        if(data.mesh)mesh=data.mesh
        if(data.row)results.push(data.row)
        if(data.done)resolve()
      }
      w.onerror=e=>reject(Error(e.message))
      w.postMessage(data)
    })
    tick()
    return {count,points:mesh.weights.length,km2:results[0].total,series:results.length,ms:Math.round(performance.now()-start),
      ticks,maxGapMs:+gap.toFixed(1),arraysMiB:+((results.reduce((n,r)=>n+r.d.x.buffer.byteLength+r.d.sum.buffer.byteLength+r.values.byteLength+(r.service?.owners.byteLength||0)+(r.service?.runnerUp?.byteLength||0),0)+mesh.weights.length*28)/1048576).toFixed(1)}
  }finally{clearInterval(timer);w.terminate()}
}
