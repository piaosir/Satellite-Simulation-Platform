import { coord, fixed, geometryFormat, pass } from '../ngso/geometryDetails.js'

const finite = Number.isFinite

// 站星几何和过境列表各有解算快照，星间的最远时刻、可见时间则来自同一份 islGeo。
function accessSummary({ geom, access, islGeo }, mode, fmt) {
  const { t, row, section, clock, method } = fmt
  const g = islGeo || geom
  const search = islGeo?.search || access?.search || geom?.search || {}
  const visibility = islGeo?.visibility || access
  const representative = g?.representative || access?.representative
  const epoch = Date.parse(islGeo ? islGeo.worst?.worstISO : geom?.search?.typicalISO)
  const origin = Date.parse(search.t0ISO)
  const { refMs, tzLabel, time } = clock(mode, [epoch, origin, Date.parse(visibility?.windows?.[0]?.startISO)])
  const locate = !representative && finite(epoch) && !!g?.search
  const minutes = islGeo ? visibility?.totalVisibleMin : visibility?.totalDurationMin
  const source = method(access?.method || g?.method)
  const summary = section(finite(refMs) ? 'orbitAccess' : 'orbitVisibility',
    islGeo ? '互视可见度' : '访问窗口', islGeo ? 'Mutual visibility' : 'Station access', 1, [
      locate && (islGeo ? time('orbitWorstTime', '最差时刻 t*', 'Worst case t*', epoch)
        : time('orbitTypicalTime', '典型时刻 t*', 'Reference time t*', epoch)),
      time('orbitSearchStart', '搜索起点', 'Search start', origin),
      finite(search.horizonHours) && row('orbitSearchHours', '搜索时窗长度', 'Search duration', String(search.horizonHours), 'h'),
      finite(visibility?.windowMinutes) && Math.abs(visibility.windowMinutes - search.horizonHours * 60) > 1e-6 &&
        row('orbitAnalysisMinutes', '实际分析时长', 'Analysis duration', fixed(visibility.windowMinutes, 2), 'min'),
      finite(search.minElevDeg) && row('orbitMinElevation', '最低仰角', 'Min. elevation', fixed(search.minElevDeg, 2), '°'),
      finite(search.atmMarginKm) && row('orbitAtmMargin', '大气余量', 'Atmospheric clearance', String(search.atmMarginKm), 'km'),
      search.maxRangeKm > 0 && row('orbitMaxRange', '最大工作距离', 'Range limit', String(search.maxRangeKm), 'km'),
      finite(visibility?.visibleFrac) && row('islVisibleFracResult', '互视可见度', 'Mutual visibility', fixed(visibility.visibleFrac * 100, 2), '%'),
      finite(visibility?.totalWindows) && row('orbitWindowCount', islGeo ? '互视窗口数' : '过境次数',
        islGeo ? 'Mutual windows' : 'Passes', String(visibility.totalWindows)),
      finite(minutes) && row('orbitVisibleDuration', '合计可视时长', 'Total visible time',
        minutes >= 60 ? fixed(minutes / 60, 3) : fixed(minutes, 2), minutes >= 60 ? 'h' : 'min'),
      access?.feasible === false && row('orbitAccessError', '访问窗口', 'Station access',
        t(access.reason?.split('（')[0] || '时窗内不可见', 'No access in search interval'), '', access.reason)
    ], representative ? t('虚拟圆轨道 · 示意', 'Representative circular orbit') : source)
  return summary.rows.length && { ...summary, refMs, tzLabel, locate }
}

function ground({ geom, linkType }, fmt) {
  const { t, row, section, method, elementRows } = fmt
  const w = geom.worst, down = linkType === 'downlink'
  const path = down ? w.dn : w.up
  const hz = down ? w.maxDopplerDnHz : w.maxDopplerUpHz
  const side = down ? 'Down' : 'Up'
  const station = section('orbitStation', '站星几何', 'Station geometry', 1, [
    row(down ? 'rxElevationResult' : 'elevationResult', '对卫星仰角', 'Elevation', fixed(path.elevDeg, 2), '°'),
    finite(path.azDeg) && row('orbitAzimuth', '对卫星方位角', 'Azimuth', fixed(path.azDeg, 2), '°'),
    row(down ? 'rxSlantRangeResult' : 'slantRangeResult', '星地斜距', 'Slant range', fixed(path.slantKm, 2), 'km'),
    row(down ? 'orbitAltitudeResult' : 'orbitAltitudeUpResult', '卫星高度', 'Satellite altitude', fixed(path.altKm, 1), 'km'),
    // regenHopGeometry 在本行计算时已按所选侧写回本跳时延。
    row('linkDelayResult', '单程链路时延', 'One-way link delay', fixed(w.oneWayDelayMs, 3), 'ms')
  ], [down ? t('下行', 'Downlink') : t('上行', 'Uplink'), method(geom.method)].filter(Boolean).join(' · '))
  const coverage = section('orbitCoverage', '地面覆盖', 'Ground coverage', 1, [
    row('coverageHalfAngle' + side + 'Result', '覆盖地心半角', 'Coverage half-angle', fixed(path.coverageHalfAngleDeg, 2), '°'),
    row('coverageRadius' + side + 'Result', '地面覆盖半径', 'Coverage radius', fixed(path.coverageRadiusKm, 1), 'km'),
    row('maxPassDuration' + side + 'Result', '最大过境时长（天顶）', 'Max. overhead pass', pass(path.maxPassMin), 'min')
  ], t('最低仰角', 'Min. elevation'))
  const lon = geom.subSat?.lonDeg ?? geom.search?.subSatLonDeg
  const lat = geom.subSat?.latDeg ?? geom.search?.subSatLatDeg
  const motion = section('orbitMotion', '卫星运动', 'Satellite motion', 1, [
    finite(lon) && finite(lat) && row('orbitSubPoint', '星下点', 'Subsatellite point', coord(lon, 'E', 'W') + ', ' + coord(lat, 'N', 'S')),
    finite(w.speedInertialKmS) && row(down ? 'orbitVelocityResult' : 'orbitVelocityUpResult',
      '轨道速度（惯性系）', 'Inertial speed', fixed(w.speedInertialKmS, 3), 'km/s'),
    finite(w.speedGroundRelKmS) && row(down ? 'groundRelVelResult' : 'groundRelVelUpResult',
      '相对地面速度', 'Earth-relative speed', fixed(w.speedGroundRelKmS, 3), 'km/s'),
    finite(hz) && row(down ? 'maxDopplerDownlinkResult' : 'maxDopplerUplinkResult',
      down ? '下行峰值多普勒' : '上行峰值多普勒', down ? 'Peak downlink Doppler' : 'Peak uplink Doppler',
      fixed(hz / 1000, 3), 'kHz', geom.coupled ? t('可见采样的频移绝对值峰值', 'Peak absolute shift over visible samples') : '')
  ], geom.dopplerEstimate ? t('估算', 'Estimated') : '')
  const el = geom.elements
  const source = el?.ephem ? t('星历估算', 'Ephemeris estimate') : geom.static ? t('等效圆轨道', 'Equivalent circular orbit')
    : geom.dopplerEstimate ? t('虚拟圆轨道', 'Circular model') : t('历元', 'At epoch')
  const elements = section('orbitElements', '卫星轨道根数', 'Orbital elements', 1,
    elementRows(el, geom.static || geom.dopplerEstimate, 'orbitPeriod' + side + 'Result'), source)
  return [[station, coverage], [motion, elements]]
}

function interSatellite({ islGeo, txName, satName, linkType }, fmt) {
  const { t, row, section, elementRows } = fmt
  const w = islGeo.worst, laser = linkType === 'laser'
  const range = section('orbitRange', '星间几何', 'Inter-satellite geometry', 1, [
    row(laser ? 'laserDistResult' : 'islRfDistResult', '星间距离（最差）', 'Maximum range', fixed(w.rangeKm, 1), 'km'),
    row('orbitMinRange', '最近星间距离', 'Minimum range', fixed(w.minRangeKm, 1), 'km'),
    row('islTxAltResult', '发射卫星高度', 'Tx satellite altitude', fixed(w.txAltKm, 1), 'km'),
    row('islRxAltResult', '接收卫星高度', 'Rx satellite altitude', fixed(w.rxAltKm, 1), 'km'),
    row('islCentralAngleResult', '地心夹角', 'Geocentric angle', fixed(w.centralAngleDeg, 2), '°'),
    row('islGrazAltResult', 'LOS 掠地高度', 'LOS grazing altitude', fixed(w.grazAltKm, 1), 'km'),
    row('islDelayResult', '单程链路时延', 'One-way link delay', fixed(w.oneWayDelayMs, 3), 'ms')
  ])
  // 距离变化率取绝对值最大处的带符号读数，多普勒为该峰值对应的频移幅值。
  const doppler = section('orbitDoppler', '相对运动', 'Relative motion', 1, [
    row('islRangeRateResult', '峰值距离变化率', 'Peak range rate', fixed(w.rangeRateKmS, 4), 'km/s',
      t('距离变化率绝对值最大时的带符号读数', 'Signed range rate at peak magnitude')),
    finite(w.maxDopplerHz) && (laser
      ? row('laserDopplerResult', '相干多普勒峰值 Δf', 'Peak coherent Doppler Δf', fixed(w.maxDopplerHz / 1e9, 3), 'GHz')
      : row('islDopplerResult', '峰值多普勒', 'Peak Doppler', fixed(w.maxDopplerHz / 1000, 3), 'kHz'))
  ], t('搜索时窗', 'Search interval'))

  const heads = [t('发射', 'Tx'), t('接收', 'Rx')]
  const motion = section('orbitMotion', '两星运动', 'Satellite motion', 2, [
    (w.txSub || w.rxSub) && {
      ...row('orbitSubLongitude', '星下点经度', 'Subsatellite longitude', coord(w.txSub?.lonDeg, 'E', 'W')),
      down: coord(w.rxSub?.lonDeg, 'E', 'W') },
    (w.txSub || w.rxSub) && {
      ...row('orbitSubLatitude', '星下点纬度', 'Subsatellite latitude', coord(w.txSub?.latDeg, 'N', 'S')),
      down: coord(w.rxSub?.latDeg, 'N', 'S') },
    (finite(w.txSpeedKmS) || finite(w.rxSpeedKmS)) && {
      ...row('orbitVelocity', '轨道速度（惯性系）', 'Inertial speed', fixed(w.txSpeedKmS, 3), 'km/s'), down: fixed(w.rxSpeedKmS, 3) },
    (finite(w.txGroundSpeedKmS) || finite(w.rxGroundSpeedKmS)) && {
      ...row('orbitGroundSpeed', '相对地面速度', 'Earth-relative speed', fixed(w.txGroundSpeedKmS, 3), 'km/s'), down: fixed(w.rxGroundSpeedKmS, 3) }
  ], [txName, satName].filter(Boolean).join(' → '))
  const { tx, rx } = islGeo.elements || {}
  // 两边按字段槽位对齐后再去空行。静态快照没有轨道根数，星历序列也可能缺部分角度。
  const a = elementRows(tx, false, 'orbitPeriod'), b = elementRows(rx, false, 'orbitPeriod')
  const rows = Array.from({ length: Math.max(a.length, b.length) }, (_, i) =>
    (a[i] || b[i]) && { ...(a[i] || b[i]), up: a[i]?.up ?? '—', down: b[i]?.up ?? '—' })
  const source = el => !el ? t('静态', 'Static') : el.ephem ? t('星历估算', 'Ephemeris estimate')
    : islGeo.representative && el.satnum === 'NGSO' ? t('虚拟圆轨道', 'Circular model') : t('历元', 'At epoch')
  const elements = section('orbitElements', '卫星轨道根数', 'Orbital elements', 2, rows,
    source(tx) === source(rx) ? source(tx) : source(tx) + ' / ' + source(rx))
  return [[range, doppler], [{ ...motion, heads }, { ...elements, heads }]]
}

export function regenGeometryDetails(geometry, lang = 'zh', mode = 'utc') {
  if (!geometry) return []
  const { geom, islGeo, linkType } = geometry
  const fmt = geometryFormat(lang)
  const summary = accessSummary(geometry, mode, fmt)
  const [left, right] = islGeo?.feasible && islGeo.worst ? interSatellite(geometry, fmt)
    : geom?.feasible && geom.worst?.[linkType === 'downlink' ? 'dn' : 'up'] ? ground(geometry, fmt) : [[], []]
  if (summary) left.unshift(summary)
  return [left, right].map(column => column.filter(s => s.rows.length)).filter(column => column.length)
}
