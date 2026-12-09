import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdir, readFile} from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {layerId} from './ghent-ui-fixture.mjs'
import {withGhentWindow} from './ghent-window.mjs'

await withGhentWindow(async({page,app,scratch,file,expect,inspector,camera,sel})=>{
  const folder=path.join(scratch.root,'native')
  await mkdir(folder)
  const tool=process.env.SKETCHTOOL
  assert.match(execFileSync(tool,['--version'],{encoding:'utf8'}),/2026\.4\.1 \(238420\)/)
  execFileSync(tool,['export','layers',file,'--items='+layerId(4),
    '--formats=png,svg,jpg,webp,pdf,tiff,heic','--scales=1','--output='+folder],{timeout:60000})
  const probe=path.join(scratch.root,'read-format')
  execFileSync('swiftc',[fileURLToPath(new URL('./ghent-format-pixel.swift',import.meta.url)),'-o',probe],{timeout:90000})
  async function pixel(file) {
    if(!file.endsWith('.svg')) return Array.from(execFileSync(probe,[file],{timeout:60000}))
    return page.evaluate(async source=>{
      const url=URL.createObjectURL(new Blob([source],{type:'image/svg+xml'}))
      try {
        const im=new Image()
        im.src=url
        await im.decode()
        if(im.width!==110 || im.height!==65) throw Error('Wrong SVG dimensions')
        const ctx=new OffscreenCanvas(110,65).getContext('2d')
        ctx.drawImage(im,0,0)
        return Array.from(ctx.getImageData(55,32,1,1).data)
      }finally{URL.revokeObjectURL(url)}
    },await readFile(file,'utf8'))
  }
  const at=await camera()
  await page.mouse.click(...at(75,90))
  await sel(4)
  const panel=inspector.getByRole('region',{name:'图层导出设置'})
  const format=panel.getByLabel('导出格式 1',{exact:true})
  if(!await format.count()) await panel.getByLabel('添加图层导出设置').click()
  const formats=['png','svg','jpeg','jpg','webp','pdf','pdf-vector','tiff','heic','eps']
  assert.deepEqual(await format.locator('option').evaluateAll(o=>o.map(x=>x.value)),formats)
  for (const kind of formats) {
    if (kind === 'eps') continue
    const ext=kind==='jpeg'?'jpg':kind==='pdf-vector'?'pdf':kind
    await format.selectOption(kind)
    await panel.getByRole('button',{name:'预览并导出此图层'}).click()
    await expect(panel.getByRole('status')).toHaveText('已生成 1 个文件',{timeout:30000})
    const saved=path.join(scratch.root,kind+'.'+ext)
    await app.evaluate(({BrowserWindow},dest)=>{
      const host=BrowserWindow.getAllWindows()[0].webContents
      globalThis.formatDownload=new Promise((resolve,reject)=>{
        host.session.once('will-download',(e,item,owner)=>{
          if(owner!==host) {e.preventDefault();reject(Error('Wrong owner'));return}
          item.setSavePath(dest)
          item.once('done',(_,status)=>status==='completed'?resolve():reject(Error(status)))
        })
      })
    },saved)
    await panel.getByRole('link',{name:'Chip.'+ext,exact:true}).click()
    await app.evaluate(()=>globalThis.formatDownload)
    if(kind==='pdf-vector') assert.ok(!(await readFile(saved,'latin1')).includes('/Subtype /Image'))
    const actual=await pixel(saved), expected=await pixel(path.join(folder,'Chip.'+ext))
    console.log(JSON.stringify({kind,actual,expected}))
    assert.equal(actual.length,4)
    assert.equal(actual[3],255)
    assert.ok(actual.every((v,i)=>Math.abs(v-expected[i])<=4),'color difference in '+kind)
  }
})
