import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { appendMissingExtension, hasKnownFileExtension } from '../src/save-filename.mjs'
import {
  normalizeSingleExportChoice,
  publishSingleExportFile,
} from '../src/export-save.mjs'
import {
  normalizeExportChoice,
  publishProductExport,
} from '../src/product-export.mjs'
import { SketchSessionHost } from '../src/sketch-session.mjs'
import { LargeDocumentHost } from '../src/large-document.mjs'
import { runHostPrint } from '../src/window-integration.mjs'
import { desktopText } from '../src/native-locale.mjs'
import { makeFd } from './product-export-fixtures.mjs'

test('#5434 dotted filenames append the required extension without allowing foreign extensions', () => {
  assert.deepEqual(appendMissingExtension('/tmp/Release v1.2', 'fd'), { path: '/tmp/Release v1.2.fd', appended: true })
  assert.deepEqual(appendMissingExtension('/tmp/Release v1.2.fd', 'fd'), { path: '/tmp/Release v1.2.fd', appended: false })
  assert.deepEqual(appendMissingExtension('/tmp/Release v1.2.FD', 'fd'), { path: '/tmp/Release v1.2.FD', appended: false })
  assert.deepEqual(appendMissingExtension('/tmp/notes.txt', 'fd'), { path: '/tmp/notes.txt', appended: false })
  assert.equal(hasKnownFileExtension('/tmp/notes.txt'), true)
  assert.equal(hasKnownFileExtension('/tmp/Release v1.2'), false)
})

test('#5434 single export normalization appends on dotted names and publishes only after overwrite consent', async () => {
  const dotted = normalizeSingleExportChoice('/tmp/Release v1.2', new Set(['png']), 'png')
  assert.equal(dotted.basename, 'Release v1.2.png')
  assert.equal(dotted.appended, true)
  assert.throws(
    () => normalizeSingleExportChoice('/tmp/notes.txt', new Set(['png']), 'png'),
    error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'extension' && error.actual === '.txt',
  )
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-5434-single-')))
  try {
    const choice = normalizeSingleExportChoice(path.join(root, 'Release v1.2'), new Set(['png']), 'png')
    const first = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1])
    const second = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 2])
    assert.equal(await publishSingleExportFile(choice, first), path.join(root, 'Release v1.2.png'))
    await assert.rejects(
      () => publishSingleExportFile(choice, second),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'exists',
    )
    let prompted = 0
    await assert.rejects(
      () => publishSingleExportFile(choice, second, { confirmReplace: async () => { prompted++; return false } }),
      error => error?.code === 'EXPORT_SAVE_REJECTED' && error.reason === 'cancelled',
    )
    assert.equal(prompted, 1)
    assert.deepEqual(await readFile(path.join(root, 'Release v1.2.png')), Buffer.from(first))
    await publishSingleExportFile(choice, second, { confirmReplace: async () => { prompted++; return true } })
    assert.equal(prompted, 2)
    assert.deepEqual(await readFile(path.join(root, 'Release v1.2.png')), Buffer.from(second))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#5434 product export normalization appends on dotted names and confirms appended replacement', async () => {
  const dotted = normalizeExportChoice('html-zip', '/tmp/Release v1.2')
  assert.equal(dotted.basename, 'Release v1.2.zip')
  assert.equal(dotted.appended, true)
  assert.throws(
    () => normalizeExportChoice('fd', '/tmp/notes.txt'),
    error => error?.reason === 'extension' && error.actual === '.txt',
  )
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-5434-product-')))
  try {
    const choice = normalizeExportChoice('fd', path.join(root, 'Release v1.2'))
    const first = makeFd('first')
    const second = makeFd('second')
    await publishProductExport(choice, first)
    await assert.rejects(
      () => publishProductExport(choice, second),
      error => error?.reason === 'exists',
    )
    await assert.rejects(
      () => publishProductExport(choice, second, { confirmReplace: async () => false }),
      error => error?.reason === 'cancelled',
    )
    assert.deepEqual(await readFile(path.join(root, 'Release v1.2.fd')), first)
    await publishProductExport(choice, second, { confirmReplace: async () => true })
    assert.deepEqual(await readFile(path.join(root, 'Release v1.2.fd')), second)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#5434 Sketch save-as exposes macOS panel properties and appends .sketch to dotted names', async () => {
  const window = { isDestroyed: () => false }
  const calls = []
  let native
  let saveOptions
  const host = new SketchSessionHost(async (method, params) => {
    calls.push({ method, params })
    if (method === 'sketch.session.open') {
      native = {
        owner: { kernel_id: 'sketch', document_schema: 'sketch-native-v1', document_id: params.documentId, session_epoch: params.sessionEpoch },
        active: true, revision: 0, savedRevision: 0, saveUncertain: false, undoCount: 0, redoCount: 0,
        layers: [{ id: 'P', name: 'Page', pageId: 'P', depth: 0 }], layersTruncated: false,
        dirty: false, persistence: 'memory-only-unsaved',
      }
      return native
    }
    if (method === 'sketch.session.saveAs') {
      assert.equal(params.path, '/tmp/Release v1.2.sketch')
      return { ...native, revision: 1, dirty: true, undoCount: 1 }
    }
    assert.fail(method)
  }, {
    showOpenDialog: async () => ({ canceled: false, filePaths: ['/tmp/native.sketch'] }),
    showSaveDialog: async (_window, options) => {
      saveOptions = options
      return { canceled: false, filePath: '/tmp/Release v1.2' }
    },
  }, () => window)
  const opened = await host.open()
  assert.deepEqual(saveOptions, undefined)
  const saved = await host.saveAs({ owner: opened.owner, expectedRevision: 0 })
  assert.equal(saved.status, 'ok')
  assert.equal(saved.displayName, 'Release v1.2.sketch')
  assert.deepEqual(saveOptions.properties, ['showOverwriteConfirmation', 'createDirectory'])
  assert.deepEqual(saveOptions.filters, [{ name: 'Sketch', extensions: ['sketch'] }])
  assert.equal(calls.some(call => call.method === 'sketch.session.saveAs'), true)
})

test('#5434 large-document export exposes macOS panel properties and appends the format extension', async () => {
  const window = { isDestroyed: () => false }
  const calls = []
  let saveOptions
  let live
  const status = (owner, format = 'sketch') => ({
    owner, revision: 0, name: format === 'sketch' ? 'source.sketch' : 'source.json', format,
    expandedBytes: 100, maxExpandedBytes: 1000, indexedObjects: 2,
    dirty: false, undoCount: 0, redoCount: 0,
  })
  const host = new LargeDocumentHost(async (method, params) => {
    calls.push({ method, params })
    if (method === 'large.open') {
      live = status({ documentId: params.documentId, sessionEpoch: params.sessionEpoch }, 'sketch')
      return live
    }
    if (method === 'large.export') {
      assert.equal(params.path, '/approved/Release v1.2.sketch')
      return { exported: true, document: live }
    }
    assert.fail(method)
  }, {
    showOpenDialog: async () => ({ canceled: false, filePaths: ['/approved/source.sketch'] }),
    showSaveDialog: async (_window, options) => {
      saveOptions = options
      return { canceled: false, filePath: '/approved/Release v1.2' }
    },
  }, () => window)
  const opened = await host.open()
  const result = await host.export({
    owner: opened.owner,
    expectedRevision: 0,
    selection: { pageId: 'p1', nodeIds: ['n1'] },
    selectionName: 'Release v1.2',
  })
  assert.equal(result.status, 'ok')
  assert.equal(result.displayName, 'Release v1.2.sketch')
  assert.deepEqual(saveOptions.properties, ['showOverwriteConfirmation', 'createDirectory'])
  assert.deepEqual(saveOptions.filters, [{ name: 'sketch', extensions: ['sketch'] }])
  assert.equal(calls.at(-1).method, 'large.export')
})

test('#5828 runHostPrint prefers an explicitly injected host messageBox over native dialog.showMessageBox', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-5828-print-')))
  try {
    await writeFile(path.join(root, 'Release v1.2.pdf'), '%PDF-existing')
    class StubWindow extends EventEmitter {
      constructor() {
        super()
        this.destroyed = false
        this.webContents = Object.assign(new EventEmitter(), {
          setWindowOpenHandler() {},
          printToPDF: async () => Buffer.from('%PDF-1.4\n%%EOF\n'),
        })
      }
      isDestroyed() { return this.destroyed }
      async loadURL() {}
      destroy() { this.destroyed = true }
    }
    const parentWindow = {
      isDestroyed: () => false,
      setProgressBar() {},
      webContents: new StubWindow().webContents,
    }
    let nativePrompts = 0
    const hostPrompts = []
    const dialog = {
      showSaveDialog: async () => ({ canceled: false, filePath: path.join(root, 'Release v1.2') }),
      showMessageBox: async () => { nativePrompts++; return { response: 0 } },
    }
    const result = await runHostPrint({
      BrowserWindow: StubWindow,
      dialog,
      messageBox: async (_window, prompt) => { hostPrompts.push(prompt); return { response: 1 } },
      parentWindow,
      session: { partition: 'isolated' },
      text: desktopText.en,
      value: { mode: 'pdf', html: '<!doctype html><html><body><p>Sheet</p></body></html>' },
      writeFile,
    })
    assert.deepEqual(result, { status: 'ok', displayName: 'Release v1.2.pdf' })
    assert.equal(hostPrompts.length, 1)
    assert.equal(hostPrompts[0].buttons.length, 2)
    assert.equal(nativePrompts, 0)
    assert.ok((await readFile(path.join(root, 'Release v1.2.pdf'), 'utf8')).startsWith('%PDF-1.4'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#5434 print PDF appends .pdf to dotted names and asks before replacing an appended target', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fx-5434-print-')))
  try {
    class StubWindow extends EventEmitter {
      constructor() {
        super()
        this.destroyed = false
        this.webContents = Object.assign(new EventEmitter(), {
          setWindowOpenHandler() {},
          printToPDF: async () => Buffer.from('%PDF-1.4\n%%EOF\n'),
        })
      }
      isDestroyed() { return this.destroyed }
      async loadURL() {}
      destroy() { this.destroyed = true }
    }
    const parentWindow = {
      isDestroyed: () => false,
      setProgressBar() {},
      webContents: new StubWindow().webContents,
    }
    const options = []
    const prompts = []
    let response = 1
    // #5828: the overwrite confirmation goes through the host-owned message
    // box (createHostMessageBox), never the native dialog.
    const dialog = {
      showSaveDialog: async (_window, value) => {
        options.push(value)
        return { canceled: false, filePath: path.join(root, 'Release v1.2') }
      },
    }
    const messageBox = {
      showMessageBox: async (_window, prompt) => {
        prompts.push(prompt)
        return { response }
      },
    }
    const run = () => runHostPrint({
      BrowserWindow: StubWindow,
      dialog,
      messageBox,
      parentWindow,
      session: { partition: 'isolated' },
      text: desktopText.en,
      value: { mode: 'pdf', html: '<!doctype html><html><body><p>Sheet</p></body></html>' },
      writeFile,
    })
    const first = await run()
    assert.deepEqual(first, { status: 'ok', displayName: 'Release v1.2.pdf' })
    assert.deepEqual(options[0].properties, ['showOverwriteConfirmation', 'createDirectory'])
    assert.equal(prompts.length, 0)
    const bytesBefore = await readFile(path.join(root, 'Release v1.2.pdf'))
    response = 0
    const declined = await run()
    assert.deepEqual(declined, { status: 'cancelled' })
    assert.equal(prompts.length, 1)
    assert.equal(prompts[0].buttons.length, 2)
    assert.deepEqual(await readFile(path.join(root, 'Release v1.2.pdf')), bytesBefore)
    response = 1
    const replaced = await run()
    assert.deepEqual(replaced, { status: 'ok', displayName: 'Release v1.2.pdf' })
    assert.equal(prompts.length, 2)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
