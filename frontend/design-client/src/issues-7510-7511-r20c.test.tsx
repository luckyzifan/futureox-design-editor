// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { CanvasGuides } from './CanvasGuides'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { SketchGridSettingsDialog } from './SketchGridSettingsDialog'
import {
  SketchSmartLayoutEditor,
  applySketchSmartLayoutDirection,
  readSketchSmartLayoutDirection,
  readSketchSmartLayoutLimits,
  supportsSketchSmartLayout,
} from './SketchSmartLayoutEditor'
import { assignSlot, declareSlot } from './component-slots'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { serializeDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import {
  blank,
  defaultLayout,
  defaultLayoutGrid,
  effect,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type Paint,
} from './model'
import { nudgePreference } from './nudge-preference'
import { PendingEditContext } from './pending-edit-context'
import { createShapeSeed } from './shape-creation'
import {
  requestSketchGridDialog,
  sketchGridFor,
  sketchGridMap,
  sketchGridTarget,
} from './sketch-canvas-grids'
import {
  SKETCH_DEFAULT_STYLE_KEY,
  applySketchDefaultStyle,
  sketchDefaultStyle,
} from './sketch-default-style'
import { promoteSketchLayers } from './sketch-hierarchy-commands'
import { SKETCH_INSTANCE_TINT_ID, editableFillRows } from './sketch-tint-fills'
import {
  pageCandidateSliceLayers,
  resolveSliceIncludedNodeIds,
} from './slice-export-layers'

const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
actEnv.IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const mounts: Array<{ root: Root; host: HTMLElement }> = []

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function assertWasmValid(doc: DesignDocument) {
  validateDocument(doc)
  validate_document_json(serializeDocumentJson(doc))
}

function mountIntoBody(): { root: Root; host: HTMLDivElement } {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  mounts.push({ root, host })
  return { root, host }
}

async function flush() {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function addProtectedLibraryPage(doc: DesignDocument) {
  const system = (doc.designSystem ??= emptySystem())
  const libPageId = uid()
  const libFrame = node('frame', 0, 0, 240, 160)
  libFrame.name = 'LibraryFrame'
  const libChild = node('rectangle', 16, 16, 80, 40)
  libChild.name = 'LibraryRect'
  libFrame.children = [libChild.id]
  doc.nodes[libFrame.id] = libFrame
  doc.nodes[libChild.id] = libChild
  doc.pages.push({ id: libPageId, name: 'External Library', children: [libFrame.id], background: '#ffffff' })
  system.libraries['ext-lib'] = {
    name: 'External UI Kit',
    version: 1,
    digest: 'digest-r20c',
    componentIds: [libFrame.id],
    nodeMap: { [libFrame.id]: libFrame.id },
    pageId: libPageId,
  }
  return { libPageId, libFrame, libChild }
}

const originalGetContext = HTMLCanvasElement.prototype.getContext

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  nudgePreference.reset()
  sketchDefaultStyle.clear()
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {}
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver
  }
})

afterEach(async () => {
  for (const item of mounts.splice(0)) {
    await act(async () => item.root.unmount())
    item.host.remove()
  }
  for (const editor of editors.splice(0)) editor.dispose()
  HTMLCanvasElement.prototype.getContext = originalGetContext
  document.body.replaceChildren()
  localStorage.clear()
  interfacePreference.reset()
  nudgePreference.reset()
  sketchDefaultStyle.clear()
})

describe('#7510: Sketch default style, Smart Layout editor, and hierarchy promotion', () => {
  test('#7510-1: sketchDefaultStyle strips sketch-instance-tint fills, regenerates unique paint/stroke/effect IDs, and normalizes line stroke align to center', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const tintFill: Paint = { ...paint('#ff0088'), id: SKETCH_INSTANCE_TINT_ID }
    const normalFill = paint('#2255cc')
    const insideStroke = { ...stroke('#112233', 3), align: 'inside' as const }
    const shadow = effect('shadow')

    // Case A: tint-only source produces zero ghost fills on new rectangles and normalizes line/arrow strokes to center.
    const tintedGroup = node('group', 0, 0, 120, 80)
    tintedGroup.fills = [tintFill]
    tintedGroup.strokes = [insideStroke]
    tintedGroup.effects = [shadow]
    expect(sketchDefaultStyle.capture(tintedGroup)).toBe(true)
    expect(sketchDefaultStyle.getSnapshot()?.fills).toEqual([])

    const rect1 = createShapeSeed('rectangle')
    const rect2 = createShapeSeed('rectangle')
    expect(rect1.fills).toEqual([])
    expect(editableFillRows(rect1.fills)).toEqual([])
    expect(rect1.strokes).toHaveLength(1)
    expect(rect1.strokes[0].align).toBe('inside')
    expect(rect1.strokes[0].id).not.toBe(insideStroke.id)
    expect(rect1.strokes[0].id).not.toBe(rect2.strokes[0].id)
    expect(rect1.strokes[0].paint.id).not.toBe(insideStroke.paint.id)
    expect(rect1.strokes[0].paint.id).not.toBe(rect2.strokes[0].paint.id)
    expect(rect1.effects[0].id).not.toBe(shadow.id)
    expect(rect1.effects[0].id).not.toBe(rect2.effects[0].id)

    const arrow = createShapeSeed('arrow')
    const line = createShapeSeed('line')
    expect(arrow.fills).toEqual([])
    expect(arrow.strokes[0].align).toBe('center')
    expect(arrow.strokes[0].endMarker).toBe('arrow')
    expect(line.strokes[0].align).toBe('center')
    expect(arrow.strokes[0].id).not.toBe(line.strokes[0].id)

    // Case B (negative control + mixed fills): regular fill survives while tint placeholder is filtered out,
    // and each created shape gets unique fill IDs.
    const mixedSource = node('rectangle', 0, 0, 100, 60)
    mixedSource.fills = [tintFill, normalFill]
    mixedSource.strokes = [insideStroke]
    expect(sketchDefaultStyle.capture(mixedSource)).toBe(true)
    expect(sketchDefaultStyle.getSnapshot()?.fills).toHaveLength(1)
    expect(sketchDefaultStyle.getSnapshot()?.fills[0].color).toBe('#2255cc')
    const freshA = node('rectangle', 0, 0, 80, 40)
    const freshB = node('rectangle', 100, 0, 80, 40)
    expect(applySketchDefaultStyle(freshA)).toBe(true)
    expect(applySketchDefaultStyle(freshB)).toBe(true)
    expect(freshA.fills).toHaveLength(1)
    expect(freshA.fills[0].id).not.toBe(SKETCH_INSTANCE_TINT_ID)
    expect(freshA.fills[0].id).not.toBe(normalFill.id)
    expect(freshA.fills[0].id).not.toBe(freshB.fills[0].id)
    expect(editableFillRows(freshA.fills)).toHaveLength(1)

    // Case C: open vector normalizes stroke align to center while closed rectangle keeps inside.
    const openVec = node('vector', 0, 0, 80, 40)
    openVec.network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 80, y: 40 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'nonzero',
    }
    expect(applySketchDefaultStyle(openVec)).toBe(true)
    expect(openVec.strokes[0].align).toBe('center')

    // Case D: verify persisted localStorage snapshot also has zero ghost tint fills and passes Rust WASM validation.
    const stored = localStorage.getItem(SKETCH_DEFAULT_STYLE_KEY)
    expect(stored).toBeTruthy()
    expect(stored).not.toContain(SKETCH_INSTANCE_TINT_ID)

    arrow.width = 120
    arrow.height = 2
    line.width = 120
    line.height = 2
    const doc = blank('Default Style Valid')
    doc.schemaVersion = 40
    doc.nodes = {
      [freshA.id]: freshA,
      [freshB.id]: freshB,
      [arrow.id]: arrow,
      [line.id]: line,
      [openVec.id]: openVec,
    }
    doc.pages[0].children = [freshA.id, freshB.id, arrow.id, line.id, openVec.id]
    assertWasmValid(doc)
  })

  test('#7510-2: SketchSmartLayoutEditor rejects componentSet/auto-layout, clears limits on axis switch, and disables on mixed lock / readOnly / protected page', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Smart Layout 7510')
    doc.schemaVersion = 40
    const compSet = node('frame', 0, 0, 200, 100)
    compSet.componentSet = true
    const stackFrame = node('frame', 0, 120, 200, 100)
    stackFrame.layout = { ...defaultLayout(), mode: 'horizontal' }
    const noneLayoutFrame = node('frame', 0, 240, 200, 100)
    noneLayoutFrame.layout = { ...defaultLayout(), mode: 'none' }
    const groupA = node('group', 240, 0, 180, 80)
    const childA = node('rectangle', 0, 0, 80, 40)
    groupA.children = [childA.id]
    const groupLocked = node('group', 240, 120, 180, 80)
    groupLocked.locked = true
    const childB = node('rectangle', 0, 0, 80, 40)
    groupLocked.children = [childB.id]
    doc.nodes = {
      [compSet.id]: compSet,
      [stackFrame.id]: stackFrame,
      [noneLayoutFrame.id]: noneLayoutFrame,
      [groupA.id]: groupA,
      [childA.id]: childA,
      [groupLocked.id]: groupLocked,
      [childB.id]: childB,
    }
    doc.pages[0].children = [compSet.id, stackFrame.id, noneLayoutFrame.id, groupA.id, groupLocked.id]
    const { libPageId, libFrame } = addProtectedLibraryPage(doc)
    assertWasmValid(doc)

    // 1. supportsSketchSmartLayout excludes componentSet and active Auto Layout containers, keeps plain/none containers.
    expect(supportsSketchSmartLayout(compSet)).toBe(false)
    expect(supportsSketchSmartLayout(stackFrame)).toBe(false)
    expect(supportsSketchSmartLayout(noneLayoutFrame)).toBe(true)
    expect(supportsSketchSmartLayout(groupA)).toBe(true)

    // 2. applySketchSmartLayoutDirection preserves limits on same axis (ltr -> rtl) and clears on orthogonal axis (ltr -> ttb).
    applySketchSmartLayoutDirection(doc, groupA, 'ltr', { minSize: 200, maxSize: 400 })
    expect(readSketchSmartLayoutDirection(doc, groupA)).toBe('ltr')
    expect(readSketchSmartLayoutLimits(doc, groupA)).toEqual({ minSize: 200, maxSize: 400 })

    applySketchSmartLayoutDirection(doc, groupA, 'rtl')
    expect(readSketchSmartLayoutDirection(doc, groupA)).toBe('rtl')
    expect(readSketchSmartLayoutLimits(doc, groupA)).toEqual({ minSize: 200, maxSize: 400 })

    applySketchSmartLayoutDirection(doc, groupA, 'ttb')
    expect(readSketchSmartLayoutDirection(doc, groupA)).toBe('ttb')
    expect(readSketchSmartLayoutLimits(doc, groupA)).toEqual({ minSize: 0, maxSize: 0 })

    // Explicit limits still work during axis switch.
    applySketchSmartLayoutDirection(doc, groupA, 'ltr', { minSize: 150, maxSize: 320 })
    expect(readSketchSmartLayoutLimits(doc, groupA)).toEqual({ minSize: 150, maxSize: 320 })

    const editor = makeEditor(doc)
    const { root, host } = mountIntoBody()

    // 3. Mixed selection [unlocked, locked] disables both direction select and min/max limit inputs.
    await act(async () => {
      root.render(
        <SketchSmartLayoutEditor
          editor={editor}
          doc={editor.state.doc}
          node={editor.state.doc.nodes[groupA.id]}
          ids={[groupA.id, groupLocked.id]}
        />,
      )
      await flush()
    })
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="智能布局"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-min-size"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-max-size"]')?.disabled).toBe(true)

    // 4. Negative control: unlocked single selection keeps inputs enabled.
    await act(async () => {
      root.render(
        <SketchSmartLayoutEditor
          editor={editor}
          doc={editor.state.doc}
          node={editor.state.doc.nodes[groupA.id]}
          ids={[groupA.id]}
        />,
      )
      await flush()
    })
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="智能布局"]')?.disabled).toBe(false)
    expect(host.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-min-size"]')?.disabled).toBe(false)

    // 5. Read-only editor disables all Smart Layout inputs.
    editor.setMutationRestriction('只读文档', 'file-readonly')
    await act(async () => {
      root.render(
        <SketchSmartLayoutEditor
          editor={editor}
          doc={editor.state.doc}
          node={editor.state.doc.nodes[groupA.id]}
          ids={[groupA.id]}
        />,
      )
      await flush()
    })
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="智能布局"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-min-size"]')?.disabled).toBe(true)
    editor.setMutationRestriction(undefined, 'file-readonly')

    // 6. Protected external library page disables all Smart Layout inputs.
    editor.set({ page: libPageId })
    await act(async () => {
      root.render(
        <SketchSmartLayoutEditor
          editor={editor}
          doc={editor.state.doc}
          node={editor.state.doc.nodes[libFrame.id]}
          ids={[libFrame.id]}
        />,
      )
      await flush()
    })
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="智能布局"]')?.disabled).toBe(true)
  })

  test('#7510-3: promoteSketchLayers clears mask in auto-layout stacks, clears booleanOperandOperation on promoted operands, and blocks protected pages', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Hierarchy Promote 7510')
    doc.schemaVersion = 40

    // Setup 1: Auto Layout frame -> Group -> Mask layer
    const autoFrame = node('frame', 0, 0, 300, 200)
    autoFrame.layout = { ...defaultLayout(), mode: 'horizontal' }
    const maskGroup = node('group', 10, 10, 120, 100)
    const maskLayer = node('rectangle', 5, 5, 60, 60)
    maskLayer.mask = true
    maskLayer.maskType = 'alpha'
    maskLayer.maskChain = 'start'
    const maskSibling = node('rectangle', 10, 10, 40, 40)
    maskGroup.children = [maskLayer.id, maskSibling.id]
    autoFrame.children = [maskGroup.id]

    // Setup 1b (negative control): Plain non-layout frame -> Group -> Mask layer keeps mask when promoted into plain frame.
    const plainFrame = node('frame', 340, 0, 300, 200)
    const plainGroup = node('group', 10, 10, 120, 100)
    const plainMask = node('rectangle', 5, 5, 60, 60)
    plainMask.mask = true
    plainMask.maskType = 'shape'
    plainGroup.children = [plainMask.id]
    plainFrame.children = [plainGroup.id]

    // Setup 2: Boolean union container with base + subtract operand
    const boolContainer = node('vector', 0, 260, 120, 120)
    boolContainer.booleanOperation = 'union'
    const opBase = node('rectangle', 0, 0, 100, 100)
    const opSub = node('rectangle', 20, 20, 50, 50)
    opSub.booleanOperandOperation = 'subtract'
    boolContainer.children = [opBase.id, opSub.id]

    doc.nodes = {
      [autoFrame.id]: autoFrame,
      [maskGroup.id]: maskGroup,
      [maskLayer.id]: maskLayer,
      [maskSibling.id]: maskSibling,
      [plainFrame.id]: plainFrame,
      [plainGroup.id]: plainGroup,
      [plainMask.id]: plainMask,
      [boolContainer.id]: boolContainer,
      [opBase.id]: opBase,
      [opSub.id]: opSub,
    }
    doc.pages[0].children = [autoFrame.id, plainFrame.id, boolContainer.id]
    const { libPageId, libFrame, libChild } = addProtectedLibraryPage(doc)
    assertWasmValid(doc)

    const editor = makeEditor(doc)

    // 1. Promoting mask layer into Auto Layout frame clears mask, maskType, and maskChain.
    editor.select([maskLayer.id])
    promoteSketchLayers(editor, false)
    const promotedMask = editor.state.doc.nodes[maskLayer.id]
    expect(editor.state.doc.nodes[autoFrame.id].children).toContain(maskLayer.id)
    expect(promotedMask.mask).toBe(false)
    expect(promotedMask.maskType).toBeUndefined()
    expect(promotedMask.maskChain).toBeUndefined()
    assertWasmValid(editor.authoredDocument)

    // Negative control: promoting mask layer into plain non-layout frame preserves mask.
    editor.select([plainMask.id])
    promoteSketchLayers(editor, false)
    expect(editor.state.doc.nodes[plainFrame.id].children).toContain(plainMask.id)
    expect(editor.state.doc.nodes[plainMask.id].mask).toBe(true)
    expect(editor.state.doc.nodes[plainMask.id].maskType).toBe('shape')

    // 2. Promoting boolean operand clears stale booleanOperandOperation on the promoted node.
    editor.select([opSub.id])
    promoteSketchLayers(editor, false)
    expect(editor.state.doc.pages[0].children).toContain(opSub.id)
    expect(editor.state.doc.nodes[opSub.id].booleanOperandOperation).toBeUndefined()
    assertWasmValid(editor.authoredDocument)

    // 3. Promoting on an external read-only library page fails closed with zero mutation.
    editor.set({ page: libPageId, selection: [libChild.id] })
    const beforeLib = editor.authoredDocument
    promoteSketchLayers(editor, false)
    expect(editor.authoredDocument).toBe(beforeLib)
    expect(editor.state.doc.nodes[libFrame.id].children).toEqual([libChild.id])
    promoteSketchLayers(editor, true)
    expect(editor.authoredDocument).toBe(beforeLib)
    expect(editor.state.doc.nodes[libFrame.id].children).toEqual([libChild.id])
  })
})

describe('#7511: LayoutGuidePanel, CanvasGuides, SketchGridSettingsDialog, and slice-export-layers', () => {
  test('#7511-1: LayoutGuidePanel uses atomic lock/readOnly/protected guards and preserves linear grid config across Columns <-> Uniform <-> Columns', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Layout Guide 7511')
    doc.schemaVersion = 40
    const unlocked = node('frame', 0, 0, 600, 400)
    unlocked.layoutGrids = [
      {
        ...defaultLayoutGrid(),
        axis: 'column',
        count: 12,
        gutter: 16,
        margin: 24,
        alignment: 'stretch',
      },
    ]
    const locked = node('frame', 640, 0, 600, 400)
    locked.locked = true
    locked.layoutGrids = [
      {
        ...defaultLayoutGrid(),
        axis: 'column',
        count: 12,
        gutter: 16,
        margin: 24,
        alignment: 'stretch',
      },
    ]
    const uniformOnly = node('frame', 0, 440, 600, 400)
    uniformOnly.layoutGrids = [
      {
        ...defaultLayoutGrid(),
        axis: 'uniform',
        alignment: 'start',
        sectionSize: 32,
        count: 0,
        gutter: 0,
      },
    ]
    doc.nodes = {
      [unlocked.id]: unlocked,
      [locked.id]: locked,
      [uniformOnly.id]: uniformOnly,
    }
    doc.pages[0].children = [unlocked.id, locked.id, uniformOnly.id]
    const { libPageId, libFrame } = addProtectedLibraryPage(doc)
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    const { root, host } = mountIntoBody()

    // 1. Mixed [unlocked, locked] disables add/toggle/remove buttons atomically (with frames AND with ids-only).
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <LayoutGuidePanel
            editor={editor}
            frame={editor.state.doc.nodes[unlocked.id]}
            frames={[editor.state.doc.nodes[unlocked.id], editor.state.doc.nodes[locked.id]]}
            ids={[unlocked.id, locked.id]}
            compact
          />
        </PendingEditContext.Provider>,
      )
      await flush()
    })
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="添加布局辅助线"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('button[aria-label^="显示布局网格"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('button[aria-label^="移除网格"]')?.disabled).toBe(true)

    // Mixed [unlocked, locked] with ids-only (no frames prop) also disables atomically.
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <LayoutGuidePanel
            editor={editor}
            frame={editor.state.doc.nodes[unlocked.id]}
            ids={[unlocked.id, locked.id]}
            compact
          />
        </PendingEditContext.Provider>,
      )
      await flush()
    })
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="添加布局辅助线"]')?.disabled).toBe(true)

    // 2. Read-only editor disables controls even on an unlocked frame.
    editor.setMutationRestriction('只读文档', 'file-readonly')
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <LayoutGuidePanel
            editor={editor}
            frame={editor.state.doc.nodes[unlocked.id]}
            ids={[unlocked.id]}
            compact
          />
        </PendingEditContext.Provider>,
      )
      await flush()
    })
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="添加布局辅助线"]')?.disabled).toBe(true)
    editor.setMutationRestriction(undefined, 'file-readonly')

    // 3. Protected external library page disables controls.
    editor.set({ page: libPageId })
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <LayoutGuidePanel
            editor={editor}
            frame={editor.state.doc.nodes[libFrame.id]}
            ids={[libFrame.id]}
            compact
          />
        </PendingEditContext.Provider>,
      )
      await flush()
    })
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="添加布局辅助线"]')?.disabled).toBe(true)
    editor.set({ page: doc.pages[0].id })

    // 4. Negative control: unlocked frame keeps add button enabled, and Column -> Uniform -> Column restores 12-col stretch grid.
    function LivePanel({ frameId }: { frameId: string }) {
      const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const current = state.doc.nodes[frameId]
      return (
        <PendingEditContext.Provider value={editor}>
          {current && <LayoutGuidePanel editor={editor} frame={current} ids={[frameId]} compact />}
        </PendingEditContext.Provider>
      )
    }

    await act(async () => {
      root.render(<LivePanel frameId={unlocked.id} />)
      await flush()
    })
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="添加布局辅助线"]')?.disabled).toBe(false)

    const openPopover = async () => {
      const trigger = host.querySelector<HTMLButtonElement>('.layout-guide-trigger')
      expect(trigger).not.toBeNull()
      await act(async () => {
        trigger?.click()
        await flush()
      })
    }
    const pickAxis = async (value: 'column' | 'row' | 'uniform') => {
      const axisTrigger = document.body.querySelector<HTMLButtonElement>('button[aria-label="网格方向"]')
      expect(axisTrigger).not.toBeNull()
      await act(async () => {
        axisTrigger?.click()
        await flush()
      })
      const option = document.body.querySelector<HTMLButtonElement>(
        `[role="listbox"][aria-label="网格方向"] [role="option"][data-value="${value}"]`,
      )
      expect(option).not.toBeNull()
      await act(async () => {
        option?.click()
        await flush()
      })
    }

    await openPopover()
    await pickAxis('uniform')
    const mid = editor.state.doc.nodes[unlocked.id].layoutGrids?.[0]
    expect(mid).toMatchObject({ axis: 'uniform', alignment: 'start', sectionSize: 32, count: 0, gutter: 0 })

    await pickAxis('column')
    const restored = editor.state.doc.nodes[unlocked.id].layoutGrids?.[0]
    expect(restored).toMatchObject({
      axis: 'column',
      count: 12,
      gutter: 16,
      margin: 24,
      alignment: 'stretch',
    })
    expect(restored?.sectionSize).toBeUndefined()
    assertWasmValid(editor.authoredDocument)

    // 5. Starting directly from a uniform grid (no prior column snapshot) and switching to column restores clean defaults.
    await act(async () => {
      root.render(<LivePanel key={uniformOnly.id} frameId={uniformOnly.id} />)
      await flush()
    })
    await openPopover()
    await pickAxis('column')
    const freshColumn = editor.state.doc.nodes[uniformOnly.id].layoutGrids?.[0]
    expect(freshColumn?.axis).toBe('column')
    expect(freshColumn?.count).toBeGreaterThan(0)
    expect(freshColumn?.gutter).toBeGreaterThan(0)
    expect(freshColumn?.alignment).toBe('stretch')
    expect(freshColumn?.sectionSize).toBeUndefined()
    assertWasmValid(editor.authoredDocument)
  })

  test('#7511-2: CanvasGuides honors nudgePreference.big on Shift+Arrow and blocks ruler context menu / edits on protected pages', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('CanvasGuides 7511')
    doc.schemaVersion = 40
    const guideId = uid()
    doc.pages[0].guides = [{ id: guideId, axis: 'x', position: 100 }]
    const { libPageId } = addProtectedLibraryPage(doc)
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    editor.set({ rulers: true })
    const { root, host } = mountIntoBody()
    const view = { x: 0, y: 0, zoom: 1 }
    const size = { width: 800, height: 600 }

    await act(async () => {
      root.render(
        <CanvasGuides
          editor={editor}
          view={view}
          size={size}
          entries={[]}
          intercept={() => false}
        />,
      )
      await flush()
    })

    const guideLayer = host.querySelector<HTMLElement>('.canvas-guide-layer')
    expect(guideLayer).not.toBeNull()
    if (guideLayer) {
      guideLayer.getBoundingClientRect = () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 800,
        bottom: 600,
        width: 800,
        height: 600,
        toJSON: () => ({}),
      })
    }

    // 1. Custom nudgePreference ({ small: 1, big: 8 }): Shift+ArrowRight moves guide from 100 -> 108 (NOT 110).
    nudgePreference.set({ small: 1, big: 8 })
    const hitLine = host.querySelectorAll<SVGLineElement>('[data-testid="ruler-guide"] line')[1]
    expect(hitLine).toBeTruthy()
    await act(async () => {
      hitLine.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 100 }))
      hitLine.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 100, clientY: 100 }))
      await flush()
    })
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }))
      await flush()
    })
    expect(editor.state.doc.pages[0].guides?.[0]?.position).toBe(108)

    // Negative control: default nudgePreference ({ small: 1, big: 10 }) moves by 10 (108 -> 118).
    nudgePreference.reset()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }))
      await flush()
    })
    expect(editor.state.doc.pages[0].guides?.[0]?.position).toBe(118)

    // 2. Switching to protected external library page disables ruler context menu guide additions and blocks writes.
    await act(async () => {
      editor.set({ page: libPageId })
      await flush()
    })
    const hRuler = host.querySelector<HTMLElement>('[data-testid="horizontal-ruler"]')
    expect(hRuler).not.toBeNull()
    await act(async () => {
      hRuler?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 10 }))
      await flush()
    })
    const addHBtn = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(btn => btn.textContent?.includes('添加横向参考线'))
    expect(addHBtn).toBeTruthy()
    expect(addHBtn?.disabled).toBe(true)
    await act(async () => {
      addHBtn?.click()
      await flush()
    })
    const libPageAfter = editor.state.doc.pages.find(p => p.id === libPageId)
    expect(libPageAfter?.guides ?? []).toHaveLength(0)

    // Negative control: switching back to normal editable page enables Add horizontal guide and writes cleanly.
    await act(async () => {
      editor.set({ page: doc.pages[0].id })
      await flush()
    })
    await act(async () => {
      hRuler?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 10 }))
      await flush()
    })
    const addHNormal = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(btn => btn.textContent?.includes('添加横向参考线'))
    expect(addHNormal?.disabled).toBe(false)
    await act(async () => {
      addHNormal?.click()
      await flush()
    })
    expect(editor.state.doc.pages[0].guides?.length).toBe(2)
  })

  test('#7511-3: SketchGridSettingsDialog centers each multi-selected frame using its own width and blocks protected pages / readOnly', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch Grid Center 7511')
    doc.schemaVersion = 40
    const narrow = node('frame', 0, 0, 400, 300)
    narrow.name = 'Frame400'
    const wide = node('frame', 460, 0, 800, 300)
    wide.name = 'Frame800'
    doc.nodes = { [narrow.id]: narrow, [wide.id]: wide }
    doc.pages[0].children = [narrow.id, wide.id]
    const { libPageId, libFrame } = addProtectedLibraryPage(doc)
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    const { root } = mountIntoBody()
    await act(async () => {
      root.render(<SketchGridSettingsDialog available editor={editor} />)
      await flush()
    })

    // 1. Multi-select 400px + 800px frames -> Center -> Apply writes per-frame centered offsets (0 and 200).
    editor.select([narrow.id, wide.id])
    await act(async () => {
      expect(requestSketchGridDialog(editor, 'layout')).toBe(true)
      await flush()
    })
    const dialogBtn = (text: string) =>
      [...document.body.querySelectorAll<HTMLButtonElement>('[data-testid="sketch-layout-settings"] button')]
        .find(btn => btn.textContent === text)

    const centerBtn = dialogBtn('居中')
    const applyBtn = dialogBtn('应用')
    expect(centerBtn).toBeTruthy()
    expect(applyBtn).toBeTruthy()

    await act(async () => {
      centerBtn?.click()
      await flush()
    })
    await act(async () => {
      applyBtn?.click()
      await flush()
    })

    const map1 = sketchGridMap(editor.state.doc)
    expect(sketchGridFor(map1, narrow.id).layout?.totalWidth).toBe(400)
    expect(sketchGridFor(map1, narrow.id).layout?.offset).toBe(0)
    expect(sketchGridFor(map1, wide.id).layout?.totalWidth).toBe(400)
    expect(sketchGridFor(map1, wide.id).layout?.offset).toBe(200)
    assertWasmValid(editor.authoredDocument)

    // 2. Reopen, set totalWidth=300, click Center -> Apply -> offsets are 50 and 250;
    // then reopen, click Center, manually type offset=15 -> Apply -> both frames receive explicit offset=15.
    await act(async () => {
      expect(requestSketchGridDialog(editor, 'layout')).toBe(true)
      await flush()
    })
    const totalWidthInput = document.body.querySelector<HTMLInputElement>('[data-testid="sketch-layout-settings"] input[name="totalWidth"]')
    expect(totalWidthInput).not.toBeNull()
    await act(async () => {
      if (totalWidthInput) setInputValue(totalWidthInput, '300')
      await flush()
    })
    await act(async () => {
      dialogBtn('居中')?.click()
      await flush()
    })
    await act(async () => {
      dialogBtn('应用')?.click()
      await flush()
    })
    const map2 = sketchGridMap(editor.state.doc)
    expect(sketchGridFor(map2, narrow.id).layout?.offset).toBe(50)
    expect(sketchGridFor(map2, wide.id).layout?.offset).toBe(250)

    await act(async () => {
      expect(requestSketchGridDialog(editor, 'layout')).toBe(true)
      await flush()
    })
    await act(async () => {
      dialogBtn('居中')?.click()
      await flush()
    })
    const offsetInput = document.body.querySelector<HTMLInputElement>('[data-testid="sketch-layout-settings"] input[name="offset"]')
    await act(async () => {
      if (offsetInput) setInputValue(offsetInput, '15')
      await flush()
    })
    await act(async () => {
      dialogBtn('应用')?.click()
      await flush()
    })
    const map3 = sketchGridMap(editor.state.doc)
    expect(sketchGridFor(map3, narrow.id).layout?.offset).toBe(15)
    expect(sketchGridFor(map3, wide.id).layout?.offset).toBe(15)

    // 3. Protected external library page and editor.readOnly block sketchGridTarget and dialog opening.
    editor.set({ page: libPageId, selection: [libFrame.id] })
    expect(sketchGridTarget(editor)).toBeUndefined()
    await act(async () => {
      expect(requestSketchGridDialog(editor, 'layout')).toBe(false)
      await flush()
    })
    expect(document.body.querySelector('[data-testid="sketch-layout-settings"]')).toBeNull()
    expect(sketchGridFor(sketchGridMap(editor.state.doc), libFrame.id).layout).toBeUndefined()

    editor.set({ page: doc.pages[0].id, selection: [narrow.id] })
    editor.setMutationRestriction('只读文档', 'file-readonly')
    expect(sketchGridTarget(editor)).toBeUndefined()
    expect(requestSketchGridDialog(editor, 'layout')).toBe(false)
    editor.setMutationRestriction(undefined, 'file-readonly')
  })

  test('#7511-4: slice-export-layers traverses user slotContents subtrees and excludes protected-page nodes when pageId is undefined', () => {
    const doc = blank('Slice Slots & Protected 7511')
    doc.schemaVersion = 40
    const pageId = doc.pages[0].id

    // Main component with a declared slot container and an internal non-slot label.
    const comp = node('frame', 0, 0, 240, 120)
    comp.name = 'CardMaster'
    comp.component = { variants: {}, properties: {} }
    const internalTitle = node('text', 8, 8, 120, 24)
    internalTitle.name = 'InternalTemplateTitle'
    internalTitle.text = 'Card'
    const slotContainer = node('frame', 8, 40, 224, 72)
    slotContainer.name = 'BodySlot'
    comp.children = [internalTitle.id, slotContainer.id]
    doc.nodes[comp.id] = comp
    doc.nodes[internalTitle.id] = internalTitle
    doc.nodes[slotContainer.id] = slotContainer
    doc.pages[0].children = [comp.id]
    stampKeys(doc, comp.id)
    declareSlot(doc, slotContainer.id, 'Body', 'body')

    // User-authored layer assigned into the instance slot, plus nested child.
    const userBanner = node('frame', 0, 0, 200, 48)
    userBanner.name = 'UserSlotBanner'
    const bannerLabel = node('text', 8, 8, 160, 24)
    bannerLabel.name = 'UserSlotBannerLabel'
    bannerLabel.text = 'Promo'
    userBanner.children = [bannerLabel.id]
    doc.nodes[userBanner.id] = userBanner
    doc.nodes[bannerLabel.id] = bannerLabel
    doc.pages[0].children.push(userBanner.id)

    const instId = insertInstance(doc, comp.id, pageId, { x: 300, y: 0 })
    const editor = makeEditor(doc)
    editor.change('assign slot content', draft => {
      assignSlot(draft, instId, 'body', [userBanner.id])
    })

    const slice = node('slice', 300, 0, 240, 120)
    slice.fills = []
    editor.change('add slice and protected pages', draft => {
      draft.nodes[slice.id] = slice
      draft.pages[0].children.push(slice.id)
    })

    // Add external library page, Figma internal hidden page, and Sketch auxiliary page.
    let libChildId = ''
    let internalPageNodeId = ''
    let auxPageNodeId = ''
    let userRectId = ''
    editor.change('add protected pages', draft => {
      const { libChild } = addProtectedLibraryPage(draft)
      libChildId = libChild.id

      const internalPageId = uid()
      const internalRect = node('rectangle', 0, 0, 40, 40)
      internalPageNodeId = internalRect.id
      draft.nodes[internalRect.id] = internalRect
      draft.pages.push({ id: internalPageId, name: 'Internal Canvas', children: [internalRect.id], background: '#ffffff' })
      const system = (draft.designSystem ??= emptySystem())
      const containers = (system.sketchContainers ??= {})
      containers.figDocument = { source: 'figma', internalPages: [internalPageId] }

      const auxPageId = uid()
      const auxRect = node('rectangle', 0, 0, 40, 40)
      auxPageNodeId = auxRect.id
      draft.nodes[auxRect.id] = auxRect
      draft.pages.push({ id: auxPageId, name: 'Sketch Aux', children: [auxRect.id], background: '#ffffff' })
      containers.sketchAuxiliaryPages = { [auxPageId]: 'symbols' }

      const normalRect = node('rectangle', 600, 0, 80, 60)
      userRectId = normalRect.id
      draft.nodes[normalRect.id] = normalRect
      draft.pages[0].children.push(normalRect.id)
    })
    assertWasmValid(editor.authoredDocument)

    // 1. pageCandidateSliceLayers includes UserSlotBanner & its child on materialized doc, excludes all instanceOrigin layers.
    const materializedCandidates = pageCandidateSliceLayers(editor.state.doc, pageId, slice.id)
    expect(materializedCandidates.some(entry => entry.id === instId)).toBe(true)
    expect(materializedCandidates.some(entry => entry.id === userBanner.id)).toBe(true)
    expect(materializedCandidates.some(entry => entry.id === bannerLabel.id)).toBe(true)
    expect(materializedCandidates.filter(entry => Boolean(editor.state.doc.nodes[entry.id]?.instanceOrigin))).toEqual([])
    expect(materializedCandidates.some(entry => entry.name === 'InternalTemplateTitle' && entry.id !== internalTitle.id)).toBe(false)

    // Also works on un-materialized authored document via instance.slotContents.
    const authoredCandidates = pageCandidateSliceLayers(editor.authoredDocument, pageId, slice.id)
    expect(authoredCandidates.some(entry => entry.id === userBanner.id)).toBe(true)
    expect(authoredCandidates.some(entry => entry.id === bannerLabel.id)).toBe(true)

    // 2. resolveSliceIncludedNodeIds(doc, undefined, ...) excludes external library, internal hidden, and Sketch aux page nodes,
    // while preserving user-authored layers (including slot content).
    const resolvedUndefinedPage = resolveSliceIncludedNodeIds(
      editor.state.doc,
      undefined,
      [libChildId, internalPageNodeId, auxPageNodeId, userRectId, userBanner.id],
    )
    expect(resolvedUndefinedPage).toEqual([userRectId, userBanner.id])

    // Explicit pageId resolution finds slot content on that page as well.
    expect(resolveSliceIncludedNodeIds(editor.state.doc, pageId, [userBanner.id, libChildId])).toEqual([userBanner.id])
  })
})
