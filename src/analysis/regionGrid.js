import Geographic from 'geographiclib-geodesic'
import clipping from 'polygon-clipping'
import { A, E2 } from '../viz/wgs84.js'

const geod = Geographic.Geodesic.WGS84
const rad=Math.PI/180, e=Math.sqrt(E2)
const q = s => (1-E2)*(s/(1-E2*s*s)+Math.atanh(e*s)/e)
const qp=q(1), R=A*Math.sqrt(qp/2)
const clamp=x=>Math.max(-1, Math.min(1,x))

// WGS84 authalic latitude followed by oblique Lambert azimuthal equal area.
// The projection is continuous through the date line and through either pole.
function sphere(lon,lat) {
  const l=lon*rad, z=q(Math.sin(lat*rad))/qp, c=Math.sqrt(Math.max(0,1-z*z))
  return [c*Math.cos(l),c*Math.sin(l),z]
}
function centerOf(polys) {
  let a=0,b=0,c=0
  const vectors=[]
  for(const {pts} of polys) for(const [lon,lat] of pts) {
    if (!Number.isFinite(lon)||!Number.isFinite(lat)||Math.abs(lat)>90) throw Error('Polygon · WGS84')
    const [x,y,z]=sphere(lon,lat)
    vectors.push([x,y,z])
    a+=x;b+=y;c+=z
  }
  const mean=[Math.atan2(b,a),Math.atan2(c,Math.hypot(a,b))]
  if(polys.length===1)return mean
  // Protect disjoint near-antipodal regions from an unstable mean direction.
  // Maximize the minimum dot product over the vertices and a sphere lattice.
  let center=mean,score=-Infinity
  for(let i=-1;i<192;i++){
    const [lon,lat]=i<0?mean:[i*2.399963229728653,Math.asin((2*i+1)/192-1)]
    const u=Math.cos(lon)*Math.cos(lat),v=Math.sin(lon)*Math.cos(lat),w=Math.sin(lat)
    let min=1
    for(const [x,y,z] of vectors){
      min=Math.min(min,u*x+v*y+w*z)
      if(min<=score)break
    }
    if(min>score){score=min;center=[lon,lat]}
  }
  return center
}
export function equalArea([l,b]){
  const sl=Math.sin(l),cl=Math.cos(l),sb=Math.sin(b),cb=Math.cos(b)
  return {
    forward(lon,lat) {
      const [x,y,z]=sphere(lon,lat), u=x*cl+y*sl
      const den=1+u*cb+z*sb
      if(den<1e-8) throw Error('Polygon · LAEA antipode')
      const k=R*Math.sqrt(2/den)
      return [k*(y*cl-x*sl),k*(z*cb-u*sb)]
    },
    inverse(x,y) {
      const r2=(x*x+y*y)/(R*R), t=1-r2/2, k=Math.sqrt(Math.max(0,1-r2/4))/R
      const lon=l+Math.atan2(x*k,cb*t-sb*y*k)
      const target=qp*clamp(sb*t+cb*y*k)
      let s=target/qp
      for(let i=0;i<3;i++) s=clamp(s-(q(s)-target)*(1-E2*s*s)**2/(2*(1-E2)))
      return [(lon/rad+540)%360-180,Math.asin(s)/rad]
    }
  }
}
function projectedRing(ring,p,step=5000) {
  if(ring.length<3) throw Error('Polygon < 3')
  const out=[], checked=geod.Polygon(false)
  for(let i=0;i<ring.length;i++){
    const [lon,lat]=ring[i], [x,y]=ring[(i+1)%ring.length]
    const line=geod.InverseLine(lat,lon,y,x)
    checked.AddPoint(lat,lon)
    const n=Math.max(1,Math.ceil(line.s13/step))
    out.push(p.forward(lon,lat))
    for(let j=1;j<n;j++){
      const a=line.Position(j*line.s13/n)
      out.push(p.forward(a.lon2,a.lat2))
    }
  }
  out.push(out[0])
  // An antipode inside the ring reverses the selected region (minor vs major).
  // Also catch insufficient chord density on long narrow, off-centre outlines.
  const expected=Math.abs(checked.Compute(false,true).area)/1e6
  const [x0,y0]=out[0]
  let twice=0
  for(let i=1;i<out.length;i++){
    const [x,y]=out[i-1],[u,v]=out[i]
    twice+=(x-x0)*(v-y0)-(y-y0)*(u-x0)
  }
  const diff=Math.abs(Math.abs(twice)/2-expected)
  if(diff>Math.max(1e-9,expected*1e-6)){
    if(step>100 && out.length<50000 && diff<expected*.05)return projectedRing(ring,p,step/4)
    throw Error('Polygon · LAEA / WGS84 ΔA = '+diff.toPrecision(4)+' km²')
  }
  return out
}
function edgesOf(mp){
  const edges=[]
  for(const poly of mp) for(const ring of poly)
    for(let i=1;i<ring.length;i++){
      let [a,b]=ring[i-1],[c,d]=ring[i]
      if(b===d)continue
      if(d<b){[a,b,c,d]=[c,d,a,b]}
      edges.push({y0:b,y1:d,x:y=>a+(y-b)/(d-b)*(c-a)})
    }
  return edges
}
// For a strip containing no vertices, interior intervals are trapezoids.
// Split where either side crosses a column edge. Integrals of width and
// both first moments are then exact (Simpson integrates up to cubics).
function cellsForRow(edges, y0,y1, x0,dx,nx, append) {
  const cuts=[y0,y1], areas=new Float64Array(nx), mx=new Float64Array(nx), my=new Float64Array(nx)
  const row=edges.filter(a=>a.y1>y0&&a.y0<y1)
  for(const e of row){
    if(e.y0>y0)cuts.push(e.y0)
    if(e.y1<y1)cuts.push(e.y1)
    const a=Math.max(y0,e.y0), b=Math.min(y1,e.y1), u=e.x(a), v=e.x(b)
    for(let j=Math.floor((Math.min(u,v)-x0)/dx)+1;x0+j*dx<Math.max(u,v);j++){
      const t=a+(b-a)*(x0+j*dx-u)/(v-u)
      if(t>a&&t<b)cuts.push(t)
    }
  }
  cuts.sort((a,b)=>a-b)
  for(let k=1;k<cuts.length;k++){
    const a=cuts[k-1],b=cuts[k],m=(a+b)/2
    if(!(m>a&&m<b))continue
    const sides=row.filter(e=>e.y0<=m&&e.y1>m).sort((l,r)=>l.x(m)-r.x(m))
    if(sides.length%2)throw Error('Polygon · topology')
    for(let h=0;h<sides.length;h+=2){
      const l=sides[h],r=sides[h+1]
      const start=Math.max(0, Math.floor((l.x(m)-x0)/dx)),end=Math.min(nx,Math.ceil((r.x(m)-x0)/dx))
      for(let i=start;i<end;i++){
        const x=x0+i*dx
        const la=Math.max(x,l.x(a)),lb=Math.max(x,l.x(b)),ra=Math.min(x+dx,r.x(a)),rb=Math.min(x+dx,r.x(b))
        const wa=Math.max(0,ra-la),wb=Math.max(0,rb-lb), f=(b-a)/6
        areas[i]+=3*f*(wa+wb)
        mx[i]+=f*((la+ra)*(2*wa+wb)+(lb+rb)*(wa+2*wb))/2
        my[i]+=f*(a*(2*wa+wb)+b*(wa+2*wb))
      }
    }
  }
  for(let i=0;i<nx;i++) if(areas[i]>dx*(y1-y0)*1e-13){
    const x=mx[i]/areas[i],y=my[i]/areas[i]
    // A clipped cell's centroid can land inside a hole or between disjoint pieces.
    if(areas[i]<dx*(y1-y0)*(1-1e-9) && !inside(row,x,y)){
      for(let k=1;k<cuts.length;k++){
        const m=(cuts[k]+cuts[k-1])/2
        if(cuts[k]<=cuts[k-1])continue
        const sides=row.filter(e=>e.y0<=m&&e.y1>m).map(e=>e.x(m)).sort((a,b)=>a-b)
        let found=false
        for(let j=0;j<sides.length;j+=2){
          const u=Math.max(sides[j],x0+i*dx),v=Math.min(sides[j+1],x0+(i+1)*dx)
          if(v>u){append(i,(u+v)/2,m,areas[i]);found=true;break}
        }
        if(found)break
      }
    } else append(i,x,y,areas[i])
  }
}
function inside(edges,x,y) {
  let yes=false
  for(const e of edges) if(y>=e.y0&&y<e.y1&&x<e.x(y))yes=!yes
  return yes
}

export function regionGrid(polygons, resolution=128) {
  if(!polygons.length || !Number.isInteger(resolution) || resolution<4 || resolution>1536) throw Error('Polygon · N ∈ [4, 1536]')
  const center=centerOf(polygons), p=equalArea(center)
  const outlines=clipping.union(...polygons.map(poly=>[poly.pts,...(poly.holes||[])].map(r=>projectedRing(r,p))))
  if(!outlines.length)throw Error('Polygon · 0 km²')
  const edges=edgesOf(outlines)
  const lon=[],lat=[],w=[],parts=[],indices=[]
  for (const poly of outlines){
    let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity
    for(const [x,y] of poly[0]){
      x0=Math.min(x,x0);x1=Math.max(x,x1);y0=Math.min(y,y0);y1=Math.max(y,y1)
    }
    const step=Math.max(x1-x0,y1-y0)/resolution
    if(!(step>0))throw Error('Polygon · 0 km²')
    const nx=Math.max(4,Math.round((x1-x0)/step)),ny=Math.max(4,Math.round((y1-y0)/step))
    const dx=(x1-x0)/nx, dy=(y1-y0)/ny
    const bounds=edgesOf([poly])
    const part={start:w.length,x0,y0,dx,dy,nx,ny}
    for(let j=0;j<ny;j++){
      cellsForRow(bounds,y0+j*dy,y0+(j+1)*dy,x0,dx,nx,(i,x,y,area)=>{
        const [u,v]=p.inverse(x,y)
        lon.push(u);lat.push(v);w.push(area);indices.push(j*nx+i)
      })
      if(w.length>2400000)throw Error('Polygon · N > 2 400 000')
    }
    parts.push({...part,end:w.length})
  }
  if(!w.length)throw Error('Polygon · 0 km²')
  return {center,parts,outlines,lon:Float64Array.from(lon),lat:Float64Array.from(lat),indices:Uint32Array.from(indices),
    weights:Float64Array.from(w),contains:(x,y)=>inside(edges,x,y)}
}

// Local search is only for coordinate readouts. Never add unweighted search points to the CDF.
export function extreme(grid, index, sample, sign) {
  if(index==null)return null
  const part=grid.parts.find(p=>index>=p.start&&index<p.end), projection=equalArea(grid.center)
  let lon=grid.lon[index],lat=grid.lat[index],value=sample.at(lon,lat).value
  for(let step=1;step>=1/256;step/=2) {
    const [x,y]=projection.forward(lon,lat)
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
      if(!i&&!j)continue
      const a=x+part.dx*i*step,b=y+part.dy*j*step
      if(!grid.contains(a,b))continue
      const [u,v]=projection.inverse(a,b), q=sample.at(u,v).value
      if(Number.isFinite(q)&&sign*(q-value)>0){lon=u;lat=v;value=q}
    }
  }
  const r=sample.at(lon,lat)
  return {lon,lat,value,beamId:r.beamId,beam:sample.members?.[r.owner]?.name ?? sample.name}
}
