import { recordCpuQuality, type CpuDisplayQuality } from './cpu-display-quality'
import { KERNEL_ERROR_CODES } from './error-codes'
import { markRenderFailure } from './render-failure-telemetry'
import type { PreparationStateReceiptV1 } from './preparation-state'
import { VectorEngine, unpack_native_pose_packet } from '../generated/design-kernel/design_kernel'
import { blank } from '../model'
import type { PaintDamage } from './paint-damage'
import { renderCpuFrame } from './cpu-frame'
import { PreparationChannel, type PreparationMethod } from './preparation-channel'
import { bindContentOwner, pixelSourceContract } from './gpu/page-background'
import { FrameResources } from './gpu/frame-resources'
import { decodeScenePacket, copyScenePacket, CompiledScenePacket, type CurveArenaSlot } from './gpu/scene-packet'
import { PreparedPacket, waitForPacket } from './prepared-packet'
import { canRebuildImageDecoder } from './image-decode-recovery'
import { decodeHostFontPayload, resolveHostFontPayload, type HostFontSource } from './host-font-resolver'
import type { DocumentPatch } from '../document-patch'
export type { HostFontSource } from './host-font-resolver'
export type NativeSourceIdentity={documentId:string;pageId:string;stageId:string;nodes:number}
/** Motion registers curve blocks. Native translation releases can reuse
 * blocks held by this receiver, with the inline route for a cold scope. */
export type ScenePacketTransport = 'exact' | 'curves' | 'inline-lz4' | 'confirmed-curves'
function sceneTransport(transport: boolean | ScenePacketTransport | undefined): ScenePacketTransport {
  if (transport === true || transport === 'curves') return 'curves'
  if (transport === 'inline-lz4' || transport === 'confirmed-curves') return transport
  return 'exact'
}

/** Host platform fallback faces are transferred once per session without
 * permanently pinning the multi-MB JSON payload in a WeakMap. Concurrent lanes
 * share only the in-flight request; once settled, the transfer string is
 * immediately eligible for GC, and empty ('[]') hosts are remembered cleanly. */
const hostPlatformFontInFlight = new WeakMap<PreparationChannel, Promise<string>>()
const hostPlatformFontsEmpty = new WeakSet<PreparationChannel>()
function hostPlatformFontPayload(preparation: PreparationChannel): Promise<string> {
  if (hostPlatformFontsEmpty.has(preparation)) return Promise.resolve('[]')
  let payload = hostPlatformFontInFlight.get(preparation)
  if (!payload) {
    payload = preparation.request('canvas', 'host_platform_fonts_v1').then(reply => {
      const json = reply.value instanceof Uint8Array ? decodeHostFontPayload(reply.value, 'platform') : undefined
      if (json === undefined) throw Error('HOST_PLATFORM_FONTS_UNAVAILABLE')
      if (json === '[]') hostPlatformFontsEmpty.add(preparation)
      return json
    })
    hostPlatformFontInFlight.set(preparation, payload)
    void payload.finally(() => {
      if (hostPlatformFontInFlight.get(preparation) === payload) {
        hostPlatformFontInFlight.delete(preparation)
      }
    }).catch(() => {})
  }
  return payload
}

/** The GPU worker keeps only the image decoder on its synchronous boundary.
 * Document/layout/geometry work lives in the preparation worker. CPU-only hosts
 * keep their existing local engine; the same async facade serves both paths. */
export class RenderKernel {
  compileStats?:Record<string,unknown>
  documentForks = 0
  private documentLoadForked = false
  get lastDocumentLoadWasForked() { return this.documentLoadForked }
  private settings = 'null'
  private encodedSrgb = false
  private assetLease = { users: 1, platformFontsInstalled: false }
  private imageMips = false
  imageDecodeRecoveries = 0
  private resources = new FrameResources()
  private contentOwner:object = {}
  /** Worker-private identity bound to compiled pixel sources; never on wire. */
  get contentIdentity() { return this.contentOwner }
  private revision = 0
  private pendingMutations = 0
  private pendingPackets = new Map<string, { revision: number; bytes: Promise<Uint8Array>; shared: boolean }>()
  packetCoalesced = 0
  get preparationStateReceipt() { return this.preparation?.currentReceipt(this.lane) }
  supportsDocumentDerivation() {
    if (import.meta.env.VITE_DESIGN_DOCUMENT_DERIVATION === '0') return Promise.resolve(false)
    return this.preparation?.supportsDerivation() ?? Promise.resolve(false)
  }
  supportsAcknowledgedPatches() {
    if (import.meta.env.VITE_DESIGN_DOCUMENT_DERIVATION === '0') return Promise.resolve(false)
    return this.preparation?.supportsGuardedPatch() ?? Promise.resolve(false)
  }
  async derive_document_v1(baseReceipt: PreparationStateReceiptV1) {
    if (this.lane !== 'interaction' || !this.preparation || !await this.supportsDocumentDerivation()) throw Error('DERIVATION_UNSUPPORTED')
    const expectedTarget = this.preparationStateReceipt ?? null
    this.contentOwner={}; this.revision++; this.pendingMutations++; this.pendingPackets.clear(); this.resources.clear()
    try {
      await this.call('derive_document_v1', [{ operationId: this.preparation.nextDerivationOperation(), baseReceipt,
        target: 'interaction', expectedTarget, delta: [] }])
      if (!this.preparationStateReceipt) throw Error('DERIVATION_RECEIPT_MISSING')
    } finally { this.pendingMutations-- }
  }
  get canPrepareConcurrently() { return !!this.preparation }
  /** The render queue has drained this lane. A sibling may still own its
   * shared decoder, so free WASM only after releasing the last lease. */
  dispose() {
    this.contentOwner = {}
    this.pendingPackets.clear()
    this.resources.clear()
    if (--this.assetLease.users === 0) this.assets.free()
  }
  get frameResourceHits() { return this.resources.hits }
  get frameResourceBytes() { return this.resources.bytes }
  private localFontsInstalled = false
  private remoteLocalFontsInstalled = false
  constructor(private assets: VectorEngine, private lane: string, private preparation?: PreparationChannel, private hostFonts?: HostFontSource) {
    if(!preparation)assets.bind_frame_scene_scope(crypto.randomUUID())
  }
  /** Native/worker preparation owns documents independently. Only its local
   * image-only decoder may be shared after the render worker proves a common
   * immutable resource owner. A settings change copies this decoder owner,
   * never mutates the other lane's colour configuration. */
  shareImageDecoder(source: RenderKernel): boolean {
    if (!this.preparation || this.preparation !== source.preparation || this === source ||
        this.settings !== source.settings || this.encodedSrgb !== source.encodedSrgb ||
        this.imageMips !== source.imageMips) return false
    if (this.assets === source.assets) return true
    if (--this.assetLease.users === 0) this.assets.free()
    this.assets = source.assets
    this.assetLease = source.assetLease
    this.assetLease.users++
    return true
  }
  /** The image-only decoder carries the document's explicit encoded-sRGB
   * declaration so preparation lanes admit the same 16-bit sources as the
   * authoring engine. The receipt belongs to colour semantics, not authored
   * content; all other image admission stays on the blank document's defaults. */
  private imageDecoderDocument() {
    const colorManagement = JSON.parse(this.settings) || undefined
    const encodedSrgb = this.encodedSrgb && !colorManagement
    const document: Record<string, unknown> = { ...blank(),
      schemaVersion: colorManagement ? 3 : encodedSrgb ? 4 : 2,
      rasterProfile: colorManagement ? 'figma' : 'analytic', colorManagement }
    if (encodedSrgb) document.designSystem = { sketchContainers: { sketchDocumentColorSpace: 1 } }
    return JSON.stringify(document)
  }
  private detachImageDecoder() {
    if (this.assetLease.users === 1) return
    this.assetLease.users--
    this.assetLease = { users: 1, platformFontsInstalled: false }
    this.assets = new VectorEngine()
    this.assets.set_image_mips(this.imageMips)
    this.assets.load_document(this.imageDecoderDocument())
  }
  private decodeImage<T>(uri:string,decode:(assets:VectorEngine)=>T):T {
    try{return decode(this.assets)}catch(error){
      // Only the image-only engine is replaceable. A CPU engine also owns the
      // authored document and must never be reset by an asset decode failure.
      if(!this.preparation||!canRebuildImageDecoder(error,uri))throw error
      const next=new VectorEngine()
      try{
        next.set_image_mips(this.imageMips)
        next.load_document(this.imageDecoderDocument())
      }catch(failure){next.free();throw failure}
      const previous=this.assets,lease=this.assetLease
      this.assets=next;this.assetLease={users:1,platformFontsInstalled:false}
      if(--lease.users===0)previous.free()
      // One exact retry, with the same bytes, mip and colour policy. A genuine
      // malformed image still fails, and another lane keeps its old decoder.
      const value=decode(next);this.imageDecodeRecoveries++;return value
    }
  }
  async initialize(mips: boolean, font?: Uint8Array) {
    this.detachImageDecoder()
    this.imageMips = mips
    this.assets.set_image_mips(mips)
    if (this.preparation) await this.call('initialize', [mips])
    else if (font) this.assets.load_font(font)
  }
  private async call<T>(method: Exclude<PreparationMethod, 'warm_resources' | 'reset_interaction_document'>, args: unknown[] = [], signal?: AbortSignal, quality?: CpuDisplayQuality): Promise<T> {
    try {
    if (this.preparation) {
      const reply = await this.preparation.request(this.lane, method, args, signal)
      if(reply.compileStats)this.compileStats=reply.compileStats
      if (reply.documentFork) this.documentForks++
      if (method === 'load_document') this.documentLoadForked = reply.documentFork === true && !!reply.stateReceipt
      const encodedSrgb = reply.encodedSrgb === true
      if (reply.settings !== undefined &&
          (reply.settings !== this.settings || encodedSrgb !== this.encodedSrgb)) {
        this.settings = reply.settings
        this.encodedSrgb = encodedSrgb
        this.detachImageDecoder()
        this.assets.load_document(this.imageDecoderDocument())
      }
      const { unpackedPoseBytes: size, packedPoseSplit: split } = reply
      if (size !== undefined || split !== undefined) {
        if (method !== 'compile_gpu_packet' || this.lane !== 'interaction' || size === undefined ||
            !(reply.value instanceof Uint8Array) || !Number.isSafeInteger(size) ||
            size < 262_144 || size > 33_554_432 || reply.value.length >= size ||
            (split !== undefined && (args[1] !== 2 || !Number.isSafeInteger(split) ||
              split <= 0 || split >= reply.value.length)))
          throw Error('Invalid packed native pose reply')
        return unpack_native_pose_packet(reply.value, size, split) as T
      }
      if (method === 'render_cpu_frame') recordCpuQuality(quality, reply.cpuFrameMode)
      return reply.value as T
    }
    if (method === 'load_source_snapshot' || method === 'source_hit' || method === 'host_fonts_v1' ||
        method === 'host_platform_fonts_v1') throw Error('NATIVE_SOURCE_UNSUPPORTED')
    if (method === 'derive_document_v1' || method === 'preparation_capabilities_v1') throw Error('DERIVATION_UNSUPPORTED')
    if (method === 'render_cpu_frame') return renderCpuFrame(this.assets, args[0] as string, args[1] as PaintDamage | undefined) as T
    if (method === 'initialize') return undefined as T
    const result = (this.assets[method] as (...args: any[]) => unknown).apply(this.assets, args)
    this.settings = this.assets.color_settings()
    return result as T
    } catch (error) {
      const stage = method === 'load_document' || method === 'load_source_snapshot' || method === 'initialize' ? 2 : method === 'derive_document_v1' ? 3 :
        method === 'apply_document_patch_with_damage' || method === 'apply_interaction_transforms' || method === 'interaction_pose_damage' ? 4 :
        method === 'compile_gpu_packet' ? 5 :
        ['render_linear','render_png','render_color_png','render_region_png','render_cpu_frame'].includes(method) ? 7 : 0
      throw markRenderFailure(error, { failureStage: stage })
    }
  }
  private applyLocalFontsToAssets(json: string, isPlatform = false) {
    const install = (this.assets as { load_local_fonts?(value: string): number }).load_local_fonts
    if (typeof install !== 'function') return
    if (this.preparation) this.detachImageDecoder()
    try {
      const count = install.call(this.assets, json)
      if (!isPlatform) {
        this.localFontsInstalled = Number(count) > 0 || (json !== '[]' && json.trim() !== '[]' && count === undefined)
      }
    } catch {
      try { install.call(this.assets, '[]') } catch { /* Best-effort reset on malformed optional font payload. */ }
      if (!isPlatform) this.localFontsInstalled = false
    }
  }
  async load_document(value: string, localFonts?: Uint8Array | string | null) {
    this.documentLoadForked = false
    this.contentOwner={}; this.revision++; this.pendingMutations++; this.pendingPackets.clear(); this.resources.clear()
    const revision = this.revision, owner = this.contentOwner
    try {
      const resolvedLocalFonts = !this.preparation?.hostFonts
        ? (localFonts !== undefined ? decodeHostFontPayload(localFonts) : await resolveHostFontPayload(value, this.hostFonts))
        : undefined
      if (this.preparation && !this.preparation.hostFonts && (resolvedLocalFonts !== undefined || this.remoteLocalFontsInstalled)) {
        const remotePayload = resolvedLocalFonts ?? '[]'
        await this.call<void>('load_document', [value, remotePayload])
        this.remoteLocalFontsInstalled = remotePayload !== '[]' && remotePayload.trim() !== '[]'
      } else {
        await this.call<void>('load_document', [value])
      }
      await this.installDocumentHostFonts(revision, owner, resolvedLocalFonts)
    }
    finally { this.pendingMutations-- }
  }
  /** Each document resolves or replaces its own host faces. A completed
   * install is never reused across document owners: switching documents issues
   * `host_fonts_v1` (or runs `hostFonts`) again and clears stale WASM faces. */
  private async installDocumentHostFonts(revision: number, owner: object, resolvedLocalFonts?: string): Promise<void> {
    if (!this.preparation) {
      if (this.revision !== revision || this.contentOwner !== owner) return
      if (resolvedLocalFonts !== undefined) this.applyLocalFontsToAssets(resolvedLocalFonts)
      else this.applyLocalFontsToAssets('[]')
      return
    }
    if (!this.preparation.hostFonts) return
    try {
      const needsPlatform = !this.assetLease.platformFontsInstalled && !hostPlatformFontsEmpty.has(this.preparation)
      // Pipeline platform + document host-font IPC requests concurrently while
      // preserving deterministic request & install ordering (platform before doc).
      const platformPromise = needsPlatform
        ? hostPlatformFontPayload(this.preparation).catch(() => undefined)
        : undefined
      const docPromise = this.preparation.request(this.lane, 'host_fonts_v1')
      const [platform, reply] = await Promise.all([platformPromise, docPromise])
      if (this.revision !== revision || this.contentOwner !== owner) return
      if (needsPlatform && platform !== undefined) {
        try {
          if (platform !== '[]') this.applyLocalFontsToAssets(platform, true)
          this.assetLease.platformFontsInstalled = true
        } catch {
          // Continue loading the authored document's faces. A later document
          // can retry the platform set once the renderer's owner changes.
        }
      }
      const json = reply.value instanceof Uint8Array ? decodeHostFontPayload(reply.value) : undefined
      if (json !== undefined) {
        if (json !== '[]' || this.localFontsInstalled) this.applyLocalFontsToAssets(json)
      } else if (this.localFontsInstalled) {
        this.applyLocalFontsToAssets('[]')
      }
    } catch {
      if (this.localFontsInstalled && this.revision === revision && this.contentOwner === owner) {
        this.applyLocalFontsToAssets('[]')
      }
    }
  }
  async load_source_snapshot(token:string):Promise<NativeSourceIdentity> {
    if(this.lane!=='canvas'||!this.preparation||!await this.preparation.supportsNativeSource())throw Error('NATIVE_SOURCE_UNSUPPORTED')
    this.contentOwner={};this.revision++;this.pendingMutations++;this.pendingPackets.clear();this.resources.clear()
    const revision=this.revision,owner=this.contentOwner
    try {
      const identity=await this.call<NativeSourceIdentity>('load_source_snapshot',[token])
      if(!identity||['documentId','pageId','stageId'].some(key=>typeof identity[key as keyof NativeSourceIdentity]!=='string')||
        !Number.isSafeInteger(identity.nodes)||identity.nodes<1||!this.preparationStateReceipt)throw Error('Invalid native source identity')
      await this.installDocumentHostFonts(revision, owner)
      return identity
    }finally{this.pendingMutations--}
  }
  async apply_document_patch_with_damage(value: string, expectedBaseReceipt?: PreparationStateReceiptV1,
    expandedBitmapPatch?: DocumentPatch, requestAnalyticScale?: number) {
    if (expectedBaseReceipt && !await this.supportsAcknowledgedPatches()) throw Error('PATCH_GUARD_UNSUPPORTED')
    const compact = !!expandedBitmapPatch && !!await this.preparation?.supportsBitmapRotationPatch()
    const patch = expandedBitmapPatch && !compact ? JSON.stringify(expandedBitmapPatch) : value
    const analyticDisplayDamage = !expandedBitmapPatch && requestAnalyticScale !== undefined &&
      !!await this.preparation?.supportsBitmapRotationPatch() ? requestAnalyticScale : undefined
    const options = { ...(expectedBaseReceipt ? { expectedBaseReceipt } : {}), ...(compact ? { bitmapRotation: true } : {}),
      ...(analyticDisplayDamage ? { analyticDisplayDamage } : {}) }
    const previousPixelOwner=this.contentOwner
    this.contentOwner={}; this.revision++; this.pendingMutations++; this.pendingPackets.clear(); this.resources.invalidate()
    const mutationRevision=this.revision
    try {
      const result = await this.call<string>('apply_document_patch_with_damage',
        expectedBaseReceipt || compact || analyticDisplayDamage ? [patch, options] : [patch])
      let samePixels=false
      try{
        const damage=JSON.parse(result) as PaintDamage
        samePixels=damage.full===false&&damage.bounds==null&&(!damage.rects||Array.isArray(damage.rects)&&damage.rects.length===0)&&
          Object.keys((JSON.parse(patch) as {fields?:object}).fields||{}).every(key=>key==='name')
      }catch{ /* An unavailable optional proof never authorizes pixel reuse. */ }
      // Native no-paint proof can preserve existing pixels across names and
      // inert node metadata. Keep transport revisions/resources independent;
      // document identity, page structure and render-policy fields still revoke
      // this owner, even when an older backend reports no visible damage.
      if(this.revision===mutationRevision&&this.pendingMutations===1&&samePixels)
        this.contentOwner=previousPixelOwner
      return result
    } catch (error) { this.resources.invalidate(); throw error }
    finally { this.pendingMutations-- }
  }
  async compile_gpu_packet(options: string, signal?: AbortSignal) {
    return this.compileOwned(options,signal,(bytes,shared)=>shared?copyScenePacket(bytes):bytes)
  }
  private async compileOwned<T>(options:string,signal:AbortSignal|undefined,own:(bytes:Uint8Array,shared:boolean)=>T,transport: boolean | ScenePacketTransport = false, sceneConsumer = false, arena?: CurveArenaSlot, parsedOptions?: Record<string, unknown>):Promise<T> {
    if (signal?.aborted) throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
    const mode = sceneTransport(transport)
    const renderOptions = parsedOptions ?? JSON.parse(options)
    const childLists = !!this.preparation && sceneConsumer && renderOptions.gpuAnalyticRegions === true
    // Raw packet consumers keep their original wire format. Only the scene
    // reader that can resolve child-table leases advertises this capability.
    const requestKey = childLists ? 'child-lists:' + options : options
    // Curve reuse and inline compression both depend on this lease. They cannot
    // share an in-flight exact packet that was built for a different acknowledgement.
    const enabled = !!this.preparation && mode === 'exact'
    const revision = this.revision
    const pending = enabled && !this.pendingMutations ? this.pendingPackets.get(requestKey) : undefined
    if (pending?.revision === revision) {
      this.packetCoalesced++
      pending.shared = true
      // The first consumer may transfer or mutate its packet immediately.
      // Each waiter needs independent ownership, including before cache admission.
      return own(await waitForPacket(pending.bytes, signal),true)
    }
    const entry = { revision, bytes: this.compileFrame(renderOptions, revision, signal, mode, childLists, enabled ? undefined : arena), shared: false }
    // A cancellable physical compile cannot be the shared owner of an exact
    // request (or another preview owner). Only noncancellable jobs are shared.
    if (enabled && !this.pendingMutations && !signal) this.pendingPackets.set(requestKey, entry)
    // Only shared requests need an extra private copy. Never let an old
    // completion remove a newer revision's request under the same key.
    let value: T
    try { const result = await entry.bytes; value = own(result,entry.shared) }
    finally { if (this.pendingPackets.get(requestKey) === entry) this.pendingPackets.delete(requestKey) }
    return value
  }
  /** A packet may wait outside GPU ownership only with this version receipt.
   * Its bytes have one consumer and admission rechecks the kernel epoch. */
  async prepare_gpu_packet(options: string, signal?: AbortSignal): Promise<PreparedPacket> {
    if (this.pendingMutations) throw Error('DOCUMENT_PREPARATION_PENDING')
    const revision = this.revision, settings = this.settings
    const bytes = await this.compile_gpu_packet(options, signal)
    const current = () => revision === this.revision && !this.pendingMutations && settings === this.settings
    if (!current()) throw Error('STALE_PREPARED_PACKET')
    return new PreparedPacket({ lane: this.lane, revision, options, settings }, bytes, current, signal)
  }
  async prepare_gpu_scene(options: string, signal?: AbortSignal, transport: boolean | ScenePacketTransport = false, arena?: CurveArenaSlot, parsedOptions?: Record<string, unknown>): Promise<PreparedPacket<CompiledScenePacket>> {
    if(this.pendingMutations)throw Error('DOCUMENT_PREPARATION_PENDING')
    const revision=this.revision,settings=this.settings
    const scene=await this.compileOwned(options,signal,(bytes,shared)=>CompiledScenePacket.from(bytes,shared),transport,true,arena,parsedOptions)
    const current=()=>revision===this.revision&&!this.pendingMutations&&settings===this.settings
    if(!current())throw Error('STALE_PREPARED_PACKET')
    return new PreparedPacket({lane:this.lane,revision,options,settings},scene,current,signal)
  }
  async interaction_pose_damage(value: string) {
    if (this.lane !== 'interaction') throw Error('Transform-only updates require the interaction lane')
    return await this.call<string>('interaction_pose_damage', [value])
  }
  async apply_interaction_transforms(value: string) {
    if (this.lane !== 'interaction') throw Error('Transform-only updates require the interaction lane')
    this.contentOwner={}; this.revision++; this.pendingMutations++; this.pendingPackets.clear(); this.resources.invalidate()
    try { return await this.call<boolean>('apply_interaction_transforms', [value]) }
    finally { this.pendingMutations-- }
  }
  private async compileFrame(options: Record<string, unknown>, revision:number, signal:AbortSignal | undefined, transport: ScenePacketTransport, childLists: boolean, arena?: CurveArenaSlot) {
    const lease=this.resources.capture(),owner=this.contentOwner
    try {
      const acknowledgement = lease.acknowledgement
      const { clippedPoseEncoding, ...renderOptions } = options
      const isPoseLeaf = typeof renderOptions.gpuPoseLeaf === 'string' && renderOptions.gpuPoseLeaf.length > 0
      const clippedNativePose = !isPoseLeaf && this.preparation &&
        (clippedPoseEncoding === 'resources' || clippedPoseEncoding === 'inline')
      const reuseCurves = transport === 'curves' || transport === 'confirmed-curves' && this.resources.hasCurvePrograms
      const frameResources = isPoseLeaf
        ? { sceneLz4: true, curveU16: true, omitImages: true }
        : clippedNativePose
        ? { ...acknowledgement, curvePrograms: clippedPoseEncoding === 'resources', clippedPoseTransport: true, curveU16: true }
        : transport === 'exact' ? acknowledgement
        : { ...acknowledgement, sceneLz4: true, curveU16: true, ...(reuseCurves ? { curvePrograms: true } : {}) }
      const request=JSON.stringify({...renderOptions,frameResources:childLists && !isPoseLeaf ? { ...frameResources, childLists: true } : frameResources})
      // Advertise support for two independent LZ4 blocks on the clipped lane.
      const args = clippedNativePose ? [request, 2] : [request]
      const bytes=await this.call<Uint8Array>('compile_gpu_packet',args,signal)
      const scene=decodeScenePacket(
        bytes,
        isPoseLeaf ? undefined : (revision===this.revision&&!this.pendingMutations?this.resources:undefined),
        isPoseLeaf ? undefined : lease,
        isPoseLeaf ? undefined : arena,
      )
      bindContentOwner(scene,owner,pixelSourceContract(renderOptions))
      return bytes
    } finally {lease.release()}
  }
  render_linear(options: string) { return this.call<Float32Array>('render_linear', [options]) }
  render_png(options: string) { return this.call<Uint8Array>('render_png', [options]) }
  render_color_png(options: string, output: string) { return this.call<Uint8Array>('render_color_png', [options, output]) }
  render_region_png(options: string) { return this.call<Uint8Array>('render_region_png', [options]) }
  render_cpu_frame(options: string, damage?: PaintDamage, signal?: AbortSignal, quality?: CpuDisplayQuality) {
    return this.call<Uint8Array>('render_cpu_frame', [options, damage], signal, quality)
  }
  stats() { return this.call<string>('stats') }
  gpu_memory_breakdown() { return this.call<string>('gpu_memory_breakdown') }
  color_settings() { return this.settings }
  image_info(uri: string) { return this.decodeImage(uri,assets=>assets.image_info(uri)) }
  image_info_at_level(uri: string, level: number) { return this.decodeImage(uri,assets=>assets.image_info_at_level(uri, level)) }
  image_rgba8(uri: string) { return this.decodeImage(uri,assets=>assets.image_rgba8(uri)) }
  image_rgba8_at_level(uri: string, level: number) { return this.decodeImage(uri,assets=>assets.image_rgba8_at_level(uri, level)) }
  image_linear(uri: string) { return this.decodeImage(uri,assets=>assets.image_linear(uri)) }
  image_linear_at_level(uri: string, level: number) { return this.decodeImage(uri,assets=>assets.image_linear_at_level(uri, level)) }
}
