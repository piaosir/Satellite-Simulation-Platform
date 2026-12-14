import { decodePattern } from './capturePattern.js'
self.onmessage = ({ data }) => {
  try {
    const result = decodePattern(data)
    const buffers = new Set()
    for (const beam of result.beams) for (const v of Object.values(beam)) {
      if (ArrayBuffer.isView(v)) buffers.add(v.buffer)
    }
    self.postMessage({ result }, [...buffers])
  } catch (err) { self.postMessage({ error: err.message || String(err) }) }
}
