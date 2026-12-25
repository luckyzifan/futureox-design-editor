import { describe, expect, test } from 'vitest'
import { generateDevCode } from './dev-codegen'
import { emptySystem } from './design-system'
import { blank, defaultTextStyle, node, paint, stroke, type DesignNode } from './model'
import { twTextDecoration } from './tailwind-code-utils'

function tailwindBindingFixture() {
  const doc = blank('Web token bindings')
  doc.schemaVersion = 6
  const system = emptySystem()
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.variables.brand = {
    name: 'Brand', kind: 'color', collection: 'theme',
    codeSyntax: { WEB: 'var(--brand, #fff)' },
    values: { Light: '#123456', Dark: '#654321' },
  }
  system.variables.unsafe = {
    name: 'Unsafe', kind: 'color', collection: 'theme',
    codeSyntax: { WEB: 'var(--brand);background:url(https://example.invalid)<script>' },
    values: { Light: '#123456' },
  }
  system.variables.quoted = {
    name: 'Quoted', kind: 'color', collection: 'theme',
    codeSyntax: { WEB: 'var(--font, "Inter")' },
    values: { Light: '#123456' },
  }
  system.variables.frameWidth = {
    name: 'Frame width', kind: 'number', collection: 'theme',
    codeSyntax: { WEB: 'var(--width, 10px)' },
    values: { Light: 80, Dark: 80 },
  }
  doc.designSystem = system

  const bound = node('rectangle', 0, 0, 80, 40)
  bound.fills = [{ ...paint('#123456'), opacity: 0.5 }]
  bound.bindings = { 'fills.0.color': 'brand' }
  bound.strokes = [{ ...stroke('#123456', 2), paint: { ...paint('#123456'), opacity: 0.5 } }]
  bound.bindings['strokes.0.paint.color'] = 'brand'

  const hiddenFill = node('rectangle', 100, 0, 80, 40)
  hiddenFill.fills = [{ ...paint('#123456'), visible: false }]
  hiddenFill.bindings = { 'fills.0.color': 'brand' }

  const hiddenStroke = node('rectangle', 200, 0, 80, 40)
  hiddenStroke.fills = [paint('#123456')]
  hiddenStroke.strokes = [{ ...stroke('#123456', 2), visible: false }]
  hiddenStroke.bindings = { 'strokes.0.paint.color': 'brand' }

  const unsafe = node('rectangle', 0, 60, 80, 40)
  unsafe.fills = [paint('#123456')]
  unsafe.bindings = { 'fills.0.color': 'unsafe' }

  const quoted = node('rectangle', 100, 60, 80, 40)
  quoted.fills = [paint('#123456')]
  quoted.bindings = { 'fills.0.color': 'quoted' }

  const sized = node('rectangle', 200, 60, 80, 40)
  sized.fills = [paint('#123456')]
  sized.bindings = { width: 'frameWidth' }

  const partial = node('text', 0, 120, 180, 24)
  partial.text = 'hello world'
  partial.fills = [paint('#000000')]
  partial.textStyle = { ...defaultTextStyle() }
  partial.textRuns = [
    { start: 0, end: 5, underline: true },
    { start: 6, end: 11, strikethrough: true },
  ]

  const full = node('text', 0, 150, 180, 24)
  full.text = 'all decorated'
  full.fills = [paint('#000000')]
  full.textStyle = { ...defaultTextStyle() }
  full.textRuns = [{ start: 0, end: full.text.length, underline: true, strikethrough: true }]

  doc.nodes = {
    [bound.id]: bound,
    [hiddenFill.id]: hiddenFill,
    [hiddenStroke.id]: hiddenStroke,
    [unsafe.id]: unsafe,
    [quoted.id]: quoted,
    [sized.id]: sized,
    [partial.id]: partial,
    [full.id]: full,
  }
  doc.pages[0].children = Object.keys(doc.nodes)
  return { doc, pageId: doc.pages[0].id, bound, hiddenFill, hiddenStroke, unsafe, quoted, sized, partial, full }
}

function devNode(doc: ReturnType<typeof tailwindBindingFixture>['doc'], pageId: string, id: string, platform: 'tailwind' | 'react-tailwind' | 'swiftui' | 'compose') {
  return generateDevCode(doc, {
    pageId,
    nodeIds: [id],
    platform,
    unit: platform === 'swiftui' ? 'pt' : platform === 'compose' ? 'dp' : 'px',
  })
}

function openingElement(output: string): string {
  const match = /<(?:div|p)\b[^>]*>/.exec(output)
  return match?.[0] ?? ''
}

describe('#5909 local rich-text decoration and WEB code syntax safety', () => {
  test('Tailwind and React-Tailwind respect bound paint visibility/opacity and sanitize WEB syntax', () => {
    const { doc, pageId, bound, hiddenFill, hiddenStroke, unsafe, quoted, sized } = tailwindBindingFixture()
    for (const platform of ['tailwind', 'react-tailwind'] as const) {
      const boundOutput = devNode(doc, pageId, bound.id, platform)
      expect(boundOutput).toContain('bg-[color:var(--brand,_#fff)]/50')
      expect(boundOutput).toContain('border-[color:var(--brand,_#fff)]/50')

      expect(openingElement(devNode(doc, pageId, hiddenFill.id, platform))).not.toContain('var(--brand')
      expect(openingElement(devNode(doc, pageId, hiddenStroke.id, platform))).not.toContain('border-[color:var(--brand')

      const unsafeTag = openingElement(devNode(doc, pageId, unsafe.id, platform))
      expect(unsafeTag).not.toContain('url(')
      expect(unsafeTag).not.toContain('<script')
      expect(unsafeTag).not.toContain('background:')
      expect(unsafeTag).toContain('bg-[#123456]')

      const quotedTag = openingElement(devNode(doc, pageId, quoted.id, platform))
      expect(quotedTag).not.toContain('"Inter"')
      expect(quotedTag).not.toContain('var(--font')
      expect(quotedTag).toContain('bg-[#123456]')

      expect(openingElement(devNode(doc, pageId, sized.id, platform))).toContain('w-[length:var(--width,_10px)]')
    }
  })

  test('dev codegen emits per-node decorations only for styled nodes or 100% text-run coverage', () => {
    const { doc, pageId, partial, full } = tailwindBindingFixture()
    expect(twTextDecoration(partial)).toEqual({ underline: false, lineThrough: false })
    expect(twTextDecoration(full)).toEqual({ underline: true, lineThrough: true })

    for (const platform of ['tailwind', 'react-tailwind'] as const) {
      const partialTag = openingElement(devNode(doc, pageId, partial.id, platform))
      expect(partialTag).not.toMatch(/\bunderline\b|\bline-through\b/)
      expect(partialTag).not.toContain('text-decoration-line')
      const fullTag = openingElement(devNode(doc, pageId, full.id, platform))
      expect(fullTag).toMatch(/underline_line-through|\[text-decoration-line:/)
    }

    const composePartial = devNode(doc, pageId, partial.id, 'compose')
    expect(composePartial).toContain('withStyle(SpanStyle(textDecoration = TextDecoration.Underline))')
    expect(composePartial).toContain('withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough))')
    expect(composePartial).not.toContain('\n  textDecoration = ')
    const composeFull = devNode(doc, pageId, full.id, 'compose')
    expect(composeFull).toContain('\n  textDecoration = TextDecoration.combine(listOf(TextDecoration.Underline, TextDecoration.LineThrough))')

    const swiftPartial = devNode(doc, pageId, partial.id, 'swiftui')
    expect(swiftPartial.match(/\.underline\(\)/g)).toHaveLength(1)
    expect(swiftPartial.match(/\.strikethrough\(\)/g)).toHaveLength(1)
    const swiftFull = devNode(doc, pageId, full.id, 'swiftui')
    expect(swiftFull).toContain('.underline()')
    expect(swiftFull).toContain('.strikethrough()')
  })

  test('textStyle decorations still apply to the whole node while partial run flags stay local', () => {
    const doc = blank('Styled rich text')
    doc.schemaVersion = 6
    const styled = node('text', 0, 0, 180, 24)
    styled.text = 'hello world'
    styled.fills = [paint('#000000')]
    styled.textStyle = { ...defaultTextStyle(), ...({ underline: true } as Partial<DesignNode['textStyle']>) }
    styled.textRuns = [{ start: 0, end: 5, strikethrough: true }]
    doc.nodes[styled.id] = styled
    doc.pages[0].children = [styled.id]
    expect(twTextDecoration(styled)).toEqual({ underline: true, lineThrough: false })
    const tailwind = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [styled.id], platform: 'tailwind', unit: 'px' })
    const tag = openingElement(tailwind)
    expect(tag).toContain('underline')
    expect(tag).not.toContain('line-through')
  })
})
