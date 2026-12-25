// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { blank, effect, node, paint, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { resetPaintRowClipboard } from './paint-row-clipboard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const roots: Array<{ root: Root; host: HTMLElement }> = []

function mountInspector(doc: DesignDocument, selected: string[]) {
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select(selected)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  roots.push({ root, host })
  function Harness() {
    useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    return (
      <PendingEditContext.Provider value={editor}>
        <Inspector editor={editor} />
      </PendingEditContext.Provider>
    )
  }
  return { editor, host, render: () => act(async () => { root.render(<Harness />) }) }
}

afterEach(async () => {
  for (const item of roots.splice(0)) {
    await act(async () => { item.root.unmount() })
    item.host.remove()
  }
  editors.splice(0).forEach(editor => editor.dispose())
  resetPaintRowClipboard()
  interfacePreference.reset()
})

test('#6969 Inspector visibility toggle on rich-text fill preserves all textRuns colors and bindings', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('RichText Fill Toggle')
  doc.schemaVersion = 12
  const system = (doc.designSystem = emptySystem())
  system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.varRed = { name: 'Red', kind: 'color', collection: 'theme', values: { Light: '#ef4444' } }

  const txt = node('text', 0, 0, 220, 40)
  txt.name = 'RichColorText'
  txt.text = 'RED GREEN BLUE'
  txt.fills = [paint('#111111'), paint('#94a3b8')]
  txt.textRuns = [
    { start: 0, end: 3, color: '#ef4444' },
    { start: 4, end: 9, color: '#16a34a' },
    { start: 10, end: 14, color: '#2563eb' },
  ]
  txt.bindings = { 'textRuns.0.color': 'varRed' }
  doc.nodes[txt.id] = txt
  doc.pages[0].children = [txt.id]

  const { editor, host, render } = mountInspector(doc, [txt.id])
  await render()

  const fillRows = [...host.querySelectorAll<HTMLElement>('[data-paint-row][data-paint-field="fills"]')]
  expect(fillRows).toHaveLength(2)
  const toggleBtn = fillRows[1].querySelector<HTMLButtonElement>('button[title="切换可见性"]')
  expect(toggleBtn).not.toBeNull()
  await act(async () => { toggleBtn?.click() })

  const after = editor.state.doc.nodes[txt.id]
  expect(after.fills[1].visible).toBe(false)
  expect(after.textRuns?.map(run => run.color)).toEqual(['#ef4444', '#16a34a', '#2563eb'])
  expect(after.bindings?.['textRuns.0.color']).toBe('varRed')

  // Sketch visibility switch also preserves rich-text run colors & bindings.
  await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' }) })
  const sketchCheck = host.querySelectorAll<HTMLInputElement>('input.sketch-style-check')[1]
  expect(sketchCheck).toBeTruthy()
  await act(async () => { sketchCheck.click() })
  const afterSketch = editor.state.doc.nodes[txt.id]
  expect(afterSketch.fills[1].visible).toBe(true)
  expect(afterSketch.textRuns?.map(run => run.color)).toEqual(['#ef4444', '#16a34a', '#2563eb'])
  expect(afterSketch.bindings?.['textRuns.0.color']).toBe('varRed')
})

test('#6969 Inspector supports copying and pasting effect rows with variable bindings across layers', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Effect Row Clipboard')
  doc.schemaVersion = 12
  const system = (doc.designSystem = emptySystem())
  system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.fxColor = { name: 'FxColor', kind: 'color', collection: 'theme', values: { Light: '#1d4ed8' } }

  const src = node('rectangle', 0, 0, 80, 80)
  src.effects = [{ ...effect('shadow'), color: '#1d4ed8', radius: 12 }]
  src.bindings = { 'effects.0.color': 'fxColor' }
  const dst = node('rectangle', 120, 0, 80, 80)
  dst.effects = [{ ...effect('blur'), radius: 4 }]
  doc.nodes = { [src.id]: src, [dst.id]: dst }
  doc.pages[0].children = [src.id, dst.id]

  const { editor, host, render } = mountInspector(doc, [src.id])
  await render()

  // Right-click effect row on src -> Copy
  const srcEffectRow = host.querySelector<HTMLElement>('[data-paint-row][data-paint-field="effects"]')
  expect(srcEffectRow).not.toBeNull()
  await act(async () => {
    srcEffectRow?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
  })
  const copyItem = document.querySelector<HTMLButtonElement>('.inspector-row-context-menu [data-menu-command="copy-row"]')
  expect(copyItem).not.toBeNull()
  await act(async () => { copyItem?.click() })

  // Switch selection to dst -> right-click effect row -> Paste
  await act(async () => { editor.select([dst.id]) })
  const dstEffectRow = host.querySelector<HTMLElement>('[data-paint-row][data-paint-field="effects"]')
  expect(dstEffectRow).not.toBeNull()
  await act(async () => {
    dstEffectRow?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
  })
  const pasteItem = document.querySelector<HTMLButtonElement>('.inspector-row-context-menu [data-menu-command="paste-row"]')
  expect(pasteItem).not.toBeNull()
  expect(pasteItem?.disabled).toBe(false)
  await act(async () => { pasteItem?.click() })

  const afterDst = editor.state.doc.nodes[dst.id]
  expect(afterDst.effects).toHaveLength(2)
  expect(afterDst.effects[1]).toMatchObject({ kind: 'shadow', color: '#1d4ed8', radius: 12 })
  expect(afterDst.effects[1].id).not.toBe(src.effects[0].id)
  expect(afterDst.bindings?.['effects.1.color']).toBe('fxColor')
})
