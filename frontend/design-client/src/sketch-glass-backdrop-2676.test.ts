// Real Rust/WASM CPU rendering evidence for #2676: a Sketch glass layer over a
// three-colour frame backdrop must stay bounded to the native Sketch samples,
// preserve the no-glass control and the empty isolated Sketch export,
// and keep the software PNG export on the same direct backdrop path.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { decodePngRgba8 } from '../scripts/lib/png-rgba'
import { parseDocumentJson } from './document-compact-json'
import { decodePngRgba } from './animation-export'
import { export_sketch_json, import_sketch_json, VectorEngine } from './generated/design-kernel/design_kernel'

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

const document = {
  schemaVersion: 25,
  id: 'glass-2676',
  name: 'Glass 2676',
  pages: [{ id: 'p', name: 'Page', background: '#ffffff', children: ['frame'] }],
  nodes: {
    frame: {
      id: 'frame',
      kind: 'frame',
      width: 200,
      height: 140,
      clip: true,
      fills: [{ kind: 'solid', color: '#ffffff' }],
      children: ['blue', 'yellow', 'coral', 'glass'],
    },
    blue: {
      id: 'blue',
      kind: 'rectangle',
      width: 200,
      height: 140,
      fills: [{ kind: 'solid', color: '#1438ab' }],
    },
    yellow: {
      id: 'yellow',
      kind: 'rectangle',
      width: 88,
      height: 140,
      transform: [1, 0, 0, 1, 112, 0],
      fills: [{ kind: 'solid', color: '#e3b840' }],
    },
    coral: {
      id: 'coral',
      kind: 'rectangle',
      width: 118,
      height: 21,
      transform: [1, 0, 0, 1, 40, 54],
      fills: [{ kind: 'solid', color: '#f54538' }],
    },
    glass: {
      id: 'glass',
      kind: 'rectangle',
      width: 104,
      height: 62,
      transform: [1, 0, 0, 1, 48, 39],
      radii: [12, 12, 12, 12],
      fills: [],
      effects: [
        {
          kind: 'glass',
          visible: true,
          radius: 8,
          color: '#000000',
          opacity: 1,
          sketchBackdrop: true,
          colorControls: {
            space: 'srgb',
            brightness: 0.18,
            contrast: 1,
            saturation: 1.22,
            hue: 0,
          },
          glass: {
            depth: 8,
            refraction: 0.55,
            dispersion: 0.21,
            lightAngle: 45,
            lightIntensity: 0.5,
            material: 'custom',
          },
        },
      ],
    },
  },
}

const withoutGlass = structuredClone(document)
withoutGlass.nodes.glass.effects = []

const samples: [number, number, number[]][] = [
  [100, 39, [222, 99, 127, 255]],
  [100, 40, [243, 81, 92, 255]],
  [100, 45, [119, 86, 168, 255]],
  [100, 48, [117, 86, 168, 255]],
  [100, 52, [155, 85, 146, 255]],
  [100, 60, [236, 82, 99, 255]],
  [100, 70, [220, 83, 108, 255]],
  [48, 70, [236, 96, 125, 255]],
  [49, 70, [218, 79, 108, 255]],
  [50, 70, [218, 80, 110, 255]],
  [52, 70, [217, 80, 111, 255]],
  [54, 70, [216, 80, 111, 255]],
  [58, 70, [215, 80, 112, 255]],
  [62, 70, [215, 80, 112, 255]],
  [151, 70, [255, 127, 87, 255]],
  [150, 70, [255, 114, 65, 255]],
  [148, 70, [255, 118, 64, 255]],
  [146, 70, [255, 119, 64, 255]],
  [142, 70, [255, 120, 64, 255]],
  [100, 100, [253, 98, 118, 255]],
  [100, 99, [192, 82, 128, 255]],
  [100, 94, [57, 88, 203, 255]],
  [100, 90, [58, 88, 203, 255]],
  [52, 42, [223, 95, 126, 255]],
  [148, 42, [239, 164, 79, 255]],
  [148, 97, [239, 171, 90, 255]],
  [70, 60, [232, 80, 102, 255]],
  [70, 85, [59, 79, 204, 255]],
  [110, 50, [185, 115, 122, 255]],
  [130, 70, [255, 119, 64, 255]],
  [135, 90, [255, 203, 61, 255]],
  [120, 80, [244, 162, 79, 255]],
]

function renderRgba(doc: object, rasterProfile: string) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(
      JSON.stringify({
        pageId: 'p',
        width: 200,
        height: 140,
        view: { x: 0, y: 0, zoom: 1 },
        rasterProfile,
      }),
    )
  } finally {
    engine.free()
  }
}

function renderPng(doc: object, request: Record<string, unknown>) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_region_png(
      JSON.stringify({
        pageId: 'p',
        bounds: { x: 0, y: 0, width: 200, height: 140 },
        scale: 1,
        ...request,
      }),
    )
  } finally {
    engine.free()
  }
}

test('Sketch glass backdrop export profiles match native samples and controls', () => {
  const expected = [
    ['analytic', '6992150ada587cc2d60bc8f4c50fe666c2bca086e20956d04ada818d068b0fc8'],
    ['figma', 'ce8286ae31302d0491d210c5a4e9ebe6ca42135acdff7a70a61dbc9dab5b95a4'],
    ['figmaSubpixel', '1255245cdf3c16b9cd6f0e675071b6b3b9152eefef223267517f326f47fd12b7'],
    ['figmaSoftware', 'ce8286ae31302d0491d210c5a4e9ebe6ca42135acdff7a70a61dbc9dab5b95a4'],
  ] as const
  const rendered = new Map<string, Uint8Array>()
  for (const [profile, digest] of expected) {
    const rgba = renderRgba(document, profile)
    rendered.set(profile, rgba)
    expect(sha256(rgba)).toBe(digest)
    let max = 0
    for (const [x, y, reference] of samples) {
      const index = (y * 200 + x) * 4
      let delta = 0
      for (let channel = 0; channel < 4; channel++) {
        delta = Math.max(delta, Math.abs(rgba[index + channel] - reference[channel]))
      }
      max = Math.max(max, delta)
    }
    expect(max, `${profile} native sample bound`).toBeLessThanOrEqual(20)
    const corner = (44 * 200 + 55) * 4
    let cornerDelta = 0
    for (let channel = 0; channel < 4; channel++) {
      cornerDelta = Math.max(
        cornerDelta,
        Math.abs(rgba[corner + channel] - [216, 78, 112, 255][channel]),
      )
    }
    expect(cornerDelta, `${profile} corner bound`).toBeLessThanOrEqual(4)
  }
  expect(rendered.get('figma')).toEqual(rendered.get('figmaSoftware'))
  expect(rendered.get('figma')).not.toEqual(rendered.get('analytic'))

  const png = renderPng(document, { rasterProfile: 'figmaSoftware' })
  const decoded = decodePngRgba(png)
  expect(decoded.width).toBe(200)
  expect(decoded.height).toBe(140)
  expect(decoded.rgba).toEqual(rendered.get('figmaSoftware'))
  for (let index = 3; index < decoded.rgba.length; index += 4) {
    expect(decoded.rgba[index]).toBe(255)
  }

  const controlDigest = 'be41b8a778f263ac2028de54c50cf5ff2741347347bfd3eeb4203f94a1fae6d1'
  for (const profile of ['analytic', 'figma', 'figmaSubpixel', 'figmaSoftware']) {
    const control = renderRgba(withoutGlass, profile)
    expect(sha256(control), `${profile} no-glass control`).toBe(controlDigest)
    const full = rendered.get(profile)!
    let inside = 0
    let outside = 0
    for (let y = 0; y < 140; y++) {
      for (let x = 0; x < 200; x++) {
        const at = (y * 200 + x) * 4
        const same = [0, 1, 2, 3].every(channel => full[at + channel] === control[at + channel])
        if (same) continue
        if (x >= 48 && x <= 152 && y >= 39 && y <= 101) inside++
        else outside++
      }
    }
    expect(outside, `${profile} glass containment`).toBe(0)
    expect(inside, `${profile} glass coverage`).toBeGreaterThan(2000)
  }
  const controlPng = renderPng(withoutGlass, {
    rasterProfile: 'figmaSoftware',
    nodeIds: ['frame'],
  })
  expect(sha256(decodePngRgba(controlPng).rgba)).toBe(controlDigest)

  for (const profile of rendered.keys()) {
    const bytes = renderPng(document, {
      bounds: { x: 48, y: 39, width: 104, height: 62 },
      nodeIds: ['glass'],
      rasterProfile: profile,
    })
    const image = decodePngRgba(bytes)
    expect(image.width).toBe(104)
    expect(image.height).toBe(62)
    expect(image.rgba.every(byte => byte === 0), `${profile} isolated glass`).toBe(true)
  }
})

// Use a single saved sRGB archive on both sides. A profile digest alone
// cannot detect a drift from the reference when changing the ray model.
test.skipIf(!process.env.SKETCHTOOL)('bound the 1× frame error and match isolated glass exactly against Sketch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'glass-2676-'))
  try {
    const file = join(dir, 'glass.sketch')
    const fixture = structuredClone(document)
    for (const node of Object.values(fixture.nodes)) Object.assign(node, { name: node.id })
    const files = unzipSync(export_sketch_json(JSON.stringify(fixture)))
    const metadata = JSON.parse(strFromU8(files['document.json']))
    files['document.json'] = strToU8(JSON.stringify({ ...metadata, colorSpace: 1 }))
    const page = Object.keys(files).find(p => p.startsWith('pages/') && p.endsWith('.json'))!
    const layers = JSON.parse(strFromU8(files[page])).layers[0].layers
    const glassId = layers.find((l: { name: string }) => l.name === 'glass').do_objectID
    const archive = zipSync(files)
    await writeFile(file, archive)
    const opened = parseDocumentJson(import_sketch_json(archive)).document
    const pageId = opened.pages[0].id
    const frame = opened.pages[0].children[0]
    const lens = opened.nodes[frame].children.at(-1)
    expect(opened.nodes[lens].name).toBe('glass')
    const native = async (name: string, width: number, height: number, id?: string) => {
      execFileSync(process.env.SKETCHTOOL!, [
        'export', id ? 'layers' : 'frames', file, '--formats=png', '--scales=1',
        `--output=${dir}`, ...(id ? [`--items=${id}`] : []),
      ], { timeout: 15_000 })
      return decodePngRgba8(await readFile(join(dir, `${name}.png`)), { width, height })
    }
    const reference = await native('frame', 200, 140)
    const transparent = await native('glass', 104, 62, glassId)
    expect(transparent.every(byte => byte === 0)).toBe(true)
    for (const rasterProfile of ['analytic', 'figmaSoftware']) {
      const isolated = renderPng(opened, {
        pageId, nodeIds: [lens], rasterProfile, bounds: { x: 48, y: 39, width: 104, height: 62 },
      })
      expect(Buffer.from(decodePngRgba(isolated).rgba).equals(transparent)).toBe(true)
      const png = renderPng(opened, { pageId, nodeIds: [frame], rasterProfile })
      const { rgba } = decodePngRgba(png)
      expect(rgba.length).toBe(reference.length)
      let worst = 0
      let over16 = 0
      let total = 0
      for (let i = 0; i < rgba.length; i += 4) {
        let delta = 0
        for (let c = 0; c < 4; c++) {
          delta = Math.max(delta, Math.abs(rgba[i + c] - reference[i + c]))
        }
        worst = Math.max(worst, delta)
        if (delta > 16) over16++
        total += delta
      }
      expect(worst, rasterProfile).toBeLessThanOrEqual(32)
      expect(over16, rasterProfile).toBeLessThanOrEqual(40)
      expect(total, rasterProfile).toBeLessThanOrEqual(12000)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 45_000)
