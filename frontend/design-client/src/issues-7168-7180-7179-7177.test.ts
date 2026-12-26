// @vitest-environment jsdom
import { interfacePreference } from './interface-preference'
import { describe, expect, test } from 'vitest'
import {
  createClip,
  recordKeyframe,
  recordPropertyKeyframe,
  sampleEasing,
  sampleTrackPose,
  syncTrackCompositeKeyframes,
  type Easing,
} from './animation'
import { insertInstance, stampKeys } from './components'
import { originNode } from './component-fixtures'
import { emptySystem } from './design-system'
import { admitDocumentSync } from './document-admission'
import { Editor } from './engine'
import { allParents } from './geometry'
import { vector_tool_json } from './generated/design-kernel/design_kernel'
import { kernelSvgPaths } from './kernel/picking'
import { blank, node, paint, stroke, validateDocument, type DesignDocument, type Network } from './model'
import {
  populateSketchData,
  populateSketchDataOverride,
  registerGlobalSketchDataset,
  removeGlobalSketchDataset,
  type SketchDataset,
} from './sketch-data'
import { canJoinSelectionPaths, joinSelectionPaths } from './sketch-path-commands'

const PNG_A =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='
const PNG_B =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
// Minimal valid MP4 data URL accepted by the kernel's video paint validator.
const TINY_MP4 = 'data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAAIZnJlZQ=='

function makeOpenStrokeVector(x: number, y: number, vertices: Network['vertices'], edges: Network['edges']) {
  const layer = node('vector', x, y, 40, 40)
  layer.fills = []
  layer.strokes = [stroke('#111827', 2)]
  layer.network = { vertices, edges, fillRule: 'evenodd' }
  return layer
}

function makeJoinPair() {
  const doc = blank('Issue 7180')
  const q1 = makeOpenStrokeVector(
    0,
    0,
    [
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 40, y: 0 },
    ],
    [{ id: 'ab', from: 'a', to: 'b' }],
  )
  const q2 = makeOpenStrokeVector(
    40,
    0,
    [
      { id: 'c', x: 0, y: 0 },
      { id: 'd', x: 40, y: 40 },
    ],
    [{ id: 'cd', from: 'c', to: 'd' }],
  )
  doc.nodes[q1.id] = q1
  doc.nodes[q2.id] = q2
  doc.pages[0].children = [q1.id, q2.id]
  return { doc, q1, q2 }
}

function makeImageDataset(id: string, name: string, items: string[]): SketchDataset {
  return { id, name, kind: 'images', items }
}

describe('issue #7168 WASM cut open loop respects explicit filledFaces', () => {
  test('cutting a closed square via vector_tool_json emits filledFaces: [] and empty SVG fill path immediately before dragging', () => {
    const square: Network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 100, y: 0 },
        { id: 'v2', x: 100, y: 100 },
        { id: 'v3', x: 0, y: 100 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
        { id: 'e3', from: 'v3', to: 'v0' },
      ],
      fillRule: 'evenodd',
    }
    const cut = JSON.parse(
      vector_tool_json(
        JSON.stringify({
          network: square,
          action: 'cut',
          edge: 'e0',
          point: { x: 50, y: 0 },
          parameter: 0.5,
          nonce: 'cut-7168',
        }),
      ),
    ) as { network: Network }
    expect(cut.network.filledFaces).toEqual([])
    const layer = node('vector', 0, 0, 100, 100)
    layer.fills = [paint('#ff0000')]
    layer.strokes = [stroke('#111111', 2)]
    layer.network = cut.network
    const svg = kernelSvgPaths(layer)
    expect(svg).not.toBeNull()
    expect(svg!.fill).toBe('')
    expect(svg!.stroke).not.toBe('')
  })
})

describe('issue #7180 planJoin hasPathAttachments guards all prototype targets and pattern sources', () => {
  test('blocks Join on set-visibility, swap-with, swap-overlay, nested if, endActions, and flows[*].startNode', () => {
    const cases: Array<[string, (doc: DesignDocument, q2Id: string) => void]> = [
      [
        'set-visibility action',
        (doc, q2Id) => {
          const btn = node('rectangle', 120, 0, 40, 20)
          doc.nodes[btn.id] = btn
          doc.pages[0].children.push(btn.id)
          doc.schemaVersion = 38
          doc.prototype = {
            interactions: {
              [btn.id]: [{ trigger: 'click', actions: [{ kind: 'set-visibility', target: q2Id, value: false }] }],
            },
          }
        },
      ],
      [
        'while-hovering endActions',
        (doc, q2Id) => {
          const btn = node('rectangle', 120, 0, 40, 20)
          doc.nodes[btn.id] = btn
          doc.pages[0].children.push(btn.id)
          doc.schemaVersion = 38
          doc.prototype = {
            interactions: {
              [btn.id]: [
                {
                  trigger: 'while-hovering',
                  actions: [{ kind: 'back' }],
                  endActions: [{ kind: 'set-visibility', target: q2Id, value: true }],
                },
              ],
            },
          }
        },
      ],
      [
        'swap-with action',
        (doc, q2Id) => {
          const btn = node('rectangle', 120, 0, 40, 20)
          doc.nodes[btn.id] = btn
          doc.pages[0].children.push(btn.id)
          doc.schemaVersion = 38
          doc.prototype = {
            interactions: {
              [btn.id]: [{ trigger: 'click', actions: [{ kind: 'swap-with', target: q2Id }] }],
            },
          }
        },
      ],
      [
        'swap-overlay inside if branch',
        (doc, q2Id) => {
          const btn = node('rectangle', 120, 0, 40, 20)
          doc.nodes[btn.id] = btn
          doc.pages[0].children.push(btn.id)
          doc.schemaVersion = 38
          doc.prototype = {
            interactions: {
              [btn.id]: [
                {
                  trigger: 'click',
                  actions: [
                    {
                      kind: 'if',
                      expression: { kind: 'literal', value: true },
                      thenActions: [{ kind: 'swap-overlay', target: q2Id }],
                      elseActions: [],
                    },
                  ],
                },
              ],
            },
          }
        },
      ],
      [
        'instance override prototypeInteractions',
        (doc, q2Id) => {
          const main = node('frame', 200, 0, 60, 40)
          const btn = node('rectangle', 0, 0, 40, 20)
          main.component = { variants: {}, properties: {} }
          main.children = [btn.id]
          doc.nodes[main.id] = main
          doc.nodes[btn.id] = btn
          doc.pages[0].children.push(main.id)
          stampKeys(doc, main.id)
          const instId = insertInstance(doc, main.id, doc.pages[0].id, { x: 300, y: 0 })
          doc.schemaVersion = 38
          doc.nodes[instId].instance!.overrides[btn.componentKey!] = {
            prototypeInteractions: [
              {
                trigger: 'while-hovering',
                actions: [{ kind: 'back' }],
                endActions: [{ kind: 'set-visibility', target: q2Id, value: false }],
              },
            ],
          }
        },
      ],
    ]

    for (const [label, attach] of cases) {
      const { doc, q1, q2 } = makeJoinPair()
      attach(doc, q2.id)
      const editor = new Editor(doc)
      try {
        editor.set({ selection: [q1.id, q2.id] })
        const before = editor.state.doc
        expect(canJoinSelectionPaths(editor), label).toBe(false)
        expect(joinSelectionPaths(editor), label).toBe(false)
        expect(editor.state.doc, label).toBe(before)
        expect(editor.state.doc.nodes[q2.id], label).toBeDefined()
      } finally {
        editor.dispose()
      }
    }

    // Also guard legacy/external documents where a flow startNode points at a selected path.
    const { doc: flowDoc, q1: fq1, q2: fq2 } = makeJoinPair()
    flowDoc.prototype = {
      interactions: {},
      flows: [{ id: 'flow-1', name: 'Flow 1', startNode: fq2.id }],
    }
    const flowStub = {
      state: { doc: flowDoc, page: flowDoc.pages[0].id, selection: [fq1.id, fq2.id], busy: false },
      interactionActive: false,
      topSelection: () => [fq1.id, fq2.id],
      parentMap: () => allParents(flowDoc),
    } as unknown as Editor
    expect(canJoinSelectionPaths(flowStub), 'flows[*].startNode').toBe(false)
  })

  test('blocks Join when a selected path is referenced by pattern paint sourceNodeId on a node, shared style, or instance override', () => {
    const setupCases: Array<[string, (doc: DesignDocument, q2Id: string) => void]> = [
      [
        'node fill pattern sourceNodeId',
        (doc, q2Id) => {
          const box = node('rectangle', 150, 0, 80, 80)
          const pat = paint('#ffffff', 'pattern')
          pat.sourceNodeId = q2Id
          box.fills = [pat]
          doc.schemaVersion = 38
          doc.nodes[box.id] = box
          doc.pages[0].children.push(box.id)
        },
      ],
      [
        'shared paint style sourceNodeId',
        (doc, q2Id) => {
          const pat = paint('#ffffff', 'pattern')
          pat.sourceNodeId = q2Id
          doc.schemaVersion = 38
          doc.designSystem = emptySystem()
          doc.designSystem.styles['pat-style'] = {
            name: 'PatternStyle',
            kind: 'paint',
            value: [pat],
          }
        },
      ],
      [
        'instance override fill pattern sourceNodeId',
        (doc, q2Id) => {
          const main = node('frame', 200, 0, 60, 40)
          const slot = node('rectangle', 0, 0, 40, 20)
          main.component = { variants: {}, properties: {} }
          main.children = [slot.id]
          doc.nodes[main.id] = main
          doc.nodes[slot.id] = slot
          doc.pages[0].children.push(main.id)
          stampKeys(doc, main.id)
          const instId = insertInstance(doc, main.id, doc.pages[0].id, { x: 300, y: 0 })
          const pat = paint('#ffffff', 'pattern')
          pat.sourceNodeId = q2Id
          doc.schemaVersion = 38
          doc.nodes[instId].instance!.overrides[slot.componentKey!] = { fills: [pat] }
        },
      ],
    ]

    for (const [label, attach] of setupCases) {
      const { doc, q1, q2 } = makeJoinPair()
      attach(doc, q2.id)
      expect(() => admitDocumentSync(doc), `${label} initial document`).not.toThrow()
      const editor = new Editor(doc)
      try {
        editor.set({ selection: [q1.id, q2.id] })
        const before = editor.state.doc
        expect(canJoinSelectionPaths(editor), label).toBe(false)
        expect(joinSelectionPaths(editor), label).toBe(false)
        expect(editor.state.doc, label).toBe(before)
        expect(editor.state.doc.nodes[q2.id], label).toBeDefined()
      } finally {
        editor.dispose()
      }
    }
  })
})

describe('issue #7179 syncTrackCompositeKeyframes mixed-easing fidelity and 256-keyframe cap', () => {
  test('preserves authored spring overshoot when an exact-span linear opacity subtrack is added', () => {
    const doc = blank('Issue 7179 spring')
    const rect = node('rectangle', 0, 0, 100, 80)
    rect.fills = [paint('#2563eb')]
    rect.opacity = 1
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const clip = createClip(doc, doc.pages[0].id, [rect.id], false)
    doc.animations = [clip]
    const track = clip.tracks[0]
    const spring: Easing = { kind: 'spring', mass: 1, stiffness: 180, damping: 12, velocity: 0 }
    track.keyframes[0].easing = spring
    track.keyframes[1].value.transform[4] = 200
    const expectedXAt250 = sampleTrackPose(track, 250).transform[4]
    expect(expectedXAt250).toBeGreaterThan(220) // strong spring overshoot past 200px

    // Add a linear opacity subtrack over the exact same [0, 1000] interval.
    rect.opacity = 1
    recordPropertyKeyframe(doc, clip, [rect.id], 'opacity', 0, { kind: 'linear' })
    rect.opacity = 0.2
    recordPropertyKeyframe(doc, clip, [rect.id], 'opacity', 1000, { kind: 'linear' })

    // Baked keyframes consumed by Rust must preserve the spring overshoot rather than flattening to 50px linear.
    expect(track.keyframes.length).toBeGreaterThan(2)
    // Simulate Rust's playback evaluator directly over `track.keyframes` (Rust has no `baked`/`properties`/`authoredKeyframes`).
    const rustOnlyTrack = {
      ...track,
      properties: undefined,
      authoredKeyframes: undefined,
      keyframes: track.keyframes.map(({ baked: _baked, ...kf }) => kf),
    }
    const rustAt250 = sampleTrackPose(rustOnlyTrack, 250)
    expect(Math.abs(rustAt250.transform[4] - expectedXAt250)).toBeLessThan(1.0)
    expect(rustAt250.opacity).toBeCloseTo(0.8, 2)
    expect(() => validateDocument(doc)).not.toThrow()
    expect(() => admitDocumentSync(doc)).not.toThrow()
  })

  test('keeps exact 2-keyframe output when authored pose is static and a single channel spans [0, duration]', () => {
    const doc = blank('Issue 7179 static base')
    const rect = node('rectangle', 0, 0, 100, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const clip = createClip(doc, doc.pages[0].id, [rect.id], false)
    doc.animations = [clip]
    const track = clip.tracks[0]

    rect.opacity = 1
    recordPropertyKeyframe(doc, clip, [rect.id], 'opacity', 0, { kind: 'linear' })
    rect.opacity = 0.3
    recordPropertyKeyframe(doc, clip, [rect.id], 'opacity', 1000, { kind: 'linear' })

    expect(track.keyframes).toHaveLength(2)
    expect(track.keyframes[0].easing).toEqual({ kind: 'linear' })
    expect(() => admitDocumentSync(doc)).not.toThrow()
  })

  test('compacts multi-channel anchors exceeding 256 timestamps so Rust WASM admits the document', () => {
    const doc = blank('Issue 7179 cap')
    const rect = node('rectangle', 0, 0, 100, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const clip = createClip(doc, doc.pages[0].id, [rect.id], false)
    clip.durationMs = 10_000
    clip.tracks[0].keyframes[1].timeMs = 10_000
    doc.animations = [clip]
    const track = clip.tracks[0]

    // Author 140 position keyframes + 140 staggered opacity keyframes = 282 distinct anchors.
    const posKeys = []
    const opKeys = []
    for (let i = 0; i < 140; i++) {
      posKeys.push({
        timeMs: 30 + i * 70,
        value: { x: i * 2, y: 0 },
        easing: { kind: 'linear' as const },
      })
      opKeys.push({
        timeMs: 65 + i * 70,
        value: 0.1 + 0.9 * (i / 139),
        easing: { kind: 'linear' as const },
      })
    }
    track.properties = { position: posKeys, opacity: opKeys }
    syncTrackCompositeKeyframes(track, clip.durationMs)

    expect(track.keyframes.length).toBeLessThanOrEqual(256)
    expect(track.keyframes[0].timeMs).toBe(0)
    expect(track.keyframes.at(-1)?.timeMs).toBe(10_000)
    for (let i = 1; i < track.keyframes.length; i++) {
      expect(track.keyframes[i].timeMs).toBeGreaterThan(track.keyframes[i - 1].timeMs)
    }
    expect(() => validateDocument(doc)).not.toThrow()
    expect(() => admitDocumentSync(doc)).not.toThrow()

    // Also ensure recording one more keyframe stays <= 256 and passes WASM validation.
    recordKeyframe(doc, clip, [rect.id], 5000, { kind: 'linear' }, false)
    expect(track.keyframes.length).toBeLessThanOrEqual(256)
    expect(() => admitDocumentSync(doc)).not.toThrow()
    // Ensure sampleEasing reference stays tree-shaken cleanly.
    expect(sampleEasing({ kind: 'linear' }, 0.5, 1000)).toBe(0.5)
  })
})

describe('issue #7177 sketch-data override visibility, video residue cleanup, and batch style override flag', () => {
  test('populateSketchDataOverride skips hidden image fill and clears video + crop transform residue', () => {
    const doc = blank('Issue 7177 override')
    doc.schemaVersion = 38
    const main = node('frame', 0, 0, 200, 120)
    main.component = { variants: {}, properties: {} }

    const hiddenSlot = node('rectangle', 0, 0, 80, 80)
    hiddenSlot.name = 'HiddenImgSlot'
    hiddenSlot.fills = [
      { ...paint('#ffffff', 'image'), image: PNG_A, fit: 'cover', visible: false },
      { ...paint('#ffffff', 'image'), image: PNG_A, fit: 'cover', visible: true },
    ]

    const videoSlot = node('rectangle', 100, 0, 80, 80)
    videoSlot.name = 'VideoSlot'
    videoSlot.fills = [
      {
        ...paint('#ffffff', 'image'),
        image: PNG_A,
        video: TINY_MP4,
        fit: 'cover',
        transform: [2, 0, 0, 2, -0.5, -0.5],
        visible: true,
      },
    ]

    main.children = [hiddenSlot.id, videoSlot.id]
    doc.nodes[main.id] = main
    doc.nodes[hiddenSlot.id] = hiddenSlot
    doc.nodes[videoSlot.id] = videoSlot
    doc.pages[0].children = [main.id]
    stampKeys(doc, main.id)
    const instId = insertInstance(doc, main.id, doc.pages[0].id, { x: 260, y: 0 })

    const dataset = makeImageDataset('test-7177-imgs', 'TestImgs', [PNG_B])
    registerGlobalSketchDataset(dataset)
    const editor = new Editor(doc)
    try {
      const hiddenMat = originNode(editor.state.doc, instId, hiddenSlot.componentKey!)
      populateSketchDataOverride(editor, hiddenMat.id, { datasetId: dataset.id })
      const afterHidden = originNode(editor.state.doc, instId, hiddenSlot.componentKey!)
      expect(afterHidden.fills[0].visible).toBe(false)
      expect(afterHidden.fills[0].image).toBe(PNG_A)
      expect(afterHidden.fills[1].visible).toBe(true)
      expect(afterHidden.fills[1].image).toBe(PNG_B)
      expect(() => admitDocumentSync(editor.authoredDocument)).not.toThrow()

      const videoMat = originNode(editor.state.doc, instId, videoSlot.componentKey!)
      populateSketchDataOverride(editor, videoMat.id, { datasetId: dataset.id })
      const afterVideo = originNode(editor.state.doc, instId, videoSlot.componentKey!)
      expect(afterVideo.fills[0].image).toBe(PNG_B)
      expect(afterVideo.fills[0].fit).toBe('cover')
      expect(afterVideo.fills[0].video).toBeUndefined()
      expect(afterVideo.fills[0].videoSettings).toBeUndefined()
      expect(afterVideo.fills[0].transform).toBeUndefined()
      expect(() => admitDocumentSync(editor.authoredDocument)).not.toThrow()
    } finally {
      removeGlobalSketchDataset(dataset.id)
      editor.dispose()
    }
  })

  test.each(['sketch','figma'] as const)('#7657 styled instance image overrides follow %s style ownership and validate in WASM', uiMode => {
    const previous = interfacePreference.getSnapshot().uiMode
    const sketch = uiMode === 'sketch'
    const doc = blank('Issue 7177 batch styled instance')
    doc.schemaVersion = 25
    doc.designSystem = emptySystem()
    doc.designSystem.styles['avatar-fill'] = {
      name: 'AvatarFill',
      kind: 'paint',
      value: [paint('#94a3b8')],
    }

    const main = node('frame', 0, 0, 120, 120)
    main.name = 'ProfileCard'
    main.component = { variants: {}, properties: {} }

    const avatar = node('ellipse', 20, 20, 80, 80)
    avatar.name = 'Avatar'
    avatar.fills = [paint('#94a3b8')]
    avatar.styleRefs = { fills: 'avatar-fill' }

    main.children = [avatar.id]
    doc.nodes[main.id] = main
    doc.nodes[avatar.id] = avatar
    doc.pages[0].children = [main.id]
    stampKeys(doc, main.id)
    const instId = insertInstance(doc, main.id, doc.pages[0].id, { x: 200, y: 0 })

    const dataset = makeImageDataset('test-7177-avatars', 'RedAvatars', [PNG_B])
    registerGlobalSketchDataset(dataset)
    const editor = new Editor(doc)
    try {
      interfacePreference.set({uiMode})
      const res = populateSketchData(editor, { datasetId: dataset.id, targetIds: [instId] })
      expect(res.populated).toBe(1)

      const authoredInst = editor.authoredDocument.nodes[instId]
      const override = authoredInst.instance!.overrides[avatar.componentKey!]
      expect(override?.sketchLayerStyleOverridden).toBe(sketch ? true : undefined)
      expect(editor.authoredDocument.schemaVersion).toBeGreaterThanOrEqual(26)
      expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
      expect(() => admitDocumentSync(editor.authoredDocument)).not.toThrow()

      const resolvedAvatar = originNode(editor.state.doc, instId, avatar.componentKey!)
      expect(resolvedAvatar.sketchLayerStyleOverridden).toBe(sketch ? true : undefined)
      expect(resolvedAvatar.styleRefs?.fills).toBe(sketch ? 'avatar-fill' : undefined)
      expect(resolvedAvatar.fills.at(-1)?.kind).toBe('image')
      expect(resolvedAvatar.fills.at(-1)?.image).toBe(PNG_B)
      editor.undo()
      const fresh = originNode(editor.state.doc, instId, avatar.componentKey!)
      populateSketchDataOverride(editor, fresh.id, { datasetId: dataset.id })
      const one = originNode(editor.state.doc, instId, avatar.componentKey!)
      expect(one.styleRefs?.fills).toBe(sketch ? 'avatar-fill' : undefined)
      expect(one.sketchLayerStyleOverridden).toBe(sketch ? true : undefined)
      expect(one.fills.at(-1)?.image).toBe(PNG_B)
      expect(() => admitDocumentSync(editor.authoredDocument)).not.toThrow()
    } finally {
      interfacePreference.set({uiMode:previous})
      removeGlobalSketchDataset(dataset.id)
      editor.dispose()
    }
  })
})

test('#7657 filling a named field never overrides a locked master or an unrelated sibling',()=>{
  const doc=blank()
  doc.schemaVersion=38
  const main=node('frame',0,0,200,120), name=node('text',0,0,100,40), role=node('text',0,45,100,40)
  main.component={variants:{},properties:{}}
  name.name='Name';name.text='Keep'
  role.name='Role';role.text='Locked';role.locked=true
  main.children=[name.id,role.id]
  doc.nodes={[main.id]:main,[name.id]:name,[role.id]:role}
  doc.pages[0].children=[main.id]
  stampKeys(doc,main.id)
  const instance=insertInstance(doc,main.id,doc.pages[0].id,{x:300,y:0})
  const editor=new Editor(doc)
  try {
    const before=editor.authoredDocument
    expect(()=>populateSketchData(editor,{datasetId:'builtin-team-json',field:'role',targetIds:[instance]})).toThrow()
    expect(editor.authoredDocument).toBe(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})
