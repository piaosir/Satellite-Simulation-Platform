// 计算前冻结所有输入。屏幕、主场景和导出均只消费这次批量的输入及其返回值。
import { buildSpec, effectiveRow } from './sunParams.js'
import { numStrict } from '../shared/num.js'
import { tzParts, tzTag } from '../shared/tz.js'
import { byLang } from '../shared/i18n/lang.js'

export function sunInputs(sat, year, seasons, criterion, stations) {
  const g = { satSource: sat.source, slotLon: sat.slotLon, orbit: sat.orbit, year, seasons, criterion }
  const rows = stations.map((r, i) => {
    try {
      return { id: r._id, name: String(effectiveRow(r).stationName), spec: buildSpec(r, g) }
    } catch (e) {
      throw new RangeError('#' + (i + 1) + ' · ' + e.message)
    }
  })
  const first = rows[0].spec
  const lon = numStrict(sat.slotLon)
  const slotLon = Number.isFinite(lon) ? lon : null
  const slotText = slotLon == null ? '' : Math.abs(slotLon) + (slotLon < 0 ? '°W' : '°E')
  return {
    rows, year: first.year, seasons: first.seasons,
    criterion: { mode: first.criterion, degDb: first.degThreshold },
    sat: {
      slotLon, slotText, source: first.orbit ? 'ephemeris' : 'slot', name: String(sat.name || '').trim() || slotText,
      orbitType: first.orbit?.type,
      noradId: sat.noradId || null, epoch: sat.epoch || null, inclDeg: sat.inclDeg
    }
  }
}

// 同一批次共享主进程的数据快照。仅在所有块都返回后提交整张表。
export async function computeSunRows(api, rows, signal, progress) {
  const batchId = crypto.randomUUID()
  const cancel = () => { Promise.resolve(api.cancel?.(batchId)).catch(() => {}) }
  const acc = {}
  signal.throwIfAborted()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    for (let i = 0; i < rows.length; i += 8) {
      const chunk = rows.slice(i, i + 8)
      const out = await api.computeBatch(chunk.map(r => r.spec), {
        batchId, first: i === 0, last: i + chunk.length === rows.length
      })
      signal.throwIfAborted()
      if (!Array.isArray(out) || out.length !== chunk.length || chunk.some(({ spec }, j) => spec.seasons.some(s => !out[j]?.[s]))) {
        throw new Error(byLang('计算结果不完整', 'Incomplete results'))
      }
      chunk.forEach((r, j) => { acc[r.id] = out[j] })
      progress(i + chunk.length, rows.length)
      signal.throwIfAborted()
    }
    return acc
  } catch (e) {
    if (!signal.aborted) cancel()
    throw e
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

// 兼容旧的 UTC 日期 + 秒串。新事件的绝对时间不拼串，定位时不取整。
export function eventTimes(d) {
  const utc = (k, date) => Number.isFinite(d[k + 'Ms']) ? d[k + 'Ms'] : Date.parse((date || d.date) + 'T' + d[k + 'TimeUTC'] + 'Z')
  const startMs = utc('start')
  const after = (k, date) => {
    const ms = utc(k, date)
    return !date && !Number.isFinite(d[k + 'Ms']) && ms < startMs ? ms + 86400e3 : ms
  }
  return { startMs, peakMs: after('peak', d.peakDate), endMs: after('end', d.endDate) }
}

const p2 = n => String(n).padStart(2, '0')
function stamp(ms, mode, short) {
  // 在 UTC 轴上统一舍入，再查该时刻的时区偏移（可能刚好是一次 DST 跃迁）。
  const t = short ? Math.round(ms) : Math.round(ms / 1000) * 1000
  const { y, mo, d, h, mi, s, ms: frac } = tzParts(t, mode)
  return {
    date: y + '-' + p2(mo) + '-' + p2(d),
    time: p2(h) + ':' + p2(mi) + ':' + p2(s) + (short ? '.' + String(frac).padStart(3, '0') : ''),
    sec: h * 3600 + mi * 60 + s + frac / 1000, zone: tzTag(mode, t)
  }
}

export function sunSection(result, mode) {
  if (!result || result.error) return { error: result?.message || byLang('计算失败', 'Calculation failed'), status: result?.status || 'failed', rows: [] }
  const zones = new Set()
  const events = result.dailyResults.map(d => {
    const ms = eventTimes(d)
    const short = d.durationExactSec < 1
    const parts = [ms.startMs, ms.peakMs, ms.endMs].map(x => stamp(x, mode, short))
    parts.forEach(t => zones.add(t.zone))
    return { d, ms, parts, short }
  })
  const tzLabel = [...zones].join(' / ') || tzTag(mode, Date.parse(result.equinoxDate + 'T12:00:00Z'))
  const model = result.model || {}
  const rows = events.map(({ d, ms, parts, short }, i) => {
    const [st, pk, en] = parts
    const disp = t => (t.date === st.date ? '' : t.date + ' ') + t.time + (zones.size > 1 ? ' ' + t.zone : '')
    const [a, b, c] = mode === 'utc' ? parts : [ms.startMs, ms.peakMs, ms.endMs].map(x => stamp(x, 'utc', short))
    const durSec = d.durationExactSec ?? d.durationSec
    const flux = Object.hasOwn(d, 'f107') ? d : model
    return {
      ...ms, no: i + 1,
      date: st.date, peakDate: pk.date, endDate: en.date,
      dateUTC: a.date, peakDateUTC: b.date, endDateUTC: c.date,
      startSec: st.sec, peakSec: pk.sec, endSec: en.sec,
      dateDisp: st.date, startDisp: disp(st), peakDisp: disp(pk), endDisp: disp(en),
      startUtc: a.time, peakUtc: b.time, endUtc: c.time,
      startZone: st.zone, peakZone: pk.zone, endZone: en.zone,
      durSec, durMin: Math.round(durSec / 6) / 10, durStr: short ? durSec.toFixed(3) + 's' : d.durationStr,
      peakDb: d.peakCNdeg, serviceDb: d.peakServiceDeg, sep: d.peakSeparation, isPeak: !!d.isPeak,
      orbitKind: d.orbitKind,
      orbitLabel: d.orbitKind === 'overlay' ? byLang('叠加星历', 'Ephemeris overlay') :
        d.orbitKind === 'ephem' ? byLang('星历文件', 'Ephemeris file') : d.orbitKind === 'sgp4' ? 'SGP4' : '',
      epochAgeDays: d.epochAgeDays, satAz: d.satAz, satEl: d.satEl, satLon: d.satLon,
      thresholdAngle: d.thresholdDeg ?? result.thresholdAngle,
      solarTemp: d.solarTemp ?? model.solarTemp,
      f107: flux.f107, f107Source: flux.f107Source, f107At: flux.f107At,
      f107Product: flux.f107Product, f107FetchedAt: flux.f107FetchedAt
    }
  })
  return {
    status: result.status, tzLabel, model,
    coverageDays: result.coverageDays, partialDays: result.partialDays, scanDays: result.scanDays,
    satAz: result.satAz, satEl: result.satEl, beamWidth: result.beamWidth, thresholdAngle: result.thresholdAngle,
    days: result.dayCount ?? result.totalDays, eventCount: result.eventCount ?? rows.length,
    totalSec: result.totalExactSec ?? rows.reduce((total, ev) => total + ev.durSec, 0),
    maxMin: Math.round(rows.reduce((max, ev) => Math.max(max, ev.durSec), 0) / 6) / 10,
    equinoxDate: result.equinoxDate, rows
  }
}

export function sunExport(inputs, results, mode, lang) {
  const { sat, year, seasons, criterion, rows } = inputs
  const zones = new Set()
  const stations = rows.map(({ id, name, spec }) => {
    const { lat, lon, altitudeM, band, customFreq: freq, diameter, sysTemp, feederLossDb,
      noiseReference, mainBeamEfficiency, propagationLossDb, marginDb, noiseShare } = spec
    const st = { name, lat, lon, altitudeM, band, freq, diameter, sysTemp, feederLossDb,
      noiseReference, mainBeamEfficiency, propagationLossDb, marginDb, noiseShare }
    for (const s of seasons) {
      const section = sunSection(results[id]?.[s], mode)
      st[s] = section
      for (const ev of section.rows) {
        zones.add(ev.startZone)
        zones.add(ev.peakZone)
        zones.add(ev.endZone)
      }
    }
    return st
  })
  return { sat, year, seasons, criterion, stations, tzLabel: [...zones].join(' / ') || tzTag(mode, Date.UTC(year, 0)), lang }
}
