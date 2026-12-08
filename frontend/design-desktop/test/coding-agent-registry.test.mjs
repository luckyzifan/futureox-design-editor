import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CODING_AGENT_DEFS,
  buildDesignMcpClientConfig,
  probeCodingAgents,
  validateCodingAgentDefs,
} from '../src/coding-agent-registry.mjs'

test('coding-agent-registry enforces unique IDs and safe binary tokens fail-closed', () => {
  assert.ok(CODING_AGENT_DEFS.length >= 8)
  assert.doesNotThrow(() => validateCodingAgentDefs(CODING_AGENT_DEFS))

  assert.throws(
    () => validateCodingAgentDefs([CODING_AGENT_DEFS[0], CODING_AGENT_DEFS[0]]),
    /Duplicate coding agent id/,
  )
  assert.throws(
    () =>
      validateCodingAgentDefs([
        {
          id: 'bad-shell',
          name: 'Bad',
          bin: 'claude;rm -rf /',
          fallbackBins: [],
          versionArgs: ['--version'],
          streamFormat: 'text',
          mcpConfigFormat: 'json-config',
          mcpServerKey: 'futureox-design',
        },
      ]),
    /Unsafe coding agent binary/,
  )
})

test('buildDesignMcpClientConfig generates narrow read-default configs and rejects unsafe scopes/args', () => {
  const claude = buildDesignMcpClientConfig('claude', {
    mcpCommand: '/opt/futureox/design-mcp',
    mcpArgs: ['--stdio'],
  })
  assert.equal(claude.format, 'cli-flag')
  assert.equal(claude.scope, 'read')
  assert.equal(claude.argv[0], '--mcp-config')
  const parsedFlag = JSON.parse(claude.argv[1])
  assert.deepEqual(parsedFlag.mcpServers['futureox-design'], {
    command: '/opt/futureox/design-mcp',
    args: ['--stdio', '--scope', 'read'],
  })

  const codex = buildDesignMcpClientConfig('codex', {
    mcpCommand: 'futureox-design-mcp',
    scope: 'write',
  })
  assert.equal(codex.format, 'toml-config')
  assert.match(codex.toml, /\[mcp_servers\."futureox-design"\]/)
  assert.match(codex.toml, /"--scope", "write"/)

  const gemini = buildDesignMcpClientConfig('gemini')
  assert.equal(gemini.format, 'json-config')
  assert.equal(gemini.scope, 'read')

  // Fail-closed negative controls: wildcards, shell metacharacters, unknown agents.
  assert.throws(() => buildDesignMcpClientConfig('claude', { scope: '*' }), /Invalid MCP scope/)
  assert.throws(() => buildDesignMcpClientConfig('claude', { scope: 'admin' }), /Invalid MCP scope/)
  assert.throws(() => buildDesignMcpClientConfig('unknown-cli'), /Unknown coding agent id/)
  assert.throws(
    () => buildDesignMcpClientConfig('claude', { mcpCommand: 'node && whoami' }),
    /Unsafe or invalid mcpCommand/,
  )
  assert.throws(
    () => buildDesignMcpClientConfig('claude', { mcpArgs: ['--stdio', '$(evil)'] }),
    /Unsafe or invalid mcpArgs\[1\]/,
  )
})

test('probeCodingAgents verifies version output and falls back cleanly across candidate binaries', async () => {
  const calls = []
  const fakeExec = async (bin, args) => {
    calls.push([bin, args])
    if (bin === 'claude') return { stdout: 'claude 2.1.0\n', stderr: '' }
    if (bin === 'agent') return { stdout: 'cursor-agent 0.9.4\n', stderr: '' }
    if (bin === 'codex') return { stdout: '', stderr: '' } // Empty output must not count as installed
    throw new Error('ENOENT')
  }

  const results = await probeCodingAgents({ execFile: fakeExec, timeoutMs: 1000 })
  const byId = new Map(results.map(r => [r.id, r]))

  assert.equal(byId.get('claude').installed, true)
  assert.equal(byId.get('claude').bin, 'claude')
  assert.equal(byId.get('claude').version, 'claude 2.1.0')

  // cursor-agent fell back from 'cursor-agent' -> 'agent'.
  assert.equal(byId.get('cursor-agent').installed, true)
  assert.equal(byId.get('cursor-agent').bin, 'agent')
  assert.equal(byId.get('cursor-agent').version, 'cursor-agent 0.9.4')

  // codex shim returning empty stdout is rejected as not installed.
  assert.equal(byId.get('codex').installed, false)
  assert.equal(byId.get('gemini').installed, false)

  assert.ok(calls.some(([bin]) => bin === 'cursor-agent'))
  assert.ok(calls.some(([bin]) => bin === 'agent'))
  await assert.rejects(() => probeCodingAgents({ execFile: fakeExec, timeoutMs: 10 }), RangeError)
})
