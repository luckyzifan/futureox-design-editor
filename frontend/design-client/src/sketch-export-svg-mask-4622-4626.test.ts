import { describe, expect, test } from 'vitest'
import { importSvg } from './import-svg'
import { blank, node } from './model'
import { emptySystem } from './design-system'
import { selectedSketchDocument } from './sketch-selection-export'

describe('PR-E TS regressions (#4622, #4626)', () => {
  test('#4622 selectedSketchDocument preserves slice export and modern layout bindings', () => {
    const doc = blank()
    doc.schemaVersion = 10
    const slice = node('slice', 10, 20, 80, 80)
    slice.name = 'Slice_Trim_GrpOnly'
    doc.nodes[slice.id] = slice
    doc.pages[0].children.push(slice.id)
    const system = emptySystem()
    system.sketchContainers = {
      nodeMetadata: {
        [slice.id]: {
          bindings: {
            sketchExportLayerOptions: '1',
            sketchExportIncludedLayerIds: '["id-a"]',
            exportGroupContentsOnly: 'true',
            sliceBackgroundColor: '#ffcc00',
            sketchModernLayout: '{"horizontalSizing":2}',
            sketchModernLayoutModeled: '["horizontalSizing"]',
            sketchLegacyConstraints: '{"mask":45}',
          },
        },
      },
    }
    doc.designSystem = system

    const projected = selectedSketchDocument(doc, [slice.id], 'Slice Selection')
    const projectedMeta = (projected.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: Record<string, string> }> | undefined)?.[slice.id]?.bindings
    expect(projectedMeta?.sketchExportLayerOptions).toBe('1')
    expect(projectedMeta?.sketchExportIncludedLayerIds).toBe('["id-a"]')
    expect(projectedMeta?.exportGroupContentsOnly).toBe('true')
    expect(projectedMeta?.sliceBackgroundColor).toBe('#ffcc00')
    expect(projectedMeta?.sketchModernLayout).toBe('{"horizontalSizing":2}')
    expect(projectedMeta?.sketchModernLayoutModeled).toBe('["horizontalSizing"]')
    expect(projectedMeta?.sketchLegacyConstraints).toBe('{"mask":45}')
  })

  test('#4626 Sketch SVG <mask fill="white"> imports as alpha mask while luminance masks stay luminance', () => {
    const sketchMaskSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="120" height="120" viewBox="0 0 120 120">
        <defs>
          <circle id="path-2" cx="60" cy="60" r="50"></circle>
        </defs>
        <mask id="mask-3" fill="white">
          <use xlink:href="#path-2"></use>
        </mask>
        <rect id="MaskedRect" fill="#10B981" mask="url(#mask-3)" x="0" y="0" width="120" height="120"></rect>
      </svg>
    `
    const result = importSvg(sketchMaskSvg)
    const masks = Object.values(result.document.nodes).filter((n) => n.mask)
    expect(masks.length).toBe(1)
    expect(masks[0].maskType).toBe('alpha')

    const explicitLumSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">
        <mask id="m" style="mask-type:luminance">
          <rect width="120" height="120" fill="#ffffff"/>
        </mask>
        <rect width="120" height="120" fill="#10B981" mask="url(#m)"/>
      </svg>
    `
    const explicitLum = importSvg(explicitLumSvg)
    const explicitMasks = Object.values(explicitLum.document.nodes).filter((n) => n.mask)
    expect(explicitMasks[0].maskType).toBe('luminance')

    const nonWhiteSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">
        <mask id="m2">
          <rect width="120" height="120" fill="#808080"/>
        </mask>
        <rect width="120" height="120" fill="#10B981" mask="url(#m2)"/>
      </svg>
    `
    const nonWhite = importSvg(nonWhiteSvg)
    const nonWhiteMasks = Object.values(nonWhite.document.nodes).filter((n) => n.mask)
    expect(nonWhiteMasks[0].maskType).toBe('luminance')
  })
})
