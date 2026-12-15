// All probabilities are annual percentages. Only repair cancellation at model nodes.
const MIN_RAIN_P = 0.00001;
const MIN_P618_P = 0.001;
const nodes = [MIN_RAIN_P, 0.0001, MIN_P618_P, 0.002, 0.003, 0.005, 0.01, 0.02, 0.03, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2, 3, 5, 10, 20, 30, 50];
function normalizeP(p) {
  if (!Number.isFinite(p)) return NaN;
  for (const node of nodes) if (Math.abs(p - node) <= 100 * Number.EPSILON) return node;
  return p;
}
function exceedance(availability) {
  return Number.isFinite(availability) ? normalizeP(100 - availability) : NaN;
}

// ITU-R P.841-7, Annex 1 (1), (4), Table 1: global slant-path attenuation.
function worstMonth(p, Q1 = 2.85, beta = 0.13) {
  if (!Number.isFinite(p) || !(p >= 0 && p <= 100)) return NaN;
  if (p <= (Q1 / 12) ** (1 / beta)) return 12 * p;
  if (p <= 3) return Q1 * p ** (1 - beta);
  const q = Q1 * 3 ** -beta;
  return p <= 30 ? q * p : q * p * (p / 30) ** (Math.log(q) / Math.log(0.3));
}
module.exports = { normalizeP, exceedance, worstMonth, MIN_RAIN_P, MIN_P618_P };
