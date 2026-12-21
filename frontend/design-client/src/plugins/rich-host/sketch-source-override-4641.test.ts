import { describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { setSketchNodeBinding } from '../../sketch-node-bindings'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'
import { listSketchSourceOverrides } from './sketch-source-override-plugin'

function fixture(state: 'normal' | 'locked' | 'duplicate' | 'source-disabled' = 'normal') {
  const d = blank('Overrides fixture')
  const component = node('frame', 0, 0, 30, 30)
  component.component = { properties: {}, variants: {} }
  const a = node('text', 1, 1, 12, 6), b = node('text', 2, 13, 12, 6)
  component.children = [a.id, b.id]
  d.pages[0].children = [component.id]
  for (const n of [component, a, b]) d.nodes[n.id] = n
  component.locked = state === 'locked'
  const first = { overrideName: a.id + '_stringValue', canOverride: true, unrelatedOpaqueField: 'retained' }
  setSketchNodeBinding(d, component, 'sketchOverrideProperties', JSON.stringify([
    first, state === 'duplicate' ? { ...first } : { overrideName: b.id + '_stringValue', canOverride: true },
  ]))
  if (state === 'source-disabled') setSketchNodeBinding(d, component, 'sketchLayerFlags', '{"allowsOverrides":false}')
  const editor = new Editor(d)
  editor.select([component.id])
  return { editor, id: component.id }
}

const plugin = (body: string) => buildSketchPluginBundle({
  name: 'Source Override Contract', identifier: 'test.sketch-source-overrides',
  commands: [{ identifier: 'run', name: 'Run', script: 'run.js', handler: 'onRun' }],
}, new Map([['run.js', `function onRun() {
  const master = require('sketch').getSelectedDocument().selectedLayers.layers[0]
  ${body}
}`]]))

describe('Sketch authored source override write', () => {
  it('changes only the addressed override, supports enabling again, and preserves undo', async () => {
    const { editor, id } = fixture()
    try {
      const before = encodeDocumentBinary(editor.authoredDocument)
      const run = await openPlugin(editor, plugin('master.overrides[0].editable = false'))
      run.close()
      expect(listSketchSourceOverrides(editor.authoredDocument, id).map(x => x.editable)).toEqual([false, true])
      const disabled = encodeDocumentBinary(editor.authoredDocument)
      const again = await openPlugin(editor, plugin('master.overrides[0].editable = true'))
      again.close()
      expect(listSketchSourceOverrides(editor.authoredDocument, id).map(x => x.editable)).toEqual([true, true])
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(disabled)
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    } finally { editor.dispose() }
  })

  it.each([
    ['locked', 'master.overrides[0].editable = false', /locked/],
    ['duplicate', 'master.overrides[0].editable = false', /ambiguous/],
    ['source-disabled', 'master.overrides[0].editable = true', /disabled for this Symbol Source/],
    ['normal', 'master.overrides[0].editable = 0', /editable must be a boolean/],
    ['normal', "master.overrides[0].editable = false; throw new Error('abort the command')", /abort the command/],
  ] as const)('fails atomically on %s: %s', async (state, body, message) => {
    const { editor } = fixture(state)
    try {
      const before = encodeDocumentBinary(editor.authoredDocument)
      await expect(openPlugin(editor, plugin(body))).rejects.toThrow(message)
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
    } finally { editor.dispose() }
  })
})
