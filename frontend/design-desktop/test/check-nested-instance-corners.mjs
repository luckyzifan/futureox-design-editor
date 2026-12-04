// The two symbols have different aspect ratios at each placement.
// Explicit relative sizing belongs to their children, not an affine scale.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { id, member, nestedInstanceFixture } from './nested-instance-fixture.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

const scaled = process.argv.includes('--scaled')
const tool = process.env.SKETCHTOOL
assert.ok(tool, 'Set SKETCHTOOL to the signed 2026.4.1 executable')
const run = (...args) => execFileSync(tool, args, {encoding:'utf8',timeout:60000})
assert.match(run('--version'),/2026\.4\.1 \(238420\)/)
const {unzipSync}=createRequire(new URL('../../design-client/package.json',import.meta.url))('fflate')
const fixture = () => nestedInstanceFixture(scaled)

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
