// 详细预算新版的物理口径、七类链路路由及与原瀑布的一致性。
const assert = require('node:assert/strict');
const { buildDetailedSegments, buildWaterfallSegments } = require('../utils/waterfallBuilder');
const { exactNumber, resultNumber, resourceMetrics, visibilityMetrics } = require('../utils/budgetMetrics');
const { computeLinkMode, computeLinkModeNGSO } = require('../utils/modeSolver');
const { computeRegenUplinkMode, computeRegenDownlinkMode, computeRegenIslMode, computeRegenLaserIslMode } = require('../utils/linkCalculatorRegen');
const { calculateLinkBudget: ngsoEngine } = require('../utils/linkCalculatorNGSO');
const { computeLinkChain } = require('../utils/linkChain');

const sat = { frequencyBand: 'Ku', orbitPosition: 110.5 };
const geo = {
  longitude: 112, latitude: 35, rxLongitude: 112, rxLatitude: 35, altitude: 0, rxAltitude: 0,
  antennaDiameter: 1.2, rxAntennaDiameter: 1.2, antennaEfficiency: 60, rxAntennaEfficiency: 60,
  centerFrequency: 14.25, rxCenterFrequency: 12.25, uplinkPolarization: 'RHCP', downlinkPolarization: 'LHCP',
  uplinkAvailability: 99.99, rxDownlinkAvailability: 99.99, rainRate: 80, rxRainRate: 80,
  infoRate: 2048, modulation: 'QPSK', fec: '3/4', ebno: 5.5, margin: 3
};
const ng = {
  centerFrequency: 14.25, rxCenterFrequency: 12.5, uplinkPolarization: 'V',
  longitude: 113.26, latitude: 23.13, rxLongitude: 110, rxLatitude: 25,
  minElevation: 10, rxMinElevation: 10, distanceMode: 'altitude', orbitAltitude: 8000, rxOrbitAltitude: 8000,
  uplinkAvailability: 99.9, rxDownlinkAvailability: 99.9, rainRate: 83, rxRainRate: 83, margin: 3
};
const stats = { ...ng, s8Mode: '1', s8OrbitAltKm: 8000, s8InclDeg: 45, s8MinElevUp: 10, s8MinElevDn: 10 };
const rf = { ...sat, islHopDistance: 4600, islEirp: 45, islGT: 12, islFreq: 23, islMiscLoss: 1 };
const optics = { txOpticsEff: 0.8275, rxOpticsEff: 0.61, txPointingErrUrad: 0, rxPointingErrUrad: 0.711 };
const mixed = {
  nodes: ['A', 'R', 'B'].map((name, i) => ({ kind: 'regen', name, gt: 10, eirp: 28, procDelayMs: 0.3, demodLossDb: i * 1.3 })),
  hops: [{ link: 'rf', frequency: 23, rangeKm: 40000, islEirp: 45, islGT: 12, miscLoss: 1 },
    { link: 'laser', rangeKm: 4600, laser: optics, availability: 99.9 }],
  carrier: { infoRate: 2048, modulation: 'QPSK', fec: '3/4', ebno: 5.5, ber: 7, m: 1, bandwidthFactor: 1.2, rsCode: '188/204', noiseRatioMode: 'ebno' }
};

let checks = 0;
function near(actual, expected, tolerance = 1e-8) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < tolerance, actual + ' ≠ ' + expected);
  checks++;
}
function data(result) {
  assert.ok(result.success, result.message);
  return result.data;
}
function detail(results, options = {}) {
  const orbitType = results.linkType === 'chain' ? 'E2E' : results.regenerative ? 'REGEN' : 'GEO';
  const ctx = { results, txLocation: 'A', rxLocation: 'B', orbitType, ...options };
  const sections = buildDetailedSegments(ctx);
  const seg = id => sections.find(s => s.id === id);
  const row = (id, group) => (group ? seg(group)?.rows || [] : sections.filter(s => s.role !== 'cascade').flatMap(s => s.rows))
    .find(r => r.id === id);
  const value = (id, key = 'rawUp') => row(id)?.[key];
  return { sections, seg, row, value, ctx };
}
const g = data(computeLinkMode(sat, geo, { mode: 'margin' }));
const d = detail(g);
for (const [key, expected] of Object.entries({
  powerUsageRatio: 300.53, bandwidthUsageRatio: 4.94, powerCarrierLimit: 0, bandwidthCarrierLimit: 20,
  maxCarrierCount: 0, powerBandwidthRatio: 17.84, balanceMargin: -14.84, balancePower: 77.06,
  rxInputDbm: -103.66, thermalNoisePower: -115.76, thermalNoiseDensity: -177.47,
  downlinkThermalCN: 12.10, ituPfdMarginResult: 19.45, upcResidual: 16.37, weatherMargin: 3.81
})) near(d.value(key), expected, 0.005);
near(d.value('carrierTotalCT') - d.value('carrierThresholdCT'), d.value('linkmargin'));
near(d.value('netBitsPerSymbol'), g.exact.infoRateResult / g.exact.symbolRateResult);
near(d.value('bandwidthFactor'), g.exact.allocBandwidthResult / g.exact.symbolRateResult);
near(d.value('thermalNoisePower') - d.value('thermalNoiseDensity'), g.exact.RXnoiseBW);
near(d.value('rxInputDbm') - d.value('thermalNoisePower'), d.value('downlinkThermalCN'));
near(d.value('powerBandwidthRatio'), 10 * Math.log10(g.exact.PowerBWResult / g.exact.allocBandwidthResult));
near(d.value('ituPfdMarginResult'), d.value('ituPfdLimitResult') - d.value('pfdFreeSpaceRefBwResult'));
near(d.value('estimatedRTT'), (g.exact.linkDelayUpResult + g.exact.linkDelayDownResult) * 2);
near(d.value('weatherMargin'), d.value('weatherTotal') - d.value('thresholdCN'));
assert.deepEqual(d.seg('weather').heads, ['晴空', '工作点', '差值']);
for (const id of ['weatherUp', 'weatherDown', 'weatherTotal', 'weatherMargin']) {
  near(d.value(id, 'rawTotal'), d.value(id, 'rawDown') - d.value(id));
}
for (const leg of ['uplink', 'downlink']) {
  near(d.value(leg + 'IN'), d.value(leg + 'ThermalCN') - d.value(leg + 'InterferenceCN'));
  near(d.value(leg + 'InterferenceLossResult'), d.value(leg + 'ThermalCN') - d.value(leg + 'CN'));
}
assert.equal(d.row('berResult').label, '目标 BER');
assert.equal(d.row('rsCodeResult').up, '188/204');
const balanced = data(computeLinkMode(sat, geo, { mode: 'balance' }));
near(balanced.exact.paRecommendation, d.value('balancePower'));
near(balanced.exact.linkmargin, d.value('balanceMargin'));
const excess = data(computeLinkMode(sat, geo, { mode: 'overbalance', overDb: 2.25 }));
near(detail(excess).value('overDb'), 2.25);
near(detail(excess).value('balanceMargin'), balanced.exact.linkmargin);
const fixed = detail(data(computeLinkMode(sat, geo, { mode: 'power', powerW: 120 })));
assert.equal(fixed.seg('performance').solveMode, 'power');
near(fixed.value('paRecommendation'), 120);
assert.ok(fixed.value('linkmargin') < 0);
const preset = data(computeLinkMode(sat, { ...geo, uplinkPowerControl: '自定义', upcValue: 30 }, { mode: 'margin' }));
const compensated = detail(preset);
near(compensated.value('upcResidual'), 0);
assert.ok(compensated.row('downlinkTotalAttenuationResult'));
near(compensated.value('downlinkTotalAttenuationResult'), preset.exact.uplinkTotalAttenuationResult);
near(compensated.value('uplinkAppliedAttenuationResult'), preset.exact.uplinkAppliedAttenuationResult);
near(compensated.value('uplinkAppliedAttenuationResult', 'rawDown'), preset.exact.downlinkAppliedAttenuationResult);
assert.equal(exactNumber({ a: 4, exact: { a: null } }, 'a'), null);
assert.equal(resultNumber({ a: '0' }, 'a'), 0);
assert.equal(resultNumber({ a: '' }, 'a'), null);
assert.equal(resourceMetrics({ powerUsageRatio: '5.00' }).powerCarrierLimit, null);
assert.equal(resourceMetrics({ powerUsageRatio: 0 }).powerCarrierLimit, null);
assert.equal(resourceMetrics({ powerUsageRatio: 20.0000000001 }).powerCarrierLimit, 4);
assert.equal(resourceMetrics({ powerUsageRatio: 100, bandwidthUsageRatio: 1, linkmargin: -35 }).balanceMargin, -55);
const partial = detail({ ...g, exact: { ...g.exact, noiseBW: null, powerUsageRatio: null, UPCmarginResult: null, carrierTotalCT: null } });
for (const id of ['powerCarrierLimit', 'powerBandwidthRatio', 'upcResidual', 'thermalNoisePower', 'carrierTotalCT']) {
  assert.equal(partial.row(id), undefined);
}
const legacy = detail({ ...g, exact: undefined });
assert.equal(legacy.row('thermalNoisePower'), undefined);
assert.equal(legacy.row('powerCarrierLimit'), undefined);
assert.equal(legacy.row('estimatedRTT'), undefined);
assert.equal(detail({ ...g, exact: { ...g.exact, linkDelayResult: null } }).row('estimatedRTT'), undefined);
near(detail({ ...g, exact: { ...g.exact, linkDelayResult: 0 } }).value('estimatedRTT'), 0);
assert.ok(legacy.row('powerUsageRatio'));
const ntn = detail(data(computeLinkMode(sat, { ...geo, noiseRatioMode: 'snr', fec: '679/1024',
  phy: { kind: 'nr', dir: 'ul', scs: 15, nRb: 25, chBwMHz: 5, mcsTable: 't1', mcs: 9, rateModel: 'oh38306', nRep: 1 }
})));
for (const id of ['symbolRateResult', 'rsCodeResult', 'netBitsPerSymbol', 'bandwidthFactor', 'berResult', 'esnoActualResult']) assert.equal(ntn.row(id), undefined);
for (const id of ['snrActualResult', 'snrThresholdEffResult', 'noiseBwResult', 'phyBlerResult', 'phyUnitsResult']) assert.ok(ntn.row(id));
near(ntn.value('thermalNoisePower') - ntn.value('thermalNoiseDensity'), ntn.value('RXnoiseBW'));

const ngso = data(computeLinkModeNGSO(sat, stats, { mode: 'margin' }));
const up = data(computeRegenUplinkMode(sat, { ...stats, s8MinElevDn: undefined }, { mode: 'power', powerW: 120 }));
const down = data(computeRegenDownlinkMode(sat, { ...stats, s8MinElevUp: undefined }, { mode: 'power' }));
near(detail(up).value('orbitAltitudeUpResult'), 8000);
near(detail(down).value('orbitAltitudeResult'), 8000);
near(detail(ngso, { orbitType: 'NGSO' }).value('orbitAltitudeUpResult', 'rawDown'), 8000);
const gt = data(computeRegenDownlinkMode(sat, stats, { mode: 'power', gtDb: 25 }));
assert.equal(detail(gt).row('thermalNoisePower'), undefined);
assert.ok(detail(down).row('thermalNoisePower'));
assert.equal(detail(up).seg('noise'), undefined);
assert.equal(detail(up).seg('pfd'), undefined);
assert.equal(detail(down).row('uplinkAvailabilityResult'), undefined);
// 交接稿第 7 页，单星统计。可见期内传播中断远小于不可见时长。
const leoInput = { ...stats, centerFrequency: 20, longitude: 112, latitude: 23, altitude: 0,
  uplinkPolarization: 'H', antennaDiameter: 1.2, antennaEfficiency: 60, rainRate: 80,
  orbitAltitude: 550, rxOrbitAltitude: 550, s8OrbitAltKm: 550, s8InclDeg: 53, s8MinElevDn: undefined };
const leo = detail(data(computeRegenUplinkMode(sat, leoInput, { mode: 'power', powerW: 120 })));
near(leo.value('visibilityPct'), 1.58464, 0.000005);
near(leo.value('systemAvailabilityResult'), 1.58305, 0.000005);
near(leo.value('invisibleHours'), 8627.09, 0.005);
near(leo.value('visibleOutageMinutes'), 8.33, 0.005);
near(leo.value('interruptionHours'), 8627.23, 0.005);
near(leo.value('uplinkMinAttenuation'), 58.46, 0.005);
near(leo.value('uplinkStatAttenuation'), 39.52, 0.005);
near(leo.value('uplinkStatDifference'), 18.94, 0.005);
near(leo.value('linkmargin'), 0.9392, 0.00005);
const saved = structuredClone(leo.ctx.results);
delete saved.exact.systemAvailabilityResult;
near(visibilityMetrics(saved).annualAvailability, saved.uplinkS8.systemAvailability);
saved.exact.systemAvailabilityResult = null;
assert.deepEqual(visibilityMetrics(saved), {});
for (const run of [computeRegenUplinkMode, computeRegenDownlinkMode]) {
  for (const margin of [0, -5, 3, 200]) {
    const response = run(sat, { ...ng, margin }, { mode: 'margin' });
    if (margin === 200) {
      assert.equal(response.success, false);
      assert.equal(response.targetMargin, margin);
      assert.ok(response.maxMargin < margin);
      assert.equal(response.data, undefined);
      // 旧预算已留存的未达目标结果仍可回显。
      const saved = structuredClone(data(run(sat, { ...ng, margin: 3 }, { mode: 'margin' })));
      saved.exact.targetMargin = margin;
      const values = detail(saved);
      near(values.value('targetMargin'), margin);
      assert.ok(values.value('linkmargin') < margin);
    } else {
      const result = data(response);
      const values = detail(result);
      assert.equal(result.solveMode, 'margin');
      near(values.value('linkmargin'), margin);
      assert.ok(!values.row('targetMargin'));
      if (margin === 0) assert.equal(Number(values.row('linkmargin').up), 0);
    }
  }
}
for (const result of [ngso, up, down]) {
  const b = detail(result, { orbitType: result.linkType ? 'REGEN' : 'NGSO' });
  near(b.value('visibilityPct'), result.exact.visibilityFactor * 100);
  near(b.value('visibleAvailability') * result.exact.visibilityFactor, result.exact.systemAvailabilityResult);
  near(b.value('invisibleHours') * 60 + b.value('visibleOutageMinutes'), result.exact.interruptionMinutes);
  const prefix = result.linkType || 'uplink';
  near(b.value(prefix + 'MinAttenuation') - b.value(prefix + 'StatAttenuation'), b.value(prefix + 'StatDifference'));
}
const clear = data(computeLinkModeNGSO(sat, { ...stats, uplinkAvailability: 100, rxDownlinkAvailability: 100 }));
assert.deepEqual(visibilityMetrics(clear), {});
assert.equal(detail(clear, { orbitType: 'NGSO' }).row('interruptionMinutes'), undefined);
assert.deepEqual(visibilityMetrics({ ...ngso, exact: { ...ngso.exact, visibilityFactor: null } }), {});
const viaIsl = data(ngsoEngine({ ...rf, islHops: 2, islMode: 'rf' }, ng));
const via = detail(viaIsl, { orbitType: 'NGSO' });
near(via.value('weatherTotal'), -10 * Math.log10([via.value('weatherUp'), via.value('weatherDown'), viaIsl.exact.islCascadeCNResult]
  .reduce((sum, ratio) => sum + 10 ** (-ratio / 10), 0)));
assert.ok(via.row('uplinkWithIslCN'));
const microwave = data(computeRegenIslMode({ ...rf, islCI: 25 }, ng, { visibilityPct: 88.8 }));
const manual = detail(data(computeRegenIslMode(rf, ng, {})));
assert.equal(microwave.exact.inputOrbitAltitudeUp, undefined);
assert.equal(microwave.exact.inputOrbitAltitudeDown, undefined);
assert.ok(!manual.row('islIN') && !manual.row('systemAvailabilityResult'));
near(detail(microwave).value('islIN'), microwave.exact.islPerHopThermalCNResult - 25);
const laser = data(computeRegenLaserIslMode({ ...optics, islHopDistance: 4600 }, { visibilityPct: 88.8 }));
const optical = detail(laser);
near(optical.value('laserTxEfficiency'), 82.75);
near(optical.value('laserRxEfficiency'), 61);
near(optical.value('laserPointErrTxResult'), 0);
near(optical.value('laserPrxResult') - optical.value('laserPreqResult'), optical.value('linkmargin'));
assert.equal(optical.row('carrierTotalCN'), undefined);
assert.equal(detail(data(computeRegenLaserIslMode({ islHopDistance: 4600 }))).row('systemAvailabilityResult'), undefined);
const chain = data(computeLinkChain(mixed));
const e2e = detail(chain);
assert.equal(e2e.row('e2eBerResult'), undefined);
assert.deepEqual(e2e.row('#seg2').colUnits, ['dBm', 'dBm', 'dB']);
near(e2e.value('hop2.laserTxEfficiency'), optical.value('laserTxEfficiency'));
near(e2e.value('hop2.laserPointErrRxResult'), optical.value('laserPointErrRxResult'));
near(e2e.value('weakestReceived') - e2e.value('weakestThreshold'), e2e.value('e2eMarginResult'));
for (const r of e2e.seg('segments').rows) {
  near(r.rawUp - r.rawDown, r.rawTotal);
  near(r.implLoss, mixed.nodes[r.segNo].demodLossDb);
}
near(e2e.value('e2eMarginResult'), Math.min(...e2e.seg('segments').rows.map(r => r.rawTotal)));
near(e2e.value('estimatedRTT'), 2 * chain.exact.e2eDelayResult);
const radioDown = data(computeLinkChain({
  nodes: [mixed.nodes[0], { kind: 'es', name: 'A', longitude: 112, latitude: 35, altitude: 0,
    rainRate: 80, availability: 99.9, antennaDiameter: 1.2, rxAntennaEfficiency: 60, rxAntennaNoiseTemp: 35,
    rxReceiverNoiseTemp: 75, rxFeederLoss: 0.2 }],
  hops: [{ frequency: 12.25, polarization: 'H', slantRange: 35000, elevation: 40, miscLoss: 0.3 }],
  carrier: mixed.carrier
}));
const received = detail(radioDown);
near(radioDown.hops[0].exact.rxInputPowerResult + 30 - received.value('hop1.thermalNoisePower'), radioDown.hops[0].exact.thermalCNResult);
near(received.value('hop1.pfdFreeSpaceRefBwResult'), radioDown.hops[0].exact.pfdFreeSpaceRefBwResult);
const adaptive = detail(g, { adaptUnits: true });
near(adaptive.value('allocBandwidthResult'), g.exact.allocBandwidthResult / 1000);
assert.equal(adaptive.row('allocBandwidthResult').unit, 'MHz');
assert.equal(adaptive.row('rxInputPowerResult'), undefined);
near(adaptive.value('rxInputDbm'), d.value('rxInputDbm'));

for (const [orbitType, results] of [['GEO', g], ['NGSO', ngso], ['NGSO', viaIsl], ['E2E', chain],
  ...[up, down, microwave, laser].map(r => ['REGEN', r])]) {
  const start = JSON.stringify(results);
  for (const lang of ['zh', 'en']) for (const adaptUnits of [true, false]) {
    const ctx = { orbitType, results, lang, adaptUnits };
    const old = buildWaterfallSegments(ctx);
    const reference = JSON.stringify(old);
    const current = buildDetailedSegments(ctx, old);
    const display = segments => segments.find(s => s.role === 'cascade').rows
      .map(({ id, label, sign, up, down, total, unit }) => [id, label, sign, up, down, total, unit]);
    assert.deepEqual(display(current), display(old));
    assert.equal(JSON.stringify(old), reference);
    assert.deepEqual(buildDetailedSegments(ctx, current), current);
    for (const seg of current) {
      if (seg.heads) assert.equal(seg.cols, seg.heads.length);
      for (const r of seg.rows) {
        assert.ok(r.labelEn);
        if (lang === 'en') assert.doesNotMatch(r.label, /[\u4e00-\u9fa5]/);
        for (const key of ['rawUp', 'rawDown', 'rawTotal']) assert.ok(r[key] === null || Number.isFinite(r[key]));
      }
    }
  }
  assert.equal(JSON.stringify(results), start);
}
console.log('PASS detailedBudget: ' + checks + ' numeric checks and seven link types, zh/en, fixed/adaptive');
