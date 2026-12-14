// instantAtten.js — 瞬时链路劣化（实时 / 预报分支的计算内核）
//
// 与 rainAttenuation.js 是**并列**关系，不是它的一个选项：
//   rainAttenuation.js  输入 R₀.₀₁ + 年超越概率 p  →  输出「年 p% 时间超过的衰减」（气候统计量）
//   instantAtten.js     输入某一时刻的大气状态 →  输出「该时刻的衰减」（瞬时量）
// 两者共用的只有下面这层纯物理函数（P.676 气体 / P.838 系数 / P.839 雨高 / P.840 云 / 几何），
// 入口与出参结构刻意不同：本模块的结果对象里根本没有 availability / downtime 这类键，
// 界面想显示也取不到 —— 口径混用在数据结构上就被堵死。
//
// ── 算法分层（哪一步严格、哪一步是模型）─────────────────────────────────────
// 严格的那一半：
//   · 气体吸收   P.676-13，把 Ps/Ts/ρ 三个入参换成实测值即可，函数体一行不改。这一项没有口径问题。
//   · 比衰减     γ_R = k·R^α（P.838-3）。k/α 由雨滴谱与 Mie 散射拟合而来，**本来就是瞬时关系**，
//                对任意时刻的雨强都成立。统计口径从来不在这一步进来。
//   · 闪烁 σ     P.618-14 §2.4.1 步骤 1~6。N_wet 由实测 T/湿度按 P.453 算出，
// 是模型的那一半：
//   · **路径积分**。手上是地面（或一格）的雨强，要的是 ∫γ_R dl。这一步没有唯一正确答案，
//     故做成显式旋钮 pathModel，三档各自的含义写在 PATH_MODELS 里，不藏假设。
//
// ── 诚实边界 ──────────────────────────────────────────────────────────────
//   · 数值预报/融合产品给的是**地面**降水率，不是雷达反演的三维雨场；再好的路径模型也是
//     「由地面推三维」。垂直方向沿用 P.618 的老假设：雨高以下柱内雨强均匀。
//   · 栅格本身已在 0.25°~0.5°（28~55 km）上被空间平滑过，而对流雨胞尺度是 1~10 km，
//     故成图的峰值必然**低于**真实峰值。偏差方向是确定的，UI 应当照实说。
//   · 云衰默认使用柱液态水。P.840 统计分项不能用于瞬时合计。
//     云量只作读数不入算 —— 不编造。
//
// 纯 JS、无 IO、无 Vue/DOM，可离线单测。

const lc = require('./linkCalculator.js');
const { cloudMassAbsorptionKL } = require('./itu/p840.js');   // P.840-9 式(12) K_L（瞬时云衰与统计云衰同一系数）
const { getIsothermHeight } = require('./isothermHeight.js');
const met = require('./metSnapshot.js');
const { scintillation } = require('./itu/p618scint.js');
const { localTilt, altitudeAt } = require('./itu/propagation.js');
const { rainSlantLength } = require('./itu/p618rain.js');
const finiteOrNull = v => Number.isFinite(v) ? v : null;

const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const RE_GEOM = 6371.0;       // 球面推点用的地球半径 km
const HR_OFFSET = 0.36;       // P.618-14 §2.2.1.1 雨高 hR = h0 + 0.36 km

// 路径模型三档。default 'uniform'。
//   uniform  L_eff = L_s，整条雨层路径取本格雨强。
//            ★ 这不是「保守上界」而是格距 ≫ 路径水平投影时的自然结果：GEO 在国内仰角 30~50°，
//              雨层厚约 4 km → L_G 只有 4~7 km，而 0.5° 格约 40 km —— 整条路径就在一个格子里。
//   field    沿栅格雨场逐段积分。只有当 L_G 与格距可比（低仰角，或加密到 0.1°）时才带来新信息；
//            否则自动退化成 uniform，并在 warn 里说明，不假装更准。
//   manual   直接给有效路径长度（有本站雷达或历史标定时用）。
const PATH_MODELS = ['uniform', 'field', 'manual'];

const {lookAngles,geodeticToEcef,GEO_ALT_KM} = require('./stationGeometry.js');

/** 星位入参规整：{lat,lon,altKm} 齐全且高度为正才算数，否则按「没给」处理（不静默当成 0 km） */
function normSatPos(v) {
  if (!v) return null;
  const lat = Number(v.lat), lon = Number(v.lon), altKm = Number(v.altKm);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(altKm) || altKm <= 0) return null;
  if (lat < -90 || lat > 90) return null;
  return { lat, lon, altKm };
}

/** GEO 轨位 → 星下点。仅供斜距等读数用；仰角/方位角仍走闭式，以免与 GSO 那条链的数对不上 */
const geoSatPos = (satLon) => ({ lat: 0, lon: Number(satLon), altKm: GEO_ALT_KM });

/** 球面上从 (lat,lon) 沿方位角 brg 走 distKm 的落点 */
function destPoint(latDeg, lonDeg, brgDeg, distKm) {
  const d = distKm / RE_GEOM, br = brgDeg * D2R;
  const lat1 = latDeg * D2R, lon1 = lonDeg * D2R;
  const sinLat2 = Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(br);
  const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat2)));
  const lon2 = lon1 + Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * sinLat2);
  return { lat: lat2 * R2D, lon: ((lon2 * R2D + 540) % 360) - 180 };
}

/** 雨层内的斜路径长 L_s（km）。与 calculateSinglePathRainAttenuation 步骤 3 逐字同式 */
function slantRainPath(hRkm, altKm, elevDeg) {
  return rainSlantLength(hRkm - altKm, elevDeg);
}

/**
 * 瞬时链路劣化。
 *
 * @param {object} p
 *   lat, lon           站址（度）
 *   altKm              海拔（km）
 *   freq               频率（GHz）
 *   pol                'V' | 'H' | 'C'
 *   tau                当地极化倾角（°）
 *   waterFraction      水域及沿岸路径比例（0–1），用于低仰角闪烁
 *   pL                 P.453 折射率梯度概率（%），缺省从地图查询
 *   elevation          仰角（度）。给了 satLon 可缺省，由其反算
 *   azimuth            方位角（度）。field 档需要；给了 satLon 可缺省
 *   satLon             GEO 定点经度（度，选填）——走与链路预算 GSO 同源的 WGS-84 几何
 *   satPos             任意轨道的星下点与高度 { lat, lon, altKm }（选填）——走 WGS-84 通用几何
 *   met                MetSnapshot（见 metSnapshot.js）
 *   pathModel          见 PATH_MODELS，默认 'uniform'
 *   leffKm             pathModel='manual' 时的有效路径长度
 *   rainAt             pathModel='field' 时的取样器 (lat,lon) => mm/h（当前帧的栅格）
 *   gridStepDeg        栅格格距（度），用于判断 field 档是否有意义
 *   cloudMode          'none' | 'p840' | 'measured' | 'manual'，默认 'measured'
 *   cloudP             cloudMode='p840' 时的时间百分比（%），默认 1
 *   cloudLKgM2         cloudMode='measured'/'manual' 时的柱液态水（kg/m²）
 *   diameter           天线口径（m），闪烁用
 *   efficiency         天线效率（%），闪烁用
 * @returns {object} 扁平结果（number；UI/导出负责格式化），无法计算时 { error, message }
 */
function computeInstant(p) {
  p = p || {};
  const num = (v, d) => { if (v == null || (typeof v === 'string' && !v.trim())) return d; const x = Number(v); return Number.isFinite(x) ? x : d; };
  const lat = num(p.lat), lon = num(p.lon);
  const freq = num(p.freq);
  let altKm = num(p.altKm);
  const pol = String(p.pol || 'C').toUpperCase();
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { error: true, message: '缺少经纬度' };
  if (Math.abs(lat) > 90) return { error: true, message: '纬度超出范围' };
  if (!Number.isFinite(freq) || freq <= 0) return { error: true, message: '缺少有效频率' };

  if (altKm == null) {
    try { altKm = altitudeAt(null, lat, lon) / 1000; }
    catch (error) { return { error: true, message: error.message }; }
  }

  // —— 几何：三条来路，「给得越具体越优先」——
  //   ① elevation/azimuth 直接给：逐格成图时由调用方先算好回填（省掉每格重算，且可先判可见再决定跑不跑引擎）
  //   ② satPos {lat,lon,altKm}：任意轨道的星下点 + 高度 → WGS-84 通用几何（LEO/MEO/HEO/倾斜 GSO）
  //   ③ GEO 轨位与通用星位共用 WGS-84 几何。
  let elevation = num(p.elevation), azimuth = num(p.azimuth);
  let rangeKm = num(p.rangeKm);
  const satPos = normSatPos(p.satPos);
  const satLon = num(p.satLon);
  let geomModel = Number.isFinite(elevation) ? 'given' : '';
  if (!Number.isFinite(elevation) || !Number.isFinite(azimuth)) {
    if (satPos) {
      const g = lookAngles({ lat, lon, altKm }, satPos);
      if (!Number.isFinite(elevation)) elevation = g.elevation;
      if (!Number.isFinite(azimuth)) azimuth = g.azimuth;
      if (!Number.isFinite(rangeKm)) rangeKm = g.rangeKm;
      geomModel = geomModel || 'wgs84';
    } else if (Number.isFinite(satLon)) {
      try {
        const g = lc.calculateSatelliteAngle(lat, lon, satLon, altKm);
        if (!Number.isFinite(elevation)) elevation = g.elevation;
        if (!Number.isFinite(azimuth)) azimuth = g.azimuth;
        if (!Number.isFinite(rangeKm)) rangeKm = g.rangeKm;
        geomModel = geomModel || 'geo';
      } catch (e) { /* 落到下面的缺仰角分支 */ }
    }
  }
  if (!Number.isFinite(elevation)) return { error: true, message: '缺少仰角（直接填仰角，或给出 GEO 轨位 / 星下点与轨道高度）' };
  // 星在地平线以下：这一格对该星根本没有链路，不出衰减数（画图时该留空，不该画成 0 dB）
  if (elevation <= 0) return { error: true, message: '该点对此卫星仰角 ≤ 0°（不可见）', elevation };

  if (elevation > 90) return { error: true, message: '仰角超出范围' };

  // —— 气象派生量 ——
  const d = met.derive(p.met, altKm);
  const warn = d.warn.slice();

  // ① 气体吸收（P.676-13 瞬时法：θ ≥ 5° Annex 2 §1.1 + §2.1，θ < 5° Annex 1 分层射线、廓线锚定在站高）：
  //    三个大气参数全部换成实测值
  const inGasRange = freq >= 1 && freq <= (elevation >= 5 ? 350 : 1000);
  if (!inGasRange) warn.push('P.676 频率超出范围');
  const gasDb = inGasRange && [d.psHpa, d.tsK, d.rho].every(Number.isFinite) && d.tsK > 0 && d.psHpa > d.e
    ? finiteOrNull(lc.calculateAtmosphericAttenuation(freq, elevation, d.psHpa, d.tsK, d.rho, { hsKm: altKm, geometric:true }))
    : null;

  // ② 雨衰（P.838 比衰减 × 路径模型）
  const h0 = finiteOrNull(getIsothermHeight(lat, lon));
  const hR = h0 == null ? null : h0 + HR_OFFSET;
  const Ls = hR == null ? null : slantRainPath(hR, altKm, elevation);
  const LG = Ls == null ? null : elevation === 90 ? 0 : Ls * Math.cos(elevation * D2R);
  const tau = localTilt(pol, lat, lon, satPos ? undefined : satLon, p.tau);
  const [kc, alpha] = lc.getCoefficients(freq, pol, elevation, tau);
  const R0 = d.rainMmH;
  const gamma0 = R0 == null ? null : finiteOrNull(kc * R0 ** alpha);

  let pathModel = PATH_MODELS.indexOf(String(p.pathModel)) >= 0 ? String(p.pathModel) : 'uniform';
  if (p.pathModel === 'p618') warn.push('瞬时雨衰已改用均匀雨强路径');
  let leff = 0, rainDb = 0;

  if (gamma0 == null || Ls == null) {
    rainDb = leff = null;
    if (Ls == null) warn.push('P.839 雨高数据缺失');
    if (R0 != null && gamma0 == null) warn.push('P.838 参数超出范围');
  } else if (Ls <= 0) {
    rainDb = 0;                          // 站址高于雨高（P.618-14 Step 2）
    warn.push('站址海拔高于雨高，路径不穿过雨层');
  } else if (R0 <= 0 && pathModel !== 'field') {
    rainDb = 0;                          // 本格无雨；field 档仍要扫，路径上别处可能有雨
  } else {
    if (pathModel === 'manual') {
      leff = num(p.leffKm, null);
      if (leff == null || leff < 0) {
        leff = rainDb = null;
        warn.push('有效路径长度缺失或无效');
      } else rainDb = gamma0 * leff;
    } else if (pathModel === 'field' && typeof p.rainAt === 'function' && Number.isFinite(azimuth)) {
      // 沿栅格雨场逐段积分。步长取 min(半个格距, Ls/8)，至少 4 段。
      const step = Math.max(0.25, Math.min(Ls / 8, Math.max(0.25, num(p.gridStepDeg, 0.5) * 111 / 2)));
      const n = Math.max(4, Math.ceil(Ls / step));
      const dl = Ls / n;
      const cosEl = Math.cos(elevation * D2R);
      let acc = 0;
      for (let i = 0; i < n; i++) {
        const l = (i + 0.5) * dl;                       // 段心
        const g = destPoint(lat, lon, azimuth, l * cosEl);
        const Ri = num(p.rainAt(g.lat, g.lon));
        if (!Number.isFinite(Ri) || Ri < 0) {
          warn.push('路径降雨率缺失或无效');
          acc = null;
          break;
        }
        if (Ri > 0) acc += kc * Math.pow(Ri, alpha) * dl;
      }
      rainDb = acc;
      leff = gamma0 > 0 && acc != null ? acc / gamma0 : null;
      // 路径水平投影远小于半个格距时，积分结果必然等于本格值 —— 说清楚，别让人以为这一档更准
      if (acc != null && Math.abs(acc - Ls * gamma0) < 1e-10 && LG < num(p.gridStepDeg, 0.5) * 111 / 2) {
        warn.push(`路径水平投影 ${LG.toFixed(1)} km 小于半个格距，逐段积分与「均匀」档等价`);
      }
    } else {
      if (pathModel === 'field') { pathModel = 'uniform'; warn.push('缺方位角或栅格取样器，路径模型退回「均匀」'); }
      leff = Ls;
      rainDb = gamma0 * leff;
    }
  }

  // ③ 云衰
  //   p840      柱液态水取 P.840 的**统计**分布（给定超越概率 p）。仅作统计参考。
  //   measured  柱液态水取**实测/预报值**（数值预报模式直接输出柱云水 kg/m²）。
  //   manual    同上，但 L 由调用方直接给（本站微波辐射计等）。
  //   ★ measured 与 manual 算式逐字相同，分成两个名字只为让出参 r.cloudMode 自己说清 L 从哪来 ——
  //     「统计值」与「这一时刻的实测值」是两个口径，混在一个名字里事后无从追溯。
  const cloudMode = ['none', 'p840', 'manual', 'measured'].indexOf(String(p.cloudMode)) >= 0 ? String(p.cloudMode) : 'measured';
  let cloudDb = 0;
  if (cloudMode === 'p840') {
    const cloudP = p.cloudP == null || p.cloudP === '' ? 1 : num(p.cloudP);
    cloudDb = finiteOrNull(lc.calculateCloudAttenuation(freq, elevation, cloudP, lat, lon));
  } else if (cloudMode === 'manual' || cloudMode === 'measured') {
    const L = num(p.cloudLKgM2);
    // P.840-9 §3.1 式 (11)–(12)。缺测不等价于无云。
    cloudDb = L >= 0 && freq >= 1 && freq <= 200 && elevation >= 5
      ? finiteOrNull(L * cloudMassAbsorptionKL(freq) / Math.sin(elevation * D2R)) : null;
  }
  if (cloudDb == null) warn.push('P.840 参数缺失或超出范围');

  // P.618 §2.4.1 要求至少月平均气象，单次观测不能构造该分布。
  const scint = Number.isFinite(p.meanNwet) ? scintillation({
    f:freq, el:elevation, p:1, D:num(p.diameter,1), eta:num(p.efficiency,60)/100,
    Nwet:p.meanNwet, lat, lon, hsKm:altKm, pL:num(p.pL), waterFraction:num(p.waterFraction)
  }) : { A:null, status:'missing' };

  // 瞬时路径衰减只合计气体、云和雨。闪烁深度单列，此处不使用年度 A_T 的统计合成公式。
  const totalDb = cloudMode !== 'p840' && [gasDb, cloudDb, rainDb].every(Number.isFinite)
    ? gasDb + cloudDb + rainDb : null;
  const instantAttenuationDb = totalDb;

  return {
    elevation, azimuth: Number.isFinite(azimuth) ? azimuth : null,
    rangeKm: Number.isFinite(rangeKm) ? rangeKm : null, geomModel,
    altKm, gasDb, rainDb, cloudDb, cloudMode, totalDb, instantAttenuationDb,
    scintSigmaDb: scint.sigma ?? null, scintDb1pct: scint.A, scintStatus: scint.status,
    gammaR: gamma0, kCoef: finiteOrNull(kc), alphaCoef: finiteOrNull(alpha), tau,
    rainMmH: R0, precipType: (p.met && p.met.precipType) || 'none', rainOk: d.rainOk,
    h0, hR, Ls, LG, leffKm: leff, pathModel,
    rho: finiteOrNull(d.rho), nWet: finiteOrNull(d.nWet), psHpa: finiteOrNull(d.psHpa),
    tsK: finiteOrNull(d.tsK), e: finiteOrNull(d.e),
    tMs: (p.met && p.met.t) || 0, kind: (p.met && p.met.kind) || 'obs', src: (p.met && p.met.src) || '',
    warn
  };
}

module.exports = {
  computeInstant, PATH_MODELS, slantRainPath, destPoint, HR_OFFSET,
  // 通用站星几何（任意轨道）。liveField 逐格成图时直接用它先判可见，再决定要不要跑整套引擎。
  lookAngles, geodeticToEcef, normSatPos, geoSatPos, GEO_ALT_KM
};
