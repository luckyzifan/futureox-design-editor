import { parseDocumentJson } from './document-compact-json'
import {expect, test} from 'vitest'
import {gamutBorders, gamutId as id} from '../scripts/sketch-gamut-borders-fixture'
import {pdfVectorIssues} from './export-metadata'
import {import_sketch_json} from './generated/design-kernel/design_kernel'
import {stroke, validateDocument, type DesignNode} from './model'
import {svgGradientOption} from './svg-perceptual'

const input = (space: 1|2, radius = 0) =>
  validateDocument(parseDocumentJson(import_sketch_json(gamutBorders(space, radius))).document)
const selected = (n: number) => ({kind:'selection' as const, nodeIds:[id(n)]})

test.each([0,8])('gradient border PDF eligibility for corner radius %i leaves SVG rules intact', radius=>{
  for (const space of [1,2] as const) {
    const doc = input(space, radius)
    expect(pdfVectorIssues(doc,id(2),selected(3))).toEqual([])
    expect(svgGradientOption(doc,id(3))).toBe('blocked')
    expect(pdfVectorIssues(doc,id(2),selected(3),true)).toContain('Sketch gradient interpolation')
    doc.nodes[id(3)].opacity = 0.5
    expect(pdfVectorIssues(doc,id(2),selected(3))).toContain('渐变描边')
    expect(pdfVectorIssues(doc,id(2),selected(10))).toEqual([])
  }
})

test('unverified P3 borders and extended values still disable vector export',()=>{
  const changes: ((n: DesignNode) => void)[] = [
    n=>{n.opacity=0.5}, n=>{n.mask=true}, n=>{n.strokes.push(stroke())},
    n=>{n.strokes[0].sideWeights=[1,2,3,4]}, n=>{n.strokes[0].dash='3 4'},
    n=>{n.radii[1]=2}, n=>{n.smoothing=0.2}, n=>{n.kind='ellipse'},
    n=>{n.fills[0].blend='multiply'}, n=>{n.strokes[0].paint.kind='angular'},
    n=>{n.strokes[0].paint.stops[1].color='color(display-p3 1.25 0 0)'},
  ]
  for (const change of changes) {
    const doc = input(2)
    change(doc.nodes[id(13)])
    expect(pdfVectorIssues(doc,id(2),selected(3))).not.toEqual([])
  }
})
