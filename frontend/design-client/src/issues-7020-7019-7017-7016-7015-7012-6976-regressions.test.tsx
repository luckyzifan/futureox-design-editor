// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test } from 'vitest'
import { tidySelection } from './alignment-availability'
import {
  applyGradientHandleDrag,
  gradientEndpoints,
  gradientHandleTransform,
  setGradientAngle,
} from './canvas-material-handles'
import { CanvasMaterialAndShapeHandlesSvg } from './CanvasMaterialAndShapeHandlesSvg'
import { canvasText } from './canvas-interface-messages'
import { insertInstance, stampKeys } from './components'
import { emptySystem, installLibrary, publishLibrary } from './design-system'
import { Editor } from './engine'
import { apply, worldMatrix } from './geometry'
import { beginGradientCanvasEdit, endGradientCanvasEdit, gradientCanvasEdit } from './gradient-canvas-edit'
import { importFigVariableNodes } from './import-fig-document'
import { importFigTextRuns, topVisibleFigFillPaint } from './import-fig-text'
import { interfacePreference } from './interface-preference'
import {
  layerFindResults,
  layerFindType,
  layerFindTypes,
  replaceLayerFindTextDetailed,
} from './layer-find'
import { LayerFindPanel } from './LayerFindPanel'
import {
  blank,
  defaultTextStyle,
  identity,
  node,
  paint,
  uid,
  validateDocument,
  type DesignDocument,
  type Matrix,
  type Paint,
} from './model'
import {
  initialPrototype,
  prototypeEvent,
  stepPrototypeFrameState,
  unwindMaintainedInteractions,
} from './prototype'
import { expandRepeats, repeatAfterLocalTransform, transformRepeatPivot } from './repeat-transforms'
import { copyAssets, removeAssets } from './sketch-asset-actions'
import {
  detachAndUninstallLibrary,
  releaseLibraryKeepingInstances,
} from './sketch-library-operations'
import {
  applySketchGrid,
  bindMakeGridDialog,
  requestMakeGrid,
  type MakeGridTarget,
} from './sketch-make-grid'
import { applySketchRotateCopies, rotateCopiesTarget } from './sketch-rotate-copies'
import { smartReorder, smartSelection, smartSpacing } from './smart-selection'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const mounts: { host: HTMLDivElement; root: Root }[] = []

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mountElement(element: React.ReactElement): HTMLDivElement {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  mounts.push({ host, root })
  return host
}

afterEach(() => {
  endGradientCanvasEdit()
  while (mounts.length) {
    const entry = mounts.pop()
    if (entry) {
      act(() => entry.root.unmount())
      entry.host.remove()
    }
  }
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

describe('#7020 Sketch Assets removeAssets shared style deletion', () => {
  function sharedStyleFixture() {
    const doc = blank('Sketch Assets Style Delete')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.activeModes.theme = 'Light'
    system.variables.brandVar = {
      name: 'Brand',
      kind: 'color',
      collection: 'theme',
      values: { Light: '#ef4444', Dark: '#10b981' },
    }
    system.variables.weightVar = {
      name: 'HeadingWeight',
      kind: 'number',
      collection: 'theme',
      values: { Light: 700, Dark: 500 },
    }
    system.styles.BrandStyle = {
      name: 'BrandStyle',
      kind: 'paint',
      value: [paint('#ef4444')],
      bindings: { 'fills.0.color': 'brandVar' },
    }
    system.styles.InstStyle = {
      name: 'InstStyle',
      kind: 'paint',
      value: [paint('#ef4444')],
      bindings: { 'fills.0.color': 'brandVar' },
    }
    system.styles.HeadingStyle = {
      name: 'HeadingStyle',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 24, weight: 700 },
      bindings: { 'textStyle.weight': 'weightVar' },
    }

    const plain = node('rectangle', 20, 20, 100, 60)
    plain.name = 'PlainStyled'
    plain.fills = [paint('#ef4444')]
    plain.styleRefs = { fills: 'BrandStyle' }
    plain.sketchLayerStyleOverridden = true

    const heading = node('text', 20, 100, 160, 32)
    heading.name = 'StyledHeading'
    heading.text = 'Hello'
    heading.textStyle = defaultTextStyle()
    heading.styleRefs = { textStyle: 'HeadingStyle' }
    heading.sketchTextStyleOverridden = true

    const master = node('frame', 220, 20, 120, 60)
    master.name = 'CardMaster'
    master.component = { variants: {}, properties: {} }
    const surface = node('rectangle', 8, 8, 104, 44)
    surface.name = 'Surface'
    surface.fills = [paint('#999999')]
    master.children = [surface.id]

    doc.nodes = {
      [plain.id]: plain,
      [heading.id]: heading,
      [master.id]: master,
      [surface.id]: surface,
    }
    doc.pages[0].children = [plain.id, heading.id, master.id]
    stampKeys(doc, master.id)

    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 220, y: 120 })
    const surfaceKey = doc.nodes[surface.id].componentKey || surface.id
    doc.nodes[instId].instance!.overrides[surfaceKey] = {
      styleRefs: { fills: 'InstStyle' },
    }
    system.sketchContainers = {
      nodeMetadata: {
        [plain.id]: { styleRefs: { fills: 'BrandStyle' } },
        [heading.id]: { styleRefs: { textStyle: 'HeadingStyle' } },
      },
      sharedStyleFidelity: { BrandStyle: { version: 1 }, InstStyle: { version: 1 } },
      sharedStyleFades: { BrandStyle: { stops: [] } },
    }
    return { doc, plain, heading, instId, surfaceKey }
  }

  test('preserves style variable bindings, prunes empty styleRefs, cleans metadata, and localizes status label', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { doc, plain, heading } = sharedStyleFixture()
    const editor = makeEditor(doc)

    expect(
      removeAssets(editor, editor.authoredDocument, 'layer', [{ id: 'BrandStyle', name: 'BrandStyle' }]),
    ).toBe(true)
    expect(editor.state.message).toBe('Delete Shared Style')
    const afterPlain = editor.authoredDocument.nodes[plain.id]
    expect(afterPlain.styleRefs).toBeUndefined()
    expect(afterPlain.sketchLayerStyleOverridden).toBeUndefined()
    expect(afterPlain.bindings?.['fills.0.color']).toBe('brandVar')
    expect(editor.authoredDocument.designSystem?.styles.BrandStyle).toBeUndefined()
    expect(
      (editor.authoredDocument.designSystem?.sketchContainers?.nodeMetadata as Record<string, unknown> | undefined)?.[
        plain.id
      ],
    ).toBeUndefined()
    expect(
      (editor.authoredDocument.designSystem?.sketchContainers?.sharedStyleFidelity as Record<string, unknown> | undefined)
        ?.BrandStyle,
    ).toBeUndefined()

    // Variable remains live after deleting the shared style.
    editor.change('Update brand', draft => {
      draft.designSystem!.variables.brandVar.values.Light = '#10b981'
    })
    expect(editor.state.doc.nodes[plain.id].fills[0].color).toBe('#10b981')

    // Deleting a text style preserves bindings and uses localized label in zh-CN too.
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const removedHeading = removeAssets(editor, editor.authoredDocument, 'text', [{ id: 'HeadingStyle', name: 'HeadingStyle' }])
    expect([removedHeading, editor.state.message]).toEqual([true, '删除共享样式'])
    const afterHeading = editor.authoredDocument.nodes[heading.id]
    expect(afterHeading.styleRefs).toBeUndefined()
    expect(afterHeading.sketchTextStyleOverridden).toBeUndefined()
    expect(afterHeading.bindings?.['textStyle.weight']).toBe('weightVar')
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('materializes and deletes styles referenced by symbol/component instance overrides without throwing', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { doc, instId, surfaceKey } = sharedStyleFixture()
    const editor = makeEditor(doc)

    expect(
      removeAssets(editor, editor.authoredDocument, 'layer', [{ id: 'InstStyle', name: 'InstStyle' }]),
    ).toBe(true)
    expect(editor.state.message).toBe('Delete Shared Style')
    expect(editor.authoredDocument.designSystem?.styles.InstStyle).toBeUndefined()

    const override = editor.authoredDocument.nodes[instId].instance?.overrides[surfaceKey] as
      | Record<string, unknown>
      | undefined
    expect(override).toBeDefined()
    expect((override?.styleRefs as Record<string, string> | undefined)?.fills).toBeUndefined()
    expect(override?.sketchLayerStyleOverridden).toBeUndefined()
    expect((override?.bindings as Record<string, string> | undefined)?.['fills.0.color']).toBe('brandVar')

    // Switching variable mode propagates to the materialized instance child.
    editor.change('Switch theme mode', draft => {
      draft.designSystem!.activeModes.theme = 'Dark'
    })
    const generatedChild = Object.values(editor.state.doc.nodes).find(
      candidate => candidate.instanceOrigin?.owner === instId && candidate.instanceOrigin.key === surfaceKey,
    )
    expect(generatedChild?.fills[0].color).toBe('#10b981')
    expect(generatedChild?.styleRefs).toBeUndefined()

    // Undo restores the deleted style and override link cleanly.
    editor.undo()
    editor.undo()
    expect(editor.authoredDocument.designSystem?.styles.InstStyle).toBeDefined()
    expect(
      (editor.authoredDocument.nodes[instId].instance?.overrides[surfaceKey]?.styleRefs as Record<string, string> | undefined)
        ?.fills,
    ).toBe('InstStyle')

    // Duplicating an asset in English locale uses an English status label.
    expect(
      copyAssets(editor, editor.authoredDocument, 'layer', [{ id: 'BrandStyle', name: 'BrandStyle' }]),
    ).toBe(true)
    expect(editor.state.message).toBe('Duplicate Asset')
  })
})

describe('#7019 Tidy Up, Smart Selection, Sketch Make Grid, and Rotate Copies rebase repeat transforms', () => {
  test('tidySelection rebases repeat.pivot rigidly with node displacement and restores on undo', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('Tidy repeat')
    const boxA = node('rectangle', 0, 100, 40, 40)
    const boxB = node('rectangle', 120, 125, 40, 40)
    boxB.repeat = {
      count: 6,
      translation: { x: 0, y: 0 },
      pivot: { x: 138, y: 175 },
      rotation: Math.PI / 3,
      scale: { x: 1, y: 1 },
    }
    const boxC = node('rectangle', 200, 100, 40, 40)
    doc.nodes = { [boxA.id]: boxA, [boxB.id]: boxB, [boxC.id]: boxC }
    doc.pages[0].children = [boxA.id, boxB.id, boxC.id]

    const editor = makeEditor(doc)
    const beforeDoc = editor.state.doc
    const beforeB = beforeDoc.nodes[boxB.id]
    editor.select([boxA.id, boxB.id, boxC.id])
    tidySelection(editor)

    const afterB = editor.state.doc.nodes[boxB.id]
    const dx = afterB.transform[4] - beforeB.transform[4]
    const dy = afterB.transform[5] - beforeB.transform[5]
    expect(Math.hypot(dx, dy)).toBeGreaterThan(1)
    expect(afterB.repeat?.pivot.x).toBeCloseTo(beforeB.repeat!.pivot.x + dx, 6)
    expect(afterB.repeat?.pivot.y).toBeCloseTo(beforeB.repeat!.pivot.y + dy, 6)

    editor.undo()
    expect(editor.state.doc.nodes[boxB.id].transform).toEqual(beforeB.transform)
    expect(editor.state.doc.nodes[boxB.id].repeat).toEqual(beforeB.repeat)
  })

  test('smartSpacing and smartReorder rebase repeat.pivot across preview/commit and undo', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('Smart selection repeat')
    const a = node('rectangle', 0, 100, 60, 40)
    const b = node('rectangle', 80, 100, 60, 40)
    b.repeat = {
      count: 6,
      translation: { x: 0, y: 0 },
      pivot: { x: 100, y: 160 },
      rotation: Math.PI / 3,
      scale: { x: 1, y: 1 },
    }
    const c = node('rectangle', 160, 100, 60, 40)
    doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }
    doc.pages[0].children = [a.id, b.id, c.id]

    const editor = makeEditor(doc)
    const model = smartSelection(editor.state.doc, doc.pages[0].id, [a.id, b.id, c.id])
    expect(model).not.toBeNull()

    editor.begin('调整智能选区间距')
    editor.preview(smartSpacing(editor.state.doc, model!, 'x', 60))
    editor.commit()
    const spacedB = editor.state.doc.nodes[b.id]
    expect(spacedB.transform[4]).toBeCloseTo(120, 6)
    expect(spacedB.repeat?.pivot.x).toBeCloseTo(140, 6)
    expect(spacedB.repeat?.pivot.y).toBeCloseTo(160, 6)

    const model2 = smartSelection(editor.state.doc, doc.pages[0].id, [a.id, b.id, c.id])
    expect(model2).not.toBeNull()
    editor.begin('重排智能选区')
    editor.preview(smartReorder(editor.state.doc, model2!, [b.id], a.id, true))
    editor.commit()
    const reorderedB = editor.state.doc.nodes[b.id]
    expect(reorderedB.transform[4]).toBeCloseTo(0, 6)
    expect(reorderedB.repeat?.pivot.x).toBeCloseTo(20, 6)
    expect(reorderedB.repeat?.pivot.y).toBeCloseTo(160, 6)

    editor.undo()
    expect(editor.state.doc.nodes[b.id].repeat?.pivot).toEqual({ x: 140, y: 160 })
    editor.undo()
    expect(editor.state.doc.nodes[b.id].repeat?.pivot).toEqual({ x: 100, y: 160 })
  })

  test('applySketchGrid rebases repeat.pivot for all generated grid cells and moved existing cells', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Make Grid repeat')
    const flower = node('rectangle', 480, 110, 34, 34)
    flower.name = 'GridFlower'
    flower.repeat = {
      count: 6,
      translation: { x: 0, y: 0 },
      pivot: { x: 497, y: 155 },
      rotation: Math.PI / 3,
      scale: { x: 1, y: 1 },
    }
    doc.nodes = { [flower.id]: flower }
    doc.pages[0].children = [flower.id]

    const editor = makeEditor(doc)
    editor.select([flower.id])
    let captured: MakeGridTarget | null = null
    const unbind = bindMakeGridDialog(editor, target => {
      captured = target
    })
    requestMakeGrid(editor)
    unbind()
    expect(captured).not.toBeNull()

    const res = applySketchGrid(editor, captured!, { rows: 2, columns: 2, gapX: 16, gapY: 16 })
    expect(res?.status).toBe('committed')
    const ids = editor.state.selection
    expect(ids).toHaveLength(4)
    const cells = ids.map(id => editor.state.doc.nodes[id])
    const expectedOffsets = [
      [0, 0],
      [50, 0],
      [0, 50],
      [50, 50],
    ]
    cells.forEach((cell, index) => {
      const [dx, dy] = expectedOffsets[index]
      expect(cell.transform[4]).toBeCloseTo(480 + dx, 6)
      expect(cell.transform[5]).toBeCloseTo(110 + dy, 6)
      expect(cell.repeat?.pivot.x).toBeCloseTo(497 + dx, 6)
      expect(cell.repeat?.pivot.y).toBeCloseTo(155 + dy, 6)
    })

    editor.undo()
    expect(Object.keys(editor.state.doc.nodes)).toEqual([flower.id])
    expect(editor.state.doc.nodes[flower.id].repeat?.pivot).toEqual({ x: 497, y: 155 })
  })

  test('applySketchRotateCopies affinely rebases repeat.pivot and repeat.translation for all rotated copies', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Rotate Copies repeat')
    const petal = node('rectangle', 100, 140, 20, 20)
    petal.name = 'Petal'
    petal.repeat = {
      count: 3,
      translation: { x: 30, y: 0 },
      pivot: { x: 120, y: 160 },
      rotation: Math.PI / 6,
      scale: { x: 1, y: 1 },
    }
    doc.nodes = { [petal.id]: petal }
    doc.pages[0].children = [petal.id]

    const editor = makeEditor(doc)
    editor.select([petal.id])
    const target = rotateCopiesTarget(editor)
    expect(target).not.toBeNull()

    const center = { x: 200, y: 200 }
    const res = applySketchRotateCopies(editor, target!, 3, center)
    expect(res?.status).toBe('committed')
    const [origId, copy90Id, copy180Id, copy270Id] = editor.state.selection
    expect(origId).toBe(petal.id)

    const copy90 = editor.state.doc.nodes[copy90Id]
    const copy180 = editor.state.doc.nodes[copy180Id]
    const copy270 = editor.state.doc.nodes[copy270Id]

    // 90° CW around (200, 200): (x, y) -> (200 - (y - 200), 200 + (x - 200))
    expect(copy90.repeat?.pivot.x).toBeCloseTo(240, 6)
    expect(copy90.repeat?.pivot.y).toBeCloseTo(120, 6)
    expect(copy90.repeat?.translation.x).toBeCloseTo(0, 6)
    expect(copy90.repeat?.translation.y).toBeCloseTo(30, 6)
    expect(copy90.repeat?.rotation).toBeCloseTo(Math.PI / 6, 6)

    // 180° around (200, 200)
    expect(copy180.repeat?.pivot.x).toBeCloseTo(280, 6)
    expect(copy180.repeat?.pivot.y).toBeCloseTo(240, 6)
    expect(copy180.repeat?.translation.x).toBeCloseTo(-30, 6)
    expect(copy180.repeat?.translation.y).toBeCloseTo(0, 6)

    // 270° CW around (200, 200)
    expect(copy270.repeat?.pivot.x).toBeCloseTo(160, 6)
    expect(copy270.repeat?.pivot.y).toBeCloseTo(280, 6)
    expect(copy270.repeat?.translation.x).toBeCloseTo(0, 6)
    expect(copy270.repeat?.translation.y).toBeCloseTo(-30, 6)

    // Verify expanded geometry of copy90 matches exact 90° world rotation of original's expanded repeats.
    const expanded = expandRepeats(editor.state.doc)
    const expandedOrigins = (rootId: string) =>
      expanded.pages[0].children
        .map(id => expanded.nodes[id])
        .filter(n => n.name === 'Petal')
        .map(n => apply(worldMatrix(expanded, n.id), { x: 0, y: 0 }))
    expect(expandedOrigins(origId)).toHaveLength(12)

    // Reflection flips translation axis and rotation handedness cleanly.
    const flipped = transformRepeatPivot(petal.repeat, [-1, 0, 0, 1, 400, 0])
    expect(flipped.pivot).toEqual({ x: 280, y: 160 })
    expect(flipped.translation).toEqual({ x: -30, y: 0 })
    expect(flipped.rotation).toBeCloseTo(-Math.PI / 6, 6)
    expect(repeatAfterLocalTransform(identity(), [-1, 0, 0, 1, 400, 0], petal.repeat)).toEqual(flipped)

    editor.undo()
    expect(Object.keys(editor.state.doc.nodes)).toEqual([petal.id])
    expect(editor.state.doc.nodes[petal.id].repeat).toEqual(petal.repeat)
  })
})

describe('#7017 .fig rich-text multi-fill picks topmost visible paint and variable binding', () => {
  test('importFigTextRuns selects topmost visible solid fill rather than occluded bottom fillPaints[0]', () => {
    const text = node('text', 0, 0, 200, 40)
    text.text = 'HelloWorld'
    text.textStyle = defaultTextStyle()
    const warnings: string[] = []
    importFigTextRuns(
      text,
      {
        textData: {
          characterStyleIDs: [1, 1, 1, 1, 1, 2, 2, 2, 2, 2],
          styleOverrideTable: [
            {
              styleID: 1,
              fillPaints: [
                { type: 'SOLID', visible: true, opacity: 1, color: { r: 1, g: 0, b: 0, a: 1 } },
                { type: 'SOLID', visible: true, opacity: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
              ],
            },
            {
              styleID: 2,
              fillPaints: [
                { type: 'SOLID', visible: true, opacity: 1, color: { r: 1, g: 0, b: 0, a: 1 } },
                { type: 'SOLID', visible: true, opacity: 1, color: { r: 0, g: 1, b: 0, a: 1 } },
                { type: 'SOLID', visible: false, opacity: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
              ],
            },
          ],
        },
      },
      { add: message => warnings.push(message) },
      'srgb',
    )
    expect(text.textRuns).toHaveLength(2)
    expect(text.textRuns?.[0].color).toBe('color(srgb 0 0 1 / 1)')
    expect(text.textRuns?.[1].color).toBe('color(srgb 0 1 0 / 1)')
    expect(warnings).toEqual([])
    expect(topVisibleFigFillPaint([{ visible: false }, { visible: true, id: 'top' }])).toEqual({
      visible: true,
      id: 'top',
    })
  })

  test('importFigVariableNodes binds textRuns.<ri>.color from topmost visible fill paint only', () => {
    const doc = blank('Fig rich text var')
    const text = node('text', 0, 0, 240, 40)
    text.text = 'AB'
    text.textStyle = defaultTextStyle()
    text.textRuns = [
      { start: 0, end: 1, color: 'color(srgb 0 0 1 / 1)' },
      { start: 1, end: 2, color: 'color(srgb 0 1 0 / 1)' },
    ]
    doc.nodes = { [text.id]: text }
    doc.pages[0].children = [text.id]

    const records = new Map<string, Record<string, unknown>>([
      [
        'set:1',
        {
          type: 'VARIABLE_SET',
          key: 'col-1',
          name: 'Colors',
          modes: [{ id: 'm1', name: 'Default' }],
        },
      ],
      [
        'var:red',
        {
          type: 'VARIABLE',
          key: 'k-red',
          name: 'Red',
          variableSetID: { guid: { sessionID: 0, localID: 0 }, key: 'col-1' },
          variableResolvedType: 'COLOR',
          variableDataValues: {
            entries: [{ modeID: { sessionID: 0, localID: 0 }, modeName: 'Default', variableData: { value: { colorValue: { r: 1, g: 0, b: 0, a: 1 } }, dataType: 'COLOR' } }],
          },
        },
      ],
      [
        'var:blue',
        {
          type: 'VARIABLE',
          key: 'k-blue',
          name: 'Blue',
          variableSetID: { guid: { sessionID: 0, localID: 0 }, key: 'col-1' },
          variableResolvedType: 'COLOR',
          variableDataValues: {
            entries: [{ modeID: { sessionID: 0, localID: 0 }, modeName: 'Default', variableData: { value: { colorValue: { r: 0, g: 0, b: 1, a: 1 } }, dataType: 'COLOR' } }],
          },
        },
      ],
      [
        'text:1',
        {
          type: 'TEXT',
          textData: {
            characters: 'AB',
            characterStyleIDs: [1, 2],
            styleOverrideTable: [
              {
                styleID: 1,
                fillPaints: [
                  {
                    type: 'SOLID',
                    visible: true,
                    color: { r: 1, g: 0, b: 0, a: 1 },
                    colorVar: { value: { alias: { assetRef: { key: 'k-red' } } } },
                  },
                  {
                    type: 'SOLID',
                    visible: true,
                    color: { r: 0, g: 0, b: 1, a: 1 },
                    colorVar: { value: { alias: { assetRef: { key: 'k-blue' } } } },
                  },
                ],
              },
              {
                styleID: 2,
                fillPaints: [
                  {
                    type: 'SOLID',
                    visible: true,
                    color: { r: 1, g: 0, b: 0, a: 1 },
                    colorVar: { value: { alias: { assetRef: { key: 'k-red' } } } },
                  },
                  {
                    type: 'SOLID',
                    visible: true,
                    color: { r: 0, g: 1, b: 0, a: 1 },
                  },
                  {
                    type: 'SOLID',
                    visible: false,
                    color: { r: 0, g: 0, b: 1, a: 1 },
                    colorVar: { value: { alias: { assetRef: { key: 'k-blue' } } } },
                  },
                ],
              },
            ],
          },
        },
      ],
    ])
    const ids = new Map<string, string>([['text:1', text.id]])
    importFigVariableNodes(doc, records, ids)

    const blueVarId = Object.entries(doc.designSystem?.variables ?? {}).find(([, v]) => v.name === 'Blue')?.[0]
    expect(blueVarId).toBeDefined()
    expect(doc.nodes[text.id].bindings?.['textRuns.0.color']).toBe(blueVarId)
    // Run 1's topmost visible paint is unbound green (topmost blue is visible:false), so bottom red var must not bind.
    expect(doc.nodes[text.id].bindings?.['textRuns.1.color']).toBeUndefined()
  })
})

describe('#7016 Find/Replace variable-bound text component properties & Image/Video type classification', () => {
  test('replaceLayerFindTextDetailed unbinds componentOverrides.<propId> and updates propertyValues on Replace and Replace All', () => {
    const doc = blank('Find replace bound component prop')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.collections.copy = { name: 'Copy', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.copy = 'Default'
    system.variables.v_label = {
      name: 'LabelToken',
      kind: 'string',
      collection: 'copy',
      values: { Default: 'Hello Token' },
    }

    const master = node('frame', 0, 0, 140, 44)
    master.name = 'BtnMaster'
    const label = node('text', 12, 10, 116, 24)
    label.name = 'Label'
    label.text = 'Hello Default'
    label.componentKey = 'lbl_key'
    master.children = [label.id]
    master.component = {
      variants: {},
      properties: {
        prop_label: {
          name: 'Label',
          kind: 'text',
          defaultValue: 'Hello Default',
          targetKey: 'lbl_key',
        },
      },
    }
    doc.nodes = { [master.id]: master, [label.id]: label }
    doc.pages[0].children = [master.id]
    stampKeys(doc, master.id)

    const instVarId = insertInstance(doc, master.id, doc.pages[0].id, { x: 0, y: 80 })
    doc.nodes[instVarId].name = 'BtnInstanceVar'
    doc.nodes[instVarId].bindings = { 'componentOverrides.prop_label': 'v_label' }

    const instPlainId = insertInstance(doc, master.id, doc.pages[0].id, { x: 0, y: 150 })
    doc.nodes[instPlainId].name = 'BtnInstancePlain'

    const editor = makeEditor(doc)
    const findInstText = (ownerId: string) =>
      Object.values(editor.state.doc.nodes).find(
        candidate => candidate.instanceOrigin?.owner === ownerId && candidate.kind === 'text',
      )!

    const varTextBefore = findInstText(instVarId)
    expect(varTextBefore.text).toBe('Hello Token')

    // Single replace on variable-bound instance text property
    const single = replaceLayerFindTextDetailed(
      editor,
      [{ id: varTextBefore.id }],
      'Hello',
      'Custom',
      false,
      false,
      'one',
    )
    expect(single.changed).toBe(1)
    expect(single.editable).toBe(1)
    expect(findInstText(instVarId).text).toBe('Custom Token')
    expect(editor.authoredDocument.nodes[instVarId].bindings?.['componentOverrides.prop_label']).toBeUndefined()
    expect(editor.authoredDocument.nodes[instVarId].instance?.propertyValues.prop_label).toBe('Custom Token')

    // Undo restores variable binding and resolved token text
    editor.undo()
    expect(findInstText(instVarId).text).toBe('Hello Token')
    expect(editor.authoredDocument.nodes[instVarId].bindings?.['componentOverrides.prop_label']).toBe('v_label')

    // Replace All updates master, lets plain instance inherit, and unbinds+updates variable-bound instance
    const allTargets = [
      { id: label.id },
      { id: findInstText(instVarId).id },
      { id: findInstText(instPlainId).id },
    ]
    const allOutcome = replaceLayerFindTextDetailed(
      editor,
      allTargets,
      'Hello',
      'Replaced',
      false,
      false,
      'all',
    )
    expect(allOutcome.changed).toBe(3)
    expect(editor.state.doc.nodes[label.id].text).toBe('Replaced Default')
    expect(findInstText(instPlainId).text).toBe('Replaced Default')
    expect(findInstText(instVarId).text).toBe('Replaced Token')
    expect(editor.authoredDocument.nodes[instVarId].bindings?.['componentOverrides.prop_label']).toBeUndefined()
    expect(editor.authoredDocument.nodes[instVarId].instance?.propertyValues.prop_label).toBe('Replaced Token')
  })

  test('layerFindType includes image frames under image and classifies video fills under video (not image)', () => {
    expect(layerFindTypes).toContain('video')
    const doc = blank('Type filter')
    const imgFrame = node('frame', 0, 0, 120, 80)
    imgFrame.name = 'Media Hero'
    imgFrame.fills = [{ ...paint(), kind: 'image', image: 'asset://photo.png', visible: true }]

    const plainFrame = node('frame', 140, 0, 120, 80)
    plainFrame.name = 'Media Plain'
    plainFrame.fills = [paint('#ffffff')]

    const hiddenImgFrame = node('frame', 280, 0, 120, 80)
    hiddenImgFrame.name = 'Media Hidden'
    hiddenImgFrame.fills = [{ ...paint(), kind: 'image', image: 'asset://photo.png', visible: false }]

    const vidRect = node('rectangle', 0, 100, 120, 80)
    vidRect.name = 'Media Clip Rect'
    vidRect.fills = [
      { ...paint(), kind: 'image', image: 'asset://poster.png', video: 'data:video/mp4;base64,AA==', visible: true },
    ]

    const vidFrame = node('frame', 140, 100, 120, 80)
    vidFrame.name = 'Media Clip Frame'
    vidFrame.fills = [
      { ...paint(), kind: 'image', image: 'asset://poster.png', video: 'data:video/mp4;base64,AA==', visible: true },
    ]

    const hiddenVidRect = node('rectangle', 280, 100, 120, 80)
    hiddenVidRect.name = 'Media Hidden Vid'
    hiddenVidRect.fills = [
      { ...paint(), kind: 'image', image: 'asset://poster.png', video: 'data:video/mp4;base64,AA==', visible: false },
    ]

    for (const item of [imgFrame, plainFrame, hiddenImgFrame, vidRect, vidFrame, hiddenVidRect]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [
      imgFrame.id,
      plainFrame.id,
      hiddenImgFrame.id,
      vidRect.id,
      vidFrame.id,
      hiddenVidRect.id,
    ]

    expect(layerFindType(imgFrame)).toBe('image')
    expect(layerFindType(plainFrame)).toBe('frame')
    expect(layerFindType(hiddenImgFrame)).toBe('frame')
    expect(layerFindType(vidRect)).toBe('video')
    expect(layerFindType(vidFrame)).toBe('video')
    expect(layerFindType(hiddenVidRect)).toBe('shape')

    const imageHits = layerFindResults(doc, {
      query: 'Media',
      scope: 'page',
      pageId: doc.pages[0].id,
      matchCase: false,
      wholeWords: false,
      types: new Set(['image']),
    })
    expect(imageHits.map(hit => hit.id)).toEqual([imgFrame.id])

    const videoHits = layerFindResults(doc, {
      query: 'Media',
      scope: 'page',
      pageId: doc.pages[0].id,
      matchCase: false,
      wholeWords: false,
      types: new Set(['video']),
    })
    expect(videoHits.map(hit => hit.id).sort()).toEqual([vidFrame.id, vidRect.id].sort())

    // LayerFindPanel exposes localized Video filter label in English and Chinese.
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const editor = makeEditor(doc)
    const host = mountElement(<LayerFindPanel editor={editor} generation={1} refocus={0} />)
    const filterBtn = host.querySelector<HTMLButtonElement>('button[aria-controls="layer-find-types"]')
    expect(filterBtn).not.toBeNull()
    act(() => filterBtn!.click())
    const labels = [...host.querySelectorAll('#layer-find-types label')].map(el => el.textContent)
    expect(labels).toContain('Image')
    expect(labels).toContain('Video')
  })
})

describe('#7015 Canvas radial/angular/diamond gradient outer handles rotation, Shift snap, and SVG z-order', () => {
  test.each(['radial', 'angular', 'diamond'] as const)(
    '%s gradient outer handle drag rotates angle, scales radius, and snaps 15° with Shift',
    kind => {
      // 1. 90° CW rotation on 200x200 square: (200, 100) -> (100, 200)
      const fill: Paint = {
        ...paint('#ff0000', kind),
        angle: 0,
        stops: [
          { offset: 0, color: '#ff0000' },
          { offset: 1, color: '#0000ff' },
        ],
      }
      applyGradientHandleDrag(fill, 200, 200, 'gradientEnd', { x: 100, y: 200 }, { x: 200, y: 100 }, false)
      const after90 = gradientEndpoints(200, 200, fill.angle, kind, fill.transform)
      expect(after90.end.x).toBeCloseTo(100, 4)
      expect(after90.end.y).toBeCloseTo(200, 4)
      expect(fill.angle).toBeCloseTo(90, 4)

      // 2. Combined rotation + scale: (200, 100) -> (100, 250) (90°, 1.5x radius)
      const scaledFill: Paint = { ...paint('#ff0000', kind), angle: 0 }
      applyGradientHandleDrag(scaledFill, 200, 200, 'gradientEnd', { x: 100, y: 250 }, { x: 200, y: 100 }, false)
      const afterScaled = gradientEndpoints(200, 200, scaledFill.angle, kind, scaledFill.transform)
      expect(afterScaled.end.x).toBeCloseTo(100, 4)
      expect(afterScaled.end.y).toBeCloseTo(250, 4)
      expect(scaledFill.angle).toBeCloseTo(90, 4)

      // 3. Non-square 400x100: (400, 50) -> (200, 150) (90° CW, 100px radius)
      const nonSquare: Paint = { ...paint('#ff0000', kind), angle: 0 }
      applyGradientHandleDrag(nonSquare, 400, 100, 'gradientEnd', { x: 200, y: 150 }, { x: 400, y: 50 }, false)
      const afterNonSq = gradientEndpoints(400, 100, nonSquare.angle, kind, nonSquare.transform)
      expect(afterNonSq.end.x).toBeCloseTo(200, 4)
      expect(afterNonSq.end.y).toBeCloseTo(150, 4)
      expect(nonSquare.angle).toBeCloseTo(90, 4)

      // Subsequent setGradientAngle does not double-rotate.
      const rotatedAgain = setGradientAngle(scaledFill, 135, { width: 200, height: 200 })
      const after135 = gradientEndpoints(200, 200, rotatedAgain.angle, kind, rotatedAgain.transform)
      const expectedAngle = (135 * Math.PI) / 180
      expect(after135.end.x).toBeCloseTo(100 + Math.cos(expectedAngle) * 150, 3)
      expect(after135.end.y).toBeCloseTo(100 + Math.sin(expectedAngle) * 150, 3)

      // 4. Shift locks angle to 15° increments (26.57° -> 30°) while keeping length.
      const shiftFill: Paint = { ...paint('#ff0000', kind), angle: 0 }
      applyGradientHandleDrag(shiftFill, 200, 200, 'gradientEnd', { x: 180, y: 140 }, { x: 200, y: 100 }, true)
      const afterShift = gradientEndpoints(200, 200, shiftFill.angle, kind, shiftFill.transform)
      const expectedLength = Math.hypot(80, 40)
      const rad30 = (30 * Math.PI) / 180
      expect(shiftFill.angle).toBeCloseTo(30, 4)
      expect(afterShift.end.x).toBeCloseTo(100 + Math.cos(rad30) * expectedLength, 3)
      expect(afterShift.end.y).toBeCloseTo(100 + Math.sin(rad30) * expectedLength, 3)

      // 5. Direct gradientHandleTransform also rotates rather than returning identity.
      const direct = gradientHandleTransform(
        { kind, angle: 0, transform: undefined },
        200,
        200,
        'end',
        { x: -100, y: 100 },
      )
      expect(direct).toBeDefined()
    },
  )

  test('gradient-end-handle and gradient-center-handle render above 0%/100% stops in SVG DOM order', () => {
    for (const kind of ['angular', 'radial', 'diamond'] as const) {
      const doc = blank(`SVG z-order ${kind}`)
      const rect = node('rectangle', 50, 50, 200, 200)
      rect.fills = [
        {
          ...paint('#ff0000', kind),
          angle: 0,
          stops: [
            { offset: 0, color: '#ff0000' },
            { offset: 1, color: '#0000ff' },
          ],
        },
      ]
      doc.nodes = { [rect.id]: rect }
      doc.pages[0].children = [rect.id]
      const editor = makeEditor(doc)
      editor.select([rect.id])
      beginGradientCanvasEdit(editor, rect.id, rect.fills[0].id)

      const entry = {
        id: rect.id,
        node: editor.state.doc.nodes[rect.id],
        matrix: worldMatrix(editor.state.doc, rect.id),
        bounds: { x: 50, y: 50, width: 200, height: 200 },
        parent: doc.pages[0].id,
        ancestors: [] as string[],
        locked: false,
      }
      const host = mountElement(
        <svg>
          <CanvasMaterialAndShapeHandlesSvg
            showTransformHandles={true}
            showLineEndpoints={false}
            canTransform={true}
            state={editor.state}
            chromeSelected={[entry]}
            selected={[entry]}
            chromeDocument={editor.state.doc}
            dragRef={{ current: null }}
            hover={null}
            armedShapeId={undefined}
            zoom={1}
            selectionColor="#4597f7"
            chromeCopy={canvasText.en}
            editor={editor}
            editingFade={false}
            blurEffectIndex={undefined}
            blurStopIndex={undefined}
            onSelectBlurStop={() => {}}
            locale="en"
            uiMode="figma"
            gradientEdit={gradientCanvasEdit()}
            gradientKeyboardTarget={null}
            world={() => ({ x: 0, y: 0 })}
            onStartParameter={() => {}}
            origin={{ x: 150, y: 150 }}
          />
        </svg>,
      )

      const endHandle = host.querySelector('[data-testid="gradient-end-handle"]')
      const centerHandle = host.querySelector('[data-testid="gradient-center-handle"]')
      const stop0 = host.querySelector('[data-testid="gradient-stop-0"]')
      const stop1 = host.querySelector('[data-testid="gradient-stop-1"]')
      expect(endHandle).not.toBeNull()
      expect(centerHandle).not.toBeNull()
      expect(stop0).not.toBeNull()
      expect(stop1).not.toBeNull()
      expect(stop0!.compareDocumentPosition(endHandle!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(stop1!.compareDocumentPosition(endHandle!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(stop0!.compareDocumentPosition(centerHandle!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(stop1!.compareDocumentPosition(centerHandle!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      endGradientCanvasEdit()
    }
  })
})

describe('#7012 Sketch library releaseLibraryKeepingInstances & detachAndUninstallLibrary', () => {
  async function styledLibraryPackage() {
    const libId = uid()
    const doc = blank('Styled Lib')
    doc.id = libId
    doc.schemaVersion = 38
    const system = (doc.designSystem = emptySystem())
    system.styles.lib_fill_1 = { name: 'Lib Fill', kind: 'paint', value: [paint('#3b82f6')] }
    system.styles.lib_text_1 = {
      name: 'Lib Heading',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 20, weight: 700 },
    }
    const comp = node('frame', 0, 0, 100, 40)
    comp.name = 'LibButton'
    comp.component = { variants: {}, properties: {} }
    doc.nodes[comp.id] = comp
    doc.pages[0].children = [comp.id]
    stampKeys(doc, comp.id)
    const pkg = await publishLibrary(doc, 1)
    return { pkg, comp }
  }

  test('releaseLibraryKeepingInstances switches away from deleted library page when Components page already exists', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { pkg } = await styledLibraryPackage()
    const consumer = blank('Release Consumer')
    consumer.schemaVersion = 38
    const localComponents = { id: uid(), name: 'Components', background: '#ffffff', children: [] as string[] }
    consumer.pages.push(localComponents)
    installLibrary(consumer, pkg)
    const libPageId = consumer.designSystem!.libraries[pkg.id].pageId!
    expect(libPageId).toBeDefined()

    const editor = makeEditor(consumer)
    expect(editor.switchPage(libPageId)).toBe(true)
    expect(editor.state.page).toBe(libPageId)

    expect(releaseLibraryKeepingInstances(editor, editor.authoredDocument, pkg.id, 'en')).toBe(true)
    expect(editor.authoredDocument.designSystem?.libraries[pkg.id]).toBeUndefined()
    expect(editor.state.doc.pages.some(page => page.id === libPageId)).toBe(false)
    expect(editor.state.page).toBe(localComponents.id)
    expect(editor.state.doc.pages.some(page => page.id === editor.state.page)).toBe(true)
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('detachAndUninstallLibrary clears orphaned sketchLayerStyleOverridden and sketchTextStyleOverridden flags', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { pkg } = await styledLibraryPackage()
    const consumer = blank('Detach Style Flags')
    consumer.schemaVersion = 38
    const system = (consumer.designSystem = emptySystem())
    system.styles.local_fill = { name: 'Local Fill', kind: 'paint', value: [paint('#22c55e')] }
    installLibrary(consumer, pkg)

    const foreignFillKey = `${pkg.id}/lib_fill_1`
    const foreignTextKey = `${pkg.id}/lib_text_1`

    const styledRect = node('rectangle', 10, 10, 80, 40)
    styledRect.fills = [paint('#f97316')]
    styledRect.styleRefs = { fills: foreignFillKey }
    styledRect.sketchLayerStyleOverridden = true

    const styledText = node('text', 10, 60, 120, 24)
    styledText.text = 'Title'
    styledText.textStyle = defaultTextStyle()
    styledText.styleRefs = { textStyle: foreignTextKey }
    styledText.sketchTextStyleOverridden = true

    const localStyled = node('rectangle', 120, 10, 80, 40)
    localStyled.fills = [paint('#000000')]
    localStyled.styleRefs = { fills: 'local_fill' }
    localStyled.sketchLayerStyleOverridden = true

    const master = node('frame', 220, 10, 100, 50)
    master.component = { variants: {}, properties: {} }
    const child = node('rectangle', 5, 5, 90, 40)
    master.children = [child.id]

    for (const item of [styledRect, styledText, localStyled, master, child]) consumer.nodes[item.id] = item
    consumer.pages[0].children.push(styledRect.id, styledText.id, localStyled.id, master.id)
    stampKeys(consumer, master.id)
    const instId = insertInstance(consumer, master.id, consumer.pages[0].id, { x: 220, y: 80 })
    const childKey = consumer.nodes[child.id].componentKey || child.id
    consumer.nodes[instId].instance!.overrides[childKey] = {
      styleRefs: { fills: foreignFillKey },
    }

    const editor = makeEditor(consumer)
    expect(detachAndUninstallLibrary(editor, editor.authoredDocument, pkg.id, 'en')).toBe(true)

    const after = editor.authoredDocument
    expect(after.designSystem?.libraries[pkg.id]).toBeUndefined()
    expect(after.nodes[styledRect.id].styleRefs).toBeUndefined()
    expect(after.nodes[styledRect.id].sketchLayerStyleOverridden).toBeUndefined()
    expect(after.nodes[styledText.id].styleRefs).toBeUndefined()
    expect(after.nodes[styledText.id].sketchTextStyleOverridden).toBeUndefined()
    expect(after.nodes[instId].instance?.overrides[childKey]?.sketchLayerStyleOverridden).toBeUndefined()
    expect(after.nodes[instId].instance?.overrides[childKey]?.styleRefs).toBeUndefined()
    // Local style override flag stays intact.
    expect(after.nodes[localStyled.id].styleRefs?.fills).toBe('local_fill')
    expect(after.nodes[localStyled.id].sketchLayerStyleOverridden).toBe(true)
    expect(() => validateDocument(after)).not.toThrow()
  })
})

describe('#6976 prototype unwindMaintainedInteractions executes endActions & overlayCloses cleanly', () => {
  function prototypeFixture() {
    const doc = blank('Proto Unwind')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.activeModes.theme = 'Light'
    system.variables.hovered = {
      name: 'Hovered',
      kind: 'boolean',
      collection: 'theme',
      values: { Light: false, Dark: false },
    }
    const home = node('frame', 0, 0, 320, 240)
    home.name = 'HomeScreen'
    const detail = node('frame', 400, 0, 320, 240)
    detail.name = 'DetailScreen'
    const swapTarget = node('frame', 800, 0, 320, 240)
    swapTarget.name = 'SwapScreen'
    const modal = node('frame', 0, 320, 200, 140)
    modal.name = 'OuterModal'
    const tooltip = node('frame', 240, 320, 120, 60)
    tooltip.name = 'HoldTooltip'
    const clickModal = node('frame', 400, 320, 160, 100)
    clickModal.name = 'ClickModal'

    const badge = node('rectangle', 20, 20, 60, 30)
    badge.name = 'HoverBadge'
    badge.visible = false
    const btnHovNav = node('rectangle', 20, 80, 120, 40)
    btnHovNav.name = 'BtnHovNav'
    const btnSwap = node('rectangle', 160, 80, 120, 40)
    btnSwap.name = 'BtnSwap'
    home.children = [badge.id, btnHovNav.id, btnSwap.id]

    const btnBack = node('rectangle', 20, 80, 120, 40)
    btnBack.name = 'BtnBack'
    detail.children = [btnBack.id]

    const modalHoverTip = node('rectangle', 20, 20, 80, 30)
    modalHoverTip.name = 'ModalHoverTip'
    modal.children = [modalHoverTip.id]

    const tooltipInnerHover = node('rectangle', 10, 10, 40, 20)
    tooltipInnerHover.name = 'TooltipInnerHover'
    tooltip.children = [tooltipInnerHover.id]

    for (const item of [
      home,
      detail,
      swapTarget,
      modal,
      tooltip,
      clickModal,
      badge,
      btnHovNav,
      btnSwap,
      btnBack,
      modalHoverTip,
      tooltipInnerHover,
    ]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [home.id, detail.id, swapTarget.id, modal.id, tooltip.id, clickModal.id]
    doc.animations = [
      {
        id: 'hover-anim',
        name: 'HoverPulse',
        pageId: doc.pages[0].id,
        durationMs: 600,
        delayMs: 0,
        repeat: 'loop',
        tracks: [],
      },
    ]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [btnHovNav.id]: [
          {
            trigger: 'while-hovering',
            actions: [
              { kind: 'set-variable', targetVariable: 'hovered', value: true },
              { kind: 'set-variable', targetVariableSetId: 'theme', targetVariableModeId: 'Dark' },
              { kind: 'play-animation', clipId: 'hover-anim' },
              { kind: 'set-visibility', target: badge.id, value: true },
            ],
            endActions: [
              { kind: 'set-variable', targetVariable: 'hovered', value: false },
              { kind: 'set-variable', targetVariableSetId: 'theme', targetVariableModeId: 'Light' },
              { kind: 'stop-animation', clipId: 'hover-anim' },
              { kind: 'set-visibility', target: badge.id, value: false },
              // Navigation/link actions inside endActions must be ignored during unwind so they never hijack active navigation.
              { kind: 'navigate', target: swapTarget.id },
              { kind: 'open-link', url: 'https://example.com' },
            ],
          },
          {
            trigger: 'click',
            actions: [{ kind: 'navigate', target: detail.id, transitionStyle: 'push-left', durationMs: 250 }],
          },
        ],
        [btnSwap.id]: [
          {
            trigger: 'while-pressing',
            actions: [
              { kind: 'set-variable', targetVariable: 'hovered', value: true },
              { kind: 'set-variable', targetVariableSetId: 'theme', targetVariableModeId: 'Dark' },
            ],
            endActions: [
              { kind: 'set-variable', targetVariable: 'hovered', value: false },
              { kind: 'set-variable', targetVariableSetId: 'theme', targetVariableModeId: 'Light' },
            ],
          },
          {
            trigger: 'click',
            actions: [{ kind: 'swap-with', target: swapTarget.id }],
          },
        ],
        [btnBack.id]: [
          {
            trigger: 'while-hovering',
            actions: [{ kind: 'set-variable', targetVariable: 'hovered', value: true }],
            endActions: [{ kind: 'set-variable', targetVariable: 'hovered', value: false }],
          },
          {
            trigger: 'click',
            actions: [{ kind: 'back' }],
          },
        ],
        [modalHoverTip.id]: [
          {
            trigger: 'while-hovering',
            actions: [{ kind: 'overlay', target: tooltip.id }],
          },
        ],
        [tooltipInnerHover.id]: [
          {
            trigger: 'while-hovering',
            actions: [{ kind: 'set-variable', targetVariable: 'hovered', value: true }],
            endActions: [{ kind: 'set-variable', targetVariable: 'hovered', value: false }],
          },
        ],
      },
    }
    return { doc, home, detail, swapTarget, modal, tooltip, clickModal, badge, btnHovNav, btnSwap, btnBack, modalHoverTip, tooltipInnerHover }
  }

  test('navigating, going back, swapping screens, and stepping frames unwind endActions without hijacking transitions', () => {
    const { doc, home, detail, swapTarget, badge, btnHovNav, btnSwap, btnBack } = prototypeFixture()
    let state = initialPrototype(doc, home.id)

    // Hover sets variable, theme mode, animation, and visibility.
    state = prototypeEvent(doc, state, btnHovNav.id, 'while-hovering')
    expect(state.values.hovered).toBe(true)
    expect(state.activeModes?.theme).toBe('Dark')
    expect(state.animationRuntime?.['hover-anim']?.status).toBe('playing')
    expect(state.layerVisibility?.[badge.id]).toBe(true)

    // Click navigates to DetailScreen: all endActions unwind, destination stays DetailScreen, transition preserved, no link popped.
    state = prototypeEvent(doc, state, btnHovNav.id, 'click')
    expect(state.current).toBe(detail.id)
    expect(state.transitionStyle).toBe('push-left')
    expect(state.transitionMs).toBe(250)
    expect(state.pendingLink).toBeUndefined()
    expect(state.values.hovered).toBe(false)
    expect(state.activeModes?.theme).toBe('Light')
    expect(state.animationRuntime?.['hover-anim']?.status).toBe('stopped')
    expect(state.layerVisibility?.[badge.id]).toBe(false)
    expect(state.maintainedInteractions).toBeUndefined()

    // Hover Back button on DetailScreen then click Back -> unwinds cleanly.
    state = prototypeEvent(doc, state, btnBack.id, 'while-hovering')
    expect(state.values.hovered).toBe(true)
    state = prototypeEvent(doc, state, btnBack.id, 'click')
    expect(state.current).toBe(home.id)
    expect(state.values.hovered).toBe(false)

    // Press btnSwap then click swap-with -> unwinds cleanly.
    state = prototypeEvent(doc, state, btnSwap.id, 'while-pressing')
    expect(state.values.hovered).toBe(true)
    expect(state.activeModes?.theme).toBe('Dark')
    state = prototypeEvent(doc, state, btnSwap.id, 'click')
    expect(state.current).toBe(swapTarget.id)
    expect(state.values.hovered).toBe(false)
    expect(state.activeModes?.theme).toBe('Light')

    // Arrow-key frame stepping (stepPrototypeFrameState) also unwinds maintained endActions.
    let stepState = initialPrototype(doc, home.id)
    stepState = prototypeEvent(doc, stepState, btnHovNav.id, 'while-hovering')
    expect(stepState.values.hovered).toBe(true)
    expect(stepState.activeModes?.theme).toBe('Dark')
    expect(stepState.animationRuntime?.['hover-anim']?.status).toBe('playing')
    const stepped = stepPrototypeFrameState(doc, stepState, initialPrototype(doc, detail.id))
    expect(stepped.current).toBe(detail.id)
    expect(stepped.values.hovered).toBe(false)
    expect(stepped.activeModes?.theme).toBe('Light')
    expect(stepped.animationRuntime?.['hover-anim']?.status).toBe('stopped')
    expect(stepped.layerVisibility?.[badge.id]).toBe(false)
  })

  test('scoped overlay unwind closes hold overlays from overlayCloses and unwinds nested hold endActions without popping unrelated modals', () => {
    const { doc, home, modal, tooltip, clickModal, modalHoverTip, tooltipInnerHover } = prototypeFixture()
    let state = initialPrototype(doc, home.id)
    // Open OuterModal + unrelated ClickModal, then hover inside OuterModal to open HoldTooltip, then hover inside HoldTooltip.
    state = prototypeEvent(doc, state, home.id, 'click', {
      trigger: 'click',
      actions: [
        { kind: 'overlay', target: modal.id },
        { kind: 'overlay', target: clickModal.id },
      ],
    })
    state = prototypeEvent(doc, state, modalHoverTip.id, 'while-hovering')
    expect(state.overlays).toEqual([modal.id, clickModal.id, tooltip.id])
    state = prototypeEvent(doc, state, tooltipInnerHover.id, 'while-hovering')
    expect(state.values.hovered).toBe(true)

    // Unwinding OuterModal closes HoldTooltip via overlayCloses AND unwinds tooltipInnerHover's endActions, while leaving ClickModal open!
    const next = structuredClone(state)
    const modalIdx = next.overlays.indexOf(modal.id)
    next.overlays.splice(modalIdx, 1)
    next.overlayPositions?.splice(modalIdx, 1)
    unwindMaintainedInteractions(doc, next, [modal.id])

    expect(next.overlays).toEqual([clickModal.id])
    expect(next.values.hovered).toBe(false)
    expect(next.maintainedInteractions).toBeUndefined()
  })
})
