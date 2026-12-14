import {runUi} from './coverage-ui.mjs'
import {writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
await runUi('docs/research/coverage-region-bench.js',async({js,win,until})=>{
  const {app}=require('electron')
  const rows=[]
  for(const n of [1,10,100]){
    const pid=win.webContents.getOSProcessId()
    const rss=()=>app.getAppMetrics().find(p=>p.pid===pid)?.memory.workingSetSize/1024
    let peak=rss()
    const timer=setInterval(()=>{peak=Math.max(peak,rss())},30)
    const row=await js('benchmark('+n+')')
    clearInterval(timer)
    rows.push({...row,peakWorkingSetMiB:+Math.max(peak,rss()).toFixed(1)})
    console.log(rows.at(-1))
  }
  writeFileSync('docs/research/coverage-region-results.json',JSON.stringify(rows,null,2)+'\n')
})
