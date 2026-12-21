import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function runBootstrapFixture(env) {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-bootstrap-'))
  try {
    const source = await readFile(path.join(desktop, 'src/bootstrap.mjs'), 'utf8')
    const bootstrap = source.replace("await import('./main.mjs')", "await import('./fixture-main.mjs')")
    assert.notEqual(bootstrap, source, 'bootstrap must dynamically import the host entry')
    await writeFile(path.join(root, 'bootstrap.mjs'), bootstrap)
    await writeFile(path.join(root, 'fixture-main.mjs'), `
import { getCompileCacheDir } from 'node:module'
process.stdout.write(JSON.stringify({
  status: process.env.NODE_COMPILE_CACHE ?? null,
  directory: getCompileCacheDir() ?? null,
}))
`)
    const childEnv = { ...process.env }
    delete childEnv.NODE_COMPILE_CACHE
    delete childEnv.NODE_DISABLE_COMPILE_CACHE
    const output = execFileSync(process.execPath, [path.join(root, 'bootstrap.mjs')], {
      encoding: 'utf8',
      env: { ...childEnv, ...env, TMPDIR: root },
    })
    return JSON.parse(output)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('desktop host bootstrap enables the compile cache before loading the entry graph', async () => {
  const metadata = JSON.parse(await readFile(path.join(desktop, 'package.json'), 'utf8'))
  assert.equal(metadata.main, 'src/bootstrap.mjs')
  const packager = await readFile(path.join(desktop, 'scripts/package.mjs'), 'utf8')
  assert.match(packager, /main: 'src\/bootstrap\.mjs'/)
  const result = await runBootstrapFixture({})
  assert.ok(result.directory)
  assert.ok(result.directory.startsWith(result.status + path.sep))
})

test('desktop host bootstrap keeps an explicit compile cache directory and honors the disable switch', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-bootstrap-cache-'))
  try {
    const explicitDirectory = path.join(root, 'explicit')
    const explicit = await runBootstrapFixture({ NODE_COMPILE_CACHE: explicitDirectory })
    assert.equal(explicit.status, explicitDirectory)
    assert.ok(explicit.directory.startsWith(explicitDirectory + path.sep))

    const disabled = await runBootstrapFixture({ NODE_DISABLE_COMPILE_CACHE: '1' })
    assert.equal(disabled.status, null)
    assert.equal(disabled.directory, null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
