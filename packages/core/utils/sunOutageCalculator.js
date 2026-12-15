/**
 * 地面日凌与星侧太阳侵入共用的 VSOP87、章动和射电内核。
 * 地面路径见 sunAstronomy / sunRadio / sunWindows，地心 API 保留星侧视差语义。
 * legacyCalculation 仅用于旧版定轨金标准；solarModel:'legacy' 只切换亮温谱。
 */
var findWindows = require('./eventWindows.js').findWindows;
var orbitSourceMod = require('./orbitSource.js');

const PI = Math.PI;
const RAD = PI / 180;
const DEG = 180 / PI;
const SECONDS_PER_DAY = 86400;
const JD_SEC = 1 / 86400;

// WGS84 椭球
const A_WGS = 6378.137;                          // 赤道半径 km
const F_WGS = 1 / 298.257223563;
const E2_WGS = 2 * F_WGS - F_WGS * F_WGS;       // 第一偏心率平方

// GEO 轨道：a = 42164.17 km（含地球自转）
const R_GEO = 42164.17;

// 同步轨道守卫（星历档拒算非 GSO）：与 src/shared/orbitClass.js 的 T_SIDEREAL_MIN /
// GSO_PERIOD_TOL_MIN 同一组数（恒星日 ±2%），两处改动须同步。
const T_SIDEREAL_MIN = 1436.07;
const GSO_PERIOD_TOL_MIN = 28.72;

// 频段参数：频率 GHz、典型系统噪温 K（晴空，天线+LNA，供未填 T_sys 时兜底——
// T_sys 本质是用户站的属性，精确计算应填实测值或由 G/T 反推）。
// solarTemp 为 v4/v5 的静态太阳遗留值，v5.1 起引擎默认改用 F10.7 连续模型，
// 仅当调用方显式传 solarTemp 时才使用外部值；此表数值保留供参考/对齐旧口径。
const BAND_PARAMS = {
  'C':     { freq: 3.95,  solarTemp: 42000, sysTemp: 65  },
  'Ku':    { freq: 12.50, solarTemp: 12000, sysTemp: 150 },
  'ExtKu': { freq: 11.75, solarTemp: 13000, sysTemp: 145 },
  'Ka':    { freq: 19.45, solarTemp: 9000,  sysTemp: 270 },
  'Q':     { freq: 40.00, solarTemp: 7500,  sysTemp: 450 }
};

/* ============================================================
 * ΔT = TT – UT1（秒）
 *
 * 2005–2025: IERS Earth Orientation Centre 实测年均值（线性内插）
 *   2018 起 ΔT = 69.184 − DUT1，DUT1 取 IERS Bulletin A 年均值
 * 2026+   : 二次外推
 *   线性项 +0.03 s/yr  — 2020–2025 近乎持平，取保守正增长
 *   二次项 +0.004 s/yr² — 长期潮汐减速 (~25.5 s/century²)
 *   预期值: 2030→69.5 | 2040→70.6 | 2050→72.5
 * ============================================================ */
function deltaT(year) {
  // IERS 实测年均值 [2005 … 2025]
  var _obs = [
    64.69, 64.85, 65.15, 65.46, 65.78,  // 2005-2009
    66.07, 66.32, 66.60, 66.91, 67.28,  // 2010-2014
    67.64, 68.10, 68.59, 69.11, 69.24,  // 2015-2019
    69.36, 69.28, 69.18, 69.16, 69.20,  // 2020-2024
    69.22                                // 2025 (preliminary)
  ];
  var Y0 = 2005;
  var YN = Y0 + _obs.length - 1; // 2025

  // 查表 + 线性内插
  if (year >= Y0 && year <= YN) {
    var idx = Math.min(Math.floor(year - Y0), _obs.length - 2);
    var frac = year - Y0 - idx;
    return _obs[idx] + frac * (_obs[idx + 1] - _obs[idx]);
  }

  // 2026+ 中长期预测
  if (year > YN) {
    var t = year - YN;
    return 69.22 + 0.03 * t + 0.004 * t * t;
  }

  // < 2005 兜底
  var t = year - 2000;
  return 63.83 + 0.24 * t + 0.005 * t * t;
}

/* ============================================================
 * 儒略日
 * ============================================================ */
function julianDay(y, m, d) {
  if (m <= 2) { y--; m += 12; }
  var A = Math.floor(y / 100);
  var B = 2 - A + Math.floor(A / 4);
  return Math.floor(365.25 * (y + 4716)) +
         Math.floor(30.6001 * (m + 1)) + d + B - 1524.5;
}

/* ============================================================
 * VSOP87 高精度太阳位置 — Bretagnon & Francou (1988)
 * 截断自 Meeus "Astronomical Algorithms" 2nd ed. Appendix II
 * 配合 IAU 1980 章动模型（63 项）
 * 黄经精度 ≈ 1″（对应时间误差 ≈ 0.4 秒）
 *
 * 输入：JDE（TT 儒略日）
 * 输出：apparent RA(°), Dec(°), R(AU), dpsi(°), eps0(°)
 * ============================================================ */

/* ── VSOP87 求和辅助 ── */
function _vS(c, tau) {
  var s = 0;
  for (var i = 0; i < c.length; i++) s += c[i][0] * Math.cos(c[i][1] + c[i][2] * tau);
  return s;
}

/* ── 地球日心黄经 L 系数 [A, B, C] ── */
var _L0 = [
  [175347046,0,0],[3341656,4.6692568,6283.07585],[34894,4.6261,12566.1517],
  [3497,2.7441,5753.3849],[3418,2.8289,3.5232],[3136,3.6277,77713.7715],
  [2676,4.4181,7860.4194],[2343,6.1352,3930.2097],[1324,0.7425,11506.7698],
  [1273,2.0371,529.691],[1199,1.1096,1577.3436],[990,5.233,5884.927],
  [902,2.045,26.298],[857,3.508,398.149],[780,1.179,5223.694],
  [753,2.533,5507.553],[505,4.583,18849.228],[492,4.205,775.523],
  [357,2.920,0.067],[317,5.849,11790.629],[284,1.899,796.298],
  [271,0.315,10977.079],[243,0.345,5486.778],[206,4.806,2544.314],
  [205,1.869,5573.143],[202,2.458,6069.777],[156,0.833,213.299],
  [132,3.411,2942.463],[126,1.083,20.775],[115,0.645,0.980],
  [103,0.636,4694.003],[99,6.21,2146.17],[98,0.68,155.42],
  [86,5.98,161000.69],[85,1.30,6275.96],[85,3.67,71430.70],[80,1.81,17260.15]
];
var _L1 = [
  [628331966747,0,0],[206059,2.678235,6283.07585],[4303,2.6351,12566.1517],
  [425,1.590,3.523],[119,5.796,26.298],[109,2.966,1577.344],
  [93,2.59,18849.23],[72,1.14,529.69],[68,1.87,398.15],
  [67,4.41,5507.55],[59,2.89,5223.69],[56,2.17,155.42],
  [45,0.40,796.30],[36,0.47,775.52],[29,2.65,7.11],
  [21,5.34,0.98],[19,1.85,5486.78],[19,4.97,213.30],
  [17,2.99,6275.96],[16,0.03,2544.31]
];
var _L2 = [
  [52919,0,0],[8720,1.0721,6283.0758],[309,0.867,12566.152],
  [27,0.05,3.52],[16,5.19,26.30],[16,3.68,155.42],
  [10,0.76,18849.23],[9,2.06,77713.77],[7,0.83,775.52],[5,4.66,1577.34]
];
var _L3 = [
  [289,5.844,6283.076],[35,0,0],[17,5.49,12566.15],
  [3,5.20,155.42],[1,4.72,3.52],[1,5.30,18849.23],[1,5.97,242.73]
];
var _L4 = [[114,3.142,0],[8,4.13,6283.08],[1,3.84,12566.15]];
var _L5 = [[1,3.14,0]];

/* ── 地球日心黄纬 B 系数 ── */
var _B0 = [[280,3.199,84334.662],[102,5.422,5507.553],[80,3.88,5223.69],[44,3.70,2352.87],[32,4.00,1577.34]];
var _B1 = [[9,3.90,5507.55],[6,1.73,5223.69]];

/* ── 地球日心距离 R 系数 ── */
var _R0 = [
  [100013989,0,0],[1670700,3.098464,6283.07585],[13956,3.05525,12566.1517],
  [3084,5.1985,77713.7715],[1628,1.1739,5753.3849],[1576,2.8469,7860.4194],
  [925,5.453,11506.770],[542,4.564,3930.210],[472,3.661,5884.927],
  [346,0.964,5507.553],[329,5.900,5223.694],[307,0.299,5573.143],
  [243,4.273,11790.629],[212,5.847,1577.344],[186,5.022,10977.079],
  [175,3.012,18849.228],[110,5.055,5486.778],[98,0.89,6069.78],
  [86,5.69,15720.84],[86,1.27,161000.69],[65,0.27,17260.15],
  [63,0.92,529.69],[57,2.01,83996.85],[56,5.24,71430.70],
  [49,3.25,2544.31],[47,2.58,775.52],[45,5.54,9437.76],
  [43,6.01,6275.96],[39,5.36,4694.00],[38,2.39,8827.39]
];
var _R1 = [
  [103019,1.10749,6283.07585],[1721,1.0644,12566.1517],[702,3.142,0],
  [32,1.02,18849.23],[31,2.84,5507.55],[25,1.32,5223.69],
  [18,1.42,1577.34],[10,5.91,10977.08]
];
var _R2 = [
  [4359,5.7846,6283.0758],[124,5.579,12566.152],[12,3.14,0],
  [9,3.63,77713.77],[6,1.87,5573.14],[3,5.47,18849.23]
];
var _R3 = [[145,4.273,6283.076],[7,3.92,12566.15]];
var _R4 = [[4,2.56,6283.08]];

/* ── IAU 1980 章动 63 项 [D,M,Mp,F,Ω, ψS,ψSt, εC,εCt] (单位 0.0001″) ── */
var _NT = [
  [0,0,0,0,1,-171996,-174.2,92025,8.9],
  [-2,0,0,2,2,-13187,-1.6,5736,-3.1],
  [0,0,0,2,2,-2274,-0.2,977,-0.5],
  [0,0,0,0,2,2062,0.2,-895,0.5],
  [0,1,0,0,0,1426,-3.4,54,-0.1],
  [0,0,1,0,0,712,0.1,-7,0],
  [-2,1,0,2,2,-517,1.2,224,-0.6],
  [0,0,0,2,1,-386,-0.4,200,0],
  [0,0,1,2,2,-301,0,129,-0.1],
  [-2,-1,0,2,2,217,-0.5,-95,0.3],
  [-2,0,1,0,0,-158,0,0,0],
  [-2,0,0,2,1,129,0.1,-70,0],
  [0,0,-1,2,2,123,0,-53,0],
  [2,0,0,0,0,63,0,0,0],
  [0,0,1,0,1,63,0.1,-33,0],
  [2,0,-1,2,2,-59,0,26,0],
  [0,0,-1,0,1,-58,-0.1,32,0],
  [0,0,1,2,1,-51,0,27,0],
  [-2,0,2,0,0,48,0,0,0],
  [0,0,-2,2,1,46,0,-24,0],
  [2,0,0,2,2,-38,0,16,0],
  [0,0,2,2,2,-31,0,13,0],
  [0,0,2,0,0,29,0,0,0],
  [-2,0,1,2,2,29,0,-12,0],
  [0,0,0,2,0,26,0,0,0],
  [-2,0,0,2,0,-22,0,0,0],
  [0,0,-1,2,1,21,0,-10,0],
  [0,2,0,0,0,17,-0.1,0,0],
  [2,0,-1,0,1,16,0,-8,0],
  [-2,2,0,2,2,-16,0.1,7,0],
  [0,1,0,0,1,-15,0,9,0],
  [-2,0,1,0,1,-13,0,7,0],
  [0,-1,0,0,1,-12,0,6,0],
  [0,0,2,-2,0,11,0,0,0],
  [2,0,-1,2,1,-10,0,5,0],
  [2,0,1,2,2,-8,0,3,0],
  [0,1,0,2,2,7,0,-3,0],
  [-2,1,1,0,0,-7,0,0,0],
  [0,-1,0,2,2,-7,0,3,0],
  [2,0,0,2,1,-7,0,3,0],
  [2,0,1,0,0,-8,0,0,0],
  [-2,0,2,2,2,6,0,-3,0],
  [-2,0,1,2,1,6,0,-3,0],
  [2,0,-2,0,1,-6,0,3,0],
  [2,0,0,0,1,-6,0,3,0],
  [0,-1,1,0,0,5,0,0,0],
  [-2,-1,0,2,1,-5,0,3,0],
  [-2,0,0,0,1,-5,0,3,0],
  [0,0,2,2,1,-5,0,3,0],
  [-2,0,2,0,1,4,0,0,0],
  [-2,1,0,2,1,4,0,0,0],
  [0,0,1,-2,0,4,0,0,0],
  [-1,0,1,0,0,-4,0,0,0],
  [-2,1,0,0,0,-4,0,0,0],
  [1,0,0,0,0,-4,0,0,0],
  [0,0,1,2,0,3,0,0,0],
  [0,0,-2,2,2,-3,0,0,0],
  [-1,-1,1,0,0,-3,0,0,0],
  [0,1,1,0,0,-3,0,0,0],
  [0,-1,1,2,2,-3,0,0,0],
  [2,-1,-1,2,2,-3,0,0,0],
  [0,0,3,2,2,-3,0,0,0],
  [2,-1,0,2,2,-3,0,0,0]
];

/* ── 章动计算 (IAU 1980) ── */
function _nutation(T) {
  var D  = (297.85036 + 445267.11148*T - 0.0019142*T*T + T*T*T/189474) * RAD;
  var Ms = (357.52772 + 35999.05034*T  - 0.0001603*T*T - T*T*T/300000) * RAD;
  var Mm = (134.96298 + 477198.86740*T + 0.0086972*T*T + T*T*T/56250)  * RAD;
  var F  = (93.27191  + 483202.01754*T - 0.0036825*T*T + T*T*T/327270) * RAD;
  var Om = (125.04452 - 1934.13626*T   + 0.0020708*T*T + T*T*T/450000) * RAD;
  var dp = 0, de = 0;
  for (var i = 0; i < _NT.length; i++) {
    var n = _NT[i];
    var a = n[0]*D + n[1]*Ms + n[2]*Mm + n[3]*F + n[4]*Om;
    dp += (n[5] + n[6]*T) * Math.sin(a);
    de += (n[7] + n[8]*T) * Math.cos(a);
  }
  // 0.0001″ → 度: ÷ (3600 × 10000)
  return { dpsi: dp / 36000000, deps: de / 36000000 };
}

/* ── 太阳视位置主函数 ── */
function solarPosition(jde, earthSeries) {
  var T = (jde - 2451545.0) / 36525;
  var tau = T / 10;
  var t2 = tau*tau, t3 = t2*tau, t4 = t3*tau, t5 = t4*tau;

  // 地球日心坐标 (弧度, 弧度, AU)
  var L, B, R;
  if (earthSeries) {
    // 地面日凌采用更完整的 VSOP87D 地球级数；星侧及历史档仍用原截断式。
    [L, B, R] = earthSeries(tau);
  } else {
    L = (_vS(_L0,tau) + tau*_vS(_L1,tau) + t2*_vS(_L2,tau)
       + t3*_vS(_L3,tau) + t4*_vS(_L4,tau) + t5*_vS(_L5,tau)) / 1e8;
    B = (_vS(_B0,tau) + tau*_vS(_B1,tau)) / 1e8;
    R = (_vS(_R0,tau) + tau*_vS(_R1,tau) + t2*_vS(_R2,tau)
       + t3*_vS(_R3,tau) + t4*_vS(_R4,tau)) / 1e8;
  }

  // 日心 → 地心
  var geoL = ((L + PI) % (2*PI) + 2*PI) % (2*PI);
  var geoB = -B;

  // FK5 修正 (Meeus p.166)
  var Lp = (geoL * DEG - 1.397*T - 0.00031*T*T) * RAD;
  geoL += -0.09033 / 3600 * RAD;
  geoB +=  0.03916 / 3600 * RAD * (Math.cos(Lp) - Math.sin(Lp));

  // 章动
  var nut = _nutation(T);

  // 光行差 (κ = 20.4898″)
  var aberr = -20.4898 / 3600 / R * RAD;

  // 视黄经
  var lamApp = geoL + nut.dpsi * RAD + aberr;

  // 平均黄赤交角 (Lieske 1979, Meeus Ch.22)
  var eps0 = 23.4392911 - 0.0130042*T - 0.000000164*T*T + 0.000000504*T*T*T;

  // 真黄赤交角
  var eps = (eps0 + nut.deps) * RAD;

  // 视赤经/赤纬 (含黄纬修正)
  var sinL = Math.sin(lamApp), cosL = Math.cos(lamApp);
  var sinB = Math.sin(geoB), cosB = Math.cos(geoB), tanB = Math.tan(geoB);
  var cosE = Math.cos(eps), sinE = Math.sin(eps);

  var ra  = Math.atan2(sinL*cosE - tanB*sinE, cosL) * DEG;
  var dec = Math.asin(sinB*cosE + cosB*sinE*sinL) * DEG;

  return {
    ra: ((ra % 360) + 360) % 360,
    dec: dec,
    R: R,
    dpsi: nut.dpsi,   // 度
    eps0: eps0         // 度
  };
}

/* ============================================================
 * GMST（格林尼治平恒星时，输入 UT JD）
 * ============================================================ */
function gmst(jdUT) {
  var T = (jdUT - 2451545.0) / 36525.0;
  var g = 280.46061837
        + 360.98564736629 * (jdUT - 2451545.0)
        + 0.000387933 * T * T
        - T * T * T / 38710000;
  return ((g % 360) + 360) % 360;
}

/* ============================================================
 * ECEF 坐标计算
 * ============================================================ */

/** 地球站 WGS84 → ECEF (km) */
function stnXYZ(latD, lonD, altitudeM = 0) {
  var la = latD * RAD, lo = lonD * RAD;
  var sl = Math.sin(la), cl = Math.cos(la);
  var N = A_WGS / Math.sqrt(1 - E2_WGS * sl * sl);
  const h = altitudeM / 1000;
  return [(N + h) * cl * Math.cos(lo), (N + h) * cl * Math.sin(lo), (N * (1 - E2_WGS) + h) * sl];
}

/** GEO 卫星 → ECEF (km) */
function satXYZ(satLonD) {
  var lo = satLonD * RAD;
  return [R_GEO * Math.cos(lo), R_GEO * Math.sin(lo), 0];
}

/** 归一化向量 a→b */
function unitVec(a, b) {
  var dx = b[0]-a[0], dy = b[1]-a[1], dz = b[2]-a[2];
  var r = Math.sqrt(dx*dx + dy*dy + dz*dz);
  return [dx/r, dy/r, dz/r];
}

/** 两个单位向量夹角（°） */
function vecAngle(u, v) {
  var d = u[0]*v[0] + u[1]*v[1] + u[2]*v[2];
  return Math.acos(Math.max(-1, Math.min(1, d))) * DEG;
}

/* ============================================================
 * 太阳方向 ECEF 单位向量
 *
 * 太阳 apparent RA/Dec 是在赤道惯性系（指向春分点），
 * 需旋转 GAST（视恒星时）角度才能转换到 ECEF。
 * ============================================================ */
// 一天的太阳方向（ECEF），按秒取值。
// ★ 太阳的 RA / Dec 一天只走约 1° 且近乎线性：VSOP87 + 章动只在当天 0h 与 24h 各算一次，日内按秒
//   线性插值 RA / Dec（RA 在春分附近跨 0°/360°，插值前先解卷）；GAST 仍逐秒解析算——地球自转才是
//   分秒级的量。章动项 Δψ cos ε 一天内视作常量（主周期 18.6 年，日变化远小于 0.1″）。
//   原先每 15 s 一个采样都整套算一遍 VSOP87 + 章动，一季 61 天 ≈ 35 万次，主进程被占 0.8～1.7 s；
//   现在一季约 120 次。逐日对拍（test/sunOutage.test.mjs）：窗口时刻差 ≤ 1 s＝求根容差 0.5 s 的量级，
//   峰值恶化差 ≤ 0.01 dB，天数逐日相同。
function daySun(dayJD, dT) {
  var a = solarPosition(dayJD + dT / SECONDS_PER_DAY);
  var b = solarPosition(dayJD + 1 + dT / SECONDS_PER_DAY);
  var dra = b.ra - a.ra;
  if (dra > 180) dra -= 360; else if (dra < -180) dra += 360;
  var nut = a.dpsi * Math.cos(a.eps0 * RAD);   // GAST = GMST + Δψ cos ε（与 apparent RA 配套）
  return {
    // 当天太阳赤纬的走向区间（逐日预筛用：绕极轴旋转不改变赤纬差）
    decLo: Math.min(a.dec, b.dec), decHi: Math.max(a.dec, b.dec),
    dir: function (sec) {
      var u = sec / SECONDS_PER_DAY;
      var raR = (a.ra + dra * u) * RAD;
      var decR = (a.dec + (b.dec - a.dec) * u) * RAD;
      var gastR = (gmst(dayJD + sec * JD_SEC) + nut) * RAD;
      var cd = Math.cos(decR);
      return [cd * Math.cos(raR - gastR), cd * Math.sin(raR - gastR), Math.sin(decR)];
    }
  };
}

/** 太阳是否在地平线以上（大地法线点乘太阳方向 > 0） */
function sunUp(latD, lonD, sd) {
  var la = latD * RAD, lo = lonD * RAD;
  var nx = Math.cos(la) * Math.cos(lo);
  var ny = Math.cos(la) * Math.sin(lo);
  var nz = Math.sin(la);
  return (nx*sd[0] + ny*sd[1] + nz*sd[2]) > -0.005;
}

/* ============================================================
 * 从 ECEF 向量算卫星 Az/El（仅供界面显示）
 * ENU 旋转矩阵基于大地纬度，与 WGS84 表面法线一致
 * ============================================================ */
function satAzElECEF(stn, sat, latD, lonD) {
  var la = latD * RAD, lo = lonD * RAD;
  var sl = Math.sin(la), cl = Math.cos(la);
  var sn = Math.sin(lo), cn = Math.cos(lo);
  var dx = sat[0]-stn[0], dy = sat[1]-stn[1], dz = sat[2]-stn[2];
  var e = -sn*dx + cn*dy;
  var n = -sl*cn*dx - sl*sn*dy + cl*dz;
  var u =  cl*cn*dx + cl*sn*dy + sl*dz;
  var el = Math.atan2(u, Math.sqrt(e*e + n*n)) * DEG;
  var az = Math.atan2(e, n) * DEG;
  if (az < 0) az += 360;
  return { az: az, el: el };
}

/* ============================================================
 * 分点精确 JDE（Meeus Ch.27 + Table 27.C 周期修正）
 * ============================================================ */
function equinoxJDE(year, season) {
  var Y = (year - 2000) / 1000;
  var JDE0;
  if (season === 'vernal') {
    JDE0 = 2451623.80984 + 365242.37404*Y + 0.05169*Y*Y
         - 0.00411*Y*Y*Y - 0.00057*Y*Y*Y*Y;
  } else {
    JDE0 = 2451810.21715 + 365242.01767*Y - 0.11575*Y*Y
         + 0.00337*Y*Y*Y + 0.00078*Y*Y*Y*Y;
  }
  var T = (JDE0 - 2451545.0) / 36525.0;
  var S = periodicSum(T);
  var W = 35999.373 * T - 2.47;
  var dL = 1 + 0.0334 * Math.cos(W * RAD) + 0.0007 * Math.cos(2 * W * RAD);
  return JDE0 + (0.00001 * S) / dL;
}

/**
 * 分点日（UT 日期串 'YYYY-MM-DD'）—— 与 calculateSunOutage 里用的是同一条路径。
 * IPC 层按「该季分点日」去取 F10.7 时用它，别在外面再抄一份分点公式。
 */
function equinoxDateOf(year, season) {
  var s = season === 'vernal' ? 'vernal' : 'autumnal';
  var jdut = equinoxJDE(year, s) - deltaT(year) / SECONDS_PER_DAY;
  var d = jdToDate(jdut);
  return fmtDate(d.y, d.m, d.d);
}

function periodicSum(T) {
  var terms = [
    [485,324.96,1934.136],[203,337.23,32964.467],[199,342.08,20.186],
    [182,27.85,445267.112],[156,73.14,45036.886],[136,171.52,22518.443],
    [77,222.54,65928.934],[74,296.72,3034.906],[70,243.58,9037.513],
    [58,119.81,33718.147],[52,297.17,150.678],[50,21.02,2281.226],
    [45,247.54,29929.562],[44,325.15,31555.956],[29,60.93,4443.417],
    [18,155.12,67555.328],[17,288.79,4562.452],[16,198.04,62894.029],
    [14,199.76,31436.921],[12,95.39,14577.848],[12,287.11,31931.756],
    [12,320.81,34777.259],[9,227.73,1222.114],[8,15.45,16859.074]
  ];
  var S = 0;
  for (var i = 0; i < terms.length; i++) {
    S += terms[i][0] * Math.cos((terms[i][1] + terms[i][2] * T) * RAD);
  }
  return S;
}

/* ============================================================
 * 扫描辅助
 * ============================================================ */

/** 某 UT 秒偏移处的角间距（day = daySun 出的当天太阳） */
function sepAtSec(day, sec, satU, latD, lonD) {
  var d = day.dir(sec);
  return { sep: vecAngle(satU, d), up: sunUp(latD, lonD, d) };
}

/* ============================================================
 * 恶化模型（v5.1：精确盘卷积 + F10.7 太阳亮温）
 * ============================================================ */

const radioModule = require('./sunRadio.js')
const { solarTempLegacy, solarTempAt, solarFluxAt, couplingAt, degradationAt, outageModel } = radioModule
const { createSunAstronomy } = require('./sunAstronomy.js')
const astronomy = createSunAstronomy({ solarPosition, gmst, deltaT })
const windows = require('./sunWindows.js')
const F107_DEFAULT = 120
const SUN_DIAM_1AU = 0.53312

// 仅供历史定轨时间表复算。保留旧版日界、地心方向与求窗精度。
function historicalSlot(params) {
  var lat = params.lat, lon = params.lon, satLon = params.satLon;
  var diameter = params.diameter, year = params.year;
  var season = params.season, band = params.band;
  var customFreq = params.customFreq;
  var orbit = params.orbit || null;
  var criterion = params.criterion === 'geometric' ? 'geometric' : 'degradation';

  var bi = BAND_PARAMS[band] || BAND_PARAMS['Ku'];
  var freq = customFreq || bi.freq;
  var sysTemp = params.sysTemp > 0 ? Number(params.sysTemp) : bi.sysTemp;
  // 太阳亮温：显式 solarTemp 覆盖 > F10.7 连续模型（F10.7 由 IPC 层按目标日期查好传进来，
  // 引擎自己不知道该日该取多少 —— 没传才落到 F107_DEFAULT = 120）。
  var solarTempOverride = params.solarTemp > 0 ? Number(params.solarTemp) : null;
  var f107 = params.f107 > 0 ? Number(params.f107) : F107_DEFAULT;
  var solarModel = params.solarModel === 'legacy' ? 'legacy' : 'norp';
  var f107Meta = (params.f107Meta && typeof params.f107Meta === 'object') ? params.f107Meta : null;
  // 定窗判据：C/N 恶化门限 dB（默认 1 dB，行业预报惯例口径）。
  // 旧参数 cnThreshold 曾是"峰值恶化过滤器"，语义保留为额外过滤（通常不再需要）。
  var degTh = params.degThreshold > 0 ? Number(params.degThreshold) : 1.0;
  var cnFilter = params.cnThreshold || 0;
  var dT = deltaT(year);

  // 分点（纯函数，与卫星位置无关；星历档的汇总量要按分点日正午取，故先算）
  var eqJDE = equinoxJDE(year, season);
  var eqJDut = eqJDE - dT / SECONDS_PER_DAY;
  var seasonName = season === 'vernal' ? '春分' : '秋分';
  var equinoxDateStr = equinoxDateOf(year, season);
  var eqDayJD = Math.floor(eqJDut - 0.5) + 0.5;

  // ECEF 常量（不随时间变化）
  var stn = stnXYZ(lat, lon);
  var satU = null, ae = null;
  var satLonEff = null, ephemSpan = null;
  var satMeta = { noradId: null, epoch: null, epochAgeDays: null, inclDeg: 0 };

  {
    var sat = satXYZ(satLon);
    satU = unitVec(stn, sat);  // station → satellite 单位向量
    ae = satAzElECEF(stn, sat, lat, lon);
    satLonEff = Number(satLon);
  }

  // 卫星 Az/El（显示用）
  if (ae.el <= 0) {
    return { error: true, message: '卫星在地平线以下，无法计算日凌', satEl: ae.el };
  }

  // 分点日正午的模型快照（供汇总显示：3dB 波束宽 / 门限角 / 主轴对准恶化上限）
  var midSun = solarPosition(eqDayJD + 0.5 + dT / SECONDS_PER_DAY);
  var midSunRad = 0.26656 / midSun.R;
  var midTsun = solarTempOverride != null ? solarTempOverride : solarTempAt(freq, f107, 2 * midSunRad, solarModel);
  var midModel = outageModel(freq, diameter, sysTemp, midTsun, degTh, midSunRad, criterion, { legacyCalculation: true });

  var scanDays = 30;
  var dailyResults = [];
  var peakIdx = null, maxDurSec = 0;
  // 站→星方向的赤纬：一天里太阳与它的夹角下界 = |δ_sun − δ_sat|（绕极轴旋转不改变赤纬差），
  // 太阳赤纬整天都离它超过门限角的日子不可能有事件——逐日预筛，61 天通常只剩十来天要真扫
  var decSat = orbit ? 0 : Math.asin(Math.max(-1, Math.min(1, satU[2]))) / RAD;
  var coverageDays = 0;

  for (var d = -scanDays; d <= scanDays; d++) {
    var dayJD = eqDayJD + d;

    coverageDays++;

    // 每天正午太阳视半径（0.26656° = 959.63″ 为1AU处标准值，除以实际日地距离R得到当日视半径）
    var noonJDE = dayJD + 0.5 + dT / SECONDS_PER_DAY;
    var noonSun = solarPosition(noonJDE);
    var sunRad = 0.26656 / noonSun.R;       // 度
    var tSun = solarTempOverride != null ? solarTempOverride : solarTempAt(freq, f107, 2 * sunRad, solarModel);
    var model = outageModel(freq, diameter, sysTemp, tSun, degTh, sunRad, criterion, { legacyCalculation: true });
    if (model.thetaTh <= 0) continue;   // 当日即使主轴对准，恶化也不足门限 → 无事件

    // 当天太阳（两端各一次 VSOP87，日内插值）+ 赤纬预筛（留 0.05° 给插值误差）
    var day = daySun(dayJD, dT);
    if (day.decLo - decSat > model.thetaTh + 0.05 || day.decHi - decSat < -(model.thetaTh + 0.05)) continue;
    var fDay = function (s) {
      var r = sepAtSec(day, s, satU, lat, lon);
      return r.up ? model.thetaTh - r.sep : NaN;
    };
    var wins = findWindows(fDay, 0, 86399, { coarseStep: 15, tol: 0.5 });
    if (!wins.length) continue;
    // 历史时间表每天只记录最深的一段，连续事件求解不走这里。
    var w = wins[0];
    for (var wi = 1; wi < wins.length; wi++) {
      if (wins[wi].peak && (!w.peak || wins[wi].peak.value > w.peak.value)) w = wins[wi];
    }

    var pStart = Math.round(w.start);
    var pEnd = Math.round(w.end);
    var dur = pEnd - pStart;
    if (dur <= 0) continue;
    var pkSec = w.peak ? Math.round(w.peak.t) : Math.round((pStart + pEnd) / 2);
    var pkSep = w.peak ? Math.max(0, model.thetaTh - w.peak.value) : model.thetaTh;
    var cn = degradationAt(pkSep, model, sysTemp);
    if (cn < cnFilter) continue;

    var dd = jdToDate(dayJD);
    // 北京时日期：UTC 时刻 +8h 跨日则记为次日（中国站日凌在 UTC 白天，一般不跨）
    var bjtShift = (pStart + 28800) >= SECONDS_PER_DAY ? 1 : 0;
    var bd = bjtShift ? jdToDate(dayJD + 1) : dd;

    // 旧版着色字段不代表实际失锁。
    var intensity, intensityClass;
    if (cn >= 10) { intensity = '高'; intensityClass = 'so-intensity-high'; }
    else if (cn >= 3) { intensity = '中'; intensityClass = 'so-intensity-mid'; }
    else { intensity = '低'; intensityClass = 'so-intensity-low'; }

    var rec = {
      date:           fmtDate(dd.y, dd.m, dd.d),
      dateBJT:        fmtDate(bd.y, bd.m, bd.d),
      startTimeUTC:   secStr(pStart),
      endTimeUTC:     secStr(pEnd),
      peakTimeUTC:    secStr(pkSec),
      startTimeBJT:   secStr(toBJT(pStart)),
      endTimeBJT:     secStr(toBJT(pEnd)),
      peakTimeBJT:    secStr(toBJT(pkSec)),
      durationSec:    dur,
      durationStr:    fmtDur(dur),
      peakSeparation: Number(pkSep.toFixed(3)),
      peakCNdeg:      Number(cn.toFixed(2)),
      thresholdDeg:   Number(model.thetaTh.toFixed(3)),
      intensity:      intensity,
      intensityClass: intensityClass,
      isPeak:         false
    };
    dailyResults.push(rec);
    if (dur > maxDurSec) { maxDurSec = dur; peakIdx = dailyResults.length - 1; }
  }

  if (peakIdx !== null) dailyResults[peakIdx].isPeak = true;

  var total = dailyResults.length;
  return {
    error: false,
    seasonName:     seasonName,
    equinoxDate:    equinoxDateStr,
    beamWidth:      Number(midModel.thetaB.toFixed(3)),          // 真实 3dB 波束宽 70λ/D
    thresholdAngle: Number(Math.max(0, midModel.thetaTh).toFixed(3)),  // 分点日门限角
    satAz:          Number(ae.az.toFixed(2)),
    satEl:          Number(ae.el.toFixed(2)),
    frequency:      freq,
    satSource:      orbit ? 'ephemeris' : 'slot',
    satLonEff:      satLonEff,
    coverageDays:   coverageDays,
    totalDays:      total,
    startDate:      total > 0 ? dailyResults[0].date : '--',
    endDate:        total > 0 ? dailyResults[total - 1].date : '--',
    maxDurationSec: maxDurSec,
    maxDurationStr: fmtDur(maxDurSec),
    peakRecord:     peakIdx !== null ? dailyResults[peakIdx] : null,
    dailyResults:   dailyResults,
    // 模型快照（报告"模型假设"块 / UI 汇总用）
    model: {
      degThreshold:  degTh,
      sysTemp:       sysTemp,
      solarTemp:     Math.round(midTsun),                                    // 分点日实际采用的太阳亮温
      solarTempSource: solarTempOverride != null ? 'manual' : 'f107',
      f107:          solarTempOverride != null ? null : f107,
      // v5.3：太阳亮温模型档与 F10.7 的出处（IPC 层查好后原样传进来，这里只回显，供读数与报告）
      solarModel:    solarModel,
      f107Source:    (f107Meta && f107Meta.source) || 'default',
      f107At:        (f107Meta && f107Meta.at != null) ? f107Meta.at : null,
      f107FetchedAt: (f107Meta && f107Meta.fetchedAt != null) ? f107Meta.fetchedAt : null,
      f107Low:       (f107Meta && Number.isFinite(Number(f107Meta.low))) ? Number(f107Meta.low) : null,
      f107High:      (f107Meta && Number.isFinite(Number(f107Meta.high))) ? Number(f107Meta.high) : null,
      diameter:      diameter,
      beamWidth3dB:  Number(midModel.thetaB.toFixed(3)),
      sunDiameter:   Number(midModel.thetaD.toFixed(3)),
      boresightDeg:  Number(degradationAt(0, midModel, sysTemp).toFixed(2)), // 主轴对准恶化上限
      // v5.2：取星来源与定窗判据（degThreshold 在纯几何档下不参与定窗，仍原样回显）
      satSource:     orbit ? 'ephemeris' : 'slot',
      noradId:       satMeta.noradId,
      epoch:         satMeta.epoch,
      epochAgeDays:  satMeta.epochAgeDays,
      inclDeg:       satMeta.inclDeg,
      ephemSpan:     ephemSpan,
      criterion:     criterion,
      thresholdAngleSource: criterion === 'geometric' ? 'beamwidth' : 'degradation'
    }
  };
}

function sunStats() {
  return { ...astronomy.stats, ...windows.stats, ...radioModule.radioStats }
}

function clearSunCaches() {
  astronomy.clear()
  radioModule.clearRadioCache()
  _sunDayCache.clear()
  windows.reset()
}

function sunTopocentricAt(ms, lat, lon, altitudeM = 0) {
  const date = Math.floor(ms / DAY_MS) * DAY_MS
  return astronomy.direction(astronomy.dayAt(date), (ms - date) / 1000, stnXYZ(lat, lon, altitudeM), [])
}

function numberIn(x, label, min, max, fallback) {
  if (x == null || (typeof x === 'string' && !x.trim())) x = fallback
  if ((typeof x !== 'number' && typeof x !== 'string') || !Number.isFinite(+x) || +x < min || +x > max)
    throw Error(label + '无效')
  return Number(x)
}

const dateOf = ms => new Date(ms).toISOString().slice(0, 10)
const roundTo = (v, digits) => Number(v.toFixed(digits))

function fluxFields(model) {
  const m = model.f107Meta || {}
  return {
    solarTemp: Math.round(model.Tb), f107: model.f107,
    f107Product: m.product ?? null, f107Source: m.source || 'default', f107At: m.at ?? null,
    f107FetchedAt: m.fetchedAt ?? null, f107Low: m.low ?? null, f107High: m.high ?? null
  }
}

function calculateSunOutage(params, ctx) {
  try {
    const p = params || {}
    const lat = numberIn(p.lat, '纬度', -90, 90), lon = numberIn(p.lon, '经度', -180, 180)
    const altitudeM = numberIn(p.altitudeM, '海拔', -1000, 100000, 0)
    const pointingAzDeg = numberIn(p.pointingAzDeg, '方位偏差', -90, 90, 0)
    const pointingElDeg = numberIn(p.pointingElDeg, '仰角偏差', -90, 90, 0)
    const year = numberIn(p.year, '年份', 1900, 2200)
    const season = p.season ?? 'autumnal'
    if (!Number.isInteger(year) || !['vernal', 'autumnal'].includes(season)) throw Error('年份或季节无效')
    const band = BAND_PARAMS[p.band || 'Ku']
    if (!band?.freq) throw Error('频段无效')
    const freq = numberIn(p.customFreq ?? p.freq, '频率', Number.MIN_VALUE, Infinity, band.freq)
    const diameter = numberIn(p.diameter, '天线口径', Number.MIN_VALUE, Infinity)
    const includeRadio = radioModule.needsRadio(p)
    const sysTemp = includeRadio ? numberIn(p.sysTemp, '系统噪温', Number.MIN_VALUE, Infinity, band.sysTemp) : undefined
    const cnFilter = includeRadio ? numberIn(p.cnThreshold, '峰值恶化门限', 0, Infinity, 0) : 0
    const radio = includeRadio ? radioModule.createRadio({ ...p, freq, sysTemp, diameter })
      : radioModule.createGeometric(freq, diameter)
    const satLon = p.orbit ? null : numberIn(p.satLon, '卫星轨位', -180, 180)
    if (includeRadio && p.legacyCalculation === true && !p.orbit) {
      return historicalSlot({ ...p, lat, lon, satLon, year, season, customFreq: freq, sysTemp, diameter })
    }
    const spring = season === 'vernal'
    const start = Date.UTC(year, spring ? 0 : 6, 1), end = Date.UTC(year, spring ? 6 : 12, 1)
    const equinoxDate = equinoxDateOf(year, season)
    const eq = Date.parse(equinoxDate + 'T00:00:00Z')
    const stn = stnXYZ(lat, lon, altitudeM)
    const up = [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)]
    let track = null, src = null, fixed = null, pos = null
    if (p.orbit) {
      src = ctx?.orbitSource || orbitSourceMod.orbitSource(p.orbit)
      const period = src.summary.periodMin
      if (!(src.kind === 'ephem' && period == null) && !(Math.abs(period - T_SIDEREAL_MIN) <= GSO_PERIOD_TOL_MIN))
        throw Error('非地球同步轨道，日凌预报只支持 GSO')
      track = windows.trackFor(src, ctx, p.orbit)
    } else {
      pos = satXYZ(satLon)
      fixed = unitVec(stn, pos)
      const el = satAzElECEF(stn, pos, lat, lon).el
      if (el <= 0) return { error: true, status: 'not-visible', satEl: el, message: '卫星在地平线以下，无法计算日凌' }
    }

    const result = windows.search({ start, end, fixed, stn, up, track, radio, astro: astronomy, sysTemp,
      degradationAt: includeRadio ? degradationAt : undefined, checkAbort: ctx?.checkAbort, pointingAzDeg, pointingElDeg, lon })
    const { coverageDays, partialDays, scanDays, records, arcs, failed, truncated } = result
    if (!coverageDays) return { error: true, status: 'no-ephemeris', coverageDays, scanDays, message: '星历未覆盖日凌扫描区间' }
    if (failed && !records.length) throw Error('轨道传播失败')
    let referenceMs = eq + DAY_MS / 2
    if (track) {
      let best = Infinity
      for (const arc of arcs) {
        if (arc.end <= start || arc.start >= end) continue
        const t = Math.max(arc.start, Math.min(eq + DAY_MS / 2, arc.end))
        const distance = Math.abs(t - eq - DAY_MS / 2)
        if (distance >= best) continue
        const at = track.point(t, arc)
        if (at) { best = distance; pos = at; referenceMs = t }
      }
      if (!pos && records.length) {
        referenceMs = records[0].peakMs
        pos = track.point(referenceMs, records[0].arc)
      }
      if (!pos) throw Error('轨道传播失败')
    }
    const ae = satAzElECEF(stn, pos, lat, lon)
    const satLonEff = src ? roundTo(Math.atan2(pos[1], pos[0]) * DEG, 3) : satLon
    const sm = src?.summary || {}
    const epoch = sm.epochIso ? orbitSourceMod.epochUTC(sm.epochIso) : null
    const epochMs = epoch ? Date.parse(epoch) : null
    const eqSun = astronomy.dayAt(eq)
    const mid = radio.modelAt(eq, eqSun.diam)
    const dailyResults = [], days = new Set()
    let peakRecord = null, totalExactSec = 0, maxAge = null
    for (const w of records) {
      const { startMs, endMs, peakMs, cn, model, sep } = w
      if (includeRadio && cn < cnFilter) continue
      const a = Math.round(startMs / 1000), b = Math.round(endMs / 1000), t = Math.round(peakMs / 1000)
      const durationExactSec = (endMs - startMs) / 1000
      const durationSec = Math.round(durationExactSec)
      const peakPos = track ? track.at(peakMs, w.arc, []) : pos
      const angles = src ? satAzElECEF(stn, peakPos, lat, lon) : ae
      const age = epochMs == null || w.arc.kind !== 'sgp4' ? null : (peakMs - epochMs) / DAY_MS
      if (age != null && (maxAge == null || Math.abs(age) > Math.abs(maxAge))) maxAge = age
      const row = {
        startMs, peakMs, endMs, durationExactSec, durationSec, durationStr: fmtDur(durationSec),
        date: dateOf(a * 1000), peakDate: dateOf(t * 1000), endDate: dateOf(b * 1000),
        dateBJT: dateOf((a + 28800) * 1000), peakDateBJT: dateOf((t + 28800) * 1000), endDateBJT: dateOf((b + 28800) * 1000),
        startTimeUTC: secStr(a), peakTimeUTC: secStr(t), endTimeUTC: secStr(b),
        startTimeBJT: secStr(toBJT(a)), peakTimeBJT: secStr(toBJT(t)), endTimeBJT: secStr(toBJT(b)),
        peakSeparation: roundTo(sep, 3), peakSeparationExact: sep,
        thresholdDeg: roundTo(model.thetaTh, 3), satAz: roundTo(angles.az, 5), satEl: roundTo(angles.el, 6),
        epochAgeDays: age, orbitKind: w.arc.kind, eopSource: w.day.eopSource, isPeak: false
      }
      if (includeRadio) Object.assign(row, {
        peakCNdeg: roundTo(cn, 2), peakCNdegExact: cn,
        peakServiceDeg: roundTo(model.noiseShare === 1 ? cn : radioModule.serviceDegradationAt(sep, model, sysTemp), 2),
        ...fluxFields(model),
        intensity: cn >= 10 ? '高' : cn >= 3 ? '中' : '低',
        intensityClass: 'so-intensity-' + (cn >= 10 ? 'high' : cn >= 3 ? 'mid' : 'low')
      })
      if (track) row.satLon = roundTo(Math.atan2(peakPos[1], peakPos[0]) * DEG, 3)
      dailyResults.push(row)
      for (let i = Math.floor(startMs / DAY_MS); i * DAY_MS < endMs; i++) days.add(i)
      totalExactSec += durationExactSec
      if (!peakRecord || durationExactSec > peakRecord.durationExactSec) peakRecord = row
    }
    if (peakRecord) peakRecord.isPeak = true
    const maxDurationSec = peakRecord?.durationSec || 0
    const span = src?.span
    const satSource = src ? 'ephemeris' : 'slot'
    const status = truncated ? 'insufficient-range' : failed || coverageDays < scanDays || partialDays ? 'partial' :
      dailyResults.length ? 'ok' : 'no-event'
    return {
      error: false, status, seasonName: spring ? '春分' : '秋分', equinoxDate,
      beamWidth: roundTo(mid.thetaB, 3), thresholdAngle: roundTo(Math.max(0, mid.thetaTh), 3),
      satAz: roundTo(ae.az, 2), satEl: roundTo(ae.el, 2), frequency: freq, satSource, satLonEff,
      coverageDays, partialDays, scanDays, totalDays: days.size, eventCount: dailyResults.length, dayCount: days.size,
      totalExactSec, startDate: dailyResults[0]?.date ?? '--', endDate: dailyResults.at(-1)?.endDate ?? '--',
      maxDurationSec, maxDurationStr: fmtDur(maxDurationSec), peakRecord, dailyResults,
      model: {
        diameter, altitudeM, pointingAzDeg, pointingElDeg, satSource,
        beamWidth3dB: roundTo(mid.thetaB, 3), sunDiameter: roundTo(eqSun.diam, 3),
        ...(includeRadio && {
          degThreshold: mid.degThreshold, sysTemp,
          ...fluxFields(mid), solarModel: mid.solarModel, solarTempSource: mid.f107 == null ? 'manual' : 'f107',
          fluxBound: mid.fluxBound, feederLossDb: mid.feederLossDb, noiseReference: mid.noiseReference,
          noiseShare: mid.noiseShare, propagationLossDb: mid.propagationLossDb, mainBeamEfficiency: mid.measured?.power ?? mid.mainBeamEfficiency,
          patternKind: mid.measured ? 'radial' : 'gaussian', ringCount: mid.measured?.ringCount ?? null,
          apertureEfficiency: mid.apertureEfficiency, marginDb: mid.criterion === 'service' ? mid.degThreshold : null,
          boresightDeg: roundTo(degradationAt(0, mid, sysTemp), 2)
        }),
        noradId: p.orbit?.noradId == null ? null : String(p.orbit.noradId),
        epoch, epochAgeDays: maxAge == null ? null : roundTo(maxAge, 2), inclDeg: src ? sm.inclDeg ?? null : 0,
        referenceMs, ephemSpan: span ? { start: new Date(span.startMs).toISOString(), end: new Date(span.endMs).toISOString() } : null,
        criterion: mid.criterion, thresholdAngleSource: mid.criterion === 'geometric' ? 'itu-s1525-1-annex2' : mid.criterion,
        eopSource: eqSun.eopSource, dut1: eqSun.dut1, eopVersion: astronomy.eopVersion,
        ephemWarnings: sm.warnings || [], propagationFailed: failed
      }
    }
  } catch (e) {
    if (e?.canceled) throw e
    return { error: true, status: /星历不在库中/.test(e.message) ? 'no-ephemeris' : 'failed', message: e.message || String(e) }
  }
}

/**
 * 一站一星的春秋两季（批量入口）。
 * params.seasons 缺省或为空 → 两季都算；未选的季回 null（SLA 那条链路不传 seasons，行为不变）。
 * ctx 原样透传：一批站共用同一份轨道源与轨迹表，一颗星一季只采样一次。
 */
function calculateSunOutageSeasons(params, ctx) {
  var p0 = params || {};
  var want = (Array.isArray(p0.seasons) && p0.seasons.length) ? p0.seasons : ['vernal', 'autumnal'];
  var out = { vernal: null, autumnal: null };
  for (var i = 0; i < want.length; i++) {
    var s = want[i] === 'autumnal' ? 'autumnal' : (want[i] === 'vernal' ? 'vernal' : null);
    if (!s || out[s]) continue;
    var p = {};
    for (var k in p0) if (Object.prototype.hasOwnProperty.call(p0, k)) p[k] = p0[k];
    p.season = s;
    delete p.seasons;
    out[s] = calculateSunOutage(p, ctx);
  }
  return out;
}

/* ============================================================
 * 工具函数
 * ============================================================ */
function jdToDate(jd) {
  var Z = Math.floor(jd + 0.5);
  var F = jd + 0.5 - Z;
  var AA = Math.floor((Z - 1867216.25) / 36524.25);
  var B = Z + 1 + AA - Math.floor(AA / 4) + 1524;
  var C = Math.floor((B - 122.1) / 365.25);
  var D = Math.floor(365.25 * C);
  var E = Math.floor((B - D) / 30.6001);
  var day = B - D - Math.floor(30.6001 * E) + F;
  var mon = E < 14 ? E - 1 : E - 13;
  var yr  = mon > 2 ? C - 4716 : C - 4715;
  return { y: yr, m: mon, d: Math.floor(day) };
}

function toBJT(sec) {
  return ((sec + 28800) % SECONDS_PER_DAY + SECONDS_PER_DAY) % SECONDS_PER_DAY;
}

function secStr(s) {
  s = ((s % SECONDS_PER_DAY) + SECONDS_PER_DAY) % SECONDS_PER_DAY;
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var sc = s % 60;
  return pad2(h) + ':' + pad2(m) + ':' + pad2(sc);
}

function pad2(n) { return n < 10 ? '0' + n : '' + n; }

function fmtDur(sec) {
  if (sec < 60) return sec + 's';
  var m = Math.floor(sec / 60), s = sec % 60;
  return s > 0 ? m + 'm' + s + 's' : m + 'm';
}

function fmtDate(y, m, d) {
  return y + '-' + pad2(m) + '-' + pad2(d);
}

/* ============================================================
 * 二期（卫星模型工具 §6.8，DESIGN2 D10–D13）：太阳噪温 · 太阳位置 · 地球遮挡 —— 地面日凌与星侧太阳侵入共用
 *
 * 星侧保持地心太阳方向，保留原时间序列接口。
 *   sunNoiseTemp      ΔT = T_b·K·可见比例（T_b = solarTempAt，K = couplingAt）——与 degradationAt 同输入逐位同值（单测把
 *                     本文件原样载入、取出内部 degradationAt / outageModel 对拍）
 *   sunEcefAt         与 daySun(dayJD, deltaT(year)).dir(sec) 逐位同值（同一组表达式；按 UT 日缓存两端 VSOP87）
 *   sunDiamDegAt      2·(0.26656 / R_正午)，与 calculateSunOutage 逐日取的视直径同一口径
 *   earthBlockFraction 日面被地盘挡住的比例（圆锥 + 半影，两圆盘重叠面积 / 日面面积）——与 models/attitude.mjs 的
 *                     eclipseFactor（D13 唯一实现）同一套式子的 CJS 镜像：blocked = 1 − eclipseFactor（单测对拍）
 *   satSunIntrusionSeries 星侧逐样本批量：太阳方向（含卫星处视差）→ 地球遮挡 → 偏轴角 → ΔT / ΔG/T，IPC 直接调它
 * ============================================================ */

var SUN_RADIUS_KM_NOMINAL = 695700;   // IAU 2015 B3 名义太阳半径（= attitude.mjs 的 SUN_RADIUS_KM）
var EARTH_RADIUS_KM_MEAN = 6371;      // 地影口径的球地球半径（= attitude.mjs 的 EARTH_RADIUS_KM，D13 同口径）
var AU_KM_NOMINAL = 1.495978707e8;    // 天文单位（IAU 2012 B2）
var DAY_MS = 86400000;

// 按 UT 日缓存：当天 0h / 24h 两次 VSOP87（与 daySun 同）+ 正午一次（视直径与日地距离，与 calculateSunOutage 逐日同）。
// 星侧时间序列一天几千拍，只在跨日时算 3 次 VSOP87；最多留 64 天。
var _sunDayCache = new Map();
function _sunDay(utcMs) {
  var d0 = Math.floor(utcMs / DAY_MS) * DAY_MS;
  var hit = _sunDayCache.get(d0);
  if (hit) return hit;
  var dayJD = d0 / DAY_MS + 2440587.5;                 // UT 0h 的儒略日（X.5，精确可表示，与 eqDayJD + d 同值）
  var dT = deltaT(new Date(d0).getUTCFullYear());
  var a = solarPosition(dayJD + dT / SECONDS_PER_DAY);
  var b = solarPosition(dayJD + 1 + dT / SECONDS_PER_DAY);
  var dra = b.ra - a.ra;
  if (dra > 180) dra -= 360; else if (dra < -180) dra += 360;
  var noonSun = solarPosition(dayJD + 0.5 + dT / SECONDS_PER_DAY);
  var sunRad = 0.26656 / noonSun.R;
  var rec = { d0: d0, dayJD: dayJD, a: a, b: b, dra: dra, nut: a.dpsi * Math.cos(a.eps0 * RAD), diam: 2 * sunRad, R: noonSun.R };
  _sunDayCache.set(d0, rec);
  if (_sunDayCache.size > 64) _sunDayCache.delete(_sunDayCache.keys().next().value);
  return rec;
}

/**
 * 太阳单位矢量（标准 ECEF，z 为极轴），UTC 毫秒。与日凌扫描用的 daySun(...).dir(sec) 逐位同值（VSOP87 + IAU80 章动，~1″）。
 * @param {number} utcMs
 * @param {number[]} [out]
 */
function sunEcefAt(utcMs, out) {
  var o = out || [0, 0, 0];
  var d = _sunDay(utcMs), a = d.a, b = d.b;
  var sec = (utcMs - d.d0) / 1000;
  var u = sec / SECONDS_PER_DAY;
  var raR = (a.ra + d.dra * u) * RAD;
  var decR = (a.dec + (b.dec - a.dec) * u) * RAD;
  var gastR = (gmst(d.dayJD + sec * JD_SEC) + d.nut) * RAD;
  var cd = Math.cos(decR);
  o[0] = cd * Math.cos(raR - gastR); o[1] = cd * Math.sin(raR - gastR); o[2] = Math.sin(decR);
  return o;
}

/** 当日（UT）太阳视直径（°）：2·(0.26656 / R_正午)，与 calculateSunOutage 逐日 outageModel 用的 θ_d 同值。 */
function sunDiamDegAt(utcMs) { return _sunDay(utcMs).diam; }
/** 当日（UT 正午）日地距离（AU），VSOP87。 */
function sunDistAuAt(utcMs) { return _sunDay(utcMs).R; }

/**
 * 从卫星看，日面被地球圆盘挡住的比例（0 = 不挡，1 = 全挡）。
 *   日面角半径 a = asin(R☉ / |s − r|)、地球角半径 b = asin(R⊕ / |r|)、两圆心角距 c = ∠(s − r, −r)；
 *   c ≥ a + b → 0；c ≤ b − a → 1；c ≤ a − b（环食）→ b²/a²；其余 = 两圆盘重叠面积 / πa²（弓形之和）。
 * 太阳距离缺省由视直径反推：d = R☉ / sin(θ_d / 2)（地心处看到的角半径恰为 θ_d / 2）。卫星在地球内部返回 1。
 * @param {number[]} satEcefKm
 * @param {number[]} sunDirEcef  太阳单位矢量（地心，ECEF）
 * @param {number} sunDiamDeg
 * @param {{earthRadiusKm?:number, sunDistKm?:number}} [opts]
 */
function earthBlockFraction(satEcefKm, sunDirEcef, sunDiamDeg, opts) {
  var Re = (opts && opts.earthRadiusKm > 0) ? opts.earthRadiusKm : EARTH_RADIUS_KM_MEAN;
  var Rs = SUN_RADIUS_KM_NOMINAL;
  var th = sunDiamDeg > 0 ? sunDiamDeg : SUN_DIAM_1AU;
  var sunDist = (opts && opts.sunDistKm > 0) ? opts.sunDistKm : Rs / Math.sin(th / 2 * RAD);
  var rx = satEcefKm[0], ry = satEcefKm[1], rz = satEcefKm[2];
  // ★ 用 Math.hypot 而不是 sqrt(x²+y²+z²)：与 eclipseFactor 逐运算同式。半影边缘 acos(x/a) 的 x/a 贴近 ±1，
  //   导数发散，1 ulp 的模长差会被放大到 ~1e-9；同式才能保证 blocked ≡ 1 − eclipseFactor 到 1e-16 量级。
  var rn = Math.hypot(rx, ry, rz);
  if (!(rn > Re)) return 1;
  var sl = Math.hypot(sunDirEcef[0], sunDirEcef[1], sunDirEcef[2]);
  var tx = (sunDirEcef[0] / sl) * sunDist - rx, ty = (sunDirEcef[1] / sl) * sunDist - ry, tz = (sunDirEcef[2] / sl) * sunDist - rz;
  var ds = Math.hypot(tx, ty, tz);
  var a = Math.asin(Math.min(1, Rs / ds));
  var b = Math.asin(Math.min(1, Re / rn));
  var cc = -(tx * rx + ty * ry + tz * rz) / (ds * rn);
  var c = Math.acos(Math.max(-1, Math.min(1, cc)));
  if (c >= a + b) return 0;
  if (c <= b - a) return 1;
  if (c <= a - b) return (b * b) / (a * a);
  var x = (c * c + a * a - b * b) / (2 * c);
  var y = Math.sqrt(Math.max(0, a * a - x * x));
  var A = a * a * Math.acos(Math.max(-1, Math.min(1, x / a))) + b * b * Math.acos(Math.max(-1, Math.min(1, (c - x) / b))) - c * y;
  return Math.max(0, Math.min(1, A / (Math.PI * a * a)));
}

/**
 * 太阳落在方向图里引起的噪声温升（地面日凌与星侧太阳侵入共用；亮温模型就是上面的 solarTempAt，不另造）。
 * @param {object} o
 *   freqGHz      接收频率（必填）
 *   offAxisDeg   视轴与日面中心的夹角（°）
 *   方向图三选一：thetaB3dBDeg（高斯主瓣 3 dB 全宽）| diameterM（→ 70λ/D = 20.98547/(f·D)，与 outageModel 同式）|
 *                gainLin | gainDbi（实测方向图【在日面上的平均增益】，线性 / dBi：K = Ω☉·Ḡ/(4π)，Ω☉ = π/4·θ_d²；gainLin 优先）——
 *                  只拿日面中心一个值当 Ḡ 就是小源近似，比高斯档轴上闭式 1 − e^(−x) 偏大 x/(1 − e^(−x)) 倍，x = ln2·(θd/θB)²；
 *                  窄波束（θB ≲ 3θd）要用 satSunIntrusionSeries 那样在日面上求积（SUN_DISK_RULE）
 *   sunDiamDeg | utcMs   当日视直径（°）；给 utcMs 则按 sunDiamDegAt；都没有取 1 AU 值
 *   f107 / solarModel ('norp' 缺省 | 'legacy') / solarTemp（直接覆盖 T_b）
 *   visibleFrac  日面未被遮挡的比例（1 − earthBlockFraction；缺省 1）——半遮挡按弓形面积比例缩放 ΔT
 *   sysTempK     给了就出 gtLossDb = 10·lg(1 + ΔT/T_sys)（= C/N 恶化 = 等效 G/T 损失）
 *   prescreen    true 时偏轴 > 6θ_B + θ_d 直接 K = 0（批量用；与 outageModel 二分上界同一界，缺省关以保逐位）
 * @returns {{Tb, K, dT, gtLossDb:number|null, thetaB:number|null, thetaD, visibleFrac, mode:'gauss'|'gain', f107, solarModel}|null}
 */
function sunNoiseTemp(o) {
  o = o || {};
  var f = Number(o.freqGHz);
  if (!(f > 0)) return null;
  var off = Math.abs(Number(o.offAxisDeg));
  if (!isFinite(off)) return null;
  var thetaD = o.sunDiamDeg > 0 ? Number(o.sunDiamDeg) : (isFinite(o.utcMs) && o.utcMs !== null ? sunDiamDegAt(Number(o.utcMs)) : SUN_DIAM_1AU);
  var f107 = o.f107 > 0 ? Number(o.f107) : F107_DEFAULT;
  var model = o.solarModel === 'legacy' ? 'legacy' : 'norp';
  var Tb = o.solarTemp > 0 ? Number(o.solarTemp) : solarTempAt(f, f107, thetaD, model);
  var vis = (o.visibleFrac === undefined || o.visibleFrac === null) ? 1 : Math.max(0, Math.min(1, Number(o.visibleFrac)));
  if (!(vis >= 0)) vis = 1;
  var thetaB = null, K, mode;
  var gLin = (o.gainLin !== undefined && o.gainLin !== null && Number(o.gainLin) >= 0 && isFinite(o.gainLin)) ? Number(o.gainLin)
    : ((o.gainDbi !== undefined && o.gainDbi !== null && isFinite(o.gainDbi)) ? Math.pow(10, Number(o.gainDbi) / 10) : null);
  if (gLin !== null) {
    mode = 'gain';
    var th = thetaD * RAD;
    K = (Math.PI / 4 * th * th) * gLin / (4 * Math.PI);
  } else {
    thetaB = o.thetaB3dBDeg > 0 ? Number(o.thetaB3dBDeg) : (o.diameterM > 0 ? 20.98547 / (f * Number(o.diameterM)) : null);
    if (!(thetaB > 0)) return null;
    mode = 'gauss';
    K = (o.prescreen && off > 6 * thetaB + thetaD) ? 0 : couplingAt(off, thetaB, thetaD);
  }
  var dT = Tb * K * vis;
  var sys = o.sysTempK > 0 ? Number(o.sysTempK) : null;
  return {
    Tb: Tb, K: K, dT: dT,
    gtLossDb: sys ? 10 * Math.log10(1 + dT / sys) : null,
    thetaB: thetaB, thetaD: thetaD, visibleFrac: vis, mode: mode, f107: f107, solarModel: model
  };
}

/*
 * 日面平均增益的求积点（单位圆盘上，权和 = 1）：径向在 u = r² 上取 3 点 Gauss–Legendre（圆盘面积元 dA ∝ du，所以对 u 均匀），
 * 方位 8 等分，共 24 点——对 u 的 5 次多项式、方位 7 阶三角多项式精确。以高斯主瓣回调对 couplingAt 闭式核（sunNoiseTemp 单测，
 * 差值里还含 couplingAt 自身的平面近似与 48 段 Simpson 误差）：θB = 0.58°（18 m S 频段）偏轴 ≤ 1° 最差 9.6e-4；
 * θB = 1.25°（1.2 m Ku）偏轴 ≤ 2.5° 最差 3.6e-5。只取日面中心一点（小源近似）在 θB = 0.58° 时轴上 +32 %、偏 1° 处 −77 %。
 * 每点 [x, y, 权]。
 */
var SUN_DISK_RULE = (function () {
  var gl = [[-0.7745966692414834, 5 / 18], [0, 8 / 18], [0.7745966692414834, 5 / 18]];   // [-1,1] 上权 5/9·8/9·5/9 → 映到 u∈[0,1] 权减半
  var pts = [];
  for (var i = 0; i < gl.length; i++) {
    var rf = Math.sqrt((gl[i][0] + 1) / 2);
    for (var j = 0; j < 8; j++) { var ph = Math.PI * j / 4; pts.push([rf * Math.cos(ph), rf * Math.sin(ph), gl[i][1] / 8]); }
  }
  return pts;
})();

/*
 * 窄波束用的加密求积（v1.5.0 排查 #18）：径向 u = r² 上 6 点 Gauss–Legendre × 方位 16 等分，共 96 点。
 * 波束宽度 θB 小于约 0.4 θd（日面角径，≈ 0.21°：大口径 Ka 天线）时，24 点那套对日面上剧烈变化的增益采不够——θB = 0.15° 轴上
 * 偏 −4.5 %、偏轴 0.3° 处 +30 %（对高斯档闭式）；96 点在 ΔT 有量级处（偏轴 ≤ 0.3°）≤ 0.2 %。宽波束仍用 24 点，结果逐位不变
 *（SUN_DISK_FINE_BELOW 是相对日面角径的门限）。
 */
var SUN_DISK_RULE_FINE = (function () {
  var gl = [[-0.9324695142031521, 0.1713244923791704], [-0.6612093864662645, 0.3607615730481386], [-0.2386191860831969, 0.4679139345726910],
    [0.2386191860831969, 0.4679139345726910], [0.6612093864662645, 0.3607615730481386], [0.9324695142031521, 0.1713244923791704]];
  var pts = [];
  for (var i = 0; i < gl.length; i++) {
    var rf = Math.sqrt((gl[i][0] + 1) / 2);
    for (var j = 0; j < 16; j++) { var ph = Math.PI * j / 8; pts.push([rf * Math.cos(ph), rf * Math.sin(ph), gl[i][1] / 2 / 16]); }
  }
  return pts;
})();
var SUN_DISK_FINE_BELOW = 0.4;

/**
 * 星侧太阳侵入：逐样本批量（主进程 IPC sunoutage:satIntrusion 直接调它；纯函数、不联网）。
 * @param {object} o
 *   samples   Float64Array，每样本 10 个数：tMs, 卫星 ECEF xyz（km）, 视轴 ECEF xyz（单位）, up ECEF xyz（单位；只有 gain 档用）
 *   freqGHz / sysTempK / f107 / solarModel / solarTemp   同 sunNoiseTemp
 *   pattern   {kind:'gauss', thetaB3dBDeg} | {kind:'diameter', diameterM} |
 *             {kind:'gain', gainAt(dirAnt:[x,y,z]) → dBi|null, fallbackThetaB3dBDeg?}（dirAnt = 天线系单位矢量：z = 视轴、y = up、x = y × z；
 *              每拍在日面上按 SUN_DISK_RULE 取 24 个方向求线性平均增益（不是只取日面中心——窄波束下小源近似会差几十 %）；
 *              fallbackThetaB3dBDeg < 0.4θd 的窄波束换 SUN_DISK_RULE_FINE（96 点）；
 *              传给回调的数组每次复用（零分配），回调里要留就自己拷；
 *              GRD 网格通常只盖地球盘附近，任一点取不到（null）时整拍退回高斯主瓣 fallbackThetaB3dBDeg，再没有记 0）
 *   earthRadiusKm  地球遮挡用（缺省 6371，D13）
 * 太阳方向取「卫星 → 太阳」：地心太阳单位矢量 × 当日日地距离 − 卫星位置（GEO 处视差约 0.016°，对 0.3° 量级窄波束不可忽略）。
 * @returns {{n, dT:Float64Array, gtLossDb:Float64Array, offAxisDeg:Float64Array, visibleFrac:Float64Array,
 *            worst:{i, tMs, dT, gtLossDb, offAxisDeg}|null, counts:{gain, gauss, none, blocked}}}
 *   counts：gain = 用实测方向图的拍数、gauss = 高斯档（含 gain 退回）、none = 没有可用方向图记 0、blocked = 日面全被地球挡住
 */
function satSunIntrusionSeries(o) {
  o = o || {};
  var S = o.samples, n = S ? Math.floor(S.length / 10) : 0;
  var dTs = new Float64Array(n), gl = new Float64Array(n), offs = new Float64Array(n), viss = new Float64Array(n);
  var pat = o.pattern || {};
  var sys = o.sysTempK > 0 ? Number(o.sysTempK) : 500;
  var s = [0, 0, 0], rv = [0, 0, 0], eo = { earthRadiusKm: o.earthRadiusKm, sunDistKm: 0 }, worst = null, dir = [0, 0, 0];
  var counts = { gain: 0, gauss: 0, none: 0, blocked: 0 };
  for (var i = 0; i < n; i++) {
    var k = i * 10, t = S[k];
    var rx = S[k + 1], ry = S[k + 2], rz = S[k + 3], bx = S[k + 4], by = S[k + 5], bz = S[k + 6];
    sunEcefAt(t, s);
    var diam = sunDiamDegAt(t), dist = sunDistAuAt(t) * AU_KM_NOMINAL;
    var vx = s[0] * dist - rx, vy = s[1] * dist - ry, vz = s[2] * dist - rz, vl = Math.sqrt(vx * vx + vy * vy + vz * vz);
    vx /= vl; vy /= vl; vz /= vl;
    var bl = Math.sqrt(bx * bx + by * by + bz * bz) || 1;
    var off = Math.acos(Math.max(-1, Math.min(1, (vx * bx + vy * by + vz * bz) / bl))) * DEG;
    rv[0] = rx; rv[1] = ry; rv[2] = rz; eo.sunDistKm = dist;
    var vis = 1 - earthBlockFraction(rv, s, diam, eo);
    var r = null;
    if (vis > 0) {
      var q = { freqGHz: o.freqGHz, f107: o.f107, solarModel: o.solarModel, solarTemp: o.solarTemp, sysTempK: sys, prescreen: true,
                offAxisDeg: off, sunDiamDeg: diam, visibleFrac: vis };
      if (pat.kind === 'gain' && typeof pat.gainAt === 'function') {
        // 天线系：z = 视轴、y = up（去视轴分量）、x = y × z
        var zx = bx / bl, zy = by / bl, zz = bz / bl;
        var ux = S[k + 7], uy = S[k + 8], uz = S[k + 9], ud = ux * zx + uy * zy + uz * zz;
        ux -= ud * zx; uy -= ud * zy; uz -= ud * zz;
        var ul = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1; ux /= ul; uy /= ul; uz /= ul;
        var xx = uy * zz - uz * zy, xy = uz * zx - ux * zz, xz = ux * zy - uy * zx;
        // 日面中心在天线系 c，再取 c 的两根正交横轴 e1 / e2（避开与 c 最平行的坐标轴）
        var cx = vx * xx + vy * xy + vz * xz, cy = vx * ux + vy * uy + vz * uz, cz = vx * zx + vy * zy + vz * zz;
        var ax = Math.abs(cx), ay = Math.abs(cy), az = Math.abs(cz);
        var e1x, e1y, e1z;                                          // e1 = c × (最不平行的坐标轴)
        if (ax <= ay && ax <= az) { e1x = 0; e1y = cz; e1z = -cy; } else if (ay <= az) { e1x = -cz; e1y = 0; e1z = cx; } else { e1x = cy; e1y = -cx; e1z = 0; }
        var el = Math.sqrt(e1x * e1x + e1y * e1y + e1z * e1z); e1x /= el; e1y /= el; e1z /= el;
        var e2x = cy * e1z - cz * e1y, e2y = cz * e1x - cx * e1z, e2z = cx * e1y - cy * e1x;
        // 窄波束（θB < 0.4 θd；θB 取主进程给的峰值增益等效宽度 fallbackThetaB3dBDeg）换 96 点加密求积，宽波束照旧 24 点
        var rule = pat.fallbackThetaB3dBDeg > 0 && pat.fallbackThetaB3dBDeg < SUN_DISK_FINE_BELOW * diam ? SUN_DISK_RULE_FINE : SUN_DISK_RULE;
        var rad = diam / 2 * RAD, gsum = 0, okAll = true;
        for (var p = 0; p < rule.length; p++) {
          var P = rule[p], rho = Math.hypot(P[0], P[1]) * rad;
          var cr = Math.cos(rho), sr = rho > 0 ? Math.sin(rho) / (rho / rad) : 0;  // sin(ρ)·(P/|P|) = sin(ρ)/|P|·P
          dir[0] = cr * cx + sr * (P[0] * e1x + P[1] * e2x);
          dir[1] = cr * cy + sr * (P[0] * e1y + P[1] * e2y);
          dir[2] = cr * cz + sr * (P[0] * e1z + P[1] * e2z);
          var g = pat.gainAt(dir);
          if (g === null || g === undefined || !isFinite(g)) { okAll = false; break; }
          gsum += P[2] * Math.pow(10, g / 10);
        }
        if (okAll) q.gainLin = gsum;
        else if (pat.fallbackThetaB3dBDeg > 0) q.thetaB3dBDeg = pat.fallbackThetaB3dBDeg;
      } else if (pat.kind === 'diameter') q.diameterM = pat.diameterM;
      else q.thetaB3dBDeg = pat.thetaB3dBDeg;
      r = sunNoiseTemp(q);
      if (!r) counts.none++; else if (r.mode === 'gain') counts.gain++; else counts.gauss++;
    } else counts.blocked++;
    dTs[i] = r ? r.dT : 0; gl[i] = r ? r.gtLossDb : 0; offs[i] = off; viss[i] = vis;
    if (!worst || dTs[i] > worst.dT) worst = { i: i, tMs: t, dT: dTs[i], gtLossDb: gl[i], offAxisDeg: off };
  }
  return { n: n, dT: dTs, gtLossDb: gl, offAxisDeg: offs, visibleFrac: viss, worst: worst, counts: counts };
}

module.exports = {
  sunTopocentricAt,
  clearSunCaches,
  sunStats,
  calculateSunOutage: calculateSunOutage,
  calculateSunOutageSeasons: calculateSunOutageSeasons,
  BAND_PARAMS: BAND_PARAMS,
  // v5.1 模型内核单独导出（测试互验 / UI 预览用）
  solarTempAt: solarTempAt,
  // v5.3：回归谱流量与 legacy 档单独导出（测试逐位对拍 / 交叉验证用）
  solarFluxAt: solarFluxAt,
  solarTempLegacy: solarTempLegacy,
  // 分点日期（IPC 层按目标日取 F10.7 用；别在外面再抄一份分点公式）
  equinoxDateOf: equinoxDateOf,
  couplingAt: couplingAt,
  // 二期（卫星模型工具 §6.8）：太阳噪温 / 太阳位置 / 地球遮挡 / 星侧批量——只追加
  sunNoiseTemp: sunNoiseTemp,
  sunEcefAt: sunEcefAt,
  sunDiamDegAt: sunDiamDegAt,
  sunDistAuAt: sunDistAuAt,
  earthBlockFraction: earthBlockFraction,
  satSunIntrusionSeries: satSunIntrusionSeries,
  SUN_DISK_RULE: SUN_DISK_RULE,
  SUN_DISK_RULE_FINE: SUN_DISK_RULE_FINE,
  SUN_DISK_FINE_BELOW: SUN_DISK_FINE_BELOW
};
