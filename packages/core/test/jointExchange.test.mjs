import assert from 'node:assert/strict'
import fs from 'node:fs'
import { readInt, writeInt, timeMs, parseB, intFiles } from '../../../src/viz/joint/exchangeTime.js'
import { readCssm, writeOccultations, fullOccultations } from '../../../src/viz/joint/exchangeXml.js'
import { csv, csvRows, xlsx, xlsxSheets, mapRows, autoMap, template } from '../../../src/viz/joint/exchangeTable.js'
import { writeSnapshot, readSnapshot, missingRefs, comparisons, groupMappings, mappedWindows } from '../../../src/viz/joint/exchange.js'
import { reportTables, summaryPdf } from '../../../src/viz/joint/exchangeReport.js'
import { runAnalysis, defaults } from '../../../src/viz/joint/run.js'
import sat from '../../../src/viz/constellation/satellite.js'
import { geodeticToEcef } from '../../../src/viz/wgs84.js'

const dir=new URL('../../../docs/joint/exchange/',import.meta.url)
const read=name=>fs.readFileSync(new URL(name,dir),'utf8')
const save=(name,data)=>fs.writeFileSync(new URL(name,dir),data)
const t=Date.UTC(2026,7,18,23,59,57)
const w={startMs:t,endMs:t+73155}
const match=r=>assert.deepEqual([r.startMs,r.endMs],[w.startMs,w.endMs])
const reference=read('reference.int')
match(readInt(reference)[0])
// AGI "Target or Object Data String" example, first record.
const example='stk.v.8.0\nBEGIN IntervalList\nDATEUNITABRV UTCG\nBEGIN Intervals\n"1 Jul 2006 12:03:00.00" "1 Jul 2006 12:25:00.00" Facility/Philadelphia\nEND Intervals\nEND IntervalList'
const agi=readInt(example)[0]
assert.equal(agi.startMs,Date.UTC(2006,6,1,12,3))
assert.equal(agi.endMs-agi.startMs,1320000)
assert.equal(agi.externalResource,'Facility/Philadelphia')
const agiSec=readInt('stk.v.4.2.1\nBEGIN IntervalList\nScenarioEpoch 1 Jul 2000 00:00:00.00\nBegin Intervals\n-2200.000000 -1600.000000\nEND Intervals\nEND IntervalList')
assert.equal(agiSec[0].startMs,Date.UTC(2000,6,1)-2200000)
match(readInt(writeInt([w]))[0])
const relative=writeInt([w],t-80000)
match(readInt(relative)[0])
const noEpoch=relative.replace(/ScenarioEpoch .+\r\n/,'')
assert.throws(()=>readInt(noEpoch),/ScenarioEpoch/)
match(readInt(noEpoch,t-80000)[0])
for (const bad of [reference.replace('UTCG','LCLG'),reference.replace('18 Aug','31 Feb'),reference.replace('END Intervals',''),reference.replace('stk.v.8.0','')]) assert.throws(()=>readInt(bad))
assert.throws(()=>parseB('2026-366T10:15:00Z'))
assert.throws(()=>timeMs('2026-08-18T23:59:57'))

const xml=read('schedule.xml')
const [act]=readCssm(xml).rows
match(act)
assert.deepEqual([act.externalUser,act.site,act.antenna,act.packageId,act.type],['ISS','Relay-A','AP-1','PKG-A','TELEMETRY'])
const options={organization:'TEST',user:'ISS',site:'A&B',antenna:'AP-1',generated:t}
const occ=writeOccultations([w],options)
const [earth]=readCssm(occ).rows
match(earth)
assert.equal(earth.site,'A&B')
assert.equal(earth.kind,'occultation')
const fwd=occ.replaceAll('occultation','fwdComms').replaceAll(' celestialBody="Earth" occType="CELESTIALBODY"','')
assert.equal(readCssm(fwd).rows[0].kind,'fwdComms')
assert.equal(readCssm(fwd.replaceAll('fwdComms','retComms')).rows[0].kind,'retComms')
for (const bad of [xml.replace('1.0.0','1.0.1'),xml.replace('serviceType','other'),xml.replace('endOfTrack','other'),
  '<!DOCTYPE x>'+xml,occ.replace('UTC','TAI'),occ.replace('occ2','occ1'),occ.replace('occultationEndEvent','other'),'<x/>',' '.repeat(8388609)]) assert.throws(()=>readCssm(bad))
assert.throws(()=>writeOccultations([w],{...options,site:''}))
assert.equal(fullOccultations({blocked:[{...w,startReason:'分析边界',endReason:'地球遮挡'}]}).length,0)

const csvInput=csvRows(read('reference.csv'))
match(mapRows(csvInput,autoMap(csvInput[0])).rows[0])
const ids=['0001','12345678901234567890','=1+2','+SUM(1)','-11','@ref','"中文",\n跨行','\'=z']
const idRows=[template(true).目标名单[0],...ids.map(id=>[id])]
const text=csv(idRows)
assert.ok(text.includes('"\'=1+2"'))
for (const table of [csvRows(text),(await xlsxSheets(await xlsx({targets:idRows})))[0].read()]) {
  assert.deepEqual(mapRows(table,autoMap(table[0]),true).rows.map(r=>r.externalUser),ids)
}
assert.throws(()=>csvRows('start,end\n"a,b'))
const wrong=csvRows('start,end\nx,y\n1,2')
assert.equal(mapRows(wrong,autoMap(wrong[0])).errors.length,2)
assert.throws(()=>mapRows(wrong,{start:0,end:0}))
assert.throws(()=>mapRows(wrong,{start:0}))
await assert.rejects(xlsxSheets(new Uint8Array([0x50,0x4b,0,0])))
await assert.rejects(xlsx({test:[['id'],[{formula:'1+2'}]]}),/公式/)
const formulaBook=new (await import('exceljs')).default.Workbook()
const formulaSheet=formulaBook.addWorksheet('test')
formulaSheet.addRows([['id'],[{formula:'1+2'}]])
const invalidSheet=(await xlsxSheets(await formulaBook.xlsx.writeBuffer()))[0]
assert.throws(()=>invalidSheet.read(),/公式/)
const names=[{id:'x1',name:'dup',noradId:12},{id:'x2',name:'dup',noradId:12}]
const lookup=groupMappings([{externalUser:'dup'},{externalUser:'12'},{externalUser:'x2'}],names,true)
assert.deepEqual(lookup.map(g=>g.userId),['','','x2'])
assert.equal(lookup[1].conflict,true)

// Physical export fixture. One real SGP4 trajectory and fixed WGS84 points.
const l1='1 25544U 98067A   26230.54791667  .00016717  00000-0  10270-3 0  9004'
const l2='2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391 56354'
const iss={id:'norad:25544',name:'ISS',source:'TLE',noradId:'25544',orbit:{l1,l2},entry:{rec:sat.twoline2satrec(l1,l2)}}
const points=[100,-140,-20,40,160,-80].map((lon,i)=>{
  const r=geodeticToEcef(lon,0,35786)
  return {id:'grdsat:GEO-'+String.fromCharCode(65+i),name:'定点星 '+lon+'°',source:'ECEF',orbit:{ecefKm:r},entry:{rec:{__fix:{r}}}}
})
const sim=(catalog,relays,hours)=>{
  const startMs=Date.UTC(2026,7,18,12)
  const plan={...defaults(),startMs,endMs:startMs+hours*3600000,resourceIds:relays.map(o=>o.id),targetIds:catalog.map(o=>o.id)}
  return runAnalysis({catalog,plan,version:'T12',resources:relays.map(relay=>({id:relay.id,relayId:relay.id,relayName:relay.name,source:relay.source,relay}))})
}
const s=await sim([iss],points.slice(0,3),24)
assert.equal(s.users[0].stats.ratio,1)
const groups=groupMappings([{...w,externalUser:iss.id,externalResource:points[0].id,service:'测控'}],s.users)
const ext=mappedWindows(groups,'reference.csv')
const [comparison]=comparisons(s,[...ext,...ext])
assert.equal(comparison.externalSec,73.155)
const json=writeSnapshot(s.plan,ext,s)
assert.equal(readSnapshot(json).snapshot.users[0].stats.ratio,1)
assert.equal(missingRefs(readSnapshot(json),[],[]).length,4)
assert.equal(missingRefs(readSnapshot(json),[iss],s.resources).length,0)
assert.throws(()=>readSnapshot(json.replace('"version":1','"version":2')))
assert.throws(()=>readSnapshot('{}'))
const files=intFiles(s)
assert.equal(new Set(files.map(f=>f.filename)).size,files.length)
assert.ok(files.every(f=>!/[\\/:*?"<>|]/.test(f.filename)))
const table=reportTables(s,ext)
const bytes=await xlsx(table), workbook=await xlsxSheets(bytes)
assert.ok(workbook.length>=11)
const refs=workbook.find(x=>x.name==='外部窗口').read()
match(mapRows(refs,autoMap(refs[0])).rows[0])
assert.equal(typeof refs[1].fields[5],'number')
assert.ok(refs[1].fields[3] instanceof Date)
const complete=fullOccultations(s.users[0].paths[0])
assert.ok(complete.length>0)
const cpif=writeOccultations(complete,{...options,site:'GEO-A'})
assert.equal(readCssm(cpif).rows.length,complete.length)
if (process.argv.includes('--examples')) {
  save('analysis.json',json)
  save('analysis.xlsx',bytes)
  save('occultation.xml',cpif)
  save('relative.int',relative)
  save('targets.xlsx',await xlsx({目标名单:[['用户星ID'],['25544']]}))
  save('reference.xlsx',await xlsx({外部窗口:table.外部窗口}))
  const pdf=await summaryPdf(await sim(points,[iss],3),fs.readFileSync(process.env.WINDIR+'/Fonts/simhei.ttf','base64'))
  save('summary.pdf',pdf)
}
console.log('PASS T12 STK, CSSM CPIF + Schedule, CSV, XLSX, JSON, report & mapping')

if (process.argv.includes('--stress')) {
  // Analytic geostationary ring at 501 distinct longitudes, scanned against
  // two GEO relays and the ISS. No windows or statistics are pre-filled.
  const catalog=Array.from({length:501},(_,i)=>{
    const lon=-179.997+i*360/501
    const r=geodeticToEcef(lon,0,35786)
    return {id:'ring-'+i,name:'Ring '+i,source:'ECEF',orbit:{ecefKm:r},entry:{rec:{__fix:{r}}}}
  })
  const start=performance.now()
  const result=await sim(catalog,[iss,points[0],points[1]],100/3600)
  assert.equal(result.users.length,501)
  const encoded=writeSnapshot(result.plan,[],result)
  const replay=readSnapshot(encoded).snapshot
  assert.deepEqual(replay.users.map(u=>u.stats),result.users.map(u=>u.stats))
  const tabs=reportTables(replay),csvTables=Object.values(tabs).map(csv)
  for (const [i,t] of Object.values(tabs).entries()) assert.equal(csvRows(csvTables[i]).length,t.length)
  const workbook=await xlsx(tabs)
  const sheets=await xlsxSheets(workbook)
  assert.equal(sheets.find(s=>s.name==='逐用户统计').read().length,502)
  assert.equal(sheets.find(s=>s.name==='逐中继统计').read().length,1504)
  console.log('T12 stress',JSON.stringify({node:process.version,platform:process.platform,counts:result.counts,
    samples:result.samples,json:encoded.length,xlsx:workbook.length,ms:Math.round(performance.now()-start),maxRSSKiB:process.resourceUsage().maxRSS}))
}
