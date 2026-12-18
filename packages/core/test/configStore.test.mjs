// 配置库按工作台命名空间分家（configs.<ns>.json）+ 旧 configs.json 一次性迁移。
// 动的是用户存量数据，故这套断言盯死三件事：① 迁移前后各窗看到的列表逐条不变；
// ② 旧文件只读不改（回滚兜底）；③ 一个窗口的写入不碰另一个窗口的库。
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'

const require = createRequire(import.meta.url)
let pass = 0
const ok = (cond, msg) => { assert.ok(cond, msg); pass++ }
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); pass++ }
const strict = { strict: true }
const withSource = { strict: true, withSource: true }

// 每个用例一份干净数据目录：storage 的 baseDir 只解析一次，故 storage 也要跟着重新 require
function freshStore(legacy) {
  const dir = mkdtempSync(join(tmpdir(), 'satsim-cfg-'))
  process.env.SATSIM_DATA_DIR = dir
  if (legacy) writeFileSync(join(dir, 'configs.json'), JSON.stringify(legacy, null, 2))
  delete require.cache[require.resolve('../../../electron/services/storage.js')]
  return { dir, storage: require('../../../electron/services/storage.js') }
}
const readNs = (dir, ns) => JSON.parse(readFileSync(join(dir, `configs.${ns}.json`), 'utf8'))

// 五体制混装的旧库，含各窗口迁移前 loadConfigs 会认领的每一种形态
const LEGACY = [
  { id: 'g-folder', type: 'folder', name: 'GEO 分组', orbitType: 'GEO' },
  { id: 'g1', name: 'GEO 显式', parentId: 'g-folder', state: { orbitType: 'GEO', rows: [1] } },
  { id: 'g2', name: 'GEO 遗留无 orbitType', state: { rows: [2] } },           // 老配置：无 orbitType ⇒ GEO
  { id: 'g3', name: '早期空壳', params: {} },                                  // 无 state ⇒ 也落 GEO（照抄现状）
  { id: 'n-folder', type: 'folder', name: 'NGSO 分组', orbitType: 'NGSO' },
  { id: 'n1', name: 'NGSO 配置', parentId: 'n-folder', state: { orbitType: 'NGSO' } },
  { id: 'r1', name: '再生式配置', state: { orbitType: 'REGEN' } },
  { id: 'e-folder', type: 'folder', name: '端到端分组', orbitType: 'E2E' },
  { id: 'e1', name: '端到端配置', parentId: 'e-folder', state: { orbitType: 'E2E' } },
  { id: 'x1', name: '跨库孤儿', parentId: 'n-folder', state: { orbitType: 'E2E' } },   // 父级在别的库里
  { id: 'w1', name: '雨衰配置', state: { orbitType: 'RAIN' } }
]

// —— ① 迁移：逐条归位，与各窗口原过滤规则一致 ——
{
  const { dir, storage } = freshStore(LEGACY)
  const initial = storage.listConfigs('geo', withSource)
  eq(initial.value.map((c) => c.id), ['g-folder', 'g1', 'g2', 'g3'], 'GEO 白名单：显式 + 无 orbitType + 无 state 三种都收')
  eq(initial, { value: storage.listConfigs('geo'), fromBackup: false, missing: false }, '从迁移后的主文件读配置时可查询来源')
  eq(storage.listConfigs('ngso').map((c) => c.id), ['n-folder', 'n1'], 'NGSO 只收自己那批')
  eq(storage.listConfigs('regen').map((c) => c.id), ['r1'], '再生式只收自己那批')
  eq(storage.listConfigs('e2e').map((c) => c.id), ['e-folder', 'e1', 'x1'], '端到端只收自己那批')
  eq(storage.listConfigs('rain').map((c) => c.id), ['w1'], '雨衰只收自己那批')

  // 归属之和 = 旧库全量：一条都不许在拆分中蒸发
  const total = ['geo', 'ngso', 'regen', 'e2e', 'rain'].reduce((n, ns) => n + storage.listConfigs(ns).length, 0)
  eq(total, LEGACY.length, '拆分无损：五库条目数之和等于旧库')

  // 跨库的 parentId 必须清空，否则在新文件里是悬空引用
  eq(storage.listConfigs('e2e').find((c) => c.id === 'x1').parentId, null, '跨库 parentId 清成 null')
  eq(storage.listConfigs('e2e').find((c) => c.id === 'e1').parentId, 'e-folder', '同库 parentId 原样保留')

  // 旧文件只读不动
  eq(JSON.parse(readFileSync(join(dir, 'configs.json'), 'utf8')), LEGACY, '旧 configs.json 未被改写（回滚兜底）')
  rmSync(dir, { recursive: true, force: true })
}

// —— ② 迁移只做一次：新库里删掉的条目不会被下次访问从旧库补回来 ——
{
  const { dir, storage } = freshStore(LEGACY)
  storage.deleteConfig('geo', 'g2')
  eq(storage.listConfigs('geo').map((c) => c.id), ['g-folder', 'g1', 'g3'], '删除生效')
  delete require.cache[require.resolve('../../../electron/services/storage.js')]
  const again = require('../../../electron/services/storage.js')
  eq(again.listConfigs('geo').map((c) => c.id), ['g-folder', 'g1', 'g3'], '重启后不重迁：已删的不复活')
  rmSync(dir, { recursive: true, force: true })
}

// —— ③ 主文件不在但 .bak 在：不许重迁盖掉可恢复的那份 ——
{
  const { dir, storage } = freshStore(LEGACY)
  storage.saveConfig('geo', { name: '新配置' })                    // 触发一次写，产出 .bak
  const f = join(dir, 'configs.geo.json')
  const kept = JSON.parse(readFileSync(f, 'utf8'))
  writeFileSync(f + '.bak', JSON.stringify(kept))
  rmSync(f)
  delete require.cache[require.resolve('../../../electron/services/storage.js')]
  const again = require('../../../electron/services/storage.js')
  eq(again.listConfigs('geo').map((c) => c.id), kept.map((c) => c.id), '主文件缺失时走 .bak 恢复，而非重迁旧库')
  rmSync(dir, { recursive: true, force: true })
}

// —— ④ 库间隔离：一个工作台的增删移不碰另一个 ——
{
  const { dir, storage } = freshStore(LEGACY)
  const before = storage.listConfigs('ngso')
  storage.saveConfig('geo', { name: 'GEO 新增' })
  storage.moveItem('geo', 'g1', null, null, 'inside')
  storage.deleteFolder('geo', 'g-folder')
  eq(storage.listConfigs('ngso'), before, 'GEO 的增/移/级联删除后 NGSO 库逐条不变')

  // 级联删除只清本库子树
  ok(!storage.listConfigs('geo').some((c) => c.id === 'g-folder'), '文件夹已删')
  ok(storage.listConfigs('ngso').some((c) => c.id === 'n-folder'), '同名概念的 NGSO 文件夹不受牵连')
  rmSync(dir, { recursive: true, force: true })
}

// —— ⑤ 未知命名空间抛错，绝不静默落到某一份库 ——
{
  const { dir, storage } = freshStore(LEGACY)
  assert.throws(() => storage.listConfigs('geo2'), /未知的配置命名空间/, '未知 ns 抛错'); pass++
  assert.throws(() => storage.saveConfig(undefined, { name: 'x' }), /未知的配置命名空间/, 'ns 缺省也抛错'); pass++
  rmSync(dir, { recursive: true, force: true })
}

// —— ⑥ 全新安装（无旧库）：各库为空且不产生垃圾文件 ——
{
  const { dir, storage } = freshStore(null)
  eq(storage.listConfigs('e2e'), [], '无旧库时为空列表')
  eq(storage.listConfigs('e2e', strict), [], '严格读取能区分空配置库和读取失败')
  eq(storage.getLibrary('geo', strict), null, '严格读取能区分空资源库和读取失败')
  eq(storage.listConfigs('e2e', withSource), { value: [], fromBackup: false, missing: true }, '空配置库不标记回退')
  eq(storage.getLibrary('geo', withSource), { value: null, fromBackup: false, missing: true }, '空资源库不标记回退')
  ok(!existsSync(join(dir, 'configs.e2e.json')), '只读不写：未落盘空文件')
  storage.saveConfig('e2e', { name: '第一份' })
  eq(storage.listConfigs('e2e').length, 1, '首次写入时自然创建')
  rmSync(dir, { recursive: true, force: true })
}

// —— ⑦ 跨库总览（主窗口配置管理页）——
{
  const { dir, storage } = freshStore(LEGACY)
  const all = storage.listAllConfigs()
  eq(all.map((g) => g.ns), ['geo', 'ngso', 'regen', 'e2e', 'rain', 'ssa', 'sun', 'ci', 'pfd'], '总览按固定顺序给出九个命名空间（ci / pfd 2026-10-15 起有配置列表）')
  // ssa / sun 都是拆库之后才有的工作台：旧 configs.json 里不可能有它们的条目，迁移必然拆出空表
  eq(all.find((g) => g.ns === 'ssa').items.length, 0, '空间态势库从旧库迁不出任何条目')
  eq(all.find((g) => g.ns === 'sun').items.length, 0, '日凌库从旧库迁不出任何条目')
  eq(all.reduce((n, g) => n + g.items.length, 0), LEGACY.length, '总览覆盖全部条目')
  rmSync(dir, { recursive: true, force: true })
}

// —— ⑧ 回退后再写不能把损坏的主文件轮换进 .bak；下一次正常写才轮换 ——
for (const ns of ['geo', 'ngso', 'regen', 'e2e']) {
  const { dir, storage } = freshStore(null)
  try {
    const f = join(dir, `configs.${ns}.json`)
    const { id } = storage.saveConfig(ns, { name: '原配置', state: { value: 1 } })
    storage.updateConfigState(ns, id, { state: { value: 2 } })
    const backup = readFileSync(f + '.bak', 'utf8')
    writeFileSync(f, ns === 'geo' ? '[{' : '{}')
    eq(storage.listConfigs(ns, strict)[0].state, { value: 1 }, ns + ' 从完好备份读取')
    eq(storage.listConfigs(ns, withSource), { value: storage.listConfigs(ns), fromBackup: true, missing: false }, ns + ' 可识别备份来源')
    ok(storage.updateConfigState(ns, id, { state: { value: 3 } }).ok, ns + ' 从备份恢复后可继续写入')
    eq(readFileSync(f + '.bak', 'utf8'), backup, ns + ' 备份逐字不变')
    eq(readNs(dir, ns)[0].state, { value: 3 }, ns + ' 新内容已落入主文件')
    storage.updateConfigState(ns, id, { state: { value: 4 } })
    eq(JSON.parse(readFileSync(f + '.bak', 'utf8'))[0].state, { value: 3 }, ns + ' 正常写入继续轮换备份')
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// —— ⑨ 资源库各分区、同配置的多档版本均可从备份继续写 ——
{
  const { dir, storage } = freshStore(null)
  try {
    const lib = join(dir, 'library.json')
    storage.saveLibrary('ngso', { sat: [{ id: 's1' }] })
    storage.saveLibrary('geo', { es: [] })
    const backup = readFileSync(lib + '.bak', 'utf8')
    writeFileSync(lib, '[]')
    eq(storage.getLibrary('ngso', strict), { sat: [{ id: 's1' }] }, '严格读取也允许回退到完好备份')
    eq(storage.getLibrary('ngso', withSource), { value: storage.getLibrary('ngso'), fromBackup: true, missing: false }, '识别资源库备份来源')
    ok(storage.saveLibrary('geo', { es: [{ id: 'e1' }] }), '资源库主文件错型时恢复')
    eq(storage.getLibrary('ngso'), { sat: [{ id: 's1' }] }, '恢复时保留其他分区')
    eq(storage.getLibrary('geo'), { es: [{ id: 'e1' }] }, '当前分区写入成功')
    eq(storage.getLibrary('geo', withSource), { value: storage.getLibrary('geo'), fromBackup: false, missing: false }, '识别资源库主文件来源')
    eq(readFileSync(lib + '.bak', 'utf8'), backup, '资源库完好备份不被覆盖')

    const ver = join(dir, 'versions', 'geo', 'g1.json')
    const first = storage.addVersion('geo', 'g1', { state: { value: 1 } })
    storage.addVersion('geo', 'g1', { state: { value: 2 } })
    const old = readFileSync(ver + '.bak', 'utf8')
    writeFileSync(ver, '[null]')
    const last = storage.addVersion('geo', 'g1', { state: { value: 3 } })
    eq(storage.listVersions('geo', 'g1').map(v => v.id), [last.id, first.id], '追加时保留可恢复的旧版本')
    eq(readFileSync(ver + '.bak', 'utf8'), old, '历史版本备份不被覆盖')
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// —— ⑩ 主文件不可用、备份也坏了：保留原件，按既有接口返回失败 ——
{
  const { dir, storage } = freshStore(null)
  try {
    const cfg = join(dir, 'configs.geo.json')
    const lib = join(dir, 'library.json')
    const ver = join(dir, 'versions', 'geo', 'g1.json')
    storage.addVersion('geo', 'g1', { state: { value: 1 } })
    for (const f of [cfg, lib, ver]) {
      writeFileSync(f, 'null')
      writeFileSync(f + '.bak', '{')
    }
    eq(storage.listConfigs('geo'), [], '默认读取损坏配置库仍返回空列表')
    eq(storage.getLibrary('geo'), null, '默认读取损坏资源库仍返回 null')
    assert.throws(() => storage.listConfigs('geo', strict), /均无法读取/); pass++
    assert.throws(() => storage.getLibrary('geo', strict), /均无法读取/); pass++
    assert.throws(() => storage.listConfigs('geo', withSource), /均无法读取/); pass++
    assert.throws(() => storage.getLibrary('geo', withSource), /均无法读取/); pass++
    eq(storage.saveConfig('geo', { name: '新配置' }), null, '创建配置失败回 null')
    const r = storage.updateConfigState('geo', 'g1', { state: { value: 2 } })
    ok(r.ok === false && r.error && !r.gone, '自动保存不能误报配置已删除')
    eq(storage.saveLibrary('geo', { es: [] }), false, '资源库失败回 false')
    eq(storage.addVersion('geo', 'g1', { state: { value: 2 } }), null, '版本失败回 null')
    for (const f of [cfg, lib, ver]) {
      eq(readFileSync(f, 'utf8'), 'null', '保留损坏的主文件')
      eq(readFileSync(f + '.bak', 'utf8'), '{', '保留损坏的备份')
    }
    rmSync(cfg)
    assert.throws(() => storage.listConfigs('geo', strict), /均无法读取/); pass++
    eq(storage.saveConfig('geo', { name: '新配置' }), null, '主文件缺失，备份损坏仍拒写')
    ok(!existsSync(cfg), '不把备份损坏当成首次安装')
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// —— ⑪ 模拟刷盘、备份复制中途报错 ——
{
  const { dir, storage } = freshStore(null)
  const fs = require('node:fs')
  const originalCopy = fs.copyFileSync
  const originalWrite = fs.writeFileSync
  try {
    const f = join(dir, 'configs.geo.json')
    const { id } = storage.saveConfig('geo', { name: '测试', state: { value: 1 } })
    storage.updateConfigState('geo', id, { state: { value: 2 } })
    const backup = readFileSync(f + '.bak', 'utf8')
    fs.writeFileSync = (path, data, opts) => {
      originalWrite(path, data, opts)
      if (path === f + '.tmp' && opts?.flush) throw new Error('模拟刷盘失败')
    }
    assert.throws(() => storage.updateConfigState('geo', id, { state: { value: 3 } }), /模拟刷盘失败/); pass++
    eq(readNs(dir, 'geo')[0].state, { value: 2 }, '刷盘失败不替换主文件')
    eq(readFileSync(f + '.bak', 'utf8'), backup, '刷盘失败不轮换备份')
    ok(!existsSync(f + '.tmp'), '刷盘失败清理临时文件')
    fs.writeFileSync = originalWrite
    fs.copyFileSync = (_src, dest) => { originalWrite(dest, '['); throw new Error('模拟复制中断') }
    ok(storage.updateConfigState('geo', id, { state: { value: 4 } }).ok, '备份复制失败不阻断主文件写入')
    eq(readFileSync(f + '.bak', 'utf8'), backup, '复制失败不截断已有备份')
    ok(!existsSync(f + '.bak.tmp'), '复制失败删除残缺的备份临时文件')
  } finally {
    fs.writeFileSync = originalWrite
    fs.copyFileSync = originalCopy
    rmSync(dir, { recursive: true, force: true })
  }
}

// —— ⑫ 跨工作台复制与原窗口整库保存交错：保留外部新增，已知条目的删改由原窗口决定 ——
{
  const { dir, storage } = freshStore(null)
  try {
    const groups = ['es', 'sat', 'carrier']
    const initial = { seq: { sat: 9 } }, knownIds = {}, edited = { seq: { sat: 10 } }, expected = { seq: { sat: 10 } }
    for (const kind of groups) {
      initial[kind] = [{ id: 'keep' }, { id: 'delete' }, { name: '无编号' }]
      knownIds[kind] = ['keep', 'delete']
      edited[kind] = [{ id: 'keep', name: '修改' }, { id: 'same', name: '本地编辑' }]
      expected[kind] = [...edited[kind], { id: 'first', kind }, { id: 'second', kind }]
    }
    storage.saveLibrary('geo', initial)
    storage.saveLibrary('ngso', { sat: [{ id: 'other' }] })
    const append = (kind, entry) => storage.saveLibrary('geo', { seq: {}, sat: [] }, { append: { kind, entry } })
    for (const kind of groups) {
      eq(append(kind, { id: 'first', kind }), true, kind + ' 跨窗追加')
      eq(append(kind, { id: 'first', name: '重试' }), true, kind + ' 重复追加也成功')
      eq(append(kind, { id: 'second', kind }), true, kind + ' 第二次追加')
      eq(append(kind, { id: 'same', name: '较早的副本' }), true, kind + ' 追加随后被本地编辑的条目')
      eq(storage.getLibrary('geo')[kind], [...initial[kind], { id: 'first', kind }, { id: 'second', kind }, { id: 'same', name: '较早的副本' }], kind + ' 追加幂等，保留顺序和原条目')
    }
    eq(storage.getLibrary('geo').seq, initial.seq, '追加忽略过期整库快照')
    for (const [kind, entry] of [['unknown', { id: 'x' }], ['sat', null], ['es', {}], ['carrier', { id: ' ' }], ['sat', { id: {} }]]) {
      eq(append(kind, entry), false, '非法分组或编号拒写')
    }
    eq(storage.saveLibrary('geo', edited, { knownIds }), true, '整库保存成功')
    eq(storage.getLibrary('geo'), expected, '外部新增条目按序保留，已知删除不复活，同编号采用本地值')
    eq(storage.saveLibrary('geo', edited, { knownIds }), true, '重试整库保存')
    eq(storage.getLibrary('geo'), expected, '重试不会重复插入')
    eq(storage.getLibrary('ngso'), { sat: [{ id: 'other' }] }, '跨窗操作不改其他分区')
    eq(storage.saveLibrary('geo', { es: [] }, {}), true, '无选项保持原有整库替换行为')
    eq(storage.getLibrary('geo'), { es: [] }, '普通保存没有隐式合并')
    eq(storage.saveLibrary('regen', null, { append: { kind: 'es', entry: { id: 'new' } } }), true, '空分区也可追加')
    eq(storage.getLibrary('regen'), { es: [{ id: 'new' }] }, '仅创建指定分组')
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

console.log(`configStore: ${pass} 项断言全部通过`)
