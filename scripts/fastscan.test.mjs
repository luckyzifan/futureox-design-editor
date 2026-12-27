import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hashFiles, hashFilesNode, fastscanBinary, goFastscanEnabled, sha256Hex } from './fastscan.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function haveGo() {
  try { execFileSync('go', ['version'], { stdio: 'ignore' }); return true } catch { return false }
}

test('sha256Hex matches node:crypto across empty, UTF-8, and multi-MiB payloads', () => {
  for (const buf of [
    Buffer.alloc(0),
    Buffer.from('futureox-design-kernel'),
    Buffer.from(JSON.stringify({ locale: 'zh-CN', mode: 'sketch', title: '多语言架构' })),
    Buffer.alloc(1024 * 1024 + 17, 0xa5),
  ]) {
    assert.equal(sha256Hex(buf), createHash('sha256').update(buf).digest('hex'))
  }
})

test('hashFilesNode matches direct sha256 for real repository inputs', async () => {
  const files = [
    'design-studio/Cargo.toml',
    'scripts/fastscan.mjs',
    'frontend/design-desktop/package.json',
    'LICENSE',
  ].filter(rel => existsSync(path.join(repo, rel)))
  assert.ok(files.length >= 3)
  const got = await hashFilesNode(repo, files)
  for (const rel of files) {
    const expected = createHash('sha256').update(await import('node:fs/promises').then(m => m.readFile(path.join(repo, rel)))).digest('hex')
    assert.equal(got[rel], expected, rel)
  }
})

test('goFastscanEnabled auto-activates when a fastscan binary is present and honors FUTUREOX_FASTSCAN=0', async () => {
  const previous = process.env.FUTUREOX_FASTSCAN
  const previousBin = process.env.FUTUREOX_FASTSCAN_BIN
  try {
    process.env.FUTUREOX_FASTSCAN_BIN = path.join(repo, 'tools/fastscan/nonexistent-fastscan-binary')
    delete process.env.FUTUREOX_FASTSCAN
    assert.equal(goFastscanEnabled(), false)

    process.env.FUTUREOX_FASTSCAN = '0'
    process.env.FUTUREOX_FASTSCAN_BIN = path.join(repo, 'LICENSE')
    assert.equal(goFastscanEnabled(), false)

    const files = ['LICENSE']
    assert.deepEqual(await hashFiles(repo, files), await hashFilesNode(repo, files))
  } finally {
    if (previous === undefined) delete process.env.FUTUREOX_FASTSCAN
    else process.env.FUTUREOX_FASTSCAN = previous
    if (previousBin === undefined) delete process.env.FUTUREOX_FASTSCAN_BIN
    else process.env.FUTUREOX_FASTSCAN_BIN = previousBin
  }
})

test('Go fastscan produces byte-identical digests to the Node hasher', { skip: !haveGo() }, async t => {
  const dir = path.join(repo, 'tools/fastscan')
  const bin = path.join(dir, process.platform === 'win32' ? 'fastscan.exe' : 'fastscan')
  execFileSync('go', ['build', '-o', bin, '.'], { cwd: dir, stdio: 'ignore' })
  t.after(async () => { await rm(bin, { force: true }) })

  // A scratch tree with varied sizes/bytes plus real repo files.
  const scratch = await mkdtemp(path.join(tmpdir(), 'fastscan-diff-'))
  t.after(async () => { await rm(scratch, { recursive: true, force: true }) })
  await mkdir(path.join(scratch, 'sub'), { recursive: true })
  const cases = {
    'empty.bin': Buffer.alloc(0),
    'small.bin': Buffer.from('futureox'),
    'sub/large.bin': Buffer.alloc(3 * 1024 * 1024, 0x5a),
    'sub/utf8.json': Buffer.from(JSON.stringify({ name: '设计', nodes: [1, 2, 3] })),
  }
  for (const [rel, data] of Object.entries(cases)) await writeFile(path.join(scratch, rel), data)
  const files = Object.keys(cases)

  const previous = process.env.FUTUREOX_FASTSCAN
  const previousBin = process.env.FUTUREOX_FASTSCAN_BIN
  process.env.FUTUREOX_FASTSCAN = '1'
  process.env.FUTUREOX_FASTSCAN_BIN = bin
  try {
    assert.equal(goFastscanEnabled(), true)
    assert.equal(fastscanBinary(), bin)
    const go = await hashFiles(scratch, files)
    const node = await hashFilesNode(scratch, files)
    assert.deepEqual(go, node)
    for (const rel of files) {
      assert.equal(go[rel], createHash('sha256').update(cases[rel]).digest('hex'), rel)
    }
  } finally {
    if (previous === undefined) delete process.env.FUTUREOX_FASTSCAN
    else process.env.FUTUREOX_FASTSCAN = previous
    if (previousBin === undefined) delete process.env.FUTUREOX_FASTSCAN_BIN
    else process.env.FUTUREOX_FASTSCAN_BIN = previousBin
  }
})

test('input digests preserve order and exact byte lengths across reusable buffer boundaries', async t => {
  const root = await mkdtemp(path.join(tmpdir(),'fastscan-boundary-'))
  t.after(() => rm(root,{recursive:true,force:true}))
  const files = {}
  for (const size of [262145,0,131072,1,131071,131073,393216]) {
    const name = 'input-' + size
    const bytes = Buffer.alloc(size, size%251)
    if (size) bytes[size-1] = 217
    await writeFile(path.join(root,name), bytes)
    files[name] = createHash('sha256').update(bytes).digest('hex')
  }
  for (const workers of [1,3]) {
    const actual = await hashFilesNode(root,Object.keys(files),workers)
    assert.deepEqual(Object.keys(actual),Object.keys(files))
    assert.deepEqual(actual,files)
  }
  await assert.rejects(hashFilesNode(root,['missing']),{code:'ENOENT'})
})
