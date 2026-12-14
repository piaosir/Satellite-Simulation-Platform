import '../../src/styles/global.css'
import {geoPath, geoGraticule10} from 'd3-geo'
import {feature} from 'topojson-client'
import land from '../../src/viz/globe3d/data/basemap-110m.json'
import {makeProjection} from '../../src/viz/geo/projection.js'
import {antennaBasis} from '../../src/viz/grd/coverage.js'
import {anBeamOf,materializeBeam,coneFootprint} from '../../src/viz/grd/gaussStk.js'
import { ref } from 'vue'
import {setLang} from '../../src/shared/i18n/runtime.js'

// Isolated engineering fixture. Real Gaussian fields, WGS84 intersections,
// and projection. No project file or main-process dialog is opened.
const stage=document.createElement('div'),canvas=document.createElement('canvas')
Object.assign(stage.style,{position:'fixed',inset:'0',overflow:'hidden'})
stage.append(canvas);document.body.prepend(stage)
const projection=makeProjection('mercator',-75)
const [cx,cy]=projection.fwd(105,30)
const scale=16,dx=340-cx*scale,dy=420-cy*scale
const renderer={
  screenOfLL(lat,lon){const [x,y]=projection.fwd(lon,lat);return {x:dx+x*scale,y:dy+y*scale}},
  lonLatAt(x,y){const p=projection.inv((x-dx)/scale,(y-dy)/scale);return p && {lon:p[0],lat:p[1]}}
}
const basis=antennaBasis(105,105,30)
const beams=[-.65,.65].map((az,bi)=>{
  const an=anBeamOf({az,el:0,th3:2.1,g0:38.66,back:-30})
  const grid=materializeBeam(an,101)
  return {seq:bi+1,bi,name:bi?'East':'West',beam:{...grid,grid}}
})
const settings={beamsToPlot:[0,1],gainOffset:0,pathLoss:'none',pol:'RSS',ctype:'abs'}
const grd={
  active:ref('geo'),antList:()=>[{key:'geo',sat:'GEO 105°E',ant:'Ku'}],
  captureAntennas:()=>async()=>({satName:'GEO 105°E',antName:'Ku',settings,basis,meta:{src:'gaussian'},igrid:6,icomp:3,beams})
}
function draw(){
  const dark=document.documentElement.dataset.theme==='dark'
  canvas.width=innerWidth;canvas.height=innerHeight
  const g=canvas.getContext('2d')
  g.fillStyle=dark?'#19334b':'#c8dfed';g.fillRect(0,0,canvas.width,canvas.height)
  g.setTransform(scale,0,0,scale,dx,dy)
  const path=geoPath(projection.d3,g)
  g.beginPath();path(feature(land,land.objects.units));g.fillStyle=dark?'#374861':'#eceddc';g.fill()
  g.lineWidth=.7/scale;g.strokeStyle=dark?'#8294ae':'#9b9d92';g.stroke()
  g.beginPath();path(geoGraticule10());g.strokeStyle=dark?'#ffffff33':'#0c2d5540';g.stroke()
  for (const {beam:{an},bi} of beams) {
    const axis=basis.x.map((v,i)=>v*an.bx+basis.y[i]*an.by+basis.z[i]*an.bz)
    for(const db of [3,6,12]) {
      const {ring}=coneFootprint(basis.S,axis,Math.sqrt(db/an.kdb/an.inv))
      g.beginPath();path({type:'LineString',coordinates:ring});g.lineWidth=1.6/scale
      g.strokeStyle=bi?(dark?'#fc8691':'#c0325a'):(dark?'#6dc5ff':'#1863bc');g.stroke()
    }
  }
}
window.setScene=(lang,theme)=>{setLang(lang);document.documentElement.dataset.theme=theme;draw()}
draw();window.onresize=draw
window.files=[]
window.api={exportFile:async o=>{window.files.push(o);return {ok:true}},gridXlsx:{export:async o=>{window.files.push(o);return {ok:true}}}}
window.q=s=>document.querySelector(s)
window.button=s=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===s)
window.input=(el,x)=>{el.value=x;el.dispatchEvent(new Event('input',{bubbles:true}))}
export { stage, renderer, grd, draw }
