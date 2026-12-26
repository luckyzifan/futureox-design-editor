import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { windowsPlugin } from './fixtures/windows-plugin.mjs'
import { crc32 } from 'node:zlib'
import {
  NATIVE_PLUGIN_SCHEMA, runNativePlugin, isNativePluginManifestObject, nativePlatformKey, parseNativePluginManifest, parseNativePluginManifestValue,
} from '../src/native-plugin-host.mjs'
import { createPluginDirectoryHost, scanDeclaredPlugins } from '../src/plugin-package.mjs'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'

const platformKey = nativePlatformKey()

function buildZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data)
    const crc = crc32(data)
    const local = Buffer.alloc(30 + name.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc >>> 0, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    name.copy(local, 30)
    locals.push(local, data)
    const central = Buffer.alloc(46 + name.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc >>> 0, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset >>> 0, 42)
    name.copy(central, 46)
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

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function executableScript() {
  if (process.platform === 'win32') return windowsPlugin()
  return `#!/usr/bin/env node
let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => { input += chunk })
process.stdin.on('end', () => {
  const request = JSON.parse(input)
  const mode = request.input && request.input.mode
  if (mode === 'slow') {
    setTimeout(() => process.stdout.write(JSON.stringify({ protocol: 1, ok: true })), 3000)
    return
  }
  if (mode === 'hold') {
    require('node:fs').writeFileSync(request.input.pidFile, String(process.pid))
    setInterval(() => {}, 1000)
    return
  }
  if (mode === 'bad') { process.stdout.write('not json'); return }
  if (mode === 'exit') { process.exit(2) }
  if (mode === 'huge') { process.stdout.write('x'.repeat(2000)); return }
  if (mode === 'bad-permission') {
    process.stdout.write(JSON.stringify({ protocol: 1, ok: true, messages: [{ type: 'write-file', text: 'no' }] }))
    return
  }
  const messages = mode === 'notify' || request.input.command === 'notify'
    ? [{ type: 'notify', text: 'native:' + request.plugin.id + ':' + (request.input.command || 'run') }]
    : []
  process.stdout.write(JSON.stringify({
    protocol: 1,
    ok: true,
    messages,
    result: { echo: request.input, plugin: request.plugin, host: request.host, env: process.env.FUTUREOX_NATIVE_PLUGIN_ID || '' },
  }))
})
`
}

function nativeManifest(overrides = {}) {
  return {
    schema: NATIVE_PLUGIN_SCHEMA,
    id: 'com.example.native.echo',
    name: 'Native Echo',
    version: '1.2.3',
    executables: { [platformKey || 'linux-x64']: process.platform === 'win32' ? 'bin/native.exe' : 'bin/native' },
    permissions: ['notify'],
    ...overrides,
  }
}

function makePlugin(root, { manifest = nativeManifest(), script = executableScript(), executable = process.platform === 'win32' ? 'bin/native.exe' : 'bin/native' } = {}) {
  const directory = path.join(root, 'Native Echo.nativeplugin')
  mkdirSync(path.dirname(path.join(directory, executable)), { recursive: true })
  writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest))
  const executablePath = path.join(directory, executable)
  writeFileSync(executablePath, script, { mode: 0o700 })
  if (process.platform !== 'win32') chmodSync(executablePath, 0o755)
  return { directory, executablePath, manifest, bytes: readFileSync(executablePath) }
}

function writePolicy(file, manifest, bytes, { permissions = ['notify'], signature, timeoutMs, maxOutputBytes, enabled = true, platform = platformKey } = {}) {
  const platformPolicy = {
    sha256: sha256(bytes),
    permissions,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(maxOutputBytes === undefined ? {} : { maxOutputBytes }),
    ...(signature ? { signature } : {}),
  }
  const policy = {
    version: 1,
    plugins: {
      [manifest.id]: { enabled, platforms: { [platform || 'linux-x64']: platformPolicy } },
    },
  }
  writeFileSync(file, JSON.stringify(policy))
}

function signExecutable(bytes) {
  const keys = generateKeyPairSync('ed25519')
  const publicKeySpkiBase64 = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const signatureBase64 = sign(null, bytes, keys.privateKey).toString('base64')
  return { algorithm: 'ed25519', publicKeySpkiBase64, signatureBase64 }
}

test('native CLI plugin manifests validate schema, portable executables and permissions', () => {
  const parsed = parseNativePluginManifest(JSON.stringify(nativeManifest({ executables: { 'linux-x64': '.\\bin\\native' } })))
  assert.equal(parsed.native, true)
  assert.equal(parsed.id, 'com.example.native.echo')
  assert.equal(parsed.version, '1.2.3')
  assert.deepEqual(parsed.permissions, ['notify'])
  assert.equal(isNativePluginManifestObject(parsed), false)
  assert.equal(isNativePluginManifestObject(nativeManifest()), true)

  for (const bad of [
    nativeManifest({ schema: 'futureox.native-plugin@2' }),
    nativeManifest({ id: '__proto__' }),
    nativeManifest({ id: 'futureox.local.folder:oops' }),
    nativeManifest({ permissions: ['write-file'] }),
    nativeManifest({ executables: {} }),
    nativeManifest({ executables: { 'linux-x64': '../escape' } }),
    nativeManifest({ executables: { 'linux-x64': '/bin/sh' } }),
    nativeManifest({ executables: { 'freebsd-x64': 'bin/native' } }),
    { ...nativeManifest(), executables: JSON.parse('{"darwin-arm64":"bin/a","__proto__":"bin/b"}') },
  ]) {
    assert.throws(() => parseNativePluginManifestValue(bad))
  }
  assert.throws(() => parseNativePluginManifest(JSON.stringify(nativeManifest()), { manifestPath: 'Contents/Sketch/other.json' }))
})

test('native CLI plugins are scanned and run only with host-policy digest, signature and permissions', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-plugin-'))
  try {
    const pluginsRoot = path.join(root, 'plugins')
    mkdirSync(pluginsRoot)
    const plugin = makePlugin(pluginsRoot)
    const scanned = await scanDeclaredPlugins(pluginsRoot)
    assert.equal(scanned.plugins.length, 1)
    assert.equal(scanned.plugins[0].native, true)
    assert.deepEqual(scanned.plugins[0].nativePlatforms, [platformKey])

    const policyPath = path.join(root, 'native-plugin-policy.json')
    const host = createPluginDirectoryHost({ nativePolicyPath: policyPath })
    const [enabled] = host.enableDeclared(scanned.plugins)
    assert.equal(enabled.native, true)
    await assert.rejects(() => host.runNative(enabled.grant, {}), error => error.code === 'NATIVE_POLICY_DENIED')
    assert.throws(() => host.exec(enabled.grant, { file: 'bin/native', args: [] }), error => error.code === 'PLUGIN_GRANT')

    writePolicy(policyPath, plugin.manifest, plugin.bytes, { permissions: ['notify'] })
    const ran = await host.runNative(enabled.grant, { command: 'notify' })
    assert.deepEqual(ran.messages, [{ type: 'notify', text: 'native:com.example.native.echo:notify' }])
    assert.equal(ran.result.echo.command, 'notify')
    assert.equal(ran.result.env, plugin.manifest.id)
    if (process.platform !== 'win32') {
      await assert.rejects(host.runNative(enabled.grant, { mode: 'notify', command: 'a\u202eb' }), { code: 'NATIVE_PROTOCOL_ERROR' })
    }
    await assert.rejects(runNativePlugin({
      manifest: { ...plugin.manifest, permissions: null }, executableName: path.basename(plugin.executablePath),
      executableBytes: plugin.bytes, policyPath,
    }), { code: 'NATIVE_PERMISSION_DENIED' })

    // Host policy narrows manifest permissions: undeclared manifest permission cannot be used.
    const noDeclared = { ...plugin.manifest, permissions: [] }
    const noDeclareRoot = mkdtempSync(path.join(tmpdir(), 'futureox-native-plugin-noperm-'))
    try {
      const noDeclare = makePlugin(noDeclareRoot, { manifest: noDeclared })
      const noDeclareHost = createPluginDirectoryHost({ nativePolicyPath: policyPath })
      const opened = await noDeclareHost.take(noDeclare.directory)
      writePolicy(policyPath, noDeclare.manifest, noDeclare.bytes, { permissions: ['notify'] })
      await assert.rejects(() => noDeclareHost.runNative(opened.grant, { command: 'notify' }), error => error.code === 'NATIVE_PERMISSION_DENIED')
    } finally { rmSync(noDeclareRoot, { recursive: true, force: true }) }

    // Signature verified against host-policy public key; tampering denies.
    const signature = signExecutable(plugin.bytes)
    writePolicy(policyPath, plugin.manifest, plugin.bytes, { signature })
    const signed = await host.runNative(enabled.grant, {})
    assert.deepEqual(signed.messages, [])
    writePolicy(policyPath, { ...plugin.manifest, id: 'com.example.native.tampered' }, plugin.bytes, { signature: { ...signature, signatureBase64: Buffer.from(signature.signatureBase64, 'base64').fill(0).toString('base64') } })
    const tamperedRoot = mkdtempSync(path.join(tmpdir(), 'futureox-native-plugin-tamper-'))
    try {
      const signedManifest = { ...plugin.manifest, id: 'com.example.native.tampered' }
      const tamper = makePlugin(tamperedRoot, { manifest: signedManifest })
      const tamperHost = createPluginDirectoryHost({ nativePolicyPath: policyPath })
      const opened = await tamperHost.take(tamper.directory)
      await assert.rejects(() => tamperHost.runNative(opened.grant, {}), error => error.code === 'NATIVE_SIGNATURE_DENIED' || error.code === 'NATIVE_DIGEST_MISMATCH')
    } finally { rmSync(tamperedRoot, { recursive: true, force: true }) }

    // Digest mismatch, disabled policy, protocol errors, limits and exit status all fail closed.
    writePolicy(policyPath, plugin.manifest, plugin.bytes, { enabled: false })
    await assert.rejects(() => host.runNative(enabled.grant, {}), error => error.code === 'NATIVE_POLICY_DENIED')
    writePolicy(policyPath, plugin.manifest, plugin.bytes, { timeoutMs: 100, maxOutputBytes: 256 })
    await assert.rejects(() => host.runNative(enabled.grant, { mode: 'slow' }), error => error.code === 'NATIVE_TIMEOUT')
    writePolicy(policyPath, plugin.manifest, plugin.bytes, { maxOutputBytes: 256 })
    await assert.rejects(() => host.runNative(enabled.grant, { mode: 'huge' }), error => error.code === 'NATIVE_OUTPUT_LIMIT')
    await assert.rejects(() => host.runNative(enabled.grant, { mode: 'bad' }), error => error.code === 'NATIVE_PROTOCOL_ERROR')
    await assert.rejects(() => host.runNative(enabled.grant, { mode: 'bad-permission' }), error => error.code === 'NATIVE_PROTOCOL_ERROR')
    await assert.rejects(() => host.runNative(enabled.grant, { mode: 'exit' }), error => error.code === 'NATIVE_PLUGIN_FAILED')
    await assert.rejects(() => host.runNative(enabled.grant, { text: 'x'.repeat(70_000) }), error => error.code === 'NATIVE_INPUT_LIMIT')

    const tamperedPolicy = path.join(root, 'tampered-policy.json')
    writeFileSync(tamperedPolicy, JSON.stringify({
      version: 1,
      plugins: { [plugin.manifest.id]: { enabled: true, platforms: { [platformKey]: { sha256: '0'.repeat(64), permissions: ['notify'] } } } },
    }))
    const mismatchHost = createPluginDirectoryHost({ nativePolicyPath: tamperedPolicy })
    const picked = await mismatchHost.take(plugin.directory)
    await assert.rejects(() => mismatchHost.runNative(picked.grant, {}), error => error.code === 'NATIVE_DIGEST_MISMATCH')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('native CLI plugins load from .nativeplugin archives and reject missing executables', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-archive-'))
  try {
    const manifest = nativeManifest()
    const executable = executableScript()
    const archive = path.join(root, 'Native Echo.nativeplugin')
    writeFileSync(archive, buildZip([
      { name: 'Native Echo.nativeplugin/manifest.json', data: JSON.stringify(manifest) },
      { name: `Native Echo.nativeplugin/${manifest.executables[platformKey]}`, data: executable },
    ]))
    const policyPath = path.join(root, 'policy.json')
    const host = createPluginDirectoryHost({ nativePolicyPath: policyPath })
    const opened = await host.takeArchive(archive)
    assert.equal(opened.native, true)
    writePolicy(policyPath, manifest, Buffer.from(executable))
    const result = await host.runNative(opened.grant, { command: 'notify' })
    assert.deepEqual(result.messages, [{ type: 'notify', text: 'native:com.example.native.echo:notify' }])

    const broken = path.join(root, 'Broken.nativeplugin')
    writeFileSync(broken, buildZip([
      { name: 'Broken.nativeplugin/manifest.json', data: JSON.stringify({ ...manifest, id: 'com.example.native.broken' }) },
    ]))
    await assert.rejects(() => createPluginDirectoryHost({ nativePolicyPath: policyPath }).takeArchive(broken), /missing a declared executable/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('desktop IPC exposes native plugin catalog metadata and requires a narrowly shaped run request', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-ipc-'))
  try {
    const pluginsRoot = path.join(root, 'plugins')
    mkdirSync(pluginsRoot)
    const plugin = makePlugin(pluginsRoot)
    writePolicy(path.join(root, 'native-plugin-policy.json'), plugin.manifest, plugin.bytes)
    const handlers = new Map()
    const desktopHost = createDesktopPluginHost({
      app: { getPath: () => root },
      BrowserWindow: class {},
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      ipcMain: { on() {}, handle() {} },
      session: {},
      here: root,
      register: (name, fn) => handlers.set(name, fn),
      sqliteCodec: null,
      getBackend: () => ({ request: async () => [] }),
      getWindow: () => ({ isDestroyed: () => false, webContents: { send() {} } }),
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
      assert.equal(listed.status, 'ok')
      assert.equal(listed.plugins.length, 1)
      assert.equal(listed.plugins[0].native, true)
      assert.deepEqual(listed.plugins[0].nativePlatforms, [platformKey])
      const grant = listed.plugins[0].grant
      const ran = await handlers.get('plugins-native-run')({ grant, input: { command: 'notify' } })
      assert.equal(ran.status, 'ok')
      assert.deepEqual(ran.messages, [{ type: 'notify', text: 'native:com.example.native.echo:notify' }])
      await assert.rejects(() => handlers.get('plugins-native-run')({ grant, input: {}, extra: true }), /Invalid desktop request/)
      await assert.rejects(() => handlers.get('plugins-native-run')({ input: {} }), /Invalid native plugin grant/)
    } finally {
      desktopHost.onWindowClosed()
      await desktopHost.closeWatcher()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function v2Script() {
  if (process.platform === 'win32') return windowsPlugin()
  return `#!/usr/bin/env node
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
let waiting = null
const queue = []
const events = []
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
  const requests = Array.isArray(context.input && context.input.requests) ? context.input.requests : []
  const results = {}
  for (const item of requests) {
    results[item.id] = await request(item.id, item.method, item.params)
  }
  process.stdout.write(JSON.stringify({
    type: 'result',
    protocol: 2,
    ok: true,
    messages: [{ type: 'notify', text: 'native v2 ok' }],
    result: { results, events },
  }) + '\\n')
  process.exit(0)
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
  if (message.type === 'host-event') { events.push(message); return }
  if (message.protocol === 2) void run(message)
})
`
}

test('native protocol 2 host RPC supports storage, network, document and UI services with permission narrowing', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-v2-'))
  try {
    const manifest = nativeManifest({
      id: 'com.example.native.v2',
      name: 'Native V2',
      protocol: 2,
      permissions: ['notify', 'storage', 'network', 'document.read', 'document.write', 'ui'],
      networkDomains: ['https://api.example.test'],
    })
    const plugin = makePlugin(root, { manifest, script: v2Script() })
    const policyPath = path.join(root, 'policy.json')
    const storagePath = path.join(root, 'native-storage.json')
    const calls = []
    let writer = null
    writePolicy(policyPath, manifest, plugin.bytes, {
      permissions: ['notify', 'storage', 'network', 'document.read', 'document.write', 'ui'],
    })
    const rawPolicy = JSON.parse(readFileSync(policyPath, 'utf8'))
    rawPolicy.plugins[manifest.id].platforms[platformKey].networkDomains = ['https://api.example.test']
    writeFileSync(policyPath, JSON.stringify(rawPolicy))
    const host = createPluginDirectoryHost({ nativePolicyPath: policyPath, nativeStoragePath: storagePath })
    const opened = await host.take(plugin.directory)
    const result = await host.runNative(opened.grant, {
      requests: [
        { id: 's1', method: 'storage.set', params: { key: 'alpha', value: { n: 1 } } },
        { id: 's2', method: 'storage.get', params: { key: 'alpha' } },
        { id: 's3', method: 'storage.keys', params: {} },
        { id: 'n1', method: 'network.fetch', params: { url: 'https://api.example.test/data', method: 'GET', headers: {}, body: null } },
        { id: 'd1', method: 'document.read', params: { limit: 2 } },
        { id: 'd2', method: 'document.write', params: { operations: [{ type: 'update', id: 'node-1', changes: { name: 'Renamed' } }] } },
        { id: 'u1', method: 'ui.open', params: { html: '<p>native ui</p>', width: 320, height: 200 } },
      ],
    }, {
      networkFetch: async (request, domains) => {
        calls.push({ network: request, domains })
        return { status: 200, headers: { 'content-type': 'application/json' }, url: request.url, base64: Buffer.from('{"ok":true}').toString('base64') }
      },
      hostRequest: async (method, params) => {
        calls.push({ method, params })
        if (method === 'document.read') return { pageId: 'page-1', nodes: [] }
        if (method === 'document.write') return { applied: 1 }
        if (method === 'ui.open') { writer('ui.message', { hello: 'ui' }); return { opened: true } }
        throw new Error('Unsupported host method')
      },
      onEventWriter: value => { writer = value },
    })
    assert.deepEqual(result.messages, [{ type: 'notify', text: 'native v2 ok' }])
    const responses = result.result.results
    assert.deepEqual(responses.s1, { type: 'host-response', id: 's1', ok: true, result: { saved: true } })
    assert.deepEqual(responses.s2, { type: 'host-response', id: 's2', ok: true, result: { found: true, value: { n: 1 } } })
    assert.deepEqual(responses.s3, { type: 'host-response', id: 's3', ok: true, result: { keys: ['alpha'] } })
    assert.equal(responses.n1.ok, true)
    assert.deepEqual(responses.d1.result, { pageId: 'page-1', nodes: [] })
    assert.deepEqual(responses.d2.result, { applied: 1 })
    assert.deepEqual(responses.u1.result, { opened: true })
    assert.deepEqual(calls.find(item => item.network)?.domains, ['https://api.example.test'])
    assert.deepEqual(calls.filter(item => item.method).map(item => item.method), ['document.read', 'document.write', 'ui.open'])
    assert.deepEqual(result.result.events, [{ type: 'host-event', event: 'ui.message', payload: { hello: 'ui' } }])

    // Host policy narrows both permissions and network domains.
    writePolicy(policyPath, manifest, plugin.bytes, { permissions: ['notify', 'network'] })
    const rawNarrow = JSON.parse(readFileSync(policyPath, 'utf8'))
    rawNarrow.plugins[manifest.id].platforms[platformKey].networkDomains = ['https://evil.example.test']
    writeFileSync(policyPath, JSON.stringify(rawNarrow))
    const denied = await host.runNative(opened.grant, {
      requests: [
        { id: 's1', method: 'storage.get', params: { key: 'alpha' } },
        { id: 'n1', method: 'network.fetch', params: { url: 'https://api.example.test/data', method: 'GET', headers: {}, body: null } },
        { id: 'd1', method: 'document.read', params: {} },
      ],
    }, {
      networkFetch: async () => { throw new Error('should not be called') },
      hostRequest: async () => ({ shouldNotRun: true }),
    })
    assert.equal(denied.result.results.s1.ok, false)
    assert.equal(denied.result.results.s1.code, 'NATIVE_PERMISSION_DENIED')
    assert.equal(denied.result.results.n1.ok, false)
    assert.equal(denied.result.results.n1.code, 'NATIVE_NETWORK_DENIED')
    assert.equal(denied.result.results.d1.ok, false)
    assert.equal(denied.result.results.d1.code, 'NATIVE_PERMISSION_DENIED')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('native host policy can require a host-owned platform sandbox wrapper', { skip: process.platform !== 'darwin' ? 'macOS sandbox-exec probe' : false }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-sandbox-'))
  try {
    const manifest = nativeManifest({ id: 'com.example.native.sandbox' })
    const plugin = makePlugin(root, { manifest })
    const policyPath = path.join(root, 'policy.json')
    const host = createPluginDirectoryHost({ nativePolicyPath: policyPath })
    const opened = await host.take(plugin.directory)
    writePolicy(policyPath, manifest, plugin.bytes)
    const raw = JSON.parse(readFileSync(policyPath, 'utf8'))
    raw.plugins[manifest.id].platforms[platformKey].sandbox = {
      command: ['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)(deny network*)'],
    }
    writeFileSync(policyPath, JSON.stringify(raw))
    const ran = await host.runNative(opened.grant, { command: 'notify' })
    assert.deepEqual(ran.messages, [{ type: 'notify', text: 'native:com.example.native.sandbox:notify' }])

    raw.plugins[manifest.id].platforms[platformKey].sandbox = { command: ['relative-sandbox'] }
    writeFileSync(policyPath, JSON.stringify(raw))
    await assert.rejects(() => host.runNative(opened.grant, {}), error => error.code === 'NATIVE_POLICY_DENIED')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('#5424 desktop IPC cancels native plugin subprocesses on stop and window close and allows removal', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-cancel-'))
  try {
    const pluginsRoot = path.join(root, 'plugins')
    mkdirSync(pluginsRoot)
    const manifest = nativeManifest({ id: 'com.example.native.cancel' })
    const plugin = makePlugin(pluginsRoot, { manifest })
    writePolicy(path.join(root, 'native-plugin-policy.json'), manifest, plugin.bytes, { timeoutMs: 30000 })
    const handlers = new Map()
    const desktopHost = createDesktopPluginHost({
      app: { getPath: () => root },
      BrowserWindow: class {},
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      ipcMain: { on() {}, handle() {} },
      session: {},
      here: root,
      register: (name, fn) => handlers.set(name, fn),
      sqliteCodec: null,
      getBackend: () => ({ request: async () => [] }),
      getWindow: () => ({ isDestroyed: () => false, webContents: { send() {} } }),
      getProfileRoot: () => root,
      getInterfaceLocale: () => 'en',
      isRendererReady: () => true,
      isClosingOrQuitting: () => false,
      isQuitRequested: () => false,
      rebuildApplicationMenu: () => {},
      sendCommand: () => {},
    })
    const waitForPidFile = async file => {
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        try {
          const pid = Number(readFileSync(file, 'utf8'))
          if (Number.isInteger(pid) && pid > 0) return pid
        } catch {}
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      assert.fail('native plugin subprocess did not report its pid')
    }
    const waitForProcessExit = async pid => {
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        try { process.kill(pid, 0) } catch (error) {
          if (error?.code === 'ESRCH') return
          throw error
        }
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      assert.fail('native plugin subprocess stayed alive after cancellation')
    }
    try {
      let listed = await handlers.get('plugins-list')(undefined)
      const grant = listed.plugins[0].grant
      const pidFile = path.join(root, 'first.pid')
      const pending = handlers.get('plugins-native-run')({ grant, input: { mode: 'hold', pidFile } })
      const pid = await waitForPidFile(pidFile)
      await assert.rejects(() => handlers.get('plugins-native-cancel')({ grant, extra: true }), /Invalid desktop request/)
      await assert.rejects(() => handlers.get('plugins-native-cancel')({ grant: 'bad' }), /Invalid native plugin grant/)
      assert.deepEqual(await handlers.get('plugins-native-cancel')({ grant }), { status: 'ok' })
      assert.deepEqual(await pending, { status: 'cancelled' })
      await waitForProcessExit(pid)
      const removed = await handlers.get('plugins-remove')({ grant })
      assert.equal(removed.status, 'ok')

      // A second run is still terminated by the window lifecycle cleanup.
      const recreated = makePlugin(pluginsRoot, { manifest })
      listed = await handlers.get('plugins-list')(undefined)
      const nextGrant = listed.plugins[0].grant
      const nextPidFile = path.join(root, 'second.pid')
      // Removal revokes the old grant, while host-owned policy stays intact for
      // a re-authorized matching package (#5934).
      const reauthorized = await handlers.get('plugins-native-run')({ grant: nextGrant, input: {} })
      assert.equal(reauthorized.status, 'ok')
      await assert.rejects(handlers.get('plugins-native-run')({ grant, input: {} }), error => error.code === 'PLUGIN_GRANT')
      writePolicy(path.join(root, 'native-plugin-policy.json'), manifest, recreated.bytes, { timeoutMs: 30000 })
      const nextPending = handlers.get('plugins-native-run')({ grant: nextGrant, input: { mode: 'hold', pidFile: nextPidFile } })
      const nextPid = await waitForPidFile(nextPidFile)
      desktopHost.onWindowClosed()
      assert.deepEqual(await nextPending, { status: 'cancelled' })
      await waitForProcessExit(nextPid)
      assert.ok(recreated)
    } finally {
      desktopHost.onWindowClosed()
      desktopHost.closeWatcher()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('desktop IPC forwards protocol 2 host requests to the renderer and awaits the response', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-ipc-rpc-'))
  try {
    const pluginsRoot = path.join(root, 'plugins')
    mkdirSync(pluginsRoot)
    const manifest = nativeManifest({
      id: 'com.example.native.ipc-rpc', protocol: 2, permissions: ['notify', 'document.read'],
    })
    const plugin = makePlugin(pluginsRoot, { manifest, script: v2Script() })
    writePolicy(path.join(root, 'native-plugin-policy.json'), manifest, plugin.bytes, { permissions: ['notify', 'document.read'] })
    const handlers = new Map()
    const sent = []
    const win = {
      isDestroyed: () => false,
      webContents: { send: (channel, value) => sent.push({ channel, value }) },
    }
    const desktopHost = createDesktopPluginHost({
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
      const pending = handlers.get('plugins-native-run')({
        grant,
        input: { requests: [{ id: 'd1', method: 'document.read', params: { limit: 1 } }] },
      })
      await new Promise(resolve => {
        const wait = () => sent.some(item => item.channel === 'design-desktop:native-plugin-host-request') ? resolve() : setTimeout(wait, 5)
        wait()
      })
      const request = sent.find(item => item.channel === 'design-desktop:native-plugin-host-request')?.value
      assert.equal(request.method, 'document.read')
      assert.deepEqual(request.params, { limit: 1 })
      await assert.rejects(() => handlers.get('plugins-native-host-response')({
        token: request.token, id: 'unknown', ok: true, result: null,
      }), /Unknown native plugin host request/)
      const responded = await handlers.get('plugins-native-host-response')({
        token: request.token, id: request.id, ok: true, result: { nodes: [], pageId: 'page-1' },
      })
      assert.equal(responded.status, 'ok')
      const ran = await pending
      assert.equal(ran.status, 'ok')
      assert.deepEqual(ran.result.results.d1.result, { nodes: [], pageId: 'page-1' })
    } finally {
      desktopHost.onWindowClosed()
      await desktopHost.closeWatcher()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('native policy and manifest accept only exact public HTTPS origins and well-formed grants', async () => {
  const { validateNativePluginPolicy } = await import('../src/native-plugin-policy.mjs')
  const policy = fields => validateNativePluginPolicy({
    version: 1, plugins: { demo: { enabled: true, platforms: { test: { sha256: 'a'.repeat(64), ...fields } } } },
  }, { platforms: ['test'], permissions: ['notify'] })
  for (const domain of ['*', '*.example.org', 'http://127.0.0.1', '127.1', '127.0.0.1', 'file:///example',
    'http://test.example', 'https://api.example.com/path', 'dev.localhost', 'a..example', '-test.example', 'a.example:81']) {
    const fields = { networkDomains: [domain] }
    assert.throws(() => parseNativePluginManifestValue(nativeManifest(fields)), undefined, domain)
    assert.throws(() => policy(fields), { code: 'NATIVE_POLICY_DENIED' }, domain)
  }
  const fields = { networkDomains: ['api.example.org', 'https://api.example.org'] }
  assert.deepEqual(parseNativePluginManifestValue(nativeManifest(fields)).networkDomains, fields.networkDomains)
  policy(fields)
  assert.throws(() => policy({ permissions: [' notify '] }), { code: 'NATIVE_POLICY_DENIED' })
  const signature = signExecutable(Buffer.from('example'))
  policy({ signature })
  for (const signatureBase64 of ['bad!', 'a\0b', 'x'.repeat(4097)]) {
    assert.throws(() => policy({ signature: { ...signature, signatureBase64 } }), { code: 'NATIVE_POLICY_DENIED' })
  }
  assert.throws(() => policy({ sandbox: { command: [path.resolve('bin') + '/../other'] } }), { code: 'NATIVE_POLICY_DENIED' })
})
