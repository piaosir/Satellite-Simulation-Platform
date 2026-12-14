// 等值线 v2 是字段白名单的稀疏投影。levels 内的键只代表对应的逐档属性，绝不携带地图位置。
import { rgbCss, schemeColorsRGB, SCHEME_NAMES } from './colormap.js'
import { byLang } from '../../shared/i18n/lang.js'

export const KIND = 'satsim.grd.contours'
export const COMPUTE = ['pol', 'ctype', 'refDb', 'labelAbs', 'gainOffset', 'pathLoss', 'whitDens']
export const DISPLAY = ['lineWidth', 'lineStyle', 'lineAlpha', 'line', 'fill', 'alpha']
export const GLOBAL = ['showVal', 'valSize', 'valColor', 'labelMode', 'labelGap', 'labelWithName', 'fontBold', 'showName', 'nameSize', 'nameColor', 'showPeak', 'peakSize', 'peakColor', 'showBore', 'boreSize', 'boreColor']
export const STYLE = ['color', 'lineColor', 'dash', 'width', 'fillAlpha', 'locked', 'lineSet']
export const ROW = ['v', 'name', ...STYLE]
export const LEVEL = [...ROW, 'generator']
export const DEFAULT_FIELDS = [...STYLE, ...DISPLAY]
export const ALL = [...LEVEL, ...DISPLAY, ...COMPUTE, ...GLOBAL]
export const BUILTINS = ['standard', 'report', 'contrast', 'minimal']
const TOP = [...COMPUTE, ...DISPLAY, 'generator']
const own = (o, k) => Object.hasOwn(o, k)
const isRecord = o => o && typeof o === 'object' && !Array.isArray(o) && Object.getPrototypeOf(o) === Object.prototype
const valid = (condition, field = '') => {
  if (!condition) throw new Error(byLang('等值线方案无效', 'Invalid contour scheme') + (field ? ' · ' + field : ''))
}
const within = (x, min, max) => Number.isFinite(x) && x >= min && x <= max
const dash = x => ['solid', 'dash', 'dot', 'dashdot'].includes(x)
const bool = x => typeof x === 'boolean'
const db = x => within(x, -1e6, 1e6)
const alpha = x => within(x, 0, 1)
const hex = x => typeof x === 'string' && /^#[a-f\d]{6}$/i.test(x)
const rgb = x => {
  const m = typeof x === 'string' && /^rgb\(\s*(\d{1,3}),\s*(\d{1,3}),\s*(\d{1,3})\s*\)$/.exec(x)
  return m && m.slice(1).every(n => +n <= 255)
}
const generator = x => isRecord(x) && Object.keys(x).length === 4 && db(x.start) && db(x.step) &&
  Number.isInteger(x.count) && within(x.count, 1, 64) && [...SCHEME_NAMES, 'custom'].includes(x.scheme)
const RULES = {
  pol: x => ['P1', 'P2', 'RSS', 'P1/P2', 'P2/P1'].includes(x),
  ctype: x => ['abs', 'rel', 'relInput'].includes(x), labelAbs: bool, gainOffset: db, refDb: db,
  pathLoss: x => ['none', 'relative', 'absolute'].includes(x),
  whitDens: x => Number.isInteger(x) && within(x, 1, 10),
  lineWidth: x => within(x, 0.1, 8), lineStyle: dash, lineAlpha: alpha, line: bool, fill: bool, alpha,
  v: db, name: x => typeof x === 'string' && x.length <= 1024, generator, color: rgb, lineColor: rgb,
  dash: x => x === null || dash(x), width: x => x === null || within(x, 0.1, 8),
  fillAlpha: x => x === null || alpha(x), locked: bool, lineSet: bool,
  labelMode: x => ['single', 'interval'].includes(x), labelGap: x => within(x, 2, 200),
  showVal: bool, showBore: bool, showName: bool, showPeak: bool, labelWithName: bool, fontBold: bool,
  valColor: hex, nameColor: hex, boreColor: hex, peakColor: hex,
  valSize: x => within(x, 0.5, 128), nameSize: x => within(x, 0.5, 128),
  boreSize: x => within(x, 0.01, 128), peakSize: x => within(x, 0.5, 128)
}
function checkValues(o, keys) {
  valid(isRecord(o))
  for (const k of Object.keys(o)) valid(keys.includes(k) && RULES[k](o[k]), k)
}
export function defaultGenerator(st, peak) {
  return { start: st.ctype === 'abs' ? (Number.isFinite(peak) ? Math.floor(peak) - 1 : 50) : -1,
    step: -1, count: 5, scheme: 'jet' }
}
export function generatorOf(st, peak) {
  return generator(st.generator) ? { ...st.generator } : defaultGenerator(st, peak)
}
const project = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k]]))
const included = (keys, fields) => keys.filter(k => fields.includes(k))
export function selectFields(source, fields, disp = source.disp, peak = null) {
  valid(Array.isArray(fields) && fields.length && new Set(fields).size === fields.length && fields.every(k => ALL.includes(k)))
  const o = { kind: KIND, v: 2, fields: included(ALL, fields) }
  for (const k of included(TOP, fields)) o[k] = k === 'generator' ? generatorOf(source, peak) : source[k]
  const row = included(ROW, fields)
  if (row.length) {
    if (source.builtin) o.builtin = source.builtin
    else o.levels = source.levels.map(l => project(l, row))
  }
  const globals = included(GLOBAL, fields)
  if (globals.length) o.disp = project(disp, globals)
  return validateScheme(o)
}

export function validateScheme(o, allowBare = false) {
  valid(isRecord(o))
  if (allowBare && !own(o, 'kind') && !own(o, 'v')) o = { kind: KIND, v: 1, ...o }
  valid(o.kind === KIND && [1, 2].includes(o.v))
  const legacy = o.v === 1
  const { kind, v, fields, builtin, levels, disp, ...rest } = o
  checkValues(rest, TOP)
  if (own(o, 'disp')) checkValues(disp, GLOBAL)
  if (own(o, 'levels')) valid(Array.isArray(levels) && levels.length <= 4096)
  if (legacy) {
    valid(!own(o, 'fields') && !own(o, 'builtin'))
    // 旧方案允许单档缺键，忽略历史投影拖动偏移，缺省样式沿用目标。
    const rows = (levels || []).map(l => {
      valid(isRecord(l))
      const { labelT, labelOffsets, ...row } = l
      valid(labelT == null || alpha(labelT))
      checkValues(row, ROW)
      valid(own(row, 'v'))
      return row
    })
    const present = [...Object.keys(rest), ...Object.keys(disp || {}), ...ROW.filter(k => rows.length && rows.every(l => own(l, k)))]
    return selectFields({ ...rest, levels: rows, disp }, present)
  }
  valid(Array.isArray(fields) && fields.length > 0 && fields.length <= ALL.length && new Set(fields).size === fields.length && fields.every(k => ALL.includes(k)))
  const allowed = included(TOP, fields), globals = included(GLOBAL, fields), row = included(ROW, fields)
  valid(allowed.length === Object.keys(rest).length && allowed.every(k => own(rest, k)))
  valid(!!globals.length === own(o, 'disp') && Object.keys(disp || {}).length === globals.length && globals.every(k => own(disp, k)))
  valid(!!row.length === (own(o, 'levels') || own(o, 'builtin')))
  if (own(o, 'builtin')) valid(!own(o, 'levels') && BUILTINS.includes(builtin) && row.every(k => STYLE.includes(k)))
  for (const r of levels || []) {
    checkValues(r, row)
    valid(row.length === Object.keys(r).length)
  }
  return JSON.parse(JSON.stringify(o))
}

export function builtinScheme(id) {
  const report = id === 'report', contrast = id === 'contrast', minimal = id === 'minimal'
  return selectFields({ builtin: id, line: true, fill: !minimal && !report, alpha: contrast ? 0.7 : 0.48,
    lineAlpha: 1, lineStyle: 'solid', lineWidth: minimal ? 1 : contrast ? 2.4 : 1.6 }, DEFAULT_FIELDS)
}

// 内置配色使用目标表实际档数，并按目标值排序，避免固定档数截断。
function presetRows(id, levels) {
  const colors = schemeColorsRGB(id === 'report' ? 'gray' : id === 'standard' ? 'jet' : 'turbo', levels.length)
  const rows = []
  levels.map((l, i) => i).sort((a, b) => levels[a].v - levels[b].v).forEach((idx, i) => {
    const color = rgbCss(colors[i])
    const lineColor = id === 'report' ? 'rgb(24,24,24)' : id === 'minimal' ? 'rgb(0,169,206)' :
      id === 'contrast' ? ['rgb(0,255,255)', 'rgb(255,255,0)', 'rgb(255,80,80)', 'rgb(255,255,255)'][i % 4] : color
    rows[idx] = { color, lineColor, dash: id === 'report' ? ['solid', 'dash', 'dot', 'dashdot'][i % 4] : null,
      width: null, fillAlpha: null, locked: id !== 'standard', lineSet: id !== 'standard' }
  })
  return rows
}

// 绝对与输入参考先统一到绝对 dB，峰值相对档只与峰值相对档比较；按出现次序一一消费。
function matches(rows, reference) {
  const slots = new Map()
  const mode = reference?.ctype
  const offset = mode === 'relInput' ? reference.refDb : 0
  if (!mode || !Number.isFinite(offset)) return () => -1
  const eps = 1e-6
  rows.forEach(({ v }, i) => {
    const key = Math.floor((v + offset) / eps)
    if (!slots.has(key)) slots.set(key, [])
    slots.get(key).push(i)
  })
  return (v, cfg) => {
    if ((mode === 'rel') !== (cfg.ctype === 'rel')) return -1
    const value = v + (cfg.ctype === 'relInput' ? cfg.refDb : 0)
    const key = Math.floor(value / eps)
    let best = Infinity, pos, bucket
    for (const k of [key - 1, key, key + 1]) {
      const group = slots.get(k)
      const j = group?.findIndex(i => Math.abs(rows[i].v + offset - value) <= eps)
      if (j >= 0 && group[j] < best) { best = group[j]; bucket = group; pos = j }
    }
    if (!bucket) return -1
    bucket.splice(pos, 1)
    return best
  }
}

export function makeOperation(source, fields, match = 'order') {
  valid(['order', 'value'].includes(match))
  const scheme = selectFields(source, fields)
  const op = { scheme, match }
  if (match === 'value' && !fields.includes('v') && fields.some(k => ROW.includes(k))) {
    valid(source.levels && source.levels.every(l => db(l.v)) && RULES.ctype(source.ctype))
    valid(source.ctype !== 'relInput' || db(source.refDb))
    op.reference = { values: source.levels.map(l => l.v), ctype: source.ctype }
    if (source.ctype === 'relInput') op.reference.refDb = source.refDb
  }
  return op
}
export function restoreOperation(op) {
  valid(isRecord(op) && ['order', 'value'].includes(op.match))
  const scheme = validateScheme(op.scheme)
  if (!op.reference) return makeOperation(scheme, scheme.fields, op.match)
  const { values, ctype, refDb } = op.reference
  valid(Array.isArray(values) && values.length === scheme.levels?.length)
  return makeOperation({ ...scheme, ctype, refDb: refDb ?? scheme.refDb, levels: scheme.levels.map((l, i) => ({ ...l, v: values[i] })) }, scheme.fields, op.match)
}

// 只写选中的字段。复制值时按新档值保留同档的目标样式与目标标签位置，新增档使用 jet。
export function patchContours(cfg, { scheme: src, match, reference }, levelsFromValues) {
  const before = { ctype: cfg.ctype, refDb: cfg.refDb }
  for (const k of included(TOP, src.fields)) cfg[k] = k === 'generator' ? { ...src[k] } : src[k]
  const cols = included(ROW, src.fields)
  if (!cols.length) return
  const old = cfg.levels
  const rows = src.builtin ? presetRows(src.builtin, old) : src.levels
  if (cols.includes('v')) {
    const previous = matches(old, before)
    cfg.levels = levelsFromValues(rows.map(l => l.v)).map((l, i) => {
      const j = previous(l.v, cfg)
      return { ...l, ...(j >= 0 ? old[j] : {}), ...project(rows[i], cols) }
    })
    return
  }
  const index = match === 'value' ? matches(reference.values.map(v => ({ v })), reference) : null
  for (let i = 0; i < old.length; i++) {
    const j = index ? index(old[i].v, cfg) : i
    if (rows[j]) Object.assign(old[i], project(rows[j], cols))
  }
}
