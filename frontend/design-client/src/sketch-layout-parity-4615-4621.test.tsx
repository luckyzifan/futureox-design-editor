// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { export_sketch_json } from './generated/design-kernel/design_kernel'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { Layers } from './Layers'
import { setSketchPinPreset } from './layout-constraints'
import { applyNodeSizing } from './layout-sizing'
import { blank, defaultLayout, defaultSizing, node, validateDocument } from './model'
import { sizeSelectionToFill } from './sketch-sizing-commands'
import { SketchPinControls } from './SketchPinControls'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement | null = null
let root: Root | null = null
const previousPreference = interfacePreference.getSnapshot()

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) {
    await act(async () => { root?.unmount() })
    root = null
  }
  host?.remove()
  host = null
  interfacePreference.set(previousPreference)
})

describe('Sketch 2026.4.2 layout, sizing, pinning and UI parity (#4618-#4621)', () => {
  test('#4618 model admits >100% relative sizing ratios up to 100 and rejects >100 or <0', () => {
    const doc = blank('Over100')
    doc.schemaVersion = 31
    const stack = node('frame', 0, 0, 200, 100)
    const child = node('rectangle', 10, 10, 180, 120)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10], gap: 0 }
    stack.bindings = { sketchStack: 'true' }
    child.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 1.2, height: 'relative', heightRatio: 1.5 }
    stack.children = [child.id]
    doc.nodes = { [stack.id]: stack, [child.id]: child }
    doc.pages[0].children = [stack.id]
    expect(() => validateDocument(doc)).not.toThrow()

    const editor = new Editor(doc)
    try {
      editor.update([stack.id], target => { target.width = 300; target.height = 120 }, 'Resize stack')
      const resolved = editor.state.doc.nodes[child.id]
      expect(resolved.width).toBeCloseTo(280, 3)
      expect(resolved.height).toBeCloseTo(150, 3)
    } finally {
      editor.dispose()
    }

    child.sizing.widthRatio = 100.01
    expect(() => validateDocument(doc)).toThrow()
    child.sizing.widthRatio = -0.01
    expect(() => validateDocument(doc)).toThrow()
  })

  test('#4619 SketchPinControls W/H buttons toggle fixed <-> relative cleanly without orphan ratios', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('PinToggle')
    const frame = node('frame', 0, 0, 200, 200)
    const child = node('rectangle', 20, 30, 40, 50)
    frame.children = [child.id]
    doc.nodes = { [frame.id]: frame, [child.id]: child }
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)
    const renderControls = async () => {
      await act(async () => {
        root!.render(<SketchPinControls editor={editor} node={editor.state.doc.nodes[child.id]} disabled={false} />)
      })
    }
    try {
      editor.select([child.id])
      await renderControls()
      const widthBtn = () => host!.querySelector<HTMLButtonElement>('.pin-sizing-width')!
      const heightBtn = () => host!.querySelector<HTMLButtonElement>('.pin-sizing-height')!
      expect(widthBtn().getAttribute('aria-pressed')).toBe('true')
      expect(heightBtn().getAttribute('aria-pressed')).toBe('true')

      // Click W once: fixed -> relative (40 / 200 = 0.2)
      await act(async () => { widthBtn().click() })
      await renderControls()
      expect(widthBtn().getAttribute('aria-pressed')).toBe('false')
      expect(editor.state.doc.nodes[child.id].sizing?.width).toBe('relative')
      expect(editor.state.doc.nodes[child.id].sizing?.widthRatio).toBeCloseTo(0.2, 6)

      // Click W again: relative -> fixed and widthRatio is removed
      await act(async () => { widthBtn().click() })
      await renderControls()
      expect(widthBtn().getAttribute('aria-pressed')).toBe('true')
      expect(editor.state.doc.nodes[child.id].sizing?.width).toBe('fixed')
      expect(editor.state.doc.nodes[child.id].sizing?.widthRatio).toBeUndefined()

      // Click H once: fixed -> relative (50 / 200 = 0.25), then back to fixed
      await act(async () => { heightBtn().click() })
      await renderControls()
      expect(heightBtn().getAttribute('aria-pressed')).toBe('false')
      expect(editor.state.doc.nodes[child.id].sizing?.heightRatio).toBeCloseTo(0.25, 6)
      await act(async () => { heightBtn().click() })
      await renderControls()
      expect(heightBtn().getAttribute('aria-pressed')).toBe('true')
      expect(editor.state.doc.nodes[child.id].sizing?.heightRatio).toBeUndefined()
    } finally {
      editor.dispose()
    }
  })

  test('#4619 Sketch frame resize matches Sketch 2026.4.2 for Pin.None+Fixed, Pin.Min/Max+Relative, Pin.All+Relative', () => {
    const cases = [
      {
        label: 'Pin.None + Fixed',
        setup: (target: ReturnType<typeof node>) => { setSketchPinPreset(target, 'none') },
        expected: [40, 85, 40, 50],
      },
      {
        label: 'Pin.Min + Relative',
        setup: (target: ReturnType<typeof node>) => {
          target.constraints = { horizontal: 'start', vertical: 'start', referenceWidth: 200, referenceHeight: 200 }
          target.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.2, height: 'relative', heightRatio: 0.25 }
        },
        expected: [20, 30, 62.222222, 108.823529],
      },
      {
        label: 'Pin.Max + Relative',
        setup: (target: ReturnType<typeof node>) => {
          target.constraints = { horizontal: 'end', vertical: 'end', referenceWidth: 200, referenceHeight: 200 }
          target.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.2, height: 'relative', heightRatio: 0.25 }
        },
        expected: [53.333333, 105, 106.666667, 175],
      },
      {
        label: 'Pin.All + Relative',
        setup: (target: ReturnType<typeof node>) => {
          target.constraints = { horizontal: 'stretch', vertical: 'stretch', referenceWidth: 200, referenceHeight: 200 }
          target.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.2, height: 'relative', heightRatio: 0.25 }
        },
        expected: [20, 30, 140, 250],
      },
    ] as const
    for (const item of cases) {
      const doc = blank(item.label)
      doc.schemaVersion = 31
      const frame = node('frame', 0, 0, 200, 200)
      const child = node('rectangle', 20, 30, 40, 50)
      item.setup(child)
      frame.children = [child.id]
      doc.nodes = { [frame.id]: frame, [child.id]: child }
      doc.pages[0].children = [frame.id]
      const editor = new Editor(doc)
      try {
        editor.update([frame.id], target => { target.width = 300; target.height = 400 }, 'Resize')
        const after = editor.state.doc.nodes[child.id]
        expect(after.transform[4], `${item.label} x`).toBeCloseTo(item.expected[0], 3)
        expect(after.transform[5], `${item.label} y`).toBeCloseTo(item.expected[1], 3)
        expect(after.width, `${item.label} w`).toBeCloseTo(item.expected[2], 3)
        expect(after.height, `${item.label} h`).toBeCloseTo(item.expected[3], 3)
      } finally {
        editor.dispose()
      }
    }
  })

  test('#4620 sizeSelectionToFill on rotated Group avoids shear/scale and exports losslessly to .sketch', () => {
    const rad = Math.PI / 6
    const c = Math.cos(rad), s = Math.sin(rad)
    for (const axes of [['width'], ['height'], ['width', 'height']] as const) {
      const doc = blank('RotatedGroupFill')
      const frame = node('frame', 0, 0, 300, 120)
      const group = node('group', 60, 40, 80, 40)
      group.transform = [c, s, -s, c, 60, 40]
      const rect = node('rectangle', 5, 5, 70, 30)
      group.children = [rect.id]
      frame.children = [group.id]
      doc.nodes = { [frame.id]: frame, [group.id]: group, [rect.id]: rect }
      doc.pages[0].children = [frame.id]
      const editor = new Editor(doc)
      try {
        editor.select([group.id])
        expect(sizeSelectionToFill(editor, [...axes])).toBe(true)
        const after = editor.state.doc.nodes[group.id]
        const [a, b, tc, d] = after.transform
        // Orthogonal rigid columns: unit length and zero dot product (no scale/shear).
        expect(Math.hypot(a, b)).toBeCloseTo(1, 5)
        expect(Math.hypot(tc, d)).toBeCloseTo(1, 5)
        expect(a * tc + b * d).toBeCloseTo(0, 5)
        expect(() => export_sketch_json(JSON.stringify(editor.authoredDocument))).not.toThrow()
      } finally {
        editor.dispose()
      }
    }
  })

  test('#4620 eliminates orphan widthRatio/heightRatio across sizing transitions and preserves relative on Sketch layout remove', async () => {
    // 1. applyNodeSizing transitions away from relative (fill, hug, fixed) always strip orphan ratios.
    const doc = blank('OrphanRatios')
    doc.schemaVersion = 31
    const stack = node('frame', 0, 0, 300, 200)
    stack.layout = { ...defaultLayout(), mode: 'horizontal' }
    const child = node('frame', 0, 0, 120, 80)
    child.layout = { ...defaultLayout(), mode: 'vertical' }
    child.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.4, height: 'relative', heightRatio: 0.5 }
    stack.children = [child.id]
    doc.nodes = { [stack.id]: stack, [child.id]: child }
    doc.pages[0].children = [stack.id]

    for (const mode of ['fill', 'hug', 'fixed'] as const) {
      const copy = structuredClone(doc)
      applyNodeSizing(copy, copy.nodes[child.id], { width: mode, height: mode })
      expect(copy.nodes[child.id].sizing?.widthRatio, `widthRatio after ${mode}`).toBeUndefined()
      expect(copy.nodes[child.id].sizing?.heightRatio, `heightRatio after ${mode}`).toBeUndefined()
    }

    // 2. sizeSelectionToFill strips orphan ratios in both stack and unstacked frame paths.
    const stackEditor = new Editor(structuredClone(doc))
    try {
      stackEditor.select([child.id])
      expect(sizeSelectionToFill(stackEditor, ['width', 'height'])).toBe(true)
      expect(stackEditor.state.doc.nodes[child.id].sizing?.width).toBe('fill')
      expect(stackEditor.state.doc.nodes[child.id].sizing?.widthRatio).toBeUndefined()
      expect(stackEditor.state.doc.nodes[child.id].sizing?.heightRatio).toBeUndefined()
    } finally {
      stackEditor.dispose()
    }

    const frameDoc = blank('UnstackedFillRatio')
    frameDoc.schemaVersion = 31
    const outer = node('frame', 0, 0, 400, 200)
    const inner = node('frame', 20, 20, 160, 80)
    inner.layout = { ...defaultLayout(), mode: 'horizontal' }
    inner.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.4, height: 'relative', heightRatio: 0.4 }
    const leaf = node('rectangle', 0, 0, 40, 40)
    inner.children = [leaf.id]
    outer.children = [inner.id]
    frameDoc.nodes = { [outer.id]: outer, [inner.id]: inner, [leaf.id]: leaf }
    frameDoc.pages[0].children = [outer.id]

    // Unstacked sizeSelectionToFill strips ratio
    const fillEditor = new Editor(structuredClone(frameDoc))
    try {
      fillEditor.select([inner.id])
      expect(sizeSelectionToFill(fillEditor, ['width'])).toBe(true)
      expect(fillEditor.state.doc.nodes[inner.id].sizing?.width).toBe('fixed')
      expect(fillEditor.state.doc.nodes[inner.id].sizing?.widthRatio).toBeUndefined()
    } finally {
      fillEditor.dispose()
    }

    // 3. applyLayoutRemove in Sketch mode preserves relative on a child Stack inside an unstacked non-graphic Frame.
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const sketchRemoveEditor = new Editor(structuredClone(frameDoc))
    try {
      sketchRemoveEditor.select([inner.id])
      sketchRemoveEditor.autoLayout('none')
      const after = sketchRemoveEditor.state.doc.nodes[inner.id]
      expect(after.layout).toBeUndefined()
      expect(after.sizing?.width).toBe('relative')
      expect(after.sizing?.widthRatio).toBeCloseTo(0.4, 6)
      expect(after.sizing?.height).toBe('relative')
      expect(after.sizing?.heightRatio).toBeCloseTo(0.4, 6)
    } finally {
      sketchRemoveEditor.dispose()
    }

    // In Figma mode, removing auto layout resets unstacked-frame child relative to fixed and strips ratios.
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const figmaRemoveEditor = new Editor(structuredClone(frameDoc))
    try {
      figmaRemoveEditor.select([inner.id])
      figmaRemoveEditor.autoLayout('none')
      const after = figmaRemoveEditor.state.doc.nodes[inner.id]
      expect(after.layout).toBeUndefined()
      expect(after.sizing?.width).toBe('fixed')
      expect(after.sizing?.widthRatio).toBeUndefined()
    } finally {
      figmaRemoveEditor.dispose()
    }

    // 4. sketch-width-fixed / fit-frame-width commands strip orphan ratios.
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const cmdEditor = new Editor(structuredClone(frameDoc))
    try {
      cmdEditor.select([inner.id])
      await dispatchEditorCommand(cmdEditor, 'sketch-width-fixed')
      expect(cmdEditor.state.doc.nodes[inner.id].sizing?.width).toBe('fixed')
      expect(cmdEditor.state.doc.nodes[inner.id].sizing?.widthRatio).toBeUndefined()
    } finally {
      cmdEditor.dispose()
    }
  })

  test('#4621 Figma mode keeps existing relative unstacked-frame child editable while hiding relative on plain Figma frames', async () => {
    const doc = blank('DualModeRelative')
    doc.schemaVersion = 31
    const frame = node('frame', 0, 0, 200, 200)
    const relRect = node('rectangle', 0, 0, 80, 60)
    relRect.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.4 }
    const plainRect = node('rectangle', 0, 80, 80, 60)
    frame.children = [relRect.id, plainRect.id]
    doc.nodes = { [frame.id]: frame, [relRect.id]: relRect, [plainRect.id]: plainRect }
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)
    try {
      // Switch to Figma mode with the relative child selected: percentage input remains visible & editable, and relative option is enabled.
      interfacePreference.set({ uiMode: 'figma', locale: 'en' })
      editor.select([relRect.id])
      await act(async () => { root!.render(<Inspector editor={editor} />) })
      const pctInput = host!.querySelector<HTMLInputElement>('input[aria-label="Relative width %"]')
      expect(pctInput).not.toBeNull()
      expect(pctInput!.value).toBe('40')
      expect(pctInput!.disabled).toBe(false)
      // Editing >100% (e.g. 150%) commits cleanly through LayoutPanel (#4618, #4621).
      const setNativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      await act(async () => {
        setNativeValue.call(pctInput!, '150')
        pctInput!.dispatchEvent(new Event('input', { bubbles: true }))
        pctInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      expect(editor.state.doc.nodes[relRect.id].sizing?.widthRatio).toBeCloseTo(1.5, 6)

      const widthSelect = host!.querySelector<HTMLButtonElement>('button[aria-label="Width mode"]')!
      expect(widthSelect).not.toBeNull()
      await act(async () => { widthSelect.click() })
      const relativeOption = document.querySelector<HTMLButtonElement>(
        '[role="listbox"][aria-label="Width mode"] [role="option"][data-value="relative"]')
      expect(relativeOption).not.toBeNull()
      expect(relativeOption!.disabled).toBe(false)
      await act(async () => { widthSelect.click() })

      // Selecting a plain fixed Figma frame child does NOT expose Sketch relative mode.
      editor.select([plainRect.id])
      await act(async () => { root!.render(<Inspector editor={editor} />) })
      expect(host!.querySelector('input[aria-label="Relative width %"]')).toBeNull()
    } finally {
      editor.dispose()
    }
  })

  test('#4621 Sketch .sketch-layer-filters popover closes on Escape even when focus blurs to document.body after clicking a filter pill', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('FilterEscape')
    const rect = node('rectangle', 0, 0, 80, 60)
    doc.nodes = { [rect.id]: rect }
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    try {
      await act(async () => { root!.render(<Layers editor={editor} showPages={false} />) })
      const details = host!.querySelector<HTMLDetailsElement>('.sketch-layer-filters')!
      const summary = details.querySelector<HTMLElement>('summary')!
      expect(details).not.toBeNull()
      expect(details.open).toBe(false)

      // Open the filter popover and notify React's onToggle (jsdom does not fire toggle automatically).
      await act(async () => {
        details.open = true
        details.dispatchEvent(new Event('toggle'))
      })
      const shapePill = details.querySelector<HTMLButtonElement>('[data-layer-filter="shape"]')!
      expect(shapePill).not.toBeNull()

      // Click the filter pill, then simulate macOS Chromium blurring focus to document.body while hovered.
      const nativeMatches = details.matches.bind(details)
      details.matches = ((selector: string) => selector === ':hover' ? true : nativeMatches(selector)) as typeof details.matches
      await act(async () => { shapePill.click() })
      expect(shapePill.getAttribute('aria-pressed')).toBe('true')
      await act(async () => {
        ;(document.activeElement as HTMLElement | null)?.blur()
      })
      expect(document.activeElement).toBe(document.body)
      expect(details.open).toBe(true)

      // A closed workspace actions menu is still present in the desktop DOM.
      const workspace = document.createElement('details')
      workspace.innerHTML = '<summary>Actions</summary><div role="menu"></div>'
      host!.append(workspace)
      workspace.open = true
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      expect(details.open).toBe(true)
      workspace.open = false
      // Pressing Escape must close the popover and return focus to <summary>.
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(details.open).toBe(false)
      expect(document.activeElement).toBe(summary)
    } finally {
      editor.dispose()
    }
  })
})
