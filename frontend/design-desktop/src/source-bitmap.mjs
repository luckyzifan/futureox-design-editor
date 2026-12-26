import path from 'node:path'
import {open,realpath} from 'node:fs/promises'
import {Readable} from 'node:stream'
import {Worker} from 'node:worker_threads'
let service, sequence=0, idleTimer
const requests=new Map()
const SPAN_BUDGET=64*1024*1024
const IDLE_TERMINATE_MS=60_000
class SpanUnavailable extends Error {}
class InvalidSample extends Error {}
let activeSpanBytes=0
// unref only when no sample is queued. A short-lived node --test loop otherwise
// looks idle and cancels the still-pending reply. Electron can still exit once
// the queue is empty. Also auto-terminate after 60s idle so the worker thread
// does not retain heap memory indefinitely between large-document sessions.
function pinSampler(){
  clearTimeout(idleTimer); idleTimer=undefined
  if(!service)return
  if(requests.size){
    service.ref()
  }else{
    service.unref()
    idleTimer=setTimeout(()=>{idleTimer=undefined;if(!requests.size&&service)void closeSourceBitmapSampler()},IDLE_TERMINATE_MS)
    if(typeof idleTimer?.unref==='function')idleTimer.unref()
  }
}
export async function closeSourceBitmapSampler(){
  clearTimeout(idleTimer); idleTimer=undefined
  const worker=service
  service=undefined
  for(const job of requests.values())job.reject(Error('Source sampler closed'))
  requests.clear()
  activeSpanBytes=0
  if(worker){try{await worker.terminate()}catch{}}
}
function sample(file,iw,ih,body,pairs,span=false){
 if(requests.size>=8)throw new SpanUnavailable('Source sampler busy')
 let spanBytes=0
 if(span){
  if(body.length!==16)throw new InvalidSample('Invalid sample indices')
  spanBytes=body.readUInt32LE(8)*body.readUInt32LE(12)*4
  if(!Number.isSafeInteger(spanBytes)||spanBytes<=0||spanBytes>SPAN_BUDGET)
   throw new InvalidSample('Invalid sample extent')
  if(activeSpanBytes+spanBytes>SPAN_BUDGET)throw new SpanUnavailable('Source sampler span budget exceeded')
 }
 if(!service){
  const worker=new Worker(new URL('./source-bitmap-samples.mjs',import.meta.url));service=worker
  const lost=()=>{if(service!==worker)return;service=undefined;for(const job of requests.values())job.reject(Error('Source sampler stopped'));requests.clear();activeSpanBytes=0}
  worker.on('error',lost);worker.on('exit',lost)
  worker.on('message',result=>{const job=requests.get(result.id);if(!job)return;requests.delete(result.id);activeSpanBytes-=job.spanBytes;pinSampler();if(result.error)job.reject(result.error==='invalid'?new InvalidSample():new SpanUnavailable());else job.resolve(result.buffer)})
 }
 const id=++sequence
 return new Promise((resolve,reject)=>{
  requests.set(id,{resolve,reject,spanBytes})
  activeSpanBytes+=spanBytes
  pinSampler()
  try{service.postMessage({id,file,iw,ih,body,pairs,span})}
  catch(e){requests.delete(id);activeSpanBytes-=spanBytes;pinSampler();reject(e)}
 })
}
// Files may disappear between authorization and opening. Never let native
// filesystem errors (including the workspace path) escape the protocol.
export async function serveSourceBitmap(request,active,root) {
 try {
   return await readSourceBitmap(request,active,root)
 } catch(error) {
   if(error instanceof InvalidSample)return new Response(null,{status:400})
   if(error instanceof SpanUnavailable)return new Response(null,{status:503})
   if(error?.code==='ENOENT'||error?.code==='ENOTDIR')return new Response(null,{status:404})
   return new Response(null,{status:500})
 }
}
async function readSourceBitmap(request,active,root) {
 const url=new URL(request.url), match=/^\/source-image\/([a-zA-Z0-9-]{1,160})\/([a-f0-9]{64}-([1-9]\d{0,8})x([1-9]\d{0,8}))\.png$/.exec(url.pathname)
 const span=url.search==='?samples=1&span=1'
 if(!match||!active(match[1])||(url.search&&url.search!=='?samples=1'&&url.search!=='?samples=1&pairs=1'&&!span)||request.method!=='GET'&&request.method!=='POST')return new Response('Forbidden',{status:403})
 const full=path.resolve(root,'large-documents',match[1],'bitmaps',match[2]+(request.method==='GET'?'.png':'.rgba'))
 if(await realpath(full)!==await realpath(root)+full.slice(path.resolve(root).length))return new Response('Forbidden',{status:403})
 if(request.method==='POST'){
   if(!url.search.startsWith('?samples=1'))return new Response(null,{status:403})
   const reader=request.body?.getReader();if(!reader)return new Response(null,{status:400})
   let bytes=0;const chunks=[]
   for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>65544){await reader.cancel();return new Response(null,{status:413})}chunks.push(value)}
   const pixels=await sample(full,Number(match[3]),Number(match[4]),Buffer.concat(chunks,bytes),url.search.endsWith('&pairs=1'),span)
   if(!active(match[1]))return new Response(null,{status:409})
   return new Response(pixels,{headers:{'Content-Type':'application/octet-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
 }
 const file=await open(full,'r')
 if(!active(match[1])){await file.close();return new Response(null,{status:409})}
 return new Response(Readable.toWeb(file.createReadStream()),{headers:{'Content-Type':'image/png','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
}
