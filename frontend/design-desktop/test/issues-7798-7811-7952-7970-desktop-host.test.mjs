// Comprehensive regression tests for Electron Desktop Host issues
// #7798, #7811, #7952, and #7970.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { attachFigmaMcp, desktopMcpClientConfig, parseCodexMcpToml } from '../src/figma-mcp-host.mjs'
import { createPluginStorageHost } from '../src/plugin-storage-host.mjs'
import {
  LOCAL_PEER_LIFECYCLE_CHANNEL,
  mergePeerWindows,
  requestPeerChildrenQuit,
  sanitizeHostSourceTransfer,
  sendPeerLifecycleMessage,
} from '../src/local-peer-lifecycle.mjs'
import {
  isSketchCommandBarShortcut,
  nativeAcceleratorFromShortcut,
  nativeShortcutRoute,
  resolveNativeAccelerator,
} from '../src/keyboard-shortcuts.mjs'
import { configureIsolatedSession } from '../src/isolated-session.mjs'
import { desktopText } from '../src/native-locale.mjs'
import { createLocalCodebaseHost } from '../src/local-codebase-host.mjs'
import { createMakeKitsHost, normalizeStoredMakeKit } from '../src/make-kits-host.mjs'
import { createAttachmentMediaHost, resolveLocalWhisperConfig } from '../src/attachment-media-host.mjs'
import { readRecentDocuments, RecentDocumentsStore, sanitizeRecentDocuments } from '../src/recent-documents.mjs'
import {
  buildOfflineFontPackManifest,
  isExtensionFontPath,
  resolveAuthenticatedOfflineFont,
  stageOfflineFontPack,
} from '../src/offline-font-pack.mjs'
import { ResidentDocumentCodec } from '../src/resident-document-codec.mjs'
import { registerHostFilePicker } from '../src/host-file-picker.mjs'
import { readDesignClipboard } from '../src/clipboard.mjs'
import { applyWindowsShaderCacheFeatures } from '../src/gpu-preference.mjs'
import { createDesignSkillsHost } from '../src/skills-host.mjs'
import { createWorkspaceSqliteCodec } from '../src/workspace-sqlite-worker-host.mjs'
import { diagnosticFileAdapter } from '../src/diagnostic-file.mjs'
import { platformFontFallbackSpec, windowsFallbackFamiliesForText } from '../src/font-fallbacks.mjs'
import { writeHostErrorLogExport } from '../src/host-error-log.mjs'

async function makeScratch(t, prefix) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), prefix)))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

// ============================================================================
// Issue #7798
// ============================================================================

test('#7798.1 figma-mcp-host blocks prototype pollution, empty command, missing token, and duplicate host leak', async () => {
  // 1. Prototype pollution via __proto__, constructor, prototype in table or key
  for (const badName of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(
      () => parseCodexMcpToml(`[mcp_servers.${badName}]\ncommand = "pwned"\nargs = ["x"]\n`),
      /Invalid Codex MCP server name/,
    )
    assert.equal(({}).command, undefined, 'Object.prototype must never be polluted')
  }
  assert.throws(
    () => parseCodexMcpToml('[mcp_servers.demo]\ncommand = "node"\n__proto__ = "bad"\n'),
    /Invalid TOML key/,
  )
  assert.throws(
    () => parseCodexMcpToml('[mcp_servers.demo]\ncommand = "node"\n[mcp_servers.demo.env]\nconstructor = "bad"\n'),
    /Invalid TOML key/,
  )

  // 2. Missing command must fail closed
  assert.throws(
    () => parseCodexMcpToml('[mcp_servers.demo]\nargs = ["cli.mjs"]\n'),
    /Missing command/,
  )

  // 3. Valid TOML parses into a null-prototype server map with plain env records
  const parsed = parseCodexMcpToml('[mcp_servers.demo]\ncommand = "node"\nargs = ["cli.mjs"]\n[mcp_servers.demo.env]\nFOO = "bar"\n')
  assert.equal(Object.getPrototypeOf(parsed.mcp_servers), null)
  assert.deepEqual(parsed.mcp_servers.demo.env, { FOO: 'bar' })
  assert.equal(parsed.mcp_servers.demo.command, 'node')

  // 4. desktopMcpClientConfig fails closed when token is missing or invalid
  assert.equal(desktopMcpClientConfig({ figmaMcp: { url: 'http://127.0.0.1:9/mcp' } }, { format: 'figma-http' }), null)
  assert.equal(desktopMcpClientConfig({ figmaMcp: { url: 'http://127.0.0.1:9/mcp' }, token: '' }, { format: 'figma-http' }), null)
  assert.equal(desktopMcpClientConfig({ sketchMcp: { url: 'http://127.0.0.1:9/mcp' } }, { format: 'sketch-http' }), null)
  assert.equal(desktopMcpClientConfig({ endpoint: '/tmp/s.sock', sessionId: 's1' }, { format: 'stdio' }), null)

  // 5. attachFigmaMcp closes previous host on duplicate afterEnable for same sessionId
  const closed = []
  let seq = 0
  const config = { sessionId: 'dup-sess', token: 'tok-123', endpoint: '/tmp/b.sock' }
  const bridge = {
    active: config,
    close() { this.active = null },
    status: () => ({ enabled: Boolean(this.active), sessionId: this.active?.sessionId }),
    connection: () => this.active,
  }
  const figma = attachFigmaMcp(bridge, async () => {
    const id = ++seq
    return { url: `http://127.0.0.1:${31200 + id}/mcp`, close: async () => { closed.push(id) } }
  })
  await figma.afterEnable(config)
  const second = await figma.afterEnable(config)
  assert.deepEqual(closed, [1], 'first host must be closed before replacing with second host')
  assert.equal(second.figmaMcp.url, 'http://127.0.0.1:31202/mcp')
  await bridge.close()
  assert.deepEqual(closed, [1, 2])
})

test('#7798.2 plugin-storage-host enforces cold-start maxScopes, SCOPE_RE, and UTF-8/base64 bytes limit', async t => {
  const dir = await makeScratch(t, 'fx-7798-plugin-storage-')
  const registryPath = path.join(dir, 'scopes.json')
  const s1 = '1'.repeat(64)
  const s2 = '2'.repeat(64)
  const s3 = '3'.repeat(64)
  await writeFile(registryPath, JSON.stringify({ known: [s1, s2], declared: [s1, s2] }))

  const host = createPluginStorageHost({
    folderScope: grant => grant,
    registryPath,
    maxScopes: 2,
    async request() { return [] },
  })

  // 1. Cold start must load persisted scopes before admitting a 3rd scope past maxScopes=2
  assert.throws(() => host.begin({ folderGrant: s3 }), error => error.code === 'PLUGIN_STORAGE_LIMIT')
  await host.flush()
  const persisted = JSON.parse(await readFile(registryPath, 'utf8'))
  assert.equal(persisted.known.length, 2)

  // 2. begin() must reject invalid scope from folderScope()
  assert.throws(() => host.begin({ folderGrant: '../escape-scope' }), /Invalid plugin storage scope/)

  // 3. bytes mode rejects non-base64/CJK UTF-8 payloads and counts UTF-8 bytes
  const lease = host.begin({ folderGrant: s1 })
  const keyHex = Buffer.from('k', 'utf16le').swap16().toString('hex')
  await assert.rejects(
    host.call(lease, {
      kind: 'set',
      key: keyHex,
      value: { kind: 'bytes', rawBytes: 100, parts: Array(16).fill('中'.repeat(190_000)) },
    }),
    /Invalid plugin storage bytes/,
  )
  // Valid base64 parts matching rawBytes pass
  await host.call(lease, {
    kind: 'set',
    key: keyHex,
    value: { kind: 'bytes', rawBytes: 3, parts: ['AAEC'] },
  })
  // Mismatched rawBytes is rejected
  await assert.rejects(
    host.call(lease, {
      kind: 'set',
      key: keyHex,
      value: { kind: 'bytes', rawBytes: 1, parts: ['AAEC'] },
    }),
    /Invalid plugin storage bytes/,
  )
  host.end(lease)
  await host.flush()
})

test('#7798.3 local-peer-lifecycle ignores late quit-cancel after commit, handles send failures, and rejects control chars in paths', async () => {
  const makeChild = sendImpl => Object.assign(new EventEmitter(), {
    exitCode: null,
    signalCode: null,
    connected: true,
    sent: [],
    send(msg, cb) {
      this.sent.push(msg)
      if (sendImpl) return sendImpl(msg, cb)
      cb?.()
      return true
    },
  })

  // 1. Late quit-cancelled after quit-commit must NOT emit quit-abort
  const q1 = makeChild(), q2 = makeChild()
  const quitTask = requestPeerChildrenQuit([q1, q2], { requestId: 'q-commit' })
  q1.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'quit-ready', requestId: 'q-commit' })
  q2.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'quit-ready', requestId: 'q-commit' })
  assert.equal(q1.sent.some(m => m.type === 'quit-commit'), true)
  assert.equal(q2.sent.some(m => m.type === 'quit-commit'), true)
  // Late cancel arrives after commit
  q2.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'quit-cancelled', requestId: 'q-commit' })
  assert.equal(q1.sent.some(m => m.type === 'quit-abort'), false)
  assert.equal(q2.sent.some(m => m.type === 'quit-abort'), false)
  q1.exitCode = 0; q1.connected = false; q1.emit('exit', 0)
  q2.exitCode = 0; q2.connected = false; q2.emit('exit', 0)
  assert.deepEqual(await quitTask, { ok: true, cancelled: false, asked: 2 })

  // 2. sendPeerLifecycleMessage returns false on send() === false or sync error callback, and forwards async error
  assert.equal(sendPeerLifecycleMessage(makeChild(() => false), 'merge-commit', 'r1'), false)
  assert.equal(sendPeerLifecycleMessage(makeChild((_m, cb) => { cb(new Error('sync')); return true }), 'merge-commit', 'r1'), false)
  let asyncErr = null
  const asyncChild = makeChild((_m, cb) => { queueMicrotask(() => cb(new Error('async'))); return true })
  assert.equal(sendPeerLifecycleMessage(asyncChild, 'merge-request', 'r2', undefined, err => { asyncErr = err }), true)
  await new Promise(resolve => queueMicrotask(resolve))
  assert.equal(asyncErr?.message, 'async')

  // 3. mergePeerWindows does not resolve ok:true when peer2.send('merge-commit') returns false, and never sends merge-abort to already-committed peer1
  const docA = '10000000-0000-4000-8000-000000000001'
  const docB = '10000000-0000-4000-8000-000000000002'
  for (const mode of ['return-false', 'throw']) {
    const p1 = makeChild()
    const p2 = makeChild(msg => {
      if (msg.type === 'merge-commit') {
        if (mode === 'throw') throw new Error('broken pipe')
        return false
      }
      return true
    })
    const p3 = makeChild()
    const mergeTask = mergePeerWindows([p1, p2, p3], { requestId: `m-${mode}` })
    p1.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'merge-response', requestId: `m-${mode}`, ok: true, documents: [{ id: docA, name: 'A' }] })
    p2.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'merge-response', requestId: `m-${mode}`, ok: true, documents: [{ id: docB, name: 'B' }] })
    p3.emit('message', { channel: LOCAL_PEER_LIFECYCLE_CHANNEL, type: 'merge-response', requestId: `m-${mode}`, ok: true, documents: [] })
    const result = await mergeTask
    assert.equal(result.ok, false)
    assert.equal(result.partialCommit, true)
    assert.equal(p1.sent.some(m => m.type === 'merge-commit'), true)
    assert.equal(p1.sent.some(m => m.type === 'merge-abort'), false, 'committed peer1 must not receive late merge-abort')
    assert.equal(p3.sent.some(m => m.type === 'merge-abort'), true, 'uncommitted peer3 must receive merge-abort')
  }

  // 4. sanitizeHostSourceTransfer rejects control characters including CR/LF
  assert.equal(sanitizeHostSourceTransfer({ path: '/tmp/bad\r\npath.fd' }), null)
  assert.equal(sanitizeHostSourceTransfer({ path: '/tmp/bad\npath.fd' }), null)
  assert.equal(sanitizeHostSourceTransfer({ path: '/tmp/bad\tpath.fd' }), null)
  assert.ok(sanitizeHostSourceTransfer({ path: '/tmp/good.fd' }))
})

test('#7798.4 & #7970.4 keyboard-shortcuts platform dedupe, conflict removal, invalid override sync, macOS non-Latin, and New/Save suppression', () => {
  // 1. isSketchCommandBarShortcut validates platform modifier collisions
  assert.equal(isSketchCommandBarShortcut('Mod+Ctrl+K', 'darwin'), true)
  assert.equal(isSketchCommandBarShortcut('Mod+Ctrl+K', 'win32'), false)
  assert.equal(isSketchCommandBarShortcut('Mod+Ctrl+K', 'linux'), false)
  assert.equal(nativeAcceleratorFromShortcut('Mod+Ctrl+K', 'win32'), undefined)

  // 2. resolveNativeAccelerator clears conflicting default accelerator when another command claims it
  for (const platform of ['darwin', 'win32', 'linux']) {
    const overrides = { duplicate: 'Mod+A' }
    assert.equal(resolveNativeAccelerator('duplicate', 'CmdOrCtrl+D', { platform, shortcutOverrides: overrides }), 'CmdOrCtrl+A')
    assert.equal(resolveNativeAccelerator('select-all', 'CmdOrCtrl+A', { platform, shortcutOverrides: overrides }), undefined)
  }

  // 3. Invalid override string keeps menu and nativeShortcutRoute synchronized
  for (const platform of ['darwin', 'win32', 'linux']) {
    const mod = platform === 'darwin' ? { meta: true } : { control: true }
    const bad = { 'select-all': 'NotAValidCombo' }
    assert.equal(resolveNativeAccelerator('select-all', 'CmdOrCtrl+A', { platform, shortcutOverrides: bad }), 'CmdOrCtrl+A')
    const route = nativeShortcutRoute({ type: 'keyDown', key: 'a', code: 'KeyA', ...mod, alt: false, shift: false }, platform, 'figma', 'us-qwerty', false, bad)
    assert.deepEqual(route, { suppressMenu: false, consume: true, command: 'select-all' })
  }

  // 4. macOS non-Latin layout (Russian Cmd+Z -> key: 'я', code: 'KeyZ') suppresses native menu consistently with win32
  const ruMacDown = { type: 'keyDown', key: 'я', code: 'KeyZ', meta: true, control: false, alt: false, shift: false }
  assert.deepEqual(nativeShortcutRoute(ruMacDown, 'darwin'), { suppressMenu: true, consume: false })
  assert.deepEqual(nativeShortcutRoute({ ...ruMacDown, type: 'keyUp' }, 'darwin'), { suppressMenu: false, consume: false })

  // 5. #7970.4 Rebinding/unbinding File > New (Mod+N) and File > Save (Mod+S) suppresses native menu
  for (const platform of ['darwin', 'win32', 'linux']) {
    const mod = platform === 'darwin' ? { meta: true } : { control: true }
    const overrides = { new: 'Mod+Shift+N', save: '' }
    assert.deepEqual(
      nativeShortcutRoute({ type: 'keyDown', key: 'n', code: 'KeyN', ...mod, alt: false, shift: false }, platform, 'figma', 'us-qwerty', false, overrides),
      { suppressMenu: true, consume: false },
    )
    assert.deepEqual(
      nativeShortcutRoute({ type: 'keyDown', key: 's', code: 'KeyS', ...mod, alt: false, shift: false }, platform, 'figma', 'us-qwerty', false, overrides),
      { suppressMenu: true, consume: false },
    )
  }
})

test('#7798.5 isolated-session preserves long filename extension, case-insensitive MIME/protocol ext, and blocks Linux .exe save', async t => {
  const scratch = await makeScratch(t, 'fx-7798-iso-')
  const recovery = path.join(scratch, 'recovery')
  const assetsDir = path.join(scratch, 'assets')
  const outDir = path.join(scratch, 'out')
  await mkdir(recovery, { recursive: true })
  await mkdir(assetsDir, { recursive: true })
  await mkdir(outDir, { recursive: true })
  await writeFile(path.join(assetsDir, 'Upper.PNG'), Buffer.from([1, 2, 3, 4]))

  let protocolHandler = null
  const isolated = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
    webRequest: { onBeforeRequest() {} },
    protocol: { async handle(_scheme, handler) { protocolHandler = handler } },
  })
  const fakeWindow = {
    isDestroyed: () => false,
    webContents: { mainFrame: { url: 'design-app://app/' }, isDestroyed: () => false, send() {} },
  }
  const messages = []
  let nextSaveSelection = { canceled: true }
  const fakeDialog = {
    isAppDialogActive: () => true,
    showSaveDialog: async () => nextSaveSelection,
    showMessageBox: async (_w, opts) => { messages.push(opts); return { response: 0 } },
  }
  await configureIsolatedSession({
    isolated,
    appUrl: 'design-app://app/',
    csp: "default-src 'none'",
    mimeTypes: { '.png': 'image/png' },
    rendererRoot: scratch,
    sharedFontsRoot: scratch,
    offlineFontPackRoot: scratch,
    isAppResource: url => url.startsWith('design-app://app/'),
    resourcePath: async (root, url) => path.join(root, new URL(url).pathname.slice(1)),
    getWindow: () => fakeWindow,
    getLocale: () => 'en',
    desktopText,
    dialog: fakeDialog,
    recoveryDir: () => recovery,
    onProtocolFailure() {},
  })

  const emitDownload = ({ filename, mimeType = 'application/octet-stream', totalBytes = 16 }) => {
    let prevented = false
    let saveOptions = null
    let savePath = null
    const item = Object.assign(new EventEmitter(), {
      getFilename: () => filename,
      getMimeType: () => mimeType,
      getInitiatorOrigin: () => 'design-app://app',
      getURL: () => 'blob:design-app://app/11111111-1111-4111-8111-111111111111',
      getTotalBytes: () => totalBytes,
      getReceivedBytes: () => totalBytes,
      setSaveDialogOptions(opts) { saveOptions = opts },
      setSavePath(p) { savePath = p },
      cancel() {},
    })
    isolated.emit('will-download', { preventDefault() { prevented = true } }, item, fakeWindow.webContents)
    return { prevented, saveOptions, savePath, item }
  }

  // 1. 205-char filename + .png retains .png extension and is admitted
  const longPng = emitDownload({ filename: `${'A'.repeat(205)}.png` })
  assert.equal(longPng.prevented, false)
  assert.equal(longPng.saveOptions.defaultPath.length, 200)
  assert.ok(longPng.saveOptions.defaultPath.endsWith('.png'))

  // 2. Case-insensitive MIME with parameters ('Video/MP4; codecs=avc1') is admitted
  const mp4 = emitDownload({ filename: 'clip.mp4', mimeType: 'Video/MP4; codecs=avc1' })
  assert.equal(mp4.prevented, false)

  // 3. Linux app save dialog returning escaped-export.exe for a .png download is refused fail-closed
  const exeTarget = path.join(outDir, 'escaped-export.exe')
  nextSaveSelection = { canceled: false, filePath: exeTarget }
  await writeFile(longPng.savePath, 'PNG_BYTES')
  longPng.item.emit('done', {}, 'completed')
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(existsSync(exeTarget), false, 'Linux save dialog must never write .exe for .png download')
  assert.equal(existsSync(longPng.savePath), false, 'staged temp file must be cleaned up')

  // 4. design-app:// protocol serves uppercase /assets/Upper.PNG and rejects evil.toString
  const upperRes = await protocolHandler({ method: 'GET', url: 'design-app://app/assets/Upper.PNG' })
  assert.equal(upperRes.status, 200)
  assert.equal(upperRes.headers.get('content-type'), 'image/png')
  const protoRes = await protocolHandler({ method: 'GET', url: 'design-app://app/assets/evil.toString' })
  assert.equal(protoRes.status, 404)
})

// ============================================================================
// Issue #7811
// ============================================================================

test('#7811.1 local-codebase-host enforces custom maxFileBytes, distinguishes binary skip from truncation, serializes writes, and allows empty writes', async t => {
  const dir = await makeScratch(t, 'fx-7811-codebase-')
  await writeFile(path.join(dir, 'small.ts'), 'export const s = 1')
  await writeFile(path.join(dir, 'big.ts'), 'x'.repeat(150))
  const host = createLocalCodebaseHost({
    pickDirectory: async () => ({ canceled: false, filePaths: [dir] }),
    limits: { maxFileBytes: 100, maxTotalBytes: 200 },
  })
  const opened = await host.open()
  assert.equal(opened.status, 'ok')
  assert.deepEqual(opened.files.map(f => f.path), ['small.ts'])
  assert.equal(opened.truncated, true)

  // Concurrent writes on the same file are serialized without losing the latest update
  const fileId = opened.files[0].fileId
  const [w1, w2] = await Promise.all([
    host.write({ handle: opened.handle, fileId, content: 'export const s = 111' }),
    host.write({ handle: opened.handle, fileId, content: 'export const s = 222' }),
  ])
  assert.equal(w1.status, 'ok')
  assert.equal(w2.status, 'ok')
  assert.equal(await readFile(path.join(dir, 'small.ts'), 'utf8'), 'export const s = 222')

  // Saving empty file '' succeeds
  const emptyWrite = await host.write({ handle: opened.handle, fileId, content: '' })
  assert.equal(emptyWrite.status, 'ok')
  assert.equal(emptyWrite.bytes, 0)
  assert.equal(await readFile(path.join(dir, 'small.ts'), 'utf8'), '')

  // Binary .txt containing NUL byte increments skipped without setting truncated: true
  const binDir = await makeScratch(t, 'fx-7811-codebase-bin-')
  await writeFile(path.join(binDir, 'ok.ts'), 'export const ok = true')
  await writeFile(path.join(binDir, 'binary.txt'), Buffer.from([0x41, 0x00, 0x42]))
  const binHost = createLocalCodebaseHost({
    pickDirectory: async () => ({ canceled: false, filePaths: [binDir] }),
  })
  const binOpen = await binHost.open()
  assert.equal(binOpen.status, 'ok')
  assert.equal(binOpen.files.length, 1)
  assert.equal(binOpen.skipped, 1)
  assert.equal(binOpen.truncated, false)
})

test('#7811.2 make-kits-host bounds typography sizes, rejects unknown nested keys/controls/traversal, and activates makeId fallback', async t => {
  const dir = await makeScratch(t, 'fx-7811-kits-')
  const storePath = path.join(dir, 'kits.json')
  const baseKit = () => ({
    version: 1,
    id: 'kit-test-0001',
    name: 'Valid Kit',
    description: 'Clean',
    enabled: true,
    createdAt: 1,
    updatedAt: 2,
    library: {
      sourceDocumentName: 'Doc',
      extractedAt: 1,
      colors: [{ name: 'Primary', value: '#112233', count: 1 }],
      variables: [],
      styles: [],
      typography: { fonts: ['Inter'], sizes: [12, 14, 16] },
      components: [],
    },
    specs: [{ id: 's1', title: 'Spec', content: '# Body\nLine 2', tags: ['ui'] }],
    codebase: {
      rootName: 'app',
      packageName: 'app',
      packageVersion: '1.0.0',
      dependencies: [],
      devDependencies: [],
      scripts: [],
      components: [{ name: 'Btn', path: 'src/Btn.tsx', kind: 'react', exports: ['Btn'], props: ['label'] }],
      tokens: [{ name: '--c', value: '#fff', kind: 'color', files: ['src/tokens.css'] }],
      codeConnect: [],
      filesScanned: 1,
      bytesScanned: 10,
      skipped: 0,
      truncated: false,
    },
  })

  // 1. typography.sizes cap
  const tooManySizes = baseKit()
  tooManySizes.library.typography.sizes = Array.from({ length: 100 }, (_, i) => i + 1)
  assert.equal(normalizeStoredMakeKit(tooManySizes), null)

  // 2. Unknown nested keys rejected
  const extraLibKey = baseKit()
  extraLibKey.library.extra = 'bad'
  assert.equal(normalizeStoredMakeKit(extraLibKey), null)
  const extraCompKey = baseKit()
  extraCompKey.codebase.components[0].extra = 'bad'
  assert.equal(normalizeStoredMakeKit(extraCompKey), null)

  // 3. Control chars in name and traversal/NUL in path rejected
  const badName = baseKit()
  badName.name = 'Kit\u0000\nName'
  assert.equal(normalizeStoredMakeKit(badName), null)
  const badPath = baseKit()
  badPath.codebase.components[0].path = '../../etc/passwd\u0000'
  assert.equal(normalizeStoredMakeKit(badPath), null)
  const absPath = baseKit()
  absPath.codebase.components[0].path = '/etc/passwd'
  assert.equal(normalizeStoredMakeKit(absPath), null)

  // 4. save() makeId() fallback works when id is omitted
  const host = createMakeKitsHost({ storePath, makeId: () => 'generated-1234' })
  const withoutId = baseKit()
  delete withoutId.id
  const saved = await host.save({ kit: withoutId })
  assert.equal(saved.status, 'ok')
  assert.equal(saved.kit.id, 'kit-generated-1234')
})

test('#7811.3 attachment-media-host blocks symlink/oversized output, rejects dirs in whisper config, and accepts zero args', async t => {
  const dir = await makeScratch(t, 'fx-7811-media-')
  const secretFile = path.join(dir, 'secret.txt')
  await writeFile(secretFile, 'HOST_SECRET_LEAKED_VIA_SYMLINK')

  // 1. Zero-arg createAttachmentMediaHost() must not throw TypeError
  const defaultHost = createAttachmentMediaHost()
  assert.equal(defaultHost.status().status, 'ok')

  // 2. resolveLocalWhisperConfig must reject directories (/tmp)
  assert.equal(
    resolveLocalWhisperConfig({ env: { FUTUREOX_WHISPER_BIN: dir, FUTUREOX_WHISPER_MODEL: dir }, platform: process.platform }),
    null,
  )

  // 3. Symlink transcript output must fail closed without reading secret target
  const config = { binary: '/opt/fake/whisper', model: '/opt/fake/model.bin', engine: 'whisper-cpp' }
  const symlinkHost = createAttachmentMediaHost({
    resolveConfig: () => config,
    runCommand: async req => {
      const ofIndex = req.args.indexOf('-of')
      await symlink(secretFile, `${req.args[ofIndex + 1]}.txt`)
      return { ok: true }
    },
  })
  const symRes = await symlinkHost.transcribeAudio({ name: 'a.mp3', mimeType: 'audio/mpeg', bytes: new Uint8Array([1, 2]) })
  assert.equal(symRes.status, 'error')
  assert.equal(symRes.code, 'TRANSCRIBE_FAILED')
  assert.equal(JSON.stringify(symRes).includes('HOST_SECRET'), false)

  // 4. Oversized transcript output fails closed with TRANSCRIBE_LIMIT
  const bigHost = createAttachmentMediaHost({
    resolveConfig: () => config,
    runCommand: async req => {
      const ofIndex = req.args.indexOf('-of')
      await writeFile(`${req.args[ofIndex + 1]}.txt`, Buffer.alloc(1024 * 1024 + 32, 0x61))
      return { ok: true }
    },
  })
  const bigRes = await bigHost.transcribeAudio({ name: 'a.mp3', mimeType: 'audio/mpeg', bytes: new Uint8Array([1, 2]) })
  assert.equal(bigRes.status, 'error')
  assert.equal(bigRes.code, 'TRANSCRIBE_LIMIT')
})

test('#7811.4 recent-documents handles limit<=0, O_NOFOLLOW symlinks, and load()/clear() race', async t => {
  const dir = await makeScratch(t, 'fx-7811-recents-')

  // 1. sanitizeRecentDocuments(..., 0) returns []
  assert.deepEqual(sanitizeRecentDocuments(['/tmp/a.fig', '/tmp/b.fig'], 'linux', 0), [])
  assert.deepEqual(sanitizeRecentDocuments(['/tmp/a.fig'], 'linux', -2), [])

  // 2. readRecentDocuments refuses symlink targets
  const target = path.join(dir, 'target.json')
  const link = path.join(dir, 'link.json')
  await writeFile(target, JSON.stringify({ version: 1, paths: ['/tmp/sym.fig'] }))
  await symlink(target, link)
  const reported = []
  assert.deepEqual(await readRecentDocuments(link, 'linux', op => reported.push(op)), [])
  assert.deepEqual(reported, ['recent-documents-read'])

  // 3. load() racing with clear() must not resurrect cleared entries
  const storeFile = path.join(dir, 'recents.json')
  await writeFile(storeFile, JSON.stringify({ version: 1, paths: ['/tmp/old1.fig', '/tmp/old2.fig'] }))
  const store = new RecentDocumentsStore({ filePath: storeFile, platform: 'linux' })
  const loading = store.load()
  store.clear()
  const afterLoad = await loading
  assert.deepEqual(afterLoad, [])
  assert.deepEqual(store.list(), [])
  await store.flush()
})

test('#7811.5 offline-font-pack resolves uppercase/deep paths, ignores top-level extra files, and normalizes dot segments', async t => {
  const dir = await makeScratch(t, 'fx-7811-fonts-')
  const pubFonts = path.join(dir, 'public-fonts')
  const packDir = path.join(dir, 'pack')
  await mkdir(path.join(pubFonts, 'NotoSerifSC'), { recursive: true })
  await mkdir(path.join(pubFonts, 'myfont', 'static', 'hinted'), { recursive: true })
  await mkdir(path.join(pubFonts, 'roboto'), { recursive: true })
  await writeFile(path.join(pubFonts, 'extra.ttf'), 'top-level-stray')
  await writeFile(path.join(pubFonts, 'NotoSerifSC', 'Regular.ttf'), 'noto-serif-bytes')
  await writeFile(path.join(pubFonts, 'myfont', 'static', 'hinted', 'Bold.ttf'), 'deep-font-bytes')
  await writeFile(path.join(pubFonts, 'roboto', 'Regular.ttf'), 'roboto-bytes')

  // 1. isExtensionFontPath normalizes ./ segments
  assert.equal(isExtensionFontPath('fonts/./inter/Inter.ttf'), false)
  assert.equal(isExtensionFontPath('fonts/extra.ttf'), false)

  // 2. Staged pack resolves uppercase family, depth-4 path, and valid roboto despite top-level extra.ttf
  const manifest = await stageOfflineFontPack({ publicFontsDir: pubFonts, outputDir: packDir })
  assert.equal(manifest.entries.some(e => e.path === 'fonts/extra.ttf'), false)
  const upper = await resolveAuthenticatedOfflineFont({ offlineFontPackRoot: packDir, pathname: '/fonts/NotoSerifSC/Regular.ttf' })
  assert.equal(upper?.bytes.toString('utf8'), 'noto-serif-bytes')
  const deep = await resolveAuthenticatedOfflineFont({ offlineFontPackRoot: packDir, pathname: '/fonts/myfont/static/hinted/Bold.ttf' })
  assert.equal(deep?.bytes.toString('utf8'), 'deep-font-bytes')
  const roboto = await resolveAuthenticatedOfflineFont({ offlineFontPackRoot: packDir, pathname: '/fonts/roboto/Regular.ttf' })
  assert.equal(roboto?.bytes.toString('utf8'), 'roboto-bytes')
})

test('#7811.6 resident-document-codec releases stale nodeChunks on non-compressed json encodes', () => {
  const codec = new ResidentDocumentCodec(1024 * 1024)
  const doc = { name: 'doc', nodes: { n1: { id: 'n1', text: 'x'.repeat(2000) } } }
  const req = (sequence, base, d) => ({
    owner: 'owner-1',
    base,
    sequence,
    install: base === 0,
    fieldOrder: ['name', 'nodes'],
    nodeOrder: Object.keys(d.nodes),
    fields: [['name', d.name]],
    nodes: Object.entries(d.nodes),
  })
  const first = codec.encode(req(1, 0, doc), { compressThresholdBytes: 1 })
  assert.ok(Buffer.isBuffer(first.utf8))
  assert.ok(Array.isArray(codec.state.nodeChunks))
  const retainedWithChunks = codec.retainedBytes()

  const second = codec.encode(req(2, 1, { ...doc, name: 'doc-2' }))
  assert.equal(typeof second.json, 'string')
  assert.equal(codec.state.nodeChunks, null)
  assert.ok(codec.retainedBytes() < retainedWithChunks)
})

// ============================================================================
// Issue #7952
// ============================================================================

test('#7952.1 host-file-picker enforces filters in file mode and unifies reveal error code and locale', async t => {
  const dir = await makeScratch(t, 'fx-7952-picker-')
  const txtFile = path.join(dir, 'disallowed.txt')
  const pngFile = path.join(dir, 'allowed.png')
  await writeFile(txtFile, 'not a png')
  await writeFile(pngFile, 'png')
  let selected = txtFile
  let locale = 'zh-CN'
  const handlers = new Map()
  registerHostFilePicker({
    register: (name, handler) => handlers.set(name, handler),
    fileDialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [selected] }) },
    getWindow: () => ({}),
    getLocale: () => locale,
    getText: loc => desktopText[loc],
    record: value => value,
    cancelled: () => ({ status: 'cancelled' }),
    admitPickedFilePath: async raw => realpath(raw),
    shell: { showItemInFolder: () => {} },
  })

  // 1. File mode rejects disallowed.txt when filters restrict to png
  await assert.rejects(
    handlers.get('pick-files')({ filters: [{ name: 'PNG Images', extensions: ['png'] }] }),
    error => error.code === 'INVALID_FILE_TYPE',
  )
  // Wildcard filter and matching extension both succeed
  const wildcardOk = await handlers.get('pick-files')({ filters: [{ name: 'All', extensions: ['*'] }] })
  assert.equal(wildcardOk.status, 'ok')
  selected = pngFile
  const pngOk = await handlers.get('pick-files')({ filters: [{ name: 'PNG Images', extensions: ['png'] }] })
  assert.equal(pngOk.status, 'ok')

  // 2. Both reveal channels return identical error code and localized message
  const missingToken = '00000000-0000-4000-8000-000000000000'
  for (const loc of ['zh-CN', 'en']) {
    locale = loc
    const r1 = await handlers.get('reveal-picked-file')({ token: missingToken })
    const r2 = await handlers.get('picked-file-reveal')({ token: missingToken })
    assert.deepEqual(r2, r1)
    assert.equal(r1.code, 'PICKED_SOURCE_UNAVAILABLE')
    assert.equal(r1.message, desktopText[loc].pickSourceUnavailable)
  }
})

test('#7952.2 clipboard validates PNG headers/pixels on read and rejects invalid 3-char Figma Base64', async () => {
  const makeClipboard = map => ({
    read: async () => [{
      types: Object.keys(map),
      async getType(type) { return map[type] instanceof Blob ? map[type] : new Blob([map[type]]) },
    }],
  })
  const fakePng = Buffer.from('NOT_A_PNG_AT_ALL_0123456789')
  const nativeImage = { createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }) }) }

  // Non-PNG bytes in private PNG or image/png channels must not be admitted
  assert.deepEqual(
    await readDesignClipboard(makeClipboard({ 'web application/x-forma-png-v1': new Blob([fakePng]) }), 64 * 1024, nativeImage),
    {},
  )
  assert.deepEqual(
    await readDesignClipboard(makeClipboard({ 'image/png': new Blob([fakePng]) }), 64 * 1024, nativeImage),
    {},
  )

  // Invalid 3-char Base64 'AA=' in Figma HTML markers is rejected (falls back to plain HTML)
  const badFigmaHtml = '<!--(figmeta)AA=(/figmeta)--><!--(figma)AA=(/figma)-->'
  assert.deepEqual(
    await readDesignClipboard(makeClipboard({ 'text/html': badFigmaHtml }), 64 * 1024, nativeImage),
    { html: badFigmaHtml },
  )
})

test('#7952.3 applyWindowsShaderCacheFeatures fails closed on invalid values across all platforms and cpuOnly modes', () => {
  const commandLine = {
    getSwitchValue() { assert.fail('must not inspect switches on invalid value') },
    appendSwitch() { assert.fail('must not append switches on invalid value') },
  }
  for (const options of [
    { platform: 'darwin', cpuOnly: false },
    { platform: 'linux', cpuOnly: false },
    { platform: 'win32', cpuOnly: true },
    { platform: 'win32', cpuOnly: false },
  ]) {
    assert.throws(
      () => applyWindowsShaderCacheFeatures(commandLine, 'bogus_policy', options),
      TypeError,
    )
  }
})

test('#7952.4 skills-host load() validates SLUG_RE upfront and returns localized controlled messages without echoing raw input', async () => {
  const host = createDesignSkillsHost()
  const payload = `../../etc/passwd?secret=TOKEN_${'X'.repeat(200)}`
  const invalidEn = await host.load({ name: payload, locale: 'en' })
  assert.equal(invalidEn.status, 'error')
  assert.equal(invalidEn.code, 'INVALID_SKILL_NAME')
  assert.equal(invalidEn.message, 'Invalid skill name')
  assert.equal(invalidEn.message.includes('TOKEN_'), false)

  const invalidZh = await host.load({ name: payload, locale: 'zh-CN' })
  assert.equal(invalidZh.code, 'INVALID_SKILL_NAME')
  assert.equal(invalidZh.message, '技能名称不合法')

  const missingEn = await host.load({ name: 'nonexistent-skill', locale: 'en' })
  assert.equal(missingEn.code, 'SKILL_NOT_FOUND')
  assert.equal(missingEn.message, 'Skill not found')
  assert.equal(missingEn.message.includes('nonexistent-skill'), false)

  const missingZh = await host.load({ name: 'nonexistent-skill', locale: 'zh-CN' })
  assert.equal(missingZh.code, 'SKILL_NOT_FOUND')
  assert.equal(missingZh.message, '未找到技能')
})

test('#7952.5 workspace-sqlite-worker enforces identical 2048 nesting depth on both sides of 32 KiB', async t => {
  const codec = createWorkspaceSqliteCodec()
  t.after(() => codec.close())

  const makeNested = (depth, padBytes = 0) => {
    const pad = padBytes > 0 ? `"p":"${'a'.repeat(padBytes)}",` : ''
    return `{${pad}` + '"a":{' .repeat(depth - 1) + '}' .repeat(depth)
  }

  // Depth 2048 succeeds on both < 32 KiB and >= 32 KiB
  const smallOk = makeNested(2048, 0)
  const largeOk = makeNested(2048, 35_000)
  assert.ok(Buffer.byteLength(smallOk, 'utf8') < 32 * 1024)
  assert.ok(Buffer.byteLength(largeOk, 'utf8') >= 32 * 1024)
  assert.ok((await codec.encodeRequest('ok-small', 'workspace.commit', { documentJson: smallOk })).wireBytes > 0)
  assert.ok((await codec.encodeRequest('ok-large', 'workspace.commit', { documentJson: largeOk })).wireBytes > 0)

  // Depth 2049 is rejected identically on both < 32 KiB and >= 32 KiB
  const smallTooDeep = makeNested(2049, 0)
  const largeTooDeep = makeNested(2049, 35_000)
  assert.ok(Buffer.byteLength(smallTooDeep, 'utf8') < 32 * 1024)
  assert.ok(Buffer.byteLength(largeTooDeep, 'utf8') >= 32 * 1024)
  await assert.rejects(
    codec.encodeRequest('bad-small', 'workspace.commit', { documentJson: smallTooDeep }),
    /Invalid document/,
  )
  await assert.rejects(
    codec.encodeRequest('bad-large', 'workspace.commit', { documentJson: largeTooDeep }),
    /Invalid document/,
  )
})

// ============================================================================
// Issue #7970
// ============================================================================

test('#7970.1 diagnosticFileAdapter.write preserves folded fatal crash journal records', async t => {
  const dir = await makeScratch(t, 'fx-7970-diag-')
  const adapter = diagnosticFileAdapter(dir)
  await adapter.write(JSON.stringify({
    schema: 1,
    dropped: 0,
    records: [{ time: 100, severity: 'error', component: 'storage', code: 'STORAGE_ERROR' }],
  }))
  const pendingPath = path.join(dir, '.local-errors-v1.pending.json')
  await writeFile(pendingPath, JSON.stringify({
    schema: 1,
    dropped: 0,
    records: [{ time: 150, severity: 'error', component: 'desktop', code: 'GPU_CRASHED' }],
  }), { mode: 0o600 })

  const before = JSON.parse(await adapter.read())
  assert.deepEqual(before.records.map(r => r.code), ['STORAGE_ERROR', 'GPU_CRASHED'])

  await adapter.write(JSON.stringify({
    schema: 1,
    dropped: 0,
    records: [{ time: 200, severity: 'error', component: 'runtime', code: 'TIMEOUT' }],
  }))

  assert.equal(existsSync(pendingPath), false)
  const after = JSON.parse(await adapter.read())
  assert.deepEqual(after.records.map(r => r.code), ['TIMEOUT', 'GPU_CRASHED'])
})

test('#7970.2 font-fallbacks ignores leading ASCII digits/punctuation for script classification and rejects .. in HOME', () => {
  assert.equal(windowsFallbackFamiliesForText('中文标题')[0], 'Microsoft YaHei UI')
  assert.equal(windowsFallbackFamiliesForText('1. 中文标题')[0], 'Microsoft YaHei UI')
  assert.equal(windowsFallbackFamiliesForText('(日本語)')[0], 'Microsoft YaHei UI')
  assert.equal(windowsFallbackFamiliesForText('(こんにちは)')[0], 'Yu Gothic UI')
  assert.equal(windowsFallbackFamiliesForText('[🚀]')[0], 'Segoe UI Emoji')
  assert.equal(windowsFallbackFamiliesForText('Hello')[0], 'Segoe UI')

  const macClean = JSON.parse(platformFontFallbackSpec({ platform: 'darwin', env: {} }))
  const macTraversal = JSON.parse(platformFontFallbackSpec({ platform: 'darwin', env: { HOME: '/Users/alice/../../etc' } }))
  assert.deepEqual(macTraversal.dirs, macClean.dirs)

  const linuxClean = JSON.parse(platformFontFallbackSpec({ platform: 'linux', env: {} }))
  const linuxTraversal = JSON.parse(platformFontFallbackSpec({ platform: 'linux', env: { HOME: '/home/alice/../../etc' } }))
  assert.deepEqual(linuxTraversal.dirs, linuxClean.dirs)
})

test('#7970.3 writeHostErrorLogExport rejects relative paths, NUL bytes, .. traversal, and symlinked ancestor directories', async t => {
  const dir = await makeScratch(t, 'fx-7970-hostlog-')
  const outside = path.join(dir, 'outside')
  const sub = path.join(dir, 'sub')
  await mkdir(outside, { recursive: true })
  await mkdir(sub, { recursive: true })
  const linkDir = path.join(dir, 'link-dir')
  await symlink(outside, linkDir)

  const payload = JSON.stringify({
    schema: 1,
    dropped: 0,
    entries: [{ time: 100, severity: 'error', operation: 'window-open', suppressed: 0 }],
  })

  await assert.rejects(writeHostErrorLogExport('relative/out.json', payload, 1000), /Invalid/)
  await assert.rejects(writeHostErrorLogExport(`${dir}/bad\0.json`, payload, 1000), /Invalid/)
  await assert.rejects(writeHostErrorLogExport(`${sub}/../via-dotdot.json`, payload, 1000), /Unsafe/)
  await assert.rejects(writeHostErrorLogExport(path.join(linkDir, 'via-link.json'), payload, 1000), /Unsafe/)
  assert.equal(existsSync(path.join(outside, 'via-link.json')), false)

  // Valid canonical path succeeds
  const valid = path.join(sub, 'valid.json')
  const exported = await writeHostErrorLogExport(valid, payload, 1000)
  assert.equal(exported.exportedAt, 1000)
  assert.equal(existsSync(valid), true)
})
