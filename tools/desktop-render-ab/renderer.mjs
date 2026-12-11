// Build two isolated copies of the real Electron host and its production Vite workers.
// Metrics are injected into these copies only. There is no release telemetry.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { buildInputs } from '../../frontend/design-desktop/scripts/build-inputs.mjs'
import { identityFingerprint } from '../../frontend/design-desktop/scripts/render-diagnostic-build.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const out = join(root, '.local/ab')
const client = join(root, 'frontend/design-client')
const desktop = join(root, 'frontend/design-desktop')
const { build, loadConfigFromFile } = await import(pathToFileURL(join(client, 'node_modules/vite/dist/node/index.js')).href)
const sha = async file => createHash('sha256').update(await readFile(file)).digest('hex')
const replaceOnce = (source, key, value) => {
  assert.equal(source.split(key).length, 2, 'Probe target has changed')
  return source.replace(key, () => value)
}
const mask = /^(CORE_|VITE_|CPU_SCANLINE_|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/
for (const key of Object.keys(process.env)) if (mask.test(key)) delete process.env[key]
const inputs = identityFingerprint(await buildInputs(root))
const wasm = await sha(join(client, 'public/kernel/design_kernel_bg.wasm'))
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
const nativeInfo = join(out, 'native/profile')
await mkdir(out, { recursive: true })
if (process.argv[2] === 'stage') {
  const profile = (await readFile(nativeInfo, 'utf8')).trim()
  assert(['desktop-dev', 'release'].includes(profile))
  const binaries = join(root, 'design-studio/target', profile)
  const suffix = process.platform === 'win32' ? '.exe' : ''
  assert((await readFile(join(binaries, 'design-prepare' + suffix))).includes('FUTUREOX_AB_CPU'),
    'The staged native probe was replaced by an ordinary build')
  for (const bit of ['0', '1']) {
    const host = join(out, 'app' + bit)
    const stamp = JSON.parse(await readFile(join(host, 'probe.json'), 'utf8'))
    assert.equal(stamp.commit, commit)
    assert.equal(stamp.inputs, inputs)
    assert.equal(stamp.wasm, wasm)
    for (const [source, dest] of [['design-prepare', 'bin'], ['futureox-design-desktop-backend', 'sidecar']]) {
      const file = source + suffix
      await mkdir(join(host, 'dist', dest), { recursive: true })
      await cp(join(binaries, file), join(host, 'dist', dest, file))
      stamp[source] = await sha(join(host, 'dist', dest, file))
    }
    if (process.platform === 'darwin') {
      const helper = join(out, 'futureox-sketch-font-outlines')
      if (bit === '0') execFileSync('xcrun', ['swiftc', '-O', join(root, 'design-studio/crates/design-kernel/native/sketch_font_outline.swift'), '-o', helper])
      await cp(helper, join(host, 'dist/bin/futureox-sketch-font-outlines'))
    }
    await writeFile(join(host, 'staged.json'), JSON.stringify({ ...stamp, profile }))
  }
} else {
  await cp(join(root, 'frontend/design-mcp/src'), join(out, 'design-mcp/src'), { recursive: true })
  for (const bit of ['0', '1']) {
    const host = join(out, 'app' + bit)
    const renderer = join(host, 'dist/renderer')
    await mkdir(host)
    for (const item of ['src', 'assets', 'package.json']) await cp(join(desktop, item), join(host, item), { recursive: true })
    await mkdir(join(host, 'dist/fonts'), { recursive: true })
    await cp(join(client, 'public/fonts/NotoSansSC.ttf'), join(host, 'dist/fonts/NotoSansSC.ttf'))
    // Forward only fixed-format numeric counters from the probe child.
    const prep = join(host, 'src/preparation-worker.mjs')
    const src = replaceOnce(await readFile(prep, 'utf8'), "stdio:['pipe','pipe','ignore']", "stdio:['pipe','pipe','pipe']")
    await writeFile(prep, replaceOnce(src, 'const queue=[];', `
      let partial = ''
      child.stderr.on('data', bytes => {
        const lines = (partial + bytes.toString('ascii')).split('\\n')
        partial = lines.pop().slice(-128)
        for (const line of lines) if (/^FUTUREOX_AB_CPU(?: [0-9]{1,12}){6}$/.test(line)) console.log(line)
      })
      const queue=[];`))
    process.env.VITE_DESIGN_SPARSE_VERTEX_UPLOAD = bit
    process.env.VITE_SOURCEMAP = '0'
    const { config } = await loadConfigFromFile({ command: 'build', mode: 'production' }, join(client, 'vite.config.ts'), client)
    const plugins = config.worker?.plugins
    const counter = () => ({
      name: 'isolated-vertex-counts', enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/kernel/gpu/webgpu.ts')) {
          const boundary = 'this.device.queue.writeBuffer(this.vertices!, offset, data))'
          return replaceOnce(code, boundary, boundary + `
            const counts = (globalThis as any).__vertexAB
            counts.curveBytes += curveUpdate?.data.byteLength ?? 0
            counts.withCurves += Number(curves.byteLength > 0)`)
        }
        if (!id.endsWith('/kernel/gpu/resident-geometry.ts')) return
        // Keep one aggregate per worker, no scene keys, URLs, buffers or event log.
        return replaceOnce(code, '  upload(values: Float32Array, sparse: boolean,', `
          upload(values: Float32Array, sparse: boolean, write: (offset: number, data: Uint32Array<ArrayBuffer>) => void) {
            const stats = ((globalThis as any).__vertexAB ??= {
              build: ${bit}, frames: 0, armed: 0, candidates: 0, scans: 0, splits: 0,
              bytes: 0, unsplit: 0, writes: 0, maxBytes: 0, uploadMs: 0, curveBytes: 0, withCurves: 0
            })
            const eligible = values.length >= MIN_SPARSE_WORDS && values.length === this.length
            let first = -1, end = 0, calls = 0
            const start = performance.now()
            const bytes = this.measuredUpload(values, sparse, (offset, data) => {
              if (!calls++) first = offset
              end = offset + data.byteLength
              write(offset, data)
            })
            stats.uploadMs += performance.now() - start
            stats.frames++
            stats.armed += Number(sparse)
            stats.candidates += Number(eligible)
            stats.scans += Number(eligible && sparse)
            stats.splits += Number(calls > 1)
            stats.bytes += bytes
            stats.unsplit += calls ? end - first : 0
            stats.writes += calls
            stats.maxBytes = Math.max(stats.maxBytes, values.byteLength)
            return bytes
          }
          private measuredUpload(values: Float32Array, sparse: boolean,`)
      }
    })
    await build({ ...config, root: client, configFile: false, base: './', logLevel: 'warn',
      worker: { ...config.worker, plugins: () => [...(plugins?.() ?? []), counter()] },
      build: { ...config.build, outDir: renderer, emptyOutDir: true, sourcemap: false } })
    const assets = join(renderer, 'assets')
    const workers = (await readdir(assets)).filter(name => /^render-worker-.*\.js$/.test(name))
    assert.equal(workers.length, 1)
    const worker = join(assets, workers[0])
    const code = await readFile(worker, 'utf8')
    assert(code.includes('__vertexAB') && code.includes('withCurves'), 'Worker counter missing')
    assert.equal(await sha(join(renderer, 'kernel/design_kernel_bg.wasm')), wasm)
    assert.equal(identityFingerprint(await buildInputs(root)), inputs)
    await writeFile(join(host, 'probe.json'), JSON.stringify({ commit, inputs, wasm, bit, worker: await sha(worker) }))
    console.log('Renderer built, sparse switch', bit)
  }
}
