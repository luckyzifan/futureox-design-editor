// Exercise linked slot replacement in the production desktop editor.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import {electronAppDirectory} from '../scripts/lib/electron-app-path.mjs'
import {closeTestElectron,createTestScratch} from '../../../scripts/lib/test-scratch.mjs'
import {slotFixture} from '../../design-client/scripts/parity-slot-fixture.ts'
import {initSync,forma_decode_json,forma_encode_json,import_sketch_json} from '../../design-client/src/generated/design-kernel/design_kernel.js'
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
const scratch=await createTestScratch('ghent-linked-variant-')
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
  const copySaved=async()=>expect(shell.locator('.save-status-label')).toHaveText('已自动保存到工作副本',{timeout:60000})
  const footer=shell.locator('footer').last()
  const open=async file=>{
    if(await row(8).isVisible())await row(8).click()
    await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(file)
    await expect(row(8)).toBeVisible({timeout:60000})
    // A lossless FD import has no warning banner. Its new selection is
    // empty even when re-opening a copy containing the very same layer IDs.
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
          if(['导出设计副本 (.fd)…','Export design copy (.fd)…'].includes(item.label)) return item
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

  const initial=slotFixture(import_sketch_json)
  const file=path.join(scratch.root,'Slots.fd'), bytes=forma_encode_json(JSON.stringify(initial))
  await writeFile(file,bytes)
  await open(file)
  const source=page.getByLabel('替换组件',{exact:true})
  await page.getByLabel('向插槽 Body 添加内容').selectOption(id(110))
  await expect(page.getByRole('button',{name:'选择插槽内容'})).toBeVisible()
  await source.selectOption(id(92))
  await expect(source).toHaveValue(id(92))
  await shortcut('Meta+z')
  await expect(source).toHaveValue(id(4))
  await shortcut('Meta+Shift+z')
  await expect(source).toHaveValue(id(92))
  const {file:saved,doc}=await saveFd('Swapped')
  const check=doc=>{
    const use=doc.nodes[id(8)], host=doc.nodes[use.children[0]], content=doc.nodes[id(110)]
    assert.equal(use.instance.componentId,id(92))
    assert.deepEqual(use.instance.slotContents,{right:[id(110)]})
    assert.equal(host.instanceOrigin.source,id(64))
    assert.deepEqual(host.children,[id(110)])
    assert.equal(content.name,'User Content')
    assert.deepEqual(content.transform,[1,0,0,1,4,4])
  }
  check(doc)
  await open(saved)
  await expect(source).toHaveValue(id(92))
  await page.getByRole('button',{name:'选择插槽内容'}).click()
  await expect(row(110)).toHaveAttribute('aria-selected','true')
  console.log('PASS assign, cross-set slot replacement, undo, redo, FD reopen and authored child identity')

  await row(8).click()
  let downloads=0
  page.on('download',()=>downloads++)
  for(const locale of ['zh-CN','en']){
    await page.locator('[data-locale-switch] .menu-select-trigger').click(); await page.locator(`.menu-select-menu [data-value="${locale}"]`).click()
    await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"],button[aria-label="File menu"],button[aria-label="More workspace actions"]').first().click()
    await page.getByRole('button',{name:/导出 Sketch（兼容格式）|Export Sketch \(compatibility\)/}).click()
    await expect(footer).toContainText(locale==='en'?'content assigned to a slot':'插槽内容')
    await expect(footer).toContainText('.fd')
  }
  assert.equal(downloads,0)
  await page.locator('[data-locale-switch] .menu-select-trigger').click(); await page.locator('.menu-select-menu [data-value="zh-CN"]').click()
  const incompatible=structuredClone(doc)
  incompatible.nodes[id(60)].name='Different path'
  const mismatch=path.join(scratch.root,'Mismatch.fd')
  await writeFile(mismatch,forma_encode_json(JSON.stringify(incompatible)))
  await open(mismatch)
  await source.selectOption(id(4))
  await expect(source).toHaveValue(id(92))
  await expect(footer).toContainText('唯一匹配')
  check((await saveFd('Retained')).doc)
  assert.equal(hash(await readFile(file)),hash(bytes))
  assert.deepEqual(errors,[])
  console.log('PASS reject incompatible slot host and unsupported native slot export without loss',hash(manifest))
}catch(error) {
  console.error(error)
  throw error
}finally{
  await closeTestElectron(scratch,app)
}
