// 运行四个预算窗口的真实 setup、深监听和关窗回调。IPC 边界做结构化克隆，
// 防止只在内存中传对象的测试漏掉 Vue Proxy 导致的「未写入」。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate, setTimeout } from 'node:timers/promises'
import { compileScript, parse } from '@vue/compiler-sfc'
import { createRenderer, h, nextTick, watch } from 'vue'
import storage from '../../../electron/services/storage.js'
import { markGrdEdit } from '../../../src/linkbudget/grdBinding.js'
import { importSiteHeight } from '../../../src/shared/lbDefaultSite.js'
import { AUTOSAVE_DELAY_MS } from '../../../src/shared/useConfigAutosave.js'
import { slantWgs84Max } from '../../../src/shared/slantRange.js'
import { answerConfirm, confirmState } from '../../../src/shared/ui/useConfirm.js'
import { useConfigTree } from '../../../src/shared/useConfigTree.js'

const windows = {
  geo: 'linkbudget/LinkBudgetApp.vue', ngso: 'ngso/NgsoLinkBudgetApp.vue',
  regen: 'regen/RegenLinkBudgetApp.vue', e2e: 'e2e/E2eLinkBudgetApp.vue'
}
const dir = mkdtempSync(join(tmpdir(), 'satsim-lb-autosave-'))
process.env.SATSIM_DATA_DIR = dir
const store = {}
store.moveItem = async (ns, { id, parentId, anchorId, position }) => storage.moveItem(ns, id, parentId, anchorId, position)
for (const name of ['listConfigs', 'saveConfig', 'updateConfigState', 'addVersion', 'getLibrary', 'saveLibrary']) {
  store[name] = async (...args) => storage[name](...structuredClone(args))
}
const local = new Map()
globalThis.localStorage = {
  getItem: key => local.get(key) ?? null, setItem: (key, value) => local.set(key, String(value)),
  removeItem: key => local.delete(key), key: i => [...local.keys()][i] ?? null, get length() { return local.size }
}
globalThis.window = new EventTarget()
globalThis.document = Object.assign(new EventTarget(), { querySelector: () => null })

// 子组件不参与渲染，保留父组件完整的 Vue 生命周期（SSR 会跳过 mounted 和异步 watch）。
const renderer = createRenderer({ createElement: () => ({}), insert() {}, remove() {}, nextSibling() {} })
async function loadComponent(ns) {
  const file = new URL('../../../src/' + windows[ns], import.meta.url)
  const { descriptor } = parse(readFileSync(file, 'utf8'))
  const script = compileScript(descriptor, { id: ns }).content.replace(/from '([^']+)'/g, (_, spec) => {
    const url = spec === 'vue' ? import.meta.resolve('vue') : spec.endsWith('.vue')
      ? 'data:text/javascript,export default {}; export const treeNodeOrbit=()=>null, orbitToForm=()=>{}'
      : new URL(spec, file).href
    return 'from ' + JSON.stringify(url) + (spec.endsWith('.json') ? " with { type: 'json' }" : '')
  })
  return (await import('data:text/javascript;base64,' + Buffer.from(script).toString('base64'))).default
}

async function runWindow(ns, component, run, backend = store) {
  let app, close, opened, confirmed = false
  const alerts = []
  const api = { store: backend, linkBudget: {
    defaultSiteGeo: async () => ({ lat: 39.9042, lon: 116.4074, altitude: 0.04, rainRate: 51 }),
    geoFill: async () => ({ altitude: 0.03, rainRate: 50 })
  } }
  Object.assign(api[ns === 'geo' ? 'linkBudget' : ns] ??= {}, {
    onCloseRequested(fn) { close = fn }, confirmClose() { confirmed = true }
  })
  window.api = api
  const view = renderer.createApp({ setup(_, ctx) {
    app = component.setup({}, ctx)
    // 意外的离开确认应直接导致断言失败，不能挂在未决 Promise 上。
    watch(app.saveError, message => { if (message) alerts.push(message) }, { flush: 'sync' })
    watch(() => confirmState.open, open => {
      if (open) { alerts.push(confirmState.msg); answerConfirm(false) }
    }, { flush: 'post' })
    // 新建后的自动命名可能当场触发站址查询，打开时的基线早于第一次回填。
    const attach = app.autosave.attach
    app.autosave.attach = () => { opened = structuredClone(app.serializeState()); attach() }
    return () => h('div')
  } })
  view.mount({})
  try {
    await setImmediate() // 桌面 API 都在本轮微任务中返回
    assert.ok(app.activeId.value && close, ns + ' 未完成初始化')
    assert.equal(app.saveError.value, '', ns + ' 新建配置自动命名失败')
    await run(app, opened)
    await close()
    assert.deepEqual(alerts, [], ns + ' 保存过程中出现告警或确认')
    assert.equal(confirmed, true)
  } finally {
    if (!confirmed) await app.flushLibSave()
    app.N.clearNotice()
    view.unmount()
  }
}

async function edit(ns, app) {
  if (ns === 'e2e') {
    const chain = app.chains[0]
    await app.flushSites()
    assert.equal(chain.nodes[0]._geoAuto.rainRate, '50')
    chain.nodes[0].carrier.infoRate = '4096'
    chain.nodes[1].ov.eirpSat = '43.5'
    chain.sla = { adopt: { cir: '1024' } }
    return
  }
  if (ns === 'regen') {
    for (const key of ['uplink', 'downlink', 'isl', 'laser']) app.addModule(key)
    app.islLinks[0].islRangeKm = '720'
    app.laserLinks[0].islRangeKm = '930'
  }
  const tx = ns === 'regen' ? app.txStations[0] : app.linkRows[0]
  const rx = ns === 'regen' ? app.rxStations[0] : tx
  assert.equal(tx._geoAuto.altitude, '0.04')
  assert.equal(rx._geoAuto.rxRainRate, '51')
  tx.longitude = '100'
  await (ns === 'regen' ? app.autoGeoTx(tx) : app.autoGeoRow(tx))
  assert.equal(tx._geoAuto.rainRate, '50')
  importSiteHeight(rx, 'rxAltitude', 750)
  tx.sla = { adopt: { cir: '1024' } }
  tx.cap = { n: 3 }
  tx._eirp = '99'
  if (ns === 'geo') {
    tx.rxEIRP = '43.5'
    markGrdEdit(tx, 'rxEIRP')
    assert.equal(tx._grdOrigin.rxEIRP, null)
  }
}

// 故意让查站址跨一轮事件循环。端到端由深监听排队，其余三窗由站表发起。
// 这里不等查询完成，直接切换或关窗，验证守卫会先等结果。
function moveSite(ns, app, lon) {
  window.api.linkBudget.geoFill = async (_, longitude) => {
    await setImmediate()
    return { altitude: longitude / 1000, rainRate: longitude / 2 }
  }
  const tx = (app.linkRows || app.txStations || app.chains[0].nodes)[0]
  tx.longitude = String(lon)
  if (ns === 'regen') {
    app.autoGeoTx(tx)
    app.rxStations[0].rxLongitude = String(lon)
    app.autoGeoRx(app.rxStations[0])
  } else if (ns !== 'e2e') app.autoGeoRow(tx)
}
function checkSite(state, lon, message) {
  const tx = (state.rows || state.tx || state.chains[0].nodes)[0]
  assert.deepEqual([tx.longitude, tx.altitude, tx.rainRate], [String(lon), String(lon / 1000), String(lon / 2)], message)
  assert.equal(tx._geoAuto.altitude, tx.altitude)
  if (state.rx) assert.equal(state.rx[0].rxAltitude, String(lon / 1000), message)
}

// 两次启动期间主存都不可写，先切走再切回，随后在关窗前再改一次。
// 本测试的 Node 环境无 IndexedDB，后备数据通过跨挂载保留的 localStorage 读取。
async function checkRecovery(ns, component, id) {
  const scene = () => storage.listConfigs(ns).find(c => c.id === id).state
  const satellite = () => storage.getLibrary(ns).sat[0].form.satelliteName
  const cir = state => (state.rows || state.tx || state.chains)[0].sla.adopt.cir
  const old = [cir(scene()), satellite()]
  const satName = ns + '-test'
  const edits = app => (app.linkRows || app.txStations || app.chains)[0].sla.adopt
  let sceneWrites = 0, libraryWrites = 0
  const failing = {
    ...store,
    async updateConfigState(...args) {
      structuredClone(args)
      sceneWrites++
      if (ns === 'geo' || ns === 'ngso') throw new Error('EPERM')
      return { ok: false, error: 'EBUSY' }
    },
    async saveLibrary(...args) { structuredClone(args); libraryWrites++; return false }
  }
  await runWindow(ns, component, async app => {
    assert.equal(app.activeId.value, id)
    edits(app).cir = '3072'
    app.satConfigs[0].form.satelliteName = satName + '-old'
    const other = app.configs.value.find(c => c.id !== id)
    await app.selectConfig(other)
    assert.equal(app.saveError.value, '')
    assert.equal(app.activeId.value, other.id)
    await app.selectConfig(app.cfgTree.itemById(id))
    assert.equal(edits(app).cir, '3072')
    edits(app).cir = '4096'
    app.satConfigs[0].form.satelliteName = satName
  }, failing)
  assert.ok(sceneWrites && libraryWrites, ns + ' 主存故障未触发')
  assert.deepEqual([cir(scene()), satellite()], old)
  const verify = app => {
    assert.equal(app.activeId.value, id)
    assert.equal(edits(app).cir, '4096', ns + ' 未恢复关窗前的场景')
    assert.equal(app.satConfigs[0].form.satelliteName, satName, ns + ' 未恢复卫星资源库')
  }
  await runWindow(ns, component, verify, failing)
  assert.deepEqual([cir(scene()), satellite()], old)
  await runWindow(ns, component, verify)
  assert.deepEqual([cir(scene()), satellite()], ['4096', satName], ns + ' 主存恢复后未补写')
}

async function checkCopies(ns, component) {
  await runWindow(ns, component, async app => {
    const read = id => storage.listConfigs(ns).find(c => c.id === id).state
    const original = app.activeId.value
    moveSite(ns, app, 140)
    await nextTick()
    await app.duplicateItem(app.cfgTree.itemById(original))
    const copy = app.activeId.value
    assert.notEqual(copy, original)
    checkSite(read(original), 140, ns + ' 创建副本前的原始配置未写入')
    checkSite(read(copy), 140, ns + ' 副本缺少站址回填')
    moveSite(ns, app, 150)
    await nextTick()
    app.copyItem(app.cfgTree.itemById(copy))
    await app.pasteConfig(copy)
    const pasted = app.focusId.value
    assert.notEqual(pasted, copy)
    checkSite(read(pasted), 150, ns + ' 快速复制粘贴缺少站址回填')
    moveSite(ns, app, 160)
    await app.pasteConfig(copy)
    assert.notEqual(app.focusId.value, pasted)
    checkSite(read(app.focusId.value), 150, ns + ' 复制完成后的编辑不应改变剪贴板')
  })
  // 主库不可写时，复制到后备的条目仍应能打开，并记住粘贴时的目标目录。
  const folder = storage.saveConfig(ns, { type: 'folder', name: '副本目录' })
  const reject = async () => { throw new Error('EBUSY') }
  let pasted
  await runWindow(ns, component, async app => {
    const original = app.activeId.value
    await app.duplicateItem(app.cfgTree.itemById(original))
    assert.notEqual(app.activeId.value, original)
    await app.copyItem(app.cfgTree.itemById(app.activeId.value))
    await app.pasteConfig(folder.id, true)
    pasted = app.focusId.value
    assert.equal(app.cfgTree.itemById(pasted)?.parentId, folder.id)
  }, { ...store, saveConfig: reject, moveItem: reject })
  await runWindow(ns, component, app => {
    assert.equal(app.cfgTree.itemById(pasted)?.parentId, folder.id)
  })
  assert.equal(storage.listConfigs(ns).find(c => c.id === pasted)?.parentId, folder.id)
}

async function checkRejectedCreation() {
  for (const reject of [() => null, () => ({ locked: true }), async () => { throw new Error('EPERM') }]) {
    const notices = []
    const tree = useConfigTree({
      ns: 'geo', autosave: true, storageKey: 'test/expanded',
      api: { store: { saveConfig: reject, listConfigs: async () => [] } },
      blankState: () => ({ rows: [] }), toast: msg => notices.push(msg),
      applyState: () => assert.fail('保存失败不应载入'), setBaseline: () => assert.fail('保存失败不应标记为已保存')
    })
    assert.equal(await tree.ensureActive(), null)
    assert.equal(tree.activeId.value, null)
    assert.match(notices.at(-1), /保存失败/)
  }
}

try {
  await checkRejectedCreation()
  for (const ns of Object.keys(windows)) {
    const component = await loadComponent(ns)
    let id, saved
    const disk = () => storage.listConfigs(ns).find(c => c.id === id).state
    await runWindow(ns, component, async (app, opened) => {
      id = app.activeId.value
      await edit(ns, app)
      await nextTick()
      if (ns === 'geo') {
        // 无需主动调用 flush，真实的编辑监听和防抖计时器应当自行写入。
        await setTimeout(AUTOSAVE_DELAY_MS + 50)
        assert.equal(disk().rows[0].longitude, '100', app.saveError.value)
      }
      assert.equal(await app.autosave.flush(), true, app.saveError.value)
      const snapshot = app.serializeState()
      assert.deepEqual(disk(), structuredClone(snapshot))
      const [version] = storage.listVersions(ns, id)
      assert.equal(version?.kind, 'open')
      assert.deepEqual(storage.getVersion(ns, id, version.id).state, opened)
      const row = (snapshot.rows || snapshot.tx || snapshot.chains)[0]
      assert.ok(!('_id' in row) && !('_eirp' in row))
      if (ns === 'geo') assert.deepEqual(row._grdOrigin, { rxEIRP: null })
      if (ns === 'regen') {
        assert.deepEqual(snapshot.modules, ['uplink', 'downlink', 'isl', 'laser'])
        assert.equal(snapshot.rx[0]._geoAuto.rxRainRate, '51')
        assert.equal(snapshot.isl[0].islRangeKm, '720')
        assert.equal(snapshot.laser[0].islRangeKm, '930')
      }
      if (ns === 'e2e') {
        assert.equal(row.nodes[0].carrier.infoRate, '4096')
        assert.equal(row.nodes[1].ov.eirpSat, '43.5')
        assert.equal(row.nodes[0]._geoAuto.rainRate, '50')
      } else {
        assert.equal(row._geoAuto.altitude, '0.03')
        assert.equal((snapshot.rx || snapshot.rows)[0]._rxSiteAltitude, '0.75')
        assert.equal(row.cap.n, 3)
      }
      // 再改一笔立即关窗，已抓取的快照不能被原地改掉。
      const current = (app.linkRows || app.txStations || app.chains)[0]
      current.sla.adopt.cir = '2048'
      assert.equal(row.sla.adopt.cir, '1024')
      saved = structuredClone(app.serializeState())
      assert.equal((saved.rows || saved.tx || saved.chains)[0].sla.adopt.cir, '2048')
    })
    assert.deepEqual(disk(), saved, ns + ' 关窗前最后一次编辑未落盘')
    await runWindow(ns, component, async app => {
      assert.equal(app.activeId.value, id)
      assert.deepEqual(app.serializeState(), saved, ns + ' 重开后内容不一致')
      assert.equal(app.autosave.isDirty(), false)
      const loaded = app.cfgTree.itemById(id).state
      const row = (app.linkRows || app.txStations || app.chains[0].nodes)[0]
      const stored = (loaded.rows || loaded.tx || loaded.chains[0].nodes)[0]
      assert.notEqual(row._geoAuto, stored._geoAuto, ns + ' 站址来源与配置列表共享引用')
      if (ns === 'geo') assert.notEqual(row._grdOrigin, stored._grdOrigin)
      const other = storage.saveConfig(ns, { name: '另一份', state: saved })
      await app.loadConfigs()
      moveSite(ns, app, 120)
      await app.selectConfig(app.cfgTree.itemById(other.id))
      assert.equal(app.activeId.value, other.id)
      checkSite(disk(), 120, ns + ' 切换前未等待站址回填')
      await app.selectConfig(app.cfgTree.itemById(id))
      moveSite(ns, app, 130)
    })
    checkSite(disk(), 130, ns + ' 关窗前未等待站址回填')
    if (ns === 'ngso' || ns === 'regen') {
      let expected
      await runWindow(ns, component, app => {
        const tx = (app.linkRows || app.txStations)[0]
        expected = slantWgs84Max(+tx.latitude, +tx.altitude, 50, +app.satOfRow(tx).form.orbitAltitude).toFixed(2)
        assert.notEqual(tx.slantRange, expected)
        tx.minElevation = '50' // 不等 300 ms 防抖即关窗
      })
      const tx = (disk().rows || disk().tx)[0]
      assert.deepEqual([tx.minElevation, tx.slantRange], ['50', expected], ns + ' 关窗前未更新斜距')
    }
    await checkRecovery(ns, component, id)
    await checkCopies(ns, component)
    console.log('PASS  ' + ns + ' 自动保存、历史版本、关窗、重载、故障恢复与副本')
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
