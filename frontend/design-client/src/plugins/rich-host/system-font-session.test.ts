import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { createPluginSession } from './session'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

// Session-level checks for the system-font side channel behind loadFontAsync:
// the pending job hand-off, the font.import envelope handling, and the family
// alias that later fontName writes resolve against.
const ttf = () => readFileSync(new URL('../../../public/fonts/NotoSansSC.ttf', import.meta.url))

function stageText(session: ReturnType<typeof createPluginSession>, family: string, style: string) {
  const { id } = session.call('create', { kind: 'text' }) as { id: string }
  session.call('patch', { id, props: { fontName: { family, style }, characters: 'AB' } })
  return id
}

describe('system font session', () => {
  const face = { id: 'sys-1', family: 'Editor Sans', style: 'Regular', index: 0, weight: 400, italic: false }

  function session(systemFonts?: Parameters<typeof createPluginSession>[1]['systemFonts']) {
    const editor = new Editor(blank('System fonts'))
    editors.push(editor)
    return { editor, session: createPluginSession(editor, { name: 't', pluginId: 't', uiHtml: null, systemFonts }) }
  }

  it('returns a pending job only when a catalog is available', () => {
    const withCatalog = session({ list: async () => [face], read: async () => null })
    expect(withCatalog.session.call('loadFont', { family: 'Editor Sans', style: 'Regular' })).toEqual({ pending: 'font-1' })
    const withoutCatalog = session(undefined)
    expect(() => withoutCatalog.session.call('loadFont', { family: 'Editor Sans', style: 'Regular' }))
      .toThrowError(/not loaded in this document/)
  })

  it('imports catalog bytes through font.import and resolves the family alias', () => {
    const { editor, session: value } = session({ list: async () => [face], read: async () => null })
    expect(value.call('loadFont', { family: 'Editor Sans', style: 'Regular' })).toEqual({ pending: 'font-1' })
    const job = value.takeFontJobs()
    expect(job?.family).toBe('Editor Sans')
    const imported = value.importSystemFont(job!, ttf().toString('base64'), face)
    expect(imported.id).toBe('font:sys:editor-sans-regular')
    // A preload is available to the plugin, but only text use authors it.
    expect(value.call('loadFont', { family: 'Editor Sans', style: 'Regular' })).toEqual({ loaded: true })
    value.flush()
    expect(Object.keys(editor.state.doc.fonts ?? {})).toEqual([])
    expect(editor.canUndo).toBe(false)
    const id = stageText(value, 'Editor Sans', 'Regular')
    value.flush()
    expect(Object.keys(editor.state.doc.fonts ?? {})).toEqual(['font:sys:editor-sans-regular'])
    expect(editor.state.doc.nodes[id].textStyle?.fontId).toBe(imported.id)
    editor.undo()
    expect(editor.state.doc.fonts).toBeUndefined()
    expect(editor.state.doc.nodes[id]).toBeUndefined()
    expect(value.call('loadFont', { family: 'Editor Sans', style: 'Regular' })).toEqual({ loaded: true })
  })

  it('reuses the exact saved system font after cold reopen and rejects a content conflict', () => {
    const inter = readFileSync(new URL('../../../public/fonts/inter/Inter-Regular.ttf', import.meta.url))
    const poppins = readFileSync(new URL('../../../public/fonts/poppins/Poppins-Regular.ttf', import.meta.url))
    const coldFace = { id: 'sys-inter', family: 'Inter', style: 'Regular', index: 0, weight: 400, italic: false }
    const original = new Editor(blank('Cold system font'))
    editors.push(original)
    const first = createPluginSession(original, { name: 't', pluginId: 't', uiHtml: null })
    const job = { id: 'font-1', family: 'Inter', style: 'Regular' }
    expect(first.importSystemFont(job, inter.toString('base64'), coldFace).id).toBe('font:sys:inter-regular')
    const id = stageText(first, 'Inter', 'Regular')
    first.flush()
    const saved = structuredClone(original.authoredDocument)
    expect(saved.nodes[id].textStyle?.fontId).toBe('font:sys:inter-regular')
    const reopened = new Editor(saved)
    editors.push(reopened)
    const version = reopened.state.version
    const second = createPluginSession(reopened, { name: 't', pluginId: 't', uiHtml: null, systemFonts: { list: async () => [coldFace], read: async () => null } })
    expect(second.call('loadFont', { family: 'Inter', style: 'Regular' })).toEqual({ pending: 'font-1' })
    const reusedJob = second.takeFontJobs()
    expect(second.importSystemFont(reusedJob!, inter.toString('base64'), coldFace).id).toBe('font:sys:inter-regular')
    expect(reopened.state.version).toBe(version)
    expect(reopened.canUndo).toBe(false)
    expect(Object.keys(reopened.state.doc.fonts ?? {})).toEqual(['font:sys:inter-regular'])
    expect(second.call('loadFont', { family: 'Inter', style: 'Regular' })).toEqual({ loaded: true })

    const conflictDoc = structuredClone(saved)
    conflictDoc.fonts!['font:sys:inter-regular'].data = poppins.toString('base64')
    const conflictEditor = new Editor(conflictDoc)
    editors.push(conflictEditor)
    const conflict = createPluginSession(conflictEditor, { name: 't', pluginId: 't', uiHtml: null, systemFonts: { list: async () => [coldFace], read: async () => null } })
    expect(conflict.call('loadFont', { family: 'Inter', style: 'Regular' })).toEqual({ pending: 'font-1' })
    const conflictJob = conflict.takeFontJobs()
    expect(() => conflict.importSystemFont(conflictJob!, inter.toString('base64'), coldFace)).toThrow(/font_conflict|conflicts/)
    expect(conflictEditor.state.doc.fonts?.['font:sys:inter-regular'].data).toBe(poppins.toString('base64'))
  })

  it('imports an extracted collection face at its returned buffer index instead of its catalog index (#4453)', () => {
    const { editor, session: value } = session(undefined)
    const sourceFace = { id: 'sys-collection-medium', family: 'Collection Sans', style: 'Medium', index: 5, sourceIndex: 5, weight: 500, italic: false }
    const job = { id: 'font-1', family: 'Collection Sans', style: 'Medium' }
    const imported = value.importSystemFont(job, ttf().toString('base64'), sourceFace, 0)
    expect(imported.id).toBe('font:sys:collection-sans-medium')
    expect(() => value.importSystemFont({ ...job, style: 'Bold' }, ttf().toString('base64'), { ...sourceFace, id: 'bad', style: 'Bold' }, 5))
      .toThrow(/face index does not exist/i)
    const text = stageText(value, 'Collection Sans', 'Medium')
    value.flush()
    expect(editor.state.doc.nodes[text].textStyle?.fontId).toBe(imported.id)
    expect(editor.state.doc.fonts?.[imported.id].index).toBe(0)
  })

  it('drops an unused pending system font import when the plugin turn is abandoned', () => {
    const { editor, session: value } = session({ list: async () => [face], read: async () => null })
    const version = editor.state.version
    expect(value.call('loadFont', { family: 'Editor Sans', style: 'Regular' })).toEqual({ pending: 'font-1' })
    const job = value.takeFontJobs()
    const imported = value.importSystemFont(job!, ttf().toString('base64'), face)
    expect(imported.id).toBe('font:sys:editor-sans-regular')
    expect(Object.keys(editor.state.doc.fonts ?? {})).toEqual([])
    value.abandonTurn()
    expect(editor.state.doc.fonts).toBeUndefined()
    expect(editor.state.version).toBe(version)
    expect(editor.canUndo).toBe(false)
    // The runtime cache/alias is gone with the dropped pending import, so a
    // later load in this session queues the face again instead of dangling.
    expect(value.call('loadFont', { family: 'Editor Sans', style: 'Regular' })).toEqual({ pending: expect.stringMatching(/^font-/) })
  })

  it('matches faces by family with named-style, weight, then nearest-weight fallback', () => {
    const { session: value } = session(undefined)
    const faces = [
      { id: 'a', family: 'Editor Sans', style: 'Light', index: 0, weight: 300, italic: false },
      { id: 'b', family: 'Editor Sans', style: 'Bold', index: 0, weight: 700, italic: false },
      { id: 'c', family: 'Editor Sans', style: 'Regular', index: 0, weight: 400, italic: false },
      { id: 'i', family: 'Editor Sans', style: 'Italic', index: 0, weight: 400, italic: true },
      { id: 'other', family: 'Other Sans', style: 'Regular', index: 0, weight: 400, italic: false },
    ]
    expect(value.matchSystemFont(faces, 'editor sans', 'Regular')?.id).toBe('c')
    expect(value.matchSystemFont(faces, 'Editor Sans', 'Bold')?.id).toBe('b')
    expect(value.matchSystemFont(faces, 'Editor Sans', 'Semi Bold')?.id).toBe('b')
    expect(value.matchSystemFont(faces, 'Editor Sans', 'Thin')?.id).toBe('a')
    expect(value.matchSystemFont(faces, 'Editor Sans', 'Italic')?.id).toBe('i')
    expect(value.matchSystemFont(faces, 'Missing Sans', 'Regular')).toBeNull()
  })
})

describe('system font per-weight aliases', () => {
  const regular = { id: 'f-regular', family: 'Static Sans', style: 'Regular', index: 0, weight: 400, italic: false }
  const bold = { id: 'f-bold', family: 'Static Sans', style: 'Bold', index: 0, weight: 700, italic: false }
  const regularBytes = () => readFileSync(new URL('../../../public/fonts/poppins/Poppins-Regular.ttf', import.meta.url)).toString('base64')
  const boldBytes = () => readFileSync(new URL('../../../public/fonts/poppins/Poppins-Bold.ttf', import.meta.url)).toString('base64')

  it('keeps separate faces per weight and reuses one catalog face across styles', () => {
    const editor = new Editor(blank('Static fonts'))
    editors.push(editor)
    const value = createPluginSession(editor, { name: 't', pluginId: 't', uiHtml: null })
    const data = regularBytes()
    const regularImport = value.importSystemFont({ id: 'j1', family: 'Static Sans', style: 'Regular' }, data, regular)
    const boldImport = value.importSystemFont({ id: 'j2', family: 'Static Sans', style: 'Bold' }, boldBytes(), bold)
    expect(regularImport.id).not.toBe(boldImport.id)
    // Semi Bold lands on the Bold catalog face: no third import, shared fontId.
    const semiBold = value.importSystemFont({ id: 'j3', family: 'Static Sans', style: 'Semi Bold' }, boldBytes(), bold)
    expect(semiBold.id).toBe(boldImport.id)
    value.flush()
    expect(Object.keys(editor.state.doc.fonts ?? {})).toEqual([])
    const regularId = stageText(value, 'Static Sans', 'Regular')
    const boldId = stageText(value, 'Static Sans', 'Bold')
    const semiBoldId = stageText(value, 'Static Sans', 'Semi Bold')
    value.flush()
    expect(Object.keys(editor.state.doc.fonts ?? {})).toHaveLength(2)
    expect(editor.state.doc.nodes[regularId].textStyle?.fontId).toBe(regularImport.id)
    expect(editor.state.doc.nodes[boldId].textStyle?.fontId).toBe(boldImport.id)
    expect(editor.state.doc.nodes[semiBoldId].textStyle?.fontId).toBe(boldImport.id)
    // Both weights resolve without another job.
    expect(value.call('loadFont', { family: 'Static Sans', style: 'Bold' })).toEqual({ loaded: true })
    expect(value.call('loadFont', { family: 'Static Sans', style: 'Semi Bold' })).toEqual({ loaded: true })
  })
})
