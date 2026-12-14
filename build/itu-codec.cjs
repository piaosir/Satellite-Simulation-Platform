// 仅用于构建和安装。格点预测和字节分平面可逆，运行时仍读取原版 ITU 文件。
// 安装器通过 ELECTRON_RUN_AS_NODE 在临时目录中执行，不要求用户另装 Node。
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { brotliCompressSync, brotliDecompressSync, constants, inflateSync } = require('node:zlib')
const { Worker, workerData, isMainThread } = require('node:worker_threads')
const { availableParallelism } = require('node:os')

// JPEG-LS 的中值边缘预测。所有运算按 int32 回绕，符号折叠后高位大多为 0。
function predict(values, planes, width, decode) {
  const n = values.length
  for (let i = 0; i < n; i++) {
    const a = i % width ? values[i - 1] : 0
    const b = i >= width ? values[i - width] : a
    const c = i >= width && i % width ? values[i - width - 1] : a
    const p = Math.max(Math.min(a, b), Math.min(Math.max(a, b), a + b - c))
    if (decode) {
      const u = planes[i] | planes[i+n] << 8 | planes[i+2*n] << 16 | planes[i+3*n] << 24
      values[i] = p + ((u >>> 1) ^ -(u & 1))
    } else {
      const d = values[i] - p
      const u = (d << 1) ^ (d >> 31)
      planes[i] = u
      planes[i+n] = u >>> 8
      planes[i+2*n] = u >>> 16
      planes[i+3*n] = u >>> 24
    }
  }
}

// [元素字节数, 列数, 小数倍率, 头长度]。浮点值只有在能完全往返时才转整数，
// 其他值（含 NaN 的原始位型、-0、P.836 高程）用哨兵和原始 8 字节保存。
const grids = {
  egm2008: [2, 4325], topo_v1: [2, 4324], p839_h0: [2, 241], p836_rho_v1: [2, 321],
  p453_nwet: [4, 481], p837_r001_v2: [4, 2881], p840_annual: [2, 1441],
  p453_pl: [8, 481, 1e7], p840_logn_v1: [8, 1441, 1000], p836_v2: [8, 321, 1e7, 128]
}

function grid(input, size, [bytes, width, scale, header = 0], decode) {
  const n = (size - header) / bytes
  if (!Number.isInteger(n) || n % width) throw Error('ITU grid shape')
  const values = new Int32Array(n)
  const data = decode ? Buffer.alloc(size) : input
  const encoded = decode ? input : Buffer.alloc(header + 4 * n + (scale ? size : 0))
  const planes = encoded.subarray(header, header + 4 * n)
  let extra = header + 4 * n
  if (decode) predict(values, planes, width, true)
  input.copy(decode ? data : encoded, 0, 0, header)
  const escape = -2147483648
  for (let i = 0, pos = header; i < n; i++, pos += bytes) {
    if (!scale) {
      if (decode) data.writeIntLE(values[i], pos, bytes)
      else values[i] = data.readIntLE(pos, bytes)
    } else if (!decode) {
      const x = data.readDoubleLE(pos)
      const v = Math.round(x * scale) | 0
      if (v !== escape && Object.is(v / scale, x)) values[i] = v
      else {
        values[i] = escape
        data.copy(encoded, extra, pos, pos + 8)
        extra += 8
      }
    } else if (values[i] === escape) {
      encoded.copy(data, pos, extra, extra + 8)
      extra += 8
    } else data.writeDoubleLE(values[i] / scale, pos)
  }
  if (!decode) predict(values, planes, width, false)
  if (decode && extra !== input.length) throw Error('ITU grid length')
  return decode ? data : encoded.subarray(0, extra)
}

// P.2145 v1：源文件按字段名字典序排列，先按实际概率取相邻层差分，
// 再在每张 48×48（末端 49）网格内做空间预测。mean/std 等独立字段不做层差分。
const pairs = []
for (const start of [1, 25, 50, 75]) {
  const order = [0,1,2,3,4,5,6,7,8,10,12,14,9,11,13,15,16,17,18,19,20,21]
  for (let i = 1; i < order.length; i++) pairs.push([start + order[i], start + order[i-1]])
}
function strip(input, y, decode) {
  const chunks = []
  const offsets = Buffer.alloc(31 * 4)
  let pos = offsets.length, cursor = 0
  offsets.writeUInt32LE(pos)
  for (let x = 0; x < 30; x++) {
    const width = x === 29 ? 49 : 48
    const cells = width * (y === 14 ? 49 : 48)
    const n = 102 * cells
    const values = new Int32Array(n)
    const planes = Buffer.alloc(n * 4)
    if (!decode) {
      const packed = input.subarray(input.readUInt32LE(4*x), input.readUInt32LE(4*x+4))
      const d = inflateSync(packed, { maxOutputLength: n * 4 })
      if (d.length !== n * 4) throw Error('P.2145 tile length')
      for (let i = 0; i < n; i++) {
        const diff = d[i] | d[i+n] << 8 | d[i+2*n] << 16 | d[i+3*n] << 24
        values[i] = diff + (i % width ? values[i-1] : 0)
      }
      for (let j = pairs.length - 1; j >= 0; j--) {
        const [a, b] = pairs[j]
        for (let i = 0; i < cells; i++) values[a*cells+i] -= values[b*cells+i]
      }
      predict(values, planes, width, false)
      chunks.push(planes)
    } else {
      predict(values, input.subarray(cursor, cursor + 4*n), width, true)
      cursor += 4*n
      for (const [a, b] of pairs) {
        for (let i = 0; i < cells; i++) values[a*cells+i] += values[b*cells+i]
      }
      for (let i = 0; i < n; i++) {
        const d = values[i] - (i % width ? values[i-1] : 0)
        planes[i] = d
        planes[i+n] = d >> 8
        planes[i+2*n] = d >> 16
        planes[i+3*n] = d >> 24
      }
      // Chromium/Node 的 zlib 可能输出不同字节。固定 pako 复现原始 Python zlib level 6。
      const chunk = deflate(planes, { level: 6 })
      chunks.push(chunk)
      pos += chunk.length
      offsets.writeUInt32LE(pos, 4*x+4)
    }
  }
  if (decode && cursor !== input.length) throw Error('P.2145 strip length')
  if (decode) chunks.unshift(offsets)
  return Buffer.concat(chunks)
}

function transform(name, input, size, decode) {
  const key = name.slice(0, -4)
  if (grids[key]) return grid(input, size, grids[key], decode)
  if (/^p2145\/(?:[0-9]|1[0-4])$/.test(key)) return strip(input, Number(key.slice(6)), decode)
  throw Error('Unknown ITU grid: ' + name)
}

// 以原始 app.asar 目录表为准，缺失、解码错误或哈希不符都中止安装。
function index(resources) {
  const fd = fs.openSync(path.join(resources, 'app.asar'), 'r')
  try {
    const prefix = Buffer.alloc(16)
    fs.readSync(fd, prefix)
    const length = prefix.readUInt32LE(12)
    if (!length || length > 64 * 1024 * 1024) throw Error('ASAR header length')
    const json = Buffer.alloc(length)
    fs.readSync(fd, json)
    const itu = JSON.parse(json).files.resources.files.itu.files
    const files = []
    for (const [prefix, dir] of [['', itu], ['p2145/', itu.p2145.files]]) {
      for (const [key, item] of Object.entries(dir)) {
        if (!key.endsWith('.bin')) continue
        if (!/^[a-z0-9_]+\.bin$/.test(key) || !item.unpacked || !item.integrity?.hash) throw Error('ITU index: ' + key)
        files.push({ name: prefix + key, size: item.size, hash: item.integrity.hash })
      }
    }
    if (files.length !== Object.keys(grids).length + 15) throw Error('Missing ITU grids')
    return files
  } finally { fs.closeSync(fd) }
}

function convert(dir, {name, size, hash}, decode) {
  const file = path.join(dir, name)
  const packed = file + '.br'
  const restoring = decode && fs.existsSync(packed)
  const raw = restoring
    ? transform(name, brotliDecompressSync(fs.readFileSync(packed), {maxOutputLength: 128 * 1024 * 1024}), size, true)
    : fs.readFileSync(file)
  if (raw.length !== size || createHash('sha256').update(raw).digest('hex') !== hash) throw Error('ITU SHA-256: ' + name)
  if (decode && !restoring) return
  const output = decode ? raw : brotliCompressSync(transform(name, raw, size, false), {
    params: { [constants.BROTLI_PARAM_QUALITY]: 8 }
  })
  const target = decode ? file : packed
  fs.writeFileSync(target + '.tmp', output, {flag:'wx'})
  fs.renameSync(target + '.tmp', target)
  fs.unlinkSync(decode ? packed : file)
}

async function run(resources, decode) {
  const dir = path.join(resources, 'app.asar.unpacked/resources/itu')
  const files = index(resources).sort((a,b) => b.size - a.size)
  const count = Math.min(4, availableParallelism())
  await Promise.all(Array.from({length: count}, (_, i) => new Promise((resolve, reject) => {
    const batch = files.filter((_, j) => j % count === i)
    const worker = new Worker(__filename, {workerData: {dir, batch, decode}})
    worker.on('error', reject)
    worker.on('exit', code => code ? reject(Error('ITU worker ' + code)) : resolve())
  })))
}

let deflate
if (!isMainThread) {
  const {dir, batch, decode} = workerData
  if (decode) ({deflate} = require(fs.existsSync(path.join(__dirname, 'pako_deflate.min.js')) ? './pako_deflate.min.js' : 'pako'))
  for (const item of batch) convert(dir, item, decode)
} else if (require.main === module) {
  process.noAsar = true
  run(process.argv[2], true).catch(err => { console.error(err); process.exitCode = 1 })
}
module.exports = {run}
