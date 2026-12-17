import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../scripts/check-host-syntax.mjs', import.meta.url))

test('host syntax gate validates the repository host modules', () => {
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /^PASSED: \d+ host modules /)
})

test('host syntax gate accepts ESM and CommonJS host syntax and rejects a broken module', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'futureox-host-syntax-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'scripts'))
  await mkdir(path.join(root, 'src'))
  const copied = path.join(root, 'scripts/check-host-syntax.mjs')
  await copyFile(script, copied)
  await writeFile(path.join(root, 'src', 'module.mjs'), 'export const value = await Promise.resolve(1)\n')
  await writeFile(path.join(root, 'src', 'legacy.cjs'), '#!/usr/bin/env node\nmodule.exports = 1\n')
  const valid = spawnSync(process.execPath, [copied], { encoding: 'utf8' })
  assert.equal(valid.status, 0, valid.stderr)
  assert.match(valid.stdout, /^PASSED: 3 host modules /)

  await writeFile(path.join(root, 'src', 'broken.mjs'), 'export const broken =\n')
  const broken = spawnSync(process.execPath, [copied], { encoding: 'utf8' })
  assert.equal(broken.status, 1)
  assert.match(broken.stderr, /\[syntax\] src\/broken\.mjs: /)
  assert.match(broken.stderr, /FAILED: 1 host module\(s\) with syntax errors/)
})
