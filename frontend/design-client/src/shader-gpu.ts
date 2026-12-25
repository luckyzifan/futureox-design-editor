/// <reference types="@webgpu/types" />
/** Bounded local GPU execution pipeline for custom WGSL shader fills/effects.
 * All limits come from this host module; callers and document fields can
 * only narrow the requested preview size. Compilation verifies errors before
 * publishing a pipeline and every created GPU resource belongs to the handle
 * so retirement is explicit. No textures, samplers or storage resources are
 * exposed to user source. */
import { packShaderUniforms, shaderError, shaderUniforms, SHADER_UNIFORM_BUFFER_BYTES, type ShaderDefinition } from './shader-model'

export const SHADER_GPU_MAX_SIDE = 2048
export const SHADER_GPU_MAX_PIXELS = 4 * 1024 * 1024
export const SHADER_GPU_MAX_SOURCE_BYTES = 32 * 1024
export const SHADER_GPU_MAX_UNIFORMS = 16
export const SHADER_GPU_DEFAULT_FORMAT = 'rgba8unorm' as GPUTextureFormat
// WebGPU enum globals are absent in Node/SSR test hosts; numeric values are
// fixed by the WebGPU IDL and keep the pipeline pure and testable.
const SHADER_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 2
const BUFFER_USAGE_UNIFORM_COPY_DST = typeof GPUBufferUsage !== 'undefined'
  ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST : 0x48
const TEXTURE_USAGE_RENDER_ATTACHMENT_COPY_SRC = typeof GPUTextureUsage !== 'undefined'
  ? GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC : 0x11

export type ShaderPipelinePlan = {
  code: string
  vertexEntryPoint: string
  fragmentEntryPoint: string
  format: GPUTextureFormat
  uniformBytes: number
  maxSide: number
  maxPixels: number
  uniformCount: number
}

export function shaderPipelineWgsl(shader: ShaderDefinition): string {
  const problem = shaderError(shader)
  if (problem) throw new Error(problem)
  return `struct FutureoxUniforms {
  resolution: vec2<f32>,
  time: f32,
  padding: f32,
  params: array<vec4<f32>, 16>,
};
@group(0) @binding(0) var<uniform> futureox: FutureoxUniforms;

${shader.source}

struct FutureoxVertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};
@vertex fn futureoxFullscreen(@builtin(vertex_index) index: u32) -> FutureoxVertexOut {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -3.0),
    vec2<f32>(3.0, 1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let position = positions[index];
  var out: FutureoxVertexOut;
  out.position = vec4<f32>(position, 0.0, 1.0);
  out.uv = vec2<f32>(position.x * 0.5 + 0.5, 0.5 - position.y * 0.5);
  return out;
}
`
}

export function shaderPipelinePlan(shader: ShaderDefinition, format: GPUTextureFormat = SHADER_GPU_DEFAULT_FORMAT): ShaderPipelinePlan {
  const code = shaderPipelineWgsl(shader)
  if (new TextEncoder().encode(code).length > SHADER_GPU_MAX_SOURCE_BYTES)
    throw new Error('着色器模块超过本地 GPU 源码预算')
  if (shaderUniforms(shader).length > SHADER_GPU_MAX_UNIFORMS)
    throw new Error('着色器参数超过本地 GPU uniform 预算')
  return {
    code,
    vertexEntryPoint: 'futureoxFullscreen',
    fragmentEntryPoint: shader.entryPoint ?? 'main',
    format,
    uniformBytes: SHADER_UNIFORM_BUFFER_BYTES,
    maxSide: SHADER_GPU_MAX_SIDE,
    maxPixels: SHADER_GPU_MAX_PIXELS,
    uniformCount: shaderUniforms(shader).length,
  }
}

/** Clamp a preview target to host limits. A zero, non-finite or oversized
 * request narrows to the nearest admitted target instead of widening policy. */
export function clampShaderTarget(width: number, height: number): { width: number; height: number } {
  let w = Number.isFinite(width) ? Math.round(width) : 1
  let h = Number.isFinite(height) ? Math.round(height) : 1
  w = Math.max(1, Math.min(SHADER_GPU_MAX_SIDE, w))
  h = Math.max(1, Math.min(SHADER_GPU_MAX_SIDE, h))
  if (w * h > SHADER_GPU_MAX_PIXELS) {
    const scale = Math.sqrt(SHADER_GPU_MAX_PIXELS / (w * h))
    w = Math.max(1, Math.floor(w * scale))
    h = Math.max(1, Math.floor(h * scale))
  }
  return { width: w, height: h }
}

export type ShaderPipelineHandle = {
  readonly shader: ShaderDefinition
  readonly plan: ShaderPipelinePlan
  readonly pipeline: GPURenderPipeline
  readonly bindGroupLayout: GPUBindGroupLayout
  readonly pipelineLayout: GPUPipelineLayout
  readonly uniformBuffer: GPUBuffer
  disposed: boolean
  dispose(): void
}

function boundedCompileMessage(messages: readonly unknown[]): string {
  const first = messages.find(message => {
    if (!message || typeof message !== 'object') return false
    const type = (message as { type?: unknown }).type
    return type === 'error' || type === 'warning'
  }) ?? messages[0]
  if (!first || typeof first !== 'object') return '着色器编译失败'
  const raw = (first as { message?: unknown }).message
  const text = typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 240) : '着色器编译失败'
  return text || '着色器编译失败'
}

/** Create a bounded fullscreen shader pipeline. Compilation diagnostics are
 * checked before the handle is published; the caller owns dispose(). */
export async function createShaderPipeline(
  device: GPUDevice,
  shader: ShaderDefinition,
  options: { format?: GPUTextureFormat } = {},
): Promise<ShaderPipelineHandle> {
  const plan = shaderPipelinePlan(shader, options.format ?? SHADER_GPU_DEFAULT_FORMAT)
  if (!device || typeof device.createShaderModule !== 'function') throw new Error('本地 GPU 设备不可用')
  const module = device.createShaderModule({ label: `futureox-shader:${shader.id}`, code: plan.code })
  const info = typeof module.getCompilationInfo === 'function' ? await module.getCompilationInfo() : undefined
  const errors = info?.messages?.filter(message => message.type === 'error') ?? []
  if (errors.length) {
    const text = boundedCompileMessage(errors)
    module.label = ''
    throw new Error(`着色器编译失败：${text}`)
  }
  const bindGroupLayout = device.createBindGroupLayout({
    label: `futureox-shader-layout:${shader.id}`,
    entries: [{
      binding: 0,
      visibility: SHADER_STAGE_FRAGMENT,
      buffer: { type: 'uniform', minBindingSize: plan.uniformBytes, hasDynamicOffset: false },
    }],
  })
  const pipelineLayout = device.createPipelineLayout({
    label: `futureox-shader-pipeline-layout:${shader.id}`,
    bindGroupLayouts: [bindGroupLayout],
  })
  const pipeline = device.createRenderPipeline({
    label: `futureox-shader-pipeline:${shader.id}`,
    layout: pipelineLayout,
    vertex: { module, entryPoint: plan.vertexEntryPoint },
    fragment: { module, entryPoint: plan.fragmentEntryPoint, targets: [{ format: plan.format }] },
    primitive: { topology: 'triangle-list' },
  })
  const uniformBuffer = device.createBuffer({
    label: `futureox-shader-uniforms:${shader.id}`,
    size: plan.uniformBytes,
    usage: BUFFER_USAGE_UNIFORM_COPY_DST,
  })
  const handle: ShaderPipelineHandle = {
    shader, plan, pipeline, bindGroupLayout, pipelineLayout, uniformBuffer, disposed: false,
    dispose() {
      if (this.disposed) return
      this.disposed = true
      try { this.uniformBuffer.destroy?.() } catch (error) { void error }
    },
  }
  return handle
}

export type ShaderFrameTarget = {
  texture: GPUTexture
  width: number
  height: number
  disposed: boolean
  dispose(): void
}

/** Encode and submit one shader frame to a bounded RGBA8 target. The caller
 * owns the returned target and must dispose it after dependent work completes. */
export function renderShaderFrame(
  device: GPUDevice,
  handle: ShaderPipelineHandle,
  options: { width: number; height: number; time?: number; format?: GPUTextureFormat },
): ShaderFrameTarget {
  if (handle.disposed) throw new Error('着色器管线已释放')
  if (!device || typeof device.createTexture !== 'function') throw new Error('本地 GPU 设备不可用')
  const { width, height } = clampShaderTarget(options.width, options.height)
  if (options.format !== undefined && options.format !== handle.plan.format)
    throw new Error('着色器目标格式与管线不一致')
  const format = handle.plan.format
  const requestedTime = options.time ?? 0
  const time = Number.isFinite(requestedTime) ? Math.max(0, Math.min(3600, requestedTime)) : 0
  const upload = packShaderUniforms(handle.shader, [width, height], time)
  device.queue.writeBuffer(handle.uniformBuffer, 0, upload.buffer, upload.byteOffset, upload.byteLength)
  const bindGroup = device.createBindGroup({
    label: `futureox-shader-bind:${handle.shader.id}`,
    layout: handle.bindGroupLayout,
    entries: [{ binding: 0, resource: { buffer: handle.uniformBuffer, offset: 0, size: handle.plan.uniformBytes } }],
  })
  const texture = device.createTexture({
    label: `futureox-shader-target:${handle.shader.id}`,
    size: [width, height, 1],
    format,
    usage: TEXTURE_USAGE_RENDER_ATTACHMENT_COPY_SRC,
  })
  const encoder = device.createCommandEncoder({ label: `futureox-shader-encoder:${handle.shader.id}` })
  const pass = encoder.beginRenderPass({
    label: `futureox-shader-pass:${handle.shader.id}`,
    colorAttachments: [{
      view: texture.createView(),
      clearValue: { r: 0, g: 0, b: 0, a: 0 },
      loadOp: 'clear',
      storeOp: 'store',
    }],
  })
  pass.setPipeline(handle.pipeline)
  pass.setBindGroup(0, bindGroup)
  pass.draw(3, 1, 0, 0)
  pass.end()
  device.queue.submit([encoder.finish()])
  return {
    texture, width, height, disposed: false,
    dispose() {
      if (this.disposed) return
      this.disposed = true
      try { texture.destroy?.() } catch (error) { void error }
    },
  }
}
