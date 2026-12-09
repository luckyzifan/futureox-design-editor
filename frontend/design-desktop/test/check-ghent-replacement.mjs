// Real layer-list context menu, picker, linked appearance and native save.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import {electronAppDirectory} from '../scripts/lib/electron-app-path.mjs'
import {closeTestElectron,createTestScratch} from '../../../scripts/lib/test-scratch.mjs'
import {replacementFixture} from '../../design-client/scripts/ghent-replacement-fixture.ts'
import {variantId as id} from '../../design-client/scripts/ghent-variant-fixture.ts'
import * as builds from '../scripts/build-inputs.mjs'

const desktop=electronAppDirectory(import.meta.url)
const manifest=await readFile(path.join(desktop,'dist/build-manifest.json'))
if(builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
else assert.deepEqual(JSON.parse(manifest).sources,await builds.buildInputs(path.resolve(desktop,'../..')))
const client=createRequire(path.join(desktop,'../design-client/package.json'))
const {_electron,expect:assertions}=client('@playwright/test')
const {unzipSync,strFromU8}=client('fflate')
const executablePath=createRequire(path.join(desktop,'package.json'))('electron')
const expect=assertions.configure({timeout:30000})
const tool=process.env.SKETCHTOOL
assert.ok(tool,'Supply SKETCHTOOL for Sketch 2026.4.1')
assert.match(execFileSync(tool,['--version'],{encoding:'utf8'}),/2026.4.1 \(238420\)/)
const hash=b=>createHash('sha256').update(b).digest('hex')
const scratch=await createTestScratch('ghent-replace-')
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
  const file=path.join(scratch.root,'Replace.sketch')
  const bytes=replacementFixture()
  await writeFile(file,bytes)
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(file)
  await expect(row(40)).toBeVisible({timeout:60000})
  const notice=page.getByRole('button',{name:'关闭导入提示'})
  if(await notice.isVisible())await notice.click()
  await layout('Sketch')
  await expect(page.locator('.save-status-label')).toHaveText(/已自动保存到工作副本|已保存到本机/,{timeout:60000})
  const target=async()=>{
    if(!await row(42).isVisible())await row(40).press('ArrowRight')
    await row(42).click()
    await expect(row(42)).toHaveAttribute('aria-level','2')
  }
  const context=async(name)=>{
    await target()
    await row(42).click({button:'right'})
    await page.getByRole('menuitem',{name:new RegExp('^'+name)}).click()
    const dialog=page.getByRole('dialog',{name,exact:true})
    try { await expect(dialog).toBeVisible({timeout:8000}) }
    catch(error) {
      console.error('Context action failed',name,await page.evaluate(()=>({
        focus:document.activeElement?.getAttribute('aria-label'),
        dialogs:Array.from(document.querySelectorAll('[role=dialog],[role=menu]'),el=>el.getAttribute('aria-label')),
        status:document.querySelector('.editor-shell footer')?.textContent,
        saving:document.querySelector('.save-status-label')?.textContent,
        selected:document.querySelector('[data-layer-id][aria-selected=true]')?.getAttribute('data-layer-id'),
      })))
      throw error
    }
    return dialog
  }
  const choose=async(name,value)=>{
    const dialog=await context(name)
    await dialog.getByRole('searchbox').fill(value)
    await expect(dialog.locator('option')).toHaveText(value)
    await dialog.locator('button[type=submit]').click()
    await expect(dialog).toHaveCount(0)
    await expect(row(42)).toHaveAttribute('aria-selected','true')
  }
  const checkPixel=async expected=>{
    const panel=page.getByRole('region',{name:'图层导出设置'})
    await panel.getByRole('button',{name:'预览并导出此图层'}).click()
    const observed=await panel.getByAltText('图层导出预览 1').evaluate(async image=>{
      await image.decode()
      const w=image.naturalWidth,h=image.naturalHeight
      const ctx=new OffscreenCanvas(w,h).getContext('2d')
      ctx.drawImage(image,0,0)
      return {size:[w,h],pixel:Array.from(ctx.getImageData(w>>1,h>>1,1,1).data)}
    })
    assert.deepEqual(observed,{size:[96,54],pixel:expected})
  }
  const saved=async(name)=>{
    const dest=path.join(scratch.root,name+'.sketch')
    await app.evaluate(({BrowserWindow},path)=>{
      globalThis.saveReplacement=new Promise((resolve,reject)=>{
        BrowserWindow.getAllWindows()[0].webContents.session.once('will-download',(_,item)=>{
          item.setSavePath(path)
          item.once('done',(_,status)=>status==='completed'?resolve():reject(Error(status)))
        })
      })
    },dest)
    await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
    await page.getByRole('button',{name:/导出 Sketch（兼容格式）/}).click()
    await app.evaluate(async()=>globalThis.saveReplacement)
    execFileSync(tool,['migrate',dest],{timeout:60000})
    const json=JSON.parse(strFromU8(unzipSync(await readFile(dest))['pages/'+id(2)+'.json']))
    const parent=json.layers.find(n=>n.do_objectID===id(40))
    assert.deepEqual(parent.layers.map(layer=>layer.do_objectID),[41,42,43].map(id))
    const node=parent.layers[1]
    assert.deepEqual(['x','y','width','height'].map(k=>node.frame[k]),[32,8,96,54])
    return node
  }
  await choose('替换图层样式','Mint')
  await checkPixel([0,255,255,255])
  assert.equal((await saved('Style')).sharedStyleID,id(50))
  await shortcut('Meta+z')
  await checkPixel([0,0,0,255])
  await shortcut('Meta+Shift+z')
  await checkPixel([0,255,255,255])
  console.log('PASS shared layer style, color, undo and native reopen')
  await context('替换为组件')
  await page.keyboard.press('Escape')
  await expect(row(42)).toHaveAttribute('aria-label','Chip')
  await choose('替换为组件','Button')
  const switcher=page.getByLabel('变体 State')
  await expect(switcher).toHaveValue('Off')
  await checkPixel([255,0,0,255])
  assert.equal((await saved('Component')).symbolID,id(14))
  await shortcut('Meta+z')
  await expect(row(42)).toHaveAttribute('aria-label','Chip')
  await checkPixel([0,255,255,255])
  await shortcut('Meta+Shift+z')
  await switcher.selectOption('On')
  await checkPixel([0,0,255,255])
  console.log('PASS linked component, sibling order, bounds, variant switch and undo')
  await layout('Figma')
  await target()
  await row(42).click({button:'right'})
  await expect(page.getByRole('menuitem',{name:/^替换为组件|^替换图层样式/})).toHaveCount(0)
  await page.keyboard.press('Escape')
  assert.equal(hash(await readFile(file)),hash(bytes))
  assert.deepEqual(errors,[])
  console.log('PASS layout isolation and source preservation',hash(manifest))
} finally {
  await closeTestElectron(scratch,app)
}
