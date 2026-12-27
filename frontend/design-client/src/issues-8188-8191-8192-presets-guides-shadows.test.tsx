// @vitest-environment jsdom
// Focused regression tests for GitHub issues #8188 (Figma 126 Frame Tool Device
// Presets Right Panel Parity), #8191 (Figma 126 Layout Guide Default Type,
// Auto-Open Popover & Settings Parity), and #8192 (Sketch 2026 Shadows
// Inspector Card Parity).
// Verification scope: React/jsdom mounted UI + real Editor & Rust WASM
// validation; CSS cascade text checks only (no GPU/Electron pixel claim).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { filterFramePresets, frameCategories, framePresets } from './frame-presets'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { validateKernelDocument } from './kernel/module'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { blank, defaultLayoutGrid, effect, node, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import {
  FIGMA_FRAME_PRESET_GROUPS_KEY,
  resetExpandedFigmaFrameGroups,
  SketchFrameTemplates,
} from './SketchTemplateBrowser'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root | undefined
let editor: Editor | undefined

function assertWasmValid(doc: DesignDocument) {
  expect(() => validateKernelDocument(JSON.stringify(doc))).not.toThrow()
}

async function flush() {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}

async function commitText(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flush()
  })
}

beforeEach(() => {
  localStorage.clear()
  resetExpandedFigmaFrameGroups()
  interfacePreference.reset()
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {}
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host.remove()
  document.body.replaceChildren()
  localStorage.clear()
  resetExpandedFigmaFrameGroups()
  interfacePreference.reset()
})

describe('#8188: Figma 126 Frame Tool Device Presets Right Panel Parity', () => {
  test('renders 9 collapsible Figma categories collapsed by default, remembers expanded state, omits Sketch/UI Kit chrome, and excludes fictional phones', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    editor = new Editor(blank('Figma Presets 8188'))
    editor.set({ tool: 'frame' })

    await act(async () => {
      root!.render(<SketchFrameTemplates editor={editor!} />)
      await flush()
    })

    const aside = host.querySelector<HTMLElement>('aside.inspector')!
    expect(aside).not.toBeNull()
    expect(aside.getAttribute('aria-label')).toBe('画板')
    expect(aside.querySelector('.panel-tabs b')).toBeNull()
    expect(aside.querySelector('.figma-frame-presets-title')?.textContent).toBe('画板')

    // No Sketch search input, no swap orientation checkbox, no UI Kit section.
    expect(aside.querySelector('.sketch-frame-template-tools')).toBeNull()
    expect(aside.querySelector('input[type="checkbox"]')).toBeNull()
    expect(aside.querySelector('input')).toBeNull()
    expect(aside.querySelector('[data-testid="figma-template-browser"]')).toBeNull()

    // Exactly 9 collapsible <details> categories matching Figma 126, all collapsed initially.
    const groups = [...aside.querySelectorAll<HTMLDetailsElement>('details.figma-frame-preset-group')]
    expect(groups.map(el => el.dataset.frameCategory)).toEqual(Object.keys(frameCategories))
    expect(groups).toHaveLength(9)
    expect(groups.every(el => !el.open)).toBe(true)
    expect(aside.querySelectorAll('.figma-frame-preset-items button')).toHaveLength(0)

    // English locale uses "Frame" title and localized category summaries.
    await act(async () => {
      interfacePreference.set({ locale: 'en' })
      await flush()
    })
    expect(aside.getAttribute('aria-label')).toBe('Frame')
    expect(aside.querySelector('.figma-frame-presets-title')?.textContent).toBe('Frame')
    expect(groups[0].querySelector('summary')?.textContent).toBe('Phone')
    expect(groups[8].querySelector('summary')?.textContent).toBe('Archive')

    // Expanding Phone shows real Figma 126 phones only (no fictional iPhone Duo / iPhone 18) and persists across remount.
    await act(async () => {
      groups[0].querySelector<HTMLElement>('summary')!.click()
      await flush()
    })
    expect(groups[0].open).toBe(true)
    expect(JSON.parse(localStorage.getItem(FIGMA_FRAME_PRESET_GROUPS_KEY) ?? '[]')).toEqual(['phone'])
    const phoneButtons = [...groups[0].querySelectorAll<HTMLButtonElement>('.figma-frame-preset-items button')]
    const phoneNames = phoneButtons.map(btn => btn.querySelector('span')?.textContent)
    expect(phoneNames[0]).toBe('iPhone 17')
    for (const fictional of ['iPhone Duo, Closed', 'iPhone Duo, Open', 'iPhone 18 Pro', 'iPhone 18 Pro Max']) {
      expect(phoneNames).not.toContain(fictional)
      expect(framePresets.some(p => p.name === fictional)).toBe(false)
      expect(filterFramePresets(fictional, 'all', 'figma')).toEqual([])
    }

    // Remounting preserves the remembered expanded group.
    await act(async () => {
      root!.unmount()
      root = createRoot(host)
      root.render(<SketchFrameTemplates editor={editor!} />)
      await flush()
    })
    const remountedPhone = host.querySelector<HTMLDetailsElement>('details[data-frame-category="phone"]')!
    expect(remountedPhone.open).toBe(true)
    expect(host.querySelector<HTMLDetailsElement>('details[data-frame-category="desktop"]')!.open).toBe(false)

    // Clicking a preset creates the exact frame and returns to select tool.
    const firstPhone = remountedPhone.querySelector<HTMLButtonElement>('.figma-frame-preset-items button')!
    await act(async () => {
      firstPhone.click()
      await flush()
    })
    expect(editor.state.tool).toBe('select')
    expect(editor.state.selection).toHaveLength(1)
    const created = editor.state.doc.nodes[editor.state.selection[0]]
    expect(created).toMatchObject({ kind: 'frame', name: 'iPhone 17', width: 402, height: 874 })
    assertWasmValid(editor.authoredDocument)

    // Read-only disables preset buttons without mutating.
    await act(async () => {
      editor!.setMutationRestriction('只读')
      await flush()
    })
    expect(remountedPhone.querySelector<HTMLButtonElement>('.figma-frame-preset-items button')!.disabled).toBe(true)

    // Negative control: Sketch mode retains its template browser, search box, and orientation swap.
    await act(async () => {
      editor!.setMutationRestriction(undefined)
      interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
      await flush()
    })
    const sketchAside = host.querySelector<HTMLElement>('aside.inspector')!
    expect(sketchAside.getAttribute('aria-label')).toBe('画框模板')
    expect(sketchAside.querySelector('.sketch-frame-template-tools input[aria-label="搜索画框预设"]')).not.toBeNull()
    expect(sketchAside.querySelector('.sketch-frame-template-tools input[type="checkbox"]')).not.toBeNull()
    expect(sketchAside.querySelectorAll('details.figma-frame-preset-group')).toHaveLength(0)
  })
})

describe('#8191: Figma 126 Layout Guide Default Type, Auto-Open Popover & Settings Parity', () => {
  test('defaultLayoutGrid returns 10px uniform grid, clicking + auto-opens compact 3-row popover, and uniform hides alignment', async () => {
    expect(defaultLayoutGrid()).toEqual({
      axis: 'uniform',
      count: 0,
      gutter: 0,
      margin: 0,
      color: '#ff0000',
      visible: true,
      opacity: 0.1,
      sectionSize: 10,
    })

    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Layout Guide 8191')
    doc.schemaVersion = 12
    const frame = node('frame', 0, 0, 400, 300)
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    editor = new Editor(doc)
    editor.select([frame.id])

    function LiveInspector() {
      useSyncExternalStore(editor!.subscribe, editor!.snapshot)
      return (
        <PendingEditContext.Provider value={editor!}>
          <Inspector editor={editor!} />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => {
      root!.render(<LiveInspector />)
      await flush()
    })

    // Click Layout guide '+' -> creates 10px Grid AND auto-opens settings popover.
    const addBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Add layout guide"]')!
    expect(addBtn).not.toBeNull()
    await act(async () => {
      addBtn.click()
      await flush()
    })

    const addedGrid = editor.state.doc.nodes[frame.id].layoutGrid ?? editor.state.doc.nodes[frame.id].layoutGrids?.[0]
    expect(addedGrid).toMatchObject({
      axis: 'uniform',
      sectionSize: 10,
      color: '#ff0000',
      opacity: 0.1,
      visible: true,
    })
    assertWasmValid(editor.authoredDocument)

    // Row trigger displays "Grid 10px" and includes dropdown chevron indicator.
    const rowTrigger = host.querySelector<HTMLButtonElement>('.layout-guide-trigger')!
    expect(rowTrigger).not.toBeNull()
    expect(rowTrigger.textContent).toContain('Grid 10px')
    expect(rowTrigger.querySelector('.layout-guide-trigger-chevron')).not.toBeNull()
    expect(rowTrigger.getAttribute('aria-expanded')).toBe('true')

    // Popover auto-opened immediately without a second click.
    const popover = host.querySelector<HTMLElement>('.layout-guide-popover[role="dialog"]')!
    expect(popover).not.toBeNull()
    // Popover top bar directly hosts the [Grid/Columns/Rows] type selector + Close (no static heading).
    const heading = popover.querySelector<HTMLElement>('.layout-guide-popover-heading')!
    expect(heading.querySelector('strong')).toBeNull()
    const axisTrigger = heading.querySelector<HTMLButtonElement>('button[aria-label="Grid direction"]')!
    expect(axisTrigger).not.toBeNull()
    expect(axisTrigger.textContent).toContain('Grid')
    expect(heading.querySelector('button[aria-label="Close"]')).not.toBeNull()

    // Uniform mode hides irrelevant Grid alignment select and merges color + opacity on one row.
    expect(popover.querySelector('button[aria-label="Grid alignment"]')).toBeNull()
    const sizeInput = popover.querySelector<HTMLInputElement>('input[aria-label="Section size"]')!
    expect(sizeInput).not.toBeNull()
    expect(sizeInput.value).toBe('10')
    expect(sizeInput.closest('.number-field')?.querySelector('.number-scrub')?.textContent).toBe('Size')
    const colorRow = popover.querySelector<HTMLElement>('[data-testid="layout-guide-color-row"]')!
    expect(colorRow).not.toBeNull()
    expect(colorRow.querySelector('.color-swatch-trigger')).not.toBeNull()
    expect(colorRow.querySelector<HTMLInputElement>('input[aria-label="Opacity %"]')?.value).toBe('10')

    // Switch Grid -> Columns: reveals Grid alignment and restores valid 12-column stretch grid.
    await act(async () => {
      axisTrigger.click()
      await flush()
    })
    const colOption = document.body.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Grid direction"] [role="option"][data-value="column"]')!
    expect(colOption).not.toBeNull()
    await act(async () => {
      colOption.click()
      await flush()
    })
    const colGrid = editor.state.doc.nodes[frame.id].layoutGrids?.[0] ?? editor.state.doc.nodes[frame.id].layoutGrid
    expect(colGrid).toMatchObject({ axis: 'column', count: 12, gutter: 20, alignment: 'stretch' })
    expect(colGrid?.sectionSize).toBeUndefined()
    expect(popover.querySelector('button[aria-label="Grid alignment"]')).not.toBeNull()
    assertWasmValid(editor.authoredDocument)

    // Switch Columns -> Grid (no prior sectionSize): defaults to 10px (not 32px) and hides alignment again.
    await act(async () => {
      heading.querySelector<HTMLButtonElement>('button[aria-label="Grid direction"]')!.click()
      await flush()
    })
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Grid direction"] [role="option"][data-value="uniform"]')!.click()
      await flush()
    })
    const backToGrid = editor.state.doc.nodes[frame.id].layoutGrids?.[0] ?? editor.state.doc.nodes[frame.id].layoutGrid
    expect(backToGrid).toMatchObject({ axis: 'uniform', sectionSize: 10, count: 0, gutter: 0 })
    expect(popover.querySelector('button[aria-label="Grid alignment"]')).toBeNull()
    assertWasmValid(editor.authoredDocument)

    // Locked frame refuses adding or auto-opening popover.
    const lockedFrame = node('frame', 500, 0, 200, 200)
    lockedFrame.locked = true
    editor.change('add locked frame', draft => {
      draft.nodes[lockedFrame.id] = lockedFrame
      draft.pages[0].children.push(lockedFrame.id)
    })
    await act(async () => {
      root!.render(
        <PendingEditContext.Provider value={editor!}>
          <LayoutGuidePanel editor={editor!} frame={editor!.state.doc.nodes[lockedFrame.id]} ids={[lockedFrame.id]} compact />
        </PendingEditContext.Provider>,
      )
      await flush()
    })
    const lockedAdd = host.querySelector<HTMLButtonElement>('button[aria-label="Add layout guide"]')!
    expect(lockedAdd.disabled).toBe(true)
    expect(host.querySelector('.layout-guide-popover')).toBeNull()
  })
})

describe('#8192: Sketch 2026 Shadows Inspector Card Parity', () => {
  test('renders 2-row compact shadow card, auto-opens color popover with blend footer, removes Figma behind-node toggle, and aligns X:0 Y:4 Blur:8 Spread:0 #000000 25%', async () => {
    expect(effect('shadow')).toMatchObject({
      kind: 'shadow',
      x: 0,
      y: 4,
      radius: 8,
      spread: 0,
      color: '#000000',
      opacity: 0.25,
    })

    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch Shadows 8192')
    doc.schemaVersion = 12
    const rect = node('rectangle', 20, 20, 120, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    editor = new Editor(doc)
    editor.select([rect.id])

    function LiveInspector() {
      useSyncExternalStore(editor!.subscribe, editor!.snapshot)
      return (
        <PendingEditContext.Provider value={editor!}>
          <Inspector editor={editor!} />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => {
      root!.render(<LiveInspector />)
      await flush()
    })

    // Click Shadows '+' -> adds calibrated Sketch 2026 shadow AND auto-opens Color popover.
    const addShadow = host.querySelector<HTMLButtonElement>('[data-property-section="shadows"] button[aria-label="添加阴影"]')!
    expect(addShadow).not.toBeNull()
    await act(async () => {
      addShadow.click()
      await flush()
    })

    const created = editor.state.doc.nodes[rect.id].effects[0]
    expect(created).toMatchObject({
      kind: 'shadow',
      x: 0,
      y: 4,
      radius: 8,
      spread: 0,
      color: '#000000',
      opacity: 0.25,
      shadowKnockout: true,
      sketchShadowOffset: true,
    })
    assertWasmValid(editor.authoredDocument)

    // Color popover auto-opened with Custom/Variables tabs and bottom Blend Mode selector.
    const colorPopover = document.body.querySelector<HTMLElement>('.property-color-popover[role="dialog"]')!
    expect(colorPopover).not.toBeNull()
    const blendFooter = colorPopover.querySelector<HTMLElement>('[data-testid="sketch-color-popover-blend"]')!
    expect(blendFooter).not.toBeNull()
    const blendTrigger = blendFooter.querySelector<HTMLButtonElement>('button[aria-label="效果混合模式"]')!
    expect(blendTrigger).not.toBeNull()
    await act(async () => {
      blendTrigger.click()
      await flush()
    })
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="效果混合模式"] [role="option"][data-value="multiply"]')!.click()
      await flush()
    })
    expect(editor.state.doc.nodes[rect.id].effects[0].blend).toBe('multiply')

    // Inspect the 2-row compact shadow card in the Shadows section.
    const shadowsSection = host.querySelector<HTMLElement>('[data-property-section="shadows"]')!
    const compactRow = shadowsSection.querySelector<HTMLElement>('.sketch-style-row-compact[data-sketch-compact="true"]')!
    expect(compactRow).not.toBeNull()
    // No redundant "阴影 1" disclosure title row, no inline blend mode, no leaked Figma "透明区域后显示" toggle.
    expect(compactRow.querySelector('.sketch-style-header')).toBeNull()
    expect(shadowsSection.querySelector('button[aria-label="效果混合模式"]')).toBeNull()
    expect(shadowsSection.querySelector('[data-testid="sketch-shadow-behind-node-toggle"]')).toBeNull()
    expect(shadowsSection.querySelector('input[aria-label="透明区域后显示"]')).toBeNull()
    expect(shadowsSection.textContent).not.toContain('透明区域后显示')

    // Row 1: switch + circular color swatch + editable #000000 hex + 25% opacity.
    expect(compactRow.querySelector<HTMLInputElement>('input[role="switch"].sketch-style-check')?.checked).toBe(true)
    const colorLine = compactRow.querySelector<HTMLElement>('[data-testid="sketch-shadow-color-line"]')!
    expect(colorLine.querySelector('[data-swatch-shape="circle"] .color-swatch-trigger')).not.toBeNull()
    expect(colorLine.querySelector('.sketch-hex-hash')?.textContent).toBe('#')
    const hexInput = colorLine.querySelector<HTMLInputElement>('input[aria-label="阴影颜色值"]')!
    expect(hexInput).not.toBeNull()
    expect(hexInput.value).toBe('000000')
    const opacityInput = colorLine.querySelector<HTMLInputElement>('input[aria-label="不透明度 %"]')!
    expect(opacityInput.value).toBe('25')

    // Editing inline hex updates shadow color directly.
    await commitText(hexInput, '336699')
    expect(editor.state.doc.nodes[rect.id].effects[0].color.toLowerCase()).toBe('#336699')

    // Row 2: [↳] indent + 4 horizontal metric cells [X, Y, Blur, Spread].
    const metrics = compactRow.querySelector<HTMLElement>('[data-testid="sketch-shadow-metrics"]')!
    expect(metrics.querySelector('.sketch-shadow-indent')).not.toBeNull()
    const metricInputs = [...metrics.querySelectorAll<HTMLInputElement>('input[role="spinbutton"]')]
    expect(metricInputs.map(input => [input.getAttribute('aria-label'), input.value])).toEqual([
      ['偏移 X', '0'],
      ['偏移 Y', '4'],
      ['模糊', '8'],
      ['扩展', '0'],
    ])
    await commitText(metricInputs[1], '6')
    expect(editor.state.doc.nodes[rect.id].effects[0].y).toBe(6)

    // Clicking Inner Shadows '+' adds compact 2-row inner shadow and switches the open color popover cleanly (no stacking).
    const addInner = host.querySelector<HTMLButtonElement>('[data-property-section="inner-shadows"] button[aria-label="添加内阴影"]')!
    await act(async () => {
      addInner.click()
      await flush()
    })
    expect(document.body.querySelectorAll('.property-color-popover[role="dialog"]')).toHaveLength(1)
    expect(host.querySelector('[data-property-section="inner-shadows"] [data-testid="sketch-shadow-metrics"]')).not.toBeNull()
    expect(host.querySelector('[data-property-section="inner-shadows"] button[aria-label="效果混合模式"]')).toBeNull()

    // CSS contract check: 4-column horizontal metric row & circular swatch.
    const cardCss = readFileSync(join(process.cwd(), 'src', 'sketch-shadow-card.css'), 'utf8')
    expect(cardCss).toContain('grid-template-columns: 14px repeat(4, minmax(0, 1fr))')
    expect(cardCss).toContain('border-radius: 50%')
  })
})
