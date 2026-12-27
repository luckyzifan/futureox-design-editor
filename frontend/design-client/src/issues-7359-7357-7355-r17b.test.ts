import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { createClip, easeInOut } from './animation'
import {
  clearCodeConnectStore,
  codeConnectMappingReferenceStatus,
  codeConnectTargetForNode,
  collectCodeConnectTargets,
  listCodeConnectMappings,
  resolveCodeConnectMappingsForNode,
  saveCodeConnectMapping,
} from './code-connect'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import {
  applyFigmaVectorOperation,
  figmaVectorOperationTarget,
  previewFigmaVectorOperation,
} from './figma-vector-menu'
import { allParents, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { kernelLayout } from './kernel/picking'
import { PreviewLayout } from './kernel/preview-layout'
import { layoutFlowIsland } from './layout-reorder-island'
import {
  blank,
  defaultLayout,
  defaultSizing,
  node,
  paint,
  validateDocument,
  type DesignDocument,
  type Matrix,
} from './model'
import { setSketchReservesSpace } from './sketch-container-sizing'
import { setSketchNodeBinding } from './sketch-node-bindings'

const previousPref = interfacePreference.getSnapshot()

beforeEach(() => {
  clearCodeConnectStore()
})

afterEach(() => {
  clearCodeConnectStore()
  interfacePreference.set(previousPref)
})

function buildStack7359Doc(variant: 'plain' | 'node-binding' | 'metadata-binding') {
  const doc = blank('Stack 7359')
  const stack = node('frame', 0, 0, 200, 320)
  stack.name = 'Stack'
  stack.layout = { ...defaultLayout(), mode: 'vertical', padding: [16, 16, 16, 16], gap: 12 }
  if (variant === 'node-binding') {
    doc.schemaVersion = 4
    stack.bindings = { sketchStack: 'true' }
  }
  const cyan = node('rectangle', 0, 0, 120, 49)
  cyan.name = 'Cyan'
  cyan.fills = [paint('#00bcd4')]
  const orange = node('rectangle', 0, 0, 120, 51)
  orange.name = 'Orange'
  orange.fills = [paint('#ff9800')]
  const purple = node('rectangle', 0, 0, 120, 49)
  purple.name = 'Purple'
  purple.fills = [paint('#9c27b0')]
  const pink = node('rectangle', 260, 40, 120, 43)
  pink.name = 'Pink'
  pink.fills = [paint('#e91e63')]
  stack.children = [cyan.id, orange.id, purple.id]
  doc.nodes = {
    [stack.id]: stack,
    [cyan.id]: cyan,
    [orange.id]: orange,
    [purple.id]: purple,
    [pink.id]: pink,
  }
  doc.pages[0].children = [stack.id, pink.id]
  if (variant === 'metadata-binding') {
    setSketchNodeBinding(doc, stack, 'sketchStack', 'true')
  }
  return { doc, stack, cyan, orange, purple, pink }
}

describe('#7359 Sketch Stack preserveSpaceWhenHidden drag-drop hit-testing & selection geometry', () => {
  for (const variant of ['plain', 'node-binding', 'metadata-binding'] as const) {
    test(`dropping pink into vertical stack with hidden preserve-space orange matches rendered pixels immediately and after undo/redo (${variant})`, () => {
      interfacePreference.set({ uiMode: 'sketch' })
      const { doc, stack, cyan, orange, purple, pink } = buildStack7359Doc(variant)
      const editor = new Editor(doc)
      try {
        editor.updateProperties([orange.id], (target, draft) => {
          setSketchReservesSpace(draft, target, true)
        }, '保留空间')
        editor.updateProperties([orange.id], target => {
          target.visible = false
        }, '隐藏图层')

        // Hidden orange reserves 51px + 12px gap -> purple stays at Y=140.
        expect(editor.state.doc.nodes[purple.id].transform[5]).toBeCloseTo(140, 5)
        expect(layoutFlowIsland(
          editor.state.doc,
          allParents(editor.state.doc),
          stack.id,
          [cyan.id, orange.id, purple.id],
        )).toBeUndefined()

        // Drag external pink into Stack and release at Stack local (71, 109).
        editor.select([pink.id])
        editor.begin('移动')
        const releasePoint = { x: 71, y: 109 }
        editor.preview(
          { [pink.id]: { transform: [1, 0, 0, 1, 16, 90] } },
          {
            ids: [pink.id],
            point: releasePoint,
            force: false,
            preserveParent: false,
            allowOversize: false,
            startPoint: { x: 300, y: 60 },
          },
        )
        editor.finishCanvasMove(releasePoint, false, false, false, false, { x: 300, y: 60 })
        editor.commit()

        const verifyDropped = () => {
          const current = editor.state.doc
          expect(current.nodes[stack.id].children).toEqual([cyan.id, orange.id, pink.id, purple.id])
          expect(current.nodes[pink.id].transform[5]).toBeCloseTo(140, 5)
          expect(current.nodes[purple.id].transform[5]).toBeCloseTo(195, 5)
          // Document geometry must match full kernel/renderer layout 100%.
          const oracle = kernelLayout(structuredClone(current))
          expect(current.nodes[pink.id].transform[5]).toBeCloseTo(oracle.nodes[pink.id].transform[5], 5)
          expect(current.nodes[purple.id].transform[5]).toBeCloseTo(oracle.nodes[purple.id].transform[5], 5)
          // Clicking pink at Stack local (65, 155) hits pink, NOT purple.
          expect(editor.hit({ x: 65, y: 155 }, true)).toBe(pink.id)
          expect(editor.hit({ x: 65, y: 210 }, true)).toBe(purple.id)
          // Selection/world geometry for pink & purple match rendered Y=140 and Y=195.
          const parents = editor.parentMap(current)
          expect(worldMatrix(current, pink.id, parents)[5]).toBeCloseTo(140, 5)
          expect(worldMatrix(current, purple.id, parents)[5]).toBeCloseTo(195, 5)
          expect(() => validateDocument(structuredClone(current))).not.toThrow()
        }

        verifyDropped()

        // Undo + Redo must preserve the exact same geometry and hit-testing.
        editor.undo()
        expect(editor.state.doc.nodes[stack.id].children).toEqual([cyan.id, orange.id, purple.id])
        expect(editor.state.doc.nodes[purple.id].transform[5]).toBeCloseTo(140, 5)
        editor.redo()
        verifyDropped()
      } finally {
        editor.dispose()
      }
    })
  }

  test('first-on-top Sketch Stack with hidden preserve-space item preserves hit-testing and undo/redo after drop', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Stack 7359 first-on-top')
    doc.schemaVersion = 31
    const stack = node('frame', 0, 0, 200, 320)
    stack.layout = { ...defaultLayout(), mode: 'vertical', padding: [16, 16, 16, 16], gap: 12, stackingOrder: 'first-on-top' }
    const cyan = node('rectangle', 0, 0, 120, 49)
    cyan.fills = [paint('#00bcd4')]
    const orange = node('rectangle', 0, 0, 120, 51)
    orange.fills = [paint('#ff9800')]
    const purple = node('rectangle', 0, 0, 120, 49)
    purple.fills = [paint('#9c27b0')]
    const pink = node('rectangle', 260, 40, 120, 43)
    pink.fills = [paint('#e91e63')]
    // Under first-on-top, storage order [purple, orange, cyan] lays out visually top-to-bottom as cyan, orange, purple.
    stack.children = [purple.id, orange.id, cyan.id]
    doc.nodes = {
      [stack.id]: stack,
      [cyan.id]: cyan,
      [orange.id]: orange,
      [purple.id]: purple,
      [pink.id]: pink,
    }
    doc.pages[0].children = [stack.id, pink.id]
    const editor = new Editor(doc)
    try {
      editor.updateProperties([orange.id], (target, draft) => {
        setSketchReservesSpace(draft, target, true)
      }, '保留空间')
      editor.updateProperties([orange.id], target => {
        target.visible = false
      }, '隐藏图层')
      expect(editor.state.doc.nodes[purple.id].transform[5]).toBeCloseTo(140, 5)

      editor.select([pink.id])
      editor.begin('移动')
      // Under first-on-top, movePreviewDocument appends pink at the end of storage
      // (visually index 0), shifting cyan/orange/purple down by 55px before
      // previewLayoutOrder computes insertion; y=165 lands between orange (157.5) and purple (219.5).
      const releasePoint = { x: 71, y: 165 }
      editor.preview(
        { [pink.id]: { transform: [1, 0, 0, 1, 16, 90] } },
        {
          ids: [pink.id],
          point: releasePoint,
          force: false,
          preserveParent: false,
          allowOversize: false,
          startPoint: { x: 300, y: 60 },
        },
      )
      editor.finishCanvasMove(releasePoint, false, false, false, false, { x: 300, y: 60 })
      editor.commit()

      expect(editor.state.doc.nodes[stack.id].children).toEqual([purple.id, pink.id, orange.id, cyan.id])
      expect(editor.state.doc.nodes[pink.id].transform[5]).toBeCloseTo(140, 5)
      expect(editor.state.doc.nodes[purple.id].transform[5]).toBeCloseTo(195, 5)
      expect(editor.hit({ x: 65, y: 155 }, true)).toBe(pink.id)
      expect(editor.hit({ x: 65, y: 210 }, true)).toBe(purple.id)

      editor.undo()
      editor.redo()
      expect(editor.state.doc.nodes[pink.id].transform[5]).toBeCloseTo(140, 5)
      expect(editor.state.doc.nodes[purple.id].transform[5]).toBeCloseTo(195, 5)
      expect(editor.hit({ x: 65, y: 155 }, true)).toBe(pink.id)
    } finally {
      editor.dispose()
    }
  })

  test('PreviewLayout resize preview declines stripped-designSystem island when stack child preserves space when hidden', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const { doc, stack, orange, purple } = buildStack7359Doc('plain')
    setSketchReservesSpace(doc, orange, true)
    orange.visible = false
    const editor = new Editor(doc)
    try {
      expect(editor.state.doc.nodes[purple.id].transform[5]).toBeCloseTo(140, 5)
      expect(new PreviewLayout(editor.state.doc).prepare({ [stack.id]: { width: 240 } })).toBeUndefined()
      editor.select([stack.id])
      editor.begin('Resize')
      expect(editor.preview({ [stack.id]: { width: 240 } })).toBe(true)
      expect(editor.state.doc.nodes[purple.id].transform[5]).toBeCloseTo(140, 5)
      editor.commit()
      expect(editor.state.doc.nodes[purple.id].transform[5]).toBeCloseTo(140, 5)
      expect(editor.hit({ x: 65, y: 155 }, true)).toBe(purple.id)
    } finally {
      editor.dispose()
    }
  })
})

describe('#7357 Dev Mode Code Connect target filtering, volatile/dangling rejection, and whitespace trimming', () => {
  function codeConnectFixture(): {
    doc: DesignDocument
    localIcon: ReturnType<typeof node>
    localCard: ReturnType<typeof node>
    cardInstance: ReturnType<typeof node>
    volatileNestedIcon: ReturnType<typeof node>
    extLibMaster: ReturnType<typeof node>
    extLibUserInstance: ReturnType<typeof node>
    hiddenInternalComp: ReturnType<typeof node>
    auxComp: ReturnType<typeof node>
    danglingInstance: ReturnType<typeof node>
    nonComponentTargetInstance: ReturnType<typeof node>
  } {
    const doc = blank('Code Connect 7357')
    const mainPage = doc.pages[0]
    const libPage = { id: 'page-lib', name: 'Library • External Kit', background: '#ffffff', children: [] as string[] }
    const internalPage = { id: 'page-internal', name: 'Internal', background: '#ffffff', children: [] as string[] }
    const auxPage = { id: 'page-aux', name: 'Auxiliary', background: '#ffffff', children: [] as string[] }
    doc.pages = [mainPage, libPage, internalPage, auxPage]

    const localIcon = node('frame', 0, 0, 24, 24)
    localIcon.name = 'LocalIcon'
    localIcon.component = { variants: {}, properties: {} }

    const cardMasterNestedIcon = node('frame', 0, 0, 24, 24)
    cardMasterNestedIcon.name = 'LocalIcon'
    cardMasterNestedIcon.instance = { componentId: localIcon.id, overrides: {}, propertyValues: {} }

    const localCard = node('frame', 40, 0, 120, 80)
    localCard.name = 'LocalCard'
    localCard.component = { variants: {}, properties: {} }
    localCard.children = [cardMasterNestedIcon.id]

    const volatileNestedIcon = node('frame', 0, 0, 24, 24)
    volatileNestedIcon.name = 'LocalIcon'
    volatileNestedIcon.instance = { componentId: localIcon.id, overrides: {}, propertyValues: {} }

    const cardInstance = node('frame', 200, 0, 120, 80)
    cardInstance.name = 'LocalCard'
    cardInstance.instance = { componentId: localCard.id, overrides: {}, propertyValues: {} }
    cardInstance.children = [volatileNestedIcon.id]
    volatileNestedIcon.instanceOrigin = { owner: cardInstance.id, key: cardMasterNestedIcon.id, source: cardMasterNestedIcon.id }

    const extLibMaster = node('frame', 0, 0, 100, 40)
    extLibMaster.name = 'ExtLibButton'
    extLibMaster.component = { variants: {}, properties: {} }

    const extLibUserInstance = node('frame', 360, 0, 100, 40)
    extLibUserInstance.name = 'ExtLibButton Instance'
    extLibUserInstance.instance = { componentId: extLibMaster.id, overrides: {}, propertyValues: {} }

    const hiddenInternalComp = node('frame', 0, 0, 100, 40)
    hiddenInternalComp.name = 'HiddenInternalComp'
    hiddenInternalComp.component = { variants: {}, properties: {} }

    const auxComp = node('frame', 0, 0, 100, 40)
    auxComp.name = 'AuxComp'
    auxComp.component = { variants: {}, properties: {} }

    const plainRect = node('rectangle', 500, 0, 40, 40)
    plainRect.name = 'PlainRect'

    const danglingInstance = node('frame', 560, 0, 80, 40)
    danglingInstance.name = 'DanglingInstance'
    danglingInstance.instance = { componentId: 'missing-comp-id', overrides: {}, propertyValues: {} }

    const nonComponentTargetInstance = node('frame', 660, 0, 80, 40)
    nonComponentTargetInstance.name = 'BrokenTargetInstance'
    nonComponentTargetInstance.instance = { componentId: plainRect.id, overrides: {}, propertyValues: {} }

    doc.nodes = {
      [localIcon.id]: localIcon,
      [cardMasterNestedIcon.id]: cardMasterNestedIcon,
      [localCard.id]: localCard,
      [volatileNestedIcon.id]: volatileNestedIcon,
      [cardInstance.id]: cardInstance,
      [extLibMaster.id]: extLibMaster,
      [extLibUserInstance.id]: extLibUserInstance,
      [hiddenInternalComp.id]: hiddenInternalComp,
      [auxComp.id]: auxComp,
      [plainRect.id]: plainRect,
      [danglingInstance.id]: danglingInstance,
      [nonComponentTargetInstance.id]: nonComponentTargetInstance,
    }
    mainPage.children = [
      localIcon.id,
      localCard.id,
      cardInstance.id,
      extLibUserInstance.id,
      plainRect.id,
      danglingInstance.id,
      nonComponentTargetInstance.id,
    ]
    libPage.children = [extLibMaster.id]
    internalPage.children = [hiddenInternalComp.id]
    auxPage.children = [auxComp.id]
    doc.designSystem = {
      ...emptySystem(),
      libraries: {
        'lib-ext': { name: 'External Kit', version: 1, digest: 'd', pageId: libPage.id, componentIds: [extLibMaster.id], nodeMap: {} },
      },
      sketchContainers: {
        figDocument: { source: 'figma', internalPages: [internalPage.id] },
        sketchAuxiliaryPages: { [auxPage.id]: 'Auxiliary' },
      },
    }
    return {
      doc,
      localIcon,
      localCard,
      cardInstance,
      volatileNestedIcon,
      extLibMaster,
      extLibUserInstance,
      hiddenInternalComp,
      auxComp,
      danglingInstance,
      nonComponentTargetInstance,
    }
  }

  test('collectCodeConnectTargets excludes external library masters, hidden/auxiliary pages, volatile instanceOrigin nodes, and dangling instances', () => {
    const f = codeConnectFixture()
    const { targets, total, truncated } = collectCodeConnectTargets(f.doc)
    const ids = targets.map(t => t.nodeId)
    expect(truncated).toBe(false)
    expect(total).toBe(targets.length)
    expect(ids).not.toContain(f.extLibMaster.id)
    expect(ids).not.toContain(f.hiddenInternalComp.id)
    expect(ids).not.toContain(f.auxComp.id)
    expect(ids).not.toContain(f.volatileNestedIcon.id)
    expect(ids).not.toContain(f.danglingInstance.id)
    expect(ids).not.toContain(f.nonComponentTargetInstance.id)
    // Valid user-page targets (including a local instance of an external library component) remain available.
    expect(ids).toContain(f.localIcon.id)
    expect(ids).toContain(f.localCard.id)
    expect(ids).toContain(f.cardInstance.id)
    expect(ids).toContain(f.extLibUserInstance.id)
    // Selecting a volatile nested instance resolves up to its stable enclosing instance owner.
    expect(codeConnectTargetForNode(f.doc, f.volatileNestedIcon.id)?.nodeId).toBe(f.cardInstance.id)
  })

  test('saveCodeConnectMapping rejects volatile instanceOrigin and dangling/non-component componentId without consuming quota', () => {
    const f = codeConnectFixture()
    expect(saveCodeConnectMapping(f.doc, {
      nodeId: f.volatileNestedIcon.id,
      label: 'React',
      componentName: 'Icon',
      source: "import { Icon } from './Icon'",
    })).toEqual({ ok: false, code: 'not_a_component', field: 'nodeId' })

    expect(saveCodeConnectMapping(f.doc, {
      nodeId: f.danglingInstance.id,
      label: 'React',
      componentName: 'Broken',
      source: "import { Broken } from './Broken'",
    })).toEqual({ ok: false, code: 'not_found', field: 'nodeId' })

    expect(saveCodeConnectMapping(f.doc, {
      nodeId: f.nonComponentTargetInstance.id,
      label: 'React',
      componentName: 'BrokenTarget',
      source: "import { BrokenTarget } from './BrokenTarget'",
    })).toEqual({ ok: false, code: 'not_a_component', field: 'nodeId' })

    expect(listCodeConnectMappings(f.doc.id)).toEqual([])
    expect(codeConnectMappingReferenceStatus(f.doc, {
      nodeId: f.volatileNestedIcon.id,
      componentId: f.localIcon.id,
      label: 'React',
      componentName: 'Icon',
      source: './Icon',
      snippet: '',
      documentRevision: 0,
    })).toEqual({ valid: false, reason: 'not_a_component' })
  })

  test('saveCodeConnectMapping trims label, componentName, and source to prevent whitespace duplicate conflicts', () => {
    const f = codeConnectFixture()
    const first = saveCodeConnectMapping(f.doc, {
      nodeId: f.localIcon.id,
      label: '  React  ',
      componentName: '  LocalIcon  ',
      source: "  import { LocalIcon } from './LocalIcon'  ",
      snippet: '<LocalIcon />',
    })
    expect(first).toMatchObject({
      ok: true,
      created: true,
      mapping: {
        nodeId: f.localIcon.id,
        label: 'React',
        componentName: 'LocalIcon',
        source: "import { LocalIcon } from './LocalIcon'",
      },
    })

    // Trailing space must collide with existing 'React' instead of creating a duplicate.
    const conflict = saveCodeConnectMapping(f.doc, {
      nodeId: f.localIcon.id,
      label: 'React ',
      componentName: 'DifferentIcon',
      source: "import { DifferentIcon } from './DifferentIcon'",
    })
    expect(conflict).toEqual({ ok: false, code: 'mapping_conflict', field: 'label' })

    // Identical trimmed fields are idempotent without duplicating.
    const same = saveCodeConnectMapping(f.doc, {
      nodeId: f.localIcon.id,
      label: 'React ',
      componentName: 'LocalIcon ',
      source: "import { LocalIcon } from './LocalIcon' ",
      snippet: '<LocalIcon />',
    })
    expect(same).toMatchObject({ ok: true, created: false, mapping: { label: 'React' } })

    const resolved = resolveCodeConnectMappingsForNode(f.doc, f.localIcon.id)
    expect(resolved.map(item => item.mapping.label)).toEqual(['React'])
  })
})

describe('#7355 Figma Vector Menu Offset Path preserves animations, paint transforms, and Auto Layout sizing', () => {
  test('offsetting an animated rectangle preserves animation clip, rebases keyframes & fill/stroke transforms, and supports undo/redo', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Offset animated rect')
    doc.schemaVersion = 15
    const rect = node('rectangle', 100, 100, 100, 80)
    rect.name = 'AnimRect'
    rect.radii = [8, 8, 8, 8]
    rect.fills = [{
      ...paint('#3366ff'),
      kind: 'linear',
      angle: 0,
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
      transform: [1, 0, 0, 1, 0, 0],
    }]
    rect.strokes = [{
      id: 'stroke-1',
      width: 2,
      align: 'center',
      cap: 'round',
      join: 'round',
      dash: '',
      visible: true,
      strokeSide: 'top',
      paint: {
        ...paint('#00aa00'),
        kind: 'radial',
        stops: [{ offset: 0, color: '#00aa00' }, { offset: 1, color: '#ffff00' }],
        transform: [1, 0, 0, 1, 0, 0],
      },
    }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const clip = createClip(doc, doc.pages[0].id, [rect.id])
    clip.name = 'MoveRect'
    clip.durationMs = 1000
    const startPose = structuredClone(clip.tracks[0].keyframes[0].value)
    const endPose = structuredClone(startPose)
    endPose.transform = [1, 0, 0, 1, 220, 160]
    clip.tracks[0].keyframes = [
      { timeMs: 0, value: startPose, easing: easeInOut },
      { timeMs: 1000, value: endPose, easing: easeInOut },
    ]
    clip.tracks[0].authoredKeyframes = structuredClone(clip.tracks[0].keyframes)
    clip.tracks[0].properties = {
      position: [
        { timeMs: 0, value: { x: 100, y: 100 }, easing: easeInOut },
        { timeMs: 1000, value: { x: 220, y: 160 }, easing: easeInOut },
      ],
      size: [
        { timeMs: 0, value: { width: 100, height: 80 }, easing: easeInOut },
        { timeMs: 1000, value: { width: 100, height: 80 }, easing: easeInOut },
      ],
    }
    clip.tracks[0].motionPath = {
      points: [
        { x: 100, y: 100, outX: 130, outY: 110 },
        { x: 220, y: 160, inX: 190, inY: 150 },
      ],
    }
    doc.animations = [clip]

    const editor = new Editor(doc)
    try {
      editor.select([rect.id])
      const before = editor.authoredDocument
      expect(before.animations?.length).toBe(1)

      const target = figmaVectorOperationTarget(editor, 'offset')!
      expect(target).not.toBeNull()
      const preview = previewFigmaVectorOperation(target, 20, 'round')!
      const expectedPaintTransform: Matrix = [100 / 140, 0, 0, 80 / 120, 20 / 140, 20 / 120]
      for (let i = 0; i < 6; i++) {
        expect(preview.fills[0].transform?.[i]).toBeCloseTo(expectedPaintTransform[i], 6)
      }

      const result = applyFigmaVectorOperation(editor, target, 20, 'round')
      expect(result?.status).toBe('committed')

      const after = editor.state.doc
      const offsetNode = after.nodes[rect.id]
      expect(offsetNode.kind).toBe('vector')
      expect(offsetNode.width).toBeCloseTo(140, 5)
      expect(offsetNode.height).toBeCloseTo(120, 5)
      expect(offsetNode.transform[4]).toBeCloseTo(80, 5)
      expect(offsetNode.transform[5]).toBeCloseTo(80, 5)
      expect(after.schemaVersion).toBeGreaterThanOrEqual(16)

      // Fill & stroke paint transform matrices are rebased instead of staying [1,0,0,1,0,0].
      for (let i = 0; i < 6; i++) {
        expect(offsetNode.fills[0].transform?.[i]).toBeCloseTo(expectedPaintTransform[i], 6)
        expect(offsetNode.strokes[0].paint.transform?.[i]).toBeCloseTo(expectedPaintTransform[i], 6)
      }

      // Animation clip survives with vector kind, vectorGeometry, and rebased keyframes/channels.
      expect(after.animations?.length).toBe(1)
      const track = after.animations?.[0].tracks.find(t => t.nodeId === rect.id)
      expect(track).toBeDefined()
      expect(track?.keyframes.map(kf => kf.value.kind)).toEqual(['vector', 'vector'])
      expect(track?.keyframes.every(kf => !!kf.value.vectorGeometry && !kf.value.network)).toBe(true)
      expect(track?.keyframes[0].value.transform[4]).toBeCloseTo(80, 5)
      expect(track?.keyframes[0].value.transform[5]).toBeCloseTo(80, 5)
      expect(track?.keyframes[0].value.width).toBeCloseTo(140, 5)
      expect(track?.keyframes[0].value.height).toBeCloseTo(120, 5)
      expect(track?.keyframes[1].value.transform[4]).toBeCloseTo(200, 5)
      expect(track?.keyframes[1].value.transform[5]).toBeCloseTo(140, 5)
      expect(track?.properties?.position?.[0].value).toEqual({ x: 80, y: 80 })
      expect(track?.properties?.position?.[1].value).toEqual({ x: 200, y: 140 })
      expect(track?.properties?.size?.[0].value).toEqual({ width: 140, height: 120 })
      expect(track?.motionPath?.points[0].x).toBeCloseTo(80, 5)
      expect(track?.motionPath?.points[0].y).toBeCloseTo(80, 5)
      expect(track?.motionPath?.points[0].outX).toBeCloseTo(110, 5)
      expect(track?.motionPath?.points[0].outY).toBeCloseTo(90, 5)
      expect(() => validateDocument(structuredClone(after))).not.toThrow()

      editor.undo()
      expect(editor.authoredDocument).toEqual(before)
      editor.redo()
      expect(editor.state.doc.animations?.length).toBe(1)
      expect(editor.state.doc.nodes[rect.id].width).toBeCloseTo(140, 5)
    } finally {
      editor.dispose()
    }
  })

  test('offsetting an animated vector rebases keyframes so playback never jumps back to old coordinates', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Offset animated vector')
    const vec = node('vector', 100, 100, 100, 80)
    vec.network = {
      vertices: [
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: 100, y: 0 },
        { id: 'c', x: 100, y: 80 },
        { id: 'd', x: 0, y: 80 },
      ],
      edges: [
        { id: 'e1', from: 'a', to: 'b' },
        { id: 'e2', from: 'b', to: 'c' },
        { id: 'e3', from: 'c', to: 'd' },
        { id: 'e4', from: 'd', to: 'a' },
      ],
      fillRule: 'nonzero',
    }
    vec.fills = [paint('#ff5500')]
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]

    const clip = createClip(doc, doc.pages[0].id, [vec.id])
    clip.name = 'VecAnim'
    clip.durationMs = 500
    const kf0 = structuredClone(clip.tracks[0].keyframes[0].value)
    const kf1 = structuredClone(kf0)
    kf1.transform = [1, 0, 0, 1, 180, 140]
    clip.tracks[0].keyframes = [
      { timeMs: 0, value: kf0, easing: easeInOut },
      { timeMs: 500, value: kf1, easing: easeInOut },
    ]
    doc.animations = [clip]

    const editor = new Editor(doc)
    try {
      editor.select([vec.id])
      const target = figmaVectorOperationTarget(editor, 'offset')!
      expect(applyFigmaVectorOperation(editor, target, 20, 'miter')?.status).toBe('committed')

      const after = editor.state.doc
      const afterNode = after.nodes[vec.id]
      expect(afterNode.transform[4]).toBeCloseTo(80, 5)
      expect(afterNode.transform[5]).toBeCloseTo(80, 5)
      expect(afterNode.width).toBeCloseTo(140, 5)
      expect(afterNode.height).toBeCloseTo(120, 5)

      const track = after.animations?.[0].tracks.find(t => t.nodeId === vec.id)!
      expect(track.keyframes[0].value.transform[4]).toBeCloseTo(80, 5)
      expect(track.keyframes[0].value.transform[5]).toBeCloseTo(80, 5)
      expect(track.keyframes[0].value.width).toBeCloseTo(140, 5)
      expect(track.keyframes[0].value.height).toBeCloseTo(120, 5)
      expect(track.keyframes[1].value.transform[4]).toBeCloseTo(160, 5)
      expect(track.keyframes[1].value.transform[5]).toBeCloseTo(120, 5)
      expect(track.keyframes[1].value.width).toBeCloseTo(140, 5)
      expect(track.keyframes[1].value.height).toBeCloseTo(120, 5)
      expect(() => validateDocument(structuredClone(after))).not.toThrow()
    } finally {
      editor.dispose()
    }
  })

  test('offsetting an Auto Layout fill/stretch/relative child switches changed axes to fixed so layout does not squash it', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Offset Auto Layout child')
    doc.schemaVersion = 29
    const hFrame = node('frame', 0, 0, 300, 120)
    hFrame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10], gap: 0 }
    const child = node('rectangle', 0, 0, 100, 80)
    child.fills = [paint('#3b82f6')]
    child.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
    hFrame.children = [child.id]

    const vFrame = node('frame', 0, 440, 200, 240)
    vFrame.layout = { ...defaultLayout(), mode: 'vertical', padding: [10, 10, 10, 10], gap: 0 }
    const vChild = node('rectangle', 0, 0, 80, 60)
    vChild.fills = [paint('#8b5cf6')]
    vChild.sizing = { ...defaultSizing(), width: 'fixed', height: 'fill', alignSelf: 'stretch' }
    vFrame.children = [vChild.id]

    const gridFrame = node('frame', 0, 200, 300, 200)
    gridFrame.layout = { ...defaultLayout(), mode: 'grid', columns: 2, padding: [10, 10, 10, 10], gap: 10 }
    const gridChild = node('rectangle', 0, 0, 80, 60)
    gridChild.fills = [paint('#10b981')]
    gridChild.sizing = {
      ...defaultSizing(),
      width: 'relative',
      widthRatio: 0.5,
      height: 'fill',
      alignSelf: 'stretch',
      justifySelf: 'stretch',
    }
    gridFrame.children = [gridChild.id]

    doc.nodes = {
      [hFrame.id]: hFrame,
      [child.id]: child,
      [vFrame.id]: vFrame,
      [vChild.id]: vChild,
      [gridFrame.id]: gridFrame,
      [gridChild.id]: gridChild,
    }
    doc.pages[0].children = [hFrame.id, gridFrame.id, vFrame.id]

    const editor = new Editor(doc)
    try {
      // Exact #7355 case: horizontal Auto Layout (300, pad 10) resolves fill child to 280×80.
      expect(editor.state.doc.nodes[child.id].width).toBeCloseTo(280, 5)
      expect(editor.state.doc.nodes[child.id].height).toBeCloseTo(80, 5)

      editor.select([child.id])
      const beforeH = editor.authoredDocument
      const targetH = figmaVectorOperationTarget(editor, 'offset')!
      expect(applyFigmaVectorOperation(editor, targetH, 20, 'round')?.status).toBe('committed')

      const afterChild = editor.state.doc.nodes[child.id]
      expect(afterChild.sizing?.width).toBe('fixed')
      // Must expand to 320×120 instead of being squashed back to 280.
      expect(afterChild.width).toBeCloseTo(320, 5)
      expect(afterChild.height).toBeCloseTo(120, 5)

      editor.undo()
      expect(editor.authoredDocument).toEqual(beforeH)
      expect(editor.state.doc.nodes[child.id].sizing?.width).toBe('fill')
      expect(editor.state.doc.nodes[child.id].width).toBeCloseTo(280, 5)

      // Vertical Auto Layout child with fill height and stretch cross-axis alignSelf.
      editor.select([vChild.id])
      expect(editor.state.doc.nodes[vChild.id].width).toBeCloseTo(180, 5)
      expect(editor.state.doc.nodes[vChild.id].height).toBeCloseTo(220, 5)
      const targetV = figmaVectorOperationTarget(editor, 'offset')!
      expect(applyFigmaVectorOperation(editor, targetV, 15, 'round')?.status).toBe('committed')
      const afterVChild = editor.state.doc.nodes[vChild.id]
      expect(afterVChild.sizing?.height).toBe('fixed')
      expect(afterVChild.sizing?.alignSelf).toBeNull()
      expect(afterVChild.width).toBeCloseTo(210, 5)
      expect(afterVChild.height).toBeCloseTo(250, 5)

      // Grid child with relative width, fill height, and stretch align/justify.
      editor.select([gridChild.id])
      const targetG = figmaVectorOperationTarget(editor, 'offset')!
      expect(applyFigmaVectorOperation(editor, targetG, 10, 'square')?.status).toBe('committed')
      const afterGridChild = editor.state.doc.nodes[gridChild.id]
      expect(afterGridChild.sizing?.width).toBe('fixed')
      expect(afterGridChild.sizing?.widthRatio).toBeUndefined()
      expect(afterGridChild.sizing?.height).toBe('fixed')
      expect(afterGridChild.sizing?.alignSelf).toBeNull()
      expect(afterGridChild.sizing?.justifySelf).toBeUndefined()
      expect(() => validateDocument(structuredClone(editor.state.doc))).not.toThrow()
    } finally {
      editor.dispose()
    }
  })

  test('simplifying an animated polygon converts kind to vector without losing its animation clip', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Simplify animated polygon')
    const poly = node('polygon', 40, 40, 100, 100)
    poly.points = 20
    poly.fills = [paint('#f59e0b')]
    doc.nodes[poly.id] = poly
    doc.pages[0].children = [poly.id]

    const clip = createClip(doc, doc.pages[0].id, [poly.id])
    clip.name = 'SimplifyAnim'
    doc.animations = [clip]

    const editor = new Editor(doc)
    try {
      editor.select([poly.id])
      const target = figmaVectorOperationTarget(editor, 'simplify')!
      expect(applyFigmaVectorOperation(editor, target, 5)?.status).toBe('committed')
      expect(editor.state.doc.nodes[poly.id].kind).toBe('vector')
      expect((editor.state.doc.nodes[poly.id].network?.vertices.length ?? 20)).toBeLessThan(20)
      expect(editor.state.doc.animations?.length).toBe(1)
      expect(editor.state.doc.animations?.[0].tracks[0].keyframes[0].value.kind).toBe('vector')
      expect(() => validateDocument(structuredClone(editor.state.doc))).not.toThrow()
    } finally {
      editor.dispose()
    }
  })
})
