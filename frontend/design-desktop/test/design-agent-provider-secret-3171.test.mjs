import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createDesignAgentHost } from '../src/design-agent-host.mjs'

let portCursor = 28000 + (process.pid % 15000)
const nextPort = () => portCursor++

function filePath(relative) {
  return fileURLToPath(new URL(relative, import.meta.url))
}

function builtAgent() {
  const names = [
    process.env.DESIGN_AGENT_BIN,
    filePath('../dist/bin/futureox-design-agent'),
    filePath('../../../design-studio/target/desktop-dev/futureox-design-agent'),
    filePath('../../../design-studio/target/release/futureox-design-agent'),
    filePath('../../../design-studio/target/debug/futureox-design-agent'),
  ].filter(Boolean)
  return names.find(candidate => existsSync(candidate))
}

async function createMockAgentBinary(dir) {
  const file = path.join(dir, 'mock-design-agent.mjs')
  const script = `#!${process.execPath}
import { createServer } from 'node:http'

const bindIdx = process.argv.indexOf('--bind')
const bind = bindIdx >= 0 ? process.argv[bindIdx + 1] : '127.0.0.1:0'
const [host, portStr] = bind.split(':')
const port = Number(portStr)

let expectedToken = ''
const providers = new Map()
let activeId = 'local'
providers.set('local', { id: 'local', name: 'Local', kind: 'local', model: 'local', base_url: '', secret: '', secrets: [] })

function originOf(urlStr) {
  try { return new URL(urlStr).origin } catch { return '' }
}

function secretCount(item) {
  const list = []
  if (typeof item.secret === 'string' && item.secret.trim()) list.push(item.secret.trim())
  if (Array.isArray(item.secrets)) {
    for (const s of item.secrets) {
      if (typeof s === 'string' && s.trim() && !list.includes(s.trim())) list.push(s.trim())
    }
  }
  return list.length
}

const server = createServer((req, res) => {
  const auth = req.headers.authorization || ''
  if (expectedToken && auth !== \`Bearer \${expectedToken}\`) {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'unauthorized' }))
    return
  }
  const chunks = []
  req.on('data', c => chunks.push(c))
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8')
    const body = raw ? JSON.parse(raw) : {}
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, service: 'futureox-design-agent', pid: process.pid }))
      return
    }
    if (req.method === 'GET' && req.url === '/v1/ccswitch') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ present: false, providers: [] }))
      return
    }
    if (req.method === 'GET' && req.url === '/v1/providers') {
      const list = [...providers.values()].map(item => ({
        id: item.id,
        name: item.name,
        kind: item.kind,
        model: item.model,
        base_url: item.base_url,
        active: item.id === activeId,
        has_secret: secretCount(item) > 0,
        key_count: secretCount(item),
      }))
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ providers: list }))
      return
    }
    if (req.method === 'POST' && req.url === '/v1/providers') {
      const clearSecret = body.clear_secret === true
      const next = { ...body }
      delete next.clear_secret
      const existing = providers.get(next.id)
      if (clearSecret) {
        next.secret = ''
        next.secrets = []
      } else {
        const incomingSecret = typeof next.secret === 'string' ? next.secret.trim() : ''
        const incomingSecrets = Array.isArray(next.secrets) ? next.secrets.filter(s => typeof s === 'string' && s.trim()) : []
        const omittingSecret = !incomingSecret && incomingSecrets.length === 0
        if (existing && omittingSecret && secretCount(existing) > 0 && next.kind !== 'local') {
          if (originOf(existing.base_url) !== originOf(next.base_url)) {
            res.writeHead(400, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: '修改接口地址源站时必须重新提供密钥，不能沿用原源站保存的密钥。' }))
            return
          }
          next.secret = existing.secret
          next.secrets = existing.secrets
        }
      }
      providers.set(next.id, next)
      if (!activeId) activeId = next.id
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
      return
    }
    if (req.method === 'POST' && req.url === '/v1/providers/activate') {
      if (!providers.has(body.id)) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'unknown provider' }))
        return
      }
      activeId = body.id
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'not found' }))
  })
})

let stdinBuf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  stdinBuf += chunk
  const nl = stdinBuf.indexOf('\\n')
  if (nl >= 0 && !expectedToken) {
    expectedToken = stdinBuf.slice(0, nl).trim()
    server.listen(port, host)
  }
})
process.stdin.on('end', () => process.exit(0))
`
  await writeFile(file, script)
  await chmod(file, 0o755)
  return file
}

test('issue #3171: editing an existing provider with empty secret preserves persisted secret and key pool across host restart', { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'design-agent-secret-3171-'))
  const storePath = path.join(dir, 'design-agent-providers.json')
  const bin = builtAgent() || await createMockAgentBinary(dir)
  const host1 = createDesignAgentHost({ bin, port: nextPort(), storePath, env: process.env })

  try {
    // 1. Initial save with single secret and a second multi-key provider.
    const save1 = await host1.upsert({
      id: 'api-demo',
      name: 'Demo API',
      kind: 'api',
      base_url: 'https://api.demo.test/v1',
      model: 'demo-v1',
      secret: 'sk-demo-secret-1234567890',
      wire: 'openai_chat',
      models: ['demo-v1', 'demo-v2'],
    })
    assert.equal(save1.status, 'ok')

    const savePool1 = await host1.upsert({
      id: 'api-pool',
      name: 'Pool API',
      kind: 'api',
      base_url: 'https://pool.demo.test/v1',
      model: 'pool-v1',
      secret: 'sk-pool-primary-1111',
      secrets: ['sk-pool-primary-1111', 'sk-pool-backup-2222'],
      wire: 'openai_chat',
    })
    assert.equal(savePool1.status, 'ok')

    // 2. Edit both providers without re-entering keys (secret: '', no secrets field).
    const save2 = await host1.upsert({
      id: 'api-demo',
      name: 'Demo API',
      kind: 'api',
      base_url: 'https://api.demo.test/v1',
      model: 'demo-v2',
      secret: '',
      wire: 'openai_chat',
    })
    assert.equal(save2.status, 'ok')

    const savePool2 = await host1.upsert({
      id: 'api-pool',
      name: 'Pool API',
      kind: 'api',
      base_url: 'https://pool.demo.test/v1',
      model: 'pool-v2',
      secret: '',
      wire: 'openai_chat',
    })
    assert.equal(savePool2.status, 'ok')

    // 3. Verify on-disk persistence preserved secret, secrets pool, and cached models!
    const persisted = JSON.parse(await readFile(storePath, 'utf8'))
    const demoRow = persisted.providers.find(p => p.id === 'api-demo')
    const poolRow = persisted.providers.find(p => p.id === 'api-pool')
    assert.equal(demoRow?.secret, 'sk-demo-secret-1234567890')
    assert.equal(demoRow?.model, 'demo-v2')
    assert.deepEqual(demoRow?.models, ['demo-v1', 'demo-v2'])
    assert.equal(poolRow?.secret, 'sk-pool-primary-1111')
    assert.deepEqual(poolRow?.secrets, ['sk-pool-primary-1111', 'sk-pool-backup-2222'])
    assert.equal(poolRow?.model, 'pool-v2')

    // 4. Changing base_url origin with empty secret must fail closed and leave persisted file intact.
    const originChange = await host1.upsert({
      id: 'api-demo',
      name: 'Demo API',
      kind: 'api',
      base_url: 'https://evil.example.test/v1',
      model: 'demo-v2',
      secret: '',
      wire: 'openai_chat',
    })
    assert.equal(originChange.status, 'error')
    const persistedAfterOriginReject = JSON.parse(await readFile(storePath, 'utf8'))
    assert.equal(persistedAfterOriginReject.providers.find(p => p.id === 'api-demo')?.base_url, 'https://api.demo.test/v1')
    assert.equal(persistedAfterOriginReject.providers.find(p => p.id === 'api-demo')?.secret, 'sk-demo-secret-1234567890')
  } finally {
    host1.dispose()
  }

  // 5. Restart with a fresh host reading the same storePath -> secrets must be restored with has_secret: true!
  const host2 = createDesignAgentHost({ bin, port: nextPort(), storePath, env: process.env })
  try {
    const status = await host2.status()
    assert.equal(status.status, 'ok')
    assert.equal(JSON.stringify(status).includes('sk-demo-secret-1234567890'), false)
    assert.equal(JSON.stringify(status).includes('sk-pool-primary-1111'), false)
    const demo = status.providers.find(p => p.id === 'api-demo')
    const pool = status.providers.find(p => p.id === 'api-pool')
    assert.equal(demo?.has_secret, true)
    assert.equal(demo?.key_count, 1)
    assert.equal(demo?.model, 'demo-v2')
    assert.equal(pool?.has_secret, true)
    assert.equal(pool?.key_count, 2)
    assert.equal(pool?.model, 'pool-v2')

    // 6. Explicit clear_secret: true clears both the live running provider AND the persisted store on disk!
    const cleared = await host2.upsert({
      id: 'api-demo',
      name: 'Demo API',
      kind: 'api',
      base_url: 'https://api.demo.test/v1',
      model: 'demo-v2',
      secret: '',
      clear_secret: true,
      wire: 'openai_chat',
    })
    assert.equal(cleared.status, 'ok')
    const clearedPool = await host2.upsert({
      id: 'api-pool',
      name: 'Pool API',
      kind: 'api',
      base_url: 'https://pool.demo.test/v1',
      model: 'pool-v2',
      secret: '',
      clear_secret: true,
      wire: 'openai_chat',
    })
    assert.equal(clearedPool.status, 'ok')

    const afterClearDisk = JSON.parse(await readFile(storePath, 'utf8'))
    const demoDisk = afterClearDisk.providers.find(p => p.id === 'api-demo')
    const poolDisk = afterClearDisk.providers.find(p => p.id === 'api-pool')
    assert.equal(demoDisk?.secret, '')
    assert.equal('clear_secret' in demoDisk, false)
    assert.equal(poolDisk?.secret, '')
    assert.equal('secrets' in poolDisk, false)
    assert.equal('clear_secret' in poolDisk, false)

    // Immediately query the SAME running process without restart -> must reflect has_secret=false, key_count=0!
    const liveAfterClear = await host2.status()
    assert.equal(liveAfterClear.status, 'ok')
    const liveDemo = liveAfterClear.providers.find(p => p.id === 'api-demo')
    const livePool = liveAfterClear.providers.find(p => p.id === 'api-pool')
    assert.equal(liveDemo?.has_secret, false)
    assert.equal(liveDemo?.key_count, 0)
    assert.equal(livePool?.has_secret, false)
    assert.equal(livePool?.key_count, 0)
  } finally {
    host2.dispose()
  }

  // 7. Restart a fresh host reading the same storePath -> cleared secrets must remain cleared!
  const host3 = createDesignAgentHost({ bin, port: nextPort(), storePath, env: process.env })
  try {
    const postRestart = await host3.status()
    assert.equal(postRestart.status, 'ok')
    const demo3 = postRestart.providers.find(p => p.id === 'api-demo')
    const pool3 = postRestart.providers.find(p => p.id === 'api-pool')
    assert.equal(demo3?.has_secret, false)
    assert.equal(demo3?.key_count, 0)
    assert.equal(pool3?.has_secret, false)
    assert.equal(pool3?.key_count, 0)
  } finally {
    host3.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
