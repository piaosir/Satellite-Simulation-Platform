import { createBatchProcessor } from './batchProcessor.js'

const processBeam = createBatchProcessor()
self.onmessage = ({ data }) => {
  try {
    const result = processBeam(data)
    self.postMessage(result, result.bytes ? [result.bytes.buffer] : [])
  } catch (e) {
    self.postMessage({ error: e?.message || String(e) })
  }
}
