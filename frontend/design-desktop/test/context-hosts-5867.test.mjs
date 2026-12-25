import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createMakeKitsHost } from '../src/make-kits-host.mjs'
import { createLocalCodebaseHost } from '../src/local-codebase-host.mjs'
import { createAttachmentMediaHost, MAX_TRANSCRIPTION_BYTES, resolveLocalWhisperConfig } from '../src/attachment-media-host.mjs'

function kitFixture(id = 'kit-test-0001', name = 'Acme Kit') {
  return {
    version: 1,
    id,
    name,
    description: 'Local bundle',
    enabled: true,
    createdAt: 1,
    updatedAt: 2,
    library: {
      sourceDocumentName: 'Doc', extractedAt: 1,
      colors: [{ name: '#C45425', value: '#C45425', count: 1 }],
      variables: [{ name: 'Brand/primary', collection: 'Brand', kind: 'color', value: '#C45425' }],
      styles: [{ name: 'Button/Primary', kind: 'paint' }],
      typography: { fonts: ['Inter'], sizes: [14] },
      components: [{ id: 'n1', name: 'Button', kind: 'component', role: 'component' }],
    },
    specs: [{ id: 'spec-1', title: 'Spec', content: '# Spec', tags: ['tokens'] }],
    codebase: {
      rootName: 'acme-ui', packageName: '@acme/ui', packageVersion: '1.0.0',
      dependencies: [{ name: 'react', version: '^19.0.0' }],
      devDependencies: [],
      scripts: [{ name: 'build', command: 'tsc' }],
      components: [{ name: 'Button', path: 'src/Button.tsx', kind: 'react', exports: ['Button'], props: ['label'], source: 'export function Button() {}' }],
      tokens: [{ name: '--color-primary', value: '#C45425', kind: 'color', files: ['src/tokens.css'] }],
      codeConnect: [{ componentName: 'Button', path: 'src/Button.tsx', nodeId: 'node-1', label: 'React', source: './Button' }],
      filesScanned: 2, bytesScanned: 100, skipped: 0, truncated: false,
    },
  }
}

test('make-kits-host persists bounded kits atomically and fails closed on corrupt files', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-kits-5867-'))
  try {
    const storePath = path.join(dir, 'design-make-kits.json')
    const host = createMakeKitsHost({ storePath })
    assert.deepEqual(await host.list(), { status: 'ok', kits: [] })
    const saved = await host.save({ kit: kitFixture() })
    assert.equal(saved.status, 'ok', JSON.stringify(saved))
    assert.equal(saved.kit.name, 'Acme Kit')
    const listed = await host.list()
    assert.equal(listed.status, 'ok')
    assert.equal(listed.kits.length, 1)
    assert.equal(listed.kits[0].codebase.codeConnect[0].nodeId, 'node-1')
    const contents = await readFile(storePath, 'utf8')
    assert.ok(contents.includes('Acme Kit'))
    const replaced = await host.save({ kit: kitFixture('kit-test-0001', 'Renamed Kit') })
    assert.equal(replaced.status, 'ok')
    assert.equal((await host.list()).kits[0].name, 'Renamed Kit')
    const invalid = await host.save({ kit: { ...kitFixture(), name: 'x'.repeat(121) } })
    assert.equal(invalid.status, 'error')
    assert.equal(invalid.code, 'MAKE_KITS_INVALID')
    assert.equal((await host.remove({ id: 'kit-test-0001' })).status, 'ok')
    assert.equal((await host.list()).kits.length, 0)

    await writeFile(storePath, '{not-json')
    const corrupt = await createMakeKitsHost({ storePath }).list()
    assert.equal(corrupt.status, 'error')
    assert.equal(corrupt.code, 'MAKE_KITS_CORRUPT')
    assert.equal(await readFile(storePath, 'utf8'), '{not-json')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('local-codebase-host admits bounded text files without paths and writes only admitted files', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-codebase-5867-'))
  try {
    const root = path.join(dir, 'project')
    await mkdir(path.join(root, 'src'), { recursive: true })
    await mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: '@acme/ui', version: '1.0.0' }))
    await writeFile(path.join(root, 'src', 'Button.tsx'), 'export function Button() { return <button /> }')
    await writeFile(path.join(root, 'src', 'theme.css'), ':root { --color-primary: #C45425; }')
    await writeFile(path.join(root, 'node_modules', 'pkg', 'index.ts'), 'throw new Error("should not load")')
    await writeFile(path.join(root, '.env'), 'SECRET=1')
    let outside = path.join(dir, 'outside.ts')
    await writeFile(outside, 'outside secret')
    await symlink(outside, path.join(root, 'src', 'Linked.ts'))
    const host = createLocalCodebaseHost({
      pickDirectory: async () => ({ canceled: false, filePaths: [root] }),
    })
    const opened = await host.open()
    assert.equal(opened.status, 'ok', JSON.stringify(opened))
    assert.equal(opened.rootName, 'project')
    assert.deepEqual(opened.files.map(file => file.path).sort(), ['package.json', 'src/Button.tsx', 'src/theme.css'])
    assert.equal(JSON.stringify(opened).includes(root), false, 'absolute paths must not cross the bridge')
    const button = opened.files.find(file => file.path === 'src/Button.tsx')
    const write = await host.write({ handle: opened.handle, fileId: button.fileId, content: 'export function Button() { return <button className="primary" /> }' })
    assert.equal(write.status, 'ok', JSON.stringify(write))
    assert.ok((await readFile(path.join(root, 'src', 'Button.tsx'), 'utf8')).includes('className="primary"'))
    assert.equal((await host.write({ handle: opened.handle, fileId: button.fileId, content: 'x'.repeat(600 * 1024) })).code, 'CODEBASE_LIMIT')
    assert.equal((await host.write({ handle: opened.handle, fileId: 'missing', content: 'x' })).code, 'CODEBASE_DENIED')
    assert.equal((await host.write({ handle: 'missing', fileId: button.fileId, content: 'x' })).code, 'CODEBASE_RESELECT')
    assert.equal(await readFile(outside, 'utf8'), 'outside secret')
    await writeFile(path.join(root, 'src', 'Button.tsx'), 'changed on disk')
    const changed = await host.write({ handle: opened.handle, fileId: button.fileId, content: 'replace' })
    assert.equal(changed.code, 'CODEBASE_CHANGED')
    assert.equal((await host.close({ handle: opened.handle })).status, 'ok')
    assert.equal((await host.write({ handle: opened.handle, fileId: button.fileId, content: 'x' })).code, 'CODEBASE_RESELECT')
    const cancelled = await createLocalCodebaseHost({ pickDirectory: async () => ({ canceled: true, filePaths: [] }) }).open()
    assert.deepEqual(cancelled, { status: 'cancelled' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('attachment-media-host validates bounded audio and transcribes through an injected local runner', async () => {
  const config = { binary: '/opt/fake/whisper-cli', model: '/opt/fake/ggml-base.bin', engine: 'whisper-cpp' }
  let received = null
  const host = createAttachmentMediaHost({
    resolveConfig: () => config,
    runCommand: async request => {
      received = request
      const ofIndex = request.args.indexOf('-of')
      await writeFile(`${request.args[ofIndex + 1]}.txt`, '  Hello   from   local audio \n\n')
      return { ok: true }
    },
  })
  assert.deepEqual(host.status(), { status: 'ok', transcriptionAvailable: true, engine: 'whisper-cpp' })
  const result = await host.transcribeAudio({
    name: 'voice.mp3', mimeType: 'audio/mpeg', bytes: new Uint8Array([1, 2, 3, 4]),
  })
  assert.equal(result.status, 'ok', JSON.stringify(result))
  assert.equal(result.text, 'Hello from local audio')
  assert.equal(received.command, config.binary)
  assert.ok(received.args.includes(config.model))
  assert.ok(received.args.includes('-otxt'))
  assert.equal((await host.transcribeAudio({ name: 'voice.exe', mimeType: 'audio/mpeg', bytes: new Uint8Array([1]) })).code, 'TRANSCRIBE_INVALID')
  assert.equal((await host.transcribeAudio({ name: 'voice.mp3', mimeType: 'application/pdf', bytes: new Uint8Array([1]) })).code, 'TRANSCRIBE_INVALID')
  assert.equal((await host.transcribeAudio({ name: 'voice.mp3', mimeType: 'audio/mpeg', bytes: new Uint8Array(MAX_TRANSCRIPTION_BYTES + 1) })).code, 'TRANSCRIBE_LIMIT')
  const unavailable = createAttachmentMediaHost({ resolveConfig: () => null })
  const unavailableResult = await unavailable.transcribeAudio({ name: 'voice.mp3', mimeType: 'audio/mpeg', bytes: new Uint8Array([1]) })
  assert.equal(unavailableResult.code, 'TRANSCRIBE_UNAVAILABLE')
  assert.deepEqual(unavailable.status(), { status: 'ok', transcriptionAvailable: false })
  assert.equal(resolveLocalWhisperConfig({ env: {}, resourcesRoot: '/nonexistent', platform: 'linux', exists: () => false }), null)
  assert.deepEqual(
    resolveLocalWhisperConfig({
      env: { FUTUREOX_WHISPER_BIN: '/opt/fake/whisper-cli', FUTUREOX_WHISPER_MODEL: '/opt/fake/model.bin' },
      platform: 'linux', exists: () => true,
    }),
    { ...config, model: '/opt/fake/model.bin' },
  )
})
