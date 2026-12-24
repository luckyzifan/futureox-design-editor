// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { readSketchSmartLayoutDirection } from './SketchSmartLayoutEditor'
import { SketchSmartLayoutDialog } from './SketchSmartLayoutDialog'

afterEach(() => { interfacePreference.reset(); vi.unstubAllGlobals() })

test('Choose Smart Layout can cancel, apply and abandon a stale selection', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank(), group = node('group'), child = node('rectangle', 0, 0, 20, 20)
  doc.pages[0].children = [group.id]; group.children = [child.id]
  doc.nodes = { [group.id]: group, [child.id]: child }
  const editor = new Editor(doc)
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  try {
    editor.select([group.id])
    await act(async () => root.render(<SketchSmartLayoutDialog editor={editor}/>))
    const open = () => act(async () => dispatchEditorCommand(editor, 'sketch-choose-smart-layout'))
    const trigger = () => document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-haspopup="listbox"]')!
    const openList = async () => {
      await act(async () => trigger().click())
      expect(trigger().getAttribute('aria-expanded')).toBe('true')
      const list = document.getElementById(trigger().getAttribute('aria-controls')!)!
      expect(list.getAttribute('role')).toBe('listbox')
      return list
    }
    const selectDirection = async (value: string) => {
      const list = await openList()
      expect([...list.querySelectorAll('[role="option"]')].map(option => option.getAttribute('data-value')))
        .toEqual(['none', 'ltr', 'h-center', 'rtl', 'ttb', 'v-center', 'btt'])
      const target = list.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)!
      await act(async () => target.click())
      expect(trigger().dataset.value).toBe(value)
      expect(trigger().getAttribute('aria-expanded')).toBe('false')
      expect(document.getElementById(list.id)).toBeNull()
    }
    const escape = () => act(async () => trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    const before = editor.authoredDocument
    await open()
    const firstList = await openList()
    expect(firstList.querySelectorAll('[role="option"]')).toHaveLength(7)
    await escape()
    expect(document.getElementById(firstList.id)).toBeNull()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    await selectDirection('rtl')
    await escape()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(editor.authoredDocument).toBe(before)
    await open()
    await selectDirection('btt')
    await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click())
    expect(readSketchSmartLayoutDirection(editor.authoredDocument, editor.state.doc.nodes[group.id])).toBe('btt')
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    await open()
    const staleList = await openList()
    await act(async () => editor.select([child.id]))
    expect(document.getElementById(staleList.id)).toBeNull()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(editor.authoredDocument).toEqual(before)
  } finally { await act(async () => root.unmount()); editor.dispose(); document.body.replaceChildren() }
})
