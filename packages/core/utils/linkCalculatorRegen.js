// utils/linkCalculatorRegen.js
// 再生式链路预算引擎（v1：再生式上行）。
//
// 物理口径：再生式载荷在星上解调 / 再生比特流，上行与下行彻底解耦——端到端不再是弯管的
// 「上行 C/N ⊕ 下行 C/N」噪声级联。对「再生式上行」而言，链路总 C/N 就是上行 C/(N+I)，
// 门限余量据此判定；转发器（SFD/IBO/OBO/带宽）与下行一概不参与。
//
// 实现：复用已对标小程序、经 ITU-R 全精度校验的 NGSO 引擎算出上行「功率链」全部物理量
// （几何/EIRP/各项衰减/到达卫星热噪声 C/N），干扰部分则改用「直接合并」——
//   · NGSO/GEO 引擎的上行干扰走弯管口径：把四路 C/I 折算到转发器 SFD·带宽·回退再与整转发器
//     载波 C/T 线性合成（uplinkCT − uplinkTotalCT）。那套是为「整转发器内多载波 + 转发器噪声」
//     而设，对再生式星上单载波接收并不适用，会高估干扰损失。
//   · 再生式直接合并：四路 C/I（C/ACI·C/ASI·C/XPI·C/IM，皆为固定 dB，与功放无关；rain 去极化
//     已并入 effectiveXpolUplinkFactor）在线性域功率相加得总 C/I，再与到达卫星热噪声 C/N 并联
//     得上行 C/(N+I)：  C/(N+I) = −10·lg( 10^(−C/N_th/10) + Σ 10^(−C/I_i/10) )。
//
// 关键性质：干扰各路与功放无关，热噪声 C/N 随功放输出严格 1:1（dB 域线性）。因此：
//   · 设置功放(power)：给定功放 W → 引擎算出该功率下热噪声 C/N → 直接合并干扰得 C/(N+I) →
//     余量 = C/(N+I) − 门限 C/N。
//   · 设置余量(margin)：先跑一次拿到 (热噪声 C/N₀, 干扰线性和, 门限, 功放 dBW₀)，由「目标
//     C/(N+I)=门限+余量」反解所需热噪声线性份额 = 目标线性 − 干扰线性 → 所需热噪声 C/N →
//     所需功放 W（热噪声与功放 1:1），再以 power 模式重算得到完全自洽的结果。
//
// 下行 / 转发器参数在再生口径下数学上相消，但引擎需要一套完整入参才能良定求解——由渲染层
// buildRegenParams 提供 NGSO 默认占位值（本模块不重复内置默认，保持职责单一）。

const modeSolver = require('./modeSolver.js');
// 入参数值键的严格口径（与 GEO / NGSO 引擎同一份）：本模块自己也直接读几项卫星 / 星间入参（干扰 C/I、
// 激光功率链），先过一遍，非法串按留空取缺省、合法值原样 → 合法输入逐位不变
const strictNumMod = require('./strictNum.js');
// 星间链路(ISL)需 islHops=1 走 NGSO 引擎的 RF 星间预算，而 modeSolver.computeLinkModeNGSO 会强制 islHops=0，
// 故直接引原始 NGSO 引擎（容错加载）。
let _calcNGSO = null;
try { _calcNGSO = require('./linkCalculatorNGSO.js').calculateLinkBudget; } catch (e) { /* 不可用时 computeRegenIslMode 报错 */ }

// —— 出参小数位增量 FX ——（与 linkCalculator.js 同一机制，逐字对齐；改一处务必改另两处）
//
// 本模块只负责再生式那几个改写字段，功率链本身来自 NGSO 引擎——故扫描期间两边都要抬，
// 由 utils/linkSweep.js 一并置 4 并在 finally 里复位。默认 0，逐位与从前完全相同。
// 详细缘由（取整把小跨度的场压成直角阶梯）见 linkCalculator.js 文件头。
let FX = 0;

/**
 * 设置出参小数位增量。
 * @param {number} n 增量位数（夹到 0~8 的整数）
 * @returns {number} 改动前的值——调用方在 finally 里原样写回即可精确复位（可嵌套）
 */
function setOutputPrecisionBoost(n) {
  const prev = FX;
  const v = Math.round(Number(n) || 0);
  FX = v < 0 ? 0 : (v > 8 ? 8 : v);
  return prev;
}

function _num(v) { const n = parseFloat(v); return isNaN(n) ? null : n; }

// 再生式直接并联干扰时，留空的 ACI / ASI / IM 是「不计入」，与借用的弯管引擎缺省不同。
// 快照保留这层真实语义；XPI 仍由基础引擎的设备值与雨致去极化求得。
function _capturedInputs(result, sat, targetMargin) {
  if (!result || !result.effectiveInputs) return {};
  const effectiveInputs = {
    satParams: { ...result.effectiveInputs.satParams },
    linkParams: { ...result.effectiveInputs.linkParams }
  };
  // 再生上行的 NGSO 内部余量与本模块的目标余量不同，分别留底，避免报告把求解中间值写成目标。
  if (targetMargin !== undefined) effectiveInputs.targetMargin = targetMargin;
  for (const key of ['aciUplinkFactor', 'adjUplinkFactor', 'hpaIntermodFactor',
    'aciDownlinkFactor', 'adjDownlinkFactor', 'xpdrIntermodFactor']) {
    effectiveInputs.satParams[key] = sat[key];
  }
  return { effectiveInputs };
}

// 再生式上行干扰的「直接合并」：四路 C/I（dB）在线性域功率相加，返回 Σ 10^(−C/I_i/10)。
// XPI 取已并入 rain 去极化的 effectiveXpolUplinkFactor（ITU-R P.618-14 §4.1）；缺失时回退设备 XPI。
// 干扰项均为固定 dB、与功放无关。无有效干扰项时返回 0（视为无干扰）。
function _regenIntfLinear(d, sat) {
  sat = sat || {};
  const xpiEff = _num(d.effectiveXpolUplinkFactorResult);
  const terms = [
    _num(sat.aciUplinkFactor),                              // C/ACI 邻道
    _num(sat.adjUplinkFactor),                              // C/ASI 邻星
    xpiEff != null ? xpiEff : _num(sat.xpolUplinkFactor),   // C/XPI 交叉极化（含 rain 去极化）
    _num(sat.hpaIntermodFactor),                            // C/IM  高功放互调
  ];
  let lin = 0;
  for (const v of terms) if (v != null && isFinite(v)) lin += Math.pow(10, -v / 10);
  return lin;
}

// 再生式上行 C/(N+I)（dB）：到达卫星热噪声 C/N 与直接合并干扰并联。热噪声缺失时返回 null。
function _regenUplinkCN(d, sat) {
  const thermal = _num(d.uplinkThermalCN);
  if (thermal == null) return null;
  const totalLin = Math.pow(10, -thermal / 10) + _regenIntfLinear(d, sat);
  return -10 * Math.log10(totalLin);
}

// RR Art.21 Table 21-4 的 PFD 一组出参（NGSO 引擎按弯管口径 transponderOutputEIRP 算，见 itu/art21.js）：
//   再生下行 = 卫星下行 EIRP（EIRPsResult）直发 → 自由空间 PFD 与余量整体平移 Δ = EIRPs − 转发器输出 EIRP，
//     限值、参考带宽、所用行不变（PFD 只随 EIRP 平移；占用带宽与引擎 psdBandwidth 同一把尺）；
//   再生上行 / 星间 = 没有这条星地下行 → 整组清空，免得界面拿弯管口径的数当本链路的读数。
const ART21_NUM_KEYS = ['ituPfdBandMarginResult','ituPfdExceptionMarginResult','pfdFreeSpaceRefBwResult', 'ituPfdLimitResult', 'ituPfdMarginResult', 'ituPfdLimitPerM2', 'ituPfdRefBandwidth'];
function _art21Clear(d) {
  for (const k of ART21_NUM_KEYS) if (k in d) d[k] = null;
  if ('ituPfdRowResult' in d) d.ituPfdRowResult = '';
  if ('ituPfdMissingResult' in d) d.ituPfdMissingResult = '';
  return d;
}
function _art21RegenDownlink(d) {
  const eirp = _num(d.EIRPsResult), bp = _num(d.transponderOutputEIRP);
  if (eirp == null || bp == null) return d;
  const delta = eirp - bp;
  const fs = _num(d.pfdFreeSpaceRefBwResult);
  if (fs != null) d.pfdFreeSpaceRefBwResult = (fs + delta).toFixed(2 + FX);
  for (const k of ['ituPfdMarginResult','ituPfdBandMarginResult','ituPfdExceptionMarginResult']) {
    if (_num(d[k]) != null) d[k] = _num(d[k]) - delta;
  }
  return d;
}

// 把结果对象重标为再生式上行专属（合计 C/N = 直接合并的上行 C/(N+I)）。就地改写并返回。
function _groundResult(data) {
  const d = { ...data, ...data.exact };
  // The independent downlink always uses the wet path, regardless of
  // which of the two transparent-transponder scenarios required more power.
  d.effectiveXpolDownlinkFactorResult = d.wetXpolDownlinkFactorResult;
  d.appliedDownlinkRainXpd = d.downlinkRainXpdStatus === 'equipment' ? null : d.downlinkRainXPDResult;
  d.appliedDownlinkXpdBound = d.wetDownlinkXpdBound ?? null;
  Object.defineProperty(d, 'original', { value: data });
  return d;
}

// A regenerative hop has its own carrier, noise bandwidth and interference budget.
function _finishGround(d, side) {
  const cn = _num(d.carrierTotalCN);
  const hz = _num(d.RXnoiseBW);
  if (cn != null && hz != null) {
    d.carrierTotalCN0 = d['actual' + side + 'CN0'] = cn + hz;
    d.carrierTotalCT = d['actual' + side + 'CT'] = cn + hz - 228.6;
  }
  const exact = {};
  for (const [key, x] of Object.entries(d)) {
    if (typeof x !== 'number') continue;
    if (!Number.isFinite(x)) { d[key] = null; continue; }
    exact[key] = x;
    if (d.original.exact?.[key] === x) d[key] = d.original[key];
    else if ((key === 'interruptionHours' || key === 'interruptionMinutes') && x > 0 && x < 1)
      d[key] = x.toFixed(7 + FX);
    else d[key] = x.toFixed(3 + FX);
  }
  Object.defineProperty(d, 'exact', { value: exact, enumerable: true });
  return d;
}

function _reframeUplinkOnly(d, sat) {
  _art21Clear(d);
  const thr = _num(d.thresholdCN);
  // 上行 C/(N+I)：直接合并干扰口径重算，覆盖引擎原弯管口径 uplinkCN。热噪声缺失时兜底用引擎值。
  let upCN = _regenUplinkCN(d, sat);
  if (upCN == null) upCN = _num(d.uplinkCN);
  if (upCN != null) {
    d.uplinkCN = upCN;
    d.uplinkWithIslCN = upCN;   // 再生无 ISL：含 ISL 值退化为 uplinkCN
    d.carrierTotalCN = upCN;
    // 上行干扰等效 C/I（= 直接合并总 C/I），供瀑布「干扰损失」与详情展示
    const intfLin = _regenIntfLinear(d, sat);
    d.uplinkInterferenceCN = intfLin > 0 ? (-10 * Math.log10(intfLin)) : '';
    if (thr != null) {
      const m = upCN - thr;
      d.linkmargin = m;
      d.marginResult = m;
      // Eb/N₀·Es/N₀ 实际值 = 门限值 + 再生单侧余量（覆盖引擎按弯管合成余量算出的陈旧字段，
      // 否则表内出现 Eb/N₀ ≠ 门限 Eb/N₀ + 系统余量 的自相矛盾）
      const ebnoThr = _num(d.ebnoResult), esnoThr = _num(d.esnoResult);
      if (ebnoThr != null) d.ebnoActualResult = (ebnoThr + m);
      if (esnoThr != null) d.esnoActualResult = (esnoThr + m);
      // 3GPP NTN 的 snr 行同理（DVB 行 snrThresholdEffResult 是空串，_num 给 null，这一行不动）
      const snrThr = _num(d.snrThresholdEffResult);
      if (snrThr != null) d.snrActualResult = (snrThr + m);
    }
  }
  // 再生式：上行与下行彻底解耦，系统可用度就是上行可用度——弯管的「上行×下行」联合可用度
  // （NGSO 引擎默认口径）在再生下不成立，会低估真实可用度，须重标为上行专属并同步中断时长。
  const upAvail = d.uplinkS8 ? d.uplinkS8.systemAvailability : _num(d.uplinkAvailabilityResult);
  d.visibilityFactor = d.uplinkS8?.visFrac ?? 1;
  d.sameSitePropagation = false;
  if (upAvail != null && upAvail < 100) {
    d.systemAvailabilityResult = upAvail.toFixed(5 + FX);
    const unavail = (100 - upAvail) / 100;
    const interruptionMinutes = unavail * 365.25 * 24 * 60;
    d.interruptionMinutes = interruptionMinutes;
    d.interruptionHours = (interruptionMinutes / 60);
  }
  // 单程时延：引擎按弯管口径给的是「上行段 + 下行段」，再生上行只有上行这一跳 → 取上行段，下行段清空。
  // 窗口侧 regenModeScope.regenHopDelay 同口径（幂等）；参数扫描 / 地理场图直取引擎出参，也靠这里才对。
  if (d.linkDelayUpResult != null && d.linkDelayUpResult !== '') d.linkDelayResult = d.linkDelayUpResult;
  d.linkDelayDownResult = '';
  // 下行/转发器在再生口径下不参与——清空展示字段，避免瀑布/汇总误读弯管量
  d.downlinkCN = '';
  d.regenerative = true;
  d.linkType = 'uplink';
  return _finishGround(d, 'Uplink');
}

// 计算方式求解（再生式上行）。opt: { mode:'margin'|'power', powerW }
// 返回 { success, data, mode, resolvedMargin } 或 { success:false, message }
function computeRegenUplinkMode(satParams, inputs, opt) {
  opt = opt || {};
  const mode = opt.mode === 'power' ? 'power' : 'margin';
  const sp = strictNumMod.strictInputs(satParams || {}, strictNumMod.LINK_SAT_NUM_KEYS);
  const inp = { ...strictNumMod.strictInputs(inputs || {}, strictNumMod.LINK_INPUT_NUM_KEYS),
    groundSide:'up' };

  if (mode === 'power') {
    const w = strictNumMod.strictNum(opt.powerW);
    if (!(w > 0)) return { success: false, message: '功放功率(W) 无效' };
    const r = modeSolver.computeLinkModeNGSO(sp, inp, { mode: 'power', powerW: w, captureInputs: opt.captureInputs });
    if (!r || !r.success) return r;
    const d = _reframeUplinkOnly(_groundResult(r.data), sp);
    return { success: true, data: d, mode: 'power', resolvedMargin: _num(d.exact?.linkmargin ?? d.linkmargin), ..._capturedInputs(r, sp) };
  }

  // margin：目标上行余量 M → 反解所需热噪声 C/N → 求所需功放 W → 以 power 模式重算得到自洽结果
  const M = parseFloat(inp.margin);
  const targetMargin = isNaN(M) ? 3 : M;
  const base = modeSolver.computeLinkModeNGSO(sp, inp, { mode: 'margin', captureInputs: opt.captureInputs });
  if (!base || !base.success) return base;
  const d0 = _groundResult(base.data);
  const thermal0 = _num(d0.uplinkThermalCN);         // 基准热噪声 C/N（随功放 1:1 平移）
  const thr0 = _num(d0.thresholdCN);
  const paDb0 = _num(d0.paRecommendationdBResult);   // 基准功放建议功率(dBW)
  if (thermal0 == null || thr0 == null || paDb0 == null) {
    // 兜底：基准量无法解析 → 直接把基准结果按再生口径重标（几何/参数异常时不致崩）
    const dd = _reframeUplinkOnly(d0, sp);
    return { success: true, data: dd, mode: 'margin', resolvedMargin: _num(dd.exact?.linkmargin ?? dd.linkmargin), ..._capturedInputs(base, sp, targetMargin) };
  }
  // 直接合并反解：目标 C/(N+I) = 门限 + 余量 → 所需热噪声线性份额 = 目标线性 − 干扰线性
  const intfLin = _regenIntfLinear(d0, sp);
  const targetCN = thr0 + targetMargin;
  const thermalLinNeeded = Math.pow(10, -targetCN / 10) - intfLin;
  if (!(thermalLinNeeded > 0)) {
    // 目标 C/(N+I) 高于干扰底噪 C/I（增益再大也够不到）——回退到基准并如实反标可达余量
    const dd = _reframeUplinkOnly(d0, sp);
    return { success: true, data: dd, mode: 'margin', resolvedMargin: _num(dd.exact?.linkmargin ?? dd.linkmargin), ..._capturedInputs(base, sp, targetMargin) };
  }
  const thermalCNNeeded = -10 * Math.log10(thermalLinNeeded);
  const deltaDb = thermalCNNeeded - thermal0;        // 热噪声需平移量 = 功放需平移量(dB，1:1)
  const reqW = Math.pow(10, (paDb0 + deltaDb) / 10);
  if (!(reqW > 0) || !isFinite(reqW)) {
    const dd = _reframeUplinkOnly(d0, sp);
    return { success: true, data: dd, mode: 'margin', resolvedMargin: _num(dd.exact?.linkmargin ?? dd.linkmargin), ..._capturedInputs(base, sp, targetMargin) };
  }
  const r = modeSolver.computeLinkModeNGSO(sp, inp, { mode: 'power', powerW: reqW, captureInputs: opt.captureInputs });
  if (!r || !r.success) return r;
  const d = _reframeUplinkOnly(_groundResult(r.data), sp);
  return { success: true, data: d, mode: 'margin', resolvedMargin: _num(d.exact?.linkmargin ?? d.linkmargin), ..._capturedInputs(r, sp, targetMargin) };
}

// ==================== 再生式下行（广播）====================
// 物理口径：星上再生 → 地面站接收。下行与上行彻底解耦——链路总 C/N 就是下行 C/(N+I)，门限余量据此判定；
// 上行一概不参与。收信站工作点 G/T 由天线口径/效率 + 天线噪温 + 接收机噪温 + 馈线损耗按引擎口径算得
// （不再支持「直接输入设备 G/T」——设备 G/T 的系统噪温未知，无法自洽推出雨致 G/T 劣化）。
//
// 实现：复用 NGSO 引擎跑一次拿「下行功率链」全部损耗与几何中间量（EIRPs/下行FSL/大气/雨/云/综合损耗/
// 引擎 gOverTe/雨致 G/T 劣化/载波噪声带宽），再按再生口径自行重算下行热噪声 C/N：
//   downlinkThermalCN = 卫星下行 EIRP − 下行FSL − 总大气衰减 − 综合损耗 + G/T − 雨致G/T劣化 + 228.6 − 10lgB
// 与 NGSO 弯管的下行热噪声相比有两处关键差异（再生式必须的）：
//   · 用卫星 EIRP（EIRPs）直发，去掉转发器 OBO/容量回退（弯管 cLevelAtGround 用 transponderOutputEIRP——
//     再生无转发器，卫星下行 EIRP 就是单载波直发电平）；
//   · 永远计下行自身雨衰与 G/T 劣化（弯管在「上行雨衰占主导」时会把下行雨衰置 0——再生下行无上行，不成立）。
// 有效 G/T：取引擎 gOverTe（由天线/噪温/馈线算得，含精确雨致 G/T 劣化）。
// 干扰：四路下行 C/I（C/ACI·C/ASI·C/XPI·C/IM，固定 dB）线性域功率相加得总 C/I，与热噪声并联得下行 C/(N+I)。

// 再生式下行干扰「直接合并」：四路下行 C/I（dB）线性域功率相加，返回 Σ 10^(−C/I_i/10)。
// XPI 取已并入 rain 去极化的 effectiveXpolDownlinkFactorResult（ITU-R P.618-14 §4.1）；缺失时回退设备 XPI。
function _regenDnIntfLinear(d, sat) {
  sat = sat || {};
  const xpiEff = _num(d.effectiveXpolDownlinkFactorResult);
  const terms = [
    _num(sat.aciDownlinkFactor),                              // C/ACI 邻道
    _num(sat.adjDownlinkFactor),                              // C/ASI 邻星
    xpiEff != null ? xpiEff : _num(sat.xpolDownlinkFactor),   // C/XPI 交叉极化（含 rain 去极化）
    _num(sat.xpdrIntermodFactor),                             // C/IM  互调
  ];
  let lin = 0;
  for (const v of terms) if (v != null && isFinite(v)) lin += Math.pow(10, -v / 10);
  return lin;
}

// 再生式下行热噪声 C/N（dB）：从引擎结果重算（卫星下行 EIRP 直发，永远计下行雨衰与 G/T 劣化）。
// gtEff：有效 G/T（引擎 gOverTe）。关键量缺失时返回 null。
function _regenDownlinkThermalCN(d, gtEff) {
  const eirp = _num(d.EIRPsResult);
  const fsl = _num(d.downlinkFSLResult);
  const noiseBW = _num(d.RXnoiseBW);
  if (eirp == null || fsl == null || noiseBW == null || gtEff == null || !isFinite(gtEff)) return null;
  const atm = _num(d.downlinkTotalAttenuationResult);
  const misc = _num(d.downlinkMiscLossResult) || 0;
  const gtDeg = _num(d.gOverTdegradationResult) || 0;             // 雨致 G/T 劣化（噪温模式恒计入）
  const cLevelAtGround = eirp - fsl - atm - misc;  // 卫星下行 EIRP 到地面载波电平
  return cLevelAtGround + gtEff - gtDeg + 228.6 - noiseBW;        // −k = +228.6 (dBW/K/Hz)
}

// 再生式下行「卫星功率谱密度」与「到达地面 PFD」（再生口径：卫星下行 EIRP 直发，永远计下行雨衰）。
// 与弯管口径的关键差异：用卫星下行 EIRP(EIRPsResult)直发，不走转发器输出 EIRP。返回 { psd, pfd }（缺量则该项为 null）。
//   · 卫星功率谱密度(dBW/Hz) = 卫星下行 EIRP − 10·lg(功率所在带宽 Hz)         —— 与引擎 satellitePSD 同口径，仅换 EIRP 源
//   · 到达地面 PFD(dBW/m²)   = 到达地面载波电平 C + 10·lg(4π/λ²)             —— 与下行功率链自洽（λ 取下行波长）
function _regenDownlinkPsdPfd(d) {
  const eirp = _num(d.EIRPsResult);
  const out = { psd: null, pfd: null };
  // 卫星功率谱密度：卫星下行 EIRP 摊到【功率实际所在的带宽】（单位 kHz → ×1000 得 Hz）。
  // ★ 3GPP 行取占用带宽（noiseBwResult），不是含保护带的信道带宽——弯管引擎的 satellitePSD 已按
  //   占用带宽算，这里跟上，否则同一条 NR 下行链弯管与再生式差 0.46 dB。DVB 行没有 noiseBwResult，
  //   自动落回载波带宽，一位不变。
  const bwKHz = _num(d.noiseBwResult) != null ? _num(d.noiseBwResult) : _num(d.allocBandwidthResult);
  if (eirp != null && bwKHz != null && bwKHz > 0) {
    out.psd = eirp - 10 * Math.log10(bwKHz * 1000);
  }
  // 到达地面 PFD：到达地面载波电平 + 下行单位面积增益 10·lg(4π/λ²)
  const fsl = _num(d.downlinkFSLResult);
  const lambda = _num(d.rxWavelengthResult);
  if (eirp != null && fsl != null && lambda != null && lambda > 0) {
    const atm = _num(d.downlinkTotalAttenuationResult);
    const misc = _num(d.downlinkMiscLossResult) || 0;
    const cLevelAtGround = eirp - fsl - atm - misc;
    const unitAreaGain = 10 * Math.log10(4 * Math.PI / (lambda * lambda));
    out.pfd = cLevelAtGround + unitAreaGain;
  }
  return out;
}

// 把结果对象重标为再生式下行专属（合计 C/N = 直接合并的下行 C/(N+I)）。就地改写并返回。
function _reframeDownlinkOnly(d, sat, gtEff) {
  d.downlinkAppliedAttenuationResult = d.downlinkTotalAttenuationResult;
  d.downlinkCarrierLevel = d.EIRPsResult - d.downlinkTotalPathLossResult;
  const thr = _num(d.thresholdCN);
  // 有效 G/T：引擎 gOverTe（由天线/噪温/馈线算得；gtEff 缺失时兜底用引擎值）
  const gt = (gtEff != null && isFinite(gtEff)) ? gtEff : _num(d.gOverTeResult);
  d.appliedGtLossResult = d.gOverTdegradationResult;
  if (gt != null) d.wetGTResult = gt - d.appliedGtLossResult;
  if (gt != null) d.gOverTeResult = gt;   // 回填「实际所用 G/T」，供瀑布/详情展示
  // 下行热噪声 C/N（再生口径重算）。缺关键量时兜底用引擎值。
  let thermal = _regenDownlinkThermalCN(d, gt);
  if (thermal == null) thermal = _num(d.downlinkThermalCN);
  if (thermal != null) {
    const intfLin = _regenDnIntfLinear(d, sat);
    const dnCN = -10 * Math.log10(Math.pow(10, -thermal / 10) + intfLin);
    d.downlinkThermalCN = thermal;
    d.downlinkInterferenceCN = intfLin > 0 ? (-10 * Math.log10(intfLin)) : '';
    d.downlinkCN = dnCN;
    d.carrierTotalCN = dnCN;
    d.uplinkWithIslCN = dnCN;   // 再生无上行/ISL：退化字段对齐下行合计
    if (thr != null) {
      const m = dnCN - thr;
      d.linkmargin = m;
      d.marginResult = m;
      // Eb/N₀·Es/N₀ 实际值 = 门限值 + 再生单侧余量（覆盖引擎弯管口径的陈旧字段，保表内自洽）
      const ebnoThr = _num(d.ebnoResult), esnoThr = _num(d.esnoResult);
      if (ebnoThr != null) d.ebnoActualResult = (ebnoThr + m);
      if (esnoThr != null) d.esnoActualResult = (esnoThr + m);
      // 3GPP NTN 的 snr 行同理（DVB 行 snrThresholdEffResult 是空串，_num 给 null，这一行不动）
      const snrThr = _num(d.snrThresholdEffResult);
      if (snrThr != null) d.snrActualResult = (snrThr + m);
    }
  }
  // 卫星功率谱密度 / 到达地面 PFD（再生口径：卫星下行 EIRP 直发）——就地覆盖引擎弯管值（用转发器输出 EIRP 算得，再生不适用）
  const pp = _regenDownlinkPsdPfd(d);
  if (pp.psd != null && isFinite(pp.psd)) d.satellitePSDResult = pp.psd;
  if (pp.pfd != null && isFinite(pp.pfd)) d.arrivalPFDAtGroundResult = pp.pfd;
  _art21RegenDownlink(d);   // RR Art.21 自由空间 PFD 与余量同样换成卫星下行 EIRP 直发
  // 再生式：上行与下行彻底解耦，系统可用度就是下行可用度（弯管的「上行×下行」联合可用度不成立）。
  const dnAvail = d.downlinkS8 ? d.downlinkS8.systemAvailability : _num(d.downlinkAvailabilityResult);
  d.visibilityFactor = d.downlinkS8?.visFrac ?? 1;
  d.sameSitePropagation = false;
  if (dnAvail != null && dnAvail < 100) {
    d.systemAvailabilityResult = dnAvail.toFixed(5 + FX);
    const unavail = (100 - dnAvail) / 100;
    const interruptionMinutes = unavail * 365.25 * 24 * 60;
    d.interruptionMinutes = interruptionMinutes;
    d.interruptionHours = (interruptionMinutes / 60);
  }
  // 单程时延：同上行，再生下行只有下行这一跳 → 取下行段，上行段清空
  if (d.linkDelayDownResult != null && d.linkDelayDownResult !== '') d.linkDelayResult = d.linkDelayDownResult;
  d.linkDelayUpResult = '';
  // 上行在再生下行口径下不参与——清空展示字段，避免瀑布/汇总误读弯管量
  d.uplinkCN = '';
  d.regenerative = true;
  d.linkType = 'downlink';
  return _finishGround(d, 'Downlink');
}

// 计算方式求解（再生式下行）。opt: { mode:'power'|'margin' }
//   有效 G/T 恒取引擎 gOverTe（由收信站天线/噪温/馈线算得，含精确雨致 G/T 劣化）。
//   power  ：给定收信站（天线/噪温）+ 卫星下行 EIRP → 求下行余量。
//   margin ：目标下行余量 → 反解所需有效 G/T（热噪声与 G/T 1:1）。
// 返回 { success, data, mode, resolvedMargin, resolvedGT } 或 { success:false, message }。
function computeRegenDownlinkMode(satParams, inputs, opt) {
  opt = opt || {};
  const sp = strictNumMod.strictInputs(satParams || {}, strictNumMod.LINK_SAT_NUM_KEYS);
  const inp = { ...strictNumMod.strictInputs(inputs || {}, strictNumMod.LINK_INPUT_NUM_KEYS),
    groundSide:'down' };

  // 跑一次 NGSO 引擎拿下行损耗/几何中间量（上行 PA 自动解，不参与）
  const base = modeSolver.computeLinkModeNGSO(sp, inp, { mode: 'margin', captureInputs: opt.captureInputs });
  if (!base || !base.success) return base;
  const d0 = _groundResult(base.data);
  const gtEff = _num(d0.gOverTeResult);          // 噪温模式：引擎 gOverTe（天线/噪温/馈线算得）

  const mode = opt.mode === 'margin' ? 'margin' : 'power';
  if (mode === 'power') {
    // opt.gtDb：把工作点钉在给定的有效 G/T（晴空口径）上。扫描器恒定钉住工作点时走这里
    // （见 linkSweep._pinnedOpt）——扫收信站站址时该钉住当前这条链路解出的 G/T，逐格只重算
    // 传播与几何，否则「设置余量」方式下每格都反解一次所需 G/T，余量恒等于目标，图上看不出
    // 任何起伏。
    // 雨致 G/T 劣化不在钉住之列：它由每格的下行雨衰算得，仍逐格生效（见 _regenDownlinkThermalCN）。
    // 不给则按本站实配 G/T 算可达余量（本方式的原义）。
    const gtPin = _num(opt.gtDb);
    const gt = (gtPin != null && isFinite(gtPin)) ? gtPin : gtEff;
    const d = _reframeDownlinkOnly(d0, sp, gt);
    return { success: true, data: d, mode: 'power', resolvedMargin: _num(d.exact?.linkmargin ?? d.linkmargin), resolvedGT: gt, ..._capturedInputs(base, sp) };
  }

  // margin：目标下行余量 M → 反解所需有效 G/T
  const M = parseFloat(inp.margin);
  const targetMargin = isNaN(M) ? 3 : M;
  const thr0 = _num(d0.thresholdCN);
  const thermal0 = _regenDownlinkThermalCN(d0, gtEff);
  if (thr0 == null || thermal0 == null || gtEff == null) {
    const dd = _reframeDownlinkOnly(d0, sp, gtEff);
    return { success: true, data: dd, mode: 'margin', resolvedMargin: _num(dd.exact?.linkmargin ?? dd.linkmargin), resolvedGT: gtEff, ..._capturedInputs(base, sp, targetMargin) };
  }
  // 直接合并反解：目标 C/(N+I) = 门限 + 余量 → 所需热噪声线性份额 = 目标线性 − 干扰线性
  const intfLin = _regenDnIntfLinear(d0, sp);
  const targetCN = thr0 + targetMargin;
  const thermalLinNeeded = Math.pow(10, -targetCN / 10) - intfLin;
  if (!(thermalLinNeeded > 0)) {
    // 目标高于干扰底噪 C/I（G/T 再大也够不到）——回退基准并如实反标可达余量
    const dd = _reframeDownlinkOnly(d0, sp, gtEff);
    return { success: true, data: dd, mode: 'margin', resolvedMargin: _num(dd.exact?.linkmargin ?? dd.linkmargin), resolvedGT: gtEff, ..._capturedInputs(base, sp, targetMargin) };
  }
  const thermalNeeded = -10 * Math.log10(thermalLinNeeded);
  const gtNeeded = gtEff + (thermalNeeded - thermal0);   // 热噪声需平移量 = G/T 需平移量（dB，1:1）
  const d = _reframeDownlinkOnly(d0, sp, gtNeeded);
  return { success: true, data: d, mode: 'margin', resolvedMargin: _num(d.exact?.linkmargin ?? d.linkmargin), resolvedGT: gtNeeded, ..._capturedInputs(base, sp, targetMargin) };
}

// ==================== 再生式星间链路（微波 ISL）====================
// 物理口径：发射卫星 → 接收卫星，两星微波直连（无地面、无大气/雨衰）。链路总 C/N = 星间 C/N。
// 几何为核心（另由 ngsoGeometry.solveIslWorstCase 严格求解）：双 SGP4 传播 + 地球临边遮挡 →
// 互视样本中最大星间距离（最差 FSL）注入 satParams.islHopDistance；系统可用度 = 互视可见度占比。
// 链路预算复用 NGSO 引擎已对标的 RF 星间预算（islMode='rf'/islHops=1）：
//   cIsl_CT = islEirp − FSL(dist,freq) + islGT − islMiscLoss；islPerHopCN = cIsl_CT + 228.6 − 载波噪声带宽。
// 门限、载波带宽仍由引擎按载波信号算；余量 = islPerHopCN − 门限。发射 EIRP / 接收 G/T 分别是发射卫星 / 接收卫星的输入。
// 干扰：星间域自己的一项聚合 C/I（islCI，手填、留空即不计入）与热噪并联，见 _islIntfMerge。

// 星间干扰 C/I（satParams.islCI，dB）并入单跳 C/N。就地改写 d 并返回。
//
// 物理口径：星间域有自己的干扰（星座内邻 ISL 同频、邻道、极化泄漏），与星地那四项不是同一个
// 物理域——真空段无雨致去极化、无地面邻星 ASI 路径，且随这条链路的几何与频率复用而变。故不
// 复用卫星上的上/下行四项，而是一个【聚合成一项】的手填量，归属在这条星间链路（跳）上。
// 默认留空＝不计入：软件不替用户编星座内的干扰环境。
//   islPerHopThermalCNResult = 引擎原 islPerHopCN（热噪，恒出）
//   islPerHopCNResult        = −10·lg( 10^(−热噪/10) + 10^(−C/I/10) )   —— 有效时改写为 C/(N+I)
// 改写发生在 _reframeIslOnly 之前，故其后的 carrierTotalCN / 余量 / Eb·Es N₀ 自动随动。
// 只认数值有效性（isFinite 且 >0，不设上限）：C/I 越大干扰越弱，上界由工程判断，不由软件设。
// ★ 激光星间不走这条路：背景光/串扰已含在接收灵敏度 P_req 的定义里，再并一项即双计。
function _islIntfMerge(d, sat) {
  const thermal = _num(d.islPerHopCNResult);
  d.islPerHopThermalCNResult = thermal != null ? thermal.toFixed(2 + FX) : '';
  const ci = _num((sat || {}).islCI);
  if (thermal == null || ci == null || !isFinite(ci) || !(ci > 0)) {
    d.islCIResult = '';                       // 留空＝不计入（下游据此不出干扰行）
    return d;
  }
  d.islCIResult = ci.toFixed(2 + FX);
  const merged = -10 * Math.log10(Math.pow(10, -thermal / 10) + Math.pow(10, -ci / 10));
  d.islPerHopCNResult = merged.toFixed(2 + FX);
  return d;
}

// 把结果重标为再生式星间专属（合计 C/N = ISL 单跳 C/N）。availPct：互视可见度(%)，作系统可用度。
function _reframeIslOnly(d, availPct) {
  _art21Clear(d);
  const thr = _num(d.thresholdCN);
  const islCN = _num(d.islPerHopCNResult);   // 引擎 rf 口径 ISL 单跳 C/N
  if (islCN != null) {
    d.carrierTotalCN = islCN.toFixed(2 + FX);
    d.uplinkWithIslCN = islCN.toFixed(2 + FX);
    if (thr != null) {
      const m = islCN - thr;
      d.linkmargin = m;
      d.marginResult = m.toFixed(2 + FX);
      // Eb/N₀·Es/N₀ 实际值 = 门限值 + ISL 单跳余量（覆盖引擎弯管口径的陈旧字段，保表内自洽）
      const ebnoThr = _num(d.ebnoResult), esnoThr = _num(d.esnoResult);
      if (ebnoThr != null) d.ebnoActualResult = (ebnoThr + m).toFixed(2 + FX);
      if (esnoThr != null) d.esnoActualResult = (esnoThr + m).toFixed(2 + FX);
      // 3GPP NTN 的 snr 行同理（DVB 行 snrThresholdEffResult 是空串，_num 给 null，这一行不动）
      const snrThr = _num(d.snrThresholdEffResult);
      if (snrThr != null) d.snrActualResult = (snrThr + m).toFixed(2 + FX);
    }
  }
  // 上/下行在星间口径下不参与——清空展示字段
  d.uplinkCN = '';
  d.downlinkCN = '';
  // 系统可用度 = 互视可见度（ISL 无雨衰，唯一中断来自 LOS 丢失/被地球遮挡）。
  // 没给可见度（手动几何：星间距离由用户直接给定，不解算轨道 ⇒ 无互视统计）就必须清空——
  // 否则漏出来的是上/下行占位入参算出的雨衰可用度（实测 99.8%），与这条星间链路毫无关系。
  if (availPct == null || !isFinite(availPct)) {
    d.systemAvailabilityResult = '';
    d.uplinkAvailabilityResult = '';
    d.downlinkAvailabilityResult = '';
    d.interruptionMinutes = '';
    d.interruptionHours = '';
  } else {
    const a = Math.max(0, Math.min(100, availPct));
    d.systemAvailabilityResult = a.toFixed(5 + FX);
    d.uplinkAvailabilityResult = a.toFixed(5 + FX);
    d.downlinkAvailabilityResult = a.toFixed(5 + FX);
    const unavail = (100 - a) / 100;
    const interruptionMinutes = unavail * 365.25 * 24 * 60;
    d.interruptionMinutes = interruptionMinutes.toFixed(2 + FX);
    d.interruptionHours = (interruptionMinutes / 60).toFixed(2 + FX);
  }
  d.regenerative = true;
  d.linkType = 'isl';
  return d;
}

// 再生式星间计算。satParams 需含 islEirp/islGT/islFreq/islMiscLoss/islHopDistance(几何最差距离)；
// 可选 islCI（星间干扰合计 C/I，dB；留空＝不计入，见 _islIntfMerge）。
// opt: { visibilityPct }（互视可见度%，来自几何）。返回 { success, data, mode:'isl', resolvedMargin }。
// ★ 本函数是星间单跳的唯一出口：再生式窗口与端到端窗口（linkChain.probeIslHop）都走它，
//   星间干扰因此在这一处并联即两窗同时生效。NGSO 引擎自己的 islPerHopCN（弯管等参数多跳共用
//   出口）不受影响——改写只落在这里返回的这份结果上。
function computeRegenIslMode(satParams, inputs, opt) {
  opt = opt || {};
  if (!_calcNGSO) return { success: false, message: 'NGSO 引擎不可用（linkCalculatorNGSO 加载失败）' };
  // 强制 ISL RF 单跳（islHopDistance 已由几何最差距离注入 satParams）
  const sp = Object.assign({}, strictNumMod.strictInputs(satParams || {}, strictNumMod.LINK_SAT_NUM_KEYS), { islMode: 'rf', islHops: 1 });
  const r = _calcNGSO(sp, inputs || {}, opt);
  if (!r || !r.success) return r || { success: false, message: 'ISL 计算失败' };
  const d = _reframeIslOnly(_islIntfMerge(r.data, sp), _num(opt.visibilityPct));
  return { success: true, data: d, mode: 'isl', resolvedMargin: _num(d.linkmargin),
    ...(r.effectiveInputs ? { effectiveInputs: r.effectiveInputs } : {}) };
}

// ==================== 再生式星间链路（激光 / MathWorks 简化功率链）====================
// 依据：MathWorks Satellite Communications Toolbox — Optical Satellite Communication Link Budget Analysis
//   https://www.mathworks.com/help/satcom/ug/optical_satellite_communication_link_budget_analysis.html
// 空间对空间真空路径（无大气/雨/云/闪烁）。接收光功率 dB 加性链（与官方示例同构）：
//   P_rx[dBm] = P_tx + OE_tx + OE_rx + G_tx + G_rx − LP_tx − LP_rx − L_PS − L_other
//     望远镜增益   G    = 10·lg((π·D/λ)²)              （D 与 λ 同单位[m]）
//     光学效率     OE   = 10·lg(η)                     （η∈(0,1]，负 dB）
//     指向损耗     LP   = 4.3429·(π·D/λ)²·θ²           （θ = 静态指向误差 rad；MathWorks 口径）
//     自由空间损耗 L_PS = 20·lg(4π·d/λ)                （d = 几何最差星间距离）
//   链路余量  LM = P_rx − P_req                        （P_req = 接收机灵敏度/所需接收功率 dBm，用户输入）
// 简化版：软件只套用上式，各输入值由用户给定；不做 C/N₀·Eb/N₀·光子/bit·指向抖动衰落等派生。
// 可用度（无雨）：系统可用度 = 几何互视占比（唯一稳态中断 = 丢 LOS）。

// 激光功率链入参取数：空 / 非法 → d（严格口径，「80 mm」不按前缀读成 80）；合法串取值与 parseFloat 逐位同
function _lnum(v, d) { const n = strictNumMod.strictNum(v); return (isFinite(n)) ? n : d; }

// 再生式激光星间计算（MathWorks 简化功率链）。params 为扁平激光入参（见 regenParams.buildRegenLaserParams）；
// params.islHopDistance（km，几何最差距离）由主计算注入。
// opt: { visibilityPct（互视占比%）, rangeRateKmS（几何最差刻距离变化率，仅用于多普勒展示）}
// 返回 { success, data, mode:'laser', resolvedMargin }。
function computeRegenLaserIslMode(params, opt) {
  opt = opt || {};
  const p = params || {};
  const dKm = _lnum(p.islHopDistance, NaN);            // 几何最差星间距离(km)
  if (!(dKm > 0)) return { success: false, message: '星间距离无效（几何未注入 islHopDistance）' };

  // —— MathWorks 功率链入参 ——
  const lambdaNm = _lnum(p.wavelengthNm, 1550);
  const lambda = lambdaNm * 1e-9;                       // m
  const d = dKm * 1000;                                 // m
  const pTxDbm = _lnum(p.txPowerDbm, 30);               // 发射光功率 P_tx dBm
  const dTxMm = _lnum(p.txApertureMm, 80);
  const dRxMm = _lnum(p.rxApertureMm, 80);
  const dTx = dTxMm / 1000;                           // 发射口径 m
  const dRx = dRxMm / 1000;                           // 接收口径 m
  const etaTx = _lnum(p.txOpticsEff, 0.8);              // 发射光学效率 (0,1]
  const etaRx = _lnum(p.rxOpticsEff, 0.8);              // 接收光学效率 (0,1]
  const thTxUrad = _lnum(p.txPointingErrUrad, 1);
  const thRxUrad = _lnum(p.rxPointingErrUrad, 1);
  const thTxRad = thTxUrad * 1e-6;                    // 发射指向误差 rad
  const thRxRad = thRxUrad * 1e-6;                    // 接收指向误差 rad
  const pReqDbm = _lnum(p.rxSensitivityDbm, -35.5);     // 接收机灵敏度 P_req dBm
  const otherLoss = _lnum(p.otherLossDb, 0);            // 其他损耗 L dB(>0)
  // —— 展示/可用度入参 ——
  const visPct = _lnum(opt.visibilityPct, NaN);
  const rangeRateKmS = _lnum(opt.rangeRateKmS, NaN);

  if (!(dTx > 0) || !(dRx > 0) || !(lambda > 0)) return { success: false, message: '口径/波长参数无效' };
  if (!(etaTx > 0 && etaTx <= 1) || !(etaRx > 0 && etaRx <= 1)) return { success: false, message: '光学效率须 ∈ (0,1]' };

  // —— 望远镜增益（线性 g=(πD/λ)²，dB=10·lg(g)）——
  const gTxLin = Math.pow(Math.PI * dTx / lambda, 2);
  const gRxLin = Math.pow(Math.PI * dRx / lambda, 2);
  const gTx = 10 * Math.log10(gTxLin);
  const gRx = 10 * Math.log10(gRxLin);
  // —— 光学效率（负 dB）——
  const oeTx = 10 * Math.log10(etaTx);
  const oeRx = 10 * Math.log10(etaRx);
  // —— 指向损耗（MathWorks：LP = 4.3429·g·θ²，正 dB）——
  const lpTx = 4.3429 * gTxLin * thTxRad * thTxRad;
  const lpRx = 4.3429 * gRxLin * thRxRad * thRxRad;
  // —— 自由空间损耗 ——
  const lfs = 20 * Math.log10(4 * Math.PI * d / lambda);
  // —— 接收光功率 & 链路余量 ——
  const pRxDbm = pTxDbm + oeTx + oeRx + gTx + gRx - lpTx - lpRx - lfs - otherLoss;
  const margin = pRxDbm - pReqDbm;

  // —— 系统可用度 = 几何互视占比（无雨）——
  // 没给可见度（手动几何：星间距离由用户直接给定，不解算轨道 ⇒ 无互视统计）就不报可用度：
  // 缺省成 100% 等于凭空承诺「这条链路从不中断」。
  const hasVis = isFinite(visPct);
  const visFrac = hasVis ? Math.max(0, Math.min(100, visPct)) / 100 : 1;
  const sysAvailPct = visFrac * 100;
  const interruptionMinutes = (1 - visFrac) * 365.25 * 24 * 60;
  // —— 相干多普勒 Δf = v_r/λ（仅展示，简化版不据此判合格）——
  let dopplerGHz = NaN;
  if (isFinite(rangeRateKmS)) dopplerGHz = Math.abs(rangeRateKmS * 1000 / lambda) / 1e9;

  const data = {
    regenerative: true, linkType: 'laser',
    // 通用字段（供逐条汇总/结果卡 danger 判定复用）
    thresholdCN: pReqDbm.toFixed(2 + FX),          // 所需接收功率 P_req(dBm)
    carrierTotalCN: pRxDbm.toFixed(2 + FX),        // 接收光功率 P_rx(dBm)
    linkmargin: margin.toFixed(2 + FX), marginResult: margin.toFixed(2 + FX),
    // 激光链路预算逐项（MathWorks 简化功率链）
    laserWavelengthResult: lambdaNm.toFixed(0 + FX),
    laserDistResult: dKm.toFixed(1 + FX),
    laserTxPowerResult: pTxDbm.toFixed(2 + FX),
    laserTxApertureResult: (dTx * 1000).toFixed(0 + FX),
    laserRxApertureResult: (dRx * 1000).toFixed(0 + FX),
    laserOeTxResult: oeTx.toFixed(2 + FX),
    laserOeRxResult: oeRx.toFixed(2 + FX),
    laserOpticsLossTxResult: (-oeTx).toFixed(2 + FX),   // 光学效率损耗（正 dB = −OE）供瀑布/结果卡展示
    laserOpticsLossRxResult: (-oeRx).toFixed(2 + FX),
    laserGTxResult: gTx.toFixed(2 + FX),
    laserGRxResult: gRx.toFixed(2 + FX),
    laserFslResult: lfs.toFixed(2 + FX),
    laserPointLossTxResult: lpTx.toFixed(3 + FX),
    laserPointLossRxResult: lpRx.toFixed(3 + FX),
    laserPointErrTxResult: (thTxRad * 1e6).toFixed(2 + FX),
    laserPointErrRxResult: (thRxRad * 1e6).toFixed(2 + FX),
    laserOtherLossResult: otherLoss.toFixed(2 + FX),
    laserPrxResult: pRxDbm.toFixed(2 + FX),
    laserPreqResult: pReqDbm.toFixed(2 + FX),
    // 可用度（无雨 = 几何互视）
    laserVisibleFracResult: hasVis ? visPct.toFixed(2 + FX) : '',
    systemAvailabilityResult: hasVis ? sysAvailPct.toFixed(5 + FX) : '',
    uplinkAvailabilityResult: hasVis ? sysAvailPct.toFixed(5 + FX) : '',
    downlinkAvailabilityResult: hasVis ? sysAvailPct.toFixed(5 + FX) : '',
    interruptionMinutes: hasVis ? interruptionMinutes.toFixed(2 + FX) : '',
    interruptionHours: hasVis ? (interruptionMinutes / 60).toFixed(2 + FX) : '',
    laserDopplerResult: isFinite(dopplerGHz) ? dopplerGHz.toFixed(3 + FX) : '',
    // 清空上/下行展示字段（激光星间不参与）
    uplinkCN: '', downlinkCN: ''
  };
  return { success: true, data, mode: 'laser', resolvedMargin: margin,
    ...(opt.captureInputs === true ? { effectiveInputs: {
      satParams: {},
      linkParams: {
        ...p, islHopDistance: dKm, wavelengthNm: lambdaNm, txPowerDbm: pTxDbm,
        txApertureMm: dTxMm, rxApertureMm: dRxMm,
        txOpticsEff: etaTx, rxOpticsEff: etaRx,
        txPointingErrUrad: thTxUrad, rxPointingErrUrad: thRxUrad,
        rxSensitivityDbm: pReqDbm, otherLossDb: otherLoss
      }
    } } : {}) };
}

module.exports = {
  computeRegenUplinkMode, computeRegenDownlinkMode, computeRegenIslMode, computeRegenLaserIslMode,
  setOutputPrecisionBoost             // 出参小数位增量（见文件头 FX），仅参数扫描期间临时抬高
};
