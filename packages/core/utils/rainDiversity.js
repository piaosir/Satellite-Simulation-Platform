// 多站独立中断概率模型和 P.618-14 §2.2.4.1 双站降雨相关模型。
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

// P.618-14 §2.2.4.1 (27)–(36). Probabilities below are fractions.
// Integrate the derivative of the bivariate normal CDF with rho=sin(t).
// This removes the singularity at rho=1. The univariate survival function
// uses the same integral with equal thresholds and perfect correlation.
const invQ = p => Math.SQRT2 * require('./itu/p840.js').erfcinv(2*p);
function integral(f,a,b) {
  function split(l,r,x,y,z,whole,eps,depth) {
    const m=(l+r)/2, p=f((l+m)/2), q=f((m+r)/2);
    const left=(m-l)*(x+4*p+y)/6, right=(r-m)*(y+4*q+z)/6;
    const err=left+right-whole;
    if (!depth || Math.abs(err)<15*eps) return left+right+err/15;
    return split(l,m,x,p,y,left,eps/2,depth-1)+split(m,r,y,q,z,right,eps/2,depth-1);
  }
  const x=f(a),y=f((a+b)/2),z=f(b);
  return split(a,b,x,y,z,(b-a)*(x+4*y+z)/6,1e-14,22);
}
function Q(x) {
  if (x<0) return 1-Q(-x);
  if (x>=10) return 0;
  return integral(t=>Math.exp(-t*t/2),x,10)/Math.sqrt(2*Math.PI);
}
function jointQ(x,y,rho) {
  if (rho>=1) return Q(Math.max(x,y));
  const v=integral(t=>{
    const r=Math.sin(t);
    return Math.exp(-((x-y)**2/(1-r)+(x+y)**2/(1+r))/4);
  },0,Math.asin(rho));
  return Q(x)*Q(y)+v/(2*Math.PI);
}
function fitRain(rainPct, attenuation) {
  if (!(rainPct>0 && rainPct<100)) throw new RangeError('缺少有效年降雨概率');
  const pairs=[.01,.02,.03,.05,.1,.2,.3,.5,1,2,3,5].filter(p=>p<rainPct)
    .map(p=>[invQ(p/rainPct),Math.log(attenuation(p))]);
  if (pairs.length<2 || pairs.some(row=>!row.every(Number.isFinite)))
    throw new RangeError('雨衰拟合样本不足');
  const mean=f=>pairs.reduce((s,[x,y])=>s+f(x,y),0)/pairs.length;
  const mx=mean(x=>x), my=mean((x,y)=>y);
  const sigma=mean((x,y)=>(x-mx)*(y-my))/mean(x=>(x-mx)**2);
  if (!(sigma>0)) throw new RangeError('雨衰拟合无效');
  return {m:my-sigma*mx,sigma,rainPct};
}
function jointOutage(a,b,km,nMin=1) {
  if (!(km>=0 && Number.isFinite(km)) || ![1,2].includes(nMin))
    throw new RangeError('站间距离或最少可用站数无效');
  const rhoR=.7*Math.exp(-km/60)+.3*Math.exp(-((km/700)**2));
  const rhoA=.94*Math.exp(-km/30)+.06*Math.exp(-((km/500)**2));
  const z=s=>s.conditional == null ? (Math.log(s.threshold)-s.m)/s.sigma : invQ(s.conditional);
  if (![a,b].every(s=>s.threshold>0 && Number.isFinite(z(s)))) throw new RangeError('雨衰门限无效');
  const pr=jointQ(invQ(a.rainPct/100),invQ(b.rainPct/100),rhoR);
  const pa=jointQ(z(a),z(b),rhoA);
  const both=pr*pa;
  const sum=(a.rainPct*Q(z(a))+b.rainPct*Q(z(b)))/100;
  const pmf=[1-sum+both,Math.max(0,sum-2*both),both];
  return {M:2,nMin,L:3-nMin,pmf,unavail:tailAtLeast(pmf,3-nMin),assumption:'p618',km,pr,pa,rhoR,rhoA};
}
module.exports = {
  jointOutage, fitRain,
  poissonBinomialPmf, tailAtLeast, aggregate,
  switchBudget, MIN_PER_YEAR
};
