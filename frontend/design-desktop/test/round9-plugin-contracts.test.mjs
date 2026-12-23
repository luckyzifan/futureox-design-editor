import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { Script } from 'node:vm'
import { bundlePluginSource } from '../src/plugin-source.mjs'
import { createPluginStorageHost } from '../src/plugin-storage-host.mjs'
import { createPluginUiNetwork } from '../src/plugin-ui-network.mjs'

test('anonymous default classes and node_modules virtual subpaths bundle as classic scripts', async () => {
  const anonymous = await bundlePluginSource({
    entry: 'a.js',
    files: { 'a.js': 'export default class extends Object {}' },
    maxBytes: 1024 * 1024,
  })
  assert.doesNotThrow(() => new Script(anonymous))
  const subpath = await bundlePluginSource({
    entry: 'a.js',
    files: {
      'a.js': "import * as culori from './node_modules/culori/fn/index.js'; globalThis.result = typeof culori",
    },
    maxBytes: 1024 * 1024,
  })
  assert.doesNotThrow(() => new Script(subpath))
})

test('plugin storage begin persists only after the existing registry has loaded', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-storage-registry-'))
  const registryPath = path.join(root, 'registry.json')
  const oldKnown = 'a'.repeat(64)
  const oldDeclared = 'b'.repeat(64)
  try {
    await writeFile(registryPath, JSON.stringify({ known: [oldKnown], declared: [oldDeclared] }))
    const host = createPluginStorageHost({
      folderScope: grant => grant,
      request: async () => [],
      registryPath,
    })
    const token = host.begin({ sample: true })
    host.end(token)
    await host.flush()
    const persisted = JSON.parse(await readFile(registryPath, 'utf8'))
    assert.ok(persisted.known.includes(oldKnown))
    assert.ok(persisted.declared.includes(oldDeclared))
    assert.ok(persisted.known.some(scope => scope !== oldKnown && /^[a-f0-9]{64}$/.test(scope)))
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('UI network returns an empty 304 response instead of treating it as a redirect', async () => {
  const url = 'https://cdn.example.test/icon'
  const incoming = Object.assign(Readable.from([]), {
    statusCode: 304,
    headers: { 'access-control-allow-origin': '*', etag: '"v1"' },
  })
  const service = createPluginUiNetwork(['https://cdn.example.test'], {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: (_address, _options, callback) => Object.assign(new EventEmitter(), {
      end: () => callback(incoming),
    }),
  })
  assert.deepEqual(await service.fetch({ url, method: 'GET', accept: 'image/png' }), {
    status: 304, url, headers: { etag: '"v1"' }, base64: '',
  })
  service.close()
})
