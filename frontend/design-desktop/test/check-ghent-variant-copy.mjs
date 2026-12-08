// Verify component-property controls in the real desktop editor and native archive.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import {electronAppDirectory} from '../scripts/lib/electron-app-path.mjs'
import {closeTestElectron,createTestScratch} from '../../../scripts/lib/test-scratch.mjs'
import {matchingVariantFixture,variantId as id} from '../../design-client/scripts/ghent-variant-fixture.ts'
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
const scratch=await createTestScratch('ghent-copy-variant-')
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
  const file=path.join(scratch.root,'Toggle.sketch'), key='pages/'+id(2)+'.json'
  const parts=unzipSync(matchingVariantFixture())
  const raw=JSON.parse(strFromU8(parts[key]))
  raw.layers[0].variantProperties[0].values.splice(2)
  raw.layers[1].symbolID=id(15)
  parts[key]=strToU8(JSON.stringify(raw))
  const input=zipSync(parts)
  await writeFile(file,input)
  await layout('Sketch')
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(file)
  await expect(row(3)).toBeVisible({timeout:60000})
  await expect(shell.locator('footer').last()).toContainText('导入完成',{timeout:60000})
  await expect(shell.locator('.save-status-label')).toHaveText('已自动保存到工作副本',{timeout:60000})
  const notice=page.getByRole('button',{name:'关闭导入提示'})
  if(await notice.isVisible())await notice.click()
  const manage=page.locator('[data-sketch-edit-variants]')
  const toggle=page.getByRole('switch',{name:'变体 State'})
  const button=(root,name)=>root.getByRole('button',{name,exact:true})
  const repair=page.getByRole('dialog',{name:'编辑变体'})
  const selected=page.locator('[data-layer-id][aria-selected=true]')
  const copy=async()=>{
    if(!await row(4).isVisible())await row(3).press('ArrowRight')
    if(!await row(5).isVisible())await row(7).press('ArrowRight')
    await row(5).click()
    await shortcut('Meta+y')
    await expect(manage).toHaveText('解决问题（2）')
    await expect(selected).not.toHaveAttribute('data-layer-id',id(5))
    const newId=await selected.getAttribute('data-layer-id')
    await expect(page.getByTestId('layer-'+newId)).toHaveAttribute('aria-level','3')
    return newId
  }
  const checkNative=async(name,newId,axes)=>{
    const dest=path.join(scratch.root,name+'.sketch')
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
    const check=async()=>{
      const [set,use]=JSON.parse(strFromU8(unzipSync(await readFile(dest))[key])).layers
      assert.equal(set.groupBehavior,3)
      assert.equal(set.variantProperties.length,axes)
      const state=set.variantProperties.find(p=>p.name==='State')
      assert.deepEqual(state.values.map(v=>[v.do_objectID,v.name]),[[id(31),'Off'],[id(32),'On']])
      const members=set.layers[1].layers
      const source=members.find(n=>n.do_objectID===id(5))
      const duplicate=members.find(n=>n.do_objectID.toLowerCase()===newId.toLowerCase())
      assert.equal(source.symbolID,id(15))
      assert.notEqual(duplicate.symbolID,source.symbolID)
      assert.deepEqual(duplicate.variantSpecs,source.variantSpecs)
      assert.equal(duplicate.variantSpecs[id(30)],id(32))
      assert.equal(Object.keys(duplicate.variantSpecs).length,axes)
      assert.equal(use.symbolID,id(15))
    }
    await check()
    execFileSync(tool,['migrate',dest],{timeout:60000})
    await check()
  }
  await row(8).click()
  await expect(toggle).toBeChecked()
  const first=await copy()
  await checkNative('ToggleCopy',first,1)
  await shortcut('Meta+z')
  await expect(page.getByTestId('layer-'+first)).toHaveCount(0)
  await row(8).click()
  await expect(toggle).toBeChecked()
  await shortcut('Meta+Shift+z')
  await row(3).click()
  await manage.click()
  await expect(button(repair,'应用')).toBeDisabled()
  const copied=repair.locator('[data-variant-id="'+first+'"]')
  await expect(copied.getByLabel('State')).toHaveValue('On')
  await repair.getByLabel('新增属性名称').fill('Size')
  await button(repair,'添加属性').click()
  await expect(button(repair,'应用')).toBeDisabled()
  await copied.getByLabel('Size').fill('Large')
  await button(repair,'应用').click()
  await expect(repair).toHaveCount(0)
  await row(8).click()
  await expect(toggle).toBeChecked()
  const size=page.getByLabel('变体 Size',{exact:true})
  await size.selectOption('Large')
  await expect(page.getByLabel('替换组件',{exact:true})).toHaveValue(first)
  await shortcut('Meta+z')
  await expect(page.getByLabel('替换组件',{exact:true})).toHaveValue(id(5))
  console.log('PASS toggle copy, native conflict, history, additional property and linked instance')
  const second=await copy()
  await checkNative('MultiCopy',second,2)
  await shortcut('Meta+z')
  await expect(page.getByTestId('layer-'+second)).toHaveCount(0)
  await row(8).click()
  await expect(toggle).toBeChecked()
  await expect(size).toHaveValue('值 1')
  assert.equal(hash(await readFile(file)),hash(input))
  assert.deepEqual(errors,[])
  console.log('PASS multi-property copy, native conflict, distinct symbols and source preservation',hash(manifest))
}finally{
  await closeTestElectron(scratch,app)
}
