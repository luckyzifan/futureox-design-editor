import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { checkLiveResource, imageSize, inlinePngMatches, previewUri, refused, toolResult } from './runtime/scripted-model-wire.mjs'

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
