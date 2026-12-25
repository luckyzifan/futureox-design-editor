import { describe, expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { convertCssUnits, generateDevCode } from './dev-codegen'
import { blank, effect, node, paint, stroke, type DesignDocument, type DesignNode } from './model'

function p3Rect(): { doc: DesignDocument; rect: DesignNode } {
  const doc = blank('P3 fidelity')
  doc.schemaVersion = 42
  const rect = node('rectangle', 0, 0, 100, 40)
  rect.fills = [{ ...paint('color(display-p3 1 0.4 0)'), opacity: 0.5 }]
  rect.strokes = [{
    ...stroke('color(display-p3 1 0.4 0)', 2),
    paint: { ...paint('color(display-p3 1 0.4 0)'), opacity: 0.5 },
  }]
  rect.effects = [{
    ...effect('shadow'),
    color: 'color(display-p3 1 0.4 0)',
    opacity: 0.5,
  }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect }
}

describe('#5910 Tailwind/Dev Mode visual fidelity', () => {
  test('Tailwind/React-Tailwind preserve Display-P3 fills, borders, gradients and shadows', () => {
    const { doc, rect } = p3Rect()
    for (const platform of ['tailwind', 'react-tailwind'] as const) {
      const out = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [rect.id], platform, unit: 'px' })
      expect(out).toContain('bg-[color(display-p3_1_0.4_0_/_0.5)]')
      expect(out).toContain('border-[color(display-p3_1_0.4_0_/_0.5)]')
      expect(out).toContain('shadow-[')
      expect(out).toContain('color(display-p3_1_0.4_0_/_0.5)')
      expect(out).not.toContain('rgb(255,102,0')
    }

    const gradientDoc = blank('P3 gradient')
    const gradientNode = node('rectangle', 0, 0, 100, 40)
    const gradient = paint('color(display-p3 1 0 0)', 'linear')
    gradient.stops = [
      { offset: 0, color: 'color(display-p3 1 0 0 / 0.5)' },
      { offset: 1, color: 'color(display-p3 0 0 1)' },
    ]
    gradientNode.fills = [gradient]
    gradientDoc.nodes[gradientNode.id] = gradientNode
    gradientDoc.pages[0].children = [gradientNode.id]
    const out = generateDevCode(gradientDoc, { pageId: gradientDoc.pages[0].id, nodeIds: [gradientNode.id], platform: 'tailwind', unit: 'px' })
    expect(out).toContain('color(display-p3_1_0_0_/_0.5)')
    expect(out).toContain('color(display-p3_0_0_1)')
    expect(out).not.toContain('rgb(255,0,0)')
  })

  test('Tailwind gradients keep oklab/oklch interpolation and paint transforms', () => {
    const doc = blank('Gradient fidelity')
    doc.schemaVersion = 42
    const linear = node('rectangle', 0, 0, 200, 80)
    const linearPaint = paint('#ff0000', 'linear')
    linearPaint.angle = 0
    linearPaint.transform = [0, 1, -1, 0, 1, 0]
    linearPaint.colorInterpolation = 'oklab'
    linearPaint.stops = [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#0000ff' },
    ]
    linear.fills = [linearPaint]

    const radial = node('rectangle', 0, 100, 100, 40)
    const radialPaint = paint('#ff0000', 'radial')
    radialPaint.transform = [1, 0, 0, 1, -0.25, 0.1]
    radialPaint.colorInterpolation = 'oklab'
    radialPaint.stops = [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#0000ff' },
    ]
    radial.fills = [radialPaint]

    const angular = node('rectangle', 0, 200, 100, 40)
    const angularPaint = paint('#ff0000', 'angular')
    angularPaint.angle = 0
    angularPaint.colorInterpolation = 'oklch'
    angularPaint.stops = [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#0000ff' },
    ]
    angular.fills = [angularPaint]

    const skewed = node('rectangle', 0, 300, 100, 40)
    const skewedPaint = paint('#ff0000', 'radial')
    skewedPaint.transform = [1, 0.3, 0.2, 1, 0, 0]
    skewedPaint.stops = [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#0000ff' },
    ]
    skewed.fills = [skewedPaint]

    doc.nodes = { [linear.id]: linear, [radial.id]: radial, [angular.id]: angular, [skewed.id]: skewed }
    doc.pages[0].children = [linear.id, radial.id, angular.id]

    const out = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [linear.id], platform: 'tailwind', unit: 'px' })
    expect(out).toContain('bg-[linear-gradient(180deg_in_oklab,#ff0000_0%,#0000ff_100%)]')
    const radialOut = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [radial.id], platform: 'tailwind', unit: 'px' })
    expect(radialOut).toContain('bg-[radial-gradient(ellipse_50%_50%_at_25%_60%_in_oklab,#ff0000_0%,#0000ff_100%)]')
    const angularOut = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [angular.id], platform: 'tailwind', unit: 'px' })
    expect(angularOut).toContain('bg-[conic-gradient(from_90deg_in_oklch,#ff0000_0%,#0000ff_100%)]')
    const skewedOut = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [skewed.id], platform: 'tailwind', unit: 'px' })
    expect(skewedOut).not.toContain('radial-gradient')
  })

  test('1e7 pill radii are clamped by min(width, height) / 2 in px and rem Tailwind output', () => {
    const doc = blank('Radius clamp')
    const capsule = node('rectangle', 0, 0, 100, 40)
    capsule.radii = [1e7, 1e7, 1e7, 1e7]
    const mixed = node('rectangle', 120, 0, 100, 40)
    mixed.radii = [1e7, 0, 0, 1e7]
    doc.nodes = { [capsule.id]: capsule, [mixed.id]: mixed }
    doc.pages[0].children = [capsule.id, mixed.id]

    const px = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [capsule.id, mixed.id], platform: 'tailwind', unit: 'px' })
    expect(px).toContain('rounded-full')
    expect(px).toContain('rounded-tl-[20px]')
    expect(px).toContain('rounded-bl-[20px]')
    expect(px).not.toContain('10000000')
    expect(px).not.toContain('rounded-tl-[10000000px]')

    const rem = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [capsule.id, mixed.id], platform: 'tailwind', unit: 'rem' })
    expect(rem).toContain('rounded-full')
    expect(rem).toContain('rounded-tl-[1.25rem]')
    expect(rem).toContain('rounded-bl-[1.25rem]')
    expect(rem).not.toContain('10000000')
    expect(rem).not.toContain('625000rem')
  })

  test('SCSS unit conversion skips SCSS identifiers, quoted strings and url() tokens', () => {
    expect(convertCssUnits('width:16px;height:32px;', 'rem', 1, 16)).toBe('width:1rem;height:2rem;')
    const scss = convertCssUnits(
      '$spacing-16px: 16;$size-16px: 16px;$One: 1;.a{width:$size-16px;opacity:$One;margin:#{$spacing-16px}px;content:"16px";background:url(icon-24px.png);--gap-16px:16px;gap:var(--gap-16px, 16px)}',
      'rem',
      1,
      16,
    )
    expect(scss).toBe(
      '$spacing-16px: 16;$size-16px: 1rem;$One: 1;.a{width:$size-16px;opacity:$One;margin:#{$spacing-16px * 0.0625}rem;content:"16px";background:url(icon-24px.png);--gap-16px:1rem;gap:var(--gap-16px, 1rem)}',
    )

    const doc = blank('SCSS unit conversion')
    doc.schemaVersion = 42
    const system = emptySystem()
    system.collections.tokens = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    system.variables.spacing = {
      name: 'spacing-16px',
      collection: 'tokens',
      kind: 'number',
      values: { Light: 16 },
    }
    doc.designSystem = system

    const bound = node('rectangle', 0, 0, 16, 16)
    bound.bindings = { width: 'spacing' }
    const literal = node('rectangle', 40, 0, 16, 32)
    doc.nodes = { [bound.id]: bound, [literal.id]: literal }
    doc.pages[0].children = [bound.id, literal.id]

    const generated = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [bound.id, literal.id], platform: 'scss', unit: 'rem' })
    expect(generated).toContain('$spacing-16px')
    expect(generated).not.toContain('$spacing-1rem')
    expect(generated).toContain('$spacing-16px: 16;')
    expect(generated).toContain('width:#{$spacing-16px * 0.0625}rem')
    expect(generated).toContain('width:1rem')
    expect(generated).toContain('height:2rem')
  })
})
