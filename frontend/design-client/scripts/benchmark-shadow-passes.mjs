import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

const client = fileURLToPath(new URL('../', import.meta.url))
const repo = resolve(client, '../..')
const { values } = parseArgs({ options: {
  baseline: { type: 'string' }, source: { type: 'string' }, snapshot: { type: 'string' },
  cold: { type: 'string' }, controls: { type: 'boolean' }, output: { type: 'string' },
} })
assert.ok(values.baseline && values.output, '--baseline <commit> and --output <json> are required')
assert.ok(!values.cold || ['A', 'B'].includes(values.cold), '--cold accepts A or B')
if (values.source) assert.notEqual(resolve(values.output), resolve(values.source), 'Output must differ from the source file')
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
const baseline = git('rev-parse', '--verify', values.baseline + '^{commit}').trim()
const modules = new Map(['renderer', 'webgpu'].map(name => {
  const file = 'frontend/design-client/src/kernel/gpu/' + name + '.ts'
  return [resolve(dirname(resolve(repo, file)), name + '.baseline.ts'), git('show', baseline + ':' + file)]
}))
const source = values.source ? await readFile(values.source) : undefined
const sourceSha256 = source && createHash('sha256').update(source).digest('hex')
let snapshot
if (values.snapshot) {
  assert.ok(source && !values.controls, '--snapshot requires --source')
  assert.notEqual(resolve(values.output), resolve(values.snapshot), 'Output must differ from the document snapshot')
  try {
    snapshot = JSON.parse(await readFile(values.snapshot, 'utf8'))
    assert.equal(snapshot.sourceSha256, sourceSha256, 'Snapshot belongs to another Figma source')
    assert.ok(snapshot.document?.pages && snapshot.document?.nodes, 'Invalid imported document snapshot')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}
const server = await createServer({ root: client, logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, strictPort: true },
  plugins: [{ name: 'shadow-ab-control', enforce: 'pre',
    resolveId(id) {
      for (const name of ['renderer', 'webgpu']) {
        if (id === '/baseline-' + name + '.ts') return resolve(client, 'src/kernel/gpu', name + '.baseline.ts')
      }
    },
    load(id) { return modules.get(id) },
  }],
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true,
    args: [...(process.platform === 'darwin' ? ['--use-angle=metal'] : []), '--enable-unsafe-webgpu'] })
  const page = await browser.newPage()
  await page.goto(new URL('gpu-check.html', server.resolvedUrls.local[0]).href)
  const result = await page.evaluate(async ({ source, cold, controls, snapshot, saveSnapshot }) => {
    const { initializePicking } = await import('/src/kernel/picking.ts')
    await initializePicking()
    const { VectorEngine } = await import('/src/generated/design-kernel/design_kernel.js')
    const { decodeScenePacket } = await import('/src/kernel/gpu/scene-packet.ts')
    const { GpuRenderer: RendererA } = await import('/baseline-renderer.ts')
    const { GpuRenderer: RendererB } = await import('/src/kernel/gpu/renderer.ts')
    const { WebGpuDriver: DriverA } = await import('/baseline-webgpu.ts')
    const { WebGpuDriver: DriverB } = await import('/src/kernel/gpu/webgpu.ts')
    const gpu = await navigator.gpu?.requestAdapter()
    if (!gpu || gpu.info.isFallbackAdapter) throw Error('A hardware WebGPU adapter is required')
    const digest = async bytes => {
      const hash = await crypto.subtle.digest('SHA-256', bytes)
      return Array.from(new Uint8Array(hash), v => v.toString(16).padStart(2, '0')).join('')
    }
    const options = (width, height, pageId, x, y, zoom) => ({
      width, height, pageId, view: { x, y, zoom }, rasterProfile: 'analytic', transparent: true, grid: false,
    })
    const children = [], nodes = {}
    for (let i = 0; i < 64; i++) {
      const id = 's' + i
      nodes[id] = { id, name: id, kind: i % 3 === 2 ? 'ellipse' : 'rectangle',
        width: 27.25, height: 26.5, transform: [1, 0, 0, 1, 8.25 + i % 8 * 39, 8.375 + Math.floor(i / 8) * 36],
        fills: [{ kind: 'solid', color: i % 2 ? '#8c4070' : '#278653', opacity: i % 3 ? 1 : .62 }],
        effects: [{ kind: i % 4 === 1 ? 'inner-shadow' : 'shadow', radius: [4, 6, 8, 10][i % 4],
          spread: 0, x: i % 2 ? 1.25 : -1.5, y: 3.125, color: '#145292', opacity: .59, visible: true }],
      }
      children.push(id)
    }
    const scenarios = [{ name: 'shadow-grid', options: options(320, 300, 'p', 0, 0, 1),
      document: { id: 'proof', name: 'Shadow grid', schemaVersion: 16,
        pages: [{ id: 'p', name: 'p', children, background: '#ffffff' }], nodes } }]
    if (controls) {
      const control = structuredClone(scenarios[0])
      control.name = 'fractional-shadow-chain'
      control.options = options(96, 84, 'p', 4.25, -3.125, 1.375)
      control.document.pages[0].children = ['s0', 's1', 's2']
      control.document.nodes = Object.fromEntries(['s0', 's1', 's2'].map(id => [id, control.document.nodes[id]]))
      const first = control.document.nodes.s0
      first.transform = [.875, .25, -.25, .875, 12.125, 9.5]
      first.effects.push({ ...first.effects[0], kind: 'inner-shadow', x: .5, radius: 6, spread: -1.5 })
      control.document.nodes.s1.effects[0].blend = 'multiply'
      const hdr = structuredClone(control)
      hdr.name = 'hdr-shadow-chain'
      hdr.hdr = true
      hdr.document.colorManagement = { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 1000 }
      hdr.document.nodes.s0.fills[0].color = 'color(srgb-linear 4 0.125 -0.02 / 0.75)'
      scenarios.splice(0, scenarios.length, control, hdr)
    }
    let importedDocument
    if ((source || snapshot) && !controls) {
      const { importFig } = await import('/src/import-fig.ts')
      const document = snapshot || importFig(Uint8Array.from(atob(source), c => c.charCodeAt(0))).document
      if (saveSnapshot) importedDocument = document
      for (const [name, board, width, height, zoom] of [
        ['products', '02_E-Commerce_Products', 384, 288, .5],
        ['calendar', '07_Calender_Add_Event', 360, 258, .25],
      ]) {
        const node = Object.values(document.nodes).find(n => n.name === board)
        const page = node && document.pages.find(p => p.children.includes(node.id))
        if (!page) throw Error('Native test file is missing the top-level board ' + board)
        scenarios.push({ name, document, options: options(width, height, page.id,
          -node.transform[4] * zoom, -node.transform[5] * zoom, zoom) })
      }
    }
    const rows = []
    const font = new Uint8Array(await (await fetch('/fonts/NotoSansSC.ttf')).arrayBuffer())
    for (const s of scenarios) {
      const engine = new VectorEngine()
      try {
        engine.load_font(font)
        engine.load_document(JSON.stringify(s.document))
        const packet = engine.compile_gpu_packet(JSON.stringify(s.options))
        const packetSha256 = await digest(packet), scene = decodeScenePacket(packet)
        const image = (uri, bytes = false, level = 0) => {
          const [width, height] = JSON.parse(engine.image_info_at_level(uri, level))
          return { width, height, pixels: bytes ? new Float32Array() : engine.image_linear_at_level(uri, level),
            bytes: bytes ? engine.image_rgba8_at_level(uri, level) : undefined }
        }
        for (const side of (cold ? [cold] : controls ? ['A', 'B'] : ['A', 'B', 'B', 'A', 'B', 'A', 'A', 'B'])) {
          const driver = await (side === 'A' ? DriverA : DriverB).create(true, !!s.hdr, !!s.hdr, true, false)
          const renderer = new (side === 'A' ? RendererA : RendererB)(driver, true, false, image)
          const pass = driver.pass
          let filterBytes = 0, scalarFilters = 0
          try {
            driver.pass = function (target, params, ...rest) {
              if (params[16] === 22) {
                filterBytes += target.bytes
                scalarFilters += Number(!!target.scalarCoverage)
              }
              return pass.call(this, target, params, ...rest)
            }
            for (let frame = 0; frame < (cold || controls ? 1 : 4); frame++) {
              filterBytes = 0
              scalarFilters = 0
              const start = performance.now()
              const output = await renderer.render(scene, true, false)
              const elapsed = performance.now() - start
              const linear = output.linear
              if (!linear || linear.byteLength !== s.options.width * s.options.height * 16) throw Error('Incomplete RGBA32F readback')
              const hdrMaximum = s.hdr ? linear.reduce((a, b) => Math.max(a, b), -Infinity) : undefined
              if (s.hdr && !(hdrMaximum > 1)) throw Error('HDR control did not preserve extended light')
              rows.push({ scenario: s.name, side, frame, packetSha256, linearSha256: await digest(linear),
                elapsed, graph: output.graphMs, finish: output.finishMs, draws: output.drawCalls,
                peak: output.peakTextureBytes, filterBytes, scalarFilters, hdrMaximum })
            }
          } finally { driver.pass = pass; renderer.dispose() }
        }
      } finally { engine.free() }
    }
    return { adapter: { vendor: gpu.info.vendor, architecture: gpu.info.architecture }, rows, importedDocument }
  }, { source: snapshot ? undefined : source?.toString('base64'), snapshot: snapshot?.document,
    saveSnapshot: !!values.snapshot && !snapshot, cold: values.cold, controls: values.controls })
  if (result.importedDocument) {
    await writeFile(values.snapshot, JSON.stringify({ sourceSha256, document: result.importedDocument }), { flag: 'wx' })
  }
  const output = { adapter: result.adapter, rows: result.rows, baseline, candidate: git('rev-parse', 'HEAD').trim(),
    chrome: browser.version(), sourceSha256 }
  await writeFile(values.output, JSON.stringify(output, null, 2) + '\n')
  for (const scenario of new Set(result.rows.map(row => row.scenario))) {
    const rows = result.rows.filter(row => row.scenario === scenario)
    assert.equal(new Set(rows.map(r => r.packetSha256)).size, 1, scenario + ' scene packet changed')
    assert.equal(new Set(rows.map(r => r.linearSha256)).size, 1, scenario + ' RGBA32F mismatch')
  }
} finally { await browser?.close(); await server.close() }
