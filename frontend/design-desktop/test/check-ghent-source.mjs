// Exercise the source-spool editor through the real window and local backend.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { variantFixture, variantId as id } from '../../design-client/scripts/ghent-variant-fixture.ts'
import * as builds from '../scripts/build-inputs.mjs'

const desktop = fileURLToPath(new URL('..', import.meta.url))
const manifest = await readFile(path.join(desktop,'dist/build-manifest.json'))
if (builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
else assert.deepEqual(JSON.parse(manifest).sources,await builds.buildInputs(path.resolve(desktop,'../..')))
const client=createRequire(path.join(desktop,'../design-client/package.json'))
const { _electron, expect:assertions } = client('@playwright/test')
const {unzipSync,strFromU8} = client('fflate')
const executablePath=createRequire(path.join(desktop,'package.json'))('electron')
const expect=assertions.configure({timeout:30000})
const tool=process.env.SKETCHTOOL
assert.ok(tool,'Supply SKETCHTOOL for Sketch 2026.4.1')
assert.match(execFileSync(tool,['--version'],{encoding:'utf8'}),/2026.4.1 \(238420\)/)
const hash=b=>createHash('sha256').update(b).digest('hex')
const input=variantFixture(true,false,8)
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
  page.on('pageerror',e=>errors.push(e.message))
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
  await page.getByRole('button',{name:/打开大型 JSON/}).click()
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
  const savedPage=bytes=>JSON.parse(strFromU8(unzipSync(bytes)['pages/'+id(2)+'.json']))
  const original=savedPage(input)
  const exportFile=async name=>{
    const file=path.join(scratch.root,name+'.sketch')
    await app.evaluate(({dialog},dest)=>{
      const original=dialog.showSaveDialog
      dialog.showSaveDialog=async()=>{dialog.showSaveDialog=original;return {canceled:false,filePath:dest}}
    },file)
    await menu()
    await page.getByRole('button',{name:/导出完整文件/}).click()
    await expect.poll(async()=>readFile(file).then(bytes=>bytes.length).catch(()=>0)).toBeGreaterThan(0)
    return file
  }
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
  assert.deepEqual(await readFile(source),Buffer.from(input))
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({stage:'PASS active and disabled page colors, original and cold roots, native reopen',
    input:hash(input),manifest:hash(manifest),revision}))
}finally{
  await closeTestElectron(scratch,app)
}
