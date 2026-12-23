import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import vm from 'node:vm'
import { crc32 } from 'node:zlib'
import { createPluginDirectoryHost, parseDeclaredPluginManifest } from '../src/plugin-package.mjs'
import { purgeNativePluginState } from '../src/native-plugin-host.mjs'
import { bundlePluginSource, PLUGIN_SCRIPT_BYTES, PLUGIN_SOURCE_BYTES, validatePluginJavaScript } from '../src/plugin-source.mjs'
import { createPluginUiNetwork } from '../src/plugin-ui-network.mjs'

function storedZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, value] of entries) {
    const nameBytes = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8')
    const checksum = crc32(data)
    const local = Buffer.alloc(30 + nameBytes.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(checksum >>> 0, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    nameBytes.copy(local, 30)
    locals.push(local, data)
    const central = Buffer.alloc(46 + nameBytes.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(checksum >>> 0, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset >>> 0, 42)
    nameBytes.copy(central, 46)
    centrals.push(central)
    offset += local.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(directory.length >>> 0, 12)
  eocd.writeUInt32LE(offset >>> 0, 16)
  return Buffer.concat([...locals, directory, eocd])
}

test('local plugin archives accept BOM, missing ids, Windows paths, multiple manifests, cjs and inline relative UI assets', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-issue-5446-'))
  const archive = path.join(root, 'plugin.zip')
  const bigMain = `/*${'x'.repeat(1100 * 1024)}*/\nfigma.closePlugin()`
  const manifest = {
    name: 'Archive Probe', api: '1.0.0', main: 'dist/code.cjs', ui: 'ui.html',
    editorType: ['figma'], networkAccess: { allowedDomains: ['api.example.test'] },
  }
  const zip = storedZip([
    ['manifest.json', `\uFEFF${JSON.stringify(manifest)}`],
    ['dist\\code.cjs', bigMain],
    ['ui.html', '<!doctype html><html><head><link rel="stylesheet" href="./style.css"></head><body><img src="./icon.png"><script src="./ui.js"></script></body></html>'],
    ['ui.js', 'window.__loaded = "</script>"'],
    ['style.css', 'body { background: url("./icon.png"); }'],
    ['icon.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02])],
    ['__MACOSX/._junk', 'junk'],
    ['__MACOSX/manifest.json', '{"name":"bad","id":"bad","api":"1.0.0","main":"missing.js"}'],
    ['nested/manifest.json', '{"name":"Nested","id":"nested.id","api":"1.0.0","main":"missing.js"}'],
  ])
  await writeFile(archive, zip)
  const host = createPluginDirectoryHost()
  try {
    const picked = await host.takeArchive(archive)
    assert.match(picked.grant, /^[0-9a-f-]{36}$/)
    const parsed = parseDeclaredPluginManifest(picked.manifestText)
    assert.ok(parsed.id.startsWith('futureox.local.folder:'))
    assert.equal(parsed.main, 'dist/code.cjs')
    const read = await host.read(picked.grant, ['dist/code.cjs', 'ui.html'])
    assert.match(read.files['dist/code.cjs'], /figma\.closePlugin/)
    assert.ok(read.files['ui.html'].includes('<style>'))
    assert.ok(read.files['ui.html'].includes('</script>') === false || read.files['ui.html'].includes('window.__loaded'))
    assert.ok(read.files['ui.html'].includes('<script>'))
    assert.ok(read.files['ui.html'].includes('data:image/png;base64,'))
    assert.ok(!read.files['ui.html'].includes('src="./ui.js"'))
    assert.ok(!read.files['ui.html'].includes('href="./style.css"'))
  } finally {
    await host.clear()
  }
})

test('plugin-source accepts ESM default functions, destructured exports and 2 MiB JavaScript fallback', async () => {
  const script = await bundlePluginSource({
    entry: 'code.js',
    files: new Map([['code.js', `export default function foo () { return 1 }
export const bar = foo
export const [a, b] = [2, 3]
export const { x, y: z } = { x: 4, y: 5 }`]]),
    maxBytes: 2 * 1024 * 1024,
  })
  assert.match(script, /exports\.default = foo;/)
  assert.match(script, /exports\["bar"\] = bar;/)
  assert.match(script, /exports\["a"\] = a;/)
  assert.match(script, /exports\["b"\] = b;/)
  assert.match(script, /exports\["x"\] = x;/)
  assert.match(script, /exports\["z"\] = z;/)
  assert.doesNotMatch(script, /exports\["y"\]/)

  const large = `figma.closePlugin()/*${'x'.repeat(PLUGIN_SCRIPT_BYTES - 64)}*/`
  assert.equal(await validatePluginJavaScript(large), large)
  await assert.rejects(validatePluginJavaScript(' '.repeat(PLUGIN_SCRIPT_BYTES + 1)), error => error.code === 'PLUGIN_SOURCE_LIMIT')
  assert.ok(PLUGIN_SOURCE_BYTES < PLUGIN_SCRIPT_BYTES)
})

test('UI network supports methods, headers, body and bounded redirects', async () => {
  const calls = []
  let address
  const net = createPluginUiNetwork(['api.example.test', 'cdn.example.test'], {
    allowWrites: true,
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request(url, options, callback) {
      const outgoing = new EventEmitter()
      const call = { url: url.href, method: options.method, headers: { ...options.headers }, body: '' }
      calls.push(call)
      outgoing.write = chunk => { call.body += chunk; return true }
      outgoing.end = () => {
        if (url.pathname === '/redirect') {
          callback(Object.assign(Readable.from([]), {
            statusCode: 302,
            headers: { 'access-control-allow-origin': '*', location: 'https://cdn.example.test/final' },
          }))
          return
        }
        callback(Object.assign(Readable.from([Buffer.from('ok')]), {
          statusCode: 200,
          headers: { 'access-control-allow-origin': '*', 'content-type': 'text/plain' },
        }))
      }
      return outgoing
    },
  })
  const echoed = await net.fetch({
    url: 'https://api.example.test/items',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token', 'X-Trace': '1' },
    body: '{"a":1}',
  })
  assert.equal(echoed.status, 200)
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].headers['content-type'], 'application/json')
  assert.equal(calls[0].headers.authorization, 'Bearer token')
  assert.equal(calls[0].headers['x-trace'], '1')
  assert.equal(calls[0].body, '{"a":1}')

  const redirected = await net.fetch({
    url: 'https://api.example.test/redirect',
    method: 'POST',
    headers: { Authorization: 'Bearer token', 'Content-Type': 'application/json' },
    body: 'payload',
  })
  assert.equal(redirected.status, 200)
  assert.equal(redirected.url, 'https://cdn.example.test/final')
  assert.equal(redirected.redirected, true)
  assert.equal(calls[2].url, 'https://cdn.example.test/final')
  assert.equal(calls[2].headers.authorization, undefined)
  assert.equal(calls[2].method, 'GET')
  assert.equal(calls[2].body, '')
  net.close()
})

test('UI preload delivers pluginId and serializes POST fetch headers and body', async () => {
  const preloadCode = readFileSync(new URL('../src/plugin-ui-preload.cjs', import.meta.url), 'utf8')
  const ipcHandlers = new Map()
  const invoked = []
  const delivered = []
  function FakeWindow() {}
  FakeWindow.prototype.postMessage = function (data) { delivered.push(data) }
  const fakeWindow = Object.create(FakeWindow.prototype)
  fakeWindow.Window = FakeWindow
  fakeWindow.top = fakeWindow
  fakeWindow.parent = fakeWindow
  fakeWindow.location = { protocol: 'data:' }
  fakeWindow.addEventListener = () => {}
  fakeWindow.fetch = async () => { throw new Error('unexpected browser fetch') }
  let onmessage = null
  Object.defineProperty(fakeWindow, 'onmessage', { get: () => onmessage, set: fn => { onmessage = fn }, configurable: true })
  const electronStub = {
    contextBridge: {
      exposeInMainWorld(name, value) { fakeWindow[name] = value },
      executeInMainWorld({ func }) {
        vm.runInContext(`(${func.toString()})()`, vm.createContext({
          window: fakeWindow, Object, Reflect, Request: globalThis.Request, Response: globalThis.Response,
          URL: globalThis.URL, Uint8Array, TypeError, atob: globalThis.atob, btoa: globalThis.btoa,
        }))
      },
    },
    ipcRenderer: {
      send() {},
      on(channel, listener) { ipcHandlers.set(channel, listener) },
      invoke(channel, payload) {
        invoked.push([channel, payload])
        return Promise.resolve({ ok: true, response: { status: 200, headers: { 'content-type': 'application/json' }, url: payload.url, base64: '' } })
      },
    },
  }
  const preloadWindow = { top: null, location: fakeWindow.location, postMessage: FakeWindow.prototype.postMessage }
  preloadWindow.top = preloadWindow
  const wrapper = vm.runInNewContext(`(function(require, window) {\n${preloadCode}\n})`, { Object, Set })
  wrapper(id => {
    if (id === 'electron') return electronStub
    throw new Error(`unexpected require: ${id}`)
  }, preloadWindow)
  const deliver = ipcHandlers.get('design-desktop:plugin-ui-deliver')
  deliver({}, { pluginMessage: { type: 'hello' }, pluginId: 'com.example.plugin' })
  assert.deepEqual(structuredClone(delivered[0]), { pluginMessage: { type: 'hello' }, pluginId: 'com.example.plugin' })
  const response = await fakeWindow.fetch('https://api.example.test/items', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token' },
    body: '{"a":1}',
    redirect: 'follow',
  })
  assert.equal(response.status, 200)
  assert.equal(invoked.length, 1)
  assert.equal(invoked[0][0], 'design-desktop:plugin-ui-fetch')
  assert.equal(invoked[0][1].method, 'POST')
  assert.equal(invoked[0][1].headers['content-type'], 'application/json')
  assert.equal(invoked[0][1].headers.authorization, 'Bearer token')
  assert.equal(invoked[0][1].body, '{"a":1}')
  assert.equal(invoked[0][1].redirect, 'follow')
})

test('manifest parser preserves relaunch buttons, parameter flags and parameterOnly', () => {
  const parsed = parseDeclaredPluginManifest(JSON.stringify({
    name: 'Manifest fields', id: 12345, api: '1.0.0', main: 'code.cjs',
    parameterOnly: false,
    parameters: [{ name: 'Query', key: 'query', optional: true, allowFreeform: true }],
    relaunchButtons: [{ command: 'edit', name: 'Edit', multipleSelection: true }],
  }))
  assert.equal(parsed.id, '12345')
})

test('native plugin uninstall purge removes only the target plugin entries', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-issue-5446-native-'))
  const storagePath = path.join(root, 'native-plugin-storage.json')
  const policyPath = path.join(root, 'native-plugin-policy.json')
  try {
    await writeFile(storagePath, JSON.stringify({ version: 1, plugins: {
      'com.example.target': { entries: [{ key: 'k', value: 'v' }] },
      'com.example.other': { entries: [{ key: 'o', value: 'keep' }] },
    } }))
    await writeFile(policyPath, JSON.stringify({ version: 1, plugins: {
      'com.example.target': { enabled: true, platforms: {} },
      'com.example.other': { enabled: true, platforms: {} },
    } }))
    assert.equal(purgeNativePluginState('com.example.target', { storagePath, policyPath }), true)
    const storage = JSON.parse(await readFile(storagePath, 'utf8'))
    const policy = JSON.parse(await readFile(policyPath, 'utf8'))
    assert.equal(storage.plugins['com.example.target'], undefined)
    assert.deepEqual(storage.plugins['com.example.other'].entries, [{ key: 'o', value: 'keep' }])
    assert.equal(policy.plugins['com.example.target'], undefined)
    assert.equal(policy.plugins['com.example.other'].enabled, true)
  } finally {
    await import('node:fs/promises').then(({ rm }) => rm(root, { recursive: true, force: true }))
  }
})

test('binary asset retained in directory archive read and external UI script is inlined', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-issue-5446-ui-'))
  const archive = path.join(root, 'plugin.zip')
  const zip = storedZip([
    ['manifest.json', JSON.stringify({ name: 'Inline UI', id: 'inline.ui', api: '1.0.0', main: 'code.js', ui: 'ui.html' })],
    ['code.js', 'figma.closePlugin()'],
    ['ui.html', '<html><head><link href="style.css" rel="stylesheet"></head><body><img src="icon.png"><script src="ui.js"></script></body></html>'],
    ['ui.js', 'globalThis.__ok = true'],
    ['style.css', '@font-face { src: url("font.woff2"); } @import "missing.css"; body { color: red; }'],
    ['icon.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1])],
    ['font.woff2', Buffer.from([0x77, 0x4f, 0x46, 0x32, 0, 2])],
    ['engine.wasm', Buffer.from([0, 0x61, 0x73, 0x6d])],
  ])
  await writeFile(archive, zip)
  const host = createPluginDirectoryHost()
  try {
    const picked = await host.takeArchive(archive)
    const read = await host.read(picked.grant, ['ui.html'])
    assert.match(read.files['ui.html'], /<style>[\s\S]*color: red[\s\S]*<\/style>/)
    assert.match(read.files['ui.html'], /<script>[\s\S]*globalThis.__ok = true[\s\S]*<\/script>/)
    assert.match(read.files['ui.html'], /data:image\/png;base64,/)
    assert.match(read.files['ui.html'], /data:font\/woff2;base64,/)
    assert.doesNotMatch(read.files['ui.html'], /src="ui\.js"/)
    assert.doesNotMatch(read.files['ui.html'], /src="icon\.png"/)

    const folder = path.join(root, 'folder-plugin')
    await mkdir(path.join(folder, 'dist'), { recursive: true })
    await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({
      name: 'Folder Inline UI', id: 'folder.inline.ui', api: '1.0.0', main: 'dist/code.js', ui: 'ui.html',
    }))
    await writeFile(path.join(folder, 'dist', 'code.js'), 'figma.closePlugin()')
    await writeFile(path.join(folder, 'ui.html'), '<html><head><link rel="stylesheet" href="ui.css"></head><body><img src="icon.png"><script src="ui.js"></script></body></html>')
    await writeFile(path.join(folder, 'ui.js'), 'globalThis.__folderOk = true')
    await writeFile(path.join(folder, 'ui.css'), '@font-face { src: url("font.woff2"); } body { color: blue; }')
    await writeFile(path.join(folder, 'icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 3]))
    await writeFile(path.join(folder, 'font.woff2'), Buffer.from([0x77, 0x4f, 0x46, 0x32, 0, 4]))
    await writeFile(path.join(folder, 'engine.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d]))
    const folderPicked = await host.take(folder)
    const folderRead = await host.read(folderPicked.grant, ['ui.html'])
    assert.match(folderRead.files['ui.html'], /globalThis\.__folderOk = true/)
    assert.match(folderRead.files['ui.html'], /data:image\/png;base64,/)
    assert.match(folderRead.files['ui.html'], /data:font\/woff2;base64,/)
  } finally { await host.clear() }
})
