// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { createClip } from './animation'
import { AnimationPanel } from './AnimationPanel'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, stroke } from './model'
import { changeMotion } from './motion-editing'
import { installTestGlobals } from './test-dom'

test.each(['viewer', 'protected'])('#7651 %s can play animations but cannot edit clips or effects', async mode => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const doc = blank('Motion permissions')
  doc.schemaVersion = 42
  const line = node('line', 0, 0, 120, 20)
  line.strokes = [stroke('#000000')]
  const label = node('text', 0, 0, 120, 30)
  label.text = 'Title'
  doc.nodes = { [line.id]: line, [label.id]: label }
  const page = doc.pages[0]
  page.children = [line.id, label.id]
  doc.animations = [createClip(doc, page.id, page.children)]
  if (mode === 'protected') {
    doc.designSystem = emptySystem()
    doc.designSystem.sketchContainers = { figDocument: { source: 'figma', internalPages: [page.id] } }
  }
  const editor = new Editor(doc)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const button = (name: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim().toLowerCase() === name.toLowerCase())!
  try {
    editor.select([line.id])
    if (mode === 'viewer') editor.setMutationRestriction('Viewer')
    const before = editor.authoredDocument
    await act(async () => root.render(<AnimationPanel editor={editor} onClose={() => {}} onPreviewSample={() => {}} />))
    expect(host.querySelector<HTMLButtonElement>('[data-testid="timeline-inline-play"]')?.disabled).toBe(false)
    for (const name of ['Create animation from selection', 'Record the current selection', 'Delete Animation']) {
      expect(button(name)?.disabled, name).toBe(true)
    }
    for (const id of ['motion-path-trim', 'motion-audio', 'motion-audio-add']) {
      expect(host.querySelector('[data-testid="' + id + '"]')?.matches(':disabled'), id).toBe(true)
    }
    await act(async () => button('Draw on').click())
    await act(async () => editor.select([label.id]))
    expect(host.querySelector('[data-testid="motion-text-animation"]')?.matches(':disabled')).toBe(true)
    expect(host.querySelector('[data-testid="motion-text-add-effect"]')?.matches(':disabled')).toBe(true)
    expect(editor.authoredDocument).toBe(before)
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    host.remove()
    interfacePreference.reset()
    vi.unstubAllGlobals()
  }
})

test('#7651 delayed edits recheck the current page and document policy before calling the recipe', () => {
  const doc = blank('Delayed import')
  doc.schemaVersion = 42
  const page = doc.pages[0]
  const second = blank().pages[0]
  second.name = 'Page 2'
  doc.pages.push(second)
  const editor = new Editor(doc)
  const edit = vi.fn()
  try {
    expect(changeMotion(editor, second.id, 'Import audio', edit).status).toBe('rejected')
    editor.setMutationRestriction('Viewer')
    expect(changeMotion(editor, page.id, 'Edit volume', edit).status).toBe('rejected')
    expect(edit).not.toHaveBeenCalled()
    editor.setMutationRestriction()
    const result = changeMotion(editor, page.id, 'Edit page', draft => { draft.pages[0].name = 'Editable' })
    expect(result.status).toBe('committed')
    expect(editor.authoredDocument.pages[0].name).toBe('Editable')
    editor.undo()
    expect(editor.authoredDocument.pages[0].name).toBe(page.name)
  } finally {
    editor.dispose()
  }
})
