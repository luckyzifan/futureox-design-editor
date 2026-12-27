// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { blank, defaultTextStyle, node, paint, uid } from './model'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { SketchLayerStyle } from './SketchLayerStyle'
import { SketchMultiLayerStylePicker, SketchMultiTextStylePicker } from './SketchMultiLayerStylePicker'
import { SketchStyleRenameDialog } from './SketchStyleRenameDialog'
import { requestSketchStyleRename } from './sketch-text-style'

let host: HTMLDivElement
let root: Root
const editors: Editor[] = []

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root.unmount())
  host.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  localStorage.clear()
  interfacePreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function makeEditor(doc = blank('Test 6550')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function render(element: React.ReactNode) {
  await act(async () => { root.render(element) })
  await act(async () => { await Promise.resolve() })
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('#6550 Sketch shared style lock, modal ownership, and Escape hierarchy', () => {
  test('SketchMultiLayerStylePicker refuses direct-locked and ancestor-locked targets on create/update/apply', async () => {
    const doc = blank('Locked multi styles')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    const r1 = node('rectangle', 0, 0, 40, 40)
    r1.fills = [paint('#ff0000')]
    r1.locked = true
    const r2 = node('rectangle', 60, 0, 40, 40)
    r2.fills = [paint('#00ff00')]
    r2.locked = true
    doc.nodes[r1.id] = r1
    doc.nodes[r2.id] = r2
    doc.pages[0].children = [r1.id, r2.id]
    const editor = makeEditor(doc)
    await render(
      <PendingEditContext.Provider value={editor}>
        <SketchMultiLayerStylePicker editor={editor} nodes={[r1, r2]} />
      </PendingEditContext.Provider>,
    )
    expect(host.querySelector('[data-testid="multi-sketch-layer-style"]')).toBeNull()

    // Mixed selection: one unlocked layer + one ancestor-locked layer.
    const doc2 = blank('Ancestor locked multi styles')
    doc2.schemaVersion = 38
    doc2.designSystem = emptySystem()
    doc2.designSystem.styles.card = {
      name: 'Card',
      kind: 'paint',
      value: [paint('#111111')],
      strokes: [],
      effects: [],
    }
    const unlocked = node('rectangle', 0, 0, 40, 40)
    unlocked.fills = [paint('#ff0000')]
    unlocked.styleRefs = { fills: 'card' }
    unlocked.sketchLayerStyleOverridden = true
    const lockedFrame = node('frame', 60, 0, 100, 100)
    lockedFrame.locked = true
    const childLocked = node('rectangle', 10, 10, 40, 40)
    childLocked.fills = [paint('#00ff00')]
    childLocked.styleRefs = { fills: 'card' }
    childLocked.sketchLayerStyleOverridden = true
    lockedFrame.children = [childLocked.id]
    doc2.nodes[unlocked.id] = unlocked
    doc2.nodes[lockedFrame.id] = lockedFrame
    doc2.nodes[childLocked.id] = childLocked
    doc2.pages[0].children = [unlocked.id, lockedFrame.id]
    const editor2 = makeEditor(doc2)
    await render(
      <PendingEditContext.Provider value={editor2}>
        <SketchMultiLayerStylePicker editor={editor2} nodes={[unlocked, childLocked]} />
      </PendingEditContext.Provider>,
    )
    // #7607 fail-closed: mixed [unlocked, ancestor-locked] disables controls and mutates neither layer.
    const resetBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Reset Layer Style"]')
    const updateBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Update Layer Style"]')
    const createBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Create Layer Style"]')
    const selectBtn = host.querySelector<HTMLButtonElement>('[data-testid="multi-sketch-layer-style-select"]')
    expect(resetBtn?.disabled).toBe(true)
    expect(updateBtn?.disabled).toBe(true)
    expect(createBtn?.disabled).toBe(true)
    expect(selectBtn?.disabled).toBe(true)
    await act(async () => { resetBtn?.click() })
    expect(editor2.authoredDocument.nodes[unlocked.id].fills[0].color).toBe('#ff0000')
    expect(editor2.authoredDocument.nodes[childLocked.id].fills[0].color).toBe('#00ff00')
    expect(editor2.authoredDocument.nodes[childLocked.id].sketchLayerStyleOverridden).toBe(true)

    // Unlocked-only selection still resets/updates/creates while leaving ancestor-locked childLocked untouched.
    await render(
      <PendingEditContext.Provider value={editor2}>
        <SketchMultiLayerStylePicker
          editor={editor2}
          nodes={[editor2.state.doc.nodes[unlocked.id]]}
        />
      </PendingEditContext.Provider>,
    )
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Reset Layer Style"]')?.click()
    })
    expect(editor2.authoredDocument.nodes[unlocked.id].fills[0].color).toBe('#111111')
    expect(editor2.authoredDocument.nodes[childLocked.id].fills[0].color).toBe('#00ff00')
    expect(editor2.authoredDocument.nodes[childLocked.id].sketchLayerStyleOverridden).toBe(true)

    // Override unlocked again and Update Layer Style -> updates style, leaves ancestor-locked childLocked untouched.
    editor2.update([unlocked.id], n => { n.fills = [paint('#ff0000')]; n.sketchLayerStyleOverridden = true }, 'override')
    await render(
      <PendingEditContext.Provider value={editor2}>
        <SketchMultiLayerStylePicker
          editor={editor2}
          nodes={[editor2.state.doc.nodes[unlocked.id]]}
        />
      </PendingEditContext.Provider>,
    )
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Update Layer Style"]')?.click()
    })
    expect((editor2.authoredDocument.designSystem?.styles.card.value as { color: string }[])[0].color).toBe('#ff0000')
    expect(editor2.authoredDocument.nodes[childLocked.id].fills[0].color).toBe('#00ff00')

    // Create new style on unlocked selection leaves ancestor-locked childLocked untouched.
    await render(
      <PendingEditContext.Provider value={editor2}>
        <SketchMultiLayerStylePicker
          editor={editor2}
          nodes={[editor2.state.doc.nodes[unlocked.id]]}
        />
      </PendingEditContext.Provider>,
    )
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Create Layer Style"]')?.click()
    })
    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="Layer style name"]')
    expect(nameInput).not.toBeNull()
    await act(async () => {
      if (nameInput) setInputValue(nameInput, 'ForcedStyle')
    })
    await act(async () => {
      host.querySelector<HTMLFormElement>('form.sketch-layer-style-create')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    const afterUnlocked = editor2.authoredDocument.nodes[unlocked.id]
    const afterLockedChild = editor2.authoredDocument.nodes[childLocked.id]
    expect(afterUnlocked.styleRefs?.fills).not.toBe('card')
    expect(afterLockedChild.styleRefs?.fills).toBe('card')
    expect(afterLockedChild.fills[0].color).toBe('#00ff00')
  })

  test('SketchMultiTextStylePicker ignores ancestor-locked text nodes and disables Update for readonly library styles', async () => {
    const doc = blank('Readonly library multi styles')
    doc.schemaVersion = 38
    const system = doc.designSystem = emptySystem()
    const libId = uid()
    system.libraries[libId] = { name: 'External Kit', version: 1, digest: 'd', componentIds: [], nodeMap: {} }
    system.styles[`${libId}/layer-remote`] = { name: 'Lib Layer', kind: 'paint', value: [paint('#333333')], strokes: [], effects: [] }
    system.styles[`${libId}/text-remote`] = { name: 'Lib Text', kind: 'text', value: { ...defaultTextStyle(), fontSize: 18 } }

    const r1 = node('rectangle', 0, 0, 40, 40)
    r1.styleRefs = { fills: `${libId}/layer-remote` }
    const r2 = node('rectangle', 50, 0, 40, 40)

    const lockedParent = node('frame', 0, 60, 120, 60)
    lockedParent.locked = true
    const tLocked = node('text', 5, 5, 80, 20)
    tLocked.styleRefs = { textStyle: `${libId}/text-remote` }
    lockedParent.children = [tLocked.id]
    const t1 = node('text', 0, 130, 80, 20)
    t1.styleRefs = { textStyle: `${libId}/text-remote` }
    const t2 = node('text', 90, 130, 80, 20)

    for (const n of [r1, r2, lockedParent, tLocked, t1, t2]) doc.nodes[n.id] = n
    doc.pages[0].children = [r1.id, r2.id, lockedParent.id, t1.id, t2.id]
    const editor = makeEditor(doc)

    // Mixed layer selection with only readonly library style -> Update button disabled.
    await render(
      <PendingEditContext.Provider value={editor}>
        <SketchMultiLayerStylePicker editor={editor} nodes={[r1, r2]} />
      </PendingEditContext.Provider>,
    )
    const layerUpdate = host.querySelector<HTMLButtonElement>('button[aria-label="Update Layer Style"]')
    expect(layerUpdate?.disabled).toBe(true)

    // Ancestor-locked-only text selection -> picker returns null.
    await render(
      <PendingEditContext.Provider value={editor}>
        <SketchMultiTextStylePicker editor={editor} nodes={[tLocked]} />
      </PendingEditContext.Provider>,
    )
    expect(host.querySelector('[data-testid="multi-sketch-text-style"]')).toBeNull()

    // Mixed text selection with only readonly library text style -> Update button disabled.
    await render(
      <PendingEditContext.Provider value={editor}>
        <SketchMultiTextStylePicker editor={editor} nodes={[t1, t2]} />
      </PendingEditContext.Provider>,
    )
    const textUpdate = host.querySelector<HTMLButtonElement>('button[aria-label="Update Text Style"]')
    expect(textUpdate?.disabled).toBe(true)
  })

  test('SketchStyleRenameDialog activates useModalOwnership when opened and restores focus on close', async () => {
    const doc = blank('Rename dialog modal')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.styles.card = { name: 'Card', kind: 'paint', value: [paint('#123456')], strokes: [], effects: [] }
    const editor = makeEditor(doc)

    const bg = document.createElement('div')
    bg.setAttribute('data-testid', 'background-shell')
    const opener = document.createElement('button')
    opener.textContent = 'Trigger Rename'
    const outside = document.createElement('button')
    outside.textContent = 'Outside Control'
    bg.append(opener, outside)
    document.body.append(bg)

    await render(<SketchStyleRenameDialog editor={editor} />)
    expect(document.querySelector('[data-testid="sketch-style-rename-dialog"]')).toBeNull()

    opener.focus()
    expect(document.activeElement).toBe(opener)

    await act(async () => {
      requestSketchStyleRename('layer', 'card', 'Card')
    })

    const dialog = document.querySelector<HTMLElement>('[data-testid="sketch-style-rename-dialog"]')
    const input = document.querySelector<HTMLInputElement>('#sketch-style-rename-input')
    expect(dialog).not.toBeNull()
    expect(input).not.toBeNull()
    expect(bg.hasAttribute('inert')).toBe(true)
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.activeElement).toBe(input)

    // Focus attempting to escape outside is pulled back inside the dialog.
    await act(async () => {
      outside.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    })
    expect(dialog?.contains(document.activeElement)).toBe(true)

    // Closing via Escape restores background inert, body overflow, and opener focus.
    await act(async () => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[data-testid="sketch-style-rename-dialog"]')).toBeNull()
    expect(bg.hasAttribute('inert')).toBe(false)
    expect(document.body.style.overflow).toBe('')
    expect(document.activeElement).toBe(opener)
    await act(async () => { requestSketchStyleRename('layer', 'card', 'Card') })
    const other = structuredClone(doc)
    other.designSystem!.styles.card.name = 'New session'
    await act(async () => { editor.load(other, true) })
    await act(async () => {
      document.querySelector('#sketch-style-rename-input')?.closest('form')?.dispatchEvent(new Event('submit', { bubbles:true, cancelable:true }))
    })
    expect(editor.authoredDocument.designSystem?.styles.card.name).toBe('New session')
    expect(document.querySelector('[data-testid="sketch-style-rename-dialog"]')).toBeNull()
  })

  test('SketchLayerStyle Esc closes open update listbox before update bar and excludes readonly library styles', async () => {
    const doc = blank('Layer style update bar')
    doc.schemaVersion = 38
    const system = doc.designSystem = emptySystem()
    const libId = uid()
    system.libraries[libId] = { name: 'External Kit', version: 1, digest: 'd', componentIds: [], nodeMap: {} }
    system.styles.local = { name: 'Local Card', kind: 'paint', value: [paint('#111111')], strokes: [], effects: [] }
    system.styles[`${libId}/remote`] = { name: 'Readonly Lib Card', kind: 'paint', value: [paint('#222222')], strokes: [], effects: [] }
    const rect = node('rectangle', 0, 0, 60, 60)
    rect.fills = [paint('#ff0000')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])

    await render(
      <PendingEditContext.Provider value={editor}>
        <SketchLayerStyle editor={editor} node={rect} />
      </PendingEditContext.Provider>,
    )

    // Open update target bar.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Update layer style"]')?.click()
    })
    const updateBar = host.querySelector<HTMLElement>('.sketch-layer-style-update')
    expect(updateBar).not.toBeNull()

    // Open inline MenuSelect listbox inside the update bar.
    const selectTrigger = updateBar?.querySelector<HTMLButtonElement>('.menu-select-trigger')
    expect(selectTrigger).not.toBeNull()
    await act(async () => { selectTrigger?.click() })

    const listbox = document.querySelector<HTMLElement>('[role="listbox"]')
    expect(listbox).not.toBeNull()
    const optionValues = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
      .map(option => option.getAttribute('data-value'))
    expect(optionValues).toContain('local')
    expect(optionValues).not.toContain(`${libId}/remote`)

    // First Escape closes only the listbox; the update bar stays open.
    await act(async () => {
      const focused = (document.activeElement as HTMLElement | null) ?? listbox
      focused?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[role="listbox"]')).toBeNull()
    expect(host.querySelector('.sketch-layer-style-update')).not.toBeNull()

    // Second Escape closes the update bar itself.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('.sketch-layer-style-update')).toBeNull()

    // Clicking an editable local option inside the portaled MenuSelect updates the style cleanly.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Update layer style"]')?.click()
    })
    const selectTrigger2 = host.querySelector<HTMLButtonElement>('.sketch-layer-style-update .menu-select-trigger')
    await act(async () => { selectTrigger2?.click() })
    const localOption = document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="local"]')
    expect(localOption).not.toBeNull()
    await act(async () => {
      localOption?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
      localOption?.click()
    })
    expect((editor.authoredDocument.designSystem?.styles.local.value as { color: string }[])[0].color).toBe('#ff0000')
    expect(host.querySelector('.sketch-layer-style-update')).toBeNull()

    // When only readonly library styles exist, Update button is disabled on unlinked layers.
    const docReadonlyOnly = blank('Readonly only')
    docReadonlyOnly.schemaVersion = 38
    const sys2 = docReadonlyOnly.designSystem = emptySystem()
    sys2.libraries[libId] = { name: 'External Kit', version: 1, digest: 'd', componentIds: [], nodeMap: {} }
    sys2.styles[`${libId}/remote`] = { name: 'Readonly Lib Card', kind: 'paint', value: [paint('#222222')], strokes: [], effects: [] }
    const rect2 = node('rectangle', 0, 0, 60, 60)
    docReadonlyOnly.nodes[rect2.id] = rect2
    docReadonlyOnly.pages[0].children = [rect2.id]
    const editor2 = makeEditor(docReadonlyOnly)
    editor2.select([rect2.id])
    await render(
      <PendingEditContext.Provider value={editor2}>
        <SketchLayerStyle editor={editor2} node={rect2} />
      </PendingEditContext.Provider>,
    )
    // Ancestor-locked layer disables SketchLayerStyle controls.
    const docLocked = blank('Ancestor locked single style')
    docLocked.schemaVersion = 38
    docLocked.designSystem = emptySystem()
    docLocked.designSystem.styles.local = { name: 'Local Card', kind: 'paint', value: [paint('#111111')], strokes: [], effects: [] }
    const lockedParent = node('frame', 0, 0, 120, 120)
    lockedParent.locked = true
    const child = node('rectangle', 10, 10, 40, 40)
    lockedParent.children = [child.id]
    docLocked.nodes[lockedParent.id] = lockedParent
    docLocked.nodes[child.id] = child
    docLocked.pages[0].children = [lockedParent.id]
    const editorLocked = makeEditor(docLocked)
    editorLocked.select([child.id])
    await render(
      <PendingEditContext.Provider value={editorLocked}>
        <SketchLayerStyle editor={editorLocked} node={child} />
      </PendingEditContext.Provider>,
    )
    expect(host.querySelector<HTMLButtonElement>('[data-testid="sketch-layer-style-select"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Create layer style"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Update layer style"]')?.disabled).toBe(true)
  })
})
