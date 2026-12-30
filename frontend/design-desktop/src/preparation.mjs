import { MessageChannel, MessagePort as ThreadMessagePort, Worker } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import { documentChildEnvironment, DOCUMENT_BYTE_LIMIT, DOCUMENT_TRANSFER_BYTES, assertDocumentSerialization, jsonStringBytes } from './document-capacity.mjs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { createRenderDiagnostics, PREFIX } from './render-terminal-diagnostics.mjs'
import { MAX_LANE_BYTES } from './transfer-budget.mjs'
import { rendererHostMethods } from './preparation-protocol.mjs'
import { hasHostPathOrOsError } from './security.mjs'
import { createHostErrorReporter } from './host-error-log.mjs'

const reportPreparationHostError = createHostErrorReporter()

export function sanitizePreparationError(error, fallback = 'Native preparation failed') {
 const raw = typeof error === 'string' ? error : (error instanceof Error && error.message ? error.message : String(error ?? ''))
 const cleaned = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()
 if (!cleaned || hasHostPathOrOsError(cleaned)) return fallback
 return cleaned.slice(0, 512)
}
const PREPARATION_FATAL_CODES = new Set(['NATIVE_BINARY_MISSING'])
function preparationFatalError(message) {
 const error = Error(message)
 if (typeof message === 'string') {
  const separator = message.indexOf(':')
  const code = separator === -1 ? message : message.slice(0, separator)
  if (PREPARATION_FATAL_CODES.has(code)) error.code = code
 }
 return error
}
// Renderer-visible names come from preparation-methods-v1.ts. Private source
// snapshots stay on loadSourceSnapshot, and codec names stay in the Node worker.
const methods=rendererHostMethods()
const sourceSnapshotRequests=new WeakSet()
const cpuRenderMethods=new Set(['render_linear','render_png','render_color_png','render_region_png','render_cpu_frame'])
const POSE_PORT_METHODS=new Set(['apply_interaction_transforms','apply_document_patch_with_damage','compile_gpu_packet'])
const CANVAS_PATCH_OPTION_KEYS=new Set(['expectedBaseReceipt','bitmapRotation','analyticDisplayDamage'])
// A single host-wide ledger includes every preparation/codec session. A close
// rejects callers immediately but holds their leases until the worker exits:
// rejecting a promise does not free a clone already queued in another thread.
export class PreparationAdmission {
 constructor(limit=MAX_LANE_BYTES,transferBudget){this.limit=limit;this.bytes=0;this.transferBudget=transferBudget}
 reserve(bytes){
  if(!Number.isSafeInteger(bytes)||bytes<0||bytes>this.limit-this.bytes)throw Error('Native preparation request budget exceeded')
  const release=this.transferBudget?.reserve(bytes)
  this.bytes+=bytes;let released=false
  return ()=>{if(!released){released=true;this.bytes-=bytes;release?.()}}
 }
}
const sharedAdmission=new PreparationAdmission()
// The pending timer and completion may outlive a full document transfer.
// Keep their scope separate from the request, posted message and argument graph.
function preparationCallbacks(owner, {lane,method}, sourceSnapshot, resolve) {
 const sourceWork=sourceSnapshot||method!=='load_document'&&(owner.sourceLanes?.has(lane)||method==='derive_document_v1'&&owner.sourceLanes?.has('canvas'))
 // Source scenes and exact region exports are bounded by their respective
 // native work and allocation limits. Closing the owned session stops its child.
 const timer=sourceWork||method==='render_region_png'?undefined:setTimeout(()=>owner.close(Error('Native preparation timed out')),120000)
 const complete=reply=>{
  if(reply && !reply.error && !Object.hasOwn(reply,'error')){
   owner.sourceLanes??=new Set()
   if(sourceSnapshot||method==='derive_document_v1'&&owner.sourceLanes.has('canvas'))owner.sourceLanes.add(lane)
   else if(method==='load_document'||method==='derive_document_v1'||method==='reset_interaction_document')owner.sourceLanes.delete(lane)
  }
  resolve(reply)
 }
 return {resolve:complete,timer}
}

export class NativePreparation {
 loadSourceSnapshot(descriptor){
  const request={lane:'canvas',method:'load_source_snapshot',args:[descriptor]}
  sourceSnapshotRequests.add(request)
  return this.request(request)
 }
 constructor(binary,font,codecOnly=false,admission=sharedAdmission,utilityFork=null,{isPackaged,onDiagnostic}={}){
  this.codecOnly=codecOnly
  this.onDiagnostic=typeof onDiagnostic==='function'?onDiagnostic:undefined
  this.pending=new Map();this.sequence=0;this.closed=false;this.admission=admission;this.reservations=new Set();this.sourceLanes=new Set()
  const packaged=typeof isPackaged==='boolean'?isPackaged:(Boolean(process.versions?.electron)&&!process.defaultApp)
  const diagnosticsEnabled=!packaged&&['1','detail'].includes(process.env.CORE_RENDER_DIAGNOSTICS)
  // Host has its own clock/session/sequence. Correlation uses preparationId and
  // requestId only; never subtract host timestamps from renderer performance.now.
  this.diagnostics=createRenderDiagnostics({enabled:diagnosticsEnabled,detail:!packaged&&process.env.CORE_RENDER_DIAGNOSTICS==='detail',source:'host',session:Math.floor(Math.random()*1e12),sink:record=>console.log(PREFIX+JSON.stringify(record))})
  const scriptUrl=new URL(codecOnly?'./document-codec-worker.mjs':'./preparation-worker.mjs',import.meta.url)
  const env=documentChildEnvironment(process.env)
  // The design-prepare host runs as a supervised Electron utilityProcess so its
  // framing/JSON encoding and owned Rust child live outside the main process.
  // Plain Node (tests) and the lightweight codec keep the worker_threads path.
  this.utility=!codecOnly&&!!utilityFork&&!!process.versions.electron
  if(this.utility){
   const child=utilityFork(fileURLToPath(scriptUrl),[],{env:{...env,FUTUREOX_PREP_BINARY:binary??'',FUTUREOX_PREP_FONT:font??''},serviceName:'design-prepare'})
   this.worker={
    postMessage:(message,transfer)=>child.postMessage(message,transfer),
    on:(event,handler)=>{child.on(event,handler)},
    once:(event,handler)=>{child.once(event,handler)},
    terminate:async()=>{child.kill()},
   }
  }else{
   this.worker=new Worker(scriptUrl,{workerData:{binary,font},env})
  }
  this.done=new Promise(resolve=>this.worker.once('exit',()=>{this.releaseAll();resolve()}))
  this.worker.on('message',message=>{
   if(message.fatal){
    const err=preparationFatalError(message.fatal)
    if(!this.closed)this.onDiagnostic?.({reason:message.signal||'abnormal-exit',exitCode:message.exitCode,code:message.panicCode||err.code||'PREPARATION_EXITED'})
    this.close(err);return
   }
   const pending=this.pending.get(message.id);if(!pending)return
   if(Object.hasOwn(message,'progress')){
    if(pending.timer!==undefined){
     clearTimeout(pending.timer)
     pending.timer=setTimeout(()=>this.close(Error('Native preparation timed out')),120000)
    }
    const progress=message.progress
    if(pending.diagnostic && Number.isInteger(progress?.boundaryCode) && progress.boundaryCode>=8 && progress.boundaryCode<=12){
     const fields={...pending.diagnostic,phase:5,backendCode:2,boundaryCode:progress.boundaryCode}
     if(Number.isFinite(progress.boundaryDurationMs)&&progress.boundaryDurationMs>=0&&progress.boundaryDurationMs<=120000)fields.boundaryDurationMs=progress.boundaryDurationMs
     this.diagnostics.record('preparation',fields)
    }
    return
   }
   if(pending.diagnostic)this.diagnostics.record('preparation',{...pending.diagnostic,phase:5,backendCode:2,boundaryCode:12})
   this.pending.delete(message.id);clearTimeout(pending.timer);this.release(pending.release);pending.resolve(message.reply)
  })
  this.worker.on('error',error=>{
   if(!this.closed)this.onDiagnostic?.({reason:'error',code:error?.code||'PREPARATION_EXITED'})
   this.close(error)
  })
  this.worker.on('exit',code=>{
   if(!this.closed)this.onDiagnostic?.({reason:'abnormal-exit',exitCode:code,code:'PREPARATION_EXITED'})
   this.close(Error('Native preparation worker exited'))
  })
 }
 request(request,sourceBitmaps){
  if(this.closed)return Promise.reject(Error('Native preparation closed'))
  const sourceSnapshot=!!request&&sourceSnapshotRequests.has(request)
  if(sourceSnapshot)sourceSnapshotRequests.delete(request)
  const codecReset=this.codecOnly&&request?.method==='reset'&&Array.isArray(request.args)&&request.args.length===0
  if(!request||(request.lane!=='canvas'&&request.lane!=='interaction')||(!methods.has(request.method)&&!sourceSnapshot&&!codecReset)||!Array.isArray(request.args)||request.args.length>3)
   return Promise.reject(Error('Invalid native preparation request'))
  if(this.pending.size>=32||this.sequence>=0xffffffff)return Promise.reject(Error('Native preparation queue or sequence limit exceeded'))
  if(request.cancellationId!==undefined){
   let duplicate=false
   for(const p of this.pending.values()){if(p.cancellationId===request.cancellationId){duplicate=true;break}}
   if((request.method!=='compile_gpu_packet'&&request.method!=='render_cpu_frame')||!Number.isSafeInteger(request.cancellationId)||request.cancellationId<=0||duplicate)
    return Promise.reject(Error('Invalid preparation cancellation owner'))
  }
  const id=this.sequence+1
  // A string root has no compactable fields. Avoid cloning a payload that
  // cannot fit even with no envelope, preserving normal codec error replies.
  let stringBytes=0
  if(request.method==='serialize'&&request.args.length===1&&typeof request.args[0]==='string'){
   try{stringBytes=jsonStringBytes(request.args[0],DOCUMENT_BYTE_LIMIT)}
   catch(error){this.sequence=id;return Promise.resolve({id,error:error.message})}
  }
  const input=request.diagnostics
  const diagnostic=this.diagnostics.enabled&&input&&Number.isSafeInteger(input.originChannelId)&&input.originChannelId>=0&&input.originChannelId<=0xffffffffffff&&Number.isSafeInteger(input.requestId)&&input.requestId>=0&&Number.isSafeInteger(input.preparationId)&&input.preparationId>0
   ?{originChannelId:input.originChannelId,requestId:input.requestId,preparationId:input.preparationId}:undefined
  const message={id,lane:request.lane,method:request.method,args:request.args,...(sourceBitmaps?{sourceBitmaps}:{}),...(diagnostic?{diagnostics:true}:{})}
  let release
  try{
   // Count the complete posted envelope, including ID and diagnostic flag,
   // before serializing or cloning, across every preparation/codec session.
   const bytes=stringBytes>0
    ?assertDocumentSerialization({...message,args:[null]},DOCUMENT_TRANSFER_BYTES-stringBytes+4)-4+stringBytes
    :assertDocumentSerialization(message,DOCUMENT_TRANSFER_BYTES)
   release=this.admission.reserve(bytes)
  }catch(error){return Promise.reject(error)}
  this.reservations.add(release)
  this.sequence=id
  return new Promise((resolve,reject)=>{
   const pending={...preparationCallbacks(this,message,sourceSnapshot,resolve),reject,diagnostic,release,
    method:message.method,cancellationId:request.cancellationId}
   this.pending.set(id,pending)
   if(diagnostic)this.diagnostics.record('preparation',{...diagnostic,phase:5,backendCode:2,boundaryCode:8})
   try{this.worker.postMessage(message)}
   catch(error){this.pending.delete(id);clearTimeout(pending.timer);this.release(release);reject(error)}
  })
 }
 cancel(cancellationId){
  if(!Number.isSafeInteger(cancellationId)||cancellationId<=0)throw Error('Invalid preparation cancellation')
  if(this.closed)return
  for(const [id,pending]of this.pending)if((pending.method==='compile_gpu_packet'||pending.method==='render_cpu_frame')&&pending.cancellationId===cancellationId){
   this.worker.postMessage({cancel:id});break
  }
 }
 release(release){release();this.reservations.delete(release)}
 releaseAll(){for(const release of this.reservations)release();this.reservations.clear()}
 close(error=Error('Native preparation closed')){
  if(this.closed)return this.done;this.closed=true
  for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(error)}this.pending.clear()
  this.diagnostics.flush();this.diagnostics.close()
  // A worker that accepted stop but never exits must not hold a prepared
  // device forever. Terminate after a bounded grace period.
  const stopWorker=()=>void Promise.resolve().then(()=>this.worker.terminate()).catch(()=>{})
  const forceTerminate=setTimeout(stopWorker,3000)
  forceTerminate.unref?.()
  void this.done.finally(()=>clearTimeout(forceTerminate))
  try{this.worker.postMessage({stop:true})}catch{clearTimeout(forceTerminate);stopWorker()}
  return this.done
 }
}
function isTransferableArrayBuffer(buffer) {
  return (typeof SharedArrayBuffer === 'undefined' || !(buffer instanceof SharedArrayBuffer)) && buffer instanceof ArrayBuffer
}

/** An exact view can move, including an exact Node Buffer. A shorter view stays
 * put: transferring it would detach bytes the sender still owns. */
export function poseReplyTransfers(reply) {
  const value = reply?.value
  if (!ArrayBuffer.isView(value)) return []
  const buffer = value.buffer
  if (!isTransferableArrayBuffer(buffer) || value.byteOffset !== 0 || value.byteLength !== buffer.byteLength) return []
  return [buffer]
}

/** Exact-buffer transport plan. A pool-exposed subview is copied once so the
 * owned pool can stay with its sender; an exact view moves its own buffer. */
export function poseReplyPlan(reply) {
  const value = reply?.value
  if (!ArrayBuffer.isView(value)) return { reply, transfers: [] }
  const buffer = value.buffer
  if (!isTransferableArrayBuffer(buffer)) return { reply, transfers: [] }
  if (value.byteOffset === 0 && value.byteLength === buffer.byteLength) return { reply, transfers: [buffer] }
  // Structured cloning a subview also clones its backing store. Keep the
  // owned pool in place and send an exact copy of the exposed bytes.
  const copy = new Uint8Array(buffer, value.byteOffset, value.byteLength).slice()
  const moved = value instanceof DataView
    ? new DataView(copy.buffer)
    : typeof Buffer !== 'undefined' && Buffer.isBuffer(value)
      ? copy
      : new value.constructor(copy.buffer)
  return { reply: { ...reply, value: moved }, transfers: [copy.buffer] }
}
/** MessagePortMain serializes the message before rejecting an ArrayBuffer
 * transfer list. Probe with one byte so a pose packet is never that discarded
 * copy. A port that cannot move buffers clones once; the source is then released. */
function portMovesArrayBuffers(port, readyMessage = { terminalReady: true }) {
  const probe = new Uint8Array(1)
  try {
    port.postMessage(readyMessage, [probe.buffer])
    return probe.byteLength === 0
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    port.postMessage(readyMessage)
    return false
  }
}
function releasePoseBuffers(transfers) {
  if (!transfers.length) return
  // Prefer ES2024 ArrayBuffer.prototype.transfer(0) to detach backing storage
  // synchronously in-process without spawning/closing a MessageChannel per frame.
  let fallback
  for (let i = 0; i < transfers.length; i++) {
    const buffer = transfers[i]
    if (typeof buffer?.transfer === 'function') {
      try { buffer.transfer(0); continue } catch { /* fall through to channel sink */ }
    }
    (fallback ??= []).push(buffer)
  }
  if (!fallback) return
  const sink = new MessageChannel()
  try { sink.port1.postMessage(null, fallback) }
  catch { /* The peer already holds its clone. Keeping the source is safer than retiring the session. */ }
  finally { sink.port1.close(); sink.port2.close() }
}
/** The renderer owns its existing preparation process. Only real pose mutations
 * and packets cross this port, in the same physical queue as ordinary calls. */
export function bindPosePreparationPort(port,worker,current,retire){
 let active=0,last=0,closed=false
 let movesBuffers=false
 const fatal=error=>{
  reportPreparationHostError('preparation-fatal')
  if(!closed&&current())port.postMessage({fatal:sanitizePreparationError(error,'Terminal preparation session failed')})
  closed=true;retire();port.close()
 }
 const unwrap=port instanceof ThreadMessagePort?message=>message:event=>event?.data
 port.on('message',async event=>{
  const data=unwrap(event)
  if(closed)return
  if(!current()||worker.closed){fatal('Terminal preparation session closed');return}
  if(data?.cancel!==undefined){if(active&&data.cancel===active)worker.cancel(active);return}
  const {id,lane,method,args,cancellable,diagnostics}=data??{}
  if(active||!Number.isSafeInteger(id)||id<=last||lane!=='interaction'||
     !POSE_PORT_METHODS.has(method)||
     !Array.isArray(args)||typeof args[0]!=='string'||
     (args.length!==1&&!(method==='compile_gpu_packet'&&args.length===2&&args[1]===2))){
   port.postMessage({id,error:'Invalid terminal preparation request'});return
  }
  active=last=id
  try{
   if(diagnostics)port.postMessage({id,progress:{backendCode:2,boundaryCode:1}})
   const reply=await worker.request({lane,method,args,
    ...(diagnostics?{diagnostics:{...diagnostics,preparationId:id}}:{}),
    ...(method==='compile_gpu_packet'&&cancellable?{cancellationId:id}:{})})
   if(!closed&&current()){
    const plan=poseReplyPlan(reply)
    const message={...plan.reply,id}
    if(plan.transfers.length&&movesBuffers)port.postMessage(message,plan.transfers)
    else{port.postMessage(message);releasePoseBuffers(plan.transfers)}
   }
  }catch(error){if(!closed&&current())fatal(error)}finally{active=0}
 })
 port.on('close',()=>{closed=true;if(active&&current())retire()})
 port.start();movesBuffers=portMovesArrayBuffers(port)
}

// The host checks the V1 wire shape. The owning kernel independently
// compares the complete receipt with the currently acknowledged canvas.
const receiptKeys = ['protocol', 'sessionGeneration', 'canvasOwner', 'lane',
 'documentIncarnation', 'synchronizedRevision', 'resourceEpoch', 'nonce']
function validCanvasReceipt(receipt) {
 if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) ||
     Object.keys(receipt).length !== receiptKeys.length || !receiptKeys.every(key => Object.hasOwn(receipt, key))) return false
 if (receipt.protocol !== 1 || receipt.lane !== 'canvas' || receipt.sessionGeneration !== receipt.canvasOwner ||
     typeof receipt.canvasOwner !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(receipt.canvasOwner)) return false
 for (const field of ['documentIncarnation', 'synchronizedRevision', 'resourceEpoch', 'nonce']) {
  const serial = receipt[field]
  if (typeof serial !== 'string' || !/^[1-9][0-9]{0,19}$/.test(serial) ||
      (serial.length === 20 && serial > '18446744073709551615')) return false
 }
 return true
}

/** Direct worker-to-host port strictly for authoritative canvas document patches
 * (`apply_document_patch_with_damage`), sharing the same physical queue as
 * ordinary calls without stalling behind main-thread UI rendering. */
function validCanvasPatchOptions(value) {
 if (!value || typeof value !== 'object' || Array.isArray(value)) return false
 for (const key of Object.keys(value)) {
  if (!CANVAS_PATCH_OPTION_KEYS.has(key)) return false
 }
 if (!Object.keys(value).length) return false
 if (Object.hasOwn(value, 'expectedBaseReceipt') && !validCanvasReceipt(value.expectedBaseReceipt)) return false
 // Match design-kernel preparation.rs. Rotation and analytic damage are
 // mutually exclusive, and the rotation flag is omitted when disabled.
 if (Object.hasOwn(value, 'bitmapRotation') && value.bitmapRotation !== true) return false
 if (Object.hasOwn(value, 'analyticDisplayDamage')) {
  const scale = value.analyticDisplayDamage
  if (value.bitmapRotation || !Number.isFinite(scale) || scale < 0.5 || scale > 64) return false
 }
 return true
}
export function bindCanvasPatchPort(port,worker,current,retire){
 let active=0,last=0,closed=false
 const fatal=error=>{
  reportPreparationHostError('preparation-fatal')
  if(!closed&&current())port.postMessage({fatal:sanitizePreparationError(error,'Canvas patch preparation session failed')})
  closed=true;retire();port.close()
 }
 const unwrap=port instanceof ThreadMessagePort?message=>message:event=>event?.data
 port.on('message',async event=>{
  const data=unwrap(event)
  if(closed)return
  if(!current()||worker.closed){fatal('Canvas patch preparation session closed');return}
  const {id,lane,method,args,diagnostics}=data??{}
  if(active||!Number.isSafeInteger(id)||id<=last||lane!=='canvas'||
     method!=='apply_document_patch_with_damage'||!Array.isArray(args)||
     args.length<1||args.length>2||typeof args[0]!=='string'||
     (args.length===2&&!validCanvasPatchOptions(args[1]))){
   port.postMessage({id,error:'Invalid canvas patch preparation request'});return
  }
  active=last=id
  try{
   if(diagnostics)port.postMessage({id,progress:{backendCode:2,boundaryCode:1}})
   const reply=await worker.request({lane,method,args,
    ...(diagnostics?{diagnostics:{...diagnostics,preparationId:id}}:{})})
   if(!closed&&current())port.postMessage({...reply,id})
  }catch(error){if(!closed&&current())fatal(error)}finally{active=0}
 })
 port.on('close',()=>{closed=true;if(active&&current())retire()})
 port.start();port.postMessage({canvasPatchReady:true})
}

export function bindCanvasCompilePort(port,worker,current,retire){
 let active=0,last=0,closed=false
 let movesBuffers=false
 const fatal=error=>{
  reportPreparationHostError('preparation-fatal')
  if(!closed&&current())port.postMessage({fatal:sanitizePreparationError(error,'Canvas compile preparation session failed')})
  closed=true;retire();port.close()
 }
 const unwrap=port instanceof ThreadMessagePort?message=>message:event=>event?.data
 port.on('message',async event=>{
  const data=unwrap(event)
  if(closed)return
  if(!current()||worker.closed){fatal('Canvas compile preparation session closed');return}
  if(data?.cancel!==undefined){if(active&&data.cancel===active)worker.cancel(active);return}
  const {id,lane,method,args,cancellable,diagnostics}=data??{}
  if(active||!Number.isSafeInteger(id)||id<=last||lane!=='canvas'||
     method!=='compile_gpu_packet'||!Array.isArray(args)||typeof args[0]!=='string'||
     (args.length!==1&&!(args.length===2&&(args[1]===2||args[1]===3)))){
   port.postMessage({id,error:'Invalid canvas compile preparation request'});return
  }
  active=last=id
  try{
   if(diagnostics)port.postMessage({id,progress:{backendCode:2,boundaryCode:1}})
   const reply=await worker.request({lane,method,args,
    ...(diagnostics?{diagnostics:{...diagnostics,preparationId:id}}:{}),
    ...(cancellable?{cancellationId:id}:{})})
   if(!closed&&current()){
    const plan=poseReplyPlan(reply)
    const message={...plan.reply,id}
    if(plan.transfers.length&&movesBuffers)port.postMessage(message,plan.transfers)
    else{port.postMessage(message);releasePoseBuffers(plan.transfers)}
   }
  }catch(error){if(!closed&&current())fatal(error)}finally{active=0}
 })
 port.on('close',()=>{closed=true;if(active&&current())retire()})
 port.start();movesBuffers=portMovesArrayBuffers(port,{canvasCompileReady:true})
}

export const MAX_PREPARATION_SESSIONS = 12

export function registerNativePreparation(ipcMain,{resourcesRoot,assertSender,resolveSourceSnapshot,sourceBitmaps,utilityProcess,isPackaged,transferBudget,onDiagnostic,maxSessions=MAX_PREPARATION_SESSIONS}){
 const admission=transferBudget?new PreparationAdmission(MAX_LANE_BYTES,transferBudget):sharedAdmission
 const utilityFork=utilityProcess?.fork?(modulePath,args,options)=>utilityProcess.fork(modulePath,args,options):null
 const sessionLimit=Number.isSafeInteger(maxSessions)&&maxSessions>=1?maxSessions:MAX_PREPARATION_SESSIONS
 const sessions=new Map(),owners=new Set(),retiring=new Set(),codecs=new Map()
 const close=worker=>{const done=worker.close();retiring.add(done);void done.finally(()=>retiring.delete(done));return done}
 const retireSession=s=>{s.terminal?.close();s.canvasPatch?.close();s.canvasCompile?.close();return close(s.worker)}
 const retire=owner=>{for(const [id,s] of sessions)if(s.owner===owner){retireSession(s);sessions.delete(id)}const codec=codecs.get(owner);if(codec){codecs.delete(owner);close(codec)}}
 const observeOwner=event=>{
  const owner=event.sender.id
  if(!owners.has(owner)){
   owners.add(owner)
   event.sender.once('destroyed',()=>{owners.delete(owner);retire(owner)})
   event.sender.on('did-start-navigation',(_event,_url,_inPlace,isMainFrame)=>{if(isMainFrame)retire(owner)})
  }
  return owner
 }
 // Awaiting the worker here retains the handler's full input through the reply.
 const codecValue=reply=>{
  if(reply.error)throw Error(reply.error)
  return reply.value
 }
 for(const [name,method] of [['encode','serialize'],['encode-incremental','serialize_delta'],['decode','parse'],['reset','reset']])ipcMain.handle(`native-document:${name}`,async(event,value)=>{
  assertSender(event)
  const owner=observeOwner(event)
  if(method==='reset'){
   const existing=codecs.get(owner)
   if(!existing||existing.closed)return true
   return existing.request({lane:'canvas',method:'reset',args:[]}).then(codecValue)
  }
  let codec=codecs.get(owner)
  if(!codec||codec.closed){codec=new NativePreparation(undefined,undefined,true,admission,null,{isPackaged});codecs.set(owner,codec)}
  return codec.request({lane:'canvas',method,args:[value]}).then(codecValue)
 })
 ipcMain.handle('native-preparation:open',event=>{
  assertSender(event)
  if(sessions.size>=sessionLimit)throw Error('Native preparation session limit exceeded')
  const id=randomUUID(),worker=new NativePreparation(path.join(resourcesRoot,'bin',`design-prepare${process.platform==='win32'?'.exe':''}`),path.join(resourcesRoot,'fonts','NotoSansSC.ttf'),false,admission,utilityFork,{isPackaged,onDiagnostic})
  const owner=observeOwner(event)
  sessions.set(id,{owner,worker})
  return id
 })
 const session=(event,id)=>{assertSender(event);const s=sessions.get(id);if(!s||s.owner!==event.sender.id)throw Error('Unknown native preparation session');return s}
 ipcMain.on?.('native-preparation:terminal-port',(event,id)=>{
  let owned
  try { owned=session(event,id) } catch { for(const port of event.ports)port.close();return }
  if(event.ports.length!==1||owned.terminal){for(const port of event.ports)port.close();return}
  owned.terminal=event.ports[0]
  bindPosePreparationPort(owned.terminal,owned.worker,()=>sessions.get(id)===owned,()=>{
   if(sessions.get(id)===owned){sessions.delete(id);void retireSession(owned)}
  })
 })
 ipcMain.on?.('native-preparation:canvas-patch-port',(event,id)=>{
  let owned
  try { owned=session(event,id) } catch { for(const port of event.ports)port.close();return }
  if(event.ports.length!==1||owned.canvasPatch){for(const port of event.ports)port.close();return}
  owned.canvasPatch=event.ports[0]
  bindCanvasPatchPort(owned.canvasPatch,owned.worker,()=>sessions.get(id)===owned,()=>{
   if(sessions.get(id)===owned){sessions.delete(id);void retireSession(owned)}
  })
 })
 ipcMain.on?.('native-preparation:canvas-compile-port',(event,id)=>{
  let owned
  try { owned=session(event,id) } catch { for(const port of event.ports)port.close();return }
  if(event.ports.length!==1||owned.canvasCompile){for(const port of event.ports)port.close();return}
  owned.canvasCompile=event.ports[0]
  bindCanvasCompilePort(owned.canvasCompile,owned.worker,()=>sessions.get(id)===owned,()=>{
   if(sessions.get(id)===owned){sessions.delete(id);void retireSession(owned)}
  })
 })
 ipcMain.handle('native-preparation:cancel',(event,id,cancellationId)=>session(event,id).worker.cancel(cancellationId))
 ipcMain.handle('native-preparation:request',async(event,id,request)=>{
  const owned=session(event,id)
  if(request?.method==='load_source_snapshot'){
   if(!resolveSourceSnapshot||request.lane!=='canvas'||!Array.isArray(request.args)||request.args.length!==1||typeof request.args[0]!=='string'||request.cancellationId!==undefined)
    throw Error('Invalid source canvas capability request')
   const grant=resolveSourceSnapshot(request.args[0],event.sender.id)
   const reply=await owned.worker.loadSourceSnapshot(grant.descriptor)
   grant.assertCurrent()
   return reply
  }
  // The renderer cannot supply a filesystem grant. Bind it only for a CPU
  // render in the original window and discard a reply if its source closed.
  const grant=cpuRenderMethods.has(request?.method)?sourceBitmaps?.(event.sender.id):undefined
  // Only a bitmap grant needs a second ownership check after rendering.
  const result=owned.worker.request(request,grant)
  if(!grant)return result
  const reply=await result
  if(sourceBitmaps?.(event.sender.id)?.owner!==grant.owner)throw Error('Sketch source changed during export')
  return reply
 })
 ipcMain.handle('native-preparation:close',(event,id)=>{const s=session(event,id);sessions.delete(id);return retireSession(s)})
 return ()=>{for(const s of sessions.values())retireSession(s);for(const codec of codecs.values())close(codec);sessions.clear();codecs.clear();return Promise.all([...retiring])}
}
