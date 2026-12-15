// P.618 §8 d–f. Invert each conditional CCDF at the same impairment
// threshold. Outside a row's domain propagate an interval, never a point.
const { MIN_RAIN_P } = require('./probability.js');
function distribution(bins, nodes, evaluate, tailForBin) {
  const mass = bins.reduce((s, b) => s + b.w, 0);
  if (!Number.isFinite(mass) || mass <= 0 || bins.some(b => !Number.isFinite(b.w) || b.w<0) ||
      nodes.length < 2 || nodes.some((p,i) => !Number.isFinite(p) || p<=0 || p>100 || (i>0 && p<=nodes[i-1])))
    throw new RangeError('仰角分布权重或概率节点无效');
  const rows = bins.map(b => {
    const values = Float64Array.from(nodes, (p,j) => {
      const db = evaluate(b,p,j);
      if (!Number.isFinite(db)) throw new RangeError('仰角箱损伤量缺测');
      return db;
    });
    const tail = tailForBin?.(b);
    // Some low-angle curves turn back before the last tabulated point.
    // Bridge just the overhang in log(p), keeping both endpoints and all
    // subsequent samples. The inverse then joins the tail without a jump.
    let bridge = 0;
    if (tail && values[1] >= values[0]) {
      bridge = values.findIndex(v => v < values[0]);
      if (bridge > 1) {
        const span = Math.log(nodes[bridge] / nodes[0]);
        for (let j = 1; j < bridge; ++j)
          values[j] = values[0] + (values[bridge] - values[0]) * Math.log(nodes[j]/nodes[0]) / span;
      }
    }
    return { w: b.w / mass, values, tail, bridge, constant:b.deterministic && values.every(v => v===values[0]) };
  });
  const n = nodes.length - 1;
  const logs = nodes.map(Math.log);
  const one = nodes.indexOf(1), five = nodes.indexOf(5);
  function probability(x) {
    if (!Number.isFinite(x)) throw new RangeError('损伤门限无效');
    let lower = 0, upper = 0, unknownWeight = 0;
    let extrapolated = false;
    for (const { w, values: a, tail, bridge, constant } of rows) {
      // 无雨云闪烁的高空路径，分层气体只随仰角变化。此箱的 CCDF 是阶跃。
      if (constant) {
        if (x < a[0]) { lower += w*100; upper += w*100; }
        continue;
      }
      // A capped loss has zero probability of strictly exceeding its maximum.
      if (tail?.capped && x >= tail.max) continue;
      if (x > a[0] && tail) {
        const q = w * tail.probability(x);
        lower += q;
        upper += q;
        extrapolated = true;
        continue;
      }
      if (x > a[0] || x < a[n]) {
        lower += w * (x > a[0] ? 0 : nodes[n]);
        upper += w * (x > a[0] ? nodes[0] : 100);
        unknownWeight += w;
        continue;
      }
      let lo = 0, hi = n;
      while (hi - lo > 1) {
        const j = (lo + hi) >> 1;
        if (a[j] > x) lo = j;
        else hi = j;
      }
      // Invert in log(p). Local cubic interpolation stays on the same
      // analytic branch (rain beta changes at 1%, total at 5%).
      const t = a[hi] === a[lo] ? 0 : (a[lo] - x) / (a[lo] - a[hi]);
      let logP = logs[lo] + (logs[hi] - logs[lo]) * t;
      if (hi <= bridge) extrapolated = true;
      else if (one >= 3 && five - one >= 3 && hi <= five) {
        const start = hi <= one ? Math.max(0, Math.min(lo-1,one-3)) : Math.max(one, Math.min(lo-1,five-3));
        let v = 0;
        for (let j = start; j < start + 4; j++) {
          let term = logs[j];
          for (let k = start; k < start + 4; k++) {
            if (k !== j) term *= (x - a[k]) / (a[j] - a[k]);
          }
          v += term;
        }
        if (v >= logs[lo] && v <= logs[hi]) logP = v;
      }
      const q = w * Math.exp(logP);
      lower += q;
      upper += q;
    }
    return { lower, upper, unknownWeight, p: unknownWeight ? null : lower, extrapolated };
  }
  const ceiling = Math.max(...rows.map(r => r.tail?.max ?? r.values[0]));
  function quantile(p) {
    if (!Number.isFinite(p) || p < (tailForBin ? MIN_RAIN_P : nodes[0]) || p > nodes[n]) return { value: null, status: 'range' };
    if (ceiling === 0) return { value: 0, status: 'dry' };
    function solve(key) {
      let l = 0, h = ceiling;
      if (probability(h)[key] > p + 1e-12) return null;
      for (let j = 0; j < 50; j++) {
        const x = (l + h) / 2;
        if (probability(x)[key] >= p) l = x;
        else h = x;
      }
      return h;
    }
    const lower = solve('lower');
    if (lower == null) return { value:null, status:'bounded', lower, upper:null };
    const tail = probability(lower);
    if (!tail.unknownWeight) return { value: lower, status: 'ok', extrapolated: tail.extrapolated };
    const upper = solve('upper');
    return { value: null, status: 'bounded', lower, upper, unknownWeight: tail.unknownWeight };
  }
  return { probability, quantile, ceiling };
}

const nodes = [];
for (const [a,b,n] of [[0.001,1,384],[1,5,96],[5,50,64]]) {
  for (let i=0; i<n; i++) nodes.push(i === 0 && a === 5 ? 5 + 1e-12 : a * (b/a) ** (i/n));
  if (b === 5) nodes.push(5);
}
nodes.push(50);
const rainNodes = nodes.filter(p => p <= 5);

module.exports = { distribution, nodes, rainNodes };
