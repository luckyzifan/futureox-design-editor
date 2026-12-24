import { expect, test } from 'vitest'
import { blank, node, stroke, validateDocument, type CurveCommand } from './model'
import { profilePreset, profileTopology, validProfiles } from './stroke-profile'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { Editor } from './engine'

const open: CurveCommand[] = [{ move: [0, 0] }, { line: [60, 20] }, { quad: [85, 45, 100, 30] }]
const closed: CurveCommand[] = [...open, 'close']

for (const mode of ['stroke-open', 'stroke-open-fill-closed', 'stroke-closed', 'stroke-absent-fill-closed', 'mixed-stroke'] as const) {
  test(`#5983 path profile ${mode} parity with actual kernel`, () => {
    const n = node('vector', 0, 0, 100, 50)
    n.fills = []
    n.strokes = [{ ...stroke('#000000', 8), widthProfile: profilePreset('taper', false) }]
    n.vectorGeometry = { fillRule: 'nonzero', fill: mode === 'stroke-open' ? [] : closed }
    if (mode === 'stroke-open' || mode === 'stroke-open-fill-closed') n.vectorGeometry.stroke = open
    else if (mode === 'stroke-closed') n.vectorGeometry.stroke = closed
    else if (mode === 'mixed-stroke') n.vectorGeometry.stroke = [...open, ...closed]

    const doc = blank('Curve profile')
    doc.schemaVersion = 38
    doc.nodes[n.id] = n
    doc.pages[0].children = [n.id]
    const isClosed = mode === 'stroke-closed' || mode === 'stroke-absent-fill-closed' || mode === 'mixed-stroke'
    const engine = new VectorEngine()
    try {
      if (isClosed) expect(() => engine.load_document(JSON.stringify(doc))).toThrow(/Closed stroke profile/)
      else expect(() => engine.load_document(JSON.stringify(doc))).not.toThrow()
      expect(profileTopology(n)).toEqual({ branched: false, closed: isClosed })
      expect(validProfiles(n)).toBe(!isClosed)

      if (isClosed) expect(() => validateDocument(doc)).toThrow()
      else {
        expect(() => validateDocument(doc)).not.toThrow()
        const editor = new Editor(doc)
        try {
          expect(editor.state.doc.nodes[n.id].strokes[0].widthProfile).toEqual(profilePreset('taper', false))
          editor.update([n.id], target => { target.strokes[0].widthProfile = profilePreset('grow', false) })
          expect(editor.state.doc.nodes[n.id].strokes[0].widthProfile).toEqual(profilePreset('grow', false))
          editor.undo()
          expect(editor.state.doc.nodes[n.id].strokes[0].widthProfile).toEqual(profilePreset('taper', false))
        } finally { editor.dispose() }
      }
    } finally { engine.free() }
  })
}
