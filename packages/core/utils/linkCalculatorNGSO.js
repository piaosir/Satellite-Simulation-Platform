const { carrierPfd, freeSpacePfd, writeFluxResults } = require('./fluxDensity.js');
const physics = require('./itu/propagation.js');
const { isSpaceTerminal, rangeAtElevation } = require('./stationGeometry.js');
// linkCalculatorNGSO.js
// NGSO（非地球静止轨道）卫星链路本地计算模块
// 离轴 EIRP 密度掩模（ITU-R S.524-9）单一出处——本文件与 NGSO 引擎共用，勿再各自内联频段表

// 基于 linkCalculator.js，针对 NGSO 链路做了以下调整：
// 1. 绕过 GEO 专属的轨位/几何计算，直接使用用户输入的最低仰角
// 2. 根据用户选择使用 “轨道高度” 或 “星地斜距” 计算链路距离
//    - 轨道高度模式采用球形地球模型下的精确公式：
//      d = -Re·sin(el) + sqrt(Re²·sin²(el) + h² + 2·Re·h)
// 3. 在最后合并上下行得到总 C/T 时引入星间链路 (ISL)
// 4. 星地经度差在 NGSO 链路计算中的作用说明：详见文件末尾分析注释

const validator = require('./validator.js');

// —— 出参小数位增量 FX ——（与 linkCalculator.js 同一机制，逐字对齐；改一处务必改另两处）
//
// 本模块的出参一律是 `数.toFixed(n)` 的**字符串**，故每个量都被钉在 10⁻ⁿ 的格子上。
// 单点计算与报表要的正是这个定位数（可手算、可对表、逐位可复核），但参数扫描要的是场：
// 跨度只有 0.3 dB 的场（上行 C/N 常如此）被 0.01 dB 的取整压成台阶，等值线只能沿格边走，
// 画出来是一片直角阶梯——那些直角不是物理，是取整留下的痕迹。
//
// 故留一个模块级增量：全文 toFixed(n) 实际按 n + FX 位输出。默认 0，逐位与从前完全相同；
// 扫描期间由 utils/linkSweep.js 临时置 4，算完立刻复位（try/finally 是硬要求，漏出去会让
// 界面上的数变成 6 位小数）。它只改出参的位数，不碰任何一步计算。
let FX = 0;

// —— 调试日志开关 ——（与 linkCalculator.js 同一机制，说明见那里）
const DEBUG_LOG = !!(typeof process !== 'undefined' && process.env && process.env.SATLINK_DEBUG);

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

/**
 * 出参收位（最多 d 位小数，随 FX 增位），保持数值类型、不补尾零。
 * 口径与 linkCalculator.js 同名函数一致，改一处两边同改。
 * @param {number} n 数值
 * @param {number} d 小数位上限
 * @returns {number} 非有限值原样返回，否则返回收位后的数
 */
function roundOut(n, d) {
  return isFinite(n) ? +n.toFixed(d + FX) : n;
}

/**
 * 解析FEC码率字符串，支持任意形式的分数和小数
 * @param {string|number} fecInput - FEC码率输入（如 "3/4", "11/55", "0.75"）
 * @param {number} defaultValue - 默认值
 * @returns {number} 解析后的数值
 */
function parseFecForCalculation(fecInput, defaultValue = 0.75) {
  if (fecInput === '' || fecInput === null || fecInput === undefined) {
    return defaultValue;
  }
  
  const fecStr = String(fecInput).trim();
  
  // 如果包含/，说明是分数格式
  if (fecStr.includes('/')) {
    const parts = fecStr.split('/');
    if (parts.length === 2) {
      const numerator = parseFloat(parts[0].trim());
      const denominator = parseFloat(parts[1].trim());
      if (!isNaN(numerator) && !isNaN(denominator) && denominator !== 0) {
        return numerator / denominator;
      }
    }
    return defaultValue;
  }
  
  // 小数格式
  const value = parseFloat(fecStr);
  return isNaN(value) ? defaultValue : value;
}

/**
 * 解析RS编码码率字符串，支持任意形式的分数和小数
 * @param {string|number} rsCodeInput - RS编码码率输入（如 "188/204", "0.92"）
 * @param {number} defaultValue - 默认值 (188/204 ≈ 0.9216)
 * @returns {number} 解析后的数值
 */
function parseRsCodeForCalculation(rsCodeInput, defaultValue = 188/204) {
  if (rsCodeInput === '' || rsCodeInput === null || rsCodeInput === undefined) {
    return defaultValue;
  }
  
  const rsCodeStr = String(rsCodeInput).trim();
  
  // 如果包含/，说明是分数格式
  if (rsCodeStr.includes('/')) {
    const parts = rsCodeStr.split('/');
    if (parts.length === 2) {
      const numerator = parseFloat(parts[0].trim());
      const denominator = parseFloat(parts[1].trim());
      if (!isNaN(numerator) && !isNaN(denominator) && denominator !== 0) {
        return numerator / denominator;
      }
    }
    return defaultValue;
  }
  
  // 小数格式
  const value = parseFloat(rsCodeStr);
  return isNaN(value) ? defaultValue : value;
}

// 物理常量
const CONSTANTS = {
  LIGHT_SPEED: 299792.458, // 光速 km/s
  EARTH_RADIUS: 6378.137, // 地球平均半径 km
  SATELLITE_ALTITUDE: 35786, // 地球同步卫星高度 km
  PI: Math.PI,
  BOLTZMANN: -228.6 // 玻尔兹曼常数 dBW/K/Hz
};

// 调制因子 —— 取 modulation.js 那份单一出处（同 linkCalculator.js，引擎不再各抄一份）
const { modFactorOf } = require('./modulation.js');
const ntnPhy = require('./ntnPhy.js'); // 3GPP NTN 物理层口径（占用带宽 / TBS / 信息速率 / 含重复的门限）
const { DEFAULT_SITE } = require('./defaultSite.js'); // 站址经纬度留空时的默认站址（渲染端按同一组数查降雨率 / 海拔）
const strictNumMod = require('./strictNum.js'); // 数值入参严格口径（与 linkCalculator.js 同一份）
const art21 = require('./itu/art21.js'); // RR Art.21 Table 21-4（RR 2024）PFD 限值查表 + 自由空间口径余量，与 GSO 引擎同一份

// （P.838 降雨衰减系数表已移至 itu/p838.js，两引擎共用一份）

/**
 * NGSO 专用：由轨道高度 + 最低仰角计算星地斜距（球形地球精确几何）
 *
 * 推导：在由 地球中心 O、地面站 G、卫星 S 构成的三角形中
 *   |OG| = Re        （地球半径）
 *   |OS| = Re + h    （卫星地心距）
 *   在 G 点从地平面测得的仰角为 el，则向量 GS 与地平切线夹角为 el
 *   ∠OGS = 90° + el
 * 由余弦定理：
 *   |OS|² = |OG|² + |GS|² − 2·|OG|·|GS|·cos(∠OGS)
 *   (Re+h)² = Re² + d² + 2·Re·d·sin(el)
 * 解关于 d 的一元二次方程（取正根）：
 *   d = -Re·sin(el) + sqrt(Re²·sin²(el) + h² + 2·Re·h)
 *
 * @param {number} orbitAltitudeKm 轨道高度 (km)
 * @param {number} elevationDeg 仰角 (°)
 * @returns {number} 星地斜距 (km)
 */
function slantRangeFromAltitude(orbitAltitudeKm, elevationDeg, stationKm = 0) {
  if (isSpaceTerminal(stationKm)) {
    const d = rangeAtElevation(Number(orbitAltitudeKm), Number(elevationDeg), stationKm);
    if (d == null) throw new RangeError('视线与卫星轨道无正向交点');
    return d;
  }
  const Re = 6378.137 + stationKm;
  const h = Number(orbitAltitudeKm) - stationKm;
  if (!(h > 0)) throw new RangeError('轨道高度须高于站址');
  const el = Math.max(0, Math.min(90, Number(elevationDeg) || 0)) * Math.PI / 180;
  const sinEl = Math.sin(el);
  return -Re * sinEl + Math.sqrt(Re * Re * sinEl * sinEl + h * h + 2 * Re * h);
}

/**
 * NGSO 专用：由星地斜距 + 仰角反算轨道高度（slantRangeFromAltitude 的逆运算）
 * (Re+h)² = Re² + d² + 2·Re·d·sin(el)  ⇒  h = sqrt(Re² + d² + 2·Re·d·sin(el)) − Re
 * @param {number} slantRangeKm 斜距 (km)
 * @param {number} elevationDeg 仰角 (°)
 * @returns {number} 轨道高度 (km)
 */
function altitudeFromSlantRange(slantRangeKm, elevationDeg, stationKm = 0) {
  const Re = 6378.137 + stationKm;
  const d = Math.max(0, Number(slantRangeKm) || 0);
  const el = Math.max(isSpaceTerminal(stationKm) ? -90 : 0, Math.min(90, Number(elevationDeg) || 0)) * Math.PI / 180;
  const sinEl = Math.sin(el);
  return Math.sqrt(Re * Re + d * d + 2 * Re * d * sinEl) - 6378.137;
}

/**
 * NGSO 专用：根据输入模式统一解析星地斜距
 * @param {string} mode 'slantRange' | 'altitude'
 * @param {number|string} slantRangeInput 用户输入的斜距(km)
 * @param {number|string} altitudeInput 用户输入的轨道高度(km)
 * @param {number} elevationDeg 最低仰角(°)
 * @returns {number} 斜距 (km)
 */
function resolveNgsoSlantRange(mode, slantRangeInput, altitudeInput, elevationDeg, stationKm = 0) {
  const d = parseFloat(slantRangeInput);
  const h = parseFloat(altitudeInput);
  const dOk = !isNaN(d) && isFinite(d) && d > 0;
  const hOk = !isNaN(h) && isFinite(h) && h > 0;
  if (mode === 'slantRange') {
    if (dOk) return d;
    if (hOk) return slantRangeFromAltitude(h, elevationDeg, stationKm); // 斜距缺失但有轨道高度 → 由高度换算
    // 斜距与轨道高度均无效：不再静默替换为缺省 1200km 假高度（会掩盖退化输入、算出误导结果），显式报错
    throw new Error('星地斜距无效（且无有效轨道高度可换算）');
  }
  // altitude 模式
  if (hOk) return slantRangeFromAltitude(h, elevationDeg, stationKm);
  if (dOk) return d; // 高度缺失但直接给了斜距 → 用之
  throw new Error('轨道高度无效（且无有效斜距）');
}

/**
 * 极化显示值 → 计算值。圆极化在界面上有两套写法：链路预算三窗的下拉存 'L'/'R'，
 * 早期配置与雨衰页存 'LHCP'/'RHCP'，两套都必须归一到 'C'，否则会掉进线极化分支
 * 拿到 τ=0°（等同水平极化），P.618-14 §4.1 的雨致 XPD 被抬高十几 dB。
 * 显示值本身不在这里改写（报表照原样显示 L/R/LHCP/RHCP）。
 * @param {string} display 极化显示值
 * @returns {string} 圆极化返回 'C'，其余（'V'/'H'）原样返回
 */
function toCalcPolarization(display) {
  const s = String(display || '').toUpperCase();
  return require('./itu/p838.js').isCircular(s) ? 'C' : display;
}

/**
 * 卫星链路预算计算主函数
 */
function calculateLinkBudget(satParams, linkParams, options) {
  try {
    if (DEBUG_LOG) console.log('收到的参数:', JSON.stringify({ satParams, linkParams }));

    // 参数验证
    if (!satParams || !linkParams) {
      throw new Error('缺少必需的参数：satParams 或 linkParams');
    }

    if (DEBUG_LOG) console.log('参数验证通过，开始计算');

    // 执行链路计算 - 使用完整算法
    let effectiveInputs;
    const capture = options && options.captureInputs === true
      ? (value) => { effectiveInputs = value; } : null;
    const results = performCalculations(satParams, linkParams, capture);

    if (DEBUG_LOG) console.log('计算完成，结果:', JSON.stringify(results));

    return {
      success: true,
      data: results,
      ...(effectiveInputs ? { effectiveInputs } : {})
    };
  } catch (error) {
    if (!(error instanceof RangeError)) console.error('计算错误:', error);
    if (!(error instanceof RangeError)) console.error('错误堆栈:', error.stack);
    return {
      success: false,
      message: error.message || '计算失败',
      error: error.toString(),
      stack: error.stack
    };
  }
}

/**
 * 主计算函数 - 严格遵循 index.html 的 performCalculations 算法
 */
function performCalculations(satParams, inputs, captureInputs) {
  // 数值入参先过严格口径（与 linkCalculator.js 同）：非法串按留空取缺省、全角转半角，合法值原样 → 逐位不变
  satParams = strictNumMod.strictInputs(satParams, strictNumMod.LINK_SAT_NUM_KEYS);
  inputs = strictNumMod.strictInputs(inputs, strictNumMod.LINK_INPUT_NUM_KEYS);
  const results = {};
  // Keep full precision through structured clone (IPC), sweeps, SLA and exports.
  const exact = {};
  const display = (key, value, digits) => {
    exact[key] = Number.isFinite(value) ? value : null;
    return Number.isFinite(value) ? value.toFixed(digits + FX) : '';
  };
  Object.defineProperty(results, 'exact', { value: exact, enumerable: true });
  // 取数助手：仅当为空('' / null / undefined)或非法时回退默认；输入了什么合法数(含 0)就如实取值，
  // 不再用 `parseFloat(x) || 默认` 的二次兜底（那会把用户输入的 0 当成默认值，导致输入与计算结果对不上）
  const pickNum = strictNumMod.pickNum;

  // ============ 基础参数提取 ============
  const satelliteName = satParams.satelliteName || satParams.name || "未命名卫星";
  const frequencyBand = satParams.frequencyBand;
  const transponderStatus = satParams.transponderStatus || 'single';
  // 修复：优先从 inputs 读取极化参数，如果没有则从 satParams 读取
  // 保存原始极化显示值（L/R/LHCP/RHCP/V/H），并转换为计算用的值（C/V/H）
  const uplinkPolarizationDisplay = inputs.uplinkPolarization || satParams.uplinkPolarization || 'V';
  const uplinkPolarization = toCalcPolarization(uplinkPolarizationDisplay);
  const transponderBandwidth = pickNum(satParams.transponderBandwidth, 36); // MHz
  const _orbitPosRaw = satParams.orbitPosition !== undefined && satParams.orbitPosition !== '' && satParams.orbitPosition !== null
    ? satParams.orbitPosition : (satParams.position !== undefined && satParams.position !== '' && satParams.position !== null ? satParams.position : null);
  const orbitPosition = _orbitPosRaw !== null ? parseFloat(_orbitPosRaw) : 110.5;
  const EIRPs = pickNum(inputs.rxEIRP, 46); // dBW - 卫星下行EIRP
  const G_Ts = pickNum(inputs.G_Ts, 2); // dB/K - 卫星G/T
  const SFDref = (satParams.sfdRef !== '' && satParams.sfdRef !== null && satParams.sfdRef !== undefined)
    ? parseFloat(satParams.sfdRef) : -84; // dBW/m² - SFD参考值（空回退对齐字段默认 -84）
  
  // ============ 通信参数 ============
  // 3GPP NTN 的 snr 行会在下方「调制与带宽计算」处被 phy 算出来的值顶掉（故不是 const）
  let infoRate = pickNum(inputs.infoRate, 2048); // kbps - 信息速率
  const modulation = inputs.modulation || "QPSK";
  // FEC码率：支持分数和小数格式，保留原始输入用于显示
  const fecOriginal = String(inputs.fec || '0.75').trim();
  const fec = parseFecForCalculation(fecOriginal, 0.75); // FEC码率（数值）
  // RS编码码率：支持分数和小数格式，保留原始输入用于显示
  const rsCodeOriginal = String(inputs.rsCode || '188/204').trim();
  const rsCode = parseRsCodeForCalculation(rsCodeOriginal, 188/204); // RS码效率（数值）
  const bandwidthFactor = pickNum(inputs.bandwidthFactor, 1.2); // 带宽系数(默认与应用预填/实时预览统一为 1.2)
  const berExponent = ((inputs.ber !== '' && inputs.ber !== null && inputs.ber !== undefined)
    ? parseFloat(inputs.ber) : 7) * -1; // 误码率指数
  
  // 噪声比模式：'ebno' / 'esno' / 'snr'（3GPP NTN 的每 RE 信噪比，噪声带宽 = 占用带宽）
  const noiseRatioMode = inputs.noiseRatioMode || 'ebno';
  const inputNoiseRatio = inputs.ebno !== '' && inputs.ebno !== null && inputs.ebno !== undefined
    ? parseFloat(inputs.ebno) : 5.5; // dB - 输入的噪声比值（空回退对齐字段默认 5.50）
  
  // 修复：正确处理 margin = 0 的情况
  const margin = (inputs.margin !== '' && inputs.margin !== null && inputs.margin !== undefined)
    ? parseFloat(inputs.margin) : 3; // dB - 链路余量
  const m = pickNum(inputs.m, 1.0); // 扩频增益
  
  // ============ 上行站参数 ============
  const earthLon = (inputs.longitude !== '' && inputs.longitude !== null && inputs.longitude !== undefined)
    ? parseFloat(inputs.longitude) : DEFAULT_SITE.lon;
  const earthLat = (inputs.latitude !== '' && inputs.latitude !== null && inputs.latitude !== undefined)
    ? parseFloat(inputs.latitude) : DEFAULT_SITE.lat;
  const antennaDiameter = pickNum(inputs.antennaDiameter, 6.2); // meters（空回退对齐字段默认 6.2）
  const antennaEfficiencyPct = pickNum(inputs.antennaEfficiency, 65);
  const antennaEfficiency = antennaEfficiencyPct / 100;
  const feederLoss = inputs.feederLoss !== undefined && inputs.feederLoss !== '' && inputs.feederLoss !== null
    ? parseFloat(inputs.feederLoss)
    : 3.5; // dB (支持输入0；空回退对齐字段默认 3.5)
  const uplinkAvailability = (inputs.uplinkAvailability !== '' && inputs.uplinkAvailability !== null && inputs.uplinkAvailability !== undefined)
    ? parseFloat(inputs.uplinkAvailability) : 100; // %（留空按出厂 100%＝晴天）
  const altitudeInput = physics.altitudeAt(inputs.altitude, earthLat, earthLon, inputs.altitudeUnit);
  const altitude = inputs.altitudeUnit === 'km' ? altitudeInput : altitudeInput / 1000; // km
  const rainRate = isSpaceTerminal(altitude) ? 0 : physics.rainRateAt(inputs.rainRate, earthLat, earthLon);
  const earthStationLocation = inputs.earthStationLocation || "上行站";
  
  // ============ 接收站参数 ============
  const rxLongitude = (inputs.rxLongitude !== '' && inputs.rxLongitude !== null && inputs.rxLongitude !== undefined)
    ? parseFloat(inputs.rxLongitude) : DEFAULT_SITE.lon;
  const rxLatitude = (inputs.rxLatitude !== '' && inputs.rxLatitude !== null && inputs.rxLatitude !== undefined)
    ? parseFloat(inputs.rxLatitude) : DEFAULT_SITE.lat;
  const rxAntennaDiameter = pickNum(inputs.rxAntennaDiameter, 3.7); // meters（空回退对齐字段默认 3.7）
  const rxAntennaEfficiencyPct = pickNum(inputs.rxAntennaEfficiency, 65);
  const rxAntennaEfficiency = rxAntennaEfficiencyPct / 100;
  const rxFeederLoss = inputs.rxFeederLoss !== undefined && inputs.rxFeederLoss !== '' && inputs.rxFeederLoss !== null
    ? parseFloat(inputs.rxFeederLoss) 
    : 0.2; // dB (支持输入0)
  const rxDownlinkAvailabilityPct = (inputs.rxDownlinkAvailability !== '' && inputs.rxDownlinkAvailability !== null && inputs.rxDownlinkAvailability !== undefined)
    ? parseFloat(inputs.rxDownlinkAvailability) : 100;
  const rxDownlinkAvailability = rxDownlinkAvailabilityPct / 100;
  const rxAltitudeInput = physics.altitudeAt(inputs.rxAltitude, rxLatitude, rxLongitude, inputs.altitudeUnit);
  const rxAltitude = inputs.altitudeUnit === 'km' ? rxAltitudeInput : rxAltitudeInput / 1000; // km
  const rxRainRate = isSpaceTerminal(rxAltitude) ? 0 : physics.rainRateAt(inputs.rxRainRate, rxLatitude, rxLongitude);
  
  // 噪声温度参数 (支持输入0)
  const antennaNoiseTemp = (inputs.rxAntennaNoiseTemp !== undefined && inputs.rxAntennaNoiseTemp !== '' && inputs.rxAntennaNoiseTemp !== null)
    ? parseFloat(inputs.rxAntennaNoiseTemp)
    : ((frequencyBand === 'C' || frequencyBand === 'ExtC') ? 30 : 35); // K
  const receiverNoiseTemp = (inputs.rxReceiverNoiseTemp !== undefined && inputs.rxReceiverNoiseTemp !== '' && inputs.rxReceiverNoiseTemp !== null)
    ? parseFloat(inputs.rxReceiverNoiseTemp)
    : ((frequencyBand === 'C' || frequencyBand === 'ExtC') ? 40 : 75); // K
  
  // ============ NGSO 专属：星间链路(ISL) 参数 ============
  // cIsl: ISL SNR (dB，manual 模式用户输入)。参考带宽口径 = 整个转发器带宽（transponderBandwidth）：
  //   下方换算 cIsl_CT = cIsl + 10lg(B_xpdr) + k 按此口径成立；若按"解调带宽内 SNR"填写，
  //   ISL C/T 会被高估 10lg(B_xpdr/B_noise)（36 MHz 转发器/1.48 MHz 载波 ≈ 13.9 dB）。
  //   （原注释误写为"解调带宽内"，与换算代码矛盾，已按代码实际口径更正。）
  // islHops: 星间链路跳数（0 表示无 ISL）
  // islDistance: 每跳星间链路距离缺省 2000 km（LEO 代表值；基于 2(R_E+h)sin(π/N) 几何估算，
  //              550 km/22颗/面 ≈ 1960 km，1200 km/18颗/面 ≈ 2630 km）
  const ISL_HOP_DISTANCE_KM = 2000; // km/跳，代表性 LEO 星间链路单跳距离
  const cIsl = (satParams.cIsl !== undefined && satParams.cIsl !== '' && satParams.cIsl !== null)
    ? parseFloat(satParams.cIsl) : 30;
  const islHopsRaw = (satParams.islHops !== undefined && satParams.islHops !== '' && satParams.islHops !== null)
    ? parseFloat(satParams.islHops) : 0;
  const islHops = (isFinite(islHopsRaw) && islHopsRaw >= 0) ? Math.floor(islHopsRaw) : 0;
  // ISL 计算模式：'manual'（直接给 SNR/C·N₀，默认，兼容旧配置）/ 'rf'（射频链路预算）/ 'optical'（光学链路预算）
  const islMode = (satParams.islMode === 'rf' || satParams.islMode === 'optical') ? satParams.islMode : 'manual';
  // ISL 参数读取助手：取数，缺省回退 def
  const islNum = (key, def) => {
    const v = satParams[key];
    if (v === undefined || v === '' || v === null) return def;
    const n = parseFloat(v);
    return (isFinite(n)) ? n : def;
  };
  // 单跳 ISL 距离（km）：用户可覆盖，否则用代表值
  const islHopDistanceKm = islNum('islHopDistance', ISL_HOP_DISTANCE_KM);
  // —— RF ISL 参数（默认取代表性高增益定向星间终端：Ka/V 频段，~45 dBW EIRP、~12 dB/K G/T）——
  const islRfEirp = islNum('islEirp', 45);        // ISL 发射 EIRP (dBW)
  const islRfGT = islNum('islGT', 12);            // ISL 接收 G/T (dB/K)
  const islRfFreq = islNum('islFreq', 23);        // ISL 频率 (GHz，典型 Ka/V 频段星间)
  const islRfMiscLoss = islNum('islMiscLoss', 1); // ISL 其他损耗 (dB)
  // —— 光学 ISL 参数（接收灵敏度法）——
  const islOptTxPower = islNum('islOptTxPower', 20);      // 发射光功率 (dBm，厂商手册口径；默认 20 dBm = 0.1 W)
  const islOptTxAperture = islNum('islOptTxAperture', 0.08); // 发射望远镜口径 (m)
  const islOptRxAperture = islNum('islOptRxAperture', 0.08); // 接收望远镜口径 (m)
  const islOptWavelengthNm = islNum('islOptWavelength', 1550); // 工作波长 (nm)
  const islOptPointingLoss = islNum('islOptPointingLoss', 3);  // 指向 + 光学损耗 (dB)
  // 接收灵敏度三参数：在参考速率、目标 BER 下的最小接收功率 P_req（单位 dBm，对齐厂商手册），及该点所需 Eb/N₀
  const islOptSensitivity = islNum('islOptSensitivity', -30); // 接收灵敏度 P_req (dBm，厂商手册值，如 -36 dBm)
  const islOptSensRate = islNum('islOptSensRate', 1000);      // 灵敏度参考速率 (Mbps)
  const islOptSensEbN0 = islNum('islOptSensEbN0', 13);        // 灵敏度点所需 Eb/N₀ (dB，由 BER+调制格式查得，用户自查填入)
  const aciUplinkFactor = satParams.aciUplinkFactor !== undefined && satParams.aciUplinkFactor !== '' && satParams.aciUplinkFactor !== null
    ? parseFloat(satParams.aciUplinkFactor) 
    : 30; // dB
  const adjUplinkFactor = satParams.adjUplinkFactor !== undefined && satParams.adjUplinkFactor !== '' && satParams.adjUplinkFactor !== null
    ? parseFloat(satParams.adjUplinkFactor) 
    : 25; // dB
  const adjDownlinkFactor = satParams.adjDownlinkFactor !== undefined && satParams.adjDownlinkFactor !== '' && satParams.adjDownlinkFactor !== null
    ? parseFloat(satParams.adjDownlinkFactor) 
    : 25; // dB
  const xpolUplinkFactor = satParams.xpolUplinkFactor !== undefined && satParams.xpolUplinkFactor !== '' && satParams.xpolUplinkFactor !== null
    ? parseFloat(satParams.xpolUplinkFactor) 
    : 26; // dB
  const xpolDownlinkFactor = satParams.xpolDownlinkFactor !== undefined && satParams.xpolDownlinkFactor !== '' && satParams.xpolDownlinkFactor !== null
    ? parseFloat(satParams.xpolDownlinkFactor) 
    : 26; // dB
  const hpaIntermodFactor = satParams.hpaIntermodFactor !== undefined && satParams.hpaIntermodFactor !== '' && satParams.hpaIntermodFactor !== null
    ? parseFloat(satParams.hpaIntermodFactor) 
    : 24; // dB
  const aciDownlinkFactor = satParams.aciDownlinkFactor !== undefined && satParams.aciDownlinkFactor !== '' && satParams.aciDownlinkFactor !== null
    ? parseFloat(satParams.aciDownlinkFactor) 
    : 30; // dB
  const xpdrIntermodFactor = satParams.xpdrIntermodFactor !== undefined && satParams.xpdrIntermodFactor !== '' && satParams.xpdrIntermodFactor !== null
    ? parseFloat(satParams.xpdrIntermodFactor) 
    : 21; // dB
  
  // UPC参数
  const uplinkPowerControl = inputs.uplinkPowerControl || '否';
  const paBackoff = inputs.paBackoff !== undefined && inputs.paBackoff !== '' && inputs.paBackoff !== null
    ? parseFloat(inputs.paBackoff) 
    : 0; // dB - 功放回退 (支持输入0)
  
  // （原「精细化损耗参数」pointingError/polarizationLoss/radomeLoss/connectorLoss 已删除：
  //   四项仅读入并回显、从未参与任何链路计算，前端也无输入 UI，保留会误导使用者以为已计入。
  //   实际链路中的杂项损耗统一由用户输入的 uplinkOtherLoss/downlinkOtherLoss 承载。）

  // ============ 频率参数 ============
  const uplinkFrequency = (inputs.centerFrequency !== '' && inputs.centerFrequency !== null && inputs.centerFrequency !== undefined)
    ? parseFloat(inputs.centerFrequency) : 14.25; // GHz
  const downlinkFrequency = (inputs.rxCenterFrequency !== '' && inputs.rxCenterFrequency !== null && inputs.rxCenterFrequency !== undefined)
    ? parseFloat(inputs.rxCenterFrequency) : 12.5; // GHz
  
  // ============ 计算波长和天线增益 ============
  const wavelength = 0.299792458 / uplinkFrequency; // 上行波长 (米)
  const rxWavelength = 0.299792458 / downlinkFrequency; // 下行波长 (米)
  
  // 卫星天线每平方米增益
  const antennaGain = 10 * Math.log10(4 * CONSTANTS.PI / (wavelength ** 2));
  
  // 转发器回退参数 - 从卫星参数中读取 (支持输入0)
  const BOi = satParams.BOi !== undefined && satParams.BOi !== '' && satParams.BOi !== null
    ? parseFloat(satParams.BOi) 
    : 6; // 转发器IBO (dB)
  const BOo = satParams.BOo !== undefined && satParams.BOo !== '' && satParams.BOo !== null
    ? parseFloat(satParams.BOo) 
    : 3; // 转发器OBO (dB)
  
  // SFDs计算
  const SFDs = SFDref - G_Ts;
  
  // 下行极化方式 - 修复：优先从 inputs 读取，如果没有则根据上行极化自动推导
  // 保存原始极化显示值（L/R/LHCP/RHCP/V/H），并转换为计算用的值（C/V/H）
  const downlinkPolarizationDisplay = inputs.downlinkPolarization ||
                               (uplinkPolarization === 'C' ? uplinkPolarizationDisplay :
                               (uplinkPolarization === 'V' ? 'H' : 'V'));
  const downlinkPolarization = toCalcPolarization(downlinkPolarizationDisplay);
  
  // 系统可用度
  const rxdownlinkAvailability = rxDownlinkAvailabilityPct;

  
  // ============ 调制与带宽计算 ============
  const modulationFactor = modFactorOf(modulation) || 2;
  // ★ 3GPP NTN 的 snr 行不走下面这条 DVB 链。物理层描述子 phy 给了 PRB 数与子载波间隔，
  //   占用带宽 B_occ = N_RB×12×SCS（NB-IoT 上行 = 音数×SCS）本身就是噪声带宽，信息速率由 TBS 算出
  //   （表单里那个 infoRate 忽略），帧效率 / 滚降 / 扩频增益三项不参与。于是下方那行
  //   thresholdCN = ebno + 10lg(infoRate / noiseBW) 恒等于门限 SNR —— 恒等式一个字不用改。
  //   口径推导与出处见 utils/ntnPhy.js 的文件头。
  const snrChain = noiseRatioMode === 'snr'
    ? ntnPhy.engineChain(inputs.phy, inputNoiseRatio, modulationFactor, fec)
    : null;
  if (snrChain && snrChain.error) throw new Error('3GPP 载波参数无效：' + snrChain.error);
  if (snrChain) infoRate = snrChain.infoRate;
  const carrierRate = snrChain ? null : infoRate / rsCode / fec; // 传输速率 (kbps)
  const ChipRate = snrChain ? null : carrierRate * m; // 码片速率 (kbps)
  // ★ snr 行这里放的是【占用带宽】而不是符号率：下游 noiseBW = symbolRate 就是噪声带宽。
  //   OFDM 的真符号率是 B_occ×14/15（每秒 RE 数），故这三个 DVB 读数对 snr 行一律不出参。
  const symbolRate = snrChain ? snrChain.symbolRate : ChipRate / modulationFactor; // 符号速率 (ksps)
  // 分配带宽计算：保留三位小数
  const allocBandwidth = snrChain ? snrChain.allocBandwidth : bandwidthFactor * symbolRate; // 分配带宽 (kHz)
  const k = snrChain ? snrChain.k : (fec * rsCode * modulationFactor) / m; // 组合效率
  // 功率谱密度的参考带宽：snr 行按占用带宽（信道带宽含保护带，拿它算会把 PSD 低报 0.18~0.46 dB）
  const psdBandwidth = snrChain ? snrChain.symbolRate : allocBandwidth; // kHz
  
  // 根据噪声比模式计算 ebno 和 esno
  let ebno, esno;
  if (snrChain) {
    // 门限值 = 每 RE SNR（已按 N_rep 折算）；Eb/N₀ 由占用带宽上的频谱效率反折，
    // 于是 CP / DMRS / 系统开销 / 重复全都自动算进 Eb/N₀ 里，不必再乘经验系数。
    esno = snrChain.esno;
    ebno = snrChain.ebno;
  } else if (noiseRatioMode === 'esno' || noiseRatioMode === 'snr') {
    // 如果输入的是 Es/N0，需要转换为 Eb/N0
    // ★ 标了 snr 却没有 phy（老档、或用户只改了口径还没填物理层参数）也走这一支：
    //   每 RE SNR 与 Es/N₀ 在数值上是同一个量，按 Es/N₀ 解读只是丢了「噪声带宽按分配算」这件事；
    //   掉进下面的 Eb/N₀ 分支才是真错 —— 那会把厂家给的门限当成每比特信噪比，整条链错好几 dB。
    esno = inputNoiseRatio;
    ebno = esno - 10 * Math.log10(k);
  } else {
    // 如果输入的是 Eb/N0（默认）
    ebno = inputNoiseRatio;
    esno = ebno + 10 * Math.log10(k);
  }
  
  // ============ 上行站几何计算（NGSO） ============
  // NGSO 模式下，仰角由用户直接输入（最低仰角），不再基于 orbitPosition 反算
  const earthLatRad = earthLat * CONSTANTS.PI / 180;

  const minElevationInput = (inputs.minElevation !== '' && inputs.minElevation !== null && inputs.minElevation !== undefined)
    ? parseFloat(inputs.minElevation) : NaN;
  const elevation = (!isNaN(minElevationInput) && isFinite(minElevationInput))
    ? minElevationInput
    : 10; // 缺省 10°
  const elevationRad = elevation * CONSTANTS.PI / 180;

  // 验证发信站仰角
  const txElevationValidation = validator.validateElevation(elevation, '发信站', isSpaceTerminal(altitude));

  // 方位角 / 极化角：NGSO 下卫星位置时变，此处不再依赖 orbitPosition 做 GEO 式反算
  // 保留占位以兼容原结果结构
  const azimuth = Number.isFinite(inputs.pathAzimuth) ? inputs.pathAzimuth : 0;
  const uplinkPolarizationAngle = 0;

  // 波束宽度
  const beamWidth = (70 * wavelength) / antennaDiameter;

  // 上行天线增益
  const txAntennaGain = 20 * Math.log10((CONSTANTS.PI * antennaDiameter) / wavelength) +
                        10 * Math.log10(antennaEfficiency);

  // 上行站星地距离（NGSO）
  // 根据用户选择的输入模式：
  //   - distanceMode === 'slantRange'：直接使用输入的斜距
  //   - distanceMode === 'altitude'（默认）：由轨道高度 + 最低仰角精确换算
  const distanceMode = inputs.distanceMode || 'altitude';
  const slantRange = resolveNgsoSlantRange(
    distanceMode,
    inputs.slantRange,
    inputs.orbitAltitude,
    elevation, altitude
  );

  // 上行自由空间损耗
  const uplinkFSL = physics.freeSpaceLoss(uplinkFrequency, slantRange);

  // ============ 接收站几何计算（NGSO） ============
  const rxMinElevationInput = (inputs.rxMinElevation !== '' && inputs.rxMinElevation !== null && inputs.rxMinElevation !== undefined)
    ? parseFloat(inputs.rxMinElevation) : NaN;
  const rxElevation = (!isNaN(rxMinElevationInput) && isFinite(rxMinElevationInput))
    ? rxMinElevationInput
    : 10;
  const rxElevationRad = rxElevation * CONSTANTS.PI / 180;

  // 验证收信站仰角
  const rxElevationValidation = validator.validateElevation(rxElevation, '收信站', isSpaceTerminal(rxAltitude));

  // 方位角 / 极化角：NGSO 下不做 GEO 式反算
  const rxAzimuth = Number.isFinite(inputs.rxPathAzimuth) ? inputs.rxPathAzimuth : 0;
  const downlinkPolarizationAngle = 0;

  // 接收站星地距离（NGSO）
  const rxDistanceMode = inputs.rxDistanceMode || 'altitude';
  const rxSlantRange = resolveNgsoSlantRange(
    rxDistanceMode,
    inputs.rxSlantRange,
    inputs.rxOrbitAltitude,
    rxElevation, rxAltitude
  );

  // 只记录实际用来换算斜距的轨高。轨道传播器注入的瞬时高度由平台另行回填。
  if (distanceMode === 'altitude' && Number(inputs.orbitAltitude) > 0) exact.inputOrbitAltitudeUp = Number(inputs.orbitAltitude);
  if (rxDistanceMode === 'altitude' && Number(inputs.rxOrbitAltitude) > 0) exact.inputOrbitAltitudeDown = Number(inputs.rxOrbitAltitude);

  // 下行自由空间损耗
  const downlinkFSL = physics.freeSpaceLoss(downlinkFrequency, rxSlantRange);

  // 接收天线增益
  const rxAntennaGain = 20 * Math.log10((CONSTANTS.PI * rxAntennaDiameter) / rxWavelength) + 
                        10 * Math.log10(rxAntennaEfficiency);
  
  // 接收天线半功率波束宽度
  const theta3 = 70 * rxWavelength / rxAntennaDiameter;

  const s8Mode = [true, 1, '1', 'true'].includes(inputs.s8Mode);
  const s8MinElevUp = parseFloat(inputs.s8MinElevUp);
  const s8MinElevDn = parseFloat(inputs.s8MinElevDn);
  const orbit = minElevDeg => s8Mode && Number.isFinite(minElevDeg) ? {
    orbitAltKm: parseFloat(inputs.s8OrbitAltKm), inclDeg: parseFloat(inputs.s8InclDeg), minElevDeg
  } : null;
  const up = physics.budgetPropagation({
    rangeKm: slantRange, azimuth: inputs.pathAzimuth,
    f: uplinkFrequency, el: elevation, lat: earthLat, lon: earthLon, hsKm: altitude,
    D: antennaDiameter, eta: antennaEfficiency, availability: uplinkAvailability,
    R001: rainRate, pol: uplinkPolarization, tau: inputs.uplinkTilt, satLon: inputs.uplinkSatLon, orbit: orbit(s8MinElevUp)
  });
  const dn = physics.budgetPropagation({
    rangeKm: rxSlantRange, azimuth: inputs.rxPathAzimuth,
    f: downlinkFrequency, el: rxElevation, lat: rxLatitude, lon: rxLongitude, hsKm: rxAltitude,
    D: rxAntennaDiameter, eta: rxAntennaEfficiency, availability: rxdownlinkAvailability,
    R001: rxRainRate, pol: downlinkPolarization, tau: inputs.downlinkTilt, satLon: inputs.downlinkSatLon, orbit: orbit(s8MinElevDn)
  });
  if (up.reason || dn.reason) throw new RangeError(up.reason || dn.reason);
  // 实时预览和直接调用也可能没有经过几何预解。单星闭式预算使用同一球冠判据；
  // 已按真实星历同刻求解的几何不再用 §8 的平均圆轨道近似否决，手填斜距不推断轨道。
  if (!islHops && !inputs.groundSide && !inputs.coupled && !up.space && !dn.space) {
    const useStats = up.s8 && dn.s8;
    const commonHeight = distanceMode === 'altitude' && rxDistanceMode === 'altitude' &&
      Number(inputs.orbitAltitude) === Number(inputs.rxOrbitAltitude);
    const h = useStats ? Number(inputs.s8OrbitAltKm) : commonHeight ? Number(inputs.orbitAltitude) : null;
    const inc = parseFloat(useStats ? inputs.s8InclDeg : satParams.orbitInclination);
    if (h > 0 && !require('./ngsoGeometry.js').circularCapsOverlap(h, Number.isFinite(inc) ? inc : 90,
      { latDeg: earthLat, lonDeg: earthLon, altKm: altitude, minElevDeg: useStats ? s8MinElevUp : elevation },
      { latDeg: rxLatitude, lonDeg: rxLongitude, altKm: rxAltitude, minElevDeg: useStats ? s8MinElevDn : rxElevation })) {
      throw new RangeError('轨道覆盖带内两站无共同可见区域');
    }
  }
  const { AG: uplinkAtmosphericAttenuation, AC: uplinkCloudAttenuation, AR: uplinkRainAttenuation,
    AS: uplinkScintillation, AT: uplinkTotalAttenuation, rain: { hR: uplinkRainHeight }, gas: uplinkGas } = up;
  const { AG: downlinkAtmosphericAttenuation, AC: downlinkCloudAttenuation, AR: downlinkRainAttenuation,
    AS: downlinkScintillation, AT: downlinkTotalAttenuation, rain: { hR: downlinkRainHeight }, gas: downlinkGas } = dn;
  const uplinkRainXPD = physics.budgetXpd(up,uplinkFrequency,uplinkPolarization,earthLat,earthLon,inputs.groundSide === 'down');
  const downlinkRainXPD = physics.budgetXpd(dn,downlinkFrequency,downlinkPolarization,rxLatitude,rxLongitude,inputs.groundSide === 'up');
  const sameSite = !!(up.s8 && dn.s8 || inputs.loopback === true) && earthLat === rxLatitude && (earthLon-rxLongitude)%360 === 0;
  const conditional = sameSite ? Math.min(uplinkAvailability,rxdownlinkAvailability)
    : uplinkAvailability * rxDownlinkAvailability;
  // A synthetic clear-sky case has no annual outage probability.
  const visibility = up.s8 && dn.s8 ? require('./ngsoElevStats.js').commonVisibility(
    {lat:earthLat,lon:earthLon,el:up.s8.minElevDeg,hsKm:altitude},
    {lat:rxLatitude,lon:rxLongitude,el:dn.s8.minElevDeg,hsKm:rxAltitude}, up.s8)
    : up.s8?.visFrac ?? dn.s8?.visFrac ?? 1;
  const systemAvailability = up.p && dn.p ? conditional * visibility : null;
  results.visibilityFactor = visibility;
  results.sameSitePropagation = sameSite;
  const uplinkFade = uplinkTotalAttenuation - up.noRain;
  const downlinkFade = downlinkTotalAttenuation - dn.noRain;
  const antennaNoiseTempAuto = inputs.rxAntennaNoiseTempMode === '自动' || inputs.rxAntennaNoiseTempMode === 'auto';
  const { automatic: autoAntennaNoiseTemp, antennaK: antennaNoiseTempEff,
    clearK: systemNoiseTempK, wetK, clearDb: systemNoiseTempDb, gt: gOverTe, degradation: gOverTdegradation
  } = physics.receiver(dn, { auto: antennaNoiseTempAuto, antenna: antennaNoiseTemp, feederDb: rxFeederLoss,
    receiverK: receiverNoiseTemp, gain: rxAntennaGain });
  const { rain: rainNoiseTemp, cloud: cloudNoiseTemp } = dn.sky;
  // With rain confined to the uplink, the other atmospheric effects remain active.
  const noRainK = wetK - rainNoiseTemp / 10 ** (rxFeederLoss / 10);
  const noRainGtLoss = 10 * Math.log10(noRainK / systemNoiseTempK);
  const rainGtLoss = gOverTdegradation - noRainGtLoss;

  const noiseBW = symbolRate * 1; // kHz
  const RXnoiseBW = 10 * Math.log10(noiseBW * 1000); // dBHz

  // ============ ISL 单跳 C/T (dBW/K) ============
  // 三种模式：
  //  manual：用户直接给 SNR/C·N₀（解调带宽内）→ C/T = SNR + 10·lgB + k（B 取转发器带宽，与旧版兼容）
  //  rf    ：射频链路预算 C/T = EIRP − FSL(d,f) + G/T − 其他损耗
  //  optical：光学链路预算 C/N₀ = P_tx + G_tx − FSL_opt − 指向损耗 + G_rx − N₀；C/T = C/N₀ + k
  let cIsl_CT;
  // 按链路类型捕获中间量，供瀑布表「ISL 性能评估」段按 islMode 分链路展示（逐行可算通）
  const islBudgetDetail = {};
  if (islMode === 'rf') {
    // FSL：与上下行同式（d 取单跳 ISL 距离，单位 m；f 单位 GHz）
    const islFsl = 20 * (Math.log10(islRfFreq) + Math.log10(islHopDistanceKm * 1000)) +
                   20 * Math.log10((4 * CONSTANTS.PI) / 0.299792458);
    cIsl_CT = islRfEirp - islFsl + islRfGT - islRfMiscLoss;
    islBudgetDetail.rf = {
      eirp: islRfEirp, freq: islRfFreq, dist: islHopDistanceKm,
      fsl: islFsl, gt: islRfGT, miscLoss: islRfMiscLoss
    };
  } else if (islMode === 'optical') {
    // 几何（严格）：望远镜增益 G = 20·log10(π·D/λ)（衍射极限孔径增益）；FSL = 20·log10(4π·d/λ)
    const lambdaM = islOptWavelengthNm * 1e-9;        // 波长 (m)
    const dM = islHopDistanceKm * 1000;               // 单跳距离 (m)
    const gTxOpt = 20 * Math.log10(CONSTANTS.PI * islOptTxAperture / lambdaM);
    const gRxOpt = 20 * Math.log10(CONSTANTS.PI * islOptRxAperture / lambdaM);
    const fslOpt = 20 * Math.log10(4 * CONSTANTS.PI * dM / lambdaM);
    // 接收光功率（截断/波前等真实劣化并入「指向+光学损耗」）
    // 发射光功率以 dBm 输入（厂商手册口径），此处 −30 换算到 dBW 再参与计算
    const pRxOpt = (islOptTxPower - 30) + gTxOpt - fslOpt - islOptPointingLoss + gRxOpt; // dBW
    // 接收灵敏度法：由灵敏度反推接收机等效噪声谱密度 N₀ = P_req − 10·lg(R_ref) − (Eb/N₀)_req
    // 灵敏度以 dBm 输入（厂商手册口径），此处 −30 换算到 dBW 再参与计算
    const n0Opt = (islOptSensitivity - 30) - 10 * Math.log10(islOptSensRate * 1e6) - islOptSensEbN0; // dBW/Hz
    const cn0Opt = pRxOpt - n0Opt;                    // C/N₀ (dBHz)
    cIsl_CT = cn0Opt + CONSTANTS.BOLTZMANN;           // C/T = C/N₀ + k
    // 展示统一用 dBm 口径（与发射功率/灵敏度输入一致，逐行算得通）：pRx、N₀ 各 +30 转 dBm
    islBudgetDetail.opt = {
      txPowerDbm: islOptTxPower, txAperture: islOptTxAperture, rxAperture: islOptRxAperture,
      wavelengthNm: islOptWavelengthNm, dist: islHopDistanceKm,
      gTx: gTxOpt, fsl: fslOpt, pointLoss: islOptPointingLoss, gRx: gRxOpt,
      pRxDbm: pRxOpt + 30, n0Dbm: n0Opt + 30, cn0: cn0Opt,
      sensDbm: islOptSensitivity, sensRate: islOptSensRate, sensEbN0: islOptSensEbN0
    };
  } else {
    // manual（默认，兼容旧配置）：SNR → C/T = SNR + 10·lgB + k
    cIsl_CT = cIsl + 10 * Math.log10(transponderBandwidth * 1e6) + CONSTANTS.BOLTZMANN;
    islBudgetDetail.manual = {
      inputSnr: cIsl, refBandwidthMHz: transponderBandwidth
    };
  }
  
  // 载波门限值C/T
  const carrierThreshold = ebno + CONSTANTS.BOLTZMANN + 10 * Math.log10(infoRate * 1000);
  
  // 载波总C/T, C/N
  const carrierTotalCT = carrierThreshold + margin;
  const carrierTotalCN = carrierTotalCT - CONSTANTS.BOLTZMANN - RXnoiseBW;
  
  // 门限C/N
  const thresholdCN = ebno + 10 * Math.log10(infoRate / noiseBW);
  
  // ============ 其他损耗（用户输入，上下行分别设置）============
  const uplinkMiscLoss = inputs.uplinkOtherLoss !== undefined && inputs.uplinkOtherLoss !== '' && inputs.uplinkOtherLoss !== null
    ? parseFloat(inputs.uplinkOtherLoss)
    : 0.3; // 上行其他损耗 (dB) 默认值0.3dB
  const downlinkMiscLoss = inputs.downlinkOtherLoss !== undefined && inputs.downlinkOtherLoss !== '' && inputs.downlinkOtherLoss !== null
    ? parseFloat(inputs.downlinkOtherLoss)
    : 0.3; // 下行其他损耗 (dB) 默认值0.3dB
  
  // 各项C/T值计算
  const uplinkCT = SFDs - antennaGain - BOi + G_Ts;
  const aciUplinkCT = 10 * Math.log10(transponderBandwidth * 1e6) + 
                      CONSTANTS.BOLTZMANN + aciUplinkFactor;
  const adjUplinkCT = 10 * Math.log10(transponderBandwidth * 1e6) + 
                      CONSTANTS.BOLTZMANN + adjUplinkFactor;
  // 交叉极化隔离度：晴空设备 XPI 与降雨去极化 XPD（ITU-R P.618-14 §4.1）功率合成
  const effectiveXpolUplinkFactor = -10 * Math.log10(
    Math.pow(10, -xpolUplinkFactor / 10) + Math.pow(10, -uplinkRainXPD / 10)
  );
  const xpolUplinkCT = 10 * Math.log10(transponderBandwidth * 1e6) + 
                       CONSTANTS.BOLTZMANN + effectiveXpolUplinkFactor;
  const hpaIntermodCT = 10 * Math.log10(transponderBandwidth * 1e6) + 
                        CONSTANTS.BOLTZMANN + hpaIntermodFactor;
  const downlinkCT = EIRPs - BOo - downlinkFSL - dn.noRain + gOverTe - noRainGtLoss - downlinkMiscLoss;
  const aciDownlinkCT = 10 * Math.log10(transponderBandwidth * 1e6) + 
                        CONSTANTS.BOLTZMANN + aciDownlinkFactor;
  const adjDownlinkCT = 10 * Math.log10(transponderBandwidth * 1e6) + 
                        CONSTANTS.BOLTZMANN + adjDownlinkFactor;
  // 交叉极化隔离度：晴空设备 XPI 与降雨去极化 XPD（ITU-R P.618-14 §4.1）功率合成
  const wetXpolDownlinkFactor = -10 * Math.log10(
    Math.pow(10, -xpolDownlinkFactor / 10) + Math.pow(10, -downlinkRainXPD / 10)
  );
  const wetXpolDownlinkCT = 10 * Math.log10(transponderBandwidth * 1e6) +
                         CONSTANTS.BOLTZMANN + wetXpolDownlinkFactor;
  const dryXpolDownlinkCT = 10 * Math.log10(transponderBandwidth * 1e6) + CONSTANTS.BOLTZMANN + xpolDownlinkFactor;
  const xpdrIntermodCT = 10 * Math.log10(transponderBandwidth * 1e6) + 
                         CONSTANTS.BOLTZMANN + xpdrIntermodFactor;
  
  // 计算总C/T（对数运算）
  // 先计算上行总C/T
  const uplinkTotalCTLinear = 1 / (
    Math.pow(10, -uplinkCT / 10) +
    Math.pow(10, -aciUplinkCT / 10) +
    Math.pow(10, -adjUplinkCT / 10) +
    Math.pow(10, -xpolUplinkCT / 10) +
    Math.pow(10, -hpaIntermodCT / 10)
  );
  const uplinkTotalCT = 10 * Math.log10(uplinkTotalCTLinear);
  
  // 再计算下行总C/T（含Xpdr互调）
  const downlinkTotalCTLinear = 1 / (
    Math.pow(10, -downlinkCT / 10) +
    Math.pow(10, -aciDownlinkCT / 10) +
    Math.pow(10, -adjDownlinkCT / 10) +
    Math.pow(10, -dryXpolDownlinkCT / 10) +
    Math.pow(10, -xpdrIntermodCT / 10)
  );
  const downlinkTotalCT = 10 * Math.log10(downlinkTotalCTLinear);
  
  // 最后合并上下行得到总C/T
  // NGSO 专属：在此处引入星间链路 (ISL) 贡献
  //   用户输入单跳 C/N，已在上方转换为 C/T（cIsl_CT），多跳按线性倒数累加
  //   islHops = 0 时不引入任何项（保持兼容 GEO 行为）
  const invTotalCT = Math.pow(10, -uplinkTotalCT / 10)
                   + Math.pow(10, -downlinkTotalCT / 10)
                   + (islHops > 0 ? islHops * Math.pow(10, -cIsl_CT / 10) : 0);
  const totalCTLinear = 1 / invTotalCT;
  const totalCT = 10 * Math.log10(totalCTLinear);
  
  // ============ UPC补偿计算 ============
  let upcMargin = 0;
  const upcRawValue = (uplinkPowerControl || '').toString().trim();
  
  if (upcRawValue === '是' || upcRawValue.toLowerCase() === 'yes') {
    // UPC开启：补偿所有上行降雨衰减
    upcMargin = Math.max(0, uplinkFade);
  } else if (upcRawValue === '自定义') {
    // UPC自定义：使用用户输入的UPC数值作为UPC余量
    const customUpcValue = parseFloat(inputs.upcValue);
    if (!isNaN(customUpcValue) && isFinite(customUpcValue)) {
      upcMargin = Math.max(0, customUpcValue);
    }
  }
  
  const residualRainLoss = Math.max(0, uplinkFade - upcMargin);
  const extraUPCGain = Math.max(0, upcMargin - uplinkFade);
  const totalCTRain = totalCT - residualRainLoss;
  
  // ============ C/N计算 ============
  // 载波上行C/T（目标分配，仅用于详情的载波上行C/T·C/N₀展示）
  

  
  // ============ 链路余量计算 ============
  const linkmargin = carrierTotalCN - thresholdCN;
  
  // ============ 转发器容量计算 ============
  // 转发器容量 - 上行降雨
  const transponderCapacity = totalCTRain - carrierTotalCT;
  
  // 每载波占卫星EIRPs - 上行降雨
  const eirpPerCarrier = EIRPs - BOo - transponderCapacity;
  
  // 上行雨天功率占比
  const uplinkPowerRatio = Math.pow(10, (eirpPerCarrier - EIRPs + BOo) / 10) * 100;
  
  // 下行降雨干扰计算
  // 先计算上行总C/T（上行部分不变）
  const rainUplinkTotalCTLinear = 1 / (
    Math.pow(10, -uplinkCT / 10) +
    Math.pow(10, -aciUplinkCT / 10) +
    Math.pow(10, -adjUplinkCT / 10) +
    Math.pow(10, -xpolUplinkCT / 10) +
    Math.pow(10, -hpaIntermodCT / 10)
  );
  const rainUplinkTotalCT = 10 * Math.log10(rainUplinkTotalCTLinear);
  
  // 再计算下行总C/T（考虑下行降雨衰减和G/T恶化，含Xpdr互调）
  const rainDownlinkTotalCTLinear = 1 / (
    Math.pow(10, -(downlinkCT - downlinkFade - rainGtLoss) / 10) +
    Math.pow(10, -aciDownlinkCT / 10) +
    Math.pow(10, -adjDownlinkCT / 10) +
    Math.pow(10, -wetXpolDownlinkCT / 10) +
    Math.pow(10, -xpdrIntermodCT / 10)
  );
  const rainDownlinkTotalCT = 10 * Math.log10(rainDownlinkTotalCTLinear);
  
  // 合并上下行得到下行雨卫星总C/T（含ISL，与晴天 totalCT 保持一致）
  const totalInterferenceLinear = 1 / (
    Math.pow(10, -rainUplinkTotalCT / 10) +
    Math.pow(10, -rainDownlinkTotalCT / 10) +
    (islHops > 0 ? islHops * Math.pow(10, -cIsl_CT / 10) : 0)
  );
  
  // 下行雨卫星总C/T
  const downlinkComponent = 10 * Math.log10(totalInterferenceLinear);
  const downlinkPowerRatio = Math.pow(10, (EIRPs - BOo - downlinkComponent + 
                                           carrierTotalCT - EIRPs + BOo) / 10) * 100;
  
  // 转发器容量 - 下行降雨
  const RXtransponderCapacity = downlinkComponent - carrierTotalCT;
    // 载波下行C/T（目标分配，仅用于详情的载波下行C/T·C/N₀展示）
  // 下行降雨 - 载波占有卫星有效全向辐射功率
  const RXeirpPerCarrier = EIRPs - BOo - RXtransponderCapacity;
  
  // ============ 带宽和功率占用 ============
  const bandwidthUsageRatio = (allocBandwidth / (transponderBandwidth * 1000)) * 100;
  const powerUsageRatio = Math.max(uplinkPowerRatio, downlinkPowerRatio);
  const PowerBW = powerUsageRatio * transponderBandwidth * 10;
  
  // 转发器资源受限判断和最大载波数计算
  const transponderLimitedBy = bandwidthUsageRatio >= powerUsageRatio ? '带宽' : '功率';
  const maxCarrierByBandwidth = Math.floor(100 / bandwidthUsageRatio);
  const maxCarrierByPower = Math.floor(100 / powerUsageRatio);
  const maxCarrierCount = Math.min(maxCarrierByBandwidth, maxCarrierByPower);
  
  // ============ 功放计算 ============
  const basePaBackoff = paBackoff;
  const totalPaBackoff = basePaBackoff + extraUPCGain;
  

  
  // 上行功率计算（使用精细化损耗替代0.6dB）
  const UPPOWER = SFDs - BOi + uplinkFSL - antennaGain - transponderCapacity - residualRainLoss
    + uplinkTotalAttenuation + uplinkMiscLoss - txAntennaGain + feederLoss;
  
  // 下行功率计算
  const totalInterference = Math.pow(10, -uplinkCT / 10) +
    Math.pow(10, -aciUplinkCT / 10) +
    Math.pow(10, -adjUplinkCT / 10) +
    Math.pow(10, -xpolUplinkCT / 10) +
    Math.pow(10, -hpaIntermodCT / 10) +
    Math.pow(10, -downlinkCT / 10) +
    Math.pow(10, -aciDownlinkCT / 10) +
    Math.pow(10, -adjDownlinkCT / 10) +
    Math.pow(10, -dryXpolDownlinkCT / 10) +
    Math.pow(10, -xpdrIntermodCT / 10);
  const interferenceTerm = 10 * Math.log10(totalInterferenceLinear);
  
  // 下行功率计算（使用精细化损耗替代0.6dB）
  const DOWNPOWER = SFDs - BOi + uplinkFSL - antennaGain - interferenceTerm + carrierTotalCT
    - txAntennaGain + feederLoss + uplinkTotalAttenuation + uplinkMiscLoss;
  
  // 选择功率类型 - 使用高精度计算
  const selectedPower = (uplinkPowerRatio > downlinkPowerRatio) ? UPPOWER : DOWNPOWER;
  // 保持完整精度，仅在最终显示时四舍五入
  const selectedPowerW = Math.pow(10, selectedPower / 10);
  
  // 功放最大输出功率 - 使用高精度计算
  const paRecommendationdB = selectedPower + totalPaBackoff;
  const paRecommendation = Math.pow(10, paRecommendationdB / 10);
  
  // ============ EIRP和通量密度 ============
  const stationEIRP = selectedPower + txAntennaGain - feederLoss;
  // 根据上下行功率占比选择实际转发器回退
  const actualTransponderCapacity = (uplinkPowerRatio > downlinkPowerRatio) ? transponderCapacity : RXtransponderCapacity;
  // The uncorrected uplink fade reduces both the incident flux and the fixed-gain output.
  const operatingBackoff = actualTransponderCapacity + (uplinkPowerRatio > downlinkPowerRatio ? residualRainLoss : 0);
  const PFDc = SFDs - BOi - operatingBackoff;

  // 转发器输出EIRP（每载波）：卫星饱和EIRP - 输出回退 - 转发器工作区回退
  const transponderOutputEIRP = EIRPs - BOo - operatingBackoff;

  // ============ 上/下行 C/N 评估（按主导降雨场景分别计算）============
  // 与链路瀑布功率链一致：先沿功率链得到“热噪声 C/N”，再与干扰 C/I 噪声并联合成实际 C/N，
  // 干扰损失 = 热噪声 C/N − 实际 C/N（反算）。
  // 主导场景：上行降雨占主导时，下行去除雨项，保留云、气体、闪烁及相应噪温变化；
  //          下行降雨占主导时，下行计入雨衰与 G/T 劣化，上行雨衰按实际值参与。
  const uplinkRainDominant = uplinkPowerRatio > downlinkPowerRatio;
  const effectiveXpolDownlinkFactor = uplinkRainDominant ? xpolDownlinkFactor : wetXpolDownlinkFactor;
  const xpolDownlinkCT = uplinkRainDominant ? dryXpolDownlinkCT : wetXpolDownlinkCT;
  results.wetXpolDownlinkFactorResult = wetXpolDownlinkFactor;
  results.appliedDownlinkRainXpd = uplinkRainDominant || dn.xpdStatus === 'equipment' ? null : dn.XPD;
  results.appliedUplinkXpdBound = up.xpdBoundP ? uplinkRainXPD : null;
  results.wetDownlinkXpdBound = dn.xpdBoundP ? downlinkRainXPD : null;
  results.appliedDownlinkXpdBound = dn.xpdBoundP && !uplinkRainDominant ? downlinkRainXPD : null;

  // 下行干扰损失（真实四路 ACI/ASI/XPI/IM 并联代价，按主导场景取口径）：
  //   上行主导（下行无雨）= downlinkCT − downlinkTotalCT；
  //   下行主导（下行计雨衰与 G/T 劣化；干扰项 C/I 同路径同衰减、不随雨变）= 雨口径热噪 C/T − 雨口径总 C/T。
  // 供瀑布行级取数——此前瀑布该行由反解 downlinkCN 取残差，会把上行残余雨衰错计入干扰行（标签失真可达数 dB）。
  const downlinkInterferenceLoss = uplinkRainDominant
    ? (downlinkCT - downlinkTotalCT)
    : ((downlinkCT - downlinkFade - rainGtLoss) - rainDownlinkTotalCT);

  // 上行：到达卫星载波电平 → 热噪声 C/N（始终含上行雨衰）
  const cLevelAtSatellite = stationEIRP - uplinkFSL - uplinkTotalAttenuation - uplinkMiscLoss;
  // 实际到达卫星通量密度：到达卫星载波电平 + 卫星单位面积增益（与级联自洽，含实际上行雨衰）
  const upFlux = carrierPfd(stationEIRP, slantRange, up.clearGas, uplinkTotalAttenuation, uplinkMiscLoss);
  const uplinkThermalCN = cLevelAtSatellite + G_Ts - CONSTANTS.BOLTZMANN - RXnoiseBW;
  // 上行干扰损失（dB）：纯干扰造成的 C/N 退化 = 仅热噪声上行 C/T − 含干扰上行总 C/T
  // EIRP、雨衰、带宽、k 等热噪声项在差值中抵消，结果只反映 ACI/ASI/XPI/IM 干扰，与降雨解耦
  const uplinkInterferenceLoss = uplinkCT - uplinkTotalCT;
  // 上行 C/N = 热噪声 C/N − 干扰损失
  const uplinkCN = uplinkThermalCN - uplinkInterferenceLoss;
  const actualUplinkCT = uplinkCN + CONSTANTS.BOLTZMANN + RXnoiseBW;
  // 上行干扰等效 C/I（仅展示，由热噪声与实际 C/N 反推）
  const uplinkInterferenceCN = -10 * Math.log10(
    Math.max(Math.pow(10, -uplinkCN / 10) - Math.pow(10, -uplinkThermalCN / 10), 1e-30)
  );

  // 下行：到达地面载波电平 → 热噪声 C/N（按主导场景选取总衰减和噪温）
  const appliedDown = uplinkRainDominant ? dn.noRain : downlinkTotalAttenuation;
  const downlinkGtDegEff = uplinkRainDominant ? noRainGtLoss : gOverTdegradation;
  const cLevelAtGround = transponderOutputEIRP - downlinkFSL - appliedDown - downlinkMiscLoss;
  // 实际到达地面通量密度：到达地面载波电平 + 下行单位面积增益（与级联自洽，含实际下行雨衰/其他损耗）
  // 再生下行直接用卫星载波 EIRP 和该跳的完整衰减，避免对已舍入的弯管 PFD、余量做平移。
  const fluxEirp = inputs.groundSide === 'down' ? EIRPs : transponderOutputEIRP;
  const fluxAtten = inputs.groundSide === 'down' ? downlinkTotalAttenuation : appliedDown;
  const downFlux = carrierPfd(fluxEirp, rxSlantRange, dn.clearGas, fluxAtten, downlinkMiscLoss);
  const downlinkThermalCN = cLevelAtGround + gOverTe - downlinkGtDegEff - CONSTANTS.BOLTZMANN - RXnoiseBW;
  // ISL（星间链路）折算到载波噪声带宽的等效 C/N（原始：ISL 链路自身性能，供 ISL 性能段展示）
  // 单跳 C/N = 单跳 C/T − k − 10·lgB（B 为载波噪声带宽 RXnoiseBW）；多跳噪声并联（线性倒数相加）
  const islPerHopCN = islHops > 0 ? (cIsl_CT - CONSTANTS.BOLTZMANN - RXnoiseBW) : null;
  const islCNlinearSum = islHops > 0 ? islHops * Math.pow(10, -islPerHopCN / 10) : 0;
  // ISL 总等效 C/N（islHops 跳并联后）
  const islTotalCN = islHops > 0 ? -10 * Math.log10(islCNlinearSum) : null;
  // ── ISL 并入「上行侧」（口径统一到 totalCT）──
  // ISL 已计入工作区饱和总 C/T（invTotalCT 含 ISL 项）。为使瀑布里 ISL 的影响 ＝ 它在 totalCT 的影响，
  // 不直接用 ISL 自身工作点 C/N（islTotalCN，会过度惩罚、致下行反解为负→300、合成>上行），
  // 而是取 ISL 在饱和总 C/T 中的噪声份额 f_isl = (islHops·10^(-cIsl_CT/10)) / invTotalCT，
  // 折算到工作点：ISL 等效 C/N = carrierTotalCN − 10·lg(f_isl)，即级联噪声份额 = f_isl·10^(-carrierTotalCN/10)。
  // 这样 ISL 对合计的代价与它对 totalCT 的代价一致（小），上行(含ISL) 恒 > 合计，反解下行恒为正。
  const islFraction = islHops > 0 ? islHops * 10 ** (-cIsl_CT / 10) * (uplinkRainDominant ? totalCTLinear : totalInterferenceLinear) : 0;
  const islCascadeLin = islFraction * Math.pow(10, -carrierTotalCN / 10);
  const uplinkWithIslCN = -10 * Math.log10(Math.pow(10, -uplinkCN / 10) + islCascadeLin);
  // 下行 C/N 反算：有效上行(含 ISL) ⊕ 下行 = 合计，故由合计扣除有效上行反算下行
  // islHops=0 时 islCascadeLin=0、uplinkWithIslCN=uplinkCN，退化为原逻辑，保持兼容
  const downlinkCN = downlinkThermalCN - downlinkInterferenceLoss;
  const actualDownlinkCT = downlinkCN + CONSTANTS.BOLTZMANN + RXnoiseBW;
  // ISL 对上行侧的代价（dB，≥0）：上行(纯) − 上行(含 ISL)，与 totalCT 口径一致
  const islImpact = islHops > 0 ? (uplinkCN - uplinkWithIslCN) : null;
  // 下行干扰等效 C/I（仅展示）：由真实四路干扰损失正推 ⊖(热噪−干扰损失, 热噪)，与级联「下行干扰损失」行同源。
  // 不再由反解 downlinkCN 取残差——上行主导 + UPC 未全补偿时残差含上行残余雨衰（NGSO 还含 ISL 份额），
  // 会把本行低报数 dB。
  const downlinkInterferenceCN = -10 * Math.log10(
    Math.max(Math.pow(10, -(downlinkThermalCN - downlinkInterferenceLoss) / 10) - Math.pow(10, -downlinkThermalCN / 10), 1e-30)
  );

  // 地球站功率谱密度：EIRP - 10*log10(带宽Hz)
  const stationPSD = stationEIRP - 10 * Math.log10(psdBandwidth * 1000);
  
  // ============ 邻星离轴口径（2026-08-07 移除）============
  // 旁瓣增益/旁瓣 EIRP/旁瓣 PSD、接收旁瓣增益、离轴鉴别度与 ITU-R S.524 的 PSD 门限，
  // 全部由「邻星轨位差 deltaTheta」这一个角度派生。该入参是当年从小程序移植过来的，
  // 平台三窗从来没有它的输入框 —— 引擎只能靠空值回退硬造一个角度，于是这几项读数全是
  // 「基于一个凭空数字」的假合规量（NGSO 更无「静止弧邻星」可言）。故整组删除。
  // 要看离轴 EIRP 密度与 S.524 门限，去干扰分析模块 —— 那里的离轴角是真几何算出来的。

  // 卫星功率谱密度：卫星EIRP - 10*log10(带宽Hz)
  // 使用每载波占用的卫星EIRP
  const satellitePSD = fluxEirp - 10 * Math.log10(psdBandwidth * 1000);
  
  // ============ 卫星到地面 PFD ============
  // 「实际到达 PFD」与级联段等价（= 到达地面载波电平 C + 10·lg(4π/λ²)，整载波，
  // 含大气、雨、云衰减与其他损耗，用下行每载波 EIRP transponderOutputEIRP），只作工作点读数——不拿它去比 RR 限值。

  // ============ RR Art.21 Table 21-4 PFD 限值（RR 2024）============
  // 与 GSO 引擎同一份查表 itu/art21.js（原两引擎各一份的手写 if 链已删，NGSO 不再套 GSO 行）。
  // 自由空间口径、参考带宽内：PFD_ref = EIRP − 10·lg(4π d²) + 10·lg(min(B_ref, B_occ) / B_occ)；评估点 = 收信站。
  // 非静止轨道的行要轨道参数：
  //   · 轨道类别：轨道高度在 35 786 ± 200 km 且倾角 ≤ 15°（或倾角未给）按 GSO 查——NGSO 窗里建的 GEO 星仍是 GSO 网络；
  //   · 高倾角轨道（Nos. 21.16.6B/6C/17：远地点 > 18 000 km 且倾角 35°–145°）：优先取轨道根数的远地点，缺失时按圆轨道反算，
  //     倾角取卫星配置的轨道倾角；
  //   · X（No.21.16.6）要星座颗数 N 与最大可见颗数 Nv，Y（No.21.16.15）要南北半球同频同时发射颗数 NN / NS，
  //     Q/V 频段 NGSO 行（No.21.16.4）要 N ≤ 99——卫星配置里没有这几项，取 inputs.art21N / art21Nv / art21NN / art21NS，
  //     缺则限值 / 余量出 null（ituPfdMissingResult 列出缺的参数），不猜。
  const art21AltKm = altitudeFromSlantRange(rxSlantRange, rxElevation, rxAltitude);
  const art21IncDeg = strictNumMod.strictNum(satParams.orbitInclination);   // 严格口径：「53°」这类非法串按未给
  const art21Orbit = (inputs.art21Orbit === 'GSO' || inputs.art21Orbit === 'NGSO') ? inputs.art21Orbit
    : ((Math.abs(art21AltKm - 35786) <= 200 && !(art21IncDeg > 15)) ? 'GSO' : 'NGSO');
  const art21ApoIn = strictNumMod.strictNum(inputs.art21ApogeeKm);
  const art21ApogeeKm = isFinite(art21ApoIn) ? art21ApoIn : art21AltKm;
  const art21Pfd = art21.assessPfd({
    fGHz: downlinkFrequency,
    deltaDeg: rxElevation,
    ctx: {
      orbit: art21Orbit, service: 'FSS', latDeg: rxLatitude, lonDeg: rxLongitude,
      apogeeKm: art21ApogeeKm, inclinationDeg: isFinite(art21IncDeg) ? art21IncDeg : undefined,
      // 无历史申报资料的预算按新申报系统采用 RR 21.16.6C。第 147 号决议的历史资格不能由星历推出。
      after2007: inputs.art21After2007 ?? (inputs.art21Pre1995 !== true),
      res147: inputs.art21Res147 === true, pre1995: inputs.art21Pre1995 === true,
      N: inputs.art21N, Nv: inputs.art21Nv, NN: inputs.art21NN, NS: inputs.art21NS
    },
    eirpDbw: fluxEirp,
    slantRangeKm: rxSlantRange,
    occBwHz: psdBandwidth * 1000
  });
  
  // ============ 填充结果对象 ============
  // 误码率显示
  const superscriptMap = {
    '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴',
    '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '-': '⁻'
  };
  const berExponentStr = berExponent.toString();
  const superscriptExp = berExponentStr.split('').map(c => superscriptMap[c] || c).join('');
  
  // 极化方式显示映射
  const polarizationDisplayMap = {
    'V': 'V',
    'H': 'H',
    'LHCP': 'LHCP',
    'RHCP': 'RHCP'
  };
  
  // 上行站结果
  results.earthAntennaDiameterResult = display('earthAntennaDiameterResult', antennaDiameter, 2);
  results.earthLongitudeResult = display('earthLongitudeResult', earthLon, 4);
  results.earthLatitudeResult = display('earthLatitudeResult', earthLat, 4);
  results.uplinkPolarizationResult = polarizationDisplayMap[uplinkPolarizationDisplay] || uplinkPolarizationDisplay; // 上行极化方式显示值
  results.elevationResult = display('elevationResult', elevation, 2);
  results.elevationValidation = txElevationValidation;
  results.azimuthResult = display('azimuthResult', azimuth, 2);
  // 圆极化时极化角显示为'-'
  results.uplinkPolarizationAngleResult = uplinkPolarization === 'C' ? '-' : uplinkPolarizationAngle.toFixed(2 + FX);
  results.earthAntennaEfficiencyResult = (antennaEfficiency * 100).toFixed(0 + FX); // 回显实际参与计算的效率(对齐下行 rxAntennaEfficiencyResult)
  results.wavelengthResult = display('wavelengthResult', wavelength, 4);
  results.beamWidthResult = display('beamWidthResult', beamWidth, 2);
  results.txAntennaGainResult = display('txAntennaGainResult', txAntennaGain, 2);  results.feederLossResult = display('feederLossResult', feederLoss, 2);
  results.slantRangeResult = display('slantRangeResult', slantRange, 2);
  results.uplinkFSLResult = display('uplinkFSLResult', uplinkFSL, 2);
  results.uplinkRainAttenuation = display('uplinkRainAttenuation', !up.space && up.p > 5 ? null : up.s8?.ar ? up.s8.ar.value : uplinkRainAttenuation, 3);
  results.uplinkRainHeightResult = display('uplinkRainHeightResult', uplinkRainHeight, 3);
  results.s8Mode = s8Mode && !(up.space && dn.space);
  results.uplinkS8 = up.s8 ? { ...up.s8, applied: !up.s8.degenerate } : null;
  results.downlinkS8 = dn.s8 ? { ...dn.s8, applied: !dn.s8.degenerate } : null;
  results.uplinkS8ElevResult = up.s8 ? up.el.toFixed(2 + FX) : '';
  results.downlinkS8ElevResult = dn.s8 ? dn.el.toFixed(2 + FX) : '';
  // 上行降雨去极化 XPD (ITU-R P.618-14 §4.1)，无降雨时显示'-'
  results.uplinkRainXPDResult = Number.isFinite(up.XPD) ? up.XPD.toFixed(2 + FX) : '-';
  results.effectiveXpolUplinkFactorResult = display('effectiveXpolUplinkFactorResult', effectiveXpolUplinkFactor, 2);
  results.uplinkCloudAttenuation = display('uplinkCloudAttenuation', uplinkCloudAttenuation, 3);
  results.uplinkAtmosphericAttenuationResult = display('uplinkAtmosphericAttenuationResult', uplinkAtmosphericAttenuation, 3);
  results.uplinkAglResult = display('uplinkAglResult', uplinkGas.agl, 3);
  results.uplinkScintillationResult = display('uplinkScintillationResult', uplinkScintillation, 3); // 总大气衰减合成所用的上行 AS（dB）
  results.uplinkTotalAttenuationResult = display('uplinkTotalAttenuationResult', uplinkTotalAttenuation, 3); // 上行总衰减 AT(p) ITU-R P.618-14 §2.5
  results.uplinkCN = display('uplinkCN', uplinkCN, 2);
  // 有效上行 C/N（已并入 ISL；无 ISL 时等于上行 C/N）。NGSO 瀑布「合成」行用它与下行合成，使 上行(含ISL)⊕下行=合计
  results.uplinkWithIslCN = display('uplinkWithIslCN', uplinkWithIslCN, 2);
  results.uplinkThermalCN = display('uplinkThermalCN', uplinkThermalCN, 2); // 上行热噪声 C/N
  results.uplinkInterferenceCN = display('uplinkInterferenceCN', uplinkInterferenceCN, 2); // 上行干扰 C/I（表达为 C/N）
  results.uplinkRainDominant = uplinkRainDominant; // 上行降雨是否占主导
  results.actualUplinkCT = display('actualUplinkCT', actualUplinkCT, 2); // 载波上行C/T
  results.actualUplinkCN0 = display('actualUplinkCN0', uplinkCN + RXnoiseBW, 2); // 载波上行C/N₀
  
  // 精细化损耗参数
  // （精细化损耗四项展示字段已随参数删除——从未参与计算，展示即误导）
  results.uplinkMiscLossResult = display('uplinkMiscLossResult', uplinkMiscLoss, 3); // 上行链路其他损耗(dB) = 其他损耗
  results.downlinkMiscLossResult = display('downlinkMiscLossResult', downlinkMiscLoss, 3); // 下行链路其他损耗(dB) = 其他损耗
  
  // 接收站结果
  results.rxAntennaDiameterResult = display('rxAntennaDiameterResult', rxAntennaDiameter, 2);
  results.rxLongitudeResult = display('rxLongitudeResult', rxLongitude, 4);
  results.rxLatitudeResult = display('rxLatitudeResult', rxLatitude, 4);
  results.downlinkPolarizationResult = polarizationDisplayMap[downlinkPolarizationDisplay] || downlinkPolarizationDisplay; // 下行极化方式显示值
  results.rxElevationResult = display('rxElevationResult', rxElevation, 2);
  results.rxElevationValidation = rxElevationValidation;
  results.rxAzimuthResult = display('rxAzimuthResult', rxAzimuth, 2);
  // 圆极化时极化角显示为'-'
  results.downlinkPolarizationAngleResult = downlinkPolarization === 'C' ? '-' : downlinkPolarizationAngle.toFixed(2 + FX);
  results.rxAntennaEfficiencyResult = (rxAntennaEfficiency * 100).toFixed(0 + FX);
  results.rxWavelengthResult = display('rxWavelengthResult', rxWavelength, 4); // 下行波长
  results.rxAntennaGainResult = display('rxAntennaGainResult', rxAntennaGain, 2);
  results.theta3 = display('theta3', theta3, 2);
  results.rxSlantRangeResult = display('rxSlantRangeResult', rxSlantRange, 2);
  results.downlinkFSLResult = display('downlinkFSLResult', downlinkFSL, 2);
  results.downlinkRainAttenuationResult = display('downlinkRainAttenuationResult', !dn.space && dn.p > 5 ? null : dn.s8?.ar ? dn.s8.ar.value : downlinkRainAttenuation, 3);
  results.downlinkRainHeightResult = display('downlinkRainHeightResult', downlinkRainHeight, 3);
  // 下行降雨去极化 XPD (ITU-R P.618-14 §4.1)，无降雨时显示'-'
  results.downlinkRainXPDResult = Number.isFinite(dn.XPD) ? dn.XPD.toFixed(2 + FX) : '-';
  results.effectiveXpolDownlinkFactorResult = display('effectiveXpolDownlinkFactorResult', effectiveXpolDownlinkFactor, 2);
  results.downlinkCloudAttenuation = display('downlinkCloudAttenuation', downlinkCloudAttenuation, 3);
  results.downlinkAtmosphericAttenuationResult = display('downlinkAtmosphericAttenuationResult', downlinkAtmosphericAttenuation, 3);
  results.downlinkAglResult = display('downlinkAglResult', downlinkGas.agl, 3);
  results.downlinkScintillationResult = display('downlinkScintillationResult', downlinkScintillation, 3); // 总大气衰减合成所用的下行 AS（dB）
  results.downlinkTotalAttenuationResult = display('downlinkTotalAttenuationResult', downlinkTotalAttenuation, 3); // 下行总衰减 AT(p) ITU-R P.618-14 §2.5
  results.downlinkCN = display('downlinkCN', downlinkCN, 2);
  results.downlinkThermalCN = display('downlinkThermalCN', downlinkThermalCN, 2); // 下行热噪声 C/N
  results.downlinkInterferenceCN = display('downlinkInterferenceCN', downlinkInterferenceCN, 2); // 下行干扰 C/I（表达为 C/N）
  // ============ ISL（星间链路）结果（仅 islHops > 0 时输出，供 NGSO 瀑布表 ISL 段使用）============
  results.islHopsResult = islHops;
  if (islHops > 0) {
    results.islPerHopCTResult = display('islPerHopCTResult', cIsl_CT, 2);                 // 单跳 ISL C/T (dBW/K)
    results.islPerHopCNResult = display('islPerHopCNResult', islPerHopCN, 2);             // 单跳 ISL 折算到载波噪声带宽的 C/N (dB)
    results.islTotalCTResult = (cIsl_CT - 10 * Math.log10(islHops)).toFixed(2 + FX); // 多跳并联后等效 C/T (dBW/K)
    results.islTotalCNResult = display('islTotalCNResult', islTotalCN, 2);               // 多跳并联后等效 C/N (dB，ISL 链路自身)
    results.islImpactResult = display('islImpactResult', islImpact, 2);                 // ISL 对合计 C/N 的代价 (dB)
    // 级联折算 C/N（口径同 totalCT）：使 上行C/N ⊕ 该值 = 上行C/N(含ISL)，瀑布逐行算得通
    results.islCascadeCNResult = display('islCascadeCNResult', -10 * Math.log10(islCascadeLin), 2);
    // ISL 计算模式 + 各模式链路预算中间量（供瀑布「ISL 性能评估」段按链路类型分别展示）
    results.islModeResult = islMode; // 'manual' | 'rf' | 'optical'
    if (islMode === 'rf' && islBudgetDetail.rf) {
      const b = islBudgetDetail.rf;
      const flux = carrierPfd(b.eirp, b.dist, 0, 0, b.miscLoss);
      results.islFreePFDResult = flux.free;
      results.islArrivalPFDResult = flux.actual;
      results.islPSDResult = b.eirp - 10 * Math.log10(psdBandwidth * 1000);
      results.islRfEirpResult = display('islRfEirpResult', b.eirp, 2);        // ISL EIRP (dBW)
      results.islRfFreqResult = display('islRfFreqResult', b.freq, 2);        // ISL 频率 (GHz)
      results.islRfDistResult = display('islRfDistResult', b.dist, 0);        // 单跳距离 (km)
      results.islRfFslResult = display('islRfFslResult', b.fsl, 2);          // ISL 自由空间损耗 (dB)
      results.islRfGtResult = display('islRfGtResult', b.gt, 2);            // ISL G/T (dB/K)
      results.islRfMiscLossResult = display('islRfMiscLossResult', b.miscLoss, 2); // 其他损耗 (dB)
    } else if (islMode === 'optical' && islBudgetDetail.opt) {
      const b = islBudgetDetail.opt;
      // 指向及光学损耗是两端合计，只能给出理想轴向值，无法拆出实际入射通量。
      results.islOptFreePFDResult = freeSpacePfd(b.txPowerDbm - 30 + b.gTx, b.dist);
      results.islOptTxPowerResult = display('islOptTxPowerResult', b.txPowerDbm, 2);   // 发射光功率 (dBm)
      results.islOptTxApertureResult = display('islOptTxApertureResult', b.txAperture, 3); // 发射口径 (m)
      results.islOptRxApertureResult = display('islOptRxApertureResult', b.rxAperture, 3); // 接收口径 (m)
      results.islOptWavelengthResult = display('islOptWavelengthResult', b.wavelengthNm, 0); // 波长 (nm)
      results.islOptDistResult = display('islOptDistResult', b.dist, 0);            // 单跳距离 (km)
      results.islOptGTxResult = display('islOptGTxResult', b.gTx, 2);              // 发射望远镜增益 (dBi)
      results.islOptFslResult = display('islOptFslResult', b.fsl, 2);              // 光学自由空间损耗 (dB)
      results.islOptPointLossResult = display('islOptPointLossResult', b.pointLoss, 2);  // 指向+光学损耗 (dB)
      results.islOptGRxResult = display('islOptGRxResult', b.gRx, 2);              // 接收望远镜增益 (dBi)
      results.islOptPRxResult = display('islOptPRxResult', b.pRxDbm, 2);           // 接收光功率 (dBm)
      results.islOptN0Result = display('islOptN0Result', b.n0Dbm, 2);             // 等效噪声谱密度 N₀ (dBm/Hz)
      results.islOptCN0Result = display('islOptCN0Result', b.cn0, 2);              // 单跳 C/N₀ (dBHz)
      results.islOptSensResult = display('islOptSensResult', b.sensDbm, 2);         // 接收灵敏度 (dBm)
      results.islOptSensRateResult = display('islOptSensRateResult', b.sensRate, 0);    // 灵敏度参考速率 (Mbps)
      results.islOptSensEbN0Result = display('islOptSensEbN0Result', b.sensEbN0, 2);    // 灵敏度点 Eb/N₀ (dB)
    } else if (islMode === 'manual' && islBudgetDetail.manual) {
      const b = islBudgetDetail.manual;
      results.islManualSnrResult = display('islManualSnrResult', b.inputSnr, 2);          // 输入 SNR (dB)
      results.islManualRefBwResult = display('islManualRefBwResult', b.refBandwidthMHz, 2); // 参考带宽 (MHz)
    }
  }
  results.actualDownlinkCT = display('actualDownlinkCT', actualDownlinkCT, 2); // 载波下行C/T
  results.actualDownlinkCN0 = display('actualDownlinkCN0', downlinkCN + RXnoiseBW, 2); // 载波下行C/N₀
  writeFluxResults(results, display, upFlux, downFlux, art21Pfd, psdBandwidth);
  results.uplinkClearGasResult = up.clearGas;
  results.downlinkClearGasResult = dn.clearGas;
  results.downlinkAppliedPathLossResult = downlinkFSL + fluxAtten + downlinkMiscLoss;
  results.appliedGTResult = gOverTe - downlinkGtDegEff;
  results.appliedNoiseTempKResult = uplinkRainDominant ? noRainK : wetK;
  results.rxInputPowerResult = cLevelAtGround + rxAntennaGain - rxFeederLoss;
  results.ituPfdOrbitResult = art21Orbit; // 查表所用轨道类别（GSO / NGSO，见上方判定）
  // 噪声温度
  // 天线噪温：自动模式回报实际所用值（§3 算得），并附模式标注供瀑布/详情区分
  results.antennaNoiseTempResult = antennaNoiseTempAuto ? +display('antennaNoiseTempResult', antennaNoiseTempEff, 2) : antennaNoiseTemp;
  results.antennaNoiseTempModeResult = antennaNoiseTempAuto ? '自动' : '自定义';
  results.receiverNoiseTempResult = receiverNoiseTemp;
  results.rainNoiseTempResult = display('rainNoiseTempResult', rainNoiseTemp, 2);
  results.cloudNoiseTempResult = display('cloudNoiseTempResult', cloudNoiseTemp, 2); // 云噪声温度(K)，随云衰常态计入系统噪温
  results.systemNoiseTempKResult = display('systemNoiseTempKResult', systemNoiseTempK, 2);
  results.systemNoiseTempDbResult = display('systemNoiseTempDbResult', systemNoiseTempDb, 2);
  results.gOverTeResult = display('gOverTeResult', gOverTe, 2);
  results.gOverTdegradationResult = display('gOverTdegradationResult', gOverTdegradation, 2);
  results.rxFeederLossResult = display('rxFeederLossResult', rxFeederLoss, 2);
  // 卫星参数
  results.orbitPositionResult = orbitPosition;
  results.EIRPsResult = display('EIRPsResult', EIRPs, 2);
  results.satellitePSDResult = display('satellitePSDResult', satellitePSD, 3);
  results.SFDsResult = display('SFDsResult', SFDs, 2);
  results.satelliteGTResult = display('satelliteGTResult', G_Ts, 2); // 卫星接收 G/T (dB/K)，上行 C/T 转换用
  results.BOiResult = BOi;
  results.BOoResult = BOo;
  results.antennaGainResult = display('antennaGainResult', antennaGain, 2);
  results.transponderBandwidthResult = transponderBandwidth;
  // 链路时延（NGSO单程端到端传播时延，含ISL跳数）
  // τ = (d_up + d_ISL + d_down) / c
  // d_up/d_down: 上/下行星地斜距(km)；d_ISL = islHops × islDistance (km)；c = 299792.458 km/s
  const islTotalDistance = islHops * islHopDistanceKm; // ISL段总距离 (km)——与 FSL 用同一单跳距离（用户可覆盖），时延/损耗距离口径一致
  const linkDelay = (slantRange + islTotalDistance + rxSlantRange) / 299792.458 * 1000; // ms
  results.linkDelayResult = display('linkDelayResult', linkDelay, 1);
  // 上/下行单程传播时延（分列展示，上下行星地斜距不同 → 时延可不同）
  results.linkDelayUpResult = display('linkDelayUpResult', slantRange / 299792.458 * 1000, 1);     // ms，上行段传播时延
  results.linkDelayDownResult = display('linkDelayDownResult', rxSlantRange / 299792.458 * 1000, 1); // ms，下行段传播时延
  // ISL 段总距离（km）。走 ISL 时上行+下行两段时延加不出总时延，SLA 的「单程时延」依据列
  // 靠这一项把三段距离摆齐：(d_up + d_ISL + d_down) / c。0 跳时为 0，依据列会把它跳过。
  results.islDistanceResult = display('islDistanceResult', islTotalDistance, 2);
  // 轨道力学几何量（轨道高度/惯性速度/相对地面速度/最大多普勒/轨道周期/覆盖半角/覆盖半径/过境时长）
  // 已由单一真值源 packages/core/utils/ngsoGeometry.js 严格计算（SGP4/SDP4 真实星历 + 真实倾角 +
  // WGS84 地心半径 + max|range-rate| 多普勒），并在 NgsoLinkBudgetApp 的 mergePlatformGeometry 里覆盖进结果。
  // 此处不再用「斜距反算高度 + 圆轨道假设 + 50°默认倾角」重复计算（那会与真值源口径不一致、对偏心/HEO 失真）。

  // 通信参数
  results.uplinkFrequencyResult = display('uplinkFrequencyResult', uplinkFrequency, 2);
  results.downlinkFrequencyResult = display('downlinkFrequencyResult', downlinkFrequency, 2);
  // 极化方式显示值已在上方设置（使用 polarizationDisplayMap），此处不再重复赋值
  // 信息速率两个来源：DVB 行是表单里那个数，3GPP NTN 行由 TBS ÷ 时长算出来（常是无限小数）。
  // 收到 3 位并去尾零，口径同 GEO 引擎；再生式与端到端都取这份出参，故三个窗一起治。
  results.infoRateResult = roundOut(infoRate, 3);
  results.modulationResult = modulation;
  results.modulationFactorResult = modulationFactor;
  // ★ 3GPP 各表的门限是按【BLER 10% 首传】给的，误码率这一行对它既无意义又误导（值来自 DVB 的
  //   表单缺省），故 snr 行改出「目标 BLER」那一项，这一行留空。DVB 行照旧。
  results.berResult = snrChain ? '' : `1×10${superscriptExp}`;
  results.ebnoResult = display('ebnoResult', ebno, 2);
  results.esnoResult = display('esnoResult', esno, 2);
  // 实际 Eb/N₀ / Es/N₀：由实际合成 C/N 折算（门限值 + 链路余量，ISL 已按份额并入合成 C/N）
  results.ebnoActualResult = display('ebnoActualResult', ebno + linkmargin, 2);
  results.esnoActualResult = display('esnoActualResult', esno + linkmargin, 2);
  // ===== 3GPP NTN（snr 口径）专有出参 =====
  // 每 RE SNR ≡ Es/N₀ ≡ 占用带宽内的 C/N，故 snrThresholdEff 与 esno 恒同数、snrActual 与 esnoActual 恒同数；
  // 两套都出是为了让链路表 / 报表能按体制用对名字，不必在渲染端再判一次口径。DVB 行这几项留空。
  results.snrThresholdResult = snrChain ? snrChain.thresholdTable.toFixed(2 + FX) : '';       // 表值（不含重复折算）
  results.snrThresholdEffResult = snrChain ? display('snrThresholdEffResult', snrChain.esno, 2) : '';              // 含 N_rep 与合并损失
  results.snrActualResult = snrChain ? display('snrActualResult', snrChain.esno + linkmargin, 2) : '';
  results.noiseBwResult = snrChain ? snrChain.symbolRate.toFixed(3 + FX) : '';                // kHz，= 占用带宽
  results.phyRepResult = snrChain ? String(snrChain.nRep) : '';
  results.phyTbsResult = (snrChain && snrChain.tbsReported != null) ? String(snrChain.tbsReported) : '';   // bit / 时隙(NR) 或 传输块(NB)
  results.phyTbsUnitResult = snrChain ? snrChain.tbsUnit : '';
  // 描述串是数据不是界面文案，中英两版都由引擎现造，渲染端按当前语言挑一份（自动名不许在呈现层翻译）。
  // ★ 这一串只给【链路表】那种一行一条链路的紧凑视图用；纵向的详细计算结果拆成下面逐项出参——
  //   压成「NB-IoT 下行 · 12 子载波 × 15 kHz · I_TBS 4 · ×1」一句，读者得自己拆开才对得上面板。
  results.phyDescResult = snrChain ? ntnPhy.describe(snrChain.phy, 'zh') : '';
  results.phyDescEnResult = snrChain ? ntnPhy.describe(snrChain.phy, 'en') : '';
  // 物理层参数逐项：只出数据，标签由级联表按当前语言给（NR 叫「PRB 数」、NB-IoT 叫「子载波数」）
  results.phyKindResult = snrChain ? snrChain.phy.kind : '';                      // 'nr' | 'nbiot'
  results.phyDirResult = snrChain ? snrChain.phy.dir : '';                        // 'dl' | 'ul'（标签选择用）
  results.phyDirTextResult = snrChain ? ntnPhy.dirLabel(snrChain.phy, 'zh') : '';  // 给人看的那一份，中英
  results.phyDirTextEnResult = snrChain ? ntnPhy.dirLabel(snrChain.phy, 'en') : '';
  results.phyScsResult = snrChain ? String(snrChain.phy.scs) : '';                // 子载波间隔 kHz
  results.phyUnitsResult = snrChain                                               // PRB 数 / 子载波数
    ? String(snrChain.phy.kind === 'nr' ? snrChain.phy.nRb : snrChain.phy.nTones) : '';
  results.phySpanResult = snrChain                                                // NB-IoT 的子帧数 / RU 数
    ? (ntnPhy.nbUnitCount(snrChain.phy) == null ? '' : String(ntnPhy.nbUnitCount(snrChain.phy))) : '';
  results.phyMcsResult = snrChain ? ntnPhy.mcsLabel(snrChain.phy, 'zh') : '';      // NR「表1 · MCS 7」/ NB「4」
  results.phyMcsEnResult = snrChain ? ntnPhy.mcsLabel(snrChain.phy, 'en') : '';
  // NTN 频段（NR 才有；空串 = 老配置没指定频段）。它决定可选的信道带宽档，故要能在结果里看见。
  results.phyBandResult = (snrChain && snrChain.phy.kind === 'nr') ? (snrChain.phy.band || '') : '';
  // 门限那一列的目标 BLER，百分数。3GPP 各表恒 10% 首传；用户在 MODCOD 编辑页改过 meta.bler 后
  // 重新选一次 MODCOD 才生效 —— 与门限同一个不静默口径。
  results.phyBlerResult = snrChain ? (snrChain.blerTarget * 100).toFixed(0) : '';
  // NB-IoT 的有效码率 = (TBS + 24 bit CRC) / 每传输块编码比特数，按【当前】I_SF/I_RU 与部署模式现算
  //（MODCOD 表那一列只是 I_SF/I_RU = 0 的值）。NR 行照旧回显表里的 R，这一项留空。
  results.phyCodeRateResult = (snrChain && snrChain.codeRate != null)
    ? snrChain.codeRate.toFixed(4 + FX) : '';
  // 帧效率显示：保持原始输入格式（分数或小数）
  results.rsCodeResult = rsCodeOriginal;
  // FEC码率显示：保持原始输入格式（分数或小数）
  results.fecResult = fecOriginal;
  // DVB 换算链的三个读数：snr 行没有这三个量（见上方 symbolRate 那段注释），一律留空不报假数
  results.carrierRateResult = snrChain ? '' : carrierRate.toFixed(2 + FX);
  results.ChipRateResult = snrChain ? '' : ChipRate.toFixed(2 + FX);
  results.symbolRateResult = snrChain ? '' : display('symbolRateResult', symbolRate, 2);
  results.allocBandwidthResult = +display('allocBandwidthResult', allocBandwidth, 3);
  // 频谱效率 η = R_info(bps) / B_alloc(Hz) = infoRate(kbps) / allocBandwidth(kHz)
  const spectralEfficiency = (allocBandwidth > 0) ? (infoRate / allocBandwidth) : 0; // bps/Hz
  results.spectralEfficiencyResult = display('spectralEfficiencyResult', spectralEfficiency, 3);
  results.noiseBW = display('noiseBW', noiseBW, 2);
  results.RXnoiseBW = display('RXnoiseBW', RXnoiseBW, 2);
  results.marginResult = display('marginResult', margin, 2);
  
  // 可用度
  results.uplinkAvailabilityResult = display('uplinkAvailabilityResult', uplinkAvailability, 5);
  results.downlinkAvailabilityResult = display('downlinkAvailabilityResult', rxdownlinkAvailability, 5);
  results.systemAvailabilityResult = display('systemAvailabilityResult', systemAvailability, 5);
  // 预计中断时长（基于系统可用度，按年计算）
  const systemUnavailability = systemAvailability == null ? NaN : (100 - systemAvailability) / 100;
  const interruptionMinutes = systemUnavailability * 365.25 * 24 * 60;
  const interruptionHours = interruptionMinutes / 60;
  results.interruptionMinutes = display('interruptionMinutes', interruptionMinutes, interruptionMinutes < 1 ? 5 : 2);
  results.interruptionHours = display('interruptionHours', interruptionHours, interruptionHours < 0.1 ? 7 : 2);
  
  // C/T和C/N
  results.uplinkCTResult = display('uplinkCTResult', uplinkCT, 2);
  results.uplinkCN0Result = display('uplinkCN0Result', uplinkCT - CONSTANTS.BOLTZMANN, 2);
  results.aciUplinkCTResult = display('aciUplinkCTResult', aciUplinkCT, 2);
  results.aciUplinkCN0Result = display('aciUplinkCN0Result', aciUplinkCT - CONSTANTS.BOLTZMANN, 2);
  results.adjUplinkCTResult = display('adjUplinkCTResult', adjUplinkCT, 2);
  results.adjUplinkCN0Result = display('adjUplinkCN0Result', adjUplinkCT - CONSTANTS.BOLTZMANN, 2);
  results.xpolUplinkCTResult = display('xpolUplinkCTResult', xpolUplinkCT, 2);
  results.xpolUplinkCN0Result = display('xpolUplinkCN0Result', xpolUplinkCT - CONSTANTS.BOLTZMANN, 2);
  results.hpaIntermodCTResult = display('hpaIntermodCTResult', hpaIntermodCT, 2);
  results.hpaIntermodCN0Result = display('hpaIntermodCN0Result', hpaIntermodCT - CONSTANTS.BOLTZMANN, 2);
  results.downlinkCTResult = display('downlinkCTResult', downlinkCT, 2);
  results.downlinkCN0Result = display('downlinkCN0Result', downlinkCT - CONSTANTS.BOLTZMANN, 2);
  results.aciDownlinkCTResult = display('aciDownlinkCTResult', aciDownlinkCT, 2);
  results.aciDownlinkCN0Result = display('aciDownlinkCN0Result', aciDownlinkCT - CONSTANTS.BOLTZMANN, 2);
  results.adjDownlinkCTResult = display('adjDownlinkCTResult', adjDownlinkCT, 2);
  results.adjDownlinkCN0Result = display('adjDownlinkCN0Result', adjDownlinkCT - CONSTANTS.BOLTZMANN, 2);
  results.xpolDownlinkCTResult = display('xpolDownlinkCTResult', xpolDownlinkCT, 2);
  results.xpolDownlinkCN0Result = display('xpolDownlinkCN0Result', xpolDownlinkCT - CONSTANTS.BOLTZMANN, 2);
  results.xpdrIntermodCTResult = display('xpdrIntermodCTResult', xpdrIntermodCT, 2);
  results.xpdrIntermodCN0Result = display('xpdrIntermodCN0Result', xpdrIntermodCT - CONSTANTS.BOLTZMANN, 2);
  results.downlinkTotalCTResult = display('downlinkTotalCTResult', downlinkTotalCT, 2); // 下行总C/T（热噪+四路干扰并联）
  results.downlinkInterferenceLossResult = display('downlinkInterferenceLossResult', downlinkInterferenceLoss, 2); // 下行真实干扰损失(dB)，按主导场景口径，供瀑布行级取数
  results.totalCTResult = display('totalCTResult', totalCT, 2);
  results.totalCN0Result = display('totalCN0Result', totalCT - CONSTANTS.BOLTZMANN, 2);
  results.totalCTRainResult = display('totalCTRainResult', totalCTRain, 2);
  results.totalCN0RainResult = display('totalCN0RainResult', totalCTRain - CONSTANTS.BOLTZMANN, 2);
  results.carrierThresholdCT = display('carrierThresholdCT', carrierThreshold, 2);
  results.carrierThresholdCN0 = display('carrierThresholdCN0', carrierThreshold - CONSTANTS.BOLTZMANN, 2);
  results.carrierTotalCT = display('carrierTotalCT', carrierTotalCT, 2);
  results.carrierTotalCN0 = display('carrierTotalCN0', carrierTotalCN + RXnoiseBW, 2);
  results.carrierTotalCN = display('carrierTotalCN', carrierTotalCN, 2);
  results.thresholdCN = display('thresholdCN', thresholdCN, 2);
  results.linkmargin = display('linkmargin', linkmargin, 2);
  
  
  
  // 链路计算结果
  
  results.bandwidthUsageRatio = display('bandwidthUsageRatio', bandwidthUsageRatio, 3);
  results.powerUsageRatio = display('powerUsageRatio', powerUsageRatio, 3);
  results.transponderLimitedBy = transponderLimitedBy;
  results.maxCarrierCount = maxCarrierCount;
  results.PowerBWResult = display('PowerBWResult', PowerBW, 3);
  results.selectedPowerResult = display('selectedPowerResult', selectedPower, 3);
  // 线性瓦数显示：常规值维持 3 位小数；毫瓦级以下改保 4 位有效数字的定点格式（不出科学计数法），
  // 避免小功率被 toFixed(3) 舍成 0.000（显示单位自适应要靠它换 mW/µW 档）
  const fmtW = (w) => (!isFinite(w) || w === 0 || Math.abs(w) >= 0.001)
    ? w.toFixed(3 + FX)
    : w.toFixed(Math.min(12, 3 - Math.floor(Math.log10(Math.abs(w)))) + FX);
  results.selectedPowerWResult = fmtW(selectedPowerW);
  results.paRecommendationdBResult = display('paRecommendationdBResult', paRecommendationdB, 3);
  results.paRecommendation = fmtW(paRecommendation);
  results.UPCmarginResult = display('UPCmarginResult', upcMargin, 3);
  results.stationEIRPResult = display('stationEIRPResult', stationEIRP, 3);
  results.PFDcResult = display('PFDcResult', PFDc, 3);
  results.stationPSDResult = display('stationPSDResult', stationPSD, 3);
  results.transponderCapacity = display('transponderCapacity', transponderCapacity, 3);
  results.eirpPerCarrier = display('eirpPerCarrier', eirpPerCarrier, 3);
  results.uplinkPowerRatioResult = display('uplinkPowerRatioResult', uplinkPowerRatio, 3);
  results.downlinkPowerRatioResult = display('downlinkPowerRatioResult', downlinkPowerRatio, 3);
  results.downlinkComponentResult = display('downlinkComponentResult', downlinkComponent, 3);
  results.RXtransponderCapacityResult = display('RXtransponderCapacityResult', RXtransponderCapacity, 3);
  results.RXeirpPerCarrierResult = display('RXeirpPerCarrierResult', RXeirpPerCarrier, 3);
  results.actualTransponderCapacityResult = display('actualTransponderCapacityResult', actualTransponderCapacity, 3);
  results.transponderOutputEIRP = display('transponderOutputEIRP', transponderOutputEIRP, 3);
  
  // 转发器回退 (Transponder Backoff) = 卫星的EIRP - 载波占有的EIRP
  // 使用上行雨情况下的载波占有EIRP
  const transponderBackoff = EIRPs - eirpPerCarrier -BOo;
  results.transponderBackoffResult = display('transponderBackoffResult', transponderBackoff, 3);

  
  // 与 GEO 一样从未格式化的运算变量留底；只有主计算显式要求才生成，避免扫描开销。
  if (captureInputs) captureInputs({
    satParams: {
      ...satParams, satelliteName, frequencyBand, transponderStatus, orbitPosition,
      transponderBandwidth, sfdRef: SFDref, BOi, BOo,
      aciUplinkFactor, adjUplinkFactor, xpolUplinkFactor, hpaIntermodFactor,
      aciDownlinkFactor, adjDownlinkFactor, xpolDownlinkFactor, xpdrIntermodFactor,
      islMode, islHops, cIsl, islHopDistance: islHopDistanceKm,
      islEirp: islRfEirp, islGT: islRfGT, islFreq: islRfFreq, islMiscLoss: islRfMiscLoss,
      islOptTxPower, islOptTxAperture, islOptRxAperture, islOptWavelength: islOptWavelengthNm,
      islOptPointingLoss, islOptSensitivity, islOptSensRate, islOptSensEbN0
    },
    linkParams: {
      ...inputs, infoRate, modulation, fec, rsCode, bandwidthFactor, ber: -berExponent,
      noiseRatioMode, ebno: inputNoiseRatio, margin, m,
      ...(snrChain ? { phy: snrChain.phy } : {}),
      earthStationLocation, longitude: earthLon, latitude: earthLat, altitude: altitudeInput,
      antennaDiameter, antennaEfficiency: antennaEfficiencyPct, feederLoss,
      uplinkPolarization: uplinkPolarizationDisplay, centerFrequency: uplinkFrequency,
      uplinkAvailability, rainRate, G_Ts, uplinkPowerControl, paBackoff,
      ...(upcRawValue === '自定义' ? { upcValue: upcMargin } : {}),
      uplinkOtherLoss: uplinkMiscLoss,
      rxLongitude, rxLatitude, rxAltitude: rxAltitudeInput,
      rxAntennaDiameter, rxAntennaEfficiency: rxAntennaEfficiencyPct, rxFeederLoss,
      downlinkPolarization: downlinkPolarizationDisplay, rxCenterFrequency: downlinkFrequency,
      rxDownlinkAvailability: rxDownlinkAvailabilityPct, rxRainRate, rxEIRP: EIRPs,
      rxAntennaNoiseTempMode: antennaNoiseTempAuto ? '自动' : '自定义',
      rxAntennaNoiseTemp: antennaNoiseTempEff, rxReceiverNoiseTemp: receiverNoiseTemp,
      downlinkOtherLoss: downlinkMiscLoss,
      distanceMode, slantRange, minElevation: elevation,
      rxDistanceMode, rxSlantRange, rxMinElevation: rxElevation
    }
  });
  physics.pathResults(results, 'uplink', up, uplinkFSL, uplinkMiscLoss);
  physics.pathResults(results, 'downlink', dn, downlinkFSL, downlinkMiscLoss);
  results.downlinkAppliedAttenuationResult = appliedDown;
  results.uplinkFadeResult = uplinkFade;
  results.downlinkFadeResult = downlinkFade;
  results.wetSystemNoiseTempKResult = wetK;
  results.wetGTResult = gOverTe - gOverTdegradation;
  results.appliedGtLossResult = downlinkGtDegEff;
  results.operatingBackoffResult = operatingBackoff;
  results.uplinkCarrierLevel = cLevelAtSatellite;
  results.downlinkCarrierLevel = cLevelAtGround;
  // Capture added numeric fields before applying the legacy display contract.
  for (const [key, value] of Object.entries(results)) {
    if (typeof value !== 'number' || key in exact) continue;
    exact[key] = value;
    const places = /(?:Attenuation|TotalPathLoss|TempK|GT|CarrierLevel|Fade|GtLoss|Backoff)/.test(key) ? 3 : 6;
    results[key] = Number.isFinite(value) ? +value.toFixed(places + FX) : null;
  }
  Object.assign(exact, { paRecommendation, selectedPowerWResult: selectedPowerW,
    infoRateResult: infoRate, carrierRateResult: carrierRate, ChipRateResult: ChipRate,
    earthAntennaEfficiencyResult: antennaEfficiency * 100, rxAntennaEfficiencyResult: rxAntennaEfficiency * 100,
    ...(snrChain ? { noiseBwResult: snrChain.symbolRate } : {}),
    ...(up.s8 ? { uplinkS8ElevResult: up.s8.elevEq } : {}),
    ...(dn.s8 ? { downlinkS8ElevResult: dn.s8.elevEq } : {}),
    uplinkRainXPDResult: up.XPD, downlinkRainXPDResult: dn.XPD });
  return results;
}

// getDefaultRadomeLoss / calculatePointingLoss 已随「精细化损耗参数」一并删除（定义后从未被调用，
// 对应输入从未参与链路计算）；calculateMiscLossByFrequency 更早已移除。
// 上下行杂项损耗统一使用用户输入的"其他损耗"参数。

// 传播物理函数（闪烁 / 极化偏转角 / P.676 气体 / P.840 云 / P.618 雨衰与 XPD / P.838 系数）
// 已整体移至 ./itu/（C-16 单一真值源，与 GSO 引擎共用），见文件头的 require。

/**
 * 计算卫星方位角和仰角
 * @param {number} userLat - 用户纬度（度）
 * @param {number} userLon - 用户经度（度）
 * @param {number} satLon - 卫星轨位经度（度）
 * @returns {object} 包含 azimuth（方位角）和 elevation（仰角）的对象
 */
function calculateSatelliteAngle(userLat, userLon, satLon, stationKm = 0) {
  return require('./stationGeometry.js').geoLook(userLat,userLon,satLon,stationKm);
}

module.exports = {
  calculateLinkBudget,
  calculateSatelliteAngle,
  slantRangeFromAltitude,
  altitudeFromSlantRange,
  setOutputPrecisionBoost             // 出参小数位增量（见文件头 FX），仅参数扫描期间临时抬高
};
