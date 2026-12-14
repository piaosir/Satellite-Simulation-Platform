// Node entrypoint and isolated Electron child for coverage component acceptance.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join, basename } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)

export async function runUi(input, test, { width = 1500, height = 850 } = {}) {
  if (!process.versions.electron) {
    const folder = mkdtempSync(join(tmpdir(),'satsim-coverage-ui-'))
    try {
      const { build } = await import('vite')
      const { default:vue } = await import('@vitejs/plugin-vue')
      await build({
        configFile:false, plugins:[vue()], base:'./', logLevel:'error',
        resolve:{alias:{ '@':resolve('src'), '@core':resolve('packages/core') }},
        define:{ __BMNG_MAX_Z__: '6' }, worker:{ format:'es' },
        build:{ outDir:folder, emptyOutDir:false, minify:false, cssCodeSplit:false,
          rollupOptions:{ input:resolve(input), output:{entryFileNames:'entry.js',assetFileNames:'[name][extname]'} } }
      })
      writeFileSync(join(folder,'index.html'), `<!doctype html><html lang="zh" data-theme="light" data-skin="studio"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="script-src 'self'; worker-src 'self' blob:"><link rel="stylesheet" href="style.css"><body><div id="app"></div><script type="module" src="entry.js"></script></body></html>`)
      const env = { ...process.env, SATSIM_ACCEPT_DIR:folder }
      delete env.ELECTRON_RUN_AS_NODE
      const child = spawnSync(require('electron'), [resolve(process.argv[1]), '--user-data-dir=' + folder], {
        env, stdio:'inherit', windowsHide:true, timeout:150000
      })
      if (child.error) throw child.error
      assert.equal(child.status,0,'Electron acceptance')
    } finally {
      if (folder.startsWith(join(tmpdir(),'satsim-coverage-ui-'))) rmSync(folder,{recursive:true,force:true,maxRetries:4})
    }
    return
  }
  const { app, BrowserWindow } = require('electron')
  const wait = ms => new Promise(r => setTimeout(r,ms))
  app.setPath('userData',process.env.SATSIM_ACCEPT_DIR)
  // Electron's ESM bootstrap waits for top-level await before emitting ready.
  app.whenReady().then(async () => {
  const win = new BrowserWindow({ width,height,useContentSize:true,show:false,webPreferences:{ backgroundThrottling:false,offscreen:true } })
  const wc = win.webContents, errors = []
  wc.on('console-message',(_,level,msg) => {
    if (level >= 2) console.log(msg)
    if (level >= 3) errors.push(msg)
  })
  try {
    await win.loadFile(join(process.env.SATSIM_ACCEPT_DIR,'index.html'))
    const js = source => wc.executeJavaScript(source,true)
    async function until(source,timeoutMs=8000) {
      const deadline=Date.now()+timeoutMs
      while (Date.now()<deadline) {
        if (await js('Boolean(' + source + ')')) return
        await wait(60)
      }
      throw new Error('Timeout: '+source+'\n'+await js('document.body.innerText.slice(0,800)'))
    }
    async function shot(file) {
      await wait(180)
      const image = await wc.capturePage()
      assert.ok(!image.isEmpty())
      const dir=resolve('docs/research/coverage-screens')
      mkdirSync(dir,{recursive:true})
      writeFileSync(join(dir,basename(file)+'.png'),image.toPNG())
    }
    function mouse(type,x,y,down=false) {
      wc.sendInputEvent({type,x:Math.round(x),y:Math.round(y),button:'left',clickCount:1,modifiers:down||type==='mouseDown'?['leftButtonDown']:[]})
    }
    await test({js,wait,until,shot,win,mouse})
    assert.deepEqual(errors,[])
    console.log(input+' OK')
    win.destroy(); app.exit(0)
  } catch (e) {
    console.error(e); win.destroy(); app.exit(1)
  }
  }).catch(e=>{console.error(e);app.exit(1)})
}
