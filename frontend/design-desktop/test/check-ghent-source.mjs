// Exercise the source-spool editor through the real window and local backend.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { variantFixture, matchingVariantFixture, matchingOverrideFixture, variantId as id } from '../../design-client/scripts/ghent-variant-fixture.ts'
import * as builds from '../scripts/build-inputs.mjs'

const desktop = electronAppDirectory(import.meta.url)
const manifest = await readFile(path.join(desktop,'dist/build-manifest.json'))
if (builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
else assert.deepEqual(JSON.parse(manifest).sources,await builds.buildInputs(path.resolve(desktop,'../..')))
const client=createRequire(path.join(desktop,'../design-client/package.json'))
const { _electron, expect:assertions } = client('@playwright/test')
const {unzipSync,strFromU8,zipSync,strToU8} = client('fflate')
const executablePath=createRequire(path.join(desktop,'package.json'))('electron')
const expect=assertions.configure({timeout:30000})
const tool=process.env.SKETCHTOOL
assert.ok(tool,'Supply SKETCHTOOL for Sketch 2026.4.1')
assert.match(execFileSync(tool,['--version'],{encoding:'utf8'}),/2026.4.1 \(238420\)/)
const hash=b=>createHash('sha256').update(b).digest('hex')
const numeric=process.argv.includes('--numeric-visibility')
const nested=process.argv.includes('--nested-overrides')
const overrides=numeric || nested || process.argv.includes('--overrides')
const crossSet=overrides || process.argv.includes('--cross-set')
const expectedOverrides=[
  {_class:'overrideValue',overrideName:id(72)+'_isVisible',value:false},
  {_class:'overrideValue',overrideName:id(65)+'_stringValue',value:'Ada'},
  ...nested ? [
    {_class:'overrideValue',overrideName:id(77)+'_symbolID',value:id(171)},
    {_class:'overrideValue',overrideName:id(77)+'/'+id(172)+'_stringValue',value:'Tag'},
  ] : [],
]
function workspace() {
  const files=unzipSync(overrides ? matchingOverrideFixture(nested) : matchingVariantFixture(false))
  const member='pages/'+id(2)+'.json'
  const data=JSON.parse(strFromU8(files[member]))
  if(overrides) {
    if(numeric)data.layers[1].overrideValues[0].value=0
    // Synthetic objects in an unattached document. No user document,
    // active selection or library installation is needed for the control.
    const script=`var dom=require("sketch/dom"), data=MSDocumentData.alloc().init();
      var page=dom.fromSketchJSON(${JSON.stringify(data)});
      data.addPage(page.sketchObject);
      var use=page.layers[1];
      use.master=page.layers[2].layers[0];
      var relevant=use.overrides.filter(o=>o.property==='symbolID'||o.property==='stringValue'||(o.property==='isVisible'&&o.value==='0'));
      console.log(JSON.stringify(relevant.map(o=>[o.path,o.property,o.value])));`
    const reply=execFileSync(tool,['run-script','--without-activating',script],{encoding:'utf8',timeout:60000})
    const result=JSON.parse(reply.trim().replace(/^'|'$/g,''))
      .map(([path,property,value])=>[path+'_'+property,property==='isVisible'?value!=='0':value])
    assert.deepEqual(result.sort(),expectedOverrides.map(o=>[o.overrideName,o.value]).sort())
    console.log('PASS native Sketch component replacement maps text and visibility to the new UUIDs')
  }
  data.layers=[{_class:'group',do_objectID:id(97),groupBehavior:4,name:'Sources',
    frame:{_class:'rect',x:0,y:0,width:864,height:320},groupLayout:{_class:'MSImmutableSectionGroupLayout'},layers:data.layers},
    {_class:'rectangle',do_objectID:id(98),name:'Cold',frame:{_class:'rect',x:880,y:20,width:8,height:8}}]
  files[member]=strToU8(JSON.stringify(data))
  return zipSync(files,{mtime:new Date(2026,0,1)})
}
// Only the optional large-file run reads the repository regression sample.
// Every write, including the native readback, targets a fresh scratch copy.
const large=process.argv.includes('--large')
assert.ok(!(crossSet && large))
const input=large ? await readFile(path.resolve(desktop,'../../testing/fixtures/user-regression-20261109/test.sketch'))
  : crossSet ? workspace() : variantFixture(true,false,8)
const expectedHash=hash(input)
if (large) assert.equal(expectedHash,'f47440b04c194753a0cd04730ff896feb77ba03209d5453702e732bd04687f60')
const scratch=await createTestScratch('ghent-source-')
const errors=[]
let app
try {
  const source=path.join(scratch.root,'Editable.sketch')
  await writeFile(source,input)
  const profile=path.join(scratch.root,'profile')
  await mkdir(profile,{mode:0o700})
  app=await _electron.launch({executablePath,cwd:desktop,args:[desktop,'--desktop-acceptance-profile='+profile],
    env:scratch.environment(),chromiumSandbox:true,timeout:60000})
  const page=await app.firstWindow()
  page.setDefaultTimeout(30000)
  page.on('pageerror',e=>{errors.push(e.message);console.error(e)})
  page.on('console',entry=>{if(entry.type()==='error') console.error(entry.text())})
  await app.evaluate(({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0]
    win.setContentSize(1440,900)
    win.webContents.setBackgroundThrottling(false)
    win.showInactive()
  })
  await page.getByTestId('home-new-design').click({timeout:90000})
  const shell=page.locator('.editor-shell')
  const canvas=page.getByTestId('canvas')
  await expect(shell.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready','true',{timeout:90000})
  const menu=()=>page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
  const shortcut=async combo=>{ await canvas.focus();await page.keyboard.press(combo) }
  const status=()=>page.evaluate(async()=>{
    const s=await window.coreDesktop.largeDocument.status()
    if(s?.status!=='ok')return null
    return {revision:s.revision,undo:s.undoCount,format:s.format,indexed:s.indexedObjects}
  })
  const dismiss=async()=>{
    const btn=page.getByRole('button',{name:'关闭导入提示',exact:true})
    if(await btn.isVisible()) await btn.click()
  }
  await page.locator('.ui-mode-switch').getByRole('button',{name:'Sketch',exact:true}).click()
  // Supply an owned file to the native open dialog once. All source
  // admission, scene edits and saves go through the production Electron IPC.
  await app.evaluate(({dialog},file)=>{
    const original=dialog.showOpenDialog
    dialog.showOpenDialog=async()=>{
      dialog.showOpenDialog=original
      return {canceled:false,filePaths:[file]}
    }
  },source)
  await menu()
  await page.getByRole('menuitem',{name:/打开大型 JSON/}).click()
  await expect.poll(async()=>(await status())?.format,{timeout:120000}).toBe('sketch')
  const activeState=await status()
  assert.ok(activeState.indexed>=10)
  const material=async(n,overview)=>{
    const sourceRow=page.locator('[data-source-material-id="'+id(n)+'"]')
    await expect(sourceRow).toBeEnabled({timeout:120000})
    if(overview) await sourceRow.dblclick()
    else await sourceRow.click()
    await expect(page.locator('.source-board-navigation')).toHaveAttribute('data-has-canvas','true',{timeout:120000})
    await dismiss()
    await expect(page.getByTestId('layer-'+id(n))).toBeVisible({timeout:60000})
    await page.getByTestId('layer-'+id(n)).click()
  }
  const save=async revision=>{
    await shortcut('Meta+s')
    await expect.poll(async()=>(await status())?.revision,{timeout:60000}).toBeGreaterThan(revision)
    await expect(page.locator('.source-history').getByLabel('撤销已保存修改')).toBeEnabled()
    return (await status()).revision
  }
  const savedPage=bytes=>JSON.parse(strFromU8(unzipSync(bytes)['pages/'+id(2)+'.json']))
  const original=large ? null : savedPage(input)
  const exportFile=async name=>{
    const file=path.join(scratch.root,name+'.sketch')
    await app.evaluate(({dialog},dest)=>{
      const original=dialog.showSaveDialog
      dialog.showSaveDialog=async()=>{dialog.showSaveDialog=original;return {canceled:false,filePath:dest}}
    },file)
    await menu()
    await page.getByRole('menuitem',{name:/导出完整文件/}).click()
    await expect.poll(()=>stat(file).then(info=>info.size).catch(()=>0),{timeout:120000}).toBeGreaterThan(0)
    return file
  }

  if (large) {
    const jsonMember=(file,member)=>JSON.parse(execFileSync('unzip',['-p',file,member],{maxBuffer:64*1024*1024}))
    const pages=jsonMember(source,'document.json').pages.map(p=>p._ref+'.json')
    assert.equal(pages.length,3)
    const material=page.locator('[data-source-material-id]:enabled').first()
    await expect(material).toBeVisible({timeout:120000})
    const root=await material.getAttribute('data-source-material-id')
    const entry=pages.find(member=>jsonMember(source,member).layers.some(l=>l.do_objectID===root))
    assert.ok(entry)
    const original=jsonMember(source,entry)
    await material.dblclick()
    await expect(page.locator('.source-board-navigation')).toHaveAttribute('data-has-canvas','true',{timeout:120000})
    await dismiss()
    const rootRow=page.getByTestId('layer-'+root)
    await expect(rootRow).toBeVisible({timeout:60000})
    await rootRow.click()
    await rootRow.press('ArrowRight')
    const child=page.getByRole('tree').locator('[aria-level="2"]').first()
    await child.click()
    await expect(child).toHaveAttribute('aria-selected','true')
    await shortcut('Control+Escape')
    const enabled=page.getByRole('switch',{name:'添加画布颜色'})
    const hex=page.getByRole('textbox',{name:'画布颜色',exact:true})
    await hex.fill('#123456'); await hex.press('Enter')
    await expect(enabled).toBeChecked()
    let revision=await save(activeState.revision)
    await enabled.uncheck()
    revision=await save(revision)
    await shortcut('Meta+z')
    await expect(enabled).toBeChecked()
    await save(revision)
    const exported=await exportFile('Large')
    const actual=jsonMember(exported,entry)
    const checkColor=data=>{
      const color=data.style.fills[0].color
      assert.equal(data.style.fills[0].isEnabled,true)
      assert.deepEqual(['red','green','blue'].map(k=>Math.round(color[k]*255)),[18,52,86])
    }
    checkColor(actual)
    assert.ok((await import('node:util')).isDeepStrictEqual(actual.layers,original.layers), 'Layer metadata changed')
    for (const member of pages.filter(p=>p!==entry))
      assert.equal(hash(JSON.stringify(jsonMember(source,member))),hash(JSON.stringify(jsonMember(exported,member))))
    execFileSync(tool,['migrate',exported],{timeout:180000})
    checkColor(jsonMember(exported,entry))
    console.log('PASS large Sketch archive',input.length,'bytes',activeState.indexed,'indexed objects',
      'nested selection, color change, saved undo, unchanged layer metadata and native reopen')
  } else if (crossSet) {
    await material(97,true)
    const item=page.getByTestId('layer-'+id(8))
    if (!await item.isVisible()) await page.getByTestId('layer-'+id(97)).press('ArrowRight')
    await item.click()
    const chooser=page.getByLabel('替换组件',{exact:true})
    await expect(chooser).toHaveValue(id(4))
    let revision=(await status()).revision
    await chooser.selectOption(id(92))
    await expect(chooser).toHaveValue(id(92))
    revision=await save(revision)
    await shortcut('Meta+z')
    await expect(chooser).toHaveValue(id(4))
    revision=await save(revision)
    await shortcut('Meta+Shift+z')
    await expect(chooser).toHaveValue(id(92))
    await save(revision)
    const written=await exportFile('Cross-set')
    const saved=savedPage(await readFile(written))
    assert.deepEqual(saved.layers[1],original.layers[1])
    for (const [i,layer] of original.layers[0].layers.entries())
      if(i!==1)assert.deepEqual(saved.layers[0].layers[i],layer)
    const placement=saved.layers[0].layers[1]
    assert.equal(placement.symbolID,id(91))
    assert.deepEqual(placement.frame,original.layers[0].layers[1].frame)
    if(overrides) {
      const expected=structuredClone(expectedOverrides)
      if(numeric)expected[0].value=0
      assert.deepEqual(placement.overrideValues,expected)
    }
    execFileSync(tool,['migrate',written],{timeout:60000})
    const native=savedPage(await readFile(written))
    assert.equal(native.layers[0].layers[1].symbolID,id(91))
    if(overrides) {
      // Sketch writes visibility through NSNumber when migrating the archive.
      // Check its logical value only after the exact source comparison above.
      const rows=native.layers[0].layers[1].overrideValues.map(o=>{
        if(!o.overrideName.endsWith('_isVisible'))return [o.overrideName,o.value]
        assert.ok([0,1,false,true].includes(o.value))
        return [o.overrideName,!!o.value]
      })
      assert.deepEqual(rows.sort(),expectedOverrides.map(o=>[o.overrideName,o.value]).sort())
      console.log('PASS native overrides, source order, new target IDs and native reopen',rows.length)
    }
    console.log('PASS source cross-set switch, undo, redo, both unchanged sets, cold root and native reopen')
  } else {
    await material(3,true)
    let revision=(await status()).revision
    const manage=page.locator('[data-sketch-edit-variants]')
    await expect(manage).toHaveText('解决问题（3）')
    await manage.click()
    const dialog=page.getByRole('dialog',{name:'编辑变体'})
    const inputFor=n=>dialog.locator('[data-variant-id="'+id(n)+'"]').getByLabel('State')
    await inputFor(5).fill('On')
    await inputFor(6).fill('Hover')
    await dialog.getByRole('button',{name:'应用',exact:true}).click()
    await expect(dialog).toHaveCount(0)
    revision=await save(revision)
    await shortcut('Meta+z')
    await expect(manage).toHaveText('解决问题（3）')
    revision=await save(revision)
    await shortcut('Meta+Shift+z')
    await expect(manage).toHaveText('编辑变体…')
    revision=await save(revision)
    await material(8,false)
    const state=page.getByRole('combobox',{name:'变体 State'})
    await state.selectOption('On')
    await expect(state).toHaveValue('On')
    revision=await save(revision)
    console.log('PASS source repair, undo, redo, dependent material switch',revision)

    await shortcut('Escape')
    const enabled=page.getByRole('switch',{name:'添加画布颜色'})
    const hex=page.getByRole('textbox',{name:'画布颜色',exact:true})
    await expect(enabled).not.toBeChecked()
    await hex.fill('#123456');await hex.press('Enter')
    await expect(enabled).toBeChecked()
    revision=await save(revision)
    await enabled.uncheck()
    revision=await save(revision)
    const check=async(file,enabled,raw)=>{
      const doc=savedPage(await readFile(file))
      const fill=doc.style.fills[0]
      assert.equal(fill.isEnabled,enabled)
      assert.deepEqual(['red','green','blue'].map(k=>Math.round(fill.color[k]*255)),[18,52,86])
      assert.equal(doc.layers[0].variantProperties[0].do_objectID,id(30))
      assert.equal(doc.layers[0].layers[1].layers[0].variantSpecs[id(30)],id(32))
      assert.equal(doc.layers[1].symbolID,id(15))
      if(raw) assert.deepEqual(doc.layers.slice(2),original.layers.slice(2))
    }
    await check(await exportFile('Disabled'),false,true)
    await shortcut('Meta+z')
    await expect(enabled).toBeChecked()
    revision=await save(revision)
    await material(3,false)
    await shortcut('Escape')
    await expect(enabled).toBeChecked()
    await expect(hex).toHaveValue(/#?123456/)
    const written=await exportFile('Saved')
    await check(written,true,true)
    execFileSync(tool,['migrate',written],{timeout:60000})
    await check(written,true,false)
    console.log('PASS active and disabled page colors, original and cold roots, native reopen')
  }
  assert.equal(hash(await readFile(source)),expectedHash)
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({input:expectedHash,manifest:hash(manifest),revision:(await status()).revision}))
}catch(error){
  console.error(error)
  const page=app?.windows()[0]
  if(page && !page.isClosed()) console.error('Source workspace',await page.evaluate(async()=>({
    status:await window.coreDesktop.largeDocument.status(),
    alert:Array.from(document.querySelectorAll('[role=alert],.source-error')).map(e=>e.textContent),
    footer:document.querySelector('.editor-shell footer')?.textContent,
    saving:document.querySelector('.save-status-label')?.getAttribute('title'),
    selected:Array.from(document.querySelectorAll('[data-layer-id][aria-selected=true]')).map(e=>e.getAttribute('data-layer-id')),
  })).catch(e=>String(e)))
  throw error
}finally{
  await closeTestElectron(scratch,app)
}
