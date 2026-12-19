import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import {
  NATIVE_PLUGIN_SCHEMA, isNativePluginManifestObject, nativePlatformKey, parseNativePluginManifest, parseNativePluginManifestValue,
} from '../src/native-plugin-host.mjs'
import { createPluginDirectoryHost, scanDeclaredPlugins } from '../src/plugin-package.mjs'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'

const platformKey = nativePlatformKey()
const posix = { skip: process.platform === 'win32' ? 'native executable tests use POSIX shebang fixtures' : false }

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
  writeFileSync(executablePath, process.platform === 'win32' ? Buffer.from('MZ') : script, { mode: 0o700 })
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

test('native CLI plugins are scanned and run only with host-policy digest, signature and permissions', posix, async () => {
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

test('native CLI plugins load from .nativeplugin archives and reject missing executables', posix, async () => {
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

test('desktop IPC exposes native plugin catalog metadata and requires a narrowly shaped run request', posix, async () => {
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
      getWindow: () => ({ isDestroyed: () => true, webContents: { send() {} } }),
      getProfileRoot: () => root,
      getInterfaceLocale: () => 'en',
      isRendererReady: () => false,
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
      desktopHost.closeWatcher()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
