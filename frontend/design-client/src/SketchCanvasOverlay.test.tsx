// @vitest-environment jsdom
// SketchCanvasOverlay places one overlay target from its page-scene box.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { allParents, scene, type SceneEntry } from './geometry'
import { blank, node, uid, type Bounds, type DesignDocument } from './model'
import { SketchCanvasOverlay } from './SketchCanvasOverlay'

vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: ({ pageId, id, box, zoom }: { pageId: string; id: string; box: Bounds; zoom: number }) =>
    React.createElement('div', { 'data-testid': 'mock-transparent-overlay', 'data-page-id': pageId, 'data-node-id': id,
      'data-box': JSON.stringify(box), 'data-zoom': String(zoom) }),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement
let editor: Editor | undefined

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host.remove()
  document.body.replaceChildren()
})

async function render(element: React.ReactNode) {
  await act(async () => root?.render(element))
}

/** The page and box SketchCanvasOverlay looked up before sketchOverlayTarget,
 * verbatim apart from the non-null assertion that `has` had just proved. */
function pageTarget(doc: DesignDocument, target: string, parents: ReadonlyMap<string, string>) {
  let pageId = target
  while (parents.has(pageId)) pageId = parents.get(pageId) ?? pageId
  return { pageId, box: scene(doc, pageId).find(e => e.id === target && !e.hidden)?.bounds }
}

/** A cover page, then a page whose first root is a decoy beside the host
 * frame: frame > rotated frame > group > target group (a visible panel and a
 * hidden ghost), with a hotspot in the host frame. */
function fixture() {
  const doc = blank('Sketch overlay preview')
  const page = doc.pages[0]
  const frame = node('frame', 300, 40, 400, 300)
  const decoy = node('rectangle', 0, 900, 10, 10)
  const source = node('rectangle', 20, 30, 120, 40)
  const nested = node('frame', 10, 20, 200, 200)
  const group = node('group', 5, 7, 50, 50)
  const target = node('group', 1, 2, 80, 60)
  const panel = node('rectangle', 0, 0, 80, 60), ghost = node('rectangle', 0, 0, 300, 300)
  ghost.visible = false
  nested.transform = [0, 1, -1, 0, 10, 20]
  nested.children = [group.id]; group.children = [target.id]; target.children = [panel.id, ghost.id]
  frame.children = [source.id, nested.id]
  doc.nodes = Object.fromEntries([frame, decoy, source, nested, group, target, panel, ghost].map(n => [n.id, n]))
  page.children = [decoy.id, frame.id]
  doc.pages.unshift({ id: uid(), name: '封面', children: [], background: '#f5f5f5' })
  return { doc, page, frame, source, group, target, ghost }
}

function setup(doc: DesignDocument) {
  editor = new Editor(doc)
  const current = editor.state.doc
  const entries = scene(current, doc.pages[1].id)
  const entry = (id: string): SceneEntry => {
    const found = entries.find(e => e.id === id)
    if (!found) throw new Error('no scene entry for ' + id)
    return found
  }
  return { editor, current, entry }
}

test('SketchCanvasOverlay places a nested target at its page-scene box', async () => {
  const { doc, page, frame, source, target } = fixture()
  const { editor, current, entry } = setup(doc)
  const expected = pageTarget(current, target.id, editor.parentMap(current))
  // The walk in production reads the editor's topology; it must be the same
  // parent relation the document-derived index gives the differential test.
  expect([...editor.parentMap(current)].sort()).toEqual([...allParents(current)].sort())
  // By hand: the quarter-turned frame maps (x, y) to (−y, x). The target's
  // origin lands at (301, 66) and its visible 80×60 panel spans x 241…301,
  // y 66…146. The hidden ghost does not widen the group.
  expect(expected).toEqual({ pageId: page.id, box: { x: 241, y: 66, width: 60, height: 80 } })
  const overlay = (view: { x: number; y: number; zoom: number }) =>
    <SketchCanvasOverlay editor={editor} source={entry(source.id)} frame={entry(frame.id)} target={target.id} view={view} locale="en" />
  const preview = () => host.querySelector<HTMLElement>('[data-testid="sketch-overlay-preview"]')
  const painted = () => host.querySelector<HTMLElement>('[data-testid="mock-transparent-overlay"]')

  await render(overlay({ x: 100, y: 50, zoom: 2 }))
  expect(preview()?.style.width).toBe('120px')
  expect(preview()?.style.height).toBe('160px')
  // Centred on the host frame: 300 + (400 − 60) / 2 = 470, 40 + (300 − 80) / 2 = 150.
  expect(preview()?.style.transform).toBe('translate3d(1040px, 350px, 0)')
  expect(painted()?.dataset).toMatchObject({ pageId: page.id, nodeId: target.id,
    box: JSON.stringify({ x: 241, y: 66, width: 60, height: 80 }), zoom: '2' })

  await render(overlay({ x: 0, y: 0, zoom: 1 }))
  expect(preview()?.style.width).toBe('60px')
  expect(preview()?.style.height).toBe('80px')
  expect(preview()?.style.transform).toBe('translate3d(470px, 150px, 0)')
  expect(painted()?.dataset.zoom).toBe('1')
})

test('SketchCanvasOverlay renders nothing for a hidden, missing or page-level target', async () => {
  const { doc, page, frame, source, target, group, ghost } = fixture()
  const { editor, entry } = setup(doc)
  const overlay = (id: string) => <SketchCanvasOverlay editor={editor} source={entry(source.id)} frame={entry(frame.id)}
    target={id} view={{ x: 0, y: 0, zoom: 1 }} locale="zh-CN" />
  for (const id of [doc.pages[0].id, page.id, ghost.id, 'missing', '']) {
    expect(pageTarget(editor.state.doc, id, editor.parentMap(editor.state.doc)).box, id).toBeUndefined()
    await render(overlay(id))
    expect(host.querySelector('[data-testid="sketch-overlay-preview"]'), id).toBeNull()
  }
  editor.change('隐藏', draft => { draft.nodes[group.id].visible = false })
  expect(pageTarget(editor.state.doc, target.id, editor.parentMap(editor.state.doc)).box).toBeUndefined()
  await render(overlay(target.id))
  expect(host.querySelector('[data-testid="sketch-overlay-preview"]')).toBeNull()
})
