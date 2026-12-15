// 执行四窗实际的默认行、库解析和删除守卫。库 id 刻意不从 1 起，覆盖自定义库和旧场景。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse } from 'acorn'
import * as geo from '../../../src/linkbudget/params.js'
import * as ngso from '../../../src/ngso/ngsoParams.js'
import * as regen from '../../../src/regen/regenParams.js'
import * as e2e from '../../../src/e2e/e2eParams.js'
import * as site from '../../../src/shared/lbDefaultSite.js'

function extract(path, wanted, ctx) {
  const source = readFileSync(new URL('../../../src/' + path, import.meta.url), 'utf8').match(/^<script setup>([\s\S]*?)<\/script>/m)[1]
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' })
  const body = ast.body.filter((n) => wanted.includes(n.id?.name || n.declarations?.[0]?.id?.name))
    .map((n) => source.slice(n.start, n.end)).join('\n')
  return new Function(...Object.keys(ctx), body + '\nreturn {' + wanted.join(',') + '}')(...Object.values(ctx))
}

function load(path, params, names, rows) {
  const esConfigs = [{ id: 'es5', name: '关口站' }, { id: 'es8', name: '干线站' }]
  const satConfigs = [{ id: 's5', name: '甲星' }, { id: 's8', name: '乙星' }]
  const basebandConfigs = [{ id: 'b5', name: '默认载波' }, { id: 'b8', name: '载波乙' }]
  const configs = { value: [] }, prompts = [], _libGone = new Set()
  let confirmed = false
  const ctx = {
    ...site, ...params, ...rows, esConfigs, satConfigs, basebandConfigs, configs, _libGone,
    askConfirm: async (msg) => { prompts.push(msg); return confirmed },
    satLink: { value: false }, satId: { value: '' }, curSat: { value: satConfigs[0] },
    defSite: { value: null }, grdMemo: {}, DEFAULT_SLA_PARAMS: {}, linksBy: {}, _sid: 1, nodeName: (k) => k
  }
  const app = extract(path, ['resolveEs', 'refCount', 'removeLibEntry', ...names], ctx)
  async function cancelDelete() {
    await app.removeLibEntry(esConfigs, esConfigs[0], 'es')
    assert.equal(prompts.length, 1, path + '：默认站型须先询问')
    assert.deepEqual(esConfigs.map((e) => e.id), ['es5', 'es8'])
    assert.equal(_libGone.size, 0)
  }
  async function confirmDelete() {
    confirmed = true
    await app.removeLibEntry(esConfigs, esConfigs[0], 'es')
    assert.deepEqual([..._libGone], ['es5'])
    assert.equal(app.resolveEs('es5').id, 'es8', '确认删除后按剩余库回退')
    await app.removeLibEntry(esConfigs, esConfigs[0], 'es')
    assert.deepEqual(esConfigs.map((e) => e.id), ['es8'], '最后一份不可删除')
  }
  return { ...app, esConfigs, configs, cancelDelete, confirmDelete }
}

for (const [path, params] of [['linkbudget/LinkBudgetApp.vue', geo], ['ngso/NgsoLinkBudgetApp.vue', ngso]]) {
  const linkRows = []
  const { blankState, newLinkRow, isFactoryRow, refCount, configs, cancelDelete, confirmDelete } = load(path, params,
    ['blankState', 'newLinkRow', 'isFactoryRow', 'resolveBaseband', 'resolveSat'], { linkRows })
  const ids = (r) => [r.stationId, r.rxStationId]
  const first = blankState().rows[0]
  assert.deepEqual(ids(first), ['es5', 'es8'])
  assert.deepEqual(ids(newLinkRow()), ids(first))
  assert.ok(isFactoryRow(first) && isFactoryRow({ ...first, stationId: '' }))
  assert.ok(!isFactoryRow({ ...first, stationId: 'es8' }))
  linkRows.push(first)
  assert.equal(refCount('es', 'es5'), 1)
  linkRows.length = 0
  const legacy = { rows: [{ stationId: '', rxStationId: '干线站', satelliteId: 's8' }] }
  configs.value.push({ state: legacy }, { state: { tx: [{}], rx: [{}] } })
  assert.equal(refCount('es', 'es5'), 1, '仅已保存的空引用也受保护')
  assert.equal(refCount('es', 'es8'), 1, '旧名称沿用入算解析')
  assert.equal(refCount('bb', 'b5'), 1)
  assert.equal(refCount('sat', 's5'), 2, '工作区和旧场景各有一处场景级引用')
  assert.equal(refCount('sat', 's8'), 0, '配置级不计行上的卫星残值')
  await cancelDelete()
  assert.equal(legacy.rows[0].stationId, '', '不改写旧场景')
  linkRows.push({ stationId: '已删除', rxStationId: 'es5' })
  legacy.satScope = 'link'
  assert.equal(refCount('es', 'es5'), 2, '同一链路收发引用同一条目只计一次')
  assert.equal(refCount('sat', 's8'), 1)
  await confirmDelete()
  assert.deepEqual(ids(blankState().rows[0]), ['es8', 'es8'])
  assert.ok(isFactoryRow(blankState().rows[0]), '只剩一份站型时仍可识别出厂行')
}

for (const path of ['linkbudget/StationGrid.vue', 'ngso/StationGrid.vue']) {
  const stationId = [{ value: 'es5', label: '关口站' }, { value: 'es8', label: '干线站' }]
  const props = { selectOptions: { stationId }, libFields: { stationId: 'station' } }
  const grid = extract(path, ['fieldOptions', 'optVal', 'optLabel', 'libOf', 'selectedOption', 'selectedValue', 'displayValue'], { props })
  const field = { type: 'select', key: 'stationId' }
  const read = (value) => {
    const row = { stationId: value }
    const result = [grid.selectedValue(row, field), grid.displayValue(row, field)]
    assert.equal(row.stationId, value, '读取时不改旧数据')
    return result
  }
  assert.deepEqual(read(''), ['es5', '关口站'])
  assert.deepEqual(read('干线站'), ['es8', '干线站'])
  stationId.shift()
  assert.deepEqual(read('es5'), ['es8', '干线站'], '删除后显示和编辑指向入算的站型')
}

{
  const txStations = [], rxStations = [], islLinks = [{}], laserLinks = [{}]
  const app = load('regen/RegenLinkBudgetApp.vue', regen,
    ['resolveBaseband', 'resolveSatellite', 'newStation', 'isFactoryRow', 'moduleHasContent', 'fieldsOf', 'rowsOf', 'sitesOf'],
    { txStations, rxStations, islLinks, laserLinks })
  txStations.push(app.newStation(regen.TX_FIELDS))
  assert.equal(txStations[0].stationId, 'es5')
  assert.ok(app.isFactoryRow('uplink', txStations[0]) && !app.moduleHasContent('uplink'))
  assert.ok(!('stationId' in app.newStation(regen.LASER_FIELDS)))
  app.configs.value.push({ state: { v: 2, rx: [{ stationId: '' }] } }, { state: { v: 1, tx: [{}] } })
  assert.equal(app.refCount('es', 'es5'), 2)
  assert.equal(app.refCount('bb', 'b5'), 3, '激光没有载波库引用')
  assert.equal(app.refCount('sat', 's5'), 4, '配置级、逐行级及两种星间链路')
  await app.cancelDelete()
  await app.confirmDelete()
}

{
  const chains = []
  const app = load('e2e/E2eLinkBudgetApp.vue', e2e, ['stationNode', 'defaultChain', 'resolveSat'], { chains })
  const chain = app.defaultChain()
  assert.deepEqual(chain.nodes.filter((n) => n.kind === 'es').map((n) => n.esId), ['es5', 'es5'])
  chains.push(chain)
  app.configs.value.push({ state: { chains: [{ nodes: [{ kind: 'es', esId: '' }, { kind: 'regen', satId: 'gone' }] }] } })
  assert.equal(app.refCount('es', 'es5'), 3)
  assert.equal(app.refCount('sat', 's5'), 2)
  await app.cancelDelete()
  await app.confirmDelete()
}

// 端到端：同名项按引用联动，重选时列表、编辑器和检查器仍须各自定位。
{
  const sel = {}, libTab = {}, selEsId = {}, selSatId = {}, showLibrary = { value: true }
  const nodes = [{ kind: 'es', esId: 'es8' }, { kind: 'regen', satId: 's8' }, { kind: 'es', esId: 'gone' }]
  const list = { scrollTop: 10, clientHeight: 60, querySelector: () => ({ offsetTop: 120, offsetHeight: 20 }) }
  const editor = { scrollTop: 70 }, inspector = { scrollTop: 90 }
  const library = extract('components/LbLibrary.vue', ['revealSelected'], {
    listEl: { value: list }, editorEl: { value: editor }
  })
  const { onSelect, toggleLibrary } = extract('e2e/E2eLinkBudgetApp.vue',
    ['resolveEs', 'resolveSat', 'editInLibrary', 'followLibrary', 'toggleLibrary', 'onSelect'], {
      esConfigs: [{ id: 'es5' }, { id: 'es8' }], satConfigs: [{ id: 's5', name: '甲星' }, { id: 's8', name: '甲星' }],
      sel, libTab, selEsId, selSatId, showLibrary, cur: { value: { nodes } }, library: { value: library },
      inspector: { value: inspector }, carrierSection: { value: { offsetTop: 210 } }, nextTick: (fn) => fn(),
      toggleSide: () => { showLibrary.value = !showLibrary.value }
    })
  onSelect({ type: 'node', index: 1 })
  assert.deepEqual([libTab.value, selSatId.value, inspector.scrollTop], ['sat', 's8', 0])
  inspector.scrollTop = 150
  onSelect({ type: 'node', index: 1 })
  assert.deepEqual([list.scrollTop, editor.scrollTop, inspector.scrollTop], [80, 0, 0], '重选同一节点')
  onSelect({ type: 'hop', index: 0 })
  assert.deepEqual([sel.type, libTab.value, selEsId.value], ['hop', 'station', 'es8'], '段取发端资源')

  const strip = readFileSync(new URL('../../../src/e2e/ChainStrip.vue', import.meta.url), 'utf8')
  const box = { scrollTop: 32, scrollLeft: 0, clientWidth: 180, querySelector: () => ({ offsetLeft: 200, offsetWidth: 120 }) }
  const { selectPart } = extract('e2e/ChainStrip.vue', ['selectPart', 'revealSelection'], {
    props: { sel }, strip: { value: box }, emit: (event, target) => { assert.equal(event, 'select'); onSelect(target) }
  })
  const clickBand = new Function('sg', 'selectPart', strip.match(/class="cs-band"[^>]*@click="([^"]+)"/)[1])
  clickBand(e2e.segmentsOf(nodes)[1], selectPart)
  assert.deepEqual([sel.type, sel.index, libTab.value, inspector.scrollTop], ['node', 1, 'sat', 210], '第二跳定位起点调制')
  clickBand(e2e.segmentsOf(nodes)[1], selectPart)
  assert.deepEqual([box.scrollLeft, box.scrollTop], [140, 32], '链路条仅横向滚动')
  toggleLibrary()
  onSelect({ type: 'node', index: 2 })
  assert.deepEqual([showLibrary.value, libTab.value, sel.index, inspector.scrollTop], [false, 'sat', 2, 0])
  toggleLibrary()
  assert.deepEqual([libTab.value, selEsId.value, nodes[2].esId], ['station', 'es5', 'gone'], '重开跟随当前节点，悬空引用只回退显示')

}

console.log('lbLibraryRefs: 四窗默认站型、引用删除守卫及端到端联动通过')
