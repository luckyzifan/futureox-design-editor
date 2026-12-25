import { describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { insertInstance, stampKeys } from './components'
import { generateDevCode } from './dev-codegen'
import { kernelLayout } from './kernel/picking'
import { blank, defaultLayout, defaultTextStyle, node, paint, validateDocument, type Paint } from './model'
import { deleteSharedStyleInDraft, detachSharedStyleFieldInDraft } from './shared-style-apply'
import { captureTextStyle } from './sketch-shared-style'
import { exportDesignTailwindHtml } from './tailwind-handoff'

describe('#7252 shared-style detach and delete safety', () => {
  test('detaching a Sketch-captured text style preserves wrap:true, materializes color when included, and leaks zero wrapper fields', () => {
    const doc = blank('Detach wrapped text style')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())

    const source = node('text', 0, 0, 120, 28)
    source.text = 'Source'
    source.fontSize = 18
    source.textStyle = { ...defaultTextStyle(), weight: 700, align: 'start', wrap: false }
    source.fills = [paint('#dc2626')]
    source.textRuns = [{ start: 0, end: source.text.length, underline: true, strikethrough: true }]
    const captured = captureTextStyle(source, 'Alert Body', {
      includeColor: true,
      includeAlignment: true,
    })
    system.styles.ts1 = captured

    const wrapped = node('text', 40, 40, 180, 180)
    wrapped.name = 'WrappedParagraph'
    wrapped.text = 'Long paragraph that must stay wrapped inside the fixed 180px box after detaching its shared text style.'
    wrapped.fontSize = 14
    wrapped.textStyle = { ...defaultTextStyle(), wrap: true, align: 'center', verticalAlign: 'center' }
    wrapped.fills = [paint('#111827')]
    wrapped.styleRefs = { textStyle: 'ts1' }

    doc.nodes[wrapped.id] = wrapped
    doc.pages[0].children = [wrapped.id]

    const editor = new Editor(doc)
    try {
      const beforeResolved = editor.state.doc.nodes[wrapped.id]
      expect(beforeResolved.textStyle?.wrap).toBe(true)
      expect(beforeResolved.fontSize).toBe(18)
      expect(beforeResolved.fills[0].color).toBe('#dc2626')

      const res = editor.change('解除共享样式', draft => {
        expect(detachSharedStyleFieldInDraft(draft.nodes[wrapped.id], 'textStyle', draft)).toBe(true)
      })
      expect(res.status).toBe('committed')

      const detached = editor.authoredDocument.nodes[wrapped.id]
      expect(detached.styleRefs).toBeUndefined()
      expect(detached.fontSize).toBe(18)
      expect(detached.fills[0].color).toBe('#dc2626')
      expect(detached.textStyle?.wrap).toBe(true)
      expect(detached.textStyle?.weight).toBe(700)
      expect(detached.textStyle).not.toHaveProperty('color')
      expect(detached.textStyle).not.toHaveProperty('includeColor')
      expect(detached.textStyle).not.toHaveProperty('includeAlignment')
      expect(detached.textStyle).not.toHaveProperty('underline')
      expect(detached.textStyle).not.toHaveProperty('strikethrough')
      expect(detached.textStyle).not.toHaveProperty('fontSize')
      expect(editor.state.doc.nodes[wrapped.id].textStyle?.wrap).toBe(true)
      expect(() => validateDocument(editor.authoredDocument)).not.toThrow()

      editor.undo()
      expect(editor.authoredDocument.nodes[wrapped.id].styleRefs?.textStyle).toBe('ts1')
    } finally {
      editor.dispose()
    }
  })

  test('detaching and deleting text styles respect includeColor:false, includeAlignment:false, and instance override wrap', () => {
    const doc = blank('Include flags and instance override wrap')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.styles.tsNoColorAlign = {
      name: 'NoColorAlign',
      kind: 'text',
      value: {
        ...defaultTextStyle(),
        wrap: false,
        fontSize: 20,
        weight: 600,
        color: '#dc2626',
        includeColor: false,
        align: 'end',
        verticalAlign: 'bottom',
        includeAlignment: false,
        underline: true,
        strikethrough: true,
      },
    }

    const direct = node('text', 0, 0, 160, 120)
    direct.text = 'Direct wrapped'
    direct.fontSize = 14
    direct.fills = [paint('#0f172a')]
    direct.textStyle = { ...defaultTextStyle(), wrap: true, align: 'center', verticalAlign: 'center' }
    direct.styleRefs = { textStyle: 'tsNoColorAlign' }

    const master = node('frame', 0, 160, 200, 120)
    master.component = { variants: {}, properties: {} }
    const slot = node('text', 10, 10, 180, 100)
    slot.text = 'Master slot'
    slot.fills = [paint('#1e293b')]
    slot.textStyle = { ...defaultTextStyle(), wrap: true, align: 'start', verticalAlign: 'top' }
    master.children = [slot.id]

    doc.nodes = { [direct.id]: direct, [master.id]: master, [slot.id]: slot }
    doc.pages[0].children = [direct.id, master.id]
    stampKeys(doc, master.id)
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 240, y: 160 })
    const slotKey = doc.nodes[slot.id].componentKey as string
    doc.nodes[instId].instance!.overrides[slotKey] = { styleRefs: { textStyle: 'tsNoColorAlign' } }

    expect(detachSharedStyleFieldInDraft(doc.nodes[direct.id], 'textStyle', doc)).toBe(true)
    expect(doc.nodes[direct.id].fills[0].color).toBe('#0f172a')
    expect(doc.nodes[direct.id].fontSize).toBe(20)
    expect(doc.nodes[direct.id].textStyle?.wrap).toBe(true)
    expect(doc.nodes[direct.id].textStyle?.align).toBe('center')
    expect(doc.nodes[direct.id].textStyle?.verticalAlign).toBe('center')
    expect(doc.nodes[direct.id].textStyle).not.toHaveProperty('color')
    expect(doc.nodes[direct.id].textStyle).not.toHaveProperty('includeColor')
    expect(doc.nodes[direct.id].textStyle).not.toHaveProperty('includeAlignment')
    expect(doc.nodes[direct.id].textStyle).not.toHaveProperty('underline')
    expect(doc.nodes[direct.id].textStyle).not.toHaveProperty('strikethrough')

    expect(deleteSharedStyleInDraft(doc, 'tsNoColorAlign')).toBe(true)
    const slotOverride = doc.nodes[instId].instance!.overrides[slotKey]
    const overrideTs = slotOverride.textStyle as Record<string, unknown>
    expect(overrideTs.wrap).toBe(true)
    expect(overrideTs.align).toBe('start')
    expect(overrideTs.weight).toBe(600)
    expect(overrideTs).not.toHaveProperty('color')
    expect(overrideTs).not.toHaveProperty('includeColor')
    expect(overrideTs).not.toHaveProperty('includeAlignment')
    expect(overrideTs).not.toHaveProperty('underline')
    expect(overrideTs).not.toHaveProperty('strikethrough')
    expect(slotOverride.fontSize).toBe(20)
    expect(slotOverride.fills).toBeUndefined()
    expect(() => validateDocument(doc)).not.toThrow()
  })

  test('detaching or deleting shared styles preserves locally overridden Sketch layer and text values', () => {
    const doc = blank('Sketch overridden styles')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.theme = 'Light'
    system.variables.redVar = { name: 'Red', kind: 'color', collection: 'theme', values: { Light: '#ff0000' } }
    system.styles.redLayer = {
      name: 'Red Layer',
      kind: 'paint',
      value: [paint('#ff0000')],
      bindings: { 'fills.0.color': 'redVar' },
    }
    system.styles.body18 = {
      name: 'Body 18',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 18, weight: 400, color: '#ff0000', includeColor: true, wrap: false },
    }

    const rectDetach = node('rectangle', 0, 0, 80, 40)
    rectDetach.fills = [paint('#00ff00')]
    rectDetach.styleRefs = { fills: 'redLayer' }
    rectDetach.sketchLayerStyleOverridden = true

    const textDetach = node('text', 0, 60, 180, 80)
    textDetach.text = 'Overridden Heading'
    textDetach.fontSize = 36
    textDetach.fills = [paint('#0ea5e9')]
    textDetach.textStyle = { ...defaultTextStyle(), weight: 700, wrap: true }
    textDetach.styleRefs = { textStyle: 'body18' }
    textDetach.sketchTextStyleOverridden = true

    const rectDelete = node('rectangle', 100, 0, 80, 40)
    rectDelete.fills = [paint('#00ff00')]
    rectDelete.styleRefs = { fills: 'redLayer' }
    rectDelete.sketchLayerStyleOverridden = true

    const textDelete = node('text', 100, 60, 180, 80)
    textDelete.text = 'Overridden Delete'
    textDelete.fontSize = 36
    textDelete.fills = [paint('#10b981')]
    textDelete.textStyle = { ...defaultTextStyle(), weight: 800, wrap: true }
    textDelete.styleRefs = { textStyle: 'body18' }
    textDelete.sketchTextStyleOverridden = true

    const master = node('frame', 0, 180, 120, 60)
    master.component = { variants: {}, properties: {} }
    const child = node('rectangle', 10, 10, 60, 40)
    child.fills = [paint('#cccccc')]
    master.children = [child.id]

    doc.nodes = {
      [rectDetach.id]: rectDetach,
      [textDetach.id]: textDetach,
      [rectDelete.id]: rectDelete,
      [textDelete.id]: textDelete,
      [master.id]: master,
      [child.id]: child,
    }
    doc.pages[0].children = [rectDetach.id, textDetach.id, rectDelete.id, textDelete.id, master.id]
    stampKeys(doc, master.id)
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 180, y: 180 })
    const childKey = doc.nodes[child.id].componentKey as string
    doc.nodes[instId].instance!.overrides[childKey] = {
      styleRefs: { fills: 'redLayer' },
      sketchLayerStyleOverridden: true,
      fills: [paint('#00ff00')],
    }

    expect(detachSharedStyleFieldInDraft(doc.nodes[rectDetach.id], 'fills', doc)).toBe(true)
    expect(doc.nodes[rectDetach.id].fills[0].color).toBe('#00ff00')
    expect(doc.nodes[rectDetach.id].styleRefs).toBeUndefined()
    expect(doc.nodes[rectDetach.id].sketchLayerStyleOverridden).toBeUndefined()
    expect(doc.nodes[rectDetach.id].bindings).toBeUndefined()

    expect(detachSharedStyleFieldInDraft(doc.nodes[textDetach.id], 'textStyle', doc)).toBe(true)
    expect(doc.nodes[textDetach.id].fontSize).toBe(36)
    expect(doc.nodes[textDetach.id].fills[0].color).toBe('#0ea5e9')
    expect(doc.nodes[textDetach.id].textStyle?.weight).toBe(700)
    expect(doc.nodes[textDetach.id].textStyle?.wrap).toBe(true)
    expect(doc.nodes[textDetach.id].styleRefs).toBeUndefined()
    expect(doc.nodes[textDetach.id].sketchTextStyleOverridden).toBeUndefined()

    expect(deleteSharedStyleInDraft(doc, 'redLayer')).toBe(true)
    expect(deleteSharedStyleInDraft(doc, 'body18')).toBe(true)

    expect(doc.nodes[rectDelete.id].fills[0].color).toBe('#00ff00')
    expect(doc.nodes[rectDelete.id].sketchLayerStyleOverridden).toBeUndefined()
    expect(doc.nodes[rectDelete.id].bindings).toBeUndefined()

    expect(doc.nodes[textDelete.id].fontSize).toBe(36)
    expect(doc.nodes[textDelete.id].fills[0].color).toBe('#10b981')
    expect(doc.nodes[textDelete.id].textStyle?.weight).toBe(800)
    expect(doc.nodes[textDelete.id].textStyle?.wrap).toBe(true)
    expect(doc.nodes[textDelete.id].sketchTextStyleOverridden).toBeUndefined()

    const instOverride = doc.nodes[instId].instance!.overrides[childKey]
    expect((instOverride.fills as Paint[])[0].color).toBe('#00ff00')
    expect(instOverride.sketchLayerStyleOverridden).toBeUndefined()
    expect(instOverride.bindings).toBeUndefined()
    expect(() => validateDocument(doc)).not.toThrow()
  })

  test('detaching an overridden Sketch style on an instance child preserves local fill after Editor re-expansion', () => {
    const doc = blank('Instance overridden detach')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.styles.redLayer = { name: 'Red', kind: 'paint', value: [paint('#ff0000')] }

    const master = node('frame', 0, 0, 120, 60)
    master.component = { variants: {}, properties: {} }
    const box = node('rectangle', 10, 10, 60, 40)
    box.fills = [paint('#ff0000')]
    box.styleRefs = { fills: 'redLayer' }
    master.children = [box.id]

    doc.nodes = { [master.id]: master, [box.id]: box }
    doc.pages[0].children = [master.id]
    stampKeys(doc, master.id)
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 160, y: 0 })
    const boxKey = doc.nodes[box.id].componentKey as string
    doc.nodes[instId].instance!.overrides[boxKey] = {
      fills: [paint('#00ff00')],
      sketchLayerStyleOverridden: true,
    }

    const editor = new Editor(doc)
    try {
      const generated = Object.values(editor.state.doc.nodes).find(
        n => n.instanceOrigin?.owner === instId && n.instanceOrigin.key === boxKey,
      )!
      expect(generated.fills[0].color).toBe('#00ff00')
      expect(generated.sketchLayerStyleOverridden).toBe(true)

      const res = editor.change('解除实例覆盖样式', draft => {
        expect(detachSharedStyleFieldInDraft(draft.nodes[generated.id], 'fills', draft)).toBe(true)
      })
      expect(res.status).toBe('committed')

      const after = Object.values(editor.state.doc.nodes).find(
        n => n.instanceOrigin?.owner === instId && n.instanceOrigin.key === boxKey,
      )!
      expect(after.fills[0].color).toBe('#00ff00')
      expect(after.styleRefs?.fills).toBeUndefined()
      expect(after.sketchLayerStyleOverridden).toBeUndefined()
    } finally {
      editor.dispose()
    }
  })
})

describe('#7251 Dev Mode & Tailwind handoff stackingOrder, rich lists, italic cancel, and dark height tokens', () => {
  function makeStackDoc(
    mode: 'horizontal' | 'vertical' | 'grid',
    stackingOrder: 'first-on-top' | 'last-on-top' | undefined,
    reverseFlow: boolean,
    labels: [string, string, string] = ['THIRD', 'SECOND', 'FIRST'],
  ) {
    const doc = blank('Stacking order handoff')
    doc.schemaVersion = 31
    const stack = node('frame', 0, 0, 420, 140)
    stack.name = 'SketchStack'
    stack.layout = {
      ...defaultLayout(),
      mode,
      gap: 16,
      lineGap: 16,
      padding: [16, 16, 16, 16],
      columns: 3,
      reverseFlow,
      ...(stackingOrder !== undefined ? { stackingOrder } : {}),
    }
    const items = labels.map((label, index) => {
      const card = node('frame', index * 100, 0, 92, 48)
      card.name = `${label}Card`
      card.fills = [paint(index === 0 ? '#2563eb' : index === 1 ? '#d97706' : '#dc2626')]
      const text = node('text', 0, 0, 80, 24)
      text.name = label
      text.text = label
      text.fontSize = 14
      text.textStyle = defaultTextStyle()
      card.children = [text.id]
      doc.nodes[card.id] = card
      doc.nodes[text.id] = text
      return card
    })
    stack.children = items.map(item => item.id)
    doc.nodes[stack.id] = stack
    doc.pages[0].children = [stack.id]
    return { doc, pageId: doc.pages[0].id, stack, items }
  }

  test('stackingOrder: first-on-top (with reverseFlow: false) matches Rust layout across Tailwind HTML, Dev Tailwind, React, SwiftUI, and Compose', () => {
    const h = makeStackDoc('horizontal', 'first-on-top', false)
    const resolvedH = kernelLayout(h.doc)
    const [thirdX, secondX, firstX] = h.items.map(item => resolvedH.nodes[item.id].transform[4])
    expect(firstX).toBeLessThan(secondX)
    expect(secondX).toBeLessThan(thirdX)

    const twHtml = exportDesignTailwindHtml(h.doc)
    expect(twHtml.classesByNode[h.stack.id]).toContain('flex-row-reverse')
    expect(twHtml.classesByNode[h.stack.id]).not.toMatch(/\bflex-row\b(?!-reverse)/)

    for (const platform of ['tailwind', 'react-tailwind'] as const) {
      const code = generateDevCode(h.doc, { pageId: h.pageId, nodeIds: [h.stack.id], platform, unit: 'px' })
      expect(code).toContain('flex-row-reverse')
    }
    for (const platform of ['swiftui', 'compose'] as const) {
      const code = generateDevCode(h.doc, { pageId: h.pageId, nodeIds: [h.stack.id], platform, unit: platform === 'swiftui' ? 'pt' : 'dp' })
      const firstIdx = code.indexOf('FIRST')
      const secondIdx = code.indexOf('SECOND')
      const thirdIdx = code.indexOf('THIRD')
      expect(firstIdx).toBeGreaterThan(-1)
      expect(firstIdx).toBeLessThan(secondIdx)
      expect(secondIdx).toBeLessThan(thirdIdx)
    }

    // Vertical first-on-top
    const v = makeStackDoc('vertical', 'first-on-top', false)
    const twVert = exportDesignTailwindHtml(v.doc)
    expect(twVert.classesByNode[v.stack.id]).toContain('flex-col-reverse')
    expect(generateDevCode(v.doc, { pageId: v.pageId, nodeIds: [v.stack.id], platform: 'tailwind', unit: 'px' })).toContain('flex-col-reverse')
    expect(generateDevCode(v.doc, { pageId: v.pageId, nodeIds: [v.stack.id], platform: 'react-tailwind', unit: 'px' })).toContain('flex-col-reverse')
    for (const platform of ['swiftui', 'compose'] as const) {
      const code = generateDevCode(v.doc, { pageId: v.pageId, nodeIds: [v.stack.id], platform, unit: platform === 'swiftui' ? 'pt' : 'dp' })
      expect(code.indexOf('FIRST')).toBeLessThan(code.indexOf('THIRD'))
    }

    // Grid first-on-top reverses emitted child order in Tailwind HTML, Dev Tailwind/React, SwiftUI, and Compose
    const g = makeStackDoc('grid', 'first-on-top', false)
    const twGrid = exportDesignTailwindHtml(g.doc)
    expect(twGrid.snippet.indexOf('FIRST')).toBeLessThan(twGrid.snippet.indexOf('THIRD'))
    for (const platform of ['tailwind', 'react-tailwind', 'swiftui', 'compose'] as const) {
      const code = generateDevCode(g.doc, { pageId: g.pageId, nodeIds: [g.stack.id], platform, unit: platform === 'swiftui' ? 'pt' : platform === 'compose' ? 'dp' : 'px' })
      expect(code.indexOf('FIRST')).toBeLessThan(code.indexOf('THIRD'))
    }
  })

  test('explicit stackingOrder: last-on-top overrides legacy reverseFlow: true across all targets', () => {
    const { doc, pageId, stack, items } = makeStackDoc('horizontal', 'last-on-top', true, ['ALPHA', 'BETA', 'GAMMA'])
    const resolved = kernelLayout(doc)
    expect(resolved.nodes[items[0].id].transform[4]).toBeLessThan(resolved.nodes[items[1].id].transform[4])

    const twHtml = exportDesignTailwindHtml(doc)
    expect(twHtml.classesByNode[stack.id]).toContain('flex-row')
    expect(twHtml.classesByNode[stack.id]).not.toContain('flex-row-reverse')

    for (const platform of ['tailwind', 'react-tailwind'] as const) {
      const code = generateDevCode(doc, { pageId, nodeIds: [stack.id], platform, unit: 'px' })
      expect(code).not.toContain('flex-row-reverse')
    }
    for (const platform of ['swiftui', 'compose'] as const) {
      const code = generateDevCode(doc, { pageId, nodeIds: [stack.id], platform, unit: platform === 'swiftui' ? 'pt' : 'dp' })
      expect(code.indexOf('ALPHA')).toBeLessThan(code.indexOf('BETA'))
      expect(code.indexOf('BETA')).toBeLessThan(code.indexOf('GAMMA'))
    }

    // Legacy reverseFlow: true with stackingOrder undefined still reverses
    const legacy = makeStackDoc('horizontal', undefined, true)
    expect(exportDesignTailwindHtml(legacy.doc).classesByNode[legacy.stack.id]).toContain('flex-row-reverse')
    expect(generateDevCode(legacy.doc, { pageId: legacy.pageId, nodeIds: [legacy.stack.id], platform: 'tailwind', unit: 'px' })).toContain('flex-row-reverse')
    const legacySwift = generateDevCode(legacy.doc, { pageId: legacy.pageId, nodeIds: [legacy.stack.id], platform: 'swiftui', unit: 'pt' })
    expect(legacySwift.indexOf('FIRST')).toBeLessThan(legacySwift.indexOf('THIRD'))
  })

  test('Dev Mode ordered and unordered lists preserve rich textRuns including cross-line runs and links', () => {
    const doc = blank('Rich lists')
    doc.schemaVersion = 33
    const bullet = node('text', 0, 0, 260, 80)
    bullet.text = 'Bold item\nRed link\nPlain'
    bullet.fontSize = 16
    bullet.textStyle = { ...defaultTextStyle(), list: 'bullet', italic: true }
    bullet.textRuns = [
      { start: 0, end: 4, weight: 700, italic: false },
      { start: 10, end: 13, color: '#dc2626' },
      { start: 14, end: 18, underline: true, link: 'https://example.com/docs' },
    ]
    const ordered = node('text', 0, 100, 260, 80)
    ordered.text = 'Cross line\nspan bold'
    ordered.fontSize = 16
    ordered.textStyle = { ...defaultTextStyle(), list: 'ordered' }
    ordered.textRuns = [{ start: 6, end: 15, weight: 700, color: '#2563eb' }]

    doc.nodes = { [bullet.id]: bullet, [ordered.id]: ordered }
    doc.pages[0].children = [bullet.id, ordered.id]

    for (const platform of ['tailwind', 'react-tailwind'] as const) {
      const bulletCode = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [bullet.id], platform, unit: 'px' })
      expect(bulletCode).toContain('<ul ')
      expect(bulletCode).toContain('<li><span className="font-bold not-italic">Bold</span><span> item</span></li>')
      expect(bulletCode).toContain('<li><span className="text-[#dc2626]">Red</span><span> </span><a className="underline" href="https://example.com/docs" rel="noopener noreferrer">link</a></li>')
      expect(bulletCode).toContain('<li><span>Plain</span></li>')

      const orderedCode = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [ordered.id], platform, unit: 'px' })
      expect(orderedCode).toContain('<ol ')
      expect(orderedCode).toContain('<span className="text-[#2563eb] font-bold">line</span></li><li><span className="text-[#2563eb] font-bold">span</span>')
    }
  })

  test('Tailwind HTML handoff handles run.italic tri-state (true / false / undefined) for italic and non-italic text', () => {
    const doc = blank('Italic cancellation')
    const italicPara = node('text', 0, 0, 240, 40)
    italicPara.text = 'Keep Upright Inherit'
    italicPara.fontSize = 16
    italicPara.textStyle = { ...defaultTextStyle(), italic: true }
    italicPara.textRuns = [
      { start: 0, end: 4, italic: true },
      { start: 5, end: 12, italic: false },
      { start: 13, end: 20, weight: 700 },
    ]
    const italicList = node('text', 0, 60, 240, 60)
    italicList.text = 'Alpha\nBeta'
    italicList.fontSize = 16
    italicList.textStyle = { ...defaultTextStyle(), italic: true, list: 'bullet' }
    italicList.textRuns = [{ start: 6, end: 10, italic: false }]

    const uprightPara = node('text', 0, 140, 240, 40)
    uprightPara.text = 'Plain Slant ExplicitOff'
    uprightPara.fontSize = 16
    uprightPara.textStyle = { ...defaultTextStyle(), italic: false }
    uprightPara.textRuns = [
      { start: 6, end: 11, italic: true },
      { start: 12, end: 23, italic: false },
    ]

    doc.nodes = { [italicPara.id]: italicPara, [italicList.id]: italicList, [uprightPara.id]: uprightPara }
    doc.pages[0].children = [italicPara.id, italicList.id, uprightPara.id]

    const result = exportDesignTailwindHtml(doc)
    expect(result.html).toContain('<span class="italic">Keep</span>')
    expect(result.html).toContain('<span class="not-italic">Upright</span>')
    expect(result.html).toContain('<span class="font-bold">Inherit</span>')
    expect(result.html).toContain('<li><span class="not-italic">Beta</span></li>')
    expect(result.html).toContain('<span class="italic">Slant</span>')
    expect(result.html).toContain('<span>ExplicitOff</span>')
  })

  test('dark-mode height and width variable tokens emit dark: classes in Tailwind HTML and Dev Mode', () => {
    const doc = blank('Dark dimension tokens')
    doc.schemaVersion = 6
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.activeModes.theme = 'Light'
    system.variables.cardW = {
      name: 'Card Width',
      kind: 'number',
      collection: 'theme',
      codeSyntax: { WEB: 'var(--card-w)' },
      values: { Light: 200, Dark: 240 },
    }
    system.variables.darkHBase = {
      name: 'Dark Height Base',
      kind: 'number',
      collection: 'theme',
      values: { Light: 120, Dark: 160 },
    }
    system.variables.cardH = {
      name: 'Card Height',
      kind: 'number',
      collection: 'theme',
      codeSyntax: { WEB: 'var(--card-h)' },
      values: { Light: 100, Dark: { alias: 'darkHBase' } },
    }
    system.variables.plainH = {
      name: 'Plain Height',
      kind: 'number',
      collection: 'theme',
      values: { Light: 80, Dark: 120 },
    }
    system.variables.sameH = {
      name: 'Same Height',
      kind: 'number',
      collection: 'theme',
      codeSyntax: { WEB: 'var(--same-h)' },
      values: { Light: 64, Dark: 64 },
    }

    const tokenized = node('frame', 0, 0, 200, 100)
    tokenized.bindings = { width: 'cardW', height: 'cardH' }
    const rawBound = node('frame', 0, 120, 120, 80)
    rawBound.bindings = { height: 'plainH' }
    const unchanging = node('frame', 0, 220, 120, 64)
    unchanging.bindings = { height: 'sameH' }

    doc.nodes = { [tokenized.id]: tokenized, [rawBound.id]: rawBound, [unchanging.id]: unchanging }
    doc.pages[0].children = [tokenized.id, rawBound.id, unchanging.id]

    const pxResult = exportDesignTailwindHtml(doc)
    expect(pxResult.classesByNode[tokenized.id]).toContain('w-[length:var(--card-w)]')
    expect(pxResult.classesByNode[tokenized.id]).toContain('dark:w-[240px]')
    expect(pxResult.classesByNode[tokenized.id]).toContain('h-[length:var(--card-h)]')
    expect(pxResult.classesByNode[tokenized.id]).toContain('dark:h-[160px]')
    expect(pxResult.classesByNode[rawBound.id]).toContain('h-[80px]')
    expect(pxResult.classesByNode[rawBound.id]).toContain('dark:h-[120px]')
    expect(pxResult.classesByNode[unchanging.id]).toContain('h-[length:var(--same-h)]')
    expect(pxResult.classesByNode[unchanging.id]).not.toContain('dark:h-')

    const remResult = exportDesignTailwindHtml(doc, { remBase: 16 })
    expect(remResult.classesByNode[tokenized.id]).toContain('dark:h-[10rem]')
    expect(remResult.classesByNode[tokenized.id]).toContain('dark:w-[15rem]')

    for (const platform of ['tailwind', 'react-tailwind'] as const) {
      const devOut = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [tokenized.id], platform, unit: 'px' })
      expect(devOut).toContain('w-[length:var(--card-w)]')
      expect(devOut).toContain('dark:w-60')
      expect(devOut).toContain('h-[length:var(--card-h)]')
      expect(devOut).toContain('dark:h-40')
    }
  })
})
