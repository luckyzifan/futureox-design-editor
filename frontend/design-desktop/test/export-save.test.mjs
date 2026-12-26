import { promises } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  buildDragExportIcon,
  commitFolderExport,
  DEFAULT_MAX_DRAG_EXPORT_BATCHES,
  DRAG_EXPORT_BATCH_PREFIX,
  DRAG_EXPORT_DIR_NAME,
  inspectFolderExportTargets,
  isManagedDragExportBatchName,
  normalizeSingleExportChoice,
  publishSingleExportFile,
  sanitizeDefaultExportName,
  stageDragExportFiles,
  startValidatedExportDrag,
  validateDragExportFiles,
  validateExportBytes,
  validateExportContent,
  validateExportFilename,
  validateExportFilters,
  validateExportRelativePath,
  validateFolderExportFiles,
  VIDEO_EXPORT_MIME_TYPES,
} from '../src/export-save.mjs'

test('validateExportFilename rejects traversal, separators, NUL, reserved Windows names, and unsafe extensions', () => {
  assert.deepEqual(validateExportFilename('hero@2x.png'), { name: 'hero@2x.png', ext: 'png' })
  assert.deepEqual(validateExportFilename('component.html'), { name: 'component.html', ext: 'html' })
  assert.deepEqual(validateExportFilename('hero.avif'), { name: 'hero.avif', ext: 'avif' })
  assert.deepEqual(validateExportFilename('x'.repeat(176) + '.png'), { name: 'x'.repeat(176) + '.png', ext: 'png' })
  for (const bad of [
    '', '.', '..', '../a.png', 'a/b.png', 'a\\b.png', 'hero\0.png', 'Loading...state.png',
    'CON.png', 'nul.jpg', 'COM1.svg', 'script.sh', 'payload.exe', 'noext', 'x'.repeat(185) + '.png',
  ]) {
    assert.throws(() => validateExportFilename(bad), error => error?.code === 'EXPORT_SAVE_REJECTED', bad)
  }
  assert.throws(() => sanitizeDefaultExportName('../escape.png'), error => error?.code === 'EXPORT_SAVE_REJECTED')
  const avif = validateExportFilters([{ name: 'AVIF', extensions: ['.avif'] }], 'avif')
  assert.equal(avif.allowedExtensions.has('avif'), true)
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

test('validateFolderExportFiles admits safe relative subdirectories and rejects traversal and collisions', () => {
  const one = Uint8Array.from([1, 2, 3, 4])
  const nested = validateFolderExportFiles([
    { relativeName: 'mdpi/Icons/Home.png', bytes: one },
    { relativeName: 'drawable-xhdpi/Icon.avif', bytes: one },
  ])
  assert.deepEqual(nested.map(item => item.name), ['mdpi/Icons/Home.png', 'drawable-xhdpi/Icon.avif'])
  assert.deepEqual(validateExportRelativePath('res/drawable-xhdpi/icon.png'), {
    name: 'res/drawable-xhdpi/icon.png',
    ext: 'png',
  })
  for (const bad of [
    '', '.', '..', '/absolute.png', 'trailing/', '../escape.png', 'icons/../../escape.png',
    'icons//home.png', 'icons/./home.png', 'a..b/home.png', 'icons/Loading...state.png',
    'icons\\home.png', 'CON/home.png', 'icons/CON.png', 'icons/nul.jpg',
    'icons/' + 'x'.repeat(181) + '/home.png', 'icons/' + 'x'.repeat(177) + '.png',
    'a'.repeat(100) + '/' + 'b'.repeat(101) + '.png', 'icons/home.sh', 'icons/home.png/',
  ]) {
    assert.throws(() => validateExportRelativePath(bad), error => error?.code === 'EXPORT_SAVE_REJECTED', bad)
  }
  for (const duplicate of [
    [{ relativeName: 'Icons/Icon.png', bytes: one }, { relativeName: 'icons/icon.png', bytes: one }],
    [{ relativeName: 'Caf\u00e9.png', bytes: one }, { relativeName: 'Cafe\u0301.png', bytes: one }],
    [{ relativeName: 'icons.png', bytes: one }, { relativeName: 'icons.png/arrow.png', bytes: one }],
    [{ relativeName: 'icons/arrow.png', bytes: one }, { relativeName: 'icons.png', bytes: one }, { relativeName: 'ICONS.PNG/arrow.png', bytes: one }],
  ]) {
    assert.throws(
      () => validateFolderExportFiles(duplicate),
      error => error?.code === 'EXPORT_SAVE_REJECTED',
    )
  }
})

test('nested folder export creates subdirectories safely, reports existing paths, and refuses symlinked parents', async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-export-nested-')))
  const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-export-outside-')))
  try {
    const one = Uint8Array.from([1, 2, 3, 4])
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 5])
    const validated = validateFolderExportFiles([
      { relativeName: 'mdpi/Icons/Home.png', bytes: one },
      { relativeName: 'drawable-xhdpi/idle.webp', bytes },
    ])
    const inspection = await inspectFolderExportTargets(dir, validated)
    assert.deepEqual(inspection.existingNames, [])
    const committed = await commitFolderExport(inspection)
    assert.deepEqual(committed.writtenNames, ['mdpi/Icons/Home.png', 'drawable-xhdpi/idle.webp'])
    assert.deepEqual(new Uint8Array(await readFile(path.join(dir, 'mdpi', 'Icons', 'Home.png'))), one)
    assert.deepEqual(new Uint8Array(await readFile(path.join(dir, 'drawable-xhdpi', 'idle.webp'))), bytes)

    const second = await inspectFolderExportTargets(dir, validated)
    assert.deepEqual(second.existingNames, ['mdpi/Icons/Home.png', 'drawable-xhdpi/idle.webp'])

    await symlink(outside, path.join(dir, 'linked'))
    const linkedInspection = validateFolderExportFiles([{ relativeName: 'linked/escape.png', bytes: one }])
    await assert.rejects(
      () => inspectFolderExportTargets(dir, linkedInspection),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'symlink',
    )

    const raced = validateFolderExportFiles([{ relativeName: 'race/escape.png', bytes: one }])
    const racedInspection = await inspectFolderExportTargets(dir, raced)
    await symlink(outside, path.join(dir, 'race'))
    await assert.rejects(
      () => commitFolderExport(racedInspection),
      error => error?.code === 'EXPORT_SAVE_REJECTED',
    )
    assert.deepEqual(await readdir(outside), [])
  } finally {
    await rm(dir, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('export-save writes Buffer and offset Uint8Array views byte-exact without copying surrounding bytes', async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-export-views-')))
  try {
    const payload = Buffer.from([0, 1, 2, 250, 251, 252, 10, 13, 255, 127])
    const bufferBacking = Buffer.concat([Buffer.from('PREFIX'), payload, Buffer.from('SUFFIX')])
    const bufferView = bufferBacking.subarray(6, 6 + payload.length)
    const typedBacking = new Uint8Array(payload.length + 8)
    typedBacking.set(payload, 4)
    const typedView = typedBacking.subarray(4, 4 + payload.length)
    assert.equal(Buffer.isBuffer(bufferView), true)
    assert.equal(Buffer.isBuffer(typedView), false)

    const normalizedBuffer = validateExportBytes(bufferView)
    const normalizedTyped = validateExportBytes(typedView)
    assert.equal(normalizedBuffer.equals(payload), true)
    assert.equal(normalizedTyped.equals(payload), true)
    assert.equal(normalizedBuffer.byteLength, payload.length)
    assert.equal(normalizedTyped.byteLength, payload.length)

    const choice = normalizeSingleExportChoice(path.join(dir, 'buffer-view'), new Set(['png']), 'png')
    assert.equal(await publishSingleExportFile(choice, bufferView), path.join(dir, 'buffer-view.png'))
    assert.deepEqual(await readFile(path.join(dir, 'buffer-view.png')), payload)

    const typedChoice = normalizeSingleExportChoice(path.join(dir, 'typed-view.webp'), new Set(['webp']), 'webp')
    assert.equal(await publishSingleExportFile(typedChoice, typedView), path.join(dir, 'typed-view.webp'))
    assert.deepEqual(await readFile(path.join(dir, 'typed-view.webp')), payload)

    const validated = validateFolderExportFiles([
      { relativeName: 'folder-buffer.png', bytes: bufferView },
      { relativeName: 'folder-typed.svg', bytes: typedView },
    ])
    const plan = await inspectFolderExportTargets(dir, validated)
    await commitFolderExport(plan)
    assert.deepEqual(await readFile(path.join(dir, 'folder-buffer.png')), payload)
    assert.deepEqual(await readFile(path.join(dir, 'folder-typed.svg')), payload)

    const staged = await stageDragExportFiles(dir, [
      { filename: 'drag-buffer.png', bytes: bufferView },
      { filename: 'drag-typed.webp', bytes: typedView },
    ])
    for (const stagedPath of staged.paths) assert.deepEqual(await readFile(stagedPath), payload)
    assert.throws(() => validateExportBytes(new ArrayBuffer(4)), error => error?.code === 'EXPORT_SAVE_REJECTED')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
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

test('#3145 drag-out export validates filenames, stages PNG/PDF atomically, calls startDrag, and rejects unsafe input', async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-drag-export-')))
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
  const pdfBytes = new TextEncoder().encode('%PDF-1.4\n%%EOF\n')
  try {
    assert.throws(
      () => validateDragExportFiles([{ filename: '../escape.png', bytes: pngBytes }]),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'name',
    )
    assert.throws(
      () => validateDragExportFiles([{ filename: 'malware.exe', bytes: pngBytes }]),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'extension',
    )
    const staged = await stageDragExportFiles(dir, [
      { filename: 'Hero@2x.png', bytes: pngBytes },
      { filename: 'Hero.pdf', bytes: pdfBytes },
    ])
    assert.deepEqual(staged.names, ['Hero@2x.png', 'Hero.pdf'])
    assert.equal(staged.paths.length, 2)
    assert.deepEqual(Buffer.from(await readFile(staged.paths[0])), pngBytes)
    assert.deepEqual(new Uint8Array(await readFile(staged.paths[1])), pdfBytes)

    const nativeImage = {
      createFromBuffer: buf => ({
        isEmpty: () => buf.length === 0,
        getSize: () => ({ width: 1, height: 1 }),
        resize: () => ({ resized: true }),
      }),
    }
    const icon = buildDragExportIcon(pngBytes, nativeImage)
    let dragPayload = null
    const started = startValidatedExportDrag(
      { startDrag: payload => { dragPayload = payload } },
      staged,
      icon,
    )
    assert.deepEqual(started, { fileCount: 2, names: ['Hero@2x.png', 'Hero.pdf'] })
    assert.equal(dragPayload.file, staged.paths[0])
    assert.deepEqual(dragPayload.files, staged.paths)
    assert.equal(dragPayload.icon, icon)
    assert.equal(path.basename(staged.batchDir).startsWith(DRAG_EXPORT_BATCH_PREFIX), true)
    assert.equal(isManagedDragExportBatchName(path.basename(staged.batchDir)), true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#3145 stageDragExportFiles only prunes managed batch directories and preserves unrelated siblings after 8+ consecutive batches', async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-drag-prune-')))
  const dragRoot = path.join(dir, DRAG_EXPORT_DIR_NAME)
  const outsideTarget = path.join(dir, 'outside-target')
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
  try {
    await mkdir(dragRoot, { recursive: true })
    await mkdir(outsideTarget, { recursive: true })
    await writeFile(path.join(outsideTarget, 'secret.txt'), 'do-not-touch')

    // Unrelated directories/files/symlinks inside the staging root, including names
    // that sort lexicographically before managed batch directories or share the prefix.
    const unrelatedDir = path.join(dragRoot, '000000000000000-unrelated-dir')
    const userDir = path.join(dragRoot, 'keep-user-dir')
    const customPrefixDir = path.join(dragRoot, `${DRAG_EXPORT_BATCH_PREFIX}custom`)
    const siblingFile = path.join(dragRoot, '000-sibling-file.txt')
    const managedNameFile = path.join(
      dragRoot,
      `${DRAG_EXPORT_BATCH_PREFIX}000000000000001-00000000-00000000-0000-0000-0000-000000000000`,
    )
    const managedNameSymlink = path.join(
      dragRoot,
      `${DRAG_EXPORT_BATCH_PREFIX}000000000000002-00000000-00000000-0000-0000-0000-000000000000`,
    )
    await mkdir(unrelatedDir)
    await writeFile(path.join(unrelatedDir, 'keep.txt'), 'unrelated-ok')
    await mkdir(userDir)
    await writeFile(path.join(userDir, 'notes.txt'), 'user-ok')
    await mkdir(customPrefixDir)
    await writeFile(path.join(customPrefixDir, 'custom.txt'), 'custom-ok')
    await writeFile(siblingFile, 'file-ok')
    await writeFile(managedNameFile, 'not-a-directory')
    await symlink(outsideTarget, managedNameSymlink)

    const batches = []
    for (let i = 0; i < DEFAULT_MAX_DRAG_EXPORT_BATCHES; i += 1) {
      const payload = Buffer.concat([pngBytes, Buffer.from([i])])
      batches.push(await stageDragExportFiles(dir, [{ filename: `batch-${i}.png`, bytes: payload }]))
    }

    const afterEightEntries = await readdir(dragRoot, { withFileTypes: true })
    const afterEightManaged = afterEightEntries
      .filter(entry => entry.isDirectory() && isManagedDragExportBatchName(entry.name))
      .map(entry => entry.name)
      .sort()
    assert.equal(afterEightManaged.length, DEFAULT_MAX_DRAG_EXPORT_BATCHES)
    assert.deepEqual(afterEightManaged, batches.map(batch => path.basename(batch.batchDir)))
    assert.equal(await readFile(path.join(unrelatedDir, 'keep.txt'), 'utf8'), 'unrelated-ok')
    assert.equal(await readFile(path.join(userDir, 'notes.txt'), 'utf8'), 'user-ok')
    assert.equal(await readFile(path.join(customPrefixDir, 'custom.txt'), 'utf8'), 'custom-ok')
    assert.equal(await readFile(siblingFile, 'utf8'), 'file-ok')
    assert.equal(await readFile(managedNameFile, 'utf8'), 'not-a-directory')
    assert.equal((await lstat(managedNameSymlink)).isSymbolicLink(), true)
    assert.equal(await readFile(path.join(outsideTarget, 'secret.txt'), 'utf8'), 'do-not-touch')

    // Stage 2 more batches so retention pruning actively evicts only the oldest 2 managed batches.
    for (let i = DEFAULT_MAX_DRAG_EXPORT_BATCHES; i < DEFAULT_MAX_DRAG_EXPORT_BATCHES + 2; i += 1) {
      const payload = Buffer.concat([pngBytes, Buffer.from([i])])
      batches.push(await stageDragExportFiles(dir, [{ filename: `batch-${i}.png`, bytes: payload }]))
    }

    const afterTenEntries = await readdir(dragRoot, { withFileTypes: true })
    const afterTenManaged = afterTenEntries
      .filter(entry => entry.isDirectory() && isManagedDragExportBatchName(entry.name))
      .map(entry => entry.name)
      .sort()
    assert.equal(afterTenManaged.length, DEFAULT_MAX_DRAG_EXPORT_BATCHES)
    assert.deepEqual(
      afterTenManaged,
      batches.slice(2).map(batch => path.basename(batch.batchDir)),
    )
    assert.equal(await readFile(path.join(unrelatedDir, 'keep.txt'), 'utf8'), 'unrelated-ok')
    assert.equal(await readFile(path.join(userDir, 'notes.txt'), 'utf8'), 'user-ok')
    assert.equal(await readFile(path.join(customPrefixDir, 'custom.txt'), 'utf8'), 'custom-ok')
    assert.equal(await readFile(siblingFile, 'utf8'), 'file-ok')
    assert.equal(await readFile(managedNameFile, 'utf8'), 'not-a-directory')
    assert.equal((await lstat(managedNameSymlink)).isSymbolicLink(), true)
    assert.equal(await readFile(path.join(outsideTarget, 'secret.txt'), 'utf8'), 'do-not-touch')

    for (const invalidLimit of [0, -1, Number.NaN, 1.5]) {
      await assert.rejects(
        () => stageDragExportFiles(dir, [{ filename: 'bad.png', bytes: pngBytes }], invalidLimit),
        error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'limit',
      )
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#3145 stageDragExportFiles serializes 12 concurrent staging requests within the 8-batch retention cap', async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-drag-concurrent-')))
  const dragRoot = path.join(dir, DRAG_EXPORT_DIR_NAME)
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
  try {
    await mkdir(dragRoot, { recursive: true })
    const unrelatedDir = path.join(dragRoot, '000-keep-concurrent')
    const siblingFile = path.join(dragRoot, 'sibling.txt')
    await mkdir(unrelatedDir)
    await writeFile(path.join(unrelatedDir, 'sentinel.txt'), 'intact')
    await writeFile(siblingFile, 'sibling-intact')

    const totalRequests = 12
    const payloads = Array.from({ length: totalRequests }, (_, i) => ({
      filename: `concurrent-${i}.png`,
      bytes: Buffer.concat([pngBytes, Buffer.from([i, 0xaa, 0xbb])]),
    }))

    const results = await Promise.all(
      payloads.map(item => stageDragExportFiles(dir, [item])),
    )

    assert.equal(results.length, totalRequests)
    const uniqueBatchDirs = new Set(results.map(item => item.batchDir))
    assert.equal(uniqueBatchDirs.size, totalRequests)

    const entries = await readdir(dragRoot, { withFileTypes: true })
    const remainingManaged = entries
      .filter(entry => entry.isDirectory() && isManagedDragExportBatchName(entry.name))
      .map(entry => entry.name)
      .sort()
    assert.equal(remainingManaged.length, DEFAULT_MAX_DRAG_EXPORT_BATCHES)

    const ordered = results
      .map((staged, index) => ({ staged, payload: payloads[index], batchName: path.basename(staged.batchDir) }))
      .sort((a, b) => (a.batchName < b.batchName ? -1 : a.batchName > b.batchName ? 1 : 0))

    const expectedPruned = ordered.slice(0, totalRequests - DEFAULT_MAX_DRAG_EXPORT_BATCHES)
    const expectedRetained = ordered.slice(totalRequests - DEFAULT_MAX_DRAG_EXPORT_BATCHES)

    assert.deepEqual(remainingManaged, expectedRetained.map(item => item.batchName))
    for (const item of expectedPruned) {
      await assert.rejects(() => lstat(item.staged.batchDir), error => error?.code === 'ENOENT')
    }
    for (const item of expectedRetained) {
      assert.deepEqual(Buffer.from(await readFile(item.staged.paths[0])), item.payload.bytes)
    }

    assert.equal(await readFile(path.join(unrelatedDir, 'sentinel.txt'), 'utf8'), 'intact')
    assert.equal(await readFile(siblingFile, 'utf8'), 'sibling-intact')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#3145 stageDragExportFiles refuses symlinked drag root without touching target directory', async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-drag-symlink-')))
  const targetDir = path.join(dir, 'target')
  const dragRoot = path.join(dir, DRAG_EXPORT_DIR_NAME)
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
  try {
    await mkdir(targetDir)
    await writeFile(path.join(targetDir, 'keep.txt'), 'untouched')
    await symlink(targetDir, dragRoot)

    await assert.rejects(
      () => stageDragExportFiles(dir, [{ filename: 'card.png', bytes: pngBytes }]),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'symlink',
    )
    assert.equal(await readFile(path.join(targetDir, 'keep.txt'), 'utf8'), 'untouched')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('folder export snapshots a mutable view before opening the staging file', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'export-snapshot-'))
  try {
    for (const data of [Buffer.from([1, 2, 3, 4]), new Uint8Array([1, 2, 3, 4])]) {
      const view = data.subarray(1, 3)
      const inspection = await inspectFolderExportTargets(dir, validateFolderExportFiles([
        { relativeName: 'mutable.png', bytes: view },
      ]))
      // Queue the writer's source being reused at the first async boundary.
      Object.defineProperty(inspection.plan[0], 'bytes', { get() {
        queueMicrotask(() => view.fill(9))
        return view
      } })
      await commitFolderExport(inspection)
      assert.deepEqual([...view], [9, 9])
      assert.deepEqual(await readFile(path.join(dir, 'mutable.png')), Buffer.from([2, 3]))
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// Minimal complete ISO BMFF ftyp box: size 24, major brand isom, minor 0x00000200,
// compatible brands isom/iso2. FFmpeg's MP4 muxer emits the same ftyp shape.
const MP4_VIDEO_HEADER = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
])
// Minimal EBML header carrying the WebM DocType (`webm`) inside the 64-byte window.
const WEBM_VIDEO_HEADER = Buffer.from([
  0x1a, 0x45, 0xdf, 0xa3, 0x9f,
  0x42, 0x86, 0x81, 0x01,
  0x42, 0xf7, 0x81, 0x01,
  0x42, 0xf2, 0x81, 0x04,
  0x42, 0xf3, 0x81, 0x08,
  0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d,
  0x42, 0x87, 0x81, 0x02,
  0x42, 0x85, 0x81, 0x02,
])
const MP4_VIDEO_BYTES = Buffer.concat([MP4_VIDEO_HEADER, Buffer.from([0x00, 0x00, 0x00, 0x08, 0x6d, 0x6f, 0x6f, 0x76])])
const WEBM_VIDEO_BYTES = Buffer.concat([WEBM_VIDEO_HEADER, Buffer.from('18538067ff1549a96680', 'hex')])

function mp4HeaderWithBrand(brand) {
  const bytes = Buffer.from(MP4_VIDEO_HEADER)
  bytes.write(brand, 8, 4, 'ascii')
  return bytes
}

test('#5941 ExportPanel single export admits MP4/WebM extensions and video container headers', async () => {
  assert.deepEqual(VIDEO_EXPORT_MIME_TYPES, { mp4: 'video/mp4', webm: 'video/webm' })
  assert.deepEqual(validateExportContent('.MP4', MP4_VIDEO_BYTES), MP4_VIDEO_BYTES)
  assert.deepEqual(validateExportContent('webm', WEBM_VIDEO_BYTES), WEBM_VIDEO_BYTES)
  assert.deepEqual(validateExportContent('png', Uint8Array.from([1, 2, 3])), Buffer.from([1, 2, 3]))
  assert.throws(
    () => validateExportContent('mp4', WEBM_VIDEO_BYTES),
    error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'content' && error.actual === '.mp4',
  )
  assert.throws(
    () => validateExportContent('webm', MP4_VIDEO_BYTES),
    error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'content' && error.actual === '.webm',
  )
  assert.throws(
    () => validateExportContent('mov', MP4_VIDEO_BYTES),
    error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'extension',
  )
  assert.deepEqual(validateExportFilename('clip-once.mp4'), { name: 'clip-once.mp4', ext: 'mp4' })
  assert.deepEqual(validateExportFilename('clip-once.WEBM'), { name: 'clip-once.WEBM', ext: 'webm' })
  assert.deepEqual(sanitizeDefaultExportName('clip-once.mp4'), { name: 'clip-once.mp4', ext: 'mp4' })
  assert.deepEqual(sanitizeDefaultExportName('clip-once.webm'), { name: 'clip-once.webm', ext: 'webm' })
  for (const ext of ['mp4', 'webm']) {
    const filter = validateExportFilters([{ name: ext.toUpperCase(), extensions: [`.${ext}`] }], ext)
    assert.equal(filter.allowedExtensions.has(ext), true)
  }
  // No wildcard or adjacent-container widening.
  for (const bad of ['clip.mov', 'clip.mkv', 'clip.m4v', 'clip.avi']) {
    assert.throws(
      () => validateExportFilename(bad),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'extension',
      bad,
    )
  }

  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-export-video-')))
  try {
    const mp4Choice = normalizeSingleExportChoice(path.join(dir, 'motion'), new Set(['mp4', 'webm']), 'mp4')
    assert.equal(mp4Choice.basename, 'motion.mp4')
    assert.equal(mp4Choice.ext, 'mp4')
    assert.equal(await publishSingleExportFile(mp4Choice, MP4_VIDEO_BYTES), path.join(dir, 'motion.mp4'))
    assert.deepEqual(await readFile(path.join(dir, 'motion.mp4')), MP4_VIDEO_BYTES)

    const webmChoice = normalizeSingleExportChoice(path.join(dir, 'motion.webm'), new Set(['mp4', 'webm']), 'mp4')
    assert.equal(webmChoice.basename, 'motion.webm')
    assert.equal(webmChoice.ext, 'webm')
    assert.equal(await publishSingleExportFile(webmChoice, WEBM_VIDEO_BYTES), path.join(dir, 'motion.webm'))
    assert.deepEqual(await readFile(path.join(dir, 'motion.webm')), WEBM_VIDEO_BYTES)
    assert.deepEqual((await readdir(dir)).sort(), ['motion.mp4', 'motion.webm'])

    // Mismatched, renamed, or truncated containers must fail before creating a
    // target or staging file, and must leave an existing target untouched.
    const beforeBytes = await readFile(path.join(dir, 'motion.mp4'))
    const ebmlMatroska = Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f]),
      Buffer.from([0x42, 0x82, 0x88]),
      Buffer.from('matroska'),
    ])
    const invalidCases = [
      ['renamed-mp4.mp4', 'mp4', WEBM_VIDEO_BYTES],
      ['renamed-webm.webm', 'webm', MP4_VIDEO_BYTES],
      ['png-as-mp4.mp4', 'mp4', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2])],
      ['truncated-mp4.mp4', 'mp4', MP4_VIDEO_HEADER.subarray(0, 12)],
      ['ftyp-only.mp4', 'mp4', MP4_VIDEO_HEADER.subarray(0, 8)],
      ['heic-brand.mp4', 'mp4', mp4HeaderWithBrand('heic')],
      ['quicktime-brand.mp4', 'mp4', mp4HeaderWithBrand('qt  ')],
      ['m4a-brand.mp4', 'mp4', mp4HeaderWithBrand('M4A ')],
      ['offset-ftyp.mp4', 'mp4', Buffer.concat([Buffer.from('XXXX'), MP4_VIDEO_HEADER.subarray(4)])],
      ['truncated-webm.webm', 'webm', WEBM_VIDEO_HEADER.subarray(0, 4)],
      ['mkv-as-webm.webm', 'webm', ebmlMatroska],
    ]
    for (const [basename, ext, bytes] of invalidCases) {
      const choice = normalizeSingleExportChoice(path.join(dir, basename), new Set([ext]), ext)
      await assert.rejects(
        () => publishSingleExportFile(choice, bytes),
        error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'content',
        basename,
      )
      await assert.rejects(() => lstat(path.join(dir, basename)), error => error?.code === 'ENOENT', basename)
    }
    assert.deepEqual(await readFile(path.join(dir, 'motion.mp4')), beforeBytes)
    assert.deepEqual((await readdir(dir)).sort(), ['motion.mp4', 'motion.webm'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#5941 folder and drag video exports validate container content and keep existing formats unchanged', async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-export-video-batch-')))
  try {
    const folderValid = validateFolderExportFiles([
      { relativeName: 'motion/clip.mp4', bytes: MP4_VIDEO_BYTES },
      { relativeName: 'motion/clip.webm', bytes: WEBM_VIDEO_BYTES },
    ])
    assert.deepEqual(folderValid.map(item => item.ext), ['mp4', 'webm'])
    const plan = await inspectFolderExportTargets(dir, folderValid)
    await commitFolderExport(plan)
    assert.deepEqual(await readFile(path.join(dir, 'motion', 'clip.mp4')), MP4_VIDEO_BYTES)
    assert.deepEqual(await readFile(path.join(dir, 'motion', 'clip.webm')), WEBM_VIDEO_BYTES)

    for (const [relativeName, bytes] of [
      ['motion/mismatch.mp4', WEBM_VIDEO_BYTES],
      ['motion/mismatch.webm', MP4_VIDEO_BYTES],
      ['motion/truncated.mp4', MP4_VIDEO_HEADER.subarray(0, 8)],
      ['motion/truncated.webm', WEBM_VIDEO_HEADER.subarray(0, 4)],
    ]) {
      assert.throws(
        () => validateFolderExportFiles([{ relativeName, bytes }]),
        error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'content',
        relativeName,
      )
    }

    const dragValid = validateDragExportFiles([
      { filename: 'drag.mp4', bytes: MP4_VIDEO_BYTES },
      { filename: 'drag.webm', bytes: WEBM_VIDEO_BYTES },
    ])
    assert.deepEqual(dragValid.map(item => item.ext), ['mp4', 'webm'])
    const staged = await stageDragExportFiles(dir, [
      { filename: 'drag.mp4', bytes: MP4_VIDEO_BYTES },
      { filename: 'drag.webm', bytes: WEBM_VIDEO_BYTES },
    ])
    assert.deepEqual(staged.names, ['drag.mp4', 'drag.webm'])
    assert.deepEqual(await readFile(staged.paths[0]), MP4_VIDEO_BYTES)
    assert.deepEqual(await readFile(staged.paths[1]), WEBM_VIDEO_BYTES)

    for (const [filename, bytes] of [
      ['bad.mp4', WEBM_VIDEO_BYTES],
      ['bad.webm', MP4_VIDEO_BYTES],
      ['bad.mp4', Buffer.from([1, 2, 3, 4])],
    ]) {
      assert.throws(
        () => validateDragExportFiles([{ filename, bytes }]),
        error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'content',
        filename,
      )
    }

    // Existing image/vector/archive formats keep their previous byte-only
    // validation behavior (no new magic checks or regressions).
    const legacy = validateFolderExportFiles([
      { relativeName: 'legacy.png', bytes: Uint8Array.from([1, 2, 3, 4]) },
      { relativeName: 'legacy.webp', bytes: Uint8Array.from([5, 6]) },
      { relativeName: 'legacy.svg', bytes: new TextEncoder().encode('<svg/>') },
    ])
    assert.deepEqual(legacy.map(item => item.ext), ['png', 'webp', 'svg'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('large export readback handles short reads, corruption, truncation, and appended bytes before publish', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'export-readback-'))
  const choice = normalizeSingleExportChoice(path.join(dir, 'data.png'), new Set(['png']), 'png')
  const payload = Buffer.alloc(1024 * 1024 + 57, 12)
  const original = promises.open
  const oldBytes = Buffer.from('previous file')
  try {
    for (const mode of ['short', 'corrupt', 'truncate', 'append']) {
      await writeFile(path.join(dir, 'data.png'), oldBytes)
      let reopened = 0
      promises.open = async (file, flags, ...args) => {
        if (flags === 'r' && path.basename(file).startsWith('.futureox-export-')) {
          reopened++
          if (mode !== 'short') {
            const mutate = await original(file, 'r+')
            try {
              if (mode === 'truncate') await mutate.truncate(payload.length - 4)
              else await mutate.write(Buffer.from([55]), 0, 1, mode === 'append' ? payload.length : payload.length - 2)
            } finally { await mutate.close() }
          }
          const handle = await original(file, flags, ...args)
          const read = handle.read.bind(handle)
          handle.read = (buffer, off, size, pos) => {
            assert.ok(buffer.byteLength <= 1024 * 1024)
            return read(buffer, off, Math.min(size, 131071), pos)
          }
          return handle
        }
        return original(file, flags, ...args)
      }
      syncBuiltinESMExports()
      if (mode === 'short') await publishSingleExportFile(choice, payload)
      else await assert.rejects(publishSingleExportFile(choice, payload), { code: 'EXPORT_SAVE_REJECTED', reason: 'write' })
      assert.equal(reopened, 1)
      assert.deepEqual(await readFile(path.join(dir, 'data.png')), mode === 'short' ? payload : oldBytes)
      assert.deepEqual(await readdir(dir), ['data.png'])
    }
  } finally {
    promises.open = original
    syncBuiltinESMExports()
    await rm(dir, { recursive: true, force: true })
  }
})
