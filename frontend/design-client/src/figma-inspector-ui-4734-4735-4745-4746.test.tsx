// @vitest-environment jsdom
// Focused regression contracts for #4734, #4735, #4745 and #4746:
// - Figma Section/Component inspector header wrapping, space-between alignment
//   line icons + baseline icon, and the Layers header overflow guard.
// - Compact solid Stroke row, unambiguous multi-select Min/Max captions, and
//   Selection colors title/count spacing.
// - Pending-edit color-swatch alert wrapping, flushing, and automatic clearing.
// - Dev Mode unit bar padding, StrokeProfilePanel compact English labels, and
//   NodeExportPanel Presets width.
// DOM/CSS contracts only: no real Electron GPU window or pixel acceptance is claimed.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'
import { act, useSyncExternalStore, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { LayoutPanel } from './LayoutPanel'
import { DevInspector } from './DevInspector'
import { StrokeProfilePanel } from './StrokeProfilePanel'
import { NodeExportPanel } from './NodeExportPanel'
import { MultiSelectionLayoutControls } from './MultiSelectionLayoutControls'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { SolidFillColorInput } from './ColorPickerPopover'
import { PendingEditContext } from './pending-edit-context'
import { pendingEditsChanged, registerPendingEdit } from './pending-edits'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, node, paint, stroke, type DesignDocument, type DesignNode } from './model'

const dir = path.dirname(fileURLToPath(import.meta.url))
const readCss = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8')
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()

function rulesFor(cssText: string, selector: string) {
  const root = postcss.parse(cssText)
  const matches: postcss.Rule[] = []
  root.walkRules(rule => {
    let full = normalize(rule.selector)
    for (let parent = rule.parent; parent && parent.type === 'rule'; parent = parent.parent)
      full = `${normalize((parent as postcss.Rule).selector)} ${full}`
    if (full.split(',').map(normalize).includes(normalize(selector))) matches.push(rule)
  })
  return matches
}

function declarations(cssText: string, selector: string) {
  const matches = rulesFor(cssText, selector)
  expect(matches.length, selector).toBeGreaterThan(0)
  return Object.fromEntries(matches.flatMap(match => match.nodes
    .filter((item): item is postcss.Declaration => item.type === 'decl')
    .map(item => [item.prop, item.value])))
}

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

function makeEditor(doc: DesignDocument) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

async function render(element: ReactElement) {
  if (!host) {
    host = document.createElement('div')
    document.body.append(host)
  }
  if (!root) root = createRoot(host)
  await act(async () => { root!.render(element) })
  return host
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  document.body.replaceChildren()
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  for (const ed of editors.splice(0)) ed.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function rect(name = 'Rect') {
  const n = node('rectangle', 0, 0, 80, 60)
  n.name = name
  return n
}

describe('#4734 Figma inspector header, auto-layout alignment icons and Layers header', () => {
  test('Section and Component header titles stay readable with wrapping action cluster and compact status actions', async () => {
    const doc = blank('Header 4734')
    const section = node('section', 0, 0, 320, 220)
    const component = node('frame', 400, 0, 120, 80)
    component.component = { variants: {}, properties: {} }
    doc.nodes = { [section.id]: section, [component.id]: component }
    doc.pages[0].children = [section.id, component.id]
    const ed = makeEditor(doc)
    ed.select([section.id])

    const view = await render(
      <PendingEditContext.Provider value={ed}><Inspector editor={ed} /></PendingEditContext.Provider>,
    )
    expect(view.querySelector('.property-selection-title')?.textContent).toContain('Section')
    const check = view.querySelector<HTMLButtonElement>('.design-status-check')
    expect(check?.textContent?.trim()).toBe('Check designs')

    await act(async () => { ed.select([component.id]) })
    const title = view.querySelector('.property-selection-title h2')
    expect(title?.textContent).toBe('Component')

    const css = readCss('figma-editor-workspace.css')
    expect(declarations(css, '.editor-shell[data-ui-mode="figma"] .properties-content .property-selection-context'))
      .toMatchObject({ 'flex-wrap': 'wrap' })
    expect(declarations(css, '.property-selection-title')).toMatchObject({ flex: '0 0 auto', 'max-width': '100%' })
    expect(declarations(css, '.property-context-actions')).toMatchObject({ 'flex-wrap': 'wrap', 'justify-content': 'flex-end' })
    expect(declarations(css, '.editor-shell[data-ui-mode="figma"] .property-context-actions > button.design-status-check'))
      .toMatchObject({ width: 'auto', 'white-space': 'nowrap' })
  })

  test('Space-between horizontal and vertical auto layout render three compact alignment-line icons and a baseline icon', async () => {
    const doc = blank('Align 4734')
    doc.schemaVersion = 38
    const frame = node('frame', 0, 0, 240, 80)
    frame.layout = { ...defaultLayout(), mode: 'horizontal', justify: 'space-between', align: 'start', gap: 12, padding: [8, 8, 8, 8] }
    const child = rect()
    frame.children = [child.id]
    doc.nodes = { [frame.id]: frame, [child.id]: child }
    doc.pages[0].children = [frame.id]
    const ed = makeEditor(doc)
    ed.select([frame.id])

    function Harness() {
      const state = useSyncExternalStore(ed.subscribe, ed.panelSnapshot)
      return <PendingEditContext.Provider value={ed}>
        <LayoutPanel editor={ed} node={state.doc.nodes[frame.id]} ids={[frame.id]} />
      </PendingEditContext.Provider>
    }

    await render(<Harness />)
    const pad = document.querySelector<HTMLElement>('.align-pad[data-auto-flow="horizontal"]')!
    expect(pad).not.toBeNull()
    const buttons = [...pad.querySelectorAll<HTMLButtonElement>('button')]
    expect(buttons).toHaveLength(3)
    for (const button of buttons) {
      expect(button.querySelector('svg.align-line-icon')).not.toBeNull()
      expect(button.textContent?.trim()).toBe('')
    }
    const baseline = document.querySelector<HTMLButtonElement>('button.align-baseline')!
    expect(baseline.querySelector('svg.align-baseline-icon')).not.toBeNull()
    expect(baseline.getAttribute('aria-label')).toBe('Text baseline')
    expect(baseline.getAttribute('title')).toBe('Text baseline')

    await act(async () => {
      ed.updateProperties([frame.id], target => { target.layout = { ...target.layout!, mode: 'vertical', justify: 'space-between' } }, 'vertical auto gap')
    })
    const verticalPad = document.querySelector<HTMLElement>('.align-pad[data-auto-flow="vertical"]')!
    const verticalButtons = [...verticalPad.querySelectorAll<HTMLButtonElement>('button')]
    expect(verticalButtons).toHaveLength(3)
    for (const button of verticalButtons) expect(button.querySelector('svg.align-line-icon')).not.toBeNull()

    const css = readCss('figma-editor-workspace.css')
    expect(declarations(css, '.editor-shell[data-ui-mode="figma"] .figma-autolayout-align-gap .align-pad[data-auto-flow]'))
      .toMatchObject({ 'grid-template-columns': 'repeat(3, 22px)' })
    const autoButton = declarations(css, '.editor-shell[data-ui-mode="figma"] .figma-autolayout-align-gap .align-pad[data-auto-flow] button')
    expect(autoButton).toMatchObject({ width: '22px', height: '22px' })
    expect(autoButton['grid-column']).toBeUndefined()
    expect(css).not.toContain('.align-pad[data-auto-flow="horizontal"] button')
    expect(css).not.toContain('.align-pad[data-auto-flow="vertical"] button')
  })

  test('Layers header tabs shrink and ellipsize inside their own track instead of overlapping action icons', () => {
    const css = readCss('figma-editor-workspace.css')
    expect(declarations(css, '.editor-shell[data-ui-mode="figma"] .layer-heading')).toMatchObject({ overflow: 'hidden' })
    expect(declarations(css, '.editor-shell[data-ui-mode="figma"] .layer-heading .layer-tabs'))
      .toMatchObject({ flex: '1 1 0', 'min-width': '0', overflow: 'hidden' })
    expect(declarations(css, '.editor-shell[data-ui-mode="figma"] .layer-heading .layer-tabs button')).toMatchObject({
      flex: '0 1 auto', 'min-width': '0', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap',
    })
    expect(declarations(css, '.editor-shell[data-ui-mode="figma"] .layer-heading > button')).toMatchObject({
      width: '22px', flex: '0 0 auto', 'z-index': '1',
    })
  })
})

describe('#4735 Stroke compact row, multi-select size captions and Selection colors heading', () => {
  test('short hex Stroke row opts into the compact single-line layout while wide-gamut stroke keeps wrapping', async () => {
    const doc = blank('Stroke 4735')
    const shape = rect()
    shape.fills = [paint('#303344')]
    shape.strokes = [stroke('#303344')]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const ed = makeEditor(doc)
    ed.select([shape.id])

    const view = await render(
      <PendingEditContext.Provider value={ed}><Inspector editor={ed} /></PendingEditContext.Provider>,
    )
    const strokeRow = view.querySelector<HTMLElement>('[data-property-section="stroke"] .paint-color-row[data-inline-solid]')!
    expect(strokeRow.hasAttribute('data-compact-readout')).toBe(true)
    expect([...strokeRow.children].map(child => child.className)).toEqual(['color-input', 'paint-inline-color', 'paint-inline-alpha', 'paint-options-icon-trigger'])
    expect(strokeRow.querySelector<HTMLInputElement>('.paint-inline-color')!.value).toBe('303344')
    const fillRow = view.querySelector<HTMLElement>('[data-property-section="fill"] .paint-color-row[data-inline-solid]')!
    expect(fillRow.hasAttribute('data-compact-readout')).toBe(true)

    await act(async () => {
      ed.updateProperties([shape.id], target => {
        target.strokes[0].paint.color = 'color(srgb 1 0.541 0.282 / 0.8)'
      }, 'wide stroke')
    })
    expect(view.querySelector('[data-property-section="stroke"] .paint-color-row[data-inline-solid]')?.hasAttribute('data-compact-readout')).toBe(false)

    const css = readCss('figma-editor-workspace.css')
    const strokeBase = '.editor-shell[data-ui-mode="figma"] .inspector [data-property-section="stroke"] .figma-paint-item'
    const compact = `${strokeBase}:has(> .paint-editor > .paint-color-row[data-inline-solid][data-compact-readout])`
    expect(declarations(css, compact)).toMatchObject({
      'grid-template-columns': 'minmax(0, 1fr) auto', 'align-items': 'center', 'column-gap': '2px',
    })
    expect(declarations(css, `${strokeBase} > .paint-editor > .paint-color-row[data-inline-solid][data-compact-readout]`)).toMatchObject({
      'grid-column': '1', 'grid-row': '1', display: 'flex', 'flex-wrap': 'nowrap', 'min-width': '0',
    })
    expect(declarations(css, `${compact} > .figma-paint-row-actions`)).toMatchObject({
      'grid-column': '2', 'grid-row': '1', 'justify-self': 'end', order: '0', height: '28px', 'margin-top': '0',
    })
  })

  test('multi-select Min/Max captions stay compact with full accessible names and unclipped CSS', async () => {
    const doc = blank('MinMax 4735')
    const stack = node('frame', 0, 0, 240, 120)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12 }
    const a = rect('A'), b = rect('B')
    stack.children = [a.id, b.id]
    doc.nodes = { [stack.id]: stack, [a.id]: a, [b.id]: b }
    doc.pages[0].children = [stack.id]
    const ed = makeEditor(doc)
    ed.select([a.id, b.id])

    const view = await render(
      <PendingEditContext.Provider value={ed}>
        <MultiSelectionLayoutControls editor={ed} nodes={[a, b]} />
      </PendingEditContext.Provider>,
    )
    const captions = [...view.querySelectorAll('.figma-minmax-disclosure .number-field > span')].map(el => el.textContent)
    expect(captions).toEqual(['Min W', 'Min H', 'Max W', 'Max H'])
    expect(captions.every(caption => !caption?.includes('...'))).toBe(true)
    expect(view.querySelector('input[aria-label="Minimum width"]')).not.toBeNull()
    expect(view.querySelector('input[aria-label="Maximum height"]')).not.toBeNull()
    const css = readCss('figma-editor-workspace.css')
    const scrub = '.editor-shell[data-ui-mode="figma"] .inspector .figma-minmax-disclosure .number-field > .number-scrub'
    expect(declarations(css, scrub)).toMatchObject({ 'max-width': 'none', overflow: 'visible', 'text-overflow': 'clip' })
  })

  test('Selection colors heading keeps an explicit gap and whitespace before the count', async () => {
    const doc = blank('SelColors 4735')
    const frame = node('frame', 0, 0, 200, 120)
    frame.fills = []
    const one = rect('One'); one.fills = [paint('#3366ff')]
    const two = rect('Two'); two.fills = [paint('#ff6633')]
    frame.children = [one.id, two.id]
    doc.nodes = { [frame.id]: frame, [one.id]: one, [two.id]: two }
    doc.pages[0].children = [frame.id]
    const ed = makeEditor(doc)
    ed.select([frame.id])

    const view = await render(
      <PendingEditContext.Provider value={ed}><SelectionColorsPanel editor={ed} /></PendingEditContext.Provider>,
    )
    const header = view.querySelector<HTMLElement>('.selection-colors-header')!
    expect(header.querySelector('.selection-colors-title')?.textContent).toBe('Selection colors')
    expect(header.querySelector('.selection-colors-count')?.textContent).toBe('2')
    expect(header.textContent).toContain('Selection colors 2')
    expect(header.textContent).not.toContain('Selection colors2')

    const css = readCss('figma-editor-workspace.css')
    expect(declarations(css, '.selection-colors-header')).toMatchObject({
      display: 'flex', gap: '6px',
    })
    expect(declarations(css, '.editor-shell[data-ui-mode="figma"] .inspector .selection-colors-header'))
      .toMatchObject({ 'justify-content': 'flex-start' })
    expect(declarations(css, '.selection-colors-count')).toMatchObject({
      'margin-inline-start': '0', 'font-variant-numeric': 'tabular-nums',
    })
  })
})

describe('#4745 blocked Fill color-swatch feedback flushes, clears and wraps', () => {
  function colorFixture() {
    const doc = blank('Color 4745')
    const shape = rect()
    shape.fills = [paint('#3366ff')]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const ed = makeEditor(doc)
    ed.select([shape.id])
    const target = { kind: 'solid-fill' as const, nodeId: shape.id, fillId: shape.fills[0].id, fillIndex: 0 }
    return { ed, shape, target }
  }

  test('invalid pending edit produces a full wrapping floating alert that clears when the pending edit ends or Escape is pressed', async () => {
    const { ed, target } = colorFixture()
    let pending = true
    const unregister = registerPendingEdit(ed, { dirty: () => pending, commit: () => false })

    const view = await render(
      <PendingEditContext.Provider value={ed}>
        <SolidFillColorInput target={target} value="#3366ff" label="Fill color" />
      </PendingEditContext.Provider>,
    )
    const trigger = view.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
    await act(async () => { trigger.click() })

    const alert = document.body.querySelector<HTMLElement>('.color-input-alert')
    expect(alert).not.toBeNull()
    expect(alert!.getAttribute('role')).toBe('alert')
    expect(alert!.textContent).toContain('Linked fills must be converted to local fills before editing')
    expect(view.querySelector('.color-input > [role="alert"]')).toBeNull()
    expect(alert!.closest('.color-input')).toBeNull()
    expect(alert!.style.left).toMatch(/px$/)
    expect(alert!.style.maxWidth).toMatch(/px$/)
    expect(trigger.getAttribute('title')).toContain('Linked fills must be converted to local fills before editing')

    const css = readCss('styles.css')
    expect(declarations(css, '.color-input-alert')).toMatchObject({
      position: 'fixed', 'white-space': 'normal', 'overflow-wrap': 'anywhere', 'pointer-events': 'none',
    })

    await act(async () => { pending = false; pendingEditsChanged(ed) })
    expect(document.body.querySelector('.color-input-alert')).toBeNull()

    pending = true
    await act(async () => { trigger.click() })
    expect(document.body.querySelector('.color-input-alert')).not.toBeNull()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('.color-input-alert')).toBeNull()
    unregister()
  })

  test('Inspector invalid opacity draft reverts on swatch focus and opens the fill picker without mutation', async () => {
    const { ed } = colorFixture()
    const before = ed.authoredDocument
    const version = ed.state.version
    const view = await render(
      <PendingEditContext.Provider value={ed}><Inspector editor={ed} /></PendingEditContext.Provider>,
    )
    const opacity = view.querySelector<HTMLInputElement>('[data-property-section="appearance"] input[aria-label="Opacity %"]')!
    expect(opacity).not.toBeNull()
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      opacity.focus()
      setter.call(opacity, '250')
      opacity.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const swatch = view.querySelector<HTMLButtonElement>('[data-property-section="fill"] .color-swatch-trigger')!
    expect(opacity.value).toBe('250')
    await act(async () => { swatch.focus() })
    expect(opacity.value).toBe('100')
    expect(ed.authoredDocument).toEqual(before)
    expect(ed.state.version).toBe(version)
    await act(async () => { swatch.click() })
    expect(document.body.querySelector('.property-color-popover')).not.toBeNull()
    expect(document.body.querySelector('.color-input-alert')).toBeNull()
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(ed.authoredDocument).toEqual(before)
  })

  test('a valid pending edit is committed before opening the fill color picker', async () => {
    const { ed, target } = colorFixture()
    let pending = true
    let commits = 0
    registerPendingEdit(ed, {
      dirty: () => pending,
      commit: () => { commits++; pending = false; return true },
    })
    const view = await render(
      <PendingEditContext.Provider value={ed}>
        <SolidFillColorInput target={target} value="#3366ff" label="Fill color" />
      </PendingEditContext.Provider>,
    )
    const trigger = view.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
    await act(async () => { trigger.click() })
    expect(commits).toBe(1)
    expect(document.body.querySelector('.property-color-popover')).not.toBeNull()
    expect(document.body.querySelector('.color-input-alert')).toBeNull()
  })
})

describe('#4746 Dev Mode unit bar padding, StrokeProfilePanel labels and Export presets width', () => {
  test('Dev Mode unit bar receives padded section alignment and a bottom divider', async () => {
    const doc = blank('Dev 4746')
    doc.schemaVersion = 10
    const text = node('text', 0, 0, 120, 32)
    text.text = 'Founder'
    text.fills = [paint('#111111')]
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    const ed = makeEditor(doc)
    ed.select([text.id])

    const view = await render(
      <DevInspector editor={ed} document={ed.state.doc} page={ed.state.page}
        selection={[text.id]} locale="en" syntax="css" onSyntaxChange={() => {}} />,
    )
    expect(view.querySelector('.dev-inspector > .dev-unit-bar')).not.toBeNull()
    const css = readCss('chrome-polish.css')
    expect(declarations(css, '.dev-inspector > .dev-unit-bar')).toMatchObject({
      display: 'flex', 'align-items': 'center', padding: '10px 12px',
      'border-bottom': '1px solid var(--workspace-border)',
    })
  })

  test('StrokeProfilePanel English width-point labels keep their point number without long captions', async () => {
    const doc = blank('Profile 4746')
    const line = node('line', 0, 0, 120, 1)
    line.strokes = [{ ...stroke('#303344', 4), widthProfile: [{ position: 0.5, left: 1, right: 2 }] }]
    doc.nodes[line.id] = line
    doc.pages[0].children = [line.id]
    const ed = makeEditor(doc)
    ed.select([line.id])

    const view = await render(
      <PendingEditContext.Provider value={ed}>
        <StrokeProfilePanel n={ed.state.doc.nodes[line.id]} index={0} editor={ed} update={() => {}} />
      </PendingEditContext.Provider>,
    )
    const captions = [...view.querySelectorAll('.profile-point .number-scrub')].map(el => el.textContent?.trim())
    expect(captions).toEqual(['Pos 1 (%)', 'Left 1', 'Right 1'])
    const inputs = [...view.querySelectorAll<HTMLInputElement>('.profile-point input')].map(input => input.getAttribute('aria-label'))
    expect(inputs).toEqual(['Position 1 (%)', 'Left width 1', 'Right width 1'])
    expect(view.querySelector('.profile-point')?.textContent).not.toContain('Right width')
    const css = readCss('figma-editor-workspace.css')
    const scrub = '.editor-shell[data-ui-mode="figma"] .inspector .profile-point .field-grid .number-field > .number-scrub'
    expect(declarations(css, scrub)).toMatchObject({ 'max-width': 'none', overflow: 'visible', 'text-overflow': 'clip' })
  })

  test('Figma export preset trigger keeps Presets… at full readable width', async () => {
    const doc = blank('Export 4746')
    const shape = rect()
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const ed = makeEditor(doc)
    ed.select([shape.id])

    const view = await render(
      <PendingEditContext.Provider value={ed}>
        <NodeExportPanel editor={ed} node={ed.state.doc.nodes[shape.id]} figmaMode />
      </PendingEditContext.Provider>,
    )
    const trigger = view.querySelector<HTMLButtonElement>('.node-export-title-actions .menu-select-trigger')
    expect(trigger).not.toBeNull()
    expect(trigger?.textContent).toContain('Presets…')
    expect(trigger?.getAttribute('aria-label')).toBe('Export presets')

    const css = readCss('figma-editor-workspace.css')
    expect(declarations(css, '.editor-shell[data-ui-mode="figma"] .node-export-title-actions .menu-select-trigger')).toMatchObject({
      flex: '0 0 auto', width: 'auto', 'min-width': '84px',
    })
  })
})
