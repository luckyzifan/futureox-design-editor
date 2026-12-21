// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { CanvasContextMenu } from './CanvasContextMenu'
import { Editor } from './engine'
import { editablePointNetwork } from './editable-network'
import { interfacePreference } from './interface-preference'
import { canDeleteAndHealSelection, deleteAndHealSelection, splitVectorSelection } from './figma-vector-menu'
import { blank, node, type DesignNode, type Network } from './model'
import { editablePointCorner, setEditablePointCorner } from './vector-point-corners'
import { vectorTool } from './utility-tools'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement | undefined
let root: Root | undefined
afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  document.body.innerHTML = ''
  interfacePreference.reset()
})

function square(): Network {
  return {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }, { id: 'c', x: 100, y: 100 }, { id: 'd', x: 0, y: 100 }],
    edges: [
      { id: 'e1', from: 'a', to: 'b' },
      { id: 'e2', from: 'b', to: 'c' },
      { id: 'e3', from: 'c', to: 'd' },
      { id: 'e4', from: 'd', to: 'a' },
    ],
    filledFaces: [['e1', 'e2', 'e3', 'e4']],
  }
}

async function clickDeleteHeal(editor: Editor, vertexId: string) {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(
      <CanvasContextMenu editor={editor} x={20} y={20} worldPoint={{ x: 100, y: 0 }}
        vectorTarget={{ nodeId: editor.state.selection[0], vertexId }} onClose={() => {}} />,
    )
  })
  const button = document.querySelector<HTMLButtonElement>('[data-menu-command="delete-and-heal"]')
  expect(button).not.toBeNull()
  await act(async () => { button?.click() })
}

test('#4491 vector context-menu Delete and Heal works inside an Immer update and restores by undo', async () => {
  const doc = blank('Delete and heal'), shape = node('vector', 0, 0, 100, 100)
  shape.network = square()
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  try {
    editor.select([shape.id])
    editor.set({ tool: 'vector', editingVertex: 'b', editingVertices: ['b'] })
    await clickDeleteHeal(editor, 'b')
    const healed = editor.state.doc.nodes[shape.id].network!
    expect(healed.vertices.map(vertex => vertex.id)).toEqual(['a', 'c', 'd'])
    expect(healed.edges).toHaveLength(3)
    expect(healed.filledFaces).toHaveLength(1)
    expect(healed.filledFaces?.[0]).toHaveLength(3)
    expect(editor.state.editingVertices).toEqual([])
    editor.undo()
    expect(editor.state.doc.nodes[shape.id].network).toEqual(square())
    expect(editor.state.doc.nodes[shape.id].kind).toBe('vector')
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})

test('#4491 basic-shape context-menu Delete and Heal actually heals the rectangle instead of writing a no-op history entry', async () => {
  const doc = blank('Delete and heal rect'), rect = node('rectangle', 0, 0, 100, 80)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  try {
    const vertex = editablePointNetwork(rect, false).vertices[1].id
    editor.select([rect.id])
    editor.set({ tool: 'vector', editingVertex: vertex, editingVertices: [vertex] })
    await clickDeleteHeal(editor, vertex)
    const healed = editor.state.doc.nodes[rect.id]
    expect(healed.kind).toBe('vector')
    expect(healed.network?.vertices).toHaveLength(3)
    expect(healed.network?.edges).toHaveLength(3)
    editor.undo()
    expect(editor.state.doc.nodes[rect.id].kind).toBe('rectangle')
    expect(editor.state.doc.nodes[rect.id].network).toBeUndefined()
  } finally { editor.dispose() }
})

test('#4491 Delete and Heal supports a single-point rounded cornerSource vector and removes all-anchor deletion cleanly', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Corner source heal')
  const shape = node('vector', 0, 0, 100, 100)
  shape.network = square()
  const corner = editablePointCorner(shape, shape.network, 'a')
  expect(corner).toBeDefined()
  if (corner) setEditablePointCorner(shape, corner, 8)
  expect(shape.network).toBeUndefined()
  expect(shape.vectorGeometry?.cornerSource?.radii[0]).toBe(8)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  try {
    editor.select([shape.id])
    editor.set({ tool: 'vector', editingVertex: 'b', editingVertices: ['b'] })
    expect(canDeleteAndHealSelection(editor)).toBe(true)
    expect(deleteAndHealSelection(editor)).toBe(true)
    const healed = editor.state.doc.nodes[shape.id]
    expect(healed.network).toBeUndefined()
    expect(healed.vectorGeometry?.cornerSource?.network.vertices.map(vertex => vertex.id)).toEqual(['a', 'c', 'd'])
    expect(healed.vectorGeometry?.cornerSource?.radii).toEqual([8, 0, 0])
    editor.undo()
    expect(editor.state.doc.nodes[shape.id].vectorGeometry).toEqual(shape.vectorGeometry)
    expect(splitVectorSelection(editor)).toBe(false)
    editor.set({ editingVertex: 'a', editingVertices: ['a', 'b', 'c', 'd'] })
    expect(deleteAndHealSelection(editor)).toBe(true)
    expect(editor.state.doc.nodes[shape.id]).toBeUndefined()
    editor.undo()
    expect(editor.state.doc.nodes[shape.id]).toEqual(shape)
  } finally { editor.dispose() }
})

test('#4491 kernel bend does not mirror an unrelated branch at a 3-way hub', () => {
  const shape = node('vector', 0, 0, 120, 100) as DesignNode
  shape.network = {
    fillRule: 'nonzero',
    vertices: [{ id: 'h', x: 0, y: 0 }, { id: 'a', x: 100, y: 0 }, { id: 'b', x: -50, y: 80 }, { id: 'c', x: -50, y: -80 }],
    edges: [
      { id: 'out', from: 'h', to: 'a', c1: { x: 30, y: 0 }, c2: { x: 70, y: 40 } },
      { id: 'in1', from: 'b', to: 'h', c2: { x: -20, y: 30 } },
      { id: 'in2', from: 'c', to: 'h', c2: { x: -20, y: -30 } },
    ],
    curveModes: { h: 'mirrored' },
  }
  const out = vectorTool(shape, 'bend', { x: 50, y: 0 }, { edge: 'out', parameter: 0.5, delta: { x: 0, y: 30 } })
  const edge = (id: string) => out.network.edges.find(item => item.id === id)
  expect(edge('out')?.c1).not.toEqual({ x: 30, y: 0 })
  expect(edge('in1')?.c2).toEqual({ x: -20, y: 30 })
  expect(edge('in2')?.c2).toEqual({ x: -20, y: -30 })
})

test('#4491 deleting every anchor through Delete and Heal removes the layer instead of leaving a zero-vertex ghost', async () => {
  const doc = blank('Delete all anchors'), shape = node('vector', 0, 0, 100, 100)
  shape.network = square()
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  try {
    editor.select([shape.id])
    editor.set({ tool: 'vector', editingVertex: 'a', editingVertices: ['a', 'b', 'c', 'd'] })
    await clickDeleteHeal(editor, 'a')
    expect(editor.state.doc.nodes[shape.id]).toBeUndefined()
    expect(editor.state.doc.pages[0].children).toEqual([])
    expect(editor.state.editingVertices).toEqual([])
    editor.undo()
    expect(editor.state.doc.nodes[shape.id].network).toEqual(square())
  } finally { editor.dispose() }
})
