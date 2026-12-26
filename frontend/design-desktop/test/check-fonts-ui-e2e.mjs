// Real Electron BrowserWindow end-to-end verification for expanded built-in fonts,
// unified Figma & Sketch searchable font picker + style select, lazy font preview
// loading, unused bundled font pruning, Undo/Redo font reactivation, immutable
// design-app:// font caching, and native .fig / .sketch export + re-import parity.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'
import { assertNativeZoomFrame, waitForNativeZoomFrame } from '../scripts/lib/high-zoom-contract.mjs'

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(desktopDir, '../..')

await assertCurrentDesktopBuild(desktopDir)

const requireClient = createRequire(path.join(repoRoot, 'frontend/design-client/package.json'))
const requireDesktop = createRequire(path.join(desktopDir, 'package.json'))
const { _electron: electron, expect } = requireClient('@playwright/test')
const { unzipSync, inflateSync, strFromU8 } = requireClient('fflate')
const { decodeBinarySchema, compileSchema } = requireClient('kiwi-schema')
const electronBinary = requireDesktop('electron')

async function armFontSave(app, ext, destinationPath) {
  assert.equal(path.extname(destinationPath), ext)
  await app.evaluate(({ dialog }, filePath) => {
    const original = dialog.showSaveDialog
    dialog.showSaveDialog = async () => {
      dialog.showSaveDialog = original
      return { canceled: false, filePath }
    }
  }, destinationPath)
}

function decodeFigTextNodes(figBytes) {
  const entries = unzipSync(new Uint8Array(figBytes))
  const canvas = Buffer.from(entries['canvas.fig'])
  const end = 16 + canvas.readUInt32LE(12)
  const schema = decodeBinarySchema(inflateSync(canvas.subarray(16, end)))
  const codec = compileSchema(schema)
  const msg = codec.decodeMessage(inflateSync(canvas.subarray(end + 4)))
  return msg.nodeChanges.filter((n) => n.type === 'TEXT')
}

function firstTextNode(doc) {
  return Object.values(doc?.nodes || {}).find((n) => n?.kind === 'text') ?? null
}

async function chooseInspectorFontStyle(page, name) {
  const trigger = page.getByTestId('figma-font-style-select')
  if (await trigger.evaluate(element => element instanceof HTMLSelectElement)) {
    await trigger.selectOption({ label: name })
    return
  }
  const label = await trigger.getAttribute('aria-label')
  await trigger.click()
  await page.getByRole('listbox', { name: label, exact: true })
    .getByRole('option', { name, exact: true }).click()
}

const scratch = await createTestScratch('fonts-ui-e2e-')
let app
let child
let failure
const pageErrors = []
const consoleErrors = []
const fontResponses = []
const failedLocalResponses = []
const checks = []

try {
  const profileDir = path.join(scratch.root, 'profile')
  const exportsDir = path.join(scratch.root, 'exports')
  await mkdir(profileDir, { recursive: true, mode: 0o700 })
  await mkdir(exportsDir, { recursive: true, mode: 0o700 })

  app = await electron.launch({
    executablePath: electronBinary,
    chromiumSandbox: true,
    cwd: desktopDir,
    args: [desktopDir, `--desktop-acceptance-profile=${profileDir}`],
    env: scratch.environment(),
    timeout: 60_000,
  })
  child = app.process()
  const page = await app.firstWindow({ timeout: 45_000 })
  page.setDefaultTimeout(15_000)
  page.on('pageerror', (err) => pageErrors.push(String(err)))
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('response', (res) => {
    const url = res.url()
    if (url.startsWith('design-app://') && res.status() >= 400) {
      failedLocalResponses.push({ url, status: res.status() })
    }
    if (url.includes('/fonts/')) {
      fontResponses.push({
        url,
        status: res.status(),
        cacheControl: res.headers()['cache-control'] || '',
      })
    }
  })

  await page.waitForURL(/^design-app:/, { timeout: 45_000, waitUntil: 'domcontentloaded' })
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('design-app:'))
    if (!win) throw new Error('Design window missing')
    win.setContentSize(1440, 920)
    win.webContents.setBackgroundThrottling(false)
  })
  await page.locator('.app-shell[data-desktop-ready="true"]').waitFor({ timeout: 45_000 })

  const readLatestDoc = () =>
    page.evaluate(async () => {
      const bridge = window.coreDesktop
      const list = await bridge.workspace.list()
      if (list.status !== 'ok' || !list.documents.length) return null
      const latest = [...list.documents].sort((a, b) => b.updatedAt - a.updatedAt)[0]
      const opened = await bridge.workspace.open({ id: latest.id })
      if (opened.status !== 'ok') return null
      return JSON.parse(opened.documentJson)
    })

  const waitSaved = async (predicate) => {
    let matched = null
    await expect.poll(async () => {
      const candidate = await readLatestDoc()
      if (candidate && predicate(candidate)) {
        matched = candidate
        return true
      }
      return false
    }, { timeout: 30_000 }).toBe(true)
    return matched
  }

  const settle = async () => {
    const { current } = await waitForNativeZoomFrame(page, { timeoutMs: 45_000 })
    assertNativeZoomFrame(current)
    expect(await page.locator('.kernel-status.error').allTextContents()).toEqual([])
    await page.waitForTimeout(150)
  }

  const captureCanvasDigest = async () => {
    const png = await page.getByTestId('canvas').screenshot({ animations: 'disabled' })
    return createHash('sha256').update(png).digest('hex')
  }

  // 1) Launch fresh document from Home in Figma mode and author a real text layer via the T tool
  await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 60_000 })
  await expect(page.locator('.local-home [role="alert"], .local-home-error')).toHaveCount(0)
  assert.deepEqual(failedLocalResponses, [], `Unexpected local HTTP errors on Home load: ${JSON.stringify(failedLocalResponses)}`)
  await page.locator('.local-home').getByRole('button', { name: 'Figma', exact: true }).click()
  await page.getByTestId('home-new-design').click()
  await expect(page.locator('.local-home')).toHaveCount(0, { timeout: 30_000 })
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', 'figma')
  await settle()

  const canvas = page.getByTestId('canvas')
  const box = await canvas.boundingBox()
  assert.ok(box && box.width > 200 && box.height > 200, 'Canvas bounding box missing')
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5)
  await page.keyboard.press('t')
  await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.4)
  await page.keyboard.type('Design Kernel AaBb 123')
  await page.keyboard.press('Escape')

  let doc = await waitSaved((d) => {
    const t = firstTextNode(d)
    return Boolean(t && t.text.includes('Design Kernel'))
  })
  const textId = firstTextNode(doc).id
  await page.locator('.layer-row').first().click()
  await expect(page.getByTestId('figma-font-picker-trigger')).toBeVisible({ timeout: 15_000 })

  // Set larger font size (42) so font visual changes are prominent on canvas
  const fontSizeInput = page.locator('input[aria-label="字号"], input[aria-label="Font size"]').first()
  if (await fontSizeInput.isVisible().catch(() => false)) {
    await fontSizeInput.fill('42')
    await fontSizeInput.press('Enter')
    await waitSaved((d) => d.nodes[textId]?.fontSize === 42)
  }
  await settle()

  // Lazy-loading proof: NO newly bundled variable TTFs fetched before opening font picker
  const eagerBundled = fontResponses.filter((r) =>
    /\/fonts\/(?:jetbrainsmono|playfairdisplay|roboto|montserrat|plusjakartasans)\//i.test(r.url),
  )
  assert.deepEqual(eagerBundled, [], `Unexpected eager bundled font fetches: ${JSON.stringify(eagerBundled)}`)
  console.log('Completed font check 1')
  checks.push('Step 1: fresh doc + real T-tool text authoring + lazy font loading verified (0 eager new TTFs)')

  const defaultDigest = await captureCanvasDigest()

  // 2) Figma mode: open searchable picker, verify Built-in tab, pick JetBrains Mono (newly bundled variable font)
  await page.getByTestId('figma-font-picker-trigger').click()
  const pickerDialog = page.getByRole('dialog', { name: '字体选择器' })
  await expect(pickerDialog).toBeVisible()
  await pickerDialog.getByRole('tab', { name: '内置', exact: true }).click()
  const searchInput = pickerDialog.getByLabel('搜索字体', { exact: true })
  await searchInput.fill('JetBrains')
  const jbOption = pickerDialog.getByRole('option', { name: /JetBrains Mono/i }).first()
  await expect(jbOption).toBeVisible()
  await jbOption.click()

  doc = await waitSaved((d) => {
    const fid = d.nodes[textId]?.textStyle?.fontId
    return Boolean(fid && fid !== 'default' && d.fonts?.[fid]?.family?.startsWith('JetBrains Mono'))
  })
  await settle()
  const jbFontId = doc.nodes[textId].textStyle.fontId
  const jbResp = fontResponses.find((r) => r.url.includes('/fonts/jetbrainsmono/') && r.status === 200)
  assert.ok(jbResp, 'Expected HTTP 200 for /fonts/jetbrainsmono/')
  const jbRegularDigest = await captureCanvasDigest()
  assert.notEqual(jbRegularDigest, defaultDigest, 'Expected canvas pixels to change after applying JetBrains Mono')
  console.log('Completed font check 2')
  checks.push('Step 2: Figma mode selected JetBrains Mono via searchable picker (HTTP 200 + visible pixel change)')

  // 3) Switch style to Bold Italic (700 italic) via FigmaFontStyleSelect
  await chooseInspectorFontStyle(page, 'Bold Italic')

  doc = await waitSaved((d) => {
    const ts = d.nodes[textId]?.textStyle
    const fam = ts?.fontId ? d.fonts?.[ts.fontId]?.family ?? '' : ''
    return ts?.weight === 700 && /JetBrains Mono.*Italic/i.test(fam)
  })
  await settle()
  const jbItalicFontId = doc.nodes[textId].textStyle.fontId
  assert.equal(doc.fonts?.[jbFontId], undefined, 'Expected regular JetBrains Mono pruned when switching to Italic face')
  const jbBoldItalicDigest = await captureCanvasDigest()
  assert.notEqual(jbBoldItalicDigest, jbRegularDigest, 'Expected canvas pixels to change for Bold Italic')
  console.log('Completed font check 3')
  checks.push('Step 3: Figma mode switched JetBrains Mono to Bold Italic (700 + Italic face + visible pixel change)')

  // 4) Switch to Playfair Display -> italic preserved + old bundled JetBrains Mono Italic pruned
  await page.getByTestId('figma-font-picker-trigger').click()
  await pickerDialog.getByRole('tab', { name: '内置', exact: true }).click()
  await pickerDialog.getByLabel('搜索字体', { exact: true }).fill('Playfair')
  const pfOption = pickerDialog.getByRole('option', { name: /Playfair Display/i }).first()
  await expect(pfOption).toBeVisible()
  await pfOption.click()

  doc = await waitSaved((d) => {
    const fid = d.nodes[textId]?.textStyle?.fontId
    return Boolean(fid && d.fonts?.[fid]?.family?.startsWith('Playfair Display'))
  })
  await settle()
  const pfFontId = doc.nodes[textId].textStyle.fontId
  assert.match(doc.fonts?.[pfFontId]?.family ?? '', /Italic/i, 'Expected Italic face preserved across family switch')
  assert.equal(doc.fonts?.[jbItalicFontId], undefined, 'Expected replaced bundled JetBrains Mono Italic font to be pruned')
  assert.ok(fontResponses.some((r) => r.url.includes('/fonts/playfairdisplay/') && r.status === 200))
  const pfDigest = await captureCanvasDigest()
  assert.notEqual(pfDigest, jbBoldItalicDigest, 'Expected canvas pixels to change for Playfair Display')
  console.log('Completed font check 4')
  checks.push('Step 4: Playfair Display preserved italic face, pruned unused JetBrains Mono, and updated canvas pixels')

  // 5) Undo restores JetBrains Mono Italic cleanly in both persisted doc and kernel renderer
  const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.getByTestId('canvas').focus()
  await page.keyboard.press(`${modKey}+z`)
  doc = await waitSaved((d) => {
    const fid = d.nodes[textId]?.textStyle?.fontId
    return Boolean(fid && d.fonts?.[fid]?.family?.startsWith('JetBrains Mono'))
  })
  await settle()
  assert.equal(doc.fonts?.[pfFontId], undefined, 'Expected Playfair Display removed on undo')
  console.log('Completed font check 5')
  checks.push('Step 5: Undo restored JetBrains Mono and re-activated kernel fonts cleanly (0 errors)')

  // 6) Sketch mode: unified searchable FigmaFontPicker + FigmaFontStyleSelect
  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', 'sketch')
  await expect(page.getByTestId('figma-font-picker-trigger')).toBeVisible()
  await expect(page.getByTestId('figma-font-style-select')).toBeVisible()

  await page.getByTestId('figma-font-picker-trigger').click()
  await pickerDialog.getByRole('tab', { name: '内置', exact: true }).click()
  await pickerDialog.getByLabel('搜索字体', { exact: true }).fill('Roboto')
  const robotoOption = pickerDialog.getByRole('option', { name: /Roboto\s+VF/i }).first()
  await expect(robotoOption).toBeVisible()
  await robotoOption.click()

  doc = await waitSaved((d) => {
    const fid = d.nodes[textId]?.textStyle?.fontId
    return Boolean(fid && d.fonts?.[fid]?.family?.startsWith('Roboto'))
  })
  await chooseInspectorFontStyle(page, 'Medium')
  doc = await waitSaved((d) => {
    const ts = d.nodes[textId]?.textStyle
    const fam = ts?.fontId ? d.fonts?.[ts.fontId]?.family ?? '' : ''
    return ts?.weight === 500 && /^Roboto\b/i.test(fam) && !/Italic/i.test(fam)
  })
  await settle()
  const robotoResp = fontResponses.find((r) => r.url.includes('/fonts/roboto/') && r.status === 200)
  assert.ok(robotoResp, 'Expected HTTP 200 for /fonts/roboto/')
  console.log('Completed font check 6')
  checks.push('Step 6: Sketch mode unified picker + style select applied Roboto Medium (500) cleanly')

  // Verify immutable cache header on versioned ?v= font preview fetch
  const versionedResp = fontResponses.find((r) => /\/fonts\/.+\.ttf\?v=[0-9a-f]{64}$/i.test(r.url))
  assert.ok(versionedResp, 'Expected at least one versioned ?v=<sha256> bundled font fetch')
  assert.match(versionedResp.cacheControl, /immutable/i, `Expected immutable Cache-Control, got: ${versionedResp.cacheControl}`)
  console.log('Completed font check 7')
  checks.push('Step 7: versioned /fonts/*.ttf?v=<sha256> served with immutable Cache-Control header')

  // 8) Native .sketch and .fig export via real File menu + structural font parity + .fig re-import
  const sketchOut = path.join(exportsDir, 'fonts-e2e.sketch')
  await armFontSave(app, '.sketch', sketchOut)
  await page.locator('button[aria-label="文件菜单"], button[aria-label="更多工作区操作"]').first().click()
  await page.getByRole('menuitem', { name: /^(导出 Sketch（兼容格式）|Export Sketch \(compatibility\))$/i }).click()
  await expect.poll(() => existsSync(sketchOut) && statSync(sketchOut).size > 1000, { timeout: 45_000 }).toBe(true)

  console.log('Saved Sketch font fixture')
  if (process.env.SKETCHTOOL) {
    const tool = process.env.SKETCHTOOL
    const version = execFileSync(tool, ['--version'], { encoding: 'utf8', timeout: 5000 })
    assert.match(version, /2026\.4\.1 \(238420\)/)
    execFileSync(tool, ['migrate', sketchOut], { timeout: 25_000 })
  }
  const sketchEntries = unzipSync(await readFile(sketchOut))
  const sketchDoc = JSON.parse(strFromU8(sketchEntries['document.json']))
  const robotoRef = (sketchDoc.fontReferences || []).find((r) => r.fontFamilyName === 'Roboto')
  assert.ok(robotoRef, `Expected Roboto fontReference in exported .sketch, got: ${JSON.stringify(sketchDoc.fontReferences)}`)

  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Figma', exact: true }).click()
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', 'figma')

  const figOut = path.join(exportsDir, 'fonts-e2e.fig')
  await armFontSave(app, '.fig', figOut)
  await page.locator('button[aria-label="文件菜单"], button[aria-label="更多工作区操作"]').first().click()
  const figFileMenu = page.locator('.file-menu')
  await expect(figFileMenu).toBeVisible()
  const figFileGroup = figFileMenu.locator('details[data-figma-menu-section="file"]')
  if (await figFileGroup.count()) {
    if ((await figFileGroup.getAttribute('open')) === null) {
      await figFileGroup.locator('summary').first().click()
      await expect(figFileGroup).toHaveAttribute('open', '')
    }
  }
  await figFileMenu.getByRole('menuitem', { name: /^(导出 Figma（原生 \.fig）|Export Figma \(native \.fig\))$/i }).click()
  const figDiffDialog = page.getByRole('dialog', { name: /^(检查 FIG 导出差异|Review FIG export changes)$/i })
  await expect.poll(async () => {
    if (await figDiffDialog.isVisible().catch(() => false)) {
      await figDiffDialog.getByRole('button', { name: /^(继续导出|Export anyway)$/i }).click()
      await expect(figDiffDialog).toBeHidden()
    }
    return existsSync(figOut) && statSync(figOut).size > 1000
  }, { timeout: 45_000 }).toBe(true)

  console.log('Saved FIG font fixture')
  const figTextNodes = decodeFigTextNodes(await readFile(figOut))
  assert.equal(figTextNodes.length, 1)
  assert.equal(figTextNodes[0].fontName.family, 'Roboto')
  assert.equal(figTextNodes[0].fontName.style, 'Medium')
  const wghtVar = (figTextNodes[0].fontVariations || []).find((v) => v.axisName === 'wght')
  assert.ok(wghtVar && Math.abs(wghtVar.value - 500) < 0.5, `Expected wght=500 in exported .fig, got: ${JSON.stringify(figTextNodes[0].fontVariations)}`)

  // Re-import exported .fig through real file input and confirm Roboto + weight 500 survives
  const beforeReimportId = doc.id
  await page.locator('input[type=file][accept*=".fd,"][accept*=".svgz"][accept*=".fig"]').setInputFiles(figOut)
  // The fixture document was exported, but it has never been saved to
  // a project file. Confirm replacement in the isolated acceptance profile.
  const confirmation = page.locator('[data-desktop-dialog] [aria-labelledby="desktop-unsaved-title"]')
  await confirmation.getByRole('button', { name: /^(不保存|Don[’']t save)$/i }).click()
  await expect(confirmation).toBeHidden()
  const reimported = await waitSaved((d) => {
    if (d.id === beforeReimportId) return false
    const t = firstTextNode(d)
    return Boolean(t && t.textStyle?.weight === 500 && d.fonts?.[t.textStyle.fontId]?.family?.startsWith('Roboto'))
  })
  await settle()
  assert.ok(reimported)
  console.log('Completed font check 8')
  checks.push('Step 8: Real .sketch (Roboto fontReference) & .fig (Roboto Medium + wght=500) export and .fig UI re-import verified')

  const failedFonts = fontResponses.filter((r) => r.status !== 200)
  assert.deepEqual(failedFonts, [], `Failed font fetches: ${JSON.stringify(failedFonts)}`)
  assert.deepEqual(failedLocalResponses, [], `Unexpected local HTTP errors: ${JSON.stringify(failedLocalResponses)}`)
  assert.deepEqual(pageErrors, [], `Unexpected pageerrors: ${pageErrors.join('; ')}`)
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`)

  console.log(
    JSON.stringify(
      {
        status: 'passed',
        checksCount: checks.length,
        checks,
        fontRequests: fontResponses.length,
        figExportBytes: statSync(figOut).size,
        sketchExportBytes: statSync(sketchOut).size,
      },
      null,
      2,
    ),
  )
} catch (error) {
  failure = error
  console.error('Font acceptance stopped', error.name, error.message?.slice(0, 240))
} finally {
  await closeTestElectron(scratch, app, child, { priorError: failure })
}
