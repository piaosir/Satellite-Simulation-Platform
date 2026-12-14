import { toRaw } from 'vue'
import { exportSheets, safeFileName } from '../shared/gridXlsx.js'
import { appAlert } from '../stores/alert.js'
async function save(action) {
  try {
    const r = await action()
    if (r?.error) throw new Error(r.error)
    return r
  } catch(e) { appAlert(e.message); return {error:e.message} }
}
export function saveWorkbook(name,sheets) {
  return save(()=>exportSheets({ defaultName:safeFileName(name)+'.xlsx', title:name,
    sheets:Object.entries(sheets).map(([name,[header,...rows]])=>({
      // Config entries can come from a reactive array. IPC accepts plain rows only.
      name, header:header.map(String), cols:header.map(()=>({})), rows:rows.map(toRaw)
    })) }))
}
export function csvText(rows) {
  return '\uFEFF'+rows.map(row=>row.map(v=>{
    // Keep numeric results numeric, neutralize spreadsheet formulas in user names.
    const s = typeof v === 'string' && /^\s*[=+@-]/.test(v) ? "'"+v : String(v ?? '')
    return '"'+s.replaceAll('"','""')+'"'
  }).join(',')).join('\r\n')
}
function write(name,ext,data) {
  return window.api.exportFile({defaultName:safeFileName(name)+'.'+ext, data,filters:[{name:ext.toUpperCase(),extensions:[ext]}]})
}
export const saveCsv = (name,rows)=>save(()=>write(name,'csv',csvText(rows)))
export const savePng = (name,canvas)=>save(async()=>{
  const blob = await new Promise(resolve=>canvas.toBlob(resolve,'image/png'))
  if (!blob) throw Error('PNG')
  return write(name,'png',new Uint8Array(await blob.arrayBuffer()))
})
