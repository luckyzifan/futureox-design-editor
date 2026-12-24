import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, type DesignDocument } from '../../model'
import { openPlugin, type PluginPromptRequest, type PluginPromptResult } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const editors: Editor[] = []

function makeEditor(doc?: DesignDocument) {
  const ed = new Editor(doc ?? blank('Scale all in place 5787'))
  editors.push(ed)
  return ed
}

// Minimal inline replica of the unmodified Scale all in place 3.1.2 entry
// (com.delighted.scale-all-in-place): identical selection guard, identical
// sketch.UI.getStringFromUser call, identical own-center rounding scale.
const SCALE_PLUGIN_SCRIPT = `
const sketch = require('sketch')
function scale(layer, scalePercentage) {
  const scaleDecimal = scalePercentage / 100
  const frame = layer.frame
  const oldWidth = frame.width
  const oldHeight = frame.height
  frame.width = Math.round(oldWidth * scaleDecimal)
  frame.height = Math.round(oldHeight * scaleDecimal)
  frame.x = Math.round(frame.x - (frame.width - oldWidth) / 2)
  frame.y = Math.round(frame.y - (frame.height - oldHeight) / 2)
}
function validSelection(selectedLayers) {
  if (selectedLayers.length < 1) return false
  if (hasTextSelected(selectedLayers)) return false
  return true
}
function hasTextSelected(selectedLayers) {
  return selectedLayers.some(function (selectedLayer) {
    return selectedLayer.type === String(sketch.Types.Text)
  })
}
function onRun(context) {
  const document = sketch.fromNative(context.document)
  const selectedLayers = document.selectedLayers.map(function (el) { return el })
  if (!validSelection(selectedLayers)) {
    sketch.UI.message('Please select 1 or more layers (text layers are not supported).')
    return false
  }
  const scalePercentage = sketch.UI.getStringFromUser('Scale to (percentage):', 100)
  if (scalePercentage < 0) {
    sketch.UI.message('Please enter a positive percentage.')
    return false
  }
  selectedLayers.forEach(function (selectedLayer) { return scale(selectedLayer, scalePercentage) })
  return true
}
`

function scaleBundle() {
  return buildSketchPluginBundle(
    {
      name: 'Scale all in place',
      identifier: 'com.delighted.scale-all-in-place',
      commands: [{ identifier: 'scale-all-in-place', name: 'Scale all in place', script: 'sketch-scale-all-in-place.js', handler: 'onRun' }],
    },
    new Map([['sketch-scale-all-in-place.js', SCALE_PLUGIN_SCRIPT]]),
  )
}

function rectsEditor() {
  const doc = blank('Scale all in place 5787')
  const first = node('rectangle', 12, 20, 24, 16); first.name = 'Small'
  const second = node('rectangle', 90, 10, 25, 15); second.name = 'Odd'
  doc.nodes[first.id] = first
  doc.nodes[second.id] = second
  doc.pages[0].children = [first.id, second.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([first.id, second.id])
  return editor
}

function frameOf(editor: Editor, id: string) {
  const live = editor.state.doc.nodes[id]
  return { x: live.transform[4], y: live.transform[5], width: live.width, height: live.height }
}

describe('Sketch UI.getStringFromUser bounded replay compat (#5787, Scale all in place)', () => {
  afterEach(() => {
    for (const ed of editors.splice(0)) ed.dispose()
  })

  it('scales positive percentages around each own center with integer rounding across multiple layers', async () => {
    const editor = rectsEditor()
    const before = encodeDocumentBinary(editor.authoredDocument)
    const [firstId, secondId] = editor.state.doc.pages[0].children as string[]
    const prompts: PluginPromptRequest[] = []
    const run = await openPlugin(editor, scaleBundle(), {
      onPromptInput: async (req): Promise<PluginPromptResult> => {
        prompts.push(req)
        return { cancelled: false, value: '150' }
      },
    })
    run.close()
    // One host prompt carries the original message and stringified initial value.
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toMatchObject({ message: 'Scale to (percentage):', initialValue: '100', type: 'string' })

    // Small 24x16@(12,20): w/h 36x24, x = round(12 - (36-24)/2) = 6, y = round(20 - (24-16)/2) = 16.
    expect(frameOf(editor, firstId)).toEqual({ x: 6, y: 16, width: 36, height: 24 })
    // Odd 25x15@(90,10): w/h 38x23 (rounded), x = round(90 - (38-25)/2) = round(83.5) = 84, y = round(10 - 4) = 6.
    expect(frameOf(editor, secondId)).toEqual({ x: 84, y: 6, width: 38, height: 23 })

    // Undo returns the pre-run document; FD cold reopen keeps the scaled values.
    expect(editor.undo()?.status).toBe('committed')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    const reopened = new Editor(decodeDocumentBinary(before) as DesignDocument)
    editors.push(reopened)
    expect(reopened.state.doc.nodes[firstId].width).toBe(24)
  })

  it('keeps cancellation at the legacy default and rejects negative input without writes', async () => {
    const editor = rectsEditor()
    const before = encodeDocumentBinary(editor.authoredDocument)

    // Cancel returns the legacy initial value 100 -> scale 1.0 keeps every byte.
    const run = await openPlugin(editor, scaleBundle(), { onPromptInput: async () => ({ cancelled: true }) })
    run.close()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)

    // Negative percentage keeps the plugin's own guard: notify, no writes.
    const run2 = await openPlugin(editor, scaleBundle(), {
      onPromptInput: async () => ({ cancelled: false, value: '-5' }),
    })
    try {
      expect(run2.notifications).toEqual(['Please enter a positive percentage.'])
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    } finally { run2.close() }
  })

  it('applies zero as a collapse and excludes text layers with the original guard', async () => {
    const editor = rectsEditor()
    // Zero collapses to the model minimum 0.01 around the own center: Small 24x16@(12,20) -> @(24,28).
    const run = await openPlugin(editor, scaleBundle(), { onPromptInput: async () => ({ cancelled: false, value: '0' }) })
    run.close()
    const firstId = (editor.state.doc.pages[0].children as string[])[0]
    expect(frameOf(editor, firstId)).toEqual({ x: 24, y: 28, width: 0.01, height: 0.01 })
    expect(editor.undo()?.status).toBe('committed')

    // A text selection keeps the original pre-prompt guard message and never reaches the prompt.
    const text = node('text', 40, 40, 60, 20); text.name = 'Label'
    editor.change('add text', d => { d.nodes[text.id] = text; d.pages[0].children.push(text.id) })
    editor.select([text.id])
    const textBefore = encodeDocumentBinary(editor.authoredDocument)
    let prompts = 0
    const run2 = await openPlugin(editor, scaleBundle(), {
      onPromptInput: async () => { prompts += 1; return { cancelled: false, value: '200' } },
    })
    try {
      expect(run2.notifications).toEqual(['Please select 1 or more layers (text layers are not supported).'])
      expect(prompts).toBe(0)
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(textBefore)
    } finally { run2.close() }
  })

  it('fails closed without a prompt handler instead of silently applying the default', async () => {
    const editor = rectsEditor()
    const before = encodeDocumentBinary(editor.authoredDocument)
    // Headless host: no onPromptInput, so the suspend outcome is ui_input_unavailable
    // and the synchronous entry reports the migration diagnosis instead of a silent 100.
    await expect(openPlugin(editor, scaleBundle())).rejects.toMatchObject({
      code: 'unsupported_api',
      message: expect.stringContaining('use UI.getInputFromUser'),
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  })
})
