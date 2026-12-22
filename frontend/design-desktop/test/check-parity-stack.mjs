// Compare two wrapped stacks to detached Sketch 238420 objects, then use
// the actual Electron inspector and its compatible-file download.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { stackFixture, stackId } from './ghent-stack-fixture.mjs'
import { withGhentWindow } from './ghent-window.mjs'

const tool = process.env.SKETCHTOOL
assert.match(execFileSync(tool,['--version'],{encoding:'utf8'}), /2026\.4\.1 \(238420\)/)
const modes = ['start','center','end','space-between','space-around','space-evenly']
function oracle(layer) {
  // Trigger native layout. Reading only the saved positions misses reversals
  // that happen on the very first edit after opening the file.
  const script = `var dom=require("sketch/dom"), input=${JSON.stringify(layer)}, positions=[];
    for(var mode=0;mode<6;mode++) {
      input.groupLayout.alignContent=mode;
      var group=dom.fromSketchJSON(input), page=new dom.Page({layers:[group]});
      var data=MSDocumentData.alloc().init();
      data.addPage(page.sketchObject);
      var gap=group.stackLayout.gap;
      group.stackLayout.gap=gap+1;
      group.stackLayout.gap=gap;
      group.stackLayout.apply();
      positions.push(group.layers.map(l=>[l.name,l.frame.x,l.frame.y]));
    }
    console.log(JSON.stringify(positions))`
  const text=execFileSync(tool,['run-script','--without-activating',script],{encoding:'utf8',timeout:60000})
  return JSON.parse(text.trim().replace(/^'|'$/g,'')).map(data=>new Map(data.map(([name,x,y])=>[name,[x,y]])))
}
await withGhentWindow(async ({client,file,scratch,expect,app,page,inspector,row,press,camera,shot})=>{
  const readLayers = async source => {
    const members = client('fflate').unzipSync(await readFile(source))
    return JSON.parse(Buffer.from(members['pages/'+stackId(1)+'.json'])).layers
  }
  const layers = await readLayers(file)
  const snap = async (id, [x,y]) => {
    await row(id).click()
    for (const [key,n] of [['X',x],['Y',y]])
      await expect.poll(async()=>Number(await inspector.getByLabel(key,{exact:true}).inputValue())).toBeCloseTo(n,2)
  }
  for (const [id,start,label] of [[2,10,'Row'],[3,20,'Col']]) {
    const layer = layers.find(l=>l.do_objectID===stackId(id))
    assert.equal(layer.groupLayout.stackingOrder,1,'forward-flow export must specify Last on Top')
    const positions = oracle(layer)
    assert.deepEqual(positions[0].get(label+' 1'),[10,10])
    if (id===2) assert.deepEqual(positions[4].get('Row 8'),[84,124])
    await row(id).click()
    if (!await row(start).isVisible()) await row(id).press('ArrowRight')
    for (const [code,mode] of modes.entries()) {
      await row(id).click()
      await inspector.getByLabel('换行对齐',{exact:true}).selectOption(mode)
      await camera()
      for (const n of [1,4,8]) await snap(start+n-1,positions[code].get(label+' '+n))
    }
    console.log('PASS',label,'first, middle and last in all six native wrapping modes')
  }

  await row(2).click()
  const panel=inspector.getByTestId('sketch-stack-controls')
  const alignment=panel.getByLabel('换行对齐')
  await alignment.selectOption('start')
  await panel.getByLabel('交叉轴对齐').selectOption('end')
  await snap(12,[158,10])
  await press('ArrowDown')
  await snap(12,[158,10])
  await press('ArrowRight')
  await snap(12,[10,62])
  await press('Meta+z')
  await snap(12,[158,10])
  await row(2).click()
  await alignment.selectOption('space-around')
  await expect(panel.getByLabel('交叉轴对齐')).toHaveValue('end')
  const settings=panel.getByRole('button',{name:'层叠设置'})
  await settings.click()
  const dialog=panel.getByRole('dialog',{name:'层叠设置'})
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('重叠顺序').selectOption('first-on-top')
  await dialog.getByLabel('边框计入布局').check()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(panel).toBeVisible()
  await snap(10,[10,12])
  await row(2).click()
  await panel.getByLabel('切换单独填充').click()
  await panel.getByLabel('成对填充值').click()
  const left=panel.getByLabel('左内边距',{exact:true})
  await left.fill('8'); await left.press('Enter')
  for(const name of ['上','右','下','左']) await expect(panel.getByLabel(name+'内边距',{exact:true})).toHaveValue('8')
  await press('Meta+z')
  await expect(left).toHaveValue('10')
  await panel.getByLabel('成对填充值').click()
  await panel.getByLabel('切换单独填充').click()
  await panel.getByLabel('在堆栈中换行项目').click()
  await expect(alignment).toHaveCount(0)
  await panel.getByLabel('在堆栈中换行项目').click()
  await expect(alignment).toHaveValue('space-around')
  await press('Meta+1')
  await camera()
  const toggle = panel.getByLabel('在堆栈中换行项目')
  await expect(toggle).toHaveAttribute('aria-pressed','true')
  await expect(toggle).toHaveCSS('background-color','rgb(89, 91, 255)')
  await page.mouse.move(10,53)
  await expect(page.locator('.editor-shell > footer')).toHaveCSS('opacity','0')
  await shot('stack-inspector')
  await press('Meta+Alt+Shift+f')
  await expect(page.getByTestId('sketch-stack-controls')).toHaveCount(0)
  await press('Meta+Alt+Shift+s')
  await expect(alignment).toHaveValue('space-around')
  const saved=path.join(scratch.root,'Export.sketch')
  await app.evaluate(({BrowserWindow},file)=>{
    globalThis.stackExport=new Promise((resolve,reject)=>{
      BrowserWindow.getAllWindows()[0].webContents.session.once('will-download',(_,item)=>{
        item.setSavePath(file)
        item.once('done',(_,state)=>state==='completed'?resolve():reject(Error(state)))
      })
    })
  },saved)
  await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
  await page.getByRole('button',{name:/导出 Sketch（兼容格式）/}).click()
  await app.evaluate(()=>globalThis.stackExport)
  execFileSync(tool,['migrate',saved],{timeout:60000})
  const frame=(await readLayers(saved)).find(l=>l.name==='Harbor')
  assert.deepEqual([frame.groupLayout.stackingOrder,frame.groupLayout.alignContent,frame.groupLayout.alignItems],[0,4,2])
  assert.equal(frame.groupLayout.bordersAffectLayout,true)
  assert.deepEqual(oracle(frame)[4].get('Row 8'),[84,124])
  console.log('PASS stack keys, padding, settings, Figma isolation and real Sketch reflow')
},{fixture:stackFixture,id:stackId,readyLayer:2,filename:'Harbor.sketch',bounds:[495,264]})
