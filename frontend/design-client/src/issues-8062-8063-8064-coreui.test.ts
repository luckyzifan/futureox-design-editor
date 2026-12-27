import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { insertInstance, stampKeys } from './components'
import { Editor } from './engine'
import { scene } from './geometry'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { blank, defaultTextStyle, node, paint, type DesignDocument, type DesignNode } from './model'
import {
  applySharedStyleInDraft,
  deleteSharedStyleInDraft,
  detachSharedStyleFieldInDraft,
} from './shared-style-apply'
import {
  nestedPrototypeClip,
  nestedPrototypeScroll,
  nestedPrototypeView,
} from './prototype-nested-scroll'
import {
  cancelQuadTransform,
  endQuadTransform,
  isQuadTransformActive,
  moveQuadCorner,
  quadTransformSnapshot,
  requestQuadTransform,
  subscribeQuadTransform,
} from './quad-transform-session'

const editors: Editor[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  interfacePreference.reset()
})

afterEach(() => {
  for (const ed of editors) {
    if (isQuadTransformActive(ed)) cancelQuadTransform(ed)
  }
  while (editors.length) editors.pop()?.dispose()
  vi.restoreAllMocks()
  interfacePreference.reset()
})

describe('#8062 shared-style-apply detach, apply, and delete safety', () => {
  test('detachSharedStyleFieldInDraft preserves secondary fills[1..N] when detaching a colored text style', () => {
    const doc = blank('Multi-fill text detach')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.styles.tsBlue = {
      name: 'Blue Heading',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 20, color: '#2563eb', includeColor: true },
    }
    const text = node('text', 0, 0, 160, 40)
    text.text = 'Layered fill'
    text.fills = [paint('#111111'), paint('#ff00ff')]
    text.styleRefs = { textStyle: 'tsBlue' }
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]

    expect(detachSharedStyleFieldInDraft(text, 'textStyle', doc)).toBe(true)
    expect(text.styleRefs).toBeUndefined()
    expect(text.fills).toHaveLength(2)
    expect(text.fills[0].color).toBe('#2563eb')
    expect(text.fills[1].color).toBe('#ff00ff')
  })

  test('applySharedStyleInDraft enforces lock/protected guards, clears colored textStyle fill conflicts, and clears instance override flags', () => {
    const doc = blank('Apply shared style')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.collections.c = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.c = 'Light'
    system.variables.oldFill = { name: 'OldFill', kind: 'color', collection: 'c', values: { Light: '#999999' } }
    system.styles.greenFill = { name: 'Green', kind: 'paint', value: [paint('#10b981')] }
    system.styles.blueText = {
      name: 'Blue Text',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 18, color: '#2563eb', includeColor: true },
    }

    const lockedBox = node('rectangle', 0, 0, 60, 40)
    lockedBox.locked = true
    lockedBox.fills = [paint('#e2e8f0')]

    const libPage = { id: 'p-lib', name: 'External Library', background: '#ffffff', children: [] as string[] }
    doc.pages.push(libPage)
    system.libraries.extLib = {
      name: 'External Library',
      version: 1,
      digest: 'sha256:test',
      componentIds: [],
      nodeMap: {},
      pageId: libPage.id,
    }
    const libRect = node('rectangle', 0, 0, 60, 40)
    libPage.children = [libRect.id]

    const master = node('frame', 0, 100, 200, 100)
    master.component = { variants: {}, properties: {} }
    const bg = node('rectangle', 0, 0, 200, 100)
    bg.componentKey = 'bg'
    const label = node('text', 10, 10, 180, 30)
    label.text = 'Card'
    label.componentKey = 'label'
    master.children = [bg.id, label.id]

    doc.nodes = {
      [lockedBox.id]: lockedBox,
      [libRect.id]: libRect,
      [master.id]: master,
      [bg.id]: bg,
      [label.id]: label,
    }
    doc.pages[0].children = [lockedBox.id, master.id]
    stampKeys(doc, master.id)
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 240, y: 100 })
    const resolvedDoc = structuredClone(makeEditor(doc).state.doc)

    // Locked and protected library nodes must be rejected.
    expect(applySharedStyleInDraft(resolvedDoc, lockedBox.id, 'fills', 'greenFill')).toBe(false)
    expect(resolvedDoc.nodes[lockedBox.id].styleRefs).toBeUndefined()
    expect(applySharedStyleInDraft(resolvedDoc, libRect.id, 'fills', 'greenFill')).toBe(false)
    expect(resolvedDoc.nodes[libRect.id].styleRefs).toBeUndefined()

    // Instance text child with stale fills.0.color binding and literal overrides.label.fills.
    const instLabel = Object.values(resolvedDoc.nodes).find(n => n.instanceOrigin?.owner === instId && n.instanceOrigin.key === 'label')
    const instBg = Object.values(resolvedDoc.nodes).find(n => n.instanceOrigin?.owner === instId && n.instanceOrigin.key === 'bg')
    expect(instLabel).toBeDefined()
    expect(instBg).toBeDefined()
    if (!instLabel || !instBg) return

    instLabel.bindings = { 'fills.0.color': 'oldFill' }
    instLabel.sketchTextStyleOverridden = true
    resolvedDoc.nodes[instId].instance!.overrides.label = {
      fills: [paint('#dc2626')],
      bindings: { 'fills.0.color': 'oldFill' },
      sketchTextStyleOverridden: true,
    }
    expect(applySharedStyleInDraft(resolvedDoc, instLabel.id, 'textStyle', 'blueText')).toBe(true)
    expect(instLabel.bindings?.['fills.0.color']).toBeUndefined()
    expect(resolvedDoc.nodes[instId].instance!.overrides.label.fills).toBeUndefined()
    expect((resolvedDoc.nodes[instId].instance!.overrides.label.bindings as Record<string, string> | undefined)?.['fills.0.color']).toBeUndefined()
    expect(resolvedDoc.nodes[instId].instance!.overrides.label.sketchTextStyleOverridden).toBeUndefined()

    // Instance rect child with sketchLayerStyleOverridden in overrides.bg.
    instBg.sketchLayerStyleOverridden = true
    resolvedDoc.nodes[instId].instance!.overrides.bg = {
      fills: [paint('#dc2626')],
      sketchLayerStyleOverridden: true,
    }
    expect(applySharedStyleInDraft(resolvedDoc, instBg.id, 'fills', 'greenFill')).toBe(true)
    expect(instBg.sketchLayerStyleOverridden).toBeUndefined()
    expect(resolvedDoc.nodes[instId].instance!.overrides.bg.sketchLayerStyleOverridden).toBeUndefined()
    expect(resolvedDoc.nodes[instId].instance!.overrides.bg.fills).toBeUndefined()
  })

  test('deleteSharedStyleInDraft blocks on locked references and materializes direct instance-root styleRefs', () => {
    const doc = blank('Delete shared style')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.styles.lockedStyle = { name: 'Locked', kind: 'paint', value: [paint('#10b981')] }
    system.styles.rootStyle = { name: 'Root', kind: 'paint', value: [paint('#10b981')] }
    system.styles.masterStyle = { name: 'Master', kind: 'paint', value: [paint('#f59e0b')] }

    const lockedBox = node('rectangle', 0, 0, 60, 40)
    lockedBox.locked = true
    lockedBox.fills = [paint('#e2e8f0')]
    lockedBox.styleRefs = { fills: 'lockedStyle' }

    const master = node('frame', 0, 80, 120, 60)
    master.fills = [paint('#e2e8f0')]
    master.component = { variants: {}, properties: {} }

    const styledMaster = node('frame', 0, 160, 120, 60)
    styledMaster.fills = [paint('#e2e8f0')]
    styledMaster.styleRefs = { fills: 'masterStyle' }
    styledMaster.component = { variants: {}, properties: {} }

    doc.nodes = { [lockedBox.id]: lockedBox, [master.id]: master, [styledMaster.id]: styledMaster }
    doc.pages[0].children = [lockedBox.id, master.id, styledMaster.id]
    stampKeys(doc, master.id)
    stampKeys(doc, styledMaster.id)

    const instRootId = insertInstance(doc, master.id, doc.pages[0].id, { x: 160, y: 80 })
    doc.nodes[instRootId].styleRefs = { fills: 'rootStyle' }

    const inheritedInstId = insertInstance(doc, styledMaster.id, doc.pages[0].id, { x: 160, y: 160 })
    doc.nodes[inheritedInstId].styleRefs = { fills: 'masterStyle' }

    // Locked layer referencing lockedStyle blocks deletion atomically.
    expect(deleteSharedStyleInDraft(doc, 'lockedStyle')).toBe(false)
    expect(system.styles.lockedStyle).toBeDefined()
    expect(lockedBox.styleRefs?.fills).toBe('lockedStyle')
    expect(lockedBox.fills[0].color).toBe('#e2e8f0')

    // Direct instance-root styleRefs materializes onto both instRoot.fills and overrides.$root.fills.
    expect(deleteSharedStyleInDraft(doc, 'rootStyle')).toBe(true)
    expect(system.styles.rootStyle).toBeUndefined()
    expect(doc.nodes[instRootId].styleRefs).toBeUndefined()
    expect(doc.nodes[instRootId].fills[0].color).toBe('#10b981')
    expect((doc.nodes[instRootId].instance!.overrides.$root?.fills as ReturnType<typeof paint>[] | undefined)?.[0].color).toBe('#10b981')

    // Negative control: unmodified instance inheriting from master does NOT get frozen overrides.$root.
    expect(deleteSharedStyleInDraft(doc, 'masterStyle')).toBe(true)
    expect(doc.nodes[styledMaster.id].fills[0].color).toBe('#f59e0b')
    expect(doc.nodes[inheritedInstId].styleRefs).toBeUndefined()
    expect(doc.nodes[inheritedInstId].instance!.overrides.$root).toBeUndefined()
  })
})

describe('#8063 prototype nested scroll ranges, fixed start pinning, NaN wheel & clip guards', () => {
  function screen(root: DesignNode, ...layers: DesignNode[]) {
    const doc = blank('Scroll')
    doc.nodes = Object.fromEntries([root, ...layers].map(n => [n.id, n]))
    doc.pages[0].children = [root.id]
    return doc
  }

  test('mixed group with fixedToViewport descendant does not inflate scroll max.y', () => {
    const box = node('frame', 0, 0, 320, 300)
    box.prototypeOverflow = 'vertical'
    const mixedGroup = node('group', 0, 0, 320, 560)
    const shortBody = node('rectangle', 0, 0, 320, 150)
    const farFixedFooter = node('rectangle', 0, 500, 320, 60)
    farFixedFooter.fixedToViewport = true
    mixedGroup.children = [shortBody.id, farFixedFooter.id]
    box.children = [mixedGroup.id]
    const doc = screen(box, mixedGroup, shortBody, farFixedFooter)

    const view = nestedPrototypeView(doc, box.id, {}, true, true)
    expect(view.ranges.get(box.id)?.max.y).toBe(0)

    // Negative control: unpinning the footer restores the real 260px scroll range.
    farFixedFooter.fixedToViewport = false
    const unpinnedView = nestedPrototypeView(doc, box.id, {}, true, true)
    expect(unpinnedView.ranges.get(box.id)?.max.y).toBe(260)
  })

  test('fixedToViewport child with vertical/horizontal start constraint below/past custom viewport is not teleported', () => {
    const tallScreen = node('frame', 0, 0, 390, 1200)
    tallScreen.prototypeOverflow = 'both'
    const startPinned = node('rectangle', 450, 900, 100, 60)
    startPinned.fixedToViewport = true
    startPinned.constraints = { horizontal: 'start', vertical: 'start' }
    const unconstrainedFooter = node('rectangle', 0, 900, 390, 60)
    unconstrainedFooter.fixedToViewport = true
    tallScreen.children = [startPinned.id, unconstrainedFooter.id]
    const doc = screen(tallScreen, startPinned, unconstrainedFooter)

    const view = nestedPrototypeView(doc, tallScreen.id, {}, true, true, { width: 390, height: 800 })
    expect(view.doc.nodes[startPinned.id].transform[4]).toBe(450)
    expect(view.doc.nodes[startPinned.id].transform[5]).toBe(900)
    // Negative control: unconstrained footer placed below custom viewport still pins relative to bottom.
    expect(view.doc.nodes[unconstrainedFooter.id].transform[5]).toBe(500)
  })

  test('nestedPrototypeScroll rejects non-finite wheel deltas and nestedPrototypeClip rejects NaN/non-positive zoom', () => {
    const root = node('frame', 0, 0, 300, 300)
    root.prototypeOverflow = 'vertical'
    const body = node('rectangle', 0, 0, 300, 600)
    const btn = node('rectangle', 20, 40, 100, 40)
    root.children = [body.id, btn.id]
    const doc = screen(root, body, btn)

    const view = nestedPrototypeView(doc, root.id, {}, true, true)
    const entries = scene(view.doc, doc.pages[0].id)
    const table = new Map(entries.map(e => [e.id, e]))

    // Positive control: finite wheel delta scrolls cleanly.
    expect(nestedPrototypeScroll(view, entries, { x: 50, y: 50 }, { x: 0, y: 40 }, {})).toEqual({
      id: root.id,
      x: 0,
      y: 40,
    })

    // Non-finite delta or point fails closed with undefined.
    expect(nestedPrototypeScroll(view, entries, { x: 50, y: 50 }, { x: 0, y: Number.NaN }, {})).toBeUndefined()
    expect(nestedPrototypeScroll(view, entries, { x: 50, y: 50 }, { x: Number.POSITIVE_INFINITY, y: 10 }, {})).toBeUndefined()
    expect(nestedPrototypeScroll(view, entries, { x: Number.NaN, y: 50 }, { x: 0, y: 20 }, {})).toBeUndefined()

    // Invalid zoom never emits NaNpx.
    const btnEntry = table.get(btn.id)
    expect(btnEntry).toBeDefined()
    if (!btnEntry) return
    expect(nestedPrototypeClip(view, table, btnEntry, Number.NaN)).toBe('inset(100%)')
    expect(nestedPrototypeClip(view, table, btnEntry, 0)).toBe('inset(100%)')
    expect(nestedPrototypeClip(view, table, btnEntry, -2)).toBe('inset(100%)')
    expect(nestedPrototypeClip(view, table, btnEntry, 1)).toMatch(/^polygon\(/)
  })
})

describe('#8064 quad-transform-session multi-editor isolation, hidden ancestry, localization, and emit fault isolation', () => {
  test('multi-editor queries never orphan another editor transaction or deadlock interactionActive', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const docA = blank('Tab A')
    const rectA = node('rectangle', 20, 20, 100, 60)
    docA.nodes[rectA.id] = rectA
    docA.pages[0].children = [rectA.id]

    const docB = blank('Tab B')
    const rectB = node('rectangle', 20, 20, 100, 60)
    docB.nodes[rectB.id] = rectB
    docB.pages[0].children = [rectB.id]

    const edA = makeEditor(docA)
    const edB = makeEditor(docB)
    edA.select([rectA.id])
    edB.select([rectB.id])

    expect(requestQuadTransform(edA)).toBe(true)
    moveQuadCorner(edA, 0, { x: 10, y: 10 }, { singleCorner: true })
    expect(edA.interactionActive).toBe(true)

    // Tab B polling or cancelling must NEVER clear Tab A's session or leave edA.interactionActive stuck.
    expect(isQuadTransformActive(edB)).toBe(false)
    expect(isQuadTransformActive(edA)).toBe(true)
    expect(quadTransformSnapshot(edA)).not.toBeNull()
    cancelQuadTransform(edB)
    expect(isQuadTransformActive(edA)).toBe(true)
    expect(edA.interactionActive).toBe(true)

    // Cancelling Tab A cleanly rolls back and releases interactionActive.
    cancelQuadTransform(edA)
    expect(isQuadTransformActive(edA)).toBe(false)
    expect(edA.interactionActive).toBe(false)
  })

  test('requestQuadTransform rejects layers inside a hidden ancestor group', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Hidden parent')
    const hiddenGroup = node('group', 0, 0, 200, 200)
    hiddenGroup.visible = false
    const child = node('rectangle', 20, 20, 80, 60)
    child.visible = true
    hiddenGroup.children = [child.id]
    doc.nodes = { [hiddenGroup.id]: hiddenGroup, [child.id]: child }
    doc.pages[0].children = [hiddenGroup.id]

    const editor = makeEditor(doc)
    editor.select([child.id])
    expect(requestQuadTransform(editor)).toBe(false)
    expect(isQuadTransformActive(editor)).toBe(false)
  })

  test('quad-transform-session localizes error and undo labels in English and isolates throwing listeners', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Locale & emit')
    const oval = node('ellipse', 0, 0, 100, 80)
    const rect = node('rectangle', 150, 0, 100, 60)
    doc.nodes = { [oval.id]: oval, [rect.id]: rect }
    doc.pages[0].children = [oval.id, rect.id]

    const editor = makeEditor(doc)
    let secondCalled = 0
    const unsub1 = subscribeQuadTransform(() => { throw new Error('boom') })
    const unsub2 = subscribeQuadTransform(() => { secondCalled++ })

    try {
      editor.select([oval.id])
      expect(() => requestQuadTransform(editor)).not.toThrow()
      expect(isQuadTransformActive(editor)).toBe(true)
      expect(secondCalled).toBeGreaterThan(0)

      // Single-corner perspective drag on an ellipse sets an English error (zero Han characters).
      moveQuadCorner(editor, 0, { x: -20, y: -15 }, { singleCorner: true })
      const err = quadTransformSnapshot(editor)?.error
      expect(err).toBeTruthy()
      expect(err).not.toMatch(/[\u4e00-\u9fff]/)
      cancelQuadTransform(editor)

      // Under en-US, committing a transform on a rectangle uses English undo label.
      vi.spyOn(interfacePreference, 'getSnapshot').mockReturnValue({
        ...interfacePreference.getSnapshot(),
        locale: 'en-US' as InterfaceLocale,
      })
      editor.select([rect.id])
      expect(requestQuadTransform(editor)).toBe(true)
      moveQuadCorner(editor, 0, { x: 130, y: -10 }, { singleCorner: true })
      endQuadTransform(editor)
      expect(editor.state.message).toBe('Quad Transform')
      expect(editor.state.message).not.toMatch(/[\u4e00-\u9fff]/)
    } finally {
      unsub1()
      unsub2()
    }
  })
})
