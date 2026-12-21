import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, validateDocument, type DesignDocument, type DesignNode } from '../../model'
import { openPlugin, parsePluginManifest, pluginBundleFromFiles, pluginBundleFromZip, type PluginBundle, type PluginFile } from './index'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

const manifestJson = {
  name: 'Draw Slice Over Selection 1.6.0 regression',
  id: 'local.test.figma.draw-slice-4513',
  api: '1.0.0',
  main: 'code.js',
  ui: 'ui.html',
  editorType: ['figma'],
  networkAccess: { allowedDomains: ['none'] },
}

function folderFiles(entries: Record<string, Uint8Array>): PluginFile[] {
  return Object.entries(entries).map(([name, bytes]) => ({
    name,
    webkitRelativePath: name,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
  }))
}

async function bundleFor(format: 'zip' | 'folder' | 'direct', main: string, manifestOverride: Record<string, unknown> = {}): Promise<PluginBundle> {
  const manifest = { ...manifestJson, ...manifestOverride }
  if (format === 'direct') {
    return {
      manifest: parsePluginManifest(manifest),
      main,
      ui: '<html></html>',
    }
  }
  const entries = {
    'manifest.json': strToU8(JSON.stringify(manifest)),
    'code.js': strToU8(main),
    'ui.html': strToU8('<html></html>'),
  }
  if (format === 'zip') return pluginBundleFromZip(zipSync(entries))
  return pluginBundleFromFiles(folderFiles(entries))
}

// Representative source mirroring the official Draw Slice Over Selection 1.6.0
// controller and @create-figma-plugin/utilities computeMaximumBounds/computeBoundingBox.
const drawSliceSource = `
const eventHandlers = {}
let eventHandlerId = 0
function on(name, handler) {
  const id = String(eventHandlerId++)
  eventHandlers[id] = { name: name, handler: handler }
  return function () { delete eventHandlers[id] }
}
function once(name, handler) {
  let done = false
  return on(name, function () {
    if (done) return
    done = true
    handler.apply(null, Array.prototype.slice.call(arguments))
  })
}
function invokeEventHandler(name, args) {
  let invoked = false
  for (const id in eventHandlers) {
    if (eventHandlers[id].name === name) {
      eventHandlers[id].handler.apply(null, args)
      invoked = true
    }
  }
  if (!invoked) throw new Error('No event handler with name ' + name)
}
figma.ui.onmessage = function (args) {
  if (!Array.isArray(args)) return
  const name = args[0]
  if (typeof name !== 'string') return
  invokeEventHandler(name, args.slice(1))
}
function computeBoundingBox(node) {
  if ('rotation' in node && node.rotation === 0) {
    const absolutePosition = { x: node.absoluteTransform[0][2], y: node.absoluteTransform[1][2] }
    return { x: absolutePosition.x, y: absolutePosition.y, width: node.width, height: node.height }
  }
  const parentNode = node.parent
  const index = parentNode.children.indexOf(node)
  const group = figma.group([node], parentNode, index)
  const absolutePosition = { x: group.absoluteTransform[0][2], y: group.absoluteTransform[1][2] }
  const width = group.width
  const height = group.height
  parentNode.insertChild(index, node)
  return { x: absolutePosition.x, y: absolutePosition.y, width: width, height: height }
}
function computeMaximumBounds(nodes) {
  let maximumBounds = [
    { x: Number.MAX_VALUE, y: Number.MAX_VALUE },
    { x: -1 * Number.MAX_VALUE, y: -1 * Number.MAX_VALUE },
  ]
  for (const node of nodes) {
    const { x, y, width, height } = computeBoundingBox(node)
    maximumBounds = [
      { x: Math.min(maximumBounds[0].x, x), y: Math.min(maximumBounds[0].y, y) },
      { x: Math.max(maximumBounds[1].x, x + width), y: Math.max(maximumBounds[1].y, y + height) },
    ]
  }
  return maximumBounds
}
function drawSliceOverSelection(padding) {
  const maximumBounds = computeMaximumBounds(figma.currentPage.selection.slice())
  const slice = figma.createSlice()
  const width = maximumBounds[1].x - maximumBounds[0].x + 2 * padding
  const height = maximumBounds[1].y - maximumBounds[0].y + 2 * padding
  slice.x = maximumBounds[0].x - padding
  slice.y = maximumBounds[0].y - padding
  slice.resize(width, height)
  slice.name = '@SliceOverSelection'
  slice.locked = true
  return slice
}
if (figma.currentPage.selection.length === 0) {
  figma.closePlugin('Select one or more layers')
} else {
  once('CLOSE_UI', function () { figma.closePlugin() })
  once('SUBMIT', function (settings) {
    const padding = settings && settings.padding
    if (padding === null) { figma.closePlugin(); return }
    if (typeof padding !== 'number' || !Number.isFinite(padding)) { figma.closePlugin(); return }
    const slice = drawSliceOverSelection(padding)
    figma.currentPage.selection = [slice]
    figma.closePlugin('Drew slice over selection')
  })
  figma.showUI(__html__, { width: 240, height: 112 })
}
`

function rectangle(name: string, x: number, y: number, width: number, height: number, transform?: DesignNode['transform']) {
  const item = node('rectangle', x, y, width, height)
  item.name = name
  if (transform) item.transform = transform
  return item
}

function group(name: string, x: number, y: number, width: number, height: number, children: string[]) {
  const item = node('group', x, y, width, height)
  item.name = name
  item.children = children
  return item
}

function docWith(nodes: DesignNode[], pageChildren: string[]) {
  const doc = blank('Draw Slice #4513')
  for (const item of nodes) doc.nodes[item.id] = item
  doc.pages[0].children = pageChildren
  return doc
}

function binary(doc: DesignDocument) {
  return encodeDocumentBinary(doc)
}

function roundtrip(doc: DesignDocument) {
  return validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc)))
}

function slices(doc: DesignDocument) {
  return Object.values(doc.nodes).filter(item => item.kind === 'slice')
}

function groups(doc: DesignDocument) {
  return Object.values(doc.nodes).filter(item => item.kind === 'group')
}

async function runDrawSlice(editor: Editor, format: 'zip' | 'folder' | 'direct', message: unknown) {
  const run = await openPlugin(editor, await bundleFor(format, drawSliceSource))
  try {
    expect(run.closed).toBe(false)
    expect(run.ui).not.toBeNull()
    await run.deliver(message)
    return { closed: run.closed, closeMessage: run.closeMessage, ui: run.ui }
  } finally {
    run.close()
  }
}

describe('Figma Draw Slice Over Selection empty temporary group cleanup (#4513)', () => {
  it.each(['zip', 'folder'] as const)('creates only the locked slice for single, multi, frame, rotated and negative-padding selections (%s)', async format => {
    // Single rectangle: (30, 20, 40, 18), padding 0.
    {
      const rect = rectangle('Rect', 30, 20, 40, 18)
      const doc = docWith([rect], [rect.id])
      const editor = makeEditor(doc)
      editor.select([rect.id])
      const before = binary(editor.authoredDocument)
      const result = await runDrawSlice(editor, format, ['SUBMIT', { padding: 0 }])
      expect(result).toMatchObject({ closed: true, closeMessage: 'Drew slice over selection' })
      const after = roundtrip(editor.authoredDocument)
      expect(groups(after)).toEqual([])
      expect(Object.keys(after.nodes).sort()).toEqual([rect.id, slices(after)[0].id].sort())
      expect(after.nodes[rect.id]).toMatchObject({ kind: 'rectangle', transform: [1, 0, 0, 1, 30, 20], width: 40, height: 18 })
      const slice = slices(after)[0]
      expect(slice).toMatchObject({ name: '@SliceOverSelection', locked: true, width: 40, height: 18 })
      expect(slice.transform[4]).toBeCloseTo(30, 9)
      expect(slice.transform[5]).toBeCloseTo(20, 9)
      expect(editor.state.selection).toEqual([slice.id])
      const committed = binary(editor.authoredDocument)
      editor.undo()
      expect(binary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
      editor.redo()
      expect(binary(editor.authoredDocument)).toEqual(committed)
    }

    // Multi-select + 7px padding: union bounds (30, 20)-(110, 78) => (23, 13, 94, 72).
    {
      const first = rectangle('First', 30, 20, 40, 18)
      const second = rectangle('Second', 70, 44, 40, 34)
      const doc = docWith([first, second], [first.id, second.id])
      const editor = makeEditor(doc)
      editor.select([first.id, second.id])
      const before = binary(editor.authoredDocument)
      const result = await runDrawSlice(editor, format, ['SUBMIT', { padding: 7 }])
      expect(result).toMatchObject({ closed: true, closeMessage: 'Drew slice over selection' })
      const after = roundtrip(editor.authoredDocument)
      expect(groups(after)).toEqual([])
      expect(Object.values(after.nodes)).toHaveLength(3)
      expect(after.nodes[first.id]).toMatchObject({ transform: [1, 0, 0, 1, 30, 20], width: 40, height: 18 })
      expect(after.nodes[second.id]).toMatchObject({ transform: [1, 0, 0, 1, 70, 44], width: 40, height: 34 })
      const slice = slices(after)[0]
      expect(slice).toMatchObject({ name: '@SliceOverSelection', locked: true, width: 94, height: 72 })
      expect(slice.transform[4]).toBeCloseTo(23, 9)
      expect(slice.transform[5]).toBeCloseTo(13, 9)
      editor.undo()
      expect(binary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
    }

    // Frame child keeps its local transform and parent; slice uses world coordinates.
    {
      const frame = node('frame', 100, 50, 200, 120)
      frame.name = 'Container'
      const rect = rectangle('Child', 30, 20, 40, 18)
      frame.children = [rect.id]
      const doc = docWith([frame, rect], [frame.id])
      const editor = makeEditor(doc)
      editor.select([rect.id])
      const before = binary(editor.authoredDocument)
      const result = await runDrawSlice(editor, format, ['SUBMIT', { padding: 0 }])
      expect(result).toMatchObject({ closed: true, closeMessage: 'Drew slice over selection' })
      const after = roundtrip(editor.authoredDocument)
      expect(groups(after)).toEqual([])
      expect(after.nodes[frame.id].children).toEqual([rect.id])
      expect(after.nodes[rect.id]).toMatchObject({ transform: [1, 0, 0, 1, 30, 20], width: 40, height: 18 })
      const slice = slices(after)[0]
      expect(slice).toMatchObject({ name: '@SliceOverSelection', locked: true, width: 40, height: 18 })
      expect(slice.transform[4]).toBeCloseTo(130, 9)
      expect(slice.transform[5]).toBeCloseTo(70, 9)
      editor.undo()
      expect(binary(editor.authoredDocument)).toEqual(before)
    }

    // Rotated 90 degrees around (30, 20): world bounds x=30, y=-20, width=18, height=40.
    {
      const rotated = rectangle('Rotated', 30, 20, 40, 18, [0, -1, 1, 0, 30, 20])
      const doc = docWith([rotated], [rotated.id])
      const editor = makeEditor(doc)
      editor.select([rotated.id])
      const before = binary(editor.authoredDocument)
      const result = await runDrawSlice(editor, format, ['SUBMIT', { padding: 0 }])
      expect(result).toMatchObject({ closed: true, closeMessage: 'Drew slice over selection' })
      const after = roundtrip(editor.authoredDocument)
      expect(groups(after)).toEqual([])
      expect(after.nodes[rotated.id]).toMatchObject({ transform: [0, -1, 1, 0, 30, 20], width: 40, height: 18 })
      const slice = slices(after)[0]
      expect(slice).toMatchObject({ name: '@SliceOverSelection', locked: true })
      expect(slice.transform[4]).toBeCloseTo(30, 9)
      expect(slice.transform[5]).toBeCloseTo(-20, 9)
      expect(slice.width).toBeCloseTo(18, 9)
      expect(slice.height).toBeCloseTo(40, 9)
      editor.undo()
      expect(binary(editor.authoredDocument)).toEqual(before)
    }

    // Legal negative margin shrinks the slice around the same bounds.
    {
      const rect = rectangle('Rect', 30, 20, 40, 18)
      const doc = docWith([rect], [rect.id])
      const editor = makeEditor(doc)
      editor.select([rect.id])
      const before = binary(editor.authoredDocument)
      const result = await runDrawSlice(editor, format, ['SUBMIT', { padding: -4 }])
      expect(result).toMatchObject({ closed: true, closeMessage: 'Drew slice over selection' })
      const after = roundtrip(editor.authoredDocument)
      expect(groups(after)).toEqual([])
      const slice = slices(after)[0]
      expect(slice).toMatchObject({ name: '@SliceOverSelection', locked: true, width: 32, height: 10 })
      expect(slice.transform[4]).toBeCloseTo(34, 9)
      expect(slice.transform[5]).toBeCloseTo(24, 9)
      editor.undo()
      expect(binary(editor.authoredDocument)).toEqual(before)
    }
  })

  it.each(['zip', 'folder'] as const)('does not write on empty selection or invalid submit (%s, two rounds)', async format => {
    for (let round = 0; round < 2; round += 1) {
      const emptyEditor = makeEditor(blank('Draw Slice empty selection'))
      const emptyBefore = binary(emptyEditor.authoredDocument)
      const emptyVersion = emptyEditor.state.version
      const emptyRun = await openPlugin(emptyEditor, await bundleFor(format, drawSliceSource))
      try {
        expect(emptyRun.closed).toBe(true)
        expect(emptyRun.closeMessage).toBe('Select one or more layers')
      } finally { emptyRun.close() }
      expect(binary(emptyEditor.authoredDocument)).toEqual(emptyBefore)
      expect(emptyEditor.state.version).toBe(emptyVersion)
      expect(emptyEditor.canUndo).toBe(false)

      const rect = rectangle('Rect', 30, 20, 40, 18)
      const editor = makeEditor(docWith([rect], [rect.id]))
      editor.select([rect.id])
      const before = binary(editor.authoredDocument)
      const version = editor.state.version
      const nullRun = await openPlugin(editor, await bundleFor(format, drawSliceSource))
      try {
        expect(nullRun.closed).toBe(false)
        await nullRun.deliver(['SUBMIT', { padding: null }])
        expect(nullRun.closed).toBe(true)
      } finally { nullRun.close() }
      expect(binary(editor.authoredDocument)).toEqual(before)
      expect(editor.state.version).toBe(version)
      expect(editor.canUndo).toBe(false)

      const closeRun = await openPlugin(editor, await bundleFor(format, drawSliceSource))
      try {
        expect(closeRun.closed).toBe(false)
        await closeRun.deliver(['CLOSE_UI'])
        expect(closeRun.closed).toBe(true)
      } finally { closeRun.close() }
      expect(binary(editor.authoredDocument)).toEqual(before)
      expect(editor.state.version).toBe(version)
      expect(editor.canUndo).toBe(false)
    }
  })

  it('keeps pre-existing nested groups non-empty and only removes the temporary group', async () => {
    const rect = rectangle('Nested rect', 30, 20, 40, 18)
    const inner = group('Inner', 0, 0, 100, 100, [rect.id])
    const outer = group('Outer', 0, 0, 120, 120, [inner.id])
    const doc = docWith([outer, inner, rect], [outer.id])
    const editor = makeEditor(doc)
    editor.select([rect.id])
    const before = binary(editor.authoredDocument)
    const result = await runDrawSlice(editor, 'folder', ['SUBMIT', { padding: 0 }])
    expect(result).toMatchObject({ closed: true, closeMessage: 'Drew slice over selection' })
    const after = roundtrip(editor.authoredDocument)
    expect(groups(after).map(item => item.id).sort()).toEqual([outer.id, inner.id].sort())
    expect(after.nodes[outer.id].children).toEqual([inner.id])
    expect(after.nodes[inner.id].children).toEqual([rect.id])
    expect(after.nodes[rect.id]).toMatchObject({ transform: [1, 0, 0, 1, 30, 20], width: 40, height: 18 })
    const slice = slices(after)[0]
    expect(slice).toMatchObject({ name: '@SliceOverSelection', locked: true, width: 40, height: 18 })
    expect(slice.transform[4]).toBeCloseTo(30, 9)
    expect(slice.transform[5]).toBeCloseTo(20, 9)
    editor.undo()
    expect(binary(editor.authoredDocument)).toEqual(before)
  })

  it('recursively deletes emptied nested groups on move and remove while preserving non-empty and non-group containers', async () => {
    // Moving the only child out of nested groups deletes both ancestor groups.
    {
      const rect = rectangle('Deep rect', 30, 20, 40, 18)
      const inner = group('Inner', 0, 0, 100, 100, [rect.id])
      const outer = group('Outer', 0, 0, 120, 120, [inner.id])
      const doc = docWith([outer, inner, rect], [outer.id])
      const editor = makeEditor(doc)
      const before = binary(editor.authoredDocument)
      const run = await openPlugin(editor, await bundleFor('folder', `
        figma.currentPage.appendChild(figma.getNodeById(${JSON.stringify(rect.id)}))
        figma.closePlugin('moved')
      `))
      try {
        expect(run.closed).toBe(true)
        expect(run.closeMessage).toBe('moved')
      } finally { run.close() }
      const after = roundtrip(editor.authoredDocument)
      expect(Object.keys(after.nodes)).toEqual([rect.id])
      expect(after.pages[0].children).toEqual([rect.id])
      expect(after.nodes[rect.id]).toMatchObject({ kind: 'rectangle', transform: [1, 0, 0, 1, 30, 20] })
      expect(groups(after)).toEqual([])
      editor.undo()
      expect(binary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
    }

    // Removing the only child also removes its emptied nested groups.
    {
      const rect = rectangle('Removed rect', 30, 20, 40, 18)
      const inner = group('Inner', 0, 0, 100, 100, [rect.id])
      const outer = group('Outer', 0, 0, 120, 120, [inner.id])
      const doc = docWith([outer, inner, rect], [outer.id])
      const editor = makeEditor(doc)
      const before = binary(editor.authoredDocument)
      const run = await openPlugin(editor, await bundleFor('folder', `
        figma.getNodeById(${JSON.stringify(rect.id)}).remove()
        figma.closePlugin('removed')
      `))
      try {
        expect(run.closed).toBe(true)
        expect(run.closeMessage).toBe('removed')
      } finally { run.close() }
      const after = roundtrip(editor.authoredDocument)
      expect(after.nodes).toEqual({})
      expect(after.pages[0].children).toEqual([])
      expect(groups(after)).toEqual([])
      editor.undo()
      expect(binary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
    }

    // Non-empty groups stay, and empty frames/sections are never auto-deleted.
    {
      const keep = rectangle('Keep', 10, 10, 20, 20)
      const drop = rectangle('Drop', 40, 10, 20, 20)
      const wrapper = group('Wrapper', 0, 0, 100, 100, [drop.id, keep.id])
      const frameChild = rectangle('Frame child', 5, 5, 10, 10)
      const frame = node('frame', 200, 10, 80, 60)
      frame.name = 'Frame'
      frame.children = [frameChild.id]
      const doc = docWith([wrapper, drop, keep, frame, frameChild], [wrapper.id, frame.id])
      const editor = makeEditor(doc)
      const before = binary(editor.authoredDocument)
      const run = await openPlugin(editor, await bundleFor('folder', `
        figma.getNodeById(${JSON.stringify(drop.id)}).remove()
        figma.currentPage.appendChild(figma.getNodeById(${JSON.stringify(frameChild.id)}))
        figma.closePlugin('partial')
      `))
      try {
        expect(run.closed).toBe(true)
        expect(run.closeMessage).toBe('partial')
      } finally { run.close() }
      const after = roundtrip(editor.authoredDocument)
      expect(groups(after).map(item => item.id)).toEqual([wrapper.id])
      expect(after.nodes[wrapper.id].children).toEqual([keep.id])
      expect(after.nodes[drop.id]).toBeUndefined()
      expect(after.nodes[frame.id]).toBeDefined()
      expect(after.nodes[frame.id].children).toEqual([])
      expect(after.pages[0].children).toEqual([wrapper.id, frame.id, frameChild.id])
      editor.undo()
      expect(binary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
    }

    // figma.group moving a group's only child out also auto-deletes the emptied source group.
    {
      const rect = rectangle('Only child', 30, 20, 40, 18)
      const source = group('Source', 0, 0, 100, 100, [rect.id])
      const doc = docWith([source, rect], [source.id])
      const editor = makeEditor(doc)
      const before = binary(editor.authoredDocument)
      const run = await openPlugin(editor, await bundleFor('folder', `
        const moved = figma.group([figma.getNodeById(${JSON.stringify(rect.id)})], figma.currentPage)
        figma.closePlugin(moved.id)
      `))
      let groupId = ''
      try {
        expect(run.closed).toBe(true)
        groupId = run.closeMessage ?? ''
      } finally { run.close() }
      const after = roundtrip(editor.authoredDocument)
      expect(after.nodes[source.id]).toBeUndefined()
      expect(after.nodes[groupId]).toMatchObject({ kind: 'group' })
      expect(after.nodes[groupId].children).toEqual([rect.id])
      expect(after.pages[0].children).toEqual([groupId])
      editor.undo()
      expect(binary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
    }

    // A non-empty target ancestor group receives the new wrapper and must stay.
    {
      const rect = rectangle('Ancestor target child', 30, 20, 40, 18)
      const source = group('Source', 0, 0, 100, 100, [rect.id])
      const ancestor = group('Ancestor target', 0, 0, 160, 160, [source.id])
      const doc = docWith([ancestor, source, rect], [ancestor.id])
      const editor = makeEditor(doc)
      const before = binary(editor.authoredDocument)
      const run = await openPlugin(editor, await bundleFor('folder', `
        const target = figma.getNodeById(${JSON.stringify(ancestor.id)})
        const moved = figma.group([figma.getNodeById(${JSON.stringify(rect.id)})], target)
        figma.closePlugin(moved.id)
      `))
      let groupId = ''
      try {
        expect(run.closed).toBe(true)
        groupId = run.closeMessage ?? ''
      } finally { run.close() }
      const after = roundtrip(editor.authoredDocument)
      expect(after.nodes[source.id]).toBeUndefined()
      expect(after.nodes[ancestor.id]).toMatchObject({ kind: 'group', children: [groupId] })
      expect(after.nodes[groupId]).toMatchObject({ kind: 'group', children: [rect.id] })
      expect(after.pages[0].children).toEqual([ancestor.id])
      editor.undo()
      expect(binary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
    }
  })

  it('fails closed without writes for locked groups and read-only modes', async () => {
    // Moving the last child out of a locked group is rejected atomically.
    {
      const rect = rectangle('Locked child', 30, 20, 40, 18)
      const locked = group('Locked group', 0, 0, 100, 100, [rect.id])
      locked.locked = true
      const doc = docWith([locked, rect], [locked.id])
      const editor = makeEditor(doc)
      const before = binary(editor.authoredDocument)
      const version = editor.state.version
      await expect(openPlugin(editor, await bundleFor('folder', `
        figma.currentPage.appendChild(figma.getNodeById(${JSON.stringify(rect.id)}))
        figma.closePlugin('must not commit')
      `))).rejects.toMatchObject({ code: 'locked_node' })
      expect(binary(editor.authoredDocument)).toEqual(before)
      expect(editor.state.version).toBe(version)
      expect(editor.canUndo).toBe(false)
    }

    // Removing a locked group's last child also fails closed.
    {
      const rect = rectangle('Locked remove', 30, 20, 40, 18)
      const locked = group('Locked remove group', 0, 0, 100, 100, [rect.id])
      locked.locked = true
      const doc = docWith([locked, rect], [locked.id])
      const editor = makeEditor(doc)
      const before = binary(editor.authoredDocument)
      await expect(openPlugin(editor, await bundleFor('folder', `
        figma.getNodeById(${JSON.stringify(rect.id)}).remove()
        figma.closePlugin('must not commit')
      `))).rejects.toMatchObject({ code: 'locked_node' })
      expect(binary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
    }

    // Dev inspect mode cannot create the temporary group or slice.
    {
      const rect = rectangle('Inspect rect', 30, 20, 40, 18)
      const doc = docWith([rect], [rect.id])
      const editor = makeEditor(doc)
      editor.select([rect.id])
      const before = binary(editor.authoredDocument)
      const version = editor.state.version
      const run = await openPlugin(editor, await bundleFor('folder', drawSliceSource, { editorType: ['dev'], capabilities: ['inspect'] }), { mode: 'inspect' })
      try {
        let failure: unknown
        try { run.deliver(['SUBMIT', { padding: 0 }]) } catch (error) { failure = error }
        expect(failure).toMatchObject({ code: 'permission_denied' })
      } finally { run.close() }
      expect(binary(editor.authoredDocument)).toEqual(before)
      expect(editor.state.version).toBe(version)
      expect(editor.canUndo).toBe(false)
    }
  })
})
