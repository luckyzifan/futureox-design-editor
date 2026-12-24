import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { deflateRawSync } from 'node:zlib'
import { createPluginDirectoryHost } from '../src/plugin-package.mjs'
import { createPluginStorageHost } from '../src/plugin-storage-host.mjs'
import { Sidecar } from '../src/sidecar.mjs'

const binary = process.env.FUTUREOX_BACKEND_TEST_BINARY
const key = name => Buffer.from(name, 'utf16le').swap16().toString('hex')

test('storage scopes come from canonical folder grants and opaque leases', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-scope-'))
  try {
    const directories = createPluginDirectoryHost()
    const manifest = JSON.stringify({ id: 'same.id', name: 'Test', api: '1.0.0', main: 'code.js' })
    for (const name of ['first', 'second']) {
      await mkdir(path.join(root, name))
      await writeFile(path.join(root, name, 'manifest.json'), manifest)
    }
    const seen = []
    let releaseRequest
    const host = createPluginStorageHost({
      folderScope: grant => directories.storageScope(grant),
      async request(_method, params, _bytes, assertCurrent) {
        seen.push(params.scope)
        await new Promise(resolve => { releaseRequest = resolve })
        assertCurrent()
        return []
      },
    })
    const first = await directories.take(path.join(root, 'first'))
    const older = host.begin({ folderGrant: first.grant })
    const inFlight = host.call(older, { kind: 'keys' })
    const second = await directories.take(path.join(root, 'second'))
    const active = host.begin({ folderGrant: second.grant })
    releaseRequest()
    await assert.rejects(inFlight, error => error.code === 'PLUGIN_STORAGE_SESSION')
    await assert.rejects(() => host.call(older, { kind: 'keys' }))
    assert.throws(() => host.begin({ folderGrant: first.grant }), error => error.code === 'PLUGIN_GRANT')
    const request = host.call(active, { kind: 'keys' })
    releaseRequest()
    assert.deepEqual(await request, [])
    assert.match(seen[0], /^[a-f0-9]{64}$/)
    assert.notEqual(seen[0], seen[1])
    const again = await directories.take(path.join(root, 'first'))
    assert.equal(directories.storageScope(again.grant), seen[0])
    assert.throws(() => host.begin({ folderGrant: again.grant, archiveDigest: seen[0] }))
    host.end(active)
    await assert.rejects(() => host.call(active, { kind: 'keys' }))
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) }
})

function buildStoredZip(files) {
  const locals = []
  const centrals = []
  let offset = 0
  const crcTable = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    crcTable[i] = c >>> 0
  }
  const crc32 = buf => {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, 'utf8')
    const raw = Buffer.from(content, 'utf8')
    const compressed = deflateRawSync(raw)
    const crc = crc32(raw)
    const local = Buffer.alloc(30 + nameBytes.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    nameBytes.copy(local, 30)
    locals.push(local, compressed)

    const cd = Buffer.alloc(46 + nameBytes.length)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(8, 10)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(compressed.length, 20)
    cd.writeUInt32LE(raw.length, 24)
    cd.writeUInt16LE(nameBytes.length, 28)
    cd.writeUInt32LE(offset, 42)
    nameBytes.copy(cd, 46)
    centrals.push(cd)
    offset += local.length + compressed.length
  }
  const cdBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(Object.keys(files).length, 8)
  eocd.writeUInt16LE(Object.keys(files).length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cdBuf, eocd])
}

test('registry writes are serialized/atomic and unexpected cleanup failures are reported', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-registry-'))
  try {
    const registryPath = path.join(root, 'registry.json')
    const scopes = ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)]
    const reported = []
    let failPurge = false
    const host = createPluginStorageHost({
      folderScope: grant => grant,
      registryPath,
      reportError: operation => reported.push(operation),
      async request(method, params) {
        if (failPurge) throw Object.assign(new Error('backend unavailable'), { code: 'BACKEND_UNAVAILABLE' })
        if (method === 'plugin.storage.read') return []
        return null
      },
    })
    host.begin({ folderGrant: scopes[0] })
    host.begin({ folderGrant: scopes[1] })
    host.begin({ folderGrant: scopes[2] })
    // reconcile waits for the serialized registry queue and persists every scope.
    await host.reconcileDeclaredScopes(scopes)
    const saved = JSON.parse(await readFile(registryPath, 'utf8'))
    assert.deepEqual(new Set(saved.known), new Set(scopes))
    assert.deepEqual(new Set(saved.declared), new Set(scopes))
    assert.equal(saved.known.length, 3)

    // A failed scope purge reports through the host diagnostic channel but retries later.
    assert.deepEqual(await host.reconcileDeclaredScopes([scopes[0], scopes[1]]), [scopes[2]])
    failPurge = true
    assert.deepEqual(await host.reconcileDeclaredScopes([scopes[0]]), [])
    assert.ok(reported.includes('plugin-storage-reconcile'))
    failPurge = false
    assert.deepEqual(await host.reconcileDeclaredScopes([scopes[0]]), [scopes[1]])
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) }
})

test('#2678 storage rejects archiveDigest, preserves scope across 1-byte archive upgrades, caps scopes, and purges uninstalled plugins', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-storage-2678-'))
  try {
    const directories = createPluginDirectoryHost()
    const archiveA = path.join(root, 'plugin-a.zip')
    const archiveB = path.join(root, 'plugin-b.zip')
    const manifest = JSON.stringify({ id: 'shared.id', name: 'A', api: '1.0.0', main: 'code.js' })
    await writeFile(archiveA, buildStoredZip({ 'manifest.json': manifest, 'code.js': 'figma.closePlugin("v1")' }))
    await writeFile(archiveB, buildStoredZip({ 'manifest.json': manifest, 'code.js': 'figma.closePlugin("other")' }))

    const grantA1 = await directories.takeArchive(archiveA)
    const scopeA1 = directories.storageScope(grantA1.grant)
    // 1-byte archive upgrade at same path preserves host-owned scope!
    await writeFile(archiveA, buildStoredZip({ 'manifest.json': manifest, 'code.js': 'figma.closePlugin("v2!")' }))
    const grantA2 = await directories.takeArchive(archiveA)
    const scopeA2 = directories.storageScope(grantA2.grant)
    assert.equal(scopeA2, scopeA1)

    // Distinct archive path with identical manifest.id gets an isolated scope!
    const grantB = await directories.takeArchive(archiveB)
    const scopeB = directories.storageScope(grantB.grant)
    assert.notEqual(scopeB, scopeA1)

    // Mock SQLite store backing plugin-storage-host
    const store = new Map()
    const registryPath = path.join(root, 'scopes.json')
    const scopesByGrant = new Map([
      ['g1', '1'.repeat(64)],
      ['g2', '2'.repeat(64)],
      ['g3', '3'.repeat(64)],
      ['g4', '4'.repeat(64)],
    ])
    const host = createPluginStorageHost({
      folderScope: grant => {
        const s = scopesByGrant.get(grant)
        if (!s) throw Object.assign(new Error('Unknown grant'), { code: 'PLUGIN_GRANT' })
        return s
      },
      registryPath: () => registryPath,
      maxScopes: 3,
      async request(method, params) {
        const bucket = store.get(params.scope) ?? new Map()
        store.set(params.scope, bucket)
        if (method === 'plugin.storage.read' && params.operation.kind === 'keys') return [...bucket.keys()]
        if (method === 'plugin.storage.write' && params.operation.kind === 'set') {
          bucket.set(params.operation.key, params.operation.value)
          return null
        }
        if (method === 'plugin.storage.write' && params.operation.kind === 'delete') {
          bucket.delete(params.operation.key)
          return null
        }
        return null
      },
    })

    // Caller-supplied archiveDigest is strictly rejected
    assert.throws(() => host.begin({ archiveDigest: 'a'.repeat(64) }), /Invalid desktop request|Invalid plugin storage origin/)

    // Initial declared scan registers g1, g2, g3 as installed plugins
    await host.reconcileDeclaredScopes(['1'.repeat(64), '2'.repeat(64), '3'.repeat(64)])
    // Create 3 distinct scopes up to maxScopes = 3
    for (const grant of ['g1', 'g2', 'g3']) {
      const lease = host.begin({ folderGrant: grant })
      await host.call(lease, { kind: 'set', key: key('token'), value: { kind: 'json', json: '"secret"' } })
      host.end(lease)
    }
    // 4th distinct scope is blocked fail-closed (prevents 52-request 256 MiB SQLite DoS)
    assert.throws(() => host.begin({ folderGrant: 'g4' }), error => error.code === 'PLUGIN_STORAGE_LIMIT')

    // Reconciling declared scopes purges uninstalled g2 & g3 from SQLite and frees slots
    const purged = await host.reconcileDeclaredScopes(['1'.repeat(64)])
    assert.deepEqual(new Set(purged), new Set(['2'.repeat(64), '3'.repeat(64)]))
    assert.equal(store.get('1'.repeat(64)).size, 1)
    assert.equal(store.get('2'.repeat(64)).size, 0)
    assert.equal(store.get('3'.repeat(64)).size, 0)

    // Freed capacity now admits g4
    const lease4 = host.begin({ folderGrant: 'g4' })
    await host.call(lease4, { kind: 'set', key: key('fresh'), value: { kind: 'json', json: '1' } })
    host.end(lease4)
    assert.equal(store.get('4'.repeat(64)).size, 1)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('#4597 LRU-evicts inactive ad-hoc plugin storage scopes past capacity while preserving declared plugins and bounded quota', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-storage-4597-'))
  try {
    const store = new Map()
    const registryPath = path.join(root, 'plugin-storage-scopes.json')
    const scopeOf = index => index.toString(16).padStart(64, '0')
    const host = createPluginStorageHost({
      folderScope: grant => grant,
      registryPath: () => registryPath,
      maxScopes: 3,
      async request(method, params) {
        const bucket = store.get(params.scope) ?? new Map()
        store.set(params.scope, bucket)
        if (method === 'plugin.storage.read' && params.operation.kind === 'keys') return [...bucket.keys()]
        if (method === 'plugin.storage.read' && params.operation.kind === 'get') return bucket.get(params.operation.key) ?? null
        if (method === 'plugin.storage.write' && params.operation.kind === 'set') {
          bucket.set(params.operation.key, params.operation.value)
          return null
        }
        if (method === 'plugin.storage.write' && params.operation.kind === 'delete') {
          bucket.delete(params.operation.key)
          return null
        }
        return null
      },
    })

    // Pin scope 1 as an installed declared plugin; scopes 2..6 are ad-hoc folder plugins.
    const declared = scopeOf(1)
    await host.reconcileDeclaredScopes([declared])
    const declaredLease = host.begin({ folderGrant: declared })
    await host.call(declaredLease, { kind: 'set', key: key('pin'), value: { kind: 'json', json: '"installed"' } })
    host.end(declaredLease)

    // Load 5 consecutive ad-hoc plugins (well past maxScopes = 3): none fail with PLUGIN_STORAGE_LIMIT.
    for (let i = 2; i <= 6; i++) {
      const scope = scopeOf(i)
      const lease = host.begin({ folderGrant: scope })
      await host.call(lease, { kind: 'set', key: key('n'), value: { kind: 'json', json: String(i) } })
      host.end(lease)
    }

    // Wait for serialized registry persistence & evicted SQLite cleanup via a reconcile check.
    await host.reconcileDeclaredScopes([declared])
    const saved = JSON.parse(await readFile(registryPath, 'utf8'))
    assert.equal(saved.known.length, 3)
    assert.ok(saved.known.includes(declared))
    assert.ok(saved.known.includes(scopeOf(5)))
    assert.ok(saved.known.includes(scopeOf(6)))
    // Installed plugin's storage survived intact; evicted ad-hoc scopes (2, 3, 4) were purged from SQLite.
    assert.equal(store.get(declared).size, 1)
    assert.equal(store.get(scopeOf(2)).size, 0)
    assert.equal(store.get(scopeOf(3)).size, 0)
    assert.equal(store.get(scopeOf(4)).size, 0)
    assert.equal(store.get(scopeOf(5)).size, 1)
    assert.equal(store.get(scopeOf(6)).size, 1)

    // Reopening a previously evicted ad-hoc scope succeeds cleanly with fresh empty storage.
    const reopen = host.begin({ folderGrant: scopeOf(2) })
    assert.deepEqual(await host.call(reopen, { kind: 'keys' }), [])
    host.end(reopen)
    await host.reconcileDeclaredScopes([declared])
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('plugin preferences persist across native processes and keep quotas atomic', { skip: !binary }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-plugin-sqlite-'))
  const db = path.join(root, 'plugin-storage.sqlite3')
  const scope = 'a'.repeat(64)
  const other = 'b'.repeat(64)
  const backends = []
  const start = index => {
    const backend = new Sidecar(binary, path.join(root, 'recovery-' + index), {
      catalogDb: path.join(root, 'catalog-' + index + '.sqlite3'), pluginStorageDb: db,
    })
    backends.push(backend)
    return backend
  }
  const read = (backend, operation, owner = scope) => backend.request('plugin.storage.read', { scope: owner, operation })
  const write = (backend, operation, owner = scope) => backend.request('plugin.storage.write', { scope: owner, operation })
  try {
    const first = start(1)
    const second = start(2)
    await Promise.all([first.request('health'), second.request('health')])
    const json = { kind: 'json', json: '{"answer":7,"escaped":"\\ud83d"}' }
    const bytes = { kind: 'bytes', rawBytes: 6, parts: ['AAEC', 'AwQF'] }
    const note = key('note')
    const image = key('图😀')
    await Promise.all([
      write(first, { kind: 'set', key: note, value: json }),
      write(second, { kind: 'set', key: image, value: bytes }),
    ])
    assert.deepEqual(await read(first, { kind: 'get', key: note }, other), null)
    await assert.rejects(
      write(first, { kind: 'set', key: note, value: { kind: 'json', json: '"' + 'x'.repeat(5 * 1024 * 1024) + '"' } }),
      error => error.code === 'PLUGIN_STORAGE_LIMIT',
    )
    assert.deepEqual(await read(second, { kind: 'get', key: note }), json)
    await assert.rejects(
      write(first, { kind: 'set', key: note, value: { kind: 'bytes', rawBytes: 1, parts: ['AQI='] } }),
      error => error.code === 'PLUGIN_STORAGE_INVALID',
    )
    await write(first, { kind: 'set', key: key('undefined'), value: { kind: 'undefined' } })
    await Promise.all([first.stop(), second.stop()])
    assert.equal((await readFile(db)).subarray(0, 16).toString(), 'SQLite format 3\0')
    const restarted = start(3)
    assert.deepEqual(await read(restarted, { kind: 'get', key: image }), bytes)
    assert.deepEqual(await read(restarted, { kind: 'get', key: note }), json)
    assert.deepEqual(await read(restarted, { kind: 'get', key: key('undefined') }), { kind: 'undefined' })
    assert.deepEqual(new Set(await read(restarted, { kind: 'keys' })), new Set([note, image, key('undefined')]))
    await write(restarted, { kind: 'delete', key: image })
    assert.deepEqual(await read(restarted, { kind: 'get', key: image }), null)
  } finally {
    await Promise.all(backends.map(backend => backend.stop()))
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})
