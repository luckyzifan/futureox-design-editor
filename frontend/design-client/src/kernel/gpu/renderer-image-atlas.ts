import { ReverseIndexMap } from './reverse-index-map'
import { sampledImageLevel } from '../image-codecs'
import { image_sampling_axes_placed, image_sampling_grid_placed } from '../../generated/design-kernel/design_kernel'
import { sourceBitmap } from '../../source-bitmap'
import { EMBEDDED_RASTER_URI_PREFIX } from '../../embedded-raster'
import type { ImageAdjust } from '../../model'
import { pngSourceDimensions, sourceBitmapDimensions } from '../image-row-source'
import { isFloatImageBudgetError } from './display-budget'
import { gpuDiagnosticsEnabled, recordGpuDiagnostic } from '../../../../design-desktop/src/render-terminal-diagnostics.mjs'
import { SurfaceAllocationSite, surfaceAllocationTag } from '../../../../design-desktop/src/render-surface-ledger.mjs'
import { exactFilterKey } from './horizontal-filter-cache'
import { adjustLinearPremultiplied, adjustRgba8Premultiplied, imageAdjustActive, imageAdjustLinearDomain, imageAdjustTag } from './image-adjust'
import { linearImageDimensionsSupported } from './linear-image-rows'
import { compactSourceAxes, hostedDenseByteFrame, readDenseSourceGrid, readDenseSourceGridBytes, readSourceGrid, readSourceWindow } from './source-bitmap-grid'
import { copySourceWindow, sourceImageWindow } from './source-image-window'
import {ATLAS_MAX_IMAGE, ATLAS_PAD, ATLAS_SIDE, isLevelKey, type AtlasPage, type Surface, type GpuRendererHost } from './renderer-surface-math'
import { rect, type GpuNode, type GpuScene, type GpuPaint, type Rect, type Texture } from './types'
function traceImageCache(fields: Record<string, number>) {
  // Optional tracing cannot change texture ownership or a failed transfer.
  try { recordGpuDiagnostic('cache', fields) } catch { /* isolated sink */ }
}

export function staticImageSourceDescriptor(this: GpuRendererHost, uri: string, level: number, intoAtlas: boolean, adjust?: ImageAdjust) {
    if (import.meta.env.VITE_DESIGN_STATIC_IMAGE_BLUR_CACHE !== '1' || level !== 0 || intoAtlas ||
      this.driver.name !== 'webgpu' || !this.driver.managed || this.driver.displayMath) return
    const policy = exactFilterKey([adjust, this.scene.colorManagement, this.scene.floatCompositing,
      this.driver.name, this.driver.linearLight, this.driver.hdr])
    return policy ? { uri, policy } : undefined
  }
export function uploadImage(this: GpuRendererHost, uri: string, level: number, intoAtlas: boolean, adjust?: ImageAdjust): Surface  {
    if (!sourceBitmap(uri) && !EMBEDDED_RASTER_URI_PREFIX.test(uri))
      throw new Error('无效的 GPU 图片资源')
    // Image adjustments (image-adjust math, ported in image-adjust.ts) run on the
    // decoded texels at upload time: premultiplied storage in and out, so no
    // shader/uniform contract changes. Copies are out-of-place because the
    // loader's arrays may be shared with the worker's persistent image cache.
    const managed = this.scene.floatCompositing || this.scene.colorManagement
    // Strict host opt-in interactive GPU image adjustment: reuse the resident
    // unadjusted source texture on GPU so slider drags avoid CPU Math.pow loops
    // and full texture re-uploads. Export/readback/HDR/default-off stays on CPU.
    if (imageAdjustActive(adjust) && !intoAtlas && import.meta.env.VITE_DESIGN_GPU_IMAGE_ADJUST === '1' &&
        this.driver.canAdjustImage?.() && this.driver.adjustImage) {
      const baseKey = this.imageKey(uri, level, false)
      let base = this.images.get(baseKey)
      if (!base) {
        base = this.uploadImage(uri, level, false)
        base.imageUri = uri
        this.images.set(baseKey, base)
      }
      const adjustedBytes = base.texture.width * base.texture.height * (managed ? 16 : 4)
      if (!this.overBudget(adjustedBytes, base.texture.width, base.texture.height)) {
        const texture = this.driver.adjustImage(base.texture, adjust)
        if (texture) {
          this.chargeTexture(texture, 'image')
          this.used.add(texture)
          this.touch(texture)
          return { texture, rect: rect(0, 0, texture.width, texture.height) }
        }
      }
    }
    const linearDomain = imageAdjustLinearDomain(this.scene.colorManagement)
    const bake = (bytes: Uint8Array) =>
      imageAdjustActive(adjust) ? adjustRgba8Premultiplied(bytes, adjust) : bytes
    const bakeFloats = (values: Float32Array) =>
      imageAdjustActive(adjust) ? adjustLinearPremultiplied(values, adjust, linearDomain) : values
    if (managed) {
      if (!this.managedImageLoader || !this.driver.uploadLinear)
        throw new Error('后端缺少受管理的浮点图片解码器')
      const image = this.managedImageLoader(uri, false, level)
      try {
      // Images share the one surface ledger; pressure evicts older images
      // first instead of failing the frame.
      if (this.overBudget(image.width * image.height * 16, image.width, image.height)) throw this.budgetError('GPU 浮点图片内存预算超限', 4)
      if (!image.linearRows && intoAtlas && image.width <= ATLAS_MAX_IMAGE && image.height <= ATLAS_MAX_IMAGE)
        return this.writeAtlasSlot(uri, level, image.width, image.height, { floats: bakeFloats(image.pixels) }, adjust)
      const rows=image.linearRows
      const texture = rows ? (()=>{
        if(!this.driver.uploadLinearRows)throw Error('后端不支持完整分行图片上传')
        let chunks=0,pixels=0,maximum=0,complete=false
        const started=gpuDiagnosticsEnabled()?performance.now():0
        const adjusted=function*(){for(const row of rows()){
          const values=bakeFloats(row.pixels)
          yield {...row,pixels:values}
          chunks++;pixels+=values.length/4;maximum=Math.max(maximum,values.byteLength)
        }}
        try {const texture=this.driver.uploadLinearRows(image.width,image.height,adjusted());complete=true;return texture}
        finally {if(gpuDiagnosticsEnabled()) traceImageCache({width:image.width,height:image.height,
          imageRowChunks:chunks,imageRowPixels:pixels,imageRowMaxBytes:maximum,imageRowReason:image.linearRowReason??0,
          imageRowOutcome:complete?1:2,durationMs:performance.now()-started})}
      })() : this.driver.uploadLinear(bakeFloats(image.pixels), image.width, image.height)
      const descriptor = this.staticImageSourceDescriptor(uri, level, intoAtlas, adjust), proof = this.driver.imageTableRange?.(texture)
      if (descriptor && proof) this.staticImageBlurs.registerUpload(texture, proof, descriptor.uri, descriptor.policy)
      this.chargeTexture(texture, 'image')
      this.used.add(texture)
      this.touch(texture)
      return { texture, rect: rect(0, 0, image.width, image.height) }
      } finally { image.dispose?.() }
    }
    if (!this.managedImageLoader || !this.driver.uploadRgba8)
      throw new Error('后端缺少统一的图片解码器')
    // Source assets share Rust's ICC/orientation/premultiplication boundary.
    // The GPU still samples and composites every scene pixel itself.
    const image = this.managedImageLoader(uri, true, level)
    try {
    if (!image.bytes || image.bytes.length !== image.width * image.height * 4)
      throw new Error('无效的预乘 RGBA8 图片资源')

    // Do not silently substitute a coarser source when this admission fails.
    // The caller must retain the error/retry contract rather than cache lower
    // fidelity pixels as a successfully rendered native-density tile.
    if (level === 0 && image.width * image.height > 16_777_216)
      throw new Error('GPU 图片像素预算超限')
    if (this.overBudget(image.bytes.length, image.width, image.height)) throw this.budgetError('GPU 图片总内存预算超限', 5)
    if (intoAtlas && image.width <= ATLAS_MAX_IMAGE && image.height <= ATLAS_MAX_IMAGE)
      return this.writeAtlasSlot(uri, level, image.width, image.height, { bytes: bake(image.bytes) }, adjust)
    const texture = this.driver.uploadRgba8(bake(image.bytes), image.width, image.height)
    this.chargeTexture(texture, 'image')
    this.used.add(texture)
    this.touch(texture)
    return { texture, rect: rect(0, 0, image.width, image.height) }
    } finally { image.dispose?.() }
  }
export function imageKey(this: GpuRendererHost, uri: string, level: number, intoAtlas: boolean, adjust?: ImageAdjust): string  {
    const tag = imageAdjustActive(adjust) ? '~' + imageAdjustTag(adjust) : ''
    if (!intoAtlas && !level && !tag) return uri
    return this.images.variantBase(uri) + '#' + level + (intoAtlas ? '@a' : '') + tag
  }
  /** Shelf-pack one decoded image into an atlas page. Slots carry a zero
   * border, so neighbour fetches at slot edges read exactly what a standalone
   * texture's out-of-bounds fetch would: zero. */
export function writeAtlasSlot(this: GpuRendererHost, 
    uri: string,
    level: number,
    width: number,
    height: number,
    payload: { bytes?: Uint8Array; floats?: Float32Array },
    adjust?: ImageAdjust,
  ): Surface  {
    if (payload.floats) {
      if (!this.driver.uploadAtlasLinear) throw new Error('后端不支持浮点图集写入')
    } else if (!this.driver.uploadAtlasRgba8) throw new Error('后端不支持字节图集写入')
    const slotW = width + ATLAS_PAD * 2,
      slotH = height + ATLAS_PAD * 2
    const fits = (page: AtlasPage) =>
      (page.x + slotW <= ATLAS_SIDE && page.y + Math.max(page.rowHeight, slotH) <= ATLAS_SIDE) ||
      (slotW <= ATLAS_SIDE && page.y + page.rowHeight + slotH <= ATLAS_SIDE)
    let page = [...this.atlasPages].reverse().find(fits)
    let fresh = false
    if (!page) {
      const texture = this.driver.create(ATLAS_SIDE, ATLAS_SIDE)
      if (this.overBudget(texture.bytes, texture.width, texture.height)) {
        this.driver.destroy(texture)
        throw this.budgetError('GPU 图集页内存预算超限', 6, 0, SurfaceAllocationSite.atlasPage)
      }
      this.chargeTexture(texture, 'atlas')
      if (gpuDiagnosticsEnabled()) try { this.surfaceAllocationTags.set(texture, surfaceAllocationTag(SurfaceAllocationSite.atlasPage)) } catch { /* diagnostic only */ }
      page = { texture, x: 0, y: 0, rowHeight: 0, entries: new Map() }
      this.atlasPages.push(page)
      fresh = true
    }
    if (!fresh && page.x + slotW > ATLAS_SIDE) {
      page.y += page.rowHeight
      page.x = 0
      page.rowHeight = 0
    }
    const x = page.x + ATLAS_PAD,
      y = page.y + ATLAS_PAD
    page.x += slotW
    page.rowHeight = Math.max(page.rowHeight, slotH)
    if (payload.floats)
      this.driver.uploadAtlasLinear!(page.texture, x, y, width, height, payload.floats)
    else this.driver.uploadAtlasRgba8!(page.texture, x, y, width, height, payload.bytes!)
    const key = this.imageKey(uri, level, true, adjust)
    page.entries.set(key, uri)
    this.imageOrigins.set(key, [x, y])
    this.used.add(page.texture)
    this.touch(page.texture)
    // The uniform image rect doubles as the byte path's fetch bounds, so an
    // atlas entry must claim the whole page: grid coordinates are slot-space
    // and never leave the slot (plus its zero pad), while a dim-sized rect
    // would classify every slot coordinate as out of bounds.
    return { texture: page.texture, rect: rect(0, 0, ATLAS_SIDE, ATLAS_SIDE) }
  }
export function destroyAtlasPage(this: GpuRendererHost, page: AtlasPage) {
    for (const key of page.entries.keys()) {
      const surface = this.images.get(key)
      if (surface) this.images.delete(key)
      this.imageOrigins.delete(key)
      this.lastUsed.delete(page.texture)
    }
    this.used.delete(page.texture)
    this.lastUsed.delete(page.texture)
    this.driver.destroy(page.texture)
    this.dischargeTexture(page.texture)
    this.atlasPages = this.atlasPages.filter((p) => p !== page)
  }
  /** Cache base dimensions without retaining a transient row decoder. */
export function baseDims(this: GpuRendererHost, uri: string): [number, number]  {
    this.requireImageResidencyCurrent()
    const external=sourceBitmap(uri);if(external)return [external.width,external.height]
    let dims = this.imageDims.get(uri)
    if (!dims) {
      if (!this.managedImageLoader) throw new Error('后端缺少统一的图片解码器')
      const byte = !(this.scene.floatCompositing || this.scene.colorManagement)
      if (this.managedImageLoader.dimensions) dims = this.managedImageLoader.dimensions(uri, byte)
      else {
        const info = this.managedImageLoader(uri, byte, 0)
        try { dims = [info.width, info.height] } finally { info.dispose?.() }
      }
      this.imageDims.set(uri, dims)
    }
    return dims
  }
  /** Pure geometric level selection, mirroring the kernel sampler: the max
   * axis texel stride of the device→texel mapping, floor(log2), clamped to
   * the chain. Ordinary authored paints keep level 0 with mips disabled.
   * Imported Sketch bitmaps have their own minification policy. Transforms determine texel
   * demand; the page's zoom percentage alone cannot choose a correct level.
   */
export function imageLevel(this: GpuRendererHost, n: GpuNode, p: GpuPaint): number  {
    if (p.paintProjection) return 0
    if ((!this.imageMips && !p.sketchBitmapSampling) || !p.image) return 0

    const dims = this.baseDims(p.image)
    const levels = this.imageLevels.get(n)
    const cached = levels?.get(p)
    if (cached && cached.width === dims[0] && cached.height === dims[1]) return cached.level
    const level = sampledImageLevel(n, p, dims, this.imageMips)
    const entries = levels ?? new WeakMap()
    entries.set(p, {width:dims[0],height:dims[1],level})
    if (!levels) this.imageLevels.set(n, entries)
    return level
  }
  /** Images evicted under budget pressure reload on demand through the same
   * deterministic decoder; a reload reproduces identical sampled bytes.
   * Standalone keys are `uri` (level 0) or `uri#level`; adjusted uploads add
   * `~tag` (slider values); atlas slots are `uri#level[@a][~tag]` and evict
   * as whole pages (the shared texture is the unit that can be destroyed
   * safely). */
export function imageFor(this: GpuRendererHost, uri: string, level = 0, intoAtlas = false, adjust?: ImageAdjust): Surface  {
    if (!uri) throw new Error('缺少图片资源')
    this.requireImageResidencyCurrent()
    const key = this.imageKey(uri, level, intoAtlas, adjust)
    let surface = this.images.get(key)
    if (!surface) {
      const trace = gpuDiagnosticsEnabled(), start = trace ? performance.now() : 0
      surface = this.uploadImage(uri, level, intoAtlas, adjust)
      // Includes decode, adjustments and driver enqueue, not GPU completion.
      if (trace) traceImageCache({ imageUploadCount: 1, imageMipLevel: level, imageUploadWallMs: performance.now() - start })
      surface.imageUri=uri
      this.images.set(key, surface)
      this.imageAssetCounters.uploads++
    } else this.imageAssetCounters.hits++
    // Stamp the use: this frame's commands pin the image against synchronous
    // eviction until a completed checkpoint proves them finished.
    this.used.add(surface.texture)
    this.touch(surface.texture)
    return surface
  }
export function admitImageBytes(this: GpuRendererHost, uri: string, level: number, intoAtlas: boolean, adjust?: ImageAdjust): number  {
    if (!uri) return 0
    this.requireImageResidencyCurrent()
    const key = this.imageKey(uri, level, intoAtlas, adjust)
    if (this.images.has(key)) return 0
    if (!sourceBitmap(uri) && !EMBEDDED_RASTER_URI_PREFIX.test(uri)) return 0
    let dims: [number, number]
    try { dims = this.baseDims(uri) } catch { return 0 }
    let [width, height] = dims
    for (let step = 0; step < level && (width > 1 || height > 1); step++) {
      width = (width + 1) >> 1
      height = (height + 1) >> 1
    }
    const managed = !!(this.scene.floatCompositing || this.scene.colorManagement)
    if (intoAtlas && width <= ATLAS_MAX_IMAGE && height <= ATLAS_MAX_IMAGE) {
      const slotW = width + ATLAS_PAD * 2, slotH = height + ATLAS_PAD * 2
      const fits = (page: AtlasPage) =>
        (page.x + slotW <= ATLAS_SIDE && page.y + Math.max(page.rowHeight, slotH) <= ATLAS_SIDE) ||
        (slotW <= ATLAS_SIDE && page.y + page.rowHeight + slotH <= ATLAS_SIDE)
      if ([...this.atlasPages].reverse().some(fits)) return 0
      return ATLAS_SIDE * ATLAS_SIDE * (managed ? 16 : 4)
    }
    return width * height * (managed ? 16 : 4)
  }
  /** Admit a cold image upload across a real GPU checkpoint when earlier
   * unpinned uploads in the same frame hold the working ledger near budget.
   * Keeps the exact 256 MiB ceiling and throws the unchanged budget error
   * whenever pinned sources or a single asset exceed the hard limit. */
export function admitImageFor(this: GpuRendererHost, uri: string, level = 0, intoAtlas = false, adjust?: ImageAdjust,
    inputs: Surface[] = []): Surface | Promise<Surface>  {
    if (!this.driver.checkpoint) return this.imageFor(uri, level, intoAtlas, adjust)
    const required = this.admitImageBytes(uri, level, intoAtlas, adjust)
    if (!required || !Number.isSafeInteger(required) || this.workingBytes + required <= this.frameBudget)
      return this.imageFor(uri, level, intoAtlas, adjust)
    const retained = inputs.filter((input, index) => this.busy.has(input.texture) && !this.materialFields.has(input.texture) &&
      inputs.findIndex(candidate => candidate.texture === input.texture) === index).map(input => this.retain(input))
    const pinned = new Set(inputs.map(input => input.texture))
    for (const texture of pinned) this.admissionPins.set(texture, (this.admissionPins.get(texture) || 0) + 1)
    return (async () => {
      try {
        await this.reclaimScratch(required)
        this.checkFrameCurrent()
        return this.imageFor(uri, level, intoAtlas, adjust)
      } finally {
        this.release(...retained)
        for (const texture of pinned) {
          const count = (this.admissionPins.get(texture) || 1) - 1
          if (count) this.admissionPins.set(texture, count); else this.admissionPins.delete(texture)
        }
      }
    })()
  }
export function sourceSrgbImage(this: GpuRendererHost, p:GpuPaint,level:number):Surface|undefined {
    if(import.meta.env.VITE_DESIGN_SOURCE_SRGB8==='0'||(!this.scene.sourceImageDisplay&&!sourceBitmap(p.image))||level!==0||this.imageAtlas||
        !this.driver.managed||this.driver.hdr||this.driver.displayMath||this.scene.colorManagement?.documentSpace!=='srgb'||
        !p.image||imageAdjustActive(p.adjust)||!this.driver.uploadStraightSrgb8||!this.managedImageLoader?.straightSrgb8)return
    const uri=p.image
    let key=this.sourceSrgbKeys.get(uri)
    if(key===null)return
    if(key===undefined){
      const dims=sourceBitmapDimensions(uri),limit=this.driver.sourceImageLimit||0
      if(!dims||dims[0]<256||dims[0]*dims[1]<262144||dims[0]*dims[1]>16777216||dims[0]>limit||dims[1]+2>limit){
        this.sourceSrgbKeys.set(uri,null);return
      }
      key=this.images.variantBase(uri)+'#source-srgb8';this.sourceSrgbKeys.set(uri,key)
    }
    let image=this.images.get(key)
    if(!image){
      const dims=sourceBitmapDimensions(uri)!
      if(this.overBudget(dims[0]*(dims[1]+2)*4,dims[0],dims[1]+2))return
      const raw=this.managedImageLoader.straightSrgb8(uri)
      if(!raw){this.sourceSrgbKeys.set(uri,null);return}
      if(raw.width!==dims[0]||raw.height!==dims[1])throw Error('Source PNG dimensions changed')
      const texture=this.driver.uploadStraightSrgb8(raw.bytes,raw.width,raw.height)
      let opaque=true
      for(let i=3;i<raw.bytes.length;i+=4)if(raw.bytes[i]!==255){opaque=false;break}
      this.sourcePngProofs.set(uri,opaque)
      image={texture,rect:rect(0,0,raw.width,raw.height),imageUri:uri}
      this.images.set(key,image);this.imageDims.set(uri,dims)
      this.chargeTexture(texture, 'image');this.imageAssetCounters.uploads++
    }else this.imageAssetCounters.hits++
    this.used.add(image.texture);this.touch(image.texture);return image
  }
export function sourceBitmapGrid(this: GpuRendererHost, n:GpuNode,p:GpuPaint,windowAxes?:{values:Float32Array;key:unknown[]}) {
    const ref=sourceBitmap(p.image)
    if(!ref?.samples||!p.image||!this.driver.managed||!this.driver.uploadLinear||!this.driver.uploadParameters||
      (windowAxes ? !!this.scene.colorManagement&&this.scene.colorManagement.documentSpace!=='srgb' :
        this.scene.colorManagement?.documentSpace!=='srgb')||this.imageMips)return
    const source=n.previewSource||n,b=source.rect,phase=this.sampleIndex??4,uri=p.image
    if(b.w!==n.rect.w||b.h!==n.rect.h||!b.w||!b.h)return
    const paint=JSON.stringify({kind:'image',color:p.color,fit:p.fit,transform:p.transform,tile:p.tile})
    const boundsJson=JSON.stringify(b),matrix=new Float64Array(source.matrix),size=new Float64Array(n.size),
      dims32=new Uint32Array([ref.width,ref.height]),origin=new Int32Array([0,0])
    const axes=windowAxes?.values??image_sampling_axes_placed(boundsJson,matrix,size,dims32,paint,phase,0,origin)
    const grid=compactSourceAxes(axes,b,ref.width,ref.height)
    const w=grid?grid.xs.length:2*b.w,h=grid?grid.ys.length:2*b.h
    const sparseBudget=Math.min(2_097_152,Math.floor(this.frameBudget/32))
    if(windowAxes&&(!grid||w*h>sparseBudget||w+h>16_384||Math.max(w,h)>(this.driver.sourceImageLimit||16_384)||
        this.overBudget(w*h*16,w,h)))return
    // Hosted interaction samples the straight grid as rgba8uint. pass() sets
    // u[207]=1 and leaves u[187] at 0, so byte loads use the shared sRGB table
    // before bsBilinear4. Exact frames keep the predecoded float upload.
    // Keep this experiment opt-in until complete hardware/GUI conformance.
    const exactOutput=!!this.outputFrame&&!hostedDenseByteFrame({
      present:this.outputFrame.present,readback:this.outputFrame.readback,resolve:!!this.scene.resolve,
      presentation:!!this.scene.presentation,softwareRaster:this.scene.softwareRaster===true})
    const byteSource=!exactOutput&&import.meta.env.VITE_DESIGN_DENSE_SOURCE_BYTES==='1'&&!grid&&this.scene.nativeInteraction===true&&
      this.scene.interactionRetained===true&&!this.scene.sourceDetailTile&&!this.scene.softwareRaster&&
      this.driver.name==='webgpu'&&!this.driver.hdr&&!this.driver.displayMath&&!imageAdjustActive(p.adjust)&&
      !!this.driver.uploadStraightSrgb8&&w>=256&&!this.overBudget(w*(h+2)*4,w,h+2)
    if(!byteSource&&this.overBudget(w*h*16,w,h))throw this.budgetError('GPU 原图采样区域超出可用内存',4)
    const tag=['file-source-texels',uri,b,source.matrix,n.size,paint,phase,p.adjust,windowAxes?.key]
    const coords=grid?axes:image_sampling_grid_placed(boundsJson,matrix,size,dims32,paint,phase,0,origin)
    const image=byteSource?this.materialField(['file-source-bytes',...tag],rect(0,0,w,h),
      ()=>readDenseSourceGridBytes(uri,coords,b,ref.width,ref.height),this.driver.uploadStraightSrgb8!,undefined,w*(h+2)*4,false):
      this.materialField(tag,rect(0,0,w,h),()=>{
      const lut=this.straightSourceTransfer()
      const pixels=grid?readSourceGrid(uri,grid.xs,grid.ys,lut):readDenseSourceGrid(uri,coords,b,ref.width,ref.height,lut)
      return imageAdjustActive(p.adjust)?adjustLinearPremultiplied(pixels,p.adjust):pixels
    },this.driver.uploadLinear,undefined,w*h*16,false)
    if(byteSource)this.denseBytePainted=true
    const field=this.materialField(['file-source-axes',...tag],grid?rect(n.rect.x,n.rect.y,Math.max(b.w,b.h),2):n.rect,()=>coords,this.driver.uploadParameters)
    this.imageAxes.set(field.texture,!!grid)
    return {image,field}
  }
export function pngSparseGrid(this: GpuRendererHost, n:GpuNode,p:GpuPaint,dims:[number,number],axes:Float32Array,windowKey:unknown[]) {
    if(!p.image||!this.driver.managed||!this.driver.uploadLinear||!this.driver.uploadParameters||
        !this.managedImageLoader?.sampleGrid||this.imageMips)return
    const source=n.previewSource||n,b=source.rect,phase=this.sampleIndex??4,uri=p.image
    if(b.w!==n.rect.w||b.h!==n.rect.h||!b.w||!b.h)return
    const grid=compactSourceAxes(axes,b,dims[0],dims[1])
    if(!grid)return
    const w=grid.xs.length,h=grid.ys.length,limit=this.driver.sourceImageLimit||16_384
    const sparseBudget=Math.min(2_097_152,Math.floor(this.frameBudget/32))
    if(!w||!h||w*h>sparseBudget||w+h>16_384||Math.max(w,h)>limit||this.overBudget(w*h*16,w,h))return
    const pixels=this.managedImageLoader.sampleGrid(uri,dims,grid.xs,grid.ys)
    if(!pixels)return
    const tag=['png-sparse-texels',uri,b,source.matrix,n.size,phase,p.adjust,windowKey]
    const image=this.materialField(tag,rect(0,0,w,h),
      ()=>imageAdjustActive(p.adjust)?adjustLinearPremultiplied(pixels,p.adjust,imageAdjustLinearDomain(this.scene.colorManagement)):pixels,
      this.driver.uploadLinear,undefined,w*h*16,false)
    const field=this.materialField(['png-sparse-axes',...tag],rect(n.rect.x,n.rect.y,Math.max(b.w,b.h),2),
      ()=>axes,this.driver.uploadParameters)
    this.imageAxes.set(field.texture,true)
    return {image,field}
  }
export function canFallbackFromWholeImage(this: GpuRendererHost, error: unknown): boolean {
    if (isFloatImageBudgetError(error)) return true
    if (this.driver.name !== 'webgpu' || this.outputFrame?.present !== true || this.outputFrame.readback || this.scene?.softwareRaster)
      return false
    const message = error instanceof Error ? error.message : String(error)
    return /^Decoded image budget exceeded|^Invalid PNG row upload dimensions/.test(message)
  }
export function sourceImagePaint(this: GpuRendererHost, n:GpuNode,p:GpuPaint,deferPressure=false) {
    if(!this.driver.managed||this.driver.hdr||this.driver.displayMath||
        !p.image||!this.managedImageLoader||!this.driver.uploadParameters||!this.driver.uploadLinear||
        this.scene.compactImageFields===false||this.imageAtlas)return
    const uri=p.image
    const coherentWindow=this.scene.coherentSamples&&!this.filterImageFields&&this.sampleIndex!==undefined&&this.sampleIndex<=3
    const displayWindow=this.driver.name==='webgpu'&&this.outputFrame?.present===true&&!this.outputFrame.readback&&
      !this.scene.softwareRaster
    const sourceRef=displayWindow?sourceBitmap(uri):undefined
    const isStreamablePng=!!sourceRef||uri.startsWith('data:image/png;base64,')
    const limit=this.driver.sourceImageLimit||16384
    const mipDims=(width:number,height:number,steps:number):[number,number]=>{
      for(let step=0;step<steps&&(width>1||height>1);step++){width=(width+1)>>1;height=(height+1)>>1}
      return [Math.max(1,width),Math.max(1,height)]
    }
    const level=this.imageLevel(n,p)
    if(level!==0&&!displayWindow)return
    const sizeHint:[number,number]|undefined=!coherentWindow&&displayWindow
      ? (this.imageDims.get(uri)??(sourceRef?[sourceRef.width,sourceRef.height]:(sourceBitmapDimensions(uri)??pngSourceDimensions(uri)))) : undefined
    const canStreamNativeWindow=level===0&&displayWindow&&!!sourceRef?.samples&&
      (!this.scene.colorManagement||this.scene.colorManagement.documentSpace==='srgb')
    // Display only. When a full float upload at the geometric mip level does
    // not fit the remaining host budget (or its base exceeds whole-image decode
    // limits), sample the exact visible texels without raising frameBudget.
    // Readback and export keep original full-image admission and the same budget.
    const classifyDims=(width:number,height:number)=>{
      const [mw,mh]=mipDims(width,height,level),mipBytes=mw*mh*16
      const baseCannotMip=displayWindow&&level>0&&(width*height>16_777_216||width>limit||height>limit||
        (isStreamablePng&&!linearImageDimensionsSupported(width,height)))
      const oversize=baseCannotMip||mipBytes>this.frameBudget||mw>limit||mh>limit||
        (level===0&&displayWindow&&isStreamablePng&&!linearImageDimensionsSupported(width,height))
      const dominantNative=canStreamNativeWindow&&mipBytes*2>this.frameBudget
      const pressure=dominantNative||(!deferPressure&&displayWindow&&this.workingBytes+mipBytes>this.frameBudget)
      return {oversize,pressure,dominantNative,baseCannotMip,mipWidth:mw,mipHeight:mh,mipBytes}
    }
    if(!coherentWindow){
      if(!sizeHint)return
      const check=classifyDims(...sizeHint)
      if(!check.oversize&&!check.pressure)return
    }
    const dims=this.baseDims(uri),source=n.previewSource||n,b=source.rect
    const state=classifyDims(...dims)
    const levelFullKey=this.imageKey(uri,level,false,p.adjust)
    if(!state.oversize&&this.images.has(levelFullKey)&&(!this.scene.sourceDetailTile||this.bytes<this.frameBudget/2))return
    let pressure=state.pressure
    if(pressure&&!state.oversize&&!state.dominantNative&&(this.images.size||this.free.size)){
      // Only treat the image as under display budget pressure if its full mip
      // still cannot fit after evicting stale, unpinned cached resources.
      pressure=this.overBudget(state.mipBytes,state.mipWidth,state.mipHeight)
      this.lastBudgetFailure=undefined
    }
    const wide=state.oversize||pressure
    if(level!==0&&!wide)return
    if(!coherentWindow&&!wide)return
    if(!this.scene.sourceDetailTile&&!wide)return
    if((dims[0]*dims[1]<1024*1024&&!wide)||b.w!==n.rect.w||b.h!==n.rect.h||b.w>8192||b.h>8192)return
    // The analytic display may sample at the centre without a coherent AA
    // pass. Use the same phase as imageGridExact and retain all bilinear taps.
    const sample=this.sampleIndex??4
    const sketchBitmap=p.sketchBitmapSampling===true&&!this.imageMips&&!p.adjust
    const motionAxis=sketchBitmap?n.sketchMotionPhaseAxis:undefined
    const paint=JSON.stringify({kind:'image',color:p.color,fit:p.fit,transform:p.transform,tile:p.tile,paintProjection:p.paintProjection})
    const boundsJson=JSON.stringify(b),matrix=new Float64Array(source.matrix),size=new Float64Array(n.size),
      dims32=new Uint32Array(dims),origin=new Int32Array([0,0])
    const baseMaxPixels=wide?Math.min(2_097_152,Math.floor(this.frameBudget/32)):524288
    const evictable=this.hasEvictableImage()
    const maxWindowPixels=wide&&!evictable
      ?Math.min(baseMaxPixels,Math.max(0,Math.floor((this.frameBudget-this.workingBytes)/16)))
      :baseMaxPixels
    const pickWindow=(axesVals:Float32Array,width:number,height:number,boundedPng:boolean)=>{
      if(boundedPng){
        const pngBudget=Math.min(2_097_152,maxWindowPixels)
        return sourceImageWindow(axesVals,b,width,height,256,pngBudget,limit)
          ??sourceImageWindow(axesVals,b,width,height,1,pngBudget,limit)
      }
      const aligned=sourceImageWindow(axesVals,b,width,height,256,maxWindowPixels,wide?limit:undefined)
      if(aligned&&(!wide||evictable||this.workingBytes+aligned.w*aligned.h*16<=this.frameBudget))
        return aligned
      return wide?(sourceImageWindow(axesVals,b,width,height,1,maxWindowPixels,limit)??aligned):aligned
    }
    let windowLevel=0,windowDims:[number,number]=dims
    let axes:Float32Array=new Float32Array(0),window:Rect|undefined
    // Never substitute raw level-0 bilinear texels when a box-filtered mip
    // level > 0 is selected and its base can produce that mip chain.
    const tryBaseWindow=level===0||state.baseCannotMip
    const useBoundedPng=state.oversize&&displayWindow&&isStreamablePng
    if(tryBaseWindow){
      axes=image_sampling_axes_placed(boundsJson,matrix,size,dims32,paint,sample,0,origin,sketchBitmap,motionAxis)
      window=pickWindow(axes,dims[0],dims[1],useBoundedPng)
      if(!window&&displayWindow&&sourceRef?.samples&&axes.length&&(useBoundedPng||wide)){
        this.requireImageResidencyCurrent()
        const sparse=this.sourceBitmapGrid(n,p,{values:axes,key:[paint,sketchBitmap,motionAxis]})
        if(sparse)return sparse
      }
      if(!window&&useBoundedPng&&!sourceRef?.samples&&this.managedImageLoader?.sampleGrid&&axes.length){
        this.requireImageResidencyCurrent()
        const sparse=this.pngSparseGrid(n,p,dims,axes,[paint,sketchBitmap,motionAxis])
        if(sparse)return sparse
      }
    }
    if(!window&&level>0&&!state.baseCannotMip){
      windowLevel=level
      windowDims=[state.mipWidth,state.mipHeight]
      axes=image_sampling_axes_placed(boundsJson,matrix,size,dims32,paint,sample,level,origin,sketchBitmap,motionAxis)
      window=pickWindow(axes,windowDims[0],windowDims[1],false)
    }
    if(!window){
      // An exact separable footprint can fit after spatial subdivision.
      // Unsupported mappings retain their original image-admission path.
      if(useBoundedPng&&axes.length)throw Error('GPU 表面内存预算超限 (PNG source window)')
      return
    }
    this.requireImageResidencyCurrent()
    const windowFullKey=this.imageKey(uri,windowLevel,false,p.adjust)
    const {x,y,w,h}=window,local=[windowLevel?`L${windowLevel}`:'',imageAdjustActive(p.adjust)?imageAdjustTag(p.adjust):'',x,y,w,h].join('/')
    let keys=this.sourceWindowKeys.get(uri)
    if(!keys){keys=new Map();this.sourceWindowKeys.set(uri,keys)}
    let key=keys.get(local)
    if(!key){
      if(keys.size>=64)keys.delete(keys.keys().next().value!)
      key=this.images.variantBase(uri)+'#window/'+local;keys.set(local,key)
    }
    let image=this.images.get(key)
    if(!image){
      if(this.overBudget(w*h*16,w,h))throw this.budgetError('GPU 浮点图片内存预算超限',4)
      const full=this.images.get(windowFullKey)
      let texture:Texture
      if(full && full.rect.x===0 && full.rect.y===0 && full.texture.width===windowDims[0] && full.texture.height===windowDims[1] &&
          this.driver.copyRegion && full.texture.bytes===windowDims[0]*windowDims[1]*16){
        texture=this.driver.create(w,h)
        try{this.driver.copyRegion(texture,full.texture,window,[0,0])}
        catch(e){this.driver.destroy(texture);throw e}
        this.used.add(full.texture);this.touch(full.texture)
      }else{
        // A native source publishes a seekable grid only for verified
        // straight sRGB bytes. Reuse it instead of inflating the full PNG
        // again for each displayed window. Other profiles keep the decoder.
        const nativeWindow=windowLevel===0&&displayWindow&&sourceRef?.samples&&(!this.scene.colorManagement||this.scene.colorManagement.documentSpace==='srgb')
          ?readSourceWindow(uri,window,this.straightSourceTransfer()):undefined
        const pixels=nativeWindow??(windowLevel===0&&this.managedImageLoader.sampleWindow?this.managedImageLoader.sampleWindow(uri,dims,window):(()=>{
        const decoded=this.managedImageLoader!(uri,false,windowLevel)
        try{
          if(decoded.width!==windowDims[0]||decoded.height!==windowDims[1])throw Error('Source image dimensions changed')
          return copySourceWindow(decoded,window)
        }finally{decoded.dispose?.()}
        })())
        texture=this.driver.uploadLinear(imageAdjustActive(p.adjust)?adjustLinearPremultiplied(pixels,p.adjust,imageAdjustLinearDomain(this.scene.colorManagement)):pixels,w,h)
      }
      image={texture,rect:rect(0,0,w,h),imageUri:uri}
      this.images.set(key,image);this.imageAssetCounters.uploads++
      this.chargeTexture(texture, 'image')
    }else this.imageAssetCounters.hits++
    this.used.add(image.texture);this.touch(image.texture)
    const span=Math.max(b.w,b.h)
    for(let i=0;i<b.w;i++)axes[4*i]-=x
    for(let i=0;i<b.h;i++)axes[4*(span+i)]-=y
    const field=this.materialField(['source-window-axes',b,source.matrix,n.size,dims,windowLevel,paint,sample,sketchBitmap,motionAxis,x,y],
      rect(n.rect.x,n.rect.y,span,2),()=>axes,this.driver.uploadParameters)
    return {image,field}
  }

/** A renderer owns the namespace. Keys are never reused across owners, and
 * the reverse index retains the exact URI used to validate/prune the surface. */
export class ResidentImages extends ReverseIndexMap<string, Surface, string> {
  private ids = new Map<string, string>()
  private next = 0
  constructor() { super(surface => surface.imageUri ? [surface.imageUri] : []) }
  variantBase(uri: string): string {
    if (uri.length < 256) return uri
    const existing = this.ids.get(uri)
    if (existing) return existing
    const id = '@image/' + ++this.next
    this.ids.set(uri, id)
    return id
  }
  // A window or an adjacent mip cannot stand in for this decoded plane.
  // A miss must not mint a long-lived alias just to probe the cache.
  hasLevel(uri: string, level: number) {
    if (!level && this.has(uri)) return true
    const base = uri.length < 256 ? uri : this.ids.get(uri)
    if (!base) return false
    const key = base + '#' + level
    return this.has(key) || this.has(key + '@a')
  }
  pruneIds(needed: ReadonlySet<string>) {
    for (const uri of this.ids.keys()) {
      if (!needed.has(uri) && !this.keysFor(uri).size) this.ids.delete(uri)
    }
  }
  override clear() { super.clear(); this.ids.clear() }
}

export function pruneAndValidateImages(this: GpuRendererHost, scene: GpuScene, needed: Set<string>, retainUnused: boolean) {
    const pageTextures = new Set(this.atlasPages.map(page => page.texture))
    for (const [key, surface] of this.images) {
      // An atlas page has one physical lifetime and ledger entry, even when
      // some of its image slots are no longer needed by this scene.
      if (pageTextures.has(surface.texture)) continue
      if (surface.imageUri ? needed.has(surface.imageUri) : [...needed].some(uri=>isLevelKey(key,uri)))continue
      // A regional scene's image subset is not the document's asset lifetime.
      // Only this private current owner may retain unused immutable uploads;
      // ordinary LRU/working pressure still owns their complete byte ledger.
      if (retainUnused) continue
      this.staticImageBlurs.retireSource(surface.texture)
      // A canceled prior frame can still own GPU reads. Such an optional
      // source leaves on a later completed frame, never before those reads.
      if (this.staticImageBlurs.pinsSource(surface.texture)) continue
      this.images.delete(key)
      this.imageAssetCounters.legacyPrunes++
      this.used.delete(surface.texture)
      this.lastUsed.delete(surface.texture)
      this.driver.destroy(surface.texture)
      this.dischargeTexture(surface.texture)
    }
    // generation counts resource touches, not frames. Retain current assets
    // across arbitrary graph work; existing pressure-driven LRU eviction owns
    // reclamation of their old mip/adjustment variants.
    // Atlas pages retire only when none of their slots' assets remain needed.
    for (const page of [...this.atlasPages]) {
      if ([...page.entries.values()].some((uri) => needed.has(uri))) continue
      if (retainUnused) continue
      this.destroyAtlasPage(page)
      this.imageAssetCounters.legacyPrunes++
    }
    for (const uri of this.imageDims.keys())
      if (!retainUnused && !needed.has(uri)){this.imageDims.delete(uri);this.sourceWindowKeys.delete(uri);this.sourceSrgbKeys.delete(uri);this.sourcePngProofs.delete(uri)}
    // Validate every referenced source eagerly (same failure point as before),
    // but upload lazily at first sampling: an eagerly uploaded but not yet
    // sampled image would pin its bytes against eviction for the whole frame,
    // defeating the shared-budget working set this ledger provides.
    for (const uri of needed) {
      if (this.images.keysFor(uri).size || this.images.has(uri))continue
      if (!sourceBitmap(uri) && !EMBEDDED_RASTER_URI_PREFIX.test(uri))
        throw new Error('无效的 GPU 图片资源')
      if ((scene.floatCompositing || scene.colorManagement) &&
        (!this.managedImageLoader || !this.driver.uploadLinear))
        throw new Error('后端缺少受管理的浮点图片解码器')
      if (!(scene.floatCompositing || scene.colorManagement) &&
        (!this.managedImageLoader || !this.driver.uploadRgba8))
        throw new Error('后端缺少统一的图片解码器')
    }
    this.images.pruneIds(needed)
}

export function evictStandalone(this: GpuRendererHost, required: number, forced: boolean) {
    if (required <= 0 || !this.images.size) return required
    const pageTextures = new Set(this.atlasPages.map(p => p.texture))
    // A new mip frequently displaces just one old texture. Track the stable
    // minimum while collecting eligible entries. Avoid sorting if it fits.
    const candidates: [string, Surface, number][] = []
    let oldest: [string, Surface, number] | undefined
    for (const [key, surface] of this.images as ResidentImages) {
      const texture = surface.texture
      if (pageTextures.has(texture) || this.pendingImageTableSources.has(texture) ||
          this.driver.hasActiveImageTableSource?.(texture) || this.sequentialImagePins.has(texture) ||
          this.admissionPins.has(texture) || this.staticImageBlurs.pinsSource(texture) ||
          (!forced && this.used.has(texture))) continue
      const entry: [string, Surface, number] = [key, surface, this.lastUsed.get(texture) || 0]
      candidates.push(entry)
      if (!oldest || entry[2] < oldest[2]) oldest = entry
    }
    if (!oldest) return required
    if (oldest[1].texture.bytes >= required) {
      candidates.length = 1
      candidates[0] = oldest
    } else candidates.sort((a, b) => a[2] - b[2])
    for (const [uri, surface] of candidates) {
      if (required <= 0) break
      this.images.delete(uri)
      this.imageAssetCounters.pressureEvictions++
      this.used.delete(surface.texture)
      this.lastUsed.delete(surface.texture)
      this.driver.destroy(surface.texture)
      this.dischargeTexture(surface.texture)
      required -= surface.texture.bytes
    }
    return required
}
