import test from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { AF_UNIX_UNAVAILABLE_CODES, probeUnixDomainSocket } from '../src/unix-domain-socket.mjs'

function fakeServer(behavior) {
  const server = new EventEmitter()
  server.closed = false
  server.listen = (endpoint, callback) => { behavior.listen?.(endpoint, callback, server) }
  server.close = callback => { server.closed = true; callback?.() }
  return server
}

test('non-Linux platforms skip the AF_UNIX probe without touching the filesystem or sockets', async () => {
  for (const platform of ['darwin', 'win32', 'freebsd']) {
    const result = await probeUnixDomainSocket({
      platform,
      makeDirectory: () => { throw new Error('must not create a directory') },
      createServer: () => { throw new Error('must not create a socket') },
    })
    assert.deepEqual(result, { available: true })
  }
})

test('a Linux host that refused the AF_UNIX bind reports the allowlisted errno and cleans up', async t => {
  for (const code of AF_UNIX_UNAVAILABLE_CODES) {
    const directory = await mkdtemp(path.join(tmpdir(), 'probe-refused-'))
    let server
    const result = await probeUnixDomainSocket({
      platform: 'linux',
      makeDirectory: async () => directory,
      createServer: () => {
        server = fakeServer({ listen: (_endpoint, _callback, target) => setImmediate(() => target.emit('error', Object.assign(new Error('refused'), { code }))) })
        return server
      },
    })
    assert.deepEqual(result, { available: false, code })
    assert.equal(server.closed, true)
    await assert.rejects(access(directory))
  }
})

test('a Linux host where the AF_UNIX bind succeeds stays available and removes the probe directory', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'probe-ok-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let endpoint
  let server
  const result = await probeUnixDomainSocket({
    platform: 'linux',
    makeDirectory: async () => directory,
    createServer: () => {
      server = fakeServer({ listen: (value, callback) => { endpoint = value; callback() } })
      return server
    },
  })
  assert.deepEqual(result, { available: true })
  assert.equal(path.dirname(endpoint), directory)
  assert.equal(server.closed, true)
  await assert.rejects(access(directory))
})

test('unexpected probe errors and timeouts keep the existing single-instance behavior', async () => {
  const unexpected = await probeUnixDomainSocket({
    platform: 'linux',
    makeDirectory: async () => '/nonexistent/probe',
    createServer: () => fakeServer({ listen: (_endpoint, _callback, target) => setImmediate(() => target.emit('error', Object.assign(new Error('missing'), { code: 'ENOENT' }))) }),
    removeDirectory: async () => {},
  })
  assert.deepEqual(unexpected, { available: true })
  const missingDirectory = await probeUnixDomainSocket({ platform: 'linux', makeDirectory: async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) } })
  assert.deepEqual(missingDirectory, { available: true })
  let server
  const timedOut = await probeUnixDomainSocket({
    platform: 'linux',
    makeDirectory: async () => '/virtual/probe',
    removeDirectory: async () => {},
    createServer: () => { server = fakeServer({ listen: () => {} }); return server },
    timeoutMs: 10,
  })
  assert.deepEqual(timedOut, { available: true })
  assert.equal(server.closed, true)
})

test('the real host probe binds a temporary AF_UNIX socket and leaves no probe artifacts', { skip: process.platform === 'win32' }, async () => {
  let directory
  const result = await probeUnixDomainSocket({
    platform: 'linux',
    makeDirectory: async () => { directory = await mkdtemp(path.join(tmpdir(), 'probe-real-')); return directory },
  })
  assert.deepEqual(result, { available: true })
  assert.ok(directory)
  await assert.rejects(access(directory))
})

test('the host gates the single-instance lock and the automation bridge on the AF_UNIX probe', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  const probe = main.indexOf('await probeUnixDomainSocket({ platform: process.platform })')
  const lock = main.indexOf('app.requestSingleInstanceLock()')
  assert.ok(probe >= 0 && lock > probe, 'the AF_UNIX preflight must precede the Chromium single-instance lock')
  assert.match(main, /singleInstanceTransport\.available && !app\.requestSingleInstanceLock\(\)/)
  assert.match(main, /console\.warn\(`\[design-desktop\] Single-instance lock skipped: AF_UNIX sockets are unavailable on this host \(\$\{singleInstanceTransport\.code\}\)`\)/)
  const bridge = await readFile(new URL('../src/automation-bridge.mjs', import.meta.url), 'utf8')
  assert.ok(bridge.indexOf('await this.probeUnixSockets()') < bridge.indexOf('net.createServer('), 'the bridge probes AF_UNIX before binding its socket')
  assert.match(bridge, /fail\('UNIX_SOCKET_UNAVAILABLE', 'Local automation is unavailable because this environment blocks Unix domain sockets \(AF_UNIX\)'\)/)
})
