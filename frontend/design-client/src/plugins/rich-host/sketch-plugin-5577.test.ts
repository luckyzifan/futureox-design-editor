import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, validateDocument, type DesignDocument } from '../../model'
import { worldMatrix } from '../../geometry'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginFile, type PluginPromptRequest, type PluginPromptResult } from './index'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/', import.meta.url))
const editors: Editor[] = []

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function track(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function walk(directory: string, base: string, out: string[] = []) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) walk(path, base, out)
    else if (statSync(path).isFile()) out.push(relative(base, path).replaceAll('\\', '/'))
  }
  return out.sort()
}

function fixtureFolder(relativeDir: string): PluginFile[] {
  const directory = join(fixtureRoot, relativeDir)
  return walk(directory, directory).map(name => {
    const path = join(directory, name)
    const bytes = readFileSync(path)
    return {
      name, webkitRelativePath: name, size: bytes.byteLength,
      text: async () => readFileSync(path, 'utf8'),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    }
  })
}

function fixtureZip(relativeDir: string): Uint8Array {
  const directory = join(fixtureRoot, relativeDir)
  return zipSync(Object.fromEntries(walk(directory, directory).map(name => [name, new Uint8Array(readFileSync(join(directory, name)))])))
}

async function installFixture(relativeDir: string, packaging: 'folder' | 'zip') {
  return packaging === 'folder'
    ? pluginBundleFromFiles(fixtureFolder(relativeDir))
    : pluginBundleFromZip(fixtureZip(relativeDir))
}

function titlesDocument() {
  const doc = blank('Artboard Title Creator')
  doc.schemaVersion = 6
  const first = node('frame', 0, 80, 220, 120)
  first.name = 'Home'
  const second = node('frame', 300, 140, 240, 160)
  second.name = 'Detail'
  const rect = node('rectangle', 20, 300, 60, 40)
  rect.name = 'Note'
  doc.nodes[first.id] = first
  doc.nodes[second.id] = second
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [first.id, second.id, rect.id]
  return { doc, first, second, rect }
}

describe('#5577 Artboard Title Creator 0.9 local Sketch compatibility', () => {
  it('creates titles above artboards with an offset through the in-app settings form', async () => {
    const bundle = await installFixture('sketch/artboard-title-creator/Artboard Title Creator.sketchplugin', 'folder')
    expect(bundle.manifest.id).toBe('com.sonburn.sketchplugins.artboard-title-creator')
    const { doc, first, second } = titlesDocument()
    const editor = track(doc)
    const requests: PluginPromptRequest[] = []
    const run = await openPlugin(editor, bundle, {
      command: 'create',
      onPromptInput: async (request): Promise<PluginPromptResult> => {
        requests.push(request)
        return { cancelled: false, value: '', values: { field_0: 0, field_1: '12' } }
      },
    })
    try {
      expect(run.closed).toBe(true)
      expect(run.closeMessage).toBe('')
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({
        type: 'form',
        title: 'Artboard Title Creator',
      })
      expect(requests[0].fields?.map(field => [field.kind, field.label])).toEqual([
        ['radio', 'Choice 1'],
        ['text', 'Vertical offset:'],
      ])
      expect(requests[0].fields?.[0]).toMatchObject({ options: ['Above artboards', 'Below artboards'], selectedIndex: 0 })
      expect(requests[0].fields?.[1]).toMatchObject({ value: '0' })
      expect(run.notifications).toContain('Artboard titles created')
      const after = editor.authoredDocument
      const page = after.pages[0]
      const group = after.nodes[page.children.find(id => after.nodes[id].name === 'Artboard Titles')!]
      expect(group).toBeDefined()
      expect(group.kind).toBe('frame')
      expect(group.locked).toBe(false)
      expect(run.logs).toContain('unsupported_api: Legacy Sketch setIsLocked is kept as guest metadata so later plugin runs can replace their layers after FD reopen')
      const titles = group.children.map(id => after.nodes[id])
      expect(titles.map(title => title.name)).toEqual(['Home', 'Detail'])
      expect(titles.map(title => title.text)).toEqual(['Home', 'Detail'])
      expect(worldMatrix(after, titles[0].id).slice(4)).toEqual([first.transform[4], first.transform[5] - 60])
      expect(worldMatrix(after, titles[1].id).slice(4)).toEqual([second.transform[4], second.transform[5] - 60])
      const styleEntry = Object.entries(after.designSystem?.styles ?? {}).find(([, item]) => item.name === 'Artboard Titles')
      expect(styleEntry).toBeDefined()
      const styleId = styleEntry![0]
      const style = styleEntry![1]
      expect(titles.every(title => title.styleRefs?.textStyle === styleId)).toBe(true)
      expect(titles.every(title => title.fontSize === 18)).toBe(true)
      expect(style.value).toMatchObject({ lineHeightPixels: 48, weight: 700 })
      // FD reopen preserves titles, shared style, and plugin settings.
      const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(after)))
      const reopenedGroup = Object.values(reopened.nodes).find(item => item.name === 'Artboard Titles')!
      expect(reopenedGroup.children.map(id => reopened.nodes[id].text)).toEqual(['Home', 'Detail'])
      expect(reopened.nodes[reopenedGroup.children[0]].styleRefs?.textStyle).toBe(styleId)
    } finally {
      run.close()
    }
  })

  it('creates titles below artboards with a negative offset and replaces duplicates', async () => {
    const bundle = await installFixture('sketch/artboard-title-creator/Artboard Title Creator.sketchplugin', 'zip')
    const { doc, first, second } = titlesDocument()
    const editor = track(doc)
    const run = await openPlugin(editor, bundle, {
      command: 'create',
      onPromptInput: async (): Promise<PluginPromptResult> => ({
        cancelled: false, value: '', values: { field_0: 1, field_1: '-8' },
      }),
    })
    run.close()
    let after = editor.authoredDocument
    let groupId = after.pages[0].children.find(id => after.nodes[id].name === 'Artboard Titles')!
    let titles = after.nodes[groupId].children.map(id => after.nodes[id])
    expect(worldMatrix(after, titles[0].id).slice(4)).toEqual([first.transform[4], first.transform[5] + first.height - 8])
    expect(worldMatrix(after, titles[1].id).slice(4)).toEqual([second.transform[4], second.transform[5] + second.height - 8])

    const secondRun = await openPlugin(editor, bundle, {
      command: 'create',
      onPromptInput: async (): Promise<PluginPromptResult> => ({
        cancelled: false, value: '', values: { field_0: 1, field_1: '4' },
      }),
    })
    secondRun.close()
    after = editor.authoredDocument
    const groups = after.pages[0].children.filter(id => after.nodes[id].name === 'Artboard Titles')
    expect(groups).toHaveLength(1)
    groupId = groups[0]
    titles = after.nodes[groupId].children.map(id => after.nodes[id])
    expect(titles).toHaveLength(2)
    expect(worldMatrix(after, titles[0].id).slice(4)).toEqual([first.transform[4], first.transform[5] + first.height + 4])
    const titleStyles = Object.entries(after.designSystem?.styles ?? {}).filter(([, item]) => item.name === 'Artboard Titles')
    expect(titleStyles).toHaveLength(1)
    expect(titles.every(title => title.styleRefs?.textStyle === titleStyles[0][0])).toBe(true)
  })

  it('includes and precludes selected artboards with plugin tags and undo', async () => {
    const bundle = await installFixture('sketch/artboard-title-creator/Artboard Title Creator.sketchplugin', 'folder')
    const { doc, first, second, rect } = titlesDocument()
    const editor = track(doc)
    const before = encodeDocumentBinary(editor.authoredDocument)
    // First create titles with defaults from the dialog.
    const createRun = await openPlugin(editor, bundle, {
      command: 'create',
      onPromptInput: async (): Promise<PluginPromptResult> => ({ cancelled: false, value: '', values: { field_0: 0, field_1: '0' } }),
    })
    createRun.close()
    const created = encodeDocumentBinary(editor.authoredDocument)

    // Preclude the second artboard; only Home keeps a title.
    editor.select([second.id])
    const precludeRun = await openPlugin(editor, bundle, { command: 'preclude' })
    precludeRun.close()
    expect(precludeRun.notifications?.length).toBeGreaterThan(0)
    let after = editor.authoredDocument
    let group = Object.values(after.nodes).find(item => item.name === 'Artboard Titles')!
    expect(group.children.map(id => after.nodes[id].text)).toEqual(['Home'])

    // Include it again; both titles return.
    editor.select([second.id])
    const includeRun = await openPlugin(editor, bundle, { command: 'include' })
    includeRun.close()
    after = editor.authoredDocument
    group = Object.values(after.nodes).find(item => item.name === 'Artboard Titles')!
    expect(group.children.map(id => after.nodes[id].text)).toEqual(['Home', 'Detail'])

    // Non-artboard selection shows the in-app informational message without mutation.
    editor.select([rect.id])
    const versionBefore = editor.state.version
    const nonArtboard = await openPlugin(editor, bundle, { command: 'preclude' })
    nonArtboard.close()
    expect(nonArtboard.notifications).toContain('Artboard Title Creator: Select artboard(s) to preclude when creating artboard titles.')
    expect(editor.state.version).toBe(versionBefore)

    // Undo restores each single command atomically.
    editor.undo() // include
    after = editor.authoredDocument
    group = Object.values(after.nodes).find(item => item.name === 'Artboard Titles')!
    expect(group.children.map(id => after.nodes[id].text)).toEqual(['Home'])
    editor.undo() // preclude
    after = editor.authoredDocument
    group = Object.values(after.nodes).find(item => item.name === 'Artboard Titles')!
    expect(group.children.map(id => after.nodes[id].text)).toEqual(['Home', 'Detail'])
    editor.undo() // create
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    // Redo create returns the initially created titles.
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(created)
  })
  it('persists settings, tags, and runnable replacements across a cold FD reopen', async () => {
    const bundle = await installFixture('sketch/artboard-title-creator/Artboard Title Creator.sketchplugin', 'folder')
    const { doc, first, second } = titlesDocument()
    const editor = track(doc)
    const initial = await openPlugin(editor, bundle, {
      command: 'create',
      onPromptInput: async (): Promise<PluginPromptResult> => ({
        cancelled: false, value: '', values: { field_0: 0, field_1: '10' },
      }),
    })
    initial.close()
    const reopenedDoc = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)))
    const reopened = track(reopenedDoc)
    let prompt: PluginPromptRequest | undefined
    const dialog = await openPlugin(reopened, bundle, {
      command: 'create',
      onPromptInput: async (request): Promise<PluginPromptResult> => {
        prompt = request
        return { cancelled: true }
      },
    })
    dialog.close()
    expect(prompt?.fields?.[0]).toMatchObject({ selectedIndex: 0 })
    expect(prompt?.fields?.[1]).toMatchObject({ value: '10' })

    // Plugin tags and the shared style also survive the FD reopen; replacing titles works.
    reopened.select([second.id])
    const preclude = await openPlugin(reopened, bundle, { command: 'preclude' })
    preclude.close()
    const after = reopened.authoredDocument
    const groups = after.pages[0].children.filter(id => after.nodes[id].name === 'Artboard Titles')
    expect(groups).toHaveLength(1)
    const titles = after.nodes[groups[0]].children.map(id => after.nodes[id])
    expect(titles.map(title => title.text)).toEqual(['Home'])
    expect(titles[0].styleRefs?.textStyle).toBeTruthy()
    expect(titles[0].fontSize).toBe(18)
    expect(worldMatrix(after, titles[0].id).slice(4)).toEqual([first.transform[4], first.transform[5] - (48 + 10)])
    const titleStyles = Object.entries(after.designSystem?.styles ?? {}).filter(([, item]) => item.name === 'Artboard Titles')
    expect(titleStyles).toHaveLength(1)
    expect(titles[0].styleRefs?.textStyle).toBe(titleStyles[0][0])
  })

  it('fails closed without prompt input and leaves FD untouched on cancel', async () => {
    const bundle = await installFixture('sketch/artboard-title-creator/Artboard Title Creator.sketchplugin', 'folder')
    const { doc } = titlesDocument()
    const headless = track(doc)
    const before = encodeDocumentBinary(headless.authoredDocument)
    await expect(openPlugin(headless, bundle, { command: 'create' })).rejects.toMatchObject({ code: 'ui_input_unavailable' })
    expect(encodeDocumentBinary(headless.authoredDocument)).toEqual(before)
    expect(headless.canUndo).toBe(false)

    const cancelDoc = titlesDocument()
    const editor = track(cancelDoc.doc)
    const beforeCancel = encodeDocumentBinary(editor.authoredDocument)
    const cancelled = await openPlugin(editor, bundle, {
      command: 'create',
      onPromptInput: async (): Promise<PluginPromptResult> => ({ cancelled: true }),
    })
    cancelled.close()
    expect(cancelled.closed).toBe(true)
    expect(cancelled.notifications).toEqual([])
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeCancel)
    expect(editor.canUndo).toBe(false)
  })

})
