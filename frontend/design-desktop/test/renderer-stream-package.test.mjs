import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { rendererAsarOptions } from '../scripts/package-source.mjs'
import { STREAM_THRESHOLD_BYTES } from '../src/renderer-resources.mjs'

// Exercise the actual archive writer resolved by the project's Electron packager.
const require = createRequire(import.meta.url)
const packager = createRequire(require.resolve('@electron/packager'))
const { createPackageWithOptions, statFile, extractFile } = await import(pathToFileURL(packager.resolve('@electron/asar')))

test('#7886 only streamed renderer assets use unpacked storage, with identical bytes and logical paths', async t => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'renderer-stream-'))
  t.after(() => rm(tmp, { recursive: true, force: true }))
  const root = path.join(tmp, 'staging')
  const archive = path.join(tmp, 'app.asar')
  const big = Buffer.alloc(STREAM_THRESHOLD_BYTES, 81)
  async function add(file, data = big) {
    const full = path.join(root, file)
    await mkdir(path.dirname(full), { recursive:true })
    await writeFile(full, data)
  }
  const wasm = 'renderer/kernel/design_kernel_bg.wasm'
  const worker = 'renderer/assets/render-worker-abcdef12.js'
  const small = 'renderer/assets/small.js'
  const side = 'src/worker.js'
  const sourceMap = 'renderer/assets/big.js.map'
  await add(small,big.subarray(1))
  await add(side)
  await add(sourceMap)
  assert.deepEqual(rendererAsarOptions(root), {})
  await add(wasm)
  assert.equal(rendererAsarOptions(root).unpack, '**/'+wasm)
  await add(worker)
  await createPackageWithOptions(root, archive, rendererAsarOptions(root))
  for (const file of [wasm,worker]) {
    assert.equal(statFile(archive,path.normalize(file)).unpacked,true)
    assert.deepEqual(await readFile(path.join(archive+'.unpacked',file)), big)
    assert.deepEqual(extractFile(archive,path.normalize(file)),big)
  }
  for (const file of [side,small,sourceMap]) assert.notEqual(statFile(archive,path.normalize(file)).unpacked,true)
  await add('renderer/assets/untrusted[ab].js')
  assert.throws(() => rendererAsarOptions(root),/Unsupported filename/)
})
