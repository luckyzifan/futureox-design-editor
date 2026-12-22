// Shared Playwright/Electron driver helpers for packaged canvas E2E scripts.
import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { waitForWorkspaceSave } from './workspace-save.mjs'

export async function verifyPackagedHostSecurity(app, { archive, profileRoot }) {
  const host = await app.evaluate(({ app, BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(value => value.webContents.getURL().startsWith('design-app:'))
    if (!window) throw Error('Owned design window is absent')
    const p = window.webContents.getLastWebPreferences()
    return {
      packaged: app.isPackaged,
      appPath: app.getAppPath(),
      profile: app.getPath('userData'),
      argv: process.argv,
      versions: process.versions,
      preferences: {
        sandbox: p.sandbox,
        contextIsolation: p.contextIsolation,
        webSecurity: p.webSecurity,
        nodeIntegration: p.nodeIntegration,
        nodeIntegrationInWorker: p.nodeIntegrationInWorker,
        nodeIntegrationInSubFrames: p.nodeIntegrationInSubFrames,
      },
    }
  })
  const profile = await realpath(host.profile)
  const relativeProfile = path.relative(await realpath(profileRoot), profile)
  assert.ok(relativeProfile && !relativeProfile.startsWith('..') && !path.isAbsolute(relativeProfile), 'Electron did not use the owned UUID profile')
  assert.equal(host.packaged, true)
  assert.equal(await realpath(host.appPath), await realpath(archive))
  assert.ok(host.argv.includes('--desktop-gui-test'))
  assert.ok(!host.argv.some(arg => /(?:no-sandbox|disable-web-security|disable-setuid-sandbox)/.test(arg)))
  assert.deepEqual(host.preferences, {
    sandbox: true,
    contextIsolation: true,
    webSecurity: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
  })
  return { host, profile }
}

export async function installNativeInputObserver(page) {
  const observeNativeInput = () => {
    window.__nativeInputEvidence = []
    for (const type of ['keydown', 'keyup', 'pointerdown', 'pointerup', 'wheel', 'pointercancel', 'lostpointercapture']) {
      document.addEventListener(type, event => {
        const el = event.target
        window.__nativeInputEvidence.push({
          at: Date.now(),
          type,
          pointerId: event.pointerId,
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          key: event.key,
          code: event.code,
          trusted: event.isTrusted,
          buttons: event.buttons,
          x: event.clientX,
          y: event.clientY,
          shift: event.shiftKey,
          alt: event.altKey,
          meta: event.metaKey,
          ctrl: event.ctrlKey,
          target: el.tagName,
          aria: el.getAttribute?.('aria-label'),
          title: el.closest?.('button')?.getAttribute('title'),
          testid: el.closest?.('[data-testid]')?.getAttribute('data-testid'),
          canvas: document.querySelector('[data-testid="canvas"]')?.className,
        })
      }, true)
    }
  }
  await page.addInitScript(observeNativeInput)
  await page.evaluate(observeNativeInput)
}

export function createCanvasE2eDriver({ page, expect, canvas, recordInput, getDefaultName }) {
  const settle = async (timeout = 30000) => {
    await expect.poll(async () => {
      const error = await page.locator('.kernel-status.error').allTextContents()
      if (error.length) return `error: ${error.join('; ')}`
      return await page.locator('.kernel-presentation').getAttribute('data-presentation-ready')
    }, { timeout }).toBe('true')
  }
  const key = async value => {
    await recordInput('keyboard.press', { value })
    await page.keyboard.press(value)
  }
  const mouse = async (operation, pt, options) => {
    await recordInput(`mouse.${operation}`, { ...pt, ...(options || {}) })
    if (operation === 'move' || operation === 'click') await page.mouse[operation](pt.x, pt.y, options)
    else await page.mouse[operation](options)
  }
  const click = async (label, locator) => {
    await expect(locator).toBeVisible()
    await locator.scrollIntoViewIfNeeded()
    const box = await locator.boundingBox()
    assert.ok(box, `No bounds for ${label}`)
    await mouse('click', { x: box.x + box.width / 2, y: box.y + box.height / 2, target: label })
  }
  const modifier = async (value, held) => {
    await recordInput(`keyboard.${held ? 'down' : 'up'}`, { value })
    await page.keyboard[held ? 'down' : 'up'](value)
  }
  const stored = (name = getDefaultName()) => page.evaluate(async docName => {
    // Reading the test's working copy can race the real autosave lane.
    // Only BUSY is retryable here. Writes never use this helper.
    const read = async operation => {
      const deadline = performance.now() + 2000
      for (;;) {
        const result = await operation()
        if (result.status !== 'error' || result.code !== 'BUSY' || performance.now() >= deadline) return result
        await new Promise(resolve => setTimeout(resolve, 50))
      }
    }
    const list = await read(() => window.coreDesktop.workspace.list())
    if (list.status !== 'ok') throw Error(list.message || 'Workspace list failed')
    const entry = list.documents.find(document => document.name === docName)
    if (!entry) return null
    const opened = await read(() => window.coreDesktop.workspace.open({ id: entry.id }))
    if (opened.status !== 'ok') throw Error(opened.message || 'Workspace open failed')
    return { ...opened, document: JSON.parse(opened.documentJson) }
  }, name)
  const saveCount = async count => {
    await expect.poll(async () => Object.keys((await stored())?.document.nodes || {}).length, { timeout: 15000 }).toBe(count)
    await waitForWorkspaceSave(page, expect, 15000)
    await settle()
    return await stored()
  }
  const selection = async (...ids) => {
    await expect(page.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(ids.length)
    for (const id of ids) await expect(page.getByTestId(`layer-${id}`)).toHaveAttribute('aria-selected', 'true')
  }
  const point = async (x, y) => {
    const b = await canvas.boundingBox()
    assert.ok(b)
    return { x: b.x + b.width * x, y: b.y + b.height * y }
  }
  const center = async node => {
    const b = await canvas.boundingBox()
    assert.ok(b)
    const view = await page.locator('.kernel-presentation').evaluate(el => ({ x: +el.dataset.cameraX, y: +el.dataset.cameraY, zoom: +el.dataset.cameraZoom }))
    assert.ok([view.x, view.y, view.zoom].every(Number.isFinite))
    return {
      x: b.x + view.x + (node.transform[4] + node.width / 2) * view.zoom,
      y: b.y + view.y + (node.transform[5] + node.height / 2) * view.zoom,
    }
  }
  const draw = async (tool, start, end) => {
    await click('canvas focus', canvas)
    await key(tool)
    await expect(canvas).toHaveClass(new RegExp(`canvas-${tool === 'o' ? 'ellipse' : 'rectangle'}`))
    await recordInput('presentation.before-draw', { ready: await page.locator('.kernel-presentation').getAttribute('data-presentation-ready') })
    await mouse('move', start)
    await mouse('down', {})
    await mouse('move', end, { steps: 8 })
    await mouse('up', {})
  }
  return { settle, key, mouse, click, modifier, stored, saveCount, selection, point, center, draw }
}
