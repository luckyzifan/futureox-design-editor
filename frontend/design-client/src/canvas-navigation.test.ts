import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, uid } from './model'
import { scene } from './geometry'
import { hitPrototypeHead, hitPrototypeLink, jumpFrame, stepSketchFrame, jumpPage, jumpToNode, orderedFrames, pageOfNode, prototypeArrowPoints, prototypeLinks } from './canvas-navigation'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()) })

function document() {
  const doc = blank('导航')
  doc.schemaVersion = 4
  const left = node('frame', 0, 0, 200, 100)
  const right = node('frame', 360, 8, 160, 90)
  const child = node('rectangle', 20, 20, 40, 30)
  left.children = [child.id]
  const other = node('frame', 12, 18, 140, 80)
  const page = { id: uid(), name: '第二页', children: [other.id], background: '#ffffff' }
  doc.nodes = { [left.id]: left, [right.id]: right, [child.id]: child, [other.id]: other }
  doc.pages[0].children = [left.id, right.id]
  doc.pages.push(page)
  doc.prototype = { interactions: { [child.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: other.id }] }], [left.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: right.id }] }] } }
  return { doc, left, right, child, other, page }
}

test('frame order, page ownership and prototype noodles follow the canvas', () => {
  const { doc, left, right, child, other } = document()
  expect(orderedFrames(doc, doc.pages[0].id).map(frame => frame.id)).toEqual([left.id, right.id])
  expect(pageOfNode(doc, child.id)).toBe(doc.pages[0].id)
  expect(pageOfNode(doc, other.id)).toBe(doc.pages[1].id)
  const links = prototypeLinks(doc, doc.pages[0].id)
  expect(links.map(link => link.targetId).sort()).toEqual([other.id, right.id].sort())
  const local = links.find(link => link.targetId === right.id)!
  const remote = links.find(link => link.targetId === other.id)!
  expect(remote.offPage).toBe(true)
  expect(remote.label).toBe('第二页')
  expect(hitPrototypeLink(links, local.from, 1)?.id).toBe(local.id)
  expect(hitPrototypeHead(local, local.to, 1)).toBe(true)
  const arrow = prototypeArrowPoints(local.to, local.c2, 1)
  expect(arrow[0]).toEqual(local.to)
  const base = { x: (arrow[1].x + arrow[2].x) / 2, y: (arrow[1].y + arrow[2].y) / 2 }
  const along = (local.to.x - base.x) * (local.to.x - local.c2.x) + (local.to.y - base.y) * (local.to.y - local.c2.y)
  expect(along).toBeGreaterThan(0)
  expect(hitPrototypeLink(links, { x: -100, y: -100 }, 1)).toBeNull()
  expect(scene(doc, doc.pages[0].id).some(entry => entry.id === other.id)).toBe(false)
})

test('zoom-to follows a prototype target onto another page, page jumps stop at the ends and frame jumps wrap', () => {
  const { doc, left, right, other } = document()
  const editor = new Editor(doc)
  editors.push(editor)
  const size = { width: 800, height: 600 }
  expect(jumpToNode(editor, other.id, size)).toBe(true)
  expect(editor.state.page).toBe(doc.pages[1].id)
  expect(editor.state.selection).toEqual([other.id])
  expect(editor.state.view.zoom).toBeGreaterThan(1)
  expect(jumpPage(editor, 1)).toBe(false)
  expect(jumpPage(editor, -1)).toBe(true)
  expect(editor.state.page).toBe(doc.pages[0].id)
  expect(jumpFrame(editor, 1, size)).toBe(true)
  expect(editor.state.selection).toEqual([left.id])
  expect(jumpFrame(editor, 1, size)).toBe(true)
  expect(editor.state.selection).toEqual([right.id])
  // Figma N/Shift+N wrap at the first and last frame.
  expect(jumpFrame(editor, 1, size)).toBe(true)
  expect(editor.state.selection).toEqual([left.id])
  editor.select([left.children[0]])
  expect(jumpFrame(editor, 1, size)).toBe(true)
  expect(editor.state.selection).toEqual([right.id])
})

test('Sketch Fn+Right cycles from a selected child through graphics and section frames without zoom or history changes', () => {
  const { doc, left, right, child } = document()
  const section = node('section', 720, 0, 300, 200)
  const graphic = node('frame', 20, 20, 240, 120)
  graphic.graphic = true
  doc.schemaVersion = 38
  section.children = [graphic.id]
  doc.pages[0].children.push(section.id)
  doc.nodes[section.id] = section
  doc.nodes[graphic.id] = graphic
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([child.id])
  editor.set({ view: { x: 0, y: 0, zoom: 0.74 } })
  const size = { width: 786, height: 660 }
  for (const id of [right.id, graphic.id, left.id]) {
    expect(stepSketchFrame(editor, 1, size, 52)).toBe(true)
    expect(editor.state.selection).toEqual([id])
    expect(editor.state.view.zoom).toBe(0.74)
  }
  expect(editor.state.view.y + 50 * 0.74).toBeCloseTo(356)
  expect(editor.canUndo).toBe(false)
})
