import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  CLOSE_SAVE_TIMEOUT_MS,
  armForceExitWatchdog,
  attachWindowLifecycleWatchdog,
  classifyHostErrorCode,
  createLifecycleLogger,
  formatLifecycleLine, createNativePanicStderrScanner,
  runBoundedStage,
  runShutdownStages,
} from '../src/lifecycle-watchdog.mjs'

test('formatLifecycleLine and createLifecycleLogger stay strictly content-free and bounded', () => {
  const line = formatLifecycleLine('render-process-gone', {
    reason: 'oom',
    exitCode: 9,
    code: '/Users/secret/path/file.fd with spaces',
    quitRequested: false,
    permitClose: false,
  })
  assert.equal(line, '[futureox-host] event=render-process-gone reason=oom exitCode=9 quitRequested=false permitClose=false')
  assert.ok(!line.includes('/Users/secret'))

  assert.equal(classifyHostErrorCode(Object.assign(new Error('/private/doc.fd failed'), { code: 'STORAGE_ERROR' })), 'STORAGE_ERROR')
  assert.equal(classifyHostErrorCode(new TypeError('/private/secret')), 'TypeError')
  assert.equal(classifyHostErrorCode('raw secret payload with spaces'), 'UNKNOWN_ERROR')

  const errors = []
  const warns = []
  let clock = 10_000
  const log = createLifecycleLogger({
    sink: { error: msg => errors.push(msg), warn: msg => warns.push(msg) },
    now: () => clock,
    throttleMs: 1000,
  })
  assert.equal(log('sidecar-unavailable', { code: 'BACKEND_TIMEOUT' }), true)
  assert.equal(log('sidecar-unavailable', { code: 'BACKEND_TIMEOUT' }), false)
  assert.equal(log('sidecar-unavailable', { code: 'BACKEND_TIMEOUT' }), false)
  clock += 1500
  assert.equal(log('sidecar-unavailable', { code: 'BACKEND_TIMEOUT' }), true)
  assert.equal(errors.length, 2)
  assert.match(errors[1], /suppressed=2$/)
  assert.equal(log('quit-cancelled', { reason: 'close-response' }, 'warn'), true)
  assert.equal(warns.length, 1)
  assert.match(warns[0], /event=quit-cancelled reason=close-response/)
})

test('runShutdownStages bounds hanging and rejecting stages so quit always finishes', async () => {
  const lines = []
  const timeouts = []
  const log = createLifecycleLogger({ sink: { error: m => lines.push(m), warn: m => lines.push(m) }, throttleMs: 0 })
  const order = []
  const results = await runShutdownStages([
    ['fast-stage', async () => { order.push('fast'); return 42 }],
    ['stalled-stage', () => new Promise(() => {})],
    ['failing-stage', async () => { order.push('fail'); throw Object.assign(new Error('secret path /tmp/x'), { code: 'EPIPE' }) }],
    ['final-stage', async () => { order.push('final') }],
  ], { timeoutMs: 25, log, onTimeout: stage => timeouts.push(stage) })

  assert.deepEqual(order, ['fast', 'fail', 'final'])
  assert.deepEqual(timeouts, ['stalled-stage'])
  assert.equal(results[0].ok, true)
  assert.equal(results[1].timedOut, true)
  assert.equal(results[2].ok, false)
  assert.equal(results[3].ok, true)
  assert.ok(lines.some(l => l.includes('event=shutdown-stage-timeout') && l.includes('stage=stalled-stage')))
  assert.ok(lines.some(l => l.includes('event=shutdown-stage-error') && l.includes('stage=failing-stage') && l.includes('code=EPIPE')))
  assert.ok(lines.every(l => !l.includes('/tmp/x')))
})

test('attachWindowLifecycleWatchdog logs unresponsive, load failures, and preload errors', () => {
  const lines = []
  const log = createLifecycleLogger({ sink: { error: m => lines.push(m), warn: m => lines.push(m) }, throttleMs: 0 })
  const win = new EventEmitter()
  win.webContents = new EventEmitter()
  let unresponsiveCalls = 0
  let loadFailed = false
  let preloadErrors = 0
  attachWindowLifecycleWatchdog(win, {
    log,
    onUnresponsive: { isClosePending: () => true, handle: () => { unresponsiveCalls++ } },
    onLoadFailed: () => { loadFailed = true },
    onLoadFinished: () => { loadFailed = false },
    onPreloadError: () => { preloadErrors++ },
  })
  win.emit('unresponsive')
  assert.equal(unresponsiveCalls, 1)
  assert.ok(lines.some(l => l.includes('event=renderer-unresponsive') && l.includes('closePending=true')))
  win.emit('responsive')
  assert.ok(lines.some(l => l.includes('event=renderer-responsive')))
  // ERR_ABORTED (-3) must be ignored
  win.webContents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'design-app://app/', true)
  assert.equal(loadFailed, false)
  win.webContents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'design-app://app/', true)
  assert.equal(loadFailed, true)
  assert.ok(lines.some(l => l.includes('event=renderer-load-failed') && l.includes('code=-105')))
  win.webContents.emit('did-finish-load')
  assert.equal(loadFailed, false)
  win.webContents.emit('preload-error', {}, '/secret/preload.cjs', new SyntaxError('bad syntax'))
  assert.equal(preloadErrors, 1)
  assert.ok(lines.some(l => l.includes('event=preload-error') && l.includes('code=SyntaxError')))
  assert.ok(lines.every(l => !l.includes('/secret/preload.cjs')))
})

test('armForceExitWatchdog invokes app.exit(0) after timeout and can be cancelled', async () => {
  const lines = []
  const log = createLifecycleLogger({ sink: { error: m => lines.push(m), warn: m => lines.push(m) }, throttleMs: 0 })
  let exitCode = null
  const cancel = armForceExitWatchdog({ exit: code => { exitCode = code } }, { timeoutMs: 20, log, allowOutsideElectron: true })
  cancel()
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(exitCode, null)

  armForceExitWatchdog({ exit: code => { exitCode = code } }, { timeoutMs: 15, log, allowOutsideElectron: true })
  await new Promise(resolve => setTimeout(resolve, 45))
  assert.equal(exitCode, 0)
  assert.ok(lines.some(l => l.includes('event=quit-force-exit')))
  assert.equal(CLOSE_SAVE_TIMEOUT_MS, 60_000)
  const bounded = await runBoundedStage('ok-stage', async () => 'done', { timeoutMs: 100, log })
  assert.equal(bounded.value, 'done')
})

test('overlong diagnostic lines cannot forge a panic and throwing timeout hooks cannot stop shutdown', async () => {
  assert.equal(formatLifecycleLine('uncaught-exception', null), formatLifecycleLine('uncaught-exception'))
  const reports = []
  const scan = createNativePanicStderrScanner(row => reports.push(row))
  scan('X'.repeat(300) + ' '.repeat(270) + 'FUTUREOX_NATIVE_PANIC role=sidecar code=in_text')
  scan('\nFUTUREOX_NATIVE_PANIC role=sidecar code=real\n')
  scan.flush()
  assert.deepEqual(reports, [{ role: 'sidecar', code: 'real' }])
  const stages = await runShutdownStages([
    ['slow', () => new Promise(resolve => setTimeout(resolve, 100))],
    ['next', () => true],
  ], { timeoutMs: 10, onTimeout() { throw new Error('hook failed') } })
  assert.equal(stages[0].timedOut, true)
  assert.equal(stages[1].ok, true)
})
