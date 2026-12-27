// @vitest-environment jsdom
// Regression contracts for GitHub issues #8189 and #8190:
// - #8189: Figma 126 Stroke settings left-anchored floating popover, primary grid
//   icon button order ([sliders] before [⊞]), Basic/Dynamic/Brush segmented tabs,
//   Style (Solid/Dash/Custom) hiding dash controls on Solid, Width profile + Flip,
//   Join 3-icon segmented buttons, and direct Miter angle (°) editing.
// - #8190: Figma 126 Effects header removing non-native 3D pill, dark #1e1e1e
//   EffectsAddMenu with leading SVG icons, group separators & full-height layout,
//   single-row Shadow/Inner shadow + left-anchored floating settings popover
//   ordered Position (X/Y) -> Blur -> Spread -> Color [swatch + hex + opacity %]
//   with header type dropdown + blend droplet icon, and Figma default drop/inner
//   shadow values (X=0, Y=4, Blur=4, Spread=0, #000000 25%).
// Verification scope: jsdom DOM + Editor state + production CSS contract assertions.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, effect, figmaDefaultEffect, figmaDefaultStroke, node, paint, stroke, type DesignDocument } from './model'
import { pathNetwork } from './path-network'
import { angleDegToMiterLimit, flipWidthProfile, miterLimitToAngleDeg } from './FigmaStrokeSettingsPopover'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

function readCss(file: string): string {
  return readFileSync(new FileURL(`./${file}`, import.meta.url), 'utf8')
}

function setInputAndCommit(input: HTMLInputElement, value: string) {
  act(() => {
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

async function mountInspector(doc: DesignDocument, selectId: string, opts?: { uiMode?: 'figma' | 'sketch'; locale?: 'zh-CN' | 'en' }) {
  interfacePreference.set({ uiMode: opts?.uiMode ?? 'figma', locale: opts?.locale ?? 'zh-CN' })
  editor = new Editor(doc)
  editor.select([selectId])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const current = editor
  await act(async () => {
    root?.render(
      <div className="editor-shell" data-ui-mode={opts?.uiMode ?? 'figma'}>
        <div className="properties-workspace">
          <div className="properties-content">
            <PendingEditContext.Provider value={current}>
              <Inspector editor={current} />
            </PendingEditContext.Provider>
          </div>
        </div>
      </div>,
    )
  })
  return { editor: current, host }
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver
  }
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('#8189 Figma 126 Stroke settings left popover & primary grid button order', () => {
  test('pure math helpers convert SVG miterLimit <-> Figma Miter angle (°) and flip width profiles', () => {
    expect(miterLimitToAngleDeg(4)).toBe(28.96)
    expect(angleDegToMiterLimit(28.96)).toBeUndefined()
    expect(angleDegToMiterLimit(60)).toBe(2)
    expect(miterLimitToAngleDeg(2)).toBe(60)
    expect(angleDegToMiterLimit(180)).toBe(1)
    expect(angleDegToMiterLimit(15)).toBeCloseTo(7.6613, 4)
    expect(miterLimitToAngleDeg(7.6613)).toBe(15)
    expect(angleDegToMiterLimit(0)).toBeUndefined()
    expect(angleDegToMiterLimit(-10)).toBeUndefined()
    expect(angleDegToMiterLimit(200)).toBeUndefined()

    const flipped = flipWidthProfile([
      { position: 0, left: 1, right: 1 },
      { position: 1, left: 0, right: 0 },
    ])
    expect(flipped).toEqual([
      { position: 0, left: 0, right: 0 },
      { position: 1, left: 1, right: 1 },
    ])
  })

  test('primary grid places [sliders] before [⊞], keeps stroke section 2 rows by default without inline wall, and opens left-anchored Stroke settings popover', async () => {
    const doc = blank('8189 stroke')
    const frame = node('frame', 20, 20, 200, 140)
    frame.strokes = [{ ...figmaDefaultStroke(), cap: 'round', dash: '8 4' }]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]

    const { host: container } = await mountInspector(doc, frame.id, { uiMode: 'figma', locale: 'en' })
    const strokeSection = container.querySelector<HTMLElement>('[data-property-section="stroke"]')
    expect(strokeSection).not.toBeNull()

    // Even with non-default stroke properties, no inline wall or open dialog appears by default.
    expect(strokeSection?.querySelector('[data-testid="figma-stroke-advanced-body"]')).toBeNull()
    expect(strokeSection?.querySelector('[role="dialog"]')).toBeNull()
    expect(strokeSection?.querySelector('[data-testid="figma-individual-strokes-row"]')).toBeNull()

    // Button order in .figma-stroke-primary-grid: Position, Weight, [sliders] BEFORE [⊞].
    const grid = strokeSection?.querySelector<HTMLElement>('.figma-stroke-primary-grid')
    expect(grid).not.toBeNull()
    const slidersBtn = grid?.querySelector<HTMLButtonElement>('[data-testid="figma-stroke-advanced-toggle"]')
    const sidesBtn = grid?.querySelector<HTMLButtonElement>('[data-testid="figma-individual-strokes-toggle"]')
    expect(slidersBtn).not.toBeNull()
    expect(sidesBtn).not.toBeNull()
    expect((slidersBtn?.compareDocumentPosition(sidesBtn as Node) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(slidersBtn?.getAttribute('aria-haspopup')).toBe('dialog')
    expect(slidersBtn?.getAttribute('aria-expanded')).toBe('false')

    // Mock workspace & button geometry to confirm left-of-inspector placement.
    const workspace = container.querySelector<HTMLElement>('.properties-workspace')
    if (workspace) {
      vi.spyOn(workspace, 'getBoundingClientRect').mockReturnValue({
        left: 1180, top: 48, right: 1440, bottom: 900, width: 260, height: 852, x: 1180, y: 48, toJSON() {},
      } as DOMRect)
    }
    vi.spyOn(slidersBtn as HTMLElement, 'getBoundingClientRect').mockReturnValue({
      left: 1360, top: 320, right: 1384, bottom: 348, width: 24, height: 28, x: 1360, y: 320, toJSON() {},
    } as DOMRect)

    await act(async () => { slidersBtn?.click() })
    const dialog = container.querySelector<HTMLElement>('[data-testid="figma-stroke-settings-popover"][role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(slidersBtn?.getAttribute('aria-expanded')).toBe('true')
    expect(dialog?.getAttribute('aria-label')).toBe('Stroke settings')
    expect(Number.parseFloat(dialog?.style.left ?? '9999')).toBeLessThan(1180)
    // Right inspector still never expands an inline .figma-stroke-advanced-body.
    expect(strokeSection?.querySelector('[data-testid="figma-stroke-advanced-body"]')).toBeNull()

    // Escape closes the popover and restores focus to trigger.
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(container.querySelector('[data-testid="figma-stroke-settings-popover"]')).toBeNull()
    expect(document.activeElement).toBe(slidersBtn)

    // Reopen and close via close × button.
    await act(async () => { slidersBtn?.click() })
    expect(container.querySelector('[data-testid="figma-stroke-settings-popover"]')).not.toBeNull()
    const closeBtn = container.querySelector<HTMLButtonElement>('[data-testid="figma-stroke-settings-popover"] .figma-popover-close')
    await act(async () => { closeBtn?.click() })
    expect(container.querySelector('[data-testid="figma-stroke-settings-popover"]')).toBeNull()

    // Reopen and close via outside pointerdown.
    await act(async () => { slidersBtn?.click() })
    expect(container.querySelector('[data-testid="figma-stroke-settings-popover"]')).not.toBeNull()
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
    })
    expect(container.querySelector('[data-testid="figma-stroke-settings-popover"]')).toBeNull()
  })

  test('Stroke settings popover provides Basic/Dynamic/Brush tabs, Style Solid/Dash/Custom toggle, Join 3-icon segmented buttons, direct Miter angle (°), and Width profile flip', async () => {
    const doc = blank('8189 controls')
    const line = node('line', 0, 0, 120, 1)
    line.strokes = [figmaDefaultStroke()]
    const vec = node('vector', 0, 50, 100, 100)
    vec.strokes = [figmaDefaultStroke()]
    vec.network = pathNetwork('M 0 0 L 100 0 L 100 100 Z')
    doc.nodes[line.id] = line
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [line.id, vec.id]

    const { editor: ed, host: container } = await mountInspector(doc, line.id, { uiMode: 'figma', locale: 'en' })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="figma-stroke-advanced-toggle"]')?.click()
    })

    const dialog = () => container.querySelector<HTMLElement>('[data-testid="figma-stroke-settings-popover"]')
    expect(dialog()).not.toBeNull()

    // 1. Segmented Basic | Dynamic | Brush tablist.
    const tabs = [...(dialog()?.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]') ?? [])]
    expect(tabs.map(t => t.textContent)).toEqual(['Basic', 'Dynamic', 'Brush'])
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')

    // 2. Solid style hides dash/gap, Center on corners, and Dash offset rows.
    const styleTrigger = dialog()?.querySelector<HTMLButtonElement>('[data-testid="figma-stroke-style-select"]')
    expect(styleTrigger?.textContent).toContain('Solid')
    expect(dialog()?.querySelector('[data-testid="figma-stroke-dash-controls"]')).toBeNull()
    expect(dialog()?.querySelector('input[aria-label="Center on corners"]')).toBeNull()
    expect(dialog()?.querySelector('input[aria-label="Dash offset"]')).toBeNull()

    // Switching Style -> Dash adds '4 4' and shows dash/gap, Center on corners, and Dash offset.
    await act(async () => { styleTrigger?.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Style"] [role="option"][data-value="dash"]')?.click()
    })
    expect(ed.state.doc.nodes[line.id].strokes[0].dash).toBe('4 4')
    expect(dialog()?.querySelector('[data-testid="figma-stroke-dash-controls"]')).not.toBeNull()
    expect(dialog()?.querySelector('input[aria-label="Center on corners"]')).not.toBeNull()
    expect(dialog()?.querySelector('input[aria-label="Dash offset"]')).not.toBeNull()

    // Switching Style -> Custom allows multi-segment dash array.
    await act(async () => { dialog()?.querySelector<HTMLButtonElement>('[data-testid="figma-stroke-style-select"]')?.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Style"] [role="option"][data-value="custom"]')?.click()
    })
    const customDash = dialog()?.querySelector<HTMLInputElement>('[data-testid="figma-stroke-custom-dash-controls"] input[aria-label="Dashes"]')
    expect(customDash).not.toBeNull()
    setInputAndCommit(customDash as HTMLInputElement, '8 4 2 4')
    expect(ed.state.doc.nodes[line.id].strokes[0].dash).toBe('8 4 2 4')

    // Switching Style -> Solid clears dash and hides dash controls again.
    await act(async () => { dialog()?.querySelector<HTMLButtonElement>('[data-testid="figma-stroke-style-select"]')?.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Style"] [role="option"][data-value="solid"]')?.click()
    })
    expect(ed.state.doc.nodes[line.id].strokes[0].dash).toBe('')
    expect(dialog()?.querySelector('[data-testid="figma-stroke-dash-controls"]')).toBeNull()
    expect(dialog()?.querySelector('[data-testid="figma-stroke-custom-dash-controls"]')).toBeNull()

    // 3. Width profile select + Flip button.
    const flipBtn = () => dialog()?.querySelector<HTMLButtonElement>('[data-testid="figma-stroke-profile-flip"]')
    expect(flipBtn()?.disabled).toBe(true)
    await act(async () => { dialog()?.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Width profile"]')?.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Width profile"] [role="option"][data-value="taper"]')?.click()
    })
    expect(flipBtn()?.disabled).toBe(false)
    await act(async () => { flipBtn()?.click() })
    expect(ed.state.doc.nodes[line.id].strokes[0].widthProfile?.[0]).toMatchObject({ position: 0, left: 0, right: 0 })
    expect(ed.state.doc.nodes[line.id].strokes[0].widthProfile?.at(-1)).toMatchObject({ position: 1, left: 1, right: 1 })

    // 4. Join 3-icon segmented buttons + direct Miter angle (°) input.
    const joinGroup = dialog()?.querySelector<HTMLElement>('[data-testid="figma-stroke-join-segmented"]')
    const joinButtons = [...(joinGroup?.querySelectorAll<HTMLButtonElement>('button[data-join]') ?? [])]
    expect(joinButtons.map(b => b.dataset.join)).toEqual(['miter', 'bevel', 'round'])
    for (const btn of joinButtons) expect(btn.querySelector('svg')).not.toBeNull()
    expect(joinButtons[0]?.getAttribute('aria-pressed')).toBe('true')

    const miterInput = dialog()?.querySelector<HTMLInputElement>('[data-testid="figma-miter-angle-input"]')
    expect(miterInput).not.toBeNull()
    expect(miterInput?.getAttribute('aria-label')).toBe('Miter angle')
    expect(miterInput?.value).toBe('28.96')
    expect(dialog()?.querySelector('input[aria-label="Miter limit"]')).toBeNull()

    setInputAndCommit(miterInput as HTMLInputElement, '60°')
    expect(ed.state.doc.nodes[line.id].strokes[0].miterLimit).toBe(2)
    expect(dialog()?.querySelector<HTMLInputElement>('[data-testid="figma-miter-angle-input"]')?.value).toBe('60')

    setInputAndCommit(dialog()?.querySelector<HTMLInputElement>('[data-testid="figma-miter-angle-input"]') as HTMLInputElement, '28.96')
    expect(ed.state.doc.nodes[line.id].strokes[0].miterLimit).toBeUndefined()

    // Switching join to Bevel hides Miter angle row; switching back to Miter restores it.
    await act(async () => { joinButtons[1]?.click() })
    expect(ed.state.doc.nodes[line.id].strokes[0].join).toBe('bevel')
    expect(dialog()?.querySelector('[data-testid="figma-miter-angle-input"]')).toBeNull()
    await act(async () => { joinButtons[0]?.click() })
    expect(ed.state.doc.nodes[line.id].strokes[0].join).toBe('miter')
    expect(dialog()?.querySelector('[data-testid="figma-miter-angle-input"]')).not.toBeNull()

    // 5. Dynamic tab toggles dynamicStroke cleanly.
    await act(async () => { tabs[1]?.click() })
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true')
    const dynCheck = dialog()?.querySelector<HTMLInputElement>('input[aria-label="Enable dynamic stroke"]')
    expect(dynCheck).not.toBeNull()
    await act(async () => { dynCheck?.click() })
    expect(ed.state.doc.nodes[line.id].dynamicStroke).toEqual({ frequency: 4, wiggle: 2, smoothen: 0.5 })

    // 6. Brush tab shows hint on line and VectorBrushPanel on vector.
    await act(async () => { tabs[2]?.click() })
    expect(dialog()?.querySelector('[data-testid="figma-stroke-brush-panel"]')?.textContent).toContain('Vector layers support vector brushes')
    await act(async () => { ed.select([vec.id]) })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="figma-stroke-advanced-toggle"]')?.click()
    })
    const vecBrushTab = container.querySelector<HTMLButtonElement>('[data-testid="figma-stroke-tabs"] [data-stroke-tab="brush"]')
    await act(async () => { vecBrushTab?.click() })
    expect(container.querySelector('[data-testid="figma-stroke-brush-panel"] .vector-brush-panel')).not.toBeNull()
  })

  test('readOnly guard blocks mutations in Stroke settings popover and Sketch mode stays isolated', async () => {
    const doc = blank('8189 guards')
    const rect = node('rectangle', 0, 0, 100, 80)
    rect.strokes = [figmaDefaultStroke()]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const { editor: ed, host: container } = await mountInspector(doc, rect.id, { uiMode: 'figma', locale: 'zh-CN' })
    await act(async () => { ed.setMutationRestriction('Read only') })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="figma-stroke-advanced-toggle"]')?.click()
    })
    const dialog = container.querySelector<HTMLElement>('[data-testid="figma-stroke-settings-popover"]')
    expect(dialog).not.toBeNull()
    const bevelBtn = dialog?.querySelector<HTMLButtonElement>('[data-join="bevel"]')
    expect(bevelBtn?.disabled).toBe(true)
    await act(async () => { bevelBtn?.click() })
    expect(ed.state.doc.nodes[rect.id].strokes[0].join).toBe('miter')

    // Switch to Sketch: Figma stroke popover disappears and Sketch border controls remain isolated.
    await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
    expect(container.querySelector('[data-testid="figma-stroke-advanced-toggle"]')).toBeNull()
    expect(container.querySelector('[data-testid="figma-stroke-settings-popover"]')).toBeNull()
  })
})

describe('#8190 Figma 126 Effects add menu, header 3D pill removal & shadow settings left popover', () => {
  test('removes non-native 3D pill from Effects header, keeps 3D in dark iconized + menu with Shader/3D separators, and enforces dark #1e1e1e CSS', async () => {
    const doc = blank('8190 menu')
    const frame = node('frame', 0, 0, 200, 160)
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]

    const { editor: ed, host: container } = await mountInspector(doc, frame.id, { uiMode: 'figma', locale: 'en' })
    const effectsSection = container.querySelector<HTMLElement>('[data-property-section="effects"]')
    expect(effectsSection).not.toBeNull()

    // Non-native 3D quick-entry button is completely absent from Effects header.
    expect(effectsSection?.querySelector('[data-testid="inspector-3d-quick-entry"]')).toBeNull()
    expect(container.querySelector('[data-testid="inspector-3d-quick-entry"]')).toBeNull()

    // Open Effects "+" menu.
    const addTrigger = effectsSection?.querySelector<HTMLButtonElement>('button.figma-effects-add-trigger')
    expect(addTrigger).not.toBeNull()
    await act(async () => { addTrigger?.click() })

    const menu = document.querySelector<HTMLElement>('.figma-effects-menu[role="menu"]')
    expect(menu).not.toBeNull()

    // Every menuitem has a leading SVG icon while keeping exact pure text label.
    const items = [...(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])]
    expect(items.length).toBe(10)
    for (const item of items) {
      expect(item.querySelector('svg.figma-effect-kind-icon'), item.dataset.effectKind).not.toBeNull()
    }
    expect(items.map(i => i.dataset.effectKind)).toEqual([
      'shadow', 'inner-shadow', 'blur', 'background-blur', 'glass', 'noise', 'texture', 'shader', 'pose', 'perspective',
    ])

    // Group separators appear before Shader and before 3D transform (pose).
    const children = [...(menu?.children ?? [])]
    const separatorIndices = children
      .map((child, idx) => (child.getAttribute('role') === 'separator' ? idx : -1))
      .filter(idx => idx >= 0)
    expect(separatorIndices).toHaveLength(2)
    expect(children[separatorIndices[0] + 1]?.getAttribute('data-effect-kind')).toBe('shader')
    expect(children[separatorIndices[1] + 1]?.getAttribute('data-effect-kind')).toBe('pose')

    // Choosing 3D transform from "+" menu adds spatial.pose.
    await act(async () => {
      menu?.querySelector<HTMLButtonElement>('[data-effect-kind="pose"]')?.click()
    })
    expect(ed.state.doc.nodes[frame.id].spatial?.pose).toBeDefined()

    // Production CSS enforces Figma 126 dark #1e1e1e menu styling.
    const figmaCss = readCss('figma-editor-workspace.css')
    expect(figmaCss).toMatch(/\.figma-effects-menu\s*\{[^}]*background:\s*#1e1e1e;[^}]*color:\s*#ffffff;/s)
    expect(figmaCss).toMatch(/\.figma-effects-menu\s*>\s*\.figma-effects-menu-separator\s*\{[^}]*background:\s*#383838;/s)
  })

  test('new Figma drop shadow uses calibrated defaults (X=0, Y=4, Blur=4, Spread=0, #000000 25%) and renders single-row item + left floating popover in exact Figma 126 field order', async () => {
    expect(figmaDefaultEffect('shadow')).toMatchObject({
      kind: 'shadow',
      x: 0,
      y: 4,
      radius: 4,
      spread: 0,
      color: '#000000',
      opacity: 0.25,
      showShadowBehindNode: false,
    })
    expect(figmaDefaultEffect('inner-shadow')).toMatchObject({
      kind: 'inner-shadow',
      x: 0,
      y: 4,
      radius: 4,
      spread: 0,
      color: '#000000',
      opacity: 0.25,
    })

    const doc = blank('8190 shadow popover')
    const rect = node('rectangle', 20, 20, 160, 100)
    rect.fills = [paint('#ffffff')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const { editor: ed, host: container } = await mountInspector(doc, rect.id, { uiMode: 'figma', locale: 'en' })
    const workspace = container.querySelector<HTMLElement>('.properties-workspace')
    if (workspace) {
      vi.spyOn(workspace, 'getBoundingClientRect').mockReturnValue({
        left: 1180, top: 48, right: 1440, bottom: 900, width: 260, height: 852, x: 1180, y: 48, toJSON() {},
      } as DOMRect)
    }

    // Add Drop shadow via "+" menu -> calibrated Figma defaults + auto-opens left floating popover.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button.figma-effects-add-trigger')?.click()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('.figma-effects-menu [data-effect-kind="shadow"]')?.click()
    })

    const added = ed.state.doc.nodes[rect.id].effects[0]
    expect(added).toMatchObject({
      kind: 'shadow',
      x: 0,
      y: 4,
      radius: 4,
      spread: 0,
      color: '#000000',
      opacity: 0.25,
      showShadowBehindNode: false,
    })

    // Right inspector row is a single compact row [icon] [Drop shadow] [eye] [-].
    const row = container.querySelector<HTMLElement>('[data-testid="figma-shadow-effect-row"]')
    expect(row).not.toBeNull()
    const rowTrigger = row?.querySelector<HTMLButtonElement>('[data-testid="figma-effect-settings-trigger"]')
    expect(rowTrigger?.querySelector('svg.figma-effect-kind-icon')).not.toBeNull()
    expect(rowTrigger?.textContent).toBe('Drop shadow')
    expect(row?.querySelectorAll('.figma-effect-row-actions button')).toHaveLength(2)

    // Left floating popover auto-opened on create.
    const popover = () => container.querySelector<HTMLElement>('[data-testid="figma-effect-settings-popover"][role="dialog"]')
    expect(popover()).not.toBeNull()

    // Header has type dropdown, blend mode droplet button, and close × button.
    const typeSelect = popover()?.querySelector<HTMLButtonElement>('[data-testid="figma-effect-type-select"]')
    expect(typeSelect?.textContent).toContain('Drop shadow')
    const blendBtn = popover()?.querySelector<HTMLButtonElement>('[data-testid="effect-blend-select"]')
    expect(blendBtn?.querySelector('svg')).not.toBeNull()
    expect(popover()?.querySelector('.figma-popover-close')).not.toBeNull()

    // Body rows strictly follow Figma 126 order: Position (X, Y) -> Blur -> Spread -> Color [swatch + hex + opacity %].
    const rowOrder = [...(popover()?.querySelectorAll<HTMLElement>('[data-effect-row]') ?? [])].map(el => el.dataset.effectRow)
    expect(rowOrder).toEqual(['position', 'blur', 'spread', 'color'])
    const spinLabels = [...(popover()?.querySelectorAll<HTMLInputElement>('input[role="spinbutton"]') ?? [])]
      .map(el => [el.getAttribute('aria-label'), el.value])
    expect(spinLabels).toEqual([
      ['Offset X', '0'],
      ['Offset Y', '4'],
      ['Blur', '4'],
      ['Spread', '0'],
      ['Opacity %', '25'],
    ])
    const colorInput = popover()?.querySelector<HTMLInputElement>('input[aria-label="Shadow color"]')
    expect(colorInput?.value.toUpperCase()).toBe('#000000')
    expect(popover()?.querySelector('[data-testid="shadow-behind-node-toggle"]')).not.toBeNull()

    // Change blend mode via header droplet button.
    await act(async () => { blendBtn?.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Effect blend mode"] [role="option"][data-value="multiply"]')?.click()
    })
    expect(ed.state.doc.nodes[rect.id].effects[0].blend).toBe('multiply')
    expect(popover()?.querySelector<HTMLButtonElement>('[data-testid="effect-blend-select"]')?.getAttribute('data-non-normal')).toBe('true')

    // Switch type from Drop shadow -> Inner shadow in popover header.
    await act(async () => { typeSelect?.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Effect type"] [role="option"][data-value="inner-shadow"]')?.click()
    })
    expect(ed.state.doc.nodes[rect.id].effects[0].kind).toBe('inner-shadow')
    expect(popover()?.querySelector('[data-testid="shadow-behind-node-toggle"]')).toBeNull()

    // Undo restores Drop shadow cleanly.
    await act(async () => { ed.undo() })
    expect(ed.state.doc.nodes[rect.id].effects[0].kind).toBe('shadow')

    // Closing via Escape leaves only the compact single row (no inline .effect-fields).
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(popover()).toBeNull()
    expect(container.querySelector('[data-property-section="effects"] .effect-fields')).toBeNull()
  })

  test('existing shadow starts collapsed to 1 compact row, respects readOnly guard, and keeps Sketch isolated', async () => {
    const doc = blank('8190 existing & guards')
    const rect = node('rectangle', 0, 0, 120, 80)
    rect.effects = [figmaDefaultEffect('shadow')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const { editor: ed, host: container } = await mountInspector(doc, rect.id, { uiMode: 'figma', locale: 'zh-CN' })
    // Existing shadow does NOT auto-expand inline or auto-open popover.
    expect(container.querySelector('[data-testid="figma-shadow-effect-row"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="figma-effect-settings-popover"]')).toBeNull()
    expect(container.querySelector('[data-property-section="effects"] .effect-fields')).toBeNull()

    // Read-only disables editing inside the opened popover.
    await act(async () => { ed.setMutationRestriction('Read only') })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="figma-effect-settings-trigger"]')?.click()
    })
    const popover = container.querySelector<HTMLElement>('[data-testid="figma-effect-settings-popover"]')
    expect(popover).not.toBeNull()
    const behind = popover?.querySelector<HTMLInputElement>('input[aria-label="透明区域后显示"]')
    expect(behind?.disabled).toBe(true)

    // Sketch mode keeps Sketch's own shadow section and default effect('shadow') blur=8.
    expect(effect('shadow').radius).toBe(8)
    await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
    expect(container.querySelector('[data-testid="figma-shadow-effect-row"]')).toBeNull()
    expect(container.querySelector('[data-testid="figma-effect-settings-popover"]')).toBeNull()
  })
})
