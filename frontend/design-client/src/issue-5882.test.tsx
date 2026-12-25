// @vitest-environment jsdom
import { installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { CommandSearch } from './CommandSearch'
import { commandSearchEntries, filterCommandSearch, quickInsertEntries, quickInsertSwapTarget, runCommandSearch } from './command-search'
import { closeCommandSearch, requestCommandSearch } from './command-search-session'
import { insertInstance } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type DesignDocument } from './model'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { shortcutPreference } from './shortcut-preference'
import type { ShortcutContext } from './shortcut-profiles'
import { SketchInsertionDialog } from './SketchInsertionDialog'

const roots: Root[] = []
const editors: Editor[] = []
const sketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
let canvas: HTMLElement

beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  shortcutPreference.set('sketch-like')
  closeCommandSearch()
  canvas = document.createElement('div')
  canvas.tabIndex = 0
  canvas.dataset.testid = 'canvas'
  document.body.append(canvas)
  canvas.focus()
})

afterEach(async () => {
  closeCommandSearch()
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  document.body.replaceChildren()
  localStorage.clear()
})

function fixture(options: { instance?: boolean } = {}) {
  const doc = blank('Issue 5882')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  doc.designSystem.collections.theme = { name: 'Theme', defaultMode: 'Light', modes: ['Light'] }
  const card = node('frame', 0, 0, 120, 64)
  card.name = 'Card Button'
  card.component = { variants: {}, properties: {} }
  const chip = node('frame', 140, 0, 80, 32)
  chip.name = 'Chip'
  chip.component = { variants: {}, properties: {} }
  doc.nodes = { [card.id]: card, [chip.id]: chip }
  doc.pages[0].children = [card.id, chip.id]
  doc.designSystem.styles.card = { name: 'Card Style', kind: 'paint', value: [paint('#112233')] }
  doc.designSystem.variables.accent = {
    name: 'Accent', collection: 'theme', kind: 'color', values: { Light: '#ff0000' }, description: 'brand keyword',
  }
  doc.designSystem.sketchContainers = {
    sharedStyleFidelity: { card: { userDescription: 'surface keyword' } },
  }
  setSketchNodeBinding(doc, card, 'sketchUserDescription', 'payment widget')
  let instanceId: string | undefined
  if (options.instance) instanceId = insertInstance(doc, card.id, doc.pages[0].id, { x: 20, y: 100 })
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, doc, card, chip, instanceId }
}

function setQuery(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
async function flush() {
  await act(async () => { for (let i = 0; i < 40; i++) await Promise.resolve() })
}
async function openSearch(editor: Editor, scope: 'commands' | 'components' = 'commands') {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  await act(async () => {
    root.render(<CommandSearch editor={editor} />)
    requestCommandSearch(canvas, scope)
  })
  return document.querySelector<HTMLInputElement>('.command-search-dialog input[role="combobox"]')!
}
function press(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, ...init }))
}

test('#5882 Sketch command search and quick insert index asset view keywords', () => {
  const { editor, card } = fixture()
  const entries = commandSearchEntries(editor, sketch, 'en')
  expect(filterCommandSearch(entries, 'payment widget').map(entry => entry.id)).toContain(`insert-${card.id}`)
  expect(filterCommandSearch(entries, 'surface keyword').map(entry => entry.id)).toContain('apply-style-card')
  expect(filterCommandSearch(entries, 'brand keyword').map(entry => entry.id)).toContain('bind-variable-accent')
  const quick = quickInsertEntries(editor, 'en')
  expect(filterCommandSearch(quick, 'payment').some(entry => entry.id === `insert-${card.id}`)).toBe(true)
  expect(filterCommandSearch(quick, 'surface').some(entry => entry.id === 'apply-style-card')).toBe(true)
  expect(filterCommandSearch(quick, 'brand').some(entry => entry.id === 'bind-variable-accent')).toBe(true)
})

test('#5882 Sketch command bar replaces the selected component instance from ⌘K and quick insert', async () => {
  const { editor, card, chip, instanceId } = fixture({ instance: true })
  expect(instanceId).toBeTruthy()
  editor.select([instanceId!])
  const input = await openSearch(editor)
  await act(async () => setQuery(input, 'Chip'))
  const row = document.querySelector<HTMLButtonElement>(`[data-command="insert-${chip.id}"]`)!
  expect(row).not.toBeNull()
  expect(row.getAttribute('aria-selected')).toBe('true')
  await act(async () => press(input, 'Enter'))
  await flush()
  expect(editor.state.doc.nodes[instanceId!].instance?.componentId).toBe(chip.id)
  expect(Object.values(editor.state.doc.nodes).filter(item => item.instance)).toHaveLength(1)
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[instanceId!].instance?.componentId).toBe(card.id)

  const entry = filterCommandSearch(commandSearchEntries(editor, sketch, 'en'), 'Chip')
    .find(item => item.id === `insert-${chip.id}`)!
  await runCommandSearch(editor, entry, sketch, quickInsertSwapTarget(editor))
  expect(editor.state.doc.nodes[instanceId!].instance?.componentId).toBe(chip.id)
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[instanceId!].instance?.componentId).toBe(card.id)

  const insertInput = await openSearch(editor, 'components')
  await act(async () => setQuery(insertInput, 'Chip'))
  await act(async () => press(insertInput, 'Enter', { altKey: true }))
  await flush()
  expect(editor.state.doc.nodes[instanceId!].instance?.componentId).toBe(chip.id)
})

test('#5882 Sketch command bar renders asset previews, match highlights, keyword feedback and menu breadcrumbs', async () => {
  const { editor, card } = fixture()
  const input = await openSearch(editor)
  await act(async () => setQuery(input, 'Card'))
  let row = document.querySelector<HTMLButtonElement>(`[data-command="insert-${card.id}"]`)!
  expect(row.querySelector('.command-search-match')?.textContent).toBe('Card')
  expect(row.querySelector('.command-search-thumb[data-command-thumb="symbols"] .asset-source')).not.toBeNull()
  expect(document.querySelector('.command-search-preview[data-command-preview="symbols"]')).not.toBeNull()
  expect(document.querySelector('.command-search-preview-frame .asset-source')).not.toBeNull()
  expect(document.querySelectorAll('.command-search-preview-meta strong').length).toBeGreaterThan(0)

  await act(async () => setQuery(input, 'payment'))
  row = document.querySelector<HTMLButtonElement>(`[data-command="insert-${card.id}"]`)!
  expect(row.querySelector('.command-search-alias .command-search-match')?.textContent).toBe('payment')

  await act(async () => setQuery(input, 'surface'))
  row = document.querySelector<HTMLButtonElement>('[data-command="apply-style-card"]')!
  expect(row.querySelector('.command-search-thumb[data-command-thumb="layer"] .asset-source')).not.toBeNull()

  await act(async () => setQuery(input, 'brand'))
  row = document.querySelector<HTMLButtonElement>('[data-command="bind-variable-accent"]')!
  expect(row.querySelector('.command-search-thumb[data-command-thumb="color"] .asset-color-chip')).not.toBeNull()

  await act(async () => setQuery(input, 'Copy'))
  row = document.querySelector<HTMLButtonElement>('[data-command="copy"]')!
  expect(row.querySelector('.command-search-match')?.textContent).toBe('Copy')
  expect(row.querySelector('.command-search-path')?.textContent).toBe('Edit > Copy')
  expect(row.dataset.commandMenuPath).toBe('Edit > Copy')
  expect(document.querySelector('.command-search-preview')).toBeNull()
})

test('#5882 Sketch insert dialog shows asset thumbnails, large preview and highlighted matches', async () => {
  const { editor, doc, card } = fixture()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  await act(async () => {
    root.render(<SketchInsertionDialog editor={editor}
      anchor={{ documentId: doc.id, page: doc.pages[0].id, generation: editor.sessionGeneration,
        point: { x: 100, y: 100 }, kind: 'symbol' }} onClose={() => {}} />)
  })
  const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Insert Component"]')!
  expect(dialog).not.toBeNull()
  const option = dialog.querySelector<HTMLButtonElement>(`.sketch-asset-picker-option[data-value="${card.id}"]`)!
  expect(option.querySelector('.sketch-asset-picker-preview .asset-source')).not.toBeNull()
  expect(dialog.querySelector(`.sketch-asset-picker-large[data-asset-id="${card.id}"] .sketch-asset-picker-large-frame .asset-source`)).not.toBeNull()
  const input = dialog.querySelector<HTMLInputElement>('input[type="search"]')!
  await act(async () => setQuery(input, 'card'))
  expect(dialog.querySelector('.sketch-asset-picker-match')?.textContent).toBe('Card')
  await act(async () => setQuery(input, 'payment'))
  expect(dialog.querySelector('.sketch-asset-picker-large p .sketch-asset-picker-match')?.textContent).toBe('payment')
  await act(async () => setQuery(input, 'missing-asset'))
  expect(dialog.querySelector('[role="status"]')?.textContent).toBe('No components found')
})

test('#5882 command search menu paths localize and asset previews stay available in quick insert', () => {
  const { editor } = fixture()
  interfacePreference.set({ locale: 'zh-CN' })
  const zh = commandSearchEntries(editor, sketch, 'zh-CN').find(entry => entry.id === 'copy')!
  expect(zh.menuPath?.length).toBe(2)
  interfacePreference.set({ locale: 'en' })
  const en = commandSearchEntries(editor, sketch, 'en').find(entry => entry.id === 'copy')!
  expect(en.menuPath).toEqual(['Edit', 'Copy'])
  const quick = quickInsertEntries(editor, 'en')
  expect(quick.some(entry => entry.asset?.category === 'symbols')).toBe(true)
})
