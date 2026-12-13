// Shared WebGPU compute + WebGL2 RGBA32UI readback harness for shader probes.
const FULLSCREEN_TRIANGLE_VS = `#version 300 es
void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.-1.,0.,1.);}`

export type DualGpuProbeOptions<TResult> = {
  label: string
  rowCount: number
  input: Uint32Array
  wgslCode: string
  glslCode: string
  webgpuOutputU32PerRow?: number
  webglInputHeight?: (canvasHeight: number) => number
  compareWebgpu: (values: Uint32Array) => TResult
  compareWebgl2: (values: Uint32Array) => TResult
}

export async function runDualGpuProbe<TResult>(
  options: DualGpuProbeOptions<TResult>,
): Promise<{ webgpu: TResult; webgl2: TResult }> {
  const { label, rowCount, input, wgslCode, glslCode, compareWebgpu, compareWebgl2 } = options
  const outputStride = options.webgpuOutputU32PerRow ?? 1

  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter) throw new Error(`${label} probe requires a WebGPU adapter`)
  const device = await adapter.requestDevice()
  const webgpu = await (async () => {
    try {
      const module = device.createShaderModule({ code: wgslCode })
      const errors = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error')
      if (errors.length) throw new Error(errors.map((m) => `${m.lineNum}:${m.message}`).join('\n'))
      const pipeline = await device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module, entryPoint: 'main' },
      })
      const source = device.createBuffer({
        size: input.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      })
      device.queue.writeBuffer(source, 0, input)
      const size = rowCount * outputStride * 4
      const output = device.createBuffer({
        size,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      })
      const readback = device.createBuffer({
        size,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      })
      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: source } },
          { binding: 1, resource: { buffer: output } },
        ],
      })
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginComputePass()
      pass.setPipeline(pipeline)
      pass.setBindGroup(0, bindGroup)
      pass.dispatchWorkgroups(Math.ceil(rowCount / 64))
      pass.end()
      encoder.copyBufferToBuffer(output, 0, readback, 0, size)
      device.queue.submit([encoder.finish()])
      await readback.mapAsync(GPUMapMode.READ)
      const result = compareWebgpu(new Uint32Array(readback.getMappedRange()))
      readback.unmap()
      return result
    } finally {
      device.destroy()
    }
  })()

  const canvas = new OffscreenCanvas(256, Math.ceil(rowCount / 256))
  const gl = canvas.getContext('webgl2')
  if (!gl) throw new Error(`${label} probe requires WebGL2`)
  const webgl2 = (() => {
    try {
      const makeShader = (type: number, code: string) => {
        const shader = gl.createShader(type)!
        gl.shaderSource(shader, code)
        gl.compileShader(shader)
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
          throw new Error(gl.getShaderInfoLog(shader) || `${label} shader compilation failed`)
        return shader
      }
      const program = gl.createProgram()!
      gl.attachShader(program, makeShader(gl.VERTEX_SHADER, FULLSCREEN_TRIANGLE_VS))
      gl.attachShader(program, makeShader(gl.FRAGMENT_SHADER, glslCode))
      gl.linkProgram(program)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw new Error(gl.getProgramInfoLog(program) || `${label} shader link failed`)
      gl.useProgram(program)
      gl.bindVertexArray(gl.createVertexArray())
      const texture = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      const inputHeight = options.webglInputHeight
        ? options.webglInputHeight(canvas.height)
        : Math.ceil(input.length / (canvas.width * 4))
      const data = new Uint32Array(canvas.width * inputHeight * 4)
      data.set(input)
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA32UI,
        canvas.width,
        inputHeight,
        0,
        gl.RGBA_INTEGER,
        gl.UNSIGNED_INT,
        data,
      )
      const target = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, target)
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, canvas.width, canvas.height)
      gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer())
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0)
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
        throw new Error(`${label} framebuffer incomplete`)
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.uniform1i(gl.getUniformLocation(program, 'inputs'), 0)
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      const readback = new Uint32Array(canvas.width * canvas.height * 4)
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA_INTEGER, gl.UNSIGNED_INT, readback)
      const error = gl.getError()
      if (error !== gl.NO_ERROR) throw new Error(`${label} GL error: ${error}`)
      return compareWebgl2(readback)
    } finally {
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  })()

  return { webgpu, webgl2 }
}
