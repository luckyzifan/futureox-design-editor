import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { resourceLimits } from '../../resource-budget'
import { openPlugin, parsePluginManifest, PLUGIN_LIMITS, resolvePluginHostLimits, type PluginBundle } from './index'

const editors: Editor[] = []

function makeEditor() {
  const ed = new Editor(blank('Plugin Host 2168'))
  editors.push(ed)
  return ed
}

function makeBundle(name: string, main: string, extra: Record<string, unknown> = {}): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name,
      id: `local.test.${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      ...extra,
    }),
    main,
    ui: null,
  }
}

/** Builds a valid 1x1 PNG padded with a standard ancillary tEXt chunk to exceed 256 KiB. */
function makePaddedPng(targetBytes: number): Uint8Array {
  const basePng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
    0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54,
    0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
    0x0d, 0x0a, 0x2d, 0xb4,
    0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
    0xae, 0x42, 0x60, 0x82,
  ])
  if (targetBytes <= basePng.length) return basePng
  const iendLen = 12
  const payloadLen = targetBytes - basePng.length - 12
  const out = new Uint8Array(basePng.length + 12 + payloadLen)
  out.set(basePng.subarray(0, basePng.length - iendLen), 0)
  const chunkOffset = basePng.length - iendLen
  const view = new DataView(out.buffer)
  view.setUint32(chunkOffset, payloadLen, false)
  out[chunkOffset + 4] = 0x74 // 't'
  out[chunkOffset + 5] = 0x45 // 'E'
  out[chunkOffset + 6] = 0x58 // 'X'
  out[chunkOffset + 7] = 0x74 // 't'
  out.fill(0x41, chunkOffset + 8, chunkOffset + 8 + payloadLen)
  out.set(basePng.subarray(basePng.length - iendLen), chunkOffset + 12 + payloadLen)
  return out
}

describe('Plugin rich host fixes (#2168)', () => {
  afterEach(() => {
    for (const ed of editors.splice(0)) ed.dispose()
  })

  it('raises host-owned image & export caps while enforcing narrowing-only host overrides', async () => {
    const imageLimit = resourceLimits().maxPluginImageBytes
    expect(PLUGIN_LIMITS.imageBytes).toBe(imageLimit)
    expect(imageLimit).toBeGreaterThanOrEqual(8 * 1024 * 1024)
    expect(PLUGIN_LIMITS.exportBase64Chars).toBe(imageLimit + Math.ceil(imageLimit / 3))

    // Host policy helper narrows only and never widens above PLUGIN_LIMITS.
    const widened = resolvePluginHostLimits({ imageBytes: 512 * 1024 * 1024, exportBase64Chars: 512 * 1024 * 1024 })
    expect(widened.imageBytes).toBe(PLUGIN_LIMITS.imageBytes)
    expect(widened.exportBase64Chars).toBe(PLUGIN_LIMITS.exportBase64Chars)
    const narrowed = resolvePluginHostLimits({ imageBytes: 128 * 1024 })
    expect(narrowed.imageBytes).toBe(128 * 1024)

    // Real >256 KiB PNG succeeds under the memory-derived host cap.
    const png320k = makePaddedPng(320 * 1024)
    const b64 = Buffer.from(png320k).toString('base64')
    const current = makeEditor()
    const run = await openPlugin(current, makeBundle('Large Image', `
      const bytes = figma.base64Decode(${JSON.stringify(b64)})
      const reencoded = figma.base64Encode(bytes)
      if (reencoded.length !== ${b64.length}) throw new Error('base64 roundtrip mismatch')
      const img = figma.createImage(bytes)
      const rect = figma.createRectangle()
      rect.fills = [{ type: 'IMAGE', imageHash: img.hash, scaleMode: 'FILL' }]
      figma.closePlugin(img.hash)
    `))
    expect(run.closeMessage).toBeTruthy()
    const createdNodes = Object.values(current.state.doc.nodes)
    expect(createdNodes).toHaveLength(1)
    expect(createdNodes[0].fills[0]?.kind).toBe('image')
    run.close()

    // Narrowed host limit fails closed with plugin_limit on the same 320 KiB image.
    const strictEditor = makeEditor()
    await expect(openPlugin(strictEditor, makeBundle('Narrowed Image', `
      const bytes = figma.base64Decode(${JSON.stringify(b64)})
      figma.createImage(bytes)
    `), { limits: { imageBytes: 64 * 1024 } })).rejects.toMatchObject({ code: 'plugin_limit' })
  })

  it('computes accurate figma.viewport.center, zoom, and scrollAndZoomIntoView from real host viewport size', async () => {
    const current = makeEditor()
    current.setViewportSize(1200, 800)
    current.set({ view: { x: 100, y: 50, zoom: 2 } })

    // True visible center at view=(100, 50, zoom=2) for 1200x800 viewport:
    // center.x = (600 - 100) / 2 = 250, center.y = (400 - 50) / 2 = 175.
    const run = await openPlugin(current, makeBundle('Viewport', `
      const initial = figma.viewport.center
      if (Math.abs(initial.x - 250) > 0.01 || Math.abs(initial.y - 175) > 0.01) {
        throw new Error('Wrong initial center: ' + JSON.stringify(initial))
      }
      // Setting center moves view so new visible center is (500, 300).
      figma.viewport.center = { x: 500, y: 300 }
      const moved = figma.viewport.center
      if (Math.abs(moved.x - 500) > 0.01 || Math.abs(moved.y - 300) > 0.01) {
        throw new Error('Wrong moved center: ' + JSON.stringify(moved))
      }
      // Changing zoom keeps the visible center pinned at (500, 300).
      figma.viewport.zoom = 4
      const zoomed = figma.viewport.center
      if (Math.abs(zoomed.x - 500) > 0.01 || Math.abs(zoomed.y - 300) > 0.01) {
        throw new Error('Zoom drifted center: ' + JSON.stringify(zoomed))
      }
      // scrollAndZoomIntoView frames a remote rectangle cleanly (adjusting both center & zoom).
      const target = figma.createRectangle()
      target.x = 2000
      target.y = 1000
      target.resize(400, 200)
      figma.viewport.scrollAndZoomIntoView([target])
      const fittedCenter = figma.viewport.center
      const fittedZoom = figma.viewport.zoom
      figma.closePlugin(JSON.stringify({ fittedCenter, fittedZoom }))
    `))

    const result = JSON.parse(run.closeMessage!)
    // Rectangle center is (2200, 1100).
    expect(result.fittedCenter.x).toBeCloseTo(2200, 0)
    expect(result.fittedCenter.y).toBeCloseTo(1100, 0)
    expect(result.fittedZoom).toBeGreaterThan(0.5)
    expect(result.fittedZoom).toBeLessThan(4)
    run.close()
  })

  it('supports figma.createGridStyle, getLocalGridStyles, and FrameNode.gridStyleId with undo', async () => {
    const current = makeEditor()
    const run = await openPlugin(current, makeBundle('Grid Styles', `
      (async () => {
        const grid = figma.createGridStyle()
        grid.name = '12 Column Grid'
        grid.description = 'Desktop layout'
        grid.layoutGrids = [
          { pattern: 'COLUMNS', sectionSize: 64, count: 12, gutterSize: 16, offset: 24, alignment: 'STRETCH', visible: true }
        ]
        const frame = figma.createFrame()
        frame.resize(1200, 800)
        frame.gridStyleId = grid.id
        const listed = figma.getLocalGridStyles()
        const byId = figma.getStyleById(grid.id)
        const asyncListed = await figma.getLocalGridStylesAsync()
        figma.closePlugin(JSON.stringify({
          id: grid.id,
          frameGridStyleId: frame.gridStyleId,
          frameGridsCount: frame.layoutGrids.length,
          listedCount: listed.length,
          asyncCount: asyncListed.length,
          byIdName: byId && byId.name,
          byIdType: byId && byId.type,
        }))
      })()
    `))
    const out = JSON.parse(run.closeMessage!)
    expect(out).toMatchObject({
      frameGridStyleId: out.id,
      frameGridsCount: 1,
      listedCount: 1,
      asyncCount: 1,
      byIdName: '12 Column Grid',
      byIdType: 'GRID',
    })
    run.close()

    // Undo cleanly removes the grid style and frame in one transaction.
    current.undo()
    expect(Object.keys(current.state.doc.nodes)).toHaveLength(0)
  })

  it('shares Figma grid styles with designSystem, persists descriptions, and detaches on delete', async () => {
    const current = makeEditor()
    const run = await openPlugin(current, makeBundle('Grid Styles Shared', `
      const grid = figma.createGridStyle()
      grid.name = 'Responsive'
      grid.description = 'Shared desktop grid'
      grid.layoutGrids = [
        { pattern: 'COLUMNS', sectionSize: 80, count: 4, gutterSize: 12, offset: 16, alignment: 'STRETCH', visible: true, color: { r: 1, g: 0, b: 0, a: 0.2 } }
      ]
      const frame = figma.createFrame()
      frame.gridStyleId = grid.id
      const rect = figma.createRectangle()
      let kindError = ''
      try { rect.gridStyleId = grid.id } catch (error) { kindError = String(error && error.message || error) }
      grid.layoutGrids = [
        { pattern: 'COLUMNS', sectionSize: 80, count: 8, gutterSize: 12, offset: 32, alignment: 'STRETCH', visible: true, color: { r: 1, g: 0, b: 0, a: 0.2 } }
      ]
      const paint = figma.createPaintStyle()
      paint.name = 'Brand'
      paint.description = 'Primary brand paint'
      figma.closePlugin(JSON.stringify({
        id: grid.id, frameId: frame.id, rectId: rect.id, paintId: paint.id,
        kindError, updatedFrameCount: frame.layoutGrids[0].count,
        layout: frame.layoutGrids[0], description: grid.description,
      }))
    `))
    const out = JSON.parse(run.closeMessage!)
    expect(out.kindError).toContain('invalid_kind')
    const shared = current.state.doc.designSystem?.styles?.[out.id]
    expect(shared?.kind).toBe('grid')
    expect(shared?.value).toEqual([expect.objectContaining({ axis: 'column', count: 8, gutter: 12, margin: 32, opacity: 0.2, color: '#ff0000' })])
    expect(current.state.doc.nodes[out.frameId].styleRefs?.layoutGrids).toBe(out.id)
    expect(out.updatedFrameCount).toBe(8)
    expect(out.layout).toMatchObject({ pattern: 'COLUMNS', sectionSize: 80, count: 8, gutterSize: 12, offset: 32, alignment: 'STRETCH', visible: true })
    expect(out.layout.color).toMatchObject({ r: 1, g: 0, b: 0 })
    expect(out.layout.color.a).toBeCloseTo(0.2, 5)
    expect(out.description).toBe('Shared desktop grid')
    run.close()

    const reopened = await openPlugin(current, makeBundle('Grid Styles Reopen', `
      const grid = figma.getStyleById(${JSON.stringify(out.id)})
      const paint = figma.getStyleById(${JSON.stringify(out.paintId)})
      const list = figma.getLocalGridStyles()
      const frame = figma.getNodeById(${JSON.stringify(out.frameId)})
      figma.closePlugin(JSON.stringify({
        type: grid.type, name: grid.name, description: grid.description,
        count: grid.layoutGrids[0].count, list: list.length,
        paintDescription: paint.description, frameGridStyleId: frame.gridStyleId,
      }))
    `))
    expect(JSON.parse(reopened.closeMessage!)).toMatchObject({
      type: 'GRID', name: 'Responsive', description: 'Shared desktop grid', count: 8,
      list: 1, paintDescription: 'Primary brand paint', frameGridStyleId: out.id,
    })
    reopened.close()

    const deleted = await openPlugin(current, makeBundle('Grid Styles Delete', `
      figma.getStyleById(${JSON.stringify(out.id)}).remove()
      const frame = figma.getNodeById(${JSON.stringify(out.frameId)})
      figma.closePlugin(JSON.stringify({ gridStyleId: frame.gridStyleId }))
    `))
    expect(JSON.parse(deleted.closeMessage!)).toEqual({ gridStyleId: '' })
    expect(current.state.doc.designSystem?.styles?.[out.id]).toBeUndefined()
    expect(current.state.doc.nodes[out.frameId].styleRefs?.layoutGrids).toBeUndefined()
    deleted.close()
  })

  it('supports SceneNode.strokeStyleId get/set/clear and resolves paint-only shared style strokes (#5072)', async () => {
    const current = makeEditor()
    const run = await openPlugin(current, makeBundle('Stroke Style', `
      const style = figma.createPaintStyle()
      style.name = 'Brand Border'
      style.paints = [{ type: 'SOLID', color: { r: 0.1, g: 0.4, b: 0.9 } }]
      const rect = figma.createRectangle()
      rect.strokeStyleId = style.id
      const bound = rect.strokeStyleId
      rect.strokeStyleId = ''
      const cleared = rect.strokeStyleId
      rect.strokeStyleId = style.id
      figma.closePlugin(JSON.stringify({ styleId: style.id, bound, cleared, reBound: rect.strokeStyleId, rectId: rect.id }))
    `))
    const out = JSON.parse(run.closeMessage!)
    expect(out.bound).toBe(out.styleId)
    expect(out.cleared).toBe('')
    expect(out.reBound).toBe(out.styleId)
    const docNode = current.state.doc.nodes[out.rectId]
    expect(docNode.styleRefs?.strokes).toBe(out.styleId)
    const shared = current.state.doc.designSystem?.styles?.[out.styleId]
    expect(shared?.kind).toBe('paint')
    if (shared?.kind === 'paint') {
      expect(shared.strokes).toBeUndefined()
    }
    expect(docNode.strokes).toHaveLength(1)
    expect(docNode.strokes[0].paint.color).toBe('#1a66e6')
    run.close()
  })

  it('returns real persisted fontSize from getLocalTextStyles instead of hardcoded 16', async () => {
    const current = makeEditor()
    const run = await openPlugin(current, makeBundle('Text Style FontSize', `
      const heading = figma.createTextStyle()
      heading.name = 'H1'
      heading.fontSize = 36
      const caption = figma.createTextStyle()
      caption.name = 'Caption'
      caption.fontSize = 11
      const styles = figma.getLocalTextStyles()
      figma.closePlugin(JSON.stringify(styles.map(s => ({ name: s.name, fontSize: s.fontSize }))))
    `))
    const styles = JSON.parse(run.closeMessage!)
    expect(styles).toEqual([
      { name: 'H1', fontSize: 36 },
      { name: 'Caption', fontSize: 11 },
    ])
    run.close()
  })

  it('accepts italic and oblique font styles in loadFontAsync and writes italic text runs', async () => {
    const current = makeEditor()
    const poppinsRegular = readFileSync(new URL('../../../public/fonts/poppins/Poppins-Regular.ttf', import.meta.url))
    const italicFace = { id: 'sys-pop-italic', family: 'Poppins', style: 'Italic', index: 0, weight: 400, italic: true }

    const run = await openPlugin(current, makeBundle('Italic Font', `
      (async () => {
        await figma.loadFontAsync({ family: 'Noto Sans SC', style: 'Italic' })
        await figma.loadFontAsync({ family: 'Noto Sans SC', style: 'Bold Italic' })
        await figma.loadFontAsync({ family: 'Poppins', style: 'Italic' })
        const t1 = figma.createText()
        t1.fontName = { family: 'Noto Sans SC', style: 'Bold Italic' }
        t1.characters = 'Emphasized'
        const t2 = figma.createText()
        t2.fontName = { family: 'Poppins', style: 'Italic' }
        t2.characters = 'System italic'
        figma.closePlugin(JSON.stringify({
          t1Id: t1.id,
          t1Font: t1.fontName,
          t2Id: t2.id,
          t2Font: t2.fontName,
        }))
      })()
    `), {
      systemFonts: {
        list: async () => [italicFace],
        read: async req => (req.id === italicFace.id ? { face: italicFace, data: poppinsRegular.toString('base64') } : null),
      },
    })
    const out = JSON.parse(run.closeMessage!)
    expect(out.t1Font).toEqual({ family: 'Noto Sans SC', style: 'Bold Italic' })
    expect(out.t2Font.style).toBe('Italic')
    expect(out.t2Font.family).toMatch(/^Poppins/)
    const n1 = current.state.doc.nodes[out.t1Id]
    expect(n1.textRuns?.[0]?.italic).toBe(true)
    expect(n1.textStyle?.weight).toBe(700)
    const n2 = current.state.doc.nodes[out.t2Id]
    expect(n2.textRuns?.[0]?.italic).toBe(true)
    run.close()
  })

  it('adapts SceneNode.layoutGrow to parent primary axis (HORIZONTAL -> width, VERTICAL -> height)', async () => {
    const current = makeEditor()
    const run = await openPlugin(current, makeBundle('Layout Grow Axis', `
      const hFrame = figma.createFrame()
      hFrame.layoutMode = 'HORIZONTAL'
      const hChild = figma.createRectangle()
      hFrame.appendChild(hChild)
      hChild.layoutGrow = 1

      const vFrame = figma.createFrame()
      vFrame.layoutMode = 'VERTICAL'
      const vChild = figma.createRectangle()
      vFrame.appendChild(vChild)
      vChild.layoutGrow = 1

      figma.closePlugin(JSON.stringify({
        hChildId: hChild.id,
        vChildId: vChild.id,
        hGrow: hChild.layoutGrow,
        vGrow: vChild.layoutGrow,
      }))
    `))
    const out = JSON.parse(run.closeMessage!)
    expect(out.hGrow).toBe(1)
    expect(out.vGrow).toBe(1)
    expect(current.state.doc.nodes[out.hChildId].sizing?.width).toBe('fill')
    expect(current.state.doc.nodes[out.hChildId].sizing?.height).not.toBe('fill')
    expect(current.state.doc.nodes[out.vChildId].sizing?.height).toBe('fill')
    expect(current.state.doc.nodes[out.vChildId].sizing?.width).not.toBe('fill')
    run.close()
  })

  it('honors figma.skipInvisibleInstanceChildren and supports fill/stroke boundVariables', async () => {
    const current = makeEditor()
    const run = await openPlugin(current, makeBundle('Instance And Vars', `
      const comp = figma.createComponent()
      const hidden = figma.createRectangle()
      hidden.name = 'SecretChild'
      hidden.visible = false
      comp.appendChild(hidden)
      const inst = comp.createInstance()

      figma.skipInvisibleInstanceChildren = false
      const foundWhenFalse = inst.findAll(n => n.name === 'SecretChild').length
      figma.skipInvisibleInstanceChildren = true
      const foundWhenTrue = inst.findAll(n => n.name === 'SecretChild').length

      const col = figma.variables.createVariableCollection('Colors')
      const primary = figma.variables.createVariable('brand/primary', col, 'COLOR')
      primary.setValueForMode(col.defaultModeId, { r: 0.2, g: 0.5, b: 0.9, a: 1 })
      const box = figma.createRectangle()
      box.fills = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }]
      box.strokes = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }]
      box.setBoundVariable('fills', primary)
      box.setBoundVariable('strokes', primary)
      const bound = box.boundVariables

      figma.closePlugin(JSON.stringify({
        foundWhenFalse,
        foundWhenTrue,
        fillBound: bound.fills && bound.fills[0],
        strokeBound: bound.strokes && bound.strokes[0],
        primaryId: primary.id,
      }))
    `))
    const out = JSON.parse(run.closeMessage!)
    expect(out.foundWhenFalse).toBe(1)
    expect(out.foundWhenTrue).toBe(0)
    expect(out.fillBound).toEqual({ type: 'VARIABLE_ALIAS', id: out.primaryId })
    expect(out.strokeBound).toEqual({ type: 'VARIABLE_ALIAS', id: out.primaryId })
    run.close()
  })

  it('skips the whole subtree of an invisible instance child', async () => {
    const current = makeEditor()
    const run = await openPlugin(current, makeBundle('Hidden Instance Subtree', `
      const comp = figma.createComponent()
      const inner = figma.createRectangle()
      inner.name = 'VisibleGrandchild'
      const hiddenGroup = figma.createFrame()
      hiddenGroup.name = 'HiddenGroup'
      hiddenGroup.visible = false
      hiddenGroup.appendChild(inner)
      comp.appendChild(hiddenGroup)
      const inst = comp.createInstance()

      figma.skipInvisibleInstanceChildren = true
      const byName = inst.findAll(n => n.name === 'VisibleGrandchild').length
      const byCriteria = inst.findAllWithCriteria({ types: ['RECTANGLE'] }).length
      figma.closePlugin(JSON.stringify({ byName, byCriteria }))
    `))
    expect(JSON.parse(run.closeMessage!)).toEqual({ byName: 0, byCriteria: 0 })
    run.close()
  })
})
