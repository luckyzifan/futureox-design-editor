import { describe, expect, test } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank } from '../../model'
import {
  openPlugin,
  parsePluginManifest,
  PLUGIN_LIMITS,
  PluginApiError,
  pluginApiCoverage,
  resolvePluginHostLimits,
  type PluginHooks,
} from './index'

const MANIFEST = parsePluginManifest({
  id: 'parity.figma-api-1220',
  name: 'Figma API Parity',
  main: 'code.js',
  api: '1.0.0',
  editorType: ['figma'],
})

async function runPlugin(
  main: string,
  editor = new Editor(blank('Figma API Parity')),
  hooks: PluginHooks = {},
) {
  const posted: unknown[] = []
  try {
    const controller = await openPlugin(
      editor,
      { manifest: MANIFEST, main, ui: null },
      {
        ...hooks,
        onPostMessage: message => {
          posted.push(message)
          hooks.onPostMessage?.(message)
        },
      },
    )
    controller.close()
    return { editor, status: 'ok' as const, code: null as string | null, error: null as string | null, posted }
  } catch (error) {
    return {
      editor,
      status: 'error' as const,
      code: error instanceof PluginApiError ? error.code : null,
      error: error instanceof Error ? error.message : String(error),
      posted,
    }
  }
}

describe('Figma Plugin API parity expansions', () => {
  test('1. layoutMode = GRID plus gridColumnCount/gridRowCount/gridColumns/gridRows read, write, and fail closed on invalid input', async () => {
    const editor = new Editor(blank('Grid Layout Parity'))
    try {
      const { status, error, posted } = await runPlugin(`
        const frame = figma.createFrame()
        frame.resize(600, 400)
        frame.layoutMode = 'GRID'
        frame.gridColumns = [{ type: 'FIXED', value: 120 }, { type: 'FLEX', value: 1 }, { type: 'HUG' }]
        frame.gridRows = '80px 2fr'
        const snap1 = {
          layoutMode: frame.layoutMode,
          gridColumnCount: frame.gridColumnCount,
          gridRowCount: frame.gridRowCount,
          gridColumns: frame.gridColumns,
          gridRows: frame.gridRows,
        }
        frame.gridColumnCount = 4
        frame.gridRowCount = 3
        const snap2 = {
          gridColumnCount: frame.gridColumnCount,
          gridRowCount: frame.gridRowCount,
          gridColumns: frame.gridColumns,
          gridRows: frame.gridRows,
        }
        figma.ui.postMessage({ id: frame.id, snap1, snap2 })
        figma.closePlugin('ok')
      `, editor)

      expect(error).toBeNull()
      expect(status).toBe('ok')
      const msg = posted[0] as {
        id: string
        snap1: { layoutMode: string; gridColumnCount: number; gridRowCount: number; gridColumns: unknown[]; gridRows: unknown[] }
        snap2: { gridColumnCount: number; gridRowCount: number; gridColumns: unknown[]; gridRows: unknown[] }
      }
      expect(msg.snap1.layoutMode).toBe('GRID')
      expect(msg.snap1.gridColumnCount).toBe(3)
      expect(msg.snap1.gridRowCount).toBe(2)
      expect(msg.snap1.gridColumns).toEqual([{ type: 'FIXED', value: 120 }, { type: 'FLEX', value: 1 }, { type: 'HUG' }])
      expect(msg.snap1.gridRows).toEqual([{ type: 'FIXED', value: 80 }, { type: 'FLEX', value: 2 }])

      expect(msg.snap2.gridColumnCount).toBe(4)
      expect(msg.snap2.gridRowCount).toBe(3)
      expect(msg.snap2.gridColumns).toHaveLength(4)
      expect(msg.snap2.gridRows).toHaveLength(3)

      const committed = editor.authoredDocument.nodes[msg.id]
      expect(committed.layout?.mode).toBe('grid')
      expect(committed.layout?.columns).toBe(4)
      expect(committed.layout?.gridColumns).toHaveLength(4)
      expect(committed.layout?.gridRows).toHaveLength(3)

      // Negative controls: setting grid properties before layoutMode = GRID or out-of-range counts fails closed.
      const badBeforeGrid = await runPlugin(`
        const f = figma.createFrame()
        f.gridColumnCount = 2
      `, editor)
      expect(badBeforeGrid.status).toBe('error')

      const badTrackCount = await runPlugin(`
        const f = figma.createFrame()
        f.layoutMode = 'GRID'
        f.gridColumnCount = 65
      `, editor)
      expect(badTrackCount.status).toBe('error')
    } finally {
      editor.dispose()
    }
  })

  test('2. modern effects (GLASS, NOISE, TEXTURE, PROGRESSIVE_BLUR) roundtrip cleanly and reject malformed configs', async () => {
    const editor = new Editor(blank('Effects Parity'))
    try {
      const { status, error, posted } = await runPlugin(`
        const rect = figma.createRectangle()
        rect.resize(200, 120)
        rect.effects = [
          {
            type: 'GLASS',
            visible: true,
            radius: 10,
            depth: 12,
            refraction: 0.75,
            dispersion: 0.25,
            lightAngle: 135,
            lightIntensity: 0.8,
            material: 'tinted',
            tintColor: { r: 0.2, g: 0.4, b: 0.8 },
          },
          {
            type: 'NOISE',
            visible: true,
            noiseType: 'DUOTONE',
            density: 0.45,
            noiseSize: [6, 8],
            color: { r: 1, g: 1, b: 1, a: 0.6 },
            secondaryColor: { r: 0, g: 0, b: 0 },
            seed: 42,
          },
          {
            type: 'TEXTURE',
            visible: true,
            radius: 5,
            noiseSize: 12,
            clipToShape: false,
            noise: 'perlin',
          },
          {
            type: 'PROGRESSIVE_BLUR',
            blurTarget: 'BACKGROUND',
            visible: true,
            radius: 16,
            start: [0, 0],
            end: [0, 120],
            startCount: 0,
            endCount: 4,
            smooth: true,
          },
        ]
        figma.ui.postMessage({ id: rect.id, effects: rect.effects })
        figma.closePlugin('ok')
      `, editor)

      expect(error).toBeNull()
      expect(status).toBe('ok')
      const msg = posted[0] as { id: string; effects: Array<Record<string, unknown>> }
      expect(msg.effects.map(e => e.type)).toEqual(['GLASS', 'NOISE', 'TEXTURE', 'PROGRESSIVE_BLUR'])
      expect(msg.effects[0]).toMatchObject({
        type: 'GLASS',
        radius: 10,
        depth: 12,
        refraction: 0.75,
        dispersion: 0.25,
        lightAngle: 135,
        lightIntensity: 0.8,
        material: 'tinted',
      })
      expect(msg.effects[1]).toMatchObject({
        type: 'NOISE',
        noiseType: 'DUOTONE',
        density: 0.45,
        noiseSize: [6, 8],
        seed: 42,
      })
      expect(msg.effects[2]).toMatchObject({
        type: 'TEXTURE',
        radius: 5,
        noiseSize: 12,
        clipToShape: false,
        noise: 'perlin',
      })
      expect(msg.effects[3]).toMatchObject({
        type: 'PROGRESSIVE_BLUR',
        blurTarget: 'BACKGROUND',
        radius: 16,
        start: [0, 0],
        end: [0, 120],
        startCount: 0,
        endCount: 4,
        smooth: true,
      })

      const committed = editor.authoredDocument.nodes[msg.id]
      expect(committed.effects).toHaveLength(4)
      expect(committed.effects[0].kind).toBe('glass')
      expect(committed.effects[0].glass?.material).toBe('tinted')
      expect(committed.effects[1].kind).toBe('noise')
      expect(committed.effects[1].noise?.mode).toBe('duotone')
      expect(committed.effects[2].kind).toBe('texture')
      expect(committed.effects[2].texture?.noise).toBe('perlin')
      expect(committed.effects[3].kind).toBe('background-blur')
      expect(committed.effects[3].gradientBlur?.endCount).toBe(4)

      // Negative control: secondaryColor on MONOTONE noise fails closed.
      const badNoise = await runPlugin(`
        const r = figma.createRectangle()
        r.effects = [{ type: 'NOISE', noiseType: 'MONOTONE', secondaryColor: { r: 1, g: 0, b: 0 } }]
      `, editor)
      expect(badNoise.status).toBe('error')

      // Negative control: unknown effect type fails closed.
      const badEffect = await runPlugin(`
        const r = figma.createRectangle()
        r.effects = [{ type: 'UNKNOWN_FX' }]
      `, editor)
      expect(badEffect.status).toBe('error')
    } finally {
      editor.dispose()
    }
  })

  test('3. TextNode.textCase and ranges support TITLE, SMALL_CAPS, SMALL_CAPS_FORCED and reject invalid values', async () => {
    const editor = new Editor(blank('TextCase Parity'))
    try {
      const { status, error, posted } = await runPlugin(`
        const t1 = figma.createText()
        t1.characters = 'hello world'
        t1.textCase = 'TITLE'

        const t2 = figma.createText()
        t2.characters = 'Small Caps'
        t2.textCase = 'SMALL_CAPS'

        const t3 = figma.createText()
        t3.characters = 'Forced Small Caps'
        t3.textCase = 'SMALL_CAPS_FORCED'
        t3.setRangeTextCase(0, 6, 'TITLE')
        t3.setRangeTextCase(7, 12, 'SMALL_CAPS')

        const style = figma.createTextStyle()
        style.textCase = 'SMALL_CAPS_FORCED'

        figma.ui.postMessage({
          ids: [t1.id, t2.id, t3.id],
          cases: [t1.textCase, t2.textCase, t3.textCase],
          range0: t3.getRangeTextCase(0, 6),
          range1: t3.getRangeTextCase(7, 12),
          styleCase: style.textCase,
        })
        figma.closePlugin('ok')
      `, editor)

      expect(error).toBeNull()
      expect(status).toBe('ok')
      const msg = posted[0] as { ids: string[]; cases: string[]; range0: string; range1: string; styleCase: string }
      expect(msg.cases).toEqual(['TITLE', 'SMALL_CAPS', 'SMALL_CAPS_FORCED'])
      expect(msg.range0).toBe('TITLE')
      expect(msg.range1).toBe('SMALL_CAPS')
      expect(msg.styleCase).toBe('SMALL_CAPS_FORCED')

      expect(editor.authoredDocument.nodes[msg.ids[0]].textStyle?.textCase).toBe('title')
      expect(editor.authoredDocument.nodes[msg.ids[1]].textStyle?.textCase).toBe('smallCaps')
      expect(editor.authoredDocument.nodes[msg.ids[2]].textStyle?.textCase).toBe('smallCapsForced')

      const badCase = await runPlugin(`
        const t = figma.createText()
        t.textCase = 'INVERTED'
      `, editor)
      expect(badCase.status).toBe('error')
    } finally {
      editor.dispose()
    }
  })

  test('4. strokeCap supports arrow markers (ARROW_LINES, ARROW_EQUILATERAL, TRIANGLE_FILLED, DIAMOND_FILLED, CIRCLE_FILLED)', async () => {
    const editor = new Editor(blank('StrokeCap Parity'))
    try {
      const { status, error, posted } = await runPlugin(`
        const caps = ['ARROW_LINES', 'ARROW_EQUILATERAL', 'TRIANGLE_FILLED', 'DIAMOND_FILLED', 'CIRCLE_FILLED']
        const out = []
        for (const cap of caps) {
          const line = figma.createLine()
          line.strokes = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }]
          line.strokeCap = cap
          out.push({ id: line.id, cap: line.strokeCap })
        }
        // Also verify setting strokeCap before strokes propagates cleanly.
        const pre = figma.createLine()
        pre.strokeCap = 'DIAMOND_FILLED'
        pre.strokes = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }]
        out.push({ id: pre.id, cap: pre.strokeCap })
        figma.ui.postMessage(out)
        figma.closePlugin('ok')
      `, editor)

      expect(error).toBeNull()
      expect(status).toBe('ok')
      const out = posted[0] as Array<{ id: string; cap: string }>
      expect(out.map(item => item.cap)).toEqual([
        'ARROW_LINES',
        'ARROW_EQUILATERAL',
        'TRIANGLE_FILLED',
        'DIAMOND_FILLED',
        'CIRCLE_FILLED',
        'DIAMOND_FILLED',
      ])
      expect(editor.authoredDocument.nodes[out[0].id].strokes[0].endMarker).toBe('arrow')
      expect(editor.authoredDocument.nodes[out[1].id].strokes[0].endMarker).toBe('triangle')
      expect(editor.authoredDocument.nodes[out[2].id].strokes[0].endMarker).toBe('triangle')
      expect(editor.authoredDocument.nodes[out[3].id].strokes[0].endMarker).toBe('diamond')
      expect(editor.authoredDocument.nodes[out[4].id].strokes[0].endMarker).toBe('circle')
      expect(editor.authoredDocument.nodes[out[5].id].strokes[0].endMarker).toBe('diamond')

      const badCap = await runPlugin(`
        const line = figma.createLine()
        line.strokeCap = 'WASHI_TAPE_1'
      `, editor)
      expect(badCap.status).toBe('error')
    } finally {
      editor.dispose()
    }
  })

  test('5. resize(w, h) solves child constraints while resizeWithoutConstraints(w, h) leaves children untouched', async () => {
    const editor = new Editor(blank('Constraint Resize Parity'))
    try {
      const { status, error, posted } = await runPlugin(`
        const frameA = figma.createFrame()
        frameA.resizeWithoutConstraints(200, 100)
        const maxStretch = figma.createRectangle()
        maxStretch.x = 140
        maxStretch.y = 10
        maxStretch.resizeWithoutConstraints(40, 80)
        maxStretch.constraints = { horizontal: 'MAX', vertical: 'STRETCH' }
        frameA.appendChild(maxStretch)

        const centerScale = figma.createRectangle()
        centerScale.x = 50
        centerScale.y = 20
        centerScale.resizeWithoutConstraints(100, 40)
        centerScale.constraints = { horizontal: 'CENTER', vertical: 'SCALE' }
        frameA.appendChild(centerScale)

        // Constraint-respecting resize: 200x100 -> 400x200
        frameA.resize(400, 200)

        const frameB = figma.createFrame()
        frameB.resizeWithoutConstraints(200, 100)
        const fixedChild = figma.createRectangle()
        fixedChild.x = 140
        fixedChild.y = 10
        fixedChild.resizeWithoutConstraints(40, 80)
        fixedChild.constraints = { horizontal: 'MAX', vertical: 'STRETCH' }
        frameB.appendChild(fixedChild)

        // Non-constraint resize: child must keep original x/y/w/h even after commit!
        frameB.resizeWithoutConstraints(400, 200)

        figma.ui.postMessage({
          maxStretchId: maxStretch.id,
          centerScaleId: centerScale.id,
          fixedChildId: fixedChild.id,
          stagedMaxStretch: { x: maxStretch.x, y: maxStretch.y, w: maxStretch.width, h: maxStretch.height },
          stagedCenterScale: { x: centerScale.x, y: centerScale.y, w: centerScale.width, h: centerScale.height },
          stagedFixedChild: { x: fixedChild.x, y: fixedChild.y, w: fixedChild.width, h: fixedChild.height },
        })
        figma.closePlugin('ok')
      `, editor)

      expect(error).toBeNull()
      expect(status).toBe('ok')
      const msg = posted[0] as {
        maxStretchId: string
        centerScaleId: string
        fixedChildId: string
        stagedMaxStretch: { x: number; y: number; w: number; h: number }
        stagedCenterScale: { x: number; y: number; w: number; h: number }
        stagedFixedChild: { x: number; y: number; w: number; h: number }
      }

      // MAX horizontal: 140 + (400 - 200) = 340, width 40. STRETCH vertical: y 10, height 80 + (200 - 100) = 180.
      expect(msg.stagedMaxStretch).toEqual({ x: 340, y: 10, w: 40, h: 180 })
      // CENTER horizontal: 50 + (400 - 200) / 2 = 150, width 100. SCALE vertical (2x): y 40, height 80.
      expect(msg.stagedCenterScale).toEqual({ x: 150, y: 40, w: 100, h: 80 })
      // resizeWithoutConstraints: child remains completely untouched.
      expect(msg.stagedFixedChild).toEqual({ x: 140, y: 10, w: 40, h: 80 })

      // Verify committed document geometry matches too!
      const committedMax = editor.authoredDocument.nodes[msg.maxStretchId]
      expect(committedMax.transform[4]).toBeCloseTo(340, 6)
      expect(committedMax.height).toBeCloseTo(180, 6)
      const committedFixed = editor.authoredDocument.nodes[msg.fixedChildId]
      expect(committedFixed.transform[4]).toBeCloseTo(140, 6)
      expect(committedFixed.height).toBeCloseTo(80, 6)
    } finally {
      editor.dispose()
    }
  })

  test('6. findNodes traversal limit defaults to 10,000, honors host-only narrowing, never widens, and throws structured plugin_limit', async () => {
    expect(PLUGIN_LIMITS.findNodes).toBe(10_000)
    expect(resolvePluginHostLimits().findNodes).toBe(10_000)
    expect(resolvePluginHostLimits({ findNodes: 500 }).findNodes).toBe(500)
    // Narrowing policy never widens beyond host hard cap.
    expect(resolvePluginHostLimits({ findNodes: 99_999 }).findNodes).toBe(10_000)

    const editor = new Editor(blank('Find Limit Parity'))
    try {
      // Seed 5 rectangles on current page
      const seed = await runPlugin(`
        for (let i = 0; i < 5; i++) figma.createRectangle()
        figma.closePlugin('seeded')
      `, editor)
      expect(seed.status).toBe('ok')

      // Within host-narrowed limit (5): succeeds
      const withinLimit = await runPlugin(
        `
          const nodes = figma.currentPage.findAll()
          figma.ui.postMessage({ count: nodes.length })
          figma.closePlugin('ok')
        `,
        editor,
        { limits: { findNodes: 5 } },
      )
      expect(withinLimit.status).toBe('ok')
      expect((withinLimit.posted[0] as { count: number }).count).toBe(5)

      // Exceeding host-narrowed limit (3 < 5): fails closed with structured plugin_limit error!
      const overflow = await runPlugin(
        `
          figma.currentPage.findAll()
          figma.closePlugin('should-not-reach')
        `,
        editor,
        { limits: { findNodes: 3 } },
      )
      expect(overflow.status).toBe('error')
      expect(overflow.code).toBe('plugin_limit')
      expect(overflow.error).toContain('3')

      // Verify coverage table stays honest and includes new grid properties.
      const rows = pluginApiCoverage().entries
      const byApi = new Map(rows.map(r => [r.api, r]))
      expect(byApi.get('FrameNode.layoutMode')?.status).toBe('supported')
      expect(byApi.get('FrameNode.gridColumnCount')?.status).toBe('supported')
      expect(byApi.get('SceneNode.effects')?.status).toBe('supported')
      expect(byApi.get('SceneNode.strokeCap')?.status).toBe('supported')
      expect(byApi.get('TextNode.textCase')?.status).toBe('supported')
      expect(byApi.get('SceneNode.resize')?.status).toBe('supported')
      expect(byApi.get('figma.currentPage.findAll')?.notes).toContain('10,000')
    } finally {
      editor.dispose()
    }
  })
})

test('document queries honor the same host traversal limit across page and node visits', async () => {
  const doc = blank('Search Roots')
  doc.pages[0].name = 'First'
  const second = blank('Second').pages[0]
  second.name = 'Second'
  doc.pages.push(second)
  const editor = new Editor(doc)
  try {
    const seed = await runPlugin(`
      const a = figma.createRectangle(); a.name = 'A'
      const b = figma.createRectangle(); b.name = 'B'
      figma.root.children[1].appendChild(b)
      figma.closePlugin()
    `, editor)
    expect(seed.status).toBe('ok')
    const before = encodeDocumentBinary(editor.authoredDocument)
    const normal = await runPlugin(`
      const root = figma.root
      figma.ui.postMessage({
        order: root.findAll().map(n => n.name),
        first: root.findOne(n => n.name === 'B')?.name,
        missing: root.findOne(n => n.name === 'Missing'),
        criteria: root.findAllWithCriteria({ types: ['RECTANGLE'] }).map(n => n.name)
      })
    `, editor, { limits: { findNodes: 4 } })
    expect(normal.status).toBe('ok')
    expect(normal.posted[0]).toEqual({ order: ['First', 'A', 'Second', 'B'], first: 'B', missing: null, criteria: ['A', 'B'] })

    const early = await runPlugin(`
      figma.ui.postMessage(figma.root.findOne(n => n.name === 'First') === figma.root.children[0])
    `, editor, { limits: { findNodes: 1 } })
    expect(early.status).toBe('ok')
    expect(early.posted[0]).toBe(true)
    for (const query of [
      'findAll()', 'findOne(n => n.name === "B")',
      'findOne(n => n.name === "Missing")', 'findAllWithCriteria({ types: ["RECTANGLE"] })',
    ]) {
      const capped = await runPlugin('figma.root.' + query, editor, { limits: { findNodes: 3 } })
      expect(capped.status).toBe('error')
      expect(capped.code).toBe('plugin_limit')
      expect(capped.error).toContain('more than 3 nodes')
    }
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  } finally { editor.dispose() }
})
