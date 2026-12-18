import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import storage from '../../../electron/services/storage.js'
import { createLbStore } from '../../../src/shared/lbStorage.js'
import { copyLibEntry } from '../../../src/shared/lbShare.js'

// 主存用临时目录里的真实 JSON 服务。所有窗口共用同一份后备，重开时保留。
const dir = mkdtempSync(join(tmpdir(), 'satsim-lb-storage-'))
process.env.SATSIM_DATA_DIR = dir
const snapshots = new Map()
const state = value => ({ rows: [{ longitude: String(value) }] })
const seed = ns => storage.saveConfig(ns, { id: 'same-id', name: ns, state: state(0) })

function open(ns) {
  const jobs = new Set()
  const timers = {
    set(fn, ms) { const job = { fn, ms }; jobs.add(job); return job },
    clear(job) { jobs.delete(job) }
  }
  const ctx = {
    offline: false, backupFailed: false, attempts: [], jobs,
    async retry() {
      assert.equal(jobs.size, 1, ns + ' 应有一个待执行的重试')
      const [job] = jobs
      assert.ok(job.ms > 0)
      jobs.delete(job)
      job.fn()
      await setImmediate() // 等本轮写入队列执行完，不借助下一次读写触发补写
    }
  }
  const primary = {}
  for (const method of ['listConfigs', 'saveConfig', 'updateConfigState', 'getLibrary', 'saveLibrary', 'addVersion', 'listVersions', 'getVersion']) {
    primary[method] = async (...args) => {
      const input = structuredClone(args)
      ctx.attempts.push([method, ...input])
      if (ctx.offline) {
        if (method === 'saveLibrary') return false
        throw new Error('EPERM')
      }
      return storage[method](...input)
    }
  }
  const backup = {
    async read(scope) { return structuredClone(snapshots.get(scope) ?? new Map()) },
    async put(scope, key, entry) {
      if (ctx.backupFailed) throw new Error('QuotaExceededError')
      if (!snapshots.has(scope)) snapshots.set(scope, new Map())
      snapshots.get(scope).set(key, structuredClone(entry))
    },
    async remove(scope, key) { snapshots.get(scope)?.delete(key) },
    close() {}
  }
  return Object.assign(ctx, createLbStore(primary, ns, { backup, timers }))
}

try {
  // 同名配置和资源库不能串窗。主存失败期间多次编辑，恢复后定时补写最后一份。
  const geo = open('geo'), ngso = open('ngso')
  for (const [ns, win, value] of [['geo', geo, 110], ['ngso', ngso, 80]]) {
    const { id } = seed(ns)
    await win.store.listConfigs(ns)
    win.offline = true
    for (const n of [1, value]) {
      assert.equal(await win.store.saveLibrary(ns, { sat: [{ id: String(n) }] }), true)
      assert.equal((await win.store.updateConfigState(ns, id, { state: state(n) })).ok, true)
    }
    assert.deepEqual(storage.listConfigs(ns)[0].state, state(0))
    await win.retry() // 仍然不可写，必须保留下一次重试
  }
  for (const [ns, win, value] of [['geo', geo, 110], ['ngso', ngso, 80]]) {
    win.offline = false
    win.attempts.length = 0
    await win.retry()
    assert.deepEqual(storage.listConfigs(ns)[0].state, state(value))
    assert.deepEqual(storage.getLibrary(ns), { sat: [{ id: String(value) }] })
    const writes = win.attempts.map(a => a[0]).filter(m => m === 'saveLibrary' || m === 'updateConfigState')
    assert.deepEqual(writes, ['saveLibrary', 'updateConfigState'])
    assert.equal(win.jobs.size, 0)
    if (ns === 'geo') assert.deepEqual(storage.listConfigs('ngso')[0].state, state(0))
    win.dispose()
  }

  // 离线创建、再编辑、离线重开，补写时复用同一 id。
  const first = open('regen')
  first.offline = true
  const created = await first.store.saveConfig('regen', { name: '新配置', state: state(1) })
  assert.ok(created.id)
  await first.store.updateConfigState('regen', created.id, { state: state(2) })
  first.dispose()
  assert.equal(first.jobs.size, 0)
  const next = open('regen')
  next.offline = true
  const restored = await next.store.listConfigs('regen')
  assert.deepEqual(restored.map(c => c.id), [created.id])
  assert.deepEqual(restored[0].state, state(2))
  next.offline = false
  await next.retry()
  assert.deepEqual(storage.listConfigs('regen').map(c => [c.id, c.state]), [[created.id, state(2)]])
  const creates = [...first.attempts, ...next.attempts].filter(a => a[0] === 'saveConfig')
  assert.deepEqual([...new Set(creates.map(a => a[2].id))], [created.id])
  next.dispose()

  // 两处写入同时失败须传递给关窗守卫。仅后备不可写时，主存可继续工作。
  const e2e = open('e2e')
  const { id } = seed('e2e')
  await e2e.store.listConfigs('e2e')
  e2e.offline = e2e.backupFailed = true
  await assert.rejects(e2e.store.updateConfigState('e2e', id, { state: state(5) }))
  await assert.rejects(e2e.store.saveLibrary('e2e', { sat: [] }))
  await assert.rejects(e2e.store.saveConfig('e2e', { name: '失败', state: state(6) }))
  e2e.offline = false
  assert.equal((await e2e.store.updateConfigState('e2e', id, { state: state(7) })).ok, true)
  assert.equal(await e2e.store.saveLibrary('e2e', { sat: [] }), true)
  assert.deepEqual(storage.listConfigs('e2e').map(c => c.state), [state(7)])
  assert.deepEqual(storage.getLibrary('e2e'), { sat: [] })
  e2e.dispose()

  // 补写前主窗口已删除原配置。gone 必须终止重试，离线重开也不再出现。
  const pending = open('geo')
  const [target] = await pending.store.listConfigs('geo')
  pending.offline = true
  await pending.store.updateConfigState('geo', target.id, { state: state(8) })
  storage.deleteConfig('geo', target.id)
  pending.offline = false
  await pending.retry()
  assert.equal(pending.jobs.size, 0)
  assert.deepEqual(storage.listConfigs('geo'), [])
  pending.dispose()
  const reopened = open('geo')
  reopened.offline = true
  assert.deepEqual(await reopened.store.listConfigs('geo'), [])
  reopened.dispose()

  // 历史也能在故障期间打开。补写须保持版本 id，不能让打开中的清单失效。
  const history = open('e2e')
  await history.store.listConfigs('e2e')
  history.offline = true
  const version = await history.store.addVersion('e2e', id, { state: state(15), kind: 'restore', hash: '15' })
  assert.deepEqual((await history.store.listVersions('e2e', id)).map(v => v.id), [version.id])
  assert.deepEqual((await history.store.getVersion('e2e', id, version.id)).state, state(15))
  history.dispose()
  const resumed = open('e2e')
  assert.deepEqual((await resumed.store.getVersion('e2e', id, version.id)).state, state(15))
  assert.equal(storage.listVersions('e2e', id)[0].t, version.t)
  // 内存里只改名，不能顺便把另一个窗口更改的内容写回旧值。
  await resumed.store.listConfigs('e2e')
  storage.updateConfigState('e2e', id, { state: state(30) })
  await resumed.store.saveConfig('e2e', { id, name: '改名' })
  assert.deepEqual(storage.listConfigs('e2e')[0].state, state(30))
  resumed.offline = true
  await resumed.store.updateConfigState('e2e', id, { state: state(40) })
  const pendingRecord = snapshots.get('e2e').get('config/' + id)
  pendingRecord.data.updatedAt = '2020-01-01T00:00:00Z'
  pendingRecord.pending.base = '2019-01-01T00:00:00Z'
  resumed.dispose()
  const newer = open('e2e')
  assert.deepEqual((await newer.store.listConfigs('e2e'))[0].state, state(30))
  const [archived] = storage.listVersions('e2e', id)
  assert.deepEqual(storage.getVersion('e2e', id, archived.id).state, state(40))
  newer.dispose()

  // 主文件损坏，.bak 比已提交的独立后备旧；两份 JSON 均损坏时也不丢本地编辑。
  const cfgFile = join(dir, 'configs.ngso.json')
  const old = JSON.parse(readFileSync(cfgFile, 'utf8'))
  old[0].state = state(-1)
  old[0].updatedAt = '2020-01-01T00:00:00Z'
  writeFileSync(cfgFile + '.bak', JSON.stringify(old))
  writeFileSync(cfgFile, '{')
  const recovered = open('ngso')
  assert.deepEqual((await recovered.store.listConfigs('ngso'))[0].state, state(80))
  const healthy = readFileSync(cfgFile, 'utf8')
  assert.deepEqual(JSON.parse(healthy)[0].state, state(80))
  recovered.dispose()
  writeFileSync(cfgFile, '{')
  writeFileSync(cfgFile + '.bak', 'null')
  const damaged = open('ngso')
  assert.deepEqual((await damaged.store.listConfigs('ngso'))[0].state, state(80))
  await damaged.store.updateConfigState('ngso', id, { state: state(90) })
  assert.equal(readFileSync(cfgFile, 'utf8'), '{')
  assert.equal(readFileSync(cfgFile + '.bak', 'utf8'), 'null')
  writeFileSync(cfgFile, healthy)
  await damaged.retry()
  assert.deepEqual(storage.listConfigs('ngso')[0].state, state(90))
  damaged.dispose()

  // 跨窗复制时目标有未提交改动，源窗口先关也能恢复。明确删除过的条目不能被重新并回。
  const src = open('geo'), dest = open('ngso')
  const targetLib = await dest.store.getLibrary('ngso')
  const copy = () => copyLibEntry(src, 'es', 'geo', 'ngso', { name: '站', form: { gain: '42' } })
  const a = await copy()
  await dest.store.saveLibrary('ngso', { ...targetLib, sat: [{ id: '修改' }] })
  assert.equal(storage.getLibrary('ngso').es[0].id, a.id)
  const before = await dest.store.getLibrary('ngso')
  src.offline = true
  const b = await copy()
  src.dispose()
  await dest.store.saveLibrary('ngso', { ...before, es: [] })
  assert.deepEqual((await dest.store.getLibrary('ngso')).es.map(c => c.id), [b.id])
  await dest.retry()
  assert.deepEqual(storage.getLibrary('ngso').es.map(c => c.id), [b.id])
  dest.dispose()

  // 空数组是主动删除，主文件和 .bak 均消失则应同时恢复已同步与待写的配置。
  const missing = open('regen')
  await missing.store.listConfigs('regen')
  const sibling = await missing.store.saveConfig('regen', { name: '同库', state: state(10) })
  missing.offline = true
  await missing.store.updateConfigState('regen', created.id, { state: state(20) })
  missing.dispose()
  rmSync(join(dir, 'configs.regen.json'))
  rmSync(join(dir, 'configs.regen.json.bak'))
  const restoredFile = open('regen')
  await restoredFile.store.listConfigs('regen')
  const rows = new Map(storage.listConfigs('regen').map(c => [c.id, c.state]))
  assert.deepEqual(rows.get(created.id), state(20))
  assert.deepEqual(rows.get(sibling.id), state(10))
  restoredFile.dispose()
  console.log('PASS  链路预算本地后备、自动补写与命名空间隔离')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
