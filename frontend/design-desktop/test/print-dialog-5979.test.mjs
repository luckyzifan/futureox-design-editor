import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runHostPrint } from '../src/window-integration.mjs'
import { writePrintPdfAtomic } from '../src/print-pdf-write.mjs'
import { desktopText } from '../src/native-locale.mjs'

function printStubWindow() {
  class StubWindow extends EventEmitter {
    constructor() {
      super()
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        printToPDF: async () => Buffer.from('%PDF-1.4\n%atomic-test\n%%EOF\n'),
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

async function runPdf({ root, filePath, write, dialog = {} }) {
  const { parentWindow, BrowserWindow } = printStubWindow()
  return runHostPrint({
    BrowserWindow,
    dialog: {
      showSaveDialog: async () => ({ canceled: false, filePath }),
      ...dialog,
    },
    parentWindow,
    session: { partition: 'isolated' },
    text: desktopText.en,
    value: { mode: 'pdf', html: '<!doctype html><html><body><p>Sheet</p></body></html>', filename: 'out.pdf' },
    writeFile: write,
  })
}

test('#5979 runHostPrint publishes PDF through a same-directory temp file with fsync and atomic rename', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-5979-pdf-')))
  try {
    const target = path.join(root, 'out.pdf')
    await writeFile(target, 'OLD PDF BYTES')
    const writes = []
    const write = async (file, data, options) => {
      writes.push({ file, options })
      return writeFile(file, data, options)
    }
    const result = await runPdf({ root, filePath: target, write })
    assert.equal(result.status, 'ok')
    const bytes = await readFile(target, 'utf8')
    assert.match(bytes, /^%PDF-1\.4/)
    assert.notEqual(bytes, 'OLD PDF BYTES')
    const pdfWrites = writes.filter(item => path.dirname(item.file) === root)
    assert.equal(pdfWrites.length, 1)
    assert.equal(pdfWrites[0].file === target, false, 'the target must not be written in place')
    assert.match(path.basename(pdfWrites[0].file), /^\.out\.pdf\..+\.tmp$/)
    assert.equal(pdfWrites[0].options?.flag, 'wx')
    assert.deepEqual(await readdir(root), ['out.pdf'], 'no staging temp file may remain after publish')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#5979 a failed PDF staging write preserves the existing target and cleans up its temp file', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-5979-pdf-fail-')))
  try {
    const target = path.join(root, 'out.pdf')
    await writeFile(target, 'ORIGINAL PDF BYTES')
    const write = async (file, data, options) => {
      if (path.dirname(file) !== root) return writeFile(file, data, options)
      await writeFile(file, 'partial', options)
      throw new Error('disk full while staging print PDF')
    }
    await assert.rejects(
      runPdf({ root, filePath: target, write }),
      /disk full while staging print PDF/,
    )
    assert.equal(await readFile(target, 'utf8'), 'ORIGINAL PDF BYTES')
    assert.deepEqual(await readdir(root), ['out.pdf'], 'failed staging must remove the temp file')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('#5979 writePrintPdfAtomic fsyncs the staged handle before renaming', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'forma-5979-pdf-order-')))
  try {
    const target = path.join(root, 'out.pdf')
    await writeFile(target, 'OLD')
    const order = []
    let stagedPath = ''
    const result = await writePrintPdfAtomic(target, Buffer.from('NEW PDF'), writeFile, {
      openFile: async (file) => {
        stagedPath = file
        order.push('open')
        return {
          async sync() { order.push('sync') },
          async close() { order.push('close') },
        }
      },
      renameFile: async (from, to) => {
        order.push('rename')
        assert.equal(from, stagedPath)
        assert.equal(to, target)
        await rename(from, to)
      },
    })
    assert.equal(result, undefined)
    assert.deepEqual(order, ['open', 'sync', 'close', 'rename'])
    assert.equal(await readFile(target, 'utf8'), 'NEW PDF')
    assert.deepEqual(await readdir(root), ['out.pdf'])
    assert.match(path.basename(stagedPath), /^\.out\.pdf\..+\.tmp$/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
