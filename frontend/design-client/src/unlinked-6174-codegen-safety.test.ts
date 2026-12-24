import { describe, expect, test } from 'vitest'
import { generateDevCode } from './dev-codegen'
import { emptySystem } from './design-system'
import { blank, defaultSizing, defaultTextStyle, effect, node, paint, type DesignDocument, type DesignNode } from './model'
import { exportDesignTailwindHtml } from './tailwind-handoff'

function addNode(doc: DesignDocument, item: DesignNode, roots: string[] = []) {
  doc.nodes[item.id] = item
  roots.push(item.id)
  return item
}

describe('#6174 codegen safety and syntax boundaries', () => {
  test('Tailwind handoff escapes the main background class attribute', () => {
    const doc = blank('Main class XSS')
    doc.pages[0].background = '"><script>alert(1)</script>'
    const root = addNode(doc, node('frame', 0, 0, 120, 60))
    root.fills = [paint('#ffffff')]
    doc.pages[0].children = [root.id]

    const result = exportDesignTailwindHtml(doc)
    expect(result.html).not.toContain('<script>alert(1)</script>')
    expect(result.snippet).not.toContain('<script>alert(1)</script>')
    expect(result.snippet).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(result.snippet).toContain('<main class="relative min-h-screen bg-[&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;]">')
  })

  test('Tailwind multi-fill images use the same strict data-URI/URL allowlist as single fills', () => {
    const doc = blank('Multi-fill allowlist')
    const malicious = addNode(doc, node('rectangle', 0, 0, 120, 60))
    malicious.fills = [
      { ...paint('#ffffff'), kind: 'solid' },
      { ...paint('#ffffff', 'image'), image: 'data:image/svg+xml,<svg onload=alert(1)>' },
    ]
    const maliciousUrl = addNode(doc, node('rectangle', 0, 80, 120, 60))
    maliciousUrl.fills = [
      { ...paint('#ffffff'), kind: 'solid' },
      { ...paint('#ffffff', 'image'), image: "https://example.com/a')],<svg onload=alert(1)>" },
    ]
    const safePng = addNode(doc, node('rectangle', 160, 0, 120, 60))
    safePng.fills = [
      { ...paint('#ffffff'), kind: 'solid' },
      { ...paint('#ffffff', 'image'), image: 'data:image/png;base64,AAAA' },
    ]
    const safeHttps = addNode(doc, node('rectangle', 160, 80, 120, 60))
    safeHttps.fills = [
      { ...paint('#ffffff'), kind: 'solid' },
      { ...paint('#ffffff', 'image'), image: 'https://example.com/bg.png?x=1' },
    ]
    doc.pages[0].children = [malicious.id, maliciousUrl.id, safePng.id, safeHttps.id]

    const result = exportDesignTailwindHtml(doc)
    expect(result.classesByNode[malicious.id]).not.toContain('data:image')
    expect(result.classesByNode[malicious.id]).not.toContain('onload')
    expect(result.classesByNode[malicious.id]).toContain('linear-gradient(#ffffff,#ffffff)')
    expect(result.classesByNode[maliciousUrl.id]).not.toContain('onload')
    expect(result.classesByNode[maliciousUrl.id]).not.toContain("https://example.com/a")
    expect(result.classesByNode[safePng.id]).toContain("url('data:image/png;base64,AAAA')")
    expect(result.classesByNode[safeHttps.id]).toContain("url('https://example.com/bg.png?x=1')")
  })

  test('Tailwind handoff never emits NaN/Infinity from non-finite geometry', () => {
    const doc = blank('Non-finite')
    const root = addNode(doc, node('frame', 0, 0, Number.NaN, Number.POSITIVE_INFINITY))
    root.transform = [1, 0, 0, 1, Number.NaN, Number.POSITIVE_INFINITY]
    root.sizing = { ...defaultSizing(), width: 'relative', widthRatio: Number.NaN }
    root.effects = [{
      ...effect('shadow'),
      x: Number.NaN,
      y: Number.POSITIVE_INFINITY,
      radius: Number.NaN,
      spread: Number.NEGATIVE_INFINITY,
      color: '#000000',
      opacity: 1,
    }]
    doc.pages[0].children = [root.id]

    const result = exportDesignTailwindHtml(doc)
    const classes = result.classesByNode[root.id]
    expect(classes).not.toMatch(/NaN|Infinity/)
    expect(result.html).not.toMatch(/NaN|Infinity/)
    expect(classes).toContain('left-[0px]')
    expect(classes).toContain('top-[0px]')
    expect(classes).toContain('shadow-[0px_0px_0px_0px_#000000]')
  })

  test('React-Tailwind escapes template-literal syntax and deduplicates generated component names', () => {
    const doc = blank('React template safety')
    doc.fonts = {
      evil: { family: 'Evil` + alert(1) + `${globalThis}', data: '' },
    }
    const cardA = addNode(doc, node('frame', 0, 0, 120, 60))
    cardA.name = 'Card 1'
    cardA.fills = [paint('`${alert(2)}`')]
    const cardB = addNode(doc, node('frame', 140, 0, 120, 60))
    cardB.name = 'Card-1'
    cardB.fills = [paint('#ffffff')]
    const title = addNode(doc, node('text', 0, 80, 200, 24))
    title.name = 'Injected Title'
    title.text = 'Hello'
    title.fontSize = 16
    title.fills = [paint('#000000')]
    title.textStyle = { ...defaultTextStyle(), fontId: 'evil' }
    doc.pages[0].children = [cardA.id, cardB.id, title.id]

    const output = generateDevCode(doc, {
      pageId: doc.pages[0].id,
      nodeIds: [cardA.id, cardB.id, title.id],
      platform: 'react-tailwind',
      unit: 'px',
    })
    expect(output).not.toContain('globalThis')
    expect(output).not.toContain('alert(1)')
    expect(output).not.toContain('alert(2)')
    expect(output).toContain('bg-[transparent]')
    expect(output.match(/export interface Card1Props\b/g)).toHaveLength(1)
    expect(output.match(/export interface Card12Props\b/g)).toHaveLength(1)
    expect(output.match(/export function Card1\(/g)).toHaveLength(1)
    expect(output.match(/export function Card12\(/g)).toHaveLength(1)
    const componentNames = [...output.matchAll(/export function (\w+)\(/g)].map(match => match[1])
    expect(new Set(componentNames).size).toBe(componentNames.length)
  })

  test('React-Tailwind escapes arbitrary token text inserted into className template literals', () => {
    const doc = blank('Token template safety')
    doc.schemaVersion = 6
    const system = emptySystem()
    system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    system.variables.bad = {
      name: 'Bad Token',
      kind: 'color',
      collection: 'theme',
      codeSyntax: { WEB: 'var(--x`${globalThis})' },
      values: { Light: '#123456' },
    }
    doc.designSystem = system
    const box = addNode(doc, node('rectangle', 0, 0, 80, 40))
    box.fills = [paint('#123456')]
    box.bindings = { 'fills.0.color': 'bad' }
    doc.pages[0].children = [box.id]

    const output = generateDevCode(doc, {
      pageId: doc.pages[0].id,
      nodeIds: [box.id],
      platform: 'react-tailwind',
      unit: 'px',
    })
    expect(output).toContain('bg-[color:var(--x\\`\\${globalThis})]')
  })

  test('SwiftUI inner-shadow comments neutralize line breaks and code separators', () => {
    const doc = blank('Swift comment injection')
    const box = addNode(doc, node('rectangle', 0, 0, 120, 80))
    box.fills = [paint('#ffffff')]
    box.effects = [{
      ...effect('inner-shadow'),
      color: '#000\nprint("INJECTED")\u2028let injected = true',
      opacity: 1,
    }]
    doc.pages[0].children = [box.id]

    const swift = generateDevCode(doc, {
      pageId: doc.pages[0].id,
      nodeIds: [box.id],
      platform: 'swiftui',
      unit: 'pt',
    })
    const lines = swift.split('\n')
    expect(lines.some(line => line.trim().startsWith('print('))).toBe(false)
    expect(lines.some(line => line.trim().startsWith('let injected'))).toBe(false)
    expect(swift).not.toContain('\u2028')
    expect(swift).toContain('// Inner shadow: color=#000 print("INJECTED") let injected = true, radius=')
  })

  test('SwiftUI string literals use valid scalar escapes for control and separator characters', () => {
    const doc = blank('Swift string escapes')
    doc.fonts = {
      bad: { family: 'Bad\x08\x0c\x00Font', data: '' },
    }
    const plain = addNode(doc, node('text', 0, 0, 200, 24))
    plain.name = 'Plain'
    plain.text = 'A\x00B\u2028C'
    plain.fontSize = 16
    plain.fills = [paint('#000000')]
    plain.textStyle = { ...defaultTextStyle(), fontId: 'bad' }
    const rich = addNode(doc, node('text', 0, 40, 200, 24))
    rich.name = 'Rich'
    rich.text = 'A\x00B\u2028C'
    rich.fontSize = 16
    rich.fills = [paint('#000000')]
    rich.textStyle = { ...defaultTextStyle(), fontId: 'bad' }
    rich.textRuns = [{ start: 0, end: rich.text.length }]
    doc.pages[0].children = [plain.id, rich.id]

    const swift = generateDevCode(doc, {
      pageId: doc.pages[0].id,
      nodeIds: [plain.id, rich.id],
      platform: 'swiftui',
      unit: 'pt',
      unitScale: 1,
    })
    expect(swift).toContain('.font(.custom("Bad\\u{8}\\u{c}\\u{0}Font", size: 16))')
    expect(swift.match(/\.font\(\.custom\("Bad\\u\{8\}\\u\{c\}\\u\{0\}Font", size: 16\)/g)?.length).toBeGreaterThanOrEqual(2)
    expect(swift).toContain('Text("A\\u{0}B\\u{2028}C")')
    expect(swift).not.toContain('\x08')
    expect(swift).not.toContain('\x0c')
    expect(swift).not.toContain('\x00')
    expect(swift).not.toContain('\u2028')
    expect(swift).not.toContain('\\b')
    expect(swift).not.toContain('\\f')

    const compose = generateDevCode(doc, {
      pageId: doc.pages[0].id,
      nodeIds: [rich.id],
      platform: 'compose',
      unit: 'dp',
    })
    expect(compose).toContain('append("A\\u0000B\\u2028C")')
    expect(compose).not.toContain('\x00')
    expect(compose).not.toContain('\u2028')
  })
})
