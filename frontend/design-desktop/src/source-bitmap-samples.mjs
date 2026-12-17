// Runs on a dedicated worker. Bounds are checked again here before reading
// any file. The Electron main process never loops over the sampled pixels.
import {openSync,closeSync,readSync,fstatSync} from 'node:fs'
import {parentPort} from 'node:worker_threads'
const SPAN_BYTES=64*1024*1024
// One reusable scanline window for the sequential row reads below. A request
// reads at most iw*4 bytes through it, so it never grows past the 1 MiB row
// bound and the transferred reply buffer is always a separate exact allocation.
let rowScratch=Buffer.alloc(0)
function scratchRow(bytes){
 if(bytes>1024*1024)return Buffer.allocUnsafe(bytes)
 if(rowScratch.length<bytes)rowScratch=Buffer.allocUnsafe(bytes)
 return rowScratch.subarray(0,bytes)
}
function readExact(fd,target,offset,length,at){
 let used=0
 while(used<length){
  const count=readSync(fd,target,offset+used,length-used,at+used)
  if(!count)throw Error('Truncated source row')
  used+=count
 }
}
/** One axis-aligned source rectangle, each row read once. The caller scatters
 * bilinear taps. This is not retained after the reply is transferred. */
function readSpanSamples(file,iw,ih,src){
 if(src.length!==16)throw Error('Invalid sample indices')
 const x=src.readUInt32LE(0),y=src.readUInt32LE(4),w=src.readUInt32LE(8),h=src.readUInt32LE(12)
 if(!w||!h||x>iw||y>ih||w>iw-x||h>ih-y||!Number.isSafeInteger(iw*ih*4)||!Number.isSafeInteger(w*h*4)||w*h*4>SPAN_BYTES)throw Error('Invalid sample extent')
 // Exact allocation: a pooled Buffer view would transfer unrelated bytes.
 const data=new Uint8Array(w*h*4)
 const fd=openSync(file,'r')
 try{
  if(fstatSync(fd).size!==iw*ih*4)throw Error('Incomplete source image')
  const row=w*4
  for(let i=0;i<h;i++)readExact(fd,data,i*row,row,((y+i)*iw+x)*4)
  return data
 }finally{closeSync(fd)}
}
export function readBitmapSamples(file,iw,ih,body,pairs=false,span=false){
 // The message body is already an owned Uint8Array; view it instead of copying.
 const src=body instanceof Uint8Array && body.buffer instanceof ArrayBuffer
  ? Buffer.from(body.buffer,body.byteOffset,body.byteLength)
  : Buffer.from(body)
 if(span)return readSpanSamples(file,iw,ih,src)
 if(src.length<16||src.length%4||src.length>65544)throw Error('Invalid sample indices')
 const w=src.readUInt32LE(0),h=src.readUInt32LE(4)
 if(!w||!h||w*h>524288||src.length!==(2+(pairs?2*w*h:w+h))*4||!Number.isSafeInteger(iw*ih*4)||iw*4>1024*1024)throw Error('Invalid sample extent')
 const read=(i,max)=>{const v=src.readUInt32LE(8+i*4);if(v>=max)throw Error('Invalid source coordinate');return v}
 const fd=openSync(file,'r')
 try{
  if(fstatSync(fd).size!==iw*ih*4)throw Error('Incomplete source image')
  const readAt=(row,at)=>{let used=0;while(used<row.length){const count=readSync(fd,row,used,row.length-used,at+used);if(!count)throw Error('Truncated source row');used+=count}}
  const data=new Uint8Array(w*h*(pairs?16:4)),out=new Uint32Array(data.buffer)
  if(pairs){
   const jobs=new Map()
   for(let i=0;i<w*h;i++){
    const x=read(2*i,iw),y=read(2*i+1,ih),dst=Math.floor(i/w)*4*w+2*(i%w)
    for(let dy=0;dy<2;dy++){const sy=Math.min(ih-1,y+dy),a=jobs.get(sy)??[];a.push(x,dst+dy*2*w);jobs.set(sy,a)}
   }
   const row=scratchRow(iw*4)
   for(const [y,a] of jobs){readAt(row,y*row.length);for(let j=0;j<a.length;j+=2){
    out[a[j+1]]=row.readUInt32LE(a[j]*4);out[a[j+1]+1]=row.readUInt32LE(Math.min(a[j]+1,iw-1)*4)
   }}
  }else{
   const xs=Array.from({length:w},(_,i)=>read(i,iw)),ys=Array.from({length:h},(_,i)=>read(i+w,ih))
   const min=Math.min(...xs),max=Math.max(...xs),row=scratchRow((max-min+1)*4)
   let last=-1
   for(let y=0;y<h;y++){if(last!==ys[y]){readAt(row,(ys[y]*iw+min)*4);last=ys[y]}
    for(let x=0;x<w;x++)out[y*w+x]=row.readUInt32LE((xs[x]-min)*4)}
  }
  return data
 }finally{closeSync(fd)}
}
parentPort?.on('message',({id,file,iw,ih,body,pairs,span})=>{
 try{const bytes=readBitmapSamples(file,iw,ih,body,pairs,span===true);parentPort.postMessage({id,buffer:bytes.buffer},[bytes.buffer])}
 catch{parentPort.postMessage({id,error:true})}
})
