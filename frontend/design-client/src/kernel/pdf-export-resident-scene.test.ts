import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { VectorEngine } from '../generated/design-kernel/design_kernel'
import { blank, node, type DesignDocument } from '../model'
import {
  activateDocumentFonts,
  initializePicking,
  kernelLayout,
  kernelPdfVector,
  kernelPdfVectorPages,
  releaseResidentComponentBase,
  residentComponentDocumentId,
} from './picking'

beforeAll(async () => {
  await initializePicking({
    wasm: readFileSync(new URL('../../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    font: readFileSync(new URL('../../public/fonts/NotoSansSC.ttf', import.meta.url)),
  })
})

// Every document the main-thread engine is told to install, in order (by name:
// blank() gives each document a fresh id).
const engineLoadDocument = VectorEngine.prototype.load_document
const engineLoadFonts = VectorEngine.prototype.load_document_fonts
let installed: string[]
let fontLoads: string[]
beforeEach(() => {
  installed = []
  fontLoads = []
  vi.spyOn(VectorEngine.prototype, 'load_document').mockImplementation(function (this: VectorEngine, json) {
    installed.push((JSON.parse(json) as DesignDocument).name)
    return engineLoadDocument.call(this, json)
  })
  vi.spyOn(VectorEngine.prototype, 'load_document_fonts').mockImplementation(function (this: VectorEngine, json) {
    fontLoads.push(json)
    return engineLoadFonts.call(this, json)
  })
})
afterEach(() => { vi.restoreAllMocks() })

function source(name: string, components = false): DesignDocument {
  const doc = blank(name)
  const frame = node('frame', 10, 20, 120, 60)
  if (components) frame.component = { variants: {}, properties: {} }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  return doc
}
const pdfMagic = (bytes: Uint8Array) => new TextDecoder().decode(bytes.subarray(0, 4))
/** Drops whatever the previous test left resident; the release itself installs the stub. */
function startWithoutResident() {
  releaseResidentComponentBase()
  installed = []
}

test('a PDF export leaves no export copy in the engine of a document without components', () => {
  startWithoutResident()
  const doc = source('pdf-plain')
  const pdf = kernelPdfVector(doc, doc.pages[0].id, 400, 300, false)
  expect(pdfMagic(pdf)).toBe('%PDF')
  expect(installed).toEqual(['pdf-plain', 'released'])
})

test('a PDF book export leaves no export copy in the engine of a document without components', () => {
  startWithoutResident()
  const doc = source('pdf-book-plain')
  const pdf = kernelPdfVectorPages(doc, [{ pageId: doc.pages[0].id, width: 400, height: 300 }])
  expect(pdfMagic(pdf)).toBe('%PDF')
  expect(installed).toEqual(['pdf-book-plain', 'released'])
})

test('a PDF export puts the resident component document back', () => {
  const resident = kernelLayout(source('pdf-resident', true))
  expect(residentComponentDocumentId()).toBe(resident.id)
  const doc = source('pdf-book')
  const pdf = kernelPdfVectorPages(doc, [{ pageId: doc.pages[0].id, width: 400, height: 300 }])
  expect(pdfMagic(pdf)).toBe('%PDF')
  expect(installed.slice(-2)).toEqual(['pdf-book', resident.name])
  expect(residentComponentDocumentId()).toBe(resident.id)
})

test('a failed PDF export still puts the resident scene back and rethrows its own error', () => {
  vi.spyOn(VectorEngine.prototype, 'export_pdf_vector').mockImplementation(() => { throw new Error('export failed') })
  startWithoutResident()
  const doc = source('pdf-failing')
  expect(() => kernelPdfVector(doc, doc.pages[0].id, 400, 300, false)).toThrow('export failed')
  expect(installed).toEqual(['pdf-failing', 'released'])
  const resident = kernelLayout(source('pdf-failing-resident', true))
  installed = []
  const book = source('pdf-failing-book')
  expect(() => kernelPdfVector(book, book.pages[0].id, 400, 300, false)).toThrow('export failed')
  expect(installed.slice(-2)).toEqual(['pdf-failing-book', resident.name])
  expect(residentComponentDocumentId()).toBe(resident.id)
})

test('the fonts the module tracks before a PDF export are the ones it tracks after it', () => {
  startWithoutResident()
  const shown = source('pdf-shown'), exported = source('pdf-exported')
  shown.fonts = {}
  exported.fonts = {}
  activateDocumentFonts(shown)
  fontLoads = []
  expect(pdfMagic(kernelPdfVector(exported, exported.pages[0].id, 400, 300, false))).toBe('%PDF')
  // The export installed its own fonts; the shown document's go back in.
  expect(fontLoads).toEqual(['{}', '{}'])
  fontLoads = []
  // Fonts that are already tracked are not installed a second time.
  activateDocumentFonts(shown)
  expect(fontLoads).toEqual([])
})
