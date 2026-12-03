// Run against the current Electron build. Set SKETCHTOOL to 2026.4.1.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { matchingVariantFixture, variantFixture, variantId as id } from '../../design-client/scripts/ghent-variant-fixture.ts'
import * as builds from '../scripts/build-inputs.mjs'

const desktop = fileURLToPath(new URL('..', import.meta.url))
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
const scratch = await createTestScratch('ghent-variants-')
const files = {}
const errors = []
let app
try {
  for (const [name, bytes] of [
    ['Conflicts',variantFixture()], ['Library',variantFixture(false)], ['Updated',variantFixture(false,true)]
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
  const row=n=>page.getByTestId('layer-'+id(n))
  const switcher=page.getByRole('combobox',{name:'变体 State'})
  const replacement=page.getByLabel('替换组件',{exact:true})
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
  await shortcut('c')
  const picker=page.getByRole('dialog',{name:'置入组件'})
  await expect(picker.locator('option')).toHaveCount(1)
  await picker.locator('button[type=submit]').click()
  await switcher.selectOption('On')
  const localId=await replacement.inputValue()
  assert.notEqual(localId,id(5),'The library source must have a local identity')
  const placed=await page.locator('[data-layer-id][aria-selected=true]').getAttribute('data-layer-id')
  await install(files.Updated,2)
  await page.getByTestId('layer-'+placed).click()
  await expect(switcher).toHaveValue('On')
  await expect(replacement).toHaveValue(localId)
  const exportPanel=page.getByRole('region',{name:'图层导出设置'})
  const previewCenter=async expected=>{
    if (!await exportPanel.getByRole('button',{name:'预览并导出此图层'}).count())
      await exportPanel.getByRole('button',{name:'添加图层导出设置'}).click()
    await exportPanel.getByRole('button',{name:'预览并导出此图层'}).click()
    const actual=await exportPanel.getByAltText('图层导出预览 1').evaluate(async image=>{
      await image.decode()
      const ctx=new OffscreenCanvas(image.naturalWidth,image.naturalHeight).getContext('2d')
      ctx.drawImage(image,0,0)
      return Array.from(ctx.getImageData(image.naturalWidth>>1,image.naturalHeight>>1,1,1).data)
    })
    assert.deepEqual(actual,expected)
  }
  await previewCenter([0,255,255,255])
  console.log('PASS local library refresh updates the linked nested variant and its exported pixels')
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(files.Conflicts)
  await expect(row(3)).toBeVisible({timeout:60000})
  const notice=page.getByRole('button',{name:'关闭导入提示'})
  if (await notice.isVisible()) await notice.click()
  await row(3).click()
  const manage=page.locator('[data-sketch-edit-variants]')
  await expect(manage).toHaveText('解决问题（3）')
  await expect(row(3)).toHaveAttribute('data-sketch-variant-set','true')
  await layout('Figma')
  await expect(manage).toHaveCount(0)
  await layout('Sketch')
  await row(3).click()
  await manage.click()
  const dialog=page.getByRole('dialog',{name:'编辑变体'})
  const input=n=>dialog.locator('[data-variant-id="'+id(n)+'"]').getByLabel('State')
  const apply=dialog.getByRole('button',{name:'应用',exact:true})
  await expect(apply).toBeDisabled()
  await input(5).fill('On')
  await expect(apply).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await manage.click()
  await expect(input(5)).toHaveValue('Off')
  await input(5).fill('On')
  await input(6).fill('Hover')
  await expect(apply).toBeEnabled()
  await apply.click()
  await expect(dialog).toHaveCount(0)
  await shortcut('Meta+z')
  await expect(manage).toHaveText('解决问题（3）')
  await shortcut('Meta+Shift+z')
  await expect(manage).toHaveText('编辑变体…')
  await row(8).click()
  await expect(switcher).toHaveValue('Off')
  await switcher.selectOption('On')
  await expect(replacement).toHaveValue(id(5))
  await previewCenter([0,0,255,255])
  await expect(page.locator('[data-variant-owner="'+id(5)+'"]')).toBeVisible()
  console.log('PASS duplicate and incomplete variants, cancel, undo, redo, nested switch and pixels')
  const written=path.join(scratch.root,'Saved.sketch')
  await app.evaluate(({BrowserWindow},dest)=>{
    const win=BrowserWindow.getAllWindows()[0]
    globalThis.ghentDownload=new Promise((resolve,reject)=>{
      win.webContents.session.once('will-download',(_,item)=>{
        item.setSavePath(dest)
        item.once('done',(_,state)=>state==='completed'?resolve():reject(Error(state)))
      })
    })
  },written)
  await page.locator('button[aria-label="文件菜单"], button[aria-label="更多工作区操作"]').first().click()
  await page.getByRole('button',{name:/导出 Sketch（兼容格式）/}).click()
  await app.evaluate(async()=>globalThis.ghentDownload)
  const check=async file=>{
    const parts=unzipSync(await readFile(file))
    const [set,placed]=JSON.parse(strFromU8(parts['pages/'+id(2)+'.json'])).layers
    assert.equal(set.groupBehavior,3)
    assert.equal(set.variantProperties[0].do_objectID,id(30))
    assert.deepEqual(set.variantProperties[0].values.map(v=>v.do_objectID), [31,32,33,34].map(id))
    assert.equal(set.layers[1].groupBehavior,4)
    assert.equal(set.layers[1].layers[0].variantSpecs[id(30)],id(32))
    assert.equal(set.layers[1].layers[1].variantSpecs[id(30)],id(33))
    assert.equal(placed.symbolID,id(15))
  }
  await check(written)
  execFileSync(sketchtool,['migrate',written],{timeout:60000})
  await check(written)
  assert.equal(hash(await readFile(files.Conflicts)),hash(variantFixture()))
  // A pair becomes a switch only after the user explicitly removes unused
  // choices. Property cleanup must keep the two surviving UUIDs untouched.
  const toggleFile=path.join(scratch.root,'Toggle.sketch')
  await writeFile(toggleFile,matchingVariantFixture(true))
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(toggleFile)
  await expect(row(3)).toHaveAttribute('aria-label','Toggle')
  if(await notice.isVisible())await notice.click()
  await page.locator('[data-locale-switch] select').selectOption('en')
  await row(3).click()
  await expect(row(3)).toHaveAttribute('aria-description','Variant Set')
  await manage.click()
  const english=page.getByRole('dialog',{name:'Edit variants'})
  await english.locator('summary').filter({hasText:'Unused Properties'}).click()
  await english.getByRole('button',{name:'Remove Unused Properties'}).click()
  await english.locator('summary').filter({hasText:'Unused Values'}).click()
  await english.getByRole('button',{name:'Remove Unused Values'}).click()
  await english.getByRole('button',{name:'Apply'}).click()
  await expect(english).toHaveCount(0)
  await row(8).click()
  const toggle=page.getByRole('switch',{name:'Variant State'})
  await expect(toggle).not.toBeChecked()
  await toggle.check()
  await expect(page.getByLabel('Replace component',{exact:true})).toHaveValue(id(5))
  await shortcut('Meta+z')
  await expect(toggle).not.toBeChecked()
  if(!await row(4).isVisible()) await row(3).press('ArrowRight')
  await row(4).locator('.layer-name').dblclick()
  await expect(row(4).locator('.layer-rename')).toHaveCount(0)
  await expect(shell.locator('footer').last()).toContainText('variant properties')
  for (const n of [3,4,60,7,5,62,90,92,64]) {
    if (await row(n).getAttribute('aria-expanded')==='false') await row(n).press('ArrowRight')
  }
  await row(61).click()
  await shortcut('Meta+Shift+m')
  await expect(row(61)).toHaveAttribute('aria-selected','true')
  await expect(row(63)).toHaveAttribute('aria-selected','true')
  await expect(row(65)).toHaveAttribute('aria-selected','false')
  await expect(page.locator('[data-layer-id][aria-selected=true]')).toHaveCount(2)
  console.log('PASS matching control path across nested sections inside one set')
  await layout('Figma')
  if(!await row(4).isVisible())await row(3).press('ArrowRight')
  await row(4).click()
  await row(4).press('F2')
  await expect(row(4).locator('.layer-rename')).toBeVisible()
  await page.keyboard.press('Escape')
  console.log('PASS English catalog cleanup, property toggle, guarded Sketch rename and unchanged Figma rename')
  assert.deepEqual(errors,[])
  console.log('PASS Sketch reopens the Electron export with the original UUIDs',hash(manifest))
} finally {
  await closeTestElectron(scratch,app)
}
