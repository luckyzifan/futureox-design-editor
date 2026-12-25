import { afterEach, describe, expect, test } from 'vitest'
import { formatColorCopyValue } from './color-copy-value'
import { generateDevCode } from './dev-codegen'
import { formatDevColor } from './dev-color-formats'
import { devHandoffCode } from './dev-handoff'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import {
  GLASS_DEFAULT_TINT_COLOR,
  blank,
  defaultTextStyle,
  effect,
  node,
  paint,
  stroke,
  validateDocument,
} from './model'
import { numericExpression, propertyExpression, propertyUnit } from './numeric-expression'
import { encodePngDataUri } from './png-rgba'
import { changedColor, colorFields } from './sketch-assets'
import { colorPlan, documentColorChoices, replaceDocumentColors } from './sketch-find-color'
import { applySketchLayerStyle, resetSketchLayerStyle, updateSketchLayerStyle } from './sketch-layer-style'
import { applyMaskImage, canApplyMaskImage } from './sketch-mask-actions'
import { sketchAnchorSize, sketchNumericAnchor } from './sketch-numeric-anchor'
import { canReplaceSketchSelection, replaceSketchSelection, replacementSelection } from './sketch-replace-selection'
import { editAssetStyles } from './sketch-shared-style'
import { updateSketchTextStyle } from './sketch-text-style'

const OPAQUE_PNG = encodePngDataUri(1, 1, new Uint8Array([16, 48, 96, 255]))

afterEach(() => {
  interfacePreference.reset()
})

describe('#6937 Sketch Find & Replace Color glass tint coverage and effect.color sync', () => {
  test('discovers and replaces default glass effect.color and syncs effect.color when replacing tinted glass', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Glass find color')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.c = { name: 'Tokens', modes: ['m'], defaultMode: 'm' }
    system.variables.stale = { name: 'Stale', kind: 'color', collection: 'c', values: { m: '#445566' } }

    const defaultCard = node('rectangle', 0, 0, 120, 80)
    defaultCard.name = 'DefaultGlassCard'
    const defaultGlass = effect('glass')
    defaultGlass.color = '#112233'
    defaultCard.effects = [defaultGlass]

    const tintedCard = node('rectangle', 140, 0, 120, 80)
    tintedCard.name = 'TintedGlassCard'
    const tintedGlass = effect('glass')
    tintedGlass.color = '#445566'
    tintedGlass.glass = { ...tintedGlass.glass!, material: 'tinted', tintColor: '#445566' }
    tintedCard.effects = [tintedGlass]
    tintedCard.bindings = { 'effects.0.color': 'stale' }

    const clearCard = node('rectangle', 280, 0, 120, 80)
    clearCard.name = 'ClearGlassCard'
    const clearGlass = effect('glass')
    clearGlass.color = '#778899'
    clearGlass.glass = { ...clearGlass.glass!, material: 'clear' }
    clearCard.effects = [clearGlass]

    const defaultAlphaCard = node('rectangle', 420, 0, 120, 80)
    defaultAlphaCard.effects = [effect('glass')]

    doc.nodes = {
      [defaultCard.id]: defaultCard,
      [tintedCard.id]: tintedCard,
      [clearCard.id]: clearCard,
      [defaultAlphaCard.id]: defaultAlphaCard,
    }
    doc.pages[0].children = [defaultCard.id, tintedCard.id, clearCard.id, defaultAlphaCard.id]

    const choices = documentColorChoices(doc)
    expect(choices.some(choice => choice.color === '#112233')).toBe(true)
    expect(choices.some(choice => choice.color === '#445566')).toBe(true)
    expect(choices.some(choice => choice.color === GLASS_DEFAULT_TINT_COLOR)).toBe(true)
    expect(choices.some(choice => choice.color === '#778899')).toBe(false)

    const defaultPlan = colorPlan(doc, {
      find: { color: '#112233', opacity: 1 },
      replace: { color: '#223344', opacity: 1 },
      allOpacities: false,
      preserveOpacity: false,
    })
    expect(defaultPlan.changes).toHaveLength(1)
    expect(defaultPlan.changes[0]).toMatchObject({ id: defaultCard.id, path: 'effects.0.color' })

    const editor = new Editor(validateDocument(doc))
    try {
      expect(replaceDocumentColors(editor, editor.state.doc, {
        find: { color: '#112233', opacity: 1 },
        replace: { color: '#223344', opacity: 1 },
        allOpacities: false,
        preserveOpacity: false,
      })).toBe(true)
      const afterDefault = editor.state.doc.nodes[defaultCard.id].effects[0]
      expect(afterDefault.color).toBe('#223344')
      expect(afterDefault.opacity).toBe(0.5)
      expect(afterDefault.glass?.tintColor).toBeUndefined()

      expect(replaceDocumentColors(editor, editor.state.doc, {
        find: { color: '#445566', opacity: 1 },
        replace: { color: '#abcdef', opacity: 1 },
        allOpacities: false,
        preserveOpacity: false,
      })).toBe(true)
      const afterTinted = editor.state.doc.nodes[tintedCard.id].effects[0]
      expect(afterTinted.glass?.tintColor).toBe('#abcdef')
      expect(afterTinted.color).toBe('#abcdef')
      expect(editor.state.doc.nodes[tintedCard.id].bindings?.['effects.0.color']).toBeUndefined()

      editor.undo()
      const undoneTinted = editor.state.doc.nodes[tintedCard.id].effects[0]
      expect(undoneTinted.glass?.tintColor).toBe('#445566')
      expect(undoneTinted.color).toBe('#445566')

      expect(replaceDocumentColors(editor, editor.state.doc, {
        find: { color: GLASS_DEFAULT_TINT_COLOR, opacity: 1 },
        replace: { color: '#ff0000', opacity: 1 },
        allOpacities: true,
        preserveOpacity: true,
      })).toBe(true)
      expect(editor.state.doc.nodes[defaultAlphaCard.id].effects[0].color).toBe('color(srgb 1 0 0 / 0.35)')
    } finally {
      editor.dispose()
    }
  })
})

describe('#6936 Compose ellipse GenericShape and dev-handoff Compose/SwiftUI text parity', () => {
  test('emits GenericShape oval for non-square ellipses and CircleShape only for circles', () => {
    const doc = blank('Ellipses')
    const wide = node('ellipse', 0, 0, 200, 80)
    wide.name = 'WideOval'
    wide.fills = [paint('#3b82f6')]
    const circle = node('ellipse', 0, 100, 80, 80)
    circle.name = 'PerfectCircle'
    circle.fills = [paint('#10b981')]
    doc.nodes = { [wide.id]: wide, [circle.id]: circle }
    doc.pages[0].children = [wide.id, circle.id]

    const ovalShape = 'GenericShape { size, _ -> addOval(Rect(Offset.Zero, size)) }'
    const codegenOval = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [wide.id], platform: 'compose', unit: 'dp' })
    expect(codegenOval).toContain(ovalShape)
    expect(codegenOval).not.toContain('CircleShape')

    const codegenCircle = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [circle.id], platform: 'compose', unit: 'dp' })
    expect(codegenCircle).toContain('CircleShape')
    expect(codegenCircle).not.toContain('GenericShape')

    const handoffOval = devHandoffCode(doc, doc.pages[0].id, [wide.id], 'compose').text
    expect(handoffOval).toContain(ovalShape)
    expect(handoffOval).not.toContain('CircleShape')

    const handoffCircle = devHandoffCode(doc, doc.pages[0].id, [circle.id], 'compose').text
    expect(handoffCircle).toContain('CircleShape')
    expect(handoffCircle).not.toContain('GenericShape')
  })

  test('dev-handoff Compose omits Text background fill and emits node-level italic + SwiftUI full weights', () => {
    const doc = blank('Text handoff')
    const label = node('text', 0, 0, 180, 32)
    label.name = 'Subtitle'
    label.text = 'Medium Italic'
    label.fontSize = 16
    label.fills = [paint('#111827')]
    label.textStyle = { ...defaultTextStyle(), weight: 500, italic: true }
    doc.nodes = { [label.id]: label }
    doc.pages[0].children = [label.id]

    const compose = devHandoffCode(doc, doc.pages[0].id, [label.id], 'compose').text
    expect(compose).toContain('color = Color(0xFF111827)')
    expect(compose).not.toContain('.background(')
    expect(compose).toContain('fontWeight = FontWeight(500)')
    expect(compose).toContain('fontStyle = FontStyle.Italic')

    const swift = devHandoffCode(doc, doc.pages[0].id, [label.id], 'swiftui').text
    expect(swift).toContain('.fontWeight(.medium)')
    expect(swift).toContain('.italic()')

    const expectedWeights: [number, string | null][] = [
      [100, '.ultraLight'],
      [200, '.thin'],
      [300, '.light'],
      [400, null],
      [500, '.medium'],
      [600, '.semibold'],
      [700, '.bold'],
      [800, '.heavy'],
      [900, '.black'],
    ]
    for (const [weight, token] of expectedWeights) {
      label.textStyle = { ...defaultTextStyle(), weight, italic: false }
      const out = devHandoffCode(doc, doc.pages[0].id, [label.id], 'swiftui').text
      if (token) expect(out).toContain(`.fontWeight(${token})`)
      else expect(out).not.toContain('.fontWeight(')
      expect(out).not.toContain('.italic()')
    }

    // Run-level italic: false overrides node-level italic: true
    label.textStyle = { ...defaultTextStyle(), weight: 500, italic: true }
    label.textRuns = [{ start: 0, end: 13, italic: false }]
    expect(devHandoffCode(doc, doc.pages[0].id, [label.id], 'swiftui').text).not.toContain('.italic()')
    expect(devHandoffCode(doc, doc.pages[0].id, [label.id], 'compose').text).not.toContain('FontStyle.Italic')
  })
})

describe('#6935 Sketch shared styles binding cleanup and readOnly replacement guard', () => {
  test('apply/replace/reset/update/editAssetStyles clear conflicting bindings without rejection or snap-back', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Shared style bindings')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.c = { name: 'Tokens', modes: ['m'], defaultMode: 'm' }
    system.variables.vRed = { name: 'Red', kind: 'color', collection: 'c', values: { m: '#dc2626' } }
    system.variables.vBlue = { name: 'Blue', kind: 'color', collection: 'c', values: { m: '#2563eb' } }
    system.variables.vNum = { name: 'Num', kind: 'number', collection: 'c', values: { m: 24 } }
    system.variables.vWeight = { name: 'Weight', kind: 'number', collection: 'c', values: { m: 500 } }
    system.styles.plain = { name: 'Card / Green', kind: 'paint', value: [paint('#10b981')], strokes: [], effects: [] }
    system.styles.bordered = { name: 'Card / Bordered', kind: 'paint', value: [paint('#10b981')], strokes: [stroke('#2563eb', 2)], effects: [] }
    system.styles.heading = {
      name: 'Heading / Dark',
      kind: 'text',
      value: { fontSize: 20, weight: 700, letterSpacing: 1, color: '#0f172a', includeColor: true },
    }
    system.styles.headingNoColor = {
      name: 'Heading / NoColor',
      kind: 'text',
      value: { fontSize: 18, weight: 600, letterSpacing: 0.5, color: '#0f172a', includeColor: false },
    }

    const rectReplace = node('rectangle', 0, 0, 100, 60)
    rectReplace.fills = [paint('#dc2626')]
    rectReplace.strokes = [stroke('#2563eb', 2)]
    rectReplace.bindings = { 'fills.0.color': 'vRed', 'strokes.0.paint.color': 'vBlue' }

    const rectReset = node('rectangle', 120, 0, 100, 60)
    rectReset.styleRefs = { fills: 'plain' }
    rectReset.sketchLayerStyleOverridden = true
    rectReset.fills = [paint('#dc2626')]
    rectReset.strokes = [stroke('#2563eb', 2)]
    rectReset.bindings = { 'fills.0.color': 'vRed', 'strokes.0.paint.color': 'vBlue' }

    const sharedA = node('rectangle', 240, 0, 100, 60)
    sharedA.styleRefs = { fills: 'bordered' }
    sharedA.fills = [paint('#10b981')]
    sharedA.strokes = []
    sharedA.sketchLayerStyleOverridden = true

    const sharedB = node('rectangle', 360, 0, 100, 60)
    sharedB.styleRefs = { fills: 'bordered' }
    sharedB.fills = [paint('#10b981')]
    sharedB.strokes = [stroke('#2563eb', 2)]
    sharedB.bindings = { 'strokes.0.paint.color': 'vBlue' }

    const textLayer = node('text', 0, 100, 200, 40)
    textLayer.text = 'Hello'
    textLayer.fontSize = 24
    textLayer.textStyle = { ...defaultTextStyle(), weight: 500, letterSpacing: 2 }
    textLayer.fills = [paint('#dc2626')]
    textLayer.textRuns = [{ start: 0, end: 5, color: '#2563eb', fontSize: 24 }]
    textLayer.bindings = {
      'fills.0.color': 'vRed',
      'textRuns.0.color': 'vBlue',
      fontSize: 'vNum',
      'textStyle.weight': 'vWeight',
    }

    const textNoColor = node('text', 220, 100, 200, 40)
    textNoColor.text = 'World'
    textNoColor.fontSize = 24
    textNoColor.textStyle = { ...defaultTextStyle(), weight: 500, letterSpacing: 2 }
    textNoColor.fills = [paint('#dc2626')]
    textNoColor.textRuns = [{ start: 0, end: 5, color: '#2563eb', fontSize: 24 }]
    textNoColor.bindings = {
      'fills.0.color': 'vRed',
      'textRuns.0.color': 'vBlue',
      fontSize: 'vNum',
      'textStyle.weight': 'vWeight',
    }

    const textSyncA = node('text', 0, 160, 200, 40)
    textSyncA.text = 'Sync A'
    textSyncA.fontSize = 20
    textSyncA.textStyle = { ...defaultTextStyle(), weight: 700, letterSpacing: 1 }
    textSyncA.styleRefs = { textStyle: 'heading' }
    textSyncA.sketchTextStyleOverridden = true

    const textSyncB = node('text', 220, 160, 200, 40)
    textSyncB.text = 'Sync B'
    textSyncB.fontSize = 20
    textSyncB.textStyle = { ...defaultTextStyle(), weight: 700, letterSpacing: 1, lineHeightPixels: 24 }
    textSyncB.styleRefs = { textStyle: 'heading' }
    system.styles.heading.value = { fontSize: 20, weight: 700, letterSpacing: 1, color: '#0f172a', includeColor: true, lineHeightPixels: 24 }

    doc.nodes = Object.fromEntries(
      [rectReplace, rectReset, sharedA, sharedB, textLayer, textNoColor, textSyncA, textSyncB].map(item => [item.id, item]),
    )
    doc.pages[0].children = Object.keys(doc.nodes)

    const editor = new Editor(validateDocument(doc))
    try {
      // 1. Replace With Layer Style clears bound stroke & bound fill
      editor.select([rectReplace.id])
      const paintTarget = replacementSelection(editor, 'paint')
      expect(paintTarget).toBeDefined()
      expect(replaceSketchSelection(editor, paintTarget!, 'plain')).toBeUndefined()
      const afterReplace = editor.state.doc.nodes[rectReplace.id]
      expect(afterReplace.fills[0].color).toBe('#10b981')
      expect(afterReplace.strokes).toHaveLength(0)
      expect(afterReplace.bindings).toBeUndefined()

      // Direct applySketchLayerStyle also keeps style color without bound snap-back
      expect(editor.change('Re-bind fill', draft => {
        const target = draft.nodes[rectReplace.id]
        target.fills = [paint('#dc2626')]
        target.bindings = { 'fills.0.color': 'vRed' }
      }).status).toBe('committed')
      expect(editor.state.doc.nodes[rectReplace.id].fills[0].color).toBe('#dc2626')
      expect(editor.change('Apply Layer Style', draft => {
        const target = draft.nodes[rectReplace.id]
        applySketchLayerStyle(target, 'plain', draft.designSystem!.styles.plain, draft)
      }).status).toBe('committed')
      expect(editor.state.doc.nodes[rectReplace.id].fills[0].color).toBe('#10b981')
      expect(editor.state.doc.nodes[rectReplace.id].bindings).toBeUndefined()

      // 2. Reset overridden layer style with bound fill + bound stroke succeeds
      editor.select([rectReset.id])
      expect(resetSketchLayerStyle(editor)).toBe(true)
      expect(editor.state.doc.nodes[rectReset.id].fills[0].color).toBe('#10b981')
      expect(editor.state.doc.nodes[rectReset.id].strokes).toHaveLength(0)
      expect(editor.state.doc.nodes[rectReset.id].bindings).toBeUndefined()

      // 3. Update shared layer style removing borders succeeds even when linked layer B has bound stroke
      editor.select([sharedA.id])
      expect(updateSketchLayerStyle(editor)).toBe(true)
      expect(editor.state.doc.nodes[sharedB.id].strokes).toHaveLength(0)
      expect(editor.state.doc.nodes[sharedB.id].bindings).toBeUndefined()

      // Undo and verify editAssetStyles removing borders also succeeds cleanly
      editor.undo()
      expect(editAssetStyles(editor, editor.authoredDocument, ['bordered'], style => {
        style.strokes = []
      })).toBe(true)
      expect(editor.state.doc.nodes[sharedB.id].strokes).toHaveLength(0)
      expect(editor.state.doc.nodes[sharedB.id].bindings).toBeUndefined()

      // 4. Replace text style with includeColor: true clears fills/textRuns/lineHeightPixels bindings
      editor.select([textLayer.id])
      const textTarget = replacementSelection(editor, 'text')
      expect(textTarget).toBeDefined()
      expect(replaceSketchSelection(editor, textTarget!, 'heading')).toBeUndefined()
      const afterText = editor.state.doc.nodes[textLayer.id]
      expect(afterText.fills[0].color).toBe('#0f172a')
      expect(afterText.textRuns?.[0]?.color).toBeUndefined()
      expect(afterText.bindings).toBeUndefined()

      // Replace text style with includeColor: false keeps color bindings but clears deleted textStyle/run bindings
      editor.select([textNoColor.id])
      const noColorTarget = replacementSelection(editor, 'text')
      expect(noColorTarget).toBeDefined()
      expect(replaceSketchSelection(editor, noColorTarget!, 'headingNoColor')).toBeUndefined()
      const afterNoColor = editor.state.doc.nodes[textNoColor.id]
      expect(afterNoColor.fills[0].color).toBe('#dc2626')
      expect(afterNoColor.textRuns?.[0]?.color).toBe('#2563eb')
      expect(afterNoColor.bindings).toEqual({ 'fills.0.color': 'vRed', 'textRuns.0.color': 'vBlue' })

      // Updating a shared text style that removes lineHeightPixels succeeds cleanly
      editor.select([textSyncA.id])
      expect(updateSketchTextStyle(editor)).toBe(true)
      expect(editor.state.doc.nodes[textSyncB.id].textStyle?.lineHeightPixels).toBeUndefined()
    } finally {
      editor.dispose()
    }

    // 5. Read-only guard blocks replacementSelection / canReplaceSketchSelection
    const roEditor = new Editor(validateDocument(doc))
    roEditor.setMutationRestriction('Read-only')
    try {
      roEditor.select([rectReplace.id])
      expect(canReplaceSketchSelection(roEditor, 'component')).toBe(false)
      expect(canReplaceSketchSelection(roEditor, 'paint')).toBe(false)
      expect(replacementSelection(roEditor, 'component')).toBeUndefined()
      roEditor.select([textLayer.id])
      expect(canReplaceSketchSelection(roEditor, 'text')).toBe(false)
      expect(replacementSelection(roEditor, 'text')).toBeUndefined()
      expect(editAssetStyles(roEditor, roEditor.authoredDocument, ['bordered'], style => {
        style.strokes = []
      })).toBe(false)
    } finally {
      roEditor.dispose()
    }
  })
})

describe('#6934 Display P3 gamut mapping to HEX/HSL and 8-digit hex alpha preservation', () => {
  test('maps Display P3 colors into sRGB for HEX/HSL while keeping P3 channels for P3 APIs', () => {
    const p3 = 'color(display-p3 0.5 0.8 0.2)'
    const fields = colorFields(p3, 'display-p3')
    expect(fields).toBeDefined()
    expect(fields?.space).toBe('display-p3')
    expect(fields?.channels).toEqual([0.5, 0.8, 0.2])
    expect(fields?.hex).toBe('64CE00')

    expect(formatDevColor(p3, 1, 'hex', 'display-p3')).toBe('#64CE00')
    expect(formatDevColor(p3, 1, 'hsl', 'display-p3')).toBe('hsla(91, 100%, 40%, 1)')
    expect(formatDevColor(p3, 1, 'rgb', 'display-p3')).toBe('color(display-p3 0.5 0.8 0.2 / 1)')
    expect(formatDevColor(p3, 1, 'nscolor-swift', 'display-p3')).toBe('NSColor(displayP3Red: 0.5, green: 0.8, blue: 0.2, alpha: 1)')

    expect(formatColorCopyValue(p3, 1, 'hex', 'display-p3')).toBe('#64CE00')
    expect(formatColorCopyValue(p3, 1, 'hsl', 'display-p3')).toBe('hsla(91, 100%, 40%, 1)')
    expect(formatColorCopyValue(p3, 1, 'rgb', 'display-p3')).toBe('color(display-p3 0.5 0.8 0.2 / 1)')
    expect(formatColorCopyValue(p3, 1, 'swiftui', 'display-p3')).toBe('Color(.displayP3, red: 0.5, green: 0.8, blue: 0.2, opacity: 1)')
  })

  test('parses 8-digit hex alpha cleanly in colorFields, formatDevColor, and formatColorCopyValue', () => {
    const half = colorFields('#ff000080', 'srgb')
    expect(half?.hex).toBe('FF0000')
    expect(half?.alpha).toBeCloseTo(128 / 255, 6)
    expect(half?.percent).toBeCloseTo((128 / 255) * 100, 3)

    expect(formatDevColor('#ff000080', 1, 'hex', 'srgb')).toBe('#FF000080')
    expect(formatDevColor('#ff000080', 1, 'rgb', 'srgb')).toBe('rgba(255, 0, 0, 0.501961)')
    expect(formatDevColor('#ff000080', 1, 'hsl', 'srgb')).toBe('hsla(0, 100%, 50%, 0.501961)')
    expect(formatDevColor('#ff0000ff', 1, 'hex', 'srgb')).toBe('#FF0000')
    expect(formatDevColor('#ff000000', 1, 'hex', 'srgb')).toBe('#FF000000')

    expect(formatColorCopyValue('#ff000080', 1, 'hex', 'srgb')).toBe('#FF000080')
    expect(formatColorCopyValue('#ff000080', 1, 'swiftui', 'srgb')).toBe('Color(.sRGB, red: 1, green: 0, blue: 0, opacity: 0.501961)')
  })

  test('changedColor preserves Display P3 color space when editing HSL/HSB channels', () => {
    const p3 = 'color(display-p3 0.5 0.8 0.2)'
    const edited = changedColor(p3, 'display-p3', 0, '90', 'HSL')
    expect(edited).toBeDefined()
    expect(edited).not.toBe('#80cc33')
    expect(edited?.startsWith('color(display-p3 ')).toBe(true)
    expect(formatDevColor(edited!, 1, 'hsl', 'display-p3')).toBe('hsla(90, 100%, 40%, 1)')

    // No-op hue edit preserves original out-of-sRGB-gamut Display P3 channels
    const unchanged = changedColor(p3, 'display-p3', 0, '91', 'HSL')
    expect(unchanged).toBe('color(display-p3 0.5 0.8 0.2 / 1)')
  })
})

describe('#6916 applyMaskImage fail-closed guards for boolean and componentSet containers', () => {
  test('blocks boolean compound shapes, boolean operands, and direct componentSet children while allowing variant contents', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Mask guards')
    doc.schemaVersion = 10

    const boolUnion = node('vector', 0, 0, 160, 100)
    boolUnion.booleanOperation = 'union'
    boolUnion.fills = [{ ...paint('#000000', 'image'), image: OPAQUE_PNG, fit: 'cover' }]

    const boolImgOp = node('rectangle', 0, 0, 100, 100)
    boolImgOp.fills = [{ ...paint('#000000', 'image'), image: OPAQUE_PNG, fit: 'cover' }]

    const nestedBool = node('vector', 40, 0, 80, 80)
    nestedBool.booleanOperation = 'subtract'
    const nestedImg = node('rectangle', 0, 0, 80, 80)
    nestedImg.fills = [{ ...paint('#000000', 'image'), image: OPAQUE_PNG, fit: 'cover' }]
    nestedBool.children = [nestedImg.id]
    boolUnion.children = [boolImgOp.id, nestedBool.id]

    const compSet = node('section', 200, 0, 300, 160)
    compSet.componentSet = true
    compSet.fills = [{ ...paint('#000000', 'image'), image: OPAQUE_PNG, fit: 'cover' }]
    const variant = node('frame', 10, 10, 120, 120)
    variant.component = { variants: { State: 'Default' }, properties: {} }
    variant.fills = [{ ...paint('#000000', 'image'), image: OPAQUE_PNG, fit: 'cover' }]
    const variantPhoto = node('rectangle', 10, 10, 80, 80)
    variantPhoto.fills = [{ ...paint('#000000', 'image'), image: OPAQUE_PNG, fit: 'cover' }]
    variant.children = [variantPhoto.id]
    const setSection = node('section', 140, 10, 120, 120)
    const sectionVariant = node('frame', 10, 10, 80, 80)
    sectionVariant.component = { variants: { State: 'Hover' }, properties: {} }
    sectionVariant.fills = [{ ...paint('#000000', 'image'), image: OPAQUE_PNG, fit: 'cover' }]
    setSection.children = [sectionVariant.id]
    compSet.children = [variant.id, setSection.id]

    doc.nodes = Object.fromEntries(
      [boolUnion, boolImgOp, nestedBool, nestedImg, compSet, variant, variantPhoto, setSection, sectionVariant].map(n => [n.id, n]),
    )
    doc.pages[0].children = [boolUnion.id, compSet.id]

    const editor = new Editor(validateDocument(doc))
    try {
      for (const blockedId of [boolUnion.id, boolImgOp.id, nestedBool.id, nestedImg.id, compSet.id, variant.id, sectionVariant.id]) {
        editor.select([blockedId])
        expect(canApplyMaskImage(editor)).toBe(false)
        expect(applyMaskImage(editor)).toBe(false)
      }
      expect(editor.state.doc.nodes[boolUnion.id].children).toEqual([boolImgOp.id, nestedBool.id])
      expect(editor.state.doc.nodes[compSet.id].children).toEqual([variant.id, setSection.id])

      // Regular image inside a component variant remains eligible and wraps inside the variant
      editor.select([variantPhoto.id])
      expect(canApplyMaskImage(editor)).toBe(true)
      expect(applyMaskImage(editor)).toBe(true)
      const wrappedId = editor.state.doc.nodes[variant.id].children[0]
      expect(editor.state.doc.nodes[wrappedId].kind).toBe('group')
      expect(editor.state.doc.nodes[wrappedId].children).toHaveLength(2)
    } finally {
      editor.dispose()
    }
  })
})

describe('#6915 numericExpression arithmetic, rem/em units, propertyUnit, and sketchAnchorSize', () => {
  test('evaluates length and percent percentage arithmetic consistently including parentheses', () => {
    // Length field (base = 200)
    expect(propertyExpression('50%', 200, 'length')).toBe(100)
    expect(propertyExpression('50% / 2', 200, 'length')).toBe(50)
    expect(propertyExpression('(50%) * 2', 200, 'length')).toBe(200)
    expect(propertyExpression('50% * 2', 200, 'length')).toBe(200)
    expect(propertyExpression('100 * 50%', 200, 'length')).toBe(50)
    expect(propertyExpression('100 * (50%)', 200, 'length')).toBe(50)
    expect(propertyExpression('100 * (50% + 25%)', 200, 'length')).toBe(75)
    expect(propertyExpression('200 / 50%', 200, 'length')).toBe(400)

    // Percent field (base = 80)
    expect(propertyExpression('50%', 80, 'percent')).toBe(50)
    expect(propertyExpression('50% * 2', 80, 'percent')).toBe(100)
    expect(propertyExpression('*50%', 80, 'percent')).toBe(40)
    expect(propertyExpression('80 * 50%', 80, 'percent')).toBe(40)
    expect(propertyExpression('80 * (50%)', 80, 'percent')).toBe(40)
    expect(propertyExpression('80 / 50%', 80, 'percent')).toBe(160)
    expect(numericExpression('*=50%', 80, 'percent')).toBe(40)
  })

  test('supports rem/em length units and does not classify Font Weight as length', () => {
    expect(numericExpression('2rem', 16, 'length')).toBe(32)
    expect(numericExpression('1.5em', 16, 'length')).toBe(24)
    expect(numericExpression('2rem + 8px', 0, 'length')).toBe(40)
    expect(() => numericExpression('2rem', 0, 'angle')).toThrow()
    expect(() => numericExpression('1.5em', 0, 'time')).toThrow()

    expect(propertyUnit('Font Weight')).toBe('number')
    expect(propertyUnit('Weight')).toBe('number')
    expect(propertyUnit('Stroke weight')).toBe('length')
    expect(propertyUnit('Top stroke weight')).toBe('length')
  })

  test('sketchAnchorSize preserves parent-dimension base for compound percentage expressions', () => {
    expect(sketchAnchorSize('50%', 100, 400)).toBe(200)
    expect(sketchAnchorSize('50% + 10', 100, 400)).toBe(210)
    expect(sketchAnchorSize('50% - 20', 100, 400)).toBe(180)
    expect(sketchAnchorSize('50% * 2', 100, 400)).toBe(400)
    expect(sketchAnchorSize('(50% + 20) / 2', 100, 400)).toBe(110)
    expect(sketchAnchorSize('10 + 50%', 100, 400)).toBe(210)
    expect(sketchAnchorSize('2rem + 50%', 100, 400)).toBe(232)
    expect(sketchAnchorSize('50% + 10', 100, undefined)).toBe(60)
    // Relative expressions continue using the layer's own original size
    expect(sketchAnchorSize('*50%', 100, 400)).toBe(50)
    expect(sketchAnchorSize('+=50%', 100, 400)).toBe(150)
    expect(sketchAnchorSize('+20', 100, 400)).toBe(120)

    // Plain rem/em are not misparsed as middle-anchor 'm', while explicit anchor suffixes work
    expect(sketchNumericAnchor('2rem', 'width')).toBeUndefined()
    expect(sketchNumericAnchor('1.5em', 'height')).toBeUndefined()
    expect(sketchNumericAnchor('2remr', 'width')).toEqual({ expression: '2rem', anchor: 1 })
    expect(sketchNumericAnchor('1.5emc', 'height')).toEqual({ expression: '1.5em', anchor: 0.5 })
  })
})
