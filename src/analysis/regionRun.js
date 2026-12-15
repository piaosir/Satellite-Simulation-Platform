import { regionGrid, extreme } from './regionGrid.js'
import { makeSampler, powerMetric, usableBeam } from './sampling.js'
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

export function runRegions({selection,regions,resolution},progress,emit,issue) {
  // 联合覆盖以全体参与束为单位。逐束档独立建采样器，某束失败只影响该束。
  const report=(name,error)=>{
    if(!issue)throw error
    issue(name+' · '+error.message)
  }
  const valid=selection.beams.filter(b=>{
    if(usableBeam(b.ctx,b.bm?.beam))return true
    report(b.name,Error('Beam data unavailable'))
    return false
  })
  const individual=selection.regionMode==='individual'||selection.failures?.length>0||valid.length!==selection.beams.length
  const groups=individual ? valid.map(b=>[b]) : [valid]
  const samplers=[]
  for(const beams of groups){
    try{
      const [sample]=makeSampler({...selection,beams,regionMode:individual?'individual':'joint'})
      if(sample)samplers.push({sample,power:powerMetric(selection.metric)&&!beams.some(b=>b.ctx.settings.pol.includes('/'))})
    }catch(e){report(beams.map(b=>b.name).join(', '),e)}
  }
  if(!samplers.length)return
  let done=0, budget=0
  const total=regions.length*samplers.length
  for(const region of regions) {
    const start=performance.now()
    let grid
    try{grid=regionGrid(region.polygons,resolution)}
    catch(e){
      report(region.name,e)
      done+=samplers.length
      progress(done/total)
      continue
    }
    const meshMs=performance.now()-start
    // 联合模式只存一组统计量及每格的服务束和次强值，不保存 N × 波束数个结果。
    budget+=grid.weights.length*samplers.length
    if(budget>20000000)throw Error('N × beams > 20 000 000')
    const {contains,...mesh}=grid
    for(const {sample,power} of samplers) {
      const begin=performance.now()
      let result
      try{result=evaluateGrid(grid,sample,power,f=>progress((done+f)/total))}
      catch(e){
        report(region.name+' · '+sample.name,e)
        progress(++done/total)
        continue
      }
      emit({ ...result, mesh, meshMs,ms:performance.now()-begin,id:done++,region:region.name,beam:sample.name,
        best:sample.id==='best',name:region.name+' · '+sample.name })
      progress(done/total)
    }
  }
}
