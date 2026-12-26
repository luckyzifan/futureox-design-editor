import { existsSync, realpathSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import { windowsDocumentChildEnvironment } from './document-capacity.mjs'
import { hasHostPathOrOsError } from './security.mjs'
import { createHostErrorReporter } from './host-error-log.mjs'

const reportFigmaMcpHostError = createHostErrorReporter()

export function safeMcpFailureReason(error, token) {
  const raw = String(error?.message || 'unavailable')
  const redacted = typeof token === 'string' && token ? raw.replaceAll(token, '[redacted]') : raw
  const cleaned = redacted.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned || hasHostPathOrOsError(cleaned)) return 'unavailable'
  return cleaned.slice(0, 200)
}

/** Outside ASAR so both Electron and external stdio clients can run these exact files. */
export function desktopMcpPaths(resourcesPath) {
  const root = resourcesPath ? path.join(resourcesPath, 'design-mcp', 'src') : fileURLToPath(new URL('../../design-mcp/src/', import.meta.url))
  return { cli: path.join(root, 'cli.mjs'), figmaCli: path.join(root, 'figma-cli.mjs'), http: path.join(root, 'figma-http.mjs'), sketchHttp: path.join(root, 'sketch-http.mjs') }
}

// Some clients replace the child environment with this object. Packaged Electron
// still has to resolve its libraries, temporary directory, and locale from here.
const LAUNCH_ENV_KEYS = ['HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'TMPDIR', 'TEMP', 'TMP', 'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'XDG_RUNTIME_DIR', 'APPDATA', 'LOCALAPPDATA']

function readEnv(env, name, platform) {
  if (platform !== 'win32') return { key: name, value: env[name] }
  const key = Object.keys(env).find(item => item.toLowerCase() === name.toLowerCase())
  return key ? { key, value: env[key] } : { key: name, value: undefined }
}

export function packagedElectronLaunchEnv(baseEnv = process.env, platform = process.platform) {
  const env = { ELECTRON_RUN_AS_NODE: '1' }
  for (const name of LAUNCH_ENV_KEYS) {
    const { key, value } = readEnv(baseEnv, name, platform)
    if (typeof value !== 'string' || value.length === 0 || value.length > 32768 || /[\0\r\n]/.test(value)) continue
    env[key] = value
  }
  return env
}

export function desktopMcpClientConfig(connection, {
  resourcesPath, format, executable = process.execPath, env = process.env, platform = process.platform,
} = {}) {
  if (format === 'figma-http' || format === 'sketch-http') {
    const url = format === 'figma-http' ? connection?.figmaMcp?.url : connection?.sketchMcp?.url
    if (!url) return null
    const serverName = format === 'figma-http' ? 'futureox_design_figma_http' : 'futureox_design_sketch_http'
    return { mcpServers: { [serverName]: {
      type: 'http', url, headers: { Authorization: `Bearer ${connection.token}` },
    } } }
  }
  const paths = desktopMcpPaths(resourcesPath)
  const figma = format === 'figma-stdio'
  const sketch = format === 'sketch-stdio'
  const name = figma ? 'futureox_design_figma' : sketch ? 'futureox_design_sketch' : 'futureox_design'
  const baseEntry = {
    // Electron locates ICU and its DLLs beside the launched .exe. A file
    // symlink outside the install directory has no such siblings.
    command: platform === 'win32' && path.win32.isAbsolute(executable) && existsSync(executable)
      ? realpathSync.native(executable) : executable,
    args: figma ? [paths.figmaCli] : sketch ? [paths.cli, '--catalog', 'sketch'] : [paths.cli],
    env: {
      ...packagedElectronLaunchEnv(env, platform),
      // Windows has no standalone native-memory probe.
      ...windowsDocumentChildEnvironment({}, platform),
      FUTUREOX_DESIGN_SOCKET: connection.endpoint,
      FUTUREOX_DESIGN_SESSION: connection.sessionId,
      FUTUREOX_DESIGN_BRIDGE_TOKEN: connection.token,
    },
    ...(format === 'kimi-cli-1' ? { keep_alive: false } : {}),
  }
  if (format === 'dsh') {
    return [{
      id: 'mcp-futureox',
      name: '@deepseek-ai/dsh-mcp-client',
      config: {
        serverName: name,
        transport: 'stdio',
        command: baseEntry.command,
        args: baseEntry.args,
        env: baseEntry.env,
      },
    }]
  }
  return { mcpServers: { [name]: baseEntry } }
}

function assertCleanTomlString(label, value) {
  if (typeof value !== 'string' || value.length === 0 || /[\0\r\n]/.test(value)) {
    throw new TypeError(`Invalid Codex MCP TOML ${label}`)
  }
}

export function codexMcpToml(config) {
  const servers = config?.mcpServers
  const entries = servers && typeof servers === 'object' ? Object.entries(servers) : []
  if (entries.length === 0) throw new TypeError('Expected at least one MCP server entry for Codex TOML')
  const blocks = []
  for (const [serverName, entry] of entries) {
    if (!/^[A-Za-z0-9_-]+$/.test(serverName)) throw new TypeError(`Invalid Codex MCP server name: ${serverName}`)
    if (!entry || typeof entry !== 'object' || !Array.isArray(entry.args)) {
      throw new TypeError(`Invalid Codex MCP entry for ${serverName}`)
    }
    assertCleanTomlString(`${serverName}.command`, entry.command)
    for (const arg of entry.args) assertCleanTomlString(`${serverName}.args`, arg)
    const envEntries = Object.entries(entry.env ?? {})
    for (const [key, value] of envEntries) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new TypeError(`Invalid Codex MCP env key: ${key}`)
      if (typeof value !== 'string' || /[\0\r\n]/.test(value)) throw new TypeError(`Invalid Codex MCP env value for ${key}`)
    }
    blocks.push(
      `[mcp_servers.${serverName}]`,
      'command = ' + JSON.stringify(entry.command),
      'args = ' + JSON.stringify(entry.args),
      '',
      `[mcp_servers.${serverName}.env]`,
      ...envEntries.map(([key, value]) => key + ' = ' + JSON.stringify(value)),
      '',
    )
  }
  return blocks.join('\n')
}

export function parseCodexMcpToml(toml) {
  if (typeof toml !== 'string' || toml.trim().length === 0) throw new TypeError('Codex MCP TOML must be a non-empty string')
  const servers = {}
  let section = null
  for (const rawLine of toml.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const tableMatch = /^\[mcp_servers\.([A-Za-z0-9_-]+)(?:\.(env))?\]$/.exec(line)
    if (tableMatch) {
      const [, name, sub] = tableMatch
      servers[name] ??= { command: '', args: [], env: {} }
      section = { name, env: sub === 'env' }
      continue
    }
    if (!section) throw new SyntaxError(`Unexpected line before [mcp_servers.*] table: ${line}`)
    const assignMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/.exec(line)
    if (!assignMatch) throw new SyntaxError(`Invalid TOML assignment in Codex MCP config: ${line}`)
    const [, key, rhs] = assignMatch
    const parsed = JSON.parse(rhs)
    const target = servers[section.name]
    if (section.env) {
      if (typeof parsed !== 'string') throw new TypeError(`Expected string env value for ${key}`)
      target.env[key] = parsed
    } else if (key === 'command') {
      if (typeof parsed !== 'string' || !parsed) throw new TypeError('Expected non-empty command in Codex MCP config')
      target.command = parsed
    } else if (key === 'args') {
      if (!Array.isArray(parsed) || !parsed.every(item => typeof item === 'string')) {
        throw new TypeError('Expected string array args in Codex MCP config')
      }
      target.args = parsed
    } else {
      target[key] = parsed
    }
  }
  if (Object.keys(servers).length === 0) throw new SyntaxError('No [mcp_servers.*] tables found in Codex MCP TOML')
  return { mcp_servers: servers }
}

export function externalMcpClientProfiles(connection, options = {}) {
  const stdio = desktopMcpClientConfig(connection, { ...options, format: 'stdio' })
  const codexToml = codexMcpToml(stdio)
  const codexParsed = parseCodexMcpToml(codexToml)
  const kimiCli1 = desktopMcpClientConfig(connection, { ...options, format: 'kimi-cli-1' })
  const dsh = desktopMcpClientConfig(connection, { ...options, format: 'dsh' })
  const figmaStdio = desktopMcpClientConfig(connection, { ...options, format: 'figma-stdio' })
  const figmaHttp = desktopMcpClientConfig(connection, { ...options, format: 'figma-http' })
  const sketchStdio = desktopMcpClientConfig(connection, { ...options, format: 'sketch-stdio' })
  const sketchHttp = desktopMcpClientConfig(connection, { ...options, format: 'sketch-http' })
  return {
    'claude-code': {
      id: 'claude-code',
      title: 'Claude Code',
      transport: 'stdio',
      entry: 'cli.mjs',
      keepAlive: true,
      serverName: 'futureox_design',
      config: stdio,
      launch: stdio.mcpServers.futureox_design,
    },
    codex: {
      id: 'codex',
      title: 'Codex',
      transport: 'stdio',
      entry: 'cli.mjs',
      keepAlive: true,
      serverName: 'futureox_design',
      toml: codexToml,
      config: codexParsed,
      launch: codexParsed.mcp_servers.futureox_design,
    },
    'kimi-cli-1': {
      id: 'kimi-cli-1',
      title: 'Kimi CLI 1.x',
      transport: 'stdio',
      entry: 'cli.mjs',
      keepAlive: false,
      serverName: 'futureox_design',
      config: kimiCli1,
      launch: kimiCli1.mcpServers.futureox_design,
    },
    'kimi-code': {
      id: 'kimi-code',
      title: 'Kimi Code CLI 2.x',
      transport: 'stdio',
      entry: 'cli.mjs',
      keepAlive: true,
      serverName: 'futureox_design',
      config: stdio,
      launch: stdio.mcpServers.futureox_design,
    },
    dsh: {
      id: 'dsh',
      title: 'DeepSeek Harness',
      transport: 'stdio',
      entry: 'cli.mjs',
      keepAlive: true,
      serverName: 'futureox_design',
      config: dsh,
      launch: {
        command: dsh[0].config.command,
        args: dsh[0].config.args,
        env: dsh[0].config.env,
      },
    },
    'figma-stdio': {
      id: 'figma-stdio',
      title: 'Figma-compatible stdio MCP',
      transport: 'stdio',
      entry: 'figma-cli.mjs',
      keepAlive: true,
      serverName: 'futureox_design_figma',
      toml: codexMcpToml(figmaStdio),
      config: figmaStdio,
      launch: figmaStdio.mcpServers.futureox_design_figma,
    },
    ...(figmaHttp ? {
      'figma-http': {
        id: 'figma-http',
        title: 'Loopback HTTP Figma MCP',
        transport: 'http',
        entry: 'figma-http.mjs',
        keepAlive: true,
        serverName: 'futureox_design_figma_http',
        config: figmaHttp,
        launch: figmaHttp.mcpServers.futureox_design_figma_http,
      },
    } : {}),
    ...(sketchStdio ? {
      'sketch-stdio': {
        id: 'sketch-stdio',
        title: 'Sketch-compatible stdio MCP',
        transport: 'stdio',
        entry: 'cli.mjs',
        keepAlive: true,
        serverName: 'futureox_design_sketch',
        toml: codexMcpToml(sketchStdio),
        config: sketchStdio,
        launch: sketchStdio.mcpServers.futureox_design_sketch,
      },
    } : {}),
    ...(sketchHttp ? {
      'sketch-http': {
        id: 'sketch-http',
        title: 'Loopback HTTP Sketch MCP',
        transport: 'http',
        entry: 'sketch-http.mjs',
        keepAlive: true,
        serverName: 'futureox_design_sketch_http',
        config: sketchHttp,
        launch: sketchHttp.mcpServers.futureox_design_sketch_http,
      },
    } : {}),
  }
}

/** Starts the loopback Figma-shaped MCP server for one enabled automation session.
 * The bearer token stays the bridge token. Status and errors must not repeat it. */

export function attachFigmaMcp(bridge, start) {
  const hosts = new Map()
  let published = null
  let closingHosts = Promise.resolve()
  const rawClose = bridge.close.bind(bridge)
  const rawStatus = bridge.status.bind(bridge)
  const rawConnection = bridge.connection.bind(bridge)
  bridge.close = () => {
    const activeHosts = [...hosts.values()]
    hosts.clear()
    published = null
    const closing = rawClose()
    if (activeHosts.length) {
      closingHosts = closingHosts
        .then(() => Promise.allSettled(activeHosts.map(host => host?.close?.())))
        .then(() => undefined, () => undefined)
    }
    return Promise.all([closingHosts, Promise.resolve(closing).catch(() => undefined)]).then(() => closing)
  }
  bridge.status = () => {
    const status = rawStatus()
    if (!published || status.sessionId !== published.sessionId) return status
    return { ...status, figmaMcp: published.info }
  }
  bridge.connection = () => {
    const value = rawConnection()
    if (!value || !published || published.sessionId !== value.sessionId || !published.info.url) return value
    return { ...value, figmaMcp: { url: published.info.url, transport: 'http', protocol: '2025-11-25' } }
  }
  const changed = () => { if (typeof bridge.onChange === 'function') bridge.onChange() }
  return {
    async afterEnable(config) {
      let host
      try {
        host = await start(config)
        if (bridge.active?.sessionId !== config.sessionId) {
          await host?.close?.()
          const info = { available: false, reason: 'session-changed' }
          return { ...config, figmaMcp: info }
        }
        if (host?.url) hosts.set(config.sessionId, host)
        const info = host?.url ? { url: host.url, transport: 'http' } : { available: false, reason: host?.reason || 'unavailable' }
        published = { sessionId: config.sessionId, info }
        changed()
        return { ...config, figmaMcp: host?.url ? { ...info, protocol: '2025-11-25' } : info }
      } catch (error) {
        await host?.close?.()
        reportFigmaMcpHostError('figma-mcp-start')
        const reason = safeMcpFailureReason(error, config.token)
        const info = { available: false, reason }
        if (bridge.active?.sessionId === config.sessionId) { published = { sessionId: config.sessionId, info }; changed() }
        return { ...config, figmaMcp: info }
      }
    },
  }
}

export async function startDesktopFigmaMcp(config, resourcesPath) {
  const { startLoopbackFigmaMcp } = await import(pathToFileURL(desktopMcpPaths(resourcesPath).http).href)
  return startLoopbackFigmaMcp({
    endpoint: config.endpoint,
    sessionId: config.sessionId,
    token: config.token,
    connectTimeoutMs: 2000,
  })
}
