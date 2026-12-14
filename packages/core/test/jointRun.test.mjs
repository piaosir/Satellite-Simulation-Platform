// 真实目录 SGP4、解析波束及带断档 TEME 序列，覆盖 T05 / T06 / T11。
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {createRequire} from 'node:module'
import {scanWindows} from '../../../src/viz/grd/satcovScan.js'
import sat from '../../../src/viz/constellation/satellite.js'
import {setOverlays} from '../../../src/viz/constellation/satPos.js'
import {tableFrom} from '../../../src/viz/constellation/ephemTable.js'
import {geodeticToEcef} from '../../../src/viz/wgs84.js'
import {buildRecord,materialize,freshModel} from '../../../src/viz/grd/gaussStk.js'
import {defaults,runAnalysis,inSnapshot,selection} from '../../../src/viz/joint/run.js'
import {cachedPositions,position,gridScale,evaluator} from '../../../src/viz/joint/physics.js'
import {readSnapshot,writeSnapshot} from '../../../src/viz/joint/exchange.js'
const {parseOMMCsv}=createRequire(import.meta.url)('../../../electron/services/customSats.js')
const startMs=Date.UTC(2026,7,18,12)
const plan={...defaults(),startMs,endMs:startMs+86400000,mode:'domain',selection:'pass',targetIds:['ISS'],resourceIds:['A']}
const [name,l1,l2]=readFileSync(new URL('../../../docs/joint/orbits/ISS-3le.3le',import.meta.url),'utf8').trim().split(/\r?\n/)
const user={id:'ISS',entry:{rec:sat.twoline2satrec(l1,l2)},name}
const resources=[100,-140,-20].map((lon,i)=>{
  const id='ABC'[i],relay={id,entry:{rec:{__fix:{r:geodeticToEcef(lon,0,35786)}}}}
  return {id,relayId:id,relay,relayName:id}
})
const rec=buildRecord({models:[freshModel({id:'m',drv:'bw',bw3:2})],beams:[{model:'m',az:0,el:0}]})
const beam=materialize(rec,{res:61}).sets[0]
const a={...resources[0],settings:{boreType:'azel',boreLock:false},meta:{satLon:100,satLat:0,satAlt:35786},pattern:{...beam,grid:beam},pol:'RSS',igrid:6}
assert.ok(gridScale({grid:{XS:-.01,XE:.01,YS:-.01,YE:.01,NX:21,NY:21}},1).domRadDeg>.8)
const run=(extra={},r=[a],catalog=[user])=>runAnalysis({plan:{...plan,...extra},resources:r,catalog})
const snapshot=await run()
const row=snapshot.users[0]
assert.ok(row.stats.coveredSec>0 && row.stats.coveredSec<86400)
const outside=row.gaps[0],inside=row.windows[0], midpoint=w=>(w.startMs+w.endMs)/2
const away={...a,id:'away',settings:{boreType:'azel',boreAz:45,boreLock:false}}
assert.equal(inSnapshot(user,[a],midpoint(outside),plan,cachedPositions()),false)
assert.equal(inSnapshot(user,[away,a],midpoint(inside),plan,cachedPositions()),true)
assert.equal((await run({resourceIds:['away']},[away])).users.length,0)
const rel=await run({mode:'relative',threshold:3}), abs=await run({mode:'absolute',threshold:rec.beams[0].g0-3})
assert.ok(rel.users[0].stats.coveredSec>0 && rel.users[0].stats.coveredSec<row.stats.coveredSec)
assert.ok(Math.abs(rel.users[0].stats.coveredSec-abs.users[0].stats.coveredSec)<.1)
assert.ok(readSnapshot(writeSnapshot(plan,[],snapshot)).snapshot.users.length===1)
assert.equal((await run({targetIds:[]})).users.length,0)
assert.equal(selection(['ISS','ISS','x','C'],[user,{id:'C',conflict:true}]).duplicate,1)
await assert.rejects(run({stepSec:0}),/最大采样间隔/)
const times=[0,40,60,100].map(t=>startMs+t*1000)
const table=tableFrom({t:times,p:times.flatMap(t=>Object.values(position(user.entry,t).pv.position)),sg:[0,0,1,1],sgA:[0,2],sgB:[1,3]})
const point={id:'ephem:1:k',entry:{eph:table}}
assert.ok(!position(point.entry,startMs-1) && !position(point.entry,times[1]+1) && !position(point.entry,times[3]+1))
const testTime=()=>midpoint(inside)
const lost={...a,settings:{boreType:'sat'},track:point}
assert.equal(evaluator(lost,user,plan,cachedPositions()).evalAt(testTime()).reason,'跟踪目标丢失')
assert.equal(evaluator({...lost,settings:{boreType:'att'},attitude:()=>({fallback:true})},user,plan,cachedPositions()).evalAt(testTime()).reason,'姿态跟踪目标丢失')
const track={...a,settings:{boreType:'sat'},track:point}
assert.ok(evaluator(track,point,plan,cachedPositions()).evalAt(times[0]).offDeg<.001)
const ref=position(user.entry,startMs+1000)
setOverlays(new Map([['25544',[table]]]))
assert.notDeepEqual(position(user.entry,startMs+1000).P,ref.P)
assert.equal(position(user.entry,times[1]+1)!=null,true)
const overlay=await run({mode:'geometry',selection:'pick',endMs:times[3]})
assert.deepEqual(overlay.users[0].paths[0].sourceEvents,times.slice(1,3))
setOverlays(null)
assert.deepEqual(position(user.entry,startMs+1000).P,ref.P)

let checks=0
const partial=await runAnalysis({plan:{...plan,mode:'geometry',resourceIds:['A','B','C']},resources,catalog:[user],cancelled:()=>++checks>=4})
assert.equal(partial.counts.partial,1)
assert.equal(partial.counts.uncomputed,1)
assert.equal(partial.users[0].paths.length,3)
const prefix=partial.users[0].paths[0].computedEndMs
assert.ok(startMs<prefix && prefix<plan.endMs)
assert.ok(partial.users[0].stats.unknownSec>0)
assert.equal(partial.users[0].stats.gapCount,0)
assert.ok(partial.users[0].paths.slice(1).every(p=>p.computedEndMs===startMs))
assert.match(evaluator({...a,pol:'P1/P2'},user,{...plan,mode:'absolute'},cachedPositions()).evalAt(testTime()).reason,/极化比/)
// 旧单天线表同样覆盖静止方向，视线事件不依赖波束角速度。
const legacy=scanWindows(t=>({d:[0,0,1],on:t<100000 || t>=160000,val:null}),0,86400000)
assert.equal(legacy.budgetHit,false)
assert.equal(legacy.windows.length,2)
assert.ok(Math.abs(legacy.windows[0].endMs-100000)<1)
assert.ok(Math.abs(legacy.windows[1].startMs-160000)<1)
assert.equal(legacy.windows[1].endMs,86400000)

const records=parseOMMCsv(gunzipSync(readFileSync(new URL('../../../resources/omm/csv_active.csv.gz',import.meta.url))).toString())
const many=records.slice(0,510).map(r=>({name:r.name,id:'norad:'+r.noradId,entry:{rec:sat.omm2satrec(r)}}))
assert.equal(many.length,510)
const epoch=Math.round((many[0].entry.rec.jdsatepoch-2440587.5)*86400000)
const batch={...defaults(),startMs:epoch,endMs:epoch+600000,resourceIds:['A','B','C'],targetIds:many.map(x=>x.id)}
let stop=false
const interrupted=await runAnalysis({plan:batch,catalog:many,resources,cancelled:()=>stop,progress:()=>{stop=true}})
assert.ok(interrupted.cancelled && interrupted.counts.uncomputed>0)
const result=await runAnalysis({plan:batch,catalog:many,resources})
assert.equal(result.counts.computed,510)
assert.equal(result.counts.uncomputed,0)
assert.equal(result.users.length,510)
assert.equal(result.users.flatMap(u=>u.paths).length,1530)
console.log('PASS T05/T06/T11',process.platform,process.version,result.counts,result.elapsedMs,'ms',result.samples,'samples',process.resourceUsage().maxRSS,'KiB')
