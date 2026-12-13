import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { cloudBaseUrl, createCloudCollaboration } from '../src/cloud-collaboration.mjs'

test('only public HTTPS service paths are allowed by default; loopback HTTP requires explicit dev opt-in (#2663)', () => {
  assert.equal(cloudBaseUrl('https://futureox.com/desgin/'), 'https://futureox.com/desgin')
  assert.equal(cloudBaseUrl('http://127.0.0.1:54321/desgin', { allowInsecureLoopback: true }), 'http://127.0.0.1:54321/desgin')
  assert.equal(cloudBaseUrl('http://localhost:8080/api', { allowInsecureLoopback: true }), 'http://localhost:8080/api')
  for (const value of [
    'http://futureox.com/desgin',
    'https://x:y@futureox.com/',
    'https://futureox.com/desgin?secret=1',
    'https://futureox.com/desgin%2fother',
    'https://futureox.com//another',
    'https://169.254.169.254',
    'https://10.0.0.1/internal',
    'https://172.16.0.1/private',
    'https://192.168.1.10',
    'https://100.64.0.1',
    'https://[::ffff:127.0.0.1]',
    'https://[::1]/',
    'https://[fe80::1]/',
    'https://[fd00:ec2::254]/',
    'https://metadata.google.internal/',
    'http://127.0.0.1:3927',
    'http://localhost:8080',
    'https://localhost:8443',
  ]) {
    assert.throws(() => cloudBaseUrl(value), `expected default cloudBaseUrl to reject ${value}`)
  }
  for (const value of [
    'https://169.254.169.254',
    'https://10.0.0.1/internal',
    'https://[::ffff:127.0.0.1]',
    'http://10.0.0.1:8080',
    'http://futureox.com/desgin',
  ]) {
    assert.throws(() => cloudBaseUrl(value, { allowInsecureLoopback: true }), `expected opted-in cloudBaseUrl to still reject ${value}`)
  }
})

test('local is the default, IPC uses the configured path, and a committed local receipt restores its cloud cursor', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'design-cloud-host-'))
  const calls = [], token = 'v'.repeat(32), baseUrl = 'https://futureox.com/desgin', id = randomUUID()
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: () => Buffer.from('opaque credential'),
    decryptString: () => token,
  }
  const create = (findLocalMutation = async () => null) => createCloudCollaboration({
    root: () => dir, safeStorage, documentLimit: 4096, platform: 'darwin', findLocalMutation,
    fetchImpl: async (url, options) => {
      calls.push({ url, method: options.method, redirect: options.redirect })
      assert.equal(options.headers.Authorization, 'Bearer '+token)
      return Response.json([])
    },
  })
  try {
    const first = create()
    assert.equal((await first.status()).enabled, false)
    assert.deepEqual(calls, [])
    const active = await first.configure({ enabled: true, baseUrl, token })
    assert(active.handle)
    const settings = await readFile(path.join(dir, 'collaboration-v1/settings.json'), 'utf8')
    assert(!settings.includes(token))
    await assert.rejects(first.request({ handle: active.handle, callId: randomUUID(), method: 'GET', target: 'https://bad.test/' }))
    await assert.rejects(
      first.request({ handle: active.handle, callId: randomUUID(), method: 'POST', target: '/documents/' + id + '/branches', body: '{}' }),
      { code: 'unsupported_feature', feature: 'document_branching_merge' },
    )
    await assert.rejects(
      first.request({ handle: active.handle, callId: randomUUID(), method: 'POST', target: '/documents/' + id + '/merge', body: '{}' }),
      { code: 'unsupported_feature', feature: 'document_branching_merge' },
    )
    const mutationId = randomUUID()
    await first.writeCursor({ handle: active.handle, id, cursor: {
      revision: 3, pending: { requestId: randomUUID(), localRevision: 7 }, applying: { revision: 5, mutationId },
    } })
    const restarted = create(async (documentId, mutation) => {
      assert.equal(documentId, id); assert.equal(mutation, mutationId); return 8
    })
    const resumed = await restarted.status()
    assert(resumed.enabled && resumed.handle)
    assert.deepEqual((await restarted.readCursor({ handle: resumed.handle, id })).cursor, { revision: 5 })
    await restarted.request({ handle: resumed.handle, callId: randomUUID(), method: 'GET', target: '/documents/' + id + '/versions/5' })
    assert.deepEqual(calls, [
      { url: baseUrl+'/api/design/documents', method: 'GET', redirect: 'error' },
      { url: baseUrl+'/api/design/documents/'+id+'/versions/5', method: 'GET', redirect: 'error' },
    ])
    const disabled = await restarted.configure({ enabled: false })
    assert.equal(disabled.enabled, false)
    assert.equal(disabled.remembersToken, false)
    const afterDisable = JSON.parse(await readFile(path.join(dir, 'collaboration-v1/settings.json'), 'utf8'))
    assert.equal(afterDisable.enabled, false)
    assert.equal(afterDisable.secret, undefined)
    await assert.rejects(restarted.configure({ enabled: true, baseUrl, token: '' }))
    await assert.rejects(restarted.request({ handle: resumed.handle, callId: randomUUID(), method: 'GET', target: '/documents' }))
    assert.equal((await create().status()).enabled, false)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('configure blocks SSRF/DNS-rebinding targets before attaching Bearer tokens and recovers from corrupt settings & cursor (#2663)', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'design-cloud-sec-2663-'))
  const token = 't'.repeat(32)
  const docId = randomUUID()
  let fetchCalls = 0
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value, 'utf8'),
    decryptString: buf => buf.toString('utf8'),
  }
  const make = (extra = {}) => createCloudCollaboration({
    root: () => dir, safeStorage, documentLimit: 4096, platform: 'darwin',
    findLocalMutation: async () => null,
    fetchImpl: async () => { fetchCalls += 1; return Response.json([]) },
    ...extra,
  })
  try {
    const cloud = make()
    for (const bad of ['https://169.254.169.254', 'https://10.0.0.1/internal', 'https://[::ffff:127.0.0.1]', 'http://127.0.0.1:3927', 'http://localhost:8080']) {
      await assert.rejects(cloud.configure({ enabled: true, baseUrl: bad, token }))
    }
    assert.equal(fetchCalls, 0)

    // DNS rebinding to metadata/private IP is blocked before fetchImpl ever sees the Bearer token.
    const dnsCloud = make({
      lookupImpl: async () => [{ address: '169.254.169.254', family: 4 }],
    })
    await assert.rejects(dnsCloud.configure({ enabled: true, baseUrl: 'https://rebind.example.com', token }))
    assert.equal(fetchCalls, 0)

    // Corrupt settings.json fails closed and does not lock configure({ enabled: false }) or re-enabling.
    await mkdir(path.join(dir, 'collaboration-v1'), { recursive: true })
    await writeFile(path.join(dir, 'collaboration-v1/settings.json'), '{corrupt', 'utf8')
    const recovered = make()
    assert.deepEqual(await recovered.status(), { status: 'ok', enabled: false, baseUrl: undefined, handle: undefined, remembersToken: false })
    const disabled = await recovered.configure({ enabled: false })
    assert.equal(disabled.enabled, false)
    assert.equal(disabled.remembersToken, false)
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'collaboration-v1/settings.json'), 'utf8')), { version: 1, enabled: false })

    // Enable validly, write corrupt cursor file, and confirm readCursor recovers cleanly instead of throwing.
    const active = await recovered.configure({ enabled: true, baseUrl: 'https://futureox.com/desgin', token })
    assert.equal(fetchCalls, 1)
    const scope = createHash('sha256').update('https://futureox.com/desgin').update('\0').update(token).digest('hex')
    const cursorPath = path.join(dir, 'collaboration-v1', scope, docId + '.json')
    await mkdir(path.dirname(cursorPath), { recursive: true })
    await writeFile(cursorPath, '{corrupt', 'utf8')
    assert.deepEqual(await recovered.readCursor({ handle: active.handle, id: docId }), { status: 'ok', cursor: null })
  } finally { await rm(dir, { recursive: true, force: true }) }
})
