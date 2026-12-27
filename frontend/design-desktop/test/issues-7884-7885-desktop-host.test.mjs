import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import './fixtures/pinned-document-allowance.mjs'
import { createAtomicJsonStore, createHostErrorFormatter } from '../src/atomic-json-store.mjs'
import { createAssistantWindow } from '../src/assistant-window.mjs'
import { DOCUMENT_TRANSFER_BYTES } from '../src/document-capacity.mjs'
import {
  DEFAULT_FIGMA_REVIEW,
  DEFAULT_FIGMA_VIEW,
  parseEditorMenuState,
  parseFigmaReviewVisibility,
  parseFigmaViewOptions,
  parseInterfaceModeUpdate,
  parseSketchViewOptions,
} from '../src/interface-menu-state.mjs'
import { attachPeerParentDisconnectGuard, installSignalTerminationHandler } from '../src/lifecycle-watchdog.mjs'
import { createElectronMemoryCleaner } from '../src/memory-cleanup.mjs'
import { desktopText } from '../src/native-locale.mjs'
import {
  NATIVE_PLUGIN_SCHEMA,
  nativePlatformKey,
  parseNativePluginManifestValue,
  runNativePlugin,
} from '../src/native-plugin-host.mjs'
import { createPrototypeWindow } from '../src/prototype-window.mjs'
import { RecoverySlots } from '../src/recovery-slots.mjs'
import { registerExports } from '../src/register-exports.mjs'
import { createScreenColorPicker, SCREEN_PICK_COMMIT } from '../src/screen-color-picker.mjs'
import { APP_URL } from '../src/security.mjs'
import { Sidecar } from '../src/sidecar.mjs'
import { DesktopTransferBudget } from '../src/transfer-budget.mjs'
import { WorkspaceAutomationHost } from '../src/workspace-automation.mjs'

const baseSketchView = {
  commandBar: 'Mod+K', selection: true, highlight: true, guides: true, comments: true, resolved: false,
  prototyping: false, renameFormat: false, grid: false, rulers: false, layout: false, minimap: false,
  pixelFitting: false, pixelPreview: false,
}

const baseInterfaceCurrent = {
  sketchView: baseSketchView,
  sketchThumbnailChecked: false,
  sketchStackState: null,
  sketchSharedStyleState: null,
  sketchFrameOrder: 'ltr',
  sketchLibrarySwap: 'none',
  sketchLibraryEdit: 'none',
  sketchPause: null,
  figmaView: DEFAULT_FIGMA_VIEW,
  figmaReview: DEFAULT_FIGMA_REVIEW,
  editHistory: { canUndo: false, canRedo: false },
  shortcutProfile: 'figma-like',
  shortcutOverrides: {},
}

function fakeSidecarProcess() {
  const proc = new EventEmitter()
  proc.stdin = new PassThrough()
  proc.stdout = new PassThrough()
  proc.stderr = new PassThrough()
  proc.signals = []
  proc.kill = (signal) => {
    proc.signals.push(signal)
    queueMicrotask(() => { proc.emit('exit', null, signal); proc.emit('close', null, signal) })
    return true
  }
  return { process: proc, spawnProcess: () => proc }
}

// --- Issue #7884 Group 1: interface-menu-state.mjs ---

test('#7884 interface-menu-state rejects TOCTOU getters across all parsers and marks shortcutProfile changes', () => {
  const mutatingGetter = (payload) => {
    let reads = 0
    return {
      enumerable: true,
      get() {
        reads += 1
        return reads <= 2 ? true : payload
      },
    }
  }

  const figmaViewEvil = {}
  Object.defineProperty(figmaViewEvil, 'rulers', mutatingGetter('INJECTED_NON_BOOLEAN'))
  assert.throws(() => parseFigmaViewOptions(figmaViewEvil, DEFAULT_FIGMA_VIEW), TypeError)

  const figmaReviewEvil = { comments: true }
  Object.defineProperty(figmaReviewEvil, 'annotations', mutatingGetter({ evil: 1 }))
  assert.throws(() => parseFigmaReviewVisibility(figmaReviewEvil, DEFAULT_FIGMA_REVIEW), TypeError)

  const modeEvil = {}
  Object.defineProperty(modeEvil, 'mode', {
    enumerable: true,
    get() { return 'figma' },
  })
  assert.throws(() => parseInterfaceModeUpdate(modeEvil, baseInterfaceCurrent), TypeError)

  const textFeatureEvil = { tag: 'liga', zh: '连字', en: 'Ligatures' }
  Object.defineProperty(textFeatureEvil, 'checked', mutatingGetter('NOT_BOOL'))
  assert.throws(
    () => parseSketchViewOptions({ ...baseSketchView, textFeatures: [textFeatureEvil] }, baseInterfaceCurrent),
    TypeError,
  )

  const dataSourceEvil = { id: 'ds1', name: 'Names', kind: 'text' }
  Object.defineProperty(dataSourceEvil, 'builtin', mutatingGetter('NOT_BOOL'))
  assert.throws(
    () => parseSketchViewOptions({ ...baseSketchView, dataSources: [dataSourceEvil] }, baseInterfaceCurrent),
    TypeError,
  )

  const editorEnabledEvil = {}
  Object.defineProperty(editorEnabledEvil, 'copy', mutatingGetter('NOT_BOOL'))
  assert.throws(() => parseEditorMenuState({ mode: 'figma', enabled: editorEnabledEvil }, ['copy']), TypeError)

  // Negative controls: valid plain objects pass.
  assert.equal(parseFigmaViewOptions({ rulers: true }, DEFAULT_FIGMA_VIEW).state.rulers, true)
  assert.equal(parseFigmaReviewVisibility({ comments: false, annotations: true }, DEFAULT_FIGMA_REVIEW).state.comments, false)

  // shortcutProfile-only change sets update.changed = true; identical value leaves changed = false.
  const changed = parseInterfaceModeUpdate({ mode: 'figma', shortcutProfile: 'sketch-like' }, baseInterfaceCurrent)
  assert.equal(changed.shortcutProfile, 'sketch-like')
  assert.equal(changed.changed, true)

  const unchanged = parseInterfaceModeUpdate({ mode: 'figma', shortcutProfile: 'figma-like' }, baseInterfaceCurrent)
  assert.equal(unchanged.shortcutProfile, 'figma-like')
  assert.equal(unchanged.changed, false)
})

// --- Issue #7884 Group 2: workspace-automation.mjs ---

test('#7884 workspace-automation rechecks root after verifyRoot, validates restore results, and strips Bidi from displayName', async () => {
  let root = { id: 'root-a' }
  let releaseVerify
  const host = new WorkspaceAutomationHost({
    getRoot: () => root,
    verifyRoot: async () => {
      if (releaseVerify) await releaseVerify
    },
    status: () => ({ displayName: 'Design\u202eRoot\u2066\u200f', isDefault: false, canSwitch: true }),
    select: async () => ({ status: 'ok', selectionId: 'sel-1', displayName: 'Picked\u202eDir', isDefault: false }),
    activate: async () => ({ restarting: true }),
    confirm: async () => true,
    storage: async (method, params) => method === 'workspace.list'
      ? { documents: [{ id: 'doc-1', name: 'Doc', revision: 2, updatedAt: 1 }] }
      : { revisions: [{ id: params.id, name: 'Old', revision: 1, updatedAt: 1 }], hasMore: false },
    dispatch: async payload => {
      const { method } = payload.hostOperation
      if (method === 'inspect') {
        return { documentId: 'doc-1', session: 1, revision: 3, storageRevision: 2, dirty: false, busy: false, pendingEdits: false, interactionActive: false }
      }
      if (method === 'workspace.restore') return restoreResponse
      throw new Error(`Unexpected ${method}`)
    },
  })

  // 1. Concurrent root switch during verifyRoot must fail closed without issuing a grant.
  const verifyGate = Promise.withResolvers()
  releaseVerify = verifyGate.promise
  const granting = host.grant('owner-race', { workspace: 'write' })
  root = { id: 'root-b' }
  verifyGate.resolve()
  await assert.rejects(granting, error => error.code === 'WORKSPACE_ROOT_STALE')
  assert.equal(host.grants.has('owner-race'), false)

  // 2. Grant cleanly, check Bidi stripping on workspace.root.status and workspace.root.select.
  releaseVerify = null
  const grant = await host.grant('owner-ok', { workspace: 'write' })
  let restoreResponse = {}
  const exec = (method, params = {}, extra = {}) => host.execute({
    kind: 'execute',
    sessionId: 'owner-ok',
    scope: 'read',
    documentId: 'doc-1',
    session: 1,
    deadline: Date.now() + 10_000,
    request: { method, params, documentId: 'doc-1', session: 1, expectedRevision: 3, ...extra },
  }, new AbortController().signal)

  const status = await exec('workspace.root.status')
  assert.equal(/[\u202a-\u202e\u2066-\u2069\u200e\u200f]/.test(status.result.displayName), false)
  assert.equal(status.result.displayName, 'Design Root')

  const selected = await exec('workspace.root.select', { rootHandle: grant.rootHandle, mutationId: 'sel-bidi' })
  assert.equal(/[\u202a-\u202e\u2066-\u2069\u200e\u200f]/.test(selected.result.displayName), false)
  assert.equal(selected.result.displayName, 'Picked Dir')

  // 3. workspace.restore rejects wrong context.documentId and missing/invalid revision.
  const revisions = await exec('workspace.revisions', { rootHandle: grant.rootHandle, documentHandle: status.result.activeDocumentHandle })
  const revisionHandle = revisions.result.revisions[0].revisionHandle

  restoreResponse = {
    id: 'WRONG-DOC',
    name: 'Restored',
    revision: undefined,
    updatedAt: 5,
    sessionContext: { documentId: 'WRONG-DOC', session: 2, revision: 0, storageRevision: 3 },
  }
  await assert.rejects(
    exec('workspace.restore', { rootHandle: grant.rootHandle, revisionHandle, expectedStorageRevision: 2, mutationId: 'restore-bad-doc' }),
    error => error.code === 'INVALID_RESPONSE',
  )

  restoreResponse = {
    id: 'doc-1',
    name: 'Restored',
    revision: undefined,
    updatedAt: 5,
    sessionContext: { documentId: 'doc-1', session: 2, revision: 0, storageRevision: 3 },
  }
  await assert.rejects(
    exec('workspace.restore', { rootHandle: grant.rootHandle, revisionHandle, expectedStorageRevision: 2, mutationId: 'restore-bad-rev' }),
    error => error.code === 'INVALID_RESPONSE',
  )
})

// --- Issue #7884 Group 3: native-plugin-host.mjs ---

test('#7884 native-plugin-host rejects local-folder: prefix, avoids work dir collision, and awaits in-flight v2 host-requests', async () => {
  const platformKey = nativePlatformKey()
  // 1. Reserved prefix local-folder: is rejected.
  assert.throws(() => parseNativePluginManifestValue({
    schema: NATIVE_PLUGIN_SCHEMA,
    id: 'local-folder:spoofed',
    name: 'Spoofed',
    version: '1.0.0',
    executables: { 'linux-x64': 'bin/native' },
    permissions: [],
  }), /Invalid native plugin id/)

  if (!platformKey || process.platform === 'win32') return

  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-7884-'))
  try {
    // 2. executableName === 'work' does not collide with workDir or leak temp paths.
    const workScript = Buffer.from(`#!/usr/bin/env node
let data = ''
process.stdin.on('data', chunk => { data += chunk })
process.stdin.on('end', () => {
  process.stdout.write(JSON.stringify({ protocol: 1, ok: true, result: { cwdBase: require('node:path').basename(process.cwd()) } }))
})
`)
    const workManifest = {
      schema: NATIVE_PLUGIN_SCHEMA,
      id: 'com.example.native.workname',
      name: 'Work Name',
      version: '1.0.0',
      protocol: 1,
      executables: { [platformKey]: 'bin/work' },
      permissions: [],
    }
    const policyPath = path.join(root, 'policy.json')
    writeFileSync(policyPath, JSON.stringify({
      version: 1,
      plugins: {
        [workManifest.id]: {
          enabled: true,
          platforms: {
            [platformKey]: {
              sha256: createHash('sha256').update(workScript).digest('hex'),
              permissions: [],
            },
          },
        },
      },
    }), { mode: 0o600 })
    const ranWork = await runNativePlugin({
      manifest: workManifest,
      platformKey,
      executableBytes: workScript,
      executableName: 'work',
      policyPath,
      input: {},
    })
    assert.deepEqual(ranWork.result, { cwdBase: 'work' })

    // 3. Protocol v2 awaits in-flight host-request before runNativePlugin resolves.
    const v2Script = Buffer.from(`#!/usr/bin/env node
process.stdin.once('data', () => {
  process.stdout.write(JSON.stringify({ type: 'host-request', id: 'req-1', method: 'document.write', params: { op: 'mutate' } }) + '\\n')
  process.stdout.write(JSON.stringify({ type: 'result', protocol: 2, ok: true, result: { done: true } }) + '\\n', () => process.exit(0))
})
`)
    const v2Manifest = {
      schema: NATIVE_PLUGIN_SCHEMA,
      id: 'com.example.native.v2inflight',
      name: 'V2 InFlight',
      version: '1.0.0',
      protocol: 2,
      executables: { [platformKey]: 'bin/v2' },
      permissions: ['document.write'],
    }
    writeFileSync(policyPath, JSON.stringify({
      version: 1,
      plugins: {
        [v2Manifest.id]: {
          enabled: true,
          platforms: {
            [platformKey]: {
              sha256: createHash('sha256').update(v2Script).digest('hex'),
              permissions: ['document.write'],
              timeoutMs: 5000,
            },
          },
        },
      },
    }), { mode: 0o600 })

    let hostRequestCompleted = false
    const gate = Promise.withResolvers()
    const started = Promise.withResolvers()
    let resolvedEarly = false
    const pendingRun = runNativePlugin({
      manifest: v2Manifest,
      platformKey,
      executableBytes: v2Script,
      executableName: 'v2',
      policyPath,
      input: {},
      services: {
        hostRequest: async () => {
          started.resolve()
          await gate.promise
          hostRequestCompleted = true
          return { applied: true }
        },
      },
    }).then(res => {
      if (!hostRequestCompleted) resolvedEarly = true
      return res
    })

    await started.promise
    await new Promise(resolve => setTimeout(resolve, 40))
    assert.equal(resolvedEarly, false, 'runNativePlugin must not resolve while host-request is still in flight')
    gate.resolve()
    const result = await pendingRun
    assert.equal(hostRequestCompleted, true)
    assert.equal(resolvedEarly, false)
    assert.deepEqual(result.result, { done: true })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// --- Issue #7884 Group 4: register-exports.mjs + sidecar.mjs ---

test('#7884 export-drag-start returns structured WINDOW_UNAVAILABLE when currentWindow is null or destroyed', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-drag-7884-'))
  try {
    let win = null
    const handlers = new Map()
    registerExports({
      register: (name, fn) => handlers.set(name, fn),
      fileDialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
      cancelled: () => ({ status: 'cancelled' }),
      app: { getPath: () => root },
      dialog: {},
      messageBox: async () => ({ response: 0 }),
      nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
      shell: { showItemInFolder: () => {} },
      currentWindow: () => win,
      currentLocale: () => 'en',
    })
    const drag = handlers.get('export-drag-start')
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    const noWindow = await drag({ files: [{ filename: 'card.png', bytes: png }] })
    assert.equal(noWindow.status, 'error')
    assert.equal(noWindow.code, 'WINDOW_UNAVAILABLE')
    assert.equal(noWindow.message, desktopText.en.exportSaveRejected)

    win = { isDestroyed: () => true, webContents: { startDrag() {} } }
    const destroyedWindow = await drag({ files: [{ filename: 'card.png', bytes: png }] })
    assert.equal(destroyedWindow.status, 'error')
    assert.equal(destroyedWindow.code, 'WINDOW_UNAVAILABLE')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('#7884 Sidecar.expireStartup clears startupPending so retries do not renew startupTimeoutMs', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const fixture = fakeSidecarProcess()
  const client = new Sidecar('/trusted/backend', '/trusted/recovery', {
    ...fixture,
    timeoutMs: 25,
    startupTimeoutMs: 500,
  })
  try {
    const first = client.request('health')
    let firstRejected = false
    first.catch(() => { firstRejected = true })
    t.mock.timers.tick(100)
    await Promise.resolve()
    assert.equal(firstRejected, false, 'initial request honors startupTimeoutMs')

    t.mock.timers.tick(450)
    await assert.rejects(first, error => error.code === 'BACKEND_TIMEOUT' && error.recoverable === true)
    assert.equal(client.startupPending, false, 'expireStartup must clear startupPending')
    assert.equal(client.startupDeadline, 0)

    // Retry after startup expiry must use timeoutMs (25ms), NOT another 500ms startupTimeoutMs.
    const second = client.request('health')
    t.mock.timers.tick(30)
    await assert.rejects(second, error => error.code === 'BACKEND_TIMEOUT' && error.recoverable === true)
  } finally {
    t.mock.timers.reset()
    await client.stop()
  }
})

// --- Issue #7884 Group 5: lifecycle-watchdog.mjs ---

test('#7884 signal handler detaches SIGTERM/SIGINT on app quit and disconnect guard clamps checkIntervalMs', async () => {
  const proc = new EventEmitter()
  const app = Object.assign(new EventEmitter(), { exitCalls: 0, exit() { this.exitCalls += 1 } })
  let forced = 0
  let graceful = 0
  const handle = installSignalTerminationHandler(proc, app, {
    graceMs: 50,
    onGracefulQuit: () => { graceful += 1 },
    onForceExit: () => { forced += 1 },
    allowOutsideElectron: true,
  })
  proc.emit('SIGTERM')
  assert.equal(graceful, 1)
  app.emit('quit')
  assert.equal(proc.listenerCount('SIGTERM'), 0)
  assert.equal(proc.listenerCount('SIGINT'), 0)
  proc.emit('SIGTERM')
  proc.emit('SIGINT')
  await new Promise(resolve => setTimeout(resolve, 75))
  assert.equal(forced, 0, 'signals after app quit must never force-exit')
  assert.equal(app.exitCalls, 0)
  handle.dispose()

  // Overflow checkIntervalMs must clamp to MAX_TIMER_DELAY_MS without TimeoutOverflowWarning or 1ms spin.
  const warnings = []
  const onWarning = warning => warnings.push(warning.name)
  process.on('warning', onWarning)
  let checks = 0
  const peerProc = new EventEmitter()
  const disposePeer = attachPeerParentDisconnectGuard(peerProc, {
    workspaceStorageExists: () => { checks += 1; return true },
    checkIntervalMs: 3_000_000_000,
  })
  try {
    peerProc.emit('disconnect')
    await new Promise(resolve => setTimeout(resolve, 35))
    assert.equal(checks, 1, 'clamped interval must not collapse to 1ms busy spin')
    assert.equal(warnings.includes('TimeoutOverflowWarning'), false)
  } finally {
    disposePeer()
    process.off('warning', onWarning)
  }
})

// --- Issue #7885 Group 1: assistant-window.mjs ---

test('#7885 assistant-window blocks replayed/unsolicited approvals and cancels data:text/html in onBeforeRequest', async () => {
  let beforeRequest
  const received = []
  const handlers = new Map()
  let child
  const parent = {
    isDestroyed: () => false,
    webContents: { mainFrame: { url: APP_URL }, send: (_, value) => received.push(value) },
  }
  const host = createAssistantWindow({
    session: {
      fromPartition: () => ({
        setPermissionCheckHandler() {},
        setPermissionRequestHandler() {},
        on() {},
        protocol: { handle() {} },
        webRequest: { onBeforeRequest(fn) { beforeRequest = fn } },
      }),
    },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    BrowserWindow: class extends EventEmitter {
      constructor() {
        super()
        child = this
        this.destroyed = false
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {}, send() {}, setIgnoreMenuShortcuts() {}, setWindowOpenHandler() {},
        })
      }
      isDestroyed() { return this.destroyed }
      isMinimized() { return false }
      loadURL(url) { this.webContents.mainFrame.url = url }
      show() {}
      focus() {}
      destroy() { this.destroyed = true; this.emit('closed') }
    },
    root: '/tmp/assistant-7885',
    preload: '/tmp/assistant-preload.cjs',
    mime: {},
    getWindow: () => parent,
  })
  const baseState = {
    locale: 'en', title: 'Assistant', context: 'doc', messages: [], draft: '', busy: false,
  }
  await host.open(baseState)
  const sender = { sender: child.webContents, senderFrame: child.webContents.mainFrame }
  const event = handlers.get('design-assistant:event')

  // No pending approvals -> both decisions rejected.
  assert.throws(() => event(sender, { kind: 'permission-decision', decision: 'allow' }), /Stale assistant permission/)
  assert.throws(() => event(sender, { kind: 'write-decision', allow: true }), /Stale assistant write/)
  assert.equal(received.length, 0)

  // Pending approvals succeed ONCE and cannot be replayed.
  host.update({
    ...baseState,
    permission: {
      id: 'perm-1', toolName: 'edit', server: 'local', reason: 'update', expiresAt: Date.now() + 60_000, allowSession: false,
    },
    writeConfirmation: { pageName: 'Page 1', summary: ['Rename layer'] },
  })
  assert.throws(() => event(sender, { kind: 'permission-decision', decision: 'allow-session' }), /Invalid assistant event/)
  assert.equal(event(sender, { kind: 'permission-decision', decision: 'allow' }).status, 'ok')
  assert.throws(() => event(sender, { kind: 'permission-decision', decision: 'allow' }), /Stale assistant permission/)
  assert.equal(event(sender, { kind: 'write-decision', allow: true }).status, 'ok')
  assert.throws(() => event(sender, { kind: 'write-decision', allow: true }), /Stale assistant write/)
  assert.equal(received.length, 2)

  // onBeforeRequest cancels data:text/html and frame data URLs, allows safe image/font subresources.
  const checkRequest = (request) => {
    let outcome
    beforeRequest(request, res => { outcome = res })
    return outcome.cancel
  }
  assert.equal(checkRequest({ url: 'data:text/html,<script>alert(1)</script>' }), true)
  assert.equal(checkRequest({ url: 'DATA:TEXT/HTML;base64,PHNjcmlwdD4=' }), true)
  assert.equal(checkRequest({ url: 'data:application/xhtml+xml,<html/>' }), true)
  assert.equal(checkRequest({ url: 'data:text/javascript,alert(1)' }), true)
  assert.equal(checkRequest({ url: 'data:image/png;base64,AAAA', resourceType: 'mainFrame' }), true)
  assert.equal(checkRequest({ url: 'data:image/png;base64,AAAA', resourceType: 'image' }), false)
  assert.equal(checkRequest({ url: 'data:font/woff2;base64,AAAA', resourceType: 'font' }), false)
  assert.equal(checkRequest({ url: 'data:font/woff2;base64,AAAA' }), true)
  assert.equal(checkRequest({ url: 'design-app://app/assistant.html', resourceType: 'mainFrame' }), false)
  host.close()
})

// --- Issue #7885 Group 2: prototype-window.mjs ---

test('#7885 prototype-window applies updated follow/floating on re-open and cancels data:text/html', async () => {
  let beforeRequest
  const handlers = new Map()
  let child
  const alwaysOnTopCalls = []
  const parent = {
    isDestroyed: () => false, show() {},
    webContents: { mainFrame: { url: APP_URL }, send() {} },
  }
  const host = createPrototypeWindow({
    session: {
      fromPartition: () => ({
        setPermissionCheckHandler() {},
        setPermissionRequestHandler() {},
        on() {},
        protocol: { handle() {} },
        webRequest: { onBeforeRequest(fn) { beforeRequest = fn } },
      }),
    },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    shell: { async openExternal() {} },
    BrowserWindow: class extends EventEmitter {
      constructor(opts) {
        super()
        child = this
        this.alwaysOnTop = opts.alwaysOnTop
        this.destroyed = false
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {}, send() {}, setIgnoreMenuShortcuts() {}, setWindowOpenHandler() {},
        })
      }
      isDestroyed() { return this.destroyed }
      isMinimized() { return false }
      loadURL(url) { this.webContents.mainFrame.url = url }
      show() {}
      setAlwaysOnTop(value) { this.alwaysOnTop = value; alwaysOnTopCalls.push(value) }
      destroy() { this.destroyed = true; this.emit('closed') }
    },
    getWindow: () => parent,
    isSketch: () => true,
  })
  const input = {
    owner: '00000000-0000-4000-8000-000000000001',
    revision: 1, page: 'p1', start: 'a1', selection: 'a1',
    follow: true, floating: false, locale: 'en', snapshot: '{}',
  }
  await host.open(input)
  assert.equal(child.alwaysOnTop, false)
  assert.deepEqual(alwaysOnTopCalls, [])

  await host.open({ ...input, follow: false, floating: true })
  assert.deepEqual(alwaysOnTopCalls, [true])
  assert.equal(child.alwaysOnTop, true)
  const sender = { sender: child.webContents, senderFrame: child.webContents.mainFrame }
  const snapshot = handlers.get('design-prototype:read')(sender, 1)
  assert.equal(snapshot.floating, true)
  assert.equal(snapshot.follow, false)

  const checkRequest = (request) => {
    let outcome
    beforeRequest(request, res => { outcome = res })
    return outcome.cancel
  }
  assert.equal(checkRequest({ url: 'data:text/html,<script>alert(1)</script>' }), true)
  assert.equal(checkRequest({ url: 'data:image/png;base64,AAAA', resourceType: 'subFrame' }), true)
  assert.equal(checkRequest({ url: 'data:image/png;base64,AAAA', resourceType: 'image' }), false)
  assert.equal(checkRequest({ url: 'design-app://app/prototype.html', resourceType: 'mainFrame' }), false)
  host.close()
})

// --- Issue #7885 Group 3: screen-color-picker.mjs ---

test('#7885 screen-color-picker hides overlay before capture and blocks will-redirect / will-attach-webview', async () => {
  let overlay
  let shownDuringCapture = null
  let opacityDuringCapture = null
  class Window extends EventEmitter {
    constructor() {
      super()
      overlay = this
      this.shown = false
      this.opacity = 1
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        setWindowOpenHandler() {},
      })
      queueMicrotask(() => this.emit('ready-to-show'))
    }
    loadURL() { return Promise.resolve() }
    show() { this.shown = true }
    hide() { this.shown = false }
    setOpacity(value) { this.opacity = value }
    focus() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true; this.emit('closed') }
  }
  const ipcMain = new EventEmitter()
  const pick = createScreenColorPicker({
    BrowserWindow: Window,
    ipcMain,
    hideDelayMs: 5,
    screen: {
      getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 100, height: 100 }, scaleFactor: 1 }],
      getDisplayNearestPoint: () => ({ id: 1, bounds: { x: 0, y: 0, width: 100, height: 100 }, scaleFactor: 1 }),
      getCursorScreenPoint: () => ({ x: 50, y: 12 }),
    },
    desktopCapturer: {
      getSources: async () => {
        shownDuringCapture = overlay.shown
        opacityDuringCapture = overlay.opacity
        return [{
          display_id: '1',
          thumbnail: {
            getSize: () => ({ width: 100, height: 100 }),
            crop: () => ({ toBitmap: () => Buffer.from([0xaa, 0xbb, 0xcc, 0xff]) }),
          },
        }]
      },
    },
  })
  const pending = pick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(overlay.shown, true)
  for (const eventName of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
    let prevented = false
    overlay.webContents.emit(eventName, { preventDefault() { prevented = true } })
    assert.equal(prevented, true, `${eventName} must be prevented on overlay`)
  }
  ipcMain.emit(SCREEN_PICK_COMMIT, { sender: overlay.webContents, senderFrame: overlay.webContents.mainFrame })
  const result = await pending
  assert.deepEqual(result, { status: 'ok', sRGBHex: '#ccbbaa' })
  assert.equal(shownDuringCapture, false, 'overlay must be hidden before desktopCapturer.getSources')
  assert.equal(opacityDuringCapture, 0)
})

// --- Issue #7885 Group 4: recovery-slots.mjs ---

test('#7885 recovery-slots preserves newly allocated UUID across concurrent remove and strips Bidi in prompts', async () => {
  const slots = new RecoverySlots()
  const firstId = slots.id('document:doc-1')
  const gate = Promise.withResolvers()
  const removing = slots.remove('document:doc-1', {
    request: async () => { await gate.promise },
  })
  slots.clearWindow()
  const secondId = slots.id('document:doc-1')
  assert.notEqual(secondId, firstId)
  gate.resolve()
  await removing
  assert.equal(slots.id('document:doc-1'), secondId, 'in-flight remove must not delete a newer session slot')

  // Non-raced remove still deletes the current slot.
  await slots.remove('document:doc-1', { request: async () => {} })
  const thirdId = slots.id('document:doc-1')
  assert.notEqual(thirdId, secondId)

  // Prompt and confirm strip Bidi control characters.
  const prompt = RecoverySlots.prompt(
    desktopText.en,
    { name: 'Invoice\u202egnp.fd', sourcePath: '/tmp/dir/\u202esecret\u2066.fd', updatedAt: Date.now() },
    0, 1, '', 'en',
  )
  assert.equal(/[\u202a-\u202e\u2066-\u2069]/.test(prompt.name), false)
  assert.equal(/[\u202a-\u202e\u2066-\u2069]/.test(prompt.message), false)
  assert.equal(/[\u202a-\u202e\u2066-\u2069]/.test(prompt.detail), false)
  const confirm = RecoverySlots.confirm(desktopText.en, 'Bad\u202eName')
  assert.equal(/[\u202a-\u202e\u2066-\u2069]/.test(confirm.message), false)
})

// --- Issue #7885 Group 5: transfer-budget.mjs + sidecar.mjs ---

test('#7885 DesktopTransferBudget.encodeWrite handles responseReservation > textBytes and JSON expansion without throwing', async t => {
  const budget = new DesktopTransferBudget(8 * 1024 ** 3)
  const fixture = fakeSidecarProcess()
  let stdinBuf = ''
  fixture.process.stdin.on('data', chunk => {
    stdinBuf += chunk.toString()
    let end
    while ((end = stdinBuf.indexOf('\n')) >= 0) {
      const line = stdinBuf.slice(0, end)
      stdinBuf = stdinBuf.slice(end + 1)
      if (!line.trim()) continue
      const req = JSON.parse(line)
      queueMicrotask(() => fixture.process.stdout.write(`${JSON.stringify({ id: req.id, result: { ok: true } })}\n`))
    }
  })
  const sidecar = new Sidecar('/trusted/backend', '/trusted/recovery', { ...fixture, transferBudget: budget })
  t.after(() => sidecar.stop())

  // 1. responseReservation('workspace.open') === DOCUMENT_TRANSFER_BYTES > textBytes (2 MiB).
  const smallFrame = Buffer.from(JSON.stringify({ id: 'open-1', method: 'workspace.open', params: {} }))
  const res1 = await budget.encodeWrite(
    { encodeRequest: async () => ({ frame: smallFrame, wireBytes: smallFrame.length }) },
    sidecar, 'open-1', 'workspace.open', {}, { documentJson: '{}' }, 2 * 1024 * 1024,
  )
  assert.deepEqual(res1, { ok: true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(budget.bytes, 0)

  // 2. JSON escaping expansion where encoded wireBytes > textBytes + envelope.
  const expandedPad = 'x'.repeat(2 * 1024 * 1024 + 65_536)
  const expandedFrame = Buffer.from(JSON.stringify({ id: 'commit-1', method: 'workspace.commit', params: { pad: expandedPad } }))
  const res2 = await budget.encodeWrite(
    { encodeRequest: async () => ({ frame: expandedFrame, wireBytes: expandedFrame.length }) },
    sidecar, 'commit-1', 'workspace.commit', {}, { documentJson: 'x' }, 2 * 1024 * 1024,
  )
  assert.deepEqual(res2, { ok: true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(budget.bytes, 0)

  // 3. Top-up over capacity fails with BUSY and leaks zero bytes.
  budget.pressure('over')
  const hold = budget.reserve(budget.limit - 2 * 1024 * 1024)
  await assert.rejects(
    budget.encodeWrite(
      { encodeRequest: async () => ({ frame: smallFrame, wireBytes: 3 * 1024 * 1024 }) },
      { requestFrame: (method, id, frame, wireBytes) => { budget.reserve(wireBytes, frame); return Promise.resolve({ ok: true }) } },
      'commit-busy', 'workspace.commit', {}, { documentJson: 'x' }, 1_500_000,
    ),
    { code: 'BUSY' },
  )
  hold()
  budget.pressure('none')
  assert.equal(budget.bytes, 0)
})

// --- Issue #7885 Group 6: atomic-json-store.mjs + memory-cleanup.mjs ---

test('#7885 atomic-json-store masks file:/// and UNC paths and refuses symlinks', async () => {
  const fail = createHostErrorFormatter('STORE_ERR', 'Safe fallback')
  for (const leaky of [
    'Failed to read file:///Users/alice/secret.json',
    'FILE://localhost/Users/alice/secret.json',
    'Cannot open \\\\fileserver\\share\\vault\\store.json',
    '\\\\?\\C:\\Users\\alice\\store.json denied',
  ]) {
    const out = fail(new Error(leaky))
    assert.equal(out.status, 'error')
    assert.equal(out.message, 'Safe fallback', `expected path leak to be masked: ${leaky}`)
  }
  assert.equal(fail(new Error('Validation failed')).message, 'Validation failed')

  const root = mkdtempSync(path.join(tmpdir(), 'futureox-atomic-7885-'))
  try {
    const outside = path.join(root, 'outside-secret.json')
    const linkPath = path.join(root, 'store-link.json')
    writeFileSync(outside, JSON.stringify({ secret: 'leaked' }), { mode: 0o600 })
    symlinkSync(outside, linkPath)

    const store = createAtomicJsonStore({
      storePath: linkPath,
      emptyState: () => ({ items: [] }),
      normalize: value => value,
      corruptCode: 'STORE_CORRUPT',
      corruptMessage: 'Corrupt',
      invalidMessage: 'Invalid store',
    })
    await assert.rejects(() => store.load(), error => error.code === 'STORE_CORRUPT')
    await assert.rejects(() => store.persist({ items: ['x'] }), error => error.code === 'STORE_CORRUPT')
    assert.equal(readFileSync(outside, 'utf8'), JSON.stringify({ secret: 'leaked' }))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('#7885 memory-cleanup short-circuits all reclaim calls after dispose', async () => {
  let clearCacheCalls = 0
  let disposeLargeCalls = 0
  let disposeSketchCalls = 0
  let samplerCalls = 0
  const cleaner = createElectronMemoryCleaner({
    getSession: () => ({ clearCache: async () => { clearCacheCalls += 1 } }),
    closeSourceBitmapSampler: async () => { samplerCalls += 1 },
    disposeLargeDocuments: async () => { disposeLargeCalls += 1 },
    disposeSketchSessions: async () => { disposeSketchCalls += 1 },
  })
  await cleaner.dispose()
  assert.equal(clearCacheCalls, 1)
  assert.equal(disposeLargeCalls, 1)
  assert.equal(disposeSketchCalls, 1)
  assert.equal(samplerCalls, 1)

  for (const reason of ['window-closed', 'shutdown', 'manual']) {
    const result = await cleaner.reclaim(reason)
    assert.equal(result.status, 'skipped')
  }
  const closedResult = await cleaner.onWindowClosed()
  assert.equal(closedResult.status, 'skipped')

  assert.equal(clearCacheCalls, 1)
  assert.equal(disposeLargeCalls, 1)
  assert.equal(disposeSketchCalls, 1)
  assert.equal(samplerCalls, 1)
})
