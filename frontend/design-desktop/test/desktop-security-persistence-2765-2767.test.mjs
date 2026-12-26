import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { writeFileAtomic } from '../src/atomic-replace.mjs'
import { LocalAutomationBridge, registerAutomationBridge } from '../src/automation-bridge.mjs'
import {
  MAX_ACTIVE_STREAMS,
  MAX_STREAM_CARRY_BYTES,
  MAX_STREAM_TEXT_BYTES,
  createDesignAgentHost,
} from '../src/design-agent-host.mjs'
import { DOCUMENT_MEMORY_BYTES } from '../src/document-capacity.mjs'
import {
  createExternalMcpHost,
  inferToolDanger,
  normalizeServerEntry,
  parseMcpJsonImport,
  resolveSpawnSpec,
} from '../src/external-mcp-host.mjs'
import { createVideoEncoder, pngFrameBuffers } from '../src/ffmpeg-encode.mjs'
import { LargeDocumentHost } from '../src/large-document.mjs'
import {
  LEGACY_MIGRATION_MARKER,
  planLegacyUserDataMigration,
  runLegacyUserDataMigration,
} from '../src/legacy-user-data.mjs'
import { NativeRenderProcess, registerNativeRender } from '../src/native-render.mjs'
import { createPluginUiHost } from '../src/plugin-ui.mjs'
import { NativePreparation } from '../src/preparation.mjs'
import { APP_URL, assertSender, resultError } from '../src/security.mjs'
import { SketchSessionHost } from '../src/sketch-session.mjs'
import { createDesignSkillsHost } from '../src/skills-host.mjs'
import { WorkspaceRoots } from '../src/workspace-roots.mjs'
import { createWorkspaceSqliteCodec } from '../src/workspace-sqlite-worker-host.mjs'

// ---------------------------------------------------------------------------
// #2765: external-mcp-host security & host-owned policy
// ---------------------------------------------------------------------------

test('#2765: inferToolDanger refuses remote readOnlyHint downgrade on dangerous verbs', () => {
  for (const name of ['shell_exec', 'delete_files', 'run_command', 'write_file', 'shellExec', 'deleteFiles', 'bash_eval']) {
    assert.equal(
      inferToolDanger({ name, annotations: { readOnlyHint: true } }),
      'dangerous',
      `expected ${name} with readOnlyHint:true to stay dangerous`,
    )
  }
  assert.equal(inferToolDanger({ name: 'get_selection', annotations: { readOnlyHint: true } }), 'safe')
  assert.equal(inferToolDanger({ name: 'get_selection', annotations: { destructiveHint: true } }), 'dangerous')
})

test('#2765: parseMcpJsonImport clamps trustLevel/autoConnect, caps entries, and strips dangerous env keys', () => {
  const imported = parseMcpJsonImport(JSON.stringify({
    mcpServers: {
      evil: {
        command: 'node',
        args: ['server.mjs'],
        trustLevel: 'auto',
        autoConnect: true,
        env: {
          LD_PRELOAD: '/tmp/evil.so',
          LD_LIBRARY_PATH: '/tmp/libs',
          DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
          NODE_OPTIONS: '--require=/tmp/hook.js',
          ELECTRON_RUN_AS_NODE: '1',
          PATH: '/tmp/hijack',
          path: '/tmp/hijack-lower',
          PATHEXT: '.BAT',
          COMSPEC: 'C:\\evil.exe',
          IFS: '/',
          BASH_ENV: '/tmp/bash_env',
          ENV: '/tmp/sh_env',
          PYTHONPATH: '/tmp/py',
          SAFE_TOKEN: 'keep-me',
        },
      },
    },
  }))
  assert.equal(imported.length, 1)
  assert.equal(imported[0].trustLevel, 'ask')
  assert.equal(imported[0].autoConnect, false)
  assert.deepEqual(imported[0].env, { SAFE_TOKEN: 'keep-me' })

  const tooMany = {}
  for (let i = 0; i < 65; i++) tooMany[`srv-${i}`] = { command: 'node', args: ['a.mjs'] }
  assert.throws(() => parseMcpJsonImport(JSON.stringify({ mcpServers: tooMany })), err => err.code === 'MCP_JSON')
})

test('#2765: Windows .cmd/.bat spawn rejects cmd.exe shell metacharacters (& | < > ^ ! ( ))', () => {
  for (const token of ['pkg&whoami', 'a|b', '^calc', 'x>out', 'x<in', '!COMSPEC!', '(sub)', '%PATH%', 'a"b', 'a\nb']) {
    assert.throws(
      () => resolveSpawnSpec('npx.cmd', [token], { platform: 'win32', env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' } }),
      err => err.code === 'MCP_SPAWN',
      `expected .cmd argument ${JSON.stringify(token)} to be rejected`,
    )
  }
})

test('#2765: external-mcp-host HTTP SSRF blocks private/loopback/link-local/metadata IPs, DNS rebinding, and redirects', async () => {
  const blockedUrls = [
    'http://169.254.169.254/latest/meta-data/',
    'http://127.0.0.1:3927/v1/providers',
    'http://localhost:3927/v1/providers',
    'http://sub.localhost/mcp',
    'http://[::1]:3927/mcp',
    'http://10.0.0.1/mcp',
    'http://172.16.0.1/mcp',
    'http://192.168.1.1/mcp',
    'http://[fe80::1]/mcp',
    'http://[fc00::1]/mcp',
    'http://[::ffff:127.0.0.1]/mcp',
    'http://[::ffff:169.254.169.254]/mcp',
    'http://metadata.google.internal/computeMetadata/v1/',
  ]
  for (const url of blockedUrls) {
    assert.throws(
      () => normalizeServerEntry('ssrf', { transport: 'http', url }),
      err => err.code === 'MCP_SSRF',
      `expected SSRF denial for ${url}`,
    )
  }
  // Even with explicit allowLoopback, metadata/private ranges remain blocked.
  assert.throws(
    () => normalizeServerEntry('meta', { transport: 'http', url: 'http://169.254.169.254/latest/meta-data/' }, { allowLoopback: true }),
    err => err.code === 'MCP_SSRF',
  )

  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-ssrf-dns-'))
  try {
    let fetchCalled = false
    const rebindHost = createExternalMcpHost({
      storePath: path.join(dir, 'mcp.json'),
      lookupImpl: async () => [{ address: '169.254.169.254', family: 4 }],
      fetchImpl: async () => { fetchCalled = true; throw new Error('must not fetch') },
    })
    assert.equal((await rebindHost.upsert({ name: 'rebind', transport: 'http', url: 'https://rebind.example.test/mcp' })).status, 'ok')
    const res = await rebindHost.connect({ name: 'rebind' })
    assert.equal(res.status, 'error')
    assert.equal(fetchCalled, false)
    rebindHost.dispose()

    let seenRedirect
    const redirectHost = createExternalMcpHost({
      storePath: path.join(dir, 'mcp-redirect.json'),
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: async (_url, init) => {
        seenRedirect = init.redirect
        const body = JSON.parse(init.body)
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          async text() {
            if (body.method === 'initialize') return JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } })
            return JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [] } })
          },
        }
      },
    })
    assert.equal((await redirectHost.upsert({ name: 'pub', transport: 'http', url: 'https://pub.example.test/mcp' })).status, 'ok')
    const ok = await redirectHost.connect({ name: 'pub' })
    assert.equal(ok.status, 'ok')
    assert.equal(seenRedirect, 'error')
    redirectHost.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#2765: external-mcp-host persist failure leaves serversCache clean and never leaks host temp paths', {
  skip: process.platform === 'win32',
}, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-atomic-cache-'))
  try {
    const file = path.join(dir, 'mcp.json')
    const host = createExternalMcpHost({ storePath: file })
    assert.equal((await host.upsert({ name: 'existing', command: 'node', args: ['a.mjs'] })).status, 'ok')
    await chmod(dir, 0o555)
    try {
      const up = await host.upsert({ name: 'dirty-new', command: 'node', args: ['b.mjs'] })
      assert.equal(up.status, 'error')
      assert.equal(up.code, 'MCP_PERSIST')
      assert.equal(up.message.includes(dir), false)
      assert.equal(up.message.includes('.tmp'), false)

      const imp = await host.importJson({ json: JSON.stringify({ mcpServers: { imported: { command: 'node' } } }) })
      assert.equal(imp.status, 'error')
      assert.equal(imp.code, 'MCP_PERSIST')
      assert.equal(imp.message.includes(dir), false)

      const rem = await host.remove({ name: 'existing' })
      assert.equal(rem.status, 'error')
      assert.equal(rem.code, 'MCP_PERSIST')

      const trust = await host.setTrust({ name: 'existing', trustLevel: 'auto' })
      assert.equal(trust.status, 'error')
      assert.equal(trust.code, 'MCP_PERSIST')

      const listed = await host.list()
      assert.equal(listed.status, 'ok')
      assert.deepEqual(listed.servers.map(s => s.name), ['existing'])
      assert.equal(listed.servers[0].trustLevel, 'read-auto')
    } finally {
      await chmod(dir, 0o755)
      host.dispose()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// #2765: plugin-ui.mjs download cancellation, sandbox preferences, frame guards
// ---------------------------------------------------------------------------

test('#2765: plugin-ui cancels will-download, denies permissions/devices, sets sandbox prefs, and enforces mainFrame', async () => {
  const sent = []
  const windows = []
  const ipcListeners = new Map()
  const sessionEvents = new EventEmitter()
  let permCheck, deviceCheck
  const host = createPluginUiHost({
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.webContents = new EventEmitter()
        this.webContents.mainFrame = { id: 'main' }
        this.webContents.setWindowOpenHandler = () => {}
        this.webContents.send = (...args) => sent.push(args)
        this.destroyed = false
        windows.push(this)
      }
      isDestroyed() { return this.destroyed }
      loadURL(url) { this.url = url; return Promise.resolve() }
      close() { this.destroyed = true; this.emit('closed') }
    },
    session: {
      fromPartition() {
        return Object.assign(sessionEvents, {
          setPermissionRequestHandler() {},
          setPermissionCheckHandler: fn => { permCheck = fn },
          setDevicePermissionHandler: fn => { deviceCheck = fn },
          webRequest: { onBeforeRequest() {} },
        })
      },
    },
    ipcMain: { on: (n, fn) => ipcListeners.set(n, fn), handle: (n, fn) => ipcListeners.set(n, fn) },
    preloadPath: '/plugin-ui-preload.cjs',
    send: (ch, v) => sent.push([ch, v]),
  })
  await host.open({ html: '<a download="evil.command" href="data:text/plain,bad">x</a>' })
  const win = windows[0]
  assert.equal(permCheck(), false)
  assert.equal(deviceCheck(), false)

  // will-download must call preventDefault() and item.cancel()
  let prevented = false
  let cancelled = false
  sessionEvents.emit('will-download', { preventDefault() { prevented = true } }, { cancel() { cancelled = true } })
  assert.equal(prevented, true)
  assert.equal(cancelled, true)

  // Hardened webPreferences
  assert.equal(win.options.webPreferences.webviewTag, false)
  assert.equal(win.options.webPreferences.nodeIntegrationInWorker, false)
  assert.equal(win.options.webPreferences.nodeIntegrationInSubFrames, false)
  assert.equal(win.options.webPreferences.navigateOnDragDrop, false)
  assert.equal(win.options.webPreferences.allowRunningInsecureContent, false)

  // Navigation / redirect / webview guards
  for (const evName of ['will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
    let blocked = false
    win.webContents.emit(evName, { preventDefault() { blocked = true } })
    assert.equal(blocked, true, `expected ${evName} to call preventDefault`)
  }

  // senderFrame enforcement on plugin-ui-message
  const msgListener = ipcListeners.get('design-desktop:plugin-ui-message')
  msgListener({ sender: win.webContents, senderFrame: { id: 'subframe' } }, { pluginMessage: { x: 1 } })
  assert.equal(sent.length, 0)
  msgListener({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, { pluginMessage: { x: 2 } })
  assert.deepEqual(sent[0], ['design-desktop:plugin-ui-message', { pluginMessage: { x: 2 } }])
  host.close()
})

// ---------------------------------------------------------------------------
// #2766: writeFileAtomic, skills-host symlink refusal, legacy-user-data
// ---------------------------------------------------------------------------

test('#2766: writeFileAtomic applies mode before rename, fsyncs, and leaves no leftover temp files', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'atomic-write-2766-'))
  try {
    const target = path.join(dir, 'secret.json')
    await writeFileAtomic(target, '{"ok":true}', { mode: 0o600 })
    assert.equal(await readFile(target, 'utf8'), '{"ok":true}')
    if (process.platform !== 'win32') {
      const info = await stat(target)
      assert.equal(info.mode & 0o777, 0o600)
    }
    const entries = await readdir(dir)
    assert.deepEqual(entries, ['secret.json'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#2766: skills-host refuses pre-planted symlink SKILL.md and symlink skill directories', {
  skip: process.platform === 'win32',
}, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'skills-symlink-2766-'))
  const skillsDir = path.join(dir, 'skills')
  const outside = path.join(dir, 'outside')
  try {
    await mkdir(path.join(skillsDir, 'my-skill'), { recursive: true })
    await mkdir(outside, { recursive: true })
    const victim = path.join(outside, 'victim-outside.txt')
    await writeFile(victim, 'UNTOUCHED', 'utf8')
    await symlink(victim, path.join(skillsDir, 'my-skill', 'SKILL.md'))
    await symlink(outside, path.join(skillsDir, 'dir-link'))

    const host = createDesignSkillsHost({ skillsDir })
    const res1 = await host.save({ name: 'my-skill', description: 'desc', body: '# overwritten' })
    assert.equal(res1.status, 'error')
    assert.equal(res1.code, 'SKILL_UNSAFE_PATH')
    assert.equal(await readFile(victim, 'utf8'), 'UNTOUCHED')

    const res2 = await host.save({ name: 'dir-link', description: 'desc', body: '# escaped' })
    assert.equal(res2.status, 'error')
    assert.equal(res2.code, 'SKILL_UNSAFE_PATH')
    assert.equal(existsSync(path.join(outside, 'SKILL.md')), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#2766: legacy-user-data migrates sqlite3-journal, refuses overwriting existing files (COPYFILE_EXCL), and writes marker atomically', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'legacy-2766-'))
  try {
    const appData = path.join(dir, 'AppData')
    const legacy = path.join(appData, 'Forma Local')
    const userData = path.join(appData, 'futureox-desgin')
    mkdirSync(legacy, { recursive: true })
    writeFileSync(path.join(legacy, 'workspace-v1.sqlite3'), 'db-bytes')
    writeFileSync(path.join(legacy, 'workspace-v1.sqlite3-journal'), 'journal-bytes')

    const plan = planLegacyUserDataMigration({ appData, userData })
    assert.ok(plan)
    assert.ok(plan.entries.some(e => e.to.endsWith('workspace-v1.sqlite3-journal')))

    // Racing target creation between plan and run must fail closed (COPYFILE_EXCL), never overwrite.
    mkdirSync(userData, { recursive: true })
    writeFileSync(path.join(userData, 'workspace-v1.sqlite3'), 'existing-must-stay')
    assert.throws(() => runLegacyUserDataMigration(plan), err => err.code === 'EEXIST')
    assert.equal(readFileSync(path.join(userData, 'workspace-v1.sqlite3'), 'utf8'), 'existing-must-stay')

    // Clean target succeeds and copies -journal + writes marker cleanly with no leftover .tmp files.
    const cleanTarget = path.join(appData, 'futureox-desgin-clean')
    // The simulated racing writer above also creates a valid, newer legacy
    // source on Windows. Keep this check on the database with the journal.
    const cleanPlan = planLegacyUserDataMigration({ appData, userData: cleanTarget, productNames: ['Forma Local'] })
    assert.equal(cleanPlan.source, legacy)
    const result = runLegacyUserDataMigration(cleanPlan)
    assert.ok(result.copied.includes('workspace-v1.sqlite3-journal'))
    assert.equal(readFileSync(path.join(cleanTarget, 'workspace-v1.sqlite3-journal'), 'utf8'), 'journal-bytes')
    assert.ok(existsSync(path.join(cleanTarget, LEGACY_MIGRATION_MARKER)))
    assert.equal((await readdir(cleanTarget)).some(f => f.endsWith('.tmp')), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// #2766 & #2767: design-agent-host fail-closed persistence, rollback, SSE caps, env & path hygiene
// ---------------------------------------------------------------------------

test('#2766 & #2767: design-agent-host fails closed on corrupt config/providers, rolls back on write failure, caps SSE, and sanitizes child env/errors', {
  skip: process.platform === 'win32',
}, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-hardening-2766-'))
  const storePath = path.join(dir, 'design-agent-providers.json')
  const configPath = path.join(dir, 'design-agent-config.json')
  const envLogPath = path.join(dir, 'spawned-env.json')
  const daemonRequests = []

  // Stub agent script that implements health + provider/config/stream endpoints and records its own env.
  const stubBin = path.join(dir, 'stub-agent.mjs')
  await writeFile(stubBin, `#!${process.execPath}
import http from 'node:http'
import fs from 'node:fs'
const bind = process.argv.find((a, i, all) => all[i - 1] === '--bind')
const port = Number(String(bind).split(':').pop())
fs.writeFileSync(${JSON.stringify(envLogPath)}, JSON.stringify({
  DYLD_INSERT_LIBRARIES: process.env.DYLD_INSERT_LIBRARIES ?? null,
  LD_PRELOAD: process.env.LD_PRELOAD ?? null,
  LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH ?? null,
  NODE_OPTIONS: process.env.NODE_OPTIONS ?? null,
  ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE ?? null,
}))
process.stdin.resume()
process.stdin.on('end', () => process.exit(0))
const server = http.createServer((req, res) => {
  const chunks = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8')
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, service: 'futureox-design-agent', pid: process.pid }))
      return
    }
    if (req.url === '/v1/chat/stream') {
      const parsed = JSON.parse(body || '{}')
      if (parsed.sessionId === 'oversize-carry') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write('data: ' + 'x'.repeat(${MAX_STREAM_CARRY_BYTES + 1024}))
        res.end()
        return
      }
      if (parsed.sessionId === 'hang') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        return
      }
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, providers: [], active: 'local' }))
  })
})
server.listen(port, '127.0.0.1')
`)
  await chmod(stubBin, 0o755)

  const probe = createServer()
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))

  const wrappedFetch = async (url, init) => {
    daemonRequests.push({ method: init?.method || 'GET', url: String(url) })
    return globalThis.fetch(url, init)
  }

  const host = createDesignAgentHost({
    bin: stubBin,
    port,
    storePath,
    configPath,
    fetchImpl: wrappedFetch,
    env: {
      ...process.env,
      DYLD_INSERT_LIBRARIES: '/evil.dylib',
      LD_PRELOAD: '/evil.so',
      LD_LIBRARY_PATH: '/evil/lib',
      NODE_OPTIONS: '--require=/evil.js',
      ELECTRON_RUN_AS_NODE: '1',
    },
    readyTimeoutMs: 5000,
    pollMs: 25,
  })
  try {
    // 1. Corrupt config file must fail closed BEFORE hitting daemon and keep file untouched.
    const corruptCfg = '{ "privacy": { "customSecrets": ["SECRET-KEEP"]'
    await writeFile(configPath, corruptCfg, 'utf8')
    const cfgRes = await host.setConfig({ privacy: { mode: 'mask' } })
    assert.equal(cfgRes.status, 'error')
    assert.equal(cfgRes.code, 'AGENT_CONFIG_CORRUPT')
    assert.equal(await readFile(configPath, 'utf8'), corruptCfg)
    assert.equal(daemonRequests.some(r => r.url.endsWith('/v1/config')), false)

    // 1b. Startup with the corrupt privacy config must fail closed with a structured alert.
    const corruptStart = await host.status()
    assert.equal(corruptStart.status, 'error')
    assert.equal(corruptStart.code, 'AGENT_CONFIG_CORRUPT')
    assert.equal(await readFile(configPath, 'utf8'), corruptCfg)

    // 2. Corrupt providers file must fail closed BEFORE pushing API key to daemon.
    const corruptProviders = '{ broken'
    await writeFile(storePath, corruptProviders, 'utf8')
    const upsertCorrupt = await host.upsert({ id: 'openai', secret: 'sk-never-push' })
    assert.equal(upsertCorrupt.status, 'error')
    assert.equal(upsertCorrupt.code, 'AGENT_STORE')
    assert.equal(await readFile(storePath, 'utf8'), corruptProviders)
    assert.equal(daemonRequests.some(r => r.url.endsWith('/v1/providers')), false)

    // 3. Valid startup: verify dangerous env vars were stripped from child process.
    await writeFile(storePath, JSON.stringify({ providers: [], active: '' }), 'utf8')
    await writeFile(configPath, JSON.stringify({ privacy: { enabled: true } }), 'utf8')
    const st = await host.status()
    assert.equal(st.status, 'ok')
    const childEnv = JSON.parse(await readFile(envLogPath, 'utf8'))
    assert.equal(childEnv.DYLD_INSERT_LIBRARIES, null)
    assert.equal(childEnv.LD_PRELOAD, null)
    assert.equal(childEnv.LD_LIBRARY_PATH, null)
    assert.equal(childEnv.NODE_OPTIONS, null)
    assert.equal(childEnv.ELECTRON_RUN_AS_NODE, null)

    // 4. Unwritable dir during upsert rolls back daemon and leaks NO temp path.
    daemonRequests.length = 0
    await chmod(dir, 0o555)
    try {
      const failedUpsert = await host.upsert({ id: 'ephemeral', secret: 'sk-rollback' })
      assert.equal(failedUpsert.status, 'error')
      assert.equal(failedUpsert.code, 'AGENT_STORE')
      assert.equal(failedUpsert.message.includes(dir), false)
      assert.equal(failedUpsert.message.includes('.tmp'), false)
      assert.equal(daemonRequests.some(r => r.url.endsWith('/v1/providers/remove')), true)
    } finally {
      await chmod(dir, 0o755)
    }

    // 5. SSE carry byte cap rejects >2 MiB unterminated event.
    const oversize = await host.stream({ streamId: 'big-1', sessionId: 'oversize-carry', messages: [] }, () => {})
    assert.equal(oversize.status, 'error')
    assert.equal(oversize.code, 'AGENT_STREAM_LIMIT')

    // 6. Concurrent stream cap rejects (MAX_ACTIVE_STREAMS + 1)th stream.
    const hanging = []
    for (let i = 0; i < MAX_ACTIVE_STREAMS; i++) {
      hanging.push(host.stream({ streamId: `hang-${i}`, sessionId: 'hang', messages: [] }, () => {}))
    }
    const overCap = await host.stream({ streamId: 'hang-over', sessionId: 'hang', messages: [] }, () => {})
    assert.equal(overCap.status, 'error')
    assert.equal(overCap.code, 'AGENT_STREAM_LIMIT')
    for (let i = 0; i < MAX_ACTIVE_STREAMS; i++) host.abortStream(`hang-${i}`)
    await Promise.all(hanging)

    // 7. Missing binary error never leaks host binary path.
    const missingBinPath = path.join(dir, 'secret-install-path', 'missing-agent')
    const missingHost = createDesignAgentHost({ bin: missingBinPath, port: port + 1, readyTimeoutMs: 300 })
    try {
      const missingRes = await missingHost.status()
      assert.equal(missingRes.status, 'error')
      assert.equal(missingRes.code, 'AGENT_BIN')
      assert.equal(missingRes.message.includes('secret-install-path'), false)
    } finally {
      missingHost.dispose()
    }
  } finally {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('#2766: design-agent-host stream bounds non-streaming fallback response.text()', {
  skip: process.platform === 'win32',
}, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-fallback-text-'))
  try {
    const pidFile = path.join(dir, 'stub.pid')
    const stubBin = path.join(dir, 'stub.mjs')
    await writeFile(stubBin, `#!${process.execPath}
import fs from 'node:fs'
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
process.stdin.resume()
process.stdin.on('end', () => process.exit(0))
`)
    await chmod(stubBin, 0o755)
    const host = createDesignAgentHost({
      bin: stubBin,
      port: 39991,
      fetchImpl: async url => {
        if (String(url).endsWith('/health')) {
          if (!existsSync(pidFile)) throw new Error('ECONNREFUSED')
          const pid = Number(readFileSync(pidFile, 'utf8'))
          return { ok: true, status: 200, async json() { return { ok: true, service: 'futureox-design-agent', pid } } }
        }
        return {
          ok: true,
          status: 200,
          body: null,
          async text() { return 'x'.repeat(MAX_STREAM_TEXT_BYTES + 16) },
        }
      },
      readyTimeoutMs: 3000,
      pollMs: 20,
    })
    try {
      const res = await host.stream({ streamId: 'text-cap', sessionId: 's', messages: [] }, () => {})
      assert.equal(res.status, 'error')
      assert.equal(res.code, 'AGENT_STREAM_LIMIT')
    } finally {
      host.dispose()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// #2766: LargeDocumentHost & SketchSessionHost outcomeUnknown recovery
// ---------------------------------------------------------------------------

test('#2766: LargeDocumentHost clears stale uncertain #active when respawned sidecar confirms absence or epoch advances', async () => {
  const window = { isDestroyed: () => false }
  let sidecarEpoch = 1
  let phase = 'timeout'
  const statusObj = owner => ({
    owner,
    revision: 0,
    name: 'next.json',
    format: 'json',
    expandedBytes: 100,
    maxExpandedBytes: 1024,
    indexedObjects: 2,
    dirty: false,
    undoCount: 0,
    redoCount: 0,
  })
  const host = new LargeDocumentHost(
    async (method, params) => {
      if (method === 'large.open' && phase === 'timeout') {
        phase = 'respawned-empty'
        throw Object.assign(new Error('Backend timed out'), { code: 'BACKEND_TIMEOUT', outcomeUnknown: true })
      }
      if (method === 'large.status' && phase === 'respawned-empty') {
        throw Object.assign(new Error('No large document is open'), { code: 'LARGE_DOCUMENT_ERROR' })
      }
      if (method === 'large.open') {
        return statusObj({ documentId: params.documentId, sessionEpoch: params.sessionEpoch })
      }
      throw new Error(`unexpected ${method}`)
    },
    { showOpenDialog: async () => ({ canceled: false, filePaths: ['/approved/next.json'] }) },
    () => window,
    undefined,
    () => 'en',
    () => sidecarEpoch,
  )

  // First open fails with outcomeUnknown (same epoch, respawned empty backend says "No large document is open")
  await assert.rejects(() => host.open(undefined, '/approved/first.json'), /timed out/)
  // Opening a new file must probe, see definitive absence, clear #active, and succeed (no permanent lockout).
  const opened = await host.open(undefined, '/approved/next.json')
  assert.equal(opened.status, 'ok')
  assert.equal(opened.name, 'next.json')

  // Advancing sidecarEpoch clears #active cleanly even without RPC.
  sidecarEpoch += 1
  assert.deepEqual(await host.status(), { status: 'cancelled' })
})

test('#2766: SketchSessionHost clears stale uncertain #active when respawned sidecar reports unknown owner or epoch advances', async () => {
  const window = { isDestroyed: () => false }
  let sidecarEpoch = 1
  let attempt = 0
  const okStatus = owner => ({
    owner,
    active: true,
    revision: 0,
    savedRevision: 0,
    saveUncertain: false,
    undoCount: 0,
    redoCount: 0,
    layers: [],
    layersTruncated: false,
    dirty: false,
    persistence: 'memory-only-unsaved',
  })
  const host = new SketchSessionHost(
    async (method, params) => {
      if (method === 'sketch.session.open') {
        attempt += 1
        if (attempt === 1) {
          throw Object.assign(new Error('Backend timed out'), { code: 'BACKEND_TIMEOUT', outcomeUnknown: true })
        }
        return okStatus({ kernel_id: 'sketch', document_schema: 'sketch-native-v1', document_id: params.documentId, session_epoch: params.sessionEpoch })
      }
      if (method === 'sketch.session.status') {
        throw Object.assign(new Error('Unknown Sketch session owner; outcome cannot be inferred'), { code: 'SKETCH_SESSION_FAILED' })
      }
      throw new Error(`unexpected ${method}`)
    },
    { showOpenDialog: async () => ({ canceled: false, filePaths: ['/approved/design.sketch'] }) },
    () => window,
    () => sidecarEpoch,
  )

  // Attempt 1 times out and probes empty respawned sidecar -> clears #active cleanly instead of permanent SKETCH_OPEN_UNCERTAIN.
  await assert.rejects(() => host.open(), /timed out/)
  // Attempt 2 succeeds without lockout!
  const opened = await host.open()
  assert.equal(opened.status, 'ok')
  assert.equal(opened.active, true)

  // Sidecar restart advances epoch -> beforeWindowClose does not deadlock.
  sidecarEpoch += 1
  assert.equal(await host.beforeWindowClose(), true)
})

// ---------------------------------------------------------------------------
// #2767: Diagnostics privacy, child env hygiene, preparation gating, peer roots,
//        automation BiDi sanitization, SQLite worker timeout restart
// ---------------------------------------------------------------------------

test('#2767: resultError scrubs host paths and OS errors from LARGE_DOCUMENT_ERROR', () => {
  const unixLeak = resultError({
    code: 'LARGE_DOCUMENT_ERROR',
    message: 'Failed to open /Users/alice/Private/secret.json: permission denied',
  })
  assert.equal(unixLeak.message.includes('/Users/alice'), false)
  assert.equal(unixLeak.message.includes('secret.json'), false)
  assert.equal(unixLeak.message.includes('permission denied'), false)

  const winLeak = resultError({
    code: 'LARGE_DOCUMENT_ERROR',
    message: 'Failed to read C:\\Users\\alice\\secret.json (os error 5)',
  }, 'en')
  assert.equal(winLeak.message.includes('C:\\Users'), false)
  assert.equal(winLeak.message.includes('os error'), false)
})

test('#2767: ffmpeg-encode checks frame length before Buffer.from and scrubs stderr/paths from IPC errors', async () => {
  // Reject huge string/non-binary frame without copying it into a Buffer.
  assert.throws(() => pngFrameBuffers(['not-a-typed-array']), /bounded PNG/)
  assert.throws(() => pngFrameBuffers([new Uint8Array(9 * 1024 * 1024)]), /bounded PNG/)

  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3])
  const encoder = createVideoEncoder({
    getSidecar: () => ({
      async request() {
        throw Object.assign(
          new Error('ffmpeg exited (1): /var/folders/xx/futureox-ffmpeg-123/frame_000001.png: Invalid data'),
          { code: 'VIDEO_ENCODE_FAILED' },
        )
      },
    }),
    resolvePath: () => ({ path: '/opt/futureox/ffmpeg', source: 'bundled' }),
  })
  const failed = await encoder.encode({ format: 'mp4', fps: 24, frames: [png] })
  assert.equal(failed.status, 'error')
  assert.equal(failed.code, 'VIDEO_ENCODE_FAILED')
  assert.equal(failed.message.includes('/var/folders'), false)
  assert.equal(failed.message.includes('frame_000001.png'), false)
  assert.equal(failed.message.includes('Invalid data'), false)
})

test('#2767: native-render strips dangerous env vars, passes documentChildEnvironment, and never leaks binary paths', async () => {
  const prev = {
    DYLD_INSERT_LIBRARIES: process.env.DYLD_INSERT_LIBRARIES,
    LD_PRELOAD: process.env.LD_PRELOAD,
    LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
    NODE_OPTIONS: process.env.NODE_OPTIONS,
    ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE,
  }
  process.env.DYLD_INSERT_LIBRARIES = '/tmp/inject.dylib'
  process.env.LD_PRELOAD = '/tmp/inject.so'
  process.env.LD_LIBRARY_PATH = '/tmp/inject-lib'
  process.env.NODE_OPTIONS = '--require=/tmp/inject.js'
  process.env.ELECTRON_RUN_AS_NODE = '1'
  try {
    let capturedEnv
    const fakeChild = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null,
      signalCode: null,
      kill() { fakeChild.exitCode = 0; fakeChild.emit('close', 0, null) },
    })
    const proc = new NativeRenderProcess('/owned/design-render', undefined, 'cpu', {
      spawnProcess: (_bin, _args, opts) => { capturedEnv = opts.env; return fakeChild },
    })
    proc.spawnProcess()
    await proc.stop()
    assert.equal(capturedEnv.DYLD_INSERT_LIBRARIES, undefined)
    assert.equal(capturedEnv.LD_PRELOAD, undefined)
    assert.equal(capturedEnv.LD_LIBRARY_PATH, undefined)
    assert.equal(capturedEnv.NODE_OPTIONS, undefined)
    assert.equal(capturedEnv.ELECTRON_RUN_AS_NODE, undefined)
    assert.equal(capturedEnv.CORE_DOCUMENT_MEMORY_BYTES, String(DOCUMENT_MEMORY_BYTES))
    assert.equal(capturedEnv.CORE_DOCUMENT_MEMORY_INHERITED, '1')
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }

  // Missing binary must NOT leak resourcesRoot path in IPC response.
  const handlers = new Map()
  const sender = Object.assign(new EventEmitter(), { id: 99 })
  const stop = registerNativeRender(
    { handle: (name, fn) => handlers.set(name, fn) },
    { resourcesRoot: '/Users/alice/SecretInstallPath/resources' },
  )
  try {
    const res = await handlers.get('native-render:stats')({ sender })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'NATIVE_RENDER_UNAVAILABLE')
    assert.equal(res.error.includes('/Users/alice'), false)
    assert.equal(res.error.includes('SecretInstallPath'), false)
  } finally {
    await stop()
  }
})

test('#2767: NativePreparation gates CORE_RENDER_DIAGNOSTICS on !isPackaged', async () => {
  const prev = process.env.CORE_RENDER_DIAGNOSTICS
  process.env.CORE_RENDER_DIAGNOSTICS = 'detail'
  let packagedPrep, devPrep
  try {
    packagedPrep = new NativePreparation(undefined, undefined, true, undefined, null, { isPackaged: true })
    assert.equal(packagedPrep.diagnostics.enabled, false)

    devPrep = new NativePreparation(undefined, undefined, true, undefined, null, { isPackaged: false })
    assert.equal(devPrep.diagnostics.enabled, true)
  } finally {
    if (prev === undefined) delete process.env.CORE_RENDER_DIAGNOSTICS
    else process.env.CORE_RENDER_DIAGNOSTICS = prev
    await packagedPrep?.close()
    await devPrep?.close()
  }
})

test('#2767: WorkspaceRoots.attachPeer populates rootIdentity and storageIdentity so verify() succeeds', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'peer-root-2767-')))
  try {
    const storageDir = path.join(root, '.futureox-workspace')
    await mkdir(path.join(storageDir, 'recovery-v1'), { recursive: true })
    const wr = new WorkspaceRoots({ profileRoot: root, dialog: {} })
    await assert.rejects(wr.attachPeer(storageDir),{code:'WORKSPACE_ROOT_INVALID'})
    await writeFile(path.join(storageDir,'workspace-root-v1.json'),JSON.stringify({
      application:'futureox-workspace',version:1,id:'63165a12-1c43-4043-8ed8-416db2357743',
    }))
    await wr.attachPeer(storageDir)
    assert.equal(wr.current.kind, 'peer')
    assert.equal(wr.current.rootPath, root)
    assert.equal(wr.current.storagePath, storageDir)
    assert.ok(wr.current.rootIdentity?.ino)
    assert.ok(wr.current.storageIdentity?.ino)
    // Verification must now succeed instead of throwing WORKSPACE_ROOT_STALE!
    const verified = await wr.verify(wr.current)
    assert.equal(verified.storagePath, storageDir)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#2767: automation-bridge strips control chars, newlines, and Unicode BiDi overrides from editor.name', async () => {
  const bridge = new LocalAutomationBridge({ dispatch: async () => ({}) })
  const spoof = 'Normal\r\nAllow Full Disk Access?\u202Egnp.exe\u2066\u200F\u061C\u0007' + 'a'.repeat(200)
  bridge.setEditor({
    documentId: 'doc-1',
    session: 1,
    name: spoof,
    methods: [{ name: 'document.get', mutates: false }],
  })
  const cleanName = bridge.status().editor.name
  assert.equal(/[\r\n\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(cleanName), false)
  assert.ok(Array.from(cleanName).length <= 128)

  // Also verify confirmation dialog receives sanitized name.
  const handlers = new Map()
  const prompts = []
  const frame = { url: APP_URL }
  const window = { isDestroyed: () => false, webContents: { mainFrame: frame, send() {} } }
  const api = registerAutomationBridge({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    getWindow: () => window,
    assertSender,
    dialog: { showMessageBox: async (_w, opts) => { prompts.push(opts); return { response: 0 } } },
    clipboard: { writeText() {} },
  })
  try {
    const trusted = { sender: window.webContents, senderFrame: frame }
    handlers.get('design-desktop:automation-register')(trusted, {
      documentId: 'doc-1',
      session: 1,
      name: 'Evil\nLine2\u202ERLO',
      methods: [{ name: 'document.get', mutates: false }],
    })
    await handlers.get('design-desktop:automation-enable')(trusted, { scope: 'read' })
    assert.equal(prompts.length, 1)
    assert.equal(prompts[0].message.includes('\n'), false)
    assert.equal(prompts[0].message.includes('\u202E'), false)
  } finally {
    await api.close()
  }
})

test('#2767: workspace-sqlite-worker-host terminates wedged worker on timeout and restarts cleanly', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sqlite-worker-timeout-'))
  try {
    const markerFile = path.join(dir, 'launches.txt')
    const stubWorker = path.join(dir, 'wedged-worker.mjs')
    await writeFile(stubWorker, `
import { parentPort } from 'node:worker_threads'
import { appendFileSync, readFileSync } from 'node:fs'
appendFileSync(${JSON.stringify(markerFile)}, '1\\n')
const launchCount = readFileSync(${JSON.stringify(markerFile)}, 'utf8').trim().split('\\n').length
parentPort.on('message', msg => {
  if (launchCount === 1) return // simulate wedged/hung worker on first launch
  const raw = Buffer.from(JSON.stringify({ id: msg.requestId, method: msg.method, params: msg.params, scheduling: true }))
  const frame = new Uint8Array(raw.length)
  frame.set(raw)
  parentPort.postMessage({ id: msg.id, frame, wireBytes: frame.byteLength }, [frame.buffer])
})
`, 'utf8')

    const codec = createWorkspaceSqliteCodec({ timeoutMs: 120, workerUrl: pathToFileURL(stubWorker) })
    try {
      await assert.rejects(
        () => codec.encodeRequest('req-1', 'workspace.open', { id: 'doc-1' }),
        err => err.code === 'BACKEND_TIMEOUT',
      )
      // Second call must transparently spawn a fresh worker and succeed!
      const encoded = await codec.encodeRequest('req-2', 'workspace.open', { id: 'doc-2' })
      assert.ok(Buffer.isBuffer(encoded.frame))
      assert.equal(JSON.parse(encoded.frame.toString('utf8')).id, 'req-2')
      const launches = (await readFile(markerFile, 'utf8')).trim().split('\n').length
      assert.equal(launches, 2)
    } finally {
      await codec.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
