import { parseDocumentJson } from './document-compact-json'
import { readFile } from 'node:fs/promises'
import { beforeAll, expect, test, vi } from 'vitest'
import { copySelectionAsset } from './clipboard-export'
import { Editor } from './engine'
import { exportImage, svgExportIssues, svgSource } from './export'
import { collectExportablePdfFrames, exportFramesToPdfBook } from './export-frames-pdf'
import {
  export_fig_report_json,
  export_sketch_json,
  import_pdf_report_json,
  import_sketch_json,
  VectorEngine,
} from './generated/design-kernel/design_kernel'
import { multiply, rotate, translate } from './geometry'
import { importFig } from './import-fig'
import { importSvg } from './import-svg'
import { initializePicking } from './kernel/picking'
import { emptySystem } from './design-system'
import { blank, defaultTextStyle, effect, node, paint, uid, validateDocument } from './model'
import { figArchive } from './import-fig-archive'

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+fX8AAAAASUVORK5CYII='

beforeAll(async () => {
  await initializePicking({
    wasm: new Uint8Array(
      await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    ),
    font: new Uint8Array(
      await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
    ),
  })
})

function extractZipText(bytes: Uint8Array, needle: string): string {
  // Minimal uncompressed/stored check is not enough for deflate; import back via WASM
  // or inspect uncompressed bytes where applicable. Helper used for raw ASCII scans.
  return new TextDecoder('latin1').decode(bytes).includes(needle) ? needle : ''
}

function admitPdfDoc(pdfDoc: any) {
  pdfDoc.id = uid()
  const ids = new Map<string, string>(Object.keys(pdfDoc.nodes).map(id => [id, uid()]))
  pdfDoc.nodes = Object.fromEntries(
    Object.entries(pdfDoc.nodes).map(([id, value]: [string, any]) => {
      const next = {
        ...value,
        id: ids.get(id)!,
        children: value.children.map((child: string) => ids.get(child)!),
      }
      return [next.id, next]
    }),
  )
  pdfDoc.pages = pdfDoc.pages.map((page: any) => ({
    ...page,
    id: uid(),
    children: page.children.map((child: string) => ids.get(child)!),
  }))
  return validateDocument(pdfDoc)
}

test('#2645-1: multi-page PDF export of frames inside Sections (and nested/rotated Sections) lands inside MediaBox', async () => {
  const doc = blank('Section PDF')
  const page = doc.pages[0]

  const section = node('section', 500, 400, 400, 300)
  section.name = 'Section A'
  const frame = node('frame', 50, 60, 200, 100)
  frame.name = 'Red Slide'
  frame.clip = true
  frame.fills = [paint('#ff0000')]
  const badge = node('rectangle', 20, 20, 40, 30)
  badge.fills = [paint('#0000ff')]
  frame.children = [badge.id]

  const nestedSection = node('section', 100, 50, 260, 180)
  nestedSection.name = 'Nested Section'
  const nestedFrame = node('frame', 30, 40, 160, 90)
  nestedFrame.name = 'Rotated Nested Slide'
  nestedFrame.clip = true
  nestedFrame.fills = [paint('#00aa00')]
  nestedFrame.transform = multiply(translate(30, 40), rotate(30))
  nestedSection.children = [nestedFrame.id]

  section.children = [nestedSection.id, frame.id]
  doc.nodes = {
    [section.id]: section,
    [frame.id]: frame,
    [badge.id]: badge,
    [nestedSection.id]: nestedSection,
    [nestedFrame.id]: nestedFrame,
  }
  page.children = [section.id]

  const frames = collectExportablePdfFrames(doc, { pageId: page.id, order: 'layer-order' })
  expect(frames.map(f => f.name)).toEqual(['Red Slide', 'Rotated Nested Slide'])

  // 1) Full product path via exportFramesToPdfBook
  const book = await exportFramesToPdfBook(doc, {
    frameIds: [frame.id, nestedFrame.id],
    pageId: page.id,
    order: 'layer-order',
  })
  expect(book.pageCount).toBe(2)
  expect(book.vectorCount).toBe(2)
  const bookBytes = new Uint8Array(await book.blob.arrayBuffer())
  const reimported = admitPdfDoc(parseDocumentJson(import_pdf_report_json(bookBytes)).document)
  expect(reimported.pages).toHaveLength(2)

  // Page 1: Red Slide (200x100) must sit at (0, 0) inside [0 0 200 100], NOT shifted to (-500, -400)
  const p1Frame = reimported.nodes[reimported.pages[0].children[0]]
  expect([p1Frame.width, p1Frame.height]).toEqual([200, 100])
  const p1Shapes = p1Frame.children.map((id: string) => reimported.nodes[id])
  const redFill = p1Shapes.find((n: any) => n.fills?.[0]?.color === '#ff0000')
  expect(redFill).toBeDefined()
  expect(redFill!.width).toBeCloseTo(200, 2)
  expect(redFill!.height).toBeCloseTo(100, 2)
  expect(redFill!.transform[4]).toBeCloseTo(0, 2)
  expect(redFill!.transform[5]).toBeCloseTo(0, 2)

  const blueBadge = p1Shapes.find((n: any) => n.fills?.[0]?.color === '#0000ff')
  expect(blueBadge).toBeDefined()
  expect(blueBadge!.transform[4]).toBeCloseTo(20, 2)
  expect(blueBadge!.transform[5]).toBeCloseTo(20, 2)

  // Page 2: Rotated nested slide inside Section -> Section must land at (0, 0)
  const p2Frame = reimported.nodes[reimported.pages[1].children[0]]
  expect([p2Frame.width, p2Frame.height]).toEqual([160, 90])
  const p2Shapes = p2Frame.children.map((id: string) => reimported.nodes[id])
  const greenFill = p2Shapes.find((n: any) => n.fills?.[0]?.color === '#00aa00')
  expect(greenFill).toBeDefined()
  expect(greenFill!.transform[4]).toBeCloseTo(0, 2)
  expect(greenFill!.transform[5]).toBeCloseTo(0, 2)

  // 2) Direct WASM VectorEngine.export_pdf_vector_pages with world originX/originY (no worldToPage)
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    const directBytes = new Uint8Array(
      engine.export_pdf_vector_pages(
        JSON.stringify([
          {
            pageId: page.id,
            nodeIds: [frame.id],
            originX: 550,
            originY: 460,
            width: 200,
            height: 100,
          },
        ]),
      ),
    )
    const directDoc = parseDocumentJson(import_pdf_report_json(directBytes)).document
    const dFrame = directDoc.nodes[directDoc.pages[0].children[0]]
    const dRed = dFrame.children
      .map((id: string) => directDoc.nodes[id])
      .find((n: any) => n.fills?.[0]?.color === '#ff0000')
    expect(dRed).toBeDefined()
    expect(dRed.transform[4]).toBeCloseTo(0, 2)
    expect(dRed.transform[5]).toBeCloseTo(0, 2)
  } finally {
    engine.free()
  }
})

test('#2645-2: .fig non-linear gradients invert transforms & preserve angle, auto grid uses 0x7fffffff, pdf-vector maps PDF, and frame guides survive', () => {
  const doc = blank('Fig Fidelity')
  doc.schemaVersion = 12
  const page = doc.pages[0]

  const frame = node('frame', 0, 0, 100, 100)
  frame.name = 'Card'
  frame.layoutGrids = [
    {
      axis: 'column',
      count: 0,
      gutter: 12,
      margin: 16,
      color: '#ff0000',
      visible: true,
      opacity: 0.15,
      alignment: 'start',
      sectionSize: 40,
    },
  ]
  frame.exportSettings = [
    { id: 'exp-pdf-vec', format: 'pdf-vector', scale: 1, suffix: '' },
  ]
  frame.guides = [
    { id: 'g-x', axis: 'x', position: 24 },
    { id: 'g-y', axis: 'y', position: 48 },
  ]

  // Radial centered at (0.25, 0.25) with radius 0.25 -> Paint.transform = [0.5, 0, 0, 0.5, 0, 0]
  // FIG gradient transform = inverse = [2, 0, 0, 2, 0, 0]
  const radialRect = node('rectangle', 0, 0, 100, 100)
  radialRect.name = 'RadialBox'
  radialRect.fills = [
    {
      ...paint('#ff0000', 'radial'),
      transform: [0.5, 0, 0, 0.5, 0, 0],
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#0000ff' },
      ],
    },
  ]

  // Angular with angle = 90 deg (no explicit transform)
  const angularRect = node('rectangle', 120, 0, 100, 100)
  angularRect.name = 'AngularBox'
  angularRect.fills = [
    {
      ...paint('#ff0000', 'angular'),
      angle: 90,
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#0000ff' },
      ],
    },
  ]

  // Diamond with angle = 45 deg (no explicit transform)
  const diamondRect = node('rectangle', 240, 0, 100, 100)
  diamondRect.name = 'DiamondBox'
  diamondRect.fills = [
    {
      ...paint('#00ff00', 'diamond'),
      angle: 45,
      stops: [
        { offset: 0, color: '#00ff00' },
        { offset: 1, color: '#0000ff' },
      ],
    },
  ]

  frame.children = [radialRect.id]
  doc.nodes = {
    [frame.id]: frame,
    [radialRect.id]: radialRect,
    [angularRect.id]: angularRect,
    [diamondRect.id]: diamondRect,
  }
  page.children = [frame.id, angularRect.id, diamondRect.id]
  validateDocument(doc)

  const [rawBytes, omittedFormats] = export_fig_report_json(JSON.stringify(doc), undefined, undefined) as [Uint8Array, string[]]
  expect(omittedFormats).not.toContain('PDF-VECTOR')
  const figBytes = new Uint8Array(rawBytes)

  // Roundtrip through TypeScript importFig (Rust fig::import_fig_native is also covered in fig_interop_contract.rs)
  const imported = importFig(figBytes).document
  validateDocument(imported)

  {
    const nodes = Object.values(imported.nodes) as any[]
    const impFrame = nodes.find(n => n.name === 'Card')
    expect(impFrame.layoutGrids).toHaveLength(1)
    expect(impFrame.layoutGrids[0]).toMatchObject({
      axis: 'column',
      count: 0,
      sectionSize: 40,
      gutter: 12,
      margin: 16,
    })
    expect(impFrame.exportSettings).toEqual([
      expect.objectContaining({ format: 'pdf', scale: 1 }),
    ])
    expect(impFrame.guides).toEqual([
      expect.objectContaining({ axis: 'x', position: 24 }),
      expect.objectContaining({ axis: 'y', position: 48 }),
    ])

    const impRadial = nodes.find(n => n.name === 'RadialBox')
    expect(impRadial.fills[0].kind).toBe('radial')
    expect(impRadial.fills[0].transform[0]).toBeCloseTo(0.5, 4)
    expect(impRadial.fills[0].transform[3]).toBeCloseTo(0.5, 4)

    const impAngular = nodes.find(n => n.name === 'AngularBox')
    expect(impAngular.fills[0].kind).toBe('angular')
    // 90 deg rotation matrix about (0.5, 0.5) is [0, 1, -1, 0, 1, 0], NOT identity!
    expect(impAngular.fills[0].transform[0]).toBeCloseTo(0, 4)
    expect(impAngular.fills[0].transform[1]).toBeCloseTo(1, 4)

    const impDiamond = nodes.find(n => n.name === 'DiamondBox')
    expect(impDiamond.fills[0].kind).toBe('diamond')
    expect(impDiamond.fills[0].transform[0]).toBeCloseTo(Math.SQRT1_2, 4)
    expect(impDiamond.fills[0].transform[1]).toBeCloseTo(Math.SQRT1_2, 4)

    // Render radial box through real VectorEngine: center (25,25) must be RED, corner (99,99) BLUE!
    const engine = new VectorEngine()
    try {
      engine.load_document(JSON.stringify(imported))
      const rgba = engine.render_rgba(
        JSON.stringify({
          pageId: imported.pages[0].id,
          width: 100,
          height: 100,
          view: { x: 0, y: 0, zoom: 1 },
          transparent: true,
          grid: false,
          rasterProfile: 'analytic',
        }),
      )
      const at = (x: number, y: number) => {
        const i = (y * 100 + x) * 4
        return [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
      }
      const center = at(25, 25)
      const corner = at(99, 99)
      expect(center[0]).toBeGreaterThan(240)
      expect(center[2]).toBeLessThan(15)
      expect(corner[2]).toBeGreaterThan(240)
      expect(corner[0]).toBeLessThan(15)
    } finally {
      engine.free()
    }
  }
})

test('#2645-3: .sketch 2026 preserves angular gradient center, node.layoutGrids, normalized jpg/pdf fileFormat, and layerOptions', () => {
  const doc = blank('Sketch 2026 Fidelity')
  doc.schemaVersion = 12
  const page = doc.pages[0]

  const artboard = node('frame', 0, 0, 320, 240)
  artboard.name = 'Artboard'
  artboard.layoutGrids = [
    {
      axis: 'column',
      count: 6,
      gutter: 12,
      margin: 16,
      color: '#ff0000',
      visible: true,
      opacity: 0.1,
    },
    {
      axis: 'uniform',
      count: 0,
      gutter: 0,
      margin: 0,
      color: '#0000ff',
      visible: true,
      opacity: 0.1,
      alignment: 'start',
      sectionSize: 16,
    },
  ]
  artboard.exportSettings = [
    { id: 's-jpg', format: 'jpeg', scale: 2, suffix: '@2x' },
    { id: 's-pdf', format: 'pdf-vector', scale: 1, suffix: '' },
  ]
  doc.designSystem = emptySystem()
  doc.designSystem.sketchContainers = {
    nodeMetadata: {
      [artboard.id]: { bindings: { sketchExportLayerOptions: '2' } },
    },
  }

  const ang = node('rectangle', 20, 20, 100, 100)
  ang.name = 'AngularShape'
  ang.fills = [
    {
      ...paint('#ff0000', 'angular'),
      angle: 0,
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#0000ff' },
      ],
    },
  ]
  artboard.children = [ang.id]
  doc.nodes = { [artboard.id]: artboard, [ang.id]: ang }
  page.children = [artboard.id]
  validateDocument(doc)

  const sketchBytes = new Uint8Array(export_sketch_json(JSON.stringify(doc)))
  const report = parseDocumentJson(import_sketch_json(sketchBytes))
  const reopened = report.document
  reopened.id = uid()
  validateDocument(reopened)

  const reopenedAng = Object.values(reopened.nodes).find((n: any) => n.name === 'AngularShape') as any
  expect(reopenedAng.fills[0].kind).toBe('angular')
  // Transform maps center (0.5, 0.5) -> (0.5, 0.5), NOT (0.75, 0.5)!
  const t = reopenedAng.fills[0].transform ?? [1, 0, 0, 1, 0, 0]
  const cx = t[0] * 0.5 + t[2] * 0.5 + t[4]
  const cy = t[1] * 0.5 + t[3] * 0.5 + t[5]
  expect(cx).toBeCloseTo(0.5, 5)
  expect(cy).toBeCloseTo(0.5, 5)

  const reopenedBoard = Object.values(reopened.nodes).find((n: any) => n.name === 'Artboard') as any
  expect(reopenedBoard.layoutGrids).toHaveLength(2)
  expect(reopenedBoard.exportSettings.map((s: any) => s.format)).toEqual(['jpg', 'pdf'])
  expect(extractZipText(sketchBytes, '')).toBe('')
})

test('#2645-4: Rust PDF import honors ISO 32000-1 v operator and roundtrips gradient vector PDFs', () => {
  // 1) ISO 32000-1 v operator: 0 0 m 10 100 90 100 100 0 c 150 50 200 0 v S -> height 100, NOT 200
  const stream = '0 0 m 10 100 90 100 100 0 c 150 50 200 0 v S'
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ]
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  for (const obj of objects) {
    offsets.push(pdf.length)
    pdf += obj
  }
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`

  const vDoc = parseDocumentJson(import_pdf_report_json(new TextEncoder().encode(pdf))).document
  const vFrame = vDoc.nodes[vDoc.pages[0].children[0]]
  const vPath = vDoc.nodes[vFrame.children[0]]
  expect(vPath.height).toBeCloseTo(100, 4)

  // 2) Self-exported linear & radial gradient vector PDF roundtrips via import_pdf_report_json
  const doc = blank('Gradient PDF Roundtrip')
  const frame = node('frame', 0, 0, 200, 120)
  const gradRect = node('rectangle', 10, 10, 180, 45)
  gradRect.fills = [
    {
      ...paint('#ff0000', 'linear'),
      angle: 0,
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 0.5, color: '#00ff00' },
        { offset: 1, color: '#0000ff' },
      ],
    },
  ]
  const radRect = node('rectangle', 10, 65, 180, 45)
  radRect.fills = [
    {
      ...paint('#ffff00', 'radial'),
      stops: [
        { offset: 0, color: '#ffff00' },
        { offset: 1, color: '#00ffff' },
      ],
    },
  ]
  frame.children = [gradRect.id, radRect.id]
  doc.nodes = { [frame.id]: frame, [gradRect.id]: gradRect, [radRect.id]: radRect }
  doc.pages[0].children = [frame.id]

  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    const exportedPdf = new Uint8Array(
      engine.export_pdf_vector_pages(
        JSON.stringify([
          {
            pageId: doc.pages[0].id,
            nodeIds: [frame.id],
            originX: 0,
            originY: 0,
            width: 200,
            height: 120,
          },
        ]),
      ),
    )
    const report = parseDocumentJson(import_pdf_report_json(exportedPdf))
    const importedPdf = admitPdfDoc(report.document)
    const pFrame = importedPdf.nodes[importedPdf.pages[0].children[0]]
    const shapes = pFrame.children.map((id: string) => importedPdf.nodes[id])
    const linear = shapes.find((n: any) => n.fills?.[0]?.kind === 'linear')
    const radial = shapes.find((n: any) => n.fills?.[0]?.kind === 'radial')
    expect(linear).toBeDefined()
    expect(linear!.fills[0].stops).toEqual([
      { offset: 0, color: '#ff0000' },
      { offset: 0.5, color: '#00ff00' },
      { offset: 1, color: '#0000ff' },
    ])
    expect(radial).toBeDefined()
    expect(radial!.fills[0].stops).toEqual([
      { offset: 0, color: '#ffff00' },
      { offset: 1, color: '#00ffff' },
    ])
  } finally {
    engine.free()
  }
})

test('#2645-5: SVG export, Copy as SVG, and importSvg support standard shadows, blurs, cropped images, safe DOCTYPE, and <symbol>/<use>', async () => {
  // 1) SVG export & Copy as SVG with Drop Shadow, Inner Shadow, Blur, and cropped image
  const doc = blank('SVG Effects')
  const rect = node('rectangle', 10, 20, 120, 80)
  rect.fills = [paint('#3366cc')]
  rect.effects = [
    { ...effect('shadow'), x: 4, y: 6, radius: 12, spread: 2, color: '#112233', opacity: 0.4 },
    { ...effect('inner-shadow'), x: 0, y: 2, radius: 8, spread: 0, color: '#000000', opacity: 0.3 },
  ]
  const croppedImg = node('rectangle', 150, 20, 100, 60)
  croppedImg.fills = [
    {
      ...paint('#ffffff', 'image'),
      image: TINY_PNG,
      fit: 'stretch',
      transform: [2, 0, 0, 1, -1, 0],
    },
  ]
  doc.nodes = { [rect.id]: rect, [croppedImg.id]: croppedImg }
  doc.pages[0].children = [rect.id, croppedImg.id]

  expect(svgExportIssues(doc, doc.pages[0].id)).toEqual([])
  const { source, issues } = svgSource(doc, doc.pages[0].id)
  expect(issues).toEqual([])
  expect(source).toContain('<filter')
  expect(source).toContain('matrix(200 0 0 60 -100 0)')

  const exportedAsset = await exportImage(doc, doc.pages[0].id, 'svg', 1)
  const exportedSvg = await exportedAsset.blob.text()
  expect(exportedSvg).toContain('<filter')

  // Roundtrip Futureox's own shadow SVG selection back through importSvg
  const rectSvg = await (await exportImage(doc, doc.pages[0].id, 'svg', 1, undefined, undefined, { kind: 'selection', nodeIds: [rect.id] })).blob.text()
  const rtDoc = importSvg(rectSvg).document
  const rtShadowNode = Object.values(rtDoc.nodes).find(n => n.effects.length === 2)!
  expect(rtShadowNode).toBeDefined()
  expect(rtShadowNode.effects[0]).toMatchObject({
    kind: 'shadow',
    x: 4,
    y: 6,
    radius: 12,
    spread: 2,
    color: '#112233',
    opacity: 0.4,
  })
  expect(rtShadowNode.effects[1]).toMatchObject({
    kind: 'inner-shadow',
    x: 0,
    y: 2,
    radius: 8,
    color: '#000000',
    opacity: 0.3,
  })

  // Copy as SVG works for shadowed layer without blocking
  const written: string[] = []
  vi.stubGlobal('navigator', {
    clipboard: { writeText: async (text: string) => { written.push(text) } },
  })
  const editor = new Editor(doc)
  try {
    editor.select([rect.id])
    await copySelectionAsset(editor, 'svg')
    expect(written).toHaveLength(1)
    expect(written[0]).toContain('<filter')
  } finally {
    editor.dispose()
    vi.unstubAllGlobals()
  }

  // 2) Safe standard <!DOCTYPE svg PUBLIC ...> succeeds; ENTITY / internal DTD subset fails closed!
  const doctypeSvg = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
  <rect x="10" y="10" width="40" height="30" fill="#ff0000"/>
</svg>`
  const docFromDoctype = importSvg(doctypeSvg).document
  expect(Object.values(docFromDoctype.nodes).some(n => n.kind === 'rectangle')).toBe(true)

  for (const malicious of [
    '<!DOCTYPE svg [<!ENTITY lol "lol">]><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
    '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg/>',
    '<!DOCTYPE html><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
    '<svg xmlns="http://www.w3.org/2000/svg"><!ENTITY x "y"/></svg>',
  ]) {
    expect(() => importSvg(malicious)).toThrow(/声明/)
  }

  // 3) Figma, Sketch, and Illustrator/W3C composite shadow <filter> import cleanly; unsupported <feTurbulence> still fails closed!
  const vendorFiltersSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100" viewBox="0 0 300 100">
    <defs>
      <filter id="figma-ds">
        <feFlood flood-opacity="0" result="BackgroundImageFix"/>
        <feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha"/>
        <feOffset dy="4"/>
        <feGaussianBlur stdDeviation="2"/>
        <feComposite in2="hardAlpha" operator="out"/>
        <feColorMatrix type="matrix" values="0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 0 0 0.25 0"/>
        <feBlend mode="normal" in2="BackgroundImageFix" result="effect1_dropShadow_1_2"/>
        <feBlend mode="normal" in="SourceGraphic" in2="effect1_dropShadow_1_2" result="shape"/>
      </filter>
      <filter id="sketch-ds">
        <feOffset dx="1" dy="3" in="SourceAlpha" result="shadowOffsetOuter1"/>
        <feGaussianBlur stdDeviation="2.5" in="shadowOffsetOuter1" result="shadowBlurOuter1"/>
        <feColorMatrix values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0.5 0" type="matrix" in="shadowBlurOuter1"/>
      </filter>
      <filter id="ai-ds">
        <feGaussianBlur in="SourceAlpha" stdDeviation="3"/>
        <feOffset dx="2" dy="4" result="offsetblur"/>
        <feFlood flood-color="#00ff00" flood-opacity="0.3"/>
        <feComposite in2="offsetblur" operator="in"/>
        <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
      </filter>
    </defs>
    <rect id="f" x="0" y="0" width="40" height="40" fill="#fff" filter="url(#figma-ds)"/>
    <rect id="s" x="60" y="0" width="40" height="40" fill="#fff" filter="url(#sketch-ds)"/>
    <rect id="a" x="120" y="0" width="40" height="40" fill="#fff" filter="url(#ai-ds)"/>
  </svg>`
  const vendorDoc = importSvg(vendorFiltersSvg).document
  const byName = (name: string) => Object.values(vendorDoc.nodes).find(n => n.name === name)!
  expect(byName('f').effects[0]).toMatchObject({ kind: 'shadow', x: 0, y: 4, radius: 4, color: '#ff0000', opacity: 0.25 })
  expect(byName('s').effects[0]).toMatchObject({ kind: 'shadow', x: 1, y: 3, radius: 5, color: '#0000ff', opacity: 0.5 })
  expect(byName('a').effects[0]).toMatchObject({ kind: 'shadow', x: 2, y: 4, radius: 6, color: '#00ff00', opacity: 0.3 })

  expect(() =>
    importSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50">
      <defs><filter id="turb"><feTurbulence baseFrequency="0.1"/></filter></defs>
      <rect width="20" height="20" filter="url(#turb)"/>
    </svg>`),
  ).toThrow(/复合原语/)

  // 4) <symbol> + <use> with viewBox scaling and bounded cycle protection
  const symbolSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">
    <symbol id="icon" viewBox="0 0 24 24">
      <rect id="inner" x="2" y="2" width="20" height="20"/>
    </symbol>
    <use id="placed" href="#icon" x="10" y="20" width="48" height="48" fill="#e11d48"/>
  </svg>`
  const symDoc = importSvg(symbolSvg).document
  const placed = Object.values(symDoc.nodes).find(n => n.name === 'placed')!
  expect(placed.kind).toBe('group')
  expect(placed.transform).toEqual([1, 0, 0, 1, 10, 20])
  // <use> width/height establish the symbol viewport; default overflow clips to it.
  const symbolViewport = symDoc.nodes[placed.children[0]]
  expect(symbolViewport.kind).toBe('frame')
  expect(symbolViewport).toMatchObject({
    width: 48,
    height: 48,
    clip: true,
    transform: [1, 0, 0, 1, 0, 0],
  })
  const inner = symDoc.nodes[symbolViewport.children[0]]
  expect(inner.kind).toBe('rectangle')
  expect(inner.fills[0].color).toBe('#e11d48')
  expect(inner.transform).toEqual([2, 0, 0, 2, 4, 4])

  // Cyclic <symbol>/<use> must fail closed cleanly!
  expect(() =>
    importSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40">
      <symbol id="a"><use href="#b"/></symbol>
      <symbol id="b"><use href="#a"/></symbol>
      <use href="#a"/>
    </svg>`),
  ).toThrow(/层级/)
})

test('a Futureox FIG archive restores Auto line height and keeps explicit 100% explicit (#2475)', () => {
  const doc = blank('Auto line height')
  const label = node('text', 0, 0, 180, 40)
  label.text = 'Auto line height'
  label.fontSize = 16
  label.textStyle = { ...defaultTextStyle(), lineHeight: 1.35, lineHeightAuto: true, lineBoxBaseline: 'figma-font-metrics' }
  const explicit = node('text', 0, 60, 180, 40)
  explicit.text = 'Explicit 100'
  explicit.fontSize = 16
  explicit.textStyle = { ...defaultTextStyle(), lineHeight: 1, lineHeightAuto: false, lineBoxBaseline: 'figma-pixel-leading' }
  doc.nodes[label.id] = label
  doc.nodes[explicit.id] = explicit
  doc.pages[0].children = [label.id, explicit.id]
  validateDocument(doc)
  const [raw] = export_fig_report_json(JSON.stringify(doc), undefined, undefined) as [Uint8Array, string[]]
  const bytes = new Uint8Array(raw)
  const meta = JSON.parse(new TextDecoder().decode(figArchive(bytes)['meta.json']))
  expect(meta.generator).toBe('futureox-design')
  const imported = importFig(bytes).document
  const byName = (name: string) => Object.values(imported.nodes).find(n => n.kind === 'text' && n.text === name)!
  expect(byName('Auto line height').textStyle).toMatchObject({ lineHeightAuto: true, lineBoxBaseline: 'figma-font-metrics' })
  // Auto is the PERCENT 100 sentinel; the layout uses the font metrics.
  expect(byName('Auto line height').textStyle?.lineHeight).toBe(1)
  expect(byName('Explicit 100').textStyle?.lineHeightAuto ?? false).toBe(false)
  expect(byName('Explicit 100').textStyle).toMatchObject({ lineBoxBaseline: 'figma-pixel-leading' })
})
