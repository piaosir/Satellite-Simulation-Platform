// node docs/research/analysis-window-ui.mjs
import assert from 'node:assert/strict'
import { runUi } from './coverage-ui.mjs'

await runUi('docs/research/coverage-cuts-renderer.js', async ({ js, wait, until, mouse, win }) => {
  const ready = 'window.q && q(".results tbody tr") && !button("Excel").disabled'
  const bounds = '(() => { const {x,y,width,height} = q(".analysis-window").getBoundingClientRect(); return [x,y,width,height] })()'
  const rect = () => js(bounds)
  async function drag(x, y, dx, dy) {
    mouse('mouseMove', x, y)
    mouse('mouseDown', x, y)
    await wait(30)
    mouse('mouseMove', x + dx, y + dy, true)
    await wait(60)
    mouse('mouseUp', x + dx, y + dy)
    await wait(100)
  }
  await until(ready)
  const [x,y,w,h] = await rect()
  await drag(x + w - 5, y + h - 5, -110, -90)
  await js('setScene("en","dark")')
  await until('q(".analysis-window header").textContent.includes("Pattern cuts")')
  assert.deepEqual(await rect(), [x,y,w-110,h-90], 'resize survives render')
  await drag(x + 50, y + 12, -120, -40)
  const expected = [x-120,y-40,w-110,h-90]
  assert.deepEqual(await rect(), expected, 'move preserves size')
  const fold = 'q(".analysis-window header button").click()'
  await js(fold)
  await until('q(".analysis-window.folded")')
  await js(fold)
  assert.deepEqual(await rect(), expected, 'expand preserves size')
  await js(fold)
  await js('q(".analysis-window header button:last-child").click()')
  await until('!q(".analysis-window")')
  await js('setScene("zh","light"); reopen()')
  await until(ready)
  assert.deepEqual(await rect(), expected, 'reopen after closing folded')
  win.setContentSize(600, 470)
  // Windows fractional scaling can round the requested Electron content size.
  await until('innerWidth < 650 && q(".analysis-window").offsetWidth === innerWidth')
  assert.deepEqual(await rect(), await js('[0,0,innerWidth,innerHeight]'))
  win.setContentSize(1500, 850)
  await until('innerWidth > 1400 && q(".analysis-window").offsetLeft > 0')
  assert.deepEqual(await rect(), expected, 'temporary viewport constraints preserve layout')
  const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve))
  win.webContents.reload()
  await loaded
  await until(ready)
  assert.deepEqual(await rect(), expected, 'reload restores the saved layout')
})
