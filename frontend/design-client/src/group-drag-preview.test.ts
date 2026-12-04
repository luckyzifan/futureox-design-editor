// @vitest-environment jsdom
import { expect, test, vi } from 'vitest'
import { blank, node } from './model'
import { translate } from './geometry'
import {
  fillHolesFromBorder, groupDragPreviewPlan, mountGroupDragPreview,
  type GroupDragEntry,
} from './group-drag-preview'

function world(id: string, parent: string, bounds: { x: number; y: number; width: number; height: number },
  ancestors: string[] = [], matrix = [1, 0, 0, 1, bounds.x, bounds.y] as GroupDragEntry['matrix']): GroupDragEntry {
  return { id, parent, bounds, ancestors, matrix }
}

test('a single childless layer is not a group or multi-layer preview', () => {
  const document = blank()
  const frame = node('frame', 0, 0, 400, 300)
  const text = node('text', 40, 50, 80, 24)
  frame.children = [text.id]
  document.nodes = { [frame.id]: frame, [text.id]: text }
  document.pages[0].children = [frame.id]
  const page = document.pages[0].id
  const entries = [
    world(frame.id, page, { x: 0, y: 0, width: 400, height: 300 }, [], frame.transform),
    world(text.id, frame.id, { x: 40, y: 50, width: 80, height: 24 }, [frame.id]),
  ]
  expect(groupDragPreviewPlan(document, page, [text.id], entries)).toBeNull()
})

test('a group lifts one box and a later overlapping sibling keeps the exact path', () => {
  const document = blank()
  const frame = node('frame', 0, 0, 800, 600)
  frame.clip = true
  const group = node('group', 40, 50, 120, 80)
  const child = node('rectangle', 10, 10, 40, 20)
  const badge = node('rectangle', 300, 20, 24, 24)
  group.children = [child.id]
  frame.children = [group.id, badge.id]
  document.nodes = { [frame.id]: frame, [group.id]: group, [child.id]: child, [badge.id]: badge }
  document.pages[0].children = [frame.id]
  const page = document.pages[0].id
  const entries = [
    world(frame.id, page, { x: 0, y: 0, width: 800, height: 600 }, [], frame.transform),
    world(group.id, frame.id, { x: 40, y: 50, width: 120, height: 80 }, [frame.id]),
    world(child.id, group.id, { x: 50, y: 60, width: 40, height: 20 }, [frame.id, group.id]),
    world(badge.id, frame.id, { x: 300, y: 20, width: 24, height: 24 }, [frame.id]),
  ]
  const plan = groupDragPreviewPlan(document, page, [group.id], entries)
  expect(plan?.sprites).toHaveLength(1)
  expect(plan?.sprites[0].box).toEqual({ x: 40, y: 50, width: 120, height: 80 })
  expect(plan?.sprites[0].clip).toEqual({ x: 0, y: 0, width: 800, height: 600 })
  badge.transform = [1, 0, 0, 1, 50, 60]
  entries[3] = world(badge.id, frame.id, { x: 50, y: 60, width: 24, height: 24 }, [frame.id])
  expect(groupDragPreviewPlan(document, page, [group.id], entries)).toBeNull()
})

test('two disjoint layers lift separately, and overlapping ones do not', () => {
  const document = blank()
  const frame = node('frame', 0, 0, 800, 400)
  const left = node('group', 20, 30, 80, 40)
  const right = node('rectangle', 200, 30, 50, 40)
  const leftChild = node('rectangle', 0, 0, 80, 40)
  left.children = [leftChild.id]
  frame.children = [left.id, right.id]
  document.nodes = { [frame.id]: frame, [left.id]: left, [right.id]: right, [leftChild.id]: leftChild }
  document.pages[0].children = [frame.id]
  const page = document.pages[0].id
  const entries = [
    world(frame.id, page, { x: 0, y: 0, width: 800, height: 400 }, [], frame.transform),
    world(left.id, frame.id, { x: 20, y: 30, width: 80, height: 40 }, [frame.id]),
    world(leftChild.id, left.id, { x: 20, y: 30, width: 80, height: 40 }, [frame.id, left.id]),
    world(right.id, frame.id, { x: 200, y: 30, width: 50, height: 40 }, [frame.id]),
  ]
  const plan = groupDragPreviewPlan(document, page, [left.id, right.id], entries)
  expect(plan?.sprites.map(sprite => sprite.box)).toEqual([
    { x: 20, y: 30, width: 80, height: 40 },
    { x: 200, y: 30, width: 50, height: 40 },
  ])
  expect(groupDragPreviewPlan(document, page, [left.id, leftChild.id], entries)?.sprites).toHaveLength(1)
  entries[3] = world(right.id, frame.id, { x: 40, y: 30, width: 50, height: 40 }, [frame.id])
  expect(groupDragPreviewPlan(document, page, [left.id, right.id], entries)).toBeNull()
})

test('a rotated clipping ancestor and an auto-layout parent stay on the exact path', () => {
  const document = blank()
  const frame = node('frame', 0, 0, 200, 200)
  frame.clip = true
  const group = node('group', 10, 10, 40, 40)
  const child = node('rectangle', 0, 0, 40, 40)
  group.children = [child.id]
  frame.children = [group.id]
  document.nodes = { [frame.id]: frame, [group.id]: group, [child.id]: child }
  document.pages[0].children = [frame.id]
  const page = document.pages[0].id
  const entries = [
    world(frame.id, page, { x: 0, y: 0, width: 200, height: 200 }, [], [0, 1, -1, 0, 0, 0]),
    world(group.id, frame.id, { x: 10, y: 10, width: 40, height: 40 }, [frame.id]),
    world(child.id, group.id, { x: 10, y: 10, width: 40, height: 40 }, [frame.id, group.id]),
  ]
  expect(groupDragPreviewPlan(document, page, [group.id], entries)).toBeNull()
  entries[0] = world(frame.id, page, { x: 0, y: 0, width: 200, height: 200 }, [], frame.transform)
  frame.layout = { mode: 'horizontal' } as NonNullable<typeof frame.layout>
  expect(groupDragPreviewPlan(document, page, [group.id], entries)).toBeNull()
})

test('a cleared rectangle copies the nearest pixel outside every hole', () => {
  const width = 6, height = 4, pixels = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < pixels.length; i += 4) { pixels[i] = 40; pixels[i + 3] = 255 }
  for (let y = 1; y <= 2; y++) for (let x = 1; x <= 2; x++) pixels[(y * width + x) * 4] = 0
  pixels[(1 * width + 4) * 4] = 0
  pixels[(2 * width + 4) * 4] = 0
  fillHolesFromBorder(pixels, width, height, [{ x: 1, y: 1, width: 2, height: 2 }, { x: 4, y: 1, width: 1, height: 2 }])
  expect(pixels[(1 * width + 1) * 4]).toBe(40)
  expect(pixels[(2 * width + 4) * 4]).toBe(40)
  expect(pixels[(1 * width + 3) * 4]).toBe(40)
})

test('the mounted sprites follow one translation and keep the selection color', () => {
  const host = document.createElement('div')
  host.innerHTML = '<div class="kernel-presentation" data-presentation-ready="true"><canvas></canvas></div>'
  document.body.append(host)
  const pixels = new Uint8ClampedArray(200 * 200 * 4)
  const context = {
    setTransform() {}, scale() {}, drawImage() {}, clearRect() {}, putImageData() {},
    getImageData: () => ({ data: pixels, width: 200, height: 200, colorSpace: 'srgb' as const }),
  }
  const getContext = ((kind: string) => kind === '2d' ? context : null) as unknown as HTMLCanvasElement['getContext']
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(getContext)
  const bounds = vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 200))
  try {
    const layer = mountGroupDragPreview(host, {
      plan: { sprites: [
        { box: { x: 20, y: 30, width: 40, height: 20 }, clip: null },
        { box: { x: 90, y: 30, width: 30, height: 20 }, clip: null },
      ] },
      view: { x: 0, y: 0, zoom: 1 },
      corners: [{ x: 20, y: 30 }, { x: 120, y: 30 }, { x: 120, y: 50 }, { x: 20, y: 50 }],
      ids: ['left', 'right'], drawSelection: true, selectionColor: '#ff5b00',
    })
    expect(layer?.group).toBe(true)
    const root = host.querySelector('[data-testid="group-drag-preview"]')!
    expect(root.getAttribute('data-group-follow')).toBe('true')
    expect(root.getAttribute('data-sprite-count')).toBe('2')
    layer!.place(translate(8, 5), { x: 0, y: 0 })
    const sprites = [...root.querySelectorAll('canvas')].slice(1)
    expect(sprites[0].style.transform).toContain('8')
    expect(sprites[1].style.transform).toContain('8')
    expect(root.querySelector('polygon')!.getAttribute('stroke')).toBe('#ff5b00')
    const samples = JSON.parse(root.getAttribute('data-place-samples')!) as number[]
    expect(samples.length).toBe(1)
    expect(samples[0]).toBeLessThan(50)
    layer!.destroy()
    expect(host.querySelector('[data-testid="group-drag-preview"]')).toBeNull()
  } finally {
    canvas.mockRestore()
    bounds.mockRestore()
    host.remove()
  }
})
