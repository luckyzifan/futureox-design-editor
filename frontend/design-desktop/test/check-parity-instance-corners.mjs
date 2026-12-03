// A symbol with automatic corners used in two different frames.
// Both the native reference and exported copies use Sketch's PNG exporter.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { withGhentWindow } from './ghent-window.mjs'
const {zipSync,unzipSync,strToU8}=createRequire(new URL('../../design-client/package.json',import.meta.url))('fflate')
const id=n=>'A18E3372-7F3B-4675-8077-'+String(n).padStart(12,'0')
const tool=process.env.SKETCHTOOL
const member='pages/'+id(1)
function fixture() {
  const frame=(x,y,width=40,height=40)=>({_class:'rect',x,y,width,height})
  const style=(r,auto=false,fill=false)=>({_class:'style',
    corners:{_class:'MSImmutableStyleCorners',style:0,radii:[r],prefersConcentric:auto},
    fills:fill?[{_class:'fill',fillType:0,isEnabled:true,color:{_class:'color',red:0,green:0,blue:1,alpha:1}}]:[],
  })
  const source={_class:'symbolMaster',symbolID:id(30),do_objectID:id(2),name:'Badge',
    frame:frame(0,0),groupBehavior:1,clippingBehavior:1,style:style(3,true,true),allowsOverrides:true,
    layers:[{_class:'rectangle',do_objectID:id(3),name:'Face',frame:frame(0,0),style:style(0,false,true),
      points:['{0, 0}','{1, 0}','{1, 1}','{0, 1}'].map(point=>({_class:'curvePoint',point,curveRadius:0,curveMode:1}))}]}
  const panels=[4,10].map((inset,i)=>({_class:'group',name:i?'B':'A',frame:frame(80+i*80,0,64,64),
    groupBehavior:1,clippingBehavior:2,do_objectID:id(4+2*i),style:style(20),layers:[{
      _class:'symbolInstance',symbolID:id(30),do_objectID:id(5+2*i),name:'Badge',
      frame:frame(inset,12),style:style(20-inset,true),scale:1,overrideValues:[],
    }]}))
  const entries={
    'document.json':{_class:'document',do_objectID:id(0),colorSpace:1,pages:[{_class:'MSJSONFileReference',_ref_class:'MSImmutablePage',_ref:member}]},
    'meta.json':{version:197,compatibilityVersion:99,appVersion:'2026.4.1',build:238420},'user.json':{},
    [member+'.json']:{_class:'page',name:'Instances',do_objectID:id(1),layers:[source,...panels]},
  }
  return zipSync(Object.fromEntries(Object.entries(entries).map(([name,d])=>[name,strToU8(JSON.stringify(d))])),{mtime:new Date(2026,0,1)})
}
await withGhentWindow(async({app,page,expect,row,press,shot,scratch,file,camera,inspector})=>{
  assert.match(execFileSync(tool,['--version'],{encoding:'utf8'}),/2026\.4\.1 \(238420\)/)
  async function download(name) {
    const filename=path.join(scratch.root,name+'.sketch')
    await app.evaluate(({BrowserWindow},target)=>{
      globalThis.instanceExport=new Promise((resolve,reject)=>{
        BrowserWindow.getAllWindows()[0].webContents.session.once('will-download',(_,item)=>{
          item.setSavePath(target)
          item.once('done',(_,status)=>status==='completed'?resolve():reject(Error(status)))
        })
      })
    },filename)
    await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
    await page.getByRole('button',{name:/导出 Sketch（兼容格式）/}).click()
    await app.evaluate(()=>globalThis.instanceExport)
    return filename
  }
  async function native(file,sub) {
    const dir=path.join(scratch.root,sub)
    await mkdir(dir)
    execFileSync(tool,['export','layers',file,'--items='+[id(4),id(6)].join(','),'--output='+dir,'--formats=png'],{timeout:60000})
    const pixels=async name=>page.evaluate(async data=>{
      const bitmap=await createImageBitmap(new Blob([new Uint8Array(data)],{type:'image/png'}))
      const ctx=new OffscreenCanvas(64,64).getContext('2d')
      if(bitmap.width!==64||bitmap.height!==64)throw Error('Invalid reference dimensions')
      ctx.drawImage(bitmap,0,0);bitmap.close()
      return Array.from(ctx.getImageData(0,0,64,64).data)
    },Array.from(await readFile(path.join(dir,name+'.png'))))
    return [await pixels('A'),await pixels('B')]
  }
  async function inspect(filename,first) {
    const layers=JSON.parse(Buffer.from(unzipSync(await readFile(filename))[member+'.json'])).layers
    assert.deepEqual(layers.slice(1).map(f=>f.layers[0].style.corners?.radii[0]),[first,10])
    assert.ok(layers.slice(1).every(f=>f.layers[0].symbolID===id(30)&&f.layers[0].style.corners.prefersConcentric))
  }
  const ref=await native(file,'ref')
  const initial=await download('Start')
  const actual=await native(initial,'written')
  const differences=actual.map((a,i)=>a.reduce((max,v,j)=>Math.max(max,Math.abs(v-ref[i][j])),0))
  console.log('Maximum native RGBA differences in the two placements',differences)
  assert.deepEqual(differences,[0,0])
  await inspect(initial,16)
  await row(4).click()
  if(!await row(5).isVisible()) await row(4).press('ArrowRight')
  await row(5).click()
  await press('ArrowLeft')
  await camera()
  await expect(inspector.getByLabel('X',{exact:true})).toHaveValue('3')
  const moved=await download('Moved')
  await inspect(moved,17)
  execFileSync(tool,['migrate',moved],{timeout:60000})
  await inspect(moved,17)
  await press('Meta+z')
  await camera()
  await inspect(await download('Restored'),16)
  await shot('instance-corners')
  console.log('PASS unique automatic corners, movement, undo, native shape and component links')
},{fixture,id,readyLayer:4,filename:'Instances.sketch',bounds:[224,64]})
