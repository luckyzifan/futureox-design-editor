// @vitest-environment jsdom
import {expect,test,vi} from 'vitest'
import {translate} from './geometry'
import {mountGroupDragPreview} from './group-drag-preview'
test('#6707 reclaimed group preview accumulates two further translations', () => {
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
    layer!.holdForCommit(); layer!.reclaim?.()
    layer!.place(translate(20, -2), { x: 0, y: 0 })
    expect(sprites[0].style.transform).toBe('translate(28px, 3px)')
    expect(sprites[1].style.transform).toBe('translate(28px, 3px)')
    expect(root.querySelector('polygon')!.getAttribute('points')).toBe('48,33 148,33 148,53 48,53')
    layer!.holdForCommit(); layer!.reclaim?.()
    layer!.place(translate(-5, 2), { x: 0, y: 0 })
    expect(sprites[0].style.transform).toBe('translate(23px, 5px)')
    expect(root.querySelector('polygon')!.getAttribute('points')).toBe('43,35 143,35 143,55 43,55')
    layer!.destroy()
    expect(host.querySelector('[data-testid="group-drag-preview"]')).toBeNull()
  } finally {
    canvas.mockRestore()
    bounds.mockRestore()
    host.remove()
  }
})

test('#6707 reclaimed group preview checks stationary bounds for cumulative translation', () => {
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
      ], stationary: [{x:145,y:0,width:20,height:200}] },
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
    layer!.holdForCommit(); layer!.reclaim?.()
    expect(layer!.canPlace(translate(20,-2),2)).toBe(false)
    expect(layer!.canPlace(translate(2,-2),2)).toBe(true)
    expect(sprites[0].style.transform).toBe('translate(8px, 5px)')
    layer!.destroy()
    expect(host.querySelector('[data-testid="group-drag-preview"]')).toBeNull()
  } finally { canvas.mockRestore(); bounds.mockRestore(); host.remove() }
})
