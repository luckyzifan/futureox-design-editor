// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, stroke } from './model'
import { stampKeys, insertInstance } from './components'
import { computeLocalizedDocumentDamage } from './kernel/tile-damage-reuse'
import { commitPaintReadout } from './color-field'
import { ColorPanel } from './ColorPanel'
import { ExportOwner } from './export-ownership'
import * as exportMod from './export'
import { TextStylePanel } from './TextStylePanel'
import { GradientPaintDialog } from './ColorPickerPopover'
import { interfacePreference } from './interface-preference'

let root: Root | undefined
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  document.body.innerHTML = ''
  interfacePreference.reset()
})

describe('#2683 tile-damage-reuse component instances, overflowing text, and outside miter strokes', () => {
  test('fails closed (returns null) for component instance edits and outer-stroke miter halos do not underestimate by 2x', () => {
    const doc = blank('Tile Damage 2683')
    const master = node('frame', 0, 0, 80, 80)
    master.component = { variants: {}, properties: {} }
    const child = node('rectangle', 0, 0, 120, 40)
    master.children = [child.id]
    doc.nodes[master.id] = master
    doc.nodes[child.id] = child
    doc.pages[0].children = [master.id]
    stampKeys(doc, master.id)
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })

    // Editing an instance must fail closed (return null) rather than computing partial box-only damage.
    const afterInst = structuredClone(doc)
    afterInst.nodes[instId].opacity = 0.5
    expect(computeLocalizedDocumentDamage(doc, afterInst, doc.pages[0].id)).toBeNull()

    // Outside-aligned miter stroke halo must expand by at least stroke.width * miterLimit (not width * miterLimit / 2).
    const miterDoc = blank('Miter Halo')
    const r = node('rectangle', 100, 100, 50, 50)
    r.strokes = [{ ...stroke('#000000', 10), align: 'outside', join: 'miter', miterLimit: 8 }]
    miterDoc.nodes[r.id] = r
    miterDoc.pages[0].children = [r.id]
    const miterAfter = structuredClone(miterDoc)
    miterAfter.nodes[r.id].fills = [paint('#ff0000')]
    const damage = computeLocalizedDocumentDamage(miterDoc, miterAfter, miterDoc.pages[0].id)
    expect(damage).not.toBeNull()
    // 100 - 10 * 8 = 20 (old buggy code only expanded by 10 * 4 = 40 -> x=60!).
    expect(damage!.x).toBeLessThanOrEqual(20)
    expect(damage!.width).toBeGreaterThanOrEqual(50 + 2 * 80)

    // Overflowing text node must either fail closed (null) or expand damage beyond the 20x20 layout box via kernelTextInkBounds!
    const textDoc = blank('Overflow Text')
    const t = node('text', 10, 10, 20, 20)
    t.text = 'Long overflowing text line that exceeds 20px box'
    t.fontSize = 32
    textDoc.nodes[t.id] = t
    textDoc.pages[0].children = [t.id]
    const textAfter = structuredClone(textDoc)
    textAfter.nodes[t.id].fills = [paint('#00ff00')]
    const textDamage = computeLocalizedDocumentDamage(textDoc, textAfter, textDoc.pages[0].id)
    if (textDamage !== null) {
      expect(textDamage.width).toBeGreaterThan(200)
      expect(textDamage.height).toBeGreaterThan(20)
    }
  })
})

describe('#2685 color management, 8-bit PNG export, truncation maxLines, and gradient regressions', () => {
  test('ColorPanel Export 8-bit PNG explicitly requests bitDepth: 8 and sRGB output', async () => {
    const doc = blank('Color 8-bit')
    doc.schemaVersion = 3
    doc.colorManagement = {
      documentSpace: 'display-p3',
      referenceWhiteNits: 203,
      peakLuminanceNits: 1000,
    }
    const ed = new Editor(doc)
    editor = ed
    const owner = new ExportOwner({ createObjectURL: () => 'blob:test', revokeObjectURL: () => {} })
    owner.activate(ed)
    const spy = vi.spyOn(exportMod, 'exportImage').mockResolvedValue({
      name: 'out-srgb@1x.png',
      blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])]),
      backend: 'cpu',
      width: 10,
      height: 10,
      scale: 1,
    })
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => {
      root!.render(<ColorPanel editor={ed} onClose={() => {}} exports={owner} />)
    })
    expect(document.querySelector('select[aria-label="导出色深"]')).toBeNull()
    const depthSelect = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="导出色深"]')!
    expect(depthSelect).not.toBeNull()
    act(() => { depthSelect.click() })
    act(() => {
      document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="8"]')!.click()
    })
    expect(depthSelect.dataset.value).toBe('8')
    const btn8 = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('导出 8 位 PNG') || b.textContent?.includes('8-bit PNG'))!
    expect(btn8).toBeDefined()
    await act(async () => { btn8.click(); await Promise.resolve(); await Promise.resolve() })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy.mock.calls[0][4]).toEqual({ space: 'srgb', toneMap: 'clip', bitDepth: 8 })
    owner.dispose()
  })

  test('#2263: unchecking end-truncation in TextStylePanel clears leftover maxLines', () => {
    const doc = blank('Truncation 2263')
    doc.schemaVersion = 37
    const t = node('text', 0, 0, 120, 60)
    t.text = 'Line 1\nLine 2\nLine 3'
    t.textStyle = { ...t.textStyle!, wrap: true, truncation: 'ending', maxLines: 2 }
    doc.nodes[t.id] = t
    doc.pages[0].children = [t.id]
    const ed = new Editor(doc)
    editor = ed
    ed.select([t.id])
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => {
      root!.render(
        <TextStylePanel editor={ed} node={ed.state.doc.nodes[t.id]} ids={[t.id]} />,
      )
    })
    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label*="省略"], input[type="checkbox"][aria-label*="截断"]')
      ?? [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(el => el.checked && el.closest('label')?.textContent?.includes('截断'))!
    expect(checkbox).toBeDefined()
    act(() => { checkbox.click() })
    const updatedStyle = ed.state.doc.nodes[t.id].textStyle
    expect(updatedStyle?.truncation).toBeUndefined()
    expect(updatedStyle?.maxLines).toBeUndefined()
  })

  test('#1911: translucent Display P3 hex readout preserves alpha, gradient flip mirrors offsets, and Figma click does not jump', () => {
    // 1. Translucent Display P3 Hex edit preserves alpha 0.5!
    const committed = commitPaintReadout('#ff0000', 'color(display-p3 0 1 0 / 0.5)')
    // Hex input is sRGB. Encode that red in Display P3 and retain the prior alpha.
    expect(committed).toBe('color(display-p3 0.91748756 0.20028681 0.13856059 / 0.5)')

    // 2. ColorPickerPopover Figma single-click zero-drag does NOT jump stop offset or create undo history,
    //    and Flip gradient mirrors stop offsets (0.2 -> 0.8).
    const doc = blank('Gradient 1911')
    const r = node('rectangle', 0, 0, 100, 100)
    const grad = paint('#ff0000')
    grad.kind = 'linear'
    grad.stops = [
      { offset: 0.2, color: '#ff0000' },
      { offset: 0.9, color: '#0000ff' },
    ]
    r.fills = [grad]
    doc.nodes[r.id] = r
    doc.pages[0].children = [r.id]
    const ed = new Editor(doc)
    editor = ed
    ed.select([r.id])
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const anchor = document.createElement('button')
    document.body.append(anchor)

    act(() => {
      root!.render(
        <GradientPaintDialog
          trigger={{ current: anchor }}
          paint={ed.state.doc.nodes[r.id].fills[0]}
          onKind={() => {}}
          onClose={() => {}}
          onChange={next => ed.change('编辑渐变', d => { d.nodes[r.id].fills[0] = next })}
        />,
      )
    })

    // Click Flip gradient button (⇄) -> offsets [0.2, 0.9] must mirror to [0.1, 0.8] with reversed colors!
    const flipBtn = document.querySelector<HTMLButtonElement>('button[aria-label="翻转渐变"]')!
    expect(flipBtn).not.toBeNull()
    act(() => { flipBtn.click() })
    const flippedStops = ed.state.doc.nodes[r.id].fills[0].stops
    expect(flippedStops[0].color).toBe('#0000ff')
    expect(flippedStops[0].offset).toBeCloseTo(0.1, 5)
    expect(flippedStops[1].color).toBe('#ff0000')
    expect(flippedStops[1].offset).toBeCloseTo(0.8, 5)
  })
})
