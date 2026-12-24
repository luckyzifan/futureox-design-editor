import { expect, test } from 'vitest'
import { Editor } from './engine'
import { resolveEditorShortcut } from './editor-shortcuts'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

test('#5845 nested non-stack frame chord moves to parent while top-level frame keeps crop resize', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Nested frame chord')
  const top = node('frame', 0, 0, 320, 240)
  const nested = node('frame', 20, 20, 160, 120)
  const leaf = node('rectangle', 10, 10, 40, 30)
  nested.children = [leaf.id]
  top.children = [nested.id]
  doc.nodes = { [top.id]: top, [nested.id]: nested, [leaf.id]: leaf }
  doc.pages[0].children = [top.id]
  const editor = new Editor(doc)
  try {
    const event = {
      key: 'ArrowUp', code: 'ArrowUp', metaKey: true, ctrlKey: false, altKey: true, shiftKey: true,
      repeat: false, isComposing: false, defaultPrevented: false,
    }
    const context = { uiMode: 'sketch', profile: 'sketch-like', platform: 'mac', desktop: true } as const
    editor.select([nested.id])
    expect(resolveEditorShortcut(editor, event, context)).toMatchObject({ command: 'sketch-move-up' })
    editor.select([top.id])
    expect(resolveEditorShortcut(editor, event, context)).toMatchObject({
      command: 'resize-height-decrease-large', preserveFrameContents: true,
    })
  } finally {
    editor.dispose()
    interfacePreference.reset()
  }
})
