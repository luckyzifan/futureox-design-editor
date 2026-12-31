import type { GpuNode, GpuScene } from './types'
import { bindScenePlan, type NativeScenePlan } from './scene-index'
import { decodeFrameValue } from './frame-wire'
import { bindSourceIdentity, bindSourcePrograms } from './source-identity'
import { FrameResources, equalBytes, frameResource, type FrameResource, type ResourceLease } from './frame-resources'
import {segmentedWitness,type CompilationWitness} from '../compilation-witness'
import { inflateScenePacket } from './lz4-block.mjs'
const decoded=new WeakMap<Uint8Array,GpuScene>()
const immutablePacketNodeTables = new WeakSet<GpuScene['nodes']>()
const witnesses=new WeakMap<Uint8Array,CompilationWitness>()
const byteEstimates = new WeakMap<Uint8Array, number>()
const transportStats = new WeakMap<Uint8Array, PacketTransportStats>()
const FGSC = 0x43534746
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1

export function expandU16Curves(bytes: Uint8Array, offset: number, words: number, out?: Float32Array): Float32Array {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(words) || offset < 0 || words < 0 || offset + words * 2 > bytes.byteLength)
    throw Error('Truncated packed curves')
  const target = out ?? new Float32Array(words)
  if (target.length < words) throw Error('Truncated packed curves')
  const byteStart = bytes.byteOffset + offset
  if (LITTLE_ENDIAN && (byteStart & 1) === 0) {
    const src = new Uint16Array(bytes.buffer, byteStart, words)
    for (let i = 0; i < words; i++) target[i] = src[i]
    return target
  }
  if (LITTLE_ENDIAN) {
    for (let i = 0, at = offset; i < words; i++, at += 2) {
      target[i] = bytes[at] | (bytes[at + 1] << 8)
    }
    return target
  }
  const view = new DataView(bytes.buffer, byteStart, words * 2)
  for (let i = 0; i < words; i++) target[i] = view.getUint16(i * 2, true)
  return target
}

function readLaneDirectory(bytes: Uint8Array, offset: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset + 4 > bytes.byteLength) throw Error('Invalid packed curve lane')
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, bytes.byteLength - offset)
  const count = view.getUint32(0, true)
  if (!Number.isSafeInteger(count) || count === 0 || count > 8192) throw Error('Invalid packed curve lane')
  const size = 4 + count * 8
  if (size > bytes.byteLength - offset) throw Error('Invalid packed curve lane')
  const ranges: Array<[number, number]> = []
  for (let index = 0; index < count; index++) {
    const at = 4 + index * 8
    ranges.push([view.getUint32(at, true), view.getUint32(at + 4, true)])
  }
  return { size, ranges }
}

function unlaneUnplaneInto(src: Uint8Array, dst: Uint8Array) {
  if (src.byteLength % 2 !== 0 || dst.byteLength !== src.byteLength) throw Error('Invalid packed curve lane')
  const words = src.byteLength >>> 1
  const groups = Math.floor(words / 12)
  const g1 = groups, g2 = groups * 2, g3 = groups * 3, g4 = groups * 4, g5 = groups * 5
  const g6 = groups * 6, g7 = groups * 7, g8 = groups * 8, g9 = groups * 9, g10 = groups * 10, g11 = groups * 11
  if (LITTLE_ENDIAN && (dst.byteOffset & 1) === 0) {
    const out = new Uint16Array(dst.buffer, dst.byteOffset, words)
    let outAt = 0
    for (let group = 0; group < groups; group++, outAt += 12) {
      const hi = words + group
      out[outAt] = src[group] | (src[hi] << 8)
      out[outAt + 1] = src[g1 + group] | (src[g1 + hi] << 8)
      out[outAt + 2] = src[g2 + group] | (src[g2 + hi] << 8)
      out[outAt + 3] = src[g3 + group] | (src[g3 + hi] << 8)
      out[outAt + 4] = src[g4 + group] | (src[g4 + hi] << 8)
      out[outAt + 5] = src[g5 + group] | (src[g5 + hi] << 8)
      out[outAt + 6] = src[g6 + group] | (src[g6 + hi] << 8)
      out[outAt + 7] = src[g7 + group] | (src[g7 + hi] << 8)
      out[outAt + 8] = src[g8 + group] | (src[g8 + hi] << 8)
      out[outAt + 9] = src[g9 + group] | (src[g9 + hi] << 8)
      out[outAt + 10] = src[g10 + group] | (src[g10 + hi] << 8)
      out[outAt + 11] = src[g11 + group] | (src[g11 + hi] << 8)
    }
    for (let index = groups * 12; index < words; index++) {
      out[index] = src[index] | (src[words + index] << 8)
    }
    return
  }
  const view = new DataView(dst.buffer, dst.byteOffset, dst.byteLength)
  let outByte = 0
  for (let group = 0; group < groups; group++, outByte += 24) {
    const hi = words + group
    view.setUint16(outByte, src[group] | (src[hi] << 8), true)
    view.setUint16(outByte + 2, src[g1 + group] | (src[g1 + hi] << 8), true)
    view.setUint16(outByte + 4, src[g2 + group] | (src[g2 + hi] << 8), true)
    view.setUint16(outByte + 6, src[g3 + group] | (src[g3 + hi] << 8), true)
    view.setUint16(outByte + 8, src[g4 + group] | (src[g4 + hi] << 8), true)
    view.setUint16(outByte + 10, src[g5 + group] | (src[g5 + hi] << 8), true)
    view.setUint16(outByte + 12, src[g6 + group] | (src[g6 + hi] << 8), true)
    view.setUint16(outByte + 14, src[g7 + group] | (src[g7 + hi] << 8), true)
    view.setUint16(outByte + 16, src[g8 + group] | (src[g8 + hi] << 8), true)
    view.setUint16(outByte + 18, src[g9 + group] | (src[g9 + hi] << 8), true)
    view.setUint16(outByte + 20, src[g10 + group] | (src[g10 + hi] << 8), true)
    view.setUint16(outByte + 22, src[g11 + group] | (src[g11 + hi] << 8), true)
  }
  for (let index = groups * 12; index < words; index++) {
    view.setUint16(index * 2, src[index] | (src[words + index] << 8), true)
  }
}

export function restoreLaneRanges(bytes: Uint8Array, ranges: ReadonlyArray<readonly [number, number]>): Uint8Array {
  if (bytes.byteLength % 2 !== 0) throw Error('Invalid packed curve lane')
  if (!ranges.length) return bytes.slice()
  let next = 0
  for (let i = 0; i < ranges.length; i++) {
    const [start, len] = ranges[i]
    const end = start + len
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(len) || start < next || len <= 0 || end * 2 > bytes.byteLength)
      throw Error('Invalid packed curve lane')
    next = end
  }
  const out = bytes.slice()
  for (let i = 0; i < ranges.length; i++) {
    const [start, len] = ranges[i]
    const byteStart = start * 2
    const byteEnd = (start + len) * 2
    unlaneUnplaneInto(bytes.subarray(byteStart, byteEnd), out.subarray(byteStart, byteEnd))
  }
  return out
}

function unlaneUnplaneToF32(src: Uint8Array, target: Float32Array, targetOffset: number) {
  const words = src.byteLength >>> 1
  const groups = Math.floor(words / 12)
  const g1 = groups, g2 = groups * 2, g3 = groups * 3, g4 = groups * 4, g5 = groups * 5
  const g6 = groups * 6, g7 = groups * 7, g8 = groups * 8, g9 = groups * 9, g10 = groups * 10, g11 = groups * 11
  let outAt = targetOffset
  for (let group = 0; group < groups; group++, outAt += 12) {
    const hi = words + group
    target[outAt] = src[group] | (src[hi] << 8)
    target[outAt + 1] = src[g1 + group] | (src[g1 + hi] << 8)
    target[outAt + 2] = src[g2 + group] | (src[g2 + hi] << 8)
    target[outAt + 3] = src[g3 + group] | (src[g3 + hi] << 8)
    target[outAt + 4] = src[g4 + group] | (src[g4 + hi] << 8)
    target[outAt + 5] = src[g5 + group] | (src[g5 + hi] << 8)
    target[outAt + 6] = src[g6 + group] | (src[g6 + hi] << 8)
    target[outAt + 7] = src[g7 + group] | (src[g7 + hi] << 8)
    target[outAt + 8] = src[g8 + group] | (src[g8 + hi] << 8)
    target[outAt + 9] = src[g9 + group] | (src[g9 + hi] << 8)
    target[outAt + 10] = src[g10 + group] | (src[g10 + hi] << 8)
    target[outAt + 11] = src[g11 + group] | (src[g11 + hi] << 8)
  }
  for (let index = groups * 12; index < words; index++) {
    target[targetOffset + index] = src[index] | (src[words + index] << 8)
  }
}

export function expandPackedU16Curves(
  bytes: Uint8Array,
  offset: number,
  words: number,
  ranges: ReadonlyArray<readonly [number, number]>,
  out?: Float32Array,
): Float32Array {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(words) || offset < 0 || words < 0 || offset + words * 2 > bytes.byteLength)
    throw Error('Truncated packed curves')
  if (!ranges.length) return expandU16Curves(bytes, offset, words, out)
  let next = 0
  for (let i = 0; i < ranges.length; i++) {
    const [start, len] = ranges[i]
    const end = start + len
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(len) || start < next || len <= 0 || end > words)
      throw Error('Invalid packed curve lane')
    next = end
  }
  const target = out ?? new Float32Array(words)
  if (target.length < words) throw Error('Truncated packed curves')
  let cursor = 0
  for (let i = 0; i < ranges.length; i++) {
    const [start, len] = ranges[i]
    if (start > cursor) {
      expandU16Curves(bytes, offset + cursor * 2, start - cursor, target.subarray(cursor, start))
    }
    unlaneUnplaneToF32(bytes.subarray(offset + start * 2, offset + (start + len) * 2), target, start)
    cursor = start + len
  }
  if (cursor < words) {
    expandU16Curves(bytes, offset + cursor * 2, words - cursor, target.subarray(cursor, words))
  }
  return target
}

/** `FGCU` is the u16 form of curve words that were exact integers in `0..=65535`.
 * Version 2 lists span bodies stored as lanes. Both expand to the same `f32` bits. */
function expandCurveResource(data: Uint8Array): Uint8Array {
  if (data.byteLength < 12 || data[0] !== 0x46 || data[1] !== 0x47 || data[2] !== 0x43 || data[3] !== 0x55) return data
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const version = view.getUint32(4, true)
  if (version !== 1 && version !== 2) throw Error('Unsupported packed curve program')
  const count = view.getUint32(8, true)
  let payloadAt = 12
  let ranges: Array<[number, number]> = []
  if (version === 2) {
    const directory = readLaneDirectory(data, 12)
    payloadAt += directory.size
    ranges = directory.ranges
  }
  const need = payloadAt + count * 2
  const padded = (need + 3) & ~3
  if (!Number.isSafeInteger(count) || count > 8_000_000 || data.byteLength !== padded) throw Error('Invalid packed curve program')
  for (let i = need; i < padded; i++) if (data[i] !== 0) throw Error('Invalid packed curve program')
  const floats = expandPackedU16Curves(data, payloadAt, count, ranges)
  return new Uint8Array(floats.buffer, floats.byteOffset, floats.byteLength)
}
const wireCurveBytes = new WeakMap<Uint8Array, number>()
type PacketTransportStats = Readonly<{scenePacketProtocol:number;scenePacketVersion:number;
  scenePacketBytes:number;scenePacketMetadataBytes:number;scenePacketResourceBytes:number;
  sceneCurveBytes:number;sceneWireCurveBytes:number}>

function rememberTransport(wire: Uint8Array, packet: Uint8Array) {
  const header = new DataView(packet.buffer, packet.byteOffset, packet.byteLength)
  transportStats.set(wire, Object.freeze({
    scenePacketProtocol: 2,
    scenePacketVersion: header.getUint32(4, true),
    scenePacketBytes: wire.byteLength,
    scenePacketMetadataBytes: header.getUint32(8, true),
    scenePacketResourceBytes: header.getUint32(20, true),
    sceneCurveBytes: 0,
    sceneWireCurveBytes: wireCurveBytes.get(wire) ?? header.getUint32(16, true) * 4,
  }))
}

export function scenePacketTransport(bytes: Uint8Array): PacketTransportStats | undefined {
  return transportStats.get(bytes)
}

function copyProgramStorage(scene: GpuScene) {
  const vertices = scene.vertices, curves = scene.curves
  if (!(vertices instanceof Float32Array) || !(curves instanceof Float32Array)) throw Error('Unpacked scene geometry')
  const geometry = new Uint8Array(vertices.buffer, vertices.byteOffset, vertices.byteLength + curves.byteLength).slice()
  const copied = { ...scene,
    vertices: new Float32Array(geometry.buffer, 0, vertices.length),
    curves: new Float32Array(geometry.buffer, vertices.byteLength, curves.length) }
  bindSourcePrograms(copied)
  return { geometry, copied }
}

/** CPU-only handoff after resource validation. Unlike a transport packet this
 * cannot be posted to another process: it holds the materialized scene and its
 * exact witness, without retaining/copying already-owned resource bodies. */
export class CompiledScenePacket {
  private constructor(readonly scene: GpuScene, readonly witness: CompilationWitness,
    readonly transport: PacketTransportStats, readonly retainedBytes: number) { Object.freeze(this) }
  static from(bytes: Uint8Array, independent: boolean) {
    let scene=decodeScenePacket(bytes),witness=scenePacketWitness(bytes)
    const transport=transportStats.get(bytes)
    if(!transport)throw Error('Unsupported GPU scene packet')
    if(independent){
      const { geometry, copied } = copyProgramStorage(scene)
      scene = copied
      witness=witness instanceof Uint8Array?witness.slice():segmentedWitness([witness.parts[0],geometry])
    }
    return new CompiledScenePacket(scene,witness,Object.freeze({...transport,
      sceneCurveBytes:(scene.curves?.length ?? 0)*4,
      sceneWireCurveBytes:wireCurveBytes.get(bytes) ?? transport.sceneWireCurveBytes}),byteEstimates.get(bytes) ?? Infinity)
  }
}
export type ScenePacket = Uint8Array | CompiledScenePacket

/** Only admitted packets prove that every node and its descendants are frozen. */
export function isImmutablePacketNodeTable(nodes: GpuScene['nodes']): boolean {
  return immutablePacketNodeTables.has(nodes)
}

// A self-contained node is already owned by its decoded frame resource.
// Only external image and child-list bindings require a separate object.
function referencesFrameImage(node: GpuNode) {
  for (const paint of node.fills) if (paint.image != null) return true
  for (const stroke of node.strokes) if (stroke.paint.image != null) return true
  if (node.textureReplay?.paint.image != null) return true
  if (node.shaderEffects?.length) for (const effect of node.shaderEffects) if (effect.paint.image != null) return true
  return false
}

function immutable<T>(value:T):T {
  if(value&&typeof value==='object'&&!Object.isFrozen(value)) {
    if(Array.isArray(value)){for(let i=0;i<value.length;i++)immutable(value[i])}
    else{for(const key in value)if(Object.hasOwn(value,key))immutable((value as Record<string,unknown>)[key])}
    Object.freeze(value)
  }
  return value
}
export interface CurveArenaSlot {
  buffer: Uint8Array<ArrayBuffer>
  scope: string
  nvBytes: number
  ids: number[]
  offsets: number[]
  lengths: number[]
  baseCurves?: Float32Array<ArrayBuffer>
}
type ArenaState = {
  buffer: Uint8Array<ArrayBuffer>
  totalBytes: number
  resources: readonly FrameResource[]
}
const arenaStates = new WeakMap<CurveArenaSlot, ArenaState>()
export function createCurveArenaSlot(): CurveArenaSlot {
  return { buffer: new Uint8Array(0), scope: '', nvBytes: 0, ids: [], offsets: [], lengths: [] }
}
/** FGSC is the only production packet. Resource references are materialized
 * before acknowledgement, while the precise request lease is still alive. */
export function decodeScenePacket(input:ScenePacket,store?:FrameResources,lease?:ResourceLease,arena?:CurveArenaSlot):GpuScene {
  if(input instanceof CompiledScenePacket){
    if(store||lease)throw Error('Prepared scene has already consumed its resource lease')
    return input.scene
  }
  const known=decoded.get(input);if(known)return known
  const opened=inflateScenePacket(input)
  const bytes=opened.byteOffset%4||!(opened.buffer instanceof ArrayBuffer)?opened.slice():opened as Uint8Array<ArrayBuffer>
  if(bytes.length<24)throw Error('Truncated GPU scene packet')
  const header=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const version=header.getUint32(4,true)
  if(header.getUint32(0,true)!==FGSC||(version!==1&&version!==2&&version!==3))throw Error('Unsupported GPU scene packet')
  const metadataLength=header.getUint32(8,true),nv=header.getUint32(12,true),nc=header.getUint32(16,true),payload=header.getUint32(20,true)
  if(metadataLength>bytes.length-24)throw Error('Invalid GPU scene packet length')
  const start=Math.ceil((24+metadataLength)/4)*4
  const packedInline=version===2||version===3
  if(packedInline&&nc>8_000_000)throw Error('Invalid GPU scene packet length')
  const inlineWire=packedInline?(nc*2+3)&~3:nc*4
  const laneOffset=start+nv*4+inlineWire
  if(laneOffset>bytes.length||inlineWire<nc*(packedInline?2:4))throw Error('Invalid GPU scene packet length')
  let laneDirectory=0
  let inlineLanes: Array<[number, number]> = []
  if(version===3){
    const directory=readLaneDirectory(bytes,laneOffset)
    laneDirectory=directory.size
    inlineLanes=directory.ranges
  }
  const resourceStart=laneOffset+laneDirectory
  if(resourceStart+payload!==bytes.length)throw Error('Invalid GPU scene packet length')
  const metadata=decodeFrameValue(bytes.subarray(24,24+metadataLength))
  const {resourceScope,frameSequence,nodeResources,scenePlan,curveResources,...fields}=metadata
  if(typeof resourceScope!=='string'||!Number.isSafeInteger(frameSequence)||frameSequence<=0||!Array.isArray(nodeResources)||
      ![7,8].includes(fields.version)||!Array.isArray(fields.roots))throw Error('Invalid frame scene metadata')
  const incoming=new Map<number,FrameResource>(), priorResources=resourceScope&&lease?.scope===resourceScope?lease.entries:undefined
  let incomingChildLists: Set<number> | undefined
  let cursor=resourceStart
  while(cursor<bytes.length){
    if(bytes.length-cursor<9)throw Error('Truncated frame resource')
    const id=header.getUint32(cursor,true),kind=bytes[cursor+4],length=header.getUint32(cursor+5,true);cursor+=9
    if(length>bytes.length-cursor||incoming.has(id))throw Error('Invalid frame resource length or identity')
    const wire=bytes.subarray(cursor,cursor+length);cursor+=length
    const data=kind===4?expandCurveResource(wire):wire
    if (kind === 5) (incomingChildLists ??= new Set()).add(id)
    if (kind === 4 && curveResources === undefined) throw Error('Curve program without an arena')
    const prior=priorResources?.get(id)
    if(prior){
      if(prior.kind!==kind||!equalBytes(prior.data,data))throw Error('Frame resource identity changed')
      incoming.set(id,prior)
    }else incoming.set(id,frameResource(id,kind,data))
  }
  const used=new Set<number>()
  let resourceBytes = 0
  const resource=(id:number,kind:number)=>{
    const entry=incoming.get(id)||priorResources?.get(id)
    if(!Number.isSafeInteger(id)||!entry||entry.kind!==kind)throw Error('Missing frame resource')
    if (!used.has(id)) {
      used.add(id)
      resourceBytes += entry.size
    }
    return entry
  }
  const imageValue=(id:string)=>{
    if(!/^[1-9][0-9]*$/.test(id))throw Error('Invalid frame image reference')
    return resource(Number(id),1).value as string
  }
  const image=<T extends {image?:string}>(paint:T):T=>paint.image==null?paint:{...paint,image:imageValue(paint.image)}
  const nodes:Record<string,GpuNode>={}
  for(const row of nodeResources){
    if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||Object.hasOwn(nodes,row[0]))throw Error('Invalid frame node binding')
    const [id,reference]=row,entry=resource(reference,2),raw=entry.value.node as GpuNode
    if(!raw)throw Error('Missing compiled node')
    if(raw.id!==id||!Array.isArray(raw.fills)||!Array.isArray(raw.strokes))throw Error('Frame node identity changed')
    const childList = entry.value.childList
    if (childList !== undefined && (!resourceScope || !Array.isArray(raw.children) || raw.children.length !== 0))
      throw Error('Invalid frame child-list binding')
    const children = childList === undefined ? raw.children : resource(childList, 5).value as string[]
    if (childList !== undefined) incomingChildLists?.delete(childList)
    // Resolve every dependency even on a weak materialization hit: the producer
    // must supply assets absent from this request's acknowledged lease.
    let node=entry.node?.deref()
    if (node && childList !== undefined && node.children !== children) node = undefined
    if(node){
      for(const paint of raw.fills)if(paint.image!=null)imageValue(paint.image)
      for(const stroke of raw.strokes)if(stroke.paint.image!=null)imageValue(stroke.paint.image)
      if(raw.textureReplay?.paint.image!=null)imageValue(raw.textureReplay.paint.image)
      if(raw.shaderEffects?.length)for(const fx of raw.shaderEffects)if(fx.paint.image!=null)imageValue(fx.paint.image)
    } else if (childList === undefined && !referencesFrameImage(raw)) {
      node = immutable(raw)
    } else {
      const fills=raw.fills.map(image),strokes=raw.strokes.map(s=>({...s,paint:image(s.paint)})),replay=raw.textureReplay&&{...raw.textureReplay,paint:image(raw.textureReplay.paint)}
      const shaderEffects=raw.shaderEffects?.length?raw.shaderEffects.map(fx=>({...fx,paint:image(fx.paint)})):undefined
      node=immutable({...raw,...(childList === undefined ? {} : { children }),fills,strokes,...(replay?{textureReplay:replay}:{}),...(shaderEffects?{shaderEffects}:{})})
      // One-shot packets have no future lease to consume a weak cache hit.
      if (resourceScope && (entry.cached || (store && lease && entry.size <= store.limit))) entry.node = new WeakRef(node)
    }
    bindSourceIdentity(node,resourceScope,entry.value.sourceIdentity)
    if(id==='__proto__')Object.defineProperty(nodes,id,{value:node,writable:true,enumerable:true,configurable:true})
    else nodes[id]=node
  }
  Object.freeze(nodes)
  if (incomingChildLists?.size) throw Error('Unbound frame child list')
  // One independent program allocation replaces the old eager full-geometry
  // witness copy. Long-lived scenes cannot retain inline image/resource bodies.
let geometry: Uint8Array<ArrayBuffer>, curveWords = nc, curveBytes = 0
  let curveIds: Set<number> | undefined
  if (curveResources === undefined) {
    if (version === 2 || version === 3) {
      geometry = new Uint8Array((nv + nc) * 4)
      geometry.set(bytes.subarray(start, start + nv * 4))
      expandPackedU16Curves(
        bytes,
        start + nv * 4,
        nc,
        inlineLanes,
        new Float32Array(geometry.buffer, geometry.byteOffset + nv * 4, nc),
      )
    } else geometry = bytes.slice(start, start + nv * 4 + inlineWire)
  } else {
    const { words, ids } = curveResources
    if (!resourceScope || nc !== 0 || !Number.isSafeInteger(words) || words <= 0 || words > 8_000_000 ||
        start + (nv + words) * 4 > 128 * 1024 * 1024 ||
        !Array.isArray(ids) || !ids.length || ids.length > Math.min(words, 8192))
      throw Error('Invalid frame curve arena')
    const curveEntries = ids.map((id: number) => resource(id, 4))
    const programs = curveEntries.map(entry => entry.data)
    curveWords = words
    curveBytes = programs.reduce((sum, program) => sum + program.byteLength, 0)
    if (curveBytes !== curveWords * 4) throw Error('Frame curve length changed')
    curveIds = new Set(ids)
    for (const [id, entry] of incoming)
      if (entry.kind === 4 && !curveIds.has(id)) throw Error('Unbound curve program')
    const totalBytes = nv * 4 + curveBytes
    const vertexBytes = bytes.subarray(start, start + nv * 4)
    if (arena && totalBytes <= 16 * 1024 * 1024) {
      const state = arenaStates.get(arena)
      const sameBuffer = state !== undefined && state.buffer === arena.buffer
      const sameScope = sameBuffer && arena.scope === resourceScope && arena.nvBytes === nv * 4 && state.totalBytes === totalBytes
      let allIdentical = sameScope &&
        state.resources.length === curveEntries.length &&
        arena.ids.length === ids.length &&
        (nv === 0 || equalBytes(vertexBytes, arena.buffer.subarray(0, nv * 4)))
      const nextIds = new Array<number>(programs.length)
      const nextOffsets = new Array<number>(programs.length)
      const nextLengths = new Array<number>(programs.length)
      let offset = nv * 4
      for (let i = 0; i < programs.length; i++) {
        const len = programs[i].byteLength
        if (allIdentical && state && (
          state.resources[i] !== curveEntries[i] ||
          arena.ids[i] !== ids[i] ||
          arena.offsets[i] !== offset ||
          arena.lengths[i] !== len
        )) {
          allIdentical = false
        }
        nextIds[i] = ids[i]; nextOffsets[i] = offset; nextLengths[i] = len
        offset += len
      }
      if (allIdentical) {
        geometry = arena.buffer.subarray(0, totalBytes)
      } else {
        // Never mutate an arena buffer already published to a returned or cached scene;
        // allocate a fresh buffer whenever geometry bytes or leased resources differ.
        if (sameBuffer || arena.buffer.byteLength < totalBytes) {
          arena.buffer = new Uint8Array(Math.min(16 * 1024 * 1024, totalBytes + 65536))
        }
        geometry = arena.buffer.subarray(0, totalBytes)
        if (nv > 0) geometry.set(vertexBytes)
        offset = nv * 4
        for (let i = 0; i < programs.length; i++) {
          geometry.set(programs[i], offset)
          offset += programs[i].byteLength
        }
      }
      arena.scope = resourceScope; arena.nvBytes = nv * 4
      arena.ids = nextIds; arena.offsets = nextOffsets; arena.lengths = nextLengths
      arenaStates.set(arena, { buffer: arena.buffer, totalBytes, resources: curveEntries })
    } else {
      geometry = new Uint8Array(totalBytes)
      if (nv > 0) geometry.set(vertexBytes)
      let offset = nv * 4
      for (const program of programs) {
        geometry.set(program, offset)
        offset += program.byteLength
      }
    }
  }
  const scene={...fields,nodes,vertices:new Float32Array(geometry.buffer,geometry.byteOffset,nv),
    curves:new Float32Array(geometry.buffer,geometry.byteOffset+nv*4,curveWords)} as GpuScene
  bindSourcePrograms(scene)
  bindScenePlan(scene,immutable(resource(scenePlan,3).value) as NativeScenePlan)
  // No partial dictionary publication on malformed data or missing dependencies.
if(store&&lease){
    store.commit(resourceScope,incoming,lease,curveIds)
    for(const id of used)if(lease.scope===resourceScope&&lease.entries.has(id))store.touch(id)
  }
  immutablePacketNodeTables.add(nodes)
  decoded.set(input,scene)
  if (curveResources !== undefined) wireCurveBytes.set(input, curveBytes)
  rememberTransport(input, bytes)
  // Exact tile equivalence excludes retransmitted resource bodies, but includes
  // the producer scope and immutable logical IDs that prove their identity.
  let witness:CompilationWitness=bytes
  if(resourceScope){const prefix=bytes.slice(0,start);new DataView(prefix.buffer).setUint32(20,0,true);witness=segmentedWitness([prefix,geometry])}
  witnesses.set(input,witness)
  // Include acknowledged dependencies as well as bytes sent with this packet.
  byteEstimates.set(input, resourceBytes + geometry.byteLength + metadataLength * 4 + (resourceScope ? start : bytes.byteLength))
  return scene
}
export function scenePacketWitness(bytes:ScenePacket){return bytes instanceof CompiledScenePacket?bytes.witness:witnesses.get(bytes)||bytes}

/** Coalesced consumers get independent program storage; immutable native node
 * resources may be shared, exactly as their frame leases already permit. */
export function copyScenePacket(input:Uint8Array):Uint8Array {
  const copy=input.slice(),scene=decoded.get(input)
  const transport=transportStats.get(input)
  if(transport)transportStats.set(copy,Object.freeze({...transport,scenePacketBytes:copy.byteLength}))
  if(scene){
const { geometry, copied } = copyProgramStorage(scene)
    decoded.set(copy,copied)
    const curveBytes = wireCurveBytes.get(input)
    if (curveBytes !== undefined) wireCurveBytes.set(copy, curveBytes)
    const witness=witnesses.get(input);if(witness)witnesses.set(copy,witness instanceof Uint8Array?copy:segmentedWitness([witness.parts[0],geometry]))
    const estimate = byteEstimates.get(input)
    if (estimate !== undefined) byteEstimates.set(copy, estimate)
  }
  return copy
}
