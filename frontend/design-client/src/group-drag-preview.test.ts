// @vitest-environment jsdom
import { expect, test, vi } from 'vitest'
import { blank, node } from './model'
import { translate } from './geometry'
import {
  uniformCropColor, groupDragDeviceOffset, groupDragFits, groupDragPreviewPlan, mountGroupDragPreview,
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
  expect(groupDragFits(plan!, translate(20, 5), 2)).toBe(true)
  expect(groupDragFits(plan!, translate(230, -20), 2)).toBe(false)
  expect(groupDragFits(plan!, translate(-40, 0), 2)).toBe(false)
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

test('captured holes require a uniform opaque border', () => {
  let differentEdge = false, alpha = 255
  const sample: Pick<CanvasRenderingContext2D, 'getImageData'> = {
    getImageData(x, _y, width, height) {
      const data = new Uint8ClampedArray(width * height * 4)
      for (let i = 0; i < data.length; i += 4) data.set([40, 0, 0, alpha], i)
      if (differentEdge && x === 5) data[0] = 50
      return { data, width, height, colorSpace: 'srgb' }
    },
  }
  const crop = { x: 1, y: 1, width: 4, height: 2 }
  expect(uniformCropColor(sample, crop)).toEqual(new Uint8ClampedArray([40, 0, 0, 255]))
  differentEdge = true
  expect(uniformCropColor(sample, crop)).toBeUndefined()
  differentEdge = false
  alpha = 0
  expect(uniformCropColor(sample, crop)).toBeUndefined()
})

test('only whole device-pixel translations may move captured group pixels', () => {
  expect(groupDragDeviceOffset(translate(1, 3), .5, 2)).toEqual({ x: .5, y: 1.5 })
  expect(groupDragDeviceOffset(translate(.25, 3), .5, 2)).toBeUndefined()
  expect(groupDragDeviceOffset([0, 1, -1, 0, 0, 0], 1, 1)).toBeUndefined()
})

test('the mounted sprites follow one translation and keep the selection color', () => {
  const host = document.createElement('div')
  host.innerHTML = '<div class="kernel-presentation" data-presentation-ready="true"><canvas></canvas></div>'
  document.body.append(host)
  const context = {
    setTransform() {}, scale() {}, drawImage() {}, clearRect() {}, fillRect() {},
    getImageData: (_x: number, _y: number, width: number, height: number) =>
      ({ data: new Uint8ClampedArray(width * height * 4).fill(255), width, height, colorSpace: 'srgb' as const }),
  }
  const getContext = ((kind: string) => kind === '2d' ? context : null) as unknown as HTMLCanvasElement['getContext']
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(getContext)
  const bounds = vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 200))
  try {
    const layer = mountGroupDragPreview(host, {
      plan: { sprites: [
        { box: { x: 20, y: 30, width: 40, height: 20 }, clip: null },
        { box: { x: 90, y: 30, width: 30, height: 20 }, clip: null },
      ], stationary: [] },
      view: { x: 0, y: 0, zoom: 1 },
      corners: [{ x: 20, y: 30 }, { x: 120, y: 30 }, { x: 120, y: 50 }, { x: 20, y: 50 }],
      ids: ['left', 'right'], drawSelection: true, selectionColor: '#ff5b00',
    })
    expect(layer?.group).toBe(true)
    const root = host.querySelector('[data-testid="group-drag-preview"]')!
    expect(root.getAttribute('data-group-follow')).toBe('true')
    expect(root.getAttribute('data-sprite-count')).toBe('2')
    layer!.place(translate(8, 5), { x: 0, y: 0 })
    const sprites = [...root.querySelectorAll('canvas')]
    expect(sprites).toHaveLength(2)
    expect(root.querySelectorAll('[data-group-drag-erase]')).toHaveLength(2)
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
