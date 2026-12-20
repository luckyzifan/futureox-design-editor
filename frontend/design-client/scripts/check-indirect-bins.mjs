// Local Electron differential check. Compile both host flag settings and
// compare raw RGBA32F words on one adapter, without CPU visibility readback.
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

async function verify() {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter || adapter.info.isFallbackAdapter) throw Error('A hardware adapter is required')
  const device = await adapter.requestDevice()
  device.pushErrorScope('validation')
  const width = 113, height = 75, pitch = 2048
  const cols = Math.ceil(width / 16), rows = Math.ceil(height / 16)
  const texture = () => device.createTexture({ size: [width, height], format: 'rgba32float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING })
  const base = texture(), out = texture()
  const uniform = device.createBuffer({ size: 1024, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const curves = device.createBuffer({ size: 112, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
  const staging = device.createBuffer({ size: pitch * height, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
  const rectangle = new Float32Array(28)
  rectangle.set([1, 0, 19, 23, 0, 19, 0, 0, 0, 23, 0, 0])
  device.queue.writeBuffer(curves, 0, rectangle)
  const [control, candidate] = await Promise.all([window.control.SolidBinPipeline.create(device),
    window.candidate.SolidBinPipeline.create(device)])
  const compare = async (pipeline, scene, cleared) => {
    pipeline.begin()
    if (!pipeline.upload(scene, undefined, 512 * 1024)) throw Error('Upload refused')
    const params = new Float32Array(256)
    params.set([-5, 7, width, height])
    params.set([0, scene.records.length / 12, cols, rows, Number(cleared)], 36)
    device.queue.writeBuffer(uniform, 0, params)
    const encoder = device.createCommandEncoder()
    encoder.beginRenderPass({ colorAttachments: [{ view: base.createView(), loadOp: 'clear', storeOp: 'store',
      clearValue: cleared ? [0, 0, 0, 0] : [.125, .25, .5, 1] }] }).end()
    pipeline.encode(encoder, { buffer: uniform }, curves, base.createView(), out.createView(), cols, rows)
    encoder.copyTextureToBuffer({ texture: out }, { buffer: staging, bytesPerRow: pitch }, [width, height])
    device.queue.submit([encoder.finish()])
    await staging.mapAsync(GPUMapMode.READ)
    const data = new Uint32Array(staging.getMappedRange().slice(0))
    staging.unmap()
    return data
  }
  let count = 0
  for (const cleared of [true, false]) for (const n of [64, 4, 33, 0]) {
    const records = new Uint32Array(Math.max(4,n) * 12)
    const paints = new Float32Array(records.buffer)
    for (let i = 0; i < records.length / 12; i++) {
      const x = n ? [0, 4, 94, 99][i % 4] : 2048
      const y = [8, 11, 63, 67][i % 4]
      records.set([x, y, x + 19, y + 23, x, y, 19, 23], i * 12)
      paints.set([i % 2, i / 64, .25], i * 12 + 8)
    }
    const scene = { records }
    const a = await compare(control, scene, cleared)
    const b = await compare(candidate, scene, cleared)
    if (a.some((word, index) => word !== b[index])) throw Error('Indirect output differs')
    if (n && !b.some(word => word !== 0)) throw Error('Empty scene')
    if (!n && cleared && b.some(Boolean)) throw Error('Stale bin')
    count += width * height * 16
  }
  // Scroll a full, bounded program arena. Every frame replaces one slot
  // and shifts all packet addresses. Check the real device bytes via the
  // returned offsets, including the last frame after wrapping the arena.
  const exerciseArena = async (recycle, pressure = false) => {
    const { ResidentPrograms, uploadProgramSpans, programHistoryWords } = window.programArena
    const programs = 128, words = 64, size = programs * words * 4
    const arena = new ResidentPrograms(size / 4, programs)
    const gpu = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC | GPUBufferUsage.STORAGE })
    const read = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    let uploaded = 0, compared = 0, trimmed = 0, peak = 0
    for (let frame = 0; frame < 132; frame++) {
      const data = new Uint32Array(programs * words)
      const paths = []
      // A changing display allowance shrinks only the cold history. The
      // device buffer remains readable through each completed transition.
      const constrained = pressure && frame >= 36 && frame < 96
      const active = constrained ? programs / 2 : programs
      for (let i = 0; i < active; i++) {
        const id = frame + i
        data.fill(id + 1, i * words, (i + 1) * words)
        // Intentional collisions require exact word equality.
        paths.push({ first: i * words / 4, count: words / 4, fingerprint: [id % 16, 0] })
      }
      const cap = pressure ? programHistoryWords(8*size, constrained ? 7*size : 0) : size/4
      const plan = arena.plan(new Float32Array(data.buffer), paths, frame ? size / 4 : 0, 1024, recycle, cap)
      if (!plan || arena.bytes > cap*4) throw Error('Invalid resident curve plan')
      if (constrained && arena.bytes===size/2) trimmed++
      peak = Math.max(peak,arena.bytes)
      uploaded += uploadProgramSpans(plan, frame > 0, device.queue, gpu)
      const commands = device.createCommandEncoder()
      commands.copyBufferToBuffer(gpu, 0, read, 0, size)
      device.queue.submit([commands.finish()])
      await read.mapAsync(GPUMapMode.READ)
      const result = new Uint32Array(read.getMappedRange())
      for (const path of paths) {
        const from = plan.offsets.get(path.first) * 4
        for (let i = 0; i < words; i++) {
          if (result[from + i] !== data[path.first * 4 + i]) throw Error('Resident program alias mismatch')
        }
      }
      read.unmap()
      compared += active * words * 4
    }
    gpu.destroy()
    read.destroy()
    return { compared, uploaded, trimmed, peak }
  }
  const before = await exerciseArena(false), after = await exerciseArena(true)
  if (after.uploaded >= before.uploaded || after.compared !== before.compared)
    throw Error('Resident program overlap was not exercised')
  const pressure = await exerciseArena(true,true)
  if (pressure.trimmed !== 60 || pressure.peak !== 32768) throw Error('Missing pressure transitions')
  const error = await device.popErrorScope()
  if (error) throw Error(error.message)
  if (candidate.bytes <= control.bytes) throw Error('Indirect variant was not exercised')
  for (const resource of [control, candidate, curves, uniform, staging, out, base]) resource.destroy()
  device.destroy()
  return { vendor: adapter.info.vendor, architecture: adapter.info.architecture, count, before, after, pressure }
}

if (process.versions.electron) {
  const { app, BrowserWindow } = createRequire(import.meta.url)('electron')
  app.whenReady().then(async () => {
    const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
    await window.loadFile(join(process.argv.at(-1), 'index.html'))
    console.log(await window.webContents.executeJavaScript('(' + verify.toString() + ')()'))
    app.exit(0)
  }).catch(error => { console.error(error); app.exit(1) })
} else {
  const { bundleProbe } = await import('./lib/rolldown-bundle.mjs')
  const electron = createRequire(new URL('../../design-desktop/package.json', import.meta.url))('electron')
  const dir = mkdtempSync(join(tmpdir(), 'futureox-indirect-'))
  try {
    for (const name of ['control', 'candidate']) {
      const code = await bundleProbe({
        input: fileURLToPath(new URL('../src/kernel/gpu/solid-bins.ts', import.meta.url)),
        format: 'iife', name, moduleTypes: { '.wgsl': 'text', '.glsl': 'text' },
        define: { 'import.meta.env': JSON.stringify({ VITE_DESIGN_GPU_DRIVEN_BINS: name === 'control' ? '0' : '1' }) },
      })
      writeFileSync(join(dir, name + '.js'), code)
    }
    const programs = await bundleProbe({
      input: fileURLToPath(new URL('../src/kernel/gpu/resident-programs.ts', import.meta.url)),
      format: 'iife', name: 'programArena',
    })
    writeFileSync(join(dir, 'programs.js'), programs)
    writeFileSync(join(dir, 'index.html'), '<!doctype html><script src="programs.js"></script><script src="control.js"></script><script src="candidate.js"></script>')
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawnSync(electron, ['--user-data-dir=' + join(dir, 'profile'), fileURLToPath(import.meta.url), dir],
      { env, timeout: 120000, stdio: 'inherit' })
    if (child.error) throw child.error
    if (child.status !== 0) throw Error('Indirect solid bin check failed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
