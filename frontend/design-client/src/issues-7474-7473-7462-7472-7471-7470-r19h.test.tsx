// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { createClip } from './animation'
import { canEditBooleanOperandOperation, setBooleanOperandOperation } from './boolean-subpath-ops'
import { lockedSelectionIds } from './canvas-menu-model'
import { useColorVariableBinding, type ColorVariableBindingTarget } from './color-variable-binding'
import * as Components from './components'
import { assignSlot, declareSlot } from './component-slots'
import { emptySystem } from './design-system'
import { executeFitFrameContent } from './editor-fit-frame-content'
import { Editor } from './engine'
import { applySampledVariableToNode, sampleColorVariableAt } from './eyedropper-variables'
import { allParents, apply, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { gridDragPreview } from './layout-grid-drag'
import {
  blank,
  defaultLayout,
  node,
  paint,
  uid,
  type DesignDocument,
  type Network,
} from './model'
import { clearMultiEditVariants, multiEditVariantsStatus, toggleMultiEditVariants } from './multi-edit-variants'
import {
  bindSketchDetachPrompt,
  canDetachSketchSymbols,
  detachSketchSymbols,
} from './sketch-detach'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { fitSelectionToPixelBounds, roundSelectionToPixels } from './sketch-pixel-alignment'
import {
  applySketchStackArrowPlan,
  editSketchStack,
  sketchStackArrowPlan,
  sketchStackMenuState,
} from './sketch-stack-commands'
import { readSliceIncludedLayerIds, setSliceIncludedLayerIds } from './slice-export-layers'
import { canSetSelectionFillRule, selectionFillRuleState, setSelectionFillRule } from './vector-fill-rule'
import { scaleSelectedVectorVertices, selectedVectorScaleFrame } from './vector-vertex-scale'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const roots: Root[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function closedRectNetwork(width: number, height: number, fillRule: 'nonzero' | 'evenodd' = 'nonzero'): Network {
  return {
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: width, y: 0 },
      { id: 'v2', x: width, y: height },
      { id: 'v3', x: 0, y: height },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' },
      { id: 'e1', from: 'v1', to: 'v2' },
      { id: 'e2', from: 'v2', to: 'v3' },
      { id: 'e3', from: 'v3', to: 'v0' },
    ],
    fillRule,
  }
}

function addProtectedPages(doc: DesignDocument) {
  doc.designSystem ??= emptySystem()
  if (doc.schemaVersion < 4) doc.schemaVersion = 4
  const libPage = { id: uid(), name: 'Library • External', children: [] as string[], background: '#ffffff' }
  const intPage = { id: uid(), name: 'Internal', children: [] as string[], background: '#ffffff' }
  const auxPage = { id: uid(), name: 'Auxiliary', children: [] as string[], background: '#ffffff' }
  doc.pages.push(libPage, intPage, auxPage)
  doc.designSystem.libraries.ext_kit = {
    name: 'External Kit',
    version: 1,
    digest: 'a'.repeat(64),
    componentIds: [],
    nodeMap: {},
    pageId: libPage.id,
  }
  doc.designSystem.sketchContainers = {
    ...(doc.designSystem.sketchContainers ?? {}),
    figDocument: { source: 'figma', internalPages: [intPage.id] },
    sketchAuxiliaryPages: { [auxPage.id]: 'Auxiliary' },
  }
  return { libPage, intPage, auxPage }
}

function renderColorBindingHook(props: ColorVariableBindingTarget) {
  let latest: ReturnType<typeof useColorVariableBinding> | undefined
  function Harness(target: ColorVariableBindingTarget) {
    latest = useColorVariableBinding(target)
    return null
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  const render = (nextProps = props) => {
    act(() => {
      root.render(<Harness {...nextProps} />)
    })
    return latest
  }
  render(props)
  return { get: () => latest, rerender: render }
}

beforeEach(() => {
  interfacePreference.reset()
  localStorage.clear()
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  for (const editor of editors.splice(0)) {
    clearMultiEditVariants(editor)
    editor.dispose()
  }
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
})

// ============================================================================
// #7473 — Sketch detach, stack commands & multi-edit variants
// ============================================================================
describe('#7473 Sketch detach, stack commands/readOnly, and multi-edit variants', () => {
  test('blocks detach, stack commands/arrow plans, and multi-edit variants on protected pages and readOnly mode', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('ProtectedDetachStackMultiEdit')
    doc.schemaVersion = 39
    const { libPage, intPage, auxPage } = addProtectedPages(doc)

    // Component master + instance on protected external library page
    const comp = node('frame', 0, 0, 100, 40)
    comp.name = 'LocalBtn'
    comp.component = { variants: {}, properties: {} }
    doc.nodes[comp.id] = comp
    doc.pages[0].children.push(comp.id)
    const seedProtectedInstance = (targetPage: typeof libPage) => {
      const id = Components.insertInstance(doc, comp.id, doc.pages[0].id, { x: 20, y: 20 })
      doc.pages[0].children = doc.pages[0].children.filter(childId => childId !== id)
      targetPage.children.push(id)
      return id
    }
    const libInstId = seedProtectedInstance(libPage)
    const intInstId = seedProtectedInstance(intPage)
    const auxInstId = seedProtectedInstance(auxPage)

    // Stack on protected library page
    const libStack = node('frame', 200, 0, 200, 80)
    libStack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8, padding: [0, 0, 0, 0] }
    const libChild1 = node('rectangle', 0, 0, 40, 40)
    const libChild2 = node('rectangle', 48, 0, 40, 40)
    libStack.children = [libChild1.id, libChild2.id]
    doc.nodes[libStack.id] = libStack
    doc.nodes[libChild1.id] = libChild1
    doc.nodes[libChild2.id] = libChild2
    libPage.children.push(libStack.id)

    // Component set on protected library page
    const libSet = node('section', 0, 140, 300, 120)
    libSet.componentSet = true
    const v1 = node('frame', 10, 10, 80, 40)
    v1.name = 'State=Default'
    v1.component = { variants: { State: 'Default' }, properties: {} }
    const v2 = node('frame', 110, 10, 80, 40)
    v2.name = 'State=Hover'
    v2.component = { variants: { State: 'Hover' }, properties: {} }
    libSet.children = [v1.id, v2.id]
    doc.nodes[libSet.id] = libSet
    doc.nodes[v1.id] = v1
    doc.nodes[v2.id] = v2
    libPage.children.push(libSet.id)

    // Normal editable stack on user page for readOnly check
    const userStack = node('frame', 0, 120, 200, 80)
    userStack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8, padding: [0, 0, 0, 0] }
    const u1 = node('rectangle', 0, 0, 40, 40)
    const u2 = node('rectangle', 48, 0, 40, 40)
    userStack.children = [u1.id, u2.id]
    doc.nodes[userStack.id] = userStack
    doc.nodes[u1.id] = u1
    doc.nodes[u2.id] = u2
    doc.pages[0].children.push(userStack.id)

    const editor = makeEditor(doc)

    // Protected-page instances cannot be detached
    for (const [pageId, instId] of [
      [libPage.id, libInstId],
      [intPage.id, intInstId],
      [auxPage.id, auxInstId],
    ] as const) {
      editor.set({ page: pageId, selection: [instId] })
      expect(canDetachSketchSymbols(editor, [instId])).toBe(false)
      detachSketchSymbols(editor, 'instance', [instId])
      expect(editor.state.doc.nodes[instId]?.instance?.componentId).toBe(comp.id)
    }

    // Protected-page stack commands & arrow plan fail closed
    editor.set({ page: libPage.id, selection: [libStack.id] })
    expect(sketchStackMenuState(editor).active).toBe(false)
    editSketchStack(editor, 'sketch-stack-vertical')
    expect(editor.state.doc.nodes[libStack.id].layout?.mode).toBe('horizontal')
    editor.set({ page: libPage.id, selection: [libChild1.id] })
    expect(sketchStackArrowPlan(editor, 'ArrowRight', false)?.size).toBe(0)

    // Protected-page multi-edit variants fail closed
    editor.set({ page: libPage.id, selection: [v1.id] })
    expect(multiEditVariantsStatus(editor).available).toBe(false)
    expect(toggleMultiEditVariants(editor)).toBe(false)
    expect(editor.state.selection).toEqual([v1.id])

    // Read-only mode blocks stack menu, edits, and arrow plan on user page
    editor.set({ page: doc.pages[0].id, selection: [userStack.id] })
    expect(sketchStackMenuState(editor).active).toBe(true)
    editor.setMutationRestriction('Read-only', 'file-readonly')
    expect(sketchStackMenuState(editor).active).toBe(false)
    editSketchStack(editor, 'sketch-stack-vertical')
    expect(editor.state.doc.nodes[userStack.id].layout?.mode).toBe('horizontal')
    editor.select([u1.id])
    expect(sketchStackArrowPlan(editor, 'ArrowRight', false)?.size).toBe(0)
  })

  test('blocks detaching a local master when any dependent instance is locked or on a protected page', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('DetachMasterLockedDependent')
    const comp = node('frame', 0, 0, 100, 40)
    comp.name = 'Card'
    comp.component = { variants: {}, properties: {} }
    doc.nodes[comp.id] = comp
    doc.pages[0].children.push(comp.id)
    const lockedInstId = Components.insertInstance(doc, comp.id, doc.pages[0].id, { x: 160, y: 0 })
    doc.nodes[lockedInstId].locked = true

    const editor = makeEditor(doc)
    editor.select([comp.id])
    let promptShown = false
    const unbind = bindSketchDetachPrompt(editor, p => {
      promptShown = true
      p.remove()
    })
    try {
      expect(canDetachSketchSymbols(editor, [comp.id])).toBe(false)
      detachSketchSymbols(editor, 'instance', [comp.id])
      expect(promptShown).toBe(false)
      expect(editor.state.doc.nodes[comp.id].component).toBeDefined()
      expect(editor.state.doc.nodes[lockedInstId].instance?.componentId).toBe(comp.id)

      // Once unlocked, detaching the master succeeds cleanly.
      editor.updateProperties([lockedInstId], { locked: false }, '切换锁定')
      expect(canDetachSketchSymbols(editor, [comp.id])).toBe(true)
      detachSketchSymbols(editor, 'instance', [comp.id])
      expect(promptShown).toBe(true)
      expect(editor.state.doc.nodes[comp.id].component).toBeUndefined()
      expect(editor.state.doc.nodes[lockedInstId].instance).toBeUndefined()
    } finally {
      unbind()
    }
  })

  test('dissolveEmptyComponentSet prunes deleted IDs from slices and re-anchors reviews preserving world position', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('DissolveSetCleanup')
    doc.schemaVersion = 39
    const set = node('section', 40, 50, 220, 120)
    set.name = 'ButtonSet'
    set.componentSet = true
    const nestedSection = node('section', 10, 15, 140, 80)
    nestedSection.name = 'EmptyGroup'
    const v1 = node('frame', 20, 25, 90, 40)
    v1.name = 'State=Default'
    v1.component = { variants: { State: 'Default' }, properties: {} }
    const keepRect = node('rectangle', 300, 0, 50, 50)
    const slice = node('slice', 0, 0, 400, 300)
    nestedSection.children = [v1.id]
    set.children = [nestedSection.id]
    doc.nodes[set.id] = set
    doc.nodes[nestedSection.id] = nestedSection
    doc.nodes[v1.id] = v1
    doc.nodes[keepRect.id] = keepRect
    doc.nodes[slice.id] = slice
    doc.pages[0].children = [set.id, keepRect.id, slice.id]
    setSliceIncludedLayerIds(doc, slice, [set.id, nestedSection.id, keepRect.id])
    doc.reviews = [
      {
        id: 'rev_comment',
        pageId: doc.pages[0].id,
        nodeId: set.id,
        kind: 'comment',
        position: { x: 12, y: 18 },
        resolved: false,
        messages: [{ id: 'm1', author: 'Designer', text: 'Check padding', createdAt: 1 }],
      },
      {
        id: 'rev_annotation',
        pageId: doc.pages[0].id,
        nodeId: set.id,
        kind: 'annotation',
        position: { x: 30, y: 40 },
        resolved: false,
        messages: [{ id: 'm2', author: 'Designer', text: 'Spec note', createdAt: 2 }],
      },
    ]

    const editor = makeEditor(doc)
    const before = editor.authoredDocument
    const commentWorldBefore = apply(worldMatrix(before, set.id, allParents(before)), { x: 12, y: 18 })
    const annWorldBefore = apply(worldMatrix(before, set.id, allParents(before)), { x: 30, y: 40 })
    editor.select([v1.id])
    const unbind = bindSketchDetachPrompt(editor, p => p.remove())
    try {
      detachSketchSymbols(editor, 'instance', [v1.id])
    } finally {
      unbind()
    }

    const after = editor.authoredDocument
    expect(after.nodes[set.id]).toBeUndefined()
    expect(after.nodes[nestedSection.id]).toBeUndefined()
    expect(readSliceIncludedLayerIds(after, after.nodes[slice.id])).toEqual([keepRect.id])

    const commentAfter = after.reviews?.find(r => r.id === 'rev_comment')
    const annAfter = after.reviews?.find(r => r.id === 'rev_annotation')
    expect(commentAfter?.nodeId).toBe(v1.id)
    expect(annAfter?.nodeId).toBe(v1.id)
    const afterParents = allParents(after)
    const commentWorldAfter = apply(worldMatrix(after, v1.id, afterParents), commentAfter ? commentAfter.position : { x: 0, y: 0 })
    const annWorldAfter = apply(worldMatrix(after, v1.id, afterParents), annAfter ? annAfter.position : { x: 0, y: 0 })
    expect(commentWorldAfter.x).toBeCloseTo(commentWorldBefore.x, 6)
    expect(commentWorldAfter.y).toBeCloseTo(commentWorldBefore.y, 6)
    expect(annWorldAfter.x).toBeCloseTo(annWorldBefore.x, 6)
    expect(annWorldAfter.y).toBeCloseTo(annWorldBefore.y, 6)

    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
  })
})

// ============================================================================
// #7462 — Full CSS Grid Shift+Arrow, rotated grid drag preview, mixed stack menu
// ============================================================================
describe('#7462 CSS Grid Shift+Arrow edge jump, rotated grid drag preview, and heterogeneous stack menu state', () => {
  test('full 3x2 CSS Grid Shift+Arrow jumps within current row/column without throwing cells across rows', () => {
    const doc = blank('FullGrid3x2')
    doc.schemaVersion = 38
    const grid = node('frame', 0, 0, 320, 220)
    grid.layout = { ...defaultLayout(), mode: 'grid', columns: 3, gap: 10, lineGap: 10, padding: [0, 0, 0, 0] }
    const labels = ['A', 'B', 'C', 'D', 'E', 'F'] as const
    const cells = labels.map(label => {
      const cell = node('rectangle', 0, 0, 100, 100)
      cell.name = label
      return cell
    })
    const [A, B, C, D, E, F] = cells.map(c => c.id)
    grid.children = [A, B, C, D, E, F]
    doc.nodes = Object.fromEntries([[grid.id, grid], ...cells.map(c => [c.id, c] as const)])
    doc.pages[0].children = [grid.id]

    const editor = makeEditor(doc)

    // B (row 1, col 2) + Shift+ArrowRight -> end of row 1: [A, C, B, D, E, F]
    editor.select([B])
    const bRight = sketchStackArrowPlan(editor, 'ArrowRight', true)
    expect(bRight?.get(grid.id)).toEqual([A, C, B, D, E, F])
    expect(bRight?.placements?.size ?? 0).toBe(0)

    // E (row 2, col 2) + Shift+ArrowLeft -> start of row 2: [A, B, C, E, D, F]
    editor.select([E])
    const eLeft = sketchStackArrowPlan(editor, 'ArrowLeft', true)
    expect(eLeft?.get(grid.id)).toEqual([A, B, C, E, D, F])
    expect(eLeft?.placements?.size ?? 0).toBe(0)

    // A (row 1, col 1) + Shift+ArrowDown -> bottom of col 1: [D, B, C, A, E, F]
    editor.select([A])
    const aDown = sketchStackArrowPlan(editor, 'ArrowDown', true)
    expect(aDown?.get(grid.id)).toEqual([D, B, C, A, E, F])
    expect(aDown?.placements?.size ?? 0).toBe(0)

    // A (row 1, col 1) + Shift+ArrowRight -> end of row 1: [B, C, A, D, E, F]
    const aRight = sketchStackArrowPlan(editor, 'ArrowRight', true)
    expect(aRight?.get(grid.id)).toEqual([B, C, A, D, E, F])

    // A (row 1, col 1) + Shift+ArrowLeft -> already at row start, no-op
    expect(sketchStackArrowPlan(editor, 'ArrowLeft', true)?.size).toBe(0)

    // Apply & undo preserves layout
    const before = editor.authoredDocument
    const applyResult = editor.change('Grid Shift+Right', draft => { if (bRight) applySketchStackArrowPlan(draft, bRight) })
    expect(applyResult.status, applyResult.status === 'rejected' ? applyResult.message : '').toBe('committed')
    expect(editor.state.doc.nodes[grid.id].children).toEqual([A, C, B, D, E, F])
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
  })

  test('gridDragPreview computes rotated child geometric center via node.transform', () => {
    const doc = blank('RotatedGridDrag')
    doc.schemaVersion = 38
    const grid = node('frame', 0, 0, 300, 200)
    grid.layout = { ...defaultLayout(), mode: 'grid', columns: 3, gap: 0, lineGap: 0, padding: [0, 0, 0, 0] }
    // 160x40 child rotated 90 deg CW: visual box x=0..40, y=0..160, geometric center (20, 80) in Col 1 Row 1
    const rotated = node('rectangle', 0, 0, 160, 40)
    rotated.transform = [0, 1, -1, 0, 40, 0]
    grid.children = [rotated.id]
    doc.nodes[grid.id] = grid
    doc.nodes[rotated.id] = rotated
    doc.pages[0].children = [grid.id]

    // Dragging into adjacent Col 2 (x=150, y=80) produces valid placement preview in Col 2 Row 1
    const moveCol2 = gridDragPreview(doc, grid.id, rotated.id, { x: 150, y: 80 })
    expect(moveCol2?.doc).not.toBeNull()
    expect(moveCol2?.doc?.nodes[rotated.id]?.sizing?.columnStart).toBe(2)
    expect(moveCol2?.doc?.nodes[rotated.id]?.sizing?.rowStart).toBe(1)

    // Hovering within its own Col 1 (x=50, y=80) stays a no-op without writing explicit placement
    const stayCol1 = gridDragPreview(doc, grid.id, rotated.id, { x: 50, y: 80 })
    expect(stayCol1?.doc).toBeNull()
  })

  test('sketchStackMenuState returns undefined for mixed fields across heterogeneous multi-selected stacks', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('MixedStacks')
    doc.schemaVersion = 38
    const hStack = node('frame', 0, 0, 200, 80)
    hStack.layout = {
      ...defaultLayout(),
      mode: 'horizontal',
      justify: 'start',
      align: 'center',
      wrap: true,
      bordersAffectLayout: true,
      stackingOrder: 'first-on-top',
    }
    const vStack = node('frame', 240, 0, 120, 200)
    vStack.layout = {
      ...defaultLayout(),
      mode: 'vertical',
      justify: 'end',
      align: 'center',
      wrap: false,
      bordersAffectLayout: false,
      stackingOrder: 'last-on-top',
    }
    doc.nodes[hStack.id] = hStack
    doc.nodes[vStack.id] = vStack
    doc.pages[0].children = [hStack.id, vStack.id]

    const editor = makeEditor(doc)
    editor.select([hStack.id, vStack.id])
    const state = sketchStackMenuState(editor)
    expect(state.active).toBe(true)
    expect(state.direction).toBeUndefined()
    expect(state.justify).toBeUndefined()
    expect(state.align).toBe('center')
    expect(state.wrap).toBeUndefined()
    expect(state.includeBorders).toBeUndefined()
    expect(state.layering).toBeUndefined()
  })
})

// ============================================================================
// #7472 — Eyedropper color variables & color variable binding
// ============================================================================
describe('#7472 Eyedropper color variables and useColorVariableBinding', () => {
  function extendedCollectionDoc() {
    const doc = blank('ExtendedVars7472')
    doc.schemaVersion = 39
    const sys = (doc.designSystem = emptySystem())
    sys.collections.col_base = { name: 'Primitives', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.collections.col_brand = {
      name: 'Brand',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
      extendsCollectionId: 'col_base',
      overrides: {
        var_primary: { Dark: '#14532d' },
      },
    }
    sys.activeModes = { col_base: 'Light', col_brand: 'Light' }
    sys.variables.var_primary = {
      name: 'Primary',
      collection: 'col_base',
      kind: 'color',
      values: { Light: '#2563eb', Dark: '#1e3a8a' },
    }
    sys.styles.st_fill = { kind: 'paint', name: 'Fill Style', value: [paint('#999999')] }
    sys.styles.st_eff = { kind: 'effect', name: 'Effect Style', value: [] }
    return doc
  }

  test('sampleColorVariableAt resolves extended collection overrides and updateVariable writes extended override without clobbering base Light mode', () => {
    const doc = extendedCollectionDoc()
    const rect = node('rectangle', 10, 10, 100, 100)
    rect.fills = [paint('#2563eb')]
    rect.bindings = { 'fills.0.color': 'var_primary' }
    rect.variableModes = { col_brand: 'Dark' }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = makeEditor(doc)
    const host = document.createElement('div')
    host.getBoundingClientRect = () => ({
      x: 0, y: 0, left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400,
      toJSON: () => ({}),
    })
    const sampled = sampleColorVariableAt(editor, host, 50, 50)
    expect(sampled?.id).toBe('var_primary')
    expect(sampled?.color).toBe('#14532d')

    const hook = renderColorBindingHook({ editor, nodeId: rect.id, path: 'fills.0.color' })
    const upd = hook.get()?.updateVariable('#ff00ff')
    expect(upd?.ok).toBe(true)
    const sysAfter = editor.state.doc.designSystem
    expect(sysAfter?.collections.col_brand.overrides?.var_primary?.Dark).toBe('#ff00ff')
    expect(sysAfter?.variables.var_primary.values.Light).toBe('#2563eb')
    expect(sysAfter?.variables.var_primary.values.Dark).toBe('#1e3a8a')
  })

  test('applySampledVariableToNode enforces ancestor lock/protected page and only marks sketchLayerStyleOverridden for Sketch fills style', () => {
    const doc = extendedCollectionDoc()
    const { libPage } = addProtectedPages(doc)

    const lockedGroup = node('group', 0, 0, 100, 100)
    lockedGroup.locked = true
    const childInLocked = node('rectangle', 0, 0, 60, 60)
    childInLocked.fills = [paint('#aaaaaa')]
    lockedGroup.children = [childInLocked.id]

    const effOnly = node('rectangle', 120, 0, 60, 60)
    effOnly.fills = [paint('#aaaaaa')]
    effOnly.styleRefs = { effects: 'st_eff' }

    const figStyled = node('rectangle', 200, 0, 60, 60)
    figStyled.fills = [paint('#aaaaaa')]
    figStyled.styleRefs = { fills: 'st_fill' }

    const sketchStyled = node('rectangle', 280, 0, 60, 60)
    sketchStyled.fills = [paint('#aaaaaa')]
    sketchStyled.styleRefs = { fills: 'st_fill' }

    const libRect = node('rectangle', 0, 0, 60, 60)
    libRect.fills = [paint('#aaaaaa')]

    for (const item of [lockedGroup, childInLocked, effOnly, figStyled, sketchStyled, libRect]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [lockedGroup.id, effOnly.id, figStyled.id, sketchStyled.id]
    libPage.children.push(libRect.id)

    const editor = makeEditor(doc)

    // Figma mode: locked parent child blocked, protected page blocked, fill-styled node does NOT get sketchLayerStyleOverridden
    interfacePreference.set({ uiMode: 'figma' })
    const figRes = editor.change('Apply sampled in Figma', draft => {
      expect(applySampledVariableToNode(draft.nodes[childInLocked.id], 'var_primary', '#2563eb', 'fill', null, draft)).toBe(false)
      expect(applySampledVariableToNode(draft.nodes[libRect.id], 'var_primary', '#2563eb', 'fill', null, draft)).toBe(false)
      expect(applySampledVariableToNode(draft.nodes[figStyled.id], 'var_primary', '#2563eb', 'fill', null, draft)).toBe(true)
    })
    expect(figRes.status, figRes.status === 'rejected' ? figRes.message : '').toBe('committed')
    expect(editor.state.doc.nodes[childInLocked.id].bindings).toBeUndefined()
    expect(editor.state.doc.nodes[libRect.id].bindings).toBeUndefined()
    expect(editor.state.doc.nodes[figStyled.id].styleRefs).toBeUndefined()
    expect(editor.state.doc.nodes[figStyled.id].sketchLayerStyleOverridden).toBeUndefined()

    // Sketch mode: effects-only style does NOT set sketchLayerStyleOverridden; fills style DOES set it
    interfacePreference.set({ uiMode: 'sketch' })
    const sketchRes = editor.change('Apply sampled in Sketch', draft => {
      expect(applySampledVariableToNode(draft.nodes[effOnly.id], 'var_primary', '#2563eb', 'fill', null, draft)).toBe(true)
      expect(applySampledVariableToNode(draft.nodes[sketchStyled.id], 'var_primary', '#2563eb', 'fill', null, draft)).toBe(true)
    })
    expect(sketchRes.status, sketchRes.status === 'rejected' ? sketchRes.message : '').toBe('committed')
    expect(editor.state.doc.nodes[effOnly.id].styleRefs?.effects).toBe('st_eff')
    expect(editor.state.doc.nodes[effOnly.id].sketchLayerStyleOverridden).toBeUndefined()
    expect(editor.state.doc.nodes[sketchStyled.id].styleRefs).toEqual({ fills: 'st_fill' })
    expect(editor.state.doc.nodes[sketchStyled.id].sketchLayerStyleOverridden).toBe(true)
  })

  test('useColorVariableBinding blocks protected pages and createSketchVariable fails closed on locked nodes/groups and invalid paths', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = extendedCollectionDoc()
    const { libPage } = addProtectedPages(doc)

    const libRect = node('rectangle', 0, 0, 50, 50)
    libRect.fills = [paint('#111111')]
    const lockedRect = node('rectangle', 0, 0, 50, 50)
    lockedRect.locked = true
    lockedRect.fills = [paint('#111111')]
    const lockedParent = node('group', 80, 0, 50, 50)
    lockedParent.locked = true
    const lockedChild = node('rectangle', 0, 0, 50, 50)
    lockedChild.fills = [paint('#111111')]
    lockedParent.children = [lockedChild.id]
    const openRect = node('rectangle', 160, 0, 50, 50)
    openRect.fills = [paint('#111111')]

    for (const item of [libRect, lockedRect, lockedParent, lockedChild, openRect]) doc.nodes[item.id] = item
    doc.pages[0].children = [lockedRect.id, lockedParent.id, openRect.id]
    libPage.children.push(libRect.id)

    const editor = makeEditor(doc)
    const initialVarCount = Object.keys(editor.state.doc.designSystem?.variables ?? {}).length

    // Protected library page bindVariable rejected
    const libHook = renderColorBindingHook({ editor, nodeId: libRect.id, path: 'fills.0.color' })
    expect(libHook.get()?.canBind).toBe(false)
    expect(libHook.get()?.bindVariable('var_primary').ok).toBe(false)
    expect(editor.state.doc.nodes[libRect.id].bindings).toBeUndefined()

    // Direct locked node createSketchVariable fails closed without orphan swatch or binding
    const lockedHook = renderColorBindingHook({ editor, nodeId: lockedRect.id, path: 'fills.0.color' })
    expect(lockedHook.get()?.createSketchVariable('Locked Swatch', '#ff0000').ok).toBe(false)
    expect(editor.state.doc.nodes[lockedRect.id].bindings).toBeUndefined()

    // Locked parent child createSketchVariable fails closed
    const childHook = renderColorBindingHook({ editor, nodeId: lockedChild.id, path: 'fills.0.color' })
    expect(childHook.get()?.createSketchVariable('Locked Child Swatch', '#00ff00').ok).toBe(false)
    expect(editor.state.doc.nodes[lockedChild.id].bindings).toBeUndefined()

    // Invalid binding path (fill index 9 does not exist) fails closed atomically with no orphan variable
    const badPathHook = renderColorBindingHook({ editor, nodeId: openRect.id, path: 'fills.9.color' })
    expect(badPathHook.get()?.createSketchVariable('Bad Path Swatch', '#0000ff').ok).toBe(false)
    expect(editor.state.doc.nodes[openRect.id].bindings).toBeUndefined()
    expect(Object.keys(editor.state.doc.designSystem?.variables ?? {}).length).toBe(initialVarCount)
  })
})

// ============================================================================
// #7471 — Boolean subpath ops, vector vertex K-scale, vector fill rule
// ============================================================================
describe('#7471 Boolean subpath ops, vector vertex K-scale, and vector fill rule', () => {
  test('all three vector modules fail closed on protected pages', () => {
    const doc = blank('ProtectedVectors7471')
    const { libPage } = addProtectedPages(doc)

    const libBool = node('vector', 0, 0, 100, 100)
    libBool.booleanOperation = 'union'
    const libOp1 = node('rectangle', 0, 0, 60, 60)
    const libOp2 = node('ellipse', 20, 20, 60, 60)
    libBool.children = [libOp1.id, libOp2.id]

    const libVec = node('vector', 150, 0, 100, 100)
    libVec.network = closedRectNetwork(100, 100, 'nonzero')

    for (const item of [libBool, libOp1, libOp2, libVec]) doc.nodes[item.id] = item
    libPage.children.push(libBool.id, libVec.id)

    const editor = makeEditor(doc)
    editor.set({ page: libPage.id, selection: [libOp2.id] })
    expect(canEditBooleanOperandOperation(editor.state.doc, libOp2.id)).toBe(false)
    expect(setBooleanOperandOperation(editor, libOp2.id, 'subtract')).toBe(false)
    expect(editor.state.doc.nodes[libOp2.id].booleanOperandOperation).toBeUndefined()

    editor.set({
      page: libPage.id,
      selection: [libVec.id],
      tool: 'scale',
      vectorEditLatched: true,
      editingVertices: ['v0', 'v1', 'v2', 'v3'],
    })
    expect(selectedVectorScaleFrame(editor.state.doc, [libVec.id], editor.state.editingVertices, null)).toBeNull()
    expect(scaleSelectedVectorVertices(editor, 2)).toBe(false)
    expect(editor.state.doc.nodes[libVec.id].width).toBe(100)

    expect(canSetSelectionFillRule(editor)).toBe(false)
    expect(setSelectionFillRule(editor, 'evenodd')).toBe(false)
    expect(editor.state.doc.nodes[libVec.id].network?.fillRule).toBe('nonzero')
  })

  test('scaleSelectedVectorVertices unbinds width/height variables, rebases animations, and updates repeat.pivot', () => {
    const doc = blank('VectorVertexScale7471')
    doc.schemaVersion = 15
    const sys = (doc.designSystem = emptySystem())
    sys.collections.dims = { name: 'Dims', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.dims = 'Default'
    sys.variables.var_w = { name: 'W', collection: 'dims', kind: 'number', values: { Default: 100 } }
    sys.variables.var_h = { name: 'H', collection: 'dims', kind: 'number', values: { Default: 100 } }

    const vec = node('vector', 100, 100, 100, 100)
    vec.network = closedRectNetwork(100, 100)
    vec.bindings = { width: 'var_w', height: 'var_h' }
    vec.repeat = {
      count: 2,
      translation: { x: 120, y: 0 },
      pivot: { x: 100, y: 100 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]
    doc.animations = [createClip(doc, doc.pages[0].id, [vec.id])]

    const editor = makeEditor(doc)
    const before = editor.authoredDocument
    editor.set({
      selection: [vec.id],
      tool: 'scale',
      vectorEditLatched: true,
      editingVertices: ['v0', 'v1', 'v2', 'v3'],
    })

    expect(scaleSelectedVectorVertices(editor, 2, 4)).toBe(true)
    const afterVec = editor.state.doc.nodes[vec.id]
    expect([afterVec.transform[4], afterVec.transform[5], afterVec.width, afterVec.height]).toEqual([50, 50, 200, 200])
    expect(afterVec.bindings).toBeUndefined()
    expect(afterVec.repeat?.pivot).toEqual({ x: 50, y: 50 })

    const kf0 = editor.state.doc.animations?.[0]?.tracks[0]?.keyframes[0]
    expect(kf0?.value.transform[4]).toBeCloseTo(50, 6)
    expect(kf0?.value.transform[5]).toBeCloseTo(50, 6)
    expect(kf0?.value.width).toBeCloseTo(200, 6)
    expect(kf0?.value.height).toBeCloseTo(200, 6)

    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
  })

  test('vector-fill-rule rejects mixed locked/unlocked selections atomically and checks editor.readOnly', () => {
    const doc = blank('FillRule7471')
    const lockedVec = node('vector', 0, 0, 80, 80)
    lockedVec.locked = true
    lockedVec.network = closedRectNetwork(80, 80, 'nonzero')
    const openVec = node('vector', 120, 0, 80, 80)
    openVec.network = closedRectNetwork(80, 80, 'nonzero')
    doc.nodes[lockedVec.id] = lockedVec
    doc.nodes[openVec.id] = openVec
    doc.pages[0].children = [lockedVec.id, openVec.id]

    const editor = makeEditor(doc)
    editor.select([lockedVec.id, openVec.id])
    const mixedState = selectionFillRuleState(editor.state.doc, [lockedVec.id, openVec.id], editor.parentMap())
    expect(mixedState.eligibleIds).toEqual([lockedVec.id, openVec.id])
    expect(mixedState.unlockedIds).toEqual([])
    expect(canSetSelectionFillRule(editor)).toBe(false)
    expect(setSelectionFillRule(editor, 'evenodd')).toBe(false)
    expect(editor.state.doc.nodes[lockedVec.id].network?.fillRule).toBe('nonzero')
    expect(editor.state.doc.nodes[openVec.id].network?.fillRule).toBe('nonzero')

    // Read-only mode blocks canSetSelectionFillRule even on unlocked vector
    editor.select([openVec.id])
    expect(canSetSelectionFillRule(editor)).toBe(true)
    editor.setMutationRestriction('Read-only', 'file-readonly')
    expect(canSetSelectionFillRule(editor)).toBe(false)
    expect(setSelectionFillRule(editor, 'evenodd')).toBe(false)
    expect(editor.state.doc.nodes[openVec.id].network?.fillRule).toBe('nonzero')
  })

  test('canEditBooleanOperandOperation allows authored boolean shapes inside component slotContents while blocking inherited sublayers', () => {
    const doc = blank('SlotBoolean7471')
    doc.schemaVersion = 39

    const master = node('frame', 0, 0, 240, 200)
    master.name = 'CardMaster'
    master.component = { variants: {}, properties: {} }
    const slotHost = node('frame', 10, 10, 100, 100)
    slotHost.name = 'SlotBody'
    const inheritedBool = node('vector', 120, 10, 80, 80)
    inheritedBool.booleanOperation = 'union'
    const inheritedOp1 = node('rectangle', 0, 0, 50, 50)
    const inheritedOp2 = node('ellipse', 20, 20, 50, 50)
    inheritedBool.children = [inheritedOp1.id, inheritedOp2.id]
    master.children = [slotHost.id, inheritedBool.id]

    const authoredBool = node('vector', 0, 0, 80, 80)
    authoredBool.booleanOperation = 'union'
    const authoredOp1 = node('rectangle', 0, 0, 50, 50)
    const authoredOp2 = node('ellipse', 20, 20, 50, 50)
    authoredBool.children = [authoredOp1.id, authoredOp2.id]

    for (const item of [master, slotHost, inheritedBool, inheritedOp1, inheritedOp2, authoredBool, authoredOp1, authoredOp2]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [master.id, authoredBool.id]
    Components.stampKeys(doc, master.id)
    declareSlot(doc, slotHost.id, 'Body', 'slot_body')
    const instId = Components.insertInstance(doc, master.id, doc.pages[0].id, { x: 300, y: 0 })
    assignSlot(doc, instId, 'slot_body', [authoredBool.id])

    const editor = makeEditor(doc)
    // User-authored boolean operand inside slotContents is editable!
    expect(canEditBooleanOperandOperation(editor.state.doc, authoredOp2.id, editor.parentMap())).toBe(true)
    expect(setBooleanOperandOperation(editor, authoredOp2.id, 'subtract')).toBe(true)
    expect(editor.state.doc.nodes[authoredOp2.id].booleanOperandOperation).toBe('subtract')

    // Inherited boolean operand inside the same instance remains blocked!
    const materializedInheritedOp2 = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.instanceOrigin.source === inheritedOp2.id,
    )
    expect(materializedInheritedOp2).toBeDefined()
    if (materializedInheritedOp2) {
      expect(canEditBooleanOperandOperation(editor.state.doc, materializedInheritedOp2.id, editor.parentMap())).toBe(false)
      expect(setBooleanOperandOperation(editor, materializedInheritedOp2.id, 'subtract')).toBe(false)
    }
  })
})

// ============================================================================
// #7470 — Pixel alignment & fit frame to content
// ============================================================================
describe('#7470 Pixel alignment and fit frame to content', () => {
  test('blocks pixel alignment and fit frame content on protected pages', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('ProtectedPixelFit7470')
    const { libPage } = addProtectedPages(doc)

    const libRect = node('rectangle', 10.4, 40.6, 50.4, 40.6)
    const libFrame = node('frame', 100, 100, 300, 200)
    const libChild = node('rectangle', 20, 30, 50, 40)
    libFrame.children = [libChild.id]
    for (const item of [libRect, libFrame, libChild]) doc.nodes[item.id] = item
    libPage.children.push(libRect.id, libFrame.id)

    const editor = makeEditor(doc)
    editor.set({ page: libPage.id, selection: [libRect.id] })
    roundSelectionToPixels(editor)
    fitSelectionToPixelBounds(editor)
    expect(editor.state.doc.nodes[libRect.id].transform.slice(4)).toEqual([10.4, 40.6])

    editor.set({ page: libPage.id, selection: [libFrame.id] })
    executeFitFrameContent(editor, editor.state.doc, lockedSelectionIds)
    expect([editor.state.doc.nodes[libFrame.id].width, editor.state.doc.nodes[libFrame.id].height]).toEqual([300, 200])
  })

  test('roundSelectionToPixels updates vector width/height, unbinds dimension variables, and rebases node animations', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('PixelVectorAndAnim7470')
    doc.schemaVersion = 15
    const sys = (doc.designSystem = emptySystem())
    sys.collections.dims = { name: 'Dims', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.dims = 'Default'
    sys.variables.var_w = { name: 'W', collection: 'dims', kind: 'number', values: { Default: 100.4 } }
    sys.variables.var_h = { name: 'H', collection: 'dims', kind: 'number', values: { Default: 50.6 } }

    const vec = node('vector', 10.4, 20.6, 100.4, 50.6)
    vec.network = closedRectNetwork(100.4, 50.6)
    vec.bindings = { width: 'var_w', height: 'var_h' }

    const animRect = node('rectangle', 10.4, 100.6, 50.4, 40.6)
    doc.nodes[vec.id] = vec
    doc.nodes[animRect.id] = animRect
    doc.pages[0].children = [vec.id, animRect.id]
    doc.animations = [createClip(doc, doc.pages[0].id, [animRect.id])]

    const editor = makeEditor(doc)
    editor.select([vec.id])
    roundSelectionToPixels(editor)
    const vecAfter = editor.state.doc.nodes[vec.id]
    expect(vecAfter.network?.vertices.map(v => [v.x, v.y])).toEqual([[0, 0], [100, 0], [100, 51], [0, 51]])
    expect([vecAfter.width, vecAfter.height]).toEqual([100, 51])
    expect(vecAfter.bindings).toBeUndefined()

    const beforeAnim = editor.authoredDocument
    editor.select([animRect.id])
    roundSelectionToPixels(editor)
    const rectAfter = editor.state.doc.nodes[animRect.id]
    expect([rectAfter.transform[4], rectAfter.transform[5], rectAfter.width, rectAfter.height]).toEqual([10, 101, 50, 41])
    const kf0 = editor.state.doc.animations?.[0]?.tracks[0]?.keyframes[0]
    expect(kf0?.value.transform[4]).toBeCloseTo(10, 6)
    expect(kf0?.value.transform[5]).toBeCloseTo(101, 6)
    expect(kf0?.value.width).toBeCloseTo(50, 6)
    expect(kf0?.value.height).toBeCloseTo(41, 6)

    editor.undo()
    expect(editor.authoredDocument).toEqual(beforeAnim)
  })

  test('executeFitFrameContent rebases both frame own animation track and Smart Layout component instance own animation track', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('FitFrameAndSmartLayoutAnim7470')
    doc.schemaVersion = 15

    // 1. Ordinary frame with both frame and child animated
    const frame = node('frame', 100, 100, 300, 200)
    const child = node('rectangle', 40, 30, 80, 60)
    frame.children = [child.id]

    // 2. Right-anchored Smart Layout component master + animated instance
    const master = node('frame', 0, 0, 200, 100)
    master.component = { variants: {}, properties: {} }
    const inner = node('rectangle', 10, 10, 80, 40)
    master.children = [inner.id]

    for (const item of [frame, child, master, inner]) doc.nodes[item.id] = item
    doc.pages[0].children = [frame.id, master.id]
    setSketchNodeBinding(
      doc,
      master,
      'sketchSmartLayout',
      JSON.stringify({ axis: 0, anchor: 2, leading: 10, trailing: 10 }),
    )
    Components.stampKeys(doc, master.id)
    const slInstId = Components.insertInstance(doc, master.id, doc.pages[0].id, { x: 500, y: 200 })

    doc.animations = [createClip(doc, doc.pages[0].id, [frame.id, child.id, slInstId])]

    const editor = makeEditor(doc)

    // Fit ordinary frame -> rebases BOTH frame kf0 and child kf0
    editor.select([frame.id])
    executeFitFrameContent(editor, editor.state.doc, lockedSelectionIds)
    const frameAfter = editor.state.doc.nodes[frame.id]
    expect([frameAfter.transform[4], frameAfter.transform[5], frameAfter.width, frameAfter.height]).toEqual([140, 130, 80, 60])
    const frameTrack = editor.state.doc.animations?.[0]?.tracks.find(t => t.nodeId === frame.id)
    const childTrack = editor.state.doc.animations?.[0]?.tracks.find(t => t.nodeId === child.id)
    expect(frameTrack?.keyframes[0]?.value.transform[4]).toBeCloseTo(140, 6)
    expect(frameTrack?.keyframes[0]?.value.transform[5]).toBeCloseTo(130, 6)
    expect(frameTrack?.keyframes[0]?.value.width).toBeCloseTo(80, 6)
    expect(frameTrack?.keyframes[0]?.value.height).toBeCloseTo(60, 6)
    expect(childTrack?.keyframes[0]?.value.transform[4]).toBeCloseTo(0, 6)
    expect(childTrack?.keyframes[0]?.value.transform[5]).toBeCloseTo(0, 6)

    // Fit right-anchored Smart Layout instance -> width shrinks 200 -> 100, X shifts 500 -> 600, and instance kf0 rebases
    editor.select([slInstId])
    executeFitFrameContent(editor, editor.state.doc, lockedSelectionIds)
    const instAfter = editor.state.doc.nodes[slInstId]
    expect(instAfter.width).toBeCloseTo(100, 6)
    expect(instAfter.transform[4]).toBeCloseTo(600, 6)
    expect(instAfter.transform[5]).toBeCloseTo(200, 6)
    const instTrack = editor.state.doc.animations?.[0]?.tracks.find(t => t.nodeId === slInstId)
    expect(instTrack?.keyframes[0]?.value.transform[4]).toBeCloseTo(600, 6)
    expect(instTrack?.keyframes[0]?.value.transform[5]).toBeCloseTo(200, 6)
    expect(instTrack?.keyframes[0]?.value.width).toBeCloseTo(100, 6)
  })
})
