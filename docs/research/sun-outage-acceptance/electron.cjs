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
    const freq = n === 8 ? 11.7 : 12.5
    await js((count, freq) => {
      localStorage.setItem('sun/tz', '480')
      localStorage.setItem('sun/last', JSON.stringify({
        sat: { name: 'GSO', slotLon: '110.5', source: 'slot' }, year: '2025', seasons: ['vernal','autumnal'],
        criterion: { mode: 'degradation', degDb: '1' }, altitudeUnit: 'km',
        stations: Array.from({ length: count }, (_, i) => ({ stationName: 'Station-' + i,
          latitude: String(18 + i * 19 % 34 + i / 100), longitude: String(85 + i * 13 % 45),
          diameter: '2.4', frequency: String(freq), band: 'Ku', altitude: '0.132',
          sysTemp: '150', feederLossDb: '0', beamwidthDeg: '1.5' }))
      }))
    }, n, freq)
    await win.loadFile(page)
    await until(() => js(count => document.querySelectorAll('.lb-result .rain-sel option').length === count &&
      document.querySelector('input[inputmode=numeric]')?.value === '2025', n))
    await wait(200)
    if (n === 8) {
      const grid = await js(() => ({
        oldControls: !!document.querySelector('.so-criterion, .so-threshold, .so-more'),
        units: [...document.querySelectorAll('.sg-hrow .sg-hcol')].map(th => th.querySelector('i')?.textContent.trim() || '')
      }))
      assert.deepEqual(grid, { oldControls: false, units: ['', '(°E)', '(°N)', '(km)', '', '(GHz)', '(m)'] })
    }
    const timing = await js(async (count, freq) => {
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
        lon: 85 + i * 13 % 45, diameter: 2.4, customFreq: freq, altitudeM: 132, criterion: 'geometric', includeRadio: false }))
      let eventCount
      for (let i = 0; i < 6; i++) {
        const elapsed = await run()
        const t0 = performance.now()
        const a = await window.api.sunOutage.computeBatch(rows)
        const dt = performance.now() - t0
        if (a.length !== count || a.some(z => z.vernal.error || z.autumnal.error)) throw Error('IPC result error')
        eventCount = a.reduce((sum, z) => sum + z.vernal.dailyResults.length + z.autumnal.dailyResults.length, 0)
        if (i) { e2e.push(elapsed); ipc.push(dt) }
      }
      return { first, e2e, ipc, eventCount, dayRows: document.querySelectorAll('.so-sec .tbl tbody tr').length }
    }, n, freq)
    const metric = { n, first: timing.first, ipc: median(timing.ipc), e2e: median(timing.e2e), dayRows: timing.dayRows }
    console.log(JSON.stringify(metric))
    times.push(metric)
    assert.equal(await js(() => document.querySelectorAll('.so-sec').length), 2)
    assert.ok(await js(() => {
      const panel = document.querySelector('.lb-result-bd')
      return !panel.querySelector('button, .card') && panel.scrollWidth === panel.clientWidth &&
        [...panel.querySelectorAll('.tbl tr')].every(tr => tr.cells.length === 5)
    }))
    if (n === 8) {
      assert.equal(await js(() => document.querySelectorAll('.sg-hrow .sg-hcol').length), 7)
      assert.deepEqual(await js(() => [...document.querySelector('.tbl thead tr').cells].map(th => th.textContent)),
        ['日期', '开始时刻', '最小夹角时刻', '结束时刻', '时长'])
      assert.ok(await js(async freq => {
        const [result] = await window.api.sunOutage.computeBatch([{
          year: 2026, satLon: 110.5, lat: 18, lon: 85, diameter: 2.4, customFreq: freq, altitudeM: 132,
          criterion: 'geometric', includeRadio: false
        }])
        const width = 70 * 0.299792458 / (freq * 2.4)
        const threshold = Number(((width + 0.48) / 2).toFixed(3))
        if ([result.vernal, result.autumnal].some(s => s.beamWidth !== Number(width.toFixed(3)) || s.thresholdAngle !== threshold)) {
          throw Error('Unexpected 3 dB beamwidth or sun outage angle')
        }
        const displayed = [...document.querySelectorAll('.tbl tbody tr')]
        const actual = [...result.vernal.dailyResults, ...result.autumnal.dailyResults]
        return actual.length === displayed.length && actual.every((d, i) =>
          [d.startTimeBJT, d.peakTimeBJT, d.endTimeBJT].every((t, j) => displayed[i].cells[j + 1].textContent === t))
      }, freq))
      const rows = await js(async () => {
        const read = () => document.querySelector('.lb-result-bd').innerText
        const before = read()
        const select = document.querySelector('.lb-result .rain-sel')
        const change = async index => {
          select.selectedIndex = index
          select.dispatchEvent(new Event('change', { bubbles: true }))
          await Promise.resolve()
          return read()
        }
        return [before, await change(1), await change(0)]
      })
      assert.notEqual(rows[0], rows[1])
      assert.equal(rows[0], rows[2])
      fs.writeFileSync(output('png'), (await wc.capturePage()).toPNG())
      const original = win.getContentSize()
      win.setContentSize(1160, 700)
      await until(() => js(() => innerWidth === 1160))
      fs.writeFileSync(output('narrow.png'), (await wc.capturePage()).toPNG())
      const overflows = await js(() => ['.lb-body', '.lb-result-bd', '.sg-scroll', '.lbr'].flatMap(selector => {
        const el = document.querySelector(selector)
        return el.scrollWidth > el.clientWidth ? [{ selector, content: el.scrollWidth, available: el.clientWidth }] : []
      }))
      assert.deepEqual(overflows, [])
      win.setContentSize(...original)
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
      const calendar = fs.readFileSync(output('ics'), 'utf8')
      assert.doesNotMatch(text + calendar, /F10\.7|恶化门限|接收系统噪声温度/)
      const events = calendar.split('BEGIN:VEVENT').length - 1
      assert.ok(events > 0)
      assert.equal(events, timing.eventCount)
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
        return [busy, button.title, !!document.querySelector('.wsb-stale')]
      })
      console.log('input change during batch', canceled)
      assert.ok(canceled[1].includes('Ctrl+Enter') && canceled[2])
    }
  }
  if (!size) {
    const check = await js(async () => {
      const { sunOutage, omm } = window.api
      const orbit = { type: 'omm', noradId: '44067', epoch: '2026-09-16T07:28:42.354912',
        meanMotion: 1.00269682, ecc: 0.00142053, incl: 0.0493, raan: 315.955, argp: 106.5058,
        ma: 175.4334, bstar: 0, mdot: -0.0000034, mddot: 0 }
      const p = { lat: 39.9042, lon: 116.4074, diameter: 2.4, customFreq: 12.5, year: 2026,
        seasons: ['autumnal'], criterion: 'geometric', includeRadio: false, orbit }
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
