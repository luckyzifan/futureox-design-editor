// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { insertInstance } from './components'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'
import { SketchAssetPicker } from './SketchAssetPicker'
import { SketchReplacementDialog, type SketchReplacementTarget } from './SketchReplacementDialog'
import { sketchSourceOverrideInventory, writeSketchSourceOverrides } from './sketch-source-overrides'

let host: HTMLDivElement
let root: Root
const editors: Editor[] = []

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  })
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
})

function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function nestedReplacementFixture(withAlternate = true) {
  const doc = blank('Nested Replace #6515')
  doc.schemaVersion = 38
  const iconA = node('frame', 0, 0, 40, 24)
  iconA.name = 'Icon/Alpha'
  iconA.component = { variants: {}, properties: {} }
  const outerMaster = node('frame', 0, 0, 140, 64)
  outerMaster.name = 'Card'
  outerMaster.component = { variants: {}, properties: {} }
  doc.nodes[iconA.id] = iconA
  doc.nodes[outerMaster.id] = outerMaster
  doc.pages[0].children = [iconA.id, outerMaster.id]
  let iconB: ReturnType<typeof node> | undefined
  if (withAlternate) {
    iconB = node('frame', 0, 80, 40, 24)
    iconB.name = 'Icon/Beta'
    iconB.component = { variants: {}, properties: {} }
    doc.nodes[iconB.id] = iconB
    doc.pages[0].children.push(iconB.id)
  }
  insertInstance(doc, iconA.id, doc.pages[0].id, { x: 10, y: 10 }, outerMaster.id)
  const editor = editorFor(doc)
  const outerInstance = editor.insertComponent(outerMaster.id)
  const nestedNode = Object.values(editor.state.doc.nodes).find(
    item => item.instanceOrigin?.owner === outerInstance && item.instance && item.id !== outerInstance,
  )
  expect(nestedNode).toBeTruthy()
  editor.select([nestedNode!.id])
  const target: SketchReplacementTarget = {
    id: nestedNode!.id,
    kind: 'symbol',
    source: nestedNode!.instance!.componentId,
    page: editor.state.page,
    generation: editor.sessionGeneration,
  }
  return { editor, iconA, iconB, outerMaster, outerInstance, nestedNode: nestedNode!, target }
}

function dispatchKey(el: Element, key: string, extra: KeyboardEventInit = {}) {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }))
}

test('#6515 SketchReplacementDialog hideNested (Cmd+Shift+H) hides nested component override even without choosing a swap target', async () => {
  const { editor, iconA, outerInstance, nestedNode, target } = nestedReplacementFixture(false)
  const onClose = vi.fn()
  await act(async () => {
    root.render(<SketchReplacementDialog editor={editor} target={target} onClose={onClose} />)
  })
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const hideToggle = document.querySelector<HTMLButtonElement>('[data-testid="sketch-asset-picker-hide-nested"]')!
  const submit = document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!
  expect(hideToggle.getAttribute('aria-checked')).toBe('false')
  await act(async () => {
    dispatchKey(dialog, 'H', { code: 'KeyH', metaKey: true, shiftKey: true })
  })
  expect(hideToggle.getAttribute('aria-checked')).toBe('true')
  expect(submit.disabled).toBe(false)
  await act(async () => { submit.click() })
  expect(onClose).toHaveBeenCalledOnce()
  const updated = editor.state.doc.nodes[nestedNode.id]
  expect(updated.visible).toBe(false)
  expect(updated.instance?.componentId).toBe(iconA.id)
  const override = editor.authoredDocument.nodes[outerInstance].instance?.overrides[nestedNode.instanceOrigin!.key]
  expect(override?.visible).toBe(false)
  // Single atomic undo restores visibility.
  editor.undo()
  expect(editor.state.doc.nodes[nestedNode.id].visible).toBe(true)
})

test('#6515 SketchReplacementDialog hideNested + chosen candidate atomically swaps and hides in one undoable edit', async () => {
  const { editor, iconA, iconB, outerInstance, nestedNode, target } = nestedReplacementFixture(true)
  const onClose = vi.fn()
  await act(async () => {
    root.render(<SketchReplacementDialog editor={editor} target={target} onClose={onClose} />)
  })
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const optionB = document.querySelector<HTMLButtonElement>(`[role="option"][data-value="${iconB!.id}"]`)!
  expect(optionB).toBeTruthy()
  await act(async () => { optionB.click() })
  await act(async () => {
    dispatchKey(dialog, 'H', { code: 'KeyH', metaKey: true, shiftKey: true })
  })
  const submit = document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!
  await act(async () => { submit.click() })
  expect(onClose).toHaveBeenCalledOnce()
  const updated = editor.state.doc.nodes[nestedNode.id]
  expect(updated.instance?.componentId).toBe(iconB!.id)
  expect(updated.visible).toBe(false)
  const override = editor.authoredDocument.nodes[outerInstance].instance?.overrides[nestedNode.instanceOrigin!.key]
  expect(override?.swapComponent).toBe(iconB!.id)
  expect(override?.visible).toBe(false)
  // Single atomic undo restores both componentId and visibility.
  editor.undo()
  const undone = editor.state.doc.nodes[nestedNode.id]
  expect(undone.instance?.componentId).toBe(iconA.id)
  expect(undone.visible).toBe(true)
})

test('#6515 SketchReplacementDialog fails closed when isVisible override is disabled on the source component', async () => {
  const { editor, outerMaster, nestedNode } = nestedReplacementFixture(true)
  editor.change('disable visibility override', draft => {
    const source = draft.nodes[outerMaster.id]
    const inventory = sketchSourceOverrideInventory(draft, source)!
    const entries = inventory.entries.map(entry => ({
      ...entry,
      canOverride: entry.overrideName.endsWith('_isVisible') ? false : entry.canOverride,
    }))
    writeSketchSourceOverrides(draft, source, entries)
  })
  const target: SketchReplacementTarget = {
    id: nestedNode.id,
    kind: 'symbol',
    source: nestedNode.instance!.componentId,
    page: editor.state.page,
    generation: editor.sessionGeneration,
  }
  const onClose = vi.fn()
  await act(async () => {
    root.render(<SketchReplacementDialog editor={editor} target={target} onClose={onClose} />)
  })
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  await act(async () => {
    dispatchKey(dialog, 'H', { code: 'KeyH', metaKey: true, shiftKey: true })
  })
  const submit = document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!
  await act(async () => { submit.click() })
  expect(onClose).not.toHaveBeenCalled()
  expect(editor.state.doc.nodes[nestedNode.id].visible).toBe(true)
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('disabled for overrides')
})

test('#6515 SketchAssetPicker keyboard navigation skips disabled options and choose() rejects disabled candidates', async () => {
  const onChoose = vi.fn()
  const onClose = vi.fn()
  await act(async () => {
    root.render(
      <SketchAssetPicker
        title="Replace"
        searchLabel="Search"
        emptyLabel="Empty"
        confirmLabel="Replace"
        candidates={[
          { id: 'd1', name: 'Disabled First', disabled: true },
          { id: 'e1', name: 'Enabled One' },
          { id: 'd2', name: 'Disabled Middle', disabled: true },
          { id: 'e2', name: 'Enabled Two' },
          { id: 'd3', name: 'Disabled Last', disabled: true },
        ]}
        onChoose={onChoose}
        onClose={onClose}
      />,
    )
  })
  const search = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="search"]')!
  const listbox = document.querySelector<HTMLElement>('[role="dialog"] [role="listbox"]')!
  const form = document.querySelector<HTMLFormElement>('[role="dialog"] form')!
  const selectedId = () => document.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]')?.dataset.value

  await act(async () => { dispatchKey(search, 'ArrowDown') })
  expect(selectedId()).toBe('e1')
  await act(async () => { dispatchKey(search, 'ArrowDown') })
  expect(selectedId()).toBe('e2')
  await act(async () => { dispatchKey(search, 'ArrowDown') })
  expect(selectedId()).toBe('e1')
  await act(async () => { dispatchKey(search, 'ArrowUp') })
  expect(selectedId()).toBe('e2')
  await act(async () => { dispatchKey(listbox, 'Home') })
  expect(selectedId()).toBe('e1')
  await act(async () => { dispatchKey(listbox, 'End') })
  expect(selectedId()).toBe('e2')

  // Clicking or double-clicking a disabled option never selects or submits it.
  const disabledBtn = document.querySelector<HTMLButtonElement>('[role="option"][data-value="d1"]')!
  await act(async () => {
    disabledBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    disabledBtn.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  })
  expect(selectedId()).toBe('e2')
  expect(onChoose).not.toHaveBeenCalled()

  // Single disabled-only candidate cannot be auto-selected or submitted via Enter/form submit.
  await act(async () => {
    root.render(
      <SketchAssetPicker
        title="Replace"
        searchLabel="Search"
        emptyLabel="Empty"
        confirmLabel="Replace"
        candidates={[{ id: 'only-disabled', name: 'Only Disabled', disabled: true }]}
        onChoose={onChoose}
        onClose={onClose}
      />,
    )
  })
  const onlySearch = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="search"]')!
  const onlySubmit = document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!
  expect(onlySubmit.disabled).toBe(true)
  await act(async () => { dispatchKey(onlySearch, 'ArrowDown') })
  expect(selectedId()).toBeUndefined()
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  expect(onChoose).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
})

test('#6515 SketchAssetPicker follows rendered visual tree order, skips collapsed groups, and scrolls active option into view', async () => {
  const onChoose = vi.fn()
  const onClose = vi.fn()
  await act(async () => {
    root.render(
      <SketchAssetPicker
        title="Replace"
        searchLabel="Search"
        emptyLabel="Empty"
        confirmLabel="Replace"
        candidates={[
          { id: 'g1-a', name: 'Group1/Alpha', group: 'Group1' },
          { id: 'root-1', name: 'Root One', group: '' },
          { id: 'g2-deep', name: 'Group2/Sub/Deep', group: 'Group2/Sub' },
          { id: 'g1-b', name: 'Group1/Beta', group: 'Group1' },
          { id: 'root-2', name: 'Root Two', group: '' },
          { id: 'g2-a', name: 'Group2/Gamma', group: 'Group2' },
        ]}
        onChoose={onChoose}
        onClose={onClose}
      />,
    )
  })
  const domOrder = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(el => el.dataset.value)
  expect(domOrder()).toEqual(['root-1', 'root-2', 'g1-a', 'g1-b', 'g2-a', 'g2-deep'])

  const scrollSpy = vi.fn()
  for (const el of document.querySelectorAll<HTMLButtonElement>('[role="option"]')) {
    el.scrollIntoView = scrollSpy
  }

  const search = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="search"]')!
  const selectedId = () => document.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]')?.dataset.value

  const visited: (string | undefined)[] = []
  for (let i = 0; i < 6; i++) {
    await act(async () => { dispatchKey(search, 'ArrowDown') })
    visited.push(selectedId())
  }
  expect(visited).toEqual(['root-1', 'root-2', 'g1-a', 'g1-b', 'g2-a', 'g2-deep'])
  expect(scrollSpy).toHaveBeenCalledTimes(6)
  expect(scrollSpy).toHaveBeenLastCalledWith({ block: 'nearest' })

  // Select g1-a, then collapse Group1 and Group2/Sub: hidden g1-a cannot be submitted and arrows skip collapsed groups.
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[role="option"][data-value="g1-a"]')!.click()
  })
  expect(selectedId()).toBe('g1-a')
  await act(async () => {
    document.querySelector<HTMLButtonElement>('.sketch-asset-picker-group[data-group="Group1"]')!.click()
    document.querySelector<HTMLButtonElement>('.sketch-asset-picker-group[data-group="Group2/Sub"]')!.click()
  })
  expect(domOrder()).toEqual(['root-1', 'root-2', 'g2-a'])
  expect(document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.disabled).toBe(true)
  await act(async () => {
    document.querySelector<HTMLFormElement>('[role="dialog"] form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    )
  })
  expect(onChoose).not.toHaveBeenCalled()

  const visibleVisited: (string | undefined)[] = []
  for (let i = 0; i < 4; i++) {
    await act(async () => { dispatchKey(search, 'ArrowDown') })
    visibleVisited.push(selectedId())
  }
  expect(visibleVisited).toEqual(['root-1', 'root-2', 'g2-a', 'root-1'])
})

test('#6515 SketchAssetPicker large preview unfreezes on keyboard navigation after mouse hover', async () => {
  await act(async () => {
    root.render(
      <SketchAssetPicker
        title="Replace"
        searchLabel="Search"
        emptyLabel="Empty"
        confirmLabel="Replace"
        candidates={[
          { id: 'a', name: 'Alpha', preview: <span className="prev-a" /> },
          { id: 'b', name: 'Beta', preview: <span className="prev-b" /> },
          { id: 'c', name: 'Gamma', preview: <span className="prev-c" /> },
        ]}
        onChoose={() => {}}
        onClose={() => {}}
      />,
    )
  })
  const search = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="search"]')!
  const previewId = () => document.querySelector<HTMLElement>('.sketch-asset-picker-large')?.dataset.assetId

  expect(previewId()).toBe('a')
  const optionC = document.querySelector<HTMLButtonElement>('[role="option"][data-value="c"]')!
  await act(async () => {
    optionC.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  })
  expect(previewId()).toBe('c')

  // Moving with keyboard clears hovered inspection so the large preview tracks keyboard choice.
  await act(async () => { dispatchKey(search, 'ArrowDown') })
  expect(previewId()).toBe('a')
  await act(async () => { dispatchKey(search, 'ArrowDown') })
  expect(previewId()).toBe('b')

  // Hovering option A then pressing End in the listbox updates preview immediately to C.
  const listbox = document.querySelector<HTMLElement>('[role="dialog"] [role="listbox"]')!
  const optionA = document.querySelector<HTMLButtonElement>('[role="option"][data-value="a"]')!
  await act(async () => {
    optionA.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  })
  expect(previewId()).toBe('a')
  await act(async () => { dispatchKey(listbox, 'End') })
  expect(previewId()).toBe('c')
  await act(async () => { dispatchKey(listbox, 'Home') })
  expect(previewId()).toBe('a')
})
