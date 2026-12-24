import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { activateDocumentFonts, kernelTextLayout } from '../../kernel/picking'
import { blank, defaultSizing, defaultTextStyle, node, paint, validateDocument, type DesignDocument } from '../../model'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip, type PluginBundle, type PluginFile, type PluginPromptRequest } from './index'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/', import.meta.url))
const automateFixture = 'sketch/automate-sketch/automate-sketch.sketchplugin'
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
      name,
      webkitRelativePath: name,
      size: bytes.byteLength,
      text: async () => readFileSync(path, 'utf8'),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    }
  })
}

function fixtureZip(relativeDir: string): Uint8Array {
  const directory = join(fixtureRoot, relativeDir)
  return zipSync(Object.fromEntries(walk(directory, directory).map(name => [name, new Uint8Array(readFileSync(join(directory, name)))])))
}

async function automateBundle(packaging: 'folder' | 'zip'): Promise<PluginBundle> {
  return packaging === 'folder'
    ? pluginBundleFromFiles(fixtureFolder(automateFixture))
    : pluginBundleFromZip(fixtureZip(automateFixture))
}

function withTelemetryDeclined() {
  const prompts: PluginPromptRequest[] = []
  let networkCalls = 0
  return {
    prompts,
    get networkCalls() { return networkCalls },
    hooks: {
      onPromptInput: (request: PluginPromptRequest) => {
        prompts.push(request)
        return { cancelled: false, value: 'Disagree' as const }
      },
      fetch: async () => {
        networkCalls += 1
        throw new Error('local plugin command must not perform network I/O')
      },
    },
  }
}

describe('Automate Sketch v96.3.20230530 original package compatibility (#6385, #6386)', () => {
  it.each(['folder', 'zip'] as const)('removes empty groups through the original remove_empty_groups command (%s)', async packaging => {
    const bundle = await automateBundle(packaging)
    expect(bundle.manifest.id).toBe('com.ashung.hung.automate_sketch')
    expect(bundle.sketchCommandIndex?.total).toBe(291)

    const doc = blank('Automate empty groups')
    doc.schemaVersion = 38
    const empty = node('group', 10, 10, 100, 80)
    empty.name = 'Empty Group'
    const filled = node('group', 140, 10, 120, 80)
    filled.name = 'Filled Group'
    const rect = node('rectangle', 160, 30, 40, 24)
    rect.name = 'Rectangle'
    rect.fills = [paint('#234567')]
    filled.children = [rect.id]
    const other = node('rectangle', 40, 140, 30, 20)
    other.name = 'Untouched'
    doc.nodes = { [empty.id]: empty, [filled.id]: filled, [rect.id]: rect, [other.id]: other }
    doc.pages[0].children = [empty.id, filled.id, other.id]
    const editor = track(doc)
    const before = encodeDocumentBinary(editor.authoredDocument)
    const telemetry = withTelemetryDeclined()

    for (let runIndex = 0; runIndex < 4; runIndex++) {
      const run = await openPlugin(editor, bundle, { command: 'remove_empty_groups', ...telemetry.hooks })
      try {
        expect(run.closed).toBe(true)
        expect(run.closeMessage).toBe('')
        if (runIndex === 0) expect(run.notifications).toContain('😊 1 empty group removed.')
        else expect(run.notifications).toContain('👍 Your document has no empty group.')
      } finally {
        run.close()
      }
    }
    expect(telemetry.networkCalls).toBe(0)
    expect(telemetry.prompts.length).toBeGreaterThan(0)
    expect(telemetry.prompts.every(request => request.possibleValues?.includes('Disagree'))).toBe(true)

    const after = editor.authoredDocument
    expect(after.pages[0].children).toEqual([filled.id, other.id])
    expect(after.nodes[empty.id]).toBeUndefined()
    expect(after.nodes[filled.id]).toMatchObject({ children: [rect.id], name: 'Filled Group' })
    expect(after.nodes[rect.id]).toEqual(doc.nodes[rect.id])
    expect(after.nodes[other.id]).toEqual(doc.nodes[other.id])
    const afterBytes = encodeDocumentBinary(after)
    expect(afterBytes).not.toEqual(before)
    const reopened = validateDocument(decodeDocumentBinary(afterBytes) as DesignDocument)
    expect(reopened.pages[0].children).toEqual([filled.id, other.id])
    expect(reopened.nodes[empty.id]).toBeUndefined()

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(afterBytes)
  }, 90_000)

  it('removes a selected empty group and preserves containsLayers semantics for live children', async () => {
    const bundle = await automateBundle('folder')
    const doc = blank('Automate selected empty group')
    doc.schemaVersion = 38
    const empty = node('group', 20, 20, 100, 80)
    empty.name = 'Selected Empty'
    const nestedParent = node('group', 150, 20, 160, 100)
    nestedParent.name = 'Nested Parent'
    const nestedEmpty = node('group', 170, 40, 80, 60)
    nestedEmpty.name = 'Nested Empty'
    const nestedKeeper = node('rectangle', 180, 80, 20, 10)
    nestedKeeper.name = 'Nested Keeper'
    nestedParent.children = [nestedEmpty.id, nestedKeeper.id]
    const hiddenChild = node('rectangle', 0, 0, 10, 10)
    hiddenChild.visible = false
    const visibleParent = node('group', 340, 20, 80, 60)
    visibleParent.name = 'Hidden Child Parent'
    visibleParent.children = [hiddenChild.id]
    doc.nodes = {
      [empty.id]: empty,
      [nestedParent.id]: nestedParent,
      [nestedEmpty.id]: nestedEmpty,
      [nestedKeeper.id]: nestedKeeper,
      [visibleParent.id]: visibleParent,
      [hiddenChild.id]: hiddenChild,
    }
    doc.pages[0].children = [empty.id, nestedParent.id, visibleParent.id]
    const editor = track(doc)
    editor.select([empty.id, nestedParent.id, visibleParent.id])
    const run = await openPlugin(editor, bundle, {
      command: 'remove_empty_groups',
      onPromptInput: () => ({ cancelled: false, value: 'Disagree' }),
    })
    run.close()
    const after = editor.authoredDocument
    expect(after.pages[0].children).toEqual([nestedParent.id, visibleParent.id])
    expect(after.nodes[empty.id]).toBeUndefined()
    expect(after.nodes[nestedParent.id].children).toEqual([nestedKeeper.id])
    expect(after.nodes[nestedEmpty.id]).toBeUndefined()
    expect(after.nodes[nestedKeeper.id]).toEqual(doc.nodes[nestedKeeper.id])
    expect(after.nodes[visibleParent.id].children).toEqual([hiddenChild.id])
  }, 90_000)

  it.each(['folder', 'zip'] as const)('adds CJK/Latin spacing through the original command, fits the text frame, and preserves styles/undo/FD (%s)', async packaging => {
    const bundle = await automateBundle(packaging)
    const doc = blank('Automate CJK spacing')
    doc.schemaVersion = 38
    const text = node('text', 30, 40, 100, 24)
    text.name = 'CJK Text'
    text.text = '中文ABC中文'
    text.fontSize = 20
    text.fills = [paint('#234567')]
    text.textStyle = {
      ...defaultTextStyle(),
      weight: 600,
      lineHeight: 1.5,
      align: 'center',
      wrap: false,
    }
    const otherText = node('text', 30, 120, 180, 40)
    otherText.name = 'Other Text'
    otherText.text = 'Keep ABC 原文'
    otherText.fontSize = 16
    otherText.fills = [paint('#112233')]
    otherText.textStyle = { ...defaultTextStyle(), weight: 500, italic: true, wrap: true }
    otherText.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    const rect = node('rectangle', 240, 40, 30, 20)
    rect.name = 'Rectangle'
    doc.nodes = { [text.id]: text, [otherText.id]: otherText, [rect.id]: rect }
    doc.pages[0].children = [text.id, otherText.id, rect.id]
    const editor = track(doc)
    const before = encodeDocumentBinary(editor.authoredDocument)
    const originalText = structuredClone(editor.authoredDocument.nodes[text.id])
    const telemetry = withTelemetryDeclined()

    let versionAfterFirst = 0
    for (let runIndex = 0; runIndex < 4; runIndex++) {
      const run = await openPlugin(editor, bundle, {
        command: 'add_space_between_cjk_and_western_character',
        ...telemetry.hooks,
      })
      try {
        expect(run.closed).toBe(true)
        expect(run.closeMessage).toBe('')
      } finally {
        run.close()
      }
      if (runIndex === 0) versionAfterFirst = editor.state.version
      else expect(editor.state.version).toBe(versionAfterFirst)
    }
    expect(telemetry.networkCalls).toBe(0)
    expect(telemetry.prompts.length).toBeGreaterThan(0)
    expect(telemetry.prompts.every(request => request.possibleValues?.includes('Disagree'))).toBe(true)

    const after = editor.authoredDocument
    const updated = after.nodes[text.id]
    expect(updated.text).toBe('中文 ABC 中文')
    expect(updated.fontSize).toBe(originalText.fontSize)
    expect(updated.fills).toEqual(originalText.fills)
    expect(updated.textStyle).toEqual(originalText.textStyle)
    expect(updated.textRuns ?? []).toEqual(originalText.textRuns ?? [])
    expect(updated.transform).toEqual(originalText.transform)
    expect(after.nodes[otherText.id]).toEqual(doc.nodes[otherText.id])
    expect(after.nodes[rect.id]).toEqual(doc.nodes[rect.id])

    activateDocumentFonts(after)
    const expectedLayout = kernelTextLayout({ ...originalText, text: '中文 ABC 中文' })
    expect(updated.width).toBeCloseTo(Math.max(0.01, expectedLayout.width), 6)
    expect(updated.height).toBeCloseTo(Math.max(0.01, expectedLayout.height), 6)
    expect(updated.width).toBeGreaterThan(originalText.width)

    const afterBytes = encodeDocumentBinary(after)
    expect(afterBytes).not.toEqual(before)
    const reopened = validateDocument(decodeDocumentBinary(afterBytes) as DesignDocument)
    expect(reopened.nodes[text.id].text).toBe('中文 ABC 中文')
    expect(reopened.nodes[text.id].textStyle).toEqual(originalText.textStyle)
    expect(reopened.nodes[text.id].width).toBeCloseTo(updated.width, 6)
    expect(reopened.nodes[text.id].height).toBeCloseTo(updated.height, 6)

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(afterBytes)
  }, 90_000)

  it('keeps fixed text width while fitting wrapped height, and leaves fixed-size text untouched', async () => {
    const bundle = await automateBundle('folder')
    const doc = blank('Automate text sizing')
    doc.schemaVersion = 38
    const fixedWidth = node('text', 20, 20, 80, 20)
    fixedWidth.text = '中文ABC中文'
    fixedWidth.fontSize = 20
    fixedWidth.textStyle = { ...defaultTextStyle(), wrap: true }
    fixedWidth.sizing = { ...defaultSizing(), width: 'fixed', height: 'hug' }
    const fixedSize = node('text', 20, 140, 80, 20)
    fixedSize.text = '中文ABC中文'
    fixedSize.fontSize = 20
    fixedSize.textStyle = { ...defaultTextStyle(), wrap: true }
    fixedSize.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    doc.nodes = { [fixedWidth.id]: fixedWidth, [fixedSize.id]: fixedSize }
    doc.pages[0].children = [fixedWidth.id, fixedSize.id]
    const editor = track(doc)
    const fixedSizeBefore = structuredClone(editor.authoredDocument.nodes[fixedSize.id])
    const run = await openPlugin(editor, bundle, {
      command: 'add_space_between_cjk_and_western_character',
      onPromptInput: () => ({ cancelled: false, value: 'Disagree' }),
    })
    run.close()
    const after = editor.authoredDocument
    expect(after.nodes[fixedWidth.id].text).toBe('中文 ABC 中文')
    expect(after.nodes[fixedWidth.id].width).toBe(80)
    expect(after.nodes[fixedWidth.id].height).toBeGreaterThan(20)
    expect(after.nodes[fixedSize.id]).toMatchObject({
      text: '中文 ABC 中文',
      width: fixedSizeBefore.width,
      height: fixedSizeBefore.height,
      sizing: fixedSizeBefore.sizing,
      textStyle: fixedSizeBefore.textStyle,
    })
  }, 90_000)
})
