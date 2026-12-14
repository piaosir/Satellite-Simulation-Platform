import { regionGrid, extreme } from './regionGrid.js'
import { makeSampler, powerMetric } from './sampling.js'
import { distribution } from './statistics.js'

export function evaluateGrid(g,s,power,progress) {
  const values=new Float64Array(g.weights.length)
  const service=s.members && {
    beams:s.members, owners:new Int32Array(values.length),
    runnerUp:s.overlap?new Float64Array(values.length):null
  }
  let visible=0, total=0,cv=0,ct=0
  for(let i=0;i<values.length;i++){
    const r=s.at(g.lon[i],g.lat[i])
    const wt=g.weights[i]-ct, next=total+wt
    ct=(next-total)-wt;total=next
    if(r.visible){
      const w=g.weights[i]-cv, v=visible+w
      cv=(v-visible)-w;visible=v
    }
    values[i]=r.value??NaN
    if(service){
      service.owners[i]=r.owner
      if(service.runnerUp)service.runnerUp[i]=r.runnerUp??NaN
    }
    if(!(i%512))progress?.(i/values.length)
  }
  const d=distribution(values,g.weights,power)
  const low=extreme(g,d.minIndex,s,-1), high=extreme(g,d.maxIndex,s,1)
  return { d,low,high,total,visible,values,service }
}

export function runRegions({selection,regions,resolution},progress,emit) {
  const samplers=makeSampler({...selection,regionMode:selection.regionMode??'joint'})
  const power=powerMetric(selection.metric) && !selection.beams.some(b=>b.ctx.settings.pol.includes('/'))
  let done=0, budget=0
  const total=regions.length*samplers.length
  for(const region of regions) {
    const start=performance.now(), grid=regionGrid(region.polygons,resolution)
    const meshMs=performance.now()-start
    // 联合模式只存一组统计量及每格的服务束和次强值，不保存 N × 波束数个结果。
    budget+=grid.weights.length*samplers.length
    if(budget>20000000)throw Error('N × beams > 20 000 000')
    const {contains,...mesh}=grid
    for(const sample of samplers) {
      const begin=performance.now()
      const result=evaluateGrid(grid,sample,power,f=>progress((done+f)/total))
      emit({ ...result, mesh, meshMs,ms:performance.now()-begin,id:done++,region:region.name,beam:sample.name,
        best:sample.id==='best',name:region.name+' · '+sample.name })
      progress(done/total)
    }
  }
}
