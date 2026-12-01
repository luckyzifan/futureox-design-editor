import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { hashPackageIdentity } from '../scripts/release-package-resources.mjs'
import { portableWindowsBundleRoot, stageWindowsSidecarCandidate } from '../scripts/release-windows-zip.mjs'

test('portable archive inspection requires one unambiguous Windows file tree', () => {
  const rows = ['futureox-win/', 'futureox-win/futureox-desgin.exe', 'futureox-win/resources/app.asar']
  assert.equal(portableWindowsBundleRoot(rows, ['drwx', '-rwx', '-rw-']), 'futureox-win')
  assert.throws(() => portableWindowsBundleRoot([...rows, 'another/'], ['drwx','-rwx','-rw-','drwx']), /one distribution directory/)
  assert.throws(() => portableWindowsBundleRoot([...rows, rows[2].toUpperCase()], ['drwx','-rwx','-rw-','-rw-']), /Duplicate/)
  assert.throws(() => portableWindowsBundleRoot(rows, ['drwx','lrwx','-rw-']), /regular files and directories/)
})

test('the candidate replaces only its own sidecar and retains both tree identities', async t => {
  const output = await mkdtemp(path.join(tmpdir(), 'futureox-candidate-'))
  t.after(() => rm(output, { recursive: true, force: true }))
  const directory = path.join(output, 'published')
  const resources = path.join(directory, 'resources')
  const executable = path.join(directory, 'futureox-desgin.exe')
  const sidecar = path.join('sidecar', 'futureox-design-desktop-backend.exe')
  await mkdir(path.join(resources, 'sidecar'), { recursive: true })
  await writeFile(executable, 'published executable')
  await writeFile(path.join(resources, sidecar), 'published backend')
  const replacement = path.join(output, 'private-backend.exe')
  await writeFile(replacement, 'candidate backend')
  const published = { directory, resources, executable, tree: hashPackageIdentity(directory), zipSha256: 'a'.repeat(64) }
  const staged = await stageWindowsSidecarCandidate(published, replacement, output)
  assert.equal(hashPackageIdentity(directory).sha256, published.tree.sha256)
  assert.notEqual(staged.candidate.candidateTreeSha256, published.tree.sha256)
  assert.equal(await readFile(path.join(staged.resources, sidecar), 'utf8'), 'candidate backend')
  assert.equal(await readFile(staged.executable, 'utf8'), 'published executable')
})
