// Relative prototype links in both the editor and independent Sketch preview.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import {electronAppDirectory} from '../scripts/lib/electron-app-path.mjs'
import {closeTestElectron,createTestScratch} from '../../../scripts/lib/test-scratch.mjs'
import {exportSketch} from './sketch-overlay-drag.mjs'
import * as builds from '../scripts/build-inputs.mjs'

const tool=process.env.SKETCHTOOL
assert.ok(tool,'Supply SKETCHTOOL for Sketch 2026.4.1')
assert.match(execFileSync(tool,['--version'],{encoding:'utf8'}),/2026.4.1 \(238420\)/)
const control=nativeOrder(tool)
console.log('PASS detached native automatic-link controls',control)
if(process.argv.includes('--native-only'))process.exit(0)
const desktop=electronAppDirectory(import.meta.url)
const manifest=await readFile(path.join(desktop,'dist/build-manifest.json'))
if(builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
else assert.deepEqual(JSON.parse(manifest).sources,await builds.buildInputs(path.resolve(desktop,'../..')))
const client=createRequire(path.join(desktop,'../design-client/package.json'))
const {_electron,expect:assertions}=client('@playwright/test')
const {zipSync,strToU8,unzipSync,strFromU8}=client('fflate')
const executablePath=createRequire(path.join(desktop,'package.json'))('electron')
const expect=assertions.configure({timeout:30000})
const hash=b=>createHash('sha256').update(b).digest('hex')
const scratch=await createTestScratch('ghent-auto-order-')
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
  const file=path.join(scratch.root,'Order.sketch')
  const data=fixture()
  await writeFile(file,data)
  const open=async file=>{
    await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(file)
    await expect(row(3)).toBeVisible({timeout:60000})
    await expect(shell).toHaveAttribute('aria-busy','false',{timeout:60000})
    const message=page.getByRole('button',{name:'关闭导入提示'})
    if(await message.isVisible())await message.click()
    await expect(shell.locator('.save-status-label')).toHaveText('已自动保存到工作副本')
    await row(3).click()
  }
  await open(file)
  const order=page.getByTestId('sketch-frame-order')
  const layers=page.getByRole('tab',{name:'图层',exact:true})
  const settings=async(before,after)=>{
    await page.bringToFront()
    await shortcut('Meta+,')
    await layers.click()
    await expect(order).toHaveValue(before)
    if(after)await order.selectOption(after)
    await page.keyboard.press('Escape')
    await expect(page.locator('.settings-dialog')).toHaveCount(0)
  }
  const menu=()=>app.evaluate(({Menu})=>Menu.getApplicationMenu().getMenuItemById('sketch-auto-link-right')?.label)
  await settings('ltr')
  await expect.poll(menu).toBe('自动链接到右侧的画框')
  const play=async()=>{
    const [player]=await Promise.all([app.waitForEvent('window',{timeout:60000}),page.locator('.sketch-preview-tool').click()])
    player.on('pageerror',e=>errors.push(e.message))
    const current=player.getByLabel('预览画框')
    await expect(current).toHaveValue(id(3),{timeout:60000})
    return {
      info:revision=>player.evaluate(async revision=>{
        const v=await window.prototypeWindow.read(revision)
        return {revision:v.revision,order:v.frameOrder,snapshot:!!v.snapshot}
      },revision),
      go:async(name,n)=>{
        await player.getByRole('button',{name,exact:true}).click()
        await expect(current).toHaveValue(id(n))
      },
      close:async()=>{
        // Escape can destroy the native window before Playwright sends keyup.
        const closing=player.waitForEvent('close')
        const press=player.keyboard.press('Escape').catch(error=>{
          if(!String(error).includes('Target page, context or browser has been closed'))throw error
        })
        await Promise.all([closing,press])
        assert.ok(player.isClosed())
      },
    }
  }
  let playback=await play()
  const first=await playback.info(null)
  assert.equal(first.order,'ltr')
  await playback.go('Next',5)
  await playback.go('返回',3)
  await settings('ltr','rtl')
  await expect.poll(menu).toBe('自动链接到左侧的画框')
  await expect.poll(()=>playback.info(first.revision)).toEqual({revision:first.revision,order:'rtl',snapshot:false})
  await playback.go('Explicit',5)
  await playback.go('返回',3)
  await playback.go('Next',4)
  await playback.go('Next',6)
  await playback.go('Next',7)
  await playback.go('返回',6)
  await playback.close()
  console.log('PASS live direction change without document update, explicit destination, row wrap and back')

  await page.bringToFront()
  if(!await row(15).isVisible())await row(3).press('ArrowRight')
  await row(15).click()
  await shortcut('Meta+1')
  await shortcut('i')
  const auto=page.getByTestId('sketch-wire-automatic'),back=page.getByTestId('sketch-wire-back')
  await expect(auto).toHaveAttribute('aria-label','自动链接到左侧的画框')
  assert.ok((await auto.boundingBox()).x < (await back.boundingBox()).x)
  await auto.click()
  const selector=page.locator('.sketch-prototype-popup').getByRole('combobox',{name:/链接到/})
  await expect(selector).toHaveValue('__automatic_frame__')
  await expect(selector.locator('option:checked')).toHaveText('自动链接到左侧的画框')
  const rootFrom = async archive => {
    const files = unzipSync(await readFile(archive))
    return JSON.parse(strFromU8(files['pages/'+id(2)+'.json']))
  }
  const route = (root, n) => root.layers.find(l=>l.do_objectID===id(3))
    .layers.find(l=>l.do_objectID===id(n)).flow?.destinationArtboardID
  await shortcut('Meta+z')
  await expect(selector).toHaveCount(0)
  const undone=path.join(scratch.root,'Undone.sketch')
  await exportSketch(app,page,undone)
  assert.equal(route(await rootFrom(undone),15),undefined)
  await shortcut('Meta+Shift+z')
  const saved=path.join(scratch.root,'Saved.sketch')
  await exportSketch(app,page,saved)
  const check=async()=>{
    const root=await rootFrom(saved)
    assert.equal(route(root,12),'automatic')
    assert.equal(route(root,14),id(5))
    assert.equal(route(root,15),'automatic')
    assert.ok(!JSON.stringify(root).includes('sketchFrameOrder'))
  }
  await check()
  execFileSync(tool,['migrate',saved],{timeout:60000})
  await check()
  console.log('PASS RTL wire corner and inspector, undo, redo, native automatic storage')

  await layout('Figma')
  await shortcut('Meta+,')
  await expect(page.locator('.settings-dialog')).toBeVisible()
  await expect(layers).toHaveCount(0)
  await expect(order).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect.poll(menu).toBeUndefined()
  await layout('Sketch')
  await settings('rtl')
  await open(saved)
  playback=await play()
  await playback.go('Draw',4)
  await playback.go('返回',3)
  await settings('rtl','ltr')
  await expect.poll(menu).toBe('自动链接到右侧的画框')
  await playback.go('Draw',5)
  await playback.close()
  assert.equal(hash(await readFile(file)),hash(data))
  assert.deepEqual(errors,[])
  console.log('PASS Figma isolation, native reopen and reversible application preference',hash(manifest))
}catch(error){console.error(error);throw error}
finally{await closeTestElectron(scratch,app)}

function id(n){return '67000000-0000-4000-8000-'+String(n).padStart(12,'0')}
function fixture(){
  const rect=(x,y,width,height)=>({_class:'rect',x,y,width,height})
  const frame=(n,name,x,y,layers=[])=>({_class:'group',groupBehavior:1,clippingBehavior:1,do_objectID:id(n),name,frame:rect(x,y,180,140),layers})
  const flow=destinationArtboardID=>({_class:'MSImmutableFlowConnection',interactionTrigger:1,interactionAction:1,
    duration:0,animationType:-1,destinationArtboardID})
  const chip=(n,name,y,to)=>({_class:'rectangle',do_objectID:id(n),name,frame:rect(12,y,110,28),
    ...(to?{flow:flow(to)}:{}),style:{_class:'style',fills:[{_class:'fill',isEnabled:true,fillType:0,
      color:{_class:'color',red:0.2,green:0.6,blue:1,alpha:1}}]}})
  const next=n=>chip(n,'Next',12,'automatic')
  const layers=[
    {...frame(3,'Center',220,0,[next(12),chip(14,'Explicit',50,id(5)),chip(15,'Draw',90)]),isFlowHome:true},
    frame(4,'Left',0,0,[next(16)]),frame(5,'Right',440,0),
    frame(6,'Lower Right',410,200,[next(17)]),frame(7,'Lower Left',-50,200),
  ]
  const key='pages/'+id(2)
  const files={
    'document.json':{_class:'document',do_objectID:id(1),colorSpace:1,pages:[{_class:'MSJSONFileReference',_ref_class:'MSImmutablePage',_ref:key}]},
    'meta.json':{app:'com.bohemiancoding.sketch3',appVersion:'2026.4.1',version:197,compatibilityVersion:99},
    'user.json':{},[key+'.json']:{_class:'page',do_objectID:id(2),name:'Screens',layers},
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([k,v])=>[k,strToU8(JSON.stringify(v))])),{mtime:new Date(2026,0,1)})
}

// Determine the user's current direction only from synthetic destinations.
// Reflect coordinates for the opposite direction. Never set Sketch defaults.
function nativeOrder(tool) {
  const script=`var dom=require('sketch/dom');
function match(coords){
  var data=MSDocumentData.alloc().init(), page=new dom.Page();data.addPage(page.sketchObject);
  var frames=coords.map(function(box,i){
    var size=box[2] || 260;
    return new dom.Group.Frame({parent:page,name:'Frame'+i,frame:{x:box[0],y:box[1],width:size,height:size}})
  });
  frames[0].flow={targetId:'automatic'};
  var resolved=frames[0].flow.sketchObject.destinationFrameIncludingAutomaticActions();
  return resolved ? parseInt(String(resolved.name()).slice(5)) : -1;
}
var initial=match([[0,0],[290,0],[-290,0]]);
var sign=initial===1?1:-1;
var tests=[
  [[290,207],[610,0]],[[290,208],[610,0]],[[290,239,60],[610,0]],[[290,250,60],[610,0]],
  [[290,215],[610,110]],[[410,280,240],[0,320,240],[-340,320,240]],[[280,55],[280,-95]],[[0,0],[300,0]],[[0,-350],[-490,0]]
];
var answers=tests.map(function(list){
 var coords=[[0,0]];
 for(var item of list) coords.push([sign*item[0],item[1],item[2]]);
 return match(coords)
});
console.log(JSON.stringify({order:initial===1?'ltr':'rtl',cases:answers}));`
  const answer=execFileSync(tool,['run-script','--without-activating',script],{encoding:'utf8',timeout:90000})
  const control=JSON.parse(answer.trim().replace(/^'|'$/g,''))
  assert.deepEqual(control.cases,[1,2,1,2,1,3,2,1,-1])
  return control
}
