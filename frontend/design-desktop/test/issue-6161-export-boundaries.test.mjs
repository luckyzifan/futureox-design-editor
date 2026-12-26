import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { lstat, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  commitFolderExport,
  designCopyDefaultName,
  validateExportContent,
  inspectFolderExportTargets,
  publishSingleExportFile,
  validateDragExportFiles,
  validateExportFilename,
  validateExportRelativePath,
  validateFolderExportFiles,
} from '../src/export-save.mjs'
import { exportDialogName, normalizeExportChoice, validatePdfSet } from '../src/product-export.mjs'
import { runHostPrint } from '../src/window-integration.mjs'
import { desktopText } from '../src/native-locale.mjs'

const rejected = (reason = 'name') => error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === reason
const productRejected = (reason = 'name') => error => error?.code === 'PRODUCT_EXPORT_REJECTED' && error.reason === reason

test('#6161 host filename validation rejects Windows device names, invalid characters, and UTF-8 overlong names', () => {
  for (const bad of ['CON .png', 'CONIN$.png', 'CONOUT$.png', 'COM¹.png', 'LPT².png', 'NUL .jpg']) {
    assert.throws(() => validateExportFilename(bad), rejected(), bad)
    assert.throws(() => validateExportRelativePath(`icons/${bad}`), rejected(), bad)
    assert.throws(() => validateDragExportFiles([{ filename: bad, bytes: Uint8Array.from([1]) }]), rejected(), bad)
  }
  const overlong = '中'.repeat(100) + '.png'
  assert.equal(Buffer.byteLength(overlong, 'utf8'), 304)
  assert.throws(() => validateExportFilename(overlong), rejected(), overlong)
  assert.throws(() => validateExportRelativePath(overlong), rejected(), overlong)
  assert.throws(() => validateExportRelativePath(`icons/${overlong}`), rejected(), overlong)

  const valid = '中'.repeat(57) + '.png'
  assert.equal(Buffer.byteLength(valid, 'utf8'), 175)
  assert.deepEqual(validateExportFilename(valid), { name: valid, ext: 'png' })
  assert.deepEqual(validateExportRelativePath(`图标/${valid}`), { name: `图标/${valid}`, ext: 'png' })
  assert.equal(validateExportRelativePath('图标/' + 'a'.repeat(170) + '.png').ext, 'png')
  assert.throws(() => validateExportRelativePath('图标'.repeat(10) + '/' + valid), rejected(), 'path byte budget')
  assert.throws(() => validateExportRelativePath('图标/' + 'a'.repeat(177) + '.png'), rejected(), 'segment byte budget')
})

test('#6161 product export choices reject Windows devices, illegal characters, and overlong UTF-8 basenames', () => {
  for (const [kind, filePath] of [
    ['pdf', '/tmp/CON.pdf'],
    ['html-zip', '/tmp/NUL.zip'],
    ['fd', '/tmp/AUX.fd'],
    ['pdf', '/tmp/foo:bar.pdf'],
    ['fd', '/tmp/CONIN$.fd'],
    ['html-zip', '/tmp/COM¹.zip'],
    ['fd', `/tmp/${'中'.repeat(100)}.fd`],
  ]) {
    assert.throws(() => normalizeExportChoice(kind, filePath), productRejected(), `${kind}:${filePath}`)
  }
  assert.equal(exportDialogName('fd', 'CON.fd'), 'design.fd')
  assert.equal(exportDialogName('fd', 'v1..2.fd'), 'design.fd')
  assert.equal(exportDialogName('fd', '设计.fd'), '设计.fd')
  assert.throws(() => validatePdfSet([{ filename: 'CONIN$.pdf', bytes: Uint8Array.from([1]) }]), productRejected())
})

test('#6161 folder export validates every UTF-8 filename before writing any file and publishes valid CJK names exactly', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-6161-folder-')))
  try {
    const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    const overlong = '中'.repeat(100) + '.png'
    assert.throws(
      () => validateFolderExportFiles([
        { relativeName: 'first.png', bytes },
        { relativeName: overlong, bytes },
      ]),
      rejected(),
    )
    assert.deepEqual(await readdir(root), [])

    const directChoice = { directory: root, basename: overlong, ext: 'png', appended: false }
    await assert.rejects(() => publishSingleExportFile(directChoice, bytes), rejected())
    assert.deepEqual(await readdir(root), [])

    await assert.rejects(() => commitFolderExport({
      directory: root,
      directoryName: path.basename(root),
      plan: [
        { name: 'first.png', target: path.join(root, 'first.png'), bytes, ext: 'png' },
        { name: overlong, target: path.join(root, overlong), bytes, ext: 'png' },
      ],
    }), rejected())
    assert.deepEqual(await readdir(root), [])

    const valid = '中'.repeat(57) + '.png'
    const validated = validateFolderExportFiles([{ relativeName: valid, bytes }])
    const inspection = await inspectFolderExportTargets(root, validated)
    const committed = await commitFolderExport(inspection)
    assert.deepEqual(committed.writtenNames, [valid])
    assert.deepEqual(new Uint8Array(await readFile(path.join(root, valid))), bytes)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

function printStubWindow(onPdf) {
  class StubWindow extends EventEmitter {
    constructor() {
      super()
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        printToPDF: async () => {
          onPdf()
          return Buffer.from('%PDF-1.4\n%%EOF\n')
        },
      })
    }
    isDestroyed() { return this.destroyed }
    async loadURL() {}
    destroy() { this.destroyed = true }
  }
  return {
    parentWindow: {
      isDestroyed: () => false,
      setProgressBar() {},
      webContents: new StubWindow().webContents,
    },
    BrowserWindow: StubWindow,
  }
}

test('#6161 print PDF rejects Windows reserved names and non-append-suffix symlink targets before rasterizing', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'futureox-6161-print-')))
  try {
    const secret = path.join(root, 'secret.txt')
    const linked = path.join(root, 'linked.pdf')
    await writeFile(secret, 'untouched secret')
    await symlink(secret, linked)
    let pdfCalls = 0
    const { parentWindow, BrowserWindow } = printStubWindow(() => { pdfCalls += 1 })
    const run = filePath => runHostPrint({
      BrowserWindow,
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath }) },
      parentWindow,
      session: { partition: 'isolated' },
      text: desktopText.en,
      value: { mode: 'pdf', html: '<!doctype html><html><body><p>Sheet</p></body></html>', filename: 'out.pdf' },
      writeFile,
    })

    for (const target of [linked, path.join(root, 'CON.pdf'), path.join(root, 'CONIN$.pdf')]) {
      const result = await run(target)
      assert.equal(result.status, 'error', target)
      assert.equal(result.code, 'PRINT_PDF_EXTENSION', target)
    }
    assert.equal(pdfCalls, 0)
    assert.equal(await readFile(secret, 'utf8'), 'untouched secret')
    assert.equal((await lstat(linked)).isSymbolicLink(), true)
    assert.deepEqual((await readdir(root)).sort(), ['linked.pdf', 'secret.txt'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('direct single and folder export APIs reject empty output and relative destinations before writing', async t => {
  // On Windows path.relative returns an absolute path across drives.
  const temp = os.tmpdir()
  const base = process.platform === 'win32' && path.isAbsolute(path.relative(process.cwd(), temp)) ? process.cwd() : temp
  const directory = await mkdtemp(path.join(base, 'export-guard-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  assert.equal(path.isAbsolute(path.relative(process.cwd(), directory)), false)
  const choice = { directory, basename: 'test.png', ext: 'png' }
  await assert.rejects(publishSingleExportFile(choice, Buffer.alloc(0)), rejected('size'))
  await assert.rejects(publishSingleExportFile({ ...choice, directory: path.relative(process.cwd(), directory) }, Buffer.of(1)), rejected('path'))
  await assert.rejects(commitFolderExport({ directory, plan: [] }), rejected('files'))
  assert.deepEqual(await readdir(directory), [])
})

test('copy suggestions discard directory components from either platform', () => {
  assert.equal(designCopyDefaultName({ targetPath: 'C:\\Users\\Private\\deck.fd' }), 'deck-copy.fd')
  assert.equal(designCopyDefaultName({ targetPath: '/private/deck.fd' }), 'deck-copy.fd')
})

test('WebM needs a nonempty bounded or streaming Segment after its EBML header', () => {
  const header = '1a45dfa3874282847765626d'
  const segment = '18538067'
  for (const tail of ['', '7765626d', segment, segment + '80', segment + '83ec80', segment + 'ff']) {
    assert.throws(() => validateExportContent('webm', Buffer.from(header + tail, 'hex')), rejected('content'))
  }
  for (const size of ['82', 'ff', '01ffffffffffffff']) {
    const bytes = Buffer.from(header + segment + size + 'ec80', 'hex')
    assert.deepEqual(validateExportContent('webm', bytes), bytes)
  }
})
