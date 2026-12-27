// Issue #1907 inspector layout parity: Sketch shadow grid, stroke/smart-layout
// labels, layout-guide popover percent, zoom menu scroll, selection color hex,
// and the interactive Figma constraint widget. CSS checks assert the cascade
// contract only; they are not pixel-layout or native GUI acceptance.
// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayoutGrid, effect, node, paint, stroke } from './model'
import { PendingEditContext } from './pending-edit-context'

// Read the production stylesheets as text. This asserts the cascade contract,
// not a browser pixel layout or a native GUI result.
const source = (file: string) => readFileSync(join(process.cwd(), 'src', file), 'utf8')
const baseCss = source('styles.css')
const figmaWorkspaceCss = source('figma-editor-workspace.css')
const sketchWorkspaceCss = source('sketch-workspace.css')
const propertyMessagesSource = source('property-interface-messages.ts')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let editor: Editor | undefined

afterEach(async () => {
  await act(async () => root?.unmount())
  editor?.dispose()
  root = editor = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

async function mountInspector(target: 'sketch-shadows' | 'sketch-frame' | 'layout-guide' | 'figma') {
  const instance = editor = new Editor(target === 'sketch-shadows' ? shadowDoc() : target === 'sketch-frame' ? frameDoc() : target === 'layout-guide' ? guideDoc() : figmaDoc())
  instance.select([targetId])
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<PendingEditContext.Provider value={instance}><Inspector editor={instance} /></PendingEditContext.Provider>))
  return instance
}

// The first page child is always the inspected node; helpers keep the ids
// close to the fixture that selects them.
let targetId = ''

function shadowDoc() {
  const doc = blank('1907 sketches')
  const rect = node('rectangle', 20, 30, 120, 80)
  rect.effects = [{ ...effect('shadow'), opacity: 0.25 }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  targetId = rect.id
  return doc
}

function frameDoc() {
  const doc = blank('1907 frame')
  const frame = node('frame', 0, 0, 320, 200)
  frame.strokes = [stroke()]
  doc.nodes[frame.id] = frame
  doc.pages[0].children.push(frame.id)
  targetId = frame.id
  return doc
}

function guideDoc() {
  const doc = blank('1907 guides')
  const frame = node('frame', 0, 0, 320, 200)
  frame.layoutGrids = [{ ...defaultLayoutGrid(), opacity: 0.2 }]
  doc.nodes[frame.id] = frame
  doc.pages[0].children.push(frame.id)
  targetId = frame.id
  return doc
}

function figmaDoc() {
  const doc = blank('1907 figma')
  const frame = node('frame', 0, 0, 320, 200)
  const child = node('rectangle', 40, 30, 100, 60)
  child.fills = [paint('#D9D9D9')]
  child.strokes = [stroke()]
  child.effects = [{ ...effect('shadow'), color: '#D9D9D9' }]
  child.constraints = { horizontal: 'start', vertical: 'start' }
  frame.children = [child.id]
  doc.nodes[frame.id] = frame
  doc.nodes[child.id] = child
  doc.pages[0].children.push(frame.id)
  targetId = child.id
  return doc
}

test('Sketch shadow card uses a compact 2-row layout with all five controls and a single percent mark', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  await mountInspector('sketch-shadows')
  const section = document.querySelector<HTMLElement>('[data-property-section="shadows"]')!
  expect(section).not.toBeNull()
  const colorLine = section.querySelector<HTMLElement>('[data-testid="sketch-shadow-color-line"]')!
  const metrics = section.querySelector<HTMLElement>('[data-testid="sketch-shadow-metrics"]')!
  expect(colorLine).not.toBeNull()
  expect(metrics).not.toBeNull()
  for (const label of ['偏移 X', '偏移 Y', '模糊', '扩展']) {
    const input = metrics.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
    expect(input, label).not.toBeNull()
    expect(input!.closest('.number-field'), label).not.toBeNull()
  }
  expect(metrics.querySelectorAll('.number-field')).toHaveLength(4)
  // Visible caption drops the duplicated percent; the unit mark renders once on row 1.
  const opacity = colorLine.querySelector<HTMLInputElement>('input[aria-label="不透明度 %"]')!.closest('.number-field')!
  expect(opacity.querySelector('.number-scrub')!.textContent).toBe('不透明度')
  expect((opacity.textContent!.match(/%/g) ?? []).length).toBe(1)
  expect(section.querySelector('[data-testid="sketch-shadow-behind-node-toggle"]')).toBeNull()
  // CSS cascade: shared effect-fields contract stays intact for non-shadow Sketch effect controls.
  expect(sketchWorkspaceCss).toContain('.properties-content .effect-fields')
  expect(sketchWorkspaceCss).toMatch(/\.properties-content \.effect-fields \{\s*grid-template-columns: minmax\(0, 1fr\);/)
  expect(sketchWorkspaceCss).toMatch(/\.effect-fields \.number-field input \{[^}]*flex: 0 0 4\.5em;/)
})

test('Sketch border weight and smart-layout select keep their full labels inside 25px rows', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  await mountInspector('sketch-frame')
  const weight = document.querySelector<HTMLInputElement>('input[aria-label="粗细"]')!
  expect(weight).not.toBeNull()
  expect(weight.closest('.number-field')).not.toBeNull()
  const layoutSelect = document.querySelector<HTMLButtonElement>('button[aria-label="智能布局"]')!
  expect(layoutSelect).not.toBeNull()
  expect(layoutSelect.getAttribute('aria-haspopup')).toBe('listbox')
  expect(layoutSelect.dataset.value).toBe('none')
  expect(layoutSelect.textContent).toBe('无')
  // CSS cascade: the label never shrinks; the value yields first.
  expect(sketchWorkspaceCss).toMatch(/\.sketch-border-main \.number-field > \.number-scrub \{[^}]*flex: none;[^}]*text-overflow: clip;/)
  expect(sketchWorkspaceCss).toMatch(/\.sketch-border-main \.number-field input \{[^}]*min-width: 16px;/)
  // CSS cascade: the select drops the 7px shared padding that clipped the None option.
  expect(sketchWorkspaceCss).toMatch(/\.sketch-smart-layout-editor \.menu-select-trigger \{[^}]*padding-block: 0;[^}]*line-height: calc\(var\(--sketch-row\) - 2px\);/)
  // Sketch says Stack, not Figma's auto-layout suggestion term.
  expect(document.body.textContent).not.toContain('建议自动布局')
  const stackSuggestion = [...document.querySelectorAll('button')].find(button => button.textContent === '建议层叠…')
  expect(stackSuggestion).not.toBeNull()
})

test('Sketch suggestion terminology stays Stack and the English property text is translated', () => {
  // The property dictionary is the only source of the Sketch suggestion label.
  expect(propertyMessagesSource).toContain('"建议层叠…": "Suggest Stack…"')
})

test('Figma stroke options keep 填充类型 and 混合模式 on one line in the paint option grid', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  await mountInspector('figma')
  expect(document.querySelector('[data-property-section="stroke"] details.paint-options')).toBeNull()
  const toggle = document.querySelector<HTMLButtonElement>('[data-property-section="stroke"] [data-testid="paint-options-toggle"]')!
  expect(toggle).not.toBeNull()
  await act(async () => toggle.click())
  const options = document.querySelector('.paint-options.paint-options-popover')!
  expect(options).not.toBeNull()
  const kind = options.querySelector<HTMLButtonElement>('button[aria-label="填充类型"]')!
  const blend = options.querySelector<HTMLButtonElement>('button[aria-label="填充混合模式"]')!
  expect(kind).not.toBeNull()
  expect(blend).not.toBeNull()
  expect(kind.classList.contains('menu-select-trigger')).toBe(true)
  expect(kind.getAttribute('aria-haspopup')).toBe('listbox')
  expect(blend.classList.contains('app-select-trigger')).toBe(true)
  expect(blend.getAttribute('aria-haspopup')).toBe('listbox')
  expect(options.querySelector('select[aria-label="填充混合模式"]')).toBeNull()
  expect(kind.closest('label.labeled-select')!.parentElement!.className).toContain('field-grid')
  expect(blend.closest('label.labeled-select')!.parentElement!.className).toContain('field-grid')
  expect(figmaWorkspaceCss).toMatch(/\.paint-options \.field-grid \{\s*grid-template-columns: minmax\(0, 1fr\);/)
  expect(figmaWorkspaceCss).toMatch(/\.paint-options \.labeled-select \{[^}]*white-space: nowrap;/)
})

test('layout-guide popover shows one percent mark and keeps a bounded width clear of the inspector', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  await mountInspector('layout-guide')
  const trigger = document.querySelector<HTMLButtonElement>('.layout-guide-trigger')!
  expect(trigger).not.toBeNull()
  await act(async () => trigger.click())
  const dialog = document.querySelector<HTMLElement>('.layout-guide-popover')!
  expect(dialog).not.toBeNull()
  expect(dialog.getAttribute('role')).toBe('dialog')
  expect(dialog.getAttribute('aria-label')).toBe('布局辅助线设置')
  // The settings panel stays out of the top layer so the body-portaled color
  // dialog can layer above it instead of being covered.
  expect(dialog.hasAttribute('popover')).toBe(false)
  expect(baseCss).toMatch(/\.layout-guide-popover \{[^}]*z-index: 900;/)
  const opacity = dialog.querySelector<HTMLInputElement>('input[aria-label="不透明度 %"]')!
  expect(opacity).not.toBeNull()
  const field = opacity.closest('.number-field')!
  expect(field.querySelector('.number-scrub')!.textContent).toBe('不透明度')
  expect(dialog.textContent).not.toContain('%%')
  expect((field.textContent!.match(/%/g) ?? []).length).toBe(1)
  // Placement writes a bounded max-width before positioning inside the viewport.
  expect(dialog.style.maxWidth).toMatch(/^\d+px$/)
  expect(baseCss).toMatch(/\.layout-guide-popover \{[^}]*width: min\(246px, calc\(100vw - 16px\)\)/)
  expect(baseCss).toMatch(/\.layout-guide-popover \{ overflow-x: hidden; \}/)
})

test('Figma docked zoom menu body is a scroll container with a viewport-bounded max-height', () => {
  expect(baseCss).toMatch(/\.editor-shell \.view-menu-body \{[^}]*max-height: min\(560px, calc\(100dvh - 120px\)\);[^}]*overflow: auto;/)
  expect(figmaWorkspaceCss).toMatch(/\.properties-zoom \.view-menu-body \{\s*max-height: calc\(100dvh - 96px\);\s*overflow-x: hidden;\s*overflow-y: auto;/)
  expect(figmaWorkspaceCss).toContain('.properties-zoom .view-menu-body::-webkit-scrollbar')
})

test('selection color hex keeps its own flexible column beside the eyedropper, count and drill-in icons', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const instance = await mountInspector('figma')
  // #4649: Figma hides Selection colors on a single leaf and shows it on containers or multi-selection.
  const frameId = instance.state.doc.pages[0].children[0]
  await act(async () => {
    instance.select([frameId])
    root!.render(<PendingEditContext.Provider value={instance}><Inspector editor={instance} /></PendingEditContext.Provider>)
  })
  const row = document.querySelector<HTMLElement>('.selection-color-row')!
  expect(row).not.toBeNull()
  const readout = row.querySelector<HTMLInputElement>('input.color-readout')!
  expect(readout.value).toBe('#D9D9D9')
  expect(row.querySelector('.selection-color-count')).not.toBeNull()
  expect(row.querySelector('.selection-color-select')).not.toBeNull()
  expect(row.querySelector('.color-input > button[aria-label^="吸取"]')).not.toBeNull()
  expect(figmaWorkspaceCss).toMatch(/\.selection-color-row \.color-input \{\s*flex: 1 1 auto;\s*min-width: 0;/)
  expect(figmaWorkspaceCss).toMatch(/\.selection-color-row input\.color-readout \{\s*flex: 1 1 96px;\s*width: auto;\s*min-width: 96px;[^}]*font-size: 11px;\s*letter-spacing: normal;/)
  expect(figmaWorkspaceCss).toMatch(/\.selection-color-count \{\s*flex-shrink: 0;/)
  expect(figmaWorkspaceCss).toMatch(/\.selection-color-select \{\s*flex-shrink: 0;/)
})

test('#3297 Sketch selection color compacts fixed controls and reserves the complete sRGB readout', () => {
  expect(sketchWorkspaceCss).toMatch(/\.selection-color-row \{\s*gap: 2px;/)
  expect(sketchWorkspaceCss).toMatch(/\.color-input \{ display: flex; flex: 1; min-width: 0; align-items: center; gap: 2px; \}/)
  expect(sketchWorkspaceCss).toMatch(/\.color-gamut-badge \{ padding-inline: 2px; \}/)
  expect(sketchWorkspaceCss).toMatch(/input\.color-readout \{ flex: 1; width: 0; min-width: 82px; height: 25px; padding: 0 4px;/)
  expect(sketchWorkspaceCss).toMatch(/\.selection-color-row \.color-input input\.color-readout \{ min-width: 82px; \}/)
})

test('Figma constraint diagram is open and rewires constraints from the blue edge widget', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const instance = await mountInspector('figma')
  const disclosure = document.querySelector<HTMLDetailsElement>('details.figma-constraints-disclosure')!
  expect(disclosure).not.toBeNull()
  expect(disclosure.open).toBe(true)
  const box = disclosure.querySelector<HTMLElement>('.constraint-box')!
  expect(box.querySelectorAll('.constraint-edge')).toHaveLength(5)
  const childId = instance.state.selection[0]
  await act(async () => box.querySelector<HTMLButtonElement>('.edge-right')!.click())
  expect(instance.state.doc.nodes[childId].constraints!.horizontal).toBe('end')
  await act(async () => box.querySelector<HTMLButtonElement>('.edge-center')!.click())
  expect(instance.state.doc.nodes[childId].constraints).toMatchObject({ horizontal: 'center', vertical: 'center' })
  expect(disclosure.querySelector('.figma-constraints-badge')!.textContent).toBe('居中 · 居中')
})

test('drop shadow exposes blend mode and the behind-transparent-areas toggle', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const instance = await mountInspector('figma')
  const childId = instance.state.selection[0]
  const blend = document.querySelector<HTMLButtonElement>('button[aria-label="效果混合模式"]')!
  expect(blend).not.toBeNull()
  await act(async () => { blend.click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="效果混合模式"] [role="option"][data-value="multiply"]')!.click()
  })
  expect(instance.state.doc.nodes[childId].effects[0].blend).toBe('multiply')
  const behind = document.querySelector<HTMLInputElement>('input[aria-label="透明区域后显示"]')!
  expect(behind).not.toBeNull()
  expect(behind.checked).toBe(true)
  await act(async () => behind.click())
  expect(instance.state.doc.nodes[childId].effects[0].showShadowBehindNode).toBe(false)
  expect(instance.state.doc.nodes[childId].effects[0].shadowKnockout).toBeUndefined()
})