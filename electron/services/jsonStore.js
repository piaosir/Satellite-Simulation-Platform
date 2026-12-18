// JSON 库文件的原子写 + 损坏回退（storage / customSats / coverageGxt 共用一份实现）。
// 单抽一处是因为这两件事必须成对：哪个库漏了原子写，它的下一次读就会把半截文件当成
// 「空库」，紧接着的写再拿空库整份覆盖 —— 旧数据就永久没了（盘上的 .gxt 还在，索引没了）。
const fs = require('fs')

// 预算库要求临时文件刷盘再替换。若本次读的是备份，主文件已不可信，不能再拿来轮换备份。
function writeJsonAtomic(f, val, space, { flush = false, fromBackup = false } = {}) {
  const tmp = f + '.tmp'
  const content = JSON.stringify(val, null, space)
  try {
    fs.writeFileSync(tmp, content, { flush })
    if (!fromBackup && fs.existsSync(f)) {
      // 备份也先暂存，避免磁盘空间不足时 copyFileSync 截断现有 .bak。
      const bak = f + '.bak'
      try {
        fs.copyFileSync(f, bak + '.tmp')
        fs.renameSync(bak + '.tmp', bak)
      } catch {
        try { fs.unlinkSync(bak + '.tmp') } catch { /* 备份尽力而为 */ }
      }
    }
    fs.renameSync(tmp, f)
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch { /* 保留原始异常 */ }
    throw e
  }
}

// 仅两份都不存在才是全新库。任一份损坏且另一份也不可用，都要让调用方拒绝覆盖。
function readJsonSafe(f, def, validate) {
  let corrupt = false
  for (const source of [f, f + '.bak']) {
    try {
      const value = JSON.parse(fs.readFileSync(source, 'utf8'))
      if (!validate || validate(value)) return { value, corrupt: false, fromBackup: source !== f }
      corrupt = true
    } catch (e) { if (e?.code !== 'ENOENT') corrupt = true }
  }
  return { value: def, corrupt, missing: !corrupt }
}

module.exports = { writeJsonAtomic, readJsonSafe }
