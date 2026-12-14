// Run from the repository root: node docs/research/rain-tail-check.cjs
// Synthetic holdout only. The workbook has no 10^-5 % measurements.
const assert = require('node:assert/strict');
const itu = require('../../packages/core/utils/itu');
const core = require('../../packages/core');
const rows = require('../../packages/core/test/fixtures/sg3-paths.json')['P.618-14 A_Rain'];
const holdout = rows.filter(r => r[7] === 0.001);
assert.equal(holdout.length,16);
const transforms = {
  power: Math.log,
  lognormal: p => Math.SQRT2 * itu.erfcinv(2*p/100),
  Weibull: p => Math.log(Math.log(100/p))
};
for (const [name, t] of Object.entries(transforms)) {
  // Anchor at 0.01%, reference at twice the anchor, predict 0.001%.
  // 0.02% is computed in-domain. Neither support point uses the held-out Ap.
  const ratios = holdout.map(r => {
    const a = p => itu.scaleRainAttenP618_14(r[16],p,r[0],r[5]);
    const slope = Math.log(a(0.01)/a(0.02))/(t(0.01)-t(0.02));
    const predicted = a(0.01)*Math.exp(slope*(t(0.001)-t(0.01)));
    return 100*(predicted/r[18]-1);
  });
  const mean = ratios.reduce((s,x)=>s+Math.abs(x),0)/ratios.length;
  console.log(name, 'min signed / mean absolute / max signed (%)',
    ...[Math.min(...ratios),mean,Math.max(...ratios)].map(x=>x.toFixed(3)));
}

const site = { lat:39.9042, lon:116.4074, freq:12.5, satLon:110.5, pol:'C',
  diameter:3.7, efficiency:60, feederLoss:0.2, systemNoiseTemp:120 };
for (const availability of [99.99,99.999,99.9999,99.99999]) {
  const r = core.calculateRainAttenuation({...site,availability});
  console.log(availability, 'AR / AT / DND (dB), seconds/year',
    r.rainAtten,r.totalAtten,r.dnd,r.downtimeYear*3600);
  for (const target of ['rainAtten','totalAtten','dnd']) {
    const s=core.solveAvailabilityForAtten(site,r[target],{target});
    assert.ok(s.state==='ok' && Math.abs(s.availability-availability)<1e-9);
  }
}
