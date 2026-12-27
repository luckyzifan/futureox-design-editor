import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createPluginRuntimeNetwork, createPluginUiNavigationPolicy, createPluginUiNetwork, isPublicSuffixHost, isRestrictedIp, isTransparentProxyFakeIp } from '../src/plugin-ui-network.mjs'
import { createPluginUiHost } from '../src/plugin-ui.mjs'

const url = 'https://cdn.example.test/icon'
const publicAddress = '93.184.216.34'
const pattern = ['https://cdn.example.test']
const query = { url, method: 'GET', accept: 'image/png' }

function incoming({ status = 200, headers = {}, bytes = Buffer.from('icon') } = {}) {
  return Object.assign(Readable.from([bytes]), { statusCode: status, headers })
}

test('the UI fetch broker pins the manifest-approved public DNS answer', async () => {
  let opened = 0
  const service = createPluginUiNetwork(pattern, {
    lookup: async (host, options) => {
      assert.equal(host, 'cdn.example.test')
      assert.deepEqual(options, { family: 4, all: true })
      return [{ address: publicAddress, family: 4 }]
    },
    request(address, options, callback) {
      const outgoing = new EventEmitter()
      outgoing.end = () => {
        opened += 1
        assert.equal(address.href, url)
        assert.equal(options.servername, 'cdn.example.test')
        assert.equal(options.rejectUnauthorized, true)
        assert.equal(options.agent, false)
        assert.deepEqual(options.headers, { accept: 'image/png', 'accept-encoding': 'identity', origin: 'null' })
        options.lookup('cdn.example.test', {}, (error, connected, family) => {
          assert.equal(error, null)
          assert.equal(connected, publicAddress)
          assert.equal(family, 4)
        })
        callback(incoming({ headers: { 'access-control-allow-origin': '*', 'content-type': 'image/png', 'set-cookie': 'ignored' } }))
      }
      return outgoing
    },
  })
  assert.deepEqual(await service.fetch(query), {
    status: 200, url, headers: { 'content-type': 'image/png' }, base64: Buffer.from('icon').toString('base64'),
  })
  await assert.rejects(() => service.fetch({ ...query, url: 'https://other.example.test/icon' }))
  await assert.rejects(() => service.fetch({ ...query, method: 'TRACE' }))
  assert.equal(opened, 1)
  service.close()
  await assert.rejects(() => service.fetch(query))
})

test('UI network refuses private resolver results, redirects, non-public responses and oversized bodies', async () => {
  let opened = 0
  const privateNetwork = createPluginUiNetwork(pattern, {
    lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    request: () => { opened += 1 },
  })
  await assert.rejects(() => privateNetwork.fetch(query))
  assert.equal(opened, 0)
  for (const options of [
    { status: 302, headers: { 'access-control-allow-origin': '*', location: url } },
    { status: 200, headers: {} },
    { headers: { 'access-control-allow-origin': '*' }, bytes: Buffer.alloc(1024 * 1024 + 1) },
  ]) {
    const service = createPluginUiNetwork(pattern, {
      lookup: async () => [{ address: publicAddress, family: 4 }],
      request: (_address, _resolved, callback) => Object.assign(new EventEmitter(), { end: () => callback(incoming(options)) }),
    })
    await assert.rejects(() => service.fetch(query))
  }
})

test('the desktop UI fetch handler accepts only its active sandbox window and main frame', async () => {
  let handler
  let window
  let cancelled = false
  const request = { status: 200, headers: {}, url, base64: '' }
  const host = createPluginUiHost({
    BrowserWindow: class extends EventEmitter {
      constructor() {
        super()
        this.webContents = Object.assign(new EventEmitter(), { mainFrame: {}, setWindowOpenHandler() {} })
        window = this
      }
      isDestroyed() { return false }
      loadURL() { return Promise.resolve() }
      close() { this.emit('closed') }
    },
    session: { fromPartition() { return { setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {} } } } },
    ipcMain: { on() {}, handle(_channel, callback) { handler = callback } },
    preloadPath: '/plugin-ui-preload.cjs',
    send() {},
    network: domains => {
      assert.deepEqual(domains, pattern)
      return { fetch: async () => request, close() { cancelled = true } }
    },
  })
  await host.open({ html: '<p>Plugin UI</p>', allowedDomains: pattern })
  const sender = window.webContents
  const active = { sender, senderFrame: sender.mainFrame }
  assert.equal((await handler({ sender, senderFrame: {} }, query)).ok, false)
  assert.deepEqual(await handler(active, query), { ok: true, response: request })
  host.close()
  assert.equal(cancelled, true)
  assert.equal((await handler(active, query)).ok, false)
})

test('#2677 #2678 plugin-ui-network blocks IPv6 private/mapped/metadata IPs, public-suffix wildcards, and supports path-prefix rules', async () => {
  for (const blockedIp of [
    '::1', '::', 'fc00::1', 'fd00::1', 'fe80::1', 'fec0::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:169.254.169.254', '::ffff:10.0.0.1',
    '64:ff9b::127.0.0.1', '2001:db8::1', '127.0.0.1', '169.254.169.254', '10.0.0.5',
  ]) {
    assert.equal(isRestrictedIp(blockedIp), true, `Expected ${blockedIp} to be restricted`)
  }
  assert.equal(isRestrictedIp('93.184.216.34'), false)
  assert.equal(isRestrictedIp('2606:2800:220:1:248:1893:25c8:1946'), false)

  // Public-suffix wildcards rejected
  for (const suffix of ['co.uk', 'com.cn', 'com', 'github.io', 'pages.dev', 'amazonaws.com']) {
    assert.equal(isPublicSuffixHost(suffix), true, `Expected ${suffix} to be rejected as public suffix`)
  }
  assert.equal(isPublicSuffixHost('example.com'), false)

  // Overly broad *.co.uk / *.github.io rules never match
  const broad = createPluginUiNetwork(['https://*.co.uk', 'https://*.github.io'], {
    lookup: async () => [{ address: publicAddress, family: 4 }],
    request: () => { throw new Error('must not be called') },
  })
  await assert.rejects(() => broad.fetch({ url: 'https://bank.co.uk/api', method: 'GET' }))
  await assert.rejects(() => broad.fetch({ url: 'https://victim.github.io/token', method: 'GET' }))

  // Path-prefix allowlist permits exact prefix + subpaths, rejects sibling prefix /v10
  const seenUrls = []
  const pathScoped = createPluginUiNetwork(['https://api.example.test/v1/'], {
    lookup: async () => [{ address: publicAddress, family: 4 }],
    request(address, _options, callback) {
      seenUrls.push(address.href)
      return Object.assign(new EventEmitter(), {
        end: () => callback(incoming({ headers: { 'access-control-allow-origin': '*' }, bytes: Buffer.from('ok') })),
      })
    },
  })
  assert.equal((await pathScoped.fetch({ url: 'https://api.example.test/v1/items', method: 'GET', accept: 'application/json' })).status, 200)
  await assert.rejects(() => pathScoped.fetch({ url: 'https://api.example.test/v10/items', method: 'GET', accept: 'application/json' }))
  await assert.rejects(() => pathScoped.fetch({ url: 'https://api.example.test/v2/items', method: 'GET', accept: 'application/json' }))
  assert.deepEqual(seenUrls, ['https://api.example.test/v1/items'])
})

test('#2677 createPluginRuntimeNetwork blocks 307/308 POST redirect SSRF, IPv6 private DNS, custom ports, and strips cross-origin Authorization', async () => {
  const calls = []
  const runtimeNet = createPluginRuntimeNetwork({
    lookup: async host => {
      if (host === 'v6private.example.test') return [{ address: '::ffff:169.254.169.254', family: 6 }]
      return [{ address: publicAddress, family: 4 }]
    },
    request(address, options, callback) {
      calls.push({ url: address.href, method: options.method, headers: { ...options.headers } })
      const outgoing = new EventEmitter()
      outgoing.write = () => true
      outgoing.end = () => {
        if (address.href === 'https://api.example.test/ssrf-307') {
          callback(incoming({ status: 307, headers: { location: 'http://169.254.169.254/latest/meta-data/' } }))
          return
        }
        if (address.href === 'https://api.example.test/hop') {
          callback(incoming({ status: 307, headers: { location: 'https://cdn.example.test/final' } }))
          return
        }
        callback(incoming({ status: 200, headers: { 'content-type': 'application/json' }, bytes: Buffer.from('{"ok":true}') }))
      }
      return outgoing
    },
  })

  // 307 POST redirect to metadata service MUST fail closed before contacting metadata IP
  await assert.rejects(() => runtimeNet.fetch({
    url: 'https://api.example.test/ssrf-307',
    method: 'POST',
    headers: { authorization: 'Bearer secret', 'content-type': 'application/json' },
    body: '{"a":1}',
  }, ['https://api.example.test']))
  assert.equal(calls.length, 1)

  // Private IPv6 AAAA answer rejected
  await assert.rejects(() => runtimeNet.fetch({
    url: 'https://v6private.example.test/x',
    method: 'GET',
  }, ['https://*.example.test']))

  // Arbitrary port rejected
  await assert.rejects(() => runtimeNet.fetch({
    url: 'https://api.example.test:9222/json',
    method: 'GET',
  }, ['https://api.example.test']))

  // Cross-origin 307 redirect between two allowed domains strips Authorization
  calls.length = 0
  const ok = await runtimeNet.fetch({
    url: 'https://api.example.test/hop',
    method: 'POST',
    headers: { authorization: 'Bearer secret', 'x-trace': '1' },
    body: 'payload',
  }, ['https://api.example.test', 'https://cdn.example.test'])
  assert.equal(ok.status, 200)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].headers.authorization, 'Bearer secret')
  assert.equal(calls[1].headers.authorization, undefined)
  assert.equal(calls[1].headers['x-trace'], '1')
  assert.equal(calls[1].method, 'POST')
})

test('#4938 transparent proxy fake-IP (198.18.0.0/15) is admitted for allowlisted public HTTPS hosts with strict TLS while private/mixed/IP-literal targets remain blocked', async () => {
  assert.equal(isRestrictedIp('198.18.128.5'), true)
  assert.equal(isTransparentProxyFakeIp('198.18.128.5'), true)
  assert.equal(isTransparentProxyFakeIp('198.19.255.254'), true)
  assert.equal(isTransparentProxyFakeIp('127.0.0.1'), false)
  assert.equal(isTransparentProxyFakeIp('198.20.0.1'), false)

  let tlsChecked = false
  const runtimeNet = createPluginRuntimeNetwork({
    lookup: async host => {
      if (host === 'raw.githubusercontent.com') return [{ address: '198.18.128.5', family: 4 }]
      if (host === 'mixed.example.test') return [{ address: '198.18.128.5', family: 4 }, { address: '127.0.0.1', family: 4 }]
      return [{ address: '10.0.0.1', family: 4 }]
    },
    request(address, options, callback) {
      assert.equal(options.servername, 'raw.githubusercontent.com')
      assert.equal(options.rejectUnauthorized, true)
      tlsChecked = true
      return Object.assign(new EventEmitter(), {
        end: () => callback(incoming({ headers: { 'content-type': 'text/plain' }, bytes: Buffer.from('catalog-ok') })),
      })
    },
  })
  const fetched = await runtimeNet.fetch(
    { url: 'https://raw.githubusercontent.com/figma/community-resources/main/plugins/README.md', method: 'GET' },
    ['https://raw.githubusercontent.com'],
  )
  assert.equal(fetched.status, 200)
  assert.equal(Buffer.from(fetched.base64, 'base64').toString('utf8'), 'catalog-ok')
  assert.equal(tlsChecked, true)

  // Mixed fake-IP + loopback MUST still fail closed
  await assert.rejects(() => runtimeNet.fetch(
    { url: 'https://mixed.example.test/data', method: 'GET' },
    ['https://mixed.example.test'],
  ), error => error.code === 'PLUGIN_NETWORK_DENIED')

  // Direct IP literal MUST still fail closed even in 198.18.0.0/15
  await assert.rejects(() => runtimeNet.fetch(
    { url: 'https://198.18.128.5/data', method: 'GET' },
    ['https://198.18.128.5'],
  ), error => error.code === 'PLUGIN_NETWORK_DENIED')

  // UI network broker also allows transparent proxy fake-IP for allowlisted public HTTPS hosts (Capital #4933)
  const uiNet = createPluginUiNetwork(['https://api.sampleapis.com'], {
    lookup: async () => [{ address: '198.18.128.12', family: 4 }],
    request(_address, options, callback) {
      assert.equal(options.servername, 'api.sampleapis.com')
      assert.equal(options.rejectUnauthorized, true)
      return Object.assign(new EventEmitter(), {
        end: () => callback(incoming({ headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, bytes: Buffer.from('[{"name":"France"}]') })),
      })
    },
  })
  const uiRes = await uiNet.fetch({ url: 'https://api.sampleapis.com/countries/countries', method: 'GET', accept: 'application/json' })
  assert.equal(uiRes.status, 200)
  assert.equal(Buffer.from(uiRes.base64, 'base64').toString('utf8'), '[{"name":"France"}]')
})

test('plugin navigation checks decoded paths, named loopback ports and redirect bounds', () => {
  const policy = createPluginUiNavigationPolicy(['https://cdn.example.test/v1', '*'])
  assert.equal(policy.allows('https://cdn.example.test/v1/icon%20one'), true)
  for (const path of ['..%2Fprivate', 'a%5c..%5cprivate', '%00', '%ff']) {
    assert.equal(policy.allows('https://cdn.example.test/v1/' + path), false)
    assert.equal(policy.allows('http://localhost:4004/' + path), false)
  }
  assert.equal(policy.allows('http://localhost:0/'), false)
  assert.equal(createPluginUiNavigationPolicy(['http://localhost:0']).allows('http://localhost:0/'), false)
  for (const maxRedirects of [Infinity, -1, 1.5, 6]) {
    assert.throws(() => createPluginUiNetwork(pattern, { maxRedirects }), /Invalid plugin network policy/)
  }
  for (const ip of ['2001:2::1', '2001:20::1', '2001:2f::1', '3fff::1']) assert.equal(isRestrictedIp(ip), true)
})

function localTransport(replies) {
  const calls = []
  return {
    calls,
    lookup: async () => [{ address: publicAddress, family: 4 }],
    request(address, options, callback) {
      calls.push(options)
      const reply = replies.shift() ?? {}
      const headers = { 'access-control-allow-origin': '*', ...reply.headers }
      return Object.assign(new EventEmitter(), { end: () => callback(incoming({ ...reply, headers })) })
    },
  }
}

test('manual redirects always return headers and never disclose a disallowed target', async () => {
  const transport = localTransport([{ status: 302 }, { status: 302, headers: { location: '/public' } },
    { status: 302, headers: { location: 'http://127.0.0.1/' } }])
  const ui = createPluginUiNetwork(pattern, transport)
  const manual = { ...query, redirect: 'manual' }
  assert.deepEqual((await ui.fetch(manual)).headers, {})
  assert.deepEqual((await ui.fetch(manual)).headers, { location: '/public' })
  await assert.rejects(ui.fetch(manual), { code: 'PLUGIN_NETWORK_DENIED' })
  assert.equal(transport.calls.length, 3)
})

test('both plugin fetch paths preserve HEAD across 303 and never deliver a body', async () => {
  for (const ui of [true, false]) {
    const transport = localTransport([{ status: 303, headers: { location: '/next' } }])
    const broker = ui ? createPluginUiNetwork(pattern, transport) : createPluginRuntimeNetwork(transport)
    const response = await broker.fetch({ url, method: 'HEAD' }, pattern)
    assert.deepEqual(transport.calls.map(call => call.method), ['HEAD', 'HEAD'])
    assert.equal(response.base64, '')
  }
})

test('invalid request headers fail before transport and user header budget is counted separately from host headers', async () => {
  const transport = localTransport([{}, {}])
  const broker = createPluginUiNetwork(pattern, transport)
  const headersOf = count => Object.fromEntries(Array.from({ length: count }, (_, i) => ['x-test-' + i, 'a']))
  for (const headers of [{ Cookie: 'value' }, { Host: 'host' }, { 'Bad\r\nKey': 'x' }, { X: 'a', x: 'b' },
    { ['__proto__']: 'reserved' }, headersOf(21)]) {
    await assert.rejects(broker.fetch({ url, headers }), { code: 'PLUGIN_NETWORK_DENIED' })
  }
  assert.equal(transport.calls.length, 0)
  await broker.fetch({ url, headers: headersOf(19) })
  assert.equal(Object.keys(transport.calls[0].headers).length, 22)
  await broker.fetch({ url, headers: headersOf(20) })
  assert.equal(Object.keys(transport.calls[1].headers).length, 23)
})
