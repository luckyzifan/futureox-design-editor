import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createExternalMcpHost, resolveSpawnSpec } from '../src/external-mcp-host.mjs'

const COMSPEC = 'C:\\Windows\\system32\\cmd.exe'
const PATHEXT = '.COM;.EXE;.BAT;.CMD'

function windowsFiles(dir, ...names) {
  const files = new Set(names.map(name => path.win32.join(dir, name)))
  return candidate => files.has(candidate)
}

async function binDir(files) {
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-shim-'))
  for (const [name, body] of Object.entries(files)) await writeFile(path.join(dir, name), body)
  return dir
}

test('win32 resolves a bare npx name to its .cmd shim and launches it through ComSpec', async () => {
  const dir = await binDir({ 'npx.cmd': '@echo off\r\n' })
  try {
    const spec = resolveSpawnSpec('npx', ['-y', '@scope/server@1.0.0'], {
      platform: 'win32',
      env: { PATH: dir, PATHEXT, ComSpec: COMSPEC },
      isFile: windowsFiles(dir, 'npx.cmd'),
    })
    assert.equal(spec.command, COMSPEC)
    assert.equal(spec.viaComSpec, true)
    assert.equal(spec.windowsVerbatimArguments, true)
    assert.equal(spec.windowsHide, true)
    assert.deepEqual(spec.args.slice(0, 4), ['/d', '/v:off', '/s', '/c'])
    assert.equal(spec.args.length, 5)
    // One pair of quotes around the whole /s /c line, one pair per token.
    assert.equal(spec.args[4], `""${path.win32.join(dir, 'npx.cmd')}" "-y" "@scope/server@1.0.0""`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('win32 keeps an argument containing spaces inside one quoted token', async () => {
  const spec = resolveSpawnSpec('C:\\Tool Space\\mcp shim.cmd', ['--config', 'C:\\My Files\\mcp config.json'], {
    platform: 'win32',
    env: { ComSpec: COMSPEC },
  })
  assert.equal(spec.command, COMSPEC)
  assert.equal(spec.args[4], '""C:\\Tool Space\\mcp shim.cmd" "--config" "C:\\My Files\\mcp config.json""')
})

test('win32 prefers an .exe over a shim and spawns it directly', async () => {
  const dir = await binDir({ 'mcp.exe': 'binary-stub', 'mcp.cmd': '@echo off\r\n' })
  try {
    const spec = resolveSpawnSpec('mcp', ['--stdio'], {
      platform: 'win32',
      env: { PATH: dir, PATHEXT, ComSpec: COMSPEC },
      isFile: windowsFiles(dir, 'mcp.exe', 'mcp.cmd'),
    })
    assert.equal(spec.command, path.win32.join(dir, 'mcp.exe'))
    assert.deepEqual(spec.args, ['--stdio'])
    assert.equal(spec.viaComSpec, false)
    assert.equal(spec.windowsVerbatimArguments, false)
    assert.equal(spec.windowsHide, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('win32 spawns explicit executables and unresolved names directly', () => {
  const exe = resolveSpawnSpec('C:\\tools\\server.exe', ['--stdio'], { platform: 'win32', env: { ComSpec: COMSPEC } })
  assert.equal(exe.command, 'C:\\tools\\server.exe')
  assert.deepEqual(exe.args, ['--stdio'])
  assert.equal(exe.viaComSpec, false)

  const unresolved = resolveSpawnSpec('not-on-path', ['a'], {
    platform: 'win32',
    env: { PATH: 'C:\\definitely-missing-mcp-dir', PATHEXT, ComSpec: COMSPEC },
  })
  assert.equal(unresolved.command, 'not-on-path')
  assert.deepEqual(unresolved.args, ['a'])
  assert.equal(unresolved.viaComSpec, false)
})

test('non-win32 platforms keep the direct spawn line unchanged', () => {
  for (const platform of ['darwin', 'linux']) {
    const spec = resolveSpawnSpec('npx', ['-y', 'pkg'], { platform, env: { ComSpec: COMSPEC, PATH: '/usr/bin' } })
    assert.equal(spec.command, 'npx')
    assert.deepEqual(spec.args, ['-y', 'pkg'])
    assert.equal(spec.viaComSpec, false)
    assert.equal(spec.windowsVerbatimArguments, false)
  }
})

test('cmd.exe handled tokens fail closed with the original command in the message', () => {
  for (const token of ['%USERPROFILE%\\mcp', 'he said "hi"', 'line\nbreak']) {
    assert.throws(
      () => resolveSpawnSpec('C:\\tools\\mcp.cmd', [token], { platform: 'win32', env: { ComSpec: COMSPEC } }),
      error => error.code === 'MCP_SPAWN' && error.message.includes('C:\\tools\\mcp.cmd'),
    )
  }
})

test('a real .cmd MCP shim completes a JSON-RPC handshake through ComSpec', {
  skip: process.platform !== 'win32' && 'requires a Windows cmd.exe host',
}, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-cmd-fixture-'))
  const server = path.join(dir, 'mcp-server.mjs')
  await writeFile(server, [
    "import { createInterface } from 'node:readline'",
    "const rl = createInterface({ input: process.stdin })",
    "rl.on('line', line => {",
    '  let msg',
    '  try { msg = JSON.parse(line) } catch { return }',
    '  if (!msg || msg.id === undefined) return',
    '  const result = msg.method === "initialize"',
    '    ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "cmd-fixture", version: "1.0" } }',
    '    : msg.method === "tools/list"',
    '      ? { tools: [{ name: "echo_argv", inputSchema: { type: "object", properties: {} } }] }',
    '      : { content: [{ type: "text", text: JSON.stringify(process.argv.slice(2)) }] }',
    "  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n')",
    '})',
    '',
  ].join('\n'))
  const shim = path.join(dir, 'mcp shim.cmd')
  await writeFile(shim, `@echo off\r\n"${process.execPath}" "%~dp0mcp-server.mjs" %*\r\n`)
  const host = createExternalMcpHost({ storePath: path.join(dir, 'mcp.json') })
  try {
    const imported = await host.importJson({
      json: JSON.stringify({ mcpServers: { shim: { command: shim, args: ['--label', 'hello world'] } } }),
    })
    assert.equal(imported.status, 'ok')
    assert.equal((await host.setTrust({ name: 'shim', trustLevel: 'auto' })).status, 'ok')
    const connected = await host.connect({ name: 'shim' })
    assert.equal(connected.status, 'ok', connected.message)
    assert.equal(connected.server.tools.length, 1)
    const called = await host.call({ server: 'shim', tool: 'echo_argv', arguments: {} })
    assert.equal(called.status, 'ok')
    assert.deepEqual(JSON.parse(called.result.content[0].text), ['--label', 'hello world'])
  } finally {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
