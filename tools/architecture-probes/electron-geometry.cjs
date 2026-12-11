// Standalone Electron/WebGPU probe. It does not launch the editor or use a user profile.
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')
const { createHash } = require('node:crypto')
const root = path.resolve(__dirname, '../..')
const dir = mkdtempSync(path.join(tmpdir(), 'futureox-geometry-'))
app.setPath('userData', dir)
app.on('quit', () => { rmSync(dir, { recursive: true, force: true }) })
const deadline = setTimeout(() => { console.error('Probe timed out'); app.exit(2) }, 180000)

async function compare() {
  const { ResidentGeometry } = await import('./mirror.mjs')
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter || adapter.info?.isFallbackAdapter !== false) throw Error('No hardware WebGPU adapter')
  const device = await adapter.requestDevice()
  device.pushErrorScope('validation')
  const shader = device.createShaderModule({ code: `
    @vertex fn vertex(@location(0) p: vec2f) -> @builtin(position) vec4f {
      return vec4f(p, 0., 1.);
    }
    @fragment fn fragment() -> @location(0) vec4f { return vec4f(.3, .7, 1., 1.); }
  ` })
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module: shader, entryPoint: 'vertex', buffers: [{ arrayStride: 8,
      attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] }] },
    fragment: { module: shader, entryPoint: 'fragment', targets: [{ format: 'rgba8unorm' }] },
  })
  const values = new Float32Array(1 << 20)
  const vbo = device.createBuffer({ size: values.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST })
  const texture = device.createTexture({ size: [64, 64], format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC })
  const read = device.createBuffer({ size: 64 * 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  async function pixels() {
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: texture.createView(), loadOp: 'clear',
      storeOp: 'store', clearValue: [0, 0, 0, 1] }] })
    pass.setPipeline(pipeline)
    pass.setVertexBuffer(0, vbo)
    pass.draw(3)
    pass.draw(3, 1, values.length / 2 - 3)
    pass.end()
    encoder.copyTextureToBuffer({ texture }, { buffer: read, bytesPerRow: 256 }, [64, 64])
    device.queue.submit([encoder.finish()])
    await read.mapAsync(GPUMapMode.READ)
    const bytes = new Uint8Array(read.getMappedRange()).slice()
    read.unmap()
    return bytes
  }
  const write = (offset, data) => device.queue.writeBuffer(vbo, offset, data)
  const upload = []
  let reference
  for (const sparse of [false, true]) {
    const mirror = new ResidentGeometry()
    values.set([-.9, -.6, -.2, -.6, -.5, .7])
    values.set([.2, -.6, .9, -.6, .5, .7], values.length - 6)
    mirror.upload(values, sparse, write)
    const prior = await pixels()
    values[0] = -.45
    values[values.length - 1] = .15
    upload.push(mirror.upload(values, sparse, write))
    const current = await pixels()
    if (!current.some((v, i) => v !== prior[i])) throw Error('No visible difference after edit')
    if (reference && !current.every((v, i) => v === reference[i])) throw Error('GPU pixel mismatch')
    reference = current
  }
  if (upload[0] !== values.byteLength || upload[1] !== 8) throw Error('Unexpected upload')
  // Read the actual device buffer after editing two widely separated slots.
  // Use both build-time polarities and check all untouched bytes as well.
  const transformWrites = []
  for (const enabled of [0, 1]) {
    const { ResidentUniforms } = await import('./uniforms-' + enabled + '.mjs')
    const mirror = new ResidentUniforms(512)
    const size = mirror.data.byteLength
    const dst = device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC })
    const copy = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    const write = (offset, data) => device.queue.writeBuffer(dst, offset, data)
    const slot = (i, x) => [x, i + .25, 16, 24, 0, 0, 1, 1, 800, 600, 0, 0]
    mirror.begin()
    for (let i = 0; i < 512; i++) mirror.set(i, slot(i, i))
    mirror.upload(write)
    mirror.begin()
    mirror.set(0, slot(0, -0))
    mirror.set(511, slot(511, .125))
    const bytes = mirror.upload(write)
    if (bytes !== (enabled ? 512 : size)) throw Error('Unexpected transform traffic')
    transformWrites.push(bytes)
    const encoder = device.createCommandEncoder()
    encoder.copyBufferToBuffer(dst, 0, copy, 0, size)
    device.queue.submit([encoder.finish()])
    await copy.mapAsync(GPUMapMode.READ)
    const expected = new Uint8Array(mirror.data.buffer)
    const actual = new Uint8Array(copy.getMappedRange())
    if (!actual.every((v, i) => v === expected[i])) throw Error('Transform buffer mismatch')
    copy.unmap()
    copy.destroy()
    dst.destroy()
  }
  if (await device.popErrorScope()) throw Error('WebGPU validation failed')
  device.destroy()
  return { upload, transformWrites, pixels: Array.from(reference), fallback: adapter.info?.isFallbackAdapter }
}

app.whenReady().then(async () => {
  const source = readFileSync(path.join(root, 'frontend/design-client/src/kernel/gpu/resident-geometry.ts'), 'utf8')
  writeFileSync(path.join(dir, 'mirror.mjs'), stripTypeScriptTypes(source))
  const uniformSource = readFileSync(path.join(root, 'frontend/design-client/src/kernel/gpu/resident-uniforms.ts'), 'utf8')
  for (const enabled of [0, 1]) {
    const env = { VITE_DESIGN_SPARSE_TRANSFORM_UPLOAD: String(enabled) }
    writeFileSync(path.join(dir, 'uniforms-' + enabled + '.mjs'),
      'import.meta.env=' + JSON.stringify(env) + '\n' + stripTypeScriptTypes(uniformSource, { mode: 'transform' }))
  }
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><meta charset="utf-8"><title>Geometry check</title>')
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } })
  await win.loadFile(path.join(dir, 'index.html'))
  const result = await win.webContents.executeJavaScript('(' + compare.toString() + ')()')
  console.log(JSON.stringify({ electron: process.versions.electron, webgpu: app.getGPUFeatureStatus().webgpu,
    fallback: result.fallback, upload: result.upload, transformWrites: result.transformWrites, rgbaBytes: result.pixels.length,
    sha256: createHash('sha256').update(Buffer.from(result.pixels)).digest('hex') }))
  clearTimeout(deadline)
  win.destroy()
  app.quit()
}).catch(error => { console.error(error.message); app.exit(1) })
