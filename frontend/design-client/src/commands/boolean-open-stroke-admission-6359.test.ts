import { expect, test } from 'vitest'
import { blank, node, stroke, uid, type DesignNode } from '../model'
import { interfacePreference } from '../interface-preference'
import { setSketchNodeBinding } from '../sketch-node-bindings'
import { prepareBooleanCreate } from './boolean-command'

function openPath(x: number): DesignNode {
  const n = node('vector', x, 0, 20, 20)
  const a = uid(), b = uid(), c = uid()
  n.network = { vertices: [{ id: a, x: 0, y: 0 }, { id: b, x: 0, y: 20 }, { id: c, x: 20, y: 20 }], edges: [{ id: uid(), from: a, to: b }, { id: uid(), from: b, to: c }], fillRule: 'nonzero' }
  n.fills = []; n.strokes = [stroke('#1966ff', 2)]
  return n
}

for (const mode of ['figma', 'sketch'] as const) for (const operation of ['union', 'exclude', 'intersect'] as const) {
  test(`${mode} ${operation}: imported open-stroke operands retain wrapper stroke rather than promoting it to fill (#6359)`, () => {
    const prior = interfacePreference.getSnapshot()
    interfacePreference.set({ uiMode: mode })
    try {
      const doc = blank('Two imported open paths'); doc.schemaVersion = 4
      const a = openPath(0), b = openPath(80)
      b.strokes = structuredClone(a.strokes)
      doc.nodes = { [a.id]: a, [b.id]: b }; doc.pages[0].children = [a.id, b.id]
      setSketchNodeBinding(doc, a, 'sketchOpenPath', 'true')
      setSketchNodeBinding(doc, b, 'sketchOpenPath', 'true')
      const plan = prepareBooleanCreate(doc, [a.id, b.id], { operation }, { fresh: true }, 'existing-fill')
      expect(plan.wrapper.fills).toEqual([])
      expect(plan.wrapper.strokes).toHaveLength(1)
      expect(plan.wrapper.strokes[0]).toMatchObject({ width: 2, paint: { color: '#1966ff' } })
    } finally { interfacePreference.set(prior) }
  })
}

for (const mode of ['figma', 'sketch'] as const) {
  test(`${mode}: open line operands are not promoted to fills`, () => {
    const prior = interfacePreference.getSnapshot()
    interfacePreference.set({ uiMode: mode })
    try {
      const doc = blank('Two open line operands'), a = node('line', 0, 0, 20, 0), b = node('line', 80, 10, 20, 0)
      a.fills = []; b.fills = []; a.strokes = [stroke('#1966ff', 2)]; b.strokes = structuredClone(a.strokes)
      doc.nodes = { [a.id]: a, [b.id]: b }; doc.pages[0].children = [a.id, b.id]
      const plan = prepareBooleanCreate(doc, [a.id, b.id], { operation: 'union' }, { fresh: true }, 'existing-fill')
      expect(plan.wrapper.fills).toEqual([])
      expect(plan.wrapper.strokes).toHaveLength(1)
    } finally { interfacePreference.set(prior) }
  })
}
