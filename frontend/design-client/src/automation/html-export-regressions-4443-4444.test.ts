import { describe, expect, it } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, paint, stroke } from '../model'
import { emptySystem } from '../design-system'
import { codeExportZip, sandboxedCodePreview } from '../html-handoff'
import { exportDesignCode } from './export'
// @ts-expect-error desktop host module has no TypeScript declarations
import { validateProductExport } from '../../../design-desktop/src/product-export.mjs'

const PNG_DATA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function ruleFor(css: string, selector: string) {
  const start = css.indexOf(`${selector}{`)
  expect(start).toBeGreaterThanOrEqual(0)
  return css.slice(start, css.indexOf('}', start) + 1)
}

function imagePaint() {
  return { ...paint('#ffffff'), kind: 'image' as const, image: PNG_DATA, fit: 'cover' as const }
}

function add(doc: ReturnType<typeof blank>, item: ReturnType<typeof node>) {
  doc.nodes[item.id] = item
  doc.pages[0].children.push(item.id)
  return item
}

describe('#4443 HTML component ZIP strict validation', () => {
  it('normalizes inline SVG image assets, repeat gradients and named/HSL colors into a valid bundle', () => {
    const doc = blank('SVG bundle')
    const imageStar = add(doc, node('star', 0, 0, 120, 120))
    imageStar.fills = [imagePaint()]
    const gradientStar = add(doc, node('star', 140, 0, 120, 120))
    const gradient = paint('#ff0000', 'linear')
    gradient.angle = 0
    gradient.spreadMethod = 'repeat'
    gradient.stops = [{ offset: 0, color: 'tomato' }, { offset: 1, color: 'hsl(240 100% 50%)' }]
    gradientStar.fills = [gradient]
    const namedStar = add(doc, node('star', 280, 0, 120, 120))
    namedStar.fills = [paint('gold')]

    const result = exportDesignCode(doc)
    expect(result.html).toContain('href="assets/')
    expect(result.html).not.toContain('data:image')
    expect(result.html).not.toContain('tomato')
    expect(result.html).not.toContain('hsl(')
    expect(result.html).toContain('stop-color="#ff6347"')
    expect(result.html).toContain('stop-color="#0000ff"')
    expect(result.html).toContain('fill="#ffd700"')
    expect(result.html).toContain('spreadMethod="repeat"')
    const archive = codeExportZip(result)
    expect(validateProductExport('html-zip', archive).byteLength).toBe(archive.byteLength)
    const files = unzipSync(archive)
    expect(Object.keys(files).filter(name => name.startsWith('assets/'))).toHaveLength(1)
    const manifest = JSON.parse(strFromU8(files['design-manifest.json']))
    expect(manifest.assets.find((asset: { emitted: boolean }) => asset.emitted)).toBeTruthy()
    const assetPath = result.assets.find(asset => asset.emitted)!.path
    expect(files[assetPath].byteLength).toBeGreaterThan(0)

    const remoteStar = add(doc, node('star', 420, 0, 120, 120))
    remoteStar.fills = [{ ...imagePaint(), image: 'https://example.invalid/remote.png' }]
    const withRemote = exportDesignCode(doc)
    expect(withRemote.warnings.some(warning => warning.code === 'ASSET_NOT_EMBEDDED' && warning.nodeId === remoteStar.id)).toBe(true)
    expect(withRemote.html).not.toContain('example.invalid')
    expect(validateProductExport('html-zip', codeExportZip(withRemote))).toBeTruthy()
  })

  it('references shipped embedded image assets once in CSS, dedupes, and omits unused transparent assets', () => {
    const doc = blank('Box image bundle')
    const rect = add(doc, node('rectangle', 0, 0, 80, 60))
    rect.fills = [imagePaint(), imagePaint()]
    const duplicate = add(doc, node('rectangle', 90, 0, 80, 60))
    duplicate.fills = [imagePaint()]
    const transparent = add(doc, node('rectangle', 180, 0, 80, 60))
    transparent.fills = [{ ...imagePaint(), image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', opacity: 0 }]

    const result = exportDesignCode(doc)
    expect(result.css).not.toContain('data:image')
    expect(result.css).toContain('url("assets/')
    expect(result.assets.filter(asset => asset.emitted)).toHaveLength(1)
    expect(result.assets.find(asset => !asset.emitted)?.emitted).toBe(false)
    const archive = codeExportZip(result)
    expect(validateProductExport('html-zip', archive)).toBeTruthy()
    const files = unzipSync(archive)
    expect(Object.keys(files).filter(name => name.startsWith('assets/'))).toHaveLength(1)
    const assetPath = result.assets.find(asset => asset.emitted)!.path
    const preview = sandboxedCodePreview(result)
    expect(preview).toContain(PNG_DATA)
    expect(preview).not.toContain(assetPath)
  })
})

describe('#4444 HTML/Tailwind rendering fidelity', () => {
  it('renders horizontal and vertical Lines with a visible padded SVG viewport', () => {
    const doc = blank('Lines')
    const horizontal = add(doc, node('line', 0, 0, 120, 0))
    horizontal.fills = []
    horizontal.strokes = [stroke('#ff0000', 4)]
    const vertical = add(doc, node('line', 160, 0, 0, 80))
    vertical.fills = []
    vertical.strokes = [stroke('#0000ff', 6)]

    const result = exportDesignCode(doc)
    const svgs = [...result.html.matchAll(/<svg class="design-vector" viewBox="([^"]+)" width="([^"]+)" height="([^"]+)"[^>]*>/g)]
    expect(svgs).toHaveLength(2)
    for (const svg of svgs) {
      const [minX, minY, width, height] = svg[1].split(' ').map(Number)
      expect(Number(svg[2])).toBeGreaterThan(0)
      expect(Number(svg[3])).toBeGreaterThan(0)
      expect(width).toBeGreaterThan(0)
      expect(height).toBeGreaterThan(0)
      expect(minX).toBeLessThan(0)
      expect(minY).toBeLessThan(0)
    }
    expect(result.css).toContain(`${result.nodeIdMap[horizontal.id].selector} .design-vector{left:-4px;top:-4px;width:128px;height:8px}`)
    expect(result.css).toContain(`${result.nodeIdMap[vertical.id].selector} .design-vector{left:-6px;top:-6px;width:12px;height:92px}`)
    expect(validateProductExport('html-zip', codeExportZip(result))).toBeTruthy()
  })

  it('keeps flipped and rotated flow children inside their slot and preserves authored min sizes', () => {
    const doc = blank('Flow transforms')
    const row = add(doc, node('frame', 0, 0, 400, 120))
    row.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [0, 0, 0, 0] }
    const flipped = node('rectangle', 0, 0, 80, 40)
    flipped.fills = [paint('#ff0000')]
    flipped.transform = [-1, 0, 0, 1, 100, 20]
    flipped.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed', minWidth: 120 }
    const rotated = node('rectangle', 0, 0, 100, 20)
    rotated.fills = [paint('#00ff00')]
    rotated.transform = [0, 1, -1, 0, 200, 20]
    const plainFill = node('rectangle', 0, 0, 50, 30)
    plainFill.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
    row.children = [flipped.id, rotated.id, plainFill.id]
    doc.nodes[flipped.id] = flipped
    doc.nodes[rotated.id] = rotated
    doc.nodes[plainFill.id] = plainFill

    const result = exportDesignCode(doc)
    const flippedRule = ruleFor(result.css, result.nodeIdMap[flipped.id].selector)
    const flippedMatrix = /transform:matrix\(([^)]+)\)/.exec(flippedRule)
    expect(flippedMatrix).toBeTruthy()
    const [fa, fb, fc, fd, fe, ff] = flippedMatrix![1].split(',').map(Number)
    expect([fa, fb, fc, fd]).toEqual([-1, 0, 0, 1])
    const resolvedWidth = Number(/width:([\d.]+)px/.exec(flippedRule)![1])
    const resolvedHeight = Number(/height:([\d.]+)px/.exec(flippedRule)![1])
    const fx = [0, resolvedWidth].map(x => fa * x + fe)
    const fy = [0, resolvedHeight].map(y => fd * y + ff)
    expect(Math.min(...fx)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...fx)).toBeLessThanOrEqual(resolvedWidth)
    expect(Math.min(...fy)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...fy)).toBeLessThanOrEqual(resolvedHeight)
    expect(flippedRule).toContain('min-width:120px')
    expect(flippedRule).not.toContain('min-width:0')

    const rotatedRule = ruleFor(result.css, result.nodeIdMap[rotated.id].selector)
    const rotatedMatrix = /transform:matrix\(([^)]+)\)/.exec(rotatedRule)![1].split(',').map(Number)
    const rotatedWidth = Number(/width:([\d.]+)px/.exec(rotatedRule)![1])
    const rotatedHeight = Number(/height:([\d.]+)px/.exec(rotatedRule)![1])
    const rx = [0, rotatedWidth].flatMap(x => [0, rotatedHeight].map(y => rotatedMatrix[0] * x + rotatedMatrix[2] * y + rotatedMatrix[4]))
    const ry = [0, rotatedWidth].flatMap(x => [0, rotatedHeight].map(y => rotatedMatrix[1] * x + rotatedMatrix[3] * y + rotatedMatrix[5]))
    expect(Math.min(...rx)).toBeGreaterThanOrEqual(-1e-6)
    expect(Math.min(...ry)).toBeGreaterThanOrEqual(-1e-6)
    expect(Math.max(...rx)).toBeCloseTo(rotatedHeight)
    expect(Math.max(...ry)).toBeCloseTo(rotatedWidth)

    const plainRule = ruleFor(result.css, result.nodeIdMap[plainFill.id].selector)
    expect(plainRule).toContain('min-width:0')
  })

  it('stretches Grid Fill children, clamps negative gaps, and hides clamped/list text', () => {
    const doc = blank('Grid and gap')
    doc.schemaVersion = 39
    const grid = add(doc, node('frame', 0, 0, 240, 120))
    grid.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 10, lineGap: -12, padding: [0, 0, 0, 0] }
    const cell = node('rectangle', 0, 0, 90, 50)
    cell.sizing = { ...defaultSizing(), width: 'fill', height: 'fill' }
    cell.fills = [paint('#2563eb')]
    grid.children = [cell.id]
    doc.nodes[cell.id] = cell

    const stack = add(doc, node('frame', 0, 140, 200, 100))
    stack.layout = { ...defaultLayout(), mode: 'vertical', gap: -12, lineGap: 10, padding: [0, 0, 0, 0] }
    const hiddenClamp = add(doc, node('text', 0, 160, 160, 40))
    hiddenClamp.visible = false
    hiddenClamp.text = 'HIDDEN_CLAMP'
    hiddenClamp.textStyle = { ...defaultTextStyle(), truncation: 'ending', maxLines: 3 }
    const hiddenList = add(doc, node('text', 0, 200, 160, 24))
    hiddenList.visible = false
    hiddenList.text = 'HIDDEN_LIST'
    hiddenList.textStyle = { ...defaultTextStyle(), list: 'ordered' }
    const visibleClamp = add(doc, node('text', 220, 160, 160, 40))
    visibleClamp.text = 'VISIBLE_CLAMP'
    visibleClamp.textStyle = { ...defaultTextStyle(), truncation: 'ending', maxLines: 3 }
    const visibleList = add(doc, node('text', 220, 200, 160, 24))
    visibleList.text = 'VISIBLE_LIST'
    visibleList.textStyle = { ...defaultTextStyle(), list: 'bullet' }

    const result = exportDesignCode(doc)
    const cellRule = ruleFor(result.css, result.nodeIdMap[cell.id].selector)
    expect(cellRule).toContain('width:100%')
    expect(cellRule).toContain('height:100%')
    expect(cellRule).not.toContain('width:90px')
    expect(cellRule).not.toContain('height:50px')
    expect(cellRule).toContain('justify-self:stretch')
    expect(cellRule).toContain('align-self:stretch')

    const gridRule = ruleFor(result.css, result.nodeIdMap[grid.id].selector)
    expect(gridRule).toContain('gap:0px 10px')
    expect(gridRule).not.toMatch(/gap:[^;}]*-\d/)
    const stackRule = ruleFor(result.css, result.nodeIdMap[stack.id].selector)
    expect(stackRule).toContain('gap:0px 10px')
    expect(result.css).not.toMatch(/gap:[^;}]*-\d/)

    for (const hidden of [hiddenClamp, hiddenList]) {
      const rule = ruleFor(result.css, result.nodeIdMap[hidden.id].selector)
      expect(rule).not.toContain('display:-webkit-box')
      expect(rule).not.toContain('display:list-item')
      expect(rule).toMatch(/;display:none}$/)
    }
    expect(ruleFor(result.css, result.nodeIdMap[visibleClamp.id].selector)).toContain('display:-webkit-box')
    expect(ruleFor(result.css, result.nodeIdMap[visibleList.id].selector)).toContain('display:list-item')
  })

  it('uses the topmost visible solid text fill and ignores 0% transparent fills', () => {
    const doc = blank('Text fill stack')
    const top = add(doc, node('text', 0, 0, 120, 24))
    top.text = 'TOP'
    top.fills = [paint('#00ff00'), paint('#ff0000'), paint('#0000ff')]
    const underTransparent = add(doc, node('text', 0, 30, 120, 24))
    underTransparent.text = 'UNDER'
    underTransparent.fills = [paint('#00ff00'), { ...paint('#123456'), opacity: 0 }]
    const result = exportDesignCode(doc)
    expect(ruleFor(result.css, result.nodeIdMap[top.id].selector)).toContain('color:#0000ff')
    expect(ruleFor(result.css, result.nodeIdMap[underTransparent.id].selector)).toContain('color:#00ff00')
    expect(result.warnings.some(warning => warning.code === 'TEXT_PAINTS' && warning.nodeId === top.id)).toBe(true)
  })

  it('preserves dashed box strokes and binds SCSS stroke color variables', () => {
    const doc = blank('Stroke dash and SCSS')
    doc.schemaVersion = 6
    const system = doc.designSystem = emptySystem()
    system.collections.theme = { name: 'Theme', modes: ['light'], defaultMode: 'light' }
    system.activeModes.theme = 'light'
    system.variables.border = { name: 'Stroke', kind: 'color', collection: 'theme', values: { light: '#123456' } }
    const box = add(doc, node('rectangle', 0, 0, 80, 40))
    box.fills = []
    box.strokes = [{ ...stroke('#123456', 4), dash: '6 4', align: 'inside' }]
    box.bindings = { 'strokes.0.paint.color': 'border' }

    const plain = exportDesignCode(doc)
    expect(ruleFor(plain.css, `${plain.nodeIdMap[box.id].selector}::before`)).toContain('border:4px dashed #123456')
    expect(plain.warnings.some(warning => warning.code === 'STROKE_APPROXIMATION' && warning.nodeId === box.id)).toBe(true)

    const scssResult = exportDesignCode(doc, { syntax: 'scss' })
    expect(scssResult.css).toBe(plain.css)
    expect(scssResult.scss).toContain('$Stroke: #123456;')
    const pseudo = scssResult.scss!.split('\n').find(line => line.includes(`${scssResult.nodeIdMap[box.id].selector}::before`))
    expect(pseudo).toContain('border:4px dashed $Stroke')
    expect(pseudo).not.toContain('border:4px dashed #123456')
  })
})
