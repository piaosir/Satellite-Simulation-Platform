// 标题栏搜索框的分区 / 参数行索引自测：抽取器对真实模板的不变量 + 生成文件与模板同步。运行：npm test
//
// 为什么测：索引是从 .vue 模板里按几条正则抽出来的（scripts/cmd-index.mjs），模板改个写法（标题 span 挪位、
// 参数行换类名、data-sec 漏打）抽取就悄悄少一块 —— 搜索框不报错，只是「字号 / 线粗」这类词突然搜不到。
// 这里钉住几处代表性的抽取结果，再校验落盘的 cmdIndex.data.js 没过期。
import fs from 'node:fs'
import path from 'node:path'
import url from 'node:url'
import { buildIndex, renderIndex, OUT_FILE } from '../../../scripts/cmd-index.mjs'

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '../../..')
let pass = 0, fail = 0
function ok(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (extra ? `  (${extra})` : ''))
  cond ? pass++ : fail++
}

const idx = buildIndex()
const by = (k) => idx.filter((s) => s.key === k)
const has = (k, label) => by(k).some((s) => s.items.some((i) => i.label === label))

ok('分区数量在合理范围', idx.length >= 40 && idx.length <= 200, String(idx.length))
ok('每个分区都有视图归属', idx.every((s) => s.view), idx.filter((s) => !s.view).map((s) => s.key).join(','))
ok('同一 key 不跨视图', new Set(idx.map((s) => s.key)).size === new Set(idx.map((s) => s.key + '@' + s.view)).size)
ok('标题不含插值 / 标签', idx.every((s) => !s.title || !/[<>{}]/.test(s.title)))
ok('参数行文本不含插值 / 标签', idx.every((s) => s.items.every((i) => !/[<>{}]/.test(i.label))))
ok('同一分区内参数行不重名', idx.every((s) => new Set(s.items.map((i) => i.label)).size === s.items.length))

// 代表性抽取结果（用户最先要搜的那几个词）
ok('边界线 → 线粗', has('geo-border', '线粗'))
ok('地名 → 字号', has('geo-name', '字号'))
ok('点标记 → 字号 / 描边', has('mk-points', '字号') && has('mk-points', '描边'))
ok('聚焦卫星 · 覆盖锥 → 母线线粗', has('foc-cone', '母线线粗'))
ok('宇宙空间 → 夜区颜色 / 星空亮度 / 晨昏线（复选项带 title 说明）', has('geo-space', '夜区颜色') && has('geo-space', '星空亮度') && by('geo-space')[0].items.some((i) => i.label === '晨昏线' && i.hint))
ok('复选项也入索引（显示波束名）', has('gxt-disp', '显示波束名'))
ok('行级 title 作说明', by('mk-points')[0].items.some((i) => i.label === '描边' && i.hint))
ok('时区设置归独立视图，包含高亮与时区条', by('view-tz')[0]?.view === 'tz' && has('view-tz', '高亮偏移') && has('view-tz', '时区条') && !by('geo-tz').length)
ok('宇宙空间归地图设置视图（原晨昏线分区 geo-term 已并入）', by('geo-space')[0] && by('geo-space')[0].view === 'geo' && !by('geo-term').length)
ok('轨道壳层（SatCovPanel）归对星覆盖分析', by('satcov-shell')[0] && by('satcov-shell')[0].view === 'satcov' && has('satcov-shell', '最低掠地高度') && has('satcov-shell', '显示壳层经纬网') && has('satcov-guides', '线宽'))
ok('设置窗按 settings 归档', by('set-quality')[0] && by('set-quality')[0].view === 'settings' && has('set-quality', '渲染分辨率'))
ok('视图顶部（分区前）的行挂到 <view>-top', has('constellation-top', '轨道类型'))
ok('波束地图视图首块有节头（2026-10-16 改为 BeamMapPanel.vue）：批次行归 gxt-sats', has('gxt-sats', '线宽') && has('gxt-sats', '填充不透明度') && by('gxt-sats')[0].view === 'gxt')
ok('动态标题的分区 title 为空', by('vis-list')[0] && by('vis-list')[0].title === null)

// 模板里每个 data-sec 都进了索引（漏一个就是一块搜不到）
for (const f of ['src/pages/ConstellationMap3D.vue', 'src/components/SatCovPanel.vue', 'src/components/BeamMapPanel.vue', 'src/components/SettingsModal.vue']) {
  const tpl = fs.readFileSync(path.join(ROOT, f), 'utf8')
  const keys = [...new Set([...tpl.matchAll(/data-sec="([a-z0-9-]+)"/g)].map((m) => m[1]))]
  const miss = keys.filter((k) => !by(k).length)
  ok(`${path.basename(f)} 的 data-sec 全部入索引`, !miss.length, miss.join(','))
}

// 宇宙空间子项：页面登记成带勾选的 geo.space.* 命令，App.vue 的 PAGE_ROWS 必须逐项排除同名参数行 ——
// 漏一项（2026-10-08 漏了「行星」），标题栏搜索就出两条同名结果
{
  const page = fs.readFileSync(path.join(ROOT, 'src/pages/ConstellationMap3D.vue'), 'utf8')
  const app = fs.readFileSync(path.join(ROOT, 'src/App.vue'), 'utf8')
  const m = /\.\.\.\[(\['stars'[\s\S]*?\])\]\s*\.map\(\(\[k, label, icon\]\) => sw\('geo\.space\.'/.exec(page)
  const labels = m ? [...m[1].matchAll(/\['[a-z]+', '([^']+)'/g)].map((x) => x[1]) : []
  const pr = /const PAGE_ROWS = new Set\(\[([^\]]*)\]/.exec(app)
  const rows = pr ? [...pr[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : []
  ok('卫星图只在视图菜单和工具栏提供，地图设置不再重复登记', !by('geo-imagery').length &&
    app.includes('it.imagerySettings') && page.includes('imagerySettings: true') &&
    /label: '卫星图'.*check: view.imagery.*run: toggleImagery/.test(app) &&
    /tip: '卫星图'.*on: view.imagery.*run: toggleImagery/.test(app) && !page.includes('space.img'))
  const menu = page.slice(page.indexOf('function mapViewItems()'), page.indexOf('function resetNameAll()'))
  ok('视图菜单与侧栏共用边界线预设及选中状态', menu.includes('options: BORDER_PRESETS') &&
    menu.includes('selected: borderPresetOn.value') && menu.includes('select: applyBorderPreset') &&
    page.includes('v-for="pr in BORDER_PRESETS"') && app.includes('@click="it.select(opt.k)"'))
  ok('视图菜单提供经纬网、2D 图框及统一设置', app.includes('view.mapItems?.()') &&
    ['经纬网', '2D 经纬图框', '经纬网与图框设置…'].every(label => menu.includes("label: '" + label + "'")))
  ok('边界线和投影不再收录网格及图框参数', !has('geo-border', '间隔') &&
    ['间隔', '标注', '底色'].every(label => !has('geo-proj', label)))
  const videoPanel = fs.readFileSync(path.join(ROOT, 'src/components/VideoExportPanel.vue'), 'utf8')
  const videoExport = fs.readFileSync(path.join(ROOT, 'src/viz/video/useVideoExport.js'), 'utf8')
  ok('视频和图片取景沿用视图的经纬图框', page.includes('geoFrame: mapFrameCfg') &&
    videoExport.includes('host.geoFrame') && !videoPanel.includes('S.geo.') && !videoExport.includes('S.geo.'))
  const miss = labels.filter((l) => !rows.includes(l))
  ok('宇宙空间子项：页面登记的每一项 PAGE_ROWS 都排除了（不出两条同名结果）', labels.length === 7 && !labels.includes('地球影像') && !miss.length, miss.length ? '漏 ' + miss.join(',') : labels.length + ' 项')
  ok('宇宙空间子项：PAGE_ROWS 里没有页面不登记的多余项', rows.every((l) => labels.includes(l)), rows.filter((l) => !labels.includes(l)).join(','))
}

// 落盘文件与模板同步（过期 = 有人改了模板没跑 dev/build，也没手动 node scripts/cmd-index.mjs）
let cur = ''
try { cur = fs.readFileSync(path.join(ROOT, OUT_FILE), 'utf8') } catch { /* 缺文件也算过期 */ }
ok('cmdIndex.data.js 与模板同步（过期请跑 node scripts/cmd-index.mjs）', cur === renderIndex(idx))

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
