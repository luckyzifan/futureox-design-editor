// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { applyGradientPreset, builtinGradientPresets, rememberGradientInterpolation } from './gradient-presets'
import { preparePaintForKind } from './PaintEditor'
import { beginGradientCanvasEdit, gradientCanvasEdit, handleGradientCanvasKey } from './gradient-canvas-edit'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  localStorage.clear()
  interfacePreference.reset()
  document.body.replaceChildren()
})

test('#6037 gradient presets apply kind, stops, angle and interpolation from the inspector', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Gradient presets #6037')
  const rect = node('rectangle', 0, 0, 120, 80)
  rect.fills = [{ ...paint('#ff0000', 'linear'), angle: 0, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  editor.select([rect.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>) })
  const strip = host.querySelector<HTMLElement>('[data-testid="gradient-presets"]')
  expect(strip).not.toBeNull()
  const preset = builtinGradientPresets.find(item => item.id === 'global:sunset')!
  const presetButton = strip!.querySelector<HTMLButtonElement>(`[data-gradient-preset="${preset.id}"]`)!
  expect(presetButton).not.toBeNull()
  await act(async () => { presetButton.click() })
  const fill = editor.authoredDocument.nodes[rect.id].fills[0]
  expect(fill).toMatchObject({ kind: preset.kind, angle: preset.angle, color: preset.stops[0].color, stops: preset.stops })
  expect(applyGradientPreset(fill, builtinGradientPresets.find(item => item.id === 'global:radial-glow') ?? builtinGradientPresets[6]).kind).toBe('radial')
})

test('#6037 new gradients remember the last chosen interpolation mode', () => {
  rememberGradientInterpolation('oklab')
  const solid = paint('#ff0000')
  const gradient = preparePaintForKind(solid, 'linear')
  expect(gradient.kind).toBe('linear')
  expect(gradient.colorInterpolation).toBe('oklab')
  rememberGradientInterpolation('classic')
  const next = preparePaintForKind(paint('#ff0000'), 'linear')
  expect(next.colorInterpolation).toBeUndefined()
})

test('#6037 canvas gradient stop keys cycle stops, nudge offsets and delete with keyboard', () => {
  const doc = blank('Gradient keys #6037')
  doc.schemaVersion = 8
  const rect = node('rectangle', 0, 0, 120, 80)
  rect.fills = [{ ...paint('#ff0000', 'linear'), stops: [
    { offset: 0, color: '#ff0000' }, { offset: 0.4, color: '#00ff00' }, { offset: 1, color: '#0000ff' },
  ] }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  editor.select([rect.id])
  beginGradientCanvasEdit(editor, rect.id, rect.fills[0].id, 1)
  const key = (value: string, shiftKey = false) => ({ key: value, shiftKey, altKey: false, ctrlKey: false, metaKey: false })
  expect(handleGradientCanvasKey(editor, key('Tab'))).toBe(true)
  expect(gradientCanvasEdit()?.selectedStop).toBe(2)
  expect(handleGradientCanvasKey(editor, key('Tab', true))).toBe(true)
  expect(gradientCanvasEdit()?.selectedStop).toBe(1)
  expect(handleGradientCanvasKey(editor, key('ArrowRight'))).toBe(true)
  expect(editor.authoredDocument.nodes[rect.id].fills[0].stops[1].offset).toBeCloseTo(0.41, 5)
  expect(handleGradientCanvasKey(editor, key('ArrowLeft', true))).toBe(true)
  expect(editor.authoredDocument.nodes[rect.id].fills[0].stops[1].offset).toBeCloseTo(0.31, 5)
  expect(handleGradientCanvasKey(editor, key('Backspace'))).toBe(true)
  expect(editor.authoredDocument.nodes[rect.id].fills[0].stops).toHaveLength(2)
  expect(gradientCanvasEdit()?.selectedStop).toBe(0)
})
