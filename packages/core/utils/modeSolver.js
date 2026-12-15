// GEO 链路预算「计算方式」求解器（自小程序 pages/index 反向/正向逻辑移植，主进程内求解）。
// 引擎 calculateLinkBudget 本身是「给定余量 → 算功放/带宽」的反向模型；本模块在其外层
// 决定喂入的余量，实现四种计算方式，全部归结为「定出余量后再算一次」：
//   margin      设置余量：直接用输入余量算功放（引擎默认行为）
//   power       设置瓦数：由目标功放功率解析反推余量（P_dBW = 余量 + K）
//   balance     功带平衡：令分配带宽 = 功率带宽 的余量（闭式解，见 findBalanceMargin）
//   overbalance 超发功带平衡：平衡余量 + 超发 x dB（功放超发 x dB ⇒ 余量同抬 x dB，自动）

const { calculateLinkBudget } = require('./linkCalculator.js');
const { balanceMarginOf, BALANCE_TOL_DB } = require('./budgetMetrics.js');
// 求解器自己读的几项入参（目标余量 / 功放功率 / 超发量）与引擎同一严格口径：「40 W」不按前缀读成 40
const { strictNum } = require('./strictNum.js');
const { POWER_PROBE } = require('./bentPipePower.js');
// NGSO 引擎独立加载并容错（其依赖在个别环境可能加载异常，不应连累 GEO 主链路）
let calculateLinkBudgetNGSO = null;
try { calculateLinkBudgetNGSO = require('./linkCalculatorNGSO.js').calculateLinkBudget; }
catch (e) { /* NGSO 引擎不可用时 computeLinkModeNGSO 会返回明确报错 */ }

// 当前求解使用的引擎（GEO 默认）。所有 calcWithMargin/findBalanceMargin/findMarginByPower
// 都经此间接调用，实现「同一套四种计算方式逻辑，GEO/NGSO 共用」。
let ENGINE = calculateLinkBudget;

function calcWithMargin(satParams, inputs, margin, options) {
  return ENGINE(satParams, { ...inputs, margin }, options);
}

// 直接比较全精度带宽比的 dB 值，与载波大小和显示精度无关。
function powerToBandwidthDb(data) {
  const { allocBandwidthResult: alloc, PowerBWResult: power } = data.exact;
  return alloc > 0 && power > 0 ? 10 * Math.log10(power / alloc) : NaN;
}

function balanceFailure() {
  return { success: false, code: 'NO_BALANCE', message: '功带平衡无解' };
}

// 功带平衡：令分配带宽 = 功率带宽 的余量。
//
// 引擎里余量只从 carrierTotalCT = 载波门限 + margin 一处进入：功率占用 = 10^((carrierTotalCT − 转发器可用C/T)/10)，
// 功率带宽 = 功率占用 × 转发器带宽，分配带宽只由速率 / 调制 / 滚降定 ⇒ 功率带宽 ∝ 10^(margin/10)，平衡点闭式可解：
//     m* = m₀ + 10·lg(分配带宽 / 功率带宽(m₀))
// 高级计算（shared/advBalance.js 的「单载波平衡点」）用的是同一条标度律，两处的平衡余量由此逐位对得上。
// 在零余量处直接取 dB 截距，避免将极大或极小的中间功率转换为瓦数后溢出。
function findBalanceMargin(satParams, inputs) {
  const base = calcWithMargin(satParams, inputs, 0, POWER_PROBE);
  if (!base.success) return base;
  // 功率带宽 = 转发器带宽 × 10^(-回退/10)。分配带宽单位为 kHz，转发器带宽单位为 MHz。
  const { actualTransponderCapacityResult: backoff, allocBandwidthResult: khz, transponderBandwidthResult: mhz } = base.data.exact;
  const ratioDb = 10 * (Math.log10(mhz) + 3 - Math.log10(khz)) - backoff;
  const margin = balanceMarginOf(0, ratioDb);
  if (margin == null) return balanceFailure();
  const check = calcWithMargin(satParams, inputs, margin);
  if (!check.success) return check;
  if (!(Math.abs(powerToBandwidthDb(check.data)) <= BALANCE_TOL_DB)) return balanceFailure();
  return { success: true, margin };
}

// 设置瓦数：解析反推余量（只需 2 次计算，全程高精度）
function findMarginByPower(satParams, inputs, targetPaPowerW) {
  const watts = strictNum(targetPaPowerW);
  if (!(watts > 0 && Number.isFinite(watts))) return { success: false, message: '功放功率(W) 无效' };
  // 设置瓦数时余量是未知量，直接在零余量处取截距，避免受另一模式留存的大余量干扰。
  // 极强吸收时，零余量需要的额定 W 可能超出双精度范围，但给定功率的 dB 余量仍可求解。
  const base = calcWithMargin(satParams, inputs, 0, POWER_PROBE);
  if (!base.success) return { success: false, message: base.message || '基准计算失败' };
  const K = base.data.exact.paRecommendationdBResult;
  if (!Number.isFinite(K)) return { success: false, message: '功放工作点无效' };
  return { success: true, margin: 10 * Math.log10(watts) - K };
}

// 统一入口。opt: { mode, powerW, overDb }
function computeLinkMode(satParams, inputs, opt) {
  opt = opt || {};
  const mode = opt.mode || 'margin';

  if (mode === 'margin') {
    const final = ENGINE(satParams, inputs, opt);
    if (!final.success) return final;
    final.data.solveMode = mode;
    // resolvedMargin＝真正喂进引擎的那个余量，必须全精度：本方式下它就是输入本身，别从
    // data.marginResult 回读——那是显示值（toFixed(2)），4.567 会读成 4.57。高级计算拿它做
    // 归一功率带宽 A = 功率带宽 / 10^(余量/10) 的基准，0.005 dB 的截断会让配平结果整体偏同样的量，
    // 反复应用还会在两个值之间来回跳。空余量走引擎默认（3 dB），此时才回读。
    const m = strictNum(inputs && inputs.margin);
    return {
      success: true, data: final.data, mode,
      ...(final.effectiveInputs ? { effectiveInputs: final.effectiveInputs } : {}),
      resolvedMargin: Number.isFinite(m) ? m : final.data.exact.marginResult
    };
  }

  let resolvedMargin, overDb;
  if (mode === 'power') {
    const s = findMarginByPower(satParams, inputs, opt.powerW);
    if (!s.success) return s;
    resolvedMargin = s.margin;
  } else if (mode === 'balance') {
    const s = findBalanceMargin(satParams, inputs);
    if (!s.success) return s;
    resolvedMargin = s.margin;
  } else if (mode === 'overbalance') {
    overDb = opt.overDb == null || String(opt.overDb).trim() === '' ? 0 : strictNum(opt.overDb);
    if (!Number.isFinite(overDb)) return balanceFailure();
    const s = findBalanceMargin(satParams, inputs);
    if (!s.success) return s;
    resolvedMargin = s.margin + overDb;
    if (!Number.isFinite(resolvedMargin)) return balanceFailure();
  } else {
    return { success: false, message: '未知计算方式：' + mode };
  }

  const final = calcWithMargin(satParams, inputs, resolvedMargin, opt);
  if (!final.success) return final;
  if (mode === 'balance' || mode === 'overbalance') {
    const residualDb = powerToBandwidthDb(final.data) - (overDb ?? 0);
    if (!(Math.abs(residualDb) <= BALANCE_TOL_DB)) return balanceFailure();
  }
  final.data.solveMode = mode;
  if (mode === 'overbalance') final.data.exact.overDb = overDb;
  return { success: true, data: final.data, resolvedMargin, mode,
    ...(final.effectiveInputs ? { effectiveInputs: { ...final.effectiveInputs,
      ...(mode === 'overbalance' ? { overDb } : {}) } } : {}) };
}

// NGSO「计算方式」求解器：复用上面全部四种方式逻辑，仅切换引擎为 NGSO，
// 并永久将星间链路跳数强制为 0（NGSO 预算模块已删除 ISL）。
function computeLinkModeNGSO(satParams, inputs, opt) {
  if (!calculateLinkBudgetNGSO) {
    return { success: false, message: 'NGSO 引擎不可用（linkCalculatorNGSO 加载失败）' };
  }
  const sp = Object.assign({}, satParams || {}, { islHops: 0 });
  const prev = ENGINE;
  ENGINE = calculateLinkBudgetNGSO;
  try {
    return computeLinkMode(sp, inputs || {}, opt || {});
  } finally {
    ENGINE = prev; // 复位，保证 GEO 调用不受影响
  }
}

module.exports = { computeLinkMode, computeLinkModeNGSO, findBalanceMargin, findMarginByPower };
