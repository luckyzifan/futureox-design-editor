import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { electronAppDirectory, electronLaunchArgs, normalizeElectronAppPath } from './lib/electron-app-path.mjs'
import { gzipSync } from 'node:zlib'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { acceptExactCpuFallback, acceptStrictHostCpu, assertNativeZoomFrame, describeAcceptedZoomFrame, exactFrameTimeoutMs } from './lib/high-zoom-contract.mjs'
import { readPageDocumentIdentity } from './lib/document-identity.mjs'

const desktop = electronAppDirectory(import.meta.url)
const root = path.resolve(desktop, '../..')
const cliArgs = process.argv.slice(2)
for (const arg of cliArgs) assert.match(arg, /^(?:--accept-cpu-fallback|--accept-strict-cpu|--(?:application|fig|sketch|large-sketch)=.+)$/)
const option = name => cliArgs.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3)
const application = normalizeElectronAppPath(option('application') ?? desktop)
await assertCurrentDesktopBuild(application)
const acceptCpuFallback = acceptExactCpuFallback(cliArgs)
const acceptStrictCpu = acceptStrictHostCpu(cliArgs)
const acceptCpu = acceptCpuFallback || acceptStrictCpu
const detailTimeoutMs = exactFrameTimeoutMs(acceptCpuFallback, acceptStrictCpu)
function frameSnapshot(acceptCpu) {
  const frame = {
    dpr: devicePixelRatio,
    status: [...document.querySelectorAll('.kernel-status')].map(node => node.textContent),
    tiles: [...document.querySelectorAll('.kernel-tiles')].map(node => ({ ...node.dataset })),
    presentation: [...document.querySelectorAll('.kernel-presentation')].map(node => ({ ...node.dataset })),
    compositor: [...document.querySelectorAll('.kernel-compositor')].map(node => ({ ...node.dataset })),
  }
  if (!acceptCpu) return frame
  frame.reference = [...document.querySelectorAll('.kernel-reference')].map(node => ({ ...node.dataset }))
  frame.cpuSurface = [...document.querySelectorAll('canvas.kernel-surface')].map(node => ({
    ...node.dataset, bitmapWidth: String(node.width), bitmapHeight: String(node.height),
  }))
  return frame
}
const largeSketch = option('large-sketch')
const fig = option('fig') ?? path.join(root, 'testing/fixtures/user-regression-20261109/01有料素材.fig')
const sketch = option('sketch') ?? path.join(root, 'testing/fixtures/regression/canvas-spatial-blur.sketch')
const portable = path.join(root, 'docs/branding/futureox-desgin.fd')
const svg = path.join(root, 'frontend/design-client/public/branding/futureox-desgin.svg')
const png = path.join(root, 'frontend/design-client/public/branding/futureox-desgin-192.png')
const require = createRequire(path.join(application, '../design-client/package.json'))
const { _electron, expect } = require('@playwright/test')
const electron = createRequire(path.join(application, 'package.json'))('electron')
const scratch = await createTestScratch('desktop-startup-formats-')
const profile = path.join(scratch.root, 'profile')
const marks = [], errors = []
const fixtures = [fig, sketch, portable, svg, png, ...(largeSketch ? [largeSketch] : [])]
const hashes = new Map()
let app, child, page, stage = 'launch'
const report = value => { marks.push(value); console.log(JSON.stringify(value)) }

async function sha256(filename) {
  const digest = createHash('sha256')
  for await (const bytes of createReadStream(filename)) digest.update(bytes)
  return digest.digest('hex')
}

async function launch() {
  const at = performance.now()
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(CORE_|VITE_DESIGN_|FUTUREOX_ACCEPTANCE_PROFILE|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(key)))
  app = await _electron.launch({ executablePath: electron, args: electronLaunchArgs(application, [`--desktop-acceptance-profile=${profile}`]),
    cwd: application, env: scratch.environment({ ...env, CORE_RENDER_DIAGNOSTICS: '1' }), chromiumSandbox: true, timeout: 45000 })
  child = app.process()
  page = await app.firstWindow({ timeout: 45000 })
  page.on('pageerror', error => errors.push(String(error)))
  const facts = await app.evaluate(({ app, BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(candidate => candidate.webContents.getURL().startsWith('design-app:'))
    if (!window) throw Error('The desktop document window is missing')
    window.setContentSize(1280, 820)
    window.showInactive()
    window.webContents.setBackgroundThrottling(false)
    return { electron: process.versions.electron, profile: app.getPath('userData') }
  })
  assert.equal(facts.profile, profile)
  await page.locator('.local-home').waitFor({ timeout: 45000 })
  const homeMs = Math.round(performance.now() - at)
  await page.locator('.app-shell[data-editor-ready="true"]').waitFor({ timeout: 45000 })
  report({ stage: 'startup', homeMs, editorReadyMs: Math.round(performance.now() - at), electron: facts.electron })
}

async function close() {
  if (!app) return
  const owned = app
  app = undefined
  await closeTestElectron({ remove: async () => {} }, owned, child)
}

const authored = (fingerprint = false) => readPageDocumentIdentity(page, { fingerprint })

let lastFrame
async function exactFrame() {
  const at = performance.now()
  await expect.poll(async () => {
    const frame = await page.evaluate(frameSnapshot, acceptCpu)
    try { assertNativeZoomFrame(frame, { acceptCpuFallback, acceptStrictCpu }); lastFrame = frame; return true } catch { return false }
  }, { timeout: detailTimeoutMs }).toBe(true)
  if (acceptCpu && describeAcceptedZoomFrame(lastFrame)?.presentationBackend === 'cpu') {
    const pixels = await page.locator('canvas.kernel-surface[data-frame-visible="true"]').first().evaluate(element => {
      const copy = new OffscreenCanvas(element.width, element.height)
      const ctx = copy.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })
      if (!ctx || !element.width || !element.height) return { width: 0, height: 0, nonzero: 0 }
      ctx.drawImage(element, 0, 0)
      const rgba = ctx.getImageData(0, 0, element.width, element.height).data
      let nonzero = 0
      for (let i = 0; i < rgba.length; i += 4) if (rgba[i] || rgba[i + 1] || rgba[i + 2] || rgba[i + 3]) nonzero++
      return { width: element.width, height: element.height, nonzero }
    })
    assert.ok(pixels.width > 0 && pixels.height > 0 && pixels.nonzero > 0, 'The exact CPU fallback bitmap was empty')
  }
  return Math.round(performance.now() - at)
}
function frameReport(detailMs) {
  const summary = describeAcceptedZoomFrame(lastFrame)
  if (!summary) return { detailMs }
  return {
    detailMs,
    presentationBackend: summary.presentationBackend,
    ...(summary.fallbackPhase !== 'none' || acceptCpu ? {
      fallbackPhase: summary.fallbackPhase,
      fallbackReason: summary.fallbackReason,
    } : {}),
  }
}

async function openFile(filename, before) {
  stage = `open ${path.extname(filename)}`
  const at = performance.now()
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(filename)
  await expect.poll(async () => {
    const next = await authored()
    return !!next?.nodes && next.id !== before?.id
  }, { timeout: 90000 }).toBe(true)
  const doc = await authored()
  const identityMs = Math.round(performance.now() - at)
  const detailMs = await exactFrame()
  const notice = page.getByRole('button', { name: /^(关闭导入提示|Close import notes)$/ })
  if (await notice.isVisible()) await notice.click()
  await expect.poll(() => page.evaluate(async id => (await window.coreDesktop.workspace.head({ id })).status, doc.id), { timeout: 60000 }).toBe('ok')
  report({ stage, fixture: path.basename(filename), nodes: doc.nodes, pages: doc.pages, identityMs, ...frameReport(detailMs) })
  return doc
}

function startupKeys() {
  return page.evaluate(async () => {
    if (!(await indexedDB.databases()).some(db => db.name === 'futureox-startup-artifacts')) return []
    return new Promise(resolve => {
      const request = indexedDB.open('futureox-startup-artifacts')
      request.onerror = () => resolve([])
      request.onsuccess = () => {
        const db = request.result
        const keys = db.transaction('payloads').objectStore('payloads').getAllKeys()
        keys.onsuccess = () => { resolve(keys.result); db.close() }
      }
    })
  })
}

// A deterministic single vector page, opened through the same native/WASM PDF importer.
function samplePdf() {
  const stream = '0.1 0.4 0.8 rg 20 30 100 70 re f\n'
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 140] /Resources <<>> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => { const start = pdf.length; pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; return start })
  return pdf + `xref\n0 5\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Root 1 0 R /Size 5 >>\nstartxref\n${pdf.length}\n%%EOF\n`
}

try {
  await mkdir(profile)
  for (const fixture of fixtures) hashes.set(fixture, await sha256(fixture))
  report({ stage: 'fixtures', hashes: [...hashes].map(([file, sha]) => ({ file: path.basename(file), sha })) })
  await launch()
  const seen = []
  page.on('console', message => { if (message.text().includes('"methodCode":239')) seen.push(message.text()) })
  const first = await openFile(fig)
  const firstDigest = (await authored(true)).digest
  const previewSelector = '[data-testid=canvas][data-startup-preview-ms]'
  stage = 'persist FIG conversion artifact'
  await expect.poll(async () => (await startupKeys()).filter(key => String(key).startsWith('fig/')).length, { timeout: 30000 }).toBe(1)
  stage = 'persist saved workspace preview'
  await expect.poll(async () => (await startupKeys()).filter(key => String(key).startsWith('preview/') && String(key).includes(`/${first.id}/`)).length, { timeout: 30000 }).toBe(1)
  await close()
  stage = 'restart and resume saved project'
  await launch()
  page.on('console', message => { if (message.text().includes('"methodCode":239')) seen.push(message.text()) })
  assert.equal(await authored(), null)
  await page.getByRole('button', { name: /继续编辑|Continue editing/ }).click()
  await expect.poll(async () => (await authored())?.id, { timeout: 60000 }).toBe(first.id)
  await page.locator(previewSelector).waitFor({ timeout: 20000, state: 'attached' })
  report({ stage, previewPainted: true, ...frameReport(await exactFrame()) })
  const second = await openFile(fig, first)
  assert.notEqual(second.id, first.id)
  assert.equal(second.nodes, first.nodes)
  assert.equal(second.pages, first.pages)
  assert.equal((await authored(true)).digest, firstDigest)
  await expect.poll(() => seen.some(line => /"methodCode":239[^}]*"reasonCode":1/.test(line)), { timeout: 15000 }).toBe(true)
  report({ stage: 'verified persisted FIG conversion hit', independentDocument: true, authoredDigest: firstDigest })

  const pdf = path.join(scratch.root, 'vector.pdf'), svgz = path.join(scratch.root, 'shape.svgz'), json = path.join(scratch.root, 'document.json')
  await writeFile(pdf, samplePdf())
  await writeFile(svgz, gzipSync(await readFile(svg)))
  let opened = second
  for (const file of [sketch, svg, svgz, pdf, portable]) opened = await openFile(file, opened)
  const existing = await openFile(portable, opened)
  assert.notEqual(opened.id, existing.id)
  await writeFile(json, await page.evaluate(async id => (await window.coreDesktop.workspace.open({ id })).documentJson, existing.id))
  const derived = [pdf, svgz, json]
  report({ stage: 'derived fixtures', hashes: await Promise.all(derived.map(async file => ({ file: path.basename(file), sha: await sha256(file) }))) })
  const raw = await openFile(json, existing)
  stage = 'append PNG to the current design'
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(png)
  await expect.poll(async () => (await authored())?.nodes, { timeout: 30000 }).toBe(raw.nodes + 1)
  assert.equal((await authored()).id, raw.id)
  report({ stage, ...frameReport(await exactFrame()) })

  stage = 'versioned build resource caching'
  const assetCache = await page.evaluate(async () => {
    const script = [...document.scripts].find(item => item.type === 'module' && /\/assets\/index-/.test(item.src))
    if (!script) throw Error('The renderer bundle is missing')
    const [html, asset] = await Promise.all([fetch('/index.html'), fetch(script.src)])
    await Promise.all([html.body?.cancel(), asset.body?.cancel()])
    return { html: html.headers.get('Cache-Control'), asset: asset.headers.get('Cache-Control') }
  })
  assert.equal(assetCache.html, 'no-store')
  assert.match(assetCache.asset, /immutable/)
  report({ stage, ...assetCache })

  if (largeSketch) {
    stage = 'large Sketch source open'
    await page.locator('input[type=file][accept*=".fd"]').setInputFiles(largeSketch)
    await page.locator('.source-board-navigation').waitFor({ timeout: 120000 })
    await expect.poll(() => page.evaluate(async () => (await window.coreDesktop.largeDocument.status())?.indexedObjects ?? 0), { timeout: 120000 }).toBeGreaterThan(0)
    report({ stage, nativeSource: true })
  }
  for (const [file, digest] of hashes) assert.equal(await sha256(file), digest)
  assert.deepEqual(errors, [])
  report({ stage: 'complete', stages: marks.length, pageErrors: errors.length })
} catch (error) {
  console.error(JSON.stringify({ stage, error: String(error), pageErrors: errors }))
  process.exitCode = 1
} finally {
  try { await close() } finally { await scratch.remove() }
}
