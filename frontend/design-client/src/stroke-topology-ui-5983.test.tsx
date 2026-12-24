// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, stroke, type CurveCommand } from './model'
import { profilePreset } from './stroke-profile'
import { StrokeProfilePanel } from './StrokeProfilePanel'
import { installTestGlobals } from './test-dom'
import { VectorEngine } from './generated/design-kernel/design_kernel'
const contour: CurveCommand[] = [{ move: [0, 0] }, { line: [60, 20] }, { quad: [85, 45, 100, 30] }]
for (const uiMode of ['figma', 'sketch'] as const) for (const withFill of [false, true]) {
  test(`#5983 ${uiMode} open authored stroke, closed fill=${withFill}, exposes asymmetric presets`, async () => {
    const doc = blank('Open profile UI')
    doc.schemaVersion = 38
    const shape = node('vector', 0, 0, 100, 50)
    shape.fills = []
    shape.strokes = [stroke('#111111', 12)]
    shape.vectorGeometry = { fillRule: 'nonzero', fill: withFill ? [...contour, 'close'] : [], stroke: contour }
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
    interfacePreference.set({ uiMode, locale: 'zh-CN' })
    const editor = new Editor(doc)
    const mount = document.createElement('div')
    document.body.append(mount)
    const root = createRoot(mount)
    const engine = new VectorEngine()
    const pixels = () => {
      engine.load_document(JSON.stringify(editor.state.doc))
      return engine.render_rgba(JSON.stringify({
        pageId: doc.pages[0].id, width: 128, height: 80, view: { x: 12, y: 12, zoom: 1 },
        transparent: true, grid: false, rasterProfile: 'analytic',
      })).slice()
    }
    function Panel() {
      const state = useSyncExternalStore(fn => editor.subscribe(fn), () => editor.state)
      return <StrokeProfilePanel editor={editor} n={state.doc.nodes[shape.id]} index={0}
        update={(fn, label) => editor.update([shape.id], fn, label)} />
    }
    const choose = async (value: string) => {
      const button = mount.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="宽度轮廓"]')!
      await act(async () => { button.click() })
      const option = document.body.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
      expect(option).not.toBeNull()
      await act(async () => { option!.click() })
    }
    try {
      await act(async () => root.render(<Panel />))
      const before = pixels()
      await choose('taper')
      expect(editor.state.doc.nodes[shape.id].strokes[0].widthProfile).toEqual(profilePreset('taper', false))
      const taper = pixels()
      await choose('grow')
      expect(editor.state.doc.nodes[shape.id].strokes[0].widthProfile).toEqual(profilePreset('grow', false))
      const grow = pixels()
      expect(taper).not.toEqual(grow)
      expect(taper).not.toEqual(before)
      await act(async () => { editor.undo() })
      expect(pixels()).toEqual(taper)
      await act(async () => { editor.undo() })
      expect(pixels()).toEqual(before)
    } finally {
      await act(async () => root.unmount())
      engine.free()
      editor.dispose()
      mount.remove()
      interfacePreference.reset()
      vi.unstubAllGlobals()
    }
  })
}
