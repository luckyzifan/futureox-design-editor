import assert from 'node:assert/strict'
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { watchSourceFile } from '../src/source-file-watch.mjs'

test('Windows watches only the granted name across case changes, UNC and ambiguous events', () => {
  const folder = '\\\\server\\share\\项目'
  let calls = 0
  const watcher = {}
  const observe = (target, options, changed) => {
    assert.equal(target, folder)
    assert.deepEqual(options, { persistent: false })
    changed('rename', '画布.fd.tmp')
    changed('change', 'other.fd')
    assert.equal(calls, 0)
    changed('rename', '画布.FD')
    changed('change', Buffer.from('画布.fd'))
    changed('rename', null)
    assert.equal(calls, 3)
    return watcher
  }
  assert.equal(watchSourceFile(folder + '\\画布.fd', () => calls++, 'win32', observe), watcher)
})

test('Windows receives subsequent atomic replacements of the same file', { skip: process.platform !== 'win32' }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'source-watch-'))
  const file = path.join(root, '新设计.fd')
  const temp = file + '.tmp'
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(file, 'original')
  let notify
  const watcher = watchSourceFile(file, () => notify?.())
  try {
    for (const value of ['first', 'second', 'third']) {
      await writeFile(temp, value)
      let timer
      const event = new Promise((resolve, reject) => {
        notify = resolve
        timer = setTimeout(() => reject(Error('Missing replacement notification')), 5000)
      })
      try { await Promise.all([event, rename(temp, file)]) }
      finally { clearTimeout(timer); notify = undefined }
    }
  } finally { watcher.close() }
})
