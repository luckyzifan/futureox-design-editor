// Launch this file with the repository's Electron executable, offline.
const { app, BrowserWindow } = require('electron')
const { readFileSync, mkdtempSync, rmSync } = require('node:fs')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')

const scratch = mkdtempSync(join(tmpdir(), 'futureox-dawn-'))
app.setPath('userData', scratch)
app.enableSandbox()

async function verify(code, input, spec) {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter || adapter.info.isFallbackAdapter) throw Error('Hardware WebGPU required')
  const device = await adapter.requestDevice()
  let failed = false
  device.onuncapturederror = () => { failed = true }
  const module = device.createShaderModule({ code })
  const info = await module.getCompilationInfo()
  if (info.messages.some(m => m.type === 'error')) throw Error('WGSL compilation failed')
  const size = [spec.width, spec.height]
  const layout = { bytesPerRow: spec.pitch, rowsPerImage: spec.height }
  const source = device.createTexture({ size, format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING })
  const target = device.createTexture({ size, format: 'rgba8unorm', usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.STORAGE_BINDING })
  const read = device.createBuffer({ size: spec.pitch * spec.height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  const uniform = device.createBuffer({ size: 1024, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM })
  device.queue.writeTexture({ texture: source }, Uint8Array.fromBase64(input), layout, size)
  const passes = []
  for (const entryPoint of ['slideBox', 'slideBoxTiled', 'slideBoxTiledBlocks']) {
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } })
    const entries = [{ buffer: uniform }, source.createView(), target.createView()].map((resource, binding) => ({ resource, binding }))
    passes.push([pipeline, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries })])
  }
  const cases = []
  for (const row of spec.cases) {
    const { radius, vertical, clamp } = row
    const params = new Float32Array(256)
    params.set(size, 2)
    params.set(size, 6)
    params.set([radius, vertical, clamp], 36)
    const tiled = radius <= 56
    const [pipeline, group] = passes[!tiled ? 0 : radius >= 24 ? 2 : 1]
    const samples = []
    for (let run = 0; run < 10; run++) {
      device.queue.writeBuffer(uniform, 0, params)
      const start = performance.now()
      const encoder = device.createCommandEncoder()
      const compute = encoder.beginComputePass()
      compute.setPipeline(pipeline)
      compute.setBindGroup(0, group)
      if (tiled) compute.dispatchWorkgroups(Math.ceil(spec.width / 16), Math.ceil(spec.height / 16))
      else compute.dispatchWorkgroups(Math.ceil((vertical ? spec.width : spec.height) / 64))
      compute.end()
      encoder.copyTextureToBuffer({ texture: target }, { buffer: read, ...layout }, size)
      device.queue.submit([encoder.finish()])
      await read.mapAsync(GPUMapMode.READ)
      if (run) samples.push(performance.now() - start)
      const bytes = new Uint8Array(read.getMappedRange())
      // The copy leaves row padding unspecified.
      const dense = new Uint8Array(spec.width * spec.height * 4)
      for (let y = 0; y < spec.height; ++y)
        dense.set(bytes.subarray(y * spec.pitch, y * spec.pitch + spec.width * 4), y * spec.width * 4)
      read.unmap()
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', dense))
      if (digest.toHex() !== row.hash || failed) throw Error('WebGPU readback failed ' + row.key)
    }
    samples.sort((a, b) => a - b)
    cases.push({ key: row.key, p50Ms: samples[4], p95Ms: samples[8] })
  }
  device.destroy()
  return { vendor: adapter.info.vendor, architecture: adapter.info.architecture, cases }
}

async function main() {
  const [native, shader] = process.argv.slice(2)
  if (!native || !shader) throw Error('Supply compare-blur and slide-blur.wgsl')
  const output = join(scratch, 'reference')
  const spec = JSON.parse(execFileSync(resolve(native), [resolve(shader), output], { timeout: 120000 }))
  if (spec.cases.length !== 32 || new Set(spec.cases.map(row => row.key)).size !== 32)
    throw Error('Incomplete case set')
  for (const row of spec.cases) {
    const bytes = readFileSync(join(output, row.key + '.bin'))
    const hash = createHash('sha256')
    for (let y = 0; y < spec.height; ++y)
      hash.update(bytes.subarray(y * spec.pitch, y * spec.pitch + spec.width * 4))
    row.hash = hash.digest('hex')
  }
  const win = new BrowserWindow({ show: false, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } })
  await win.loadFile(join(__dirname, 'probe.html'))
  const params = [readFileSync(shader, 'utf8'), readFileSync(join(output, 'input.bin'), 'base64'), spec]
  const browser = await win.webContents.executeJavaScript('(' + verify.toString() + ')(...' + JSON.stringify(params) + ')')
  process.stdout.write(JSON.stringify({ electron: process.versions.electron, chromium: process.versions.chrome, native: spec, browser }) + '\n')
  win.destroy()
}

app.once('quit', () => rmSync(scratch, { recursive: true, force: true, maxRetries: 3 }))
const timeout = setTimeout(() => app.exit(2), 180000)
app.whenReady().then(main).then(() => {
  clearTimeout(timeout)
  app.quit()
}, error => {
  console.error(error.message)
  app.exit(1)
})
