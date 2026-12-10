import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, node, uid, type DesignNode } from './model'
import { allParents, multiply, rotate, translate, worldMatrix } from './geometry'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(e => e.dispose())
  interfacePreference.reset()
})

function makeEditor(nodes: DesignNode[], roots: string[]) {
  const doc = blank('hierarchy-test')
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  doc.pages[0].children = roots
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

describe('comprehensive hierarchy conversions (#2319)', () => {
  test('group <-> ungroup preserves world transforms for rotated and scaled children and round-trips via undo/redo', () => {
    const a = node('rectangle', 50, 40, 80, 50)
    a.transform = multiply(translate(50, 40), rotate(30))
    const b = node('ellipse', 200, 120, 60, 60)
    b.transform = [1.5, 0, 0, 0.75, 200, 120]

    const editor = makeEditor([a, b], [a.id, b.id])
    const worldBeforeA = worldMatrix(editor.state.doc, a.id)
    const worldBeforeB = worldMatrix(editor.state.doc, b.id)

    editor.select([a.id, b.id])
    editor.group(false, undefined, 'group')
    const groupId = editor.state.selection[0]
    expect(editor.state.doc.nodes[groupId]?.kind).toBe('group')
    expect(editor.state.doc.nodes[groupId].children).toEqual([a.id, b.id])

    // World transforms of children must stay invariant after grouping
    const worldGroupedA = worldMatrix(editor.state.doc, a.id)
    const worldGroupedB = worldMatrix(editor.state.doc, b.id)
    worldGroupedA.forEach((v, i) => expect(v).toBeCloseTo(worldBeforeA[i], 5))
    worldGroupedB.forEach((v, i) => expect(v).toBeCloseTo(worldBeforeB[i], 5))

    // Ungroup restores page root parenthood and exact world matrices
    editor.select([groupId])
    editor.ungroup()
    expect(editor.state.doc.nodes[groupId]).toBeUndefined()
    expect(editor.state.doc.pages[0].children).toEqual([a.id, b.id])
    worldMatrix(editor.state.doc, a.id).forEach((v, i) => expect(v).toBeCloseTo(worldBeforeA[i], 5))
    worldMatrix(editor.state.doc, b.id).forEach((v, i) => expect(v).toBeCloseTo(worldBeforeB[i], 5))

    // Undo restores group; redo ungroups cleanly
    editor.undo()
    expect(editor.state.doc.nodes[groupId]?.kind).toBe('group')
    editor.redo()
    expect(editor.state.doc.nodes[groupId]).toBeUndefined()
    expect(editor.state.doc.pages[0].children).toEqual([a.id, b.id])
  })

  test('group <-> frame <-> section <-> graphic container wrapping preserves child order and world positions', () => {
    const r1 = node('rectangle', 20, 30, 60, 40)
    const r2 = node('rectangle', 120, 80, 50, 50)
    const editor = makeEditor([r1, r2], [r1.id, r2.id])
    const w1 = worldMatrix(editor.state.doc, r1.id)
    const w2 = worldMatrix(editor.state.doc, r2.id)

    for (const kind of ['frame', 'section', 'graphic', 'group'] as const) {
      if (kind === 'section') interfacePreference.set({ uiMode: 'sketch' })
      else interfacePreference.set({ uiMode: 'figma' })
      editor.select([r1.id, r2.id])
      editor.group(false, undefined, kind)
      const containerId = editor.state.selection[0]
      const containerNode = editor.state.doc.nodes[containerId]
      expect(containerNode?.kind).toBe(kind === 'graphic' ? 'frame' : kind)
      if (kind === 'graphic') expect(containerNode?.graphic).toBe(true)
      expect(containerNode.children).toEqual([r1.id, r2.id])
      worldMatrix(editor.state.doc, r1.id).forEach((v, i) => expect(v).toBeCloseTo(w1[i], 5))
      worldMatrix(editor.state.doc, r2.id).forEach((v, i) => expect(v).toBeCloseTo(w2[i], 5))

      editor.select([containerId])
      editor.ungroup()
      expect(editor.state.doc.nodes[containerId]).toBeUndefined()
      expect(editor.state.doc.pages[0].children).toEqual([r1.id, r2.id])
    }
  })

  test('reparenting across nested rotated containers preserves exact world coordinates', () => {
    const outerA = node('frame', 100, 50, 300, 300)
    outerA.transform = multiply(translate(100, 50), rotate(15))
    const outerB = node('frame', 500, 200, 300, 300)
    outerB.transform = multiply(translate(500, 200), rotate(-25))
    const child = node('rectangle', 40, 60, 50, 30)
    outerA.children = [child.id]

    const editor = makeEditor([outerA, outerB, child], [outerA.id, outerB.id])
    const beforeWorld = worldMatrix(editor.state.doc, child.id)

    editor.reparent(child.id, outerB.id)
    expect(allParents(editor.state.doc).get(child.id)).toBe(outerB.id)
    expect(editor.state.doc.nodes[outerA.id].children).toEqual([])
    expect(editor.state.doc.nodes[outerB.id].children).toEqual([child.id])

    const afterWorld = worldMatrix(editor.state.doc, child.id)
    afterWorld.forEach((v, i) => expect(v).toBeCloseTo(beforeWorld[i], 5))

    // Reparent back to page root preserves world position too
    editor.reparent(child.id, editor.state.page)
    expect(allParents(editor.state.doc).get(child.id)).toBe(editor.state.page)
    worldMatrix(editor.state.doc, child.id).forEach((v, i) => expect(v).toBeCloseTo(beforeWorld[i], 5))
  })

  test('component creation -> instance insertion -> detachInstance preserves hierarchy and edits independently', () => {
    const card = node('frame', 20, 20, 180, 100)
    const label = node('rectangle', 16, 16, 80, 24)
    card.children = [label.id]

    const editor = makeEditor([card, label], [card.id])
    editor.select([card.id])
    editor.createComponent()
    const componentId = editor.state.selection[0]
    expect(editor.state.doc.nodes[componentId]?.component).toBeTruthy()

    editor.insertComponent(componentId)
    const instanceId = editor.state.selection[0]
    expect(instanceId).not.toBe(componentId)
    expect(editor.state.doc.nodes[instanceId]?.instance?.componentId).toBe(componentId)

    editor.detachInstance(instanceId)
    const detached = editor.state.doc.nodes[instanceId]
    expect(detached).toBeTruthy()
    expect(detached.instance).toBeUndefined()
    expect(detached.children.length).toBeGreaterThanOrEqual(1)
  })

  test('boolean group creation (union / subtract / intersect / exclude) wraps operands cleanly', () => {
    for (const op of ['union', 'subtract', 'intersect', 'exclude'] as const) {
      const r1 = node('rectangle', 0, 0, 100, 100)
      const r2 = node('ellipse', 50, 50, 100, 100)
      const editor = makeEditor([r1, r2], [r1.id, r2.id])
      editor.select([r1.id, r2.id])
      editor.group(false, op, 'group')
      const boolId = editor.state.selection[0]
      expect(editor.state.doc.nodes[boolId]?.booleanOperation).toBe(op)
      expect(editor.state.doc.nodes[boolId].children).toEqual([r1.id, r2.id])

      editor.undo()
      expect(editor.state.doc.nodes[boolId]).toBeUndefined()
      expect(editor.state.doc.pages[0].children).toEqual([r1.id, r2.id])
    }
  })

  test('auto-layout container conversion (horizontal / vertical / grid / none) maintains child membership', () => {
    const frame = node('frame', 0, 0, 400, 300)
    const c1 = node('rectangle', 10, 10, 60, 40)
    const c2 = node('rectangle', 90, 10, 60, 40)
    frame.children = [c1.id, c2.id]

    const editor = makeEditor([frame, c1, c2], [frame.id])
    for (const mode of ['horizontal', 'vertical', 'grid', 'none'] as const) {
      editor.update([frame.id], n => {
        n.layout = { ...defaultLayout(), mode }
      }, `layout-${mode}`)
      expect(editor.state.doc.nodes[frame.id].layout?.mode).toBe(mode)
      expect(editor.state.doc.nodes[frame.id].children).toEqual([c1.id, c2.id])
    }
  })

  test('mask group creation marks mask flag on bottom child and preserves structure on undo', () => {
    const maskShape = node('ellipse', 0, 0, 100, 100)
    const content = node('rectangle', 20, 20, 120, 120)
    const editor = makeEditor([maskShape, content], [maskShape.id, content.id])
    editor.select([maskShape.id, content.id])
    editor.group(true, undefined, 'group')
    const groupId = editor.state.selection[0]
    expect(editor.state.doc.nodes[groupId]?.kind).toBe('group')
    expect(editor.state.doc.nodes[maskShape.id]?.mask).toBe(true)

    editor.undo()
    expect(editor.state.doc.nodes[groupId]).toBeUndefined()
    expect(editor.state.doc.nodes[maskShape.id]?.mask).toBe(false)
  })

  test('multi-page copy/paste isolation: page switching never corrupts sibling pages', () => {
    const doc = blank('multi-page')
    const p1 = doc.pages[0]
    const p2 = { id: uid(), name: 'Page 2', children: [] as string[], background: '#ffffff' }
    doc.pages.push(p2)
    const f1 = node('frame', 0, 0, 200, 200)
    const r1 = node('rectangle', 10, 10, 50, 50)
    f1.children = [r1.id]
    doc.nodes = { [f1.id]: f1, [r1.id]: r1 }
    p1.children = [f1.id]

    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([f1.id])
    editor.copy()
    expect(editor.switchPage(p2.id)).toBe(true)
    editor.paste(true)
    expect(editor.state.doc.pages[0].children).toEqual([f1.id])
    expect(editor.state.doc.pages[1].children).toHaveLength(1)
    const copyId = editor.state.doc.pages[1].children[0]
    expect(copyId).not.toBe(f1.id)
    expect(editor.state.doc.nodes[copyId].children).toHaveLength(1)
  })
})
