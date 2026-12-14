<script setup>
import {ref,computed,watch,onMounted,onBeforeUnmount} from 'vue'
import { histogram,tails,matchedWeight,baseWeight } from './statistics.js'
import { savePng } from './export.js'
import {useLanguage} from './language.js'
const t=useLanguage()
const props=defineProps({groups:Array,unit:String,threshold:Object,area:Boolean,title:String,denominator:String})
const basis=g=>baseWeight(g,props.denominator)
const emit=defineEmits(['threshold'])
const mode=ref('ccdf'), hidden=ref([]),canvas=ref(),zoom=ref(null),hover=ref(null),readout=ref('')
const colors=['#338de8','#e38b24','#00ac86','#ba71d5','#e45269','#79a339','#9580fa']
const lines=computed(()=>props.groups.map((g,i)=>({...g,color:colors[i%colors.length]})).filter(g=>g.d.count&&!hidden.value.includes(g.id)))
const names=computed(()=>({cdf:'CDF',ccdf:'CCDF',hist:t('直方图','Histogram'),area:props.area?t('门限面积','Threshold area'):t('门限站数','Station count')}))
const bins=computed(()=>lines.value.map(g=>histogram(g.d)))
const yUnit=computed(()=>mode.value==='area'?(props.area?'km²':t('站','sites')):'%')
let scale,ro,mo
function fmt(n){return Number.isFinite(n)?String(+n.toPrecision(5)):'—'}
function getY(g,v,i) {
  const {above,below}=tails(g.d,v)
  if(mode.value==='hist'){
    const a=bins.value[i]
    const h=a.find(([l,r],k)=>v>=l&&(v<r||(k===a.length-1&&v===r)))
    return 100*(h?.[2]||0)/basis(g)
  }
  if(mode.value==='area'){
    const t=props.threshold
    if(['in','out'].includes(t.mode)&&v>t.hi)return NaN
    return matchedWeight(g.d,{...t,lo:v})
  }
  return 100*(mode.value==='cdf'?below:above)/basis(g)
}
function draw(exporting=false) {
  const cv=canvas.value
  if(!cv)return
  const w=cv.clientWidth,h=cv.clientHeight
  if(w<120||h<80)return
  const ratio=exporting?4:Math.max(2,window.devicePixelRatio)
  cv.width=w*ratio;cv.height=h*ratio
  const c=cv.getContext('2d'),style=getComputedStyle(cv)
  c.scale(ratio,ratio); c.font='11px '+style.fontFamily
  c.fillStyle=style.getPropertyValue('--bg')||'#fff';c.fillRect(0,0,w,h)
  const series=lines.value
  scale=null
  if(!series.length)return read(null)
  let min=Math.min(...series.map(g=>g.d.min)), max=Math.max(...series.map(g=>g.d.max))
  if(max===min){min--;max++}
  if(zoom.value)[min,max]=zoom.value
  const top=exporting?40:20,bottom=h-30,left=67,right=w-22
  const ymax=mode.value==='area'?Math.max(...series.map(g=>g.d.weight)):
    mode.value==='hist'?Math.max(...bins.value.map((a,i)=>Math.max(...a.map(b=>100*b[2]/basis(series[i]))))):100
  const X=v=>left+(v-min)/(max-min)*(right-left), Y=v=>bottom-v/ymax*(bottom-top)
  const value=x=>min+(x-left)/(right-left)*(max-min)
  scale={left,right,min,max,value,top,bottom}
  function segment(x,y,u,v,color,dash=[]){
    c.strokeStyle=color;c.setLineDash(dash);c.beginPath();c.moveTo(x,y);c.lineTo(u,v);c.stroke()
  }
  c.fillStyle=style.color
  for(let j=0;j<=4;j++){
    const y=Y(j*ymax/4)
    segment(left,y,right,y,style.getPropertyValue('--border'))
    c.textAlign='right';c.fillText(fmt(j*ymax/4),left-6,y+4)
  }
  c.textAlign='center'
  const n=Math.max(2,Math.floor((right-left)/88))
  for(let j=0;j<=n;j++){
    const v=value(left+(right-left)*j/n)
    c.fillText(fmt(v),X(v),bottom+15)
  }
  c.fillText(props.unit,w/2,h-2)
  c.textAlign='left';c.fillText(names.value[mode.value]+' ('+yUnit.value+')',6,top-6)
  if(exporting){
    c.fillText(props.title,8,13)
    series.forEach((g,i)=>{c.fillStyle=g.color;c.fillText(g.name,left+125+i*(right-left-120)/series.length,top-6,(right-left-120)/series.length-6)})
  }
  c.save();c.beginPath();c.rect(left,top,right-left,bottom-top);c.clip()
  for(const [i,g] of series.entries()){
    c.lineWidth=1.65;c.strokeStyle=g.color;c.fillStyle=g.color;c.setLineDash([]);c.beginPath()
    if(mode.value==='hist'){
      for(const [a,b,mass] of bins.value[i]){
        const y=Y(mass/basis(g)*100)
        c.globalAlpha=0.4;c.fillRect(X(a),y,Math.max(2,X(b)-X(a)),bottom-y);c.globalAlpha=1
        c.rect(X(a),y,Math.max(2,X(b)-X(a)),bottom-y)
      }
    }else{
      // Query the actual empirical distribution, including its jumps, at pixel resolution.
      let prev
      for(let j=left;j<=right;j++){
        const y=Y(getY(g,value(j),i))
        if(!Number.isFinite(y))break
        if(j===left)c.moveTo(j,y)
        else {c.lineTo(j,prev);c.lineTo(j,y)}
        prev=y
      }
    }
    c.stroke()
  }
  c.lineWidth=1
  const threshold=props.threshold
  const levels=['in','out'].includes(threshold.mode)?[threshold.lo,threshold.hi]:[threshold.lo]
  for(const v of levels) segment(X(v),top,X(v),bottom,'#ec5c4b',[6,3])
  c.restore()
  if(!exporting)read(hover.value)
}
function read(p){
  readout.value=''
  hover.value=null
  if(!p||!scale||p.x<scale.left||p.x>scale.right||p.y<scale.top||p.y>scale.bottom)return
  const v=scale.value(p.x)
  hover.value=p
  readout.value=fmt(v)+' '+props.unit+' · '+lines.value.map((g,i)=>g.name+' '+fmt(getY(g,v,i))+' '+yUnit.value).join('  /  ')
}
function wheel(e) {
  if(!scale)return
  const {min,max,value}=scale,a=value(e.offsetX),k=e.deltaY>0?1.25:0.8
  if((max-min)*k>1e-9)zoom.value=[a+(min-a)*k,a+(max-a)*k]
}
function toggle(id){hidden.value=hidden.value.includes(id)?hidden.value.filter(x=>x!==id):[...hidden.value,id]}
async function png(){draw(true);await savePng(props.title,canvas.value);draw()}
watch(()=>props.groups.map(g=>g.id).join(','),()=>{zoom.value=null;hidden.value=[]})
watch([lines,mode,zoom,()=>[props.threshold.lo,props.threshold.hi,props.threshold.mode,props.unit,props.title,props.denominator]],()=>draw(),{flush:'post'})
onMounted(()=>{
  ro=new ResizeObserver(()=>draw());ro.observe(canvas.value)
  mo=new MutationObserver(()=>draw());mo.observe(document.documentElement,{attributes:true,attributeFilter:['class','data-theme','style']})
})
onBeforeUnmount(()=>{ro.disconnect();mo.disconnect()})
</script>
<template>
  <div class="analysis-row">
    <select v-model="mode"><option v-for="(n,k) in names" :key="k" :value="k">{{n}}</option></select>
    <button class="btn" @click="zoom=null">{{t('恢复缩放','Reset zoom')}}</button>
    <button class="btn" @click="png">PNG</button>
    <div class="legend stretch">
      <button v-for="(g,i) in groups" :key="g.id" :style="{borderLeftColor:colors[i%colors.length],opacity:hidden.includes(g.id)?0.4:1}" @click="toggle(g.id)">{{g.name}}</button>
    </div>
  </div>
  <div class="plot">
    <canvas ref="canvas" @wheel.prevent="wheel" @mousemove="e=>read({x:e.offsetX,y:e.offsetY})" @mouseleave="read(null)" @dblclick="zoom=null" @click="e=>scale&&emit('threshold',+scale.value(e.offsetX).toFixed(6))"/>
    <template v-if="hover">
      <i :style="{left:hover.x+'px',top:'20px',bottom:'30px',borderLeft:'1px dashed'}"/>
      <i :style="{top:hover.y+'px',left:'67px',right:'22px',borderTop:'1px dashed'}"/>
    </template>
  </div>
  <div class="reading" :title="readout">{{readout}}</div>
</template>
<style scoped>
.plot{position:relative}
.plot i{position:absolute;pointer-events:none}
canvas{width:100%;height:clamp(175px,26vh,310px);display:block;cursor:crosshair}
.legend{display:flex;overflow-x:auto;gap:6px}
.legend button{background:none;color:inherit;font:inherit;border:none;border-left:4px solid;white-space:nowrap;cursor:pointer}
.reading{height:19px;line-height:19px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
</style>
