import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import {
  blank,
  defaultLayout,
  defaultSizing,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type DesignNode,
  type Matrix,
} from './model'
import { emptySystem } from './design-system'
import { resizeNodeDimension, frameCropPatches } from './selection-properties'
import {
  collectTextLinkHotspots,
  nestedPrototypeLocalClip,
  planNestedScrollTo,
  prototypeTextLinkTarget,
} from './prototype-player-helpers'
import {
  copyProperties,
  pasteProperties,
  pasteSelectiveProperties,
  PROPERTY_PREFIX,
  readProperties,
} from './property-clipboard'
import {
  clampGridChildrenToTrackCount,
  layoutHandles,
  mutateGridTrackCount,
  resizeGridTrack,
} from './canvas-layout-handles'
import { deleteSelectedVectorVertices, vectorVertexKey } from './vector-multi-edit'
import { commitVectorBranch, findScissorsHoverSegment } from './vector-editing-depth'
import { editablePointNetwork } from './editable-network'
import { authorSketchHotspot, isSketchHotspot } from './sketch-hotspot'
import {
  analyzeImageSizeReduction,
  applyImageSizeReduction,
  replaceImageLayerSource,
  trimImageTransparency,
} from './sketch-image-commands'
import { dataUriByteLength, decodeEmbeddedRasterRgba, encodePngDataUri } from './png-rgba'
import { createClip } from './animation'
import { scene } from './geometry'
import { interfacePreference } from './interface-preference'
import { setLayoutProperties } from './layout-properties'

const editors: Editor[] = []

function makeEditor(doc: DesignDocument) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

afterEach(() => {
  editors.splice(0).forEach(e => e.dispose())
  interfacePreference.reset()
})

function makeRgbaPng(w: number, h: number, opaqueBox?: { w: number; h: number }) {
  const rgba = new Uint8Array(w * h * 4)
  const ow = opaqueBox?.w ?? w
  const oh = opaqueBox?.h ?? h
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      const i = (y * w + x) * 4
      rgba[i] = (x * 37 + y * 13 + 40) & 255
      rgba[i + 1] = (x * 19 + y * 53 + 80) & 255
      rgba[i + 2] = (x * 71 + y * 29 + 120) & 255
      rgba[i + 3] = 255
    }
  }
  return encodePngDataUri(w, h, rgba)
}

function makeVec(x: number, prefix: string, count: number): DesignNode {
  const v = node('vector', x, 0, 40, 40)
  const vertices = Array.from({ length: count }, (_, i) => ({
    id: `${prefix}${i}`,
    x: i === 0 ? 0 : i === 1 ? 40 : i === 2 ? 40 : 0,
    y: i < 2 ? 0 : 40,
  }))
  const edges = vertices.map((vt, i) => ({
    id: `e${prefix}${i}`,
    from: vt.id,
    to: vertices[(i + 1) % count].id,
  }))
  v.network = { vertices, edges, fillRule: 'evenodd' }
  return v
}

describe('#7153 selection-properties repeat.pivot rebase and rotated/scaled group frameCropPatches', () => {
  test('resizeNodeDimension rebases repeat.pivot for anchor and constraint-pinned resizes', () => {
    const doc = blank('7153 repeat anchor')
    doc.schemaVersion = 15
    const r = node('rectangle', 100, 100, 40, 40)
    r.repeat = {
      count: 4,
      translation: { x: 50, y: 0 },
      pivot: { x: 120, y: 120 },
      rotation: Math.PI / 4,
      scale: { x: 1, y: 1 },
    }
    doc.nodes[r.id] = r
    doc.pages[0].children = [r.id]

    // Right-anchored width expansion shifts x from 100 -> 60 (dx = -40) and pivot.x from 120 -> 80.
    resizeNodeDimension(r, 'width', 80, doc, undefined, 1)
    expect(r.width).toBeCloseTo(80, 6)
    expect(r.transform[4]).toBeCloseTo(60, 6)
    expect(r.repeat.pivot.x).toBeCloseTo(80, 6)
    expect(r.repeat.pivot.y).toBeCloseTo(120, 6)

    // Center-anchored height expansion shifts y from 100 -> 80 (dy = -20) and pivot.y from 120 -> 100.
    resizeNodeDimension(r, 'height', 80, doc, undefined, 0.5)
    expect(r.height).toBeCloseTo(80, 6)
    expect(r.transform[5]).toBeCloseTo(80, 6)
    expect(r.repeat.pivot.x).toBeCloseTo(80, 6)
    expect(r.repeat.pivot.y).toBeCloseTo(100, 6)

    // Sketch pin end constraint also rebases repeat.pivot.
    resizeNodeDimension(r, 'width', 100, doc, undefined, { horizontal: 'end', vertical: 'start' })
    expect(r.transform[4]).toBeCloseTo(40, 6)
    expect(r.repeat.pivot.x).toBeCloseTo(60, 6)

    // Top-left anchor (0) keeps transform and pivot unchanged.
    resizeNodeDimension(r, 'width', 120, doc, undefined, 0)
    expect(r.transform[4]).toBeCloseTo(40, 6)
    expect(r.repeat.pivot.x).toBeCloseTo(60, 6)

    // Rotated rectangle resized with right anchor shifts repeat.pivot along rotated axis.
    const rot = node('rectangle', 100, 100, 40, 40)
    rot.transform = [0, 1, -1, 0, 100, 100]
    rot.repeat = {
      count: 3,
      translation: { x: 0, y: 50 },
      pivot: { x: 80, y: 120 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }
    doc.nodes[rot.id] = rot
    doc.pages[0].children.push(rot.id)
    resizeNodeDimension(rot, 'width', 80, doc, undefined, 1)
    expect(rot.transform[4]).toBeCloseTo(100, 6)
    expect(rot.transform[5]).toBeCloseTo(60, 6)
    expect(rot.repeat.pivot.x).toBeCloseTo(80, 6)
    expect(rot.repeat.pivot.y).toBeCloseTo(80, 6)
  })

  test('frameCropPatches updates frameScoped constraints inside rotated, scaled, and nested groups while stopping at nested frames', () => {
    const doc = blank('7153 rotated scaled group crop')
    const frame = node('frame', 0, 0, 300, 200)
    const rotGroup = node('group', 150, 50, 100, 100)
    rotGroup.transform = [0, 1, -1, 0, 150, 50]
    const deepRot = node('rectangle', 10, 10, 40, 40)
    deepRot.constraints = { horizontal: 'start', vertical: 'start', referenceWidth: 300, referenceHeight: 200, frameScoped: true }
    const localChild = node('rectangle', 50, 10, 20, 20)
    localChild.constraints = { horizontal: 'end', vertical: 'start', referenceWidth: 100, referenceHeight: 100 }
    const scaledNested = node('group', 0, 0, 50, 50)
    scaledNested.transform = [2, 0, 0, 0.5, 10, 10]
    const deepScaled = node('rectangle', 5, 5, 10, 10)
    deepScaled.constraints = { horizontal: 'end', vertical: 'end', referenceWidth: 300, referenceHeight: 200, frameScoped: true }
    const innerFrame = node('frame', 0, 0, 80, 60)
    const innerFrameChild = node('rectangle', 0, 0, 20, 20)
    innerFrameChild.constraints = { horizontal: 'start', vertical: 'start', referenceWidth: 80, referenceHeight: 60, frameScoped: true }
    innerFrame.children = [innerFrameChild.id]
    scaledNested.children = [deepScaled.id, innerFrame.id]
    rotGroup.children = [deepRot.id, localChild.id, scaledNested.id]
    frame.children = [rotGroup.id]
    for (const item of [frame, rotGroup, deepRot, localChild, scaledNested, deepScaled, innerFrame, innerFrameChild]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [frame.id]

    const patches = frameCropPatches(doc, frame.id, { width: 400, height: 250 })
    expect(patches[deepRot.id]?.constraints).toMatchObject({ referenceWidth: 400, referenceHeight: 250, frameScoped: true })
    expect(patches[deepScaled.id]?.constraints).toMatchObject({ referenceWidth: 400, referenceHeight: 250, frameScoped: true })
    expect(patches[localChild.id]).toBeUndefined()
    expect(patches[innerFrameChild.id]).toBeUndefined()
  })
})

describe('#7152 prototype-player-helpers singular scrollable ancestor and multi-hyperlink text', () => {
  test('nestedPrototypeLocalClip and planNestedScrollTo skip singular zero-scale scrollable ancestors without crashing', () => {
    const doc = blank('7152 singular scroll')
    doc.schemaVersion = 12
    const outer = node('frame', 0, 0, 200, 200)
    outer.prototypeOverflow = 'vertical'
    const singular = node('frame', 20, 20, 100, 100)
    singular.prototypeOverflow = 'vertical'
    singular.transform = [0, 0, 0, 1, 20, 20]
    const target = node('rectangle', 10, 180, 40, 40)
    target.transform = [0, 1, -1, 0, 10, 180]
    singular.children = [target.id]
    outer.children = [singular.id]
    for (const item of [outer, singular, target]) doc.nodes[item.id] = item
    doc.pages[0].children = [outer.id]

    const entries = scene(doc, doc.pages[0].id)
    const table = new Map(entries.map(e => [e.id, e]))
    const targetEntry = table.get(target.id)
    expect(targetEntry).toBeDefined()

    const clipRanges = new Map([
      [outer.id, { viewport: { width: 200, height: 200 } }],
      [singular.id, { viewport: { width: 100, height: 100 } }],
    ])
    expect(() => nestedPrototypeLocalClip(clipRanges, doc, table, targetEntry!)).not.toThrow()

    const scrollRanges = new Map([
      [outer.id, { offset: { x: 0, y: 0 }, max: { x: 0, y: 300 } }],
      [singular.id, { offset: { x: 0, y: 0 }, max: { x: 0, y: 200 } }],
    ])
    const plan = planNestedScrollTo(doc, doc.pages[0].id, scrollRanges, target.id)
    expect(plan.moves.has(singular.id)).toBe(false)
    expect(plan.moves.has(outer.id)).toBe(true)
  })

  test('collectTextLinkHotspots emits distinct non-overlapping hotspots for every hyperlink in one text node', () => {
    const doc = blank('7152 multi links')
    doc.schemaVersion = 4
    const screen = node('frame', 0, 0, 400, 200)
    const txt = node('text', 20, 30, 300, 40)
    txt.name = 'FooterLinks'
    txt.text = 'Visit Docs or Blog now'
    txt.textRuns = [
      { start: 6, end: 8, link: 'https://docs.example.com' },
      { start: 8, end: 10, link: 'https://docs.example.com' }, // touching same URL merges
      { start: 11, end: 13, link: 'javascript:alert(1)' }, // rejected by normalizeUrl
      { start: 14, end: 18, link: 'https://blog.example.com' },
    ]
    screen.children = [txt.id]
    doc.nodes = { [screen.id]: screen, [txt.id]: txt }
    doc.pages[0].children = [screen.id]
    const ed = makeEditor(doc)

    const entries = scene(ed.state.doc, ed.state.page)
    const table = new Map(entries.map(e => [e.id, e]))
    const links = collectTextLinkHotspots(
      ed.state.doc,
      entries,
      new Set([txt.id]),
      new Set(),
      new Set(),
      () => false,
      raw => (raw.startsWith('https://') ? raw : null),
    )

    expect(links.map(l => l.url)).toEqual(['https://docs.example.com', 'https://blog.example.com'])
    expect(links[0].key).not.toBe(links[1].key)
    expect(links[0].id).toBe(txt.id)
    expect(links[1].id).toBe(txt.id)
    expect(links[0].bounds.width).toBeGreaterThan(0)
    expect(links[1].bounds.width).toBeGreaterThan(0)
    expect(links[0].bounds.x + links[0].bounds.width).toBeLessThanOrEqual(links[1].bounds.x + 1e-6)

    const textEntry = table.get(txt.id)!
    const target0 = prototypeTextLinkTarget(ed.state.doc.nodes[txt.id], textEntry, links[0])
    const target1 = prototypeTextLinkTarget(ed.state.doc.nodes[txt.id], textEntry, links[1])
    expect(target0.entry.bounds.x).toBeLessThan(target1.entry.bounds.x)

    // Rotated multi-link text produces distinct world boxes and clips cleanly under nested scroll.
    const rotDoc = blank('7152 rotated multi-link')
    rotDoc.schemaVersion = 12
    const scrollBox = node('frame', 0, 0, 300, 300)
    scrollBox.prototypeOverflow = 'vertical'
    const rotTxt = node('text', 150, 20, 200, 40)
    rotTxt.transform = [0, 1, -1, 0, 150, 20]
    rotTxt.text = 'Open Docs and Blog'
    rotTxt.textRuns = [
      { start: 5, end: 9, link: 'https://docs.example.com' },
      { start: 14, end: 18, link: 'https://blog.example.com' },
    ]
    scrollBox.children = [rotTxt.id]
    rotDoc.nodes = { [scrollBox.id]: scrollBox, [rotTxt.id]: rotTxt }
    rotDoc.pages[0].children = [scrollBox.id]
    const rotEd = makeEditor(rotDoc)
    const rotEntries = scene(rotEd.state.doc, rotEd.state.page)
    const rotTable = new Map(rotEntries.map(e => [e.id, e]))
    const rotLinks = collectTextLinkHotspots(
      rotEd.state.doc,
      rotEntries,
      new Set([rotTxt.id]),
      new Set(),
      new Set(),
      () => false,
      u => u,
    )
    expect(rotLinks.map(l => l.url)).toEqual(['https://docs.example.com', 'https://blog.example.com'])
    expect(rotLinks[0].bounds.y).toBeLessThan(rotLinks[1].bounds.y)
    const rotTarget = prototypeTextLinkTarget(rotEd.state.doc.nodes[rotTxt.id], rotTable.get(rotTxt.id)!, rotLinks[1])
    const rotClip = nestedPrototypeLocalClip(
      new Map([[scrollBox.id, { viewport: { width: 300, height: 300 } }]]),
      rotEd.state.doc,
      rotTable,
      rotTarget.entry,
      rotTarget.localSize,
    )
    expect(rotClip).toMatch(/^polygon\(/)
  })
})

describe('#7151 property-clipboard cross-doc pattern source, repeat.pivot selective paste, and section layout guard', () => {
  test('copyProperties + cross-doc pasteProperties bundles and remaps pattern fill/stroke sources without leaking unrelated nodes', () => {
    const docA = blank('SourceA')
    docA.schemaVersion = 38
    const patSrc = node('rectangle', 0, 0, 20, 20)
    patSrc.name = 'Tile'
    patSrc.fills = [paint('#ee3322')]
    const unrelated = node('rectangle', 500, 500, 10, 10)
    unrelated.name = 'SecretUnrelated'
    const box = node('rectangle', 40, 0, 80, 80)
    box.fills = [{ ...paint('#ffffff'), kind: 'pattern', sourceNodeId: patSrc.id }]
    box.strokes = [{ ...stroke('#000000', 4), paint: { ...paint('#ffffff'), kind: 'pattern', sourceNodeId: patSrc.id } }]
    docA.nodes = { [patSrc.id]: patSrc, [unrelated.id]: unrelated, [box.id]: box }
    docA.pages[0].children = [patSrc.id, unrelated.id, box.id]

    const encoded = copyProperties(docA, box.id, 'all')
    expect(encoded).not.toContain(unrelated.id)
    expect(encoded).not.toContain('SecretUnrelated')
    const pkt = readProperties(encoded)

    const docB = blank('TargetB')
    docB.schemaVersion = 38
    const dstB = node('rectangle', 10, 10, 80, 80)
    docB.nodes = { [dstB.id]: dstB }
    docB.pages[0].children = [dstB.id]
    const edB = makeEditor(docB)

    const res = edB.change('跨文档粘贴属性', d => pasteProperties(d, [dstB.id], pkt))
    expect(res.status).toBe('committed')
    const afterDst = edB.state.doc.nodes[dstB.id]
    const fillSrcId = afterDst.fills[0].sourceNodeId
    const strokeSrcId = afterDst.strokes[0].paint.sourceNodeId
    expect(fillSrcId).toBeDefined()
    expect(fillSrcId).toBe(strokeSrcId)
    expect(fillSrcId).not.toBe(patSrc.id)
    expect(edB.state.doc.nodes[fillSrcId!]).toBeDefined()
    expect(edB.state.doc.nodes[fillSrcId!].visible).toBe(true)
    expect(() => validateDocument(edB.state.doc)).not.toThrow()

    // Selective fills-replace cross-doc also imports & remaps pattern source.
    const docC = blank('TargetC')
    docC.schemaVersion = 38
    const dstC = node('rectangle', 10, 10, 80, 80)
    docC.nodes = { [dstC.id]: dstC }
    docC.pages[0].children = [dstC.id]
    pasteSelectiveProperties(docC, [dstC.id], pkt, 'fills-replace')
    const selSrcId = docC.nodes[dstC.id].fills[0].sourceNodeId
    expect(selSrcId).toBeDefined()
    expect(docC.nodes[selSrcId!]).toBeDefined()
    expect(() => validateDocument(docC)).not.toThrow()

    // Crafted packet with extra unreferenced node still rejected by readProperties.
    const extraObj = JSON.parse(encoded.slice(PROPERTY_PREFIX.length)) as {
      format: string
      version: number
      kind: string
      document: DesignDocument
    }
    const stray = node('rectangle', 0, 0, 10, 10)
    extraObj.document.nodes[stray.id] = stray
    extraObj.document.pages[0].children.push(stray.id)
    expect(() => readProperties(PROPERTY_PREFIX + JSON.stringify(extraObj))).toThrow(/只能包含一个样式来源/)

    // Same-document paste reuses existing patSrc without creating an extra page.
    const sameDocTarget = node('rectangle', 140, 0, 60, 60)
    docA.nodes[sameDocTarget.id] = sameDocTarget
    docA.pages[0].children.push(sameDocTarget.id)
    const pagesBefore = docA.pages.length
    pasteProperties(docA, [sameDocTarget.id], pkt)
    expect(docA.nodes[sameDocTarget.id].fills[0].sourceNodeId).toBe(patSrc.id)
    expect(docA.pages.length).toBe(pagesBefore)

    // Crafted packet referencing missing sourceNodeId fails closed at both readProperties (#7751) and pasteProperties.
    const rawObj = JSON.parse(encoded.slice(PROPERTY_PREFIX.length)) as {
      format: string
      version: number
      kind: string
      document: DesignDocument
    }
    delete rawObj.document.nodes[patSrc.id]
    rawObj.document.pages[0].children = rawObj.document.pages[0].children.filter(id => id !== patSrc.id)
    expect(() => readProperties(PROPERTY_PREFIX + JSON.stringify(rawObj))).toThrow(/图层数据无效/)
    const danglingPacket = {
      ...pkt,
      document: rawObj.document,
      node: rawObj.document.nodes[pkt.node.id],
    }
    const docD = blank('TargetD')
    docD.schemaVersion = 38
    const dstD = node('rectangle', 0, 0, 40, 40)
    docD.nodes = { [dstD.id]: dstD }
    docD.pages[0].children = [dstD.id]
    expect(() => pasteProperties(docD, [dstD.id], danglingPacket)).toThrow(/图案填充引用的源图层不存在/)
    expect(docD.nodes[dstD.id].fills[0].sourceNodeId).toBeUndefined()

    // Shared paint style containing a pattern fill also imports & remaps sourceNodeId cross-doc.
    const docStyledA = blank('StyledPatternA')
    docStyledA.schemaVersion = 38
    const styleTile = node('rectangle', 0, 0, 16, 16)
    styleTile.fills = [paint('#00aa88')]
    docStyledA.designSystem = {
      ...emptySystem(),
      styles: {
        patStyle: {
          name: 'TilePattern',
          kind: 'paint',
          value: [{ ...paint('#ffffff'), kind: 'pattern', sourceNodeId: styleTile.id }],
        },
      },
    }
    const styledBox = node('rectangle', 30, 0, 60, 60)
    styledBox.styleRefs = { fills: 'patStyle' }
    styledBox.fills = [{ ...paint('#ffffff'), kind: 'pattern', sourceNodeId: styleTile.id }]
    docStyledA.nodes = { [styleTile.id]: styleTile, [styledBox.id]: styledBox }
    docStyledA.pages[0].children = [styleTile.id, styledBox.id]
    const styledPkt = readProperties(copyProperties(docStyledA, styledBox.id, 'fills'))
    const docStyledB = blank('StyledPatternB')
    docStyledB.schemaVersion = 38
    const dstStyledB = node('rectangle', 0, 0, 60, 60)
    docStyledB.nodes = { [dstStyledB.id]: dstStyledB }
    docStyledB.pages[0].children = [dstStyledB.id]
    pasteProperties(docStyledB, [dstStyledB.id], styledPkt)
    const mappedStyleId = docStyledB.nodes[dstStyledB.id].styleRefs?.fills
    expect(mappedStyleId).toBeDefined()
    const mappedStyle = docStyledB.designSystem?.styles[mappedStyleId!]
    const styleSrcId = mappedStyle?.kind === 'paint' && Array.isArray(mappedStyle.value)
      ? mappedStyle.value[0]?.sourceNodeId
      : undefined
    expect(styleSrcId).toBeDefined()
    expect(styleSrcId).not.toBe(styleTile.id)
    expect(docStyledB.nodes[styleSrcId!]).toBeDefined()
    expect(docStyledB.nodes[dstStyledB.id].fills[0].sourceNodeId).toBe(styleSrcId)
    expect(() => validateDocument(docStyledB)).not.toThrow()
  })

  test('pasteSelectiveProperties position and size rebase repeat.pivot', () => {
    const doc = blank('7151 repeat selective')
    doc.schemaVersion = 15
    const src = node('rectangle', 200, 150, 80, 60)
    const dst = node('rectangle', 10, 20, 40, 40)
    dst.repeat = {
      count: 4,
      translation: { x: 50, y: 0 },
      pivot: { x: 40, y: 40 },
      rotation: Math.PI / 4,
      scale: { x: 1, y: 1 },
    }
    doc.nodes = { [src.id]: src, [dst.id]: dst }
    doc.pages[0].children = [src.id, dst.id]
    const pkt = readProperties(copyProperties(doc, src.id, 'all'))

    // Position paste translates transform by (+190, +130) and shifts repeat.pivot by (+190, +130).
    pasteSelectiveProperties(doc, [dst.id], pkt, 'position')
    expect(dst.transform[4]).toBe(200)
    expect(dst.transform[5]).toBe(150)
    expect(dst.repeat.pivot).toEqual({ x: 230, y: 170 })

    // Size paste scales (40x40 -> 80x60, sx=2, sy=1.5) around node origin (200, 150):
    // offset (30, 20) scales to (60, 30) => pivot (260, 180), translation (100, 0).
    pasteSelectiveProperties(doc, [dst.id], pkt, 'size')
    expect(dst.width).toBe(80)
    expect(dst.height).toBe(60)
    expect(dst.repeat.pivot.x).toBeCloseTo(260, 6)
    expect(dst.repeat.pivot.y).toBeCloseTo(180, 6)
    expect(dst.repeat.translation.x).toBeCloseTo(100, 6)
    expect(() => validateDocument(doc)).not.toThrow()
  })

  test('pasteSelectiveProperties layout refuses writing AutoLayout onto sections and graphic frames', () => {
    const doc = blank('7151 section layout')
    doc.schemaVersion = 23
    const src = node('frame', 0, 0, 120, 80)
    src.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12 }
    const sec = node('section', 200, 0, 200, 200)
    const graphic = node('frame', 450, 0, 120, 120)
    graphic.graphic = true
    const regularFrame = node('frame', 600, 0, 120, 120)
    doc.nodes = { [src.id]: src, [sec.id]: sec, [graphic.id]: graphic, [regularFrame.id]: regularFrame }
    doc.pages[0].children = [src.id, sec.id, graphic.id, regularFrame.id]
    const pkt = readProperties(copyProperties(doc, src.id, 'all'))

    expect(() => pasteSelectiveProperties(doc, [sec.id], pkt, 'layout')).toThrow(/不支持粘贴此布局配置/)
    expect(sec.layout).toBeUndefined()
    expect(() => pasteSelectiveProperties(doc, [graphic.id], pkt, 'layout')).toThrow(/不支持粘贴此布局配置/)
    expect(graphic.layout).toBeUndefined()

    pasteSelectiveProperties(doc, [regularFrame.id], pkt, 'layout')
    expect(regularFrame.layout?.mode).toBe('horizontal')
    expect(() => validateDocument(doc)).not.toThrow()
  })
})

describe('#7150 duplicate-graph animated wrapper sizing and component-set width binding unbind', () => {
  test('duplicating an animated node in a CSS Grid or Auto Layout migrates sizing onto the motion wrapper', () => {
    const doc = blank('7150 animated grid dup')
    doc.schemaVersion = 38
    const grid = node('frame', 0, 0, 400, 240)
    grid.layout = { ...defaultLayout(), mode: 'grid', columns: 2, padding: [0, 0, 0, 0] }
    const card = node('rectangle', 0, 0, 400, 50)
    card.name = 'AnimCard'
    card.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed', columnSpan: 2, rowSpan: 1 }
    grid.children = [card.id]
    doc.nodes = { [grid.id]: grid, [card.id]: card }
    doc.pages[0].children = [grid.id]
    doc.animations = [createClip(doc, doc.pages[0].id, [card.id])]

    const ed = makeEditor(doc)
    ed.select([card.id])
    ed.duplicate()
    const wrapperId = ed.state.selection[0]
    const wrapper = ed.state.doc.nodes[wrapperId]
    expect(wrapper.kind).toBe('group')
    expect(wrapper.sizing).toMatchObject({ width: 'fill', height: 'fixed', columnSpan: 2, rowSpan: 1 })
    expect(wrapper.width).toBeCloseTo(400, 1)
    const inner = ed.state.doc.nodes[wrapper.children[0]]
    expect(inner.sizing?.width).toBe('fixed')
    expect(inner.sizing?.columnSpan).toBe(1)
  })

  test('duplicating a component-set variant unbinds parentNode.bindings.width when expanding width', () => {
    const doc = blank('7150 cs width binding')
    doc.schemaVersion = 6
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c = { name: 'C', modes: ['M'], defaultMode: 'M' }
    doc.designSystem.activeModes.c = 'M'
    doc.designSystem.variables.setWidth = { name: 'setWidth', kind: 'number', collection: 'c', values: { M: 160 } }
    doc.designSystem.variables.setHeight = { name: 'setHeight', kind: 'number', collection: 'c', values: { M: 100 } }
    const cs = node('frame', 0, 0, 160, 100)
    cs.componentSet = true
    cs.bindings = { width: 'setWidth', height: 'setHeight' }
    const v1 = node('frame', 20, 20, 120, 40)
    v1.name = 'State=Default'
    v1.component = { variants: { State: 'Default' }, properties: {} }
    cs.children = [v1.id]
    doc.nodes = { [cs.id]: cs, [v1.id]: v1 }
    doc.pages[0].children = [cs.id]

    const ed = makeEditor(doc)
    ed.select([v1.id])
    ed.duplicate()
    const csAfter = ed.state.doc.nodes[cs.id]
    expect(csAfter.width).toBeGreaterThan(160)
    expect(csAfter.bindings?.width).toBeUndefined()
    expect(csAfter.bindings?.height).toBe('setHeight')

    // When only `width` was bound, empty `bindings` object is cleanly deleted.
    const doc2 = blank('7150 cs width only')
    doc2.schemaVersion = 6
    doc2.designSystem = emptySystem()
    doc2.designSystem.collections.c = { name: 'C', modes: ['M'], defaultMode: 'M' }
    doc2.designSystem.activeModes.c = 'M'
    doc2.designSystem.variables.setWidth = { name: 'setWidth', kind: 'number', collection: 'c', values: { M: 160 } }
    const cs2 = node('frame', 0, 0, 160, 100)
    cs2.componentSet = true
    cs2.bindings = { width: 'setWidth' }
    const v2 = node('frame', 20, 20, 120, 40)
    v2.name = 'State=Default'
    v2.component = { variants: { State: 'Default' }, properties: {} }
    cs2.children = [v2.id]
    doc2.nodes = { [cs2.id]: cs2, [v2.id]: v2 }
    doc2.pages[0].children = [cs2.id]
    const ed2 = makeEditor(doc2)
    ed2.select([v2.id])
    ed2.duplicate()
    expect(ed2.state.doc.nodes[cs2.id].width).toBeGreaterThan(160)
    expect(ed2.state.doc.nodes[cs2.id].bindings).toBeUndefined()
  })
})

describe('#7149 CSS Grid track max clamp, track shrink child clamp, and Wrap deep negative lineGap handles', () => {
  test('resizeGridTrack enforces adjacent track max in both fixed and flex modes to conserve total width', () => {
    const fixedLayout = {
      ...defaultLayout(),
      mode: 'grid' as const,
      columns: 2,
      gridColumns: [
        { mode: 'fixed' as const, value: 150, min: 50, max: 250 },
        { mode: 'fixed' as const, value: 150, min: 50, max: 180 },
      ],
    }
    const nextFixed = resizeGridTrack(fixedLayout, 'col', 0, -80, [150, 150])
    expect(nextFixed.gridColumns?.map(t => (t.mode === 'hug' ? null : t.value))).toEqual([120, 180])

    const flexLayout = {
      ...defaultLayout(),
      mode: 'grid' as const,
      columns: 2,
      gridColumns: [
        { mode: 'flex' as const, value: 1, max: 250 },
        { mode: 'flex' as const, value: 1, max: 180 },
      ],
    }
    const nextFlex = resizeGridTrack(flexLayout, 'col', 0, -80, [150, 150])
    expect(nextFlex.gridColumns?.map(t => (t.mode === 'hug' ? null : t.value))).toEqual([0.8, 1.2])
  })

  test('shrinking grid columns or rows clamps child columnStart/columnSpan/rowStart/rowSpan', () => {
    const doc = blank('7149 shrink grid')
    doc.schemaVersion = 38
    const grid = node('frame', 0, 0, 300, 200)
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 3,
      padding: [0, 0, 0, 0],
      gridRows: [{ mode: 'fixed', value: 60 }, { mode: 'fixed', value: 60 }, { mode: 'fixed', value: 60 }],
    }
    const ch = node('rectangle', 0, 0, 50, 50)
    ch.sizing = { ...defaultSizing(), columnStart: 3, columnSpan: 1, rowStart: 3, rowSpan: 1 }
    const spanChild = node('rectangle', 0, 0, 50, 50)
    spanChild.sizing = { ...defaultSizing(), columnStart: 2, columnSpan: 2 }
    grid.children = [ch.id, spanChild.id]
    doc.nodes = { [grid.id]: grid, [ch.id]: ch, [spanChild.id]: spanChild }
    doc.pages[0].children = [grid.id]

    const ed = makeEditor(doc)
    ed.change('shrink col', d => {
      d.nodes[grid.id].layout = mutateGridTrackCount(d.nodes[grid.id].layout!, 'col', -1, 3)
    })
    expect(ed.state.doc.nodes[ch.id].sizing?.columnStart).toBe(2)
    expect(ed.state.doc.nodes[spanChild.id].sizing?.columnStart).toBe(2)
    expect(ed.state.doc.nodes[spanChild.id].sizing?.columnSpan).toBe(1)

    // Shrinking rows via LayoutPanel setLayoutProperties + clampGridChildrenToTrackCount clamps rowStart.
    ed.updateProperties([grid.id], (target, d) => {
      setLayoutProperties(target, { gridRows: [{ mode: 'fixed', value: 60 }, { mode: 'fixed', value: 60 }] }, false)
      clampGridChildrenToTrackCount(d, target.id, { clampCols: false, clampRows: true })
    }, 'shrink row')
    expect(ed.state.doc.nodes[ch.id].sizing?.rowStart).toBe(2)
  })

  test('layoutHandles emits forward-ordered lineGap handles for Wrap containers with deep negative lineGap', () => {
    // Case A: lineGap === -height (rows share identical y=0)
    const docEq = blank('7149 wrap equal-y')
    const fEq = node('frame', 0, 0, 150, 200)
    fEq.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true, gap: 10, lineGap: -40, padding: [0, 0, 0, 0] }
    const a1 = node('rectangle', 0, 0, 60, 40)
    const a2 = node('rectangle', 0, 0, 60, 40)
    const a3 = node('rectangle', 0, 0, 60, 40)
    fEq.children = [a1.id, a2.id, a3.id]
    docEq.nodes = { [fEq.id]: fEq, [a1.id]: a1, [a2.id]: a2, [a3.id]: a3 }
    docEq.pages[0].children = [fEq.id]
    const edEq = makeEditor(docEq)
    const handlesEq = layoutHandles(edEq.state.doc, fEq.id)
    const gapsEq = handlesEq.filter(h => h.property === 'gap')
    const lineGapsEq = handlesEq.filter(h => h.property === 'lineGap')
    expect(gapsEq).toHaveLength(1)
    expect(gapsEq[0].pair).toEqual([a1.id, a2.id])
    expect(lineGapsEq).toHaveLength(1)
    expect(lineGapsEq[0].pair).toEqual([a1.id, a3.id])
    expect(lineGapsEq[0].value).toBe(-40)

    // Case B: lineGap < -height (row 2 top is strictly above row 1 top)
    const docInv = blank('7149 wrap inverted-y')
    const fInv = node('frame', 0, 0, 150, 200)
    fInv.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true, gap: 10, lineGap: -50, padding: [0, 0, 0, 0] }
    const b1 = node('rectangle', 0, 0, 60, 40)
    const b2 = node('rectangle', 0, 0, 60, 40)
    const b3 = node('rectangle', 0, 0, 60, 40)
    fInv.children = [b1.id, b2.id, b3.id]
    docInv.nodes = { [fInv.id]: fInv, [b1.id]: b1, [b2.id]: b2, [b3.id]: b3 }
    docInv.pages[0].children = [fInv.id]
    const edInv = makeEditor(docInv)
    const handlesInv = layoutHandles(edInv.state.doc, fInv.id)
    const gapsInv = handlesInv.filter(h => h.property === 'gap')
    const lineGapsInv = handlesInv.filter(h => h.property === 'lineGap')
    expect(gapsInv).toHaveLength(1)
    expect(gapsInv[0].pair).toEqual([b1.id, b2.id])
    expect(lineGapsInv).toHaveLength(1)
    expect(lineGapsInv[0].pair).toEqual([b1.id, b3.id])
    expect(lineGapsInv[0].value).toBe(-50)

    // Case C: both deep negative gap and deep negative lineGap wrapping into 2 rows
    const docBoth = blank('7149 wrap neg both')
    const fBoth = node('frame', 0, 0, 75, 200)
    fBoth.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true, gap: -70, lineGap: -50, padding: [0, 0, 0, 0] }
    const c1 = node('rectangle', 0, 0, 60, 40)
    const c2 = node('rectangle', 0, 0, 60, 40)
    const c3 = node('rectangle', 0, 0, 60, 40)
    fBoth.children = [c1.id, c2.id, c3.id]
    docBoth.nodes = { [fBoth.id]: fBoth, [c1.id]: c1, [c2.id]: c2, [c3.id]: c3 }
    docBoth.pages[0].children = [fBoth.id]
    const edBoth = makeEditor(docBoth)
    const handlesBoth = layoutHandles(edBoth.state.doc, fBoth.id)
    const gapsBoth = handlesBoth.filter(h => h.property === 'gap')
    const lineGapsBoth = handlesBoth.filter(h => h.property === 'lineGap')
    expect(gapsBoth).toHaveLength(1)
    expect(gapsBoth[0].pair).toEqual([c1.id, c2.id])
    expect(lineGapsBoth.length).toBeGreaterThanOrEqual(1)
    expect(lineGapsBoth[0].pair?.[1]).toBe(c3.id)
  })
})

describe('#7148 vector-multi-edit mixed delete refs, commitVectorBranch guards, and scissors non-uniform scale', () => {
  test('deleteSelectedVectorVertices mixed remove+update cleans prototype, animation, connector, annotation, and pattern refs atomically', () => {
    const doc = blank('7148 mixed delete')
    doc.schemaVersion = 38
    const targetFrame = node('frame', 300, 0, 120, 120)
    targetFrame.fills = [{ ...paint('#ffffff'), kind: 'pattern', sourceNodeId: '' }]
    const vecA = makeVec(0, 'a', 3)
    const vecB = makeVec(100, 'b', 4)
    targetFrame.fills[0].sourceNodeId = vecA.id
    const conn = node('vector', 0, 0, 100, 10)
    conn.connector = {
      from: { point: { x: 20, y: 20 }, nodeId: vecA.id, anchor: { x: 0.5, y: 0.5 } },
      to: { point: { x: 360, y: 60 }, nodeId: targetFrame.id, anchor: { x: 0.5, y: 0.5 } },
      style: 'straight',
    }
    doc.nodes = { [targetFrame.id]: targetFrame, [vecA.id]: vecA, [vecB.id]: vecB, [conn.id]: conn }
    doc.pages[0].children = [targetFrame.id, vecA.id, vecB.id, conn.id]
    doc.prototype = {
      interactions: {
        [vecA.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: targetFrame.id }] }],
        [targetFrame.id]: [{ trigger: 'click', actions: [{ kind: 'set-visibility', target: vecA.id, value: false }] }],
      },
    }
    doc.animations = [createClip(doc, doc.pages[0].id, [vecA.id])]
    doc.reviews = [{
      id: '22222222-2222-4222-8222-222222222222',
      pageId: doc.pages[0].id,
      nodeId: vecA.id,
      kind: 'annotation',
      position: { x: 10, y: 10 },
      resolved: false,
      messages: [{ id: '33333333-3333-4333-8333-333333333333', author: 'A', text: 'note', createdAt: 1 }],
    }]

    const ed = makeEditor(doc)
    const beforeDoc = ed.state.doc
    ed.select([vecA.id, vecB.id])
    ed.set({
      tool: 'vector',
      editingVertex: vectorVertexKey(vecA.id, 'a0'),
      editingVertices: [
        vectorVertexKey(vecA.id, 'a0'),
        vectorVertexKey(vecA.id, 'a1'),
        vectorVertexKey(vecA.id, 'a2'),
        vectorVertexKey(vecB.id, 'b0'),
      ],
    })
    deleteSelectedVectorVertices(ed, 'figma', () => ed.remove())

    expect(ed.state.doc.nodes[vecA.id]).toBeUndefined()
    expect(ed.state.doc.nodes[vecB.id]?.network?.vertices).toHaveLength(3)
    expect(ed.state.doc.prototype?.interactions[vecA.id]).toBeUndefined()
    expect(ed.state.doc.prototype?.interactions[targetFrame.id]).toBeUndefined()
    expect(ed.state.doc.nodes[conn.id]?.connector?.from.nodeId).toBeUndefined()
    expect(ed.state.doc.reviews ?? []).toHaveLength(0)
    expect(ed.state.doc.nodes[targetFrame.id]?.fills[0].kind).toBe('solid')
    expect(() => validateDocument(ed.state.doc)).not.toThrow()

    ed.undo()
    expect(ed.state.doc).toEqual(beforeDoc)
  })

  test('commitVectorBranch rejects Sketch hotspots, locked-ancestor shapes, and instance-derived children', () => {
    const doc = blank('7148 branch guards')
    doc.schemaVersion = 24
    const hs = node('rectangle', 0, 0, 80, 40)
    authorSketchHotspot(doc, hs)
    const lockedGrp = node('group', 120, 0, 80, 40)
    lockedGrp.locked = true
    const lockedChild = node('rectangle', 0, 0, 60, 30)
    lockedGrp.children = [lockedChild.id]
    const master = node('frame', 240, 0, 80, 40)
    const masterRect = node('rectangle', 0, 0, 40, 40)
    master.children = [masterRect.id]
    doc.nodes = { [hs.id]: hs, [lockedGrp.id]: lockedGrp, [lockedChild.id]: lockedChild, [master.id]: master, [masterRect.id]: masterRect }
    doc.pages[0].children = [hs.id, lockedGrp.id, master.id]

    const ed = makeEditor(doc)
    ed.select([master.id])
    ed.createComponent()
    const compId = ed.state.selection[0]
    ed.insertComponent(compId)
    const instId = ed.state.selection[0]
    const instChild = Object.values(ed.state.doc.nodes).find(n => n.instanceOrigin?.owner === instId && n.kind === 'rectangle')!

    const hsVertex = editablePointNetwork(ed.state.doc.nodes[hs.id], false).vertices[0].id
    ed.select([hs.id])
    ed.set({ tool: 'vector' })
    expect(commitVectorBranch(ed, hs.id, hsVertex, { x: 100, y: 100 }, false)).toBe(false)
    expect(ed.state.doc.nodes[hs.id].kind).toBe('rectangle')
    expect(isSketchHotspot(ed.state.doc, ed.state.doc.nodes[hs.id])).toBe(true)

    const lcVertex = editablePointNetwork(ed.state.doc.nodes[lockedChild.id], false).vertices[0].id
    ed.select([lockedChild.id])
    ed.set({ tool: 'vector' })
    expect(commitVectorBranch(ed, lockedChild.id, lcVertex, { x: 200, y: 100 }, false)).toBe(false)
    expect(ed.state.doc.nodes[lockedChild.id].kind).toBe('rectangle')

    const icVertex = editablePointNetwork(instChild, false).vertices[0].id
    ed.select([instChild.id])
    ed.set({ tool: 'vector' })
    expect(commitVectorBranch(ed, instChild.id, icVertex, { x: 300, y: 100 }, false)).toBe(false)
    expect(ed.state.doc.nodes[instChild.id].kind).toBe('rectangle')
  })

  test('findScissorsHoverSegment uses true world Euclidean distance under non-uniform scale', () => {
    const vec = node('vector', 0, 0, 20, 100)
    vec.network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 20, y: 0 },
        { id: 'v2', x: 20, y: 100 },
        { id: 'v3', x: 0, y: 100 },
      ],
      edges: [
        { id: 'eTop', from: 'v0', to: 'v1' },
        { id: 'eRight', from: 'v1', to: 'v2' },
        { id: 'eBot', from: 'v2', to: 'v3' },
        { id: 'eLeft', from: 'v3', to: 'v0' },
      ],
      fillRule: 'evenodd',
    }
    const matrix: Matrix = [10, 0, 0, 1, 0, 0]

    // 3px from top edge (world width 200) must hit eTop.
    const hitTop = findScissorsHoverSegment(vec, matrix, { x: 100, y: 3 }, 1)
    expect(hitTop?.edgeId).toBe('eTop')
    expect(hitTop?.cutPointWorld.x).toBeCloseTo(100, 3)
    expect(hitTop?.cutPointWorld.y).toBeCloseTo(0, 3)

    // Near top-right corner: 3px from top edge, 25px from right edge must STILL pick eTop (not local-nearest eRight).
    const hitCornerTop = findScissorsHoverSegment(vec, matrix, { x: 175, y: 3 }, 1)
    expect(hitCornerTop?.edgeId).toBe('eTop')

    // 14px from right edge exceeds 8px tolerance and must return null.
    expect(findScissorsHoverSegment(vec, matrix, { x: 186, y: 50 }, 1)).toBeNull()

    // 5px from right edge must hit eRight.
    const hitRight = findScissorsHoverSegment(vec, matrix, { x: 195, y: 50 }, 1)
    expect(hitRight?.edgeId).toBe('eRight')
  })
})

describe('#7147 sketch-image-commands instance reduction, shared style override/unbind, ancestor lock, and relative sizing', () => {
  test('analyzeImageSizeReduction ignores instanceOrigin copies for storage count and selection scope while protecting scaled instances', async () => {
    const bigPng = makeRgbaPng(200, 200)
    const doc = blank('7147 master instance reduce')
    const master = node('frame', 0, 0, 40, 40)
    master.name = 'AvatarMaster'
    const photo = node('rectangle', 0, 0, 40, 40)
    photo.name = 'Photo'
    photo.fills = [{ ...paint('#ffffff'), kind: 'image', image: bigPng, fit: 'cover' }]
    master.children = [photo.id]
    doc.nodes = { [master.id]: master, [photo.id]: photo }
    doc.pages[0].children = [master.id]

    const ed = makeEditor(doc)
    ed.select([master.id])
    ed.createComponent()
    const compId = ed.state.selection[0]
    ed.insertComponent(compId)
    const instId = ed.state.selection[0]

    // Selection-scope reduction on master photo succeeds even with active instance.
    const selPlan = await analyzeImageSizeReduction(ed.state.doc, [photo.id], 2)
    expect(selPlan.items).toHaveLength(1)
    expect(selPlan.items[0].references).toBe(1)
    expect(selPlan.items[0].nodeIds).toEqual([photo.id])
    expect(selPlan.items[0].beforeBytes).toBe(dataUriByteLength(bigPng))

    // Document-scope reduction reports exact 1 storage copy, not 2x.
    const docPlan = await analyzeImageSizeReduction(ed.state.doc, undefined, 2)
    expect(docPlan.items).toHaveLength(1)
    expect(docPlan.items[0].references).toBe(1)
    expect(docPlan.items[0].nodeIds).toEqual([photo.id])
    expect(docPlan.items[0].beforeBytes).toBe(dataUriByteLength(bigPng))

    // Applying selection reduction shrinks master and propagates reduced bitmap to derived instance child.
    expect(applyImageSizeReduction(
      ed,
      selPlan,
      ed.state.doc,
      ed.sessionGeneration,
      ed.state.version,
      [photo.id],
    )).toBe(true)
    const reducedUri = selPlan.items[0].reducedUri
    expect(ed.state.doc.nodes[photo.id].fills[0].image).toBe(reducedUri)
    const derived = Object.values(ed.state.doc.nodes).find(n => n.instanceOrigin?.owner === instId && n.kind === 'rectangle')
    expect(derived?.fills[0].image).toBe(reducedUri)

    // Undo and scale instance 3x (120x120 -> requires 240px >= 200px): protects master from over-downsampling.
    ed.undo()
    ed.update([instId], n => { n.transform = [3, 0, 0, 3, 100, 0] }, 'scale 3x')
    const protectedPlan = await analyzeImageSizeReduction(ed.state.doc, [photo.id], 2)
    expect(protectedPlan.items).toHaveLength(0)
  })

  test('replaceImageLayerSource and trimImageTransparency unbind or override shared fill styles, enforce ancestor lock, and fix relative sizing', async () => {
    const halfPng = makeRgbaPng(40, 40, { w: 20, h: 20 })
    const altPng = makeRgbaPng(16, 16)
    const doc = blank('7147 style lock relative')
    doc.schemaVersion = 29
    doc.designSystem = {
      ...emptySystem(),
      styles: {
        brand: {
          name: 'BrandPhoto',
          kind: 'paint',
          value: [{ ...paint('#ffffff'), kind: 'image', image: halfPng, fit: 'stretch' }],
        },
      },
    }
    const imgFigma = node('rectangle', 0, 0, 40, 40)
    imgFigma.styleRefs = { fills: 'brand' }
    imgFigma.fills = [{ ...paint('#ffffff'), kind: 'image', image: halfPng, fit: 'stretch' }]
    const imgSketchTrim = node('rectangle', 60, 0, 40, 40)
    imgSketchTrim.styleRefs = { fills: 'brand' }
    imgSketchTrim.fills = [{ ...paint('#ffffff'), kind: 'image', image: halfPng, fit: 'stretch' }]
    const lockGrp = node('group', 120, 0, 40, 40)
    lockGrp.locked = true
    const lockImg = node('rectangle', 0, 0, 40, 40)
    lockImg.fills = [{ ...paint('#ffffff'), kind: 'image', image: halfPng, fit: 'stretch' }]
    lockGrp.children = [lockImg.id]
    const stack = node('frame', 200, 0, 200, 40)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', padding: [0, 0, 0, 0] }
    const relImg = node('rectangle', 0, 0, 200, 40)
    relImg.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 1 }
    relImg.fills = [{ ...paint('#ffffff'), kind: 'image', image: halfPng, fit: 'stretch' }]
    stack.children = [relImg.id]
    for (const item of [imgFigma, imgSketchTrim, lockGrp, lockImg, stack, relImg]) doc.nodes[item.id] = item
    doc.pages[0].children = [imgFigma.id, imgSketchTrim.id, lockGrp.id, stack.id]

    const ed = makeEditor(doc)

    // 1. Figma mode: replaceImageLayerSource unbinds styleRefs.fills so replacement persists.
    interfacePreference.set({ uiMode: 'figma' })
    expect(replaceImageLayerSource(ed, imgFigma.id, altPng)).toBe(true)
    expect(ed.state.doc.nodes[imgFigma.id].fills[0].image).toBe(altPng)
    expect(ed.state.doc.nodes[imgFigma.id].styleRefs?.fills).toBeUndefined()

    // 2. Sketch mode: trimImageTransparency marks sketchLayerStyleOverridden so cropped bitmap is NOT reverted by shared style.
    interfacePreference.set({ uiMode: 'sketch' })
    ed.select([imgSketchTrim.id])
    const trimRes = await trimImageTransparency(ed)
    expect(trimRes.status).toBe('trimmed')
    const trimmedNode = ed.state.doc.nodes[imgSketchTrim.id]
    expect(trimmedNode.width).toBeCloseTo(20, 4)
    expect(trimmedNode.height).toBeCloseTo(20, 4)
    expect(trimmedNode.sketchLayerStyleOverridden).toBe(true)
    const trimmedDecoded = await decodeEmbeddedRasterRgba(trimmedNode.fills[0].image!)
    expect(trimmedDecoded?.width).toBe(20)
    expect(trimmedDecoded?.height).toBe(20)

    // 3. Ancestor-locked image cannot be replaced.
    expect(replaceImageLayerSource(ed, lockImg.id, altPng)).toBe(false)
    expect(ed.state.doc.nodes[lockImg.id].fills[0].image).toBe(halfPng)

    // 4. Relative sizing switches to fixed and drops widthRatio so stack layout does not stretch trimmed image back.
    ed.select([relImg.id])
    const relTrim = await trimImageTransparency(ed)
    expect(relTrim.status).toBe('trimmed')
    const relAfter = ed.state.doc.nodes[relImg.id]
    expect(relAfter.sizing?.width).toBe('fixed')
    expect(relAfter.sizing?.widthRatio).toBeUndefined()
    expect(relAfter.width).toBeCloseTo(100, 4)
    expect(relAfter.height).toBeCloseTo(20, 4)
  })
})
