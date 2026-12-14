import { timeMs, interval } from './exchangeTime.js'

// Preserve text, including leading zeros and long catalogue numbers. An apostrophe
// is an explicit Excel safety escape. Double literal leading apostrophes.
function quote(v) {
  if (v==null) return ''
  if (typeof v==='number' && Number.isFinite(v)) return String(v)
  if (v instanceof Date) return v.toISOString()
  let s=String(v)
  if (/^\s*[=+\-@]|^[\t\r\n']|^0\d+$|^\d{15,}$/.test(s)) s="'"+s
  return '"'+s.replaceAll('"','""')+'"'
}
export const csv = rows => '\uFEFF'+rows.map(r=>r.map(quote).join(',')).join('\r\n')+'\r\n'
export function csvRows(text) {
  const rows=[]
  let line=1, start=line, fields=[], field='', inQuote=false, closed=false
  text=text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')
  const finish=()=>{
    fields.push(field.replace(/^'(?=\s*[=+\-@]|[\t\r\n']|0\d+$|\d{15,}$)/,""))
    field=''; closed=false
  }
  for (let i=0;i<=text.length;i++) {
    const ch=text[i]??'\n'
    if (inQuote) {
      if (ch==='"' && text[i+1]==='"') { field+='"'; i++ }
      else if (ch==='"') { inQuote=false; closed=true }
      else { field+=ch; if (ch==='\n') line++ }
    } else if (ch===',') finish()
    else if (ch==='\n') {
      finish()
      if (fields.some(s=>s!=='')) rows.push({line:start,fields})
      fields=[]; start=++line
    } else if (closed || ch==='"' && field) throw Error('CSV 第 '+line+' 行引号无效')
    else if (ch==='"') inQuote=true
    else field+=ch
  }
  if (inQuote) throw Error('CSV 第 '+start+' 行引号未闭合')
  return rows
}

async function workbook() {
  const {default:ExcelJS}=await import('exceljs')
  return new ExcelJS.Workbook()
}
export async function xlsx(tables) {
  const wb=await workbook()
  for (const [name,rows] of Object.entries(tables)) {
    const ws=wb.addWorksheet(name,{views:[{state:'frozen',ySplit:1}]})
    if (rows.length>1048576) throw Error(name+' 行数超过工作表上限')
    const [headers]=rows
    ws.columns=headers.map(h=>({width:/UTC/.test(h)?27:Math.max(15,Math.min(44,h.length*2+3))}))
    for (const row of rows) {
      if (row.some(v=>typeof v==='string'&&v.length>32767)) throw Error(name+' 单元格长度超过 32767')
      if (row.some(v=>v!=null && typeof v==='object' && !(v instanceof Date))) throw Error(name+' 含公式或对象')
      if (row.some(v=>typeof v==='number'&&!Number.isFinite(v))) throw Error(name+' 含非有限数值')
      ws.addRow(row)
    }
    ws.autoFilter={from:{row:1,column:1},to:{row:1,column:headers.length}}
    ws.getRow(1).eachCell(c=>{
      c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF17435C'}}
      c.font={bold:true,color:{argb:'FFFFFFFF'}}
    })
    headers.forEach((h,i)=>{
      const col=ws.getColumn(i+1)
      if (/UTC/.test(h)) col.numFmt='yyyy-mm-dd hh:mm:ss.000"Z"'
      else if (/(率|比例|上下界|下界|上界)$/.test(h)) col.numFmt='0.0000%'
    })
  }
  return new Uint8Array(await wb.xlsx.writeBuffer())
}
export async function xlsxSheets(buffer) {
  // Bound the declared expansion size before passing the archive to ExcelJS.
  // ExcelJS only loads standard OOXML ZIPs; reject ZIP64 and split archives.
  const bytes=buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  let end=bytes.length-22
  while (end>=Math.max(0,bytes.length-65557) && view.getUint32(end,true)!==0x06054b50) end--
  if (end<Math.max(0,bytes.length-65557) || view.getUint32(end+4,true)!==0) throw Error('XLSX ZIP 目录无效')
  const count=view.getUint16(end+10,true)
  let at=view.getUint32(end+16,true),total=0
  for (let i=0;i<count;i++) {
    if (at+46>end || view.getUint32(at,true)!==0x02014b50) throw Error('XLSX ZIP 文件条目无效')
    total+=view.getUint32(at+24,true)
    if (total>256*1024*1024) throw Error('XLSX 解压尺寸超过 256 MiB')
    at+=46+view.getUint16(at+28,true)+view.getUint16(at+30,true)+view.getUint16(at+32,true)
  }
  const wb=await workbook()
  await wb.xlsx.load(buffer)
  return wb.worksheets.map(ws=>({name:ws.name,read(){
    const rows=[]
    ws.eachRow((row,line)=>{
      const fields=Array.from({length:row.cellCount},(_,i)=>{
        const c=row.getCell(i+1),v=c.value
        if (typeof v==='object' && v && !(v instanceof Date) && !v.richText) throw Error('第 '+line+' 行 '+c.address+' 公式或对象不支持')
        if (typeof v==='number' && Number.isInteger(v) && Math.abs(v)>=1e15) throw Error('第 '+line+' 行 '+c.address+' 长编号须为文本')
        if (typeof v==='number' && /^0+$/.test(c.numFmt)) return String(v).padStart(c.numFmt.length,'0')
        return v?.richText ? c.text : v??''
      })
      if (fields.some(f=>f!=='')) rows.push({line,fields})
    })
    return rows
  }}))
}
export const headers = {user:'用户星ID',resource:'资源ID',service:'业务',start:'开始 UTC',end:'结束 UTC'}
export function template(target) {
  return target ? {'目标名单':[[headers.user]]} : {'外部窗口':[Object.values(headers)]}
}
const aliases={user:/^(用户星ID|目标ID|NORAD(?: ?ID)?|userId|targetId|id)$/i,resource:/^(资源ID|resourceId)$/i,
  service:/^(业务|service)$/i,start:/^(开始( UTC)?|起始时间|start(Time)?( UTC)?)$/i,end:/^(结束( UTC)?|结束时间|end(Time)?( UTC)?|stop)$/i}
export function autoMap(row) {
  return Object.fromEntries(Object.entries(aliases).map(([k,re])=>[k,row.fields.findIndex(f=>re.test(String(f).trim()))]))
}
export function mapRows(table,mapping,target=false) {
  const rows=[],errors=[]
  const fields=target?['user']:['start','end']
  if (fields.some(k=>!(mapping[k]>=0))) throw Error('缺少必需列映射')
  const mapped=Object.values(mapping).filter(i=>i>=0)
  if (new Set(mapped).size!==mapped.length) throw Error('列映射重复')
  for (const row of table.slice(1)) {
    const field=k=>row.fields[mapping[k]]??''
    const text=k=>String(field(k)).trim()
    const externalUser=text('user'),line=row.line
    try {
      if (row.fields.length>table[0].fields.length) throw Error('字段超过表头')
      if (target) {
        if (!externalUser) throw Error('缺少目标 ID')
        rows.push({line,externalUser})
      } else {
        const stamp=k=>field(k) instanceof Date ? field(k).toISOString() : text(k)
        rows.push({line,externalUser,externalResource:text('resource'),service:text('service'),
          startText:stamp('start'),endText:stamp('end'),...interval(timeMs(field('start')),timeMs(field('end')))})
      }
    } catch(e) { errors.push('第 '+line+' 行 '+e.message) }
  }
  return {rows,errors}
}
