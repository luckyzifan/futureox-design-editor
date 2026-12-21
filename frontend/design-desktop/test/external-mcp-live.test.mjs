import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  claudeConfig,
  codexConfigToml,
  interpreterFromLauncher,
  kimiConfig,
  parseClaudeConnection,
  parseKimiToolCount,
  runLiveExternalClients,
  runLiveExternalClientsAsync,
  verifyCodexAfterRevoke,
  verifyCodexAfterRevokeAsync,
  verifyOldConfigAfterRevoke,
  verifyOldConfigAfterRevokeAsync,
} from './runtime/external-mcp-live.mjs'

const token = 'secret-token-value'
const config = { command: '/pkg/futureox-desgin', args: ['/pkg/design-mcp/src/cli.mjs'], env: { ELECTRON_RUN_AS_NODE: '1', FUTUREOX_DESIGN_BRIDGE_TOKEN: token } }

function fakeLauncher(directory) {
  const file = path.join(directory, 'kimi-cli')
  writeFileSync(file, '#!/usr/bin/python3\n', { mode: 0o755 })
  chmodSync(file, 0o755)
  return file
}

test('client config wrappers keep the packaged stdio command and env', () => {
  assert.deepEqual(claudeConfig(config).mcpServers.futureox_design, { type: 'stdio', command: config.command, args: config.args, env: config.env })
  assert.deepEqual(kimiConfig(config).mcpServers.futureox_design, { command: config.command, keep_alive: false, args: config.args, env: config.env })
})

test('client output parsers require a real connection or tool count', () => {
  assert.equal(parseClaudeConnection('Status: ✓ Connected'), true)
  assert.equal(parseClaudeConnection('  Status: ✔ Connected'), true)
  assert.equal(parseClaudeConnection('Status: ✗ Failed to connect'), false)
  assert.equal(parseKimiToolCount('✓ Connected to \'futureox_design\'\nAvailable tools: 136'), 136)
  assert.equal(parseKimiToolCount('Testing connection...\nfailed'), null)
})

test('a live report records Kimi tool actions without exposing the bridge token', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'fx-live-clients-'))
  try {
    const launcher = fakeLauncher(directory)
    const calls = []
    const spawnSync = (command, args) => {
      calls.push([command, ...args])
      if (args[0] === 'mcp' && args[1] === 'get') return { status: 0, stdout: 'Status: ✓ Connected', stderr: '' }
      if (args[0] === 'mcp' && args[1] === 'test') return { status: 0, stdout: "✓ Connected to 'futureox_design'\nAvailable tools: 136\n", stderr: '' }
      if (args[0]?.endsWith('kimi_mcp_actions.py')) return { status: 0, stdout: '{"read":true,"edit":true,"screenshot":true,"undo":true}\n', stderr: '' }
      return { status: 1, stdout: '', stderr: 'unexpected' }
    }
    const report = runLiveExternalClients(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: command => command === 'claude' ? '/usr/bin/claude' : command === 'kimi-cli' ? launcher : null,
      spawnSync,
    })
    const claude = report.clients.find(client => client.id === 'claude-code')
    const kimi = report.clients.find(client => client.id === 'kimi-cli-1')
    assert.equal(claude.status, 'transport_passed')
    assert.equal(claude.steps.find(item => item.id === 'handshake').status, 'passed')
    assert.equal(claude.steps.find(item => item.id === 'edit').status, 'not_run')
    assert.equal(kimi.status, 'tools_passed')
    for (const id of ['handshake', 'read', 'edit', 'screenshot', 'undo']) {
      assert.equal(kimi.steps.find(item => item.id === id).status, 'passed', id)
    }
    assert.equal(kimi.steps.find(item => item.id === 'revoke_rejects_old_resource').status, 'not_run')
    assert.equal(JSON.stringify(report).includes(token), false)
    assert.equal(calls.some(call => call.some(value => value.includes(token))), false)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('missing clients stay missing instead of borrowing another client result', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'fx-live-missing-'))
  try {
    const report = runLiveExternalClients(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: () => null,
      spawnSync: () => { throw new Error('must not spawn') },
    })
    assert.equal(report.clients.every(client => client.status === 'missing_environment'), true)
    assert.equal(report.clients.every(client => client.steps.every(item => item.status === 'not_run')), true)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a failed Kimi tool action cannot report a tools pass', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'fx-live-fail-'))
  try {
    const launcher = fakeLauncher(directory)
    const report = runLiveExternalClients(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: command => command === 'kimi-cli' ? launcher : null,
      spawnSync: (_command, args) => args[0] === 'mcp'
        ? { status: 0, stdout: "Available tools: 136\n", stderr: '' }
        : { status: 1, stdout: '', stderr: 'design_preview_capture did not return PNG bytes\n' },
    })
    const kimi = report.clients.find(client => client.id === 'kimi-cli-1')
    assert.equal(kimi.status, 'transport_passed')
    assert.equal(kimi.steps.find(item => item.id === 'screenshot').status, 'failed')
    assert.equal(JSON.stringify(report).includes(token), false)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('Kimi bundled fastmcp resource_link verification records resourceRead and fails screenshot when resources/read fails', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'fx-live-kimi-resource-'))
  try {
    const launcher = fakeLauncher(directory)
    const passed = runLiveExternalClients(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: command => command === 'kimi-cli' ? launcher : null,
      spawnSync: (_command, args) => args[0] === 'mcp'
        ? { status: 0, stdout: 'Available tools: 148\n', stderr: '' }
        : { status: 0, stdout: '{"read":true,"edit":true,"screenshot":true,"resource":true,"undo":true}\n', stderr: '' },
    }).clients.find(client => client.id === 'kimi-cli-1')
    assert.equal(passed.status, 'tools_passed')
    assert.equal(passed.resourceRead, true)
    assert.match(passed.steps.find(item => item.id === 'screenshot').evidence, /resources\/read/)

    const failedResource = runLiveExternalClients(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: command => command === 'kimi-cli' ? launcher : null,
      spawnSync: (_command, args) => args[0] === 'mcp'
        ? { status: 0, stdout: 'Available tools: 148\n', stderr: '' }
        : { status: 0, stdout: '{"read":true,"edit":true,"screenshot":true,"resource":false,"undo":null}\n', stderr: 'read_resource did not return the captured PNG bytes\n' },
    }).clients.find(client => client.id === 'kimi-cli-1')
    assert.equal(failedResource.status, 'transport_passed')
    assert.equal(failedResource.resourceRead, false)
    assert.equal(failedResource.steps.find(item => item.id === 'screenshot').status, 'failed')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('the launcher shebang supplies the Kimi interpreter only when it is absolute', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'fx-live-shebang-'))
  try {
    assert.equal(interpreterFromLauncher(fakeLauncher(directory)), '/usr/bin/python3')
    const plain = path.join(directory, 'plain')
    writeFileSync(plain, 'not a script\n')
    assert.equal(interpreterFromLauncher(plain), null)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a revoked Kimi config that still lists tools is reported as accepted', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'fx-live-revoked-'))
  try {
    const launcher = fakeLauncher(directory)
    const accepted = verifyOldConfigAfterRevoke(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: () => launcher,
      spawnSync: () => ({ status: 0, stdout: 'Available tools: 136\n', stderr: '' }),
    })
    assert.equal(accepted.status, 'accepted')
    const rejected = verifyOldConfigAfterRevoke(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: () => launcher,
      spawnSync: () => ({ status: 1, stdout: '', stderr: 'Authorization is no longer active\n' }),
    })
    assert.equal(rejected.status, 'rejected')
    assert.equal(rejected.evidence.includes(token), false)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('Codex config keeps the packaged command in a private file and the report omits the token', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'fx-live-codex-'))
  try {
    const calls = []
    const report = runLiveExternalClients(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: command => command === 'codex' ? '/usr/bin/codex' : null,
      spawnSync: (command, args) => {
        calls.push([command, ...args])
        return {
          status: 0,
          stdout: '{"connected":true,"toolCount":4,"read":true,"edit":true,"screenshot":true,"undo":true,"evidence":"codex app-server called the packaged tools"}\n',
          stderr: '',
        }
      },
    })
    const codex = report.clients.find(client => client.id === 'codex')
    assert.equal(codex.status, 'tools_passed')
    for (const id of ['handshake', 'read', 'edit', 'screenshot', 'undo']) {
      assert.equal(codex.steps.find(item => item.id === id).status, 'passed', id)
    }
    assert.equal(codex.steps.find(item => item.id === 'revoke_rejects_old_resource').status, 'not_run')
    assert.equal(calls.some(call => call.some(value => String(value).includes(token))), false)
    assert.equal(JSON.stringify(report).includes(token), false)
    const toml = readFileSync(path.join(directory, 'live-codex', 'config.toml'), 'utf8')
    assert.match(toml, /command = "\/pkg\/futureox-desgin"/)
    assert.match(toml, /ELECTRON_RUN_AS_NODE = "1"/)
    assert.equal(toml.includes('\n'), true)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a failed Codex screenshot cannot report a tools pass', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'fx-live-codex-fail-'))
  try {
    const report = runLiveExternalClients(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: command => command === 'codex' ? '/usr/bin/codex' : null,
      spawnSync: () => ({
        status: 0,
        stdout: '{"connected":true,"toolCount":4,"read":true,"edit":true,"screenshot":false,"undo":false,"evidence":"design_preview_capture did not return PNG bytes"}\n',
        stderr: '',
      }),
    })
    const codex = report.clients.find(client => client.id === 'codex')
    assert.equal(codex.status, 'transport_passed')
    assert.equal(codex.steps.find(item => item.id === 'screenshot').status, 'failed')
    assert.equal(JSON.stringify(report).includes(token), false)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('Codex toml quoting keeps a spaced path and rejects control characters', () => {
  const toml = codexConfigToml({ command: '/tmp/My App/futureox-desgin', args: ['/tmp/cli.mjs'], env: { ELECTRON_RUN_AS_NODE: '1' } })
  assert.match(toml, /command = "\/tmp\/My App\/futureox-desgin"/)
  assert.throws(() => codexConfigToml({ command: '/bin/app', args: [], env: { BAD: 'a\nb' } }))
})

test('a revoked Codex config that still reads the document is reported as accepted', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'fx-live-codex-revoked-'))
  try {
    const accepted = verifyCodexAfterRevoke(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: () => '/usr/bin/codex',
      spawnSync: () => ({ status: 0, stdout: '{"accepted":true,"evidence":"the revoked config still read the document"}\n', stderr: '' }),
    })
    assert.equal(accepted.status, 'accepted')
    const rejected = verifyCodexAfterRevoke(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: () => '/usr/bin/codex',
      spawnSync: () => ({ status: 0, stdout: '{"accepted":false,"evidence":"Authorization is no longer active"}\n', stderr: '' }),
    })
    assert.equal(rejected.status, 'rejected')
    assert.equal(rejected.evidence.includes(token), false)
    const failed = verifyCodexAfterRevoke(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: () => '/usr/bin/codex',
      spawnSync: () => ({ status: 1, stdout: '', stderr: 'boom' }),
    })
    assert.equal(failed.status, 'failed')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('async live client runner keeps the Node event loop unblocked during child tool calls', async () => {
  const { EventEmitter } = await import('node:events')
  const directory = mkdtempSync(path.join(tmpdir(), 'fx-live-async-'))
  try {
    const launcher = fakeLauncher(directory)
    let timerTicks = 0
    const interval = setInterval(() => { timerTicks += 1 }, 5)
    const spawn = (_command, args) => {
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stdout.setEncoding = () => {}
      child.stderr = new EventEmitter()
      child.stderr.setEncoding = () => {}
      child.kill = () => {}
      setTimeout(() => {
        if (args[0] === 'mcp' && args[1] === 'get') child.stdout.emit('data', 'Status: ✔ Connected\n')
        else if (args[0] === 'mcp' && args[1] === 'test') child.stdout.emit('data', 'Available tools: 148\n')
        else if (args[0]?.endsWith('kimi_mcp_actions.py')) child.stdout.emit('data', '{"read":true,"edit":true,"screenshot":true,"undo":true}\n')
        child.emit('close', 0)
      }, 25)
      return child
    }
    const report = await runLiveExternalClientsAsync(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: command => command === 'claude' ? '/usr/bin/claude' : command === 'kimi-cli' ? launcher : null,
      spawn,
    })
    clearInterval(interval)
    assert.ok(timerTicks >= 2, `expected event loop ticks during child execution, got ${timerTicks}`)
    const kimi = report.clients.find(client => client.id === 'kimi-cli-1')
    assert.equal(kimi.status, 'tools_passed')
    for (const id of ['handshake', 'read', 'edit', 'screenshot', 'undo']) {
      assert.equal(kimi.steps.find(item => item.id === id).status, 'passed', id)
    }
    const revoked = await verifyOldConfigAfterRevokeAsync(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: () => launcher,
      spawn: () => {
        const child = new EventEmitter()
        child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {}
        child.stderr = new EventEmitter(); child.stderr.setEncoding = () => {}
        setTimeout(() => { child.stderr.emit('data', 'Design backend unavailable\n'); child.emit('close', 1) }, 5)
        return child
      },
    })
    assert.equal(revoked.status, 'rejected')
    const codexRevoked = await verifyCodexAfterRevokeAsync(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: () => null,
    })
    assert.equal(codexRevoked.status, 'missing_environment')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('native Kimi Code CLI 2.x binary is not misclassified as Kimi CLI 1.x or falsely marked revoked (#84)', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'fx-live-kimi2-'))
  try {
    const nativeKimi = path.join(directory, 'kimi')
    // Simulate a native Mach-O/ELF binary (no Python #! shebang).
    writeFileSync(nativeKimi, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01]))
    chmodSync(nativeKimi, 0o755)
    const report = runLiveExternalClients(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: command => command === 'kimi' ? nativeKimi : null,
      spawnSync: () => { throw new Error('must not invoke kimi mcp test on Kimi Code CLI 2.x') },
    })
    const kimi1 = report.clients.find(client => client.id === 'kimi-cli-1')
    const kimi2 = report.clients.find(client => client.id === 'kimi-code')
    const dsh = report.clients.find(client => client.id === 'dsh')
    assert.equal(kimi1.status, 'missing_environment')
    assert.equal(kimi2.status, 'present_not_exercised')
    assert.equal(dsh.status, 'missing_environment')

    const revoked = verifyOldConfigAfterRevoke(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: command => command === 'kimi' ? nativeKimi : null,
      spawnSync: () => { throw new Error('must not produce a false-positive rejected result from Kimi Code CLI 2.x') },
    })
    assert.equal(revoked.status, 'missing_environment')

    const revokedAsync = await verifyOldConfigAfterRevokeAsync(config, {
      tempDir: directory,
      env: { PATH: directory },
      lookup: command => command === 'kimi' ? nativeKimi : null,
      spawn: () => { throw new Error('must not spawn Kimi Code CLI 2.x for legacy revoke check') },
    })
    assert.equal(revokedAsync.status, 'missing_environment')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})