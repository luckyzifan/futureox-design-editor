import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, readFile, open, stat, readdir, rm, rename, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { installSidecar, installSidecarLink, replaceMapped, renameWithRetry } from '../scripts/install-sidecar.mjs'

const WINDOWS = process.platform === 'win32'

async function scratch(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'forma-install-'))
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => {}))
  return root
}

function coded(code, message = code) {
  return Object.assign(new Error(message), { code })
}

test('installing a sidecar replaces the file and leaves no staging residue', async (t) => {
  const root = await scratch(t)
  const source = path.join(root, 'source'), target = path.join(root, 'backend')
  await writeFile(source, 'new executable')
  await writeFile(target, 'running executable')
  const before = await stat(target)
  await installSidecar(source, target)
  assert.equal(await readFile(target, 'utf8'), 'new executable')
  if (!WINDOWS) {
    assert.notEqual((await stat(target)).ino, before.ino)
    assert.equal((await stat(target)).mode & 0o777, 0o755)
  }
  assert.deepEqual((await readdir(root)).sort(), ['backend', 'source'])
})

test('installing a sidecar preserves an executable another handle already opened', async (t) => {
  const root = await scratch(t)
  const source = path.join(root, 'source'), target = path.join(root, 'backend')
  let old
  try {
    await writeFile(source, 'new executable')
    await writeFile(target, 'running executable')
    const before = await stat(target)
    old = await open(target, 'r')
    await installSidecar(source, target)
    assert.equal(await readFile(target, 'utf8'), 'new executable')
    // The holder keeps its own mapping; only the directory entry changed.
    assert.equal(await old.readFile('utf8'), 'running executable')
    if (!WINDOWS) {
      assert.notEqual((await stat(target)).ino, before.ino)
      assert.equal((await stat(target)).mode & 0o777, 0o755)
    }
    assert.deepEqual((await readdir(root)).sort(), ['backend', 'source'])
  } finally {
    await old?.close()
  }
})

test('an install that cannot overwrite in place moves the old file aside', { skip: WINDOWS ? false : 'only Windows refuses the in-place rename of a read-only or mapped file' }, async (t) => {
  const root = await scratch(t)
  const source = path.join(root, 'source'), target = path.join(root, 'backend')
  await writeFile(source, 'new executable')
  await writeFile(target, 'running executable')
  // The read-only attribute makes the in-place rename fail with EPERM, exactly
  // like a mapped image does, without needing a second process.
  await chmod(target, 0o444)
  await installSidecar(source, target)
  assert.equal(await readFile(target, 'utf8'), 'new executable')
  assert.deepEqual((await readdir(root)).sort(), ['backend', 'source'])
})

test('a later install preserves an aside that may belong to another build', async (t) => {
  const root = await scratch(t)
  const source = path.join(root, 'source'), target = path.join(root, 'backend')
  await writeFile(source, 'new executable')
  await writeFile(target, 'running executable')
  const aside = path.join(root, '.backend.old-stale')
  await writeFile(aside, 'previous executable')
  await installSidecar(source, target)
  assert.equal(await readFile(target, 'utf8'), 'new executable')
  assert.equal(await readFile(aside, 'utf8'), 'previous executable')
})

test('transient rename failures are retried within the bounded budget', async () => {
  let calls = 0
  const flaky = async () => {
    calls += 1
    if (calls < 3) throw coded('EBUSY')
  }
  await renameWithRetry('from', 'to', { rename: flaky, pause: async () => {} })
  assert.equal(calls, 3)

  calls = 0
  await assert.rejects(
    renameWithRetry('from', 'to', { rename: async () => { calls += 1; throw coded('EPERM') }, pause: async () => {} }),
    { code: 'EPERM' },
  )
  assert.equal(calls, 3, 'gives up after three attempts')

  calls = 0
  await assert.rejects(
    renameWithRetry('from', 'to', { rename: async () => { calls += 1; throw coded('ENOENT') }, pause: async () => {} }),
    { code: 'ENOENT' },
  )
  assert.equal(calls, 1, 'a genuine failure is not retried')
})

test('the rename-aside step restores the previous file when the new one cannot land', async (t) => {
  const root = await scratch(t)
  const destination = path.join(root, 'backend'), staged = path.join(root, '.backend.staging')
  await writeFile(destination, 'running executable')
  await writeFile(staged, 'new executable')
  await assert.rejects(
    replaceMapped({
      destination,
      staged,
      aside: path.join(root, '.backend.old-test'),
      rename: async (from, to) => {
        if (from === staged) throw coded('EPERM')
        await rename(from, to)
      },
      remove: async (file) => rm(file, { force: true }),
    }),
    (error) => {
      assert.equal(error.code, 'SIDECAR_REPLACE_FAILED')
      assert.equal(error.restored, true)
      assert.equal(error.destination, destination)
      assert.equal(error.staged, staged)
      assert.equal(error.aside, path.join(root, '.backend.old-test'))
      return true
    },
  )
  assert.equal(await readFile(destination, 'utf8'), 'running executable')
  assert.deepEqual((await readdir(root)).sort(), ['.backend.staging', 'backend'])
})

test('a destination that cannot even be moved aside fails closed', async (t) => {
  const root = await scratch(t)
  const destination = path.join(root, 'backend'), staged = path.join(root, '.backend.staging')
  const aside = path.join(root, '.backend.old-test')
  await writeFile(destination, 'running executable')
  await writeFile(staged, 'new executable')
  await assert.rejects(
    replaceMapped({
      destination,
      staged,
      aside,
      rename: async (from, to) => {
        if (from === destination) throw coded('EACCES', 'destination is held without delete sharing')
        await rename(from, to)
      },
      remove: async (file) => rm(file, { force: true }),
    }),
    (error) => {
      assert.equal(error.code, 'SIDECAR_REPLACE_BLOCKED')
      assert.equal(error.destination, destination)
      assert.equal(error.aside, aside)
      assert.equal(error.cause.code, 'EACCES')
      assert.match(error.message, /Close the running application/)
      return true
    },
  )
  // Nothing moved: the running file is untouched and the staged copy is left
  // for the caller to discard (installSidecar does so in its finally block).
  assert.equal(await readFile(destination, 'utf8'), 'running executable')
  assert.equal(await readFile(staged, 'utf8'), 'new executable')
  assert.deepEqual((await readdir(root)).sort(), ['.backend.staging', 'backend'])
})

test('a failed swap does not replace a sidecar another build published', async t => {
  const root = await scratch(t)
  const destination = path.join(root, 'backend')
  const staged = path.join(root, '.backend.staging')
  const aside = path.join(root, '.backend.old-test')
  await writeFile(destination, 'previous executable')
  await writeFile(staged, 'staged executable')
  await assert.rejects(replaceMapped({
    destination, staged, aside,
    rename: async (from, to) => {
      if (from !== staged) return rename(from, to)
      await writeFile(destination, 'concurrent executable', { flag: 'wx' })
      throw coded('EPERM')
    },
  }), { code: 'SIDECAR_REPLACE_FAILED', restored: false })
  assert.equal(await readFile(destination, 'utf8'), 'concurrent executable')
  assert.equal(await readFile(aside, 'utf8'), 'previous executable')
})

test('an aside that cannot be deleted after a successful install is reported, not fatal', async (t) => {
  const root = await scratch(t)
  const destination = path.join(root, 'backend'), staged = path.join(root, '.backend.staging')
  await writeFile(destination, 'running executable')
  await writeFile(staged, 'new executable')
  const warned = []
  const aside = await replaceMapped({
    destination,
    staged,
    aside: path.join(root, '.backend.old-test'),
    rename: (from, to) => renameWithRetry(from, to, { pause: async () => {} }),
    remove: async () => { throw coded('EPERM', 'still mapped') },
    warn: (message) => warned.push(message),
  })
  assert.equal(await readFile(destination, 'utf8'), 'new executable')
  assert.equal(warned.length, 1)
  assert.match(warned[0], /\.backend\.old-test/)
  assert.deepEqual((await readdir(root)).sort(), ['.backend.old-test', 'backend'])
  assert.equal(aside, path.join(root, '.backend.old-test'))
})

test('installSidecarLink hardlinks multi-call role aliases to the primary sidecar and falls back cleanly on EXDEV', async (t) => {
  const root = await scratch(t)
  const source = path.join(root, 'source')
  const primary = path.join(root, 'futureox-design-desktop-backend')
  const alias = path.join(root, 'design-render')
  const fallbackAlias = path.join(root, 'design-prepare')
  await writeFile(source, 'multi-call binary')
  await installSidecar(source, primary, { expectedArch: null })

  const linked = await installSidecarLink(primary, alias, { expectedArch: null })
  assert.equal(linked.linked, true)
  assert.equal(await readFile(alias, 'utf8'), 'multi-call binary')
  if (!WINDOWS) {
    assert.equal((await stat(alias)).ino, (await stat(primary)).ino)
    assert.equal((await stat(alias)).nlink, 2)
  }

  const copied = await installSidecarLink(primary, fallbackAlias, {
    expectedArch: null,
    linkFile: async () => { throw coded('EXDEV', 'cross-device link') },
  })
  assert.equal(copied.linked, false)
  assert.equal(await readFile(fallbackAlias, 'utf8'), 'multi-call binary')
  if (!WINDOWS) {
    assert.notEqual((await stat(fallbackAlias)).ino, (await stat(primary)).ino)
    assert.equal((await stat(fallbackAlias)).mode & 0o777, 0o755)
  }
})
