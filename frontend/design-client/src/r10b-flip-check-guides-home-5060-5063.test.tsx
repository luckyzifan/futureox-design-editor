// @vitest-environment jsdom
// Regression suite for #5060 (Figma flip matrix, nested sections & numeric
// expressions), #5061 (Check Designs sentinels & non-blocking grouped panel),
// #5062 (Layout Guides multi-select / opacity / center margin & Ruler Guides),
// and #5063 (LocalHome menu stacking, virtual scroll, trash filter, star badge
// & multi-file drop).
// Scope: jsdom / Vitest unit & mounted UI contracts with real Editor + WASM
// layout; does not substitute for real-GPU Electron window acceptance.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { FlipControls } from './AlignmentControls'
import { CanvasGuides } from './CanvasGuides'
import { CheckDesignsPanel } from './CheckDesignsPanel'
import { applyDesignCheckFixes, checkDesigns } from './design-ai/check-designs'
import { emptySystem } from './design-system'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { apply, bounds, boxPoints, scene, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { LocalHome } from './LocalHome'
import { openDroppedHomeFiles } from './local-home-meta'
import type { HomeEntry, HomeSource } from './local-home-source'
import { blank, defaultLayout, defaultLayoutGrid, defaultSizing, node, paint, uid, type DesignDocument, type Matrix } from './model'
import { isMultiFrameSelection, multiFrameLocalTransform } from './multi-edit'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { propertyExpression } from './numeric-expression'
import { PendingEditContext } from './pending-edit-context'
import { hasPendingEdits } from './pending-edits'
import { resizeNodeDimension } from './selection-properties'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const roots: Array<{ root: Root; host: HTMLElement }> = []

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {}
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {}
})

afterEach(async () => {
  for (const { root, host } of roots.splice(0)) {
    await act(async () => root.unmount())
    host.remove()
  }
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function makeEditor(doc = blank('R10B Test')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => { root.render(element) })
  roots.push({ root, host })
  return { host, root }
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function firePointer(el: Element, type: string, x: number, y: number, extra: MouseEventInit = {}) {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...extra })
  Object.defineProperty(ev, 'pointerId', { value: 1 })
  el.dispatchEvent(ev)
}

const det = (m: Matrix) => m[0] * m[3] - m[1] * m[2]

function worldBox(doc: DesignDocument, id: string) {
  const item = doc.nodes[id]
  return bounds(boxPoints({ x: 0, y: 0, width: item.width, height: item.height }).map(p => apply(worldMatrix(doc, id), p)))
}

// ============================================================================
// Issue #5060 — Flip Matrix, Nested Sections & Numeric Expressions
// ============================================================================

test('#5060.1 Figma Shift+H / Shift+V on a frame keeps frame transform positive, mirrors children, preserves rightward resize, Align Left, and unpressed upright text', async () => {
  const doc = blank('FlipFrame')
  const frame = node('frame', 100, 100, 300, 200)
  frame.name = 'FlipFrame'
  const rect = node('rectangle', 20, 30, 80, 40)
  rect.name = 'ChildRect'
  const text = node('text', 20, 100, 60, 20)
  text.name = 'ChildText'
  text.text = 'Hello'
  const inner = node('frame', 10, 10, 100, 80)
  inner.name = 'InnerFrame'
  const sub = node('rectangle', 5, 5, 20, 20)
  sub.name = 'SubRect'
  inner.children = [sub.id]
  frame.children = [rect.id, text.id, inner.id]
  for (const item of [frame, rect, text, inner, sub]) doc.nodes[item.id] = item
  doc.pages[0].children = [frame.id]

  const editor = makeEditor(doc)
  const before = editor.state.doc
  editor.select([frame.id])

  await dispatchEditorCommand(editor, 'flip-horizontal')

  // 1. Frame and nested frame keep positive identity orientation (no mirrored title).
  const afterFrame = editor.state.doc.nodes[frame.id]
  expect(afterFrame.transform).toEqual([1, 0, 0, 1, 100, 100])
  expect(det(afterFrame.transform)).toBeGreaterThan(0)
  const afterInner = editor.state.doc.nodes[inner.id]
  expect(afterInner.transform).toEqual([1, 0, 0, 1, 190, 10])
  expect(det(afterInner.transform)).toBeGreaterThan(0)

  // 2. Child shapes & nested child shapes mirror cleanly inside frame bounds.
  const rectBox = worldBox(editor.state.doc, rect.id)
  expect(rectBox.x).toBeCloseTo(300, 6)
  expect(rectBox.y).toBeCloseTo(130, 6)
  expect(rectBox.width).toBeCloseTo(80, 6)
  const subBox = worldBox(editor.state.doc, sub.id)
  expect(subBox.x).toBeCloseTo(365, 6)
  expect(subBox.y).toBeCloseTo(115, 6)

  // 3. Upright text moves to mirrored position with positive local matrix (flip button not pressed).
  const afterText = editor.state.doc.nodes[text.id]
  expect(afterText.transform).toEqual([1, 0, 0, 1, 220, 100])
  const textBox = worldBox(editor.state.doc, text.id)
  expect(textBox.x).toBeCloseTo(320, 6)
  expect(textBox.y).toBeCloseTo(200, 6)
  editor.select([text.id])
  const { host: flipHost } = await mount(
    <PendingEditContext.Provider value={editor}>
      <FlipControls editor={editor} />
    </PendingEditContext.Provider>,
  )
  const flipHBtn = flipHost.querySelector<HTMLButtonElement>('button[aria-label="水平翻转"]')
  const flipVBtn = flipHost.querySelector<HTMLButtonElement>('button[aria-label="垂直翻转"]')
  expect(flipHBtn?.getAttribute('aria-pressed')).toBe('false')
  expect(flipVBtn?.getAttribute('aria-pressed')).toBe('false')

  // 4. Resizing frame width 300 -> 400 expands rightward (worldLeft stays 100, worldRight becomes 500).
  editor.change('resize frame width', draft => {
    resizeNodeDimension(draft.nodes[frame.id], 'width', 400, draft)
  })
  const resizedBox = worldBox(editor.state.doc, frame.id)
  expect(resizedBox.x).toBeCloseTo(100, 6)
  expect(resizedBox.x + resizedBox.width).toBeCloseTo(500, 6)
  editor.undo()

  // 5. Align Left on child rect aligns to visual left edge (worldLeft === 100, not 400).
  editor.select([rect.id])
  editor.align('x', 'start')
  const alignedRectBox = worldBox(editor.state.doc, rect.id)
  expect(alignedRectBox.x).toBeCloseTo(100, 6)
  editor.undo()

  // 6. Second Shift+H is involutive; undo restores initial doc.
  editor.select([frame.id])
  await dispatchEditorCommand(editor, 'flip-horizontal')
  expect(worldBox(editor.state.doc, rect.id).x).toBeCloseTo(120, 6)
  expect(editor.state.doc.nodes[text.id].transform).toEqual([1, 0, 0, 1, 20, 100])
  editor.undo()
  editor.undo()
  expect(editor.state.doc).toEqual(before)

  // 7. Shift+V keeps frame positive and mirrors children vertically.
  await dispatchEditorCommand(editor, 'flip-vertical')
  expect(editor.state.doc.nodes[frame.id].transform).toEqual([1, 0, 0, 1, 100, 100])
  expect(worldBox(editor.state.doc, rect.id).y).toBeCloseTo(230, 6)
  expect(editor.state.doc.nodes[text.id].transform).toEqual([1, 0, 0, 1, 20, 80])

  // 8. Standalone shapes keep reflection semantics in both layouts; since
  // #5830 a Sketch frame flip also keeps the container upright like Figma.
  const shapeDoc = blank('ShapeAndSketchFlip')
  const solo = node('rectangle', 50, 50, 100, 60)
  const sketchFrame = node('frame', 200, 50, 100, 60)
  shapeDoc.nodes[solo.id] = solo
  shapeDoc.nodes[sketchFrame.id] = sketchFrame
  shapeDoc.pages[0].children = [solo.id, sketchFrame.id]
  const shapeEditor = makeEditor(shapeDoc)
  shapeEditor.select([solo.id])
  await dispatchEditorCommand(shapeEditor, 'flip-horizontal')
  expect(det(shapeEditor.state.doc.nodes[solo.id].transform)).toBeLessThan(0)
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  shapeEditor.select([sketchFrame.id])
  await dispatchEditorCommand(shapeEditor, 'flip-horizontal')
  expect(det(shapeEditor.state.doc.nodes[sketchFrame.id].transform)).toBeGreaterThan(0)
})

test('#5060.2 multi-selected nested sections across parent sections cannot be flipped or rotated', async () => {
  const doc = blank('NestedSections')
  const sec1 = node('section', 0, 0, 300, 300)
  sec1.name = 'Section1'
  const sec2 = node('section', 360, 0, 300, 300)
  sec2.name = 'Section2'
  const subA = node('section', 30, 30, 150, 100)
  subA.name = 'SubSectionA'
  const subB = node('section', 30, 30, 150, 100)
  subB.name = 'SubSectionB'
  sec1.children = [subA.id]
  sec2.children = [subB.id]
  for (const item of [sec1, sec2, subA, subB]) doc.nodes[item.id] = item
  doc.pages[0].children = [sec1.id, sec2.id]

  expect(isMultiFrameSelection(doc, [subA.id, subB.id])).toBe(true)

  const editor = makeEditor(doc)
  editor.select([subA.id, subB.id])
  const before = editor.state.doc

  for (const cmd of ['flip-horizontal', 'flip-vertical', 'rotate-180', 'rotate-90-left', 'rotate-90-right'] as const) {
    await dispatchEditorCommand(editor, cmd)
    expect(editor.state.doc).toBe(before)
  }
  expect(multiFrameLocalTransform(editor, [subA.id, subB.id], 'flip-horizontal')).toBe(false)
  expect(multiFrameLocalTransform(editor, [subA.id, subB.id], 'rotate-90-right')).toBe(false)
  expect(editor.canUndo).toBe(false)

  const { host } = await mount(
    <PendingEditContext.Provider value={editor}>
      <FlipControls editor={editor} />
    </PendingEditContext.Provider>,
  )
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="水平翻转"]')?.disabled).toBe(true)
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="垂直翻转"]')?.disabled).toBe(true)
})

test('#5060.3 MixedNumberField clears dirty draft after ArrowUp/ArrowDown relative expression so Enter/blur does not double-apply', async () => {
  const doc = blank('MixedExpr')
  const r1 = node('rectangle', 0, 0, 100, 40)
  const r2 = node('rectangle', 140, 0, 200, 40)
  doc.nodes[r1.id] = r1
  doc.nodes[r2.id] = r2
  doc.pages[0].children = [r1.id, r2.id]
  const editor = makeEditor(doc)
  editor.select([r1.id, r2.id])

  function Host() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    const nodes = [state.doc.nodes[r1.id], state.doc.nodes[r2.id]]
    return (
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionInspector editor={editor} nodes={nodes} />
      </PendingEditContext.Provider>
    )
  }
  const { host } = await mount(<Host />)
  const widthInput = () => host.querySelector<HTMLInputElement>('input[aria-label="W"]')
  const input = widthInput()
  expect(input).not.toBeNull()
  if (!input) return

  await act(async () => {
    input.focus()
    setInputValue(input, '*2')
  })
  expect(hasPendingEdits(editor)).toBe(true)

  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
  })
  expect(editor.state.doc.nodes[r1.id].width).toBeCloseTo(201, 6)
  expect(editor.state.doc.nodes[r2.id].width).toBeCloseTo(401, 6)
  expect(input.value).toBe('')
  expect(hasPendingEdits(editor)).toBe(false)

  // Pressing Enter or blurring must NOT apply *2 a second time (402 / 802).
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    input.dispatchEvent(new FocusEvent('blur', { bubbles: true }))
  })
  expect(editor.state.doc.nodes[r1.id].width).toBeCloseTo(201, 6)
  expect(editor.state.doc.nodes[r2.id].width).toBeCloseTo(401, 6)

  // Subsequent ArrowUp steps by +1 without re-multiplying.
  await act(async () => {
    input.focus()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
  })
  expect(editor.state.doc.nodes[r1.id].width).toBeCloseTo(202, 6)
  expect(editor.state.doc.nodes[r2.id].width).toBeCloseTo(402, 6)
})

test('#5060.4 / #6915 numericExpression treats RHS % as ratio and LHS % as base percentage', () => {
  expect(propertyExpression('50% * 2', 200, 'length')).toBe(200)
  expect(propertyExpression('200 * 50%', 100, 'length')).toBe(100)
  expect(propertyExpression('-50% * 2', 100, 'length')).toBe(-100)
  expect(propertyExpression('200 * 50% + 10%', 100, 'length')).toBe(110)
  expect(propertyExpression('50%', 100, 'length')).toBe(50)
  expect(propertyExpression('100% / 4', 200, 'length')).toBe(50)
  expect(propertyExpression('200 / 50%', 100, 'length')).toBe(400)
})

// ============================================================================
// Issue #5061 — Check Designs
// ============================================================================

test('#5061.1 Check Designs ignores defaultSizing() internal sentinels (0.01 / 1e7) and never crushes auto-layout frames on Apply All', () => {
  const doc = blank('CheckSentinels')
  doc.schemaVersion = 4
  const card = node('frame', 0, 0, 232, 152)
  card.name = 'CardBody'
  card.layout = { ...defaultLayout(), mode: 'horizontal', padding: [16, 16, 16, 16] }
  card.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  const child = node('rectangle', 16, 16, 200, 120)
  card.children = [child.id]

  const authored = node('frame', 300, 0, 180, 100)
  authored.name = 'AuthoredLimits'
  authored.sizing = { ...defaultSizing(), minWidth: 48, maxWidth: 320 }

  for (const item of [card, child, authored]) doc.nodes[item.id] = item
  doc.pages[0].children = [card.id, authored.id]

  const system = (doc.designSystem = emptySystem())
  system.collections.spacing = { name: 'Spacing', modes: ['default'], defaultMode: 'default' }
  system.variables.md = {
    name: 'spacing/md',
    collection: 'spacing',
    kind: 'number',
    values: { default: 16 },
  }
  system.variables.container = {
    name: 'size/container',
    collection: 'spacing',
    kind: 'number',
    values: { default: 320 },
  }

  const report = checkDesigns(doc, { pageId: doc.pages[0].id, nodeIds: [], libraries: new Set(), contrast: null })
  expect(report.status).toBe('ok')
  if (report.status !== 'ok') return

  const cardSizingFields = report.rows.dimensions
    .filter(row => row.nodeIds.includes(card.id) && row.field.startsWith('sizing.'))
    .map(row => row.field)
  expect(cardSizingFields).toEqual([])

  // Explicitly authored minWidth/maxWidth are still reported, while untouched minHeight/maxHeight sentinels are omitted.
  const authoredSizingFields = report.rows.dimensions
    .filter(row => row.nodeIds.includes(authored.id) && row.field.startsWith('sizing.'))
    .map(row => row.field)
    .sort()
  expect(authoredSizingFields).toEqual(['sizing.maxWidth', 'sizing.minWidth'])

  // Applying all dimension rows on CardBody does not bind maxWidth/maxHeight or crush it to 16x16.
  const cardReport = checkDesigns(doc, { pageId: doc.pages[0].id, nodeIds: [card.id], libraries: new Set(), contrast: null })
  expect(cardReport.status).toBe('ok')
  if (cardReport.status !== 'ok') return
  const fixes = cardReport.rows.dimensions
    .filter(row => row.editable && row.choices.length > 0 && row.field !== 'width' && row.field !== 'height')
    .map(row => ({ row, choice: row.choices[0] }))
  const editor = makeEditor(doc)
  editor.change('Apply check fixes', draft => applyDesignCheckFixes(draft, fixes))
  const afterCard = editor.state.doc.nodes[card.id]
  expect(afterCard.bindings?.['sizing.maxWidth']).toBeUndefined()
  expect(afterCard.bindings?.['sizing.maxHeight']).toBeUndefined()
  expect(afterCard.width).toBeGreaterThanOrEqual(200)
  expect(afterCard.height).toBeGreaterThanOrEqual(120)
})

test('#5061.2 CheckDesignsPanel stays non-blocking and clicking a grouped row selects all matching layers', async () => {
  const doc = blank('CheckGrouped')
  doc.schemaVersion = 4
  const chips = [0, 1, 2].map(i => {
    const r = node('rectangle', i * 100, 40, 60, 40)
    r.name = `Chip${i + 1}`
    r.fills = [paint('#d9d9d9')]
    doc.nodes[r.id] = r
    return r
  })
  doc.pages[0].children = chips.map(c => c.id)
  const system = (doc.designSystem = emptySystem())
  system.collections.colors = { name: 'Colors', modes: ['light'], defaultMode: 'light' }
  system.variables.neutral = {
    name: 'Neutral',
    collection: 'colors',
    kind: 'color',
    scopes: ['SHAPE_FILL'],
    values: { light: '#d8d8d8' },
  }

  const canvas = document.createElement('div')
  canvas.dataset.testid = 'canvas'
  Object.defineProperty(canvas, 'clientWidth', { value: 1200, configurable: true })
  Object.defineProperty(canvas, 'clientHeight', { value: 800, configurable: true })
  document.body.append(canvas)

  const editor = makeEditor(doc)
  await mount(
    <CheckDesignsPanel
      editor={editor}
      scope={{ pageId: doc.pages[0].id, nodeIds: [], session: editor.sessionGeneration, opener: null }}
      close={() => {}}
      onVisual={() => {}}
    />,
  )

  // Non-blocking: sibling canvas is never marked inert and dialog is non-modal.
  expect(canvas.hasAttribute('inert')).toBe(false)
  const panel = document.body.querySelector<HTMLElement>('.check-designs-panel')
  expect(panel?.getAttribute('aria-modal')).toBe('false')

  // Clicking grouped row ("Chip1 +2") selects ALL 3 matching layers and recenters on their union.
  const targetBtn = panel?.querySelector<HTMLButtonElement>('.check-designs-target')
  expect(targetBtn?.textContent).toContain('Chip1 +2')
  await act(async () => { targetBtn?.click() })
  expect(editor.state.selection).toEqual(chips.map(c => c.id))
  // Union X is [0..260], centerX = 130 -> view.x = 1200/2 - 130 = 470.
  expect(editor.state.view.x).toBeCloseTo(470, 5)
})

// ============================================================================
// Issue #5062 — Layout Grids & Ruler Guides
// ============================================================================

test('#5062.1 MultiSelectionInspector renders Layout Guides for multi-selected frames and removes orphaned style trigger from Layout header', async () => {
  const doc = blank('MultiGridFrames')
  const f1 = node('frame', 0, 0, 320, 200)
  f1.name = 'GridFrame1'
  const f2 = node('frame', 400, 0, 320, 200)
  f2.name = 'GridFrame2'
  doc.nodes[f1.id] = f1
  doc.nodes[f2.id] = f2
  doc.pages[0].children = [f1.id, f2.id]
  const editor = makeEditor(doc)
  editor.select([f1.id, f2.id])

  function Host() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    const nodes = [state.doc.nodes[f1.id], state.doc.nodes[f2.id]]
    return (
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionInspector editor={editor} nodes={nodes} />
      </PendingEditContext.Provider>
    )
  }
  const { host } = await mount(<Host />)

  const layoutSection = host.querySelector('[data-property-section="layout"]')
  expect(layoutSection?.querySelector('[data-testid="shared-style-trigger-layoutGrids"]')).toBeNull()

  const guideSection = host.querySelector('.layout-guide-section')
  expect(guideSection).not.toBeNull()
  expect(guideSection?.querySelector('h3')?.textContent).toContain('布局辅助线')
  expect(guideSection?.querySelector('[data-testid="shared-style-trigger-layoutGrids"]')).not.toBeNull()

  // Adding a layout guide applies to BOTH selected frames and exposes the shared grid editor.
  const addBtn = guideSection?.querySelector<HTMLButtonElement>('button[aria-label="添加布局辅助线"]')
  await act(async () => { addBtn?.click() })
  expect(editor.state.doc.nodes[f1.id].layoutGrid ?? editor.state.doc.nodes[f1.id].layoutGrids?.[0]).toBeTruthy()
  expect(editor.state.doc.nodes[f2.id].layoutGrid ?? editor.state.doc.nodes[f2.id].layoutGrids?.[0]).toBeTruthy()

  const rowTrigger = guideSection?.querySelector<HTMLButtonElement>('.layout-guide-trigger')
  expect(rowTrigger).not.toBeNull()
  // #8191: Adding a layout guide auto-opens the left settings popover immediately.
  expect(guideSection?.querySelector('[data-testid="layout-grid-editor"]')).not.toBeNull()
  await act(async () => { rowTrigger?.click() })
  expect(guideSection?.querySelector('[data-testid="layout-grid-editor"]')).toBeNull()
  await act(async () => { rowTrigger?.click() })
  expect(guideSection?.querySelector('[data-testid="layout-grid-editor"]')).not.toBeNull()
})

test('#5062.2 & #5062.3 LayoutGuidePanel passes grid.opacity to color picker without double-alpha and hides margin for center alignment', async () => {
  const doc = blank('GridColorOpacityAndMargin')
  const frame = node('frame', 0, 0, 400, 300)
  frame.layoutGrids = [{ ...defaultLayoutGrid(), axis: 'column', count: 12, gutter: 20, margin: 16, color: '#ff0000', opacity: 0.1 }]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)
  editor.select([frame.id])

  function Host() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    return (
      <PendingEditContext.Provider value={editor}>
        <LayoutGuidePanel editor={editor} frame={state.doc.nodes[frame.id]} ids={[frame.id]} />
      </PendingEditContext.Provider>
    )
  }
  const { host } = await mount(<Host />)

  // Margin is visible for stretch alignment.
  expect(host.querySelector('input[aria-label="边距"]')).not.toBeNull()

  // Open grid color picker and verify initial opacity is 10% (not 100%).
  const swatch = host.querySelector<HTMLButtonElement>('.color-swatch-trigger')
  expect(swatch).not.toBeNull()
  await act(async () => { swatch?.click() })
  const opacityInput = document.body.querySelector<HTMLInputElement>('.property-color-popover input[aria-label*="不透明度"]')
  expect(opacityInput).not.toBeNull()
  expect(opacityInput?.value).toBe('10')

  // Change picker opacity to 50 and commit -> updates grid.opacity to 0.5 while keeping grid.color opaque #ff0000.
  await act(async () => {
    if (opacityInput) {
      setInputValue(opacityInput, '50')
      opacityInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    }
  })
  const updatedGrid = editor.state.doc.nodes[frame.id].layoutGrids?.[0] ?? editor.state.doc.nodes[frame.id].layoutGrid
  expect(updatedGrid?.color).toBe('#ff0000')
  expect(updatedGrid?.opacity).toBeCloseTo(0.5, 6)

  // Switch grid alignment to center -> margin input hides.
  await act(async () => {
    editor.change('center alignment', draft => {
      const target = draft.nodes[frame.id]
      const list = target.layoutGrids ?? (target.layoutGrid ? [target.layoutGrid] : [])
      target.layoutGrids = [{ ...list[0], alignment: 'center', sectionSize: 32 }]
      delete target.layoutGrid
    })
  })
  expect(host.querySelector('input[aria-label="边距"]')).toBeNull()
})

test('#5062.4 CanvasGuides detaches dragged frame guide to page guide, deletes only on matching ruler axis, and clears node selection on guide select', async () => {
  const doc = blank('CanvasGuidesFixes')
  doc.schemaVersion = 11
  const frame = node('frame', 100, 100, 200, 200)
  frame.name = 'GuideFrame'
  const guideId = uid()
  frame.guides = [{ id: guideId, axis: 'y', position: 80 }]
  const box = node('rectangle', 40, 40, 50, 50)
  box.name = 'GuideBox'
  frame.children = [box.id]
  doc.nodes[frame.id] = frame
  doc.nodes[box.id] = box
  doc.pages[0].children = [frame.id]

  const editor = makeEditor(doc)
  editor.set({ rulers: true, tool: 'select' })
  editor.select([box.id])

  const view = { x: 0, y: 0, zoom: 1 }
  const size = { width: 800, height: 600 }
  function Host() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    return <CanvasGuides editor={editor} entries={scene(state.doc, state.page)} view={view} size={size} intercept={() => false} />
  }
  const { host } = await mount(<Host />)
  const layer = host.querySelector('.canvas-guide-layer')
  expect(layer).not.toBeNull()
  if (!layer) return
  vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {},
  })

  // 1. Clicking an existing frame guide clears canvas node selection so ArrowRight never nudges GuideBox.
  const hitLine = () => host.querySelectorAll<SVGLineElement>('[data-testid="ruler-guide"] line')[1]
  await act(async () => {
    firePointer(hitLine(), 'pointerdown', 200, 180)
    firePointer(layer, 'pointerup', 200, 180)
  })
  expect(editor.state.selection).toEqual([])
  await act(async () => {
    for (let i = 0; i < 5; i++) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    }
  })
  expect(editor.state.doc.nodes[box.id].transform[4]).toBe(40)

  // 2. Dragging existing horizontal frame guide outside its owner frame converts it to a page guide (no -70 floating frame guide).
  await act(async () => {
    firePointer(hitLine(), 'pointerdown', 200, 180)
    firePointer(layer, 'pointermove', 200, 40)
    firePointer(layer, 'pointerup', 200, 40)
  })
  expect(editor.state.doc.nodes[frame.id].guides ?? []).toHaveLength(0)
  expect(editor.state.doc.pages[0].guides).toEqual([{ id: guideId, axis: 'y', position: 40 }])

  // 3. Dragging horizontal guide across the LEFT vertical ruler (x <= 22, y = 140) MUST NOT delete it.
  await act(async () => {
    firePointer(hitLine(), 'pointerdown', 200, 40)
    firePointer(layer, 'pointermove', 10, 140)
    firePointer(layer, 'pointerup', 10, 140)
  })
  expect(editor.state.doc.pages[0].guides).toEqual([{ id: guideId, axis: 'y', position: 140 }])

  // 4. Dragging horizontal guide onto the TOP horizontal ruler (y <= 22) DOES delete it.
  await act(async () => {
    firePointer(hitLine(), 'pointerdown', 200, 140)
    firePointer(layer, 'pointermove', 200, 10)
    firePointer(layer, 'pointerup', 200, 10)
  })
  expect(editor.state.doc.pages[0].guides ?? []).toHaveLength(0)

  // 5. Vertical guide: crossing TOP horizontal ruler keeps it; dragging onto LEFT vertical ruler deletes it.
  const vId = uid()
  await act(async () => {
    editor.change('add vertical page guide', draft => {
      draft.pages[0].guides = [{ id: vId, axis: 'x', position: 150 }]
    })
  })
  await act(async () => {
    firePointer(hitLine(), 'pointerdown', 150, 200)
    firePointer(layer, 'pointermove', 220, 10)
    firePointer(layer, 'pointerup', 220, 10)
  })
  expect(editor.state.doc.pages[0].guides).toEqual([{ id: vId, axis: 'x', position: 220 }])
  await act(async () => {
    firePointer(hitLine(), 'pointerdown', 220, 200)
    firePointer(layer, 'pointermove', 10, 200)
    firePointer(layer, 'pointerup', 10, 200)
  })
  expect(editor.state.doc.pages[0].guides ?? []).toHaveLength(0)
})

// ============================================================================
// Issue #5063 — LocalHome
// ============================================================================

function makeHomeEntries(count: number): HomeEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `doc-${i + 1}`,
    name: `Design ${String(i + 1).padStart(2, '0')}`,
    revision: 1,
    updatedAt: 10000 - i * 10,
    deleted: false,
  }))
}

test('#5063.1, #5063.4 & #5063.5 LocalHome elevates open menu card above sibling ⋮ buttons, renders star badges, and passes all dropped .fig files', async () => {
  const entries: HomeEntry[] = [
    { id: 'a', name: 'Alpha', revision: 1, updatedAt: 200, deleted: false },
    { id: 'b', name: 'Beta', revision: 1, updatedAt: 100, deleted: false },
  ]
  const onDropFiles = vi.fn(async (_files: File[]) => 'pending' as const)
  const source: HomeSource = {
    kind: 'web-local',
    list: async () => entries,
    open: async () => true,
    ops: {
      rename: async () => true,
      duplicate: async () => true,
      trash: async () => true,
      restore: async () => true,
    },
  }
  const { host } = await mount(
    <LocalHome
      source={source}
      ready
      currentName="Alpha"
      onResume={() => {}}
      onNew={async () => true}
      onOpenFile={async () => true}
      onDropFiles={onDropFiles}
      onSettings={() => {}}
    />,
  )
  await act(async () => { await Promise.resolve(); await Promise.resolve() })

  // 1. Open row 1 menu -> marks card with data-menu-open="true" and CSS guarantees stacking above sibling ⋮ buttons.
  const menuBtn = host.querySelector<HTMLButtonElement>('.local-home-entry .local-home-entry-menu')
  expect(menuBtn).not.toBeNull()
  await act(async () => { menuBtn?.click() })
  const cards = [...host.querySelectorAll<HTMLElement>('.local-home-entry')]
  expect(cards[0]?.getAttribute('data-menu-open')).toBe('true')
  expect(cards[1]?.getAttribute('data-menu-open')).toBeNull()

  const css = readFileSync(resolve(process.cwd(), 'src/local-home.css'), 'utf8')
  const openCardZ = Number(css.match(/\.local-home-entry\[data-menu-open="true"\]\s*\{[^}]*z-index:\s*(\d+)/)?.[1])
  const btnZ = Number(css.match(/\.local-home-entry-menu\s*\{[^}]*z-index:\s*(\d+)/)?.[1])
  const actionsZ = Number(css.match(/\.local-home-entry-actions\s*\{[^}]*z-index:\s*(\d+)/)?.[1])
  expect(openCardZ).toBeGreaterThan(btnZ)
  expect(actionsZ).toBeGreaterThan(btnZ)

  // 4. Star Alpha -> card renders visible star badge & data-starred="true" while Beta does not.
  const starItem = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(el => el.textContent === '添加星标')
  await act(async () => { starItem?.click() })
  const updatedCards = [...host.querySelectorAll<HTMLElement>('.local-home-entry')]
  expect(updatedCards[0]?.getAttribute('data-starred')).toBe('true')
  expect(updatedCards[0]?.querySelector('[data-testid="home-entry-starred"] svg')).not.toBeNull()
  expect(updatedCards[1]?.getAttribute('data-starred')).toBeNull()
  expect(updatedCards[1]?.querySelector('[data-testid="home-entry-starred"]')).toBeNull()

  // 5. Dropping multiple .fig files passes ALL dropped files to onDropFiles (not just files[0]).
  const f1 = new File([new Uint8Array([1])], 'First.fig')
  const f2 = new File([new Uint8Array([2])], 'Second.fig')
  const f3 = new File([new Uint8Array([3])], 'Third.fig')
  const homeEl = host.querySelector<HTMLElement>('.local-home')
  await act(async () => {
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(dropEvent, 'dataTransfer', { value: { files: [f1, f2] } })
    homeEl?.dispatchEvent(dropEvent)
  })
  expect(onDropFiles).toHaveBeenCalledTimes(1)
  expect(onDropFiles.mock.calls[0]?.[0]).toEqual([f1, f2])

  // Verify App's openDroppedHomeFiles opens every dropped file sequentially and respects stop guard.
  const opened: string[] = []
  expect(await openDroppedHomeFiles([], async file => { opened.push(file.name) })).toBe(false)
  expect(await openDroppedHomeFiles([f1, f2, f3], async file => { opened.push(file.name) })).toBe('pending')
  expect(opened).toEqual(['First.fig', 'Second.fig', 'Third.fig'])
  const stopped: string[] = []
  expect(await openDroppedHomeFiles([f1, f2, f3], async file => { stopped.push(file.name) }, () => stopped.length >= 2)).toBe('pending')
  expect(stopped).toEqual(['First.fig', 'Second.fig'])
})

test('#5063.2 LocalHome virtualized list (>30 entries) ignores outer .local-home scroll so viewport never blanks', async () => {
  const entries = makeHomeEntries(36)
  const source: HomeSource = {
    kind: 'web-local',
    list: async () => entries,
    open: async () => true,
  }
  const { host } = await mount(
    <LocalHome
      source={source}
      ready
      currentName="Design 01"
      onResume={() => {}}
      onNew={async () => true}
      onOpenFile={async () => true}
      onSettings={() => {}}
    />,
  )
  await act(async () => { await Promise.resolve(); await Promise.resolve() })

  const filesEl = host.querySelector<HTMLDivElement>('.local-home-files')
  const outerEl = host.querySelector<HTMLElement>('.local-home')
  expect(filesEl?.classList.contains('local-home-virtual')).toBe(true)
  if (!filesEl || !outerEl) return

  // Scroll inner virtual list to bottom.
  await act(async () => {
    Object.defineProperty(filesEl, 'scrollTop', { value: 1400, writable: true, configurable: true })
    filesEl.dispatchEvent(new Event('scroll', { bubbles: false }))
  })
  const namesAtBottom = [...host.querySelectorAll('.local-home-file strong')].map(el => el.textContent)
  expect(namesAtBottom).toContain('Design 36')

  // Scrolling outer .local-home must NOT clobber inner virtualized scrollTop and blank out the visible bottom cards.
  await act(async () => {
    Object.defineProperty(outerEl, 'scrollTop', { value: 24, writable: true, configurable: true })
    outerEl.dispatchEvent(new Event('scroll', { bubbles: false }))
  })
  const namesAfterOuterScroll = [...host.querySelectorAll('.local-home-file strong')].map(el => el.textContent)
  expect(namesAfterOuterScroll).toEqual(namesAtBottom)
  expect(namesAfterOuterScroll).toContain('Design 36')
})

test('#5063.3 switching sidebar section resets format filter and filtered-empty Trash shows matching empty text with disabled Empty Trash', async () => {
  const active: HomeEntry[] = [
    { id: 'f1', name: 'Board.fig', revision: 1, updatedAt: 200, deleted: false, format: 'fig' },
  ]
  const trashed: HomeEntry[] = [
    { id: 't1', name: 'OldDraft', revision: 2, updatedAt: 150, deleted: true, format: 'fd' },
  ]
  const source: HomeSource = {
    kind: 'web-local',
    list: async () => active,
    listDeleted: async () => trashed,
    open: async () => true,
    ops: {
      emptyTrash: vi.fn(async () => ({ purged: 1, reclaimedBytes: 0 })),
      restore: async () => true,
      purge: async () => true,
    },
  }
  const { host } = await mount(
    <LocalHome
      source={source}
      ready
      currentName="Board.fig"
      onResume={() => {}}
      onNew={async () => true}
      onOpenFile={async () => true}
      onSettings={() => {}}
    />,
  )
  await act(async () => { await Promise.resolve(); await Promise.resolve() })

  const selectFormat = async (val: 'all' | 'fd' | 'fig' | 'sketch') => {
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="文件格式"]')
    await act(async () => { trigger?.click() })
    const opt = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="文件格式"] [role="option"][data-value="${val}"]`)
    await act(async () => { opt?.click() })
  }

  // Filter Recent to .fig, then switch to Trash -> format resets to 'all', trashed .fd item is visible, Empty Trash is enabled.
  await selectFormat('fig')
  const trashBtn = [...host.querySelectorAll<HTMLButtonElement>('.local-home-sidebar button')].find(b => b.textContent?.includes('回收站'))
  await act(async () => { trashBtn?.click() })
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  expect([...host.querySelectorAll('.local-home-file strong')].map(el => el.textContent)).toEqual(['OldDraft'])
  const emptyTrashBtn = host.querySelector<HTMLButtonElement>('[data-testid="home-empty-trash"]')
  expect(emptyTrashBtn?.disabled).toBe(false)

  // Filter inside Trash to .fig -> 0 matching entries, honest "no matching designs" text (NOT "Trash is empty"), and Empty Trash disabled.
  await selectFormat('fig')
  expect(host.querySelectorAll('.local-home-entry')).toHaveLength(0)
  const emptyMsg = host.querySelector('.local-home-empty')?.textContent ?? ''
  expect(emptyMsg).not.toContain('回收站是空的')
  expect(emptyMsg).toContain('没有匹配')
  expect(host.querySelector<HTMLButtonElement>('[data-testid="home-empty-trash"]')?.disabled).toBe(true)
})
