// Live transport acceptance for installed external MCP clients.
// The client's own stdio path starts the packaged adapter and talks to the
// running packaged editor. This is not a model conversation: read, edit,
// screenshot and undo use only the client transport (Claude reports the
// connection health check; Kimi's bundled fastmcp client calls the tools).
import { spawn as defaultSpawn, spawnSync as defaultSpawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { commandPath, redact } from './external-mcp-clients.mjs'

const actionsFixture = fileURLToPath(new URL('kimi_mcp_actions.py', import.meta.url))

export const LIVE_STEPS = ['handshake', 'read', 'edit', 'screenshot', 'undo', 'revoke_rejects_old_resource']

function step(id, status, evidence = null) {
  return { id, status, ...(evidence ? { evidence } : {}) }
}

export function parseClaudeConnection(output) {
  // Claude Code 2.1 prints "Status: ✔ Connected" (U+2714). Older output used U+2713 or no mark.
  return /Status:\s*(?:[✓✔]\s*)?Connected\b/.test(String(output ?? ''))
}

export function parseKimiToolCount(output) {
  const match = String(output ?? '').match(/Available tools:\s*(\d+)/)
  return match ? Number(match[1]) : null
}

export function claudeConfig(config) {
  return {
    mcpServers: {
      futureox_design: {
        type: 'stdio',
        command: config.command,
        args: [...(config.args ?? [])],
        env: { ...(config.env ?? {}) },
      },
    },
  }
}

export function kimiConfig(config) {
  return {
    mcpServers: {
      futureox_design: {
        command: config.command,
        keep_alive: false,
        args: [...(config.args ?? [])],
        env: { ...(config.env ?? {}) },
      },
    },
  }
}

export function interpreterFromLauncher(file) {
  let first = ''
  try { first = readFileSync(file, 'utf8').split('\n', 1)[0] } catch { return null }
  if (!first.startsWith('#!')) return null
  const value = first.slice(2).trim().split(/\s+/)[0]
  return path.isAbsolute(value) ? value : null
}

function writePrivateJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  chmodSync(file, 0o600)
}

function cleanOutput(value, token) {
  const text = redact(String(value ?? ''), [token])
  return text.length > 1200 ? `${text.slice(0, 1200)}…` : text
}

function run(spawnSync, command, args, options) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    ...options,
  })
}

// Asynchronous child runner for Playwright-hosted Electron sessions. Blocking
// the Playwright event loop with spawnSync prevents Target.attachedToTarget
// from unpausing newly spawned renderer Web Workers during preview.capture.
function runAsync(spawn, command, args, options = {}) {
  const timeout = options.timeout ?? 120000
  const maxBuffer = options.maxBuffer ?? 8 * 1024 * 1024
  return new Promise(resolve => {
    let stdout = '', stderr = '', stdoutBytes = 0, stderrBytes = 0, settled = false
    const finish = result => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    let child
    try {
      child = spawn(command, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(options.env ? { env: options.env } : {}),
        ...(options.cwd ? { cwd: options.cwd } : {}),
      })
    } catch (error) {
      finish({ status: 1, stdout: '', stderr: error?.message || String(error) })
      return
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      finish({ status: null, stdout, stderr: `${stderr}\ntimed out after ${timeout}ms` })
    }, timeout)
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', chunk => {
      stdoutBytes += Buffer.byteLength(chunk)
      if (stdoutBytes <= maxBuffer) stdout += chunk
    })
    child.stderr?.on('data', chunk => {
      stderrBytes += Buffer.byteLength(chunk)
      if (stderrBytes <= maxBuffer) stderr += chunk
    })
    child.on('error', error => finish({ status: 1, stdout, stderr: `${stderr}${error?.message || String(error)}` }))
    child.on('close', status => finish({ status, stdout, stderr }))
  })
}

function formatClaudeResult(result, token) {
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const connected = result.status === 0 && parseClaudeConnection(output)
  return {
    id: 'claude-code',
    title: 'Claude Code',
    status: connected ? 'transport_passed' : 'failed',
    evidence: connected
      ? 'claude mcp get reported the packaged stdio server as connected'
      : (cleanOutput(output, token).trim().split('\n').slice(0, 4).join('\n') || `exit ${result.status}`),
    steps: [
      step('handshake', connected ? 'passed' : 'failed'),
      ...LIVE_STEPS.slice(1).map(id => step(id, 'not_run', 'Claude Code health check does not expose a model-free tool call; the packaged stdio adapter actions are recorded by the GUI harness')),
    ],
  }
}

function claudeReport({ spawnSync, lookup, config, tempDir, env, token }) {
  const command = lookup('claude', env)
  if (!command) {
    return { id: 'claude-code', title: 'Claude Code', status: 'missing_environment', evidence: 'command not on PATH', steps: LIVE_STEPS.map(id => step(id, 'not_run', 'client is not installed')) }
  }
  const directory = path.join(tempDir, 'live-claude-code')
  const configPath = path.join(directory, '.claude.json')
  writePrivateJson(configPath, claudeConfig(config))
  const result = run(spawnSync, command, ['mcp', 'get', 'futureox_design'], {
    env: { ...env, CLAUDE_CONFIG_DIR: directory },
  })
  return formatClaudeResult(result, token)
}

async function claudeReportAsync({ spawn, lookup, config, tempDir, env, token }) {
  const command = lookup('claude', env)
  if (!command) {
    return { id: 'claude-code', title: 'Claude Code', status: 'missing_environment', evidence: 'command not on PATH', steps: LIVE_STEPS.map(id => step(id, 'not_run', 'client is not installed')) }
  }
  const directory = path.join(tempDir, 'live-claude-code')
  const configPath = path.join(directory, '.claude.json')
  writePrivateJson(configPath, claudeConfig(config))
  const result = await runAsync(spawn, command, ['mcp', 'get', 'futureox_design'], {
    env: { ...env, CLAUDE_CONFIG_DIR: directory },
  })
  return formatClaudeResult(result, token)
}

function formatKimiActions(tools, actions, token) {
  let summary = null
  try { summary = JSON.parse(String(actions.stdout ?? '').trim().split('\n').at(-1)) } catch { summary = null }
  const actionOutput = cleanOutput(String(actions.stderr || actions.stdout || '').trim().split('\n').slice(-12).join('\n'), token)
  const resourceFailed = summary?.resource === false
  const actionSteps = ['read', 'edit', 'screenshot', 'undo'].map(id => {
    const value = id === 'screenshot' && resourceFailed ? false : summary?.[id]
    const status = value === true ? 'passed' : value === false ? 'failed' : (summary ? 'not_run' : 'failed')
    const passedEvidence = id === 'screenshot' && summary?.resource === true
      ? 'called through the Kimi CLI bundled fastmcp client (including resources/read)'
      : 'called through the Kimi CLI bundled fastmcp client'
    return step(
      id,
      status,
      status === 'passed' ? passedEvidence : status === 'failed' ? actionOutput : 'not reached',
    )
  })
  return {
    id: 'kimi-cli-1',
    title: 'Kimi CLI 1.x',
    status: actionSteps.every(item => item.status === 'passed') ? 'tools_passed' : 'transport_passed',
    evidence: summary
      ? `kimi mcp test listed ${tools} tools`
      : 'kimi mcp test listed tools, but the bundled fastmcp client actions did not report a summary',
    tools,
    ...(typeof summary?.resource === 'boolean' ? { resourceRead: summary.resource } : {}),
    steps: [
      step('handshake', 'passed', `kimi mcp test listed ${tools} tools`),
      ...actionSteps,
      step('revoke_rejects_old_resource', 'not_run', 'requires a client session held across revocation; the packaged GUI session records the resource check'),
    ],
  }
}

export function resolveKimiCli1Command(lookup, env) {
  const legacy = lookup('kimi-cli', env)
  if (legacy) return legacy
  const kimi = lookup('kimi', env)
  // Legacy Kimi CLI 1.x ships as a Python launcher with an absolute shebang
  // and supports `mcp test`. Kimi Code CLI 2.x (`kimi`) is a native binary
  // without an `mcp` subcommand and must be exercised via --client-sessions=kimi-code.
  return kimi && interpreterFromLauncher(kimi) ? kimi : null
}

function kimiCodeReport({ lookup, env }) {
  const command = lookup('kimi', env)
  if (!command || interpreterFromLauncher(command)) {
    return {
      id: 'kimi-code',
      title: 'Kimi Code CLI',
      status: 'missing_environment',
      evidence: command ? 'kimi on PATH is a Python launcher (Kimi CLI 1.x), not Kimi Code CLI 2.x' : 'command not on PATH',
      steps: LIVE_STEPS.map(id => step(id, 'not_run', 'client is not installed')),
    }
  }
  return {
    id: 'kimi-code',
    title: 'Kimi Code CLI',
    status: 'present_not_exercised',
    evidence: 'Kimi Code CLI 2.x does not expose a model-free mcp test subcommand; exercise live tools via --client-sessions=kimi-code',
    steps: LIVE_STEPS.map(id => step(id, 'not_run', 'requires --client-sessions=kimi-code')),
  }
}

function dshReport({ lookup, env }) {
  const command = lookup('dsh', env)
  if (!command) {
    return {
      id: 'dsh',
      title: 'DeepSeek Harness',
      status: 'missing_environment',
      evidence: 'command not on PATH',
      steps: LIVE_STEPS.map(id => step(id, 'not_run', 'client is not installed')),
    }
  }
  return {
    id: 'dsh',
    title: 'DeepSeek Harness',
    status: 'present_not_exercised',
    evidence: 'DeepSeek Harness does not expose a model-free mcp test subcommand; exercise live tools via --client-sessions=dsh',
    steps: LIVE_STEPS.map(id => step(id, 'not_run', 'requires --client-sessions=dsh')),
  }
}

function kimiReport({ spawnSync, lookup, config, tempDir, env, token }) {
  const command = resolveKimiCli1Command(lookup, env)
  if (!command) {
    return { id: 'kimi-cli-1', title: 'Kimi CLI 1.x', status: 'missing_environment', evidence: 'command not on PATH', steps: LIVE_STEPS.map(id => step(id, 'not_run', 'client is not installed')) }
  }
  const share = path.join(tempDir, 'live-kimi-cli')
  const configPath = path.join(share, 'mcp.json')
  writePrivateJson(configPath, kimiConfig(config))
  const result = run(spawnSync, command, ['mcp', 'test', 'futureox_design'], { env: { ...env, KIMI_SHARE_DIR: share } })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const tools = result.status === 0 ? parseKimiToolCount(output) : null
  if (tools === null) {
    return {
      id: 'kimi-cli-1',
      title: 'Kimi CLI 1.x',
      status: 'failed',
      evidence: cleanOutput(output, token).trim().split('\n').slice(0, 4).join('\n') || `exit ${result.status}`,
      steps: LIVE_STEPS.map((id, index) => step(id, index === 0 ? 'failed' : 'not_run', 'kimi mcp test did not list tools')),
    }
  }
  const python = interpreterFromLauncher(command)
  const actions = python
    ? run(spawnSync, python, [actionsFixture, configPath], { env })
    : { status: 1, stdout: '', stderr: 'could not resolve the Kimi CLI Python interpreter' }
  return formatKimiActions(tools, actions, token)
}

async function kimiReportAsync({ spawn, lookup, config, tempDir, env, token }) {
  const command = resolveKimiCli1Command(lookup, env)
  if (!command) {
    return { id: 'kimi-cli-1', title: 'Kimi CLI 1.x', status: 'missing_environment', evidence: 'command not on PATH', steps: LIVE_STEPS.map(id => step(id, 'not_run', 'client is not installed')) }
  }
  const share = path.join(tempDir, 'live-kimi-cli')
  const configPath = path.join(share, 'mcp.json')
  writePrivateJson(configPath, kimiConfig(config))
  const result = await runAsync(spawn, command, ['mcp', 'test', 'futureox_design'], { env: { ...env, KIMI_SHARE_DIR: share } })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const tools = result.status === 0 ? parseKimiToolCount(output) : null
  if (tools === null) {
    return {
      id: 'kimi-cli-1',
      title: 'Kimi CLI 1.x',
      status: 'failed',
      evidence: cleanOutput(output, token).trim().split('\n').slice(0, 4).join('\n') || `exit ${result.status}`,
      steps: LIVE_STEPS.map((id, index) => step(id, index === 0 ? 'failed' : 'not_run', 'kimi mcp test did not list tools')),
    }
  }
  const python = interpreterFromLauncher(command)
  const actions = python
    ? await runAsync(spawn, python, [actionsFixture, configPath], { env })
    : { status: 1, stdout: '', stderr: 'could not resolve the Kimi CLI Python interpreter' }
  return formatKimiActions(tools, actions, token)
}

function tomlBasic(value) {
  const text = String(value)
  if (/[\u0000-\u001f]/.test(text)) throw new Error('MCP config value cannot contain a control character')
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

export function codexConfigToml(config) {
  if (!config?.command) throw new Error('A packaged stdio command is required')
  const lines = [
    '[analytics]',
    'enabled = false',
    '',
    '[mcp_servers.futureox_design]',
    `command = ${tomlBasic(config.command)}`,
    `args = [${(config.args ?? []).map(tomlBasic).join(', ')}]`,
    '',
    '[mcp_servers.futureox_design.env]',
  ]
  for (const [key, value] of Object.entries(config.env ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error('Unexpected MCP environment key')
    lines.push(`${key} = ${tomlBasic(value)}`)
  }
  return `${lines.join('\n')}\n`
}

const codexHelper = fileURLToPath(new URL('codex-mcp-session.mjs', import.meta.url))

function codexChildEnv(env, home) {
  return {
    PATH: env.PATH ?? '',
    HOME: home,
    CODEX_HOME: home,
    LANG: env.LANG || 'C.UTF-8',
    TERM: 'dumb',
  }
}

function parseCodexHelper(stdout) {
  const line = String(stdout ?? '').trim().split('\n').filter(Boolean).at(-1)
  if (!line) return null
  try { return JSON.parse(line) } catch { return null }
}

function formatCodexResult(result, token) {
  const summary = result.status === 0 ? parseCodexHelper(result.stdout) : null
  const output = cleanOutput(`${result.stdout ?? ''}${result.stderr ?? ''}`, token)
  if (!summary?.connected) {
    return {
      id: 'codex',
      title: 'Codex',
      status: 'failed',
      evidence: summary?.evidence || output.trim().split('\n').slice(0, 4).join('\n') || `exit ${result.status}`,
      steps: LIVE_STEPS.map((id, index) => step(id, index === 0 ? 'failed' : 'not_run', 'codex app-server did not list the packaged tools')),
    }
  }
  const actionSteps = ['read', 'edit', 'screenshot', 'undo'].map(id => {
    const value = summary[id]
    const status = value === true ? 'passed' : value === false ? 'failed' : 'not_run'
    return step(
      id,
      status,
      status === 'passed' ? 'called through codex app-server mcpServer/tool/call' : status === 'failed' ? (summary.evidence || 'codex app-server tool call did not complete') : 'not reached',
    )
  })
  return {
    id: 'codex',
    title: 'Codex',
    status: actionSteps.every(item => item.status === 'passed') ? 'tools_passed' : 'transport_passed',
    evidence: summary.evidence || `codex app-server listed ${summary.toolCount ?? 0} tools`,
    tools: summary.toolCount ?? null,
    steps: [
      step('handshake', 'passed', `codex app-server listed ${summary.toolCount ?? 0} tools`),
      ...actionSteps,
      step('revoke_rejects_old_resource', 'not_run', 'requires the same config after the packaged editor revokes automation'),
    ],
  }
}

function codexReport({ spawnSync, lookup, config, tempDir, env, token }) {
  const command = lookup('codex', env)
  if (!command) {
    return { id: 'codex', title: 'Codex', status: 'missing_environment', evidence: 'command not on PATH', steps: LIVE_STEPS.map(id => step(id, 'not_run', 'client is not installed')) }
  }
  const home = path.join(tempDir, 'live-codex')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  writeFileSync(path.join(home, 'config.toml'), codexConfigToml(config), { mode: 0o600 })
  const result = run(spawnSync, process.execPath, [codexHelper, '--home', home, '--codex', command], {
    env: codexChildEnv(env, home),
    timeout: 180000,
  })
  return formatCodexResult(result, token)
}

async function codexReportAsync({ spawn, lookup, config, tempDir, env, token }) {
  const command = lookup('codex', env)
  if (!command) {
    return { id: 'codex', title: 'Codex', status: 'missing_environment', evidence: 'command not on PATH', steps: LIVE_STEPS.map(id => step(id, 'not_run', 'client is not installed')) }
  }
  const home = path.join(tempDir, 'live-codex')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  writeFileSync(path.join(home, 'config.toml'), codexConfigToml(config), { mode: 0o600 })
  const result = await runAsync(spawn, process.execPath, [codexHelper, '--home', home, '--codex', command], {
    env: codexChildEnv(env, home),
    timeout: 180000,
  })
  return formatCodexResult(result, token)
}

export function runLiveExternalClients(config, { tempDir, env = process.env, spawnSync = defaultSpawnSync, lookup = commandPath, token } = {}) {
  if (!config?.command || !Array.isArray(config.args)) throw new Error('A packaged stdio config is required')
  if (!tempDir) throw new Error('A private temporary directory is required')
  const secret = token ?? config.env?.FUTUREOX_DESIGN_BRIDGE_TOKEN
  const clients = [
    claudeReport({ spawnSync, lookup, config, tempDir, env, token: secret }),
    kimiReport({ spawnSync, lookup, config, tempDir, env, token: secret }),
    kimiCodeReport({ lookup, env }),
    codexReport({ spawnSync, lookup, config, tempDir, env, token: secret }),
    dshReport({ lookup, env }),
  ]
  if (JSON.stringify(clients).includes('FUTUREOX_DESIGN_BRIDGE_TOKEN') || (secret && JSON.stringify(clients).includes(secret))) {
    throw new Error('Live client report included a credential')
  }
  return { clients }
}

export async function runLiveExternalClientsAsync(config, { tempDir, env = process.env, spawn = defaultSpawn, lookup = commandPath, token } = {}) {
  if (!config?.command || !Array.isArray(config.args)) throw new Error('A packaged stdio config is required')
  if (!tempDir) throw new Error('A private temporary directory is required')
  const secret = token ?? config.env?.FUTUREOX_DESIGN_BRIDGE_TOKEN
  const clients = [
    await claudeReportAsync({ spawn, lookup, config, tempDir, env, token: secret }),
    await kimiReportAsync({ spawn, lookup, config, tempDir, env, token: secret }),
    kimiCodeReport({ lookup, env }),
    await codexReportAsync({ spawn, lookup, config, tempDir, env, token: secret }),
    dshReport({ lookup, env }),
  ]
  if (JSON.stringify(clients).includes('FUTUREOX_DESIGN_BRIDGE_TOKEN') || (secret && JSON.stringify(clients).includes(secret))) {
    throw new Error('Live client report included a credential')
  }
  return { clients }
}

function formatOldConfigAfterRevoke(result, secret) {
  const output = cleanOutput(`${result.stdout ?? ''}${result.stderr ?? ''}`, secret)
  const accepted = result.status === 0 && parseKimiToolCount(output) !== null
  return {
    status: accepted ? 'accepted' : 'rejected',
    evidence: accepted ? 'the revoked config still listed tools' : output.trim().split('\n').slice(0, 4).join('\n') || `exit ${result.status}`,
  }
}

export function verifyOldConfigAfterRevoke(config, { tempDir, env = process.env, spawnSync = defaultSpawnSync, lookup = commandPath, token } = {}) {
  const secret = token ?? config.env?.FUTUREOX_DESIGN_BRIDGE_TOKEN
  const command = resolveKimiCli1Command(lookup, env)
  if (!command) return { status: 'missing_environment', evidence: 'Kimi CLI 1.x is not installed' }
  const share = path.join(tempDir, 'revoked-kimi-cli')
  writePrivateJson(path.join(share, 'mcp.json'), kimiConfig(config))
  const result = run(spawnSync, command, ['mcp', 'test', 'futureox_design'], { env: { ...env, KIMI_SHARE_DIR: share } })
  return formatOldConfigAfterRevoke(result, secret)
}

export async function verifyOldConfigAfterRevokeAsync(config, { tempDir, env = process.env, spawn = defaultSpawn, lookup = commandPath, token } = {}) {
  const secret = token ?? config.env?.FUTUREOX_DESIGN_BRIDGE_TOKEN
  const command = resolveKimiCli1Command(lookup, env)
  if (!command) return { status: 'missing_environment', evidence: 'Kimi CLI 1.x is not installed' }
  const share = path.join(tempDir, 'revoked-kimi-cli')
  writePrivateJson(path.join(share, 'mcp.json'), kimiConfig(config))
  const result = await runAsync(spawn, command, ['mcp', 'test', 'futureox_design'], { env: { ...env, KIMI_SHARE_DIR: share } })
  return formatOldConfigAfterRevoke(result, secret)
}

function formatCodexAfterRevoke(result, secret) {
  const summary = parseCodexHelper(result.stdout)
  const output = cleanOutput(`${result.stdout ?? ''}${result.stderr ?? ''}`, secret)
  if (!summary || typeof summary.accepted !== 'boolean') {
    return { status: 'failed', evidence: output.trim().split('\n').slice(0, 4).join('\n') || `exit ${result.status}` }
  }
  return {
    status: summary.accepted ? 'accepted' : 'rejected',
    evidence: summary.evidence || (summary.accepted ? 'the revoked config still read the document' : 'the revoked config was rejected'),
  }
}

export function verifyCodexAfterRevoke(config, { tempDir, env = process.env, spawnSync = defaultSpawnSync, lookup = commandPath, token } = {}) {
  const secret = token ?? config.env?.FUTUREOX_DESIGN_BRIDGE_TOKEN
  const command = lookup('codex', env)
  if (!command) return { status: 'missing_environment', evidence: 'Codex is not installed' }
  const home = path.join(tempDir, 'revoked-codex')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  writeFileSync(path.join(home, 'config.toml'), codexConfigToml(config), { mode: 0o600 })
  const result = run(spawnSync, process.execPath, [codexHelper, '--home', home, '--codex', command, '--revoke-check'], {
    env: codexChildEnv(env, home),
    timeout: 180000,
  })
  return formatCodexAfterRevoke(result, secret)
}

export async function verifyCodexAfterRevokeAsync(config, { tempDir, env = process.env, spawn = defaultSpawn, lookup = commandPath, token } = {}) {
  const secret = token ?? config.env?.FUTUREOX_DESIGN_BRIDGE_TOKEN
  const command = lookup('codex', env)
  if (!command) return { status: 'missing_environment', evidence: 'Codex is not installed' }
  const home = path.join(tempDir, 'revoked-codex')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  writeFileSync(path.join(home, 'config.toml'), codexConfigToml(config), { mode: 0o600 })
  const result = await runAsync(spawn, process.execPath, [codexHelper, '--home', home, '--codex', command, '--revoke-check'], {
    env: codexChildEnv(env, home),
    timeout: 180000,
  })
  return formatCodexAfterRevoke(result, secret)
}