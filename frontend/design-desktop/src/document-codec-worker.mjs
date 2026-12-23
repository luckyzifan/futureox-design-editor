// Local document transport codec. The protocol exposes no filesystem or network operations.
import { parentPort } from 'node:worker_threads'
import { deflateSync } from 'node:zlib'
import { DOCUMENT_BYTE_LIMIT as LIMIT, assertDocumentSerialization } from './document-capacity.mjs'
import { serializeDocumentJson } from './document-compact-json.mjs'
import { ResidentDocumentCodec } from './resident-document-codec.mjs'
const resident = new ResidentDocumentCodec()
const COMPRESS_REPLY_CHARS = 1024 * 1024
const toTransferableUint8Array = buffer =>
 buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength
  ? new Uint8Array(buffer.buffer)
  : new Uint8Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength))
parentPort.on('message',message=>{
 if(message.stop){parentPort.close();return}
 try{
  if(message.method==='reset'){
   if(message.args.length!==0)throw Error('Invalid document codec request')
   resident.reset()
   parentPort.postMessage({id:message.id,reply:{id:message.id,value:true}})
   return
  }
  if(message.args.length!==1)throw Error('Invalid document codec request')
  let value
  if(message.method==='serialize'){
   value=serializeDocumentJson(message.args[0], assertDocumentSerialization)
   if(typeof value!=='string'||Buffer.byteLength(value,'utf8')>LIMIT)throw Error('Document exceeds the available working-memory allowance')
  }else if(message.method==='serialize_delta'){
   const encoded=resident.encode(message.args[0],{compressThresholdBytes:COMPRESS_REPLY_CHARS})
   const {owner,sequence}=encoded
   if(encoded.utf8){
    // Keep large round trips compact without allocating a multi-megabyte V8
    // ConsString tree before zlib compression.
    const compressed=deflateSync(encoded.utf8,{level:1})
    if(compressed.byteLength<=encoded.utf8.byteLength/2){
     const documentDeflate=toTransferableUint8Array(compressed)
     parentPort.postMessage({id:message.id,reply:{id:message.id,value:{owner,sequence,documentDeflate}}},[documentDeflate.buffer])
     return
    }
    value={owner,sequence,json:encoded.utf8.toString('utf8')}
   }else if(encoded.json.length>=COMPRESS_REPLY_CHARS){
    const compressed=deflateSync(encoded.json,{level:1})
    if(compressed.byteLength<=encoded.json.length/2){
     const documentDeflate=toTransferableUint8Array(compressed)
     parentPort.postMessage({id:message.id,reply:{id:message.id,value:{owner,sequence,documentDeflate}}},[documentDeflate.buffer])
     return
    }
    value=encoded
   }else{
    value=encoded
   }
  }else if(message.method==='parse'){
   const text=message.args[0]
   if(typeof text!=='string'||Buffer.byteLength(text)>LIMIT)throw Error('Invalid document JSON size')
   value=JSON.parse(text)
  }else throw Error('Unsupported document codec method')
  parentPort.postMessage({id:message.id,reply:{id:message.id,value}})
 }catch(error){parentPort.postMessage({id:message.id,reply:{id:message.id,error:String(error.message).slice(0,4096)}})}
})
