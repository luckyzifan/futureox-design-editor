import assert from 'node:assert/strict'
import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const mainSrc = fileURLToPath(new URL('../src/main.mjs', import.meta.url))
const srcDir = path.dirname(mainSrc)

test('#2825: host-owned DOCUMENT_BYTE_LIMIT governs LARGE_DOCUMENT_BYTES, .fig uses working memory, and open-pending-import large sessions close cleanly without deadlocking', async () => {
  const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-2825-limits-')))
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-2825-user-')))
  try {
    // 16 MiB working memory -> DOCUMENT_BYTE_LIMIT = 2 MiB (far below old hardcoded 64 MiB).
    // A 3 MiB .fig exceeds 2 MiB DOCUMENT_BYTE_LIMIT yet stays well inside 16 MiB working memory.
    // A 3 MiB .sketch exceeds 2 MiB LARGE_DOCUMENT_BYTES and must route to LargeDocumentHost!
    const fig3M = path.join(outside, 'design-3m.fig')
    const sketch1 = path.join(outside, 'large-a.sketch')
    const sketch2 = path.join(outside, 'large-b.sketch')
    const earlySvg = path.join(outside, 'early-finder.svg')
    await writeFile(fig3M, Buffer.alloc(3 * 1024 * 1024, 0x41))
    await writeFile(sketch1, Buffer.alloc(3 * 1024 * 1024, 0x42))
    await writeFile(sketch2, Buffer.alloc(3 * 1024 * 1024, 0x43))
    await writeFile(earlySvg, '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>')

    const script = `
      import assert from 'node:assert/strict'
      import { EventEmitter } from 'node:events'
      import { readFileSync } from 'node:fs'
      import path from 'node:path'
      import { pathToFileURL } from 'node:url'
      import { DOCUMENT_BYTE_LIMIT, DOCUMENT_MEMORY_BYTES } from ${JSON.stringify(new URL('../src/document-capacity.mjs', import.meta.url).href)}

      assert.equal(DOCUMENT_MEMORY_BYTES, 16 * 1024 * 1024)
      assert.equal(DOCUMENT_BYTE_LIMIT, 2 * 1024 * 1024)

      const key = '__test2825Host'
      const handlers = new Map()
      const sent = []
      const largeRequests = []
      const app = Object.assign(new EventEmitter(), {
        isPackaged: false,
        commandLine: { appendSwitch() {}, getSwitchValue: () => '' },
        setName() {},
        setAppUserModelId() {},
        setUserTasks() {},
        enableSandbox() {},
        setPath() {},
        getGPUFeatureStatus: () => ({}),
        requestSingleInstanceLock: () => true,
        getPath: () => ${JSON.stringify(root)},
        getAppPath: () => ${JSON.stringify(root)},
        getLocale: () => 'zh-CN',
        getPreferredSystemLanguages: () => ['zh-Hans-CN'],
        whenReady: () => {
          // Emit pre-ready macOS Finder open-file for an SVG before window/renderer startup!
          app.emit('open-file', { preventDefault() {} }, ${JSON.stringify(earlySvg)})
          return Promise.resolve()
        },
        addRecentDocument() {},
        quit() {},
        exit() {},
      })
      let currentWindow
      let resolveLoaded
      const loaded = new Promise(r => { resolveLoaded = r })
      class BrowserWindow extends EventEmitter {
        constructor(options = {}) {
          super()
          currentWindow = this
          this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 1200, height: options.height ?? 800 }
          this.webContents = Object.assign(new EventEmitter(), {
            id: 1,
            mainFrame: { url: 'design-app://app/index.html' },
            send: (channel, value) => sent.push([channel, value]),
            setWindowOpenHandler() {},
            setVisualZoomLevelLimits: async () => {},
            setZoomFactor() {},
            setZoomLevel() {},
            setIgnoreMenuShortcuts() {},
            openDevTools() {},
          })
        }
        isDestroyed() { return false }
        isMinimized() { return false }
        isMaximized() { return false }
        isFullScreen() { return false }
        isFocused() { return true }
        isVisible() { return true }
        setDocumentEdited() {}
        setBackgroundColor() {}
        getBounds() { return this.bounds }
        getNormalBounds() { return this.bounds }
        getMinimumSize() { return [800, 600] }
        setMinimumSize() {}
        setBounds(b) { this.bounds = b }
        maximize() {}
        setFullScreen() {}
        show() {}
        focus() {}
        restore() {}
        close() {}
        loadURL(url) {
          this.webContents.mainFrame.url = url
          this.emit('ready-to-show')
          resolveLoaded()
          return Promise.resolve()
        }
      }
      BrowserWindow.getAllWindows = () => currentWindow ? [currentWindow] : []
      BrowserWindow.getFocusedWindow = () => currentWindow
      const dialog = {
        nextPath: ${JSON.stringify(fig3M)},
        showOpenDialog: async () => ({ canceled: false, filePaths: [dialog.nextPath] }),
        showSaveDialog: async () => ({ canceled: true }),
        showMessageBox: async () => ({ response: 1 }),
      }
      const isolated = Object.assign(new EventEmitter(), {
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
        setDevicePermissionHandler() {},
        webRequest: { onBeforeRequest() {}, onHeadersReceived() {} },
        protocol: { handle() {} },
      })
      const screen = Object.assign(new EventEmitter(), {
        getPrimaryDisplay: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 }, displayFrequency: 60 }),
        getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 }, displayFrequency: 60 }],
        getDisplayMatching: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 }, displayFrequency: 60 }),
      })
      const electron = {
        app, BrowserWindow, dialog, screen,
        nativeTheme: Object.assign(new EventEmitter(), { shouldUseDarkColors: false, shouldUseHighContrastColors: false }),
        ipcMain: { handle: (c, fn) => handlers.set(c, fn), on() {}, removeHandler() {} },
        Menu: { buildFromTemplate: t => t, setApplicationMenu() {} },
        protocol: { registerSchemesAsPrivileged() {}, handle() {} },
        session: { fromPartition: () => isolated },
        shell: { openExternal: async () => {}, showItemInFolder() {} },
        clipboard: { availableFormats: () => [], readText: () => '', writeText() {}, readImage: () => ({ isEmpty: () => true }), writeImage() {}, readBuffer: () => Buffer.alloc(0), writeBuffer() {} },
        nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, toPNG: () => Buffer.alloc(0) }) },
        ClipboardItem: class { constructor(v) { this.values = v } },
        powerMonitor: Object.assign(new EventEmitter(), { isOnBatteryPower: () => false }),
        safeStorage: { isEncryptionAvailable: () => false, getSelectedStorageBackend: () => 'unknown', encryptString() { throw new Error('n/a') }, decryptString() { throw new Error('n/a') } },
        utilityProcess: { fork() { const c = new EventEmitter(); c.postMessage = () => {}; c.kill = () => {}; return c } },
      }
      class Sidecar {
        constructor() { this.epoch = 1 }
        start() { return Promise.resolve() }
        stop() { return Promise.resolve(true) }
        cancelLargeDocument() {}
        async request(method, params = {}) {
          if (method === 'health') return { protocolVersion: 1, maxDocumentBytes: DOCUMENT_BYTE_LIMIT, documentTransferVersion: 1, documentCapacity: { memoryBytes: DOCUMENT_MEMORY_BYTES } }
          if (method === 'workspace.list') return { documents: [] }
          if (method === 'catalog.list') return { projects: [], directories: [], files: [] }
          if (method === 'recovery.list') return { entries: [], issues: [] }
          if (method === 'large.open') {
            largeRequests.push({ method, params })
            return {
              owner: { documentId: params.documentId, sessionEpoch: params.sessionEpoch },
              revision: 0,
              name: path.basename(params.path),
              format: 'sketch',
              expandedBytes: 1024,
              maxExpandedBytes: 10 * 1024 * 1024,
              indexedObjects: 1,
              dirty: false,
              undoCount: 0,
              redoCount: 0,
            }
          }
          if (method === 'large.close') {
            largeRequests.push({ method, params })
            return { ok: true }
          }
          return {}
        }
      }
      globalThis[key] = { electron, Sidecar, spawn: () => ({ kill() {}, on() {} }), platform: process.platform }
      let source = readFileSync(${JSON.stringify(mainSrc)}, 'utf8')
      source = source.replace(/^import\\s+(\\{[^\\n}]+\\})\\s+from\\s+['"]electron['"]/m, (_, bindings) =>
        \`const \${bindings} = globalThis[\${JSON.stringify(key)}].electron\`)
      source = source.replace("import { Sidecar } from './sidecar.mjs'", \`const { Sidecar } = globalThis[\${JSON.stringify(key)}]\`)
      source = source.replace("import { spawn } from 'node:child_process'", \`const { spawn } = globalThis[\${JSON.stringify(key)}]\`)
      source = source.replace(/from (['"])(\\.\\/[^'"]+)\\1/g, (_m, _q, rel) =>
        \`from \${JSON.stringify(pathToFileURL(path.resolve(${JSON.stringify(srcDir)}, rel)).href)}\`)
      source = source.replaceAll('fileURLToPath(import.meta.url)', JSON.stringify(${JSON.stringify(mainSrc)}))
      source = 'const setTimeout = () => 0; const clearTimeout = () => {};\\n' + source

      await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
      await loaded

      const invoke = (name, value) => handlers.get('design-desktop:' + name)({
        sender: currentWindow.webContents,
        senderFrame: currentWindow.webContents.mainFrame,
      }, value)

      // Test 1: Pre-ready Finder .svg queueing dispatches openPending upon renderer-ready and opens via open-pending-import.
      await invoke('renderer-ready')
      assert.ok(
        sent.some(([channel, command]) => channel === 'design-desktop:command' && command === 'openPending'),
        'expected renderer-ready to dispatch openPending for pre-ready Finder .svg',
      )
      const svgRes = await invoke('open-pending-import')
      assert.equal(svgRes.status, 'ok')
      assert.equal(svgRes.kind, 'import')
      assert.equal(svgRes.displayName, 'early-finder.svg')

      // Test 2: 3 MiB .fig (> 2 MiB DOCUMENT_BYTE_LIMIT, <= 16 MiB DOCUMENT_MEMORY_BYTES) opens via open-file-dialog!
      dialog.nextPath = ${JSON.stringify(fig3M)}
      const figRes = await invoke('open-file-dialog')
      assert.equal(figRes.status, 'ok')
      assert.equal(figRes.kind, 'import')
      assert.equal(figRes.bytes.byteLength, 3 * 1024 * 1024)

      // Test 3: 3 MiB .sketch (> 2 MiB host-owned LARGE_DOCUMENT_BYTES, < 64 MiB!) routes to LargeDocumentHost via open-pending-import!
      app.emit('open-file', { preventDefault() {} }, ${JSON.stringify(sketch1)})
      const firstLarge = await invoke('open-pending-import')
      assert.equal(firstLarge.status, 'ok')
      assert.equal(firstLarge.kind, 'large')
      assert.equal(firstLarge.displayName, 'large-a.sketch')
      assert.equal(firstLarge.large.status, 'ok')

      // Closing the large session releases #active so a second large .sketch opens immediately (no permanent deadlock!).
      const closed = await invoke('large-document-close', {
        owner: firstLarge.large.owner,
        expectedRevision: firstLarge.large.revision,
      })
      assert.equal(closed.status, 'ok')

      app.emit('open-file', { preventDefault() {} }, ${JSON.stringify(sketch2)})
      const secondLarge = await invoke('open-pending-import')
      assert.equal(secondLarge.status, 'ok')
      assert.equal(secondLarge.kind, 'large')
      assert.equal(secondLarge.displayName, 'large-b.sketch')
      assert.equal(largeRequests.filter(r => r.method === 'large.open').length, 2)
      assert.equal(largeRequests.filter(r => r.method === 'large.close').length, 1)
      console.log('SUBPROCESS_OK')
    `

    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        env: {
          ...process.env,
          CORE_DOCUMENT_MEMORY_BYTES: String(16 * 1024 * 1024),
          CORE_DOCUMENT_MEMORY_INHERITED: '0',
        },
        timeout: 30_000,
      },
    )
    assert.match(stdout, /SUBPROCESS_OK/, stderr)
  } finally {
    await rm(outside, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  }
})
