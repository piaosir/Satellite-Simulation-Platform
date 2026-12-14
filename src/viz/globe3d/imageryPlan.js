import { Frustum, Matrix4, Vector3 } from 'three'
import { cols, rows, res, tileClip } from '../imageryTiles.js'

const RAD = Math.PI / 180
export const IMAGE_RADIUS = 0.998

// 用局部东、北、径向的包围盒包住整块曲面。不能只测四角，尤其是跨赤道、极区和地平线。
function bounds(z, r, c) {
  const q = tileClip(z, r, c)
  const lat = (q.north - q.spanY / 2) * RAD, lon = (q.west + q.spanX / 2) * RAD
  const a = q.spanX * RAD / 2, b = q.spanY * RAD / 2
  const cos = Math.cos(lat), sin = Math.sin(lat)
  const x = Math.cos(lon), s = -Math.sin(lon)
  const up = new Vector3(cos * x, sin, cos * s)
  const maxCos = Math.cos(Math.max(0, Math.abs(lat) - b))
  const bend = maxCos * (1 - Math.cos(a))
  const sag = (1 - Math.cos(b) + cos * bend) * IMAGE_RADIUS / 2
  return {
    key: z + '/' + r + '/' + c, z, r, c,
    center: up.clone().multiplyScalar(IMAGE_RADIUS - sag),
    east: new Vector3(s, 0, -x).multiplyScalar(IMAGE_RADIUS * maxCos * Math.sin(a)),
    north: new Vector3(-sin * x, cos, -sin * s).multiplyScalar(IMAGE_RADIUS * (Math.sin(b) + Math.abs(sin) * bend)),
    radial: up.multiplyScalar(sag)
  }
}

function extent(t, n) {
  return Math.abs(n.dot(t.east)) + Math.abs(n.dot(t.north)) + Math.abs(n.dot(t.radial))
}

// L3 开始是完整四叉树。只细分与视锥、可见球冠都相交的块，预算优先给屏幕上像素最大的块。
// 跟随时相机可斜指地平线，因此用真实投影矩阵和每块最近的视深，不拿星下点代替屏幕中心。
export function createImageryPlanner() {
  const cache = new Map()
  const frustum = new Frustum(), vp = new Matrix4(), last = new Matrix4()
  const forward = new Vector3(), delta = new Vector3()
  let previous, lastHeight, lastZ, lastBudget

  return function plan(camera, height, maxZ, budget) {
    camera.updateMatrixWorld()
    vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    if (previous && last.equals(vp) && height === lastHeight && lastZ === maxZ && budget === lastBudget) return previous
    last.copy(vp); lastHeight = height; lastZ = maxZ; lastBudget = budget
    frustum.setFromProjectionMatrix(vp)
    camera.getWorldDirection(forward)
    const eye = camera.position
    const focal = height * camera.projectionMatrix.elements[5] / 2
    // 留半个网格的地平线余量，覆盖实际三角面与理想切平面的差异。
    const horizon = IMAGE_RADIUS ** 2 - eye.length() * 0.01
    function visible(z, r, c) {
      const id = z * 2 ** 24 + r * 4096 + c
      let t = cache.get(id)
      if (!t) {
        if (cache.size >= 4096) cache.delete(cache.keys().next().value)
        cache.set(id, t = bounds(z, r, c))
      }
      if (eye.dot(t.center) + extent(t, eye) < horizon) return null
      for (const p of frustum.planes) if (p.distanceToPoint(t.center) + extent(t, p.normal) < -1e-7) return null
      delta.subVectors(t.center, eye)
      const depth = forward.dot(delta)
      const nearest = Math.max(camera.near, depth - extent(t, forward))
      const error = focal * RAD * res(z) / nearest
      // 先加载视轴附近的瓦片，尤其是跨日期变更线时，行列号的先后与远近无关。
      return { key: t.key, z, r, c, error, priority: depth / delta.length() }
    }

    const leaves = []
    for (let r = 0; r < rows(3); r++) for (let c = 0; c < cols(3); c++) {
      const t = visible(3, r, c)
      if (t) leaves.push(t)
    }
    // 最多 160 片。满额时保留完整父片，不截断某一行，也不让远处的极区拖低全图档位。
    const refine = t => t.z < maxZ && t.error > 1
    const queue = leaves.filter(refine)
    while (queue.length) {
      let best = 0
      for (let i = 1; i < queue.length; i++) if (queue[i].error > queue[best].error) best = i
      const t = queue[best]
      queue[best] = queue[queue.length - 1]; queue.pop()
      const children = []
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        const child = visible(t.z + 1, t.r * 2 + j, t.c * 2 + i)
        if (child) children.push(child)
      }
      if (leaves.length - 1 + children.length > budget) continue
      leaves.splice(leaves.indexOf(t), 1, ...children)
      for (const child of children) if (refine(child)) queue.push(child)
    }
    const base = new Set(), detail = new Map()
    leaves.sort((a, b) => b.priority - a.priority)
    for (const t of leaves) {
      const shift = t.z - 2
      base.add('2/' + (t.r >> shift) + '/' + (t.c >> shift))
      if (maxZ > 2) detail.set(t.key, t)
    }
    return (previous = { base, detail })
  }
}
