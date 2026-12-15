// 可见性输入失效。使用地固定点星使站址与区域的两种真值严格为 100% 和 0%。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { computed, nextTick, ref, watch } from 'vue'
import { useVisibility } from '../../../src/viz/vis/useVisibility.js'
import { makeCoverageGrid } from '../../../src/viz/vis/coverageGrid.js'
import { useSatGroups } from '../../../src/viz/constellation/useSatGroups.js'
import { treeSetEntries, treeSetMembers } from '../../../src/viz/grd/treeLink.js'

const noop = () => {}
const fixed = (noradId, side) => ({ noradId, name: 'S' + noradId, rec: { jdsatepoch: 2460000, __fix: { r: [side * 42164, 0, 0] } } })
const near = fixed('1', 1), far = fixed('2', -1)
const box = (x) => [[x - 5, -5], [x + 5, -5], [x + 5, 5], [x - 5, 5]]
const now = Date.UTC(2026, 0, 1)
const params = { calcAt: () => new Date(now), ccTimeAt: (t) => t, isCustomEntry: () => false, refresh: noop }
async function until(ready) {
  const start = Date.now()
  await nextTick()
  while (!ready()) {
    assert.ok(Date.now() - start < 5000, '异步计算超时')
    await delay(2)
  }
}
const done = (v) => until(() => !v.accessBusy.value && !v.covBusy.value)

// 非法区域绝不扩大为全球，也不以默认值替代局部缺失的边界。
const bounds = { kind: 'bounds', latMin: -5, latMax: 5, lonMin: 170, lonMax: -170 }
for (const bad of [null, {}, { kind: 'other' }, { kind: 'poly' }, { kind: 'poly', poly: [[0, 0], [1, 1]] },
  { kind: 'poly', poly: [[0, 0], [1, 1], [2, 2]] }, { kind: 'poly', poly: [...box(0), [NaN, 0]] },
  { ...bounds, lonMin: undefined }, { ...bounds, lonMax: 181 }, { ...bounds, latMax: -5 }, { ...bounds, latMin: -100 }]) {
  assert.equal(makeCoverageGrid(bad, 5).cells.length, 0)
}
assert.equal(makeCoverageGrid(bounds, 5).cells.length, 8)
assert.equal(makeCoverageGrid({ kind: 'global' }, 5).cells.length, 2592)

{
  const station = ref({ id: 'ground', lat: 0, lon: 0 })
  const poly = ref({ id: 'p', pts: box(0) })
  const track = ref({ id: 't', kind: 'flight', pts: [{ lat: 0, lon: 0 }, { lat: 1, lon: 5 }], speedKmh: 900, t0Ms: now })
  let ms = now
  const draws = []
  const v = useVisibility({ ...params, getStations: () => [station.value], getPoints: () => [station.value], getPolys: () => [poly.value],
    getTrajectories: () => [track.value], getSatSet: () => [near], calcAt: () => new Date(ms), drawCov: (spec) => draws.push(spec) })
  v.openPanel(); v.setTarget('station', 'ground'); v.setMode('coverage')
  v.horizonH.value = v.covHorizonH.value = 0.5
  v.covRegionKind.value = 'poly'; v.covPolyId.value = 'p'
  v.computeAccess(); v.computeCoverage(); await done(v)
  assert.equal(v.accessKpi.value.pct, 100); assert.equal(v.covKpi.value.timePct, 100)
  assert.ok(draws.at(-1)?.fillBands.length)
  station.value.lon = 170
  assert.equal(v.accessStale.value, true); assert.equal(v.accessResults.value.length, 0)
  assert.equal(v.covStale.value, false)
  poly.value.pts[0][0]++
  assert.equal(v.covStale.value, true); assert.equal(v.covKpi.value, null)
  await nextTick(); assert.equal(draws.at(-1), null)
  poly.value.pts = box(170)
  v.computeAccess(); v.computeCoverage(); await done(v)
  assert.equal(v.accessKpi.value.pct, 0); assert.equal(v.covKpi.value.timePct, 0)
  station.value.lon = 0
  assert.equal(v.accessStale.value, true, '零次过境也应失效')
  v.setMode('now'); v.setTarget('point', 'ground'); v.computeAccess(); await done(v)
  assert.equal(v.results.value.length, 1)
  station.value.lon = 170; await nextTick()
  assert.equal(v.results.value.length, 0); assert.equal(v.accessStale.value, true)
  v.setTarget('poly', 'p'); v.computeAccess(); await done(v)
  poly.value.pts = box(0); assert.equal(v.accessStale.value, true)
  v.setTarget('traj', 't'); v.computeAccess(); await done(v)
  ms += 60000; v.recompute(); assert.equal(v.accessStale.value, false)
  track.value.speedKmh++; assert.equal(v.accessStale.value, true)

  // 分帧扫描执行前输入改变或又收到一次无效请求，旧批次不得回写。
  v.computeAccess(); v.computeCoverage()
  track.value.pts[1].altM = 8000; poly.value.pts[1][0]++
  await done(v)
  assert.equal(v.accessMeta.value, null); assert.equal(v.covData.value, null)
  v.computeAccess(); v.computeCoverage()
  v.setTarget('', ''); v.covPolyId.value = ''
  v.computeAccess(); v.computeCoverage()
  assert.equal(v.covBusy.value, false); assert.equal(v.accessBusy.value, false)
  await delay(40)
  assert.equal(v.accessResults.value.length, 0); assert.equal(v.covData.value, null)
  assert.match(v.covMsg.value, /未选择多边形/)
  v.covPolyId.value = 'removed'; v.computeCoverage()
  assert.match(v.covMsg.value, /多边形无效/)
  v.covRegionKind.value = 'bounds'; v.covLatMin.value = ''; v.computeCoverage()
  assert.match(v.covMsg.value, /边界无效/)
}

// 执行页面实际的来源解析、计算与导出接线。星表、采样表、地图和 Excel IPC 均在内存中。
{
  const page = readFileSync(new URL('../../../src/pages/ConstellationMap3D.vue', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  const section = (a, b) => {
    const i = page.indexOf(a), j = page.indexOf(b, i)
    assert.ok(i >= 0 && j > i, a)
    return page.slice(i, j)
  }
  const satGroups = useSatGroups(), g = satGroups.add([near, far], 'Both'), src = 's:' + g.id
  const stations = ref([{ id: 's', lat: 0, lon: 0, name: 'Ground' }]), poolTick = ref(0), grdSats = ref([])
  let catalog = [near, far], captured, pending, fail = false
  const sgEntries = new Map()
  const host = {
    ref, computed, watch, useVisibility, params, satGroups, stations, poolTick, sgEntries, sgPending: new Map(),
    importGroups: ref([]), treeGeoTick: ref(0), grdSats, treeGeoIdMap: ref(new Map()), treeSetEntries, treeSetMembers, TREE_SET: 't:tree',
    awaitLinkEph: noop, liveEntryOf: (id, ccRef) => catalog.find((s) => s.noradId === id && (!ccRef || s.ccRef === ccRef)),
    satSets: { visible: ref(new Set(['g:map'])), isVisible: () => false, nameOf: () => '' }, setName: () => 'MapOnly',
    redrawSats: noop, commitGeometry: noop, searchSource: () => catalog, ephOwnByIds: () => pending || [],
    ensureSearchPool: async () => { if (fail) throw Error('offline') }, byLang: (s) => s, curLang: () => 'zh',
    visAltTz: ref('utc'), tzOffMin: () => 0, visTzTag: () => 'UTC', window: { api: { visAccess: { exportExcel: async (p) => { captured = p } } } }
  }
  const body = [
    'let renderEntries = searchSource().slice(0,1)',
    section('const satSetLabel = computed(', '// 【必须等在建的那一次】'),
    'const vis = useVisibility({...params, getStations:()=>stations.value,' + section('getSatSet: () => (vis.satSrc.value', ',\n') + '})',
    section('const EPHEM_NORAD_BASE = ', '// 导入组：gp 组读'),
    section('let visSatCache = []', '// 聚焦所选：'),
    section('async function exportAccessExcel()', 'async function toggleGrd()'),
    'return {vis, runAccess, exportAccessExcel, visSatBusy, visSatErr, render(next){renderEntries=next;visRenderTick.value++}}'
  ].join('\n')
  const { vis: v, runAccess, exportAccessExcel, visSatBusy, visSatErr, render } = new Function(...Object.keys(host), body)(...Object.values(host))
  const resolved = () => until(() => !visSatBusy.value)
  v.openPanel(); v.setTarget('station', 's')
  v.horizonH.value = v.covHorizonH.value = 0.5
  v.covRegionKind.value = 'bounds'; v.covLatMin.value = v.covLonMin.value = -2.5; v.covLatMax.value = v.covLonMax.value = 2.5
  v.satSrc.value = src; await resolved()
  runAccess(); v.computeCoverage(); await done(v)
  assert.equal(v.accessKpi.value.pct, 100); assert.equal(v.covKpi.value.timePct, 100)
  stations.value[0].name = 'Renamed'; satGroups.rename(g.id, 'Renamed')
  await exportAccessExcel()
  assert.equal(captured.target.name, 'Ground'); assert.equal(captured.satSet, 'Both')
  assert.deepEqual(captured.satMembers.map((m) => m.noradId), ['1', '2'])
  assert.deepEqual(captured.sats.map((m) => m.noradId), ['1'])
  structuredClone(captured) // IPC 不允许 Vue Proxy

  v.close(); satGroups.removeSats(g.id, ['1'])
  assert.equal(visSatBusy.value, true, '同一拍禁止重用旧成员')
  await resolved(); v.openPanel()
  assert.equal(v.accessStale.value, true); assert.equal(v.covStale.value, true)
  runAccess(); v.computeCoverage(); await done(v)
  assert.equal(v.accessKpi.value.pct, 0); assert.equal(v.covKpi.value.timePct, 0)

  // 旧组卡在点序列表加载中，先完成同一组的新请求，再放行旧请求。
  let unlock
  pending = new Promise((resolve) => { unlock = resolve })
  satGroups.overwrite(g.id, [fixed('800001', -1)])
  await nextTick(); await delay(0)
  assert.equal(visSatBusy.value, true); assert.equal(v.results.value.length, 0)
  runAccess(); v.computeCoverage()
  assert.equal(v.accessMeta.value, null); assert.equal(v.covData.value, null)
  satGroups.overwrite(g.id, [near]); await resolved()
  unlock([fixed('800001', -1)]); await delay(0)
  assert.deepEqual(sgEntries.get(g.id).entries, [near])
  runAccess(); await done(v); assert.equal(v.accessKpi.value.pct, 100)
  catalog = [fixed('1', -1)]; poolTick.value++; await resolved()
  assert.equal(v.accessStale.value, true)
  runAccess(); await done(v); assert.equal(v.accessKpi.value.pct, 0)
  fail = true; poolTick.value++; await resolved()
  assert.match(visSatErr.value, /offline/); assert.equal(v.satCount.value, 0)
  fail = false; satGroups.remove(g.id); await resolved()
  assert.match(visSatErr.value, /不存在/); runAccess(); assert.equal(v.accessMeta.value, null)

  // 当前显示与天线树都是动态集合。换同号传播体、改树成员、原星被另一星座同号占用均不能复用旧结果。
  v.satSrc.value = ''; await resolved(); runAccess(); v.computeCoverage(); await done(v)
  render(catalog)
  assert.equal(v.accessStale.value, true); assert.equal(v.covStale.value, true)
  catalog = [near, far]; grdSats.value = [{ noradId: '1' }]
  v.satSrc.value = 't:tree'; await resolved(); runAccess(); await done(v)
  assert.equal(v.accessKpi.value.pct, 100)
  grdSats.value[0].noradId = '2'; await resolved()
  assert.equal(v.accessStale.value, true); assert.equal(v.results.value.length, 0)
  grdSats.value[0].ccRef = 'gone:0'; await resolved()
  assert.equal(v.satCount.value, 0)
}
console.log('visibilityInputs: OK')
