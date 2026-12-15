// GEO 与 NGSO 共用的固定增益弯管。输入均为未舍入的 dB 值。
const { strictNum } = require('./strictNum.js');
const inv = db => 10 ** (-db / 10);
const db = linear => 10 * Math.log10(linear);
// 零余量处只需功放和转发器回退的 dB 截距。私有符号不经 IPC 传入，防止探针作为正式预算返回。
const POWER_PROBE = Symbol('powerProbe');
function parallel(...values) {
  // 在最低 C/N 的相对参考面求和，极大衰减时也不把 dB 直接指数化至 Infinity。
  const floor = Math.min(...values);
  if (!Number.isFinite(floor)) throw new RangeError('合成载噪比无效');
  return floor - db(values.reduce((sum, v) => sum + inv(v - floor), 0));
}

function wetXpi(device, rain) {
  if (rain === Infinity) return device; // 无雨，无额外去极化项
  if (!Number.isFinite(rain)) throw new RangeError('雨致 XPD 缺测');
  return parallel(device, rain);
}

function upcReserve(mode, value, fade) {
  const raw = String(mode).trim();
  if (raw === '是' || raw.toLowerCase() === 'yes') return Math.max(0, fade);
  const custom = strictNum(value);
  return raw === '自定义' && Number.isFinite(custom) ? Math.max(0, custom) : 0;
}

// 参考点为整转发器 IBO/OBO 工作点，载波分得 10^(-K/10)。
// 上行雨量外的云、气体和闪烁已在 noRain 中。预留 U、雨增量 A 时，
// 实际提升 min(U,A)，未补偿 R=max(A-U,0)，雨时卫星功率和 PFD 回退 K+R。
// 因此 K = min(CT_上雨-R, CT_下雨) - CT_目标，额定 PA = P_无雨(K)+U+BO。
// 比较的是同一参考面的两次需求，交点恰是额定功率相等处。
function bentPipePower({
  up, dn, powerProbe, jointRain, upcMargin, carrierTotalCT, uplinkCT, dryDownCT, rainGtLoss,
  interferenceScale, upInterference, downInterference, islHops = 0, cIsl_CT,
  xpolUplinkFactor, xpolDownlinkFactor, uplinkRainXPD, downlinkRainXPD,
  referencePower, paBackoff, EIRPs, BOo
}) {
  const wetXpolUplinkFactor = wetXpi(xpolUplinkFactor, uplinkRainXPD);
  const wetXpolDownlinkFactor = wetXpi(xpolDownlinkFactor, downlinkRainXPD);
  const upFade = up.AT - up.noRain;
  const residualRainLoss = Math.max(0, upFade - upcMargin);
  const isl = islHops > 0 ? cIsl_CT - db(islHops) : Infinity;

  function scenario(upRain, downRain) {
    const effectiveXpolUplinkFactor = upRain ? wetXpolUplinkFactor : xpolUplinkFactor;
    const effectiveXpolDownlinkFactor = downRain ? wetXpolDownlinkFactor : xpolDownlinkFactor;
    const xpolUplinkCT = interferenceScale + effectiveXpolUplinkFactor;
    const xpolDownlinkCT = interferenceScale + effectiveXpolDownlinkFactor;
    const upCI = parallel(...upInterference, xpolUplinkCT);
    const downCI = parallel(...downInterference, xpolDownlinkCT);
    const downlinkCT = downRain ? dryDownCT - (dn.AT - dn.noRain) - rainGtLoss : dryDownCT;
    const uplinkTotalCT = parallel(uplinkCT, upCI);
    const downlinkTotalCT = parallel(downlinkCT, downCI);
    const totalCT = parallel(uplinkTotalCT, downlinkTotalCT, isl);
    const residual = upRain ? residualRainLoss : 0;
    return {
      upRain, downRain, upCI, downCI, effectiveXpolUplinkFactor, effectiveXpolDownlinkFactor,
      xpolUplinkCT, xpolDownlinkCT, downlinkCT, uplinkTotalCT, downlinkTotalCT,
      totalCT, residual, available: totalCT - residual
    };
  }

  // 显式回环或 §8 同址按共同降雨。不同站址沿用两种单端降雨设计工况。
  const wetUp = scenario(true, jointRain);
  const wetDown = jointRain ? wetUp : scenario(false, true);
  const uplinkRainDominant = wetUp.available < wetDown.available;
  const active = uplinkRainDominant ? wetUp : wetDown;
  const transponderCapacity = wetUp.available - carrierTotalCT;
  const RXtransponderCapacity = wetDown.available - carrierTotalCT;
  const actualTransponderCapacity = active.available - carrierTotalCT;
  const operatingBackoff = actualTransponderCapacity + active.residual;
  const nominalPower = referencePower - actualTransponderCapacity;
  const appliedUpc = active.upRain ? Math.min(upcMargin, Math.max(0, upFade)) : 0;
  const selectedPower = nominalPower + appliedUpc;
  const paRecommendationdB = nominalPower + upcMargin + paBackoff;
  if (powerProbe) return { paRecommendationdB, actualTransponderCapacity };
  const paRecommendation = 10 ** (paRecommendationdB / 10);
  const selectedPowerW = 10 ** (selectedPower / 10);
  const uplinkPowerRatio = 100 * inv(transponderCapacity);
  const downlinkPowerRatio = 100 * inv(RXtransponderCapacity);
  if (![paRecommendation, selectedPowerW, uplinkPowerRatio, downlinkPowerRatio]
    .every(x => x > 0 && Number.isFinite(x))) throw new RangeError('功率工作点超出数值范围');
  return {
    ...active, wetXpolUplinkFactor, wetXpolDownlinkFactor, selectedPower, selectedPowerW,
    paRecommendation, paRecommendationdB, appliedUpc, nominalPower, uplinkRainDominant,
    totalCTRain: wetUp.available, downlinkComponent: wetDown.available,
    uplinkPowerRatio, downlinkPowerRatio, actualTransponderCapacity, operatingBackoff,
    transponderCapacity, RXtransponderCapacity, eirpPerCarrier: EIRPs - BOo - transponderCapacity,
    RXeirpPerCarrier: EIRPs - BOo - RXtransponderCapacity
  };
}
module.exports = { bentPipePower, upcReserve, wetXpi, parallel, POWER_PROBE };
