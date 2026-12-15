import { runRegions } from './regionRun.js'

// Only one structured clone of the selected fields. Stream each distribution
// directly to the renderer. Send cell geometry only once per region.
self.onmessage=({data})=>{
  let lastMesh=null, lastTick=0
  try {
    runRegions(data,progress=>{
      if(performance.now()-lastTick>60){self.postMessage({progress});lastTick=performance.now()}
    },({mesh,...row})=>{
      // mesh buffers remain available while the next beam is evaluated
      const buffers=[row.d.x.buffer,row.d.sum.buffer,row.values.buffer]
      if(row.service)buffers.push(row.service.owners.buffer)
      if(row.service?.runnerUp)buffers.push(row.service.runnerUp.buffer)
      self.postMessage({mesh:lastMesh===mesh?null:mesh,row},buffers)
      lastMesh=mesh
    },issue=>self.postMessage({issue}))
    self.postMessage({done:true})
  }catch(e){self.postMessage({error:e.message})}
}
