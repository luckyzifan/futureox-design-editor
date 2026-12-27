// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'
import { decodeSvgFileBytes, decodeSvgTextBytes } from './export-options'
import { importSvg } from './import-svg'
import { filename, sanitizeWindowsReservedFilename } from './export'
import { allAssetsZip, type AllAssetRun } from './all-assets-run'

function utf16leWithBom(text: string): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2)
  out[0] = 0xff
  out[1] = 0xfe
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    out[2 + i * 2] = code & 0xff
    out[2 + i * 2 + 1] = code >>> 8
  }
  return out
}

function utf16beWithBom(text: string): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2)
  out[0] = 0xfe
  out[1] = 0xff
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    out[2 + i * 2] = code >>> 8
    out[2 + i * 2 + 1] = code & 0xff
  }
  return out
}

describe('Windows media & format parity (#2033, #2035, #2036)', () => {
  test('#2033 decodes UTF-16LE/BE (PowerShell Out-File) and UTF-8 BOM SVGs, and reports actionable error for GBK', () => {
    const src = '<?xml version="1.0" encoding="UTF-16"?><svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="20" height="20" fill="#ff0000"/></svg>'
    expect(decodeSvgFileBytes(utf16leWithBom(src))).toContain('<rect')
    expect(decodeSvgFileBytes(utf16beWithBom(src))).toContain('<rect')

    const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')])
    expect(decodeSvgTextBytes(utf8Bom)).toContain('<svg')

    const gbkDeclared = new TextEncoder().encode('<?xml version="1.0" encoding="GBK"?><svg xmlns="http://www.w3.org/2000/svg"/>')
    expect(() => decodeSvgFileBytes(gbkDeclared)).toThrow(/GBK.*UTF-8/)

    // Invalid raw GBK bytes without XML encoding declaration must not leak raw TypeError.
    const rawGbk = new Uint8Array([0x3c, 0x73, 0x76, 0x67, 0x20, 0xd6, 0xd0, 0xce, 0xc4, 0x2f, 0x3e])
    expect(() => decodeSvgFileBytes(rawGbk)).toThrow(/UTF-8/)
  })

  test('#2035 imports Illustrator class stylesheets and single-pass blur/drop-shadow filters while failing closed on unsafe CSS', () => {
    const illustratorSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">
        <defs>
          <style>
            .cls-1 { fill: #ff3366; stroke: #112233; stroke-width: 3px; opacity: 0.75; }
            .cls-2 { fill: #00aa88; }
          </style>
          <filter id="soft-blur"><feGaussianBlur stdDeviation="4"/></filter>
          <filter id="card-shadow"><feDropShadow dx="2" dy="6" stdDeviation="3" flood-color="#102030" flood-opacity="0.4"/></filter>
        </defs>
        <rect id="styled" class="cls-1" width="50" height="40" filter="url(#soft-blur)"/>
        <rect id="overridden" class="cls-1 cls-2" style="fill:#2244ff" width="20" height="20" filter="url(#card-shadow)"/>
      </svg>
    `
    const { document } = importSvg(illustratorSvg)
    const nodes = Object.values(document.nodes)
    const styled = nodes.find(n => n.name === 'styled')!
    expect(styled.fills[0]?.color).toBe('#ff3366')
    expect(styled.strokes[0]?.paint.color).toBe('#112233')
    expect(styled.strokes[0]?.width).toBe(3)
    expect(styled.opacity).toBeCloseTo(0.75)
    expect(styled.effects).toHaveLength(1)
    expect(styled.effects[0]).toMatchObject({ kind: 'blur', radius: 8 })

    const overridden = nodes.find(n => n.name === 'overridden')!
    expect(overridden.fills[0]?.color).toBe('#2244ff')
    expect(overridden.effects[0]).toMatchObject({ kind: 'shadow', x: 2, y: 6, radius: 6, color: '#102030', opacity: 0.4 })

    // Unsafe CSS and non-class selectors still fail closed with presentation-attribute guidance.
    expect(() => importSvg('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><style>@import url(https://evil.example/x.css);</style><rect width="5" height="5"/></svg>')).toThrow(/SVG style/)
    expect(() => importSvg('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><style>.a{fill:#fff!important}</style><rect class="a" width="5" height="5"/></svg>')).toThrow(/SVG style/)
  })

  test('#2036 sanitizes Windows reserved device names in export filenames and fails closed in All Assets ZIP', () => {
    expect(filename('CON')).toBe('CON_')
    expect(filename('con.png')).toBe('con_.png')
    expect(filename('NUL')).toBe('NUL_')
    expect(filename('COM1.tar.gz')).toBe('COM1_.tar.gz')
    expect(filename('LPT9')).toBe('LPT9_')
    expect(sanitizeWindowsReservedFilename('PRN.svg')).toBe('PRN_.svg')
    expect(filename('CONNECT')).toBe('CONNECT')

    const badRun = {
      documentId: 'doc',
      pageId: 'p1',
      revision: 1,
      scope: 'page',
      startedAt: '',
      complete: true,
      items: [{
        status: 'delivered',
        bytes: new Uint8Array([1, 2, 3]),
        task: { path: 'CON.png', id: '1', documentId: 'doc', pageId: 'p1', pageName: 'P', revision: 1, nodeId: 'n1', nodeName: 'CON', format: 'png', scale: 1, suffix: '', executable: true, pixelCount: 1 },
      }],
    } as unknown as AllAssetRun
    expect(() => allAssetsZip(badRun)).toThrow(/导出路径无效/)
  })
})
