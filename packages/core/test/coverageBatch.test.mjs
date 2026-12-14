// node packages/core/test/coverageBatch.test.mjs
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'
import { DOMParser } from '@xmldom/xmldom'
import { unzipSync } from 'fflate'
import io from '../../../electron/services/coverageBatch.js'
import createGxtLibrary from '../../../electron/services/coverageGxt.js'
import { gxtBatchItems, batchLibraryName } from '../../../src/viz/gxt/batchImport.js'
import { serializeItuGxt } from '../../../src/viz/gxt/serialize.js'
import { parseGxt } from '../../../src/viz/gxt/parse.js'
import { parseKmlBeams } from '../../../src/viz/kml/parse.js'
import { batchTargets, runCoverageBatch } from '../../../src/viz/grd/batchExport.js'
import { createBatchProcessor } from '../../../src/viz/grd/batchProcessor.js'
import { batchBeam, batchFile, splitDateLine } from '../../../src/viz/grd/batchContours.js'
import { buildRecord, freshModel, anBeamOf, materializeBeam } from '../../../src/viz/grd/gaussStk.js'
import { antennaBasis, groundLookAngles } from '../../../src/viz/grd/coverage.js'

globalThis.DOMParser = DOMParser
const saved = new Map()
globalThis.window = { addEventListener() {}, removeEventListener() {}, api: { coverageGrd: {
  save: async (file, text) => { saved.set(file, text); return { file } },
  raw: async file => { if (!saved.has(file)) throw new Error('Missing file'); return { text: saved.get(file) } }
} } }
globalThis.localStorage = { setItem() {}, getItem() { return null } }
globalThis.requestAnimationFrame = f => { f(0); return 0 }
globalThis.cancelAnimationFrame = () => {}
const { useGrdCoverage } = await import('../../../src/viz/grd/useGrdCoverage.js')
const makeGrd = () => useGrdCoverage(() => null, () => null)
const opts = { epoch: '2026-12-14T00:00:00.000Z', digits: 7, bore: true, format: 'kml', colors: 'drawn', lang: 'en' }
const itu = { ...opts, format: 'gxt', adm: 'CHN', satName: 'SAT', emiRcp: 'E', polarDisc: 'C', reason: 'C', tolerance: 0.1 }
const grd = makeGrd()
const satA = grd.addSatellite({ name: '卫星 A', lon: 179.5, altKm: 35786 })
const satB = grd.addSatellite({ name: 'B', lon: 0, altKm: 35786 })
const record = buildRecord({ models: [freshModel({ id: 'm' })], beams: [0, 1.5].map(az => ({ model: 'm', az, el: 0 })) })
const keyA = await grd.createAnalyticAntenna(satA.folder, { name: '东部', record, settings: { ctype: 'rel', levels: [-3] } })
grd.renameBeam(0, 'User & <beam>')
grd.renameBeam(1, 'User & <beam>')
grd.setBeamsToPlot([1])
const cold = await grd.createAnalyticAntenna(satA.folder, { name: '西部', record, activate: false, select: false })
await grd.createAnalyticAntenna(satB.folder, { name: '南部', record, activate: false, select: false })
const reopened = makeGrd()
await reopened.restoreState(JSON.parse(JSON.stringify(grd.getState())))
const state = JSON.stringify(reopened.getState())
assert.equal(reopened.getPerfContext(cold), null)
assert.equal(reopened.active.value, keyA)
const listA = batchTargets(satA, reopened, 'all')
const listB = batchTargets(satB, reopened, 'manual', ['南部'])
assert.equal(listA.length, 2)
assert.equal(listB.length, 1)
assert.deepEqual(batchTargets(satA, reopened, 'drawn'), [listA[0]])
assert.deepEqual(batchTargets(satA, reopened, 'manual', ['西部']), [listA[1]])

async function run(options, targets = listA, fail, model = reopened) {
  const files = [], ac = new AbortController()
  const status = await runCoverageBatch({ targets, options, grd: model, signal: ac.signal,
    save: async (stem, data) => { fail?.(ac, stem); files.push({ stem, text: new TextDecoder().decode(data) }) },
    client: () => {
      const send = createBatchProcessor()
      return { send: async data => send(structuredClone(data)), close() {} }
    }
  })
  return { files, status }
}
const all = await run(opts)
assert.deepEqual(all.status.errors, [])
assert.equal(all.files.length, 2)
assert.deepEqual(all.files.map(f => f.stem), ['东部', '西部'])
const kml = parseKmlBeams(all.files[0].text)
assert.deepEqual(kml.beams.map(b => b.beamId), ['1', '2'])
assert.equal(kml.beams[0].beamName, 'User & <beam>')
assert.equal(kml.beams[0].antName, '东部')
assert.equal(kml.beams[0].type, 'dB')
assert.equal(kml.beams[0].contours[0].g, -3)
assert.deepEqual(kml.beams[0].bore[0], [179.5, 0])
assert.ok(kml.beams[1].bore[0][0] !== 179.5)
assert.ok(all.files[0].text.includes('<MultiGeometry>') && all.files[0].text.includes(opts.epoch))
for (const m of all.files[0].text.matchAll(/<LineString>.*?<coordinates>(.*?)<\/coordinates>/g)) {
  const x = m[1].split(' ').map(s => Number(s.split(',')[0]))
  assert.ok(x.every((val, i) => Math.abs(val) <= 180 && (!i || Math.abs(val - x[i - 1]) <= 180)))
}
assert.deepEqual(splitDateLine([[179, 2], [-179, 0]]), [[[179, 2], [180, 1]], [[-180, 1], [-179, 0]]])
const checked = await run({ ...opts, checked: true, split: true, bore: false })
assert.equal(checked.files.length, 3)
assert.equal(parseKmlBeams(checked.files[0].text).beams[0].beamId, '2')
assert.ok(checked.files.every(f => !f.text.includes('<Point>')))
const second = await run(opts, listB)
assert.equal(second.files.length, 1)
assert.equal(parseKmlBeams(second.files[0].text).beams[0].satName, 'B')
const output = await run(itu)
assert.deepEqual(output.status.errors, [])
assert.equal(output.files.length, 2)
const text = output.files[0].text
assert.equal(text.match(/\[GeoMain\]/g).length, 1)
assert.equal(text.match(/\[COHeader\]/g).length, 2)
assert.match(text, /n_diag=2/)
assert.match(text, /gain=-3\.00/)
assert.match(text, /\[B1\]\r\ngain=0\.00\r\np=179\.5000;0\.0000/)
const { diagrams } = parseGxt(text, { diagrams: true })
assert.deepEqual(diagrams.map(d => d.beamId), ['1', '2'])
assert.equal(diagrams[0].source.antName, '东部')
assert.equal(diagrams[0].source.name, 'User & <beam>')
assert.equal(diagrams[0].source.epoch, opts.epoch)
assert.equal(diagrams[0].contours[0].g, -3)
assert.deepEqual(diagrams[0].bore, [[179.5, 0, 0]])
assert.ok(Math.abs(diagrams[1].bore[0][0] - kml.beams[1].bore[0][0]) < 0.000051)
const partial = await run(opts, [{ key: 'missing|a', name: 'missing' }, ...listA], (_, stem) => {
  if (stem === '东部') throw new Error('disk full')
})
assert.equal(partial.status.errors.length, 2)
assert.equal(partial.status.files, 1)
const cancelled = await run(opts, listA, ac => ac.abort())
assert.equal(cancelled.status.files, 1)
assert.equal(cancelled.status.cancelled, true)
assert.equal(reopened.getPerfContext(cold), null)
assert.equal(JSON.stringify(reopened.getState()), state)
let epochCalls = 0
reopened.setLivePos(() => ({ lon: 45 + epochCalls++, lat: 0, altKm: 35786 }))
const frozen = await run(opts)
assert.equal(epochCalls, 1)
assert.deepEqual(frozen.files.map(file => parseKmlBeams(file.text).beams[0].lon), [45, 45])
assert.equal(JSON.stringify(reopened.getState()), state)
reopened.setLivePos(null)
console.log('PASS · scope, cold read, KML/GXT names, date line, partial errors, cancellation, state')

function simulated(az = 0) {
  const an = anBeamOf({ az, el: 0, th3: 1.5, g0: 42, k: '4ln2', back: -30 })
  const { XS, YS, XE, YE, NX, NY, ...q } = materializeBeam(an, 101)
  const beam = { ...q, grid: { XS, XE, YS, YE, NX, NY, exact: true } }
  const entry = { beam, bi: 0, seq: 7, name: 'Gaussian' }
  const settings = { pol: 'P1', gainOffset: 2, pathLoss: 'none', whitDens: 1, ctype: 'abs', levels: [{ v: 41, color: 'rgb(20,30,40)' }] }
  const ctx = { basis: antennaBasis(0, 0, 0, 0, 0, 35786), satName: 'SAT', antName: 'A', igrid: 6, meta: { satLon: 0, satLat: 0, satAlt: 35786 }, settings, beams: [entry] }
  return { ctx, entry }
}
const { ctx, entry } = simulated()
const b = batchBeam(ctx, entry, opts)
assert.equal(b.peak, 44)
assert.equal(b.contours[0].color, '#141e28')
assert.ok(batchFile([b], opts).includes('ff281e14'))
assert.ok(!batchFile([b], { ...opts, colors: 'gradient' }).includes('ff281e14'))
assert.equal(parseGxt(batchFile([b], itu)).contours[0].g, -3)
const ref = batchBeam({ ...ctx, settings: { ...ctx.settings, ctype: 'relInput', refDb: 43, levels: [{ v: -2 }] } }, entry, opts)
assert.deepEqual(ref.contours[0].p, b.contours[0].p)
assert.equal(parseGxt(batchFile([ref], itu)).contours[0].g, -3)
// 独立解析真值：WGS84 大地坐标 → 地心系，卫星在 X 轴，离轴角代入高斯功率式。
let worst = 0
for (const [lon, lat] of b.contours[0].p) {
  const l = lon * Math.PI / 180, phi = lat * Math.PI / 180
  const e2 = 1 - (1 - 1 / 298.257223563) ** 2, n = 6378.137 / Math.sqrt(1 - e2 * Math.sin(phi) ** 2)
  const x = n * Math.cos(phi) * Math.cos(l), y = n * Math.cos(phi) * Math.sin(l), z = n * (1 - e2) * Math.sin(phi)
  const theta = Math.atan2(Math.hypot(y, z), 42164.137 - x) * 180 / Math.PI
  worst = Math.max(worst, Math.abs(3 - 40 * Math.log10(2) * (theta / 1.5) ** 2))
}
assert.ok(worst < 0.00001, String(worst))
const loss = batchBeam({ ...ctx, settings: { ...ctx.settings, pathLoss: 'relative' } }, entry, opts)
assert.notDeepEqual(loss.contours[0].p, b.contours[0].p)
const dense = { ...ctx, settings: { ...ctx.settings, whitDens: 3, levels: [40, 39, 38, 37].map(v => ({ v })) } }
const more = batchBeam(dense, entry, { ...itu, tolerance: 0 })
assert.throws(() => batchFile([more], itu), /n_point/)
const simplified = batchBeam(dense, entry, itu)
assert.ok(simplified.simplified)
assert.equal(parseGxt(batchFile([simplified], itu)).contours.length, 4)
assert.throws(() => serializeItuGxt([b, b], itu), /beam_id/)
assert.throws(() => serializeItuGxt([b], { ...itu, satName: 'bad\nname' }), /GeoMain/)
assert.throws(() => serializeItuGxt(Array(100).fill(b), itu), /n_diag/)
assert.throws(() => batchBeam({ ...ctx, noEph: true }, entry, opts), /Ephemeris/)
assert.throws(() => batchBeam({ ...ctx, settings: { ...ctx.settings, levels: [{ v: 100 }] } }, entry, opts), /No valid contours/)
const limb = simulated(9)
const grazing = batchBeam(limb.ctx, limb.entry, itu)
assert.deepEqual(grazing.bore, [])
const line = parseGxt(batchFile([grazing], itu)).contours[0].p
assert.notDeepEqual(line[0], line.at(-1))
const el = Math.max(...[line[0], line.at(-1)].map(p => Math.abs(groundLookAngles(0, 0, 35786, ...p).el)))
assert.ok(el < 0.0001)
console.log('PASS · Gaussian -3 dB max error', worst, 'dB; limb endpoints max elevation', el, '°')
const n = 81, P1 = new Float32Array(n*n)
for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
  P1[j*n+i] = Math.exp(-(((Math.abs(i - 40) - 20) ** 2 + (j - 40) ** 2) / 36))
}
const lobes = { P1, P2: new Float32Array(n*n), grid: { XS: -3, XE: 3, YS: -3, YE: 3, NX: n, NY: n } }
const lobed = batchBeam({ ...ctx, settings: { ...ctx.settings, levels: [{ v: -1 }] } }, { ...entry, beam: lobes }, opts)
assert.equal(lobed.contours.length, 2)
assert.ok(lobed.contours.every(c => c.p[0][0] === c.p.at(-1)[0] && c.p[0][1] === c.p.at(-1)[1]))
assert.equal(parseGxt(batchFile([lobed], itu)).contours.length, 2)
const hundred = Array.from({ length: 100 }, (_, i) => ({ bi: i, seq: i+1, name: 'Beam ' + (i+1), beam: lobes }))
const grouped = await run(itu, [listA[0]], null, {
  captureAntennas: () => async () => ({ ...ctx, settings: { ...ctx.settings, levels: [{ v: -1 }] }, beams: hundred })
})
assert.deepEqual(grouped.status.errors, [])
assert.deepEqual(grouped.files.map(f => parseGxt(f.text, { diagrams: true }).diagrams.length), [99, 1])
assert.equal(parseGxt(grouped.files[1].text, { diagrams: true }).diagrams[0].beamId, '100')
console.log('PASS · independent lobes; ITU limits and simplification')

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'coverage-batch-test-'))
try {
  const items = gxtBatchItems({ base: 'test.gxt', text }, parseGxt(text, { diagrams: true }))
  assert.deepEqual(items.map(it => it.beamName), kml.beams.map(batchLibraryName))
  assert.notEqual(items[0].beamName, items[1].beamName)
  assert.ok(items.every(it => parseGxt(it.rawText, { diagrams: true }).diagrams.length === 1))
  const lib = createGxtLibrary(() => path.join(tmp, 'lib'))
  assert.equal(lib.importBatch(items).beams, 2)
  globalThis.window.api.coverageGxt = lib
  const { useBeamMapDisplay } = await import('../../../src/viz/beammap/useBeamMapDisplay.js')
  const map = useBeamMapDisplay()
  await map.mergeUser()
  map.addSat(map.sats.value[0].folder)
  assert.equal(map.items.value[0].type, 'dB')
  assert.equal(map.beamRowsOf(map.items.value[0]).length, 2)
  console.log('PASS · GXT / KML source identity and dB coverage library')
  const bytes = new TextEncoder().encode(text)
  const disk = io.createWriter(tmp, itu)
  assert.equal(io.cleanStem('CON.'), '_CON')
  assert.equal(io.cleanStem('a<>/\\:'), 'a_____')
  assert.equal(await disk.write('a', bytes), 'a.gxt')
  assert.equal(await disk.write('A', bytes), 'A_2.gxt')
  assert.equal((await disk.finish()).count, 2)
  const skip = io.createWriter(tmp, { ...itu, collision: 'skip' })
  await assert.rejects(() => skip.write('a', bytes), /Already exists/)
  assert.equal((await skip.finish()).count, 0)
  const zip = io.createWriter(tmp, { ...itu, zip: true, stem: 'sample' })
  await zip.write('a', bytes)
  await zip.write('a', bytes)
  const result = await zip.finish()
  const content = unzipSync(await fs.readFile(result.archivePath))
  assert.deepEqual(Object.keys(content), ['a.gxt', 'a_2.gxt'])
  assert.deepEqual(content['a.gxt'], bytes)
} finally { await fs.rm(tmp, { recursive: true, force: true }) }
console.log('PASS · secure file names, collisions, ZIP bytes')
