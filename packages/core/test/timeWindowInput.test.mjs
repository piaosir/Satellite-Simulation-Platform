// 起止时刻输入（src/shared/timeWindowInput.js）+ 三处起止时刻可自定义的接线（星间链路距离工具 / 干扰分析 NGSO / 工作台分析）。
// 运行：node packages/core/test/timeWindowInput.test.mjs
//   ① inputText / parseInput：UTC / 本机 / 固定偏移三种档位读写互逆（到分）、带秒的值也认
//   ② 半截年份不认：Chromium 的 datetime-local 每改一段发一次 change，年份敲到一半是 0002 / 0020 / 0202 —— 一律 NaN
//      （否则 0–99 年被当成 19xx）；按键序列模拟：只有敲完的那一下被收下
//   ③ 结束时刻 ⇄ 时长：endFromHours / hoursFromEnd（须晚于起始、上限可选）
//   ④ 三处界面：起止两个框都在、结束框改时长、失焦回到实际生效的值、起始缺省取时间轴此刻且不随配置存盘
import { readFileSync } from 'node:fs'
import { inputText, parseInput, endFromHours, hoursFromEnd, MIN_INPUT_YEAR } from '../../../src/shared/timeWindowInput.js'

let pass = 0, fail = 0
const ok = (cond, msg, extra) => { console.log((cond ? 'PASS' : 'FAIL') + '  ' + msg + (extra ? `  (${extra})` : '')); cond ? pass++ : fail++ }
const src = (p) => readFileSync(new URL('../../../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

// ① 读写
const T = Date.UTC(2026, 9, 7, 2, 30, 0)
ok(inputText(T, 'utc') === '2026-10-07T02:30', 'inputText UTC')
ok(inputText(T, 480) === '2026-10-07T10:30' && inputText(T, -300) === '2026-10-06T21:30', 'inputText 固定偏移（UTC+8 / UTC−5）')
const d = new Date(T), p2 = (n) => String(n).padStart(2, '0')
ok(inputText(T, 'local') === `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`, 'inputText 本机＝本机墙钟')
ok(inputText(NaN, 'utc') === '' && inputText(undefined) === '', 'inputText 无效给空串')
ok(parseInput('2026-10-07T02:30', 'utc') === T, 'parseInput UTC')
ok(parseInput('2026-10-07T10:30', 480) === T && parseInput('2026-10-06T21:30', -300) === T, 'parseInput 固定偏移')
ok(parseInput('2026-10-07T10:30', 'local') === new Date(2026, 9, 7, 10, 30).getTime(), 'parseInput 本机')
ok(parseInput('2026-10-07T02:30:45', 'utc') === T + 45000, '带秒的值也认')
let rt = true
for (const m of ['utc', 'local', 480, -300, 345]) for (const t of [T, T + 123456789, Date.UTC(2027, 1, 28, 23, 59, 59)]) if (parseInput(inputText(t, m), m) !== Math.floor(t / 60000) * 60000) rt = false
ok(rt, '各档位读写互逆（到分）')

// ② 半截年份
ok(MIN_INPUT_YEAR === 1000, '年份下限 1000')
ok(['0002-10-07T10:30', '0020-10-07T10:30', '0202-10-07T10:30', '0999-12-31T23:59'].every((v) => Number.isNaN(parseInput(v, 'utc')) && Number.isNaN(parseInput(v, 'local'))), '半截年份 0002 / 0020 / 0202 / 0999 → NaN（不被当 19xx）')
ok(parseInput('1999-12-31T23:59', 'utc') === Date.UTC(1999, 11, 31, 23, 59), '1999 年照收')
ok([null, undefined, '', 'abc', '2026-10-07', '2026/10/07 10:30'].every((v) => Number.isNaN(parseInput(v, 'utc'))), '空 / 只有日期 / 别的格式 → NaN')
// 按键序列模拟：结束框的年份段从 2026 改成 2027（起始 2026-10-07 00:00Z，原时长 24 h）
{
  const t0 = Date.UTC(2026, 9, 7, 0, 0)
  let hours = 24
  const setEnd = (v) => { const h = hoursFromEnd(t0, parseInput(v, 'utc')); if (Number.isFinite(h)) hours = h }
  const seen = []
  for (const v of ['0002-10-08T00:00', '0020-10-08T00:00', '0202-10-08T00:00', '2027-10-08T00:00']) { setEnd(v); seen.push(hours) }
  ok(seen.join() === [24, 24, 24, (Date.UTC(2027, 9, 8) - t0) / 3600e3].join(), '逐键：半截年份不动时长，敲完的那一下才收', seen.join(' → '))
  hours = 24
  for (const v of ['2026-10-01T00:00', '2026-10-15T00:00']) setEnd(v)   // 日段先敲 1（早于起始，不收）再敲 5
  ok(hours === 8 * 24, '逐键：日段中途早于起始的那一下不收，敲完才收', hours + ' h')
}

// ③ 结束时刻 ⇄ 时长
ok(endFromHours(T, 6) === T + 6 * 3600e3 && endFromHours(T, '1.5') === T + 1.5 * 3600e3, 'endFromHours')
ok([0, -1, NaN, 'x'].every((h) => Number.isNaN(endFromHours(T, h))) && Number.isNaN(endFromHours(NaN, 6)), 'endFromHours 时长 ≤ 0 / 无效 → NaN')
ok(hoursFromEnd(T, T + 90 * 60000) === 1.5, 'hoursFromEnd')
ok(Number.isNaN(hoursFromEnd(T, T)) && Number.isNaN(hoursFromEnd(T, T - 1)), '结束不晚于起始 → NaN（保持原时长）')
ok(Number.isNaN(hoursFromEnd(T, T + 721 * 3600e3, 720)) && hoursFromEnd(T, T + 720 * 3600e3, 720) === 720, '上限：恰好等于上限收，超过 → NaN')
ok(Number.isNaN(hoursFromEnd(NaN, T)) && Number.isNaN(hoursFromEnd(T, NaN)), '起止任一无效 → NaN')

// ④ 界面接线
const ISL = src('src/components/LbIslRangeTool.vue')
const wall = src('src/components/WallTimeInput.vue')
ok(ISL.includes('inputText, endFromHours, hoursFromEnd') && wall.includes('inputCandidates(v, props.tz)'), '星间距离工具：共用编辑器')
ok(ISL.includes('<WallTimeInput :value="t0Local" tz="local" step="60"') && ISL.includes('@commit="origin=$event"'), '星间距离工具起点')
ok(ISL.includes('<WallTimeInput :value="t1Local" tz="local" step="60"') && ISL.includes('@commit="setEnd"'), '星间距离工具终点')
ok(ISL.includes('hoursFromEnd(origin.value, ms)') && ISL.includes('if (Number.isFinite(h)) hours.value = h'), '星间距离工具终点换算')


ok(/<input v-model\.lazy="hoursText"[^>]*@blur="\$event\.target\.value = hoursText"/.test(ISL) && !/<select v-model\.number="hours"/.test(ISL), '星间距离工具：时长可任填（不再只有 1 h–3 天几档）')
ok(ISL.includes("if (!(hours.value > 0) || hours.value > MAX_HOURS) { err.value = '时长须大于 0 且不超过 720 h'; return }") && ISL.includes('const MAX_HOURS = 720'), '星间距离工具：时长上限 720 h 在「计算」时报出')
ok(ISL.includes('new Date(origin.value).toISOString()') && ISL.includes('if (invalid.start || invalid.end)'), '星间距离工具无效时不计算')

const CI = src('src/ci/CiApp.vue'), CIJ = src('src/ci/useInterference.js')
ok(/<label>起始时刻<\/label><input class="ci" type="datetime-local" :value="ngsoStartText" @change="setNgsoStart\(\$event\.target\.value\)" @blur="\$event\.target\.value = ngsoStartText" \/><span class="u">UTC<\/span>/.test(CI), '干扰分析：起始时刻框（UTC）')
ok(/<button class="ci-btn" title="起始时刻取时间轴当前时刻" @click="I\.ngsoStartNow\(\)">此刻<\/button>/.test(CI), '干扰分析：「此刻」')
ok(/<div v-if="\(ngso\.epochs\.mode \|\| 'single'\) === 'single'" class="srow wide"[^>]*><label>结束时刻<\/label><input class="ci" type="datetime-local" :value="ngsoEndText" @change="setNgsoEnd\(\$event\.target\.value\)" @blur="\$event\.target\.value = ngsoEndText" \/>/.test(CI), '干扰分析：结束时刻框只在单历元档出现（多历元每个历元各开一窗、回归周期档时窗另定）')
ok(CI.includes("function setNgsoEnd(v) { const h = hoursFromEnd(ngsoT0(), parseInput(v, 'utc')); if (Number.isFinite(h)) ngso.horizonH = +h.toFixed(6) }"), '干扰分析：改结束时刻＝改时窗')
ok(CIJ.includes('startIso: minuteIso(sceneNowMs()),') && CIJ.includes('function ngsoStartNow() { ngso.startIso = minuteIso(sceneNowMs()) }') && /computeNgso, cancelNgso, estimateNgso, loadRainCdf, ngsoStartNow,/.test(CIJ), '干扰分析：起始缺省取时间轴此刻（取整分），「此刻」再取一次')
ok(!/startIso: ngso\.startIso/.test(CIJ) && !/ngso: \{[^}\n]*startIso/.test(CIJ), '干扰分析：起始时刻不随配置存盘（每次打开取时间轴此刻）')
ok(CIJ.includes('const startMs = ngso.startIso ? Date.parse(ngso.startIso) : sceneNowMs()'), '干扰分析：计算按框里的起始时刻')

const ANA = src('src/model/AnalysisTab.vue')
ok(ANA.includes('inputText, endFromHours, hoursFromEnd') && !ANA.includes('function parseT('), '工作台分析共用读写')
ok(ANA.includes('<WallTimeInput class="ci ana-t0" :tz="W.tz" step="60" :value="t1Text" @commit="setT1"'), '工作台终点按显示档提交')
ok(ANA.includes('hoursFromEnd(W.t0, v, 8760)'), '工作台终点换算上限')
ok(ANA.includes('function setT0(t) { if (!Number.isFinite(t)) return; W.t0 = t; ana.invalidate() }'), '工作台无效起点不收')
const { inputCandidates } = await import('../../../src/shared/timeWindowInput.js')
const ny = 'America/New_York'
ok(inputCandidates('2026-03-08T02:30', ny).length===0, '纽约春季缺口')
ok(inputCandidates('2026-11-01T01:30', ny).join() === [Date.UTC(2026,10,1,5,30),Date.UTC(2026,10,1,6,30)].join(), '纽约秋季双解')
const lord = inputCandidates('2026-04-05T01:45', 'Australia/Lord_Howe')
ok(lord.length === 2 && lord[1]-lord[0] === 1800000,'半小时回拨')
ok(parseInput('1970-01-01T00:00','utc')===0, '时刻零')
ok(parseInput('2027-01-01T00:15',345)===Date.UTC(2026,11,31,18,30),'跨年')

console.log(`\n${pass} pass, ${fail} fail`)
if (fail) process.exit(1)
