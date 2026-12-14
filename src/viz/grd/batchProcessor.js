import { batchBeam, batchFile } from './batchContours.js'

// 单任务串行。Worker 仅累计正在写的一份文件的轮廓，发送端每次仅送一束原始数据。
export function createBatchProcessor() {
  let buffer = []
  return ({ op, ctx, entry, options }) => {
    if (op === 'reset') { buffer = []; return {} }
    if (op === 'flush') {
      const beams = buffer
      buffer = []
      const file = batchFile(beams, options)
      return { bytes: new TextEncoder().encode(file) }
    }
    const b = batchBeam(ctx, entry, options)
    // 在入组前单束检查字段和点数。某个波束不合法不应连累已经算好的同文件其他波束。
    if (options.format === 'gxt') batchFile([b], options)
    buffer.push(b)
    return { simplified: !!b.simplified }
  }
}
