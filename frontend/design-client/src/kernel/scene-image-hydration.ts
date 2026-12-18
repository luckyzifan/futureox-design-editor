import {KERNEL_ERROR_CODES} from './error-codes'
import {sourceBitmapPayload} from './source-bitmap-loader'
import {source_jpeg_srgb8, srgb8_band_window} from '../generated/design-kernel/design_kernel'
import { DecodedImageCache, decodedImageScope, validDecodedImage, type DecodedImage, type DecodedImageOwner } from './decoded-image-cache'
import { sceneIndex } from './gpu/scene-index'
import type { GpuScene } from './gpu/types'
import { largePngRowCandidate, nativeImageRows, sourceBitmapDimensions } from './image-row-source'
import { EMBEDDED_RASTER_URI_PREFIX } from '../embedded-raster'
import { isDecodedImageBudgetFailure } from '../canvas-status-label'

export type ImageVariant = 'byte' | 'linear'
export type ImagePersistence = {
  key: (uri: string, variant: ImageVariant, settings: string) => Promise<string | undefined>
  read: (key: string) => Promise<DecodedImage | undefined>
  write: (key: string, image: DecodedImage) => void
}
export type ImageDecoder = {
  image_info(uri: string): string
  image_info_at_level(uri: string, level: number): string
  image_rgba8(uri: string): Uint8Array
  image_rgba8_at_level(uri: string, level: number): Uint8Array
  image_linear(uri: string): Float32Array
  image_linear_at_level(uri: string, level: number): Float32Array
}
export type ImageContext = { kernel: ImageDecoder; scope: string; settings: string; current?: () => boolean;
  /** Worker-issued after exact snapshot/derivation admission, never a file ID. */
  resourceOwner?: DecodedImageOwner;
  /** Worker-owned document/resource/kernel fence, independent of one request. */
  ownerCurrent?: () => boolean }

declare const imageResidencyOwner: unique symbol
export type ImageResidencyOwner = { readonly [imageResidencyOwner]: true }
const residencyOwners = new WeakMap<ImageResidencyOwner, { current: () => boolean; revoked: boolean }>()
const loaderResidency = new WeakMap<object, () => ImageResidencyOwner | undefined>()
export function imageResidencyOwnerCurrent(owner: ImageResidencyOwner): boolean {
  const entry = residencyOwners.get(owner)
  if (!entry || entry.revoked) return false
  try { if (entry.current()) return true } catch { /* Fail closed on unknown ownership. */ }
  entry.revoked = true
  return false
}
function revokeOwner(owner: ImageResidencyOwner | undefined) {
  const entry = owner && residencyOwners.get(owner)
  if (entry) entry.revoked = true
}
/** Only loaders made here can grant this private capability. No scene field,
 * public function property, URI or mutable typed-array identity is a proof. */
export function imageLoaderResidencyOwner(loader: unknown): ImageResidencyOwner | undefined {
  return typeof loader === 'function' ? loaderResidency.get(loader)?.() : undefined
}

const PNG_ROW_FALLBACK_RE = /unrotated|orientation|noninterlaced still image|expanded 8-bit or 16-bit|Invalid PNG signature|do not match the declared|High-precision bitmap requires a color-managed document/i
function isPngRowFallbackError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : String(error)
  return message !== KERNEL_ERROR_CODES.PREVIEW_CANCELLED && PNG_ROW_FALLBACK_RE.test(message)
}

/** The renderer is shared between document lanes. Resolve its decoder from the
 * explicitly bound render context, never from the lane that created the GPU. */
export function managedSceneImageLoader(cache: DecodedImageCache, context: () => ImageContext,
  persistence: ImagePersistence): import('./gpu/renderer').ManagedImageLoader {
  let retained: { owner: ImageResidencyOwner; kernel: ImageDecoder; scope: string; settings: string; resourceOwner?: DecodedImageOwner } | undefined
  const revokedRequests = new WeakSet<ImageContext>()
  const checkRequest = (next: ImageContext) => {
    const current = !next.current || next.current()
    if (next.ownerCurrent && (revokedRequests.has(next) || !current)) {
      revokedRequests.add(next)
      throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
    }
    if (!current) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
  }
  const load = (uri: string, byte = false, level = 0) => {
    const next = context()
    checkRequest(next)
    if (next.ownerCurrent && !next.ownerCurrent()) {
      revokeOwner(retained?.owner); retained = undefined; throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
    }
    uri=sourceBitmapPayload(uri)
    const { kernel, scope, settings } = next
    cache.begin(scope)
    const key = level > 0 ? `${byte ? 'b' : 'f'}:L${level}:${uri}` : `${byte ? 'b' : 'f'}:${uri}`
    const hit = cache.get(scope, key)
    if (hit) return byte
      ? { width: hit.width, height: hit.height, pixels: new Float32Array(0), bytes: hit.data as Uint8Array }
      : { width: hit.width, height: hit.height, pixels: hit.data as Float32Array }
    const rows = (reason:1|2=1) => {
      // Keep native-resolution rows transient. They must not become an empty
      // full-image cache entry or a persistent decoded-pixel receipt.
      return {...nativeImageRows(uri, settings, () => {
        checkRequest(next)
        if(next.ownerCurrent&&!next.ownerCurrent())throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
      }),linearRowReason:reason}
    }
    let rowFallbackDeclined = false
    if (!byte && level === 0 && largePngRowCandidate(uri)) {
      try {
        return rows()
      } catch (error) {
        if (!isPngRowFallbackError(error)) throw error
        rowFallbackDeclined = true
      }
    }
    let width:number,height:number,data:Uint8Array|Float32Array
    try {
      [width,height] = JSON.parse(level > 0 ? kernel.image_info_at_level(uri, level) : kernel.image_info(uri)) as [number,number]
      data = byte
        ? level > 0 ? kernel.image_rgba8_at_level(uri, level) : kernel.image_rgba8(uri)
        : level > 0 ? kernel.image_linear_at_level(uri, level) : kernel.image_linear(uri)
    } catch(error) {
      // A source can fit individually while other decoded assets already fill
      // the native cache. Do not evict borrowed pixels or enlarge its quota:
      // use the same bounded row decoder only for the exact capacity rejection.
      if(!byte&&level===0&&!rowFallbackDeclined&&uri.startsWith('data:image/png;base64,')&&
        isDecodedImageBudgetFailure(error)){
        try { return rows(2) }
        catch (rowError) {
          if (isPngRowFallbackError(rowError)) throw error
          throw rowError
        }
      }
      throw error
    }
    const image = { width, height, data }
    cache.set(scope, key, image)
    if (level === 0) {
      // The captured settings and immutable pixels still certify a persistent
      // write after a lane change; it must never mutate the new lane's residency.
      void persistence.key(uri, byte ? 'byte' : 'linear', settings).then(key => {
        if (key) persistence.write(key, image)
      }).catch(() => { /* Optional persistence never fails a render. */ })
    }
    return byte ? { width, height, pixels: new Float32Array(0), bytes: data as Uint8Array }
      : { width, height, pixels: data as Float32Array }
  }
  loaderResidency.set(load, () => {
    let next: ImageContext
    try {
      next = context()
      if (!next.ownerCurrent ||
          typeof next.scope !== 'string' || !next.scope || typeof next.settings !== 'string') {
        revokeOwner(retained?.owner); retained = undefined; return
      }
      if (!next.ownerCurrent()) {
        revokeOwner(retained?.owner); retained = undefined; throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
      }
    } catch (error) { revokeOwner(retained?.owner); retained = undefined; throw error }
    // An obsolete request cannot borrow pixels, but does not revoke its still
    // synchronized document owner. The next request gets a fresh context.
    checkRequest(next)
    let resourceOwner: DecodedImageOwner | undefined
    if (next.resourceOwner) {
      try { if(decodedImageScope(next.resourceOwner,next.settings)===next.scope)resourceOwner=next.resourceOwner }
      catch { /* Unknown caller tokens cannot authorize cross-decoder reuse. */ }
    }
    const shared=retained&&resourceOwner&&retained.resourceOwner===resourceOwner&&
      retained.scope===next.scope&&retained.settings===next.settings
    const entry=retained&&residencyOwners.get(retained.owner)
    // Adopt the live snapshot's proof before querying the previous request's
    // lifetime. A lane switch expires requests, not immutable shared pixels.
    // A resource which was actually revoked is never revived by adoption.
    if(shared&&entry&&!entry.revoked)entry.current=next.ownerCurrent!
    if (retained && (!imageResidencyOwnerCurrent(retained.owner) || !shared&&retained.kernel !== next.kernel ||
        retained.scope !== next.scope || retained.settings !== next.settings)) {
      revokeOwner(retained.owner); retained = undefined
    }
    if (!retained) {
      const owner = Object.freeze({}) as ImageResidencyOwner
      residencyOwners.set(owner, { current: next.ownerCurrent!, revoked: false })
      retained = { owner, kernel: next.kernel, scope: next.scope, settings: next.settings, resourceOwner }
    }
    return retained.owner
  })
  const windows=new Map<string,Map<string,string>>()
  const grids=new Map<string,Map<string,string>>()
  const uriIds=new Map<string,number>()
  const bandUnsupported=new Set<string>()
  let nextUriId=0
  let nextGridId=0
  let windowScope=''
  const scopeUriId=(scope:string,uri:string)=>{
    if(windowScope!==scope){windows.clear();grids.clear();uriIds.clear();bandUnsupported.clear();windowScope=scope}
    let id=uriIds.get(uri)
    if(id===undefined){
      if(uriIds.size>=64)uriIds.delete(uriIds.keys().next().value!)
      id=++nextUriId;uriIds.set(uri,id)
    }
    return id
  }
  const projectionIds = new WeakMap<Float32Array, number>()
  let nextProjectionId = 0
  const projectGaussian = (uri: string, pixels: Float32Array, output: Rect, parameters: string, project: () => Float32Array) => {
    const next = context()
    const current = () => {
      checkRequest(next)
      if (next.ownerCurrent && !next.ownerCurrent()) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
    }
    current()
    // Only the canonical decoded pixels of this worker-owned source can
    // anchor a projection. Each result shares the decoded image byte limit.
    // The decoded allocation's identity keeps the data URI out of each key.
    const source = cache.get(next.scope, 'f:' + sourceBitmapPayload(uri))
    if (source?.data !== pixels) return project()
    let id = projectionIds.get(pixels)
    if (id === undefined) {
      id = ++nextProjectionId
      projectionIds.set(pixels, id)
    }
    const key = `gaussian:${id}:${parameters}`
    const hit = cache.get(next.scope, key)
    if (hit?.width === output.w && hit.height === output.h && hit.data instanceof Float32Array) return hit.data
    const data = project()
    current()
    cache.set(next.scope, key, { width: output.w, height: output.h, data })
    return data
  }
  return Object.assign(load,{projectGaussian,straightSrgb8:(uri:string)=>{
    const next=context(),current=()=>{checkRequest(next);if(next.ownerCurrent&&!next.ownerCurrent())throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)}
    current();cache.begin(next.scope);uri=sourceBitmapPayload(uri)
    const key='straight-srgb8:'+uri,hit=cache.get(next.scope,key)
    if(hit?.data instanceof Uint8Array)return {width:hit.width,height:hit.height,bytes:hit.data}
    if(uri.startsWith('data:image/jpeg;base64,')){
      const value=source_jpeg_srgb8(uri)
      if(!value.length)return
      const info=new DataView(value.buffer,value.byteOffset,value.byteLength),width=info.getUint32(0,true),height=info.getUint32(4,true)
      const bytes=value.subarray(8);if(bytes.length!==width*height*4)throw Error('Incomplete source JPEG')
      current();cache.set(next.scope,key,{width,height,data:bytes});return {width,height,bytes}
    }
    if(!uri.startsWith('data:image/png;base64,'))return
    try{
      const rows=nativeImageRows(uri,next.settings,current)
      try{
        const bytes=rows.straightSrgb8()
        if(!bytes.length)return
        if(bytes.length!==rows.width*rows.height*4)throw Error('Incomplete straight PNG')
        current();cache.set(next.scope,key,{width:rows.width,height:rows.height,data:bytes})
        return {width:rows.width,height:rows.height,bytes}
      }finally{rows.dispose()}
    }catch(e){if(!isPngRowFallbackError(e))throw e}
  },sampleWindow:(uri:string,dims:readonly number[],window:Rect)=>{
    const next=context()
    const current=()=>{checkRequest(next);if(next.ownerCurrent&&!next.ownerCurrent())throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)}
    current();cache.begin(next.scope);uri=sourceBitmapPayload(uri)
    const uriId=scopeUriId(next.scope,uri)
    let keys=windows.get(uri)
    if(!keys){if(windows.size>=64)windows.delete(windows.keys().next().value!);keys=new Map();windows.set(uri,keys)}
    const suffix=[window.x,window.y,window.w,window.h].join('/')
    let key=keys.get(suffix)
    if(!key){if(keys.size>=64)keys.delete(keys.keys().next().value!);key='window:'+uriId+'#'+suffix;keys.set(suffix,key)}
    const cached=cache.get(next.scope,key)
    if(cached?.data instanceof Float32Array)return cached.data
    const full=cache.get(next.scope,'f:'+uri)
    let pixels:Float32Array|undefined
    if(full?.data instanceof Float32Array)
      pixels=copySourceWindow({width:full.width,height:full.height,pixels:full.data},window)
    let bandUsed=false
    if(!pixels && uri.startsWith('data:image/png;base64,')){
      const width=dims[0],height=dims[1]
      // Size straight-sRGB8 bands to ~12-15% of the decoded cache so a full
      // viewport of adjacent tile rows keeps all active bands resident without
      // thrashing full PNG re-decodes across tile columns.
      const maxBandPixels=Math.min(2_097_152,Math.floor((cache.limit*0.15)/4))
      let bandRows=width>0?Math.min(height,Math.floor(maxBandPixels/width)):0
      if(bandRows>=64 && bandRows<height)bandRows=Math.floor(bandRows/64)*64
      const firstBand=bandRows>0?Math.floor(window.y/bandRows):0
      const lastBand=bandRows>0?Math.floor((window.y+window.h-1)/bandRows):0
      if(bandRows>0 && lastBand-firstBand<=3 && !bandUnsupported.has(uri)){
        try{
          const assembled=firstBand===lastBand?undefined:new Float32Array(window.w*window.h*4)
          let outOffset=0,bandOk=true
          for(let b=firstBand;b<=lastBand;b++){
            const bandY=b*bandRows,bandH=Math.min(bandRows,height-bandY)
            const bandKey=`png-band:${uriId}:${bandY}:${bandH}`
            let bandEntry=cache.get(next.scope,bandKey)
            let bandBytes=bandEntry?.data instanceof Uint8Array && bandEntry.width===width && bandEntry.height===bandH ? bandEntry.data : undefined
            if(!bandBytes){
              const rows=nativeImageRows(uri,next.settings,current)
              try{
                if(rows.width!==width||rows.height!==height)throw Error('Source image dimensions changed')
                const decoded=rows.straightSrgb8Band(bandY,bandH)
                if(!decoded.length){
                  if(bandUnsupported.size>=64)bandUnsupported.delete(bandUnsupported.values().next().value!)
                  bandUnsupported.add(uri);bandOk=false;break
                }
                if(decoded.length!==width*bandH*4)throw Error('Incomplete PNG band')
                current()
                cache.set(next.scope,bandKey,{width,height:bandH,data:decoded})
                bandBytes=decoded
              }finally{rows.dispose()}
            }
            const subY=Math.max(window.y,bandY)
            const subEnd=Math.min(window.y+window.h,bandY+bandH)
            const subH=subEnd-subY
            const part=srgb8_band_window(bandBytes,width,bandH,window.x,subY-bandY,window.w,subH,next.settings)
            if(assembled){assembled.set(part,outOffset);outOffset+=part.length}
            else pixels=part
          }
          if(bandOk && assembled)pixels=assembled
          if(bandOk && pixels)bandUsed=true
        }catch(e){
          if(!isPngRowFallbackError(e))throw e
        }
      }
      if(!pixels){
        try{
          const rows=nativeImageRows(uri,next.settings,current)
          try{
            if(rows.width!==dims[0]||rows.height!==dims[1])throw Error('Source image dimensions changed')
            pixels=rows.linearWindow(window.x,window.y,window.w,window.h)
          }finally{rows.dispose()}
        }catch(e){
          if(!isPngRowFallbackError(e))throw e
        }
      }
    }
    if(!pixels){
      const image=load(uri,false,0)
      try{pixels=copySourceWindow(image,window)}finally{if('dispose' in image)image.dispose?.()}
    }
    current()
    // Avoid letting large float32 windows (>1 MiB) evict the straight-sRGB8 PNG
    // bands they were cheaply reconstructed from (~1ms vs ~400ms PNG re-decode).
    if(!bandUsed || pixels.byteLength<=1_048_576){
      cache.set(next.scope,key,{width:window.w,height:window.h,data:pixels})
    }
    return pixels
  },sampleGrid:(uri:string,dims:readonly number[],xs:readonly number[],ys:readonly number[])=>{
    const next=context()
    const current=()=>{checkRequest(next);if(next.ownerCurrent&&!next.ownerCurrent())throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)}
    current();cache.begin(next.scope);uri=sourceBitmapPayload(uri)
    const width=dims[0],height=dims[1],gw=xs.length,gh=ys.length
    if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||
        !gw||!gh||gw*gh>2_097_152)return
    for(let i=0;i<gw;i++)if(!Number.isSafeInteger(xs[i])||xs[i]<0||xs[i]>=width)return
    for(let i=0;i<gh;i++)if(!Number.isSafeInteger(ys[i])||ys[i]<0||ys[i]>=height)return
    const uriId=scopeUriId(next.scope,uri)
    let keys=grids.get(uri)
    if(!keys){if(grids.size>=64)grids.delete(grids.keys().next().value!);keys=new Map();grids.set(uri,keys)}
    const sig=`${xs.join(',')}|${ys.join(',')}`
    let key=keys.get(sig)
    if(!key){if(keys.size>=64)keys.delete(keys.keys().next().value!);key=`grid:${uriId}#${++nextGridId}`;keys.set(sig,key)}
    const cached=cache.get(next.scope,key)
    if(cached?.data instanceof Float32Array && cached.width===gw && cached.height===gh)return cached.data
    const full=cache.get(next.scope,'f:'+uri)
    let pixels:Float32Array|undefined
    if(full?.data instanceof Float32Array && full.width===width && full.height===height){
      pixels=new Float32Array(gw*gh*4)
      for(let yi=0;yi<gh;yi++){
        const srcRow=ys[yi]*width,dstRow=yi*gw
        for(let xi=0;xi<gw;xi++){
          const s=(srcRow+xs[xi])*4,d=(dstRow+xi)*4
          pixels[d]=full.data[s];pixels[d+1]=full.data[s+1];pixels[d+2]=full.data[s+2];pixels[d+3]=full.data[s+3]
        }
      }
    }else if(uri.startsWith('data:image/png;base64,')){
      try{
        const rows=nativeImageRows(uri,next.settings,current)
        try{
          if(rows.width!==width||rows.height!==height)throw Error('Source image dimensions changed')
          const out=rows.linearGrid(Uint32Array.from(xs),Uint32Array.from(ys))
          if(out.length!==gw*gh*4)throw Error('Incomplete PNG sparse grid')
          pixels=out
        }finally{rows.dispose()}
      }catch(e){
        if(!isPngRowFallbackError(e))throw e
      }
    }
    if(!pixels)return
    current()
    cache.set(next.scope,key,{width:gw,height:gh,data:pixels})
    return pixels
  }})
}

/** One request's optional persistent reads. The exact compiler owns dependency
 * selection (including clip/effect/backdrop sources); no geometry is culled here.
 * Cache values remain immutable and eviction releases only our reference. */
export class SceneImageHydration {
  private attempted = new Set<string>()
  private keyBytes = 0
  private readBytes = 0
  private unavailable = false
  private pending = Promise.resolve()
  constructor(private cache: DecodedImageCache, private context: ImageContext,
    private persistence: ImagePersistence, private ownerCurrent: () => boolean,
    private requestCurrent: () => boolean = () => true,
    private limits = { entries: 1024, keyBytes: 4 * 1024 * 1024, readBytes: cache.limit }) {}

  hydrate(scene: GpuScene, current = this.requestCurrent, uploaded?: (uri: string) => boolean): Promise<void> {
    // A request can have multiple consumers, but never duplicates an in-flight
    // read or holds more than one persisted payload at a time.
    const task = this.pending.then(() => this.run(scene, current, uploaded))
    this.pending = task.catch(() => {})
    return task
  }
  private async run(scene: GpuScene, current: () => boolean, uploaded?: (uri: string) => boolean) {
    const check = () => {
      if (!this.ownerCurrent() || !current()) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
    }
    check()
    const { scope, settings } = this.context
    this.cache.begin(scope)
    if (this.unavailable) return
    const variant = scene.floatCompositing || scene.colorManagement ? 'linear' : 'byte'
    for (const uri of sceneIndex(scene).images) {
      check()
      const key = `${variant === 'byte' ? 'b' : 'f'}:${uri}`
      if (this.cache.get(scope, key) || this.attempted.has(key) || uploaded?.(uri)) continue
      // Long/invalid sources are still validated by the renderer. Skipping
      // optional acceleration must not become a different source-error policy.
      if (uri.length >= 2_000_000 || !EMBEDDED_RASTER_URI_PREFIX.test(uri)) continue
      const bytes = key.length * 2 + 128
      if (this.attempted.size >= this.limits.entries || bytes > this.limits.keyBytes - this.keyBytes ||
          this.readBytes >= this.limits.readBytes) return
      this.attempted.add(key); this.keyBytes += bytes
      // A full decoded plane that cannot fit either allowance cannot be
      // restored. Native decoding still validates the actual stream.
      if (scene.sourceImageDisplay) {
        const size = sourceBitmapDimensions(uri)
        if (size && size[0] * size[1] * (variant === 'linear' ? 16 : 4) >
            Math.min(this.cache.limit, this.limits.readBytes - this.readBytes)) continue
      }
      let persistentKey: string | undefined
      try { persistentKey = await this.persistence.key(uri, variant, settings) } catch { /* Cache miss. */ }
      check()
      if (!persistentKey) { this.unavailable = true; return }
      let record: DecodedImage | undefined
      try { record = await this.persistence.read(persistentKey) } catch { /* Cache miss. */ }
      check()
      // Charge every returned typed payload, including wrong-variant records,
      // before admission. Malformed records rejected inside persistence remain
      // bounded by the separate request-count cap. This is not a guarantee on
      // IndexedDB's internal clone allocation, which precedes our validation.
      if (record?.data instanceof Uint8Array || record?.data instanceof Float32Array) {
        const readBytes = record.data.buffer.byteLength
        if (readBytes > this.limits.readBytes - this.readBytes) { this.readBytes = this.limits.readBytes; return }
        this.readBytes += readBytes
      }
      if (!validDecodedImage(record) || !(variant === 'byte' ? record.data instanceof Uint8Array : record.data instanceof Float32Array)) continue
      this.cache.set(scope, key, record)
    }
  }
}
import {copySourceWindow} from './gpu/source-image-window'
import type {Rect} from './gpu/types'
