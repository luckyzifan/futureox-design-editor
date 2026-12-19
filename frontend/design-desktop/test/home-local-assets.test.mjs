import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  copyProductionPublic,
  devKernelWasmFallback,
  productionPublicAssets,
  resolveDevKernelWasm,
} from '../../design-client/scripts/production-public.mjs'
import {
  REQUIRED_RENDERER_ASSETS,
  assertCompleteRendererOutput,
  stageRendererBuild,
  stageCheckedRenderer,
} from '../scripts/renderer-staging.mjs'
import { createPrototypeWindow } from '../src/prototype-window.mjs'
import { APP_URL, resourcePath } from '../src/security.mjs'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const wasmBytes = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])
const fontBytes = Buffer.from('OTTO-NotoSansSC-test-fixture')

async function populateMinimalRenderer(rendererDir, overrides = {}) {
  const defaults = {
    'index.html': '<!doctype html><title>Futureox Design</title>\n',
    'prototype.html': '<!doctype html><title>Preview</title>\n',
    'assistant.html': '<!doctype html><title>Design assistant</title>\n',
    'branding/futureox-desgin.svg': '<svg viewBox="0 0 512 512"></svg>\n',
    'branding/favicon.ico': Buffer.from([0, 0, 1, 0]),
    'branding/apple-touch-icon.png': Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    'fonts/NotoSansSC.ttf': fontBytes,
    'kernel/design_kernel_bg.wasm': wasmBytes,
  }
  for (const [relative, contents] of Object.entries({ ...defaults, ...overrides })) {
    if (contents === null) continue
    const target = path.join(rendererDir, relative)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, contents)
  }
}

test('copyProductionPublic dereferences worktree symlinks so design-app protocol resolves kernel and font without 404', async t => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-home-symlink-')))
  t.after(() => rm(root, { recursive: true, force: true }))

  const shared = path.join(root, 'shared-checkout')
  await mkdir(path.join(shared, 'kernel'), { recursive: true })
  await mkdir(path.join(shared, 'fonts/roboto'), { recursive: true })
  await writeFile(path.join(shared, 'kernel/design_kernel_bg.wasm'), wasmBytes)
  await writeFile(path.join(shared, 'fonts/NotoSansSC.ttf'), fontBytes)
  await writeFile(path.join(shared, 'fonts/roboto/Roboto-Variable.ttf'), fontBytes)

  const worktreePublic = path.join(root, 'worktree/frontend/design-client/public')
  const rendererOut = path.join(root, 'worktree/frontend/design-desktop/dist/renderer')
  await mkdir(worktreePublic, { recursive: true })
  await symlink(path.join(shared, 'kernel'), path.join(worktreePublic, 'kernel'), 'dir')
  await symlink(path.join(shared, 'fonts'), path.join(worktreePublic, 'fonts'), 'dir')

  const expectedHash = sha256(wasmBytes)
  await copyProductionPublic(worktreePublic, rendererOut, { expectedWasmSha256: expectedHash })

  for (const rel of ['kernel/design_kernel_bg.wasm', 'fonts/NotoSansSC.ttf', 'fonts/roboto/Roboto-Variable.ttf']) {
    const info = await lstat(path.join(rendererOut, rel))
    assert.equal(info.isSymbolicLink(), false, `${rel} must be materialized as a regular file`)
    assert.equal(info.isFile(), true)
  }

  const wasmResolved = await resourcePath(rendererOut, `design-app://app/kernel/design_kernel_bg.wasm?v=${expectedHash}`)
  assert.deepEqual(await readFile(wasmResolved), wasmBytes)
  const fontResolved = await resourcePath(rendererOut, `design-app://app/fonts/NotoSansSC.ttf?v=${'a'.repeat(64)}`)
  assert.deepEqual(await readFile(fontResolved), fontBytes)

  // Fail-closed negative control: a direct symlink inside rendererOut pointing outside must still reject.
  await writeFile(path.join(root, 'outside-secret.wasm'), wasmBytes)
  await symlink(path.join(root, 'outside-secret.wasm'), path.join(rendererOut, 'kernel/escaped.wasm'))
  await assert.rejects(
    resourcePath(rendererOut, 'design-app://app/kernel/escaped.wasm'),
    /Resource outside renderer bundle/,
  )
})

test('copyProductionPublic materializes file symlinks, empty directories, and executable modes', async t => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-home-tree-')))
  t.after(() => rm(root, { recursive: true, force: true }))

  const publicDir = path.join(root, 'public')
  await mkdir(path.join(publicDir, 'empty'), { recursive: true })
  await writeFile(path.join(publicDir, 'target.txt'), 'target')
  await chmod(path.join(publicDir, 'target.txt'), 0o755)
  await symlink(path.join(publicDir, 'target.txt'), path.join(publicDir, 'linked.txt'))
  await copyProductionPublic(publicDir, path.join(root, 'out'))

  const linked = path.join(root, 'out/linked.txt')
  assert.equal((await lstat(linked)).isSymbolicLink(), false)
  assert.equal((await lstat(linked)).isFile(), true)
  const expectedMode = process.platform === 'win32' ? (await stat(path.join(publicDir, 'target.txt'))).mode & 0o777 : 0o755
  assert.equal((await stat(linked)).mode & 0o777, expectedMode)
  assert.equal(await readFile(linked, 'utf8'), 'target')
  const empty = await lstat(path.join(root, 'out/empty'))
  assert.equal(empty.isSymbolicLink(), false)
  assert.equal(empty.isDirectory(), true)
})

test('productionPublicAssets fails closed when requireWasm is enabled and public kernel WASM is missing', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'futureox-require-wasm-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const clientRoot = path.join(root, 'frontend/design-client')
  const publicDir = path.join(clientRoot, 'public')
  await mkdir(publicDir, { recursive: true })

  const plugin = productionPublicAssets({ expectedWasmSha256: undefined, requireWasm: true })
  plugin.configResolved({ root: clientRoot, publicDir, build: { outDir: 'dist' } })
  await assert.rejects(plugin.writeBundle(), /Missing or unverified public kernel WASM/)
})

test('devKernelWasmFallback serves generated kernel WASM in Vite serve mode only when public WASM is absent', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'futureox-dev-wasm-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const publicDir = path.join(root, 'public')
  const generatedDir = path.join(root, 'src/generated/design-kernel')
  await mkdir(publicDir, { recursive: true })
  assert.equal(await resolveDevKernelWasm(publicDir, root), null)

  await mkdir(generatedDir, { recursive: true })
  await writeFile(path.join(generatedDir, 'design_kernel_bg.wasm'), wasmBytes)
  assert.deepEqual(await resolveDevKernelWasm(publicDir, root), wasmBytes)

  let middleware
  const plugin = devKernelWasmFallback()
  plugin.configResolved({ root, publicDir })
  plugin.configureServer({ middlewares: { use(fn) { middleware = fn } } })

  const callMiddleware = (method, url) => new Promise((resolve, reject) => {
    const headers = new Map()
    const res = {
      statusCode: 200,
      setHeader: (k, v) => headers.set(k.toLowerCase(), v),
      end: body => resolve({ handled: true, status: res.statusCode, headers, body }),
    }
    middleware({ method, url }, res, err => (err ? reject(err) : resolve({ handled: false })))
  })

  const unrelated = await callMiddleware('GET', '/fonts/NotoSansSC.ttf')
  assert.equal(unrelated.handled, false)

  const hit = await callMiddleware('GET', '/kernel/design_kernel_bg.wasm?v=dev')
  assert.equal(hit.handled, true)
  assert.equal(hit.status, 200)
  assert.equal(hit.headers.get('content-type'), 'application/wasm')
  assert.deepEqual(hit.body, wasmBytes)

  // Once public/kernel/design_kernel_bg.wasm exists, fallback yields to Vite's normal public asset serving.
  await mkdir(path.join(publicDir, 'kernel'), { recursive: true })
  await writeFile(path.join(publicDir, 'kernel/design_kernel_bg.wasm'), wasmBytes)
  assert.equal(await resolveDevKernelWasm(publicDir, root), null)
  const yielded = await callMiddleware('GET', '/kernel/design_kernel_bg.wasm')
  assert.equal(yielded.handled, false)
})

test('stageRendererBuild atomically swaps complete renderer builds and preserves previous valid bundle on failure', async t => {
  const outputDir = await mkdtemp(path.join(os.tmpdir(), 'futureox-stage-renderer-'))
  t.after(() => rm(outputDir, { recursive: true, force: true }))

  await stageRendererBuild(outputDir, async stageDir => {
    await populateMinimalRenderer(stageDir, { 'index.html': '<!doctype html><title>v1</title>\n' })
  })
  await assertCompleteRendererOutput(path.join(outputDir, 'renderer'))
  assert.match(await readFile(path.join(outputDir, 'renderer/index.html'), 'utf8'), /v1/)

  // Partial build missing kernel WASM or font must fail closed and leave v1 untouched.
  for (const missing of REQUIRED_RENDERER_ASSETS) {
    await assert.rejects(
      stageRendererBuild(outputDir, async stageDir => {
        await populateMinimalRenderer(stageDir, {
          'index.html': '<!doctype html><title>broken</title>\n',
          [missing]: null,
        })
      }),
      /Incomplete renderer output/,
    )
    assert.match(await readFile(path.join(outputDir, 'renderer/index.html'), 'utf8'), /v1/)
    await assertCompleteRendererOutput(path.join(outputDir, 'renderer'))
  }

  // Interrupted build throwing mid-execution must also preserve v1 and clean up staging directories.
  await assert.rejects(
    stageRendererBuild(outputDir, async stageDir => {
      await populateMinimalRenderer(stageDir, { 'index.html': '<!doctype html><title>interrupted</title>\n' })
      throw new Error('Simulated build interruption')
    }),
    /Simulated build interruption/,
  )
  assert.match(await readFile(path.join(outputDir, 'renderer/index.html'), 'utf8'), /v1/)

  // Next complete build atomically replaces v1 with v2.
  await stageRendererBuild(outputDir, async stageDir => {
    await populateMinimalRenderer(stageDir, { 'index.html': '<!doctype html><title>v2</title>\n' })
  })
  assert.match(await readFile(path.join(outputDir, 'renderer/index.html'), 'utf8'), /v2/)
})

test('prototype window protocol serves nested bundled fonts and rejects path traversal', async t => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-proto-fonts-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const renderer = path.join(root, 'renderer')
  await populateMinimalRenderer(renderer, {
    'fonts/roboto/Roboto-Variable.ttf': fontBytes,
    'fonts/poppins/v2.000/Poppins-Regular.ttf': fontBytes,
  })

  let protocolHandler
  const host = createPrototypeWindow({
    root: renderer,
    mime: { '.html': 'text/html; charset=utf-8', '.ttf': 'font/ttf', '.wasm': 'application/wasm' },
    session: {
      fromPartition: () => ({
        setPermissionCheckHandler() {},
        setPermissionRequestHandler() {},
        on() {},
        webRequest: { onBeforeRequest() {} },
        protocol: { handle(_scheme, fn) { protocolHandler = fn } },
      }),
    },
    ipcMain: { handle() {} },
    BrowserWindow: class extends EventEmitter {
      constructor() {
        super()
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {},
          send() {},
          setIgnoreMenuShortcuts() {},
          setWindowOpenHandler() {},
        })
      }
      isDestroyed() { return false }
      isMinimized() { return false }
      loadURL(url) { this.webContents.mainFrame.url = url }
      show() {}
      destroy() {}
    },
    getWindow: () => ({ isDestroyed: () => false, show() {}, webContents: { mainFrame: { url: APP_URL }, send() {} } }),
    isSketch: () => true,
  })

  await host.open({
    owner: randomUUID(),
    revision: 1,
    page: 'p1',
    start: 'f1',
    selection: 'f1',
    follow: true,
    floating: false,
    locale: 'zh-CN',
    snapshot: '{}',
  })

  for (const assetUrl of [
    'design-app://app/fonts/NotoSansSC.ttf',
    `design-app://app/fonts/roboto/Roboto-Variable.ttf?v=${'b'.repeat(64)}`,
    `design-app://app/fonts/poppins/v2.000/Poppins-Regular.ttf?v=${'c'.repeat(64)}`,
    `design-app://app/kernel/design_kernel_bg.wasm?v=${'d'.repeat(64)}`,
  ]) {
    const res = await protocolHandler(new Request(assetUrl))
    assert.equal(res.status, 200, assetUrl)
  }

  for (const deniedUrl of [
    'design-app://app/fonts/../index.html',
    'design-app://app/index.html',
  ]) {
    const res = await protocolHandler(new Request(deniedUrl))
    assert.equal(res.status, 403, deniedUrl)
  }
})

test('a failed typecheck joins the renderer writer before cleanup and keeps the previous build', async t => {
  const output = await mkdtemp(path.join(os.tmpdir(), 'futureox-checked-renderer-'))
  t.after(() => rm(output, { recursive: true, force: true }))
  await stageRendererBuild(output, dir => populateMinimalRenderer(dir, { 'index.html': 'previous' }))
  const writing = Promise.withResolvers()
  const release = Promise.withResolvers()
  const failure = new Error('typecheck failed')
  let stage, finished = false
  const job = stageCheckedRenderer(output, async () => {
    await writing.promise
    throw failure
  }, async dir => {
    stage = dir
    writing.resolve()
    await release.promise
    await populateMinimalRenderer(dir, { 'index.html': 'must not publish' })
    finished = true
  })
  const rejected = assert.rejects(job, error => error === failure)
  await writing.promise
  await new Promise(resolve => setImmediate(resolve))
  release.resolve()
  await rejected
  assert.equal(finished, true)
  await assert.rejects(lstat(stage), { code: 'ENOENT' })
  assert.equal(await readFile(path.join(output, 'renderer/index.html'), 'utf8'), 'previous')
})
