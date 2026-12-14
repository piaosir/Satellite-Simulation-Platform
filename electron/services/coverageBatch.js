'use strict'
// 大型覆盖导出不能把整星所有字符串堆进 file:saveMany。沿用其系统目录选择和导出回执，
// 按天线串行写入；目标路径只来自主进程的选目录结果，wx 防同名覆盖和符号链接穿越。
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { pipeline } = require('node:stream/promises')
const { markExported } = require('./exportedPaths')
const { dt, senderLang } = require('./dialogText')

function cleanStem(value) {
  const s = String(value || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim()
  const stem = Array.from(s).slice(0, 60).join('').replace(/[ .]+$/g, '') || 'antenna'
  return /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem) ? '_' + stem : stem
}

function createWriter(dir, { format, zip, stem, collision, lang }) {
  if (!['kml', 'gxt'].includes(format)) throw new Error('KML / GXT')
  const used = new Set()
  const duplicate = name => new Error((lang === 'en' ? 'Already exists: ' : '文件已存在：') + name)
  async function reserve(value, ext, insideZip) {
    const base = cleanStem(value)
    for (let i = 1; i <= 100000; i++) {
      const name = base + (i > 1 ? '_' + i : '') + '.' + ext
      const key = name.toLowerCase()
      if (i > 1 && collision === 'skip') throw duplicate(base + '.' + ext)
      if (used.has(key)) continue
      const target = path.join(dir, name)
      let fd
      if (!insideZip) {
        try { fd = await fs.open(target, 'wx') } catch (e) { if (e.code === 'EEXIST') continue; throw e }
      }
      used.add(key)
      return { name, target, fd }
    }
    throw duplicate(base)
  }
  let archive, archivePath, done, fatal, rejectEntry, count = 0
  async function startArchive() {
    const Zip = require('zip-stream')
    const stream = new Zip({ zlib: { level: 5 }, forceZip64: true })
    const { target, fd } = await reserve(stem || 'coverage', 'zip', false)
    archivePath = target
    archive = stream
    done = pipeline(stream, fd.createWriteStream()).catch(err => {
      fatal = err
      rejectEntry?.(err)
    })
  }
  async function write(name, bytes) {
    if (fatal) throw fatal
    if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error('Invalid coverage data')
    if (zip && !archive) await startArchive()
    const out = await reserve(name, format, zip)
    if (zip) {
      if (fatal) throw fatal
      try {
        await new Promise((resolve, reject) => {
          rejectEntry = reject
          archive.entry(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), { name: out.name }, err => err ? reject(err) : resolve())
        })
      } finally { rejectEntry = null }
    } else {
      try {
        try { await out.fd.writeFile(bytes) } finally { await out.fd.close() }
      } catch (e) { await fs.unlink(out.target).catch(() => {}); throw e }
      markExported(out.target)
    }
    count++
    return out.name
  }
  async function finish() {
    if (archive) {
      if (!fatal) archive.finalize()
      await done
      if (fatal || !count) await fs.unlink(archivePath).catch(() => {})
      if (fatal) throw fatal
      if (count) markExported(archivePath)
    }
    if (count) markExported(dir)
    return { dir, count, archivePath: count ? archivePath : null }
  }
  return { write, finish }
}

function registerCoverageBatch(ipcMain, { dialog, BrowserWindow }) {
  const sessions = new Map()
  ipcMain.handle('coverageBatch:begin', async (e, opts) => {
    const sender = e.sender
    const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(sender), {
      title: dt('选择输出目录', await senderLang(e, opts.lang)), properties: ['openDirectory', 'createDirectory']
    })
    if (canceled || !filePaths?.[0] || sender.isDestroyed()) return { canceled: true }
    const token = randomUUID(), dir = filePaths[0]
    const writer = createWriter(dir, opts)
    const onExit = () => { finish().catch(err => console.warn('coverageBatch', err.message)) }
    const s = { sender, writer, finish, current: null }
    async function finish() {
      if (!sessions.delete(token)) return
      sender.removeListener('destroyed', onExit)
      sender.removeListener('render-process-gone', onExit)
      sender.removeListener('did-start-loading', onExit)
      await s.current?.catch(() => {})
      return writer.finish()
    }
    sessions.set(token, s)
    sender.once('destroyed', onExit)
    sender.once('render-process-gone', onExit)
    sender.once('did-start-loading', onExit)
    return { token, dir }
  })
  function session(e, token) {
    const s = sessions.get(token)
    if (!s || s.sender !== e.sender) throw new Error('Invalid coverage export session')
    return s
  }
  ipcMain.handle('coverageBatch:write', async (e, token, stem, bytes) => {
    const s = session(e, token)
    if (s.current) throw new Error('Busy')
    try { return await (s.current = s.writer.write(stem, bytes)) } finally { s.current = null }
  })
  ipcMain.handle('coverageBatch:end', (e, token) => session(e, token).finish())
}

module.exports = { registerCoverageBatch, createWriter, cleanStem }
