// An actual preview requiring over 64 MiB of distinct in-frame bitmap data.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import {electronAppDirectory} from '../scripts/lib/electron-app-path.mjs'
import {closeTestElectron,createTestScratch} from '../../../scripts/lib/test-scratch.mjs'
import {crc32,deflateSync} from 'node:zlib'
import * as builds from '../scripts/build-inputs.mjs'

const desktop=electronAppDirectory(import.meta.url)
const manifest=await readFile(path.join(desktop,'dist/build-manifest.json'))
if(builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
else assert.deepEqual(JSON.parse(manifest).sources,await builds.buildInputs(path.resolve(desktop,'../..')))
const client=createRequire(path.join(desktop,'../design-client/package.json'))
const {_electron,expect:assertions}=client('@playwright/test')
const {zipSync,strToU8,unzipSync,strFromU8}=client('fflate')
const executablePath=createRequire(path.join(desktop,'package.json'))('electron')
const expect=assertions.configure({timeout:30000})
const tool=process.env.SKETCHTOOL
assert.ok(tool,'Supply SKETCHTOOL for Sketch 2026.4.1 or 2026.4.2')
const sketchVersion=execFileSync(tool,['--version'],{encoding:'utf8'}).trim()
assert.match(sketchVersion,/^sketchtool Version (?:2026\.4\.1 \(238420\)|2026\.4\.2 \(238559\))$/)
const hash=b=>createHash('sha256').update(b).digest('hex')
const rtl=process.argv.includes('--rtl')
const pinned=process.argv.includes('--pinned')
const scratch=await createTestScratch('ghent-large-preview-')
const errors=[]
let app
try {
  const profile=path.join(scratch.root,'profile')
  await mkdir(profile,{mode:0o700})
  app=await _electron.launch({executablePath,cwd:desktop,args:[desktop,'--desktop-acceptance-profile='+profile],
    env:scratch.environment(),chromiumSandbox:true,timeout:60000})
  const page=await app.firstWindow()
  page.setDefaultTimeout(30000)
  page.on('pageerror',e=>errors.push(e.message))
  await app.evaluate(({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0]
    win.setContentSize(1380,880)
    win.webContents.setBackgroundThrottling(false)
    win.showInactive()
  })
  await page.getByTestId('home-new-design').click({timeout:90000})
  const shell=page.locator('.editor-shell')
  await expect(shell.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready','true',{timeout:90000})
  const shortcut=async combo=>{await page.getByTestId('canvas').focus();await page.keyboard.press(combo)}
  const layout=async name=>{await page.locator('.ui-mode-switch').getByRole('button',{name,exact:true}).click()}
  const row=n=>page.getByTestId('layer-'+id(n))
  await layout('Sketch')
  const file=path.join(scratch.root,'Linked.sketch')
  const input=makeSketch()
  await writeFile(file,input.bytes)
  const control=path.join(scratch.root,'Native.sketch')
  await writeFile(control,input.bytes)
  execFileSync(tool,['migrate',control],{timeout:90000})
  const meta=unzipSync(await readFile(control),{filter:f=>f.name.startsWith('pages/')})
  const [start,end]=JSON.parse(strFromU8(meta['pages/'+id(2)+'.json'])).layers
  assert.equal(start.layers.filter(n=>n._class==='bitmap').length,64)
  assert.equal(start.layers.at(-1).flow.destinationArtboardID,'automatic')
  assert.equal(end.layers[0].flow.destinationArtboardID,'back')
  console.log('PASS Sketch reopens all bitmap layers and retains automatic and back links')
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(file)
  await expect(row(3)).toBeVisible({timeout:120000})
  const notice=page.locator('.import-notice button')
  await expect(shell).toHaveAttribute('aria-busy','false',{timeout:120000})
  if(await notice.isVisible())await notice.click()
  await expect(shell.locator('.save-status-label')).toHaveText('已自动保存到工作副本',{timeout:120000})
  await row(3).click()
  await row(3).press('F2')
  const rename=row(3).locator('.layer-rename input')
  await rename.fill('Edited')
  await rename.press('Enter')
  await expect(row(3)).toHaveAttribute('aria-label','Edited')
  await expect(shell.locator('.save-status-label')).toHaveText('已自动保存到工作副本',{timeout:120000})
  if(rtl){
    await shortcut('Meta+,')
    await page.getByRole('tab',{name:'图层',exact:true}).click()
    await page.getByTestId('sketch-frame-order').selectOption('rtl')
    await page.keyboard.press('Escape')
    await expect(page.locator('.settings-dialog')).toHaveCount(0)
  }
  if(pinned){
    await page.evaluate(() => localStorage.setItem('futureox.sketch.preview',JSON.stringify({follow:false,floating:false})))
    await row(4).click()
    await expect(row(4)).toHaveAttribute('aria-selected','true')
  }
  const originalWindows=app.windows().length
  let extraWindows=0
  app.on('window',()=>extraWindows++)
  // In this private window a per-frame invoke handler runs before the
  // global host. Neither channel may receive even a truncated snapshot.
  await app.evaluate(({BrowserWindow})=>{
    const ipc=BrowserWindow.getAllWindows()[0].webContents.mainFrame.ipc
    globalThis.previewCalls=[]
    for(const channel of ['prototype-open','prototype-update']){
      ipc.handle('design-desktop:'+channel,()=>{
        globalThis.previewCalls.push(channel)
        throw Error('Unexpected preview snapshot transfer')
      })
    }
  })
  await page.locator('.sketch-preview-tool').click({timeout:60000})
  const preview=page.locator('.prototype-player[data-sketch-preview]')
  await expect(preview).toBeVisible({timeout:120000})
  await expect(preview.getByRole('note')).toContainText('64 MiB')
  const frame=preview.getByLabel('预览画框')
  await expect(frame).toHaveValue(id(3))
  await preview.getByLabel('显示模式').selectOption('actual')
  const area=preview.getByTestId('prototype-scroll')
  await expect(area.locator('.kernel-presentation').first()).toHaveAttribute('data-presentation-ready','true',{timeout:120000})
  // All 64 tile centers have different colors. Inspect the actual compositor
  // output, not JSON or a count of intended layers.
  const actual=async()=>{
    const box=await area.boundingBox()
    assert.ok(box.width>=320 && box.height>=320)
    // Playwright crops can discard the display ICC profile. Keep the full
    // capture and explicitly convert tagged pixels to the fixture's sRGB.
    let pixels=await page.screenshot({scale:'css'})
    if(pixels.includes('iCCP')){
      const source=path.join(scratch.root,'display.png'),srgb=path.join(scratch.root,'srgb.png')
      await writeFile(source,pixels)
      execFileSync('/usr/bin/sips',['-m','/System/Library/ColorSync/Profiles/sRGB Profile.icc',source,'--out',srgb])
      pixels=await readFile(srgb)
    }
    return page.evaluate(async ({bytes,box})=>{
      const im=await createImageBitmap(new Blob([Uint8Array.from(bytes)],{type:'image/png'}))
      const ctx=new OffscreenCanvas(im.width,im.height).getContext('2d')
      ctx.drawImage(im,0,0)
      if(box.x<0 || box.y<0 || im.width<box.x+320 || im.height<box.y+320)throw Error('The full frame is not visible')
      return Array.from({length:64},(_,i)=>Array.from(ctx.getImageData(box.x+20+40*(i%8),box.y+20+40*Math.floor(i/8),1,1).data))
    },{bytes:Array.from(pixels),box})
  }
  const matching=async()=>{
    const measured=await actual()
    return measured.filter((color,i)=>color.every((v,c)=>Math.abs(v-sample(i)[c])<=2)).length
  }
  await expect.poll(matching,{timeout:60000}).toBe(64)
  await preview.getByRole('button',{name:'Next',exact:true}).click()
  await expect(frame).toHaveValue(id(4))
  await preview.getByRole('button',{name:'Previous',exact:true}).click()
  await expect(frame).toHaveValue(id(3))
  await expect.poll(matching,{timeout:60000}).toBe(64)
  await page.keyboard.press('Escape')
  await expect(preview).toHaveCount(0)
  const calls=await app.evaluate(({BrowserWindow})=>{
    const ipc=BrowserWindow.getAllWindows()[0].webContents.mainFrame.ipc
    for(const channel of ['prototype-open','prototype-update'])ipc.removeHandler('design-desktop:'+channel)
    return globalThis.previewCalls
  })
  assert.deepEqual(calls,[])
  assert.equal(extraWindows,0)
  assert.equal(app.windows().length,originalWindows)
  await expect(row(3)).toHaveAttribute('aria-label','Edited')
  await expect(row(pinned?4:3)).toHaveAttribute('aria-selected','true')
  await shortcut('Meta+z')
  await expect(row(3)).toHaveAttribute('aria-label','Home')
  await shortcut('Meta+Shift+z')
  await expect(row(3)).toHaveAttribute('aria-label','Edited')
  assert.equal(hash(await readFile(file)),hash(input.bytes))
  assert.deepEqual(errors,[])
  console.log('PASS all 64 rendered images, automatic link, back, Esc, selection and history',{
    sketchVersion,rawImageBytes:input.raw,totalDataUriBytes:input.encoded,extraWindows,ipcCalls:calls.length,rtl,
    manifest:hash(manifest),source:hash(input.bytes),
  })
}catch(error){console.error(error);throw error}
finally{await closeTestElectron(scratch,app)}

function id(n){return '67000000-0000-4000-8000-'+String(n).padStart(12,'0')}
function sample(i){return [32+(i%4)*60,32+(Math.floor(i/4)%4)*60,32+Math.floor(i/16)*60,255]}

function makeSketch(){
  const rect=(x,y,width,height)=>({_class:'rect',x,y,width,height})
  const frame=(n,name,x)=>({_class:'group',groupBehavior:1,clippingBehavior:1,do_objectID:id(n),name,frame:rect(x,0,320,360),layers:[]})
  const home=frame(3,'Home',0), last=frame(4,'End',rtl?-420:420)
  home.isFlowHome=true
  const word=n=>{const data=Buffer.alloc(4);data.writeUInt32BE(n);return data}
  const chunk=(kind,data)=>{
    const body=Buffer.concat([Buffer.from(kind),data])
    return Buffer.concat([word(data.length),body,word(crc32(body))])
  }
  const assets={}
  let raw=0,encoded=0
  for(let i=0;i<64;i++){
    const image=Buffer.alloc((512*4+1)*512)
    const color=Buffer.from(sample(i))
    // Vary a narrow stripe as well as the large test patches.
    for(let y=0;y<512;y++){
      const start=y*2049+1
      image.fill(color,start,start+2048)
      for(let x=0;x<64;x++){
        image[start+4*x+1]=x*4
        image[start+4*x+2]=y&255
      }
    }
    const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
      chunk('IHDR',Buffer.concat([word(512),word(512),Buffer.from([8,6,0,0,0])])),
      chunk('IDAT',deflateSync(image,{level:0})),chunk('IEND',Buffer.alloc(0))])
    raw+=png.length
    encoded+='data:image/png;base64,'.length+Math.ceil(png.length/3)*4
    const ref='images/'+createHash('sha1').update(png).digest('hex')+'.png'
    assets[ref]=png
    home.layers.push({_class:'bitmap',do_objectID:id(100+i),name:'Tile '+i,
      frame:rect((i%8)*40,Math.floor(i/8)*40,40,40),image:{_class:'MSJSONFileReference',_ref_class:'MSImageData',_ref:ref}})
  }
  for(const [parent,n,name,target] of [[home,5,'Next','automatic'],[last,6,'Previous','back']]){
    parent.layers.push({_class:'MSImmutableHotspotLayer',do_objectID:id(n),name,frame:rect(0,324,320,32),
      flow:{_class:'MSImmutableFlowConnection',interactionTrigger:1,interactionAction:1,duration:0,
        animationType:-1,destinationArtboardID:target}})
  }
  const key='pages/'+id(2)
  const files={
    'document.json':{_class:'document',do_objectID:id(1),colorSpace:1,pages:[{_class:'MSJSONFileReference',_ref_class:'MSImmutablePage',_ref:key}]},
    'meta.json':{app:'com.bohemiancoding.sketch3',appVersion:'2026.4.1',version:197,compatibilityVersion:99},
    'user.json':{},[key+'.json']:{_class:'page',do_objectID:id(2),name:'Screens',layers:[home,last]},
  }
  assert.equal(Object.keys(assets).length,64)
  assert.ok(raw>64*1024*1024)
  const text=Object.fromEntries(Object.entries(files).map(([k,v])=>[k,strToU8(JSON.stringify(v))]))
  return {bytes:zipSync({...text,...assets},{mtime:new Date(2026,0,1),level:1}),raw,encoded}
}
