// node docs/research/coverage-batch-ui.cjs
// 独立、临时 userData。加载正式预载脚本、Vue 组件和导出 IPC；替换选目录对话框与 GRD 存储。
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '../..')
const parent = !process.versions.electron
const dir = parent ? fs.mkdtempSync(path.join(os.tmpdir(), 'sat-coverage-batch-')) : process.env.BATCH_DIR

async function run() {
  const [{ createServer }, { default: vue }] = await Promise.all([import('vite'), import('@vitejs/plugin-vue')])
  const server = await createServer({
    root, appType: 'custom', configFile: false, plugins: [vue()], cacheDir: path.join(dir, 'vite'),
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
    resolve: { alias: { '@core': path.join(root, 'packages/core') } },
    optimizeDeps: { entries: ['docs/research/coverage-batch-fixture.mjs'], include: ['vue'] },
    define: { __BMNG_MAX_Z__: 6 }
  })
  server.middlewares.use((req, res, next) => {
    if (req.url !== '/__batch') return next()
    res.setHeader('Content-Type', 'text/html;charset=UTF-8')
    res.end(`<!doctype html><html data-skin="studio" data-theme="light"><head><meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws://127.0.0.1:*"></head><body><div id="app"></div><script type="module" src="/docs/research/coverage-batch-fixture.mjs"></script></body></html>`)
  })
  await server.listen()
  try {
    const child = require('node:child_process').spawn(require('electron'), [__filename, '--user-data-dir=' + dir], {
      cwd: root, stdio: 'inherit', windowsHide: true, env: { ...process.env, BATCH_DIR: dir, BATCH_URL: server.resolvedUrls.local[0] + '__batch' }
    })
    const code = await new Promise((resolve, reject) => { child.on('exit', resolve); child.on('error', reject) })
    assert.equal(code, 0)
    const archive = fs.readdirSync(dir).find(s => s.endsWith('.zip'))
    const entries = require('fflate').unzipSync(fs.readFileSync(path.join(dir, archive)))
    const gxt = fs.readdirSync(dir).filter(s => s.endsWith('.gxt'))
    assert.equal(Object.keys(entries).length, 2)
    assert.equal(gxt.length, 3)
    globalThis.DOMParser = require('@xmldom/xmldom').DOMParser
    const { parseKmlBeams } = await import('../../src/viz/kml/parse.js')
    const { parseGxt } = await import('../../src/viz/gxt/parse.js')
    const kmlBeams = Object.values(entries).flatMap(buf => parseKmlBeams(Buffer.from(buf).toString()).beams)
    assert.equal(kmlBeams.length, 5)
    for (const n of gxt) assert.equal(parseGxt(fs.readFileSync(path.join(dir, n), 'ascii')).bore.length, 1)
    console.log('PASS · 2 KML in ZIP / 5 beams, 3 GXT / 3 beams')
  } finally { await server.close() }
}

async function show() {
  const { app, ipcMain, BrowserWindow } = require('electron')
  app.setPath('userData', dir)
  const { registerCoverageBatch } = require('../../electron/services/coverageBatch')
  const data = new Map()
  ipcMain.handle('coverageGrd:save', (_e, file, text) => { data.set(file, text); return { file } })
  ipcMain.handle('coverageGrd:raw', (_e, file) => ({ text: data.get(file) }))
  registerCoverageBatch(ipcMain, { BrowserWindow, dialog: { showOpenDialog: async () => ({ filePaths: [dir] }) } })
  await app.whenReady()
  const w = new BrowserWindow({ width: 780, height: 635, show: false, useContentSize: true, webPreferences: {
    backgroundThrottling: false, contextIsolation: true, preload: path.join(root, 'electron/preload.js')
  } })
  w.webContents.on('console-message', (_e, level, msg) => { if (level > 1) console.log(msg) })
  const exec = js => w.webContents.executeJavaScript(js)
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  async function until(expr) {
    for (let i = 0; i < 250; i++) {
      if (await exec(expr)) return
      await wait(60)
    }
    throw new Error(expr + '\n' + (await exec('document.body.innerText')))
  }
  async function capture(name) {
    await exec("document.getAnimations().forEach(a => a.finish())")
    await w.capturePage()
    await wait(300)
    const rect = await exec("document.querySelector('.adlg').getBoundingClientRect().toJSON()")
    const area = { x: Math.floor(rect.x - 12), y: Math.floor(rect.y - 12), width: Math.ceil(rect.width) + 24, height: Math.ceil(rect.height) + 24 }
    const buf = (await w.capturePage(area, { stayHidden: true, stayAwake: true })).toPNG()
    assert.ok(buf.length > 1000)
    fs.writeFileSync(path.join(__dirname, name + '.png'), buf)
  }
  await w.loadURL(process.env.BATCH_URL)
  await until("!!window.fixture && !!document.querySelector('.batch')")
  await exec("document.querySelectorAll('.check input')[1].click()")
  await capture('coverage-batch-kml')
  await exec("document.querySelector('.adlg .primary').click()")
  await until("!!document.querySelector('.adlg-ft-l .btn')")
  console.log(await exec("document.querySelector('.summary').innerText"))
  assert.ok(await exec('fixture.unchanged()'))
  await exec("document.querySelector('.adlg .winx').click()")
  await until("!document.querySelector('.batch')")
  await exec("fixture.reopen()")
  await until("!!document.querySelector('.batch')")
  await exec("fixture.set(0, 'manual')")
  await until("!!document.querySelector('.list input')")
  await exec("document.querySelector('.list input').click(); fixture.set(5,'true')")
  await capture('coverage-batch-gxt')
  await exec("document.querySelector('.adlg .primary').click()")
  await until("!!document.querySelector('.adlg-ft-l .btn')")
  console.log(await exec("document.querySelector('.summary').innerText"))
  assert.ok(await exec('fixture.unchanged()'))
  if (process.argv.includes('--bench') || process.env.BATCH_BENCH) {
    for (const size of [1, 10, 100]) {
      const mem = () => app.getAppMetrics().filter(x => x.type === 'Tab').reduce((n, x) => n + x.memory.workingSetSize, 0) / 1024
      const start = mem()
      let peak = start
      const timer = setInterval(() => { peak = Math.max(peak, mem()) }, 15)
      const result = await exec('fixture.bench(' + size + ')')
      clearInterval(timer)
      assert.equal(result.files, 1)
      assert.equal(result.errors, 0)
      console.log({ size, ...result, initialMiB: start, maxMiB: Math.max(peak, mem()) })
    }
  }
  w.destroy()
}

if (parent) {
  if (process.argv.includes('--bench')) process.env.BATCH_BENCH = '1'
  run().finally(() => {
    if (path.dirname(dir) === os.tmpdir() && path.basename(dir).startsWith('sat-coverage-batch-')) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
    }
  }).catch(err => { console.error(err); process.exitCode = 1 })
}
else show().then(() => require('electron').app.quit(), err => { console.error(err); require('electron').app.exit(1) })
