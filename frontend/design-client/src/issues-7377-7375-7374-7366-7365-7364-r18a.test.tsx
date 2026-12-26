// @vitest-environment jsdom
// Comprehensive regression suite for Round-18 P1 issues:
// #7377 (Figma Mod+Shift+S / Save Copy vs Convert to Slot collision),
// #7374 & #7366 (Restore Main Component nested instances & componentVariants.* bindings),
// #7365 (Reset Slot single animation rebase & recursive descendant lock guard),
// #7375 & #7364 (Combined Shape booleanOperandOperation create/reorder/reparent/Inspector/flatten/outline/ungroup).
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { pose } from './animation'
import {
  canEditBooleanOperandOperation,
  effectiveBooleanOperandOperation,
  setBooleanOperandOperation,
} from './boolean-subpath-ops'
import { canResetSlot, resetSelectionSlot } from './component-slot-commands'
import { assignSlot, declareSlot } from './component-slots'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { resolveEditorShortcut } from './editor-shortcuts'
import {
  canRestoreMainComponent,
  restoreMainComponentInDoc,
  restoreSelectionMainComponent,
} from './figma-object-commands'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import {
  blank,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { shortcutConflictCommand } from './shortcut-customization'
import { shortcutLabel, type ShortcutContext } from './shortcut-profiles'
import { setSketchNodeBinding } from './sketch-node-bindings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
let root: Root | undefined
let mount: HTMLDivElement | undefined

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function renderRgba(doc: DesignDocument, width = 200, height = 200): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id,
      width,
      height,
      view: { x: 0, y: 0, zoom: 1 },
      transparent: true,
      grid: false,
      rasterProfile: 'figma',
    }))
  } finally {
    engine.free()
  }
}

function pixelAt(rgba: Uint8Array, x: number, y: number, width = 200): [number, number, number, number] {
  const offset = (y * width + x) * 4
  return [rgba[offset], rgba[offset + 1], rgba[offset + 2], rgba[offset + 3]]
}

function networkContours(n: DesignNode): { verts: number; minX: number; minY: number; maxX: number; maxY: number }[] {
  const net = n.network
  if (!net || !net.vertices.length || !net.edges.length) return []
  const byId = new Map(net.vertices.map(v => [v.id, v]))
  const adj = new Map<string, string[]>()
  for (const e of net.edges) {
    const a = adj.get(e.from) ?? []
    a.push(e.to)
    adj.set(e.from, a)
    const b = adj.get(e.to) ?? []
    b.push(e.from)
    adj.set(e.to, b)
  }
  const seen = new Set<string>()
  const out: { verts: number; minX: number; minY: number; maxX: number; maxY: number }[] = []
  for (const v of net.vertices) {
    if (seen.has(v.id)) continue
    const stack = [v.id]
    const comp: string[] = []
    while (stack.length) {
      const id = stack.pop()
      if (!id || seen.has(id)) continue
      seen.add(id)
      comp.push(id)
      for (const nxt of adj.get(id) ?? []) stack.push(nxt)
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const id of comp) {
      const pt = byId.get(id)
      if (!pt) continue
      const wx = n.transform[0] * pt.x + n.transform[2] * pt.y + n.transform[4]
      const wy = n.transform[1] * pt.x + n.transform[3] * pt.y + n.transform[5]
      if (wx < minX) minX = wx
      if (wy < minY) minY = wy
      if (wx > maxX) maxX = wx
      if (wy > maxY) maxY = wy
    }
    out.push({ verts: comp.length, minX, minY, maxX, maxY })
  }
  return out
}

function keyEvent(value: string, overrides: Record<string, unknown> = {}) {
  return {
    key: value,
    code: value.length === 1 && /[a-z]/i.test(value) ? `Key${value.toUpperCase()}` : value,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    ...overrides,
  }
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) {
    const active = root
    await act(async () => active.unmount())
  }
  root = undefined
  mount?.remove()
  mount = undefined
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('#7377: Figma Mod+Shift+S uniquely belongs to Convert to Slot without colliding with Save Copy', () => {
  const macFigma: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
  const winFigma: ShortcutContext = { profile: 'figma-like', platform: 'windows', desktop: true, uiMode: 'figma' }
  const macSketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }

  test('shortcut customization maps Mod+Shift+S uniquely to convert-to-slot in Figma and preserves save-as in Sketch', () => {
    expect(shortcutLabel('convert-to-slot', macFigma)).toBe('⇧⌘S')
    expect(shortcutLabel('convert-to-slot', winFigma)).toBe('Ctrl+Shift+S')
    expect(shortcutLabel('convert-to-slot', macSketch)).toBeUndefined()

    // In Figma mode, convert-to-slot does NOT conflict with its own Mod+Shift+S default,
    // and any other command trying to bind Mod+Shift+S conflicts with convert-to-slot (not save-as).
    expect(shortcutConflictCommand('Mod+Shift+S', 'convert-to-slot', macFigma)).toBeUndefined()
    expect(shortcutConflictCommand('Mod+Shift+S', 'convert-to-slot', winFigma)).toBeUndefined()
    expect(shortcutConflictCommand('Mod+Shift+S', 'group', macFigma)).toBe('convert-to-slot')
    expect(shortcutConflictCommand('Mod+Shift+S', 'group', winFigma)).toBe('convert-to-slot')

    // In Sketch mode, Mod+Shift+S remains reserved for save-as / duplicate-document.
    expect(shortcutConflictCommand('Mod+Shift+S', 'group', macSketch)).toBe('save-as')
  })

  test('resolveEditorShortcut resolves Mod+Shift+S only inside a qualifying component container', () => {
    const doc = blank('Slot shortcut')
    const main = node('frame', 0, 0, 200, 120)
    main.component = { variants: {}, properties: {} }
    main.componentKey = '$root'
    const inner = node('frame', 10, 10, 100, 60)
    inner.componentKey = 'inner'
    main.children = [inner.id]
    const outside = node('frame', 240, 0, 120, 80)
    doc.nodes = { [main.id]: main, [inner.id]: inner, [outside.id]: outside }
    doc.pages[0].children = [main.id, outside.id]
    const editor = makeEditor(doc)

    editor.select([inner.id])
    expect(resolveEditorShortcut(editor, keyEvent('S', { metaKey: true, shiftKey: true }), macFigma)?.command).toBe('convert-to-slot')
    editor.select([outside.id])
    expect(resolveEditorShortcut(editor, keyEvent('S', { metaKey: true, shiftKey: true }), macFigma)).toBeNull()
  })
})

describe('#7374 & #7366: Restore Main Component with nested instances and componentVariants.* bindings', () => {
  test('#7374: recreate-missing preserves nested component instances without stripping instanceOrigin into authored children', () => {
    for (const dotOwnedByNested of [false, true]) {
      const doc = blank('Orphan Nested')
      doc.schemaVersion = 15
      const icon = node('frame', 0, 0, 24, 24)
      icon.name = 'Icon'
      icon.component = { variants: {}, properties: {} }
      icon.componentKey = '$root'
      const iconDot = node('ellipse', 4, 4, 16, 16)
      iconDot.name = 'Dot'
      iconDot.componentKey = 'dot'
      icon.children = [iconDot.id]

      const outerInst = node('frame', 80, 40, 180, 80)
      outerInst.name = 'Orphan Card'
      outerInst.instance = {
        componentId: '00000000-0000-4000-8000-000000009999',
        overrides: {},
        propertyValues: {},
      }
      const nestedInst = node('frame', 12, 12, 24, 24)
      nestedInst.name = 'Nested Icon'
      nestedInst.instance = { componentId: icon.id, overrides: {}, propertyValues: {} }
      nestedInst.instanceOrigin = { owner: outerInst.id, key: 'nested-icon', source: 'missing-nested' }

      const materializedDot = node('ellipse', 4, 4, 16, 16)
      materializedDot.name = 'Dot'
      materializedDot.instanceOrigin = {
        owner: dotOwnedByNested ? nestedInst.id : outerInst.id,
        key: dotOwnedByNested ? 'dot' : 'nested-icon/dot',
        source: iconDot.id,
      }
      nestedInst.children = [materializedDot.id]
      outerInst.children = [nestedInst.id]

      doc.nodes = {
        [icon.id]: icon,
        [iconDot.id]: iconDot,
        [outerInst.id]: outerInst,
        [nestedInst.id]: nestedInst,
        [materializedDot.id]: materializedDot,
      }
      doc.pages[0].children = [icon.id, outerInst.id]

      expect(canRestoreMainComponent(doc, [outerInst.id])).toMatchObject({ ok: true, mode: 'recreate-missing' })
      const recreatedId = restoreMainComponentInDoc(doc, doc.pages[0].id, outerInst.id, 'en')
      expect(recreatedId).toBeTruthy()
      const recreated = recreatedId ? doc.nodes[recreatedId] : undefined
      expect(recreated?.component).toBeDefined()
      const recreatedNestedId = recreated?.children[0]
      const recreatedNested = recreatedNestedId ? doc.nodes[recreatedNestedId] : undefined
      expect(recreatedNested?.instance?.componentId).toBe(icon.id)
      expect(recreatedNested?.instanceOrigin).toBeUndefined()
      expect(recreatedNested?.children).toEqual([])

      // Real Rust WASM Editor + validateDocument must load and materialize cleanly.
      const editor = makeEditor(doc)
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
      const resolvedNested = recreatedNestedId ? editor.state.doc.nodes[recreatedNestedId] : undefined
      expect(resolvedNested?.children).toHaveLength(1)
      const resolvedDotId = resolvedNested?.children[0]
      expect(resolvedDotId ? editor.state.doc.nodes[resolvedDotId]?.instanceOrigin?.owner : undefined).toBe(recreatedNestedId)
    }
  })

  test('#7366a: clone-library remaps instanceOrigin.owner on nested component instances without escaping', () => {
    const doc = blank('Clone Library Nested')
    doc.schemaVersion = 38
    const libPage = { id: uid(), name: 'External Symbols', children: [] as string[], background: '#ffffff' }
    doc.pages.push(libPage)

    const icon = node('frame', 0, 0, 24, 24)
    icon.name = 'Icon'
    icon.component = { variants: {}, properties: {} }
    icon.componentKey = '$root'
    const iconDot = node('ellipse', 4, 4, 16, 16)
    iconDot.name = 'Dot'
    iconDot.componentKey = 'dot'
    icon.children = [iconDot.id]

    const libMain = node('frame', 0, 0, 200, 100)
    libMain.name = 'Lib Card'
    libMain.component = { variants: {}, properties: {} }
    libMain.componentKey = '$root'

    const nestedInst = node('frame', 12, 12, 24, 24)
    nestedInst.name = 'Nested Icon'
    nestedInst.componentKey = 'nested-icon'
    nestedInst.instance = { componentId: icon.id, overrides: {}, propertyValues: {} }
    libMain.children = [nestedInst.id]

    const outerInst = node('frame', 100, 80, 200, 100)
    outerInst.name = 'Card Instance'
    outerInst.instance = { componentId: libMain.id, overrides: {}, propertyValues: {} }

    doc.nodes = {
      [icon.id]: icon,
      [iconDot.id]: iconDot,
      [libMain.id]: libMain,
      [nestedInst.id]: nestedInst,
      [outerInst.id]: outerInst,
    }
    doc.pages[0].children = [icon.id, outerInst.id]
    libPage.children = [libMain.id]
    doc.designSystem = {
      ...emptySystem(),
      libraries: {
        kit: {
          name: 'External UI Kit',
          version: 1,
          digest: 'sha256:r18a-nested',
          pageId: libPage.id,
          componentIds: [libMain.id],
          nodeMap: { card: libMain.id },
        },
      },
    }
    setSketchNodeBinding(doc, libMain, 'sketchForeignLibraryID', 'ext-lib-001')

    const editor = makeEditor(doc)
    expect(canRestoreMainComponent(editor.state.doc, [outerInst.id])).toMatchObject({ ok: true, mode: 'clone-library' })
    editor.select([outerInst.id])
    const restoredId = restoreSelectionMainComponent(editor)
    expect(restoredId).toBeTruthy()
    expect(() => validateDocument(editor.state.doc)).not.toThrow()

    const restored = restoredId ? editor.state.doc.nodes[restoredId] : undefined
    expect(restored?.component).toBeDefined()
    expect(editor.state.doc.pages[0].children).toContain(restoredId)
    expect(editor.state.doc.nodes[outerInst.id].instance?.componentId).toBe(restoredId)
    const clonedNestedId = restored?.children.find(id => Boolean(editor.state.doc.nodes[id]?.instance))
    expect(clonedNestedId).toBeTruthy()
    const clonedNested = clonedNestedId ? editor.state.doc.nodes[clonedNestedId] : undefined
    expect(clonedNested?.children.length).toBeGreaterThan(0)
    for (const childId of clonedNested?.children ?? []) {
      expect(editor.state.doc.nodes[childId]?.instanceOrigin?.owner).toBe(clonedNestedId)
    }

    editor.undo()
    expect(editor.state.doc.nodes[outerInst.id].instance?.componentId).toBe(libMain.id)
  })

  test('#7366b: move-hidden and clone-library prune stale componentVariants.* bindings while preserving unrelated bindings', () => {
    const buildVariantFixture = (externalLibrary: boolean) => {
      const doc = blank(externalLibrary ? 'Clone Lib Variant' : 'Move Hidden Variant')
      doc.schemaVersion = 38
      const hiddenPage = { id: uid(), name: 'Internal Components', children: [] as string[], background: '#ffffff' }
      doc.pages.push(hiddenPage)
      const sys = emptySystem()
      sys.collections.tokens = {
        name: 'Tokens',
        modes: ['Default'],
        defaultMode: 'Default',
      }
      sys.activeModes.tokens = 'Default'
      sys.variables.var_state = {
        name: 'State',
        collection: 'tokens',
        kind: 'string',
        values: { Default: 'Default' },
      }
      sys.variables.var_hover = {
        name: 'HoverState',
        collection: 'tokens',
        kind: 'string',
        values: { Default: 'Hover' },
      }
      sys.variables.var_opacity = {
        name: 'Alpha',
        collection: 'tokens',
        kind: 'number',
        values: { Default: 0.8 },
      }
      if (!externalLibrary) {
        sys.sketchContainers = { figDocument: { source: 'figma', internalPages: [hiddenPage.id] } }
      }
      doc.designSystem = sys

      const set = node('section', 0, 0, 300, 120)
      set.name = 'Button'
      set.componentSet = true

      const vDefault = node('frame', 10, 10, 120, 44)
      vDefault.name = 'State=Default'
      vDefault.component = { variants: { State: 'Default' }, properties: {} }
      vDefault.componentKey = '$root'
      const vDefaultLabel = node('text', 8, 8, 80, 20)
      vDefaultLabel.text = 'Go'
      vDefaultLabel.componentKey = 'label'
      vDefault.children = [vDefaultLabel.id]

      const vHover = node('frame', 150, 10, 120, 44)
      vHover.name = 'State=Hover'
      vHover.component = { variants: { State: 'Hover' }, properties: {} }
      vHover.componentKey = '$root'
      const vHoverLabel = node('text', 8, 8, 80, 20)
      vHoverLabel.text = 'Go'
      vHoverLabel.componentKey = 'label'
      vHover.children = [vHoverLabel.id]

      set.children = [vDefault.id, vHover.id]
      set.componentSetProperties = {
        labelProp: {
          name: 'Label',
          kind: 'text',
          targetKey: 'label',
          defaultValue: 'Go',
          variantValues: { [vDefault.id]: 'Go', [vHover.id]: 'Hover' },
          variantTargets: { [vDefault.id]: ['label'], [vHover.id]: ['label'] },
        },
      }

      const instA = node('frame', 40, 40, 120, 44)
      instA.instance = { componentId: vDefault.id, overrides: {}, propertyValues: {} }
      instA.bindings = { 'componentVariants.State': 'var_state', opacity: 'var_opacity' }
      const instB = node('frame', 220, 40, 120, 44)
      instB.instance = { componentId: vDefault.id, overrides: {}, propertyValues: {} }
      instB.bindings = { 'componentVariants.State': 'var_state' }
      const instOther = node('frame', 400, 40, 120, 44)
      instOther.instance = { componentId: vHover.id, overrides: {}, propertyValues: {} }
      instOther.bindings = { 'componentVariants.State': 'var_hover' }

      doc.nodes = {
        [set.id]: set,
        [vDefault.id]: vDefault,
        [vDefaultLabel.id]: vDefaultLabel,
        [vHover.id]: vHover,
        [vHoverLabel.id]: vHoverLabel,
        [instA.id]: instA,
        [instB.id]: instB,
        [instOther.id]: instOther,
      }
      hiddenPage.children = [set.id]
      doc.pages[0].children = [instA.id, instB.id, instOther.id]
      if (externalLibrary) {
        sys.libraries = {
          kit: {
            name: 'External Variant Kit',
            version: 1,
            digest: 'sha256:r18a-variant',
            pageId: hiddenPage.id,
            componentIds: [vDefault.id, vHover.id],
            nodeMap: { default: vDefault.id, hover: vHover.id },
          },
        }
        setSketchNodeBinding(doc, vDefault, 'sketchForeignLibraryID', 'ext-lib-var')
        setSketchNodeBinding(doc, vHover, 'sketchForeignLibraryID', 'ext-lib-var')
      }
      return { doc, vDefault, vHover, instA, instB, instOther }
    }

    // Case B1: move-hidden removes variant from ComponentSet -> cleans bindings on ALL instances of vDefault,
    // keeps non-variant opacity binding, keeps unrelated vHover instance binding intact, and cleans set props.
    const hidden = buildVariantFixture(false)
    const edHidden = makeEditor(hidden.doc)
    expect(canRestoreMainComponent(edHidden.state.doc, [hidden.instA.id])).toMatchObject({ ok: true, mode: 'move-hidden' })
    edHidden.select([hidden.instA.id])
    const movedId = restoreSelectionMainComponent(edHidden)
    expect(movedId).toBe(hidden.vDefault.id)
    expect(() => validateDocument(edHidden.state.doc)).not.toThrow()
    expect(edHidden.state.doc.nodes[hidden.instA.id].bindings?.['componentVariants.State']).toBeUndefined()
    expect(edHidden.state.doc.nodes[hidden.instA.id].bindings?.opacity).toBe('var_opacity')
    expect(edHidden.state.doc.nodes[hidden.instB.id].bindings?.['componentVariants.State']).toBeUndefined()
    expect(edHidden.state.doc.nodes[hidden.instOther.id].bindings?.['componentVariants.State']).toBe('var_hover')

    // Case B2: clone-library repoints instA to standalone clone -> drops componentVariants.State ONLY on instA,
    // keeps opacity on instA, and leaves instB (still pointing to library variant) with its binding intact.
    const lib = buildVariantFixture(true)
    const edLib = makeEditor(lib.doc)
    expect(canRestoreMainComponent(edLib.state.doc, [lib.instA.id])).toMatchObject({ ok: true, mode: 'clone-library' })
    edLib.select([lib.instA.id])
    const clonedId = restoreSelectionMainComponent(edLib)
    expect(clonedId).toBeTruthy()
    expect(clonedId).not.toBe(lib.vDefault.id)
    expect(() => validateDocument(edLib.state.doc)).not.toThrow()
    expect(edLib.state.doc.nodes[lib.instA.id].bindings?.['componentVariants.State']).toBeUndefined()
    expect(edLib.state.doc.nodes[lib.instA.id].bindings?.opacity).toBe('var_opacity')
    expect(edLib.state.doc.nodes[lib.instB.id].bindings?.['componentVariants.State']).toBe('var_state')
  })
})

describe('#7365: Reset Slot single animation rebase & recursive descendant lock guard', () => {
  test('blocks reset when a slot content descendant is locked and rebases released keyframes exactly once', () => {
    const doc = blank('Reset Slot R18a')
    doc.schemaVersion = 15

    const main = node('frame', 0, 0, 240, 180)
    main.name = 'Card'
    main.component = { variants: {}, properties: {} }
    main.componentKey = '$root'

    const body = node('frame', 20, 30, 180, 120)
    body.name = 'Body'
    body.componentKey = 'body'
    main.children = [body.id]

    doc.nodes = { [main.id]: main, [body.id]: body }
    doc.pages[0].children = [main.id]
    declareSlot(doc, body.id, 'Body', 'body')

    const inst = node('frame', 300, 400, 240, 180)
    inst.name = 'Card Instance'
    inst.instance = { componentId: main.id, overrides: {}, propertyValues: {} }
    doc.nodes[inst.id] = inst
    doc.pages[0].children.push(inst.id)

    const slotContent = node('frame', 330, 440, 80, 60)
    slotContent.name = 'SlotContent'
    const descendant = node('rectangle', 10, 10, 20, 20)
    descendant.name = 'LockedDescendant'
    slotContent.children = [descendant.id]
    doc.nodes[slotContent.id] = slotContent
    doc.nodes[descendant.id] = descendant
    doc.pages[0].children.push(slotContent.id)

    // Load through real Editor first so slot host is materialized, then assign slot & attach animation.
    const editor = makeEditor(doc)
    editor.change('分配插槽与动画', draft => {
      assignSlot(draft, inst.id, 'body', [slotContent.id])
      // In host-local coordinates (host world = 320,430), slotContent sits at (10, 10).
      draft.animations = [{
        id: 'anim-slot-slide',
        name: 'Slide',
        pageId: draft.pages[0].id,
        durationMs: 1000,
        delayMs: 0,
        repeat: 'once',
        tracks: [{
          nodeId: slotContent.id,
          rotationTurns: 0,
          keyframes: [
            { timeMs: 0, value: pose(draft.nodes[slotContent.id]), easing: { kind: 'linear' } },
            { timeMs: 500, value: { ...pose(draft.nodes[slotContent.id]), transform: [1, 0, 0, 1, 40, 50] }, easing: { kind: 'linear' } },
            { timeMs: 1000, value: pose(draft.nodes[slotContent.id]), easing: { kind: 'linear' } },
          ],
        }],
      }]
    })
    expect(editor.state.doc.nodes[slotContent.id].transform).toEqual([1, 0, 0, 1, 10, 10])

    // 1. Lock a descendant inside slotContent -> canResetSlot must fail closed and resetSelectionSlot must refuse.
    editor.update([descendant.id], { locked: true }, '锁定后代')
    expect(canResetSlot(editor.state.doc, [inst.id])).toEqual({ ok: false, reason: 'locked' })
    expect(canResetSlot(editor.state.doc, [slotContent.id])).toEqual({ ok: false, reason: 'locked' })
    editor.select([inst.id])
    expect(resetSelectionSlot(editor)).toBe(false)
    expect(editor.state.doc.nodes[inst.id].instance?.slotContents?.body).toEqual([slotContent.id])

    // 2. Unlock descendant -> resetSelectionSlot succeeds and rebases keyframes ONCE to (330,440) -> (360,480).
    editor.update([descendant.id], { locked: false }, '切换锁定')
    expect(canResetSlot(editor.state.doc, [inst.id]).ok).toBe(true)
    editor.select([inst.id])
    expect(resetSelectionSlot(editor)).toBe(true)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()

    const released = editor.state.doc.nodes[slotContent.id]
    expect(released.transform).toEqual([1, 0, 0, 1, 330, 440])
    const kfs = editor.state.doc.animations?.[0]?.tracks[0]?.keyframes ?? []
    expect(kfs.map(kf => [kf.timeMs, kf.value.transform[4], kf.value.transform[5]])).toEqual([
      [0, 330, 440],
      [500, 360, 480],
      [1000, 330, 440],
    ])

    // Undo restores slot assignment and original host-local keyframes cleanly.
    editor.undo()
    expect(editor.state.doc.nodes[inst.id].instance?.slotContents?.body).toEqual([slotContent.id])
    const undoneKfs = editor.state.doc.animations?.[0]?.tracks[0]?.keyframes ?? []
    expect(undoneKfs.map(kf => [kf.timeMs, kf.value.transform[4], kf.value.transform[5]])).toEqual([
      [0, 10, 10],
      [500, 40, 50],
      [1000, 10, 10],
    ])
  })
})

describe('#7375 & #7364: Combined Shape booleanOperandOperation lifecycle, Flatten, Outline Stroke, and Ungroup', () => {
  test('#7375a: creating a new Union clears stale booleanOperandOperation on incoming operands (pixel-verified)', () => {
    const doc = blank('Boolean Create Stale Op')
    doc.schemaVersion = 4
    const base = node('rectangle', 10, 10, 180, 180)
    base.name = 'Base'
    base.fills = [paint('#2563eb')]
    const hole = node('rectangle', 55, 55, 90, 90)
    hole.name = 'Stale Hole'
    hole.fills = [paint('#2563eb')]
    hole.booleanOperandOperation = 'subtract'
    doc.nodes = { [base.id]: base, [hole.id]: hole }
    doc.pages[0].children = [base.id, hole.id]

    const editor = makeEditor(doc)
    editor.select([base.id, hole.id])
    editor.group(false, 'union')

    const combinedId = editor.state.selection[0]
    const combined = editor.state.doc.nodes[combinedId]
    expect(combined.booleanOperation).toBe('union')
    expect(editor.state.doc.nodes[hole.id].booleanOperandOperation).toBeUndefined()
    expect(effectiveBooleanOperandOperation(editor.state.doc, hole.id)).toBe('union')

    const rgba = renderRgba(editor.state.doc, 200, 200)
    // Center (100, 100) must be solid opaque blue — NO 90×90 hole cut out!
    const center = pixelAt(rgba, 100, 100, 200)
    expect(center[3]).toBe(255)
    expect(center[2]).toBeGreaterThan(200)
  })

  test('#7375b: reordering/reparenting/deleting into index 0 or out of a boolean clears stale booleanOperandOperation', () => {
    const doc = blank('Boolean Reorder')
    doc.schemaVersion = 4
    const r1 = node('rectangle', 0, 0, 120, 120)
    const r2 = node('rectangle', 30, 30, 50, 50)
    r2.booleanOperandOperation = 'subtract'
    const r3 = node('rectangle', 80, 30, 50, 50)
    r3.booleanOperandOperation = 'exclude'
    const combined = node('vector', 0, 0, 130, 120)
    combined.booleanOperation = 'union'
    combined.children = [r1.id, r2.id, r3.id]
    doc.nodes = { [r1.id]: r1, [r2.id]: r2, [r3.id]: r3, [combined.id]: combined }
    doc.pages[0].children = [combined.id]

    const editor = makeEditor(doc)
    // 1. editor.reorder('back') moves r2 to index 0 -> clears booleanOperandOperation; moving forward never resurrects 'subtract'.
    editor.select([r2.id])
    editor.reorder('back')
    expect(editor.state.doc.nodes[combined.id].children[0]).toBe(r2.id)
    expect(editor.state.doc.nodes[r2.id].booleanOperandOperation).toBeUndefined()
    editor.reorder('forward')
    expect(editor.state.doc.nodes[combined.id].children[1]).toBe(r2.id)
    expect(editor.state.doc.nodes[r2.id].booleanOperandOperation).toBeUndefined()
    expect(effectiveBooleanOperandOperation(editor.state.doc, r2.id)).toBe('union')

    // 2. Stepping r3 backward twice to index 0 clears booleanOperandOperation on the new base.
    editor.select([r3.id])
    editor.reorder('backward')
    editor.reorder('backward')
    expect(editor.state.doc.nodes[combined.id].children[0]).toBe(r3.id)
    expect(editor.state.doc.nodes[r3.id].booleanOperandOperation).toBeUndefined()

    // 3. Re-assign subtract to r2, then move r2 out to the page -> clears booleanOperandOperation.
    expect(setBooleanOperandOperation(editor, r2.id, 'subtract')).toBe(true)
    expect(editor.state.doc.nodes[r2.id].booleanOperandOperation).toBe('subtract')
    editor.reparentMany([r2.id], editor.state.page)
    expect(editor.state.doc.nodes[r2.id].booleanOperandOperation).toBeUndefined()

    // 4. Deleting base child promotes next child to index 0 and clears its booleanOperandOperation.
    expect(setBooleanOperandOperation(editor, r1.id, 'subtract')).toBe(true)
    expect(editor.state.doc.nodes[r1.id].booleanOperandOperation).toBe('subtract')
    editor.removeNodes([r3.id])
    expect(editor.state.doc.nodes[combined.id].children[0]).toBe(r1.id)
    expect(editor.state.doc.nodes[r1.id].booleanOperandOperation).toBeUndefined()
  })

  test('#7375c: switching parent boolean operation in Inspector reconciles/clears child booleanOperandOperation overrides', async () => {
    const doc = blank('Inspector Parent Switch')
    doc.schemaVersion = 4
    const r1 = node('rectangle', 0, 0, 120, 120)
    const r2 = node('rectangle', 30, 30, 50, 50)
    r2.booleanOperandOperation = 'subtract'
    const r3 = node('rectangle', 70, 20, 60, 60)
    const combined = node('vector', 0, 0, 130, 120)
    combined.booleanOperation = 'union'
    combined.children = [r1.id, r2.id, r3.id]
    doc.nodes = { [r1.id]: r1, [r2.id]: r2, [r3.id]: r3, [combined.id]: combined }
    doc.pages[0].children = [combined.id]

    const editor = makeEditor(doc)
    editor.select([combined.id])
    const activeRoot = root
    const activeMount = mount
    if (!activeRoot || !activeMount) throw new Error('Test mount not initialized')

    await act(async () => { activeRoot.render(<Inspector editor={editor} />) })
    const intersectBtn = activeMount.querySelector<HTMLButtonElement>('[data-testid="boolean-inspector-section"] button[data-boolean-op="intersect"]')
    expect(intersectBtn).not.toBeNull()
    await act(async () => { intersectBtn?.click() })

    expect(editor.state.doc.nodes[combined.id].booleanOperation).toBe('intersect')
    expect(editor.state.doc.nodes[r2.id].booleanOperandOperation).toBeUndefined()
    expect(effectiveBooleanOperandOperation(editor.state.doc, r2.id)).toBe('intersect')
    expect(effectiveBooleanOperandOperation(editor.state.doc, r3.id)).toBe('intersect')

    // Undo restores both parent op and child override atomically.
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[combined.id].booleanOperation).toBe('union')
    expect(editor.state.doc.nodes[r2.id].booleanOperandOperation).toBe('subtract')
  })

  test('#7364a & #7364b: single Combined Shape Flatten preserves subtract holes AND none non-merging contours (pixel-verified)', async () => {
    // 1. Subtract hole in a Union container.
    const docSub = blank('Flatten Subtract')
    docSub.schemaVersion = 4
    const base = node('rectangle', 0, 0, 100, 100)
    const hole = node('rectangle', 30, 30, 40, 40)
    hole.booleanOperandOperation = 'subtract'
    const combined = node('vector', 0, 0, 100, 100)
    combined.booleanOperation = 'union'
    combined.fills = [paint('#e11d48')]
    combined.children = [base.id, hole.id]
    docSub.nodes = { [base.id]: base, [hole.id]: hole, [combined.id]: combined }
    docSub.pages[0].children = [combined.id]

    const edSub = makeEditor(docSub)
    const liveRgba = renderRgba(edSub.state.doc, 120, 120)
    expect(pixelAt(liveRgba, 15, 15, 120)[3]).toBe(255)
    expect(pixelAt(liveRgba, 50, 50, 120)[3]).toBe(0)

    edSub.select([combined.id])
    await edSub.flattenSelection()
    expect(() => validateDocument(edSub.state.doc)).not.toThrow()
    const flatNode = edSub.state.doc.nodes[edSub.state.selection[0]]
    expect(flatNode.kind).toBe('vector')
    expect(flatNode.booleanOperation).toBeUndefined()
    const contours = networkContours(flatNode)
    expect(contours).toHaveLength(2)
    const flatRgba = renderRgba(edSub.state.doc, 120, 120)
    expect(pixelAt(flatRgba, 15, 15, 120)[3]).toBe(255)
    expect(pixelAt(flatRgba, 50, 50, 120)[3]).toBe(0)

    // 2. None subpath in a Union container must keep 2 separate 4-vertex contours (not 1 merged 8-vertex L-shape).
    const docNone = blank('Flatten None')
    docNone.schemaVersion = 4
    const left = node('rectangle', 0, 0, 100, 100)
    const right = node('rectangle', 80, 20, 60, 60)
    right.booleanOperandOperation = 'none'
    const comboNone = node('vector', 0, 0, 140, 100)
    comboNone.booleanOperation = 'union'
    comboNone.fills = [paint('#2563eb')]
    comboNone.children = [left.id, right.id]
    docNone.nodes = { [left.id]: left, [right.id]: right, [comboNone.id]: comboNone }
    docNone.pages[0].children = [comboNone.id]

    const edNone = makeEditor(docNone)
    const liveNoneRgba = renderRgba(edNone.state.doc, 160, 120)
    expect(pixelAt(liveNoneRgba, 20, 50, 160)[3]).toBe(255)
    expect(pixelAt(liveNoneRgba, 120, 50, 160)[3]).toBe(255)
    expect(pixelAt(liveNoneRgba, 90, 50, 160)[3]).toBe(0)

    edNone.select([comboNone.id])
    await edNone.flattenSelection()
    expect(() => validateDocument(edNone.state.doc)).not.toThrow()
    const flatNone = edNone.state.doc.nodes[edNone.state.selection[0]]
    const noneContours = networkContours(flatNone)
    expect(noneContours).toHaveLength(2)
    expect(noneContours.map(c => c.verts)).toEqual([4, 4])
    expect(flatNone.network?.fillRule).toBe('evenodd')
    const flatNoneRgba = renderRgba(edNone.state.doc, 160, 120)
    expect(pixelAt(flatNoneRgba, 20, 50, 160)[3]).toBe(255)
    expect(pixelAt(flatNoneRgba, 120, 50, 160)[3]).toBe(255)
    expect(pixelAt(flatNoneRgba, 90, 50, 160)[3]).toBe(0)
  })

  test('#7364c & #7364d: nested Boolean Flatten AND Outline Stroke preserve inner subtract holes and inner strokes (pixel-verified)', async () => {
    // Nested boolean: outer intersect [inner union (base 100×100 + hole 30..70 subtract), clip 100×100]
    const docNested = blank('Nested Flatten')
    docNested.schemaVersion = 4
    const base = node('rectangle', 0, 0, 100, 100)
    const hole = node('rectangle', 30, 30, 40, 40)
    hole.booleanOperandOperation = 'subtract'
    const inner = node('vector', 0, 0, 100, 100)
    inner.booleanOperation = 'union'
    inner.children = [base.id, hole.id]
    const clip = node('rectangle', 0, 0, 100, 100)
    const outer = node('vector', 0, 0, 100, 100)
    outer.booleanOperation = 'intersect'
    outer.fills = [paint('#0ea5e9')]
    outer.children = [inner.id, clip.id]
    docNested.nodes = { [base.id]: base, [hole.id]: hole, [inner.id]: inner, [clip.id]: clip, [outer.id]: outer }
    docNested.pages[0].children = [outer.id]

    const edNested = makeEditor(docNested)
    edNested.select([outer.id])
    await edNested.flattenSelection()
    const flatNested = edNested.state.doc.nodes[edNested.state.selection[0]]
    expect(networkContours(flatNested)).toHaveLength(2)
    const nestedRgba = renderRgba(edNested.state.doc, 120, 120)
    expect(pixelAt(nestedRgba, 15, 15, 120)[3]).toBe(255)
    expect(pixelAt(nestedRgba, 50, 50, 120)[3]).toBe(0)

    // Outline Stroke on a stroked Union + Subtract hole Combined Shape.
    const docOutline = blank('Outline Combined Hole')
    docOutline.schemaVersion = 4
    const obase = node('rectangle', 0, 0, 100, 100)
    const ohole = node('rectangle', 30, 30, 40, 40)
    ohole.booleanOperandOperation = 'subtract'
    const stroked = node('vector', 10, 10, 100, 100)
    stroked.booleanOperation = 'union'
    stroked.fills = []
    stroked.strokes = [stroke('#16a34a', 6)]
    stroked.children = [obase.id, ohole.id]
    docOutline.nodes = { [obase.id]: obase, [ohole.id]: ohole, [stroked.id]: stroked }
    docOutline.pages[0].children = [stroked.id]

    const edOutline = makeEditor(docOutline)
    edOutline.select([stroked.id])
    await edOutline.geometry('outline')
    expect(() => validateDocument(edOutline.state.doc)).not.toThrow()
    const outlineNode = edOutline.state.doc.nodes[edOutline.state.selection[0]]
    expect(outlineNode.kind).toBe('vector')
    const outlineContours = networkContours(outlineNode)
    // 2 rings for the outer 100×100 border + 2 rings for the inner 40×40 hole border = 4 contours.
    expect(outlineContours).toHaveLength(4)

    const outRgba = renderRgba(edOutline.state.doc, 140, 140)
    // Outer stroke edge at (10, 60) -> opaque green; inner hole stroke edge at (40, 60) -> opaque green; hole interior (60, 60) -> transparent.
    expect(pixelAt(outRgba, 10, 60, 140)[3]).toBe(255)
    expect(pixelAt(outRgba, 40, 60, 140)[3]).toBe(255)
    expect(pixelAt(outRgba, 60, 60, 140)[3]).toBe(0)
  })

  test('#7364e: ungroup clears stale booleanOperandOperation on released layers', () => {
    const doc = blank('Ungroup Clear Op')
    doc.schemaVersion = 4
    const base = node('rectangle', 0, 0, 100, 100)
    const hole = node('rectangle', 30, 30, 40, 40)
    hole.booleanOperandOperation = 'subtract'
    const combined = node('vector', 0, 0, 100, 100)
    combined.booleanOperation = 'union'
    combined.children = [base.id, hole.id]
    doc.nodes = { [base.id]: base, [hole.id]: hole, [combined.id]: combined }
    doc.pages[0].children = [combined.id]

    const editor = makeEditor(doc)
    editor.select([combined.id])
    editor.ungroup()

    expect(editor.state.doc.pages[0].children).toEqual([base.id, hole.id])
    expect(editor.state.doc.nodes[hole.id].booleanOperandOperation).toBeUndefined()
    expect(canEditBooleanOperandOperation(editor.state.doc, hole.id)).toBe(false)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})
