import { afterEach, expect, test, vi } from 'vitest'
import { parseDocumentJson } from './document-compact-json'
import { import_sketch_json } from './generated/design-kernel/design_kernel'
import { sketchColors, colorId } from '../scripts/sketch-color-fixture'
import { validateDocument } from './model'
import { Editor } from './engine'
import { copySelectionAsset, renderSketchClipboardRepresentations } from './clipboard-export'
import { installTestGlobals } from './test-dom'

afterEach(() => vi.unstubAllGlobals())

test('#6060 Copy SVG Code uses the bounded sRGB ramp for default Sketch Oklab/Oklch gradients', async () => {
  const doc = validateDocument(parseDocumentJson(import_sketch_json(sketchColors(1))).document)
  const editor = new Editor(doc)
  try {
    editor.select([colorId(4)])
    const writeText = vi.fn()
    installTestGlobals({ navigator: { clipboard: { writeText } } })
    await copySelectionAsset(editor, 'svg')
    expect(writeText).toHaveBeenCalledTimes(1)
    const svg = String(writeText.mock.calls[0][0])
    expect(svg).toContain('0.5/255')
    expect(svg).toContain('<linearGradient')
    expect(svg).not.toContain('<image')
    const crossApp = await renderSketchClipboardRepresentations(editor.state.doc, editor.state.page, editor.state.selection)
    expect(crossApp.svg).toEqual(svg)
  } finally { editor.dispose() }
})
