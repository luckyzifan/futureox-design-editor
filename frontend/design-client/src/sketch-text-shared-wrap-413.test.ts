import { parseDocumentJson } from './document-compact-json'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { Editor } from './engine'
import { emptySystem, installLibrary, prepareSketchLibrary } from './design-system'
import {
  VectorEngine,
  export_sketch_json,
  import_sketch_json,
} from './generated/design-kernel/design_kernel'
import { kernelLayout } from './kernel/picking'
import {
  blank,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { applyAssetTextStyle, editAssetStyles, type Typography } from './sketch-shared-style'
import {
  createSketchTextStyle,
  detachSketchTextStyle,
  resetSketchTextStyle,
  updateSketchTextStyle,
} from './sketch-text-style'

const NOTO_BYTES = readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))

function fixture(): { document: DesignDocument; source: DesignNode } {
  const bytes = readFileSync(
    new URL(
      '../../../testing/fixtures/sketch-public-20261105/Simple-Sketch-Wireframe-Kit/wireframe_kit_chevalier.sketch',
      import.meta.url,
    ),
  )
  const document = validateDocument(parseDocumentJson(import_sketch_json(bytes)).document)
  const source = Object.values(document.nodes).find(
    value => value.text?.length === 815 && value.width === 260 && value.height === 356,
  )
  if (!source) throw new Error('815-character fixed Sketch text was not imported')
  expect(source.styleRefs?.textStyle).toBeTruthy()
  return { document, source }
}

function measureLines(target: DesignNode): { lines: { start: number; end: number; width: number; y: number; height: number }[] } {
  const engine = new VectorEngine()
  try {
    engine.load_font(NOTO_BYTES)
    return JSON.parse(engine.text_layout(JSON.stringify(target)))
  } finally {
    engine.free()
  }
}

test('production layout, Editor lifecycle, FD save/reopen, PNG render, and Sketch export keep shared-style fixed-box wrap and baseline', () => {
  const { document, source } = fixture()
  const authoredBaseline = source.textStyle?.lineBoxBaseline
  expect(source.textStyle?.wrap).toBe(true)
  expect(['nearest-point', 'sketch-font-leading', 'sketch-fixed-advance']).toContain(authoredBaseline)

  const resolved = kernelLayout(document).nodes[source.id]
  expect(resolved.textStyle?.wrap).toBe(true)
  expect(resolved.textStyle?.lineBoxBaseline).toBe(authoredBaseline)
  expect(resolved.width).toBe(260)
  expect(resolved.height).toBe(356)
  expect(resolved.text).toBe(source.text)

  const layout = measureLines(resolved)
  expect(layout.lines.length).toBeGreaterThanOrEqual(18)
  for (const line of layout.lines) {
    expect(line.width).toBeLessThanOrEqual(262)
  }

  // Full Editor preparation, shared-style edit, undo/redo, and FD JSON round-trip
  const editor = new Editor(document)
  try {
    const live = editor.state.doc.nodes[source.id]
    expect(live.textStyle?.wrap).toBe(true)
    expect(live.textStyle?.lineBoxBaseline).toBe(authoredBaseline)
    expect(measureLines(live).lines.length).toBe(layout.lines.length)

    const styleId = source.styleRefs!.textStyle!
    expect(
      editAssetStyles(editor, editor.authoredDocument, [styleId], s => {
        ;(s.value as Typography).fontSize = 14
      }),
    ).toBe(true)
    expect(editor.state.doc.nodes[source.id].fontSize).toBe(14)
    expect(editor.state.doc.nodes[source.id].textStyle?.wrap).toBe(true)
    expect(editor.state.doc.nodes[source.id].textStyle?.lineBoxBaseline).toBe(authoredBaseline)

    editor.undo()
    expect(editor.state.doc.nodes[source.id].fontSize).toBe(13)
    expect(editor.state.doc.nodes[source.id].textStyle?.wrap).toBe(true)
    editor.redo()
    expect(editor.state.doc.nodes[source.id].fontSize).toBe(14)
    expect(editor.state.doc.nodes[source.id].textStyle?.wrap).toBe(true)
    editor.undo()

    // FD save & reopen
    const fdSaved = JSON.stringify(editor.authoredDocument)
    const fdReopened = validateDocument(JSON.parse(fdSaved))
    const editor2 = new Editor(fdReopened)
    try {
      const reopenedNode = editor2.state.doc.nodes[source.id]
      expect(reopenedNode.textStyle?.wrap).toBe(true)
      expect(reopenedNode.textStyle?.lineBoxBaseline).toBe(authoredBaseline)
      expect(measureLines(reopenedNode).lines.length).toBe(layout.lines.length)
    } finally {
      editor2.dispose()
    }

    // Minimal isolated 300x400 CPU RGBA/PNG verification proving multi-line vertical ink distribution
    const isolated = blank('Minimal 413 Render')
    isolated.schemaVersion = 38
    isolated.designSystem = structuredClone(editor.authoredDocument.designSystem)
    const box = structuredClone(editor.authoredDocument.nodes[source.id])
    box.transform = [1, 0, 0, 1, 20, 20]
    isolated.nodes = { [box.id]: box }
    isolated.pages[0].children = [box.id]
    const engine = new VectorEngine()
    try {
      engine.load_font(NOTO_BYTES)
      engine.load_document(JSON.stringify(isolated))
      const opts = JSON.stringify({
        pageId: isolated.pages[0].id,
        width: 300,
        height: 400,
        view: { x: 0, y: 0, zoom: 1 },
        rasterProfile: 'analytic',
      })
      const png = engine.render_png(opts)
      expect(png.subarray(0, 8)).toEqual(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]))
      const rgba = engine.render_rgba(opts)
      let topBandInk = 0
      let lowerBandInk = 0
      for (let y = 20; y < 55; y++) {
        for (let x = 20; x < 280; x++) {
          const off = (y * 300 + x) * 4
          if (rgba[off] < 240 || rgba[off + 1] < 240 || rgba[off + 2] < 240) topBandInk++
        }
      }
      for (let y = 180; y < 320; y++) {
        for (let x = 20; x < 280; x++) {
          const off = (y * 300 + x) * 4
          if (rgba[off] < 240 || rgba[off + 1] < 240 || rgba[off + 2] < 240) lowerBandInk++
        }
      }
      expect(topBandInk).toBeGreaterThan(100)
      expect(lowerBandInk).toBeGreaterThan(200)
    } finally {
      engine.free()
    }

    // Sketch export & reopen round-trip
    const sketchBytes = export_sketch_json(JSON.stringify(editor.authoredDocument))
    const sketchReopened = validateDocument(parseDocumentJson(import_sketch_json(sketchBytes)).document)
    const roundTripped = kernelLayout(sketchReopened).nodes[source.id]
    expect(roundTripped.textStyle?.wrap).toBe(true)
    expect(roundTripped.textStyle?.lineBoxBaseline).toBe(authoredBaseline)
    expect(roundTripped.sizing).toMatchObject({ width: 'fixed', height: 'fixed' })
    expect(measureLines(roundTripped).lines.length).toBe(layout.lines.length)
  } finally {
    editor.dispose()
  }
})

test('user-created shared styles, explicit wrap=false layers, reset, update, and partial textRuns overrides never reverse-clobber wrap', () => {
  const doc = blank('Shared Text Wrap Matrix')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()

  const headingAuto = node('text', 0, 0, 120, 24)
  headingAuto.text = 'Single line heading without wrapping'
  headingAuto.fontSize = 18
  headingAuto.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  headingAuto.textStyle = { ...defaultTextStyle(), wrap: false }
  headingAuto.fills = [paint('#222222')]

  const bodyFixed = node('text', 0, 40, 160, 200)
  bodyFixed.text =
    'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Phasellus ligula ipsum, volutpat eget semper id.'
  bodyFixed.fontSize = 13
  bodyFixed.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  bodyFixed.textStyle = { ...defaultTextStyle(), wrap: true, lineBoxBaseline: 'nearest-point' }
  bodyFixed.fills = [paint('#222222')]
  bodyFixed.textRuns = [
    { start: 0, end: 5, color: '#222222' },
    { start: 6, end: 11, color: '#e11d48', fontSize: 20 },
  ]

  const unstyledFixed = node('text', 0, 260, 160, 120)
  unstyledFixed.text = bodyFixed.text
  unstyledFixed.fontSize = 13
  unstyledFixed.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  unstyledFixed.textStyle = { ...defaultTextStyle(), wrap: true, lineBoxBaseline: 'nearest-point' }
  unstyledFixed.fills = [paint('#333333')]

  doc.nodes = {
    [headingAuto.id]: headingAuto,
    [bodyFixed.id]: bodyFixed,
    [unstyledFixed.id]: unstyledFixed,
  }
  doc.pages[0].children = [headingAuto.id, bodyFixed.id, unstyledFixed.id]

  const editor = new Editor(doc)
  try {
    // Create shared text style from auto-width (`wrap: false`) heading (no sharedStyleFidelity entry)
    editor.select([headingAuto.id])
    const styleId = createSketchTextStyle(editor, 'Shared Body')!
    expect(styleId).toBeTruthy()

    // Apply to fixed-box `bodyFixed`: must keep `wrap: true` and `lineBoxBaseline: 'nearest-point'`
    editor.change('Apply shared text style to fixed box', draft => {
      const target = draft.nodes[bodyFixed.id]
      const shared = draft.designSystem!.styles[styleId].value as Typography
      applyAssetTextStyle(draft, target, styleId, shared)
      target.styleRefs = { textStyle: styleId }
      // Restore partial highlight run after initial apply
      target.textRuns = [
        { start: 0, end: 5, color: '#222222', fontSize: 18 },
        { start: 6, end: 11, color: '#e11d48', fontSize: 24 },
      ]
    })

    expect(editor.state.doc.nodes[bodyFixed.id].textStyle?.wrap).toBe(true)
    expect(editor.state.doc.nodes[bodyFixed.id].textStyle?.lineBoxBaseline).toBe('nearest-point')
    expect(editor.state.doc.nodes[headingAuto.id].textStyle?.wrap).toBe(false)
    expect(editor.state.doc.nodes[unstyledFixed.id].textStyle?.wrap).toBe(true)
    expect(measureLines(editor.state.doc.nodes[bodyFixed.id]).lines.length).toBeGreaterThanOrEqual(4)
    expect(measureLines(editor.state.doc.nodes[headingAuto.id]).lines.length).toBe(1)

    // Detach auto-width heading, edit its size to 15, and push update back to styleId:
    // must update inherited size on bodyFixed WITHOUT clobbering bodyFixed's wrap=true,
    // lineBoxBaseline, or partial highlight run!
    editor.select([headingAuto.id])
    expect(detachSketchTextStyle(editor)).toBe(true)
    editor.update([headingAuto.id], n => {
      n.fontSize = 15
    })
    editor.select([headingAuto.id])
    expect(updateSketchTextStyle(editor, styleId)).toBe(true)

    const updatedFixed = editor.state.doc.nodes[bodyFixed.id]
    expect(updatedFixed.fontSize).toBe(15)
    expect(updatedFixed.textStyle?.wrap).toBe(true)
    expect(updatedFixed.textStyle?.lineBoxBaseline).toBe('nearest-point')
    expect(updatedFixed.textRuns).toEqual([
      { start: 0, end: 5, color: '#222222', fontSize: 15 },
      { start: 6, end: 11, color: '#e11d48', fontSize: 24 },
    ])
    expect(editor.state.doc.nodes[headingAuto.id].textStyle?.wrap).toBe(false)

    // Resetting text style on fixed box also preserves wrap=true and lineBoxBaseline
    editor.select([bodyFixed.id])
    expect(resetSketchTextStyle(editor)).toBe(true)
    expect(editor.state.doc.nodes[bodyFixed.id].fontSize).toBe(15)
    expect(editor.state.doc.nodes[bodyFixed.id].textStyle?.wrap).toBe(true)
    expect(editor.state.doc.nodes[bodyFixed.id].textStyle?.lineBoxBaseline).toBe('nearest-point')
  } finally {
    editor.dispose()
  }
})

test('installed Sketch library shared text style preserves sharedStyleFidelity model and fixed-box wrapping', async () => {
  const { document: libSource, source: libText } = fixture()
  const localStyleId = libText.styleRefs!.textStyle!

  const consumer = blank('Library Consumer')
  consumer.schemaVersion = 38
  consumer.designSystem = emptySystem()
  const pkg = await prepareSketchLibrary(libSource, consumer)
  installLibrary(consumer, pkg)
  const system = consumer.designSystem!

  const installedStyleId = `${pkg.id}/${localStyleId}`
  expect(system.styles[installedStyleId]?.kind).toBe('text')
  const fidelity = system.sketchContainers?.sharedStyleFidelity as Record<string, { model?: unknown }> | undefined
  expect(fidelity?.[installedStyleId]?.model).toBeTruthy()

  const paragraph = node('text', 20, 20, 260, 356)
  paragraph.text = libText.text
  paragraph.fontSize = 12
  paragraph.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  paragraph.textStyle = { ...defaultTextStyle(), wrap: true, lineBoxBaseline: 'sketch-font-leading' }
  paragraph.fills = [paint('#333333')]
  consumer.nodes[paragraph.id] = paragraph
  consumer.pages[0].children.push(paragraph.id)
  applyAssetTextStyle(consumer, paragraph, installedStyleId, system.styles[installedStyleId].value as Typography)
  paragraph.styleRefs = { textStyle: installedStyleId }
  expect(readSketchNodeBinding(consumer, paragraph, 'sketchSourceFonts')).toContain('HelveticaNeue-Bold')

  const editor = new Editor(consumer)
  try {
    const resolved = editor.state.doc.nodes[paragraph.id]
    expect(resolved.textStyle?.wrap).toBe(true)
    expect(resolved.textStyle?.lineBoxBaseline).toBe('sketch-font-leading')
    expect(measureLines(resolved).lines.length).toBeGreaterThanOrEqual(18)
  } finally {
    editor.dispose()
  }
})
