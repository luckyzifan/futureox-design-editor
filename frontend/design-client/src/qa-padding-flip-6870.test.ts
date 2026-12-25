import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, node, validateDocument } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { dispatchEditorCommand } from './editor-commands'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'

for (const mode of ['horizontal', 'vertical', 'grid'] as const) {
  for (const axis of ['horizontal', 'vertical'] as const) {
    for (const bind of ['single', 'both', 'none'] as const) {
      test(`#6870 ${mode} ${axis} ${bind} padding follows reflection and preserves unrelated bindings`, async () => {
        interfacePreference.set({ uiMode: 'figma' })
        const doc = blank('Bound padding flip'); doc.schemaVersion = 38
        const frame = node('frame', 0, 0, 220, 220)
        const child = node('rectangle', 0, 0, 40, 25)
        frame.layout = { ...defaultLayout(), mode, columns: 1, padding: [48, 48, 8, 8] }
        frame.children = [child.id]; doc.nodes = { [frame.id]: frame, [child.id]: child }; doc.pages[0].children = [frame.id]
        const system = doc.designSystem = emptySystem()
        system.collections.c = { name: 'Spacing', modes: ['light', 'dark'], defaultMode: 'light' }
        system.variables.lg = { name: 'Large', kind: 'number', collection: 'c', values: { light: 48, dark: 60 } }
        system.variables.sm = { name: 'Small', kind: 'number', collection: 'c', values: { light: 8, dark: 12 } }
        system.variables.w = { name: 'Width', kind: 'number', collection: 'c', values: { light: 220, dark: 240 } }
        const [a,b] = axis === 'horizontal' ? [1,3] : [0,2]
        const first = `layout.padding.${a}`, second = `layout.padding.${b}`
        frame.bindings = { width: 'w', ...(bind === 'none' ? {} : { [first]: 'lg' }), ...(bind === 'both' ? { [second]: 'sm' } : {}) }
        const editor = new Editor(validateDocument(doc)); editor.select([frame.id])
        const initial = encodeDocumentBinary(editor.authoredDocument)
        try {
          await dispatchEditorCommand(editor, `flip-${axis}`)
          const actual = editor.state.doc.nodes[frame.id]
          const expected = axis === 'horizontal' ? [48,8,8,48] : [8,48,48,8]
          expect(actual.layout?.padding).toEqual(expected)
          expect(actual.bindings).toEqual({ width: 'w', ...(bind === 'none' ? {} : { [second]: 'lg' }), ...(bind === 'both' ? { [first]: 'sm' } : {}) })
          const flipped = encodeDocumentBinary(editor.authoredDocument)
          expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(flipped)))).toEqual(flipped)
          editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initial)
          editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(flipped)
          editor.change('Switch density mode', d => { d.pages[0].variableModes = { c: 'dark' } })
          const dark = editor.state.doc.nodes[frame.id].layout!.padding
          expect(dark[b]).toBe(bind === 'none' ? 48 : 60)
          expect(dark[a]).toBe(bind === 'both' ? 12 : 8)
        } finally { editor.dispose(); interfacePreference.reset() }
      })
    }
  }
}
