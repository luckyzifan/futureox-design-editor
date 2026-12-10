// Real-page packaged Electron GUI journey for Issue #85 (--full-gui-journey).
// Launches ONLY the installed --release Futureox Design executable with an
// isolated acceptance profile and hardware WebGPU enabled (never Vite dev or desktop-dev).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stopTestTree } from '../../../../scripts/lib/test-scratch.mjs'
import { Sidecar } from '../../src/sidecar.mjs'
import { hashReadonlyFile } from '../release-package-resources.mjs'
import { assertNativeZoomFrame, waitForNativeZoomFrame } from './high-zoom-contract.mjs'

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))
const requireClient = createRequire(path.join(repoRoot, 'frontend/design-client/package.json'))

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

async function closePackaged(app) {
  if (!app) return
  const child = app.process()
  let timer
  try {
    await Promise.race([
      app.close().catch(() => {}),
      new Promise(resolve => { timer = setTimeout(resolve, 12000) }),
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
      pageCount: doc.pages?.length ?? 0,
      nodeCount: Object.keys(doc.nodes || {}).length,
      selection: editor.state.selection ?? [],
      selected: selected ? {
        id: selected.id,
        name: selected.name,
        kind: selected.kind,
        x: Number((selected.x ?? selected.transform?.[4] ?? 0).toFixed(2)),
        y: Number((selected.y ?? selected.transform?.[5] ?? 0).toFixed(2)),
        width: Number((selected.width ?? 0).toFixed(2)),
        height: Number((selected.height ?? 0).toFixed(2)),
        opacity: Number((selected.opacity ?? 1).toFixed(2)),
      } : null,
      camera: view ? {
        x: Number((view.x ?? 0).toFixed(2)),
        y: Number((view.y ?? 0).toFixed(2)),
        zoom: Number((view.zoom ?? 1).toFixed(4)),
      } : null,
      saveStatus: document.querySelector('.save-status')?.textContent?.trim() ?? '',
      uiMode: document.querySelector('.editor-shell')?.getAttribute('data-ui-mode') ?? null,
    }
  })
}

async function setZoomViaUi(page, expect, percent) {
  const summary = page.locator('[data-testid="zoom-readout"]').first()
  await summary.waitFor({ state: 'visible', timeout: 15000 })
  const menu = page.locator('details.view-menu').first()
  const isOpen = await menu.evaluate(el => el.hasAttribute('open')).catch(() => false)
  if (!isOpen) await summary.click()
  const spin = page.locator('details.view-menu[open] .view-menu-body input[role="spinbutton"]').first()
  await spin.waitFor({ state: 'visible', timeout: 10000 })
  await spin.fill(String(percent))
  await spin.press('Enter')
  await page.keyboard.press('Escape')
  const targetZoom = percent / 100
  const settled = await waitForNativeZoomFrame(page, { zoom: targetZoom, timeoutMs: 45000 })
  assertNativeZoomFrame(settled.current, { zoom: targetZoom })
  const tile = settled.current.tiles.find(item =>
    item.detailReady === 'true' && item.previewActive === 'false' && Number(item.requestedCameraZoom) === targetZoom)
  return {
    targetPercent: percent,
    zoom: targetZoom,
    settleMs: settled.ms,
    inPageMs: settled.inPageMs,
    renderer: tile?.renderer ?? null,
    detailReady: tile?.detailReady === 'true',
    sharp: tile?.detailReady === 'true' && tile?.previewActive === 'false',
    samplingScale: Number(tile?.samplingScale ?? 0),
    missingTextureCount: Number(settled.current.compositor?.[0]?.missingTextureCount ?? -1),
  }
}

async function armDownloadCapture(app, ext, destinationPath) {
  await app.evaluate(({ session, BrowserWindow }, { ext, destinationPath }) => {
    const win = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('design-app://app/'))
    if (!win) throw new Error('Packaged BrowserWindow missing')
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

export async function runFullPackagedGuiJourney({
  executable,
  sidecarBinary,
  outputDir,
  figFixture = path.join(repoRoot, 'testing/fixtures/design/fig-interop-v106.fig'),
  sketchFixture = path.join(repoRoot, 'testing/fixtures/regression/canvas-spatial-blur.sketch'),
  fdFixture = path.join(repoRoot, 'docs/branding/futureox-desgin.fd'),
  keepJourneyDir = process.env.FUTUREOX_KEEP_JOURNEY_DIR === '1',
}) {
  const { _electron: electron, expect } = requireClient('@playwright/test')
  const { unzipSync, strFromU8 } = requireClient('fflate')
  const journeyDir = await mkdtemp(path.join(outputDir, 'full-gui-journey-'))
  const profileDir = path.join(journeyDir, 'profile')
  const exportsDir = path.join(journeyDir, 'exports')
  const sidecarRecDir = path.join(journeyDir, 'sidecar-verify')
  await mkdir(profileDir, { recursive: true, mode: 0o700 })
  await mkdir(exportsDir, { recursive: true, mode: 0o700 })
  await mkdir(sidecarRecDir, { recursive: true, mode: 0o700 })
  await chmod(profileDir, 0o700)

  const fixturesBefore = {
    fig: { path: figFixture, sha256: hashReadonlyFile(figFixture).sha256 },
    sketch: { path: sketchFixture, sha256: hashReadonlyFile(sketchFixture).sha256 },
    fd: { path: fdFixture, sha256: hashReadonlyFile(fdFixture).sha256 },
  }

  const pageErrors = []
  const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'
  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_|FUTUREOX_ACCEPTANCE_PROFILE)/.test(k)),
  )
  cleanEnv.FUTUREOX_ACCEPTANCE_PROFILE = profileDir
  cleanEnv.CORE_RENDER_DIAGNOSTICS = '1'

  const launchInstance = async () => {
    const app = await electron.launch({
      executablePath: executable,
      args: ['--core-render-diagnostics'],
      cwd: path.dirname(executable),
      env: cleanEnv,
      chromiumSandbox: true,
      timeout: 90000,
    })
    const page = await app.firstWindow({ timeout: 90000 })
    page.on('pageerror', err => pageErrors.push(String(err)))
    await page.waitForURL(/^design-app:/, { timeout: 90000, waitUntil: 'domcontentloaded' })
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
      if (!win) throw new Error('Packaged window missing')
      win.setContentSize(1440, 900)
      win.webContents.setBackgroundThrottling(false)
    })
    await page.locator('.app-shell[data-desktop-ready="true"]').waitFor({ timeout: 60000 })
    return { app, page }
  }

  let app
  let page
  const result = {
    steps: {},
    pageErrors: 0,
    fixturesUnchanged: false,
    boundary: {
      verifiedScope: 'local_release_profile_macos_arm64_packaged_app_bundle',
      hardwareWebGpu: true,
      isolatedProfile: true,
      developerIdCodesignAndNotarization: 'not_run_unsigned_local_release_build',
      windowsAuthenticodeAndInstaller: 'NOT_RUN_ON_MACOS_HOST',
      linuxDebRpmAppImage: 'NOT_RUN_ON_MACOS_HOST',
      taggedGithubReleaseArtifacts: 'not_published_in_branch_verification',
    },
  }

  try {
    // 1) Cold-launch packaged .app -> verify home/workspace catalog renders cleanly (0 pageerrors)
    ;({ app, page } = await launchInstance())
    await page.locator('.local-home').waitFor({ state: 'visible', timeout: 30000 })
    await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 30000 })
    const runtimeFacts = await app.evaluate(({ app: electronApp, BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
      const prefs = win.webContents.getLastWebPreferences()
      return {
        isPackaged: electronApp.isPackaged,
        userData: electronApp.getPath('userData'),
        sandbox: prefs.sandbox,
        contextIsolation: prefs.contextIsolation,
        nodeIntegration: prefs.nodeIntegration,
        webSecurity: prefs.webSecurity,
        chromiumSandbox: !process.argv.includes('--no-sandbox'),
        versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
      }
    })
    assert.equal(runtimeFacts.isPackaged, true)
    assert.equal(runtimeFacts.sandbox, true)
    assert.equal(runtimeFacts.contextIsolation, true)
    assert.equal(runtimeFacts.nodeIntegration, false)
    assert.equal(runtimeFacts.webSecurity, true)
    assert.equal(runtimeFacts.chromiumSandbox, true)
    assert.equal(pageErrors.length, 0)
    result.steps.coldLaunchHomeCatalog = {
      status: 'passed',
      homeVisible: true,
      pageErrors: pageErrors.length,
      runtime: runtimeFacts,
    }

    // 2) Open real .fig and .sketch fixtures -> verify imported documents & WebGPU frames
    await page.locator('input[type=file][accept*=".fd"]').setInputFiles(figFixture)
    await expect.poll(async () => (await readEditorState(page))?.nodeCount ?? 0, { timeout: 90000 }).toBeGreaterThan(0)
    const figCloseNotice = page.locator('.import-notice button, button[aria-label="关闭导入提示"]').first()
    if (await figCloseNotice.isVisible().catch(() => false)) await figCloseNotice.click().catch(() => {})
    const figState = await readEditorState(page)
    const figFrame = await waitForNativeZoomFrame(page, { timeoutMs: 60000 })
    assertNativeZoomFrame(figFrame.current)

    const beforeSketchId = figState.id
    await page.locator('input[type=file][accept*=".fd"]').setInputFiles(sketchFixture)
    await expect.poll(async () => {
      const st = await readEditorState(page)
      return st && st.id !== beforeSketchId && st.nodeCount > 0
    }, { timeout: 90000 }).toBe(true)
    const sketchCloseNotice = page.locator('.import-notice button, button[aria-label="关闭导入提示"]').first()
    if (await sketchCloseNotice.isVisible().catch(() => false)) await sketchCloseNotice.click().catch(() => {})
    const sketchState = await readEditorState(page)
    const sketchFrame = await waitForNativeZoomFrame(page, { timeoutMs: 60000 })
    assertNativeZoomFrame(sketchFrame.current)

    result.steps.openRealFixtures = {
      status: 'passed',
      fig: {
        fixture: path.basename(figFixture),
        documentName: figState.name,
        pages: figState.pageCount,
        nodes: figState.nodeCount,
        firstSharpFrameMs: figFrame.ms,
      },
      sketch: {
        fixture: path.basename(sketchFixture),
        documentName: sketchState.name,
        pages: sketchState.pageCount,
        nodes: sketchState.nodeCount,
        firstSharpFrameMs: sketchFrame.ms,
      },
    }

    // Ensure Figma UI mode for deterministic canvas pan/zoom/inspector/export controls
    await page.evaluate(() => {
      const shell = document.querySelector('.editor-shell')
      if (shell?.getAttribute('data-ui-mode') !== 'figma') {
        const btn = [...document.querySelectorAll('.ui-mode-switch button')].find(b => /Figma/i.test(b.textContent || ''))
        if (btn) btn.click()
      }
    })
    await expect.poll(async () => (await readEditorState(page))?.uiMode).toBe('figma')

    // 3) Navigate canvas: pan + zoom 100% -> 3200% -> 100% (sharp=true / detailReady=true)
    const zoom100Start = await setZoomViaUi(page, expect, 100)
    const canvasLocator = page.locator('[data-testid="canvas"]')
    const canvasBox = await canvasLocator.boundingBox()
    assert.ok(canvasBox && canvasBox.width > 200 && canvasBox.height > 200, 'Canvas bounding box unavailable')
    const camBeforePan = (await readEditorState(page)).camera
    await page.mouse.click(canvasBox.x + 40, canvasBox.y + 40)
    await page.keyboard.press('h')
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.5 + 120, canvasBox.y + canvasBox.height * 0.5 + 80, { steps: 8 })
    await page.mouse.up()
    await page.keyboard.press('v')
    const panFrame = await waitForNativeZoomFrame(page, { zoom: 1, timeoutMs: 30000 })
    assertNativeZoomFrame(panFrame.current, { zoom: 1 })
    const camAfterPan = (await readEditorState(page)).camera
    assert.ok(camAfterPan.x !== camBeforePan.x || camAfterPan.y !== camBeforePan.y, 'Canvas pan did not move camera')

    const zoom3200 = await setZoomViaUi(page, expect, 3200)
    const zoom100Return = await setZoomViaUi(page, expect, 100)
    result.steps.navigatePanAndZoom = {
      status: 'passed',
      panCameraBefore: camBeforePan,
      panCameraAfter: camAfterPan,
      zoom100Initial: zoom100Start,
      zoom3200,
      zoom100Return,
    }

    // 4) Perform real UI edits: create/select layer on canvas, drag-move on canvas, resize & edit Inspector, Nomi & menu check
    // Create a fresh document in workspace or edit the active imported document so export .fd/.sketch/.fig/PNG all run cleanly
    await page.locator('.editor-header button.brand').click()
    await page.getByRole('button', { name: /^(新建设计|New design)$/i }).click()
    await expect.poll(async () => (await readEditorState(page))?.nodeCount ?? -1, { timeout: 30000 }).toBe(0)
    await setZoomViaUi(page, expect, 100)

    const drawBox = await canvasLocator.boundingBox()
    await page.mouse.click(drawBox.x + drawBox.width * 0.5, drawBox.y + drawBox.height * 0.5)
    await page.keyboard.press('r')
    const startX = Math.round(drawBox.x + drawBox.width * 0.3)
    const startY = Math.round(drawBox.y + drawBox.height * 0.3)
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(startX + 160, startY + 100, { steps: 10 })
    await page.mouse.up()
    await expect.poll(async () => (await readEditorState(page))?.nodeCount ?? 0, { timeout: 15000 }).toBe(1)
    await expect.poll(async () => (await readEditorState(page))?.selected?.kind ?? null, { timeout: 15000 }).toBe('rectangle')

    const createdLayer = (await readEditorState(page)).selected
    // Drag-move the selected rectangle on the real canvas
    await page.keyboard.press('v')
    await page.mouse.move(startX + 80, startY + 50)
    await page.mouse.down()
    await page.mouse.move(startX + 140, startY + 90, { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => {
      const sel = (await readEditorState(page))?.selected
      return sel && (sel.x !== createdLayer.x || sel.y !== createdLayer.y)
    }, { timeout: 15000 }).toBe(true)
    const movedLayer = (await readEditorState(page)).selected

    // Resize & edit Inspector properties (W=220, H=140, Opacity, plus document title)
    const wInput = page.locator('input[aria-label="W"]').first()
    const hInput = page.locator('input[aria-label="H"]').first()
    await wInput.waitFor({ state: 'visible', timeout: 10000 })
    await wInput.fill('220')
    await wInput.press('Enter')
    await expect.poll(async () => (await readEditorState(page))?.selected?.width ?? 0, { timeout: 10000 }).toBe(220)
    const afterWidthState = (await readEditorState(page)).selected

    await hInput.fill('140')
    await hInput.press('Enter')
    await expect.poll(async () => (await readEditorState(page))?.selected?.height ?? 0, { timeout: 10000 }).toBe(140)
    const editedLayer = (await readEditorState(page)).selected

    // 5) Trigger Undo and Redo on the real canvas and verify exact state transitions
    await canvasLocator.click({ position: { x: 20, y: 20 } })
    // Reselect layer row so selection stays clear for inspection, then focus canvas for Undo/Redo
    await page.locator('.layer-row').first().click()
    await canvasLocator.focus()
    await page.keyboard.press(`${modKey}+z`)
    await expect.poll(async () => (await readEditorState(page))?.selected?.height ?? -1, { timeout: 10000 }).toBe(afterWidthState.height)
    const afterUndo = (await readEditorState(page)).selected

    await page.keyboard.press(`Shift+${modKey}+z`)
    await expect.poll(async () => (await readEditorState(page))?.selected?.height ?? -1, { timeout: 10000 }).toBe(140)
    const afterRedo = (await readEditorState(page)).selected
    assert.equal(afterRedo.width, 220)
    assert.equal(afterRedo.height, 140)

    // Rename document via UI title input
    const targetDocName = 'Packaged Full Journey E2E'
    const docNameInput = page.getByLabel('文档名称', { exact: true })
    await docNameInput.fill(targetDocName)
    await docNameInput.press('Enter')
    await expect.poll(async () => (await readEditorState(page))?.name ?? '', { timeout: 10000 }).toBe(targetDocName)

    // Nomi AI panel & native application menu check
    const nomiToggle = page.locator('button.design-agent-toggle').first()
    await nomiToggle.waitFor({ state: 'visible', timeout: 10000 })
    await nomiToggle.click()
    const nomiDock = page.locator('#design-agent-dock')
    await nomiDock.waitFor({ state: 'visible', timeout: 15000 })
    const mcpPill = nomiDock.locator('.nomi-pill-btn', { hasText: 'MCP' }).first()
    await mcpPill.waitFor({ state: 'visible', timeout: 10000 })
    await mcpPill.click()
    await nomiDock.locator('.nomi-sys-card').first().waitFor({ state: 'visible', timeout: 10000 })
    const nomiCardTitle = await nomiDock.locator('.nomi-sys-card-head').first().textContent()
    await nomiToggle.click()
    await expect(nomiDock).toBeHidden({ timeout: 10000 })

    const nativeMenuTopLabels = await app.evaluate(({ Menu }) =>
      (Menu.getApplicationMenu()?.items ?? []).map(item => item.label).filter(Boolean))
    assert.ok(nativeMenuTopLabels.length >= 6, 'Native application menu missing items')

    result.steps.realUiEditsAndNomi = {
      status: 'passed',
      createdLayer,
      movedLayer,
      editedLayer,
      nomiSysCardTitle: nomiCardTitle?.trim() ?? null,
      nativeMenuTopLabels,
    }
    result.steps.undoRedo = {
      status: 'passed',
      beforeHeight: afterWidthState.height,
      editedHeight: 140,
      afterUndoHeight: afterUndo.height,
      afterRedoHeight: afterRedo.height,
      widthPreserved: afterRedo.width,
    }

    // 6) Verify SQLite autosave durable persistence -> close .app -> relaunch on same isolated profile -> reopen from workspace catalog
    const preCloseState = await readEditorState(page)
    await expect.poll(async () => {
      const st = await readEditorState(page)
      return st?.saveStatus?.includes('已自动保存') && !st.saveStatus.includes('失败')
    }, { timeout: 30000 }).toBe(true)
    const headBeforeClose = await page.evaluate(async id => window.coreDesktop.workspace.head({ id }), preCloseState.id)
    assert.equal(headBeforeClose.status, 'ok')
    const sqliteFile = path.join(profileDir, 'workspace-v1.sqlite3')
    assert.equal(existsSync(sqliteFile), true)
    const sqliteBytesBeforeClose = statSync(sqliteFile).size
    assert.ok(sqliteBytesBeforeClose > 0)

    const savedSaveStatus = (await readEditorState(page)).saveStatus
    await closePackaged(app)
    app = undefined
    page = undefined

    ;({ app, page } = await launchInstance())
    await page.locator('.local-home').waitFor({ state: 'visible', timeout: 30000 })
    const catalogCard = page.locator('.local-home-file').filter({ hasText: targetDocName }).first()
    await catalogCard.waitFor({ state: 'visible', timeout: 30000 })
    await catalogCard.click()
    await expect(page.locator('.local-home')).toHaveCount(0, { timeout: 30000 })
    await expect.poll(async () => (await readEditorState(page))?.id ?? null, { timeout: 30000 }).toBe(preCloseState.id)
    const reopenedFrame = await waitForNativeZoomFrame(page, { timeoutMs: 45000 })
    assertNativeZoomFrame(reopenedFrame.current)
    await page.locator('.layer-row').first().click()
    await expect.poll(async () => (await readEditorState(page))?.selected?.width ?? 0, { timeout: 10000 }).toBe(220)
    const reopenedState = await readEditorState(page)
    assert.equal(reopenedState.name, targetDocName)
    assert.equal(reopenedState.nodeCount, 1)
    assert.equal(reopenedState.selected.x, editedLayer.x)
    assert.equal(reopenedState.selected.y, editedLayer.y)
    assert.equal(reopenedState.selected.width, 220)
    assert.equal(reopenedState.selected.height, 140)

    result.steps.sqliteAutosaveCloseRelaunchCatalogReopen = {
      status: 'passed',
      autosaveStatus: savedSaveStatus,
      sqliteBytes: sqliteBytesBeforeClose,
      reopenedFromCatalog: true,
      documentId: reopenedState.id,
      documentName: reopenedState.name,
      persistedLayer: reopenedState.selected,
    }

    // 7) Export native .fd, .sketch, .fig, and 1x/2x PNG from the packaged .app and verify valid outputs
    // 7a) Native .fd via Save Copy dialog boundary + sidecar verification
    const fdOut = path.join(exportsDir, 'exported-journey.fd')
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
          if (item.accelerator === 'CmdOrCtrl+Shift+S') return item
          const sub = item.submenu ? walk(item.submenu) : null
          if (sub) return sub
        }
        return null
      }
      const item = walk(Menu.getApplicationMenu())
      if (!item) throw new Error('Save Copy menu item missing')
      item.click()
    })
    await expect.poll(() => existsSync(fdOut) && statSync(fdOut).size > 16, { timeout: 20000 }).toBe(true)
    const fdBytes = await readFile(fdOut)
    assert.equal(fdBytes.subarray(0, 4).toString('ascii'), 'FXDK')
    assert.equal(fdBytes.readUInt16LE(4), 2)
    assert.deepEqual(
      fdBytes.subarray(6, 14),
      createHash('sha256').update(fdBytes.subarray(14)).digest().subarray(0, 8),
    )
    const sidecar = new Sidecar(sidecarBinary, sidecarRecDir)
    let fdReopened
    try {
      await sidecar.request('health')
      fdReopened = await sidecar.request('open', { path: fdOut })
    } finally {
      await sidecar.stop()
    }
    assert.equal(fdReopened.document.name, targetDocName)
    assert.equal(Object.keys(fdReopened.document.nodes || {}).length, 1)

    // 7b) 1x and 2x PNG exports via NodeExportPanel on the selected rectangle
    await page.locator('.layer-row').first().click()
    const addExportBtn = page.getByRole('button', { name: /^(添加图层导出设置|Add layer export setting)$/i }).first()
    await addExportBtn.waitFor({ state: 'visible', timeout: 10000 })
    await addExportBtn.click()
    const png1xPath = path.join(exportsDir, 'layer-1x.png')
    await armDownloadCapture(app, '.png', png1xPath)
    await page.getByRole('button', { name: /^(导出此图层…|Export this layer…)$/i }).click()
    await expect.poll(() => existsSync(png1xPath) && statSync(png1xPath).size > 24, { timeout: 30000 }).toBe(true)
    const png1x = pngDimensions(await readFile(png1xPath))
    assert.ok(png1x && png1x.width === 220 && png1x.height === 140, `Unexpected 1x PNG dims: ${JSON.stringify(png1x)}`)

    const scaleInput = page.locator('input[aria-label="导出倍率 1"], input[aria-label="Export scale 1"]').first()
    await scaleInput.fill('2')
    await scaleInput.press('Enter')
    const png2xPath = path.join(exportsDir, 'layer-2x.png')
    await armDownloadCapture(app, '.png', png2xPath)
    await page.getByRole('button', { name: /^(导出此图层…|Export this layer…)$/i }).click()
    await expect.poll(() => existsSync(png2xPath) && statSync(png2xPath).size > 24, { timeout: 30000 }).toBe(true)
    const png2x = pngDimensions(await readFile(png2xPath))
    assert.ok(png2x && png2x.width === 440 && png2x.height === 280, `Unexpected 2x PNG dims: ${JSON.stringify(png2x)}`)

    // 7c) Native .fig export via file menu + re-open verification in the packaged UI
    const figOut = path.join(exportsDir, 'exported-journey.fig')
    await armDownloadCapture(app, '.fig', figOut)
    await page.locator('.editor-header button.brand').click()
    await page.getByRole('button', { name: /^(导出 Figma（原生 \.fig）|Export Figma \(native \.fig\))$/i }).click()
    await expect.poll(() => existsSync(figOut) && statSync(figOut).size > 32, { timeout: 30000 }).toBe(true)
    const figExportBytes = await readFile(figOut)
    const figEntries = unzipSync(figExportBytes)
    assert.ok(figEntries['canvas.fig']?.length > 0, 'Exported .fig archive missing canvas.fig')

    // 7d) .sketch export via Sketch UI mode file menu + ZIP structure verification
    await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
    await expect.poll(async () => (await readEditorState(page))?.uiMode).toBe('sketch')
    const sketchOut = path.join(exportsDir, 'exported-journey.sketch')
    await armDownloadCapture(app, '.sketch', sketchOut)
    await page.locator('.editor-header button.brand').click()
    await page.getByRole('button', { name: /^(导出 Sketch（兼容格式）|Export Sketch \(compatibility\))$/i }).click()
    await expect.poll(() => existsSync(sketchOut) && statSync(sketchOut).size > 64, { timeout: 45000 }).toBe(true)
    const sketchExportBytes = await readFile(sketchOut)
    const sketchEntries = unzipSync(sketchExportBytes)
    const sketchDocJson = JSON.parse(strFromU8(sketchEntries['document.json']))
    const sketchFirstPage = JSON.parse(strFromU8(sketchEntries[`${sketchDocJson.pages[0]._ref}.json`]))
    assert.ok(sketchFirstPage.layers.some(l => Math.round(l.frame?.width) === 220 && Math.round(l.frame?.height) === 140))

    // Also verify the exported .fig re-imports cleanly in the packaged app
    const beforeReimportId = (await readEditorState(page)).id
    await page.locator('input[type=file][accept*=".fd"]').setInputFiles(figOut)
    await expect.poll(async () => {
      const st = await readEditorState(page)
      return st && st.id !== beforeReimportId && st.nodeCount >= 1
    }, { timeout: 45000 }).toBe(true)

    result.steps.exports = {
      status: 'passed',
      fd: {
        bytes: fdBytes.length,
        sha256: createHash('sha256').update(fdBytes).digest('hex'),
        magic: 'FXDK',
        containerVersion: 2,
        sidecarVerified: true,
      },
      fig: {
        bytes: figExportBytes.length,
        sha256: createHash('sha256').update(figExportBytes).digest('hex'),
        canvasFigBytes: figEntries['canvas.fig'].length,
        reimportedInPackagedApp: true,
      },
      sketch: {
        bytes: sketchExportBytes.length,
        sha256: createHash('sha256').update(sketchExportBytes).digest('hex'),
        pages: sketchDocJson.pages.length,
        verifiedEditedLayerFrame: '220x140',
      },
      png1x,
      png2x,
    }

    assert.equal(pageErrors.length, 0, `Unexpected pageerrors: ${pageErrors.join('; ')}`)
    const fixturesAfter = {
      fig: hashReadonlyFile(figFixture).sha256,
      sketch: hashReadonlyFile(sketchFixture).sha256,
      fd: hashReadonlyFile(fdFixture).sha256,
    }
    assert.equal(fixturesAfter.fig, fixturesBefore.fig.sha256, '.fig fixture modified!')
    assert.equal(fixturesAfter.sketch, fixturesBefore.sketch.sha256, '.sketch fixture modified!')
    assert.equal(fixturesAfter.fd, fixturesBefore.fd.sha256, '.fd fixture modified!')
    result.fixturesUnchanged = true
    result.fixtures = {
      fig: { basename: path.basename(figFixture), sha256Before: fixturesBefore.fig.sha256, sha256After: fixturesAfter.fig, unchanged: true },
      sketch: { basename: path.basename(sketchFixture), sha256Before: fixturesBefore.sketch.sha256, sha256After: fixturesAfter.sketch, unchanged: true },
      fd: { basename: path.basename(fdFixture), sha256Before: fixturesBefore.fd.sha256, sha256After: fixturesAfter.fd, unchanged: true },
    }
    result.pageErrors = pageErrors.length
    return result
  } finally {
    await closePackaged(app)
    if (!keepJourneyDir) {
      await rm(journeyDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
    }
  }
}
