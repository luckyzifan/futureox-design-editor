import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { Canvas } from './Canvas'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="mock-kernel-surface" />
    },
  }
})

let dom: ReturnType<typeof installCanvasGestureDom>['dom']
let root: Root
let mount: HTMLDivElement
let editors: Editor[] = []

beforeEach(async () => {
  ;({ dom } = installCanvasGestureDom())
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  dom.window.localStorage.clear()
  mount = document.createElement('div')
  document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  for (const editor of editors) editor.dispose()
  editors = []
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function render(ui: React.ReactElement) {
  await act(async () => { root.render(ui) })
  await act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve() })
}

test('#6268 Sketch active wire head suppresses only its duplicate SVG arrow', async () => {
  const doc = blank('Sketch arrow')
  doc.schemaVersion = 39
  const home = node('frame', 0, 0, 240, 160)
  home.name = 'Home'
  const go = node('rectangle', 20, 20, 80, 32)
  go.name = 'GoNextBtn'
  const other = node('rectangle', 20, 80, 80, 32)
  other.name = 'OtherBtn'
  home.children = [go.id, other.id]
  const target = node('frame', 380, 0, 240, 160)
  target.name = 'Detail'
  doc.nodes = Object.fromEntries([home, go, other, target].map(item => [item.id, item]))
  doc.pages[0].children = [home.id, target.id]
  doc.prototype = {
    startNode: home.id,
    interactions: {
      [go.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id, transitionStyle: 'none' }] }],
      [other.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id, transitionStyle: 'none' }] }],
    },
  }
  const editor = editorFor(doc)
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })

  await render(<Canvas editor={editor} sketchPrototype inspectorVisible={false} />)
  const arrows = () => [...mount.querySelectorAll<SVGElement>('[data-testid="prototype-link-arrow"]')]
  expect(arrows()).toHaveLength(2)

  await act(async () => { editor.select([go.id]) })
  await render(<Canvas editor={editor} sketchPrototype inspectorVisible={false} />)
  expect(mount.querySelector('[data-testid="sketch-wire-head"]')).not.toBeNull()
  const linkGroups = [...mount.querySelectorAll<SVGGElement>('[data-testid="prototype-link"]')]
  const goLink = linkGroups.find(group => group.getAttribute('data-link-id')?.startsWith(`${go.id}:`))!
  const otherLink = linkGroups.find(group => group.getAttribute('data-link-id')?.startsWith(`${other.id}:`))!
  expect(goLink.querySelector('[data-testid="prototype-link-arrow"]')).toBeNull()
  expect(otherLink.querySelector('[data-testid="prototype-link-arrow"]')).not.toBeNull()

  // When no wire head is active the static arrow returns.
  await act(async () => { editor.select([target.id]) })
  await render(<Canvas editor={editor} sketchPrototype inspectorVisible={false} />)
  expect(mount.querySelector('[data-testid="sketch-wire-head"]')).toBeNull()
  expect(mount.querySelector('[data-testid="prototype-link-arrow"]')).not.toBeNull()
})
