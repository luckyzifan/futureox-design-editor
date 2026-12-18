import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPOSITORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// A throwaway package: a script that reports what isMainScript says about
// itself and about the helper it imports, next to a script that only imports it.
async function createFixture(t) {
  // mkdtemp returns the symlinked spelling of the system temp directory on
  // macOS. Resolve it, so the link created below is the only symlink on the path.
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'futureox-invoked-')))
  const link = `${dir}-link`
  t.after(async () => {
    await rm(link, { recursive: true, force: true })
    await rm(dir, { recursive: true, force: true })
  })
  await mkdir(path.join(dir, 'scripts', 'lib'), { recursive: true })
  await copyFile(path.join(REPOSITORY, 'scripts/lib/invoked.mjs'), path.join(dir, 'scripts', 'lib', 'invoked.mjs'))
  await writeFile(
    path.join(dir, 'scripts', 'probe.mjs'),
    [
      "import { isMainScript } from './lib/invoked.mjs'",
      "console.log(JSON.stringify([isMainScript(import.meta.url), isMainScript(import.meta.resolve('./lib/invoked.mjs'))]))",
      '',
    ].join('\n'),
  )
  await writeFile(path.join(dir, 'scripts', 'importer.mjs'), "import './probe.mjs'\n")
  await symlink(dir, link, 'junction')
  const run = (...parts) => spawnSync(process.execPath, [path.join(...parts)], { encoding: 'utf8' })
  return { dir, link, run }
}

test('isMainScript is true for the script Node was asked to run, through a symlinked directory too', async t => {
  const { dir, link, run } = await createFixture(t)
  for (const root of [dir, link]) {
    const result = run(root, 'scripts', 'probe.mjs')
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), [true, false], root)
  }
})

test('isMainScript is false for a module that another script imported', async t => {
  const { dir, run } = await createFixture(t)
  const result = run(dir, 'scripts', 'importer.mjs')
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), [false, false])
})

test('isMainScript is false when the runtime was given no entry script', async t => {
  const { dir } = await createFixture(t)
  const helperUrl = pathToFileURL(path.join(dir, 'scripts', 'lib', 'invoked.mjs')).href
  const withoutEntry = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    `import { isMainScript } from ${JSON.stringify(helperUrl)}; console.log(isMainScript(${JSON.stringify(helperUrl)}))`,
  ], { encoding: 'utf8' })
  assert.equal(withoutEntry.status, 0, withoutEntry.stderr)
  assert.equal(withoutEntry.stdout.trim(), 'false')
})

test('negative control: the fixture reproduces the spelling mismatch that made the old comparison fail', async t => {
  const { dir, link } = await createFixture(t)
  await writeFile(
    path.join(dir, 'scripts', 'old.mjs'),
    [
      "import path from 'node:path'",
      "import { fileURLToPath } from 'node:url'",
      'console.log(process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))',
      '',
    ].join('\n'),
  )
  const run = root => spawnSync(process.execPath, [path.join(root, 'scripts', 'old.mjs')], { encoding: 'utf8' }).stdout.trim()
  assert.equal(run(dir), 'true', 'the old comparison works on the real path')
  assert.equal(run(link), 'false', 'and takes the script for a plain import through the link')
})
