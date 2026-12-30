// Only the small header/metadata ranges may need joining. Binary bytes go
// into an exactly sized, transferable allocation, never a pooled Node slab.
function copyRange(parts,start,target){
 let position=0,written=0
 const targetLen=target.length,endAbs=start+targetLen
 for(let i=0;i<parts.length;i++){
  const part=parts[i],partLen=part.length,nextPos=position+partLen
  if(nextPos>start){
   const begin=start>position?start-position:0
   const end=endAbs<nextPos?endAbs-position:partLen
   if(begin<end){
    if(begin===0&&end===partLen)target.set(part,written)
    else target.set(part.subarray(begin,end),written)
    written+=end-begin
    if(written===targetLen)return
   }
  }
  position=nextPos
 }
 if(written!==targetLen)throw Error('Unexpected native preparation frame')
}
function readRange(parts,start,length){
 let position=0
 for(const part of parts){
  if(start>=position&&start+length<=position+part.length){
   return Buffer.from(part.buffer,part.byteOffset+(start-position),length)
  }
  position+=part.length
 }
 const bytes=Buffer.allocUnsafe(length)
 copyRange(parts,start,bytes)
 return bytes
}
const metadataDecoder = new TextDecoder('utf-8', { fatal: true })
export const PREPARATION_METADATA_BYTES = 2 * 1024 * 1024
export const PREPARATION_BINARY_BYTES = 128 * 1024 * 1024
// Header (12) + the two field caps. The previous 130 MiB literal was 12 bytes
// short, making the per-field maxima unreachable.
export const PREPARATION_TOTAL_BYTES = 12 + PREPARATION_METADATA_BYTES + PREPARATION_BINARY_BYTES
const STREAM_AFTER_BYTES = 1024 * 1024

function readReply(parts,expected,id){
 if(id===undefined)throw Error('Native preparation sequence mismatch')
 const reply=JSON.parse(metadataDecoder.decode(readRange(parts,12,expected.metadata)))
 if(!reply||typeof reply!=='object'||Array.isArray(reply))throw Error('Invalid native preparation metadata')
 if(reply.id===undefined||reply.id!==id)throw Error('Native preparation sequence mismatch')
 if(reply.encoding==null&&expected.binary!==0)throw Error('Missing native preparation encoding')
 if(reply.encoding!=null){
  if(reply.encoding!=='f32'&&reply.encoding!=='u8')throw Error('Unknown native preparation encoding')
  if(reply.encoding==='f32'&&expected.binary%4)throw Error('Misaligned native float payload')
 }
 return reply
}

export class NativePreparationFrame {
 #transferId
 #partial
 #taken=false
 // The worker has one consumer per request. Other readers keep the original
 // chunks so each decode can produce an independent transferable result.
 constructor({transferId}={}){
  this.#transferId=transferId
  this.parts=[];this.received=0;this.expected=undefined
 }
 append(part){
  if(this.#taken)throw Error('Unexpected native preparation frame')
  if(!(part instanceof Uint8Array))throw new TypeError('Expected Uint8Array native preparation chunk')
  const nextReceived=this.received+part.length
  if(nextReceived>PREPARATION_TOTAL_BYTES)throw Error('Native preparation frame exceeds limit')
  if(this.expected&&nextReceived>this.expected.total)throw Error('Unexpected native preparation frame')
  let nextExpected=this.expected
  if(!nextExpected&&nextReceived>=12){
   const header=readRange(this.parts.length?[...this.parts,part]:[part],0,12)
   if(header[0]!==0x46||header[1]!==0x50||header[2]!==0x52||header[3]!==0x31)throw Error('Invalid native preparation protocol')
   const metadata=header.readUInt32LE(4),binary=header.readUInt32LE(8)
   if(metadata>PREPARATION_METADATA_BYTES||binary>PREPARATION_BINARY_BYTES)throw Error('Native preparation payload exceeds limit')
   const total=12+metadata+binary
   if(nextReceived>total)throw Error('Unexpected native preparation frame')
   nextExpected={metadata,binary,total}
  }
  if(this.#partial){
   this.#partial.bytes.set(part,this.received-12-nextExpected.metadata)
  }else if(this.#transferId!==undefined&&nextExpected&&nextReceived<nextExpected.total&&
    nextReceived-12-nextExpected.metadata>=STREAM_AFTER_BYTES){
   // Wait for real payload bytes and verify the metadata before reserving
   // the destination. Keep it private until the exact frame has arrived.
   const parts=[...this.parts,part]
   const reply=readReply(parts,nextExpected,this.#transferId)
   const bytes=new Uint8Array(nextExpected.binary)
   const start=12+nextExpected.metadata
   copyRange(parts,start,bytes.subarray(0,nextReceived-start))
   this.#partial={reply,bytes}
   this.parts.length=0
  }else this.parts.push(part)
  this.received=nextReceived
  this.expected=nextExpected
  return Boolean(this.expected&&this.received===this.expected.total)
 }
 decode(id){
  if(this.#taken||!this.expected||this.received!==this.expected.total)throw Error('Unexpected native preparation frame')
  if(this.#transferId!==undefined&&this.#transferId!==id)throw Error('Native preparation sequence mismatch')
  const reply=this.#partial?.reply??readReply(this.parts,this.expected,id)
  const transfers=[]
  if(reply.encoding!=null){
   let bytes=this.#partial?.bytes
   if(!bytes){
    const binaryLen=this.expected.binary
    // copyRange overwrites every byte or throws before any can escape.
    bytes=binaryLen===0?new Uint8Array(0):new Uint8Array(Buffer.allocUnsafeSlow(binaryLen).buffer,0,binaryLen)
    copyRange(this.parts,12+this.expected.metadata,bytes)
   }
   // Supported Electron targets are little endian; the wire remains LE.
   reply.value=reply.encoding==='f32'?new Float32Array(bytes.buffer):bytes
   transfers.push(bytes.buffer)
  }
  delete reply.encoding
  if(this.#transferId!==undefined){
   this.#taken=true
   this.#partial=undefined
   this.parts.length=0
  }
  return {reply,transfers}
 }
}
