// 在项目根目录运行 node docs/research/sun-outage-20261215/flux.cjs。仅读本地文件。
// 2005–2025 年共 42 季，按 IPC 的分点日取内置快照 F10.7，与 NoRP 同日、同频总流量比较。
// NoRP 与谱模型训练集有重叠，快照含事后月均，日流量也不等于事件瞬间流量。
// 此实验只度量输入变化对模型窗口的影响，不能验证实站失锁时长或未来预报误差。
const fs = require('node:fs')
const path = require('node:path')
const so = require('../../../packages/core/utils/sunOutageCalculator.js')
const { f107For } = require('../../../packages/core/utils/solarFluxPick.js')
const snapshot = require('../../../resources/space-weather/solar-flux.json')
const station = { lat: 39.9042, lon: 116.4074, satLon: 110.5, diameter: 2.4, degThreshold: 1 }
const input = path.join(__dirname, '../solar-flux-fit/norp')
const observations = new Map()
for (const file of fs.readdirSync(input).filter(f => /^nbym\d{4}$/.test(f))) {
  for (const line of fs.readFileSync(path.join(input, file), 'utf8').split(/\r?\n/)) {
    if (!/^\d{4}-\d\d-\d\d\s+/.test(line)) continue
    const [date, , , s375, s94, s17] = line.trim().split(/\s+/)
    observations.set(date, { 3.75: Number(s375), 9.4: Number(s94), 17: Number(s17) })
  }
}

function stats(values) {
  const n = values.length
  if (!n) throw new Error('无有效样本')
  const sorted = values.slice().sort((a, b) => a - b)
  return { n, mean: values.reduce((a, b) => a + b, 0) / n, p95: sorted[Math.floor(0.95 * n)] }
}

function durations(params) {
  const r = so.calculateSunOutage(params)
  if (r.error) throw new Error(r.message)
  return new Map(r.dailyResults.map(day => [day.date, day.durationSec]))
}

function replay(freq, sysTemp) {
  const fluxErrors = [], timeErrors = [], added = [], removed = [], sources = {}
  let worst = null
  for (let year = 2005; year <= 2025; year++) {
    for (const season of ['vernal', 'autumnal']) {
      const eq = so.equinoxDateOf(year, season)
      const { f107, source } = f107For(snapshot, eq)
      sources[source] = (sources[source] || 0) + 1
      const modelSfu = so.solarFluxAt(freq, f107)
      const params = { ...station, year, season, customFreq: freq, sysTemp, f107 }
      const days = []
      for (let offset = -30; offset <= 30; offset++) {
        const ms = Date.parse(eq) + offset * 86400000
        const date = new Date(ms).toISOString().slice(0, 10)
        const obsSfu = observations.get(date)?.[freq]
        if (!(obsSfu > 0)) continue
        if (Math.abs(offset) <= 20) fluxErrors.push(100 * Math.abs(modelSfu / obsSfu - 1))
        // 固定同一光学盘与频率，等效亮温正比于总流量。
        const solarTemp = so.solarTempAt(freq, f107, so.sunDiamDegAt(ms)) * obsSfu / modelSfu
        days.push({ date, obsSfu, solarTemp })
      }
      if (!days.length) continue
      const base = durations(params)
      // 固定几何时，亮温越高，窗口越宽。用当季最高观测亮温确定候选日，保留可能新增的窗口。
      const envelope = durations({ ...params, solarTemp: Math.max(...days.map(d => d.solarTemp)) })
      for (const { date, obsSfu, solarTemp } of days) {
        if (!base.has(date) && !envelope.has(date)) continue
        // 通过公开接口重算整季，仅提取被覆盖亮温对应的 UTC 日。
        const before = base.get(date) || 0
        const after = durations({ ...params, solarTemp }).get(date) || 0
        if (!before && !after) continue
        if (!before) added.push(date)
        if (!after) removed.push(date)
        const diff = Math.abs(after - before)
        timeErrors.push(diff)
        if (!worst || diff > worst.diff) worst = { date, modelSfu, obsSfu, before, after, diff }
      }
    }
  }
  return { freq, sysTemp, sources, fluxAbsPct: stats(fluxErrors), durationAbsSec: stats(timeErrors),
    daysAdded: added.length, daysRemoved: removed.length, added, removed, worst }
}

// P95 取升序零基下标 floor(0.95 n)。相对流量误差使用 ±20 天内有观测的 UTC 日。
// 时长差使用 ±30 天内有观测且至少一侧有窗口的 UTC 日，单侧无窗口记 0 秒。增减以换入观测后为准。
console.log(JSON.stringify({ fetchedAt: snapshot.fetchedAt, station,
  results: [replay(3.75, 65), replay(9.4, 150), replay(17, 270)] }, null, 2))
