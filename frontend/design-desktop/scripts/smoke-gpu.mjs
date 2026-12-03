// Real Electron hardware-GPU smoke check against freshly built desktop dist/.
// Verifies unmodified main/preload/renderer/WASM/sidecar/WebGPU and cleans all disposable state.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const core = path.resolve(desktop, '../..')
const manifest = await assertCurrentDesktopBuild(desktop)
const requireClient = createRequire(path.join(core, 'frontend/design-client/package.json'))
const { _electron, expect } = requireClient('@playwright/test')
const electron = createRequire(path.join(desktop, 'package.json'))('electron')

const scratch = await createTestScratch('desktop-gpu-smoke-')
let app
let child
const pageErrors = []
try {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(key),
    ),
  )
  app = await _electron.launch({
    executablePath: electron,
    args: [desktop, '--desktop-isolated-profile'],
    cwd: desktop,
    env: scratch.environment({ ...env, ELECTRON_ENABLE_SECURITY_WARNINGS: 'true' }),
    chromiumSandbox: true,
    timeout: 45_000,
  })
  child = app.process()
  const page = await app.firstWindow({ timeout: 30_000 })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  const host = await app.evaluate(({ app, BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().startsWith('design-app:'),
    )
    if (!win) throw new Error('Missing design-app:// BrowserWindow')
    win.setContentSize(1280, 820)
    win.setIgnoreMouseEvents(true)
    win.showInactive()
    win.webContents.setBackgroundThrottling(false)
    const prefs = win.webContents.getLastWebPreferences()
    return {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      userData: app.getPath('userData'),
      sandbox: prefs.sandbox,
      contextIsolation: prefs.contextIsolation,
      webSecurity: prefs.webSecurity,
      nodeIntegration: prefs.nodeIntegration,
    }
  })
  assert.equal(host.sandbox, true)
  assert.equal(host.contextIsolation, true)
  assert.equal(host.webSecurity, true)
  assert.equal(host.nodeIntegration, false)

  await page.locator('.app-shell[data-editor-ready="true"]').waitFor({ timeout: 45_000 })
  await page.getByTestId('home-new-design').click({ timeout: 30_000 })
  await expect(page.locator('.local-home')).toHaveCount(0, { timeout: 30_000 })
  await expect(page.locator('.kernel-presentation')).toHaveAttribute(
    'data-presentation-ready',
    'true',
    { timeout: 30_000 },
  )
  await expect(page.locator('.kernel-tiles').first()).toHaveAttribute(
    'data-detail-ready',
    'true',
    { timeout: 30_000 },
  )

  const canvas = page.getByTestId('canvas')
  const bounds = await canvas.boundingBox()
  assert.ok(bounds && bounds.width > 200 && bounds.height > 200)
  await canvas.focus()
  await page.keyboard.press('r')
  await page.mouse.move(bounds.x + 140, bounds.y + 140)
  await page.mouse.down()
  await page.mouse.move(bounds.x + 260, bounds.y + 220, { steps: 6 })
  await page.mouse.up()
  await expect(page.locator('.save-status')).toHaveText(
    /已自动保存到工作副本|Autosaved to working copy|已保存到本机|Saved locally/,
    {
      timeout: 20_000,
    },
  )
  await expect(page.locator('.kernel-tiles').first()).toHaveAttribute(
    'data-detail-ready',
    'true',
    { timeout: 30_000 },
  )

  const state = await page.evaluate(async () => {
    const list = await window.coreDesktop.workspace.list()
    const presentation = document.querySelector('.kernel-presentation')
    const tile = document.querySelector('.kernel-tiles')
    return {
      bridgeVersion: window.coreDesktop?.version,
      cpuOnly: Boolean(window.coreDesktop?.renderPolicy?.cpuOnly),
      presentationBackend: presentation?.getAttribute('data-presentation-backend'),
      renderer: tile?.getAttribute('data-renderer'),
      detailReady: tile?.getAttribute('data-detail-ready'),
      workspaceStatus: list.status,
      documentCount: list.status === 'ok' ? list.documents.filter((d) => !d.deleted).length : 0,
    }
  })
  assert.equal(state.bridgeVersion, 1)
  assert.equal(state.cpuOnly, false)
  assert.equal(state.detailReady, 'true')
  assert.equal(state.workspaceStatus, 'ok')
  assert.ok(state.documentCount >= 1)
  assert.deepEqual(pageErrors, [])

  console.log(
    `DESKTOP_GPU_SMOKE ${JSON.stringify({
      status: 'passed',
      profile: manifest.profile,
      electron: host.electron,
      presentationBackend: state.presentationBackend,
      renderer: state.renderer,
      documents: state.documentCount,
    })}`,
  )
} finally {
  await closeTestElectron(scratch, app, child)
}
