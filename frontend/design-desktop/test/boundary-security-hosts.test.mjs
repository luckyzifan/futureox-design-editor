import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createDesignMemoryHost } from '../src/memory-host.mjs'
import { createDesignKnowledgeHost } from '../src/knowledge-host.mjs'
import { createDesignSkillsHost } from '../src/skills-host.mjs'
import { normalizeServerEntry } from '../src/external-mcp-host.mjs'
import { createPluginUiNetwork } from '../src/plugin-ui-network.mjs'

test('memory-host and knowledge-host fail closed on corrupt JSON without overwriting existing files', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-corrupt-stores-'))
  try {
    const memFile = path.join(dir, 'design-memory.json')
    const kbFile = path.join(dir, 'design-knowledge.json')
    const corrupt = '{"broken": ['
    await writeFile(memFile, corrupt, 'utf8')
    await writeFile(kbFile, corrupt, 'utf8')

    const mem = createDesignMemoryHost({ storePath: memFile })
    assert.equal((await mem.list()).code, 'MEMORY_STORE_CORRUPT')
    assert.equal((await mem.add({ category: 'brand', content: 'Use 8px grid' })).code, 'MEMORY_STORE_CORRUPT')
    assert.equal(await readFile(memFile, 'utf8'), corrupt)

    const kb = createDesignKnowledgeHost({ storePath: kbFile })
    assert.equal((await kb.list()).code, 'KNOWLEDGE_STORE_CORRUPT')
    assert.equal((await kb.add({ title: 'Spec', content: 'Hello world' })).code, 'KNOWLEDGE_STORE_CORRUPT')
    assert.equal(await readFile(kbFile, 'utf8'), corrupt)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('memory-host blocks API keys / private keys and enforces item caps', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-mem-secrets-'))
  try {
    const mem = createDesignMemoryHost({ storePath: path.join(dir, 'design-memory.json') })
    for (const secret of [
      'key is sk-proj-abcdefghijklmnop123456',
      'token ghp_0123456789abcdef0123456789',
      '-----BEGIN PRIVATE KEY-----',
    ]) {
      const res = await mem.add({ category: 'preference', content: secret })
      assert.equal(res.status, 'error')
      assert.equal(res.code, 'MEMORY_SECRET')
    }
    const overLen = await mem.add({ category: 'brand', content: 'x'.repeat(801) })
    assert.equal(overLen.code, 'MEMORY_INVALID')
    const ok = await mem.add({ category: 'brand', content: 'Primary color is #0d99ff' })
    assert.equal(ok.status, 'ok')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('skills-host rejects path-traversal slugs, symlinks escaping skillsDir, and >64 KiB SKILL.md', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-skills-sec-'))
  const skillsDir = path.join(dir, 'skills')
  const outsideDir = path.join(dir, 'outside')
  try {
    await mkdir(skillsDir, { recursive: true })
    await mkdir(outsideDir, { recursive: true })
    await writeFile(path.join(outsideDir, 'SKILL.md'), '---\nname: evil\ndescription: escaped\n---\nsecret', 'utf8')

    // Symlink inside skillsDir pointing outside must be ignored on list/load
    await symlink(outsideDir, path.join(skillsDir, 'evil-link'))

    // Oversized >64 KiB SKILL.md must be skipped
    const hugeDir = path.join(skillsDir, 'huge-skill')
    await mkdir(hugeDir, { recursive: true })
    await writeFile(path.join(hugeDir, 'SKILL.md'), 'x'.repeat(70 * 1024), 'utf8')

    const host = createDesignSkillsHost({ skillsDir })
    const listed = await host.list()
    assert.equal(listed.status, 'ok')
    assert.equal(listed.skills.some(s => s.name === 'evil-link'), false)
    assert.equal(listed.skills.some(s => s.name === 'huge-skill'), false)

    // Path traversal slugs must fail closed on save/delete
    for (const badName of ['../evil', 'a/b', '__proto__', 'has space', 'a'.repeat(60)]) {
      const saved = await host.save({ name: badName, description: 'desc', body: '# body' })
      assert.equal(saved.status, 'error', `Expected rejection for slug ${badName}`)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('external-mcp-host normalizeServerEntry enforces strict scheme, command, name, and arg limits', () => {
  for (const badName of ['', '../escape', '__proto__', 'has space', 'a'.repeat(65)]) {
    assert.throws(() => normalizeServerEntry(badName, { url: 'https://example.com/mcp' }), /不合法/)
  }
  for (const badUrl of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/plain,hi', `https://example.com/${'a'.repeat(520)}`]) {
    assert.throws(() => normalizeServerEntry('svc', { transport: 'http', url: badUrl }), /URL/)
  }
  for (const badCmd of ['', 'node\nrm -rf /', 'cmd\0arg', 'a'.repeat(305)]) {
    assert.throws(() => normalizeServerEntry('svc', { transport: 'stdio', command: badCmd }), /command/)
  }
  const capped = normalizeServerEntry('svc', { transport: 'stdio', command: 'node', args: Array.from({ length: 100 }, (_, i) => String(i)) })
  assert.equal(capped.args.length, 64)
})

test('plugin-ui-network blocks SSRF private/link-local IPs, wildcard/IP allowedDomains, non-HTTPS, userinfo, custom ports, and CRLF', async () => {
  const privateIps = ['169.254.169.254', '10.0.0.1', '172.16.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '127.0.0.1']
  for (const ip of privateIps) {
    const net = createPluginUiNetwork(['api.example.com'], {
      lookup: async () => [{ address: ip, family: 4 }],
      request: () => { throw new Error('Should never open socket to private IP') },
    })
    await assert.rejects(
      () => net.fetch({ url: 'https://api.example.com/data', method: 'GET', accept: 'application/json' }),
      /outside its network permissions/,
      `Expected SSRF denial for ${ip}`,
    )
    net.close()
  }

  // Wildcard '*' and IP-literal domains never grant access
  const wildcardNet = createPluginUiNetwork(['*', 'https://1.1.1.1'], {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: () => { throw new Error('Should never open socket') },
  })
  await assert.rejects(() => wildcardNet.fetch({ url: 'https://example.com/', method: 'GET', accept: '*/*' }), /network permissions/)
  await assert.rejects(() => wildcardNet.fetch({ url: 'https://1.1.1.1/', method: 'GET', accept: '*/*' }), /network permissions/)
  wildcardNet.close()

  // Non-HTTPS, userinfo, custom port, and CRLF accept header fail closed
  const strictNet = createPluginUiNetwork(['api.example.com'], {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: () => { throw new Error('Should never open socket') },
  })
  for (const bad of [
    { url: 'http://api.example.com/x', method: 'GET', accept: '*/*' },
    { url: 'https://user:pass@api.example.com/x', method: 'GET', accept: '*/*' },
    { url: 'https://api.example.com:8443/x', method: 'GET', accept: '*/*' },
    { url: 'https://api.example.com/x', method: 'GET', accept: 'text/plain\r\nX-Injected: 1' },
    { url: 'https://api.example.com/x', method: 'POST', accept: '*/*' },
  ]) {
    await assert.rejects(() => strictNet.fetch(bad), /network permissions/)
  }
  strictNet.close()
})
