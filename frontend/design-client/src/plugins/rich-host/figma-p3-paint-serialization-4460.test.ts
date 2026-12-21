import { expect, it } from 'vitest'
import { defaultColorSettings } from '../../color'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, effect, node, paint, stroke, type DesignDocument, type DesignNode } from '../../model'
import { openPlugin, parsePluginManifest } from './index'

const manifest = parsePluginManifest({
  name: 'P3 Paint Serialization',
  id: 'qa.p3.paint.serialization',
  api: '1.0.0',
  main: 'code.js',
  editorType: ['figma'],
})

async function runMain(editor: Editor, main: string): Promise<unknown[]> {
  const messages: unknown[] = []
  const plugin = await openPlugin(editor, { manifest, main, ui: null }, { onPostMessage: value => messages.push(value) })
  try {
    expect(plugin.closed).toBe(true)
  } finally {
    plugin.close()
  }
  return messages
}

function managedDoc(space: 'display-p3' | 'srgb'): DesignDocument {
  const doc = blank(`Paint ${space}`)
  doc.schemaVersion = 3
  doc.rasterProfile = 'figma'
  doc.colorManagement = { ...defaultColorSettings(), documentSpace: space }
  return doc
}

function addNode(doc: DesignDocument, value: DesignNode): DesignNode {
  doc.nodes[value.id] = value
  doc.pages[0].children.push(value.id)
  return value
}

function p3Fixture() {
  const doc = managedDoc('display-p3')

  const solid = addNode(doc, node('rectangle', 0, 0, 40, 40))
  solid.name = 'P3Solid'
  solid.fills = [paint('color(display-p3 1 0.4 0)')]

  const stroked = addNode(doc, node('rectangle', 48, 0, 40, 40))
  stroked.name = 'P3Stroke'
  stroked.fills = []
  stroked.strokes = [stroke('color(display-p3 1 0.4 0)', 2)]

  const gradient = addNode(doc, node('rectangle', 96, 0, 40, 40))
  gradient.name = 'P3Gradient'
  const gradientPaint = paint('color(display-p3 1 0.4 0 / 0.5)', 'linear')
  gradientPaint.stops = [
    { offset: 0, color: 'color(display-p3 1 0.4 0 / 0.5)' },
    { offset: 1, color: 'color(display-p3 0 0.4 1)' },
  ]
  gradient.fills = [gradientPaint]

  const effects = addNode(doc, node('rectangle', 144, 0, 40, 40))
  effects.name = 'P3Effects'
  effects.fills = []
  const shadow = effect('shadow')
  shadow.color = 'color(display-p3 1 0.4 0)'
  shadow.opacity = 0.5
  const noise = effect('noise')
  noise.color = 'color(display-p3 1 0.4 0)'
  noise.opacity = 0.5
  noise.noise = {
    mode: 'duotone',
    density: 0.5,
    noiseSize: [4, 4],
    secondaryColor: 'color(display-p3 0 0.4 1)',
  }
  effects.effects = [shadow, noise]

  return { doc, solid, stroked, gradient, effects }
}

const readPaintsSource = (ids: { solid: string; stroked: string; gradient: string; effects: string }) => `
  const solid = figma.getNodeById(${JSON.stringify(ids.solid)})
  const stroked = figma.getNodeById(${JSON.stringify(ids.stroked)})
  const gradient = figma.getNodeById(${JSON.stringify(ids.gradient)})
  const effects = figma.getNodeById(${JSON.stringify(ids.effects)})
  figma.ui.postMessage({
    profile: figma.root.documentColorProfile,
    solid: solid.fills[0],
    stroke: stroked.strokes[0],
    gradient: gradient.fills[0],
    effects: effects.effects,
  })
  figma.closePlugin()
`

type PaintReadback = {
  profile: string
  solid: { color: { r: number; g: number; b: number }; opacity: number }
  stroke: { color: { r: number; g: number; b: number }; strokeWeight: number }
  gradient: { gradientStops: Array<{ position: number; color: { r: number; g: number; b: number; a: number } }> }
  effects: Array<{
    type: string
    color?: { r: number; g: number; b: number; a: number }
    secondaryColor?: { r: number; g: number; b: number; a?: number }
    tintColor?: { r: number; g: number; b: number; a?: number }
  }>
}

function expectP3Readback(readback: PaintReadback) {
  expect(readback.profile).toBe('DISPLAY_P3')
  expect(readback.solid.color.r).toBe(1)
  expect(readback.solid.color.g).toBe(0.4)
  expect(readback.solid.color.b).toBe(0)
  expect(readback.solid.opacity).toBe(1)
  expect(readback.stroke.color.r).toBe(1)
  expect(readback.stroke.color.g).toBe(0.4)
  expect(readback.stroke.color.b).toBe(0)
  expect(readback.stroke.strokeWeight).toBe(2)
  expect(readback.gradient.gradientStops[0]).toEqual({ position: 0, color: { r: 1, g: 0.4, b: 0, a: 0.5 } })
  expect(readback.gradient.gradientStops[1]).toEqual({ position: 1, color: { r: 0, g: 0.4, b: 1, a: 1 } })
  expect(readback.effects[0]).toMatchObject({ type: 'DROP_SHADOW', color: { r: 1, g: 0.4, b: 0, a: 0.5 } })
  expect(readback.effects[1]).toMatchObject({ type: 'NOISE', color: { r: 1, g: 0.4, b: 0, a: 0.5 } })
  expect(readback.effects[1].secondaryColor).toMatchObject({ r: 0, g: 0.4, b: 1 })
}

it('returns Display P3 channels synchronized with documentColorProfile without mutating the document or undo', async () => {
  const { doc, solid, stroked, gradient, effects } = p3Fixture()
  const ids = { solid: solid.id, stroked: stroked.id, gradient: gradient.id, effects: effects.id }
  const editor = new Editor(doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const revision = editor.state.version
    const [readback] = await runMain(editor, readPaintsSource(ids)) as PaintReadback[]
    expectP3Readback(readback)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.state.version).toBe(revision)
    expect(editor.canUndo).toBe(false)
  } finally {
    editor.dispose()
  }

  const coldDoc = decodeDocumentBinary(encodeDocumentBinary(doc)) as DesignDocument
  const cold = new Editor(coldDoc)
  try {
    const before = encodeDocumentBinary(cold.authoredDocument)
    const revision = cold.state.version
    const [readback] = await runMain(cold, readPaintsSource(ids)) as PaintReadback[]
    expectP3Readback(readback)
    expect(encodeDocumentBinary(cold.authoredDocument)).toEqual(before)
    expect(cold.state.version).toBe(revision)
    expect(cold.canUndo).toBe(false)
  } finally {
    cold.dispose()
  }
})

it('keeps sRGB and unmanaged channel controls unchanged and converts explicit sRGB in P3 documents', async () => {
  const srgb = managedDoc('srgb')
  const srgbNode = addNode(srgb, node('rectangle', 0, 0, 40, 40))
  srgbNode.fills = [paint('color(display-p3 1 0.4 0)'), paint('#ff6600'), paint('color(srgb 1 0.4 0)')]
  const srgbEditor = new Editor(srgb)
  try {
    const [srgbRead] = await runMain(srgbEditor, `
      const target = figma.getNodeById(${JSON.stringify(srgbNode.id)})
      figma.ui.postMessage({ profile: figma.root.documentColorProfile, fills: target.fills })
      figma.closePlugin()
    `) as Array<{
      profile: string
      fills: Array<{ color: { r: number; g: number; b: number } }>
    }>
    expect(srgbRead.profile).toBe('SRGB')
    expect(srgbRead.fills[0].color.g).toBe(0.3430614353491216)
    expect(srgbRead.fills[0].color.b).toBe(0)
    expect(srgbRead.fills[1].color.g).toBeCloseTo(0.4, 12)
    expect(srgbRead.fills[2].color.g).toBe(0.4)
  } finally {
    srgbEditor.dispose()
  }

  const legacy = blank('Legacy paint controls')
  const legacyNode = addNode(legacy, node('rectangle', 0, 0, 40, 40))
  legacyNode.fills = [paint('#ff6600'), paint('color(srgb 1 0.4 0)')]
  const legacyEditor = new Editor(legacy)
  try {
    const [legacyRead] = await runMain(legacyEditor, `
      const target = figma.getNodeById(${JSON.stringify(legacyNode.id)})
      figma.ui.postMessage({ profile: figma.root.documentColorProfile, fills: target.fills })
      figma.closePlugin()
    `) as Array<{
      profile: string
      fills: Array<{ color: { r: number; g: number; b: number } }>
    }>
    expect(legacyRead.profile).toBe('LEGACY')
    expect(legacyRead.fills[0].color.g).toBeCloseTo(0.4, 12)
    expect(legacyRead.fills[1].color.g).toBe(0.4)
  } finally {
    legacyEditor.dispose()
  }

  const p3 = managedDoc('display-p3')
  const p3Node = addNode(p3, node('rectangle', 0, 0, 40, 40))
  p3Node.fills = [paint('color(srgb 1 0.4 0)'), paint('#ff6600')]
  const p3Editor = new Editor(p3)
  try {
    const [p3Read] = await runMain(p3Editor, `
      const target = figma.getNodeById(${JSON.stringify(p3Node.id)})
      figma.ui.postMessage({ profile: figma.root.documentColorProfile, fills: target.fills })
      figma.closePlugin()
    `) as Array<{
      profile: string
      fills: Array<{ color: { r: number; g: number; b: number } }>
    }>
    expect(p3Read.profile).toBe('DISPLAY_P3')
    expect(p3Read.fills[0].color.r).toBeCloseTo(0.9290134873701297, 12)
    expect(p3Read.fills[0].color.g).toBeCloseTo(0.43873583328330595, 12)
    expect(p3Read.fills[0].color.b).toBeCloseTo(0.17815536634852383, 12)
    expect(p3Read.fills[1].color.r).toBe(1)
    expect(p3Read.fills[1].color.g).toBe(0.4)
    expect(p3Read.fills[1].color.b).toBe(0)
  } finally {
    p3Editor.dispose()
  }
})

it('keeps unchanged P3 solid fills byte-identical and writes P3 paint edits in display-p3 while preserving sRGB writeback', async () => {
  const { doc, solid } = p3Fixture()
  const editor = new Editor(doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    await runMain(editor, `
      const target = figma.getNodeById(${JSON.stringify(solid.id)})
      target.fills = [{ ...target.fills[0] }]
      figma.closePlugin()
    `)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)

    await runMain(editor, `
      const rect = figma.createRectangle()
      rect.name = 'P3Written'
      rect.fills = [
        { type: 'SOLID', color: { r: 1, g: 0.4, b: 0 } },
        {
          type: 'GRADIENT_LINEAR',
          gradientStops: [
            { position: 0, color: { r: 1, g: 0.4, b: 0, a: 0.5 } },
            { position: 1, color: { r: 0, g: 0.4, b: 1, a: 1 } },
          ],
        },
      ]
      rect.strokes = [{ type: 'SOLID', color: { r: 0.2, g: 0.4, b: 0.6 } }]
      rect.effects = [{
        type: 'DROP_SHADOW',
        visible: true,
        color: { r: 1, g: 0.4, b: 0, a: 0.5 },
        offset: { x: 0, y: 2 },
        radius: 4,
        spread: 0,
        blendMode: 'NORMAL',
      }]
      figma.ui.postMessage({ writtenId: rect.id })
      figma.closePlugin()
    `)
    const written = Object.values(editor.authoredDocument.nodes).find(item => item.name === 'P3Written')
    if (!written) throw new Error('P3Written node was not created')
    expect(written.fills[0].color).toBe('color(display-p3 1 0.4 0)')
    expect(written.fills[1].color).toBe('color(display-p3 1 0.4 0 / 0.5)')
    expect(written.fills[1].stops[0].color).toBe('color(display-p3 1 0.4 0 / 0.5)')
    expect(written.fills[1].stops[1].color).toBe('color(display-p3 0 0.4 1)')
    expect(written.strokes[0].paint.color).toBe('color(display-p3 0.2 0.4 0.6)')
    expect(written.effects[0].color).toBe('color(display-p3 1 0.4 0)')
    expect(written.effects[0].opacity).toBe(0.5)

    const [readback] = await runMain(editor, `
      const target = figma.getNodeById(${JSON.stringify(written.id)})
      figma.ui.postMessage({ fills: target.fills, stroke: target.strokes[0], effects: target.effects })
      figma.closePlugin()
    `) as Array<{
      fills: Array<{ color: { r: number; g: number; b: number }; gradientStops?: Array<{ color: { r: number; g: number; b: number; a: number } }> }>
      stroke: { color: { r: number; g: number; b: number } }
      effects: Array<{ color: { r: number; g: number; b: number; a: number } }>
    }>
    expect(readback.fills[0].color.g).toBe(0.4)
    expect(readback.fills[1].gradientStops?.[0].color).toEqual({ r: 1, g: 0.4, b: 0, a: 0.5 })
    expect(readback.stroke.color.g).toBe(0.4)
    expect(readback.effects[0].color).toEqual({ r: 1, g: 0.4, b: 0, a: 0.5 })

    expect(editor.undo()?.status).toBe('committed')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally {
    editor.dispose()
  }

  const legacy = blank('sRGB writeback control')
  const legacyEditor = new Editor(legacy)
  try {
    await runMain(legacyEditor, `
      const rect = figma.createRectangle()
      rect.name = 'SrgbWritten'
      rect.fills = [
        { type: 'SOLID', color: { r: 1, g: 0.4, b: 0 } },
        {
          type: 'GRADIENT_LINEAR',
          gradientStops: [
            { position: 0, color: { r: 1, g: 0.4, b: 0, a: 0.5 } },
            { position: 1, color: { r: 0, g: 0.4, b: 1, a: 1 } },
          ],
        },
      ]
      rect.strokes = [{ type: 'SOLID', color: { r: 0.2, g: 0.4, b: 0.6 } }]
      rect.effects = [{
        type: 'DROP_SHADOW',
        visible: true,
        color: { r: 1, g: 0.4, b: 0, a: 0.5 },
        offset: { x: 0, y: 2 },
        radius: 4,
        spread: 0,
        blendMode: 'NORMAL',
      }]
      figma.closePlugin()
    `)
    const written = Object.values(legacyEditor.authoredDocument.nodes).find(item => item.name === 'SrgbWritten')
    if (!written) throw new Error('SrgbWritten node was not created')
    expect(written.fills[0].color).toBe('#ff6600')
    expect(written.fills[1].color).toBe('color(srgb 1 0.4 0 / 0.5)')
    expect(written.fills[1].stops[0].color).toBe('color(srgb 1 0.4 0 / 0.5)')
    expect(written.fills[1].stops[1].color).toBe('#0066ff')
    expect(written.strokes[0].paint.color).toBe('#336699')
    expect(written.effects[0].color).toBe('#ff6600')
    expect(written.effects[0].opacity).toBe(0.5)
  } finally {
    legacyEditor.dispose()
  }
})

it('keeps a Polychrom-like selection message colorSpace and fill channels consistent', async () => {
  const { doc, solid } = p3Fixture()
  const editor = new Editor(doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const revision = editor.state.version
    const [message] = await runMain(editor, `
      const target = figma.getNodeById(${JSON.stringify(solid.id)})
      figma.ui.postMessage({
        type: 'Polychrom_SelectionChange',
        payload: {
          colorSpace: figma.root.documentColorProfile,
          selectedNodePairs: [{ fills: target.fills }],
        },
      })
      figma.closePlugin()
    `) as Array<{
      type: string
      payload: {
        colorSpace: string
        selectedNodePairs: Array<{ fills: Array<{ color: { r: number; g: number; b: number } }> }>
      }
    }>
    expect(message.type).toBe('Polychrom_SelectionChange')
    expect(message.payload.colorSpace).toBe('DISPLAY_P3')
    expect(message.payload.selectedNodePairs[0].fills[0].color).toEqual({ r: 1, g: 0.4, b: 0 })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.state.version).toBe(revision)
    expect(editor.canUndo).toBe(false)
  } finally {
    editor.dispose()
  }
})
