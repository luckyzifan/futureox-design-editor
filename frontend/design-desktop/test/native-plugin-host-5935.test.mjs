import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { NATIVE_PLUGIN_SCHEMA, nativePlatformKey } from '../src/native-plugin-host.mjs'
import { createPluginDirectoryHost } from '../src/plugin-package.mjs'

const platformKey = nativePlatformKey()
const posix = { skip: process.platform === 'win32' || !platformKey ? 'POSIX native plugin fixture' : false }

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function buildZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, value] of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value)
    const crc = crc32(data)
    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc >>> 0, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(local, 30)
    locals.push(local, data)
    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc >>> 0, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset >>> 0, 42)
    nameBuf.copy(central, 46)
    centrals.push(central)
    offset += local.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(directory.length, 12)
  eocd.writeUInt32LE(offset >>> 0, 16)
  return Buffer.concat([...locals, directory, eocd])
}

function v2Script() {
  return `#!/usr/bin/env node
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
let waiting = null
const queue = []
function request(id, method, params) {
  return new Promise(resolve => {
    const send = () => {
      waiting = { id, resolve }
      process.stdout.write(JSON.stringify({ type: 'host-request', id, method, params }) + '\\n')
    }
    if (waiting) queue.push(send)
    else send()
  })
}
async function run(context) {
  const input = context.input || {}
  const results = {}
  if (input.envProtocol) results.envProtocol = process.env.FUTUREOX_NATIVE_PROTOCOL
  if (input.storageSize) results.storage = await request('s1', 'storage.set', { key: 'big', value: 'x'.repeat(input.storageSize) })
  if (input.uiSize) {
    const html = '<p>' + 'a'.repeat(input.uiSize - 7) + '</p>'
    results.ui = await request('u1', 'ui.open', { html, width: 300, height: 200 })
  }
  if (input.finalSize) results.blob = 'x'.repeat(input.finalSize)
  if (input.readPage) results.read = await request('d1', 'document.read', input.readPage)
  const line = JSON.stringify({ type: 'result', protocol: 2, ok: true, messages: [], result: results }) + '\\n'
  process.stdout.write(line, () => process.exit(0))
}
rl.on('line', line => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (message.type === 'host-response' && waiting) {
    const current = waiting
    waiting = null
    current.resolve(message)
    const next = queue.shift()
    if (next) next()
    return
  }
  if (message.protocol === 2) void run(message)
})
`
}

function v2Manifest(id, permissions) {
  return {
    schema: NATIVE_PLUGIN_SCHEMA,
    id,
    name: 'Native 5935',
    version: '1.0.0',
    protocol: 2,
    executables: { [platformKey]: 'bin/native' },
    permissions,
  }
}

function makeV2Plugin(root, manifest) {
  const directory = path.join(root, 'V2.nativeplugin')
  mkdirSync(path.join(directory, 'bin'), { recursive: true })
  writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest))
  const executable = path.join(directory, 'bin', 'native')
  writeFileSync(executable, v2Script(), { mode: 0o755 })
  chmodSync(executable, 0o755)
  return { directory, bytes: readFileSync(executable) }
}

function writePolicy(file, manifest, bytes, { permissions = manifest.permissions, timeoutMs } = {}) {
  writeFileSync(file, JSON.stringify({
    version: 1,
    plugins: {
      [manifest.id]: {
        enabled: true,
        platforms: {
          [platformKey]: {
            sha256: sha256(bytes),
            permissions,
            ...(timeoutMs === undefined ? {} : { timeoutMs }),
          },
        },
      },
    },
  }))
}

test('#5935 v2 native plugins receive FUTUREOX_NATIVE_PROTOCOL matching the negotiated protocol', posix, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-env-5935-'))
  try {
    const manifest = v2Manifest('com.example.native.env5935', ['notify'])
    const plugin = makeV2Plugin(root, manifest)
    const policyPath = path.join(root, 'policy.json')
    writePolicy(policyPath, manifest, plugin.bytes)
    const host = createPluginDirectoryHost({ nativePolicyPath: policyPath })
    const opened = await host.take(plugin.directory)
    const ran = await host.runNative(opened.grant, { envProtocol: true })
    assert.equal(ran.result.envProtocol, '2')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('#5935 v2 RPC frame budget allows documented storage.set and ui.open sizes under default output limit', posix, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-budget-5935-'))
  try {
    const manifest = v2Manifest('com.example.native.budget5935', ['notify', 'storage', 'ui'])
    const plugin = makeV2Plugin(root, manifest)
    const policyPath = path.join(root, 'policy.json')
    const storagePath = path.join(root, 'native-plugin-storage.json')
    writePolicy(policyPath, manifest, plugin.bytes, { permissions: ['notify', 'storage', 'ui'] })
    const host = createPluginDirectoryHost({ nativePolicyPath: policyPath, nativeStoragePath: storagePath })
    const opened = await host.take(plugin.directory)
    const storageSize = 120 * 1024
    const uiSize = 512 * 1024 - 16
    let uiHtmlLength = 0
    const ran = await host.runNative(opened.grant, { storageSize, uiSize }, {
      hostRequest: async (method, params) => {
        if (method !== 'ui.open') throw new Error('Unexpected host request')
        uiHtmlLength = params.html.length
        return { opened: true }
      },
    })
    assert.deepEqual(ran.result.storage, { type: 'host-response', id: 's1', ok: true, result: { saved: true } })
    assert.deepEqual(ran.result.ui, { type: 'host-response', id: 'u1', ok: true, result: { opened: true } })
    assert.equal(uiHtmlLength, uiSize)
    const storage = JSON.parse(readFileSync(storagePath, 'utf8'))
    assert.equal(storage.plugins[manifest.id].entries[0].key, 'big')
    assert.equal(storage.plugins[manifest.id].entries[0].value.length, storageSize)

    // The cumulative final output guard still rejects oversized v2 results.
    await assert.rejects(
      () => host.runNative(opened.grant, { finalSize: 70 * 1024 }),
      error => error.code === 'NATIVE_OUTPUT_LIMIT',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('#5935 v2 host RPC preserves structured non-NATIVE error codes such as PAGE_NOT_FOUND', posix, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-page-5935-'))
  try {
    const manifest = v2Manifest('com.example.native.page5935', ['notify', 'document.read'])
    const plugin = makeV2Plugin(root, manifest)
    const policyPath = path.join(root, 'policy.json')
    writePolicy(policyPath, manifest, plugin.bytes, { permissions: ['notify', 'document.read'] })
    const host = createPluginDirectoryHost({ nativePolicyPath: policyPath })
    const opened = await host.take(plugin.directory)
    const ran = await host.runNative(opened.grant, { readPage: { pageId: 'missing-page' } }, {
      hostRequest: async () => {
        throw Object.assign(new Error('Native plugin page not found'), { code: 'PAGE_NOT_FOUND' })
      },
    })
    assert.equal(ran.result.read.ok, false)
    assert.equal(ran.result.read.code, 'PAGE_NOT_FOUND')
    assert.match(ran.result.read.error, /page not found/i)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('#5935 desktop IPC forwards structured PAGE_NOT_FOUND host responses to v2 plugins', posix, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-ipc-page-5935-'))
  try {
    const manifest = v2Manifest('com.example.native.ipcpage5935', ['notify', 'document.read'])
    const pluginsRoot = path.join(root, 'plugins')
    mkdirSync(pluginsRoot, { recursive: true })
    const plugin = makeV2Plugin(pluginsRoot, manifest)
    const policyPath = path.join(root, 'native-plugin-policy.json')
    writePolicy(policyPath, manifest, plugin.bytes, { permissions: ['notify', 'document.read'] })
    const handlers = new Map()
    const sent = []
    const win = { isDestroyed: () => false, webContents: { send: (channel, value) => sent.push({ channel, value }) } }
    const host = createDesktopPluginHost({
      app: { getPath: () => root },
      BrowserWindow: class {},
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      ipcMain: { on() {}, handle() {} },
      session: {},
      here: root,
      register: (name, fn) => handlers.set(name, fn),
      sqliteCodec: null,
      getBackend: () => ({ request: async () => [] }),
      getWindow: () => win,
      getProfileRoot: () => root,
      getInterfaceLocale: () => 'en',
      isRendererReady: () => true,
      isClosingOrQuitting: () => false,
      isQuitRequested: () => false,
      rebuildApplicationMenu: () => {},
      sendCommand: () => {},
    })
    try {
      const listed = await handlers.get('plugins-list')(undefined)
      const grant = listed.plugins[0].grant
      const pending = handlers.get('plugins-native-run')({ grant, input: { readPage: { pageId: 'missing-page' } } })
      await new Promise(resolve => {
        const wait = () => sent.some(item => item.channel === 'design-desktop:native-plugin-host-request') ? resolve() : setTimeout(wait, 5)
        wait()
      })
      const request = sent.find(item => item.channel === 'design-desktop:native-plugin-host-request').value
      const responded = await handlers.get('plugins-native-host-response')({
        token: request.token, id: request.id, ok: false, code: 'PAGE_NOT_FOUND', error: 'Native plugin page not found',
      })
      assert.equal(responded.status, 'ok')
      const ran = await pending
      assert.equal(ran.status, 'ok')
      assert.equal(ran.result.read.code, 'PAGE_NOT_FOUND')
    } finally {
      host.onWindowClosed()
      await host.closeWatcher()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function makeHost(root, selection) {
  const handlers = new Map()
  const current = { selection }
  const win = { isDestroyed: () => false, webContents: { send() {} } }
  const host = createDesktopPluginHost({
    app: { getPath: () => root },
    BrowserWindow: class {},
    dialog: {
      showOpenDialog: async () => current.selection
        ? { canceled: false, filePaths: [current.selection] }
        : { canceled: true, filePaths: [] },
    },
    ipcMain: { on() {}, handle() {} },
    session: {},
    here: root,
    register: (name, fn) => handlers.set(name, fn),
    sqliteCodec: null,
    getBackend: () => ({ request: async () => [] }),
    getWindow: () => win,
    getProfileRoot: () => root,
    getInterfaceLocale: () => 'en',
    isRendererReady: () => true,
    isClosingOrQuitting: () => false,
    isQuitRequested: () => false,
    rebuildApplicationMenu: () => {},
    sendCommand: () => {},
  })
  return { host, handlers, current }
}

test('#5935 cross-platform .nativeplugin folder and archive imports report explicit platform mismatch', posix, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-platform-5935-'))
  const otherPlatform = platformKey === 'linux-x64' ? 'darwin-arm64' : 'linux-x64'
  const manifest = {
    schema: NATIVE_PLUGIN_SCHEMA,
    id: 'com.example.native.platform5935',
    name: 'Other Platform',
    version: '1.0.0',
    executables: { [otherPlatform]: 'bin/native' },
    permissions: ['notify'],
  }
  try {
    const sourceRoot = path.join(root, 'source')
    const sourceFolder = path.join(sourceRoot, 'Other Platform.nativeplugin')
    mkdirSync(path.join(sourceFolder, 'bin'), { recursive: true })
    writeFileSync(path.join(sourceFolder, 'manifest.json'), JSON.stringify(manifest))
    const executable = path.join(sourceFolder, 'bin', 'native')
    writeFileSync(executable, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    chmodSync(executable, 0o755)
    const folderState = makeHost(root, sourceFolder)
    try {
      await assert.rejects(
        () => folderState.handlers.get('plugins-pick')(),
        error => error.code === 'PLUGIN_INSTALL_PLATFORM_UNSUPPORTED' && /platform/i.test(error.message),
      )
    } finally {
      folderState.host.onWindowClosed()
      await folderState.host.closeWatcher()
    }
    assert.equal(existsSync(path.join(root, 'plugins')), false)

    const archive = path.join(root, 'Other Platform.nativeplugin')
    writeFileSync(archive, buildZip([
      ['Other Platform.nativeplugin/manifest.json', JSON.stringify(manifest)],
      ['Other Platform.nativeplugin/bin/native', '#!/bin/sh\nexit 0\n'],
    ]))
    const archiveState = makeHost(root, archive)
    try {
      await assert.rejects(
        () => archiveState.handlers.get('plugins-pick-archive')(),
        error => error.code === 'PLUGIN_INSTALL_PLATFORM_UNSUPPORTED' && /platform/i.test(error.message),
      )
    } finally {
      archiveState.host.onWindowClosed()
      await archiveState.host.closeWatcher()
    }
    assert.deepEqual((existsSync(root) ? readdirSync(root) : []).filter(name => name.startsWith('.plugin-install-')), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
