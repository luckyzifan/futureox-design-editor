// Replay both Sketch shortcuts against one nested source. Compare the
// exported symbol links, overrides and appearance using Sketch itself.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { id, member, nestedInstanceFixture } from './nested-instance-fixture.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

const tool=process.env.SKETCHTOOL
assert.ok(tool,'Set SKETCHTOOL to Sketch 2026.4.1')
const run=(...args)=>execFileSync(tool,args,{encoding:'utf8',timeout:60000})
assert.match(run('--version'),/2026\.4\.1 \(238420\)/)
const {zipSync,strToU8,unzipSync}=createRequire(new URL('../../design-client/package.json',import.meta.url))('fflate')
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const overridden=process.argv.includes('--overrides')
const scaled=process.argv.includes('--scaled')
const key=member+'.json'
function fixture() {
  const source=nestedInstanceFixture(scaled)
  if(!overridden)return source
  const files=unzipSync(source)
  const page=JSON.parse(Buffer.from(files[key]))
  page.layers[2].layers[0].overrideValues=[{_class:'overrideValue',overrideName:id(105)+'/'+id(101)+'_isVisible',value:false}]
  files[key]=strToU8(JSON.stringify(page))
  return zipSync(files,{mtime:new Date(2026,0,1)})
}

async function nativeTile(file,folder) {
  await mkdir(folder)
  run('export','layers',file,'--items='+id(109),'--formats=png,svg','--output='+folder)
  const svg=await readFile(path.join(folder,'Tile.svg'),'utf8')
  assert.equal(svg.includes('id="Face"'),!overridden)
  const png=await readFile(path.join(folder,'Tile.png'))
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[104,104])
  return digest(png)
}

async function check({app,page,expect,press,row,sel,camera,shot,file,native,scratch}) {
  const reference=await nativeTile(file,path.join(scratch.root,'reference'))
  const switchTo=layout=>page.locator('.ui-mode-switch').getByRole('button',{name:layout,exact:true}).click()
  async function selectInstance() {
    await row(109).click()
    if(!await row(110).isVisible())await row(109).press('ArrowRight')
    await row(110).click()
    await sel(110)
  }
  async function archive(name) {
    await camera()
    const dest=path.join(scratch.root,name+'.sketch')
    await app.evaluate(({BrowserWindow},target)=>{
      const contents=BrowserWindow.getAllWindows()[0].webContents
      globalThis.detachFile=new Promise((resolve,reject)=>{
        contents.session.once('will-download',(event,item,owner)=>{
          if(owner!==contents||!item.getFilename().endsWith('.sketch')) {
            event.preventDefault()
            reject(Error('Unexpected download'))
            return
          }
          item.setSavePath(target)
          item.once('done',(_,status)=>status==='completed'?resolve():reject(Error(status)))
        })
      })
      void globalThis.detachFile.catch(()=>{})
    },dest)
    await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
    await page.getByRole('button',{name:/导出 Sketch（兼容格式）/}).click()
    await expect.poll(()=>readFile(dest).then(b=>b.length,()=>0)).toBeGreaterThan(12)
    await app.evaluate(()=>globalThis.detachFile)
    const saved=path.join(scratch.root,name+'-native.sketch')
    run('migrate',dest,'--output='+saved)
    const layers=JSON.parse(Buffer.from(unzipSync(await readFile(saved))[key])).layers
    const outer=layers.find(n=>n.do_objectID===id(109)).layers[0]
    const source=layers.find(n=>n.do_objectID===id(104))
    assert.ok(source, 'Source frame must remain on its page')
    const png=await nativeTile(saved,path.join(scratch.root,name))
    console.log(name,source._class,outer._class,outer.layers?.[0]?._class,png)
    assert.equal(png,reference,'Reopening after detach must preserve the complete tile')
    return {source,outer}
  }
  function restored({source,outer}) {
    assert.equal(source._class,'symbolMaster')
    assert.equal(outer.symbolID,id(1104))
    assert.equal(outer._class,'symbolInstance')
  }
  function verify({source,outer},deep,sourceRemoved=false) {
    const frame=n=>[n.frame.x,n.frame.y,n.frame.width,n.frame.height]
    assert.equal(source._class,sourceRemoved?'group':'symbolMaster')
    assert.equal(outer._class,'group')
    assert.equal(outer.groupBehavior,1)
    assert.equal(outer.name,'Placed110')
    assert.deepEqual(frame(outer),[5,10,88,76])
    const inner=outer.layers[0]
    assert.equal(inner.name,'Placed105')
    assert.deepEqual(frame(inner),[5.5,4.75,60.5,57])
    if(deep) {
      assert.equal(inner._class,'group')
      const face=inner.layers[0]
      assert.deepEqual(frame(face),[3.78125,3.5625,52.9375,49.875])
      assert.equal(face.isVisible,!overridden)
    } else {
      assert.equal(inner._class,'symbolInstance')
      assert.equal(inner.symbolID,id(1100))
      assert.equal(inner.scale,scaled?1.5:1)
      if(overridden) assert.ok(inner.overrideValues.some(v=>v.overrideName===id(101)+'_isVisible'&&!v.value))
    }
  }
  await selectInstance()
  await press('Meta+Shift+y')
  verify(await archive('single'),false)
  await press('Meta+z')
  restored(await archive('undo-single'))
  await press('Meta+Alt+Shift+y')
  verify(await archive('all'),true)
  await press('Meta+z')
  await press('Meta+Alt+y')
  verify(await archive('alias'),false)
  await press('Meta+z')
  await row(104).click()
  const prompt=page.getByRole('dialog',{name:'您确定要移除这个组件来源吗？'})
  await press('Meta+Shift+y')
  await expect(prompt).toBeVisible()
  await expect(prompt).toContainText('该组件来源将转换为画框，其所有实例将被分离。')
  await shot('detach-source')
  await prompt.getByRole('button',{name:'取消'}).click()
  restored(await archive('cancel'))
  await row(104).click()
  await native('分离')
  await prompt.getByRole('button',{name:'移除'}).click()
  await expect(prompt).toBeHidden()
  verify(await archive('source'),false,true)
  await press('Meta+z')
  restored(await archive('undo-source'))
  await selectInstance()
  await native('分离全部内容')
  verify(await archive('menu'),true)
  await press('Meta+z')
  await selectInstance()
  await page.locator('.sketch-source-actions').getByRole('button',{name:'更多选项'}).click()
  await page.getByRole('menuitem',{name:/分离实例/}).click()
  verify(await archive('more'),false)
  await press('Meta+z')
  await switchTo('Figma')
  await press('Meta+Alt+Shift+y')
  await press('Meta+Shift+y')
  await switchTo('Sketch')
  restored(await archive('figma-noop'))
  await selectInstance()
  await selectInstance()
  await page.locator('.sketch-source-actions').getByRole('button',{name:'更多选项'}).click()
  await page.getByRole('menuitem',{name:/分离实例/}).click()
  verify(await archive('more'),false)
  await press('Meta+z')
  await switchTo('Figma')
  await press('Meta+Alt+b')
  await switchTo('Sketch')
  verify(await archive('figma-key'),true)
  await press('Meta+z')
  restored(await archive('undo-figma'))
}

console.log('Input', digest(fixture()))
if(process.argv.includes('--native-only')) {
  const scratch=await createTestScratch('sketch-detach-')
  try {
    const file=path.join(scratch.root,'Detach.sketch')
    await writeFile(file,fixture())
    console.log('Sketch tile',await nativeTile(file,path.join(scratch.root,'ref')))
  } finally {await closeTestElectron(scratch)}
} else {
  const {withGhentWindow}=await import('./ghent-window.mjs')
  await withGhentWindow(check,{fixture,id,readyLayer:109,filename:'Detach.sketch',bounds:[184,200]})
}
