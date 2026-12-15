// 沿用 ../sun-outage-20261215/orbits.mjs 的样本和筛选条件。
// 年龄改用每颗星的实际事件峰值，时间/恶化用连续量，并逐条独立核对历元差。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { gunzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { parseOMMCsv } from '../../../src/viz/constellation/tle.js'
import sun from '../../../packages/core/utils/sunOutageCalculator.js'
import orbits from '../../../packages/core/utils/orbitSource.js'

const target = '2026-10-09'
const params = { lat: 39.9042, lon: 116.4074, diameter: 2.4, customFreq: 12.5, sysTemp: 150,
  year: 2026, season: 'autumnal', degThreshold: 1, f107: 120 }
const root = fileURLToPath(new URL('../../../', import.meta.url))
function catalog(rev) {
  const file = execFileSync('git', ['show', rev + ':resources/omm/csv_geo.csv.gz'], { cwd: root })
  const rows = parseOMMCsv(gunzipSync(file).toString('utf8'))
  const map = new Map()
  for (const r of rows) {
    const orbit = { type: 'omm', noradId: r.noradId, epoch: r.epoch }
    for (const k of ['meanMotion','ecc','incl','raan','argp','ma','bstar','mdot','mddot']) orbit[k] = Number(r[k])
    if (orbit.incl < 0.2 && orbit.ecc < 0.005 && Math.abs(orbit.meanMotion - 1.00273896) < 0.0005) {
      map.set(r.noradId, orbit)
    }
  }
  return map
}

const revisions = ['d37f3a1', '13c0493', 'd7f4528', '4912e32', 'e6f34ac']
const catalogs = revisions.map(catalog)
const age = o => (Date.parse(target) - Date.parse(o.epoch + 'Z')) / 86400000
const obs = catalogs.map(() => ({ age: [], time: [], loss: [], missing: 0 }))
const at = row => row.peakMs / 1000
for (const [id, ref] of catalogs[0]) {
  if (Math.abs(age(ref)) > 3 || !catalogs.every(c => c.has(id))) continue
  const src = orbits.orbitSource(ref)
  const slot = src.lonAt(Date.parse(src.summary.epochIso))
  const fixed = sun.calculateSunOutage({ ...params, satLon: slot })
  if (fixed.error || fixed.satEl < 10) continue
  const rows = catalogs.map(c => {
    const result = sun.calculateSunOutage({ ...params, orbit: c.get(id) })
    return result.dailyResults?.find(r => r.date === target)
  })
  if (!rows[0]) continue
  for (const [i, row] of rows.entries()) {
    const orbit = catalogs[i].get(id)
    const group = obs[i]
    if (!row) { group.missing++; continue }
    const dt = (row.peakMs - Date.parse(orbit.epoch + 'Z')) / 86400000
    assert.ok(Math.abs(row.epochAgeDays - dt) < 1 / 86400000)
    group.age.push(dt)
    group.time.push(Math.abs(at(row)-at(rows[0])))
    group.loss.push(Math.abs(row.peakCNdegExact-rows[0].peakCNdegExact))
    if (id === '44067') console.log(id, revisions[i], orbit.epoch, row.satLon, row.peakTimeUTC, at(row)-at(rows[0]))
  }
}
function quantiles(values) {
  if (!values.length) throw new Error('无有效样本')
  values.sort((a,b) => a-b)
  return [0.5, 0.95, 1].map(p => +values[Math.min(values.length-1, Math.floor(p*values.length))].toFixed(2))
}
console.log('epoch age at event peak (d), peak shift (s), peak loss difference (dB), P50/P95/max')
for (const [i, o] of obs.entries()) console.log(revisions[i], 'n', o.age.length, 'missing', o.missing,
  quantiles(o.age), quantiles(o.time), quantiles(o.loss))
