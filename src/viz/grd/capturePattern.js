// 非绘图任务仅解码场与峰值，不准备任何投影缓存。解析式与导入使用同一套物化方法。
import { parseGrd } from './parse.js'
import { materialize, parseRecord, isAnalyticText } from './gaussStk.js'
import { fieldDb } from './coverage.js'

export function decodePattern({ text, analytic }) {
  const model = analytic || isAnalyticText(text)
  const g = model ? materialize(parseRecord(text)) : parseGrd(text)
  const beams = g.sets.map(set => {
    const { XS, YS, XE, YE, NX, NY, P1, P2, c1re, c1im, c2re, c2im, an } = set
    const grid = { XS, YS, XE, YE, NX, NY }
    if (an) grid.exact = true
    const peakDb = +(an ? an.g0 : fieldDb(set, null, { pol: 'RSS' }).max).toFixed(3)
    return { grid, P1, P2, c1re, c1im, c2re, c2im, an, peakDb }
  })
  return { beams, model, meta: { igrid: g.igrid, icomp: g.icomp, ncomp: g.ncomp, beams: beams.length,
    peakDb: beams.reduce((m, b) => Math.max(m, b.peakDb), -Infinity) } }
}
