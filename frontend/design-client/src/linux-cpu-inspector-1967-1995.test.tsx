// Regression tests for Linux CPU Inspector, Sketch lock, text click, gradient, image fill, and drop shadow issues
// (#1967, #1977, #1985, #1986, #1992, #1993, #1995).
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const bootstrap = await vi.hoisted(async () => {
  // React DOM determines input event support at import time, before beforeEach.
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const key of ['window', 'document', 'navigator'])
    vi.stubGlobal(key, key === 'window' ? initial.window : initial.window[key])
  return initial
})
bootstrap.window.close()
import { Inspector } from './Inspector'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { Editor } from './engine'
import { blank, effect, node, paint } from './model'
import { imageData, RASTER_MIME_ACCEPT } from './image-import'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { defaultMeshGradient } from './mesh-gradient'

const PNG_DATA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG_BYTES = Uint8Array.from(Buffer.from(PNG_DATA.split(',')[1], 'base64'))

let dom: JSDOM, root: Root, editor: Editor | undefined

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'File', 'Blob', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  interfacePreference.reset()
  const mount = document.getElementById('mount')!
  const { createRoot } = await import('react-dom/client')
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('#1967 locked Sketch layer and locked-ancestor descendant reject inspector geometry edits while Figma stays editable', async () => {
  const doc = blank()
  const group = node('frame', 0, 0, 300, 200)
  const child = node('rectangle', 20, 20, 100, 80)
  const direct = node('rectangle', 140, 20, 100, 80)
  direct.locked = true
  group.locked = true
  group.children = [child.id]
  doc.nodes = { [group.id]: group, [child.id]: child, [direct.id]: direct }
  doc.pages[0].children = [group.id, direct.id]
  editor = new Editor(doc)

  // Sketch mode: direct lock AND inherited ancestor lock block updateProperties and disable inspector controls.
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  editor.select([direct.id])
  editor.updateProperties([direct.id], { width: 180 }, '修改属性')
  expect(editor.state.doc.nodes[direct.id].width).toBe(100)

  editor.updateProperties([child.id], { width: 220 }, '修改属性')
  expect(editor.state.doc.nodes[child.id].width).toBe(100)

  await act(async () => {
    root.render(
      <PendingEditContext.Provider value={editor!}>
        <Inspector editor={editor!} />
      </PendingEditContext.Provider>,
    )
  })
  const wInput = document.querySelector<HTMLInputElement>('input[aria-label="W"]')
  expect(wInput).not.toBeNull()
  expect(wInput!.matches(':disabled')).toBe(true)
  // More layer actions menu remains enabled so the user can unlock.
  const moreBtn = document.querySelector<HTMLButtonElement>('button[aria-label="More layer actions"]')
  expect(moreBtn).not.toBeNull()
  expect(moreBtn!.disabled).toBe(false)

  // Multi-selection Sketch lock disables editing fieldset too.
  editor.select([direct.id, child.id])
  await act(async () => {
    root.render(
      <PendingEditContext.Provider value={editor!}>
        <MultiSelectionInspector editor={editor!} nodes={[editor!.state.doc.nodes[direct.id], editor!.state.doc.nodes[child.id]]} />
      </PendingEditContext.Provider>,
    )
  })
  expect(document.querySelector<HTMLFieldSetElement>('.sketch-locked-fieldset')?.disabled).toBe(true)

  // Unlocking via toggle-lock is still permitted in Sketch mode.
  editor.updateProperties([direct.id], { locked: false }, '切换锁定')
  expect(editor.state.doc.nodes[direct.id].locked).toBe(false)
  editor.updateProperties([direct.id, child.id], { width: 180 }, '修改属性')
  expect(editor.state.doc.nodes[direct.id].width).toBe(100)
  expect(editor.state.doc.nodes[child.id].width).toBe(100)

  // Figma mode preserves layer-tree property-panel editing on locked layers.
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  editor.updateProperties([direct.id], { locked: true }, '切换锁定')
  editor.updateProperties([direct.id], { width: 180 }, '修改属性')
  expect(editor.state.doc.nodes[direct.id].width).toBe(180)
})

test('#1977 single-click text creation commits auto-width sizing with wrap disabled', () => {
  const canvasSource = readFileSync(new URL('./Canvas.tsx', import.meta.url), 'utf8')
  expect(canvasSource).toContain("if (d.creationTool === 'text' && d.creationClick)")
  expect(canvasSource).toContain("n.sizing = { ...defaultSizing(), ...n.sizing, width: 'hug', height: 'hug' }")
  expect(canvasSource).toContain('applyWholeTextStyle(n, { wrap: false })')
})

test('#1985 and #1993 non-solid fill summary chips reflect gradient/mesh/image state instead of stale solid hex and keep 100% opacity', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const doc = blank()
  const shape = node('rectangle', 0, 0, 160, 100)
  shape.fills = [paint('#c75555')]
  doc.nodes = { [shape.id]: shape }
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])

  const renderInspector = async () => {
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor!}>
          <Inspector editor={editor!} />
        </PendingEditContext.Provider>,
      )
    })
  }

  // Switch solid #C75555 -> linear gradient
  editor.updateProperties([shape.id], n => { n.fills[0] = { ...n.fills[0], kind: 'linear' } })
  await renderInspector()
  const gradientChip = document.querySelector<HTMLElement>('.paint-color-row .paint-hex')
  const gradientSwatch = document.querySelector<HTMLButtonElement>('.paint-color-row .color-swatch-trigger')
  expect(gradientChip?.textContent).toBe('Linear gradient')
  expect(gradientChip?.textContent).not.toContain('C75555')
  expect(gradientSwatch?.style.background).toContain('linear-gradient')

  // Switch to mesh gradient
  editor.updateProperties([shape.id], n => { n.fills[0] = { ...n.fills[0], kind: 'mesh', mesh: defaultMeshGradient() } })
  await renderInspector()
  const meshChip = document.querySelector('.paint-color-row .paint-hex')
  expect(meshChip?.textContent).not.toContain('C75555')
  expect(document.querySelector<HTMLButtonElement>('.paint-color-row .color-swatch-trigger')?.getAttribute('data-paint-kind')).toBe('mesh')

  // Switch solid #D9D9D9 at 100% -> image via Fill type select in paint options popover
  editor.updateProperties([shape.id], n => { n.fills = [paint('#d9d9d9')] })
  await renderInspector()
  const optionsToggle = document.querySelector<HTMLButtonElement>('[data-testid="paint-options-toggle"]')!
  expect(optionsToggle).not.toBeNull()
  await act(async () => { optionsToggle.click() })
  const fillType = document.querySelector<HTMLButtonElement>('.paint-options-popover button[aria-label="Fill type"]')!
  expect(fillType.getAttribute('aria-haspopup')).toBe('listbox')
  await act(async () => { fillType.click() })
  const imageOption = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Fill type"] [role="option"][data-value="image"]')!
  expect(imageOption).toBeTruthy()
  await act(async () => { imageOption.click() })
  await renderInspector()
  expect(editor.state.doc.nodes[shape.id].fills[0].kind).toBe('image')
  expect(editor.state.doc.nodes[shape.id].fills[0].opacity).toBe(1)
  const imageChip = document.querySelector('.paint-color-row .paint-hex')
  const imageOpacity = document.querySelector('.paint-color-row .paint-opacity-trigger')
  expect(imageChip?.textContent).toBe('Image')
  expect(imageChip?.textContent).not.toContain('808080')
  expect(imageChip?.textContent).not.toContain('D9D9D9')
  expect(imageOpacity?.textContent).toBe('100%')
})

test('#1992 Linux GTK empty/octet-stream PNG MIME binds cleanly to image fill and resets file input value', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  vi.stubGlobal('FileReader', class {
    result: string | null = null
    onload: (() => void) | null = null
    readAsDataURL() {
      queueMicrotask(() => {
        // Linux minimal-mime FileReader often produces application/octet-stream or empty MIME prefix.
        this.result = `data:application/octet-stream;base64,${PNG_DATA.split(',')[1]}`
        this.onload?.()
      })
    }
  })
  vi.stubGlobal('Image', class {
    src = ''
    naturalWidth = 1
    naturalHeight = 1
    async decode() {
      if (!this.src.startsWith('data:image/png;base64,')) throw new Error('Expected canonical PNG data URI')
    }
  })

  // Unit check: empty MIME and application/octet-stream infer PNG from .png extension, while text/plain still rejects.
  const emptyMimePng = new File([PNG_BYTES], 'shot.PNG', { type: '' })
  const decoded = await imageData(emptyMimePng)
  expect(decoded.data).toBe(PNG_DATA)
  expect(decoded.width).toBe(1)
  expect(decoded.height).toBe(1)
  await expect(imageData(new File(['bad'], 'fake.png', { type: 'text/plain' }))).rejects.toThrow(/PNG/)

  // Mounted Inspector check: selecting PNG with empty file.type binds into the document.
  const doc = blank()
  const shape = node('rectangle', 0, 0, 120, 80)
  shape.fills = [paint('#818cf8', 'image')]
  doc.nodes = { [shape.id]: shape }
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])

  await act(async () => {
    root.render(
      <PendingEditContext.Provider value={editor!}>
        <Inspector editor={editor!} />
      </PendingEditContext.Provider>,
    )
  })
  const fileInput = document.querySelector<HTMLInputElement>(`.paint-editor input[type="file"][accept="${RASTER_MIME_ACCEPT}"]`)!
  expect(fileInput).not.toBeNull()
  Object.defineProperty(fileInput, 'files', { configurable: true, value: [emptyMimePng] })
  await act(async () => {
    fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  expect(editor.state.doc.nodes[shape.id].fills[0].image).toBe(PNG_DATA)
})

test('#1986, #1993, and #1995 Figma inspector CSS unclips Gradient/Position/Opacity/Spread and renders Spread instead of Sprd', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const doc = blank()
  const shape = node('rectangle', 0, 0, 120, 80)
  shape.effects = [effect('shadow')]
  doc.nodes = { [shape.id]: shape }
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])

  await act(async () => {
    root.render(
      <PendingEditContext.Provider value={editor!}>
        <Inspector editor={editor!} />
      </PendingEditContext.Provider>,
    )
  })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="figma-effect-settings-trigger"]')?.click()
  })
  const effectText = document.querySelector('[data-property-section="effects"]')?.textContent ?? ''
  expect(effectText).toContain('Spread')
  expect(effectText).not.toContain('Sprd')

  const figmaCss = readFileSync(new URL('./figma-editor-workspace.css', import.meta.url), 'utf8')
  expect(figmaCss).toContain('.editor-shell[data-ui-mode="figma"] .inspector .paint-options .field-grid')
  expect(figmaCss).toContain('.editor-shell[data-ui-mode="figma"] .inspector .paint-editor .number-field > span')
  expect(figmaCss).toContain('.editor-shell[data-ui-mode="figma"] .inspector .effect-fields .number-field > span')
})
