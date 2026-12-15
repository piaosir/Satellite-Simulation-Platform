// 沿用原 flux.cjs 的日期、天线和 NoRP 正值筛选。三组同时使用同一版天文与求窗算法。
// 仅替换通量输入。日凌峰值和总时长按独立实测日流量等比例换入亮温逐日重算。
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const so = require('../../../packages/core/utils/sunOutageCalculator.js')
const { f107AtDay, f107For } = require('../../../packages/core/utils/solarFluxPick.js')
const snapshot = require('../../../resources/space-weather/solar-flux.json')
const history = require('../../../resources/space-weather/solar-daily.json')
const replay = { ...snapshot, history }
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
function stats(x) {
  x.sort((a,b) => a-b)
  return { n: x.length, mean: x.reduce((a,b) => a+b,0) / x.length, p95: x[Math.floor(0.95 * x.length)] }
}
function windows(p) {
  const r = so.calculateSunOutage(p)
  if (r.error) throw Error(r.message)
  return new Map(r.dailyResults.map(d => [d.date, d]))
}
const series = ['season', 'month', 'daily']
function compare(customFreq, sysTemp) {
  const data = series.map(() => ({ flux: [], active: [], sec: [], peak: [], additions: 0, removals: 0 }))
  const sources = {}
  for (let year = 2005; year <= 2025; year++) for (const season of ['vernal', 'autumnal']) {
    const p = { ...station, year, season, customFreq, sysTemp }
    const eq = so.equinoxDateOf(year, season)
    const F = f107For(snapshot, eq).f107
    const cases = [{ f107: F }, { fluxSnapshot: snapshot }, { fluxSnapshot: replay }].map(m => windows({ ...p, ...m }))
    const obs = []
    for (let i = -30; i <= 30; i++) {
      const ms = Date.parse(eq) + i * 86400e3
      const date = new Date(ms).toISOString().slice(0, 10)
      const observed = observations.get(date)?.[customFreq]
      if (!(observed > 0)) continue
      const daily = f107AtDay(replay, date)
      if (Math.abs(i) <= 20) {
        sources[daily.source] = (sources[daily.source] || 0) + 1
        for (const [j, f] of [F, f107AtDay(snapshot, date).f107, daily.f107].entries()) {
          const err = 100 * Math.abs(so.solarFluxAt(customFreq, f) / observed - 1)
          data[j].flux.push(err)
          if (daily.f107 > 150) data[j].active.push(err)
        }
      }
      const omega = Math.PI / 4 * (so.sunDiamDegAt(ms) * Math.PI / 180) ** 2
      const solarTemp = observed * 1e-22 * (0.299792458 / customFreq) ** 2 / (2 * 1.380649e-23 * omega)
      obs.push({ date, solarTemp })
    }
    if (!obs.length) continue
    const envelope = windows({ ...p, solarTemp: Math.max(...obs.map(x => x.solarTemp)) })
    for (const { date, solarTemp } of obs) {
      if (!envelope.has(date) && cases.every(m => !m.has(date))) continue
      const truth = windows({ ...p, solarTemp }).get(date)
      for (const [j, m] of cases.entries()) {
        const trial = m.get(date)
        if (!trial && !truth) continue
        const side = data[j]
        side.sec.push(Math.abs((trial?.durationExactSec || 0) - (truth?.durationExactSec || 0)))
        if (!trial) side.additions++
        else if (!truth) side.removals++
        else side.peak.push(Math.abs(trial.peakCNdegExact - truth.peakCNdegExact))
      }
    }
  }
  return { customFreq, sysTemp, sources, comparison: Object.fromEntries(data.map((d, i) => [series[i],
    Object.fromEntries(Object.entries(d).map(([k,v]) => [k, Array.isArray(v) ? stats(v) : v]))])) }
}
const coefficients = require('../solar-flux-fit/coef.json')
for (const [MHz, {a, b}] of Object.entries(coefficients.fitted)) {
  for (const F of [67, 120, 200]) assert.ok(Math.abs(so.solarFluxAt(MHz / 1000, F) - (a + b * F)) < 1e-9)
}
const activity = [[2,65],[3.75,65],[9.4,150],[17,270],[19.45,270],[40,450]].map(([customFreq,sysTemp]) => ({
  customFreq,
  effects: [67,120,200].map(f107 => {
    const params = { ...station, year:2026, season:'vernal', customFreq, sysTemp, f107 }
    const r = so.calculateSunOutage(params)
    return { f107, sec:r.totalExactSec, peakDb:Math.max(...r.dailyResults.map(d => d.peakCNdegExact)) }
  })
}))
const feed = [0, 0.5, 1, 2].map(feederLossDb => {
  const r = so.calculateSunOutage({ ...station, year:2026, season:'vernal', customFreq:12.5, sysTemp:150, f107:120, feederLossDb })
  return { feederLossDb, n:r.eventCount, sec:r.totalExactSec, peakDb:Math.max(...r.dailyResults.map(d => d.peakCNdegExact)) }
})
const prediction = ['low','nominal','high'].map(fluxBound => {
  const r = so.calculateSunOutage({ ...station, year:2028, season:'vernal', customFreq:12.5, sysTemp:150, fluxSnapshot:replay, fluxBound })
  return { fluxBound, n:r.eventCount, sec:r.totalExactSec, f107:r.model.f107 }
})
console.log(JSON.stringify({ swpc:snapshot.fetchedAt, archive:history.at, sha256:history.sha256, station,
  results:[compare(3.75,65), compare(9.4,150), compare(17,270)], activity, feed, prediction }, null, 2))
