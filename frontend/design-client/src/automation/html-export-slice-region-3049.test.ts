import { describe, expect, it } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { blank, node, paint } from '../model'
import { codeExportZip, formatHtmlCssSnippet } from '../html-handoff'
import { setSliceExportGroupContentsOnly } from '../export-metadata'
import { exportDesignCode } from './export'

// Regression fixture for #3049. A Sketch slice is a non-visual region marker,
// not a layer container: the blue block inside its bounds is an authored page
// layer, and selecting the slice must export that captured content.
function issueDocument() {
  const document = blank('Slice export')
  document.schemaVersion = 38
  const artboard = node('frame', 0, 0, 400, 300)
  artboard.name = 'Sketch artboard'
  artboard.fills = [paint('#ffffff')]
  const slice = node('slice', 100, 80, 240, 160)
  slice.name = 'Blue block slice'
  const block = node('rectangle', 120, 100, 200, 120)
  block.name = 'Blue block'
  block.fills = [paint('#1f6feb')]
  // This sibling is inside the artboard but outside the slice region; it must
  // be pruned before HTML/CSS/manifest serialization, not merely clipped by CSS.
  const outside = node('rectangle', 360, 240, 120, 100)
  outside.name = 'Outside block'
  outside.fills = [paint('#9aa0a6')]
  const outsideText = node('text', 10, 10, 80, 24)
  outsideText.name = 'Outside sibling text'
  outsideText.text = 'Confidential sibling text outside slice'
  outsideText.fills = [paint('#111827')]
  artboard.children = [slice.id, block.id, outside.id, outsideText.id]
  document.nodes = {
    [artboard.id]: artboard,
    [slice.id]: slice,
    [block.id]: block,
    [outside.id]: outside,
    [outsideText.id]: outsideText,
  }
  document.pages[0].children = [artboard.id]
  return { document, artboard, slice, block, outside, outsideText }
}

function ruleFor(css: string, selector: string) {
  const start = css.indexOf(`${selector}{`)
  expect(start).toBeGreaterThanOrEqual(0)
  return css.slice(start, css.indexOf('}', start) + 1)
}

function matrixTranslation(rule: string) {
  const match = /transform:matrix\(([^)]+)\)/.exec(rule)
  expect(match).toBeTruthy()
  const values = match![1].split(',').map(Number)
  return { x: values[4], y: values[5] }
}

describe('HTML export of a Sketch slice emits the captured content (#3049)', () => {
  it('exports the blue block inside the slice region instead of a hidden empty marker', () => {
    const { document, slice, block, outside, outsideText } = issueDocument()
    const result = exportDesignCode(document, { pageId: document.pages[0].id, nodeIds: [slice.id] })

    // The slice region is the scene viewport, in slice-local coordinates.
    expect(result.bounds).toEqual({ x: 100, y: 80, width: 240, height: 160 })
    expect(result.css).toContain('.design-scene{width:240px;height:160px;background:transparent;overflow:hidden}')
    expect(result.css).toContain('.design-scene-content{left:-100px;top:-80px}')

    // The slice marker is not painted or emitted as an empty placeholder.
    expect(result.nodeIdMap[slice.id]).toBeUndefined()
    expect(result.html).not.toContain(`data-node-id="${slice.id}"`)
    expect(result.html).not.toContain('data-node-kind="slice"')
    expect(result.html).toContain(`data-export-slice="${slice.id}"`)

    // The authored blue block keeps its paint and its authored geometry.
    expect(result.html).toContain(`data-node-id="${block.id}"`)
    const blockRule = ruleFor(result.css, result.nodeIdMap[block.id].selector)
    expect(blockRule).toContain('background-color:#1f6feb')
    expect(blockRule).not.toContain('display:none')
    expect(matrixTranslation(blockRule)).toEqual({ x: 120, y: 100 })

    // The block's authored page position, shifted by the scene origin, stays
    // inside the slice viewport (20,20 → 220,140 in a 240×160 scene).
    const sceneOffset = { x: -100, y: -80 }
    const blockOrigin = matrixTranslation(blockRule)
    expect(blockOrigin.x + sceneOffset.x).toBeGreaterThanOrEqual(0)
    expect(blockOrigin.y + sceneOffset.y).toBeGreaterThanOrEqual(0)
    expect(blockOrigin.x + sceneOffset.x + block.width).toBeLessThanOrEqual(result.bounds.width)
    expect(blockOrigin.y + sceneOffset.y + block.height).toBeLessThanOrEqual(result.bounds.height)

    // Non-intersecting siblings inside an overlapping parent container are
    // pruned before serialization so outside text/nodes never leak into HTML/CSS/manifest.
    expect(result.nodeIdMap[outside.id]).toBeUndefined()
    expect(result.nodeIdMap[outsideText.id]).toBeUndefined()
    expect(result.html).not.toContain(`data-node-id="${outside.id}"`)
    expect(result.html).not.toContain(`data-node-id="${outsideText.id}"`)
    expect(result.html).not.toContain('Confidential sibling text outside slice')
    expect(result.css).not.toContain('#9aa0a6')
  })

  it('ships the slice region and captured paint in the HTML package without leaking outside sibling text', () => {
    const { document, slice, block, outside, outsideText } = issueDocument()
    const result = exportDesignCode(document, { pageId: document.pages[0].id, nodeIds: [slice.id] })
    const files = unzipSync(codeExportZip(result))
    const html = strFromU8(files['index.html'])
    const css = strFromU8(files['styles.css'])
    const manifestRaw = strFromU8(files['design-manifest.json'])
    const manifest = JSON.parse(manifestRaw)

    expect(html).toContain(`data-export-slice="${slice.id}"`)
    expect(html).toContain(`data-node-id="${block.id}"`)
    expect(html).not.toContain('data-node-kind="slice"')
    expect(html).not.toContain('Confidential sibling text outside slice')
    expect(html).not.toContain(outside.id)
    expect(html).not.toContain(outsideText.id)
    expect(manifestRaw).not.toContain(outside.id)
    expect(manifestRaw).not.toContain(outsideText.id)
    expect(css).toContain('#1f6feb')
    expect(css).toContain('.design-scene{width:240px;height:160px;background:transparent;overflow:hidden}')
    expect(manifest.bounds).toEqual({ x: 100, y: 80, width: 240, height: 160 })
    expect(manifest.nodeIdMap[block.id]).toBeTruthy()
    expect(manifest.nodeIdMap[slice.id]).toBeUndefined()
    expect(manifest.warnings.map((warning: { code: string }) => warning.code)).toContain('SLICE_EXPORT_REGION')

    // Clipboard/code handoff extracts the scene body; the slice scene attribute
    // must not make it fall back to nesting the whole document.
    const snippet = formatHtmlCssSnippet(result)
    expect(snippet).toContain('<main class="design-scene">')
    expect(snippet).not.toContain('<!doctype html>')
    expect(snippet).toContain(`data-node-id="${block.id}"`)
  })

  it('exports a page-level slice region with page-level content', () => {
    const document = blank('Page slices')
    document.schemaVersion = 38
    const slice = node('slice', 40, 30, 160, 120)
    const block = node('rectangle', 60, 50, 120, 80)
    block.fills = [paint('#1f6feb')]
    document.nodes = { [slice.id]: slice, [block.id]: block }
    document.pages[0].children = [slice.id, block.id]
    const result = exportDesignCode(document, { pageId: document.pages[0].id, nodeIds: [slice.id] })
    expect(result.bounds).toEqual({ x: 40, y: 30, width: 160, height: 120 })
    expect(result.html).toContain(`data-node-id="${block.id}"`)
    expect(result.html).not.toContain(`data-node-id="${slice.id}"`)
    expect(ruleFor(result.css, result.nodeIdMap[block.id].selector)).toContain('background-color:#1f6feb')
  })

  it('keeps the general exporter behavior when a frame is exported directly', () => {
    const { document, artboard, slice, block } = issueDocument()
    const result = exportDesignCode(document, { pageId: document.pages[0].id, nodeIds: [artboard.id] })
    // Non-slice scopes still emit the slice marker as a hidden non-visual node.
    expect(result.html).toContain(`data-node-id="${slice.id}"`)
    expect(result.html).toContain('data-node-kind="slice"')
    expect(ruleFor(result.css, result.nodeIdMap[slice.id].selector)).toContain('display:none')
    expect(result.html).toContain(`data-node-id="${block.id}"`)
    expect(ruleFor(result.css, result.nodeIdMap[block.id].selector)).toContain('background-color:#1f6feb')
    expect(result.bounds).toEqual({ x: 0, y: 0, width: 400, height: 300 })
    expect(result.html).not.toContain('data-export-slice=')
  })
})

it('limits each slice to its own group and does not serialize content in the gap between slices', () => {
  const { document, slice, block } = issueDocument()
  const outsider = node('text', 165, 120, 30, 18)
  outsider.text = 'Outside the selected group'
  const gap = node('text', 540, 100, 40, 18)
  gap.text = 'Inside the union only'
  const second = node('slice', 800, 80, 200, 160)
  const otherBlock = node('rectangle', 815, 100, 50, 30)
  otherBlock.fills = [paint('#224466')]
  for (const layer of [outsider, gap, second, otherBlock]) {
    document.nodes[layer.id] = layer
    document.pages[0].children.push(layer.id)
  }
  const html = () => {
    const result = exportDesignCode(document, { pageId: document.pages[0].id, nodeIds: [slice.id, second.id] })
    const files = unzipSync(codeExportZip(result))
    const output = strFromU8(files['index.html'])
    expect(output).toContain(block.id)
    expect(output).toContain(otherBlock.id)
    expect(output).not.toContain(gap.text)
    return output
  }
  expect(html()).toContain(outsider.text)
  setSliceExportGroupContentsOnly(document, slice, true)
  expect(html()).not.toContain(outsider.text)
})
