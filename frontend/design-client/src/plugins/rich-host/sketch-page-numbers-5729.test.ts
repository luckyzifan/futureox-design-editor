import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, uid, validateDocument, type DesignDocument } from '../../model'
import { memoryPluginStorage, openPlugin, type PluginPromptRequest, type PluginPromptResult } from './index'
import { pluginBundleFromFiles, type PluginFile } from './load-folder'
import { pluginBundleFromZip } from './load-zip'
import { PluginApiError } from './errors'
import {
  ADAPTED_SKETCH_PAGE_NUMBERS_MANIFEST,
  ADAPTED_SKETCH_PAGE_NUMBERS_SCRIPT,
  createAdaptedSketchPageNumbersBundle,
} from './sketch-page-numbers-adapted'
import { detectCocoaScriptObjCSyntax } from './sketch-syntax'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/', import.meta.url))
const editors: Editor[] = []

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function walkDir(directory: string, base: string, out: string[] = []): string[] {
  for (const name of readdirSync(directory)) {
    const full = join(directory, name)
    if (statSync(full).isDirectory()) walkDir(full, base, out)
    else if (statSync(full).isFile()) out.push(relative(base, full).replaceAll('\\', '/'))
  }
  return out.sort()
}

function fixtureFolderFiles(relativeDir: string): PluginFile[] {
  const directory = join(fixtureRoot, relativeDir)
  return walkDir(directory, directory).map(name => {
    const full = join(directory, name)
    return {
      name,
      webkitRelativePath: name,
      size: statSync(full).size,
      text: async () => readFileSync(full, 'utf8'),
      arrayBuffer: async () => {
        const bytes = readFileSync(full)
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      },
    }
  })
}

function fixtureZip(relativeDir: string): Uint8Array {
  const directory = join(fixtureRoot, relativeDir)
  return zipSync(
    Object.fromEntries(walkDir(directory, directory).map(name => [name, new Uint8Array(readFileSync(join(directory, name)))])),
  )
}

function adaptedPackageEntries(): Record<string, Uint8Array> {
  const root = 'Page Numbers (Restricted JS Adaptation).sketchplugin/Contents/Sketch/'
  return {
    [`${root}manifest.json`]: strToU8(JSON.stringify(ADAPTED_SKETCH_PAGE_NUMBERS_MANIFEST)),
    [`${root}page-numbers-adapted.js`]: strToU8(ADAPTED_SKETCH_PAGE_NUMBERS_SCRIPT),
  }
}

function makeFolderFiles(entries: Record<string, Uint8Array>): PluginFile[] {
  return Object.entries(entries).map(([rel, bytes]) => ({
    name: rel.split('/').pop() ?? rel,
    webkitRelativePath: rel,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  }))
}

function makeScene() {
  const doc = blank('Page Numbers v0.3 QA')
  const names = ['Cover', 'Intro', 'Closing']
  const artboards: Array<{
    id: string
    name: string
    placeholderId: string
    ordinaryId: string
    shapeId: string
    ordinaryText: string
  }> = []
  for (let i = 0; i < names.length; i++) {
    const artboard = node('frame', i * 320, 0, 300, 200)
    artboard.name = names[i]
    const placeholder = node('text', 20, 20, 160, 30)
    placeholder.name = '{page}'
    placeholder.text = 'placeholder-' + names[i]
    const ordinary = node('text', 20, 60, 220, 30)
    ordinary.name = 'Title'
    ordinary.text = 'Keep ordinary text {page} ' + names[i]
    const shape = node('rectangle', 20, 110, 40, 40)
    shape.name = '{page}'
    artboard.children = [placeholder.id, ordinary.id, shape.id]
    doc.nodes[artboard.id] = artboard
    doc.nodes[placeholder.id] = placeholder
    doc.nodes[ordinary.id] = ordinary
    doc.nodes[shape.id] = shape
    doc.pages[0].children.push(artboard.id)
    artboards.push({
      id: artboard.id,
      name: names[i],
      placeholderId: placeholder.id,
      ordinaryId: ordinary.id,
      shapeId: shape.id,
      ordinaryText: ordinary.text,
    })
  }
  // A placeholder-named text loose on the page (outside any artboard) must stay untouched.
  const loose = node('text', 0, 260, 160, 30)
  loose.name = '{page}'
  loose.text = 'loose placeholder'
  doc.nodes[loose.id] = loose
  doc.pages[0].children.unshift(loose.id)
  return { doc, artboards, looseId: loose.id }
}

function expectPageNumbersPrompt(
  request: PluginPromptRequest | undefined,
  defaults: { start: string; prefix: string; suffix: string; reverse: boolean },
) {
  expect(request).toMatchObject({
    message: 'Set the start number, prefix/suffix, and artboard order.',
    title: 'Add Page Number',
    type: 'form',
    confirmLabel: 'Add',
    cancelLabel: 'Cancel',
    fields: [
      { id: 'field_0', kind: 'text', label: 'Start Number From', value: defaults.start },
      { id: 'field_1', kind: 'text', label: 'Prefix', value: defaults.prefix },
      { id: 'field_2', kind: 'text', label: 'Suffix', value: defaults.suffix },
      { id: 'field_3', kind: 'checkbox', label: 'Reverse Artboard Order (Top to Bottom)', checked: defaults.reverse },
    ],
  })
}

describe('#5729 Sketch Page Numbers v0.3 original package isolation & restricted JS adaptation', () => {
  it('keeps the unchanged original CocoaScript package rejected from fixture ZIP and folder before any dialog or FD change', async () => {
    const { doc, artboards } = makeScene()
    const editor = trackEditor(doc)
    editor.select([artboards[0].placeholderId])
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const beforeSelection = [...editor.state.selection]

    const bundles = [
      ['zip', pluginBundleFromZip(fixtureZip('sketch/page-numbers'))],
      ['folder', await pluginBundleFromFiles(fixtureFolderFiles('sketch/page-numbers'))],
    ] as const

    for (const [label, bundle] of bundles) {
      expect(bundle.manifest.id).toBe('com.gotomedia.pagenumbers')
      expect(bundle.manifest.name).toBe('Page Numbers')
      let prompts = 0
      for (let round = 0; round < 2; round++) {
        let caught: unknown
        try {
          await openPlugin(editor, bundle, {
            command: 'pagenumbers',
            onPromptInput: async (): Promise<PluginPromptResult> => {
              prompts += 1
              return { cancelled: true }
            },
          })
        } catch (error) {
          caught = error
        }
        expect(caught).toBeInstanceOf(PluginApiError)
        expect((caught as PluginApiError).code).toBe('unsupported_api')
        expect((caught as Error).message).toBe(
          'Original Sketch CocoaScript package is not compatible with this isolated JavaScript host: script "pagenumbers.cocoascript" uses CocoaScript Objective-C selector syntax ([doc pages] at line 6)',
        )
        expect(prompts).toBe(0)
        expect(editor.state.selection).toEqual(beforeSelection)
        expect(editor.canUndo).toBe(false)
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
      }
    }
  })

  it('exposes a selector-free restricted JS adaptation manifest and command', () => {
    expect(ADAPTED_SKETCH_PAGE_NUMBERS_MANIFEST.identifier).toBe('futureox.adapted.sketch.page-numbers')
    expect(ADAPTED_SKETCH_PAGE_NUMBERS_MANIFEST.name).toContain('Restricted JS Adaptation')
    expect(ADAPTED_SKETCH_PAGE_NUMBERS_MANIFEST.commands).toHaveLength(1)
    expect(ADAPTED_SKETCH_PAGE_NUMBERS_MANIFEST.commands[0]).toMatchObject({
      identifier: 'pagenumbers',
      script: 'page-numbers-adapted.js',
      handler: 'onRun',
    })
    expect(detectCocoaScriptObjCSyntax(ADAPTED_SKETCH_PAGE_NUMBERS_SCRIPT)).toBeNull()
    const bundle = createAdaptedSketchPageNumbersBundle()
    expect(bundle.sketchAdapter).toBe(true)
    expect(bundle.manifest.id).toBe('futureox.adapted.sketch.page-numbers')
  })

  it('runs the ZIP and folder adapted package with defaults, cancel, headless fail-closed, reversed numbering, persisted preferences, undo/redo and FD reopen', async () => {
    const entries = adaptedPackageEntries()
    const bundles = [
      ['zip', pluginBundleFromZip(zipSync(entries))],
      ['folder', await pluginBundleFromFiles(makeFolderFiles(entries))],
    ] as const

    for (const [_label, bundle] of bundles) {
      const { doc, artboards, looseId } = makeScene()
      const editor = trackEditor(doc)
      editor.select([artboards[0].placeholderId])
      const beforeFd = encodeDocumentBinary(editor.authoredDocument)
      const storage = memoryPluginStorage()

      // Headless hosts without onPromptInput fail closed before mutation.
      await expect(openPlugin(editor, bundle, { command: 'pagenumbers', storage }))
        .rejects.toMatchObject({ code: 'ui_input_unavailable' })
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
      expect(editor.canUndo).toBe(false)

      // Cancel in the bounded in-app settings form leaves FD, undo, and defaults untouched.
      let prompts: PluginPromptRequest[] = []
      const cancelRun = await openPlugin(editor, bundle, {
        command: 'pagenumbers',
        storage,
        onPromptInput: async req => {
          prompts.push(req)
          return { cancelled: true }
        },
      })
      cancelRun.close()
      expect(prompts).toHaveLength(1)
      expectPageNumbersPrompt(prompts[0], { start: '1', prefix: 'Page ', suffix: '.', reverse: true })
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
      expect(editor.canUndo).toBe(false)

      // Confirm custom start/prefix/suffix with reverse artboard order enabled (default checked).
      prompts = []
      const confirmRun = await openPlugin(editor, bundle, {
        command: 'pagenumbers',
        storage,
        onPromptInput: async req => {
          prompts.push(req)
          return {
            cancelled: false,
            value: '',
            values: { field_0: '5', field_1: 'No. ', field_2: ' / end', field_3: true },
          }
        },
      })
      confirmRun.close()
      expect(prompts).toHaveLength(1)
      expectPageNumbersPrompt(prompts[0], { start: '1', prefix: 'Page ', suffix: '.', reverse: true })
      expect(editor.state.selection).toEqual([artboards[0].placeholderId])
      expect(editor.authoredDocument.nodes[artboards[2].placeholderId].text).toBe('No. 5 / end')
      expect(editor.authoredDocument.nodes[artboards[1].placeholderId].text).toBe('No. 6 / end')
      expect(editor.authoredDocument.nodes[artboards[0].placeholderId].text).toBe('No. 7 / end')
      for (const artboard of artboards) {
        expect(editor.authoredDocument.nodes[artboard.placeholderId].name).toBe('{page}')
        expect(editor.authoredDocument.nodes[artboard.ordinaryId].text).toBe(artboard.ordinaryText)
        expect(editor.authoredDocument.nodes[artboard.ordinaryId].name).toBe('Title')
        expect(editor.authoredDocument.nodes[artboard.shapeId].name).toBe('{page}')
      }
      expect(editor.authoredDocument.nodes[looseId].text).toBe('loose placeholder')

      // Cold binary .fd reopen preserves all page numbers and untouched ordinary text.
      const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
      expect(reopened.nodes[artboards[2].placeholderId].text).toBe('No. 5 / end')
      expect(reopened.nodes[artboards[1].placeholderId].text).toBe('No. 6 / end')
      expect(reopened.nodes[artboards[0].placeholderId].text).toBe('No. 7 / end')
      expect(reopened.nodes[artboards[0].ordinaryId].text).toBe(artboards[0].ordinaryText)
      expect(reopened.nodes[looseId].text).toBe('loose placeholder')

      // Confirmed values persist as local defaults for the next run; cancelling keeps numbered FD.
      const numberedFd = encodeDocumentBinary(editor.authoredDocument)
      let nextPrompt: PluginPromptRequest | undefined
      const secondCancelRun = await openPlugin(editor, bundle, {
        command: 'pagenumbers',
        storage,
        onPromptInput: async req => {
          nextPrompt = req
          return { cancelled: true }
        },
      })
      secondCancelRun.close()
      expectPageNumbersPrompt(nextPrompt, { start: '5', prefix: 'No. ', suffix: ' / end', reverse: true })
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(numberedFd)

      // One atomic undo restores exact original FD bytes; redo restores all numbered text.
      expect(editor.canUndo).toBe(true)
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
      expect(editor.authoredDocument.nodes[artboards[0].placeholderId].text).toBe('placeholder-Cover')
      expect(editor.canUndo).toBe(false)
      editor.redo()
      expect(editor.authoredDocument.nodes[artboards[2].placeholderId].text).toBe('No. 5 / end')
      expect(editor.authoredDocument.nodes[artboards[1].placeholderId].text).toBe('No. 6 / end')
      expect(editor.authoredDocument.nodes[artboards[0].placeholderId].text).toBe('No. 7 / end')
    }
  })

  it('supports forward artboard order, empty prefix/suffix, multiple pages, and rejects an invalid start number without mutation', async () => {
    const { doc, artboards } = makeScene()
    const page2 = { ...doc.pages[0], id: uid(), name: 'Second Page', background: doc.pages[0].background, children: [] as string[] }
    const extraArtboard = node('frame', 0, 0, 300, 200)
    extraArtboard.name = 'Appendix'
    const extraPlaceholder = node('text', 20, 20, 160, 30)
    extraPlaceholder.name = '{page}'
    extraPlaceholder.text = 'placeholder-Appendix'
    extraArtboard.children = [extraPlaceholder.id]
    doc.nodes[extraArtboard.id] = extraArtboard
    doc.nodes[extraPlaceholder.id] = extraPlaceholder
    page2.children = [extraArtboard.id]
    doc.pages.push(page2)
    const editor = trackEditor(doc)
    const bundle = createAdaptedSketchPageNumbersBundle()
    const storage = memoryPluginStorage()

    const run = await openPlugin(editor, bundle, {
      command: 'pagenumbers',
      storage,
      onPromptInput: async (): Promise<PluginPromptResult> => ({
        cancelled: false,
        value: '',
        values: { field_0: '2', field_1: '', field_2: '', field_3: false },
      }),
    })
    run.close()
    expect(editor.authoredDocument.nodes[artboards[0].placeholderId].text).toBe('2')
    expect(editor.authoredDocument.nodes[artboards[1].placeholderId].text).toBe('3')
    expect(editor.authoredDocument.nodes[artboards[2].placeholderId].text).toBe('4')
    expect(editor.authoredDocument.nodes[extraPlaceholder.id].text).toBe('5')

    const invalid = makeScene()
    const invalidEditor = trackEditor(invalid.doc)
    const beforeInvalid = encodeDocumentBinary(invalidEditor.authoredDocument)
    const invalidRun = await openPlugin(invalidEditor, bundle, {
      command: 'pagenumbers',
      storage: memoryPluginStorage(),
      onPromptInput: async (): Promise<PluginPromptResult> => ({
        cancelled: false,
        value: '',
        values: { field_0: 'not-a-number', field_1: 'Page ', field_2: '.', field_3: true },
      }),
    })
    invalidRun.close()
    expect(invalidRun.notifications).toContain('Please enter a valid starting number.')
    expect(encodeDocumentBinary(invalidEditor.authoredDocument)).toEqual(beforeInvalid)
    expect(invalidEditor.canUndo).toBe(false)
  })
})
