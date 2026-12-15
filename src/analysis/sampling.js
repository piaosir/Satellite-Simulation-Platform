import { gridDir, project, sampleBeamAtEcef, perturbSpacecraft, refinedPeakDb, axialRatioDb, isAxis } from '../viz/grd/coverage.js'
import { perfXpolDb, scalarPattern } from '../viz/grd/usePerfTable.js'
import { geodeticToEcef, geodeticUp } from '../viz/wgs84.js'
import { AP_MODEL } from '../viz/grd/apertureModel.js'

export const lowerIsBetter = key => ['atten', 'ar', 'slope'].includes(key)
export const powerMetric = key => ['dir','gain','param','rel','eirp','gt','pfd'].includes(key)
export const unitOf = key => ({dir:'dBi', gain:'dBi', eirp:'dBW', gt:'dB/K', pfd:'dBW/m²', slope:'dB/°'})[key] || 'dB'
export const hasVector = (ctx, b) => !scalarPattern(ctx.meta,b) && [1,2,3,4].includes(ctx.icomp) &&
  (b.an ? b.an.kind === AP_MODEL : !!(b.c1re && b.c2re && b.c1im && b.c2im))
export function readyMetric(metric, options) {
  if (['gain','eirp','gt','pfd'].includes(metric) && !(options.efficiency > 0 && options.efficiency <= 100)) return false
  if (metric === 'gt') return Number.isFinite(options.temperature) && options.temperature > 0
  if (metric === 'eirp' || metric === 'pfd') return Number.isFinite(options.txDbw)
  return true
}

function peakLocation(beam, ctx, pol) {
  const { grid:g, an } = beam
  if (an && (pol==='RSS' || ((!an.cp || an.basis==='circ') && pol==='P'+(an.coSlot||1)))) {
    return project(gridDir(6, an.az, an.el),ctx.basis)
  }
  let best = 0, index = -1
  function at(i){
    const a = beam.P1[i], b = beam.P2[i]
    return pol === 'P2' ? b : pol === 'P1' ? a : pol==='P1/P2' ? (b>0?a/b:0) : pol==='P2/P1' ? (a>0?b/a:0) : a+b
  }
  for (let i=0;i<g.NX*g.NY;i++) {
    const p=at(i)
    if (p > best) { best=p; index=i }
  }
  if (index < 0) return null
  function refine(i,n,stride) {
    if(!i||i===n-1)return i
    const l=at(index-stride),r=at(index+stride),q=2*best-l-r
    return q>0?i+(r-l)/(2*q):i
  }
  const d = gridDir(ctx.igrid,g.XS+refine(index%g.NX,g.NX,1)*(g.XE-g.XS)/(g.NX-1),
    g.YS+refine(Math.floor(index/g.NX),g.NY,g.NX)*(g.YE-g.YS)/(g.NY-1))
  return d && project(d, ctx.basis)
}

// All physical samples intentionally use the original performance-table interpolant.
// Whittaker oversampling changes the contour mesh, not the underlying measurement.
// 不把损坏的网格混入联合覆盖。空白站点可能位于有效方向图之外，与整个波束数据缺失分开判定。
export function usableBeam(ctx,b) {
  const g=b?.grid, B=ctx?.basis
  if (!B || !ctx.meta || typeof ctx.settings?.pol!=='string' || !ctx.settings.pol ||
      ![B.S,B.x,B.y,B.z].every(isAxis) ||
      ![1,4,5,6,7,9,10].includes(ctx.igrid) || !g || !Number.isInteger(g.NX) || !Number.isInteger(g.NY) ||
      g.NX<2 || g.NY<2 || ![g.XS,g.XE,g.YS,g.YE].every(Number.isFinite) || g.XS===g.XE || g.YS===g.YE) return false
  if (b.an) return true
  const fields=b.c1re?[b.c1re,b.c1im,b.c2re,b.c2im]:[b.P1,b.P2]
  return fields.every(a=>a?.length===g.NX*g.NY)
}

export function makeSampler({ beams, metric, options = {}, best, regionMode, failures }) {
  if (failures?.length) { best=false; regionMode='individual' }
  let prevLon, prevLat, point, normal
  const singles = beams.map(({id,name,ctx,bm}) => {
    const {basis:B,settings:s,igrid,icomp} = ctx, b = bm.beam
    const ratio = s.pol.includes('/')
    const polar = metric === 'xpd' || metric === 'ar'
    const pol = polar || (ratio && !['dir','slope'].includes(metric)) ? 'RSS' : s.pol
    const vector = hasVector(ctx,b)
    const opt = { pol, wantComp:polar }
    const pOpt = { pol:s.pol, gainOffset:s.gainOffset, pathLoss:s.pathLoss, hNadir:ctx.meta.satAlt }
    const reference = metric === 'rel' || metric === 'atten' || (metric === 'param' && s.ctype === 'rel') ?
      refinedPeakDb(b,metric === 'param' ? s.pol : pol) : null
    const az = metric === 'slope' && perturbSpacecraft(B,0.1,0,0)
    const el = metric === 'slope' && perturbSpacecraft(B,0,0.1,0)
    const loss = 10*Math.log10(options.efficiency/100)
    const valid = readyMetric(metric,options)
    const serviceOpt={pol:ratio?'RSS':s.pol}
    function visibleAt(lon,lat) {
      if (lon !== prevLon || lat !== prevLat) {
        point = geodeticToEcef(lon,lat,0); normal = geodeticUp(lon,lat)
        prevLon = lon; prevLat = lat
      }
      const S = B.S
      return (S[0]-point[0])*normal[0]+(S[1]-point[1])*normal[1]+(S[2]-point[2])*normal[2] >= 0
    }
    function strengthAt(lon,lat) {
      if(!visibleAt(lon,lat))return null
      return sampleBeamAtEcef(b,igrid,B,point,serviceOpt)?.db ?? NaN
    }
    function at(lon,lat) {
      const visible=visibleAt(lon,lat)
      const result = { visible, value:null, score:null, beamId:id }
      if (!visible) return result
      const d = sampleBeamAtEcef(b,igrid,B,point,opt)
      if (!Number.isFinite(d?.db)) return result
      const dir = d.db
      let v = dir
      if (metric === 'param') {
        const p = sampleBeamAtEcef(b,igrid,B,point,pOpt)
        v = p && (s.ctype!=='rel'||Number.isFinite(reference)) ? p.db - (reference ?? 0) : null
      } else if (metric === 'rel' || metric === 'atten') {
        v = reference == null ? null : (dir-reference)*(metric === 'rel' ? 1 : -1)
      } else if (polar) {
        v = !vector || !d.comp ? null : metric === 'ar' ? axialRatioDb(d.comp,icomp) :
          perfXpolDb(b,igrid,icomp,d,null,{coPol:'auto',polAuto:true,polTauDeg:0})
      } else if (metric === 'slope') {
        const a = sampleBeamAtEcef(b,igrid,az,point,opt), e = sampleBeamAtEcef(b,igrid,el,point,opt)
        v = a && e ? Math.hypot(a.db-dir,e.db-dir)/0.1 : null
      } else if (metric === 'gain') v = dir+loss
      else if (metric === 'gt') v = dir+loss-10*Math.log10(options.temperature)
      else if (metric === 'eirp' || metric === 'pfd') {
        v = dir+loss+options.txDbw
        if (metric === 'pfd') v -= 10*Math.log10(4*Math.PI*(1000*d.slant)**2)
      }
      result.value = valid && Number.isFinite(v) ? v : null
      result.score = ratio && pol!=='RSS' ? sampleBeamAtEcef(b,igrid,B,point,{pol:'RSS'})?.db??null :
        polar || metric === 'slope' || (metric === 'param' && ratio) ? dir :
        lowerIsBetter(metric) && result.value != null ? -result.value : result.value
      return result
    }
    let peak
    return { id,name, get peak() { if (peak === undefined) peak = peakLocation(b,ctx,metric==='param'?s.pol:pol); return peak }, at, strengthAt }
  })
  if(regionMode==='joint' && singles.length>1){
    // 服务束只由绝对方向性决定。无指标数据时保留归属，不改用次强束。
    // 这些指标对所有波束施加同一常数偏移，次强值可直接用于 ≥ 门限重叠统计。
    const overlap=['dir','gain','eirp','gt'].includes(metric)&&!beams.some(b=>b.ctx.settings.pol.includes('/'))
    return [{id:'joint',name:'Joint coverage',members:singles.map(({id,name})=>({id,name})),overlap,
      at(lon,lat){
        let owner=-1,first=-Infinity,second=-Infinity,visible=false
        for(let i=0;i<singles.length;i++){
          const score=singles[i].strengthAt(lon,lat)
          if(score===null)continue
          visible=true
          if(!Number.isFinite(score))continue
          if(score>first){second=first; first=score; owner=i}
          else if(score>second)second=score
        }
        if(owner<0)return {visible,value:null,owner,beamId:null}
        const r=singles[owner].at(lon,lat)
        const runnerUp=overlap&&r.value!=null&&Number.isFinite(second)?second+(r.value-first):NaN
        return {...r,owner,score:first,runnerUp}
      }}]
  }
  if(regionMode==='individual')return singles
  if (!best || singles.length < 2) return singles
  return [...singles, {id:'best',name:options.bestName || 'Best', peak:null, at(lon,lat) {
    let winner = null, visible = false
    for (const s of singles) {
      const r = s.at(lon,lat)
      visible ||= r.visible
      if (r.score != null && (!winner || r.score > winner.score)) winner = r
    }
    return winner || {value:null,score:null,visible,beamId:null}
  }}]
}
