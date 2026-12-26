import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { bundlePluginSource } from '../src/plugin-source.mjs'
import { LargeDocumentHost } from '../src/large-document.mjs'
import {
  armForceExitWatchdog,
  createChildProcessGoneHandler,
  createLifecycleLogger,
  createNativePanicStderrScanner,
  installSignalTerminationHandler,
  runBoundedStage,
} from '../src/lifecycle-watchdog.mjs'

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function runBundledPlugin(script) {
  let result
  runInNewContext(script, {
    figma: {
      closePlugin(value) {
        result = value
      },
    },
  }, { filename: 'plugin-entry.js' })
  return structuredClone(result)
}

// --- #7586: plugin-source.mjs ---

test('#7586 culori/fn shim applies sRGB gamma transfer for OKLCH and preserves alpha/a', async () => {
  const script = await bundlePluginSource({
    entry: 'src/index.ts',
    files: {
      'src/index.ts': `
        import { formatHex } from 'culori/fn'
        figma.closePlugin({
          midGray: formatHex({ mode: 'oklch', l: 0.5, c: 0, h: 0 }),
          black: formatHex({ mode: 'oklch', l: 0, c: 0, h: 0 }),
          white: formatHex({ mode: 'oklch', l: 1, c: 0, h: 0 }),
          oklchAlpha: formatHex({ mode: 'oklch', l: 0.5, c: 0, h: 0, alpha: 0.5 }),
          rgbAlpha: formatHex({ mode: 'rgb', r: 1, g: 0, b: 0, alpha: 0.5 }),
          rgbLegacyA: formatHex({ mode: 'rgb', r: 1, g: 0, b: 0, a: 0.5 }),
          rgbZeroAlpha: formatHex({ mode: 'rgb', r: 1, g: 0, b: 0, alpha: 0 }),
          rgbOpaque: formatHex({ mode: 'rgb', r: 1, g: 0, b: 0, alpha: 1 }),
        })
      `,
    },
    maxBytes: 1024 * 1024,
  })
  const output = runBundledPlugin(script)
  assert.deepEqual(output, {
    midGray: '#636363',
    black: '#000000',
    white: '#ffffff',
    oklchAlpha: '#63636380',
    rgbAlpha: '#ff000080',
    rgbLegacyA: '#ff000080',
    rgbZeroAlpha: '#ff000000',
    rgbOpaque: '#ff0000',
  })
})

test('#7586 scanTokens handles nested braces, strings, comments, regexes, and templates inside template interpolations', async () => {
  const script = await bundlePluginSource({
    entry: 'src/index.js',
    files: {
      'src/index.js': "import { x, y, z } from './tpl.js'; figma.closePlugin({ x, y, z })",
      'src/tpl.js': [
        'const s1 = `${({ a: 1 }).a + "`"}`;',
        'export const x = s1;',
        'const s2 = `${"}" + "`"}`;',
        'export const y = s2;',
        'const s3 = `${/* } */ `nested ${ { k: "}" }.k }` + /}/.source}`;',
        'export const z = s3;',
      ].join('\n'),
    },
    maxBytes: 1024 * 1024,
  })
  assert.deepEqual(runBundledPlugin(script), {
    x: '1`',
    y: '}`',
    z: 'nested }}',
  })
})

test('#7586 rewriteModuleSource allows member property .export without crashing', async () => {
  const script = await bundlePluginSource({
    entry: 'src/index.js',
    files: {
      'src/index.js': "import { a, b } from './dep.js'; const obj = {}; obj.export = 1; figma.closePlugin({ objExport: obj.export, a, b })",
      'src/dep.js': 'const holder = {}; holder.export = 42; export const a = holder.export, b = 7;',
    },
    maxBytes: 1024 * 1024,
  })
  assert.deepEqual(runBundledPlugin(script), { objExport: 1, a: 42, b: 7 })
})

test('#7586 ASI export const/let/var stops at statement boundary and does not leak private variables', async () => {
  const script = await bundlePluginSource({
    entry: 'src/index.js',
    files: {
      'src/index.js': `
        import * as dep1 from './dep1.js'
        import * as dep2 from './dep2.js'
        import * as dep3 from './dep3.js'
        import * as dep4 from './dep4.js'
        figma.closePlugin({
          dep1Keys: Object.keys(dep1),
          dep1A: dep1.a,
          dep2Keys: Object.keys(dep2),
          dep2Vals: [dep2.a, dep2.b],
          dep3Keys: Object.keys(dep3),
          dep3Vals: [dep3.total, dep3.upper, dep3.fn()],
          dep4Keys: Object.keys(dep4),
        })
      `,
      'src/dep1.js': 'export const a = 1\nconst x = 1, y = 2\n',
      'src/dep2.js': 'export const a = 1,\n  b = 2\nconst priv1 = 10, priv2 = 20\n',
      'src/dep3.js': [
        'export const total =',
        '  1 +',
        '  2',
        'const leaked1 = 1, leaked2 = 2',
        'export const upper = "hi"',
        '  .toUpperCase()',
        'const leaked3 = 3, leaked4 = 4',
        'export const fn = () => {',
        '  const p = 1, q = 2',
        '  return p + q',
        '}',
        'const leaked5 = 5, leaked6 = 6',
      ].join('\n'),
      'src/dep4.js': 'export let a\nconst x = 1, y = 2\n',
    },
    maxBytes: 1024 * 1024,
  })
  assert.deepEqual(runBundledPlugin(script), {
    dep1Keys: ['a'],
    dep1A: 1,
    dep2Keys: ['a', 'b'],
    dep2Vals: [1, 2],
    dep3Keys: ['total', 'upper', 'fn'],
    dep3Vals: [3, 'HI', 3],
    dep4Keys: ['a'],
  })
})

// --- #7587: large-document.mjs ---

function makeStatus(owner, revision = 0, overrides = {}) {
  return {
    owner,
    revision,
    name: 'sample.sketch',
    format: 'sketch',
    expandedBytes: 1024,
    maxExpandedBytes: 1024 * 1024,
    indexedObjects: 10,
    dirty: revision > 0,
    undoCount: revision,
    redoCount: 0,
    ...overrides,
  }
}

function makePngHeaderBase64(width = 16, height = 16) {
  const buf = Buffer.alloc(24)
  buf.writeUInt32BE(0x89504e47, 0)
  buf.writeUInt32BE(0x0d0a1a0a, 4)
  buf.write('IHDR', 12)
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf.toString('base64')
}

test('#7587 canvasSnapshot keys cache by navigationWindow and navigationPreview and invalidates on edits/history', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'fx-7587-large-doc-'))
  try {
    const win = { isDestroyed: () => false, webContents: { id: 11 } }
    let live
    let snapshotCalls = 0
    const scenePayload = Buffer.from('scene-bytes-v1')
    const host = new LargeDocumentHost(async (method, params) => {
      if (method === 'large.open') {
        live = makeStatus({ documentId: params.documentId, sessionEpoch: params.sessionEpoch }, 0)
        return live
      }
      if (method === 'large.canvasSnapshot') {
        snapshotCalls++
        const keys = params.materialKeys
        const scope = keys ? createHash('sha256').update([...keys].sort().join(',')).digest('hex') : undefined
        const suffix = scope ? `-${scope}` : ''
        const scenePath = path.join(dir, `canvas-native-${live.revision}${suffix}.scene`)
        await writeFile(scenePath, scenePayload)
        const bounds = params.navigationWindow ? { ...params.navigationWindow } : { x: 0, y: 0, width: 1000, height: 1000 }
        return {
          owner: live.owner,
          revision: live.revision,
          path: scenePath,
          scope,
          bytes: scenePayload.length,
          store: {
            generation: `${live.owner.documentId}:${live.owner.sessionEpoch}:${live.revision}${suffix}`,
            documentId: live.owner.documentId,
            bytes: scenePayload.length,
            nodes: 2,
            footerHash: Array(32).fill(7),
          },
          pageId: 'p1',
          stageId: 's1',
          nodes: 2,
          roots: keys?.length ?? 1,
          bounds,
          rasterProfile: 'figma',
          colorManaged: true,
          warnings: [],
        }
      }
      if (method === 'large.apply' || method === 'large.commitCanvas' || method === 'large.sceneCommit') {
        live = makeStatus(live.owner, live.revision + 1)
        return live
      }
      if (method === 'large.undo') {
        live = makeStatus(live.owner, Math.max(0, live.revision - 1))
        return live
      }
      if (method === 'large.close') return {}
      throw Error(`unexpected method ${method}`)
    }, { showOpenDialog: async () => ({ canceled: false, filePaths: ['/approved/sample.sketch'] }) }, () => win)

    const { owner } = await host.open()
    const baseReq = { owner, expectedRevision: 0, materialKeys: ['1:0'] }

    // 1. Distinct navigationWindow and navigationPreview must miss cache and call sidecar.
    const snap1 = await host.canvasSnapshot({
      ...baseReq,
      navigationPreview: true,
      navigationWindow: { x: 0, y: 0, width: 100, height: 100 },
    })
    const snap2 = await host.canvasSnapshot({
      ...baseReq,
      navigationPreview: false,
      navigationWindow: { x: 5000, y: 5000, width: 200, height: 200 },
    })
    assert.equal(snapshotCalls, 2)
    assert.deepEqual(snap1.bounds, { x: 0, y: 0, width: 100, height: 100 })
    assert.deepEqual(snap2.bounds, { x: 5000, y: 5000, width: 200, height: 200 })
    assert.notEqual(snap1.token, snap2.token)

    // Same window with flipped navigationPreview must also miss cache.
    const snap3 = await host.canvasSnapshot({
      ...baseReq,
      navigationPreview: false,
      navigationWindow: { x: 0, y: 0, width: 100, height: 100 },
    })
    assert.equal(snapshotCalls, 3)
    assert.notEqual(snap3.token, snap1.token)

    // Returning to exact same (scope, navigationPreview, navigationWindow) hits remembered cache.
    const snap1Again = await host.canvasSnapshot({
      ...baseReq,
      navigationPreview: true,
      navigationWindow: { x: -0, y: 0, width: 100, height: 100 },
    })
    assert.equal(snapshotCalls, 3)
    assert.equal(snap1Again.token, snap1.token)

    // 2. apply -> undo must drop rememberedScenes & active.snapshot so rev 0 is not recalled stale.
    await host.apply({ owner, expectedRevision: 0, key: '0:0', json: '{"a":1}', expectedHash: 'a'.repeat(64) })
    assert.throws(() => host.resolveCanvasSnapshot(snap1.token, 11), /Stale/)
    await host.history('undo', { owner, expectedRevision: 1 })
    const afterApplyUndo = await host.canvasSnapshot({
      ...baseReq,
      navigationPreview: true,
      navigationWindow: { x: 0, y: 0, width: 100, height: 100 },
    })
    assert.equal(snapshotCalls, 4)
    assert.notEqual(afterApplyUndo.token, snap1.token)

    // 3. commitCanvas -> undo also clears rememberedScenes.
    await host.commitCanvas({ owner, expectedRevision: 0, key: '0:0', json: '{}' })
    await host.history('undo', { owner, expectedRevision: 1 })
    const afterCommitUndo = await host.canvasSnapshot({
      ...baseReq,
      navigationPreview: true,
      navigationWindow: { x: 0, y: 0, width: 100, height: 100 },
    })
    assert.equal(snapshotCalls, 5)
    assert.notEqual(afterCommitUndo.token, afterApplyUndo.token)

    // 4. sceneCommit -> undo also clears rememberedScenes.
    await host.sceneCommit({ owner, expectedRevision: 0, key: '0:0', json: '{}' })
    await host.history('undo', { owner, expectedRevision: 1 })
    const afterSceneCommitUndo = await host.canvasSnapshot({
      ...baseReq,
      navigationPreview: true,
      navigationWindow: { x: 0, y: 0, width: 100, height: 100 },
    })
    assert.equal(snapshotCalls, 6)
    assert.notEqual(afterSceneCommitUndo.token, afterCommitUndo.token)

    await host.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#7587 export() sanitizes active.status.name and selectionName against traversal, control chars, and reserved names', async () => {
  const win = { isDestroyed: () => false, webContents: { id: 12 } }
  const defaultPaths = []
  let nextName = '../../evil/dir/doc\r\nname.sketch'
  const dialog = {
    showOpenDialog: async () => ({ canceled: false, filePaths: ['/approved/input.sketch'] }),
    showSaveDialog: async (_w, opts) => {
      defaultPaths.push(opts.defaultPath)
      return { canceled: true }
    },
  }
  const host = new LargeDocumentHost(async (method, params) => {
    if (method === 'large.open') {
      return makeStatus({ documentId: params.documentId, sessionEpoch: params.sessionEpoch }, 0, { name: nextName })
    }
    if (method === 'large.close') return {}
    throw Error(`unexpected ${method}`)
  }, dialog, () => win)

  const checkSafeFilename = (candidate, expectedSuffix) => {
    assert.ok(candidate.endsWith(expectedSuffix), `expected ${candidate} to end with ${expectedSuffix}`)
    assert.doesNotMatch(candidate, /[\/\\]/, `path separator leaked: ${candidate}`)
    assert.ok(!candidate.includes('..'), `parent traversal leaked: ${candidate}`)
    assert.doesNotMatch(candidate, /[\u0000-\u001f\u007f-\u009f]/, `control char leaked: ${candidate}`)
    assert.doesNotMatch(candidate, /^\./, `leading dot leaked: ${candidate}`)
    assert.doesNotMatch(candidate, /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i, `reserved name leaked: ${candidate}`)
  }

  for (const name of ['../../evil/dir/doc\r\nname.sketch', 'CON.sketch', 'NUL', '../../..', 'sample.sketch']) {
    nextName = name
    const { owner } = await host.open()
    await host.export({ owner, expectedRevision: 0 })
    await host.close({ owner, expectedRevision: 0 })
  }
  for (const candidate of defaultPaths) checkSafeFilename(candidate, '-edited.sketch')
  assert.equal(defaultPaths.at(-1), 'sample-edited.sketch')

  defaultPaths.length = 0
  nextName = 'clean.sketch'
  const { owner } = await host.open()
  for (const selectionName of ['..', '../../evil\r\nitem', 'CON', 'aux.icon']) {
    await host.export({ owner, expectedRevision: 0, selection: { pageId: 'p1', nodeIds: ['n1'] }, selectionName })
  }
  assert.equal(defaultPaths[0], 'Selection.sketch')
  checkSafeFilename(defaultPaths[1], '.sketch')
  assert.equal(defaultPaths[2], 'CON_.sketch')
  assert.equal(defaultPaths[3], 'aux_.icon.sketch')
  await host.dispose()
})

test('#7587 openingView and canvasPreview reject malformed trailing non-Base64 PNG payloads', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'fx-7587-png-'))
  try {
    const win = { isDestroyed: () => false, webContents: { id: 13 } }
    const validPng = makePngHeaderBase64(16, 16)
    const malformedPng = `${validPng}!!!NOT_BASE64!!!\x00<invalid>`
    const rect = { x: 0, y: 0, width: 16, height: 16 }
    let live
    let openingPng = validPng
    let previewPng = validPng
    const scenePayload = Buffer.from('scene-bytes')
    const scenePath = path.join(dir, 'canvas-native-0.scene')
    await writeFile(scenePath, scenePayload)

    const host = new LargeDocumentHost(async (method, params) => {
      if (method === 'large.open') {
        live = makeStatus({ documentId: params.documentId, sessionEpoch: params.sessionEpoch }, 0)
        return live
      }
      if (method === 'large.openingView') {
        return {
          phase: 'available',
          owner: live.owner,
          revision: 0,
          bounds: rect,
          total: 1,
          offset: 1,
          nextOffset: 1,
          items: [],
          images: params.detailCursor === undefined ? [{ index: 0, png: openingPng }] : [],
          detail: params.detailCursor !== undefined ? { index: 0, png: openingPng } : undefined,
          cursor: params.cursor + (params.detailCursor === undefined ? 1 : 0),
          moreImages: false,
          finished: true,
        }
      }
      if (method === 'large.canvasSnapshot') {
        return {
          owner: live.owner,
          revision: 0,
          path: scenePath,
          bytes: scenePayload.length,
          store: {
            generation: `${live.owner.documentId}:${live.owner.sessionEpoch}:0`,
            documentId: live.owner.documentId,
            bytes: scenePayload.length,
            nodes: 1,
            footerHash: Array(32).fill(1),
          },
          pageId: 'p1',
          stageId: 's1',
          nodes: 1,
          roots: 1,
          bounds: rect,
          rasterProfile: 'figma',
          colorManaged: true,
          warnings: [],
        }
      }
      if (method === 'large.canvasPreview') {
        return { phase: 'ready', image: { width: 16, height: 16, scale: 1, png: previewPng } }
      }
      if (method === 'large.close') return {}
      throw Error(`unexpected ${method}`)
    }, { showOpenDialog: async () => ({ canceled: false, filePaths: ['/approved/source.sketch'] }) }, () => win)

    const { owner } = await host.open()
    assert.equal((await host.openingView({ owner, offset: 1, cursor: 0 })).images.length, 1)
    assert.equal((await host.openingView({ owner, offset: 1, cursor: 1, detailCursor: 0 })).detail.index, 0)

    openingPng = malformedPng
    await assert.rejects(() => host.openingView({ owner, offset: 1, cursor: 0 }), /Invalid material PNG/)
    await assert.rejects(() => host.openingView({ owner, offset: 1, cursor: 1, detailCursor: 0 }), /Invalid material PNG/)

    const snap = await host.canvasSnapshot({ owner, expectedRevision: 0 })
    assert.equal((await host.canvasPreview({ owner, expectedRevision: 0, token: snap.token })).phase, 'ready')

    previewPng = malformedPng
    await assert.rejects(() => host.canvasPreview({ owner, expectedRevision: 0, token: snap.token }), /Invalid source preview PNG/)
    await host.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// --- #7588: lifecycle-watchdog.mjs ---

test('#7588 createChildProcessGoneHandler suppresses sendGpuGone on clean-exit and during shutdown', () => {
  const lines = []
  const diagnostics = []
  const gpuGoneCalls = []
  let shuttingDown = { quitRequested: false, permitClose: false }

  const handler = createChildProcessGoneHandler({
    lifecycleLog: createLifecycleLogger({ sink: { error: m => lines.push(m), warn: m => lines.push(m) }, throttleMs: 0 }),
    gpuCrashTracker: {
      record(reason, isShuttingDown) {
        return { reasonCode: reason, crashCount: reason === 'clean-exit' || isShuttingDown ? 0 : 1, gpuDisabled: false, shuttingDown: isShuttingDown }
      },
    },
    terminalDiagnostics: { record() {}, flush() {} },
    hostDiagnostic: { record: row => diagnostics.push(row) },
    isShuttingDown: () => shuttingDown,
    sendGpuGone: status => gpuGoneCalls.push(status),
  })

  // Clean exit during normal operation must not notify renderer.
  handler({}, { type: 'GPU', reason: 'clean-exit', exitCode: 0 })
  assert.equal(gpuGoneCalls.length, 0)
  assert.equal(diagnostics.length, 0)

  // Clean exit or crash during shutdown must not notify renderer.
  shuttingDown = { quitRequested: true, permitClose: true }
  handler({}, { type: 'GPU', reason: 'clean-exit', exitCode: 0 })
  handler({}, { type: 'GPU', reason: 'crashed', exitCode: 1 })
  shuttingDown = { quitRequested: false, permitClose: true }
  handler({}, { type: 'GPU', reason: 'crashed', exitCode: 1 })
  assert.equal(gpuGoneCalls.length, 0)
  assert.equal(diagnostics.length, 0)

  // Real crash while running MUST notify renderer and record diagnostics.
  shuttingDown = { quitRequested: false, permitClose: false }
  handler({}, { type: 'GPU', reason: 'crashed', exitCode: 139 })
  assert.equal(gpuGoneCalls.length, 1)
  assert.equal(gpuGoneCalls[0].reasonCode, 'crashed')
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].code, 'GPU_CRASHED')
})

test('#7588 createNativePanicStderrScanner exposes flush() for trailing markers without newline', () => {
  const captured = []
  const scanner = createNativePanicStderrScanner(panic => captured.push(panic))
  assert.equal(typeof scanner.flush, 'function')

  scanner(Buffer.from('FUTUREOX_NATIVE_PANIC role=render code=oom'))
  assert.equal(captured.length, 0)
  scanner.flush()
  assert.deepEqual(captured, [{ role: 'render', code: 'oom' }])
  // Second flush is idempotent.
  scanner.flush()
  assert.equal(captured.length, 1)

  // Split across chunks without trailing newline.
  scanner(Buffer.from('noise\nFUTUREOX_NATIVE_PANIC role=sidecar '))
  scanner(Buffer.from('code=abort'))
  assert.equal(captured.length, 1)
  scanner.flush()
  assert.deepEqual(captured, [
    { role: 'render', code: 'oom' },
    { role: 'sidecar', code: 'abort' },
  ])

  // Newline-terminated line followed by flush must not duplicate.
  scanner(Buffer.from('FUTUREOX_NATIVE_PANIC role=prepare code=bounds\n'))
  scanner.flush()
  assert.equal(captured.length, 3)
  assert.deepEqual(captured[2], { role: 'prepare', code: 'bounds' })
})

test('#7588 signal handler and force-exit watchdog clean up app quit listeners, guard repeat signals, and normalize invalid timeouts', async () => {
  const warnings = []
  const onWarning = warning => warnings.push(warning.name)
  process.on('warning', onWarning)
  try {
    const proc = new EventEmitter()
    const app = new EventEmitter()
    let exitCalls = 0
    app.exit = () => { exitCalls += 1 }
    let forceCalls = 0
    let gracefulCalls = 0

    // Listener leak check on dispose() and armForceExitWatchdog cancel().
    const handle = installSignalTerminationHandler(proc, app, {
      graceMs: -50,
      onGracefulQuit: () => { gracefulCalls += 1 },
      onForceExit: () => { forceCalls += 1 },
      allowOutsideElectron: true,
    })
    assert.equal(app.listenerCount('quit'), 1)
    const cancelWatchdog = armForceExitWatchdog(app, { timeoutMs: Number.NaN, allowOutsideElectron: true })
    assert.equal(app.listenerCount('quit'), 2)
    cancelWatchdog()
    assert.equal(app.listenerCount('quit'), 1)
    handle.dispose()
    assert.equal(app.listenerCount('quit'), 0)
    assert.equal(proc.listenerCount('SIGTERM'), 0)
    assert.equal(proc.listenerCount('SIGINT'), 0)

    // Invalid graceMs (-50) falls back to SIGNAL_GRACE_TIMEOUT_MS (does not force-exit after 25ms)
    // and repeated signals invoke forceExit at most once.
    const handle2 = installSignalTerminationHandler(proc, app, {
      graceMs: -50,
      onGracefulQuit: () => { gracefulCalls += 1 },
      onForceExit: () => { forceCalls += 1 },
      allowOutsideElectron: true,
    })
    proc.emit('SIGTERM')
    assert.equal(gracefulCalls, 1)
    assert.equal(forceCalls, 0)
    await new Promise(resolve => setTimeout(resolve, 35))
    assert.equal(forceCalls, 0, 'negative graceMs must fall back instead of firing in 1ms')
    assert.equal(exitCalls, 0)

    // Second, third, fourth signals trigger forceExit exactly once.
    proc.emit('SIGTERM')
    proc.emit('SIGTERM')
    proc.emit('SIGINT')
    assert.equal(forceCalls, 1)
    assert.equal(exitCalls, 1)
    assert.equal(app.listenerCount('quit'), 0)
    handle2.dispose()

    // runBoundedStage normalizes NaN / <= 0 timeoutMs instead of clamping to 1ms.
    for (const badTimeout of [Number.NaN, 0, -25, Number.POSITIVE_INFINITY]) {
      const stageResult = await runBoundedStage('async-cleanup', async () => {
        await new Promise(resolve => setTimeout(resolve, 25))
        return 'completed'
      }, { timeoutMs: badTimeout })
      assert.deepEqual(stageResult, { ok: true, timedOut: false, value: 'completed' })
    }

    // Allow any pending process warning tick to flush before asserting.
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(
      warnings.filter(name => name === 'TimeoutNegativeWarning' || name === 'TimeoutNaNWarning' || name === 'TimeoutOverflowWarning'),
      [],
    )
  } finally {
    process.off('warning', onWarning)
  }
})

// --- Regression checks for acceptance scripts (#7575, #7591, #7592) ---

test('#7575 #7591 #7592 Electron acceptance scripts match current UI contracts and teardown safety', async () => {
  const [sketchExport, canvasInteraction, sketchWorkspace, exportModes, fontsE2e] = await Promise.all([
    readFile(path.join(desktopDir, 'test/check-sketch26-export.mjs'), 'utf8'),
    readFile(path.join(desktopDir, 'scripts/check-canvas-interaction.mjs'), 'utf8'),
    readFile(path.join(desktopDir, 'test/check-sketch26-workspace.mjs'), 'utf8'),
    readFile(path.join(desktopDir, 'test/check-export-panel-modes.mjs'), 'utf8'),
    readFile(path.join(desktopDir, 'test/check-fonts-ui-e2e.mjs'), 'utf8'),
  ])

  // #7575: fractional X=80.25 expects 79x39 matching Sketch 2026.4.2 (238559), plus integer 80x40 control.
  assert.match(sketchExport, /2026\.4\.2 \(238559\)/)
  assert.match(sketchExport, /verify\('Whole@80w\.png', 80, 40\)/)
  assert.match(sketchExport, /verify\('Other@80w\.png', 79, 39\)/)

  // #7591: prototype title visible text + title attr, Sketch layout shortcut L, multi-file drop error format.
  assert.match(canvasInteraction, /toHaveText\('目标画板'\)/)
  assert.match(canvasInteraction, /toHaveAttribute\('title','原型 · 目标画板'\)/)
  assert.doesNotMatch(sketchWorkspace, /Meta\+Alt\+Shift\+s/)
  assert.match(sketchWorkspace, /Alt\+Shift\+L/)
  assert.doesNotMatch(exportModes, /请一次导入一个设计文件/)
  assert.match(exportModes, /有 2 个文件未能打开：one\\\.fd、two\\\.sketch/)

  // #7592: expand Figma File menu group, confirm FIG diff dialog, and pass priorError to closeTestElectron.
  assert.match(fontsE2e, /details\[data-figma-menu-section="file"\]/)
  assert.match(fontsE2e, /检查 FIG 导出差异/)
  assert.match(fontsE2e, /继续导出/)
  assert.match(fontsE2e, /closeTestElectron\(scratch, app, child, \{ priorError: failure \}\)/)
})
