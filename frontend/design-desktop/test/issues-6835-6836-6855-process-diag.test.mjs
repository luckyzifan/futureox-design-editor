import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import {
  attachPeerParentDisconnectGuard,
  configureLocalCrashReporter,
  createChildProcessGoneHandler,
  createHostSubprocessDiagnostics,
  createLifecycleLogger,
  createNativePanicStderrScanner,
  createSecondaryRendererGoneReporter,
  installSignalTerminationHandler,
  parseNativePanicLine,
} from '../src/lifecycle-watchdog.mjs'
import {
  DIAGNOSTIC_LIMIT,
  createDiagnosticStore,
  mergeDiagnosticStates,
  sanitizeDiagnostic,
} from '../src/diagnostic-store.mjs'
import { createHostDiagnosticLog } from '../src/host-diagnostic-log.mjs'
import { createPrototypeWindow } from '../src/prototype-window.mjs'
import { createAssistantWindow } from '../src/assistant-window.mjs'
import { createAppMessageDialog } from '../src/app-message-dialog.mjs'
import { createLinuxDialogFacade } from '../src/linux-file-dialog.mjs'
import { NativeRenderProcess } from '../src/native-render.mjs'
import { createWorkspaceSqliteCodec } from '../src/workspace-sqlite-worker-host.mjs'
import { APP_URL } from '../src/security.mjs'
import { randomUUID } from 'node:crypto'

test('#6835 peer parent disconnect guard exits isolated, missing-workspace, and mid-quit peers immediately', async () => {
  const lines = []
  const lifecycleLog = createLifecycleLogger({ sink: { error: m => lines.push(m), warn: m => lines.push(m) }, throttleMs: 0 })

  // 1. Isolated test peer exits immediately on parent disconnect.
  const proc1 = new EventEmitter()
  let resetCalls = 0
  const triggers = []
  const dispose1 = attachPeerParentDisconnectGuard(proc1, {
    lifecycleLog,
    isIsolated: () => true,
    onResetParentCoordination: () => { resetCalls += 1; return false },
    onTriggerExit: reason => triggers.push(reason),
  })
  proc1.emit('disconnect')
  assert.equal(resetCalls, 1)
  assert.deepEqual(triggers, ['isolated-peer'])
  dispose1()

  // 2. Interactive peer with intact workspace stays open on disconnect, then exits once storage disappears.
  const proc2 = new EventEmitter()
  let storagePresent = true
  const triggers2 = []
  const dispose2 = attachPeerParentDisconnectGuard(proc2, {
    lifecycleLog,
    isIsolated: () => false,
    isDirty: () => true,
    isWindowHiddenOrUnready: () => false,
    workspaceStorageExists: () => storagePresent,
    onResetParentCoordination: () => false,
    onTriggerExit: reason => triggers2.push(reason),
    checkIntervalMs: 15,
  })
  proc2.emit('disconnect')
  assert.deepEqual(triggers2, [])
  storagePresent = false
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.deepEqual(triggers2, ['workspace-missing'])
  dispose2()

  // 3. Peer waiting for parent quit-commit exits immediately when parent dies.
  const proc3 = new EventEmitter()
  const triggers3 = []
  const dispose3 = attachPeerParentDisconnectGuard(proc3, {
    lifecycleLog,
    onResetParentCoordination: () => true,
    onTriggerExit: reason => triggers3.push(reason),
  })
  proc3.emit('disconnect')
  assert.deepEqual(triggers3, ['parent-quit-pending'])
  dispose3()
  assert.ok(lines.some(l => l.includes('event=peer-parent-disconnected') && l.includes('reason=isolated-peer')))
  assert.ok(lines.some(l => l.includes('event=peer-parent-disconnected') && l.includes('reason=workspace-missing')))
})

test('#6835 SIGTERM/SIGINT handler enforces bounded grace timeout and second signal forces immediate exit', async () => {
  const lines = []
  const lifecycleLog = createLifecycleLogger({ sink: { error: m => lines.push(m), warn: m => lines.push(m) }, throttleMs: 0 })

  // 1st SIGTERM starts graceful quit and force-exits when grace expires.
  const proc1 = new EventEmitter()
  const app1 = Object.assign(new EventEmitter(), { exitCode: null, exit(code) { this.exitCode = code } })
  let graceful = 0, forced = 0
  const h1 = installSignalTerminationHandler(proc1, app1, {
    lifecycleLog,
    graceMs: 25,
    isClosePending: () => true,
    isDirty: () => true,
    onGracefulQuit: () => { graceful += 1 },
    onForceExit: () => { forced += 1 },
    allowOutsideElectron: true,
  })
  proc1.emit('SIGTERM')
  assert.equal(h1.isTerminating(), true)
  assert.equal(graceful, 1)
  assert.equal(app1.exitCode, null)
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(forced, 1)
  assert.equal(app1.exitCode, 0)
  h1.dispose()

  // 2nd SIGTERM/SIGINT is never swallowed by closePending and exits immediately.
  const proc2 = new EventEmitter()
  const app2 = Object.assign(new EventEmitter(), { exitCode: null, exit(code) { this.exitCode = code } })
  let forced2 = 0
  const h2 = installSignalTerminationHandler(proc2, app2, {
    lifecycleLog,
    graceMs: 10_000,
    isClosePending: () => true,
    onGracefulQuit: () => {},
    onForceExit: () => { forced2 += 1 },
    allowOutsideElectron: true,
  })
  proc2.emit('SIGTERM')
  assert.equal(app2.exitCode, null)
  proc2.emit('SIGINT')
  assert.equal(forced2, 1)
  assert.equal(app2.exitCode, 0)
  h2.dispose()
  assert.ok(lines.some(l => l.includes('event=signal-received') && l.includes('type=SIGTERM')))
  assert.ok(lines.some(l => l.includes('event=signal-force-exit')))
})

test('#6836 diagnostic store coalesces consecutive identical polling errors without wiping ring history or write-amplifying', async () => {
  let clock = 1_700_000_000_000
  let writes = 0
  let saved = ''
  const store = createDiagnosticStore({
    adapter: { read: () => null, write: value => { writes += 1; saved = value } },
    now: () => clock,
    random: () => new Uint32Array([0x11111111, 0x22222222]),
    delay: 1,
    dedupeWindowMs: 30_000,
    coalesceAfter: 2,
    coalesceWriteIntervalMs: 30_000,
  })
  await store.ready
  // Seed 5 distinct earlier errors that must survive a massive STORAGE_ERROR storm.
  for (const code of ['UNCAUGHT_ERROR', 'REACT_ERROR', 'TIMEOUT', 'DEVICE_LOST', 'GPU_CRASHED']) {
    clock += 100
    store.record({ component: 'runtime', code })
  }
  await store.flush()
  const writesBeforeStorm = writes

  // Simulate 500 consecutive STORAGE_ERROR events every 3 seconds (25 minutes of polling).
  for (let i = 0; i < 500; i += 1) {
    clock += 3_000
    store.record({ component: 'desktop', code: 'STORAGE_ERROR' })
  }
  const snap = store.snapshot()
  assert.equal(snap.dropped, 0, 'Earlier diagnostic history must not be evicted')
  assert.equal(snap.records.length, 7, '5 prior rows + 2 streak rows (with count coalescing)')
  assert.deepEqual(
    snap.records.slice(0, 5).map(r => r.code),
    ['UNCAUGHT_ERROR', 'REACT_ERROR', 'TIMEOUT', 'DEVICE_LOST', 'GPU_CRASHED'],
  )
  assert.equal(snap.records[6].code, 'STORAGE_ERROR')
  assert.equal(snap.records[6].count, 499)
  assert.ok(snap.records.length < DIAGNOSTIC_LIMIT)

  await store.flush()
  assert.ok(writes - writesBeforeStorm <= 2, `Expected bounded coalesced writes, got ${writes - writesBeforeStorm}`)
  const parsed = JSON.parse(saved)
  assert.equal(parsed.records.length, 7)
  assert.equal(parsed.records[6].count, 499)

  // mergeDiagnosticStates preserves higher coalesced count for same requestId.
  const merged = mergeDiagnosticStates(
    { schema: 1, dropped: 0, records: [{ ...parsed.records[6], count: 10 }] },
    { schema: 1, dropped: 0, records: [{ ...parsed.records[6], count: 499 }] },
  )
  assert.equal(merged.records.length, 1)
  assert.equal(merged.records[0].count, 499)

  // sanitizeDiagnostic enforces bounded integer count and strips raw fields.
  const cleaned = sanitizeDiagnostic({ component: 'desktop', code: 'STORAGE_ERROR', count: 10_000_000, message: '/secret/path' })
  assert.equal(cleaned.count, 999_999)
  assert.equal(JSON.stringify(cleaned).includes('/secret/path'), false)
})

test('#6855 host diagnostic log stays default-off without disk/IPC and coalesces bursts when enabled', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'design-host-diag-mem-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const offDir = path.join(root, 'off-diagnostics')
  const offDelivered = []
  const offLog = createHostDiagnosticLog({
    enabled: false,
    directory: offDir,
    dedupeWindowMs: 30_000,
    canPush: () => true,
    push: row => offDelivered.push(row),
  })
  assert.equal(offLog.active, false)
  assert.equal(offLog.record({ component: 'render', code: 'GPU_CRASHED', message: '/Users/secret/a.fd' }), undefined)
  assert.equal(offDelivered.length, 0)
  await assert.rejects(stat(offDir), { code: 'ENOENT' })

  const onDir = path.join(root, 'on-diagnostics')
  const delivered = []
  let clock = 5_000
  const hostLog = createHostDiagnosticLog({
    enabled: true,
    directory: onDir,
    now: () => clock,
    dedupeWindowMs: 30_000,
    canPush: () => true,
    push: row => delivered.push(row),
  })
  assert.equal(hostLog.active, true)
  const first = hostLog.record({ component: 'render', code: 'GPU_CRASHED', message: '/Users/secret/a.fd' })
  assert.equal(first.code, 'GPU_CRASHED')
  assert.equal(delivered.length, 1)
  assert.equal(JSON.stringify(delivered[0]).includes('secret'), false)

  // Consecutive duplicate within 30s dedupe window is suppressed.
  clock += 3_000
  assert.equal(hostLog.record({ component: 'render', code: 'GPU_CRASHED' }), undefined)
  assert.equal(delivered.length, 1)

  // After dedupe window expires or different operation arrives, record emits again; direct=true persists without pushing.
  clock += 31_000
  const direct = hostLog.record({ component: 'desktop', code: 'SIDECAR_EXITED', operation: 'sidecar' }, { direct: true })
  assert.equal(direct.code, 'SIDECAR_EXITED')
  assert.equal(delivered.length, 1)
  await hostLog.flush()
  const persisted = await hostLog.read()
  assert.equal(typeof persisted, 'string')
  assert.ok(persisted.includes('SIDECAR_EXITED'))
})

test('#6855 all 4 secondary windows and expanded child-process-gone types report structured crash diagnostics', async () => {
  const lines = []
  const records = []
  const lifecycleLog = createLifecycleLogger({ sink: { error: m => lines.push(m), warn: m => lines.push(m) }, throttleMs: 0 })
  const hostDiagnostic = { record: row => records.push(row) }
  const onRendererGone = createSecondaryRendererGoneReporter({
    lifecycleLog,
    hostDiagnostic,
    isShuttingDown: () => ({ quitRequested: false, permitClose: false }),
  })
  const makeSession = () => ({
    fromPartition: () => ({
      setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, on() {},
      protocol: { handle() {} }, webRequest: { onBeforeRequest() {} },
    }),
  })
  const parent = {
    isDestroyed: () => false, show() {}, getContentBounds: () => ({ width: 800, height: 600 }),
    on() {}, off() {}, removeListener() {},
    webContents: { mainFrame: { url: APP_URL }, send() {}, on() {}, off() {}, removeListener() {} },
  }
  const created = []
  class FakeBrowserWindow extends EventEmitter {
    constructor() {
      super()
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: APP_URL }, send() {}, setIgnoreMenuShortcuts() {}, setWindowOpenHandler() {},
      })
      created.push(this)
    }
    isDestroyed() { return this.destroyed }
    isMinimized() { return false }
    setMenuBarVisibility() {}
    loadURL() { return Promise.resolve() }
    show() {}
    moveTop() {}
    focus() {}
    destroy() { this.destroyed = true; this.emit('closed') }
  }

  // 1. Prototype window
  const proto = createPrototypeWindow({
    session: makeSession(), BrowserWindow: FakeBrowserWindow, ipcMain: { handle() {} }, shell: { openExternal: async () => {} },
    getWindow: () => parent, isSketch: () => true, onRendererGone,
  })
  await proto.open({ owner: randomUUID(), revision: 1, page: 'p', start: 'a', selection: 'a', follow: true, floating: false, locale: 'en', snapshot: '{}' })
  created.at(-1).webContents.emit('render-process-gone', {}, { reason: 'oom', exitCode: 9 })

  // 2. Assistant window
  const assistant = createAssistantWindow({
    session: makeSession(), BrowserWindow: FakeBrowserWindow, ipcMain: { handle() {}, on() {} },
    getWindow: () => parent, onRendererGone,
  })
  await assistant.open({ locale: 'en', title: 'Assistant', context: '', messages: [], draft: '', busy: false })
  created.at(-1).webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 11 })

  // 3. App message dialog
  const msgDialog = createAppMessageDialog({
    BrowserWindow: FakeBrowserWindow, ipcMain: { handle() {}, on() {} }, onRendererGone,
  })
  const askPromise = msgDialog.ask(parent, { message: 'Test' })
  await new Promise(resolve => setImmediate(resolve))
  created.at(-1).webContents.emit('render-process-gone', {}, { reason: 'killed', exitCode: 15 })
  await askPromise

  // 4. Linux file dialog (window mode)
  const fileDialog = createLinuxDialogFacade({
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
    BrowserWindow: FakeBrowserWindow, session: makeSession(), ipcMain: { handle() {}, on() {} },
    platform: 'linux', forceAppDialog: true, onRendererGone,
  })
  const openPromise = fileDialog.showOpenDialog(parent, { title: 'Open' })
  await new Promise(resolve => setImmediate(resolve))
  created.at(-1).webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 6 })
  await openPromise

  assert.deepEqual(
    records.map(r => [r.operation, r.code, r.component]),
    [
      ['prototype-window', 'OUT_OF_MEMORY', 'render'],
      ['assistant-window', 'RENDERER_CRASHED', 'desktop'],
      ['message-dialog', 'RENDERER_CRASHED', 'desktop'],
      ['file-dialog', 'RENDERER_CRASHED', 'desktop'],
    ],
  )

  // Clean-exit must NOT record an error.
  onRendererGone('prototype-window', { reason: 'clean-exit', exitCode: 0 })
  assert.equal(records.length, 4)

  // Expanded child-process-gone handles Zygote / Sandbox helper / Tab.
  const childHandler = createChildProcessGoneHandler({
    lifecycleLog,
    gpuCrashTracker: { record: () => ({ crashCount: 1, gpuDisabled: false, reasonCode: 4 }) },
    terminalDiagnostics: { record() {}, flush() {} },
    hostDiagnostic,
    isShuttingDown: () => ({ quitRequested: false, permitClose: false }),
    sendGpuGone() {},
  })
  childHandler({}, { type: 'Sandbox helper', reason: 'crashed', exitCode: 139 })
  childHandler({}, { type: 'Zygote', reason: 'clean-exit', exitCode: 0 })
  assert.equal(records.length, 5)
  assert.equal(records[4].code, 'CHILD_PROCESS_GONE')
  assert.ok(lines.some(l => l.includes('event=child-process-gone') && l.includes('type=Sandbox-helper')))
})

test('#6855 native panic stderr scanner, subprocess diagnostics, and opt-in offline crashReporter stay content-free', async () => {
  assert.deepEqual(parseNativePanicLine('FUTUREOX_NATIVE_PANIC role=desktop-backend code=bounds'), {
    role: 'desktop-backend',
    code: 'bounds',
  })
  assert.equal(parseNativePanicLine('secret /Users/alice/private.fd panic'), null)
  assert.equal(parseNativePanicLine('FUTUREOX_NATIVE_PANIC role=../bad code=panic'), null)

  const seenPanics = []
  const scan = createNativePanicStderrScanner(p => seenPanics.push(p))
  scan(Buffer.from('noise /Users/alice/secret.fd\nFUTUREOX_NATIVE_PA'))
  scan(Buffer.from('NIC role=design-render code=oom\nmore noise\n'))
  assert.deepEqual(seenPanics, [{ role: 'design-render', code: 'oom' }])

  const lines = []
  const records = []
  const lifecycleLog = createLifecycleLogger({ sink: { error: m => lines.push(m), warn: m => lines.push(m) }, throttleMs: 0 })
  const hostDiagnostic = { record: row => records.push(row) }
  const sub = createHostSubprocessDiagnostics({
    lifecycleLog,
    hostDiagnostic,
    isShuttingDown: () => ({ quitRequested: false, permitClose: false }),
  })

  // NativeRenderProcess reports code, signal, and parsed Rust panicCode on unexpected close.
  const fakeChild = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    stdin: Object.assign(new EventEmitter(), { write: () => true }),
    exitCode: null,
    signalCode: null,
    kill() {},
  })
  const nr = new NativeRenderProcess('/bin/fake-render', undefined, 'cpu', {
    spawnProcess: () => fakeChild,
    onDiagnostic: sub.onNativeRenderExited,
  })
  nr.spawnProcess()
  fakeChild.stderr.emit('data', Buffer.from('FUTUREOX_NATIVE_PANIC role=design-render code=unwrap\n'))
  fakeChild.emit('close', 101, null)
  assert.equal(records.at(-1)?.code, 'NATIVE_RENDER_EXITED')
  assert.ok(lines.some(l => l.includes('event=native-render-exited') && l.includes('code=unwrap') && l.includes('exitCode=101')))

  // Subprocess helpers for sidecar, preparation, and sqlite worker.
  sub.onSidecarUnavailable(Object.assign(new Error('/secret/db'), { code: 'BACKEND_UNAVAILABLE', exitCode: 101, panicCode: 'lock_poison' }))
  sub.onPreparationExited({ exitCode: null, reason: 'SIGSEGV', code: 'stack' })
  sub.onSqliteWorkerFailure({ reason: 'error', code: 'ERR_WORKER_OUT_OF_MEMORY' })
  assert.deepEqual(
    records.map(r => [r.code, r.operation]),
    [
      ['NATIVE_RENDER_EXITED', 'design-render'],
      ['SIDECAR_EXITED', 'sidecar'],
      ['PREPARATION_EXITED', 'design-prepare'],
      ['WORKER_CRASHED', 'sqlite-worker'],
    ],
  )
  assert.ok(lines.every(l => !l.includes('/secret/db')))

  // WorkspaceSqliteCodec invokes onWorkerFailure when worker exits abnormally.
  const sqliteFailures = []
  const codec = createWorkspaceSqliteCodec({
    workerUrl: new URL('data:text/javascript,process.exit(7)'),
    onWorkerFailure: info => sqliteFailures.push(info),
  })
  await assert.rejects(() => codec.encodeRequest('id1', 'workspace.commit', {}))
  assert.ok(sqliteFailures.length >= 1)
  assert.equal(sqliteFailures[0].exitCode, 7)

  // Crash reporter is strictly default-off and strictly offline when opted in.
  let starts = []
  let crashPath = null
  const fakeApp = { setPath: (k, v) => { if (k === 'crashDumps') crashPath = v } }
  const fakeReporter = { start: opts => starts.push(opts) }
  assert.equal(configureLocalCrashReporter({ crashReporter: fakeReporter, app: fakeApp, env: {}, crashesDirectory: '/tmp/crashes', log: lifecycleLog }), false)
  assert.equal(starts.length, 0)
  assert.equal(configureLocalCrashReporter({ crashReporter: fakeReporter, app: fakeApp, env: { CORE_LOCAL_CRASH_DUMPS: '1' }, crashesDirectory: '/tmp/crashes', log: lifecycleLog }), true)
  assert.equal(crashPath, '/tmp/crashes')
  assert.equal(starts.length, 1)
  assert.equal(starts[0].uploadToServer, false)
  assert.equal(starts[0].submitURL, '')
})

test('#6836 preload.cjs coalesces consecutive identical IPC errors within 30s and resets after channel success', async () => {
  const preloadUrl = new URL('../src/preload.cjs', import.meta.url)
  const source = await readFile(preloadUrl, 'utf8')
  let reply = { status: 'error', code: 'STORAGE_ERROR', message: 'missing' }
  const events = new EventEmitter()
  let api
  const ipcRenderer = Object.assign(events, {
    postMessage() {},
    invoke: async () => reply,
  })
  const contextBridge = {
    exposeInMainWorld: (name, value) => {
      if (name === 'coreDesktop') api = value
    },
  }
  const context = vm.createContext({
    process: { argv: [], platform: 'linux' },
    require: (name) => {
      assert.equal(name, 'electron')
      return { ipcRenderer, contextBridge }
    },
  })
  vm.runInContext(source, context, { filename: String(preloadUrl), timeout: 1000 })

  const observed = []
  api.diagnostics.onError(row => observed.push(row))

  // 5 consecutive STORAGE_ERROR replies on live-observe emit only 1 diagnostic within 30s.
  for (let i = 0; i < 5; i += 1) {
    await api.live.observe({ pageId: 'p1' })
  }
  assert.deepEqual(observed.map(row => row.code), ['STORAGE_ERROR'])

  // A different failing channel is not suppressed by live-observe's dedupe entry.
  await api.getSystemAppearance()
  assert.deepEqual(observed.map(row => row.code), ['STORAGE_ERROR', 'STORAGE_ERROR'])

  // A successful reply on live-observe clears its dedupe slot so a later failure reports again.
  reply = { status: 'ok', peers: [], documents: [], writable: true }
  await api.live.observe({ pageId: 'p1' })
  reply = { status: 'error', code: 'STORAGE_ERROR', message: 'missing again' }
  await api.live.observe({ pageId: 'p1' })
  assert.deepEqual(observed.map(row => row.code), ['STORAGE_ERROR', 'STORAGE_ERROR', 'STORAGE_ERROR'])
})
