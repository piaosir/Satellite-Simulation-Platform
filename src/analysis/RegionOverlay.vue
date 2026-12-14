<script setup>
import {ref,watch,onMounted,onBeforeUnmount} from 'vue'
import {equalArea} from './regionGrid.js'
import {matches,serviceColor} from './statistics.js'
const props=defineProps({stage:Object,view:Function,layer:Object,point:Object})
const canvas=ref()
let stamp='',timer,tiles=[],rings=[]
function prepare(){
  stamp=''
  tiles=[]
  rings=[]
  const layer=props.layer
  if(!layer)return
  const {row:{mesh:g,values,service},threshold,on,off,zones,overlap,missing}=layer
  // 负值为门限和缺测分类，非负值为服务束序号。重叠层只覆盖达到门限的单元。
  function category(i){
    const owner=service?.owners[i]??-1
    if(!Number.isFinite(values[i])){
      if(missing)return -4
    }else if(matches(values[i],threshold)){
      if(overlap&&service.runnerUp[i]>=threshold.lo)return -3
      if(on)return -2
    }else if(off)return -1
    return zones&&owner>=0?owner:null
  }
  const {inverse}=equalArea(g.center)
  rings=g.outlines.flat().map(ring=>ring.map(([x,y])=>inverse(x,y)))
  // Same-class spans reduce geometry submitted while navigating.
  for(const {start,end,x0,y0,dx,dy,nx} of g.parts){
    for(let i=start;i<end;i++){
      const group=category(i)
      if(group===null)continue
      const k=g.indices[i],col=k%nx,j=Math.floor(k/nx)
      let n=1
      while(i+1<end && n<12 && col+n<nx && g.indices[i+1]===k+n &&
        category(i+1)===group){i++;n++}
      const x=x0+col*dx,y=y0+j*dy
      tiles.push({group,corners:[inverse(x,y),inverse(x+n*dx,y),inverse(x+n*dx,y+dy),inverse(x,y+dy)]})
    }
  }
}
function draw(){
  const view=props.view(),cv=canvas.value
  if(!view?.screenOfLL||!cv)return
  const box=cv.getBoundingClientRect(), w=box.width,h=box.height
  const screen=([lon,lat])=>view.screenOfLL(lat,lon,0)
  const probes=[[0,0],[90,10],[-90,10],[180,0],[10,60],[10,-60]]
  if(tiles.length)probes.push(...tiles[0].corners,...tiles.at(-1).corners)
  const sig=JSON.stringify([w,h,props.point,probes.map(screen)])
  if(stamp===sig)return
  stamp=sig
  cv.width=w*devicePixelRatio;cv.height=h*devicePixelRatio
  const c=cv.getContext('2d');c.scale(devicePixelRatio,devicePixelRatio);c.translate(-box.left,-box.top)
  const paths=new Map()
  c.save()
  const clip=new Path2D()
  let continuous=true
  for(const ring of rings){
    let prev=null
    for(const coord of ring){
      const p=screen(coord)
      if(!p||prev&&Math.abs(p.x-prev.x)>w*0.65){continuous=false;break}
      if(prev)clip.lineTo(p.x,p.y)
      else clip.moveTo(p.x,p.y)
      prev=p
    }
    clip.closePath()
  }
  if(continuous&&rings.length)c.clip(clip,'evenodd')
  for(const tile of tiles){
    const pts=tile.corners.map(screen)
    if(pts.some((p,i)=>!p||Math.abs(p.x-pts[(i+1)%4]?.x)>w*0.65))continue
    if(!paths.has(tile.group))paths.set(tile.group,new Path2D())
    const path=paths.get(tile.group)
    path.moveTo(pts[0].x,pts[0].y)
    for(let i=1;i<4;i++)path.lineTo(pts[i].x,pts[i].y)
    path.closePath()
  }
  c.globalAlpha=.55
  const palette=['#ef8052','#00b48b','#ac4ada','#8795a5']
  for(const [i,path] of paths){c.fillStyle=i<0?palette[-1-i]:serviceColor(i);c.fill(path)}
  c.restore()
  const p=props.point&&screen([props.point.lon,props.point.lat])
  if(p){c.beginPath();c.arc(p.x,p.y,6,0,2*Math.PI);c.fillStyle='#ffeb54';c.fill();c.lineWidth=2;c.strokeStyle='#122435';c.stroke()}
}
watch(()=>props.layer,prepare,{immediate:true})
onMounted(()=>{timer=setInterval(draw,85);draw()})
onBeforeUnmount(()=>clearInterval(timer))
</script>
<template><Teleport :to="stage"><canvas ref="canvas" class="region-mask"/></Teleport></template>
<style scoped>.region-mask{position:absolute;inset:0;width:100%;height:100%;z-index:5;pointer-events:none}</style>
