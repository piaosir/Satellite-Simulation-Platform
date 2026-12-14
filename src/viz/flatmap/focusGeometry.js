// 等距圆柱的 WebGL 线直接读分片坐标。只有投影、填色、Canvas 回退或导出用到点列时才展开。
function points(ll, start, end) {
  const out = []
  for (let j = start; j < end; j++) out.push({ lat: ll[j * 2], lon: ll[j * 2 + 1] })
  return out
}

class FlatFocus {
  constructor(packed, index, sub, swath, swRings, swLines) {
    this.packed = packed
    this.index = index
    this.sub = sub
    this.swath = swath
    this.swRings = swRings
    this.swLines = swLines
  }
  get track() {
    const f = this.packed, i = this.index
    return this._track ??= points(f.trkLL, f.trkOff[i], f.trkOff[i + 1])
  }
  get footprint() {
    const f = this.packed, i = this.index
    if (f.fpOff[i] === f.fpOff[i + 1]) return null
    return this._footprint ??= points(f.fpLL, f.fpOff[i], f.fpOff[i + 1])
  }
}

// 分片的 2D 打包 → 平面图要的对象形态（只在平面图真在看时才走到这里）
export function flatGeomOf(shards) {
  const geom = [], subs = []
  for (const sh of shards) {
    const f = sh.flat
    if (!f) continue
    let sk = 0   // swSk 游标：逐星断面数−1 顺排
    for (let i = 0; i + 1 < f.trkOff.length; i++) {
      const la = f.sub[i * 2], lo = f.sub[i * 2 + 1]
      const sub = Number.isFinite(la) ? { lat: la, lon: lo } : null
      if (sub) subs.push(sub)
      // 轨迹面：横断面经纬块（每点 K+1 对 lat/lon）+ 逐步「非平移步」标志（切片填充用）+ 圆盘环（打转段与首尾端帽）
      //        + 轮廓折线（扫过区域的外边界，描边用）（见 focusSwath.swathFlatGeom）
      let swath = null, swRings = null, swLines = null
      const K = f.swK ? f.swK[i] : 0
      if (K > 0) {
        const m = K + 1, a0 = f.swOff[i] * 2, a1 = f.swOff[i + 1] * 2
        const ll = f.swLL.subarray(a0, a1), ns = Math.floor(ll.length / (m * 2)), nSt = Math.max(0, ns - 1)
        const skip = f.swSk ? f.swSk.subarray(sk, sk + nSt) : null
        sk += nSt
        swath = { K, ll, skip }
        const unpack = (off, pt, src) => {
          const out = []
          for (let r = off[i]; r < off[i + 1]; r++) {
            const pl = []
            for (let q = pt[r]; q < pt[r + 1]; q++) pl.push({ lat: src[q * 2], lon: src[q * 2 + 1] })
            out.push(pl)
          }
          return out
        }
        swRings = unpack(f.swRgOff, f.swRgPt, f.swRgLL)
        swLines = unpack(f.swLnOff, f.swLnPt, f.swLnLL)
      }
      geom.push(new FlatFocus(f, i, sub, swath, swRings, swLines))
    }
  }
  return { geom, subs }
}
