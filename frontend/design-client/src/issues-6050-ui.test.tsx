import { readFileSync } from 'node:fs'
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, paint } from './model'
import { emptySystem } from './design-system'
import { VariablesPanel } from './VariablesPanel'
import { DesignTools } from './DesignTools'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'

let dom: ReturnType<typeof installDom>
let root: Root | undefined
const editors: Editor[] = []

function mount() {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return {
    host,
    render: (element: React.ReactNode) => act(async () => { root!.render(element) }),
  }
}

function editorFor(doc = blank()) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function click(element: Element) {
  return act(async () => { (element as HTMLElement).click() })
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'KeyboardEvent', 'CompositionEvent', 'PointerEvent', 'FocusEvent', 'localStorage',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} })
  Element.prototype.scrollIntoView = vi.fn()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  document.body.innerHTML = ''
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('#6050 VariablesPanel exposes hiddenFromPublishing toggles and removes the redundant create-variable menu item', async () => {
  const doc = blank('Variables UI 6050')
  doc.schemaVersion = 6
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.v0 = { name: 'Brand', kind: 'color', collection: 'theme', values: { Light: '#000000', Dark: '#ffffff' } }
  const editor = editorFor(doc)
  const { render } = mount()
  await render(<VariablesPanel editor={editor} onReturnToCanvas={() => {}} />)

  const createTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="Create variable"]')!
  expect(createTrigger).not.toBeNull()
  await click(createTrigger)
  const labels = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="Create variable"] [role="option"]')]
    .map(option => option.textContent)
  expect(labels).toEqual(['Color', 'Number', 'Boolean', 'String', 'Timing', 'Easing'])
  expect(labels).not.toContain('+ Create variable')
  await click(createTrigger)

  const collectionToggle = document.querySelector<HTMLInputElement>('input[aria-label="Hide collection Theme from publishing"]')!
  expect(collectionToggle).not.toBeNull()
  await click(collectionToggle)
  expect(editor.state.doc.designSystem!.collections.theme.hiddenFromPublishing).toBe(true)
  await click(collectionToggle)
  expect(editor.state.doc.designSystem!.collections.theme.hiddenFromPublishing).toBeUndefined()

  const variableToggle = document.querySelector<HTMLInputElement>('input[aria-label="Hide variable Brand from publishing"]')!
  expect(variableToggle).not.toBeNull()
  await click(variableToggle)
  expect(editor.state.doc.designSystem!.variables.v0.hiddenFromPublishing).toBe(true)
})

test('#6050 local style panel writes hiddenFromPublishing', async () => {
  const doc = blank('Styles UI 6050')
  doc.schemaVersion = 6
  doc.designSystem = emptySystem()
  doc.designSystem.styles.card = { name: 'Card', kind: 'paint', value: [paint('#ff0000')] }
  const editor = editorFor(doc)
  const { render } = mount()
  await render(<PendingEditContext.Provider value={editor}>
    <DesignTools editor={editor} initialTab="styles" embedded onClose={() => {}} />
  </PendingEditContext.Provider>)
  const toggle = document.querySelector<HTMLInputElement>('input[aria-label="Hide style Card from publishing"]')!
  expect(toggle).not.toBeNull()
  await click(toggle)
  expect(editor.state.doc.designSystem!.styles.card.hiddenFromPublishing).toBe(true)
})

test('#6050/#6049 compact variables toolbar, adaptive empty-state CSS and aligned prototype flow header are encoded', () => {
  const variablesCss = readFileSync(new URL('./VariablesPanel.css', import.meta.url), 'utf8')
  const polishCss = readFileSync(new URL('./chrome-polish.css', import.meta.url), 'utf8')
  expect(variablesCss).toContain('.variables-panel .variables-mode-bar, .variables-panel .variables-table-toolbar')
  expect(variablesCss).toContain('.variables-workspace-scroll > .variables-panel { flex: 1; min-height: 0; display: flex; flex-direction: column; }')
  expect(variablesCss).toMatch(/\.variables-panel \.variables-empty \{[^}]*flex:\s*1;[^}]*display:\s*flex;/)
  expect(variablesCss).toMatch(/\.variables-workspace \.variables-toolbar \{[^}]*padding:\s*8px 0;/)
  expect(polishCss).toContain('.embedded-design-tools .design-tools .prototype-flows > header h3 { margin: 0; line-height: 28px; min-height: 28px;')
  expect(polishCss).toContain('.prototype-flows > header > button { flex: 0 0 auto; white-space: nowrap; margin-bottom: 0; min-height: 28px; }')
  expect(polishCss).toContain('.embedded-design-tools .design-tools .prototype-interactions-heading { margin: 8px 0 6px; font-size: 11px; line-height: 1.4; }')
})
