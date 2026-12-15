import { describe, expect, test } from 'vitest'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { blank, effect, node, paint, validateDocument } from './model'
import { shadowWorldOffset, shadowLocalOffset, shadowLayerOffset, shadowEffectOffset, shadowFilterOffset } from './shadow-offset'
import { isLocalVideoData } from './local-video-fill'
import { bytesToBase64 } from './shared/encoding'
import { importWebClipperIr, WEB_CLIPPER_IR_VERSION } from './import-web-ir'
import { penHandleMove, penPointerDown, type PenDraft } from './pen-geometry'

function videoData(brand: string) {
  const header = new Uint8Array(24)
  new DataView(header.buffer).setUint32(0, 24)
  header.set(new TextEncoder().encode('ftyp'), 4)
  header.set(new TextEncoder().encode(brand.slice(0, 4)), 8)
  return `data:video/mp4;base64,${bytesToBase64(header)}`
}

function videoDocument(video: string) {
  const doc = blank('video')
  doc.schemaVersion = 34
  const shape = node('rectangle', 0, 0, 40, 40)
  shape.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'data:image/png;base64,iVBORw0KGgo=', video, fit: 'cover' }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children.push(shape.id)
  return doc
}

describe('removed-issue regressions (#2830-#2850)', () => {
  test('video fills validate the ftyp brand instead of accepting every ftyp box', () => {
    expect(isLocalVideoData(videoData('isom'))).toBe(true)
    expect(isLocalVideoData(videoData('heic'))).toBe(false)
    expect(isLocalVideoData(videoData('M4A '))).toBe(false)
    expect(isLocalVideoData(videoData('qt  '))).toBe(false)
    expect(() => validate_document_json(JSON.stringify(videoDocument(videoData('heic'))))).toThrow()
    expect(() => validate_document_json(JSON.stringify(videoDocument(videoData('isom'))))).not.toThrow()
  })

  test('shadows keep a world-space light direction under rotation and flips', () => {
    const rotation: [number, number, number, number, number, number] = [0, 1, -1, 0, 10, 20]
    expect(shadowWorldOffset([1, 0, 0, 1, 5, 5], 0, 20)).toEqual({ x: 0, y: 20 })
    expect(shadowWorldOffset(rotation, 0, 20)).toEqual({ x: 0, y: 20 })
    expect(shadowWorldOffset([-1, 0, 0, 1, 50, 0], 20, 0)).toEqual({ x: 20, y: 0 })
    expect(shadowLocalOffset([0, 1, -1, 0, 10, 20], 0, 20)).toEqual({ x: 20, y: 0 })
    expect(shadowLayerOffset([0, 1, -1, 0, 10, 20], 0, 20)).toEqual({ x: -20, y: 0 })
  })

  test('only native Sketch outer shadows rotate their offset with the layer', () => {
    const rotation: [number, number, number, number, number, number] = [0, 1, -1, 0, 10, 20]
    // A local .fd knockout shadow keeps the canvas-space light direction.
    expect(shadowEffectOffset(rotation, { x: 8, y: 3 })).toEqual({ x: 8, y: 3 })
    expect(shadowFilterOffset(rotation, { x: 8, y: 3 })).toEqual({ x: 3, y: -8 })
    // The native Sketch outer shadow follows the layer it was imported with.
    expect(shadowEffectOffset(rotation, { x: 8, y: 3, sketchShadowOffset: true })).toEqual({ x: -3, y: 8 })
    expect(shadowFilterOffset(rotation, { x: 8, y: 3, sketchShadowOffset: true })).toEqual({ x: 8, y: 3 })
  })

  test('sketchShadowOffset is admitted only on shadow effects', () => {
    const doc = blank('sketch-shadow-flag')
    const shape = node('rectangle')
    shape.effects = [{ ...effect('shadow'), sketchShadowOffset: true }]
    doc.nodes[shape.id] = shape
    doc.pages[0].children.push(shape.id)
    expect(() => validateDocument(doc)).not.toThrow()
    shape.effects = [{ ...effect('blur'), sketchShadowOffset: true }]
    expect(() => validateDocument(doc)).toThrow()
  })

  test('a future schema version reports a version error, not the document memory limit', () => {
    const doc = blank('future')
    doc.schemaVersion = 60 as typeof doc.schemaVersion
    expect(() => validate_document_json(JSON.stringify(doc))).toThrow(/newer/i)
  })

  test('a null/sparse node fails with a structured layer error instead of a TypeError', () => {
    const doc = blank('broken')
    doc.nodes['broken-node'] = null as unknown as ReturnType<typeof node>
    expect(() => validateDocument(doc)).toThrow(/图层数据无效/)
    const sparse = blank('sparse')
    sparse.schemaVersion = 1
    sparse.nodes['sparse-node'] = { id: 'sparse-node', kind: 'rectangle', width: 100, height: 100 } as ReturnType<typeof node>
    expect(() => validateDocument(sparse)).toThrow()
  })

  test('Web IR rejects a corrupt image payload before it reaches the renderer', () => {
    expect(() => importWebClipperIr({
      version: WEB_CLIPPER_IR_VERSION,
      root: {
        type: 'RECTANGLE', x: 0, y: 0, width: 10, height: 10,
        fills: [{ type: 'IMAGE', dataUri: 'data:image/png;base64,AAAA' }],
      },
    })).toThrow(/signature|base64/)
  })

  test('placing a new straight point clears the previous outgoing bezier handle', () => {
    let draft: PenDraft = {
      network: { vertices: [], edges: [], fillRule: 'evenodd' }, last: null, first: null, closed: false,
    }
    const first = penPointerDown(draft, { x: 100, y: 100 }, false, 4)
    draft = penHandleMove(first.draft, first.dragVertex!, { x: 100, y: 100 }, { x: 160, y: 100 }, false, false, 2)
    const second = penPointerDown(draft, { x: 250, y: 200 }, false, 4)
    expect(second.draft.outgoing).toBeUndefined()
    const third = penPointerDown(second.draft, { x: 400, y: 200 }, false, 4)
    const edge = third.draft.network.edges.find(edge => edge.from === second.draft.last)
    expect(edge?.c1).toBeUndefined()
  })
})
