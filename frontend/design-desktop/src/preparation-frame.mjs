// Keep stdout chunks until the complete FPR1 response is validated. Only the
// small header/metadata ranges may need joining; binary bytes go directly into
// an exactly sized, transferable allocation, never a pooled Node Buffer slab.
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
  if(start>=position&&start+length<=position+part.length)return part.subarray(start-position,start-position+length)
  position+=part.length
 }
 const bytes=Buffer.allocUnsafe(length)
 copyRange(parts,start,bytes)
 return bytes
}
export const PREPARATION_METADATA_BYTES = 2 * 1024 * 1024
export const PREPARATION_BINARY_BYTES = 128 * 1024 * 1024
// Header (12) + the two field caps. The previous 130 MiB literal was 12 bytes
// short, making the per-field maxima unreachable.
export const PREPARATION_TOTAL_BYTES = 12 + PREPARATION_METADATA_BYTES + PREPARATION_BINARY_BYTES
export class NativePreparationFrame {
 constructor(){this.parts=[];this.received=0;this.expected=undefined}
 append(part){
  this.received+=part.length
  if(this.received>PREPARATION_TOTAL_BYTES)throw Error('Native preparation frame exceeds limit')
  this.parts.push(part)
  if(!this.expected&&this.received>=12){
   const header=readRange(this.parts,0,12)
   if(header[0]!==0x46||header[1]!==0x50||header[2]!==0x52||header[3]!==0x31)throw Error('Invalid native preparation protocol')
   const metadata=header.readUInt32LE(4),binary=header.readUInt32LE(8)
   if(metadata>PREPARATION_METADATA_BYTES||binary>PREPARATION_BINARY_BYTES)throw Error('Native preparation payload exceeds limit')
   this.expected={metadata,binary,total:12+metadata+binary}
  }
  if(!this.expected||this.received<this.expected.total)return false
  if(this.received!==this.expected.total)throw Error('Unexpected native preparation frame')
  return true
 }
 decode(id){
  if(!this.expected||this.received!==this.expected.total)throw Error('Unexpected native preparation frame')
  const reply=JSON.parse(readRange(this.parts,12,this.expected.metadata).toString('utf8'))
  if(!reply||typeof reply!=='object'||Array.isArray(reply))throw Error('Invalid native preparation metadata')
  if(reply.id!==id)throw Error('Native preparation sequence mismatch')
  const transfers=[]
  if(reply.encoding==null&&this.expected.binary!==0)throw Error('Missing native preparation encoding')
  if(reply.encoding!=null){
   if(reply.encoding!=='f32'&&reply.encoding!=='u8')throw Error('Unknown native preparation encoding')
   if(reply.encoding==='f32'&&this.expected.binary%4)throw Error('Misaligned native float payload')
   const binaryLen=this.expected.binary
   // Unpooled exact ArrayBuffer without zero-filling: copyRange overwrites all
   // binaryLen bytes or throws before bytes can ever escape.
   const bytes=binaryLen===0?new Uint8Array(0):new Uint8Array(Buffer.allocUnsafeSlow(binaryLen).buffer,0,binaryLen)
   copyRange(this.parts,12+this.expected.metadata,bytes)
   // Supported Electron targets are little endian; the wire remains LE.
   reply.value=reply.encoding==='f32'?new Float32Array(bytes.buffer):bytes
   transfers.push(bytes.buffer)
  }
  delete reply.encoding
  return {reply,transfers}
 }
}
