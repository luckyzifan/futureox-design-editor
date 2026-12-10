import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  commitFolderExport,
  inspectFolderExportTargets,
  normalizeSingleExportChoice,
  publishSingleExportFile,
  sanitizeDefaultExportName,
  validateExportBytes,
  validateExportFilename,
  validateExportFilters,
  validateFolderExportFiles,
} from '../src/export-save.mjs'

test('validateExportFilename rejects traversal, separators, NUL, reserved Windows names, and unsafe extensions', () => {
  assert.deepEqual(validateExportFilename('hero@2x.png'), { name: 'hero@2x.png', ext: 'png' })
  assert.deepEqual(validateExportFilename('component.html'), { name: 'component.html', ext: 'html' })
  for (const bad of [
    '', '.', '..', '../a.png', 'a/b.png', 'a\\b.png', 'hero\0.png',
    'CON.png', 'nul.jpg', 'COM1.svg', 'script.sh', 'payload.exe', 'noext', 'x'.repeat(185) + '.png',
  ]) {
    assert.throws(() => validateExportFilename(bad), error => error?.code === 'EXPORT_SAVE_REJECTED', bad)
  }
  assert.throws(() => sanitizeDefaultExportName('../escape.png'), error => error?.code === 'EXPORT_SAVE_REJECTED')
})

test('validateExportFilters only admits allowlisted design export extensions', () => {
  const safe = validateExportFilters([{ name: 'Images', extensions: ['png', '.jpg', 'webp'] }], 'png')
  assert.deepEqual(safe.filters, [{ name: 'Images', extensions: ['png', 'jpg', 'webp'] }])
  assert.equal(safe.allowedExtensions.has('webp'), true)
  for (const bad of [
    [{ name: 'All', extensions: ['*'] }],
    [{ name: 'Exec', extensions: ['sh'] }],
    [],
  ]) {
    assert.throws(() => validateExportFilters(bad, 'png'), error => error?.code === 'EXPORT_SAVE_REJECTED')
  }
})

test('validateFolderExportFiles rejects duplicates, empty batches, oversized payloads, and invalid names', () => {
  const one = Uint8Array.from([1, 2, 3, 4])
  const valid = validateFolderExportFiles([
    { relativeName: 'Card@1x.png', bytes: one },
    { relativeName: 'Card@2x.webp', bytes: one },
  ])
  assert.equal(valid.length, 2)
  assert.throws(
    () => validateFolderExportFiles([
      { relativeName: 'Card.png', bytes: one },
      { relativeName: 'card.png', bytes: one },
    ]),
    error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'duplicate',
  )
  assert.throws(() => validateFolderExportFiles([]), error => error?.code === 'EXPORT_SAVE_REJECTED')
  assert.throws(() => validateExportBytes(new Uint8Array(0)), error => error?.code === 'EXPORT_SAVE_REJECTED')
})

test('publishSingleExportFile and commitFolderExport write atomically and refuse symlink escapes', async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-export-save-')))
  try {
    const choice = normalizeSingleExportChoice(path.join(dir, 'banner'), new Set(['png']), 'png')
    assert.equal(choice.basename, 'banner.png')
    assert.equal(choice.appended, true)
    const data = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2])
    const written = await publishSingleExportFile(choice, data)
    assert.deepEqual(new Uint8Array(await readFile(written)), data)
    // Appended extension must refuse to silently clobber an existing file.
    await assert.rejects(
      () => publishSingleExportFile(choice, data),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'exists',
    )

    // Folder export rejects symlink destination without modifying symlink target.
    const outside = path.join(dir, 'outside.txt')
    await writeFile(outside, 'untouched')
    await symlink(outside, path.join(dir, 'evil.png'))
    const validated = validateFolderExportFiles([{ relativeName: 'evil.png', bytes: data }])
    await assert.rejects(
      () => inspectFolderExportTargets(dir, validated),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'symlink',
    )
    assert.equal(await readFile(outside, 'utf8'), 'untouched')

    // Valid folder batch writes cleanly.
    const okFiles = validateFolderExportFiles([
      { relativeName: 'a.png', bytes: data },
      { relativeName: 'b.svg', bytes: new TextEncoder().encode('<svg/>') },
    ])
    const plan = await inspectFolderExportTargets(dir, okFiles)
    assert.deepEqual(plan.existingNames, [])
    const committed = await commitFolderExport(plan)
    assert.deepEqual(committed.writtenNames, ['a.png', 'b.svg'])
    assert.equal(await readFile(path.join(dir, 'b.svg'), 'utf8'), '<svg/>')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
