// Run after the current desktop build: bun frontend/design-desktop/test/sketch-inspector-2354.mjs
import assert from 'node:assert/strict'
import { initSync, import_sketch_json, export_sketch_json } from '../../design-client/src/generated/design-kernel/design_kernel.js'
import { readFile, writeFile } from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { blank, node, paint, stroke, effect } from '../../design-client/src/model.ts'
import { defaultLayerExportSetting, setSketchExportSize } from '../../design-client/src/export-metadata.ts'
import { setSketchNodeBinding } from '../../design-client/src/sketch-node-bindings.ts'
import { initializePicking } from '../../design-client/src/kernel/picking.ts'
import { encodeDocumentBinary } from '../../design-client/src/kernel/binfmt.ts'
import {assertCurrentDesktopBuild} from '../scripts/build-inputs.mjs'
import {waitForNativeZoomFrame} from '../scripts/lib/high-zoom-contract.mjs'
import {closeTestElectron,createTestScratch} from '../../../scripts/lib/test-scratch.mjs'
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = path.resolve(desktop, '../design-client')
const reqClient=createRequire(path.join(client, 'package.json'))
const reqDesktop=createRequire(path.join(desktop,'package.json'))
const {_electron,expect}=reqClient('@playwright/test')
const check=expect.configure({timeout:20000})
function makeFixture() {
  const doc=blank('Sketch inspector verification')
  doc.schemaVersion=38
  const orientation=node('rectangle',35,45,80,120)
  orientation.name='Orientation QA'
  orientation.constrainProportions=true
  orientation.fills=[paint('#33ab88')]
  const gradient=node('rectangle',145,45,140,110)
  gradient.name='Gradient QA'
  gradient.fills=[{...paint('#ef762c'),kind:'linear',
    stops:[{offset:.1,color:'#ef762c'},{offset:.23,color:'#184ff2'},{offset:.69,color:'#1e965c'},{offset:.9,color:'#ad126c'}]}]
  const style=node('rectangle',315,45,140,120)
  style.name='Style QA'
  style.fills=[{...paint('#76bbac'),blend:'multiply'},paint('#e1c584')]
  style.strokes=[{...stroke('#23578f',4),sideWeights:[2,3,4,5],paint:{...paint('#23578f'),blend:'screen'}},stroke('#a06690',1)]
  style.effects=[{...effect('shadow'),blend:'multiply'},effect('shadow'),effect('inner-shadow'),effect('inner-shadow'),effect('gaussian-blur')]
  style.exportSettings=[defaultLayerExportSetting(),{...defaultLayerExportSetting(),suffix:'@2x',scale:2}]
  setSketchExportSize(doc,style,0,{unit:'w',value:512})
  const palette=node('group',35,225,410,156)
  palette.name='Palette QA'
  const swatches=Array.from({length:16},(_,i)=>{
    const swatch=node('rectangle',10+(i%8)*44,10+Math.floor(i/8)*55,35,40)
    swatch.name='Swatch '+(i+1)
    swatch.fills=[paint('#'+(0x234568+i*0x079507).toString(16).padStart(6,'0'))]
    return swatch
  })
  palette.children=swatches.map(swatch=>swatch.id)
  const small=node('group',465,225,90,90)
  small.name='Small palette QA'
  const smallSwatch=node('rectangle',10,10,40,40)
  smallSwatch.fills=[paint('#2463b7')]
  small.children=[smallSwatch.id]

  function component(label,x,other) {
    const frame=node('frame',x,415,190,132)
    frame.name=label
    frame.component={properties:{},variants:{}}
    const text=node('text',15,15,80,35)
    text.name='Shared label'
    text.text='Component label'
    const shape=node('rectangle',25,65,50,30)
    shape.name=other?'Only B':'Only A'
    frame.children=[text.id,shape.id]
    setSketchNodeBinding(doc,frame,'sketchOverrideProperties',JSON.stringify([
      {_class:'overrideProperty',overrideName:text.id+'_stringValue',canOverride:true},
      {_class:'overrideProperty',overrideName:shape.id+'_isVisible',canOverride:other},
    ]))
    return [frame,text,shape]
  }
  const first=component('Source A QA',35,false),second=component('Source B QA',255,true)
  const all=[orientation,gradient,style,palette,small,...swatches,smallSwatch,...first,...second]
  for(const n of all)doc.nodes[n.id]=n
  doc.pages[0].children=[orientation,gradient,style,palette,small,first[0],second[0]].map(n=>n.id)
  return { doc, ids: { orientation: orientation.id, gradient: gradient.id, style: style.id,
    palette: palette.id, small: small.id, first: first[0].id, second: second[0].id } }
}

await assertCurrentDesktopBuild(desktop)
const module = await readFile(path.join(client, 'public/kernel/design_kernel_bg.wasm'))
await initializePicking({ wasm: new Uint8Array(module),
  font: new Uint8Array(await readFile(path.join(client, 'public/fonts/NotoSansSC.ttf'))) })
const fixture = makeFixture()
const { ids } = fixture
const originalBytes = Buffer.from(encodeDocumentBinary(fixture.doc))
const scratch=await createTestScratch('inspector2354-')
let app,child,failure
try {
  const input=path.join(scratch.root,'sketch-inspector.fd')
  await writeFile(input, originalBytes)
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    !/^(CORE_|VITE_DESIGN_|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(key)))
  app=await _electron.launch({executablePath:reqDesktop('electron'),args:[desktop,'--desktop-isolated-profile'],
    cwd:desktop,env:scratch.environment(env),chromiumSandbox:true,timeout:90000})
  child=app.process()
  const page=await app.firstWindow(),errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.setContentSize(1440,910);w.webContents.setBackgroundThrottling(false)})
  await page.locator('.app-shell[data-editor-ready="true"]').waitFor({timeout:90000})
  await page.locator('.local-home').getByRole('button',{name:'Sketch',exact:true}).click()
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(input)
  const row=key=>page.getByTestId('layer-'+ids[key]).locator('.layer-name')
  await row('orientation').waitFor({timeout:90000})
  await waitForNativeZoomFrame(page,{timeoutMs:90000})
  assert.equal(await page.evaluate(async()=>(await navigator.gpu.requestAdapter()).info.isFallbackAdapter),false)
  const canvas=page.getByTestId('canvas')
  const read=()=>canvas.evaluate(el=>{
    let f=el[Object.keys(el).find(key=>key.startsWith('__reactFiber$'))]
    while(f&&!f.memoizedProps?.editor)f=f.return
    const e=f.memoizedProps.editor
    return {doc:e.authoredDocument,selection:e.state.selection,canUndo:e.canUndo,canRedo:e.canRedo,message:e.state.message}
  })
  const undo=async before=>{
    await canvas.focus()
    await page.keyboard.press('Meta+z')
    await check.poll(async()=>(await read()).doc).toEqual(before)
    assert.equal((await read()).canUndo,false)
  }
  const modifier=async(run,shift=false)=>{
    await page.keyboard.down('Alt')
    if(shift)await page.keyboard.down('Shift')
    try{await run()}finally{
      if(shift)await page.keyboard.up('Shift')
      await page.keyboard.up('Alt')
    }
  }
  const proven={}
  await row('orientation').click()
  const initial=await read()
  await modifier(async()=>{
    const button=page.getByRole('button',{name:/^(Change Orientation|更改方向)$/})
    await check(button).toBeVisible()
    await button.click()
  },true)
  const oriented=(await read()).doc.nodes[ids.orientation]
  assert.deepEqual([oriented.width,oriented.height,oriented.constrainProportions],[120,80,true])
  assert.deepEqual(oriented.transform,initial.doc.nodes[ids.orientation].transform)
  await undo(initial.doc)
  proven.orientation=true
  console.log('Orientation passed')

  await row('gradient').click()
  const gradient=(await read()).doc
  const opened=()=>page.locator('.property-color-popover')
  const color=page.locator('.sketch-style-row .color-swatch-trigger').first()
  await color.click()
  const stops=page.getByTestId('popover-gradient-stops')
  await check(stops).toBeVisible()
  const dots=stops.locator('.gradient-stop-thumb')
  const positions=async()=>(await read()).doc.nodes[ids.gradient].fills[0].stops.map(stop=>stop.offset)
  const near=async expected=>{
    await check.poll(async()=>{
      const values=await positions()
      return values.length===expected.length&&values.every((value,i)=>Math.abs(value-expected[i])<1e-10)
    }).toBe(true)
  }
  const gradientUndo=async()=>{
    await dots.first().focus()
    await page.keyboard.press('Meta+z')
    await check.poll(async()=>(await read()).doc).toEqual(gradient)
    assert.equal((await read()).canUndo,false)
    await check(opened()).toBeVisible()
  }
  const stopMenu=page.getByRole('menu',{name:/^(Gradient stop|渐变色标)$/})
  const openStop=async()=>{
    await dots.nth(1).click({button:'right'})
    await check(stopMenu).toBeVisible()
  }
  const mid=[.1,.395,.69,.9],even=[.1,.1+.8/3,.1+1.6/3,.9]
  await dots.nth(1).dblclick()
  await near(mid)
  await gradientUndo()
  await openStop()
  await stopMenu.getByRole('menuitem',{name:/^(Place at Midpoint|放在中点)$/}).click()
  await near(mid)
  await gradientUndo()
  await dots.nth(1).focus()
  await page.keyboard.press('=')
  await near(mid)
  await gradientUndo()
  await openStop()
  await stopMenu.getByRole('menuitem',{name:/^(Distribute Stops|均匀分布色标)$/}).click()
  await near(even)
  await gradientUndo()
  await modifier(async()=>opened().getByRole('button',{name:/^(Distribute Stops|均匀分布色标)$/}).click())
  await near(even)
  await gradientUndo()
  await app.evaluate(({clipboard})=>{
    const capture=async items=>{globalThis.__inspectorCopy=await (await items[0].getType('text/plain')).text()}
    clipboard.write=capture
    if(clipboard.write!==capture)throw Error('Cannot redirect the disposable window clipboard')
    clipboard.writeText=value=>{globalThis.__inspectorCopy=value}
  })
  await openStop()
  await stopMenu.getByRole('menuitem',{name:/^(Copy Color Value|拷贝颜色值)$/}).click()
  await check.poll(()=>app.evaluate(()=>globalThis.__inspectorCopy)).toBe('#184ff2')
  assert.deepEqual((await read()).doc,gradient)
  await openStop()
  await stopMenu.getByRole('menuitem',{name:/Remove stop|Delete stop|删除色标/i}).click()
  await near([.1,.69,.9])
  await gradientUndo()
  await page.keyboard.press('Escape')
  await check(opened()).toHaveCount(0)
  proven.gradient=true
  console.log('Gradient passed')

  await row('style').click()
  const border=page.locator('.sketch-border-picker select').first()
  await check(border).toBeAttached()
  assert.deepEqual(await border.locator('option').evaluateAll(items=>items.map(item=>item.value)),
    ['all','top','left','bottom','right','custom'])
  assert.deepEqual(await page.locator('.sketch-border-weights input').evaluateAll(inputs=>inputs.map(input=>Number(input.value))),[2,5,4,3])
  proven.borderOrder=true

  await row('palette').click()
  const toggle=page.getByRole('button',{name:/^(Show selection colors|显示选区颜色)$/})
  const presets=page.locator('.sketch-selection-color-previews')
  const colorRows=page.locator('.selection-color-row')
  const showAll=page.getByRole('button',{name:/^(Show All|显示全部)$/})
  await check(toggle).toHaveAttribute('aria-expanded','false')
  await check(presets.locator('span')).toHaveCount(15)
  await check(colorRows).toHaveCount(0)
  await toggle.click()
  await check(colorRows).toHaveCount(15)
  await showAll.click()
  await check(colorRows).toHaveCount(16)
  await row('small').click()
  await check(toggle).toHaveAttribute('aria-expanded','true')
  await check(colorRows).toHaveCount(1)
  await toggle.click()
  await row('palette').click()
  await check(toggle).toHaveAttribute('aria-expanded','false')
  await page.locator('.sketch-selection-color-settings summary').click()
  await page.getByRole('checkbox',{name:/Automatically collapse large color lists|自动折叠较长的颜色列表/}).click()
  await check(toggle).toHaveAttribute('aria-expanded','true')
  await check(colorRows).toHaveCount(15)
  assert.deepEqual((await read()).doc,initial.doc)
  proven.palette=true
  console.log('Palette and border order passed')

  await row('style').click()
  const style=(await read()).doc
  const originalStyle=style.nodes[ids.style]
  for(const [selector, label, field, kind] of [
    ['[data-property-section="fill"]', /移除全部填充|Remove all fills/i, 'fills'],
    ['[data-property-section="stroke"]', /移除全部描边|Remove all strokes|Remove all borders/i, 'strokes'],
    ['[data-property-section="shadows"]', /移除全部阴影|Remove all shadows/i, 'effects', 'shadow'],
    ['[data-property-section="inner-shadows"]', /移除全部内阴影|Remove all inner shadows/i, 'effects', 'inner-shadow'],
    ['[data-property-section="blur"]', /移除模糊|Remove blur/i, 'effects', 'gaussian-blur'],
    ['.node-export-panel', /移除全部导出设置|Remove all export settings/i, 'exportSettings'],
  ]){
    await modifier(async()=>page.locator(selector).getByRole('button',{name:label}).click(),true)
    const expected = kind ? originalStyle[field].filter(item => item.kind !== kind) : []
    await check.poll(async()=>(await read()).doc.nodes[ids.style][field]).toEqual(expected)
    const changed = (await read()).doc
    assert.notDeepEqual(changed.nodes[ids.style],originalStyle)
    if (field === 'exportSettings') {
      const binding = changed.designSystem?.sketchContainers?.nodeMetadata?.[ids.style]?.bindings?.sketchExportFormatFields
      assert.equal(binding, undefined)
    }
    await undo(style)
  }
  await row('orientation').click({modifiers:['Meta']})
  await check.poll(async()=>(await read()).selection.length).toBe(2)
  await modifier(async()=>page.getByRole('button',{name:/^移除全部填充$|^Remove all fills$/i}).click(),true)
  assert.equal((await read()).doc.nodes[ids.style].fills.length,0)
  assert.equal((await read()).doc.nodes[ids.orientation].fills.length,0)
  await undo(style)
  proven.styleRemove=true
  console.log('Option stack actions passed')

  await row('style').click()
  for(const [part,list,kind,tip] of [
    ['fill','fills',null,/正片叠底|Multiply/i],
    ['stroke','strokes',null,/滤色|Screen/i],
    ['shadows','effects','shadow',/正片叠底|Multiply/i],
    ['inner-shadows','effects','inner-shadow',null],
  ]){
    const section=page.locator('[data-property-section="'+part+'"]')
    const rows=section.locator('.sketch-style-row')
    const grip=rows.first().locator('.sketch-style-grip')
    assert.equal(await grip.evaluate(element=>getComputedStyle(element).cursor),'grab')
    if(tip)await check(section.locator('.sketch-style-blend-badge').first()).toHaveAttribute('title',tip)
    const ordered=originalStyle[list].filter(item=>!kind||item.kind===kind).map(item=>item.id)
    console.log('Dragging',part)
    const target=rows.nth(1).locator('.sketch-style-header')
    await target.evaluate(element=>element.scrollIntoView({block:'center',behavior:'instant'}))
    await grip.scrollIntoViewIfNeeded()
    const start=await grip.boundingBox(),end=await target.boundingBox()
    assert.ok(start&&end)
    const from={x:start.x+start.width/2,y:start.y+start.height/2}
    const to={x:end.x+end.width/2,y:end.y+end.height/2}
    assert.ok(await grip.evaluate((element,{x,y})=>element.contains(document.elementFromPoint(x,y)),from))
    assert.ok(await target.evaluate((element,{x,y})=>element.contains(document.elementFromPoint(x,y)),to))
    await page.mouse.move(from.x,from.y)
    await page.mouse.down()
    try{
      await page.mouse.move(from.x+5,from.y+4,{steps:3})
      await page.mouse.move(to.x,to.y,{steps:6})
      await page.mouse.move(to.x+2,to.y+1)
    }finally{await page.mouse.up()}
    await check.poll(async()=>(await read()).doc.nodes[ids.style][list]
      .filter(item=>!kind||item.kind===kind).map(item=>item.id)).toEqual([...ordered].reverse())
    await undo(style)
  }
  proven.reorderAndBadges=true
  console.log('Reordering and badges passed')

  const binding=(doc,id)=>JSON.parse(doc.nodes[id].bindings?.sketchOverrideProperties??
    doc.designSystem?.sketchContainers?.nodeMetadata?.[id]?.bindings?.sketchOverrideProperties)
  const flags=(doc,id)=>binding(doc,id).map(item=>item.canOverride)
  const allowance=page.getByRole('region',{name:/^(Allow Overrides|允许覆写)$/})
  const enable=()=>allowance.getByRole('button',{name:/^(Enable All|全部启用)$/}).click()
  const disable=()=>allowance.getByRole('button',{name:/^(Disable All|全部禁用)$/}).click()
  await row('first').click()
  const original=(await read()).doc
  await check(allowance.getByRole('checkbox')).toHaveCount(2)
  await disable()
  assert.deepEqual(flags((await read()).doc,ids.first),[false,false])
  await undo(original)
  await enable()
  assert.deepEqual(flags((await read()).doc,ids.first),[true,true])
  await undo(original)

  await row('second').click({modifiers:['Meta']})
  await check(allowance.getByRole('checkbox')).toHaveCount(1)
  await disable()
  const disabled=(await read()).doc
  assert.deepEqual(flags(disabled,ids.first),[false,false])
  assert.deepEqual(flags(disabled,ids.second),[false,true])
  const sourceNodes = [ids.first, ids.second, ...disabled.nodes[ids.first].children, ...disabled.nodes[ids.second].children]
  const onlySources = { ...disabled,
    pages: [{ ...disabled.pages[0], children: [ids.first, ids.second] }],
    nodes: Object.fromEntries(sourceNodes.map(id => [id, disabled.nodes[id]])),
    designSystem: { ...disabled.designSystem, sketchContainers: {
      ...disabled.designSystem.sketchContainers,
      nodeMetadata: Object.fromEntries(Object.entries(disabled.designSystem.sketchContainers.nodeMetadata)
        .filter(([id]) => sourceNodes.includes(id))),
    } },
  }
  initSync({module})
  const reopened=JSON.parse(import_sketch_json(export_sketch_json(JSON.stringify(onlySources)))).document
  for(const id of [ids.first,ids.second]){
    const component=Object.values(reopened.nodes).find(node=>node.name===disabled.nodes[id].name)
    assert.ok(component)
    assert.deepEqual(flags(reopened,component.id),flags(disabled,id))
  }
  await undo(original)
  proven.sourceOverride=true
  console.log('Source override settings and Sketch roundtrip passed')
  assert.deepEqual(errors,[])
  assert.deepEqual(await readFile(input), originalBytes)
  const saved = path.join(scratch.root, 'inspected-design.fd')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, saved)
  await canvas.focus()
  await page.keyboard.press('Meta+Alt+Shift+s')
  await expect.poll(async () => (await readFile(saved).catch(() => Buffer.alloc(0))).length).toBeGreaterThan(0)
  if (process.argv[2]) await writeFile(process.argv[2],JSON.stringify(proven,null,2))
  console.log(JSON.stringify(proven))
}catch(error){failure=error}
finally{await closeTestElectron(scratch,app,child,{priorError:failure})}
