import assert from 'node:assert/strict'
import { usePerfTable } from '../../../src/viz/grd/usePerfTable.js'
import { sheetToRecords } from '../../../src/shared/gridXlsx.js'
import { fillStationGeo, manualGeoValue } from '../../../src/shared/lbDefaultSite.js'
import { stateInKm, stationPasteRows } from '../../../src/shared/altitudeUnits.js'
import { toMiniParams } from '../../../src/shared/lbMiniExport.js'
import * as geo from '../../../src/linkbudget/params.js'
import * as ngso from '../../../src/ngso/ngsoParams.js'
import { readFileSync } from 'node:fs'

const p = usePerfTable()
p.setActiveKey('test|A')
for (const [label,h] of [['高度(m)',586],['高度（米）',586],['altM',586],['高度 (km)',.586],['高度（千米）',.586],['高度[m]',586]]) {
  const grid = [['国家','城市','代号','时间',label,'经度','纬度'],['','怀来','','',h,'115.51','40.4']]
  const text = grid.map(r=>r.join('\t')).join('\n')
  p.clearStations()
  assert.equal(p.pasteBlock(null,'country',text),1,label)
  assert.equal(p.addStationsBulk(text),1)
  for (const s of p.stations.value) assert.deepEqual([s.country,s.city,s.desig,s.altM,s.lon,s.lat],['','怀来','',586,115.51,40.4])
  const cols = ['country','city','desig','tMs','altM','lon','lat'].map((key,i)=>({key,label:i===4?'高度':grid[0][i],unit:i===4?'km':''}))
  const rec = sheetToRecords({rows:grid},cols).records[0]
  assert.equal(+rec.altM,.586)
}
p.clearStations()
assert.equal(p.addStationsBulk('\t北京\t\t\t-0.006\t116\t40\n\t城\t\t\t1.2\t88\t\n\t\t\t\t-30\t100\t91'),1)
assert.equal(p.stations.value[0].altM,-6)
assert.equal(p.stations.value[0].city,'北京')
assert.equal(p.addStationsBulk('城市,纬度,高度(m),经度\n"城,市",0,0,0'),1)
assert.deepEqual([p.stations.value[1].city,p.stations.value[1].altM],['城,市',0])
p.pasteBlock(p.stations.value[0].id,'country','\t新站\t\t\t0.3\t60\t')
assert.deepEqual([p.stations.value[0].lat,p.stations.value[0].lon],[null,60])
p.updateStation(p.stations.value[0].id,{lat:'-91',lon:'361'})
assert.deepEqual([p.stations.value[0].lat,p.stations.value[0].lon],[null,null])
p.pasteBlock(p.stations.value[0].id,'country','经度,纬度\n130,0')
assert.deepEqual([p.stations.value[0].lon,p.stations.value[0].lat],[130,0])
p.pasteBlock(p.stations.value[0].id,'country','\t地面站\t\t120\t\n\t城市\t\t100\t91')
assert.deepEqual(p.stations.value.slice(0,2).map(s=>[s.lon,s.lat]),[[120,null],[100,null]])
assert.deepEqual(stationPasteRows([['altM','高度(km)'],['-6','0.3']]),[['-0.006','0.3']])

for (const [mod,path] of [[geo,'linkbudget/LinkBudgetApp'],[ngso,'ngso/NgsoLinkBudgetApp']]) {
  const legacy={rows:[{altitude:'586',rxAltitude:'47'}]}
  const source=readFileSync(new URL('../../../src/'+path+'.vue',import.meta.url),'utf8')
  const adapter=source.slice(source.indexOf('function toMiniItems(')).split('\n}')[0]
  const convert=Function('p','stateInKm',adapter.slice(adapter.indexOf('const st = '),adapter.indexOf('\n',adapter.indexOf('const st = ')))+'\nreturn st')
  for (const input of [legacy,stateInKm(legacy)]) {
    const row=convert({state:input},stateInKm).rows[0]
    const lp=toMiniParams(mod,{txStation:row,rxStation:row}).linkParams
    assert.deepEqual([lp.altitude,lp.rxAltitude],[586,47])
  }
  assert.equal(legacy.rows[0].altitude,'586')
}
const queue=[]
const row={longitude:116,latitude:40,altitude:'10',_siteAltitude:'10',rainRate:'0'}
const fill=()=>fillStationGeo({linkBudget:{geoFill:()=>new Promise(done=>queue.push(done))}},row,'longitude','latitude','rainRate','altitude')
const a=fill()
assert.equal(row.altitude,'')
const b=fill()
queue[0]({altitude:10})
await a
assert.equal(row.altitude,'')
queue[1]({altitude:.047911})
await b
assert.deepEqual([row.altitude,row.rainRate],['0.047911','0'])
manualGeoValue(row,'altitude')
row.longitude=120
await fill()
assert.equal(row.altitude,'0.047911')
console.log('站点定位粘贴、追加、表头、历史分享、异步回填写入测试通过')
