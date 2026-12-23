import { exportSketch } from './desktop-review/export-controls.mjs'
// Install two real local libraries, migrate selected links, and reopen in Sketch.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import {electronAppDirectory} from '../scripts/lib/electron-app-path.mjs'
import {closeTestElectron,createTestScratch} from '../../../scripts/lib/test-scratch.mjs'
import {execFileSync} from 'node:child_process'
import {libraryA,libraryB,remoteId,localLibraries} from '../../design-client/scripts/parity-library-fixture.ts'
import {initSync,forma_decode_json} from '../../design-client/src/generated/design-kernel/design_kernel.js'
import {variantId as id} from '../../design-client/scripts/ghent-variant-fixture.ts'
import * as builds from '../scripts/build-inputs.mjs'

const desktop=electronAppDirectory(import.meta.url)
const manifest=await readFile(path.join(desktop,'dist/build-manifest.json'))
if(builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
else assert.deepEqual(JSON.parse(manifest).sources,await builds.buildInputs(path.resolve(desktop,'../..')))
const client=createRequire(path.join(desktop,'../design-client/package.json'))
const {_electron,expect:assertions}=client('@playwright/test')
const executablePath=createRequire(path.join(desktop,'package.json'))('electron')
const expect=assertions.configure({timeout:30000})
initSync({module:await readFile(path.join(desktop,'../design-client/src/generated/design-kernel/design_kernel_bg.wasm'))})
const hash=b=>createHash('sha256').update(b).digest('hex')
const scratch=await createTestScratch('ghent-linked-library-')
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
  const {strFromU8,unzipSync}=client('fflate')
  const tool=process.env.SKETCHTOOL
  assert.ok(tool,'Supply SKETCHTOOL for Sketch 2026.4.1')
  assert.match(execFileSync(tool,['--version'],{encoding:'utf8'}),/2026.4.1 \(238420\)/)
  const copySaved=async()=>expect(shell.locator('.save-status-label')).toHaveText('已自动保存到工作副本',{timeout:60000})
  const open=async file=>{
    if(await row(8).isVisible())await row(8).click()
    await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(file)
    await expect(row(8)).toBeVisible({timeout:60000})
    await expect(row(8)).toHaveAttribute('aria-selected','false',{timeout:60000})
    await expect(shell).toHaveAttribute('aria-busy','false')
    await copySaved()
    const notice=page.getByRole('button',{name:'关闭导入提示'})
    if(await notice.isVisible())await notice.click()
    await row(8).click()
  }
  const saveFd=async label=>{
    await copySaved()
    const file=path.join(scratch.root,label+'.fd')
    await app.evaluate(({Menu,dialog},dest)=>{
      const walk=menu=>{
        for(const item of menu.items) {
          if(['导出设计副本 (.fd)…', 'Export design copy (.fd)…'].includes(item.label)) return item
          if(item.submenu) {
            const found=walk(item.submenu)
            if(found) return found
          }
        }
      }
      const action=walk(Menu.getApplicationMenu())
      if(!action?.enabled)throw Error('Export Copy is unavailable')
      const base=dialog.showSaveDialog
      dialog.showSaveDialog=async()=>{dialog.showSaveDialog=base;return {canceled:false,filePath:dest}}
      action.click()
    },file)
    await expect.poll(()=>readFile(file).then(b=>b.length).catch(()=>0)).toBeGreaterThan(16)
    return {file,doc:JSON.parse(forma_decode_json(await readFile(file)))}
  }

  const inputs=localLibraries()
  const pathFor=name=>path.join(scratch.root,name+'.sketch')
  for(const [name,bytes] of Object.entries(inputs)) await writeFile(pathFor(name),bytes)
  await open(pathFor('consumer'))
  const tools=page.locator('.design-tools')
  const button=(panel,name)=>panel.getByRole('button',{name,exact:true})
  const show=async()=>{
    await copySaved()
    await button(page,'工具').click()
    await page.getByRole('menuitem',{name:'变量 · 组件库',exact:true}).click()
    await expect(tools).toBeVisible()
    await button(tools.locator('.design-tools-tabs'),'组件库').click()
  }
  const close=async()=>{
    await tools.locator('.dialog-close-btn').click()
    await expect(tools).toHaveCount(0)
  }
  const install=async(name,count,version)=>{
    await show()
    await tools.getByTestId('sketch-library-file-input').setInputFiles(pathFor(name))
    await expect(tools.locator('.local-file-row')).toHaveCount(count)
    // Match the version badge directly. Adjacent file names in the
    // containing row may start with letters, eliminating a word boundary.
    await expect(tools.locator('.sketch-library-row .dialog-badge')
      .filter({ hasText: new RegExp('v' + version + '$', 'i') }).first()).toBeVisible()
    await close()
    await row(8).click()
  }
  await install('a',1,1)
  await install('b',2,1)
  const openPreview=async()=>{
    await show()
    await button(tools,'替换组件库实例…').click()
    const modal=page.getByRole('dialog',{name:'替换组件库实例'})
    await expect(modal.getByLabel('来源组件库')).toHaveValue(libraryA)
    await expect(modal.getByLabel('目标组件库')).toHaveValue(libraryB)
    await expect(modal.locator('[data-replace-library-id]')).toHaveCount(1)
    await modal.getByLabel('替换范围').selectOption('all')
    await expect(modal.locator('[data-replace-library-id]')).toHaveCount(4)
    return modal
  }
  const currentSource = async () => {
    const trigger = page.getByRole('combobox', { name: '替换组件', exact: true })
    await trigger.press('ArrowDown')
    try {
      const selected = page.getByRole('listbox', { name: '替换组件', exact: true })
        .locator('[role="option"][aria-selected="true"]')
      return await selected.getAttribute('data-value')
    } finally { await trigger.press('Escape') }
  }
  assert.equal(await currentSource(),id(4))
  let modal=await openPreview()
  const option=n=>modal.locator('[data-replace-library-id="'+id(n)+'"]')
  await expect(option(209)).toContainText('多个匹配项')
  await expect(option(210)).toContainText('无对应')
  for(const n of [209,210])await expect(option(n).getByRole('checkbox')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  await close()
  assert.equal(await currentSource(),id(4))
  modal=await openPreview()
  await option(208).getByRole('checkbox').uncheck()
  await expect(modal).toContainText('将替换 1 个实例，保留 3 个实例')
  await button(modal,'替换').click()
  await expect(modal).toHaveCount(0)
  await close()
  const target = await currentSource()
  assert.ok(target && target !== id(4))
  await shortcut('Meta+z')
  assert.equal(await currentSource(),id(4))
  await shortcut('Meta+Shift+z')
  assert.equal(await currentSource(),target)
  console.log('PASS scoped library preview, ambiguity, unmatched component, cancel and history')

  await install('update',2,2)
  const {doc}=await saveFd('FD')
  assert.equal(doc.designSystem.libraries[libraryB].nodeMap[remoteId(4)],target)
  const use=doc.nodes[id(8)]
  assert.deepEqual(use.instance.overrides,{[remoteId(61)]:{text:'Ada'},[remoteId(70)]:{visible:false}})
  assert.equal(use.fills[0].color,'#00ffff')
  for(const [n,source] of [[208,4],[209,401],[210,402]])
    assert.equal(doc.nodes[id(n)].instance.componentId,id(source))
  console.log('PASS stable library IDs, override values and updated paint in FD')

  const native=pathFor('Export')
  await exportSketch({ app, scratch, expect }, page, native)
  const pageKey='pages/'+id(2)+'.json'
  const check=async()=>{
    const files=unzipSync(await readFile(native))
    const document=JSON.parse(strFromU8(files['document.json']))
    assert.deepEqual(document.pages.map(p=>p._ref),['pages/'+id(2)])
    assert.equal(document.currentPageIndex,0)
    assert.equal(JSON.parse(strFromU8(files[pageKey])).name,'Library Symbols')
    assert.deepEqual(document.foreignVariantSets.map(f=>f.libraryID).sort(),[libraryA,libraryB])
    assert.ok(document.foreignSymbols.every(entry=>![id(14),remoteId(14)].includes(entry.symbolMaster.symbolID)))
    const link=document.foreignVariantSets.find(f=>f.libraryID===libraryB)
    assert.equal(link.originalVariantSet.do_objectID,remoteId(3))
    const label=link.variantSet.layers[0].layers[0].layers[0].do_objectID
    assert.equal(label,remoteId(61))
    assert.equal(link.remoteToLocalIDMap[remoteId(61)],label)
    const placed=JSON.parse(strFromU8(files[pageKey])).layers[0]
    assert.equal(placed.symbolID,remoteId(14))
    assert.equal(placed.overrideValues.find(o=>o.overrideName===label+'_stringValue').value,'Ada')
    assert.ok([0,false].includes(placed.overrideValues.find(o=>o.overrideName===remoteId(70)+'_isVisible').value))
    return files
  }
  await check()
  execFileSync(tool,['migrate',native],{timeout:60000})
  const files=await check()
  const body=JSON.parse(strFromU8(files[pageKey]))
  body.layers[0].overrideValues=[]
  const {strToU8,zipSync}=client('fflate')
  files[pageKey]=strToU8(JSON.stringify(body))
  const control=pathFor('Default')
  await writeFile(control,zipSync(files))
  const image=async(file,index)=>{
    const out=path.join(scratch.root,'out-'+index)
    await mkdir(out)
    execFileSync(tool,['export','layers',file,'--item='+id(8),'--formats=png','--output='+out,'--use-id-for-name'],{timeout:60000})
    return (await readFile(path.join(out,id(8)+'.png'))).toString('base64')
  }
  const delta=await page.evaluate(async pair=>{
    const [a,b]=await Promise.all(pair.map(async src=>{
      const bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(src),s=>s.charCodeAt(0))],{type:'image/png'}))
      const ctx=new OffscreenCanvas(bitmap.width,bitmap.height).getContext('2d')
      ctx.drawImage(bitmap,0,0)
      return ctx.getImageData(0,0,bitmap.width,bitmap.height)
    }))
    if(a.width!==b.width || a.height!==b.height)throw Error('Native control sizes differ')
    let changed=0
    for(let i=0; i<a.data.length;i+=4)
      if([0,1,2,3].some(k=>a.data[i+k]!==b.data[i+k]))changed++
    return changed
  },[await image(native,1),await image(control,2)])
  assert.ok(delta>0,'Native Sketch must render actual overridden content')
  console.log('PASS original library trees, single set ownership and native override pixels',delta)
  await layout('Figma')
  await shortcut('Alt+3')
  await button(tools,'组件库').click()
  await expect(button(tools,'替换组件库实例…')).toHaveCount(0)
  await close()
  await layout('Sketch')
  await open(native)
  // This fixture includes Hover as well as On and Off, so the inspector
  // exposes an option list instead of a two-state switch.
  await expect(page.getByRole('combobox', { name: '变体 State', exact: true })).toContainText('Off')
  const reopened=(await saveFd('Reopened')).doc
  const owner=reopened.nodes[id(8)]
  const nodes=Object.values(reopened.nodes).filter(n=>n.instanceOrigin?.owner===id(8))
  assert.equal(nodes.find(n=>n.kind==='text').text,'Ada')
  assert.equal(nodes.find(n=>n.name==='Dot').visible,false)
  assert.equal(reopened.designSystem.sketchContainers.nodeMetadata[owner.instance.componentId].bindings.symbolID,remoteId(14))
  for(const [name,bytes] of Object.entries(inputs))assert.equal(hash(await readFile(pathFor(name))),hash(bytes))
  assert.deepEqual(errors,[])
  console.log('PASS reopen migrated foreign variants, links, Figma isolation and input preservation',hash(manifest))
}catch(error){
  console.error(error)
  throw error
}finally{
  await closeTestElectron(scratch,app)
}
