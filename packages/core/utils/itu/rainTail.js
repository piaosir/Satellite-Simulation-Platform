// Engineering extension only. P.618-14 (8) remains restricted to 0.001–5%.
// P.1057-7 Annex 3: two-point Weibull fit of the annual CCDF in dB.
// No assumed local rain occurrence rate. p is always a percentage.
const { MIN_RAIN_P, MIN_P618_P } = require('./probability.js');
const logReturn = p => Math.log(100 / p);
const L0 = logReturn(MIN_P618_P);

function fitRainTail(rain) {
  const anchor = rain(MIN_P618_P);
  if (anchor === 0) return { anchor, shape:0, max:0 };
  // Some low-angle paths turn over near the boundary. Widen the
  // interval to the first supporting node with a positive slope.
  for (const refP of [0.002, 0.003, 0.005, 0.01, 0.02, 0.03, 0.05, 0.1]) {
    const ref = rain(refP);
    if (!(anchor > ref && ref > 0)) continue;
    const shape = Math.log(L0 / logReturn(refP)) / Math.log(anchor/ref);
    const max = anchor * (logReturn(MIN_RAIN_P) / L0) ** (1 / shape);
    if (Number.isFinite(max) && max > anchor) return { anchor, refP, shape, max };
  }
  return null;
}

function rainFromTail(fit, p) {
  if (!fit || !(p >= MIN_RAIN_P && p <= MIN_P618_P)) return NaN;
  if (fit.anchor === 0) return 0;
  return fit.anchor * (logReturn(p) / L0) ** (1 / fit.shape);
}

// §8 integrates probabilities at a COMMON threshold. Individual bins
// may contribute less than 0.00001% even at the supported mixture limit.
// Invert the same monotone loss(rain) as the forward calculation.
function binTail(fit, loss = identity, inverse) {
  if (!fit?.shape) return null;
  return {
    max: loss(fit.max),
    probability(x) {
      let ar = x;
      if (inverse) ar = inverse(x);
      else if (loss !== identity) {
        let lo = fit.anchor, hi = Math.max(x, fit.max);
        while (loss(hi) < x && Number.isFinite(hi)) hi *= 2;
        for (let i = 0; i < 48; ++i) {
          const mid = (lo + hi) / 2;
          if (loss(mid) < x) lo = mid;
          else hi = mid;
        }
        ar = hi;
      }
      return 100 * Math.exp(-L0 * (ar / fit.anchor) ** fit.shape);
    }
  };
}
const identity = x => x;

module.exports = { fitRainTail, rainFromTail, binTail };
