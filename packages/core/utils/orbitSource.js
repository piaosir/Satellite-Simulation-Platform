'use strict'

// 日凌的轨道源。所有取位均以 UTC 毫秒为输入，输出 WGS84 地固 km。
// 分段接口与访问分析共用，避免插值跨越导入星历的断点或叠加源切换。
const sat = require('../vendor/satellite.js')
const orbitPos = require('./orbitPos.js')
const { ephemerisArcs, satSpeedBound } = require('./access/accessCore.js')
const { estimatePeriodMin } = require('./ephemInterp.js')
const DEG = 180 / Math.PI
const jdToMs = jd => (jd - 2440587.5) * 86400000
const msToJd = ms => ms / 86400000 + 2440587.5

function epochUTC(value) {
  const s = String(value ?? '').trim()
  const m = /^(\d{4}-\d\d-\d\d)(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/i.exec(s)
  if (!m || !Number.isFinite(Date.parse(m[1])) || new Date(m[1]).toISOString().slice(0, 10) !== m[1]) throw Error('轨道历元无效')
  const t = Date.parse(s.length === 10 || /(?:z|[+-]\d\d:?\d\d)$/i.test(s) ? s : s + 'Z')
  if (!Number.isFinite(t)) throw Error('轨道历元无效')
  return new Date(t).toISOString()
}

function validated(spec) {
  if (!spec?.type) throw Error('缺少轨道来源 orbit.type')
  if (spec.type === 'ephem') {
    if (spec.unresolved || (!spec.samples && !spec.table)) throw Error('星历不在库中')
    const s = spec.samples
    if (!s) return spec
    require('./frames').frameKey(s.frame)
    if (spec.ref || s.spans?.length) return spec
    // 裸点列也走与文件导入相同的缺口、重复历元和机动切段逻辑。
    const { t, p, v } = s
    if (!t?.length || p?.length !== 3 * t.length || (v && v.length !== p.length) ||
        !t.every(Number.isFinite) || !p.every(Number.isFinite) || (v && !v.every(Number.isFinite))) {
      throw Error('星历样本无效')
    }
    const rows = Array.from(t, (ms, i) => ({ ms, p: p.slice(3*i, 3*i+3), v: v?.slice(3*i, 3*i+3) }))
    const n = require('./ephemNormalize').normalizeRows(rows, { boundaries: s.boundaries })
    return { ...spec, samples: { ...s, t: n.t, p: n.p, v: n.v, spans: n.spans, boundaries: n.report.boundaries } }
  }
  if (spec.type === 'tle') {
    const line1 = String(spec.line1 ?? ''), line2 = String(spec.line2 ?? '')
    if (!/^1 [^\r\n]+$/.test(line1) || !/^2 [^\r\n]+$/.test(line2)) throw Error('TLE 根数无效')
    const tle = require('./ommFormats').parseTleText(line1 + '\n' + line2)
    if (tle.errors.length || tle.records.length !== 1) throw Error('TLE 根数无效')
    return spec
  }
  if (!['omm', 'elements'].includes(spec.type)) throw Error('未知轨道来源')
  for (const k of ['incl', 'ecc', 'raan', 'argp', 'ma', 'bstar', 'mdot', 'mddot', spec.type === 'omm' ? 'meanMotion' : 'altKm']) {
    const x = spec[k]
    if (x == null || x === '') {
      if (['bstar', 'mdot', 'mddot'].includes(k)) continue
      throw Error('缺少轨道参数 ' + k)
    }
    if (!['number', 'string'].includes(typeof x) || !String(x).trim() || !Number.isFinite(+x)) throw Error('轨道参数无效 ' + k)
  }
  if (spec.ecc < 0 || spec.ecc >= 1 || spec.incl < 0 || spec.incl > 180 ||
      !(spec.type === 'omm' ? spec.meanMotion > 0 : spec.altKm > 0)) throw Error('轨道参数超出范围')
  return { ...spec, epoch: epochUTC(spec.epoch) }
}

function orbitSource(spec) {
  const rec = require('./ngsoGeometry.js').buildSatrec(validated(spec))
  const table = orbitPos.isEphem(rec)
  if (!rec || (!table && (rec.error || !(rec.no > 0) || !Number.isFinite(rec.jdsatepoch) ||
      !(rec.inclo >= 0 && rec.inclo <= Math.PI && rec.ecco >= 0 && rec.ecco < 1)))) {
    throw Error('轨道根数无法建立 SGP4 传播器')
  }
  // 部分弧段没有两个升交点。此时仅用瞬时地心距剔除明显的非同步低轨，
  // 不把短弧的圆轨道周期估计冒充已知平均运动。
  let summary
  if (table) {
    const i = 3 * (rec.n >> 1)
    const radius = Math.hypot(rec.p[i], rec.p[i + 1], rec.p[i + 2])
    // 两个升交点之间若有星历缺口，中间可能漏掉任意圈，绝不能据此拒算。
    let measured = null
    if (!rec.sg) measured = estimatePeriodMin(rec)
    else for (let k = 0; k < rec.sgA.length && !measured; k++) {
      const first = rec.sgA[k], next = rec.sgB[k] + 1
      if (first < 0 || next - first < 3) continue
      measured = estimatePeriodMin({ n: next - first, t: rec.t.subarray(first, next),
        p: rec.p.subarray(first * 3, next * 3) })
    }
    if (!measured && !(radius > 30000 && radius < 55000)) throw Error('短弧无法确认 GSO 轨道')
    summary = { periodMin: measured, inclDeg: null, ecc: null, epochIso: null, warnings: rec.warnings || [] }
  } else {
    summary = { periodMin: 2 * Math.PI / rec.no, inclDeg: rec.inclo * DEG, ecc: rec.ecco,
      epochIso: new Date(Math.round(jdToMs(rec.jdsatepoch))).toISOString() }
  }
  function position(ms, arc) {
    // 同刻双状态用后一弧的首样本，不挪动用户的时间轴。
    const t = arc && ms < arc.firstMs ? arc.firstMs : ms
    const pv = arc ? orbitPos.positionAtSource(arc.source, t) : orbitPos.positionAt(rec, t)
    if (!pv?.position) return null
    const p = sat.eciToEcf(pv.position, sat.gstime(msToJd(ms)))
    return Number.isFinite(p.x + p.y + p.z) ? [p.x, p.y, p.z] : null
  }
  return {
    kind: table ? 'ephem' : 'sgp4', summary,
    get span() {
      const s = orbitPos.validSpan(rec)
      return s && { startMs: s.t0, endMs: s.t1 }
    },
    arcs(start, end) {
      const segments = ephemerisArcs(rec, orbitPos.overlaysOf(rec), start, end, 1) ||
        [{ start, end, source: rec, firstMs: start }]
      return segments.filter(a => a.end > a.start).map(a => ({
        ...a, speed: satSpeedBound(a.source),
        kind: a.source === rec ? (table ? 'ephem' : 'sgp4') : 'overlay'
      }))
    },
    posEcefKm: position,
    lonAt(ms) {
      const p = position(ms)
      return p ? Math.atan2(p[1], p[0]) * DEG : NaN
    }
  }
}
module.exports = { orbitSource, jdToMs, msToJd, epochUTC }
