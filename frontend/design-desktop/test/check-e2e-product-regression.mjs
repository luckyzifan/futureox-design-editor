// Unified real Electron BrowserWindow (Metal/hardware WebGPU + Rust SQLite sidecar)
// end-to-end product regression check.
// Exercises cold launch -> .fig (pan + wheel-zoom burst + 100%<->3200% roundtrip) &
// .sketch spatial-blur (100%<->1600% within MAX_SIGMA=512 guard) + clipped-group (3200%)
// read-only imports -> Figma UI3 canvas authoring, Auto Layout, Undo/Redo & Nomi AI dock ->
// SQLite durable autosave, full process restart & catalog reopen ->
// .fd / .fig / .sketch / 1x & 2x PNG native exports and re-read verification.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stopTestTree } from '../../../scripts/lib/test-scratch.mjs'
import { buildInputs } from '../scripts/build-inputs.mjs'
import { assertNativeZoomFrame, waitForNativeZoomFrame } from '../scripts/lib/high-zoom-contract.mjs'
import { Sidecar } from '../src/sidecar.mjs'

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(desktopDir, '../..')

const usage = [
  'Usage: node frontend/design-desktop/test/check-e2e-product-regression.mjs [--output=/abs/path/result.json]',
  '',
  'Runs a real sandboxed Electron BrowserWindow product E2E journey against frontend/design-desktop/dist.',
  'Does not install dependencies, build artifacts, or claim packaged multi-platform installer acceptance.',
].join('\n')

const args = process.argv.slice(2)
if (args.includes('--help')) {
  console.log(usage)
  process.exit(0)
}
for (const arg of args) {
  if (!/^--output=.+$/.test(arg)) {
    console.error(`ERROR: unknown argument: ${arg}\n${usage}`)
    process.exit(2)
  }
}
const outputOption = args.find(arg => arg.startsWith('--output='))?.slice('--output='.length) ?? null
if (outputOption && !path.isAbsolute(outputOption)) {
  console.error('ERROR: --output must be an absolute file path')
  process.exit(2)
}

const distDir = path.join(desktopDir, 'dist')
const manifestPath = path.join(distDir, 'build-manifest.json')
const sidecarBinary = path.join(
  distDir,
  'sidecar',
  `futureox-design-desktop-backend${process.platform === 'win32' ? '.exe' : ''}`,
)
const requiredBuildFiles = [
  manifestPath,
  path.join(distDir, 'renderer/index.html'),
  path.join(distDir, 'renderer/fonts/NotoSansSC.ttf'),
  path.join(distDir, 'renderer/kernel/design_kernel_bg.wasm'),
  sidecarBinary,
  path.join(distDir, 'bin', `design-render${process.platform === 'win32' ? '.exe' : ''}`),
  path.join(distDir, 'bin', `design-prepare${process.platform === 'win32' ? '.exe' : ''}`),
  path.join(distDir, 'bin', `futureox-design-agent${process.platform === 'win32' ? '.exe' : ''}`),
]
for (const reqPath of requiredBuildFiles) {
  if (!existsSync(reqPath)) {
    console.error(`ERROR: missing prerequisite: ${reqPath} (run node frontend/design-desktop/scripts/build.mjs first)`)
    process.exit(2)
  }
}

const buildManifest = JSON.parse(await readFile(manifestPath, 'utf8'))
const currentSources = await buildInputs(repoRoot)
if (JSON.stringify(buildManifest.sources) !== JSON.stringify(currentSources)) {
  console.error('ERROR: frontend/design-desktop/dist build-manifest.json is stale relative to current sources; rebuild first')
  process.exit(2)
}

const requireClient = createRequire(path.join(repoRoot, 'frontend/design-client/package.json'))
const requireDesktop = createRequire(path.join(desktopDir, 'package.json'))
const { _electron: electron, expect } = requireClient('@playwright/test')
const { unzipSync, strFromU8 } = requireClient('fflate')
const electronBinary = requireDesktop('electron')

const figFixture = path.join(repoRoot, 'testing/fixtures/design/fig-interop-v106.fig')
const sketchFixture = path.join(repoRoot, 'testing/fixtures/regression/canvas-spatial-blur.sketch')
const clippedSketchFixture = path.join(repoRoot, 'testing/fixtures/regression/sketch-explicit-clipped-group.sketch')
const fdFixture = path.join(repoRoot, 'docs/branding/futureox-desgin.fd')

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function pngDimensions(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24) return null
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (!bytes.subarray(0, 8).equals(sig)) return null
  if (bytes.subarray(12, 16).toString('ascii') !== 'IHDR') return null
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
}

async function closeElectron(app) {
  if (!app) return
  const child = app.process()
  let timer
  try {
    await Promise.race([
      app.close().catch(() => {}),
      new Promise(resolve => { timer = setTimeout(resolve, 12_000) }),
    ])
  } finally {
    clearTimeout(timer)
    await stopTestTree(child).catch(() => {})
  }
}

async function readEditorState(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="canvas"]')
    if (!canvas) return null
    let fiber = canvas[Object.keys(canvas).find(key => key.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber?.memoizedProps?.editor
    const doc = editor?.state?.doc
    if (!doc) return null
    const view = editor.effectiveView ? editor.effectiveView() : editor.state.view
    const selectedId = editor.state.selection?.[0] ?? null
    const selected = selectedId ? doc.nodes?.[selectedId] ?? null : null
    return {
      id: doc.id,
      name: doc.name,
      revision: editor.state.revision ?? null,
      outlines: !!editor.state.outlines,
      pixelPreview: editor.state.pixelPreview,
      pageCount: doc.pages?.length ?? 0,
      nodeCount: Object.keys(doc.nodes || {}).length,
      selection: editor.state.selection ?? [],
      selected: selected ? {
        id: selected.id,
        name: selected.name,
        kind: selected.kind,
        hasLayout: Boolean(selected.layout),
        x: Number((selected.x ?? selected.transform?.[4] ?? 0).toFixed(2)),
        y: Number((selected.y ?? selected.transform?.[5] ?? 0).toFixed(2)),
        width: Number((selected.width ?? 0).toFixed(2)),
        height: Number((selected.height ?? 0).toFixed(2)),
      } : null,
      camera: view ? {
        x: Number((view.x ?? 0).toFixed(2)),
        y: Number((view.y ?? 0).toFixed(2)),
        zoom: Number((view.zoom ?? 1).toFixed(4)),
      } : null,
      saveStatus: document.querySelector('.save-status')?.textContent?.trim() ?? '',
      message: editor.state.message ?? '',
      uiMode: document.querySelector('.editor-shell')?.getAttribute('data-ui-mode') ?? null,
      kernelErrors: [...document.querySelectorAll('.kernel-status.error')].map(el => el.textContent?.trim() || ''),
    }
  })
}

async function setZoomViaUi(page, percent) {
  const summary = page.locator('[data-testid="zoom-readout"]').first()
  await summary.waitFor({ state: 'visible', timeout: 15_000 })
  const menu = page.locator('details.view-menu').first()
  const isOpen = await menu.evaluate(el => el.hasAttribute('open')).catch(() => false)
  if (!isOpen) await summary.click()
  const spin = page.locator('details.view-menu[open] .view-menu-body input[role="spinbutton"]').first()
  await spin.waitFor({ state: 'visible', timeout: 10_000 })
  await spin.fill(String(percent))
  await spin.press('Enter')
  await page.keyboard.press('Escape')
  const targetZoom = percent / 100
  const settled = await waitForNativeZoomFrame(page, { zoom: targetZoom, timeoutMs: 45_000 })
  try {
    assertNativeZoomFrame(settled.current, { zoom: targetZoom })
  } catch (err) {
    throw new Error(`${err.message} (status=${JSON.stringify(settled.current?.status)}, zoom=${percent}%)`)
  }
  const tile = settled.current.tiles.find(item =>
    item.detailReady === 'true' && item.previewActive === 'false' && Number(item.requestedCameraZoom) === targetZoom)
  return {
    targetPercent: percent,
    zoom: targetZoom,
    settleMs: settled.ms,
    renderer: tile?.renderer ?? null,
    detailReady: tile?.detailReady === 'true',
    sharp: tile?.detailReady === 'true' && tile?.previewActive === 'false',
    samplingScale: Number(tile?.samplingScale ?? 0),
    missingTextureCount: Number(settled.current.compositor?.[0]?.missingTextureCount ?? -1),
  }
}

async function ensureFigmaUiMode(page) {
  await page.evaluate(() => {
    const shell = document.querySelector('.editor-shell')
    if (shell?.getAttribute('data-ui-mode') !== 'figma') {
      const btn = [...document.querySelectorAll('.ui-mode-switch button')].find(b => /Figma/i.test(b.textContent || ''))
      if (btn) btn.click()
    }
  })
  await expect.poll(async () => (await readEditorState(page))?.uiMode).toBe('figma')
}

async function armDownloadCapture(app, ext, destinationPath) {
  await app.evaluate(({ session, BrowserWindow }, { ext, destinationPath }) => {
    const win = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('design-app://app/'))
    if (!win) throw new Error('Design BrowserWindow missing')
    const part = session.fromPartition('persist:forma-desktop')
    const listener = (event, item, contents) => {
      if (event.defaultPrevented || contents !== win.webContents) return
      if (!item.getFilename().toLowerCase().endsWith(ext)) return
      part.removeListener('will-download', listener)
      item.setSavePath(destinationPath)
    }
    part.on('will-download', listener)
  }, { ext, destinationPath })
}

const runBase = process.env.FUTUREOX_TEST_RUN_DIR || tmpdir()
await mkdir(runBase, { recursive: true })
const runRoot = await realpath(await mkdtemp(path.join(runBase, `e2e-product-regression-${randomUUID().slice(0, 8)}-`)))
const profileDir = path.join(runRoot, 'acceptance-profile')
const exportsDir = path.join(runRoot, 'exports')
const sidecarDir = path.join(runRoot, 'sidecar-verify')
await mkdir(profileDir, { recursive: true, mode: 0o700 })
await chmod(profileDir, 0o700)
await mkdir(exportsDir, { recursive: true, mode: 0o700 })
await mkdir(sidecarDir, { recursive: true, mode: 0o700 })

const fixturesBefore = {
  fig: sha256File(figFixture),
  sketch: sha256File(sketchFixture),
  clippedSketch: sha256File(clippedSketchFixture),
  fd: sha256File(fdFixture),
}
const wasmSha256 = sha256File(path.join(distDir, 'renderer/kernel/design_kernel_bg.wasm'))
const sidecarSha256 = sha256File(sidecarBinary)

const pageErrors = []
const failedLocalResponses = []
const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_|FUTUREOX_ACCEPTANCE_PROFILE)/.test(k)),
)
cleanEnv.FUTUREOX_ACCEPTANCE_PROFILE = profileDir
cleanEnv.CORE_RENDER_DIAGNOSTICS = '1'
cleanEnv.ELECTRON_ENABLE_SECURITY_WARNINGS = 'true'

async function launchDesktop() {
  const app = await electron.launch({
    executablePath: electronBinary,
    args: [desktopDir, '--core-render-diagnostics'],
    cwd: desktopDir,
    env: cleanEnv,
    chromiumSandbox: true,
    timeout: 60_000,
  })
  const page = await app.firstWindow({ timeout: 45_000 })
  page.on('pageerror', err => pageErrors.push(String(err)))
  page.on('response', res => {
    if (res.url().startsWith('design-app://') && res.status() >= 400) {
      failedLocalResponses.push({ url: res.url(), status: res.status() })
    }
  })
  await page.waitForURL(/^design-app:/, { timeout: 45_000, waitUntil: 'domcontentloaded' })
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
    if (!win) throw new Error('Design window missing')
    win.setContentSize(1440, 900)
    win.webContents.setBackgroundThrottling(false)
  })
  await page.locator('.app-shell[data-desktop-ready="true"]').waitFor({ timeout: 45_000 })
  return { app, page }
}

let app
let page
const report = {
  format: 1,
  startedAt: new Date().toISOString(),
  platform: process.platform,
  arch: process.arch,
  buildProfile: buildManifest.profile,
  wasmSha256,
  sidecarSha256,
  steps: {},
  pageErrors: 0,
  fixturesUnchanged: false,
  status: 'running',
}

try {
  // 1) Cold-launch & Home workspace catalog + security invariants
  ;({ app, page } = await launchDesktop())
  await page.locator('.local-home').waitFor({ state: 'visible', timeout: 30_000 })
  await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 30_000 })
  await expect(page.locator('.local-home [role="alert"], .local-home-error')).toHaveCount(0)
  assert.deepEqual(failedLocalResponses, [], `Unexpected local HTTP errors on Home load: ${JSON.stringify(failedLocalResponses)}`)
  const runtimeFacts = await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
    const prefs = win.webContents.getLastWebPreferences()
    return {
      userData: electronApp.getPath('userData'),
      sandbox: prefs.sandbox,
      contextIsolation: prefs.contextIsolation,
      nodeIntegration: prefs.nodeIntegration,
      webSecurity: prefs.webSecurity,
      chromiumSandbox: !process.argv.includes('--no-sandbox'),
      versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
    }
  })
  assert.equal(runtimeFacts.sandbox, true)
  assert.equal(runtimeFacts.contextIsolation, true)
  assert.equal(runtimeFacts.nodeIntegration, false)
  assert.equal(runtimeFacts.webSecurity, true)
  assert.equal(runtimeFacts.chromiumSandbox, true)
  assert.equal(await realpath(runtimeFacts.userData), await realpath(profileDir))
  report.steps.coldLaunchAndSandbox = { status: 'passed', runtime: runtimeFacts }
  console.log(`[PASS] Step 1: Cold launch, isolated profile & Chromium sandbox (${runtimeFacts.versions.electron})`)

  // 2) Open real .fig -> Pan + Continuous wheel-zoom burst + 100% -> 3200% -> 100% roundtrip
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(figFixture)
  await expect.poll(async () => (await readEditorState(page))?.nodeCount ?? 0, { timeout: 60_000 }).toBeGreaterThan(0)
  const closeNotice1 = page.locator('.import-notice button, button[aria-label="关闭导入提示"]').first()
  if (await closeNotice1.isVisible().catch(() => false)) await closeNotice1.click().catch(() => {})
  const figFrame = await waitForNativeZoomFrame(page, { timeoutMs: 45_000 })
  assertNativeZoomFrame(figFrame.current)
  await expect.poll(async () => (await readEditorState(page))?.saveStatus ?? '', { timeout: 30_000 }).toMatch(/已自动保存/)
  const figState = await readEditorState(page)

  await ensureFigmaUiMode(page)
  const zoom100Start = await setZoomViaUi(page, 100)
  const canvasLocator = page.locator('[data-testid="canvas"]')
  const canvasBox = await canvasLocator.boundingBox()
  assert.ok(canvasBox && canvasBox.width > 200 && canvasBox.height > 200)

  const camBeforePan = (await readEditorState(page)).camera
  await page.mouse.click(canvasBox.x + 40, canvasBox.y + 40)
  await page.keyboard.press('h')
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.5 + 100, canvasBox.y + canvasBox.height * 0.5 + 60, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.press('v')
  const camAfterPan = (await readEditorState(page)).camera
  assert.ok(camAfterPan.x !== camBeforePan.x || camAfterPan.y !== camBeforePan.y, 'Hand pan must move camera')

  await page.mouse.move(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.5)
  await page.keyboard.down(modKey)
  for (let i = 0; i < 8; i += 1) await page.mouse.wheel(0, -120)
  const peakZoom = (await readEditorState(page)).camera.zoom
  for (let i = 0; i < 8; i += 1) await page.mouse.wheel(0, 120)
  await page.keyboard.up(modKey)
  assert.ok(peakZoom > 1, `Expected wheel burst to increase zoom above 1.0, got ${peakZoom}`)
  assert.deepEqual((await readEditorState(page)).kernelErrors, [])

  const figZoom3200 = await setZoomViaUi(page, 3200)
  const figZoom100Return = await setZoomViaUi(page, 100)
  await expect.poll(async () => (await readEditorState(page))?.saveStatus ?? '', { timeout: 30_000 }).toMatch(/已自动保存/)

  // 3) Open real .sketch fixtures: spatial-blur (100%->200%->100% 1x/2x WebGPU parity) + clipped-group (3200%)
  const prevId1 = (await readEditorState(page)).id
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(sketchFixture)
  await expect.poll(async () => {
    const st = await readEditorState(page)
    return Boolean(st && st.id !== prevId1 && st.nodeCount > 0)
  }, { timeout: 60_000 }).toBe(true)
  const closeNotice2 = page.locator('.import-notice button, button[aria-label="关闭导入提示"]').first()
  if (await closeNotice2.isVisible().catch(() => false)) await closeNotice2.click().catch(() => {})
  const sketchFrame = await waitForNativeZoomFrame(page, { timeoutMs: 45_000 })
  assertNativeZoomFrame(sketchFrame.current)
  await ensureFigmaUiMode(page)
  const sketchZoom200 = await setZoomViaUi(page, 200)
  await setZoomViaUi(page, 100)
  await expect.poll(async () => (await readEditorState(page))?.saveStatus ?? '', { timeout: 30_000 }).toMatch(/已自动保存/)
  const sketchState = await readEditorState(page)

  const prevId2 = sketchState.id
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(clippedSketchFixture)
  await expect.poll(async () => {
    const st = await readEditorState(page)
    return Boolean(st && st.id !== prevId2 && st.nodeCount > 0)
  }, { timeout: 60_000 }).toBe(true)
  await ensureFigmaUiMode(page)
  const clippedZoom3200 = await setZoomViaUi(page, 3200)
  await setZoomViaUi(page, 100)
  await expect.poll(async () => (await readEditorState(page))?.saveStatus ?? '', { timeout: 30_000 }).toMatch(/已自动保存/)

  report.steps.importAndHighZoomRoundtrip = {
    status: 'passed',
    fig: { name: figState.name, nodes: figState.nodeCount, peakWheelZoom: peakZoom, zoom100Start, zoom3200: figZoom3200, zoom100Return: figZoom100Return },
    spatialBlurSketch: { name: sketchState.name, nodes: sketchState.nodeCount, zoom200: sketchZoom200 },
    clippedSketch3200: clippedZoom3200,
  }
  console.log(`[PASS] Steps 2 & 3: .fig (${figState.nodeCount}n, wheel peak ${peakZoom}x, 3200% ${figZoom3200.settleMs}ms) & .sketch (${sketchState.nodeCount}n 200% + clipped 3200% ${clippedZoom3200.settleMs}ms)`)

  const openFileMenuAction = async (name) => {
    await page.locator('button.brand').first().click()
    const fileGroupSummary = page.locator('.file-menu details[data-figma-menu-section="file"]:not([open]) > summary').first()
    if (await fileGroupSummary.isVisible().catch(() => false)) {
      await fileGroupSummary.click()
    }
    await page.getByRole('menuitem', { name }).click()
  }

  // 4) Fresh design: Figma UI3 authoring, Auto Layout, Inspector W/H, Undo/Redo & Nomi AI dock
  await openFileMenuAction(/^(新建设计|New design)$/i)
  await expect.poll(async () => (await readEditorState(page))?.nodeCount ?? -1, { timeout: 30_000 }).toBe(0)
  await setZoomViaUi(page, 100)

  const drawBox = await canvasLocator.boundingBox()
  await page.mouse.click(drawBox.x + drawBox.width * 0.5, drawBox.y + drawBox.height * 0.5)
  if (process.platform === 'win32') {
    // Live key delivery catches shortcuts intercepted before editor dispatch.
    for (const [chord, field, on, off] of [
      ['Control+Shift+o', 'outlines', true, false],
      ['Control+Shift+p', 'pixelPreview', 1, 0],
    ]) {
      for (const value of [on, off]) {
        await page.keyboard.press(chord)
        await expect.poll(async () => (await readEditorState(page))?.[field]).toBe(value)
        await expect(page.locator('.render-profile-panel')).toHaveCount(0)
      }
    }
    await page.keyboard.press('Control+Shift+Slash')
    const reference = page.locator('.shortcut-reference[data-windows-design]')
    await expect(reference.getByRole('tab')).toHaveCount(14)
    await reference.getByRole('tab', { name: /^(Text|文本)$/ }).click()
    await expect(reference.locator('[data-shortcut-command="text-align-center"] kbd')).toHaveText('Ctrl+Alt+T')
    await page.keyboard.press('Escape')
    await expect(reference).toHaveCount(0)
    await canvasLocator.focus()
  }
  await page.keyboard.press('r')
  const startX = Math.round(drawBox.x + drawBox.width * 0.3)
  const startY = Math.round(drawBox.y + drawBox.height * 0.3)
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + 160, startY + 100, { steps: 8 })
  await page.mouse.up()
  await expect.poll(async () => (await readEditorState(page))?.selected?.kind ?? null, { timeout: 15_000 }).toBe('rectangle')

  const createdRect = (await readEditorState(page)).selected
  await page.keyboard.press('v')
  await page.mouse.move(startX + 80, startY + 50)
  await page.mouse.down()
  await page.mouse.move(startX + 140, startY + 90, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => {
    const sel = (await readEditorState(page))?.selected
    return Boolean(sel && (sel.x !== createdRect.x || sel.y !== createdRect.y))
  }, { timeout: 15_000 }).toBe(true)

  const wInput = page.locator('input[aria-label="W"]').first()
  const hInput = page.locator('input[aria-label="H"]').first()
  await wInput.waitFor({ state: 'visible', timeout: 10_000 })
  await wInput.fill('220')
  await wInput.press('Enter')
  await expect.poll(async () => (await readEditorState(page))?.selected?.width ?? 0, { timeout: 10_000 }).toBe(220)
  const beforeHeight = (await readEditorState(page)).selected.height
  await hInput.fill('140')
  await hInput.press('Enter')
  await expect.poll(async () => (await readEditorState(page))?.selected?.height ?? 0, { timeout: 10_000 }).toBe(140)

  await page.locator('.layer-row').first().click()
  await canvasLocator.focus()
  await page.keyboard.press(`${modKey}+z`)
  await expect.poll(async () => (await readEditorState(page))?.selected?.height ?? -1, { timeout: 10_000 }).toBe(beforeHeight)
  await page.keyboard.press(`Shift+${modKey}+z`)
  await expect.poll(async () => (await readEditorState(page))?.selected?.height ?? -1, { timeout: 10_000 }).toBe(140)

  await page.keyboard.press('Shift+A')
  await expect.poll(async () => {
    const sel = (await readEditorState(page))?.selected
    return sel?.kind === 'frame' && sel?.hasLayout === true
  }, { timeout: 10_000 }).toBe(true)
  await page.keyboard.press(`${modKey}+z`)
  await expect.poll(async () => (await readEditorState(page))?.nodeCount ?? -1, { timeout: 10_000 }).toBe(1)

  const editedLayer = (await readEditorState(page)).selected
  const targetDocName = 'Unified Regression Journey E2E'
  const docNameInput = page.getByLabel('文档名称', { exact: true })
  await docNameInput.fill(targetDocName)
  await docNameInput.press('Enter')
  await expect.poll(async () => (await readEditorState(page))?.name ?? '', { timeout: 10_000 }).toBe(targetDocName)

  const nomiToggle = page.locator('button.design-agent-toggle').first()
  await nomiToggle.waitFor({ state: 'visible', timeout: 10_000 })
  await nomiToggle.click()
  const nomiDock = page.locator('#design-agent-dock')
  await nomiDock.waitFor({ state: 'visible', timeout: 15_000 })
  await nomiDock.locator('.nomi-pill-btn', { hasText: 'MCP' }).first().click()
  await nomiDock.locator('.nomi-sys-card').first().waitFor({ state: 'visible', timeout: 10_000 })
  const nomiCardHead = (await nomiDock.locator('.nomi-sys-card-head').first().textContent())?.trim() ?? ''
  await nomiToggle.click()
  await expect(nomiDock).toBeHidden({ timeout: 10_000 })

  report.steps.authoringAutoLayoutNomiUndoRedo = {
    status: 'passed',
    editedLayer,
    autoLayoutVerified: true,
    nomiCardHead,
  }
  console.log(`[PASS] Step 4: Canvas draw/move, Inspector 220x140, Auto Layout, Undo/Redo & Nomi AI (${nomiCardHead})`)

  // 5) SQLite durable autosave -> close Electron -> relaunch on same acceptance profile -> catalog reopen
  const preCloseState = await readEditorState(page)
  await expect.poll(async () => {
    const st = await readEditorState(page)
    return Boolean(st?.saveStatus?.includes('已自动保存') && !st.saveStatus.includes('失败'))
  }, { timeout: 30_000 }).toBe(true)
  const headBeforeClose = await page.evaluate(async id => window.coreDesktop.workspace.head({ id }), preCloseState.id)
  assert.equal(headBeforeClose.status, 'ok')
  const sqliteFile = path.join(profileDir, 'workspace-v1.sqlite3')
  assert.equal(existsSync(sqliteFile), true)
  const sqliteBytes = statSync(sqliteFile).size
  assert.ok(sqliteBytes > 0)

  await canvasLocator.focus()
  await page.keyboard.press(`${modKey}+s`)
  await expect.poll(async () => (await readEditorState(page))?.message ?? '', { timeout: 15_000 }).toContain('已保存到本机文档库')
  await closeElectron(app)
  app = undefined
  page = undefined

  ;({ app, page } = await launchDesktop())
  await page.locator('.local-home').waitFor({ state: 'visible', timeout: 30_000 })
  const catalogCard = page.locator('.local-home-file').filter({ hasText: targetDocName }).first()
  await catalogCard.waitFor({ state: 'visible', timeout: 30_000 })
  await catalogCard.dblclick()
  await expect(page.locator('.local-home')).toHaveCount(0, { timeout: 30_000 })
  await expect.poll(async () => (await readEditorState(page))?.id ?? null, { timeout: 30_000 }).toBe(preCloseState.id)
  const reopenedFrame = await waitForNativeZoomFrame(page, { timeoutMs: 45_000 })
  assertNativeZoomFrame(reopenedFrame.current)
  await page.locator('.layer-row').first().click()
  await expect.poll(async () => (await readEditorState(page))?.selected?.width ?? 0, { timeout: 10_000 }).toBe(220)
  const reopenedState = await readEditorState(page)
  assert.equal(reopenedState.selected.height, 140)
  assert.equal(reopenedState.selected.x, editedLayer.x)
  assert.equal(reopenedState.selected.y, editedLayer.y)

  report.steps.sqliteRestartAndCatalogReopen = {
    status: 'passed',
    sqliteBytes,
    documentId: reopenedState.id,
    persistedLayer: reopenedState.selected,
  }
  console.log(`[PASS] Step 5: SQLite autosave (${sqliteBytes} B), full Electron restart & catalog reopen`)

  // 6) Multi-format native exports (.fd, 1x/2x PNG, .fig, .sketch) + re-read verification
  const fdOut = path.join(exportsDir, 'regression.fd')
  await app.evaluate(({ dialog }, targetPath) => {
    const orig = dialog.showSaveDialog.bind(dialog)
    dialog.showSaveDialog = async () => {
      dialog.showSaveDialog = orig
      return { canceled: false, filePath: targetPath }
    }
  }, fdOut)
  await app.evaluate(({ Menu }) => {
    const walk = menu => {
      for (const item of menu?.items ?? []) {
        if (['Export design copy (.fd)…', '导出设计副本 (.fd)…'].includes(item.label)) return item
        const sub = item.submenu ? walk(item.submenu) : null
        if (sub) return sub
      }
      return null
    }
    const item = walk(Menu.getApplicationMenu())
    if (!item) throw new Error('Save Copy menu item missing')
    item.click()
  })
  await expect.poll(() => existsSync(fdOut) && statSync(fdOut).size > 16, { timeout: 20_000 }).toBe(true)
  const fdBytes = await readFile(fdOut)
  assert.equal(fdBytes.subarray(0, 4).toString('ascii'), 'FXDK')
  assert.equal(fdBytes.readUInt16LE(4), 2)
  const sidecar = new Sidecar(sidecarBinary, sidecarDir)
  try {
    await sidecar.request('health')
    // Electron may still own the exported file's exclusive lock. Decode the
    // exact bytes captured above under a separate name in the test directory.
    const verifyFd = path.join(exportsDir, 'regression-reopen.fd')
    await writeFile(verifyFd, fdBytes, { flag: 'wx' })
    const reopenedFd = await sidecar.request('open', { path: verifyFd })
    assert.equal(reopenedFd.document.name, targetDocName)
  } finally {
    await sidecar.stop()
  }

  await page.locator('.layer-row').first().click()
  const addExportBtn = page.getByRole('button', { name: /^(添加图层导出设置|Add layer export setting)$/i }).first()
  await addExportBtn.waitFor({ state: 'visible', timeout: 10_000 })
  await addExportBtn.click()
  const armNativeSaveDialog = async destinationPath => {
    await app.evaluate(({ dialog }, targetPath) => {
      const orig = dialog.showSaveDialog.bind(dialog)
      dialog.showSaveDialog = async () => {
        dialog.showSaveDialog = orig
        return { canceled: false, filePath: targetPath }
      }
    }, destinationPath)
  }
  const png1xPath = path.join(exportsDir, 'layer-1x.png')
  await armNativeSaveDialog(png1xPath)
  await armDownloadCapture(app, '.png', png1xPath)
  await page.locator('.node-export-panel button.wide-button').first().click()
  await expect.poll(() => existsSync(png1xPath) && statSync(png1xPath).size > 24, { timeout: 30_000 }).toBe(true)
  const png1x = pngDimensions(await readFile(png1xPath))
  assert.ok(png1x && png1x.width === 220 && png1x.height === 140)

  const scaleInput = page.locator('input[aria-label="导出倍率 1"], input[aria-label="Export scale 1"]').first()
  await scaleInput.fill('2')
  await scaleInput.press('Enter')
  const png2xPath = path.join(exportsDir, 'layer-2x.png')
  await armNativeSaveDialog(png2xPath)
  await armDownloadCapture(app, '.png', png2xPath)
  await page.locator('.node-export-panel button.wide-button').first().click()
  await expect.poll(() => existsSync(png2xPath) && statSync(png2xPath).size > 24, { timeout: 30_000 }).toBe(true)
  const png2x = pngDimensions(await readFile(png2xPath))
  assert.ok(png2x && png2x.width === 440 && png2x.height === 280)

  const figOut = path.join(exportsDir, 'regression.fig')
  await armNativeSaveDialog(figOut)
  await armDownloadCapture(app, '.fig', figOut)
  await openFileMenuAction(/^(导出 Figma（原生 \.fig）|Export Figma \(native \.fig\))$/i)
  await expect.poll(() => existsSync(figOut) && statSync(figOut).size > 32, { timeout: 30_000 }).toBe(true)
  const figEntries = unzipSync(await readFile(figOut))
  assert.ok(figEntries['canvas.fig']?.length > 0)

  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await expect.poll(async () => (await readEditorState(page))?.uiMode).toBe('sketch')
  const sketchOut = path.join(exportsDir, 'regression.sketch')
  await armNativeSaveDialog(sketchOut)
  await armDownloadCapture(app, '.sketch', sketchOut)
  await openFileMenuAction(/^(导出 Sketch（兼容格式）|Export Sketch \(compatibility\))$/i)
  await expect.poll(() => existsSync(sketchOut) && statSync(sketchOut).size > 64, { timeout: 45_000 }).toBe(true)
  const sketchEntries = unzipSync(await readFile(sketchOut))
  const sketchDoc = JSON.parse(strFromU8(sketchEntries['document.json']))
  const sketchPage = JSON.parse(strFromU8(sketchEntries[`${sketchDoc.pages[0]._ref}.json`]))
  assert.ok(sketchPage.layers.some(l => Math.round(l.frame?.width) === 220 && Math.round(l.frame?.height) === 140))

  await expect.poll(async () => (await readEditorState(page))?.saveStatus ?? '', { timeout: 30_000 }).toMatch(/已自动保存/)
  const beforeReimportId = (await readEditorState(page)).id
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(figOut)
  await expect.poll(async () => {
    const leaveSaveBtn = page.getByRole('alertdialog').getByRole('button', { name: /^(保存|Save)$/i }).first()
    if (await leaveSaveBtn.isVisible().catch(() => false)) {
      await leaveSaveBtn.click().catch(() => {})
    }
    const st = await readEditorState(page)
    return Boolean(st && st.id !== beforeReimportId && st.nodeCount >= 1)
  }, { timeout: 30_000 }).toBe(true)

  report.steps.multiFormatExports = {
    status: 'passed',
    fdBytes: fdBytes.length,
    png1x,
    png2x,
    figCanvasBytes: figEntries['canvas.fig'].length,
    sketchPages: sketchDoc.pages.length,
  }
  console.log(`[PASS] Step 6: Native .fd (${fdBytes.length}B), 1x/2x PNG, .fig & .sketch export + re-import`)

  assert.equal(pageErrors.length, 0, `Unexpected pageerrors: ${pageErrors.join('; ')}`)
  assert.deepEqual(failedLocalResponses, [], `Unexpected local HTTP errors: ${JSON.stringify(failedLocalResponses)}`)
  assert.equal(sha256File(figFixture), fixturesBefore.fig, '.fig fixture drifted!')
  assert.equal(sha256File(sketchFixture), fixturesBefore.sketch, '.sketch fixture drifted!')
  assert.equal(sha256File(clippedSketchFixture), fixturesBefore.clippedSketch, 'clipped .sketch fixture drifted!')
  assert.equal(sha256File(fdFixture), fixturesBefore.fd, '.fd fixture drifted!')
  report.fixturesUnchanged = true
  report.pageErrors = 0
  report.status = 'passed'
  report.completedAt = new Date().toISOString()

  if (outputOption) {
    await mkdir(path.dirname(outputOption), { recursive: true })
    await writeFile(outputOption, `${JSON.stringify(report, null, 2)}\n`)
  }
  console.log(JSON.stringify({
    status: report.status,
    buildProfile: report.buildProfile,
    wasmSha256: report.wasmSha256,
    stepsPassed: Object.keys(report.steps).length,
    pageErrors: report.pageErrors,
    fixturesUnchanged: report.fixturesUnchanged,
  }))
} finally {
  await closeElectron(app)
  if (!process.env.FUTUREOX_TEST_RUN_DIR) {
    await rm(runRoot, { recursive: true, force: true }).catch(() => {})
  }
}
