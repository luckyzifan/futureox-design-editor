import { describe, expect, test } from 'vitest'
import { exportDesignCode } from './automation/export'
import { convertCssUnits, generateDevCode, resolveTokenCodeSyntax } from './dev-codegen'
import { sanitizeDevMobileCodeSyntax } from './dev-codegen-sanitize'
import { focusDevCss } from './dev-handoff'
import { emptySystem } from './design-system'
import { defaultMeshGradient } from './mesh-gradient'
import { blank, defaultLayout, defaultTextStyle, effect, node, paint, stroke } from './model'
import { exportDesignTailwindHtml } from './tailwind-handoff'

/** Expand the focused SCSS subset emitted by Dev Mode (`$var`, `@mixin`,
 * `@at-root`, and multiplied/calc length interpolations) to verify that no
 * referenced variable or mixin is undefined. */
function assertFocusedScssResolves(scss: string): { vars: Map<string, string>; mixins: Map<string, string> } {
  const vars = new Map<string, string>()
  const mixins = new Map<string, string>()
  const ruleLines: string[] = []
  for (const line of scss.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const varDecl = trimmed.match(/^\$([A-Za-z_][A-Za-z0-9_-]*): (.+);$/)
    if (varDecl) {
      vars.set(varDecl[1], varDecl[2])
      continue
    }
    const mixinDecl = trimmed.match(/^@mixin ([A-Za-z_][A-Za-z0-9_-]*)\{(.*)\}$/)
    if (mixinDecl) {
      mixins.set(mixinDecl[1], mixinDecl[2])
      continue
    }
    ruleLines.push(trimmed)
  }
  expect(ruleLines.length).toBeGreaterThan(0)
  const joinedRules = ruleLines.join('\n')
  for (const match of joinedRules.matchAll(/\$([A-Za-z_][A-Za-z0-9_-]*)/g)) {
    expect(vars.has(match[1]), `Undefined SCSS variable $${match[1]}`).toBe(true)
  }
  for (const match of joinedRules.matchAll(/@include\s+([A-Za-z_][A-Za-z0-9_-]*)/g)) {
    expect(mixins.has(match[1]), `Undefined SCSS mixin ${match[1]}`).toBe(true)
  }
  return { vars, mixins }
}

describe('#6788 iOS and Android codeSyntax sanitization', () => {
  test('sanitizeDevMobileCodeSyntax allows legitimate SwiftUI and Compose token expressions', () => {
    for (const validIos of [
      'Color.surfaceCard',
      '.brandPrimary',
      'Color("Surface/Card")',
      'Color("BrandPrimary", bundle: .main)',
      'Color(named: "brand-accent")',
      'Color(.displayP3, red: 1, green: 0, blue: 0)',
      'Color.brandAccent.opacity(0.5)',
      'AppTheme.Colors.primary',
    ]) {
      expect(sanitizeDevMobileCodeSyntax(validIos, 'swiftui'), validIos).toBe(validIos)
    }

    for (const validAndroid of [
      'AppColors.SurfaceCard',
      'MaterialTheme.colorScheme.primary',
      'colorResource(R.color.brand_primary)',
      'colorResource(id = R.color.brand_primary)',
      'Color(0xFF111827)',
      'Color(0xFF111827L)',
      'Color(0xFF111827).copy(alpha = 0.5f)',
      '16.dp',
    ]) {
      expect(sanitizeDevMobileCodeSyntax(validAndroid, 'compose'), validAndroid).toBe(validAndroid)
    }

    // Leading dot is valid Swift implicit member syntax, but invalid Kotlin.
    expect(sanitizeDevMobileCodeSyntax('.brandPrimary', 'compose')).toBeUndefined()
    // Named parameter delimiters are platform-specific.
    expect(sanitizeDevMobileCodeSyntax('Color(named = "Primary")', 'swiftui')).toBeUndefined()
    expect(sanitizeDevMobileCodeSyntax('colorResource(id: R.color.primary)', 'compose')).toBeUndefined()
  })

  test('sanitizeDevMobileCodeSyntax rejects syntax escapes, comments, control chars, quotes and injections', () => {
    const hostilePayloads = [
      'Color.red).opacity(0.1) // INJECT',
      'Color.red).opacity(0.1)',
      'Color.Red); evil() //',
      'Color.Red; evil()',
      'Color.red /* comment */',
      'Color.red */ evil',
      'Color.red\nprint("pwn")',
      'Color.red\r\nText("x")',
      'Color.red\u2028evil()',
      'Color.red\u0085evil()',
      'Color.red\t',
      'Color("a\\") // evil")',
      'Color("a\\(evil())")',
      'Color("${evil()}")',
      'Color("$evil")',
      'Color("a//b")',
      'Color.red { evil() }',
      'Color.red.also { evil() }',
      'Color.red, Color.blue',
      'Color.red + Color.blue',
      'Color(red: 1',
      'var(--surface-card)',
      'Color.`red`',
      '#colorLiteral(red: 1, green: 0, blue: 0, alpha: 1)',
      '   ',
      'A'.repeat(257),
    ]
    for (const payload of hostilePayloads) {
      expect(sanitizeDevMobileCodeSyntax(payload, 'swiftui'), `swiftui: ${payload}`).toBeUndefined()
      expect(sanitizeDevMobileCodeSyntax(payload, 'compose'), `compose: ${payload}`).toBeUndefined()
    }
  })

  test('generateDevCode fails closed to literal colors and safe comment hints on hostile iOS/Android codeSyntax', () => {
    const doc = blank('Security #6788')
    doc.schemaVersion = 43
    const system = doc.designSystem = emptySystem()
    system.collections.tokens = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.tokens = 'Light'
    system.variables.malicious = {
      name: 'Surface/Card',
      kind: 'color',
      collection: 'tokens',
      values: { Light: '#112233' },
      codeSyntax: {
        iOS: 'Color.red).opacity(0.1) // INJECT',
        ANDROID: 'Color.Red); evil() //',
      },
    }
    system.variables.safe = {
      name: 'Brand/Border',
      kind: 'color',
      collection: 'tokens',
      values: { Light: '#2563eb' },
      codeSyntax: {
        iOS: 'Color("Brand/Border")',
        ANDROID: 'colorResource(R.color.brand_border)',
      },
    }

    const box = node('rectangle', 0, 0, 60, 40)
    box.name = 'InjectedBox'
    box.fills = [paint('#112233', 'solid')]
    box.strokes = [stroke('#2563eb', 2)]
    box.bindings = {
      'fills.0.color': 'malicious',
      'strokes.0.paint.color': 'safe',
    }
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    expect(resolveTokenCodeSyntax(doc, box, 'fills.0.color', 'swiftui')).toBeUndefined()
    expect(resolveTokenCodeSyntax(doc, box, 'fills.0.color', 'compose')).toBeUndefined()
    expect(resolveTokenCodeSyntax(doc, box, 'strokes.0.paint.color', 'swiftui')).toBe('Color("Brand/Border")')
    expect(resolveTokenCodeSyntax(doc, box, 'strokes.0.paint.color', 'compose')).toBe('colorResource(R.color.brand_border)')

    const swift = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [box.id], platform: 'swiftui', unit: 'pt' })
    expect(swift).not.toContain('INJECT')
    expect(swift).not.toContain('Color.red)')
    expect(swift).toContain('.fill(Color(red: 0.067, green: 0.133, blue: 0.2))')
    expect(swift).toContain('.stroke(Color("Brand/Border"), lineWidth: 2)')
    expect(swift).toContain('// Token fills.0.color: Surface/Card (unsafe codeSyntax omitted)')

    const compose = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [box.id], platform: 'compose', unit: 'dp' })
    expect(compose).not.toContain('evil()')
    expect(compose).not.toContain('Color.Red)')
    expect(compose).toContain('.background(Color(0xFF112233))')
    expect(compose).toContain('.border(2.dp, colorResource(R.color.brand_border), RectangleShape)')
    expect(compose).toContain('// Token fills.0.color: Surface/Card (unsafe codeSyntax omitted)')
  })
})

describe('#6785 Dev Mode SCSS declarations, mixins, and variable unit conversion', () => {
  function makeScssCardDocument() {
    const doc = blank('Dev SCSS #6785')
    doc.schemaVersion = 43
    const system = doc.designSystem = emptySystem()
    system.collections.theme = { name: 'Theme', modes: ['light', 'dark'], defaultMode: 'light' }
    system.activeModes.theme = 'light'
    system.variables.surface = { name: 'surface/card', kind: 'color', collection: 'theme', values: { light: '#1a2b3c', dark: '#0d1520' } }
    system.variables.space = { name: 'space/md', kind: 'number', collection: 'theme', values: { light: 16, dark: 24 } }
    system.variables.one = { name: 'One', kind: 'number', collection: 'theme', values: { light: 1, dark: 2 } }
    system.variables.namedPx = { name: 'spacing-16px', kind: 'number', collection: 'theme', values: { light: 16, dark: 32 } }
    system.styles.heading = { name: 'Heading/H1', kind: 'text', value: { ...defaultTextStyle(), weight: 700 } }
    system.styles.shadow = { name: 'Card/Shadow', kind: 'effect', value: [effect('shadow')] }

    const card = node('frame', 0, 0, 200, 100)
    card.name = 'Card'
    card.fills = [paint('#1a2b3c', 'solid')]
    card.layout = { ...defaultLayout(), mode: 'vertical', gap: 16, lineGap: 8, padding: [16, 16, 16, 16] }
    card.bindings = {
      'fills.0.color': 'surface',
      'layout.gap': 'space',
      'layout.padding.0': 'namedPx',
    }
    card.effects = [effect('shadow')]
    card.styleRefs = { effects: 'shadow' }

    const title = node('text', 0, 0, 120, 24)
    title.name = 'Title'
    title.text = 'Hello SCSS'
    title.fontSize = 1
    title.opacity = 1
    title.fills = [paint('#ffffff', 'solid')]
    title.textStyle = { ...defaultTextStyle(), weight: 700, letterSpacing: 2 }
    title.bindings = { fontSize: 'one', opacity: 'one' }
    title.styleRefs = { textStyle: 'heading' }

    card.children = [title.id]
    doc.nodes = { [card.id]: card, [title.id]: title }
    doc.pages[0].children = [card.id]
    return { doc, card, title, pageId: doc.pages[0].id }
  }

  test('generateDevCode preserves all SCSS $variable declarations and @mixin definitions and omits page boilerplate', () => {
    const { doc, card, pageId } = makeScssCardDocument()
    const scss = generateDevCode(doc, { pageId, nodeIds: [card.id], platform: 'scss', unit: 'px' })

    expect(scss).not.toContain('*{box-sizing')
    expect(scss).not.toContain('html,body')
    expect(scss).not.toContain('.design-scene')
    expect(scss).toContain('$surface-card: #1a2b3c;')
    expect(scss).toContain('$surface-card-dark: #0d1520;')
    expect(scss).toContain('$space-md: 16;')
    expect(scss).toContain('$One: 1;')
    expect(scss).toContain('$spacing-16px: 16;')
    expect(scss).toContain('@mixin Heading-H1{')
    expect(scss).toContain('@mixin Card-Shadow{')
    expect(scss).toContain('background-color:$surface-card')
    expect(scss).toContain('gap:#{$space-md}px 8px')
    expect(scss).toContain('opacity:$One')
    expect(scss).toContain('font-size:#{$One}px')
    expect(scss).toContain('@include Heading-H1')
    expect(scss).toContain('@include Card-Shadow')

    // Variable and mixin declarations must appear before the focused rules.
    expect(scss.indexOf('$surface-card:')).toBeLessThan(scss.indexOf('#design-node-1{'))
    expect(scss.indexOf('@mixin Heading-H1{')).toBeLessThan(scss.indexOf('#design-node-1{'))
    assertFocusedScssResolves(scss)
  })

  test('converts SCSS #{$var}px interpolations consistently for rem, pt, custom remBase, and unitScale without mutating unitless declarations or opacity', () => {
    const { doc, card, pageId } = makeScssCardDocument()

    const scssRem = generateDevCode(doc, { pageId, nodeIds: [card.id], platform: 'scss', unit: 'rem', remBase: 16, unitScale: 1 })
    expect(scssRem).toContain('$space-md: 16;')
    expect(scssRem).toContain('$spacing-16px: 16;')
    expect(scssRem).toContain('$One: 1;')
    expect(scssRem).toContain('gap:#{$space-md * 0.0625}rem 0.5rem')
    expect(scssRem).toContain('padding:#{$spacing-16px * 0.0625}rem 1rem 1rem 1rem')
    expect(scssRem).toContain('opacity:$One')
    expect(scssRem).toContain('font-size:#{$One * 0.0625}rem')
    expect(scssRem).not.toMatch(/#\{\$[^}]+\}px\b/)
    assertFocusedScssResolves(scssRem)

    const scssPt = generateDevCode(doc, { pageId, nodeIds: [card.id], platform: 'scss', unit: 'pt', unitScale: 1 })
    expect(scssPt).toContain('$space-md: 16;')
    expect(scssPt).toContain('gap:#{$space-md * 0.75}pt 6pt')
    expect(scssPt).toContain('padding:#{$spacing-16px * 0.75}pt 12pt 12pt 12pt')
    expect(scssPt).toContain('opacity:$One')
    expect(scssPt).toContain('font-size:#{$One * 0.75}pt')
    expect(scssPt).not.toMatch(/#\{\$[^}]+\}px\b/)
    assertFocusedScssResolves(scssPt)

    const scssScaledPx = generateDevCode(doc, { pageId, nodeIds: [card.id], platform: 'scss', unit: 'px', unitScale: 2 })
    expect(scssScaledPx).toContain('gap:#{$space-md * 2}px 16px')
    expect(scssScaledPx).toContain('opacity:$One')
    assertFocusedScssResolves(scssScaledPx)

    // Non-terminating remBase falls back to exact CSS calc() rather than rounded magic decimals.
    const nonExactRem = convertCssUnits('$gap: 16;\n#design-node-1{gap:#{$gap}px 14px}', 'rem', 1, 14)
    expect(nonExactRem).toContain('$gap: 16;')
    expect(nonExactRem).toContain('gap:calc(#{$gap}rem / 14) 1rem')

    // Quoted strings and comments containing #{$var}px remain untouched.
    const protectedText = convertCssUnits('/* #{$gap}px */ .x{content:"#{$gap}px";margin:#{$gap}px}', 'rem', 1, 16)
    expect(protectedText).toBe('/* #{$gap}px */ .x{content:"#{$gap}px";margin:#{$gap * 0.0625}rem}')

    // focusDevCss returns empty string if only boilerplate / prelude exists without node rules.
    expect(focusDevCss('$a: 1;\n*{box-sizing:border-box}\n.design-scene{width:10px}')).toBe('')
  })
})

describe('#6786 Android Compose baselineShift, modifier order, relative lineHeight, Display P3, and gradients', () => {
  test('emits BaselineShift(Float) instead of .sp and places transforms/alpha/blend/blur before shadow/clip/background/border/padding', () => {
    const doc = blank('Compose #6786')
    doc.schemaVersion = 43

    const box = node('frame', 0, 0, 60, 40)
    box.name = 'Rotated45'
    box.opacity = 0.5
    box.blend = 'screen'
    box.radii = [8, 8, 8, 8]
    const rad = Math.PI / 4
    // 45deg rotation composed with horizontal flip (det = -1)
    box.transform = [-Math.cos(rad), -Math.sin(rad), -Math.sin(rad), Math.cos(rad), 0, 0]
    box.fills = [paint('color(display-p3 1 0 0)', 'solid')]
    box.strokes = [stroke('color(display-p3 0 1 0 / 0.5)', 2)]
    box.effects = [
      { ...effect('shadow'), radius: 6, x: 0, y: 2, color: '#000000', opacity: 0.25 },
      { ...effect('blur'), radius: 4 },
    ]
    box.layout = { ...defaultLayout(), mode: 'vertical', padding: [10, 10, 10, 10], gap: 4 }
    box.spatial = {
      pose: { rotateX: 15, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], backfaceVisible: true, visible: true },
    }

    const formula = node('text', 0, 80, 120, 28)
    formula.name = 'Formula'
    formula.text = 'E=mc2H2O'
    formula.fontSize = 16
    formula.fills = [paint('#111111', 'solid')]
    formula.textStyle = { ...defaultTextStyle(), lineHeight: 1.5 }
    formula.textRuns = [
      { start: 0, end: 4 },
      { start: 4, end: 5, fontSize: 10, color: 'color(display-p3 1 0 0)', baselineOffset: 6 },
      { start: 5, end: 6 },
      { start: 6, end: 7, fontSize: 10, baselineOffset: -4 },
      { start: 7, end: 8 },
    ]

    doc.nodes = { [box.id]: box, [formula.id]: formula }
    doc.pages[0].children = [box.id, formula.id]

    const compose = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [box.id, formula.id], platform: 'compose', unit: 'dp' })

    // 1. Valid BaselineShift(Float), never .sp.
    expect(compose).toContain('baselineShift = BaselineShift(0.375f)')
    expect(compose).toContain('baselineShift = BaselineShift(-0.25f)')
    expect(compose).not.toMatch(/baselineShift\s*=\s*-?[\d.]+\.sp/)

    // 2. Relative line height emitted as fontSize * lineHeight .sp.
    expect(compose).toContain('lineHeight = 24.sp')

    // 3. Display P3 preserved in fills, strokes, and text runs.
    expect(compose).toContain('Color(colorSpace = ColorSpaces.DisplayP3, red = 1f, green = 0f, blue = 0f, alpha = 1f)')
    expect(compose).toContain('Color(colorSpace = ColorSpaces.DisplayP3, red = 0f, green = 1f, blue = 0f, alpha = 0.5f)')

    // 4. Modifier ordering: sizing -> 3D graphicsLayer / rotate / scale / alpha / blend / blur -> shadow -> clip -> background -> border -> padding.
    const boxBlock = compose.slice(0, compose.indexOf('Text('))
    const idxSize = boxBlock.indexOf('.size(width = 60.dp, height = 40.dp)')
    const idx3d = boxBlock.indexOf('.graphicsLayer {')
    const idxRotate = boxBlock.indexOf('.rotate(')
    const idxScale = boxBlock.indexOf('.scale(')
    const idxAlpha = boxBlock.indexOf('.alpha(0.5f)')
    const idxBlend = boxBlock.indexOf('.graphicsLayer(blendMode = BlendMode.Screen)')
    const idxBlur = boxBlock.indexOf('.blur(4.dp)')
    const idxShadow = boxBlock.indexOf('.shadow(')
    const idxClip = boxBlock.indexOf('.clip(')
    const idxBackground = boxBlock.indexOf('.background(')
    const idxBorder = boxBlock.indexOf('.border(')
    const idxPadding = boxBlock.indexOf('.padding(10.dp)')

    for (const idx of [idxSize, idx3d, idxRotate, idxScale, idxAlpha, idxBlend, idxBlur, idxShadow, idxClip, idxBackground, idxBorder, idxPadding]) {
      expect(idx).toBeGreaterThan(-1)
    }
    expect(idxSize).toBeLessThan(idx3d)
    expect(idx3d).toBeLessThan(idxShadow)
    expect(idxRotate).toBeLessThan(idxShadow)
    expect(idxScale).toBeLessThan(idxShadow)
    expect(idxAlpha).toBeLessThan(idxShadow)
    expect(idxBlend).toBeLessThan(idxShadow)
    expect(idxBlur).toBeLessThan(idxShadow)
    expect(idxShadow).toBeLessThan(idxClip)
    expect(idxClip).toBeLessThan(idxBackground)
    expect(idxBackground).toBeLessThan(idxBorder)
    expect(idxBorder).toBeLessThan(idxPadding)
  })

  test('Compose preserves gradient colorStops offsets, linear angles, and approximates diamond/mesh gradients', () => {
    const doc = blank('Compose Gradients #6786')
    doc.schemaVersion = 43

    const lin = node('rectangle', 0, 0, 100, 50)
    const linPaint = paint('#ff0000', 'linear')
    linPaint.angle = 90
    linPaint.stops = [
      { offset: 0, color: '#ff0000' },
      { offset: 0.35, color: '#00ff00' },
      { offset: 1, color: '#0000ff' },
    ]
    lin.fills = [linPaint]

    const ang = node('rectangle', 0, 60, 80, 80)
    const angPaint = paint('#ff0000', 'angular')
    angPaint.angle = 90
    angPaint.stops = [
      { offset: 0, color: '#ff0000' },
      { offset: 0.25, color: '#ffff00' },
      { offset: 1, color: '#0000ff' },
    ]
    ang.fills = [angPaint]

    const dia = node('rectangle', 0, 160, 80, 80)
    const diaPaint = paint('#ff0000', 'diamond')
    diaPaint.stops = [
      { offset: 0, color: '#ffffff' },
      { offset: 1, color: '#000000' },
    ]
    dia.fills = [diaPaint]

    const mesh = node('rectangle', 0, 260, 80, 80)
    const meshPaint = paint('#4f46e5', 'mesh')
    meshPaint.mesh = defaultMeshGradient(2, 2)
    mesh.fills = [meshPaint]

    doc.nodes = { [lin.id]: lin, [ang.id]: ang, [dia.id]: dia, [mesh.id]: mesh }
    doc.pages[0].children = [lin.id, ang.id, dia.id, mesh.id]

    const compose = generateDevCode(doc, {
      pageId: doc.pages[0].id,
      nodeIds: [lin.id, ang.id, dia.id, mesh.id],
      platform: 'compose',
      unit: 'dp',
    })

    expect(compose).toContain('Brush.linearGradient(colorStops = arrayOf(0f to Color(0xFFFF0000), 0.35f to Color(0xFF00FF00), 1f to Color(0xFF0000FF)), start = Offset(0f, 0f), end = Offset(0f, Float.POSITIVE_INFINITY))')
    expect(compose).toContain('// Angular gradient start angle: 90°')
    expect(compose).toContain('Brush.sweepGradient(colorStops = arrayOf(0f to Color(0xFFFF0000), 0.25f to Color(0xFFFFFF00), 1f to Color(0xFF0000FF)))')
    expect(compose).toContain('// Diamond gradient approximated with Brush.radialGradient')
    expect(compose).toContain('Brush.radialGradient(colorStops = arrayOf(0f to Color(0xFFFFFFFF), 1f to Color(0xFF000000)))')
    expect(compose).toContain('// Mesh gradient (2x2, 4 points) approximated with Brush.linearGradient')
  })
})

describe('#6787 iOS SwiftUI lineSpacing, angular/diamond/mesh gradients, Display P3, and cross-platform baselineOffset', () => {
  test('SwiftUI emits extra lineSpacing (lineHeight - fontSize) for both pixel and relative lineHeight and clamps negative spacing to 0', () => {
    const doc = blank('SwiftUI LineSpacing #6787')
    doc.schemaVersion = 43

    const pixelText = node('text', 0, 0, 120, 48)
    pixelText.text = 'Line 1\nLine 2'
    pixelText.fontSize = 16
    pixelText.fills = [paint('#111111', 'solid')]
    pixelText.textStyle = { ...defaultTextStyle(), lineHeightPixels: 24 }

    const relText = node('text', 0, 60, 120, 48)
    relText.text = 'Relative\nLeading'
    relText.fontSize = 16
    relText.fills = [paint('#111111', 'solid')]
    relText.textStyle = { ...defaultTextStyle(), lineHeight: 1.5 }

    const tightText = node('text', 0, 120, 120, 32)
    tightText.text = 'Tight'
    tightText.fontSize = 16
    tightText.fills = [paint('#111111', 'solid')]
    tightText.textStyle = { ...defaultTextStyle(), lineHeightPixels: 12 }

    const autoText = node('text', 0, 160, 120, 24)
    autoText.text = 'Auto'
    autoText.fontSize = 16
    autoText.fills = [paint('#111111', 'solid')]
    autoText.textStyle = { ...defaultTextStyle(), lineHeightAuto: true, lineHeightPixels: 24 }

    doc.nodes = { [pixelText.id]: pixelText, [relText.id]: relText, [tightText.id]: tightText, [autoText.id]: autoText }
    doc.pages[0].children = [pixelText.id, relText.id, tightText.id, autoText.id]
    const pageId = doc.pages[0].id

    const swiftPixel = generateDevCode(doc, { pageId, nodeIds: [pixelText.id], platform: 'swiftui', unit: 'pt', unitScale: 1 })
    expect(swiftPixel).toContain('.lineSpacing(8)')
    expect(swiftPixel).not.toContain('.lineSpacing(24)')

    const swiftScaled = generateDevCode(doc, { pageId, nodeIds: [pixelText.id], platform: 'swiftui', unit: 'pt', unitScale: 2 })
    expect(swiftScaled).toContain('.lineSpacing(16)')

    const swiftRel = generateDevCode(doc, { pageId, nodeIds: [relText.id], platform: 'swiftui', unit: 'pt', unitScale: 1 })
    expect(swiftRel).toContain('.lineSpacing(8)')

    const swiftTight = generateDevCode(doc, { pageId, nodeIds: [tightText.id], platform: 'swiftui', unit: 'pt', unitScale: 1 })
    expect(swiftTight).toContain('.lineSpacing(0)')
    expect(swiftTight).not.toContain('.lineSpacing(-')

    const swiftAuto = generateDevCode(doc, { pageId, nodeIds: [autoText.id], platform: 'swiftui', unit: 'pt', unitScale: 1 })
    expect(swiftAuto).not.toContain('.lineSpacing(')
  })

  test('SwiftUI emits AngularGradient, diamond/mesh approximations with comments, and Display P3 colors', () => {
    const doc = blank('SwiftUI Gradients & P3 #6787')
    doc.schemaVersion = 43

    const p3Box = node('rectangle', 0, 0, 80, 60)
    p3Box.fills = [paint('color(display-p3 1 0 0)', 'solid')]
    p3Box.strokes = [stroke('color(display-p3 0 1 0 / 0.5)', 2)]

    const angularBox = node('rectangle', 100, 0, 80, 60)
    const ang = paint('#ff0000', 'angular')
    ang.angle = 90
    ang.stops = [
      { offset: 0, color: 'color(display-p3 1 0 0)' },
      { offset: 0.5, color: '#00ff00' },
      { offset: 1, color: '#0000ff' },
    ]
    angularBox.fills = [ang]

    const diamondBox = node('rectangle', 200, 0, 80, 60)
    const dia = paint('#ff0000', 'diamond')
    dia.stops = [
      { offset: 0, color: '#ffffff' },
      { offset: 1, color: '#000000' },
    ]
    diamondBox.fills = [dia]

    const meshBox = node('rectangle', 300, 0, 80, 60)
    const mesh = paint('#4f46e5', 'mesh')
    mesh.mesh = defaultMeshGradient(3, 3)
    meshBox.fills = [mesh]

    doc.nodes = { [p3Box.id]: p3Box, [angularBox.id]: angularBox, [diamondBox.id]: diamondBox, [meshBox.id]: meshBox }
    doc.pages[0].children = [p3Box.id, angularBox.id, diamondBox.id, meshBox.id]
    const pageId = doc.pages[0].id

    const swift = generateDevCode(doc, {
      pageId,
      nodeIds: [p3Box.id, angularBox.id, diamondBox.id, meshBox.id],
      platform: 'swiftui',
      unit: 'pt',
    })

    expect(swift).toContain('.fill(Color(.displayP3, red: 1, green: 0, blue: 0))')
    expect(swift).toContain('.stroke(Color(.displayP3, red: 0, green: 1, blue: 0, opacity: 0.5), lineWidth: 2)')
    expect(swift).toContain('AngularGradient(stops: [.init(color: Color(.displayP3, red: 1, green: 0, blue: 0), location: 0), .init(color: Color(red: 0, green: 1, blue: 0), location: 0.5), .init(color: Color(red: 0, green: 0, blue: 1), location: 1)], center: .center, startAngle: .degrees(90), endAngle: .degrees(450))')
    expect(swift).toContain('// Diamond gradient approximated with RadialGradient')
    expect(swift).toContain('RadialGradient(stops: [.init(color: Color(red: 1, green: 1, blue: 1), location: 0), .init(color: Color(red: 0, green: 0, blue: 0), location: 1)], center: .center, startRadius: 0, endRadius: 40)')
    expect(swift).toContain('// Mesh gradient (3x3, 9 points) approximated with LinearGradient; on iOS 18+ use MeshGradient(width: 3, height: 3, ...)')
    expect(swift).toContain('LinearGradient(stops: [')
  })

  test('rich-text baselineOffset is preserved across SwiftUI, Compose, Tailwind, React-Tailwind, CSS, SCSS, and HTML exports', () => {
    const doc = blank('Rich Text Baseline #6787')
    doc.schemaVersion = 43

    const formula = node('text', 0, 0, 140, 32)
    formula.name = 'Formula'
    formula.text = 'E=mc2x'
    formula.fontSize = 16
    formula.fills = [paint('#111111', 'solid')]
    formula.textStyle = { ...defaultTextStyle() }
    formula.textRuns = [
      { start: 0, end: 4 },
      { start: 4, end: 5, fontSize: 10, color: '#ff0000', baselineOffset: 6 },
      { start: 5, end: 6, fontSize: 10, baselineOffset: -4 },
    ]
    doc.nodes[formula.id] = formula
    doc.pages[0].children = [formula.id]
    const pageId = doc.pages[0].id

    const swift = generateDevCode(doc, { pageId, nodeIds: [formula.id], platform: 'swiftui', unit: 'pt', unitScale: 1 })
    expect(swift).toContain('.baselineOffset(6)')
    expect(swift).toContain('.baselineOffset(-4)')

    const swiftScaled = generateDevCode(doc, { pageId, nodeIds: [formula.id], platform: 'swiftui', unit: 'pt', unitScale: 2 })
    expect(swiftScaled).toContain('.baselineOffset(12)')
    expect(swiftScaled).toContain('.baselineOffset(-8)')

    const compose = generateDevCode(doc, { pageId, nodeIds: [formula.id], platform: 'compose', unit: 'dp' })
    expect(compose).toContain('baselineShift = BaselineShift(0.375f)')
    expect(compose).toContain('baselineShift = BaselineShift(-0.25f)')

    const tailwind = generateDevCode(doc, { pageId, nodeIds: [formula.id], platform: 'tailwind', unit: 'px' })
    expect(tailwind).toContain('align-[6px]')
    expect(tailwind).toContain('align-[-4px]')

    const tailwindRem = generateDevCode(doc, { pageId, nodeIds: [formula.id], platform: 'react-tailwind', unit: 'rem', remBase: 16 })
    expect(tailwindRem).toContain('align-[0.375rem]')
    expect(tailwindRem).toContain('align-[-0.25rem]')

    const css = generateDevCode(doc, { pageId, nodeIds: [formula.id], platform: 'css', unit: 'px' })
    expect(css).toContain('vertical-align:6px')
    expect(css).toContain('vertical-align:-4px')

    const cssRem = generateDevCode(doc, { pageId, nodeIds: [formula.id], platform: 'css', unit: 'rem', remBase: 16 })
    expect(cssRem).toContain('vertical-align:0.375rem')
    expect(cssRem).toContain('vertical-align:-0.25rem')

    const scssPt = generateDevCode(doc, { pageId, nodeIds: [formula.id], platform: 'scss', unit: 'pt' })
    expect(scssPt).toContain('vertical-align:4.5pt')
    expect(scssPt).toContain('vertical-align:-3pt')

    const exported = exportDesignCode(doc, { pageId, nodeIds: [formula.id] })
    expect(exported.css).toContain('vertical-align:6px')
    expect(exported.css).toContain('vertical-align:-4px')

    const twHtml = exportDesignTailwindHtml(doc, { pageId, nodeIds: [formula.id] })
    expect(twHtml.html).toContain('align-[6px]')
    expect(twHtml.html).toContain('align-[-4px]')
  })
})
