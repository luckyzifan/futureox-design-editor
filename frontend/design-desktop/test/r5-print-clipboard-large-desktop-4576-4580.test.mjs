import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runHostPrint, validatePrintRequest } from '../src/window-integration.mjs'
import { desktopText } from '../src/native-locale.mjs'
import { readDesignClipboard } from '../src/clipboard.mjs'
import { LargeDocumentHost } from '../src/large-document.mjs'

test('#4576 validatePrintRequest allows literal URLs in title/alt/sheet text while rejecting external refs', () => {
  const safeHtml = `<!doctype html><html><head><title>https://example.com/design</title><style>.sheet-title{font-size:10px}</style></head><body><section class="sheet"><div class="sheet-title">https://docs.example.com/spec</div><img src="data:image/png;base64,iVBORw0KGgo=" alt="https://example.com/card" /></section></body></html>`
  const validated = validatePrintRequest({
    mode: 'pdf',
    html: safeHtml,
    scaleFactor: 250,
    marginsType: 'minimum',
  })
  assert.equal(validated.mode, 'pdf')
  assert.equal(validated.marginsType, 'minimum')

  assert.throws(
    () => validatePrintRequest({ mode: 'pdf', html: '<img src="https://evil.example/a.png" />' }),
    TypeError,
  )
  assert.throws(
    () => validatePrintRequest({ mode: 'pdf', html: '<style>body{background:url(https://evil.example/bg.png)}</style>' }),
    TypeError,
  )
  assert.throws(
    () => validatePrintRequest({ mode: 'pdf', html: '<a href="https://evil.example">link</a>' }),
    TypeError,
  )
})

test('#4576 runHostPrint clamps PDF scale to 2.0, supports minimum margins, and converts printer custom margins to px', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'forma-r5-print-'))
  try {
    const pdfCalls = []
    const printCalls = []
    class StubWindow extends EventEmitter {
      constructor() {
        super()
        this.destroyed = false
        this.webContents = Object.assign(new EventEmitter(), {
          setWindowOpenHandler() {},
          print(opts, cb) {
            printCalls.push(opts)
            cb(true, '')
          },
          async printToPDF(opts) {
            pdfCalls.push(opts)
            return Buffer.from('%PDF-1.4\n%%EOF\n')
          },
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
    const outPdf = path.join(dir, 'out.pdf')

    const pdfRes = await runHostPrint({
      BrowserWindow: StubWindow,
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath: outPdf }) },
      parentWindow,
      session: { partition: 'isolated' },
      text: desktopText.en,
      value: {
        mode: 'pdf',
        html: '<!doctype html><html><body><p>https://example.com</p></body></html>',
        scaleFactor: 300,
        marginsType: 'minimum',
        filename: 'out.pdf',
      },
      writeFile,
    })
    assert.equal(pdfRes.status, 'ok')
    assert.equal(pdfCalls.length, 1)
    assert.equal(pdfCalls[0].scale, 2)
    assert.ok(Math.abs(pdfCalls[0].margins.top - 5 / 25.4) < 1e-4)

    await runHostPrint({
      BrowserWindow: StubWindow,
      dialog: { showSaveDialog: async () => ({ canceled: true }) },
      parentWindow,
      session: { partition: 'isolated' },
      text: desktopText.en,
      value: {
        mode: 'print',
        html: '<!doctype html><html><body><p>sheet</p></body></html>',
        margins: { top: 1, right: 0.5, bottom: 1, left: 0.5 },
      },
      writeFile,
    })
    await runHostPrint({
      BrowserWindow: StubWindow,
      dialog: { showSaveDialog: async () => ({ canceled: true }) },
      parentWindow,
      session: { partition: 'isolated' },
      text: desktopText.en,
      value: {
        mode: 'print',
        html: '<!doctype html><html><body><p>sheet</p></body></html>',
        marginsType: 'minimum',
      },
      writeFile,
    })
    assert.equal(printCalls.length, 2)
    assert.deepEqual(printCalls[0].margins, { marginType: 'custom', top: 96, right: 48, bottom: 96, left: 48 })
    assert.deepEqual(printCalls[1].margins, { marginType: 'custom', top: 19, right: 19, bottom: 19, left: 19 })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#4577 readClipboard does not let webpage prose inline svg icons hijack text paste', async () => {
  const html = '<article><p>Read this article paragraph copied from a webpage</p><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M0 0h16v16H0z"/></svg></article>'
  const clipboard = {
    read: async () => [{
      types: ['text/html', 'text/plain'],
      async getType(type) {
        if (type === 'text/html') return new Blob([html], { type })
        return new Blob(['Read this article paragraph copied from a webpage'], { type })
      },
    }],
  }
  const result = await readDesignClipboard(clipboard, 1024 * 1024)
  assert.equal(result.svg, undefined)
  assert.equal(result.text, 'Read this article paragraph copied from a webpage')
})

test('#4579 LargeDocumentHost evicts remembered scene snapshots whose backing .scene file was unlinked on disk', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'forma-large-scene-'))
  try {
    const win = { isDestroyed: () => false, webContents: { id: 11 } }
    const dialog = { showOpenDialog: async () => ({ canceled: false, filePaths: ['/fixture.sketch'] }) }
    let live
    let calls = 0
    const payload = Buffer.from('scene-bytes-v1')
    const host = new LargeDocumentHost(async (method, params) => {
      if (method === 'large.open') {
        live = {
          owner: { documentId: params.documentId, sessionEpoch: params.sessionEpoch },
          revision: 0,
          name: 'fixture.sketch',
          format: 'sketch',
          expandedBytes: 1024,
          maxExpandedBytes: 1024 * 1024,
          indexedObjects: 10,
          dirty: false,
          undoCount: 0,
          redoCount: 0,
        }
        return live
      }
      if (method === 'large.canvasSnapshot') {
        calls += 1
        const keys = params.materialKeys
        const scope = keys ? createHash('sha256').update([...keys].sort().join(',')).digest('hex') : undefined
        const suffix = scope ? `-${scope}` : ''
        const filePath = path.join(dir, `canvas-native-0${suffix}.scene`)
        await writeFile(filePath, payload)
        return {
          owner: live.owner,
          revision: 0,
          path: filePath,
          scope,
          bytes: payload.length,
          store: {
            generation: `${live.owner.documentId}:${live.owner.sessionEpoch}:0${suffix}`,
            documentId: live.owner.documentId,
            bytes: payload.length,
            nodes: 2,
            footerHash: Array(32).fill(7),
          },
          pageId: 'p',
          stageId: 's',
          nodes: 2,
          roots: keys?.length ?? 1,
          bounds: { x: 0, y: 0, width: 100, height: 100 },
          rasterProfile: 'figma',
          colorManaged: true,
          warnings: [],
        }
      }
      throw new Error(method)
    }, dialog, () => win)

    const opened = await host.open()
    const req = { owner: opened.owner, expectedRevision: 0 }
    const first = await host.canvasSnapshot(req)
    assert.equal(calls, 1)
    const second = await host.canvasSnapshot(req)
    assert.equal(second.token, first.token)
    assert.equal(calls, 1)

    const grant = host.resolveCanvasSnapshot(first.token, 11)
    await unlink(grant.descriptor.path)
    const regenerated = await host.canvasSnapshot(req)
    assert.equal(calls, 2)
    assert.notEqual(regenerated.token, first.token)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
