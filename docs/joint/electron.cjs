// npm run build && node docs/joint/electron.cjs
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict')
const root=path.resolve(__dirname,'../..')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function start() {
  process.chdir(root)
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'joint-ui-'))
  const {createServer}=await import('vite'), {default:cfg}=await import('../../electron.vite.config.mjs')
  const server=await createServer({...cfg.renderer,configFile:false,cacheDir:path.join(dir,'vite'),
    server:{host:'127.0.0.1',port:0,watch:null,hmr:false,fs:{allow:[root,dir]}},
    optimizeDeps:{entries:['index.html','perf.html'],include:['acorn','exceljs','vue','saxes','pinia']}})
  await server.listen()
  try {
    const env={...process.env,SATSIM_DATA_DIR:path.join(dir,'data'),ELECTRON_RENDERER_URL:server.resolvedUrls.local[0]}
    const child=require('child_process').spawn(require('electron'),[__filename,'--user-data-dir='+dir],{cwd:root,env,windowsHide:true,stdio:'inherit'})
    process.exitCode=await new Promise(r=>child.on('exit',r))
  } finally {await server.close()}
}
async function run() {
  const {app,BrowserWindow,dialog}=require('electron')
  app.setAppPath(root)
  app.setName('satellite-sim-platform')
  const output=path.join(__dirname,process.env.JOINT_EXCHANGE_TEST?'exchange/screens':'screens')
  fs.mkdirSync(output,{recursive:true})
  let main
  const errors=[]
  app.on('browser-window-created',(_,w)=>{
    w.setPosition(-3000,0)
    w.webContents.setBackgroundThrottling(false)
    w.webContents.on('console-message',(_,level,msg)=>{
      if (level>=3 || /Vue warn/.test(msg)) { errors.push(msg.slice(0,500)); console.error(msg.slice(0,500)) }
    })
    if (!main) {
      main=w
      w.setContentSize(1366,768)
      w.webContents.once('did-finish-load',()=>w.loadURL(process.env.ELECTRON_RENDERER_URL+'?harness=w11'))
    }
  })
  dialog.showSaveDialog=async (...args)=>({filePath:path.join(output,path.basename(args.at(-1).defaultPath))})
  require(path.join(root,'out/main/main.js'))
  const js=code=>main.webContents.executeJavaScript('(async()=>{const h=window.__g3dHarness,j=h?.joint,q=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)];'+code+'})()')
  async function until(test) {
    for(let n=0;n<145;n++) {
      try {if(main && await js('return !!('+test+')')) return} catch{}
      await sleep(180)
    }
    throw Error(test+' timeout')
  }
  async function shot(file) {
    await sleep(600)
    const image=(await main.webContents.capturePage()).resize({width:main.getContentSize()[0]})
    fs.writeFileSync(path.join(output,file+'.png'),image.toPNG())
    console.log('shot',file,image.getSize())
  }
  try {
    await until('!!h && location.search.includes("harness")')
    console.log('ready',await js('return (await window.api.activation.status()).state'))
    await until('(await window.api.activation.status()).active')
    await js("h.shellUi.side='satcov'; h.seek(Date.UTC(2026,7,18,12))")
    await until('q(".joint-switch")')
    const tle=fs.readFileSync(path.join(__dirname,'orbits/ISS-3le.3le'),'utf8')
    const preview=await js(`const r=await window.api.omm.importPreview([{name:'ISS.3le',bytes:new TextEncoder().encode(${JSON.stringify(tle)})}]);const p=r.previews?.[0];if(!p?.ok)return r;const x=await window.api.omm.importCommit([{token:p.token,name:'ISS',binds:[]}]);h.afterImport(x);return x`)
    console.log('import',preview)
    assert.ok(preview.groups)
    await js(`for(const [name,lon] of [['GEO-A',100],['GEO-B',-140],['GEO-C',-20]]) h.grd.addSatellite({name,lon,lat:0,altKm:35786});q('.joint-switch button:last-child').click()`)
    await until('!j.loading && j.catalog.rows.some(x=>x.imported && x.noradId==25544)')
    console.log(await js('return [j.catalog.rows.length,j.resources.filter(r=>r.relayName.startsWith("GEO-")).map(r=>r.id)]'))
    await js(`for (const [i,term] of ['GEO-','25544'].entries()){const f=all('.jp input[type=search]')[i]; f.value=term;f.dispatchEvent(new Event('input',{bubbles:true}))}`)
    await until('all(".jp")[0].querySelectorAll("label").length>=3')
    await js(`for(const el of all('.jp label')) if(/^GEO-[ABC]$|ISS/.test(el.querySelector("b").innerText)) {el.click(); await Promise.resolve()}`)
    assert.equal(await js("return j.plan.resourceIds.length"),3)
    await js(`j.setRange('day');q('.joint-settings .run').click()`)
    await until('j.result || j.error')
    console.log(await js('return [j.result?.counts,j.result?.users[0]?.stats,j.error,j.stale,JSON.parse(JSON.stringify(j.plan))]'))
    await shot('joint-1366')
    await require(process.env.JOINT_EXCHANGE_TEST?'./exchange/ui.cjs':'./steps.cjs')({js,until,shot,main,output,BrowserWindow})
    assert.deepEqual(errors,[])
    console.log('PASS Electron')
    app.exit(0)
  } catch(e) {
    console.error(e)
    if(main) {console.error(await js('return document.body.innerText.slice(-800)').catch(()=>''));await shot('failure')}
    app.exit(1)
  }
}
;(process.versions.electron?run():start()).catch(e=>{console.error(e);process.exit(1)})
