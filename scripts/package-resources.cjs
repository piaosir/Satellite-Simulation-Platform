// 只在生成安装包期间替换 unpacked 下的副本。产物打完用同一解码器还原并核对
// 每个文件，既验证发布数据，也让 win-unpacked 仍能直接用于本地测试。
const path = require('node:path')
const {run} = require('../build/itu-codec.cjs')
const pending = new Set()

exports.afterPack = async ({appOutDir, electronPlatformName, targets}) => {
  if (electronPlatformName !== 'win32' || !targets.some(t => t.name === 'nsis')) return
  const resources = path.join(appOutDir, 'resources')
  const quality = Number(process.env.SATSIM_MAP_AVIF_QUALITY ?? 35)
  if (quality !== 0 && process.env.SATSIM_SKIP_IMAGERY !== '1') await encodeImagery(resources, quality)
  await run(resources, false)
  pending.add(resources)
}
exports.afterAllArtifactBuild = async () => {
  for (const resources of pending) {
    await run(resources, true)
    pending.delete(resources)
  }
  return []
}

// 仅转码构建目录中的副本。SATSIM_MAP_AVIF_QUALITY=0 时保留原始 JPEG。
// 不覆盖原文件内容：electron-builder 可能用硬链接复制资源。
async function encodeImagery(resources, quality) {
  const fs = require('node:fs/promises')
  const sharp = require('sharp')
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) throw Error('Invalid SATSIM_MAP_AVIF_QUALITY')
  const dir = path.join(resources, 'imagery', 'bmng')
  const manifest = path.join(dir, 'meta.json')
  const meta = JSON.parse(await fs.readFile(manifest, 'utf8'))
  const tiles = (await fs.readdir(dir, {recursive: true})).filter(f => f.endsWith('.jpg'))
  if (tiles.length !== meta.tiles || !tiles.length) throw Error('Incomplete bmng tiles')
  const concurrency = sharp.concurrency()
  sharp.concurrency(1)
  try {
    await Promise.all(Array.from({length: 12}, async () => {
      while (tiles.length) {
        const file = path.join(dir, tiles.pop())
        const output = file.slice(0, -4) + '.avif'
        const info = await sharp(file).avif({quality, effort: 3}).toFile(output)
        if (info.width !== meta.tile + 2 * meta.gutter || info.height !== info.width) throw Error('Invalid BMNG tile: ' + file)
        await fs.unlink(file)
      }
    }))
    await fs.writeFile(manifest + '.tmp', JSON.stringify({...meta, format: 'avif', avifQuality: quality}, null, 2))
    await fs.rename(manifest + '.tmp', manifest)
  } finally {
    sharp.concurrency(concurrency)
  }
}
exports.encodeImagery = encodeImagery
