// @vitest-environment jsdom
import React, { act } from 'react'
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
    const select = () => document.querySelector<HTMLSelectElement>('[role="dialog"] select')!
    const selectDirection = (value: string) => act(async () => {
      select().value = value; select().dispatchEvent(new Event('change', { bubbles: true }))
    })
    const before = editor.authoredDocument
    await open()
    expect(select().options).toHaveLength(7)
    await selectDirection('rtl')
    await act(async () => { select().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(editor.authoredDocument).toBe(before)
    await open()
    await selectDirection('btt')
    await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click())
    expect(readSketchSmartLayoutDirection(editor.authoredDocument, editor.state.doc.nodes[group.id])).toBe('btt')
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    await open()
    await act(async () => editor.select([child.id]))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(editor.authoredDocument).toEqual(before)
  } finally { await act(async () => root.unmount()); editor.dispose(); document.body.replaceChildren() }
})
