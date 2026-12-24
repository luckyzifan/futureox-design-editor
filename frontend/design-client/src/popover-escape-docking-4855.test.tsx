// @vitest-environment jsdom
// Regression contracts for #4855: gradient stop keyboard/list editing, Sketch
// glass popover chain handling, Figma glass/color popover clearance, and
// cross-mode Sketch tinted glass display. jsdom DOM/CSS/helper contracts only;
// no real-GPU Electron acceptance is claimed here.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { GlassEffectPanel, createGlassEffect } from './GlassEffectPanel'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { blank, effect, node, paint } from './model'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { authoredPageDocument, paperDocument } from './sketch-appearance'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined
const restores: (() => void)[] = []

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  document.body.replaceChildren()
  interfacePreference.reset()
  while (restores.length) restores.pop()?.()
  vi.restoreAllMocks()
})

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON() { return {} } } as DOMRect
}

function overrideWindow(name: 'innerWidth' | 'innerHeight', value: number) {
  const previous = Object.getOwnPropertyDescriptor(window, name)
  Object.defineProperty(window, name, { configurable: true, get: () => value })
  restores.push(() => {
    if (previous) Object.defineProperty(window, name, previous)
    else delete (window as unknown as Record<string, unknown>)[name]
  })
}

async function setInputValue(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function pressKey(target: Element, init: KeyboardEventInit) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
  })
}

async function openGradientPopover(uiMode: 'figma' | 'sketch') {
  interfacePreference.set({ uiMode, locale: 'zh-CN' })
  const doc = blank('Gradient stop keyboard')
  const shape = node('rectangle', 0, 0, 120, 80)
  shape.fills = [{ ...paint('#ff0000'), kind: 'linear', color: '#ff0000', stops: [
    { offset: 0, color: '#ff0000' },
    { offset: 0.29, color: '#00ff00' },
    { offset: 1, color: '#0000ff' },
  ] }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])
  host = document.createElement('div')
  host.className = 'editor-shell'
  host.dataset.uiMode = uiMode
  const workspace = document.createElement('div')
  workspace.className = 'properties-workspace'
  host.append(workspace)
  document.body.append(host)
  root = createRoot(workspace)
  await act(async () => {
    root?.render(<PendingEditContext.Provider value={editor as Editor}><Inspector editor={editor as Editor} /></PendingEditContext.Provider>)
  })
  const swatch = workspace.querySelector<HTMLButtonElement>('.paint-color-row .color-swatch-trigger')
  expect(swatch).toBeTruthy()
  await act(async () => swatch?.click())
  const popover = document.querySelector<HTMLElement>('.property-color-popover')
  expect(popover).toBeTruthy()
  return { editor, shape, popover: popover as HTMLElement }
}

test.each(['figma', 'sketch'] as const)('%s focused gradient stop owns Backspace/Delete/Arrows without leaking to the canvas', async uiMode => {
  const { editor: active, shape, popover } = await openGradientPopover(uiMode)
  const offsets = () => active.state.doc.nodes[shape.id].fills[0].stops.map(stop => stop.offset)
  expect(offsets()).toEqual([0, 0.29, 1])

  let leaked = 0
  const canvas = () => { leaked += 1 }
  window.addEventListener('keydown', canvas)
  try {
    const thumb = () => popover.querySelectorAll<HTMLButtonElement>('.gradient-stop-thumb')[1]
    await act(async () => thumb().focus())
    await pressKey(thumb(), { key: 'ArrowRight' })
    expect(offsets()[1]).toBeCloseTo(0.3, 5)
    await pressKey(thumb(), { key: 'ArrowRight', shiftKey: true })
    expect(offsets()[1]).toBeCloseTo(0.4, 5)
    await pressKey(thumb(), { key: 'ArrowLeft' })
    expect(offsets()[1]).toBeCloseTo(0.39, 5)
    expect(leaked).toBe(0)

    await pressKey(thumb(), { key: 'Backspace' })
    expect(active.state.doc.nodes[shape.id]).toBeTruthy()
    expect(offsets()).toHaveLength(2)
    expect(leaked).toBe(0)

    // With only two stops the delete key is a strict no-op and cannot reach
    // the canvas layer deletion handler.
    await act(async () => popover.querySelectorAll<HTMLButtonElement>('.gradient-stop-thumb')[0].focus())
    await pressKey(popover.querySelectorAll<HTMLButtonElement>('.gradient-stop-thumb')[0], { key: 'Delete' })
    expect(offsets()).toHaveLength(2)
    expect(active.state.doc.nodes[shape.id]).toBeTruthy()
    expect(leaked).toBe(0)
  } finally {
    window.removeEventListener('keydown', canvas)
  }
})

test('gradient popover renders a Figma-like stop list with offset, color, opacity and delete controls', async () => {
  const { editor: active, shape, popover } = await openGradientPopover('figma')
  const list = popover.querySelector<HTMLElement>('[data-testid="gradient-stop-list"]')
  expect(list).toBeTruthy()
  expect(list?.textContent).toContain('偏移 %')
  expect(list?.textContent).toContain('颜色')
  expect(list?.textContent).toContain('不透明度 %')
  expect(list?.textContent).toContain('删除')
  const rows = () => [...popover.querySelectorAll<HTMLElement>('[data-testid="gradient-stop-row"]')]
  expect(rows()).toHaveLength(3)

  const offset = rows()[1].querySelector<HTMLInputElement>('.popover-gradient-stop-offset')
  expect(offset).toBeTruthy()
  await setInputValue(offset as HTMLInputElement, '50')
  await pressKey(offset as HTMLInputElement, { key: 'Enter' })
  expect(active.state.doc.nodes[shape.id].fills[0].stops.map(stop => stop.offset)).toEqual([0, 0.5, 1])

  const opacity = rows()[0].querySelector<HTMLInputElement>('.popover-gradient-stop-opacity')
  expect(opacity).toBeTruthy()
  await setInputValue(opacity as HTMLInputElement, '50')
  await pressKey(opacity as HTMLInputElement, { key: 'Enter' })
  expect(active.state.doc.nodes[shape.id].fills[0].stops[0].color).toContain('/ 0.5')

  const remove = rows()[1].querySelector<HTMLButtonElement>('.popover-gradient-stop-delete')
  expect(remove?.disabled).toBe(false)
  await act(async () => remove?.click())
  expect(active.state.doc.nodes[shape.id].fills[0].stops).toHaveLength(2)
  expect(rows()).toHaveLength(2)
  expect([...popover.querySelectorAll<HTMLButtonElement>('.popover-gradient-stop-delete')].every(button => button.disabled)).toBe(true)
})

test('Sketch glass panel is a manual popover that keeps nested color pickers in its chain', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const fx = createGlassEffect('sketch')
  host = document.createElement('div')
  host.className = 'editor-shell'
  host.dataset.uiMode = 'sketch'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(<GlassEffectPanel effect={fx} mode="sketch" styleScale={1}
      openOnCreate={false} onOpened={() => {}} onChange={apply => apply(fx)} />)
  })
  const trigger = host.querySelector<HTMLButtonElement>('.glass-settings-trigger')
  const panel = host.querySelector<HTMLElement>('.glass-settings-popover')
  expect(trigger).toBeTruthy()
  expect(panel?.getAttribute('popover')).toBe('manual')
  vi.spyOn(trigger as HTMLButtonElement, 'getBoundingClientRect').mockReturnValue(rect(900, 200, 24, 24))
  await act(async () => trigger?.click())
  expect(trigger?.getAttribute('aria-expanded')).toBe('true')
  expect(panel?.hidden).toBe(false)

  const picker = document.createElement('div')
  picker.className = 'property-color-popover'
  const swatch = document.createElement('button')
  picker.append(swatch)
  document.body.append(picker)
  await act(async () => { swatch.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })) })
  expect(trigger?.getAttribute('aria-expanded')).toBe('true')
  expect(panel?.hidden).toBe(false)

  const outside = document.createElement('div')
  document.body.append(outside)
  await act(async () => { outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })) })
  expect(trigger?.getAttribute('aria-expanded')).toBe('false')
  expect(panel?.hidden).toBe(true)

  const css = readFileSync(new FileURL('./modal-system.css', import.meta.url), 'utf8')
  expect(css).toContain('.editor-shell [popover]:popover-open:not(.glass-settings-popover):not([data-color-popover-host])')
  expect(css).toContain('.modal-backdrop')
})

test('Figma glass panel docks to the inspector edge and stays above the help button', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const workspace = document.createElement('div')
  workspace.className = 'properties-workspace'
  vi.spyOn(workspace, 'getBoundingClientRect').mockReturnValue(rect(1200, 0, 240, 900))
  host = document.createElement('div')
  workspace.append(host)
  document.body.append(workspace)
  const canvas = document.createElement('div')
  canvas.className = 'canvas-workspace'
  const help = document.createElement('div')
  help.className = 'figma-help-trigger'
  help.getBoundingClientRect = () => rect(1156, 856, 32, 32)
  canvas.append(help)
  document.body.append(canvas)
  overrideWindow('innerWidth', 1440)
  overrideWindow('innerHeight', 900)

  const fx = createGlassEffect('figma')
  root = createRoot(host)
  await act(async () => {
    root?.render(<GlassEffectPanel effect={fx} mode="figma" styleScale={1}
      openOnCreate={false} onOpened={() => {}} onChange={apply => apply(fx)} />)
  })
  const trigger = host.querySelector<HTMLButtonElement>('.glass-settings-trigger')
  const panel = host.querySelector<HTMLElement>('.glass-settings-popover')
  expect(trigger).toBeTruthy()
  expect(panel).toBeTruthy()
  vi.spyOn(trigger as HTMLButtonElement, 'getBoundingClientRect').mockReturnValue(rect(1218, 600, 24, 24))
  Object.defineProperties(panel, {
    offsetWidth: { configurable: true, value: 254 },
    offsetHeight: { configurable: true, value: 420 },
    scrollHeight: { configurable: true, value: 420 },
  })
  await act(async () => trigger?.click())
  expect(panel?.style.left).toBe('938px')
  expect(panel?.style.maxHeight).toBe('840px')
  expect(Number.parseFloat(panel?.style.top ?? '0') + 420).toBeLessThanOrEqual(856 - 8)
})

test('color popover bottom clearance avoids the Figma view tools capsule', async () => {
  overrideWindow('innerWidth', 1440)
  overrideWindow('innerHeight', 940)
  const viewTools = document.createElement('div')
  viewTools.className = 'figma-view-tools'
  viewTools.getBoundingClientRect = () => rect(900, 810, 100, 40)
  document.body.append(viewTools)

  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Color popover clearance')
  const shape = node('rectangle', 0, 0, 80, 60)
  shape.fills = [paint('#123456')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(<PendingEditContext.Provider value={editor as Editor}><Inspector editor={editor as Editor} /></PendingEditContext.Provider>)
  })
  const swatch = host.querySelector<HTMLButtonElement>('.paint-color-row .color-swatch-trigger')
  expect(swatch).toBeTruthy()
  vi.spyOn(swatch as HTMLButtonElement, 'getBoundingClientRect').mockReturnValue(rect(1218, 700, 24, 24))
  await act(async () => swatch?.click())
  const popover = document.querySelector<HTMLElement>('.property-color-popover')
  expect(popover).toBeTruthy()
  expect(popover?.style.maxHeight).toBe('794px')
})

test('cross-mode Figma canvas preserves Sketch Liquid Glass tint without mutating authored data', () => {
  const doc = blank('Cross mode tinted glass')
  doc.schemaVersion = 5
  const shape = node('rectangle', 0, 0, 80, 60)
  shape.effects = [{
    ...effect('glass'),
    sketchBackdrop: true,
    glass: { depth: 8, refraction: 0.5, dispersion: 0.2, lightAngle: 45, lightIntensity: 0.5, material: 'tinted', tintColor: '#ff0000' },
  }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]

  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const projected = paperDocument(doc, doc.pages[0].id)
  expect(projected.nodes[shape.id].effects[0].glass?.tintColor).toBe('#ff0000')
  expect(doc.nodes[shape.id].effects[0].glass?.tintColor).toBe('#ff0000')
  expect(authoredPageDocument(projected)).toBe(doc)

  // Background paper projection in Figma mode keeps the exact tint color too.
  const dark = paperDocument(doc, doc.pages[0].id, '#1e1e1e')
  expect(dark).not.toBe(doc)
  expect(dark.nodes[shape.id].effects[0].glass?.tintColor).toBe('#ff0000')
  expect(dark.nodes[shape.id]).toBe(doc.nodes[shape.id])
  expect(dark.pages[0].background).toBe('#1e1e1e')
  expect(authoredPageDocument(dark)).toBe(doc)
  expect(doc.pages[0].background).not.toBe('#1e1e1e')

  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  expect(paperDocument(doc, doc.pages[0].id)).toBe(doc)
  expect(doc.nodes[shape.id].effects[0].glass?.tintColor).toBe('#ff0000')
})
