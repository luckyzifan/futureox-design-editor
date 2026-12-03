// Whole frame, native PNG oracle and the actual 2x window projection.
// Deliberately don't use a fixture rendered by the project under test.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { withGhentWindow } from './ghent-window.mjs'
const {zipSync,strToU8}=createRequire(new URL('../../design-client/package.json',import.meta.url))('fflate')
const id=n=>'F112277A-4321-4ED1-A01C-'+String(n).padStart(12,'0')
const box=(x,y,width,height)=>({_class:'rect',x,y,width,height})
const tool=process.env.SKETCHTOOL
assert.match(execFileSync(tool,['--version'],{encoding:'utf8'}),/2026\.4\.1 \(238420\)/)
const sha=b=>createHash('sha256').update(b).digest('hex')
function fixture() {
  const page='pages/'+id(1)
  const layers=[4,6,8,12,16,20,24,32].map((radius,i)=>({
    _class:'rectangle',name:'R'+radius,do_objectID:id(10+i),
    frame:box(72*i+4,4,64,64),
    points:['{0, 0}','{1, 0}','{1, 1}','{0, 1}'].map(point=>({_class:'curvePoint',point,cornerRadius:radius,curveMode:1})),
    style:{_class:'style',corners:{_class:'MSImmutableStyleCorners',style:0,radii:[radius]},
      fills:[{_class:'fill',isEnabled:true,fillType:0,color:{_class:'color',red:0,green:0,blue:0,alpha:1}}]},
  }))
  const entries={
    'meta.json': {version:197,compatibilityVersion:99,appVersion:'2026.4.1',build:238420},
    'user.json': {},
    'document.json':{_class:'document',do_objectID:id(0),colorSpace:1,pages:[{_class:'MSJSONFileReference',_ref_class:'MSImmutablePage',_ref:page}]},
    [page+'.json']:{_class:'page',name:'Radii',do_objectID:id(1),layers:[{
      _class:'group',name:'Corners',do_objectID:id(2),frame:box(0,0,576,72),
      layers,groupBehavior:1,clippingBehavior:1,style:{_class:'style'},
      exportOptions:{_class:'exportOptions',shouldTrim:false,exportFormats:[1,2].map(scale=>({
        _class:'exportFormat',fileFormat:'png',scale,name:scale===1?'':'@2x',
        absoluteSize:0,visibleScaleType:0,namingScheme:0,
      }))},
    }]},
  }
  return zipSync(Object.fromEntries(Object.entries(entries).map(([k,v])=>[k,strToU8(JSON.stringify(v))])),{mtime:new Date(2026,0,1)})
}

await withGhentWindow(async({file,scratch,app,page,inspector,expect,row,camera,press,shot})=>{
  execFileSync(tool,['export','pages',file,'--bounds=0,0,576,72','--scales=1,2','--formats=png','--output='+scratch.root],{timeout:60000})
  async function compare(scale, bytes, origin) {
    const native=await readFile(path.join(scratch.root,scale===1?'Radii.png':'Radii@2x.png'))
    const metrics=await page.evaluate(async ({actual,want,origin})=>{
      async function decode(data) {
        const img=await createImageBitmap(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:'image/png'}))
        const ctx=new OffscreenCanvas(img.width,img.height).getContext('2d')
        ctx.drawImage(img,0,0)
        img.close()
        return ctx
      }
      const a=await decode(actual), b=await decode(want)
      const {width,height}=b.canvas
      if (!origin && (a.canvas.width!==width||a.canvas.height!==height)) throw Error('Wrong download dimensions')
      const source=a.getImageData(...(origin||[0,0]),width,height).data
      const oracle=b.getImageData(0,0,width,height).data
      let max=0,gt16=0,sum=0,edges=0
      const bg=source[0]
      for (let i=0;i<oracle.length;i+=4) {
        const alpha=oracle[i+3]
        const diff=origin ? Math.abs(source[i]-Math.round(bg*(255-alpha)/255)) : Math.abs(source[i+3]-alpha)
        if (alpha>0 && alpha<255) edges++
        if (diff>16) gt16++
        sum+=diff;max=Math.max(diff,max)
      }
      return {width,height,edges,gt16,max,sum,bg}
    },{actual:bytes.toString('base64'),want:native.toString('base64'),origin})
    console.log(JSON.stringify({source:sha(await readFile(file)),native:sha(native),actual:sha(bytes),scale,origin,metrics}))
    assert.equal(metrics.width,576*scale)
    assert.equal(metrics.height,72*scale)
    assert.ok(metrics.edges>200,'Missing native corners')
    if (origin) assert.ok(metrics.bg >= 240)
    return metrics
  }
  await row(2).click()
  await press('Meta+0')
  await press('Meta+3')
  await press('Control+Escape')
  await page.mouse.move(9,14)
  const at=await camera()
  const dpr=await page.evaluate(()=>devicePixelRatio)
  assert.equal(dpr,2)
  const origin=at(0,0).map(c=>Math.round(c*dpr))
  const checks=[await compare(2,await page.screenshot({scale:'device'}),origin)]
  await shot('round-corners')
  await row(2).click()
  const panel=inspector.getByRole('region',{name:'图层导出设置'})
  await panel.getByRole('button',{name:'预览并导出此图层'}).click()
  await expect(panel.getByRole('status')).toHaveText('已生成 2 个文件',{timeout:30000})
  for (const scale of [1,2]) {
    const name=scale===1?'Corners.png':'Corners@2x.png'
    const destination=path.join(scratch.root,name)
    await app.evaluate(({BrowserWindow},dest)=>{
      const host=BrowserWindow.getAllWindows()[0].webContents
      globalThis.cornerDownload=new Promise((resolve,reject)=>{
        host.session.once('will-download',(event,file,owner)=>{
          if (owner!==host) {event.preventDefault();reject(Error('Wrong owner'));return}
          file.setSavePath(dest)
          file.once('done',(_,state)=>state==='completed'?resolve():reject(Error(state)))
        })
      })
    },destination)
    await panel.getByRole('link',{name,exact:true}).click()
    await app.evaluate(()=>globalThis.cornerDownload)
    checks.push(await compare(scale,await readFile(destination)))
  }
  for (const {max,gt16} of checks) {
    assert.equal(gt16,0)
    assert.ok(max<=4,'Maximum native round coverage difference: '+max)
  }
},{fixture,id,readyLayer:2,filename:'Corners.sketch',bounds:[576,72]})
