import assert from 'node:assert/strict'
import core from '../index.js'
import ng from '../utils/ngsoGeometry.js'
import calc from '../utils/linkCalculatorNGSO.js'
import regen from '../utils/linkCalculatorRegen.js'
import geo from '../utils/stationGeometry.js'
import { slantWgs84Max, altFromSlantWgs84 } from '../../../src/shared/slantRange.js'
import { gsoLookAngles } from '../../../src/e2e/e2eParams.js'

const close = (x, y, tol = 1e-7) => assert.ok(Number.isFinite(x) && Math.abs(x - y) < tol, x + ' vs ' + y)
const sat = { orbitPosition: 110.5, frequencyBand: 'Ku' }
const power = { mode: 'power', powerW: 120 }
const input = {
  altitudeUnit: 'km',
  latitude: 39.9042, longitude: 116.4074, altitude: 30000, uplinkAvailability: 99.99999,
  rxLatitude: 39.9042, rxLongitude: 116.4074, rxAltitude: 30000, rxDownlinkAvailability: 90,
  antennaDiameter: 1.2, rxAntennaDiameter: 1.2, antennaEfficiency: 60, rxAntennaEfficiency: 60,
  centerFrequency: 14.25, rxCenterFrequency: 12.25, uplinkPolarization: 'RHCP', downlinkPolarization: 'LHCP'
}
function checkSpace(r, sides = ['uplink', 'downlink']) {
  assert.ok(r.success, r.message)
  const x = r.data.exact
  for (const side of sides) {
    for (const field of ['OxygenAttenuationResult', 'WaterVapourAttenuationResult', 'AtmosphericAttenuationResult',
      'CloudAttenuation', 'ScintillationResult', 'TotalAttenuationResult',
      side === 'uplink' ? 'RainAttenuation' : 'RainAttenuationResult']) {
      assert.equal(x[side + field], 0, side + field)
    }
    close(x[side + 'SkyTemperatureResult'], 2.7)
    close(x[side + 'TotalPathLossResult'], x[side + 'FSLResult'] + x[side + 'MiscLossResult'])
  }
  return x
}
const beijing = core.computeLinkMode(sat, input, power)
const x = checkSpace(beijing)
close(x.uplinkStationAltitudeResult, 30000)
close(x.downlinkStationAltitudeResult, 30000)
const legacy = checkSpace(core.computeLinkMode(sat, { ...input, altitudeUnit: undefined, altitude: 30000000, rxAltitude: 30000000 }, power))
close(legacy.slantRangeResult, x.slantRangeResult)
close(x.slantRangeResult, 27553.26198236876)
close(x.elevationResult, -8.75997755748)
close(x.uplinkFSLResult, 20 * Math.log10(4 * Math.PI * 14.25e9 * 27553261.98236876 / 299792458))
close(x.linkDelayResult, 2 * x.slantRangeResult / 299.792458)
assert.equal(beijing.data.elevationValidation.valid, true)
close(gsoLookAngles(116.4074, 39.9042, 30000, 110.5).slantKm, x.slantRangeResult)
const rows = core.buildWaterfallSegments({ results: beijing.data, orbitType: 'GEO' }).find(s => s.id === 'propagation').rows
const scint = rows.find(row => row.id === 'uplinkScintillationResult')
assert.deepEqual([scint.up, scint.down], ['0', '0'])
const aligned = { ...input, latitude: 0, longitude: 110.5 }
close(checkSpace(core.computeLinkMode(sat, aligned, power)).slantRangeResult, 5786)
const mixed = checkSpace(core.computeLinkMode(sat, { ...input, rxAltitude: 0.02, rxDownlinkAvailability: 99.999 }, power), ['uplink'])
assert.ok(mixed.downlinkAtmosphericAttenuationResult > 0 && mixed.downlinkScintillationResult > 0)
for (const [params, reason] of [[{ longitude: -69.5 }, /遮挡/], [{ altitude: 35786 }, /重合/]]) {
  const result = core.computeLinkMode(sat, { ...aligned, ...params }, power)
  assert.ok(!result.success && reason.test(result.message), result.message)
}
// A line grazing the atmosphere at 50 km must not receive a vacuum budget.
const limbAngle = (Math.acos(6428.137 / 36378.137) + Math.acos(6428.137 / 42164.137)) * 180 / Math.PI
const limb = core.computeLinkMode(sat, { ...aligned, longitude: 110.5 - limbAngle }, power)
assert.ok(!limb.success && /穿过大气层/.test(limb.message))

const low = { ...input, minElevation: -90, rxMinElevation: -90, orbitAltitude: 550, rxOrbitAltitude: 550,
  s8Mode: true, s8MinElevUp: 10, s8MinElevDn: 10, s8InclDeg: 53, s8OrbitAltKm: 550 }
const lowBudget = core.computeLinkModeNGSO(sat, low, power)
close(checkSpace(lowBudget).slantRangeResult, 29450)
assert.equal(lowBudget.data.uplinkS8, null)
close(calc.altitudeFromSlantRange(29450, -90, 30000), 550)
close(slantWgs84Max(0, 30000, -90, 550), 29450)
close(altFromSlantWgs84(0, 30000, -90, 29450), 550)
assert.equal(slantWgs84Max(0, 30000, 10, 550), null)
assert.equal(core.computeLinkModeNGSO(sat, { ...low, minElevation: 10 }, power).success, false)
checkSpace(regen.computeRegenUplinkMode(sat, low, power), ['uplink'])
checkSpace(regen.computeRegenDownlinkMode(sat, low, power), ['downlink'])
const st = { latDeg: input.latitude, lonDeg: input.longitude, altKm: 30000, minElevDeg: 10 }
const options = { tx: st, rx: st, station: st, t0ISO: '2026-12-14T00:00:00Z', horizonHours: 4 }
for (const orbit of [{ type: 'snapshot', latDeg: st.latDeg, lonDeg: st.lonDeg, altKm: 550 },
  { type: 'circular', altKm: 550, inclDeg: 53 }]) {
  const r = ng.solveMutualWorstCase({ ...options, orbit })
  assert.ok(r.feasible && ng.solveAccessWindows({ ...options, orbit }).feasible, r.reason)
  for (const c of r.candidates || [r]) {
    const w = c.worst.up
    assert.ok(w.elevDeg < 0 && w.slantKm > 0 && Number.isFinite(w.slantKm))
    const actual = geo.lookAngles({ lat: st.latDeg, lon: st.lonDeg, altKm: st.altKm },
      { lat: c.subSat.latDeg, lon: c.subSat.lonDeg, altKm: c.subSat.altKm })
    close(w.slantKm, actual.rangeKm, 0.0001)
    checkSpace(core.computeLinkModeNGSO(sat, { ...input, distanceMode: 'slantRange', rxDistanceMode: 'slantRange',
      slantRange: w.slantKm, rxSlantRange: w.slantKm, minElevation: w.elevDeg, rxMinElevation: w.elevDeg,
      pathAzimuth: w.azDeg, rxPathAzimuth: w.azDeg }, power))
  }
}
const terminal = { kind: 'es', latitude: 0, longitude: 110.5, altitude: 30000, availability: 99.99999,
  antennaDiameter: 1.2, antennaEfficiency: 60, rxAntennaEfficiency: 60, powerW: 120 }
const hop = { frequency: 14.25, polarization: 'RHCP', elevation: -90, slantRange: 29450, miscLoss: 0.3 }
const chain = core.computeLinkChain({ altitudeUnit: 'km', nodes: [terminal, { kind: 'regen', gt: 2, eirp: 42 }, { ...terminal }],
  hops: [hop, { ...hop }], carrier: { infoRate: 2048, modulation: 'QPSK', fec: '3/4', ebno: 5.5 } })
assert.ok(chain.success, chain.message)
for (const h of chain.data.hops) {
  for (const k of ['AG', 'AO', 'AW', 'AC', 'AR', 'AS', 'AT']) assert.equal(h.propagation[k], 0)
  close(+h.distanceResult, 29450)
}
