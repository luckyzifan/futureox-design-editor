import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import {
  blank,
  defaultTextStyle,
  effect,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type Paint,
} from './model'
import { emptySystem } from './design-system'
import { forceDeleteVariable, forceDeleteVariableMode } from './variable-editing'
import {
  acceptCanvasColor,
  applySampledColorToNode,
  bindFigmaColorReference,
  figmaEyedropperReferenceForNode,
  pickSelectionColor,
} from './canvas-color-picker'
import { interfacePreference } from './interface-preference'
import { rememberPaintChannel } from './eyedropper-target'
import { SKETCH_INSTANCE_TINT_ID } from './sketch-tint-fills'

const editors: Editor[] = []
function track(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
})

describe('#7044 forceDeleteVariable shared styles materialization and extended mode deletion cascade', () => {
  test('forceDeleteVariable materializes resolved values into paint, sketch-layer, effect, and text shared styles before stripping bindings', () => {
    const doc = blank('7044 shared styles')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.base = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.activeModes.base = 'Light'
    sys.variables.brandBlue = { name: 'Brand/Blue', collection: 'base', kind: 'color', values: { Light: '#2563eb', Dark: '#60a5fa' } }
    sys.variables.elevRadius = { name: 'Elev/Radius', collection: 'base', kind: 'number', values: { Light: 24, Dark: 12 } }
    sys.variables.typeH1 = { name: 'Type/H1', collection: 'base', kind: 'number', values: { Light: 36, Dark: 28 } }
    sys.variables.typeLh = {
      name: 'Type/LH',
      collection: 'base',
      kind: 'number',
      scopes: ['LINE_HEIGHT'],
      values: { Light: 48, Dark: 36 },
    }
    sys.variables.typeWeight = { name: 'Type/Weight', collection: 'base', kind: 'number', values: { Light: 700, Dark: 500 } }
    sys.variables.typeOpacity = { name: 'Type/Opacity', collection: 'base', kind: 'number', values: { Light: 0.75, Dark: 0.5 } }

    const gradPaint: Paint = {
      ...paint('#000000', 'linear'),
      stops: [
        { offset: 0, color: '#000000' },
        { offset: 1, color: '#ffffff' },
      ],
    }
    sys.styles.colorPrimary = {
      name: 'Color/Primary',
      kind: 'paint',
      value: [paint('#000000')],
      bindings: { 'fills.0.color': 'brandBlue' },
    }
    sys.styles.sketchCard = {
      name: 'Card/Shared',
      kind: 'paint',
      value: [gradPaint],
      strokes: [stroke('#000000', 4)],
      effects: [{ ...effect('shadow'), color: '#000000', radius: 4 }],
      bindings: {
        'fills.0.stops.0.color': 'brandBlue',
        'strokes.0.paint.color': 'brandBlue',
        'effects.0.color': 'brandBlue',
        'effects.0.radius': 'elevRadius',
      },
    }
    sys.styles.shadowCard = {
      name: 'Shadow/Card',
      kind: 'effect',
      value: [{ ...effect('shadow'), color: '#000000', radius: 4 }],
      bindings: {
        'effects.0.color': 'brandBlue',
        'effects.0.radius': 'elevRadius',
      },
    }
    sys.styles.typeTitle = {
      name: 'Type/Title',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 12, weight: 400, lineHeight: 1.2 },
      bindings: {
        fontSize: 'typeH1',
        'textStyle.lineHeight': 'typeLh',
        'textStyle.weight': 'typeWeight',
        opacity: 'typeOpacity',
      },
    }

    const paintRect = node('rectangle', 0, 0, 120, 80)
    paintRect.styleRefs = { fills: 'colorPrimary' }

    const sketchRect = node('rectangle', 140, 0, 120, 80)
    sketchRect.styleRefs = { fills: 'sketchCard' }

    const effectRect = node('rectangle', 280, 0, 120, 80)
    effectRect.styleRefs = { effects: 'shadowCard' }

    const titleText = node('text', 0, 120, 240, 60)
    titleText.text = 'Heading'
    titleText.fontSize = 12
    titleText.styleRefs = { textStyle: 'typeTitle' }

    doc.nodes = {
      [paintRect.id]: paintRect,
      [sketchRect.id]: sketchRect,
      [effectRect.id]: effectRect,
      [titleText.id]: titleText,
    }
    doc.pages[0].children = [paintRect.id, sketchRect.id, effectRect.id, titleText.id]

    const editor = track(doc)
    expect(editor.state.doc.nodes[paintRect.id].fills[0].color).toBe('#2563eb')
    expect(editor.state.doc.nodes[sketchRect.id].fills[0].stops[0].color).toBe('#2563eb')
    expect(editor.state.doc.nodes[sketchRect.id].strokes[0].paint.color).toBe('#2563eb')
    expect(editor.state.doc.nodes[sketchRect.id].effects[0].color).toBe('#2563eb')
    expect(editor.state.doc.nodes[sketchRect.id].effects[0].radius).toBe(24)
    expect(editor.state.doc.nodes[effectRect.id].effects[0].color).toBe('#2563eb')
    expect(editor.state.doc.nodes[effectRect.id].effects[0].radius).toBe(24)
    expect(editor.state.doc.nodes[titleText.id].fontSize).toBe(36)
    expect(editor.state.doc.nodes[titleText.id].textStyle?.lineHeightPixels).toBe(48)
    expect(editor.state.doc.nodes[titleText.id].textStyle?.weight).toBe(700)
    expect(editor.state.doc.nodes[titleText.id].opacity).toBeCloseTo(0.75, 5)

    const result = editor.change('Unbind & delete all variables', draft => {
      forceDeleteVariable(draft, 'brandBlue')
      forceDeleteVariable(draft, 'elevRadius')
      forceDeleteVariable(draft, 'typeH1')
      forceDeleteVariable(draft, 'typeLh')
      forceDeleteVariable(draft, 'typeWeight')
      forceDeleteVariable(draft, 'typeOpacity')
    })
    expect(result.status).toBe('committed')
    expect(validateDocument(editor.authoredDocument)).toBeTruthy()

    const after = editor.state.doc
    expect(after.nodes[paintRect.id].fills[0].color).toBe('#2563eb')
    expect(after.nodes[paintRect.id].styleRefs?.fills).toBe('colorPrimary')

    expect(after.nodes[sketchRect.id].fills[0].stops[0].color).toBe('#2563eb')
    expect(after.nodes[sketchRect.id].strokes[0].paint.color).toBe('#2563eb')
    expect(after.nodes[sketchRect.id].effects[0].color).toBe('#2563eb')
    expect(after.nodes[sketchRect.id].effects[0].radius).toBe(24)
    expect(after.nodes[sketchRect.id].styleRefs?.fills).toBe('sketchCard')

    expect(after.nodes[effectRect.id].effects[0].color).toBe('#2563eb')
    expect(after.nodes[effectRect.id].effects[0].radius).toBe(24)
    expect(after.nodes[effectRect.id].styleRefs?.effects).toBe('shadowCard')

    expect(after.nodes[titleText.id].fontSize).toBe(36)
    expect(after.nodes[titleText.id].textStyle?.lineHeightPixels).toBe(48)
    expect(after.nodes[titleText.id].textStyle?.lineHeight).toBeCloseTo(48 / 36, 4)
    expect(after.nodes[titleText.id].textStyle?.weight).toBe(700)
    expect(after.nodes[titleText.id].opacity).toBeCloseTo(0.75, 5)
    expect(after.nodes[titleText.id].styleRefs?.textStyle).toBe('typeTitle')

    const authoredStyles = editor.authoredDocument.designSystem?.styles
    expect((authoredStyles?.colorPrimary.value as Paint[])[0].color).toBe('#2563eb')
    expect(authoredStyles?.colorPrimary.bindings).toBeUndefined()
    expect(authoredStyles?.sketchCard.bindings).toBeUndefined()
    expect(authoredStyles?.shadowCard.bindings).toBeUndefined()
    expect(authoredStyles?.typeTitle.bindings).toBeUndefined()

    editor.undo()
    expect(editor.authoredDocument.designSystem?.variables.brandBlue).toBeDefined()
    expect(editor.authoredDocument.designSystem?.styles.colorPrimary.bindings).toEqual({ 'fills.0.color': 'brandBlue' })
  })

  test('forceDeleteVariable fails closed atomically when a style-bound variable has a broken alias cycle', () => {
    const doc = blank('7044 cyclic style alias')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.base = { name: 'Base', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes.base = 'Light'
    sys.variables.a = { name: 'A', collection: 'base', kind: 'color', values: { Light: { alias: 'b' } } }
    sys.variables.b = { name: 'B', collection: 'base', kind: 'color', values: { Light: { alias: 'a' } } }
    sys.styles.s = {
      name: 'S',
      kind: 'paint',
      value: [paint('#000000')],
      bindings: { 'fills.0.color': 'a' },
    }
    expect(() => forceDeleteVariable(doc, 'a')).toThrow()
    expect(sys.variables.a).toBeDefined()
    expect(sys.styles.s.bindings).toEqual({ 'fills.0.color': 'a' })
  })

  test('forceDeleteVariableMode cascades deletion across extended child and grandchild collections', () => {
    const doc = blank('7044 extended collection mode cascade')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.base = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.collections.brandExt = {
      name: 'BrandExt',
      modes: ['Light', 'Dark'],
      defaultMode: 'Dark',
      extendsCollectionId: 'base',
      overrides: {
        varBlue: { Light: '#1d4ed8', Dark: '#f43f5e' },
      },
    }
    sys.collections.subExt = {
      name: 'SubExt',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
      extendsCollectionId: 'brandExt',
      overrides: {
        varBlue: { Dark: '#ec4899' },
      },
    }
    sys.activeModes = { base: 'Dark', brandExt: 'Dark', subExt: 'Dark' }
    sys.variables.varBlue = { name: 'Brand/Blue', collection: 'base', kind: 'color', values: { Light: '#2563eb', Dark: '#1e3a8a' } }
    sys.variables.extLocal = { name: 'Ext/Accent', collection: 'brandExt', kind: 'color', values: { Light: '#10b981', Dark: '#065f46' } }

    const box = node('rectangle', 0, 0, 100, 100)
    box.variableModes = { brandExt: 'Dark', subExt: 'Dark' }
    box.bindings = { 'fills.0.color': 'varBlue' }
    doc.pages[0].variableModes = { brandExt: 'Dark' }
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const editor = track(doc)
    const res = editor.change('Force delete Dark mode from Base', draft => {
      forceDeleteVariableMode(draft, 'base', 'Dark')
    })
    expect(res.status).toBe('committed')
    expect(validateDocument(editor.authoredDocument)).toBeTruthy()

    const afterSys = editor.authoredDocument.designSystem
    expect(afterSys?.collections.base.modes).toEqual(['Light'])
    expect(afterSys?.collections.brandExt.modes).toEqual(['Light'])
    expect(afterSys?.collections.brandExt.defaultMode).toBe('Light')
    expect(afterSys?.collections.brandExt.overrides).toEqual({ varBlue: { Light: '#1d4ed8' } })
    expect(afterSys?.collections.subExt.modes).toEqual(['Light'])
    expect(afterSys?.collections.subExt.overrides).toBeUndefined()
    expect(afterSys?.activeModes).toEqual({ base: 'Light', brandExt: 'Light', subExt: 'Light' })
    expect(afterSys?.variables.extLocal.values).toEqual({ Light: '#10b981' })
    expect(editor.authoredDocument.pages[0].variableModes).toBeUndefined()
    expect(editor.authoredDocument.nodes[box.id].variableModes).toBeUndefined()
  })
})

describe('#7043 Eyedropper Sketch layer style preservation and Figma Shift+Click stroke/detection fixes', () => {
  test('applySampledColorToNode marks sketchLayerStyleOverridden and preserves styleRefs.fills for stroke and fill sampling on Sketch layer styles', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('7043 sketch layer style eyedropper')
    doc.schemaVersion = 26
    const sys = (doc.designSystem = emptySystem())
    sys.styles.sharedCard = {
      name: 'Shared/Card',
      kind: 'paint',
      value: [paint('#ff0000')],
      strokes: [stroke('#00ff00', 4)],
      effects: [{ ...effect('shadow'), color: '#111111', radius: 8 }],
    }

    const strokeTarget = node('rectangle', 0, 0, 100, 80)
    strokeTarget.fills = [paint('#ff0000')]
    strokeTarget.strokes = [stroke('#00ff00', 4)]
    strokeTarget.effects = [{ ...effect('shadow'), color: '#111111', radius: 8 }]
    strokeTarget.styleRefs = { fills: 'sharedCard' }

    const fillTarget = node('rectangle', 140, 0, 100, 80)
    fillTarget.fills = [paint('#ff0000')]
    fillTarget.strokes = [stroke('#00ff00', 4)]
    fillTarget.effects = [{ ...effect('shadow'), color: '#111111', radius: 8 }]
    fillTarget.styleRefs = { fills: 'sharedCard' }
    fillTarget.sketchLayerStyleOverridden = true

    doc.nodes = { [strokeTarget.id]: strokeTarget, [fillTarget.id]: fillTarget }
    doc.pages[0].children = [strokeTarget.id, fillTarget.id]

    const editor = track(doc)
    editor.change('Sample stroke on Sketch layer style', draft => {
      applySampledColorToNode(draft.nodes[strokeTarget.id], '#0000ff', 'stroke', null, draft)
    })
    const afterStroke = editor.state.doc.nodes[strokeTarget.id]
    expect(afterStroke.strokes[0].paint.color).toBe('#0000ff')
    expect(afterStroke.fills[0].color).toBe('#ff0000')
    expect(afterStroke.styleRefs).toEqual({ fills: 'sharedCard' })
    expect(afterStroke.sketchLayerStyleOverridden).toBe(true)

    editor.change('Sample fill on Sketch layer style', draft => {
      applySampledColorToNode(draft.nodes[fillTarget.id], '#0000ff', 'fill', null, draft)
    })
    const afterFill = editor.state.doc.nodes[fillTarget.id]
    expect(afterFill.fills[0].color).toBe('#0000ff')
    expect(afterFill.strokes[0].paint.color).toBe('#00ff00')
    expect(afterFill.styleRefs).toEqual({ fills: 'sharedCard' })
    expect(afterFill.sketchLayerStyleOverridden).toBe(true)
    expect(validateDocument(editor.authoredDocument)).toBeTruthy()
  })

  test('pickSelectionColor and live preview promote schemaVersion < 26 when marking sketchLayerStyleOverridden', async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('7043 sketch schema<26 preview')
    doc.schemaVersion = 12
    const sys = (doc.designSystem = emptySystem())
    sys.styles.sharedCard = {
      name: 'Shared/Card',
      kind: 'paint',
      value: [paint('#ff0000')],
      strokes: [stroke('#00ff00', 4)],
    }
    const card = node('rectangle', 0, 0, 100, 80)
    card.fills = [paint('#ff0000')]
    card.strokes = [stroke('#00ff00', 4)]
    card.styleRefs = { fills: 'sharedCard' }
    doc.nodes[card.id] = card
    doc.pages[0].children = [card.id]

    const editor = track(doc)
    editor.select([card.id])

    editor.begin('画布取色')
    const previewOk = editor.preview({
      [card.id]: {
        strokes: [stroke('#0000ff', 4)],
        sketchLayerStyleOverridden: true,
      },
    })
    expect(previewOk).toBe(true)
    expect(editor.state.doc.nodes[card.id].strokes[0].paint.color).toBe('#0000ff')
    editor.cancel()

    rememberPaintChannel(editor, 'stroke')
    const picked = pickSelectionColor(editor)
    acceptCanvasColor(editor, '#0000ff')
    await picked
    const after = editor.state.doc.nodes[card.id]
    expect(after.strokes[0].paint.color).toBe('#0000ff')
    expect(after.styleRefs).toEqual({ fills: 'sharedCard' })
    expect(after.sketchLayerStyleOverridden).toBe(true)
    expect(editor.authoredDocument.schemaVersion).toBeGreaterThanOrEqual(26)
  })

  test('Figma fill-only paint style detach clears orphan sketchLayerStyleOverridden in both applySampledColorToNode and bindFigmaColorReference', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('7043 figma orphan override cleanup')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.col = { name: 'Col', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes.col = 'Light'
    sys.variables.vFill = { name: 'Fill/Brand', collection: 'col', kind: 'color', values: { Light: '#22c55e' } }
    sys.styles.figmaFill = { name: 'Figma/Fill', kind: 'paint', value: [paint('#ff0000')] }

    const a = node('rectangle', 0, 0, 80, 80)
    a.fills = [paint('#ff0000')]
    a.styleRefs = { fills: 'figmaFill' }
    a.sketchLayerStyleOverridden = true

    const b = node('rectangle', 100, 0, 80, 80)
    b.fills = [paint('#ff0000')]
    b.styleRefs = { fills: 'figmaFill' }
    b.sketchLayerStyleOverridden = true

    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]

    const editor = track(doc)
    editor.change('Sample Figma fill', draft => {
      applySampledColorToNode(draft.nodes[a.id], '#123456', 'fill', null, draft)
    })
    expect(editor.state.doc.nodes[a.id].styleRefs).toBeUndefined()
    expect(editor.state.doc.nodes[a.id].sketchLayerStyleOverridden).toBeUndefined()

    expect(bindFigmaColorReference(editor, [b.id], { variableId: 'vFill', channel: 'fill' })).toBe(1)
    expect(editor.state.doc.nodes[b.id].styleRefs).toBeUndefined()
    expect(editor.state.doc.nodes[b.id].sketchLayerStyleOverridden).toBeUndefined()
    expect(editor.state.doc.nodes[b.id].bindings).toEqual({ 'fills.0.color': 'vFill' })
  })

  test('Figma Shift+Click stroke variable or paint style on fill-only layer adds stroke binding without overwriting fill', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('7043 shift click stroke onto fill-only')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.col = { name: 'Col', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes.col = 'Light'
    sys.variables.strokeBrand = { name: 'Stroke/Brand', collection: 'col', kind: 'color', values: { Light: '#ff00aa' } }
    sys.styles.strokeStyle = { name: 'Stroke/Style', kind: 'paint', value: [paint('#00aaff')] }

    const srcStrokeVar = node('rectangle', 0, 0, 80, 80)
    srcStrokeVar.fills = []
    srcStrokeVar.strokes = [stroke('#ff00aa', 2)]
    srcStrokeVar.bindings = { 'strokes.0.paint.color': 'strokeBrand' }

    const dstFillOnlyVar = node('rectangle', 100, 0, 80, 80)
    dstFillOnlyVar.fills = [paint('#1e3a8a')]
    dstFillOnlyVar.strokes = []

    const dstFillOnlyStyle = node('rectangle', 200, 0, 80, 80)
    dstFillOnlyStyle.fills = [paint('#1e3a8a')]
    dstFillOnlyStyle.strokes = []

    doc.nodes = {
      [srcStrokeVar.id]: srcStrokeVar,
      [dstFillOnlyVar.id]: dstFillOnlyVar,
      [dstFillOnlyStyle.id]: dstFillOnlyStyle,
    }
    doc.pages[0].children = [srcStrokeVar.id, dstFillOnlyVar.id, dstFillOnlyStyle.id]

    const editor = track(doc)
    const ref = figmaEyedropperReferenceForNode(editor, srcStrokeVar.id)
    expect(ref).toEqual({ variableId: 'strokeBrand', channel: 'stroke' })

    expect(bindFigmaColorReference(editor, [dstFillOnlyVar.id], ref!)).toBe(1)
    const afterVar = editor.state.doc.nodes[dstFillOnlyVar.id]
    expect(afterVar.fills[0].color).toBe('#1e3a8a')
    expect(afterVar.strokes).toHaveLength(1)
    expect(afterVar.strokes[0].paint.color).toBe('#ff00aa')
    expect(afterVar.bindings).toEqual({ 'strokes.0.paint.color': 'strokeBrand' })

    expect(bindFigmaColorReference(editor, [dstFillOnlyStyle.id], { styleId: 'strokeStyle', channel: 'stroke' })).toBe(1)
    const afterStyle = editor.state.doc.nodes[dstFillOnlyStyle.id]
    expect(afterStyle.fills[0].color).toBe('#1e3a8a')
    expect(afterStyle.styleRefs).toEqual({ strokes: 'strokeStyle' })
    expect(afterStyle.strokes[0].paint.color).toBe('#00aaff')
    expect(validateDocument(editor.authoredDocument)).toBeTruthy()
  })

  test('figmaEyedropperReferenceForNode skips sketch-instance-tint placeholders and detects gradient stop and rich text run variables', () => {
    const doc = blank('7043 reference detection')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.col = { name: 'Col', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes.col = 'Light'
    sys.variables.vFill = { name: 'V/Fill', collection: 'col', kind: 'color', values: { Light: '#10b981' } }
    sys.variables.vStop = { name: 'V/Stop', collection: 'col', kind: 'color', values: { Light: '#f59e0b' } }
    sys.variables.vStrokeStop = { name: 'V/StrokeStop', collection: 'col', kind: 'color', values: { Light: '#ec4899' } }
    sys.variables.vRun = { name: 'V/Run', collection: 'col', kind: 'color', values: { Light: '#8b5cf6' } }

    const withTint = node('rectangle', 0, 0, 80, 80)
    withTint.fills = [
      paint('#10b981'),
      { ...paint('#000000'), id: SKETCH_INSTANCE_TINT_ID },
    ]
    withTint.bindings = { 'fills.0.color': 'vFill' }

    const gradFill = node('rectangle', 100, 0, 80, 80)
    gradFill.fills = [{
      ...paint('#f59e0b', 'linear'),
      stops: [
        { offset: 0, color: '#f59e0b' },
        { offset: 1, color: '#ffffff' },
      ],
    }]
    gradFill.bindings = { 'fills.0.stops.0.color': 'vStop' }

    const gradStroke = node('rectangle', 200, 0, 80, 80)
    gradStroke.fills = []
    gradStroke.strokes = [{
      ...stroke('#ec4899', 4),
      paint: {
        ...paint('#ec4899', 'linear'),
        stops: [
          { offset: 0, color: '#000000' },
          { offset: 1, color: '#ec4899' },
        ],
      },
    }]
    gradStroke.bindings = { 'strokes.0.paint.stops.1.color': 'vStrokeStop' }

    const richText = node('text', 300, 0, 120, 40)
    richText.text = 'Hello'
    richText.fills = [paint('#000000')]
    richText.textRuns = [{ start: 0, end: 5, color: '#8b5cf6' }]
    richText.bindings = { 'textRuns.0.color': 'vRun' }

    doc.nodes = {
      [withTint.id]: withTint,
      [gradFill.id]: gradFill,
      [gradStroke.id]: gradStroke,
      [richText.id]: richText,
    }
    doc.pages[0].children = [withTint.id, gradFill.id, gradStroke.id, richText.id]

    const editor = track(doc)
    expect(figmaEyedropperReferenceForNode(editor, withTint.id)).toEqual({ variableId: 'vFill', channel: 'fill' })
    expect(figmaEyedropperReferenceForNode(editor, gradFill.id)).toEqual({ variableId: 'vStop', channel: 'fill' })
    expect(figmaEyedropperReferenceForNode(editor, gradStroke.id)).toEqual({ variableId: 'vStrokeStop', channel: 'stroke' })
    expect(figmaEyedropperReferenceForNode(editor, richText.id)).toEqual({ variableId: 'vRun', channel: 'fill' })
  })
})
