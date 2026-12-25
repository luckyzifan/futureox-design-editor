import { expect, test } from 'vitest'
import { unzipSync, strFromU8, zipSync, strToU8 } from 'fflate'
import { export_fig_relaxed_report_json, export_fig_report_json } from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { pathNetwork } from './path-network'
import { pose } from './animation'
import { defaultVectorBrush } from './vector-brush'

function motionDoc() {
  const doc = blank('5860 motion')
  doc.schemaVersion = 40
  const box = node('rectangle', 10, 20, 100, 60)
  box.name = 'Motion box'
  box.fills = [paint('#ff0000')]
  doc.nodes = { [box.id]: box }
  doc.pages[0].children = [box.id]
  const basePose = pose(box)
  const at = (x: number, opacity: number) => ({
    ...basePose,
    transform: [1, 0, 0, 1, x, 20] as typeof basePose.transform,
    opacity,
    fills: [paint('#ff0000')],
  })
  doc.animations = [{
    id: 'intro', name: 'Intro clip', pageId: doc.pages[0].id,
    durationMs: 1200, delayMs: 100, repeat: 'loop',
    tracks: [{
      nodeId: box.id, rotationTurns: 0,
      keyframes: [
        { timeMs: 0, value: at(10, 1), easing: { kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 } },
        { timeMs: 1200, value: at(50, 0.5), easing: { kind: 'linear' } },
      ],
    }],
    motionBlur: { enabled: true, shutterAngle: 180, samples: 4 },
  }]
  validateDocument(doc)
  return { doc, box }
}

test('#5860 Futureox .fig retains animation tracks in meta and restores remapped IDs', () => {
  const { doc, box } = motionDoc()
  const [bytes, , notes] = export_fig_report_json(JSON.stringify(doc), undefined, undefined) as [Uint8Array, string[], string[]]
  const files = unzipSync(bytes)
  const meta = JSON.parse(strFromU8(files['meta.json']))
  expect(meta.generator).toBe('futureox-design')
  expect(meta.futureox_animations).toMatchObject({ version: 1 })
  expect(meta.futureox_animations.clips).toHaveLength(1)
  expect(meta.futureox_animations.clips[0].pageId).toMatch(/^\d+:\d+$/)
  expect(meta.futureox_animations.clips[0].tracks[0].nodeId).toMatch(/^\d+:\d+$/)
  expect(notes).toContain('document-animation-tracks-not-expressible-in-fig')

  const reopened = validateDocument(importFig(bytes).document) as DesignDocument
  expect(reopened.schemaVersion).toBeGreaterThanOrEqual(4)
  expect(reopened.animations).toHaveLength(1)
  const clip = reopened.animations![0]
  expect(clip).toMatchObject({
    id: 'intro', name: 'Intro clip', durationMs: 1200, delayMs: 100, repeat: 'loop',
    motionBlur: { enabled: true, shutterAngle: 180, samples: 4 },
  })
  const track = clip.tracks[0]
  const target = Object.values(reopened.nodes).find(item => item.name === 'Motion box')
  expect(target?.id).toBeTruthy()
  expect(track.nodeId).toBe(target!.id)
  expect(track.nodeId).not.toBe(box.id)
  expect(track.keyframes).toHaveLength(2)
  expect(track.keyframes[0].easing).toEqual({ kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 })
  expect(track.keyframes[1].value.transform).toEqual([1, 0, 0, 1, 50, 20])
  expect(track.keyframes[1].value.opacity).toBe(0.5)
  expect(clip.pageId).toBe(reopened.pages[0].id)

  const [relaxed] = export_fig_relaxed_report_json(JSON.stringify(reopened), undefined, undefined) as [Uint8Array, string[], string[], string[]]
  const second = validateDocument(importFig(relaxed).document) as DesignDocument
  const secondTarget = Object.values(second.nodes).find(item => item.name === 'Motion box')!.id
  expect(second.animations?.[0].tracks[0].nodeId).toBe(secondTarget)
})

test('#5860 foreign or malformed animation retention is ignored fail-closed', () => {
  const { doc } = motionDoc()
  const [bytes] = export_fig_report_json(JSON.stringify(doc), undefined, undefined) as [Uint8Array, string[], string[]]
  const files = unzipSync(bytes)
  for (const edit of [
    (meta: any) => { meta.generator = 'external' },
    (meta: any) => { meta.futureox_animations.version = 999 },
    (meta: any) => { meta.futureox_animations.clips[0].tracks[0].nodeId = '999:999' },
  ]) {
    const meta = JSON.parse(strFromU8(files['meta.json']))
    edit(meta)
    const changed = { ...files, 'meta.json': strToU8(JSON.stringify(meta)) }
    const reopened = validateDocument(importFig(zipSync(changed)).document) as DesignDocument
    expect(reopened.animations ?? []).toEqual([])
  }
})

test('#5860 authored vector brushes and path text strict .fig roundtrip natively', () => {
  const doc = blank('5860 draw')
  doc.schemaVersion = 43
  const text = node('text', 0, 0, 100, 24)
  text.name = 'Path label'
  text.text = 'Hello path'
  text.textPath = {
    network: pathNetwork('M0 0L100 0'), offset: 0, normal: 0, reverse: false,
  }
  const brush = node('vector', 140, 0, 80, 24)
  brush.name = 'Editable brush'
  brush.fills = [paint('#2244aa')]
  brush.network = pathNetwork('M0 12L80 12')
  brush.vectorBrush = { ...defaultVectorBrush(pathNetwork('M-2 -2L2 -2L2 2L-2 2Z')), mode: 'stretch', direction: 'backward', width: 6, seed: 7 }
  doc.nodes = { [text.id]: text, [brush.id]: brush }
  doc.pages[0].children = [text.id, brush.id]
  validateDocument(doc)
  const [bytes, , , discarded] = export_fig_relaxed_report_json(JSON.stringify(doc), undefined, undefined) as [Uint8Array, string[], string[], string[]]
  expect(discarded).not.toContain('discarded-text-path')
  expect(discarded).not.toContain('discarded-vector-brush')
  const reopened = validateDocument(importFig(bytes).document) as DesignDocument
  const byName = (name: string) => Object.values(reopened.nodes).find(item => item.name === name)!
  expect(byName('Path label').textPath).toMatchObject({ normal: 0, offset: 0 })
  expect(byName('Editable brush').vectorBrush).toMatchObject({
    mode: 'stretch', direction: 'backward', width: 6, seed: 7, followTangent: true,
  })
  expect(byName('Editable brush').fills[0].color).toMatch(/#2244aa|color\(srgb/)
  const nonzero = structuredClone(doc)
  nonzero.nodes[text.id].textPath!.normal = 4
  expect(() => export_fig_report_json(JSON.stringify(nonzero), undefined, undefined)).toThrow(/path text/)
  const [, , , offsetDiscarded] = export_fig_relaxed_report_json(JSON.stringify(nonzero), undefined, undefined) as [Uint8Array, string[], string[], string[]]
  expect(offsetDiscarded).toContain('discarded-text-path')
})
