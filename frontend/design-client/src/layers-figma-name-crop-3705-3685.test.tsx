// Mounted Layers regressions for #3705 / #3685.
// The DOM has always carried the node name; the Linux Figma regression was a
// layout squeeze: the crop arrow was a flex item, deep rows used wide indents,
// and hidden lock/eye buttons still reserved flex width. jsdom has no layout
// engine, so the CSS budget check below derives the name track from the same
// declarations and row padding the browser uses.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Layers } from './Layers'
import { blank, node, type DesignNode } from './model'
import { interfacePreference } from './interface-preference'

const styles = postcss.parse(readFileSync(new URL('./styles.css', import.meta.url), 'utf8'))
const figmaCss = readFileSync(new URL('./figma-editor-workspace.css', import.meta.url), 'utf8')

function declarations(selector: string) {
  const result: Record<string, string> = {}
  styles.walkRules(rule => {
    if (!rule.selector.split(',').map(part => part.trim()).includes(selector)) return
    rule.walkDecls(declaration => { result[declaration.prop] = declaration.value })
  })
  return result
}
const px = (value: string, label: string) => {
  const parsed = Number.parseFloat(value)
  expect(Number.isFinite(parsed), `${label}: ${value}`).toBe(true)
  return parsed
}
const baseRow = declarations('.layer-row')
const listRow = declarations('.layer-list .layer-row')
const disclosure = declarations('.layer-row .disclosure')
const layerName = declarations('.layer-row .layer-name')
const actions = declarations('.layer-actions')
const actionButton = declarations('.layer-row .layer-actions button')
const cropArrow = declarations('.mask-crop-arrow')

// 240px docked Figma panel (styles.css --workspace-layers-width default), minus
// the 6px list gutters and the classic 15px Linux scrollbar in the layer list.
const FIGMA_PANEL_WIDTH = 240
const listPadding = (declarations('.layer-list').padding ?? '').split(/\s+/)
const LIST_GUTTER = px(listPadding[1] ?? '0px', 'list horizontal padding')
const LINUX_SCROLLBAR = 15
const ROW_WIDTH = FIGMA_PANEL_WIDTH - 2 * LIST_GUTTER - LINUX_SCROLLBAR
const ICON_WIDTH = 13

function imageNode(name: string) {
  const layer = node('rectangle', 0, 0, 472, 314)
  layer.name = name
  layer.fills = [{
    id: 'img-fill', kind: 'image', color: '#000000', opacity: 1, visible: true, angle: 0,
    stops: [], image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', fit: 'cover', blend: 'normal',
  }]
  return layer
}

function container(name: string, children: DesignNode[]) {
  const layer = node('frame', 0, 0, 400, 400)
  layer.name = name
  layer.children = children.map(child => child.id)
  return layer
}

function maskNode(name: string) {
  const layer = node('ellipse', 0, 0, 100, 100)
  layer.name = name
  layer.mask = true
  layer.maskType = 'alpha'
  layer.maskChain = 'start'
  return layer
}

let dom: JSDOM, root: Root | undefined, editor: Editor | undefined

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'SVGElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage'] as const)
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
})

async function mount(docDocument: ReturnType<typeof blank>) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  editor = new Editor(docDocument)
  await act(async () => { root!.render(<Layers editor={editor!} showPages={false} />) })
}

async function expand(id: string) {
  const disclosureButton = document.querySelector<HTMLButtonElement>(`[data-testid="layer-${id}"] button.disclosure`)
  expect(disclosureButton, `disclosure for ${id}`).not.toBeNull()
  await act(async () => { disclosureButton!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}

const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="layer-${id}"]`)!
const rowName = (id: string) => row(id).querySelector<HTMLElement>('.layer-name')!

/** Width left for .layer-name inside a Linux-width Figma layer row.
 * The crop arrow is absolutely positioned in its indentation gutter, and the
 * lock/eye buttons are absolutely positioned in the reserved right gutter. */
function nameTrackWidth(rowElement: HTMLElement) {
  expect(cropArrow.position).toBe('absolute')
  expect(actions.position).toBe('absolute')
  expect(baseRow.gap).toBeTruthy()
  const gap = px(baseRow.gap, 'row gap')
  const paddingLeft = px(rowElement.style.paddingLeft, 'paddingLeft')
  const paddingRight = px(rowElement.style.paddingRight || listRow['padding-right'], 'paddingRight')
  const buttonWidth = px(actionButton.width, 'action button width')
  expect(buttonWidth).toBeGreaterThanOrEqual(24)
  expect(px(actionButton['min-width'], 'action button min-width')).toBeGreaterThanOrEqual(24)
  const buttonGap = px(actions.gap ?? '0px', 'action gap')
  const actionsRight = px(actions.right ?? '0px', 'actions right')
  const disclosureWidth = px(disclosure.width, 'disclosure width')
  const actionReserve = Math.max(paddingRight, actionsRight + buttonWidth * 2 + buttonGap)
  return ROW_WIDTH - paddingLeft - actionReserve - disclosureWidth - ICON_WIDTH - 2 * gap
}

test('#3705 image 23 keeps its full name track in a deep Figma row while the real crop arrow stays', async () => {
  const mask = maskNode('Rectangle 1')
  const image23 = imageNode('image 23')
  const image = container('image', [mask, image23])
  const course1 = container('course 1', [image])
  const blog = container('Blog', [course1])
  const pageRoot = container('07-coworking', [blog])
  const doc = blank('3705')
  doc.schemaVersion = 4
  doc.nodes = Object.fromEntries([pageRoot, blog, course1, image, image23, mask].map(layer => [layer.id, layer]))
  doc.pages[0].children = [pageRoot.id]
  await mount(doc)
  for (const id of [pageRoot.id, blog.id, course1.id, image.id]) await expand(id)

  const target = row(image23.id)
  expect(rowName(image23.id).textContent).toBe('image 23')
  expect(target.getAttribute('aria-label')).toBe('image 23')
  expect(target.getAttribute('data-mask-crop')).toBe('up')
  expect(target.getAttribute('data-mask-id')).toBe(mask.id)
  expect(target.querySelector('[data-testid="mask-crop-arrow"]')?.textContent).toBe('↑')
  expect(row(mask.id).getAttribute('data-mask-role')).toBe('mask')
  expect(row(mask.id).querySelector('[data-testid="mask-crop-arrow"]')).toBeNull()
  expect(rowName(mask.id).textContent).toContain('Rectangle 1')

  const track = nameTrackWidth(target)
  // "image 23" measures ~52px at 12px Inter/system-ui; 56px leaves room on Linux.
  expect(track).toBeGreaterThanOrEqual(56)
  expect(track).toBeGreaterThan(0)
  expect(layerName['text-overflow']).toBe('ellipsis')
  expect(layerName['white-space']).toBe('nowrap')
  expect(layerName['min-width']).toBe('0')

  // Selecting the row must not replace the name or move lock/eye back into flex flow.
  await act(async () => { target.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  expect(target.getAttribute('aria-selected')).toBe('true')
  expect(rowName(image23.id).textContent).toBe('image 23')
  const actionBox = target.querySelector('.layer-actions')!
  const lock = actionBox.querySelector<HTMLButtonElement>('[data-layer-toggle="lock"]')!
  const eye = actionBox.querySelector<HTMLButtonElement>('[data-layer-toggle="visible"]')!
  expect(lock).not.toBeNull()
  expect(eye).not.toBeNull()
  await act(async () => { lock.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  expect(editor!.state.doc.nodes[image23.id].locked).toBe(true)
  // The selected row keeps the same geometry whether focused/hovered or not.
  expect(nameTrackWidth(row(image23.id))).toBe(track)
})

test('#3685 shutterstock keeps a usable truncated track (not "s.") and non-cropped siblings stay arrow-free', async () => {
  const shutter = imageNode('shutterstock_690004855 1')
  const mask = maskNode('BG')
  const afterBreak = imageNode('After mask')
  afterBreak.maskChain = 'break'
  const bg = container('BG', [mask, shutter, afterBreak])
  const header = container('header', [bg])
  const pageRoot = container('07-coworking', [header])
  const doc = blank('3685')
  doc.schemaVersion = 4
  doc.nodes = Object.fromEntries([pageRoot, header, bg, mask, shutter, afterBreak].map(layer => [layer.id, layer]))
  doc.pages[0].children = [pageRoot.id]
  await mount(doc)
  for (const id of [pageRoot.id, header.id, bg.id]) await expand(id)

  const target = row(shutter.id)
  expect(rowName(shutter.id).textContent).toBe('shutterstock_690004855 1')
  expect(target.getAttribute('data-mask-crop')).toBe('up')
  expect(target.getAttribute('data-mask-id')).toBe(mask.id)
  expect(target.querySelector('[data-testid="mask-crop-arrow"]')?.textContent).toBe('↑')

  const track = nameTrackWidth(target)
  // Enough room to show a real prefix and ellipsis, not a single "s." stub.
  expect(track).toBeGreaterThanOrEqual(56)
  expect(layerName).toMatchObject({
    overflow: 'hidden',
    'white-space': 'nowrap',
    'text-overflow': 'ellipsis',
    'min-width': '0',
  })

  // Negative control: a sibling after the chain break is not cropped, so it
  // gets no upward arrow while still rendering its name.
  const unclipped = row(afterBreak.id)
  expect(unclipped.getAttribute('data-mask-crop')).toBeNull()
  expect(unclipped.getAttribute('data-mask-id')).toBeNull()
  expect(unclipped.querySelector('[data-testid="mask-crop-arrow"]')).toBeNull()
  expect(rowName(afterBreak.id).textContent).toBe('After mask')
  expect(nameTrackWidth(unclipped)).toBeGreaterThan(track)
  // Real mask row still carries its mask role and half-circle name marker.
  expect(row(mask.id).getAttribute('data-mask-role')).toBe('mask')
  expect(rowName(mask.id).textContent).toBe('◐ BG')

  // Existing CSS selectors must still target the wrapped controls.
  expect(figmaCss).toContain('.layer-row.selected:not(:hover):not(:focus-within) > .layer-actions > button:not(.always):not(:focus-visible)')
  expect(figmaCss).toContain('.layer-row:is(:hover, :focus-within) > .layer-actions > button')
  expect(listRow['padding-right']).toBe('56px')
  expect(actions.position).toBe('absolute')
  expect(baseRow.gap).toBeTruthy()
})
