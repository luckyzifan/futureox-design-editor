// Edit a previously authored FD instance override without changing its source.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import {electronAppDirectory} from '../scripts/lib/electron-app-path.mjs'
import {closeTestElectron,createTestScratch} from '../../../scripts/lib/test-scratch.mjs'
import {execFileSync} from 'node:child_process'
import {exportSketch} from './sketch-overlay-drag.mjs'
import {initSync,forma_decode_json,forma_encode_json,import_sketch_json} from '../../design-client/src/generated/design-kernel/design_kernel.js'
import {variantId as id,variantFixture} from '../../design-client/scripts/ghent-variant-fixture.ts'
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
const scratch=await createTestScratch('ghent-instance-path-')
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

  const tool=process.env.SKETCHTOOL
  assert.match(execFileSync(tool,['--version'],{encoding:'utf8'}),/2026\.4\.1 \(238420\)/)
  const file=path.join(scratch.root,'Instances.fd')
  const bytes=forma_encode_json(JSON.stringify(fixture()))
  await writeFile(file,bytes)
  await open(file)
  const canvas=page.getByTestId('canvas')
  const anchors=canvas.getByTestId('vector-anchor')
  const child=async n=>{
    await row(n).click()
    await shortcut('Enter')
    const selected=page.locator('[aria-selected=true][data-layer-id]')
    await expect(selected).toHaveAttribute('aria-label','Path')
    return selected.getAttribute('data-layer-id')
  }
  await child(9)
  await expect(page.locator('.sketch-edit-tool')).toBeDisabled()
  await shortcut('Enter')
  await expect(anchors).toHaveCount(0)
  await child(8)
  await shortcut('Meta+Enter')
  await expect(row(4)).toHaveAttribute('aria-selected','true')
  const layer=await child(8)
  await shortcut('Meta+1')
  await expect(page.locator('.sketch-edit-tool')).toBeEnabled()
  await shortcut('Enter')
  await expect(anchors).toHaveCount(4)
  const ready=()=>expect(canvas.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready','true')
  await ready()
  const first=anchors.first()
  const center=async()=>{
    const bounds=await first.boundingBox()
    return [bounds.x+bounds.width/2,bounds.y+bounds.height/2]
  }
  const [x,y]=await center()
  await page.mouse.move(x,y)
  await page.mouse.down()
  await page.mouse.move(x+24,y+6,{steps:12})
  await page.mouse.up()
  await expect.poll(async()=>(await center())[0]).toBeGreaterThan(x+20)
  const changed=await center()
  await shortcut('Meta+z')
  await expect.poll(async()=>Math.abs((await center())[0]-x)).toBeLessThan(1)
  await shortcut('Meta+Shift+z')
  await expect.poll(async()=>Math.abs((await center())[0]-changed[0])).toBeLessThan(1)
  await shortcut('Enter')
  await expect(anchors).toHaveCount(0)
  const saved=await saveFd('Edited')
  const spec=doc=>doc.nodes[id(8)].instance.overrides[id(12)]
  const network=spec(saved.doc).network
  assert.equal(spec(saved.doc).vectorGeometry,null)
  assert.ok(network.vertices[0].x>0)
  assert.deepEqual(saved.doc.nodes[layer].network,network)
  assert.deepEqual(saved.doc.nodes[id(12)].vectorGeometry,JSON.parse(forma_decode_json(bytes)).nodes[id(12)].vectorGeometry)
  assert.deepEqual(saved.doc.nodes[id(9)].instance.overrides,{})
  await open(saved.file)
  assert.deepEqual(spec((await saveFd('Reopened')).doc).network,network)
  console.log('PASS repeated drag, source shortcut, inherited sibling protection, history and FD precision')

  const native=path.join(scratch.root,'Edited.sketch')
  await exportSketch(app,page,native)
  await expect(footer).toContainText('Sketch 显示主组件路径')
  const {unzipSync,strFromU8}=client('fflate')
  const archive=JSON.parse(strFromU8(unzipSync(await readFile(native))['pages/'+id(2)+'.json']))
  const info=archive.layers.find(n=>n.do_objectID===id(8)).userInfo['com.futureox.design-kernel']
  assert.deepEqual(info.instance.overrides[id(12)].network,network)
  execFileSync(tool,['migrate',native],{timeout:60000})
  await open(native)
  const {doc}=await saveFd('AfterSketch')
  const restored=spec(doc).network
  assert.equal(restored.vertices.length,4)
  assert.deepEqual(doc.nodes[id(9)].instance.overrides,{})
  for(const c of ['x','y']){
    assert.ok(Math.abs(restored.vertices[0][c]-network.vertices[0][c])<1e-11)
    assert.ok(Math.abs(restored.edges[0].c1[c]-network.edges[0].c1[c])<1e-11)
  }
  await child(8)
  await shortcut('Enter')
  await expect(anchors).toHaveCount(4)
  assert.equal(hash(await readFile(file)),hash(bytes))
  assert.deepEqual(errors,[])
  console.log('PASS private override after native Sketch reopen, disclosed compatibility limit',hash(manifest))
}catch(error){console.error(error);throw error}
finally{await closeTestElectron(scratch,app)}

function fixture(){
  const template=JSON.parse(import_sketch_json(variantFixture(false))).document.nodes[id(4)]
  const {component,componentKey,network,...defaults}=template
  const common={...defaults,width:100,height:80,kind:'frame',name:'Tile',fills:[],strokes:[],children:[]}
  const shape=y=>({fillRule:'nonzero',fill:[
    {move:[0,0]},{cubic:[25.123456789012345,y,75,0,100,0]},
    {line:[100,80]},{line:[0,80]},{line:[0,0]},'close',
  ]})
  const use=n=>({...common,id:id(n),transform:[1,0,0,1,n===8?175:350,0],
    instance:{componentId:id(4),propertyValues:{},overrides:n===8?{[id(12)]:{vectorGeometry:shape(12.125)}}:{}}})
  return {id:id(1),name:'Instance overrides',schemaVersion:16,rasterProfile:'analytic',
    pages:[{id:id(2),name:'Symbols',background:'#ffffff',children:[id(4),id(8),id(9)]}],
    nodes:{
      [id(4)]:{...common,id:id(4),component:{properties:{},variants:{}},children:[id(12)]},
      [id(12)]:{...common,id:id(12),kind:'vector',name:'Path',componentKey:id(12),vectorGeometry:shape(0),
        fills:[{...template.fills[0],id:id(13),kind:'solid',color:'#818cf8'}]},
      [id(8)]:use(8),[id(9)]:use(9),
    },
  }
}
