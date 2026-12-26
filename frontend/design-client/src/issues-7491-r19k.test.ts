// @vitest-environment jsdom
// Focused regression tests for #7491 against real Editor + Rust WASM kernel.
// No GPU or packaged Electron acceptance is claimed here.
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { createClip, recordPropertyKeyframe, type Easing } from './animation'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { addAdjacentFigmaFrame, hoveredAdjacentFrame } from './figma-adjacent-frame'
import { insertFigmaTemplate, saveCustomTemplate } from './figma-templates'
import { allParents, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { validateKernelDocument } from './kernel/module'
import { blank, node, paint, uid, validateDocument, type DesignDocument, type DesignNode } from './model'
import { defaultRepeat } from './repeat-transforms'
import { readSliceIncludedLayerIds, setSliceLayerMode } from './slice-export-layers'

const editors: Editor[] = []
const linear: Easing = { kind: 'linear' }

function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  editor.set({ tool: 'frame' })
  return editor
}

function assertValidRust(doc: DesignDocument) {
  validateDocument(doc)
  expect(() => validateKernelDocument(JSON.stringify(doc))).not.toThrow()
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
})

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  localStorage.clear()
  interfacePreference.reset()
})

describe('Issue #7491 — Protected pages, dividers, and readOnly guards', () => {
  test('blocks hoveredAdjacentFrame, addAdjacentFigmaFrame, and insertFigmaTemplate on external read-only library pages', () => {
    const doc = blank('Library guard')
    doc.schemaVersion = 6
    const libPageId = uid()
    const libFrame = node('frame', 0, 0, 120, 120)
    libFrame.name = 'Library Component'
    doc.nodes[libFrame.id] = libFrame
    doc.pages.push({ id: libPageId, name: 'External Kit', background: '#ffffff', children: [libFrame.id] })
    const system = (doc.designSystem = emptySystem())
    system.libraries['ext-lib'] = {
      name: 'External Kit',
      version: 1,
      digest: 'a'.repeat(40),
      pageId: libPageId,
      componentIds: [libFrame.id],
      nodeMap: { [libFrame.id]: libFrame.id },
    }
    assertValidRust(doc)

    const editor = trackEditor(doc)
    editor.set({ page: libPageId })
    const before = editor.authoredDocument
    const parents = allParents(editor.state.doc)

    expect(hoveredAdjacentFrame(editor.state.doc, libPageId, libFrame.id, parents)).toBeNull()
    expect(addAdjacentFigmaFrame(editor, libFrame.id, 1, false)).toBe(false)
    expect(addAdjacentFigmaFrame(editor, libFrame.id, -1, true)).toBe(false)
    expect(insertFigmaTemplate(editor, 'figma-ui-kit-components', { locale: 'zh-CN', position: { x: 0, y: 0 } })).toBe(false)
    expect(editor.authoredDocument).toBe(before)
    expect(editor.state.doc.pages.find(p => p.id === libPageId)?.children).toEqual([libFrame.id])
    expect(editor.canUndo).toBe(false)
  })

  test('blocks hoveredAdjacentFrame, addAdjacentFigmaFrame, and insertFigmaTemplate on Figma internal pages and Sketch auxiliary pages', () => {
    const doc = blank('Hidden pages guard')
    doc.schemaVersion = 6
    const internalPageId = uid()
    const auxPageId = uid()
    const internalFrame = node('frame', 0, 0, 100, 100)
    const auxFrame = node('frame', 0, 0, 100, 100)
    doc.nodes[internalFrame.id] = internalFrame
    doc.nodes[auxFrame.id] = auxFrame
    doc.pages.push(
      { id: internalPageId, name: 'Internal', background: '#ffffff', children: [internalFrame.id] },
      { id: auxPageId, name: 'Sketch Symbols', background: '#ffffff', children: [auxFrame.id] },
    )
    const system = (doc.designSystem = emptySystem())
    system.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [internalPageId] },
      sketchAuxiliaryPages: { [auxPageId]: 'symbols' },
    }
    assertValidRust(doc)

    const editor = trackEditor(doc)
    for (const [pageId, frameId] of [[internalPageId, internalFrame.id], [auxPageId, auxFrame.id]] as const) {
      editor.set({ page: pageId })
      const before = editor.authoredDocument
      expect(hoveredAdjacentFrame(editor.state.doc, pageId, frameId, allParents(editor.state.doc))).toBeNull()
      expect(addAdjacentFigmaFrame(editor, frameId, 1, false)).toBe(false)
      expect(insertFigmaTemplate(editor, 'figma-wireframe-mobile', { locale: 'en' })).toBe(false)
      expect(editor.authoredDocument).toBe(before)
      expect(editor.canUndo).toBe(false)
    }
  })

  test('blocks page dividers (---) and editor.readOnly cleanly', () => {
    const doc = blank('Divider and readOnly guard')
    const dividerPageId = uid()
    const normalFrame = node('frame', 20, 20, 100, 100)
    doc.nodes[normalFrame.id] = normalFrame
    doc.pages[0].children = [normalFrame.id]
    doc.pages.push({ id: dividerPageId, name: '---', background: '#ffffff', children: [] })
    assertValidRust(doc)

    const editor = trackEditor(doc)

    // Divider page rejects insertFigmaTemplate and hoveredAdjacentFrame
    editor.set({ page: dividerPageId })
    const beforeDivider = editor.authoredDocument
    expect(hoveredAdjacentFrame(editor.state.doc, dividerPageId, normalFrame.id, allParents(editor.state.doc))).toBeNull()
    expect(insertFigmaTemplate(editor, 'figma-ui-kit-forms', { locale: 'en' })).toBe(false)
    expect(editor.authoredDocument).toBe(beforeDivider)
    expect(editor.state.doc.pages.find(p => p.id === dividerPageId)?.children).toEqual([])

    // Normal page under readOnly rejects addAdjacentFigmaFrame and insertFigmaTemplate
    editor.set({ page: doc.pages[0].id })
    editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
    const beforeReadOnly = editor.authoredDocument
    expect(addAdjacentFigmaFrame(editor, normalFrame.id, 1, false)).toBe(false)
    expect(insertFigmaTemplate(editor, 'figma-ui-kit-components', { locale: 'zh-CN' })).toBe(false)
    expect(editor.authoredDocument).toBe(beforeReadOnly)
    expect(editor.canUndo).toBe(false)

    // Negative control: clearing readOnly restores normal editable behavior
    editor.setMutationRestriction(undefined, 'file-readonly')
    expect(hoveredAdjacentFrame(editor.state.doc, doc.pages[0].id, normalFrame.id, allParents(editor.state.doc))).toBe(normalFrame.id)
    expect(addAdjacentFigmaFrame(editor, normalFrame.id, 1, true)).toBe(true)
    expect(insertFigmaTemplate(editor, 'figma-wireframe-mobile', { locale: 'zh-CN', position: { x: 400, y: 0 } })).toBe(true)
    assertValidRust(editor.authoredDocument)
  })
})

describe('Issue #7491 — Neighbour frame push rebases animations and repeat.pivot', () => {
  test('pushing a right-side animated + repeated neighbour rebases keyframes, position subtracks, motionPath, and repeat.pivot', () => {
    const doc = blank('Push animated neighbour')
    doc.schemaVersion = 42
    const source = node('frame', 0, 0, 100, 100)
    const neighbor = node('frame', 150, 0, 100, 100)
    neighbor.name = 'Animated Neighbor'
    neighbor.repeat = {
      ...defaultRepeat(neighbor),
      count: 3,
      pivot: { x: 150, y: 0 },
      rotation: Math.PI / 6,
      translation: { x: 20, y: 0 },
    }
    doc.nodes[source.id] = source
    doc.nodes[neighbor.id] = neighbor
    doc.pages[0].children = [source.id, neighbor.id]

    const clip = createClip(doc, doc.pages[0].id, [neighbor.id], false)
    const track = clip.tracks[0]
    track.keyframes[1].value.transform[4] = 210
    track.motionPath = {
      points: [
        { x: 150, y: 0, outX: 170, outY: 10 },
        { x: 210, y: 0, inX: 190, inY: 10 },
      ],
      orientToPath: false,
    }
    doc.animations = [clip]
    recordPropertyKeyframe(doc, clip, [neighbor.id], 'position', 0, linear)
    assertValidRust(doc)

    const editor = trackEditor(doc)
    const before = editor.authoredDocument

    // Source is at [0..100], copy lands at [140..240], reach is 280 -> neighbor shifts 150 -> 280 (+130)
    expect(addAdjacentFigmaFrame(editor, source.id, 1, false)).toBe(true)

    const after = editor.authoredDocument
    const moved = after.nodes[neighbor.id]
    const movedTrack = after.animations![0].tracks.find(t => t.nodeId === neighbor.id)!

    expect(moved.transform[4]).toBe(280)
    expect(moved.repeat?.pivot).toEqual({ x: 280, y: 0 })
    expect(movedTrack.keyframes[0].value.transform[4]).toBe(280)
    expect(movedTrack.keyframes[1].value.transform[4]).toBe(340)
    expect(movedTrack.authoredKeyframes?.[0].value.transform[4]).toBe(280)
    expect(movedTrack.authoredKeyframes?.[1].value.transform[4]).toBe(340)
    expect(movedTrack.properties?.position?.[0].value.x).toBe(280)
    expect(movedTrack.motionPath?.points[0]).toMatchObject({ x: 280, y: 0, outX: 300, outY: 10 })
    expect(movedTrack.motionPath?.points[1]).toMatchObject({ x: 340, y: 0, inX: 320, inY: 10 })
    assertValidRust(after)

    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    editor.redo()
    expect(editor.authoredDocument).toEqual(after)
  })
})

describe('Issue #7491 — Section expansion unbinds width and rebases section + children animations & repeats', () => {
  test('left expansion (side=-1) unbinds section.bindings.width, keeps expanded width in Rust, and rebases section + child animations and repeats', () => {
    const doc = blank('Animated bound section left expansion')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.layout = { name: 'Layout', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.layout = 'Default'
    system.variables.v_sec_w = { name: 'Section Width', collection: 'layout', kind: 'number', values: { Default: 260 } }
    system.variables.v_sec_h = { name: 'Section Height', collection: 'layout', kind: 'number', values: { Default: 160 } }

    const section = node('section', 400, 90, 260, 160)
    section.name = 'Bound Section'
    section.bindings = { width: 'v_sec_w', height: 'v_sec_h' }
    section.repeat = {
      ...defaultRepeat(section),
      count: 2,
      pivot: { x: 400, y: 90 },
      rotation: Math.PI / 8,
    }
    const source = node('frame', 20, 20, 100, 100)
    source.name = 'Source Frame'
    source.repeat = {
      ...defaultRepeat(source),
      count: 2,
      pivot: { x: 20, y: 20 },
      rotation: Math.PI / 4,
    }
    const sibling = node('frame', 150, 20, 80, 100)
    sibling.name = 'Sibling Frame'
    section.children = [source.id, sibling.id]
    doc.nodes[section.id] = section
    doc.nodes[source.id] = source
    doc.nodes[sibling.id] = sibling
    doc.pages[0].children = [section.id]

    const clip = createClip(doc, doc.pages[0].id, [section.id, source.id, sibling.id], false)
    const secTrack = clip.tracks.find(t => t.nodeId === section.id)!
    secTrack.keyframes[1].value.transform[4] = 450
    const srcTrack = clip.tracks.find(t => t.nodeId === source.id)!
    srcTrack.keyframes[1].value.transform[4] = 60
    doc.animations = [clip]
    recordPropertyKeyframe(doc, clip, [section.id], 'position', 0, linear)
    section.transform[4] = 450
    recordPropertyKeyframe(doc, clip, [section.id], 'position', 1000, linear)
    section.transform[4] = 400
    recordPropertyKeyframe(doc, clip, [section.id], 'size', 0, linear)
    recordPropertyKeyframe(doc, clip, [source.id], 'position', 0, linear)
    source.transform[4] = 60
    recordPropertyKeyframe(doc, clip, [source.id], 'position', 1000, linear)
    source.transform[4] = 20
    assertValidRust(doc)

    const editor = trackEditor(doc)
    const before = editor.authoredDocument
    const sourceWorldBefore = worldMatrix(editor.state.doc, source.id)
    const siblingWorldBefore = worldMatrix(editor.state.doc, sibling.id)

    // source at local x=20, w=100; side=-1 places blank frame at local x=-120 -> section shifts left by -120 (400 -> 280), width 260 -> 380
    expect(addAdjacentFigmaFrame(editor, source.id, -1, true)).toBe(true)

    const resolved = editor.state.doc
    const authored = editor.authoredDocument
    const secResolved = resolved.nodes[section.id]
    const secAuthored = authored.nodes[section.id]
    const srcAuthored = authored.nodes[source.id]
    const sibAuthored = authored.nodes[sibling.id]

    // 1. Section width binding unbound (height stays bound), Rust keeps width=380 at x=280
    expect(secAuthored.bindings).toEqual({ height: 'v_sec_h' })
    expect(secResolved.transform[4]).toBe(280)
    expect(secResolved.width).toBe(380)
    expect(secAuthored.transform[4]).toBe(280)
    expect(secAuthored.width).toBe(380)

    // 2. Section repeat pivot & own animation keyframes rebased (x: 400->280, w: 260->380)
    expect(secAuthored.repeat?.pivot).toEqual({ x: 280, y: 90 })
    const secTrackAfter = authored.animations![0].tracks.find(t => t.nodeId === section.id)!
    const secLastKf = secTrackAfter.keyframes.at(-1)!
    expect([secTrackAfter.keyframes[0].value.transform[4], secTrackAfter.keyframes[0].value.width]).toEqual([280, 380])
    expect([secLastKf.value.transform[4], secLastKf.value.width]).toEqual([330, 380])
    expect([secTrackAfter.authoredKeyframes?.[0].value.transform[4], secTrackAfter.authoredKeyframes?.[0].value.width]).toEqual([280, 380])
    expect([secTrackAfter.authoredKeyframes?.[1].value.transform[4], secTrackAfter.authoredKeyframes?.[1].value.width]).toEqual([330, 380])
    expect(secTrackAfter.properties?.position?.[0].value.x).toBe(280)
    expect(secTrackAfter.properties?.position?.[1].value.x).toBe(330)
    expect(secTrackAfter.properties?.size?.[0].value.width).toBe(380)

    // 3. Children shifted (+120) with world transforms preserved, repeats & animations rebased
    expect(srcAuthored.transform[4]).toBe(140)
    expect(sibAuthored.transform[4]).toBe(270)
    expect(worldMatrix(resolved, source.id)).toEqual(sourceWorldBefore)
    expect(worldMatrix(resolved, sibling.id)).toEqual(siblingWorldBefore)
    expect(srcAuthored.repeat?.pivot).toEqual({ x: 140, y: 20 })
    const srcTrackAfter = authored.animations![0].tracks.find(t => t.nodeId === source.id)!
    expect(srcTrackAfter.keyframes[0].value.transform[4]).toBe(140)
    expect(srcTrackAfter.keyframes.at(-1)!.value.transform[4]).toBe(180)
    expect(srcTrackAfter.properties?.position?.[0].value.x).toBe(140)
    expect(srcTrackAfter.properties?.position?.[1].value.x).toBe(180)
    const sibTrackAfter = authored.animations![0].tracks.find(t => t.nodeId === sibling.id)!
    expect(sibTrackAfter.keyframes[0].value.transform[4]).toBe(270)

    assertValidRust(authored)

    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    editor.redo()
    expect(editor.authoredDocument).toEqual(authored)
  })

  test('right expansion (side=1) inside a width-bound animated section also unbinds width and rebases section keyframe width', () => {
    const doc = blank('Bound section right expansion')
    doc.schemaVersion = 6
    const system = (doc.designSystem = emptySystem())
    system.collections.layout = { name: 'Layout', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.layout = 'Default'
    system.variables.v_sec_w = { name: 'Section Width', collection: 'layout', kind: 'number', values: { Default: 200 } }

    const section = node('section', 100, 50, 200, 140)
    section.bindings = { width: 'v_sec_w' }
    const source = node('frame', 20, 20, 100, 100)
    section.children = [source.id]
    doc.nodes[section.id] = section
    doc.nodes[source.id] = source
    doc.pages[0].children = [section.id]
    doc.animations = [createClip(doc, doc.pages[0].id, [section.id], false)]
    assertValidRust(doc)

    const editor = trackEditor(doc)
    // Copy lands at local x=160, w=100 -> right=260, width grows 200 -> 260
    expect(addAdjacentFigmaFrame(editor, source.id, 1, true)).toBe(true)

    const resolved = editor.state.doc
    const authored = editor.authoredDocument
    expect(authored.nodes[section.id].bindings).toBeUndefined()
    expect(resolved.nodes[section.id].transform[4]).toBe(100)
    expect(resolved.nodes[section.id].width).toBe(260)
    const secTrackAfter = authored.animations![0].tracks.find(t => t.nodeId === section.id)!
    expect(secTrackAfter.keyframes[0].value.transform[4]).toBe(100)
    expect(secTrackAfter.keyframes[0].value.width).toBe(260)
    assertValidRust(authored)
  })
})

describe('Issue #7491 — Preserved negative controls', () => {
  test('custom template insertion still remaps Sketch slice sketchExportIncludedLayerIds to cloned node IDs', () => {
    const source = blank('Slice template')
    source.schemaVersion = 42
    const frame = node('frame', 10, 20, 200, 160)
    frame.name = 'Card'
    const icon = node('rectangle', 12, 12, 40, 40)
    icon.name = 'Icon'
    icon.fills = [paint('#2563eb')]
    const slice = node('slice', 8, 8, 60, 60)
    slice.name = 'IconSlice'
    frame.children = [icon.id, slice.id]
    source.nodes[frame.id] = frame
    source.nodes[icon.id] = icon
    source.nodes[slice.id] = slice
    source.pages[0].children = [frame.id]
    setSliceLayerMode(source, slice, 2, [icon.id])
    assertValidRust(source)

    const saved = saveCustomTemplate(source, 'Slice Card', 'en')
    const liveDoc = blank('Live target')
    liveDoc.schemaVersion = 42
    const editor = trackEditor(liveDoc)

    expect(insertFigmaTemplate(editor, saved.id, { locale: 'en', position: { x: 80, y: 120 } })).toBe(true)
    const after = editor.authoredDocument
    const insertedFrame = after.nodes[editor.state.selection[0]]
    const findChild = (name: string): DesignNode | undefined =>
      insertedFrame.children.map(id => after.nodes[id]).find(child => child?.name === name)
    const clonedIcon = findChild('Icon')
    const clonedSlice = findChild('IconSlice')
    expect(clonedIcon).toBeDefined()
    expect(clonedSlice).toBeDefined()
    expect(clonedIcon!.id).not.toBe(icon.id)
    expect(readSliceIncludedLayerIds(after, clonedSlice!)).toEqual([clonedIcon!.id])
    assertValidRust(after)
  })

  test('insertFigmaTemplate fails closed during an active drag interaction', () => {
    const doc = blank('Active drag guard')
    const editor = trackEditor(doc)
    expect(editor.begin('移动图层')).toBe(true)
    expect(editor.interactionActive).toBe(true)
    try {
      const before = editor.authoredDocument
      expect(insertFigmaTemplate(editor, 'figma-ui-kit-components', { locale: 'zh-CN' })).toBe(false)
      expect(editor.authoredDocument).toBe(before)
      expect(editor.state.doc.pages[0].children).toEqual([])
    } finally {
      editor.cancel()
    }
  })
})
