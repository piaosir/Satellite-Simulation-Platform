// 覆盖库将 (卫星, 频段, 类型, 波束名) 当作主键。一个工程可有名称相同的波束，
// 因此新批量文件的归档名带上天线与原始序号，完整源名称另存。
export function batchLibraryName(b) {
  return b.antName + ' · ' + b.beamId + ' · ' + b.beamName
}

// 只认本平台生成的标记。普通外部数据、历史顶栏导出继续按原有文件名规则归类。
export function gxtBatchItems(file, parsed) {
  const diagrams = parsed.diagrams
  if (!diagrams?.length || !diagrams.every(d => d.source?.format === 'satsim.gxt.v1' &&
    String(d.source.seq) === d.beamId && typeof d.source.satName === 'string' &&
    typeof d.source.antName === 'string' && typeof d.source.name === 'string')) return null
  const parts = file.text.split(/(?=^# \{"format":"satsim\.gxt\.v1",)/m)
  if (parts.length !== diagrams.length + 1) return null
  const header = parts[0].replace(/^n_diag=\d+/m, 'n_diag=1')
  return diagrams.map(({ source, lon, beamId, bore, contours }, i) => {
    const { satName, antName, name } = source
    const beamName = batchLibraryName({ antName, beamId, beamName: name })
    return {
      satName, beamName, lon, type: 'dB', band: '', sourceName: file.base, sourceFormat: 'gxt',
      rawText: header + parts[i + 1],
      json: { sat: satName, beam: beamName, band: '', type: 'dB', lon, bore, contours, source }
    }
  })
}
