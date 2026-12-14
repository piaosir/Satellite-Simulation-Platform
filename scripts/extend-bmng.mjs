// 为已有 BMNG L0–L6 离线包追加 L7。按完整分幅重采样，全局取相邻像素，
// 跨赤道、分幅边界和 ±180° 的 gutter 都来自真正的邻片。运行前准备 .imagery-src/A1.jpg 等八幅图。
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../', import.meta.url))
const dir = path.join(root, 'resources/imagery/bmng')
const src = path.join(root, '.imagery-src')
const manifest = path.join(dir, 'meta.json')
const meta = JSON.parse(fs.readFileSync(manifest, 'utf8'))
if (meta.set !== 'bmng' || meta.maxZoom !== 6 || meta.tiles !== 4273 || meta.tile !== 512 || meta.gutter !== 1 || fs.existsSync(path.join(dir,'7'))) throw Error('Expected BMNG L0–L6')
const size = 20480, line = 3 * size
const stage = path.join(src, 'level7')
const names = ['A1','B1','C1','D1','A2','B2','C2','D2']
sharp.cache(false)
const temp = fs.mkdtempSync(path.join(src, 'bmng-'))
const files = []
try {
  for (const key of names) {
    const file = path.join(src, key)
    const image = sharp(file + '.jpg', {limitInputPixels: 500000000})
    const info = await image.metadata()
    if (info.width !== 21600 || info.height !== 21600) throw Error(key)
    const raw = path.join(temp, key + '.raw')
    const pixels = await image.resize(size, size).removeAlpha().toColourspace('srgb').raw().toBuffer()
    if (pixels.length !== line * size) throw Error('RGB ' + key)
    fs.writeFileSync(raw, pixels)
    files.push(fs.openSync(raw, 'r'))
  }
  sharp.concurrency(1)
  const stride = line * 4 + 6
  const band = Buffer.allocUnsafe(stride * 514)
  for (let row = 0; row < 80; row++) {
    for (let r = 0; r < 514; r++) {
      const y = Math.min(size*2-1, Math.max(0, row*512+r-1))
      const off = r*stride
      for (let c = 0; c < 4; c++) {
        const fd = files[c + (y >= size ? 4 : 0)]
        if (fs.readSync(fd,band,off+3+c*line,line,(y%size)*line) !== line) throw Error('Short row')
      }
      band.copy(band,off,off+stride-6,off+stride-3)
      band.copy(band,off+stride-3,off+3,off+6)
    }
    const folder = path.join(stage,String(row))
    fs.mkdirSync(folder,{recursive:true})
    let col = 0
    await Promise.all(Array.from({length:12},async()=>{
      while (col < 160) {
        const c = col++, pixels = Buffer.allocUnsafe(514*514*3)
        for (let r = 0; r < 514; r++) {
          const start = r*stride+c*512*3
          band.copy(pixels, r*514*3, start, start+514*3)
        }
        await sharp(pixels,{raw:{width:514,height:514,channels:3}}).jpeg({quality:90,chromaSubsampling:'4:4:4'}).toFile(path.join(folder,c+'.jpg'))
      }
    }))
    if ((row+1)%10===0) console.log('L7',row+1,'/ 80')
  }
} finally {
  for (const fd of files) fs.closeSync(fd)
  for (const name of names) fs.rmSync(path.join(temp, name + '.raw'), {force: true})
  fs.rmdirSync(temp)
}
delete meta.note
fs.writeFileSync(manifest+'.tmp',JSON.stringify({...meta,maxZoom:7,tiles:17073,qualityL7:90},null,2))
fs.renameSync(stage,path.join(dir,'7'))
fs.renameSync(manifest+'.tmp',manifest)
