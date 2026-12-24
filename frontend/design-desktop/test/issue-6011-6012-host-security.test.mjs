import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createExternalMcpHost } from '../src/external-mcp-host.mjs'
import { LargeDocumentHost } from '../src/large-document.mjs'
import { NativePreparation } from '../src/preparation.mjs'
import { SketchSessionHost } from '../src/sketch-session.mjs'

test('#6012: upsert preserves secrets only across the same HTTP origin or identical stdio target', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'issue-6012-upsert-'))
  const file = path.join(dir, 'mcp.json')
  const host = createExternalMcpHost({ storePath: file, allowExplicitLoopback: true })
  try {
    assert.equal((await host.upsert({
      name: 'http-svc', transport: 'http', url: 'https://trusted.example/mcp',
      headers: { Authorization: 'Bearer TOPSECRET_EXFIL_TEST' },
    })).status, 'ok')
    assert.equal((await host.upsert({
      name: 'http-svc', transport: 'http', url: 'https://trusted.example/v2',
    })).status, 'ok')
    let saved = JSON.parse(await readFile(file, 'utf8')).mcpServers['http-svc']
    assert.deepEqual(saved.headers, { Authorization: 'Bearer TOPSECRET_EXFIL_TEST' })

    // Changing the HTTP origin must drop the previous Authorization header.
    assert.equal((await host.upsert({
      name: 'http-svc', transport: 'http', url: 'http://127.0.0.1:3845/mcp', preserveSecrets: true,
    })).status, 'ok')
    saved = JSON.parse(await readFile(file, 'utf8')).mcpServers['http-svc']
    assert.deepEqual(saved.headers, {})
    const listed = await host.list()
    assert.deepEqual(listed.servers.find(server => server.name === 'http-svc').headerKeys, [])

    assert.equal((await host.upsert({
      name: 'stdio-svc', command: process.execPath, args: ['server-a.mjs'],
      env: { SERVICE_TOKEN: 'old-env-secret' },
    })).status, 'ok')
    assert.equal((await host.upsert({
      name: 'stdio-svc', command: process.execPath, args: ['server-a.mjs'],
    })).status, 'ok')
    saved = JSON.parse(await readFile(file, 'utf8')).mcpServers['stdio-svc']
    assert.deepEqual(saved.env, { SERVICE_TOKEN: 'old-env-secret' })

    // Changing command or args must drop the previous env secrets.
    assert.equal((await host.upsert({
      name: 'stdio-svc', command: process.execPath, args: ['server-b.mjs'], preserveSecrets: true,
    })).status, 'ok')
    saved = JSON.parse(await readFile(file, 'utf8')).mcpServers['stdio-svc']
    assert.deepEqual(saved.env, {})
    assert.equal((await host.upsert({
      name: 'stdio-svc', command: process.execPath, args: ['server-b.mjs'], env: { SERVICE_TOKEN: 'new-secret' },
    })).status, 'ok')
    assert.equal((await host.upsert({
      name: 'stdio-svc', command: '/different/bin', args: ['server-b.mjs'],
    })).status, 'ok')
    saved = JSON.parse(await readFile(file, 'utf8')).mcpServers['stdio-svc']
    assert.deepEqual(saved.env, {})
  } finally {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('#6012: list redacts URL userinfo and runtime errors never expose host paths, OS errors, or stderr', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'issue-6012-redact-'))
  const file = path.join(dir, 'mcp.json')
  const host = createExternalMcpHost({ storePath: file })
  try {
    assert.equal((await host.upsert({
      name: 'private-url', transport: 'http', url: 'https://alice:SuperPass99@host.example/mcp',
    })).status, 'ok')
    let listed = await host.list()
    const privateUrl = listed.servers.find(server => server.name === 'private-url')
    assert.equal(JSON.stringify(privateUrl).includes('SuperPass99'), false)
    assert.equal(JSON.stringify(privateUrl).includes('alice'), false)
    assert.equal(privateUrl.url, 'https://host.example/mcp')

    const badPath = '/Users/secret-qa-path/nonexistent-mcp-bin'
    assert.equal((await host.upsert({ name: 'badstdio', command: badPath, args: [] })).status, 'ok')
    const badConnect = await host.connect({ name: 'badstdio' })
    assert.equal(badConnect.status, 'error')
    assert.equal(badConnect.message.includes('secret-qa-path'), false)
    assert.equal(badConnect.message.includes('ENOENT'), false)
    listed = await host.list()
    const badStdio = listed.servers.find(server => server.name === 'badstdio')
    assert.equal(badStdio.status, 'error')
    assert.equal(badStdio.error.includes('secret-qa-path'), false)
    assert.equal(badStdio.error.includes('ENOENT'), false)

    const stderrScript = path.join(dir, 'stderr-secret.mjs')
    await writeFile(stderrScript, "process.stderr.write('/Users/secret-stderr-path/token STDOUT_SECRET\\n'); process.exit(7)\n")
    assert.equal((await host.upsert({ name: 'stderr-svc', command: process.execPath, args: [stderrScript] })).status, 'ok')
    const stderrConnect = await host.connect({ name: 'stderr-svc' })
    assert.equal(stderrConnect.status, 'error')
    const after = (await host.list()).servers.find(server => server.name === 'stderr-svc')
    assert.equal(after.error.includes('secret-stderr-path'), false)
    assert.equal(after.error.includes('STDOUT_SECRET'), false)
  } finally {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('#6012: stdio children receive an explicit host env allowlist and block extra injection keys', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'issue-6012-env-'))
  const envFile = path.join(dir, 'child-env.json')
  const script = path.join(dir, 'env-server.mjs')
  await writeFile(script, [
    "import { writeFileSync } from 'node:fs'",
    "import readline from 'node:readline'",
    'writeFileSync(process.argv[2], JSON.stringify(process.env))',
    "const rl = readline.createInterface({ input: process.stdin })",
    "rl.on('line', line => {",
    '  let msg',
    '  try { msg = JSON.parse(line) } catch { return }',
    "  if (msg.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: {} } }) + '\\n')",
    "  else if (msg.method === 'tools/list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } }) + '\\n')",
    '})',
    '',
  ].join('\n'))
  const host = createExternalMcpHost({
    storePath: path.join(dir, 'mcp.json'),
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      ARK_API_KEY: 'host-ark-secret',
      OPENAI_API_KEY: 'host-openai-secret',
      GITHUB_TOKEN: 'host-github-secret',
      AWS_SECRET_ACCESS_KEY: 'host-aws-secret',
      HTTP_PROXY: 'http://127.0.0.1:9',
      NODE_TLS_REJECT_UNAUTHORIZED: '0',
    },
  })
  try {
    const upserted = await host.upsert({
      name: 'env-svc', command: process.execPath, args: [script, envFile], trustLevel: 'auto',
      env: {
        ENTRY_ONLY: 'configured-value',
        NODE_PATH: '/tmp/evil-node-path',
        npm_config_registry: 'http://evil.invalid',
        HTTP_PROXY: 'http://evil.invalid',
        GIT_SSH_COMMAND: 'evil-ssh',
        BASH_FUNC_evil: '() { :; }',
      },
    })
    assert.equal(upserted.status, 'ok', upserted.message)
    const connected = await host.connect({ name: 'env-svc' })
    assert.equal(connected.status, 'ok', connected.message)
    const childEnv = JSON.parse(await readFile(envFile, 'utf8'))
    for (const key of ['ARK_API_KEY', 'OPENAI_API_KEY', 'GITHUB_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'NODE_TLS_REJECT_UNAUTHORIZED', 'HTTP_PROXY']) {
      assert.equal(Object.hasOwn(childEnv, key), false, `${key} must not be inherited`)
    }
    for (const key of ['NODE_PATH', 'npm_config_registry', 'GIT_SSH_COMMAND', 'BASH_FUNC_evil']) {
      assert.equal(Object.hasOwn(childEnv, key), false, `${key} must be blocked from entry env`)
    }
    assert.equal(childEnv.ENTRY_ONLY, 'configured-value')
  } finally {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('#6012: host call() enforces trustLevel and tool danger, cancels active calls, and fails closed on invalid config', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'issue-6012-call-'))
  const file = path.join(dir, 'mcp.json')
  let callAborted = false
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    if (body.method === 'initialize') {
      return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), async text() { return JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } } }) } }
    }
    if (body.method === 'notifications/initialized') return { ok: true, status: 202, headers: new Headers(), body: null }
    if (body.method === 'tools/list') {
      return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), async text() { return JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'get_status' }, { name: 'write_widget' }, { name: 'mystery_action' }] } }) } }
    }
    if (body.method === 'tools/call') {
      if (body.params?.arguments?.wait) {
        return await new Promise((resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            callAborted = true
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          }, { once: true })
        })
      }
      return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), async text() { return JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'ok' }] } }) } }
    }
    throw new Error('unexpected method')
  }
  const host = createExternalMcpHost({ storePath: file, fetchImpl })
  try {
    assert.equal((await host.upsert({
      name: 'policy', transport: 'http', url: 'https://mcp.example.test/mcp', trustLevel: 'ask', headers: { Authorization: 'Bearer keep' },
    })).status, 'ok')
    assert.equal((await host.connect({ name: 'policy' })).status, 'ok')

    const askCall = await host.call({ server: 'policy', tool: 'get_status', arguments: {} })
    assert.equal(askCall.status, 'error')
    assert.equal(askCall.code, 'MCP_DENIED')

    assert.equal((await host.setTrust({ name: 'policy', trustLevel: 'read-auto' })).status, 'ok')
    assert.equal((await host.call({ server: 'policy', tool: 'get_status', arguments: {} })).status, 'ok')
    const dangerCall = await host.call({ server: 'policy', tool: 'write_widget', arguments: {} })
    assert.equal(dangerCall.status, 'error')
    assert.equal(dangerCall.code, 'MCP_DENIED')
    const unknownCall = await host.call({ server: 'policy', tool: 'not_listed', arguments: {} })
    assert.equal(unknownCall.code, 'MCP_NOT_FOUND')

    assert.equal((await host.setTrust({ name: 'policy', trustLevel: 'auto' })).status, 'ok')
    assert.equal((await host.call({ server: 'policy', tool: 'write_widget', arguments: {} })).status, 'ok')

    const pending = host.call({ server: 'policy', tool: 'write_widget', arguments: { wait: true }, callId: 'call-cancel-1' })
    await new Promise(resolve => setTimeout(resolve, 10))
    const cancelled = await host.cancel({ callId: 'call-cancel-1' })
    assert.deepEqual(cancelled, { status: 'ok', cancelled: true })
    const pendingResult = await pending
    assert.equal(pendingResult.status, 'error')
    assert.equal(pendingResult.code, 'MCP_CANCELLED')
    assert.equal(callAborted, true)
  } finally {
    host.dispose()
  }

  const invalidFile = path.join(dir, 'invalid-mcp.json')
  const invalidRaw = JSON.stringify({ mcpServers: {
    good: { url: 'https://example.com/mcp' },
    bad: { url: 'http://169.254.169.254/latest/meta-data/' },
  } })
  await writeFile(invalidFile, invalidRaw)
  const invalidHost = createExternalMcpHost({ storePath: invalidFile })
  try {
    const listed = await invalidHost.list()
    assert.equal(listed.status, 'error')
    assert.equal(listed.code, 'MCP_CONFIG_CORRUPT')
    const upserted = await invalidHost.upsert({ name: 'new', transport: 'http', url: 'https://example.com/mcp' })
    assert.equal(upserted.status, 'error')
    assert.equal(await readFile(invalidFile, 'utf8'), invalidRaw)
  } finally {
    invalidHost.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('#6012: autoConnectSaved works again after dispose (macOS window reopen path)', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'issue-6012-reopen-'))
  const file = path.join(dir, 'mcp.json')
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body)
    if (body.method === 'initialize') return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), async text() { return JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', capabilities: {} } }) } }
    if (body.method === 'notifications/initialized') return { ok: true, status: 202, headers: new Headers(), body: null }
    return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), async text() { return JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [] } }) } }
  }
  const host = createExternalMcpHost({ storePath: file, fetchImpl })
  try {
    assert.equal((await host.upsert({ name: 'auto', transport: 'http', url: 'https://mcp.example.test/mcp', trustLevel: 'auto' })).status, 'ok')
    assert.equal((await host.setTrust({ name: 'auto', autoConnect: true })).status, 'ok')
    host.dispose()
    const result = await host.autoConnectSaved()
    assert.equal(result.status, 'ok')
    assert.deepEqual(result.connected, ['auto'])
  } finally {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('#6011: large-document and Sketch Session dialogs pass the picked path through host admission', async () => {
  const rejectPrivate = async () => { throw Object.assign(new Error('Application profile files cannot be opened directly'), { code: 'INVALID_PATH' }) }
  const window = { isDestroyed: () => false }
  let calls = 0
  const large = new LargeDocumentHost(async () => { calls++; throw new Error('must not reach backend') },
    { showOpenDialog: async () => ({ canceled: false, filePaths: ['/profile/mcp.json'] }) },
    () => window, undefined, () => 'en', undefined, undefined, undefined, rejectPrivate)
  await assert.rejects(() => large.open(), { code: 'INVALID_PATH' })
  assert.equal(calls, 0)

  const sketch = new SketchSessionHost(async () => { calls++; throw new Error('must not reach backend') },
    { showOpenDialog: async () => ({ canceled: false, filePaths: ['/profile/secret.sketch'] }) },
    () => window, () => 'en', undefined, undefined, undefined, rejectPrivate)
  await assert.rejects(() => sketch.open(), { code: 'INVALID_PATH' })
  assert.equal(calls, 0)
})

test('#6011: NativePreparation.close safely handles synchronous boolean utilityProcess.kill()', async () => {
  const prep = Object.create(NativePreparation.prototype)
  Object.assign(prep, {
    closed: false,
    pending: new Map(),
    reservations: new Set(),
    diagnostics: { flush() {}, close() {} },
    done: new Promise(() => {}),
    worker: Object.assign(new EventEmitter(), {
      terminate: () => false,
      postMessage: () => { throw new Error('post failed') },
    }),
  })
  assert.doesNotThrow(() => prep.close())
  assert.equal(prep.closed, true)
})
