// Real Editor + Rust WASM regressions for #7268, #7267, #7266, #7265 (no Electron/GPU claims).
import { afterEach, describe, expect, test } from 'vitest'
import { createClip, easeInOut } from './animation'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { executeFitFrameContent } from './editor-fit-frame-content'
import { Editor } from './engine'
import { allParents, apply, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { kernelTextLayout } from './kernel/picking'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  validateDocument,
  type DesignDocument,
  type Matrix,
} from './model'
import { reviewPoint } from './review-geometry'
import { canFitFrameContents, frameCropPatches, rebaseFrameCropAnimations } from './selection-properties'
import { sketchConvertToOutlines } from './sketch-flatten-bitmap'
import {
  applySketchGrid,
  bindMakeGridDialog,
  canMakeSketchGrid,
  requestMakeGrid,
  type MakeGridTarget,
} from './sketch-make-grid'
import { authorSketchHotspot } from './sketch-hotspot'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { linkTextPathToSource, resolveLinkedTextPath, TEXT_PATH_SOURCE_BINDING } from './text-path-link'

const editors: Editor[] = []

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function openGrid(editor: Editor): MakeGridTarget {
  let target: MakeGridTarget | undefined
  const unbind = bindMakeGridDialog(editor, selected => {
    target = selected
  })
  requestMakeGrid(editor)
  unbind()
  expect(target).toBeDefined()
  return target as MakeGridTarget
}

describe('#7268 Sketch Convert to Outlines (animation, repeat.pivot, textPath, multi-color blend)', () => {
  test('animated text with repeat.pivot keeps its animation clip, shifts keyframes and repeat.pivot on convert to outlines', async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('7268 animated text')
    doc.schemaVersion = 15
    const text = node('text', 100, 100, 160, 48)
    text.text = 'Hello'
    text.fontSize = 32
    text.textStyle = defaultTextStyle()
    text.fills = [paint('#112233')]
    text.repeat = {
      count: 3,
      translation: { x: 40, y: 0 },
      pivot: { x: 100, y: 100 },
      rotation: Math.PI / 6,
      scale: { x: 1, y: 1 },
    }
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    const clip = createClip(doc, doc.pages[0].id, [text.id])
    const basePose = structuredClone(clip.tracks[0].keyframes[0].value)
    const endPose = structuredClone(basePose)
    endPose.transform = [1, 0, 0, 1, 220, 140]
    clip.tracks[0].keyframes = [
      { timeMs: 0, value: basePose, easing: easeInOut },
      { timeMs: 500, value: endPose, easing: easeInOut },
    ]
    clip.tracks[0].authoredKeyframes = structuredClone(clip.tracks[0].keyframes)
    clip.tracks[0].properties = {
      position: [
        { timeMs: 0, value: { x: 100, y: 100 }, easing: easeInOut },
        { timeMs: 500, value: { x: 220, y: 140 }, easing: easeInOut },
      ],
    }
    clip.tracks[0].motionPath = {
      points: [
        { x: 100, y: 100, outX: 130, outY: 110 },
        { x: 220, y: 140, inX: 190, inY: 130 },
      ],
    }
    doc.animations = [clip]

    const editor = makeEditor(doc)
    editor.select([text.id])
    await sketchConvertToOutlines(editor)

    const after = editor.state.doc
    const outlined = after.nodes[text.id]
    expect(outlined.kind).toBe('vector')
    const dx = outlined.transform[4] - 100
    const dy = outlined.transform[5] - 100
    expect(Math.hypot(dx, dy)).toBeGreaterThan(0.5)

    // Repeat pivot tracks the glyph bounding-box origin shift.
    expect(outlined.repeat?.pivot.x).toBeCloseTo(100 + dx, 4)
    expect(outlined.repeat?.pivot.y).toBeCloseTo(100 + dy, 4)

    // Animation clip survives pruneAnimations with vector kind, network, and rebased transforms.
    expect(after.animations?.length).toBe(1)
    const track = after.animations?.[0]?.tracks.find(t => t.nodeId === text.id)
    expect(track).toBeDefined()
    expect(track?.keyframes.map(kf => kf.value.kind)).toEqual(['vector', 'vector'])
    expect(track?.keyframes.every(kf => (kf.value.network?.vertices.length ?? 0) > 0)).toBe(true)
    expect(track?.keyframes[0].value.transform[4]).toBeCloseTo(100 + dx, 4)
    expect(track?.keyframes[0].value.transform[5]).toBeCloseTo(100 + dy, 4)
    expect(track?.keyframes[1].value.transform[4]).toBeCloseTo(220 + dx, 4)
    expect(track?.keyframes[1].value.transform[5]).toBeCloseTo(140 + dy, 4)
    expect(track?.authoredKeyframes?.[0].value.kind).toBe('vector')
    expect(track?.authoredKeyframes?.[0].value.transform[4]).toBeCloseTo(100 + dx, 4)
    expect(track?.properties?.position?.[0].value.x).toBeCloseTo(100 + dx, 4)
    expect(track?.properties?.position?.[1].value.y).toBeCloseTo(140 + dy, 4)
    expect(track?.motionPath?.points[0].x).toBeCloseTo(100 + dx, 4)
    expect(track?.motionPath?.points[0].outX).toBeCloseTo(130 + dx, 4)

    expect(() => validateDocument(structuredClone(after))).not.toThrow()
    editor.undo()
    expect(editor.state.doc.nodes[text.id].kind).toBe('text')
    expect(editor.state.doc.animations?.length).toBe(1)
  })

  test('multi-color rich text converts to a pass-through group, updates repeat.pivot, preserves explicit blend and animation', async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('7268 multicolor')
    doc.schemaVersion = 15
    const normalText = node('text', 80, 60, 160, 48)
    normalText.text = 'HiYo'
    normalText.fontSize = 32
    normalText.textStyle = defaultTextStyle()
    normalText.fills = [paint('#111111')]
    normalText.textRuns = [{ start: 2, end: 4, color: '#ff0000' }]
    normalText.repeat = {
      count: 2,
      translation: { x: 0, y: 50 },
      pivot: { x: 80, y: 60 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }

    const multiplyText = node('text', 80, 200, 160, 48)
    multiplyText.text = 'AbCd'
    multiplyText.fontSize = 32
    multiplyText.blend = 'multiply'
    multiplyText.textStyle = defaultTextStyle()
    multiplyText.fills = [paint('#111111')]
    multiplyText.textRuns = [{ start: 2, end: 4, color: '#0000ff' }]

    doc.nodes[normalText.id] = normalText
    doc.nodes[multiplyText.id] = multiplyText
    doc.pages[0].children = [normalText.id, multiplyText.id]
    const clip = createClip(doc, doc.pages[0].id, [normalText.id])
    doc.animations = [clip]

    const editor = makeEditor(doc)
    editor.select([normalText.id, multiplyText.id])
    await sketchConvertToOutlines(editor)

    const after = editor.state.doc
    const groupA = after.nodes[normalText.id]
    const groupB = after.nodes[multiplyText.id]
    expect(groupA.kind).toBe('group')
    expect(groupA.children).toHaveLength(2)
    expect(groupA.blend).toBe('pass-through')
    const dx = groupA.transform[4] - 80
    const dy = groupA.transform[5] - 60
    expect(groupA.repeat?.pivot.x).toBeCloseTo(80 + dx, 4)
    expect(groupA.repeat?.pivot.y).toBeCloseTo(60 + dy, 4)
    expect(after.animations?.length).toBe(1)
    const track = after.animations?.[0]?.tracks.find(t => t.nodeId === normalText.id)
    expect(track?.keyframes[0].value.kind).toBe('group')
    expect(track?.keyframes[0].value.fills).toEqual([])
    expect(track?.keyframes[0].value.strokes).toEqual([])
    expect(track?.keyframes[0].value.transform[4]).toBeCloseTo(80 + dx, 4)

    expect(groupB.kind).toBe('group')
    expect(groupB.blend).toBe('multiply')
    expect(() => validateDocument(structuredClone(after))).not.toThrow()
  })

  test('animated primitive shape keeps its animation clip when converted to vector outlines', async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('7268 animated primitive')
    doc.schemaVersion = 15
    const ellipse = node('ellipse', 40, 50, 90, 90)
    ellipse.fills = [paint('#2266cc')]
    ellipse.strokes = []
    ellipse.arc = { startAngle: 0, sweepAngle: Math.PI, innerRadius: 0.4 }
    doc.nodes[ellipse.id] = ellipse
    doc.pages[0].children = [ellipse.id]
    doc.animations = [createClip(doc, doc.pages[0].id, [ellipse.id])]

    const editor = makeEditor(doc)
    editor.select([ellipse.id])
    await sketchConvertToOutlines(editor)

    const after = editor.state.doc
    expect(after.nodes[ellipse.id].kind).toBe('vector')
    expect(after.animations?.length).toBe(1)
    const track = after.animations?.[0]?.tracks[0]
    expect(track?.keyframes[0].value.kind).toBe('vector')
    expect(track?.keyframes[0].value.arc).toBeUndefined()
    expect((track?.keyframes[0].value.network?.vertices.length ?? 0)).toBeGreaterThan(0)
    expect(() => validateDocument(structuredClone(after))).not.toThrow()
  })

  test('path text conversion clears ghost sketchTextPathSource binding and preserves curved circle geometry', async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('7268 curved path text')
    doc.schemaVersion = 10
    const circle = node('ellipse', 50, 50, 120, 120)
    const text = node('text', 50, 50, 120, 120)
    text.text = 'Curved'
    text.fontSize = 28
    text.textStyle = defaultTextStyle()
    text.fills = [paint('#000000')]
    doc.nodes[circle.id] = circle
    doc.nodes[text.id] = text
    doc.pages[0].children = [circle.id, text.id]

    const resolved = resolveLinkedTextPath(doc, circle, allParents(doc), undefined)
    expect(resolved).toBeDefined()
    if (!resolved) throw new Error('expected resolved linked textPath')
    text.textPath = { network: resolved.network, offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(text, circle.id)

    const editor = makeEditor(doc)
    const beforeCurvedBounds = kernelTextLayout(editor.state.doc.nodes[text.id]).bounds
    const flatBounds = kernelTextLayout({ ...editor.state.doc.nodes[text.id], textPath: undefined }).bounds
    expect(beforeCurvedBounds).not.toBeNull()
    expect(flatBounds).not.toBeNull()

    editor.select([text.id])
    await sketchConvertToOutlines(editor)

    const converted = editor.state.doc.nodes[text.id]
    expect(converted.kind).toBe('vector')
    expect(converted.textPath).toBeUndefined()
    expect(converted.bindings?.[TEXT_PATH_SOURCE_BINDING]).toBeUndefined()
    expect(converted.bindings).toBeUndefined()
    // Curved glyphs wrap vertically around the circle (~79px tall), not flat single-line (~22.6px).
    expect(converted.height).toBeGreaterThan((flatBounds?.height ?? 25) * 2)
    expect(converted.height).toBeCloseTo(beforeCurvedBounds?.height ?? 0, 0)
    expect(() => validateDocument(structuredClone(editor.state.doc))).not.toThrow()
  })
})

describe('#7267 Resize to Fit and frameCropPatches (child animations, repeat.pivot, Smart Layout, absolute children)', () => {
  test('executeFitFrameContent rebases frame repeat.pivot and direct child animation keyframes', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('7267 fit frame')
    doc.schemaVersion = 15
    const frame = node('frame', 100, 100, 200, 180)
    frame.repeat = {
      count: 3,
      translation: { x: 240, y: 0 },
      pivot: { x: 200, y: 190 },
      rotation: Math.PI / 8,
      scale: { x: 1, y: 1 },
    }
    const child = node('rectangle', 60, 40, 80, 60)
    frame.children = [child.id]
    doc.nodes[frame.id] = frame
    doc.nodes[child.id] = child
    doc.pages[0].children = [frame.id]

    const clip = createClip(doc, doc.pages[0].id, [child.id])
    const kf0 = structuredClone(clip.tracks[0].keyframes[0].value)
    const kf1 = structuredClone(kf0)
    kf1.transform = [1, 0, 0, 1, 90, 70]
    clip.tracks[0].keyframes = [
      { timeMs: 0, value: kf0, easing: easeInOut },
      { timeMs: 400, value: kf1, easing: easeInOut },
    ]
    clip.tracks[0].authoredKeyframes = structuredClone(clip.tracks[0].keyframes)
    clip.tracks[0].properties = {
      position: [
        { timeMs: 0, value: { x: 60, y: 40 }, easing: easeInOut },
        { timeMs: 400, value: { x: 90, y: 70 }, easing: easeInOut },
      ],
    }
    clip.tracks[0].motionPath = {
      points: [
        { x: 60, y: 40 },
        { x: 90, y: 70 },
      ],
    }
    doc.animations = [clip]

    const editor = makeEditor(doc)
    editor.select([frame.id])
    executeFitFrameContent(editor, editor.state.doc, () => [])

    const after = editor.state.doc
    const nextFrame = after.nodes[frame.id]
    const nextChild = after.nodes[child.id]
    expect(nextFrame.transform.slice(4)).toEqual([160, 140])
    expect([nextFrame.width, nextFrame.height]).toEqual([80, 60])
    expect(nextChild.transform.slice(4)).toEqual([0, 0])
    expect(nextFrame.repeat?.pivot).toEqual({ x: 260, y: 230 })

    const track = after.animations?.[0]?.tracks.find(t => t.nodeId === child.id)
    expect(track?.keyframes[0].value.transform).toEqual([1, 0, 0, 1, 0, 0])
    expect(track?.keyframes[1].value.transform).toEqual([1, 0, 0, 1, 30, 30])
    expect(track?.authoredKeyframes?.[0].value.transform).toEqual([1, 0, 0, 1, 0, 0])
    expect(track?.properties?.position?.[0].value).toEqual({ x: 0, y: 0 })
    expect(track?.properties?.position?.[1].value).toEqual({ x: 30, y: 30 })
    expect(track?.motionPath?.points).toEqual([{ x: 0, y: 0 }, { x: 30, y: 30 }])
    expect(() => validateDocument(structuredClone(after))).not.toThrow()
  })

  test('frameCropPatches and rebaseFrameCropAnimations handle rotated frame origin shifts', () => {
    const doc = blank('7267 rotated crop')
    doc.schemaVersion = 15
    const frame = node('frame', 100, 100, 200, 120)
    frame.transform = [0, 1, -1, 0, 100, 100]
    frame.repeat = {
      count: 2,
      translation: { x: 0, y: 150 },
      pivot: { x: 100, y: 100 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }
    const child = node('rectangle', 20, 10, 40, 30)
    frame.children = [child.id]
    doc.nodes[frame.id] = frame
    doc.nodes[child.id] = child
    doc.pages[0].children = [frame.id]
    doc.animations = [createClip(doc, doc.pages[0].id, [child.id])]

    const nextTransform: Matrix = [0, 1, -1, 0, 90, 120] // shifted local (+20, +10)
    const patches = frameCropPatches(doc, frame.id, { transform: nextTransform, width: 180, height: 110 })
    expect(patches[frame.id]?.repeat?.pivot).toEqual({ x: 90, y: 120 })
    const draft = structuredClone(doc)
    for (const [id, patch] of Object.entries(patches)) Object.assign(draft.nodes[id], patch)
    rebaseFrameCropAnimations(draft, doc, frame.id, patches[frame.id]?.transform)
    const kf = draft.animations?.[0]?.tracks[0]?.keyframes[0]
    expect(kf?.value.transform[4]).toBeCloseTo(0, 6)
    expect(kf?.value.transform[5]).toBeCloseTo(0, 6)
    expect(() => validateDocument(draft)).not.toThrow()
  })

  test('Smart Layout right/center-anchored component instance updates repeat.pivot on fit-to-content', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('7267 smart layout repeat')
    doc.schemaVersion = 15
    const master = node('frame', 0, 0, 200, 80)
    master.component = { variants: {}, properties: {} }
    const content = node('rectangle', 10, 10, 80, 40)
    master.children = [content.id]
    doc.nodes[master.id] = master
    doc.nodes[content.id] = content
    doc.pages[0].children = [master.id]
    setSketchNodeBinding(
      doc,
      master,
      'sketchSmartLayout',
      JSON.stringify({ axis: 0, anchor: 2, leading: 10, trailing: 10 }),
    )
    stampKeys(doc, master.id)
    const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 300, y: 100 })
    doc.nodes[instanceId].repeat = {
      count: 3,
      translation: { x: 0, y: 100 },
      pivot: { x: 300, y: 100 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }

    const editor = makeEditor(doc)
    editor.select([instanceId])
    executeFitFrameContent(editor, editor.state.doc, () => [])

    const inst = editor.state.doc.nodes[instanceId]
    expect(inst.width).toBeCloseTo(100, 4)
    expect(inst.transform[4]).toBeCloseTo(400, 4)
    expect(inst.repeat?.pivot.x).toBeCloseTo(400, 4)
    expect(inst.repeat?.pivot.y).toBeCloseTo(100, 4)
    expect(() => validateDocument(structuredClone(editor.state.doc))).not.toThrow()

    // Center-anchored Smart Layout instance shifts by half the width delta and updates repeat.pivot.
    const centerMaster = node('frame', 0, 200, 200, 80)
    centerMaster.component = { variants: {}, properties: {} }
    const centerContent = node('rectangle', 10, 10, 80, 40)
    centerMaster.children = [centerContent.id]
    const doc2 = blank('7267 center smart layout')
    doc2.schemaVersion = 15
    doc2.nodes[centerMaster.id] = centerMaster
    doc2.nodes[centerContent.id] = centerContent
    doc2.pages[0].children = [centerMaster.id]
    setSketchNodeBinding(
      doc2,
      centerMaster,
      'sketchSmartLayout',
      JSON.stringify({ axis: 0, anchor: 1, leading: 10, trailing: 10 }),
    )
    stampKeys(doc2, centerMaster.id)
    const centerInstId = insertInstance(doc2, centerMaster.id, doc2.pages[0].id, { x: 300, y: 100 })
    doc2.nodes[centerInstId].repeat = {
      count: 2,
      translation: { x: 0, y: 100 },
      pivot: { x: 300, y: 100 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }
    const editor2 = makeEditor(doc2)
    editor2.select([centerInstId])
    executeFitFrameContent(editor2, editor2.state.doc, () => [])
    const centerInst = editor2.state.doc.nodes[centerInstId]
    expect(centerInst.width).toBeCloseTo(100, 4)
    expect(centerInst.transform[4]).toBeCloseTo(350, 4)
    expect(centerInst.repeat?.pivot.x).toBeCloseTo(350, 4)
    expect(centerInst.repeat?.pivot.y).toBeCloseTo(100, 4)
    expect(() => validateDocument(structuredClone(editor2.state.doc))).not.toThrow()
  })

  test('Auto Layout component instance excludes sizing.absolute children in canFitFrameContents and executeFitFrameContent', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('7267 absolute instance')
    const absOnlyMaster = node('frame', 0, 0, 160, 80)
    absOnlyMaster.component = { variants: {}, properties: {} }
    absOnlyMaster.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10] }
    const badge = node('rectangle', 200, 0, 30, 30)
    badge.sizing = { ...defaultSizing(), absolute: true }
    absOnlyMaster.children = [badge.id]

    const mixedMaster = node('frame', 0, 200, 240, 100)
    mixedMaster.component = { variants: {}, properties: {} }
    mixedMaster.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10] }
    const flowChild = node('rectangle', 10, 10, 80, 40)
    const mixedBadge = node('rectangle', 220, -10, 30, 30)
    mixedBadge.sizing = { ...defaultSizing(), absolute: true }
    mixedMaster.children = [flowChild.id, mixedBadge.id]

    for (const item of [absOnlyMaster, badge, mixedMaster, flowChild, mixedBadge]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [absOnlyMaster.id, mixedMaster.id]
    stampKeys(doc, absOnlyMaster.id)
    stampKeys(doc, mixedMaster.id)
    const absInstId = insertInstance(doc, absOnlyMaster.id, doc.pages[0].id, { x: 300, y: 0 })
    const mixedInstId = insertInstance(doc, mixedMaster.id, doc.pages[0].id, { x: 300, y: 200 })

    const editor = makeEditor(doc)
    // Absolute-only auto-layout instance cannot fit and must not be shrunk to badge + padding.
    expect(canFitFrameContents(editor.state.doc, editor.state.doc.nodes[absInstId], false)).toBe(false)
    editor.select([absInstId])
    executeFitFrameContent(editor, editor.state.doc, () => [])
    expect(editor.state.doc.nodes[absInstId].width).toBe(160)
    expect(editor.state.doc.nodes[absInstId].height).toBe(80)
    expect(editor.state.doc.nodes[absInstId].instance?.overrides.$root).toBeUndefined()

    // Mixed instance fits only flowChild (80x40 + 20 padding = 100x60), ignoring absolute badge at x=220.
    expect(canFitFrameContents(editor.state.doc, editor.state.doc.nodes[mixedInstId], false)).toBe(true)
    editor.select([mixedInstId])
    executeFitFrameContent(editor, editor.state.doc, () => [])
    expect(editor.state.doc.nodes[mixedInstId].width).toBeCloseTo(100, 4)
    expect(editor.state.doc.nodes[mixedInstId].height).toBeCloseTo(60, 4)
    expect(() => validateDocument(structuredClone(editor.state.doc))).not.toThrow()
  })
})

describe('#7266 Sketch Make Grid (free connectors, animated existing cells, hotspot guard)', () => {
  test('2x2 Make Grid on a free connector places all 4 connectors in distinct cells without snapping back to origin', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('7266 connector grid')
    doc.schemaVersion = 10
    const conn = node('vector', 10, 20, 80, 40)
    conn.connector = {
      from: { point: { x: 10, y: 20 } },
      to: { point: { x: 90, y: 60 } },
      style: 'straight',
    }
    doc.nodes[conn.id] = conn
    doc.pages[0].children = [conn.id]

    const editor = makeEditor(doc)
    editor.select([conn.id])
    expect(canMakeSketchGrid(editor)).toBe(true)
    const target = openGrid(editor)
    expect(applySketchGrid(editor, target, { rows: 2, columns: 2, gapX: 20, gapY: 20 })?.status).toBe('committed')

    const { selection, doc: after } = editor.state
    expect(selection).toHaveLength(4)
    const endpoints = selection.map(id => {
      const c = after.nodes[id].connector
      return {
        tx: after.nodes[id].transform[4],
        ty: after.nodes[id].transform[5],
        from: c?.from.point,
        to: c?.to.point,
      }
    })
    expect(endpoints).toEqual([
      { tx: 10, ty: 20, from: { x: 10, y: 20 }, to: { x: 90, y: 60 } },
      { tx: 110, ty: 20, from: { x: 110, y: 20 }, to: { x: 190, y: 60 } },
      { tx: 10, ty: 80, from: { x: 10, y: 80 }, to: { x: 90, y: 120 } },
      { tx: 110, ty: 80, from: { x: 110, y: 80 }, to: { x: 190, y: 120 } },
    ])
    expect(() => validateDocument(structuredClone(after))).not.toThrow()

    // Re-spacing existing 1x2 free connectors also shifts existing cell (0,1) endpoints without snapping back.
    const existingTwo = selection.slice(0, 2)
    editor.select(existingTwo)
    const target2 = openGrid(editor)
    expect(applySketchGrid(editor, target2, { rows: 1, columns: 2, gapX: 100, gapY: 20 })?.status).toBe('committed')
    const movedSecond = editor.state.doc.nodes[existingTwo[1]]
    expect(movedSecond.transform.slice(4)).toEqual([190, 20])
    expect(movedSecond.connector?.from.point).toEqual({ x: 190, y: 20 })
    expect(movedSecond.connector?.to.point).toEqual({ x: 270, y: 60 })
    expect(() => validateDocument(structuredClone(editor.state.doc))).not.toThrow()
  })

  test('expanding an existing 1x2 grid with larger gapX shifts existing free connector endpoints and animated cell keyframes', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('7266 animated existing grid')
    doc.schemaVersion = 15
    const a = node('rectangle', 0, 0, 50, 40)
    const b = node('rectangle', 70, 0, 50, 40)
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [a.id, b.id]

    const clip = createClip(doc, doc.pages[0].id, [b.id])
    const kf0 = structuredClone(clip.tracks[0].keyframes[0].value)
    const kf1 = structuredClone(kf0)
    kf1.transform = [1, 0, 0, 1, 70, 100]
    clip.tracks[0].keyframes = [
      { timeMs: 0, value: kf0, easing: easeInOut },
      { timeMs: 500, value: kf1, easing: easeInOut },
    ]
    clip.tracks[0].authoredKeyframes = structuredClone(clip.tracks[0].keyframes)
    clip.tracks[0].properties = {
      position: [
        { timeMs: 0, value: { x: 70, y: 0 }, easing: easeInOut },
        { timeMs: 500, value: { x: 70, y: 100 }, easing: easeInOut },
      ],
    }
    clip.tracks[0].motionPath = {
      points: [
        { x: 70, y: 0 },
        { x: 70, y: 100 },
      ],
    }
    doc.animations = [clip]

    const editor = makeEditor(doc)
    editor.select([a.id, b.id])
    const target = openGrid(editor)
    expect(target.source.existing).toMatchObject({ rows: 1, columns: 2, gapX: 20 })
    expect(applySketchGrid(editor, target, { rows: 2, columns: 2, gapX: 100, gapY: 20 })?.status).toBe('committed')

    const after = editor.state.doc
    expect(after.nodes[b.id].transform.slice(4)).toEqual([150, 0])
    const track = after.animations?.[0]?.tracks.find(t => t.nodeId === b.id)
    expect(track?.keyframes[0].value.transform).toEqual([1, 0, 0, 1, 150, 0])
    expect(track?.keyframes[1].value.transform).toEqual([1, 0, 0, 1, 150, 100])
    expect(track?.authoredKeyframes?.[0].value.transform).toEqual([1, 0, 0, 1, 150, 0])
    expect(track?.authoredKeyframes?.[1].value.transform).toEqual([1, 0, 0, 1, 150, 100])
    expect(track?.properties?.position?.[0].value).toEqual({ x: 150, y: 0 })
    expect(track?.properties?.position?.[1].value).toEqual({ x: 150, y: 100 })
    expect(track?.motionPath?.points).toEqual([{ x: 150, y: 0 }, { x: 150, y: 100 }])
    expect(() => validateDocument(structuredClone(after))).not.toThrow()
  })

  test('gridSource rejects Sketch hotspot layers', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('7266 hotspot')
    const hotspot = node('rectangle', 20, 20, 80, 40)
    doc.nodes[hotspot.id] = hotspot
    doc.pages[0].children = [hotspot.id]
    authorSketchHotspot(doc, hotspot)

    const editor = makeEditor(doc)
    editor.select([hotspot.id])
    expect(canMakeSketchGrid(editor)).toBe(false)
  })
})

describe('#7265 appendDocument (node-attached review.position and sourcePage.variableModes)', () => {
  test('preserves node-local review.position for unrotated and 90-degree rotated nodes while offsetting free page reviews', () => {
    const target = blank('Target')
    const anchor = node('rectangle', 0, 0, 800, 100)
    target.nodes[anchor.id] = anchor
    target.pages[0].children = [anchor.id]

    const source = blank('Source Reviews')
    source.schemaVersion = 10
    const straight = node('rectangle', 40, 30, 100, 80)
    const rotated = node('rectangle', 200, 40, 100, 60)
    rotated.transform = [0, 1, -1, 0, 200, 40]
    source.nodes[straight.id] = straight
    source.nodes[rotated.id] = rotated
    source.pages[0].children = [straight.id, rotated.id]
    const pageId = source.pages[0].id
    source.reviews = [
      {
        id: crypto.randomUUID(),
        pageId,
        nodeId: straight.id,
        kind: 'annotation',
        resolved: false,
        position: { x: 10, y: 15 },
        messages: [{ id: crypto.randomUUID(), author: 'A', text: 'Straight pin', createdAt: 1700000000001 }],
      },
      {
        id: crypto.randomUUID(),
        pageId,
        nodeId: rotated.id,
        kind: 'annotation',
        resolved: false,
        position: { x: 10, y: 5 },
        messages: [{ id: crypto.randomUUID(), author: 'A', text: 'Rotated pin', createdAt: 1700000000002 }],
      },
      {
        id: crypto.randomUUID(),
        pageId,
        kind: 'comment',
        resolved: false,
        position: { x: 50, y: 60 },
        messages: [{ id: crypto.randomUUID(), author: 'A', text: 'Free comment', createdAt: 1700000000003 }],
      },
    ]

    const editor = makeEditor(target)
    const [groupId] = editor.appendDocument(source)
    const after = editor.state.doc
    const group = after.nodes[groupId]
    expect(Math.abs(group.transform[4])).toBeGreaterThan(500)

    const straightReview = after.reviews?.find(r => r.messages[0]?.text === 'Straight pin')
    const rotatedReview = after.reviews?.find(r => r.messages[0]?.text === 'Rotated pin')
    const freeReview = after.reviews?.find(r => r.messages[0]?.text === 'Free comment')
    expect(straightReview?.nodeId).toBeDefined()
    expect(rotatedReview?.nodeId).toBeDefined()
    expect(freeReview?.nodeId).toBeUndefined()

    // Node-attached reviews keep exact local coordinates (no double group offset or perpendicular fly-off).
    expect(straightReview?.position).toEqual({ x: 10, y: 15 })
    expect(rotatedReview?.position).toEqual({ x: 10, y: 5 })

    const expectedStraightWorld = apply(worldMatrix(after, straightReview?.nodeId ?? ''), { x: 10, y: 15 })
    const expectedRotatedWorld = apply(worldMatrix(after, rotatedReview?.nodeId ?? ''), { x: 10, y: 5 })
    if (!straightReview || !rotatedReview) throw new Error('expected appended reviews')
    expect(reviewPoint(editor, straightReview)).toEqual(expectedStraightWorld)
    expect(reviewPoint(editor, rotatedReview)).toEqual(expectedRotatedWorld)
    expect(expectedRotatedWorld.x).toBeCloseTo(group.transform[4] + 200 - 5, 6)
    expect(expectedRotatedWorld.y).toBeCloseTo(group.transform[5] + 40 + 10, 6)

    // Free page comment shifts by the wrapper group offset.
    expect(freeReview?.position).toEqual({
      x: 50 + group.transform[4],
      y: 60 + group.transform[5],
    })
    expect(() => validateDocument(structuredClone(after))).not.toThrow()
  })

  test('preserves sourcePage.variableModes on wrapper groups across colliding collections and multi-page themes', () => {
    const colId = 'col-theme'
    const varId = 'var-bg'

    const target = blank('Target Light')
    target.schemaVersion = 6
    target.designSystem = emptySystem()
    target.designSystem.collections[colId] = { name: 'Target Theme', modes: ['Light'], defaultMode: 'Light' }
    target.designSystem.activeModes[colId] = 'Light'
    const existing = node('rectangle', 0, 0, 200, 100)
    target.nodes[existing.id] = existing
    target.pages[0].children = [existing.id]

    const source = blank('Source Dark')
    source.schemaVersion = 6
    source.designSystem = emptySystem()
    source.designSystem.collections[colId] = { name: 'Source Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    source.designSystem.activeModes[colId] = 'Light'
    source.designSystem.variables[varId] = {
      name: 'surface',
      collection: colId,
      kind: 'color',
      values: { Light: '#ffffff', Dark: '#111111' },
    }
    const darkRect = node('rectangle', 20, 20, 100, 80)
    darkRect.fills = [paint('#ffffff')]
    darkRect.bindings = { 'fills.0.color': varId }
    source.nodes[darkRect.id] = darkRect
    source.pages[0].children = [darkRect.id]
    source.pages[0].variableModes = { [colId]: 'Dark' }

    const lightRect = node('rectangle', 20, 20, 100, 80)
    lightRect.fills = [paint('#ffffff')]
    lightRect.bindings = { 'fills.0.color': varId }
    source.nodes[lightRect.id] = lightRect
    source.pages.push({
      id: crypto.randomUUID(),
      name: 'Page 2 Light',
      children: [lightRect.id],
      background: '#ffffff',
      variableModes: { [colId]: 'Light' },
    })

    const editor = makeEditor(target)
    const [darkGroupId, lightGroupId] = editor.appendDocument(source)
    const after = editor.state.doc
    const darkGroup = after.nodes[darkGroupId]
    const lightGroup = after.nodes[lightGroupId]

    // Remapped collection ID is written to each wrapper group without colliding with target's col-theme.
    const remappedCols = Object.keys(darkGroup.variableModes ?? {})
    expect(remappedCols).toHaveLength(1)
    const remappedColId = remappedCols[0]
    expect(remappedColId).not.toBe(colId)
    expect(darkGroup.variableModes?.[remappedColId]).toBe('Dark')
    expect(lightGroup.variableModes?.[remappedColId]).toBe('Light')

    // Resolved fill colors stay Dark (#111111) on page 1 and Light (#ffffff) on page 2.
    const importedDarkRect = after.nodes[darkGroup.children[0]]
    const importedLightRect = after.nodes[lightGroup.children[0]]
    expect(importedDarkRect.fills[0]?.color.toLowerCase()).toBe('#111111')
    expect(importedLightRect.fills[0]?.color.toLowerCase()).toBe('#ffffff')
    expect(() => validateDocument(structuredClone(after))).not.toThrow()
  })

  test('appending a source page whose variableModes reference an unbound collection imports the collection and upgrades schemaVersion', () => {
    const target = blank('Target V2')
    target.schemaVersion = 2
    const existing = node('rectangle', 0, 0, 100, 100)
    target.nodes[existing.id] = existing
    target.pages[0].children = [existing.id]

    const source = blank('Source Unbound Mode')
    source.schemaVersion = 6
    source.designSystem = emptySystem()
    source.designSystem.collections['col-only'] = { name: 'Brand', modes: ['Day', 'Night'], defaultMode: 'Day' }
    source.designSystem.activeModes['col-only'] = 'Day'
    const rect = node('rectangle', 10, 10, 60, 40)
    source.nodes[rect.id] = rect
    source.pages[0].children = [rect.id]
    source.pages[0].variableModes = { 'col-only': 'Night' }

    const editor = makeEditor(target)
    const [groupId] = editor.appendDocument(source)
    const after = editor.state.doc
    expect(after.schemaVersion).toBeGreaterThanOrEqual(6)
    expect(after.designSystem?.collections['col-only']?.modes).toEqual(['Day', 'Night'])
    expect(after.nodes[groupId].variableModes).toEqual({ 'col-only': 'Night' })
    expect(() => validateDocument(structuredClone(after))).not.toThrow()
  })
})
