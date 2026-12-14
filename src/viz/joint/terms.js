// 设置、弧段表和导出报告共用覆盖判据与物理量名称。
export const criteria = {
  geometry: ['星间视线无遮挡', 'Line of sight'],
  domain: ['方向图范围内', 'Within pattern'],
  relative: ['相对峰值门限', 'Relative to peak'],
  absolute: ['方向性门限', 'Directivity threshold']
}
export const settings=[
  ['hEx','最低掠地高度','Minimum grazing altitude','km'],['minSec','最短有效时长','Min. duration','s'],['headSec','起始预留时间','Start margin','s'],
  ['tailSec','结束预留时间','End margin','s'],['stepSec','最大采样间隔','Max. sample interval','s'],['tolMs','时段边界容差','Boundary tolerance','ms']
]

// 同一张弧段表可以包含不同极化模式的波束，混合时由各行的极化列标识读数含义。
export function patternExtrema(resources, T) {
  const ratios = resources.filter(r => r.pol === 'P1/P2' || r.pol === 'P2/P1').length
  if (!ratios) return [T('最小方向性系数','Min directivity'), T('最大方向性系数','Max directivity')]
  if (ratios === resources.length) return [T('最小极化比','Min polarization ratio'), T('最大极化比','Max polarization ratio')]
  return [T('最小方向图读数','Min pattern value'), T('最大方向图读数','Max pattern value')]
}
