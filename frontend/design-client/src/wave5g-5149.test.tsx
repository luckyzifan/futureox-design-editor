// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest'
import { initializePicking } from './kernel/picking'
import {
  color_controls_uniforms,
  glass_field_program,
  glass_geometry_field,
  VectorEngine,
} from './generated/design-kernel/design_kernel'
import { blank, defaultColorControls, effect, node, paint, type DesignDocument } from './model'

beforeAll(async () => {
  await initializePicking()
})

function renderRgba(doc: DesignDocument, width: number, height: number, rasterProfile: 'analytic' | 'figma' = 'analytic'): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(
      JSON.stringify({
        pageId: doc.pages[0].id,
        width,
        height,
        view: { x: 0, y: 0, zoom: 1 },
        transparent: true,
        rasterProfile,
      }),
    )
  } finally {
    engine.free()
  }
}

function pixelAt(rgba: Uint8Array, width: number, x: number, y: number): [number, number, number, number] {
  const i = (y * width + x) * 4
  return [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
}

function sketchClearGlass(overrides: Partial<ReturnType<typeof effect>> = {}) {
  const fx = effect('glass')
  fx.radius = 0
  fx.sketchBackdrop = true
  fx.glass = {
    depth: 10,
    refraction: 0.85,
    dispersion: 0.15,
    lightAngle: 45,
    lightIntensity: 0.6,
    material: 'clear',
  }
  return Object.assign(fx, overrides)
}

describe('Wave 5G (#5149): Sketch Liquid Glass, Container Isolation, Display P3 Tone & CPU/Preview Parity', () => {
  it('1. WebGPU GlassFieldProgram disables straight-edge axis folding for Sketch Liquid Glass while keeping Figma folding', () => {
    const basis = JSON.stringify({ x: 0, y: 0, w: 300, h: 100 })
    const shape = JSON.stringify({ size: [300, 100], radius: 24 })
    const matrix = new Float64Array([1, 0, 0, 1, 0, 0])

    const sketchFx = sketchClearGlass()
    const sketchProgram = glass_field_program(basis, basis, matrix, shape, JSON.stringify(sketchFx), -1)
    expect(sketchProgram).toBeUndefined()

    // Negative control: identical Figma glass (material unset) still uses axis folding.
    const figmaFx = effect('glass')
    figmaFx.radius = 4
    figmaFx.glass = { depth: 10, refraction: 0.85, dispersion: 0.15, lightAngle: 45, lightIntensity: 0.6 }
    const figmaProgram = glass_field_program(basis, basis, matrix, shape, JSON.stringify(figmaFx), -1)
    expect(figmaProgram).toBeDefined()
    figmaProgram?.free()

    // Exact field along top straight edge (y=4) is radially symmetric left vs right (no right-half collapse).
    const field = glass_geometry_field(basis, matrix, shape, JSON.stringify(sketchFx), -1, false, basis)
    const leftDx = field[(4 * 300 + 80) * 4]
    const rightDx = field[(4 * 300 + 219) * 4]
    expect(Math.abs(leftDx)).toBeGreaterThan(1)
    expect(rightDx).toBeCloseTo(-leftDx, 2)
  })

  it('2a. Sketch blend="normal" groups, frames, and symbol instances pass backdrop through to child Liquid Glass', () => {
    const build = (containerKind: 'group' | 'frame' | 'instance', blend: 'normal' | 'pass-through') => {
      const doc = blank(`Sketch ${containerKind} ${blend}`)
      doc.schemaVersion = 38
      const bgRed = node('rectangle', 0, 0, 100, 120)
      bgRed.fills = [paint('#ff0000', 'solid')]
      const bgBlue = node('rectangle', 100, 0, 100, 120)
      bgBlue.fills = [paint('#0000ff', 'solid')]
      doc.nodes[bgRed.id] = bgRed
      doc.nodes[bgBlue.id] = bgBlue

      const lens = node('rectangle', 0, 0, 100, 80)
      lens.fills = []
      lens.radii = [16, 16, 16, 16]
      const fx = sketchClearGlass({ radius: 6 })
      lens.effects = [fx]

      if (containerKind === 'instance') {
        const master = node('frame', 0, 200, 100, 80)
        master.fills = []
        master.blend = blend
        master.component = { variants: {}, properties: {} }
        master.children = [lens.id]
        const inst = node('frame', 50, 20, 100, 80)
        inst.fills = []
        inst.blend = blend
        inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
        doc.nodes[lens.id] = lens
        doc.nodes[master.id] = master
        doc.nodes[inst.id] = inst
        doc.pages[0].children = [bgRed.id, bgBlue.id, master.id, inst.id]
      } else {
        const container = node(containerKind, 50, 20, 100, 80)
        container.fills = []
        container.blend = blend
        container.children = [lens.id]
        doc.nodes[lens.id] = lens
        doc.nodes[container.id] = container
        doc.pages[0].children = [bgRed.id, bgBlue.id, container.id]
      }
      return doc
    }

    for (const kind of ['group', 'frame', 'instance'] as const) {
      const normalPx = renderRgba(build(kind, 'normal'), 200, 120)
      const passPx = renderRgba(build(kind, 'pass-through'), 200, 120)
      // At the red/blue seam (x=100, y=60), frosted Sketch Liquid Glass must mix red & blue identically!
      const seamNormal = pixelAt(normalPx, 200, 100, 60)
      const seamPass = pixelAt(passPx, 200, 100, 60)
      expect(seamNormal[0]).toBeGreaterThan(80)
      expect(seamNormal[2]).toBeGreaterThan(80)
      expect(seamNormal).toEqual(seamPass)
    }
  })

  it('2b. Group-level Sketch Liquid Glass fuses child silhouettes instead of rendering 0 pixels', () => {
    const doc = blank('Group Liquid Glass Silhouette')
    doc.schemaVersion = 38
    const bgRed = node('rectangle', 0, 0, 100, 120)
    bgRed.fills = [paint('#ff0000', 'solid')]
    const bgBlue = node('rectangle', 100, 0, 100, 120)
    bgBlue.fills = [paint('#0000ff', 'solid')]

    const childA = node('rectangle', 0, 0, 70, 60)
    childA.fills = []
    childA.radii = [12, 12, 12, 12]
    const childB = node('rectangle', 40, 20, 70, 60)
    childB.fills = []
    childB.radii = [12, 12, 12, 12]

    const group = node('group', 45, 20, 110, 80)
    group.children = [childA.id, childB.id]
    group.effects = [sketchClearGlass({ radius: 6 })]

    doc.nodes[bgRed.id] = bgRed
    doc.nodes[bgBlue.id] = bgBlue
    doc.nodes[childA.id] = childA
    doc.nodes[childB.id] = childB
    doc.nodes[group.id] = group
    doc.pages[0].children = [bgRed.id, bgBlue.id, group.id]

    const rgba = renderRgba(doc, 200, 120)
    // Seam inside fused child silhouette (x=100, y=60) MUST be blurred/refracted mix of red & blue, NOT raw blue [0,0,255]!
    const seam = pixelAt(rgba, 200, 100, 60)
    expect(seam[0]).toBeGreaterThan(60)
    expect(seam[2]).toBeGreaterThan(60)
    // Pixel outside the child silhouette (x=10, y=10) remains pure red background.
    const outside = pixelAt(rgba, 200, 10, 10)
    expect(outside[0]).toBe(255)
    expect(outside[2]).toBe(0)
  })

  it('3. Display P3 / managed Sketch Liquid Glass keeps 0.5x brightness + Rec.601 pipeline (no 2x jump)', () => {
    const uniformsP3 = color_controls_uniforms(
      JSON.stringify({ space: 'display-p3', brightness: 0.4, contrast: 1, saturation: 1, hue: 0 }),
      true,
      true,
      true,
    )
    expect(uniformsP3[12]).toBe(0) // Direct encoded Display P3 path
    expect(uniformsP3[14]).toBe(1) // Clamp output
    expect(uniformsP3[15]).toBeCloseTo(0.2, 5) // Sketch brightness * 0.5

    const makeDoc = (displayP3: boolean, bgColor: string) => {
      const doc = blank(displayP3 ? 'P3 Glass' : 'sRGB Glass')
      doc.schemaVersion = 38
      if (displayP3) {
        delete doc.rasterProfile
        doc.colorManagement = {
          documentSpace: 'display-p3',
          compositingSpace: 'display-p3',
          referenceWhiteNits: 203,
          peakLuminanceNits: 203,
        }
      }
      const bg = node('rectangle', 0, 0, 120, 120)
      bg.fills = [paint(bgColor, 'solid')]
      const lens = node('rectangle', 10, 10, 100, 100)
      lens.fills = []
      const fx = sketchClearGlass({ radius: 0 })
      fx.glass = {
        depth: 10,
        refraction: 0,
        dispersion: 0,
        lightAngle: 45,
        lightIntensity: 0,
        material: 'custom',
      }
      fx.colorControls = {
        ...defaultColorControls(),
        space: displayP3 ? 'display-p3' : 'srgb',
        brightness: 0.4,
      }
      lens.effects = [fx]
      doc.nodes[bg.id] = bg
      doc.nodes[lens.id] = lens
      doc.pages[0].children = [bg.id, lens.id]
      return doc
    }

    // On neutral gray (#808080 = 128), sRGB and Display P3 share the exact neutral axis:
    // brightness +0.4 * 0.5 = +0.2 (+51) => ~179 in BOTH spaces (2x bug would produce ~230!).
    const srgbGray = pixelAt(renderRgba(makeDoc(false, '#808080'), 120, 120, 'figma'), 120, 60, 60)
    const p3Gray = pixelAt(renderRgba(makeDoc(true, '#808080'), 120, 120, 'figma'), 120, 60, 60)
    expect(Math.abs(p3Gray[0] - srgbGray[0])).toBeLessThanOrEqual(1)
    expect(Math.abs(p3Gray[1] - srgbGray[1])).toBeLessThanOrEqual(1)
    expect(Math.abs(p3Gray[2] - srgbGray[2])).toBeLessThanOrEqual(1)
    expect(p3Gray[0]).toBeGreaterThanOrEqual(177)
    expect(p3Gray[0]).toBeLessThanOrEqual(182)

    // On #406080, Display P3 stays near [124, 148, 180] (no +43..+54 2x jump to [159, 200, 234]).
    const srgbBlue = pixelAt(renderRgba(makeDoc(false, '#406080'), 120, 120, 'figma'), 120, 60, 60)
    const p3Blue = pixelAt(renderRgba(makeDoc(true, '#406080'), 120, 120, 'figma'), 120, 60, 60)
    expect(p3Blue[0]).toBeLessThan(130)
    expect(Math.abs(p3Blue[1] - srgbBlue[1])).toBeLessThanOrEqual(3)
    expect(Math.abs(p3Blue[2] - srgbBlue[2])).toBeLessThanOrEqual(3)
  })

  it('4. CPU Sketch Clear glass (radius=0) stays sharp with zero blur, and non-rect frosted glass uses full sigma (not halved)', () => {
    const buildSplit = (kind: 'rectangle' | 'ellipse', radius: number) => {
      const doc = blank(`CPU Glass ${kind} r=${radius}`)
      doc.schemaVersion = 38
      const bgRed = node('rectangle', 0, 0, 100, 120)
      bgRed.fills = [paint('#ff0000', 'solid')]
      const bgBlue = node('rectangle', 100, 0, 100, 120)
      bgBlue.fills = [paint('#0000ff', 'solid')]
      const lens = node(kind, 10, 10, 180, 100)
      lens.fills = []
      const fx = sketchClearGlass({ radius })
      fx.glass = {
        depth: 4,
        refraction: 0,
        dispersion: 0,
        lightAngle: 45,
        lightIntensity: 0,
        material: radius === 0 ? 'clear' : 'custom',
      }
      lens.effects = [fx]
      doc.nodes[bgRed.id] = bgRed
      doc.nodes[bgBlue.id] = bgBlue
      doc.nodes[lens.id] = lens
      doc.pages[0].children = [bgRed.id, bgBlue.id, lens.id]
      return doc
    }

    // Clear glass (radius=0) at exact seam boundary (x=99 red, x=100 blue) stays razor sharp (no 0.5px blur).
    const clearRgba = renderRgba(buildSplit('rectangle', 0), 200, 120)
    expect(pixelAt(clearRgba, 200, 99, 60)).toEqual([255, 0, 0, 255])
    expect(pixelAt(clearRgba, 200, 100, 60)).toEqual([0, 0, 255, 255])

    // Non-rect (ellipse) frosted glass with radius=8 matches rounded rect frosted sigma=8 at x=108 (8px from seam).
    const rectFrost = renderRgba(buildSplit('rectangle', 8), 200, 120)
    const ellipseFrost = renderRgba(buildSplit('ellipse', 8), 200, 120)
    const rectAt8 = pixelAt(rectFrost, 200, 108, 60)
    const ellipseAt8 = pixelAt(ellipseFrost, 200, 108, 60)
    // At 1*sigma (8px from seam), Gaussian CDF gives ~16% red bleed (~40/255). Halved sigma=4 would be <6/255!
    expect(ellipseAt8[0]).toBeGreaterThan(25)
    expect(Math.abs(ellipseAt8[0] - rectAt8[0])).toBeLessThanOrEqual(3)
  })
})
