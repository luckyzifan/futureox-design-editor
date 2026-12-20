import { describe, expect, test } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import { blank, node } from './model'
import { exportDesignTailwindHtml, tailwindExportZip } from './tailwind-handoff'

describe('Tailwind CSS v4 HTML handoff export', () => {
  test('emits semantic Flex/Grid, spacing scale, typography, glass backdrop-blur, and escapes HTML', () => {
    const doc = blank('Hero <App>')
    const card = node('frame', 0, 0, 320, 180)
    card.name = 'Glass Card'
    card.layout = {
      mode: 'vertical',
      gap: 16,
      lineGap: 0,
      padding: [24, 24, 24, 24],
      wrap: false,
      justify: 'space-between',
      align: 'center',
      columns: 1,
      fillRows: false,
    }
    card.radii = [16, 16, 16, 16]
    card.fills = [{ ...card.fills[0], color: '#ffffff', opacity: 0.8 }]
    card.effects = [
      { id: 'fx1', kind: 'glass', visible: true, x: 0, y: 0, radius: 18, spread: 0, color: '#ffffff', opacity: 1, amount: 0 },
    ]
    const heading = node('text', 0, 0, 200, 40)
    heading.name = 'Title'
    heading.text = 'Hello <Tailwind> & Glass'
    heading.fontSize = 32
    heading.textStyle = {
      fontId: 'default',
      fallbacks: [],
      weight: 700,
      lineHeight: 1.25,
      letterSpacing: 0,
      wrap: true,
      align: 'start',
      direction: 'auto',
    }
    heading.fills = [{ ...heading.fills[0], color: '#0f172a', opacity: 1 }]
    card.children = [heading.id]

    doc.nodes[card.id] = card
    doc.nodes[heading.id] = heading
    doc.pages[0].children = [card.id]

    const result = exportDesignTailwindHtml(doc)
    expect(result.nodeCount).toBe(2)
    expect(result.truncated).toBe(false)
    expect(result.classesByNode[card.id]).toContain('flex flex-col')
    expect(result.classesByNode[card.id]).toContain('gap-4')
    expect(result.classesByNode[card.id]).toContain('p-6')
    expect(result.classesByNode[card.id]).toContain('rounded-2xl')
    expect(result.classesByNode[card.id]).toContain('backdrop-blur-[18px]')
    expect(result.classesByNode[card.id]).toContain('bg-[#ffffff/80]')
    expect(result.classesByNode[heading.id]).toContain('font-bold')
    expect(result.snippet).toContain('<h1')
    expect(result.snippet).toContain('Hello &lt;Tailwind&gt; &amp; Glass')
    expect(result.html).toContain('<title>Hero &lt;App&gt;</title>')

    const archive = unzipSync(tailwindExportZip(result))
    expect(strFromU8(archive['index.html'])).toBe(result.html)
    const manifest = JSON.parse(strFromU8(archive['tailwind-classes.json']))
    expect(manifest.nodeCount).toBe(2)
  })
})
