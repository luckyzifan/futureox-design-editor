// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type DesignNode,
  type Network,
  type Paint,
  type VectorCornerSource,
} from './model'
import type { AnimationClip, Pose } from './animation'
import { emptySystem } from './design-system'
import { insertInstance, stampKeys } from './components'
import { assignSlot, declareSlot } from './component-slots'
import { componentPropertyBindingPath } from './component-property-variables'
import { interfacePreference } from './interface-preference'
import { replaceLayerFindTextDetailed } from './layer-find'
import { fitSelectionToPixelBounds, roundSelectionToPixels } from './sketch-pixel-alignment'
import { editVectorCornerRadii } from './vector-point-corners'
import {
  analyzeImageSizeReduction,
  applyImageSizeReduction,
  primaryImageFill,
  replaceImageLayerSource,
  trimImageTransparency,
} from './sketch-image-commands'
import { encodePngDataUri } from './png-rgba'
import { promoteSketchLayers } from './sketch-hierarchy-commands'
import { workspaceLayoutHosts } from './WorkspaceLayoutHosts'
import { FigmaMainMenuSections, figmaFileSectionLabel } from './FigmaMainMenuSections'
import type { ShortcutContext } from './shortcut-profiles'

const editors: Editor[] = []
const roots: Array<{ root: Root; host: HTMLElement }> = []

function makeEditor(doc: DesignDocument) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function makePng(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number, number],
): string {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixel(x, y)
      const i = (y * width + x) * 4
      rgba[i] = r
      rgba[i + 1] = g
      rgba[i + 2] = b
      rgba[i + 3] = a
    }
  }
  return encodePngDataUri(width, height, rgba)
}

function imagePaint(uri: string, extra: Partial<Paint> = {}): Paint {
  return {
    ...paint('#ffffff'),
    kind: 'image',
    image: uri,
    fit: 'stretch',
    ...extra,
  }
}

function poseOf(n: DesignNode): Pose {
  return {
    kind: n.kind,
    transform: [...n.transform],
    width: n.width,
    height: n.height,
    opacity: n.opacity,
    radii: [...n.radii],
    smoothing: n.smoothing,
    fills: structuredClone(n.fills),
    strokes: structuredClone(n.strokes),
    effects: structuredClone(n.effects),
    ...(n.network ? { network: structuredClone(n.network) } : {}),
    ...(n.vectorGeometry ? { vectorGeometry: structuredClone(n.vectorGeometry) } : {}),
    ...(n.arc ? { arc: { ...n.arc } } : {}),
    cornerRadius: n.cornerRadius,
  }
}

const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
actEnv.IS_REACT_ACT_ENVIRONMENT = true

afterEach(async () => {
  for (const item of roots.splice(0)) {
    await act(async () => item.root.unmount())
    item.host.remove()
  }
  for (const ed of editors.splice(0)) ed.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('#7290 layer-find Replace All handles instance text variable overrides and outer-hosted nested component text props/bindings', () => {
  test('replaces both master and instance when instance overrides bindings.text while un-overridden sibling still inherits', () => {
    const doc = blank('Instance text var override')
    doc.schemaVersion = 40
    const sys = emptySystem()
    sys.collections.col = { name: 'Copy', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.col = 'Default'
    sys.variables.masterVar = { name: 'MasterText', kind: 'string', collection: 'col', values: { Default: 'Hello Master' } }
    sys.variables.instVar = { name: 'InstText', kind: 'string', collection: 'col', values: { Default: 'Hello Inst' } }
    doc.designSystem = sys

    const master = node('frame', 0, 0, 200, 60)
    master.component = { variants: {}, properties: {} }
    const mText = node('text', 0, 0, 180, 30)
    mText.text = 'Hello Master'
    mText.bindings = { text: 'masterVar' }
    master.children = [mText.id]
    doc.nodes[master.id] = master
    doc.nodes[mText.id] = mText
    doc.pages[0].children = [master.id]
    stampKeys(doc, master.id)

    const instOverriddenId = insertInstance(doc, master.id, doc.pages[0].id, { x: 0, y: 100 })
    const instInheritedId = insertInstance(doc, master.id, doc.pages[0].id, { x: 0, y: 200 })
    const textKey = mText.componentKey ?? mText.id
    const instOverridden = doc.nodes[instOverriddenId]
    if (instOverridden.instance) {
      instOverridden.instance.overrides[textKey] = { bindings: { text: 'instVar' } }
    }

    const ed = makeEditor(doc)
    const resolved = ed.state.doc
    const derivedOverridden = Object.values(resolved.nodes).find(
      n => n.instanceOrigin?.owner === instOverriddenId && n.instanceOrigin.key === textKey,
    )
    const derivedInherited = Object.values(resolved.nodes).find(
      n => n.instanceOrigin?.owner === instInheritedId && n.instanceOrigin.key === textKey,
    )
    expect(derivedOverridden?.text).toBe('Hello Inst')
    expect(derivedInherited?.text).toBe('Hello Master')
    if (!derivedOverridden || !derivedInherited) throw new Error('Expected materialized instance text')

    const outcome = replaceLayerFindTextDetailed(
      ed,
      [{ id: mText.id }, { id: derivedOverridden.id }, { id: derivedInherited.id }],
      'Hello',
      'Hi',
      false,
      false,
      'all',
    )
    expect(outcome).toEqual({ changed: 3, editable: 3 })
    const after = ed.state.doc
    expect(after.nodes[mText.id].text).toBe('Hi Master')
    const afterOverridden = Object.values(after.nodes).find(
      n => n.instanceOrigin?.owner === instOverriddenId && n.instanceOrigin.key === textKey,
    )
    const afterInherited = Object.values(after.nodes).find(
      n => n.instanceOrigin?.owner === instInheritedId && n.instanceOrigin.key === textKey,
    )
    expect(afterOverridden?.text).toBe('Hi Inst')
    expect(afterInherited?.text).toBe('Hi Master')
    // Un-overridden sibling stayed inherited (no redundant text override recorded)
    expect(after.nodes[instInheritedId].instance?.overrides[textKey]?.text).toBeUndefined()
    expect(() => validateDocument(ed.authoredDocument)).not.toThrow()
  })

  test('replaces outer-instance-hosted nested component text propertyValues and componentOverrides variable bindings in same Replace All batch as midMaster', () => {
    const doc = blank('Nested component text prop & binding replace all')
    doc.schemaVersion = 40
    const sys = emptySystem()
    sys.collections.col = { name: 'Copy', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.col = 'Default'
    sys.variables.nestedVar = { name: 'NestedVar', kind: 'string', collection: 'col', values: { Default: 'Hello NestedVar' } }
    doc.designSystem = sys

    const midMaster = node('frame', 0, 0, 160, 40)
    const midText = node('text', 0, 0, 140, 24)
    midText.componentKey = 'lbl'
    midText.text = 'Hello DefaultMid'
    midMaster.children = [midText.id]
    midMaster.component = {
      variants: {},
      properties: {
        mp: { name: 'Label', kind: 'text', targetKey: 'lbl', defaultValue: 'Hello DefaultMid' },
      },
    }
    doc.nodes[midMaster.id] = midMaster
    doc.nodes[midText.id] = midText

    const outerMaster = node('frame', 0, 80, 220, 80)
    outerMaster.component = { variants: {}, properties: {} }
    const midNested = node('frame', 10, 10, 160, 40)
    midNested.componentKey = 'mid'
    midNested.instance = { componentId: midMaster.id, overrides: {}, propertyValues: {} }
    outerMaster.children = [midNested.id]
    doc.nodes[outerMaster.id] = outerMaster
    doc.nodes[midNested.id] = midNested
    doc.pages[0].children = [midMaster.id, outerMaster.id]
    stampKeys(doc, midMaster.id)
    stampKeys(doc, outerMaster.id)

    const outer1Id = insertInstance(doc, outerMaster.id, doc.pages[0].id, { x: 0, y: 200 })
    const outer2Id = insertInstance(doc, outerMaster.id, doc.pages[0].id, { x: 0, y: 320 })
    const outer1 = doc.nodes[outer1Id]
    const outer2 = doc.nodes[outer2Id]
    if (outer1.instance) {
      outer1.instance.overrides.mid = { propertyValues: { mp: 'Hello PropVal' } }
    }
    if (outer2.instance) {
      outer2.instance.overrides.mid = { bindings: { [componentPropertyBindingPath('mp')]: 'nestedVar' } }
    }

    const ed = makeEditor(doc)
    const resolved = ed.state.doc
    const outer1Text = Object.values(resolved.nodes).find(
      n => n.instanceOrigin?.owner === outer1Id && n.instanceOrigin.key === 'mid/lbl',
    )
    const outer2Text = Object.values(resolved.nodes).find(
      n => n.instanceOrigin?.owner === outer2Id && n.instanceOrigin.key === 'mid/lbl',
    )
    expect(outer1Text?.text).toBe('Hello PropVal')
    expect(outer2Text?.text).toBe('Hello NestedVar')
    if (!outer1Text || !outer2Text) throw new Error('Expected nested materialized text')

    const outcome = replaceLayerFindTextDetailed(
      ed,
      [{ id: midText.id }, { id: outer1Text.id }, { id: outer2Text.id }],
      'Hello',
      'Hi',
      false,
      false,
      'all',
    )
    expect(outcome).toEqual({ changed: 3, editable: 3 })
    const after = ed.state.doc
    expect(after.nodes[midText.id].text).toBe('Hi DefaultMid')
    const afterOuter1Text = Object.values(after.nodes).find(
      n => n.instanceOrigin?.owner === outer1Id && n.instanceOrigin.key === 'mid/lbl',
    )
    const afterOuter2Text = Object.values(after.nodes).find(
      n => n.instanceOrigin?.owner === outer2Id && n.instanceOrigin.key === 'mid/lbl',
    )
    expect(afterOuter1Text?.text).toBe('Hi PropVal')
    expect(afterOuter2Text?.text).toBe('Hi NestedVar')
    expect((after.nodes[outer1Id].instance?.overrides.mid?.propertyValues as Record<string, unknown> | undefined)?.mp).toBe('Hi PropVal')
    expect((after.nodes[outer2Id].instance?.overrides.mid?.propertyValues as Record<string, unknown> | undefined)?.mp).toBe('Hi NestedVar')
    expect((after.nodes[outer2Id].instance?.overrides.mid?.bindings as Record<string, unknown> | undefined)?.[componentPropertyBindingPath('mp')]).toBeUndefined()
    expect(() => validateDocument(ed.authoredDocument)).not.toThrow()
  })
})

describe('#7289 sketch-pixel-alignment fixes textPath convergence, repeat.pivot sync, and cornerSource sync', () => {
  test('fitSelectionToPixelBounds and roundSelectionToPixels scale & snap textPath.network and converge idempotently in one call', () => {
    const doc = blank('Path text pixel alignment')
    doc.schemaVersion = 40
    const tp = node('text', 10.4, 20.6, 100.4, 100.4)
    tp.text = 'Hello'
    tp.fontSize = 16
    tp.textStyle = defaultTextStyle()
    tp.textPath = {
      network: {
        vertices: [
          { id: 'v0', x: 0.3, y: 50.4 },
          { id: 'v1', x: 100.4, y: 50.4 },
        ],
        edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
        fillRule: 'nonzero',
      },
      offset: 0,
      normal: 0,
      reverse: false,
    }
    doc.nodes[tp.id] = tp
    doc.pages[0].children = [tp.id]
    validateDocument(doc)

    const ed = makeEditor(doc)
    ed.select([tp.id])
    fitSelectionToPixelBounds(ed)
    const afterFit1 = ed.state.doc.nodes[tp.id]
    expect(afterFit1.transform[4]).toBe(10)
    expect(afterFit1.transform[5]).toBe(20)
    expect(afterFit1.width).toBe(101)
    expect(afterFit1.height).toBe(101)
    expect(afterFit1.textPath?.network.vertices.every(v => Number.isInteger(v.x) && Number.isInteger(v.y))).toBe(true)
    expect(afterFit1.textPath?.network.vertices[1].x).toBe(101)

    const versionAfterFit1 = ed.state.version
    fitSelectionToPixelBounds(ed)
    const afterFit2 = ed.state.doc.nodes[tp.id]
    expect(ed.state.version).toBe(versionAfterFit1)
    expect([afterFit2.width, afterFit2.height]).toEqual([101, 101])
    expect(() => validateDocument(ed.authoredDocument)).not.toThrow()

    // Round to pixel also converges in one call and stays idempotent
    ed.undo()
    roundSelectionToPixels(ed)
    const afterRound1 = ed.state.doc.nodes[tp.id]
    expect(afterRound1.transform[4]).toBe(10)
    expect(afterRound1.transform[5]).toBe(21)
    expect(afterRound1.width).toBe(100)
    expect(afterRound1.height).toBe(100)
    expect(afterRound1.textPath?.network.vertices.every(v => Number.isInteger(v.x) && Number.isInteger(v.y))).toBe(true)
    const versionAfterRound1 = ed.state.version
    roundSelectionToPixels(ed)
    expect(ed.state.version).toBe(versionAfterRound1)
  })

  test('roundSelectionToPixels and fitSelectionToPixelBounds synchronize repeat.pivot', () => {
    const doc = blank('Repeat pivot pixel alignment')
    doc.schemaVersion = 40
    const rect = node('rectangle', 10.4, 20.6, 50.4, 30.6)
    rect.repeat = {
      count: 3,
      translation: { x: 60, y: 0 },
      pivot: { x: 10.4, y: 20.6 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    validateDocument(doc)

    const ed = makeEditor(doc)
    ed.select([rect.id])
    roundSelectionToPixels(ed)
    const rounded = ed.state.doc.nodes[rect.id]
    expect([rounded.transform[4], rounded.transform[5], rounded.width, rounded.height]).toEqual([10, 21, 50, 31])
    expect(rounded.repeat?.pivot).toEqual({ x: 10, y: 21 })

    ed.undo()
    fitSelectionToPixelBounds(ed)
    const fitted = ed.state.doc.nodes[rect.id]
    expect([fitted.transform[4], fitted.transform[5], fitted.width, fitted.height]).toEqual([10, 20, 51, 32])
    expect(fitted.repeat?.pivot).toEqual({ x: 10, y: 20 })
    expect(() => validateDocument(ed.authoredDocument)).not.toThrow()
  })

  test('roundSelectionToPixels aligns vector cornerSource vertices and regenerates synced rounded curves', () => {
    const doc = blank('Vector cornerSource pixel alignment')
    doc.schemaVersion = 40
    const sourceNet: Network = {
      vertices: [
        { id: 'p1', x: 0.3, y: 0.3 },
        { id: 'p2', x: 80.7, y: 0.3 },
        { id: 'p3', x: 80.7, y: 60.7 },
        { id: 'p4', x: 0.3, y: 60.7 },
      ],
      edges: [
        { id: 'e1', from: 'p1', to: 'p2' },
        { id: 'e2', from: 'p2', to: 'p3' },
        { id: 'e3', from: 'p3', to: 'p4' },
        { id: 'e4', from: 'p4', to: 'p1' },
      ],
      fillRule: 'nonzero',
    }
    const cornerSource: VectorCornerSource = {
      network: sourceNet,
      radii: [8, 8, 8, 8],
      smoothing: 0,
      scale: [1, 1],
    }
    const initialGeom = editVectorCornerRadii(
      { fillRule: 'nonzero', fill: [], cornerSource },
      cornerSource.radii,
    )
    const vec = node('vector', 10.4, 20.6, 80.4, 60.4)
    vec.vectorGeometry = initialGeom
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]
    validateDocument(doc)

    const ed = makeEditor(doc)
    ed.select([vec.id])
    roundSelectionToPixels(ed)
    const after = ed.state.doc.nodes[vec.id]
    const snappedPts = after.vectorGeometry?.cornerSource?.network.vertices ?? []
    expect(snappedPts).toEqual([
      { id: 'p1', x: 0, y: 0 },
      { id: 'p2', x: 81, y: 0 },
      { id: 'p3', x: 81, y: 61 },
      { id: 'p4', x: 0, y: 61 },
    ])
    // Subsequent corner radius edit stays on integer coordinates (never snaps back to 0.3 / 80.7 / 60.7)
    const tweaked = editVectorCornerRadii(after.vectorGeometry ?? initialGeom, [12, 8, 8, 8])
    expect(tweaked.cornerSource?.network.vertices).toEqual(snappedPts)
    const versionAfterRound = ed.state.version
    roundSelectionToPixels(ed)
    expect(ed.state.version).toBe(versionAfterRound)
    expect(() => validateDocument(ed.authoredDocument)).not.toThrow()
  })
})

describe('#7288 proportional scale tool scales slotContents, nested instance-swap targets, attached reviews, and animation keyframes', () => {
  test('scales component instance slotContents children recursively along with template text', () => {
    const doc = blank('Scale slotContents')
    doc.schemaVersion = 40
    const comp = node('frame', 0, 0, 200, 120)
    const title = node('text', 10, 10, 120, 24)
    title.componentKey = 'title'
    title.text = 'Card'
    title.fontSize = 16
    const slotBox = node('frame', 10, 44, 180, 66)
    slotBox.componentKey = 'slot'
    comp.children = [title.id, slotBox.id]
    comp.component = {
      variants: {},
      properties: {},
    }
    doc.nodes[comp.id] = comp
    doc.nodes[title.id] = title
    doc.nodes[slotBox.id] = slotBox
    doc.pages[0].children = [comp.id]
    stampKeys(doc, comp.id)
    declareSlot(doc, slotBox.id, 'Body', 'body')

    const instId = insertInstance(doc, comp.id, doc.pages[0].id, { x: 260, y: 0 })
    // Place slotChild at page (278, 50) so after assignSlot into slotBox at (270, 44) its local origin is (8, 6).
    const slotChild = node('text', 278, 50, 80, 24)
    slotChild.text = 'Slotted'
    slotChild.fontSize = 14
    doc.nodes[slotChild.id] = slotChild
    doc.pages[0].children.push(slotChild.id)

    const ed = makeEditor(doc)
    ed.change('Assign slot', draft => {
      assignSlot(draft, instId, 'body', [slotChild.id])
    })
    ed.select([instId])
    expect(ed.scaleSelection(2, 0)).toBe(true)
    const after = ed.state.doc
    expect([after.nodes[instId].width, after.nodes[instId].height]).toEqual([400, 240])
    const derivedTitle = Object.values(after.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.instanceOrigin.key === 'title',
    )
    expect(derivedTitle?.fontSize).toBe(32)
    expect([after.nodes[slotChild.id].width, after.nodes[slotChild.id].height]).toEqual([160, 48])
    expect(after.nodes[slotChild.id].fontSize).toBe(28)
    expect([after.nodes[slotChild.id].transform[4], after.nodes[slotChild.id].transform[5]]).toEqual([16, 12])
    expect(() => validateDocument(ed.authoredDocument)).not.toThrow()
  })

  test('scales nested component property instance-swap target iconB instead of old iconA', () => {
    const doc = blank('Scale nested instance-swap')
    doc.schemaVersion = 40

    const iconA = node('frame', 0, 0, 24, 24)
    const lblA = node('text', 2, 2, 20, 20)
    lblA.componentKey = 'lblA'
    lblA.text = 'A'
    lblA.fontSize = 12
    iconA.children = [lblA.id]
    iconA.component = { variants: {}, properties: {} }

    const iconB = node('frame', 40, 0, 24, 24)
    const lblB = node('text', 2, 2, 20, 20)
    lblB.componentKey = 'lblB'
    lblB.text = 'B'
    lblB.fontSize = 18
    iconB.children = [lblB.id]
    iconB.component = { variants: {}, properties: {} }

    const mid = node('frame', 0, 60, 120, 40)
    const iconSlot = node('frame', 8, 8, 24, 24)
    iconSlot.componentKey = 'icon'
    iconSlot.instance = { componentId: iconA.id, overrides: {}, propertyValues: {} }
    mid.children = [iconSlot.id]
    mid.component = {
      variants: {},
      properties: {
        iconProp: { name: 'Icon', kind: 'instance-swap', targetKey: 'icon', defaultValue: iconA.id },
      },
    }

    const outer = node('frame', 0, 140, 180, 60)
    const midInst = node('frame', 10, 10, 120, 40)
    midInst.componentKey = 'mid'
    midInst.instance = { componentId: mid.id, overrides: {}, propertyValues: {} }
    outer.children = [midInst.id]
    outer.component = { variants: {}, properties: {} }

    doc.nodes = {
      [iconA.id]: iconA,
      [lblA.id]: lblA,
      [iconB.id]: iconB,
      [lblB.id]: lblB,
      [mid.id]: mid,
      [iconSlot.id]: iconSlot,
      [outer.id]: outer,
      [midInst.id]: midInst,
    }
    doc.pages[0].children = [iconA.id, iconB.id, mid.id, outer.id]
    stampKeys(doc, iconA.id)
    stampKeys(doc, iconB.id)
    stampKeys(doc, mid.id)
    stampKeys(doc, outer.id)

    const outerInstId = insertInstance(doc, outer.id, doc.pages[0].id, { x: 240, y: 140 })
    const outerInst = doc.nodes[outerInstId]
    if (outerInst.instance) {
      outerInst.instance.overrides.mid = { propertyValues: { iconProp: iconB.id } }
    }

    const ed = makeEditor(doc)
    ed.select([outerInstId])
    expect(ed.scaleSelection(2, 0)).toBe(true)
    const after = ed.state.doc
    const swappedLabel = Object.values(after.nodes).find(
      n => n.instanceOrigin?.owner === outerInstId && n.instanceOrigin.key === 'mid/icon/lblB',
    )
    expect(swappedLabel?.fontSize).toBe(36)
    expect(after.nodes[outerInstId].instance?.overrides['mid/icon/lblA']).toBeUndefined()
    expect(() => validateDocument(ed.authoredDocument)).not.toThrow()
  })

  test('scales node-attached review positions and animation keyframe sizes/positions/properties consistently', () => {
    const doc = blank('Scale reviews & animations')
    doc.schemaVersion = 40
    const frame = node('frame', 10, 20, 100, 60)
    frame.radii = [8, 8, 8, 8]
    const child = node('rectangle', 10, 10, 40, 20)
    frame.children = [child.id]
    doc.nodes = { [frame.id]: frame, [child.id]: child }
    doc.pages[0].children = [frame.id]
    doc.reviews = [
      {
        id: 'rev-1',
        pageId: doc.pages[0].id,
        nodeId: frame.id,
        position: { x: 50, y: 30 },
        kind: 'annotation',
        resolved: false,
        messages: [{ id: 'm1', author: 'QA', text: 'Center pin', createdAt: 1 }],
      },
    ]
    const kf0Pose = poseOf(frame)
    const kf1Pose = { ...poseOf(frame), transform: [1, 0, 0, 1, 110, 20] as DesignNode['transform'], width: 120, height: 80 }
    const childKf0 = poseOf(child)
    const clip: AnimationClip = {
      id: 'clip-1',
      name: 'Slide',
      pageId: doc.pages[0].id,
      durationMs: 600,
      delayMs: 0,
      repeat: 'once',
      tracks: [
        {
          nodeId: frame.id,
          rotationTurns: 0,
          keyframes: [
            { timeMs: 0, easing: { kind: 'linear' }, value: kf0Pose },
            { timeMs: 600, easing: { kind: 'linear' }, value: kf1Pose },
          ],
          authoredKeyframes: [
            { timeMs: 0, easing: { kind: 'linear' }, value: structuredClone(kf0Pose) },
          ],
          properties: {
            size: [{ timeMs: 0, easing: { kind: 'linear' }, value: { width: 100, height: 60 } }],
            position: [
              { timeMs: 0, easing: { kind: 'linear' }, value: { x: 10, y: 20 } },
              { timeMs: 600, easing: { kind: 'linear' }, value: { x: 110, y: 20 } },
            ],
            radii: [{ timeMs: 0, easing: { kind: 'linear' }, value: [8, 8, 8, 8] }],
          },
        },
        {
          nodeId: child.id,
          rotationTurns: 0,
          keyframes: [{ timeMs: 0, easing: { kind: 'linear' }, value: childKf0 }],
        },
      ],
    }
    doc.animations = [clip]
    validateDocument(doc)

    const ed = makeEditor(doc)
    ed.select([frame.id])
    expect(ed.scaleSelection(2, 0)).toBe(true)
    const after = ed.state.doc
    expect([after.nodes[frame.id].width, after.nodes[frame.id].height]).toEqual([200, 120])
    expect(after.reviews?.[0]?.position).toEqual({ x: 100, y: 60 })
    const frameTrack = after.animations?.[0]?.tracks.find(t => t.nodeId === frame.id)
    expect([frameTrack?.keyframes[0].value.width, frameTrack?.keyframes[0].value.height]).toEqual([200, 120])
    expect([frameTrack?.keyframes[1].value.width, frameTrack?.keyframes[1].value.height]).toEqual([240, 160])
    expect(frameTrack?.keyframes[0].value.transform).toEqual([1, 0, 0, 1, 10, 20])
    expect(frameTrack?.keyframes[1].value.transform).toEqual([1, 0, 0, 1, 210, 20])
    expect(frameTrack?.keyframes[0].value.radii).toEqual([16, 16, 16, 16])
    expect(frameTrack?.authoredKeyframes?.[0].value.width).toBe(200)
    expect(frameTrack?.properties?.size?.[0].value).toEqual({ width: 200, height: 120 })
    expect(frameTrack?.properties?.position?.[1].value).toEqual({ x: 210, y: 20 })
    expect(frameTrack?.properties?.radii?.[0].value).toEqual([16, 16, 16, 16])
    const childTrack = after.animations?.[0]?.tracks.find(t => t.nodeId === child.id)
    expect([childTrack?.keyframes[0].value.width, childTrack?.keyframes[0].value.height]).toEqual([80, 40])
    expect(childTrack?.keyframes[0].value.transform).toEqual([1, 0, 0, 1, 20, 20])
    expect(() => validateDocument(ed.authoredDocument)).not.toThrow()
  })
})

describe('#7287 sketch-image-commands preserves animated fd-raster assets, picks top-most visible fill, and syncs trim pivots & child keyframes', () => {
  test('Reduce File Size retains fd-raster assets referenced in properties.fills, properties.strokes, and authoredKeyframes while removing true orphans', async () => {
    const doc = blank('Reduce file size animation refs')
    doc.schemaVersion = 40
    const png1 = makePng(8, 8, () => [255, 0, 0, 255])
    const png2 = makePng(8, 8, () => [0, 255, 0, 255])
    const png3 = makePng(8, 8, () => [0, 0, 255, 255])
    const pngOrphan = makePng(8, 8, () => [255, 255, 0, 255])

    const refPropFill = 'fd-raster:11111111-1111-4111-8111-111111111111'
    const refPropStroke = 'fd-raster:22222222-2222-4222-8222-222222222222'
    const refAuthored = 'fd-raster:33333333-3333-4333-8333-333333333333'
    const refOrphan = 'fd-raster:44444444-4444-4444-8444-444444444444'

    const sys = emptySystem()
    sys.rasterAssets = {
      [refPropFill]: png1,
      [refPropStroke]: png2,
      [refAuthored]: png3,
      [refOrphan]: pngOrphan,
    }
    doc.designSystem = sys

    const box = node('rectangle', 0, 0, 100, 100)
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const authoredPose = { ...poseOf(box), fills: [imagePaint(refAuthored)] }
    doc.animations = [
      {
        id: 'clip-1',
        name: 'SwapTexture',
        pageId: doc.pages[0].id,
        durationMs: 500,
        delayMs: 0,
        repeat: 'once',
        tracks: [
          {
            nodeId: box.id,
            rotationTurns: 0,
            keyframes: [{ timeMs: 0, easing: { kind: 'linear' }, value: poseOf(box) }],
            authoredKeyframes: [{ timeMs: 0, easing: { kind: 'linear' }, value: authoredPose }],
            properties: {
              fills: [{ timeMs: 250, easing: { kind: 'linear' }, value: [imagePaint(refPropFill)] }],
              strokes: [{ timeMs: 250, easing: { kind: 'linear' }, value: [{ ...stroke('#000000', 2), paint: imagePaint(refPropStroke) }] }],
            },
          },
        ],
      },
    ]
    validateDocument(doc)

    const ed = makeEditor(doc)
    const plan = await analyzeImageSizeReduction(ed.state.doc)
    expect(plan.items.map(item => item.sourceUri)).toEqual([refOrphan])
    expect(plan.items[0].removed).toBe(true)

    const applied = applyImageSizeReduction(ed, plan, ed.state.doc, ed.sessionGeneration, ed.state.version)
    expect(applied).toBe(true)
    const assets = ed.state.doc.designSystem?.rasterAssets ?? {}
    expect(assets[refPropFill]).toBe(png1)
    expect(assets[refPropStroke]).toBe(png2)
    expect(assets[refAuthored]).toBe(png3)
    expect(assets[refOrphan]).toBeUndefined()
    expect(() => validateDocument(ed.authoredDocument)).not.toThrow()
  })

  test('primaryImageFill and replaceImageLayerSource target the top-most visible image fill', () => {
    const bottomUri = makePng(8, 8, () => [200, 0, 0, 255])
    const topUri = makePng(8, 8, () => [0, 200, 0, 255])
    const hiddenTopUri = makePng(8, 8, () => [0, 0, 200, 255])
    const replacedUri = makePng(8, 8, () => [255, 128, 0, 255])

    const doc = blank('Stacked image fills')
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills = [
      imagePaint(bottomUri, { visible: true }),
      imagePaint(topUri, { visible: true }),
      imagePaint(hiddenTopUri, { visible: false }),
    ]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    expect(primaryImageFill(rect)?.image).toBe(topUri)
    const ed = makeEditor(doc)
    expect(replaceImageLayerSource(ed, rect.id, replacedUri)).toBe(true)
    const fillsAfter = ed.state.doc.nodes[rect.id].fills
    expect(fillsAfter[0].image).toBe(bottomUri)
    expect(fillsAfter[1].image).toBe(replacedUri)
    expect(fillsAfter[2].image).toBe(hiddenTopUri)
  })

  test('trimImageTransparency updates frame repeat.pivot, child repeat.pivot, and child animation keyframes', async () => {
    // 100x100 image with opaque 40x40 region at (30, 20)
    const paddedUri = makePng(100, 100, (x, y) =>
      x >= 30 && x < 70 && y >= 20 && y < 60 ? [64, 128, 255, 255] : [0, 0, 0, 0],
    )
    const doc = blank('Trim frame pivot & child animation')
    doc.schemaVersion = 40
    const frame = node('frame', 100, 100, 100, 100)
    frame.fills = [imagePaint(paddedUri)]
    frame.repeat = {
      count: 2,
      translation: { x: 120, y: 0 },
      pivot: { x: 100, y: 100 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }
    const child = node('rectangle', 40, 30, 20, 20)
    child.repeat = {
      count: 2,
      translation: { x: 30, y: 0 },
      pivot: { x: 40, y: 30 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }
    frame.children = [child.id]
    doc.nodes = { [frame.id]: frame, [child.id]: child }
    doc.pages[0].children = [frame.id]
    doc.animations = [
      {
        id: 'clip-trim',
        name: 'ChildMove',
        pageId: doc.pages[0].id,
        durationMs: 400,
        delayMs: 0,
        repeat: 'once',
        tracks: [
          {
            nodeId: child.id,
            rotationTurns: 0,
            keyframes: [
              { timeMs: 0, easing: { kind: 'linear' }, value: poseOf(child) },
              { timeMs: 400, easing: { kind: 'linear' }, value: { ...poseOf(child), transform: [1, 0, 0, 1, 55, 45] } },
            ],
            properties: {
              position: [{ timeMs: 0, easing: { kind: 'linear' }, value: { x: 40, y: 30 } }],
            },
          },
        ],
      },
    ]
    validateDocument(doc)

    const ed = makeEditor(doc)
    ed.select([frame.id])
    const out = await trimImageTransparency(ed)
    expect(out).toEqual({ status: 'trimmed', trimmedCount: 1 })
    const after = ed.state.doc
    expect([after.nodes[frame.id].transform[4], after.nodes[frame.id].transform[5]]).toEqual([130, 120])
    expect([after.nodes[frame.id].width, after.nodes[frame.id].height]).toEqual([40, 40])
    expect(after.nodes[frame.id].repeat?.pivot).toEqual({ x: 130, y: 120 })
    expect([after.nodes[child.id].transform[4], after.nodes[child.id].transform[5]]).toEqual([10, 10])
    expect(after.nodes[child.id].repeat?.pivot).toEqual({ x: 10, y: 10 })
    const track = after.animations?.[0]?.tracks[0]
    expect(track?.keyframes[0].value.transform).toEqual([1, 0, 0, 1, 10, 10])
    expect(track?.keyframes[1].value.transform).toEqual([1, 0, 0, 1, 25, 25])
    expect(track?.properties?.position?.[0].value).toEqual({ x: 10, y: 10 })
    expect(() => validateDocument(ed.authoredDocument)).not.toThrow()
  })
})

describe('#7286 promoteSketchLayers(false) cleans layout/grid sizing and rebases repeat.pivot and doc.animations', () => {
  test('promotes grid child to page root, clearing fill/alignSelf/columnSpan/rowSpan/absolute and rebasing repeat.pivot and animations', () => {
    const doc = blank('Promote grid child')
    doc.schemaVersion = 40
    const gridFrame = node('frame', 200, 150, 300, 200)
    gridFrame.layout = { ...defaultLayout(), mode: 'grid', columns: 2 }
    const child = node('rectangle', 10, 10, 80, 60)
    child.sizing = {
      ...defaultSizing(),
      width: 'fill',
      alignSelf: 'center',
      justifySelf: 'end',
      columnSpan: 2,
      rowSpan: 2,
      absolute: true,
    }
    child.repeat = {
      count: 2,
      translation: { x: 90, y: 0 },
      pivot: { x: 10, y: 10 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }
    gridFrame.children = [child.id]
    doc.nodes = { [gridFrame.id]: gridFrame, [child.id]: child }
    doc.pages[0].children = [gridFrame.id]
    doc.animations = [
      {
        id: 'clip-promote',
        name: 'Move',
        pageId: doc.pages[0].id,
        durationMs: 400,
        delayMs: 0,
        repeat: 'once',
        tracks: [
          {
            nodeId: child.id,
            rotationTurns: 0,
            keyframes: [{ timeMs: 0, easing: { kind: 'linear' }, value: poseOf(child) }],
            properties: {
              position: [{ timeMs: 0, easing: { kind: 'linear' }, value: { x: 10, y: 10 } }],
            },
          },
        ],
      },
    ]
    validateDocument(doc)

    const ed = makeEditor(doc)
    ed.select([child.id])
    promoteSketchLayers(ed, false)
    const after = ed.state.doc
    expect(after.pages[0].children).toContain(child.id)
    expect(after.nodes[child.id].transform).toEqual([1, 0, 0, 1, 210, 160])
    expect(after.nodes[child.id].sizing).toMatchObject({
      width: 'fixed',
      height: 'fixed',
      alignSelf: null,
      columnSpan: 1,
      rowSpan: 1,
      absolute: false,
    })
    expect(after.nodes[child.id].sizing?.justifySelf).toBeUndefined()
    expect(after.nodes[child.id].repeat?.pivot).toEqual({ x: 210, y: 160 })
    const track = after.animations?.[0]?.tracks[0]
    expect(track?.keyframes[0].value.transform).toEqual([1, 0, 0, 1, 210, 160])
    expect(track?.properties?.position?.[0].value).toEqual({ x: 210, y: 160 })
    expect(() => validateDocument(ed.authoredDocument)).not.toThrow()
  })

  test('promotes grid child into outer flex stack, clearing grid placement while preserving flex fill sizing', () => {
    const doc = blank('Promote grid child into flex')
    doc.schemaVersion = 40
    const flexOuter = node('frame', 50, 40, 400, 300)
    flexOuter.layout = { ...defaultLayout(), mode: 'horizontal' }
    const gridInner = node('frame', 20, 30, 200, 150)
    gridInner.layout = { ...defaultLayout(), mode: 'grid', columns: 2 }
    const child = node('rectangle', 5, 10, 60, 40)
    child.sizing = {
      ...defaultSizing(),
      width: 'fill',
      alignSelf: 'center',
      justifySelf: 'end',
      columnSpan: 2,
      rowSpan: 2,
    }
    gridInner.children = [child.id]
    flexOuter.children = [gridInner.id]
    doc.nodes = { [flexOuter.id]: flexOuter, [gridInner.id]: gridInner, [child.id]: child }
    doc.pages[0].children = [flexOuter.id]
    validateDocument(doc)

    const ed = makeEditor(doc)
    ed.select([child.id])
    promoteSketchLayers(ed, false)
    const after = ed.state.doc
    expect(after.nodes[flexOuter.id].children).toContain(child.id)
    expect(after.nodes[child.id].sizing?.width).toBe('fill')
    expect(after.nodes[child.id].sizing?.columnSpan).toBe(1)
    expect(after.nodes[child.id].sizing?.rowSpan).toBe(1)
    expect(after.nodes[child.id].sizing?.justifySelf).toBeUndefined()
    expect(() => validateDocument(ed.authoredDocument)).not.toThrow()
  })
})

describe('#7284 Figma Editor Main Menu keyboard navigation expands/collapses collapsible groups without leaking shortcuts', () => {
  test('Enter, Space, and ArrowRight expand focused group to first submenu item; ArrowLeft and Escape collapse back to group row; keys stay captured while menu is open', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const anchor = document.createElement('button')
    anchor.type = 'button'
    anchor.setAttribute('aria-label', '文件菜单')
    host.appendChild(anchor)

    const root = createRoot(host)
    roots.push({ root, host })

    const invoked: string[] = []
    const leakedKeys: string[] = []
    const onCanvasKey = (event: KeyboardEvent) => {
      leakedKeys.push(event.key)
    }
    window.addEventListener('keydown', onCanvasKey)

    const FigmaFileMenu = workspaceLayoutHosts.figma.FileMenu
    let open = true
    let closeCalls = 0
    const renderMenu = async () => {
      await act(async () => {
        root.render(
          open ? (
            <FigmaFileMenu anchor={anchor} close={() => { closeCalls += 1; open = false }}>
              <button type="button" onClick={() => invoked.push('home')}>返回本地主页</button>
              <button type="button" onClick={() => invoked.push('search')}>搜索命令</button>
              <details className="figma-menu-group" data-figma-menu-section="file">
                <summary>文件</summary>
                <div className="figma-menu-group-items">
                  <button type="button" onClick={() => invoked.push('new-design')}>新建设计</button>
                  <button type="button" onClick={() => invoked.push('save-copy')}>保存本地副本</button>
                  <button type="button" onClick={() => invoked.push('export')}>导出</button>
                </div>
              </details>
              <details className="figma-menu-group" data-figma-menu-section="edit">
                <summary>编辑</summary>
                <div className="figma-menu-group-items">
                  <button type="button" onClick={() => invoked.push('undo')}>撤销</button>
                </div>
              </details>
            </FigmaFileMenu>
          ) : null,
        )
      })
    }

    const pressKey = async (key: string, options: KeyboardEventInit = {}) => {
      const target = (document.activeElement as HTMLElement | null) ?? document.body
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
      await act(async () => { target.dispatchEvent(event) })
      return event.defaultPrevented
    }

    try {
      await renderMenu()
      const menu = document.querySelector<HTMLElement>('.figma-file-menu')
      const fileGroup = document.querySelector<HTMLDetailsElement>('details[data-figma-menu-section="file"]')
      const fileSummary = fileGroup?.querySelector<HTMLElement>('summary') ?? null
      const editSummary = document.querySelector<HTMLElement>('details[data-figma-menu-section="edit"] > summary')
      const newDesign = fileGroup?.querySelectorAll<HTMLButtonElement>('button')[0] ?? null
      const saveCopy = fileGroup?.querySelectorAll<HTMLButtonElement>('button')[1] ?? null
      const exportBtn = fileGroup?.querySelectorAll<HTMLButtonElement>('button')[2] ?? null
      expect(menu).not.toBeNull()
      expect(fileGroup?.open).toBe(false)

      // Navigate with ArrowDown twice from first item to 「文件」 summary
      await pressKey('ArrowDown')
      await pressKey('ArrowDown')
      expect(document.activeElement).toBe(fileSummary)

      // ArrowRight expands 「文件」 and focuses first submenu item (NOT 「编辑」!)
      expect(await pressKey('ArrowRight')).toBe(true)
      expect(fileGroup?.open).toBe(true)
      expect(document.activeElement).toBe(newDesign)
      expect(document.activeElement).not.toBe(editSummary)

      // ArrowDown navigates inside 「文件」 to Save copy and Export, and Enter activates Export
      await pressKey('ArrowDown')
      expect(document.activeElement).toBe(saveCopy)
      await pressKey('ArrowDown')
      expect(document.activeElement).toBe(exportBtn)
      expect(await pressKey('Enter')).toBe(true)
      expect(invoked).toEqual(['export'])

      // ArrowLeft collapses 「文件」 and returns focus to 「文件」 summary
      expect(await pressKey('ArrowLeft')).toBe(true)
      expect(fileGroup?.open).toBe(false)
      expect(document.activeElement).toBe(fileSummary)

      // Enter on collapsed 「文件」 expands it and focuses first submenu item
      expect(await pressKey('Enter')).toBe(true)
      expect(fileGroup?.open).toBe(true)
      expect(document.activeElement).toBe(newDesign)

      // Escape inside open 「文件」 collapses it back to 「文件」 summary without closing the whole menu
      expect(await pressKey('Escape')).toBe(true)
      expect(fileGroup?.open).toBe(false)
      expect(document.activeElement).toBe(fileSummary)
      expect(closeCalls).toBe(0)

      // Space on collapsed 「文件」 expands it and focuses first submenu item
      expect(await pressKey(' ')).toBe(true)
      expect(fileGroup?.open).toBe(true)
      expect(document.activeElement).toBe(newDesign)

      // Canvas shortcuts stay captured by the open menu and never leak to window/canvas listeners
      for (const k of ['r', 'Backspace', 'v', 'z']) {
        expect(await pressKey(k)).toBe(true)
      }
      expect(leakedKeys).toEqual([])

      // Collapse group then press Escape again to close the whole menu
      expect(await pressKey('ArrowLeft')).toBe(true)
      expect(document.activeElement).toBe(fileSummary)
      expect(await pressKey('Escape')).toBe(true)
      expect(closeCalls).toBe(1)

      await renderMenu()
      expect(document.querySelector('.figma-file-menu')).toBeNull()
      // After menu closes, canvas shortcut keys are delivered normally
      await pressKey('r')
      expect(leakedKeys).toEqual(['r'])
    } finally {
      window.removeEventListener('keydown', onCanvasKey)
    }
  })

  test('works with real FigmaMainMenuSections (including collapsed File, Edit, Text, and an all-disabled group)', async () => {
    const doc = blank('Main menu real sections')
    const rect = node('rectangle', 0, 0, 100, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = makeEditor(doc)
    ed.select([rect.id])

    const host = document.createElement('div')
    document.body.appendChild(host)
    const anchor = document.createElement('button')
    anchor.type = 'button'
    anchor.setAttribute('aria-label', '文件菜单')
    host.appendChild(anchor)

    const root = createRoot(host)
    roots.push({ root, host })
    const FigmaFileMenu = workspaceLayoutHosts.figma.FileMenu
    const shortcutContext: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
    let closed = 0
    await act(async () => {
      root.render(
        <FigmaFileMenu anchor={anchor} close={() => { closed += 1 }}>
          <button type="button">返回本地主页</button>
          <details className="figma-menu-group" data-figma-menu-section="file">
            <summary>{figmaFileSectionLabel('zh-CN')}</summary>
            <div className="figma-menu-group-items">
              <button type="button">新建设计</button>
              <button type="button">导出</button>
            </div>
          </details>
          <FigmaMainMenuSections
            editor={ed}
            locale="zh-CN"
            shortcutContext={shortcutContext}
            close={() => { closed += 1 }}
            openSettings={() => {}}
          />
          <details className="figma-menu-group" data-figma-menu-section="all-disabled">
            <summary>已禁用分组</summary>
            <div className="figma-menu-group-items">
              <button type="button" disabled>仅文本可用</button>
            </div>
          </details>
        </FigmaFileMenu>,
      )
    })

    const pressKey = async (key: string) => {
      const target = (document.activeElement as HTMLElement | null) ?? document.body
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      await act(async () => { target.dispatchEvent(event) })
      return event.defaultPrevented
    }

    const fileGroup = document.querySelector<HTMLDetailsElement>('details[data-figma-menu-section="file"]')
    const fileSummary = fileGroup?.querySelector<HTMLElement>('summary') ?? null
    const editGroup = document.querySelector<HTMLDetailsElement>('details[data-figma-menu-section="edit"]')
    const editSummary = editGroup?.querySelector<HTMLElement>('summary') ?? null
    const textGroup = document.querySelector<HTMLDetailsElement>('details[data-figma-menu-section="text"]')
    const textSummary = textGroup?.querySelector<HTMLElement>('summary') ?? null
    const textSpellCheck = textGroup?.querySelector<HTMLButtonElement>('button[data-menu-command="toggle-spell-check"]') ?? null
    const disabledGroup = document.querySelector<HTMLDetailsElement>('details[data-figma-menu-section="all-disabled"]')
    const disabledSummary = disabledGroup?.querySelector<HTMLElement>('summary') ?? null
    expect(fileSummary).not.toBeNull()
    expect(editSummary).not.toBeNull()
    expect(textSummary).not.toBeNull()
    expect(textSpellCheck).not.toBeNull()
    expect(disabledSummary).not.toBeNull()

    // Tab moves to 「文件」 summary; ArrowRight expands it instead of moving to 「编辑」
    await pressKey('Tab')
    expect(document.activeElement).toBe(fileSummary)
    await pressKey('ArrowRight')
    expect(fileGroup?.open).toBe(true)
    expect(document.activeElement?.textContent).toContain('新建设计')
    expect(document.activeElement).not.toBe(editSummary)

    // ArrowLeft collapses back to 「文件」; ArrowDown moves to 「编辑」
    await pressKey('ArrowLeft')
    expect(fileGroup?.open).toBe(false)
    expect(document.activeElement).toBe(fileSummary)
    await pressKey('ArrowDown')
    expect(document.activeElement).toBe(editSummary)

    // Focus real 「文本」 group: ArrowRight expands it and focuses its first enabled item (Spell check)
    await act(async () => { textSummary?.focus() })
    await pressKey('ArrowRight')
    expect(textGroup?.open).toBe(true)
    expect(document.activeElement).toBe(textSpellCheck)
    await pressKey('Escape')
    expect(textGroup?.open).toBe(false)
    expect(document.activeElement).toBe(textSummary)
    expect(closed).toBe(0)

    // Focus all-disabled group: ArrowRight expands it and stays on summary without jumping away
    await act(async () => { disabledSummary?.focus() })
    await pressKey('ArrowRight')
    expect(disabledGroup?.open).toBe(true)
    expect(document.activeElement).toBe(disabledSummary)
    await pressKey('Escape')
    expect(disabledGroup?.open).toBe(false)
    expect(document.activeElement).toBe(disabledSummary)
    expect(closed).toBe(0)
  })
})
