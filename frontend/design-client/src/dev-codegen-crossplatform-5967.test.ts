import { describe, expect, test } from 'vitest'
import { generateDevCode } from './dev-codegen'
import { blank, defaultLayout, defaultTextStyle, effect, node, paint, stroke, type DesignDocument, type DesignNode, type Stroke } from './model'

function makeHeroCardTree(): { doc: DesignDocument; card: DesignNode; title: DesignNode; pageId: string } {
  const doc = blank('Cross-platform Dev Mode #5967')
  doc.schemaVersion = 43
  doc.fonts = {
    inter: { family: 'Inter', data: '' },
  }
  const pageId = doc.pages[0].id

  const card = node('frame', 0, 0, 360, 280)
  card.name = 'HeroCard'
  card.fills = [
    { ...paint('#112233', 'solid'), opacity: 0.85 },
    {
      ...paint('#ff0088', 'radial'),
      opacity: 0.7,
      stops: [
        { offset: 0, color: '#ff0088' },
        { offset: 1, color: '#0088ff' },
      ],
    },
  ]
  const border: Stroke = {
    ...stroke('#ffffff', 2),
    dash: '6, 3',
    sideWeights: [1, 2, 3, 4],
  }
  card.strokes = [border]
  card.effects = [
    { ...effect('shadow'), color: '#000000', opacity: 0.25, radius: 12, x: 0, y: 4, spread: 0 },
    { ...effect('inner-shadow'), color: '#ffffff', opacity: 0.15, radius: 4, x: 0, y: 1, spread: 0 },
  ]
  card.blend = 'multiply'
  card.layout = {
    ...defaultLayout(),
    mode: 'vertical',
    justify: 'space-between',
    align: 'center',
    gap: 12,
    padding: [16, 20, 16, 20],
  }

  const title = node('text', 0, 0, 260, 64)
  title.name = 'Title'
  title.text = 'Hello World Bold'
  title.fontSize = 22
  title.fills = [paint('#ffffff', 'solid')]
  title.textStyle = {
    ...defaultTextStyle(),
    fontId: 'inter',
    weight: 700,
    italic: true,
    lineHeightPixels: 26,
    letterSpacing: 1.5,
    align: 'center',
    textCase: 'upper',
    truncation: 'ending',
    maxLines: 2,
  }
  ;(title.textStyle as typeof title.textStyle & { underline?: boolean }).underline = true
  title.textRuns = [
    { start: 0, end: 5, weight: 400, color: '#ff5500' },
    { start: 6, end: 11, weight: 800, italic: false, strikethrough: true },
  ]

  const footer = node('frame', 0, 0, 160, 32)
  footer.name = 'Footer'
  footer.fills = [paint('#334455', 'solid')]

  card.children = [title.id, footer.id]
  doc.nodes = {
    [card.id]: card,
    [title.id]: title,
    [footer.id]: footer,
  }
  doc.pages[0].children = [card.id]
  return { doc, card, title, pageId }
}

describe('#5967 cross-platform Dev Mode codegen parity', () => {
  test('Tailwind and React-Tailwind emit per-run spans for textRuns without dropping escaping', () => {
    const { doc, card, pageId } = makeHeroCardTree()
    for (const platform of ['tailwind', 'react-tailwind'] as const) {
      const out = generateDevCode(doc, { pageId, nodeIds: [card.id], platform, unit: 'px' })
      expect(out).toContain('<span className="text-[#ff5500] font-normal">Hello</span>')
      expect(out).toContain('<span> </span>')
      expect(out).toContain('<span className="font-extrabold not-italic line-through">World</span>')
      expect(out).toContain('<span> Bold</span>')
      // Layered fills stay present and ordered top-to-bottom like CSS background-image.
      expect(out).toContain('bg-[image:radial-gradient(')
      expect(out).toContain('linear-gradient(rgba(17,34,51,0.85),rgba(17,34,51,0.85))')
    }

    const title = doc.nodes[card.children[0]]
    title.text = 'Hello <World> Bold'
    const escaped = generateDevCode(doc, { pageId, nodeIds: [title.id], platform: 'tailwind', unit: 'px' })
    expect(escaped).toContain('&lt;Worl')
    expect(escaped).toContain('d&gt; Bold')
    expect(escaped).not.toContain('<World>')
  })

  test('SwiftUI stacks multiple fills bottom-to-top, emits textRuns, lineSpacing, textCase, dash/side strokes and Spacer', () => {
    const { doc, card, pageId } = makeHeroCardTree()
    const swift = generateDevCode(doc, { pageId, nodeIds: [card.id], platform: 'swiftui', unit: 'pt', unitScale: 1 })

    // Multi-fill stacking bottom -> top.
    const bottom = swift.indexOf('Color(red: 0.067, green: 0.133, blue: 0.2, opacity: 0.85)')
    const top = swift.indexOf('RadialGradient(stops:')
    expect(bottom).toBeGreaterThanOrEqual(0)
    expect(top).toBeGreaterThan(bottom)
    expect(swift).toContain('.background {\n    ZStack {')
    expect(swift).toContain('Rectangle().fill(Color(red: 0.067, green: 0.133, blue: 0.2, opacity: 0.85))')

    // Rich text runs concatenate Text values and keep per-run styling.
    expect(swift).toContain('Text("Hello")')
    expect(swift).toContain('+ Text("World")')
    expect(swift).toContain('Text(" Bold")')
    expect(swift).toContain('.font(.custom("Inter", size: 22).weight(.regular))')
    expect(swift).toContain('.foregroundStyle(Color(red: 1, green: 0.333, blue: 0))')
    expect(swift).toContain('.font(.custom("Inter", size: 22).weight(.heavy))')
    expect(swift).toContain('.strikethrough()')
    expect(swift).toMatch(/\)\n\s+\.lineSpacing\(4\)/)
    expect(swift).toMatch(/\)\n\s+\.textCase\(\.uppercase\)/)
    expect(swift).toContain('.lineLimit(2)')
    expect(swift).toContain('.multilineTextAlignment(.center)')
    expect(swift).toContain('.tracking(1.5)')

    // Stroke style dash + side-specific strokes.
    expect(swift).toContain('Side-specific stroke (top, right, bottom, left): 1, 2, 3, 4')
    expect(swift).toContain('StrokeStyle(lineWidth: 1, dash: [6, 3])')
    expect(swift).toContain('StrokeStyle(lineWidth: 4, dash: [6, 3])')
    expect(swift).toContain('path.move(to: CGPoint(x: 0, y: 0))')
    expect(swift).toContain('path.addLine(to: CGPoint(x: 360, y: 0))')

    // Shadows, blend, and vertical space-between Spacer between children.
    expect(swift).toContain('.shadow(color: Color(red: 0, green: 0, blue: 0, opacity: 0.25), radius: 12, x: 0, y: 4)')
    expect(swift).toContain('// Inner shadow:')
    expect(swift).toContain('.blendMode(.multiply)')
    expect(swift).toContain('VStack(alignment: .center, spacing: 12)')
    const spacer = swift.indexOf('Spacer()')
    expect(spacer).toBeGreaterThan(swift.indexOf('Text("Hello")'))
    expect(spacer).toBeLessThan(swift.indexOf('Color(red: 0.2, green: 0.267, blue: 0.333)'))
  })

  test('SwiftUI uniform dashed strokes use StrokeStyle and fills use node tokens', () => {
    const doc = blank('Swift uniform stroke')
    doc.schemaVersion = 43
    const box = node('rectangle', 0, 0, 120, 80)
    box.fills = [paint('#ffffff', 'solid')]
    box.strokes = [{ ...stroke('#000000', 2), dash: '4 2', align: 'inside' }]
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    const swift = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [box.id], platform: 'swiftui', unit: 'pt' })
    expect(swift).toContain('.overlay(Rectangle().stroke(Color(red: 0, green: 0, blue: 0), style: StrokeStyle(lineWidth: 2, dash: [4, 2])))')
  })

  test('Compose stacks fill layers, builds AnnotatedString runs, Ellipsis, PathEffect, blend, inner-shadow note and nested indentation', () => {
    const { doc, card, pageId } = makeHeroCardTree()
    const compose = generateDevCode(doc, { pageId, nodeIds: [card.id], platform: 'compose', unit: 'dp', unitScale: 1 })

    // Ordered bottom -> top fill layers.
    const solid = compose.indexOf('.background(Color(0xD9112233))')
    const radial = compose.indexOf('.background(Brush.radialGradient(colorStops = arrayOf(0f to Color(0xB3FF0088), 1f to Color(0xB30088FF))))')
    expect(solid).toBeGreaterThanOrEqual(0)
    expect(radial).toBeGreaterThan(solid)

    // Rich text runs -> AnnotatedString + SpanStyle.
    expect(compose).toContain('text = buildAnnotatedString {')
    expect(compose).toContain('withStyle(SpanStyle(color = Color(0xFFFF5500), fontWeight = FontWeight(400))) {')
    expect(compose).toContain('append("Hello".uppercase())')
    expect(compose).toContain('withStyle(SpanStyle(fontWeight = FontWeight(800), fontStyle = FontStyle.Normal, textDecoration = TextDecoration.combine(listOf(TextDecoration.Underline, TextDecoration.LineThrough)))) {')
    expect(compose).toContain('append("World".uppercase())')
    expect(compose).toContain('fontSize = 22.sp')
    expect(compose).toContain('fontWeight = FontWeight(700)')
    expect(compose).toContain('fontStyle = FontStyle.Italic')
    expect(compose).toContain('textDecoration = TextDecoration.Underline')
    expect(compose).toContain('letterSpacing = 1.5.sp')
    expect(compose).toContain('lineHeight = 26.sp')
    expect(compose).toContain('textAlign = TextAlign.Center')
    expect(compose).toContain('overflow = TextOverflow.Ellipsis')
    expect(compose).toContain('maxLines = 2')

    // Dash + per-side stroke, blend, inner shadow note.
    expect(compose).toContain('Side-specific border (top, right, bottom, left): 1.dp, 2.dp, 3.dp, 4.dp')
    expect(compose).toContain('PathEffect.dashPathEffect(floatArrayOf(6.dp.toPx(), 3.dp.toPx()))')
    expect(compose).toContain('drawLine(')
    expect(compose).toContain('BlendMode.Multiply')
    expect(compose).toContain('// Inner shadow:')
    expect(compose).toContain('verticalArrangement = Arrangement.SpaceBetween')
    expect(compose).toContain('horizontalAlignment = Alignment.CenterHorizontally')

    // Nested Text lines stay aligned under the Column child indent instead of falling to column 0.
    const lines = compose.split('\n')
    const columnLine = lines.findIndex(line => line.startsWith('Column('))
    const textLine = lines.findIndex((line, index) => index > columnLine && line.startsWith('  Text('))
    expect(columnLine).toBeGreaterThanOrEqual(0)
    expect(textLine).toBeGreaterThan(columnLine)
    expect(lines[textLine + 1].startsWith('    text = buildAnnotatedString {')).toBe(true)
    expect(lines[textLine + 2].startsWith('      withStyle(SpanStyle(')).toBe(true)
    expect(lines[textLine + 3].startsWith('        append(')).toBe(true)
    // Every non-empty line until the Text closing paren is indented at least two columns.
    let index = textLine + 1
    while (index < lines.length && lines[index] !== '  )') {
      expect(lines[index].length === 0 || lines[index].startsWith('  ')).toBe(true)
      index += 1
    }
    expect(index).toBeLessThan(lines.length)
  })

  test('Compose uniform dashed stroke uses drawOutline + PathEffect and textCase lower/upper annotations stay explicit', () => {
    const doc = blank('Compose dashed')
    doc.schemaVersion = 43
    const box = node('rectangle', 0, 0, 120, 80)
    box.fills = [paint('#ffffff', 'solid')]
    box.strokes = [{ ...stroke('#000000', 2), dash: '4, 2' }]
    const label = node('text', 0, 0, 120, 24)
    label.text = 'Mix Case'
    label.fontSize = 16
    label.fills = [paint('#000000', 'solid')]
    label.textStyle = { ...defaultTextStyle(), textCase: 'lower' }
    doc.nodes = { [box.id]: box, [label.id]: label }
    doc.pages[0].children = [box.id, label.id]
    const compose = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [box.id, label.id], platform: 'compose', unit: 'dp' })
    expect(compose).toContain('PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 2.dp.toPx()))')
    expect(compose).toContain('.drawBehind {')
    expect(compose).toContain('Stroke(width = 2.dp.toPx(), pathEffect = PathEffect.dashPathEffect')
    expect(compose).toContain('text = "Mix Case".lowercase()')
  })

  test('CSS and SCSS keep run classes, layered fills and shadow/stroke parity for the same fixture', () => {
    const { doc, card, title, pageId } = makeHeroCardTree()
    // CSS export resolves embedded font binaries for layout; this codegen
    // parity fixture stays font-binary-free and uses the default family.
    delete doc.fonts
    if (title.textStyle) title.textStyle = { ...title.textStyle, fontId: 'default' }
    const css = generateDevCode(doc, { pageId, nodeIds: [card.id], platform: 'css', unit: 'px' })
    const scss = generateDevCode(doc, { pageId, nodeIds: [card.id], platform: 'scss', unit: 'px' })

    for (const out of [css, scss]) {
      expect(out).toMatch(/-run-0\{[^}]*color:#ff5500[^}]*font-weight:400/)
      expect(out).toMatch(/-run-2\{[^}]*font-style:normal[^}]*font-weight:800/)
      expect(out).toContain('background-image:')
      expect(out).toContain('radial-gradient(')
      expect(out).toContain('linear-gradient(')
      expect(out).toContain('mix-blend-mode:multiply')
      expect(out).toContain('text-transform:uppercase')
      expect(out).toContain('line-height:26px')
    }
  })
})
