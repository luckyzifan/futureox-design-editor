// @vitest-environment jsdom
// Regression suite for #6259: multi-selection export duplicate names, mixed
// preset add, sync-edit text ancestor locks, and bound-text detaching.
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { applyMultiEditText } from './multi-edit'
import { buildMultiSelectionExportFiles } from './multi-selection-export'
import { MultiSelectionExportPanel } from './MultiSelectionExportPanel'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { blank, defaultTextStyle, node, type DesignDocument, type DesignNode } from './model'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'

const exportImageMock = vi.hoisted(() => vi.fn(async () => ({
  name: 'export',
  blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
  width: 10,
  height: 10,
  backend: 'cpu' as const,
  scale: 1,
})))

vi.mock('./export', () => ({ exportImage: exportImageMock }))

const roots: Root[] = []
const editors: Editor[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function render(element: ReactElement) {
  const root = createRoot(document.getElementById('root')!)
  roots.push(root)
  await act(async () => { root.render(element) })
}

function addNode(doc: DesignDocument, item: DesignNode, parent?: DesignNode) {
  doc.nodes[item.id] = item
  ;(parent ? parent.children : doc.pages[0].children).push(item.id)
  return item
}

function textNode(name: string, text: string, x = 0, y = 0) {
  const item = node('text', x, y, 120, 32)
  item.name = name
  item.text = text
  return item
}

function setTextareaValue(input: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  exportImageMock.mockClear()
})

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount() })
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('#6259 multi-selection export', () => {
  test('same-named layers and shared suffixes produce collision-free names instead of failing', async () => {
    const doc = blank('SameNameExport')
    const items = [0, 1, 2].map(index => {
      const item = node('rectangle', index * 100, 0, 80, 60)
      item.name = '矩形'
      item.exportSettings = [{ id: `setting-${index}`, format: 'png', scale: 1, suffix: '' }]
      return addNode(doc, item)
    })
    const ids = items.map(item => item.id)
    const files = await buildMultiSelectionExportFiles(doc, doc.pages[0].id, ids, {
      figmaMode: true, encoding: '',
    })
    expect(files).toHaveLength(3)
    expect(files[0].name).toBe('矩形.png')
    const names = files.map(file => file.name)
    expect(new Set(names.map(name => name.normalize('NFC').toLowerCase())).size).toBe(3)
    expect(names.every(name => name.endsWith('.png'))).toBe(true)

    // A selection-wide suffix previously wrote the same suffix onto every layer
    // and still collided; automatic numbering keeps every exported path unique.
    for (const item of items) item.exportSettings![0].suffix = '_icon'
    const suffixed = await buildMultiSelectionExportFiles(doc, doc.pages[0].id, ids, {
      figmaMode: true, encoding: '',
    })
    const suffixedNames = suffixed.map(file => file.name)
    expect(suffixedNames).toHaveLength(3)
    expect(new Set(suffixedNames.map(name => name.normalize('NFC').toLowerCase())).size).toBe(3)
    expect(suffixedNames.every(name => name.includes('_icon') && name.endsWith('.png'))).toBe(true)
  })

  test('unique layer names keep their exact authored export paths', async () => {
    const doc = blank('UniqueExport')
    const card = node('rectangle', 0, 0, 80, 60)
    card.name = 'Card'
    card.exportSettings = [{ id: 'card-setting', format: 'png', scale: 2, suffix: '@2x' }]
    const icon = node('rectangle', 100, 0, 80, 60)
    icon.name = 'Icon'
    icon.exportSettings = [{ id: 'icon-setting', format: 'svg', scale: 1, suffix: '' }]
    addNode(doc, card)
    addNode(doc, icon)
    const files = await buildMultiSelectionExportFiles(doc, doc.pages[0].id, [card.id, icon.id], {
      figmaMode: true, encoding: '',
    })
    expect(files.map(file => file.name)).toEqual(['Card@2x.png', 'Icon.svg'])
  })

  test('plus adds missing presets in a mixed selection without adding a duplicate 2x to existing presets', async () => {
    const doc = blank('MixedPresets')
    const withPreset = [0, 1, 2].map(index => {
      const item = node('rectangle', index * 100, 0, 80, 60)
      item.exportSettings = [{ id: `preset-${index}`, format: 'png', scale: 1, suffix: '' }]
      return addNode(doc, item)
    })
    const missing = addNode(doc, node('rectangle', 300, 0, 80, 60))
    const editor = makeEditor(doc)
    editor.select([...withPreset, missing].map(item => item.id))

    await render(
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionExportPanel editor={editor} nodes={[...withPreset, missing]} sketch={false} removeStacks={false} />
      </PendingEditContext.Provider>,
    )

    const add = document.querySelector<HTMLButtonElement>('button[aria-label="Add export setting to selection"]')!
    expect(add.disabled).toBe(false)
    await act(async () => { add.click() })

    for (const item of withPreset) {
      const settings = editor.state.doc.nodes[item.id].exportSettings!
      expect(settings).toHaveLength(1)
      expect(settings[0]).toMatchObject({ format: 'png', scale: 1, suffix: '' })
    }
    const filled = editor.state.doc.nodes[missing.id].exportSettings!
    expect(filled).toHaveLength(1)
    expect(filled[0]).toMatchObject({ format: 'png', scale: 1, suffix: '' })
  })
})

describe('#6259 sync-edit text', () => {
  test('applyMultiEditText skips text inside a locked ancestor and returns false when all targets are locked', () => {
    const doc = blank('LockedEdit')
    const frame = node('frame', 0, 0, 200, 100)
    frame.name = '画板'
    frame.locked = true
    const lockedChild = textNode('LockedChild', 'LockedChild')
    addNode(doc, lockedChild, frame)
    addNode(doc, frame)
    const free = textNode('FreeText', 'FreeText', 0, 140)
    addNode(doc, free)
    const editor = makeEditor(doc)

    expect(applyMultiEditText(editor, [free.id, lockedChild.id], 'OVERWRITTEN')).toBe(true)
    expect(editor.state.doc.nodes[free.id].text).toBe('OVERWRITTEN')
    expect(editor.state.doc.nodes[lockedChild.id].text).toBe('LockedChild')

    const version = editor.state.version
    expect(applyMultiEditText(editor, [lockedChild.id], 'LOCKED_AGAIN')).toBe(false)
    expect(editor.state.version).toBe(version)
    expect(editor.state.doc.nodes[lockedChild.id].text).toBe('LockedChild')
  })

  test('applyMultiEditText detaches text variables, keeps base text style, and syncs auto titles', () => {
    const doc = blank('BoundEdit')
    doc.schemaVersion = 6
    doc.designSystem = emptySystem()
    doc.designSystem.collections.labels = { name: 'Labels', modes: ['Light'], defaultMode: 'Light' }
    doc.designSystem.activeModes.labels = 'Light'
    doc.designSystem.variables.label = {
      name: 'LabelVar', collection: 'labels', kind: 'string', values: { Light: 'BoundOriginal' },
    }
    const first = textNode('BoundOriginal', 'BoundOriginal')
    first.bindings = { text: 'label' }
    first.fontSize = 20
    first.textStyle = { ...defaultTextStyle(), weight: 700 }
    const second = textNode('VarTxt2', 'BoundOriginal', 0, 50)
    second.bindings = { text: 'label' }
    second.fontSize = 18
    second.textStyle = { ...defaultTextStyle(), weight: 600 }
    addNode(doc, first)
    addNode(doc, second)
    const editor = makeEditor(doc)
    const firstStyle = structuredClone(editor.state.doc.nodes[first.id].textStyle!)
    const secondStyle = structuredClone(editor.state.doc.nodes[second.id].textStyle!)

    expect(applyMultiEditText(editor, [first.id, second.id], 'UserEditedText')).toBe(true)
    for (const id of [first.id, second.id]) {
      const edited = editor.state.doc.nodes[id]
      expect(edited.text).toBe('UserEditedText')
      expect(edited.bindings?.text).toBeUndefined()
    }
    expect(editor.state.doc.nodes[first.id].textStyle).toEqual(firstStyle)
    expect(editor.state.doc.nodes[second.id].textStyle).toEqual(secondStyle)
    expect(editor.state.doc.nodes[first.id].name).toBe('UserEditedText')
    expect(editor.state.doc.nodes[second.id].name).toBe('VarTxt2')

    // Re-evaluating the variable must not overwrite the detached authored text.
    editor.change('change label variable', draft => {
      draft.designSystem!.variables.label.values.Light = 'ChangedVariable'
    })
    expect(editor.state.doc.nodes[first.id].text).toBe('UserEditedText')
    expect(editor.state.doc.nodes[second.id].text).toBe('UserEditedText')

    editor.undo()
    editor.undo()
    expect(editor.state.doc.nodes[first.id].text).toBe('BoundOriginal')
    expect(editor.state.doc.nodes[first.id].bindings?.text).toBe('label')
  })

  test('multi-edit textarea edits only unlocked text layers and disables when all are effectively locked', async () => {
    const doc = blank('LockedUiEdit')
    const lockedFrame = node('frame', 0, 0, 200, 120)
    lockedFrame.name = '画板'
    lockedFrame.locked = true
    const lockedChild = textNode('LockedChild', 'LockedChild')
    addNode(doc, lockedChild, lockedFrame)
    addNode(doc, lockedFrame)
    const free = textNode('FreeText', 'FreeText', 0, 160)
    addNode(doc, free)
    const editor = makeEditor(doc)
    editor.select([free.id, lockedChild.id])

    await render(
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionInspector editor={editor} nodes={[free, lockedChild]} />
      </PendingEditContext.Provider>,
    )
    const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="multi-edit-text-input"]')!
    expect(textarea.disabled).toBe(false)
    await act(async () => { setTextareaValue(textarea, 'OVERWRITTEN') })
    expect(editor.state.doc.nodes[free.id].text).toBe('OVERWRITTEN')
    expect(editor.state.doc.nodes[lockedChild.id].text).toBe('LockedChild')

    // All targets effectively locked: the field is disabled and cannot edit.
    const allLockedDoc = blank('AllLockedUiEdit')
    const allLockedFrame = node('frame', 0, 0, 200, 160)
    allLockedFrame.name = '锁定画板'
    allLockedFrame.locked = true
    const childA = textNode('ChildA', 'ChildA')
    const childB = textNode('ChildB', 'ChildB', 0, 40)
    addNode(allLockedDoc, childA, allLockedFrame)
    addNode(allLockedDoc, childB, allLockedFrame)
    addNode(allLockedDoc, allLockedFrame)
    const lockedEditor = makeEditor(allLockedDoc)
    lockedEditor.select([childA.id, childB.id])
    const host = document.createElement('div')
    document.body.append(host)
    const lockedRoot = createRoot(host)
    roots.push(lockedRoot)
    await act(async () => {
      lockedRoot.render(
        <PendingEditContext.Provider value={lockedEditor}>
          <MultiSelectionInspector editor={lockedEditor} nodes={[childA, childB]} />
        </PendingEditContext.Provider>,
      )
    })
    const disabledTextarea = host.querySelector<HTMLTextAreaElement>('[data-testid="multi-edit-text-input"]')!
    expect(disabledTextarea.disabled).toBe(true)
    const version = lockedEditor.state.version
    await act(async () => { setTextareaValue(disabledTextarea, 'SHOULD_NOT_APPLY') })
    expect(lockedEditor.state.version).toBe(version)
    expect(lockedEditor.state.doc.nodes[childA.id].text).toBe('ChildA')
    expect(lockedEditor.state.doc.nodes[childB.id].text).toBe('ChildB')
  })
})
