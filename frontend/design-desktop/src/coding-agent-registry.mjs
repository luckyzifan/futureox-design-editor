/**
 * Declarative, pure-data Coding-Agent CLI registry for connecting local AI
 * coding assistants (Claude Code, Codex, Cursor, Gemini, OpenCode, Aider,
 * Qwen, DeepSeek) to Futureox's local `design-mcp` server.
 *
 * Adapted from the single-table declarative registry pattern:
 * - Adding a new coding agent requires one frozen data record, not scattered
 *   if/else switch blocks across detection, probing, and MCP config export.
 * - Host-owned fail-closed policy: rejects duplicate IDs, shell metacharacters,
 *   wildcards, or widened permission scopes; defaults to narrow `'read'` scope.
 * - Probing always verifies an actual version exit 0 (never trusts PATH shims).
 */

import { execFile as nodeExecFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(nodeExecFile)

const AGENT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/
const SAFE_BIN_RE = /^[a-zA-Z0-9._/@:-]+$/
const SHELL_META_RE = /[;&|`$<>\\!\r\n\0*?[\]{}]/
const ALLOWED_SCOPES = Object.freeze(['read', 'write'])
const ALLOWED_STREAM_FORMATS = Object.freeze(['stream-json', 'ndjson', 'text'])
const ALLOWED_MCP_FORMATS = Object.freeze(['cli-flag', 'json-config', 'toml-config'])

export const DEFAULT_PROBE_TIMEOUT_MS = 2500

export const CODING_AGENT_DEFS = Object.freeze([
  Object.freeze({
    id: 'claude',
    name: 'Claude Code',
    bin: 'claude',
    fallbackBins: Object.freeze([]),
    versionArgs: Object.freeze(['--version']),
    streamFormat: 'stream-json',
    mcpConfigFormat: 'cli-flag',
    mcpServerKey: 'futureox-design',
  }),
  Object.freeze({
    id: 'codex',
    name: 'OpenAI Codex CLI',
    bin: 'codex',
    fallbackBins: Object.freeze([]),
    versionArgs: Object.freeze(['--version']),
    streamFormat: 'ndjson',
    mcpConfigFormat: 'toml-config',
    mcpServerKey: 'futureox-design',
  }),
  Object.freeze({
    id: 'cursor-agent',
    name: 'Cursor Agent',
    bin: 'cursor-agent',
    fallbackBins: Object.freeze(['agent']),
    versionArgs: Object.freeze(['--version']),
    streamFormat: 'stream-json',
    mcpConfigFormat: 'json-config',
    mcpServerKey: 'futureox-design',
  }),
  Object.freeze({
    id: 'gemini',
    name: 'Gemini CLI',
    bin: 'gemini',
    fallbackBins: Object.freeze([]),
    versionArgs: Object.freeze(['--version']),
    streamFormat: 'stream-json',
    mcpConfigFormat: 'json-config',
    mcpServerKey: 'futureox-design',
  }),
  Object.freeze({
    id: 'opencode',
    name: 'OpenCode',
    bin: 'opencode',
    fallbackBins: Object.freeze([]),
    versionArgs: Object.freeze(['--version']),
    streamFormat: 'ndjson',
    mcpConfigFormat: 'json-config',
    mcpServerKey: 'futureox-design',
  }),
  Object.freeze({
    id: 'aider',
    name: 'Aider',
    bin: 'aider',
    fallbackBins: Object.freeze([]),
    versionArgs: Object.freeze(['--version']),
    streamFormat: 'text',
    mcpConfigFormat: 'json-config',
    mcpServerKey: 'futureox-design',
  }),
  Object.freeze({
    id: 'qwen',
    name: 'Qwen Code',
    bin: 'qwen',
    fallbackBins: Object.freeze([]),
    versionArgs: Object.freeze(['--version']),
    streamFormat: 'stream-json',
    mcpConfigFormat: 'json-config',
    mcpServerKey: 'futureox-design',
  }),
  Object.freeze({
    id: 'deepseek',
    name: 'DeepSeek CLI',
    bin: 'deepseek',
    fallbackBins: Object.freeze([]),
    versionArgs: Object.freeze(['--version']),
    streamFormat: 'text',
    mcpConfigFormat: 'json-config',
    mcpServerKey: 'futureox-design',
  }),
])

/**
 * Validate declarative agent definitions fail-closed: unique IDs, safe binary
 * names, and valid transport/MCP formats.
 */
export function validateCodingAgentDefs(defs = CODING_AGENT_DEFS) {
  if (!Array.isArray(defs) || defs.length === 0) {
    throw new Error('Coding agent registry must be a non-empty array')
  }
  const seenIds = new Set()
  for (const def of defs) {
    if (!def || typeof def !== 'object') {
      throw new Error('Coding agent definition must be an object')
    }
    if (typeof def.id !== 'string' || !AGENT_ID_RE.test(def.id)) {
      throw new Error(`Invalid coding agent id: ${String(def.id)}`)
    }
    if (seenIds.has(def.id)) {
      throw new Error(`Duplicate coding agent id: ${def.id}`)
    }
    seenIds.add(def.id)

    if (typeof def.bin !== 'string' || !SAFE_BIN_RE.test(def.bin) || SHELL_META_RE.test(def.bin)) {
      throw new Error(`Unsafe coding agent binary for ${def.id}: ${String(def.bin)}`)
    }
    if (!Array.isArray(def.fallbackBins) || def.fallbackBins.some(b => typeof b !== 'string' || !SAFE_BIN_RE.test(b) || SHELL_META_RE.test(b))) {
      throw new Error(`Unsafe fallback binary list for ${def.id}`)
    }
    if (!Array.isArray(def.versionArgs) || def.versionArgs.length === 0 || def.versionArgs.some(a => typeof a !== 'string' || SHELL_META_RE.test(a))) {
      throw new Error(`Invalid versionArgs for ${def.id}`)
    }
    if (!ALLOWED_STREAM_FORMATS.includes(def.streamFormat)) {
      throw new Error(`Unsupported streamFormat for ${def.id}: ${String(def.streamFormat)}`)
    }
    if (!ALLOWED_MCP_FORMATS.includes(def.mcpConfigFormat)) {
      throw new Error(`Unsupported mcpConfigFormat for ${def.id}: ${String(def.mcpConfigFormat)}`)
    }
  }
  return defs
}

// Enforce boot-time invariant on the built-in registry.
validateCodingAgentDefs(CODING_AGENT_DEFS)

export function getCodingAgentDef(id, defs = CODING_AGENT_DEFS) {
  return defs.find(d => d.id === id) ?? null
}

function assertSafeToken(token, label) {
  if (typeof token !== 'string' || !token.trim() || token.length > 512 || SHELL_META_RE.test(token)) {
    throw new Error(`Unsafe or invalid ${label}`)
  }
  return token.trim()
}

/**
 * Build a fail-closed, host-owned MCP registration payload wiring a registered
 * coding agent to Futureox's local `design-mcp` server.
 *
 * Defaults strictly to narrow `scope: 'read'`; wildcards and shell
 * metacharacters are rejected immediately.
 */
export function buildDesignMcpClientConfig(agentId, options = {}) {
  const def = getCodingAgentDef(agentId)
  if (!def) {
    throw new Error(`Unknown coding agent id: ${String(agentId)}`)
  }
  const scope = options.scope ?? 'read'
  if (!ALLOWED_SCOPES.includes(scope)) {
    throw new Error(`Invalid MCP scope (must be "read" or "write"): ${String(scope)}`)
  }
  const mcpCommand = assertSafeToken(options.mcpCommand ?? 'futureox-design-mcp', 'mcpCommand')
  const rawArgs = options.mcpArgs ?? []
  if (!Array.isArray(rawArgs) || rawArgs.length > 16) {
    throw new Error('mcpArgs must be an array of at most 16 tokens')
  }
  const mcpArgs = rawArgs.map((arg, idx) => assertSafeToken(arg, `mcpArgs[${idx}]`))
  const fullArgs = [...mcpArgs, '--scope', scope]

  const serverEntry = Object.freeze({
    command: mcpCommand,
    args: Object.freeze(fullArgs),
  })

  if (def.mcpConfigFormat === 'cli-flag') {
    const inlineJson = JSON.stringify({
      mcpServers: {
        [def.mcpServerKey]: {
          command: serverEntry.command,
          args: [...serverEntry.args],
        },
      },
    })
    return {
      agentId: def.id,
      format: 'cli-flag',
      scope,
      serverKey: def.mcpServerKey,
      argv: ['--mcp-config', inlineJson],
      config: { mcpServers: { [def.mcpServerKey]: serverEntry } },
    }
  }

  if (def.mcpConfigFormat === 'toml-config') {
    const tomlArgs = fullArgs.map(a => JSON.stringify(a)).join(', ')
    const toml = [
      `[mcp_servers.${JSON.stringify(def.mcpServerKey)}]`,
      `command = ${JSON.stringify(mcpCommand)}`,
      `args = [${tomlArgs}]`,
    ].join('\n')
    return {
      agentId: def.id,
      format: 'toml-config',
      scope,
      serverKey: def.mcpServerKey,
      toml,
      config: { mcp_servers: { [def.mcpServerKey]: serverEntry } },
    }
  }

  return {
    agentId: def.id,
    format: 'json-config',
    scope,
    serverKey: def.mcpServerKey,
    config: { mcpServers: { [def.mcpServerKey]: serverEntry } },
  }
}

function parseVersionLine(stdout, stderr) {
  const combined = `${stdout || ''}\n${stderr || ''}`.trim()
  if (!combined) return ''
  const firstLine = combined.split(/\r?\n/).find(l => l.trim()) || ''
  return firstLine.trim().slice(0, 120)
}

/**
 * Concurrently probe registered coding-agent CLIs using an actual version
 * invocation (never trusting PATH shims alone). Injectable `execFile` enables
 * deterministic unit testing without spawning host binaries.
 */
export async function probeCodingAgents({
  execFile = execFileAsync,
  defs = CODING_AGENT_DEFS,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
} = {}) {
  validateCodingAgentDefs(defs)
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 15_000) {
    throw new RangeError(`Invalid probe timeoutMs: ${timeoutMs}`)
  }

  return Promise.all(
    defs.map(async (def) => {
      const candidates = [def.bin, ...def.fallbackBins]
      for (const candidate of candidates) {
        try {
          const res = await execFile(candidate, [...def.versionArgs], {
            timeout: timeoutMs,
            maxBuffer: 64 * 1024,
            windowsHide: true,
          })
          const version = parseVersionLine(res?.stdout, res?.stderr)
          if (version) {
            return {
              id: def.id,
              name: def.name,
              installed: true,
              bin: candidate,
              version,
              streamFormat: def.streamFormat,
              mcpConfigFormat: def.mcpConfigFormat,
            }
          }
        } catch {
          // Probe next fallback candidate.
        }
      }
      return {
        id: def.id,
        name: def.name,
        installed: false,
        bin: null,
        version: null,
        streamFormat: def.streamFormat,
        mcpConfigFormat: def.mcpConfigFormat,
      }
    }),
  )
}
