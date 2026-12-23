import { afterEach, describe, expect, it } from 'vitest'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, validateDocument, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest, type PluginBundle } from './index'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function fixture(withPageModes = true) {
  const doc = blank('Page variable modes')
  doc.schemaVersion = 38
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.red = { name: 'Red', kind: 'color', collection: 'theme', values: { Light: '#ff0000', Dark: '#cc0000' } }
  system.variables.blue = { name: 'Blue', kind: 'color', collection: 'theme', values: { Light: '#0000ff', Dark: '#0000cc' } }
  system.styles.palette = {
    name: 'palette', kind: 'paint', value: [paint('#ff0000')], bindings: { 'fills.0.color': 'red' },
  }
  const rect = node('rectangle', 10, 20, 30, 40)
  rect.name = 'Original'
  rect.fills = [paint('#ff0000')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  if (withPageModes) doc.pages[0].variableModes = { theme: 'Dark' }
  return { doc, rect }
}

function bundle(name: string, main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name, id: `local.test.${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, api: '1.0.0', main: 'code.js',
      editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
    }),
    main, ui: null,
  }
}

function makeEditor(document: DesignDocument) {
  const editor = new Editor(validateDocument(document))
  editors.push(editor)
  return editor
}

async function runPlugin(editor: Editor, name: string, main: string) {
  const run = await openPlugin(editor, bundle(name, main))
  const message = run.closeMessage
  run.close()
  return message
}

const cold = (document: DesignDocument) => validateDocument(decodeDocumentBinary(encodeDocumentBinary(document)) as DesignDocument)

describe('#5737 plugin commits with explicit page variable modes', () => {
  it('keeps read-only access free of revisions and undo entries', async () => {
    const editor = makeEditor(fixture().doc)
    const before = editor.authoredDocument
    const bytes = encodeDocumentBinary(before)
    const version = editor.state.version
    const read = await runPlugin(editor, 'Read page modes', `
      const n = figma.currentPage.findOne(item => item.name === 'Original')
      figma.closePlugin(JSON.stringify({ name: n.name, x: n.x }))
    `)
    expect(JSON.parse(read!)).toEqual({ name: 'Original', x: 10 })
    expect(editor.authoredDocument).toBe(before)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(bytes)
    expect(editor.state.version).toBe(version)
    expect(editor.canUndo).toBe(false)
  })

  it.each([
    ['rename', `n.name = 'Changed'`, 'name', 'Changed', 'Original', (doc: DesignDocument, id: string) => doc.nodes[id].name],
    ['move', `n.x = 25`, 'x', 25, 10, (doc: DesignDocument, id: string) => doc.nodes[id].transform[4]],
    ['stroke style', `n.strokeStyleId = 'palette'`, 'strokeStyleId', 'palette', undefined, (doc: DesignDocument, id: string) => doc.nodes[id].styleRefs?.strokes],
  ] as const)('%s commits, preserves design system and page mode, and supports undo/redo/cold read', async (label, write, field, value, previous, read) => {
    for (const withPageModes of [false, true]) {
      const { doc, rect } = fixture(withPageModes)
      const editor = makeEditor(doc)
      const message = await runPlugin(editor, label, `
        const n = figma.getNodeById('${rect.id}')
        ${write}
        figma.closePlugin(JSON.stringify({ field: '${field}', read: n.${field} }))
      `)
      expect(JSON.parse(message!).read).toBe(value)
      const after = editor.authoredDocument
      expect(read(after, rect.id)).toBe(value)
      expect(after.designSystem).toBeDefined()
      expect(after.designSystem?.variables.red.values.Dark).toBe('#cc0000')
      expect(after.designSystem?.styles.palette.bindings).toEqual({ 'fills.0.color': 'red' })
      expect(after.pages[0].variableModes).toEqual(withPageModes ? { theme: 'Dark' } : undefined)

      const reopened = cold(after)
      expect(read(reopened, rect.id)).toBe(value)
      expect(reopened.designSystem?.variables.red.name).toBe('Red')
      expect(reopened.pages[0].variableModes).toEqual(after.pages[0].variableModes)

      editor.undo()
      expect(read(editor.authoredDocument, rect.id)).toBe(previous)
      expect(editor.authoredDocument.pages[0].variableModes).toEqual(after.pages[0].variableModes)
      editor.redo()
      expect(read(editor.authoredDocument, rect.id)).toBe(value)
      expect(editor.authoredDocument.designSystem?.styles.palette.name).toBe('palette')
    }
  })

  it('still rejects page variable modes when no design system exists', () => {
    const { doc } = fixture()
    delete doc.designSystem
    expect(() => validateDocument(doc)).toThrow('页面变量模式需要设计系统')
  })
})
