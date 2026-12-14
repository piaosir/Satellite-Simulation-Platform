import { stationGroups } from './statistics.js'

// Keep the full performance table and its city strings in the UI process.
// Only the requested numeric column and service scores cross the boundary.
const rows = []
self.onmessage = ({data:{batch,metric,best,selected}}) => {
  if(batch) {
    for (const row of batch) rows.push(row)
    self.postMessage({next:true})
    return
  }
  const result = stationGroups(rows,metric,best,selected)
  const buffers = result.groups.flatMap(g=>[g.d.x.buffer,g.d.sum.buffer])
  self.postMessage({result},buffers)
}
