import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { Editor } from './engine'
import { sourceFonts } from './font-matching'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { blank, defaultTextStyle, node } from './model'

const NOTO_BYTES = new Uint8Array(readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)))
const dejavuB64 = readFileSync(new URL('../public/fonts/dejavu/DejaVuSans.ttf', import.meta.url)).toString('base64')
const abeezeeB64 = readFileSync(new URL('../public/fonts/abeezee/ABeeZee-Regular.ttf', import.meta.url)).toString('base64')
const notoB64 = readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)).toString('base64')

function fallbackDocument() {
  const doc = blank('fallback layout 1263')
  doc.schemaVersion = 18
  const textFill = [{
    id: 'f0', kind: 'solid' as const, color: '#111111', opacity: 1, visible: true,
    blend: 'normal' as const, stops: [], angle: 0, fit: 'cover' as const,
  }]
  const missingId = '11111111-1111-4111-8111-111111111111'
  const glyphsId = '22222222-2222-4222-8222-222222222222'
  const missing = node('text', 8, 8, 84, 72)
  missing.id = missingId
  missing.text = 'WIDEHEADLINE'
  missing.fontSize = 24
  missing.textStyle = {
    ...defaultTextStyle(), fontId: 'default', wrap: true, weight: 700,
    lineHeight: 1, lineBoxBaseline: 'sketch-fixed-advance',
  }
  missing.fills = textFill
  const glyphs = node('text', 8, 120, 260, 48)
  glyphs.id = glyphsId
  glyphs.text = 'AB中文CD'
  glyphs.fontSize = 24
  glyphs.textStyle = {
    ...defaultTextStyle(), fontId: 'default', wrap: true, lineHeight: 1, fallbacks: ['default'],
  }
  glyphs.fills = textFill
  doc.designSystem = {
    collections: {}, variables: {}, activeModes: {}, styles: {}, libraries: {},
    sketchContainers: {
      nodeMetadata: {
        [missingId]: { bindings: { sketchSourceFonts: JSON.stringify({ style: 'YouSheBiaoTiHei' }) } },
        [glyphsId]: { bindings: { sketchSourceFonts: JSON.stringify({ style: 'ABeeZee-Regular' }) } },
      },
    },
  }
  doc.nodes = { [missingId]: missing, [glyphsId]: glyphs }
  doc.pages[0].children = [missingId, glyphsId]
  return { doc, missingId, glyphsId }
}

const RENDER_OPTIONS = JSON.stringify({
  pageId: 'placeholder',
  width: 320,
  height: 180,
  view: { x: 0, y: 0, zoom: 1 },
  transparent: false,
  grid: false,
  rasterProfile: 'analytic',
})

test('real WASM host fallback changes layout and pixels while Editor preserves source font names (#1263)', () => {
  const { doc, missingId, glyphsId } = fallbackDocument()
  const renderOptions = JSON.stringify({ ...JSON.parse(RENDER_OPTIONS), pageId: doc.pages[0].id })
  const payload = JSON.stringify([
    { family: 'ABeeZee', postscript: 'ABeeZee-Regular', data: abeezeeB64, index: 0 },
    { family: 'DejaVu Sans', postscript: 'DejaVuSans', data: dejavuB64, index: 0, sketchSystemFallback: true },
    { family: 'Noto Sans SC', postscript: 'NotoSansSC-Regular', data: notoB64, index: 0, sketchSystemFallback: true },
  ])
  const engine = new VectorEngine()
  try {
    engine.load_font(NOTO_BYTES)
    engine.load_document(JSON.stringify(doc))
    const portableMissing = JSON.parse(engine.text_layout(JSON.stringify(doc.nodes[missingId])))
    const portableGlyphs = JSON.parse(engine.text_layout(JSON.stringify(doc.nodes[glyphsId])))
    const portablePng = engine.render_png(renderOptions)
    expect(portableMissing.glyphs.every((glyph: { fontId: string }) => glyph.fontId === 'default')).toBe(true)
    expect(portableGlyphs.glyphs.every((glyph: { fontId: string }) => glyph.fontId === 'default')).toBe(true)

    expect(engine.load_local_fonts(payload)).toBeGreaterThanOrEqual(2)
    const missingLayout = JSON.parse(engine.text_layout(JSON.stringify(doc.nodes[missingId])))
    const glyphLayout = JSON.parse(engine.text_layout(JSON.stringify(doc.nodes[glyphsId])))
    const hostPng = engine.render_png(renderOptions)
    expect(hostPng).not.toEqual(portablePng)

    // Missing source font: layout and glyphs both move to the host fallback.
    expect(missingLayout.glyphs.every((glyph: { fontId: string }) => glyph.fontId.startsWith('\0host:'))).toBe(true)
    expect(missingLayout.lines).toHaveLength(1)
    expect(Number.isFinite(missingLayout.width)).toBe(true)
    expect(missingLayout.width).toBeGreaterThan(84)
    expect(missingLayout.width).toBeLessThan(84 * 4)
    expect(Number.isFinite(missingLayout.height)).toBe(true)
    expect(missingLayout.height).toBeGreaterThan(0)
    expect(missingLayout.height).toBeLessThanOrEqual(24 * 4)

    // Resolved source face with uncovered glyphs: only the CJK clusters fall
    // back, keeping the authored face and layout metrics for Latin.
    const fontIds = glyphLayout.glyphs.map((glyph: { fontId: string }) => glyph.fontId)
    expect(fontIds.some((fontId: string) => fontId === 'default')).toBe(true)
    expect(fontIds.some((fontId: string) => fontId.startsWith('\0host:'))).toBe(true)

    const editor = new Editor(doc)
    try {
      expect(editor.state.doc.nodes[missingId].textStyle?.fontId).toBe('default')
      expect(sourceFonts(editor.state.doc, editor.state.doc.nodes[missingId])).toEqual({ style: 'YouSheBiaoTiHei' })
      expect(editor.state.doc.nodes[glyphsId].textStyle?.fontId).toBe('default')
      expect(sourceFonts(editor.state.doc, editor.state.doc.nodes[glyphsId])).toEqual({ style: 'ABeeZee-Regular' })
      const result = editor.change('keep font source', draft => { draft.nodes[missingId].opacity = 0.5 })
      expect(result?.status).toBe('committed')
      expect(sourceFonts(editor.state.doc, editor.state.doc.nodes[missingId])).toEqual({ style: 'YouSheBiaoTiHei' })
      expect(editor.state.doc.nodes[missingId].textStyle?.fontId).toBe('default')
    } finally {
      editor.dispose()
    }
  } finally {
    engine.free()
  }
})
