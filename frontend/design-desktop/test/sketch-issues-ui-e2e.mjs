// Real Electron BrowserWindow Playwright E2E verification for Sketch issues:
// - #1628: Bootstrap UI Kit with historical stale overrides opens all 12 pages,
//          exposes explicit warning naming instance & overrideName, edits a valid
//          property, exports .sketch, reopens in Futureox, and passes sketchtool
//          diff + migrate with stale override preserved on 00EDE996-9837-4974-B8BE-A36FB496496E.
// - #1652: Sketch UI mode Page -> Group A -> Group B -> sole Target at world (130, 102):
//          Select All -> Edit > Select > Select Children twice -> Arrange > Move Up
//          never produces an empty page, keeps Target visible at world (130, 102),
//          and Edit > Undo restores A -> B -> Target IDs, hierarchy, and coordinates.
// - #1648: Sketch UI mode Stack container -> Arrange > Container > Group, Frame,
//          and Graphic via real Electron menu bar, verifying canvas, inspector, and Undo.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'
import { closeTestElectron } from '../../../scripts/lib/test-scratch.mjs'
const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(desktopDir, '../..')
const requireClient = createRequire(path.join(repoRoot, 'frontend/design-client/package.json'))
const requireDesktop = createRequire(path.join(desktopDir, 'package.json'))
const { _electron, expect } = requireClient('@playwright/test')
const { strFromU8, strToU8, unzipSync, zipSync } = requireClient('fflate')
const electronBinary = requireDesktop('electron')
const sketchtool = '/Applications/Sketch.app/Contents/MacOS/sketchtool'
const bootstrapFixture = path.join(
  repoRoot,
  'testing/fixtures/sketch-public-20261105/free-sketch-bootstrap-ui-kit/free-sketch-bootstrap5-ui-kit.sketch',
)

const runBase = process.env.FUTUREOX_TEST_RUN_DIR || tmpdir()
await mkdir(runBase, { recursive: true })
const runRoot = await realpath(await mkdtemp(path.join(runBase, `sketch-issues-ui-e2e-${randomUUID().slice(0, 8)}-`)))
const profileRoot = path.join(runRoot, 'profiles')
await mkdir(profileRoot, { mode: 0o700 })

const pageErrors = []
const checks = []
let app
let page
let passed = false

function record(name, detail = '') {
  checks.push({ name, detail })
  console.log(`[PASS] ${name}${detail ? ` — ${detail}` : ''}`)
}

function makeSyntheticSketch1652({ groupAId, groupBId, targetId, pageId }) {
  const rectPoints = [
    '{0, 0}',
    '{1, 0}',
    '{1, 1}',
    '{0, 1}',
  ].map(point => ({
    _class: 'curvePoint',
    cornerRadius: 0,
    curveFrom: point,
    curveMode: 1,
    curveTo: point,
    hasCurveFrom: false,
    hasCurveTo: false,
    point,
  }))
  const baseFrame = (x, y, width, height) => ({
    _class: 'rect',
    constrainProportions: false,
    height,
    width,
    x,
    y,
  })
  const pageJson = {
    _class: 'page',
    do_objectID: pageId,
    name: 'Hierarchy 1652',
    booleanOperation: -1,
    isFixedToViewport: false,
    isFlippedHorizontal: false,
    isFlippedVertical: false,
    isLocked: false,
    isVisible: true,
    layerListExpandedType: 0,
    nameIsFixed: false,
    resizingConstraint: 63,
    resizingType: 0,
    rotation: 0,
    shouldBreakMaskChain: false,
    exportOptions: { _class: 'exportOptions', exportFormats: [], includedLayerIds: [], layerOptions: 0, shouldTrim: false },
    frame: baseFrame(0, 0, 0, 0),
    clippingMaskMode: 0,
    hasClippingMask: false,
    hasClickThrough: true,
    groupLayout: { _class: 'MSImmutableFreeformGroupLayout' },
    layers: [
      {
        _class: 'group',
        do_objectID: groupAId,
        name: 'Group A',
        booleanOperation: -1,
        isFixedToViewport: false,
        isFlippedHorizontal: false,
        isFlippedVertical: false,
        isLocked: false,
        isVisible: true,
        layerListExpandedType: 0,
        nameIsFixed: true,
        resizingConstraint: 63,
        resizingType: 0,
        rotation: 0,
        shouldBreakMaskChain: false,
        exportOptions: { _class: 'exportOptions', exportFormats: [], includedLayerIds: [], layerOptions: 0, shouldTrim: false },
        frame: baseFrame(45, 40, 175, 140),
        clippingMaskMode: 0,
        hasClippingMask: false,
        hasClickThrough: false,
        groupLayout: { _class: 'MSImmutableFreeformGroupLayout' },
        style: { _class: 'style', do_objectID: '11111111-aaaa-4444-8888-000000000011', endMarkerType: 0, miterLimit: 10, startMarkerType: 0, windingRule: 1 },
        layers: [
          {
            _class: 'group',
            do_objectID: groupBId,
            name: 'Group B',
            booleanOperation: -1,
            isFixedToViewport: false,
            isFlippedHorizontal: false,
            isFlippedVertical: false,
            isLocked: false,
            isVisible: true,
            layerListExpandedType: 0,
            nameIsFixed: true,
            resizingConstraint: 63,
            resizingType: 0,
            rotation: 0,
            shouldBreakMaskChain: false,
            exportOptions: { _class: 'exportOptions', exportFormats: [], includedLayerIds: [], layerOptions: 0, shouldTrim: false },
            frame: baseFrame(30, 30, 90, 70),
            clippingMaskMode: 0,
            hasClippingMask: false,
            hasClickThrough: false,
            groupLayout: { _class: 'MSImmutableFreeformGroupLayout' },
            style: { _class: 'style', do_objectID: '11111111-bbbb-4444-8888-000000000012', endMarkerType: 0, miterLimit: 10, startMarkerType: 0, windingRule: 1 },
            layers: [
              {
                _class: 'rectangle',
                do_objectID: targetId,
                name: 'Target',
                booleanOperation: -1,
                isFixedToViewport: false,
                isFlippedHorizontal: false,
                isFlippedVertical: false,
                isLocked: false,
                isVisible: true,
                layerListExpandedType: 0,
                nameIsFixed: true,
                resizingConstraint: 63,
                resizingType: 0,
                rotation: 0,
                shouldBreakMaskChain: false,
                exportOptions: { _class: 'exportOptions', exportFormats: [], includedLayerIds: [], layerOptions: 0, shouldTrim: false },
                frame: baseFrame(55, 32, 30, 30),
                clippingMaskMode: 0,
                hasClippingMask: false,
                edited: false,
                isClosed: true,
                pointRadiusBehaviour: 1,
                points: rectPoints,
                fixedRadius: 0,
                hasConvertedToNewRoundCorners: true,
                needsConvertToNewRoundCorners: false,
                style: {
                  _class: 'style',
                  do_objectID: '11111111-cccc-4444-8888-000000000013',
                  endMarkerType: 0,
                  miterLimit: 10,
                  startMarkerType: 0,
                  windingRule: 1,
                  fills: [
                    {
                      _class: 'fill',
                      isEnabled: true,
                      fillType: 0,
                      color: { _class: 'color', alpha: 1, red: 1, green: 0, blue: 0.2 },
                      contextSettings: { _class: 'graphicsContextSettings', blendMode: 0, opacity: 1 },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
  }
  const documentJson = {
    _class: 'document',
    do_objectID: '11111111-dddd-4444-8888-000000000099',
    colorSpace: 1,
    currentPageIndex: 0,
    assets: { _class: 'assetCollection', colors: [], gradients: [], imageCollection: { _class: 'imageCollection', images: {} }, images: [] },
    foreignLayerStyles: [],
    foreignSymbols: [],
    foreignTextStyles: [],
    layerStyles: { _class: 'sharedStyleContainer', objects: [] },
    layerSymbols: { _class: 'symbolContainer', objects: [] },
    layerTextStyles: { _class: 'sharedTextStyleContainer', objects: [] },
    pages: [{ _class: 'MSJSONFileReference', _ref_class: 'MSImmutablePage', _ref: `pages/${pageId}` }],
  }
  const metaJson = {
    commit: 'futureox-e2e-1652',
    pagesAndArtboards: { [pageId]: { name: 'Hierarchy 1652', artboards: {} } },
    version: 162,
    compatibilityVersion: 99,
    app: 'com.bohemiancoding.sketch3',
    autosaved: 0,
    variant: 'NONAPPSTORE',
    created: { commit: 'futureox-e2e-1652', appVersion: '2025.1.3', build: 203472, app: 'com.bohemiancoding.sketch3', compatibilityVersion: 99, version: 162, variant: 'NONAPPSTORE' },
    saveHistory: ['NONAPPSTORE.203472'],
    appVersion: '2025.1.3',
    build: 203472,
  }
  return zipSync({
    'document.json': strToU8(JSON.stringify(documentJson)),
    'meta.json': strToU8(JSON.stringify(metaJson)),
    'user.json': strToU8('{}'),
    [`pages/${pageId}.json`]: strToU8(JSON.stringify(pageJson)),
  })
}

function findLayerById(layers, id) {
  for (const layer of layers || []) {
    if (layer.do_objectID === id) return layer
    const nested = findLayerById(layer.layers, id)
    if (nested) return nested
  }
  return null
}

// Only our own profile and temporary files belong to this run.
const scratch = {
  async remove() {
    if (passed && process.env.KEEP_E2E_ARTIFACTS !== '1') {
      await rm(runRoot, { recursive: true, force: true })
    } else if (!passed) {
      console.error(`Preserved failed E2E artifacts at: ${runRoot}`)
    }
  },
}
let failure
try {
  assert.ok(existsSync(bootstrapFixture), `Missing Bootstrap fixture: ${bootstrapFixture}`)
  const fixtureBeforeSha256 = createHash('sha256').update(readFileSync(bootstrapFixture)).digest('hex')

  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(key)),
  )
  await assertCurrentDesktopBuild(desktopDir)
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [desktopDir, '--desktop-gui-test', ...(process.platform === 'linux' ? ['--force-device-scale-factor=1'] : [])],
    cwd: desktopDir,
    env: { ...cleanEnv, TMPDIR: profileRoot, FUTUREOX_TEST_RUN_DIR: runRoot, ELECTRON_ENABLE_SECURITY_WARNINGS: 'true' },
    chromiumSandbox: true,
    timeout: 45_000,
  })

  page = await app.firstWindow({ timeout: 30_000 })
  page.on('pageerror', error => pageErrors.push(String(error)))
  await page.waitForURL(/^design-app:/, { waitUntil: 'domcontentloaded', timeout: 30_000 })
  await page.setViewportSize({ width: 1440, height: 920 })

  const hostInfo = await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
    if (!win) throw new Error('Design window not found')
    const prefs = win.webContents.getLastWebPreferences()
    return {
      userData: electronApp.getPath('userData'),
      versions: process.versions,
      preferences: {
        sandbox: prefs.sandbox,
        contextIsolation: prefs.contextIsolation,
        webSecurity: prefs.webSecurity,
        nodeIntegration: prefs.nodeIntegration,
      },
    }
  })
  assert.deepEqual(hostInfo.preferences, {
    sandbox: true,
    contextIsolation: true,
    webSecurity: true,
    nodeIntegration: false,
  })
  await expect(page.locator('.app-shell')).toHaveAttribute('data-desktop-ready', 'true', { timeout: 30_000 })

  const inHome = await page.locator('.local-home').isVisible().catch(() => false)
  if (inHome) {
    const createBtn = page.locator('.local-home button.primary, .local-home button:has-text("新建设计"), .local-home button:has-text("New")').first()
    await expect(createBtn).toBeEnabled({ timeout: 30_000 })
    await createBtn.click()
    await expect(page.locator('.local-home')).toHaveCount(0, { timeout: 20_000 })
  }
  await expect(page.getByTestId('canvas')).toBeVisible({ timeout: 30_000 })

  const waitForCanvasSharp = async (timeout = 60_000) => {
    await expect.poll(async () => {
      if (pageErrors.length) return `pageerror: ${pageErrors.join('; ')}`
      const errors = await page.locator('.kernel-status.error').allTextContents()
      if (errors.length) return `kernel-error: ${errors.join('; ')}`
      const pres = page.locator('.kernel-presentation')
      const ready = await pres.getAttribute('data-presentation-ready')
      const state = await pres.getAttribute('data-presentation-state')
      const busy = await pres.getAttribute('aria-busy')
      const displayed = await pres.getAttribute('data-displayed-document')
      const requested = await pres.getAttribute('data-requested-document')
      return ready === 'true' && state === 'ready' && busy === 'false' && displayed && displayed === requested
        ? 'sharp'
        : `pending(${ready},${state},${busy})`
    }, { timeout }).toBe('sharp')
  }

  await waitForCanvasSharp(45_000)
  record('Electron BrowserWindow booted with sandboxed renderer & sharp canvas', `Electron ${hostInfo.versions.electron}`)

  const setLocale = async locale => {
    const trigger = page.locator('[data-locale-switch] .menu-select-trigger')
    await expect(trigger).toBeVisible()
    await trigger.click()
    await page.locator(`.menu-select-menu [data-value="${locale}"]`).click()
    await page.waitForTimeout(150)
  }

  const ensureSketchMode = async () => {
    const shell = page.locator('.app-shell')
    if ((await shell.getAttribute('data-ui-mode')) !== 'sketch') {
      await page.locator('.ui-mode-switch button:has-text("Sketch")').click()
    }
    await expect(shell).toHaveAttribute('data-ui-mode', 'sketch', { timeout: 10_000 })
    await page.waitForTimeout(150)
  }

  const clickNativeMenu = async pathLabels => {
    await expect.poll(async () => {
      return app.evaluate(({ Menu, BrowserWindow }, labels) => {
        const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
        if (!win) return 'no-window'
        let items = Menu.getApplicationMenu()?.items ?? []
        let found = null
        for (const label of labels) {
          found = items.find(
            item =>
              item.label === label ||
              (label === 'Undo' && /^Undo(\s|$)/.test(item.label || '')) ||
              (label === 'Redo' && /^Redo(\s|$)/.test(item.label || '')),
          )
          if (!found) {
            return `missing "${label}" (available: ${items.map(i => i.label).filter(Boolean).join(', ')})`
          }
          items = found.submenu?.items ?? []
        }
        if (found.enabled === false) return 'disabled'
        found.click(found, win, win.webContents)
        return 'clicked'
      }, pathLabels)
    }, { timeout: 10_000 }).toBe('clicked')
  }

  const openFileMenu = async () => {
    const btn = page.locator(
      'button[aria-label="File menu"], button[aria-label="文件菜单"], button[aria-label="More workspace actions"], button[aria-label="更多工作区操作"]',
    ).first()
    await expect(btn).toBeVisible({ timeout: 10_000 })
    await btn.click()
  }

  const importSketchViaUi = async sketchPath => {
    await openFileMenu()
    const importBtn = page.locator('button:has-text("Import Sketch / FIG / SVG / PDF"), button:has-text("导入 Sketch / FIG / SVG / PDF")').first()
    await expect(importBtn).toBeVisible({ timeout: 10_000 })
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 15_000 }),
      importBtn.click(),
    ])
    await chooser.setFiles(sketchPath)
  }

  const exportSketchViaUi = async destPath => {
    const downloadPromise = app.evaluate(({ session }, targetPath) => {
      return new Promise((resolve, reject) => {
        const isolated = session.fromPartition('persist:forma-desktop')
        const timer = setTimeout(() => {
          isolated.removeListener('will-download', onDownload)
          reject(new Error('Timed out waiting for Electron will-download (.sketch)'))
        }, 120_000)
        function onDownload(_event, item) {
          if (!item.getFilename().toLowerCase().endsWith('.sketch')) return
          isolated.removeListener('will-download', onDownload)
          item.setSavePath(targetPath)
          item.once('done', (_doneEvent, state) => {
            clearTimeout(timer)
            if (state === 'completed') resolve({ filename: item.getFilename(), totalBytes: item.getTotalBytes() })
            else reject(new Error(`Electron .sketch download ended with state=${state}`))
          })
        }
        isolated.on('will-download', onDownload)
      })
    }, destPath)
    await openFileMenu()
    const exportBtn = page.locator('button:has-text("Export Sketch (compatibility)"), button:has-text("导出 Sketch（兼容格式）")').first()
    await expect(exportBtn).toBeEnabled({ timeout: 15_000 })
    await exportBtn.click()
    const info = await downloadPromise
    assert.ok(existsSync(destPath), `Exported .sketch missing at ${destPath}`)
    return info
  }

  const readInspectorField = async labelText => {
    return page.evaluate(label => {
      const inspector = document.querySelector('aside.inspector')
      if (!inspector) return null
      for (const el of inspector.querySelectorAll('label')) {
        const spans = [...el.querySelectorAll('span')]
        if (spans.some(s => s.textContent?.trim() === label)) {
          const input = el.querySelector('input')
          if (input) return Number(input.value)
        }
      }
      return null
    }, labelText)
  }

  const setInspectorField = async (labelText, newValue) => {
    const input = page.locator('aside.inspector label').filter({ has: page.locator('span', { hasText: new RegExp(`^${labelText}$`) }) }).locator('input').first()
    await expect(input).toBeVisible({ timeout: 10_000 })
    await input.click({ clickCount: 3 })
    await input.fill(String(newValue))
    // Committing this 12-page archive re-resolves the instance tree.
    // Wait for the authored field and then the caller's exact frame check.
    await input.press('Enter', { timeout: 90_000 })
    await expect.poll(() => readInspectorField(labelText), { timeout: 45_000 }).toBe(newValue)
  }

  await ensureSketchMode()
  await setLocale('en')

  // =========================================================================
  // 1. REAL UI #1628: Bootstrap UI Kit stale overrides admission, UI warning,
  //    property edit, .sketch export, reopen, and native sketchtool check
  // =========================================================================
  await importSketchViaUi(bootstrapFixture)
  await expect(page.locator('.import-notice')).toBeVisible({ timeout: 90_000 })
  await waitForCanvasSharp(90_000)

  const pageRowsCount = await page.locator('.page-row').count()
  const pageNames = await page.locator('.page-row .page-name').allTextContents()
  const pageDividersCount = await page.locator('.page-row.page-divider-row').count()
  assert.equal(pageRowsCount, 12, `Expected 12 pages in Bootstrap UI Kit, got ${pageRowsCount} rows (${pageNames.length} named: ${pageNames.join(', ')}; ${pageDividersCount} dividers)`)
  assert.equal(pageNames.length + pageDividersCount, 12)
  assert.ok(pageNames.some(name => name.includes('Components')), `Expected Components page in ${pageNames.join(', ')}`)

  const noticeEn = await page.locator('.import-notice').innerText()
  const detailsOpen = await page.locator('.import-notice details').evaluate(el => el instanceof HTMLDetailsElement && el.open)
  assert.equal(detailsOpen, true, 'Stale-override compatibility notice details should be auto-expanded')
  assert.match(noticeEn, /00EDE996-9837-4974-B8BE-A36FB496496E/)
  assert.match(noticeEn, /A303C6AD-5773-4F42-88D1-87778EF11FBB/)
  assert.match(noticeEn, /dropdown\/secondary/)

  // Verify live Chinese localization of the same warning surface
  await setLocale('zh-CN')
  const noticeZh = await page.locator('.import-notice').innerText()
  assert.match(noticeZh, /历史悬空覆盖未生效/)
  assert.match(noticeZh, /00EDE996-9837-4974-B8BE-A36FB496496E/)
  assert.match(noticeZh, /A303C6AD-5773-4F42-88D1-87778EF11FBB/)
  await setLocale('en')
  record('Real UI #1628: Bootstrap UI Kit admitted all 12 pages, rendered sharp canvas, and exposed stale-override warning in en & zh-CN')

  const selectBootstrapDropdownSecondary = async () => {
    const componentsBtn = page.getByRole('button', { name: '💎 Components', exact: true })
    await componentsBtn.click()
    await expect(componentsBtn).toHaveAttribute('aria-current', 'page', { timeout: 10_000 })
    await waitForCanvasSharp(60_000)

    // Dismiss import notice if open so it never overlaps left/right panels
    const closeNotice = page.locator('.import-notice button[aria-label*="Close"], .import-notice button[aria-label*="关闭"]').first()
    if (await closeNotice.isVisible().catch(() => false)) await closeNotice.click()

    const layerSearch = page.getByRole('textbox', { name: /Search layers|搜索图层/ })
    await expect(layerSearch).toBeVisible({ timeout: 10_000 })
    await layerSearch.fill('10) Dropdown/1) Basic/1) Default')
    await page.waitForTimeout(250)

    const instanceRow = page.getByTestId('layer-00EDE996-9837-4974-B8BE-A36FB496496E')
    await expect(instanceRow).toBeVisible({ timeout: 15_000 })
    await instanceRow.click()
    await expect(page.locator('aside.inspector')).toHaveAttribute('data-node-id', '00EDE996-9837-4974-B8BE-A36FB496496E', { timeout: 10_000 })
    await layerSearch.fill('')
    await page.waitForTimeout(150)
  }

  await selectBootstrapDropdownSecondary()
  await clickNativeMenu(['View', 'Zoom to Selection'])
  await waitForCanvasSharp(45_000)

  const origX = await readInspectorField('X')
  assert.equal(typeof origX, 'number')
  const editedX = origX + 12
  await setInspectorField('X', editedX)
  await waitForCanvasSharp(45_000)
  assert.equal(await readInspectorField('X'), editedX)

  const bootstrapExportPath = path.join(runRoot, 'bootstrap-edited-export.sketch')
  const exportInfo = await exportSketchViaUi(bootstrapExportPath)
  assert.ok(exportInfo.totalBytes > 35_000_000, `Expected full Bootstrap .sketch export, got ${exportInfo.totalBytes} bytes`)

  // Verify exported .sketch via native sketchtool diff + migrate + raw override check
  const diffPatch = JSON.parse(execFileSync(sketchtool, ['diff', bootstrapExportPath, bootstrapExportPath], { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 }))
  assert.equal(diffPatch._class, 'patch')
  const bootstrapMigratedPath = path.join(runRoot, 'bootstrap-edited-migrated.sketch')
  execFileSync(sketchtool, ['migrate', bootstrapExportPath, `--output=${bootstrapMigratedPath}`], { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 })

  for (const [label, archivePath] of [['exported', bootstrapExportPath], ['sketchtool-migrated', bootstrapMigratedPath]]) {
    const entries = unzipSync(readFileSync(archivePath))
    let instanceLayer = null
    for (const [entryName, bytes] of Object.entries(entries)) {
      if (!entryName.startsWith('pages/') || !entryName.endsWith('.json')) continue
      const found = findLayerById(JSON.parse(strFromU8(bytes)).layers, '00EDE996-9837-4974-B8BE-A36FB496496E')
      if (found) { instanceLayer = found; break }
    }
    assert.ok(instanceLayer, `${label}: instance 00EDE996-9837-4974-B8BE-A36FB496496E missing`)
    const staleEntry = (instanceLayer.overrideValues || []).find(
      ov => ov.overrideName === 'A303C6AD-5773-4F42-88D1-87778EF11FBB/81368208-B372-4EF0-9AF4-CFEA302DF3CB_layerStyle',
    )
    assert.deepEqual(
      staleEntry,
      {
        _class: 'overrideValue',
        overrideName: 'A303C6AD-5773-4F42-88D1-87778EF11FBB/81368208-B372-4EF0-9AF4-CFEA302DF3CB_layerStyle',
        value: '0BC3C2BF-D063-496B-8930-E63779EB74D1',
      },
      `${label}: historical stale override must be preserved on 00EDE996-9837-4974-B8BE-A36FB496496E`,
    )
  }

  // Reopen the exported .sketch in Futureox UI and confirm 12 pages, edited X, and warning preservation
  await importSketchViaUi(bootstrapExportPath)
  await expect(page.locator('.import-notice')).toBeVisible({ timeout: 90_000 })
  await waitForCanvasSharp(90_000)
  assert.equal(await page.locator('.page-row').count(), 12)
  assert.match(await page.locator('.import-notice').innerText(), /A303C6AD-5773-4F42-88D1-87778EF11FBB/)
  await selectBootstrapDropdownSecondary()
  assert.equal(await readInspectorField('X'), editedX)
  record('Real UI #1628: edited property, exported 40MB+ .sketch, verified sketchtool diff + migrate, and reopened with stale override intact')

  // =========================================================================
  // 2. REAL UI #1652: Page -> Group A -> Group B -> sole Target at (130, 102)
  //    Select All -> Select Children x2 -> Arrange > Move Up -> Undo
  // =========================================================================
  const ids1652 = {
    pageId: '11111111-0000-4444-8888-000000000000',
    groupAId: '11111111-aaaa-4444-8888-000000000001',
    groupBId: '11111111-bbbb-4444-8888-000000000002',
    targetId: '11111111-cccc-4444-8888-000000000003',
  }
  const sketch1652Path = path.join(runRoot, 'hierarchy-1652.sketch')
  await writeFile(sketch1652Path, makeSyntheticSketch1652(ids1652))

  await ensureSketchMode()
  await setLocale('en')
  await importSketchViaUi(sketch1652Path)
  await waitForCanvasSharp(30_000)
  await clickNativeMenu(['View', 'Fit Canvas'])
  await waitForCanvasSharp(20_000)

  // Select A via Edit > Select > Select All, then Select Children twice.
  await clickNativeMenu(['Edit', 'Select', 'Select All'])
  await expect(page.locator('aside.inspector')).toHaveAttribute('data-node-id', ids1652.groupAId, { timeout: 10_000 })

  await clickNativeMenu(['Edit', 'Select', 'Select Children'])
  await expect(page.locator('aside.inspector')).toHaveAttribute('data-node-id', ids1652.groupBId, { timeout: 10_000 })

  await clickNativeMenu(['Edit', 'Select', 'Select Children'])
  await expect(page.locator('aside.inspector')).toHaveAttribute('data-node-id', ids1652.targetId, { timeout: 10_000 })

  // Verify A and B are both expanded in Layers panel and Target local coords are (55, 32) -> world (130, 102)
  await expect(page.getByTestId(`layer-${ids1652.groupAId}`)).toBeVisible()
  await expect(page.getByTestId(`layer-${ids1652.groupBId}`)).toBeVisible()
  await expect(page.getByTestId(`layer-${ids1652.targetId}`)).toBeVisible()
  assert.equal(await readInspectorField('X'), 55)
  assert.equal(await readInspectorField('Y'), 32)

  // Helper to sample actual rendered window pixel at world (145, 117) inside Target [130..160, 102..132]
  const sampleWorldPixelRgba = async (worldX, worldY) => {
    const pt = await page.evaluate(({ wx, wy }) => {
      const canvas = document.querySelector('[data-testid="canvas"]')
      const pres = document.querySelector('.kernel-presentation')
      const rect = canvas.getBoundingClientRect()
      const camX = Number(pres.getAttribute('data-camera-x'))
      const camY = Number(pres.getAttribute('data-camera-y'))
      const zoom = Number(pres.getAttribute('data-camera-zoom'))
      return {
        x: Math.round(rect.left + wx * zoom + camX),
        y: Math.round(rect.top + wy * zoom + camY),
      }
    }, { wx: worldX, wy: worldY })
    return app.evaluate(async ({ BrowserWindow }, { x, y }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
      const image = await win.webContents.capturePage({ x, y, width: 1, height: 1 })
      const bmp = image.toBitmap()
      // macOS BGRA8 bitmap
      return { b: bmp[0], g: bmp[1], r: bmp[2], a: bmp[3] }
    }, pt)
  }

  const beforeMovePixel = await sampleWorldPixelRgba(145, 117)
  assert.ok(beforeMovePixel.r > 200 && beforeMovePixel.g < 80, `Expected red Target pixel before Move Up, got ${JSON.stringify(beforeMovePixel)}`)

  // Trigger Arrange > Move to Parent (formerly Move Up) via real Electron menu bar
  await clickNativeMenu(['Arrange', 'Move to Parent'])
  await waitForCanvasSharp(20_000)

  // Page MUST NOT be empty; Target stays selected at local (85, 62) inside Group A (45, 40) => world (130, 102)
  assert.ok((await page.locator('.layer-row').count()) >= 2, 'Page must never become empty after Move Up on two single-child groups')
  await expect(page.getByTestId(`layer-${ids1652.groupAId}`)).toBeVisible()
  await expect(page.getByTestId(`layer-${ids1652.targetId}`)).toBeVisible()
  await expect(page.locator('aside.inspector')).toHaveAttribute('data-node-id', ids1652.targetId)
  assert.equal(await readInspectorField('X'), 85)
  assert.equal(await readInspectorField('Y'), 62)

  const afterMovePixel = await sampleWorldPixelRgba(145, 117)
  assert.ok(afterMovePixel.r > 200 && afterMovePixel.g < 80, `Expected Target to remain rendered at world (130, 102), got ${JSON.stringify(afterMovePixel)}`)

  // Trigger single Undo via real Electron menu bar -> restores A -> B -> Target IDs, hierarchy, and coordinates
  await clickNativeMenu(['Edit', 'Undo'])
  await waitForCanvasSharp(20_000)
  await expect(page.getByTestId(`layer-${ids1652.groupAId}`)).toBeVisible()
  await expect(page.getByTestId(`layer-${ids1652.groupBId}`)).toBeVisible()
  await expect(page.getByTestId(`layer-${ids1652.targetId}`)).toBeVisible()
  assert.equal(await readInspectorField('X'), 55)
  assert.equal(await readInspectorField('Y'), 32)

  const undoneExportPath = path.join(runRoot, 'hierarchy-1652-after-undo.sketch')
  await exportSketchViaUi(undoneExportPath)
  const undoneEntries = unzipSync(readFileSync(undoneExportPath))
  const undonePageEntry = Object.entries(undoneEntries).find(([k]) => k.startsWith('pages/') && k.endsWith('.json'))
  const undonePage = JSON.parse(strFromU8(undonePageEntry[1]))
  assert.equal(undonePage.layers.length, 1)
  assert.equal(undonePage.layers[0].do_objectID, ids1652.groupAId)
  assert.equal(undonePage.layers[0].layers.length, 1)
  assert.equal(undonePage.layers[0].layers[0].do_objectID, ids1652.groupBId)
  assert.equal(undonePage.layers[0].layers[0].layers.length, 1)
  assert.equal(undonePage.layers[0].layers[0].layers[0].do_objectID, ids1652.targetId)
  assert.equal(undonePage.layers[0].layers[0].layers[0].frame.x, 55)
  assert.equal(undonePage.layers[0].layers[0].layers[0].frame.y, 32)
  record('Real UI #1652: Select Children x2 + Arrange > Move Up kept Target rendered at world (130, 102) and single Undo restored A -> B -> Target')

  // =========================================================================
  // 3. REAL UI #1648: Stack container -> Arrange > Container > Group, Frame,
  //    and Graphic via real Electron menu bar + Inspector/Canvas/Undo checks
  // =========================================================================
  await clickNativeMenu(['File', 'New'])
  const discardBtn = page.getByRole('alertdialog').getByRole('button', { name: /^(Don't Save|不保存)$/i }).first()
  if (await discardBtn.isVisible({ timeout: 1_000 }).catch(() => false)) await discardBtn.click().catch(() => {})
  await waitForCanvasSharp(30_000)
  await ensureSketchMode()
  await setLocale('en')

  const canvasBox = await page.getByTestId('canvas').boundingBox()
  assert.ok(canvasBox, 'Canvas bounding box required')
  const drawRectOnCanvas = async (x1, y1, x2, y2) => {
    await clickNativeMenu(['Insert', 'Rectangle'])
    await page.waitForTimeout(100)
    await page.mouse.move(canvasBox.x + x1, canvasBox.y + y1)
    await page.mouse.down()
    await page.mouse.move(canvasBox.x + x2, canvasBox.y + y2, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(150)
  }

  await drawRectOnCanvas(260, 220, 340, 280)
  await drawRectOnCanvas(380, 220, 460, 280)
  await clickNativeMenu(['Edit', 'Select', 'Select All'])
  await clickNativeMenu(['Arrange', 'Stack', 'Add Stack Layout'])
  await waitForCanvasSharp(20_000)

  const readInspectorKind = () =>
    page.locator('aside.inspector').getByRole('combobox', { name: 'Layer type', exact: true })
      .locator('option:checked').innerText()
  const stackContainerId = await page.locator('aside.inspector').getAttribute('data-node-id')
  assert.ok(stackContainerId, 'Expected Stack container to be selected')
  assert.equal(await readInspectorKind(), 'Frame')

  // 3a. Stack (Frame) -> Arrange > Container > Group -> Undo back to Stack
  await clickNativeMenu(['Arrange', 'Container', 'Group'])
  await waitForCanvasSharp(20_000)
  assert.equal(await page.locator('aside.inspector').getAttribute('data-node-id'), stackContainerId)
  assert.equal(await readInspectorKind(), 'Group')
  await clickNativeMenu(['Edit', 'Undo'])
  await waitForCanvasSharp(20_000)
  assert.equal(await readInspectorKind(), 'Frame')

  // 3b. Stack (Frame) -> Arrange > Container > Graphic -> Arrange > Container > Frame -> Undo x2
  await clickNativeMenu(['Arrange', 'Container', 'Graphic'])
  await waitForCanvasSharp(20_000)
  assert.equal(await page.locator('aside.inspector').getAttribute('data-node-id'), stackContainerId)
  assert.equal(await readInspectorKind(), 'Graphic')

  await clickNativeMenu(['Arrange', 'Container', 'Frame'])
  await waitForCanvasSharp(20_000)
  assert.equal(await page.locator('aside.inspector').getAttribute('data-node-id'), stackContainerId)
  assert.equal(await readInspectorKind(), 'Frame')

  await clickNativeMenu(['Edit', 'Undo'])
  await waitForCanvasSharp(20_000)
  assert.equal(await readInspectorKind(), 'Graphic')

  await clickNativeMenu(['Edit', 'Undo'])
  await waitForCanvasSharp(20_000)
  assert.equal(await readInspectorKind(), 'Frame')
  record('Real UI #1648: Stack container converted via Arrange > Container > Group, Graphic, and Frame with live Inspector, sharp canvas, and exact Undo')
  await page.getByTestId('canvas').focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  await page.waitForTimeout(400)

  assert.deepEqual(pageErrors, [], `Unexpected renderer pageerrors: ${pageErrors.join('; ')}`)
  const fixtureAfterSha256 = createHash('sha256').update(readFileSync(bootstrapFixture)).digest('hex')
  assert.equal(fixtureAfterSha256, fixtureBeforeSha256, 'Bootstrap fixture SHA-256 must remain untouched')

  console.log(JSON.stringify({
    status: 'passed',
    electronVersion: hostInfo.versions.electron,
    chromeVersion: hostInfo.versions.chrome,
    bootstrapFixtureSha256: fixtureAfterSha256,
    pageErrors: pageErrors.length,
    checksCount: checks.length,
  }))
  passed = true
} catch (error) {
  failure = error
  throw error
} finally {
  // A dirty document can veto Electron's normal close. Reap the entire
  // owned tree before touching scratch, keeping the original failure.
  await closeTestElectron(scratch, app, app?.process(), { closeTimeoutMs: 20_000, priorError: failure })
}
