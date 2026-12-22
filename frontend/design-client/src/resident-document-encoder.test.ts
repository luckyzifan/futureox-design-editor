import { serializeDocumentJson, parseDocumentJson } from './document-compact-json'
import { expect,test,vi } from 'vitest'
import { deflateSync, inflateSync } from 'node:zlib'
import { ResidentDocumentEncoder, hasMaterializedDocumentJson, sameDocumentText, type CodecDelta } from './resident-document-encoder'
import { blank,node } from './model'
import * as compact from './document-compact-json'
import { applyDocumentPatch } from './document-patch'
// @ts-expect-error The actual desktop codec is an ESM host module.
import { ResidentDocumentCodec } from '../../design-desktop/src/resident-document-codec.mjs'

test('immutable snapshots use changed values and remain exact through undo and worker retirement',async()=>{
 let codec=new ResidentDocumentCodec(2**20);const sent:CodecDelta[]=[]
 const encoder=new ResidentDocumentEncoder(async request=>{sent.push(request);return codec.encode(request)})
 const before=blank(),shape=node('rectangle',0,0,20,30);before.nodes[shape.id]=shape;before.pages[0].children=[shape.id]
 before.fonts=[{id:'font',data:'x'.repeat(100000)}] as any
 const changed=applyDocumentPatch(before,{nodes:{[shape.id]:{...shape,width:80}},fields:{}})
 expect(await encoder.encode(before)).toBe(serializeDocumentJson(before))
 expect(await encoder.encode(changed)).toBe(serializeDocumentJson(changed))
 expect(parseDocumentJson(await encoder.encode(changed))).toStrictEqual(changed)
 expect(JSON.stringify(sent[1]).length).toBeLessThan(3000)
 expect(sent[1].fields).toEqual([])
 expect(await encoder.encode(before)).toBe(serializeDocumentJson(before))
 codec=new ResidentDocumentCodec(2**20)
 expect(await encoder.encode(changed)).toBe(serializeDocumentJson(changed))
 expect(sent.at(-1)?.install).toBe(true)
})
test('queued edits own their snapshots and bad receipts cannot advance the base',async()=>{
 const codec=new ResidentDocumentCodec(2**20),a=blank(),b={...a,name:'next'},sent:CodecDelta[]=[]
 let resolve!:()=>void;const gate=new Promise<void>(done=>{resolve=done})
 const encoder=new ResidentDocumentEncoder(async request=>{sent.push(request);if(sent.length===1)await gate;return codec.encode(request)})
 const first=encoder.encode(a),second=encoder.encode(b);await Promise.resolve();expect(sent).toHaveLength(1);resolve()
 expect(await first).toBe(JSON.stringify(a));expect(await second).toBe(JSON.stringify(b));expect(sent[1].base).toBe(sent[0].sequence)
 const invalid=new ResidentDocumentEncoder(async request=>({...codec.encode({...request,install:true,base:0}),sequence:99}))
 await expect(invalid.encode(a)).rejects.toThrow('receipt')
})
test('certified import bytes seed the first changed save without cloning cold nodes',async()=>{
 let codec=new ResidentDocumentCodec(2**20);const sent:CodecDelta[]=[]
 const before=blank(),shape=node('rectangle',0,0,20,30),cold=node('rectangle',40,0,20,30)
 before.nodes[shape.id]=shape;before.nodes[cold.id]=cold;before.pages[0].children=[shape.id,cold.id]
 const json=serializeDocumentJson(before),encoder=new ResidentDocumentEncoder(async request=>{sent.push(request);return codec.encode(request)},{document:before,json})
 expect(await encoder.encode(before)).toBe(json);expect(sent).toHaveLength(0)
 const changed=applyDocumentPatch(before,{nodes:{[shape.id]:{...shape,opacity:.75}},fields:{}})
 expect(await encoder.encode(changed)).toBe(serializeDocumentJson(changed))
 expect(sent[0].installJson).toBe(json);expect(sent[0].nodes.map(([id])=>id)).toEqual([shape.id]);expect(sent[0].fields).toEqual([])
 expect(await encoder.encode(before)).toBe(json);expect(sent[1].installJson).toBeUndefined()
 codec=new ResidentDocumentCodec(2**20)
 expect(await encoder.encode(changed)).toBe(serializeDocumentJson(changed));expect(sent.at(-1)?.install).toBe(true)
 const other={...before,id:crypto.randomUUID()};expect(await encoder.encode(other)).toBe(serializeDocumentJson(other))
})

test('keeps a compressed receipt tied to the exact JSON used for persistence', async () => {
  const codec = new ResidentDocumentCodec(2 ** 20)
  const before = { ...blank(), name: '恢复 🧪', preserved: 'A\n"\ud800' }
  const after = { ...before, name: '下一帧' }
  const encoder = new ResidentDocumentEncoder(async request => {
    const { owner, sequence, json } = codec.encode(request)
    return { owner, sequence, documentDeflate: new Uint8Array(deflateSync(json)) }
  })
  const original = await encoder.encodeText(before)
  expect(original.json).toBe(serializeDocumentJson(before))
  expect(original.chunks?.join('')).toBe(original.json)
  expect(await encoder.encode(after)).toBe(JSON.stringify(after))
  expect(inflateSync(original.documentDeflate!).toString()).toBe(original.json)
  expect(await encoder.encode(before)).toBe(serializeDocumentJson(before))
})

test('releaseRetainedText drops cached JSON and the next edit stays incremental', async () => {
  const codec = new ResidentDocumentCodec(2 ** 20)
  const sent: CodecDelta[] = []
  const encoder = new ResidentDocumentEncoder(async request => { sent.push(request); return codec.encode(request) })
  const before = blank('retained')
  await encoder.encode(before)
  expect(encoder.retainedTextBytes()).toBeGreaterThan(0)
  encoder.releaseRetainedText()
  expect(encoder.retainedTextBytes()).toBe(0)
  const changed = { ...before, name: 'next' }
  expect(await encoder.encode(changed)).toBe(serializeDocumentJson(changed))
  expect(sent.at(-1)?.install).toBe(false)
})

test('compares exact snapshot text across chunk boundaries and plain saved baselines', async () => {
  const text = '前缀'.repeat(400_000)
  const json = text + '🧪a'
  const chunked = { json, chunks: [text + '\ud83e', '\uddea', 'a'] }
  await expect(sameDocumentText(chunked, { json })).resolves.toBe(true)
  await expect(sameDocumentText(chunked, { json, chunks: [text, '🧪a'] })).resolves.toBe(true)
  await expect(sameDocumentText(chunked, { json: text + '🧪b' })).resolves.toBe(false)
})

test('retainedTextBytes reads lazy deflated receipt size without inflating JSON (#2686)', async () => {
  const codec = new ResidentDocumentCodec(2 ** 20)
  const doc = { ...blank('lazy-deflate'), name: '压缩文档'.repeat(1000) }
  let compressedBytes = 0
  const encoder = new ResidentDocumentEncoder(async request => {
    const { owner, sequence, json } = codec.encode(request)
    const deflated = new Uint8Array(deflateSync(json))
    compressedBytes = deflated.byteLength
    return { owner, sequence, documentDeflate: deflated }
  })
  const text = await encoder.encodeText(doc)
  expect(hasMaterializedDocumentJson(text)).toBe(false)
  expect(encoder.retainedTextBytes()).toBe(compressedBytes)
  // Reading memory metrics must NOT synchronously inflate the deflated buffer
  expect(hasMaterializedDocumentJson(text)).toBe(false)
})

test('large document missing-base recovery never serializes the full document in the renderer', async () => {
  let codec = new ResidentDocumentCodec(8 * 1024 * 1024)
  const doc = blank('large shared-raster document')
  const shape = node('rectangle', 10, 20, 100, 60)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  for (let i = 0; i < 2060; i++) {
    const item = node('rectangle', (i % 40) * 36, Math.floor(i / 40) * 24, 24, 16)
    doc.nodes[item.id] = item
    doc.pages[0].children.push(item.id)
  }
  const changed = applyDocumentPatch(doc, { nodes: { [shape.id]: { ...shape, opacity: 0.5 } }, fields: {} })
  const expectedFirst = serializeDocumentJson(doc)
  const expectedChanged = serializeDocumentJson(changed)
  const sent: CodecDelta[] = []
  const encoder = new ResidentDocumentEncoder(async request => {
    sent.push(request)
    return codec.encode(request)
  })
  const serialize = vi.spyOn(compact, 'serializeDocumentJson')
  expect(await encoder.encode(doc)).toBe(expectedFirst)
  expect(serialize).not.toHaveBeenCalled()
  expect(sent.at(-1)?.install).toBe(true)
  expect(sent.at(-1)?.installJson).toBeUndefined()
  expect(sent.at(-1)?.nodes).toHaveLength(Object.keys(doc.nodes).length)

  // Simulate a restarted/retired host codec that has lost its base between saves.
  codec = new ResidentDocumentCodec(8 * 1024 * 1024)
  serialize.mockClear()
  expect(await encoder.encode(changed)).toBe(expectedChanged)
  expect(serialize).not.toHaveBeenCalled()
  expect(sent.at(-2)?.install).toBe(false)
  expect(sent.at(-1)?.install).toBe(true)
  expect(sent.at(-1)?.installJson).toBeUndefined()
  expect(sent.at(-1)?.nodes).toHaveLength(Object.keys(doc.nodes).length)
  expect(sent.at(-1)?.fields.map(([key]) => key)).toContain('pages')
  expect(parseDocumentJson(await encoder.encode(changed))).toStrictEqual(changed)
  serialize.mockRestore()
})
