// Selected SLA terms with their origin. Do not turn estimates into commitments.
const { Document, Packer } = require('docx')
const { paragraphStyles, characterStyles, defaultStyles, P, docTable, logoHeader, pageFooter, sectPage } = require('./reportContractDocx')
const { buildCompactReport } = require('./reportCompact')
const { wordReferences, referenceRows } = require('./references')

async function buildSlaDocx(model) {
  const brief = buildCompactReport({ ...model, kind: 'sla' }), doc = model.doc || {}
  const children = [P(brief.title, 'Title', { spacing: { before: 0, after: 140 } })]
  for (let i = 0; i < brief.meta.length; i += 3) {
    children.push(P(brief.meta.slice(i, i + 3).map((r) => r.label + ': ' + r.value).join('　　'), 'RptNote', { spacing: { before: 0, after: 60, line: 240 } }))
  }
  brief.tables.forEach((table, i) => {
    const repeated = table.title === brief.tables[i - 1]?.title
    if (brief.tables.length > 1) children.push(P(table.title + (repeated ? (model.lang === 'en' ? ' (continued)' : '（续）') : ''), 'RptH2', { spacing: { before: 100, after: 50, line: 260 } }))
    children.push(docTable(table.head, table.rows, { widths: table.widths, align: table.align, keyRows: table.groupRows, groupRows: table.groupRows }))
  })
  for (const note of brief.notes) children.push(P(note, 'RptNote', { spacing: { before: 60, after: 0, line: 240 } }))
  children.push(...wordReferences(referenceRows(model), model.lang === 'en', true))
  return Packer.toBuffer(new Document({
    creator: doc.org || '', title: brief.title, description: model.schemeText || '',
    styles: {
      default: defaultStyles(doc),
      paragraphStyles: paragraphStyles(doc), characterStyles: characterStyles(doc)
    },
    sections: [{ properties: sectPage(brief.landscape), headers: { default: logoHeader(doc.logo) }, footers: { default: pageFooter() }, children }]
  }))
}

module.exports = { buildSlaDocx }
