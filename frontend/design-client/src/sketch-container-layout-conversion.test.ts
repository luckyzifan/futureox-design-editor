import { parseDocumentJson } from './document-compact-json'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodePngRgba8 } from '../scripts/check-figma-root-references'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, expect, test } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { export_sketch_json, forma_decode_json, forma_encode_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { readSketchNodeBinding } from './SketchSmartLayoutEditor'
import { defaultLayout, defaultSizing, node, type DesignDocument } from './model'

const source = readFileSync(new URL('../../../testing/fixtures/regression/sketch-explicit-clipped-group.sketch', import.meta.url))
const pagePath = 'pages/1d9ac055-2c28-4335-9d29-92ecb61f427f.json'
const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(ed => ed.dispose()); interfacePreference.reset() })

type SampleKind = 'stack' | 'legacy' | 'group' | 'frame'
type SampleOptions = { clip?: number; vertical?: boolean; padding?: number; fillFirst?: boolean; crossing?: boolean }

function sample(kind: SampleKind, { clip = 2, vertical = false, padding = 8, fillFirst = false, crossing = false }: SampleOptions = {}) {
  const files = unzipSync(source), page = JSON.parse(strFromU8(files[pagePath])), layer = page.layers[0]
  Object.assign(layer, {
    groupBehavior: kind === 'stack' || kind === 'frame' ? 1 : 0,
    clippingBehavior: clip, nameIsFixed: true,
    topPadding: padding, rightPadding: padding, bottomPadding: padding, leftPadding: padding,
    paddingSelection: padding ? 0 : 1,
  })
  Object.assign(layer.frame, { x: 16, y: 24, width: 155, height: 80 })
  Object.assign(layer.layers[0].frame, { x: 8, y: 8, width: 50, height: 30 })
  Object.assign(layer.layers[1].frame, { x: 67, y: 8, width: 32, height: 25 })
  if (crossing) {
    Object.assign(layer.frame, { x: 20, y: 10, width: 100, height: 90 })
    Object.assign(layer.layers[1].frame, { x: 90, y: 10, width: 40, height: 30 })
  }
  if (fillFirst) layer.layers[0].horizontalSizing = 2
  layer.layers[1].horizontalPins = 3
  layer.layers[1].verticalPins = 1
  layer.groupLayout = kind === 'stack' ? {
    _class: 'MSImmutableFlexGroupLayout', flexDirection: vertical ? 1 : 0,
    justifyContent: 0, alignItems: 0, allGuttersGap: 9, crossAxisGutterGap: 9, wrappingEnabled: false,
  } : kind === 'legacy' ? { _class: 'MSImmutableInferredGroupLayout', axis: 0, layoutAnchor: 0, minSize: 118, maxSize: 180 }
    : { _class: 'MSImmutableFreeformGroupLayout' }
  files[pagePath] = strToU8(JSON.stringify(page))
  const doc = parseDocumentJson(import_sketch_json(zipSync(files))).document
  const editor = new Editor(doc), id = doc.pages[0].children[0]
  editor.select([id]); editors.push(editor)
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  return { editor, id }
}

const rect = (doc: DesignDocument, id: string) => {
  const n = doc.nodes[id]
  return [n.transform[4], n.transform[5], n.width, n.height]
}

function saved(doc: DesignDocument) {
  const fd = forma_decode_json(forma_encode_json(JSON.stringify(doc)))
  const bytes = export_sketch_json(fd)
  const archive = JSON.parse(strFromU8(unzipSync(bytes)[pagePath])).layers[0]
  return { archive, document: parseDocumentJson(import_sketch_json(bytes)).document as DesignDocument }
}

test.each(['group', 'graphic'] as const)('native stack → %s bakes arranged coordinates and preserves dormant padding through both formats', async target => {
  for (const [vertical, padding] of [[false, 8], [true, 0]] as const) {
    const { editor, id } = sample('stack', { vertical, padding }), before = editor.authoredDocument
    const children = before.nodes[id].children, positions = children.map(k => rect(before, k))
    expect(positions.map(p => p.slice(0, 2))).toEqual(vertical ? [[0, 34], [0, 0]] : [[49, 8], [8, 8]])
    await dispatchEditorCommand(editor, `sketch-container-${target}`)
    const after = editor.authoredDocument, n = after.nodes[id]
    expect(n.kind).toBe(target === 'group' ? 'group' : 'frame')
    expect(Boolean(n.graphic)).toBe(target === 'graphic')
    expect(n.layout?.mode ?? 'none').toBe('none')
    expect(rect(after, id)).toEqual([16, 24, 155, 80]); expect(n.children).toEqual(children)
    expect(n.children.map(k => rect(after, k))).toEqual(positions)
    const { archive, document } = saved(after)
    expect(archive.groupLayout._class).toBe('MSImmutableFreeformGroupLayout')
    expect([archive.topPadding, archive.rightPadding, archive.bottomPadding, archive.leftPadding]).toEqual(Array(4).fill(padding))
    expect(archive.paddingSelection).toBe(padding ? 0 : 1)
    expect(saved(document).archive.paddingSelection).toBe(archive.paddingSelection)
    expect(saved(document).archive.topPadding).toBe(padding)
    editor.undo(); expect(editor.authoredDocument).toEqual(before)
    editor.redo(); expect(editor.authoredDocument).toEqual(after)
  }
})

test.each(['frame', 'graphic'] as const)('native legacy group → %s preserves its directional archive and rebases the derived child measurements', async target => {
  const { editor, id } = sample('legacy', { padding: 0 }), before = editor.authoredDocument
  await dispatchEditorCommand(editor, `sketch-container-${target}`)
  const after = editor.authoredDocument, n = after.nodes[id]
  expect(n.kind).toBe('frame'); expect(Boolean(n.graphic)).toBe(target === 'graphic')
  expect(rect(after, id)).toEqual([24, 32, 91, 30])
  expect(n.children.map(k => rect(after, k))).toEqual([[0, 0, 50, 30], [59, 0, 32, 25]])
  const { archive, document } = saved(after)
  expect(archive.groupLayout).toMatchObject({ _class: 'MSImmutableInferredGroupLayout', axis: 0, layoutAnchor: 0, minSize: 118, maxSize: 180 })
  const measured = (d: DesignDocument) => JSON.parse(readSketchNodeBinding(d, d.nodes[id], 'sketchSmartLayout')!)
  const live = measured(after), reopened = measured(document)
  expect(live).toMatchObject({ groupSize: 91, leading: 0, trailing: 0 })
  expect(live.baseline.map((c: { main: number }) => c.main)).toEqual(reopened.baseline.map((c: { main: number }) => c.main))
  editor.undo(); expect(editor.authoredDocument).toEqual(before)
  editor.redo(); expect(editor.authoredDocument).toEqual(after)
  if (target === 'graphic') {
    await dispatchEditorCommand(editor, 'sketch-container-frame')
    expect(editor.state.doc.nodes[id].graphic).toBeUndefined()
    expect(saved(editor.authoredDocument).archive.groupLayout).toEqual(archive.groupLayout)
  }
})

test.each([0, 1, 2])('ordinary group clipping code %i is dormant as a group and effective as a frame', async clipping => {
  const { editor, id } = sample('group', { clip: clipping, padding: 0 })
  expect(editor.state.doc.nodes[id]).toMatchObject({ kind: 'group', clip: false })
  await dispatchEditorCommand(editor, 'sketch-container-frame')
  expect(editor.state.doc.nodes[id]).toMatchObject({ kind: 'frame', clip: clipping !== 2 })
  expect(saved(editor.authoredDocument).archive.clippingBehavior).toBe(clipping)
  await dispatchEditorCommand(editor, 'sketch-container-group')
  expect(editor.state.doc.nodes[id]).toMatchObject({ kind: 'group', clip: false })
  const { archive, document } = saved(editor.authoredDocument)
  expect(archive).toMatchObject({ groupBehavior: 0, clippingBehavior: clipping })
  expect(document.nodes[id]).toMatchObject({ kind: 'group', clip: false })
})

test.each([0, 1, 2])('a frame preserves authored clipping code %i through ordinary group and graphic conversions', async clipping => {
  const { editor, id } = sample('frame', { clip: clipping, padding: 0 })
  const before = editor.authoredDocument
  await dispatchEditorCommand(editor, 'sketch-container-group')
  expect(editor.state.doc.nodes[id]).toMatchObject({kind:'group', clip:false})
  const archive = saved(editor.authoredDocument).archive
  expect(archive).toMatchObject({ groupBehavior: 0, clippingBehavior: clipping, nameIsFixed: true })
  editor.undo(); expect(editor.authoredDocument).toEqual(before)
  editor.redo()
  await dispatchEditorCommand(editor, 'sketch-container-graphic')
  expect(editor.state.doc.nodes[id]).toMatchObject({kind:'frame', graphic:true, clip:clipping !== 2})
  expect(saved(editor.authoredDocument).archive.clippingBehavior).toBe(clipping)
})

test('Stack → Group fixes the solved width but retains the native Fill sizing field', async () => {
  const { editor, id } = sample('stack', { fillFirst: true })
  const root = editor.state.doc.nodes[id], child = root.children[0]
  expect(rect(editor.authoredDocument, child)).toEqual([49, 8, 98, 30])
  await dispatchEditorCommand(editor, 'sketch-container-group')
  const after = editor.authoredDocument
  expect(after.nodes[id].kind).toBe('group')
  expect(rect(after, child)).toEqual([49, 8, 98, 30])
  expect(after.nodes[child].sizing?.width).toBe('fill')
  const { archive, document } = saved(after)
  expect(archive.layers[0].horizontalSizing).toBe(2)
  expect(rect(document, child)).toEqual([49, 8, 98, 30])
})

test('a Fit stack suspends native Fit sizing on Group conversion, round-trips Sketch archive fields, and restores Fit when re-stacked', async () => {
  const { editor, id } = sample('stack')
  editor.update([id], n => { n.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' } })
  const before = editor.authoredDocument
  expect(rect(before, id)).toEqual([16, 24, 107, 46])
  await dispatchEditorCommand(editor, 'sketch-container-group')
  const asGroup = editor.authoredDocument
  expect(asGroup.nodes[id]).toMatchObject({
    kind: 'group',
    width: 107,
    height: 46,
    sizing: { width: 'fixed', height: 'fixed' },
  })
  const { archive, document: reopened } = saved(asGroup)
  expect(archive).toMatchObject({ groupBehavior: 0, horizontalSizing: 1, verticalSizing: 1 })
  expect(reopened.nodes[id].kind).toBe('group')
  expect(reopened.nodes[id].sizing).toBeUndefined()
  const reopenedEditor = new Editor(reopened)
  reopenedEditor.select([id])
  reopenedEditor.autoLayout()
  expect(reopenedEditor.authoredDocument.nodes[id]).toMatchObject({
    kind: 'frame',
    sizing: { width: 'hug', height: 'hug' },
  })
  editor.select([id])
  editor.autoLayout()
  expect(editor.authoredDocument.nodes[id]).toMatchObject({
    kind: 'frame',
    sizing: { width: 'hug', height: 'hug' },
  })
  editor.undo()
  editor.undo()
  expect(editor.authoredDocument.nodes[id]).toMatchObject({
    kind: 'frame',
    sizing: { width: 'hug', height: 'hug' },
  })
})

test('edited clipping and padding override stale source codes and leave other stacks active', async () => {
  const { editor, id } = sample('stack', { clip: 0 })
  const unrelated = node('frame', 400, 50, 200, 100)
  unrelated.layout = { ...defaultLayout(), mode: 'vertical', gap: 13 }
  editor.change('Add witness', d => {
    d.nodes[unrelated.id] = unrelated
    d.pages[0].children.push(unrelated.id)
  })
  editor.update([id], n => { n.clip = false; n.layout!.padding = [5, 12, 5, 12] })
  const witness = editor.authoredDocument.nodes[unrelated.id]
  const active = saved(editor.authoredDocument).archive
  expect(active).toMatchObject({ clippingBehavior: 2, paddingSelection: 1, topPadding: 5, rightPadding: 12 })
  editor.select([id])
  await dispatchEditorCommand(editor, 'sketch-container-group')
  expect(editor.state.doc.nodes[unrelated.id]).toEqual(witness)
  const archived = saved(editor.authoredDocument).archive
  expect(archived).toMatchObject({ groupBehavior: 0, clippingBehavior: 2, paddingSelection: 1,
    topPadding: 5, rightPadding: 12, bottomPadding: 5, leftPadding: 12 })
})

// Independent RGBA8 references from Sketch 2025.1.3 (203472), using its Arrange > Container menu,
// saving the converted document, then exporting its page at 1×. Only shape names and IDs vary.
const nativeCases: [string, SampleKind, SampleOptions, 'group' | 'frame' | 'graphic', number, number, string][] = [
  ['horizontal stack to group', 'stack', {}, 'group', 91, 30, '9a3d62e3d0e4f2d79246d8843f9d0bba980c27c15e309963aa413bc3cc76e7eb'],
  ['horizontal stack to graphic', 'stack', {}, 'graphic', 155, 80, '0ebad720497cb573855b01f22e36b70674318346f1355f411cc3c2ac7252e8a2'],
  ['vertical unpadded stack to group', 'stack', { vertical: true, padding: 0 }, 'group', 50, 64, '7c4476670e37d7b63e57b814ab1a509daf48da66131bfbffd982227e806cc712'],
  ['unpadded stack to graphic', 'stack', { padding: 0 }, 'graphic', 155, 80, 'd75a5639adc593004420e4c72a4e5b5e6ed381ddbb5c49912be774e9cda4f8ba'],
  ['Fill child to group', 'stack', { fillFirst: true }, 'group', 139, 30, '0c06a6f8635183c2c206b6b513c7e7f06ff147a3fda252a8677683c8a20d79ec'],
  ['legacy layout to frame', 'legacy', { padding: 0 }, 'frame', 91, 30, '98bf24c47a53135d9485f5af6040b71fc101212fa50a51ad72766239985ac770'],
  ['legacy layout to graphic', 'legacy', { padding: 0 }, 'graphic', 91, 30, '98bf24c47a53135d9485f5af6040b71fc101212fa50a51ad72766239985ac770'],
  ['group with dormant clipping to frame', 'group', { clip: 1, crossing: true, padding: 0 }, 'frame', 122, 32, '5a2e55e1244f72f4197c5f386e1fe44ebb0d769293364d0a618c776604525fff'],
]

test.skipIf(!process.env.SKETCHTOOL).each(nativeCases)('Sketch page pixels for %s', async (_label, kind, options, target, width, height, hash) => {
  const { editor } = sample(kind, options)
  await dispatchEditorCommand(editor, `sketch-container-${target}`)
  const dir = await mkdtemp(join(tmpdir(), 'sketch-container-native-'))
  try {
    const file = join(dir, 'converted.sketch')
    await writeFile(file, export_sketch_json(JSON.stringify(editor.authoredDocument)))
    execFileSync(process.env.SKETCHTOOL!, ['export', 'pages', file, '--scales=1', '--formats=png', `--output=${dir}`], { timeout: 15_000 })
    const pages = (await readdir(dir)).filter(n => n.endsWith('.png'))
    expect(pages).toHaveLength(1)
    const pixels = decodePngRgba8(await readFile(join(dir, pages[0])), { width, height })
    expect(createHash('sha256').update(pixels).digest('hex')).toBe(hash)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
