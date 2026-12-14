// ODM XML 流式读取，OMM 和 OEM 共用。禁止 DTD、外部实体和静默拼接破损节点。
// 只按局部名匹配，兼容既有库中未声明前缀的 NDM 片段。saxes 不请求外部资源。
'use strict'

function readOrbitXml(src, open, close) {
  if (src.length > 64 * 1024 * 1024) throw new Error('星历 XML 超过 64 Mi 字符')
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(src)) throw new Error('星历 XML 禁止 DTD 和实体声明')
  const { SaxesParser } = require('saxes')
  const reader = new SaxesParser()
  const stack = []
  reader.on('opentag', n => {
    if (stack.length >= 32) throw new Error('星历 XML 嵌套过深')
    const tag = { key: n.name.split(':').at(-1), attrs: n.attributes, line: reader.line, text: '' }
    open(tag, stack.at(-1)?.key)
    stack.push(tag)
  })
  const chars = s => { if (stack.length) stack.at(-1).text += s }
  reader.on('text', chars)
  reader.on('cdata', chars)
  reader.on('closetag', () => {
    const tag = stack.pop()
    tag.text = tag.text.trim()
    close(tag, stack.at(-1)?.key)
  })
  reader.write(src).close()
}

module.exports = { readOrbitXml }
