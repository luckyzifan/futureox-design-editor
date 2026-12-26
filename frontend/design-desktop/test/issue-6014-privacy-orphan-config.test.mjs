import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { agentScript, spawnScript } from './fixtures/agent-process.mjs'
import { createDesignAgentHost } from '../src/design-agent-host.mjs'
import { createDesignKnowledgeHost } from '../src/knowledge-host.mjs'
import { createDesignMemoryHost } from '../src/memory-host.mjs'
import { createDesignSkillsHost } from '../src/skills-host.mjs'

async function freePort() {
  const probe = createNetServer()
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  return port
}

const AUTH_STUB_BODY = `
import http from 'node:http'
const bind = process.argv.find((arg, i, all) => all[i - 1] === '--bind')
const port = Number(String(bind).split(':').pop())
let token = ''
let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  if (token) return
  buf += chunk
  const nl = buf.indexOf('\\n')
  if (nl >= 0) {
    token = buf.slice(0, nl).trim()
    server.listen(port, '127.0.0.1')
  }
})
process.stdin.on('end', () => process.exit(0))
const server = http.createServer((req, res) => {
  if (!token || req.headers.authorization !== 'Bearer ' + token) {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'unauthorized' }))
    return
  }
  const chunks = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, service: 'futureox-design-agent', pid: process.pid }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, providers: [], privacy: { allowlistCount: 0 } }))
  })
})
`

test('issue #6014: design-agent-host appends allowlist entries without wiping old ones and persists merged state', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-allowlist-6014-'))
  const storePath = path.join(dir, 'providers.json')
  const configPath = path.join(dir, 'design-agent-config.json')
  const bin = await agentScript(dir, 'agent.mjs', AUTH_STUB_BODY)
  const host = createDesignAgentHost({ spawnProcess: spawnScript, bin, port: await freePort(), storePath, configPath, pollMs: 20 })
  try {
    const first = await host.setConfig({ privacy: { enabled: true, allowlist: ['allow-1'] } })
    assert.equal(first.status, 'ok', JSON.stringify(first))
    const appended = await host.setConfig({ privacy: { enabled: true, appendAllowlist: ['allow-2'] } })
    assert.equal(appended.status, 'ok', JSON.stringify(appended))
    const persisted = JSON.parse(await readFile(configPath, 'utf8'))
    assert.deepEqual(persisted.privacy.allowlist, ['allow-1', 'allow-2'])
    assert.equal(Object.hasOwn(persisted.privacy, 'appendAllowlist'), false)
    assert.equal(persisted.privacy.appendAllowlist, undefined)

    const cleared = await host.setConfig({ privacy: { enabled: true, allowlist: [] } })
    assert.equal(cleared.status, 'ok')
    const persistedAfterClear = JSON.parse(await readFile(configPath, 'utf8'))
    assert.deepEqual(persistedAfterClear.privacy.allowlist, [])
  } finally {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('issue #6014: design-agent-host reaps an auth-protected stale orphan recorded with its launch token', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-orphan-auth-6014-'))
  const storePath = path.join(dir, 'providers.json')
  const pidPath = path.join(dir, 'design-agent-pid.json')
  const port = await freePort()
  const orphanToken = 'orphan-auth-token-6014-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const orphanScript = await agentScript(dir, 'orphan.mjs', `
import http from 'node:http'
const port = Number(process.argv[2])
const token = process.argv[3]
const server = http.createServer((req, res) => {
  if (req.url === '/health' && req.headers.authorization === 'Bearer ' + token) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, service: 'futureox-design-agent', pid: process.pid }))
    return
  }
  res.writeHead(401, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: 'unauthorized' }))
})
server.listen(port, '127.0.0.1', () => { process.stdout.write('READY\\n') })
`)
  const orphan = spawn(process.execPath, [orphanScript, String(port), orphanToken], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  await new Promise((resolve, reject) => {
    orphan.stdout.once('data', resolve)
    orphan.once('error', reject)
    orphan.once('exit', code => reject(new Error(`orphan exited early (${code})`)))
  })
  await writeFile(pidPath, JSON.stringify({ pid: orphan.pid, parentPid: 999999, port, token: orphanToken }))

  const freshBin = await agentScript(dir, 'fresh.mjs', `
import http from 'node:http'
const bind = process.argv.find((arg, i, all) => all[i - 1] === '--bind')
const port = Number(String(bind).split(':').pop())
let token = ''
let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  if (token) return
  buf += chunk
  const nl = buf.indexOf('\\n')
  if (nl >= 0) {
    token = buf.slice(0, nl).trim()
    server.listen(port, '127.0.0.1')
  }
})
process.stdin.on('end', () => process.exit(0))
const server = http.createServer((req, res) => {
  if (!token || req.headers.authorization !== 'Bearer ' + token) {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'unauthorized' }))
    return
  }
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, service: 'futureox-design-agent', pid: process.pid }))
    return
  }
  if (req.url === '/v1/providers') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ providers: [{ id: 'local', kind: 'local', active: true }], mode: 'local', label: 'local' }))
    return
  }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ present: false, providers: [] }))
})
server.on('error', error => {
  if (error && error.code === 'EADDRINUSE') {
    process.stderr.write('AGENT_PORT EADDRINUSE\\n')
    process.exit(1)
  }
  throw error
})
`)
  const host = createDesignAgentHost({ spawnProcess: spawnScript, bin: freshBin, port, storePath, readyTimeoutMs: 5000, pollMs: 25 })
  try {
    const status = await host.status()
    assert.equal(status.status, 'ok', JSON.stringify(status))
    assert.notEqual(orphan.exitCode === null && orphan.signalCode === null, true, 'auth-protected orphan must be reaped')
  } finally {
    host.dispose()
    if (orphan.exitCode === null && orphan.signalCode === null) orphan.kill('SIGKILL')
    await rm(dir, { recursive: true, force: true })
  }
})

test('issue #6014: upsert keeps the kernel active connection instead of marking the edited provider active', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-upsert-active-6014-'))
  const storePath = path.join(dir, 'providers.json')
  const configPath = path.join(dir, 'design-agent-config.json')
  const saved = {
    providers: [{
      id: 'qa-a',
      name: 'QA A',
      kind: 'api',
      base_url: 'https://qa-a.example.test/v1',
      model: 'model-a',
      secret: 'sk-qa-a-secret',
      wire: 'openai_chat',
    }],
    active: 'qa-a',
  }
  await writeFile(storePath, JSON.stringify(saved), 'utf8')
  const bin = await agentScript(dir, 'agent.mjs', AUTH_STUB_BODY)
  const host = createDesignAgentHost({ spawnProcess: spawnScript, bin, port: await freePort(), storePath, configPath, pollMs: 20 })
  try {
    const up = await host.upsert({
      id: 'qa-b',
      name: 'QA B',
      kind: 'api',
      base_url: 'https://qa-b.example.test/v1',
      model: 'model-b',
      secret: 'sk-qa-b-secret',
      wire: 'openai_chat',
    })
    assert.equal(up.status, 'ok', JSON.stringify(up))
    const persisted = JSON.parse(await readFile(storePath, 'utf8'))
    assert.equal(persisted.active, 'qa-a')
    assert.deepEqual(persisted.providers.map(item => item.id).sort(), ['qa-a', 'qa-b'])
  } finally {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('issue #6014: design-agent-host fails closed with a backup alert on startup when saved privacy config is corrupt', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-corrupt-startup-6014-'))
  const storePath = path.join(dir, 'providers.json')
  const configPath = path.join(dir, 'design-agent-config.json')
  const corrupt = '{"privacy": {"customSecrets": ["SECRET-KEEP"]'
  await writeFile(configPath, corrupt, 'utf8')
  const bin = await agentScript(dir, 'agent.mjs', AUTH_STUB_BODY)
  let exits = 0
  const spawnProcess = (...args) => {
    const child = spawnScript(...args)
    child.once('exit', () => { exits++ })
    return child
  }
  const host = createDesignAgentHost({ spawnProcess, bin, port: await freePort(), storePath, configPath, pollMs: 20 })
  try {
    const result = await host.status()
    assert.equal(result.status, 'error')
    assert.equal(result.code, 'AGENT_CONFIG_CORRUPT')
    if (process.platform === 'win32') assert.equal(exits, 1, 'retry must not race a failed Windows launch')
    assert.equal(await readFile(configPath, 'utf8'), corrupt)
    const backups = (await readdir(dir)).filter(name => name.startsWith('design-agent-config.json.corrupt-') && name.endsWith('.bak'))
    assert.equal(backups.length, 1)
    assert.equal(await readFile(path.join(dir, backups[0]), 'utf8'), corrupt)
    await assert.rejects(stat(path.join(dir, 'design-agent-pid.json')))
    const again = await host.status()
    assert.equal(again.code, 'AGENT_CONFIG_CORRUPT')
    if (process.platform === 'win32') assert.equal(exits, 2)
    const backupsAgain = (await readdir(dir)).filter(name => name.startsWith('design-agent-config.json.corrupt-') && name.endsWith('.bak'))
    assert.equal(backupsAgain.length, 1, 'repeated startup failures must not duplicate quarantine backups')
  } finally {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('issue #6014: memory-host ignores pinned entries for unrelated queries, knowledge-host updates tags/chunk titles, skills-host reads state before deleting', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'local-ai-hosts-6014-'))
  try {
    const mem = createDesignMemoryHost({ storePath: path.join(dir, 'design-memory.json') })
    const pinned = await mem.add({ content: 'Brand primary color is #C45425', category: 'brand', pinned: true })
    assert.equal(pinned.status, 'ok')
    const unrelated = await mem.search({ query: 'zzz-unrelated-query' })
    assert.equal(unrelated.status, 'ok')
    assert.equal(unrelated.hits.length, 0)
    const matched = await mem.search({ query: 'brand primary' })
    assert.equal(matched.status, 'ok')
    assert.equal(matched.hits[0].id, pinned.item.id)

    const kbPath = path.join(dir, 'design-knowledge.json')
    const kb = createDesignKnowledgeHost({ storePath: kbPath })
    const added = await kb.add({
      title: 'Original Title',
      tags: ['old-tag'],
      content: 'Intro paragraph before heading.\n\n# Heading\n\nBody details.',
    })
    assert.equal(added.status, 'ok')
    const tagged = await kb.update({ id: added.doc.id, tags: ['new-tag', 'tokens'] })
    assert.equal(tagged.status, 'ok')
    assert.deepEqual(tagged.doc.tags, ['new-tag', 'tokens'])
    const renamed = await kb.update({ id: added.doc.id, title: 'Renamed Title' })
    assert.equal(renamed.status, 'ok')
    const persisted = JSON.parse(await readFile(kbPath, 'utf8'))
    const stored = persisted.docs.find(doc => doc.id === added.doc.id)
    assert.equal(stored.chunks[0].heading, 'Renamed Title')
    assert.equal(stored.chunks[1].heading, 'Heading')
    assert.deepEqual(stored.tags, ['new-tag', 'tokens'])

    const skillsDir = path.join(dir, 'skills')
    const skills = createDesignSkillsHost({ skillsDir })
    const saved = await skills.save({ name: 'hero-kit', title: 'Hero', description: 'desc', body: '# Hero' })
    assert.equal(saved.status, 'ok')
    await writeFile(path.join(skillsDir, '.skills-state.json'), '{"disabled": [', 'utf8')
    const removed = await skills.remove({ name: 'hero-kit' })
    assert.equal(removed.status, 'error')
    assert.equal(removed.code, 'SKILL_STATE_CORRUPT')
    assert.equal(await readFile(path.join(skillsDir, 'hero-kit', 'SKILL.md'), 'utf8').then(text => text.includes('# Hero')), true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
