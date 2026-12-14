// Re-use the application harness, real export IPC and isolated file destinations.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const assert=require('node:assert/strict')

module.exports=async ({js,until,shot})=>{
  const {dialog}=require('electron')
  const out=fs.mkdtempSync(path.join(os.tmpdir(),'joint-formats-'))
  console.log('Exchange output',out)
  const open=dialog.showOpenDialog, save=dialog.showSaveDialog
  dialog.showOpenDialog=async()=>({filePaths:[out],canceled:false})
  dialog.showSaveDialog=async(...args)=>({filePath:path.join(out,path.basename(args.at(-1).defaultPath)),canceled:false})
  const click=async selector=>js('q('+JSON.stringify(selector)+').click()')
  const select=async (i,v,sel='.jx main select')=>js('const el=all('+JSON.stringify(sel)+')['+i+'];el.selectedIndex='+v+';el.dispatchEvent(new Event("change",{bubbles:true}))')
  const done=async()=>{
    await until('!q(".jx") || !!q(".jx .issue")')
    const issue=await js('return q(".jx .issue")?.innerText')
    assert.ok(!issue,issue)
  }
  const load=async(name,mode='external')=>{
    const encoded=fs.readFileSync(path.join(mode==='json'?out:__dirname,name),'base64')
    await js('j.request("'+mode+'")')
    await until('!!q(".jx input[type=file]")')
    await js('const dt=new DataTransfer(),el=q(".jx input[type=file]");dt.items.add(new File([Uint8Array.from(atob("'+encoded+'"),x=>x.charCodeAt(0))],"'+name+'"));el.files=dt.files;el.dispatchEvent(new Event("change",{bubbles:true}))')
    await until('!!q(".jx .maprow") || !!q(".jx .issue") || !!q(".jx .primary:enabled")')
    const issue=await js('return q(".jx .issue")?.innerText')
    assert.ok(!issue,issue)
  }
  try {
    assert.ok(await js('return !!j.result?.users.length && !j.stale'))
    for (const i of [3,1,5,4,0,2]) {
      await js('j.request("export")')
      await until('!!q(".jx main select")')
      await select(0,i)
      if (i===4) {
        await select(2,1)
        await select(3,1)
        await js('for(const [i,el] of all(".jx main input").entries()){el.value=["TEST","ISS","GEO-A","AP-1"][i];el.dispatchEvent(new Event("input",{bubbles:true}))}')
        await shot('exchange-cpif')
      }
      await until('!q(".jx .primary").disabled')
      await click('.jx .primary')
      await done()
      console.log('Export passed',i)
    }
    const files=fs.readdirSync(out)
    assert.ok(files.includes('manifest.json'))
    assert.ok(files.filter(f=>f.endsWith('.int')).length>=3)
    assert.ok(files.filter(f=>f.endsWith('.csv')).length>=11)
    assert.ok(files.some(f=>f.endsWith('.pdf') && fs.statSync(path.join(out,f)).size>10000))
    assert.ok(files.some(f=>f.endsWith('.xml')))
    assert.ok(files.some(f=>f.endsWith('.xlsx')))
    for (const name of ['reference.int','reference.csv','reference.xlsx','schedule.xml']) {
      await load(name)
      await select(0,1,'.jx .maprow select')
      await select(1,1,'.jx .maprow select')
      await until('!q(".jx .primary").disabled')
      if (name==='schedule.xml') await shot('exchange-schedule')
      await click('.jx .primary')
      await done()
      assert.equal(await js('const r=j.external.at(-1);return r.endMs-r.startMs'),73155)
      console.log('Import passed',name)
    }
    for (const name of ['targets.xlsx','targets.csv']) {
      await load(name,'targets')
      await until('!q(".jx .primary").disabled')
      await click('.jx header button')
      await done()
    }
    await load('occultation.xml')
    await select(0,1,'.jx .maprow select')
    await select(1,1,'.jx .maprow select')
    await until('!q(".jx .primary").disabled')
    await click('.jx .primary')
    await done()
    assert.equal(await js('return j.external.at(-1).kind'),'occultation')
    await load(files.find(f=>f.endsWith('.json')&&f!=='manifest.json'),'json')
    await click('.jx .primary')
    await done()
    assert.ok(await js('return j.stale && j.result.users[0].stats.ratio===1 && j.external.length===0'))
    console.log('PASS Electron exchange')
  } catch(e) {
    console.log(await js('return q(".jx")?.innerText'))
    throw e
  } finally {
    dialog.showOpenDialog=open
    dialog.showSaveDialog=save
  }
}
