// 预算快照的只读派生量。可供主进程及渲染端的容量统计直接共用。
// 派生时只认原数；旧记录的数值串可回显，不能参与另一轮计算。
const owns = (obj, key) => obj != null && Object.prototype.hasOwnProperty.call(obj, key);
function source(results, key) {
  return owns(results?.exact, key) ? results.exact[key] : results?.[key];
}
function exactNumber(results, key) {
  const value = source(results, key);
  return Number.isFinite(value) ? value : null;
}
function resultNumber(results, key) {
  const value = source(results, key);
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return Number.isFinite(n) ? n : null;
}

function carrierLimit(pct) {
  const limit = pct > 0 ? Math.floor(100 / pct) : null;
  return Number.isSafeInteger(limit) ? limit : null;
}

// ±50 dB 仅用于显示提示。判定时排除对数运算在边界处的舍入误差。
const BALANCE_WARNING_DB = 50;
const BALANCE_TOL_DB = 1e-11;
function isBalanceExtreme(margin) {
  return Number.isFinite(margin) && Math.abs(margin) > BALANCE_WARNING_DB + BALANCE_TOL_DB;
}

function balanceMarginOf(margin, powerToBandwidthDb) {
  if (!Number.isFinite(margin) || !Number.isFinite(powerToBandwidthDb)) return null;
  const m = margin - powerToBandwidthDb;
  return Number.isFinite(m) ? m : null;
}

// 单载波闭式标度律见 modeSolver.findBalanceMargin。上下行雨工况共用一份转发器资源，取内核实际占用率。
function resourceMetrics(results) {
  const n = key => exactNumber(results, key);
  const p = n('powerUsageRatio'), b = n('bandwidthUsageRatio');
  const ratio = p > 0 && b > 0 ? 10 * Math.log10(p / b) : null;
  const margin = n('linkmargin'), pa = n('paRecommendationdBResult');
  const balanceMargin = balanceMarginOf(margin, ratio);
  const watts = balanceMargin != null && pa != null ? 10 ** ((pa - ratio) / 10) : null;
  return {
    powerCarrierLimit: carrierLimit(p), bandwidthCarrierLimit: carrierLimit(b),
    powerBandwidthRatio: Number.isFinite(ratio) ? ratio : null,
    balanceMargin, balancePower: Number.isFinite(watts) && watts > 0 ? watts : null
  };
}

// 宽带热噪声用接收机输入、工作点系统温度和等效噪声带宽。
// 反求/指定 G/T 时设备噪温不一定与预算匹配，要求同一参考点闭合。
function receiverMetrics(results) {
  const n = key => exactNumber(results, key);
  const c = n('rxInputPowerResult'), t = n('appliedNoiseTempKResult');
  const bandwidth = n('noiseBW'), thermal = n('downlinkThermalCN');
  if (c == null) return {};
  const out = { rxInputDbm: c + 30 };
  // 端到端逐跳只有 10 lg(B/Hz)；显式为空的 kHz 不允许回填。
  const bandwidthDb = bandwidth > 0 ? 10 * Math.log10(bandwidth * 1e3) :
    source(results, 'noiseBW') === undefined ? n('RXnoiseBW') : null;
  if (!(t > 0) || bandwidthDb == null || thermal == null) return out;
  const density = -228.6 + 10 * Math.log10(t) + 30;
  const power = density + bandwidthDb;
  if (Math.abs(out.rxInputDbm - power - thermal) < 1e-7) {
    out.thermalNoiseDensity = density;
    out.thermalNoisePower = power;
  }
  return out;
}

// §8 共同可见率由引擎积分。单向再生的 visibilityFactor 也已在内核
// 切换到该向。零可见率时仍能根据给定条件传播概率校核全年统计。
function visibilityMetrics(results = {}) {
  const n = key => exactNumber(results, key);
  const v = n('visibilityFactor'), type = results.linkType;
  const up = results.uplinkS8, down = results.downlinkS8;
  // 旧版再生单向把全年值存成了 .toFixed(5) 串，未舍入值在该向 §8 快照内。
  const leg = type === 'uplink' ? up : type === 'downlink' ? down : null;
  const stored = source(results, 'systemAvailabilityResult');
  const annual = typeof stored === 'string' && stored.trim() && leg?.applied ? leg.systemAvailability : n('systemAvailabilityResult');
  const minutes = n('interruptionMinutes');
  if (type === 'laser' || type === 'isl' || type === 'chain' ||
      v == null || v < 0 || v > 1 || !Number.isFinite(annual) || minutes == null) return {};
  const u = up?.applied ? up.conditionalAvailability : null;
  const d = down?.applied ? down.conditionalAvailability : null;
  const conditional = type === 'uplink' ? u : type === 'downlink' ? d :
    Number.isFinite(u) && Number.isFinite(d) ?
      (results.sameSitePropagation ? Math.min(u, d) : u * d / 100) : null;
  if (!Number.isFinite(conditional) || conditional < 0 || conditional > 100 ||
      Math.abs(v * conditional - annual) > 1e-8 ||
      Math.abs(minutes - (1 - annual / 100) * 8766 * 60) > 1e-7) return {};
  const invisibleHours = (1 - v) * 8766;
  return {
    visibilityPct: 100 * v, visibleAvailability: conditional, annualAvailability: annual,
    invisibleHours, visibleOutageMinutes: Math.max(0, minutes - invisibleHours * 60)
  };
}

module.exports = { exactNumber, resultNumber, resourceMetrics, receiverMetrics, visibilityMetrics,
  BALANCE_WARNING_DB, BALANCE_TOL_DB, isBalanceExtreme, balanceMarginOf };
