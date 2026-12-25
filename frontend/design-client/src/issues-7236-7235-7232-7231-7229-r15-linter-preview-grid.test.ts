import { afterEach, describe, expect, test } from 'vitest'
import {
  canEditBitmapSelection,
  commitEditedBitmapToLayer,
  encodeRgbaToPngDataUrl,
  requestBitmapEdit,
} from './bitmap-pixel-edit'
import {
  htmlAttr,
  parseHtmlElements,
  swapPreviewElementComponent,
  type CodePreviewSource,
  type PreviewLayerSnapshot,
} from './code-preview-source'
import { withDocumentSpace } from './color'
import * as Components from './components'
import { lintDesignDocument } from './design-ai/design-linter'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import {
  blank,
  blankForLocale,
  defaultLayout,
  defaultTextStyle,
  node,
  paint,
  validateDocument,
} from './model'
import {
  pastePreviewDesignLayers,
  previewSnapshotToDocument,
} from './preview-design-layers'
import {
  applySketchStackArrowPlan,
  sketchStackArrowPlan,
} from './sketch-stack-commands'

const editors: Editor[] = []

function makeEditor(doc = blank('R15 Regression')): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function solidPng(r: number, g: number, b: number, a = 255, size = 4): string {
  const data = new Uint8ClampedArray(size * size * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r
    data[i + 1] = g
    data[i + 2] = b
    data[i + 3] = a
  }
  return encodeRgbaToPngDataUrl(data, size, size)
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

// ============================================================================
// #7236 — design-linter.ts: style.bindings, bound fontSize/weight/spacing,
//         and shared text styles
// ============================================================================
describe('#7236 lintDesignDocument resolves style.bindings, typography/spacing bindings, and shared textStyle', () => {
  test('eliminates false positives on compliant bound layers and catches true defects hidden behind stale literals', () => {
    const doc = blank('LinterBindings')
    doc.schemaVersion = 38
    const sys = emptySystem()
    sys.collections.tokens = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes.tokens = 'Light'
    sys.variables = {
      vGap8: { name: 'gap/8', collection: 'tokens', kind: 'number', values: { Light: 8 } },
      vLineGap12: { name: 'gap/12', collection: 'tokens', kind: 'number', values: { Light: 12 } },
      vPad16: { name: 'pad/16', collection: 'tokens', kind: 'number', values: { Light: 16 } },
      vBadGap5: { name: 'gap/5', collection: 'tokens', kind: 'number', values: { Light: 5 } },
      vBadPad6: { name: 'pad/6', collection: 'tokens', kind: 'number', values: { Light: 6 } },
      vSize16: { name: 'size/16', collection: 'tokens', kind: 'number', values: { Light: 16 } },
      vSize8: { name: 'size/8', collection: 'tokens', kind: 'number', values: { Light: 8 } },
      vDark: { name: 'text/dark', collection: 'tokens', kind: 'color', values: { Light: '#111111' } },
      vLight: { name: 'text/light', collection: 'tokens', kind: 'color', values: { Light: '#eeeeee' } },
      vWhite: { name: 'bg/white', collection: 'tokens', kind: 'color', values: { Light: '#ffffff' } },
    }
    sys.styles = {
      sDarkText: {
        name: 'Text/Dark',
        kind: 'paint',
        value: [paint('#eeeeee')],
        bindings: { 'fills.0.color': 'vDark' },
      },
      sLightText: {
        name: 'Text/Light',
        kind: 'paint',
        value: [paint('#111111')],
        bindings: { 'fills.0.color': 'vLight' },
      },
      sWhiteBg: {
        name: 'Surface/White',
        kind: 'paint',
        value: [paint('#111111')],
        bindings: { 'fills.0.color': 'vWhite' },
      },
      sTinyType: {
        name: 'Type/Tiny',
        kind: 'text',
        value: { ...defaultTextStyle(), fontSize: 9, weight: 400 },
      },
    }
    doc.designSystem = sys

    const card = node('frame', 0, 0, 320, 240)
    card.name = 'Card'
    card.fills = [paint('#111111')]
    card.styleRefs = { fills: 'sWhiteBg' }
    card.layout = {
      ...defaultLayout(),
      mode: 'vertical',
      gap: 5,
      lineGap: 7,
      padding: [5, 6, 7, 9],
    }
    card.bindings = {
      'layout.gap': 'vGap8',
      'layout.lineGap': 'vLineGap12',
      'layout.padding.0': 'vPad16',
      'layout.padding.1': 'vPad16',
      'layout.padding.2': 'vPad16',
      'layout.padding.3': 'vPad16',
    }

    const readable = node('text', 16, 16, 200, 24)
    readable.name = 'ReadableBoundText'
    readable.text = 'Accessible heading'
    readable.fontSize = 10
    readable.bindings = { fontSize: 'vSize16' }
    readable.styleRefs = { fills: 'sDarkText' }

    const invisible = node('text', 16, 48, 200, 24)
    invisible.name = 'InvisibleBoundText'
    invisible.text = 'Unreadable tiny text'
    invisible.fontSize = 16
    invisible.bindings = { fontSize: 'vSize8' }
    invisible.styleRefs = { fills: 'sLightText' }

    const tinyStyle = node('text', 16, 80, 200, 24)
    tinyStyle.name = 'TinyStyleText'
    tinyStyle.text = 'Shared tiny caption'
    tinyStyle.fontSize = 16
    tinyStyle.fills = [paint('#111111')]
    tinyStyle.styleRefs = { textStyle: 'sTinyType' }
    tinyStyle.bindings = { 'fills.0.color': 'vDark' }

    const offGridBound = node('frame', 0, 260, 320, 80)
    offGridBound.name = 'OffGridBoundCard'
    offGridBound.fills = [paint('#ffffff')]
    offGridBound.styleRefs = { fills: 'sWhiteBg' }
    offGridBound.layout = {
      ...defaultLayout(),
      mode: 'horizontal',
      gap: 8,
      lineGap: 8,
      padding: [8, 8, 8, 8],
    }
    offGridBound.bindings = {
      'layout.gap': 'vBadGap5',
      'layout.padding.0': 'vBadPad6',
    }

    card.children = [readable.id, invisible.id, tinyStyle.id]
    doc.nodes = Object.fromEntries([card, readable, invisible, tinyStyle, offGridBound].map(n => [n.id, n]))
    doc.pages[0].children = [card.id, offGridBound.id]
    validateDocument(doc)

    const report = lintDesignDocument(doc)
    const findingsFor = (id: string) => report.findings.filter(f => f.nodeId === id)

    expect(findingsFor(card.id)).toEqual([])
    expect(findingsFor(readable.id)).toEqual([])

    const invisibleFindings = findingsFor(invisible.id)
    expect(invisibleFindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: 'min-font-size', severity: 'P0' }),
        expect.objectContaining({ rule: 'wcag-contrast', severity: 'P0' }),
      ]),
    )
    expect(invisibleFindings.find(f => f.rule === 'min-font-size')?.message).toContain('8px')

    const tinyFindings = findingsFor(tinyStyle.id)
    expect(tinyFindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: 'min-font-size', severity: 'P0' }),
      ]),
    )
    expect(tinyFindings.find(f => f.rule === 'min-font-size')?.message).toContain('9px')

    const offGridFindings = findingsFor(offGridBound.id)
    expect(offGridFindings).toHaveLength(1)
    expect(offGridFindings[0]).toMatchObject({ rule: 'layout-rhythm', severity: 'P2' })
    expect(offGridFindings[0].message).toContain('gap=5')
    expect(offGridFindings[0].message).toContain('padding[0]=6')
  })

  test('respects node-over-style binding precedence, style opacity bindings, bound bold large-text thresholds, and Sketch override flags', () => {
    const doc = blank('LinterPrecedence')
    doc.schemaVersion = 38
    const sys = emptySystem()
    sys.collections.tokens = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes.tokens = 'Light'
    sys.variables = {
      vDark: { name: 'c/dark', collection: 'tokens', kind: 'color', values: { Light: '#111111' } },
      vLight: { name: 'c/light', collection: 'tokens', kind: 'color', values: { Light: '#eeeeee' } },
      vMediumGray: { name: 'c/med', collection: 'tokens', kind: 'color', values: { Light: '#767676' } },
      vFaint: { name: 'op/faint', collection: 'tokens', kind: 'number', values: { Light: 0.12 } },
      vBold: { name: 'weight/bold', collection: 'tokens', kind: 'number', values: { Light: 700 } },
      vSize19: { name: 'size/19', collection: 'tokens', kind: 'number', values: { Light: 19 } },
      vSize9: { name: 'size/9', collection: 'tokens', kind: 'number', values: { Light: 9 } },
    }
    sys.styles = {
      sLightPaint: {
        name: 'Paint/Light',
        kind: 'paint',
        value: [paint('#111111')],
        bindings: { 'fills.0.color': 'vLight' },
      },
      sFaintPaint: {
        name: 'Paint/Faint',
        kind: 'paint',
        value: [paint('#111111')],
        bindings: { 'fills.0.opacity': 'vFaint' },
      },
      sBoundBoldLarge: {
        name: 'Type/BoundLarge',
        kind: 'text',
        value: { ...defaultTextStyle(), fontSize: 12, weight: 400 },
        bindings: { fontSize: 'vSize19', 'textStyle.weight': 'vBold' },
      },
      sTinyBoundType: {
        name: 'Type/TinyBound',
        kind: 'text',
        value: { ...defaultTextStyle(), fontSize: 16, weight: 400 },
        bindings: { fontSize: 'vSize9' },
      },
    }
    doc.designSystem = sys

    const bg = node('frame', 0, 0, 400, 300)
    bg.name = 'WhiteSurface'
    bg.fills = [paint('#ffffff')]

    // Node color binding (#111111) overrides shared paint style binding (#eeeeee) -> passes contrast.
    const nodeWins = node('text', 10, 10, 200, 24)
    nodeWins.name = 'NodeOverridesStyle'
    nodeWins.text = 'Readable override'
    nodeWins.fontSize = 16
    nodeWins.styleRefs = { fills: 'sLightPaint' }
    nodeWins.bindings = { 'fills.0.color': 'vDark' }

    // Shared paint style opacity binding (0.12) makes #111111 nearly invisible over white -> P0 contrast failure.
    const faintStyleText = node('text', 10, 40, 200, 24)
    faintStyleText.name = 'FaintStyleText'
    faintStyleText.text = 'Barely visible'
    faintStyleText.fontSize = 16
    faintStyleText.styleRefs = { fills: 'sFaintPaint' }

    // #8a8a8a on #ffffff has ~3.48:1 contrast: fails AA normal (4.5:1) but passes AA large (3.0:1) when 19px bold via textStyle.bindings.
    const largeBoldText = node('text', 10, 70, 200, 28)
    largeBoldText.name = 'LargeBoldBoundText'
    largeBoldText.text = 'Large bold heading'
    largeBoldText.fontSize = 14
    largeBoldText.fills = [paint('#8a8a8a')]
    largeBoldText.styleRefs = { textStyle: 'sBoundBoldLarge' }

    // Shared text style binding fontSize=9px is caught, while sketchTextStyleOverridden bypasses it.
    const boundTinyFromStyle = node('text', 10, 110, 200, 24)
    boundTinyFromStyle.name = 'BoundTinyFromStyle'
    boundTinyFromStyle.text = 'Tiny via style binding'
    boundTinyFromStyle.fontSize = 16
    boundTinyFromStyle.fills = [paint('#111111')]
    boundTinyFromStyle.styleRefs = { textStyle: 'sTinyBoundType' }

    const sketchOverridden = node('text', 10, 150, 200, 24)
    sketchOverridden.name = 'SketchOverriddenText'
    sketchOverridden.text = 'Local override stays 16px dark'
    sketchOverridden.fontSize = 16
    sketchOverridden.fills = [paint('#111111')]
    sketchOverridden.styleRefs = { fills: 'sLightPaint', textStyle: 'sTinyBoundType' }
    sketchOverridden.sketchLayerStyleOverridden = true
    sketchOverridden.sketchTextStyleOverridden = true

    bg.children = [
      nodeWins.id,
      faintStyleText.id,
      largeBoldText.id,
      boundTinyFromStyle.id,
      sketchOverridden.id,
    ]
    doc.nodes = Object.fromEntries(
      [bg, nodeWins, faintStyleText, largeBoldText, boundTinyFromStyle, sketchOverridden].map(n => [n.id, n]),
    )
    doc.pages[0].children = [bg.id]
    validateDocument(doc)

    const report = lintDesignDocument(doc, { rules: ['wcag-contrast', 'min-font-size'] })
    const forNode = (id: string) => report.findings.filter(f => f.nodeId === id)

    expect(forNode(nodeWins.id)).toEqual([])
    expect(forNode(faintStyleText.id)).toEqual([
      expect.objectContaining({ rule: 'wcag-contrast', severity: 'P0' }),
    ])
    expect(forNode(largeBoldText.id)).toEqual([])
    expect(forNode(boundTinyFromStyle.id)).toEqual([
      expect.objectContaining({ rule: 'min-font-size', severity: 'P0' }),
    ])
    expect(forNode(sketchOverridden.id)).toEqual([])
  })
})

// ============================================================================
// #7235 — bitmap-pixel-edit.ts: commitEditedBitmapToLayer lock & eligibility
// ============================================================================
describe('#7235 commitEditedBitmapToLayer enforces lock, ancestor lock, and bitmap layer eligibility', () => {
  test('rejects commits to bitmaps inside locked parent or grandparent containers and self-locked layers', () => {
    const redPng = solidPng(255, 0, 0)
    const greenPng = solidPng(0, 255, 0)

    const doc = blank('BitmapLockGuard')
    doc.schemaVersion = 38
    const section = node('section', 0, 0, 300, 300)
    section.name = 'OuterSection'
    const parentFrame = node('frame', 20, 20, 200, 200)
    parentFrame.name = 'LockedParent'
    parentFrame.locked = true
    const bmp = node('rectangle', 10, 10, 80, 80)
    bmp.name = 'BitmapRect'
    const imgFill = paint('#ffffff', 'image')
    imgFill.image = redPng
    bmp.fills = [imgFill]

    parentFrame.children = [bmp.id]
    section.children = [parentFrame.id]
    doc.nodes = { [section.id]: section, [parentFrame.id]: parentFrame, [bmp.id]: bmp }
    doc.pages[0].children = [section.id]

    const editor = makeEditor(doc)
    editor.select([bmp.id])

    expect(canEditBitmapSelection(editor)).toBe(false)
    expect(requestBitmapEdit(editor, bmp.id, imgFill.id)).toBe(false)

    const versionBefore = editor.state.version
    expect(commitEditedBitmapToLayer(editor, { nodeId: bmp.id, paintId: imgFill.id }, greenPng)).toBe(false)
    expect(editor.state.doc.nodes[bmp.id].fills[0].image).toBe(redPng)
    expect(editor.state.version).toBe(versionBefore)

    // Unlock direct parent, lock grandparent section -> still rejected.
    editor.change('Lock grandparent', draft => {
      draft.nodes[parentFrame.id].locked = false
      draft.nodes[section.id].locked = true
    })
    expect(commitEditedBitmapToLayer(editor, { nodeId: bmp.id, paintId: imgFill.id }, greenPng)).toBe(false)
    expect(editor.state.doc.nodes[bmp.id].fills[0].image).toBe(redPng)

    // Unlock grandparent, lock bitmap layer itself -> still rejected.
    editor.change('Lock bitmap itself', draft => {
      draft.nodes[section.id].locked = false
      draft.nodes[bmp.id].locked = true
    })
    expect(commitEditedBitmapToLayer(editor, { nodeId: bmp.id, paintId: imgFill.id }, greenPng)).toBe(false)
    expect(editor.state.doc.nodes[bmp.id].fills[0].image).toBe(redPng)

    // Unlock all ancestors & layer -> commit succeeds and is undoable.
    editor.change('Unlock bitmap', draft => {
      draft.nodes[bmp.id].locked = false
    })
    expect(commitEditedBitmapToLayer(editor, { nodeId: bmp.id, paintId: imgFill.id }, greenPng)).toBe(true)
    expect(editor.state.doc.nodes[bmp.id].fills[0].image).toBe(greenPng)
    editor.undo()
    expect(editor.state.doc.nodes[bmp.id].fills[0].image).toBe(redPng)
  })

  test('rejects commits to ineligible non-bitmap targets (containers, text, component instances, instance children)', () => {
    const redPng = solidPng(255, 0, 0)
    const bluePng = solidPng(0, 0, 255)

    const doc = blank('BitmapEligibility')
    doc.schemaVersion = 38

    const imgFrame = node('frame', 0, 0, 100, 100)
    const frameFill = paint('#ffffff', 'image')
    frameFill.image = redPng
    imgFrame.fills = [frameFill]

    const imgText = node('text', 120, 0, 100, 40)
    imgText.text = 'Filled text'
    const textFill = paint('#ffffff', 'image')
    textFill.image = redPng
    imgText.fills = [textFill]

    const comp = node('frame', 0, 120, 100, 100)
    comp.component = { variants: {}, properties: {} }
    const compRootFill = paint('#ffffff', 'image')
    compRootFill.image = redPng
    comp.fills = [compRootFill]
    const compBmp = node('rectangle', 0, 0, 60, 60)
    const compFill = paint('#ffffff', 'image')
    compFill.image = redPng
    compBmp.fills = [compFill]
    comp.children = [compBmp.id]

    doc.nodes = {
      [imgFrame.id]: imgFrame,
      [imgText.id]: imgText,
      [comp.id]: comp,
      [compBmp.id]: compBmp,
    }
    doc.pages[0].children = [imgFrame.id, imgText.id, comp.id]
    const instId = Components.insertInstance(doc, comp.id, doc.pages[0].id, { x: 140, y: 120 })

    const editor = makeEditor(doc)
    const instFillId = editor.state.doc.nodes[instId].fills[0].id
    const instChildId = editor.state.doc.nodes[instId].children[0]
    const instChildFillId = editor.state.doc.nodes[instChildId].fills[0].id

    expect(commitEditedBitmapToLayer(editor, { nodeId: imgFrame.id, paintId: frameFill.id }, bluePng)).toBe(false)
    expect(commitEditedBitmapToLayer(editor, { nodeId: imgText.id, paintId: textFill.id }, bluePng)).toBe(false)
    expect(commitEditedBitmapToLayer(editor, { nodeId: instId, paintId: instFillId }, bluePng)).toBe(false)
    expect(commitEditedBitmapToLayer(editor, { nodeId: instChildId, paintId: instChildFillId }, bluePng)).toBe(false)
    expect(editor.state.doc.nodes[imgFrame.id].fills[0].image).toBe(redPng)
    expect(editor.state.doc.nodes[imgText.id].fills[0].image).toBe(redPng)
    expect(editor.state.doc.nodes[instId].fills[0].image).toBe(redPng)
    expect(editor.state.doc.nodes[instChildId].fills[0].image).toBe(redPng)
  })
})

// ============================================================================
// #7232 — code-preview-source.ts: swapPreviewElementComponent stale AST offsets
// ============================================================================
describe('#7232 swapPreviewElementComponent rewrites multiple attributes without corrupting HTML offsets', () => {
  test('preserves well-formed opening tag, all attributes, and nested children when template attributes change length', () => {
    const source: CodePreviewSource = {
      html:
        '<div id="el-1" data-node-id="btn-1" style="padding:8px" class="old">Old</div>' +
        '<div id="tpl-card-very-long-identifier" class="card-root" data-node-id="node-tpl-999" style="margin:4px" aria-label="OldCard" data-component="PrimaryCard"><span>Hi</span></div>',
      css: '',
    }

    const swapped = swapPreviewElementComponent(source, { nodeId: 'btn-1' }, 'PrimaryCard')
    const parsed = parseHtmlElements(swapped.html)

    expect(parsed.roots).toHaveLength(2)
    const [first, second] = parsed.roots
    expect(first.tag).toBe('div')
    expect(htmlAttr(first, 'id')).toBe('el-1')
    expect(htmlAttr(first, 'class')).toBe('card-root')
    expect(htmlAttr(first, 'data-node-id')).toBe('btn-1')
    expect(htmlAttr(first, 'style')).toBe('padding:8px')
    expect(htmlAttr(first, 'aria-label')).toBe('PrimaryCard')
    expect(htmlAttr(first, 'data-component')).toBe('PrimaryCard')
    expect(first.children).toHaveLength(1)
    expect(first.children[0].tag).toBe('span')
    expect(swapped.html.slice(first.children[0].contentStart, first.children[0].contentEnd)).toBe('Hi')

    // Template stays intact.
    expect(htmlAttr(second, 'id')).toBe('tpl-card-very-long-identifier')
    expect(htmlAttr(second, 'data-node-id')).toBe('node-tpl-999')
    expect(second.children).toHaveLength(1)
  })

  test('cleanly handles removing all optional attributes, inserting missing attributes, and self-closing templates', () => {
    const removeSource: CodePreviewSource = {
      html:
        '<section data-node-id="slot-1">Placeholder</section>' +
        '<article id="long-tpl-id" class="promo" data-node-id="tpl-99" style="margin:12px" aria-label="Tpl" data-component="Promo"><p>Body</p></article>',
      css: '',
    }
    const removed = swapPreviewElementComponent(removeSource, { nodeId: 'slot-1' }, 'Promo')
    const removedRoot = parseHtmlElements(removed.html).roots[0]
    expect(removedRoot.tag).toBe('article')
    expect(htmlAttr(removedRoot, 'id')).toBeUndefined()
    expect(htmlAttr(removedRoot, 'style')).toBeUndefined()
    expect(htmlAttr(removedRoot, 'class')).toBe('promo')
    expect(htmlAttr(removedRoot, 'data-node-id')).toBe('slot-1')
    expect(htmlAttr(removedRoot, 'aria-label')).toBe('Promo')
    expect(htmlAttr(removedRoot, 'data-component')).toBe('Promo')
    expect(removedRoot.children).toHaveLength(1)
    expect(removedRoot.children[0].tag).toBe('p')

    const insertSource: CodePreviewSource = {
      html:
        '<div id="keep-id" data-node-id="keep-node" style="gap:8px" aria-label="Custom">Old</div>' +
        '<input class="field" data-fx-component="TextInput" />',
      css: '',
    }
    const inserted = swapPreviewElementComponent(insertSource, { nodeId: 'keep-node' }, 'TextInput')
    const insertedRoot = parseHtmlElements(inserted.html).roots[0]
    expect(insertedRoot.tag).toBe('input')
    expect(insertedRoot.selfClosing).toBe(true)
    expect(htmlAttr(insertedRoot, 'id')).toBe('keep-id')
    expect(htmlAttr(insertedRoot, 'data-node-id')).toBe('keep-node')
    expect(htmlAttr(insertedRoot, 'style')).toBe('gap:8px')
    expect(htmlAttr(insertedRoot, 'aria-label')).toBe('Custom')
    expect(htmlAttr(insertedRoot, 'data-component')).toBe('TextInput')
    expect(htmlAttr(insertedRoot, 'class')).toBe('field')
  })
})

// ============================================================================
// #7231 — preview-design-layers.ts: parseColor blue=0, SVG fill/stroke="none",
//         Display P3 unmanaged downgrade, and variable scope filtering
// ============================================================================
describe('#7231 preview-design-layers color parsing, SVG vector paints, Display P3, and variable scopes', () => {
  test('preserves opaque rgb(r,g,0) colors while dropping true zero-alpha rgba/slash colors', () => {
    const snapshot: PreviewLayerSnapshot = {
      width: 400,
      height: 200,
      root: {
        tag: 'body',
        rect: { x: 0, y: 0, width: 400, height: 200 },
        style: { 'background-color': 'rgb(255, 255, 255)' },
        children: [
          {
            tag: 'div',
            name: 'PureRedBox',
            rect: { x: 0, y: 0, width: 40, height: 40 },
            style: { 'background-color': 'rgb(255, 0, 0)' },
            children: [],
          },
          {
            tag: 'div',
            name: 'PureBlackBox',
            rect: { x: 50, y: 0, width: 40, height: 40 },
            style: { 'background-color': 'rgb(0, 0, 0)' },
            children: [],
          },
          {
            tag: 'div',
            name: 'PureYellowBox',
            rect: { x: 100, y: 0, width: 40, height: 40 },
            style: { 'background-color': 'rgb(255, 255, 0)' },
            children: [],
          },
          {
            tag: 'div',
            name: 'OrangeBox',
            rect: { x: 150, y: 0, width: 40, height: 40 },
            style: { 'background-color': 'rgb(255, 128, 0)' },
            children: [],
          },
          {
            tag: 'div',
            name: 'TransparentRgba',
            rect: { x: 200, y: 0, width: 40, height: 40 },
            style: { 'background-color': 'rgba(255, 0, 0, 0)' },
            children: [],
          },
          {
            tag: 'div',
            name: 'TransparentSlash',
            rect: { x: 250, y: 0, width: 40, height: 40 },
            style: { 'background-color': 'rgb(255 0 0 / 0%)' },
            children: [],
          },
          {
            tag: 'div',
            name: 'SemiRedBox',
            rect: { x: 300, y: 0, width: 40, height: 40 },
            style: { 'background-color': 'rgba(255, 0, 0, 0.5)' },
            children: [],
          },
        ],
      },
    }

    const { document: doc } = previewSnapshotToDocument(snapshot)
    const byName = (name: string) => Object.values(doc.nodes).find(n => n.name === name)!

    expect(byName('PureRedBox').fills).toEqual([expect.objectContaining({ kind: 'solid', color: '#ff0000', opacity: 1 })])
    expect(byName('PureBlackBox').fills).toEqual([expect.objectContaining({ kind: 'solid', color: '#000000', opacity: 1 })])
    expect(byName('PureYellowBox').fills).toEqual([expect.objectContaining({ kind: 'solid', color: '#ffff00', opacity: 1 })])
    expect(byName('OrangeBox').fills).toEqual([expect.objectContaining({ kind: 'solid', color: '#ff8000', opacity: 1 })])
    expect(byName('TransparentRgba').fills).toEqual([])
    expect(byName('TransparentSlash').fills).toEqual([])
    expect(byName('SemiRedBox').fills).toEqual([expect.objectContaining({ kind: 'solid', color: '#ff0000', opacity: 0.5 })])
  })

  test('respects SVG fill="none", stroke="none", currentColor, and zero stroke-width without leaking CSS border-color', () => {
    const snapshot: PreviewLayerSnapshot = {
      width: 200,
      height: 100,
      root: {
        tag: 'body',
        rect: { x: 0, y: 0, width: 200, height: 100 },
        style: {},
        children: [
          {
            tag: 'svg',
            name: 'LucideArrow',
            rect: { x: 0, y: 0, width: 24, height: 24 },
            style: { color: 'rgb(17, 24, 39)', 'border-color': 'rgb(17, 24, 39)' },
            paths: [{ d: 'M5 12H19', fill: 'none', stroke: 'rgb(17, 24, 39)', strokeWidth: '2px' }],
            children: [],
          },
          {
            tag: 'svg',
            name: 'SolidBadge',
            rect: { x: 40, y: 0, width: 24, height: 24 },
            style: { color: 'rgb(17, 24, 39)', 'border-color': 'rgb(17, 24, 39)' },
            paths: [{ d: 'M0 0 H24 V24 H0 Z', fill: 'rgb(37, 99, 235)', stroke: 'none' }],
            children: [],
          },
          {
            tag: 'svg',
            name: 'CurrentColorStroke',
            rect: { x: 80, y: 0, width: 24, height: 24 },
            style: { color: 'rgb(255, 0, 0)', 'border-color': 'rgb(0, 0, 0)' },
            paths: [{ d: 'M2 12 L22 12', fill: 'none', stroke: 'currentColor', strokeWidth: '1.5px' }],
            children: [],
          },
          {
            tag: 'svg',
            name: 'ZeroStrokeIcon',
            rect: { x: 120, y: 0, width: 24, height: 24 },
            style: { color: 'rgb(0, 0, 0)', 'border-color': 'rgb(0, 0, 0)' },
            paths: [{ d: 'M0 0 H10 V10 Z', fill: 'rgb(0, 0, 0)', stroke: 'rgb(255, 0, 0)', strokeWidth: '0px' }],
            children: [],
          },
        ],
      },
    }

    const { document: doc } = previewSnapshotToDocument(snapshot)
    const byName = (name: string) => Object.values(doc.nodes).find(n => n.name === name)!

    expect(byName('LucideArrow').fills).toEqual([])
    expect(byName('LucideArrow').strokes).toEqual([
      expect.objectContaining({ width: 2, paint: expect.objectContaining({ color: '#111827', opacity: 1 }) }),
    ])

    expect(byName('SolidBadge').fills).toEqual([expect.objectContaining({ color: '#2563eb', opacity: 1 })])
    expect(byName('SolidBadge').strokes).toEqual([])

    expect(byName('CurrentColorStroke').fills).toEqual([])
    expect(byName('CurrentColorStroke').strokes).toEqual([
      expect.objectContaining({ width: 1.5, paint: expect.objectContaining({ color: '#ff0000' }) }),
    ])

    expect(byName('ZeroStrokeIcon').fills).toEqual([expect.objectContaining({ color: '#000000' })])
    expect(byName('ZeroStrokeIcon').strokes).toEqual([])
  })

  test('downgrades Display P3 colors for unmanaged documents while preserving them in managed P3 documents', () => {
    const p3Snapshot: PreviewLayerSnapshot = {
      width: 200,
      height: 120,
      background: 'color(display-p3 1 0 0)',
      root: {
        tag: 'body',
        rect: { x: 0, y: 0, width: 200, height: 120 },
        style: {
          'background-color': 'color(display-p3 1 0 0)',
          'border-width': '2px',
          'border-color': 'color(display-p3 0 1 0)',
        },
        children: [
          {
            tag: 'div',
            name: 'P3Card',
            rect: { x: 10, y: 10, width: 120, height: 60 },
            style: {
              'background-color': 'color(display-p3 1 0 0 / 0.5)',
              'box-shadow': '0px 4px 12px 0px color(display-p3 0 0 1 / 0.5)',
            },
            children: [],
          },
        ],
      },
    }

    // Unmanaged standalone document succeeds and passes Rust WASM validation.
    const converted = previewSnapshotToDocument(p3Snapshot)
    expect(() => validateDocument(converted.document)).not.toThrow()
    const unmanagedRoot = converted.document.nodes[converted.roots[0]]
    expect(unmanagedRoot.fills[0].color).toMatch(/^#[0-9a-f]{6}$/i)
    expect(unmanagedRoot.strokes[0].paint.color).toMatch(/^#[0-9a-f]{6}$/i)
    const unmanagedCard = Object.values(converted.document.nodes).find(n => n.name === 'P3Card')!
    expect(unmanagedCard.fills[0].color).toMatch(/^#[0-9a-f]{6}$/i)
    expect(unmanagedCard.fills[0].opacity).toBeCloseTo(0.5, 5)
    expect(unmanagedCard.effects[0].color).toMatch(/^#[0-9a-f]{6}$/i)

    // Unmanaged editor paste succeeds.
    const unmanagedEditor = makeEditor(blank('UnmanagedTarget'))
    const unmanagedPaste = pastePreviewDesignLayers(unmanagedEditor, p3Snapshot)
    expect(unmanagedEditor.authoredDocument.nodes[unmanagedPaste.rootId].fills[0].color).toMatch(/^#[0-9a-f]{6}$/i)

    // Managed Display P3 editor preserves wide-gamut color(display-p3 ...) verbatim.
    const managedDoc = blankForLocale('en', 'ManagedP3Target', 'display-p3')
    managedDoc.schemaVersion = 38
    managedDoc.colorManagement = withDocumentSpace(managedDoc.colorManagement, 'display-p3')
    const managedEditor = makeEditor(managedDoc)
    const managedPaste = pastePreviewDesignLayers(managedEditor, p3Snapshot)
    expect(managedEditor.authoredDocument.nodes[managedPaste.rootId].fills[0].color).toBe('color(display-p3 1 0 0)')
  })

  test('applyVariableBindings respects variable scopes across fills, strokes, layout spacing, radii, and typography', () => {
    const doc = blank('ScopedVariables')
    doc.schemaVersion = 38
    doc.designSystem = {
      collections: { c1: { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' } },
      variables: {
        vHidden: { name: '00/hidden', collection: 'c1', kind: 'color', scopes: [], values: { Light: '#2563eb' } },
        vTextOnly: { name: '01/text-blue', collection: 'c1', kind: 'color', scopes: ['TEXT_FILL'], values: { Light: '#2563eb' } },
        vFrameOnly: { name: '02/frame-blue', collection: 'c1', kind: 'color', scopes: ['FRAME_FILL'], values: { Light: '#2563eb' } },
        vStrokeOnly: { name: '03/stroke-16', collection: 'c1', kind: 'number', scopes: ['STROKE_FLOAT'], values: { Light: 16 } },
      },
      activeModes: { c1: 'Light' },
      styles: {},
      libraries: {},
    }

    const snapshot: PreviewLayerSnapshot = {
      width: 240,
      height: 120,
      root: {
        tag: 'div',
        name: 'ScopedRoot',
        rect: { x: 0, y: 0, width: 240, height: 120 },
        style: {
          display: 'flex',
          'flex-direction': 'column',
          gap: '16px',
          'row-gap': '16px',
          'column-gap': '16px',
          'border-radius': '16px',
          'background-color': '#2563eb',
          'border-width': '16px',
          'border-color': '#111827',
        },
        children: [
          {
            tag: 'span',
            name: 'ScopedText',
            rect: { x: 16, y: 16, width: 120, height: 24 },
            style: { color: '#2563eb', 'font-size': '16px' },
            ownText: 'Hello',
            children: [],
          },
        ],
      },
    }

    const editor = makeEditor(doc)
    const report = pastePreviewDesignLayers(editor, snapshot)
    const rootNode = editor.authoredDocument.nodes[report.rootId]
    const textNode = editor.authoredDocument.nodes[rootNode.children[0]]

    expect(rootNode.bindings?.['fills.0.color']).toBe('vFrameOnly')
    expect(rootNode.bindings?.['strokes.0.width']).toBe('vStrokeOnly')
    expect(rootNode.bindings?.['layout.gap']).toBeUndefined()
    expect(rootNode.bindings?.['layout.lineGap']).toBeUndefined()
    expect(rootNode.bindings?.['radii.0']).toBeUndefined()
    expect(rootNode.bindings?.['radii.1']).toBeUndefined()
    expect(rootNode.bindings?.['radii.2']).toBeUndefined()
    expect(rootNode.bindings?.['radii.3']).toBeUndefined()

    expect(textNode.bindings?.['fills.0.color']).toBe('vTextOnly')
    expect(textNode.bindings?.fontSize).toBeUndefined()
  })
})

// ============================================================================
// #7229 — sketch-stack-commands.ts: gridArrowMove trailing empty cells &
//         sparse single-row edge jump
// ============================================================================
describe('#7229 gridArrowMove moves items into trailing empty cells and handles sparse single-row edge jumps', () => {
  function make3x2GridDoc(stackingOrder?: 'first-on-top' | 'last-on-top') {
    const doc = blank('Grid3x2')
    doc.schemaVersion = 38
    const grid = node('frame', 0, 0, 480, 320)
    grid.name = 'Grid3x2'
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 3,
      gap: 16,
      lineGap: 16,
      padding: [16, 16, 16, 16],
      gridRows: [
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 1 },
      ],
      ...(stackingOrder ? { stackingOrder } : {}),
    }
    const a = node('rectangle', 0, 0, 120, 120)
    a.name = 'A'
    const b = node('rectangle', 0, 0, 120, 120)
    b.name = 'B'
    const c = node('rectangle', 0, 0, 120, 120)
    c.name = 'C'
    const d = node('rectangle', 0, 0, 120, 120)
    d.name = 'D'
    grid.children = stackingOrder === 'first-on-top'
      ? [d.id, c.id, b.id, a.id]
      : [a.id, b.id, c.id, d.id]
    doc.nodes = Object.fromEntries([grid, a, b, c, d].map(n => [n.id, n]))
    doc.pages[0].children = [grid.id]
    return { doc, grid, a, b, c, d }
  }

  test('moves last-row item right and top-row items down into empty trailing cells of a 3x2 grid', () => {
    const { doc, a, b, c, d } = make3x2GridDoc()
    const editor = makeEditor(doc)

    const posA = editor.state.doc.nodes[a.id].transform.slice(4)
    const posB = editor.state.doc.nodes[b.id].transform.slice(4)
    const posC = editor.state.doc.nodes[c.id].transform.slice(4)
    const posD = editor.state.doc.nodes[d.id].transform.slice(4)

    // D (row 2, col 1) -> ArrowRight -> row 2, col 2.
    editor.select([d.id])
    const right1 = sketchStackArrowPlan(editor, 'ArrowRight', false)!
    expect(right1.placements?.get(d.id)).toEqual({ columnStart: 2, rowStart: 2 })
    expect(editor.change('Move D right', draft => applySketchStackArrowPlan(draft, right1)).status).toBe('committed')
    expect(editor.state.doc.nodes[d.id].transform[4]).toBeCloseTo(posB[0], 4)
    expect(editor.state.doc.nodes[d.id].transform[5]).toBeCloseTo(posD[1], 4)

    // D (row 2, col 2) -> ArrowRight -> row 2, col 3.
    const right2 = sketchStackArrowPlan(editor, 'ArrowRight', false)!
    expect(right2.placements?.get(d.id)).toEqual({ columnStart: 3, rowStart: 2 })
    expect(editor.change('Move D right again', draft => applySketchStackArrowPlan(draft, right2)).status).toBe('committed')
    expect(editor.state.doc.nodes[d.id].transform[4]).toBeCloseTo(posC[0], 4)

    // D at right boundary -> no-op.
    const right3 = sketchStackArrowPlan(editor, 'ArrowRight', false)!
    expect(right3.size).toBe(0)
    expect(right3.placements?.size ?? 0).toBe(0)

    // Undo back to initial state, then edge-jump D all the way to col 3.
    editor.undo()
    editor.undo()
    expect(editor.state.doc.nodes[d.id].transform.slice(4)).toEqual(posD)

    const jumpRight = sketchStackArrowPlan(editor, 'ArrowRight', true)!
    expect(jumpRight.placements?.get(d.id)).toEqual({ columnStart: 3, rowStart: 2 })
    expect(editor.change('Jump D right', draft => applySketchStackArrowPlan(draft, jumpRight)).status).toBe('committed')
    expect(editor.state.doc.nodes[d.id].transform[4]).toBeCloseTo(posC[0], 4)
    editor.undo()

    // B (row 1, col 2) -> ArrowDown -> moves into empty (row 2, col 2) while C and D stay in place.
    editor.select([b.id])
    const downB = sketchStackArrowPlan(editor, 'ArrowDown', false)!
    expect(downB.placements?.get(b.id)).toEqual({ columnStart: 2, rowStart: 2 })
    expect(editor.change('Move B down', draft => applySketchStackArrowPlan(draft, downB)).status).toBe('committed')
    expect(editor.state.doc.nodes[b.id].transform[4]).toBeCloseTo(posB[0], 4)
    expect(editor.state.doc.nodes[b.id].transform[5]).toBeCloseTo(posD[1], 4)
    expect(editor.state.doc.nodes[a.id].transform.slice(4)).toEqual(posA)
    expect(editor.state.doc.nodes[c.id].transform.slice(4)).toEqual(posC)
    expect(editor.state.doc.nodes[d.id].transform.slice(4)).toEqual(posD)
  })

  test('supports reversed stackingOrder on non-full grids and sparse single-row edge jumps', () => {
    // Reversed stackingOrder 3x2 grid.
    const { doc: revDoc, d: revD } = make3x2GridDoc('first-on-top')
    const revEditor = makeEditor(revDoc)
    const revDXBefore = revEditor.state.doc.nodes[revD.id].transform[4]
    revEditor.select([revD.id])
    const revPlan = sketchStackArrowPlan(revEditor, 'ArrowRight', false)!
    expect(revPlan.placements?.get(revD.id)).toEqual({ columnStart: 2, rowStart: 2 })
    revEditor.change('Move reversed D right', draft => applySketchStackArrowPlan(draft, revPlan))
    expect(revEditor.state.doc.nodes[revD.id].transform[4]).toBeGreaterThan(revDXBefore)

    // 3x1 sparse single-row grid with 2 items [X1, X2].
    const sparseDoc = blank('SparseSingleRow')
    sparseDoc.schemaVersion = 38
    const sparseGrid = node('frame', 0, 0, 360, 120)
    sparseGrid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 3,
      gap: 12,
      padding: [12, 12, 12, 12],
    }
    const x1 = node('rectangle', 0, 0, 100, 80)
    x1.name = 'X1'
    const x2 = node('rectangle', 0, 0, 100, 80)
    x2.name = 'X2'
    sparseGrid.children = [x1.id, x2.id]
    sparseDoc.nodes = { [sparseGrid.id]: sparseGrid, [x1.id]: x1, [x2.id]: x2 }
    sparseDoc.pages[0].children = [sparseGrid.id]

    const sparseEditor = makeEditor(sparseDoc)
    const x1Before = sparseEditor.state.doc.nodes[x1.id].transform[4]
    const x2Before = sparseEditor.state.doc.nodes[x2.id].transform[4]

    // X2 + edge ArrowRight -> jumps into empty column 3.
    sparseEditor.select([x2.id])
    const edgeRight = sketchStackArrowPlan(sparseEditor, 'ArrowRight', true)!
    expect(edgeRight.placements?.get(x2.id)).toEqual({ columnStart: 3, rowStart: 1 })
    expect(sparseEditor.change('Jump X2 right', draft => applySketchStackArrowPlan(draft, edgeRight)).status).toBe('committed')
    expect(sparseEditor.state.doc.nodes[x2.id].transform[4]).toBeGreaterThan(x2Before)
    sparseEditor.undo()

    // X2 + edge ArrowDown on single-row grid -> no-op.
    const edgeDown = sketchStackArrowPlan(sparseEditor, 'ArrowDown', true)!
    expect(edgeDown.size).toBe(0)
    expect(edgeDown.placements?.size ?? 0).toBe(0)

    // X1 + edge ArrowRight -> leaps past X2 into empty column 3.
    sparseEditor.select([x1.id])
    const x1JumpRight = sketchStackArrowPlan(sparseEditor, 'ArrowRight', true)!
    expect(x1JumpRight.placements?.get(x1.id)).toEqual({ columnStart: 3, rowStart: 1 })
    expect(sparseEditor.change('Jump X1 right', draft => applySketchStackArrowPlan(draft, x1JumpRight)).status).toBe('committed')
    expect(sparseEditor.state.doc.nodes[x1.id].transform[4]).toBeGreaterThan(x2Before)
    expect(sparseEditor.state.doc.nodes[x2.id].transform[4]).toBeCloseTo(x1Before, 4)
  })
})
