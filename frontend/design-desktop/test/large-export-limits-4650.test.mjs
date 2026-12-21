import assert from 'node:assert/strict'
import test from 'node:test'
import { configureIsolatedSession } from '../src/isolated-session.mjs'
import { exportFileByteLimit, MAX_ARCHIVE_EXPORT_FILE_BYTES, MAX_EXPORT_FILE_BYTES } from '../src/export-save.mjs'
import { desktopText } from '../src/native-locale.mjs'

test('#4650 exportFileByteLimit derives archive and ordinary asset limits from the trusted host budget', () => {
  assert.equal(exportFileByteLimit('fig', MAX_ARCHIVE_EXPORT_FILE_BYTES + 1), MAX_ARCHIVE_EXPORT_FILE_BYTES)
  assert.equal(exportFileByteLimit('sketch', MAX_ARCHIVE_EXPORT_FILE_BYTES + 1), MAX_ARCHIVE_EXPORT_FILE_BYTES)
  assert.equal(exportFileByteLimit('fig', 1024), MAX_ARCHIVE_EXPORT_FILE_BYTES)
  assert.equal(exportFileByteLimit('png', MAX_ARCHIVE_EXPORT_FILE_BYTES + 1), MAX_EXPORT_FILE_BYTES)
  assert.equal(exportFileByteLimit('svg', MAX_ARCHIVE_EXPORT_FILE_BYTES + 1), MAX_EXPORT_FILE_BYTES)
  assert.ok(MAX_ARCHIVE_EXPORT_FILE_BYTES >= 512 * 1024 * 1024)
  assert.ok(MAX_EXPORT_FILE_BYTES >= 64 * 1024 * 1024)
})

function makeIsolatedHarness({ locale = 'en', maxArchiveDownloadBytes } = {}) {
  let downloadListener = null
  const messages = []
  const fakeWindow = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      mainFrame: { url: 'design-app://app/index.html' },
      send: () => {},
    },
  }
  const isolated = {
    setPermissionRequestHandler: () => {},
    setPermissionCheckHandler: () => {},
    setDevicePermissionHandler: () => {},
    on: (name, cb) => { if (name === 'will-download') downloadListener = cb },
    webRequest: { onBeforeRequest: () => {} },
    protocol: { handle: async () => {} },
  }
  const dialog = {
    showMessageBox: async (_win, opts) => { messages.push(opts.message) },
  }
  return {
    messages,
    init: () => configureIsolatedSession({
      isolated,
      appUrl: 'design-app://app/index.html',
      csp: '',
      mimeTypes: {},
      rendererRoot: '/tmp',
      sharedFontsRoot: '/tmp',
      offlineFontPackRoot: () => '/tmp',
      isAppResource: () => false,
      resourcePath: () => '',
      getWindow: () => fakeWindow,
      getLocale: () => locale,
      desktopText,
      dialog,
      renderCheck: null,
      serveRenderCheck: null,
      serveSourceBitmap: null,
      bitmapOwner: () => null,
      recoveryDir: () => '/tmp',
      maxArchiveDownloadBytes,
      onProtocolFailure: () => {},
    }),
    trigger(filename, totalBytes) {
      let prevented = false
      let saveDialogOptions = null
      const item = {
        getFilename: () => filename,
        getInitiatorOrigin: () => 'design-app://app',
        getURL: () => 'blob:design-app://app/12345678-1234-4123-8123-123456789abc',
        getMimeType: () => 'application/zip',
        getTotalBytes: () => totalBytes,
        getReceivedBytes: () => totalBytes,
        setSaveDialogOptions: opts => { saveDialogOptions = opts },
        once: () => {},
        on: () => {},
        cancel: () => {},
      }
      downloadListener({ preventDefault: () => { prevented = true } }, item, fakeWindow.webContents)
      return { prevented, saveDialogOptions }
    },
  }
}

test('#4650 isolated-session admits 76 MiB .fig/.sketch downloads and reports exportTooLarge vs exportUnknownSize accurately', async () => {
  const harness = makeIsolatedHarness({ locale: 'en', maxArchiveDownloadBytes: 512 * 1024 * 1024 })
  await harness.init()

  // 76 MiB .fig archive must NOT be blocked by the legacy 64 MiB cap
  const okFig = harness.trigger('Figma Draw Playground.fig', 76 * 1024 * 1024)
  assert.equal(okFig.prevented, false)
  assert.equal(okFig.saveDialogOptions?.defaultPath, 'Figma Draw Playground.fig')
  assert.equal(harness.messages.length, 0)

  // Unknown / zero size reports exportUnknownSize (not exportTooLarge)
  const unknownSize = harness.trigger('design.fig', 0)
  assert.equal(unknownSize.prevented, true)
  assert.equal(harness.messages.at(-1), desktopText.en.exportUnknownSize)

  // Oversize .fig (> 512 MiB) reports exportTooLargeForLimit(512), NOT exportUnknownSize
  const tooBigFig = harness.trigger('huge.fig', 513 * 1024 * 1024)
  assert.equal(tooBigFig.prevented, true)
  assert.equal(harness.messages.at(-1), desktopText.en.exportTooLargeForLimit(512))
  assert.notEqual(harness.messages.at(-1), desktopText.en.exportUnknownSize)

  // Oversize .png (> 64 MiB) reports exportTooLargeForLimit(64)
  const tooBigPng = harness.trigger('huge.png', 65 * 1024 * 1024)
  assert.equal(tooBigPng.prevented, true)
  assert.equal(harness.messages.at(-1), desktopText.en.exportTooLargeForLimit(64))
})
