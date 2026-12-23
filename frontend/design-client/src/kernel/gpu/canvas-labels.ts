import type { CanvasCamera } from '../../canvas-camera'
import type { Point } from '../../model'
import { SELECTION_BLUE } from '../../selection-blue'
import { DISTANCE_PILL_BASELINE_LEAD, DISTANCE_PILL_EXTRA_HEIGHT, DISTANCE_PILL_PAD_X, DISTANCE_PILL_RADIUS, SPACING_RED } from '../../canvas-measurements'
import { CANVAS_CHROME_FONT } from '../../page-frame-chrome'

export type CanvasLabel = {
  anchor: Point; offset: Point; text: string; size: number; color: string
  basis?: [number, number, number, number]; centered?: boolean; halo?: boolean; owners?: string[]
  /** Paper chip behind a selection name. The size chip is the mode accent. Distance chips are the spacing red. */
  frame?: 'pill' | 'accent' | 'measure'
  /** Accent or distance chip fill. Sketch uses its selection/measure color; Figma keeps the defaults. */
  accent?: string
  /** DOM/GPU identity only. The resident wire copy does not require this field. */
  kind?: 'frame-title' | 'section-title' | 'selection-name' | 'selection-size' | 'measurement'
  /** Section title chip. Absent for ordinary frame names. */
  chip?: string
  bold?: true
}
type Entry = { texture: GPUTexture; bind: GPUBindGroup; width: number; height: number; left: number; top: number; advance: number; bytes: number }

function measureLabel(label:CanvasLabel,density:number,measure:OffscreenCanvasRenderingContext2D) {
  if(!Number.isFinite(density)||density<=0)throw Error('Invalid chrome text density')
  const font=`${label.bold ? 'bold ' : ''}${label.size}px ${CANVAS_CHROME_FONT}`
  measure.font=font
  const metrics=measure.measureText(label.text)
  const measureFrame=label.frame==='measure'
  const framed=label.frame==='pill'||label.frame==='accent'||measureFrame
  const padX=label.chip?6:measureFrame?DISTANCE_PILL_PAD_X:framed?8:label.halo?3:2
  const padY=label.chip?3:padX
  const left=padX+metrics.actualBoundingBoxLeft
  const top=measureFrame?label.size+DISTANCE_PILL_BASELINE_LEAD:padY+metrics.actualBoundingBoxAscent
  const cssW=metrics.actualBoundingBoxLeft+metrics.actualBoundingBoxRight+padX*2
  const cssH=measureFrame?label.size+DISTANCE_PILL_EXTRA_HEIGHT:metrics.actualBoundingBoxAscent+metrics.actualBoundingBoxDescent+padY*2
  const width=Math.max(1,Math.ceil(cssW*density))
  const height=Math.max(1,Math.ceil(cssH*density))
  return{font,width,height,left,top,advance:metrics.width}
}
function fillChip(context:OffscreenCanvasRenderingContext2D,width:number,height:number,color:string) {
  const radius=Math.min(4,width/2,height/2)
  context.beginPath()
  context.moveTo(radius,0)
  context.arcTo(width,0,width,height,radius)
  context.arcTo(width,height,0,height,radius)
  context.arcTo(0,height,0,0,radius)
  context.arcTo(0,0,width,0,radius)
  context.closePath()
  context.fillStyle=color
  context.fill()
}
function rasterLabel(label:CanvasLabel,density:number,metrics:ReturnType<typeof measureLabel>) {
  const {font,width,height,left,top}=metrics
  const canvas=new OffscreenCanvas(width,height),context=canvas.getContext('2d')!
  context.setTransform(density,0,0,density,0,0);context.font=font
  if(label.chip)fillChip(context,width/density,height/density,label.chip)
  else if(label.frame==='pill'||label.frame==='accent'||label.frame==='measure'){
    const cssW=width/density,cssH=height/density,radius=Math.min(label.frame==='measure'?DISTANCE_PILL_RADIUS:7,cssW/2,cssH/2),inset=.5
    context.beginPath()
    context.moveTo(inset+radius,inset)
    context.arcTo(cssW-inset,inset,cssW-inset,cssH-inset,radius)
    context.arcTo(cssW-inset,cssH-inset,inset,cssH-inset,radius)
    context.arcTo(inset,cssH-inset,inset,inset,radius)
    context.arcTo(inset,inset,cssW-inset,inset,radius)
    context.closePath()
    context.fillStyle=label.frame==='accent'?(label.accent||SELECTION_BLUE):label.frame==='measure'?(label.accent||SPACING_RED):'#fffcf9';context.fill()
    if(label.frame==='pill'){context.strokeStyle='#e4ddd3';context.lineWidth=1;context.stroke()}
  }
  context.fillStyle=label.color
  if(label.halo){context.strokeStyle='#fff';context.lineWidth=2;context.strokeText(label.text,left,top)}
  context.fillText(label.text,left,top)
  return{canvas,...metrics}
}
export function rasterizeCanvasLabel(label:CanvasLabel,density:number) {
  const metrics=measureLabel(label,density,new OffscreenCanvas(1,1).getContext('2d')!)
  if(metrics.width>8192||metrics.height>8192||metrics.width*metrics.height*4>8*1024*1024)throw Error('Chrome text bitmap budget exceeded')
  return rasterLabel(label,density,metrics)
}

/** Bounded screen-text cache for editor chrome only. Authored document text
 * keeps the kernel's own shaping/outline path and scales with the document. */
export class CanvasLabels {
  private entries = new Map<string, Entry>()
  private bytes = 0
  private uniform: GPUBuffer
  private uniformData = new Float32Array(512 * 64)
  private protectedKeys = new Set<string>()
  private pendingDraws: { entry: Entry; offset: number }[] = []
  private sampler: GPUSampler
  private pipeline: GPURenderPipeline
  private layout: GPUBindGroupLayout
  private measure = new OffscreenCanvas(1, 1).getContext('2d')!
  constructor(private device: GPUDevice, format: GPUTextureFormat) {
    this.uniform = device.createBuffer({ size: 512 * 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
    this.sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' })
    this.layout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 32 } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    ] })
    const module = device.createShaderModule({ code: `struct U { origin:vec2<f32>, x:vec2<f32>, y:vec2<f32>, size:vec2<f32> }
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var pixels:texture_2d<f32>;
@group(0) @binding(2) var filtering:sampler;
struct V { @builtin(position) p:vec4<f32>, @location(0) uv:vec2<f32> }
@vertex fn vertex(@builtin(vertex_index) i:u32)->V {
 let corners=array<vec2<f32>,6>(vec2(0,0),vec2(1,0),vec2(0,1),vec2(0,1),vec2(1,0),vec2(1,1));
 let q=corners[i]; let p=(u.origin+u.x*q.x+u.y*q.y)/u.size;
 return V(vec4(p.x*2.-1.,1.-p.y*2.,0.,1.),q);
}
@fragment fn fragment(v:V)->@location(0) vec4<f32> { return textureSample(pixels,filtering,v.uv); }` })
    this.pipeline = device.createRenderPipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      vertex: { module, entryPoint: 'vertex' }, fragment: { module, entryPoint: 'fragment', targets: [{ format, blend: {
        color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } }] } })
  }
  private entry(label: CanvasLabel, density: number, protectedKeys: Set<string>) {
    const chip = label.chip || '', frame = label.frame || '', accent = label.accent || ''
    const key = `${label.text.length}:${label.text}|${label.size}|${label.color.length}:${label.color}|${label.halo ? 1 : 0}|${chip.length}:${chip}|${frame.length}:${frame}|${accent.length}:${accent}|${density}|${label.bold ? 1 : 0}`
    const existing = this.entries.get(key)
    if (existing) { this.entries.delete(key); this.entries.set(key,existing); protectedKeys.add(key); return existing }
    const metrics=measureLabel(label,density,this.measure),{width,height,left,top,advance}=metrics,bytes=width*height*4
    if (bytes > 8*1024*1024 || width > this.device.limits.maxTextureDimension2D || height > this.device.limits.maxTextureDimension2D) return
    for (const [old,entry] of this.entries) {
      if (this.bytes+bytes<=8*1024*1024 && this.entries.size<512) break
      if (protectedKeys.has(old)) continue
      entry.texture.destroy(); this.entries.delete(old); this.bytes-=entry.bytes
    }
    if (this.bytes+bytes>8*1024*1024 || this.entries.size>=512) return
    const {canvas}=rasterLabel(label,density,metrics)
    const texture=this.device.createTexture({size:[width,height],format:'rgba8unorm',usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT})
    this.device.queue.copyExternalImageToTexture({source:canvas},{texture,premultipliedAlpha:true},[width,height])
    const bind=this.device.createBindGroup({layout:this.layout,entries:[
      {binding:0,resource:{buffer:this.uniform,size:32}},{binding:1,resource:texture.createView()},{binding:2,resource:this.sampler}]})
    const result={texture,bind,width:width/density,height:height/density,left,top,advance,bytes}
    this.entries.set(key,result);this.bytes+=bytes;protectedKeys.add(key);return result
  }
  /** Prepare label textures and uniforms into reusable scratch buffers so
   * `CanvasOverlayRenderer` can encode overlay geometry and labels in one TBDR pass. */
  prepare(labels:CanvasLabel[],view:CanvasCamera,width:number,height:number,dpr:number): number {
    const draws = this.pendingDraws, data = this.uniformData, protectedKeys = this.protectedKeys
    draws.length = 0
    protectedKeys.clear()
    for (let i = 0; i < labels.length; i++) {
      if (draws.length>=512) break
      const label = labels[i]
      const basis = label.basis
      const b0 = basis ? basis[0] : 1, b1 = basis ? basis[1] : 0, b2 = basis ? basis[2] : 0, b3 = basis ? basis[3] : 1
      const x=label.anchor.x*view.zoom+view.x, y=label.anchor.y*view.zoom+view.y
      // A conservative text bound avoids rasterizing offscreen board names.
      const span=(label.text.length+2)*label.size*Math.max(1,Math.hypot(b0,b1,b2,b3))*2
      if (x+span<0||x-span>width||y+span<0||y-span>height) continue
      const density=Math.max(1,Math.ceil(dpr*Math.max(Math.hypot(b0,b1),Math.hypot(b2,b3))*4)/4)
      const entry=this.entry(label,density,protectedKeys);if(!entry)continue
      const ox=label.offset.x-entry.left-(label.centered?entry.advance/2:0),oy=label.offset.y-entry.top
      const index=draws.length, base = index * 64
      data[base] = x + b0 * ox + b2 * oy
      data[base + 1] = y + b1 * ox + b3 * oy
      data[base + 2] = b0 * entry.width
      data[base + 3] = b1 * entry.width
      data[base + 4] = b2 * entry.height
      data[base + 5] = b3 * entry.height
      data[base + 6] = width
      data[base + 7] = height
      draws.push({entry,offset:index*256})
    }
    if (draws.length) this.device.queue.writeBuffer(this.uniform,0,data.subarray(0,draws.length*64))
    return draws.length
  }
  encode(pass: GPURenderPassEncoder) {
    const draws = this.pendingDraws
    if (!draws.length) return
    pass.setPipeline(this.pipeline)
    for (let i = 0; i < draws.length; i++) {
      const draw = draws[i]
      pass.setBindGroup(0, draw.entry.bind, [draw.offset])
      pass.draw(6)
    }
  }
  draw(encoder:GPUCommandEncoder,target:GPUTexture,labels:CanvasLabel[],view:CanvasCamera,width:number,height:number,dpr:number) {
    if (!this.prepare(labels, view, width, height, dpr)) return
    const pass=encoder.beginRenderPass({colorAttachments:[{view:target.createView(),loadOp:'load',storeOp:'store'}]})
    this.encode(pass)
    pass.end()
  }
  dispose(){for(const entry of this.entries.values())entry.texture.destroy();this.entries.clear();this.bytes=0;this.uniform.destroy()}
  get residentBytes(){return this.bytes+this.uniform.size}
}
