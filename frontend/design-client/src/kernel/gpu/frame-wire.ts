export const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true })

function decodeShortAsciiOrUtf8(bytes: Uint8Array, at: number, n: number): string {
  if (n === 0) return ''
  if (n <= 24) {
    let mask = 0
    for (let i = 0; i < n; i++) mask |= bytes[at + i]
    if ((mask & 0x80) === 0) {
      switch (n) {
        case 1: return String.fromCharCode(bytes[at])
        case 2: return String.fromCharCode(bytes[at], bytes[at + 1])
        case 3: return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2])
        case 4: return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3])
        case 5: return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3], bytes[at + 4])
        case 6: return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3], bytes[at + 4], bytes[at + 5])
        case 7: return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3], bytes[at + 4], bytes[at + 5], bytes[at + 6])
        case 8: return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3], bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7])
        default: {
          let out = String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3], bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7])
          let pos = at + 8
          const end = at + n
          while (pos + 8 <= end) {
            out += String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3], bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7])
            pos += 8
          }
          for (; pos < end; pos++) out += String.fromCharCode(bytes[pos])
          return out
        }
      }
    }
  }
  return utf8FatalDecoder.decode(bytes.subarray(at, at + n))
}

/** Exact metadata records emitted by Rust's serde adapter. No scene JSON parse. */
export function decodeFrameValue(bytes: Uint8Array): any {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength), strings:string[]=[]
  let at=0
  const need=(n:number)=>{if(n>bytes.length-at)throw Error('Truncated frame metadata')}
  const word=()=>{need(4);const n=view.getUint32(at,true);at+=4;return n}
  const value=():any=>{
    need(1);const tag=bytes[at++]
    if(tag===1)return null
    if(tag===2||tag===3)return tag===3
    if(tag===4){need(8);const n=view.getFloat64(at,true);at+=8;if(!Number.isFinite(n))throw Error('Invalid frame number');return n}
    if(tag===5){const i=word();if(i>=strings.length)throw Error('Invalid frame string reference');return strings[i]}
    if(tag===6){const n=word();need(n);const text=decodeShortAsciiOrUtf8(bytes,at,n);at+=n;strings.push(text);return text}
    if(tag===7){
      const result = []
      for (;;) {
        need(1)
        if (bytes[at] === 0) { at++; return result }
        // Transforms, bounds and paint records contain long number runs.
        // Keep the binary64 representation, including negative zero.
        if (bytes[at] === 4) {
          need(9)
          const n = view.getFloat64(at + 1, true)
          at += 9
          if (!Number.isFinite(n)) throw Error('Invalid frame number')
          result.push(n)
        } else result.push(value())
      }
    }
    if(tag===8){const result:Record<string,unknown>={};while(true){need(1);if(bytes[at]===0){at++;return result}
      let key
      // Repeated property names dominate large packets. Read the existing
      // string directly without recursive value dispatch or allocating a key.
      if (bytes[at] === 5) {
        at++
        const index = word()
        if (index >= strings.length) throw Error('Invalid frame string reference')
        key = strings[index]
      } else key = value()
      if(typeof key!=='string'||Object.hasOwn(result,key))throw Error('Invalid frame map key')
      const decoded=value()
      // Ordinary metadata fields need no descriptor allocation. Preserve an
      // own __proto__ data property without invoking Object.prototype's setter.
      if(key==='__proto__')Object.defineProperty(result,key,{value:decoded,enumerable:true,writable:true,configurable:true})
      else result[key]=decoded}}
    throw Error('Unknown frame metadata tag')
  }
  const result=value();if(at!==bytes.length)throw Error('Trailing frame metadata');return result
}
