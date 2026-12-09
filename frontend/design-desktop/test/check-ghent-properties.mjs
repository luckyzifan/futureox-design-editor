// Verify component-property controls in the real desktop editor and native archive.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import {electronAppDirectory} from '../scripts/lib/electron-app-path.mjs'
import {closeTestElectron,createTestScratch} from '../../../scripts/lib/test-scratch.mjs'
import {variantFixture,variantId as id} from '../../design-client/scripts/ghent-variant-fixture.ts'
import * as builds from '../scripts/build-inputs.mjs'

const desktop=electronAppDirectory(import.meta.url)
const manifest=await readFile(path.join(desktop,'dist/build-manifest.json'))
if(builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
else assert.deepEqual(JSON.parse(manifest).sources,await builds.buildInputs(path.resolve(desktop,'../..')))
const client=createRequire(path.join(desktop,'../design-client/package.json'))
const {_electron,expect:assertions}=client('@playwright/test')
const {unzipSync,strFromU8,zipSync,strToU8}=client('fflate')
const executablePath=createRequire(path.join(desktop,'package.json'))('electron')
const expect=assertions.configure({timeout:30000})
const tool=process.env.SKETCHTOOL
assert.ok(tool,'Supply SKETCHTOOL for Sketch 2026.4.1')
assert.match(execFileSync(tool,['--version'],{encoding:'utf8'}),/2026.4.1 \(238420\)/)
const hash=b=>createHash('sha256').update(b).digest('hex')
const scratch=await createTestScratch('ghent-properties-')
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
  const file=path.join(scratch.root,'NoProperties.sketch')
  const pageKey='pages/'+id(2)+'.json'
  const parts=unzipSync(variantFixture(false))
  const raw=JSON.parse(strFromU8(parts[pageKey]))
  const members=set=>[set.layers[0],...set.layers[1].layers]
  raw.layers[0].variantProperties=[]
  members(raw.layers[0]).forEach(source=>{source.variantSpecs={};source.frame.y+=24})
  parts[pageKey]=strToU8(JSON.stringify(raw))
  const bytes=zipSync(parts)
  await writeFile(file,bytes)
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(file)
  await expect(row(3)).toBeVisible({timeout:60000})
  const notice=page.getByRole('button',{name:'关闭导入提示'})
  if(await notice.isVisible())await notice.click()
  await layout('Sketch')
  const button=(root,name)=>root.getByRole('button',{name,exact:true})
  const panel=page.locator('.component-panel')
  const modal=name=>page.getByRole('dialog',{name,exact:true})
  const repair=modal('编辑变体')
  await row(3).click()
  await panel.locator('[data-sketch-edit-variants]').click()
  await expect(repair.getByText('没有属性')).toBeVisible()
  await repair.getByLabel('属性名称').fill('State')
  await button(repair,'添加属性').click()
  for(const [index,n] of [4,5,6].entries())
    await expect(repair.locator('[data-variant-id="'+id(n)+'"]').getByLabel('State')).toHaveValue('值 '+(index+1))
  await button(repair,'应用').click()
  await expect(repair).toHaveCount(0)
  console.log('PASS adding a unique first value for each source in an unconfigured set')

  const dialog=modal('变体属性')
  const entry=n=>dialog.getByLabel('值 '+n,{exact:true})
  await button(panel,'添加变体属性').click()
  await dialog.getByLabel('属性名称').fill('Theme')
  await entry(1).fill('Dark')
  await entry(1).press('Meta+Enter')
  await expect(entry(2)).toBeFocused()
  await entry(2).fill('Dark')
  await expect(button(dialog,'应用')).toBeDisabled()
  await entry(2).fill('Light')
  await button(dialog,'应用').click()
  await expect(dialog).toHaveCount(0)
  const saved=async key=>{
    const dest=path.join(scratch.root,key+'.sketch')
    await app.evaluate(({BrowserWindow},dest)=>{
      globalThis.completed=new Promise((resolve,reject)=>{
        BrowserWindow.getAllWindows()[0].webContents.session.once('will-download',(_,item)=>{
          item.setSavePath(dest)
          item.once('done',(_,state)=>state==='completed'?resolve():reject(Error(state)))
        })
      })
    },dest)
    await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
    await page.getByRole('button',{name:/导出 Sketch（兼容格式）/}).click()
    await app.evaluate(async()=>globalThis.completed)
    execFileSync(tool,['migrate',dest],{timeout:60000})
    const [set,placed]=JSON.parse(strFromU8(unzipSync(await readFile(dest))[pageKey])).layers
    assert.deepEqual(members(set).map(member=>member.symbolID),[14,15,16].map(id))
    assert.equal(placed.symbolID,id(14))
    const theme=set.variantProperties.find(p=>p.name==='Theme')
    assert.deepEqual(theme.values.map(v=>v.name),[key,'Light'])
    for(const source of members(set))assert.equal(source.variantSpecs[theme.do_objectID],theme.values[0].do_objectID)
    return [theme.do_objectID,...theme.values.map(v=>v.do_objectID)]
  }
  const ids=await saved('Dark')
  if(!await row(4).isVisible())await row(3).press('ArrowRight')
  if(!await row(6).isVisible())await row(7).press('ArrowRight')
  await row(6).click()
  await shortcut('Meta+2')
  const pill=page.locator('[data-variant-owner="'+id(6)+'"]')
  await button(pill,'编辑变体属性 Theme').click()
  await entry(1).fill('Night')
  await button(dialog,'应用').click()
  await expect(dialog).toHaveCount(0)
  assert.deepEqual(await saved('Night'),ids)
  await button(panel,'编辑变体属性 Theme').click()
  await button(dialog,'选择值为“Night”的变体').click()
  for(const n of [4,5,6])await expect(row(n)).toHaveAttribute('aria-selected','true')
  console.log('PASS add value by shortcut, reject conflicts, rename on canvas and select matching values across sections')

  await row(3).click()
  await button(panel,'编辑变体属性 State').click()
  await expect(button(dialog,'移除属性')).toBeDisabled()
  await page.keyboard.press('Escape')
  await button(panel,'编辑变体属性 Theme').click()
  await button(dialog,'移除属性').click()
  await expect(button(panel,'编辑变体属性 Theme')).toHaveCount(0)
  await shortcut('Meta+z')
  await expect(button(panel,'编辑变体属性 Theme')).toBeVisible()
  await layout('Figma')
  await expect(button(panel,'添加变体属性')).toHaveCount(0)
  assert.equal(hash(await readFile(file)),hash(bytes))
  assert.deepEqual(errors,[])
  console.log('PASS remove property, reject ambiguous removal, undo, Figma isolation and native IDs',hash(manifest))
} finally {
  await closeTestElectron(scratch,app)
}
