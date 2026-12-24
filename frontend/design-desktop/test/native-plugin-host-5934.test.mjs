import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import {
  NATIVE_PLUGIN_SCHEMA, nativePlatformKey, runNativePlugin,
} from '../src/native-plugin-host.mjs'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { createPluginDirectoryHost } from '../src/plugin-package.mjs'

const platformKey = nativePlatformKey()
const posix = { skip: process.platform === 'win32' || !platformKey ? 'POSIX native plugin fixture' : false }

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function nativeManifest(overrides = {}) {
  return {
    schema: NATIVE_PLUGIN_SCHEMA,
    id: 'com.example.native.schema5934',
    name: 'Native Schema',
    version: '1.0.0',
    executables: { [platformKey || 'linux-x64']: 'bin/native' },
    permissions: ['notify'],
    ...overrides,
  }
}

function makePlugin(root, manifest = nativeManifest()) {
  const directory = path.join(root, 'Schema.nativeplugin')
  mkdirSync(path.join(directory, 'bin'), { recursive: true })
  writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest))
  const executable = path.join(directory, 'bin', 'native')
  writeFileSync(executable, `#!/usr/bin/env node
let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => { input += chunk })
process.stdin.on('end', () => {
  process.stdout.write(JSON.stringify({ protocol: 1, ok: true, messages: [], result: { ok: true } }))
})
`, { mode: 0o755 })
  chmodSync(executable, 0o755)
  return { directory, manifest, bytes: readFileSync(executable) }
}

function policyFor(manifest, bytes) {
  return {
    version: 1,
    plugins: {
      [manifest.id]: {
        enabled: true,
        platforms: {
          [platformKey]: {
            sha256: sha256(bytes),
            permissions: ['notify'],
          },
        },
      },
    },
  }
}

test('#5934 host policy rejects unknown or misspelled schema keys instead of bypassing signature checks', posix, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-schema-5934-'))
  try {
    const plugin = makePlugin(root)
    const policyPath = path.join(root, 'native-plugin-policy.json')
    const host = createPluginDirectoryHost({ nativePolicyPath: policyPath })
    const opened = await host.take(plugin.directory)
    const valid = policyFor(plugin.manifest, plugin.bytes)

    writeFileSync(policyPath, JSON.stringify(valid))
    const ran = await host.runNative(opened.grant, {})
    assert.deepEqual(ran.result, { ok: true })

    const variants = []
    variants.push({
      ...valid,
      extra: true,
    })
    const withMisspelledSignature = structuredClone(valid)
    withMisspelledSignature.plugins[plugin.manifest.id].platforms[platformKey].Signature = {
      publicKey: 'INVALID',
      signature: 'INVALID',
    }
    variants.push(withMisspelledSignature)
    const unknownPluginKey = structuredClone(valid)
    unknownPluginKey.plugins[plugin.manifest.id].platfoms = {}
    variants.push(unknownPluginKey)
    const unknownSignatureKey = structuredClone(valid)
    unknownSignatureKey.plugins[plugin.manifest.id].platforms[platformKey].signature = {
      algorithm: 'ed25519',
      publicKey: 'INVALID',
      signatureBase64: 'INVALID',
    }
    variants.push(unknownSignatureKey)
    const invalidType = structuredClone(valid)
    invalidType.plugins[plugin.manifest.id].platforms[platformKey].permissions = 'notify'
    variants.push(invalidType)
    const invalidTimeout = structuredClone(valid)
    invalidTimeout.plugins[plugin.manifest.id].platforms[platformKey].timeoutMs = '5000'
    variants.push(invalidTimeout)
    const unknownSandboxKey = structuredClone(valid)
    unknownSandboxKey.plugins[plugin.manifest.id].platforms[platformKey].sandbox = { command: ['/bin/sh'], extra: true }
    variants.push(unknownSandboxKey)

    for (const variant of variants) {
      writeFileSync(policyPath, JSON.stringify(variant))
      await assert.rejects(() => host.runNative(opened.grant, {}), error => error.code === 'NATIVE_POLICY_DENIED')
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('#5934 renderer remove keeps the host-owned native-plugin-policy.json untouched', posix, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-remove-5934-'))
  try {
    const manifest = nativeManifest({ id: 'com.example.native.remove5934' })
    const plugin = makePlugin(path.join(root), manifest)
    const pluginsRoot = path.join(root, 'plugins')
    mkdirSync(pluginsRoot, { recursive: true })
    const installedDir = path.join(pluginsRoot, 'Schema.nativeplugin')
    mkdirSync(path.join(installedDir, 'bin'), { recursive: true })
    writeFileSync(path.join(installedDir, 'manifest.json'), JSON.stringify(manifest))
    writeFileSync(path.join(installedDir, 'bin', 'native'), plugin.bytes, { mode: 0o755 })
    const policyPath = path.join(root, 'native-plugin-policy.json')
    const storagePath = path.join(root, 'native-plugin-storage.json')
    const policyBefore = JSON.stringify({
      version: 1,
      plugins: {
        [manifest.id]: { enabled: true, platforms: { [platformKey]: { sha256: sha256(plugin.bytes), permissions: ['notify'] } } },
        'com.example.native.keep': { enabled: true, platforms: {} },
      },
    })
    const storageBefore = JSON.stringify({
      version: 1,
      plugins: {
        [manifest.id]: { entries: [{ key: 'owned', value: 1 }] },
        'com.example.native.keep': { entries: [{ key: 'keep', value: 2 }] },
      },
    })
    writeFileSync(policyPath, policyBefore)
    writeFileSync(storagePath, storageBefore)
    const handlers = new Map()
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
      const grant = listed.plugins.find(plugin => plugin.id === manifest.id)?.grant
      assert.ok(grant)
      const removed = await handlers.get('plugins-remove')({ grant })
      assert.equal(removed.status, 'ok')
      assert.equal(readFileSync(policyPath, 'utf8'), policyBefore)
      const storageAfter = JSON.parse(readFileSync(storagePath, 'utf8'))
      assert.equal(storageAfter.plugins[manifest.id], undefined)
      assert.deepEqual(storageAfter.plugins['com.example.native.keep'].entries, [{ key: 'keep', value: 2 }])
    } finally {
      host.onWindowClosed()
      await host.closeWatcher()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('#5934 host policy file must not be group or world writable on POSIX', posix, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-mode-5934-'))
  try {
    const plugin = makePlugin(root)
    const policyPath = path.join(root, 'native-plugin-policy.json')
    const host = createPluginDirectoryHost({ nativePolicyPath: policyPath })
    const opened = await host.take(plugin.directory)
    writeFileSync(policyPath, JSON.stringify(policyFor(plugin.manifest, plugin.bytes)))

    for (const mode of [0o666, 0o660, 0o622, 0o602]) {
      chmodSync(policyPath, mode)
      await assert.rejects(() => host.runNative(opened.grant, {}), error => error.code === 'NATIVE_POLICY_DENIED')
    }
    chmodSync(policyPath, 0o644)
    const ran = await host.runNative(opened.grant, {})
    assert.deepEqual(ran.result, { ok: true })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('#5934 sandbox wrapper is spawned through its validated realpath with a detached process group', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-sandbox-realpath-5934-'))
  try {
    const manifest = nativeManifest({ id: 'com.example.native.sandbox5934' })
    const executableBytes = Buffer.from('#!/bin/sh\nexit 0\n')
    const wrapper = path.join(root, 'sandbox-wrapper')
    writeFileSync(wrapper, '#!/bin/sh\nexec "$@"\n', { mode: 0o755 })
    chmodSync(wrapper, 0o755)
    const link = path.join(root, 'sandbox-link')
    symlinkSync(wrapper, link)
    const policyPath = path.join(root, 'policy.json')
    writeFileSync(policyPath, JSON.stringify({
      version: 1,
      plugins: {
        [manifest.id]: {
          enabled: true,
          platforms: {
            [platformKey]: {
              sha256: sha256(executableBytes),
              permissions: [],
              sandbox: { command: [link, '--flag'] },
            },
          },
        },
      },
    }))
    let spawnCall = null
    const spawnImpl = (command, args, options) => {
      spawnCall = { command, args, options }
      const child = new EventEmitter()
      child.pid = undefined
      child.stdin = new PassThrough()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.kill = () => true
      setImmediate(() => child.emit('error', Object.assign(new Error('fake spawn'), { code: 'ENOENT' })))
      return child
    }
    await assert.rejects(() => runNativePlugin({
      manifest,
      platformKey,
      executableBytes,
      executableName: process.platform === 'win32' ? 'native.exe' : 'native',
      policyPath,
      input: {},
      spawnImpl,
    }), error => error.code === 'NATIVE_PLUGIN_FAILED')
    assert.ok(spawnCall)
    assert.equal(spawnCall.command, realpathSync(wrapper))
    assert.equal(spawnCall.args[0], '--flag')
    assert.equal(spawnCall.options.detached, process.platform !== 'win32')
    assert.equal(spawnCall.options.shell, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
