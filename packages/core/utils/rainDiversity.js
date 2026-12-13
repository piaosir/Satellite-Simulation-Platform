// 多站独立中断概率模型。与 P.618-14 §2.2.4 相关性站点分集方法区分。
// 输入为各站不可用度 (%) 和最少可用站数。S 为同时中断的站数，
// 系统不可用度为 P(S ≥ M − nMin + 1)，仅 nMin = 1 时等于全部站不可用度之积。
// 切换中断按照次数和每次时长单独计算。

const parseOptional = value => value == null || (typeof value === 'string' && !value.trim())
  ? null : Number(value);

/**
 * 中断站数分布 P(S = j)，j = 0..M。DP 卷积 O(M²)。
 * p_i 升序卷积以压住尾部下溢。
 * @param {number[]} ps 各站不可用概率（0~1 的分数，不是百分数）
 */
function poissonBinomialPmf(ps) {
  if (!Array.isArray(ps) || ps.some(p => !Number.isFinite(p) || p < 0 || p > 1)) {
    throw new RangeError('站点中断概率无效');
  }
  const q = ps.slice().sort((a, b) => a - b);
  let f = [1];
  for (const p of q) {
    const g = new Array(f.length + 1).fill(0);
    for (let j = 0; j < f.length; j++) {
      g[j] += f[j] * (1 - p);
      g[j + 1] += f[j] * p;
    }
    f = g;
  }
  return f;
}

/** 尾概率 P(S ≥ L)。L ≤ 0 恒为 1；L > M 恒为 0 */
function tailAtLeast(pmf, L) {
  if (L <= 0) return 1;
  let s = 0;
  for (let j = Math.max(0, L); j < pmf.length; j++) s += pmf[j];
  return Math.min(1, Math.max(0, s));
}

/**
 * 系统聚合：给各站不可用度与「最少可用站数」，出系统不可用度。
 * @param {number[]} outagePcts 各站不可用度（%）
 * @param {number}   nMin       最少可用站数
 */
function aggregate(outagePcts, nMin) {
  if (!Array.isArray(outagePcts) || !outagePcts.length) throw new RangeError('缺少站点不可用度');
  const M = outagePcts.length;
  const minimum = parseOptional(nMin);
  if (!Number.isInteger(minimum) || minimum < 1 || minimum > M) throw new RangeError('最少可用站数超出参与站数范围');
  const ps = outagePcts.map(value => {
    const p = parseOptional(value);
    if (!Number.isFinite(p) || p < 0 || p > 100) throw new RangeError('站点不可用度超出范围');
    return p / 100;
  });
  const L = M - minimum + 1;
  const pmf = poissonBinomialPmf(ps);
  return { unavail: tailAtLeast(pmf, L), pmf, L, M, nMin: minimum, assumption: 'independent' };
}

// ============================================================================
// 切换预算（时间轴以「事件计数」进入）
// ============================================================================

const MIN_PER_YEAR = 525960;   // 365.25 d × 24 h × 60 min

/**
 * 切换预算：单次切换时长 × 年切换次数 → 年不可用度；反向给不可用预算 → 一年最多切几次。
 * 纯算术、无适用域。缺输入的项不给数（不编数）。
 * @param {object} o { tSwMin, uBudgetPct, nSwPerYear }
 */
function switchBudget(o) {
  o = o || {};
  const tSw = parseOptional(o.tSwMin);
  const uB = parseOptional(o.uBudgetPct);
  const n = parseOptional(o.nSwPerYear);
  const out = { tSwMin: tSw, uBudgetPct: uB };
  if ([tSw, uB, n].some(x => x !== null && (!Number.isFinite(x) || x < 0)) || uB > 100 ||
      (n != null && tSw != null && n * tSw > MIN_PER_YEAR)) {
    return { error: true, message: '切换预算超出范围' };
  }
  if (tSw > 0 && uB !== null) out.maxSwitchesPerYear = uB / 100 * MIN_PER_YEAR / tSw;
  if (n !== null) out.nSwPerYear = n;
  if (tSw !== null && n !== null) {
    out.switchUnavailPct = 100 * n * tSw / MIN_PER_YEAR;
    out.switchDowntimeH = n * tSw / 60;
  }
  return out;
}

module.exports = {
  poissonBinomialPmf, tailAtLeast, aggregate,
  switchBudget, MIN_PER_YEAR
};
