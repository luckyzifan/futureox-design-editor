// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { blank, node, validateDocument } from './model'
import { applySketchLayerStyle } from './sketch-layer-style'
import { SketchSharedStyleEditor } from './SketchSharedStyleEditor'

test('including corners applies the stored type, radii and smoothing, and excluding them keeps the layer bevel', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const doc = blank('Corners')
  doc.schemaVersion = 38
  const bevel = node('rectangle', 0, 0, 80, 64)
  const other = node('rectangle', 100, 0, 80, 64)
  for (const layer of [bevel, other]) {
    layer.radii = [28, 28, 28, 28]
    layer.cornerStyle = 'angled'
    layer.smoothing = 0
    doc.nodes[layer.id] = layer
    doc.pages[0].children.push(layer.id)
  }
  doc.designSystem = {
    collections: {}, variables: {}, activeModes: {}, libraries: {},
    styles: {
      card: {
        name: 'Card', kind: 'paint', value: structuredClone(bevel.fills),
        corners: { radii: [8, 12, 16, 20], smoothing: 0.7 },
      },
    },
  }
  const editor = new Editor(doc)
  const host = document.createElement('div')
  document.body.append(host)
  let root: Root | undefined
  const render = () => {
    root ??= createRoot(host)
    root.render(<SketchSharedStyleEditor doc={editor.state.doc} id="card" editor={editor} en={false} disabled={false} />)
  }
  try {
    await act(async () => { render() })
    const box = () => host.querySelector<HTMLInputElement>('input[aria-label="在样式中包含角"]')!
    expect(box().checked).toBe(true)
    await act(async () => box().click())
    expect(editor.state.doc.designSystem!.styles.card.skipCorners).toBe(true)
    expect(editor.state.doc.designSystem!.styles.card.corners).toEqual({ radii: [8, 12, 16, 20], smoothing: 0.7 })
    await act(async () => { render() })
    await act(async () => box().click())
    expect(editor.state.doc.designSystem!.styles.card.skipCorners).toBeUndefined()
    const select = () => host.querySelector<HTMLSelectElement>('select[aria-label="圆角样式"]')!
    await act(async () => { render() })
    await act(async () => { select().value = 'angled'; select().dispatchEvent(new Event('change', { bubbles: true })) })
    expect(editor.state.doc.designSystem!.styles.card.corners).toMatchObject({ cornerStyle: 'angled', radii: [8, 12, 16, 20], smoothing: 0 })
    await act(async () => { render() })
    await act(async () => { select().value = 'smooth'; select().dispatchEvent(new Event('change', { bubbles: true })) })
    expect(editor.state.doc.designSystem!.styles.card.corners?.smoothing).toBe(0.6)
    editor.change('恢复光滑度', draft => { draft.designSystem!.styles.card.corners!.smoothing = 0.7 })

    const applied = editor.change('应用共享样式', draft => {
      applySketchLayerStyle(draft.nodes[bevel.id], 'card', draft.designSystem!.styles.card)
    })
    expect(applied.status, editor.state.message).toBe('committed')
    expect(editor.state.doc.nodes[bevel.id].radii).toEqual([8, 12, 16, 20])
    expect(editor.state.doc.nodes[bevel.id].smoothing).toBe(0.7)
    expect(editor.state.doc.nodes[bevel.id].cornerStyle).toBeUndefined()
    expect(editor.state.doc.nodes[bevel.id].styleRefs?.fills).toBe('card')

    editor.change('排除角', draft => { draft.designSystem!.styles.card.skipCorners = true })
    const skipped = editor.change('应用不含角的样式', draft => {
      applySketchLayerStyle(draft.nodes[other.id], 'card', draft.designSystem!.styles.card)
    })
    expect(skipped.status, editor.state.message).toBe('committed')
    expect(editor.state.doc.nodes[other.id].radii).toEqual([28, 28, 28, 28])
    expect(editor.state.doc.nodes[other.id].cornerStyle).toBe('angled')
    expect(editor.state.doc.nodes[other.id].fills[0].color).toBe(bevel.fills[0].color)
    expect(editor.state.doc.designSystem!.styles.card.corners).toMatchObject({ radii: [8, 12, 16, 20], smoothing: 0.7 })
    expect(() => validateDocument(editor.state.doc)).not.toThrow()

    const report = JSON.parse(import_sketch_json(export_sketch_json(JSON.stringify(editor.state.doc)))) as {
      document: { designSystem: { styles: Record<string, {
        name?: string; skipCorners?: boolean
        corners?: { radii: number[]; smoothing?: number; cornerStyle?: string }
      }> }; nodes: Record<string, { radii?: number[]; smoothing?: number; cornerStyle?: string }> }
    }
    const style = Object.values(report.document.designSystem.styles).find(item => item.name === 'Card')!
    expect(style.skipCorners).toBe(true)
    expect(style.corners?.radii).toEqual([8, 12, 16, 20])
    expect(style.corners?.smoothing).toBe(0.7)
    expect(style.corners?.cornerStyle).toBeUndefined()
    expect(report.document.nodes[other.id].cornerStyle).toBe('angled')
    expect(report.document.nodes[other.id].radii).toEqual([28, 28, 28, 28])
    expect(report.document.nodes[bevel.id].radii).toEqual([8, 12, 16, 20])
    expect(report.document.nodes[bevel.id].smoothing).toBe(0.7)
  } finally {
    act(() => root?.unmount())
    host.remove()
    editor.dispose()
  }
})
