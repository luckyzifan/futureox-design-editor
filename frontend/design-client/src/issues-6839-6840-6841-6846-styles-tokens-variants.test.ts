import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { blank, node, paint, stroke, validateDocument, type DesignDocument, type Paint } from './model'
import {
  LibraryTokenExportError,
  exportDocumentTokensCss,
  exportLibraryTokensCss,
} from './library-token-export'
import { encodePngDataUri } from './png-rgba'
import { replaceImageWithFill, trimImageTransparency } from './sketch-image-commands'
import { resizeSelectionToOriginalSize } from './bitmap-pixel-edit'
import { clearStyleStack } from './style-stack'
import { dispatchEditorCommand } from './editor-commands'
import { insertInstance, stampKeys, variantSet } from './components'
import { interfacePreference } from './interface-preference'

const editors: Editor[] = []
function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

/** Minimal CSS Syntax L3 rule splitter that respects strings, escapes, and comments
 * so tests can prove no injected top-level rules or unterminated comments exist. */
function parseTopLevelCssRules(css: string): Array<{ selector: string; declarations: Array<[string, string]> }> {
  const rules: Array<{ selector: string; declarations: Array<[string, string]> }> = []
  let i = 0
  const skipWsAndComments = () => {
    while (i < css.length) {
      if (/\s/.test(css[i])) { i++; continue }
      if (css[i] === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2)
        if (end < 0) throw new Error('Unterminated CSS comment')
        i = end + 2
        continue
      }
      break
    }
  }
  const readUntil = (stop: string) => {
    let out = ''
    while (i < css.length) {
      const ch = css[i]
      if (ch === '"' || ch === "'") {
        const quote = ch
        out += ch
        i++
        while (i < css.length) {
          const inner = css[i]
          if (inner === '\n' || inner === '\r' || inner === '\f') throw new Error('Unescaped newline in CSS string')
          out += inner
          i++
          if (inner === '\\' && i < css.length) { out += css[i]; i++; continue }
          if (inner === quote) break
        }
        continue
      }
      if (ch === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2)
        if (end < 0) throw new Error('Unterminated CSS comment')
        i = end + 2
        continue
      }
      if (stop.includes(ch)) break
      out += ch
      i++
    }
    return out
  }
  while (true) {
    skipWsAndComments()
    if (i >= css.length) break
    const selector = readUntil('{').trim()
    if (css[i] !== '{') throw new Error(`Expected '{' after selector ${selector}`)
    i++
    const declarations: Array<[string, string]> = []
    while (i < css.length) {
      skipWsAndComments()
      if (css[i] === '}') { i++; break }
      const prop = readUntil(':}').trim()
      if (css[i] !== ':') throw new Error(`Expected ':' after property ${prop}`)
      i++
      const val = readUntil(';}').trim()
      if (css[i] === ';') i++
      declarations.push([prop, val])
    }
    rules.push({ selector, declarations })
  }
  return rules
}

function makeSolidPng(width: number, height: number, painter: (x: number, y: number) => [number, number, number, number]) {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rgba.set(painter(x, y), (y * width + x) * 4)
  }
  return encodePngDataUri(width, height, rgba)
}

function imagePaint(image: string, extra: Partial<Paint> = {}): Paint {
  return { ...paint('#ffffff'), kind: 'image', image, fit: 'cover', ...extra }
}

describe('#6846 Design Tokens CSS export safety and Unicode identifiers', () => {
  test('escapes string token values cleanly so injection payloads cannot escape declarations or swallow subsequent modes', () => {
    const doc = blank('CSS Safety')
    doc.schemaVersion = 42
    doc.colorManagement = { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 1000 }
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.activeModes.theme = 'Light'
    system.variables.primary = {
      name: 'color/primary', kind: 'color', collection: 'theme',
      values: { Light: 'color(display-p3 1 0 0)', Dark: 'color(display-p3 1 0.2 0.2 / 0.9)' },
    }
    system.variables.aliasPrimary = {
      name: 'color/alias/primary', kind: 'color', collection: 'theme',
      values: { Light: { alias: 'primary' }, Dark: { alias: 'primary' } },
    }
    system.variables.greeting = {
      name: 'copy/greeting', kind: 'string', collection: 'theme',
      values: {
        Light: 'hello"; } body { display: none; } /*',
        Dark: 'line1\nline2\\end\r\f\t\0a\n0\n b/*/',
      },
    }
    system.variables.spacing = {
      name: 'spacing/2xl', kind: 'number', collection: 'theme',
      values: { Light: 32, Dark: 32 },
    }

    const { css } = exportDocumentTokensCss(doc)
    const rules = parseTopLevelCssRules(css)
    expect(rules.map(rule => rule.selector)).toEqual([':root', '[data-mode="Dark"]'])

    const rootDecls = new Map(rules[0].declarations)
    expect(rootDecls.get('--color-primary')).toBe('color(display-p3 1 0 0)')
    expect(rootDecls.get('--color-alias-primary')).toBe('var(--color-primary)')
    expect(rootDecls.get('--spacing-2xl')).toBe('32')
    const lightGreeting = rootDecls.get('--copy-greeting')
    expect(lightGreeting).toBe('"hello\\"; } body { display: none; } /\\*"')
    expect(lightGreeting).not.toContain('/*')

    const darkDecls = new Map(rules[1].declarations)
    expect(darkDecls.get('--spacing-2xl')).toBe('32')
    const darkGreeting = darkDecls.get('--copy-greeting')
    expect(darkGreeting).toBe('"line1\\a line2\\\\end\\d \\c \\9 \uFFFDa\\a 0\\a  b/\\*\\/"')
    expect(darkGreeting).not.toContain('\n')
    expect(darkGreeting).not.toContain('\r')
    expect(darkGreeting).not.toContain('/*')
    expect(darkGreeting).not.toContain('*/')
  })

  test('neutralizes */ and /* in header comments and escapes external string aliases', () => {
    const doc = blank('Header Safety')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    const libId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
    system.libraries[libId] = {
      name: 'EvilLib */ body { display: none; } /*/*/ Kit',
      version: 2,
      digest: 'digest-1',
      componentIds: [],
      nodeMap: {},
    }
    system.collections[`${libId}/col`] = {
      name: 'Col */ } :root { --pwn: 1 } /*',
      modes: ['Default'],
      defaultMode: 'Default',
    }
    system.collections.ext = { name: 'External', modes: ['Default'], defaultMode: 'Default' }
    system.variables.extStr = {
      name: 'copy/ext', kind: 'string', collection: 'ext',
      values: { Default: 'x"; } html { opacity: 0; } /*' },
    }
    system.variables[`${libId}/aliasStr`] = {
      name: 'copy/from-ext', kind: 'string', collection: `${libId}/col`,
      values: { Default: { alias: 'extStr' } },
    }

    const libCss = exportLibraryTokensCss(doc, `${libId}/col`).css
    const docCss = exportDocumentTokensCss(doc, { libraryId: libId }).css
    for (const css of [libCss, docCss]) {
      const firstLine = css.split('\n')[0]
      expect(firstLine.startsWith('/* ')).toBe(true)
      expect(firstLine.endsWith(' */')).toBe(true)
      expect(firstLine.slice(3, -3)).not.toContain('*/')
      expect(firstLine.slice(3, -3)).not.toContain('/*')
      const rules = parseTopLevelCssRules(css)
      expect(rules).toHaveLength(1)
      expect(rules[0].selector).toBe(':root')
      expect(new Map(rules[0].declarations).get('--copy-from-ext')).toBe('"x\\"; } html { opacity: 0; } /\\*"')
    }
  })

  test('preserves CJK and Unicode token identifiers and disambiguates normalized slug collisions deterministically', () => {
    const doc = blank('CJK Tokens')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.zh = { name: '颜色集合', modes: ['浅色', '深色'], defaultMode: '浅色' }
    system.activeModes.zh = '浅色'
    system.variables.primary = { name: '颜色/主色', kind: 'color', collection: 'zh', values: { 浅色: '#112233', 深色: '#445566' } }
    system.variables.secondary = { name: '颜色/辅色', kind: 'color', collection: 'zh', values: { 浅色: '#223344', 深色: '#556677' } }
    system.variables.bg = { name: '颜色/背景', kind: 'color', collection: 'zh', values: { 浅色: '#ffffff', 深色: '#000000' } }
    system.variables.aliasPrimary = { name: '颜色/品牌别名', kind: 'color', collection: 'zh', values: { 浅色: { alias: 'primary' }, 深色: { alias: 'primary' } } }
    system.variables.jp = { name: 'カラー/強調', kind: 'color', collection: 'zh', values: { 浅色: '#ff0088', 深色: '#ff3399' } }
    system.variables.ko = { name: '색상/기본', kind: 'color', collection: 'zh', values: { 浅色: '#00aa55', 深色: '#00cc66' } }
    // Distinct tokens that collapse to the same normalized slug must disambiguate cleanly.
    system.variables.symA = { name: '图标/★', kind: 'number', collection: 'zh', values: { 浅色: 16, 深色: 16 } }
    system.variables.symB = { name: '图标/☆', kind: 'number', collection: 'zh', values: { 浅色: 24, 深色: 24 } }
    system.variables.symBAlias = { name: '图标/引用', kind: 'number', collection: 'zh', values: { 浅色: { alias: 'symB' }, 深色: { alias: 'symB' } } }
    system.variables.clash1 = { name: 'a/b', kind: 'number', collection: 'zh', values: { 浅色: 1, 深色: 1 } }
    system.variables.clash2 = { name: 'a-b', kind: 'number', collection: 'zh', values: { 浅色: 2, 深色: 2 } }
    system.variables.clash3 = { name: 'a/b-2', kind: 'number', collection: 'zh', values: { 浅色: 3, 深色: 3 } }

    const { css } = exportLibraryTokensCss(doc, 'zh')
    const rules = parseTopLevelCssRules(css)
    expect(rules.map(r => r.selector)).toEqual([':root', '[data-mode="深色"]'])

    const rootNames = rules[0].declarations.map(([name]) => name)
    expect(new Set(rootNames).size).toBe(rootNames.length)
    expect(rootNames).not.toContain('--token-token')

    const decls = new Map(rules[0].declarations)
    expect(decls.get('--颜色-主色')).toBe('#112233')
    expect(decls.get('--颜色-辅色')).toBe('#223344')
    expect(decls.get('--颜色-背景')).toBe('#ffffff')
    expect(decls.get('--颜色-品牌别名')).toBe('var(--颜色-主色)')
    expect(decls.get('--カラー-強調')).toBe('#ff0088')
    expect(decls.get('--색상-기본')).toBe('#00aa55')
    expect(decls.get('--图标-token')).toBe('16')
    expect(decls.get('--图标-token-2')).toBe('24')
    expect(decls.get('--图标-引用')).toBe('var(--图标-token-2)')
    expect(decls.get('--a-b-2')).toBe('3')
    expect(decls.get('--a-b')).toBe('2')
    expect(decls.get('--a-b-3')).toBe('1')
  })

  test('fails closed on invalid color or easing token values attempting CSS injection', () => {
    const doc = blank('Invalid color')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.c = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    system.variables.badColor = {
      name: 'color/bad', kind: 'color', collection: 'c',
      values: { Light: 'red; } body { display: none; } /*' },
    }
    expect(() => exportDocumentTokensCss(doc)).toThrow(LibraryTokenExportError)
    delete system.variables.badColor
    system.variables.badEasing = {
      name: 'motion/bad', kind: 'easing', collection: 'c',
      values: { Light: 'ease-in; } body { display: none; }' },
    }
    expect(() => exportDocumentTokensCss(doc)).toThrow(LibraryTokenExportError)
  })
})

describe('#6841 image trim, original-size restore, and replace-image-with-fill bindings', () => {
  test('trimImageTransparency unbinds width/height so trimmed image stays tight without snapping back', async () => {
    const doc = blank('Trim Bound')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.dim = { name: 'Dim', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.dim = 'Default'
    system.variables.imgW = { name: 'ImgW', kind: 'number', collection: 'dim', values: { Default: 160 } }
    system.variables.imgH = { name: 'ImgH', kind: 'number', collection: 'dim', values: { Default: 160 } }
    system.variables.op = { name: 'Op', kind: 'number', collection: 'dim', values: { Default: 0.75 } }

    const uri = makeSolidPng(160, 160, (x, y) =>
      x >= 40 && x < 120 && y >= 40 && y < 120 ? [239, 68, 68, 255] : [0, 0, 0, 0],
    )
    const img = node('rectangle', 40, 320, 160, 160)
    img.name = 'BoundTrimImg'
    img.fills = [imagePaint(uri)]
    img.bindings = { width: 'imgW', height: 'imgH', opacity: 'op' }
    doc.nodes[img.id] = img
    doc.pages[0].children = [img.id]

    const editor = makeEditor(doc)
    editor.select([img.id])
    const outcome = await trimImageTransparency(editor)
    expect(outcome).toEqual({ status: 'trimmed', trimmedCount: 1 })

    const after = editor.state.doc.nodes[img.id]
    expect(after.width).toBe(80)
    expect(after.height).toBe(80)
    expect(after.transform[4]).toBe(80)
    expect(after.transform[5]).toBe(360)
    expect(after.bindings).toEqual({ opacity: 'op' })
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('resizeSelectionToOriginalSize unbinds width/height for both top-left and center anchors', async () => {
    const doc = blank('Orig Size Bound')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.dim = { name: 'Dim', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.dim = 'Default'
    system.variables.imgW = { name: 'ImgW', kind: 'number', collection: 'dim', values: { Default: 160 } }
    system.variables.imgH = { name: 'ImgH', kind: 'number', collection: 'dim', values: { Default: 160 } }
    system.variables.op = { name: 'Op', kind: 'number', collection: 'dim', values: { Default: 0.5 } }

    const uri = makeSolidPng(64, 32, () => [59, 130, 246, 255])
    const imgA = node('rectangle', 20, 30, 160, 160)
    imgA.name = 'BoundOrigImg'
    imgA.fills = [imagePaint(uri)]
    imgA.bindings = { width: 'imgW', height: 'imgH', opacity: 'op' }

    const imgB = node('rectangle', 200, 100, 160, 160)
    imgB.name = 'BoundOrigCenter'
    imgB.fills = [imagePaint(uri)]
    imgB.bindings = { width: 'imgW', height: 'imgH' }

    doc.nodes[imgA.id] = imgA
    doc.nodes[imgB.id] = imgB
    doc.pages[0].children = [imgA.id, imgB.id]

    const editor = makeEditor(doc)
    editor.select([imgA.id])
    expect(await resizeSelectionToOriginalSize(editor)).toBe(true)
    const afterA = editor.state.doc.nodes[imgA.id]
    expect(afterA.width).toBe(64)
    expect(afterA.height).toBe(32)
    expect(afterA.transform[4]).toBe(20)
    expect(afterA.transform[5]).toBe(30)
    expect(afterA.bindings).toEqual({ opacity: 'op' })

    editor.select([imgB.id])
    expect(await resizeSelectionToOriginalSize(editor, { anchor: 'center' })).toBe(true)
    const afterB = editor.state.doc.nodes[imgB.id]
    expect(afterB.width).toBe(64)
    expect(afterB.height).toBe(32)
    expect(afterB.transform[4] + afterB.width / 2).toBe(280)
    expect(afterB.transform[5] + afterB.height / 2).toBe(180)
    expect(afterB.bindings).toBeUndefined()

    // Layoutless component instance with bound width/height also unbinds and restores source size
    const master = node('frame', 0, 400, 96, 48)
    master.component = { variants: {}, properties: {} }
    editor.change('add component + bound instance', draft => {
      draft.nodes[master.id] = master
      draft.pages[0].children.push(master.id)
      const instId = insertInstance(draft, master.id, draft.pages[0].id, { x: 200, y: 400 })
      draft.nodes[instId].width = 160
      draft.nodes[instId].height = 160
      draft.nodes[instId].bindings = { width: 'imgW', height: 'imgH' }
      draft.nodes[instId].instance!.overrides.$root = {
        width: 160,
        height: 160,
        bindings: { width: 'imgW', height: 'imgH' },
      }
    })
    const instId = Object.values(editor.state.doc.nodes).find(n => n.instance?.componentId === master.id)?.id
    expect(instId).toBeTruthy()
    editor.select(instId ? [instId] : [])
    expect(await resizeSelectionToOriginalSize(editor)).toBe(true)
    const afterInst = instId ? editor.state.doc.nodes[instId] : undefined
    expect(afterInst?.width).toBe(96)
    expect(afterInst?.height).toBe(48)
    expect(afterInst?.bindings).toBeUndefined()
    expect(afterInst?.instance?.overrides.$root).toBeUndefined()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('replaceImageWithFill preserves image z-order above opaque fills and keeps indexed fills.N.* bindings aligned (#6841, #6983)', () => {
    const doc = blank('Replace Image Fill Bindings')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.theme = 'Default'
    system.variables.runRed = { name: 'RunRed', kind: 'color', collection: 'theme', values: { Default: '#ef4444' } }
    system.variables.runBlue = { name: 'RunBlue', kind: 'color', collection: 'theme', values: { Default: '#3b82f6' } }
    system.variables.imgOp = { name: 'ImgOp', kind: 'number', collection: 'theme', values: { Default: 0.8 } }

    const uri = makeSolidPng(32, 32, () => [16, 185, 129, 255])
    const rect = node('rectangle', 0, 0, 120, 120)
    rect.name = 'MultiFillImg'
    rect.fills = [
      paint('#ef4444'),
      paint('#3b82f6'),
      imagePaint(uri, { opacity: 0.8 }),
    ]
    rect.bindings = {
      'fills.0.color': 'runRed',
      'fills.1.color': 'runBlue',
      'fills.2.opacity': 'imgOp',
    }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = makeEditor(doc)
    editor.select([rect.id])
    expect(replaceImageWithFill(editor)).toBe(true)

    const after = editor.state.doc.nodes[rect.id]
    expect(after.fills.map(f => f.kind)).toEqual(['solid', 'solid', 'image'])
    expect(after.bindings).toEqual({
      'fills.0.color': 'runRed',
      'fills.1.color': 'runBlue',
      'fills.2.opacity': 'imgOp',
    })
    expect(after.fills[0].color).toBe('#ef4444')
    expect(after.fills[0].opacity).toBe(1)
    expect(after.fills[1].color).toBe('#3b82f6')
    expect(after.fills[2].opacity).toBeCloseTo(0.8)

    // Updating variables drives the exact rows without cross-layer bleeding.
    editor.change('update vars', draft => {
      draft.designSystem!.variables.runRed.values.Default = '#22c55e'
      draft.designSystem!.variables.imgOp.values.Default = 0.4
    })
    const updated = editor.state.doc.nodes[rect.id]
    expect(updated.fills[0].color).toBe('#22c55e')
    expect(updated.fills[0].opacity).toBe(1)
    expect(updated.fills[2].opacity).toBeCloseTo(0.4)
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })
})

describe('#6840 clearStyleStack removes textRuns.*.color and strokeWeights bindings', () => {
  test('Remove fill clears textRuns.*.color bindings and run colors so text stays unfilled after kernel resolution', () => {
    const doc = blank('Remove Fill TextRuns')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.theme = 'Default'
    system.variables.runRed = { name: 'RunRed', kind: 'color', collection: 'theme', values: { Default: '#ef4444' } }
    system.variables.runBlue = { name: 'RunBlue', kind: 'color', collection: 'theme', values: { Default: '#3b82f6' } }
    system.variables.op = { name: 'Op', kind: 'number', collection: 'theme', values: { Default: 0.9 } }

    const txt = node('text', 0, 0, 200, 40)
    txt.name = 'RunFillText'
    txt.text = 'Still Red!'
    txt.fills = [paint('#000000')]
    txt.textRuns = [
      { start: 0, end: 5, color: '#ef4444' },
      { start: 5, end: 10, color: '#3b82f6' },
    ]
    txt.bindings = {
      'fills.0.color': 'runRed',
      'textRuns.0.color': 'runRed',
      'textRuns.1.color': 'runBlue',
      opacity: 'op',
    }
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]

    const editor = makeEditor(doc)
    editor.select([txt.id])
    dispatchEditorCommand(editor, 'remove-fill')

    const after = editor.state.doc.nodes[txt.id]
    expect(after.fills).toEqual([])
    expect(after.textRuns?.every(run => run.color === undefined)).toBe(true)
    expect(after.bindings).toEqual({ opacity: 'op' })

    // Even a text layer that already has fills=[] but retains a bound run color is cleared by remove-fill.
    editor.change('re-apply bound run only', draft => {
      const target = draft.nodes[txt.id]
      target.textRuns = [{ start: 0, end: 10, color: '#ef4444' }]
      target.bindings = { 'textRuns.0.color': 'runRed' }
    })
    expect(editor.state.doc.nodes[txt.id].textRuns?.[0].color).toBe('#ef4444')
    dispatchEditorCommand(editor, 'remove-fill')
    expect(editor.state.doc.nodes[txt.id].textRuns?.[0].color).toBeUndefined()
    expect(editor.state.doc.nodes[txt.id].bindings).toBeUndefined()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('Remove stroke clears strokeWeights and strokeWeights.* bindings so newly added strokes stay uniform', () => {
    const doc = blank('Remove Stroke Weights')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.theme = 'Default'
    system.variables.topW = { name: 'TopW', kind: 'number', collection: 'theme', values: { Default: 8 } }
    system.variables.strokeCol = { name: 'StrokeCol', kind: 'color', collection: 'theme', values: { Default: '#111111' } }
    system.variables.op = { name: 'Op', kind: 'number', collection: 'theme', values: { Default: 0.85 } }

    const rect = node('rectangle', 0, 0, 120, 80)
    rect.name = 'BoundStrokeRect'
    rect.strokes = [stroke('#111111', 2)]
    rect.strokeWeights = [8, 2, 2, 2]
    rect.bindings = {
      'strokes.0.paint.color': 'strokeCol',
      'strokeWeights.0': 'topW',
      opacity: 'op',
    }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = makeEditor(doc)
    editor.select([rect.id])
    dispatchEditorCommand(editor, 'remove-stroke')

    const cleared = editor.state.doc.nodes[rect.id]
    expect(cleared.strokes).toEqual([])
    expect(cleared.strokeWeights).toBeUndefined()
    expect(cleared.bindings).toEqual({ opacity: 'op' })

    // Adding a fresh uniform 1px stroke must not be hijacked by orphan strokeWeights or bindings.
    editor.change('add uniform stroke', draft => {
      draft.nodes[rect.id].strokes = [stroke('#000000', 1)]
    })
    const withNewStroke = editor.state.doc.nodes[rect.id]
    expect(withNewStroke.strokes).toHaveLength(1)
    expect(withNewStroke.strokes[0].width).toBe(1)
    expect(withNewStroke.strokeWeights).toBeUndefined()
    expect(withNewStroke.bindings).toEqual({ opacity: 'op' })

    // Direct helper check for strokeWeights without dots as well.
    const direct = node('rectangle', 0, 0, 40, 40)
    direct.strokes = [stroke('#000000', 2)]
    direct.strokeWeights = [4, 1, 1, 1]
    direct.bindings = { 'strokeWeights.0': 'topW', 'strokeWeights.2': 'topW' }
    clearStyleStack(direct, 'strokes')
    expect(direct.strokeWeights).toBeUndefined()
    expect(direct.bindings).toBeUndefined()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })
})

describe('#6839 combineVariants remaps nested propertyValues and componentOverrides.* variable bindings', () => {
  test('preserves nested instance overrides and keeps secondary and nested variable bindings live after combineVariants', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Combine Variants Remap')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.copy = { name: 'Copy', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.copy = 'Default'
    system.variables.btnText = {
      name: 'BtnText', kind: 'string', collection: 'copy',
      values: { Default: 'Submit Now' },
    }
    system.variables.showBadge = {
      name: 'ShowBadge', kind: 'boolean', collection: 'copy',
      values: { Default: true },
    }

    const pageId = doc.pages[0].id

    // Button/Primary with text prop p1 ("Label") and boolean prop b1 ("Show Badge")
    const primary = node('frame', 0, 0, 120, 40)
    primary.name = 'Button/Primary'
    const primaryLabel = node('text', 8, 8, 100, 24)
    primaryLabel.name = 'Label'
    primaryLabel.text = 'Default'
    primaryLabel.componentKey = 'k-primary-label'
    const primaryBadge = node('rectangle', 100, 8, 12, 12)
    primaryBadge.name = 'Badge'
    primaryBadge.componentKey = 'k-primary-badge'
    primary.children = [primaryLabel.id, primaryBadge.id]
    primary.component = {
      variants: {},
      properties: {
        p1: { name: 'Label', kind: 'text', targetKey: 'k-primary-label', defaultValue: 'Default' },
        b1: { name: 'Show Badge', kind: 'boolean', targetKey: 'k-primary-badge', defaultValue: true },
      },
    }

    // Button/Secondary with same-named props under different IDs p2 and b2
    const secondary = node('frame', 160, 0, 120, 40)
    secondary.name = 'Button/Secondary'
    const secondaryLabel = node('text', 8, 8, 100, 24)
    secondaryLabel.name = 'Label'
    secondaryLabel.text = 'Default'
    secondaryLabel.componentKey = 'k-secondary-label'
    const secondaryBadge = node('rectangle', 100, 8, 12, 12)
    secondaryBadge.name = 'Badge'
    secondaryBadge.componentKey = 'k-secondary-badge'
    secondary.children = [secondaryLabel.id, secondaryBadge.id]
    secondary.component = {
      variants: {},
      properties: {
        p2: { name: 'Label', kind: 'text', targetKey: 'k-secondary-label', defaultValue: 'Default' },
        b2: { name: 'Show Badge', kind: 'boolean', targetKey: 'k-secondary-badge', defaultValue: true },
      },
    }

    doc.nodes[primary.id] = primary
    doc.nodes[primaryLabel.id] = primaryLabel
    doc.nodes[primaryBadge.id] = primaryBadge
    doc.nodes[secondary.id] = secondary
    doc.nodes[secondaryLabel.id] = secondaryLabel
    doc.nodes[secondaryBadge.id] = secondaryBadge
    doc.pages[0].children.push(primary.id, secondary.id)

    // CardMaster embeds an instance of Button/Secondary
    const cardMaster = node('frame', 0, 100, 220, 120)
    cardMaster.name = 'CardMaster'
    cardMaster.component = { variants: {}, properties: {} }
    doc.nodes[cardMaster.id] = cardMaster
    doc.pages[0].children.push(cardMaster.id)
    const embeddedBtnId = insertInstance(doc, secondary.id, pageId, { x: 16, y: 16 }, cardMaster.id)
    doc.nodes[embeddedBtnId].componentKey = 'k-card-btn'
    stampKeys(doc, cardMaster.id)

    // PageMaster embeds CardMaster (3-level deep nesting)
    const pageMaster = node('frame', 0, 260, 300, 180)
    pageMaster.name = 'PageMaster'
    pageMaster.component = { variants: {}, properties: {} }
    doc.nodes[pageMaster.id] = pageMaster
    doc.pages[0].children.push(pageMaster.id)
    const embeddedCardId = insertInstance(doc, cardMaster.id, pageId, { x: 12, y: 12 }, pageMaster.id)
    doc.nodes[embeddedCardId].componentKey = 'k-page-card'
    stampKeys(doc, pageMaster.id)

    // Top-level instances bound to BtnText and ShowBadge
    const primaryInstId = insertInstance(doc, primary.id, pageId, { x: 340, y: 0 })
    doc.nodes[primaryInstId].bindings = {
      'componentOverrides.p1': 'btnText',
      'componentOverrides.b1': 'showBadge',
    }
    const secondaryInstId = insertInstance(doc, secondary.id, pageId, { x: 340, y: 60 })
    doc.nodes[secondaryInstId].bindings = {
      'componentOverrides.p2': 'btnText',
      'componentOverrides.b2': 'showBadge',
    }
    const secondaryRootOverrideInstId = insertInstance(doc, secondary.id, pageId, { x: 340, y: 120 })
    doc.nodes[secondaryRootOverrideInstId].instance!.overrides.$root = {
      bindings: { 'componentOverrides.p2': 'btnText' },
    }

    // CardInst overrides nested Button/Secondary Label literally to "Nested Custom"
    const cardInstId = insertInstance(doc, cardMaster.id, pageId, { x: 340, y: 180 })
    doc.nodes[cardInstId].instance!.overrides['k-card-btn'] = {
      propertyValues: { p2: 'Nested Custom' },
    }

    // CardInstBound binds nested Button/Secondary Label to BtnText
    const cardInstBoundId = insertInstance(doc, cardMaster.id, pageId, { x: 340, y: 320 })
    doc.nodes[cardInstBoundId].instance!.overrides['k-card-btn'] = {
      bindings: { 'componentOverrides.p2': 'btnText' },
    }

    // DeepInst (3-level nested override)
    const deepInstId = insertInstance(doc, pageMaster.id, pageId, { x: 600, y: 180 })
    doc.nodes[deepInstId].instance!.overrides['k-page-card/k-card-btn'] = {
      propertyValues: { p2: 'Deep Custom' },
    }

    const editor = makeEditor(doc)
    const textOf = (ownerId: string, key: string) =>
      Object.values(editor.state.doc.nodes).find(
        n => n.instanceOrigin?.owner === ownerId && n.instanceOrigin.key === key,
      )?.text
    const visibleOf = (ownerId: string, key: string) =>
      Object.values(editor.state.doc.nodes).find(
        n => n.instanceOrigin?.owner === ownerId && n.instanceOrigin.key === key,
      )?.visible

    expect(textOf(primaryInstId, 'k-primary-label')).toBe('Submit Now')
    expect(textOf(secondaryInstId, 'k-secondary-label')).toBe('Submit Now')
    expect(textOf(cardInstId, 'k-card-btn/k-secondary-label')).toBe('Nested Custom')
    expect(textOf(cardInstBoundId, 'k-card-btn/k-secondary-label')).toBe('Submit Now')
    expect(textOf(deepInstId, 'k-page-card/k-card-btn/k-secondary-label')).toBe('Deep Custom')

    // Combine Button/Primary + Button/Secondary as variants
    editor.select([primary.id, secondary.id])
    editor.combineVariants()

    // Nested literal overrides must NOT revert to "Default"
    expect(textOf(cardInstId, 'k-card-btn/k-secondary-label')).toBe('Nested Custom')
    expect(textOf(deepInstId, 'k-page-card/k-card-btn/k-secondary-label')).toBe('Deep Custom')
    expect(editor.authoredDocument.nodes[cardInstId].instance!.overrides['k-card-btn'].propertyValues).toEqual({ p1: 'Nested Custom' })
    expect(editor.authoredDocument.nodes[deepInstId].instance!.overrides['k-page-card/k-card-btn'].propertyValues).toEqual({ p1: 'Deep Custom' })

    // Bindings must be remapped to p1 / b1 with zero stale p2 / b2 keys
    expect(editor.authoredDocument.nodes[secondaryInstId].bindings).toEqual({
      'componentOverrides.p1': 'btnText',
      'componentOverrides.b1': 'showBadge',
    })
    expect(editor.authoredDocument.nodes[secondaryRootOverrideInstId].instance!.overrides.$root?.bindings).toEqual({
      'componentOverrides.p1': 'btnText',
    })
    expect(editor.authoredDocument.nodes[cardInstBoundId].instance!.overrides['k-card-btn'].bindings).toEqual({
      'componentOverrides.p1': 'btnText',
    })

    // Updating variables must propagate to primary, secondary, $root-bound, and nested instances alike
    editor.change('update variables', draft => {
      draft.designSystem!.variables.btnText.values.Default = 'Updated CTA'
      draft.designSystem!.variables.showBadge.values.Default = false
    })
    expect(textOf(primaryInstId, 'k-primary-label')).toBe('Updated CTA')
    expect(textOf(secondaryInstId, 'k-secondary-label')).toBe('Updated CTA')
    expect(textOf(secondaryRootOverrideInstId, 'k-secondary-label')).toBe('Updated CTA')
    expect(textOf(cardInstBoundId, 'k-card-btn/k-secondary-label')).toBe('Updated CTA')
    expect(visibleOf(primaryInstId, 'k-primary-badge')).toBe(false)
    expect(visibleOf(secondaryInstId, 'k-secondary-badge')).toBe(false)
    expect(textOf(cardInstId, 'k-card-btn/k-secondary-label')).toBe('Nested Custom')
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('simultaneously remaps swapped property IDs (p1 <-> p2) without clobbering values or bindings', () => {
    const doc = blank('Swapped Prop IDs')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.copy = { name: 'Copy', modes: ['Default'], defaultMode: 'Default' }
    system.variables.varLabel = { name: 'LabelVar', kind: 'string', collection: 'copy', values: { Default: 'BoundLabel' } }
    system.variables.varHint = { name: 'HintVar', kind: 'string', collection: 'copy', values: { Default: 'BoundHint' } }

    const pageId = doc.pages[0].id
    const m1 = node('frame', 0, 0, 120, 60)
    const m1t1 = node('text', 0, 0, 100, 20)
    m1t1.componentKey = 'k1'
    const m1t2 = node('text', 0, 24, 100, 20)
    m1t2.componentKey = 'k2'
    m1.children = [m1t1.id, m1t2.id]
    m1.component = {
      variants: {},
      properties: {
        p1: { name: 'Label', kind: 'text', targetKey: 'k1', defaultValue: 'L' },
        p2: { name: 'Hint', kind: 'text', targetKey: 'k2', defaultValue: 'H' },
      },
    }

    const m2 = node('frame', 160, 0, 120, 60)
    const m2t1 = node('text', 0, 0, 100, 20)
    m2t1.componentKey = 'k3'
    const m2t2 = node('text', 0, 24, 100, 20)
    m2t2.componentKey = 'k4'
    m2.children = [m2t1.id, m2t2.id]
    m2.component = {
      variants: {},
      properties: {
        // IDs intentionally swapped relative to m1!
        p1: { name: 'Hint', kind: 'text', targetKey: 'k3', defaultValue: 'H' },
        p2: { name: 'Label', kind: 'text', targetKey: 'k4', defaultValue: 'L' },
      },
    }

    for (const n of [m1, m1t1, m1t2, m2, m2t1, m2t2]) doc.nodes[n.id] = n
    doc.pages[0].children.push(m1.id, m2.id)

    const inst2Id = insertInstance(doc, m2.id, pageId, { x: 320, y: 0 })
    doc.nodes[inst2Id].instance!.propertyValues = { p1: 'MyHint', p2: 'MyLabel' }
    doc.nodes[inst2Id].bindings = {
      'componentOverrides.p1': 'varHint',
      'componentOverrides.p2': 'varLabel',
    }

    variantSet(doc, [m1.id, m2.id], pageId)
    expect(doc.nodes[inst2Id].instance!.propertyValues).toEqual({ p2: 'MyHint', p1: 'MyLabel' })
    expect(doc.nodes[inst2Id].bindings).toEqual({
      'componentOverrides.p2': 'varHint',
      'componentOverrides.p1': 'varLabel',
    })
  })
})
