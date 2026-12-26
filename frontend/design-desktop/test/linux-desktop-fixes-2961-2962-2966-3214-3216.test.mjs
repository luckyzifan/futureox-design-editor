import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { configureIsolatedSession } from '../src/isolated-session.mjs'
import {
  buildSidebarPlaces,
  createLinuxDialogFacade,
  listDialogDirectory,
  resolveInitialDialogLocation,
  resolveSaveTargetFilename,
} from '../src/linux-file-dialog.mjs'
import { desktopText } from '../src/native-locale.mjs'
import { validateProductExport } from '../src/product-export.mjs'
import { resultError } from '../src/security.mjs'
import { productZip } from './product-export-fixtures.mjs'

const HTML_CSP = "default-src 'none'; style-src 'self'; img-src 'self' data: https: http:; script-src 'none'; object-src 'none'; base-uri 'none'"

function htmlBundle(body) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${HTML_CSP}"><link rel="stylesheet" href="styles.css"></head><body><main class="design-scene">${body}</main></body></html>`
}

test('#3216: validateProductExport accepts fixed design-vector inline SVG markup and rejects unsafe SVG payloads', () => {
  // Real semantic HTML export vector markup from #3216 (blue eye vector #1CE0EB)
  const validVectorHtml = htmlBundle(
    '<div class="design-node"><svg class="design-vector" viewBox="0 0 180 130" width="180" height="130" preserveAspectRatio="none" aria-hidden="true" focusable="false"><defs><linearGradient id="n1-fill-0" x1="0" y1="0" x2="1" y2="0" color-interpolation="sRGB"><stop offset="0" stop-color="color(srgb 0 0.5058823823928833 1 / 1)"/></linearGradient><clipPath id="n1-silhouette" clipPathUnits="userSpaceOnUse"><path d="M0 0 L180 0 L180 130 L0 130 L0 0 Z" clip-rule="evenodd"/></clipPath></defs><path d="M0 0 L180 0 L180 130 L0 130 L0 0 Z " fill-rule="evenodd" fill="color(srgb 0 0.5058823823928833 1 / 1)"/></svg></div>',
  )
  const okZip = productZip({ html: validVectorHtml })
  assert.deepEqual(validateProductExport('html-zip', okZip), okZip)

  // Unsafe SVG variants must still fail closed with reason === 'bundle'
  const unsafeCases = [
    htmlBundle('<svg viewBox="0 0 10 10"><path d="M0 0"/></svg>'), // missing class="design-vector"
    htmlBundle('<svg class="design-vector" onload="alert(1)"><path d="M0 0"/></svg>'),
    htmlBundle('<svg class="design-vector"><script>alert(1)</script></svg>'),
    htmlBundle('<svg class="design-vector"><foreignObject><div>x</div></foreignObject></svg>'),
    htmlBundle('<svg class="design-vector"><use href="https://evil.test/x.svg#a"/></svg>'),
    htmlBundle('<svg class="design-vector"><image href="javascript:alert(1)"/></svg>'),
    htmlBundle('<svg class="design-vector"><image href="data:image/svg+xml,<svg/>"/></svg>'),
    htmlBundle('<svg class="design-vector"><svg class="design-vector"></svg></svg>'),
    htmlBundle('<svg class="design-vector"><path d="M0 0"/>'), // unclosed
  ]
  for (const html of unsafeCases) {
    assert.throws(
      () => validateProductExport('html-zip', productZip({ html })),
      error => error?.code === 'PRODUCT_EXPORT_REJECTED' && error?.reason === 'bundle',
      html,
    )
  }
})

test('#3214: resultError localizes INVALID_PATH and file error messages in zh-CN and en without leaking paths', () => {
  const zhInvalid = resultError({ code: 'INVALID_PATH', message: '/workspace/secret.fig' }, 'zh-CN')
  assert.equal(zhInvalid.status, 'error')
  assert.equal(zhInvalid.code, 'INVALID_PATH')
  assert.match(zhInvalid.message, /所选文件路径无效|无法打开/)
  assert.equal(zhInvalid.message.includes('The selected file path'), false)
  assert.equal(zhInvalid.message.includes('/workspace'), false)

  const enInvalid = resultError({ code: 'INVALID_PATH' }, 'en')
  assert.equal(enInvalid.message, 'The selected file path is invalid or cannot be opened. The current canvas has been preserved.')

  const zhNotFound = resultError({ code: 'NOT_FOUND' }, 'zh-CN')
  assert.match(zhNotFound.message, /找不到/)
  const zhEacces = resultError({ code: 'EACCES' }, 'zh-CN')
  assert.match(zhEacces.message, /权限/)
  const zhImgLarge = resultError({ code: 'IMAGE_TOO_LARGE' }, 'zh-CN')
  assert.match(zhImgLarge.message, /8 MB/)
})

test('#2961 & #2966: Linux app-owned file dialog replaces native GTK open/save dialogs with frameless localized modal window', async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-linux-dialog-')))
  try {
    const sub = path.join(scratch, 'fixtures')
    await mkdir(sub, { recursive: true })
    const figFile = path.join(sub, '01有料素材.fig')
    await writeFile(figFile, 'fig-bytes')
    await writeFile(path.join(sub, 'existing.fd'), 'existing-fd')

    let nativeOpenCalls = 0
    let nativeSaveCalls = 0
    const rawDialog = {
      async showOpenDialog() { nativeOpenCalls++; return { canceled: true, filePaths: [] } },
      async showSaveDialog() { nativeSaveCalls++; return { canceled: true } },
      async showMessageBox() { return { response: 0 } },
    }
    const ipcHandlers = new Map()
    const ipcMain = {
      handle(channel, fn) { ipcHandlers.set(channel, fn) },
    }
    let protocolHandler = null
    const isolatedPartition = {
      setPermissionCheckHandler() {},
      setPermissionRequestHandler() {},
      on() {},
      webRequest: { onBeforeRequest() {} },
      protocol: { handle(_scheme, fn) { protocolHandler = fn } },
    }
    const session = { fromPartition: () => isolatedPartition }
    const createdWindows = []
    class FakeBrowserWindow extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.destroyed = false
        this.menuBarVisible = true
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: { url: '' },
          setWindowOpenHandler() {},
          setIgnoreMenuShortcuts() {},
        })
        createdWindows.push(this)
      }
      isDestroyed() { return this.destroyed }
      setMenuBarVisibility(v) { this.menuBarVisible = v }
      show() {}
      destroy() { this.destroyed = true }
      async loadURL(url) { this.webContents.mainFrame.url = url }
    }

    const facade = createLinuxDialogFacade({
      dialog: rawDialog,
      BrowserWindow: FakeBrowserWindow,
      session,
      ipcMain,
      nativeTheme: { shouldUseDarkColors: false },
      getLocale: () => 'zh-CN',
      getHomeDir: () => scratch,
      platform: 'linux',
      forceAppDialog: true,
    })

    // 1. Open dialog flow (#2966)
    const openPromise = facade.showOpenDialog({ isDestroyed: () => false }, {
      title: '打开设计文件',
      properties: ['openFile'],
      filters: [{ name: '设计文件', extensions: ['fig', 'fd'] }],
    })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(nativeOpenCalls, 0)
    assert.equal(createdWindows.length, 1)
    const openWin = createdWindows[0]
    assert.equal(openWin.options.frame, false)
    assert.equal(openWin.options.autoHideMenuBar, true)
    assert.equal(openWin.menuBarVisible, false)
    assert.equal(openWin.options.webPreferences.sandbox, true)
    assert.equal(openWin.options.webPreferences.contextIsolation, true)
    assert.equal(openWin.options.webPreferences.nodeIntegration, false)
    assert.equal(openWin.options.webPreferences.v8CacheOptions, 'bypassHeatCheck')

    // Verify served CSP has no unsafe-inline
    const htmlResp = await protocolHandler({ method: 'GET', url: openWin.webContents.mainFrame.url })
    assert.equal(htmlResp.status, 200)
    assert.match(htmlResp.headers.get('Content-Security-Policy') || '', /script-src 'self'/)
    assert.equal((htmlResp.headers.get('Content-Security-Policy') || '').includes('unsafe-inline'), false)

    const scriptUrl = new URL('linux-file-dialog.js', openWin.webContents.mainFrame.url).href
    const script = await protocolHandler({ method: 'GET', url: scriptUrl })
    assert.equal(script.status, 200)
    const { Script } = await import('node:vm')
    new Script(await script.text())
    const senderEvent = { sender: openWin.webContents, senderFrame: openWin.webContents.mainFrame }
    // Forged sender fails closed
    assert.throws(() => ipcHandlers.get('design-linux-dialog:init')({ sender: {}, senderFrame: {} }), /Unauthorized/)

    const init = await ipcHandlers.get('design-linux-dialog:init')(senderEvent)
    assert.equal(init.locale, 'zh-CN')
    assert.equal(init.title, '打开设计文件')
    assert.equal(init.text.cancel, '取消')
    assert.equal(init.text.open, '打开')

    const listed = await ipcHandlers.get('design-linux-dialog:list')(senderEvent, sub)
    assert.equal(listed.ok, true)
    assert.ok(listed.entries.some(e => e.name === '01有料素材.fig'))

    for (const paths of [[figFile, figFile], [sub], [path.join(sub, 'missing.fig')]]) {
      assert.equal((await ipcHandlers.get('design-linux-dialog:confirm')(senderEvent, { paths })).ok, false)
    }
    await ipcHandlers.get('design-linux-dialog:confirm')(senderEvent, { mode: 'open', paths: [figFile] })
    const openResult = await openPromise
    assert.deepEqual(openResult, { canceled: false, filePaths: [figFile] })
    assert.equal(openWin.destroyed, true)

    // 2. Save dialog flow with extension auto-append & overwrite prompt (#2961)
    const savePromise = facade.showSaveDialog({ isDestroyed: () => false }, {
      title: '导出设计',
      defaultPath: 'export.fd',
      filters: [{ name: '设计文件', extensions: ['fd'] }],
    })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(nativeSaveCalls, 0)
    assert.equal(createdWindows.length, 2)
    const saveWin = createdWindows[1]
    const saveEvent = { sender: saveWin.webContents, senderFrame: saveWin.webContents.mainFrame }

    for (const extensions of [['../escape'], ['exe'], ['*'], [], ['fd', 'exe']]) {
      assert.equal((await ipcHandlers.get('design-linux-dialog:confirm')(saveEvent,
        { dir: sub, filename: 'existing', extensions })).ok, false)
    }
    assert.equal(resolveSaveTargetFilename('design', ['../escape']), null)
    const overwriteCheck = await ipcHandlers.get('design-linux-dialog:confirm')(saveEvent, {
      mode: 'save',
      dir: sub,
      filename: 'existing',
      extensions: ['fd'],
      forceOverwrite: false,
    })
    assert.equal(overwriteCheck.needsOverwrite, true)
    assert.equal(overwriteCheck.displayName, 'existing.fd')
    const wrongTarget = await ipcHandlers.get('design-linux-dialog:confirm')(saveEvent, {
      mode: 'save', dir: sub, filename: 'other', extensions: ['fd'], forceOverwrite: true,
    })
    assert.equal(wrongTarget.ok, false)
    const replay = await ipcHandlers.get('design-linux-dialog:confirm')(saveEvent, {
      mode: 'save', dir: sub, filename: 'existing', extensions: ['fd'], forceOverwrite: true,
    })
    assert.equal(replay.needsOverwrite, true)

    await ipcHandlers.get('design-linux-dialog:confirm')(saveEvent, {
      mode: 'save',
      dir: sub,
      filename: 'new-export',
      extensions: ['fd'],
      forceOverwrite: false,
    })
    const saveResult = await savePromise
    assert.deepEqual(saveResult, { canceled: false, filePath: path.join(sub, 'new-export.fd') })

    // 3. Helper functions
    assert.equal(resolveSaveTargetFilename('hero', ['fig']), 'hero.fig')
    assert.equal(resolveSaveTargetFilename('hero.fig', ['fig']), 'hero.fig')
    assert.equal(resolveSaveTargetFilename('../escape', ['fig']), null)
    const loc = resolveInitialDialogLocation({ mode: 'save', defaultPath: 'poster.sketch', homeDir: scratch })
    assert.equal(loc.initialDir, scratch)
    assert.equal(loc.defaultFilename, 'poster.sketch')
    const places = buildSidebarPlaces({ homeDir: scratch, locale: 'zh-CN' })
    assert.ok(places.some(p => p.label === '主目录' && p.path === scratch))
    const dirRes = await listDialogDirectory(sub)
    assert.equal(dirRes.ok, true)

    // 4. macOS and Windows also use the app-owned dialog instead of OS-native panels
    for (const platform of ['darwin', 'win32']) {
      const appFacade = createLinuxDialogFacade({
        dialog: rawDialog,
        BrowserWindow: FakeBrowserWindow,
        session,
        ipcMain,
        platform,
        forceAppDialog: true,
      })
      const before = createdWindows.length
      const pending = appFacade.showOpenDialog({ isDestroyed: () => false })
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(nativeOpenCalls, 0, `${platform} must not open the native dialog`)
      assert.equal(createdWindows.length, before + 1, `${platform} should create an app-owned dialog window`)
      assert.equal(createdWindows.at(-1).options.frame, false)
      createdWindows.at(-1).emit('closed')
      assert.deepEqual(await pending, { canceled: true, filePaths: [] })
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})

test('#2961: isolated-session Blob downloads (.fig/.sketch) route through app-owned Linux save dialog without GTK fallback', async () => {
  const scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-linux-dl-')))
  try {
    const recovery = path.join(scratch, 'recovery')
    const outputDir = path.join(scratch, 'out')
    await mkdir(recovery, { recursive: true })
    await mkdir(outputDir, { recursive: true })
    const targetPath = path.join(outputDir, 'exported.fig')

    const isolated = Object.assign(new EventEmitter(), {
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      setDevicePermissionHandler() {},
      webRequest: { onBeforeRequest() {} },
      protocol: { async handle() {} },
    })
    const sent = []
    const fakeWindow = {
      isDestroyed: () => false,
      webContents: {
        mainFrame: { url: 'design-app://app/' },
        isDestroyed: () => false,
        send(ch, payload) { sent.push([ch, payload]) },
      },
    }
    let saveDialogCalls = 0
    const fakeDialog = {
      isAppDialogActive: () => true,
      async showSaveDialog(_win, opts) {
        saveDialogCalls++
        assert.equal(opts.defaultPath, 'design.fig')
        return { canceled: false, filePath: targetPath }
      },
      async showMessageBox() { return { response: 0 } },
    }
    await configureIsolatedSession({
      isolated,
      appUrl: 'design-app://app/',
      csp: '',
      mimeTypes: {},
      rendererRoot: scratch,
      sharedFontsRoot: scratch,
      offlineFontPackRoot: scratch,
      isAppResource: () => false,
      resourcePath: async () => '',
      getWindow: () => fakeWindow,
      getLocale: () => 'zh-CN',
      desktopText,
      dialog: fakeDialog,
      recoveryDir: () => recovery,
    })

    let stagedPath = null
    const item = Object.assign(new EventEmitter(), {
      getFilename: () => 'design.fig',
      getInitiatorOrigin: () => 'design-app://app',
      getURL: () => 'blob:design-app://app/11111111-1111-4111-8111-111111111111',
      getTotalBytes: () => 12,
      getReceivedBytes: () => 12,
      setSaveDialogOptions() {},
      setSavePath(p) { stagedPath = p },
      cancel() {},
    })
    isolated.emit('will-download', { preventDefault() { throw new Error('should not preventDefault') } }, item, fakeWindow.webContents)
    assert.ok(stagedPath && stagedPath.startsWith(path.join(recovery, 'pending-downloads')))
    await writeFile(stagedPath, 'FIG_DATA_123')
    item.emit('done', {}, 'completed')
    await new Promise(resolve => setTimeout(resolve, 40))

    assert.equal(saveDialogCalls, 1)
    assert.equal(await readFile(targetPath, 'utf8'), 'FIG_DATA_123')
    // Staging file was cleaned up / moved
    await assert.rejects(() => readFile(stagedPath))
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})

test('#2962 & #3399: Linux hides the OS native menu bar without Alt auto-hide reveal while keeping application-menu accelerators', async () => {
  const source = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(source, /autoHideMenuBar:\s*false/)
  assert.match(source, /window\.setAutoHideMenuBar\?\.\(false\)/)
  assert.match(source, /window\.setMenuBarVisibility\?\.\(false\)/)
  assert.equal(/window\.setAutoHideMenuBar\?\.\(true\)/.test(source), false)
})
