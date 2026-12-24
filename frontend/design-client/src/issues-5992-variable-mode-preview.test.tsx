// @vitest-environment jsdom
// Regression for #5992: on the Linux CPU reference path at high zoom, switching
// a variable-bound fill from Dark back to Value must show Value pixels
// immediately (SVG edit preview) while the slow exact CPU frame is pending,
// then hand ownership back to the exact frame. The render-device boundary is
// doubled; no real Electron/GPU or pixel run is claimed.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { Editor } from './engine'
import { emptySystem, setNodeVariableMode } from './design-system'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint, type DesignDocument } from './model'

const surface = vi.hoisted(() => ({
  props: null as import('./kernel/Surface').SurfaceProps | null,
  present: null as ((document: DesignDocument) => void) | null,
}))

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  const emit = (document: DesignDocument) => {
    const props = surface.props
    if (!props?.onPresentation) return
    props.onPresentation({
      ...props, document,
      epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false,
      computeBackend: 'cpu', preview: false, gpuOverlay: false,
    })
  }
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      surface.props = props
      useLayoutEffect(() => {
        emit(props.document)
        surface.present = emit
      }, [])
      return <div className="kernel-presentation" data-presentation-ready="true" />
    },
  }
})

let dom: ReturnType<typeof installCanvasGestureDom>['dom']
let root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]

beforeEach(() => {
  surface.props = null
  surface.present = null
  ;({ dom } = installCanvasGestureDom())
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma', sketchAppearance: 'light', sketchCanvas: 'light' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})

function fixture() {
  const doc = blank('5992')
  doc.schemaVersion = 28
  doc.pages[0].background = '#e8f1ff'
  const title = node('rectangle', 633, 0, 654, 90)
  title.name = '矩形 5'
  title.fills = [paint('#ffffff')]
  title.effects = [{ ...effect('background-blur'), radius: 18, sketchBackdrop: true, visible: true }]
  title.bindings = { 'fills.0.color': 'fill' }
  title.variableModes = { colors: 'Value' }
  // The real document 117 also contains a visible gaussian-blur layer. Keeping
  // it here makes the preview-support gate part of the regression contract:
  // without it a slow CPU frame leaves the previous Dark pixels on screen.
  const image = node('rectangle', 0, 0, 40, 40)
  image.name = 'Image'
  image.effects = [{ ...effect('gaussian-blur'), radius: 4, visible: true }]
  doc.nodes = { [title.id]: title, [image.id]: image }
  doc.pages[0].children = [title.id, image.id]
  const system = doc.designSystem = emptySystem()
  system.collections.colors = { name: 'Collection', modes: ['Value', 'Dark'], defaultMode: 'Value' }
  system.activeModes.colors = 'Value'
  system.variables.fill = {
    name: '试颜量', collection: 'colors', kind: 'color',
    values: { Value: '#ffffff', Dark: '#ff0000' },
  }
  return { doc, title }
}

const preview = () => mount.querySelector<HTMLElement>('[data-testid="canvas-edit-preview"]')!
const previewSurfaceFills = (id: string) => {
  const definition = preview().querySelector(`#surface-${id}`)
  return definition
    ? [...definition.querySelectorAll('path,rect')].map(element => element.getAttribute('fill')).filter(Boolean)
    : []
}

test('#5992 Dark → Value shows the white fill immediately while the exact CPU frame is pending', async () => {
  const { doc, title } = fixture()
  editor = new Editor(doc)
  editor.set({ view: { x: 500 - 960 * 43, y: 400 - 45 * 43, zoom: 43 }, pixelGrid: false, snap: false, snapPixels: false })
  editor.select([title.id])
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
  expect(preview().dataset.active).toBe('false')

  await act(async () => {
    editor.change('设置图层局部模式', draft => setNodeVariableMode(draft, title.id, 'colors', 'Dark'))
  })
  expect(editor.state.doc.nodes[title.id].fills[0].color).toBe('#ff0000')
  expect(preview().dataset.active).toBe('true')
  expect(previewSurfaceFills(title.id)).toContain('#ff0000')
  // Present the Dark exact frame; the preview settles until the next edit.
  await act(async () => { surface.present!(editor.state.doc) })
  expect(preview().dataset.active).toBe('false')

  await act(async () => {
    editor.change('设置图层局部模式', draft => setNodeVariableMode(draft, title.id, 'colors', 'Value'))
  })
  expect(editor.state.doc.nodes[title.id].fills[0].color).toBe('#ffffff')
  // The old red CPU frame is still the only exact frame: the live preview must
  // already show the resolved Value fill, not retain Dark's red.
  expect(preview().dataset.active).toBe('true')
  expect(preview().style.visibility).toBe('visible')
  expect(previewSurfaceFills(title.id)).toContain('#ffffff')
  expect(previewSurfaceFills(title.id)).not.toContain('#ff0000')

  // Once the exact CPU frame catches up, exact pixels own the canvas again.
  await act(async () => { surface.present!(editor.state.doc) })
  expect(preview().dataset.active).toBe('false')
})
