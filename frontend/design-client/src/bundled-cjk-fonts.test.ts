// Real bytes and the real WASM kernel. No synthetic face substitutes here.
import { expect, test } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { blank, defaultTextStyle, node } from './model'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { suggestDocumentFont, substituteMissingFonts } from './font-substitution'
import { BUNDLED_CJK_FONTS, bundledCjkFontId, documentFontBudgetAllows, MAX_DOCUMENT_FONTS, MAX_DOCUMENT_FONT_TOTAL_BYTES } from './bundled-cjk-fonts'
import { loadBundledCjkTypeface } from './bundled-import-fonts'
import { activateDocumentFonts, kernelSvgPaths } from './kernel/picking'

const signal = () => new AbortController().signal
const faceOf = (family: string) => BUNDLED_CJK_FONTS.find(face => face.family === family)!

test('every bundled CJK manifest entry matches the shipped file bytes', () => {
  for (const face of BUNDLED_CJK_FONTS) {
    const bytes = readFileSync(new URL(`../public/fonts/${face.file}`, import.meta.url))
    expect(bytes.length, face.family).toBe(face.bytes)
    expect(createHash('sha256').update(bytes).digest('hex'), face.family).toBe(face.sha)
    expect(createHash('sha1').update(bytes).digest('hex'), face.family).toBe(face.sha1)
  }
})

test('a bundled CJK face loads as the verified document resource the kernel names', async () => {
  const face = faceOf('Noto Sans TC')
  const resource = await loadBundledCjkTypeface(bundledCjkFontId(face), signal())
  expect(resource.index).toBe(0)
  expect(resource.postscript).toBe(face.postscript)
  expect(resource.family).toBe('Noto Sans TC Regular')
  expect(Math.floor((resource.data.length * 3) / 4)).toBe(face.bytes)
  // The id is the file digest, so a different build can never alias another file.
  expect(bundledCjkFontId(face)).toBe(`${face.sha}-0`)
})

test('document font budget mirrors the kernel limit for a regional face', () => {
  const face = faceOf('Noto Sans TC')
  expect(documentFontBudgetAllows(undefined, face)).toBe(true)
  const wire = (bytes: number) => 'A'.repeat(Math.ceil((bytes * 4) / 3))
  expect(documentFontBudgetAllows({ a: { data: wire(MAX_DOCUMENT_FONT_TOTAL_BYTES - face.bytes) } }, face)).toBe(true)
  expect(documentFontBudgetAllows({ a: { data: wire(MAX_DOCUMENT_FONT_TOTAL_BYTES - face.bytes + 8) } }, face)).toBe(false)
  // A batch queues bytes that are not in the document yet: the total byte
  // budget rejects when exceeded and the derived count trips before summing.
  const hk = faceOf('Noto Sans HK'), jp = faceOf('Noto Sans JP'), kr = faceOf('Noto Sans KR')
  expect(documentFontBudgetAllows(undefined, jp, face.bytes, 1)).toBe(true)
  expect(documentFontBudgetAllows(undefined, hk, 0, MAX_DOCUMENT_FONTS - 1)).toBe(true)
  expect(documentFontBudgetAllows(undefined, kr, 0, 2)).toBe(face.bytes + jp.bytes + kr.bytes <= MAX_DOCUMENT_FONT_TOTAL_BYTES)
  expect(documentFontBudgetAllows(undefined, kr, MAX_DOCUMENT_FONT_TOTAL_BYTES, 2)).toBe(false)
  expect(documentFontBudgetAllows(undefined, hk, 0, MAX_DOCUMENT_FONTS)).toBe(false)
})

test('the WASM kernel shapes Traditional Han from the bundled TC face, not the built-in SC default', async () => {
  const face = faceOf('Noto Sans TC')
  const id = bundledCjkFontId(face)
  const resource = await loadBundledCjkTypeface(id, signal())
  const doc = blank('CJK 变体')
  const sc = node('text', 0, 0, 240, 80)
  sc.text = '骨直'
  sc.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  const tc = node('text', 0, 100, 240, 80)
  tc.text = sc.text
  tc.textStyle = { ...defaultTextStyle(), fontId: id }
  try {
    activateDocumentFonts({ ...doc, nodes: { [sc.id]: sc, [tc.id]: tc }, fonts: { [id]: resource } })
    const scFill = kernelSvgPaths(sc)?.fill
    const tcFill = kernelSvgPaths(tc)?.fill
    expect(scFill).toBeTruthy()
    expect(tcFill).toBeTruthy()
    expect(tcFill).not.toBe(scFill)
  } finally {
    activateDocumentFonts({ ...doc, fonts: undefined })
  }
})

test('confirming a script substitute attaches the face and rejects a mismatched digest', async () => {
  const doc = blank('替换繁中')
  doc.schemaVersion = 4
  const text = node('text', 0, 0, 200, 40)
  text.text = '龍'
  text.textStyle = defaultTextStyle()
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  doc.designSystem = { ...emptySystem(), fontSources: { [text.id]: { style: 'PingFang TC' } } }
  const tc = faceOf('Noto Sans TC'), jp = faceOf('Noto Sans JP')
  const tcId = bundledCjkFontId(tc)
  const resource = await loadBundledCjkTypeface(tcId, signal())
  const editor = new Editor(doc)
  try {
    expect(suggestDocumentFont('PingFang TC', []).fontId).toBe(tcId)
    const applied = substituteMissingFonts(editor, [{ name: 'PingFang TC', fontId: tcId, resource }])
    expect(applied.status).toBe('committed')
    expect(editor.state.doc.fonts?.[tcId]?.postscript).toBe(tc.postscript)
    expect(editor.state.doc.nodes[text.id].textStyle?.fontId).toBe(tcId)
    // A valid TC file under the JP digest must fail closed and change nothing.
    const rejected = substituteMissingFonts(editor, [{ name: 'PingFang TC', fontId: bundledCjkFontId(jp), resource }])
    expect(rejected.status).toBe('rejected')
    expect(editor.state.doc.fonts?.[bundledCjkFontId(jp)]).toBeUndefined()
  } finally {
    editor.dispose()
  }
})