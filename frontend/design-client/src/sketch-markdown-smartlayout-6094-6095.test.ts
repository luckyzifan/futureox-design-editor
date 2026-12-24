import { readdirSync, readFileSync } from 'node:fs'
import { zipSync, unzipSync, strFromU8 } from 'fflate'
import { expect, test } from 'vitest'
import { parseDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import { export_sketch_json, forma_decode_json, forma_encode_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { validateDocument, type DesignDocument } from './model'

function officialArchive(feature: 'symbol-overrides' | 'smart-layout', metaPatch?: Record<string, unknown>) {
  const dir = new URL(`../../../testing/fixtures/sketch-official/reference-files/files/123/${feature}/`, import.meta.url)
  const pages = readdirSync(new URL('pages/', dir)).filter(name => name.endsWith('.json'))
  const files = Object.fromEntries(['document.json', 'meta.json', 'user.json', ...pages.map(name => `pages/${name}`)].map(name => {
    const bytes = readFileSync(new URL(name, dir))
    if (name === 'meta.json' && metaPatch) {
      return [name, new Uint8Array(Buffer.from(JSON.stringify({ ...JSON.parse(bytes.toString()), ...metaPatch })))]
    }
    return [name, new Uint8Array(bytes)]
  }))
  return zipSync(files)
}

function label(editor: Editor, owner: string) {
  const child = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === owner && n.kind === 'text')
  if (!child) throw new Error('Missing materialized instance label')
  return child
}

test('#6094 Sketch text override parses bold/italic/underline markup, preserves undo/redo and keeps source text', () => {
  const previousMode = interfacePreference.getSnapshot().uiMode
  interfacePreference.set({ uiMode: 'sketch' })
  const raw = parseDocumentJson(import_sketch_json(officialArchive('symbol-overrides'))) as { document: DesignDocument }
  const editor = new Editor(raw.document)
  try {
    const initialChild = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin && n.kind === 'text' && n.text === 'Custom label')!
    const owner = initialChild.instanceOrigin!.owner
    const key = initialChild.instanceOrigin!.key
    const source = editor.state.doc.nodes[initialChild.instanceOrigin!.source]
    const initial = editor.authoredDocument
    const initialRuns = structuredClone(initialChild.textRuns)
    const masterText = source.text
    const masterRuns = structuredClone(source.textRuns)

    editor.setSketchTextOverride(initialChild.id, '*BOLD* _italic_ [under]')
    expect(editor.lastChangeOutcome).toBe('committed')
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
    const styled = label(editor, owner)
    expect(styled.text).toBe('BOLD italic under')
    expect(styled.textRuns).toEqual([
      { start: 0, end: 4, weight: 700 },
      { start: 5, end: 11, italic: true },
      { start: 12, end: 17, underline: true },
    ])
    expect(editor.state.doc.nodes[owner].instance!.overrides[key]).toEqual({
      text: 'BOLD italic under',
      textRuns: styled.textRuns,
    })
    expect(editor.state.doc.nodes[source.id].text).toBe(masterText)
    expect(editor.state.doc.nodes[source.id].textRuns).toEqual(masterRuns)

    // Persisted FD and compatible Sketch export both keep local runs and source text.
    const fd = forma_encode_json(JSON.stringify(editor.authoredDocument))
    const fdDocument = parseDocumentJson(forma_decode_json(fd)) as DesignDocument
    const fdEditor = new Editor(fdDocument)
    try {
      expect(label(fdEditor, owner).text).toBe('BOLD italic under')
      expect(label(fdEditor, owner).textRuns).toEqual(styled.textRuns)
      expect(fdEditor.state.doc.nodes[source.id].text).toBe(masterText)
    } finally {
      fdEditor.dispose()
    }
    const exported = export_sketch_json(JSON.stringify(editor.authoredDocument))
    const exportedArchive = unzipSync(exported)
    const exportedPage = Object.values(exportedArchive)
      .filter((_, index) => Object.keys(exportedArchive)[index].startsWith('pages/'))
      .map(bytes => JSON.parse(strFromU8(bytes)))
      .find(page => page.layers?.some((layer: { do_objectID?: string }) => layer.do_objectID === owner))!
    const exportedInstance = exportedPage.layers.find((layer: { do_objectID?: string }) => layer.do_objectID === owner)
    expect(exportedInstance.overrideValues[0]).toMatchObject({
      overrideName: `${key}_stringValue`,
      value: '*BOLD* _italic_ [under]',
    })
    const sketchReopened = parseDocumentJson(import_sketch_json(exported)).document as DesignDocument
    const sketchEditor = new Editor(sketchReopened)
    try {
      const sketchLabel = Object.values(sketchEditor.state.doc.nodes)
        .find(n => n.instanceOrigin?.owner === owner && n.kind === 'text')!
      expect(sketchLabel.text).toBe('BOLD italic under')
      expect(sketchLabel.textRuns).toEqual(styled.textRuns)
      expect(sketchEditor.state.doc.nodes[source.id].text).toBe(masterText)
    } finally {
      sketchEditor.dispose()
    }

    editor.undo()
    expect(editor.authoredDocument).toEqual(initial)
    expect(label(editor, owner).text).toBe('Custom label')
    expect(label(editor, owner).textRuns).toEqual(initialRuns)
    expect(editor.canRedo).toBe(true)
    editor.redo()
    expect(label(editor, owner).text).toBe('BOLD italic under')
    expect(label(editor, owner).textRuns).toEqual([
      { start: 0, end: 4, weight: 700 },
      { start: 5, end: 11, italic: true },
      { start: 12, end: 17, underline: true },
    ])

    editor.setSketchTextOverride(label(editor, owner).id, '**BOLD** __italic__ [under]')
    expect(label(editor, owner).text).toBe('BOLD italic under')
    expect(label(editor, owner).textRuns).toEqual([
      { start: 0, end: 4, weight: 700 },
      { start: 5, end: 11, italic: true },
      { start: 12, end: 17, underline: true },
    ])

    editor.setSketchTextOverride(label(editor, owner).id, '\\*BOLD\\* 2 * 3 a_b_c [draft')
    expect(label(editor, owner).text).toBe('*BOLD* 2 * 3 a_b_c [draft')
    expect(editor.state.doc.nodes[owner].instance!.overrides[key]).toEqual({ text: '*BOLD* 2 * 3 a_b_c [draft' })

    editor.resetInstance(owner)
    expect(label(editor, owner).text).toBe(masterText)
    expect(label(editor, owner).textRuns).toEqual(masterRuns)
  } finally {
    editor.dispose()
    interfacePreference.set({ uiMode: previousMode })
  }
})

test('#6095 official Smart Layout instance keeps its name, height, source text box and override through Sketch export/reimport', () => {
  for (const metaPatch of [undefined, { version: 197, appVersion: '2026.4.2', build: 238559 }]) {
    const raw = parseDocumentJson(import_sketch_json(officialArchive('smart-layout', metaPatch))) as { document: DesignDocument }
    const editor = new Editor(raw.document)
    try {
      const instanceId = 'D15EAE03-52EF-4F5A-9561-D7D4D01F39D8'
      const masterId = 'A3C5AC85-F522-4102-A70C-F4BC4A97F492'
      const textId = '57D4BA60-8C28-45AF-9D12-5D63A769D784'
      const instance = editor.state.doc.nodes[instanceId]
      expect(instance.name).toBe('instance')
      expect(instance.transform[4]).toBe(0)
      expect(instance.transform[5]).toBe(100)
      expect(instance.width).toBe(100)
      expect(instance.height).toBe(59.51171875)
      const masterText = editor.state.doc.nodes[textId]
      expect(masterText.name).toBe('textItem')
      expect(masterText.transform.slice(4, 6)).toEqual([10, 8])
      expect([masterText.width, masterText.height]).toEqual([80, 16])
      expect(editor.state.doc.nodes[masterId].name).toBe('artboard')
      expect(instance.instance!.overrides[textId]).toEqual({ text: 'My really long text goes here' })

      const exported = export_sketch_json(JSON.stringify(editor.authoredDocument))
      const archive = unzipSync(exported)
      const exportedPage = JSON.parse(strFromU8(archive['pages/A0C14903-B57B-4010-8774-86C8732088AD.json']))
      const exportedInstance = exportedPage.layers.find((layer: { do_objectID?: string }) => layer.do_objectID === instanceId)
      expect(exportedInstance.name).toBe('instance')
      expect(exportedInstance.frame).toMatchObject({ x: 0, y: 100, width: 100, height: 59.51171875 })
      expect(exportedInstance.overrideValues[0]).toMatchObject({ overrideName: `${textId}_stringValue`, value: 'My really long text goes here' })
      const exportedSymbols = JSON.parse(strFromU8(archive['pages/0D06C972-7FCA-477C-A27F-38BDF430BF95.json']))
      const exportedMaster = exportedSymbols.layers.find((layer: { do_objectID?: string }) => layer.do_objectID === masterId)
      const exportedText = exportedMaster.layers[0].layers.find((layer: { do_objectID?: string }) => layer.do_objectID === textId)
      expect(exportedText.frame).toMatchObject({ x: 10, y: 8, width: 80, height: 16 })

      const reopenedRaw = parseDocumentJson(import_sketch_json(exported)) as { document: DesignDocument }
      const reopened = new Editor(reopenedRaw.document)
      try {
        const again = reopened.state.doc.nodes[instanceId]
        expect(again.name).toBe('instance')
        expect([again.transform[4], again.transform[5], again.width, again.height]).toEqual([0, 100, 100, 59.51171875])
        expect(reopened.state.doc.nodes[textId].transform.slice(4, 6)).toEqual([10, 8])
        expect([reopened.state.doc.nodes[textId].width, reopened.state.doc.nodes[textId].height]).toEqual([80, 16])
        expect(again.instance!.overrides[textId]).toEqual({ text: 'My really long text goes here' })
      } finally {
        reopened.dispose()
      }
    } finally {
      editor.dispose()
    }
  }
})
