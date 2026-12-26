import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { setFigmaDevMode } from './figma-dev-mode'
import { installDom, installTestGlobals, type TestDom } from './test-dom'
import { createFirstDraft, firstDraftLibraries } from './design-ai/first-draft'
import { FirstDraftDialog } from './design-ai/FirstDraftDialog'
import { LocalComponentSearchDialog } from './design-ai/LocalComponentSearchDialog'
import { SelectionAiOptionsDialog } from './design-ai/SelectionAiOptionsDialog'
import { selectionAiReason } from './design-ai/selection-ai-actions'

const original = interfacePreference.getSnapshot()
let dom: TestDom, root: Root, e: Editor, page: string
const input = { screen: 'mobile', theme: 'clean', libraryId: 'local-basic', subject: 'Hello' } as const
beforeEach(async () => {
  dom = installDom(['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'HTMLInputElement', 'getComputedStyle'])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const doc = blank(), master = node('frame', 0, 0, 80, 40), text = node('text', 0, 80, 90, 42)
  master.component = { variants: {}, properties: {} }
  text.text = 'Hello'
  doc.nodes = { [master.id]: master, [text.id]: text }
  doc.pages[0].children = [master.id, text.id]
  doc.schemaVersion = 40
  const aux = blank().pages[0]
  doc.pages.push(aux)
  page = aux.id
  doc.designSystem = emptySystem()
  doc.designSystem.sketchContainers = { sketchAuxiliaryPages: { [page]: 'Internal' } }
  e = new Editor(doc)
  e.select([text.id])
  const { createRoot } = await import('react-dom/client')
  root = createRoot(document.body.appendChild(document.createElement('main')))
})
afterEach(() => {
  act(() => root.unmount())
  e.dispose()
  setFigmaDevMode(false)
  interfacePreference.set(original)
  dom.window.close()
  vi.unstubAllGlobals()
})
test('draft listings tolerate legacy libraries without a node map, and protected pages reject insertion', () => {
  const draft = structuredClone(e.state.doc)
  if (!draft.designSystem) throw Error('Missing system')
  const legacy = { componentIds: [draft.pages[0].children[0]], name: 'Legacy', version: 1, digest: 'legacy', nodeMap: {} }
  draft.designSystem.libraries = { old: legacy }
  // Simulate the stored legacy field omission without casting the entire registry.
  expect(Reflect.deleteProperty(legacy, 'nodeMap')).toBe(true)
  expect(firstDraftLibraries({ state: { doc: draft } } as Editor, 'en').at(-1)?.componentCount).toBe(1)
  e.set({ page })
  const before = e.state.doc
  expect(createFirstDraft(e, input, 'en')).toBeUndefined()
  expect(e.state.doc).toBe(before)
  expect(selectionAiReason(e, 'translate-text', 'en')).toBeTruthy()
})

test.each(['draft', 'search', 'selection'])('live read-only and modal ownership in %s', mode => {
  const onClose = vi.fn()
  const props = { editor: e, onClose }
  act(() => root.render(mode === 'draft' ? <FirstDraftDialog {...props} /> : mode === 'search' ?
    <LocalComponentSearchDialog {...props} /> : <SelectionAiOptionsDialog {...props} action="translate-text" locale="en" />))
  const button = document.querySelector<HTMLButtonElement>('[data-local-component],button.primary')
  expect(button?.disabled).toBe(false)
  act(() => e.setMutationRestriction('Read only', 'file-readonly'))
  expect(button?.disabled).toBe(true)
  expect(document.querySelector('[role=alert]')).toBeTruthy()
  act(() => e.setMutationRestriction(undefined, 'file-readonly'))
  expect(button?.disabled).toBe(false)
  act(() => setFigmaDevMode(true))
  expect(button?.disabled).toBe(true)
  act(() => setFigmaDevMode(false))
  act(() => e.set({ page }))
  expect(button?.disabled).toBe(true)
  const before = e.state.doc
  act(() => button?.click())
  expect(e.state.doc).toBe(before)
  const backdrop = document.querySelector('[role=presentation]')
  const right = new dom.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 2 })
  act(() => { backdrop?.dispatchEvent(right) })
  expect(right.defaultPrevented).toBe(true)
  expect(onClose).not.toHaveBeenCalled()
  act(() => { document.body.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })) })
  expect(onClose).toHaveBeenCalledTimes(1)
})
