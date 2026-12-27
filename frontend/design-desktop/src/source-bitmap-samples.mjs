// Runs on a dedicated worker. Bounds are checked again here before reading
// any file. The Electron main process never loops over the sampled pixels.
import {openSync,closeSync,readSync,fstatSync} from 'node:fs'
import {parentPort} from 'node:worker_threads'
class InvalidSample extends Error {}
const SPAN_BYTES=64*1024*1024
const validImageDims=(iw,ih)=>Number.isSafeInteger(iw)&&Number.isSafeInteger(ih)&&iw>0&&ih>0&&Number.isSafeInteger(iw*ih*4)
// One reusable scanline window for the sequential row reads below. A request
// reads at most iw*4 bytes through it, so it never grows past the 1 MiB row
// bound and the transferred reply buffer is always a separate exact allocation.
let rowScratch=Buffer.alloc(0)
function scratchRow(bytes){
 // allocUnsafeSlow guarantees byteOffset === 0 (4-byte aligned for Uint32Array views).
 if(bytes>1024*1024)return Buffer.allocUnsafeSlow(bytes)
 if(rowScratch.length<bytes)rowScratch=Buffer.allocUnsafeSlow(bytes)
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
 if(src.length!==16)throw new InvalidSample('Invalid sample indices')
 const x=src.readUInt32LE(0),y=src.readUInt32LE(4),w=src.readUInt32LE(8),h=src.readUInt32LE(12)
 if(!w||!h||!validImageDims(iw,ih)||x>iw||y>ih||w>iw-x||h>ih-y||!Number.isSafeInteger(w*h*4)||w*h*4>SPAN_BYTES)throw new InvalidSample('Invalid sample extent')
 // Exact unpooled allocation: readExact overwrites every byte or throws.
 const totalBytes=w*h*4
 const data=new Uint8Array(Buffer.allocUnsafeSlow(totalBytes).buffer,0,totalBytes)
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
 if(src.length<16||src.length%4||src.length>65544)throw new InvalidSample('Invalid sample indices')
 const w=src.readUInt32LE(0),h=src.readUInt32LE(4)
 if(!w||!h||!validImageDims(iw,ih)||w*h>524288||src.length!==(2+(pairs?2*w*h:w+h))*4||iw*4>1024*1024)throw new InvalidSample('Invalid sample extent')
 const read=(i,max)=>{const v=src.readUInt32LE(8+i*4);if(v>=max)throw new InvalidSample('Invalid source coordinate');return v}
 const fd=openSync(file,'r')
 try{
  if(fstatSync(fd).size!==iw*ih*4)throw Error('Incomplete source image')
  const readAt=(row,at)=>{let used=0;while(used<row.length){const count=readSync(fd,row,used,row.length-used,at+used);if(!count)throw Error('Truncated source row');used+=count}}
  const totalBytes=w*h*(pairs?16:4)
  const data=new Uint8Array(Buffer.allocUnsafeSlow(totalBytes).buffer,0,totalBytes),out=new Uint32Array(data.buffer)
  if(pairs){
   const jobs=new Map()
   for(let i=0;i<w*h;i++){
    const x=read(2*i,iw),y=read(2*i+1,ih),dst=((i/w)|0)*4*w+2*(i%w)
    for(let dy=0;dy<2;dy++){
     const sy=y+dy<ih?y+dy:ih-1
     let a=jobs.get(sy)
     if(!a){a=[];jobs.set(sy,a)}
     a.push(x,dst+dy*2*w)
    }
   }
   const row=scratchRow(iw*4)
   const row32=new Uint32Array(row.buffer,row.byteOffset,iw)
   const maxX=iw-1
   for(const [y,a] of jobs){
    readAt(row,y*row.length)
    for(let j=0;j<a.length;j+=2){
     const x=a[j],d=a[j+1]
     out[d]=row32[x];out[d+1]=row32[x<maxX?x+1:maxX]
    }
   }
  }else{
   const xs=new Uint32Array(w),ys=new Uint32Array(h)
   let min=iw,max=0
   for(let i=0;i<w;i++){const v=read(i,iw);xs[i]=v;if(v<min)min=v;if(v>max)max=v}
   for(let i=0;i<h;i++)ys[i]=read(i+w,ih)
   const spanCols=max-min+1,row=scratchRow(spanCols*4)
   const row32=new Uint32Array(row.buffer,row.byteOffset,spanCols)
   let last=-1
   for(let y=0;y<h;y++){
    const sy=ys[y]
    if(last!==sy){readAt(row,(sy*iw+min)*4);last=sy}
    const rowOut=y*w
    for(let x=0;x<w;x++)out[rowOut+x]=row32[xs[x]-min]
   }
  }
  return data
 }finally{closeSync(fd)}
}
parentPort?.on('message',({id,file,iw,ih,body,pairs,span})=>{
 try{const bytes=readBitmapSamples(file,iw,ih,body,pairs,span===true);parentPort.postMessage({id,buffer:bytes.buffer},[bytes.buffer])}
 catch(error){parentPort.postMessage({id,error:error instanceof InvalidSample?'invalid':'unavailable'})}
})
