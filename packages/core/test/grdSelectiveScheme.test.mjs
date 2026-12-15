// 通过真实 GRD/预置路径验证选择性复制、工程恢复、延迟回放和独立任务快照。
import assert from 'node:assert/strict'
import { nextTick } from 'vue'
import { useGrdCoverage } from '../../../src/viz/grd/useGrdCoverage.js'
import { sampleBeamAt } from '../../../src/viz/grd/coverage.js'
import { buildRecord, freshModel } from '../../../src/viz/grd/gaussStk.js'
import { ALL, COMPUTE, DEFAULT_FIELDS, BUILTINS, builtinScheme, validateScheme, selectFields } from '../../../src/viz/grd/contourScheme.js'

globalThis.requestAnimationFrame = fn => { fn(0); return 0 }
globalThis.cancelAnimationFrame = () => {}
const clone = x => JSON.parse(JSON.stringify(x))
const raw = ['Test', '++++', '1', '3 3 2 6', '0 0', '0 0', '0 0']
for (const amp of [100, 50, 10]) {
  raw.push('-2 -2 2 2', '5 5 0')
  for (let i = 0; i < 25; i++) raw.push(amp + ' 0 1 0')
}
let reads = 0
const factory = () => ({
  meta: { satLon: 80, satLat: 0, satAlt: 35786, peakDb: 30, name: 'Preset', folder: 'S', igrid: 6, icomp: 3,
    antenna: { boreLon: 82, boreLat: 1 }, grid: { XS: -2, YS: -2, XE: 2, YE: 2, NX: 5, NY: 5 } },
  P1: Array(25).fill(1000), P2: Array(25).fill(0) })
globalThis.window = { api: { coverageGrd: {
  get: async () => { reads++; return factory() },
  raw: async file => { reads++; if (file === 'missing') throw new Error('file missing'); return { text: raw.join('\n') + '\n' } }
} } }
const create = () => {
  const g = useGrdCoverage(() => null, () => null)
  g.sats.value = [{ folder: 'S', satName: 'Sat', kind: 'preset', lon: 80, lat: 0, altKm: 35786, antennas: [
    ...['Source', 'Drawn', 'Cached', 'Cold', 'Old', 'Fail'].map(name => ({ name, file: name === 'Fail' ? 'missing' : name + '.grd',
      beams: 3, imported: true, src: 'grasp', satLon: 80, satLat: 0, satAlt: 35786 })),
    { name: 'Preset', file: 'preset.json' }
  ] }]
  return g
}
const g = create()
await g.setActiveKey('S|Source')
Object.assign(g.s, { gainOffset: -4, pol: 'P2', ctype: 'relInput', refDb: 42, labelAbs: true,
  pathLoss: 'relative', whitDens: 4, lineWidth: 3.5, alpha: 0.4, labelGap: 11, boreAz: 1.5 })
g.s.generator = { start: -2, step: -2, count: 3, scheme: 'custom' }
g.s.levels = [-2, -3, -2].map((v, i) => ({ ...g.s.levels[i], v, color: 'rgb(20,30,' + i + ')', name: 'L' + i, locked: true,
  labelT: 0.8, labelOffsets: { map: [10, 1] }, width: 2 + i, dash: 'dot' }))
await nextTick()
const full = g.schemeOf(ALL)
const style = g.schemeOf(DEFAULT_FIELDS)
assert.equal(style.v, 2)
assert.equal(style.kind, 'satsim.grd.contours')
assert.ok(style.levels.every(l => !('v' in l || 'name' in l || 'labelT' in l || 'labelOffsets' in l)))
for (const k of COMPUTE) assert.ok(!Object.hasOwn(style, k))
assert.ok(!('disp' in style || 'generator' in style))
assert.deepEqual(validateScheme(g.schemeOf()).levels, full.levels)
assert.equal(g.applyScheme({ kind: 'bad', v: 1, lineWidth: 2 }), false)
const sourceInitial = clone(g.getState())
for (const bad of [null, {}, [], 'x', { ...style, v: 3 }, { ...style, pol: 'P1' }, { ...style, levels: [null] },
  { ...style, lineWidth: NaN }, { ...style, lineWidth: Infinity }, { ...style, lineStyle: 'invalid' }, { ...style, boreMount: 'x' },
  { ...style, fields: [...style.fields, 'gainOffset'] }, { ...style, levels: [{ v: 0, color: 'rgb(9,9,9)' }] },
  { ...full, generator: { ...full.generator, count: 65 } }, { ...full, whitDens: 0 }, { ...full, disp: { ...full.disp, labelGap: 0 } },
  { ...full, disp: { ...full.disp, showRay: true } }, { ...full, levels: full.levels.map(l => ({ ...l, color: 'url(data:x)' })) }]) {
  assert.throws(() => validateScheme(bad))
  assert.equal(g.applyScheme(bad), false)
}
assert.deepEqual(clone(g.getState()), sourceInitial)
assert.equal(g.schemeRev.value, 0)

const target = { ...clone(sourceInitial.cfgs['S|Source']), gainOffset: 2, pol: 'P1', ctype: 'abs', refDb: 1, labelAbs: false,
  pathLoss: 'none', whitDens: 1, lineWidth: 1.3, alpha: 0.66, boreAz: 0, boreMount: 'mt-1', yaw: 3,
  beamsToPlot: [1], beamNames: { 0: 'First', 1: 'Third' }, keptSets: [0, 2],
  levels: [39.00000001, 40, 41, 40].map((v, i) => ({ ...full.levels[0], v, name: 'A' + i,
    color: 'rgb(50,60,' + i + ')', labelT: 0.2, labelOffsets: { map: [i, 2] } })) }
await g.restoreState({ ...sourceInitial, selected: ['S|Source', 'S|Drawn'], cfgs: { ...sourceInitial.cfgs,
  'S|Drawn': clone(target), 'S|Cached': clone(target), 'S|Old': clone(target) } })
await g.ensureAntLoaded('S|Cached')
await nextTick()
const original = clone(g.getState())
const field = ctx => sampleBeamAt(ctx.beams[0].beam, ctx.igrid, ctx.basis, 80, 0, ctx.settings).db
const initial = field(g.getPerfContext('S|Drawn'))
assert.ok(Math.abs(initial - 42) < 1e-9) // E=100，20 log10(100)+2
const count = reads
assert.equal(g.applySchemeTo(['S|Source', 'S|Drawn', 'S|Cached', 'S|Old', 'S|Cold', 'S|Preset', 'S|Drawn', 'S|Missing']), 5)
assert.equal(reads, count)
assert.equal(g.schemePhysicsRev.value, 0)
assert.equal(g.schemeRev.value, 1)
assert.equal(field(g.getPerfContext('S|Drawn')), initial)
const edited = clone(g.getState())
assert.deepEqual(edited.selected, original.selected)
assert.equal(edited.active, original.active)
assert.equal(edited.cfgs['S|Cold'], undefined)
for (const key of ['S|Drawn', 'S|Cached', 'S|Old']) {
  const a = original.cfgs[key], b = edited.cfgs[key]
  for (const k of Object.keys(a).filter(k => k !== 'levels' && !DEFAULT_FIELDS.includes(k))) assert.deepEqual(b[k], a[k], key + ' ' + k)
  assert.equal(b.lineWidth, 3.5)
  assert.equal(b.levels.length, 4)
  for (let i = 0; i < 4; i++) {
    for (const k of ['v', 'name', 'labelT', 'labelOffsets']) assert.deepEqual(b.levels[i][k], a.levels[i][k])
    assert.equal(b.levels[i].color, i < 3 ? full.levels[i].color : a.levels[i].color)
  }
}
g.s.levels[0].color = 'rgb(0,0,0)'
assert.equal(g.getPerfContext('S|Cached').settings.levels[0].color, 'rgb(20,30,0)')
g.s.levels[0].color = full.levels[0].color
await g.ensureAntLoaded('S|Cold')
assert.deepEqual(g.getPerfContext('S|Cold').settings.levels.map(l => l.v), [39,38,37,36,35])
assert.equal(g.getPerfContext('S|Cold').settings.levels[0].color, 'rgb(20,30,0)')
assert.ok(g.undoScheme())
assert.equal(g.undoScheme(), false)
for (const key of ['S|Drawn', 'S|Cached', 'S|Old']) assert.deepEqual(clone(g.getState()).cfgs[key], original.cfgs[key])
assert.equal(g.getPerfContext('S|Cold').settings.lineWidth, 1.6)
assert.deepEqual(g.getState().contourOperations, {})

// 工程关闭重开，保留未加载目标设置和预置天线地理指向。
const reopened = create()
await reopened.restoreState(clone(edited))
await nextTick()
assert.deepEqual(clone(reopened.getState()).contourOperations, edited.contourOperations)
const load = reopened.captureAntennas(['S|Old', 'S|Drawn', 'S|Cold', 'S|Preset', 'S|Fail'])
const frozen = await load('S|Old')
assert.deepEqual(frozen.beams.map(b => [b.seq, b.name]), [[1, 'First'], [3, 'Third']])
assert.equal(frozen.meta.src, 'grasp')
assert.equal(field(frozen), initial)
assert.equal(frozen.beams[0].beam.proj, undefined)
assert.deepEqual(structuredClone(frozen).settings, frozen.settings)
await assert.rejects(load('S|Fail'), /file missing/)
const cold = await load('S|Cold')
assert.equal(cold.settings.lineWidth, 3.5)
assert.equal(reopened.getPerfContext('S|Cold'), null)
const preset = await load('S|Preset')
assert.deepEqual(clone(reopened.getState()).contourOperations, edited.contourOperations)
assert.equal(reopened.getPerfContext('S|Preset'), null)
await reopened.ensureAntLoaded('S|Preset')
const st = reopened.getPerfContext('S|Preset').settings
assert.deepEqual(st, preset.settings)
assert.equal(st.boreType, 'geo')
assert.equal(st.boreLon, 82)
assert.equal(st.boreLat, 1)
assert.deepEqual(st.beamsToPlot, [0])
assert.deepEqual(st.levels.map(l => l.v), [29,28,27,26,25])
assert.equal(st.lineWidth, 3.5)
assert.equal(st.pol, 'RSS')
const coldSettings = cold.settings
await reopened.ensureAntLoaded('S|Cold')
assert.deepEqual(reopened.getPerfContext('S|Cold').settings, coldSettings)
const activeTarget = 'S|Drawn'
const read = () => g.getPerfContext(activeTarget).settings
g.applySchemeTo([activeTarget], { fields: ['color'], match: 'value' })
assert.deepEqual(read().levels.map(l => l.color), [full.levels[1].color, full.levels[0].color, target.levels[2].color, full.levels[2].color])
assert.ok(g.undoScheme())
g.s.ctype = 'rel'
g.applySchemeTo([activeTarget], { fields: ['color'], match: 'value' })
assert.deepEqual(clone(read().levels), target.levels)
g.s.ctype = 'relInput'
g.s.levels = [40, 39, 44].map((v, i) => ({ ...g.s.levels[i], v }))
g.applySchemeTo([activeTarget], { fields: ['v'] })
assert.deepEqual(read().levels.map(l => l.v), [40, 39, 44])
assert.equal(read().levels[0].color, target.levels[1].color)
assert.equal(read().levels[1].color, target.levels[0].color)
assert.equal(read().levels[2].name, '')
assert.ok(read().levels[2].color)
assert.equal(read().levels[2].width, null)
assert.equal(read().levels[2].labelT, null)
assert.ok(g.undoScheme())
g.applySchemeTo([activeTarget], { fields: ['pol', 'gainOffset', 'generator'] })
assert.equal(read().pol, 'P2')
assert.equal(read().gainOffset, -4)
assert.equal(g.schemePhysicsRev.value, 1)
assert.equal(read().generator.scheme, 'custom')
assert.equal(read().pathLoss, 'none')
assert.ok(g.undoScheme())
assert.equal(field(g.getPerfContext(activeTarget)), initial)
for (const id of BUILTINS) {
  const source = builtinScheme(id)
  assert.deepEqual(source.fields, DEFAULT_FIELDS)
  g.applySchemeTo([activeTarget], { source })
  assert.equal(field(g.getPerfContext(activeTarget)), initial)
  assert.equal(read().levels.length, target.levels.length)
  assert.ok(g.undoScheme())
}
const ann = selectFields(full, ['labelGap', 'labelWithName'])
g.s.labelGap = 17
g.applySchemeTo([], { source: ann, fields: ann.fields })
assert.equal(g.s.labelGap, 11)
assert.ok(g.undoScheme())
assert.equal(g.s.labelGap, 17)
const reader = g.captureAntennas(['S|Drawn'])
const originalMeta = g.getPerfContext(activeTarget).meta
const oldLon = originalMeta.satLon
originalMeta.satLon = 1
g.sats.value[0].lon = 2
read().gainOffset = 1
const snapshot = await reader(activeTarget)
assert.equal(snapshot.meta.satLon, oldLon)
assert.equal(snapshot.settings.gainOffset, 2)
assert.equal(field(snapshot), initial)
const abort = new AbortController()
abort.abort()
await assert.rejects(reader(activeTarget, abort.signal), { name: 'AbortError' })
// 1000 个从未加载的目标。工程仅存一个操作体，按数值匹配元数据随待应用操作保留。
{
  const bulk = create()
  const node = bulk.sats.value[0]
  const names = Array.from({ length: 1000 }, (_, i) => 'n' + i)
  node.antennas.push(...names.map(name => ({ name, file: 'preset.json' })))
  const oldReads = reads
  const t0 = performance.now()
  const keys = names.map(name => 'S|' + name)
  assert.equal(bulk.applySchemeTo(keys, { source: full, fields: ['color'], match: 'value' }), 1000)
  const dt = performance.now() - t0
  const snapshot = bulk.getState()
  assert.equal(snapshot.contourOperations.operations.length, 1)
  assert.equal(Object.keys(snapshot.contourOperations.targets).length, 1000)
  assert.equal(reads, oldReads)
  console.log('1000 cold targets', dt.toFixed(2), 'ms', JSON.stringify(snapshot.contourOperations).length, 'JSON chars', reads - oldReads, 'reads')
  await bulk.restoreState(clone(snapshot))
  assert.deepEqual(snapshot.contourOperations, bulk.getState().contourOperations)
  assert.equal(bulk.applySchemeTo(keys, { source: style }), 1000)
  assert.ok(bulk.undoScheme())
  assert.deepEqual(snapshot.contourOperations, bulk.getState().contourOperations)
  assert.equal(reads, oldReads)
}
// 用户只对焦点目标应用一项计算参数，生成器、标注、指向及其他计算项均保留。
{
  const focus = create()
  await focus.setActiveKey('S|Source')
  await nextTick()
  const saved = clone(focus.s)
  focus.applySchemeTo(['S|Source'], { source: full, fields: ['ctype'] })
  await nextTick()
  assert.equal(focus.s.ctype, 'relInput')
  assert.deepEqual(clone(focus.s), { ...saved, ctype: 'relInput' })
  focus.undoScheme()
  await nextTick()
  assert.deepEqual(clone(focus.s), saved)
  focus.sats.value[0].noradId = 1234
  focus.setLivePos(() => null)
  await assert.rejects(focus.captureAntennas(['S|Source'])('S|Source'), /星历|ephemeris/)
}
// 同一会话切换删束前后快照。原始序号、物理场和紧凑下标必须同时校核。
{
  const api = window.api.coverageGrd
  const files = new Map()
  window.api.coverageGrd = { ...api,
    save: async (file, text) => { files.set(file, text); return { file } },
    raw: async file => files.has(file) ? { text: files.get(file) } : api.raw(file) }
  const scene = create()
  const record = buildRecord({ models: [freshModel({ id: 'm' })], beams: [0, 1.5, 3].map(az => ({ model: 'm', az, el: 0 })) })
  const key = await scene.createAnalyticAntenna('S', { name: 'Triple', record })
  ;['L', 'M', 'R'].forEach((name, i) => scene.renameBeam(i, name))
  scene.setBeamsToPlot([2])
  await nextTick()
  const before = clone(scene.getState())
  scene.deleteBeam(1)
  const after = clone(scene.getState())
  const check = async (state, expected, sel) => {
    await scene.restoreState(state)
    await nextTick()
    for (const ctx of [scene.getPerfContext(key), await scene.captureAntennas([key])(key)]) {
      assert.deepEqual(ctx.beams.map(b => [b.seq, b.name, b.beam.an.az]), expected)
      assert.deepEqual(ctx.settings.beamsToPlot, sel)
    }
    assert.deepEqual(scene.s.beamsToPlot, sel)
    assert.equal(scene.sats.value[0].antennas.find(a => a.name === 'Triple').beams, expected.length)
    assert.deepEqual(scene.getState().cfgs[key].keptSets, state.cfgs[key].keptSets)
  }
  const rev = scene.beamsRev.value
  await check(before, [[1, 'L', 0], [2, 'M', 1.5], [3, 'R', 3]], [2])
  assert.ok(scene.beamsRev.value > rev)
  scene.deleteBeam(0)
  const alternate = clone(scene.getState())
  await check(after, [[1, 'L', 0], [3, 'R', 3]], [1])
  await check(alternate, [[2, 'M', 1.5], [3, 'R', 3]], [1])
  window.api.coverageGrd = api
}
// 三个不同增益的真实 GRD set。相同子集复用缓存，切换到完整集合只重读一次。
{
  const scene = create(), key = 'S|Source'
  await scene.setActiveKey(key)
  scene.setBeamsToPlot([2])
  const before = clone(scene.getState())
  scene.deleteBeam(1)
  const after = clone(scene.getState())
  const n = reads
  await scene.restoreState(after)
  assert.equal(reads, n)
  await scene.restoreState(before)
  assert.equal(reads, n + 1)
  const ctx = await scene.captureAntennas([key])(key)
  assert.deepEqual(ctx.beams.map(b => [b.seq, b.beam.P1[0]]), [[1, 10000], [2, 2500], [3, 100]])
  assert.deepEqual(ctx.settings.beamsToPlot, [2])
}
// 先保存未聚焦、未绘制的解锁 geo 指向。用冷、热两条路径检查经纬偏移只应用一次。
{
  const key = 'S|Source'
  const original = create()
  original.sats.value[0].kind = 'custom'
  original.updateSatellite('S', { lon: 0 })
  await original.setActiveKey(key)
  Object.assign(original.s, { boreType: 'geo', boreLock: false, boreLon: 1, boreLat: 2 })
  const saved = { ...clone(original.getState()), selected: [], active: '' }
  const reopen = async (st, live) => {
    const scene = useGrdCoverage(() => null, () => null)
    if (live) scene.setLivePos(live)
    await scene.restoreState(clone(st))
    return scene
  }
  const check = async scene => {
    const ctx = await scene.captureAntennas([key])(key)
    return [ctx.meta.satLon, ctx.meta.satLat, ctx.meta.satAlt, ctx.settings.boreLon, ctx.settings.boreLat]
  }
  const p = { lon: 20, lat: 3, altKm: 35000 }
  const expected = [20, 3, 35000, 21, 5]
  const hot = await reopen(saved), cold = await reopen(saved)
  await hot.ensureAntLoaded(key)
  for (const scene of [hot, cold]) scene.updateSatellite('S', p)
  assert.deepEqual(await check(hot), expected)
  assert.deepEqual(await check(cold), expected)
  assert.equal(cold.getPerfContext(key), null)
  await cold.ensureAntLoaded(key)
  assert.equal(cold.getPerfContext(key).settings.boreLon, 21)
  await hot.restoreState(saved)
  assert.deepEqual(await check(hot), [0, 0, 35786, 1, 2])
  const live = () => p
  const linked = await reopen(saved)
  await linked.ensureAntLoaded(key)
  linked.setLivePos(live)
  linked.updateSatellite('S', { noradId: 1 })
  linked.tickLive([key])
  assert.deepEqual(await check(linked), expected)
  const restored = await reopen(linked.getState(), live)
  assert.deepEqual(await check(restored), expected)
  await restored.ensureAntLoaded(key)
  restored.tickLive([key])
  assert.deepEqual(await check(restored), expected)
  // 跨日界线、极区限幅后保存。只编辑经度或改显示样式都不能覆盖未限幅的纬度偏置。
  Object.assign(p, { lon: 179.5, lat: 89.8 })
  restored.tickLive([key])
  assert.deepEqual(await check(restored), [179.5, 89.8, 35000, -179.5, 89.9])
  await restored.setActiveKey(key)
  restored.s.boreLon = -178.5
  restored.s.lineWidth = 2
  const polar = clone(restored.getState())
  assert.equal(polar.cfgs[key].boreDeltaLat, 2)
  assert.equal(polar.cfgs[key].boreDeltaLon, 2)
  const again = await reopen(polar, live)
  Object.assign(p, { lon: 0, lat: 0 })
  again.tickLive([key])
  assert.deepEqual(await check(again), [0, 0, 35000, 2, 2])
  Object.assign(p, { lon: 0.0000005, lat: 0 })
  again.tickLive([key])
  assert.deepEqual(await check(again), [p.lon, 0, 35000, 2 + p.lon, 2])
  // 旧场景只有卫星和视轴的绝对位置，首次迁移必须用存档自己的卫星快照。
  const legacy = clone(saved)
  delete legacy.cfgs[key].boreDeltaLon
  delete legacy.cfgs[key].boreDeltaLat
  again.setLivePos(null)
  await again.restoreState(legacy)
  assert.deepEqual(await check(again), [0, 0, 35786, 1, 2])
}
console.log('grdSelectiveScheme.test.mjs OK')
