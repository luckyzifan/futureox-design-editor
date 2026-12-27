import { describe, expect, test } from 'vitest'
import { formatUnitValue, generateDevCode } from './dev-codegen'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, paint, stroke, type DesignDocument, type DesignNode } from './model'

function makeRichComponentTree(): { doc: DesignDocument; root: DesignNode; pageId: string } {
  const doc = blank('Deep Codegen')
  doc.schemaVersion = 42
  const pageId = doc.pages[0].id

  doc.designSystem = {
    collections: {
      tokens: { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' },
    },
    activeModes: { tokens: 'Light' },
    variables: {
      vBg: {
        name: 'Surface/Card',
        collection: 'tokens',
        kind: 'color',
        values: { Light: '#111827' },
        codeSyntax: {
          WEB: 'var(--surface-card)',
          iOS: 'Color.surfaceCard',
          ANDROID: 'AppColors.SurfaceCard',
        },
      },
      vAccent: {
        name: 'Brand/Accent',
        collection: 'tokens',
        kind: 'color',
        values: { Light: '#2563eb' },
        codeSyntax: {
          WEB: 'var(--brand-accent)',
          iOS: 'Color.brandAccent',
          ANDROID: 'AppColors.BrandAccent',
        },
      },
    },
    styles: {},
    libraries: {},
  }

  // Root vertical Flex card with glass + drop shadow + inner shadow + individual radii + stroke + bound token
  const card = node('frame', 0, 0, 360, 280)
  card.name = 'Pricing Card'
  card.clip = true
  card.opacity = 0.96
  card.blend = 'multiply'
  card.radii = [20, 20, 8, 8]
  card.fills = [paint('#111827', 'solid')]
  card.bindings = { 'fills.0.color': 'vBg' }
  card.strokes = [{ ...stroke(), width: 1.5, paint: paint('#334155', 'solid'), visible: true }]
  card.layout = {
    ...defaultLayout(),
    mode: 'vertical',
    gap: 16,
    padding: [24, 20, 24, 20],
    justify: 'space-between',
    align: 'stretch',
  }
  card.sizing = { ...defaultSizing(), minWidth: 280, maxWidth: 480 }
  card.effects = [
    {
      id: 'fx-shadow',
      kind: 'shadow',
      visible: true,
      radius: 16,
      x: 0,
      y: 8,
      spread: -2,
      color: '#000000',
      opacity: 0.25,
      amount: 0,
    },
    {
      id: 'fx-inner',
      kind: 'inner-shadow',
      visible: true,
      radius: 4,
      x: 0,
      y: 1,
      spread: 0,
      color: '#ffffff',
      opacity: 0.15,
      amount: 0,
    },
    {
      id: 'fx-glass',
      kind: 'glass',
      visible: true,
      radius: 20,
      x: 0,
      y: 0,
      spread: 0,
      color: '#ffffff',
      opacity: 1,
      amount: 0,
      glass: { depth: 0.8, refraction: 1.4, dispersion: 0.2, lightAngle: 45, lightIntensity: 0.6 },
    },
  ]

  // Nested horizontal wrapping Flex header row
  const header = node('frame', 0, 0, 320, 48)
  header.name = 'Header Row'
  header.layout = {
    ...defaultLayout(),
    mode: 'horizontal',
    gap: 12,
    lineGap: 8,
    padding: [0, 0, 0, 0],
    wrap: true,
    justify: 'space-between',
    align: 'center',
  }
  header.sizing = { ...defaultSizing(), width: 'fill', height: 'hug' }

  const title = node('text', 0, 0, 180, 28)
  title.name = 'Title'
  title.text = 'Pro Plan <2026>'
  title.fontSize = 22
  title.fills = [paint('#ffffff', 'solid')]
  title.textStyle = {
    ...defaultTextStyle(),
    weight: 700,
    italic: true,
    letterSpacing: 0.5,
    lineHeightPixels: 28,
    align: 'start',
    truncation: 'ending',
    maxLines: 2,
  }

  // Linear gradient badge inside header
  const badge = node('frame', 0, 0, 84, 28)
  badge.name = 'Badge'
  badge.radii = [999, 999, 999, 999]
  const gradPaint = paint('#2563eb', 'linear')
  gradPaint.angle = 135
  gradPaint.stops = [
    { offset: 0, color: '#2563eb' },
    { offset: 1, color: '#7c3aed' },
  ]
  badge.fills = [gradPaint]
  badge.effects = [
    {
      id: 'fx-blur',
      kind: 'blur',
      visible: true,
      radius: 2,
      x: 0,
      y: 0,
      spread: 0,
      color: '#000000',
      opacity: 1,
      amount: 0,
    },
  ]
  header.children = [title.id, badge.id]

  // Nested CSS Grid stats container with heterogeneous tracks + col-span / row-span + radial gradient
  const grid = node('frame', 0, 0, 320, 120)
  grid.name = 'Metrics Grid'
  grid.layout = {
    ...defaultLayout(),
    mode: 'grid',
    columns: 3,
    gridColumns: [
      { mode: 'fixed', value: 80 },
      { mode: 'flex', value: 1 },
      { mode: 'flex', value: 2 },
    ],
    gap: 10,
    lineGap: 14,
    padding: [8, 8, 8, 8],
  }
  grid.sizing = { ...defaultSizing(), width: 'fill', height: 'hug' }

  const featuredCell = node('frame', 0, 0, 160, 64)
  featuredCell.name = 'Featured Metric'
  featuredCell.sizing = { ...defaultSizing(), columnSpan: 2, rowSpan: 2 }
  const radialPaint = paint('#38bdf8', 'radial')
  radialPaint.stops = [
    { offset: 0, color: '#38bdf8' },
    { offset: 1, color: '#0ea5e9' },
  ]
  featuredCell.fills = [radialPaint]
  featuredCell.bindings = { 'strokes.0.paint.color': 'vAccent' }
  featuredCell.strokes = [{ ...stroke(), width: 1, paint: paint('#2563eb', 'solid'), visible: true }]

  const statValue = node('text', 0, 0, 100, 24)
  statValue.name = 'Stat'
  statValue.text = '$99/mo'
  statValue.fontSize = 18
  statValue.fills = [paint('#f8fafc', 'solid')]
  featuredCell.children = [statValue.id]

  const sideCell = node('rectangle', 0, 0, 80, 48)
  sideCell.name = 'Side Pill'
  sideCell.fills = [paint('#1e293b', 'solid')]
  sideCell.radii = [12, 12, 12, 12]

  grid.children = [featuredCell.id, sideCell.id]
  card.children = [header.id, grid.id]

  doc.nodes = {
    [card.id]: card,
    [header.id]: header,
    [title.id]: title,
    [badge.id]: badge,
    [grid.id]: grid,
    [featuredCell.id]: featuredCell,
    [statValue.id]: statValue,
    [sideCell.id]: sideCell,
  }
  doc.pages[0].children = [card.id]
  return { doc, root: card, pageId }
}

describe('deep multi-platform recursive Dev Mode codegen', () => {
  test('generates recursive React JSX + Tailwind with Flex, CSS Grid, gradients, shadows, glass, radii, sizing, text, and variable token comments', () => {
    const { doc, root, pageId } = makeRichComponentTree()
    const jsx = generateDevCode(doc, {
      pageId,
      nodeIds: [root.id],
      platform: 'react-tailwind',
      unit: 'px',
    })

    // Component wrapper + props
    expect(jsx).toContain('export interface PricingCardProps')
    expect(jsx).toContain('export function PricingCard({ className = \'\' }: PricingCardProps)')

    // Flex + wrap + alignment + min/max sizing
    expect(jsx).toContain('flex flex-col')
    expect(jsx).toContain('flex-wrap')
    expect(jsx).toContain('justify-between')
    expect(jsx).toContain('items-center')
    expect(jsx).toContain('min-w-70')
    expect(jsx).toContain('max-w-120')

    // CSS Grid tracks + spans
    expect(jsx).toContain('grid')
    expect(jsx).toContain('grid-cols-[80px_1fr_2fr]')
    expect(jsx).toContain('col-span-2')
    expect(jsx).toContain('row-span-2')

    // Gradients (linear angle is converted to CSS clockwise-from-up; radial)
    expect(jsx).toContain('bg-[linear-gradient(225deg,#2563eb_0%,#7c3aed_100%)]')
    expect(jsx).toContain('bg-[radial-gradient(circle,#38bdf8_0%,#0ea5e9_100%)]')

    // Individual radii, drop + inner shadow, blur, glass backdrop-blur + comment, blend, opacity
    expect(jsx).toContain('rounded-tl-[20px] rounded-tr-[20px] rounded-br-lg rounded-bl-lg')
    expect(jsx).toContain('shadow-[0px_8px_16px_-2px_rgba(0,0,0,0.25),inset_0px_1px_4px_0px_rgba(255,255,255,0.15)]')
    expect(jsx).toContain('backdrop-blur-[20px]')
    expect(jsx).toContain('Glass material:')
    expect(jsx).toContain('blur-[2px]')
    expect(jsx).toContain('mix-blend-multiply')
    expect(jsx).toContain('opacity-[0.96]')

    // Text styling + escaped JSX
    expect(jsx).toContain('Pro Plan &lt;2026&gt;')
    expect(jsx).toContain('font-bold')
    expect(jsx).toContain('italic')
    expect(jsx).toContain('line-clamp-2')

    // Bound variable tokens & comments
    expect(jsx).toContain('bg-[color:var(--surface-card)]')
    expect(jsx).toContain('Surface/Card (var(--surface-card))')
    expect(jsx).toContain('border-[color:var(--brand-accent)]')
  })

  test('generates recursive SwiftUI with VStack/FutureoxHorizontalFlow/Grid, LinearGradient/RadialGradient, UnevenRoundedRectangle, shadow, blur, ultraThinMaterial, and iOS tokens', () => {
    const { doc, root, pageId } = makeRichComponentTree()
    const swift = generateDevCode(doc, {
      pageId,
      nodeIds: [root.id],
      platform: 'swiftui',
      unit: 'pt',
    })

    expect(swift).toContain('VStack(')
    expect(swift).toContain('FutureoxHorizontalFlow(')
    expect(swift).toContain('struct FutureoxHorizontalFlow: Layout')
    expect(swift).toContain('Grid(horizontalSpacing:')
    expect(swift).toContain('.gridCellColumns(2)')
    expect(swift).toContain('LinearGradient(stops:')
    expect(swift).toContain('RadialGradient(stops:')
    expect(swift).toContain('UnevenRoundedRectangle(topLeadingRadius: 20, bottomLeadingRadius: 8, bottomTrailingRadius: 8, topTrailingRadius: 20)')
    expect(swift).toContain('.overlay(UnevenRoundedRectangle(')
    expect(swift).toContain('.stroke(')
    expect(swift).toContain('.shadow(color:')
    expect(swift).toContain('.blur(radius: 2)')
    expect(swift).toContain('.background(.ultraThinMaterial)')
    expect(swift).toContain('.padding(EdgeInsets(top: 24, leading: 20, bottom: 24, trailing: 20))')
    expect(swift).toContain('.frame(')
    expect(swift).toContain('minWidth: 280')
    expect(swift).toContain('.foregroundStyle(')
    expect(swift).toContain('Color.surfaceCard')
    expect(swift).toContain('Color.brandAccent')
    expect(swift).toContain('Text("Pro Plan <2026>")')
    expect(swift).toContain('Text("$99/mo")')
  })

  test('generates recursive Jetpack Compose with Column/FlowRow/LazyVerticalGrid, Brush gradients, RoundedCornerShape, border, shadow, blur, and Android tokens', () => {
    const { doc, root, pageId } = makeRichComponentTree()
    const compose = generateDevCode(doc, {
      pageId,
      nodeIds: [root.id],
      platform: 'compose',
      unit: 'dp',
    })

    expect(compose).toContain('Column(')
    expect(compose).toContain('FlowRow(')
    expect(compose).toContain('LazyVerticalGrid(')
    expect(compose).toContain('GridItemSpan(2)')
    expect(compose).toContain('Brush.linearGradient(')
    expect(compose).toContain('Brush.radialGradient(')
    expect(compose).toContain('RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomEnd = 8.dp, bottomStart = 8.dp)')
    expect(compose).toContain('.clip(RoundedCornerShape(')
    expect(compose).toContain('.border(1.5.dp,')
    expect(compose).toContain('.shadow(elevation = 16.dp')
    expect(compose).toContain('.blur(2.dp)')
    expect(compose).toContain('.alpha(0.96f)')
    expect(compose).toContain('AppColors.SurfaceCard')
    expect(compose).toContain('AppColors.BrandAccent')
    // Kotlin escapes `$` in string literals so `$99/mo` doesn't interpolate!
    expect(compose).toContain('text = "\\$99/mo"')
  })

  test('enforces bounded depth and node caps cleanly on deep trees without throwing', () => {
    const doc = blank('Deep')
    let parentId: string | null = null
    let rootId = ''
    for (let i = 0; i < 25; i++) {
      const n = node('frame', 0, 0, 100, 100)
      n.name = `Level ${i}`
      doc.nodes[n.id] = n
      if (parentId) doc.nodes[parentId].children.push(n.id)
      else rootId = n.id
      parentId = n.id
    }
    doc.pages[0].children = [rootId]

    const outTw = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [rootId], platform: 'tailwind', unit: 'px', maxDepth: 4 })
    expect(outTw).toContain('truncated (codegen depth/node limit)')

    const outSwift = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [rootId], platform: 'swiftui', unit: 'pt', maxNodes: 5 })
    expect(outSwift).toContain('truncated (codegen depth/node limit)')

    const outCompose = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [rootId], platform: 'compose', unit: 'dp', maxNodes: 5 })
    expect(outCompose).toContain('truncated (codegen depth/node limit)')
  })

  test('#4445 React JSX wrapper emits valid TypeScript/JSX without bare comments inside return()', () => {
    const { doc, root, pageId } = makeRichComponentTree()
    const jsx = generateDevCode(doc, { pageId, nodeIds: [root.id], platform: 'react-tailwind', unit: 'px' })
    expect(jsx).not.toMatch(/return\s*\(\s*\{\/\*/)
    expect(jsx).toContain('// Tokens:')
    expect(jsx).toContain('// Glass material:')
    // The JSX root after `return (` must be an element, not a bare comment expression.
    const afterReturn = jsx.slice(jsx.indexOf('  return (') + '  return ('.length).trimStart()
    expect(afterReturn.startsWith('<')).toBe(true)
    // Nested token comments remain valid JSX child comments inside their parent element.
    expect(jsx).toMatch(/\n\s+\{\/\* Tokens:/)
  })

  test('#4445 CSS/SCSS/Tailwind units convert pt at 96 DPI and never leak dp syntax', () => {
    const doc = blank('Units')
    const frame = node('frame', 0, 0, 100, 40)
    frame.layout = { ...defaultLayout(), mode: 'vertical', gap: 8, lineGap: 8, padding: [4, 4, 4, 4] }
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const pageId = doc.pages[0].id

    expect(formatUnitValue(100, 'pt')).toBe('75pt')
    expect(formatUnitValue(100, 'pt', 2)).toBe('150pt')
    expect(formatUnitValue(100, 'px')).toBe('100px')
    expect(formatUnitValue(100, 'rem')).toBe('6.25rem')
    expect(formatUnitValue(100, 'dp')).toBe('100.dp')
    const tailwindDp = generateDevCode(doc, { pageId, nodeIds: [frame.id], platform: 'tailwind', unit: 'dp' })
    expect(tailwindDp).not.toContain('.dp')
    expect(tailwindDp).toContain('w-25')
    expect(tailwindDp).toContain('gap-2')
    expect(tailwindDp).toContain('p-1')

    const cssDp = generateDevCode(doc, { pageId, nodeIds: [frame.id], platform: 'css', unit: 'dp' })
    expect(cssDp).not.toContain('.dp')
    expect(cssDp).toContain('width:100px')

    const tailwindPt = generateDevCode(doc, { pageId, nodeIds: [frame.id], platform: 'tailwind', unit: 'pt' })
    expect(tailwindPt).toContain('w-[75pt]')
    expect(tailwindPt).toContain('h-[30pt]')
    const cssPt = generateDevCode(doc, { pageId, nodeIds: [frame.id], platform: 'css', unit: 'pt' })
    expect(cssPt).toContain('width:75pt')
    expect(cssPt).toContain('height:30pt')
    expect(cssPt).not.toContain('width:100pt')
    const cssPtScaled = generateDevCode(doc, { pageId, nodeIds: [frame.id], platform: 'css', unit: 'pt', unitScale: 2 })
    expect(cssPtScaled).toContain('width:150pt')
    const scssPt = generateDevCode(doc, { pageId, nodeIds: [frame.id], platform: 'scss', unit: 'pt' })
    expect(scssPt).toContain('width:75pt')
    expect(scssPt).not.toContain('width:100pt')
    const scssRem = generateDevCode(doc, { pageId, nodeIds: [frame.id], platform: 'scss', unit: 'rem', unitScale: 1 })
    expect(scssRem).toContain('6.25rem')
    expect(scssRem).not.toContain('100px')
    const swiftPt = generateDevCode(doc, { pageId, nodeIds: [frame.id], platform: 'swiftui', unit: 'pt', unitScale: 1 })
    expect(swiftPt).toContain('.frame(width: 100, height: 40, alignment: .topLeading)')
    expect(swiftPt).not.toContain('width: 75')
  })

  test('#4445 SwiftUI frames use one valid overload and gradients follow kernel angle', () => {
    const doc = blank('Swift frame')
    const root = node('frame', 0, 0, 360, 280)
    root.layout = { ...defaultLayout(), mode: 'vertical', align: 'start', gap: 8, lineGap: 8, padding: [16, 16, 16, 16] }
    root.sizing = { ...defaultSizing(), minWidth: 280, maxWidth: 480 }
    const badge = node('rectangle', 0, 0, 100, 40)
    badge.name = 'Badge'
    badge.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
    const grad = paint('#ff0000', 'linear')
    grad.angle = 0
    grad.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
    badge.fills = [grad]
    root.children = [badge.id]
    doc.nodes = { [root.id]: root, [badge.id]: badge }
    doc.pages[0].children = [root.id]
    const swift = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [root.id], platform: 'swiftui', unit: 'pt', unitScale: 1 })
    for (const match of swift.matchAll(/\.frame\(([^)]*)\)/g)) {
      const args = match[1]
      const fixed = /\b(width|height):/.test(args)
      const flexible = /\b(minWidth|idealWidth|maxWidth|minHeight|idealHeight|maxHeight):/.test(args)
      expect(fixed && flexible, match[0]).toBe(false)
    }
    expect(swift).toContain('.frame(minWidth: 280, idealWidth: 360, maxWidth: 480, minHeight: 280, maxHeight: 280, alignment: .topLeading)')
    expect(swift).toContain('.frame(maxWidth: .infinity, minHeight: 40, maxHeight: 40)')
    expect(swift).not.toContain('.frame(maxWidth: .infinity, height: 40)')
    expect(swift).toContain('LinearGradient(stops:')
    expect(swift).toContain('startPoint: .leading, endPoint: .trailing')
    expect(swift).toContain('VStack(alignment: .leading')
  })

  test('#4445 codegen preserves rotation, flips, and embedded image fills', () => {
    const doc = blank('Transforms')
    const rotated = node('rectangle', 0, 0, 80, 60)
    rotated.name = 'Rotated'
    rotated.transform = [0, 1, -1, 0, 0, 0]
    rotated.fills = [paint('#ff0000')]
    const flipped = node('rectangle', 0, 0, 80, 60)
    flipped.name = 'Flipped'
    flipped.transform = [-1, 0, 0, 1, 0, 0]
    flipped.fills = [paint('#00ff00')]
    const image = node('rectangle', 0, 0, 80, 60)
    image.name = 'Photo'
    image.fills = [{ ...paint('#ffffff'), kind: 'image', fit: 'contain', image: 'data:image/png;base64,AAAA' }]
    doc.nodes = { [rotated.id]: rotated, [flipped.id]: flipped, [image.id]: image }
    doc.pages[0].children = [rotated.id, flipped.id, image.id]
    const pageId = doc.pages[0].id
    const tailwind = generateDevCode(doc, { pageId, nodeIds: [rotated.id, flipped.id, image.id], platform: 'tailwind', unit: 'px' })
    expect(tailwind).toContain('rotate-[90deg]')
    expect(tailwind).toContain('-scale-x-100')
    expect(tailwind).toContain("bg-[url('data:image/png;base64,AAAA')]")
    expect(tailwind).toContain('bg-contain')
    const swift = generateDevCode(doc, { pageId, nodeIds: [rotated.id, flipped.id], platform: 'swiftui', unit: 'pt' })
    expect(swift).toContain('.rotationEffect(.degrees(90))')
    expect(swift).toContain('.scaleEffect(x: -1, y: 1)')
    const compose = generateDevCode(doc, { pageId, nodeIds: [rotated.id, flipped.id], platform: 'compose', unit: 'dp' })
    expect(compose).toContain('.rotate(90f)')
    expect(compose).toContain('.scale(scaleX = -1f, scaleY = 1f)')
  })

  test('#5911 React-Tailwind fixes grid/flex gaps, grid alignment, transform origin, text shadows, slices, strokes, and blend modes', () => {
    const tailwind = (doc: DesignDocument, nodeIds: string[]) =>
      generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds, platform: 'tailwind', unit: 'px' })

    // Grid gaps must clamp only the negative axis; lineGap=0 stays explicit.
    const gapDoc = blank('Grid/flex gaps')
    const gridZero = node('frame', 0, 0, 200, 100)
    gridZero.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 10, lineGap: 0, padding: [0, 0, 0, 0] }
    const gridNegative = node('frame', 0, 120, 200, 100)
    gridNegative.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 10, lineGap: -12, padding: [0, 0, 0, 0] }
    const wrapH = node('frame', 0, 240, 200, 60)
    wrapH.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true, gap: 12, lineGap: 0, padding: [0, 0, 0, 0] }
    const wrapV = node('frame', 0, 320, 200, 60)
    wrapV.layout = { ...defaultLayout(), mode: 'vertical', wrap: true, gap: 10, lineGap: 0, padding: [0, 0, 0, 0] }
    gapDoc.nodes = { [gridZero.id]: gridZero, [gridNegative.id]: gridNegative, [wrapH.id]: wrapH, [wrapV.id]: wrapV }
    gapDoc.pages[0].children = [gridZero.id, gridNegative.id, wrapH.id, wrapV.id]
    const gapOut = tailwind(gapDoc, [gridZero.id, gridNegative.id, wrapH.id, wrapV.id])
    expect(gapOut).toContain('gap-x-2.5 gap-y-0')
    expect(gapOut).not.toContain('gap-y-[-12px]')
    expect(gapOut).toContain('gap-x-3 gap-y-0')
    expect(gapOut).toContain('gap-y-2.5 gap-x-0')
    expect(gapOut).not.toContain('gap-2.5')

    // Grid alignment + item justify-self/align-self.
    const gridDoc = blank('Grid alignment')
    const grid = node('frame', 0, 0, 200, 100)
    grid.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 8, lineGap: 8, padding: [0, 0, 0, 0], justify: 'center', align: 'end' }
    const cell = node('rectangle', 0, 0, 80, 40)
    cell.sizing = { ...defaultSizing(), justifySelf: 'end', alignSelf: 'center' }
    grid.children = [cell.id]
    gridDoc.nodes = { [grid.id]: grid, [cell.id]: cell }
    gridDoc.pages[0].children = [grid.id]
    const gridOut = tailwind(gridDoc, [grid.id])
    expect(gridOut).toContain('grid-cols-2')
    expect(gridOut).toContain('gap-2')
    expect(gridOut).toContain('justify-center')
    expect(gridOut).toContain('items-end')
    expect(gridOut).toContain('justify-self-end')
    expect(gridOut).toContain('self-center')

    // Transform origin, text-shadow vs box-shadow, unsupported blends, slices, and strokes.
    const fxDoc = blank('Effects and strokes')
    const rotated = node('rectangle', 0, 0, 40, 20)
    rotated.transform = [0, 1, -1, 0, 0, 0]
    const heading = node('text', 0, 30, 160, 30)
    heading.text = 'Shadow'
    heading.fontSize = 16
    heading.fills = [paint('#000000')]
    heading.effects = [
      { id: 'ts', kind: 'shadow', visible: true, x: 1, y: 2, radius: 3, spread: 4, color: '#000000', opacity: 0.5, amount: 0 },
      { id: 'ti', kind: 'inner-shadow', visible: true, x: 0, y: 1, radius: 2, spread: 0, color: '#ffffff', opacity: 0.25, amount: 0 },
    ]
    heading.strokes = [stroke('#ff0000', 2)]
    const single = node('rectangle', 0, 70, 80, 40)
    single.fills = []
    single.strokes = [{ ...stroke('#123456', 0), sideWeights: [2, 0, 0, 0] }]
    const blends = ['linear-burn', 'linear-dodge', 'plus-darker', 'plus-lighter', 'multiply'] as const
    const blendNodes = blends.map((blend, index) => {
      const item = node('rectangle', 0, 120 + index * 30, 40, 20)
      item.blend = blend
      return item
    })
    const slice = node('slice', 0, 0, 100, 100)
    slice.name = 'SLICE_MARKER'
    const sliceChild = node('text', 0, 0, 80, 20)
    sliceChild.text = 'SLICE_TEXT_MARKER'
    slice.children = [sliceChild.id]
    fxDoc.nodes = {
      [rotated.id]: rotated, [heading.id]: heading, [single.id]: single, [slice.id]: slice, [sliceChild.id]: sliceChild,
      ...Object.fromEntries(blendNodes.map(item => [item.id, item])),
    }
    fxDoc.pages[0].children = [rotated.id, heading.id, single.id, slice.id, ...blendNodes.map(item => item.id)]
    const fxOut = tailwind(fxDoc, [rotated.id, heading.id, single.id, slice.id, ...blendNodes.map(item => item.id)])
    expect(fxOut).toContain('origin-top-left rotate-[90deg]')
    expect(fxOut).toContain('[text-shadow:1px_2px_3px_rgba(0,0,0,0.5)]')
    expect(fxOut).not.toContain('shadow-[')
    expect(fxOut).not.toContain('inset_')
    expect(fxOut).toContain('[-webkit-text-stroke:2px_#ff0000]')
    expect(fxOut).not.toContain('border-[2px]')
    expect(fxOut).not.toContain('border-[#ff0000]')
    expect(fxOut).toContain('border-t-[2px]')
    expect(fxOut).toContain('border-[#123456]')
    expect(fxOut).not.toContain('border-[0px]')
    expect(fxOut).toContain('mix-blend-plus-lighter')
    expect(fxOut).toContain('mix-blend-multiply')
    expect(fxOut).not.toContain('mix-blend-linear-burn')
    expect(fxOut).not.toContain('mix-blend-linear-dodge')
    expect(fxOut).not.toContain('mix-blend-plus-darker')
    expect(fxOut).not.toContain('SLICE_TEXT_MARKER')
    expect(tailwind(fxDoc, [slice.id])).toBe('')
  })
})
