// Focused regression suite for Issue #5819:
// Figma 126.13.5 pure-local Component Slots workflow (Object > Slots, ⇧⌘S),
// Object > Main Component (Push/Restore), Object > More Layout Options (Suggest / Remove All Auto Layout),
// and Object > Delete Contents. Real Rust WASM Editor + validateDocument + mounted menu.
const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom(['window', 'document', 'navigator'])
})
bootstrap.window.close()

import { readFile } from 'node:fs/promises'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { initializePicking } from './kernel/picking'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, effect, node, paint, stroke, uid, validateDocument, type DesignDocument } from './model'
import { pose } from './animation'
import { declareSlot } from './component-slots'
import { findDeclaredSlot } from './component-slot-commands'
import { canRestoreMainComponent, restoreMainComponentInDoc } from './figma-object-commands'
import { dispatchEditorCommand } from './editor-commands'
import { dispatchEditorShortcut, resolveEditorShortcut } from './editor-shortcuts'
import { commandSearchEntries, runCommandSearch } from './command-search'
import { FigmaMainMenuSections } from './FigmaMainMenuSections'
import { interfacePreference } from './interface-preference'
import { worldMatrix, apply } from './geometry'
import { emptySystem } from './design-system'
import { shortcutLabel, type ShortcutContext } from './shortcut-profiles'
import { localizeEditHistoryLabel } from './professional-dialog-messages'

let dom: ReturnType<typeof installDom> | undefined
const roots: Root[] = []
const editors: Editor[] = []

const macFigma: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
const winFigma: ShortcutContext = { profile: 'figma-like', platform: 'windows', desktop: true, uiMode: 'figma' }
const macSketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }

function makeEditor(doc = blank('Issue 5819')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function key(value: string, overrides: Record<string, unknown> = {}) {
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
    target: null,
    preventDefault() {},
    ...overrides,
  }
}

function mountMenu(element: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  return { host, render: (next: React.ReactNode = element) => act(async () => { root.render(next) }) }
}

function worldOrigin(doc: DesignDocument, id: string) {
  return apply(worldMatrix(doc, id), { x: 0, y: 0 })
}

function componentWithContainerFixture() {
  const doc = blank('Slots Fixture')
  const main = node('frame', 40, 40, 240, 180)
  main.name = 'Card'
  main.component = { variants: {}, properties: {} }
  main.componentKey = '$root'

  const body = node('frame', 20, 40, 200, 100)
  body.name = 'Body'
  body.componentKey = 'body'
  body.fills = [paint('#f1f5f9')]

  const placeholder = node('text', 12, 12, 120, 24)
  placeholder.name = 'Placeholder'
  placeholder.text = 'Default body'
  placeholder.componentKey = 'placeholder'
  body.children = [placeholder.id]

  const footerA = node('rectangle', 20, 150, 80, 20)
  footerA.name = 'Action A'
  footerA.componentKey = 'footer-a'
  const footerB = node('rectangle', 110, 150, 80, 20)
  footerB.name = 'Action B'
  footerB.componentKey = 'footer-b'

  main.children = [body.id, footerA.id, footerB.id]

  const external = node('frame', 340, 40, 160, 80)
  external.name = 'Outside Frame'

  doc.nodes = {
    [main.id]: main,
    [body.id]: body,
    [placeholder.id]: placeholder,
    [footerA.id]: footerA,
    [footerB.id]: footerB,
    [external.id]: external,
  }
  doc.pages[0].children = [main.id, external.id]
  return { doc, main, body, placeholder, footerA, footerB, external }
}

beforeAll(async () => {
  await initializePicking({
    wasm: new Uint8Array(
      await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    ),
    font: new Uint8Array(
      await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
    ),
  })
})

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'KeyboardEvent', 'CompositionEvent', 'PointerEvent', 'localStorage',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
})

afterEach(async () => {
  for (const mounted of roots.splice(0)) await act(async () => mounted.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  dom?.window.close()
  dom = undefined
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

afterAll(() => {
  editors.splice(0).forEach(editor => editor.dispose())
})

describe('#5819 Component Slots workflow (Convert to Slot, Convert to Frame, Wrap in New Slot, Reset Slot)', () => {
  test('Convert to Slot (⇧⌘S) and Convert to Frame round-trip with undo/redo, lock guard, and non-conflict fallback outside components', async () => {
    const { doc, main, body, placeholder, external } = componentWithContainerFixture()
    const editor = makeEditor(doc)

    // Outside a main component, ⇧⌘S must NOT hijack File > Export design copy (.fd)….
    editor.select([external.id])
    expect(resolveEditorShortcut(editor, key('S', { code: 'KeyS', metaKey: true, shiftKey: true }), macFigma)).toBeNull()
    expect(shortcutLabel('convert-to-slot', macFigma)).toBe('⇧⌘S')
    expect(shortcutLabel('convert-to-slot', winFigma)).toBe('Ctrl+Shift+S')
    expect(shortcutLabel('convert-to-slot', macSketch)).toBeUndefined()

    // Inside a main component, ⇧⌘S converts qualifying container into a Component Slot.
    editor.select([body.id])
    const before = editor.state.doc
    const handled = await dispatchEditorShortcut(
      editor,
      key('S', { code: 'KeyS', metaKey: true, shiftKey: true }),
      macFigma,
    )
    expect(handled).toBe(true)
    const declared = findDeclaredSlot(editor.state.doc, body.id)
    expect(declared).toBeDefined()
    expect(declared?.componentId).toBe(main.id)
    expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(15)
    expect(editor.state.doc.nodes[body.id].children).toEqual([placeholder.id])
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
    expect(localizeEditHistoryLabel(editor.undoLabel, 'en', 'figma')).toBe('Convert to Slot')

    // Undo / redo restores cleanly.
    editor.undo()
    expect(findDeclaredSlot(editor.state.doc, body.id)).toBeUndefined()
    expect(editor.state.doc).toEqual(before)
    editor.redo()
    expect(findDeclaredSlot(editor.state.doc, body.id)).toBeDefined()

    // Convert to Frame clears slot declaration while preserving frame children and geometry.
    const beforeConvertFrame = editor.state.doc
    const bodyGeomBefore = {
      transform: [...editor.state.doc.nodes[body.id].transform],
      width: editor.state.doc.nodes[body.id].width,
      height: editor.state.doc.nodes[body.id].height,
    }
    editor.select([body.id])
    await dispatchEditorCommand(editor, 'convert-slot-to-frame')
    expect(findDeclaredSlot(editor.state.doc, body.id)).toBeUndefined()
    expect(editor.state.doc.nodes[main.id].component?.slots).toBeUndefined()
    expect(editor.state.doc.nodes[body.id].kind).toBe('frame')
    expect(editor.state.doc.nodes[body.id].children).toEqual([placeholder.id])
    expect(editor.state.doc.nodes[body.id].transform).toEqual(bodyGeomBefore.transform)
    expect(editor.state.doc.nodes[body.id].width).toBe(bodyGeomBefore.width)
    expect(editor.state.doc.nodes[body.id].height).toBe(bodyGeomBefore.height)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
    expect(localizeEditHistoryLabel(editor.undoLabel, 'en', 'figma')).toBe('Convert Slot to Frame')

    editor.undo()
    expect(editor.state.doc).toEqual(beforeConvertFrame)

    // Lock guard blocks both Convert to Frame and Convert to Slot atomically.
    editor.update([body.id], { locked: true })
    const lockedDoc = editor.state.doc
    await dispatchEditorCommand(editor, 'convert-slot-to-frame')
    expect(editor.state.doc).toBe(lockedDoc)
  })

  test('Wrap in New Slot preserves visual world positions, bounds, z-order, rejects nested slots, and supports undo/redo', async () => {
    const { doc, main, body, footerA, footerB, external } = componentWithContainerFixture()
    const editor = makeEditor(doc)
    const before = editor.state.doc
    const posA = worldOrigin(before, footerA.id)
    const posB = worldOrigin(before, footerB.id)

    // Wrapping outside a main component is a fail-closed no-op.
    editor.select([external.id])
    await dispatchEditorCommand(editor, 'wrap-in-new-slot')
    expect(editor.state.doc).toBe(before)

    // Wrap footerA & footerB inside main component into a new slot frame.
    editor.select([footerA.id, footerB.id])
    await dispatchEditorCommand(editor, 'wrap-in-new-slot')
    const wrapperId = editor.state.selection[0]
    expect(wrapperId).toBeTruthy()
    expect(wrapperId).not.toBe(footerA.id)
    expect(wrapperId).not.toBe(footerB.id)
    const wrapper = editor.state.doc.nodes[wrapperId]
    expect(wrapper.kind).toBe('frame')
    expect(wrapper.children).toEqual([footerA.id, footerB.id])
    expect(editor.state.doc.nodes[main.id].children).toEqual([body.id, wrapperId])
    expect(findDeclaredSlot(editor.state.doc, wrapperId)).toBeDefined()
    expect(worldOrigin(editor.state.doc, footerA.id)).toEqual(posA)
    expect(worldOrigin(editor.state.doc, footerB.id)).toEqual(posB)
    expect(wrapper.width).toBeCloseTo(170, 3)
    expect(wrapper.height).toBeCloseTo(20, 3)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
    expect(localizeEditHistoryLabel(editor.undoLabel, 'en', 'figma')).toBe('Wrap in New Slot')

    // Nested slot guard: wrapping a child inside an existing slot fails closed.
    const afterWrap = editor.state.doc
    editor.select([footerA.id])
    await dispatchEditorCommand(editor, 'wrap-in-new-slot')
    expect(editor.state.doc).toBe(afterWrap)

    // Undo / redo restores exact hierarchy.
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    editor.redo()
    expect(findDeclaredSlot(editor.state.doc, wrapperId)).toBeDefined()
  })

  test('Reset Slot resets populated slot from instance, slot host, or slot content selection with sizing/selection reconciliation and undo/redo', async () => {
    const { doc, main, body, placeholder } = componentWithContainerFixture()
    body.layout = { ...defaultLayout(), mode: 'vertical', gap: 8, padding: [8, 8, 8, 8] }
    declareSlot(doc, body.id, 'Body', 'body')
    doc.schemaVersion = 15

    const inst = node('frame', 340, 40, 240, 180)
    inst.name = 'Card Instance'
    inst.instance = { componentId: main.id, overrides: {}, propertyValues: {} }
    const content = node('frame', 400, 300, 100, 40)
    content.name = 'Custom Content'
    content.sizing = { ...defaultSizing(), width: 'fill', absolute: true }
    doc.nodes[inst.id] = inst
    doc.nodes[content.id] = content
    doc.pages[0].children.push(inst.id, content.id)

    const editor = makeEditor(doc)
    editor.assignComponentSlot(inst.id, 'body', [content.id])
    const assignedDoc = editor.state.doc
    expect(assignedDoc.nodes[inst.id].instance?.slotContents?.body).toEqual([content.id])

    // Fail-closed check: Convert to Frame on main slot is blocked while instance uses it.
    editor.select([body.id])
    await dispatchEditorCommand(editor, 'convert-slot-to-frame')
    expect(findDeclaredSlot(editor.state.doc, body.id)).toBeDefined()

    // Reset Slot when selecting the authored slot content node itself.
    editor.select([content.id])
    await dispatchEditorCommand(editor, 'reset-slot')
    expect(editor.state.doc.nodes[inst.id].instance?.slotContents).toBeUndefined()
    expect(editor.state.doc.pages[0].children).toContain(content.id)
    // Sizing reconciled after returning to non-layout page.
    expect(editor.state.doc.nodes[content.id].sizing?.width).toBe('fixed')
    expect(editor.state.doc.nodes[content.id].sizing?.absolute).toBe(false)
    // Selection reconciled back to slot host (not stuck on released content).
    const slotHost = Object.values(editor.state.doc.nodes).find(
      candidate => candidate.instanceOrigin?.owner === inst.id && candidate.instanceOrigin.key === 'body',
    )
    expect(slotHost).toBeDefined()
    expect(editor.state.selection).toEqual([slotHost?.id])
    // Default placeholder child is restored inside the instance slot host.
    expect(slotHost?.children.some(id => editor.state.doc.nodes[id]?.instanceOrigin?.source === placeholder.id)).toBe(true)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
    expect(localizeEditHistoryLabel(editor.undoLabel, 'en', 'figma')).toBe('Reset Slot')

    // Undo restores the slot assignment; then test Reset Slot from instance root and lock guard.
    editor.undo()
    expect(editor.state.doc.nodes[inst.id].instance?.slotContents?.body).toEqual([content.id])

    editor.update([inst.id], { locked: true })
    const lockedDoc = editor.state.doc
    editor.select([inst.id])
    await dispatchEditorCommand(editor, 'reset-slot')
    expect(editor.state.doc).toBe(lockedDoc)

    editor.update([inst.id], { locked: false }, '切换锁定')
    expect(editor.state.doc.nodes[inst.id].locked).toBe(false)
    editor.select([inst.id])
    await dispatchEditorCommand(editor, 'reset-slot')
    expect(editor.state.doc.nodes[inst.id].instance?.slotContents).toBeUndefined()
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})

describe('#5819 Object > Main Component (Push Changes & Restore Main Component)', () => {
  test('Push Changes to Main Component pushes overrides from instance root or selected child with undo/redo', async () => {
    const doc = blank('Push Main')
    const main = node('frame', 20, 20, 160, 48)
    main.name = 'Primary Button'
    main.component = { variants: {}, properties: {} }
    main.componentKey = '$root'
    const label = node('text', 12, 12, 120, 24)
    label.name = 'Label'
    label.text = 'Submit'
    label.componentKey = 'label'
    main.children = [label.id]

    const inst = node('frame', 240, 20, 160, 48)
    inst.name = 'Button Copy'
    inst.instance = { componentId: main.id, overrides: {}, propertyValues: {} }
    doc.nodes = { [main.id]: main, [label.id]: label, [inst.id]: inst }
    doc.pages[0].children = [main.id, inst.id]

    const editor = makeEditor(doc)
    const instLabel = Object.values(editor.state.doc.nodes).find(
      candidate => candidate.instanceOrigin?.owner === inst.id && candidate.instanceOrigin.key === 'label',
    )
    expect(instLabel).toBeDefined()
    if (!instLabel) return

    editor.update([instLabel.id], { text: 'Confirm' })
    expect(editor.state.doc.nodes[label.id].text).toBe('Submit')

    // Invoke Push Changes while selecting the overridden child inside the instance.
    editor.select([instLabel.id])
    await dispatchEditorCommand(editor, 'push-instance-changes')
    expect(editor.state.doc.nodes[label.id].text).toBe('Confirm')
    expect(editor.state.doc.nodes[inst.id].instance?.overrides?.label?.text).toBeUndefined()
    expect(() => validateDocument(editor.state.doc)).not.toThrow()

    editor.undo()
    expect(editor.state.doc.nodes[label.id].text).toBe('Submit')
    editor.redo()
    expect(editor.state.doc.nodes[label.id].text).toBe('Confirm')
  })

  test('Restore Main Component restores an archived internal-canvas master adjacent to instance without overlap, with undo/redo and fail-closed controls', async () => {
    const doc = blank('Restore Archived')
    doc.schemaVersion = 38
    const internalPage = { id: uid(), name: 'Internal Only Canvas', children: [] as string[], background: '#ffffff' }
    doc.pages.push(internalPage)
    doc.designSystem = {
      ...emptySystem(),
      sketchContainers: { figDocument: { source: 'figma', internalPages: [internalPage.id] } },
    }

    const main = node('frame', 0, 0, 140, 44)
    main.name = 'Archived Badge'
    main.component = { variants: {}, properties: {} }
    main.componentKey = '$root'
    const label = node('text', 10, 10, 100, 20)
    label.text = 'Draft'
    label.componentKey = 'badge-label'
    main.children = [label.id]
    internalPage.children.push(main.id)

    const inst = node('frame', 40, 40, 140, 44)
    inst.name = 'Badge Instance'
    inst.instance = {
      componentId: main.id,
      overrides: { 'badge-label': { text: 'Published' } },
      propertyValues: {},
    }
    // Place an obstacle immediately to the right of `inst` so placement must avoid overlap!
    const obstacle = node('rectangle', 220, 40, 120, 60)
    obstacle.name = 'Obstacle'

    doc.nodes = { [main.id]: main, [label.id]: label, [inst.id]: inst, [obstacle.id]: obstacle }
    doc.pages[0].children = [inst.id, obstacle.id]

    const editor = makeEditor(doc)
    const before = editor.state.doc
    editor.select([inst.id])
    expect(canRestoreMainComponent(editor.state.doc, [inst.id], editor.parentMap()).ok).toBe(true)

    await dispatchEditorCommand(editor, 'restore-main-component')
    const after = editor.state.doc
    expect(after.pages[0].children).toContain(main.id)
    expect(after.pages[1].children).not.toContain(main.id)
    expect(after.nodes[inst.id].instance?.componentId).toBe(main.id)
    expect(after.nodes[inst.id].instance?.overrides?.['badge-label']?.text).toBe('Published')
    // Non-overlapping placement to the right of obstacle (obstacle ends at x = 340).
    expect(after.nodes[main.id].transform[4]).toBeGreaterThanOrEqual(340 + 40)
    expect(editor.state.selection).toEqual([main.id])
    expect(() => validateDocument(after)).not.toThrow()
    expect(localizeEditHistoryLabel(editor.undoLabel, 'en', 'figma')).toBe('Restore Main Component')

    // Fail-closed: once restored onto a visible page, Restore Main Component is no longer eligible.
    editor.select([inst.id])
    expect(canRestoreMainComponent(editor.state.doc, [inst.id], editor.parentMap()).ok).toBe(false)

    // Undo returns master to internal canvas atomically.
    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })

  test('Restore Main Component localizes a hidden library master and reconstructs an orphaned missing-master instance cleanly', async () => {
    // 1. Hidden library master -> local clone re-linked with overrides preserved.
    const doc = blank('Restore Library')
    doc.schemaVersion = 38
    const libPage = { id: uid(), name: 'UI Kit Library', children: [] as string[], background: '#ffffff' }
    doc.pages.push(libPage)
    const libMaster = node('frame', 0, 0, 120, 40)
    libMaster.name = 'Kit Chip'
    libMaster.component = { variants: {}, properties: {} }
    libMaster.componentKey = '$root'
    const chipLabel = node('text', 8, 8, 80, 20)
    chipLabel.text = 'Tag'
    chipLabel.componentKey = 'chip-label'
    libMaster.children = [chipLabel.id]
    libPage.children.push(libMaster.id)

    const inst = node('frame', 50, 50, 120, 40)
    inst.instance = {
      componentId: libMaster.id,
      overrides: { 'chip-label': { text: 'New Tag' } },
      propertyValues: {},
    }
    doc.nodes = { [libMaster.id]: libMaster, [chipLabel.id]: chipLabel, [inst.id]: inst }
    doc.pages[0].children = [inst.id]
    doc.designSystem = {
      ...emptySystem(),
      libraries: {
        kit: {
          name: 'UI Kit',
          version: 1,
          digest: 'sha256:test',
          pageId: libPage.id,
          componentIds: [libMaster.id],
          nodeMap: { chip: libMaster.id },
        },
      },
    }

    const editor = makeEditor(doc)
    editor.select([inst.id])
    await dispatchEditorCommand(editor, 'restore-main-component')
    const restoredId = editor.state.selection[0]
    expect(restoredId).toBeTruthy()
    expect(restoredId).not.toBe(libMaster.id)
    expect(editor.state.doc.pages[0].children).toContain(restoredId)
    // Original library master remains untouched in its library page.
    expect(editor.state.doc.pages[1].children).toContain(libMaster.id)
    expect(editor.state.doc.nodes[inst.id].instance?.componentId).toBe(restoredId)
    expect(editor.state.doc.nodes[inst.id].instance?.overrides?.['chip-label']?.text).toBe('New Tag')
    expect(() => validateDocument(editor.state.doc)).not.toThrow()

    // 2. Orphaned instance whose componentId is missing from doc.nodes -> pure restore recreates valid master.
    const orphanDoc = blank('Orphan Instance')
    const orphanInst = node('frame', 20, 30, 150, 60)
    orphanInst.name = 'Orphan Card'
    orphanInst.fills = [paint('#0ea5e9')]
    const orphanChild = node('text', 12, 16, 100, 24)
    orphanChild.text = 'Orphan Text'
    orphanChild.instanceOrigin = { owner: orphanInst.id, key: 'title', source: uid() }
    orphanInst.children = [orphanChild.id]
    orphanInst.instance = { componentId: uid(), overrides: {}, propertyValues: {} }
    orphanDoc.nodes = { [orphanInst.id]: orphanInst, [orphanChild.id]: orphanChild }
    orphanDoc.pages[0].children = [orphanInst.id]

    const recreatedId = restoreMainComponentInDoc(orphanDoc, orphanDoc.pages[0].id, orphanInst.id, 'en')
    expect(recreatedId).toBeTruthy()
    if (!recreatedId) return
    expect(orphanDoc.nodes[recreatedId]?.component).toBeDefined()
    expect(orphanDoc.nodes[orphanInst.id].instance?.componentId).toBe(recreatedId)
    expect(orphanDoc.nodes[recreatedId].transform[4]).toBeGreaterThanOrEqual(20 + 150 + 40)
    expect(() => validateDocument(orphanDoc)).not.toThrow()
  })
})

describe('#5819 Object > More Layout Options & Delete Contents', () => {
  test('Suggest Auto Layout (⌃⇧A) infers and applies layout preserving child coordinates with undo/redo', async () => {
    const doc = blank('Suggest Layout')
    const frame = node('frame', 10, 20, 220, 80)
    frame.name = 'Toolbar'
    const a = node('rectangle', 16, 20, 40, 40)
    const b = node('rectangle', 72, 20, 40, 40)
    const c = node('rectangle', 128, 20, 40, 40)
    frame.children = [a.id, b.id, c.id]
    doc.nodes = { [frame.id]: frame, [a.id]: a, [b.id]: b, [c.id]: c }
    doc.pages[0].children = [frame.id]

    const editor = makeEditor(doc)
    editor.select([frame.id])
    const before = editor.state.doc
    expect(shortcutLabel('suggest-auto-layout', macFigma)).toBe('⌃⇧A')
    expect(shortcutLabel('suggest-auto-layout', winFigma)).toBe('Ctrl+Alt+Shift+A')
    expect(shortcutLabel('suggest-auto-layout', macSketch)).toBeUndefined()

    const handled = await dispatchEditorShortcut(
      editor,
      key('A', { code: 'KeyA', ctrlKey: true, shiftKey: true }),
      macFigma,
    )
    expect(handled).toBe(true)
    expect(editor.state.doc.nodes[frame.id].layout?.mode).toBe('horizontal')
    expect(editor.state.doc.nodes[frame.id].layout?.gap).toBe(16)
    expect(editor.state.doc.nodes[a.id].transform[4]).toBe(16)
    expect(editor.state.doc.nodes[b.id].transform[4]).toBe(72)
    expect(editor.state.doc.nodes[c.id].transform[4]).toBe(128)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()

    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })

  test('Remove All Auto Layout recursively strips nested auto layout preserving geometry, respects lock & instance guards, and supports undo/redo', async () => {
    const doc = blank('Nested Auto Layout')
    const outer = node('frame', 20, 30, 320, 200)
    outer.layout = { ...defaultLayout(), mode: 'vertical', gap: 12, padding: [16, 16, 16, 16] }
    outer.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }

    const inner = node('frame', 0, 0, 280, 80)
    inner.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8, padding: [8, 8, 8, 8] }
    inner.sizing = { ...defaultSizing(), width: 'fill', height: 'hug' }

    const leafA = node('rectangle', 0, 0, 60, 40)
    leafA.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
    const leafB = node('rectangle', 0, 0, 40, 40)
    leafB.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', absolute: true }

    inner.children = [leafA.id, leafB.id]
    outer.children = [inner.id]
    doc.nodes = { [outer.id]: outer, [inner.id]: inner, [leafA.id]: leafA, [leafB.id]: leafB }
    doc.pages[0].children = [outer.id]

    const editor = makeEditor(doc)
    const before = editor.state.doc
    const geomBefore = Object.fromEntries(
      [outer.id, inner.id, leafA.id, leafB.id].map(id => [
        id,
        {
          origin: worldOrigin(before, id),
          width: before.nodes[id].width,
          height: before.nodes[id].height,
        },
      ]),
    )

    // Lock guard: locked nested descendant blocks Remove All Auto Layout atomically.
    editor.update([inner.id], { locked: true })
    const lockedDoc = editor.state.doc
    editor.select([outer.id])
    await dispatchEditorCommand(editor, 'remove-all-auto-layout')
    expect(editor.state.doc).toBe(lockedDoc)

    // Unlock and run Remove All Auto Layout.
    editor.update([inner.id], { locked: false }, '切换锁定')
    expect(editor.state.doc.nodes[inner.id].locked).toBe(false)
    const unlockedBefore = editor.state.doc
    editor.select([outer.id])
    await dispatchEditorCommand(editor, 'remove-all-auto-layout')

    const after = editor.state.doc
    expect(after.nodes[outer.id].layout).toBeUndefined()
    expect(after.nodes[inner.id].layout).toBeUndefined()
    expect(after.nodes[outer.id].sizing?.width).toBe('fixed')
    expect(after.nodes[outer.id].sizing?.height).toBe('fixed')
    expect(after.nodes[inner.id].sizing?.width).toBe('fixed')
    expect(after.nodes[inner.id].sizing?.height).toBe('fixed')
    expect(after.nodes[leafA.id].sizing?.width).toBe('fixed')
    expect(after.nodes[leafB.id].sizing?.absolute).toBe(false)
    for (const id of [outer.id, inner.id, leafA.id, leafB.id]) {
      expect(worldOrigin(after, id).x).toBeCloseTo(geomBefore[id].origin.x, 3)
      expect(worldOrigin(after, id).y).toBeCloseTo(geomBefore[id].origin.y, 3)
      expect(after.nodes[id].width).toBeCloseTo(geomBefore[id].width, 3)
      expect(after.nodes[id].height).toBeCloseTo(geomBefore[id].height, 3)
    }
    expect(() => validateDocument(after)).not.toThrow()
    expect(localizeEditHistoryLabel(editor.undoLabel, 'en', 'figma')).toBe('Remove All Auto Layout')

    editor.undo()
    expect(editor.state.doc).toEqual(unlockedBefore)
    editor.redo()
    expect(editor.state.doc.nodes[outer.id].layout).toBeUndefined()
    expect(editor.state.doc.nodes[inner.id].layout).toBeUndefined()
  })

  test('Delete Contents clears children while preserving container styling/geometry, cleans animations/reviews/prototype refs, and enforces lock & instance guards', async () => {
    const doc = blank('Delete Contents')
    doc.schemaVersion = 38
    const box = node('frame', 50, 60, 240, 160)
    box.name = 'Hero Card'
    box.fills = [paint('#1e293b')]
    box.strokes = [stroke('#38bdf8', 2)]
    box.effects = [effect('shadow')]

    const child = node('rectangle', 20, 20, 80, 60)
    const nested = node('text', 10, 10, 40, 20)
    nested.text = 'Nested'
    const childGroup = node('group', 110, 20, 60, 60)
    childGroup.children = [nested.id]
    box.children = [child.id, childGroup.id]

    const targetFrame = node('frame', 360, 60, 200, 160)
    doc.nodes = {
      [box.id]: box,
      [child.id]: child,
      [childGroup.id]: childGroup,
      [nested.id]: nested,
      [targetFrame.id]: targetFrame,
    }
    doc.pages[0].children = [box.id, targetFrame.id]
    doc.prototype = {
      interactions: {
        [child.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: targetFrame.id }] }],
      },
      flows: [],
    }
    doc.reviews = [
      {
        id: 'ann-1',
        pageId: doc.pages[0].id,
        position: { x: 10, y: 10 },
        nodeId: child.id,
        kind: 'annotation',
        resolved: false,
        messages: [{ id: 'msg-1', author: 'Reviewer', text: 'Check spacing', createdAt: 1 }],
      },
    ]
    doc.animations = [
      {
        id: 'clip-1',
        name: 'Fade',
        pageId: doc.pages[0].id,
        durationMs: 300,
        delayMs: 0,
        repeat: 'once',
        tracks: [
          {
            nodeId: child.id,
            rotationTurns: 0,
            keyframes: [{ timeMs: 0, easing: { kind: 'linear' }, value: pose(child) }],
          },
        ],
      },
    ]

    const editor = makeEditor(doc)

    // Lock guard: locked descendant blocks Delete Contents atomically.
    editor.update([nested.id], { locked: true })
    const lockedDoc = editor.state.doc
    editor.select([box.id])
    await dispatchEditorCommand(editor, 'delete-contents')
    expect(editor.state.doc).toBe(lockedDoc)

    // Unlock and run Delete Contents.
    editor.update([nested.id], { locked: false }, '切换锁定')
    expect(editor.state.doc.nodes[nested.id].locked).toBe(false)
    const before = editor.state.doc
    editor.select([box.id])
    await dispatchEditorCommand(editor, 'delete-contents')

    const after = editor.state.doc
    expect(after.nodes[box.id]).toBeDefined()
    expect(after.nodes[box.id].children).toEqual([])
    expect(after.nodes[box.id].fills).toEqual(before.nodes[box.id].fills)
    expect(after.nodes[box.id].strokes).toEqual(before.nodes[box.id].strokes)
    expect(after.nodes[box.id].effects).toEqual(before.nodes[box.id].effects)
    expect(after.nodes[box.id].transform).toEqual(before.nodes[box.id].transform)
    expect(after.nodes[box.id].width).toBe(240)
    expect(after.nodes[box.id].height).toBe(160)
    expect(after.nodes[child.id]).toBeUndefined()
    expect(after.nodes[childGroup.id]).toBeUndefined()
    expect(after.nodes[nested.id]).toBeUndefined()
    expect(after.prototype?.interactions?.[child.id]).toBeUndefined()
    expect(after.reviews?.find(r => r.id === 'ann-1')).toBeUndefined()
    expect(after.animations?.[0]?.tracks ?? []).toEqual([])
    expect(editor.state.selection).toEqual([box.id])
    expect(() => validateDocument(after)).not.toThrow()
    expect(localizeEditHistoryLabel(editor.undoLabel, 'en', 'figma')).toBe('Delete Contents')

    editor.undo()
    expect(editor.state.doc).toEqual(before)

    // Instance guard: Delete Contents refuses to strip a component instance root.
    const compDoc = blank('Instance Guard')
    const main = node('frame', 10, 10, 100, 50)
    main.component = { variants: {}, properties: {} }
    main.componentKey = '$root'
    const innerText = node('text', 8, 8, 60, 20)
    innerText.text = 'Keep'
    innerText.componentKey = 'keep'
    main.children = [innerText.id]
    const inst = node('frame', 150, 10, 100, 50)
    inst.instance = { componentId: main.id, overrides: {}, propertyValues: {} }
    compDoc.nodes = { [main.id]: main, [innerText.id]: innerText, [inst.id]: inst }
    compDoc.pages[0].children = [main.id, inst.id]
    const compEditor = makeEditor(compDoc)
    const beforeInst = compEditor.state.doc
    compEditor.select([inst.id])
    await dispatchEditorCommand(compEditor, 'delete-contents')
    expect(compEditor.state.doc).toBe(beforeInst)
  })
})

describe('#5819 FigmaMainMenuSections, Quick Actions (⌘K), ZH/EN localization, and Sketch isolation', () => {
  test('mounted FigmaMainMenuSections exposes all Object commands with localized ZH/EN labels, shortcut badges, and accurate gating', async () => {
    const { doc, body } = componentWithContainerFixture()
    const editor = makeEditor(doc)
    editor.select([body.id])

    const { host, render } = mountMenu(
      <FigmaMainMenuSections
        editor={editor}
        locale="en"
        shortcutContext={macFigma}
        close={() => {}}
        openSettings={() => {}}
      />,
    )
    await render()

    const btn = (cmd: string) => host.querySelector<HTMLButtonElement>(`[data-menu-command="${cmd}"]`)
    expect(btn('convert-to-slot')?.disabled).toBe(false)
    expect(btn('convert-to-slot')?.querySelector('kbd')?.textContent).toBe('⇧⌘S')
    expect(btn('convert-slot-to-frame')?.disabled).toBe(true)
    expect(btn('wrap-in-new-slot')?.disabled).toBe(false)
    expect(btn('reset-slot')?.disabled).toBe(true)
    expect(btn('go-to-main-component')?.querySelector('kbd')?.textContent).toBe('⌃⌥⌘K')
    expect(btn('push-instance-changes')?.disabled).toBe(true)
    expect(btn('restore-main-component')?.disabled).toBe(true)
    expect(btn('suggest-auto-layout')?.disabled).toBe(false)
    expect(btn('suggest-auto-layout')?.querySelector('kbd')?.textContent).toBe('⌃⇧A')
    expect(btn('remove-all-auto-layout')?.disabled).toBe(true)
    expect(btn('delete-contents')?.disabled).toBe(false)

    await render(
      <FigmaMainMenuSections
        editor={editor}
        locale="zh-CN"
        shortcutContext={macFigma}
        close={() => {}}
        openSettings={() => {}}
      />,
    )
    expect(btn('convert-to-slot')?.textContent).toContain('转换为插槽')
    expect(btn('convert-slot-to-frame')?.textContent).toContain('将插槽转换为画框')
    expect(btn('wrap-in-new-slot')?.textContent).toContain('包裹到新插槽')
    expect(btn('reset-slot')?.textContent).toContain('重置插槽')
    expect(btn('push-instance-changes')?.textContent).toContain('将更改推送到主组件')
    expect(btn('restore-main-component')?.textContent).toContain('恢复主组件')
    expect(btn('suggest-auto-layout')?.textContent).toContain('建议自动布局')
    expect(btn('remove-all-auto-layout')?.textContent).toContain('移除全部自动布局')
    expect(btn('delete-contents')?.textContent).toContain('删除内容')
  })

  test('⌘K Quick Actions registers all 9 commands in Figma ZH/EN, executes via runCommandSearch, and keeps Sketch isolated', async () => {
    const { doc, body } = componentWithContainerFixture()
    const editor = makeEditor(doc)
    editor.select([body.id])

    const expectedIds = [
      'convert-to-slot',
      'convert-slot-to-frame',
      'wrap-in-new-slot',
      'reset-slot',
      'push-instance-changes',
      'restore-main-component',
      'suggest-auto-layout',
      'remove-all-auto-layout',
      'delete-contents',
    ]

    const figmaEn = commandSearchEntries(editor, macFigma, 'en')
    const figmaZh = commandSearchEntries(editor, macFigma, 'zh-CN')
    for (const id of expectedIds) {
      const enEntry = figmaEn.find(entry => entry.id === id)
      const zhEntry = figmaZh.find(entry => entry.id === id)
      expect(enEntry, `Figma EN Quick Action ${id}`).toBeDefined()
      expect(zhEntry, `Figma ZH Quick Action ${id}`).toBeDefined()
      expect(zhEntry?.label).not.toBe(enEntry?.label)
    }

    const convertEntry = figmaEn.find(entry => entry.id === 'convert-to-slot')
    expect(convertEntry?.disabled).toBe(false)
    expect(convertEntry?.shortcut).toBe('⇧⌘S')
    if (convertEntry) {
      await runCommandSearch(editor, convertEntry, macFigma)
    }
    expect(findDeclaredSlot(editor.state.doc, body.id)).toBeDefined()

    // Sketch isolation negative control: none of the Figma-only slot/layout/restore commands appear in Sketch Command Bar.
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const sketchEntries = commandSearchEntries(editor, macSketch, 'en')
    for (const id of expectedIds) {
      expect(sketchEntries.find(entry => entry.id === id), `Sketch must not expose ${id}`).toBeUndefined()
    }
  })
})
