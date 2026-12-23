import {constants} from 'node:buffer'
import {expect,test,vi} from 'vitest'

// The packet ceiling is resolved when clipboard-core is imported. Exercise the
// production parser with a valid, smaller host capacity in this isolated test
// rather than constructing a value larger than V8 can represent on high hosts.
test('clipboard parser enforces both code-unit and UTF-8 byte ceilings',async()=>{
  vi.resetModules()
  const memoryBytes=512*1024*1024
  const GiB=1024*1024*1024
  vi.stubGlobal('window',{coreDesktop:{documentCapacity:{memoryBytes},resourceBudget:{memoryBytes,diskAvailableBytes:64*GiB,diskTotalBytes:128*GiB}}})
  try{
    const {resourceLimits}=await import('./resource-budget')
    const {MAX_PACKET_BYTES,parsePortablePacket,serializeNodePacket}=await import('./clipboard-core')
    const {blank,node}=await import('./model')
    expect(resourceLimits().memoryBytes).toBe(memoryBytes)
    expect(MAX_PACKET_BYTES).toBe(resourceLimits().maxClipboardPacketBytes)
    expect(MAX_PACKET_BYTES+1).toBeLessThan(constants.MAX_STRING_LENGTH)
    expect(MAX_PACKET_BYTES).toBe(64*1024*1024)
    const doc=blank(),layer=node('rectangle',10,20,30,40)
    doc.nodes[layer.id]=layer;doc.pages[0].children=[layer.id]
    const packet=serializeNodePacket(doc,[layer.id])
    // JSON accepts trailing whitespace. At the byte limit, a valid packet
    // still passes; immediately above it, the actual parser rejects.
    const exactly=packet+' '.repeat(MAX_PACKET_BYTES-Buffer.byteLength(packet,'utf8'))
    expect(Buffer.byteLength(exactly,'utf8')).toBe(MAX_PACKET_BYTES)
    expect(parsePortablePacket(exactly).roots).toEqual([layer.id])
    const ascii=' '.repeat(MAX_PACKET_BYTES+1)
    expect(ascii.length).toBe(MAX_PACKET_BYTES+1)
    expect(()=>parsePortablePacket(ascii)).toThrow(/Clipboard packet exceeds/)
    const unicode='中'.repeat(Math.floor(MAX_PACKET_BYTES/3)+1)
    expect(unicode.length).toBeLessThan(MAX_PACKET_BYTES)
    expect(Buffer.byteLength(unicode,'utf8')).toBeGreaterThan(MAX_PACKET_BYTES)
    expect(()=>parsePortablePacket(unicode)).toThrow(/Clipboard packet exceeds/)
  }finally{
    vi.unstubAllGlobals()
    vi.resetModules()
  }
},30000)
