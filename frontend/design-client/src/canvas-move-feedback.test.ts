import { expect, test } from 'vitest'
import { moveCanvasFeedback, moveFrameTitleFeedback, restoreCanvasFeedbackTransforms, concealCanvasFeedback, restoreCanvasFeedbackVisibility } from './canvas-move-feedback'

test('cached board movement translates its title and selection together without touching other titles', () => {
  const element = (owner: string | null, transform = '') => ({ style: { transform },
    getAttribute: () => owner }) as unknown as SVGElement
  const selection = element(null), title = element('moving'), other = element('stationary')
  const host = { querySelectorAll: () => [selection, title, other] } as unknown as ParentNode
  const originals = new Map<SVGElement, string>()
  moveCanvasFeedback(host, ['moving'], { x: 25.25, y: -17 }, originals)
  expect(title.style.transform).toBe(selection.style.transform)
  expect(title.style.transform).toBe('translate(25.25px,-17px)')
  expect(other.style.transform).toBe('')
  moveCanvasFeedback(host, ['moving'], { x: 40, y: 30 }, originals)
  for (const [node, original] of originals) node.style.transform = original
  expect(title.style.transform).toBe('')
  expect(selection.style.transform).toBe('')
})

test('a sampled rotation projects held corners from the gesture start and labels from the live pose', () => {
  const element = (id: string) => ({ style: { transform: '' },
    getAttribute: (attribute: string) => attribute === 'data-testid' ? id : null }) as unknown as SVGElement
  const outline = element('canvas-selection-outline'), handle = element('resize-0'), label = element('canvas-selection-name')
  const host = { querySelector: () => outline, querySelectorAll: () => [outline, handle, label] } as unknown as ParentNode
  moveCanvasFeedback(host, ['selected'], { x: 0, y: 0, matrix: [1, 0, 0, 1, 4, 2],
    rotationFromStart: [0, 1, -1, 0, 30, 20] }, new Map())
  expect(outline.style.transform).toBe('matrix(0,1,-1,0,30,20)')
  expect(handle.style.transform).toBe(outline.style.transform)
  expect(label.style.transform).toBe('matrix(1,0,0,1,4,2)')
})

test('fallback concealment preserves original visibility and ignores unrelated titles', () => {
  const element = (owner: string | null, visibility = '') => ({ style: { visibility },
    getAttribute: () => owner }) as unknown as SVGElement
  const selection = element(null, 'collapse'), title = element('moving'), other = element('stationary', 'visible')
  const host = { querySelectorAll: () => [selection, title, other] } as unknown as ParentNode
  const originals = new Map<SVGElement, string>()
  concealCanvasFeedback(host, ['moving'], originals)
  expect(selection.style.visibility).toBe('hidden')
  expect(title.style.visibility).toBe('hidden')
  expect(other.style.visibility).toBe('visible')
  restoreCanvasFeedbackVisibility(originals)
  expect(selection.style.visibility).toBe('collapse')
  expect(title.style.visibility).toBe('')
  expect(other.style.visibility).toBe('visible')
  expect(originals.size).toBe(0)
})

test('#5406 a pre-projected screenMatrix is not conjugated a second time at high zoom', async () => {
  const { screenWarp } = await import('./gesture-follow')
  const { around, rotate } = await import('./geometry')
  const view = { x: -1600, y: -1650, zoom: 20 }
  const screenMatrix = screenWarp(view, around({ x: 105, y: 105 }, rotate(90)))!
  expect(screenMatrix.map(value => Math.round(value))).toEqual([0, 1, -1, 0, 950, -50])
  const attrs = new Map<string, string>([
    ['data-screen-zoom', '20'], ['data-screen-vx', '-1600'], ['data-screen-vy', '-1650'],
  ])
  const screenGroup = { getAttribute: (name: string) => attrs.get(name) ?? null }
  const element = (id: string) => ({
    style: { transform: '' },
    getAttribute: (name: string) => name === 'data-testid' ? id : null,
    closest: (selector: string) => selector === '.selection-screen-chrome' ? screenGroup : null,
  }) as unknown as SVGElement
  const outline = element('canvas-selection-outline')
  const size = element('canvas-selection-size')
  const host = { querySelector: () => null, querySelectorAll: () => [outline, size] } as unknown as ParentNode
  moveCanvasFeedback(host, ['n1'], {
    x: 0, y: 0, matrix: around({ x: 105, y: 105 }, rotate(90)), screenMatrix,
  }, new Map())
  expect(outline.style.transform).toBe(`matrix(${screenMatrix.join(',')})`)
  const m = outline.style.transform.match(/matrix\(([^)]+)\)/)![1].split(',').map(Number)
  // The screen-space origin maps to the same screen point as screenWarp.
  const [a, b, c, d, e, f] = screenMatrix
  expect(a * 500 + c * 450 + e).toBeCloseTo(500, 6)
  expect(b * 500 + d * 450 + f).toBeCloseTo(450, 6)
  expect(m).toEqual(screenMatrix)
})

test('#7138 frame/section feedback translates both moving section and nested child section outlines without touching siblings', () => {
  const titleEl = (owner: string, ancestors?: string) => ({
    style: { transform: '', visibility: '' },
    getAttribute: (name: string) =>
      name === 'data-frame-title-owner' ? owner : name === 'data-frame-title-ancestors' ? (ancestors ?? null) : null,
  }) as unknown as SVGElement
  const outer = titleEl('outer-section')
  const inner = titleEl('inner-section', 'outer-section')
  const sibling = titleEl('other-section')
  const host = { querySelectorAll: () => [outer, inner, sibling] } as unknown as ParentNode
  const originals = new Map<SVGElement, string>()

  moveFrameTitleFeedback(host, ['outer-section'], { x: 120, y: 12 }, originals)
  expect(outer.style.transform).toBe('translate(120px,12px)')
  expect(inner.style.transform).toBe('translate(120px,12px)')
  expect(sibling.style.transform).toBe('')

  restoreCanvasFeedbackTransforms(originals)
  expect(outer.style.transform).toBe('')
  expect(inner.style.transform).toBe('')
  expect(originals.size).toBe(0)

  // Preserving frame titles keeps section outlines visible while concealing selection chrome.
  const hidden = new Map<SVGElement, string>()
  const outlineEl = {
    style: { transform: '', visibility: '' },
    getAttribute: (name: string) => name === 'data-testid' ? 'canvas-selection-outline' : null,
  } as unknown as SVGElement
  const mixedHost = {
    querySelectorAll: (selector: string) => selector.includes('data-frame-title-owner') ? [outlineEl, outer, inner, sibling] : [outlineEl],
  } as unknown as ParentNode
  concealCanvasFeedback(mixedHost, ['outer-section'], hidden, { preserveFrameTitles: true })
  expect(outlineEl.style.visibility).toBe('hidden')
  expect(outer.style.visibility).toBe('')
  expect(inner.style.visibility).toBe('')
  restoreCanvasFeedbackVisibility(hidden)
  expect(outlineEl.style.visibility).toBe('')
})
