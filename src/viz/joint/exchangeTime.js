// No Date.parse on unchecked input. The renderer and Excel export share UTC milliseconds.
const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
export const iso = ms => new Date(Math.round(ms)).toISOString()
export function timeMs(input) {
  if (input instanceof Date && Number.isFinite(+input)) return +input
  const s = String(input).trim()
  const m = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(\.\d+)?(Z|[+-]\d\d:\d\d)$/.exec(s)
  if (!m || !Number.isFinite(Date.parse(s))) throw Error('需日期、时间与时区 ' + s)
  const local = Date.parse(m[1] + 'T' + m[2] + 'Z')
  if (iso(local).slice(0,19) !== m[1] + 'T' + m[2]) throw Error('无效时刻 ' + s)
  return Date.parse(m[1] + 'T' + m[2] + m[4]) + Math.round(Number(m[3] || 0) * 1000)
}
export function codeB(ms) {
  const s = iso(ms)
  const day = Math.floor((Math.round(ms) - Date.parse(s.slice(0,4) + '-01-01T00:00:00Z')) / 86400000) + 1
  return s.slice(0,5) + String(day).padStart(3,'0') + s.slice(10)
}
export function parseB(s) {
  const m = /^(\d{4})-(\d{3})(T\d\d:\d\d:\d\d(?:\.\d+)?)Z?$/.exec(s)
  if (!m) throw Error('CCSDS B 时间码无效 ' + s)
  const day = iso(Date.parse(m[1] + '-01-01T00:00:00Z') + (Number(m[2]) - 1) * 86400000)
  if (!day.startsWith(m[1])) throw Error('年积日无效 ' + s)
  return timeMs(day.slice(0,10) + m[3] + 'Z')
}
function utcg(ms) {
  const s = iso(ms)
  return [s.slice(8,10), months[Number(s.slice(5,7))-1], s.slice(0,4),s.slice(11,-1)].join(' ')
}
function readUTCG(s) {
  const m = /^(\d{1,2})\s+([a-z]{3})\s+(\d{4})\s+(\d\d:\d\d:\d\d(?:\.\d+)?)$/i.exec(s)
  if (!m) throw Error('UTCG 无效 ' + s)
  const mo = months.findIndex(n => n.toLowerCase() === m[2].toLowerCase()) + 1
  return timeMs(m[3] + '-' + String(mo).padStart(2,'0') + '-' + m[1].padStart(2,'0') + 'T' + m[4] + 'Z')
}
export function interval(startMs,endMs) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) throw Error('窗口起止无效')
  return {startMs,endMs}
}

export function readInt(text, sceneEpochMs) {
  if (/[^\x00-\x7f]/.test(text)) throw Error('STK .int 仅支持 ASCII')
  const lines = text.split(/\r\n?|\n/).map((v,i)=>({s:v.trim(),line:i+1})).filter(x => x.s && !x.s.startsWith('#'))
  let i = 0
  function take(re) {
    const row = lines[i++], m = row && re.exec(row.s)
    if (!m) throw Error('STK 第 ' + (row?.line ?? '末') + ' 行格式错误')
    return m
  }
  if (lines[0]?.line !== 1) throw Error('首行缺少 STK 版本')
  // AGI's ScenarioEpoch example includes a patch number (stk.v.4.2.1).
  const version = take(/^stk\.v\.\d+\.\d+(?:\.\d+)?$/i)[0]
  take(/^begin\s+IntervalList$/i)
  let utc = false, epochMs
  if (/^DateUnitAbrv\b/i.test(lines[i]?.s)) { take(/^DateUnitAbrv\s+UTCG$/i); utc = true }
  else if (/^ScenarioEpoch\b/i.test(lines[i]?.s)) epochMs = readUTCG(take(/^ScenarioEpoch\s+(.+)$/i)[1])
  else if (Number.isFinite(sceneEpochMs)) epochMs = sceneEpochMs
  else throw Error('缺少 ScenarioEpoch，场景历元未映射')
  take(/^begin\s+Intervals$/i)
  const rows = []
  const read = v => utc ? readUTCG(v) : epochMs + Math.round(Number(v)*1000)
  while (i < lines.length && !/^end\s+Intervals$/i.test(lines[i].s)) {
    const {line} = lines[i]
    const [,a,b,extra] = take(utc ? /^"([^"]+)"\s+"([^"]+)"(?:\s+(.+))?$/ : /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(?:\s+(.+))?$/i)
    try {
      rows.push({line,version,epochMs,startText:a,endText:b,externalResource:extra||'',...interval(read(a),read(b))})
    } catch(e) { throw Error('第 ' + line + ' 行 ' + e.message) }
  }
  take(/^end\s+Intervals$/i)
  take(/^end\s+IntervalList$/i)
  if (i !== lines.length) throw Error('STK 尾部存在额外数据')
  return rows
}
export function writeInt(windows,epochMs) {
  const relative = Number.isFinite(epochMs)
  const fmt = v => relative ? ((Math.round(v)-Math.round(epochMs))/1000).toFixed(3) : '"' + utcg(v) + '"'
  const head = relative ? 'ScenarioEpoch ' + utcg(epochMs) : 'DateUnitAbrv UTCG'
  return ['stk.v.8.0','BEGIN IntervalList',head,'BEGIN Intervals',...windows.map(w=>{
    interval(Math.round(w.startMs),Math.round(w.endMs))
    return fmt(w.startMs) + ' ' + fmt(w.endMs)
  }),'END Intervals','END IntervalList',''].join('\r\n')
}
export function intFiles(snapshot,relative=false,kind='all') {
  const files=[],manifest=[]
  function add(userId,resourceId,track,windows) {
    if (kind !== 'all' && kind !== track) return
    const slug = [userId,resourceId,track].filter(Boolean).join('_').replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,90)
    const filename = String(manifest.length+1).padStart(4,'0') + '_' + slug + '.int'
    if (windows.length) files.push({filename,text:writeInt(windows,relative ? snapshot.startMs : null)})
    manifest.push({filename:windows.length ? filename : null,userId,resourceId,track,count:windows.length})
  }
  for (const u of snapshot.users) {
    add(u.id,'','union',u.windows)
    add(u.id,'','gaps',u.gaps)
    for (const p of u.paths) add(u.id,p.resourceId,'resource',p.candidates)
  }
  files.push({filename:'manifest.json',text:JSON.stringify(manifest,null,2)})
  return files
}
