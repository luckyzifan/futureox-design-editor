import { expect, test, vi } from 'vitest'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { blank, node, paint, stroke } from '../../model'
import { decodeScenePacket, copyScenePacket, createCurveArenaSlot, scenePacketWitness, CompiledScenePacket } from './scene-packet'
import { FrameResources, frameResource } from './frame-resources'
import { decodeFrameValue } from './frame-wire'
import { emptyFrame, frameValue, measureWeakRefs } from './frame-wire.test-helper'
import {copyWitness} from '../compilation-witness'
import { sceneIndex, opaqueSolidRuns } from './scene-index'
import { compositorModes } from './compositor-modes'
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAD0lEQVR4AQEEAPv/AFsYgwHIAPcpj2vxAAAAAElFTkSuQmCC'

test('leased child lists preserve offscreen slots and resolve before reusing materialized nodes', () => {
  const children = ['absent', '__proto__', ...Array.from({ length: 8 }, (_, i) => 'visible' + i)]
  const names = ['root', ...children.slice(2)]
  const meta = frameValue({ version: 8, roots: ['root'], resourceScope: 'children', frameSequence: 1,
    nodeResources: names.map((name, i) => [name, i + 1]), scenePlan: 20 })
  const plan = { version: 1, nodes: names, roots: ['root'], parents: children.map(id => [id, 'root']),
    rootFor: ['root', ...children].map(id => [id, 'root']), unknownEffectSubtrees: [], imageUses: [], features: 0,
    opaqueSolidRuns: [['root', 2, 10, '#000000']] }
  type Record = [number, number, unknown]
  const nodes: Record[] = names.map((id, i) => [i + 1, 2, { node: { id, fills: [], strokes: [], children: [] },
    sourceIdentity: i + 1, ...(i === 0 ? { childList: 21 } : {}) }])
  function packet(records: Record[]) {
    const bodies = records.map(([id, kind, value]) => ({ id, kind, bytes: frameValue(value) }))
    const start = Math.ceil((meta.length + 24) / 4) * 4, length = bodies.reduce((n, r) => n + 9 + r.bytes.length, 0)
    const data = new Uint8Array(start + length), h = new DataView(data.buffer)
    ;[0x43534746, 1, meta.length, 0, 0, length].forEach((value, i) => h.setUint32(4 * i, value, true))
    data.set(meta, 24)
    let at = start
    for (const r of bodies) {
      h.setUint32(at, r.id, true); data[at + 4] = r.kind; h.setUint32(at + 5, r.bytes.length, true)
      data.set(r.bytes, at + 9); at += 9 + r.bytes.length
    }
    return data
  }
  const store = new FrameResources(), empty = store.capture()
  const first = decodeScenePacket(packet([...nodes, [20, 3, plan], [21, 5, children]]), store, empty)
  empty.release()
  const lease = store.capture()
  try {
    const warm = decodeScenePacket(packet([]), store, lease)
    expect(warm.nodes.root).toBe(first.nodes.root)
    expect(warm.nodes.root.children).toEqual(children)
    expect(Object.isFrozen(warm.nodes.root.children)).toBe(true)
    expect(opaqueSolidRuns(warm, warm.nodes.root.children)).toEqual([{ start: 2, end: 10, color: '#000000' }])
    expect(sceneIndex(warm).parents.get('__proto__')).toBe('root')
    const missing = new Map(lease.entries); missing.delete(21)
    expect(() => decodeScenePacket(packet([]), undefined, { ...lease, entries: missing })).toThrow('Missing frame resource')
    expect(() => decodeScenePacket(packet([[21, 5, [...children].reverse()]]), store, lease)).toThrow('identity changed')
    expect(() => decodeScenePacket(packet([[22, 5, ['unused']]]), store, lease)).toThrow('Unbound frame child list')
    expect(() => frameResource(30, 5, frameValue([42]))).toThrow('Invalid frame child list')
  } finally { lease.release() }
})
function fixture(){
  const doc=blank(),shape=node('ellipse',.3,-.7,43.8,27.9),image={...paint('#ffffff'),kind:'image' as const,image:png}
  shape.fills=[image,{...image,opacity:.5}];doc.nodes[shape.id]=shape;doc.pages[0].children=[shape.id]
  const engine=new VectorEngine();engine.load_document(JSON.stringify(doc))
  return {engine,shape,options:{pageId:doc.pages[0].id,width:64,height:64,view:{x:.125,y:-.375,zoom:1.137},rasterProfile:'figmaSubpixel'}}
}
test('a Windows display and exact readback sharing a frozen packet keep distinct program sets', () => {
  const f = fixture()
  f.engine.bind_frame_scene_scope('windows-mode-cache')
  try {
    const scene = decodeScenePacket(f.engine.compile_gpu_packet(JSON.stringify(f.options)))
    expect(Object.isFrozen(scene.nodes)).toBe(true)
    const display = compositorModes(scene, true)
    expect(display.has(25)).toBe(false)
    expect(compositorModes(scene).has(25)).toBe(true)
    display.add(25)
    expect(compositorModes(scene, true).has(25)).toBe(false)
    expect(compositorModes(scene).has(25)).toBe(true)
  } finally { f.engine.free() }
})
function sameScene(actual:any,expected:any){
  expect({...actual,vertices:[],curves:[]}).toEqual({...expected,vertices:[],curves:[]})
  for(const key of ['vertices','curves']) {
    const values=actual[key] as Float32Array,reference=new Float32Array(expected[key])
    expect([...new Uint32Array(values.buffer,values.byteOffset,values.length)]).toEqual([...new Uint32Array(reference.buffer)])
  }
}
test('materialized handoffs retain exact geometry and witnesses without replicating transport resource bodies',()=>{
  const f=fixture();f.engine.bind_frame_scene_scope('decoded-handoff')
  try{
    const bytes=f.engine.compile_gpu_packet(JSON.stringify(f.options)),source=decodeScenePacket(bytes)
    const h=new DataView(bytes.buffer,bytes.byteOffset),nv=h.getUint32(12,true),nc=h.getUint32(16,true)
    expect(nv+nc).toBeGreaterThan(0)
    expect(h.getUint32(20,true)).toBeGreaterThan(0)
    const a=CompiledScenePacket.from(bytes,true),b=CompiledScenePacket.from(bytes,true)
    sameScene(decodeScenePacket(a),source);sameScene(decodeScenePacket(b),source)
    if(!(a.scene.vertices instanceof Float32Array)||!(b.scene.vertices instanceof Float32Array))throw Error('Expected typed geometry')
    expect(a.scene.vertices.buffer.byteLength).toBe((nv+nc)*4)
    expect(a.scene.vertices.buffer).not.toBe(b.scene.vertices.buffer)
    expect(a.transport.scenePacketBytes).toBe(bytes.length)
    expect(copyWitness(scenePacketWitness(a))).toEqual(copyWitness(scenePacketWitness(bytes)))
    const before=new Uint8Array(b.scene.vertices.buffer).slice()
    new Uint8Array(a.scene.vertices.buffer)[0]^=1
    expect(new Uint8Array(b.scene.vertices.buffer)).toEqual(before)
    const store=new FrameResources(),lease=store.capture()
    try{expect(()=>decodeScenePacket(a,store,lease)).toThrow('resource lease')}finally{lease.release()}
  }finally{f.engine.free()}
})
test('Rust binary frame preserves the JSON oracle, numeric values, resources and exact f32 words',()=>{
  const f=fixture()
  try{const reference=JSON.parse(f.engine.compile_gpu(JSON.stringify(f.options))),packet=f.engine.compile_gpu_packet(JSON.stringify(f.options))
    expect(new DataView(packet.buffer,packet.byteOffset).getUint32(0,true)).toBe(0x43534746)
    for(const padding of [0,1,4]){const copy=new Uint8Array(packet.length+padding);copy.set(packet,padding);sameScene(decodeScenePacket(copy.subarray(padding)),reference)}
  }finally{f.engine.free()}
})
test('acknowledged frame resources remove repeated payloads and retain exact shader storage',()=>{
  const f=fixture(),store=new FrameResources();f.engine.bind_frame_scene_scope('producer-A')
  const run=()=>{const lease=store.capture();try{const bytes=f.engine.compile_gpu_packet(JSON.stringify({...f.options,frameResources:lease.acknowledgement}));return {bytes,scene:decodeScenePacket(bytes,store,lease)}}finally{lease.release()}}
  try{const first=run(),second=run()
    expect(new DataView(first.bytes.buffer).getUint32(20,true)).toBeGreaterThan(0)
    expect(new DataView(second.bytes.buffer).getUint32(20,true)).toBe(0)
    sameScene(second.scene,first.scene);expect(second.scene.nodes[f.shape.id]).toBe(first.scene.nodes[f.shape.id])
    expect(scenePacketWitness(second.bytes)).toEqual(scenePacketWitness(first.bytes))
    const retainedBytes = CompiledScenePacket.from(first.bytes, false).retainedBytes
    expect(retainedBytes).toBeGreaterThan(first.bytes.length)
    expect(CompiledScenePacket.from(second.bytes, false).retainedBytes).toBe(retainedBytes)
    expect(()=>decodeScenePacket(second.bytes.slice())).toThrow('Missing frame resource')
    const copy=copyScenePacket(second.bytes);sameScene(decodeScenePacket(copy),first.scene)
    expect(CompiledScenePacket.from(copy, true).retainedBytes).toBe(retainedBytes)
    copy[0]=0;expect(second.bytes[0]).toBe(70)
    store.clear();const reset=run();expect(new DataView(reset.bytes.buffer).getUint32(20,true)).toBeGreaterThan(0);sameScene(reset.scene,first.scene)
    f.engine.bind_frame_scene_scope('producer-B');const rebound=run();sameScene(rebound.scene,first.scene)
    expect(scenePacketWitness(rebound.bytes)).not.toEqual(scenePacketWitness(first.bytes))
  }finally{f.engine.free()}
})
test('program storage owns only geometry while its exact witness retains the original complete byte proof',()=>{
  const f=fixture();f.engine.bind_frame_scene_scope('independent-program-storage')
  try{
    const packet=f.engine.compile_gpu_packet(JSON.stringify(f.options)),header=new DataView(packet.buffer,packet.byteOffset)
    const start=Math.ceil((24+header.getUint32(8,true))/4)*4,nv=header.getUint32(12,true),nc=header.getUint32(16,true)
    const expected=packet.slice(0,start+(nv+nc)*4);new DataView(expected.buffer).setUint32(20,0,true)
    const scene=decodeScenePacket(packet)
    if(!(scene.vertices instanceof Float32Array)||!(scene.curves instanceof Float32Array))throw Error('Decoder did not retain exact typed program storage')
    expect(scene.vertices.buffer).not.toBe(packet.buffer);expect(scene.curves.buffer).toBe(scene.vertices.buffer)
    expect(scene.vertices.buffer.byteLength).toBe((nv+nc)*4)
    expect(copyWitness(scenePacketWitness(packet))).toEqual(expected)
    const programs=new Uint8Array(scene.vertices.buffer),before=programs.slice()
    packet[start]^=1
    expect(programs).toEqual(before);expect(copyWitness(scenePacketWitness(packet))).toEqual(expected)
  }finally{f.engine.free()}
})
test('retired acknowledged resources stay charged until their old request lease releases',()=>{
  const store=new FrameResources(),lease=store.capture(),entry=frameResource(1,1,new TextEncoder().encode('resource'))
  store.commit('A',new Map([[1,entry]]),lease);lease.release();const pinned=store.capture(),before=store.bytes
  store.clear();expect(store.bytes).toBe(before)
  store.commit('A',new Map([[1,entry]]),pinned);expect(store.capture().entries.size).toBe(0)
  pinned.release();pinned.release();expect(store.bytes).toBe(0)
})
test('a materialization hit validates every image dependency without allocating fill or stroke arrays',()=>{
  const f=fixture(),store=new FrameResources();f.engine.bind_frame_scene_scope('materialization')
  const firstLease=store.capture()
  const first=decodeScenePacket(f.engine.compile_gpu_packet(JSON.stringify({...f.options,frameResources:firstLease.acknowledgement})),store,firstLease)
  firstLease.release();const lease=store.capture()
  try{
    const raw=[...lease.entries.values()].find(entry=>entry.kind===2&&entry.value.node.id===f.shape.id)!.value.node
    const packet=f.engine.compile_gpu_packet(JSON.stringify({...f.options,frameResources:lease.acknowledgement}))
    const mapping=vi.spyOn(Array.prototype,'map')
    let next,mapped=0
    try{next=decodeScenePacket(packet,store,lease);mapped=mapping.mock.contexts.filter(context=>context===raw.fills||context===raw.strokes).length}finally{mapping.mockRestore()}
    expect(next.nodes[f.shape.id]).toBe(first.nodes[f.shape.id])
    expect(mapped).toBe(0)
    const withoutImages={...lease,entries:new Map([...lease.entries].filter(([,entry])=>entry.kind!==1))}
    expect(()=>decodeScenePacket(packet.slice(),undefined,withoutImages)).toThrow('Missing frame resource')
  }finally{lease.release();f.engine.free()}
})
test('old packet formats, truncation, extra bytes and invalid binary tags fail before publication',()=>{
  const bytes=emptyFrame(7)
  expect(decodeScenePacket(bytes).width).toBe(7)
  for(let i=0;i<bytes.length;i++)expect(()=>decodeScenePacket(bytes.slice(0,i))).toThrow()
  const old=bytes.slice();new DataView(old.buffer).setUint32(0,0x4b504746,true);expect(()=>decodeScenePacket(old)).toThrow('Unsupported')
  const extra=new Uint8Array(bytes.length+1);extra.set(bytes);expect(()=>decodeScenePacket(extra)).toThrow('length')
  const invalid=bytes.slice();invalid[24]=255;expect(()=>decodeScenePacket(invalid)).toThrow('metadata tag')
})
test('metadata retains strings, signed zero, nested arrays and hostile property names without prototype mutation',()=>{
  const value=JSON.parse('{"__proto__":{"safe":true},"text":"原样\\n\\\"\\\\😀","values":[null,false,true,0.1]}')
  value.zero=-0;const decoded=decodeFrameValue(frameValue(value))
  expect(decoded).toEqual(value);expect(Object.is(decoded.zero,-0)).toBe(true);expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype)
  expect(({} as any).safe).toBeUndefined()
})

test('a changed descendant revokes its containing compiled-source identity',async()=>{
  const {sameCompiledSource}=await import('./source-identity')
  const f=fixture(),parent=node('group',0,0,80,60),store=new FrameResources()
  const doc=blank();doc.nodes[parent.id]=parent;doc.nodes[f.shape.id]=f.shape;parent.children=[f.shape.id];doc.pages[0].children=[parent.id]
  f.engine.load_document(JSON.stringify(doc));f.engine.bind_frame_scene_scope('subtree')
  const options={...f.options,pageId:doc.pages[0].id}
  const compile=()=>{const lease=store.capture();try{return decodeScenePacket(f.engine.compile_gpu_packet(JSON.stringify({...options,frameResources:lease.acknowledgement})),store,lease)}finally{lease.release()}}
  try{
    const first=compile(),again=compile();expect(sameCompiledSource(first.nodes[parent.id],again.nodes[parent.id],first,again)).toBe(true)
    const changed={...f.shape,fills:[paint('#ff0000')]};store.invalidate()
    f.engine.apply_document_patch_with_damage(JSON.stringify({fields:{},nodes:{[changed.id]:changed}}))
    const next=compile();expect(sameCompiledSource(first.nodes[parent.id],next.nodes[parent.id],first,next)).toBe(false)
    expect(()=>{next.nodes[parent.id].opacity=.5}).toThrow()
  }finally{f.engine.free()}
})

test('CurveArenaSlot diff-copy reuse matches fresh decode byte-for-byte across length changes',()=>{
  const f=fixture(),store=new FrameResources();f.engine.bind_frame_scene_scope('arena-reuse')
  const arena=createCurveArenaSlot()
  const compile=()=>{
    const lease=store.capture()
    try{
      const packet=f.engine.compile_gpu_packet(JSON.stringify({...f.options,rasterProfile:'analytic',curveResources:true,frameResources:lease.acknowledgement}))
      return {fresh:decodeScenePacket(packet.slice(),store,lease),reused:decodeScenePacket(packet,store,lease,arena)}
    }finally{lease.release()}
  }
  try{
    const a=compile();sameScene(a.reused,a.fresh)
    const bufA=arena.buffer
    const b=compile();sameScene(b.reused,b.fresh)
    expect(arena.buffer).toBe(bufA)
    const bigger={...f.shape,width:180,height:110,strokes:[{id:'s1',paint:paint('#112233'),visible:true,width:4,align:'center' as const,cap:'round' as const,join:'round' as const}]}
    store.invalidate()
    f.engine.apply_document_patch_with_damage(JSON.stringify({fields:{},nodes:{[bigger.id]:bigger}}))
    const c=compile();sameScene(c.reused,c.fresh)
    const smaller={...f.shape,width:40,height:30,strokes:[]}
    store.invalidate()
    f.engine.apply_document_patch_with_damage(JSON.stringify({fields:{},nodes:{[smaller.id]:smaller}}))
    const d=compile();sameScene(d.reused,d.fresh)
  }finally{f.engine.free()}
})

test('WASM packets retain visible image fills and the compositing defaults after a compact handoff', () => {
  const { engine, shape, options } = fixture()
  try {
    const scene = decodeScenePacket(engine.compile_gpu_packet(JSON.stringify(options)))
    const fills = scene.nodes[shape.id].fills
    expect(fills).toHaveLength(2)
    expect(fills[0]).toMatchObject({ visible: true, opacity: 1, fit: 'cover', blend: 'normal', image: png })
    expect(fills[1]).toMatchObject({ visible: true, opacity: 0.5, fit: 'cover', blend: 'normal', image: png })
  } finally { engine.free() }
})

test('#6930 a fresh native frame reuses frozen solid resource bodies without per-node weak handles', () => {
  const doc = blank(), engine = new VectorEngine(), store = new FrameResources()
  for (let i = 0; i < 256; ++i) {
    const layer = node(i % 3 ? 'rectangle' : 'ellipse', 4 * (i % 16), 4 * Math.floor(i / 16), 3, 3)
    if (i % 5 === 0) layer.strokes = [stroke()]
    doc.nodes[layer.id] = layer
    doc.pages[0].children.push(layer.id)
  }
  const options = { pageId: doc.pages[0].id, width: 64, height: 64, view: { x: 0, y: 0, zoom: 1 } }
  try {
    engine.load_document(JSON.stringify(doc))
    engine.bind_frame_scene_scope('plain')
    const compile = () => {
      const lease = store.capture()
      try { return decodeScenePacket(engine.compile_gpu_packet(JSON.stringify({ ...options, frameResources: lease.acknowledgement })), store, lease) }
      finally { lease.release() }
    }
    const { result: first, count: weak } = measureWeakRefs(compile)
    const warm = compile()
    expect(Object.keys(first.nodes).length).toBe(256)
    expect(weak).toBe(0)
    const lease = store.capture()
    try {
      for (const entry of lease.entries.values()) {
        if (entry.kind !== 2) continue
        const raw = entry.value.node
        expect(entry.materializedNodes).toBeUndefined()
        expect(first.nodes[raw.id]).toBe(raw)
        expect(warm.nodes[raw.id]).toBe(raw)
        expect(Object.isFrozen(raw) && Object.isFrozen(raw.fills) && Object.isFrozen(raw.fills[0])).toBe(true)
        if (raw.strokes.length) expect(Object.isFrozen(raw.strokes[0].paint)).toBe(true)
      }
      sameScene(first, JSON.parse(engine.compile_gpu(JSON.stringify(options))))
    } finally { lease.release() }
  } finally { engine.free() }
})

test.each(['no store', 'no scope', 'zero budget'])('#6930 a one-use image node needs no cache reference (%s)', mode => {
  const f = fixture(), store = new FrameResources(mode === 'zero budget' ? 0 : 2 ** 20)
  const lease = store.capture()
  try {
    if (mode !== 'no scope') f.engine.bind_frame_scene_scope('standalone')
    const packet = f.engine.compile_gpu_packet(JSON.stringify(f.options))
    const { result: first, count } = measureWeakRefs(() =>
      mode === 'no store' ? decodeScenePacket(packet) : decodeScenePacket(packet, store, lease))
    expect(first.nodes[f.shape.id].fills[0].image).toBe(png)
    expect(Object.isFrozen(first.nodes[f.shape.id].fills[0])).toBe(true)
    expect(decodeScenePacket(packet)).toBe(first)
    expect(store.bytes).toBe(0)
    expect(count).toBe(0)
  } finally { lease.release(); f.engine.free() }
})

test.each(['fill', 'stroke', 'replay', 'shader'])('#6930 cached %s images still require the current resource lease', field => {
  const image = { image: '1' }
  const input = { id: 'n', children: [], fills: field === 'fill' ? [image] : [],
    strokes: field === 'stroke' ? [{ paint: image }] : [],
    ...(field === 'replay' && { textureReplay: { paint: image } }),
    ...(field === 'shader' && { shaderEffects: [{ index: 0, paint: image }] }),
  }
  const meta = frameValue({ version: 8, roots: ['n'], resourceScope: 'dependencies', frameSequence: 1, nodeResources: [['n', 2]], scenePlan: 3 })
  const bytes = new Uint8Array(Math.ceil((24 + meta.length) / 4) * 4)
  const view = new DataView(bytes.buffer)
  ;[0x43534746, 1, meta.length].forEach((value, i) => view.setUint32(4 * i, value, true))
  bytes.set(meta, 24)
  const entry = frameResource(2, 2, frameValue({ node: input, sourceIdentity: 7 }))
  const plan = frameResource(3, 3, frameValue({ version: 1, nodes: ['n'], roots: ['n'], parents: [], rootFor: [['n', 'n']],
    unknownEffectSubtrees: [], imageUses: [], features: 0 }))
  const store = new FrameResources(), seed = store.capture()
  store.commit('dependencies', new Map([[1, frameResource(1, 1, new TextEncoder().encode(png))], [2, entry], [3, plan]]), seed)
  seed.release()
  const lease = store.capture()
  try {
    const noPlan = new Map(lease.entries)
    noPlan.delete(3)
    const failed = measureWeakRefs(() => {
      expect(() => decodeScenePacket(bytes.slice(), undefined, { ...lease, entries: noPlan })).toThrow('Missing frame resource')
    })
    expect(failed.count).toBe(0)
    expect(entry.materializedNodes).toBeUndefined()
    const first = decodeScenePacket(bytes, store, lease)
    const resolved = first.nodes.n
    expect(resolved).not.toBe(entry.value.node)
    expect(entry.materializedNodes?.deref()?.n).toBe(resolved)
    const value = field === 'fill' ? resolved.fills[0] : field === 'stroke' ? resolved.strokes[0].paint
      : field === 'replay' ? resolved.textureReplay?.paint : resolved.shaderEffects?.[0].paint
    expect(value?.image).toBe(png)
    expect(entry.value.node).toEqual(input)
    expect(decodeScenePacket(bytes.slice(), store, lease).nodes.n).toBe(resolved)
    const missing = new Map(lease.entries)
    missing.delete(1)
    expect(() => decodeScenePacket(bytes.slice(), undefined, { ...lease, entries: missing })).toThrow('Missing frame resource')
  } finally { lease.release() }
})

test('#6930 image nodes share one cold handle, survive an expired table and match the Rust scene', () => {
  const doc = blank(), engine = new VectorEngine(), store = new FrameResources()
  for (let i = 0; i < 256; i++) {
    const shape = node('rectangle', 4 * (i % 16), 4 * Math.floor(i / 16), 3, 3)
    shape.fills = [{ ...paint('#ffffff'), kind: 'image', image: png, opacity: (i % 5 + 1) / 5 }]
    doc.nodes[shape.id] = shape
    doc.pages[0].children.push(shape.id)
  }
  const options = { pageId: doc.pages[0].id, width: 64, height: 64, view: { x: 0, y: 0, zoom: 1 } }
  const compile = () => {
    const lease = store.capture()
    try {
      const packet = engine.compile_gpu_packet(JSON.stringify({ ...options, frameResources: lease.acknowledgement }))
      return measureWeakRefs(() => decodeScenePacket(packet, store, lease))
    } finally { lease.release() }
  }
  try {
    engine.load_document(JSON.stringify(doc))
    engine.bind_frame_scene_scope('image-sheet')
    const cold = compile(), warm = compile()
    const names = Object.keys(cold.result.nodes)
    expect(names).toHaveLength(256)
    expect(cold.count).toBe(1)
    expect(warm.count).toBe(0)
    const lease = store.capture()
    try {
      const rows = [...lease.entries.values()].filter(entry => entry.kind === 2)
      expect(rows).toHaveLength(names.length)
      const table = rows[0].materializedNodes
      expect(table?.deref()).toBe(cold.result.nodes)
      expect(Object.isFrozen(cold.result.nodes)).toBe(true)
      for (const entry of rows) {
        expect(entry.materializedNodes).toBe(table)
        const id = entry.value.node.id
        expect(warm.result.nodes[id]).toBe(cold.result.nodes[id])
        expect(warm.result.nodes[id].fills[0].image).toBe(png)
      }
      if (!table) throw Error('Missing shared frame reference')
      const expired = vi.spyOn(table, 'deref').mockReturnValue(undefined)
      try {
        // A late reply may still use its pinned resources, but it cannot
        // replace the shared handle of entries that survived invalidation.
        const oldPacket = engine.compile_gpu_packet(JSON.stringify({ ...options, frameResources: lease.acknowledgement }))
        store.invalidate()
        const stale = measureWeakRefs(() => decodeScenePacket(oldPacket, store, lease))
        expect(stale.result.nodes).toEqual(cold.result.nodes)
        expect(stale.count).toBe(0)
        expect(rows.every(entry => entry.materializedNodes === table)).toBe(true)
        const rebuilt = compile()
        expect(rebuilt.count).toBe(1)
        expect(rebuilt.result.nodes[names[0]]).not.toBe(cold.result.nodes[names[0]])
        expect(compile().count).toBe(0)
        sameScene(rebuilt.result, JSON.parse(engine.compile_gpu(JSON.stringify(options))))
        expect(rebuilt.result.nodes).toEqual(cold.result.nodes)
      } finally { expired.mockRestore() }
    } finally { lease.release() }
  } finally { engine.free() }
})

test.each(['stale', 'released'])('#6930 a %s frame lease cannot publish a new materialization', mode => {
  const f = fixture(), store = new FrameResources(), lease = store.capture()
  try {
    f.engine.bind_frame_scene_scope('skip-unpublished')
    const packet = f.engine.compile_gpu_packet(JSON.stringify({ ...f.options, frameResources: lease.acknowledgement }))
    if (mode === 'stale') store.invalidate()
    else lease.release()
    const { result, count } = measureWeakRefs(() => decodeScenePacket(packet, store, lease))
    expect(result.nodes[f.shape.id].fills[0].image).toBe(png)
    expect(store.bytes).toBe(0)
    expect(count).toBe(0)
  } finally { lease.release(); f.engine.free() }
})
