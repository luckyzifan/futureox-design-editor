import { editorMenuCommands } from '../src/application-menu.mjs'
import { DOCUMENT_MEMORY_BYTES, DOCUMENT_BYTE_LIMIT } from '../src/document-capacity.mjs'
import { hostResourceLimits } from '../src/resource-budget.mjs'
import { SQLITE_OFFTHREAD_BYTES } from '../src/workspace-sqlite-worker-host.mjs'
import { desktopText } from '../src/native-locale.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readFile, mkdtemp, rm, mkdir, writeFile, rename, realpath, symlink, readdir, stat, chmod } from 'node:fs/promises'
import { makeFd, productZip } from './product-export-fixtures.mjs'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

// Exercise the real main module's registered handlers. Only OS/Electron/stdio boundaries
// are replaced; no production test hooks or renderer privilege exceptions are shipped.
async function host({ platform = 'darwin', savedWindow, startupFiles = [], gpuWorkingBudget, gpuStartupMemory = {}, gpuPreference, tileFrameBudget, customRendererRoot = false, missingNativeRender = false, displays, prepare, unixDomainSockets, workspaceFailure } = {}) {
  // macOS tmpdir is a /var -> /private/var symlink; resolved grant paths use it.
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-host-')))
  const key = `__formaHost_${randomUUID()}`
  const state = {
    root,
    paths: new Map(),
    gpuWorkingBudget,
    gpuStartupMemory,
    gpuPreference,
    tileFrameBudget,
    handlers: new Map(),
    open: [],
    save: [],
    messages: [{ response: 1 }], // Explicitly choose the legacy default in the startup chooser.
    prompts: [],
    requests: [],
    backends: [],
    children: [],
    switches: new Map(),
    relaunchCalls: 0,
    documents: new Map(),
    recoveries: new Map(),
    recoveryIssues: [],
    timers: [],
    closeCalls: 0,
    maxRecovery: 16,
    sent: [],
    listeners: new Map(),
    platform,
    unixDomainSocketProbe: unixDomainSockets ? async () => unixDomainSockets : undefined,
    singleInstanceLockRequests: 0,
    windows: [],
    recent: [],
    userTasks: [],
    revealed: [],
    quitCalls: 0,
    stopCalls: 0,
    protocolRegistrations: 0,
    workspaceFailure,
  }
  if (savedWindow) await writeFile(path.join(root, 'window-state-v1.json'), JSON.stringify(savedWindow))
  let ready
  const loaded = new Promise((resolve) => {
    ready = resolve
  })
  const app = new EventEmitter()
  Object.assign(app, {
    commandLine: {
      switches: [],
      getSwitchValue: name => state.switches.get(name) ?? '',
      appendSwitch(name, value) {
        this.switches.push([name, value])
        state.switches.set(name, value ?? '')
      },
    },
    setName() {},
    setPath(name, value) { if (name === 'userData' || name === 'sessionData') state.paths?.set(name, value) },
    setAppUserModelId() {},
    setUserTasks(tasks) { state.userTasks = tasks },
    disableHardwareAcceleration() {},
    enableSandbox() {},
    isPackaged: false,
    requestSingleInstanceLock: () => {
      state.singleInstanceLockRequests++
      return true
    },
    whenReady: () => {
      for (const filePath of startupFiles) app.emit('open-file', { preventDefault() {} }, filePath)
      return Promise.resolve()
    },
    getPath: name => state.paths?.get(name) ?? root,
    getAppPath: () => root,
    addRecentDocument: value => state.recent.push(value),
    quit() { state.quitCalls++ },
    relaunch() { state.relaunchCalls++; if (state.relaunchFailure) throw new Error('Relaunch failed') },
    exit() {},
  })
  class Window extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height }
      this.webContents = new EventEmitter()
      Object.assign(this.webContents, {
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        setZoomFactor(value) { state.pageZoom = value },
        setIgnoreMenuShortcuts(value) { state.ignoreMenuShortcuts = value },
        reload() { state.reloadCalls = (state.reloadCalls ?? 0) + 1 },
        undo() { state.textCommand = 'undo' }, redo() { state.textCommand = 'redo' },
        cut() { state.textCommand = 'cut' }, copy() { state.textCommand = 'copy' },
        paste() { state.textCommand = 'paste' }, delete() { state.textCommand = 'delete' }, selectAll() { state.textCommand = 'selectAll' },
        send(...args) {
          state.sent.push(args)
        },
        print(options, callback) {
          state.printCalls = state.printCalls || []
          state.printCalls.push(options)
          if (typeof callback === 'function') callback(true, '')
        },
        async printToPDF(options) {
          state.printPdfCalls = state.printPdfCalls || []
          state.printPdfCalls.push(options)
          return Buffer.from('%PDF-1.4\n%%EOF\n')
        },
      })
      state.window = this
      state.windows.push(this)
    }
    isDestroyed() {
      return Boolean(this.destroyed)
    }
    destroy() {
      this.destroyed = true
    }
    setDocumentEdited() {}
    setTitle(title) {
      this.title = title
      state.windowTitles = state.windowTitles || []
      state.windowTitles.push(title)
    }
    setRepresentedFilename(filePath) {
      this.representedFilename = filePath
      state.representedFilenames = state.representedFilenames || []
      state.representedFilenames.push(filePath)
    }
    setProgressBar(value) {
      this.progressBar = value
      state.progressBars = state.progressBars || []
      state.progressBars.push(value)
    }
    setBackgroundColor(color) { this.backgroundColor = color }
    getBounds() { return this.bounds }
    getNormalBounds() { return this.bounds }
    getMinimumSize() { return this.minimum || [this.options.minWidth, this.options.minHeight] }
    setMinimumSize(width, height) { this.minimum = [width, height] }
    setBounds(value) { this.bounds = value }
    isMaximized() { return !!this.maximized }
    maximize() { this.maximized = true }
    isFullScreen() { return !!this.fullscreen }
    setFullScreen(value) { this.fullscreen = value }
    isMinimized() { return !!this.minimized }
    restore() { this.minimized = false }
    focus() { state.focused = this }
    async loadURL(url) {
      this.webContents.mainFrame.url = url
      this.emit('ready-to-show')
      ready()
    }
    show() {}
    close() {
      state.closeCalls++
      this.emit('close', { preventDefault() {} })
    }
    setMenuBarVisibility(value) {
      state.menuBarVisible = value
      ;(state.menuBarVisibilityCalls ??= []).push(value)
    }
    setAutoHideMenuBar(value) {
      state.autoHideMenuBarCalls ??= []
      state.autoHideMenuBarCalls.push(value)
    }
  }
  const isolated = new EventEmitter()
  Object.assign(isolated, {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
    webRequest: { onBeforeRequest() {} },
    protocol: {
      handle(_scheme, handler) {
        state.protocolRegistrations++
        state.protocol = handler
      },
    },
  })
  state.session = isolated
  const dialog = {
    async showOpenDialog() {
      return state.open.shift() || { canceled: true, filePaths: [] }
    },
    async showSaveDialog() {
      return state.save.shift() || { canceled: true }
    },
    async showMessageBox(_window, prompt = _window) {
      state.prompts.push(prompt)
      return state.messages.shift() || { response: prompt.cancelId }
    },
  }
  const screen = new EventEmitter()
  state.displays = displays ?? [{ id: 1, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }]
  Object.assign(screen, {
    getAllDisplays: () => state.displays,
    getPrimaryDisplay: () => state.displays[0],
    // Nearest-display semantics reduced to "the rect center's display"; the
    // refresh-rate push only needs the owning display's identity.
    getDisplayMatching: bounds => {
      const centerX = bounds.x + bounds.width / 2, centerY = bounds.y + bounds.height / 2
      return state.displays.find(display => {
        const area = display.workArea ?? display.bounds
        return area !== undefined && centerX >= area.x && centerX < area.x + area.width &&
          centerY >= area.y && centerY < area.y + area.height
      }) ?? state.displays[0]
    },
  })
  state.screen = screen
  const nativeTheme = Object.assign(new EventEmitter(), {
    shouldUseDarkColors: false,
    shouldUseHighContrastColors: false,
  })
  state.nativeTheme = nativeTheme
  state.electron = {
    app,
    screen,
    nativeTheme,
    BrowserWindow: Window,
    dialog,
    ipcMain: {
      handle: (name, fn) => state.handlers.set(name, fn),
      on: (name, fn) => state.listeners.set(name, fn),
    },
    Menu: { buildFromTemplate: (value) => value, setApplicationMenu(value) { state.menu = value } },
    protocol: { registerSchemesAsPrivileged() {} },
    session: { fromPartition: () => isolated },
    nativeImage: {createFromBuffer: bytes => {state.clipboardDecoded=bytes;return {isEmpty:()=>false,getSize:()=>({width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)})}}},
    ClipboardItem: class {
      constructor(values){this.values=values;this.types=Object.keys(values)}
      async getType(type){const value=await this.values[type];if(value===undefined)throw new Error('Missing MIME');return value instanceof Blob?value:new Blob([value],{type})}
    },
    powerMonitor: new EventEmitter(),
    safeStorage: {
      isEncryptionAvailable: () => false,
      getSelectedStorageBackend: () => 'unknown',
      encryptString() { throw new Error('unavailable') },
      decryptString() { throw new Error('unavailable') },
    },
    shell: {
      showItemInFolder(target) { state.revealed.push(target) },
      async openExternal(url) { (state.openedExternal ??= []).push(url) },
    },
    // The Node host test never sets process.versions.electron, so NativePreparation
    // keeps the worker_threads path; this stub only satisfies the named import.
    utilityProcess: {
      fork() {
        const child = new EventEmitter()
        child.postMessage = () => {}
        child.kill = () => setImmediate(() => child.emit('exit', 0))
        return child
      },
    },
    clipboard: {
      read: async()=>state.clipboardItems||[],
      write: async items=>{
        assert.ok(Array.isArray(items),'Electron 44 requires ClipboardItem[]')
        if(state.clipboardWriteFailure)throw new Error('Clipboard write failed')
        state.clipboardItems=items
        state.clipboardText=items[0].types.includes('text/plain')?await(await items[0].getType('text/plain')).text():''
        state.clipboardImage=items[0].types.includes('image/png')?Buffer.from(await(await items[0].getType('image/png')).arrayBuffer()):undefined
      },
    },
  }
  state.Sidecar = class {
    constructor(executable, recoveryDir, options) {
      state.backends.push({ executable, recoveryDir, ...options })
      this.sqliteCodec = options.sqliteCodec
    }
    async reply(result) {
      const frame = Buffer.from(JSON.stringify({ id: 'test-response', ok: true, result }))
      if (frame.length < SQLITE_OFFTHREAD_BYTES) return result
      return (await this.sqliteCodec.decodeResponse(frame)).response.result
    }
    async stop() {
      state.stopCalls++
      return true
    }
    async requestFrame(method, id, frame, wireBytes) {
      assert.equal(frame.length, wireBytes)
      const wire = JSON.parse(frame.toString('utf8'))
      assert.equal(wire.id, id)
      assert.equal(wire.method, method)
      assert.equal(wire.scheduling, true)
      state.framedRequest = method
      return this.request(method, wire.params)
    }
    async request(method, params = {}) {
      state.requests.push({ method, params })
      if (method === 'workspace.open') return { id: params.id }
      if (method === 'workspace.nodes') return { id: params.id, revision: params.revision,
        nodes: Object.fromEntries(params.nodeIds.map(id => [id, { id }])) }
      if (method === 'workspace.labelRevision') return { id: params.id, revision: params.revision, milestoneTitle: params.title, isMilestone: true }
      if (method === 'workspace.createMilestone') return { id: JSON.parse(params.documentJson).id, name: 'Milestone', revision: 2, hash: 'milestone', updatedAt: 1, deleted: false }
      if (method === 'workspace.list') { if (state.workspaceFailure) throw Object.assign(new Error('Invalid workspace'), { code: state.workspaceFailure }); return { documents: [] } }
      if (method === 'catalog.list') return { projects: [], directories: [], files: [] }
      if (method === 'health') return { protocolVersion: 1, maxDocumentBytes: DOCUMENT_BYTE_LIMIT, documentTransferVersion: 1, documentCapacity: { memoryBytes: DOCUMENT_MEMORY_BYTES } }
      if (method === 'file.release') return {}
      if (method === 'file.poll') {
        if (state.filePollError) throw state.filePollError
        return { readonly: false, immutable: false, externalLock: false, hash: 'opened-hash', changed: false }
      }
      if (method === 'fonts.list') {
        if (state.fontScanWait) await state.fontScanWait
        if (state.fontPartialOnce) {
          state.fontPartialOnce = false
          return { fonts: [], truncated: false, complete: false, scanId: 'scan-1' }
        }
        return { fonts: [{ id: 'a'.repeat(64) }], truncated: false, complete: true }
      }
      if (method === 'fonts.read') {
        if (state.fontChanged) throw Object.assign(new Error('changed'), { code: 'FONT_CHANGED' })
        return state.fontRead ?? { font: { id: params.id }, data: 'AA==' }
      }
      if (method === 'catalog.register') return {
        project: { id: 'project-1', name: 'Local', updatedAt: 1 },
        directory: { id: 'directory-1', projectId: 'project-1', path: params.path, updatedAt: 1 },
      }
      if (method === 'catalog.scan') return { directoryId: params.directoryId, truncated: false,
        files: [{ id: 'file-1', directoryId: params.directoryId, relativePath: 'drawing.fd', size: 2, modifiedAt: 1, indexedAt: 1 }] }
      if (method === 'sketch.inspect') return state.sketchResult?.(params) || {
        owner: { kernel_id: 'sketch', document_schema: 'sketch-native-v1', document_id: params.documentId, session_epoch: params.sessionEpoch },
        pageCount: 1, layerCount: 2, editable: false, renderable: false,
        path: params.path, documentJson: 'must never reach renderer',
      }
      if (method === 'open') {
        if (state.openFailure) throw Object.assign(new Error('Cannot open fixture'), { code: state.openFailure })
        return this.reply({
          path: params.path,
          hash: 'opened-hash',
          document: state.openedDocument ?? { name: path.basename(params.path) },
        })
      }
      if (method === 'stat')
        return {
          path: params.path,
          hash: state.documents.has(params.path) ? 'existing-hash' : null,
        }
      if (method === 'save') {
        if (state.saveFailure) throw Object.assign(new Error('changed on disk'), { code: state.saveFailure })
        state.documents.set(params.path, params.document)
        return { path: params.path, hash: 'saved-hash' }
      }
      if (method === 'recovery.configure') return { limit: params.limit }
      if (method === 'recovery.list')
        return { entries: [...state.recoveries.values()], issues: state.recoveryIssues }
      if (method === 'recovery.read') return this.reply(state.recoveries.get(params.recoveryId))
      if (method === 'recovery.write') {
        if (state.recoveryWriteWait) await state.recoveryWriteWait
        if (state.recoveries.size >= state.maxRecovery && !state.recoveries.has(params.recoveryId))
          throw Object.assign(new Error('full'), { code: 'RECOVERY_LIMIT' })
        state.recoveries.set(params.recoveryId, { ...params, hash: 'snapshot-hash' })
        return {}
      }
      if (method === 'recovery.remove')
        return { removed: state.recoveries.delete(params.recoveryId) }
      throw new Error(`Unexpected method ${method}`)
    }
  }
  state.spawn = () => {
    const child = new EventEmitter()
    child.unref = () => {}
    state.children.push(child)
    setImmediate(() => child.emit('spawn'))
    return child
  }
  globalThis[key] = state
  const src = new URL('../src/main.mjs', import.meta.url)
  let source = (await readFile(src, 'utf8')).replace(/\r\n/g, '\n')
  source = source.replace(
    /import (\{ app, BrowserWindow, [^}\n]+\}) from 'electron'/,
    `const $1 = globalThis[${JSON.stringify(key)}].electron`,
  )
  source = source.replace("from './render-terminal-diagnostics.mjs'", `from ${JSON.stringify(new URL('../src/render-terminal-diagnostics.mjs', import.meta.url).href)}`)
  source = source.replace("from './pet/host.mjs'", `from ${JSON.stringify(new URL('../src/pet/host.mjs', import.meta.url).href)}`)
  source = source.replace("from './diagnostic-file.mjs'", `from ${JSON.stringify(new URL('../src/diagnostic-file.mjs', import.meta.url).href)}`)
  source = source.replace("from './workspace-roots.mjs'", `from ${JSON.stringify(new URL('../src/workspace-roots.mjs', import.meta.url).href)}`)
  source = source.replace("from './document-capacity.mjs'", `from ${JSON.stringify(new URL('../src/document-capacity.mjs', import.meta.url).href)}`)
  source = source.replace("from './gpu-working-budget.mjs'", `from ${JSON.stringify(new URL('../src/gpu-working-budget.mjs', import.meta.url).href)}`)
  source = source.replace('process.env.CORE_GPU_WORKING_BUDGET_MIB', `globalThis[${JSON.stringify(key)}].gpuWorkingBudget`)
  source = source.replace('process.env.CORE_GPU_PREFERENCE', `globalThis[${JSON.stringify(key)}].gpuPreference`)
  source = source.replace('process.env.CORE_TILE_FRAME_BUDGET_MS', `globalThis[${JSON.stringify(key)}].tileFrameBudget`)
  source = source.replace('arch: process.arch, ...STARTUP_MEMORY', `arch: 'arm64', ...globalThis[${JSON.stringify(key)}].gpuStartupMemory`)
  source = source.replace("from './keyboard-shortcuts.mjs'", `from ${JSON.stringify(new URL('../src/keyboard-shortcuts.mjs', import.meta.url).href)}`)
  source = source.replace("from './figma-mcp-host.mjs'", `from ${JSON.stringify(new URL('../src/figma-mcp-host.mjs', import.meta.url).href)}`)
  source = source.replace("import { registerAutomationBridge } from './automation-bridge.mjs'",
    `import { registerAutomationBridge as registerRealAutomationBridge } from ${JSON.stringify(new URL('../src/automation-bridge.mjs', import.meta.url).href)}; const registerAutomationBridge = options => { globalThis[${JSON.stringify(key)}].automationOptions = options; return registerRealAutomationBridge(options) }`)
  source = source.replace("import { probeUnixDomainSocket } from './unix-domain-socket.mjs'",
    `import { probeUnixDomainSocket as probeRealUnixDomainSocket } from ${JSON.stringify(new URL('../src/unix-domain-socket.mjs', import.meta.url).href)}; const probeUnixDomainSocket = options => { const probe = globalThis[${JSON.stringify(key)}].unixDomainSocketProbe; return probe ? probe(options) : probeRealUnixDomainSocket(options) }`)

  source = source.replace("from './native-locale.mjs'", `from ${JSON.stringify(new URL('../src/native-locale.mjs', import.meta.url).href)}`)
  source = source.replace("from './design-ai.mjs'", `from ${JSON.stringify(new URL('../src/design-ai.mjs', import.meta.url).href)}`)
  source = source.replace("from './plugin-package.mjs'", `from ${JSON.stringify(new URL('../src/plugin-package.mjs', import.meta.url).href)}`)
  source = source.replace("from './plugin-storage-host.mjs'", `from ${JSON.stringify(new URL('../src/plugin-storage-host.mjs', import.meta.url).href)}`)
  source = source.replace("from './plugin-source.mjs'", `from ${JSON.stringify(new URL('../src/plugin-source.mjs', import.meta.url).href)}`)
  source = source.replace("from './plugin-ui.mjs'", `from ${JSON.stringify(new URL('../src/plugin-ui.mjs', import.meta.url).href)}`)
  source = source.replace("from './clipboard.mjs'", `from ${JSON.stringify(new URL('../src/clipboard.mjs', import.meta.url).href)}`)
  source = source.replace("import { spawn } from 'node:child_process'", `const { spawn } = globalThis[${JSON.stringify(key)}]`)
  source = source.replaceAll('process.platform' , `globalThis[${JSON.stringify(key)}].platform`)
  source = source.replace(
    "import { Sidecar } from './sidecar.mjs'",
    `const { Sidecar } = globalThis[${JSON.stringify(key)}]`,
  )
  source = source.replace("from './sketch-session.mjs'", `from ${JSON.stringify(new URL('../src/sketch-session.mjs', import.meta.url).href)}`)
  source = source.replace("from './kernel-admission.mjs'", `from ${JSON.stringify(new URL('../src/kernel-admission.mjs', import.meta.url).href)}`)
  source = source.replace("from './directory-grants.mjs'", `from ${JSON.stringify(new URL('../src/directory-grants.mjs', import.meta.url).href)}`)
  source = source.replace("from './window-state.mjs'", `from ${JSON.stringify(new URL('../src/window-state.mjs', import.meta.url).href)}`)
  source = source.replace("from './legacy-user-data.mjs'", `from ${JSON.stringify(new URL('../src/legacy-user-data.mjs', import.meta.url).href)}`)
  source = source.replace("from './native-render.mjs'", `from ${JSON.stringify(new URL('../src/native-render.mjs', import.meta.url).href)}`)
  source = source.replace("from './ffmpeg-encode.mjs'", `from ${JSON.stringify(new URL('../src/ffmpeg-encode.mjs', import.meta.url).href)}`)
  source = source.replace("from './preparation.mjs'", `from ${JSON.stringify(new URL('../src/preparation.mjs', import.meta.url).href)}`)
  source = source.replace("from './large-document.mjs'", `from ${JSON.stringify(new URL('../src/large-document.mjs', import.meta.url).href)}`)
  source = source.replace("from './render-check.mjs'", `from ${JSON.stringify(new URL('../src/render-check.mjs', import.meta.url).href)}`)
  source = source.replace("from './workspace-sqlite-worker-host.mjs'", `from ${JSON.stringify(new URL('../src/workspace-sqlite-worker-host.mjs', import.meta.url).href)}`)
  source = source.replace(
    "from './security.mjs'",
    `from ${JSON.stringify(new URL('../src/security.mjs', import.meta.url).href)}`,
  )
  source = source.replace(
    'const here = path.dirname(fileURLToPath(import.meta.url))',
    `const here = ${JSON.stringify(path.dirname(fileURLToPath(src)))}`,
  )
  if (customRendererRoot) {
    source = source.replace(
      "const rendererRoot = renderCheck?.rendererRoot || path.join(assets, 'renderer')",
      `const rendererRoot = ${JSON.stringify(path.join(root, 'renderer'))}`,
    )
  }
  if (missingNativeRender) {
    source = source.replace(
      /const closeNativeRender = registerNativeRender\(ipcMain, \{\s*transferBudget,\s*resourcesRoot: app\.isPackaged \? process\.resourcesPath : assets,/,
      `const closeNativeRender = registerNativeRender(ipcMain, {\n  transferBudget,\n  resourcesRoot: ${JSON.stringify(path.join(root, 'empty-resources'))},`,
    )
  }
  // The data-URL harness needs absolute imports for every actual host module,
  // including newly added adapters that do not need a test double.
  source = source.replace(/from (['"])(\.\/[^'"]+)\1/g, (_match, _quote, relative) =>
    `from ${JSON.stringify(new URL(`../src/${relative.slice(2)}`, import.meta.url).href)}`)
  source = source.replaceAll('fileURLToPath(import.meta.url)', JSON.stringify(fileURLToPath(src)))
  source =
    'const setTimeout = (callback) => { globalThis[' +
    JSON.stringify(key) +
    '].timers.push(callback); return 0 }; const clearTimeout = () => {};\n' +
    source
  if (prepare) await prepare(root)
  try {
    await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
  } catch (error) {
    delete globalThis[key]
    await rm(root, { recursive: true, force: true })
    throw error
  }
  await loaded
  state.invoke = (name, value, event) =>
    state.handlers.get(`design-desktop:${name}`)(
      event || {
        sender: state.window.webContents,
        senderFrame: state.window.webContents.mainFrame,
      },
      value,
    )
  await state.invoke('renderer-ready')
  state.startupPrompts = state.prompts.splice(0)
  state.startupRequests = state.requests.splice(0)
  state.startupStopCalls = state.stopCalls
  state.stopCalls = 0
  state.dispose = async () => {
    for (const window of [...state.windows].reverse()) {
      if (!window.destroyed) { window.destroyed = true; window.emit('closed') }
    }
    app.emit('before-quit', { preventDefault() {} })
    const deadline = Date.now() + 2000
    while (!state.quitCalls && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve))
    delete globalThis[key]
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
  state.waitFor = async (predicate) => {
    const deadline = Date.now() + 2000
    while (!predicate() && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve))
    assert.ok(predicate(), 'Host lifecycle did not reach the expected state')
  }
  state.finishClose = () => {
    state.window.destroyed = true
    state.window.emit('closed')
    app.emit('window-all-closed')
  }
  return state
}

test('host forwards a validated GPU working budget and leaves the lower-memory default implicit', async () => {
  for (const value of [undefined, 'auto', '256', '4096']) {
    const state = await host({ gpuWorkingBudget: value })
    try {
      const arguments_ = state.window.options.webPreferences.additionalArguments
      assert.deepEqual(arguments_.filter(value => value.startsWith('--core-gpu-working-budget-mib')), value === undefined || value === 'auto' ? [] : [`--core-gpu-working-budget-mib=${value}`])
      assert.equal(arguments_.includes('--core-cpu-only'), false)
    } finally { await state.dispose() }
  }
})

test('host forwards the adapter preference without overriding the other launch flags', async () => {
  for (const [preference, gpuSwitch] of [
    [undefined, undefined],
    ['auto', undefined],
    ['integrated', 'force_low_power_gpu'],
    ['discrete', 'force_high_performance_gpu'],
  ]) {
    const state = await host({ gpuPreference: preference })
    try {
      const args = state.window.options.webPreferences.additionalArguments
      assert.deepEqual(args.filter(arg => arg.startsWith('--core-gpu-adapter-preference=')),
        gpuSwitch ? [`--core-gpu-adapter-preference=${preference}`] : [])
      assert.deepEqual(state.electron.app.commandLine.switches
        .map(([name]) => name)
        .filter(name => name === 'force_low_power_gpu' || name === 'force_high_performance_gpu'),
      gpuSwitch ? [gpuSwitch] : [])
    } finally { await state.dispose() }
  }
})

test('host forwards HDR display only when launched with the explicit switch', async () => {
  const previous = process.argv
  try {
    process.argv = [...previous, '--desktop-hdr-display']
    const enabled = await host()
    try {
      const arguments_ = enabled.window.options.webPreferences.additionalArguments
      assert.equal(arguments_.filter(value => value === '--desktop-hdr-display').length, 1)
      assert.equal(arguments_.some(value => value.startsWith('--desktop-hdr-display=')), false)
    } finally { await enabled.dispose() }
    process.argv = previous
    const disabled = await host()
    try {
      assert.equal(disabled.window.options.webPreferences.additionalArguments.includes('--desktop-hdr-display'), false)
    } finally { await disabled.dispose() }
  } finally { process.argv = previous }
})

test('host forwards only the window display capability Electron actually reported', async () => {
  const reported = await host({
    displays: [{ id: 1, colorSpace: 'display-p3', depthPerComponent: 10, colorDepth: 30,
      workArea: { x: 0, y: 25, width: 1728, height: 1092 } }],
  })
  try {
    const arguments_ = reported.window.options.webPreferences.additionalArguments
    assert.ok(arguments_.includes('--desktop-display-color-space=display-p3'))
    assert.ok(arguments_.includes('--desktop-display-depth-per-component=10'))
    assert.ok(arguments_.includes('--desktop-display-color-depth=30'))
  } finally { await reported.dispose() }
  const unreported = await host({ displays: [{ id: 1, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }] })
  try {
    const arguments_ = unreported.window.options.webPreferences.additionalArguments
    assert.equal(arguments_.some(value => value.startsWith('--desktop-display-')), false)
  } finally { await unreported.dispose() }
})

test('#5886 separate prototype preview window receives the host display capability and render policy', async () => {
  const state = await host({
    displays: [{ id: 1, colorSpace: 'display-p3', depthPerComponent: 10, colorDepth: 30,
      workArea: { x: 0, y: 25, width: 1728, height: 1092 } }],
  })
  try {
    await state.invoke('set-interface-mode', 'sketch')
    const parent = state.window
    const owner = randomUUID()
    const opened = await state.invoke('prototype-open', {
      owner, revision: 1, locale: 'en', start: 'a', page: 'p', selection: 'a',
      snapshot: '{}', follow: true, floating: false,
    })
    assert.equal(opened.status, 'ok')
    const child = state.windows[1]
    assert.ok(child, 'prototype preview window was created')
    const args = child.options.webPreferences.additionalArguments
    assert.ok(args.includes('--desktop-display-color-space=display-p3'))
    assert.ok(args.includes('--desktop-display-depth-per-component=10'))
    assert.ok(args.includes('--desktop-display-color-depth=30'))
    assert.equal(args.some(value => value.startsWith('--core-interface-locale=') || value.startsWith('--core-document-memory-bytes=')), false)
    await state.invoke('prototype-close', owner, { sender: parent.webContents, senderFrame: parent.webContents.mainFrame })
    assert.equal(child.isDestroyed(), true)
  } finally { await state.dispose() }
})

test('host forwards the launch display frequency and a validated tile frame budget', async () => {
  const reported = await host({
    displays: [{ id: 1, displayFrequency: 60, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }],
    tileFrameBudget: '8',
  })
  try {
    const arguments_ = reported.window.options.webPreferences.additionalArguments
    assert.ok(arguments_.includes('--desktop-display-frequency=60'))
    assert.ok(arguments_.includes('--core-tile-frame-budget-ms=8'))
  } finally { await reported.dispose() }
  const unreported = await host({ tileFrameBudget: 'auto' })
  try {
    const arguments_ = unreported.window.options.webPreferences.additionalArguments
    assert.equal(arguments_.some(value => value.startsWith('--desktop-display-frequency')), false)
    assert.equal(arguments_.some(value => value.startsWith('--core-tile-frame-budget-ms')), false)
  } finally { await unreported.dispose() }
  const unknownFrequency = await host({
    displays: [{ id: 1, displayFrequency: 0, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }],
  })
  try {
    assert.equal(unknownFrequency.window.options.webPreferences.additionalArguments
      .some(value => value.startsWith('--desktop-display-frequency')), false)
  } finally { await unknownFrequency.dispose() }
})

test('host launches with the refresh rate and capability of the display hosting the restored window', async () => {
  const display1 = {
    id: 1, displayFrequency: 60, colorSpace: 'srgb', depthPerComponent: 8, colorDepth: 24,
    workArea: { x: 0, y: 25, width: 1728, height: 1092 },
  }
  const display2 = {
    id: 2, displayFrequency: 120, colorSpace: 'display-p3', depthPerComponent: 10, colorDepth: 30,
    workArea: { x: 1728, y: 0, width: 1728, height: 1117 },
  }
  const savedWindow = { version: 1, bounds: { x: 1800, y: 40, width: 1280, height: 800 }, maximized: false, fullscreen: false }
  const state = await host({ displays: [display1, { ...display2, displayFrequency: 119.88000000000001 }], savedWindow })
  try {
    const args = state.window.options.webPreferences.additionalArguments
    assert.ok(args.includes('--desktop-display-frequency=119.88'))
    assert.equal(args.some(value => value === '--desktop-display-frequency=60' || value === '--desktop-display-frequency=120'), false)
    assert.ok(args.includes('--desktop-display-color-space=display-p3'))
    assert.ok(args.includes('--desktop-display-depth-per-component=10'))
    assert.ok(args.includes('--desktop-display-color-depth=30'))
    assert.equal(args.some(value => value === '--desktop-display-color-space=srgb' || value === '--desktop-display-depth-per-component=8' || value === '--desktop-display-color-depth=24'), false)
  } finally { await state.dispose() }
  // An unknown or out-of-range rate on the hosting display stays omitted
  // instead of falling back to the primary display's rate.
  for (const displayFrequency of [0, 1001, -60, NaN, '120']) {
    const unknown = await host({ displays: [display1, { ...display2, displayFrequency }], savedWindow })
    try {
      const args = unknown.window.options.webPreferences.additionalArguments
      assert.equal(args.some(value => value.startsWith('--desktop-display-frequency')), false, String(displayFrequency))
    } finally { await unknown.dispose() }
  }
})

test('invalid tile frame budget launch values reject instead of clamping', async () => {
  for (const value of ['', '0', '35', '08', '+8', '8.0', ' auto', 'auto '])
    await assert.rejects(host({ tileFrameBudget: value }), /CORE_TILE_FRAME_BUDGET_MS.*1.*34/)
})

test('the window display frequency is re-reported on cross-display moves and metric changes', async () => {
  const state = await host({
    displays: [
      { id: 1, workArea: { x: 0, y: 25, width: 1728, height: 1092 } },
      { id: 2, displayFrequency: 120, workArea: { x: 1728, y: 0, width: 1728, height: 1117 } },
    ],
  })
  try {
    const sent = () => state.sent.filter(([channel]) => channel === 'design-desktop:display-frequency')
    // A move inside the frequency-less primary display reports nothing.
    state.window.emit('move')
    assert.deepEqual(sent(), [])
    // Dragging onto the 120 Hz display pushes exactly one validated update.
    state.window.setBounds({ x: 1800, y: 0, width: 1280, height: 800 })
    state.window.emit('move')
    assert.deepEqual(sent(), [['design-desktop:display-frequency', 120]])
    // Renderer readiness and a duplicate motion event share one policy.
    await state.invoke('renderer-ready')
    state.window.emit('move')
    assert.equal(sent().length, 1)
    // A display metric change (e.g. a refresh-rate switch) re-reports.
    state.displays[1].displayFrequency = 144
    state.screen.emit('display-metrics-changed')
    assert.deepEqual(sent(), [['design-desktop:display-frequency', 120], ['design-desktop:display-frequency', 144]])
    // A new renderer always receives the current frequency, including on reload.
    state.displays[1].displayFrequency = 120
    state.window.webContents.emit('did-finish-load')
    assert.deepEqual(sent().at(-1), ['design-desktop:display-frequency', 120])
    state.window.webContents.emit('did-finish-load')
    assert.deepEqual(sent().slice(2), Array(2).fill(['design-desktop:display-frequency', 120]))
  } finally { await state.dispose() }
})

test('display topology events push the window-matched refresh rate without duplicates', async () => {
  const primary = { id: 1, displayFrequency: 60, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }
  const secondary = { id: 2, displayFrequency: 120, workArea: { x: 1728, y: 0, width: 1728, height: 1117 } }
  const state = await host({
    displays: [primary, secondary],
    savedWindow: { version: 1, bounds: { x: 1800, y: 40, width: 1280, height: 800 }, maximized: false, fullscreen: false },
  })
  try {
    const sent = () => state.sent.filter(([channel]) => channel === 'design-desktop:display-frequency')
    state.window.webContents.emit('did-finish-load')
    assert.deepEqual(sent(), [['design-desktop:display-frequency', 120]])
    // Unchanged topology and metrics events stay silent.
    state.screen.emit('display-added')
    state.screen.emit('display-metrics-changed')
    assert.equal(sent().length, 1)
    // A refresh change followed by a topology event pushes once; repeats are suppressed.
    secondary.displayFrequency = 143.999999999
    state.screen.emit('display-added')
    assert.deepEqual(sent(), [['design-desktop:display-frequency', 120], ['design-desktop:display-frequency', 144]])
    state.screen.emit('display-added')
    state.screen.emit('display-metrics-changed')
    assert.equal(sent().length, 2)
    // A wake re-reads the hosting display.
    secondary.displayFrequency = 119.88
    state.electron.powerMonitor.emit('resume')
    assert.deepEqual(sent().at(-1), ['design-desktop:display-frequency', 119.88])
    state.electron.powerMonitor.emit('resume')
    assert.equal(sent().length, 3)
    // An unknown rate clears the renderer policy instead of keeping 119.88 Hz.
    secondary.displayFrequency = 0
    state.screen.emit('display-metrics-changed')
    assert.deepEqual(sent().at(-1), ['design-desktop:display-frequency', undefined])
    state.screen.emit('display-metrics-changed')
    assert.equal(sent().length, 4)
    // Removing the window's display constrains it to the primary and pushes that rate.
    state.displays = [primary]
    state.screen.emit('display-removed')
    assert.deepEqual(sent().at(-1), ['design-desktop:display-frequency', 60])
    const bounds = state.window.bounds
    assert.ok(bounds.x >= primary.workArea.x && bounds.y >= primary.workArea.y &&
      bounds.x + bounds.width <= primary.workArea.x + primary.workArea.width &&
      bounds.y + bounds.height <= primary.workArea.y + primary.workArea.height)
  } finally { await state.dispose() }
})

test('display frequency listeners detach on close and skip a destroyed webContents', async () => {
  const primary = { id: 1, displayFrequency: 60, workArea: { x: 0, y: 25, width: 1728, height: 1092 } }
  const secondary = { id: 2, displayFrequency: 120, workArea: { x: 1728, y: 0, width: 1728, height: 1117 } }
  const state = await host({
    displays: [primary, secondary],
    savedWindow: { version: 1, bounds: { x: 1800, y: 40, width: 1280, height: 800 }, maximized: false, fullscreen: false },
  })
  try {
    const sent = () => state.sent.filter(([channel]) => channel === 'design-desktop:display-frequency')
    assert.equal(state.screen.listenerCount('display-added'), 1)
    assert.equal(state.screen.listenerCount('display-removed'), 2)
    assert.equal(state.screen.listenerCount('display-metrics-changed'), 2)
    assert.equal(state.electron.powerMonitor.listenerCount('resume'), 1)
    // A destroyed webContents receives no push.
    state.window.webContents.isDestroyed = () => true
    secondary.displayFrequency = 144
    state.screen.emit('display-metrics-changed')
    state.window.emit('move')
    assert.deepEqual(sent(), [])
    delete state.window.webContents.isDestroyed
    // Closing the window removes only its display listeners; the shared
    // constraint listeners remain for the next window.
    state.window.destroyed = true
    state.window.emit('closed')
    assert.equal(state.screen.listenerCount('display-added'), 0)
    assert.equal(state.screen.listenerCount('display-removed'), 1)
    assert.equal(state.screen.listenerCount('display-metrics-changed'), 1)
    assert.equal(state.electron.powerMonitor.listenerCount('resume'), 0)
    state.screen.emit('display-metrics-changed')
    state.screen.emit('display-added')
    state.electron.powerMonitor.emit('resume')
    assert.deepEqual(sent(), [])
    // Reopening a window attaches exactly one fresh set of display listeners.
    state.electron.app.emit('activate')
    await state.waitFor(() => state.windows.length === 2)
    assert.equal(state.screen.listenerCount('display-added'), 1)
    assert.equal(state.screen.listenerCount('display-removed'), 2)
    assert.equal(state.screen.listenerCount('display-metrics-changed'), 2)
    assert.equal(state.electron.powerMonitor.listenerCount('resume'), 1)
  } finally { await state.dispose() }
})

test('Linux window launch pins the GPU and CPU tile limits from trusted startup policy', async () => {
  const GiB = 1024 ** 3
  const state = await host({ platform: 'linux', gpuWorkingBudget: 'auto',
    gpuStartupMemory: { total: 32 * GiB, available: 12 * GiB, constrained: 2 * GiB } })
  try {
    const args = state.window.options.webPreferences.additionalArguments
    assert.deepEqual(args.filter(arg => arg.startsWith('--core-gpu-working-budget-mib=')), ['--core-gpu-working-budget-mib=256'])
    assert.equal(args.filter(arg => /^--core-cpu-tile-workers=[1-8]$/.test(arg)).length, 1)
  } finally { await state.dispose() }
})

test('host forwards the automatic ceiling for a Mac with sufficient unified memory', async () => {
  const state = await host({ gpuWorkingBudget: 'auto', gpuStartupMemory: { total: 16 * 1024 ** 3, available: 4 * 1024 ** 3 } })
  try {
    assert.ok(state.window.options.webPreferences.additionalArguments.includes('--core-gpu-working-budget-mib=2048'))
  } finally { await state.dispose() }
})

test('host derives the Linux automatic ceiling from startup memory and the window display geometry', async () => {
  const state = await host({
    platform: 'linux',
    gpuWorkingBudget: 'auto',
    gpuStartupMemory: { total: 32 * 1024 ** 3, available: 12 * 1024 ** 3, constrained: 0 },
    savedWindow: { version: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, maximized: false, fullscreen: false },
    displays: [{ id: 1, scaleFactor: 2, workArea: { x: 0, y: 0, width: 2560, height: 1440 } }],
  })
  try {
    assert.ok(state.window.options.webPreferences.additionalArguments.includes('--core-gpu-working-budget-mib=768'))
  } finally { await state.dispose() }
})

test('host reports the trusted power state and forwards battery/ac transitions', async () => {
  const previous = process.env.CORE_POWER_POLICY
  delete process.env.CORE_POWER_POLICY
  try {
    const state = await host()
    try {
      assert.deepEqual(await state.invoke('power-state'), { version: 1, state: 'unknown', adaptive: false })
      assert.equal(state.sent.filter(args => args[0] === 'design-desktop:power-state').length, 0)
      const power = state.electron.powerMonitor
      power.emit('on-battery')
      power.emit('on-battery')
      assert.deepEqual(state.sent.at(-1), ['design-desktop:power-state', { version: 1, state: 'battery', adaptive: false }])
      assert.equal(state.sent.filter(args => args[0] === 'design-desktop:power-state').length, 1)
      power.emit('on-ac')
      assert.deepEqual(state.sent.at(-1), ['design-desktop:power-state', { version: 1, state: 'ac', adaptive: false }])
    } finally { await state.dispose() }
  } finally {
    if (previous === undefined) delete process.env.CORE_POWER_POLICY
    else process.env.CORE_POWER_POLICY = previous
  }
})

test('invalid explicit GPU launch configuration rejects instead of creating a silently clamped window', async () => {
  for (const value of ['', '255', '4097', '4096.0', ' auto'])
    await assert.rejects(host({ gpuWorkingBudget: value }), /CORE_GPU_WORKING_BUDGET_MIB.*256.*4096/)
})

test('desktop zoom shortcuts dispatch canvas commands and keep page zoom at one', async () => {
  const state = await host()
  try {
    const commands = []
    for (const [key, command] of [['=', 'zoomIn'], ['+', 'zoomIn'], ['-', 'zoomOut'], ['0', 'zoom100']]) {
      let prevented = false
      state.window.webContents.emit('before-input-event', { preventDefault() { prevented = true } },
        { type: 'keyDown', key, meta: true, control: false, alt: false })
      assert.equal(prevented, true)
      commands.push(['design-desktop:command', command])
    }
    assert.deepEqual(state.sent, commands)
    assert.equal(state.pageZoom, 1)
  } finally { await state.dispose() }
})

test('native modified clipboard shortcuts retain their meaning before menu dispatch',async()=>{
 const state=await host()
 try{
  await state.invoke('renderer-ready')
  state.startupPrompts = state.prompts.splice(0)
  state.startupRequests = state.requests.splice(0)
  state.startupStopCalls = state.stopCalls
  state.stopCalls = 0
  state.sent=[]
  for(const [key,extra,command] of [['c',{},'copy'],['r',{shift:true,code:'KeyR'},'paste-to-replace']]){
   let prevented=false
   state.window.webContents.emit('before-input-event',{preventDefault(){prevented=true}},{type:'keyDown',key,meta:true,control:false,alt:false,shift:false,...extra})
   assert.equal(prevented,true);assert.deepEqual(state.sent.at(-1),['design-desktop:command',command])
  }
  state.sent=[]
  state.window.webContents.emit('before-input-event',{preventDefault(){assert.fail('Figma Alt+Shift+Command+V is no longer Paste to Replace')}},{type:'keyDown',key:'v',code:'KeyV',meta:true,control:false,alt:true,shift:true})
  assert.deepEqual(state.sent,[])
 }finally{await state.dispose()}
})

test('Copy as PNG uses the active layout shortcut and a separate native menu action', async () => {
  const state = await host()
  try {
    await state.invoke('renderer-ready')
    assert.equal((await state.invoke('set-interface-locale', 'en')).status, 'ok')
    const copyAsPng = mode => {
      const edit = state.menu.find(menu => menu.label === 'Edit').submenu
      return mode === 'sketch'
        ? edit.find(item => item.label === 'Copy').submenu.find(item => item.label === 'Copy as PNG')
        : edit.find(item => item.label === 'Copy as PNG')
    }
    for (const mode of ['figma', 'sketch', 'figma']) {
      await state.invoke('set-interface-mode', mode)
      assert.equal(copyAsPng(mode).accelerator, mode === 'figma' ? 'CmdOrCtrl+Shift+C' : undefined)
      assert.equal(copyAsPng(mode).registerAccelerator, false)
      state.sent = []
      state.window.webContents.emit('before-input-event', {
        preventDefault() { assert.fail('Clipboard shortcut must remain available to the renderer') },
      }, { type: 'keyDown', key: 'C', code: 'KeyC', meta: true, control: false, alt: false, shift: true })
      assert.deepEqual(state.sent, [])
      copyAsPng(mode).click()
      assert.deepEqual(state.sent, [['design-desktop:command', 'copy-as-png']])
    }
  } finally { await state.dispose() }
})

test('only a new host file grant retains a saved file and each open is released once', async () => {
  const state = await host()
  try {
    const source = path.join(state.root, 'original.fd'), copy = path.join(state.root, 'copy.fd')
    const documentJson = '{"name":"edited"}'
    const releases = () => state.requests.filter(item => item.method === 'file.release').map(item => item.params.path)
    const lastSave = () => state.requests.findLast(item => item.method === 'save').params
    state.open.push({ canceled: false, filePaths: [source] })
    const { handle } = await state.invoke('open')
    assert.equal((await state.invoke('document-accept', { handle })).status, 'ok')
    assert.equal((await state.invoke('save', { handle, documentJson, retainHandle: true })).status, 'error')
    assert.equal((await state.invoke('file-reload', { handle })).handle, handle)
    assert.deepEqual(releases(), [source])
    state.save.push({ canceled: false, filePath: copy })
    const saved = await state.invoke('save', { handle, documentJson, saveAs: true })
    assert.equal(saved.status, 'ok')
    assert.equal(lastSave().retainHandle, true)
    assert.equal((await state.invoke('file-release', { handle, forget: true })).status, 'ok')
    assert.deepEqual(releases(), [source, source])
    assert.equal((await state.invoke('source-save', { handle: saved.handle, documentJson })).status, 'ok')
    assert.equal(lastSave().retainHandle, undefined)
    const next = await state.invoke('source-open', { handle: saved.handle })
    assert.equal((await state.invoke('document-accept', { handle: next.handle })).status, 'ok')
    assert.equal((await state.invoke('file-release', { handle: saved.handle, forget: true })).status, 'ok')
    assert.equal((await state.invoke('file-release', { handle: next.handle })).status, 'ok')
    assert.equal((await state.invoke('file-release', { handle: next.handle, forget: true })).status, 'ok')
    assert.deepEqual(releases(), [source, source, copy, copy])
  } finally { await state.dispose() }
})

test('Save As confirms the normalized existing .fd target and Cancel performs no write', async () => {
  const state = await host()
  try {
    state.documents.set('/tmp/project.fd', { old: true })
    state.save.push({ canceled: false, filePath: '/tmp/project' })
    state.messages.push({ response: 0 })
    const result = await state.invoke('save', { documentJson: '{"name":"new"}', saveAs: true })
    assert.equal(result.status, 'cancelled')
    assert.equal(state.requests.filter((request) => request.method === 'save').length, 0)
    assert.match(state.prompts[0].detail, /\/tmp\/project.fd/)
    state.save.push({ canceled: false, filePath: '/tmp/project' })
    state.messages.push({ response: 1 })
    assert.equal(
      (await state.invoke('save', { documentJson: '{"name":"new"}', saveAs: true })).status,
      'ok',
    )
    const saved = state.requests.find((request) => request.method === 'save')
    assert.equal(saved.params.path, '/tmp/project.fd')
    assert.equal(saved.params.expectedHash, 'existing-hash')
  } finally {
    await state.dispose()
  }
})
test('Save As appends .fd to a dotted name and confirms overwriting the appended target', async () => {
  const state = await host()
  try {
    const dotted = path.join(state.root, 'Release v1.2')
    const normalized = `${dotted}.fd`
    state.documents.set(normalized, { old: true })
    state.save.push({ canceled: false, filePath: dotted })
    state.messages.push({ response: 0 })
    const cancelled = await state.invoke('save', { documentJson: '{"name":"new"}', saveAs: true })
    assert.equal(cancelled.status, 'cancelled')
    assert.equal(state.requests.filter(request => request.method === 'save').length, 0)
    assert.equal(state.prompts.at(-1).message.includes('Release v1.2.fd'), true)
    state.save.push({ canceled: false, filePath: dotted })
    state.messages.push({ response: 1 })
    const saved = await state.invoke('save', { documentJson: '{"name":"new"}', saveAs: true })
    assert.equal(saved.status, 'ok')
    assert.equal(saved.displayName, 'Release v1.2.fd')
    assert.equal(state.requests.findLast(request => request.method === 'save').params.path, normalized)
  } finally {
    await state.dispose()
  }
})
test('source Save, Revert and reveal resolve only the accepted disk file and fail closed', async () => {
  const state = await host()
  try {
    state.documents.set('/tmp/project.fd', { old: true })
    // A file capability must come from an accepted native open.
    const unknown = '00000000-0000-4000-8000-000000000001'
    assert.equal((await state.invoke('source-save', { handle: unknown, documentJson: '{"name":"x"}' })).code, 'SOURCE_UNAVAILABLE')
    assert.equal((await state.invoke('source-open', { handle: unknown })).code, 'SOURCE_UNAVAILABLE')
    assert.equal((await state.invoke('source-reveal', { handle: unknown })).code, 'SOURCE_UNAVAILABLE')

    state.open.push({ canceled: false, filePaths: ['/tmp/project.fd'] })
    const opened = await state.invoke('open')
    assert.equal((await state.invoke('source-reveal', { handle: opened.handle })).code, 'SOURCE_UNAVAILABLE')
    assert.equal((await state.invoke('document-accept', { handle: opened.handle })).status, 'ok')

    const saved = await state.invoke('source-save', { handle: opened.handle, documentJson: '{"name":"disk"}' })
    assert.equal(saved.status, 'ok')
    assert.equal(saved.displayName, 'project.fd')
    const write = state.requests.findLast(request => request.method === 'save')
    assert.equal(write.params.path, '/tmp/project.fd')
    assert.equal(write.params.expectedHash, 'opened-hash')
    assert.deepEqual(state.documents.get('/tmp/project.fd'), { name: 'disk' })
    // Explicit Save writes in place; it never opens a destination dialog.
    assert.equal(state.save.length, 0)

    state.openedDocument = { name: 'on disk' }
    const reverted = await state.invoke('source-open', { handle: opened.handle })
    assert.equal(reverted.status, 'ok')
    assert.equal(JSON.parse(reverted.documentJson).name, 'on disk')
    assert.notEqual(reverted.handle, opened.handle)
    assert.equal((await state.invoke('source-reveal', { handle: reverted.handle })).code, 'SOURCE_UNAVAILABLE')

    await state.invoke('source-reveal', { handle: opened.handle })
    assert.deepEqual(state.revealed, ['/tmp/project.fd'])

    // Renderers cannot add a path to either request.
    assert.equal((await state.invoke('source-save', { handle: opened.handle, path: '/tmp/evil.fd', documentJson: '{}' })).status, 'error')

    // A file changed outside the app is a reported conflict, not a write.
    state.saveFailure = 'CONFLICT'
    const conflicted = await state.invoke('source-save', { handle: opened.handle, documentJson: '{"name":"later"}' })
    assert.equal(conflicted.status, 'conflict')
    assert.equal(conflicted.code, 'CONFLICT')
    assert.deepEqual(state.documents.get('/tmp/project.fd'), { name: 'disk' })
  } finally { await state.dispose() }
})

test('native file opening publishes the same document across the off-thread decode boundary', async () => {
  const state = await host()
  try {
    const file = path.join(state.root, 'drawing.fd')
    const document = {
      name: '设计',
      width: 10.625,
      fdCompatibility: { contractVersion: 1, requiredCapabilities: [], extensions: { 'com.example/metadata': { note: '' } } },
    }
    const metadata = document.fdCompatibility.extensions['com.example/metadata']
    const baseBytes = Buffer.byteLength(JSON.stringify({
      id: 'test-response', ok: true, result: { path: file, hash: 'opened-hash', document },
    }))
    for (const frameBytes of [SQLITE_OFFTHREAD_BYTES - 1, SQLITE_OFFTHREAD_BYTES, SQLITE_OFFTHREAD_BYTES + 1]) {
      metadata.note = 'a'.repeat(frameBytes - baseBytes)
      state.openedDocument = document
      state.open.push({ canceled: false, filePaths: [file] })
      const opened = await state.invoke('open')
      assert.equal(opened.status, 'ok')
      assert.equal(opened.documentJson, JSON.stringify(document), `frameBytes=${frameBytes}`)
    }
    assert.equal((await state.invoke('open')).status, 'cancelled')
    state.openFailure = 'INVALID_DOCUMENT'
    state.open.push({ canceled: false, filePaths: [file] })
    const corrupt = await state.invoke('open')
    assert.equal(corrupt.status, 'error')
    assert.equal(corrupt.code, 'INVALID_DOCUMENT')
    assert.equal(corrupt.handle, undefined)
  } finally { await state.dispose() }
})

test('catalog, pending file and recovery publish documents decoded by the real worker', async () => {
  const state = await host()
  try {
    const directory = path.join(state.root, 'project')
    const file = path.join(directory, 'drawing.fd')
    await mkdir(directory)
    await writeFile(file, '{}')
    const document = { name: 'Large drawing', notes: 'a'.repeat(SQLITE_OFFTHREAD_BYTES) }
    state.openedDocument = document

    state.open.push({ canceled: false, filePaths: [directory] })
    const selected = await state.invoke('catalog-select')
    assert.equal(selected.status, 'ok')
    const directoryHandle = selected.directory.directoryHandle
    assert.equal((await state.invoke('catalog-scan', { directoryHandle })).status, 'ok')
    const fromCatalog = await state.invoke('catalog-open', { directoryHandle, fileId: 'file-1' })

    state.electron.app.emit('open-file', { preventDefault() {} }, file)
    const pending = await state.invoke('open-pending')

    state.recoveries.set('snapshot', { recoveryId: 'snapshot', name: document.name, updatedAt: 1, hash: 'snapshot-hash', document })
    state.messages.push({ response: 0 })
    const recovery = await state.invoke('recovery-read')
    assert.equal(recovery.handle, undefined)
    assert.equal(typeof recovery.recoveryHandle, 'string')

    for (const [name, result] of [['catalog', fromCatalog], ['pending', pending], ['recovery', recovery]]) {
      assert.equal(result.status, 'ok', name)
      assert.equal(result.documentJson, JSON.stringify(document), name)
    }
  } finally { await state.dispose() }
})

test('recovery writes allow file saves and fence workspace and recovery transitions', async () => {
  const state = await host()
  let release
  try {
    state.open.push({ canceled: false, filePaths: ['/tmp/active.fd'] })
    const current = await state.invoke('open')
    assert.equal((await state.invoke('document-accept', { handle: current.handle })).status, 'ok')
    state.recoveryWriteWait = new Promise(resolve => { release = resolve })
    const write = state.invoke('recovery-write', { handle: current.handle, documentJson: '{}' })
    await state.waitFor(() => state.requests.some(r => r.method === 'recovery.write'))

    state.save.push({ canceled: false, filePath: '/tmp/active-copy.fd' })
    const saved = await state.invoke('save', { handle: current.handle, documentJson: '{"name":"active"}' })
    assert.equal(saved.status, 'ok')
    assert.equal((await state.invoke('workspace-root-default')).code, 'BUSY')
    assert.equal((await state.invoke('recovery-read')).code, 'BUSY')

    // A trusted submission can still become obsolete while waiting for its lane.
    const stale = state.invoke('recovery-write', { handle: current.handle, documentJson: '{}' })
    const contents = state.window.webContents
    const frame = contents.mainFrame
    contents.mainFrame = { ...frame }
    release()
    assert.equal((await write).status, 'ok')
    assert.equal((await stale).status, 'error')
    assert.equal(state.requests.filter(r => r.method === 'recovery.write').length, 1)
  } finally {
    release?.()
    await state.dispose()
  }
})

test('accepted active capability survives many cancelled renderer-open replacements', async () => {
  const state = await host()
  try {
    state.open.push({ canceled: false, filePaths: ['/tmp/active.fd'] })
    const current = await state.invoke('open')
    assert.equal((await state.invoke('document-accept', { handle: current.handle })).status, 'ok')
    for (let n = 0; n < 40; n++) {
      state.open.push({ canceled: false, filePaths: [`/tmp/cancelled-${n}.fd`] })
      assert.equal((await state.invoke('open')).status, 'ok')
    }
    assert.equal(
      (await state.invoke('recovery-write', { handle: current.handle, documentJson: '{}' })).status,
      'ok',
    )
    assert.equal(state.requests.findLast(request => request.method === 'recovery.write').params.sourcePath, '/tmp/active.fd')
    // An opened .fd saves in place. Save As still cannot replace that source.
    assert.equal(
      (await state.invoke('save', { handle: current.handle, documentJson: '{"name":"active"}' }))
        .status,
      'ok',
    )
    assert.equal(
      state.requests.find((request) => request.method === 'save').params.path,
      '/tmp/active.fd',
    )
    state.save.push({ canceled: false, filePath: '/tmp/active.fd' })
    assert.equal((await state.invoke('save', { handle: current.handle, documentJson: '{"name":"active"}', saveAs: true })).status, 'error')
    state.save.push({ canceled: false, filePath: '/tmp/active-copy.fd' })
    assert.equal(
      (await state.invoke('save', { handle: current.handle, documentJson: '{"name":"copy"}', saveAs: true })).status,
      'ok',
    )
    assert.equal(
      state.requests.findLast((request) => request.method === 'save').params.path,
      '/tmp/active-copy.fd',
    )
    assert.equal(
      (await state.invoke('recovery-write', { handle: current.handle, documentJson: '{}' })).status,
      'ok',
    )
  } finally {
    await state.dispose()
  }
})
test('large recovery writes use the off-thread frame and preserve the last admitted snapshot on invalid input', async () => {
  const state = await host()
  try {
    const document = { name: '恢复 🧪', values: [0.1, 1e-20], preserved: '画板'.repeat(12_000) }
    const documentJson = JSON.stringify(document)
    assert.equal((await state.invoke('recovery-write', { documentJson })).status, 'ok')
    assert.equal(state.framedRequest, 'recovery.write')
    const persisted = state.requests.findLast(request => request.method === 'recovery.write').params
    assert.deepEqual(persisted.document, document)
    assert.equal(persisted.sourcePath, null)
    assert.equal(persisted.sourceHash, null)
    assert.equal((await state.invoke('recovery-write', { documentJson: '[' + ' '.repeat(40_000) + ']' })).status, 'error')
    assert.equal(state.requests.filter(request => request.method === 'recovery.write').length, 1)
    assert.deepEqual(state.recoveries.get(persisted.recoveryId).document, document)
    const nextDocument = { ...document, name: '后续恢复' }
    const documentDeflate = deflateSync(JSON.stringify(nextDocument))
    assert.equal((await state.invoke('recovery-write', { documentDeflate })).status, 'ok')
    assert.deepEqual(state.recoveries.get(persisted.recoveryId).document, nextDocument)
    assert.equal((await state.invoke('recovery-write', { documentDeflate, documentJson })).status, 'error')
    assert.equal((await state.invoke('recovery-write', { documentDeflate: Uint8Array.of(0) })).status, 'error')
    assert.equal(state.requests.filter(request => request.method === 'recovery.write').length, 2)
    assert.deepEqual(state.recoveries.get(persisted.recoveryId).document, nextDocument)
  } finally {
    await state.dispose()
  }
})

test('recovery adoption works at full quota and retains source unless cleanup names approved token', async () => {
  const state = await host()
  try {
    for (let n = 0; n < 16; n++)
      state.recoveries.set(`snapshot-${n}`, {
        recoveryId: `snapshot-${n}`,
        name: `Design ${n}`,
        updatedAt: n,
        hash: `hash-${n}`,
        document: { name: `Design ${n}` },
      })
    state.messages.push({ response: 0 })
    const restored = await state.invoke('recovery-read')
    assert.equal(restored.status, 'ok')
    assert.equal(restored.handle, undefined)
    assert.equal(
      (await state.invoke('recovery-accept', { recoveryHandle: restored.recoveryHandle })).status,
      'ok',
    )
    assert.equal(state.requests.filter((request) => request.method === 'recovery.write').length, 0)
    // A stale adoption followed by saving the previous canvas must not delete the source.
    assert.equal((await state.invoke('recovery-clear')).status, 'ok')
    assert.equal(state.recoveries.size, 16)
    assert.equal(
      (await state.invoke('recovery-clear', { recoveryHandle: restored.recoveryHandle })).status,
      'ok',
    )
    assert.equal(state.recoveries.has('snapshot-15'), false)
    assert.equal(state.recoveries.size, 15)
  } finally {
    await state.dispose()
  }
})
test('#5939 single-snapshot recovery dialog omits Next, shows metadata, and discards after confirmation', async () => {
  const state = await host()
  try {
    assert.equal((await state.invoke('set-interface-locale', 'en')).status, 'ok')
    state.recoveries.set('only', {
      recoveryId: 'only', name: 'Only design',
      updatedAt: Date.UTC(2026, 0, 2, 3, 4, 5),
      hash: 'only-hash', sourcePath: '/tmp/source.fd', document: { name: 'Only design' },
    })
    state.messages.push({ response: 1 }, { response: 1 })
    const result = await state.invoke('recovery-read')
    assert.equal(result.status, 'cancelled')
    assert.equal(state.recoveries.size, 0)
    const prompt = state.prompts.find(item => item.title === desktopText.en.recoverTitle)
    assert.ok(prompt)
    assert.deepEqual(prompt.buttons, [desktopText.en.recoverCopy, desktopText.en.discardSnapshot, desktopText.en.cancel])
    assert.equal(prompt.buttons.includes(desktopText.en.nextSnapshot), false)
    assert.match(prompt.detail, /Snapshot 1 of 1/)
    assert.match(prompt.detail, /Saved at:/)
    assert.match(prompt.detail, /\/tmp\/source\.fd/)
    assert.ok(state.prompts.some(item => item.title === desktopText.en.discardSnapshotTitle))
  } finally { await state.dispose() }
})

test('#5939 each document owns an independent recovery snapshot slot', async () => {
  const state = await host()
  try {
    assert.equal((await state.invoke('recovery-write', { documentId: 'doc-a', documentJson: '{"name":"A"}' })).status, 'ok')
    assert.equal((await state.invoke('recovery-write', { documentId: 'doc-b', documentJson: '{"name":"B"}' })).status, 'ok')
    const writes = state.requests.filter(request => request.method === 'recovery.write')
    assert.equal(writes.length, 2)
    const [a, b] = writes.map(request => request.params.recoveryId)
    assert.notEqual(a, b)
    assert.equal(state.recoveries.size, 2)
    assert.equal((await state.invoke('recovery-write', { documentId: 'doc-a', documentJson: '{"name":"A2"}' })).status, 'ok')
    assert.equal(state.requests.filter(request => request.method === 'recovery.write').at(-1).params.recoveryId, a)
    assert.equal((await state.invoke('recovery-clear', { documentId: 'doc-a' })).status, 'ok')
    assert.equal(state.recoveries.has(a), false)
    assert.equal(state.recoveries.has(b), true)
    assert.equal(state.recoveries.size, 1)
  } finally { await state.dispose() }
})

test('#5939 externally deleted bound .fd publishes a visible missing-file notice', async () => {
  const state = await host()
  const file = path.join(state.root, 'deleted.fd')
  await writeFile(file, '{}')
  try {
    state.open.push({ canceled: false, filePaths: [file] })
    const opened = await state.invoke('open')
    assert.equal(opened.status, 'ok')
    state.filePollError = Object.assign(new Error('File does not exist'), { code: 'NOT_FOUND' })
    // Remove the real file so the fs watcher (or 2s poll fallback) publishes.
    await rm(file)
    await state.waitFor(() => state.sent.some(([channel, payload]) =>
      channel === 'design-desktop:file-access' && payload?.handle === opened.handle && payload?.missing === true))
    const notice = state.sent.find(([channel, payload]) => channel === 'design-desktop:file-access' && payload?.handle === opened.handle && payload?.missing === true)[1]
    assert.equal(notice.readonly, false)
  } finally { await state.dispose() }
})

test('main rejects forged iframe sender and arbitrary path-bearing IPC before sidecar IO', async () => {
  const state = await host()
  try {
    const before = state.requests.length
    await assert.rejects(
      state.invoke('open', undefined, {
        sender: state.window.webContents,
        senderFrame: { url: 'design-app://app/index.html' },
      }),
    )
    assert.equal(
      (await state.invoke('save', { path: '/etc/passwd', documentJson: '{}' })).status,
      'error',
    )
    assert.equal(state.requests.length, before)
  } finally {
    await state.dispose()
  }
})

test('close replies are correlated and stale approvals never close a newer request', async () => {
  const state = await host()
  try {
    state.window.close()
    const first = state.sent.at(-1)[1].requestId
    assert.deepEqual(await state.invoke('close-response', { requestId: 'stale', allow: true }), {
      accepted: false,
    })
    assert.deepEqual(await state.invoke('close-response', { requestId: first, allow: false }), {
      accepted: true,
    })
    state.window.close()
    const second = state.sent.at(-1)[1].requestId
    assert.notEqual(first, second)
    assert.deepEqual(await state.invoke('close-response', { requestId: first, allow: true }), {
      accepted: false,
    })
    assert.deepEqual(await state.invoke('close-response', { requestId: second, allow: false }), {
      accepted: true,
    })
  } finally {
    await state.dispose()
  }
})
test('Markdown exports require a local editor blob with the Markdown MIME type', async () => {
  const state = await host()
  try {
    let saveOptions, blocked = 0
    let mime = 'text/html'
    const item = Object.assign(new EventEmitter(), {
      getFilename: () => 'specification.md',
      getURL: () => 'blob:design-app://app/1234-abcd',
      getInitiatorOrigin: () => 'design-app://app',
      getTotalBytes: () => 48,
      getMimeType: () => mime,
      setSaveDialogOptions: value => { saveOptions = value },
    })
    const event = { preventDefault() { blocked++ } }
    state.session.emit('will-download', event, item, state.window.webContents)
    assert.equal(blocked, 1)
    assert.equal(saveOptions, undefined)
    mime = 'text/markdown; charset=utf-8'
    state.session.emit('will-download', event, item, {})
    assert.equal(blocked, 2)
    state.session.emit('will-download', event, item, state.window.webContents)
    assert.equal(blocked, 2)
    assert.equal(saveOptions.defaultPath, 'specification.md')
    assert.deepEqual(saveOptions.filters[0].extensions, ['md'])
  } finally { await state.dispose() }
})

test('only own-window known Blob exports reach a native save dialog, with byte bound', async () => {
  const state = await host()
  try {
    const item = new EventEmitter()
    let blocked = 0
    let cancelled = false
    let options
    Object.assign(item, {
      getFilename: () => 'drawing.svg',
      getURL: () => 'blob:design-app://app/1234-abcd',
      getReceivedBytes: () => 65 * 1024 * 1024,
      getTotalBytes: () => 1024,
      getInitiatorOrigin: () => 'design-app://app',
      setSaveDialogOptions(value) {
        options = value
      },
      cancel() {
        cancelled = true
      },
    })
    state.session.emit(
      'will-download',
      {
        preventDefault() {
          blocked++
        },
      },
      item,
      {},
    )
    assert.equal(blocked, 1)
    assert.equal(options, undefined)
    state.session.emit(
      'will-download',
      {
        preventDefault() {
          blocked++
        },
      },
      item,
      state.window.webContents,
    )
    assert.equal(blocked, 1)
    assert.equal(options.defaultPath, 'drawing.svg')
    item.getFilename = () => 'board.svgz'
    state.session.emit(
      'will-download',
      {
        preventDefault() {
          blocked++
        },
      },
      item,
      state.window.webContents,
    )
    assert.equal(blocked, 1)
    assert.equal(options.defaultPath, 'board.svgz')
    item.getFilename = () => 'board.fig'
    state.session.emit(
      'will-download',
      {
        preventDefault() {
          blocked++
        },
      },
      item,
      state.window.webContents,
    )
    assert.equal(blocked, 1)
    assert.equal(options.defaultPath, 'board.fig')
    item.getFilename = () => 'drawing.svg'
    item.emit('updated')
    assert.equal(cancelled, true)
    item.getURL = () => 'https://evil.example/script.svg'
    state.session.emit(
      'will-download',
      {
        preventDefault() {
          blocked++
        },
      },
      item,
      state.window.webContents,
    )
    assert.equal(blocked, 2)
    item.getURL = () => 'blob:design-app://app/1234-abcd'
    item.getFilename = () => 'script.sh'
    state.session.emit(
      'will-download',
      {
        preventDefault() {
          blocked++
        },
      },
      item,
      state.window.webContents,
    )
    assert.equal(blocked, 3)
    item.getFilename = () => 'document.fd'
    state.session.emit(
      'will-download',
      {
        preventDefault() {
          blocked++
        },
      },
      item,
      state.window.webContents,
    )
    assert.equal(blocked, 4)
    item.getFilename = () => 'drawing.svg'
    item.getInitiatorOrigin = () => 'https://evil.example'
    state.session.emit(
      'will-download',
      {
        preventDefault() {
          blocked++
        },
      },
      item,
      state.window.webContents,
    )
    assert.equal(blocked, 5)
    item.getInitiatorOrigin = () => 'design-app://app'
    item.getTotalBytes = () => 65 * 1024 * 1024
    state.session.emit(
      'will-download',
      {
        preventDefault() {
          blocked++
        },
      },
      item,
      state.window.webContents,
    )
    assert.equal(blocked, 6)
    item.getTotalBytes = () => 0
    state.session.emit(
      'will-download',
      {
        preventDefault() {
          blocked++
        },
      },
      item,
      state.window.webContents,
    )
    assert.equal(blocked, 7)
  } finally {
    await state.dispose()
  }
})

test('the Figma close accelerator offers the tab before the window, and quit can supersede it', async () => {
  const state = await host({ platform: 'darwin' })
  try {
    await state.invoke('renderer-ready')
    const close = state.menu.find(item => item.label === '文件').submenu.find(item => item.accelerator === 'CmdOrCtrl+W')
    close.click(close, state.window)
    const [channel, tab] = state.sent.at(-1)
    assert.equal(channel, 'design-desktop:close-request')
    assert.equal(tab.intent, 'tab')
    assert.equal(state.closeCalls, 0)
    state.window.close()
    const [, windowRequest] = state.sent.at(-1)
    assert.notEqual(windowRequest.requestId, tab.requestId)
    assert.equal(windowRequest.intent, undefined)
    assert.deepEqual(await state.invoke('close-response', { requestId: tab.requestId, allow: false }), { accepted: false })
    assert.deepEqual(await state.invoke('close-response', { requestId: windowRequest.requestId, allow: false }), { accepted: true })
    assert.equal(state.closeCalls, 1)
  } finally {
    await state.dispose()
  }
})

for (const response of [0, 1]) {
  test(`stale native fallback response ${response} cannot settle a newer close request`, async () => {
    const state = await host()
    try {
      let resolve
      state.messages.push(
        new Promise((done) => {
          resolve = done
        }),
      )
      state.window.close()
      const first = state.sent.at(-1)[1].requestId
      state.timers.at(-1)()
      await state.invoke('close-response', { requestId: first, allow: false })
      state.window.close()
      const second = state.sent.at(-1)[1].requestId
      resolve({ response })
      await new Promise((done) => setImmediate(done))
      assert.equal(state.closeCalls, 2)
      assert.deepEqual(await state.invoke('close-response', { requestId: second, allow: false }), {
        accepted: true,
      })
    } finally {
      await state.dispose()
    }
  })
}
for (const response of [0, 1, 2]) {
  test(`mixed corrupt recovery remains visible with valid snapshot choice ${response}`, async () => {
    const state = await host()
    try {
      assert.equal((await state.invoke('set-interface-locale', 'en')).status, 'ok')
      state.recoveryIssues.push({ message: 'Corrupt snapshot' })
      state.recoveries.set('valid', {
        recoveryId: 'valid',
        name: 'Older design',
        updatedAt: 1,
        hash: 'valid-hash',
        document: { name: 'Older design' },
      })
      state.messages.push({ response })
      const result = await state.invoke('recovery-read')
      assert.equal(result.status, response === 0 ? 'ok' : 'cancelled')
      assert.match(state.prompts[0].detail, /1 recovery file.*could not be read/i)
      assert.match(state.prompts[0].detail, /preserved/i)
      assert.equal(
        state.requests.some(({ method }) => method === 'recovery.remove'),
        false,
      )
      assert.equal(state.recoveries.size, 1)
    } finally {
      await state.dispose()
    }
  })
}

test('native fallback only settles its live owning window', async () => {
  const state = await host()
  try {
    let resolve
    state.messages.push(
      new Promise((done) => {
        resolve = done
      }),
    )
    state.window.close()
    state.timers.at(-1)()
    state.window.destroyed = true
    resolve({ response: 1 })
    await new Promise((done) => setImmediate(done))
    assert.equal(state.closeCalls, 1)
  } finally {
    await state.dispose()
  }
})
for (const response of [0, 1]) {
  test(`current native fallback response ${response} is honored`, async () => {
    const state = await host()
    try {
      state.messages.push({ response })
      state.window.close()
      const requestId = state.sent.at(-1)[1].requestId
      state.timers.at(-1)()
      await new Promise((done) => setImmediate(done))
      assert.equal(state.closeCalls, response === 1 ? 2 : 1)
      assert.deepEqual(await state.invoke('close-response', { requestId, allow: true }), {
        accepted: false,
      })
    } finally {
      await state.dispose()
    }
  })
}

test('catalog selection exposes opaque grant and replacement revokes document authority', async () => {
  const state = await host()
  try {
    const directory = path.join(state.root, 'project')
    await mkdir(directory)
    await writeFile(path.join(directory, 'drawing.fd'), '{}')
    state.open.push({ canceled: false, filePaths: [directory] })
    const selected = await state.invoke('catalog-select')
    assert.equal(selected.status, 'ok')
    assert.equal(selected.directory.path, undefined)
    const directoryHandle = selected.directory.directoryHandle
    assert.equal((await state.invoke('catalog-scan', { directoryHandle })).status, 'ok')
    const opened = await state.invoke('catalog-open', { directoryHandle, fileId: 'file-1' })
    assert.equal(opened.status, 'ok')
    assert.equal(state.requests.at(-1).params.directoryId, 'directory-1')
    const before = state.requests.length
    assert.equal((await state.invoke('catalog-open', { directoryHandle, fileId: 'file-1', path: '/etc/passwd' })).status, 'error')
    assert.equal(state.requests.length, before)
    await rename(directory, directory + '-old')
    await mkdir(directory)
    const revoked = await state.invoke('save', { handle: opened.handle, documentJson: '{}' })
    assert.equal(revoked.code, 'DIRECTORY_RESELECT')
    assert.equal(state.requests.length, before)
    assert.equal((await state.invoke('catalog-scan', { directoryHandle })).code, 'DIRECTORY_RESELECT')
    assert.equal((await state.invoke('recovery-write', { handle: opened.handle, documentJson: '{}' })).status, 'ok')
    state.save.push({ canceled: false, filePath: path.join(state.root, 'rescued.fd') })
    assert.equal((await state.invoke('save', { handle: opened.handle, documentJson: '{}', saveAs: true })).status, 'ok')
    const rescued = state.requests.findLast((request) => request.method === 'save')
    assert.equal(rescued.params.directoryId, undefined)
  } finally { await state.dispose() }
})

test('accepted catalog document keeps its root grant through sixteen later folder selections', async () => {
  const state = await host()
  try {
    const activePath = path.join(state.root, 'active-project')
    await mkdir(activePath)
    await writeFile(path.join(activePath, 'drawing.fd'), '{}')
    state.open.push({ canceled: false, filePaths: [activePath] })
    const selected = await state.invoke('catalog-select')
    const directoryHandle = selected.directory.directoryHandle
    await state.invoke('catalog-scan', { directoryHandle })
    const opened = await state.invoke('catalog-open', { directoryHandle, fileId: 'file-1' })
    assert.equal((await state.invoke('document-accept', { handle: opened.handle })).status, 'ok')
    for (let index = 0; index < 16; index++) {
      const next = path.join(state.root, `next-project-${index}`)
      await mkdir(next)
      state.open.push({ canceled: false, filePaths: [next] })
      assert.equal((await state.invoke('catalog-select')).status, 'ok')
    }
    assert.equal((await state.invoke('recovery-write', { handle: opened.handle, documentJson: '{}' })).status, 'ok')
    assert.equal(state.requests.findLast(request => request.method === 'recovery.write').params.sourcePath, path.join(activePath, 'drawing.fd'))
    const saved = await state.invoke('save', { handle: opened.handle, documentJson: '{}' })
    assert.equal(saved.status, 'ok')
    assert.equal(state.requests.at(-1).params.path, path.join(activePath, 'drawing.fd'))
    assert.equal(state.requests.at(-1).params.directoryId, 'directory-1')
  } finally { await state.dispose() }
})


test('native clipboard keeps selected graph and readable text in one write', async () => {
  const state = await host()
  try {
    const graph = JSON.stringify({format:'forma-nodes',version:1,document:{name:'fixture'}})
    assert.deepEqual(await state.invoke('clipboard-write', {forma:graph,text:'Shape & text'}), {status:'ok'})
    assert.equal(state.clipboardText, 'Shape & text')
    assert.ok(state.clipboardItems[0].types.includes('web application/x-forma-nodes-v1'))
    assert.equal(await(await state.clipboardItems[0].getType('web application/x-forma-nodes-v1')).text(),graph)
    const read = await state.invoke('clipboard-read')
    assert.equal(read.forma,graph);assert.equal(read.text,'Shape & text')
    assert.equal((await state.invoke('clipboard-write',{text:'x',path:'/private'})).status,'error')
  } finally { await state.dispose() }
})

test('workspace bridge rejects paths, invalid revisions and untrusted senders before IPC', async () => {
  const state = await host()
  try {
    for (const [method, request] of [
      ['workspace-open',{id:'doc',path:'/private'}],
      ['workspace-nodes',{id:randomUUID(),revision:1,nodeIds:[]}],
      ['workspace-nodes',{id:randomUUID(),revision:1,nodeIds:[randomUUID()],path:'/file'}],
      ['workspace-nodes',{id:randomUUID(),revision:1,nodeIds:['*']}],
      ['workspace-nodes',{id:randomUUID(),revision:1,nodeIds:['..']}],
      ['workspace-nodes',{id:randomUUID(),revision:1,nodeIds:['../layer']}],
      ['workspace-nodes',{id:randomUUID(),revision:1,nodeIds:['layer/x']}],
      ['workspace-nodes',{id:randomUUID(),revision:1,nodeIds:['a'.repeat(129)]}],
      ['workspace-nodes',{id:randomUUID(),revision:1,nodeIds:Array(129).fill(randomUUID())}],
      ['workspace-open',{id:'x'.repeat(40)}],
      ['workspace-commit',{documentJson:'{}',expectedRevision:0,mutationId:'m'}],
      ['workspace-commit',{documentJson:'{}',expectedRevision:null,mutationId:''}],
      ['workspace-commit',{documentJson:'{}',expectedRevision:1,mutationId:'x'.repeat(129)}],
      ['workspace-commit',{documentJson:'{}',expectedRevision:1,mutationId:'bad.id'}],
      ['workspace-trash',{id:'doc',expectedRevision:1.5,mutationId:'m'}],
      ['workspace-restore',{id:'doc',revision:-1,expectedRevision:1,mutationId:'m'}],
      ['workspace-list',{includeDeleted:'all'}],
      ['fonts-read',{id:'font',path:'/private'}],
      ['fonts-read',{id:'f'.repeat(63)}],
    ]) {
      const before=state.requests.length
      assert.equal((await state.invoke(method,request)).status,'error')
      assert.equal(state.requests.length,before)
    }
    const validId = randomUUID()
    const nodeIds = [randomUUID(), randomUUID()]
    const projected = await state.invoke('workspace-nodes', { id:validId, revision:2, nodeIds })
    assert.equal(projected.status, 'ok')
    assert.deepEqual(Object.keys(projected.nodes), nodeIds)
    const opaqueIds = ['fig-1-2', '1:3']
    const opaque = await state.invoke('workspace-nodes', { id:validId, revision:2, nodeIds: opaqueIds })
    assert.equal(opaque.status, 'ok')
    assert.deepEqual(Object.keys(opaque.nodes), opaqueIds)
    const labelled = await state.invoke('workspace-label-revision', { id:validId, revision:1, title:'v1' })
    assert.equal(labelled.status, 'ok')
    const labelRequest = state.requests.at(-1)
    assert.equal(labelRequest.method, 'workspace.labelRevision')
    assert.equal(typeof labelRequest.params.sessionId, 'string')
    assert.match(labelRequest.params.sessionId, /^[0-9a-f-]{36}$/)
    const milestone = await state.invoke('workspace-create-milestone', {
      documentJson: JSON.stringify({ id: validId, name: 'Milestone' }), expectedRevision: null, mutationId: 'm1', title: 'v1',
    })
    assert.equal(milestone.status, 'ok')
    const milestoneRequest = state.requests.at(-1)
    assert.equal(milestoneRequest.method, 'workspace.createMilestone')
    assert.equal(milestoneRequest.params.sessionId, labelRequest.params.sessionId)
    assert.equal((await state.invoke('workspace-open',{id:validId})).status,'ok')
    assert.equal(state.requests.findLast(request => request.method === 'workspace.open').params.id, validId)
    await assert.rejects(state.invoke('workspace-list', undefined, {sender:state.window.webContents,senderFrame:{url:'design-app://app/index.html'}}),/Untrusted/)
    assert.equal((await state.invoke('text-command','exec')).status,'error')
    assert.equal((await state.invoke('text-command','copy')).status,'ok')
    assert.equal(state.textCommand,'copy')
    assert.equal((await state.invoke('text-command','delete')).status,'ok')
    assert.equal(state.textCommand,'delete')
    assert.equal((await state.invoke('workspace-reveal', { path: '/tmp/secret' })).status, 'error')
    assert.deepEqual(state.revealed, [])
    assert.equal((await state.invoke('workspace-reveal')).status, 'ok')
    assert.equal(state.revealed.length, 1)
    assert.equal(state.revealed[0].includes('secret'), false)
    assert.ok(state.revealed[0] === state.root || state.revealed[0].startsWith(state.root + path.sep))
  } finally { await state.dispose() }
})

test('Finder files arriving before ready are bounded opaque reads and are consumed only after acceptance', async () => {
  const state = await host({ startupFiles: ['https://evil.example/design.fd', 'relative.fd', '/tmp/first.fd', '/tmp/first.fd', '/tmp/second.fd'] })
  try {
    assert.equal(state.requests.some(request => request.method === 'open'), false)
    assert.equal((await state.invoke('open-pending', { path: '/tmp/other.fd' })).status, 'error')
    const first = await state.invoke('open-pending')
    assert.equal(first.displayName, 'first.fd'); assert.equal(first.pendingCount, 1)
    assert.equal(first.path, undefined)
    const again = await state.invoke('open-pending')
    assert.equal(again.displayName, 'first.fd', 'Cancelled renderer replacement keeps the same Finder item')
    assert.equal(state.recent.length, 0)
    await state.invoke('document-accept', { handle: first.handle })
    assert.deepEqual(state.recent, ['/tmp/first.fd'])
    const second = await state.invoke('open-pending')
    assert.equal(second.displayName, 'second.fd'); assert.equal(second.pendingCount, 0)
    await state.invoke('document-accept', { handle: second.handle })
    assert.deepEqual(await state.invoke('open-pending'), { status: 'cancelled' })
  } finally { await state.dispose() }
})

test('Finder queue retains only sixteen unique native files and reports overflow', async () => {
  const state = await host({ startupFiles: Array.from({ length: 17 }, (_, index) => `/tmp/finder-${index}.fd`) })
  try {
    await state.waitFor(() => state.prompts.length > 0)
    assert.match(state.prompts[0].message, /16/)
    for (let index = 0; index < 16; index++) {
      const result = await state.invoke('open-pending')
      assert.equal(result.displayName, `finder-${index}.fd`)
      await state.invoke('document-accept', { handle: result.handle })
    }
    assert.equal((await state.invoke('open-pending')).status, 'cancelled')
  } finally { await state.dispose() }
})

test('macOS close keeps backend alive and Dock activation restores geometry with one protocol/download registration', async () => {
  const state = await host()
  try {
    const old = state.window
    old.bounds = { x: 77, y: 100, width: 1300, height: 850 }
    old.close()
    await state.invoke('close-response', { requestId: state.sent.at(-1)[1].requestId, allow: true })
    state.finishClose()
    assert.equal(state.stopCalls, 0); assert.equal(state.quitCalls, 0)
    state.electron.app.emit('activate')
    state.electron.app.emit('activate')
    await state.waitFor(() => state.windows.length === 2)
    assert.deepEqual(state.window.bounds, old.bounds)
    assert.equal(state.protocolRegistrations, 1)
    assert.equal(state.session.listenerCount('will-download'), 1)
    assert.equal(state.window.options.webPreferences.sandbox, true)
    assert.equal(state.window.options.webPreferences.v8CacheOptions, 'bypassHeatCheck')
    await assert.rejects(state.invoke('open-pending', undefined, { sender: old.webContents, senderFrame: old.webContents.mainFrame }), /Untrusted/)
  } finally { await state.dispose() }
})

test('CmdQ honors cancelled close and only stops backend after an approved later quit', async () => {
  const state = await host()
  try {
    let prevented = 0
    state.electron.app.emit('before-quit', { preventDefault() { prevented++ } })
    await state.invoke('close-response', { requestId: state.sent.at(-1)[1].requestId, allow: false })
    assert.equal(prevented, 1); assert.equal(state.stopCalls, 0)
    state.window.close()
    await state.invoke('close-response', { requestId: state.sent.at(-1)[1].requestId, allow: true })
    state.finishClose()
    assert.equal(state.stopCalls, 0, 'Cancelling CmdQ also cancels its application-wide quit intent')
    state.electron.app.emit('activate')
    await state.waitFor(() => state.windows.length === 2)
    state.electron.app.emit('before-quit', { preventDefault() { prevented++ } })
    await state.invoke('close-response', { requestId: state.sent.at(-1)[1].requestId, allow: true })
    state.finishClose()
    await state.waitFor(() => state.quitCalls === 1)
    assert.equal(state.stopCalls, 1)
  } finally { await state.dispose() }
})

test('non-macOS last-window close still shuts down the owned backend', async () => {
  const state = await host({ platform: 'linux' })
  try {
    state.window.close()
    await state.invoke('close-response', { requestId: state.sent.at(-1)[1].requestId, allow: true })
    state.finishClose()
    await state.waitFor(() => state.quitCalls === 1)
    assert.equal(state.stopCalls, 1)
  } finally { await state.dispose() }
})

test('native file received with no window survives reopening and invalid file never reaches backend', async () => {
  const state = await host()
  try {
    state.window.close()
    await state.invoke('close-response', { requestId: state.sent.at(-1)[1].requestId, allow: true })
    state.finishClose()
    state.electron.app.emit('open-file', { preventDefault() {} }, '/tmp/readme.txt')
    state.electron.app.emit('open-file', { preventDefault() {} }, '/tmp/finder-reopen.fd')
    await state.waitFor(() => state.windows.length === 2)
    const result = await state.invoke('open-pending')
    assert.equal(result.displayName, 'finder-reopen.fd')
    assert.equal(state.requests.filter(request => request.method === 'open').length, 1)
  } finally { await state.dispose() }
})

test('display removal constrains a normal window to the remaining visible work area', async () => {
  const state = await host({ savedWindow: { version: 1, bounds: { x: 4000, y: -2000, width: 3000, height: 1900 }, maximized: false, fullscreen: false } })
  try {
    assert.deepEqual(state.window.bounds, state.displays[0].workArea)
    state.window.bounds = { x: -1500, y: 30, width: 1300, height: 800 }
    state.screen.emit('display-removed')
    assert.deepEqual(state.window.bounds, { x: 0, y: 30, width: 1300, height: 800 })
  } finally { await state.dispose() }
})

test('font listing is shared across repeated requests and invalidated by a changed source read', async () => {
  const state = await host()
  try {
    const first = await state.invoke('fonts-list')
    assert.deepEqual(await state.invoke('fonts-list'), first)
    assert.equal(state.requests.filter(request => request.method === 'fonts.list').length, 1)
    state.fontChanged = true
    assert.equal((await state.invoke('fonts-read', { id: 'a'.repeat(64) })).code, 'FONT_CHANGED')
    await state.invoke('fonts-list')
    assert.equal(state.requests.filter(request => request.method === 'fonts.list').length, 2)
  } finally { await state.dispose() }
})

test('fonts-read preserves the extracted face buffer index and source collection identity (#4453)', async () => {
  const state = await host()
  try {
    const id = 'b'.repeat(64)
    state.fontRead = {
      font: { id, family: 'PingFang SC', style: 'Medium', postscript: 'PingFangSC-Medium', index: 3, sourceIndex: 3 },
      data: 'AA==', index: 0, sourceIndex: 3, extracted: true,
    }
    const read = await state.invoke('fonts-read', { id })
    assert.equal(read.status, 'ok')
    assert.equal(read.index, 0)
    assert.equal(read.sourceIndex, 3)
    assert.equal(read.extracted, true)
    assert.equal(read.font.id, id)
    assert.equal(read.font.index, 3)
    assert.deepEqual(state.requests.findLast(request => request.method === 'fonts.read').params, { id })
  } finally { await state.dispose() }
})

test('a partial font listing is continued before it reaches the TTL cache', async () => {
  const state = await host()
  try {
    state.fontPartialOnce = true
    const complete = await state.invoke('fonts-list')
    assert.equal(complete.complete, true)
    assert.equal(state.requests.filter(request => request.method === 'fonts.list').length, 2)
    assert.deepEqual(await state.invoke('fonts-list'), complete)
    assert.equal(state.requests.filter(request => request.method === 'fonts.list').length, 2)
  } finally { await state.dispose() }
})

test('font refresh bypasses the listing TTL and restarts the backend scan', async () => {
  const state = await host()
  try {
    await state.invoke('fonts-list')
    assert.equal(state.requests.filter(request => request.method === 'fonts.list').length, 1)
    const refreshed = await state.invoke('fonts-refresh')
    assert.equal(refreshed.status, 'ok')
    const calls = state.requests.filter(request => request.method === 'fonts.list')
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[1].params, { fresh: true })
  } finally { await state.dispose() }
})

test('queued font refreshes coalesce behind an active scan without blocking the latest request', async () => {
  const state = await host()
  let release
  let timer
  state.fontScanWait = new Promise(resolve => { release = resolve })
  const calls = () => state.requests.filter(request => request.method === 'fonts.list')
  try {
    const active = state.invoke('fonts-list')
    await state.waitFor(() => calls().length === 1)
    assert.equal(calls().length, 1)
    const superseded = state.invoke('fonts-refresh')
    const latest = state.invoke('fonts-refresh')
    release()
    const [first, second, third] = await Promise.race([
      Promise.all([active, superseded, latest]),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Queued font refreshes did not settle')), 2000)
      }),
    ])
    assert.equal(third.status, 'ok')
    assert.deepEqual(first, third)
    assert.deepEqual(second, third)
    assert.deepEqual(calls().map(call => call.params), [{}, { fresh: true }])
  } finally {
    clearTimeout(timer)
    release()
    await state.dispose()
  }
})

test('fonts-list continuation forwards scanId and open-external-link validates URLs fail-closed (#2656, #2682)', async () => {
  const state = await host()
  try {
    state.fontPartialOnce = true
    const listed = await state.invoke('fonts-list')
    assert.equal(listed.status, 'ok')
    const calls = state.requests.filter(request => request.method === 'fonts.list')
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[1].params, { scanId: 'scan-1' })

    const okHttps = await state.invoke('open-external-link', { url: 'https://example.com/proto?x=1' })
    assert.equal(okHttps.status, 'ok')
    assert.equal(okHttps.url, 'https://example.com/proto?x=1')
    const okMail = await state.invoke('open-external-link', { url: 'MAILTO:design@example.com' })
    assert.equal(okMail.status, 'ok')
    assert.deepEqual(state.openedExternal, ['https://example.com/proto?x=1', 'mailto:design@example.com'])

    for (const unsafe of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'https://@@@@/evil',
      'https://evil.com:999999/phish',
      'https://evil.com/\u202emoc.elgoog',
    ]) {
      const rejected = await state.invoke('open-external-link', { url: unsafe })
      assert.equal(rejected.status, 'error', unsafe)
      assert.equal(rejected.code, 'INVALID_EXTERNAL_URL', unsafe)
    }
    assert.equal(state.openedExternal.length, 2)
  } finally { await state.dispose() }
})

test('native commands after last-window close wait for the new renderer handshake', async () => {
  const state = await host()
  try {
      assert.equal((await state.invoke('set-interface-locale', 'en')).status, 'ok')
    state.window.close()
    await state.invoke('close-response', { requestId: state.sent.at(-1)[1].requestId, allow: true })
    state.finishClose()
    const file = state.menu.find(item => item.label === 'File')
    state.sent.length = 0
    file.submenu.find(item => item.label === 'New').click()
    await state.waitFor(() => state.windows.length === 2)
    assert.equal(state.sent.length, 0)
    await state.invoke('renderer-ready')
  state.startupPrompts = state.prompts.splice(0)
  state.startupRequests = state.requests.splice(0)
  state.startupStopCalls = state.stopCalls
  state.stopCalls = 0
    assert.deepEqual(state.sent, [['design-desktop:command', 'new']])
    await state.invoke('renderer-ready')
  state.startupPrompts = state.prompts.splice(0)
  state.startupRequests = state.requests.splice(0)
  state.startupStopCalls = state.stopCalls
  state.stopCalls = 0
    assert.equal(state.sent.length, 1, 'Repeated ready notifications do not replay native commands')
  } finally { await state.dispose() }
})

test('native Open with no window asks first, then opens the FD through the Finder acceptance queue', async () => {
  const state = await host()
  try {
    assert.equal((await state.invoke('set-interface-locale', 'en')).status, 'ok')
    state.window.close()
    await state.invoke('close-response', { requestId: state.sent.at(-1)[1].requestId, allow: true })
    state.finishClose()
    state.sent.length = 0
    const open = state.menu.find(item => item.label === 'File').submenu.find(item => item.label === 'Open…')
    state.open.push({ canceled: true, filePaths: [] })
    open.click()
    await state.waitFor(() => state.open.length === 0)
    assert.equal(state.windows.length, 1, 'Cancelling did not create an editor window')
    state.open.push({ canceled: false, filePaths: ['/tmp/menu-reopen.fd'] })
    open.click()
    await state.waitFor(() => state.windows.length === 2)
    assert.deepEqual(state.sent, [])
    assert.equal((await state.invoke('renderer-ready')).status, 'ok')
    assert.deepEqual(state.sent, [['design-desktop:command', 'openPending']])
    const opened = await state.invoke('open-pending')
    assert.equal(opened.status, 'ok')
    assert.equal(opened.displayName, 'menu-reopen.fd')
    assert.equal((await state.invoke('document-accept', { handle: opened.handle })).status, 'ok')
    assert.equal((await state.invoke('open-pending')).status, 'cancelled')
    state.sent.length = 0
    open.click()
    assert.deepEqual(state.sent, [['design-desktop:command', 'open']])
  } finally { await state.dispose() }
})

test('invalid Finder input reports failure without blocking the next item, while backend failure preserves retry', async () => {
  const state = await host({ startupFiles: ['/tmp/invalid.fd', '/tmp/valid.fd'] })
  try {
    state.openFailure = 'BACKEND_UNAVAILABLE'
    assert.equal((await state.invoke('open-pending')).status, 'error')
    state.openFailure = undefined
    assert.equal((await state.invoke('open-pending')).displayName, 'invalid.fd')
    state.openFailure = 'INVALID_DOCUMENT'
    assert.equal((await state.invoke('open-pending')).status, 'error')
    state.openFailure = undefined
    assert.equal((await state.invoke('open-pending')).displayName, 'valid.fd')
  } finally { await state.dispose() }
})

test('#6214 permission and size failures advance the Finder queue instead of blocking later files', async () => {
  for (const code of ['EACCES', 'ENOENT', 'TOO_LARGE', 'DOCUMENT_RESOURCE_LIMIT', 'SKETCH_ARCHIVE_TOO_LARGE']) {
    const state = await host({ startupFiles: ['/tmp/blocked.fd', '/tmp/valid.fd'] })
    try {
      state.openFailure = code
      const failed = await state.invoke('open-pending')
      assert.equal(failed.status, 'error', code)
      assert.equal(failed.code, code)
      state.openFailure = undefined
      const next = await state.invoke('open-pending')
      assert.equal(next.status, 'ok', code)
      assert.equal(next.displayName, 'valid.fd', code)
      assert.equal((await state.invoke('document-accept', { handle: next.handle })).status, 'ok')
      assert.equal((await state.invoke('open-pending')).status, 'cancelled')
    } finally { await state.dispose() }
  }
})

test('#6214 an unreadable native import reports EACCES once and does not block the next Finder file', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const state = await host()
  const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-6214-queue-')))
  try {
    const blocked = path.join(outside, 'blocked.sketch')
    const valid = path.join(outside, 'valid.svg')
    await writeFile(blocked, 'not-readable')
    await writeFile(valid, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')
    await chmod(blocked, 0)
    const emitOpenFile = filePath => {
      let prevented = false
      state.electron.app.emit('open-file', { preventDefault() { prevented = true } }, filePath)
      assert.equal(prevented, true)
    }
    emitOpenFile(blocked)
    emitOpenFile(valid)
    const failed = await state.invoke('open-pending-import')
    assert.equal(failed.status, 'error')
    assert.equal(failed.code, 'EACCES')
    const next = await state.invoke('open-pending-import')
    assert.equal(next.status, 'ok')
    assert.equal(next.displayName, 'valid.svg')
    assert.equal(next.kind, 'import')
    assert.deepEqual(await state.invoke('open-pending-import'), { status: 'cancelled' })
  } finally {
    await chmod(path.join(outside, 'blocked.sketch'), 0o600).catch(() => {})
    await rm(outside, { recursive: true, force: true })
    await state.dispose()
  }
})


test('native PNG clipboard validates dimensions and bit depth before replacing clipboard contents', async () => {
  const state=await host()
  try {
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64')
    const data=bytes=>'data:image/png;base64,'+bytes.toString('base64')
    assert.equal((await state.invoke('clipboard-write',{image:data(png)})).status,'ok')
    assert.deepEqual(state.clipboardDecoded,png)
    assert.equal((await state.invoke('clipboard-read')).image,data(png))
    const saved=state.clipboardImage
    const huge=Buffer.from(png);huge.writeUInt32BE(16385,16)
    assert.equal((await state.invoke('clipboard-write',{image:data(huge)})).status,'error')
    const hdr=Buffer.from(png);hdr[24]=16
    assert.equal((await state.invoke('clipboard-write',{image:data(hdr)})).status,'error')
    assert.equal((await state.invoke('clipboard-write',{image:'data:image/jpeg;base64,AAAA'})).status,'error')
    assert.equal(state.clipboardImage,saved)
  } finally {await state.dispose()}
})

test('Sketch inspection uses only native selection and cannot replace the Forma canvas or leak paths', async () => {
  const state = await host()
  const sketchDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-sketch-inspect-')))
  try {
    const nativeSketch = path.join(sketchDir, 'native.sketch')
    await writeFile(nativeSketch, 'sketch-fixture')
    const rejected = await state.invoke('sketch-inspect', { path: '/untrusted/secret.sketch' })
    assert.equal(rejected.status, 'error')
    assert.equal(state.requests.filter(r => r.method === 'sketch.inspect').length, 0)
    state.open.push({ canceled: false, filePaths: [nativeSketch] })
    const result = await state.invoke('sketch-inspect')
    assert.equal(result.status, 'ok')
    assert.equal(result.owner.kernel_id, 'sketch')
    assert.equal(result.displayName, 'native.sketch')
    assert.equal(result.editable, false); assert.equal(result.renderable, false)
    assert.equal(result.path, undefined); assert.equal(result.documentJson, undefined); assert.equal(result.handle, undefined)
    assert.equal(state.documents.size, 0)
    const before = state.requests.length
    state.open.push({ canceled: true, filePaths: [] })
    assert.equal((await state.invoke('sketch-inspect')).status, 'cancelled')
    assert.equal(state.requests.length, before)
    state.sketchResult = p => ({ owner: { kernel_id: 'sketch', document_schema: 'future', document_id: p.documentId, session_epoch: p.sessionEpoch }, pageCount: 1, layerCount: 1, editable: false, renderable: false })
    state.open.push({ canceled: false, filePaths: [nativeSketch] })
    assert.equal((await state.invoke('sketch-inspect')).status, 'error')
  } finally { await rm(sketchDir, { recursive: true, force: true }); await state.dispose() }
})


test('the Windows window flushes placement before starting the normal close', async () => {
  const state = await host({ platform: 'win32' })
  try {
    const bounds = { x: 45, y: 54, width: 1100, height: 740 }
    state.window.setBounds(bounds)
    let refused = 0
    const query = { preventDefault() { refused++ } }
    state.window.emit('query-session-end', query)
    assert.deepEqual(JSON.parse(readFileSync(path.join(state.root, 'window-state-v1.json'), 'utf8')).bounds, bounds)
    state.window.emit('query-session-end', query)
    assert.equal(refused, 1)
    assert.equal(state.closeCalls, 1)
  } finally { await state.dispose() }
})

for (const platform of ['darwin', 'win32', 'linux']) {
  test(`${platform}: registered input handler protects IME and consumes repeat before native menu dispatch`, async () => {
    const state = await host({ platform })
    try {
      await state.invoke('renderer-ready')
  state.startupPrompts = state.prompts.splice(0)
  state.startupRequests = state.requests.splice(0)
  state.startupStopCalls = state.stopCalls
  state.stopCalls = 0; state.sent = []
      const mod = platform === 'darwin' ? { meta: true, control: false } : { meta: false, control: true }
      let prevented = 0
      const emit = extra => state.window.webContents.emit('before-input-event', { preventDefault() { prevented++ } }, { type: 'keyDown', key: 'd', alt: false, shift: false, ...mod, ...extra })
      emit({}); emit({ isAutoRepeat: true }); emit({ isComposing: true })
      assert.deepEqual(state.sent, [['design-desktop:command', 'duplicate']]); assert.equal(prevented, 2); assert.equal(state.ignoreMenuShortcuts, true)
      emit({ control: true, meta: true }); assert.equal(state.sent.length, 1)
      emit({ key: 'z' }); assert.deepEqual(state.sent.at(-1), ['design-desktop:command', 'undo']); assert.equal(state.ignoreMenuShortcuts, false)
    } finally { await state.dispose() }
  })
}

for (const platform of ['darwin', 'win32', 'linux']) {
  test(`${platform}: native paste-over-selection menu is distinct from paste-in-place and replacement`, async () => {
    const state = await host({ platform })
    try {
      assert.equal((await state.invoke('set-interface-locale', 'en')).status, 'ok')
      const edit = state.menu.find(item => item.label === 'Edit').submenu
      const over = edit.find(item => item.label === 'Paste Over Selection')
      const inPlace = edit.find(item => item.label === 'Paste in Place')
      const replace = edit.find(item => item.label === 'Paste to Replace')
      const paste = edit.find(item => item.label === 'Paste')
      assert.ok(over, 'Paste Over Selection must be available in the native Edit menu')
      assert.equal(over.accelerator, 'CmdOrCtrl+Shift+V')
      assert.equal(inPlace.accelerator, undefined, 'Paste in Place must not compete for Shift+Mod+V')
      assert.equal(replace.accelerator, 'CmdOrCtrl+Shift+R')
      assert.equal(paste.accelerator, 'CmdOrCtrl+V')
      const menuItems = items => items.flatMap(item => [item, ...menuItems(item.submenu || [])])
      assert.deepEqual(menuItems(state.menu).filter(item => item.accelerator === 'CmdOrCtrl+Shift+V'), [over])
      state.sent = []
      for (const item of [over, inPlace, replace, paste]) item.click()
      const center = state.menu.find(item => item.label === 'View').submenu.find(item => item.label === 'Center Selection')
      assert.equal(center.accelerator, undefined, 'Renderer retains profile-specific center-selection keys')
      center.click()
      assert.deepEqual(state.sent, ['paste-over-selection', 'paste-in-place', 'paste-to-replace', 'paste', 'center-selection'].map(command => ['design-desktop:command', command]))
      assert.equal(state.handlers.has('design-desktop:command'), false, 'No arbitrary renderer command IPC is exposed')
      assert.equal(state.pageZoom, 1)
    } finally { await state.dispose() }
  })
  test(`${platform}: registered paste-over-selection shortcut forwards once and preserves IME and repeat suppression`, async () => {
    const state = await host({ platform })
    try {
      state.sent = []
      const mod = platform === 'darwin' ? { meta: true, control: false } : { meta: false, control: true }
      let prevented = 0
      const emit = extra => state.window.webContents.emit('before-input-event', { preventDefault() { prevented++ } }, {
        type: 'keyDown', key: 'v', code: 'KeyV', alt: false, shift: true, ...mod, ...extra,
      })
      emit({})
      assert.deepEqual(state.sent, [['design-desktop:command', 'paste-over-selection']])
      assert.equal(prevented, 1)
      emit({ isAutoRepeat: true })
      assert.equal(state.ignoreMenuShortcuts, true)
      assert.equal(prevented, 2)
      for (const extra of [{ isComposing: true }, { keyCode: 229 }, { key: 'Dead' }, { key: 'Process' }]) {
        emit(extra)
        assert.equal(state.ignoreMenuShortcuts, true)
      }
      for (const extra of [{ type: 'keyUp' }, { control: true, meta: true }]) emit(extra)
      assert.equal(state.sent.length, 1)
      assert.equal(prevented, 2)
      emit({ alt: true })
      assert.equal(state.sent.length, 1)
      assert.equal(prevented, 2)
      emit({ key: 'r', code: 'KeyR' })
      assert.deepEqual(state.sent.at(-1), ['design-desktop:command', 'paste-to-replace'])
      assert.equal(prevented, 3)
      emit({})
      assert.equal(state.sent.at(-1)[1], 'paste-over-selection')
      assert.equal(state.ignoreMenuShortcuts, false)
      assert.equal(prevented, 4)
    } finally { await state.dispose() }
  })
}

async function stageWorkspace(state, name = 'selected-workspace') {
  const selected = path.join(state.root, name)
  await mkdir(selected)
  state.open.push({ canceled: false, filePaths: [selected] })
  const result = await state.invoke('workspace-root-select')
  assert.equal(result.status, 'ok')
  return { selected, result }
}
async function savedWorkspace(state) {
  return JSON.parse(await readFile(path.join(state.root, 'workspace-selection-v1.json'), 'utf8'))
}

test('workspace startup explicitly chooses original default, proves both SQLite stores on the persistent backend, and preserves default backend paths', async () => {
  const state = await host()
  try {
    assert.equal(state.startupPrompts[0].title, '选择本地工作区')
    assert.ok(state.startupRequests.some(r => r.method === 'workspace.list'))
    assert.ok(state.startupRequests.some(r => r.method === 'catalog.list'))
    // Cold start spawns exactly one backend: no throwaway probe sidecar is
    // created or stopped before the persistent one.
    assert.equal(state.startupStopCalls, 0)
    assert.equal(state.backends.length, 1)
    assert.equal(state.backends[0].startupTimeoutMs, 150_000)
    assert.equal(state.backends.at(-1).workspaceDb, path.join(state.root, 'workspace-v1.sqlite3'))
    assert.equal(state.backends.at(-1).catalogDb, path.join(state.root, 'catalog-v1.sqlite3'))
    assert.equal((await state.invoke('workspace-root-status')).isDefault, true)
  } finally { await state.dispose() }
})

test('startup workspace backend error detail follows the saved interface locale', async () => {
  const previousArgv = process.argv
  const envKeys = ['FORMA_LOCAL_WORKSPACE_ROOT', 'FORMA_LOCAL_PRIMARY_PROFILE', 'FORMA_LOCAL_DOCUMENT_ID']
  const previousEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]))
  let state
  try {
    process.argv = [...previousArgv, '--local-peer=11111111-1111-4111-8111-111111111111']
    state = await host({
      workspaceFailure: 'WORKSPACE_INVALID',
      prepare: async root => {
        const primary = path.join(root, 'primary-profile')
        await mkdir(primary, { recursive: true })
        await writeFile(path.join(primary, 'interface-locale.txt'), 'en')
        process.env.FORMA_LOCAL_WORKSPACE_ROOT = root
        process.env.FORMA_LOCAL_PRIMARY_PROFILE = primary
        process.env.FORMA_LOCAL_DOCUMENT_ID = '22222222-2222-4222-8222-222222222222'
      },
    })
    await state.waitFor(() => state.prompts.some(prompt => prompt.title === desktopText.en.backendUnavailableTitle))
    const prompt = state.prompts.find(item => item.title === desktopText.en.backendUnavailableTitle)
    assert.equal(prompt.message, desktopText.en.backendUnavailableMessage)
    assert.equal(prompt.detail, 'The local document library could not be read. The original database was kept.')
    assert.equal(prompt.detail.includes('本机'), false)
  } finally {
    await state?.dispose()
    process.argv = previousArgv
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key]
      else process.env[key] = previousEnv[key]
    }
  }
})

test('#5975 peer windows keep user AI/MCP/skill/memory/knowledge, appearance, locale, recents and fonts in the shared primary profile', async () => {
  const previousArgv = process.argv
  const envKeys = ['FORMA_LOCAL_WORKSPACE_ROOT', 'FORMA_LOCAL_PRIMARY_PROFILE', 'FORMA_LOCAL_DOCUMENT_ID', 'FORMA_LOCAL_SOURCE_BINDING']
  const previousEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]))
  let state, primary, peerProfile
  try {
    process.argv = [...previousArgv, '--local-peer=33333333-3333-4333-8333-333333333333']
    state = await host({
      prepare: async root => {
        primary = path.join(root, 'primary-profile')
        await mkdir(primary, { recursive: true })
        process.env.FORMA_LOCAL_WORKSPACE_ROOT = root
        process.env.FORMA_LOCAL_PRIMARY_PROFILE = primary
        process.env.FORMA_LOCAL_DOCUMENT_ID = '44444444-4444-4444-8444-444444444444'
      },
    })
    peerProfile = state.paths.get('userData')
    assert.equal(path.dirname(peerProfile), state.root)
    assert.match(path.basename(peerProfile), /^local-window-/)
    assert.notEqual(peerProfile, primary)

    assert.equal((await state.invoke('appearance-set', 'dark')).status, 'ok')
    assert.equal((await state.invoke('set-interface-locale', 'en')).status, 'ok')
    assert.equal((await state.invoke('design-memory-add', { content: 'Remember shared memory', category: 'preference' })).status, 'ok')
    assert.equal((await state.invoke('design-knowledge-add', { title: 'Guide', content: 'Use 8px spacing.' })).status, 'ok')
    assert.equal((await state.invoke('design-skills-save', { name: 'custom-skill', title: 'Custom', description: 'Test skill', body: '# Body' })).status, 'ok')
    assert.equal((await state.invoke('external-mcp-upsert', { name: 'local-demo', command: process.execPath, args: ['-e', ''] })).status, 'ok')

    for (const name of [
      'interface-appearance-v1.json', 'interface-locale-v1.json', 'interface-locale.txt',
      'design-memory.json', 'design-knowledge.json', 'design-skills/custom-skill/SKILL.md', 'mcp.json',
    ]) {
      assert.ok((await stat(path.join(primary, name))).isFile(), `${name} must live in the shared primary profile`)
      await assert.rejects(stat(path.join(peerProfile, name.split('/')[0])), { code: 'ENOENT' }, `${name} must not be written into the disposable local-window profile`)
    }

    const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
    for (const [filename, pattern] of [
      ['design-agent-providers.json', /storePath: \(\) => path\.join\(sharedProfileRoot, 'design-agent-providers\.json'\)/],
      ['offline-font-pack', /offlineFontPackRoot: \(\) => path\.join\(sharedProfileRoot, 'offline-font-pack'\)/],
      ['recent-documents-v1.json', /filePath: process\.platform === 'darwin' \? undefined : path\.join\(sharedProfileRoot, 'recent-documents-v1\.json'\)/],
    ]) {
      assert.match(main, pattern, `${filename} must resolve under sharedProfileRoot`)
    }
  } finally {
    await state?.dispose()
    process.argv = previousArgv
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key]
      else process.env[key] = previousEnv[key]
    }
  }
})

test('native workspace stage and cancelled close never change the active or saved root', async () => {
  const state = await host()
  try {
    const { selected, result } = await stageWorkspace(state)
    assert.equal(state.backends.at(-1).workspaceDb, path.join(selected, '.futureox-workspace', 'workspace-v1.sqlite3'))
    assert.equal((await savedWorkspace(state)).kind, 'default')
    assert.equal((await state.invoke('workspace-root-activate', { selectionId: result.selectionId })).restarting, true)
    const requestId = state.sent.at(-1)[1].requestId
    assert.equal((await savedWorkspace(state)).kind, 'default')
    assert.deepEqual(await state.invoke('close-response', { requestId, allow: false }), { accepted: true })
    assert.equal(state.relaunchCalls, 0)
    assert.equal((await savedWorkspace(state)).kind, 'default')
    assert.equal((await state.invoke('workspace-root-status')).isDefault, true)
    assert.equal((await state.invoke('workspace-root-activate', { selectionId: result.selectionId })).status, 'error')
  } finally { await state.dispose() }
})

test('approved workspace switch saves pointer only after close handshake and relaunches after backend drains', async () => {
  const state = await host()
  try {
    const { selected, result } = await stageWorkspace(state)
    await state.invoke('workspace-root-activate', { selectionId: result.selectionId })
    assert.equal(state.relaunchCalls, 0)
    const requestId = state.sent.at(-1)[1].requestId
    assert.equal((await state.invoke('live-new-window', { id: '10000000-0000-0000-0000-000000000001' })).code, 'BUSY')
    assert.equal(state.children.length, 0)
    const [first, duplicate] = await Promise.all([
      state.invoke('close-response', { requestId, allow: true }),
      state.invoke('close-response', { requestId, allow: true }),
    ])
    assert.equal(first.accepted, true); assert.equal(duplicate.accepted, false)
    assert.equal(state.relaunchCalls, 1)
    assert.equal((await savedWorkspace(state)).rootPath, selected)
    // No backend replacement occurs in this process, even after native approval.
    assert.equal((await state.invoke('workspace-root-status')).isDefault, true)
    state.finishClose(); await state.waitFor(() => state.quitCalls === 1)
    assert.ok(state.stopCalls >= 3, 'Both probes and the original backend must stop')
  } finally { await state.dispose() }
})

test('workspace native relaunch failure rolls preference back and rejects close so renderer can resume', async () => {
  const state = await host()
  try {
    const { result } = await stageWorkspace(state)
    state.relaunchFailure = true
    await state.invoke('workspace-root-activate', { selectionId: result.selectionId })
    const requestId = state.sent.at(-1)[1].requestId
    assert.deepEqual(await state.invoke('close-response', { requestId, allow: true }), { accepted: false })
    assert.equal((await savedWorkspace(state)).kind, 'default')
    assert.equal(state.quitCalls, 0)
    assert.equal(state.closeCalls, 1, 'A failed restart must not permit the final native close')
    assert.equal(state.prompts.at(-1).title, '工作区未切换')
    assert.equal((await state.invoke('workspace-list')).status, 'ok')
  } finally { await state.dispose() }
})

test('root replacement while dirty-close decision is pending fails closed without changing preference', async () => {
  const state = await host()
  try {
    const { selected, result } = await stageWorkspace(state)
    await state.invoke('workspace-root-activate', { selectionId: result.selectionId })
    await rename(selected, `${selected}-moved`); await mkdir(selected)
    assert.deepEqual(await state.invoke('close-response', { requestId: state.sent.at(-1)[1].requestId, allow: true }), { accepted: false })
    assert.equal((await savedWorkspace(state)).kind, 'default')
    assert.equal(state.relaunchCalls, 0)
  } finally { await state.dispose() }
})

test('workspace selection refuses renderer paths and untrusted frames, cancellation is non-mutating', async () => {
  const state = await host()
  try {
    const before = state.backends.length
    assert.equal((await state.invoke('workspace-root-select', { path: state.root })).status, 'error')
    assert.equal((await state.invoke('workspace-root-default', { path: state.root })).status, 'error')
    assert.equal((await state.invoke('workspace-root-activate', { selectionId: 'forged', path: state.root })).status, 'error')
    await assert.rejects(state.invoke('workspace-root-status', undefined, { sender: state.window.webContents, senderFrame: { url: 'https://evil.example/' } }), /Untrusted/)
    assert.deepEqual(await state.invoke('workspace-root-select'), { status: 'cancelled' })
    assert.equal(state.backends.length, before)
    assert.equal((await savedWorkspace(state)).kind, 'default')
  } finally { await state.dispose() }
})

test('original default can be explicitly selected without restart and new peer window blocks staged switch', async () => {
  const state = await host()
  try {
    const original = await state.invoke('workspace-root-default')
    assert.equal(original.isDefault, true)
    assert.deepEqual(await state.invoke('workspace-root-activate', { selectionId: original.selectionId }), { status: 'ok', restarting: false })
    assert.equal(state.closeCalls, 0)
    const { result } = await stageWorkspace(state)
    assert.equal((await state.invoke('live-new-window', { id: '10000000-0000-0000-0000-000000000001' })).status, 'ok')
    assert.equal((await state.invoke('workspace-root-status')).canSwitch, false)
    assert.equal((await state.invoke('workspace-root-select')).code, 'WORKSPACE_ROOT_PEERS')
    assert.equal((await state.invoke('workspace-root-activate', { selectionId: result.selectionId })).code, 'WORKSPACE_ROOT_PEERS')
    assert.equal(state.closeCalls, 0)
    state.children[0].emit('exit')
    assert.equal((await state.invoke('workspace-root-status')).canSwitch, true)
  } finally { await state.dispose() }
})

test('target SQLite failure rejects stage and late target probe failure cancels approved close', async () => {
  const state = await host()
  try {
    const selected = path.join(state.root, 'broken-workspace'); await mkdir(selected)
    state.workspaceFailure = 'WORKSPACE_FUTURE_SCHEMA'
    state.open.push({ canceled: false, filePaths: [selected] })
    assert.equal((await state.invoke('workspace-root-select')).code, 'WORKSPACE_FUTURE_SCHEMA')
    assert.equal((await savedWorkspace(state)).kind, 'default')
    state.workspaceFailure = undefined
    const { result } = await stageWorkspace(state, 'valid-before-close')
    await state.invoke('workspace-root-activate', { selectionId: result.selectionId })
    state.workspaceFailure = 'WORKSPACE_INVALID'
    assert.deepEqual(await state.invoke('close-response', { requestId: state.sent.at(-1)[1].requestId, allow: true }), { accepted: false })
    assert.equal((await savedWorkspace(state)).kind, 'default')
    assert.equal(state.relaunchCalls, 0)
  } finally { await state.dispose() }
})


test('actual main binds MCP workspace callbacks to the same native root and close-transition guards as UI', async () => {
  const state = await host()
  try {
    const workspace = state.automationOptions.workspace
    assert.equal(typeof workspace.verifyRoot, 'function')
    assert.equal(workspace.getRoot().storagePath, state.root)
    assert.deepEqual(workspace.status(), await state.invoke('workspace-root-status'))
    await workspace.verifyRoot(workspace.getRoot())
    const selected = path.join(state.root, 'mcp-native-selection'); await mkdir(selected)
    state.open.push({ canceled: false, filePaths: [selected] })
    const staged = await workspace.select(false)
    assert.equal(staged.status, 'ok'); assert.equal((await savedWorkspace(state)).kind, 'default')
    assert.equal((await workspace.activate(staged.selectionId)).restarting, true)
    const requestId = state.sent.at(-1)[1].requestId
    state.open.push({ canceled: true, filePaths: [] })
    assert.throws(() => workspace.select(false), { code: 'BUSY' })
    assert.equal((await state.invoke('workspace-root-select')).code, 'BUSY')
    assert.equal(state.open.length, 1, 'Neither callback consumes the picker while closing')
    await state.invoke('close-response', { requestId, allow: false })
    assert.equal((await workspace.select(false)).status, 'cancelled')
    assert.equal((await savedWorkspace(state)).kind, 'default'); assert.equal(state.relaunchCalls, 0)
  } finally { await state.dispose() }
})

async function waitForDiagnosticFile(root, predicate = () => true) {
 const file = path.join(root, 'diagnostics', 'local-errors-v1.json')
 const deadline = Date.now() + 2000
 while (Date.now() < deadline) {
  try {
   const parsed = JSON.parse(await readFile(file, 'utf8'))
   if (predicate(parsed)) return parsed
  } catch {}
  await new Promise(resolve => setTimeout(resolve, 10))
 }
 throw new Error('Diagnostics file was not created')
}

async function withHostErrorLog(value, action) {
 const previous = process.env.CORE_HOST_ERROR_LOG
 if (value === undefined) delete process.env.CORE_HOST_ERROR_LOG
 else process.env.CORE_HOST_ERROR_LOG = value
 try { return await action() } finally {
  if (previous === undefined) delete process.env.CORE_HOST_ERROR_LOG
  else process.env.CORE_HOST_ERROR_LOG = previous
 }
}

test('diagnostics fixed-path IPC persists sanitized local records and rejects untrusted senders', async () => {
 await withHostErrorLog('1', async () => {
  const h = await host({ missingNativeRender: true })
  try {
   await waitForDiagnosticFile(h.root)
   const data = JSON.stringify({schema:1,dropped:0,records:[{time:Date.now(),component:'workspace',code:'STORAGE_ERROR',severity:'error',message:'private document',requestId:'token'}]})
   const write = await h.invoke('diagnostics-write', data)
   assert.equal(write.ok,true)
   const read = await h.invoke('diagnostics-read')
   assert.equal(read.ok,true);const records=JSON.parse(read.data).records
   assert.equal(records.length,2)
   assert.ok(records.some(row=>row.code==='STORAGE_ERROR'))
   assert.ok(records.some(row=>row.operation==='native-render-binary'))
   assert.ok(!read.data.includes('private'));assert.ok(!read.data.includes('token'))
   assert.equal((await h.invoke('diagnostics-write', 'broken')).status,'error')
   await assert.rejects(h.invoke('diagnostics-read', undefined, {sender:h.window.webContents,senderFrame:{url:'design-app://app/index.html'}}))
   if (process.platform !== 'win32') {
    assert.equal((await stat(path.join(h.root, 'diagnostics'))).mode & 0o777, 0o700)
    assert.equal((await stat(path.join(h.root, 'diagnostics', 'local-errors-v1.json'))).mode & 0o777, 0o600)
   }
  } finally { await h.dispose() }
 })
})

test('host diagnostics create no files and ignore IPC unless CORE_HOST_ERROR_LOG enables them (#5984)', async () => {
 await withHostErrorLog(undefined, async () => {
  const h = await host()
  try {
   await new Promise(resolve => setTimeout(resolve, 50))
   await assert.rejects(stat(path.join(h.root, 'diagnostics')), { code: 'ENOENT' })
   assert.equal((await h.invoke('diagnostics-write', JSON.stringify({schema:1,records:[]}))).ok, false)
   assert.equal((await h.invoke('diagnostics-read')).ok, false)
   h.sent = []
   h.window.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
   await new Promise(resolve => setTimeout(resolve, 50))
   await assert.rejects(stat(path.join(h.root, 'diagnostics')), { code: 'ENOENT' })
   assert.deepEqual(h.sent.filter(([channel]) => channel === 'design-desktop:diagnostics-record'), [])
  } finally { await h.dispose() }
 })
})

test('enabled host diagnostics map host warnings to warning, stay owner-only and avoid renderer double writes (#5984)', async () => {
 await withHostErrorLog('1', async () => {
  const h = await host({ missingNativeRender: true })
  try {
   const file = path.join(h.root, 'diagnostics', 'local-errors-v1.json')
   const state = await waitForDiagnosticFile(h.root)
   assert.equal(state.records.length, 1)
   assert.equal(state.records[0].operation, 'native-render-binary')
   assert.equal(state.records[0].severity, 'warning')
   if (process.platform !== 'win32') {
    assert.equal((await stat(path.join(h.root, 'diagnostics'))).mode & 0o777, 0o700)
    assert.equal((await stat(file)).mode & 0o777, 0o600)
   }
   h.sent = []
   h.messages.push({ response: 0 })
   h.window.webContents.emit('render-process-gone', {}, { reason: 'oom', exitCode: 9 })
   assert.deepEqual(h.sent.filter(([channel]) => channel === 'design-desktop:diagnostics-record'), [])
   const crashed = await waitForDiagnosticFile(h.root, data => data.records.length >= 2)
   assert.equal(crashed.records.length, 2)
   assert.equal(crashed.records[1].code, 'OUT_OF_MEMORY')
   h.window.webContents.emit('did-finish-load')
   await h.invoke('renderer-ready')
   h.electron.app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed', exitCode: 1 })
   const pushed = h.sent.filter(([channel]) => channel === 'design-desktop:diagnostics-record')
   assert.equal(pushed.length, 1)
   assert.equal(pushed[0][1].severity, 'error')
   assert.equal(pushed[0][1].code, 'GPU_CRASHED')
   await new Promise(resolve => setTimeout(resolve, 50))
   assert.equal(JSON.parse(await readFile(file, 'utf8')).records.length, 2)
   h.sent = []
   h.electron.app.emit('child-process-gone', {}, { type: 'Utility', reason: 'crashed', exitCode: 1 })
   const utility = h.sent.filter(([channel]) => channel === 'design-desktop:diagnostics-record')
   assert.equal(utility.length, 1)
   assert.equal(utility[0][1].code, 'UTILITY_CRASHED')
   assert.equal(utility[0][1].component, 'render')
   h.sent = []
   h.electron.app.emit('child-process-gone', {}, { type: 'Network', reason: 'crashed', exitCode: 1 })
   const network = h.sent.filter(([channel]) => channel === 'design-desktop:diagnostics-record')
   assert.equal(network.length, 1)
   assert.equal(network[0][1].code, 'NETWORK_CRASHED')
   h.sent = []
   h.electron.app.emit('child-process-gone', {}, { type: 'Utility', reason: 'clean-exit', exitCode: 0 })
   assert.deepEqual(h.sent.filter(([channel]) => channel === 'design-desktop:diagnostics-record'), [])
  } finally { await h.dispose() }
 })
})

test('diagnostics export preserves exportedAt, sanitizes records and writes atomically with owner-only mode (#5984)', async () => {
 const h = await host()
 try {
  const target = path.join(h.root, 'exported.json')
  h.save.push({ canceled: false, filePath: target })
  const payload = JSON.stringify({ schema: 1, exportedAt: 1700000000000, dropped: 2, records: [{ time: 1, severity: 'warn', component: 'desktop', code: 'HOST_ERROR', operation: 'window-state-save', message: 'secret', path: '/private' }] })
  assert.deepEqual(await h.invoke('diagnostics-export', payload), { status: 'ok', displayName: 'exported.json' })
  const text = await readFile(target, 'utf8')
  const parsed = JSON.parse(text)
  assert.deepEqual(Object.keys(parsed), ['schema', 'exportedAt', 'dropped', 'records'])
  assert.equal(parsed.exportedAt, 1700000000000)
  assert.equal(parsed.dropped, 2)
  assert.equal(parsed.records[0].severity, 'warning')
  assert.ok(!text.includes('secret')); assert.ok(!text.includes('/private'))
  if (process.platform !== 'win32') assert.equal((await stat(target)).mode & 0o777, 0o600)
  assert.deepEqual((await readdir(h.root)).filter(name => name.includes('exported.json') && name.endsWith('.tmp')), [])
  if (process.platform !== 'win32') {
   const victim = path.join(h.root, 'victim.json'); await writeFile(victim, 'keep')
   const link = path.join(h.root, 'link.json'); await symlink(victim, link)
   h.save.push({ canceled: false, filePath: link })
   assert.equal((await h.invoke('diagnostics-export', payload)).status, 'error')
   assert.equal(await readFile(victim, 'utf8'), 'keep')
  }
 } finally { await h.dispose() }
})

test('diagnostics writes merge across windows and preserve direct host crash records (#6135)', async () => {
 await withHostErrorLog('1', async () => {
  const h = await host({ missingNativeRender: true })
  try {
   await waitForDiagnosticFile(h.root)
   const file = path.join(h.root, 'diagnostics', 'local-errors-v1.json')
   const payload = id => JSON.stringify({ schema: 1, dropped: 0, records: [{ time: 1000, severity: 'error', component: 'workspace', code: 'STORAGE_ERROR', requestId: id }] })
   const idA = 'diag-1111111111111111-1', idB = 'diag-2222222222222222-2', idC = 'diag-3333333333333333-3'
   const [a, b] = await Promise.all([h.invoke('diagnostics-write', payload(idA)), h.invoke('diagnostics-write', payload(idB))])
   assert.deepEqual(a, { ok: true })
   assert.deepEqual(b, { ok: true })
   h.window.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
   const waitFor = async predicate => {
     const deadline = Date.now() + 2000
     while (Date.now() < deadline) {
       try { if (predicate(JSON.parse(await readFile(file, 'utf8')))) return } catch {}
       await new Promise(resolve => setTimeout(resolve, 10))
     }
     assert.ok(predicate(JSON.parse(await readFile(file, 'utf8'))), 'diagnostic file did not converge')
   }
   await waitFor(state => state.records.some(row => row.code === 'RENDERER_CRASHED'))
   assert.deepEqual(await h.invoke('diagnostics-write', payload(idC)), { ok: true })
   const merged = JSON.parse(await readFile(file, 'utf8'))
   for (const id of [idA, idB, idC]) assert.ok(merged.records.some(row => row.requestId === id))
   assert.ok(merged.records.some(row => row.code === 'RENDERER_CRASHED'))
  } finally { await h.dispose() }
 })
})

test('diagnostics export confirms replacing a file after appending .json (#6135)', async () => {
 const h = await host()
 try {
  const stem = path.join(h.root, 'report')
  const target = `${stem}.json`
  await writeFile(target, 'keep')
  const payload = JSON.stringify({ schema: 1, exportedAt: 1700000000000, dropped: 0, records: [{ time: 1, severity: 'warning', component: 'desktop', code: 'HOST_ERROR', operation: 'window-state-save' }] })
  h.save.push({ canceled: false, filePath: stem })
  h.messages.push({ response: 0 })
  const beforePrompts = h.prompts.length
  assert.deepEqual(await h.invoke('diagnostics-export', payload), { status: 'cancelled' })
  assert.equal(h.prompts.length, beforePrompts + 1)
  assert.equal(h.prompts.at(-1).message, desktopText['zh-CN'].exportReplaceMessage('report.json'))
  assert.equal(await readFile(target, 'utf8'), 'keep')
  h.save.push({ canceled: false, filePath: stem })
  h.messages.push({ response: 1 })
  assert.deepEqual(await h.invoke('diagnostics-export', payload), { status: 'ok', displayName: 'report.json' })
  const parsed = JSON.parse(await readFile(target, 'utf8'))
  assert.equal(parsed.exportedAt, 1700000000000)
  assert.equal(parsed.records[0].severity, 'warning')
 } finally { await h.dispose() }
})

test('uncaughtExceptionMonitor writes the fatal crash record synchronously (#6135)', async () => {
 await withHostErrorLog('1', async () => {
  const before = new Set(process.listeners('uncaughtExceptionMonitor'))
  const h = await host()
  try {
   const added = process.listeners('uncaughtExceptionMonitor').filter(listener => !before.has(listener))
   const fatal = added.find(listener => String(listener).includes('recordFatalSync'))
   assert.ok(fatal, 'main registered a synchronous fatal crash recorder')
   const file = path.join(h.root, 'diagnostics', 'local-errors-v1.json')
   fatal()
   const raw = readFileSync(file, 'utf8')
   const parsed = JSON.parse(raw)
   assert.ok(parsed.records.some(row => row.code === 'UNCAUGHT_ERROR'))
   assert.equal(raw.includes('/Users/'), false)
  } finally { await h.dispose() }
 })
})

test('host error log exposes a bounded read and export channel when enabled (#6135)', async () => {
 await withHostErrorLog('1', async () => {
  const h = await host({ missingNativeRender: true })
  try {
   await waitForDiagnosticFile(h.root)
   const read = await h.invoke('diagnostics-host-read')
   assert.equal(read.ok, true)
   const snapshot = JSON.parse(read.data)
   assert.equal(snapshot.schema, 1)
   assert.ok(snapshot.entries.some(entry => entry.operation === 'native-render-binary' && entry.severity === 'warning'))
   h.save.push({ canceled: false, filePath: path.join(h.root, 'host-export') })
   assert.deepEqual(await h.invoke('diagnostics-host-export'), { status: 'ok', displayName: 'host-export.json' })
   const exported = JSON.parse(await readFile(path.join(h.root, 'host-export.json'), 'utf8'))
   assert.ok(exported.exportedAt > 0)
   assert.ok(exported.entries.some(entry => entry.operation === 'native-render-binary'))
  } finally { await h.dispose() }
 })
 await withHostErrorLog(undefined, async () => {
  const h = await host()
  try {
   assert.deepEqual(await h.invoke('diagnostics-host-read'), { ok: false, error: { code: 'PERMISSION_DENIED' } })
   const exported = await h.invoke('diagnostics-host-export')
   assert.equal(exported.status, 'error')
   assert.equal(exported.code, 'PERMISSION_DENIED')
  } finally { await h.dispose() }
 })
})

test('render-process-gone offers reload recovery for every crash reason but not clean exit (#6135)', async () => {
 const h = await host()
 try {
  const zh = desktopText['zh-CN']
  const reasons = ['abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure']
  for (const reason of reasons) {
   h.window.webContents.emit('did-finish-load')
   h.messages.push({ response: 1 }, { response: 0 })
   const before = h.prompts.length
   h.window.webContents.emit('render-process-gone', {}, { reason, exitCode: 1 })
   await new Promise(resolve => setImmediate(resolve))
   assert.equal(h.prompts.length, before + 2, reason)
   assert.equal(h.prompts[before].title, reason === 'oom' ? zh.rendererOutOfMemoryTitle : zh.rendererCrashedTitle)
   assert.deepEqual(h.prompts[before].buttons, [zh.reload, zh.closeWindow])
   assert.deepEqual(h.prompts[before + 1].buttons, [zh.keepOpen, zh.closeWithoutSaving])
  }
  h.window.webContents.emit('did-finish-load')
  h.messages.push({ response: 0 })
  const beforeReload = h.prompts.length
  h.window.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.prompts.length, beforeReload + 1)
  assert.equal(h.reloadCalls, 1)
  h.window.webContents.emit('did-finish-load')
  const cleanPrompts = h.prompts.length
  h.window.webContents.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.prompts.length, cleanPrompts)
 } finally { await h.dispose() }
})

test('#6930 a crash during quit retires the close request and offers one reload instead of leaving a dead editor', async () => {
  const h = await host()
  try {
    const text = desktopText['zh-CN']
    h.electron.app.emit('before-quit', { preventDefault() {} })
    const requestId = h.sent.at(-1)[1].requestId
    assert.deepEqual(await h.invoke('close-acknowledge', { requestId, state: 'awaiting-user' }), { accepted: true })
    let answer
    h.messages.push(new Promise(resolve => { answer = resolve }))
    const crash = () => h.window.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 })
    crash()
    crash()
    assert.equal(h.prompts.length, 1)
    assert.deepEqual(h.prompts[0].buttons, [text.reload, text.closeWindow])
    assert.deepEqual(await h.invoke('close-response', { requestId, allow: true }), { accepted: false })
    answer({ response: 0 })
    await h.waitFor(() => h.reloadCalls === 1)
    assert.equal(h.quitCalls, 0)
    assert.equal(h.closeCalls, 1)
    assert.equal(h.requests.some(({ method }) => method === 'recovery.remove'), false)
    h.window.webContents.emit('did-finish-load')
    await h.invoke('renderer-ready')
    h.window.close()
    const next = h.sent.at(-1)
    assert.equal(next[0], 'design-desktop:close-request')
    assert.notEqual(next[1].requestId, requestId)
    assert.deepEqual(await h.invoke('close-response', { requestId: next[1].requestId, allow: false }), { accepted: true })
  } finally { await h.dispose() }
})

test('#6930 recovery during a workspace switch requires a fresh discard confirmation and cannot commit the old switch', async () => {
  const h = await host()
  try {
    const text = desktopText['zh-CN']
    const { result } = await stageWorkspace(h)
    await h.invoke('workspace-root-activate', { selectionId: result.selectionId })
    const requestId = h.sent.at(-1)[1].requestId
    assert.deepEqual(await h.invoke('close-acknowledge', { requestId, state: 'saving' }), { accepted: true })
    h.messages.push({ response: 1 }, { response: 0 })
    h.window.webContents.emit('render-process-gone', {}, { reason: 'oom', exitCode: 9 })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.prompts[0].title, text.rendererOutOfMemoryTitle)
    assert.deepEqual(h.prompts.map(prompt => prompt.buttons), [
      [text.reload, text.closeWindow], [text.keepOpen, text.closeWithoutSaving],
    ])
    assert.equal(h.prompts[1].cancelId, 0)
    assert.equal(h.closeCalls, 2)
    assert.equal(h.reloadCalls ?? 0, 0)
    assert.deepEqual(await h.invoke('close-response', { requestId, allow: true }), { accepted: false })
    h.messages.push({ response: 1 })
    h.window.close()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.closeCalls, 4)
    assert.equal(h.relaunchCalls, 0)
    assert.equal((await savedWorkspace(h)).kind, 'default')
  } finally { await h.dispose() }
})

test('#6930 a clean exit during close keeps the non-reloading fallback', async () => {
  const h = await host()
  try {
    const text = desktopText['zh-CN']
    h.window.close()
    h.messages.push({ response: 0 })
    h.window.webContents.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(h.prompts.map(prompt => prompt.buttons), [[text.keepOpen, text.closeWithoutSaving]])
    assert.equal(h.reloadCalls ?? 0, 0)
    assert.equal(h.closeCalls, 1)
  } finally { await h.dispose() }
})

test('#6930 a crash while reloading can retry, without stacking duplicate recovery prompts', async () => {
  const h = await host()
  try {
    const crash = () => h.window.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 })
    h.messages.push({ response: 0 }, { response: 0 })
    crash()
    crash()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.prompts.length, 1)
    assert.equal(h.reloadCalls, 1)
    // The replacement process exits before did-finish-load.
    crash()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.prompts.length, 2)
    assert.equal(h.reloadCalls, 2)
    assert.equal(h.closeCalls, 0)
  } finally { await h.dispose() }
})

test('#6930 a failed prompt permits retry and records only a fixed operation when logging is enabled', async () => {
  await withHostErrorLog('1', async () => {
    const h = await host()
    try {
      const crash = () => h.window.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 })
      h.messages.push(Promise.reject(new Error('private document path')))
      crash()
      await new Promise(resolve => setImmediate(resolve))
      const log = await h.invoke('diagnostics-host-read')
      assert.equal(log.data.includes('private document path'), false)
      assert.ok(JSON.parse(log.data).entries.some(row => row.operation === 'renderer-recovery'))
      assert.equal(h.closeCalls, 0)
      assert.equal(h.reloadCalls ?? 0, 0)
      h.messages.push({ response: 0 })
      crash()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(h.reloadCalls, 1)
    } finally { await h.dispose() }
  })
})

test('#6930 closing a crashed window confirms unsaved work without IPC to the dead renderer', async () => {
  const h = await host()
  try {
    const text = desktopText['zh-CN']
    h.messages.push({ response: 1 }, { response: 0 })
    h.window.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.prompts.length, 2)
    assert.deepEqual(h.prompts[1].buttons, [text.keepOpen, text.closeWithoutSaving])
    assert.equal(h.prompts[1].cancelId, 0)
    assert.equal(h.closeCalls, 1)
    assert.equal(h.sent.some(([ch]) => ch === 'design-desktop:close-request'), false)
    assert.equal(h.requests.some(({ method }) => method === 'recovery.remove'), false)
    h.messages.push({ response: 1 })
    h.window.close()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.closeCalls, 3, 'only explicit discard approves closing')
    assert.equal(h.prompts.length, 3)
  } finally { await h.dispose() }
})

test('#6930 late discard confirmation cannot close an editor that has since recovered', async () => {
  const h = await host()
  try {
    let confirm
    h.messages.push({ response: 1 }, new Promise(resolve => { confirm = resolve }))
    h.window.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.prompts.length, 2)
    h.window.webContents.emit('did-finish-load')
    await h.invoke('renderer-ready')
    confirm({ response: 1 })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.closeCalls, 1)
    h.window.close()
    assert.equal(h.sent.at(-1)[0], 'design-desktop:close-request')
  } finally { await h.dispose() }
})

for (const response of [0, 1]) {
  test(`#6930 stale recovery response ${response} cannot act on the replacement renderer`, async () => {
    const h = await host()
    try {
      let answer
      h.messages.push(new Promise(resolve => { answer = resolve }))
      h.window.webContents.emit('render-process-gone', {}, { reason: 'oom', exitCode: 9 })
      h.window.webContents.emit('did-finish-load')
      await h.invoke('renderer-ready')
      answer({ response })
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(h.reloadCalls ?? 0, 0)
      assert.equal(h.closeCalls, 0)
      h.window.close()
      assert.equal(h.sent.at(-1)[0], 'design-desktop:close-request')
    } finally { await h.dispose() }
  })
}

for (const platform of ['darwin', 'win32', 'linux']) {
  test(`${platform}: New Page menu has no profile-blind accelerator and Shift+Mod+N reaches renderer`, async () => {
    const state = await host({ platform })
    try {
      for (const locale of ['zh-CN', 'en']) {
        assert.equal((await state.invoke('set-interface-locale', locale)).status, 'ok')
        const chinese = locale === 'zh-CN'
        const file = state.menu.find(item => item.label === (chinese ? '文件' : 'File')).submenu
        const page = file.find(item => item.label === (chinese ? '新建页面' : 'New Page'))
        assert.ok(page)
        assert.equal(page.accelerator, undefined)
        assert.equal(file.find(item => item.label === (chinese ? '新建' : 'New')).accelerator, 'CmdOrCtrl+N')
        state.sent = []; page.click()
        assert.deepEqual(state.sent, [['design-desktop:command', 'new-page']])
        state.sent = []; let prevented = false
        const mod = platform === 'darwin' ? { meta: true, control: false } : { meta: false, control: true }
        state.window.webContents.emit('before-input-event', { preventDefault() { prevented = true } }, {
          type: 'keyDown', key: 'N', code: 'KeyN', alt: false, shift: true, ...mod,
        })
        assert.deepEqual(state.sent, []); assert.equal(prevented, false)
      }
    } finally { await state.dispose() }
  })
  test(`${platform}: actual main locale switching retains menu commands, shortcuts and document authority`, async () => {
    const state = await host({ platform })
    try {
      assert.ok(state.menu.find(item => item.label === '文件'), 'Default locale matches renderer Chinese default')
      const beforeRequests = state.requests.length
      const beforePrompts = state.prompts.length
      for (const locale of ['en', 'zh-CN', 'en']) {
        assert.deepEqual(await state.invoke('set-interface-locale', locale), { status: 'ok' })
        const chinese = locale === 'zh-CN'
        const file = state.menu.find(item => item.label === (chinese ? '文件' : 'File'))
        const edit = state.menu.find(item => item.label === (chinese ? '编辑' : 'Edit'))
        const save = file.submenu.find(item => item.label === (chinese ? '导出设计副本 (.fd)…' : 'Export design copy (.fd)…'))
        const exportAll = file.submenu.find(item => item.label === (chinese ? '导出图像 / 资产…' : 'Export…'))
        const exportPng = file.submenu.find(item => item.label === 'Export PNG @2x' || item.label === '导出 PNG @2x')
        assert.ok(exportAll && exportPng)
        const pasteLabel = chinese ? (platform === 'linux' ? '粘贴到所选图层上方\u00a0\u00a0' : '粘贴到所选图层上方') : 'Paste Over Selection'
        const paste = edit.submenu.find(item => item.label === pasteLabel)
        const settingsOwner = platform === 'darwin' ? state.menu.find(item => item.role === 'appMenu') : edit
        const settings = settingsOwner.submenu.find(item => item.label === (chinese ? '设置…' : 'Settings…'))
        assert.ok(settings)
        if (platform === 'darwin') assert.equal(edit.submenu.some(item => item.label === (chinese ? '设置…' : 'Settings…')), false)
        assert.equal(file.submenu.find(item => item.label === (chinese ? '编辑会自动保存' : 'Edits are saved automatically')).enabled, false)
        assert.equal(save.accelerator, undefined)
        assert.equal(paste.accelerator, 'CmdOrCtrl+Shift+V')
        // Settings stays in the native accelerator column right-aligned with the
        // other Edit rows and lets the renderer keep owning the chord (#3323).
        assert.equal(settings.accelerator, 'CmdOrCtrl+,')
        assert.equal(file.submenu.find(item => item.accelerator === 'CmdOrCtrl+W').label, chinese ? '关闭标签页' : 'Close Tab')
        assert.equal(file.submenu.find(item => item.accelerator === 'CmdOrCtrl+Shift+W').label, chinese ? '关闭窗口' : 'Close Window')
        state.sent = []; save.click(); exportAll.click(); exportPng.click(); paste.click(); settings.click()
        assert.deepEqual(state.sent, ['saveAs', 'export-all-assets', 'export-png', 'paste-over-selection', 'settings'].map(command => ['design-desktop:command', command]))
        assert.equal(state.pageZoom, 1)
      }
      assert.deepEqual(await state.invoke('set-interface-mode', 'sketch'), { status: 'ok' })
      const sketchFile = state.menu.find(item => item.label === 'File').submenu
      // Both layouts route ⌘W to the tab strip and ⇧⌘W to the window close handshake.
      assert.equal(sketchFile.find(item => item.label === 'Close Document').accelerator, 'CmdOrCtrl+W')
      assert.equal(sketchFile.find(item => item.label === 'Close Window').accelerator, 'CmdOrCtrl+Shift+W')
      assert.equal(sketchFile.find(item => item.label === 'Open Workspace Document…').accelerator, platform === 'darwin' ? 'Command+O' : 'CmdOrCtrl+O')
      assert.equal(sketchFile.find(item => item.label === 'Open…').accelerator, platform === 'darwin' ? 'Shift+Command+O' : 'CmdOrCtrl+Shift+O')
      const manualSave = sketchFile.find(item => item.label === 'Save')
      assert.equal(manualSave.accelerator, 'CmdOrCtrl+S')
      const duplicateDocument = sketchFile.find(item => item.label === 'Duplicate document')
      const exportCopy = sketchFile.find(item => item.label === 'Export design copy (.fd)…')
      assert.equal(duplicateDocument.accelerator, 'CmdOrCtrl+Shift+S')
      assert.equal(exportCopy.accelerator, 'Alt+Shift+CmdOrCtrl+S', 'Sketch Save As keeps Option+Shift+Cmd+S while layout switching uses Mod+Alt+Shift+L')
      state.sent = []; manualSave.click(); duplicateDocument.click(); exportCopy.click()
      assert.deepEqual(state.sent, ['save', 'duplicate-document', 'saveAs'].map(command => ['design-desktop:command', command]))
      const sketchArrange = state.menu.find(item => item.label === 'Arrange')?.submenu ?? []
      const alignment = [
        ['Align', 'Left', platform === 'darwin' ? 'Control+Command+Left' : 'Alt+A', 'align-left'],
        ['Align', 'Horizontally', platform === 'darwin' ? 'Control+Command+H' : 'Alt+H', 'align-horizontal-center'],
        ['Align', 'Right', platform === 'darwin' ? 'Control+Command+Right' : 'Alt+D', 'align-right'],
        ['Align', 'Top', platform === 'darwin' ? 'Control+Command+Up' : 'Alt+W', 'align-top'],
        ['Align', 'Vertically', platform === 'darwin' ? 'Control+Command+V' : 'Alt+V', 'align-vertical-center'],
        ['Align', 'Bottom', platform === 'darwin' ? 'Control+Command+Down' : 'Alt+S', 'align-bottom'],
        ['Distribute', 'Horizontally', undefined, 'distribute-horizontal'],
        ['Distribute', 'Vertically', undefined, 'distribute-vertical'],
      ]
      state.sent = []
      for (const [group, label, accelerator, command] of alignment) {
        const item = sketchArrange.find(item => item.label === group)?.submenu.find(item => item.label === label)
        assert.ok(item)
        assert.equal(item.accelerator, accelerator)
        item.click()
        assert.deepEqual(state.sent.pop(), ['design-desktop:command', command])
      }
      const sketchMenu = state.menu
      assert.equal((await state.invoke('set-interface-mode', 'other')).status, 'error')
      assert.equal(state.menu, sketchMenu)
      assert.deepEqual(await state.invoke('set-interface-mode', 'figma'), { status: 'ok' })
      const figmaFile = state.menu.find(item => item.label === 'File').submenu
      const figmaObjects = state.menu.find(item => item.label === 'Object').submenu
      assert.ok(!figmaObjects.some(item => item.label === 'Align' || item.label === 'Distribute'))
      assert.equal(figmaFile.some(item => item.label === 'Save' && item.enabled !== false), true)
      assert.equal(figmaFile.some(item => item.label === 'Duplicate document'), true)
      assert.equal(figmaFile.some(item => item.label === 'Revert to Saved'), true)
      assert.equal(figmaFile.find(item => item.label === 'Export design copy (.fd)…').accelerator, undefined)
      assert.equal(state.requests.length, beforeRequests, 'Locale and menu dispatch do not create sidecar document mutations')
      assert.equal(state.prompts.length, beforePrompts)
    } finally { await state.dispose() }
  })
}

test('Sketch menu bar follows the native 2025.1.3 groups and each available leaf dispatches a command', async () => {
  const state = await host({ platform: 'darwin' })
  try {
    assert.deepEqual(await state.invoke('set-interface-mode', 'sketch'), { status: 'ok' })
    await state.invoke('set-interface-locale', 'en')
    state.window.isFocused = () => true
    const enabled = Object.fromEntries(editorMenuCommands.map(command => [command, true]))
    assert.deepEqual(await state.invoke('set-editor-menu-state', { mode: 'sketch', enabled, sketchPathAction: 'close' }), { status: 'ok' })
    const top = label => state.menu.find(item => item.label === label)
    // Native order; Object is a Figma-layout menu and Path is nested in Layer.
    assert.deepEqual(state.menu.map(item => item.label).filter(Boolean),
      ['File', 'Edit', 'Insert', 'Layer', 'Text', 'Prototype', 'Arrange', 'Plugins', 'View', 'Window', 'Help'])
    assert.equal(top('Object'), undefined)
    const leaves = menu => (menu.submenu ?? []).filter(item => item.type !== 'separator')
      .flatMap(item => item.submenu ? leaves(item) : item.role ? [] : [item])
    for (const label of ['Insert', 'Layer', 'Text', 'Prototype', 'Arrange', 'Help']) {
      for (const item of leaves(top(label))) {
        assert.equal(typeof item.click, 'function', `${label} > ${item.label}`)
        if (item.enabled === false) continue
        state.sent = []
        item.click(item)
        assert.equal(state.sent.length, 1, `${label} > ${item.label}`)
        assert.equal(state.sent[0][0], 'design-desktop:command')
        assert.ok(typeof state.sent[0][1] === 'string' && state.sent[0][1].length > 0)
      }
    }
    await state.invoke('set-sketch-smart-layout-pause', false)
    const pauseItem = top('Arrange').submenu.find(item => item.label === 'Smart Layout (Legacy)').submenu
      .find(item => item.id === 'sketch-toggle-smart-layout-pause')
    assert.equal(pauseItem.enabled, true)
    state.sent = []
    pauseItem.click(pauseItem)
    assert.deepEqual(state.sent, [['design-desktop:command', 'sketch-toggle-smart-layout-pause']])
    state.sent = []
    const layer = top('Layer').submenu.find(item => item.label === 'Path').submenu
    const prototype = top('Prototype').submenu
    top('Layer').submenu.find(item => item.label === 'Select Containing Component').click()
    top('Layer').submenu.find(item => item.label === 'Edit').click()
    top('Text').submenu.find(item => item.label === 'Insert Text').click()
    layer.find(item => item.label === 'Close Path').click()
    layer.find(item => item.label === 'Join').click()
    layer.find(item => item.label === 'Reverse Order').click()
    layer.find(item => item.label === 'Rotate Copies…').click()
    prototype.find(item => item.label === 'Preview Prototype…').click()
    prototype.find(item => item.label === 'Use Frame as Start Point').click()
    prototype.find(item => item.label === 'Convert to Hotspot Layer').click()
    prototype.find(item => item.label === 'Remove All Interactions').click()
    top('Help').submenu.find(item => item.label === 'Run Command…').click()
    top('File').submenu.find(item => item.label === 'Command Bar').click()
    assert.deepEqual(state.sent.map(([, command]) => command), [
      'select-containing-symbol', 'edit-selection', 'set-tool-text', 'close-path', 'join-paths', 'reverse-order', 'rotate-copies',
      'preview-prototype', 'set-prototype-start', 'convert-to-hotspot', 'remove-prototype-links', 'command-search', 'command-search',
    ])
    const flatten = top('Layer').submenu.find(item => item.label === 'Flatten Selection to Bitmap')
    assert.equal(typeof flatten.click, 'function')
    const outline = () => top('Layer').submenu.find(item => item.label === 'Convert to Outlines')
    // Sketch 2026.4: Close Path has no chord and Convert to Outlines owns Alt+Cmd+O.
    assert.equal(layer.find(item => item.label === 'Close Path').accelerator, undefined)
    assert.equal(outline().accelerator, 'Alt+Command+O')
    assert.deepEqual(await state.invoke('set-editor-menu-state', { mode: 'sketch', enabled }), { status: 'ok' })
    assert.equal(outline().accelerator, 'Alt+Command+O')
    assert.equal(prototype.find(item => item.label === 'Preview Prototype…').accelerator, 'CmdOrCtrl+P')
    const edit = top('Edit').submenu
    const deleteItem = edit.find(item => item.label === 'Delete')
    assert.equal(deleteItem.accelerator, 'Backspace')
    assert.equal(deleteItem.registerAccelerator, false)
    assert.equal(edit.find(item => item.label === 'Duplicate').submenu.find(item => item.label === 'Duplicate Behind').accelerator, 'CmdOrCtrl+Shift+D')
    const dataMenuItem = top('Layer').submenu.find(item => item.label === 'Data')
    assert.equal(dataMenuItem.submenu.find(item => item.label === 'Refresh Data').accelerator, 'Control+Shift+D')
    assert.equal(edit.find(item => item.label === 'Rename').accelerator, 'CmdOrCtrl+R')
    const arrange = top('Arrange').submenu
    assert.equal(arrange.find(item => item.label === 'Align').submenu.find(item => item.label === 'Left').accelerator, 'Control+Command+Left')
    assert.equal(arrange.find(item => item.label === 'Group').accelerator, 'CmdOrCtrl+G')
    assert.equal(arrange.find(item => item.label === 'Group as Frame').accelerator, 'CmdOrCtrl+F')
    assert.equal(arrange.find(item => item.label === 'Ungroup').accelerator, 'CmdOrCtrl+Shift+G')
    const view = leaves(top('View'))
    const previousPage = view.find(item => item.label === 'Previous Page')
    assert.equal(previousPage.accelerator, 'PageUp')
    assert.equal(previousPage.registerAccelerator, false)
    state.sent = []
    view.find(item => item.label === 'Previous Page').click()
    view.find(item => item.label === 'Next Page').click()
    view.find(item => item.label === 'Previous Frame').click()
    view.find(item => item.label === 'Next Frame').click()
    assert.deepEqual(state.sent.map(([, command]) => command), ['previous-page', 'next-page', 'zoom-previous-frame', 'zoom-next-frame'])
    await state.invoke('set-interface-locale', 'zh-CN')
    for (const label of ['插入', '图层', '文本', '原型', '排列', '帮助']) assert.ok(top(label), label)
    assert.equal(top('路径'), undefined)
    assert.ok(top('图层').submenu.find(item => item.label === '路径').submenu.some(item => item.label === '旋转副本…'))
    assert.ok(top('图层').submenu.some(item => item.label === '拼合选中图像'))
    assert.ok(top('图层').submenu.some(item => item.label === '轮廓化'))
    assert.ok(top('原型').submenu.some(item => item.label === '预览原型…'))
    assert.ok(top('原型').submenu.some(item => item.label === '将画框设为起点'))
    assert.ok(top('视图').submenu.some(item => item.label === '上一页'))
    assert.ok(top('视图').submenu.some(item => item.label === '下一页'))
    assert.ok(top('排列').submenu.some(item => item.label === '编组画框'))
  } finally { await state.dispose() }
})

test('actual main rejects unsupported locale and forged sender without changing menus or issuing IO', async () => {
  const state = await host()
  try {
    const before = state.requests.length, menu = state.menu
    for (const value of ['de', '', 'en-US', null, undefined, { locale: 'en' }, ['en']]) {
      assert.equal((await state.invoke('set-interface-locale', value)).status, 'error')
      assert.equal(state.menu, menu)
    }
    for (const event of [
      { sender: state.window.webContents, senderFrame: { url: 'design-app://app/index.html' } },
      { sender: {}, senderFrame: state.window.webContents.mainFrame },
    ]) {
      await assert.rejects(state.invoke('set-interface-locale', 'en', event), /Untrusted desktop IPC sender/)
      assert.equal(state.menu, menu)
    }
    assert.equal(state.requests.length, before)
    assert.equal((await state.invoke('set-interface-locale', 'en')).status, 'ok')
    assert.ok(state.menu.find(item => item.label === 'File'))
  } finally { await state.dispose() }
})

test('#5033 set-window-title syncs BrowserWindow title with active document name and preserves it across locale switches', async () => {
  const state = await host()
  try {
    assert.equal((await state.invoke('set-window-title', 'Design System Alpha')).status, 'ok')
    assert.equal(state.window.title, 'Design System Alpha — Futureox Design · 设计工作室')
    assert.equal((await state.invoke('set-interface-locale', 'en')).status, 'ok')
    assert.equal(state.window.title, 'Design System Alpha — Futureox Design · Design Studio')
    assert.equal((await state.invoke('set-window-title', '  Banner\u0007\nDraft  ')).status, 'ok')
    assert.equal(state.window.title, 'BannerDraft — Futureox Design · Design Studio')
    assert.equal((await state.invoke('set-window-title', '')).status, 'ok')
    assert.equal(state.window.title, 'Futureox Design · Design Studio')
    assert.equal((await state.invoke('set-window-title', 123)).status, 'error')
    await assert.rejects(
      state.invoke('set-window-title', 'Spoofed', { sender: state.window.webContents, senderFrame: { url: 'design-app://app/index.html' } }),
      /Untrusted desktop IPC sender/,
    )
  } finally { await state.dispose() }
})

test('motion video saves require a matching media type from the editor Blob', async () => {
  const state = await host()
  try {
    const source = state.window.webContents
    for (const [filename, mime, origin, allowed] of [
      ['motion.mp4', 'video/mp4', 'design-app://app', true],
      ['motion.webm', 'video/webm', 'design-app://app', true],
      ['motion.webm', 'video/mp4', 'design-app://app', false],
      ['motion.mp4', 'application/octet-stream', 'design-app://app', false],
      ['motion.mp4', 'video/mp4', 'https://external.example', false],
    ]) {
      let blocked = false, save
      const item = Object.assign(new EventEmitter(), {
        getFilename: () => filename, getMimeType: () => mime,
        getInitiatorOrigin: () => origin, getURL: () => 'blob:design-app://app/1234-abcd',
        getTotalBytes: () => 1024, setSaveDialogOptions: options => { save = options },
      })
      state.session.emit('will-download', { preventDefault() { blocked = true } }, item, source)
      assert.equal(blocked, !allowed)
      assert.equal(save?.defaultPath, allowed ? filename : undefined)
    }
  } finally { await state.dispose() }
})

test('native filter display names follow locale while extensions, defaults and cancellation authority remain unchanged', async () => {
  const state = await host()
  try {
    const openOptions = [], saveOptions = []
    state.electron.dialog.showOpenDialog = async (...args) => { openOptions.push(args.at(-1)); return { canceled: true, filePaths: [] } }
    state.electron.dialog.showSaveDialog = async (...args) => { saveOptions.push(args.at(-1)); return { canceled: true } }
    const before = state.requests.length
    for (const locale of ['en', 'zh-CN', 'en']) {
      await state.invoke('set-interface-locale', locale)
      const chinese = locale === 'zh-CN'
      assert.equal((await state.invoke('open')).status, 'cancelled')
      assert.equal(openOptions.at(-1).title, chinese ? '打开 Futureox Design 文件' : 'Open Futureox Design file')
      assert.deepEqual(openOptions.at(-1).filters, [{ name: chinese ? 'Futureox Design 设计文件' : 'Futureox Design file', extensions: ['fd'] }])
      assert.deepEqual(openOptions.at(-1).properties, ['openFile'])
      assert.equal((await state.invoke('sketch-inspect')).status, 'cancelled')
      assert.deepEqual(openOptions.at(-1).filters, [{ name: chinese ? 'Sketch 原生文档' : 'Sketch native document', extensions: ['sketch'] }])
      assert.equal((await state.invoke('save', { documentJson: '{"name":"用户名称"}', saveAs: true })).status, 'cancelled')
      assert.equal(saveOptions.at(-1).title, chinese ? '保存 Futureox Design 文件' : 'Save Futureox Design file')
      assert.deepEqual(saveOptions.at(-1).filters, [{ name: chinese ? 'Futureox Design 设计文件' : 'Futureox Design file', extensions: ['fd'] }])
      assert.equal(saveOptions.at(-1).defaultPath, 'Untitled.fd')
      assert.equal((await state.invoke('save', { documentJson: '{"name":"01有料素材"}', saveAs: true, documentName: '01有料素材' })).status, 'cancelled')
      assert.equal(saveOptions.at(-1).defaultPath, '01有料素材-copy.fd')
      assert.deepEqual(saveOptions.at(-1).properties, ['showOverwriteConfirmation', 'createDirectory'])
      let options, blocked = 0
      const item = Object.assign(new EventEmitter(), {
        getFilename: () => '用户名称.svg', getURL: () => 'blob:design-app://app/1234-abcd',
        getReceivedBytes: () => 1024, getTotalBytes: () => 1024, getInitiatorOrigin: () => 'design-app://app',
        setSaveDialogOptions: value => { options = value }, cancel() {},
      })
      state.session.emit('will-download', { preventDefault() { blocked++ } }, item, state.window.webContents)
      assert.equal(blocked, 0)
      assert.deepEqual(options.filters, [{ name: chinese ? '设计导出文件' : 'Design export', extensions: ['svg'] }])
      assert.equal(options.defaultPath, '用户名称.svg')
      assert.deepEqual(options.properties, ['showOverwriteConfirmation'])
    }
    assert.equal(state.requests.length, before, 'Cancelled native dialogs and export configuration perform no sidecar IO')
  } finally { await state.dispose() }
})

test('startup enables declared plugins in the menu without exposing filesystem paths', async () => {
  const state = await host({
    prepare: async root => {
      const plugins = path.join(root, 'plugins')
      const declared = path.join(plugins, 'save-plugin')
      const figjam = path.join(plugins, 'figjam-only')
      const outside = path.join(root, 'outside-plugin')
      await mkdir(declared, { recursive: true })
      await mkdir(figjam, { recursive: true })
      await mkdir(outside, { recursive: true })
      const manifest = (name, id, editorType = ['figma']) => JSON.stringify({ name, id, api: '1.0.0', main: 'code.js', editorType })
      await writeFile(path.join(declared, 'manifest.json'), manifest('Save', 'local.save'))
      await writeFile(path.join(declared, 'code.js'), 'figma.notify("ok")')
      await writeFile(path.join(figjam, 'manifest.json'), manifest('FigJam only', 'local.figjam', ['figjam']))
      await writeFile(path.join(figjam, 'code.js'), 'figma.closePlugin()')
      await writeFile(path.join(outside, 'manifest.json'), manifest('Outside', 'local.outside'))
      await writeFile(path.join(outside, 'code.js'), 'secret')
      await symlink(outside, path.join(plugins, 'linked'), 'dir')
    },
  })
  try {
    const listed = await state.invoke('plugins-list')
    assert.equal(listed.status, 'ok')
    assert.equal(listed.plugins.length, 2)
    const save = listed.plugins.find(plugin => plugin.id === 'local.save')
    assert.equal(save.name, 'Save')
    assert.equal(save.displayName, 'Save')
    assert.equal(Object.hasOwn(save, 'root'), false)
    const encoded = JSON.stringify(listed)
    assert.equal(encoded.includes(state.root), false)
    assert.equal(encoded.includes('save-plugin'), false)
    assert.equal(encoded.includes('secret'), false)
    assert.equal(encoded.includes('FigJam only'), true)
    const menu = state.menu.find(item => item.label === '插件')
    assert.deepEqual(menu.submenu.map(item => item.label ?? item.type), ['打开插件宿主…', '运行上一个插件', '显示插件文件夹', '代码连接…', 'separator', 'FigJam only', 'Save', 'separator', '开发'])
    const saveItem = menu.submenu.find(item => item.label === 'Save')
    assert.equal(saveItem.preserveLabel, undefined)
    state.sent = []
    saveItem.click()
    assert.deepEqual(state.sent, [
      ['design-desktop:command', 'plugins'],
      ['design-desktop:plugin-launch', { grant: save.grant }],
    ])
    const read = await state.invoke('plugins-read', { grant: save.grant, paths: ['code.js'] })
    assert.equal(read.files['code.js'], 'figma.notify("ok")')
    assert.equal((await state.invoke('plugins-read', { grant: save.grant, paths: ['../secret.js'] })).status, 'error')
    assert.equal((await state.invoke('plugins-list', { plugins: [] })).status, 'error')
    const typed = await state.invoke('plugins-compile-source', { source: 'const label: string = "compiled"' })
    assert.equal(typed.status, 'ok')
    assert.match(typed.script, /const label\s*= "compiled"/)
    const imported = await state.invoke('plugins-compile-source', { source: "import { name } from './helper.js'; name" })
    assert.equal(imported.code, 'PLUGIN_SOURCE_UNSUPPORTED')
    const oversized = await state.invoke('plugins-compile-source', { source: ' '.repeat(256 * 1024 + 1) })
    assert.equal(oversized.code, 'PLUGIN_SOURCE_LIMIT')
    const late = path.join(state.root, 'plugins', 'late')
    await mkdir(late)
    await writeFile(path.join(late, 'manifest.json'), JSON.stringify({ name: 'Late', api: '1.0.0', main: 'dist/code.js' }))
    await mkdir(path.join(late, 'dist'))
    await new Promise(resolve => setTimeout(resolve, 250))
    await writeFile(path.join(late, 'dist', 'code.js'), 'figma.notify("late")')
    // Updating the native menu is driven by disk events, before the renderer asks for a list.
    await state.waitFor(() => state.menu.find(item => item.label === '插件').submenu.some(item => item.label === 'Late'))
    const refreshed = await state.invoke('plugins-list')
    const retained = refreshed.plugins.find(plugin => plugin.id === 'local.save')
    const added = refreshed.plugins.find(plugin => plugin.name === 'Late')
    assert.equal(retained.grant, save.grant)
    assert.match(added.id, /^futureox\.local\.folder:[0-9a-f]{64}$/)
    assert.ok(state.menu.find(item => item.label === '插件').submenu.some(item => item.label === 'Late'))
    await rm(late, { recursive: true })
    await state.waitFor(() => !state.menu.find(item => item.label === '插件').submenu.some(item => item.label === 'Late'))
    assert.equal((await state.invoke('plugins-list')).plugins.length, 2)
    assert.equal((await state.invoke('plugins-read', { grant: added.grant, paths: ['code.js'] })).code, 'PLUGIN_GRANT')
    assert.equal((await state.invoke('set-interface-locale', 'en')).status, 'ok')
    const english = state.menu.find(item => item.label === 'Plugins')
    assert.equal(english.submenu[0].label, 'Open plugin host…')
    assert.equal(english.submenu.find(item => item.label === 'Save').label, 'Save')
    const fileSave = state.menu.find(item => item.label === 'File').submenu.find(item => item.label === 'Export design copy (.fd)…')
    assert.equal(fileSave.accelerator, undefined)
  } finally { await state.dispose() }
})

function downloadProbe(state, filename) {
  let options
  let blocked = 0
  const before = state.prompts.length
  const item = Object.assign(new EventEmitter(), {
    getFilename: () => filename,
    getURL: () => 'blob:design-app://app/1234-abcd',
    getReceivedBytes: () => 32,
    getTotalBytes: () => 32,
    getInitiatorOrigin: () => 'design-app://app',
    setSaveDialogOptions(value) { options = value },
    cancel() {},
  })
  state.session.emit('will-download', { preventDefault() { blocked += 1 } }, item, state.window.webContents)
  return { blocked, options, prompt: state.prompts.length > before ? state.prompts.at(-1) : undefined }
}

test('blob downloads still reject .fd and .zip and name the extension that failed', async () => {
  const state = await host()
  try {
    const svg = downloadProbe(state, 'drawing.svg')
    assert.equal(svg.blocked, 0)
    assert.equal(svg.options.defaultPath, 'drawing.svg')
    assert.equal(svg.prompt, undefined)
    const fd = downloadProbe(state, 'design.fd')
    assert.equal(fd.blocked, 1)
    assert.equal(fd.options, undefined)
    assert.match(fd.prompt.message, /\.fd/)
    assert.match(fd.prompt.message, /另存为/)
    const zip = downloadProbe(state, 'design-html.zip')
    assert.equal(zip.blocked, 1)
    assert.equal(zip.options, undefined)
    assert.match(zip.prompt.message, /\.zip/)
    assert.equal(zip.prompt.message.includes('.fd'), false)
    const script = downloadProbe(state, 'script.sh')
    assert.equal(script.blocked, 1)
    assert.match(script.prompt.message, /\.sh/)
    assert.equal(script.prompt.message.includes('.fd'), false)
    assert.equal((await state.invoke('set-interface-locale', 'en')).status, 'ok')
    const english = downloadProbe(state, 'design-html.zip')
    assert.equal(english.blocked, 1)
    assert.match(english.prompt.message, /\.zip/)
    assert.equal(english.prompt.message.includes('.fd'), false)
    assert.match(downloadProbe(state, 'design.fd').prompt.message, /Save As/)
  } finally { await state.dispose() }
})

test('product export channel writes validated FD and HTML ZIP only at the dialog path', async () => {
  const state = await host()
  try {
    const dialogs = []
    state.electron.dialog.showSaveDialog = async (...args) => {
      dialogs.push(args.at(-1))
      return state.save.shift() || { canceled: true }
    }
    const requests = state.requests.length
    const fd = Uint8Array.from(makeFd('panel-fd'))
    const fdPath = path.join(state.root, 'design.fd')
    state.save.push({ canceled: false, filePath: fdPath })
    const savedFd = await state.invoke('export-product-file', { kind: 'fd', filename: '../outside.fd', bytes: fd })
    assert.equal(savedFd.status, 'ok')
    assert.equal(savedFd.displayName, 'design.fd')
    assert.equal(JSON.stringify(savedFd).includes(state.root), false)
    assert.equal(dialogs.at(-1).defaultPath, 'design.fd')
    assert.deepEqual(dialogs.at(-1).filters, [{ name: '设计导出文件', extensions: ['fd'] }])
    assert.deepEqual(dialogs.at(-1).properties, ['showOverwriteConfirmation', 'createDirectory'])
    assert.deepEqual(await readFile(fdPath), Buffer.from(fd))
    const outside = path.join(path.dirname(state.root), 'outside.fd')
    await assert.rejects(readFile(outside), /ENOENT/)

    const zip = Uint8Array.from(productZip())
    const zipPath = path.join(state.root, 'design-html.zip')
    state.save.push({ canceled: false, filePath: zipPath })
    const savedZip = await state.invoke('export-product-file', {
      kind: 'html-zip', filename: 'https://evil.example/design-html.zip', bytes: zip,
    })
    assert.equal(savedZip.status, 'ok')
    assert.equal(savedZip.displayName, 'design-html.zip')
    assert.equal(dialogs.at(-1).defaultPath, 'design-html.zip')
    assert.deepEqual(dialogs.at(-1).filters[0].extensions, ['zip'])
    assert.deepEqual(await readFile(zipPath), Buffer.from(zip))

    const dialogsAfterValid = dialogs.length
    const tampered = Uint8Array.from(fd)
    tampered[tampered.length - 1] ^= 1
    const badFd = await state.invoke('export-product-file', { kind: 'fd', filename: 'design.fd', bytes: tampered })
    assert.equal(badFd.status, 'error')
    assert.match(badFd.message, /\.fd/)
    assert.equal(badFd.message.includes('ZIP'), false)
    assert.equal(dialogs.length, dialogsAfterValid)
    await assert.rejects(readFile(path.join(state.root, 'bad.fd')), /ENOENT/)
    const badZip = await state.invoke('export-product-file', {
      kind: 'html-zip', filename: 'design-html.zip', bytes: productZip({ extra: [['payload.exe', Buffer.from('MZ')]] }),
    })
    assert.equal(badZip.status, 'error')
    assert.match(badZip.message, /ZIP/)
    assert.equal(badZip.message.includes('.fd'), false)
    assert.equal(dialogs.length, dialogsAfterValid)

    state.save.push({ canceled: false, filePath: path.join(state.root, 'notes.txt') })
    const wrong = await state.invoke('export-product-file', { kind: 'fd', filename: 'design.fd', bytes: fd })
    assert.equal(wrong.status, 'error')
    assert.match(wrong.message, /\.txt/)
    assert.match(wrong.message, /\.fd/)
    assert.equal(wrong.message.includes('ZIP'), false)
    await assert.rejects(readFile(path.join(state.root, 'notes.txt')), /ENOENT/)

    state.save.push({ canceled: false, filePath: path.join(state.root, 'copy') })
    const appended = await state.invoke('export-product-file', { kind: 'html-zip', filename: 'design-html.zip', bytes: zip })
    assert.equal(appended.status, 'ok')
    assert.equal(appended.displayName, 'copy.zip')
    assert.deepEqual(await readFile(path.join(state.root, 'copy.zip')), Buffer.from(zip))
    state.save.push({ canceled: false, filePath: path.join(state.root, 'copy') })
    state.messages.push({ response: 0 })
    const exists = await state.invoke('export-product-file', { kind: 'html-zip', filename: 'design-html.zip', bytes: zip })
    assert.equal(exists.status, 'cancelled')
    assert.deepEqual(await readFile(path.join(state.root, 'copy.zip')), Buffer.from(zip))
    const replacement = Uint8Array.from(productZip({ css: '.design-scene{position:relative;color:red}\n' }))
    state.save.push({ canceled: false, filePath: path.join(state.root, 'copy') })
    state.messages.push({ response: 1 })
    const replaced = await state.invoke('export-product-file', { kind: 'html-zip', filename: 'design-html.zip', bytes: replacement })
    assert.equal(replaced.status, 'ok')
    assert.equal(replaced.displayName, 'copy.zip')
    assert.deepEqual(await readFile(path.join(state.root, 'copy.zip')), Buffer.from(replacement))
    state.save.push({ canceled: false, filePath: path.join(state.root, 'Release v1.2') })
    const dotted = await state.invoke('export-product-file', { kind: 'html-zip', filename: 'design-html.zip', bytes: zip })
    assert.equal(dotted.status, 'ok')
    assert.equal(dotted.displayName, 'Release v1.2.zip')
    assert.deepEqual(await readFile(path.join(state.root, 'Release v1.2.zip')), Buffer.from(zip))

    const kept = path.join(state.root, 'kept.txt')
    await writeFile(kept, 'keep')
    const link = path.join(state.root, 'link.fd')
    await symlink(kept, link)
    state.save.push({ canceled: false, filePath: link })
    const linked = await state.invoke('export-product-file', { kind: 'fd', filename: 'design.fd', bytes: fd })
    assert.equal(linked.status, 'error')
    assert.match(linked.message, /\.fd/)
    assert.equal(await readFile(kept, 'utf8'), 'keep')

    state.save.push({ canceled: true })
    assert.equal((await state.invoke('export-product-file', { kind: 'fd', filename: 'design.fd', bytes: fd })).status, 'cancelled')
    const networked = await state.invoke('export-product-file', { kind: 'fd', filename: 'design.fd', bytes: fd, url: 'https://evil.example/design.fd' })
    assert.equal(networked.status, 'error')
    assert.equal((await state.invoke('export-product-file', { kind: 'zip', filename: 'design.zip', bytes: zip })).message.includes('.fd'), false)
    await assert.rejects(
      state.invoke('export-product-file', { kind: 'fd', filename: 'design.fd', bytes: fd }, { sender: {}, senderFrame: state.window.webContents.mainFrame }),
      /Untrusted desktop IPC sender/,
    )
    assert.equal(state.requests.length, requests)
    assert.equal(state.requests.some(request => request.method === 'save'), false)
    assert.deepEqual(state.recent, [])
    assert.equal(downloadProbe(state, 'design.fd').blocked, 1)
    assert.equal(downloadProbe(state, 'design-html.zip').blocked, 1)
  } finally { await state.dispose() }
})

test('TIFF Blob exports reach the owned native save dialog while FD and ZIP stay rejected', async () => {
  const state = await host()
  try {
    for (const filename of ['drawing.tiff', 'drawing.tif']) {
      const result = downloadProbe(state, filename)
      assert.equal(result.blocked, 0, filename)
      assert.equal(result.options.defaultPath, filename)
      assert.deepEqual(result.options.properties, ['showOverwriteConfirmation'])
    }
    for (const filename of ['drawing.fd', 'drawing.zip']) assert.equal(downloadProbe(state, filename).blocked, 1)
  } finally { await state.dispose() }
})

test('macOS restores each layout width and keeps fullscreen switches deferred', async () => {
  const state = await host({ savedWindow: {
    version: 1, bounds: { x: 20, y: 48, width: 840, height: 660 },
    layout: 'sketch', layoutWidths: { sketch: 840, figma: 1120 },
  } })
  try {
    const window = state.window
    assert.equal(window.getNormalBounds().width, 840)
    assert.equal(window.getMinimumSize()[0], 800)
    await state.invoke('set-interface-mode', 'figma')
    assert.equal(window.getNormalBounds().width, 1120)
    assert.equal(window.getMinimumSize()[0], 860)
    window.setBounds({ ...window.getNormalBounds(), width: 1200 })
    await state.invoke('set-interface-mode', 'sketch')
    assert.equal(window.getNormalBounds().width, 840)
    window.fullscreen = true
    await state.invoke('set-interface-mode', 'figma')
    assert.equal(window.getNormalBounds().width, 840)
    window.fullscreen = false
    window.emit('leave-full-screen')
    assert.equal(window.getNormalBounds().width, 1200)
    assert.equal(window.getMinimumSize()[0], 860)
  } finally { await state.dispose() }
})

test('Mac selection menu labels keep explicit click actions without registering layout-specific keys', async () => {
  const state = await host()
  try {
    await state.invoke('renderer-ready')
    await state.invoke('set-interface-locale', 'en')
    const edit = () => state.menu.find(menu => menu.label === 'Edit').submenu
    const cases = [
      ['Select Matching', 'CmdOrCtrl+Alt+A', 'select-matching'],
      ['Select Inverse', 'CmdOrCtrl+Shift+A', 'select-inverse'],
      ['Select Matching Layers', 'CmdOrCtrl+Shift+M', 'select-matching'],
      ['Select All Frames and Graphics', 'Shift+Command+A', 'select-all-top-level'],
    ]
    for (const [i, [label, chord, command]] of cases.entries()) {
      if (i === 2) await state.invoke('set-interface-mode', 'sketch')
      const menu = i < 2 ? edit() : edit().find(item => item.label === 'Select').submenu
      const item = menu.find(item => item.label === label)
      assert.equal(item.accelerator, chord)
      assert.equal(item.registerAccelerator, false)
      state.sent = []
      item.click()
      assert.deepEqual(state.sent, [['design-desktop:command', command]])
    }
  } finally { await state.dispose() }
})

test('design-app protocol serves all Home startup, manifest, branding, kernel, font, and license assets without 404', async () => {
  const versionHash = 'a'.repeat(64)
  const state = await host({
    customRendererRoot: true,
    async prepare(root) {
      const files = {
        'renderer/index.html': '<!doctype html><title>Futureox Design</title>',
        'renderer/branding/futureox-desgin.svg': '<svg/>',
        'renderer/branding/favicon.ico': 'ico',
        'renderer/branding/apple-touch-icon.png': 'png',
        'renderer/kernel/design_kernel_bg.wasm': '\0asm\x01\0\0\0',
        'renderer/fonts/NotoSansSC.ttf': 'ttf-cjk',
        'renderer/fonts/roboto/Roboto-Variable.ttf': 'ttf-roboto',
        'renderer/licenses/react-LICENSE.txt': 'MIT License',
      }
      for (const [rel, contents] of Object.entries(files)) {
        const target = path.join(root, rel)
        await mkdir(path.dirname(target), { recursive: true })
        await writeFile(target, contents)
      }
    },
  })
  try {
    const expectations = [
      ['design-app://app/index.html', 'text/html; charset=utf-8', 'no-store'],
      ['design-app://app/branding/futureox-desgin.svg', 'image/svg+xml', 'no-store'],
      ['design-app://app/branding/favicon.ico', 'image/x-icon', 'no-store'],
      ['design-app://app/branding/apple-touch-icon.png', 'image/png', 'no-store'],
      [`design-app://app/kernel/design_kernel_bg.wasm?v=${versionHash}`, 'application/wasm', 'public, max-age=31536000, immutable'],
      [`design-app://app/fonts/NotoSansSC.ttf?v=${versionHash}`, 'font/ttf', 'public, max-age=31536000, immutable'],
      [`design-app://app/fonts/roboto/Roboto-Variable.ttf?v=${versionHash}`, 'font/ttf', 'public, max-age=31536000, immutable'],
      ['design-app://app/licenses/react-LICENSE.txt', 'text/plain; charset=utf-8', 'no-store'],
    ]
    for (const [url, mime, cacheControl] of expectations) {
      const response = await state.protocol(new Request(url))
      assert.equal(response.status, 200, url)
      assert.equal(response.headers.get('Content-Type'), mime, url)
      assert.equal(response.headers.get('Cache-Control'), cacheControl, url)
      assert.ok(response.headers.get('Content-Security-Policy')?.includes("default-src 'none'"))
      // Cross-origin isolation activates SharedArrayBuffer + Atomics.waitAsync
      // fast cancellation for every design-app document and asset.
      assert.equal(response.headers.get('Cross-Origin-Opener-Policy'), 'same-origin', url)
      assert.equal(response.headers.get('Cross-Origin-Embedder-Policy'), 'require-corp', url)
    }
    const missing = await state.protocol(new Request('design-app://app/kernel/nonexistent.wasm'))
    assert.equal(missing.status, 404)
  } finally {
    await state.dispose()
  }
})

test('open-file-dialog opens native .fd, reads bounded import bytes without leaking path, and rejects unsupported formats', async () => {
  const state = await host()
  const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-dialog-outside-')))
  try {
    const fdPath = path.join(state.root, 'branding.fd')
    const svgPath = path.join(outside, 'icon.svg')
    const txtPath = path.join(outside, 'notes.txt')
    await writeFile(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"/>')
    await writeFile(txtPath, 'plain text')

    const dialogCalls = []
    let nextPath = fdPath
    state.electron.dialog.showOpenDialog = async (...args) => {
      dialogCalls.push(args.at(-1))
      return { canceled: false, filePaths: [nextPath] }
    }
    const fdResult = await state.invoke('open-file-dialog')
    assert.equal(fdResult.status, 'ok')
    assert.equal(fdResult.kind, 'fd')
    assert.equal(fdResult.displayName, 'branding.fd')
    assert.ok(typeof fdResult.handle === 'string' && fdResult.handle.length > 0)
    assert.ok(!('path' in fdResult))
    assert.equal(dialogCalls.at(-1).title, '打开 Futureox Design 文件')
    assert.deepEqual(dialogCalls.at(-1).properties, ['openFile', 'multiSelections'])
    assert.ok(dialogCalls.at(-1).filters.some(filter => filter.extensions.includes('fd')))
    assert.ok(dialogCalls.at(-1).filters.some(filter => filter.extensions.includes('heic') && filter.extensions.includes('heif')))
    assert.ok(!dialogCalls.at(-1).filters.some(filter => filter.extensions.includes('*')))
    assert.ok(dialogCalls.at(-1).filters.some(filter => filter.extensions.includes('avif') && filter.extensions.includes('psd')))
    assert.ok(!dialogCalls.at(-1).filters.some(filter => filter.extensions.includes('bmp')))

    nextPath = svgPath
    const svgResult = await state.invoke('open-file-dialog')
    assert.equal(svgResult.status, 'ok')
    assert.equal(svgResult.kind, 'import')
    assert.equal(svgResult.displayName, 'icon.svg')
    assert.ok(svgResult.bytes instanceof Uint8Array && svgResult.bytes.byteLength > 0)
    assert.ok(!('path' in svgResult))

    nextPath = txtPath
    const rejected = await state.invoke('open-file-dialog')
    assert.equal(rejected.status, 'error')
    assert.equal(rejected.code, 'UNSUPPORTED_FORMAT')

    let batchPaths = [fdPath, svgPath]
    state.electron.dialog.showOpenDialog = async (...args) => {
      dialogCalls.push(args.at(-1))
      return { canceled: false, filePaths: batchPaths }
    }
    const batch = await state.invoke('open-file-dialog')
    assert.equal(batch.status, 'ok')
    assert.equal(batch.kind, 'files')
    assert.deepEqual(batch.files.map(file => [file.kind, file.displayName]), [
      ['fd', 'branding.fd'],
      ['import', 'icon.svg'],
    ])
    assert.ok(batch.files.every(file => !('path' in file) && !('resolvedPath' in file)))
    assert.deepEqual(dialogCalls.at(-1).properties, ['openFile', 'multiSelections'])
    // A failing item fails closed and releases earlier handles instead of returning a partial batch.
    batchPaths = [fdPath, txtPath]
    const partial = await state.invoke('open-file-dialog')
    assert.equal(partial.status, 'error')
    assert.equal(partial.code, 'UNSUPPORTED_FORMAT')
    assert.equal(partial.kind, undefined)
  } finally {
    await rm(outside, { recursive: true, force: true })
    await state.dispose()
  }
})

test('pick-import-files (#3412 #3430) uses localized host dialog filters and returns bounded bytes without paths', async () => {
  const state = await host()
  const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-pick-import-')))
  try {
    const pngPath = path.join(outside, 'photo.png')
    const ttfPath = path.join(outside, 'Noto.ttf')
    const otfPath = path.join(outside, 'Brand.otf')
    const txtPath = path.join(outside, 'notes.txt')
    const fontLink = path.join(outside, 'linked.ttf')
    await writeFile(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    await writeFile(ttfPath, Buffer.from('ttf-bytes'))
    await writeFile(otfPath, Buffer.from('otf-bytes'))
    await writeFile(txtPath, 'plain text')
    await symlink(ttfPath, fontLink)

    const dialogCalls = []
    let response = { canceled: false, filePaths: [pngPath] }
    state.electron.dialog.showOpenDialog = async (...args) => {
      dialogCalls.push(args.at(-1))
      return response
    }

    const images = await state.invoke('pick-import-files', { kind: 'images' })
    assert.equal(images.status, 'ok')
    assert.deepEqual(images.files.map(file => file.displayName), ['photo.png'])
    assert.ok(images.files[0].bytes instanceof Uint8Array && images.files[0].bytes.byteLength === 8)
    assert.ok(!('path' in images.files[0]))
    assert.equal(dialogCalls.at(-1).title, '插入图片')
    assert.equal(dialogCalls.at(-1).buttonLabel, '置入')
    assert.deepEqual(dialogCalls.at(-1).properties, ['openFile', 'multiSelections'])
    assert.deepEqual(dialogCalls.at(-1).filters, [{
      name: '图片文件',
      extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'tif', 'tiff', 'heic', 'heif', 'avif', 'psd'],
    }])

    const batch = Array.from({ length: 33 }, (_, index) => path.join(outside, `image-${index}.png`))
    await Promise.all(batch.map(file => writeFile(file, Buffer.from(images.files[0].bytes))))
    response = { canceled: false, filePaths: batch }
    const manyImages = await state.invoke('pick-import-files', { kind: 'images' })
    assert.equal(manyImages.status, 'ok')
    assert.deepEqual(manyImages.files.map(file => file.displayName), batch.map(file => path.basename(file)))
    assert.ok(manyImages.files.every(file => !('path' in file)))
    response = { canceled: false, filePaths: [...batch, txtPath] }
    const rejectedBatch = await state.invoke('pick-import-files', { kind: 'images' })
    assert.equal(rejectedBatch.status, 'error')
    assert.equal(rejectedBatch.files, undefined)

    response = { canceled: false, filePaths: [ttfPath, otfPath] }
    const fonts = await state.invoke('pick-import-files', { kind: 'fonts' })
    assert.equal(fonts.status, 'ok')
    assert.deepEqual(fonts.files.map(file => file.displayName), ['Noto.ttf', 'Brand.otf'])
    assert.equal(Buffer.from(fonts.files[0].bytes).toString('utf8'), 'ttf-bytes')
    assert.equal(Buffer.from(fonts.files[1].bytes).toString('utf8'), 'otf-bytes')
    assert.ok(fonts.files.every(file => !('path' in file)))
    assert.equal(dialogCalls.at(-1).title, '导入字体')
    assert.equal(dialogCalls.at(-1).buttonLabel, '导入')
    assert.deepEqual(dialogCalls.at(-1).properties, ['openFile', 'multiSelections'])
    assert.deepEqual(dialogCalls.at(-1).filters, [{
      name: '字体文件',
      extensions: ['ttf', 'otf', 'ttc', 'otc', 'woff', 'woff2'],
    }])

    response = { canceled: true, filePaths: [] }
    assert.equal((await state.invoke('pick-import-files', { kind: 'fonts' })).status, 'cancelled')
    assert.equal((await state.invoke('pick-import-files', { kind: 'images' })).status, 'cancelled')

    response = { canceled: false, filePaths: [txtPath] }
    const notFont = await state.invoke('pick-import-files', { kind: 'fonts' })
    assert.equal(notFont.status, 'error')
    assert.equal(notFont.code, 'UNSUPPORTED_FORMAT')
    const notImage = await state.invoke('pick-import-files', { kind: 'images' })
    assert.equal(notImage.status, 'error')
    assert.equal(notImage.code, 'UNSUPPORTED_FORMAT')

    response = { canceled: false, filePaths: [fontLink] }
    const linked = await state.invoke('pick-import-files', { kind: 'fonts' })
    assert.equal(linked.status, 'error')
    assert.equal(linked.code, 'INVALID_PATH')

    response = { canceled: false, filePaths: Array.from({ length: hostResourceLimits().maxDocumentFonts + 1 }, () => ttfPath) }
    const tooMany = await state.invoke('pick-import-files', { kind: 'fonts' })
    assert.equal(tooMany.status, 'error')
    assert.equal(tooMany.code, 'IMPORT_COUNT_LIMIT')

    const invalidKind = await state.invoke('pick-import-files', { kind: 'scripts' })
    assert.equal(invalidKind.status, 'error')
    assert.equal(invalidKind.code, 'INVALID_REQUEST')

    await state.invoke('set-interface-locale', 'en')
    response = { canceled: false, filePaths: [ttfPath] }
    await state.invoke('pick-import-files', { kind: 'fonts' })
    assert.equal(dialogCalls.at(-1).title, 'Import Fonts')
    assert.equal(dialogCalls.at(-1).buttonLabel, 'Import')
    assert.deepEqual(dialogCalls.at(-1).filters, [{ name: 'Font files', extensions: ['ttf', 'otf', 'ttc', 'otc', 'woff', 'woff2'] }])
  } finally {
    await rm(outside, { recursive: true, force: true })
    await state.dispose()
  }
})

test('#5436 generic host picker returns bounded bytes and directory-relative names without leaking paths', async () => {
  const state = await host()
  const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-pick-files-')))
  try {
    const root = path.join(outside, 'root')
    const nested = path.join(root, 'nested')
    await mkdir(nested, { recursive: true })
    const txtPath = path.join(outside, 'notes.txt')
    const hiddenPath = path.join(root, '.secret.png')
    const nestedImage = path.join(nested, 'photo.png')
    const linkedImage = path.join(root, 'linked.png')
    await writeFile(txtPath, 'plain text')
    await writeFile(hiddenPath, Buffer.from([1, 2, 3]))
    await writeFile(nestedImage, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    await symlink(nestedImage, linkedImage)

    const dialogCalls = []
    let response = { canceled: false, filePaths: [txtPath] }
    state.electron.dialog.showOpenDialog = async (...args) => {
      dialogCalls.push(args.at(-1))
      return response
    }
    const picked = await state.invoke('pick-files', {
      filters: [{ name: 'Text', extensions: ['txt'] }],
    })
    assert.equal(picked.status, 'ok')
    assert.deepEqual(picked.files.map(file => file.displayName), ['notes.txt'])
    assert.equal(Buffer.from(picked.files[0].bytes).toString('utf8'), 'plain text')
    assert.ok(!('path' in picked.files[0]))
    assert.equal(dialogCalls.at(-1).title, '选择文件')
    assert.equal(dialogCalls.at(-1).buttonLabel, '打开')
    assert.deepEqual(dialogCalls.at(-1).properties, ['openFile'])
    assert.deepEqual(dialogCalls.at(-1).filters, [{ name: 'Text', extensions: ['txt'] }])

    response = { canceled: false, filePaths: [root] }
    const folder = await state.invoke('pick-files', {
      directory: true,
      filters: [{ name: 'Images', extensions: ['png'] }],
    })
    assert.equal(folder.status, 'ok')
    assert.deepEqual(folder.files.map(file => file.relativePath), ['nested/photo.png'])
    assert.equal(folder.files[0].displayName, 'photo.png')
    assert.ok(folder.files.every(file => !('path' in file) && !file.displayName.startsWith('.')))
    assert.deepEqual(dialogCalls.at(-1).properties, ['openDirectory'])

    response = { canceled: false, filePaths: [txtPath] }
    const invalidFilter = await state.invoke('pick-files', {
      filters: [{ name: 'Bad', extensions: ['../escape'] }],
    })
    assert.equal(invalidFilter.status, 'error')

    response = { canceled: false, filePaths: [linkedImage] }
    const linked = await state.invoke('pick-files', {})
    assert.equal(linked.status, 'error')
    assert.equal(linked.code, 'INVALID_PATH')

    response = { canceled: true, filePaths: [] }
    assert.equal((await state.invoke('pick-files', { multiple: true })).status, 'cancelled')

    await state.invoke('set-interface-locale', 'en')
    response = { canceled: false, filePaths: [txtPath] }
    await state.invoke('pick-files', { multiple: true })
    assert.equal(dialogCalls.at(-1).title, 'Choose Files')
    assert.equal(dialogCalls.at(-1).buttonLabel, 'Open')
    assert.deepEqual(dialogCalls.at(-1).properties, ['openFile', 'multiSelections'])
  } finally {
    await rm(outside, { recursive: true, force: true })
    await state.dispose()
  }
})

test('#3399: Linux and Windows disable native menu Alt reveal while keeping the application menu for accelerators', async () => {
  for (const platform of ['linux', 'win32', 'darwin']) {
    const state = await host({ platform })
    try {
      assert.equal(state.windows[0].options.autoHideMenuBar, false, platform)
      if (platform === 'linux' || platform === 'win32') {
        assert.equal(state.menuBarVisible, false)
        assert.deepEqual(state.menuBarVisibilityCalls, [false, false])
        assert.deepEqual(state.autoHideMenuBarCalls, [false, false])
        assert.ok(Array.isArray(state.menu) && state.menu.length > 0, 'Application menu stays installed for accelerators')
        assert.ok(state.menu.some(item => item.label === '文件'))
      } else {
        assert.equal(state.menuBarVisibilityCalls, undefined)
        assert.equal(state.autoHideMenuBarCalls, undefined)
      }
    } finally { await state.dispose() }
  }
})

test('renderer console-message never forwards raw GPU/imageLevel logs when CORE_RENDER_DIAGNOSTICS is off (#2635)', async () => {
  const previous = process.env.CORE_RENDER_DIAGNOSTICS
  delete process.env.CORE_RENDER_DIAGNOSTICS
  const state = await host()
  const logged = []
  const origLog = console.log
  console.log = (...args) => { logged.push(args.join(' ')) }
  try {
    state.window.webContents.emit('console-message', {}, 2, 'GPU error at /private/secret/doc-123', 1, 'app.js')
    state.window.webContents.emit('console-message', {}, 1, '[imageLevel] node=secret-node-9', 2, 'app.js')
    state.window.webContents.emit('console-message', {}, 1, '[Image Pixel Check] raw payload', 3, 'app.js')
    state.window.webContents.emit('console-message', {}, 1, '[render-diag] {"v":1,"source":"main","session":1,"seq":1,"at":1,"event":"tile"}', 4, 'app.js')
    assert.deepEqual(logged, [])
  } finally {
    console.log = origLog
    if (previous === undefined) delete process.env.CORE_RENDER_DIAGNOSTICS
    else process.env.CORE_RENDER_DIAGNOSTICS = previous
    await state.dispose()
  }
})

test('the real host gates Windows shader cache opt-in and cold-start launch flags by platform', async () => {
  const savedCache = process.env.CORE_GPU_SHADER_CACHE_LIMITS
  const savedReference = process.env.CORE_GPU_COLD_START_REFERENCE
  const savedPrograms = process.env.CORE_GPU_COLD_START_PROGRAMS
  try {
    delete process.env.CORE_GPU_COLD_START_REFERENCE
    delete process.env.CORE_GPU_COLD_START_PROGRAMS
    for (const [platform, value, expectedCache, expectedColdStart] of [
      ['win32', 'auto', undefined, true],
      ['win32', undefined, undefined, true],
      ['win32', 'on', 'AggressiveShaderCacheLimits', true],
      ['win32', 'off', undefined, true],
      ['darwin', undefined, undefined, false],
      ['darwin', 'on', undefined, false],
      ['linux', 'on', undefined, false],
    ]) {
      if (value === undefined) delete process.env.CORE_GPU_SHADER_CACHE_LIMITS
      else process.env.CORE_GPU_SHADER_CACHE_LIMITS = value
      const state = await host({ platform })
      try {
        assert.equal(state.switches.get('enable-features'), expectedCache, `${platform} cache=${value}`)
        const args = state.windows[0]?.options?.webPreferences?.additionalArguments ?? []
        assert.equal(args.includes('--core-gpu-cold-start-reference'), expectedColdStart, `${platform} reference`)
        assert.equal(args.includes('--core-gpu-cold-start-programs'), expectedColdStart, `${platform} programs`)
      } finally { await state.dispose() }
    }
    process.env.CORE_GPU_COLD_START_REFERENCE = 'off'
    process.env.CORE_GPU_COLD_START_PROGRAMS = 'off'
    delete process.env.CORE_GPU_SHADER_CACHE_LIMITS
    const winOff = await host({ platform: 'win32' })
    try {
      const args = winOff.windows[0]?.options?.webPreferences?.additionalArguments ?? []
      assert.equal(args.includes('--core-gpu-cold-start-reference'), false)
      assert.equal(args.includes('--core-gpu-cold-start-programs'), false)
    } finally { await winOff.dispose() }
  } finally {
    if (savedCache === undefined) delete process.env.CORE_GPU_SHADER_CACHE_LIMITS
    else process.env.CORE_GPU_SHADER_CACHE_LIMITS = savedCache
    if (savedReference === undefined) delete process.env.CORE_GPU_COLD_START_REFERENCE
    else process.env.CORE_GPU_COLD_START_REFERENCE = savedReference
    if (savedPrograms === undefined) delete process.env.CORE_GPU_COLD_START_PROGRAMS
    else process.env.CORE_GPU_COLD_START_PROGRAMS = savedPrograms
  }
})

test('#2765 & #2766 & #5938: picked-file IPC blocks profile/hidden/symlink paths, binds dropped .fd to the writable source, and validates design-agent-stream', async () => {
  const state = await host()
  const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-picked-outside-')))
  try {
    // 1. Sensitive file inside userData must be rejected by large-document-open-file & open-picked-fd.
    const secretJson = path.join(state.root, 'design-agent-providers.json')
    await writeFile(secretJson, '{"providers":[{"apiKey":"sk-secret"}]}')
    const profileDeny = await state.invoke('large-document-open-file', { path: secretJson })
    assert.equal(profileDeny.status, 'error')
    assert.equal(profileDeny.code, 'INVALID_PATH')
    assert.equal(state.requests.some(r => r.method === 'large.open'), false)

    // 2. Hidden dot-directory file outside userData must be rejected.
    const dotDir = path.join(outside, '.docker')
    await mkdir(dotDir, { recursive: true })
    const dockerCfg = path.join(dotDir, 'config.json')
    await writeFile(dockerCfg, '{"auths":{"registry":"secret"}}')
    const hiddenDeny = await state.invoke('large-document-open-file', { path: dockerCfg })
    assert.equal(hiddenDeny.status, 'error')
    assert.equal(hiddenDeny.code, 'INVALID_PATH')

    // 3. Regular .fd outside userData uses the normal accepted source binding so dropped-file Save works (#5938).
    const outsideFd = path.join(outside, 'dropped.fd')
    await writeFile(outsideFd, '{"schemaVersion":1}')
    const picked = await state.invoke('open-picked-fd', { path: outsideFd })
    assert.equal(picked.status, 'ok')
    assert.equal(picked.readonly, false)
    assert.equal(typeof picked.sourceKey, 'string')
    assert.equal((await state.invoke('document-accept', { handle: picked.handle })).status, 'ok')
    const saved = await state.invoke('source-save', { handle: picked.handle, documentJson: '{"schemaVersion":1,"name":"dropped copy"}' })
    assert.equal(saved.status, 'ok')
    assert.equal(state.requests.some(r => r.method === 'save'), true)
    assert.deepEqual(state.documents.get(outsideFd), { schemaVersion: 1, name: 'dropped copy' })

    // 4. Leaf symlink in readNativeImport (open-file-dialog) and open-picked-fd must fail closed on POSIX.
    if (process.platform !== 'win32') {
      const realSvg = path.join(outside, 'real.svg')
      const linkSvg = path.join(outside, 'link.svg')
      await writeFile(realSvg, '<svg xmlns="http://www.w3.org/2000/svg"/>')
      await symlink(realSvg, linkSvg)
      state.electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [linkSvg] })
      const symImport = await state.invoke('open-file-dialog')
      assert.equal(symImport.status, 'error')
      assert.equal(symImport.code, 'INVALID_PATH')

      const linkFd = path.join(outside, 'link.fd')
      await symlink(outsideFd, linkFd)
      const symFd = await state.invoke('open-picked-fd', { path: linkFd })
      assert.equal(symFd.status, 'error')
      assert.equal(symFd.code, 'INVALID_PATH')
    }

    // 5. design-agent-stream validates payload keys and wraps errors via resultError.
    const badStream = await state.invoke('design-agent-stream', { sessionId: 's', evilKey: 'nope' })
    assert.equal(badStream.status, 'error')
    assert.equal(badStream.code, 'INVALID_REQUEST')
  } finally {
    try { await state.dispose() } finally { await rm(outside, { recursive: true, force: true }) }
  }
})

test('#2825: Finder/windowless open-file enqueues svg/svgz/pdf/json, shifts permanent open-pending-import errors, aligns raster/fig limits, and enforces admitPickedFilePath', async () => {
  const state = await host()
  const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-2825-outside-')))
  try {
    const missingSvg = path.join(outside, 'missing.svg')
    const validSvg = path.join(outside, 'hero.svg')
    const validJson = path.join(outside, 'ir.json')
    const validPdf = path.join(outside, 'sheet.pdf')
    const validSvgz = path.join(outside, 'icon.svgz')
    const avifPath = path.join(outside, 'photo.avif')
    const bmpPath = path.join(outside, 'photo.bmp')
    const bigPngPath = path.join(outside, 'too-big.png')
    const profileJson = path.join(state.root, 'design-agent-providers.json')
    const hiddenDir = path.join(outside, '.hidden-dir')
    const hiddenSvg = path.join(hiddenDir, 'secret.svg')
    await mkdir(hiddenDir, { recursive: true })
    await writeFile(validSvg, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')
    await writeFile(validJson, '{"ok":true}')
    await writeFile(validPdf, '%PDF-1.7\n')
    await writeFile(validSvgz, Buffer.from([0x1f, 0x8b, 0x08, 0x00]))
    await writeFile(avifPath, 'fake-avif')
    await writeFile(bmpPath, 'BMfake')
    await writeFile(bigPngPath, Buffer.alloc(8 * 1024 * 1024 + 1))
    await writeFile(profileJson, '{"providers":[]}')
    await writeFile(hiddenSvg, '<svg xmlns="http://www.w3.org/2000/svg"/>')

    // AVIF bytes go to the bounded decoder without disclosing the selected path.
    state.electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [avifPath] })
    const avifResult = await state.invoke('open-file-dialog')
    assert.equal(avifResult.status, 'ok')
    assert.equal(avifResult.kind, 'image')
    assert.equal('path' in avifResult, false)
    assert.equal(Buffer.from(avifResult.bytes).toString(), 'fake-avif')

    // 1. Reject .bmp, >8 MiB image, userData file, and hidden path in open-file-dialog.
    for (const [candidate, expectedCode] of [
      [bmpPath, 'UNSUPPORTED_FORMAT'],
      [bigPngPath, 'IMAGE_TOO_LARGE'],
      [profileJson, 'INVALID_PATH'],
      [hiddenSvg, 'INVALID_PATH'],
    ]) {
      state.electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [candidate] })
      const res = await state.invoke('open-file-dialog')
      assert.equal(res.status, 'error', candidate)
      assert.equal(res.code, expectedCode, candidate)
    }

    // 2. Host-owned open-file-dialog admits a regular file via a symlinked non-hidden
    // user directory outside privateRoots (#3214, matching .fd parent canonicalization),
    // while still rejecting symlinked ancestors pointing to hidden dirs or userData,
    // and open-pending-import/renderer-picked paths still reject ancestor symlinks.
    if (process.platform !== 'win32') {
      const realDir = path.join(outside, 'real-dir')
      const linkDir = path.join(outside, 'link-dir')
      const linkHidden = path.join(outside, 'link-hidden')
      const linkProfile = path.join(outside, 'link-profile')
      await mkdir(realDir, { recursive: true })
      await writeFile(path.join(realDir, 'nested.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
      await writeFile(path.join(realDir, 'nested.json'), '{"ok":true}')
      await symlink(realDir, linkDir)
      await symlink(hiddenDir, linkHidden)
      await symlink(state.root, linkProfile)

      state.electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(linkDir, 'nested.svg')] })
      const okAncestor = await state.invoke('open-file-dialog')
      assert.equal(okAncestor.status, 'ok')
      assert.equal(okAncestor.displayName, 'nested.svg')

      state.electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(linkHidden, 'secret.svg')] })
      const hiddenEscape = await state.invoke('open-file-dialog')
      assert.equal(hiddenEscape.status, 'error')
      assert.equal(hiddenEscape.code, 'INVALID_PATH')

      state.electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(linkProfile, 'design-agent-providers.json')] })
      const profileEscape = await state.invoke('open-file-dialog')
      assert.equal(profileEscape.status, 'error')
      assert.equal(profileEscape.code, 'INVALID_PATH')

      // Unsolicited / renderer-supplied paths still reject ancestor symlinks.
      const rendererPicked = await state.invoke('large-document-open-file', { path: path.join(linkDir, 'nested.json') })
      assert.equal(rendererPicked.status, 'error')
      assert.equal(rendererPicked.code, 'INVALID_PATH')
    }

    // 3. Finder open-file accepts .svg/.svgz/.pdf/.json AND open-pending-import shifts permanent errors without head-of-line blocking!
    const emitOpenFile = filePath => {
      let prevented = false
      state.electron.app.emit('open-file', { preventDefault() { prevented = true } }, filePath)
      assert.equal(prevented, true)
    }
    emitOpenFile(missingSvg)
    emitOpenFile(profileJson)
    emitOpenFile(validSvg)
    emitOpenFile(validSvgz)
    emitOpenFile(validPdf)
    emitOpenFile(validJson)

    // open-pending returns cancelled (not throw) when head is non-.fd.
    assert.deepEqual(await state.invoke('open-pending'), { status: 'cancelled' })

    // Permanent errors (NOT_FOUND, INVALID_PATH) report error once and shift the queue head.
    const firstErr = await state.invoke('open-pending-import')
    assert.equal(firstErr.status, 'error')
    assert.equal(firstErr.code, 'NOT_FOUND')

    const secondErr = await state.invoke('open-pending-import')
    assert.equal(secondErr.status, 'error')
    assert.equal(secondErr.code, 'INVALID_PATH')

    // Subsequent valid svg, svgz, pdf, json items open cleanly in FIFO order!
    for (const expectedName of ['hero.svg', 'icon.svgz', 'sheet.pdf', 'ir.json']) {
      const item = await state.invoke('open-pending-import')
      assert.equal(item.status, 'ok', expectedName)
      assert.equal(item.kind, 'import', expectedName)
      assert.equal(item.displayName, expectedName)
      assert.ok(item.bytes instanceof Uint8Array && item.bytes.byteLength > 0)
    }
    assert.deepEqual(await state.invoke('open-pending-import'), { status: 'cancelled' })

    // 4. Windowless File > Open… admits .svg and opens a window with openPending command.
    assert.equal((await state.invoke('set-interface-locale', 'en')).status, 'ok')
    state.window.close()
    await state.invoke('close-response', { requestId: state.sent.at(-1)[1].requestId, allow: true })
    state.finishClose()
    state.sent.length = 0
    const openMenu = state.menu.find(item => item.label === 'File').submenu.find(item => item.label === 'Open…')
    state.electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [validSvg] })
    openMenu.click()
    await state.waitFor(() => state.windows.length === 2)
    assert.equal((await state.invoke('renderer-ready')).status, 'ok')
    assert.deepEqual(state.sent, [['design-desktop:command', 'openPending']])
    const openedSvg = await state.invoke('open-pending-import')
    assert.equal(openedSvg.status, 'ok')
    assert.equal(openedSvg.displayName, 'hero.svg')
  } finally {
    await rm(outside, { recursive: true, force: true })
    await state.dispose()
  }
})

test('save-export-file, save-export-folder, and reveal-export validate inputs, write atomically, and keep native paths host-owned', async () => {
  const state = await host()
  try {
    const outDir = path.join(state.root, 'exports')
    await mkdir(outDir, { recursive: true })
    // Cross the bounded staging readback boundary with a non-empty tail.
    const pngBytes = new Uint8Array(1024 * 1024 + 37).fill(17)
    pngBytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    pngBytes[pngBytes.length - 1] = 33
    const jpgBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 4, 5])

    // Single-file cancelled dialog
    state.save.push({ canceled: true })
    const cancelledSingle = await state.invoke('save-export-file', { defaultName: 'hero.png', bytes: pngBytes })
    assert.deepEqual(cancelledSingle, { status: 'cancelled', saved: false, cancelled: true })

    // Single-file invalid extension rejected before dialog
    const badExt = await state.invoke('save-export-file', { defaultName: 'evil.sh', bytes: pngBytes })
    assert.equal(badExt.status, 'error')
    assert.equal(badExt.code, 'EXPORT_SAVE_REJECTED')

    // Single-file atomic save + opaque reveal token (no raw path leaked to renderer)
    const singleTarget = path.join(outDir, 'hero.png')
    state.save.push({ canceled: false, filePath: singleTarget })
    const savedSingle = await state.invoke('save-export-file', {
      defaultName: 'hero.png',
      bytes: pngBytes,
      filters: [{ name: 'PNG', extensions: ['png'] }],
    })
    assert.equal(savedSingle.status, 'ok')
    assert.equal(savedSingle.saved, true)
    assert.equal(savedSingle.displayName, 'hero.png')
    assert.ok(!('path' in savedSingle))
    assert.deepEqual(new Uint8Array(await readFile(singleTarget)), pngBytes)

    // Dotted names append the output extension; an appended collision prompts
    // for overwrite confirmation instead of silently replacing or rejecting.
    state.save.push({ canceled: false, filePath: path.join(outDir, 'Release v1.2') })
    const dottedSingle = await state.invoke('save-export-file', {
      defaultName: 'Release v1.2.png',
      bytes: pngBytes,
      filters: [{ name: 'PNG', extensions: ['png'] }],
    })
    assert.equal(dottedSingle.status, 'ok')
    assert.equal(dottedSingle.displayName, 'Release v1.2.png')
    assert.deepEqual(new Uint8Array(await readFile(path.join(outDir, 'Release v1.2.png'))), pngBytes)
    const replacementPng = Uint8Array.from(pngBytes)
    replacementPng[replacementPng.length - 1] = 44
    state.save.push({ canceled: false, filePath: path.join(outDir, 'Release v1.2') })
    const declinedSingle = await state.invoke('save-export-file', {
      defaultName: 'Release v1.2.png',
      bytes: replacementPng,
      filters: [{ name: 'PNG', extensions: ['png'] }],
    })
    assert.deepEqual(declinedSingle, { status: 'cancelled', saved: false, cancelled: true })
    assert.deepEqual(new Uint8Array(await readFile(path.join(outDir, 'Release v1.2.png'))), pngBytes)
    state.save.push({ canceled: false, filePath: path.join(outDir, 'Release v1.2') })
    state.messages.push({ response: 1 })
    const replacedSingle = await state.invoke('save-export-file', {
      defaultName: 'Release v1.2.png',
      bytes: replacementPng,
      filters: [{ name: 'PNG', extensions: ['png'] }],
    })
    assert.equal(replacedSingle.status, 'ok')
    assert.equal(replacedSingle.displayName, 'Release v1.2.png')
    assert.deepEqual(new Uint8Array(await readFile(path.join(outDir, 'Release v1.2.png'))), replacementPng)

    // Reveal uses opaque token only; unknown token fails closed.
    const revealed = await state.invoke('reveal-export', { token: savedSingle.revealToken })
    assert.equal(revealed.status, 'ok')
    assert.equal(state.revealed.at(-1), await realpath(singleTarget))
    const badReveal = await state.invoke('reveal-export', { token: '00000000-0000-0000-0000-000000000000' })
    assert.equal(badReveal.status, 'error')
    assert.equal(badReveal.code, 'UNKNOWN_EXPORT_TOKEN')

    // Multi-asset folder export rejects traversal / separators before touching disk
    const traversal = await state.invoke('save-export-folder', {
      files: [{ relativeName: '../escape.png', bytes: pngBytes }],
    })
    assert.equal(traversal.status, 'error')
    assert.equal(traversal.code, 'EXPORT_SAVE_REJECTED')

    // Multi-asset folder export writes all files atomically and prompts on overwrite
    const folderDir = path.join(state.root, 'batch-out')
    await mkdir(folderDir, { recursive: true })
    state.open.push({ canceled: false, filePaths: [folderDir] })
    const savedFolder = await state.invoke('save-export-folder', {
      title: 'Export Icons',
      files: [
        { relativeName: 'icon@1x.png', bytes: pngBytes },
        { relativeName: 'icon@2x.jpg', bytes: jpgBytes },
      ],
    })
    assert.equal(savedFolder.status, 'ok')
    assert.equal(savedFolder.saved, true)
    assert.equal(savedFolder.count, 2)
    assert.equal(savedFolder.directoryName, 'batch-out')
    assert.deepEqual(savedFolder.files, ['icon@1x.png', 'icon@2x.jpg'])
    assert.ok(!('path' in savedFolder))
    assert.deepEqual(new Uint8Array(await readFile(path.join(folderDir, 'icon@1x.png'))), pngBytes)
    assert.deepEqual(new Uint8Array(await readFile(path.join(folderDir, 'icon@2x.jpg'))), jpgBytes)

    // Nested relative paths preserve Android density folders and slash layer names.
    state.open.push({ canceled: false, filePaths: [folderDir] })
    const nestedFolder = await state.invoke('save-export-folder', {
      files: [{ relativeName: 'mdpi/Icons/Home.png', bytes: pngBytes }],
    })
    assert.equal(nestedFolder.status, 'ok')
    assert.deepEqual(nestedFolder.files, ['mdpi/Icons/Home.png'])
    assert.deepEqual(new Uint8Array(await readFile(path.join(folderDir, 'mdpi', 'Icons', 'Home.png'))), pngBytes)
    const nestedTraversal = await state.invoke('save-export-folder', {
      files: [{ relativeName: 'icons/../../escape.png', bytes: pngBytes }],
    })
    assert.equal(nestedTraversal.status, 'error')
    assert.equal(nestedTraversal.code, 'EXPORT_SAVE_REJECTED')

    // Second export to same folder prompts for overwrite; cancelling leaves files untouched.
    state.open.push({ canceled: false, filePaths: [folderDir] })
    state.messages.push({ response: 0 })
    const overwriteCancelled = await state.invoke('save-export-folder', {
      files: [{ relativeName: 'icon@1x.png', bytes: Uint8Array.from([9, 9, 9]) }],
    })
    assert.deepEqual(overwriteCancelled, { status: 'cancelled', saved: false, cancelled: true })
    assert.deepEqual(new Uint8Array(await readFile(path.join(folderDir, 'icon@1x.png'))), pngBytes)

    // Symlink escape inside destination folder fails closed without following symlink.
    const outside = path.join(state.root, 'outside.png')
    await writeFile(outside, 'keep')
    await symlink(outside, path.join(folderDir, 'linked.png'))
    state.open.push({ canceled: false, filePaths: [folderDir] })
    const symlinkRejected = await state.invoke('save-export-folder', {
      files: [{ relativeName: 'linked.png', bytes: pngBytes }],
    })
    assert.equal(symlinkRejected.status, 'error')
    assert.equal(symlinkRejected.code, 'EXPORT_SAVE_REJECTED')
    assert.equal(await readFile(outside, 'utf8'), 'keep')
  } finally {
    await state.dispose()
  }
})

test('#1946: export-assets-directory writes nested relative subdirectories safely and rejects traversal', async () => {
  const state = await host()
  try {
    const outDir = path.join(state.root, 'exported-assets')
    await mkdir(outDir, { recursive: true })
    state.electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [outDir] })
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const ok = await state.invoke('export-assets-directory', {
      entries: [
        { path: 'mdpi/Icon.png', bytes: pngBytes },
        { path: 'xhdpi/Icon.png', bytes: pngBytes },
      ],
    })
    assert.equal(ok.status, 'ok')
    assert.equal(ok.count, 2)
    assert.equal(ok.displayName, 'exported-assets')
    assert.ok(!('path' in ok))
    assert.deepEqual(await readFile(path.join(outDir, 'mdpi', 'Icon.png')), Buffer.from(pngBytes))
    assert.deepEqual(await readFile(path.join(outDir, 'xhdpi', 'Icon.png')), Buffer.from(pngBytes))

    // Existing same-name files require explicit confirmation before overwrite.
    const sentinel = Uint8Array.from([7, 8, 9, 10])
    await writeFile(path.join(outDir, 'mdpi', 'Icon.png'), sentinel)
    const promptsBefore = state.prompts.length
    state.messages.push({ response: 0 })
    const declined = await state.invoke('export-assets-directory', {
      entries: [{ path: 'mdpi/Icon.png', bytes: pngBytes }],
    })
    assert.deepEqual(declined, { status: 'cancelled' })
    assert.equal(state.prompts.length, promptsBefore + 1)
    assert.equal(state.prompts.at(-1).defaultId, 0)
    assert.deepEqual(await readFile(path.join(outDir, 'mdpi', 'Icon.png')), Buffer.from(sentinel))

    state.messages.push({ response: 1 })
    const replaced = await state.invoke('export-assets-directory', {
      entries: [{ path: 'mdpi/Icon.png', bytes: pngBytes }],
    })
    assert.equal(replaced.status, 'ok')
    assert.equal(replaced.count, 1)
    assert.deepEqual(await readFile(path.join(outDir, 'mdpi', 'Icon.png')), Buffer.from(pngBytes))

    const bad = await state.invoke('export-assets-directory', {
      entries: [{ path: '../escape.png', bytes: pngBytes }],
    })
    assert.equal(bad.status, 'error')
    assert.equal(bad.code, 'PRODUCT_EXPORT_REJECTED')
  } finally {
    await state.dispose()
  }
})

test('#1946: Finder open-file queues .sketch and .fig alongside .fd and exposes native menu export/place entries', async () => {
  const state = await host({ platform: 'darwin' })
  const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-1946-outside-')))
  try {
    const figPath = path.join(outside, 'sample.fig')
    const figBytes = Buffer.from('fig-kiwi-test')
    await writeFile(figPath, figBytes)
    assert.deepEqual(await state.invoke('renderer-ready'), { status: 'ok' })
    state.electron.app.emit('open-file', { preventDefault() {} }, figPath)
    assert.deepEqual(await state.invoke('renderer-ready'), { status: 'ok', hasPendingOpen: true })
    assert.deepEqual(await state.invoke('open-pending'), { status: 'cancelled' })
    const pending = await state.invoke('open-pending-import')
    assert.equal(pending.status, 'ok')
    assert.equal(pending.kind, 'import')
    assert.equal(pending.displayName, 'sample.fig')
    assert.deepEqual(Buffer.from(pending.bytes), figBytes)
    assert.ok(!('path' in pending))
    assert.deepEqual(await state.invoke('renderer-ready'), { status: 'ok' })

    assert.equal((await state.invoke('set-interface-locale', 'en')).status, 'ok')
    const figmaFile = state.menu.find(item => item.label === 'File').submenu
    assert.ok(figmaFile.find(item => item.label === 'Place Image…'))
    assert.ok(figmaFile.find(item => item.label === 'Export…'))
    assert.ok(figmaFile.find(item => item.label === 'Export Figma (.fig)'))
    assert.ok(figmaFile.find(item => item.label === 'Export Sketch (.sketch)'))

    assert.equal((await state.invoke('set-interface-mode', 'sketch')).status, 'ok')
    const sketchInsert = state.menu.find(item => item.label === 'Insert').submenu
    assert.ok(sketchInsert.find(item => item.label === 'Image…'))
  } finally {
    await rm(outside, { recursive: true, force: true })
    await state.dispose()
  }
})

test('#3239 Sketch Insert > Image primes renderer user activation before place-image', async () => {
  const state = await host({ platform: 'linux' })
  try {
    assert.equal((await state.invoke('set-interface-locale', 'en')).status, 'ok')
    assert.equal((await state.invoke('renderer-ready')).status, 'ok')
    assert.equal((await state.invoke('set-interface-mode', 'sketch')).status, 'ok')
    const primed = []
    state.window.webContents.executeJavaScript = async (code, userGesture) => {
      primed.push([code, userGesture])
      return undefined
    }
    state.sent.length = 0
    const insert = state.menu.find(item => item.label === 'Insert').submenu
    insert.find(item => item.label === 'Image…').click()
    await state.waitFor(() => state.sent.length === 1)
    assert.deepEqual(primed, [['1', true]])
    assert.deepEqual(state.sent, [['design-desktop:command', 'place-image']])

    // Other menu commands still reach the renderer directly without priming.
    state.sent.length = 0
    primed.length = 0
    insert.find(item => item.label === 'Rectangle').click()
    assert.deepEqual(primed, [])
    assert.deepEqual(state.sent, [['design-desktop:command', 'set-tool-rectangle']])
  } finally {
    await state.dispose()
  }
})

test('#3635 #3653 #3654 Linux File menu Open and exports dispatch renderer commands and host dialogs stay host-owned', async () => {
  const state = await host({ platform: 'linux' })
  try {
    assert.equal((await state.invoke('set-interface-locale', 'en')).status, 'ok')
    for (const mode of ['sketch', 'figma']) {
      assert.equal((await state.invoke('set-interface-mode', mode)).status, 'ok')
      const file = state.menu.find(item => item.label === 'File')?.submenu
      assert.ok(file)
      for (const [label, command] of [
        ['Open…', 'open'],
        ['Export Figma (.fig)', 'export-fig'],
        ['Export Sketch (.sketch)', 'export-sketch'],
      ]) {
        const item = file.find(entry => entry.label === label)
        assert.ok(item, `${mode} ${label}`)
        state.sent.length = 0
        item.click()
        await state.waitFor(() => state.sent.length > 0)
        assert.deepEqual(state.sent, [['design-desktop:command', command]])
      }
    }

    const fixtureDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-linux-file-menu-')))
    try {
      const sketchPath = path.join(fixtureDir, '117.sketch')
      await writeFile(sketchPath, 'sketch-fixture-bytes')
      const openOptions = []
      state.electron.dialog.showOpenDialog = async (...args) => {
        openOptions.push(args.at(-1))
        return state.open.shift() || { canceled: true, filePaths: [] }
      }
      state.open.push({ canceled: false, filePaths: [sketchPath] })
      const opened = await state.invoke('open-file-dialog')
      assert.equal(opened.status, 'ok')
      assert.equal(opened.kind, 'import')
      assert.equal(opened.displayName, '117.sketch')
      assert.equal(new TextDecoder().decode(opened.bytes), 'sketch-fixture-bytes')
      assert.equal(JSON.stringify(opened).includes(fixtureDir), false)
      assert.equal(openOptions.at(-1).title, 'Open Futureox Design file')
      assert.ok(openOptions.at(-1).filters.some(filter => filter.extensions.includes('sketch')))

      // Negative controls: the renderer cannot supply a path or bypass the
      // dialog; a cancelled dialog returns no bytes and performs no IO.
      const dialogCallsBefore = openOptions.length
      const rejectedPath = await state.invoke('open-file-dialog', { path: sketchPath })
      assert.equal(rejectedPath.status, 'error')
      assert.equal(rejectedPath.code, 'INVALID_REQUEST')
      assert.equal(JSON.stringify(rejectedPath).includes(fixtureDir), false)
      assert.equal(openOptions.length, dialogCallsBefore)
      const before = state.requests.length
      const cancelled = await state.invoke('open-file-dialog')
      assert.deepEqual(cancelled, { status: 'cancelled' })
      assert.equal(openOptions.at(-1).title, 'Open Futureox Design file')
      assert.equal(state.requests.length, before)

      // Blob export handler accepts only own-window .fig/.sketch downloads and
      // keeps the host-owned save dialog filename/extension; other paths fail closed.
      for (const [filename, extra, allowed] of [
        ['117.fig', 32, true],
        ['117.sketch', 32, true],
        ['117.fig', 76 * 1024 * 1024, true],
        ['117.exe', 32, false],
        ['117.png', 65 * 1024 * 1024, false],
        ['117.fig', 513 * 1024 * 1024, false],
      ]) {
        let options, blocked = 0
        const item = Object.assign(new EventEmitter(), {
          getFilename: () => filename,
          getURL: () => 'blob:design-app://app/11111111-1111-4111-8111-111111111111',
          getInitiatorOrigin: () => 'design-app://app',
          getReceivedBytes: () => 8,
          getTotalBytes: () => extra,
          setSaveDialogOptions(value) { options = value },
          cancel() {},
        })
        state.session.emit('will-download', { preventDefault() { blocked += 1 } }, item, state.window.webContents)
        assert.equal(blocked, allowed ? 0 : 1, filename)
        if (allowed) {
          assert.equal(options.defaultPath, filename)
          assert.deepEqual(options.filters, [{
            name: 'Design export',
            extensions: [filename.endsWith('.fig') ? 'fig' : 'sketch'],
          }])
          assert.deepEqual(options.properties, ['showOverwriteConfirmation'])
        } else {
          assert.equal(options, undefined)
        }
      }
    } finally {
      await rm(fixtureDir, { recursive: true, force: true })
    }
  } finally { await state.dispose() }
})

test('#2888 a Linux host that blocks AF_UNIX skips the single-instance lock and still opens the window', async () => {
  const state = await host({ platform: 'linux', unixDomainSockets: { available: false, code: 'EPERM' } })
  try {
    assert.equal(state.singleInstanceLockRequests, 0)
    assert.equal(state.quitCalls, 0)
    assert.equal(state.windows.length, 1)
    assert.equal((await state.invoke('renderer-ready')).status, 'ok')
  } finally {
    await state.dispose()
  }
})

test('#2888 a Linux host with AF_UNIX keeps requesting the single-instance lock before opening the window', async () => {
  // A Windows host cannot perform the emulated Linux transport probe.
  const state = await host({ platform: 'linux', unixDomainSockets: process.platform === 'win32' ? { available: true } : undefined })
  try {
    assert.equal(state.singleInstanceLockRequests, 1)
    assert.equal(state.quitCalls, 0)
    assert.equal(state.windows.length, 1)
  } finally {
    await state.dispose()
  }
})

test('Linux command rows preserve old Sketch commands and use literal shortcut columns', async () => {
  const state = await host({ platform: 'linux' })
  try {
    for (const mode of ['sketch', 'figma']) {
      await state.invoke('set-interface-mode', mode)
      const result = await state.invoke('linux-menu-model')
      assert.equal(result.status, 'ok')
      assert.equal(result.mode, mode)
      const rows = result.groups.flat()
      const shortcuts = new Map(rows.map(row => [row.command, row.shortcut]))
      assert.equal(shortcuts.get('settings'), 'Ctrl+,')
      if (mode === 'figma') assert.equal(shortcuts.get('paste-over-selection'), 'Ctrl+Shift+V')
      if (mode === 'sketch') {
        assert.equal(shortcuts.get('sketch-document-settings'), 'Ctrl+Shift+,')
        assert.equal(shortcuts.get('toggle-ui'), 'Ctrl+.')
        for (const command of ['convert-groups-to-frames', 'sketch-reduce-file-size', 'paste-interactions', 'sketch-width-fit'])
          assert.ok(shortcuts.has(command), command)
      }
      for (const row of rows) {
        assert.doesNotMatch(row.label, /\t|Ctrl\+[.,]/)
        assert.doesNotMatch(row.shortcut, /Comma|Period/)
        assert.equal('click' in row || 'path' in row || 'grant' in row, false)
      }
      const pluginLabel = mode === 'sketch' ? '管理插件…' : '打开插件宿主…'
      const pluginRow = rows.find(row => row.label === pluginLabel)
      assert.ok(pluginRow, `${mode} Plugins menu exposes ${pluginLabel}`)
      assert.equal(pluginRow.command, 'plugins')
      assert.equal(rows.some(row => /^(?:启用本机自动化|停用本机自动化|Enable local automation|Disable local automation)/.test(row.label)), false,
        'Linux custom plugin menus must not expose native automation authorization actions')
    }
    assert.equal((await state.invoke('linux-menu-model', { command: 'save' })).status, 'error')
    assert.equal(state.handlers.has('design-desktop:linux-menu-popup'), false,
      'Linux must not expose a native GTK popup path for the application menu')
  } finally {
    await state.dispose()
  }
})

test('#5359 Linux linux-menu-model checks validated appearance and emits menu-updated notifications', async () => {
  const state = await host({ platform: 'linux' })
  try {
    await state.invoke('set-interface-locale', 'en')
    const checkedAppearance = model => model.groups.flat()
      .filter(row => row.command.startsWith('appearance-') && row.checked)
      .map(row => row.command)

    assert.deepEqual(checkedAppearance(await state.invoke('linux-menu-model')), ['appearance-system'])

    state.sent = []
    await state.invoke('appearance-set', 'dark')
    assert.ok(state.sent.some(entry => entry[0] === 'design-desktop:menu-updated'), 'appearance-set notifies menu-updated')
    assert.deepEqual(checkedAppearance(await state.invoke('linux-menu-model')), ['appearance-dark'])

    await state.invoke('appearance-set', 'light')
    assert.deepEqual(checkedAppearance(await state.invoke('linux-menu-model')), ['appearance-light'])
    await state.invoke('appearance-set', 'system')
    assert.deepEqual(checkedAppearance(await state.invoke('linux-menu-model')), ['appearance-system'])

    // The host pushes menu-updated synchronously inside set-interface-mode before
    // its IPC promise resolves, so renderers never race with microtask polling.
    state.sent = []
    const modeUpdate = state.invoke('set-interface-mode', 'sketch')
    assert.ok(state.sent.some(entry => entry[0] === 'design-desktop:menu-updated' && entry[1].mode === 'sketch'),
      'menu-updated for sketch is sent synchronously inside set-interface-mode before invoke resolves')
    assert.equal((await modeUpdate).status, 'ok')
    assert.deepEqual(checkedAppearance(await state.invoke('linux-menu-model')), ['appearance-system'])

    state.sent = []
    const enabled = Object.fromEntries(editorMenuCommands.map(command => [command, command === 'copy']))
    assert.equal((await state.invoke('set-editor-menu-state', { mode: 'sketch', enabled, sketchPathAction: 'none' })).status, 'ok')
    assert.ok(state.sent.some(entry => entry[0] === 'design-desktop:menu-updated'), 'set-editor-menu-state notifies menu-updated')
    const enabledRow = (await state.invoke('linux-menu-model')).groups.flat().find(row => row.command === 'copy')
    assert.equal(enabledRow?.disabled, false)
  } finally {
    await state.dispose()
  }
})

import fsForLateFolderTest from 'node:fs/promises'
import { syncBuiltinESMExports as syncLateFolderImports } from 'node:module'
test('generic folder late rename failure reports its partial filenames', async () => {
 const state=await host({platform:'linux'})
 const root=path.join(state.root,'late-folder-export'), realRename=fsForLateFolderTest.rename
 const a=path.join(root,'A.png'),b=path.join(root,'B.png')
 const priorA=Buffer.from('priorA'),priorB=Buffer.from('priorB')
 const payload=Uint8Array.from([137,80,78,71,13,10,26,10,1])
 const files=[{relativeName:'A.png',bytes:payload},{relativeName:'B.png',bytes:payload}]
 let injected=false
 try{
  await mkdir(root);await writeFile(a,priorA);await writeFile(b,priorB)
  state.open.push({canceled:false,filePaths:[root]});state.messages.push({response:0})
  assert.deepEqual(await state.invoke('save-export-folder',{files}),{status:'cancelled',saved:false,cancelled:true})
  assert.deepEqual(await readFile(a),priorA);assert.deepEqual(await readFile(b),priorB)
  fsForLateFolderTest.rename=async (src,dst)=>{
   if(!injected&&dst===b&&String(src).endsWith('.tmp')){
    injected=true;assert.deepEqual(new Uint8Array(await readFile(a)),payload)
    throw Object.assign(new Error('test late rename failure'),{code:'EIO'})
   }
   return realRename(src,dst)
  };syncLateFolderImports()
  state.open.push({canceled:false,filePaths:[root]});state.messages.push({response:1})
  const result=await state.invoke('save-export-folder',{files}).catch(e=>({rejected:true,code:e.code,message:e.message,files:e.files??null}))
  assert(injected);assert.deepEqual(new Uint8Array(await readFile(a)),payload);assert.deepEqual(await readFile(b),priorB)
  assert.deepEqual((await fsForLateFolderTest.readdir(root)).sort(),['A.png','B.png'])
  assert.equal(result?.status,'error');assert.equal(result?.code,'EXPORT_FOLDER_PARTIAL')
  assert.deepEqual(result.writtenFiles,['A.png']);assert.equal(result.failedFile,'B.png')
  assert.match(result.message,/A\.png/);assert.match(result.message,/B\.png/)
  assert(!JSON.stringify(result).includes(root))

 }finally{fsForLateFolderTest.rename=realRename;syncLateFolderImports();await state.dispose()}
})

test('#4679 nativeTheme updates push appearance-updated to renderer and View -> Appearance dispatches commands', async () => {
  const state = await host()
  try {
    await state.invoke('renderer-ready')
    await state.invoke('set-interface-locale', 'en')
    const initial = await state.invoke('appearance-get')
    assert.deepEqual(initial, { status: 'ok', shouldUseDarkColors: false, themeSource: 'system' })

    state.sent = []
    state.nativeTheme.shouldUseDarkColors = true
    state.nativeTheme.emit('updated')
    assert.deepEqual(state.sent, [['design-desktop:appearance-updated', { shouldUseDarkColors: true, themeSource: 'system' }]])

    state.sent = []
    const setDark = await state.invoke('appearance-set', 'dark')
    assert.equal(setDark.status, 'ok')
    assert.equal(setDark.themeSource, 'dark')
    assert.equal(state.nativeTheme.themeSource, 'dark')

    const view = state.menu.find(item => item.label === 'View')?.submenu
    const appearance = view?.find(item => item.label === 'Appearance')?.submenu
    assert.ok(appearance)
    assert.deepEqual(appearance.map(item => item.label), ['System Default', 'Light', 'Dark'])
    state.sent = []
    appearance.find(item => item.id === 'appearance-dark')?.click()
    appearance.find(item => item.id === 'appearance-system')?.click()
    assert.deepEqual(state.sent, [
      ['design-desktop:command', 'appearance-dark'],
      ['design-desktop:command', 'appearance-system'],
    ])
  } finally {
    await state.dispose()
  }
})

test('#4681 GIF downloads are allowed while unvalidated ZIP downloads stay rejected and motion export-product-file writes validated assets', async () => {
  const state = await host()
  try {
    const gifProbe = downloadProbe(state, 'clip.gif')
    assert.equal(gifProbe.blocked, 0)
    assert.equal(gifProbe.options.defaultPath, 'clip.gif')
    assert.equal(downloadProbe(state, 'clip.zip').blocked, 1)

    const gifBytes = Uint8Array.from(Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;'))
    const gifPath = path.join(state.root, 'clip.gif')
    state.save.push({ canceled: false, filePath: gifPath })
    const savedGif = await state.invoke('export-product-file', { kind: 'motion-gif', filename: 'clip.gif', bytes: gifBytes })
    assert.equal(savedGif.status, 'ok')
    assert.equal(savedGif.displayName, 'clip.gif')
    assert.deepEqual(await readFile(gifPath), Buffer.from(gifBytes))

    const svgBytes = Uint8Array.from(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>'))
    const svgPath = path.join(state.root, 'clip.svg')
    state.save.push({ canceled: false, filePath: svgPath })
    const savedSvg = await state.invoke('export-product-file', { kind: 'motion-svg', filename: 'clip.svg', bytes: svgBytes })
    assert.equal(savedSvg.status, 'ok')
    assert.deepEqual(await readFile(svgPath), Buffer.from(svgBytes))

    const badGif = await state.invoke('export-product-file', { kind: 'motion-gif', filename: 'clip.gif', bytes: Uint8Array.from([1, 2, 3, 4]) })
    assert.equal(badGif.status, 'error')
    assert.equal(badGif.code, 'PRODUCT_EXPORT_REJECTED')
  } finally {
    await state.dispose()
  }
})

test('#5438 set-shortcut-overrides validates chords and rebuilds native menu accelerators', async () => {
  const state = await host({ platform: 'linux' })
  try {
    await state.invoke('renderer-ready')
    await state.invoke('set-interface-locale', 'en')
    await state.invoke('set-interface-mode', 'sketch')
    const before = state.menu
    for (const value of [{ rename: 'not a chord' }, { rename: 'Mod+Alt+++' }, { 'bad id': 'Mod+Alt+R' }]) {
      assert.equal((await state.invoke('set-shortcut-overrides', value)).status, 'error')
    }
    assert.equal(state.menu, before)
    assert.equal((await state.invoke('set-shortcut-overrides', {
      rename: 'Mod+Alt+R', 'edit-selection': 'Mod+Shift+Enter', 'toggle-pixel-preview': 'Mod+Shift+J',
    })).status, 'ok')
    assert.notEqual(state.menu, before)
    const edit = state.menu.find(item => item.label === 'Edit').submenu
    const rename = edit.find(item => item.label === 'Rename')
    assert.equal(rename.accelerator, 'CmdOrCtrl+Alt+R')
    assert.equal(rename.registerAccelerator, false)
    const layer = state.menu.find(item => item.label === 'Layer').submenu
    const editSelection = layer.find(item => item.label === 'Edit')
    assert.equal(editSelection.accelerator, 'CmdOrCtrl+Shift+Enter')
    assert.equal(editSelection.registerAccelerator, false)
    const view = state.menu.find(item => item.label === 'View').submenu
    const pixels = view.find(item => item.label === 'Show Pixels on Zoom')
    assert.equal(pixels.accelerator, 'CmdOrCtrl+Shift+J')
    assert.equal(pixels.registerAccelerator, false)
    const plugins = state.menu.find(item => item.label === 'Plugins').submenu
    assert.equal(plugins.find(item => item.label === 'Run Script…').accelerator, 'Alt+Shift+K')
    assert.equal(plugins.find(item => item.label === 'Run Last Plugin').accelerator, 'Alt+Shift+L')
  } finally {
    await state.dispose()
  }
})

test('the real host forwards the Windows cold-start build hold only next to a launch budget', async () => {
  const savedHold = process.env.CORE_GPU_COLD_START_HOLD_MS
  const savedBudget = process.env.CORE_GPU_COLD_START_FALLBACK_MS
  try {
    for (const [platform, hold, budget, expected] of [
      ['win32', undefined, undefined, '--core-gpu-cold-start-hold-ms=120000'],
      ['win32', '30000', undefined, '--core-gpu-cold-start-hold-ms=30000'],
      // An explicit hold, including off, always wins over the Windows default.
      ['win32', 'off', undefined, undefined],
      // The hold extends a launch budget; without one nothing is forwarded.
      ['win32', undefined, 'off', undefined],
      ['win32', '30000', 'off', undefined],
      ['darwin', undefined, undefined, undefined],
      ['darwin', '30000', '8000', '--core-gpu-cold-start-hold-ms=30000'],
      ['linux', '30000', undefined, undefined],
    ]) {
      for (const [name, value] of [['CORE_GPU_COLD_START_HOLD_MS', hold], ['CORE_GPU_COLD_START_FALLBACK_MS', budget]]) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      const state = await host({ platform })
      try {
        const args = state.windows[0]?.options?.webPreferences?.additionalArguments ?? []
        assert.equal(args.some(arg => arg.startsWith('--core-gpu-cold-start-hold-ms=')), expected !== undefined, `${platform} hold=${hold} budget=${budget}`)
        if (expected !== undefined) assert.equal(args.includes(expected), true, `${platform} hold=${hold} budget=${budget}`)
      } finally { await state.dispose() }
    }
  } finally {
    if (savedHold === undefined) delete process.env.CORE_GPU_COLD_START_HOLD_MS
    else process.env.CORE_GPU_COLD_START_HOLD_MS = savedHold
    if (savedBudget === undefined) delete process.env.CORE_GPU_COLD_START_FALLBACK_MS
    else process.env.CORE_GPU_COLD_START_FALLBACK_MS = savedBudget
  }
})

test('#6042 Auto Save off switches Duplicate to Save As and Sketch exposes Create Version', async () => {
  const state = await host({ platform: 'darwin' })
  try {
    await state.invoke('set-interface-locale', 'en')
    await state.invoke('set-interface-mode', 'sketch')
    assert.deepEqual(await state.invoke('saving-preferences-set', {
      autoSave: false, autosaveIntervalMs: 3000, recoveryLimit: 16,
    }), { status: 'ok' })
    const file = state.menu.find(item => item.label === 'File').submenu
    assert.equal(file.find(item => item.label === 'Auto Save is off').enabled, false)
    const saveAs = file.find(item => item.label === 'Save As…')
    assert.ok(saveAs)
    assert.equal(saveAs.accelerator, 'CmdOrCtrl+Shift+S')
    state.sent = []
    saveAs.click()
    assert.deepEqual(state.sent, [['design-desktop:command', 'saveAs']])
    const createVersion = file.find(item => item.label === 'Create Version')
    assert.ok(createVersion)
    assert.equal(createVersion.accelerator, 'Control+Command+S')
    state.sent = []
    createVersion.click()
    assert.deepEqual(state.sent, [['design-desktop:command', 'save-version-history']])
    const exportCopy = file.find(item => item.label === 'Export design copy (.fd)…')
    assert.equal(exportCopy.accelerator, 'Alt+Shift+CmdOrCtrl+S')
    assert.equal((await state.invoke('saving-preferences-set', {
      autoSave: 'false', autosaveIntervalMs: 3000, recoveryLimit: 16,
    })).status, 'error')
    assert.deepEqual(await state.invoke('saving-preferences-set', {
      autoSave: true, autosaveIntervalMs: 3000, recoveryLimit: 16,
    }), { status: 'ok' })
    const restored = state.menu.find(item => item.label === 'File').submenu
    assert.equal(restored.find(item => item.label === 'Edits are saved automatically').enabled, false)
    assert.equal(restored.find(item => item.label === 'Duplicate document').accelerator, 'CmdOrCtrl+Shift+S')
    state.sent = []
    restored.find(item => item.label === 'Duplicate document').click()
    assert.deepEqual(state.sent, [['design-desktop:command', 'duplicate-document']])
  } finally { await state.dispose() }
})

test('#6042 Safe Mode launch disables installed local plugins without exposing them in the menu', async () => {
  const previous = process.env.FUTUREOX_SAFE_MODE
  process.env.FUTUREOX_SAFE_MODE = '1'
  let state
  try {
    state = await host({ prepare: async root => {
      const folder = path.join(root, 'plugins', 'Safe blocked')
      await mkdir(folder, { recursive: true })
      await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ name: 'Safe blocked', id: 'local.safe.blocked', api: '1.0.0', main: 'code.js', editorType: ['figma'] }))
      await writeFile(path.join(folder, 'code.js'), 'figma.closePlugin()')
    } })
    const listed = await state.invoke('plugins-list')
    assert.deepEqual(listed, { status: 'ok', plugins: [], safeMode: true })
    assert.equal(state.menu.some(item => item.submenu?.some(entry => entry.label === 'Safe blocked')), false)
    const reveal = await state.invoke('plugins-reveal', { grant: '00000000-0000-4000-8000-000000000001' })
    assert.equal(reveal.status, 'error')
    assert.equal(reveal.code, 'PLUGIN_SAFE_MODE')
  } finally {
    if (state) await state.dispose()
    if (previous === undefined) delete process.env.FUTUREOX_SAFE_MODE
    else process.env.FUTUREOX_SAFE_MODE = previous
  }
})

test('#6011: host-dialog large document, native Sketch session, and Sketch inspect all enforce picked-path admission', async () => {
  const state = await host()
  const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-admit-dialogs-')))
  try {
    const privateJson = path.join(state.root, 'mcp.json')
    const privateSketch = path.join(state.root, 'private.sketch')
    await writeFile(privateJson, '{"mcpServers":{}}')
    await writeFile(privateSketch, 'private-sketch')
    const hiddenDir = path.join(outside, '.hidden')
    await mkdir(hiddenDir, { recursive: true })
    const hiddenJson = path.join(hiddenDir, 'secret.json')
    const hiddenSketch = path.join(hiddenDir, 'secret.sketch')
    await writeFile(hiddenJson, '{"secret":true}')
    await writeFile(hiddenSketch, 'hidden-sketch')
    for (const [candidate, method] of [
      [privateJson, 'large-document-open'],
      [hiddenJson, 'large-document-open'],
      [privateSketch, 'sketch-session-open'],
      [hiddenSketch, 'sketch-session-open'],
      [privateSketch, 'sketch-inspect'],
      [hiddenSketch, 'sketch-inspect'],
    ]) {
      state.electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [candidate] })
      const result = await state.invoke(method)
      assert.equal(result.status, 'error', `${method} ${candidate}`)
      assert.equal(result.code, 'INVALID_PATH', `${method} ${candidate}`)
    }
    assert.equal(state.requests.some(request => ['large.open', 'sketch.session.open', 'sketch.inspect'].includes(request.method)), false)
  } finally {
    await rm(outside, { recursive: true, force: true })
    await state.dispose()
  }
})
