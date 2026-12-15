import { tzParts, tzTag } from '../shared/tz.js'

const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
const pad = (n, width = 2) => String(n).padStart(width, '0')
export function instant(ms, mode = 'utc') {
  if (!Number.isFinite(ms)) return '—'
  const t = tzParts(ms, mode)
  return `${t.d} ${months[t.mo - 1]} ${t.y} ${pad(t.h)}:${pad(t.mi)}:${pad(t.s)}.${pad(t.ms, 3)}`
}

const finite = Number.isFinite
export const fixed = (n, p) => finite(n) ? n.toFixed(p).replace(/^-0(?=\.0+$|$)/, '0') : '—'
export const coord = (n, pos, neg) => finite(n) ? fixed(Math.abs(n), 3) + '°' + (n < 0 ? neg : pos) : '—'
// 求解器明确以 null 表示常驻可见，缺字段则不推断为无穷大。
export const pass = n => n === null || n === Infinity ? '∞' : fixed(n, 2)
const khz = hz => finite(hz) ? fixed(hz / 1000, 3) : '—'

// 透明转发与再生式共用同一套字段、根数精度及墙钟格式。
export function geometryFormat(lang) {
  const t = (zh, en) => lang === 'en' ? en : zh
  const row = (id, key, labelEn, value, unit = '', title = '') => ({
    id, key, label: t(key, labelEn), labelEn, up: value, unit, title
  })
  const section = (id, titleZh, titleEn, cols, rows, meta = '') => ({
    id, title: t(titleZh, titleEn), titleZh, titleEn, cols, rows: rows.filter(Boolean), meta
  })
  const method = name => t(name, name?.replaceAll('静态几何', 'Static').replaceAll('闭式球面', 'Spherical model')
    .replaceAll('星历点序列', 'Ephemeris').replaceAll('示意', 'Representative'))
  const clock = (mode, moments) => {
    const times = moments.filter(finite)
    const refMs = times[0]
    const zone = ms => mode === 'utc' ? 'UTCG' : tzTag(mode, ms)
    const tzLabel = finite(refMs) ? zone(refMs) : ''
    // 夏令时切换可能让不同的瞬间落在同一个墙钟读数上。
    const showOffsets = times.some(ms => zone(ms) !== tzLabel)
    const time = (id, zh, en, ms) => finite(ms) && {
      ...row(id, zh, en, instant(ms, mode), showOffsets ? zone(ms) : '', new Date(ms).toISOString()),
      timestamp: true
    }
    return { refMs, tzLabel, time }
  }
  const elementRows = (el, virtual, periodId = 'orbitPeriodUpResult') => {
    if (!el) return []
    const element = (id, zh, en, value, p, unit) => finite(value) && row(id, zh, en, fixed(value, p), unit)
    return [
      element('orbitSemiMajorAxis', '半长轴 a', 'Semi-major axis a', el.a, 3, 'km'),
      element('orbitEccentricity', '偏心率 e', 'Eccentricity e', el.e, 6),
      element('orbitInclination', '倾角 i', 'Inclination i', el.iDeg, 4, '°'),
      !virtual && element('orbitRaan', '升交点赤经 Ω', 'RAAN Ω', el.raanDeg, 4, '°'),
      !virtual && element('orbitArgPerigee', '近地点幅角 ω', 'Argument of perigee ω', el.argpDeg, 4, '°'),
      !virtual && element('orbitMeanAnomaly', '平近点角 M', 'Mean anomaly M', el.maDeg, 4, '°'),
      element('orbitMeanMotion', '平均运动 n', 'Mean motion n', el.meanMotionRevDay, 6, 'rev/day'),
      element(periodId, '轨道周期 T', 'Orbital period T', el.periodMin, 3, 'min'),
      element('orbitPerigee', '近地点高度', 'Perigee altitude', el.perigeeAltKm, 1, 'km'),
      element('orbitApogee', '远地点高度', 'Apogee altitude', el.apogeeAltKm, 1, 'km'),
      el.satnum && el.satnum !== 'NGSO' && row('orbitSatnum', '卫星编号 (NORAD)', 'Satellite ID (NORAD)', String(el.satnum))
    ]
  }
  return { t, row, section, method, clock, elementRows }
}

// 只读当前预算选中的几何快照。与瀑布重复的量沿用其行 ID，供全局查找去重。
export function ngsoGeometryDetails(geom, lang = 'zh', mode = 'utc') {
  const w = geom?.worst
  if (!geom?.feasible || !w?.up || !w.dn) return []
  const { up, dn } = w
  const el = geom.elements
  const search = geom.coupled && geom.search
  const { t, row, section, method, clock, elementRows } = geometryFormat(lang)
  const pair = (id, key, labelEn, field, digits, unit, title) => ({
    ...row(id, key, labelEn, fixed(up[field], digits), unit, title), down: fixed(dn[field], digits)
  })
  const left = [], right = []

  if (search) {
    const win = search.mutualWindow
    const typical = Date.parse(search.typicalISO), start = Date.parse(win?.startISO)
    const end = Date.parse(win?.endISO), origin = Date.parse(search.t0ISO)
    const { time, refMs, tzLabel } = clock(mode, [typical, start, end, origin])
    if (finite(refMs)) {
      const minutes = win?.durationMin
      const access = section('orbitAccess', '互视访问', 'Mutual access', 1, [
        time('orbitTypicalTime', '典型时刻 t*', 'Reference time t*', typical),
        time('orbitWindowStart', '互视窗口起始', 'Access start', start),
        time('orbitWindowEnd', '互视窗口结束', 'Access end', end),
        finite(minutes) && row('orbitWindowDuration', win.clipped ? '互视时长（截断）' : '互视时长',
          win.clipped ? 'Access duration (clipped)' : 'Access duration',
          minutes >= 60 ? fixed(minutes / 60, 3) : fixed(minutes, 2), minutes >= 60 ? 'h' : 'min',
          win.clipped ? t('互视窗口被搜索时窗或有效星历边界截断', 'Clipped by the search interval or ephemeris bounds') : ''),
        time('orbitSearchStart', '搜索起点', 'Search start', origin),
        finite(search.horizonHours) && row('orbitSearchHours', '搜索时窗长度', 'Search duration', String(search.horizonHours), 'h')
      ])
      left.push({ ...access, refMs, tzLabel, locate: finite(typical) && !geom.representative })
    }
  }

  left.push(section('orbitStation', '站星几何', 'Station geometry', 2, [
    pair('elevationResult', '对卫星仰角', 'Elevation', 'elevDeg', 2, '°'),
    (finite(up.azDeg) || finite(dn.azDeg)) && pair('orbitAzimuth', '对卫星方位角', 'Azimuth', 'azDeg', 2, '°'),
    pair('slantRangeResult', '星地斜距', 'Slant range', 'slantKm', 2, 'km'),
    pair('orbitAltitudeUpResult', '卫星高度', 'Satellite altitude', 'altKm', 1, 'km')
  ], [method(geom.method), search?.typicalISO && 't*'].filter(Boolean).join(' · ')))

  // 覆盖量用的是各站最低仰角门限，和 t* 实测仰角分开。最大过境时长是天顶过境估算值。
  left.push(section('orbitCoverage', '地面覆盖', 'Ground coverage', 2, [
    pair('coverageHalfAngleUpResult', '覆盖地心半角', 'Coverage half-angle', 'coverageHalfAngleDeg', 2, '°'),
    pair('coverageRadiusUpResult', '地面覆盖半径', 'Coverage radius', 'coverageRadiusKm', 1, 'km'),
    { ...row('maxPassDurationUpResult', '最大过境时长（天顶）', 'Max. overhead pass', pass(up.maxPassMin), 'min',
      t('按轨道角速度与地球自转角速度的矢量差估算', 'Estimated from the vector difference of orbital and Earth rotation rates')),
      down: pass(dn.maxPassMin) }
  ], t('最低仰角', 'Min. elevation')))

  const lon = geom.subSat?.lonDeg ?? search?.subSatLonDeg
  const lat = geom.subSat?.latDeg ?? search?.subSatLatDeg
  right.push(section('orbitMotion', '卫星运动与时延', 'Motion & delay', 1, [
    finite(lon) && finite(lat) && row('orbitSubPoint', geom.static ? '星下点' : 't* 星下点',
      geom.static ? 'Subsatellite point' : 'Subsatellite point at t*', coord(lon, 'E', 'W') + ', ' + coord(lat, 'N', 'S')),
    finite(w.speedInertialKmS) && row('orbitVelocityUpResult', '轨道速度（惯性系）', 'Inertial speed', fixed(w.speedInertialKmS, 3), 'km/s'),
    finite(w.speedGroundRelKmS) && row('groundRelVelUpResult', '相对地面速度', 'Earth-relative speed', fixed(w.speedGroundRelKmS, 3), 'km/s'),
    row('linkDelayResult', '单程链路时延', 'One-way link delay', fixed(w.oneWayDelayMs, 3), 'ms')
  ], geom.static ? t('等效圆轨道', 'Equivalent circular orbit') : geom.dopplerEstimate ? t('估算', 'Estimated') : ''))

  // 耦合解给出各方向在整个搜索时窗内的可见采样峰值，未保留瞬时符号。
  if (finite(w.maxDopplerUpHz) || finite(w.maxDopplerDnHz)) {
    const column = search ? right : left
    column.push(section('orbitDoppler', '多普勒频移', 'Doppler shift', 2, [
      { ...row('maxDopplerUplinkResult', '峰值多普勒', 'Peak Doppler magnitude', khz(w.maxDopplerUpHz), 'kHz',
        search ? t('搜索时窗内各站可见采样的频移绝对值峰值', 'Peak absolute shift over each station’s visible samples in the search interval') : ''),
        down: khz(w.maxDopplerDnHz) }
    ], geom.dopplerEstimate ? t('估算', 'Estimated') : search ? t('搜索时窗', 'Search interval') : ''))
  }

  if (el) {
    // 点序列只提供样本估值。静态快照和无相位圆轨道的 Ω、ω、M 是占位零。
    const virtual = geom.static || geom.dopplerEstimate
    const source = el.ephem ? t('星历估算', 'Ephemeris estimate') : geom.static ? t('等效圆轨道', 'Equivalent circular orbit')
      : virtual ? t('虚拟圆轨道', 'Circular model') : t('历元', 'At epoch')
    const elements = section('orbitElements', '卫星轨道根数', 'Orbital elements', 1, elementRows(el, virtual), source)
    if (elements.rows.length) right.push(elements)
  }
  return [left, right]
}
