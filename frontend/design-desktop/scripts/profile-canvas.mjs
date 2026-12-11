// Real Electron product page + native preparation. Diagnostic builds keep the
// production host/math policy and enable only existing pass/budget telemetry.
// node scripts/profile-canvas.mjs FIXTURE_FD NEW_OUTPUT_DIRECTORY
// Opt-in: DESIGN_PROFILE_CDP_TRACING=1 additionally starts CDP Tracing
// (devtools.timeline,v8.execute,disabled-by-default-v8.cpu_profiler,gpu)
// alongside Profiler.start and streams it to cdp-trace.json. Default off.
import assert from 'node:assert/strict'
import { cp, mkdir, readFile, readdir, writeFile, appendFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),client=path.resolve(desktop,'../design-client')
const require=createRequire(path.join(client,'package.json'))
// The pinned runtime is a desktop devDependency; its exported path is
// electron.exe on Windows and the Electron.app binary on macOS.
const executablePath=createRequire(path.join(desktop,'package.json'))('electron')
assert.equal(typeof executablePath,'string','The pinned Electron runtime is not installed; run bun run install:runtime')
const {_electron,expect}=require('@playwright/test')
// A Windows absolute path is not a module specifier; only its file URL is.
const {build}=await import(pathToFileURL(path.join(client,'node_modules/vite/dist/node/index.js')).href)
// Cross-process Chromium trace categories: IPC, V8 (with CPU-profiler samples),
// GPU and compositor, so Renderer↔Main↔worker↔stdio waits are visible in
// Perfetto / chrome://tracing instead of appearing as idle gaps.
const TRACE_CATEGORIES=['disabled-by-default-v8.cpu_profiler','v8','ipc','gpu','blink','cc','toplevel']
// Opt-in renderer-scoped CDP trace (DESIGN_PROFILE_CDP_TRACING=1, default off):
// timeline + V8 execute + CPU-profiler samples + GPU in one chrome://tracing /
// Perfetto document, streamed to cdp-trace.json via Tracing.start/IO.read.
const CDP_TRACE_CATEGORIES='devtools.timeline,v8.execute,disabled-by-default-v8.cpu_profiler,gpu'
const cdpTracingEnabled=process.env.DESIGN_PROFILE_CDP_TRACING==='1'
// Render a V8 CPU profile as a standalone flamegraph (火炬图) SVG. Self time comes
// from samples+timeDeltas; each frame's width is its subtree share of total time.
function flamegraphSvg(entry){
 const p=entry?.profile
 if(!p||!Array.isArray(p.nodes)||!Array.isArray(p.samples))return ''
 const byId=new Map(p.nodes.map(n=>[n.id,n]))
 const self=new Map()
 for(let i=0;i<p.samples.length;i++){const dt=p.timeDeltas?.[i]??0;if(dt>0)self.set(p.samples[i],(self.get(p.samples[i])??0)+dt)}
 const total=new Map()
 const visit=id=>{const n=byId.get(id);if(!n)return 0;let t=self.get(id)??0;for(const c of n.children??[])t+=visit(c);total.set(id,t);return t}
 const childSet=new Set(p.nodes.flatMap(n=>n.children??[]))
 const roots=p.nodes.filter(n=>!childSet.has(n.id))
 let grand=0;for(const r of roots)grand+=visit(r.id)
 if(grand<=0)return ''
 const W=1200,ROW=18,rects=[];let maxDepth=0
 const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))
 const name=n=>(n.callFrame?.functionName||'(anonymous)')+(n.callFrame?.url?' '+String(n.callFrame.url).split('/').pop():'')
 const draw=(id,x,depth)=>{const t=total.get(id)??0;if(t<=0)return;maxDepth=Math.max(maxDepth,depth);const w=(t/grand)*W;const n=byId.get(id)
  if(w>=0.4)rects.push(`<rect x="${x.toFixed(2)}" y="${depth*ROW}" width="${Math.max(w-0.3,0.3).toFixed(2)}" height="${ROW-1}" fill="hsl(${(depth*47)%360},62%,${58-(depth%3)*7}%)"><title>${esc(name(n))} — ${(t/1000).toFixed(1)}ms (${(100*t/grand).toFixed(1)}%)</title></rect>`)
  let cx=x;for(const c of (n.children??[]).slice().sort((a,b)=>(total.get(b)??0)-(total.get(a)??0))){draw(c,cx,depth+1);cx+=((total.get(c)??0)/grand)*W}}
 let rx=0;for(const r of roots){draw(r.id,rx,0);rx+=((total.get(r.id)??0)/grand)*W}
 const H=(maxDepth+1)*ROW+24
 return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="monospace" font-size="10"><rect width="${W}" height="${H}" fill="#1e1e1e"/><text x="6" y="${H-8}" fill="#ddd">${esc(entry.target??'renderer')} flamegraph — total ${(grand/1000).toFixed(1)}ms</text>${rects.join('')}</svg>`
}
const [fixture,rawOutput]=process.argv.slice(2)
assert(fixture&&rawOutput,'Usage: profile-canvas.mjs FIXTURE NEW_OUTPUT_DIRECTORY')
const output=path.resolve(rawOutput);await mkdir(output,{recursive:false})
const zooms=(process.env.DESIGN_PROFILE_ZOOMS||'50,100,47.3').split(',').map(Number)
assert(zooms.length&&zooms.every(n=>Number.isFinite(n)&&n>0&&n<=6400),'Invalid profile zooms')
const scratch=await createTestScratch()
let app,page,child;const events=[],rows=[];let phase='startup'
try{
 const host=path.join(scratch.root,'host');await mkdir(path.join(host,'dist'),{recursive:true})
 await cp(path.join(desktop,'src'),path.join(host,'src'),{recursive:true})
 await cp(path.join(desktop,'assets'),path.join(host,'assets'),{recursive:true})
 await writeFile(path.join(host,'package.json'),JSON.stringify({name:'forma-owned-profiler',version:'0.0.0',type:'module',main:'src/main.mjs'}))
 // A later rebuild must not mutate the native participants of an earlier run.
 for(const name of ['bin','sidecar','fonts'])await cp(path.join(desktop,'dist',name),path.join(host,'dist',name),{recursive:true})
 process.env.VITE_DESIGN_GPU_TIMINGS='1';process.env.VITE_DESIGN_TRACE_PASSES='tile'
 await build({root:client,configFile:path.join(client,'vite.config.ts'),base:'./',define:{'import.meta.env.DEV':'true'},
  build:{outDir:path.join(host,'dist/renderer'),emptyOutDir:true,sourcemap:true}})
 const assets = path.join(host, 'dist/renderer/assets')
 const maps = path.join(output, 'sourcemaps')
 await mkdir(maps)
 for (const name of await readdir(assets)) {
   if (name.endsWith('.map')) await cp(path.join(assets, name), path.join(maps, name))
 }
 const fixtureText=await readFile(fixture,'utf8'),envelope=JSON.parse(fixtureText),document=envelope.document??envelope
 await writeFile(path.join(output,'identity.json'),JSON.stringify({fixtureSha256:createHash('sha256').update(fixtureText).digest('hex'),
  instrumented:true,hidden:process.env.DESIGN_PROFILE_VISIBLE!=='1',mathPolicy:'unmodified Electron desktopFullMath',sources:(await Promise.all([
   'src/kernel/gpu/renderer.ts','src/kernel/gpu/webgpu.ts','src/kernel/gpu/types.ts',
   'src/kernel/gpu/scalar-coverage.ts','src/kernel/gpu/exact-filter.ts','src/kernel/gpu/working-set-budget.ts',
   'src/kernel/gpu/box-prefix.ts','src/kernel/gpu/scene-index.ts','src/kernel/gpu/certified-rational.glsl',
   'src/kernel/client.ts','src/kernel/render-worker.ts','src/kernel/render-policy.ts',
   'src/kernel/ProgressiveSurface.tsx','src/kernel/canvas-raster-plan.ts','src/kernel/tile-scheduler.ts',
   '../../design-studio/crates/design-kernel/shaders/sampling.wgsl',
   '../../design-studio/crates/design-kernel/shaders/vector.wgsl',
   '../../design-studio/crates/design-kernel/shaders/certified-rational.wgsl',
  ].map(async name => {
    const content = await readFile(path.join(client, name)).catch(() => null)
    return content ? { name, sha256: createHash('sha256').update(content).digest('hex') } : null
  }))).filter(Boolean)},null,2))
  await assertCurrentDesktopBuild(desktop)
  app=await _electron.launch({executablePath,
  args:[host,'--desktop-gui-test'],chromiumSandbox:true,timeout:60000,
  env:scratch.environment(Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(k))))})
 child=app.process()
 for(const [name,stream] of [['stdout',child.stdout],['stderr',child.stderr]])stream?.on('data',data=>void appendFile(path.join(output,`host-${name}.log`),data))
 child.on('exit',(code,signal)=>{events.push({phase,at:Date.now(),event:'host-exit',code,signal});void appendFile(path.join(output,'host-exit.jsonl'),JSON.stringify({at:Date.now(),code,signal})+'\n')})
 page=await app.firstWindow();page.on('crash',()=>events.push({phase,at:Date.now(),event:'renderer-crash'}));page.on('close',()=>events.push({phase,at:Date.now(),event:'page-close'}));await page.waitForURL(/^design-app:/)
 page.on('console',m=>{if(m.text().startsWith('DESIGN_')||['warning','error'].includes(m.type()))events.push({phase,at:Date.now(),type:m.type(),text:m.text()})})
 page.on('pageerror',e=>events.push({phase,error:String(e)}))
 await app.evaluate(async({BrowserWindow,contentTracing},{categories,cdpTracing,cdpCategories})=>{
  const w=BrowserWindow.getAllWindows()[0];w.setContentSize(1440,960)
  w.webContents.setBackgroundThrottling(false)
  w.webContents.on('page-title-updated',event=>event.preventDefault())
  w.setTitle('画布性能诊断副本 · 自动测试')
  if(process.env.DESIGN_PROFILE_VISIBLE!=='1'){w.on('show',()=>w.hide());w.hide()}
  const debug=w.webContents.debugger;debug.attach('1.3')
  const state={debug,sessions:new Map(),pending:[],errors:[],tracing:false,traceDone:false,traceStream:null};globalThis.__canvasProfile=state
  debug.on('message',(_event,method,params,sessionId)=>{
   if(method==='Target.attachedToTarget'&&params.targetInfo.type==='worker'){
    state.sessions.set(params.sessionId,params.targetInfo)
    state.pending.push(debug.sendCommand('Profiler.enable',{},params.sessionId).then(()=>debug.sendCommand('Profiler.start',{},params.sessionId)).catch(e=>state.errors.push(String(e))))
   }
   if(method==='Tracing.tracingComplete'){state.traceDone=true;state.traceStream=params.stream??null}
  })
  await debug.sendCommand('Profiler.enable');await debug.sendCommand('Profiler.start')
  await debug.sendCommand('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true})
  // Opt-in CDP trace alongside Profiler.start. recordUntilFull bounds memory;
  // failures are non-fatal and the V8 CPU profiles remain the primary source.
  if(cdpTracing){
   try{await debug.sendCommand('Tracing.start',{categories:cdpCategories,transferMode:'ReturnAsStream',traceConfig:{recordMode:'recordUntilFull'}});state.tracing=true}
   catch(e){state.errors.push(String(e))}
  }
  // Bounded cross-process trace (recordUntilFull caps memory). Failures are
  // non-fatal: the V8 CPU profiles below remain the primary flamegraph source.
  try{await contentTracing.startRecording({includedCategories:categories,excludedCategories:[],recordMode:'recordUntilFull'})}catch(e){state.errors.push(String(e))}
 },{categories:TRACE_CATEGORIES,cdpTracing:cdpTracingEnabled,cdpCategories:CDP_TRACE_CATEGORIES})
 const surface=page.locator('.kernel-presentation'),tiles=page.locator('.kernel-tiles')
 const settle=async()=>{
  await page.waitForFunction(()=>!!document.querySelector('.kernel-status.error')||
   document.querySelector('.kernel-presentation')?.getAttribute('data-presentation-ready')==='true'&&
   document.querySelector('.kernel-tiles')?.getAttribute('data-detail-ready')==='true',null,{timeout:180000})
  const errors=await page.locator('.kernel-status.error').allTextContents();if(errors.length)throw Error(errors.join('; '))
 }
 await expect(page.locator('.app-shell')).toHaveAttribute('data-desktop-ready','true',{timeout:60000})
 phase='import';const importStart=performance.now();await page.locator('input[type=file][accept*=".fd"]').setInputFiles(fixture)
 await expect(page.getByLabel('文档名称',{exact:true})).toHaveValue(document.name,{timeout:120000})
 await expect(page.locator('.document-transition')).toHaveCount(0,{timeout:120000})
 await expect(page.locator('.save-status')).toHaveText(/已保存到本机|已自动保存到工作副本/,{timeout:120000})
 await page.waitForFunction(()=>{
  const s=document.querySelector('.kernel-presentation')
  return s?.getAttribute('data-displayed-document')===s?.getAttribute('data-requested-document')
 },null,{timeout:120000})
 await settle()
 rows.push({phase,ms:performance.now()-importStart})
 for(const percent of zooms){
  phase=`zoom-${percent}`;const start=performance.now()
  await page.getByLabel('缩放与视图设置',{exact:true}).click();await page.getByLabel('缩放比例',{exact:true}).fill(String(percent));await page.getByLabel('缩放比例',{exact:true}).press('Enter');await page.getByLabel('缩放与视图设置',{exact:true}).click()
  await expect(surface).toHaveAttribute('data-requested-camera-zoom',String(percent/100))
  try{await settle();rows.push({phase,ms:performance.now()-start,tiles:await tiles.evaluate(e=>({...e.dataset}))})}catch(e){rows.push({phase,error:String(e)})}
  if(!page.isClosed()) assert.equal(Number(await surface.getAttribute('data-requested-camera-zoom')),percent/100,'Camera changed during profiling; discard this run')
  await writeFile(path.join(output,'partial-results.json'),JSON.stringify({rows},null,2))
  console.log(JSON.stringify({phase,ms:rows.at(-1).ms,error:rows.at(-1).error}))
  if(!rows.at(-1).error){
   const drawing=await page.evaluate(()=>{
    const source=document.querySelector('.kernel-presentation canvas[data-frame-visible="true"]')
    if(!(source instanceof HTMLCanvasElement))throw Error('Missing drawing canvas')
    const copy=document.createElement('canvas');copy.width=source.width;copy.height=source.height
    copy.getContext('2d').drawImage(source,0,0)
    return {width:copy.width,height:copy.height,quality:{...source.dataset},png:copy.toDataURL('image/png').split(',')[1]}
   })
   const pixels=Buffer.from(drawing.png,'base64');await writeFile(path.join(output,`${phase}.png`),pixels)
   rows.at(-1).drawing={width:drawing.width,height:drawing.height,quality:drawing.quality,sha256:createHash('sha256').update(pixels).digest('hex')}
  }
  await writeFile(path.join(output,'events.json'),JSON.stringify(events))
 }
 if(process.env.DESIGN_PROFILE_FIT!=='0'){
 phase='fit-selection'
 const group=Object.values(document.nodes).find(n=>n.name==='组合 51');assert(group)
 await page.getByLabel('搜索图层',{exact:true}).fill(group.name);await page.getByTestId(`layer-${group.id}`).click();await page.getByLabel('搜索图层',{exact:true}).fill('')
 await page.getByTestId('canvas').focus();const fitStart=performance.now();await page.keyboard.press('Shift+2')
 try{await settle();rows.push({phase,ms:performance.now()-fitStart,tiles:await tiles.evaluate(e=>({...e.dataset}))})}catch(e){rows.push({phase,ms:performance.now()-fitStart,error:String(e),fallback:await surface.getAttribute('data-fallback-reason'),tiles:await tiles.evaluate(e=>({...e.dataset}))})}
 }
 const profiles=await app.evaluate(async()=>{
  const s=globalThis.__canvasProfile;await Promise.all(s.pending)
  const out=[{target:'renderer',...(await s.debug.sendCommand('Profiler.stop'))}]
  for(const [id,info] of s.sessions)try{out.push({target:info,...await s.debug.sendCommand('Profiler.stop',{},id)})}catch(e){s.errors.push(String(e))}
  return {profiles:out,errors:s.errors}
 })
 await writeFile(path.join(output,'cpu-profiles.json'),JSON.stringify(profiles))
 // Standalone flamegraph (火炬图) SVG per sampled target, plus the bounded
 // cross-process Chromium trace for Perfetto / chrome://tracing.
 for(const entry of profiles.profiles){
  const svg=flamegraphSvg(entry)
  if(svg){const tag=String(entry.target?.type??entry.target??'renderer').replace(/[^A-Za-z0-9_-]/g,'_');await writeFile(path.join(output,`flamegraph-${tag}.svg`),svg)}
 }
 // Opt-in CDP trace: end recording, wait for Tracing.tracingComplete, then
 // stream the ReturnAsStream payload to disk in bounded 1 MiB IO.read chunks.
 // Non-fatal like contentTracing; the CPU profiles above remain primary.
 if(cdpTracingEnabled){
  try{
   const started=await app.evaluate(async()=>{const s=globalThis.__canvasProfile;if(!s.tracing)return false;await s.debug.sendCommand('Tracing.end');return true})
   if(started){
    const complete=await app.evaluate(async()=>{const s=globalThis.__canvasProfile;const deadline=Date.now()+60000;while(!s.traceDone&&Date.now()<deadline)await new Promise(r=>setTimeout(r,50));return{done:s.traceDone,stream:s.traceStream}})
    if(!complete.done)throw Error('CDP Tracing.tracingComplete timed out')
    if(complete.stream){
     const dest=path.join(output,'cdp-trace.json')
     for(;;){
      const chunk=await app.evaluate(async handle=>{const s=globalThis.__canvasProfile;const r=await s.debug.sendCommand('IO.read',{handle,size:1<<20});if(r.eof)await s.debug.sendCommand('IO.close',{handle});return r},complete.stream)
      await appendFile(dest,chunk.base64Encoded?Buffer.from(chunk.data,'base64'):chunk.data)
      if(chunk.eof)break
     }
     events.push({phase,event:'cdp-trace-saved',file:'cdp-trace.json'})
    }
   }
  }catch(e){events.push({phase,event:'cdp-trace-error',error:String(e)})}
 }
 try{
  const tracePath=await app.evaluate(async({contentTracing})=>{try{return await contentTracing.stopRecording()}catch{return ''}})
  if(typeof tracePath==='string'&&tracePath)await cp(tracePath,path.join(output,'trace.json'))
 }catch(e){events.push({phase,event:'trace-stop-error',error:String(e)})}
 await writeFile(path.join(output,'events.json'),JSON.stringify(events))
 await writeFile(path.join(output,'results.json'),JSON.stringify({rows,profilerErrors:profiles.errors,cdpTracing:cdpTracingEnabled},null,2))
 console.log(JSON.stringify({output,profiles:profiles.profiles.map(p=>p.target),rows:rows.map(({phase,ms,error,fallback,drawing})=>({phase,ms,error,fallback,sha256:drawing?.sha256}))}))
 await page.getByTestId('canvas').focus();await page.keyboard.press(process.platform==='darwin'?'Meta+s':'Control+s');await expect(page.locator('.save-status')).toHaveText('已保存到本机',{timeout:120000})
}catch(error){await writeFile(path.join(output,'events.json'),JSON.stringify(events));throw error}
finally{await closeTestElectron(scratch,app,child)}
