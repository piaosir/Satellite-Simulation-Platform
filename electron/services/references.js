// 只从随包台账取链接。IPC 请求和报告快照均不能指定台账之外的目标。
const ledger = require('../../packages/core/data/standards.json')
const catalog = new Map([...ledger.standards, ...ledger.references].filter(s => s.links?.length).map(s => [s.id, s]))
const urls = new Set([...catalog.values()].flatMap(s => s.links.map(l => l.url)))
const isReferenceUrl = url => typeof url === 'string' && url.startsWith('https://') && urls.has(url)
const primaryUrl = id => catalog.get(id)?.links[0].url

// 一个编号可对应多份原文（如 3GPP TS + TR）。保留各自的目标和版号。
function referenceRows(model) {
  const source = model.kind === 'sla' ? model.refs || [] : (model.method?.refGroups || []).flatMap(g => g.items || [])
  const seen = new Set()
  const rows = []
  for (const r of source) {
    const item = catalog.get(r.sourceId || r.id)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    const links = item.links.map(l => ({
      name: item.links.length === 1 ? r.id : l.name, url: l.url
    }))
    rows.push({ links, title: r.title || item.title[model.lang === 'en' ? 'en' : 'zh'], use: r.use })
  }
  return rows
}

function wordLink(text, url, size) {
  const { TextRun, ExternalHyperlink } = require('docx')
  if (!isReferenceUrl(url)) return new TextRun({ text })
  return new ExternalHyperlink({ link: url, children: [
    new TextRun({ text, size, color: '285E8C', underline: { type: 'single' } })
  ] })
}

function wordReferences(rows, en, compact = false) {
  if (!rows.length) return []
  const { Paragraph, TextRun } = require('docx')
  const title = en ? 'Calculation references' : '计算依据'
  const linked = links => links.flatMap((l, i) => [
    ...(i ? [new TextRun('  ·  ')] : []), wordLink(l.name, l.url, compact ? 18 : undefined)
  ])
  if (compact) return [new Paragraph({ spacing: { before: 100, line: 240 },
    children: [new TextRun({ text: title + '　', size: 18, bold: true }), ...linked(rows.flatMap(r => r.links))] })]
  return [new Paragraph({ style: 'RptH2', text: title, keepNext: true }), ...rows.map(r =>
    new Paragraph({ style: 'RptNote', keepLines: true,
      children: [...linked(r.links), new TextRun('　' + (r.use || r.title))] }))]
}

// 简表与独立工具没有预算报告模型，直接按计算分支列出编号。
function referencesById(ids, lang) {
  return referenceRows({ lang, method: { refGroups: [{ items: ids.map(id => ({ id })) }] } })
}

function excelReference(cell, link, title) {
  cell.value = { text: link.name, hyperlink: link.url, tooltip: title?.slice(0, 250) }
  cell.font = { name: 'Times New Roman', size: 10, color: { argb: 'FF285E8C' }, underline: true }
  cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true }
}

// 保留原表的列数、排序和打印范围。第 1 列是题名，右侧为可点击的编号。
function appendExcelReferences(ws, rows, en) {
  if (!rows.length) return
  const last = Math.min(6, ws.columnCount)
  let n = ws.rowCount + 2
  ws.mergeCells(n, 1, n, last)
  const heading = ws.getCell(n, 1)
  heading.value = en ? 'References' : '引用文献'
  heading.font = { name: '仿宋_GB2312', size: 12, bold: true, color: { argb: 'FF000080' } }
  ws.getRow(n).height = 21
  ws._engineeringKeep?.push([n, n + 1])
  const mid = Math.max(1, Math.floor(last / 2))
  const { wrapCount } = require('./reportAutofit')
  const width = (first, end) => ws.columns.slice(first - 1, end).reduce((a, c) => a + (c.width || 9), 0)
  for (const row of rows) for (const link of row.links) {
    n++
    if (mid > 1) ws.mergeCells(n, 1, n, mid)
    if (last > mid + 1) ws.mergeCells(n, mid + 1, n, last)
    const a = ws.getCell(n, 1)
    a.value = row.title
    a.font = { name: '宋体', size: 10 }
    a.alignment = { vertical: 'middle', wrapText: true }
    excelReference(ws.getCell(n, mid + 1), link, row.use || row.title)
    ws.getRow(n).height = 3 + 15 * Math.max(1, wrapCount(row.title, 10, width(1, mid)), wrapCount(link.name, 10, width(mid + 1, last)))
  }
}

module.exports = { isReferenceUrl, primaryUrl, referenceRows, referencesById, wordLink, wordReferences, appendExcelReferences }
