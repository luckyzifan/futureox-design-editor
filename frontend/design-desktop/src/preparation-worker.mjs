// Preparation framing runs in its own host, outside the
// renderer and main event loop. The owned Rust child performs CPU preparation.
import { parentPort, workerData } from 'node:worker_threads'
import { spawn } from 'node:child_process'
import { NativePreparationFrame } from './preparation-frame.mjs'
import { createHostPoster } from './preparation-post.mjs'
import { DOCUMENT_TRANSFER_BYTES, documentChildEnvironment, assertDocumentSerialization } from './document-capacity.mjs'
import { serializeDocumentJson } from './document-compact-json.mjs'
import { encodePreparationRequest, preparationWrites, PREPARATION_LINE_BYTES } from './document-transport.mjs'
import { platformFontFallbackSpec } from './font-fallbacks.mjs'
import { killProcessTree } from './process-tree.mjs'
import { hasHostPathOrOsError } from './security.mjs'
import { createNativePanicStderrScanner } from './lifecycle-watchdog.mjs'

const NATIVE_BINARY_MISSING = 'NATIVE_BINARY_MISSING'
function safeWorkerError(error, fallback = 'Native preparation failed') {
 // Keep the stable code first and the existing transport-failure phrase so
 // renderer recovery classification stays unchanged without exposing ENOENT.
 if (error && typeof error === 'object' && error.code === NATIVE_BINARY_MISSING) return `${NATIVE_BINARY_MISSING}: Native preparation failed`
 const raw = typeof error === 'string' ? error : (error instanceof Error && error.message ? error.message : String(error ?? ''))
 const cleaned = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()
 if (!cleaned || hasHostPathOrOsError(cleaned)) return fallback
 return cleaned.slice(0, 512)
}
const utilityPort = process.parentPort
const hostPort = parentPort ?? utilityPort
if (!hostPort) throw Error('Missing preparation host port')
const post = createHostPoster(parentPort, utilityPort)
function onMessage(handler) {
 if(parentPort)parentPort.on('message',handler)
 else utilityPort.on('message',event=>handler(event.data))
}
function closePort() {
 if(parentPort)parentPort.close()
 else process.exit(0)
}
const binary=workerData?.binary??process.env.FUTUREOX_PREP_BINARY
const font=workerData?.font??process.env.FUTUREOX_PREP_FONT
if(!binary||!font)throw Error('Missing preparation resources')
const fontFallbacks=platformFontFallbackSpec()
const childEnv=documentChildEnvironment(Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(ELECTRON_|NODE_OPTIONS$|LD_PRELOAD$|DYLD_)/.test(k))))
if(fontFallbacks)childEnv.FUTUREOX_FONT_FALLBACKS=fontFallbacks
const child=spawn(binary,['--font',font],{stdio:['pipe','pipe','pipe'],shell:false,windowsHide:true,env:childEnv})
let childPanicCode
child.stderr?.on('data', createNativePanicStderrScanner(({ code }) => { childPanicCode = code }))
child.stderr?.on('error', () => {})
const NEWLINE=Buffer.from('\n')
const queue=[];let queueHead=0,active,queuedBytes=0,frame,stopped=false
const queueSize=()=>queue.length-queueHead
const onWriteError=error=>{if(error)fail(error)}
function fail(error){
 if(stopped)return;stopped=true
 post({fatal:safeWorkerError(error,'Native preparation failed')})
 if(process.platform==='win32'&&Number.isInteger(child.pid))void killProcessTree(child.pid).catch(()=>{})
 child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),2000);timer.unref()
 child.once('close',()=>{clearTimeout(timer);closePort()})
}
function progress(job,boundaryCode){
 if(!job?.diagnostics)return
 const elapsed=performance.now()-job.receivedAt
 post({id:job.id,progress:{boundaryCode,...(elapsed<=120000?{boundaryDurationMs:elapsed}:{})}})
}
function next(){
 if(stopped||active||queueHead>=queue.length)return
 // The stream or frame iterator owns the input until the write finishes.
 // Keep charging its full size while Rust prepares the reply.
 const {bytes,...job}=queue[queueHead]
 active={...job,byteLength:bytes.length}
 frame=new NativePreparationFrame({transferId:active.id})
 queue[queueHead++]=undefined
 if(queueHead===queue.length){queue.length=0;queueHead=0}
 progress(active,10)
 const writing=active
 // Ordinary single-frame requests (< 68 MiB) coalesce body + LF via cork/uncork
 // in one writev without burning two setImmediate event-loop turns per frame.
 if(bytes.length<PREPARATION_LINE_BYTES){
  child.stdin.cork?.()
  try{
   child.stdin.write(bytes,onWriteError)
   child.stdin.write(NEWLINE,onWriteError)
  }finally{child.stdin.uncork?.()}
  writing.sent=true
  if(writing.cancelled)child.stdin.write(JSON.stringify({cancel:writing.id})+'\n')
  return
 }
 const frames=preparationWrites(bytes,String(writing.id))
 const send=()=>{
  if(stopped||active!==writing)return
  const item=frames.next();if(item.done){writing.sent=true;if(writing.cancelled)child.stdin.write(JSON.stringify({cancel:writing.id})+'\n');return}
  const accepted=child.stdin.write(item.value,onWriteError)
  if(accepted)setImmediate(send);else child.stdin.once('drain',send)
 }
 send()
}
child.on('error',error=>fail(error?.code==='ENOENT'?Object.assign(new Error('Native preparation binary is missing'),{code:NATIVE_BINARY_MISSING}):error))
child.on('close',(code,signal)=>{if(!stopped){stopped=true;post({fatal:`Native preparation exited (${code??signal})`,exitCode:code,signal,...(childPanicCode?{panicCode:childPanicCode}:{})})}closePort()})
child.stdin.on('error',fail);child.stdout.on('error',fail)
child.stdout.on('data',part=>{
 try{
  if(!active)throw Error('Unexpected native preparation frame')
  if(!active.firstByte){active.firstByte=true;progress(active,11)}
  if(!frame.append(part))return
  const {reply,transfers}=frame.decode(active.id)
  post({id:active.id,reply},transfers)
  queuedBytes-=active.byteLength
  active=undefined;frame=undefined;next()
 }catch(error){fail(error)}
})
onMessage(message=>{
 if(message.cancel){
  const cancellable=method=>method==='compile_gpu_packet'||method==='render_cpu_frame'
  let queued=-1
  for(let i=queueHead;i<queue.length;i++){const j=queue[i];if(j&&j.id===message.cancel&&cancellable(j.method)){queued=i;break}}
  if(queued>=0){
   const [job]=queue.splice(queued,1)
   if(queueHead>=queue.length){queue.length=0;queueHead=0}
   queuedBytes-=job.bytes.length;post({id:job.id,reply:{id:job.id,error:'PREVIEW_CANCELLED'}})
  }
  else if(active?.id===message.cancel&&cancellable(active.method)){
   active.cancelled=true
   if(active.sent)child.stdin.write(JSON.stringify({cancel:active.id})+'\n')
  }
  return
 }
 if(message.stop){fail(Error('Native preparation closed'));return}
 try{
  if(message.method==='serialize'){
   if(stopped||message.args.length!==1)throw Error('Invalid serialization request')
   const value=serializeDocumentJson(message.args[0], assertDocumentSerialization)
   if(typeof value!=='string')throw Error('Serialized document exceeds the available working-memory allowance')
   post({id:message.id,reply:{id:message.id,value}});return
  }
  // Trace control never enters the strict Rust request or document payload.
  const {diagnostics,...request}=message
  const receivedAt=performance.now()
  progress({id:message.id,diagnostics,receivedAt},9)
  const wireBytes=assertDocumentSerialization(request,DOCUMENT_TRANSFER_BYTES)
  if(stopped||queueSize()>=32||wireBytes>DOCUMENT_TRANSFER_BYTES||queuedBytes+wireBytes>DOCUMENT_TRANSFER_BYTES+8*1024*1024)
   throw Error('Native preparation request budget exceeded')
  const bytes=encodePreparationRequest(request,wireBytes)
  if(stopped||queueSize()>=32||bytes.length>DOCUMENT_TRANSFER_BYTES||queuedBytes+bytes.length>DOCUMENT_TRANSFER_BYTES+8*1024*1024)
   throw Error('Native preparation request budget exceeded')
  queue.push({id:message.id,method:message.method,bytes,diagnostics,receivedAt});queuedBytes+=bytes.length;next()
 }catch(error){post({id:message.id,reply:{id:message.id,error:safeWorkerError(error,'Native preparation failed')}})}
})
hostPort.on('close',()=>{if(!stopped){if(process.platform==='win32'&&Number.isInteger(child.pid))void killProcessTree(child.pid).catch(()=>{});child.kill('SIGTERM')}})
