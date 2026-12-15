// 在项目根目录运行 node docs/research/sun-outage-20261215/overlay.cjs。
// 在独立 Node 进程内模拟给既有卫星绑定叠加星历。合成表只用于检验缓存的一致性。
const { calculateSunOutage } = require('../../../packages/core/utils/sunOutageCalculator.js')
const { orbitSource } = require('../../../packages/core/utils/orbitSource.js')
const { buildTable } = require('../../../packages/core/utils/ephemInterp.js')
const orbitPos = require('../../../packages/core/utils/orbitPos.js')

// 固定 packages/core/test/sunOutageModes.test.mjs 中的第一份中星 6C 根数。
const orbit = {
  type: 'omm', noradId: '44067', epoch: '2026-09-16T07:28:42.354912',
  meanMotion: 1.00269682, ecc: 0.00142053, incl: 0.0493, raan: 315.955,
  argp: 106.5058, ma: 175.4334, bstar: 0, mdot: -0.0000034, mddot: 0
}
const params = {
  lat: 39.9042, lon: 116.4074, diameter: 2.4, band: 'Ku', customFreq: 12.5,
  sysTemp: 150, year: 2026, season: 'autumnal', degThreshold: 1, f107: 120, orbit
}

const t = [], p = []
const angle = 130.5 * Math.PI / 180
for (let ms = Date.parse('2026-09-20T00:00Z'); ms <= Date.parse('2026-10-15T00:00Z'); ms += 600000) {
  t.push(ms)
  p.push(42164.17 * Math.cos(angle), 42164.17 * Math.sin(angle), 0)
}
const table = buildTable({ t, p, frame: 'Fixed' })
if (!table || table.n !== t.length) throw new Error('合成星历建表失败')

function run(ctx) {
  const result = calculateSunOutage(params, ctx)
  if (result.error) throw new Error(result.message)
  const day = result.dailyResults.find(r => r.date === '2026-10-09')
  if (!day) throw new Error('缺少 2026-10-09 的窗口')
  return {
    version: orbitPos.overlayVersion(), satLon: day.satLon, peakTimeUTC: day.peakTimeUTC,
    peakCNdeg: day.peakCNdeg, durationSec: day.durationSec
  }
}

// 对应 customSats.ovlChanged() 递增版本，日凌窗口仍使用同一轨道及轨迹缓存。
let bound = false
orbitPos.setOverlayResolver(id => bound && id === orbit.noradId ? [table] : null)
const ctx = { satTrack: new Map(), orbitSource: orbitSource(orbit) }
const before = run(ctx)
bound = true
orbitPos.bumpOverlays()
const reused = run(ctx)
const fresh = run()
const peakMs = row => Date.parse('2026-10-09T' + row.peakTimeUTC + 'Z')
console.log(JSON.stringify({
  before, reused, fresh, peakDiffSec: (peakMs(reused) - peakMs(fresh)) / 1000
}, null, 2))
