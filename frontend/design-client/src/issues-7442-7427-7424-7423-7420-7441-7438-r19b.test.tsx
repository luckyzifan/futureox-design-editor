// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { DevInspector } from './DevInspector'
import { createClip, pose, recordPropertyKeyframe, type Easing } from './animation'
import { exportAnimationCss, exportAnimationLottieJson, exportAnimationSvgSmil } from './animation-export'
import { copySelectionAsset } from './clipboard-export'
import { emptySystem } from './design-system'
import { devCodeCompatibilityWarnings, generateDevCode } from './dev-codegen'
import { Editor } from './engine'
import { svgSource } from './export'
import { importSvg } from './import-svg'
import { interfacePreference } from './interface-preference'
import { ensureKernelLayoutEngine } from './kernel/picking'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  effect,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
} from './model'
import { devUnitPreference } from './ruler-units'
import { readEditableSvgText } from './svg-editable-text'
import { twBoundDarkDimension, twBoundVariable } from './tailwind-code-utils'
import { exportDesignTailwindHtml, tailwindClassesForNode } from './tailwind-handoff'

const linear: Easing = { kind: 'linear' }

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  devUnitPreference.reset()
})

afterEach(async () => {
  if (root) {
    await act(async () => { root?.unmount() })
    root = undefined
  }
  host?.remove()
  host = undefined
  for (const ed of editors.splice(0)) ed.dispose()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  devUnitPreference.reset()
  vi.restoreAllMocks()
})

async function chooseSelectOption(triggerSelector: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(triggerSelector)
  expect(trigger).not.toBeNull()
  await act(async () => { trigger?.click() })
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)
  expect(option).not.toBeNull()
  await act(async () => { option?.click() })
}

describe('#7442 Dev Mode SwiftUI fixed-size auto layout outer frame alignment', () => {
  test('emits explicit alignment: .topLeading on fixed-size vertical auto layout frame so flow children stay at (14,14) and (14,68)', () => {
    const doc = blank('SwiftUI #7442')
    const container = node('frame', 0, 0, 208, 246)
    container.name = 'FixedVerticalCard'
    container.layout = {
      ...defaultLayout(),
      mode: 'vertical',
      justify: 'start',
      align: 'start',
      padding: [14, 14, 14, 14],
      gap: 12,
    }
    const child1 = node('rectangle', 14, 14, 112, 42)
    child1.name = 'TopRect'
    child1.fills = [paint('#2563eb')]
    const child2 = node('rectangle', 14, 68, 112, 48)
    child2.name = 'BottomRect'
    child2.fills = [paint('#10b981')]
    container.children = [child1.id, child2.id]
    doc.nodes = { [container.id]: container, [child1.id]: child1, [child2.id]: child2 }
    doc.pages[0].children = [container.id]

    const swift = generateDevCode(doc, {
      pageId: doc.pages[0].id,
      nodeIds: [container.id],
      platform: 'swiftui',
      unit: 'pt',
    })
    expect(swift).toContain('VStack(alignment: .leading, spacing: 12)')
    expect(swift).toContain('.padding(14)')
    expect(swift).toContain('.frame(width: 208, height: 246, alignment: .topLeading)')
    expect(swift).not.toContain('.frame(width: 208, height: 246)\n')
    // Leaf rectangles keep compact .frame without container alignment.
    expect(swift).toContain('.frame(width: 112, height: 42)')
    expect(swift).toContain('.frame(width: 112, height: 48)')
  })

  test('maps main/cross alignments for vertical, horizontal, grid, and flexible frames accurately', () => {
    const doc = blank('SwiftUI Alignment Matrix')
    const makeContainer = (
      mode: 'vertical' | 'horizontal' | 'grid',
      justify: NonNullable<ReturnType<typeof defaultLayout>['justify']>,
      align: NonNullable<ReturnType<typeof defaultLayout>['align']>,
      flexible = false,
    ) => {
      const box = node('frame', 0, 0, 240, 180)
      box.layout = { ...defaultLayout(), mode, justify, align, gap: 8, padding: [10, 10, 10, 10] }
      if (flexible) box.sizing = { ...defaultSizing(), minWidth: 200, maxWidth: 320 }
      const item = node('rectangle', 0, 0, 60, 30)
      box.children = [item.id]
      doc.nodes[box.id] = box
      doc.nodes[item.id] = item
      doc.pages[0].children.push(box.id)
      return box.id
    }

    const vBottomTrailing = makeContainer('vertical', 'end', 'end')
    const vLeadingCenter = makeContainer('vertical', 'center', 'start')
    const vCentered = makeContainer('vertical', 'center', 'center')
    const hBottomLeading = makeContainer('horizontal', 'start', 'end')
    const hTrailingCenter = makeContainer('horizontal', 'end', 'center')
    const gridTopLeading = makeContainer('grid', 'start', 'start')
    const vFlexible = makeContainer('vertical', 'start', 'start', true)

    const emit = (id: string) =>
      generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [id], platform: 'swiftui', unit: 'pt' })

    expect(emit(vBottomTrailing)).toContain('.frame(width: 240, height: 180, alignment: .bottomTrailing)')
    expect(emit(vLeadingCenter)).toContain('.frame(width: 240, height: 180, alignment: .leading)')
    expect(emit(vCentered)).toContain('.frame(width: 240, height: 180)\n')
    expect(emit(vCentered)).not.toContain('.frame(width: 240, height: 180, alignment:')
    expect(emit(hBottomLeading)).toContain('.frame(width: 240, height: 180, alignment: .bottomLeading)')
    expect(emit(hTrailingCenter)).toContain('.frame(width: 240, height: 180, alignment: .trailing)')
    expect(emit(gridTopLeading)).toContain('.frame(width: 240, height: 180, alignment: .topLeading)')
    expect(emit(vFlexible)).toContain('.frame(minWidth: 200, idealWidth: 240, maxWidth: 320, minHeight: 180, maxHeight: 180, alignment: .topLeading)')
  })
})

describe('#7427 Extended Variable Collection dark-mode overrides in Tailwind handoff & Dev Mode codegen', () => {
  function makeExtendedCollectionDoc(): {
    doc: DesignDocument
    brandCardId: string
    inheritedChildId: string
    resetChildId: string
    subBrandCardId: string
    aliasCardId: string
  } {
    const doc = blank('Extended Collections #7427')
    doc.schemaVersion = 43
    const sys = (doc.designSystem = emptySystem())
    sys.collections.primitives = {
      name: 'Primitives',
      modes: ['light', 'dark'],
      defaultMode: 'light',
    }
    sys.collections.brand = {
      name: 'Brand',
      modes: ['light', 'dark'],
      defaultMode: 'light',
      extendsCollectionId: 'primitives',
      overrides: {
        var_bg: { dark: '#14532d' },
        var_w: { dark: 320 },
        var_h: { dark: 180 },
        var_alias_bg: { dark: { alias: 'var_accent' } },
      },
    }
    sys.collections.subbrand = {
      name: 'SubBrand',
      modes: ['light', 'dark'],
      defaultMode: 'light',
      extendsCollectionId: 'brand',
      overrides: {
        var_bg: { dark: '#064e3b' },
      },
    }
    sys.activeModes = { primitives: 'light' }
    sys.variables.var_bg = {
      name: 'Surface',
      collection: 'primitives',
      kind: 'color',
      values: { light: '#eff6ff', dark: '#1e3a8a' },
      codeSyntax: { WEB: 'var(--surface)' },
    }
    sys.variables.var_accent = {
      name: 'Accent',
      collection: 'primitives',
      kind: 'color',
      values: { light: '#3b82f6', dark: '#15803d' },
    }
    sys.variables.var_alias_bg = {
      name: 'AliasSurface',
      collection: 'primitives',
      kind: 'color',
      values: { light: '#f8fafc', dark: '#1e3a8a' },
      codeSyntax: { WEB: 'var(--alias-surface)' },
    }
    sys.variables.var_w = {
      name: 'CardW',
      collection: 'primitives',
      kind: 'number',
      values: { light: 240, dark: 260 },
    }
    sys.variables.var_h = {
      name: 'CardH',
      collection: 'primitives',
      kind: 'number',
      values: { light: 120, dark: 140 },
    }

    const brandCard = node('frame', 0, 0, 240, 120)
    brandCard.name = 'BrandCard'
    brandCard.variableModes = { brand: 'light' }
    brandCard.fills = [{ ...paint('#eff6ff', 'solid'), opacity: 0.33 }]
    brandCard.bindings = { 'fills.0.color': 'var_bg', width: 'var_w', height: 'var_h' }

    const brandSection = node('frame', 300, 0, 400, 300)
    brandSection.name = 'BrandSection'
    brandSection.variableModes = { brand: 'light' }
    const inheritedChild = node('rectangle', 0, 0, 240, 120)
    inheritedChild.name = 'InheritedChild'
    inheritedChild.fills = [paint('#eff6ff', 'solid')]
    inheritedChild.bindings = { 'fills.0.color': 'var_bg', width: 'var_w' }

    const resetChild = node('rectangle', 0, 140, 240, 120)
    resetChild.name = 'ResetBaseChild'
    resetChild.variableModes = { primitives: 'light' }
    resetChild.fills = [paint('#eff6ff', 'solid')]
    resetChild.bindings = { 'fills.0.color': 'var_bg', width: 'var_w' }
    brandSection.children = [inheritedChild.id, resetChild.id]

    const subBrandCard = node('rectangle', 0, 200, 240, 120)
    subBrandCard.name = 'SubBrandCard'
    subBrandCard.variableModes = { subbrand: 'light' }
    subBrandCard.fills = [paint('#eff6ff', 'solid')]
    subBrandCard.bindings = { 'fills.0.color': 'var_bg', width: 'var_w' }

    const aliasCard = node('rectangle', 0, 340, 240, 120)
    aliasCard.name = 'AliasCard'
    aliasCard.variableModes = { brand: 'light' }
    aliasCard.fills = [paint('#f8fafc', 'solid')]
    aliasCard.bindings = { 'fills.0.color': 'var_alias_bg' }

    doc.nodes = {
      [brandCard.id]: brandCard,
      [brandSection.id]: brandSection,
      [inheritedChild.id]: inheritedChild,
      [resetChild.id]: resetChild,
      [subBrandCard.id]: subBrandCard,
      [aliasCard.id]: aliasCard,
    }
    doc.pages[0].children = [brandCard.id, brandSection.id, subBrandCard.id, aliasCard.id]
    // Confirm the test fixture passes real Rust WASM admission.
    const ed = new Editor(doc)
    editors.push(ed)
    return {
      doc: ed.state.doc,
      brandCardId: brandCard.id,
      inheritedChildId: inheritedChild.id,
      resetChildId: resetChild.id,
      subBrandCardId: subBrandCard.id,
      aliasCardId: aliasCard.id,
    }
  }

  test('resolves extended collection dark overrides for node, ancestor, 3-level chain, alias override, and base reset', () => {
    const { doc, brandCardId, inheritedChildId, resetChildId, subBrandCardId, aliasCardId } = makeExtendedCollectionDoc()
    const brandCard = doc.nodes[brandCardId]
    const inheritedChild = doc.nodes[inheritedChildId]
    const resetChild = doc.nodes[resetChildId]
    const subBrandCard = doc.nodes[subBrandCardId]
    const aliasCard = doc.nodes[aliasCardId]

    // Direct helper checks
    expect(twBoundVariable(doc, brandCard, 'fills.0.color')).toEqual({
      syntax: 'var(--surface)',
      dark: '#14532d',
    })
    expect(twBoundDarkDimension(doc, brandCard, 'width', brandCard.width)).toBe(320)
    expect(twBoundDarkDimension(doc, brandCard, 'height', brandCard.height)).toBe(180)

    // Ancestor-inherited extended collection
    expect(twBoundVariable(doc, inheritedChild, 'fills.0.color').dark).toBe('#14532d')
    expect(twBoundDarkDimension(doc, inheritedChild, 'width', inheritedChild.width)).toBe(320)

    // Inner explicit reset back to base Primitives collection
    expect(twBoundVariable(doc, resetChild, 'fills.0.color').dark).toBe('#1e3a8a')
    expect(twBoundDarkDimension(doc, resetChild, 'width', resetChild.width)).toBe(260)

    // 3-level inheritance: SubBrand overrides color (#064e3b), inherits Brand width (320)
    expect(twBoundVariable(doc, subBrandCard, 'fills.0.color').dark).toBe('#064e3b')
    expect(twBoundDarkDimension(doc, subBrandCard, 'width', subBrandCard.width)).toBe(320)

    // Alias override inside Brand
    expect(twBoundVariable(doc, aliasCard, 'fills.0.color').dark).toBe('#15803d')

    // End-to-end Tailwind handoff HTML + Dev Mode Tailwind / React+Tailwind codegen
    const twHtml = exportDesignTailwindHtml(doc, { pageId: doc.pages[0].id, nodeIds: [brandCardId] })
    const cls = twHtml.classesByNode[brandCardId]
    expect(cls).toContain('dark:bg-[#14532d]/33')
    expect(cls).not.toContain('#1e3a8a')
    expect(cls).toContain('dark:w-[320px]')
    expect(cls).not.toContain('dark:w-[260px]')
    expect(cls).toContain('dark:h-[180px]')

    for (const platform of ['tailwind', 'react-tailwind'] as const) {
      const devOut = generateDevCode(doc, {
        pageId: doc.pages[0].id,
        nodeIds: [brandCardId],
        platform,
        unit: 'px',
      })
      expect(devOut).toContain('dark:bg-[#14532d]/33')
      expect(devOut).not.toContain('#1e3a8a')
      expect(devOut).toContain('dark:w-80')
      expect(devOut).not.toContain('dark:w-65')
      expect(devOut).toContain('dark:h-45')
    }
  })
})

describe('#7424 Dev Mode multi-platform codegen structure & visual fidelity', () => {
  test('1. Compose relative sizing emits fillMaxWidth/fillMaxHeight fractions without empty Modifier chains', () => {
    const doc = blank('Compose Relative #7424')
    const box = node('frame', 0, 0, 120, 80)
    box.name = 'RelativeBareBox'
    box.fills = []
    box.clip = false
    box.sizing = { ...defaultSizing(), width: 'relative', height: 'relative', widthRatio: 0.5, heightRatio: 0.25 }
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const compose = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [box.id], platform: 'compose', unit: 'dp' })
    expect(compose).toContain('.fillMaxWidth(0.5f)')
    expect(compose).toContain('.fillMaxHeight(0.25f)')
    expect(compose).not.toMatch(/modifier = Modifier\s*\n\s*\n\)/)
  })

  test('2. Explicit 0px lineGap is preserved across SwiftUI Grid/LazyVGrid and Compose Grid/FlowRow, and FlowRow keeps itemVerticalAlignment + alignContent', () => {
    const doc = blank('Zero LineGap #7424')
    doc.schemaVersion = 38

    const gridNoSpan = node('frame', 0, 0, 300, 160)
    gridNoSpan.name = 'GridNoSpan'
    gridNoSpan.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 24, lineGap: 0, padding: [0, 0, 0, 0] }
    const cellA = node('rectangle', 0, 0, 80, 40)
    gridNoSpan.children = [cellA.id]

    const gridSpan = node('frame', 0, 200, 300, 160)
    gridSpan.name = 'GridSpan'
    gridSpan.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 24, lineGap: 0, padding: [0, 0, 0, 0] }
    const spanCell = node('rectangle', 0, 0, 180, 40)
    spanCell.sizing = { ...defaultSizing(), columnSpan: 2 }
    gridSpan.children = [spanCell.id]

    const flowZero = node('frame', 0, 400, 300, 160)
    flowZero.name = 'FlowRowZero'
    flowZero.layout = {
      ...defaultLayout(),
      mode: 'horizontal',
      wrap: true,
      gap: 24,
      lineGap: 0,
      align: 'center',
      padding: [0, 0, 0, 0],
    }
    const chip = node('rectangle', 0, 0, 80, 30)
    flowZero.children = [chip.id]

    const flowBetween = node('frame', 0, 600, 300, 160)
    flowBetween.name = 'FlowRowBetween'
    flowBetween.layout = {
      ...defaultLayout(),
      mode: 'horizontal',
      wrap: true,
      gap: 24,
      lineGap: 0,
      align: 'center',
      alignContent: 'space-between',
      padding: [0, 0, 0, 0],
    }
    const chip2 = node('rectangle', 0, 0, 80, 30)
    flowBetween.children = [chip2.id]

    doc.nodes = {
      [gridNoSpan.id]: gridNoSpan, [cellA.id]: cellA,
      [gridSpan.id]: gridSpan, [spanCell.id]: spanCell,
      [flowZero.id]: flowZero, [chip.id]: chip,
      [flowBetween.id]: flowBetween, [chip2.id]: chip2,
    }
    doc.pages[0].children = [gridNoSpan.id, gridSpan.id, flowZero.id, flowBetween.id]
    const pageId = doc.pages[0].id

    const swiftNoSpan = generateDevCode(doc, { pageId, nodeIds: [gridNoSpan.id], platform: 'swiftui', unit: 'pt' })
    expect(swiftNoSpan).toContain('LazyVGrid(columns: [GridItem(.flexible(), spacing: 24), GridItem(.flexible(), spacing: 24)], spacing: 0)')

    const swiftSpan = generateDevCode(doc, { pageId, nodeIds: [gridSpan.id], platform: 'swiftui', unit: 'pt' })
    expect(swiftSpan).toContain('Grid(horizontalSpacing: 24, verticalSpacing: 0)')

    const composeGrid = generateDevCode(doc, { pageId, nodeIds: [gridNoSpan.id], platform: 'compose', unit: 'dp' })
    expect(composeGrid).toContain('horizontalArrangement = Arrangement.spacedBy(24.dp)')
    expect(composeGrid).toContain('verticalArrangement = Arrangement.spacedBy(0.dp)')

    const composeFlowZero = generateDevCode(doc, { pageId, nodeIds: [flowZero.id], platform: 'compose', unit: 'dp' })
    expect(composeFlowZero).toContain('verticalArrangement = Arrangement.spacedBy(0.dp)')
    expect(composeFlowZero).toContain('itemVerticalAlignment = Alignment.CenterVertically')

    const composeFlowBetween = generateDevCode(doc, { pageId, nodeIds: [flowBetween.id], platform: 'compose', unit: 'dp' })
    expect(composeFlowBetween).toContain('verticalArrangement = Arrangement.SpaceBetween')
    expect(composeFlowBetween).toContain('itemVerticalAlignment = Alignment.CenterVertically')
  })

  test('3. SwiftUI & Compose decouple clip from corner radius (sharp clipped -> .clipped/.clipToBounds, rounded unclipped -> no clip)', () => {
    const doc = blank('Clip vs Radii #7424')
    const sharpClipped = node('frame', 0, 0, 160, 120)
    sharpClipped.name = 'SharpClipped'
    sharpClipped.radii = [0, 0, 0, 0]
    sharpClipped.clip = true
    sharpClipped.fills = [paint('#ffffff')]

    const roundedUnclipped = node('frame', 200, 0, 160, 120)
    roundedUnclipped.name = 'RoundedUnclipped'
    roundedUnclipped.radii = [16, 16, 16, 16]
    roundedUnclipped.clip = false
    roundedUnclipped.fills = [paint('#ffffff')]
    const badge = node('rectangle', 140, -8, 24, 24)
    roundedUnclipped.children = [badge.id]

    doc.nodes = { [sharpClipped.id]: sharpClipped, [roundedUnclipped.id]: roundedUnclipped, [badge.id]: badge }
    doc.pages[0].children = [sharpClipped.id, roundedUnclipped.id]
    const pageId = doc.pages[0].id

    const swiftSharp = generateDevCode(doc, { pageId, nodeIds: [sharpClipped.id], platform: 'swiftui', unit: 'pt' })
    expect(swiftSharp).toContain('.clipped()')
    expect(swiftSharp).not.toContain('.clipShape(')

    const composeSharp = generateDevCode(doc, { pageId, nodeIds: [sharpClipped.id], platform: 'compose', unit: 'dp' })
    expect(composeSharp).toContain('.clipToBounds()')
    expect(composeSharp).not.toContain('.clip(')

    const swiftRounded = generateDevCode(doc, { pageId, nodeIds: [roundedUnclipped.id], platform: 'swiftui', unit: 'pt' })
    expect(swiftRounded).not.toContain('.clipShape(')
    expect(swiftRounded).not.toContain('.clipped()')
    expect(swiftRounded).toContain('.background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(')

    const composeRounded = generateDevCode(doc, { pageId, nodeIds: [roundedUnclipped.id], platform: 'compose', unit: 'dp' })
    expect(composeRounded).not.toContain('.clip(')
    expect(composeRounded).not.toContain('.clipToBounds()')
    expect(composeRounded).toContain('.background(Color(0xFFFFFFFF), RoundedCornerShape(16.dp))')
  })

  test('4. Multi-stroke uses topmost visible stroke and gradient strokes never leak stale #000000', () => {
    const doc = blank('Strokes #7424')
    const multi = node('rectangle', 0, 0, 120, 80)
    multi.name = 'MultiStrokeBox'
    multi.fills = [paint('#ffffff')]
    multi.strokes = [stroke('#ff0000', 2), stroke('#0000ff', 4)]

    const grad = node('rectangle', 150, 0, 120, 80)
    grad.name = 'GradStrokeBox'
    grad.fills = [paint('#ffffff')]
    const gradPaint = paint('#000000', 'linear')
    gradPaint.angle = 0
    gradPaint.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#00ff00' }]
    grad.strokes = [{ ...stroke('#000000', 3), paint: gradPaint }]

    doc.nodes = { [multi.id]: multi, [grad.id]: grad }
    doc.pages[0].children = [multi.id, grad.id]
    const pageId = doc.pages[0].id

    // Multi-stroke selects 4px blue (top) across all platforms and handoff
    const twMulti = generateDevCode(doc, { pageId, nodeIds: [multi.id], platform: 'tailwind', unit: 'px' })
    expect(twMulti).toContain('border-[4px]')
    expect(twMulti).toContain('border-[#0000ff]')
    expect(twMulti).toContain('Additional strokes: 2px #ff0000')

    const twHandoffMulti = tailwindClassesForNode(multi, false, null, doc)
    expect(twHandoffMulti).toContain('border-[4px]')
    expect(twHandoffMulti).toContain('border-[#0000ff]')
    expect(twHandoffMulti).not.toContain('border-[#ff0000]')

    const swiftMulti = generateDevCode(doc, { pageId, nodeIds: [multi.id], platform: 'swiftui', unit: 'pt' })
    expect(swiftMulti).toContain('.stroke(Color(red: 0, green: 0, blue: 1), lineWidth: 4)')
    expect(swiftMulti).toContain('Additional strokes omitted: 2 Color(red: 1, green: 0, blue: 0)')

    const composeMulti = generateDevCode(doc, { pageId, nodeIds: [multi.id], platform: 'compose', unit: 'dp' })
    expect(composeMulti).toContain('.border(4.dp, Color(0xFF0000FF), RectangleShape)')
    expect(composeMulti).toContain('Additional borders omitted: 2.dp Color(0xFFFF0000)')

    // Gradient stroke never leaks #000000 anywhere
    const twGrad = generateDevCode(doc, { pageId, nodeIds: [grad.id], platform: 'tailwind', unit: 'px' })
    expect(twGrad).not.toContain('border-[#000000]')
    expect(twGrad).toContain('[border-image:linear-gradient(')
    expect(twGrad).toContain('#ff0000')
    expect(twGrad).toContain('#00ff00')

    const twHandoffGrad = tailwindClassesForNode(grad, false, null, doc)
    expect(twHandoffGrad).not.toContain('border-[#000000]')
    expect(twHandoffGrad).toContain('[border-image:linear-gradient(')

    const swiftGrad = generateDevCode(doc, { pageId, nodeIds: [grad.id], platform: 'swiftui', unit: 'pt' })
    expect(swiftGrad).not.toContain('Color(red: 0, green: 0, blue: 0)')
    expect(swiftGrad).toContain('.stroke(LinearGradient(stops:')

    const composeGrad = generateDevCode(doc, { pageId, nodeIds: [grad.id], platform: 'compose', unit: 'dp' })
    expect(composeGrad).not.toContain('Color(0xFF000000)')
    expect(composeGrad).toContain('brush = Brush.linearGradient(')
  })

  test('5. Compose Text emits fontFamily and single-side drawBehind uses dynamic size.width/size.height', () => {
    const doc = blank('Compose Font & Side Border #7424')
    doc.schemaVersion = 38
    doc.fonts = { mono: { family: 'JetBrains Mono', data: '' } }

    const label = node('text', 0, 0, 200, 28)
    label.name = 'CodeLabel'
    label.text = 'const x = 42'
    label.fontSize = 14
    label.fills = [paint('#111827')]
    label.textStyle = { ...defaultTextStyle(), fontId: 'mono', weight: 500 }

    const dividerCard = node('frame', 0, 40, 120, 48)
    dividerCard.name = 'FillSideBorder'
    dividerCard.sizing = { ...defaultSizing(), width: 'fill', height: 'hug' }
    dividerCard.strokeWeights = [0, 0, 2, 0]
    dividerCard.strokes = [stroke('#e5e7eb', 2)]

    doc.nodes = { [label.id]: label, [dividerCard.id]: dividerCard }
    doc.pages[0].children = [label.id, dividerCard.id]

    const compose = generateDevCode(doc, {
      pageId: doc.pages[0].id,
      nodeIds: [label.id, dividerCard.id],
      platform: 'compose',
      unit: 'dp',
    })
    expect(compose).toContain('JetBrains Mono')
    expect(compose).toContain('fontFamily = FontFamily.Monospace')
    expect(compose).toContain('Offset(0f, size.height)')
    expect(compose).toContain('Offset(size.width, size.height)')
    expect(compose).not.toContain('120.dp.toPx()')
    expect(compose).not.toContain('48.dp.toPx()')
  })
})

describe('#7423 Dev Mode ancestor scale & top-bar unit sync across platforms, DevInspector, and quick-copy', () => {
  function makeScaledGroupDoc() {
    const doc = blank('Scaled Ancestor #7423')
    const group = node('group', 0, 0, 100, 50)
    group.name = '2x Scaled Group'
    group.transform = [2, 0, 0, 2, 80, 80]

    const card = node('rectangle', 0, 0, 100, 50)
    card.name = 'Scaled Card'
    card.radii = [8, 8, 8, 8]
    card.fills = [paint('#3b82f6')]
    card.strokes = [stroke('#1d4ed8', 2)]
    group.children = [card.id]

    doc.nodes = { [group.id]: group, [card.id]: card }
    doc.pages[0].children = [group.id]
    return { doc, group, card, pageId: doc.pages[0].id }
  }

  test('applies 2x ancestor scale consistently across CSS, SCSS, Tailwind, React+Tailwind, SwiftUI, Compose, Tailwind HTML, and clipboard quick-copy without double-scaling parent+child', async () => {
    const { doc, group, card, pageId } = makeScaledGroupDoc()

    const cssPx = generateDevCode(doc, { pageId, nodeIds: [card.id], platform: 'css', unit: 'px' })
    expect(cssPx).toContain('width:200px')
    expect(cssPx).toContain('height:100px')
    expect(cssPx).toContain('border-radius:16px')

    const scssRem = generateDevCode(doc, { pageId, nodeIds: [card.id], platform: 'scss', unit: 'rem' })
    expect(scssRem).toContain('width:12.5rem')
    expect(scssRem).toContain('height:6.25rem')
    expect(scssRem).toContain('border-radius:1rem')

    const tw = generateDevCode(doc, { pageId, nodeIds: [card.id], platform: 'tailwind', unit: 'px' })
    expect(tw).toContain('w-50')
    expect(tw).toContain('h-25')
    expect(tw).toContain('rounded-2xl')
    expect(tw).not.toContain('w-25 ')

    const swift = generateDevCode(doc, { pageId, nodeIds: [card.id], platform: 'swiftui', unit: 'pt' })
    expect(swift).toContain('.frame(width: 200, height: 100)')
    expect(swift).toContain('cornerRadius: 16')

    const compose = generateDevCode(doc, { pageId, nodeIds: [card.id], platform: 'compose', unit: 'dp' })
    expect(compose).toContain('.size(width = 200.dp, height = 100.dp)')
    expect(compose).toContain('RoundedCornerShape(16.dp)')

    const twHtml = exportDesignTailwindHtml(doc, { pageId, nodeIds: [card.id] })
    expect(twHtml.classesByNode[card.id]).toContain('w-[200px]')
    expect(twHtml.classesByNode[card.id]).toContain('h-[100px]')
    expect(twHtml.classesByNode[card.id]).toContain('rounded-2xl')

    // Selecting the scaled group itself must NOT double-scale the child to 400x200.
    const groupCompose = generateDevCode(doc, { pageId, nodeIds: [group.id], platform: 'compose', unit: 'dp' })
    expect(groupCompose).not.toContain('width = 400.dp')

    // Quick-copy clipboard formats preserve 2x ancestor scale too.
    const writes: string[] = []
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      clipboard: {
        write: async (payload: { text?: string }) => {
          writes.push(payload.text ?? '')
          return { status: 'ok' as const }
        },
      },
    }
    const ed = new Editor(doc)
    editors.push(ed)
    ed.select([card.id])
    await copySelectionAsset(ed, 'tailwind')
    expect(writes.at(-1)).toContain('w-[200px]')
    await copySelectionAsset(ed, 'swiftui')
    expect(writes.at(-1)).toContain('.frame(width: 200, height: 100)')
    await copySelectionAsset(ed, 'compose')
    expect(writes.at(-1)).toContain('.size(width = 200.dp, height = 100.dp)')
  })

  test('DevInspector clicking Generate CSS preserves 2x ancestor scale and syncs with top-bar rem unit without jumping back to 100px', async () => {
    const { doc, card, pageId } = makeScaledGroupDoc()
    devUnitPreference.set('rem')
    const ed = new Editor(doc)
    editors.push(ed)
    ed.select([card.id])
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)

    await act(async () => {
      root?.render(<DevInspector editor={ed} document={ed.state.doc} page={pageId} selection={[card.id]} locale="en" />)
    })

    const boxModel = document.querySelector<HTMLElement>('[data-testid="dev-box-model"]')
    expect(boxModel?.getAttribute('data-width')).toBe('12.5')
    const initialCss = document.querySelector('[data-testid="dev-generated-code"]')?.textContent ?? ''
    expect(initialCss).toContain('width:12.5rem')
    expect(initialCss).toContain('height:6.25rem')
    expect(initialCss).toContain('border-radius:1rem')

    // Clicking "Generate CSS" must keep identical 2x-scaled rem CSS (never shrink to 100px).
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="dev-generate-code"]')?.click()
    })
    const manualCss = document.querySelector('[data-testid="dev-generated-code"]')?.textContent ?? ''
    expect(manualCss).toContain('width:12.5rem')
    expect(manualCss).toContain('height:6.25rem')
    expect(manualCss).not.toContain('100px')

    // Switching top-bar Dev Mode unit to px updates code output to 200x100px.
    await act(async () => { devUnitPreference.set('px') })
    const pxCss = document.querySelector('[data-testid="dev-generated-code"]')?.textContent ?? ''
    expect(pxCss).toContain('width:200px')
    expect(pxCss).toContain('height:100px')

    // Switching language to Compose shows 200.dp x 100.dp and RoundedCornerShape(16.dp).
    await chooseSelectOption('[data-testid="dev-code-lang"]', 'compose')
    const composeOut = document.querySelector('[data-testid="dev-generated-code"]')?.textContent ?? ''
    expect(composeOut).toContain('.size(width = 200.dp, height = 100.dp)')
    expect(composeOut).toContain('RoundedCornerShape(16.dp)')
  })
})

describe('#7420 Dev Mode Compose BlendMode Compose UI 1.9+ compatibility diagnostic', () => {
  test('surfaces Compose UI 1.9+ warning in generated code, helper, and DevInspector UI (en & zh-CN), and hides it for normal blend', async () => {
    const doc = blank('Compose BlendMode #7420')
    const mulRect = node('rectangle', 0, 0, 60, 60)
    mulRect.name = 'MultiplyRect'
    mulRect.blend = 'multiply'
    mulRect.fills = [paint('#f59e0b')]
    const normalRect = node('rectangle', 80, 0, 60, 60)
    normalRect.name = 'NormalRect'
    normalRect.blend = 'normal'
    normalRect.fills = [paint('#10b981')]
    doc.nodes = { [mulRect.id]: mulRect, [normalRect.id]: normalRect }
    doc.pages[0].children = [mulRect.id, normalRect.id]
    const pageId = doc.pages[0].id

    const mulCode = generateDevCode(doc, { pageId, nodeIds: [mulRect.id], platform: 'compose', unit: 'dp' })
    expect(mulCode).toContain('.graphicsLayer(blendMode = BlendMode.Multiply)')
    expect(mulCode).toContain('Compose UI 1.9+')
    expect(devCodeCompatibilityWarnings('compose', mulCode)).toEqual([
      {
        id: 'compose-ui-1.9-blend-mode',
        minVersion: 'Compose UI 1.9+',
        api: 'graphicsLayer(blendMode = BlendMode.*)',
      },
    ])

    const normalCode = generateDevCode(doc, { pageId, nodeIds: [normalRect.id], platform: 'compose', unit: 'dp' })
    expect(normalCode).not.toContain('Compose UI 1.9+')
    expect(devCodeCompatibilityWarnings('compose', normalCode)).toEqual([])

    const ed = new Editor(doc)
    editors.push(ed)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)

    await act(async () => {
      root?.render(<DevInspector editor={ed} document={ed.state.doc} page={pageId} selection={[mulRect.id]} locale="zh-CN" syntax="compose" />)
    })
    const zhNotice = document.querySelector<HTMLElement>('[data-testid="dev-code-compat-notice"]')
    expect(zhNotice).not.toBeNull()
    expect(zhNotice?.getAttribute('data-min-version')).toBe('Compose UI 1.9+')
    expect(zhNotice?.textContent).toContain('Compose UI 1.9+')
    expect(zhNotice?.textContent).toContain('1.7')

    await act(async () => {
      root?.render(<DevInspector editor={ed} document={ed.state.doc} page={pageId} selection={[mulRect.id]} locale="en" syntax="compose" />)
    })
    const enNotice = document.querySelector<HTMLElement>('[data-testid="dev-code-compat-notice"]')
    expect(enNotice?.textContent).toContain('Compose UI 1.9+')

    await act(async () => {
      root?.render(<DevInspector editor={ed} document={ed.state.doc} page={pageId} selection={[normalRect.id]} locale="en" syntax="compose" />)
    })
    expect(document.querySelector('[data-testid="dev-code-compat-notice"]')).toBeNull()
  })
})

describe('#7441 Editable SVG text roundtrip for baselineOffset (Schema 43) and run.variations/features (Schema 38)', () => {
  test('exports visual baseline-shift for run.baselineOffset and re-imports cleanly as valid Schema 43 document loadable by real WASM Editor', async () => {
    await ensureKernelLayoutEngine()
    const doc = blank('Editable SVG Baseline #7441')
    doc.schemaVersion = 43
    const formula = node('text', 20, 20, 180, 48)
    formula.name = 'Formula'
    formula.text = 'E=mc2H2O'
    formula.fontSize = 20
    formula.fills = [paint('#111827')]
    formula.textStyle = { ...defaultTextStyle() }
    formula.textRuns = [
      { start: 0, end: 4 },
      { start: 4, end: 5, fontSize: 12, baselineOffset: 6 },
      { start: 5, end: 6 },
      { start: 6, end: 7, fontSize: 12, baselineOffset: -4 },
      { start: 7, end: 8 },
    ]
    doc.nodes[formula.id] = formula
    doc.pages[0].children = [formula.id]

    const { source } = svgSource(doc, doc.pages[0].id, { kind: 'page' }, 1, undefined, 'editable')
    expect(source).toContain('baseline-shift="6px"')
    expect(source).toContain('baseline-shift="-4px"')

    const imported = importSvg(source)
    expect(imported.document.schemaVersion).toBeGreaterThanOrEqual(43)
    const validated = validateDocument(imported.document)
    const ed = new Editor(validated)
    editors.push(ed)
    const reimportedText = Object.values(ed.state.doc.nodes).find(n => n.kind === 'text')
    expect(reimportedText?.text).toBe('E=mc2H2O')
    expect(reimportedText?.textRuns?.find(r => r.start === 4)?.baselineOffset).toBe(6)
    expect(reimportedText?.textRuns?.find(r => r.start === 6)?.baselineOffset).toBe(-4)
  })

  test('fails closed on run.variations and run.features during editable SVG export and rejects crafted SVG metadata', async () => {
    await ensureKernelLayoutEngine()
    const varDoc = blank('Run Variations #7441')
    varDoc.schemaVersion = 38
    const varText = node('text', 0, 0, 160, 40)
    varText.text = 'Variable Axis'
    varText.fontSize = 20
    varText.fills = [paint('#111827')]
    varText.textRuns = [{ start: 0, end: 8, variations: [{ tag: 'wdth', value: 75 }] }]
    varDoc.nodes[varText.id] = varText
    varDoc.pages[0].children = [varText.id]
    expect(() => svgSource(varDoc, varDoc.pages[0].id, { kind: 'page' }, 1, undefined, 'editable'))
      .toThrow(/OpenType overrides/i)

    const featDoc = blank('Run Features #7441')
    const featText = node('text', 0, 0, 160, 40)
    featText.text = 'Ligature'
    featText.fontSize = 20
    featText.fills = [paint('#111827')]
    featText.textRuns = [{ start: 0, end: 8, features: ['smcp'] }]
    featDoc.nodes[featText.id] = featText
    featDoc.pages[0].children = [featText.id]
    expect(() => svgSource(featDoc, featDoc.pages[0].id, { kind: 'page' }, 1, undefined, 'editable'))
      .toThrow(/OpenType overrides/i)

    // Crafted SVG containing run.variations in data-text-model must also be rejected on re-import.
    const crafted = document.createElementNS('http://www.w3.org/2000/svg', 'text')
    crafted.setAttribute('data-editable-text', '1')
    crafted.setAttribute('data-text-model', JSON.stringify({
      text: 'Axis',
      fontSize: 16,
      textStyle: defaultTextStyle(),
      textRuns: [{ start: 0, end: 4, variations: [{ tag: 'wdth', value: 75 }] }],
      width: 80,
      height: 24,
    }))
    crafted.textContent = 'Axis'
    expect(() => readEditableSvgText(crafted, node('text'), {}, () => {})).toThrow(/OpenType overrides/i)
  })
})

describe('#7438 Timeline animation export fidelity (SVG SMIL, CSS @keyframes, Lottie JSON)', () => {
  test('SVG SMIL preserves rotationTurns 360°, unwrapped >180° rotation, stroke-width animation, multiline text styling, and reports unsupported features', () => {
    const doc = blank('Anim SMIL #7438')
    doc.fonts = { inter: { family: 'Inter', data: '' } }

    const spinner = node('rectangle', 20, 20, 80, 80)
    spinner.name = 'SpinnerRect'
    spinner.fills = [paint('#3b82f6')]
    spinner.strokes = [stroke('#1d4ed8', 2)]
    spinner.radii = [4, 4, 4, 4]
    spinner.effects = [{ ...effect('shadow'), x: 0, y: 4, radius: 8, color: '#000000', opacity: 0.4 }]

    const sweep = node('rectangle', 140, 20, 80, 80)
    sweep.name = 'Sweep270'
    sweep.fills = [paint('#10b981')]

    const label = node('text', 20, 140, 200, 64)
    label.name = 'AnimText'
    label.text = 'Line 1\nLine 2'
    label.fontSize = 24
    label.fills = [paint('#ef4444')]
    label.textStyle = {
      ...defaultTextStyle(),
      fontId: 'inter',
      weight: 700,
      italic: true,
      align: 'center',
      letterSpacing: 1.5,
      lineHeightPixels: 30,
    }

    doc.nodes = { [spinner.id]: spinner, [sweep.id]: sweep, [label.id]: label }
    doc.pages[0].children = [spinner.id, sweep.id, label.id]

    const clip = createClip(doc, doc.pages[0].id, [spinner.id, sweep.id, label.id], false)
    clip.durationMs = 1000

    // SpinnerRect: 360° via rotationTurns: 1 + animated stroke-width 2 -> 10 + animated corner radii 4 -> 20
    const spinnerTrack = clip.tracks.find(t => t.nodeId === spinner.id)
    expect(spinnerTrack).toBeDefined()
    if (!spinnerTrack) return
    const spinnerStart = pose(spinner)
    const spinnerEnd = pose(spinner)
    spinnerEnd.strokes = [stroke('#1d4ed8', 10)]
    spinnerEnd.radii = [20, 20, 20, 20]
    spinnerTrack.keyframes = [
      { timeMs: 0, value: spinnerStart, easing: linear },
      { timeMs: 1000, value: spinnerEnd, easing: linear },
    ]
    delete spinnerTrack.authoredKeyframes
    spinnerTrack.rotationTurns = 1

    // Sweep270: 0° -> 270° via rotation property track (must not flip to -90°)
    const sweepTrack = clip.tracks.find(t => t.nodeId === sweep.id)
    expect(sweepTrack).toBeDefined()
    if (!sweepTrack) return
    sweepTrack.keyframes = [
      { timeMs: 0, value: pose(sweep), easing: linear },
      { timeMs: 1000, value: pose(sweep), easing: linear },
    ]
    delete sweepTrack.authoredKeyframes
    sweepTrack.properties = {
      rotation: [
        { timeMs: 0, value: 0, easing: linear },
        { timeMs: 1000, value: 270, easing: linear },
      ],
    }

    clip.motion = {
      pathTrims: [{ nodeId: spinner.id, start: [], end: [{ timeMs: 0, value: 0, easing: linear }, { timeMs: 1000, value: 1, easing: linear }] }],
      textAnimations: [{ nodeId: label.id, effects: [{ property: 'opacity', unit: 'character', amount: 1, durationMs: 300, staggerMs: 40, reverse: false, exit: false, easing: linear }] }],
    }

    const smil = exportAnimationSvgSmil(doc, clip)
    expect(smil.svg).toContain('type="rotate"')
    expect(smil.svg).toContain('values="0 0 0;360 0 0"')
    expect(smil.svg).toContain('values="0 0 0;270 0 0"')
    expect(smil.svg).not.toContain('values="0 0 0;-90 0 0"')
    expect(smil.svg).toContain('attributeName="stroke-width"')
    expect(smil.svg).toContain('values="2;10"')
    expect(smil.svg).toContain('font-family="Inter"')
    expect(smil.svg).toContain('font-weight="700"')
    expect(smil.svg).toContain('font-style="italic"')
    expect(smil.svg).toContain('text-anchor="middle"')
    expect(smil.svg).toContain('letter-spacing="1.5"')
    expect(smil.svg).toContain('<tspan x="100" y="24">Line 1</tspan><tspan x="100" y="54">Line 2</tspan>')
    expect(smil.svg).not.toContain('Line 1\nLine 2')
    expect(smil.warnings.some(w => /effects/i.test(w))).toBe(true)
    expect(smil.warnings.some(w => /radii/i.test(w))).toBe(true)
    expect(smil.warnings.some(w => /pathTrims/i.test(w))).toBe(true)
    expect(smil.warnings.some(w => /textAnimations/i.test(w))).toBe(true)
  })

  test('CSS @keyframes emits border-radius: 50% for ellipses, -webkit-text-stroke for text, dashed borders, and pathTrims/textAnimations warnings', () => {
    const doc = blank('Anim CSS #7438')
    const ellipse = node('ellipse', 0, 0, 80, 80)
    ellipse.name = 'AnimEllipse'
    ellipse.fills = [paint('#10b981')]
    ellipse.strokes = [{ ...stroke('#065f46', 2), dash: '6 4' }]

    const label = node('text', 100, 0, 140, 32)
    label.name = 'AnimText'
    label.text = 'Outlined'
    label.fontSize = 24
    label.fills = [paint('#ef4444')]
    label.strokes = [stroke('#000000', 2)]

    doc.nodes = { [ellipse.id]: ellipse, [label.id]: label }
    doc.pages[0].children = [ellipse.id, label.id]
    const clip = createClip(doc, doc.pages[0].id, [ellipse.id, label.id], false)
    clip.durationMs = 1000
    clip.motion = {
      pathTrims: [{ nodeId: ellipse.id, start: [], end: [{ timeMs: 0, value: 0, easing: linear }] }],
      textAnimations: [{ nodeId: label.id, effects: [{ property: 'opacity', unit: 'word', amount: 1, durationMs: 300, staggerMs: 40, reverse: false, exit: false, easing: linear }] }],
    }

    const cssOut = exportAnimationCss(doc, clip)
    expect(cssOut.css).toContain('border-radius: 50%;')
    expect(cssOut.css).toContain('border: 2px dashed rgb(6, 95, 70);')
    expect(cssOut.css).toContain('-webkit-text-stroke: 2px rgb(0, 0, 0);')
    expect(cssOut.css).not.toContain('border: 2px solid rgb(0, 0, 0);')
    expect(cssOut.warnings.some(w => /pathTrims/i.test(w))).toBe(true)
    expect(cssOut.warnings.some(w => /textAnimations/i.test(w))).toBe(true)
  })

  test('Lottie JSON text layer animates fill-only opacity changes and warns on text color animation, text strokes, pathTrims, and textAnimations', () => {
    const doc = blank('Anim Lottie Text #7438')
    const label = node('text', 20, 20, 180, 40)
    label.name = 'AnimText'
    label.text = 'ColorFade'
    label.fontSize = 24
    label.opacity = 1
    label.fills = [{ ...paint('#ef4444'), opacity: 1 }]
    label.strokes = [stroke('#000000', 2)]
    doc.nodes[label.id] = label
    doc.pages[0].children = [label.id]

    const clip = createClip(doc, doc.pages[0].id, [label.id], false)
    clip.durationMs = 1000
    recordPropertyKeyframe(doc, clip, [label.id], 'fills', 0, linear)
    label.fills = [{ ...paint('#22c55e'), opacity: 0.2 }]
    recordPropertyKeyframe(doc, clip, [label.id], 'fills', 1000, linear)
    clip.motion = {
      pathTrims: [{ nodeId: label.id, start: [], end: [{ timeMs: 0, value: 0, easing: linear }] }],
      textAnimations: [{ nodeId: label.id, effects: [{ property: 'y', unit: 'character', amount: 12, durationMs: 300, staggerMs: 40, reverse: false, exit: false, easing: linear }] }],
    }

    const out = exportAnimationLottieJson(doc, clip, { fps: 60 })
    const textLayer = out.lottie.layers.find(layer => layer.ty === 5)
    expect(textLayer).toBeDefined()
    expect(textLayer?.ks.o.a).toBe(1)
    if (textLayer?.ks.o.a === 1) {
      expect(textLayer.ks.o.k[0].s[0]).toBeCloseTo(100, 2)
      expect(textLayer.ks.o.k[textLayer.ks.o.k.length - 1].s[0]).toBeCloseTo(20, 2)
    }
    expect(out.warnings.some(w => /text fill color/i.test(w))).toBe(true)
    expect(out.warnings.some(w => /Text strokes/i.test(w))).toBe(true)
    expect(out.warnings.some(w => /Path trim/i.test(w))).toBe(true)
    expect(out.warnings.some(w => /textAnimations/i.test(w))).toBe(true)
  })
})
