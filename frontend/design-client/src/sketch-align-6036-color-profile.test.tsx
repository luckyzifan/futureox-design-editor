// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { PendingEditContext } from './pending-edit-context'

let root: Root | null = null
let host: HTMLDivElement | null = null
let editor: Editor | null = null

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = null
  host?.remove()
  host = null
  editor?.dispose()
  editor = null
  interfacePreference.reset()
  document.body.replaceChildren()
})

async function renderPageInspector() {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Color profile choices')
  doc.schemaVersion = 3
  const rect = node('rectangle', 20, 20, 80, 60)
  rect.fills = [paint('#3366ff')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const activeEditor = editor
  await act(async () => {
    root?.render(
      <PendingEditContext.Provider value={activeEditor}>
        <Inspector editor={activeEditor} onOpenDocumentColors={() => {}} />
      </PendingEditContext.Provider>,
    )
  })
  return { editor: activeEditor, rectId: rect.id, host }
}

test('Sketch page color-profile switch requires Assign or Convert and preserves the chosen color semantics', async () => {
  const { editor: active, rectId, host: mount } = await renderPageInspector()
  const toggle = mount.querySelector<HTMLButtonElement>('[data-testid="sketch-document-color-profile-switch"]')
  if (!toggle) throw new Error('missing profile switch')
  await act(async () => { toggle.click() })
  const dialog = mount.querySelector<HTMLElement>('[data-testid="sketch-color-profile-switch-dialog"]')
  if (!dialog) throw new Error('missing Assign/Convert dialog')
  expect(active.state.doc.colorManagement).toBeUndefined()
  await act(async () => {
    const cancel = [...dialog.querySelectorAll('button')].find(button => button.textContent === '取消')
    cancel?.click()
  })
  expect(mount.querySelector('[data-testid="sketch-color-profile-switch-dialog"]')).toBeNull()
  expect(active.state.doc.colorManagement).toBeUndefined()

  await act(async () => { toggle.click() })
  const assignDialog = mount.querySelector<HTMLElement>('[data-testid="sketch-color-profile-switch-dialog"]')
  const assign = assignDialog?.querySelector<HTMLButtonElement>('[data-testid="sketch-color-profile-assign"]')
  if (!assign) throw new Error('missing Assign')
  await act(async () => { assign.click() })
  expect(active.state.doc.colorManagement?.documentSpace).toBe('display-p3')
  expect(active.state.doc.rasterProfile).toBe('figma')
  expect(active.state.doc.nodes[rectId].fills[0].color).toBe('#3366ff')

  await act(async () => { active.undo() })
  expect(active.state.doc.colorManagement).toBeUndefined()
  expect(active.state.doc.rasterProfile).toBe('analytic')
  await act(async () => { toggle.click() })
  const convertDialog = mount.querySelector<HTMLElement>('[data-testid="sketch-color-profile-switch-dialog"]')
  const convert = convertDialog?.querySelector<HTMLButtonElement>('[data-testid="sketch-color-profile-convert"]')
  if (!convert) throw new Error('missing Convert')
  await act(async () => { convert.click() })
  expect(active.state.doc.colorManagement?.documentSpace).toBe('display-p3')
  expect(active.state.doc.nodes[rectId].fills[0].color.startsWith('color(display-p3')).toBe(true)
})
