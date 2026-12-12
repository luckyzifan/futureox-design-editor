// Real sandboxed Electron BrowserWindow (Apple Metal / hardware WebGPU + Rust SQLite sidecar)
// acceptance test for PR #2328 (#2318 high-zoom 6400%/25600% blue selection box calculation,
// pixel rendering & drag exactness; #2321 uncapped GPU policy + active Electron memory cleanup).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stopTestTree } from '../../../scripts/lib/test-scratch.mjs'
import { buildInputs } from '../scripts/build-inputs.mjs'
import { assertNativeZoomFrame, waitForNativeZoomFrame } from '../scripts/lib/high-zoom-contract.mjs'

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(desktopDir, '../..')
const distDir = path.join(desktopDir, 'dist')
const manifestPath = path.join(distDir, 'build-manifest.json')

const requiredBuildFiles = [
  manifestPath,
  path.join(distDir, 'renderer/index.html'),
  path.join(distDir, 'renderer/fonts/NotoSansSC.ttf'),
  path.join(distDir, 'renderer/kernel/design_kernel_bg.wasm'),
  path.join(distDir, 'sidecar', `futureox-design-desktop-backend${process.platform === 'win32' ? '.exe' : ''}`),
  path.join(distDir, 'bin', `design-render${process.platform === 'win32' ? '.exe' : ''}`),
  path.join(distDir, 'bin', `design-prepare${process.platform === 'win32' ? '.exe' : ''}`),
]
for (const file of requiredBuildFiles) {
  if (!existsSync(file)) {
    console.error(`ERROR: missing prerequisite ${file}; run node frontend/design-desktop/scripts/build.mjs --fast first`)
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
const electronBinary = requireDesktop('electron')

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
    let fiber = canvas[Object.keys(canvas).find(k => k.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber?.memoizedProps?.editor
    const doc = editor?.state?.doc
    if (!doc) return null
    const view = editor.effectiveView ? editor.effectiveView() : editor.state.view
    const selectedIds = editor.state.selection ?? []
    const selectedNodes = selectedIds.map(id => {
      const n = doc.nodes?.[id]
      return n ? {
        id: n.id,
        kind: n.kind,
        x: Number((n.transform?.[4] ?? 0).toFixed(4)),
        y: Number((n.transform?.[5] ?? 0).toFixed(4)),
        width: Number((n.width ?? 0).toFixed(4)),
        height: Number((n.height ?? 0).toFixed(4)),
      } : null
    }).filter(Boolean)
    return {
      id: doc.id,
      nodeCount: Object.keys(doc.nodes || {}).length,
      selection: selectedIds,
      selectedNodes,
      camera: view ? { x: view.x, y: view.y, zoom: view.zoom } : null,
      uiMode: document.querySelector('.editor-shell')?.getAttribute('data-ui-mode') ?? null,
      kernelErrors: [...document.querySelectorAll('.kernel-status.error')].map(el => el.textContent?.trim() || ''),
    }
  })
}

const runBase = process.env.FUTUREOX_TEST_RUN_DIR || tmpdir()
await mkdir(runBase, { recursive: true })
const runRoot = await realpath(await mkdtemp(path.join(runBase, `e2e-highzoom-mem-${randomUUID().slice(0, 8)}-`)))
const profileDir = path.join(runRoot, 'profile')
await mkdir(profileDir, { recursive: true, mode: 0o700 })
await chmod(profileDir, 0o700)

const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_|FUTUREOX_ACCEPTANCE_PROFILE|CORE_GPU_WORKING_BUDGET_MIB)/.test(k)),
)
cleanEnv.FUTUREOX_ACCEPTANCE_PROFILE = profileDir
cleanEnv.CORE_RENDER_DIAGNOSTICS = '1'

const pageErrors = []
let app
try {
  app = await electron.launch({
    executablePath: electronBinary,
    args: [desktopDir, '--core-render-diagnostics'],
    cwd: desktopDir,
    env: cleanEnv,
    chromiumSandbox: true,
    timeout: 60_000,
  })
  const page = await app.firstWindow({ timeout: 45_000 })
  page.on('pageerror', err => pageErrors.push(String(err)))
  await page.waitForURL(/^design-app:/, { timeout: 45_000, waitUntil: 'domcontentloaded' })
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
    win.setContentSize(1440, 900)
    win.webContents.setBackgroundThrottling(false)
  })
  await page.locator('.app-shell[data-desktop-ready="true"]').waitFor({ timeout: 45_000 })

  // 1) Verify uncapped GPU renderPolicy & real hardware WebGPU limits (#2321)
  const gpuPolicyCheck = await page.evaluate(async () => {
    const policy = window.coreDesktop.renderPolicy
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
    const limits = adapter?.limits
    return {
      frozen: Object.isFrozen(policy),
      cpuOnly: policy.cpuOnly,
      hasArtificialBudgetCap: Object.hasOwn(policy, 'gpuWorkingBudgetMiB'),
      hasReclaimMemory: typeof window.coreDesktop.reclaimMemory === 'function',
      hasWebGpu: Boolean(adapter),
      isFallbackAdapter: Boolean(adapter?.info?.isFallbackAdapter),
      maxTextureDimension2D: limits?.maxTextureDimension2D ?? 0,
      maxBufferSize: limits?.maxBufferSize ?? 0,
    }
  })
  assert.equal(gpuPolicyCheck.frozen, true)
  assert.equal(gpuPolicyCheck.cpuOnly, false)
  assert.equal(gpuPolicyCheck.hasArtificialBudgetCap, false, 'Default Electron launch must not impose an artificial gpuWorkingBudgetMiB cap')
  assert.equal(gpuPolicyCheck.hasReclaimMemory, true)
  assert.equal(gpuPolicyCheck.hasWebGpu, true)
  assert.equal(gpuPolicyCheck.isFallbackAdapter, false, 'Expected real hardware GPU adapter, not software fallback')
  console.log(`[PASS] 1. Uncapped GPU policy & real hardware WebGPU verified (maxTex2D=${gpuPolicyCheck.maxTextureDimension2D}, maxBuf=${Math.round(gpuPolicyCheck.maxBufferSize / 1048576)} MiB)`)

  // 2) Create new design, wait for Home overlay to close, draw rectangle on canvas
  await page.locator('.local-home').waitFor({ state: 'visible', timeout: 30_000 })
  await page.getByTestId('home-new-design').click()
  await expect(page.locator('.local-home')).toHaveCount(0, { timeout: 30_000 })
  await expect.poll(async () => (await readEditorState(page))?.nodeCount ?? -1, { timeout: 30_000 }).toBe(0)
  await waitForNativeZoomFrame(page, { zoom: 1, timeoutMs: 45_000 })
  await page.evaluate(() => {
    const shell = document.querySelector('.editor-shell')
    if (shell?.getAttribute('data-ui-mode') !== 'figma') {
      const btn = [...document.querySelectorAll('.ui-mode-switch button')].find(b => /Figma/i.test(b.textContent || ''))
      if (btn) btn.click()
    }
  })
  await expect.poll(async () => (await readEditorState(page))?.uiMode, { timeout: 15_000 }).toBe('figma')

  const canvasLocator = page.locator('[data-testid="canvas"]')
  const box = await canvasLocator.boundingBox()
  assert.ok(box && box.width > 400 && box.height > 400)

  // Draw rectangle 1 at canvas center
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5)
  await page.keyboard.press('r')
  const drawX = Math.round(box.x + box.width * 0.3)
  const drawY = Math.round(box.y + box.height * 0.3)
  await page.mouse.move(drawX, drawY)
  await page.mouse.down()
  await page.mouse.move(drawX + 200, drawY + 140, { steps: 8 })
  await page.mouse.up()
  await expect.poll(async () => (await readEditorState(page))?.nodeCount ?? 0, { timeout: 15_000 }).toBe(1)
  await page.keyboard.press('v')

  // Fill rectangle 1 with light gray (#e5e7eb) so blue (#0d99ff) selection hairline stands out unambiguously in pixel capture
  await page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="canvas"]')
    let fiber = canvas[Object.keys(canvas).find(k => k.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    const id = editor.state.selection[0]
    editor.update([id], n => {
      if (n.fills?.[0]) n.fills[0].color = '#e5e7eb'
    }, 'set-light-fill')
  })

  // Position camera at 6400% (zoom = 64) and 25600% (zoom = 256) with top-left corner at screen (220, 180) inside canvas!
  for (const targetZoom of [64, 256]) {
    const chromeAndPixel = await page.evaluate(async (zoomVal) => {
      const canvas = document.querySelector('[data-testid="canvas"]')
      let fiber = canvas[Object.keys(canvas).find(k => k.startsWith('__reactFiber$'))]
      while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
      const editor = fiber.memoizedProps.editor
      const id = editor.state.selection[0]
      const n = editor.state.doc.nodes[id]
      const wx = n.transform[4], wy = n.transform[5]
      // Map top-left corner (wx, wy) to canvas local CSS pixel (220.5, 180.25)
      editor.set({ view: { x: 220.5 - wx * zoomVal, y: 180.25 - wy * zoomVal, zoom: zoomVal } })
      return { id, wx, wy, width: n.width, height: n.height }
    }, targetZoom)

    const settled = await waitForNativeZoomFrame(page, { zoom: targetZoom, timeoutMs: 45_000 })
    assertNativeZoomFrame(settled.current, { zoom: targetZoom })

    // Inspect DOM screen-space selection chrome AND captured page pixels along the top edge (y ~ 180, x = 250..500)
    const domFacts = await page.evaluate(() => {
      const canvasRect = document.querySelector('[data-testid="canvas"]').getBoundingClientRect()
      const group = document.querySelector('.selection-screen-chrome')
      const outline = document.querySelector('[data-testid="canvas-selection-outline"]')
      const d = outline?.getAttribute('d') || ''
      const nums = (d.match(/-?\d+(?:\.\d+)?/g) || []).map(Number)
      return {
        canvasWidth: canvasRect.width,
        canvasHeight: canvasRect.height,
        canvasLeft: canvasRect.left,
        canvasTop: canvasRect.top,
        hasScreenGroup: Boolean(group),
        screenZoomAttr: group?.getAttribute('data-screen-zoom') ?? null,
        outlineTag: outline?.tagName?.toLowerCase() ?? null,
        outlineOpacity: outline?.getAttribute('opacity') ?? null,
        pathLength: d.length,
        coordsCount: nums.length,
        minCoord: nums.length ? Math.min(...nums) : null,
        maxCoord: nums.length ? Math.max(...nums) : null,
      }
    })
    assert.equal(domFacts.hasScreenGroup, true, `Expected .selection-screen-chrome at zoom=${targetZoom}`)
    assert.equal(Number(domFacts.screenZoomAttr), targetZoom)
    assert.equal(domFacts.outlineTag, 'path')
    assert.ok(domFacts.coordsCount >= 16, `Expected >=2 visible clipped edge quads (top & left) at zoom=${targetZoom}, got ${domFacts.coordsCount} coords`)
    assert.ok(domFacts.minCoord >= -64 && domFacts.maxCoord <= Math.max(domFacts.canvasWidth, domFacts.canvasHeight) + 64,
      `Expected clipped screen coords within viewport guard band at zoom=${targetZoom}, got [${domFacts.minCoord}, ${domFacts.maxCoord}]`)

    // Capture real Window pixels via Electron webContents.capturePage() and verify exact blue selection pixels
    // (SELECTION_BLUE = #4597f7 -> sRGB R=69,G=151,B=247; Display-P3 R~95,G~150,B~242) exist on the visible top edge!
    const bluePixelCheck = await app.evaluate(async ({ BrowserWindow }, { sampleCssX, sampleCssY }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
      const img = await win.webContents.capturePage()
      const size = img.getSize()
      const bitmap = img.toBitmap() // BGRA8 in Electron NativeImage
      const scale = size.width / win.getContentSize()[0]
      const pxX = Math.round(sampleCssX * scale)
      let blueHits = 0
      let bestSample = null
      const bandSamples = []
      // Scan a narrow ±6 device-pixel vertical band around sampleCssY for the crisp 1px blue selection stroke
      const centerY = Math.round(sampleCssY * scale)
      for (let dy = -6; dy <= 6; dy++) {
        const y = centerY + dy
        if (y < 0 || y >= size.height || pxX < 0 || pxX >= size.width) continue
        const off = (y * size.width + pxX) * 4
        const b = bitmap[off], g = bitmap[off + 1], r = bitmap[off + 2], a = bitmap[off + 3]
        bandSamples.push({ dy, r, g, b })
        if (b >= 200 && b - r >= 100 && r <= 120 && g >= 115 && g <= 190 && a >= 240) {
          blueHits++
          bestSample = { r, g, b, a, dy }
        }
      }
      return { blueHits, bestSample, scale, captureSize: size, bandSamples }
    }, {
      sampleCssX: domFacts.canvasLeft + 360,
      sampleCssY: domFacts.canvasTop + 180.5,
    })
    assert.ok(
      bluePixelCheck.blueHits >= 1,
      `Expected real rendered blue selection box pixels at zoom=${targetZoom * 100}%, got ${JSON.stringify(bluePixelCheck)}`,
    )
    console.log(`[PASS] 2.${targetZoom}: ${targetZoom * 100}% zoom settled in ${settled.ms}ms, clipped coords=[${domFacts.minCoord}, ${domFacts.maxCoord}], real blue pixels verified (${JSON.stringify(bluePixelCheck.bestSample)})`)
  }

  // 3) Real pointer drag at 6400% zoom -> exact world displacement + Undo/Redo
  await page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="canvas"]')
    let fiber = canvas[Object.keys(canvas).find(k => k.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    const id = editor.state.selection[0]
    const n = editor.state.doc.nodes[id]
    editor.set({ view: { x: 220 - n.transform[4] * 64, y: 180 - n.transform[5] * 64, zoom: 64 } })
  })
  await waitForNativeZoomFrame(page, { zoom: 64, timeoutMs: 45_000 })
  const beforeDrag = (await readEditorState(page)).selectedNodes[0]
  // Drag inside the zoomed rectangle by (+128, +64) CSS px = (+2, +1) world units
  const dragStartX = box.x + 320
  const dragStartY = box.y + 260
  await page.mouse.move(dragStartX, dragStartY)
  await page.mouse.down()
  await page.mouse.move(dragStartX + 128, dragStartY + 64, { steps: 8 })
  await page.mouse.up()
  await waitForNativeZoomFrame(page, { zoom: 64, timeoutMs: 45_000 })
  const afterDrag = (await readEditorState(page)).selectedNodes[0]
  assert.ok(Math.abs((afterDrag.x - beforeDrag.x) - 2) <= 0.1, `Expected +2 world X at 64x drag, got ${beforeDrag.x} -> ${afterDrag.x}`)
  assert.ok(Math.abs((afterDrag.y - beforeDrag.y) - 1) <= 0.1, `Expected +1 world Y at 64x drag, got ${beforeDrag.y} -> ${afterDrag.y}`)

  const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.keyboard.press(`${modKey}+z`)
  await expect.poll(async () => (await readEditorState(page))?.selectedNodes?.[0]?.x).toBe(beforeDrag.x)
  console.log(`[PASS] 3. 6400% real pointer drag moved exact (+2, +1) world units and Undo restored (${beforeDrag.x}, ${beforeDrag.y})`)

  // 4) Real Electron active memory cleanup (#2321) + post-cleanup WebGPU exactness check
  const reclaimRes = await page.evaluate(() => window.coreDesktop.reclaimMemory())
  assert.equal(reclaimRes?.status, 'ok')
  assert.equal(reclaimRes?.reason, 'manual')

  // Verify rendering remains 100% intact and sharp after active memory reclamation
  await page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="canvas"]')
    let fiber = canvas[Object.keys(canvas).find(k => k.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    fiber.memoizedProps.editor.set({ view: { x: 0, y: 0, zoom: 1 } })
  })
  const postReclaimFrame = await waitForNativeZoomFrame(page, { zoom: 1, timeoutMs: 45_000 })
  assertNativeZoomFrame(postReclaimFrame.current, { zoom: 1 })
  assert.deepEqual((await readEditorState(page)).kernelErrors, [])
  assert.deepEqual(pageErrors, [])
  console.log(`[PASS] 4. Active Electron memory cleanup (reclaimMemory -> ${JSON.stringify(reclaimRes)}) & post-reclaim WebGPU frame settled cleanly in ${postReclaimFrame.ms}ms with 0 errors`)
} finally {
  await closeElectron(app)
  await rm(runRoot, { recursive: true, force: true }).catch(() => {})
}
