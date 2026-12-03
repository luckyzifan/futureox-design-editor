// Compare actual importer, controls, downloads and the Sketch 2026.4.1 reader.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {closeTestElectron,createTestScratch} from '../../../scripts/lib/test-scratch.mjs'
import {sketchColors,colorId as id} from '../../design-client/scripts/sketch-color-fixture.ts'
import * as builds from '../scripts/build-inputs.mjs'

const desktop=fileURLToPath(new URL('..',import.meta.url))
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
const scratch=await createTestScratch('ghent-color-')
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
  const inspect=async file=>{
    const parts=unzipSync(await readFile(file))
    const doc=JSON.parse(strFromU8(parts['document.json']))
    const layers=JSON.parse(strFromU8(parts['pages/'+id(2)+'.json'])).layers
    return {space:doc.colorSpace,paint:n=>layers.find(layer=>layer.do_objectID===id(n)).style.fills[0]}
  }
  const download=async (dest,trigger)=>{
    await app.evaluate(({BrowserWindow},dest)=>{
      const host=BrowserWindow.getAllWindows()[0].webContents
      globalThis.colorDone=new Promise((resolve,reject)=>{
        host.session.once('will-download',(event,item,owner)=>{
          if(owner!==host){event.preventDefault();reject(Error('Wrong download owner'));return}
          item.setSavePath(dest)
          item.once('done',(_,state)=>state==='completed'?resolve():reject(Error(state)))
        })
      })
    },dest)
    await trigger()
    await expect.poll(()=>readFile(dest).then(bytes=>bytes.length).catch(()=>0)).toBeGreaterThan(0)
    await app.evaluate(()=>globalThis.colorDone)
  }
  const exportSketch=async dest=>{
    await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
    await download(dest,()=>page.getByRole('button',{name:/导出 Sketch（兼容格式）/}).click())
  }
  const inspector=page.locator('[data-workspace-host=sketch-inspector] .properties-content')
  const open=async file=>{
    await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(file)
    const notice=page.locator('.import-notice')
    await expect(notice).toContainText('扩展 RGB',{timeout:60000})
    await expect(notice.locator('details')).toHaveAttribute('open')
    await expect(shell.locator('.save-status-label')).toHaveText('已自动保存到工作副本',{timeout:60000})
    await notice.getByRole('button',{name:'关闭导入提示'}).click()
  }
  const color=async(file,space,alpha)=>{
    const info=await inspect(file)
    assert.equal(info.space,space)
    assert.deepEqual(info.paint(6).color,{_class:'color',red:1.25,green:-0.05,blue:0.625,alpha})
    for(const n of [3,4,5]){
      const g=info.paint(n).gradient
      assert.equal(g.colorInterpolation,n-3)
      assert.equal(g.stops[1].color.red,0.214123456789)
      assert.equal(g.stops[2].color.alpha,0)
    }
  }
  for(const space of [1,2]){
    const source=path.join(scratch.root,'Input'+space+'.sketch')
    await writeFile(source,sketchColors(space))
    execFileSync(tool,['migrate',source],{timeout:60000})
    const before=hash(await readFile(source))
    await color(source,space,.75)
    await open(source)
    await row(6).click()
    const field=inspector.locator('input[aria-label="填充不透明度"]')
    await expect(field).toHaveValue('75')
    await field.fill('50')
    await field.press('Enter')
    await expect(field).toHaveValue('50')
    await shortcut('Meta+z')
    await expect(field).toHaveValue('75')
    await shortcut('Meta+Shift+z')
    await expect(field).toHaveValue('50')
    const out=path.join(scratch.root,'Edited'+space+'.sketch')
    await exportSketch(out)
    await color(out,space,.5)
    execFileSync(tool,['migrate',out],{timeout:60000})
    await color(out,space,.5)
    await open(out)
    await row(6).click()
    await expect(field).toHaveValue('50')
    assert.equal(hash(await readFile(source)),before)
    console.log('PASS extended RGB, editable opacity, history, fractional stops and native reopen',space,hash(manifest))
  }
  assert.deepEqual(errors,[])
}catch(error){console.error(error);throw error}
finally{await closeTestElectron(scratch,app)}
