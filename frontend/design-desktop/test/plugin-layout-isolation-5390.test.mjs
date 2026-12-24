import assert from 'node:assert/strict'
import {mkdtemp,mkdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import test from 'node:test'
import {createDesktopPluginHost} from '../src/ipc-plugin-handlers.mjs'
import {buildTrailingMenus} from '../src/application-menu.mjs'

test('#5390 actual installed Figma and Sketch packages stay out of each other’s local native menu and launch route',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'futureox-layout-5390-'))
 const profile=path.join(root,'profile');await mkdir(profile)
 const base=new URL('../../../testing/fixtures/regression/plugin-compat-20261219/',import.meta.url)
 const figma=fileURLToPath(new URL('figma/piechart/',base))
 const sketch=fileURLToPath(new URL('sketch/hello-world/plugin.sketchplugin/',base))
 let selection=figma,mode='figma'
 const handlers=new Map(),commands=[],messages=[]
 const win={isDestroyed:()=>false,webContents:{send:(...x)=>messages.push(x)}}
 const host=createDesktopPluginHost({
  app:{getPath:()=>profile},BrowserWindow:class{},dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[selection]})},
  ipcMain:{on(){},handle(){}},session:{fromPartition(){return {setPermissionRequestHandler(){},webRequest:{onBeforeRequest(){},onHeadersReceived(){}}}}},
  here:profile,register:(key,fn)=>handlers.set(key,fn),sqliteCodec:null,getBackend:()=>({request:async()=>[]}),getWindow:()=>win,getProfileRoot:()=>profile,getInterfaceLocale:()=> 'en',getInterfaceMode:()=>mode,isRendererReady:()=>true,isClosingOrQuitting:()=>false,isQuitRequested:()=>false,rebuildApplicationMenu(){},sendCommand:value=>commands.push(value),
 })
 try{
  assert.equal((await handlers.get('plugins-pick')()).status,'ok')
  mode='sketch';selection=sketch;assert.equal((await handlers.get('plugins-pick')()).status,'ok')
  const list=host.getLocalPlugins(),f=list.find(x=>x.pluginLayout==='figma'),s=list.find(x=>x.pluginLayout==='sketch')
  assert.ok(f);assert.ok(s);assert.equal(list.length,2)
  for(const layout of ['figma','sketch','figma']){
   mode=layout
   const own=mode==='figma'?f:s,other=mode==='figma'?s:f
   const menus=buildTrailingMenus({platform:'linux',figmaMenu:mode==='figma',sketchMenu:mode==='sketch',viewMenu:{label:'View',submenu:[]},localPlugins:list,launchDeclaredPlugin:host.launchDeclaredPlugin,automationMenu:{label:'Automation',submenu:[]},sendCommand(){}})
   const entries=menus.find(m=>m.label==='Plugins').submenu
   assert.ok(entries.some(x=>x.label===own.name));assert.ok(!entries.some(x=>x.label===other.name))
   commands.length=0;messages.length=0
   host.launchDeclaredPlugin(other.grant);assert.deepEqual(commands,[])
   entries.find(x=>x.label===own.name).click()
   assert.deepEqual(commands,['plugins']);assert.ok(messages.some(x=>x[0]==='design-desktop:plugin-launch'&&x[1].grant===own.grant))
  }
  const stored=await handlers.get('plugins-list')(undefined)
  assert.equal(stored.plugins.length,2)
 }finally{host.onWindowClosed();await host.closeWatcher();await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:25})}
})
