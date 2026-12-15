// NGSO 站星几何求解器（主进程 / Node）。
// 建模体系：SGP4/SDP4 轨道传播（vendor/satellite.js）+ WGS84 椭球（ecfToLookAngles 内部 a=6378.137）。
//
// 几何口径（两类，按轨道来源分派）：
//   ① 选星（真实星历 omm/elements，含近圆）→「单一典型时刻」t*：SGP4/SDP4 在搜索时窗内传播，
//      取【同一物理瞬间】——两站同时可见（各自仰角≥最低）、且两站仰角相对各自最低仰角的超出量之和最小者。
//      bent-pipe 中继上下行本就同刻发生，故所有几何（上/下斜距·高度·速度·多普勒·时延）全部取自这一刻 t*。
//      通常 t* 落在互视窗边缘：一站正压最低仰角、另一站略高（用户口径：尽量贴近最低仰角，达不到就算了）。
//      时窗内两站从不曾同时可见 → 单星无法中继（infeasible）。SGP4/SDP4 由周期自动选（<225min / ≥225min）。
//   ② 手动虚拟圆轨道（type:'circular'，仅高度+倾角，无相位）→ 闭式球面：无从定义共同时刻，退回
//      每站各自「≥ 自身最低仰角」的最大斜距 closedFormWorstSlant(高度, 最低仰角)，与历元/RAAN 无关、
//      可复现、与星座3D 页一致；两站的可见球冠须在轨道可达的纬度带内有公共点。
//
// 静止/快照星（orbit.type==='snapshot'，仅星下点）→ 固定点静态几何。
//
// ★ 本模块是 NGSO 全部轨道几何量的【单一真值源】：斜距/仰角/高度/速度/多普勒/时延/周期/覆盖半角/
//   覆盖半径/过境时长 一律在此算好，经 mergePlatformGeometry 覆盖进链路结果。linkCalculatorNGSO
//   只消费斜距(→FSL)与仰角(→大气/雨衰路径)，不再自行重算轨道力学（避免两套引擎、口径不一致）。
// 严谨性口径：圆轨道闭式用【站址 WGS84 地心半径(含海拔)】而非赤道半径当球，与 SGP4 椭球路径同源；
//   多普勒（选星）取 t* 该刻 |range-rate|（含地球自转）；无 t0ISO 时锚星历元(可复现)。

const sat = require('../vendor/satellite.js');
const { isSpaceTerminal, spaceSegment, spacePathError, segmentRadiusSquared, ATM_TOP_KM } = require('./stationGeometry.js');
const orbitPos = require('./orbitPos.js');
const ephemInterp = require('./ephemInterp.js');
const { findWindows } = require('./eventWindows.js');   // 只剩星间互视（ISL）在用；单站访问窗口已改走唯一访问引擎
const access = require('./access/accessCore.js');      // 唯一访问引擎（accessCore.mjs 的 CJS 镜像，渲染端可见性过境同一份）
const sgp4Mean = require('./sgp4Mean.js');               // 合成根数 → SGP4 Kozai 平均运动（与渲染端 shared/sgp4Mean.js 共享段逐字节相同）

// —— 几何权威常量（与 wgs84.js / walker.js / useCustomConstellations 同源）——
const RE_KM = 6378.137;          // WGS84 赤道半径 Re
const MU = 398600.4418;          // 地心引力常数 μ (km³/s²)
const OMEGA_E = 7.2921150e-5;    // 地球自转角速度 (rad/s)
const C_KM_S = 299792.458;       // 光速 (km/s)
const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const XPDOTP = 1440 / (2 * Math.PI); // rev/day ↔ rad/min
const ECC_CIRCULAR_TOL = 1e-3;   // e < 此值视为圆轨道 → 走闭式球面（与时间/历元无关）
// 周期未知时的缺省周期（min）：地心半径 = Re 的圆轨道周期 2π√(Re³/μ) ≈ 84.49 min —— 任何绕地
// 闭合轨道的周期都 ≥ 它。下面几处扫描步长都是周期的单调递增函数，故按它算出的步长是该公式能给出
// 的最细一档，不会漏掉真实周期下抓得到的过境 / 互视窗口（代价只是多扫几拍）。
const MIN_ORBIT_PERIOD_MIN = 2 * Math.PI * Math.sqrt(RE_KM * RE_KM * RE_KM / MU) / 60;
// 互视窗内“余量最差”候选几何的内部采样点数（两窗口边缘 + 几何 t* 之外，再等分插 N 个内点）。
// 几何最差(仰角)≠链路最差(总C/N被弱侧主导)：两端捕捉“瓶颈站压最低仰角”的两种边缘工况，内点是对
// 降雨等非凸衰减的稳健兜底（晴空/FSL 主导时最差必在边缘，内点不改结果、仅多几次评估）。调大更稳、更慢。
const CAND_INTERIOR = 3;

// 批量求解时跨站对共享的粗扫样本缓存上限（每条约 200 B：Date + 位置/速度 + GMST + ECEF）。
// 24h/1.85s 步长的 LEO 一轮约 4.7 万点 ≈ 10 MB，够一批共用；超上限即停止缓存（只失速度不失正确性）。
const SCAN_CACHE_CAP = 120000;
// 粗扫会话：同一 (轨道, t0, 时窗长) 的连续单条请求也共享采样（整表逐行求几何、再生式逐站求几何
// 都是这个形状）。键一变即整体丢弃；空闲超时后释放内存。缓存的是纯函数值 —— 只影响快慢，不影响结果。
const SCAN_SESSION_TTL_MS = 60000;
let _scanSession = null;
function scanSessionCache(key) {
  if (!_scanSession || _scanSession.key !== key) _scanSession = { key, cache: new Map(), timer: null };
  if (typeof setTimeout === 'function') {
    if (_scanSession.timer && typeof clearTimeout === 'function') clearTimeout(_scanSession.timer);
    const t = setTimeout(() => { _scanSession = null; }, SCAN_SESSION_TTL_MS);
    if (t && typeof t.unref === 'function') t.unref();   // 不因这个计时器吊住进程
    _scanSession.timer = t;
  }
  return _scanSession.cache;
}

// ============================================================================
// 1. satrec 构建：OMM 记录 / TLE 双行 / 经典六根数 三种来源
// ============================================================================
//   { type:'omm', noradId, epoch, meanMotion(rev/day), ecc, incl, raan, argp, ma, bstar?, mdot?, mddot? }
//   { type:'tle', line1, line2 }
//   { type:'elements', altKm(近地点高度 km), ecc, incl, raan, argp, ma, epoch?, noradId? }
function buildSatrec(spec) {
  if (!spec || !spec.type) throw new Error('缺少轨道来源 orbit.type');
  if (spec.type === 'tle') {
    return sat.twoline2satrec(String(spec.line1), String(spec.line2));
  }
  if (spec.type === 'omm') {
    return sat.omm2satrec({
      noradId: spec.noradId != null ? spec.noradId : 'NGSO',
      epoch: spec.epoch || new Date().toISOString(),
      meanMotion: Number(spec.meanMotion),
      ecc: Number(spec.ecc) || 0,
      incl: Number(spec.incl) || 0,
      raan: Number(spec.raan) || 0,
      argp: Number(spec.argp) || 0,
      ma: Number(spec.ma) || 0,
      bstar: Number(spec.bstar) || 0,
      mdot: Number(spec.mdot) || 0,
      mddot: Number(spec.mddot) || 0
    });
  }
  // 时间标签位置序列：不建 satrec，直接给一张插值表（orbitPos 认它）。
  // 表【必须由调用方带上】—— 主进程拿到 spec:{type:'ephem',ref:{groupId,key}} 后先 ephemStore.load
  // 解析成 samples 再进来（core 不碰文件系统）。只给 ref 不给表的，点名报错，绝不静默退成 SGP4。
  if (spec.type === 'ephem') {
    if (spec.table && spec.table.__ephem) return spec.table;
    const s = spec.samples;
    if (!s || !s.t || !s.p) {
      throw new Error('星历点序列未解析成采样表（主进程应先按 ref 取表再调用几何引擎）');
    }
    const tab = ephemInterp.buildTable({
      t: s.t, p: s.p, v: s.v || null, frame: s.frame || 'TEME',
      spans: s.spans || null, boundaries: s.boundaries || [], interp: s.interp || {}
    });
    if (!tab) throw new Error('星历点序列没有有效采样点');
    if (spec.noradId != null) tab.satnum = String(spec.noradId);
    if (spec.name) tab.name = spec.name;
    return tab;
  }
  if (spec.type === 'elements') {
    // 经典六根数 → OMM：平半长轴 a=(Re+近地点高度)/(1−e)，喂 SGP4 的 Kozai 平均运动按 sgp4Mean 通用口径反解 initl
    // （sgp4init 之后平半长轴 = a），与渲染端 useCustomConstellations / treeOrbitEpoch / 搜索池同一份共享段 —— 同一组根数
    // 两边建出同一颗星。不再拿二体 n=√(μ/a³) 当 Kozai 值（A-05）。
    // epoch 为自定义星座的场景历元 scenarioEpoch（由上游透传）；缺省才退回当前时刻（仅兜底）。
    return sat.omm2satrec(sgp4Mean.ommFromElements(spec, spec.epoch || new Date().toISOString(), spec.noradId != null ? spec.noradId : 'NGSO'));
  }
  throw new Error('未知轨道来源 orbit.type: ' + spec.type);
}

// 传播器标注：'d' 深空(SDP4) / 'n' 近地(SGP4) / 星历点序列
function propagatorLabel(satrec) {
  return orbitPos.propagatorLabel(satrec);
}

// 传播体的默认锚点时刻（无显式 t0 时用）：satrec 锚星历元；星历点序列锚采样表起点。
function anchorDate(satrec) {
  if (satrec && satrec.__ephem) return new Date(satrec.t0);
  return new Date((satrec.jdsatepoch + (satrec.jdsatepochF || 0) - 2440587.5) * 86400000);
}
const fmtUtcMin = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
// 星历点序列的采样时段与分析时窗相交：无交集给一句可读诊断，有交集返回收窄后的 [startMs, endMs]。
// satrec 一路原样返回（SGP4 没有时段限制）。
function ephemSpanClip(satrec, startMs, endMs) {
  const spans = access.accessSpans(satrec, orbitPos.overlaysOf(satrec), startMs, endMs);
  if (!spans) return { startMs, endMs };
  if (!spans.length) {
    return { reason: '星历时段 ' + fmtUtcMin(satrec.t0) + ' → ' + fmtUtcMin(satrec.t1) +
      ' 与分析时段 ' + fmtUtcMin(startMs) + ' → ' + fmtUtcMin(endMs) + ' 不重叠' };
  }
  return { startMs: spans[0][0], endMs: spans[spans.length - 1][1], spans };
}

// 给各有效段分别布点，短于步长的弧段也保留首尾。无星历限制时沿用原采样格。
function* spanSamples(start, end, step, includeEnd) {
  let t = start;
  for (; t < end; t += step) yield t;
  if (includeEnd || t === end) yield end;
}

// ============================================================================
// 2. 单点站星视角（斜距 / 仰角 / 方位角），全部走平台权威函数
// ============================================================================
// station: { lonDeg, latDeg, altKm }
function propagateAt(satrec, date) {
  return orbitPos.positionAt(satrec, date);
}

// 站址观测点（弧度）——同一个站在扫描循环里每样本都要用，值恒定，故可一次算好复用。
function obsOf(station) {
  const obs = { longitude: (Number(station.lonDeg) || 0) * DEG, latitude: (Number(station.latDeg) || 0) * DEG, height: Number(station.altKm) || 0 };
  if (isSpaceTerminal(obs.height)) obs.spaceEcf = geodeticToEcef(station.lonDeg, station.latDeg, obs.height);
  return obs;
}

// 已有「卫星 ECEF + 站址观测点」时的视角换算。卫星 ECEF 只与时刻有关、与站无关，
// 故多站共用同一份（sat.eciToEcf 是纯函数，同入参必同出参，共用与各算一遍逐位相同）。
function lookAnglesFromEcf(ecf, obs) {
  const la = sat.ecfToLookAngles(obs, ecf);
  return {
    ...(obs.spaceEcf ? { path: spaceSegment(obs.spaceEcf, ecf) } : {}),
    elevDeg: la.elevation * RAD,
    azDeg: ((la.azimuth * RAD) % 360 + 360) % 360,
    slantKm: la.rangeSat
  };
}

// A space terminal has no terrestrial horizon mask. Use both endpoints
// of the ray; an unobstructed lower spacecraft can be at -90 degrees.
function inView(look, threshold) {
  return look.path ? look.path === 'space' : look.elevDeg >= threshold - 1e-6;
}

function lookAnglesFromPv(pv, station, date) {
  const gmst = sat.gstime(date);
  return lookAnglesFromEcf(sat.eciToEcf(pv.position, gmst), obsOf(station));
}

function lookAngles(satrec, station, date) {
  const pv = propagateAt(satrec, date);
  if (!pv) return null;
  return lookAnglesFromPv(pv, station, date);
}

// 星下点（经纬高），用 eciToGeodetic
function subPoint(satrec, date) {
  const pv = propagateAt(satrec, date);
  if (!pv) return null;
  const gd = sat.eciToGeodetic(pv.position, sat.gstime(date));
  return {
    lonDeg: sat.degreesLong(gd.longitude),
    latDeg: sat.degreesLat(gd.latitude),
    altKm: gd.height
  };
}

// ============================================================================
// 3. 轨道根数（历元静态根数 + 派生量）
// ============================================================================
function staticElements(satrec) {
  // 星历点序列：没有平均根数可取，只从采样反推可观测的几项（周期由相邻两次升交点估，
  // 近远地点由 |r| 的极值给）。倾角 / RAAN / 近地点幅角一律留 null —— 编不出来的数不许编。
  if (satrec && satrec.__ephem) return ephemElements(satrec);
  const nRadMin = satrec.no;              // rad/min
  const nRadS = nRadMin / 60;             // rad/s
  const a = Math.cbrt(MU / (nRadS * nRadS)); // km
  const e = satrec.ecco;
  const periodMin = (2 * Math.PI) / nRadMin;
  return {
    a, e,
    iDeg: satrec.inclo * RAD,
    raanDeg: satrec.nodeo * RAD,
    argpDeg: satrec.argpo * RAD,
    maDeg: satrec.mo * RAD,
    meanMotionRevDay: nRadMin * XPDOTP,
    periodMin,
    apogeeAltKm: a * (1 + e) - RE_KM,
    perigeeAltKm: a * (1 - e) - RE_KM,
    epochJd: satrec.jdsatepoch,
    satnum: satrec.satnum
  };
}

// 惯性系速度 / 相对地面速度（Earth-relative）
function velocities(pv) {
  const v = pv.velocity, r = pv.position;
  const speedInertial = Math.hypot(v.x, v.y, v.z);
  const vrx = v.x + OMEGA_E * r.y;
  const vry = v.y - OMEGA_E * r.x;
  const vrz = v.z;
  const speedGroundRel = Math.hypot(vrx, vry, vrz);
  return { speedInertial, speedGroundRel };
}

// 多普勒：range-rate 中心差分（ECEF 斜距对时间导数，已含地球自转），f 单位 GHz
function dopplerHz(satrec, station, date, freqGHz, dtSec) {
  dtSec = dtSec || 1;
  const dtMs = dtSec * 1000;
  const a = lookAngles(satrec, station, new Date(date.getTime() - dtMs));
  const b = lookAngles(satrec, station, new Date(date.getTime() + dtMs));
  if (!a || !b) return null;
  const rangeRate = (b.slantKm - a.slantKm) / (2 * dtSec); // km/s，正=远离
  const fHz = (Number(freqGHz) || 0) * 1e9;
  return -fHz * (rangeRate / C_KM_S);
}

// 视线斜距变化率 range-rate（km/s，+ = 远离）：由 ECEF 状态矢量解析求得，含地球自转，
// 复用 propagate 返回的 velocity，无需额外传播 → 可在扫描循环里逐样本求真正的最大多普勒。
// v_ecef = R(gmst)·v_eci − ω×r_ecef；range-rate = (Δr·v_ecef)/|Δr|，Δr = 卫星ECEF − 站址ECEF。
// pre = { gmst, ecf }：调用方（扫描循环）已按本时刻算好的 GMST 与卫星 ECEF，直接复用可省一次
// gstime(含 jday)+一次 eciToEcf；不传则照旧自行求，两条路取值逐位相同。
function rangeRateKmS(pv, obsEcf, date, pre) {
  const gmst = pre ? pre.gmst : sat.gstime(date);
  const r = pre ? pre.ecf : sat.eciToEcf(pv.position, gmst);
  const v = sat.eciToEcf(pv.velocity, gmst);
  const vx = v.x + OMEGA_E * r.y;   // −ω×r 的 x 分量为 +ω·r_y
  const vy = v.y - OMEGA_E * r.x;   // −ω×r 的 y 分量为 −ω·r_x
  const vz = v.z;
  const dx = r.x - obsEcf.x, dy = r.y - obsEcf.y, dz = r.z - obsEcf.z;
  const dist = Math.hypot(dx, dy, dz) || 1;
  return (dx * vx + dy * vy + dz * vz) / dist;
}

// 站址 WGS84 地心半径（含海拔，km）——让圆轨道闭式与 SGP4 椭球路径同源，
// 消除「用赤道半径当球半径」在高纬处的单向偏置与 e=ECC_CIRCULAR_TOL 分派边界的跳变。
function stationGeoRadiusKm(latDeg, altKm) {
  const a = RE_KM, b = 6356.7523142;
  const lat = (Number(latDeg) || 0) * DEG;
  const cl = Math.cos(lat), sl = Math.sin(lat);
  const num = (a * a * cl) * (a * a * cl) + (b * b * sl) * (b * b * sl);
  const den = (a * cl) * (a * cl) + (b * sl) * (b * sl);
  return Math.sqrt(num / den) + Math.max(0, Number(altKm) || 0);
}

// 大地纬度 → 地心纬度（deg）：倾角是地心/惯性参照，做「纬度 vs 倾角」覆盖带判定前须换算。
function geocentricLatDeg(latDeg) {
  const f2 = (6356.7523142 / RE_KM) * (6356.7523142 / RE_KM); // (1−e²)=(b/a)²
  return Math.atan(f2 * Math.tan((Number(latDeg) || 0) * DEG)) * RAD;
}

// 可见性/过境几何（覆盖地心半角 λ、地面覆盖半径、天顶过境最大时长）——单一真值源。
// 用真实倾角 inclDeg 与半长轴 aKm（周期一致），替代 linkCalculatorNGSO 里用 50° 默认倾角的重复实现。
//   λ = arccos((Re/r)·cosε) − ε；地面半径 = Re·λ；过境 = 2λ/|ω_s − ω_E·cos i|
function visMetricsFor(rKm, minElevDeg, inclDeg, aKm) {
  const eps = Math.max(0, Number(minElevDeg) || 0) * DEG;
  const ratio = Math.min(1, Math.max(-1, (RE_KM / rKm) * Math.cos(eps)));
  const lam = Math.max(0, Math.acos(ratio) - eps);                 // 覆盖地心半角 (rad)
  const omegaS = Math.sqrt(MU / (aKm * aKm * aKm));                // 轨道角速度 (rad/s)
  // 星下点相对地面角速率 = 矢量差模 √(ωs²+ωE²−2·ωs·ωE·cos i)（赤道处精确；i=0 退化为 |ωs−ωE|）。
  // 原标量投影 |ωs−ωE·cos i| 恒 ≤ 矢量差，在高倾角近同步轨道（Tundra/QZSS i≈63°）会虚高过境时长 ~1.9×。
  const cosI = Math.cos((Number(inclDeg) || 0) * DEG);
  const omegaRel = Math.sqrt(omegaS * omegaS + OMEGA_E * OMEGA_E - 2 * omegaS * OMEGA_E * cosI);
  // 常驻可见（∞）判据：ω_rel < 2% 地球自转率 → 地面轨迹漂移极慢（GEO/近静止/低倾角 GSO），对可见站等效常驻。
  // 用「同步性比例」而非绝对小量（旧 1e-9 太紧，真实 GEO 因不完全同步残留 ω_rel≈1e-8 会被误判为~9 年的有限过境）。
  // 矢量差已让高倾角同步轨道（纬度大幅摆动、确会落下）获得大 ω_rel → 仍为有限过境。
  const SYNC_TOL = 0.02 * OMEGA_E;
  const passMin = omegaRel > SYNC_TOL ? (2 * lam / omegaRel) / 60 : Infinity;
  return {
    coverageHalfAngleDeg: lam * RAD,
    coverageRadiusKm: RE_KM * lam,
    maxPassMin: isFinite(passMin) ? passMin : null   // null = 常驻可见(∞)
  };
}

// ============================================================================
// 4. 闭式球面几何（圆轨道）
// ============================================================================
// 最差斜距（站址地心半径 Rs、轨道地心半径 r=Re+h）：d = √(r² − Rs²·cos²ε) − Rs·sinε。
//   由余弦定理 r²=Rs²+d²+2·Rs·d·sinε 的正根化简而来；ε=90°→d=r−Rs，ε=0°→d=√(r²−Rs²)。
//   Rs 缺省用赤道半径 RE_KM（向后兼容）；传入站址地心半径即与 SGP4 椭球路径同源。
function closedFormWorstSlant(altKm, minElevDeg, stationRadiusKm) {
  const h = Math.max(0, Number(altKm) || 0);
  const e = Math.max(0, Math.min(90, Number(minElevDeg) || 0)) * DEG;
  const r = RE_KM + h;
  const Rs = Number(stationRadiusKm) > 0 ? Number(stationRadiusKm) : RE_KM;
  if (!(r > Rs)) return null;
  const ce = Math.cos(e), se = Math.sin(e);
  return Math.sqrt(r * r - Rs * Rs * ce * ce) - Rs * se;
}

// 站址对某高度圆轨道能达到的最大仰角（几何上界，与历元/经度无关）：
//   卫星星下点纬度可达 ±iEff（iEff=min(i,180−i)）；星下点扫过所有经度 → 站星最小中心角
//   γ_min = max(0, |lat| − iEff)。仰角 el 满足 tan(el)=(cosγ − Re/r)/sinγ，γ=0 → el=90°。
// 用于判定该站能否见到卫星过其最低仰角（|lat| 超出轨道覆盖带则永不可见）。
function maxElevForCircular(latDeg, inclDeg, altKm, stationRadiusKm) {
  const r = RE_KM + Math.max(0, Number(altKm) || 0);
  const Rs = Number(stationRadiusKm) > 0 ? Number(stationRadiusKm) : RE_KM;
  const i = Math.abs(Number(inclDeg) || 0);
  const iEff = Math.min(i, 180 - i);
  // 站址大地纬度 → 地心纬度后再与倾角（地心参照）比较覆盖带，消除 ≤0.19° 参照系错配
  const latGc = Math.abs(geocentricLatDeg(latDeg));
  const gamma = Math.max(0, latGc - iEff) * DEG;
  if (gamma <= 1e-9) return 90;
  return Math.atan2(Math.cos(gamma) - Rs / r, Math.sin(gamma)) * RAD;
}

// WGS84 大地坐标 → ECEF；用于静止/快照星几何。
function geodeticToEcef(lonDeg, latDeg, altKm) {
  const a = 6378.137, b = 6356.7523142;
  const f = (a - b) / a, e2 = 2 * f - f * f;
  const lon = (Number(lonDeg) || 0) * DEG, lat = (Number(latDeg) || 0) * DEG, h = Number(altKm) || 0;
  const N = a / Math.sqrt(1 - e2 * Math.sin(lat) * Math.sin(lat));
  return {
    x: (N + h) * Math.cos(lat) * Math.cos(lon),
    y: (N + h) * Math.cos(lat) * Math.sin(lon),
    z: (N * (1 - e2) + h) * Math.sin(lat)
  };
}

// 由「轨道高度 + 倾角」合成虚拟圆轨道根数（e=0）。
function virtualElements(altKm, inclDeg) {
  const h = Math.max(0, Number(altKm) || 0), a = RE_KM + h;
  const nRadS = Math.sqrt(MU / (a * a * a));
  return {
    a, e: 0, iDeg: Number(inclDeg) || 0, raanDeg: 0, argpDeg: 0, maDeg: 0,
    meanMotionRevDay: 86400 * nRadS / (2 * Math.PI), periodMin: (2 * Math.PI) / (nRadS * 60),
    apogeeAltKm: h, perigeeAltKm: h, epochJd: null, satnum: null
  };
}

// ============================================================================
// 5. 静止/快照星（orbit.type==='snapshot'）：固定于星下点，仰角/斜距时不变。
// ============================================================================
function solveStaticGeometry(opts) {
  const s = opts.orbit || {}, tx = opts.tx || {}, rx = opts.rx || {};
  const txMin = Number(tx.minElevDeg) || 0, rxMin = Number(rx.minElevDeg) || 0;
  const lonDeg = Number(s.lonDeg) || 0, latDeg = Number(s.latDeg) || 0, altKm = Math.max(0, Number(s.altKm) || 0);
  const satEcef = geodeticToEcef(lonDeg, latDeg, altKm);
  const look = st => lookAnglesFromEcf(satEcef, obsOf(st));
  const up = look(tx), dn = look(rx);
  const r = RE_KM + altKm, nRadS = Math.sqrt(MU / (r * r * r));
  const elements = {
    a: r, e: 0, iDeg: Math.abs(latDeg), raanDeg: 0, argpDeg: 0, maDeg: 0,
    meanMotionRevDay: 86400 * nRadS / (2 * Math.PI), periodMin: (2 * Math.PI) / (nRadS * 60),
    apogeeAltKm: altKm, perigeeAltKm: altKm, epochJd: null, satnum: s.noradId || null
  };
  const method = '静态几何';
  const pathError = spacePathError(up.path) || spacePathError(dn.path);
  if (pathError) return { feasible: false, method, reason: pathError, elements };
  if (!inView(up, txMin) || !inView(dn, rxMin)) {
    return { feasible: false, method, reason: `所选卫星（星下点 ${lonDeg.toFixed(1)}°E）对两站中至少一站低于最低仰角（上行 ${up.elevDeg.toFixed(1)}° / 下行 ${dn.elevDeg.toFixed(1)}°）`, elements };
  }
  const visU = visMetricsFor(r, txMin, Math.abs(latDeg), r);
  const visD = visMetricsFor(r, rxMin, Math.abs(latDeg), r);
  return {
    feasible: true, method, static: true, dopplerEstimate: false,
    // 静止/快照星的星下点恒定 → 天线增益采样即用此固定位置（与静态几何同刻，无时变）。
    subSat: { lonDeg, latDeg, altKm },
    worst: {
      up: { ...up, altKm, ...visU },
      dn: { ...dn, altKm, ...visD },
      speedInertialKmS: nRadS * r, speedGroundRelKmS: 0,
      maxDopplerUpHz: 0, maxDopplerDnHz: 0,
      oneWayDelayMs: (up.slantKm + dn.slantKm) / C_KM_S * 1000
    },
    elements
  };
}

// ============================================================================
// 6. 闭式球面最差（圆轨道 / 手动虚拟圆轨道）—— 每站去耦，最差 = 各站最低仰角处的最大斜距
// ============================================================================
// 无相位圆轨道：两站能看到的星下点各成一个球冠。两球冠均小于半球，其交集沿
// 短大圆弧连通。先取两站连线上的一个公共点，若它在倾角带外，交集想进入带内
// 必须穿过该侧的边界纬圈，在那里比较两个可见经度弧即可。无需采样或假定历元。
function circularCapsOverlap(altKm, inclDeg, tx, rx) {
  const known = x => x != null && x !== '' && Number.isFinite(Number(x));
  if (![tx.latDeg, tx.lonDeg, rx.latDeg, rx.lonDeg].every(known)) return true; // 旧调用无站址
  const cap = st => {
    const el = Math.max(0, Number(st.minElevDeg) || 0) * DEG;
    const rho = stationGeoRadiusKm(st.latDeg, st.altKm) / (RE_KM + altKm);
    return { lat: geocentricLatDeg(st.latDeg) * DEG, radius: Math.acos(Math.min(1, rho * Math.cos(el))) - el };
  };
  const a = cap(tx), b = cap(rx);
  const delta = Math.acos(Math.cos((tx.lonDeg - rx.lonDeg) * DEG));
  const hav = Math.sin((a.lat - b.lat) / 2) ** 2 + Math.cos(a.lat) * Math.cos(b.lat) * Math.sin(delta / 2) ** 2;
  const d = 2 * Math.asin(Math.sqrt(Math.min(1, hav)));
  const eps = 1e-12; // 弧度，球面三角舍入
  if (d > a.radius + b.radius + eps) return false;
  const band = Math.asin(Math.abs(Math.sin(inclDeg * DEG)));
  const t = Math.min(d, a.radius);
  const z = d < eps ? Math.sin(a.lat)
    : (Math.sin(d - t) * Math.sin(a.lat) + Math.sin(t) * Math.sin(b.lat)) / Math.sin(d);
  if (Math.abs(z) <= Math.sin(band) + eps) return true;
  const edge = Math.sign(z) * band;
  const width = ({ lat, radius }) => {
    if (Math.abs(lat - edge) > radius + eps) return -Infinity;
    const den = Math.cos(lat) * Math.cos(edge);
    if (den < eps) return Math.PI;
    const x = (Math.cos(radius) - Math.sin(lat) * Math.sin(edge)) / den;
    return Math.acos(Math.max(-1, Math.min(1, x)));
  };
  return width(a) + width(b) >= delta - eps;
}

// altKm/inclDeg 定轨道；tx/rx 含 minElevDeg、freqGHz，若带 latDeg 则做「纬度 vs 倾角」可见性判定。
function closedFormWorst(altKm, inclDeg, tx, rx, elements, opts) {
  const h = Math.max(0, Number(altKm) || 0);
  if (!(h > 0)) return { feasible: false, method: '闭式球面', reason: '轨道高度无效（需 > 0 km）', elements };
  // A ground-station minimum elevation does not specify a point on a
  // lower orbit. Use the same representative orbit as the ISL solver.
  if ([tx, rx].some(st => isSpaceTerminal(Number(st.altKm)))) {
    const spec = { ...opts?.orbit, type: 'circular', altKm: h, inclDeg };
    const virtual = _islNode(spec, opts?.t0ISO);
    if (virtual.reason) return { feasible: false, reason: virtual.reason, elements };
    const result = coupledTypicalMoment(virtual.node.satrec, tx, rx, opts || {});
    return { ...result, representative: true };
  }
  const a = RE_KM + h;
  const stn = (st) => {
    const minEl = Math.max(0, Number(st.minElevDeg) || 0);
    // 站址地心半径（含海拔）——与 SGP4 椭球路径同源，消除高纬赤道半径偏置
    const Rs = stationGeoRadiusKm(st.latDeg, st.altKm);
    // 有站址纬度时判可见（|lat| 超覆盖带则永不可见）；无纬度（旧手动调用）则不设限
    const maxEl = (st.latDeg != null && st.latDeg !== '') ? maxElevForCircular(st.latDeg, inclDeg, h, Rs) : 90;
    const slantKm = closedFormWorstSlant(h, minEl, Rs);
    return { minEl, maxEl, feasible: slantKm > 0 && maxEl >= minEl - 1e-6, slantKm };
  };
  const up = stn(tx), dn = stn(rx);
  if (!up.feasible || !dn.feasible) {
    const who = !up.feasible ? `发信站(纬度${Number(tx.latDeg).toFixed(1)}°，最大可见仰角${up.maxEl.toFixed(1)}°<最低${up.minEl}°)`
                             : `收信站(纬度${Number(rx.latDeg).toFixed(1)}°，最大可见仰角${dn.maxEl.toFixed(1)}°<最低${dn.minEl}°)`;
    return { feasible: false, method: '闭式球面', reason: `轨道倾角 ${Number(inclDeg).toFixed(1)}° / 高度 ${h.toFixed(0)}km 下，${who} 永不可见`, elements };
  }
  if (!circularCapsOverlap(h, inclDeg, tx, rx)) {
    return { feasible: false, method: '闭式球面', reason: '轨道覆盖带内两站无共同可见区域', elements };
  }
  // 速度 / 多普勒：圆轨道闭式估算（无相位无法做真 range-rate）
  const txFreq = Number(tx.freqGHz) > 0 ? Number(tx.freqGHz) : 14;
  const rxFreq = Number(rx.freqGHz) > 0 ? Number(rx.freqGHz) : 12;
  const vSat = Math.sqrt(MU / a);
  // 相对地面速度 = 矢量差模（与 visMetricsFor 的 ω_rel 同口径；原标量差在高倾角近同步轨道偏低 ~2×）
  const vEq = OMEGA_E * a;
  const vCosI = Math.cos((Number(inclDeg) || 0) * DEG);
  const vGround = Math.sqrt(vSat * vSat + vEq * vEq - 2 * vSat * vEq * vCosI);
  const dopEst = (elevDeg, freqGHz) => (vGround * RE_KM * Math.cos(elevDeg * DEG) / a) / C_KM_S * (freqGHz * 1e9);
  // 可见性/过境几何（单一真值源，用真实倾角）——供瀑布表覆盖半角/半径/过境时长
  const visU = visMetricsFor(a, up.minEl, inclDeg, a);
  const visD = visMetricsFor(a, dn.minEl, inclDeg, a);
  return {
    feasible: true, method: '闭式球面', dopplerEstimate: true,
    worst: {
      up: { elevDeg: up.minEl, slantKm: up.slantKm, altKm: h, ...visU },
      dn: { elevDeg: dn.minEl, slantKm: dn.slantKm, altKm: h, ...visD },
      speedInertialKmS: vSat, speedGroundRelKmS: vGround,
      maxDopplerUpHz: dopEst(up.minEl, txFreq), maxDopplerDnHz: dopEst(dn.minEl, rxFreq),
      oneWayDelayMs: (up.slantKm + dn.slantKm) / C_KM_S * 1000
    },
    elements
  };
}

// ============================================================================
// 7. 真实星历「单一典型时刻」求解（SGP4 / SDP4）—— 同一物理瞬间 t*，两站仰角尽量贴近各自最低仰角
// ============================================================================
// 用户口径：链路预算取【一个】典型时刻，令发/收两站在该刻同时可见、且两站仰角都尽量接近各自最低仰角
//（bent-pipe 中继上下行本就同刻发生）。所有几何——上/下斜距、卫星高度、速度、多普勒、时延——全部取自 t*。
// 选取：时窗内扫描，取「两站同时可见（各自仰角≥最低）」样本中，两站仰角相对各自最低仰角的超出量之和
//   cost = (elTx−minTx)+(elRx−minRx) 最小者（越贴近双站最低仰角越好；单次过境仰角单峰，最小值必落在
//   互视窗边缘——一站正压最低仰角、另一站略高，与用户描述一致）。粗解后在 ±1 步内细扫精化到窗边。
//   若时窗内两站从不曾同时可见 → 单星无法中继此链路（infeasible）。
function coupledTypicalMoment(satrec, tx, rx, opts) {
  const stat = staticElements(satrec);
  const method = propagatorLabel(satrec);
  const txMin = Math.max(0, Number(tx.minElevDeg) || 0);
  const rxMin = Math.max(0, Number(rx.minElevDeg) || 0);
  // 无显式 t0 时锚到星历元（确定性、可复现；且 TLE 在历元附近精度最高），而非非确定性的 wall-clock now()
  const t0 = opts.t0ISO ? new Date(opts.t0ISO) : anchorDate(satrec);
  const horizonHours = Number(opts.horizonHours) > 0 ? Number(opts.horizonHours) : 24;
  // 星历点序列：扫描时窗与采样时段取交，无交集直接报「不重叠」（扫也扫不出东西，取位全是 null）
  const clip = ephemSpanClip(satrec, t0.getTime(), t0.getTime() + horizonHours * 3600 * 1000);
  if (clip.reason) return { feasible: false, reason: clip.reason };
  const spans = clip.spans || [[clip.startMs, clip.endMs]];
  // 采样步长：周期的 1/3000 与「时窗均分 2 万点」取较大（既密采近地点快段、又封顶总传播次数）。
  // 周期估不出（星历表凑不出两次升交点）时按绕地最小周期算 —— 该式对周期单调递增，取下界即取最细步长。
  const periodSec = (stat.periodMin > 0 ? stat.periodMin : MIN_ORBIT_PERIOD_MIN) * 60;
  const stepMs = Math.max(1000, Math.min(periodSec / 3000, horizonHours * 3600 / 20000) * 1000);

  // 站址 ECEF（求 range-rate 用，含地球自转），一次算好复用
  const txEcf = geodeticToEcef(tx.lonDeg, tx.latDeg, tx.altKm);
  const rxEcf = geodeticToEcef(rx.lonDeg, rx.latDeg, rx.altKm);
  const txObs = obsOf(tx), rxObs = obsOf(rx);   // 站址观测点恒定，循环外一次算好
  // —— 逐样本的「与站无关」部分：传播 + GMST + 卫星 ECEF ——
  // 同一时刻两站算的是同一个 gstime(d) 和同一个 eciToEcf(pv.position, gmst)，从前各算两遍；
  // 现在一遍算好两站共用（纯函数同入参同出参，逐位相同）。
  // opts.scanCache（Map: tms → state）：同一颗星、同一时窗下多条链路（多站对）批量求解时，
  // 采样时刻完全相同 → SGP4 传播这部分可跨站对复用（见 solveMutualWorstCaseBatch）。
  const scanCache = (opts.scanCache instanceof Map) ? opts.scanCache : null;
  const stateAt = (tms) => {
    if (scanCache) { const hit = scanCache.get(tms); if (hit !== undefined) return hit; }
    const d = new Date(tms);
    const pv = propagateAt(satrec, d);
    let st = null;
    if (pv) {
      const gmst = sat.gstime(d);
      st = { d, pv, gmst, ecf: sat.eciToEcf(pv.position, gmst) };
    }
    if (scanCache && scanCache.size < SCAN_CACHE_CAP) scanCache.set(tms, st);
    return st;
  };
  // 单刻采样：两站仰角/斜距；null 表示传播失败
  const sampleAt = (tms) => {
    const st = stateAt(tms);
    if (!st) return null;
    return { tms, d: st.d, pv: st.pv, gmst: st.gmst, ecf: st.ecf,
      u: lookAnglesFromEcf(st.ecf, txObs), v: lookAnglesFromEcf(st.ecf, rxObs) };
  };
  // 代价：两站同时可见时 = 两站仰角超出各自最低仰角之和（越小越贴近双站最低仰角）；否则 +∞（不可用）
  const costOf = (s) => {
    if (!s || !inView(s.u, txMin) || !inView(s.v, rxMin)) return Infinity;
    if (txObs.spaceEcf || rxObs.spaceEcf) return -(s.u.slantKm + s.v.slantKm);
    return (s.u.elevDeg - txMin) + (s.v.elevDeg - rxMin);
  };

  // 粗扫全时窗：取代价最小（最贴近双站最低仰角）的同一时刻 t*；同时 track 各站【全窗口峰值 |range-rate|】
  //   → 稳定可复现的最大多普勒（峰值径向速率是轨道周期性复现量，与搜索起点 t0 无关，多次计算复现）。
  let best = null, bestCost = Infinity;
  let maxRRUp = 0, maxRRDn = 0;
  let bestSpan;
  for (const span of spans) for (const tms of spanSamples(span[0], span[1], stepMs, !!clip.spans)) {
    const s = sampleAt(tms);
    const c = costOf(s);
    if (c < bestCost) { bestCost = c; best = s; bestSpan = span; }
    if (s) {
      if (inView(s.u, txMin)) { const rr = Math.abs(rangeRateKmS(s.pv, txEcf, s.d, s)); if (rr > maxRRUp) maxRRUp = rr; }
      if (inView(s.v, rxMin)) { const rr = Math.abs(rangeRateKmS(s.pv, rxEcf, s.d, s)); if (rr > maxRRDn) maxRRDn = rr; }
    }
  }
  if (!best) {
    return { feasible: false, method, reason: `搜索时窗 ${horizonHours}h 内两站无共视`, elements: stat, search: { t0ISO: t0.toISOString(), horizonHours } };
  }
  // 局部细化：粗解 ±1 步内以 stepMs/60 细扫，把 t* 精化到互视窗边（正压最低仰角那一刻）
  const [startMs, endMs] = bestSpan;
  const fine = Math.max(200, stepMs / 60);
  for (let tms = best.tms - stepMs; tms <= best.tms + stepMs; tms += fine) {
    if (tms < startMs || tms > endMs) continue;
    const s = sampleAt(tms);
    const c = costOf(s);
    if (c < bestCost) { bestCost = c; best = s; }
  }

  // 满足两站最低仰角的互视时间窗（含 t* 的那次过境）：t* 落在窗边，向两侧扩展至任一站跌破最低仰角，
  // 再二分细化边界到 ~0.5s。供几何卡展示「发/收两站同时满足最低仰角的时段范围」。
  const bothVisible = (tms) => {
    const s = sampleAt(tms);
    return !!(s && inView(s.u, txMin) && inView(s.v, rxMin));
  };
  // 二分：inMs（窗内可见）↔ outMs（窗外不可见）之间逼近跌破边界
  const refineEdge = (inMs, outMs) => {
    let lo = inMs, hi = outMs;
    for (let k = 0; k < 30 && Math.abs(hi - lo) > 500; k++) {
      const mid = (lo + hi) / 2;
      if (bothVisible(mid)) lo = mid; else hi = mid;
    }
    return lo;
  };
  let winStart = best.tms, winEnd = best.tms, winClipped = false;
  { let t = best.tms; while (t - stepMs >= startMs && bothVisible(t - stepMs)) t -= stepMs;
    if (t - stepMs >= startMs) winStart = refineEdge(t, t - stepMs);
    else if (!bothVisible(startMs)) winStart = refineEdge(t, startMs);
    else { winStart = startMs; winClipped = true; } }
  { let t = best.tms; while (t + stepMs <= endMs && bothVisible(t + stepMs)) t += stepMs;
    if (t + stepMs <= endMs) winEnd = refineEdge(t, t + stepMs);
    else if (!bothVisible(endMs)) winEnd = refineEdge(t, endMs);
    else { winEnd = endMs; winClipped = true; } }
  const mutualWindow = {
    startISO: new Date(winStart).toISOString(), endISO: new Date(winEnd).toISOString(),
    durationMin: (winEnd - winStart) / 60000, clipped: winClipped
  };

  // 某时刻的完整几何快照生成器：给定 tms → 该刻两站斜距/仰角/高度/速度/时延 + 星下点 + 覆盖几何。
  // 多普勒对所有候选统一取【全时窗峰值 |range-rate|】（轨道周期性复现量，与取哪个瞬间无关，稳定可复现）。
  // 用它既生成几何最差 t* 的默认返回，又生成互视窗多候选（供上层做“余量最差”判定）。
  const txFreq = Number(tx.freqGHz) > 0 ? Number(tx.freqGHz) : 14;
  const rxFreq = Number(rx.freqGHz) > 0 ? Number(rx.freqGHz) : 12;
  const dopUpHz = maxRRUp / C_KM_S * (txFreq * 1e9);
  const dopDnHz = maxRRDn / C_KM_S * (rxFreq * 1e9);
  const snapshotAt = (tms) => {
    const s = sampleAt(tms);
    if (!s || !inView(s.u, txMin) || !inView(s.v, rxMin)) return null;
    const sp = subPoint(satrec, s.d);
    const altKm = sp ? sp.altKm : stat.apogeeAltKm;
    const rKm = RE_KM + altKm;
    const vel = velocities(s.pv);
    const visU = visMetricsFor(rKm, txMin, stat.iDeg, stat.a);
    const visD = visMetricsFor(rKm, rxMin, stat.iDeg, stat.a);
    return {
      feasible: true, method, dopplerEstimate: false, coupled: true,
      // 该刻的星下点（经纬高）——链路预算把卫星置于此位置采样天线增益(EIRP/G·T)，
      // 使导入的卫星 EIRP/G·T 与本候选斜距/FSL/C·N 取自同一物理瞬间。
      subSat: sp ? { lonDeg: sp.lonDeg, latDeg: sp.latDeg, altKm: sp.altKm } : null,
      worst: {
        up: { ...s.u, altKm, ...visU },
        dn: { ...s.v, altKm, ...visD },
        speedInertialKmS: vel.speedInertial, speedGroundRelKmS: vel.speedGroundRel,
        maxDopplerUpHz: dopUpHz, maxDopplerDnHz: dopDnHz,
        oneWayDelayMs: (s.u.slantKm + s.v.slantKm) / C_KM_S * 1000
      },
      elements: stat,
      search: {
        t0ISO: t0.toISOString(), horizonHours, stepSec: stepMs / 1000,
        t0Source: opts.t0ISO ? 'explicit' : 'epoch',
        typicalISO: s.d.toISOString(),
        subSatLonDeg: sp ? sp.lonDeg : null, subSatLatDeg: sp ? sp.latDeg : null,
        txElevExcessDeg: s.u.elevDeg - txMin, rxElevExcessDeg: s.v.elevDeg - rxMin,
        mutualWindow
      }
    };
  };

  // 默认返回 = 几何最差 t*（按仰角几何选定；向后兼容：几何卡 / 再生式 / refreshGrdFill 仍读它）。
  const result = snapshotAt(best.tms);
  if (!result) {
    return { feasible: false, method, reason: '典型时刻几何解算失败', elements: stat, search: { t0ISO: t0.toISOString(), horizonHours } };
  }

  // ★ 候选几何集 result.candidates：几何最差 t* 只按“仰角和最小”选一个窗口边缘，但弯管链路总 C/N =
  //   1/(1/CN_up+1/CN_down) 被【弱侧】主导，真正最差取决于“哪个站是瓶颈”，而非纯几何。故在互视窗
  //   【两端 + 内部等分点 + 几何 t*】各生成一份完整几何，交由上层逐候选跑真实链路预算、按当前计算方式
  //   取“余量最差”者（见 NgsoLinkBudgetApp.compute）。两端捕捉两种“瓶颈站压最低仰角”边缘工况；
  //   晴空/FSL 主导时最差必在边缘（凸性），内部点是对降雨等非凸衰减的稳健兜底。
  const candInstants = [];
  const addInstant = (tms) => {
    if (!(tms >= winStart - 1 && tms <= winEnd + 1)) return;
    if (candInstants.some((t) => Math.abs(t - tms) < 500)) return;
    candInstants.push(tms);
  };
  addInstant(winStart); addInstant(winEnd); addInstant(best.tms);
  for (let i = 1; i <= CAND_INTERIOR; i++) addInstant(winStart + (winEnd - winStart) * i / (CAND_INTERIOR + 1));
  candInstants.sort((a, b) => a - b);
  const candidates = candInstants.map(snapshotAt).filter(Boolean);
  result.candidates = candidates.length ? candidates : [snapshotAt(best.tms)].filter(Boolean);
  return result;
}

// ============================================================================
// 8. 主入口：按轨道类型 / 偏心率分派
// ============================================================================
// opts = { orbit, tx:{lonDeg,latDeg,altKm,minElevDeg,freqGHz}, rx:{...}, t0ISO?, horizonHours? }
function solveMutualWorstCase(opts) {
  opts = opts || {};
  const o = opts.orbit || {};
  const tx = opts.tx || {}, rx = opts.rx || {};

  // 轨道未解析（天线树 linked 星离线查不到 / 缺根数）——原样上报选星时给出的原因，不兜底
  if (o.type === 'unresolved') return { feasible: false, reason: o.reason || '所选卫星轨道未能解析，无法确定其几何' };

  // 静止/快照星
  if (o.type === 'snapshot') return solveStaticGeometry(opts);

  // 手动虚拟圆轨道（仅高度+倾角）
  if (o.type === 'circular') {
    const altKm = Math.max(0, Number(o.altKm) || 0), inclDeg = Number(o.inclDeg) || 0;
    return closedFormWorst(altKm, inclDeg, tx, rx, virtualElements(altKm, inclDeg), opts);
  }

  // 选星（elements / omm）：建 satrec → 单一典型时刻耦合扫描（SGP4/SDP4 由周期自动选）
  let satrec;
  try { satrec = buildSatrec(o); }
  catch (e) { return { feasible: false, reason: '轨道根数无效：' + e.message }; }
  if (satrec.error && satrec.error !== 0) {
    return { feasible: false, reason: 'SGP4 初始化失败（error=' + satrec.error + '）' };
  }
  // 选星（真实星历，含近圆）一律走「单一典型时刻」耦合扫描：同一物理瞬间 t*、两站仰角尽量贴近各自最低仰角。
  // 近圆真实星不再走历元无关闭式（那是两站各自最低仰角、非同一瞬间）——用户口径为单一共同时刻。
  // 未显式传 scanCache（即非批量入口）时挂上会话缓存：连续同星同时窗的请求共享粗扫采样。
  if (!(opts.scanCache instanceof Map)) {
    const key = JSON.stringify([o, opts.t0ISO || null, opts.horizonHours || null, orbitPos.overlayVersion()]);   // 叠加星历变了 = 同一 spec 取位已变，旧样本作废
    opts = Object.assign({}, opts, { scanCache: scanSessionCache(key) });
  }
  return coupledTypicalMoment(satrec, tx, rx, opts);
}

// ——— 批量：同一颗星 + 同一时窗下的多条链路（多站对）———
// 链路预算一次「计算」是整表逐行求几何，各行的星、t0、时窗长都一样，只有站对不同。而粗扫里最贵的
// 那部分（SGP4 传播 + GMST + 卫星 ECEF，占 CPU 采样约四成）只与时刻有关、与站无关 —— 逐行各扫一遍
// 等于把同一批 4.7 万次传播重复 N 遍。故本入口让同批各站对共享一份采样缓存：传播只做一遍，
// 各站对仍各自做自己的 lookAngles / 代价比较 / 细化 / 候选集。
//
// ★ 逐位等价：缓存的是纯函数（同 satrec 同时刻 → 同结果）的返回值，各站对拿到的数与自己单独算完全相同；
//   本函数返回的数组与「逐个调用 solveMutualWorstCase」逐位一致，仅少算重复的中间量。
// opts = { orbit, pairs:[{tx,rx}], t0ISO?, horizonHours? }
function solveMutualWorstCaseBatch(opts) {
  opts = opts || {};
  const pairs = Array.isArray(opts.pairs) ? opts.pairs : [];
  if (!pairs.length) return [];
  // 只有「选星（真实星历）」分支才走共享粗扫；快照/圆轨道是闭式，无扫描可共享（照常逐对算）。
  const o = opts.orbit || {};
  const shared = (o.type !== 'unresolved' && o.type !== 'snapshot' && o.type !== 'circular') ? new Map() : null;
  const base = Object.assign({}, opts);
  delete base.pairs;
  return pairs.map((p) => {
    const one = Object.assign({}, base, { tx: (p && p.tx) || {}, rx: (p && p.rx) || {} });
    if (shared) one.scanCache = shared;
    try { return solveMutualWorstCase(one); }
    catch (e) { return { feasible: false, reason: '几何解算失败：' + (e && e.message ? e.message : String(e)) }; }
  });
}

// ============================================================================
// 9. 单站访问窗口（Access）——时窗内满足最低仰角及以上的【全部】过境时间窗
// ============================================================================
// 「满足最低仰角及以上」交给唯一访问引擎（access/accessCore：仰角极值夹逼 + 自适应步长，可见性「时段过境」同一份）：
// AOS / LOS 精确到 1 ms、峰值到 0.1 s，过境长短不影响能否检出（最短可检出 0.2 s）。2026-10-17 前是 findWindows
// 固定粗扫 min(P/200, 60 s) —— 完整落在两个粗扫格之间的短过境会整段丢失。
// 选星（真实星历 omm/elements/tle）→ 逐个真实过境；手动圆轨道（circular）→ 合成虚拟 OMM 传播，
// 得示意过境（节律/时长真实，绝对时刻因 RAAN/MA/历元取默认而仅供示意，representative=true）；
// 静止/快照星（snapshot）→ 可见则整时窗为一个常驻窗口。
// opts = { orbit, station:{lonDeg,latDeg,altKm,minElevDeg,freqGHz}, t0ISO?, horizonHours? }
// Visibility for an elevated endpoint is limited by the atmospheric limb.
// Work in the same Earth-fixed frame as the geometry used in the budget.
function spaceAccessWindows(spec, origin) {
  const { stateAt, periodMin, spans, t0, t1 } = spec;
  const ranges = spans || [[t0, t1]];
  const state = {};
  const sample = (ms, s, arc) => {
    if (!stateAt(ms, state, arc)) return false;
    s.g[0] = segmentRadiusSquared(origin, state, ATM_TOP_KM) - 1 + 1e-12;
    s.gd[0] = NaN;
    s.sf[0] = 0;
    return true;
  };
  // Clearance defines visibility, but its maximum is not necessarily peak elevation.
  const visible = ranges.flatMap(([start, end, arc]) =>
    access.scanWindows((ms, s) => sample(ms, s, arc), start, end, { stepMinMs: access.baseStepMs(periodMin) }).windows
      .map(w => [w.start, w.end, arc]));
  const acc = access.elevWindows({ ...spec, spans: visible, thrDeg: -90 });
  for (const w of acc.windows) {
    w.truncStart = ranges.some(([a]) => a === w.startMs);
    w.truncEnd = ranges.some(([, b]) => b === w.endMs);
  }
  return acc;
}

function solveAccessWindows(opts) {
  opts = opts || {};
  const o = opts.orbit || {};
  const st = opts.station || {};
  const minEl = Math.max(0, Number(st.minElevDeg) || 0);
  const station = { lonDeg: Number(st.lonDeg) || 0, latDeg: Number(st.latDeg) || 0, altKm: Number(st.altKm) || 0 };
  const observer = obsOf(station);
  const horizonHours = Number(opts.horizonHours) > 0 ? Number(opts.horizonHours) : 24;

  if (o.type === 'unresolved') return { feasible: false, reason: o.reason || '所选卫星轨道未能解析，无法确定其几何', windows: [] };

  // 快照/静止星：仰角恒定 → 可见则整时窗为一个常驻窗口
  if (o.type === 'snapshot') {
    const satEcef = geodeticToEcef(Number(o.lonDeg) || 0, Number(o.latDeg) || 0, Math.max(0, Number(o.altKm) || 0));
    const la = sat.ecfToLookAngles(observer, satEcef);
    const el = la.elevation * RAD;
    const t0 = opts.t0ISO ? new Date(opts.t0ISO) : new Date();
    if (observer.spaceEcf) {
      const reason = spacePathError(spaceSegment(observer.spaceEcf, satEcef));
      if (reason) return { feasible: false, method: '静态几何', reason, windows: [] };
    } else if (el < minEl - 1e-6) return { feasible: false, method: '静态几何', reason: `星下点(${Number(o.lonDeg).toFixed(1)}°E) 对该站仰角 ${el.toFixed(1)}° < 最低 ${minEl}°`, windows: [] };
    return {
      feasible: true, method: '静态几何', persistent: true,
      windows: [{ startISO: t0.toISOString(), endISO: new Date(t0.getTime() + horizonHours * 3600000).toISOString(), durationMin: horizonHours * 60, peakElevDeg: el, peakISO: t0.toISOString(), peakSlantKm: la.rangeSat, maxSlantKm: la.rangeSat, clipped: true }],
      totalWindows: 1, totalDurationMin: horizonHours * 60,
      search: { t0ISO: t0.toISOString(), horizonHours, minElevDeg: minEl }
    };
  }

  // 建 satrec：circular 合成虚拟 OMM；elements/omm/tle 直接建
  let satrec, method, representative = false;
  if (o.type === 'circular') {
    const altKm = Math.max(0, Number(o.altKm) || 0), inclDeg = Number(o.inclDeg) || 0;
    if (!(altKm > 0)) return { feasible: false, method: '闭式球面', reason: '轨道高度无效（需 > 0 km）', windows: [] };
    const a = RE_KM + altKm;
    const meanMotion = 86400 * Math.sqrt(MU / (a * a * a)) / (2 * Math.PI);
    try { satrec = buildSatrec({ type: 'omm', meanMotion, ecc: 0, incl: inclDeg, raan: 0, argp: 0, ma: 0, epoch: opts.t0ISO || new Date().toISOString() }); }
    catch (e) { return { feasible: false, reason: '虚拟圆轨道构建失败：' + e.message, windows: [] }; }
    method = '闭式球面'; representative = true;
  } else {
    try { satrec = buildSatrec(o); } catch (e) { return { feasible: false, reason: '轨道根数无效：' + e.message, windows: [] }; }
    if (satrec.error && satrec.error !== 0) return { feasible: false, reason: 'SGP4 初始化失败（error=' + satrec.error + '）', windows: [] };
    method = propagatorLabel(satrec);
  }

  const stat = staticElements(satrec);
  const t0 = opts.t0ISO ? new Date(opts.t0ISO) : anchorDate(satrec);
  const searchStart = t0.getTime(), searchEnd = searchStart + horizonHours * 3600000;
  const accessOverlays = orbitPos.overlaysOf(satrec);
  const spans = access.accessSpans(satrec, accessOverlays, searchStart, searchEnd, true);
  const clip = spans ? { startMs: searchStart, endMs: searchEnd } : ephemSpanClip(satrec, searchStart, searchEnd);
  if (clip.reason) return { feasible: false, method, reason: clip.reason, windows: [] };
  if (spans && !spans.length) return { feasible: false, method, reason: '星历有效弧段与分析时段不重叠', windows: [] };
  // 卫星地固系状态（km、km/s）：取位走平台权威入口 orbitPos（SGP4 / 星历点序列 / 叠加星历）
  const stateAt = (tMs, s, arc) => {
    const pv = arc ? orbitPos.positionAtSource(arc.source, Math.max(tMs, arc.firstMs)) : propagateAt(satrec, tMs);
    if (!pv || !pv.position) return false;
    access.temeToEcef(pv.position, pv.velocity, sat.gstime(tMs / 86400000 + 2440587.5), s);
    return true;
  };
  // 仰角变化率上界用的卫星速度上界：本体与叠加星历取大
  let vSat = access.satSpeedBound(satrec);
  const ovl = accessOverlays;
  if (ovl) for (const tab of ovl) vSat = Math.max(vSat, access.satSpeedBound(tab));
  // 周期估不出（星历表凑不出两次升交点）时按绕地最小周期算 —— 粗步 Δ 对周期单调增，取下界即最细
  const spec = {
    stateAt, obs: [access.observerOf(station.latDeg, station.lonDeg, station.altKm)], thrDeg: minEl,
    t0: clip.startMs, t1: clip.endMs, periodMin: stat.periodMin > 0 ? stat.periodMin : MIN_ORBIT_PERIOD_MIN, vSat, spans
  };
  const acc = observer.spaceEcf ? spaceAccessWindows(spec, observer.spaceEcf) : access.elevWindows(spec);
  const windows = acc.windows.map((w) => {
    const peakLa = lookAngles(satrec, station, new Date(w.peakMs));
    const startLa = lookAngles(satrec, station, new Date(w.startMs));
    const endLa = lookAngles(satrec, station, new Date(w.endMs));
    const edgeSlant = Math.max(startLa ? startLa.slantKm : 0, endLa ? endLa.slantKm : 0);
    return {
      startISO: new Date(w.startMs).toISOString(),
      endISO: new Date(w.endMs).toISOString(),
      durationMin: (w.endMs - w.startMs) / 60000,
      peakElevDeg: peakLa ? peakLa.elevDeg : w.peakEl,
      peakISO: new Date(w.peakMs).toISOString(),
      peakSlantKm: peakLa ? peakLa.slantKm : null,
      maxSlantKm: edgeSlant || null,
      clipped: !!(w.truncStart || w.truncEnd)
    };
  });
  const totalDurationMin = windows.reduce((s, w) => s + w.durationMin, 0);
  return {
    feasible: windows.length > 0, method, representative,
    reason: windows.length ? '' : observer.spaceEcf ? '搜索时窗内无空间互视链路' : `搜索时窗 ${horizonHours}h 内该站对卫星始终低于最低仰角 ${minEl}°（|纬度| 可能超出轨道覆盖带，或需增大搜索时窗）`,
    windows, totalWindows: windows.length, totalDurationMin,
    elements: stat,
    search: { t0ISO: t0.toISOString(), horizonHours, minElevDeg: minEl, representative }
  };
}

// ============================================================================
// 10. 星间链路(ISL)两星几何：双 SGP4 传播 → ECEF，地球临边遮挡 + 最差星间距离 + 互视窗口
// ============================================================================
// 严谨口径：两星位置全在 ECEF（地心）系算——星间距离/遮挡/掠地高度与惯性系严格等价（刚性旋转保距），
// 距离变化率用中心差分（帧无关）。可见性 = LOS 线段最近地心距 ≥ RE + 大气余量（微波须清过大气）。
// 最差工况 = 互视样本中【最大星间距离】（最大 FSL → 最差 C/N）。系统可用度 = 互视样本占比。
// 手动圆轨道相位缺省 = 0：两同参数星退化为重合（星间距离≈0），明确报因，引导选真实卫星。
// opts = { orbitA(发射), orbitB(接收), t0ISO?, horizonHours?, freqGHz?(多普勒), atmMarginKm? }

// 某端点在 date 的 ECEF 位置（km）。node: { kind:'sat', satrec } | { kind:'snapshot', ecef(时不变) }
function _islPosEcefAt(node, date) {
  if (node.kind === 'snapshot') return node.ecef;
  const pv = propagateAt(node.satrec, date);
  if (!pv) return null;
  const ecf = sat.eciToEcf(pv.position, sat.gstime(date));
  return { x: ecf.x, y: ecf.y, z: ecf.z };
}

// LOS 段几何（ECEF，km）：星间距离 + 线段对地心最近距离。遮挡 ⇔ 最近点落在两星之间(0<t<1)且离地心 < R_block。
function _islLos(pA, pB, blockRadiusKm) {
  const dx = pB.x - pA.x, dy = pB.y - pA.y, dz = pB.z - pA.z;
  const seg2 = dx * dx + dy * dy + dz * dz;
  const rangeKm = Math.sqrt(seg2);
  const t = seg2 > 0 ? -(pA.x * dx + pA.y * dy + pA.z * dz) / seg2 : -1;
  let minCenterKm;
  if (t > 0 && t < 1) {
    const cx = pA.x + t * dx, cy = pA.y + t * dy, cz = pA.z + t * dz;
    minCenterKm = Math.sqrt(cx * cx + cy * cy + cz * cz);   // 垂足离地心
  } else {
    minCenterKm = Math.min(Math.hypot(pA.x, pA.y, pA.z), Math.hypot(pB.x, pB.y, pB.z)); // 垂足在段外 → 取端点（卫星本身，远高于地面）
  }
  return { rangeKm, minCenterKm, visible: minCenterKm >= blockRadiusKm };
}

// 建 ISL 端点：satrec（elements/omm/tle/circular 合成）或 snapshot（固定 ECEF）。失败带 reason。
// t0ISO：本次扫描起点。虚拟圆轨道不带历元时以它为历元（起点处相位 = 给定的 Ω / M）——不取墙钟：起点是时间轴时刻，
//   墙钟历元会让暂停的时间轴上两次「计算」相隔几分钟就给出不同的星间距离 / 可用度（全软件一条时间线）
function _islNode(orbit, t0ISO) {
  const o = orbit || {};
  if (o.type === 'unresolved') return { reason: o.reason || '所选卫星轨道未能解析，无法确定其几何' };
  if (o.type === 'snapshot') {
    const lonDeg = Number(o.lonDeg) || 0, latDeg = Number(o.latDeg) || 0, altKm = Math.max(0, Number(o.altKm) || 0);
    const ecef = geodeticToEcef(lonDeg, latDeg, altKm);
    // sub：该端点的星下点（时不变）。快照星本就以经纬高给定，原样留着供链路视图定位。
    return { node: { kind: 'snapshot', ecef, sub: { lonDeg, latDeg, altKm } }, method: '静态几何', representative: false, elements: null };
  }
  if (o.type === 'circular') {
    const altKm = Math.max(0, Number(o.altKm) || 0), inclDeg = Number(o.inclDeg) || 0;
    if (!(altKm > 0)) return { reason: '轨道高度无效（需 > 0 km）' };
    const a = RE_KM + altKm;
    const meanMotion = 86400 * Math.sqrt(MU / (a * a * a)) / (2 * Math.PI);
    let satrec;
    try { satrec = buildSatrec({ type: 'omm', meanMotion, ecc: 0, incl: inclDeg, raan: Number(o.raanDeg) || 0, argp: 0, ma: Number(o.maDeg) || 0, epoch: o.epoch || t0ISO || new Date().toISOString() }); }
    catch (e) { return { reason: '虚拟圆轨道构建失败：' + e.message }; }
    return { node: { kind: 'sat', satrec }, method: '闭式球面', representative: true, elements: staticElements(satrec) };
  }
  let satrec;
  try { satrec = buildSatrec(o); } catch (e) { return { reason: '轨道根数无效：' + e.message }; }
  if (satrec.error && satrec.error !== 0) return { reason: 'SGP4 初始化失败（error=' + satrec.error + '）' };
  return { node: { kind: 'sat', satrec }, method: propagatorLabel(satrec), representative: false, elements: staticElements(satrec) };
}

// 星间两条路的传播体（_islNode 把星历表也装进 node.kind='sat'）
const _islRecOf = (nd) => (nd && nd.node && nd.node.kind === 'sat' && nd.node.satrec) ? nd.node.satrec : null;
// 无显式 t0 时的搜索起点。
// ★ 一律走 anchorDate：星历表没有 jdsatepoch，直接读得到 new Date(NaN)，而 Invalid Date 是【对象】，
//   原来那条 `epochOf(A) || epochOf(B) || new Date()` 兜底链拦不住它 —— 最后在 t0.toISOString() 上抛。
// 任一端是星历表 → 锚「各表采样起点的较晚者」：在它之前必有一端无数据，从更早处起扫只会扫出一片 null。
function _islDefaultT0(A, B) {
  const starts = [A, B].map(_islRecOf).filter((r) => r && r.__ephem).map((r) => r.t0);
  if (starts.length) return new Date(Math.max.apply(null, starts));
  for (const nd of [A, B]) {
    const r = _islRecOf(nd);
    if (!r) continue;
    const d = anchorDate(r);
    if (isFinite(d.getTime())) return d;
  }
  return new Date();
}
// 两端的星历采样时段与分析时窗取交（站-星路 ephemSpanClip 的双端版）：satrec / 快照星无时段限制，
// 原样透过；两端都是表时结果是两段的交集。无交集 → 与站-星路同款「不重叠」诊断，不许落到「从不互视」
// （那是把「表里没有这段时间」说成了物理结论）。两端各自先与【原始时窗】相交，故诊断句里的「分析时段」
// 始终是用户请求的那一段，不会被另一端先收窄过。
function _islSpanClip(A, B, startMs, endMs, tagA, tagB) {
  const recA = _islRecOf(A), recB = _islRecOf(B);
  const cA = ephemSpanClip(recA, startMs, endMs);
  if (cA.reason) return { reason: (tagA || '') + cA.reason };
  const cB = ephemSpanClip(recB, startMs, endMs);
  if (cB.reason) return { reason: (tagB || '') + cB.reason };
  const s2 = Math.max(cA.startMs, cB.startMs), e2 = Math.min(cA.endMs, cB.endMs);
  if (!(e2 > s2)) {
    return { reason: (recA && recA.__ephem && recB && recB.__ephem)
      ? '两星星历时段 ' + fmtUtcMin(recA.t0) + ' → ' + fmtUtcMin(recA.t1) + ' 与 ' +
        fmtUtcMin(recB.t0) + ' → ' + fmtUtcMin(recB.t1) + ' 不重叠'
      : '星历时段与分析时段不重叠' };
  }
  if (!cA.spans && !cB.spans) return { startMs: s2, endMs: e2, ranges: [[s2 / 1000, e2 / 1000]] };
  // 扫描两端有效段的交集；仅外包时段相交，不能说明存在可供双方取位的时刻。
  const left = cA.spans || [[startMs, endMs]], right = cB.spans || [[startMs, endMs]];
  const ranges = [];
  for (let i = 0, j = 0; i < left.length && j < right.length;) {
    const a = Math.max(left[i][0], right[j][0]), b = Math.min(left[i][1], right[j][1]);
    if (b > a) ranges.push([a / 1000, b / 1000]);
    if (left[i][1] <= right[j][1]) i++; else j++;
  }
  if (!ranges.length) return { reason: '两星星历有效时段不重叠' };
  return { startMs: s2, endMs: e2, ranges, limited: true };
}
// 端点周期（min）：星历表估不出周期时用绕地最小周期当下界（步长公式对周期单调递增，取下界即取最细
// 步长）；快照星（elements 为 null，位置时不变）沿用 1440，步长不变。
function _islPerMin(nd) {
  const el = nd && nd.elements;
  if (!el) return 1440;
  return el.periodMin > 0 ? el.periodMin : MIN_ORBIT_PERIOD_MIN;
}

// 已知星历缺口时，成段求交并按真实时长累计；距离曲线和最差工况使用同一时间口径。
function islWindows(ranges, stepSec, sampleAt, blockRadiusKm, maxRangeKm) {
  const fVis = (ts) => {
    const s = sampleAt(ts);
    if (!s) return NaN;
    const clear = s.minCenterKm - blockRadiusKm;
    return maxRangeKm ? Math.min(clear, maxRangeKm - s.rangeKm) : clear;
  };
  return ranges.flatMap(([from, to]) => findWindows(fVis, from, to, { coarseStep: stepSec, tol: 1, findPeak: false }));
}

function solveIslWorstCase(opts) {
  opts = opts || {};
  const A = _islNode(opts.orbitA, opts.t0ISO), B = _islNode(opts.orbitB, opts.t0ISO);
  if (A.reason) return { feasible: false, reason: '发射卫星：' + A.reason };
  if (B.reason) return { feasible: false, reason: '接收卫星：' + B.reason };
  const horizonHours = Number(opts.horizonHours) > 0 ? Number(opts.horizonHours) : 24;
  const atmMarginKm = Number(opts.atmMarginKm) >= 0 ? Number(opts.atmMarginKm) : 100;
  const blockRadiusKm = RE_KM + atmMarginKm;
  const freqGHz = Number(opts.freqGHz) > 0 ? Number(opts.freqGHz) : 23;
  // 最大工作距离（km，>0 才生效）：把「几何上互视」收窄成「工程上会用这条链路」。
  // 不设它时最差工况必然落在擦着地球临边的那一瞬（掠地高度≈大气余量）——那是几何可达的极限，
  // 真系统在到那之前早就切换链路了，拿它做预算既过保守、可用度也被那段没人用的窗口撑着。
  // 设了它之后：最差 = 满足「互视 且 距离 ≤ 上限」的样本里距离最大者；可用度/访问窗口按同一条件重算。
  const maxRangeKm = Number(opts.maxRangeKm) > 0 ? Number(opts.maxRangeKm) : 0;
  const representative = A.representative || B.representative;
  const method = representative ? '闭式球面·示意' : (A.method + '↔' + B.method);

  const t0 = opts.t0ISO ? new Date(opts.t0ISO) : _islDefaultT0(A, B);
  if (!isFinite(t0.getTime())) {
    return { feasible: false, method, representative, reason: '起始时刻无效',
      visibility: { visibleFrac: 0, visibleMinutes: 0, windowMinutes: horizonHours * 60 } };
  }
  const perMin = Math.min(_islPerMin(A), _islPerMin(B));
  const stepSec = Math.max(2, Math.min((perMin * 60) / 200, 30));
  // 星历点序列：扫描时窗与两星的采样时段取交，无交集直接报「不重叠」（扫也扫不出东西，取位全是 null）。
  // 先算 stepSec 再 clip，是为了让这条不可行返回的 search 形状与下面 !worst 分支完全一致。
  const reqStartMs = t0.getTime(), reqEndMs = reqStartMs + horizonHours * 3600000;
  const clip = _islSpanClip(A, B, reqStartMs, reqEndMs, '发射卫星：', '接收卫星：');
  if (clip.reason) {
    return {
      feasible: false, method, representative, reason: clip.reason,
      visibility: { visibleFrac: 0, visibleMinutes: 0, windowMinutes: horizonHours * 60 },
      search: { t0ISO: t0.toISOString(), horizonHours, stepSec, atmMarginKm, blockRadiusKm, freqGHz, maxRangeKm }
    };
  }
  const spanClipped = clip.startMs !== reqStartMs || clip.endMs !== reqEndMs;
  const startS = clip.startMs / 1000, endS = clip.endMs / 1000;

  // visible = 「可用」：LOS 清过遮挡球，且（给了上限时）距离不超过最大工作距离。
  // geoVisible 保留纯几何互视，供「超出工作距离」与「压根不互视」两种不可行如实分辨。
  const sampleAt = (ts) => {
    const d = new Date(ts * 1000);
    const pA = _islPosEcefAt(A.node, d), pB = _islPosEcefAt(B.node, d);
    if (!pA || !pB) return null;
    const los = _islLos(pA, pB, blockRadiusKm);
    const geoVisible = los.visible;
    return { pA, pB, ...los, geoVisible, visible: geoVisible && (!maxRangeKm || los.rangeKm <= maxRangeKm) };
  };

  // 扫描：互视样本取【最大 range】为最差 FSL；同时 track 全窗口峰值径向速率（相邻可见样本有限差分）
  //   → 稳定可复现的最大多普勒。峰值径向速率是轨道周期性复现量，与搜索起点 t0 无关，多次计算复现。
  let worst = null, minR = Infinity, nVis = 0, nTot = 0, nGeoVis = 0, minGeoRange = Infinity;
  let maxAbsRR = 0, rrAtPeak = 0, prevVis = null;
  for (const [from, to] of clip.ranges) for (const ts of spanSamples(from, to, stepSec, clip.limited)) {
    if (ts === from) prevVis = null;
    const s = sampleAt(ts);
    if (!s) { prevVis = null; continue; }
    nTot++;
    if (s.geoVisible) { nGeoVis++; if (s.rangeKm < minGeoRange) minGeoRange = s.rangeKm; }
    if (!s.visible) { prevVis = null; continue; }
    nVis++;
    if (s.rangeKm < minR) minR = s.rangeKm;
    if (!worst || s.rangeKm > worst.s.rangeKm) worst = { s, ts };   // ← 修复：原误写 worst.rangeKm(undefined) 致锁定首个可见样本
    if (prevVis) {
      const dt = ts - prevVis.ts;                                    // 仅相邻可见样本（跨可见性间隙时 prevVis 置空）
      if (dt > 0) { const rr = (s.rangeKm - prevVis.rangeKm) / dt; if (Math.abs(rr) > maxAbsRR) { maxAbsRR = Math.abs(rr); rrAtPeak = rr; } }
    }
    prevVis = { ts, rangeKm: s.rangeKm };
  }
  // 时窗被星历时段收窄时，可用度的分母按【实际分析时段】算 —— 否则 nVis/nTot 是收窄段内的比例，
  // 乘上未收窄的 horizon 就是两个分母混用（实测「请求 24h、表只有 6h」会报出整整一天可见）。
  // 未收窄时表达式逐位等于原值。
  const windowMinutes = spanClipped ? (endS - startS) / 60 : horizonHours * 60;

  if (!worst) {
    // 两种不可行分开报：压根不互视 vs 互视但始终超出最大工作距离（后者告诉用户最近能到多少）
    const reason = (maxRangeKm && nGeoVis > 0)
      ? `搜索时窗 ${horizonHours}h 内两星虽互视，但星间距离始终超过最大工作距离 ${maxRangeKm}km（窗口内最近 ${minGeoRange.toFixed(0)}km）`
      : `搜索时窗 ${horizonHours}h 内两星从不互视（LOS 始终被地球遮挡；可增大搜索时窗、调整轨道或减小大气余量 ${atmMarginKm}km）`;
    return {
      feasible: false, method, representative, reason,
      visibility: { visibleFrac: 0, visibleMinutes: 0, windowMinutes },
      search: { t0ISO: t0.toISOString(), horizonHours, stepSec, atmMarginKm, blockRadiusKm, freqGHz, maxRangeKm }
    };
  }
  // 分段采样不再等权。可见时长按有效段内的窗口累计，空档仍计入分析时段。
  const raw = islWindows(clip.ranges, stepSec, sampleAt, blockRadiusKm, maxRangeKm);
  const totalVisibleMin = raw.reduce((minutes, w) => minutes + (w.end - w.start) / 60, 0);
  const visibleFrac = clip.limited ? Math.min(1, totalVisibleMin / windowMinutes) : nVis / nTot;
  if (worst.s.rangeKm < 1) {
    return {
      feasible: false, method: '闭式球面·示意', representative: true,
      reason: '两星几何重合（星间距离≈0）：手动圆轨道相位缺省相同。',
      visibility: { visibleFrac, visibleMinutes: visibleFrac * windowMinutes, windowMinutes },
      search: { t0ISO: t0.toISOString(), horizonHours, stepSec, atmMarginKm, blockRadiusKm, freqGHz }
    };
  }

  // 地心夹角/两星高度/掠地高度/时延取自【最大 range】刻；距离变化率/多普勒取【全窗口峰值径向速率】——
  // 最大 range 处恰是径向距离驻点(dρ/dt≈0)，不能在该刻取多普勒（会近零且随采样漂移）；峰值径向速率稳定可复现。
  const W = worst.s;
  const rangeRateKmS = rrAtPeak;                              // 窗口内峰值径向速率(km/s，带符号)
  const maxDopplerHz = maxAbsRR / C_KM_S * (freqGHz * 1e9);   // 峰值多普勒(Hz)
  const rA = Math.hypot(W.pA.x, W.pA.y, W.pA.z), rB = Math.hypot(W.pB.x, W.pB.y, W.pB.z);
  const cosC = Math.max(-1, Math.min(1, (W.pA.x * W.pB.x + W.pA.y * W.pB.y + W.pA.z * W.pB.z) / (rA * rB)));
  // 各星速度（worst 刻）：惯性系 + 相对地面（Earth-relative），复用 velocities(pv)；snapshot 无 satrec → null
  const worstDate = new Date(worst.ts * 1000);
  const _spd = (nd) => {
    if (!(nd.node.kind === 'sat' && nd.node.satrec)) return { speedInertial: null, speedGroundRel: null };
    const pv = propagateAt(nd.node.satrec, worstDate);
    return pv ? velocities(pv) : { speedInertial: null, speedGroundRel: null };
  };
  const spdA = _spd(A), spdB = _spd(B);
  // 最差刻两星的星下点（经纬高）——链路视图把两星摆到这里，与本行 range/掠地高度同一瞬间。
  const _sub = (nd) => {
    if (nd.node.kind === 'snapshot') return nd.node.sub || null;
    const sp = subPoint(nd.node.satrec, worstDate);
    return sp ? { lonDeg: sp.lonDeg, latDeg: sp.latDeg, altKm: sp.altKm } : null;
  };
  const worstMetrics = {
    rangeKm: W.rangeKm, minRangeKm: (minR === Infinity ? null : minR),
    txAltKm: rA - RE_KM, rxAltKm: rB - RE_KM,
    txSub: _sub(A), rxSub: _sub(B),
    txSpeedKmS: spdA.speedInertial, rxSpeedKmS: spdB.speedInertial,
    txGroundSpeedKmS: spdA.speedGroundRel, rxGroundSpeedKmS: spdB.speedGroundRel,
    grazAltKm: W.minCenterKm - RE_KM,
    centralAngleDeg: Math.acos(cosC) * RAD,
    rangeRateKmS, maxDopplerHz,
    oneWayDelayMs: W.rangeKm / C_KM_S * 1000,
    worstISO: worstDate.toISOString()
  };

  // 可用窗口：f(t) = min(最近点离地心 − R_block, 最大工作距离 − 星间距离)，>0 即可用。
  // 两个条件取小，任一不满足就变号——窗口边界因此既可能是「刚出遮挡」也可能是「刚进工作距离」。
  const windows = raw.map((w) => {
    let wMax = 0;
    for (const ts of spanSamples(w.start, w.end, stepSec, clip.limited)) {
      const s = sampleAt(ts);
      if (s && s.visible && s.rangeKm > wMax) wMax = s.rangeKm;
    }
    return {
      startISO: new Date(w.start * 1000).toISOString(), endISO: new Date(w.end * 1000).toISOString(),
      durationMin: (w.end - w.start) / 60, maxRangeKm: wMax || null,
      clipped: (w.start <= startS + 1e-3) || (w.end >= endS - 1e-3)
    };
  });

  return {
    feasible: true, method, representative,
    worst: worstMetrics,
    visibility: { visibleFrac, visibleMinutes: visibleFrac * windowMinutes, windowMinutes, totalWindows: windows.length, totalVisibleMin, windows, persistent: windows.length === 1 && windows[0].clipped && visibleFrac > 0.999 },
    elements: { tx: A.elements, rx: B.elements },
    search: { t0ISO: t0.toISOString(), horizonHours, stepSec, atmMarginKm, blockRadiusKm, freqGHz, maxRangeKm, t0Source: opts.t0ISO ? 'explicit' : 'epoch', representative }
  };
}

// ============================================================================
// 10b. 星间距离时间序列：两星在一段时窗内的星间距离曲线（供「星间链路距离」工具的时间轴）
// ============================================================================
// 与 solveIslWorstCase 同一套几何（双 SGP4 → ECEF → LOS 段），差别只在出参形态：那个函数把整段
// 时窗折成一个最差工况标量，这个函数把每一拍原样交出来，让用户自己在时间轴上挑一个时刻的距离。
// 手动几何下星间距离是用户给的一个数，这条曲线就是他挑那个数的依据（挑最大＝最差工况、挑某一刻＝
// 那一刻的真实几何），软件不替他决定挑哪个。
// 样本数按 maxSamples 封顶（IPC 一次传完，曲线画得动）：步长取 max(轨道周期/200 与 2s 的下界, 时窗/上限)。
// opts = { orbitA(发射), orbitB(接收), t0ISO?, horizonHours?, atmMarginKm?, maxSamples? }
function sampleIslRangeSeries(opts) {
  opts = opts || {};
  const A = _islNode(opts.orbitA, opts.t0ISO), B = _islNode(opts.orbitB, opts.t0ISO);
  if (A.reason) return { ok: false, reason: '卫星一：' + A.reason };
  if (B.reason) return { ok: false, reason: '卫星二：' + B.reason };
  const horizonHours = Number(opts.horizonHours) > 0 ? Number(opts.horizonHours) : 6;
  const atmMarginKm = Number(opts.atmMarginKm) >= 0 ? Number(opts.atmMarginKm) : 100;
  const blockRadiusKm = RE_KM + atmMarginKm;
  const maxSamples = Math.max(60, Math.min(Number(opts.maxSamples) > 0 ? Number(opts.maxSamples) : 720, 4000));
  const representative = A.representative || B.representative;
  const method = representative ? '闭式球面·示意' : (A.method + '↔' + B.method);

  const t0 = opts.t0ISO ? new Date(opts.t0ISO) : _islDefaultT0(A, B);
  if (!isFinite(t0.getTime())) return { ok: false, reason: '起始时刻无效' };
  // 星历点序列：时窗与两星采样时段取交，无交集报「不重叠」（不能落到「取不到任何样本」那句）
  const clip = _islSpanClip(A, B, t0.getTime(), t0.getTime() + horizonHours * 3600000, '卫星一：', '卫星二：');
  if (clip.reason) return { ok: false, method, representative, reason: clip.reason };
  const startS = clip.startMs / 1000, endS = clip.endMs / 1000;
  const perMin = Math.min(_islPerMin(A), _islPerMin(B));
  const baseStep = Math.max(2, Math.min((perMin * 60) / 200, 30));
  const stepSec = Math.max(baseStep, (endS - startS) / maxSamples);

  const samples = [];
  let maxR = -Infinity, minR = Infinity, maxVisR = -Infinity, minVisR = Infinity, nVis = 0;
  const sampleAt = (ts) => {
    const d = new Date(ts * 1000);
    const pA = _islPosEcefAt(A.node, d), pB = _islPosEcefAt(B.node, d);
    return pA && pB ? _islLos(pA, pB, blockRadiusKm) : null;
  };
  for (const [from, to] of clip.ranges) for (const ts of spanSamples(from, to, stepSec, clip.limited)) {
    const los = sampleAt(ts);
    if (!los) continue;
    const cut = ts === from && samples.length > 0;
    samples.push({
      ...(cut ? { cut: true } : {}),
      tMs: Math.round(ts * 1000),
      rangeKm: los.rangeKm,
      grazAltKm: los.minCenterKm - RE_KM,
      visible: los.visible
    });
    if (los.rangeKm > maxR) maxR = los.rangeKm;
    if (los.rangeKm < minR) minR = los.rangeKm;
    if (los.visible) {
      nVis++;
      if (los.rangeKm > maxVisR) maxVisR = los.rangeKm;
      if (los.rangeKm < minVisR) minVisR = los.rangeKm;
    }
  }
  if (!samples.length) return { ok: false, reason: '轨道传播失败：时窗内取不到任何样本' };
  const visibleFrac = clip.limited
    ? Math.min(1, islWindows(clip.ranges, baseStep, sampleAt, blockRadiusKm, 0)
      .reduce((sec, w) => sec + (w.end - w.start), 0) / (endS - startS))
    : nVis / samples.length;

  return {
    ok: true, method, representative,
    search: { t0ISO: t0.toISOString(), endISO: new Date(endS * 1000).toISOString(), horizonHours, stepSec, atmMarginKm, blockRadiusKm },
    samples,
    stats: {
      count: samples.length, visibleCount: nVis, visibleFrac,
      maxRangeKm: maxR === -Infinity ? null : maxR,
      minRangeKm: minR === Infinity ? null : minR,
      maxVisibleRangeKm: maxVisR === -Infinity ? null : maxVisR,
      minVisibleRangeKm: minVisR === Infinity ? null : minVisR
    },
    elements: { a: A.elements, b: B.elements }
  };
}

// 星历点序列的「静态量」：周期取相邻两次升交点之差（表内凑不出两次升交点就留 null，不拿整段时长
// 冒充），近远地点取 |r| 极值。
function ephemElements(tab) {
  let rMin = Infinity, rMax = 0;
  for (let i = 0; i < tab.n; i++) {
    const r = Math.hypot(tab.p[3 * i], tab.p[3 * i + 1], tab.p[3 * i + 2]);
    if (r < rMin) rMin = r;
    if (r > rMax) rMax = r;
  }
  const est = ephemInterp.estimatePeriodMin(tab);
  const periodMin = est > 0 ? est : null;      // 估不出就留空：整段时长不是周期
  const a = (rMin + rMax) / 2;
  return {
    a, e: rMax > 0 ? (rMax - rMin) / (rMax + rMin) : 0,
    iDeg: null, raanDeg: null, argpDeg: null, maDeg: null,
    meanMotionRevDay: periodMin != null ? 1440 / periodMin : null,
    periodMin, periodEstimated: periodMin != null,
    apogeeAltKm: rMax - RE_KM,
    perigeeAltKm: rMin - RE_KM,
    epochJd: tab.t0 / 86400000 + 2440587.5,
    satnum: tab.satnum || '',
    ephem: { t0: tab.t0, t1: tab.t1, n: tab.n }
  };
}

module.exports = {
  RE_KM, MU, OMEGA_E, C_KM_S, ECC_CIRCULAR_TOL, MIN_ORBIT_PERIOD_MIN,
  buildSatrec, ephemElements, anchorDate, ephemSpanClip,
  solveAccessWindows,
  solveIslWorstCase,
  sampleIslRangeSeries,
  propagatorLabel,
  lookAngles,
  subPoint,
  staticElements,
  virtualElements,
  closedFormWorstSlant,
  maxElevForCircular,
  stationGeoRadiusKm,
  circularCapsOverlap,
  geocentricLatDeg,
  visMetricsFor,
  rangeRateKmS,
  closedFormWorst,
  coupledTypicalMoment,
  solveStaticGeometry,
  solveMutualWorstCase,
  solveMutualWorstCaseBatch
};
