import { parseDocumentJson } from './document-compact-json'
import { readdirSync, readFileSync } from 'node:fs'
import { zipSync } from 'fflate'
import { beforeAll, expect, test } from 'vitest'
import { Editor } from './engine'
import { import_sketch_json, initSync } from './generated/design-kernel/design_kernel'
import { initializePicking } from './kernel/picking'
import { blank, node, validateDocument, type DesignDocument } from './model'

const versions = [118, 119, 120, 121, 123] as const

beforeAll(async () => {
  const wasm = readFileSync(new URL('./generated/design-kernel/design_kernel_bg.wasm', import.meta.url))
  initSync({ module: wasm })
  await initializePicking({
    wasm: new Uint8Array(wasm),
    font: readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
  })
})

function officialEditor(version: (typeof versions)[number]) {
  const dir = new URL(`../../../testing/fixtures/sketch-official/reference-files/files/${version}/symbol-overrides/`, import.meta.url)
  const page = `pages/${readdirSync(new URL('pages/', dir)).find(name => name.endsWith('.json'))}`
  const files = Object.fromEntries(['document.json', 'meta.json', 'user.json', page].map(name =>
    [name, new Uint8Array(readFileSync(new URL(name, dir)))],
  ))
  const document = parseDocumentJson(import_sketch_json(zipSync(files))).document as DesignDocument
  const editor = new Editor(document)
  const child = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin && n.kind === 'text' && n.text === 'Custom label')
  if (!child?.instanceOrigin) {
    editor.dispose()
    throw new Error(`Official Sketch ${version} fixture has no materialized Custom label`)
  }
  const master = editor.state.doc.nodes[child.instanceOrigin.source]
  return {
    editor,
    owner: child.instanceOrigin.owner,
    key: child.instanceOrigin.key,
    initial: editor.authoredDocument,
    initialRuns: structuredClone(child.textRuns)!,
    masterText: master.text,
    masterRuns: structuredClone(master.textRuns),
  }
}

function label(editor: Editor, owner: string) {
  const child = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === owner && n.kind === 'text')
  if (!child) throw new Error('Missing materialized instance label')
  return child
}

function expectCommitted(editor: Editor) {
  expect(editor.lastChangeOutcome).toBe('committed')
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
}

function expectRestored(editor: Editor, initial: DesignDocument, owner: string, runs: DesignDocument['nodes'][string]['textRuns']) {
  expect(editor.authoredDocument).toEqual(initial)
  expect(label(editor, owner).text).toBe('Custom label')
  expect(label(editor, owner).textRuns).toEqual(runs)
  expect(editor.canUndo).toBe(false)
  expect(editor.canRedo).toBe(true)
}

test.each(versions)('#3788 Sketch %i rich-text override shrinks, clears, blanks and undoes atomically', version => {
  const fixture = officialEditor(version)
  const { editor, owner, key, initial, initialRuns, masterText, masterRuns } = fixture
  try {
    expect(initialRuns.map(({ start, end }) => [start, end])).toEqual([[0, 8], [8, 12]])

    editor.setSketchTextOverride(label(editor, owner).id, 'Bye')
    expectCommitted(editor)
    expect(label(editor, owner).text).toBe('Bye')
    expect(label(editor, owner).textRuns).toEqual([{ ...initialRuns[0], start: 0, end: 3 }])
    expect(editor.state.doc.nodes[owner].instance!.overrides[key]).toEqual({ text: 'Bye' })
    editor.undo()
    expectRestored(editor, initial, owner, initialRuns)

    editor.setSketchTextOverride(label(editor, owner).id, '')
    expectCommitted(editor)
    expect(label(editor, owner).text).toBe(masterText)
    expect(label(editor, owner).textRuns).toEqual(masterRuns)
    expect(editor.state.doc.nodes[owner].instance!.overrides).toEqual({})
    editor.undo()
    expectRestored(editor, initial, owner, initialRuns)

    editor.setSketchTextOverride(label(editor, owner).id, '', { explicitBlank: true })
    expectCommitted(editor)
    expect(label(editor, owner).text).toBe('')
    expect(label(editor, owner).textRuns ?? []).toEqual([])
    expect(editor.state.doc.nodes[owner].instance!.overrides[key]).toEqual({ text: '' })
    editor.undo()
    expectRestored(editor, initial, owner, initialRuns)
  } finally {
    editor.dispose()
  }
})

test('#3788 equal-length, longer, multilingual and whole-instance Reset keep their semantics', () => {
  const { editor, owner, key, initial, initialRuns, masterText, masterRuns } = officialEditor(123)
  try {
    for (const text of ['Other label!', 'A longer replacement', '短😀e\u0301']) {
      editor.setSketchTextOverride(label(editor, owner).id, text)
      expectCommitted(editor)
      expect(label(editor, owner).text).toBe(text)
      expect(label(editor, owner).textRuns?.length).toBeGreaterThan(0)
      expect(editor.state.doc.nodes[owner].instance!.overrides[key].text).toBe(text)
      editor.undo()
      expectRestored(editor, initial, owner, initialRuns)
    }

    editor.setSketchTextOverride(label(editor, owner).id, 'Bye')
    expectCommitted(editor)
    const overridden = editor.authoredDocument
    editor.resetInstance(owner)
    expectCommitted(editor)
    expect(label(editor, owner).text).toBe(masterText)
    expect(label(editor, owner).textRuns).toEqual(masterRuns)
    expect(editor.state.doc.nodes[owner].instance!.overrides).toEqual({})
    editor.undo()
    expect(editor.authoredDocument).toEqual(overridden)
    expect(label(editor, owner).text).toBe('Bye')
    editor.undo()
    expectRestored(editor, initial, owner, initialRuns)
  } finally {
    editor.dispose()
  }
})

test('#3788 exposed text properties retain distinct rich-text runs and one undo', () => {
  const document = blank('RichTextProperty')
  const master = node('frame', 0, 0, 120, 40)
  const source = node('text', 10, 10, 100, 20)
  source.name = 'Label'
  source.text = 'Custom label'
  source.textRuns = [
    { start: 0, end: 8, color: '#ff0000' },
    { start: 8, end: 12, color: '#0000ff' },
  ]
  master.children = [source.id]
  document.nodes[master.id] = master
  document.nodes[source.id] = source
  document.pages[0].children = [master.id]
  const editor = new Editor(document)
  try {
    editor.select([master.id])
    editor.createComponent()
    const componentId = editor.state.selection[0]
    editor.exposeComponentProperty(source.id, 'text', 'Label')
    const propertyId = Object.keys(editor.state.doc.nodes[componentId].component!.properties)[0]
    editor.insertComponent(componentId)
    const owner = editor.state.selection[0]
    const initial = editor.authoredDocument
    const key = label(editor, owner).instanceOrigin!.key

    editor.setSketchTextOverride(label(editor, owner).id, 'Custom lab')
    expectCommitted(editor)
    expect(label(editor, owner).text).toBe('Custom lab')
    expect(label(editor, owner).textRuns).toEqual([
      { start: 0, end: 8, color: '#ff0000' },
      { start: 8, end: 10, color: '#0000ff' },
    ])
    expect(editor.state.doc.nodes[owner].instance!.propertyValues[propertyId]).toBe('Custom lab')
    expect(editor.state.doc.nodes[owner].instance!.overrides[key]?.text).toBeUndefined()
    editor.undo()
    expect(editor.authoredDocument).toEqual(initial)
    expect(label(editor, owner).text).toBe('Custom label')
    expect(label(editor, owner).textRuns).toEqual(source.textRuns)
    expect(editor.canRedo).toBe(true)
  } finally {
    editor.dispose()
  }
})
