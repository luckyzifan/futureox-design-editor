import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, type DesignDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { createPluginSession } from './session'

test('reopening a catalog face keeps one original ID and rejects collisions without an undo entry', () => {
  const face = { id: 'inter', family: 'Inter', style: 'Regular', index: 0 }
  const options = { name: 'Reopen', pluginId: 'reopen', uiHtml: null, systemFonts: { list: async () => [face], read: async () => null } }
  const data = readFileSync(new URL('../../../public/fonts/inter/Inter-Regular.ttf', import.meta.url)).toString('base64')
  const id = 'font:sys:inter-regular'
  const job = { id: 'font-1', family: face.family, style: face.style }
  const original = new Editor(blank('Font reopen'))
  try {
    const first = createPluginSession(original, options)
    expect(first.importSystemFont(job, data, face)).toEqual({ id })
    first.flush()
    expect(original.authoredDocument.fonts).toBeUndefined()
    expect(original.canUndo).toBe(false)
    const text = first.call('create', { kind: 'text' }) as { id: string }
    first.call('patch', {
      id: text.id,
      props: { fontName: { family: face.family, style: face.style }, characters: 'AB' },
    })
    first.flush()
    const cold = new Editor(decodeDocumentBinary(encodeDocumentBinary(original.authoredDocument)) as DesignDocument)
    try {
      const before = cold.authoredDocument
      expect(before.fonts?.[id].data).toBe(data)
      expect(before.nodes[text.id].textStyle?.fontId).toBe(id)
      const resumed = createPluginSession(cold, options)
      expect(resumed.importSystemFont(job, data, face)).toEqual({ id })
      expect(resumed.call('loadFont', job)).toEqual({ loaded: true })
      resumed.flush()
      const other = createPluginSession(cold, options)
      expect(() => other.importSystemFont(job, 'AAAA', face)).toThrow(/already exists|conflict/)
      expect(() => other.importSystemFont(job, data, { ...face, index: 1 })).toThrow(/already exists|conflict/)
      other.flush()
      expect(cold.authoredDocument).toBe(before)
      expect(cold.canUndo).toBe(false)
    } finally { cold.dispose() }
  } finally { original.dispose() }
})
