// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import {
  blank,
  defaultLayout,
  defaultSizing,
  node,
  stroke,
  validateDocument,
  type DesignDocument,
  type DesignNode,
  type Matrix,
} from './model'
import { worldMatrix } from './geometry'
import { selectionGesturePatches } from './selection-transform'
import { cornerHandlePoint } from './canvas-material-handles'
import { rectangleCornerDragPatches } from './node-binding-unbind'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { applyOpacityDigit, dispatchEditorShortcut } from './editor-shortcuts'
import { nudgeSelectionDimensions } from './canvas-workflow-shortcuts'
import { interfacePreference } from './interface-preference'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { shortcutPreference } from './shortcut-preference'
import { insertInstance, stampKeys } from './components'
import type { Drag } from './canvas-types'

const editors: Editor[] = []
let root: Root | undefined

function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function makeNumberVarDoc(
  name: string,
  variables: Record<string, number>,
): DesignDocument {
  const doc = blank(name)
  doc.schemaVersion = 42
  const vars: NonNullable<DesignDocument['designSystem']>['variables'] = {}
  for (const [id, value] of Object.entries(variables)) {
    vars[id] = {
      name: id,
      collection: 'col-1',
      kind: 'number',
      values: { Default: value },
    }
  }
  doc.designSystem = {
    collections: { 'col-1': { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' } },
    activeModes: { 'col-1': 'Default' },
    variables: vars,
    styles: {},
    libraries: {},
  }
  return doc
}

beforeEach(() => {
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  resetFigmaDevMode()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver
  }
})

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  editors.splice(0).forEach(ed => ed.dispose())
  document.body.innerHTML = ''
  resetFigmaDevMode()
  interfacePreference.reset()
})

describe('#6752 K-scale fill/relative children, group-in-layout refit, multi-frame parent shift, and Graphic 90°/270° resize', () => {
  test('K-scale detaches Auto Layout Fill child to fixed so outer box and inner metrics both scale 2x cleanly', () => {
    const doc = blank('k-scale fill child')
    doc.schemaVersion = 42
    const parent = node('frame', 0, 0, 300, 120)
    parent.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10], gap: 0 }
    parent.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    const child = node('frame', 10, 10, 280, 100)
    child.radii = [8, 8, 8, 8]
    child.strokes = [{ ...stroke('#111111', 2), width: 2 }]
    child.sizing = { ...defaultSizing(), width: 'fill', height: 'fill' }
    const label = node('text', 8, 8, 80, 20)
    label.text = 'Hello'
    label.fontSize = 14
    child.children = [label.id]
    parent.children = [child.id]
    doc.nodes = { [parent.id]: parent, [child.id]: child, [label.id]: label }
    doc.pages[0].children = [parent.id]

    const editor = trackEditor(doc)
    editor.select([child.id])
    const before = editor.state.doc

    expect(editor.scaleSelection(2, 4)).toBe(true)
    const scaledChild = editor.state.doc.nodes[child.id]
    const scaledLabel = editor.state.doc.nodes[label.id]
    expect(scaledChild.width).toBeCloseTo(560, 6)
    expect(scaledChild.height).toBeCloseTo(200, 6)
    expect(scaledChild.sizing?.width).toBe('fixed')
    expect(scaledChild.sizing?.height).toBe('fixed')
    expect(scaledChild.radii).toEqual([16, 16, 16, 16])
    expect(scaledChild.strokes[0].width).toBeCloseTo(4, 6)
    expect(scaledLabel.fontSize).toBeCloseTo(28, 6)
    expect(scaledLabel.width).toBeCloseTo(160, 6)
    expect(validateDocument(JSON.parse(JSON.stringify(editor.state.doc)))).toEqual(editor.state.doc)

    editor.undo()
    expect(editor.state.doc.nodes[child.id].width).toBeCloseTo(before.nodes[child.id].width, 6)
    expect(editor.state.doc.nodes[child.id].sizing?.width).toBe('fill')
    expect(editor.state.doc.nodes[child.id].sizing?.height).toBe('fill')
  })

  test('K-scale detaches Sketch Stack Relative child to fixed instead of 1:2 distortion', () => {
    const doc = blank('k-scale stack relative child')
    doc.schemaVersion = 42
    const stack = node('frame', 0, 0, 200, 80)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', padding: [0, 0, 0, 0], gap: 0 }
    stack.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    const rel = node('rectangle', 0, 0, 100, 50)
    rel.radii = [4, 4, 4, 4]
    rel.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.5, height: 'fixed' }
    const sib = node('rectangle', 100, 0, 100, 50)
    sib.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    stack.children = [rel.id, sib.id]
    doc.nodes = { [stack.id]: stack, [rel.id]: rel, [sib.id]: sib }
    doc.pages[0].children = [stack.id]

    const editor = trackEditor(doc)
    editor.select([rel.id])

    expect(editor.scaleSelection(2, 4)).toBe(true)
    const after = editor.state.doc.nodes[rel.id]
    expect(after.width).toBeCloseTo(200, 6)
    expect(after.height).toBeCloseTo(100, 6)
    expect(after.radii).toEqual([8, 8, 8, 8])
    expect(after.sizing?.width).toBe('fixed')
    expect(after.sizing?.widthRatio).toBeUndefined()
    expect(validateDocument(JSON.parse(JSON.stringify(editor.state.doc)))).toEqual(editor.state.doc)

    editor.undo()
    expect(editor.state.doc.nodes[rel.id].sizing?.width).toBe('relative')
    expect(editor.state.doc.nodes[rel.id].sizing?.widthRatio).toBeCloseTo(0.5, 6)
  })

  test('K-scale detaches Auto Layout align=stretch cross axis on selected child', () => {
    const doc = blank('k-scale stretch child')
    doc.schemaVersion = 42
    const parent = node('frame', 0, 0, 300, 100)
    parent.layout = { ...defaultLayout(), mode: 'horizontal', align: 'stretch', padding: [0, 0, 0, 0], gap: 0 }
    const child = node('rectangle', 0, 0, 80, 100)
    parent.children = [child.id]
    doc.nodes = { [parent.id]: parent, [child.id]: child }
    doc.pages[0].children = [parent.id]

    const editor = trackEditor(doc)
    editor.select([child.id])
    expect(editor.scaleSelection(2, 4)).toBe(true)
    const after = editor.state.doc.nodes[child.id]
    expect(after.width).toBeCloseTo(160, 6)
    expect(after.height).toBeCloseTo(200, 6)
    expect(after.sizing?.alignSelf).toBe('start')
  })

  test('widening a child inside a Group inside a Hug Auto Layout refits Group width, expands Hug parent, and prevents sibling collision', () => {
    const doc = blank('group-in-al refit')
    doc.schemaVersion = 42
    const al = node('frame', 0, 0, 170, 60)
    al.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [10, 10, 10, 10] }
    al.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    const grp = node('group', 10, 10, 80, 40)
    const a = node('rectangle', 0, 0, 40, 40)
    const b = node('rectangle', 40, 0, 40, 40)
    grp.children = [a.id, b.id]
    const sib = node('rectangle', 100, 10, 60, 40)
    al.children = [grp.id, sib.id]
    doc.nodes = { [al.id]: al, [grp.id]: grp, [a.id]: a, [b.id]: b, [sib.id]: sib }
    doc.pages[0].children = [al.id]

    const editor = trackEditor(doc)
    // Widen b by +100px (40 -> 140), so group visual span grows 80 -> 180.
    editor.update([b.id], { width: 140 }, '拉宽编组子层')
    const grpAfter = editor.state.doc.nodes[grp.id]
    const sibAfter = editor.state.doc.nodes[sib.id]
    const alAfter = editor.state.doc.nodes[al.id]
    expect(grpAfter.width).toBeCloseTo(180, 6)
    expect(alAfter.width).toBeCloseTo(270, 6)
    expect(sibAfter.transform[4]).toBeCloseTo(200, 6)
    const bRightInAl = grpAfter.transform[4] + editor.state.doc.nodes[b.id].transform[4] + editor.state.doc.nodes[b.id].width
    expect(sibAfter.transform[4]).toBeGreaterThanOrEqual(bRightInAl + 10 - 1e-6)
  })

  test('multi-frame resize dx=+40 -> +80 -> 0 with justify:end Auto Layout ancestor never teleports absBadge +80px', () => {
    const doc = blank('justify-end multi-frame drag')
    doc.schemaVersion = 42
    const outer = node('frame', 0, 0, 400, 120)
    outer.layout = { ...defaultLayout(), mode: 'horizontal', justify: 'end', padding: [0, 0, 0, 0], gap: 0 }
    outer.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    const inner = node('frame', 300, 0, 100, 80)
    inner.layout = { ...defaultLayout(), mode: 'horizontal', padding: [0, 0, 0, 0], gap: 0 }
    inner.sizing = { ...defaultSizing(), width: 'hug', height: 'fixed' }
    const flowA = node('rectangle', 0, 0, 100, 80)
    const absBadge = node('rectangle', 50, 10, 20, 20)
    absBadge.sizing = { ...defaultSizing(), absolute: true }
    inner.children = [flowA.id, absBadge.id]
    outer.children = [inner.id]
    doc.nodes = { [outer.id]: outer, [inner.id]: inner, [flowA.id]: flowA, [absBadge.id]: absBadge }
    doc.pages[0].children = [outer.id]

    const editor = trackEditor(doc)
    const sourceDoc = editor.state.doc
    const sourceParents = editor.parentMap(sourceDoc)
    const ids = [flowA.id, absBadge.id]
    const initialAbsWorldX = worldMatrix(sourceDoc, absBadge.id, sourceParents)[4]
    expect(initialAbsWorldX).toBeCloseTo(350, 6)

    const drag: Parameters<typeof selectionGesturePatches>[0] = {
      kind: 'resize',
      ids,
      handle: 5, // right edge handle
      matrices: Object.fromEntries(ids.map(id => [id, worldMatrix(sourceDoc, id, sourceParents)])),
      parentMatrices: Object.fromEntries(ids.map(id => [id, worldMatrix(sourceDoc, sourceParents.get(id) ?? '', sourceParents)])),
      sourceDocument: sourceDoc,
      sourceParents,
    }
    const scaleFromLeftAnchor = (dx: number): Matrix => {
      const factor = (100 + dx) / 100
      return [factor, 0, 0, 1, 300 * (1 - factor), 0]
    }

    editor.begin('缩放图层')
    for (const dx of [40, 80, 0]) {
      const patches = selectionGesturePatches(
        drag,
        scaleFromLeftAnchor(dx),
        editor.state.doc,
        editor.parentMap(),
        { ctrlKey: false, shiftKey: false },
      )
      editor.preview(patches)
    }
    const worldAtZero = worldMatrix(editor.state.doc, absBadge.id, editor.parentMap())[4]
    expect(worldAtZero).toBeCloseTo(350, 6)
    editor.commit()
    expect(worldMatrix(editor.state.doc, absBadge.id, editor.parentMap())[4]).toBeCloseTo(350, 6)
  })

  test('Sketch Graphic non-uniform resize keeps 90°/270° rotated child visual width/height axes aligned', () => {
    for (const transform of [
      [0, 1, -1, 0, 80, 40] as Matrix,
      [0, -1, 1, 0, 20, 60] as Matrix,
    ]) {
      const doc = blank('graphic 90deg resize')
      doc.schemaVersion = 42
      const graphic = node('frame', 0, 0, 100, 100)
      graphic.graphic = true
      const child = node('rectangle', 0, 0, 20, 60)
      child.transform = [...transform]
      child.constraints = { horizontal: 'start', vertical: 'start', referenceWidth: 100, referenceHeight: 100 }
      graphic.children = [child.id]
      doc.nodes = { [graphic.id]: graphic, [child.id]: child }
      doc.pages[0].children = [graphic.id]

      const editor = trackEditor(doc)
      editor.update([graphic.id], { width: 200 }, '水平拉宽 Graphic')
      const after = editor.state.doc.nodes[child.id]
      // Local width lies along parent Y (sy=1) -> visual height stays 20.
      // Local height lies along parent X (sx=2) -> visual width doubles to 120.
      expect(after.width).toBeCloseTo(20, 6)
      expect(after.height).toBeCloseTo(120, 6)
    }
  })
})

describe('#6755 direct canvas handle variable unbinding, near-singular layout handle safety, and cornerHandlePoint clamp', () => {
  test('dragging rectangle corner radius handle unbinds cornerRadius and radii.* variables without snapback', () => {
    const doc = makeNumberVarDoc('corner-var-unbind', { vRadius: 8, vOther: 12 })
    const rect = node('rectangle', 0, 0, 120, 120)
    rect.radii = [8, 8, 8, 8]
    rect.bindings = { cornerRadius: 'vRadius', 'radii.0': 'vRadius', 'radii.1': 'vOther' }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = trackEditor(doc)
    const sourceDoc = editor.state.doc
    const drag = {
      kind: 'parameter',
      parameter: 'rectangleCorner',
      handle: 0,
      node: sourceDoc.nodes[rect.id],
      ids: [rect.id],
      start: { x: 8, y: 8 },
      matrices: { [rect.id]: sourceDoc.nodes[rect.id].transform },
      sourceDocument: sourceDoc,
    } as unknown as Drag

    // Alt-drag single corner 0 from 8 -> 24: unbinds cornerRadius and radii.0, preserves radii.1.
    editor.begin('调整圆角')
    const singlePatches = rectangleCornerDragPatches(
      drag,
      { x: 16, y: 16 },
      'figma',
      { altKey: true, metaKey: false, ctrlKey: false },
      editor,
    )
    editor.preview(singlePatches)
    editor.commit()
    expect(editor.state.doc.nodes[rect.id].radii[0]).toBeCloseTo(24, 6)
    expect(editor.state.doc.nodes[rect.id].bindings?.cornerRadius).toBeUndefined()
    expect(editor.state.doc.nodes[rect.id].bindings?.['radii.0']).toBeUndefined()
    expect(editor.state.doc.nodes[rect.id].bindings?.['radii.1']).toBe('vOther')

    editor.undo()
    expect(editor.state.doc.nodes[rect.id].radii).toEqual([8, 12, 8, 8])
    expect(editor.state.doc.nodes[rect.id].bindings?.cornerRadius).toBe('vRadius')

    // Uniform drag (no Alt) unbinds cornerRadius AND all radii.* so commit does not snap back.
    const freshDoc = editor.state.doc
    const uniformDrag = { ...drag, node: freshDoc.nodes[rect.id], sourceDocument: freshDoc } as Drag
    editor.begin('调整圆角')
    editor.preview(
      rectangleCornerDragPatches(
        uniformDrag,
        { x: 16, y: 16 },
        'figma',
        { altKey: false, metaKey: false, ctrlKey: false },
        editor,
      ),
    )
    editor.commit()
    expect(editor.state.doc.nodes[rect.id].radii).toEqual([24, 24, 24, 24])
    expect(editor.state.doc.nodes[rect.id].bindings).toBeUndefined()
  })

  test('dragging left/top resize handles unbinds width/height variables without 50px teleport', () => {
    const doc = makeNumberVarDoc('resize-var-unbind', { vWidth: 100, vHeight: 80 })
    const rect = node('rectangle', 100, 100, 100, 80)
    rect.bindings = { width: 'vWidth', height: 'vHeight' }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = trackEditor(doc)
    const sourceDoc = editor.state.doc
    const sourceParents = editor.parentMap(sourceDoc)

    // Left edge drag: x 100 -> 50, width 100 -> 150 (right edge fixed at 200).
    const leftDrag: Parameters<typeof selectionGesturePatches>[0] = {
      kind: 'resize',
      ids: [rect.id],
      handle: 7, // left edge handle
      matrices: { [rect.id]: worldMatrix(sourceDoc, rect.id, sourceParents) },
      parentMatrices: { [rect.id]: [1, 0, 0, 1, 0, 0] },
      sourceDocument: sourceDoc,
      sourceParents,
    }
    const leftTransform: Matrix = [1.5, 0, 0, 1, 200 * (1 - 1.5), 0]
    editor.begin('缩放图层')
    editor.preview(selectionGesturePatches(leftDrag, leftTransform, sourceDoc, sourceParents, { ctrlKey: false, shiftKey: false }))
    editor.commit()

    const afterLeft = editor.state.doc.nodes[rect.id]
    expect(afterLeft.transform[4]).toBeCloseTo(50, 6)
    expect(afterLeft.width).toBeCloseTo(150, 6)
    expect(afterLeft.height).toBeCloseTo(80, 6)
    expect(afterLeft.bindings?.width).toBeUndefined()
    expect(afterLeft.bindings?.height).toBe('vHeight')

    // Undo restores x=100, width=100, and bindings.width='vWidth'.
    editor.undo()
    expect(editor.state.doc.nodes[rect.id].transform[4]).toBeCloseTo(100, 6)
    expect(editor.state.doc.nodes[rect.id].width).toBeCloseTo(100, 6)
    expect(editor.state.doc.nodes[rect.id].bindings?.width).toBe('vWidth')

    // Top edge drag: y 100 -> 60, height 80 -> 120 (bottom edge fixed at 180).
    const topDoc = editor.state.doc
    const topParents = editor.parentMap(topDoc)
    const topDrag: Parameters<typeof selectionGesturePatches>[0] = {
      kind: 'resize',
      ids: [rect.id],
      handle: 4, // top edge handle
      matrices: { [rect.id]: worldMatrix(topDoc, rect.id, topParents) },
      parentMatrices: { [rect.id]: [1, 0, 0, 1, 0, 0] },
      sourceDocument: topDoc,
      sourceParents: topParents,
    }
    const topTransform: Matrix = [1, 0, 0, 1.5, 0, 180 * (1 - 1.5)]
    editor.begin('缩放图层')
    editor.preview(selectionGesturePatches(topDrag, topTransform, topDoc, topParents, { ctrlKey: false, shiftKey: false }))
    editor.commit()
    const afterTop = editor.state.doc.nodes[rect.id]
    expect(afterTop.transform[5]).toBeCloseTo(60, 6)
    expect(afterTop.height).toBeCloseTo(120, 6)
    expect(afterTop.bindings?.height).toBeUndefined()
    expect(afterTop.bindings?.width).toBe('vWidth')
  })

  test('CanvasLayoutHandles drag unbinds layout.gap and commits 40 without snapping back to 16', () => {
    const doc = makeNumberVarDoc('gap-var-unbind', { vGap: 16, vPad: 10 })
    const frame = node('frame', 0, 0, 220, 80)
    frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 16, padding: [10, 10, 10, 10] }
    frame.bindings = { 'layout.gap': 'vGap', 'layout.padding.3': 'vPad' }
    const c1 = node('rectangle', 10, 10, 50, 40)
    const c2 = node('rectangle', 76, 10, 50, 40)
    frame.children = [c1.id, c2.id]
    doc.nodes = { [frame.id]: frame, [c1.id]: c1, [c2.id]: c2 }
    doc.pages[0].children = [frame.id]

    const editor = trackEditor(doc)
    editor.select([frame.id])

    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => {
      root?.render(
        <CanvasLayoutHandles
          editor={editor}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 600, height: 400 }}
          visible
          uiMode="figma"
        />,
      )
    })

    const container = host.querySelector<HTMLElement>('.canvas-layout-handles')
    const gapHandle = host.querySelector<SVGGElement>('[data-testid="layout-handle-x-0"]')
    expect(container).not.toBeNull()
    expect(gapHandle).not.toBeNull()
    if (!container || !gapHandle) return

    Object.defineProperty(container, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 600, height: 400, right: 600, bottom: 400, x: 0, y: 0, toJSON() {} }),
    })
    gapHandle.setPointerCapture = () => {}

    act(() => {
      gapHandle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 68, clientY: 30 }))
    })
    act(() => {
      container.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, cancelable: true, button: 0, clientX: 92, clientY: 30 }))
    })
    act(() => {
      container.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true, button: 0, clientX: 92, clientY: 30 }))
    })

    expect(editor.interactionActive).toBe(false)
    expect(editor.state.doc.nodes[frame.id].layout?.gap).toBe(40)
    expect(editor.state.doc.nodes[frame.id].bindings?.['layout.gap']).toBeUndefined()
    expect(editor.state.doc.nodes[frame.id].bindings?.['layout.padding.3']).toBe('vPad')

    act(() => {
      editor.undo()
    })
    expect(editor.state.doc.nodes[frame.id].layout?.gap).toBe(16)
    expect(editor.state.doc.nodes[frame.id].bindings?.['layout.gap']).toBe('vGap')
  })

  test('CanvasLayoutHandles does not deadlock interactionActive on valid near-singular composite matrices', () => {
    const doc = blank('near-singular layout handles')
    doc.schemaVersion = 42
    const outer = node('frame', 0, 0, 200, 120)
    outer.transform = [1e-7, 0, 0, 1, 0, 0]
    const inner = node('frame', 0, 0, 200, 120)
    inner.transform = [1e-7, 0, 0, 1, 0, 0]
    inner.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [10, 10, 10, 10] }
    const c1 = node('rectangle', 10, 10, 40, 40)
    const c2 = node('rectangle', 62, 10, 40, 40)
    inner.children = [c1.id, c2.id]
    outer.children = [inner.id]
    doc.nodes = { [outer.id]: outer, [inner.id]: inner, [c1.id]: c1, [c2.id]: c2 }
    doc.pages[0].children = [outer.id]

    const editor = trackEditor(doc)
    editor.select([inner.id])

    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => {
      root?.render(
        <CanvasLayoutHandles
          editor={editor}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 600, height: 400 }}
          visible
          uiMode="figma"
        />,
      )
    })

    const gapHandle = host.querySelector<SVGGElement>('[data-testid="layout-handle-x-0"]')
    expect(gapHandle).not.toBeNull()
    if (!gapHandle) return
    gapHandle.setPointerCapture = () => {}

    expect(() => {
      act(() => {
        gapHandle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 50, clientY: 50 }))
      })
    }).not.toThrow()
    expect(editor.interactionActive).toBe(false)

    // Same near-singular safety check for grid track divider handles (startGridDivider).
    act(() => {
      editor.update([inner.id], {
        layout: { ...defaultLayout(), mode: 'grid', columns: 2, gap: 10, padding: [0, 0, 0, 0] },
      }, '切为网格布局')
    })
    act(() => {
      root?.render(
        <CanvasLayoutHandles
          editor={editor}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 600, height: 400 }}
          visible
          uiMode="figma"
        />,
      )
    })
    const divider = host.querySelector<SVGGElement>('[data-testid="grid-col-divider-0"]')
    expect(divider).not.toBeNull()
    if (divider) {
      divider.setPointerCapture = () => {}
      expect(() => {
        act(() => {
          divider.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 50, clientY: 50 }))
        })
      }).not.toThrow()
    }
    expect(editor.interactionActive).toBe(false)
  })

  test('cornerHandlePoint clamps inset within min(w, h)/2 so handles never invert across center', () => {
    // 16x16 at zoom=1 -> minInset=14 (14/sqrt(2) ≈ 9.90 > 8).
    const small0 = cornerHandlePoint(16, 16, [0, 0, 0, 0], 0, 14)
    const small1 = cornerHandlePoint(16, 16, [0, 0, 0, 0], 1, 14)
    const small2 = cornerHandlePoint(16, 16, [0, 0, 0, 0], 2, 14)
    const small3 = cornerHandlePoint(16, 16, [0, 0, 0, 0], 3, 14)
    expect(small0.x).toBeLessThanOrEqual(8)
    expect(small0.y).toBeLessThanOrEqual(8)
    expect(small1.x).toBeGreaterThanOrEqual(8)
    expect(small1.y).toBeLessThanOrEqual(8)
    expect(small2.x).toBeGreaterThanOrEqual(8)
    expect(small2.y).toBeGreaterThanOrEqual(8)
    expect(small3.x).toBeLessThanOrEqual(8)
    expect(small3.y).toBeGreaterThanOrEqual(8)

    // 100x100 at zoom=0.05 -> minInset=280.
    const zoomed0 = cornerHandlePoint(100, 100, [0, 0, 0, 0], 0, 14 / 0.05)
    const zoomed2 = cornerHandlePoint(100, 100, [0, 0, 0, 0], 2, 14 / 0.05)
    expect(zoomed0).toEqual({ x: 50, y: 50 })
    expect(zoomed2).toEqual({ x: 50, y: 50 })
  })
})

describe('#6743 0–9 opacity & Cmd+Arrow dimension variable unbinding + Figma Dev Mode read-only guard', () => {
  test('number keys 0-9 and 00 unbind bindings.opacity (including component instances) and restore on undo', () => {
    const doc = makeNumberVarDoc('opacity-var-shortcut', { vOpacity: 1 })
    const box = node('rectangle', 0, 0, 100, 100)
    box.opacity = 1
    box.bindings = { opacity: 'vOpacity' }
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const editor = trackEditor(doc)
    editor.select([box.id])

    expect(applyOpacityDigit(editor, 5)).toBe(true)
    expect(editor.state.doc.nodes[box.id].opacity).toBeCloseTo(0.5, 6)
    expect(editor.state.doc.nodes[box.id].bindings?.opacity).toBeUndefined()

    editor.undo()
    expect(editor.state.doc.nodes[box.id].opacity).toBeCloseTo(1, 6)
    expect(editor.state.doc.nodes[box.id].bindings?.opacity).toBe('vOpacity')

    // Typing `0` then `0` (`00` -> 0%) unbinds opacity and collapses into one undo step.
    expect(applyOpacityDigit(editor, 0)).toBe(true)
    expect(applyOpacityDigit(editor, 0)).toBe(true)
    expect(editor.state.doc.nodes[box.id].opacity).toBeCloseTo(0, 6)
    expect(editor.state.doc.nodes[box.id].bindings?.opacity).toBeUndefined()
    editor.undo()
    expect(editor.state.doc.nodes[box.id].opacity).toBeCloseTo(1, 6)
    expect(editor.state.doc.nodes[box.id].bindings?.opacity).toBe('vOpacity')

    // Component instance inheriting bindings.opacity from master component.
    const instDoc = makeNumberVarDoc('instance-opacity-var', { vOpacity: 1 })
    const master = node('frame', 0, 0, 80, 40)
    master.opacity = 1
    master.bindings = { opacity: 'vOpacity' }
    master.component = { variants: {}, properties: {} }
    instDoc.nodes[master.id] = master
    instDoc.pages[0].children = [master.id]
    stampKeys(instDoc, master.id)
    const instId = insertInstance(instDoc, master.id, instDoc.pages[0].id, { x: 120, y: 0 })
    const instEditor = trackEditor(instDoc)
    instEditor.select([instId])
    expect(applyOpacityDigit(instEditor, 5)).toBe(true)
    expect(instEditor.state.doc.nodes[instId].opacity).toBeCloseTo(0.5, 6)
    expect(instEditor.state.doc.nodes[instId].bindings?.opacity).toBeUndefined()
    instEditor.undo()
    expect(instEditor.state.doc.nodes[instId].opacity).toBeCloseTo(1, 6)
    expect(instEditor.state.doc.nodes[instId].bindings?.opacity).toBe('vOpacity')
  })

  test('Cmd+Arrow and Shift+Cmd+Arrow dimension nudges unbind width/height variables and restore on undo', () => {
    const doc = makeNumberVarDoc('dimension-var-shortcut', { vW: 120, vH: 80 })
    const box = node('rectangle', 0, 0, 120, 80)
    box.bindings = { width: 'vW', height: 'vH' }
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const editor = trackEditor(doc)
    editor.select([box.id])

    nudgeSelectionDimensions(editor, 'resize-width-increase')
    expect(editor.state.doc.nodes[box.id].width).toBeCloseTo(121, 6)
    expect(editor.state.doc.nodes[box.id].bindings?.width).toBeUndefined()
    expect(editor.state.doc.nodes[box.id].bindings?.height).toBe('vH')

    nudgeSelectionDimensions(editor, 'resize-height-increase-large')
    expect(editor.state.doc.nodes[box.id].height).toBeCloseTo(90, 6)
    expect(editor.state.doc.nodes[box.id].bindings?.height).toBeUndefined()

    editor.undo()
    expect(editor.state.doc.nodes[box.id].height).toBeCloseTo(80, 6)
    expect(editor.state.doc.nodes[box.id].bindings?.height).toBe('vH')
    editor.undo()
    expect(editor.state.doc.nodes[box.id].width).toBeCloseTo(120, 6)
    expect(editor.state.doc.nodes[box.id].bindings?.width).toBe('vW')

    // Constrained proportions unbinds both axes on a single width nudge.
    editor.update([box.id], { constrainProportions: true }, '锁定比例')
    nudgeSelectionDimensions(editor, 'resize-width-increase-large')
    expect(editor.state.doc.nodes[box.id].width).toBeCloseTo(130, 6)
    expect(editor.state.doc.nodes[box.id].height).toBeGreaterThan(80)
    expect(editor.state.doc.nodes[box.id].bindings?.width).toBeUndefined()
    expect(editor.state.doc.nodes[box.id].bindings?.height).toBeUndefined()
  })

  test('Figma Dev Mode read-only intercepts 0-9 opacity and Cmd+Arrow without rejected write transaction or toast', async () => {
    const doc = blank('dev-mode-opacity-guard')
    const box = node('rectangle', 0, 0, 100, 100)
    box.opacity = 1
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const editor = trackEditor(doc)
    editor.select([box.id])
    const beforeVersion = editor.state.version
    const beforeMessage = editor.state.message

    setFigmaDevMode(true)
    editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')

    let prevented = false
    const handled = await dispatchEditorShortcut(
      editor,
      {
        key: '5',
        code: 'Digit5',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        repeat: false,
        isComposing: false,
        defaultPrevented: false,
        target: null,
        preventDefault() { prevented = true },
      },
      { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' },
    )

    expect(handled).toBe(false)
    expect(prevented).toBe(false)
    expect(editor.state.version).toBe(beforeVersion)
    expect(editor.state.doc.nodes[box.id].opacity).toBe(1)
    expect(editor.state.message).toBe(beforeMessage)

    nudgeSelectionDimensions(editor, 'resize-width-increase')
    expect(editor.state.version).toBe(beforeVersion)
    expect(editor.state.doc.nodes[box.id].width).toBe(100)
    expect(editor.state.message).toBe(beforeMessage)

    // Exiting Dev Mode must not pair a subsequent digit with a stale pre-Dev-Mode digit.
    setFigmaDevMode(false)
    editor.setMutationRestriction(undefined, 'figma-dev')
    expect(applyOpacityDigit(editor, 5)).toBe(true)
    expect(editor.state.doc.nodes[box.id].opacity).toBeCloseTo(0.5, 6)
  })
})
