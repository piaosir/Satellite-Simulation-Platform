import {createApp,h,shallowRef,ref} from 'vue'
import { stage,renderer,grd } from './coverage-fixture.js'
import RegionWindow from '../../src/analysis/RegionWindow.vue'
import {usePerfTable} from '../../src/viz/grd/usePerfTable.js'
import '../../src/perf/perfwin.css'

const polygons=[{id:1,name:'Ku · 01',pts:[[91,24],[102,20],[118,23],[116,38],[107,37],[102,33],[97,39]]},
  {id:2,name:'Ku · 02',pts:[[104,21],[122,20],[119,32],[106,30]]},
  {id:3,name:'Ku · 03',pts:[[62,22],[148,22],[148,35],[62,35]]}]
const comp=shallowRef(null),open=ref(true)
window.showRegion=()=>{open.value=true}
window.showStations=async()=>{
  const ctx=await grd.captureAntennas()()
  Object.assign(ctx.meta,{satLon:105,satLat:0,satAlt:35786.033})
  const pt=usePerfTable(),opts=pt.getOpts('fixture')
  Object.assign(opts.cols,{slope:true,gsEl:true})
  const stations=[['成都',104.07,30.67],['重庆',106.55,29.56],['西安',108.94,34.34],['长沙',112.94,28.23],['武汉',114.31,30.59],['兰州',103.83,36.06],['昆明',102.83,24.88],['贵阳',106.63,26.65]].map(([city,lon,lat],i)=>({id:'s'+i,city,lon,lat}))
  const data=pt.computeRows(ctx,opts,stations)
  let notify
  window.largeTable=()=>notify({type:'state',patch:{rows:Array.from({length:24000},(_,i)=>({
    ...data.rows[i%data.rows.length],id:String(i),no:i+1,stationNo:Math.floor(i/2)+1
  }))}})
  window.limitRows=()=>notify({type:'state',patch:{opts:{...opts,filterOn:true},rows:data.rows.slice(0,2)}})
  window.api.perfWin={onMsg:fn=>notify=fn,act:({type,payload,reqId})=>{
    if(type==='statistics')notify({type:'reply',reqId,result:data.rows})
    if(type==='ready')notify({type:'state',patch:{stations,opts,rows:data.rows,ctx:data.ctxInfo,ctxBeams:data.ctxBeams}})
    if(type==='locate')window.station=payload
  }}
  history.replaceState(null,'','?key=fixture')
  comp.value=(await import('../../src/perf/GroundPerfWin.vue')).default
}
createApp({render:()=>comp.value?h('div',{class:'pw-root'},[h(comp.value)]):open.value?h(RegionWindow,{polygons,stage,view:()=>renderer,grd,initialKey:'geo',onClose:()=>open.value=false,onLocate:p=>window.located=p}):null}).mount('#app')
