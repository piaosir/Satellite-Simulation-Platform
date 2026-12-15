// npm run build 后在项目根运行 node_modules/.bin/electron docs/research/sun-outage-acceptance/electron.cjs
// 独立临时用户目录、真实 BrowserWindow、产品 preload/renderer/IPC/worker。保存对话框定向临时目录。
const { app, BrowserWindow, dialog } = require('electron')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '../../..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sun-electron-'))
console.log('temp', tmp, 'electron', process.versions.electron)
app.setPath('userData', tmp)
process.env.SATSIM_DATA_DIR = tmp
process.env.SATSIM_SWPC_OFFLINE = '1'
process.env.SATSIM_SWPC_BUNDLE_DIR = path.join(root, 'resources/space-weather')
const wait = n => new Promise(resolve => setTimeout(resolve, n))
const output = ext => path.join(tmp, 'out.' + ext)
dialog.showSaveDialog = async (_, opts) => ({ canceled: false, filePath: output(opts.filters[0].extensions[0]) })
const median = a => a.sort((x, y) => x-y)[a.length >> 1]
async function run() {
  const { register } = require('../../../electron/ipc/register')
  const core = require('../../../packages/core')
  const report = require('../../../electron/services/report')
  const storage = require('../../../electron/services/storage')
  register({ core: () => core, storage, report, coverage: {}, coverageGrd: {}, coverageGxt: {},
    activation: { current: () => ({ active: true }) }, share: {}, grd: {}, perfWin: {}, freqPlan: {}, weather: {}, gfs: {}, updater: {} })
  const win = new BrowserWindow({ width: 1680, height: 960, show: false,
    webPreferences: { preload: path.resolve(root, 'out/preload/preload.js'), sandbox: false,
      contextIsolation: true, backgroundThrottling: false } })
  const wc = win.webContents
  wc.on('console-message', (_, level, message) => { if (level >= 3) console.log('renderer', message.slice(0, 650)) })
  const js = (fn, ...args) => wc.executeJavaScript('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')')
  async function until(fn, timeout = 15000) {
    const start = Date.now()
    while (!(await fn())) {
      if (Date.now() - start > timeout) throw Error('timeout ' + fn.toString() + ' ' + await js(() => document.body.innerText.slice(-650)))
      await wait(40)
    }
  }
  const page = path.join(root, 'out/renderer/suntool.html')
  await win.loadFile(page)
  await until(() => js(() => !!document.querySelector('.lbr-big.primary')))
  await wait(400)
  const times = []
  const size = Number(process.argv.find(x => x.startsWith('--size='))?.slice(7))
  for (const n of size ? [size] : [1, 8, 68, 100, 500]) {
    // 先经原有配置迁移入口恢复不同规模的站表，计时从点击计算到 Vue 结果提交。
    await js(count => {
      localStorage.setItem('sun/last', JSON.stringify({
        sat: { name: 'GSO', slotLon: '110.5', source: 'slot' }, year: '2025', seasons: ['vernal','autumnal'],
        criterion: { mode: 'degradation', degDb: '1' },
        stations: Array.from({ length: count }, (_, i) => ({ stationName: 'Station-' + i,
          latitude: String(18 + i * 19 % 34 + i / 100), longitude: String(85 + i * 13 % 45),
          diameter: '2.4', frequency: '12.5', band: 'Ku', sysTemp: '150', feederLossDb: '0' }))
      }))
    }, n)
    await win.loadFile(page)
    await until(() => js(count => document.querySelectorAll('.lb-result .rain-sel option').length === count &&
      document.querySelector('input[inputmode=numeric]')?.value === '2025', n))
    await wait(200)
    const timing = await js(async count => {
      const year = document.querySelector('input[inputmode=numeric]')
      year.value = '2026'
      year.dispatchEvent(new Event('input', { bubbles: true }))
      await Promise.resolve()
      const btn = document.querySelector('.lbr-big.primary')
      const run = () => new Promise((resolve, reject) => {
        const t = performance.now()
        const timer = setTimeout(() => { observer.disconnect(); reject(Error(document.body.innerText.slice(-500))) }, 20000)
        const observer = new MutationObserver(() => {
          if (btn.title.includes('Ctrl+Enter') && document.querySelectorAll('.so-sec .tbl tbody tr').length > 0) {
            clearTimeout(timer)
            observer.disconnect()
            resolve(performance.now() - t)
          }
        })
        observer.observe(btn, { attributes: true, attributeFilter: ['title'] })
        btn.click()
      })
      const first = await run(), e2e = [], ipc = []
      const rows = Array.from({ length: count }, (_, i) => ({ year: 2026, satLon: 110.5, lat: 18 + i * 19 % 34 + i / 100,
        lon: 85 + i * 13 % 45, diameter: 2.4, customFreq: 12.5, sysTemp: 150 }))
      for (let i = 0; i < 6; i++) {
        const elapsed = await run()
        const t0 = performance.now()
        const a = await window.api.sunOutage.computeBatch(rows)
        const dt = performance.now() - t0
        if (a.length !== count || a.some(z => z.vernal.error || z.autumnal.error)) throw Error('IPC result error')
        if (i) { e2e.push(elapsed); ipc.push(dt) }
      }
      return { first, e2e, ipc, dayRows: document.querySelectorAll('.so-sec .tbl tbody tr').length }
    }, n)
    const metric = { n, first: timing.first, ipc: median(timing.ipc), e2e: median(timing.e2e), dayRows: timing.dayRows }
    console.log(JSON.stringify(metric))
    times.push(metric)
    assert.equal(await js(() => document.querySelectorAll('.so-sec').length), 2)
    if (n === 8) {
      fs.writeFileSync(output('png'), (await wc.capturePage()).toPNG())
      for (const [label, ext] of [['Excel','xlsx'], ['Word','docx'], ['ICS','ics']]) {
        await js(name => [...document.querySelectorAll('button.lbr-big')].find(b => b.textContent.trim() === name).click(), label)
        await until(() => fs.existsSync(output(ext)))
      }
      const workbook = new (require('exceljs').Workbook)()
      await workbook.xlsx.readFile(output('xlsx'))
      assert.equal(workbook.worksheets.length, 2)
      const doc = await require('jszip').loadAsync(fs.readFileSync(output('docx')))
      const text = await doc.file('word/document.xml').async('string')
      assert.ok(text.includes('Station-7') && text.includes('2026'))
      const events = fs.readFileSync(output('ics'), 'utf8').split('BEGIN:VEVENT').length - 1
      assert.ok(events > 60)
      console.log('xlsx rows', workbook.worksheets.map(s => s.rowCount), 'docx xml', text.length, 'ICS events', events)
    }
    if (n === 500) {
      const canceled = await js(async () => {
        const button = document.querySelector('.lbr-big.primary')
        button.click()
        await Promise.resolve()
        const busy = button.title
        const input = document.querySelector('input[inputmode=numeric]')
        input.value = '2027'
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await new Promise(r => setTimeout(r, 200))
        return [busy, button.title, document.querySelector('.so-loc')?.disabled]
      })
      console.log('input change during batch', canceled)
      assert.ok(canceled[1].includes('Ctrl+Enter') && canceled[2] !== false)
    }
  }
  if (!size) {
    const check = await js(async () => {
      const { sunOutage, omm } = window.api
      const orbit = { type: 'omm', noradId: '44067', epoch: '2026-09-16T07:28:42.354912',
        meanMotion: 1.00269682, ecc: 0.00142053, incl: 0.0493, raan: 315.955, argp: 106.5058,
        ma: 175.4334, bstar: 0, mdot: -0.0000034, mddot: 0 }
      const p = { lat: 39.9042, lon: 116.4074, diameter: 2.4, customFreq: 12.5, sysTemp: 150, year: 2026,
        seasons: ['autumnal'], f107: 120, orbit }
      const peak = async spec => {
        const [r] = await sunOutage.computeBatch([{ ...p, orbit: spec }])
        return r.autumnal.dailyResults.find(x => x.date === '2026-10-09').peakMs
      }
      const before = await peak(orbit)
      const L = ['stk.v.12.0', 'BEGIN Ephemeris', 'ScenarioEpoch 9 Oct 2026 00:00:00.000',
        'CoordinateSystem Fixed', 'DistanceUnit Kilometers', 'InterpolationMethod Lagrange',
        'InterpolationSamplesM1 5', 'CentralBody Earth', 'EphemerisTimePosVel']
      const ang = 130.5 * Math.PI / 180
      for (let t = 0; t <= 86400; t += 600) L.push([t, 42164.17 * Math.cos(ang), 42164.17 * Math.sin(ang), 0, 0, 0, 0].join(' '))
      L.push('END Ephemeris', '')
      const preview = await omm.importPreview([{ name: 'test.e', text: L.join('\n') }])
      const group = await omm.importCommit([{ token: preview.previews[0].token, name: 'test' }])
      const groupId = group.groupIds[0]
      const key = (await omm.ephemTable(groupId)).sats[0].key
      const ref = await peak({ type: 'ephem', ref: { groupId, key } })
      const target = { noradId: '44067', name: 'ZHONGXING-6C' }
      await sunOutage.computeBatch([p], { batchId: 'old', first: true })
      await omm.ephemRebind(groupId, key, target)
      let invalidated = false
      try { await sunOutage.computeBatch([p], { batchId: 'old', last: true }) }
      catch (e) { invalidated = e.message.includes('星历已更新') }
      const bound = await peak(orbit)
      await omm.ephemRebind(groupId, key, null)
      const unbound = await peak(orbit)
      await omm.customRemove(groupId)
      return { before, ref, bound, unbound, invalidated }
    })
    console.log('real IPC', JSON.stringify(check))
    assert.equal(check.bound, check.ref)
    assert.equal(check.before, check.unbound)
    assert.ok(check.invalidated && Math.abs(check.bound - check.before) > 150000)
  }
  fs.writeFileSync(output('json'), JSON.stringify(times))
  win.destroy()
}
app.whenReady().then(run).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
