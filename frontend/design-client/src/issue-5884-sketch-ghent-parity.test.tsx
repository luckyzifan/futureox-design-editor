import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { apply, bounds, boxPoints, scene } from './geometry'
import { selectionLocalBounds } from './canvas-view'
import { canvasOverlayCommands } from './canvas-overlay-commands'
import { overlayVertices } from './kernel/gpu/canvas-overlay'
import { COMPONENT_PURPLE, SELECTION_BLUE, SKETCH_SELECTION, srgbUnit } from './selection-blue'
import { componentChromeSelection } from './component-chrome'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: any
let root: Root | undefined
let mount: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  ({ dom } = installCanvasGestureDom())
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  mount?.remove()
  mount = undefined
  interfacePreference.reset()
  dom?.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function componentFixture() {
  const doc = blank('Sketch component chrome')
  const shape = node('rectangle', 0, 0, 120, 80)
  shape.name = 'Button'
  shape.fills = [paint('#2563eb')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])
  const mainId = editor.createComponent()
  const instanceId = editor.insertComponent(mainId, { x: 200, y: 0 })
  return { editor, mainId, instanceId }
}

function overlayFor(ed: Editor, ids: string[], uiMode: 'figma' | 'sketch' = 'sketch') {
  const doc = ed.state.doc
  const entries = scene(doc, doc.pages[0].id)
  const selected = entries.filter(entry => ids.includes(entry.id))
  const local = ids.length === 1 ? selectionLocalBounds(doc, ids[0]) : null
  const corners = local
    ? boxPoints(local).map(point => apply(selected[0].matrix, point))
    : boxPoints(bounds(selected.map(entry => entry.bounds)))
  return canvasOverlayCommands({
    document: doc, pageId: doc.pages[0].id, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
    selected, owners: ids,
    frameTitles: entries.filter(entry => ['frame', 'section'].includes(doc.nodes[entry.id].kind)),
    localSelection: local, selectionCorners: corners, selectionBox: bounds(corners), measurementTarget: null,
    uiMode,
  })
}

function colorPresent(data: Float32Array, hex: string) {
  const [r, g, b, a] = new Float32Array(srgbUnit(hex))
  for (let index = 0; index < data.length; index += 8) {
    if (data[index + 2] === r && data[index + 3] === g && data[index + 4] === b && data[index + 5] === a) return true
  }
  return false
}

test('#5884 Sketch component main, instance, and multi-selection use purple chrome in DOM and GPU overlays', async () => {
  const { editor: ed, mainId, instanceId } = componentFixture()
  expect(componentChromeSelection('sketch', [ed.state.doc.nodes[mainId]])).toBe(true)
  expect(componentChromeSelection('sketch', [ed.state.doc.nodes[mainId], ed.state.doc.nodes[instanceId]])).toBe(true)
  const plain = node('rectangle', 300, 0, 80, 60)
  ed.change('plain', doc => {
    doc.nodes[plain.id] = plain
    doc.pages[0].children.push(plain.id)
  })
  expect(componentChromeSelection('sketch', [ed.state.doc.nodes[plain.id]])).toBe(false)
  expect(componentChromeSelection('figma', [ed.state.doc.nodes[mainId]])).toBe(true)

  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  ed.select([mainId])
  await act(async () => {
    root!.render(<Canvas editor={ed} />)
    for (let index = 0; index < 8; index++) await Promise.resolve()
  })

  const assertDomAccent = (accent: string) => {
    const outline = mount!.querySelector('[data-testid="canvas-selection-outline"]')
    expect(outline?.getAttribute('stroke')).toBe(accent)
    for (let index = 0; index < 4; index++) {
      expect(mount!.querySelector(`[data-selection-resize-inset="${index}"]`)?.getAttribute('fill')).toBe(accent)
    }
    const pill = mount!.querySelector('[data-testid="canvas-selection-size"]')
    expect(pill?.querySelector('.selection-size-pill-component')).not.toBeNull()
    const view = { x: 0, y: 0, zoom: 1 }
    const commands = overlayFor(ed, ed.state.selection).commands
    const vertices = overlayVertices(commands, view, 480, 320)
    expect(colorPresent(vertices, accent)).toBe(true)
    expect(colorPresent(vertices, SKETCH_SELECTION)).toBe(false)
    expect(colorPresent(vertices, SELECTION_BLUE)).toBe(false)
  }

  assertDomAccent(COMPONENT_PURPLE)
  await act(async () => { ed.select([instanceId]) })
  assertDomAccent(COMPONENT_PURPLE)
  await act(async () => { ed.select([mainId, instanceId]) })
  const members = [...mount.querySelectorAll('[data-testid="canvas-selection-member"]')]
  expect(members.length).toBe(2)
  for (const member of members) expect(member.getAttribute('stroke')).toBe(COMPONENT_PURPLE)
  assertDomAccent(COMPONENT_PURPLE)

  await act(async () => { ed.select([plain.id]) })
  expect(mount.querySelector('[data-testid="canvas-selection-outline"]')?.getAttribute('stroke')).toBe(SKETCH_SELECTION)
  for (let index = 0; index < 4; index++) {
    expect(mount.querySelector(`[data-selection-resize-inset="${index}"]`)?.getAttribute('fill')).toBe(SKETCH_SELECTION)
  }
})
