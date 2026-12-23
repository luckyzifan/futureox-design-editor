import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { checkLiveResource, imageSize, inlinePngMatches, previewUri, refused, toolResult, unfetchedResourceUrlBlock } from './runtime/scripted-model-wire.mjs'
import { resolveInstalledClientCommand, runExternalClientSession } from './runtime/installed-client-session.mjs'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jE5kAAAAASUVORK5CYII=', 'base64')
const uri = 'futureox-design://artifacts/11111111-1111-4111-8111-111111111111/preview.png'

test('preview evidence binds the actual PNG and the response to the requested invocation', () => {
  const value = { type: 'tool_result', tool_use_id: 'current', content: [{ type: 'image', data: png.toString('base64') }, { type: 'resource_link', uri }] }
  const response = [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'other', content: 'old' }, value] }]
  assert.equal(toolResult(response, 'current'), value)
  assert.deepEqual(imageSize(png), { type: 'image/png', width: 1, height: 1 })
  assert.equal(inlinePngMatches(value, png), true)
  assert.equal(inlinePngMatches(value, Buffer.concat([png, Buffer.from('different captured frame')])), false)
  assert.equal(previewUri(value), uri)
  assert.equal(refused({ is_error: true, content: 'User denied approval' }), false)
  assert.equal(refused({ is_error: true, content: 'Design backend unavailable' }), true)
})

test('a client-materialized PNG must be in its private state and must match before revocation', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-resource-evidence-'))
  try {
    const privateDirectory = path.join(root, 'client')
    await mkdir(privateDirectory)
    const file = path.join(privateDirectory, 'preview.png')
    await writeFile(file, png)
    const resource = (target, mimeType = 'image/png') => ({ content: JSON.stringify({ contents: [{ uri, mimeType, blobSavedTo: target }] }) + '\nSaved attachment.' })
    assert.equal(await checkLiveResource(resource(file), uri, png, privateDirectory), true)
    assert.equal(await checkLiveResource(resource(file), uri + 'x', png, privateDirectory), false)
    assert.equal(await checkLiveResource(resource(file, 'image/webp'), uri, png, privateDirectory), false)
    const outside = path.join(root, 'other.png')
    await writeFile(outside, png)
    assert.equal(await checkLiveResource(resource(outside), uri, png, privateDirectory), false)
    await writeFile(file, Buffer.alloc(png.length))
    assert.equal(await checkLiveResource(resource(file), uri, png, privateDirectory), false)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('installed client resolution keeps Python Kimi CLI 1.x separate from native Kimi Code CLI 2.x (#84)', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-client-resolution-'))
  try {
    const legacy = path.join(root, 'kimi')
    await writeFile(legacy, '#!/usr/bin/python3\n', { mode: 0o755 })
    const lookup = command => command === 'kimi' ? legacy : null
    assert.equal(resolveInstalledClientCommand('kimi-cli', { env: {}, lookup }), legacy)
    assert.equal(resolveInstalledClientCommand('kimi-code', { env: {}, lookup }), null)

    const missing = await runExternalClientSession('kimi-code', {
      config: { command: '/pkg/futureox-desgin', args: ['/pkg/design-mcp/src/cli.mjs'] },
      temp: root,
      observer: null,
      revoke: null,
      env: {},
      lookup,
    })
    assert.equal(missing.status, 'missing_environment')
    assert.equal(missing.command, 'kimi')
    assert.match(missing.reason, /Python launcher/)
    assert.equal(Object.values(missing.steps).every(status => status === 'not_run'), true)

    const native = path.join(root, 'kimi-native')
    await writeFile(native, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01]), { mode: 0o755 })
    const nativeLookup = command => command === 'kimi' ? native : null
    assert.equal(resolveInstalledClientCommand('kimi-code', { env: {}, lookup: nativeLookup }), native)
    assert.equal(resolveInstalledClientCommand('kimi-cli', { env: {}, lookup: nativeLookup }), null)

    const explicitLegacy = path.join(root, 'kimi-cli')
    await writeFile(explicitLegacy, '#!/usr/bin/python3\n', { mode: 0o755 })
    const explicitLookup = command => command === 'kimi-cli' ? explicitLegacy : command === 'kimi' ? native : null
    assert.equal(resolveInstalledClientCommand('kimi-cli', { env: {}, lookup: explicitLookup }), explicitLegacy)

    const claudeMissing = await runExternalClientSession('claude', {
      config: { command: '/pkg/futureox-desgin', args: ['/pkg/design-mcp/src/cli.mjs'] },
      temp: root,
      observer: null,
      revoke: null,
      env: {},
      lookup: () => null,
    })
    assert.equal(claudeMissing.status, 'missing_environment')
    assert.equal(claudeMissing.command, 'claude')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('unfetchedResourceUrlBlock distinguishes Kimi-style remote resource URL blocks from inline bytes or unrelated URLs', () => {
  const anthropicUrlBlock = {
    role: 'user',
    content: [
      { type: 'tool_result', tool_use_id: 'call-1', content: [{ type: 'image', source: { type: 'url', url: uri } }] },
    ],
  }
  const openaiUrlBlock = {
    role: 'tool',
    tool_call_id: 'call-2',
    content: [{ type: 'image_url', image_url: { url: uri } }],
  }
  const inlineBlock = {
    type: 'tool_result',
    tool_use_id: 'call-3',
    content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } }],
  }
  assert.equal(unfetchedResourceUrlBlock(anthropicUrlBlock, uri), true)
  assert.equal(unfetchedResourceUrlBlock(openaiUrlBlock, uri), true)
  assert.equal(unfetchedResourceUrlBlock(inlineBlock, uri), false)
  assert.equal(unfetchedResourceUrlBlock(anthropicUrlBlock, uri + '-other'), false)
  assert.equal(unfetchedResourceUrlBlock(null, uri), false)
})
