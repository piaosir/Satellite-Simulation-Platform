// 一片聚焦卫星在某个时刻的完整几何：星历 → 轨道圈/星下点轨迹/覆盖圈 → 场景顶点缓冲。
//
// ★ 这份代码【主线程与 Worker 跑的是同一份】：Worker 只是在外面套了一层 onmessage（见 focusGeomWorker.js），
//   池子在拿不到 Worker 时就地同步调它（见 focusGeomPool.js）。所以不存在「两套实现漂移」这个隐患 ——
//   几何原语来自 globe3d/focusLanes.js，覆盖圈口径来自 focusFootprint.js，轨道圈/轨迹缓存来自 focusGeomCache.js。
// ★ 分片必须稳定：同一颗星恒落在同一片上，轨道圈缓存与星下点环形缓冲才立得住（池子按 key 哈希分片）。
// ★ 出参一律是 Float32Array（连同底层 buffer 一起 transfer 回主线程，零拷贝），主线程只管上传。
import sat from './satellite.js'
import { posAt, periodMinOf, validSpan } from './satPos.js'   // 取位的唯一入口（satrec 与星历点序列两种传播体都走它）
import { createFocusGeomCache, ringSegments } from './focusGeomCache.js'
import { footprintRing } from './focusFootprint.js'
import { swathK, swathSamples, groundMotion, buildSwath, emitSwath3D, swathFlatGeom } from './focusSwath.js'
import { llaToVec, pushDashed, densifyArc, footprintFill, emitCone, createSink, LIFT, RE } from '../globe3d/focusLanes.js'

export function createShard() {
  return { recs: new Map(), list: [], cache: createFocusGeomCache(), hint: new Map() }
}
// msg: { keys:[key...], add:[{key, rec, cc, color}], primary: key|null }
// 只在选中集/主选变化时调一次；satrec 只在头一次见到这颗星时传（结构化克隆，实测 102 个字段全数值/字符串、克隆后推演逐位一致）
export function syncShard(st, msg) {
  if (msg.add) for (const a of msg.add) st.recs.set(a.key, { rec: a.rec, cc: !!a.cc, color: a.color })
  st.list = []
  for (const k of msg.keys) { const e = st.recs.get(k); if (e) st.list.push({ key: k, rec: e.rec, cc: e.cc, color: e.color, primary: k === msg.primary }) }
  const keep = new Set(msg.keys)
  for (const k of [...st.recs.keys()]) if (!keep.has(k)) st.recs.delete(k)
  st.cache.retain(keep)
}

const sink = (st, k) => createSink(Math.max(1024, st.hint.get(k) || 0))
const done = (st, k, s) => { st.hint.set(k, s.n); return { n: s.n, buf: s.a.buffer } }

// p: { tMs, gmst, ccTMs, ccGmst, lod:{samples,stepDeg,fpSeg}, per, spanMs(时长档 >0，否则按 per×周期),
//      ring:{on, tMs, gmst, rebuild}, fp:{mode,beamDeg,elevDeg}, style:{...}, want2d, want3d? }
export function computeTick(st, p) {
  const n = st.list.length
  const S = p.style
  // 只看平面图时不分配球面顶点流。未传 want3d 的调用端仍保留原来的双端结果。
  const globe = p.want3d !== false
  const lane = (key) => globe ? sink(st, key) : null
  const orb = lane('orb'), orbP = lane('orbP'), trk = lane('trk')
  const fp = lane('fp'), gen = lane('gen'), fill = lane('fill'), cone = lane('cone'), swa = lane('swath')
  // 点层（在轨点 / 星下点图标 / 高亮环）也在这儿分好桶：主线程收到的就是可以直接建 BufferGeometry 的顶点流，
  // 逐颗建对象那一步彻底没有了 —— 那正是取消颗数上限后第一个会塌的地方。
  const dots = new Map()                          // 'px|色' -> sink
  const dotOf = (px, tint) => { const k = px + '|' + tint; let d = dots.get(k); if (!d) { d = { px, tint, s: createSink(1024) }; dots.set(k, d) } return d.s }
  const sub = lane('sub'), hl = lane('hl'), hlP = lane('hlP')
  // 星下点经纬曾在这里另出一份 Float32Array(n×2) 回传，但两个渲染端都不读它
  //（3D 收的是顶点 sub/hl/hlP，2D 收的是下面 f2.sub）—— 每拍白算白传，已删。
  let bMaxDeg = null, clampText = null
  // 2D 平面图要的经纬折线（只在平面图真在看时才打包 —— 不看时打了也是白打）
  // 轨迹面的 2D 打包：swK/swOff/swLL 逐星断面经纬；swSk 逐步「非平移步」标志（按各星断面数−1 顺排）；
  // 圆盘环两级偏移 swRgOff（逐星起始环号）/ swRgPt（逐环起始点号）→ swRgLL；轮廓折线同样两级 swLnOff / swLnPt → swLnLL
  const f2 = p.want2d ? { trkOff: [0], trkLL: [], fpOff: [0], fpLL: [], sub: [], swK: [], swOff: [0], swLL: [], swSk: [], swRgOff: [0], swRgPt: [0], swRgLL: [], swLnOff: [0], swLnPt: [0], swLnLL: [] } : null
  for (let i = 0; i < n; i++) {
    const e = st.list[i]
    const rec = e.rec
    const tMs = e.cc ? p.ccTMs : p.tMs, g = e.cc ? p.ccGmst : p.gmst
    const t = new Date(tMs)
    let pv = null
    pv = posAt(rec, t)
    if (!pv || !pv.position) { if (f2) { f2.trkOff.push(f2.trkLL.length / 2); f2.fpOff.push(f2.fpLL.length / 2); f2.sub.push(NaN, NaN); f2.swK.push(0); f2.swOff.push(f2.swLL.length / 2); f2.swRgOff.push(f2.swRgPt.length - 1); f2.swLnOff.push(f2.swLnPt.length - 1) } continue }
    const gd = sat.eciToGeodetic(pv.position, g)
    const lat = sat.degreesLat(gd.latitude), lon = sat.degreesLong(gd.longitude), h = gd.height
    // 星下点图标（贴地 ×1.0012，与 setFocusSatLLA 逐字同口径）+ 金色高亮环（套在星本体上，主选大一档）
    if (globe && S.subOn) { const v = llaToVec(lat, lon, 0).multiplyScalar(1.0012); sub.push3(v.x, v.y, v.z) }
    if (globe && S.ringOn) { const v = llaToVec(lat, lon, h); (e.primary ? hlP : hl).push3(v.x, v.y, v.z) }
    // ① 轨道圈：惯性系里那条闭合曲线，逐拍只差个地球转角 → 缓存 + 整组旋转
    if (globe && p.ring.on) {
      const lla = st.cache.ring(e.key, rec, p.ring.tMs, p.ring.gmst, ringSegments(rec, p.lod.samples), p.lod.stepDeg, p.ring.rebuild)
      if (lla && lla.length > 1 && p.ring.build) {
        const out = e.primary ? orbP : orb
        pushDashed(out, lla.map((q) => llaToVec(q.lat, q.lon, q.altKm || 0)), S.orbDash)
      }
    }
    // ② 星下点轨迹：环形缓冲，逐拍只补窗口两端（头点＝上面刚算好的星下点，白送）
    //    「轨迹面」档：同一条轨迹的每个采样点各出一条横断面（缓存在点上，口径签名对不上才重算；头尾两点每拍新算），
    //    轮廓走 trk 线通道（与轨迹线同一份样式），带面与端帽 / 圆盘走 swath 面通道。
    let track = null, sw = null, K = 0
    const swathOn = S.trkOn && S.trkMode === 'swath'
    if (S.trkOn) {
      // 周期：satrec → 2π/no；星历点序列表 → 表内升交点估计（原来直接读 rec.no，表上没有这个字段
      // 得到 NaN，spanMs / dtMs 全是 NaN，轨迹一根都画不出来）
      const periodMin = periodMinOf(rec)
      const sp = validSpan(rec)
      // 长度：时长档（p.spanMs > 0）全体同一段；圈数档各星按自己的周期 × p.per；
      // 估不出周期的星历星没有「圈」可言，按表的整段长度给 —— 表本身就是轨迹
      const spanMs = p.spanMs > 0 ? p.spanMs : (periodMin > 0 ? periodMin * p.per * 60000 : (sp ? sp.t1 - sp.t0 : 0))
      // 节拍：有周期按周期 / 采样数，否则按整段 / 采样数
      const dtMs = (periodMin > 0 ? periodMin * 60000 : spanMs) / p.lod.samples
      const gm = groundMotion(pv, g)
      track = st.cache.track(e.key, rec, tMs, spanMs, dtMs, p.lod.stepDeg,
        { tMs, t, lat, lon, h, az: gm.az, gs: gm.gs, hd: gm.hd })
      if (swathOn && track.length > 1) {
        K = swathK(Math.max(h, (rec.alta > 0 ? rec.alta : 0) * RE), p.fp)   // 按远地点高度定横向分段（rec.alta 以地球半径为单位）
        // 横断面（两臂倾角取相邻采样点割线、根号拐点补点并断开；缓存挂在轨迹点上，见 focusSwath.swathSamples）
        const ss = swathSamples(track, p.fp, K)
        // 定向分段 + 打转段圆盘 + 首尾端帽 + 按覆盖判据裁出的轮廓（见 focusSwath.buildSwath）；
        // 覆盖圈层开着时当前时刻那只端帽的弧由覆盖圈线自己描
        sw = buildSwath(ss.pts, ss.secs, K, p.fp, p.lod.fpSeg, { fpOn: S.fpOn, brk: ss.brk })
        if (globe) emitSwath3D(sw, { edge: trk, fill: S.trkFillOn ? swa : null, dash: S.trkDash })
      } else if (globe && track.length > 1) {
        // densifyArc：贴地线的直弦在节拍降档后会沉进地球（见 focusLanes.js 那段），满细节时不补一个点
        // 顶点挂在轨迹点上（_tv）：网格点与细分点是环形缓冲里原样复用的对象、经纬不再变，只有头尾两点每拍新建 ——
        // 长轨迹（几百圈、几万点）逐拍不再新建几万个 Vector3（原先 GC 占这一支的两成多）；点列数组也按分片复用
        const tv = st.tv || (st.tv = [])
        tv.length = track.length
        for (let j = 0; j < track.length; j++) { const q = track[j]; tv[j] = q._tv || (q._tv = llaToVec(q.lat, q.lon, LIFT)) }
        pushDashed(trk, densifyArc(tv), S.trkDash)
      }
    }
    // ③ 覆盖圈（波束角 / 最低仰角两种口径）+ 圈内填充 + 覆盖锥
    const ecf = sat.eciToEcf(pv.position, g)
    const lim = e.primary ? {} : null
    const ring = (S.fpOn || S.coneOn) ? footprintRing([ecf.x, ecf.y, ecf.z], h, p.lod.fpSeg, p.fp, lim) : null
    if (lim && lim.bMaxDeg != null) { bMaxDeg = lim.bMaxDeg; clampText = lim.clampText }
    let rv = null
    if (globe && ring && ring.length > 1) {
      rv = ring.map((q) => llaToVec(q.lat, q.lon, LIFT))
      if (S.fpOn) {
        pushDashed(fp, densifyArc(rv), S.fpDash)   // 补密只给【线】：填充/锥面各自有同款补密，rv 原样传下去
        if (S.fillOn) footprintFill(rv, { lat, lon }, fill)
      }
      // 锥面 + 母线：与跟随主星的近场（globe3d/followFocus.js）同一份 emitCone
      if (S.coneOn && h > 0) emitCone(llaToVec(lat, lon, h), rv, S, cone, gen)
    }
    // ④ 在轨点
    if (globe && S.dotOn) {
      const v = llaToVec(lat, lon, h || 0)
      dotOf(e.primary ? S.dotPx : Math.max(2, S.dotPx - 2), e.color).push3(v.x, v.y, v.z)
    }
    if (f2) {
      if (track) for (const q of track) { f2.trkLL.push(q.lat, q.lon) }
      f2.trkOff.push(f2.trkLL.length / 2)
      if (ring) for (const q of ring) { f2.fpLL.push(q.lat, q.lon) }
      f2.fpOff.push(f2.fpLL.length / 2)
      f2.sub.push(lat, lon)
      // 轨迹面：定向后的横断面经纬（每点 (K+1) 对 lat/lon）+ 逐步标志 + 圆盘环 + 轮廓折线，
      // 平面图按平移步围切片、其余由圆盘（含端帽）兜，轮廓照描
      if (sw) {
        const fg = swathFlatGeom(sw)
        const ll = fg.swath.ll
        for (let a = 0; a < ll.length; a++) f2.swLL.push(ll[a])
        for (let a = 0; a < fg.swath.skip.length; a++) f2.swSk.push(fg.swath.skip[a])
        f2.swK.push(K)
        for (const ring of fg.swRings) { for (const q of ring) f2.swRgLL.push(q.lat, q.lon); f2.swRgPt.push(f2.swRgLL.length / 2) }
        for (const pl of fg.swLines) { for (const q of pl) f2.swLnLL.push(q.lat, q.lon); f2.swLnPt.push(f2.swLnLL.length / 2) }
      } else f2.swK.push(0)
      f2.swRgOff.push(f2.swRgPt.length - 1)
      f2.swLnOff.push(f2.swLnPt.length - 1)
      f2.swOff.push(f2.swLL.length / 2)
    }
  }
  const out = { n, bMaxDeg, clampText }
  if (globe) Object.assign(out, {
    orb: done(st, 'orb', orb), orbP: done(st, 'orbP', orbP), trk: done(st, 'trk', trk),
    fp: done(st, 'fp', fp), gen: done(st, 'gen', gen), fill: done(st, 'fill', fill), cone: done(st, 'cone', cone), swath: done(st, 'swath', swa),
    sub: done(st, 'sub', sub), hl: done(st, 'hl', hl), hlP: done(st, 'hlP', hlP),
    dots: [...dots.values()].map((d) => ({ px: d.px, tint: d.tint, n: d.s.n, buf: d.s.a.buffer }))
  })
  if (f2) out.flat = { trkOff: new Int32Array(f2.trkOff), trkLL: new Float32Array(f2.trkLL), fpOff: new Int32Array(f2.fpOff), fpLL: new Float32Array(f2.fpLL), sub: new Float32Array(f2.sub), swK: new Int32Array(f2.swK), swOff: new Int32Array(f2.swOff), swLL: new Float32Array(f2.swLL),
    swSk: new Uint8Array(f2.swSk), swRgOff: new Int32Array(f2.swRgOff), swRgPt: new Int32Array(f2.swRgPt), swRgLL: new Float32Array(f2.swRgLL),
    swLnOff: new Int32Array(f2.swLnOff), swLnPt: new Int32Array(f2.swLnPt), swLnLL: new Float32Array(f2.swLnLL) }
  return out
}
// 这次结果里所有可 transfer 的底层缓冲（postMessage 第二参用）
export function transfersOf(r) {
  const t = r.orb ? [r.orb.buf, r.orbP.buf, r.trk.buf, r.fp.buf, r.gen.buf, r.cone.buf, r.fill.buf, r.swath.buf,
    r.sub.buf, r.hl.buf, r.hlP.buf] : []
  for (const d of r.dots || []) t.push(d.buf)
  if (r.flat) t.push(r.flat.trkOff.buffer, r.flat.trkLL.buffer, r.flat.fpOff.buffer, r.flat.fpLL.buffer, r.flat.sub.buffer, r.flat.swK.buffer, r.flat.swOff.buffer, r.flat.swLL.buffer,
    r.flat.swSk.buffer, r.flat.swRgOff.buffer, r.flat.swRgPt.buffer, r.flat.swRgLL.buffer, r.flat.swLnOff.buffer, r.flat.swLnPt.buffer, r.flat.swLnLL.buffer)
  return t
}
