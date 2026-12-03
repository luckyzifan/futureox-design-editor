// The two symbols have different aspect ratios at each placement.
// Explicit relative sizing belongs to their children, not an affine scale.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

const scaled = process.argv.includes('--scaled')
const tool = process.env.SKETCHTOOL
assert.ok(tool, 'Set SKETCHTOOL to the signed 2026.4.1 executable')
const run = (...args) => execFileSync(tool, args, {encoding:'utf8',timeout:60000})
assert.match(run('--version'),/2026\.4\.1 \(238420\)/)
const {zipSync,strToU8,unzipSync}=createRequire(new URL('../../design-client/package.json',import.meta.url))('fflate')
const id = n => '77000000-0000-4000-8000-' + String(n).padStart(12,'0')
const member = 'pages/'+id(1)
const rect = (x,y,width,height) => ({_class:'rect',x,y,width,height})
const relative = {horizontalSizing:3,verticalSizing:3,horizontalPins:0,verticalPins:0,resizingConstraint:63}
const style = (r, auto, ink) => ({
  _class:'style', corners:{_class:'MSImmutableStyleCorners',style:0,radii:[r],prefersConcentric:auto},
  fills:ink ? [{_class:'fill',fillType:0,isEnabled:true,color:{
    _class:'color',red:+(ink==='red'),green:+(ink==='green'),blue:+(ink==='blue'),alpha:1,
  }}] : [],
})
const master = (n, frame, radius, color, child) => ({
  _class:'symbolMaster',name:'Main'+n,frame, do_objectID:id(n),symbolID:id(n+1000),
  groupBehavior:1,clippingBehavior:1,allowsOverrides:true,style:style(radius,true,color),layers:[child],
})
const place = (n, component, frame, radius) => ({
  _class:'symbolInstance',do_objectID:id(n),name:'Placed'+n,symbolID:id(component+1000),
  frame, scale:1, overrideValues:[],style:style(radius,true), ...relative,
})

function fixture() {
  const face = {
    _class:'rectangle', do_objectID:id(101),name:'Face',frame:rect(2,2,28,28),style:style(6,true,'blue'),
    points:['{0, 0}','{1, 0}','{1, 1}','{0, 1}'].map(point=>({_class:'curvePoint',point,cornerRadius:6,curveMode:1})),
    ...relative,
  }
  const badge = master(100,rect(0,0,32,32),8,'red',face)
  const outer = master(104,rect(0,96,64,64),20,'green',place(105,100,rect(4,4,44,48),16))
  if (scaled) {
    badge.style.corners.prefersConcentric = false
    outer.layers[0].scale = 1.5
    delete outer.layers[0].style
  }
  const panel = {
    _class:'group',do_objectID:id(109),name:'Tile',frame:rect(80,96,104,104),
    groupBehavior:1,clippingBehavior:2,style:style(30,false),
    layers:[place(110,104,rect(5,10,88,76),25)],
    exportOptions:{_class:'exportOptions',shouldTrim:false,exportFormats:[{
      _class:'exportFormat',name:'',fileFormat:'png',scale:1,absoluteSize:0,visibleScaleType:0,namingScheme:0,
    }]},
  }
  const data = {
    'meta.json':{version:197,compatibilityVersion:99,appVersion:'2026.4.1',build:238420,app:'com.bohemiancoding.sketch3'},
    'document.json':{_class:'document',do_objectID:id(0),colorSpace:1,
      pages:[{_class:'MSJSONFileReference',_ref_class:'MSImmutablePage',_ref:member}]},
    'user.json':{},
    [member+'.json']:{_class:'page',name:'Badges',do_objectID:id(1),layers:[badge,outer,panel]},
  }
  return zipSync(Object.fromEntries(Object.entries(data).map(([key,value])=>[key,strToU8(JSON.stringify(value))])),
    {mtime:new Date(2026,0,1)})
}

async function reference(file,dir) {
  await mkdir(dir)
  run('export','layers',file,'--items='+id(109),'--formats=png,svg','--output='+dir)
  const svg = await readFile(path.join(dir,'Tile.svg'),'utf8')
  const png = await readFile(path.join(dir,'Tile.png'))
  const radius = scaled ? 8.4375 : 16.6875
  assert.ok(svg.includes('x="3.78125" y="3.5625" width="52.9375" height="49.875" rx="'+radius+'"'))
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[104,104])
  return png
}

async function check({row,app,page,expect,file,scratch,shot}) {
  const native = await reference(file,path.join(scratch.root,'native'))
  await row(109).click()
  const panel = page.getByRole('region',{name:'图层导出设置'})
  await panel.getByRole('button',{name:'预览并导出此图层',exact:true}).click()
  await expect(panel.getByRole('status')).toHaveText('已生成 1 个文件')
  const difference = await panel.getByAltText('图层导出预览 1').evaluate(async(img, bytes)=>{
    await img.decode()
    if (img.naturalWidth !== 104 || img.naturalHeight !== 104) throw Error('Invalid PNG viewport')
    const expected = await createImageBitmap(new Blob([new Uint8Array(bytes)],{type:'image/png'}))
    const read = image => {
      const ctx = new OffscreenCanvas(104,104).getContext('2d',{colorSpace:'srgb'})
      ctx.drawImage(image,0,0)
      return ctx.getImageData(0,0,104,104).data
    }
    const control = read(expected), actual = read(img)
    expected.close()
    let max=0, sum=0
    for(let i=0; i<actual.length; i++) {
      const a = i | 3
      const premul = p => i === a ? p[i] : Math.round(p[i]*p[a]/255)
      const diff = Math.abs(premul(actual)-premul(control))
      max=Math.max(max,diff)
      sum+=diff
    }
    return {max,mean:sum/actual.length}
  },Array.from(native))
  console.log('Project PNG versus Sketch',difference)
  assert.ok(difference.max<=34 && difference.mean<=0.3)
  const dest = path.join(scratch.root,'Copy.sketch')
  await app.evaluate(({BrowserWindow},target)=>{
    const contents=BrowserWindow.getAllWindows()[0].webContents
    globalThis.copy=new Promise((resolve,reject)=>{
      contents.session.once('will-download',(event,item,owner)=>{
        if(owner!==contents || !item.getFilename().endsWith('.sketch')) {
          event.preventDefault()
          reject(Error('Unexpected download'))
          return
        }
        item.setSavePath(target)
        item.once('done',(_,result)=>result==='completed'?resolve():reject(Error(result)))
      })
    })
    void globalThis.copy.catch(()=>{})
  },dest)
  await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
  await page.getByRole('button',{name:/导出 Sketch（兼容格式）/}).click()
  await expect.poll(()=>readFile(dest).then(b=>b.length,()=>0)).toBeGreaterThan(12)
  await app.evaluate(()=>globalThis.copy)
  const layers=JSON.parse(Buffer.from(unzipSync(await readFile(dest))[member+'.json'])).layers
  const inner=layers.find(n=>n.do_objectID===id(104)).layers[0]
  const outer=layers.find(n=>n.do_objectID===id(109)).layers[0]
  for (const [node,source,name,w,h,r] of [[inner,100,'Placed105',44,48,scaled ? undefined : 16],[outer,104,'Placed110',88,76,25]]) {
    assert.equal(node._class,'symbolInstance')
    assert.deepEqual([node.symbolID,node.name,node.frame.width,node.frame.height,node.style.corners?.radii[0]],
      [id(source+1000),name,w,h,r])
  }
  assert.equal(inner.scale, scaled ? 1.5 : 1)
  assert.deepEqual(await reference(dest,path.join(scratch.root,'copy')),native)
  await shot('nested-instance-corners')
  console.log('PASS nested relative sizes, Auto corners and original symbol links')
}

console.log('Fixture SHA-256',createHash('sha256').update(fixture()).digest('hex'))
if (process.argv.includes('--native-only')) {
  const scratch = await createTestScratch('nested-instance-')
  try {
    const file=path.join(scratch.root,'Badge.sketch')
    await writeFile(file,fixture())
    await reference(file,path.join(scratch.root,'native'))
  } finally { await closeTestElectron(scratch) }
} else {
  const {withGhentWindow}=await import('./ghent-window.mjs')
  await withGhentWindow(check,{fixture,id,readyLayer:109,filename:'Badge.sketch',bounds:[184,200]})
}
