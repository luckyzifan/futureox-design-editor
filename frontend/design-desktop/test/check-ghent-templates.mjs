// Run against the current Electron build. Set SKETCHTOOL to 2026.4.1.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { templateFixture, variantId as id } from '../../design-client/scripts/ghent-variant-fixture.ts'
import * as builds from '../scripts/build-inputs.mjs'

const desktop = electronAppDirectory(import.meta.url)
const manifest = await readFile(path.join(desktop,'dist/build-manifest.json'))
if (builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
else assert.deepEqual(JSON.parse(manifest).sources, await builds.buildInputs(path.resolve(desktop,'../..')))
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const { unzipSync, strFromU8 } = client('fflate')
const executablePath = createRequire(path.join(desktop,'package.json'))('electron')
const expect = assertions.configure({timeout:30000})
const sketchtool = process.env.SKETCHTOOL
assert.ok(sketchtool, 'Supply SKETCHTOOL for the signed Sketch 2026.4.1 installation')
assert.match(execFileSync(sketchtool,['--version'],{encoding:'utf8'}), /2026.4.1 \(238420\)/)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const scratch = await createTestScratch('ghent-templates-')
const files = {}
const errors = []
let app
try {
  for (const [name, bytes] of [
    ['Library',templateFixture(false)], ['Updated',templateFixture(true)]
  ]) {
    files[name] = path.join(scratch.root, name+'.sketch')
    await writeFile(files[name],bytes)
  }
  const profile=path.join(scratch.root,'profile')
  await mkdir(profile,{mode:0o700})
  app = await _electron.launch({executablePath,cwd:desktop,args:[desktop,'--desktop-acceptance-profile='+profile],
    env:scratch.environment(),chromiumSandbox:true,timeout:60000})
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  page.on('pageerror',error=>errors.push(String(error)))
  await app.evaluate(({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0]
    win.setContentSize(1400,900)
    win.webContents.setBackgroundThrottling(false)
    win.showInactive()
  })
  await page.getByTestId('home-new-design').click({timeout:90000})
  const shell=page.locator('.editor-shell')
  await expect(shell.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready','true',{timeout:90000})
  const layout=async name=>{
    await page.locator('.ui-mode-switch').getByRole('button',{name,exact:true}).click()
    await expect(shell).toHaveAttribute('data-ui-mode',name.toLowerCase())
  }
  const shortcut=async combo=>{await page.getByTestId('canvas').focus();await page.keyboard.press(combo)}
  await layout('Sketch')
  const install=async (file,version)=>{
    await page.getByRole('button',{name:'工具',exact:true}).click()
    await page.getByRole('menuitem',{name:'变量 · 组件库',exact:true}).click()
    const panel=page.locator('.design-tools')
    await panel.getByRole('button',{name:'组件库',exact:true}).click()
    await panel.locator('input[type=file][accept*=".fdlib"]').setInputFiles(file)
    await expect(panel.locator('.local-file-row')).toHaveCount(1)
    await expect(panel.locator('.local-file-row')).toContainText(new RegExp('v'+version+'\\b','i'))
    await panel.locator('.dialog-close-btn').click()
  }
  await install(files.Library,1)
  const selected = page.locator('[data-layer-id][aria-selected=true]')
  const insert = async(key,name,en=false)=>{
    await shortcut(key)
    const select=page.getByLabel(en?'Template Library':'模板资源库',{exact:true})
    await select.selectOption(id(81))
    const item=page.locator('[data-template-source]').filter({hasText:name})
    const sourceId=await item.getAttribute('data-template-source')
    await item.click()
    await expect(selected).toHaveAttribute('aria-label',name)
    const placedId=await selected.getAttribute('data-layer-id')
    assert.notEqual(placedId,sourceId)
    assert.equal(await selected.getAttribute('data-sketch-template'),null)
    return placedId
  }
  const card=await insert('f','Card')
  const badge=await insert('g','Badge')
  await shortcut('Meta+z')
  await expect(page.getByTestId('layer-'+badge)).toHaveCount(0)
  await shortcut('Meta+Shift+z')
  await expect(page.getByTestId('layer-'+badge)).toBeVisible()
  await install(files.Updated,2)
  await page.locator('[data-locale-switch] .menu-select-trigger').click(); await page.locator('.menu-select-menu [data-value="en"]').click()
  const updated=await insert('f','Card',true)
  await page.locator('[data-locale-switch] .menu-select-trigger').click(); await page.locator('.menu-select-menu [data-value="zh-CN"]').click()
  const written=path.join(scratch.root,'Templates.sketch')
  await app.evaluate(({BrowserWindow},dest)=>{
    globalThis.ghentDownload=new Promise((resolve,reject)=>{
      BrowserWindow.getAllWindows()[0].webContents.session.once('will-download',(_,item)=>{
        item.setSavePath(dest)
        item.once('done',(_,state)=>state==='completed'?resolve():reject(Error(state)))
      })
    })
  },written)
  await page.locator('button[aria-label="文件菜单"], button[aria-label="更多工作区操作"]').first().click()
  await page.getByRole('button',{name:/导出 Sketch（兼容格式）/}).click()
  await app.evaluate(async()=>globalThis.ghentDownload)
  execFileSync(sketchtool,['migrate',written],{timeout:60000})
  const parts=unzipSync(await readFile(written))
  const layers=Object.keys(parts).filter(k=>k.startsWith('pages/')&&k.endsWith('.json'))
    .flatMap(k=>JSON.parse(strFromU8(parts[k])).layers)
  const placed=id=>layers.find(layer=>layer.do_objectID.toUpperCase()===id.toUpperCase())
  for (const [id,width] of [[card,100],[updated,150]]) {
    const frame=placed(id)
    assert.equal(frame.frame.width,width)
    assert.equal(frame.isTemplate,false)
    assert.deepEqual(frame.horizontalRulerData.guides,[14.5])
    assert.equal(frame.layers[0].name,'Logo')
  }
  assert.equal(placed(badge).groupBehavior,2)
  assert.equal(placed(badge).layers[0].name,'Dot')
  assert.equal(layers.filter(n=>n.isTemplate).length,2)
  assert.deepEqual(errors,[])
  console.log('PASS Chinese and English template library, F/G, undo, update, independent content and native reopen',hash(manifest))
}finally{
  await closeTestElectron(scratch,app)
}
