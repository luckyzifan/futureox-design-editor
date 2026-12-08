// Real menu -> renderer -> scoped IPC -> Electron ClipboardItem. Intercept
// only the final OS write. Never read, clear or write the user's pasteboard.
import assert from 'node:assert/strict'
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
const {unzipSync,strFromU8,strToU8,zipSync}=client('fflate')
const executablePath=createRequire(path.join(desktop,'package.json'))('electron')
const expect=assertions.configure({timeout:30000})
const scratch=await createTestScratch('ghent-css-')
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const errors=[]
let app
try {
  const profile=path.join(scratch.root,'profile')
  await mkdir(profile,{mode:0o700})
  const files=unzipSync(replacementFixture())
  const key='pages/'+id(2)+'.json'
  const raw=JSON.parse(strFromU8(files[key]))
  const layer=raw.layers.at(-1).layers[1]
  layer.style.fills[0].fillType=1
  layer.style.fills[0].gradient={_class:'gradient',gradientType:0,colorInterpolation:1,from:'{0, 0.5}',to:'{1, 0.5}',
    stops:[0,1].map(i=>({_class:'gradientStop',position:i,color:{_class:'color',red:1-i,blue:i,green:0,alpha:1}}))}
  raw.layers=[layer,raw.layers.at(-1).layers[2]]
  files[key]=strToU8(JSON.stringify(raw))
  const file=path.join(scratch.root,'CSS.sketch'),bytes=zipSync(files,{mtime:new Date(2026,0,1)})
  await writeFile(file,bytes)
  app=await _electron.launch({executablePath,cwd:desktop,args:[desktop,'--desktop-acceptance-profile='+profile],
    env:scratch.environment(),chromiumSandbox:true,timeout:60000})
  const page=await app.firstWindow()
  page.setDefaultTimeout(30000)
  page.on('pageerror',e=>errors.push(e.message))
  const intercepted=await app.evaluate(({BrowserWindow,clipboard})=>{
    const win=BrowserWindow.getAllWindows()[0]
    win.setContentSize(1380,880)
    win.webContents.setBackgroundThrottling(false)
    win.showInactive()
    const previous=clipboard.write, previousText=clipboard.writeText
    globalThis.cssCalls=[]
    const capture=async items=>{
      if(items.length!==1 || items[0].types.length!==1 || items[0].types[0]!=='text/plain')
        throw Error('Unexpected CSS clipboard formats')
      const text=await (await items[0].getType('text/plain')).text()
      globalThis.cssCalls.push(text)
    }
    globalThis.restoreCssClipboard=()=>{
      clipboard.write=previous
      clipboard.writeText=previousText
      delete globalThis.cssCalls
      delete globalThis.restoreCssClipboard
    }
    clipboard.write=capture
    clipboard.writeText=async()=>{ throw Error('Expected a scoped native ClipboardItem') }
    return clipboard.write===capture
  })
  assert.ok(intercepted,'Do not dispatch if the OS write cannot be isolated')
  await page.getByTestId('home-new-design').click({timeout:90000})
  const shell=page.locator('.editor-shell')
  await expect(shell.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready','true',{timeout:90000})
  const layout=async name=>page.locator('.ui-mode-switch').getByRole('button',{name,exact:true}).click()
  await layout('Sketch')
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(file)
  const row=page.getByTestId('layer-'+id(42))
  await expect(row).toBeVisible({timeout:60000})
  // Rows appear while the imported working copy is still being committed.
  // Await the final import notice before checking the command's own notice.
  const footer=shell.locator('footer').last()
  await expect(footer).toContainText('导入完成',{timeout:60000})
  await expect(shell.locator('.save-status-label')).toHaveText('已自动保存到工作副本',{timeout:60000})
  const notice=page.getByRole('button',{name:'关闭导入提示'})
  if(await notice.isVisible())await notice.click()
  const label=()=>app.evaluate(({Menu})=>Menu.getApplicationMenu().getMenuItemById('sketch-copy-css')?.label)
  for (const [i,locale] of ['zh-CN','en'].entries()) {
    await page.locator('[data-locale-switch] select').selectOption(locale)
    await row.click()
    await page.getByTestId('canvas').focus()
    await expect.poll(label).toMatch(i===0?/拷贝.*CSS/:/Copy.*CSS/)
    await app.evaluate(({Menu,BrowserWindow})=>{
      const action=Menu.getApplicationMenu().getMenuItemById('sketch-copy-css')
      if(!action?.enabled)throw Error('Sketch Copy CSS is disabled')
      action.click(action,BrowserWindow.getAllWindows()[0])
    })
    await expect.poll(()=>app.evaluate(()=>globalThis.cssCalls.length)).toBe(i+1)
    await expect(footer).toContainText(i===0?'渐变':'gradients')
    await expect(row).toHaveAttribute('aria-selected','true')
  }
  const [zh,en]=await app.evaluate(()=>globalThis.cssCalls)
  assert.equal(zh,en)
  assert.match(en,/Chip/)
  assert.match(en,/linear-gradient\(.*in oklab/)
  assert.match(en,/#ff0000/)
  assert.match(en,/#0000ff/)
  assert.doesNotMatch(en,/Right|\.design-scene|<html/)
  await layout('Figma')
  await expect.poll(label).toBeUndefined()
  assert.equal(hash(await readFile(file)),hash(bytes))
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({manifest:hash(manifest),input:hash(bytes),css:en,osClipboard:'untouched'}))
}finally{
  try{if(app) await app.evaluate(()=>globalThis.restoreCssClipboard?.())}
  finally{await closeTestElectron(scratch,app)}
}
