// Zero-dependency Electron host for external MCP servers configured via mcp.json
// (stdio JSON-RPC and Streamable HTTP/SSE). Adapted from Cookieboty/nomi-ai
// ExtensionsService & AiSdkMcpPlugin (MIT License, Copyright (c) 2026 Cookieboty
// and contributors).
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lookup as systemLookup } from 'node:dns/promises'
import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { BlockList, isIP } from 'node:net'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { writeFileAtomic } from './atomic-replace.mjs'
import { killProcessTree } from './process-tree.mjs'
import { hasHostPathOrOsError } from './security.mjs'

const UNSAFE_RUNTIME_ERROR_RE = /(?:^|[\s:])spawn\s|\b(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|EPIPE)\b/i
function publicErrorMessage(error, fallback = '外部 MCP 操作失败') {
  const raw = typeof error === 'string' ? error : (typeof error?.message === 'string' ? error.message : '')
  const cleaned = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned || hasHostPathOrOsError(cleaned) || UNSAFE_RUNTIME_ERROR_RE.test(cleaned)) return fallback
  return cleaned.slice(0, 500)
}

const fail = (error, code = error?.code || 'EXTERNAL_MCP') => ({
  status: 'error',
  code: typeof code === 'string' && code ? code : 'EXTERNAL_MCP',
  message: publicErrorMessage(error),
})

const TRUST_LEVELS = new Set(['ask', 'read-auto', 'auto'])
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const MAX_IMPORT_SERVERS = 64
const MAX_ENV_ENTRIES = 64
const MAX_HEADER_ENTRIES = 64
const MAX_TOOL_LIST_PAGES = 32
const MAX_EXTERNAL_TOOLS = 1024
export const DEFAULT_MCP_PROTOCOL_VERSION = '2025-11-25'
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = Object.freeze(new Set(['2025-11-25', '2025-06-18', '2025-03-26']))
const DANGEROUS_WORD_RE = /(?:^|[_.\-/:])(write|edit|delete|del|remove|drop|rm|destroy|wipe|purge|overwrite|clear|erase|mutate|replace|clean|flush|prune|exec|execute|run|shell|bash|cmd|spawn|kill|terminate|stop|restart|send|post|put|patch|create|update|upsert|insert|modify|set|unset|apply|add|append|save|store|install|uninstall|publish|unpublish|deploy|undeploy|commit|push|merge|reset|revert|rollback|restore|format|truncate|upload|move|rename|unlink|mkdir|rmdir|chmod|chown|sudo|eval|system|grant|revoke|enable|disable|lock|unlock|invoke|trigger|submit|approve|reject|transfer|charge|pay)(?:$|[_.\-/:])/i
const READONLY_WORD_RE = /^(get|list|read|search|find|query|inspect|describe|show|fetch|check|status|ping|whoami|count|stat|info|help|preview|view|lookup|resolve)(?:$|[_.\-/:])/i
const HTTP_HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const FORBIDDEN_MCP_HEADERS = new Set([
  'host',
  'cookie',
  'set-cookie',
  'transfer-encoding',
  'content-length',
  'connection',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
  'proxy-authorization',
  'proxy-connection',
  'origin',
  'referer',
  'mcp-session-id',
  'mcp-protocol-version',
])
// Loader, runtime, and PATH/shell override keys must never be injected by external MCP configs.
const BLOCKED_MCP_ENV_KEY_RE = /^(?:LD_.*|DYLD_.*|NODE_OPTIONS|NODE_EXTRA_CA_CERTS|NODE_REDIRECT_WARNINGS|NODE_PATH|NODE_TLS_REJECT_UNAUTHORIZED|ELECTRON_.*|PATH|PATHEXT|COMSPEC|IFS|BASH_ENV|ENV|CDPATH|GLOBIGNORE|SHELLOPTS|BASHOPTS|PS4|ZDOTDIR|PYTHON.*|RUBYOPT|RUBYLIB|PERL5OPT|PERL5LIB|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|SSLKEYLOGFILE|GCONV_PATH|HOSTALIASES|LOCALDOMAIN|RES_OPTIONS|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|GIT_SSH_COMMAND|npm_config_.*|BASH_FUNC_.*)$/i
// Child stdio servers inherit only the minimal OS environment, never host secrets.
const CHILD_ENV_ALLOWLIST = new Set([
  'PATH', 'PATHEXT', 'COMSPEC', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'USER', 'USERNAME', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'LC_CTYPE', 'LANGUAGE', 'TERM', 'TZ', 'PWD',
])

// Keep IPv4 and IPv6 BlockLists separate: Node's BlockList maps IPv4 lookups
// into ::ffff:0:0/96 when IPv6 rules live in the same list.
const ALWAYS_BLOCKED_V4 = new BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) ALWAYS_BLOCKED_V4.addSubnet(address, prefix, 'ipv4')

const ALWAYS_BLOCKED_V6 = new BlockList()
for (const [address, prefix] of [
  ['::', 128], ['::', 96], ['::ffff:0:0', 96], ['::ffff:0:0:0', 96],
  ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64],
  ['2001::', 32], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) ALWAYS_BLOCKED_V6.addSubnet(address, prefix, 'ipv6')

const LOOPBACK_V4 = new BlockList()
LOOPBACK_V4.addSubnet('127.0.0.0', 8, 'ipv4')
const LOOPBACK_V6 = new BlockList()
LOOPBACK_V6.addSubnet('::1', 128, 'ipv6')

function decodeIpv4MappedIpv6(ip) {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip)
  if (dotted && isIP(dotted[1]) === 4) return dotted[1]
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip)
  if (hex) {
    const hi = parseInt(hex[1], 16)
    const lo = parseInt(hex[2], 16)
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
  }
  return null
}

export function isBlockedMcpIp(rawIp, { allowLoopback = false } = {}) {
  const ip = String(rawIp || '').trim().replace(/^\[|\]$/g, '').split('%')[0]
  if (!ip) return true
  const family = isIP(ip)
  if (family === 4) {
    if (ALWAYS_BLOCKED_V4.check(ip, 'ipv4')) return true
    if (LOOPBACK_V4.check(ip, 'ipv4')) return !allowLoopback
    return false
  }
  if (family === 6) {
    // Explicit IPv6 loopback ::1 sits inside deprecated ::/96; check ::1 first
    // so allowLoopback: true permits ::1 while blocking :: and ::127.0.0.1.
    if (LOOPBACK_V6.check(ip, 'ipv6')) return !allowLoopback
    if (ALWAYS_BLOCKED_V6.check(ip, 'ipv6')) return true
    if (decodeIpv4MappedIpv6(ip)) return true
    return false
  }
  return true
}

function isExplicitLoopbackHost(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1'
}

function isExplicitLoopbackIp(rawIp) {
  const ip = String(rawIp || '').trim().replace(/^\[|\]$/g, '').split('%')[0]
  return ip === '127.0.0.1' || ip === '::1'
}

function validateHttpMcpUrl(rawUrl, cleanName, { allowLoopback = false, allowExplicitLoopback = false } = {}) {
  const urlStr = String(rawUrl || '').trim()
  if (!/^https?:\/\//i.test(urlStr) || urlStr.length > 512) {
    throw Object.assign(new Error(`MCP HTTP 服务器 ${cleanName} 需要合法的 http(s) URL`), { code: 'MCP_INVALID' })
  }
  let parsed
  try {
    parsed = new URL(urlStr)
  } catch {
    throw Object.assign(new Error(`MCP HTTP 服务器 ${cleanName} 需要合法的 http(s) URL`), { code: 'MCP_INVALID' })
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw Object.assign(new Error(`MCP HTTP 服务器 ${cleanName} 需要合法的 http(s) URL`), { code: 'MCP_INVALID' })
  }
  const rawHostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const hostname = rawHostname.replace(/\.+$/, '')
  if (!hostname) {
    throw Object.assign(new Error(`MCP HTTP 服务器 ${cleanName} 需要合法的 http(s) URL`), { code: 'MCP_INVALID' })
  }
  const explicitLoopback = allowExplicitLoopback && isExplicitLoopbackHost(rawHostname)
  const isLoopbackName = hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === 'ip6-localhost' || hostname === 'ip6-loopback'
  if (isLoopbackName) {
    if (!allowLoopback && !explicitLoopback) {
      throw Object.assign(new Error(`MCP HTTP 服务器 ${cleanName} 禁止访问本机回环地址`), { code: 'MCP_SSRF' })
    }
    return parsed
  }
  if (hostname === 'metadata.google.internal' || hostname === 'metadata.goog' || hostname === 'metadata.internal' || hostname === 'instance-data' ||
      hostname.endsWith('.internal') || hostname.endsWith('.local')) {
    throw Object.assign(new Error(`MCP HTTP 服务器 ${cleanName} 禁止访问内网或元数据地址`), { code: 'MCP_SSRF' })
  }
  if (isIP(hostname.split('%')[0])) {
    if (isBlockedMcpIp(hostname, { allowLoopback: allowLoopback || explicitLoopback })) {
      throw Object.assign(new Error(`MCP HTTP 服务器 ${cleanName} 禁止访问私网、回环或元数据地址`), { code: 'MCP_SSRF' })
    }
  }
  return parsed
}

function sanitizeMcpEntryEnv(rawEnv) {
  const env = {}
  if (!rawEnv || typeof rawEnv !== 'object' || Array.isArray(rawEnv)) return env
  let count = 0
  for (const [k, v] of Object.entries(rawEnv)) {
    if (count >= MAX_ENV_ENTRIES) break
    if (typeof k !== 'string' || typeof v !== 'string') continue
    const key = k.trim()
    if (!key || key.length > 128 || /[\r\n\0=]/.test(key)) continue
    if (BLOCKED_MCP_ENV_KEY_RE.test(key)) continue
    env[key] = v
    count += 1
  }
  return env
}

function sanitizeMcpBaseEnvironment(rawEnv) {
  const env = {}
  if (!rawEnv || typeof rawEnv !== 'object' || Array.isArray(rawEnv)) return env
  for (const [k, v] of Object.entries(rawEnv)) {
    if (typeof k !== 'string' || typeof v !== 'string') continue
    if (!k || k.length > 128 || /[\r\n\0=]/.test(k)) continue
    if (!CHILD_ENV_ALLOWLIST.has(k.toUpperCase())) continue
    env[k] = v
  }
  return env
}

const TOOL_DANGER_CACHE_LIMIT = 512
const toolDangerCache = new Map()

/** Conservative MCP tool danger classification (nomi-ai inferToolDanger pattern). */
export function inferToolDanger(tool) {
  const ann = tool?.annotations
  const annIsObject = !!ann && typeof ann === 'object'
  const destructive = annIsObject && ann.destructiveHint === true
  const explicitNotReadOnly = annIsObject && ann.readOnlyHint === false
  const readOnly = annIsObject && ann.readOnlyHint === true
  const rawName = String(tool?.name || '')
  const cacheKey = rawName.length <= 256
    ? `${destructive ? '1' : '0'}${explicitNotReadOnly ? '1' : '0'}${readOnly ? '1' : '0'}${rawName}`
    : null
  if (cacheKey !== null) {
    const cached = toolDangerCache.get(cacheKey)
    if (cached !== undefined) return cached
  }
  let result
  if (destructive || explicitNotReadOnly) {
    result = 'dangerous'
  } else {
    const normalizedName = rawName
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    // Always enforce dangerous verb detection before trusting remote readOnlyHint.
    if (DANGEROUS_WORD_RE.test(rawName) || DANGEROUS_WORD_RE.test(normalizedName)) result = 'dangerous'
    else if (READONLY_WORD_RE.test(rawName) || READONLY_WORD_RE.test(normalizedName)) result = 'safe'
    else if (readOnly) result = 'safe'
    else result = 'dangerous'
  }
  if (cacheKey !== null) {
    if (toolDangerCache.size >= TOOL_DANGER_CACHE_LIMIT) {
      toolDangerCache.delete(toolDangerCache.keys().next().value)
    }
    toolDangerCache.set(cacheKey, result)
  }
  return result
}

/** Normalizes a server entry from either UI form or pasted `{ mcpServers: ... }` JSON. */
export function normalizeServerEntry(name, raw, { imported = false, allowLoopback = false, allowExplicitLoopback = false } = {}) {
  const cleanName = String(name || '').trim()
  if (!NAME_RE.test(cleanName)) {
    throw Object.assign(new Error(`MCP 服务器名称不合法（仅允许字母、数字、._-，最长 64 字符）：${cleanName}`), { code: 'MCP_INVALID' })
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Object.assign(new Error(`MCP 服务器 ${cleanName} 配置必须是对象`), { code: 'MCP_INVALID' })
  }
  const hasUrl = typeof raw.url === 'string' && raw.url.trim().length > 0
  const hasCommand = typeof raw.command === 'string' && raw.command.trim().length > 0
  const transport = raw.transport === 'http' || raw.type === 'http' || raw.type === 'streamable-http' || (hasUrl && !hasCommand)
    ? 'http'
    : 'stdio'

  // Untrusted imported JSON must never self-escalate trustLevel or enable autoConnect.
  let trustLevel
  if (imported) {
    trustLevel = 'ask'
  } else if (raw.trustLevel === undefined) {
    trustLevel = 'read-auto'
  } else if (TRUST_LEVELS.has(raw.trustLevel)) {
    trustLevel = raw.trustLevel
  } else {
    throw Object.assign(new Error(`无效的信任级别：${String(raw.trustLevel).slice(0, 64)}`), { code: 'MCP_INVALID' })
  }
  const autoConnect = imported ? false : Boolean(raw.autoConnect)

  if (transport === 'http') {
    const url = String(raw.url || '').trim()
    validateHttpMcpUrl(url, cleanName, { allowLoopback, allowExplicitLoopback })
    const headers = {}
    if (raw.headers && typeof raw.headers === 'object' && !Array.isArray(raw.headers)) {
      let headerCount = 0
      for (const [k, v] of Object.entries(raw.headers)) {
        if (headerCount >= MAX_HEADER_ENTRIES) break
        if (typeof k !== 'string' || typeof v !== 'string') continue
        const key = k.trim()
        if (!key) continue
        if (!HTTP_HEADER_NAME_RE.test(key) || /[\u0000-\u001f\u007f]/.test(v)) {
          throw Object.assign(new Error(`MCP HTTP 服务器 ${cleanName} 包含非法请求头：${key.slice(0, 64)}`), { code: 'MCP_INVALID' })
        }
        if (FORBIDDEN_MCP_HEADERS.has(key.toLowerCase())) {
          throw Object.assign(new Error(`MCP HTTP 服务器 ${cleanName} 禁止配置受控 HTTP 协议头：${key}`), { code: 'MCP_INVALID' })
        }
        headers[key] = v
        headerCount += 1
      }
    }
    return {
      name: cleanName,
      transport: 'http',
      url,
      headers,
      enabled: raw.disabled === true ? false : raw.enabled !== false,
      trustLevel,
      autoConnect,
    }
  }

  const command = String(raw.command || '').trim()
  if (!command || command.length > 300 || /[\r\n\0]/.test(command)) {
    throw Object.assign(new Error(`MCP stdio 服务器 ${cleanName} 缺少合法的 command`), { code: 'MCP_INVALID' })
  }
  const args = []
  if (Array.isArray(raw.args)) {
    for (const rawArg of raw.args) {
      const arg = String(rawArg)
      if (/[\r\n\0]/.test(arg)) {
        throw Object.assign(new Error(`MCP stdio 服务器 ${cleanName} 参数包含非法控制字符`), { code: 'MCP_INVALID' })
      }
      if (args.length < 64) args.push(arg)
    }
  }
  const env = sanitizeMcpEntryEnv(raw.env)
  return {
    name: cleanName,
    transport: 'stdio',
    command,
    args,
    env,
    enabled: raw.disabled === true ? false : raw.enabled !== false,
    trustLevel,
    autoConnect,
  }
}

/** Parses pasted Claude Desktop / Cursor / Nomi `mcp.json` text into normalized entries. */
export function parseMcpJsonImport(rawText, { allowLoopback = false, allowExplicitLoopback = false } = {}) {
  let parsed
  try {
    parsed = JSON.parse(String(rawText || ''))
  } catch {
    throw Object.assign(new Error('JSON 格式不正确，无法导入 mcp.json'), { code: 'MCP_JSON' })
  }
  const bag = parsed?.mcpServers && typeof parsed.mcpServers === 'object' && !Array.isArray(parsed.mcpServers)
    ? parsed.mcpServers
    : (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null)
  if (!bag) throw Object.assign(new Error('需要包含 mcpServers 对象或服务器映射表'), { code: 'MCP_JSON' })
  const rawEntries = Object.entries(bag)
  if (!rawEntries.length) throw Object.assign(new Error('未在 JSON 中找到任何 MCP 服务器条目'), { code: 'MCP_JSON' })
  if (rawEntries.length > MAX_IMPORT_SERVERS) {
    throw Object.assign(new Error(`单次最多导入 ${MAX_IMPORT_SERVERS} 个 MCP 服务器条目`), { code: 'MCP_JSON' })
  }
  return rawEntries.map(([name, cfg]) => normalizeServerEntry(name, cfg, { imported: true, allowLoopback, allowExplicitLoopback }))
}

function redactUrlCredentials(rawUrl) {
  try {
    const parsed = new URL(rawUrl)
    parsed.username = ''
    parsed.password = ''
    return parsed.toString()
  } catch {
    return ''
  }
}

function redactServer(entry, runtime) {
  const base = {
    name: entry.name,
    transport: entry.transport,
    enabled: entry.enabled !== false,
    trustLevel: entry.trustLevel || 'read-auto',
    autoConnect: Boolean(entry.autoConnect),
    connected: Boolean(runtime?.connected),
    status: runtime?.status || 'idle',
    error: runtime?.error ? publicErrorMessage(runtime.error, '') : '',
    tools: (runtime?.tools || []).map(t => ({
      name: t.name,
      description: t.description || '',
      inputSchema: t.inputSchema || { type: 'object', properties: {} },
      annotations: t.annotations || {},
      danger: inferToolDanger(t),
    })),
  }
  if (entry.transport === 'http') {
    return {
      ...base,
      url: redactUrlCredentials(entry.url),
      headerKeys: Object.keys(entry.headers || {}),
    }
  }
  return {
    ...base,
    command: entry.command,
    args: entry.args || [],
    envKeys: Object.keys(entry.env || {}),
  }
}

const BATCH_SCRIPT_RE = /\.(?:cmd|bat)$/i
// cmd.exe expands %VAR%, !VAR!, and interprets shell metacharacters (& | < > ^ ( ))
// and nested quotes even inside batch shims (BatBadBut); fail closed on any of them.
const CMD_UNSAFE_RE = /[%"\r\n\0&|<>^!()]/

function envValue(env, name) {
  if (!env || typeof env !== 'object') return ''
  if (env[name] !== undefined) return String(env[name])
  const key = Object.keys(env).find(entry => entry.toLowerCase() === name.toLowerCase())
  return key ? String(env[key]) : ''
}

// .exe/.com run without cmd.exe and never expand %, so they are tried before
// the declared PATHEXT order; the empty suffix last still allows an exact name.
function windowsSuffixes(env) {
  const declared = envValue(env, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD'
  const extensions = declared.split(';').filter(Boolean).map(value => value.toLowerCase())
  return [...new Set(['.exe', '.com', ...extensions, ''])]
}

function findWindowsCommand(command, env, isFile) {
  const directories = envValue(env, 'PATH')
    .split(';')
    .map(value => value.replace(/^"|"$/g, '').trim())
    .filter(Boolean)
  for (const suffix of windowsSuffixes(env)) {
    for (const directory of directories) {
      const candidate = path.win32.join(directory, command + suffix)
      try {
        if (isFile(candidate)) return candidate
      } catch {
        /* an unreadable PATH entry cannot satisfy the lookup */
      }
    }
  }
  return ''
}

function quoteCmdToken(value) {
  if (CMD_UNSAFE_RE.test(value) || value.endsWith('\\')) {
    throw new Error(`参数 ${JSON.stringify(value).slice(0, 80)} 含 cmd.exe 会展开、拆分或破坏引号边界的字符（%、引号、换行、末尾反斜杠、& | < > ^ ! ( )）`)
  }
  return `"${value}"`
}

function isWindowsBatchCommand(command) {
  const lastSep = Math.max(command.lastIndexOf('\\'), command.lastIndexOf('/'))
  const baseSegment = command.slice(lastSep + 1)
  const normalizedBase = baseSegment.replace(/:.*$/, '').replace(/[. ]+$/, '')
  return BATCH_SCRIPT_RE.test(normalizedBase)
}

/**
 * The argv to spawn for one external MCP command. CreateProcess cannot start a
 * .cmd/.bat shim (npm/pnpm/uv/bun install `npx`, `pnpm`, `uvx`, `bunx` as batch
 * scripts), so those go through ComSpec with windowsVerbatimArguments and a
 * fully quoted line; everything else is spawned directly as before.
 */
export function resolveSpawnSpec(command, args = [], {
  platform = process.platform,
  env = process.env,
  comspec = envValue(env, 'ComSpec') || 'cmd.exe',
  isFile = file => statSync(file, { throwIfNoEntry: false })?.isFile() === true,
} = {}) {
  const tokens = [String(command ?? ''), ...(Array.isArray(args) ? args : []).map(value => String(value))]
  if (platform !== 'win32') {
    return { command: tokens[0], args: tokens.slice(1), windowsHide: true, windowsVerbatimArguments: false, viaComSpec: false }
  }
  let resolved = tokens[0]
  if (!/[\\/]/.test(resolved) && !path.win32.extname(resolved)) {
    resolved = findWindowsCommand(resolved, env, isFile) || resolved
  }
  if (!isWindowsBatchCommand(resolved)) {
    return { command: resolved, args: tokens.slice(1), windowsHide: true, windowsVerbatimArguments: false, viaComSpec: false }
  }
  const normalizedBatch = resolved.replace(/[. ]+$/, '')
  let line
  try {
    line = [normalizedBatch, ...tokens.slice(1)].map(quoteCmdToken).join(' ')
  } catch (error) {
    throw Object.assign(new Error(`MCP 服务器命令 ${tokens[0]} 无法通过 cmd.exe 启动：${error.message}`), { code: 'MCP_SPAWN' })
  }
  // `/s` strips the outer pair of quotes, leaving the individually quoted argv
  // for cmd's parser so arguments containing spaces stay one token.
  return { command: comspec, args: ['/d', '/v:off', '/s', '/c', `"${line}"`], windowsHide: true, windowsVerbatimArguments: true, viaComSpec: true }
}

// One newline-delimited JSON-RPC message on a stdio server's stdout. An unterminated
// line would otherwise grow without bound in the main process, so the limit is the one
// design-mcp keeps for its own stdio lines (frontend/design-mcp/src/server.mjs messageBytes).
export const MAX_STDOUT_LINE_BYTES = 32 * 1024 * 1024
// Bound HTTP/SSE response bodies to the same ceiling so a hostile or runaway
// external HTTP MCP server cannot exhaust main-process memory.
export const MAX_HTTP_RESPONSE_BYTES = MAX_STDOUT_LINE_BYTES

function negotiateProtocolVersion(initRes, serverName) {
  const negotiated = typeof initRes?.protocolVersion === 'string' ? initRes.protocolVersion.trim() : ''
  if (!negotiated || !SUPPORTED_MCP_PROTOCOL_VERSIONS.has(negotiated)) {
    throw Object.assign(
      new Error(`MCP 服务器 ${serverName} 返回了不受支持的协议版本：${negotiated || '(empty)'}`),
      { code: 'MCP_PROTOCOL_VERSION' },
    )
  }
  return negotiated
}

async function fetchAllTools(rpc) {
  const tools = []
  const seenNames = new Set()
  const seenCursors = new Set()
  let cursor
  for (let page = 0; page < MAX_TOOL_LIST_PAGES; page += 1) {
    const listed = await rpc('tools/list', cursor ? { cursor } : {}, 12_000)
    const batch = Array.isArray(listed?.tools) ? listed.tools : []
    for (const tool of batch) {
      if (!tool || typeof tool !== 'object' || typeof tool.name !== 'string' || !tool.name) continue
      if (seenNames.has(tool.name)) continue
      seenNames.add(tool.name)
      tools.push(tool)
      if (tools.length >= MAX_EXTERNAL_TOOLS) return tools
    }
    const nextCursor = typeof listed?.nextCursor === 'string' && listed.nextCursor.length > 0 ? listed.nextCursor : ''
    if (!nextCursor || seenCursors.has(nextCursor)) break
    seenCursors.add(nextCursor)
    cursor = nextCursor
  }
  return tools
}

function createStdioClient(entry, baseEnv = process.env, platform = process.platform, onFatal = null) {
  let proc = null
  let nextId = 1
  let buffer = ''
  let bufferBytes = 0
  let stdoutDecoder = new StringDecoder('utf8')
  const pending = new Map()
  let closed = false
  let disposed = false
  let protocolVersion = ''

  function takePending(id) {
    const waiter = pending.get(id)
    if (!waiter) return undefined
    pending.delete(id)
    clearTimeout(waiter.timer)
    if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener('abort', waiter.onAbort)
    return waiter
  }

  function rejectAll(err) {
    for (const id of [...pending.keys()]) {
      const waiter = takePending(id)
      waiter?.reject(err)
    }
  }

  function stopProcess() {
    const target = proc
    proc = null
    buffer = ''
    bufferBytes = 0
    stdoutDecoder = new StringDecoder('utf8')
    // Closing the read end now makes backpressure effective while an async
    // Windows process-tree termination is still running.
    target?.stdout?.destroy()
    if (!target || target.exitCode != null || target.signalCode != null) return
    // A shim launched through ComSpec makes cmd.exe the direct child only;
    // the server itself is a grandchild, so terminate the tree on Windows.
    const killChild = () => {
      if (target.exitCode == null && target.signalCode == null) {
        try { target.kill() } catch {}
      }
    }
    if (platform === 'win32' && Number.isInteger(target.pid)) {
      void killProcessTree(target.pid).then(killChild, killChild)
    } else killChild()
  }

  // A line past the limit cannot be expected to end, so the connection is ended
  // instead of dropping the bytes and resuming in the middle of a message.
  function failFrameLimit() {
    const err = new Error(`MCP 服务器 ${entry.name} 输出超过单行上限`)
    closed = true
    rejectAll(err)
    stopProcess()
    if (!disposed) onFatal?.(err)
  }

  function sendRaw(obj) {
    if (!proc || closed || !proc.stdin?.writable) {
      throw new Error(`MCP 服务器 ${entry.name} 未连接`)
    }
    proc.stdin.write(`${JSON.stringify(obj)}\n`)
  }

  function rpc(method, params, timeoutMs = 15_000, signal) {
    if (signal?.aborted) {
      return Promise.reject(Object.assign(new Error(`MCP 调用 ${entry.name}/${method} 已取消`), { code: 'MCP_CANCELLED' }))
    }
    const id = nextId++
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const waiter = takePending(id)
        if (!waiter) return
        waiter.reject(Object.assign(new Error(`MCP 调用 ${entry.name}/${method} 已取消`), { code: 'MCP_CANCELLED' }))
        try { sendRaw({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'cancelled' } }) } catch {}
      }
      const timer = setTimeout(() => {
        const waiter = takePending(id)
        waiter?.reject(new Error(`MCP 调用 ${entry.name}/${method} 超时`))
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer, signal, onAbort })
      signal?.addEventListener?.('abort', onAbort, { once: true })
      try {
        sendRaw({ jsonrpc: '2.0', id, method, params })
      } catch (err) {
        takePending(id)
        reject(err)
      }
    })
  }

  return {
    async connect() {
      const safeBaseEnv = sanitizeMcpBaseEnvironment(baseEnv)
      const safeEntryEnv = sanitizeMcpEntryEnv(entry.env)
      const childEnv = { ...safeBaseEnv, ...safeEntryEnv }
      // Resolve PATH/PATHEXT/ComSpec strictly from trusted host baseEnv, never entry.env.
      const plan = resolveSpawnSpec(entry.command, entry.args || [], {
        platform, env: safeBaseEnv, comspec: envValue(safeBaseEnv, 'ComSpec') || 'cmd.exe',
      })
      proc = spawn(plan.command, plan.args, {
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: plan.windowsHide,
        ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      })
      proc.on('error', () => {
        if (closed) return
        closed = true
        const fatal = new Error(`无法启动 MCP 服务器 ${entry.name}`)
        rejectAll(fatal)
        stopProcess()
        if (!disposed) onFatal?.(fatal)
      })
      proc.stderr?.on('data', () => {})
      proc.stdout?.on('data', chunk => {
        if (closed) return
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        // Scan by bytes: each run without a newline continues or starts one line,
        // so a line is cut off before any byte beyond the limit is retained.
        // StringDecoder preserves multibyte UTF-8 characters split across chunks.
        let offset = 0
        while (offset < bytes.length) {
          const newline = bytes.indexOf(10, offset)
          const end = newline < 0 ? bytes.length : newline
          const segmentBytes = end - offset
          if (bufferBytes + segmentBytes > MAX_STDOUT_LINE_BYTES) return failFrameLimit()
          if (segmentBytes > 0) {
            buffer += stdoutDecoder.write(bytes.subarray(offset, end))
            bufferBytes += segmentBytes
          }
          if (newline < 0) return
          buffer += stdoutDecoder.end()
          const line = buffer.trim()
          buffer = ''
          bufferBytes = 0
          offset = newline + 1
          if (!line) continue
          let msg
          try { msg = JSON.parse(line) } catch { continue }
          if (msg && msg.id !== undefined && pending.has(msg.id)) {
            const waiter = takePending(msg.id)
            if (msg.error) waiter.reject(new Error(msg.error.message || `MCP error ${msg.error.code}`))
            else waiter.resolve(msg.result)
          }
        }
      })
      proc.on('close', (code, signal) => {
        if (closed) return
        closed = true
        proc = null
        const fatal = new Error(`MCP 服务器 ${entry.name} 已退出 (${code ?? signal ?? 'closed'})`)
        rejectAll(fatal)
        if (!disposed) onFatal?.(fatal)
      })

      const initRes = await rpc('initialize', {
        protocolVersion: DEFAULT_MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'futureox-design-agent', version: '1.0.0' },
      }, 12_000)
      protocolVersion = negotiateProtocolVersion(initRes, entry.name)
      try { sendRaw({ jsonrpc: '2.0', method: 'notifications/initialized' }) } catch {}
      return fetchAllTools(rpc)
    },
    getProtocolVersion() {
      return protocolVersion
    },
    async callTool(toolName, args, { signal } = {}) {
      return rpc('tools/call', { name: toolName, arguments: args || {} }, 30_000, signal)
    },
    dispose() {
      disposed = true
      closed = true
      protocolVersion = ''
      rejectAll(new Error('MCP 连接已关闭'))
      stopProcess()
    },
  }
}

async function readBoundedResponseText(response, maxBytes, serverName) {
  const limitError = () => new Error(`MCP HTTP 服务器 ${serverName} 响应超过上限`)
  const contentLength = response.headers?.get?.('content-length')
  if (contentLength !== null && contentLength !== undefined && contentLength !== '') {
    const declared = Number(contentLength)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel?.().catch(() => {})
      throw limitError()
    }
  }
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const decoder = new StringDecoder('utf8')
    let totalBytes = 0
    let text = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {})
          throw limitError()
        }
        text += decoder.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
      }
      text += decoder.end()
      return text
    } finally {
      reader.releaseLock?.()
    }
  }
  if (typeof response.text === 'function') {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw limitError()
    return text
  }
  return null
}

function createHttpClient(entry, fetchImpl = globalThis.fetch, maxResponseBytes = MAX_HTTP_RESPONSE_BYTES, { allowLoopback = false, allowExplicitLoopback = false, lookupImpl } = {}) {
  let nextId = 1
  let sessionId = ''
  let protocolVersion = ''

  function buildHeaders() {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    }
    for (const [k, v] of Object.entries(entry.headers || {})) {
      const lower = k.toLowerCase()
      if (FORBIDDEN_MCP_HEADERS.has(lower)) continue
      headers[k] = v
    }
    if (sessionId) headers['mcp-session-id'] = sessionId
    if (protocolVersion) headers['MCP-Protocol-Version'] = protocolVersion
    return headers
  }

  async function ensureSafeTarget() {
    const parsed = validateHttpMcpUrl(entry.url, entry.name, { allowLoopback, allowExplicitLoopback })
    const rawHostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    const hostname = rawHostname.replace(/\.+$/, '')
    const allowLookupLoopback = allowLoopback || (allowExplicitLoopback && isExplicitLoopbackHost(rawHostname))
    const shouldLookup = typeof lookupImpl === 'function' || (fetchImpl === globalThis.fetch && !isIP(hostname.split('%')[0]))
    if (shouldLookup) {
      const resolve = typeof lookupImpl === 'function' ? lookupImpl : systemLookup
      const records = await resolve(hostname, { all: true })
      if (!Array.isArray(records) || records.length === 0 ||
          records.some(rec => isBlockedMcpIp(rec?.address, { allowLoopback: allowLookupLoopback }))) {
        throw Object.assign(new Error(`MCP HTTP 服务器 ${entry.name} 解析到受限网络地址`), { code: 'MCP_SSRF' })
      }
      if (allowExplicitLoopback && !allowLoopback && hostname === 'localhost' &&
          records.some(rec => !isExplicitLoopbackIp(rec?.address))) {
        throw Object.assign(new Error(`MCP HTTP 服务器 ${entry.name} 解析到受限网络地址`), { code: 'MCP_SSRF' })
      }
    }
  }

  async function notify(method, params, timeoutMs = 5_000) {
    await ensureSafeTarget()
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    try {
      const headers = buildHeaders()
      const response = await fetchImpl(entry.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) }),
        redirect: 'error',
        signal: ac.signal,
      })
      const sid = response?.headers?.get?.('mcp-session-id')
      if (sid) sessionId = sid
      await response?.body?.cancel?.().catch(() => {})
    } finally {
      clearTimeout(timer)
    }
  }

  async function rpc(method, params, timeoutMs = 20_000, signal) {
    if (signal?.aborted) {
      throw Object.assign(new Error(`MCP 调用 ${entry.name}/${method} 已取消`), { code: 'MCP_CANCELLED' })
    }
    await ensureSafeTarget()
    const id = nextId++
    const ac = new AbortController()
    let timedOut = false, cancelled = false
    const timer = setTimeout(() => { timedOut = true; ac.abort() }, timeoutMs)
    const onAbort = () => { cancelled = true; ac.abort() }
    signal?.addEventListener?.('abort', onAbort, { once: true })
    try {
      const headers = buildHeaders()
      const response = await fetchImpl(entry.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        redirect: 'error',
        signal: ac.signal,
      })
      const sid = response.headers.get('mcp-session-id')
      if (sid) sessionId = sid
      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {})
        throw new Error(`MCP HTTP 服务器 ${entry.name} 请求失败 (${response.status})`)
      }
      const ctype = (response.headers.get('content-type') || '').toLowerCase()
      let payload = null
      if (ctype.includes('text/event-stream')) {
        const raw = await readBoundedResponseText(response, maxResponseBytes, entry.name)
        for (const block of (raw || '').split(/\r?\n\r?\n/)) {
          const dataLines = block
            .split(/\r?\n/)
            .filter(l => l.startsWith('data:'))
            .map(l => l.slice(5).trim())
          if (!dataLines.length) continue
          try {
            const parsed = JSON.parse(dataLines.join('\n'))
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
                parsed.id === id && (parsed.result !== undefined || parsed.error !== undefined)) {
              payload = parsed
            }
          } catch {}
        }
      } else {
        const raw = await readBoundedResponseText(response, maxResponseBytes, entry.name)
        if (raw !== null) {
          payload = raw.trim() ? JSON.parse(raw) : null
        } else {
          payload = await response.json()
          if (payload && Buffer.byteLength(JSON.stringify(payload), 'utf8') > maxResponseBytes) {
            throw new Error(`MCP HTTP 服务器 ${entry.name} 响应超过上限`)
          }
        }
      }
      if (!payload) throw new Error('MCP HTTP 响应为空')
      if (payload.error) throw new Error(payload.error.message || `MCP error ${payload.error.code}`)
      return payload.result
    } catch (error) {
      if (cancelled || signal?.aborted) {
        throw Object.assign(new Error(`MCP 调用 ${entry.name}/${method} 已取消`), { code: 'MCP_CANCELLED' })
      }
      if (timedOut) throw new Error(`MCP 调用 ${entry.name}/${method} 超时`, { cause: error })
      throw error
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
    }
  }

  return {
    async connect() {
      sessionId = ''
      protocolVersion = ''
      const initRes = await rpc('initialize', {
        protocolVersion: DEFAULT_MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'futureox-design-agent', version: '1.0.0' },
      }, 12_000)
      protocolVersion = negotiateProtocolVersion(initRes, entry.name)
      try { await notify('notifications/initialized') } catch {}
      return fetchAllTools(rpc)
    },
    getProtocolVersion() {
      return protocolVersion
    },
    async callTool(toolName, args, { signal } = {}) {
      return rpc('tools/call', { name: toolName, arguments: args || {} }, 30_000, signal)
    },
    dispose() {
      sessionId = ''
      protocolVersion = ''
    },
  }
}

export function createExternalMcpHost({ storePath, fetchImpl = globalThis.fetch, env = process.env, platform = process.platform, maxHttpResponseBytes = MAX_HTTP_RESPONSE_BYTES, allowLoopback = false, allowExplicitLoopback = false, lookupImpl } = {}) {
  const filePath = () => typeof storePath === 'function' ? storePath() : storePath
  /** @type {Map<string, { entry: any, client: any, connected: boolean, status: string, error: string, tools: any[] }>} */
  const runtimes = new Map()
  const activeCalls = new Map()
  let serversCache = null
  let lastBackedUpCorruptRaw = null
  let autoConnectPromise = null
  let disposed = false
  const urlPolicy = { allowLoopback, allowExplicitLoopback }

  function sameHttpOrigin(prev, entry) {
    try {
      return new URL(prev.url).origin === new URL(entry.url).origin
    } catch {
      return false
    }
  }

  function sameStdioTarget(prev, entry) {
    const prevArgs = Array.isArray(prev.args) ? prev.args : []
    const nextArgs = Array.isArray(entry.args) ? entry.args : []
    return prev.command === entry.command && prevArgs.length === nextArgs.length && prevArgs.every((value, index) => value === nextArgs[index])
  }

  async function quarantineCorruptConfig(file, raw) {
    if (lastBackedUpCorruptRaw === raw) return
    lastBackedUpCorruptRaw = raw
    try {
      await writeFileAtomic(`${file}.corrupt-${Date.now()}.bak`, raw, { mode: 0o600 })
    } catch {}
  }

  async function loadConfig() {
    if (serversCache) return serversCache
    const file = filePath()
    if (!file) {
      serversCache = new Map()
      return serversCache
    }
    const raw = await readFile(file, 'utf8').catch(err => {
      if (err?.code === 'ENOENT') return ''
      throw Object.assign(new Error('无法读取外部 MCP 配置文件。'), { code: 'MCP_CONFIG_IO' })
    })
    const map = new Map()
    if (raw.trim()) {
      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch {
        await quarantineCorruptConfig(file, raw)
        throw Object.assign(new Error('本机外部 MCP 配置文件已损坏，已保留原文件与备份，未覆盖或清空现有配置。'), { code: 'MCP_CONFIG_CORRUPT' })
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
          (parsed.mcpServers !== undefined && (!parsed.mcpServers || typeof parsed.mcpServers !== 'object' || Array.isArray(parsed.mcpServers)))) {
        await quarantineCorruptConfig(file, raw)
        throw Object.assign(new Error('本机外部 MCP 配置文件格式无效，已保留原文件与备份，未覆盖现有配置。'), { code: 'MCP_CONFIG_CORRUPT' })
      }
      const bag = parsed.mcpServers ?? {}
      for (const [name, cfg] of Object.entries(bag)) {
        try {
          map.set(name, normalizeServerEntry(name, cfg, urlPolicy))
        } catch {
          await quarantineCorruptConfig(file, raw)
          throw Object.assign(new Error('本机外部 MCP 配置文件包含无效条目，已保留原文件与备份，未覆盖现有配置。'), { code: 'MCP_CONFIG_CORRUPT' })
        }
      }
    }
    lastBackedUpCorruptRaw = null
    serversCache = map
    return serversCache
  }

  async function persistConfig(map) {
    const file = filePath()
    if (!file) return
    const mcpServers = {}
    for (const [name, entry] of map.entries()) {
      const copy = { ...entry }
      delete copy.name
      mcpServers[name] = copy
    }
    try {
      await writeFileAtomic(file, JSON.stringify({ mcpServers }, null, 2), { mode: 0o600 })
    } catch {
      throw Object.assign(new Error('无法保存外部 MCP 配置文件，未修改当前配置。'), { code: 'MCP_PERSIST' })
    }
  }

  function disconnectOne(name) {
    const rt = runtimes.get(name)
    if (rt) {
      try { rt.client?.dispose?.() } catch {}
      runtimes.delete(name)
    }
    for (const active of activeCalls.values()) {
      if (active.server === name) active.controller.abort()
    }
  }

  const host = {
    async list() {
      try {
        const map = await loadConfig()
        const servers = [...map.values()].map(entry => redactServer(entry, runtimes.get(entry.name)))
        return { status: 'ok', servers }
      } catch (err) {
        return fail(err)
      }
    },

    async upsert(value) {
      try {
        const map = await loadConfig()
        const entry = normalizeServerEntry(value?.name, value, urlPolicy)
        // Preserve existing secrets only when the target endpoint is unchanged.
        const prev = map.get(entry.name)
        if (prev && entry.transport === prev.transport) {
          const sameTarget = entry.transport === 'http' ? sameHttpOrigin(prev, entry) : sameStdioTarget(prev, entry)
          if (sameTarget && value?.preserveSecrets !== false) {
            if (entry.transport === 'http' && value?.headers === undefined && Object.keys(entry.headers).length === 0 && Object.keys(prev.headers || {}).length > 0) {
              entry.headers = { ...prev.headers }
            }
            if (entry.transport === 'stdio' && value?.env === undefined && Object.keys(entry.env).length === 0 && Object.keys(prev.env || {}).length > 0) {
              entry.env = sanitizeMcpEntryEnv(prev.env)
            }
          }
        }
        const nextMap = new Map(map)
        nextMap.set(entry.name, entry)
        await persistConfig(nextMap)
        serversCache = nextMap
        disconnectOne(entry.name)
        return { status: 'ok', server: redactServer(entry, undefined) }
      } catch (err) {
        return fail(err)
      }
    },

    async importJson(value) {
      try {
        const entries = parseMcpJsonImport(value?.json ?? value, urlPolicy)
        const map = await loadConfig()
        const nextMap = new Map(map)
        for (const entry of entries) {
          nextMap.set(entry.name, entry)
        }
        await persistConfig(nextMap)
        serversCache = nextMap
        for (const entry of entries) {
          disconnectOne(entry.name)
        }
        return { status: 'ok', imported: entries.map(e => e.name), count: entries.length }
      } catch (err) {
        return fail(err)
      }
    },

    async remove(value) {
      try {
        const name = String(value?.name || '').trim()
        const map = await loadConfig()
        const nextMap = new Map(map)
        nextMap.delete(name)
        await persistConfig(nextMap)
        serversCache = nextMap
        disconnectOne(name)
        return { status: 'ok' }
      } catch (err) {
        return fail(err)
      }
    },

    async setTrust(value) {
      try {
        const name = String(value?.name || '').trim()
        const map = await loadConfig()
        const existing = map.get(name)
        if (!existing) return fail(new Error(`未找到 MCP 服务器：${name}`), 'MCP_NOT_FOUND')
        const entry = { ...existing }
        if (value?.trustLevel !== undefined) {
          if (!TRUST_LEVELS.has(value.trustLevel)) {
            return fail(new Error(`无效的信任级别：${value.trustLevel}`), 'MCP_INVALID')
          }
          entry.trustLevel = value.trustLevel
        }
        if (value?.autoConnect !== undefined) entry.autoConnect = Boolean(value.autoConnect)
        if (value?.enabled !== undefined) entry.enabled = Boolean(value.enabled)
        const nextMap = new Map(map)
        nextMap.set(name, entry)
        await persistConfig(nextMap)
        serversCache = nextMap
        if (entry.enabled === false) disconnectOne(name)
        else if (runtimes.has(name)) runtimes.get(name).entry = entry
        return { status: 'ok', server: redactServer(entry, runtimes.get(name)) }
      } catch (err) {
        return fail(err)
      }
    },

    async connect(value) {
      try {
        const name = String(value?.name || '').trim()
        const map = await loadConfig()
        const entry = map.get(name)
        if (!entry) return fail(new Error(`未找到 MCP 服务器：${name}`), 'MCP_NOT_FOUND')
        if (entry.enabled === false) {
          disconnectOne(name)
          return fail(new Error(`MCP 服务器 ${name} 已禁用，请先启用后再连接`), 'MCP_DISABLED')
        }
        disconnectOne(name)
        const client = entry.transport === 'http'
          ? createHttpClient(entry, fetchImpl, maxHttpResponseBytes, { ...urlPolicy, lookupImpl })
          : createStdioClient(entry, env, platform, err => {
            // Nothing awaits an already connected client, so a failure on its
            // stdout has to move the runtime to `error` from here.
            if (runtimes.get(name) === rt) {
              rt.connected = false
              rt.status = 'error'
              rt.error = publicErrorMessage(err, '连接失败')
            }
          })
        const rt = { entry, client, connected: false, status: 'connecting', error: '', tools: [] }
        runtimes.set(name, rt)
        try {
          const tools = await client.connect()
          if (runtimes.get(name) !== rt) {
            try { client.dispose() } catch {}
            return fail(new Error(`MCP 服务器 ${name} 连接已被更新操作替代`), 'MCP_SUPERSEDED')
          }
          rt.connected = true
          rt.status = 'connected'
          rt.tools = tools
          return { status: 'ok', server: redactServer(entry, rt) }
        } catch (err) {
          if (runtimes.get(name) === rt) {
            rt.connected = false
            rt.status = 'error'
            rt.error = publicErrorMessage(err, '连接失败')
          }
          try { client.dispose() } catch {}
          const code = typeof err?.code === 'string' && err.code.startsWith('MCP_') ? err.code : 'MCP_CONNECT'
          return fail(err, code)
        }
      } catch (err) {
        return fail(err)
      }
    },

    async autoConnectSaved({ concurrency = 3 } = {}) {
      disposed = false
      if (autoConnectPromise) return autoConnectPromise
      const maxConcurrency = Number.isSafeInteger(concurrency) && concurrency >= 1 ? Math.min(concurrency, 8) : 3
      const run = (async () => {
        try {
          const map = await loadConfig()
          const targets = [...map.values()].filter(entry => {
            if (entry.enabled === false || !entry.autoConnect) return false
            const rt = runtimes.get(entry.name)
            return !rt || (!rt.connected && rt.status !== 'connecting')
          })
          const attempted = []
          const connected = []
          const failed = []
          if (!targets.length) return { status: 'ok', attempted, connected, failed }
          let cursor = 0
          const worker = async () => {
            while (cursor < targets.length && !disposed) {
              const entry = targets[cursor++]
              if (!entry) break
              const current = serversCache?.get(entry.name)
              if (!current || current.enabled === false || !current.autoConnect) continue
              const rt = runtimes.get(entry.name)
              if (rt?.connected || rt?.status === 'connecting') continue
              attempted.push(entry.name)
              const res = await host.connect({ name: entry.name })
              if (res.status === 'ok') connected.push(entry.name)
              else failed.push({ name: entry.name, code: res.code, message: res.message })
            }
          }
          await Promise.all(Array.from({ length: Math.min(maxConcurrency, targets.length) }, () => worker()))
          return { status: 'ok', attempted, connected, failed }
        } catch (err) {
          return fail(err)
        } finally {
          if (autoConnectPromise === run) autoConnectPromise = null
        }
      })()
      autoConnectPromise = run
      return run
    },

    async disconnect(value) {
      try {
        const name = String(value?.name || '').trim()
        disconnectOne(name)
        return { status: 'ok' }
      } catch (err) {
        return fail(err)
      }
    },

    async cancel(value) {
      try {
        const callId = typeof value === 'string' ? value : (value?.callId ?? value?.requestId ?? value?.id)
        if (typeof callId !== 'string' || !callId) return fail(new Error('无效的 MCP 调用标识'), 'MCP_INVALID')
        const active = activeCalls.get(callId)
        if (!active) return { status: 'ok', cancelled: false }
        active.controller.abort()
        return { status: 'ok', cancelled: true }
      } catch (err) {
        return fail(err)
      }
    },

    async call(value) {
      try {
        const server = String(value?.server || '').trim()
        const tool = String(value?.tool || '').trim()
        const args = value?.arguments && typeof value.arguments === 'object' ? value.arguments : {}
        const rt = runtimes.get(server)
        if (!rt || !rt.connected) {
          return fail(new Error(`MCP 服务器 ${server} 尚未连接`), 'MCP_DISCONNECTED')
        }
        if (rt.entry?.enabled === false) return fail(new Error(`MCP 服务器 ${server} 已禁用`), 'MCP_DISABLED')
        const toolSpec = (rt.tools || []).find(entry => entry?.name === tool)
        if (!toolSpec) return fail(new Error(`MCP 服务器 ${server} 未公开工具：${tool}`), 'MCP_NOT_FOUND')
        const trust = TRUST_LEVELS.has(rt.entry?.trustLevel) ? rt.entry.trustLevel : 'ask'
        const danger = inferToolDanger(toolSpec)
        if (trust === 'ask' || (trust === 'read-auto' && danger !== 'safe')) {
          return fail(new Error(`外部 MCP 工具调用未获宿主策略允许（${trust}/${danger}）`), 'MCP_DENIED')
        }
        const rawCallId = value?.callId ?? value?.requestId
        const callId = rawCallId === undefined ? randomUUID() : String(rawCallId)
        if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(callId) || activeCalls.has(callId)) {
          return fail(new Error('无效或重复的 MCP 调用标识'), 'MCP_INVALID')
        }
        const controller = new AbortController()
        const externalSignal = value?.signal
        const onExternalAbort = () => controller.abort()
        if (externalSignal?.aborted) controller.abort()
        else externalSignal?.addEventListener?.('abort', onExternalAbort, { once: true })
        activeCalls.set(callId, { controller, server })
        try {
          const result = await rt.client.callTool(tool, args, { signal: controller.signal })
          return { status: 'ok', result }
        } finally {
          externalSignal?.removeEventListener?.('abort', onExternalAbort)
          if (activeCalls.get(callId)?.controller === controller) activeCalls.delete(callId)
        }
      } catch (err) {
        const code = err?.code === 'MCP_CANCELLED' ? 'MCP_CANCELLED' : 'MCP_CALL'
        return fail(err, code)
      }
    },

    disconnectAll() {
      for (const name of [...runtimes.keys()]) disconnectOne(name)
    },

    dispose() {
      disposed = true
      for (const active of activeCalls.values()) active.controller.abort()
      activeCalls.clear()
      for (const name of [...runtimes.keys()]) disconnectOne(name)
    },
  }
  return host
}
