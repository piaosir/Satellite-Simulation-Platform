// 联合中继覆盖。时间均为 UTC 毫秒，半开区间。物理采样器独立于区间运算和场景。
export { scanResource, SCAN_DEFAULTS } from './engineScan.js'

const span = (startMs, endMs) => ({ startMs, endMs })
const duration = w => w.endMs - w.startMs
const seconds = list => list.reduce((s, w) => s + duration(w), 0) / 1000
function append(list, a, b) {
  if (!(b > a)) return
  const last = list.at(-1)
  if (last && a <= last.endMs) last.endMs = Math.max(last.endMs, b)
  else list.push(span(a, b))
}

export function mergeWindows(windows, startMs = -Infinity, endMs = Infinity) {
  const events = (windows || []).filter(w => Number.isFinite(w?.startMs) && Number.isFinite(w.endMs))
    .sort((a, b) => a.startMs - b.startMs)
  const out = []
  for (const w of events) append(out, Math.max(startMs, w.startMs), Math.min(endMs, w.endMs))
  return out
}

// 已排序且不交叠的两个集合，单调双指针。
function subtract(a, b) {
  let j = 0
  const out = []
  for (const w of a) {
    let t = w.startMs
    while (j < b.length && b[j].endMs <= t) j++
    for (let i = j; i < b.length && b[i].startMs < w.endMs; i++) {
      append(out, t, b[i].startMs)
      t = Math.max(t, b[i].endMs)
    }
    append(out, t, w.endMs)
  }
  return out
}

export function compareWindows(pred, ext, startMs, endMs, unknown = []) {
  const predicted = mergeWindows(pred, startMs, endMs)
  const external = mergeWindows(ext, startMs, endMs)
  const onlyPredicted = subtract(predicted, external)
  const intersection = subtract(predicted, onlyPredicted)
  const outside = subtract(external, predicted)
  const onlyExternal = subtract(outside, mergeWindows(unknown, startMs, endMs))
  const unresolved = subtract(outside, onlyExternal)
  const externalSec = seconds(external), intersectionSec = seconds(intersection)
  return {
    predicted, external, intersection, onlyPredicted, onlyExternal, unresolved,
    intersectionSec, externalSec, onlyPredictedSec: seconds(onlyPredicted),
    onlyExternalSec: seconds(onlyExternal), unresolvedSec: seconds(unresolved),
    ratio: externalSec ? intersectionSec / externalSec : null
  }
}

function longest(list) {
  let best = null
  for (const w of list) if (!best || duration(w) > duration(best)) best = w
  return best
}

// 同一时间戳的全部加入和退出均处理完才形成 [t,tNext)，避免接缝制造瞬时重叠。
function sweep(tracks, startMs, endMs) {
  const edges = new Map([[startMs, []], [endMs, []]])
  const active = new Set(), missing = new Set()
  function register(t, id, add, set) {
    if (!edges.has(t)) edges.set(t, [])
    edges.get(t).push({ id, add, set })
  }
  for (const x of tracks) {
    for (const [list, set] of [[x.windows, active], [x.unknown, missing]]) {
      for (const w of list) {
        register(w.startMs, x.relayId, true, set)
        register(w.endMs, x.relayId, false, set)
      }
    }
  }
  const segments = [], times = [...edges.keys()].sort((a, b) => a - b)
  for (let i = 0; i + 1 < times.length; i++) {
    const t = times[i]
    for (const { id, add, set } of edges.get(t)) add ? set.add(id) : set.delete(id)
    segments.push({ ...span(t, times[i + 1]), relayIds: [...active].sort(), unknownIds: [...missing].sort() })
  }
  return segments
}

function summarize(tracks, startMs, endMs) {
  const segments = sweep(tracks, startMs, endMs)
  const windows = [], gaps = [], unknown = [], overlaps = [], pairMap = new Map()
  const durationSec = (endMs - startMs) / 1000
  const covered = [0, 0, 0], uncertain = [0, 0, 0]
  let maxN = 0, possibleMaxN = 0, countTime = 0, knownCountTime = 0
  function overlap(list, s, ids) {
    const prev = list.at(-1)
    if (prev && prev.endMs === s.startMs && prev.relayIds.length === ids.length &&
        ids.every((id, i) => id === prev.relayIds[i])) prev.endMs = s.endMs
    else list.push({ ...span(s.startMs, s.endMs), relayIds: ids })
  }
  for (const s of segments) {
    const ids = s.relayIds, n = ids.length, possible = n + s.unknownIds.length
    const dt = duration(s)
    for (let k = 0; k < 3; k++) {
      if (n > k) covered[k] += dt
      else if (possible > k) uncertain[k] += dt
    }
    if (n === possible) { countTime += n * dt; knownCountTime += dt }
    maxN = Math.max(maxN, n)
    possibleMaxN = Math.max(possibleMaxN, possible)
    append(n ? windows : possible ? unknown : gaps, s.startMs, s.endMs)
    if (n >= 2) {
      overlap(overlaps, s, ids)
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const pair = [ids[i], ids[j]], key = JSON.stringify(pair)
        if (!pairMap.has(key)) pairMap.set(key, [])
        overlap(pairMap.get(key), s, pair)
      }
    }
  }
  const stats = { durationSec }
  for (const [k, prefix] of ['', 'double', 'triple'].entries()) {
    const yes = covered[k] / 1000, maybe = uncertain[k] / 1000, known = durationSec - maybe
    stats[prefix ? prefix + 'Sec' : 'coveredSec'] = yes
    stats[prefix ? prefix + 'KnownSec' : 'knownSec'] = known
    stats[prefix ? prefix + 'UnknownSec' : 'unknownSec'] = maybe
    stats[prefix ? prefix + 'Ratio' : 'ratio'] = known > 0 ? yes / known : null
    stats[prefix ? prefix + 'Lower' : 'lower'] = durationSec ? yes / durationSec : null
    stats[prefix ? prefix + 'Upper' : 'upper'] = durationSec ? (yes + maybe) / durationSec : null
  }
  const gap = longest(gaps), win = longest(windows)
  Object.assign(stats, {
    meanN: knownCountTime ? countTime / knownCountTime : null, countKnownSec: knownCountTime / 1000,
    maxN: maxN || knownCountTime ? maxN : null, possibleMaxN,
    windowCount: windows.length, longestSec: win ? duration(win) / 1000 : 0,
    meanSec: windows.length ? stats.coveredSec / windows.length : null,
    gapCount: gaps.length, gapSec: seconds(gaps), longestGapSec: gap ? duration(gap) / 1000 : 0,
    gapStartMs: gap?.startMs ?? null, gapEndMs: gap?.endMs ?? null
  })
  const pairs = [...pairMap.values()].flat().sort((a, b) => a.startMs - b.startMs)
  return { stats, windows, gaps, unknown, overlaps, pairs, segments }
}

// 每次只传一颗用户星的资源。路径缺测时仅在同一中继没有任何已知可用波束时才计未知。
export function aggregate(paths, startMs, endMs) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) throw new RangeError('分析时段无效')
  const groups = new Map()
  for (const p of paths) {
    if (!groups.has(p.relayId)) groups.set(p.relayId, [])
    groups.get(p.relayId).push(p)
  }
  const relays = []
  for (const [relayId, group] of groups) {
    const windows = mergeWindows(group.flatMap(p => p.candidates || []), startMs, endMs)
    const unknown = subtract(mergeWindows(group.flatMap(p => p.unknown || []), startMs, endMs), windows)
    const { stats, gaps } = summarize([{ relayId, windows, unknown }], startMs, endMs)
    relays.push({ relayId, windows, unknown, stats, gaps })
  }
  return { ...summarize(relays, startMs, endMs), relays }
}
