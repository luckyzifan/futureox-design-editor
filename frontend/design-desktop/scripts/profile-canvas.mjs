// Real Electron product page + native preparation. Diagnostic builds keep the
// production host/math policy and enable only existing pass/budget telemetry.
// node scripts/profile-canvas.mjs FIXTURE_FD NEW_OUTPUT_DIRECTORY
import assert from 'node:assert/strict'
import { createReadStream } from 'node:fs'
import { appendFile, cp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { captureProfilerLogs } from './lib/profiler-logs.mjs'
import { closeTestElectron, createTestScratch, preserveAcceptanceError } from '../../../scripts/lib/test-scratch.mjs'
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
const CDP_TRACE_CATEGORIES='devtools.timeline,v8.execute,disabled-by-default-v8.cpu_profiler,gpu'
const cdpTracingEnabled=process.env.DESIGN_PROFILE_CDP_TRACING==='1'
const CDP_TRACE_BYTES=256 * 1024 * 1024
const CDP_TRACE_CHUNK=1024 * 1024

async function writeCdpTrace(app, output) {
  const handle = await app.evaluate(async () => {
    const state = globalThis.__canvasProfile
    if (!state.cdpStarted) throw new Error('CDP trace was not started')
    await state.debug.sendCommand('Tracing.end')
    const deadline = performance.now() + 25_000
    while (!state.cdpStream && performance.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    if (!state.cdpStream) throw new Error('CDP trace stream unavailable')
    return state.cdpStream
  })
  const temporary = path.join(output, '.cdp-trace.json.partial')
  try {
    await writeFile(temporary, '', { flag: 'wx', mode: 0o600 })
    const deadline = performance.now() + 25_000
    let bytes = 0
    for (;;) {
      if (performance.now() >= deadline) throw new Error('CDP trace stream timed out')
      const chunk = await app.evaluate((_, { handle, size }) => globalThis.__canvasProfile.debug
        .sendCommand('IO.read', { handle, size }), { handle, size: CDP_TRACE_CHUNK })
      const data = Buffer.from(chunk.data, chunk.base64Encoded ? 'base64' : 'utf8')
      bytes += data.length
      if (bytes > CDP_TRACE_BYTES || !chunk.eof && data.length === 0) {
        throw new Error('CDP trace exceeds the artifact limit or stopped making progress')
      }
      await appendFile(temporary, data)
      if (chunk.eof) break
    }
    if (bytes === 0) throw new Error('CDP trace is empty')
    await rename(temporary, path.join(output, 'cdp-trace.json'))
  } finally {
    await app.evaluate((_, handle) => globalThis.__canvasProfile.debug.sendCommand('IO.close', { handle }), handle)
      .catch(() => {})
    await rm(temporary, { force: true })
  }
}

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
let app,page,child,flushLogs,failure,cdpTraceWritten=false;const events=[],rows=[];let phase='startup'
try{
 await assertCurrentDesktopBuild(desktop, { allowProfilingSidecars: true })
 const host=path.join(scratch.root,'host');await mkdir(path.join(host,'dist'),{recursive:true})
 await cp(path.join(desktop,'src'),path.join(host,'src'),{recursive:true})
 await cp(path.join(desktop,'assets'),path.join(host,'assets'),{recursive:true})
 await writeFile(path.join(host,'package.json'),JSON.stringify({name:'forma-owned-profiler',version:'0.0.0',type:'module',main:'src/main.mjs'}))
 // A later rebuild must not mutate the native participants of an earlier run.
 for(const name of ['bin','sidecar','fonts','futureox-noise-luts.v1.bin'])await cp(path.join(desktop,'dist',name),path.join(host,'dist',name),{recursive:true})
 process.env.VITE_DESIGN_GPU_TIMINGS='1';process.env.VITE_DESIGN_TRACE_PASSES='tile'
 await build({root:client,configFile:path.join(client,'vite.config.ts'),base:'./',define:{'import.meta.env.DEV':'true'},
  build:{outDir:path.join(host,'dist/renderer'),emptyOutDir:true,sourcemap:true}})
 const assets = path.join(host, 'dist/renderer/assets')
 const maps = path.join(output, 'sourcemaps')
 await mkdir(maps)
 for (const name of await readdir(assets)) {
   if (name.endsWith('.map')) await cp(path.join(assets, name), path.join(maps, name))
 }
 const fixtureDir = path.join(scratch.root, 'fixtures')
 await mkdir(fixtureDir, { mode: 0o700 })
 const ownedFixture = path.join(fixtureDir, path.basename(fixture))
 await cp(fixture, ownedFixture, { force: false, errorOnExist: true })
 const fixtureHash = createHash('sha256')
 for await (const chunk of createReadStream(ownedFixture)) fixtureHash.update(chunk)
 await writeFile(path.join(output,'identity.json'),JSON.stringify({fixtureSha256:fixtureHash.digest('hex'),
  instrumented:true,hidden:process.env.DESIGN_PROFILE_VISIBLE!=='1',mathPolicy:'unmodified Electron desktopFullMath',sources:(await Promise.all([
   'src/kernel/gpu/renderer.ts','src/kernel/gpu/webgpu.ts','src/kernel/gpu/types.ts',
   'src/kernel/gpu/scalar-coverage.ts','src/kernel/gpu/exact-filter.ts','src/kernel/gpu/working-set-budget.ts',
   'src/kernel/gpu/box-prefix.ts','src/kernel/gpu/scene-index.ts','src/kernel/gpu/certified-rational.glsl',
   'src/kernel/client.ts','src/kernel/render-worker.ts','src/kernel/render-policy.ts',
   'src/kernel/ProgressiveSurface.tsx','src/kernel/canvas-raster-plan.ts','src/kernel/tile-scheduler.ts',
   '../../design-studio/crates/design-gpu-packet/shaders/sampling.wgsl',
   '../../design-studio/crates/design-gpu-packet/shaders/vector.wgsl',
   '../../design-studio/crates/design-gpu-packet/shaders/certified-rational.wgsl',
  ].map(async name => {
    const content = await readFile(path.join(client, name)).catch(() => null)
    return content ? { name, sha256: createHash('sha256').update(content).digest('hex') } : null
  }))).filter(Boolean)},null,2))
  app=await _electron.launch({executablePath,
  args:[host,'--desktop-gui-test'],chromiumSandbox:true,timeout:60000,
  env:scratch.environment(Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(k))))})
 child=app.process()
 flushLogs=captureProfilerLogs(child,output)
 child.once('exit',(code,signal)=>events.push({phase,at:Date.now(),event:'host-exit',code,signal}))
 page=await app.firstWindow();page.on('crash',()=>events.push({phase,at:Date.now(),event:'renderer-crash'}));page.on('close',()=>events.push({phase,at:Date.now(),event:'page-close'}));await page.waitForURL(/^design-app:/)
 page.on('console',m=>{if(m.text().startsWith('DESIGN_')||['warning','error'].includes(m.type()))events.push({phase,at:Date.now(),type:m.type(),text:m.text()})})
 page.on('pageerror',e=>events.push({phase,error:String(e)}))
 await app.evaluate(async({BrowserWindow,contentTracing},{categories,cdpCategories,cdpTracing})=>{
  const w=BrowserWindow.getAllWindows()[0];w.setContentSize(1440,960)
  w.webContents.setBackgroundThrottling(false)
  w.webContents.on('page-title-updated',event=>event.preventDefault())
  w.setTitle('画布性能诊断副本 · 自动测试')
  if(process.env.DESIGN_PROFILE_VISIBLE!=='1'){w.on('show',()=>w.hide());w.hide()}
  const debug=w.webContents.debugger;debug.attach('1.3')
  const state={debug,sessions:new Map(),pending:[],errors:[],workers:0,detached:0,cdpStarted:false,cdpStream:null}
  globalThis.__canvasProfile=state
  debug.on('message',(_event,method,params)=>{
   if(method==='Tracing.tracingComplete')state.cdpStream=params.stream??null
   // A short-lived importer may exit before the final profiler stop.
   // Only live sessions can supply a profile. Keep retired labels unique.
   if(method==='Target.detachedFromTarget' && state.sessions.delete(params.sessionId)) state.detached++
   if(method==='Target.attachedToTarget'&&params.targetInfo.type==='worker'){
    const id=params.sessionId
    state.sessions.set(id,`worker-${++state.workers}`)
    state.pending.push(debug.sendCommand('Profiler.enable',{},id)
      .then(()=>state.sessions.has(id) && debug.sendCommand('Profiler.start',{},id))
      .catch(()=>{if(state.sessions.delete(id))state.errors.push('worker-profiler-start')}))
   }
  })
  await debug.sendCommand('Profiler.enable');await debug.sendCommand('Profiler.start')
  await debug.sendCommand('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true})
  // The CDP and Electron tracing APIs share Chromium's recorder.
  if(cdpTracing){
   try {
    await debug.sendCommand('Tracing.start', {
      transferMode:'ReturnAsStream',
      traceConfig:{includedCategories:cdpCategories.split(','),recordMode:'recordUntilFull'},
    })
    state.cdpStarted=true
   }catch{state.errors.push('cdp-trace-start')}
  }else{
   try{await contentTracing.startRecording({includedCategories:categories,excludedCategories:[],recordMode:'recordUntilFull'})}catch{state.errors.push('trace-start')}
  }
 },{categories:TRACE_CATEGORIES,cdpCategories:CDP_TRACE_CATEGORIES,cdpTracing:cdpTracingEnabled})
 const surface=page.locator('.kernel-presentation'),tiles=page.locator('.kernel-tiles')
 const settle=async()=>{
  await page.waitForFunction(()=>!!document.querySelector('.kernel-status.error')||
   document.querySelector('.kernel-presentation')?.getAttribute('data-presentation-ready')==='true'&&
   document.querySelector('.kernel-tiles')?.getAttribute('data-detail-ready')==='true',null,{timeout:180000})
  const errors=await page.locator('.kernel-status.error').allTextContents();if(errors.length)throw Error(errors.join('; '))
 }
 await expect(page.locator('.app-shell')).toHaveAttribute('data-desktop-ready','true',{timeout:60000})
 if(await page.getByTestId('home-new-design').isVisible()){
  await page.locator('.local-home').getByRole('button',{name:'Figma',exact:true}).click()
  await page.getByTestId('home-new-design').click()
  await expect(page.getByTestId('canvas').first()).toBeVisible()
 }
 phase='import'
 const importStart=performance.now()
 const previousDocument=await surface.getAttribute('data-requested-document')
 await app.evaluate(({dialog},file)=>{
  const original=dialog.showOpenDialog
  dialog.showOpenDialog=async()=>{
   dialog.showOpenDialog=original
   return {canceled:false,filePaths:[file]}
  }
 },ownedFixture)
 await page.getByTestId('canvas').first().focus()
 await page.keyboard.press(process.platform==='darwin'?'Meta+o':'Control+o')
 await page.waitForFunction(previous=>{
  const frame=document.querySelector('.kernel-presentation')
  const requested=frame?.getAttribute('data-requested-document')
  return requested && requested!==previous
 },previousDocument,{timeout:35_000})
 await expect(page.locator('.document-transition')).toHaveCount(0,{timeout:60_000})
 const saved = () => expect(page.locator('.save-status-label')).toHaveText(
  /^(?:已保存到本机|已自动保存到工作副本|已保存到文件)$/, {timeout:120000})
 await saved()
 await page.waitForFunction(()=>{
  const s=document.querySelector('.kernel-presentation')
  return s?.getAttribute('data-displayed-document')===s?.getAttribute('data-requested-document')
 },null,{timeout:120000})
 await settle()
 rows.push({phase,ms:performance.now()-importStart})
 for(const percent of zooms){
  phase=`zoom-${percent}`;const start=performance.now()
  await page.getByLabel('缩放与视图设置',{exact:true}).click()
  const input=page.getByLabel('缩放比例',{exact:true})
  await input.fill(String(percent));await input.press('Enter')
  if(await input.isVisible())await input.press('Escape')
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
 const target = page.locator('.layer-row[data-testid^="layer-"]:not(.hidden-layer):not(.inherited-lock):visible').first()
 await target.click({timeout:10000})
 await expect(target).toHaveClass(/\bselected\b/)
 await page.getByTestId('canvas').focus();const fitStart=performance.now();await page.keyboard.press('Shift+2')
 try{await settle();rows.push({phase,ms:performance.now()-fitStart,tiles:await tiles.evaluate(e=>({...e.dataset}))})}catch(e){rows.push({phase,ms:performance.now()-fitStart,error:String(e),fallback:await surface.getAttribute('data-fallback-reason'),tiles:await tiles.evaluate(e=>({...e.dataset}))})}
 }
 const profiles=await app.evaluate(async()=>{
  const s=globalThis.__canvasProfile;await Promise.all(s.pending)
  const out=[{target:'renderer',...(await s.debug.sendCommand('Profiler.stop'))}]
  for(const [id,target] of s.sessions){
   try{out.push({target,...await s.debug.sendCommand('Profiler.stop',{},id)})}
   catch{if(s.sessions.has(id))s.errors.push('worker-profiler-stop')}
  }
  return {profiles:out,errors:s.errors,detachedWorkers:s.detached}
 })
 await writeFile(path.join(output,'cpu-profiles.json'),JSON.stringify(profiles))
 // Standalone flamegraph (火炬图) SVG per sampled target, plus the bounded
 // cross-process Chromium trace for Perfetto / chrome://tracing.
 for(const entry of profiles.profiles){
  const svg=flamegraphSvg(entry)
  if(svg)await writeFile(path.join(output,`flamegraph-${entry.target}.svg`),svg)
 }
 if(cdpTracingEnabled){
  try{
   await writeCdpTrace(app, output)
   cdpTraceWritten=true
  }catch{
   profiles.errors.push('cdp-trace-error')
   events.push({phase,event:'cdp-trace-error'})
  }
 }else{
  try{
   await app.evaluate(({contentTracing},file)=>contentTracing.stopRecording(file),path.join(output,'trace.json'))
  }catch{profiles.errors.push('trace-stop')}
 }
 await writeFile(path.join(output,'events.json'),JSON.stringify(events))
 await writeFile(path.join(output,'results.json'),JSON.stringify({
   rows,profilerErrors:profiles.errors,detachedWorkers:profiles.detachedWorkers,
   cdpTracing:cdpTracingEnabled,cdpTraceWritten,
 },null,2))
 console.log(JSON.stringify({output,profiles:profiles.profiles.map(p=>p.target),rows:rows.map(({phase,ms,error,fallback,drawing})=>({phase,ms,error,fallback,sha256:drawing?.sha256}))}))
 await page.getByTestId('canvas').focus();await page.keyboard.press(process.platform==='darwin'?'Meta+s':'Control+s');await saved()
}catch(error){await writeFile(path.join(output,'events.json'),JSON.stringify(events));throw error}
finally{
 try{await closeTestElectron(scratch,app,child)}catch(error){failure=preserveAcceptanceError(failure,error)}
 try{await flushLogs?.()}catch(error){failure=preserveAcceptanceError(failure,error)}
 try{await writeFile(path.join(output,'events.json'),JSON.stringify(events))}catch(error){failure=preserveAcceptanceError(failure,error)}
 if(failure)throw failure
}
if(rows.some(row=>row.error))throw Error('One or more profiling phases failed')
if(cdpTracingEnabled&&!cdpTraceWritten)throw Error('Requested CDP trace was not captured')
