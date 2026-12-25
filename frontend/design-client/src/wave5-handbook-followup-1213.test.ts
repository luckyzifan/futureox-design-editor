import { expect, test } from 'vitest'
import { blank, node, paint, type Bounds } from './model'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { emptySystem } from './design-system'
import { roundSelectionToPixels } from './sketch-pixel-alignment'
import { selectionParentBounds } from './canvas-view'
import { localMeasurementSpace } from './canvas-measurement-space'
import { measureBounds } from './canvas-measurements'
import { nearestGeometrySnap } from './snap-to-geometry'
import { allParents } from './geometry'
import { commandSearchEntries, filterCommandSearch, quickInsertEntries } from './command-search'
import { resolveShortcut } from './shortcut-profiles'
import { flipImageTransform, rotateImageTransform } from './image-crop'
import { sampledPaintChannel, rememberPaintChannel } from './eyedropper-target'
import { pageDivider } from './fig-document'
import { jumpPage } from './canvas-navigation'
import { quadTransformPatch } from './quad-transform'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { insertInstance } from './components'

const rect = (x: number, y: number, width: number, height: number): Bounds => ({ x, y, width, height })

test('#2721 Round to Pixel snaps vector vertices and control handles in layer space', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('vectors')
  const shape = node('vector', 10.4, 10.4, 50.4, 40.6)
  shape.network = {
    vertices: [
      { id: 'a', x: 0.4, y: 0.7 },
      { id: 'b', x: 50.4, y: 0.7 },
      { id: 'c', x: 50.4, y: 40.6 },
    ],
    edges: [
      { id: 'ab', from: 'a', to: 'b', c1: { x: 10.4, y: 0.7 }, c2: { x: 40.6, y: 0.7 } },
      { id: 'bc', from: 'b', to: 'c' },
      { id: 'ca', from: 'c', to: 'a' },
    ],
    fillRule: 'evenodd',
  }
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  editor.select([shape.id])
  editor.set({ tool: 'vector' })
  const before = editor.state.doc
  roundSelectionToPixels(editor)
  const rounded = editor.state.doc
  const next = rounded.nodes[shape.id]
  expect(next.network!.vertices.map(vertex => [vertex.x, vertex.y])).toEqual([[0, 1], [50, 1], [50, 41]])
  expect(next.network!.edges[0].c1).toEqual({ x: 10, y: 1 })
  expect(next.network!.edges[0].c2).toEqual({ x: 41, y: 1 })
  expect(next.transform).toEqual([1, 0, 0, 1, 10, 10])
  const tight = selectionParentBounds(rounded, shape.id, next.transform)
  expect(tight.x).toBeCloseTo(10, 8)
  expect(tight.y).toBeCloseTo(11, 8)
  roundSelectionToPixels(editor)
  expect(editor.state.doc).toBe(rounded)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  editor.redo()
  expect(editor.state.doc).toEqual(rounded)
  editor.dispose()
})

test('#4490 Round to Pixel snaps a subpixel transform on integer vector points', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('integer vectors')
  const shape = node('vector', 0, 0, 50, 40)
  shape.transform = [1, 0, 0, 1, 10.4, 20.6]
  shape.network = {
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 50, y: 0 }, { id: 'c', x: 50, y: 40 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }, { id: 'ca', from: 'c', to: 'a' }],
    fillRule: 'nonzero',
  }
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  editor.select([shape.id])
  editor.set({ tool: 'vector' })
  roundSelectionToPixels(editor)
  const next = editor.state.doc.nodes[shape.id]
  expect(next.transform).toEqual([1, 0, 0, 1, 10, 21])
  expect(next.network?.vertices.map(vertex => [vertex.x, vertex.y])).toEqual([[0, 0], [50, 0], [50, 40]])
  editor.dispose()
})

test('#4490 Round to Pixel translates a rotated group in parent axes', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('rotated group')
  const group = node('group', 0, 0, 100, 50)
  group.transform = [0, 1, -1, 0, 100.4, 50.6]
  const child = node('rectangle', 0, 0, 100, 50)
  group.children = [child.id]
  doc.nodes[group.id] = group
  doc.nodes[child.id] = child
  doc.pages[0].children = [group.id]
  const editor = new Editor(doc)
  editor.select([group.id])
  roundSelectionToPixels(editor)
  const next = editor.state.doc.nodes[group.id]
  expect(next.transform.map(value => Math.abs(value) < 1e-12 ? 0 : value)).toEqual([0, 1, -1, 0, 100, 51])
  expect(next.children).toEqual([child.id])
  expect(editor.state.doc.nodes[child.id].width).toBe(100)
  editor.dispose()
})

test('#2723 a rotated frame measures its child in frame-local axes', () => {
  const doc = blank('redlines')
  const angle = Math.PI / 4
  const frame = node('frame', 0, 0, 200, 100)
  frame.transform = [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0]
  const child = node('rectangle', 20, 20, 40, 20)
  frame.children = [child.id]
  doc.nodes[frame.id] = frame
  doc.nodes[child.id] = child
  doc.pages[0].children = [frame.id]
  const space = localMeasurementSpace(doc, allParents(doc), child.id, frame.id)!
  expect(space.selection.x).toBeCloseTo(20, 9)
  expect(space.selection.y).toBeCloseTo(20, 9)
  expect(space.target).toEqual({ x: 0, y: 0, width: 200, height: 100 })
  expect(measureBounds(space.selection, space.target).map(line => Math.round(line.distance * 1000) / 1000))
    .toEqual([20, 140, 20, 60])
  // 45° world AABBs inflate the same left margin from 20 to ~56.57.
  const measured = measureBounds(rect(0, 0, 200, 100), rect(56.57, 28.28, 113.14, 56.57))
  expect(measured.some(line => line.distance > 50)).toBe(true)
})

test('#5186 a rotated frame measures a multi-selection in frame-local axes', () => {
  const doc = blank('rotated multi')
  const angle = Math.PI / 4
  const frame = node('frame', 0, 0, 400, 300)
  frame.transform = [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 100, 100]
  const first = node('rectangle', 40, 40, 40, 40)
  const second = node('rectangle', 80, 80, 40, 40)
  frame.children = [first.id, second.id]
  for (const item of [frame, first, second]) doc.nodes[item.id] = item
  doc.pages[0].children = [frame.id]
  const space = localMeasurementSpace(doc, allParents(doc), [first.id, second.id], frame.id)!
  expect(space.selection).toEqual({ x: 40, y: 40, width: 80, height: 80 })
  expect(space.target).toEqual({ x: 0, y: 0, width: 400, height: 300 })
  expect(measureBounds(space.selection, space.target).map(line => Math.round(line.distance * 1000) / 1000))
    .toEqual([40, 280, 40, 180])
  expect(localMeasurementSpace(doc, allParents(doc), first.id, frame.id)?.selection)
    .toEqual({ x: 40, y: 40, width: 40, height: 40 })
})

test('#2724 Snap to Geometry finds authored vertices and corners within the radius', () => {
  const doc = blank('snap')
  const frame = node('frame', 100, 0, 100, 100)
  const shape = node('rectangle', 10, 10, 20, 20)
  frame.children = [shape.id]
  doc.nodes[frame.id] = frame
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [frame.id]
  const parents = allParents(doc)
  const snap = nearestGeometrySnap({ doc, pageId: doc.pages[0].id, parents, excludeId: 'other', point: { x: 131, y: 11 }, radius: 3 })
  expect(snap?.point).toEqual({ x: 130, y: 10 })
  expect(nearestGeometrySnap({ doc, pageId: doc.pages[0].id, parents, excludeId: 'other', point: { x: 0, y: 0 }, radius: 3 })).toBeNull()
})

test('#2725 Command Bar and quick insert find shared styles, variables and Sketch templates', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('search')
  doc.schemaVersion = 32
  doc.designSystem = emptySystem()
  doc.designSystem.styles.primary = { name: 'PrimaryButton', kind: 'paint', value: [paint('#ff0000')] }
  doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  doc.designSystem.variables.accent = {
    name: 'Brand/accent', kind: 'color', collection: 'theme', values: { Light: '#ff0000' },
  }
  const template = node('frame', 0, 0, 100, 100)
  template.sketchTemplate = true
  doc.nodes[template.id] = template
  doc.pages[0].children = [template.id]
  const editor = new Editor(doc)
  const context = { profile: 'sketch-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'sketch' as const, profileExplicit: true }
  const commands = commandSearchEntries(editor, context, 'en')
  for (const query of ['PrimaryButton', 'Brand/accent', template.name]) {
    expect(filterCommandSearch(commands, query).length, query).toBeGreaterThan(0)
  }
  expect(filterCommandSearch(quickInsertEntries(editor, 'en'), 'PrimaryButton')[0]?.action.kind).toBe('apply-style')
  expect(filterCommandSearch(quickInsertEntries(editor, 'en'), 'Brand/accent')[0]?.action.kind).toBe('bind-variable')
  editor.dispose()
})

test('#3175 ⇧⌘D duplicates behind and ⌃⇧D refreshes Sketch data per Mac handbook', () => {
  const event = { key: 'D', code: 'KeyD', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true,
    repeat: false, isComposing: false, defaultPrevented: false }
  expect(resolveShortcut(event, { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' })?.command)
    .toBe('duplicate-behind')
  expect(resolveShortcut({ ...event, metaKey: false, ctrlKey: true }, { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' })?.command)
    .toBe('sketch-refresh-data')
  expect(resolveShortcut({ ...event, key: 't', code: 'KeyT', shiftKey: false, ctrlKey: true }, { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' })?.command)
    .toBe('sketch-transform')
})

test('#2726 crop rotation and flips stay representable in the image transform', () => {
  const cw = rotateImageTransform([1, 0, 0, 1, 0, 0], 100, 100, true)
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => ({ x: cw[0] * u + cw[2] * v + cw[4], y: cw[1] * u + cw[3] * v + cw[5] }))
  expect(corners[0]).toEqual({ x: 1, y: 0 })
  expect(corners[1]).toEqual({ x: 1, y: 1 })
  const flip = flipImageTransform([1, 0, 0, 1, 0, 0], 100, 50, 'horizontal')
  expect(flip).toEqual([-1, 0, 0, 1, 1, 0])
  const tall = rotateImageTransform([1, 0, 0, 1, 0, 0], 200, 100, true)
  const box = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => ({ x: tall[0] * u + tall[2] * v + tall[4], y: tall[1] * u + tall[3] * v + tall[5] }))
  // Uniform cover scale preserves the 2:1 image aspect (200x400 placed
  // image) and centers the overflow vertically instead of stretching it.
  expect(Math.min(...box.map(point => point.x))).toBeCloseTo(0, 9)
  expect(Math.max(...box.map(point => point.x))).toBeCloseTo(1, 9)
  expect(Math.min(...box.map(point => point.y))).toBeCloseTo(-1.5, 9)
  expect(Math.max(...box.map(point => point.y))).toBeCloseTo(2.5, 9)
})

test('#2727 Shift-click samples the stroke channel even when the paint row remembered fill', () => {
  const doc = blank('sample')
  const editor = new Editor(doc)
  rememberPaintChannel(editor, 'fill')
  expect(sampledPaintChannel(editor, false)).toBe('fill')
  expect(sampledPaintChannel(editor, true)).toBe('stroke')
  editor.dispose()
})

test('#2730 divider pages are separators and page navigation skips them', () => {
  const doc = blank('pages')
  doc.pages.push(
    { id: 'divider', name: '---', children: [], background: '#ffffff' },
    { id: 'second', name: 'Second', children: [], background: '#ffffff' },
  )
  expect(pageDivider(doc.pages[1])).toBe(true)
  const editor = new Editor(doc)
  editor.switchPage(doc.pages[0].id)
  expect(jumpPage(editor, 1)).toBe(true)
  expect(editor.state.page).toBe('second')
  editor.dispose()
})

test('#2721 four-corner Transform is exact for affine quads and flat straight polygons', () => {
  const parallelogram = quadTransformPatch(node('rectangle', 0, 0, 100, 50), [
    { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 },
  ])
  expect(parallelogram.transform).toEqual([2, 0, 0, 2, 0, 0])

  const shape = node('rectangle', 0, 0, 100, 100)
  shape.fills = [paint('#ff0000')]
  const perspective = quadTransformPatch(shape, [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 80, y: 100 }, { x: 20, y: 100 }])
  expect(perspective.kind).toBe('vector')
  expect(perspective.network!.edges).toHaveLength(4)
  const ys = perspective.network!.vertices.map(vertex => Math.round(vertex.y)).sort((a, b) => a - b)
  expect(ys).toEqual([0, 0, 100, 100])
  const bottom = perspective.network!.vertices.filter(vertex => Math.abs(vertex.y - 100) < 1e-6)
    .map(vertex => Math.round(vertex.x)).sort((a, b) => a - b)
  expect(bottom).toEqual([20, 80])

  const frame = node('frame', 0, 0, 100, 100)
  frame.children = [node('rectangle', 0, 0, 10, 10).id]
  expect(() => quadTransformPatch(frame, [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 80, y: 100 }, { x: 20, y: 100 }]))
    .toThrow(/四角透视/)
})

test('#2731 direct editors honour Sketch canOverride: false', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('overrides')
  const master = node('frame', 0, 0, 100, 100)
  master.component = { variants: {}, properties: {} }
  const label = node('text', 10, 10, 80, 20)
  label.text = 'Locked'
  master.children = [label.id]
  for (const item of [master, label]) doc.nodes[item.id] = item
  doc.pages[0].children = [master.id]
  const instance = insertInstance(doc, master.id, doc.pages[0].id, { x: 160, y: 0 })
  setSketchNodeBinding(doc, master, 'sketchLayerFlags', JSON.stringify({ allowsOverrides: false }))
  const editor = new Editor(doc)
  const clone = Object.values(editor.state.doc.nodes)
    .find(target => target.instanceOrigin?.owner === instance && target.instanceOrigin.source === label.id)!
  expect(clone).toBeTruthy()
  editor.updateProperties([clone.id], target => { target.text = 'BYPASSED DIRECT EDIT' })
  expect(editor.lastChangeOutcome).toBe('rejected')
  expect(editor.state.doc.nodes[clone.id].text).toBe('Locked')
  expect(() => editor.updateProperties([clone.id], target => { target.transform[4] += 1 })).not.toThrow()
  editor.dispose()
})
