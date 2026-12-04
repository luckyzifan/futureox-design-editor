// Compare the real vector download with Sketch exports in the document's
// color space. Only generated documents are opened, in isolated profiles.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { withGhentWindow } from './ghent-window.mjs'
import { gamutBorders, gamutId } from '../../design-client/scripts/sketch-gamut-borders-fixture.ts'

const tool = process.env.SKETCHTOOL
assert.ok(tool)
const sketch = (...args) => execFileSync(tool, args, {encoding:'utf8',timeout:60000})
assert.match(sketch('--version'),/2026\.4\.1 \(238420\)/)
const hash = b => createHash('sha256').update(b).digest('hex')
const manifest = hash(await readFile(new URL('../dist/build-manifest.json',import.meta.url)))
const evidence = process.env.SKETCH_GAMUT_EVIDENCE_DIR
if (evidence) { assert.ok(path.isAbsolute(evidence)); await mkdir(evidence) }
const blocked = process.argv.includes('--blocked')
const width = 456, height = 336
const reader = fileURLToPath(new URL('./ghent-pdf-compare.swift',import.meta.url))

for (const space of blocked ? [2] : [1,2]) for (const radius of blocked ? [0] : [0,8]) {
  const colorSpace = space === 2 ? 'display-p3' : 'srgb'
  await withGhentWindow(async ({page,app,scratch,file,row,inspector,expect,client})=>{
    const panel = inspector.getByRole('region',{name:'图层导出设置'})
    const format = panel.getByLabel('导出格式 1',{exact:true})
    const encoding = panel.getByLabel('图层导出输出编码',{exact:true})
    const vector = format.locator('option[value=pdf-vector]')
    const preview = panel.getByRole('button',{name:'预览并导出此图层'})
    async function select(n) {
      await row(n).click()
      if(space===2) {
        await encoding.selectOption('srgb')
        await expect(vector).toBeDisabled()
        await encoding.selectOption('display-p3')
      }
      if(blocked)await expect(vector).toBeDisabled()
      else await expect(vector).toBeEnabled()
    }
    await select(3)
    if(await row(3).getAttribute('aria-expanded')!=='true') await row(3).press('ArrowRight')
    await select(13)
    if(blocked) { console.log('Disabled frame and layer vector PDF',manifest);return }
    await select(3)
    async function download(destination,trigger){
      await app.evaluate(({BrowserWindow},dest)=>{
        const host=BrowserWindow.getAllWindows()[0].webContents
        globalThis.finishedDownload=new Promise((resolve,reject)=>{
          host.session.once('will-download',(event,item,owner)=>{
            if(owner!==host){event.preventDefault();reject(Error('Wrong download owner'));return}
            item.setSavePath(dest)
            item.once('done',(_,state)=>state==='completed'?resolve():reject(Error(state)))
          })
        })
      },destination)
      await trigger()
      await app.evaluate(()=>globalThis.finishedDownload)
    }
    const local = name => path.join(scratch.root,name)
    const saved = local('Reopened.sketch')
    await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
    await download(saved,()=>page.getByRole('button',{name:/导出 Sketch（兼容格式）/}).click())
    sketch('migrate',saved)
    const {unzipSync,strFromU8}=client('fflate')
    const files=unzipSync(await readFile(saved))
    const doc=JSON.parse(strFromU8(files['document.json']))
    assert.equal(doc.colorSpace,space)
    const frame=JSON.parse(strFromU8(files[doc.pages[0]._ref+'.json'])).layers[0]
    assert.equal(frame.layers.length,18)
    for(const [i,child] of frame.layers.entries()){
      assert.equal(child.style.fills[0].color.green,1)
      const [edge]=child.style.borders
      assert.equal(edge.thickness,8)
      assert.equal(edge.position,i%3)
      assert.equal(edge.gradient.colorInterpolation,Math.floor(i/3)%3)
      assert.equal(edge.gradient.stops[1].color.red,0.214123456789)
      assert.equal(edge.gradient.stops[2].color.alpha,0.2)
    }
    for (const [input,name] of [[file,'reference'],[saved,'restored']]) {
      const dest=local(name)
      await mkdir(dest)
      sketch('export','layers',input,'--item='+gamutId(3),'--output='+dest,'--formats=png,pdf')
    }
    await format.selectOption('svg')
    await expect(preview).toBeDisabled()
    await format.selectOption('pdf-vector')
    await preview.click()
    await expect(panel.getByRole('status')).toHaveText('已生成 1 个文件',{timeout:60000})
    const target = local('Export.pdf')
    await download(target,()=>panel.getByRole('link',{name:'Gamut.pdf',exact:true}).click())
    const bytes=await readFile(target)
    const body=bytes.toString('latin1')
    assert.ok(body.includes('/ICCBased') && body.includes('/DefaultRGB'))
    assert.ok(!body.includes('/Subtype /Image'))
    assert.equal(body.split('/FunctionType 4').length-1,24)
    assert.equal(body.split('/SMask').length-1,18)
    if(radius)assert.ok(body.includes(' c '))

    const decoder=local('pdf-reader')
    execFileSync('/usr/bin/swiftc',[reader,'-o',decoder],{timeout:90000})
    const readPdf=name=>execFileSync(decoder,[name,colorSpace,String(width),String(height)])
    const png = await readFile(local('reference/Gamut.png'))
    const restored = await readFile(local('restored/Gamut.png'))
    const readPixels = async data=>Buffer.from(await page.evaluate(async ({base,width,height,colorSpace})=>{
      const raw = Uint8Array.from(atob(base),c=>c.charCodeAt(0))
      const bitmap = await createImageBitmap(new Blob([raw],{type:'image/png'}))
      const ctx = new OffscreenCanvas(width,height).getContext('2d',{colorSpace})
      if(bitmap.width!==width || bitmap.height!==height || ctx.getContextAttributes().colorSpace!==colorSpace)
        throw Error('Unexpected reference dimensions or color space')
      ctx.drawImage(bitmap,0,0)
      bitmap.close()
      const bytes = ctx.getImageData(0,0,width,height,{colorSpace}).data
      let s=''
      for(let i=0;i<bytes.length;i+=16384)s+=String.fromCharCode(...bytes.subarray(i,i+16384))
      return btoa(s)
    },{base:data.toString('base64'),width,height,colorSpace}),'base64')
    const expected=await readPixels(png)
    assert.equal(hash(await readPixels(restored)),hash(expected))
    const actual=readPdf(target), native=readPdf(local('reference/Gamut.pdf'))
    assert.equal(actual.length,width*height*4)
    assert.equal(native.length,actual.length)
    let max=0,flat=0,pdfMax=0,nativeMax=0,sum=0
    for(let i=0;i<actual.length;i++){
      const value=i%4===3?expected[i]:Math.round(expected[i]*expected[i|3]/255)
      const delta=Math.abs(value-actual[i])
      const x=Math.floor(i/4)%152, y=Math.floor(i/(4*width))%56
      if(!radius || (x>=20 && x<132) || (y>=20 && y<36))flat=Math.max(flat,delta)
      max=Math.max(max,delta)
      sum+=delta
      pdfMax=Math.max(pdfMax,Math.abs(actual[i]-native[i]))
      nativeMax=Math.max(nativeMax,Math.abs(value-native[i]))
    }
    const result={manifest,colorSpace,radius,max,flat,pdfMax,nativeMax,mean:sum/actual.length,
      source:hash(await readFile(file)), pdf:hash(bytes), nativePNG:hash(png), reopenedPNG:hash(restored)}
    console.log(JSON.stringify(result))
    if(evidence){
      const dir=path.join(evidence,colorSpace+'-'+radius)
      await mkdir(dir)
      for(const [source,name] of [[file,'Input.sketch'],[saved,'Reopened.sketch'],[target,'Export.pdf'],
          [local('reference/Gamut.pdf'),'Native.pdf'],[local('reference/Gamut.png'),'Native.png'],
          [local('restored/Gamut.png'),'Reopened.png']])
        await writeFile(path.join(dir,name),await readFile(source),{flag:'wx'})
      await writeFile(path.join(dir,'result.json'),JSON.stringify(result),{flag:'wx'})
    }
    assert.ok(flat<=8 && max<=(radius?20:8) && pdfMax<=8 && result.mean<=0.25)
  },{fixture:()=>gamutBorders(space,radius),id:gamutId,filename:'Borders.sketch',readyLayer:3,bounds:[width,height]})
}
