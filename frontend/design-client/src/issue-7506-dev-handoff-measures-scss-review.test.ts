// Real Editor / Rust WASM regression suite for #7506:
// - devHandoffCode (SwiftUI & Compose): gradient text fills, text strokes, and reverseFlow
// - devTokenRows & automation/scss-export: sketchLayerStyleOverridden / sketchTextStyleOverridden
// - addDevMeasure: pageId existence and protected-page guards
// - review-export: CSV invalid-timestamp resilience and Markdown single-line injection sanitization
// Pure-local client & Rust WASM verification; does not claim real-GPU Electron window acceptance.
import { afterEach, describe, expect, test } from 'vitest'
import { exportDesignCode } from './automation/export'
import { createScssColorSession } from './automation/scss-export'
import { emptySystem } from './design-system'
import { devHandoffCode, devTokenRows } from './dev-handoff'
import { addDevMeasure, readDevMeasures } from './dev-measures'
import { Editor } from './engine'
import { blank, defaultLayout, defaultTextStyle, effect, node, paint, stroke, uid, validateDocument, type DesignDocument, type LocalReview } from './model'
import {
  exportReviewsToCsv,
  exportReviewsToMarkdown,
  formatReviewTimestamp,
  reviewEditKey,
} from './review-export'

const editors: Editor[] = []
function makeEditor(doc: DesignDocument): Editor {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

afterEach(() => {
  while (editors.length) editors.pop()!.dispose()
})

describe('#7506 devHandoffCode SwiftUI/Compose gradient text, text strokes, and reverseFlow', () => {
  test('uses topmost gradient paint for text fills and never falls back to an occluded solid fill', () => {
    const doc = blank('Gradient text #7506')
    doc.schemaVersion = 4
    const linearText = node('text', 0, 0, 220, 48)
    linearText.name = 'HeroGradientTitle'
    linearText.text = 'Futureox'
    linearText.fontSize = 32
    linearText.fills = [
      paint('#ff0000'),
      {
        ...paint('#2563eb', 'linear'),
        angle: 90,
        stops: [
          { offset: 0, color: '#2563eb' },
          { offset: 1, color: '#10b981' },
        ],
      },
    ]

    const radialText = node('text', 0, 60, 200, 40)
    radialText.name = 'RadialTitle'
    radialText.text = 'Radial'
    radialText.fontSize = 24
    radialText.fills = [
      paint('#ff0000'),
      {
        ...paint('#9333ea', 'radial'),
        stops: [
          { offset: 0, color: '#9333ea' },
          { offset: 1, color: '#f59e0b' },
        ],
      },
    ]

    const angularText = node('text', 0, 120, 200, 40)
    angularText.name = 'AngularTitle'
    angularText.text = 'Angular'
    angularText.fontSize = 24
    angularText.fills = [
      paint('#ff0000'),
      {
        ...paint('#0ea5e9', 'angular'),
        stops: [
          { offset: 0, color: '#0ea5e9' },
          { offset: 1, color: '#ec4899' },
        ],
      },
    ]

    const imageTopText = node('text', 0, 180, 200, 40)
    imageTopText.name = 'ImageTopText'
    imageTopText.text = 'Masked'
    imageTopText.fontSize = 24
    imageTopText.fills = [
      paint('#ff0000'),
      {
        ...paint('#ffffff', 'image'),
        image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      },
    ]

    const solidText = node('text', 0, 240, 160, 32)
    solidText.name = 'SolidText'
    solidText.text = 'Solid'
    solidText.fontSize = 20
    solidText.fills = [
      paint('#ff0000'),
      paint('#00aa55'),
      { ...paint('#0000ff'), visible: false },
    ]

    doc.nodes = {
      [linearText.id]: linearText,
      [radialText.id]: radialText,
      [angularText.id]: angularText,
      [imageTopText.id]: imageTopText,
      [solidText.id]: solidText,
    }
    doc.pages[0].children = [linearText.id, radialText.id, angularText.id, imageTopText.id, solidText.id]
    validateDocument(doc)
    const ed = makeEditor(doc)
    const pageId = ed.state.page

    // Linear gradient text
    const swiftLinear = devHandoffCode(ed.state.doc, pageId, [linearText.id], 'swiftui').text
    expect(swiftLinear).toContain('.foregroundStyle(LinearGradient(')
    expect(swiftLinear).toContain('startPoint: .top, endPoint: .bottom')
    expect(swiftLinear).not.toContain('Color(red: 1, green: 0, blue: 0')

    const composeLinear = devHandoffCode(ed.state.doc, pageId, [linearText.id], 'compose').text
    expect(composeLinear).toContain('style = TextStyle(brush = Brush.linearGradient(')
    expect(composeLinear).toContain('Color(0xFF2563EB)')
    expect(composeLinear).toContain('Color(0xFF10B981)')
    expect(composeLinear).not.toContain('0xFFFF0000')
    expect(composeLinear).not.toContain('color = ')

    // Radial & angular gradient text
    const swiftRadial = devHandoffCode(ed.state.doc, pageId, [radialText.id], 'swiftui').text
    expect(swiftRadial).toContain('.foregroundStyle(RadialGradient(')
    expect(swiftRadial).not.toContain('Color(red: 1, green: 0, blue: 0')
    const composeRadial = devHandoffCode(ed.state.doc, pageId, [radialText.id], 'compose').text
    expect(composeRadial).toContain('style = TextStyle(brush = Brush.radialGradient(')
    expect(composeRadial).not.toContain('0xFFFF0000')

    const swiftAngular = devHandoffCode(ed.state.doc, pageId, [angularText.id], 'swiftui').text
    expect(swiftAngular).toContain('.foregroundStyle(AngularGradient(')
    expect(swiftAngular).not.toContain('Color(red: 1, green: 0, blue: 0')
    const composeAngular = devHandoffCode(ed.state.doc, pageId, [angularText.id], 'compose').text
    expect(composeAngular).toContain('style = TextStyle(brush = Brush.sweepGradient(')
    expect(composeAngular).not.toContain('0xFFFF0000')

    // Non-renderable topmost fill (image) must NOT penetrate through to occluded solid #ff0000
    const swiftImageTop = devHandoffCode(ed.state.doc, pageId, [imageTopText.id], 'swiftui').text
    expect(swiftImageTop).not.toContain('Color(red: 1, green: 0, blue: 0')
    expect(swiftImageTop).not.toContain('.foregroundStyle(')
    const composeImageTop = devHandoffCode(ed.state.doc, pageId, [imageTopText.id], 'compose').text
    expect(composeImageTop).not.toContain('0xFFFF0000')
    expect(composeImageTop).not.toContain('color = ')

    // Negative control: topmost visible solid fill still emits solid color
    const swiftSolid = devHandoffCode(ed.state.doc, pageId, [solidText.id], 'swiftui').text
    expect(swiftSolid).toContain('.foregroundStyle(Color(red: 0, green: 0.667, blue: 0.333, opacity: 1))')
    const composeSolid = devHandoffCode(ed.state.doc, pageId, [solidText.id], 'compose').text
    expect(composeSolid).toContain('color = Color(0xFF00AA55)')
    expect(composeSolid).not.toContain('TextStyle(brush =')
  })

  test('never emits box-model borders on text nodes while keeping box borders on non-text layers', () => {
    const doc = blank('Text strokes #7506')
    doc.schemaVersion = 38
    const outlinedText = node('text', 0, 0, 180, 40)
    outlinedText.name = 'OutlinedText'
    outlinedText.text = 'Outlined'
    outlinedText.fontSize = 24
    outlinedText.fills = [paint('#111111')]
    outlinedText.strokes = [stroke('#ef4444', 2)]

    const sideWeightText = node('text', 0, 60, 180, 40)
    sideWeightText.name = 'SideWeightText'
    sideWeightText.text = 'Sides'
    sideWeightText.fontSize = 20
    sideWeightText.fills = [paint('#111111')]
    sideWeightText.strokes = [{ ...stroke('#2563eb', 0), sideWeights: [2, 0, 4, 0] }]

    const borderedBox = node('rectangle', 0, 120, 120, 60)
    borderedBox.name = 'BorderedBox'
    borderedBox.fills = [paint('#ffffff')]
    borderedBox.strokes = [stroke('#ef4444', 2)]

    doc.nodes = {
      [outlinedText.id]: outlinedText,
      [sideWeightText.id]: sideWeightText,
      [borderedBox.id]: borderedBox,
    }
    doc.pages[0].children = [outlinedText.id, sideWeightText.id, borderedBox.id]
    validateDocument(doc)
    const ed = makeEditor(doc)
    const pageId = ed.state.page

    // Uniform text stroke: no box border in SwiftUI or Compose
    const swiftText = devHandoffCode(ed.state.doc, pageId, [outlinedText.id], 'swiftui').text
    expect(swiftText).not.toContain('.overlay(')
    expect(swiftText).not.toContain('Rectangle().stroke')
    expect(swiftText).toContain('// Text stroke (2,')

    const composeText = devHandoffCode(ed.state.doc, pageId, [outlinedText.id], 'compose').text
    expect(composeText).not.toContain('.border(')
    expect(composeText).not.toContain('Modifier.border')
    expect(composeText).not.toContain('drawBehind')
    expect(composeText).toContain('// Text stroke (2.dp,')

    // Non-uniform sideWeights on text: also no box border or edge drawBehind
    const swiftSideText = devHandoffCode(ed.state.doc, pageId, [sideWeightText.id], 'swiftui').text
    expect(swiftSideText).not.toContain('.overlay(')
    expect(swiftSideText).not.toContain('Rectangle().fill(')
    const composeSideText = devHandoffCode(ed.state.doc, pageId, [sideWeightText.id], 'compose').text
    expect(composeSideText).not.toContain('.border(')
    expect(composeSideText).not.toContain('drawBehind')

    // Negative control: non-text shape still emits box border
    const swiftBox = devHandoffCode(ed.state.doc, pageId, [borderedBox.id], 'swiftui').text
    expect(swiftBox).toContain('.overlay(Rectangle().stroke(')
    const composeBox = devHandoffCode(ed.state.doc, pageId, [borderedBox.id], 'compose').text
    expect(composeBox).toContain('.border(2.dp, Color(0xFFEF4444), RectangleShape)')
  })

  test('honors layout.reverseFlow across horizontal, vertical, wrap, and grid auto-layout in SwiftUI & Compose', () => {
    const buildStackDoc = (mode: 'horizontal' | 'vertical' | 'grid', reverseFlow: boolean, wrap = false) => {
      const doc = blank(`ReverseFlow ${mode}`)
      doc.schemaVersion = 31
      const container = node('frame', 0, 0, 260, 120)
      container.name = 'StackContainer'
      container.layout = {
        ...defaultLayout(),
        mode,
        gap: 12,
        lineGap: 8,
        padding: [8, 8, 8, 8],
        wrap,
        reverseFlow,
        columns: 2,
      }
      const first = node('rectangle', 0, 0, 80, 40)
      first.name = 'FirstChild'
      first.fills = [paint('#ef4444')]
      const second = node('rectangle', 0, 0, 80, 40)
      second.name = 'SecondChild'
      second.fills = [paint('#2563eb')]
      container.children = [first.id, second.id]
      doc.nodes = { [container.id]: container, [first.id]: first, [second.id]: second }
      doc.pages[0].children = [container.id]
      validateDocument(doc)
      return { doc, container, first, second }
    }

    for (const [mode, wrap] of [
      ['horizontal', false],
      ['vertical', false],
      ['horizontal', true],
      ['grid', false],
    ] as const) {
      const { doc: revDoc, container: revContainer, first: revFirst, second: revSecond } = buildStackDoc(mode, true, wrap)
      const revEd = makeEditor(revDoc)
      const resolvedFirst = revEd.state.doc.nodes[revFirst.id]
      const resolvedSecond = revEd.state.doc.nodes[revSecond.id]
      // Confirm Rust WASM layout actually places SecondChild ahead of FirstChild visually
      if (mode === 'vertical') {
        expect(resolvedSecond.transform[5]).toBeLessThan(resolvedFirst.transform[5])
      } else {
        expect(resolvedSecond.transform[4]).toBeLessThan(resolvedFirst.transform[4])
      }

      const swiftRev = devHandoffCode(revEd.state.doc, revEd.state.page, [revContainer.id], 'swiftui').text
      expect(swiftRev.indexOf('// SecondChild')).toBeGreaterThan(-1)
      expect(swiftRev.indexOf('// FirstChild')).toBeGreaterThan(-1)
      expect(swiftRev.indexOf('// SecondChild')).toBeLessThan(swiftRev.indexOf('// FirstChild'))

      const composeRev = devHandoffCode(revEd.state.doc, revEd.state.page, [revContainer.id], 'compose').text
      expect(composeRev.indexOf('// SecondChild')).toBeGreaterThan(-1)
      expect(composeRev.indexOf('// FirstChild')).toBeGreaterThan(-1)
      expect(composeRev.indexOf('// SecondChild')).toBeLessThan(composeRev.indexOf('// FirstChild'))

      // Negative control: normal flow keeps FirstChild before SecondChild
      const { doc: normalDoc, container: normalContainer } = buildStackDoc(mode, false, wrap)
      const normalEd = makeEditor(normalDoc)
      const swiftNormal = devHandoffCode(normalEd.state.doc, normalEd.state.page, [normalContainer.id], 'swiftui').text
      expect(swiftNormal.indexOf('// FirstChild')).toBeLessThan(swiftNormal.indexOf('// SecondChild'))
      const composeNormal = devHandoffCode(normalEd.state.doc, normalEd.state.page, [normalContainer.id], 'compose').text
      expect(composeNormal.indexOf('// FirstChild')).toBeLessThan(composeNormal.indexOf('// SecondChild'))
    }

    // Explicit stackingOrder: 'last-on-top' overrides reverseFlow matching Rust Layout::reverses_flow()
    const { doc: overrideDoc, container: overrideContainer, first: ovFirst, second: ovSecond } = buildStackDoc('horizontal', true, false)
    overrideContainer.layout = { ...overrideContainer.layout!, stackingOrder: 'last-on-top' }
    validateDocument(overrideDoc)
    const ovEd = makeEditor(overrideDoc)
    expect(ovEd.state.doc.nodes[ovFirst.id].transform[4]).toBeLessThan(ovEd.state.doc.nodes[ovSecond.id].transform[4])
    const swiftOv = devHandoffCode(ovEd.state.doc, ovEd.state.page, [overrideContainer.id], 'swiftui').text
    expect(swiftOv.indexOf('// FirstChild')).toBeLessThan(swiftOv.indexOf('// SecondChild'))
    const composeOv = devHandoffCode(ovEd.state.doc, ovEd.state.page, [overrideContainer.id], 'compose').text
    expect(composeOv.indexOf('// FirstChild')).toBeLessThan(composeOv.indexOf('// SecondChild'))
  })
})

describe('#7506 devTokenRows and scss-export respect sketchLayerStyleOverridden / sketchTextStyleOverridden', () => {
  test('omits overridden shared styles and their style-level variable tokens in devTokenRows and SCSS fillColor', () => {
    const doc = blank('Overridden styles #7506')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.theme = 'Light'
    system.variables.brandColor = {
      name: 'Brand Color',
      kind: 'color',
      collection: 'theme',
      values: { Light: '#2563eb' },
      codeSyntax: { WEB: 'var(--brand)', iOS: 'Color.brand', ANDROID: 'BrandColor' },
    }
    system.variables.localColor = {
      name: 'Local Accent',
      kind: 'color',
      collection: 'theme',
      values: { Light: '#dc2626' },
      codeSyntax: { WEB: 'var(--local)', iOS: 'Color.local', ANDROID: 'LocalAccent' },
    }
    system.variables.bodySize = {
      name: 'Body Size',
      kind: 'number',
      collection: 'theme',
      values: { Light: 18 },
      codeSyntax: { WEB: 'var(--body-size)', iOS: 'FontSize.body', ANDROID: 'BodySize' },
    }
    system.styles.brandFill = {
      name: 'Brand Fill',
      kind: 'paint',
      value: [paint('#2563eb')],
      bindings: { 'fills.0.color': 'brandColor' },
    }
    system.styles.cardShadow = {
      name: 'Card Shadow',
      kind: 'effect',
      value: [effect('shadow')],
    }
    system.styles.heading = {
      name: 'Heading Style',
      kind: 'text',
      value: { ...defaultTextStyle(), weight: 700 },
      bindings: { fontSize: 'bodySize' },
    }

    const overriddenBox = node('rectangle', 0, 0, 120, 60)
    overriddenBox.name = 'OverriddenBox'
    // Keep same hex color as brandFill to prove suppression is driven by sketchLayerStyleOverridden, not color mismatch.
    overriddenBox.fills = [paint('#2563eb')]
    overriddenBox.styleRefs = { fills: 'brandFill', effects: 'cardShadow' }
    overriddenBox.sketchLayerStyleOverridden = true

    const linkedBox = node('rectangle', 140, 0, 120, 60)
    linkedBox.name = 'LinkedBox'
    linkedBox.fills = [paint('#2563eb')]
    linkedBox.styleRefs = { fills: 'brandFill' }

    const overriddenText = node('text', 0, 80, 160, 32)
    overriddenText.name = 'OverriddenText'
    overriddenText.text = 'Custom Text'
    overriddenText.fontSize = 24
    overriddenText.fills = [paint('#dc2626')]
    overriddenText.bindings = { 'fills.0.color': 'localColor' }
    overriddenText.styleRefs = { textStyle: 'heading' }
    overriddenText.sketchTextStyleOverridden = true

    const linkedText = node('text', 180, 80, 160, 32)
    linkedText.name = 'LinkedText'
    linkedText.text = 'Linked Text'
    linkedText.fontSize = 18
    linkedText.styleRefs = { textStyle: 'heading' }

    doc.nodes = {
      [overriddenBox.id]: overriddenBox,
      [linkedBox.id]: linkedBox,
      [overriddenText.id]: overriddenText,
      [linkedText.id]: linkedText,
    }
    doc.pages[0].children = [overriddenBox.id, linkedBox.id, overriddenText.id, linkedText.id]
    validateDocument(doc)
    const ed = makeEditor(doc)
    const liveDoc = ed.state.doc

    // devTokenRows: overridden fills style & its variable binding are excluded; un-overridden effects style remains
    const ovBoxRows = devTokenRows(liveDoc, liveDoc.nodes[overriddenBox.id])
    expect(ovBoxRows).toEqual([{ path: 'effects', name: 'Card Shadow' }])

    // Negative control: linked box emits both shared style and style-level variable token
    const linkedBoxRows = devTokenRows(liveDoc, liveDoc.nodes[linkedBox.id])
    expect(linkedBoxRows).toEqual([
      { path: 'fills', name: 'Brand Fill' },
      { path: 'fills.0.color', name: 'Brand Color', web: 'var(--brand)', ios: 'Color.brand', android: 'BrandColor' },
    ])

    // devTokenRows: overridden textStyle & its style-level fontSize token are excluded; direct bindings remain
    const ovTextRows = devTokenRows(liveDoc, liveDoc.nodes[overriddenText.id])
    expect(ovTextRows).toEqual([
      { path: 'fills.0.color', name: 'Local Accent', web: 'var(--local)', ios: 'Color.local', android: 'LocalAccent' },
    ])

    // Negative control: linked text emits textStyle and style-level variable token
    const linkedTextRows = devTokenRows(liveDoc, liveDoc.nodes[linkedText.id])
    expect(linkedTextRows).toEqual([
      { path: 'textStyle', name: 'Heading Style' },
      { path: 'fontSize', name: 'Body Size', web: 'var(--body-size)', ios: 'FontSize.body', android: 'BodySize' },
    ])

    // SwiftUI/Compose token comments also omit overridden shared style tokens
    const swiftOv = devHandoffCode(liveDoc, ed.state.page, [overriddenBox.id], 'swiftui').text
    expect(swiftOv).not.toContain('Color.brand')
    const composeOv = devHandoffCode(liveDoc, ed.state.page, [overriddenBox.id], 'compose').text
    expect(composeOv).not.toContain('BrandColor')

    // Direct createScssColorSession().fillColor check
    const scssSession = createScssColorSession(
      liveDoc,
      value => value.toLowerCase(),
      { colorMismatch() {}, numberMismatch() {} },
      value => String(value),
    )
    expect(scssSession.fillColor(liveDoc.nodes[overriddenBox.id], 0, '#2563eb')).toBeUndefined()
    expect(scssSession.fillColor(liveDoc.nodes[linkedBox.id], 0, '#2563eb')).toBeDefined()

    // Full SCSS export: overridden box does NOT emit $Brand-Fill or spurious SCSS_PAINT_STYLE_OMITTED warning
    const ovScss = exportDesignCode(liveDoc, { syntax: 'scss', nodeIds: [overriddenBox.id] })
    expect(ovScss.scss).not.toContain('$Brand-Fill')
    expect(ovScss.scss).toContain('background-color:#2563eb')
    expect(ovScss.warnings.some(w => w.code === 'SCSS_PAINT_STYLE_OMITTED')).toBe(false)

    // Negative control: linked box DOES emit $Brand-Fill
    const linkedScss = exportDesignCode(liveDoc, { syntax: 'scss', nodeIds: [linkedBox.id] })
    expect(linkedScss.scss).toContain('$Brand-Fill: #2563eb;')
    expect(linkedScss.scss).toContain('background-color:$Brand-Fill')
  })
})

describe('#7506 addDevMeasure pageId validation and protected-page guards', () => {
  test('rejects non-existent, external library, Figma internal, and Sketch auxiliary pages without mutating doc', () => {
    const doc = blank('Measure guards #7506')
    doc.schemaVersion = 42
    const userPageId = doc.pages[0].id
    const libPageId = uid()
    const internalPageId = uid()
    const auxPageId = uid()
    doc.pages.push(
      { id: libPageId, name: 'External Library', children: [], background: '#ffffff' },
      { id: internalPageId, name: 'Figma Internal', children: [], background: '#ffffff' },
      { id: auxPageId, name: 'Sketch Symbols', children: [], background: '#ffffff' },
    )
    const system = (doc.designSystem = emptySystem())
    system.libraries = {
      extLib: {
        name: 'UI Kit',
        version: 1,
        digest: 'sha256:uikit',
        componentIds: [],
        nodeMap: {},
        pageId: libPageId,
      },
    }
    system.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [internalPageId] },
      sketchAuxiliaryPages: { [auxPageId]: 'symbols' },
    }
    validateDocument(doc)
    const ed = makeEditor(doc)
    const workingDoc = structuredClone(ed.state.doc)
    const snapshotBefore = JSON.stringify(workingDoc)

    for (const [id, pageId] of [
      ['m-missing', 'non-existent-page'],
      ['m-lib', libPageId],
      ['m-internal', internalPageId],
      ['m-aux', auxPageId],
    ] as const) {
      expect(
        addDevMeasure(workingDoc, {
          id,
          pageId,
          from: { x: 10, y: 20 },
          to: { x: 110, y: 20 },
        }),
      ).toBe(false)
    }
    expect(JSON.stringify(workingDoc)).toBe(snapshotBefore)
    expect(readDevMeasures(workingDoc)).toEqual([])
    expect(workingDoc.fdCompatibility).toBeUndefined()

    // Positive control: editable user page succeeds and passes validation
    expect(
      addDevMeasure(workingDoc, {
        id: 'm-valid',
        pageId: userPageId,
        from: { x: 10, y: 20 },
        to: { x: 110, y: 20 },
      }),
    ).toBe(true)
    expect(readDevMeasures(workingDoc)).toEqual([
      { id: 'm-valid', pageId: userPageId, from: { x: 10, y: 20 }, to: { x: 110, y: 20 } },
    ])
    validateDocument(workingDoc)
  })
})

describe('#7506 review-export CSV invalid timestamps & Markdown newline injection', () => {
  test('exportReviewsToCsv handles NaN, non-positive, non-finite, and out-of-range Date timestamps without throwing', () => {
    const doc = blank('CSV Timestamps #7506')
    const validTs = Date.parse('2026-12-26T05:00:00Z')
    const validEdited = Date.parse('2026-12-26T05:15:00Z')
    const reviews: LocalReview[] = [
      {
        id: 'rev-timestamps',
        pageId: doc.pages[0].id,
        position: { x: 10, y: 20 },
        kind: 'comment',
        resolved: false,
        messages: [
          { id: 'm-nan', author: 'Alice', text: 'NaN createdAt', createdAt: Number.NaN },
          { id: 'm-inf', author: 'Bob', text: 'Inf createdAt', createdAt: Number.POSITIVE_INFINITY },
          { id: 'm-zero', author: 'Carol', text: 'Zero createdAt', createdAt: 0 },
          { id: 'm-neg', author: 'Dave', text: 'Neg createdAt', createdAt: -500 },
          { id: 'm-overflow', author: 'Eve', text: 'Overflow Date', createdAt: 1e20 },
          { id: 'm-ok', author: 'Frank', text: 'Valid ts', createdAt: validTs },
        ],
      },
    ]
    const editedMap: Record<string, number> = {
      [reviewEditKey(doc.id, 'rev-timestamps', 'm-nan')]: Number.NaN,
      [reviewEditKey(doc.id, 'rev-timestamps', 'm-overflow')]: 1e20,
      [reviewEditKey(doc.id, 'rev-timestamps', 'm-ok')]: validEdited,
    }

    expect(formatReviewTimestamp(Number.NaN, 'en')).toBe('')
    expect(formatReviewTimestamp(1e20, 'en')).toBe('')

    const csv = exportReviewsToCsv(doc, reviews, editedMap)
    const rows = csv.trim().split('\r\n').slice(1)
    expect(rows).toHaveLength(6)
    // Columns: 0=ThreadID ... 9=Author, 10=Created At, 11=Edited At, 12=Message
    for (let i = 0; i < 5; i++) {
      const cols = rows[i].split(',')
      expect(cols[10]).toBe('')
      expect(cols[11]).toBe('')
    }
    const okCols = rows[5].split(',')
    expect(okCols[10]).toBe('2026-12-26T05:00:00.000Z')
    expect(okCols[11]).toBe('2026-12-26T05:15:00.000Z')
  })

  test('exportReviewsToMarkdown sanitizes CR/LF/LS/PS across doc name, page, breadcrumb, category, pinned props, and author', () => {
    const doc = blank('Design Spec\n# Injected Doc Heading\r\nSubtitle')
    doc.pages[0].name = 'Home\r## Injected Page Heading'
    const section = node('section', 0, 0, 400, 300)
    section.name = 'Checkout\u2028## Injected Section'
    const frame = node('frame', 20, 20, 200, 120)
    frame.name = 'Card\u2029### Injected Frame'
    const layer = node('rectangle', 10, 10, 80, 40)
    layer.name = 'Button\n## Injected Layer'
    section.children = [frame.id]
    frame.children = [layer.id]
    doc.nodes = { [section.id]: section, [frame.id]: frame, [layer.id]: layer }
    doc.pages[0].children = [section.id]
    const system = (doc.designSystem = emptySystem())
    system.annotationCategories = [{ id: 'cat-1', label: 'Urgent\r\n## Injected Category', color: '#ef4444' }]

    const reviews: LocalReview[] = [
      {
        id: 'rev-md',
        pageId: doc.pages[0].id,
        nodeId: layer.id,
        position: { x: 5, y: 5 },
        kind: 'annotation',
        resolved: false,
        category: { id: 'cat-1', label: 'Urgent\r\n## Injected Category', color: '#ef4444' },
        pinnedProperties: ['width\n## Injected Prop', 'fills'],
        messages: [
          {
            id: 'm-1',
            author: 'Alice\n## Injected Heading',
            text: 'Line 1\rLine 2\u2028Line 3\nLine 4',
            createdAt: Date.parse('2026-12-26T05:00:00Z'),
          },
          {
            id: 'm-2',
            author: '\r\nBob\u2029### Another Heading\n',
            text: 'Follow-up',
            createdAt: Number.NaN,
          },
        ],
      },
    ]

    const md = exportReviewsToMarkdown(doc, reviews, { [reviewEditKey(doc.id, 'rev-md', 'm-1')]: 1e20 }, 'en')
    // No raw CR or Unicode line separators survive
    expect(md).not.toMatch(/[\r\u2028\u2029]/)
    // Only the document H1 and the single review thread H2 may start with `#`
    const headingLines = md.split('\n').filter(line => /^#{1,6}\s/.test(line))
    expect(headingLines).toHaveLength(2)
    expect(headingLines[0]).toBe('# Design Spec # Injected Doc Heading Subtitle — Comments & Annotations')
    expect(headingLines[1]).toContain('Home ## Injected Page Heading · Checkout ## Injected Section / Card ### Injected Frame / Button ## Injected Layer')
    expect(md).toContain('- **Category**: Urgent ## Injected Category')
    expect(md).toContain('- **Pinned properties**: width ## Injected Prop, fills')
    expect(md).toContain('- **Alice ## Injected Heading** · ')
    expect(md).not.toContain('(edited ')
    expect(md).toContain('- **Bob ### Another Heading** · ')
    expect(md).toContain('  Line 1\n  Line 2\n  Line 3\n  Line 4')
  })
})
