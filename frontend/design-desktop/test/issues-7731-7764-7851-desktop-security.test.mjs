import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import {
  CODE_PREVIEW_BRIDGE_SCRIPT_HASH,
  CSP,
  normalizeSafeExternalUrl,
  record,
  resultError,
} from '../src/security.mjs'
import { createDesignKnowledgeHost } from '../src/knowledge-host.mjs'
import { createDesignAiHost } from '../src/design-ai.mjs'
import {
  removeBackgroundWithLocalVision,
  validateVisionInputImage,
} from '../src/vision-bg-remove.mjs'
import {
  cancelHostPrint,
  runHostPrint,
  sanitizePrintPdfName,
  validatePrintRequest,
} from '../src/window-integration.mjs'
import { createDeepLinkQueue, parseDeepLinkUrl } from '../src/deep-link.mjs'
import { fitWindowState, readWindowState, writeWindowState } from '../src/window-state.mjs'
import { validateNativePluginPolicy } from '../src/native-plugin-policy.mjs'
import { createHostDiagnosticLog } from '../src/host-diagnostic-log.mjs'
import { selectHdrDisplay, watchWindowDisplayFrequency } from '../src/display-policy.mjs'
import { snapshotSurfaceLedger } from '../src/render-surface-ledger.mjs'
import { createAppMessageDialog } from '../src/app-message-dialog.mjs'
import { desktopText } from '../src/native-locale.mjs'

function makeRgbaPngBytes(width, height) {
  const buf = Buffer.alloc(33)
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = 6
  return buf
}

function makeRgbaPngDataUrl(width, height) {
  return `data:image/png;base64,${makeRgbaPngBytes(width, height).toString('base64')}`
}

function makeJpegDataUrl(width, height) {
  const buf = Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xc0, // SOF0
    0x00, 0x0b, // length = 11
    0x08,       // precision
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9, // EOI
  ])
  return `data:image/jpeg;base64,${buf.toString('base64')}`
}

function makeVp8xWebpDataUrl(width, height) {
  const buf = Buffer.alloc(30)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(22, 4)
  buf.write('WEBP', 8, 'ascii')
  buf.write('VP8X', 12, 'ascii')
  buf.writeUInt32LE(10, 16)
  const w = width - 1
  const h = height - 1
  buf[24] = w & 0xff
  buf[25] = (w >> 8) & 0xff
  buf[26] = (w >> 16) & 0xff
  buf[27] = h & 0xff
  buf[28] = (h >> 8) & 0xff
  buf[29] = (h >> 16) & 0xff
  return `data:image/webp;base64,${buf.toString('base64')}`
}

test('#7731.1 & #7764.1 security.mjs: resultError own-lookup, U+2028/U+2029 URL rejection, plain record guard, and exact bridge script CSP hash', async () => {
  // 1. Prototype keys never return a function and always survive structuredClone (Electron IPC).
  for (const code of ['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__']) {
    for (const locale of ['en', 'zh-CN']) {
      const err = resultError({ code }, locale)
      assert.equal(err.status, 'error')
      assert.equal(typeof err.message, 'string', `${code} (${locale})`)
      assert.ok(err.message.length > 0)
      assert.deepEqual(structuredClone(err), err)
    }
  }

  // 2. Unicode line/paragraph separators U+2028 / U+2029 (interior or trailing) and trailing controls are rejected.
  for (const bad of [
    'https://example.com/\u2028foo',
    'https://example.com/\u2029bar',
    'https://example.com/\u2028',
    'https://example.com/\u2029',
    'https://example.com/\n',
    '\thttps://example.com/',
    'mailto:user@example.com?subject=hi\u2028there',
  ]) {
    assert.equal(normalizeSafeExternalUrl(bad), undefined, JSON.stringify(bad))
  }
  assert.equal(normalizeSafeExternalUrl('  https://example.com/ok  '), 'https://example.com/ok')

  // 3. record() rejects non-plain objects (Date, custom prototypes, Map, RegExp) while accepting plain and null-prototype dictionaries.
  for (const nonPlain of [new Date(), Object.create({ evil: 1 }), new Map(), /abc/]) {
    assert.throws(() => record(nonPlain, ['handle']))
  }
  assert.deepEqual(record({ handle: 'ok' }, ['handle']), { handle: 'ok' })
  const nullProto = Object.assign(Object.create(null), { handle: 'ok' })
  assert.equal(record(nullProto, ['handle']).handle, 'ok')

  // 4. Desktop CSP allows ONLY the exact SHA-256 hash of PREVIEW_BRIDGE_SCRIPT without unsafe-inline/unsafe-eval.
  const previewSource = await readFile(
    new URL('../../design-client/src/code-preview-source.ts', import.meta.url),
    'utf8',
  )
  const match = previewSource.match(/const PREVIEW_BRIDGE_SCRIPT = \[([\s\S]*?)\]\.join\('\\n'\)/)
  assert.ok(match, 'PREVIEW_BRIDGE_SCRIPT definition must exist')
  const lines = vm.runInNewContext(`[${match[1]}]`)
  const expectedHash = `sha256-${createHash('sha256').update(lines.join('\n'), 'utf8').digest('base64')}`
  assert.equal(CODE_PREVIEW_BRIDGE_SCRIPT_HASH, expectedHash)
  assert.ok(CSP.includes(`'${expectedHash}'`))
  assert.doesNotMatch(CSP, /script-src[^;]*'unsafe-inline'/)
  assert.doesNotMatch(CSP, /script-src[^;]*'unsafe-eval'/)
})

test('#7731.2 knowledge-host.mjs: tag length/count budgets and integer non-negative search limit validation', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fx-kb-7731-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'kb.json')
  const host = createDesignKnowledgeHost({ storePath: file })

  // Oversized single tag (250K chars) fails closed with KB_INVALID.
  const hugeTag = await host.add({
    title: 'Design tokens',
    content: 'Use 8px spacing.',
    tags: ['T'.repeat(250_000)],
  })
  assert.equal(hugeTag.status, 'error')
  assert.equal(hugeTag.code, 'KB_INVALID')

  // Tag > 40 chars, > 12 tags, total > 240 chars, and non-string items fail closed.
  for (const badTags of [
    ['a'.repeat(41)],
    Array.from({ length: 13 }, (_, i) => `t${i}`),
    Array.from({ length: 7 }, (_, i) => `${i}${'x'.repeat(39)}`), // 7 * 40 = 280 > 240
    [123],
    { bad: true },
  ]) {
    const res = await host.add({ title: 'Spec', content: 'Valid body', tags: badTags })
    assert.equal(res.status, 'error')
    assert.equal(res.code, 'KB_INVALID')
  }

  // Valid doc persists and update rejects oversized tags without mutating existing tags.
  const ok = await host.add({ title: 'Spec', content: 'Short spacing guide', tags: ['spacing', 'grid'] })
  assert.equal(ok.status, 'ok')
  assert.deepEqual(ok.doc.tags, ['spacing', 'grid'])

  const badUpdate = await host.update({ id: ok.doc.id, tags: ['Z'.repeat(100)] })
  assert.equal(badUpdate.status, 'error')
  assert.equal(badUpdate.code, 'KB_INVALID')
  assert.deepEqual((await host.list()).docs[0].tags, ['spacing', 'grid'])

  // Search rejects negative and fractional limits consistently with NaN.
  for (const badLimit of [-5, -1, 0.5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '2']) {
    const res = await host.search({ query: 'short', limit: badLimit })
    assert.equal(res.status, 'error', String(badLimit))
    assert.equal(res.code, 'KB_INVALID', String(badLimit))
  }
  assert.deepEqual(await host.search({ query: 'short', limit: 0 }), { status: 'ok', hits: [] })
  const found = await host.search({ query: 'short', limit: 5 })
  assert.equal(found.status, 'ok')
  assert.equal(found.hits.length, 1)
})

test('#7731.3 vision-bg-remove.mjs: people mask scales to input extent, truncated JPEG / fake WebP fail closed, and output dimensions checked for JPEG/WebP', async t => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'fx-vision-7731-'))
  t.after(() => rm(scratch, { recursive: true, force: true }))

  // 1. Truncated 4-byte JPEG (FF D8 FF D9, no SOF frame) fails closed.
  const truncJpeg = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')}`
  assert.throws(() => validateVisionInputImage(truncJpeg), { code: 'DESIGN_AI_INVALID' })

  // 2. Fake WebP (RIFF....WEBPFAKE...) and invalid VP8 without sync code fail closed.
  const fakeWebp = Buffer.alloc(32)
  fakeWebp.write('RIFF', 0, 'ascii')
  fakeWebp.write('WEBP', 8, 'ascii')
  fakeWebp.write('FAKE', 12, 'ascii')
  assert.throws(
    () => validateVisionInputImage(`data:image/webp;base64,${fakeWebp.toString('base64')}`),
    { code: 'DESIGN_AI_INVALID' },
  )
  const fakeVp8 = Buffer.alloc(32)
  fakeVp8.write('RIFF', 0, 'ascii')
  fakeVp8.write('WEBP', 8, 'ascii')
  fakeVp8.write('VP8 ', 12, 'ascii')
  assert.throws(
    () => validateVisionInputImage(`data:image/webp;base64,${fakeVp8.toString('base64')}`),
    { code: 'DESIGN_AI_INVALID' },
  )

  // 3. Valid 4x4 JPEG and 4x4 VP8X WebP parse exact dimensions.
  const jpeg4x4 = makeJpegDataUrl(4, 4)
  const webp4x4 = makeVp8xWebpDataUrl(4, 4)
  assert.deepEqual(
    { format: validateVisionInputImage(jpeg4x4).format, w: validateVisionInputImage(jpeg4x4).width, h: validateVisionInputImage(jpeg4x4).height },
    { format: 'jpeg', w: 4, h: 4 },
  )
  assert.deepEqual(
    { format: validateVisionInputImage(webp4x4).format, w: validateVisionInputImage(webp4x4).width, h: validateVisionInputImage(webp4x4).height },
    { format: 'webp', w: 4, h: 4 },
  )

  // 4. People mode Swift script scales & aligns low-res person mask to ciInput.extent.
  let capturedSwift = ''
  const runWithOutput = (inputUrl, outputPngBytes, mode = 'object') =>
    removeBackgroundWithLocalVision(inputUrl, {
      mode,
      platform: 'darwin',
      release: '24.0.0',
      existsSyncImpl: () => true,
      tmpRoot: scratch,
      spawnImpl: (_cmd, args) => {
        const child = new EventEmitter()
        child.kill = () => {}
        const scriptPath = args[1]
        const outPath = args[3]
        void readFile(scriptPath, 'utf8')
          .then(source => {
            capturedSwift = source
            return writeFile(outPath, outputPngBytes)
          })
          .then(() => child.emit('close', 0))
        return child
      },
    })

  // Mismatched 2x2 output for 4x4 JPEG and 4x4 WebP MUST be rejected!
  await assert.rejects(() => runWithOutput(jpeg4x4, makeRgbaPngBytes(2, 2), 'people'), { code: 'LOCAL_VISION_FAILED' })
  await assert.rejects(() => runWithOutput(webp4x4, makeRgbaPngBytes(2, 2), 'object'), { code: 'LOCAL_VISION_FAILED' })

  assert.match(capturedSwift, /extent\.width\s*\/\s*maskExtent\.width/)
  assert.match(capturedSwift, /extent\.height\s*\/\s*maskExtent\.height/)
  assert.match(capturedSwift, /translationX:\s*-maskExtent\.origin\.x,\s*y:\s*-maskExtent\.origin\.y/)
  assert.match(capturedSwift, /translationX:\s*extent\.origin\.x,\s*y:\s*extent\.origin\.y/)

  // Matching 4x4 output for 4x4 JPEG and 4x4 WebP succeeds cleanly.
  const okJpeg = await runWithOutput(jpeg4x4, makeRgbaPngBytes(4, 4), 'people')
  assert.equal(okJpeg.width, 4)
  assert.equal(okJpeg.height, 4)
  const okWebp = await runWithOutput(webp4x4, makeRgbaPngBytes(4, 4), 'object')
  assert.equal(okWebp.width, 4)
  assert.equal(okWebp.height, 4)
})

test('#7731.4 design-ai.mjs: rejects control/non-ISO-8859-1 API keys, accepts Vision WebP locally, and validates model/size/prompt on local branch', async () => {
  let localCalls = 0
  const host = createDesignAiHost({
    env: {},
    fetchImpl: async () => { throw new Error('must not call network') },
    localVision: {
      probe: () => ({ available: true, engine: 'macos-vision' }),
      removeBackground: async () => {
        localCalls += 1
        return { width: 4, height: 4, uri: makeRgbaPngDataUrl(4, 4), engine: 'macos-vision' }
      },
    },
  })

  // Control characters (NUL, BEL, C1) and non-ISO-8859-1 bytes rejected.
  for (const badKey of ['sk-\0bad', 'sk-\x07bad', 'sk-\x7fbad', 'sk-\u0085bad', 'sk-密钥']) {
    const res = host.configure({ apiKey: badKey })
    assert.equal(res.status, 'error', JSON.stringify(badKey))
    assert.equal(res.code, 'DESIGN_AI_INVALID')
  }
  assert.equal(host.configure({ apiKey: 'sk-valid-key-123' }).status, 'ok')
  assert.equal(host.configure({ apiKey: '' }).status, 'ok')

  // Valid VP8X WebP succeeds on local remove-background.
  const webp4x4 = makeVp8xWebpDataUrl(4, 4)
  const okWebp = await host.run({
    requestId: 'req-local-webp',
    mode: 'remove-background',
    provider: 'local',
    image: webp4x4,
  })
  assert.equal(okWebp.status, 'ok')
  assert.equal(localCalls, 1)

  // Invalid optional model, size, or prompt fail closed BEFORE calling localVision.
  const png4x4 = makeRgbaPngDataUrl(4, 4)
  for (const badFields of [
    { model: 'nonexistent-model' },
    { size: '99K' },
    { prompt: 12345 },
    { prompt: 'p'.repeat(6001) },
  ]) {
    const rejected = await host.run({
      requestId: 'req-local-invalid-opts',
      mode: 'remove-background',
      provider: 'local',
      image: png4x4,
      ...badFields,
    })
    assert.equal(rejected.status, 'error', JSON.stringify(badFields))
    assert.equal(rejected.code, 'DESIGN_AI_INVALID')
  }
  assert.equal(localCalls, 1)
})

test('#7851 desktop host security invariants across print, deep-link, window-state, native-plugin-policy, diagnostics, display, ledger, and dialog', async t => {
  // 1. window-integration.mjs: CSS @import + CSS escapes + HTML entity URL + comment desync + meta refresh + srcdoc + CON.pdf + tempWindow + duplicate requestId.
  for (const html of [
    '<style>@import "https://evil.example/leak.css";</style>',
    '<style>@\\69 mport "https://evil.example/leak.css";</style>',
    '<style>body { background: u\\72 l("https://evil.example/a.png"); }</style>',
    '<div style="background: u\\72 l(https://evil.example/a.png)">x</div>',
    '<img src="&#104;ttps://evil.example/track.png">',
    '<!-- <a x=" --><img src=x onerror=alert(1)> "',
    '<meta content="0;url=https://evil.example/" http-equiv="refresh">',
    '<meta content="a>b" http-equiv="refresh">',
    '<meta http-equiv="&#114;efresh" content="0;url=https://evil.example/">',
    '<div srcdoc="<script>1</script>"></div>',
  ]) {
    assert.throws(() => validatePrintRequest({ html }), TypeError, html)
  }
  assert.equal(sanitizePrintPdfName('CON.pdf'), 'Untitled.pdf')

  const saveDialog = Promise.withResolvers()
  const printArgs = {
    parentWindow: { isDestroyed: () => false },
    text: desktopText.en,
    value: { mode: 'pdf', requestId: 'dup-req-7851' },
    dialog: { showSaveDialog: () => saveDialog.promise },
  }
  const firstPrint = runHostPrint(printArgs)
  try {
    const secondPrint = await runHostPrint({ ...printArgs, dialog: { showSaveDialog: async () => ({ canceled: true }) } })
    assert.equal(secondPrint.code, 'BUSY')
    assert.equal(cancelHostPrint('dup-req-7851').status, 'cancelled')
  } finally {
    saveDialog.resolve({ canceled: true })
    assert.equal((await firstPrint).status, 'cancelled')
  }

  // 2. deep-link.mjs: rejects .., ., trailing newline, U+2028/U+2029, bad objects; single openWindow.
  const docId = '11111111-2222-4333-8444-555555555555'
  for (const bad of [
    `futureox-design://${docId}?node-id=..`,
    `futureox-design://${docId}?page-id=.`,
    `futureox-design://${docId}\n`,
    `futureox-design://${docId}\u2028`,
    `futureox-design://${docId}\u2029`,
  ]) {
    assert.equal(parseDeepLinkUrl(bad), null, JSON.stringify(bad))
  }
  let opens = 0
  const openGate = Promise.withResolvers()
  const queue = createDeepLinkQueue({
    canSchedule: () => true,
    isClosing: () => false,
    canDeliver: () => false,
    hasReadyWindow: () => false,
    focusWindow() {},
    openWindow: () => { opens += 1; return openGate.promise },
    deliver() {},
  })
  assert.equal(queue.enqueue({ documentId: 'not-a-uuid' }), false)
  assert.equal(queue.enqueue(`futureox-design://${docId}?node-id=n1`), true)
  assert.equal(queue.enqueue(`futureox-design://${docId}?node-id=n2`), true)
  assert.equal(opens, 1)
  openGate.resolve()
  await new Promise(resolve => setImmediate(resolve))

  // 3. window-state.mjs: subpixel workArea >= 1, rejects symlink and arbitrary fields.
  const sub = fitWindowState(null, [{ workArea: { x: 0, y: 0, width: 0.5, height: 0.5 } }], null)
  assert.equal(sub.bounds.width, 1)
  assert.equal(sub.bounds.height, 1)
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'fx-ws-7851-'))
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const stateFile = path.join(stateDir, 'window-state-v1.json')
  await writeFile(stateFile, JSON.stringify({ version: 1, bounds: sub.bounds, injectedEvil: 42 }))
  const parsedState = await readWindowState(stateFile)
  assert.equal(parsedState.injectedEvil, undefined)
  await writeFile(stateFile, JSON.stringify({ version: 1, bounds: sub.bounds, maximized: 'not-a-boolean' }))
  await assert.rejects(() => readWindowState(stateFile))
  await writeWindowState(stateFile, { version: 1, bounds: sub.bounds })
  await symlink(stateFile, `${stateFile}.sym`)
  await assert.rejects(() => readWindowState(`${stateFile}.sym`))

  // 4. native-plugin-policy.mjs: no wildcards, no untrimmed permissions, strict base64, no .. in sandbox command.
  const checkPolicy = fields => validateNativePluginPolicy({
    version: 1,
    plugins: { p1: { enabled: true, platforms: { darwin: { sha256: 'a'.repeat(64), ...fields } } } },
  }, { platforms: ['darwin'], permissions: ['read'] })
  for (const badFields of [
    { networkDomains: ['*'] },
    { networkDomains: ['*.evil.com'] },
    { networkDomains: ['http://evil.com/path'] },
    { permissions: ['  read  '] },
    { signature: { algorithm: 'ed25519', publicKeySpkiBase64: 'bad!', signatureBase64: 'AA==' } },
    { signature: { algorithm: 'ed25519', publicKeySpkiBase64: 'AA==', signatureBase64: 'a\0b' } },
    { sandbox: { command: ['/usr/bin/../../../tmp/evil'] } },
  ]) {
    assert.throws(() => checkPolicy(badFields), { code: 'NATIVE_POLICY_DENIED' })
  }

  // 5. host-diagnostic-log.mjs: rejects NUL / U+2028 paths and does not starve sustained failures.
  const diagDir = await mkdtemp(path.join(os.tmpdir(), 'fx-diag-7851-'))
  t.after(() => rm(diagDir, { recursive: true, force: true }))
  assert.equal(createHostDiagnosticLog({ enabled: true, directory: `${diagDir}\0evil` }).active, false)
  assert.equal(createHostDiagnosticLog({ enabled: true, directory: `${diagDir}\u2028evil` }).active, false)
  let now = 0
  const pushed = []
  const diag = createHostDiagnosticLog({
    enabled: true,
    directory: diagDir,
    now: () => now,
    dedupeWindowMs: 1000,
    canPush: () => true,
    push: row => pushed.push(row.time),
  })
  for (let i = 0; i <= 10; i += 1, now += 600) {
    diag.record({ component: 'runtime', code: 'UNCAUGHT_ERROR', severity: 'error' })
  }
  assert.ok(pushed.length > 1)

  // 6. display-policy.mjs: fail-closed malformed env, no initial undefined publish, auto-detach on closed.
  assert.throws(() => selectHdrDisplay({ flag: true, env: 'bad' }), TypeError)
  const sentRates = []
  const webContents = Object.assign(new EventEmitter(), { send: (_ch, hz) => sentRates.push(hz) })
  const win = Object.assign(new EventEmitter(), { webContents, isDestroyed: () => false })
  const screen = new EventEmitter()
  const power = new EventEmitter()
  watchWindowDisplayFrequency(win, screen, power)
  webContents.emit('did-finish-load')
  assert.deepEqual(sentRates, [])
  win.emit('closed')
  assert.equal(screen.listenerCount('display-metrics-changed'), 0)
  assert.equal(power.listenerCount('resume'), 0)

  // 7. render-surface-ledger.mjs: invalid-first then valid records conflict.
  const resource = {}
  const ledger = snapshotSurfaceLedger({
    sources: [{
      mask: 1,
      items: [
        { resource, bytes: -10, width: 4, height: 4 },
        { resource, bytes: 1024, width: 4, height: 4 },
      ],
    }],
    aliases: () => 1,
    pinned: () => false,
    material: () => false,
    coverage: () => false,
    tag: () => null,
    poolEpoch: () => 1,
    completedEpoch: 1,
    ledgerBytes: 1024,
  })
  assert.equal(ledger.failureSurfaceInvalidCount, 1)
  assert.equal(ledger.failureSurfaceMetadataConflictCount, 1)

  // 8. app-message-dialog.mjs: whitespace-only button trims and falls back to default OK.
  const sentPayloads = []
  const ipcMain = new EventEmitter()
  const FakeWindow = class extends EventEmitter {
    constructor() {
      super()
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        setWindowOpenHandler() {},
        setIgnoreMenuShortcuts() {},
        send: (channel, payload) => {
          if (channel === 'design-app-dialog:init') sentPayloads.push(payload)
        },
      })
    }
    isDestroyed() { return this.destroyed }
    setMenuBarVisibility() {}
    async loadURL() {}
    show() { this.emit('closed') }
    moveTop() {}
    focus() {}
    destroy() { this.destroyed = true }
  }
  const msgDialog = createAppMessageDialog({ BrowserWindow: FakeWindow, ipcMain, getLocale: () => 'zh-CN' })
  await msgDialog.ask({ message: 'Hi', buttons: ['   '] })
  assert.deepEqual(sentPayloads[0].buttons, [desktopText['zh-CN'].dialogOk])
})
