import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { verifyCompanionDirectory, writePublishedNoticeSet } from '../scripts/release-notice-companion.mjs'

test('verifies a shared detached text once and detects changed bytes or an unrelated path', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-notice-copy-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'notices'))
  const bytes = Buffer.from('Source-specific attribution fixture\n')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const ref = { path: 'notices/' + sha256, sha256, bytes: bytes.length }
  const index = {
    schema: 1,
    platforms: {
      test: {
        components: [{ supplemental: { notices: [ref] } }, { supplemental: { notices: [ref] } }],
        unexpectedFiles: [],
      },
    },
  }
  const write = () => writeFile(path.join(root, 'index.json'), JSON.stringify(index))
  await write()
  await writeFile(path.join(root, ref.path), bytes)
  assert.equal(verifyCompanionDirectory(root).texts, 1)
  await writeFile(path.join(root, ref.path), Buffer.alloc(bytes.length))
  assert.throws(() => verifyCompanionDirectory(root), /checksum mismatch/)
  ref.path = 'some-other-path'
  await write()
  assert.throws(() => verifyCompanionDirectory(root), /Invalid notice reference/)
})

test('a missing platform or an existing output cannot produce a release-wide receipt', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-notice-set-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const verificationFile = path.join(root, 'verification.json')
  await writeFile(verificationFile, JSON.stringify({ packages: { 'linux-x64': {}, 'win32-x64': {} } }))
  const options = {
    verificationFile,
    sourceRoot: root,
    installerDir: root,
    releaseDirs: ['one'],
    output: root,
  }
  assert.throws(() => writePublishedNoticeSet(options), /one extracted package per/)
  assert.throws(
    () => writePublishedNoticeSet({ ...options, releaseDirs: ['one', 'two'] }),
    /new output directory/,
  )
})
