// @vitest-environment jsdom
// Focused regression contracts for #6240: Figma inspector quick-action CSS/icon
// parity and zoom-field out-of-range clamping. DOM/CSS contracts only; no real
// Electron/GPU acceptance is claimed.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { MAX_CANVAS_ZOOM, MIN_CANVAS_ZOOM } from './canvas-camera'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { PendingEditContext } from './pending-edit-context'
import { ViewControls } from './ViewControls'

const stylesCss = readFileSync(new FileURL('./styles.css', import.meta.url), 'utf8')
const figmaCss = readFileSync(new FileURL('./figma-editor-workspace.css', import.meta.url), 'utf8')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let style: HTMLStyleElement | undefined
let canvas: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  document.head.replaceChildren()
  document.body.replaceChildren()
  style = document.createElement('style')
  style.textContent = `${stylesCss}\n${figmaCss}`
  document.head.append(style)
  canvas = document.createElement('div')
  canvas.dataset.testid = 'canvas'
  canvas.tabIndex = -1
  document.body.append(canvas)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  canvas?.remove()
  canvas = undefined
  style?.remove()
  style = undefined
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

function makeEditor() {
  const doc = blank('Quick actions')
  const a = node('rectangle', 20, 20, 80, 80)
  const b = node('ellipse', 60, 40, 80, 80)
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  editor = new Editor(doc)
  return { editor, a, b }
}

function FigmaProperties({ children }: { children: ReactNode }) {
  return <div className="editor-shell" data-ui-mode="figma">
    <div className="properties-content">{children}</div>
  </div>
}

function expectQuickIconButton(button: HTMLButtonElement) {
  expect(button.querySelectorAll('svg')).toHaveLength(1)
  expect(button.textContent?.trim()).toBe('')
  const svg = button.querySelector('svg')!
  expect(svg.getAttribute('width')).toBe('14')
  expect(svg.getAttribute('height')).toBe('14')
  const computed = getComputedStyle(button)
  expect(computed.fontSize).toBe('12px')
  expect(computed.paddingTop).toBe('0px')
  expect(computed.paddingLeft).toBe('0px')
  expect(computed.width).toBe('22px')
  expect(computed.height).toBe('22px')
}

test('single and multi Figma inspector quick actions keep 22px square buttons with uniform 14px SVG icons', async () => {
  const { editor: ed, a, b } = makeEditor()
  ed.select([a.id])
  await act(async () => {
    root!.render(<FigmaProperties>
      <PendingEditContext.Provider value={ed}><Inspector editor={ed} /></PendingEditContext.Provider>
    </FigmaProperties>)
  })
  const singleButtons = [...host!.querySelectorAll<HTMLButtonElement>('.property-context-actions button')]
  expect(singleButtons.length).toBeGreaterThanOrEqual(5)
  for (const button of singleButtons) expectQuickIconButton(button)
  expect(singleButtons.map(button => button.getAttribute('aria-label'))).toEqual(expect.arrayContaining([
    '创建组件', '用作蒙版', '隐藏所选图层', '锁定所选图层', '更多图层操作',
  ]))

  await act(async () => {
    ed.select([a.id, b.id])
    root!.render(<FigmaProperties>
      <PendingEditContext.Provider value={ed}>
        <MultiSelectionInspector editor={ed} nodes={[a, b]} />
      </PendingEditContext.Provider>
    </FigmaProperties>)
  })
  const multiButtons = [...host!.querySelectorAll<HTMLButtonElement>('.property-context-actions button')]
  expect(multiButtons.length).toBeGreaterThanOrEqual(6)
  for (const button of multiButtons) expectQuickIconButton(button)
  expect(host!.querySelector('[data-testid="figma-quick-boolean"] svg')).not.toBeNull()
  const booleanButton = host!.querySelector<HTMLButtonElement>('[data-testid="figma-quick-boolean"]')!
  expect(booleanButton.getAttribute('aria-label')).toBe('布尔组合')
  expect(getComputedStyle(booleanButton).fontSize).toBe('12px')
  expect(getComputedStyle(booleanButton).paddingTop).toBe('0px')
})

test('zoom input clamps finite out-of-range values and keeps non-numeric rejection visible', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  installTestGlobals({ requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1 }, cancelAnimationFrame: () => {} })
  const ed = new Editor(blank('Zoom'))
  editor = ed
  ed.set({ view: { x: 0, y: 0, zoom: 0.5 } })
  await act(async () => {
    root!.render(<ViewControls editor={ed} size={{ width: 1200, height: 800 }} fit={() => {}} />)
  })
  const details = host!.querySelector<HTMLDetailsElement>('details.view-menu')!
  const spin = () => host!.querySelector<HTMLInputElement>('.view-menu-body input[role="spinbutton"]')!
  const openMenu = async () => {
    await act(async () => {
      details.open = true
      details.dispatchEvent(new Event('toggle'))
    })
  }
  const typeZoom = async (value: string) => {
    await act(async () => {
      const input = spin()
      input.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const pressEnter = async () => {
    await act(async () => {
      spin().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
  }

  await openMenu()
  await typeZoom('0.1')
  await pressEnter()
  expect(ed.state.view.zoom).toBe(MIN_CANVAS_ZOOM)
  expect(details.open).toBe(false)
  expect(spin().validity.customError).toBe(false)
  expect(document.activeElement).toBe(canvas)

  await openMenu()
  await typeZoom('99999')
  await pressEnter()
  expect(ed.state.view.zoom).toBe(MAX_CANVAS_ZOOM)
  expect(details.open).toBe(false)
  expect(spin().validity.customError).toBe(false)
  expect(document.activeElement).toBe(canvas)

  await openMenu()
  await typeZoom('abc')
  await pressEnter()
  expect(ed.state.view.zoom).toBe(MAX_CANVAS_ZOOM)
  expect(details.open).toBe(true)
  expect(spin().validity.customError).toBe(true)
  expect(spin().validationMessage).toBe('Enter a valid number. If the property changed, press Esc to cancel and try again.')
  expect(document.activeElement).toBe(spin())

  await typeZoom('50')
  await pressEnter()
  expect(ed.state.view.zoom).toBe(0.5)
  expect(details.open).toBe(false)
  expect(spin().validity.customError).toBe(false)
  expect(document.activeElement).toBe(canvas)
})
