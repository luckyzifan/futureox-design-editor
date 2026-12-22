import { deflateSync } from 'node:zlib'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, validateDocument, type DesignDocument } from '../../model'
import { openPlugin, pluginBundleFromZip } from './index'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

function onePixelPng(rgba: [number, number, number, number]): Uint8Array {
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = new Uint8Array(13)
  const view = new DataView(ihdr.buffer)
  view.setUint32(0, 1)
  view.setUint32(4, 1)
  ihdr[8] = 8
  ihdr[9] = 6
  const idat = deflateSync(Uint8Array.from([0, ...rgba]))
  const parts = [signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array())]
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) { out.set(part, offset); offset += part.length }
  return out
}

const inputA = onePixelPng([0, 255, 255, 255])
const inputB = onePixelPng([255, 0, 255, 255])
const outputA = onePixelPng([255, 0, 0, 255])
const outputB = onePixelPng([0, 255, 0, 255])

function base64(bytes: Uint8Array) { return Buffer.from(bytes).toString('base64') }
function dataUrl(bytes: Uint8Array) { return `data:image/png;base64,${base64(bytes)}` }

function fixture() {
  const doc = blank('Invert Image multi-node')
  const first = node('rectangle', 0, 0, 20, 20)
  first.name = 'First image'
  const second = node('rectangle', 30, 0, 20, 20)
  second.name = 'Second image'
  const firstPaint = paint('#ffffff', 'image')
  firstPaint.image = dataUrl(inputA)
  firstPaint.opacity = 0.4
  firstPaint.fit = 'contain'
  const secondPaint = paint('#ffffff', 'image')
  secondPaint.image = dataUrl(inputB)
  secondPaint.opacity = 0.9
  secondPaint.fit = 'cover'
  first.fills = [firstPaint]
  second.fills = [secondPaint]
  doc.nodes = { [first.id]: first, [second.id]: second }
  doc.pages[0].children = [first.id, second.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([first.id, second.id])
  return { editor, first, second }
}

async function bundleFor(name: string, main: string) {
  return pluginBundleFromZip(zipSync({
    'manifest.json': strToU8(JSON.stringify({ name, id: `local.${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'] })),
    'code.js': strToU8(main),
    'ui.html': strToU8('<!doctype html><p>decoder</p>'),
  }))
}

const invertPaint = `
  async function invertPaint(paint) {
    if (paint.type !== 'IMAGE') return paint
    const image = figma.getImageByHash(paint.imageHash)
    const bytes = await image.getBytesAsync()
    figma.showUI(__html__, { visible: false })
    figma.ui.postMessage(bytes)
    const newBytes = await new Promise(function (resolve) {
      figma.ui.onmessage = function (value) { resolve(value) }
    })
    const newPaint = Object.assign({}, paint)
    newPaint.imageHash = figma.createImage(newBytes).hash
    return newPaint
  }
  async function invertNode(node) {
    if (!('fills' in node)) return
    const next = []
    for (const paint of node.fills) next.push(await invertPaint(paint))
    node.fills = next
  }
`

describe('Invert Image multi-layer controller compatibility (#5103)', () => {
  it('keeps single figma.ui.onmessage handler replacement semantics', async () => {
    const editor = new Editor(blank('Single handler semantics'))
    editors.push(editor)
    const seen: string[] = []
    const run = await openPlugin(editor, await bundleFor('Handler semantics', `
      figma.showUI(__html__, { visible: false })
      figma.ui.onmessage = function () { figma.ui.postMessage('first') }
      figma.ui.onmessage = function () { figma.ui.postMessage('second') }
    `), { onPostMessage: message => seen.push(String(message)) })
    try {
      await run.deliver('probe')
      expect(seen).toEqual(['second'])
    } finally { run.close() }
  })

  it('keeps the author Promise.all race bounded without swapping the first node or closing', async () => {
    const { editor, first, second } = fixture()
    const before = encodeDocumentBinary(editor.authoredDocument)
    const requests: unknown[] = []
    const run = await openPlugin(editor, await bundleFor('Invert Image race', `
      ${invertPaint}
      Promise.all(figma.currentPage.selection.map(invertNode)).then(function () { figma.closePlugin('inverted') })
    `), { onPostMessage: message => requests.push(message) })
    try {
      await vi.waitFor(() => expect(requests).toHaveLength(2))
      expect(requests.every(request => request instanceof Uint8Array)).toBe(true)
      await run.deliver(outputA)
      await run.deliver(outputB)
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(run.closed).toBe(false)
      expect(editor.authoredDocument.nodes[first.id].fills[0].image).toBe(dataUrl(inputA))
      // The overwritten single handler cannot resolve the first request.
      expect(editor.authoredDocument.nodes[second.id].fills[0].image).not.toBe(dataUrl(outputB))
      expect(editor.authoredDocument.nodes[first.id].fills[0].image).toBe(dataUrl(inputA))
      expect(before).not.toEqual(encodeDocumentBinary(editor.authoredDocument))
    } finally { run.close() }
  })

  it('completes serial multi-node author processing with exact PNG bytes, undo/redo and FD reopen', async () => {
    const { editor, first, second } = fixture()
    const before = encodeDocumentBinary(editor.authoredDocument)
    const requests: unknown[] = []
    const run = await openPlugin(editor, await bundleFor('Invert Image serial', `
      ${invertPaint}
      ;(async function () {
        for (const selected of figma.currentPage.selection) await invertNode(selected)
        figma.closePlugin('inverted')
      })()
    `), { onPostMessage: message => requests.push(message) })
    try {
      for (const reply of [outputA, outputB]) {
        await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0))
        const request = requests.shift()
        expect(request).toBeInstanceOf(Uint8Array)
        expect((request as Uint8Array).length).toBeGreaterThan(0)
        await run.deliver(reply)
      }
      await vi.waitFor(() => expect(run.closed).toBe(true))
      expect(run.closeMessage).toBe('inverted')
      const changedDoc = editor.authoredDocument
      const firstFill = changedDoc.nodes[first.id].fills[0]
      const secondFill = changedDoc.nodes[second.id].fills[0]
      expect(firstFill).toMatchObject({ kind: 'image', image: dataUrl(outputA), opacity: 0.4, fit: 'contain' })
      expect(secondFill).toMatchObject({ kind: 'image', image: dataUrl(outputB), opacity: 0.9, fit: 'cover' })
      const changed = encodeDocumentBinary(changedDoc)
      expect(changed).not.toEqual(before)
      const reopened = validateDocument(decodeDocumentBinary(changed) as DesignDocument)
      expect(reopened.nodes[first.id].fills[0]).toMatchObject({ image: dataUrl(outputA), opacity: 0.4, fit: 'contain' })
      expect(reopened.nodes[second.id].fills[0]).toMatchObject({ image: dataUrl(outputB), opacity: 0.9, fit: 'cover' })
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      editor.redo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(changed)
    } finally { run.close() }
  })
})
