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

const TILED_MAX_RADIUS = 56
const BLOCKS_MIN_RADIUS = 24
const CASE_COUNT = 32
const CASE_KEY = /^\d+-(x|y)-(clamp|zero)$/

async function verify(code, input, spec) {
  const adapter = await navigator.gpu?.requestAdapter()
  const fallback = adapter?.info?.isFallbackAdapter ?? adapter?.isFallbackAdapter
  if (!adapter || fallback !== false) throw Error('Hardware WebGPU required')
  const device = await adapter.requestDevice()
  let failed = false
  let testing = true
  let rejectLost
  const lost = new Promise((_, reject) => { rejectLost = reject })
  lost.catch(() => {})
  device.lost.then(info => {
    if (!testing) return
    failed = true
    rejectLost(Error('WebGPU device lost: ' + (info?.message || info?.reason || 'unknown')))
  })
  device.onuncapturederror = () => { failed = true }
  try {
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
      const tiled = radius >= 1 && radius <= TILED_MAX_RADIUS
      const [pipeline, group] = passes[!tiled ? 0 : radius >= BLOCKS_MIN_RADIUS ? 2 : 1]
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
        let mapped = false
        try {
          await Promise.race([read.mapAsync(GPUMapMode.READ), lost])
          mapped = true
          if (run) samples.push(performance.now() - start)
          const bytes = new Uint8Array(read.getMappedRange())
          // The copy leaves row padding unspecified.
          const dense = new Uint8Array(spec.width * spec.height * 4)
          for (let y = 0; y < spec.height; ++y)
            dense.set(bytes.subarray(y * spec.pitch, y * spec.pitch + spec.width * 4), y * spec.width * 4)
          const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', dense))
          if (digest.toHex() !== row.hash || failed) throw Error('WebGPU readback failed ' + row.key)
        } finally {
          if (mapped) read.unmap()
        }
      }
      samples.sort((a, b) => a - b)
      cases.push({ key: row.key, p50Ms: samples[4], p95Ms: samples[8] })
    }
    return { vendor: adapter.info.vendor, architecture: adapter.info.architecture, cases }
  } finally {
    testing = false
    device.destroy()
  }
}

function validateSpec(spec) {
  if (!spec || !Number.isInteger(spec.width) || !Number.isInteger(spec.height) ||
      spec.width <= 0 || spec.height <= 0 || spec.width > 16384 || spec.height > 16384)
    throw Error('Invalid native dimensions')
  const pitch = Math.ceil(spec.width * 4 / 256) * 256
  if (spec.pitch !== pitch) throw Error('Invalid native pitch')
  if (!Array.isArray(spec.cases) || spec.cases.length !== CASE_COUNT)
    throw Error('Incomplete case set')
  const keys = new Set()
  for (const row of spec.cases) {
    if (!row || typeof row.key !== 'string' || !CASE_KEY.test(row.key) || keys.has(row.key) ||
        !Number.isInteger(row.radius) || row.radius < 1 || row.radius > 1025 ||
        (row.vertical !== 0 && row.vertical !== 1) || (row.clamp !== 0 && row.clamp !== 1))
      throw Error('Invalid native case')
    keys.add(row.key)
  }
}

let win
const cleanup = () => {
  if (win) { win.destroy(); win = undefined }
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}

async function main() {
  const [native, shader] = process.argv.slice(2)
  if (!native || !shader) throw Error('Supply compare-blur and slide-blur.wgsl')
  const output = join(scratch, 'reference')
  const spec = JSON.parse(execFileSync(resolve(native), [resolve(shader), output], { timeout: 120000 }))
  validateSpec(spec)
  for (const row of spec.cases) {
    const bytes = readFileSync(join(output, row.key + '.bin'))
    if (bytes.length !== spec.pitch * spec.height) throw Error('Invalid reference fixture ' + row.key)
    const hash = createHash('sha256')
    for (let y = 0; y < spec.height; ++y)
      hash.update(bytes.subarray(y * spec.pitch, y * spec.pitch + spec.width * 4))
    row.hash = hash.digest('hex')
  }
  win = new BrowserWindow({ show: false, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } })
  await win.loadFile(join(__dirname, 'probe.html'))
  const params = [readFileSync(shader, 'utf8'), readFileSync(join(output, 'input.bin'), 'base64'), spec]
  const browser = await win.webContents.executeJavaScript('(' + verify.toString() + ')(...' + JSON.stringify(params) + ')')
  process.stdout.write(JSON.stringify({ electron: process.versions.electron, chromium: process.versions.chrome, native: spec, browser }) + '\n')
}

app.once('quit', cleanup)
const timeout = setTimeout(() => { cleanup(); app.exit(2) }, 180000)
app.whenReady().then(main).then(() => {
  clearTimeout(timeout)
  app.quit()
}, error => {
  clearTimeout(timeout)
  console.error(error?.stack || error)
  if (error?.stderr) process.stderr.write(error.stderr)
  if (error?.stdout) process.stderr.write(error.stdout)
  cleanup()
  app.exit(1)
})
