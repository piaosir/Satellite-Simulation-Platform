// node workerAsar.cjs 打包自测所需的源文件，随后用 Electron 运行同一脚本并从 ASAR 加载 Worker。
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '../../..')
async function pack() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sun-worker-'))
  const staging = path.join(dir, 'src')
  const archive = path.join(dir, 'probe.asar')
  for (const f of ['electron/services/sunBatch.js', 'packages/core/vendor/satellite.js', 'packages/core/utils',
    'packages/core/data/sunEop.json', 'packages/core/data/sunEarth.json']) {
    fs.cpSync(path.join(root, f), path.join(staging, f), { recursive: true })
  }
  await require('@electron/asar').createPackage(staging, archive)
  console.log(archive)
}
async function check() {
  const archive = process.argv.find(f => f.endsWith('probe.asar'))
  const { createSunBatch } = require(path.join(archive, 'electron/services/sunBatch.js'))
  const service = createSunBatch({}, { snapshot: () => null })
  const slot = { lat: 39.9042, lon: 116.4074, satLon: 130.5, diameter: 2.4,
    customFreq: 12.5, sysTemp: 150, f107: 120, year: 2026, seasons: ['autumnal'] }
  const orbit = { type: 'omm', noradId: '44067', epoch: '2026-09-16T07:28:42.354912',
    meanMotion: 1.00269682, ecc: 0.00142053, incl: 5, raan: 315.955, argp: 106.5058, ma: 175.4334, mdot: -0.0000034 }
  const results = await service.compute({ id: 1 }, [slot, { ...slot, orbit }])
  const counts = results.map(r => r.autumnal.eventCount ?? r.autumnal.message)
  console.log('ASAR', counts)
  assert.deepEqual(counts, [5, 7])
}
if (!process.versions.electron) pack().catch(e => { console.error(e); process.exitCode = 1 })
else {
  const { app } = require('electron')
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'sun-worker-app-')))
  app.whenReady().then(check).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
}
