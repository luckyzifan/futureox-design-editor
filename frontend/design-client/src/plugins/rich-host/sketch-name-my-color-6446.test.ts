import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, stroke, validateDocument, type DesignDocument } from '../../model'
import { openPlugin, pluginBundleFromZip, type PluginFile } from './index'

const fixtureRoot = fileURLToPath(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/sketch/name-my-color/', import.meta.url))
const bundleRoot = join(fixtureRoot, 'NameMyColor.sketchplugin')
const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function fixtureFiles(directory: string, base: string, out: string[] = []) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) fixtureFiles(path, base, out)
    else if (statSync(path).isFile()) out.push(relative(base, path).replaceAll('\\', '/'))
  }
  return out.sort()
}

function originalPackageFiles(): PluginFile[] {
  return fixtureFiles(bundleRoot, bundleRoot).map(name => {
    const path = join(bundleRoot, name)
    return {
      name,
      webkitRelativePath: name,
      size: statSync(path).size,
      text: async () => readFileSync(path, 'utf8'),
      arrayBuffer: async () => {
        const bytes = readFileSync(path)
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      },
    }
  })
}

function originalPackageZip(): Uint8Array {
  const prefix = 'NameMyColor.sketchplugin/Contents/Sketch/'
  const entries = Object.fromEntries(fixtureFiles(bundleRoot, bundleRoot)
    .filter(name => name.startsWith('Contents/Sketch/'))
    .map(name => [prefix + name.slice('Contents/Sketch/'.length), new Uint8Array(readFileSync(join(bundleRoot, name)))]))
  return zipSync(entries)
}

async function originalBundle(format: 'folder' | 'zip') {
  if (format === 'zip') return pluginBundleFromZip(originalPackageZip())
  const { pluginBundleFromFiles } = await import('./load-folder')
  return pluginBundleFromFiles(originalPackageFiles())
}

/** Mirrors 117's Group 51 waveform block: a 10×10 border-only vector. */
function issueDocument(options: { fill?: string; stroke?: boolean; gradientFill?: boolean } = {}): { doc: DesignDocument; frameId: string; groupId: string; vectorId: string } {
  const doc = blank('117')
  const frame = node('frame', 0, 0, 1000, 800)
  frame.name = '117'
  const group = node('group', 100, 100, 100, 100)
  group.name = '组合 51'
  const vector = node('vector', 0, 0, 10, 10)
  vector.name = '矢量 5'
  if (options.gradientFill) {
    vector.fills = [{ ...paint('#2B74FF', 'linear'), stops: [{ offset: 0, color: '#2B74FF' }, { offset: 1, color: '#FF0000' }] }]
  } else {
    vector.fills = options.fill ? [paint(options.fill)] : []
  }
  vector.strokes = options.stroke === false ? [] : [stroke('#2B74FF', 2)]
  group.children = [vector.id]
  frame.children = [group.id]
  doc.nodes[frame.id] = frame
  doc.nodes[group.id] = group
  doc.nodes[vector.id] = vector
  doc.pages[0].children = [frame.id]
  return { doc, frameId: frame.id, groupId: group.id, vectorId: vector.id }
}

describe('Name My Color original 1.0 package (#6446)', () => {
  it.each(['folder', 'zip'] as const)('renames a selected border-only vector for Name your border! with labels, status, FD round-trip and undo/redo (%s)', async format => {
    const bundle = await originalBundle(format)
    const { doc, groupId, vectorId } = issueDocument()
    const editor = makeEditor(doc)
    editor.select([vectorId])
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const notices: string[] = []

    const run = await openPlugin(editor, bundle, { command: 'name-border', onNotify: message => notices.push(message) })
    run.close()

    expect(notices).toEqual(['Dodger Blue Color Named 🎨'])
    const authored = editor.authoredDocument
    expect(authored.nodes[vectorId].name).toBe('矢量 5Dodger Blue')
    expect(authored.nodes[vectorId].fills).toEqual([])
    expect(authored.nodes[vectorId].strokes).toHaveLength(1)
    expect(authored.nodes[vectorId].strokes[0]).toMatchObject({ width: 2, paint: { color: '#2B74FF' } })
    const labels = Object.values(authored.nodes).filter(item => item.kind === 'text')
    expect(labels.map(item => ({ name: item.name, text: item.text })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: '#2b74ff', text: '#2b74ff' },
      { name: 'Dodger Blue', text: 'Dodger Blue' },
    ])
    expect(authored.nodes[groupId].children).toContain(vectorId)
    for (const label of labels) expect(authored.nodes[groupId].children).toContain(label.id)

    const committedFd = encodeDocumentBinary(editor.authoredDocument)
    const reopened = validateDocument(decodeDocumentBinary(committedFd))
    expect(reopened.nodes[vectorId].name).toBe('矢量 5Dodger Blue')
    expect(Object.values(reopened.nodes).filter(item => item.kind === 'text').map(item => item.name).sort()).toEqual(['#2b74ff', 'Dodger Blue'])
    expect(reopened.nodes[groupId].children).toContain(vectorId)

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(committedFd)
  })

  it.each(['folder', 'zip'] as const)('renames a filled layer for Name your fill! with labels, status, FD round-trip and undo/redo (%s)', async format => {
    const bundle = await originalBundle(format)
    const { doc, groupId, vectorId } = issueDocument({ fill: '#2B74FF', stroke: false })
    const editor = makeEditor(doc)
    editor.select([vectorId])
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const notices: string[] = []

    const run = await openPlugin(editor, bundle, { command: 'name-fill', onNotify: message => notices.push(message) })
    run.close()

    expect(notices).toEqual(['Color Named 🎨'])
    const authored = editor.authoredDocument
    expect(authored.nodes[vectorId].name).toBe('矢量 5Dodger Blue')
    const labels = Object.values(authored.nodes).filter(item => item.kind === 'text')
    expect(labels.map(item => ({ name: item.name, text: item.text })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: '#2b74ff', text: '#2b74ff' },
      { name: 'Dodger Blue', text: 'Dodger Blue' },
    ])
    for (const label of labels) expect(authored.nodes[groupId].children).toContain(label.id)

    const committedFd = encodeDocumentBinary(editor.authoredDocument)
    const reopened = validateDocument(decodeDocumentBinary(committedFd))
    expect(reopened.nodes[vectorId].name).toBe('矢量 5Dodger Blue')
    expect(Object.values(reopened.nodes).filter(item => item.kind === 'text')).toHaveLength(2)

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(committedFd)
  })

  it('fails closed without mutation or undo history when Name your fill! has no fill color', async () => {
    const bundle = await originalBundle('folder')
    const { doc, vectorId } = issueDocument()
    const editor = makeEditor(doc)
    editor.select([vectorId])
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)

    await expect(openPlugin(editor, bundle, { command: 'name-fill' })).rejects.toMatchObject({
      code: 'plugin_error',
      message: 'cannot read property \'color\' of undefined',
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
    expect(editor.authoredDocument.nodes[vectorId].name).toBe('矢量 5')
  })

  it('fails closed without mutation or undo history when Name your border! has no border color', async () => {
    const bundle = await originalBundle('folder')
    const { doc, vectorId } = issueDocument({ fill: '#2B74FF', stroke: false })
    const editor = makeEditor(doc)
    editor.select([vectorId])
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)

    await expect(openPlugin(editor, bundle, { command: 'name-border' })).rejects.toMatchObject({
      code: 'plugin_error',
      message: 'cannot read property \'color\' of undefined',
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
    expect(editor.authoredDocument.nodes[vectorId].name).toBe('矢量 5')
  })

  it('fails closed without mutation when the selected layer has only an unsupported gradient color', async () => {
    const bundle = await originalBundle('folder')
    const { doc, vectorId } = issueDocument({ gradientFill: true, stroke: false })
    const editor = makeEditor(doc)
    editor.select([vectorId])
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)

    await expect(openPlugin(editor, bundle, { command: 'name-fill' })).rejects.toMatchObject({ code: 'plugin_error' })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
    expect(editor.authoredDocument.nodes[vectorId].name).toBe('矢量 5')
  })

  it('reports the original package empty-selection message without writing the document', async () => {
    const bundle = await originalBundle('folder')
    const { doc } = issueDocument()
    const editor = makeEditor(doc)
    const beforeFd = encodeDocumentBinary(editor.authoredDocument)
    const notices: string[] = []

    const run = await openPlugin(editor, bundle, { command: 'name-border', onNotify: message => notices.push(message) })
    run.close()

    expect(notices).toEqual(['No layers are selected.'])
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeFd)
    expect(editor.canUndo).toBe(false)
  })
})
