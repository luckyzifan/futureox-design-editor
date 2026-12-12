/** Frozen-source A/B: actual file input, zoom controls, pointer drag and undo.
 * Browser DOM/rAF timings are explicitly not hardware presentation latency. */
import { chromium, expect, type Page } from '@playwright/test'
import { createServer } from 'vite'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { benchmarkFixture, selectBenchmarkLayer } from '../../design-desktop/scripts/lib/benchmark-fixture.mjs'

const [source, fixture, output, repetitions = '3'] = process.argv.slice(2)
if (!source || !fixture || !output) throw Error('Usage: benchmark-figma-interaction.ts SOURCE_ROOT FIXTURE_FD OUTPUT [REPETITIONS]')
await mkdir(output, { recursive: true })
const root = resolve(source), rows: unknown[] = [], errors: string[] = []
const fixtureEnvelope = JSON.parse(await readFile(fixture, 'utf8'))
const fixtureDocument = fixtureEnvelope.document ?? fixtureEnvelope
const target = benchmarkFixture(fixtureDocument, process.env.DESIGN_BENCH_LAYER_ID)
if (!Number.isSafeInteger(Number(repetitions)) || Number(repetitions) < 1) throw Error('Expected a positive repetition count')
const hashes: Record<string, string> = {}
for (const file of ['src/kernel/ProgressiveSurface.tsx', 'src/kernel/canvas-raster-plan.ts', 'src/kernel/tile-scheduler.ts',
  'src/Canvas.tsx', 'src/CanvasEditPreview.tsx', 'src/engine.ts', 'src/kernel/client.ts', 'src/kernel/render-worker.ts', 'public/kernel/design_kernel_bg.wasm'])
  hashes[file] = createHash('sha256').update(await readFile(join(root, file))).digest('hex')
hashes.fixture = createHash('sha256').update(await readFile(fixture)).digest('hex')
const server = await createServer({ root, server: { host: '127.0.0.1', port: 0, strictPort: true } })
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined, page: Page | undefined
try {
  await server.listen()
  browser = await chromium.launch({ headless: true, chromiumSandbox: true, executablePath: process.env.CHROME_PATH,
    args: process.platform === 'darwin' ? ['--use-angle=metal'] : [] })
  for (let repeat = 0; repeat < Number(repetitions); repeat++) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 })
    page = await context.newPage(); const p = page
    p.on('pageerror', e => errors.push(String(e)))
    // This harness has no disk privileges. Inspect the actual Save As payload
    // and cancel the write so the next observation keeps the same document.
    await p.addInitScript(() => {
      localStorage.setItem('forma-render-backend', 'webgpu')
      let command: ((name: string) => void) | undefined
      let receive: ((json: string) => void) | undefined
      const ok = async () => ({ status: 'ok' })
      const cancelled = async () => ({ status: 'cancelled' })
      Object.defineProperty(window, 'coreDesktop', { value: Object.freeze({
        version: 1, renderPolicy: Object.freeze({ cpuOnly: false, hdrDisplay: false }),
        readRecovery: cancelled, writeRecovery: ok, clearRecovery: ok,
        setDirty: async () => {}, openDocument: cancelled, acceptDocument: ok,
        saveDocument: async ({ documentJson }: { documentJson: string }) => {
          receive?.(documentJson)
          return cancelled()
        },
        onCommand: (callback: typeof command) => { command = callback; return () => { command = undefined } },
        onCloseRequested: () => () => {}, respondToClose: async () => ({ accepted: true }),
      }) })
      Object.defineProperty(window, '__readSnapshot', { value: () => new Promise((resolve, reject) => {
        if (!command || receive) return reject(Error('Desktop save handler unavailable'))
        const timer = window.setTimeout(() => { receive = undefined; reject(Error('Snapshot timed out')) }, 30_000)
        receive = json => {
          clearTimeout(timer)
          receive = undefined
          const data = JSON.parse(json)
          resolve(data.document ?? data)
        }
        command('saveAs')
      }) })
    })
    await p.goto(server.resolvedUrls!.local[0], { timeout: 90_000 })
    await expect(p.locator('.app-shell')).toHaveAttribute('data-editor-ready', 'true', { timeout: 60000 })
    await p.locator('.local-home').getByRole('button', { name: 'Figma', exact: true }).click()
    await p.getByTestId('home-new-design').click()
    await expect(p.getByTestId('canvas').first()).toBeVisible()
    await p.locator('input[type=file][accept*=".fd"]').setInputFiles(fixture)
    await expect(p.getByLabel('文档名称', { exact: true })).toHaveValue(fixtureDocument.name, { timeout: 60000 })
    await expect(p.locator('.document-transition')).toHaveCount(0, { timeout: 60000 })
    const canvas = p.getByTestId('canvas'), surface = p.locator('.kernel-tiles')
    const settle = async () => {
      await p.waitForFunction(() => !!document.querySelector('.kernel-status.error') ||
        !!document.querySelector('.kernel-reference[data-detail-ready="true"]') ||
        document.querySelector<HTMLElement>('.kernel-tiles')?.dataset.detailReady === 'true', null, { timeout: 120000 })
      expect(await p.locator('.kernel-status.error').allTextContents()).toEqual([])
      await expect(surface).toHaveAttribute('data-renderer', 'webgpu')
      await expect(surface).toHaveAttribute('data-detail-ready', 'true')
    }
    await settle()
    const snapshot = () => surface.evaluate(el => ({ ...(el as HTMLElement).dataset }))
    const adapter = await p.evaluate(async () => {
      const info = (await navigator.gpu.requestAdapter())?.info
      return info && { vendor: info.vendor, architecture: info.architecture }
    })
    const stored = await p.evaluate(() => (window as any).__readSnapshot())
    expect(benchmarkFixture(stored, target.id)).toEqual(target)
    for (const percent of [25, 50, 100, 47.3, 50, 100]) {
      await p.getByLabel('缩放与视图设置', { exact: true }).click()
      const before = await snapshot(), start = performance.now()
      const input = p.getByLabel('缩放比例', { exact: true })
      await input.fill(String(percent))
      await input.press('Enter')
      if (await input.isVisible()) await input.press('Escape')
      await expect(p.locator('.kernel-presentation')).toHaveAttribute('data-requested-camera-zoom', String(percent / 100))
      await settle()
      rows.push({ repeat, operation: 'zoom', percent, wallMs: performance.now() - start, before, after: await snapshot(), adapter })
    }
    await p.mouse.move(5, 5)
    const canvasPixels = await canvas.screenshot({ path: join(output, `canvas-${repeat}.png`) })
    rows.push({ repeat, operation: 'canvas-hash', sha256: createHash('sha256').update(canvasPixels).digest('hex') })
    // Real layer selection and Shift+2 keep the same object visible on both builds.
    const group = stored.nodes[target.id]
    const readTransform = () => p.evaluate(async id => (await (window as any).__readSnapshot()).nodes[id].transform, target.id)
    await selectBenchmarkLayer(p, group)
    await canvas.focus(); await p.keyboard.press('Shift+2'); await settle()
    const bounds = await p.getByTestId('canvas-selection-outline').first().boundingBox()
    if (!bounds) throw Error('Missing selected group bounds')
    const x = bounds.x + bounds.width * .45, y = bounds.y + bounds.height * .55
    await p.mouse.move(x, y)
    await p.evaluate(() => {
      const records: { at: number; x: number; y: number; nextRafMs?: number }[] = []
      const handler = (e: PointerEvent) => {
        if (!e.buttons) return
        const row = { at: performance.now(), x: e.clientX, y: e.clientY, nextRafMs: undefined as number | undefined }
        records.push(row); requestAnimationFrame(() => { row.nextRafMs = performance.now() - row.at })
      }
      const probe = window as any; probe.__figmaInputProbe = { records, handler }
      document.addEventListener('pointermove', handler, true)
    })
    await p.mouse.down(); await p.mouse.move(x + 96, y + 32, { steps: 24 })
    // Resident GPU moves omit the separate DOM preview; observe the actual
    // canvas and verify the committed geometry below on both implementations.
    await expect(canvas).toHaveAttribute('data-transform-gesture', 'move')
    const held = await canvas.evaluate(el => ({ ...(el as HTMLElement).dataset }))
    await p.screenshot({ path: join(output, `drag-${repeat}.png`) })
    const released = performance.now(); await p.mouse.up(); await settle()
    const inputs = await p.evaluate(() => {
      const probe = (window as any).__figmaInputProbe
      document.removeEventListener('pointermove', probe.handler, true)
      return probe.records
    })
    rows.push({ repeat, operation: 'drag', releaseToDetailMs: performance.now() - released, held, inputs, after: await snapshot() })
    expect(inputs.length).toBeGreaterThan(0)
    await expect.poll(readTransform, { timeout: 30_000 })
      .not.toEqual(group.transform)
    await canvas.focus(); await p.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z'); await settle()
    await expect.poll(readTransform, { timeout: 30_000 })
      .toEqual(group.transform)
    await context.close()
    await writeFile(join(output, 'progress.json'), JSON.stringify({ rows, errors }, null, 2))
  }
  expect(errors).toEqual([])
  await writeFile(join(output, 'results.json'), JSON.stringify({ status: 'passed', hashes, rows, errors,
    scope: 'Chromium DPR2 with a test desktop bridge, actual file input, DOM and rAF timing only' }, null, 2))
  console.log(JSON.stringify({ status: 'passed', output, observations: rows.length }))
} catch (error) {
  await page?.screenshot({ path: join(output, 'failure.png') }).catch(() => {})
  const diagnostic = await page?.evaluate(() => ({
    home: !!document.querySelector('.local-home'),
    canvas: !!document.querySelector('[data-testid="canvas"]'),
    renderer: document.querySelector<HTMLElement>('.kernel-tiles, .kernel-reference')?.dataset.renderer,
    backend: document.querySelector<HTMLElement>('.kernel-presentation')?.dataset.presentationBackend,
    fallback: document.querySelector<HTMLElement>('.kernel-presentation')?.dataset.fallbackPhase,
  })).catch(() => null)
  await writeFile(join(output, 'results.json'), JSON.stringify({ status: 'failed', error: String(error), hashes, rows, errors, diagnostic }, null, 2))
  console.error(JSON.stringify({ status: 'failed', error: String(error), output })); process.exitCode = 1
} finally { await browser?.close(); await server.close() }
