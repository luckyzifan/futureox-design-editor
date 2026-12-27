import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { constants } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { closeTestElectron, createTestScratch, preserveAcceptanceError } from '../../../../scripts/lib/test-scratch.mjs'
import { assertNativeZoomFrame, waitForNativeZoomFrame } from '../../scripts/lib/high-zoom-contract.mjs'

export function reviewEnvironment(budgetMiB = 1024, env = process.env) {
  const clean = Object.fromEntries(Object.entries(env).filter(([name]) =>
    !/^(CORE_|VITE_DESIGN_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$|LD_PRELOAD$|DYLD_|FUTUREOX_ACCEPTANCE_PROFILE$)/.test(name)))
  return { ...clean, CORE_GPU_WORKING_BUDGET_MIB: String(budgetMiB), CORE_RENDER_DIAGNOSTICS: '0' }
}

export async function openBuild(root) {
  const desktop = path.join(root, 'frontend/design-desktop')
  const { assertCurrentDesktopBuild } = await import(pathToFileURL(path.join(desktop, 'scripts/build-inputs.mjs')))
  const manifest = await assertCurrentDesktopBuild(desktop)
  const requireDesktop = createRequire(path.join(desktop, 'package.json'))
  const requireClient = createRequire(path.join(root, 'frontend/design-client/package.json'))
  return {
    root,
    desktop,
    manifest,
    electron: requireDesktop('electron'),
    electronVersion: requireDesktop('electron/package.json').version,
    playwright: requireClient('@playwright/test'),
  }
}

export async function finishReviewWindow(lifecycle, close, priorError) {
  lifecycle.assertions = priorError ? 'FAILED' : 'PASSED'
  lifecycle.cleanup = 'RUNNING'
  try {
    await close()
    lifecycle.cleanup = 'PASSED'
  } catch (error) {
    lifecycle.cleanup = error?.message === 'Owned Electron close timed out' ? 'ELECTRON_CLOSE_TIMEOUT' : 'ELECTRON_CLEANUP_FAILED'
    throw preserveAcceptanceError(priorError, new Error(lifecycle.cleanup, { cause: error }))
  }
  if (priorError) throw priorError
  if (lifecycle.renderer === 'CRASH_DURING_CLEANUP') throw new Error('RENDERER_CRASH_DURING_CLEANUP')
}

export async function withReviewWindow(build, { timeoutMs, budgetMiB = 1024, closeUnsavedDraft = false, offscreen = false, cpuOnly = false }, run, lifecycle = {}) {
  const scratch = await createTestScratch('desktop-review-')
  const { _electron, expect } = build.playwright
  const profile = path.join(scratch.root, 'profile')
  let app, child, priorError, reviewPage
  lifecycle.renderer = 'NOT_STARTED'
  let timer
  let rejectInterrupted
  const interrupted = new Promise((_, reject) => { rejectInterrupted = reject })
  void interrupted.catch(() => {})
  let interruptedBeforeReady = false
  const interrupt = () => {
    interruptedBeforeReady = true
    rejectInterrupted(new Error('REVIEW_INTERRUPTED'))
  }
  // Wait for an owned app handle before racing its page work against the deadline.
  const started = performance.now()
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  try {
    await mkdir(profile, { mode: 0o700 })
    app = await _electron.launch({
      executablePath: build.electron,
      cwd: build.desktop,
      args: [build.desktop, ...(cpuOnly ? ['--core-cpu-only'] : []), '--desktop-acceptance-profile=' + profile],
      env: scratch.environment(reviewEnvironment(budgetMiB)),
      chromiumSandbox: true,
      timeout: Math.min(timeoutMs, 20_000),
    })
    child = app.process()
    if (interruptedBeforeReady) throw new Error('REVIEW_INTERRUPTED')
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('CASE_DEADLINE_EXCEEDED')), Math.max(1, timeoutMs - (performance.now() - started)))
    })
    const execute = async () => {
      const page = await app.firstWindow({ timeout: 12_000 })
      reviewPage = page
      lifecycle.renderer = 'NO_EXIT_OBSERVED'
      page.once('crash', () => {
        if (lifecycle.cleanup) {
          if (lifecycle.renderer === 'NO_EXIT_OBSERVED') lifecycle.renderer = 'CRASH_DURING_CLEANUP'
        } else {
          lifecycle.renderer = 'CRASH_DURING_ASSERTIONS'
          rejectInterrupted(new Error('RENDERER_CRASHED'))
        }
      })
      page.once('close', () => {
        if (!lifecycle.cleanup && lifecycle.renderer === 'NO_EXIT_OBSERVED') {
          lifecycle.renderer = 'CLOSED_DURING_ASSERTIONS'
          rejectInterrupted(new Error('RENDERER_CLOSED'))
        }
      })
      const errors = []
      const localResourceFailures = []
      page.on('pageerror', () => { if (errors.length < 8) errors.push('PAGE_ERROR') })
      page.on('response', response => {
        if (response.url().startsWith('design-app://') && response.status() >= 400 && localResourceFailures.length < 8) {
          localResourceFailures.push(response.status())
        }
      })
      page.setDefaultTimeout(8_000)
      const size = async (width = 1440, height = 940) => app.evaluate(({ BrowserWindow, screen }, dimensions) => {
        const window = BrowserWindow.getAllWindows()[0]
        const area = screen.getPrimaryDisplay().workArea
        if (dimensions.offscreen) {
          // Keep real mouse input out of the temporary Windows acceptance profile.
          window.setIgnoreMouseEvents(true)
          window.setPosition(Math.min(...screen.getAllDisplays().map(d => d.bounds.x)) - dimensions.width - 256, area.y)
          window.setContentSize(dimensions.width, dimensions.height)
        } else window.setBounds({ x: area.x + 12, y: area.y + 22, width: dimensions.width, height: dimensions.height })
        window.showInactive()
        window.webContents.setBackgroundThrottling(false)
        return { visible: window.isVisible(), content: window.getContentSize() }
      }, { width, height, offscreen })
      const window = await size()
      assert.ok(window.visible, 'DESKTOP_WINDOW_NOT_VISIBLE')
      if (!offscreen) await page.bringToFront()
      const homeAlert = page.locator('.local-home [role="alert"], .local-home-error')
      await expect.poll(async () => {
        if (await homeAlert.count() > 0) return 'HOME_STARTUP_ALERT'
        return await page.getByTestId('home-new-design').isEnabled().catch(() => false) ? 'READY' : 'PENDING'
      }, { timeout: 12_000 }).toBe('READY')
      assert.equal(await homeAlert.count(), 0, 'HOME_STARTUP_ERROR')
      assert.equal(localResourceFailures.length, 0, 'LOCAL_RESOURCE_HTTP_ERROR')
      const staged = async (source, name) => {
        const local = path.join(scratch.root, name)
        await copyFile(source, local, constants.COPYFILE_FICLONE)
        return local
      }
      const result = await run({ page, app, expect, size, window, staged, scratch })
      assert.equal(localResourceFailures.length, 0, 'LOCAL_RESOURCE_HTTP_ERROR')
      assert.equal(errors.length, 0, 'ELECTRON_PAGE_ERROR')
      if (cpuOnly) {
        assert.equal(await page.evaluate(() => window.coreDesktop?.renderPolicy?.cpuOnly), true, 'CPU_POLICY_REQUIRED')
        return { ...result, host: { window: window.content, cpuOnly: true } }
      }
      const adapter = await page.evaluate(async () => {
        const device = await navigator.gpu?.requestAdapter()
        return device && { fallback: device.info.isFallbackAdapter ?? device.isFallbackAdapter, vendor: device.info.vendor }
      })
      assert.ok(adapter && adapter.fallback === false && !/swiftshader|software/i.test(adapter.vendor), 'HARDWARE_WEBGPU_REQUIRED')
      return { ...result, host: { window: window.content, gpuBudgetMiB: budgetMiB, gpuVendor: adapter.vendor.slice(0, 80) } }
    }
    return await Promise.race([execute(), deadline, interrupted])
  } catch (error) {
    priorError = error instanceof Error ? error : new Error('REVIEW_FAILED')
  } finally {
    clearTimeout(timer)
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    // Use the shared graceful close deadline. The host still owns its save
    // handshake and the helper still reaps the process tree on timeout.
    await finishReviewWindow(lifecycle, async () => {
      // The large-file cases first create a new document in their temporary
      // profile. Only its own unsaved-changes dialog can receive this response.
      const discard = closeUnsavedDraft && reviewPage && !reviewPage.isClosed()
        ? reviewPage.locator('[data-desktop-dialog] [aria-labelledby="desktop-unsaved-title"]')
          .getByRole('button', { name: /^(不保存|Don[’']t save)$/i })
        : undefined
      const closing = closeTestElectron(scratch, app, child)
      const answer = discard?.click({ timeout: 15_000 }).catch(error => {
        if (!reviewPage.isClosed() && !priorError) throw error
      })
      const [closed, answered] = await Promise.allSettled([closing, answer])
      if (closed.status === 'rejected') throw closed.reason
      if (answered.status === 'rejected') throw answered.reason
    }, priorError)
  }
}

export async function importLocal(window, source, filename, mode = 'Figma') {
  const { page, expect } = window
  const local = await window.staged(source, filename)
  await page.locator('.local-home').getByRole('button', { name: mode, exact: true }).click()
  const start = performance.now()
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(local)
  const canvas = page.getByTestId('canvas').first()
  const error = page.locator('.local-home-error')
  await expect(canvas.or(error).first()).toBeVisible({ timeout: 30_000 })
  assert.ok(!await error.isVisible(), 'LOCAL_IMPORT_REJECTED')
  return { canvas, start }
}

export async function exactFrame(page, { zoom, afterRevision, timeoutMs = 25_000 } = {}) {
  const { current, inPageMs } = await waitForNativeZoomFrame(page, { zoom, afterRevision, timeoutMs })
  try { assertNativeZoomFrame(current, { zoom, afterRevision }) }
  catch {
    const rejected = current.status.some(text => /Error|超限|超过|失败/.test(text))
    throw Error(rejected ? 'NATIVE_RENDER_REJECTED' : 'NATIVE_FRAME_NOT_READY')
  }
  return { current, inPageMs }
}

export async function samplePixels(canvas, selector = '.kernel-compositor', contentOnly = false, expected) {
  return canvas.evaluate(async (element, { selector, contentOnly, expected }) => {
    const target = [...element.querySelectorAll(`canvas${selector}`)]
      .find(c => c.width && c.height && c.checkVisibility())
    if (!target) throw Error('COMPOSITOR_BITMAP_UNAVAILABLE')
    // Exact-frame admission and GPU readback are separate asynchronous calls.
    // Bind both sides of the copy to the admitted revision and camera. Held
    // gestures deliberately sample uncommitted content and pass no expectation.
    const checkOwner = () => {
      const surface = target.closest('.kernel-presentation')
      const p = surface?.dataset
      const tiles = surface?.querySelector('.kernel-tiles')?.dataset
      if (!target.isConnected || !target.checkVisibility() || p?.presentationReady !== 'true' ||
          p.presentationBackend !== 'gpu' || p.previewActive !== 'false' ||
          p.displayedDocument !== expected.document || p.requestedDocument !== expected.document ||
          p.displayedEpoch !== expected.epoch || p.requestedEpoch !== expected.epoch ||
          Number(p.pixelRatio) !== expected.dpr || target.ownerDocument.defaultView.devicePixelRatio !== expected.dpr ||
          ['X', 'Y', 'Zoom'].some((axis, i) => Number(p['camera' + axis]) !== expected.camera[i] ||
            Number(p['requestedCamera' + axis]) !== expected.camera[i]) ||
          tiles?.detailReady !== 'true' || tiles.previewActive !== 'false' ||
          tiles.revision !== expected.revision || tiles.requestedRevision !== expected.revision)
        throw Error('CONTENT_FRAME_CHANGED')
    }
    let bitmap, frame
    if (contentOnly) {
      const host = target.parentElement
      let owner = host[Object.keys(host).find(key => key.startsWith('__reactFiber$'))]
      while (owner && !owner.memoizedProps?.client?.captureContentBitmap) owner = owner.return
      if (!owner) throw Error('CONTENT_COMPOSITOR_UNAVAILABLE')
      if (expected) checkOwner()
      const capture = await owner.memoizedProps.client.captureContentBitmap()
      bitmap = capture.bitmap
      frame = capture.frame
    }
    try {
      if (expected) {
        checkOwner()
        if (!frame?.presentationId || frame.preview || frame.previewGaps?.length || frame.zoomUnderlay || frame.interaction ||
            bitmap.width !== target.width || bitmap.height !== target.height ||
            frame.dpr !== expected.dpr || frame.view?.x !== expected.camera[0] || frame.view.y !== expected.camera[1] ||
            frame.view.zoom !== expected.camera[2] || !(Math.abs(bitmap.width - frame.width * frame.dpr) < 1.001) ||
            !(Math.abs(bitmap.height - frame.height * frame.dpr) < 1.001)) throw Error('CONTENT_FRAME_MISMATCH')
      }
      const source = bitmap ?? target
      const copy = new OffscreenCanvas(source.width, source.height)
      const context = copy.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })
      context.drawImage(source, 0, 0)
      const bytes = context.getImageData(0, 0, copy.width, copy.height).data
      let painted = false
      for (let i = 4; i < bytes.length; i += 4) {
        if (bytes[i + 3] && (bytes[i] !== bytes[0] || bytes[i + 1] !== bytes[1] || bytes[i + 2] !== bytes[2] || bytes[i + 3] !== bytes[3])) {
          painted = true
          break
        }
      }
      if (!painted) throw Error('COMPOSITOR_CONTENT_EMPTY')
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
        .map(value => value.toString(16).padStart(2, '0')).join('')
      return { hash, width: copy.width, height: copy.height, dpr: devicePixelRatio }
    } finally {
      bitmap?.close()
    }
  }, { selector, contentOnly, expected })
}

export async function certifiedPixels(canvas, page, zoom) {
  const { current } = await exactFrame(page, { zoom })
  const frame = current.presentation.find(p => p.presentationReady === 'true' && p.presentationBackend === 'gpu' &&
    p.previewActive === 'false' && (zoom === undefined || Number(p.cameraZoom) === zoom))
  if (!frame) throw Error('CONTENT_FRAME_UNAVAILABLE')
  const camera = [frame.cameraX, frame.cameraY, frame.cameraZoom].map(Number)
  const tile = current.tiles.find(t => t.detailReady === 'true' && t.previewActive === 'false' &&
    t.renderer === 'webgpu' && t.revision === t.requestedRevision && Number(t.requestedCameraZoom) === camera[2])
  if (!tile) throw Error('CONTENT_REVISION_UNAVAILABLE')
  const expected = { camera, dpr: current.dpr, document: frame.displayedDocument, epoch: frame.displayedEpoch, revision: tile.revision }
  return { ...await samplePixels(canvas, '.kernel-compositor', true, expected), camera }
}
