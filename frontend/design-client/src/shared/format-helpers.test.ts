import { describe, expect, it } from 'vitest'
import { clamp, escapeHtml, formatBytesBinary, formatBytesDecimal } from './format-helpers'

// Pre-consolidation implementations copied verbatim from the audit baseline
// (ed5afc57f) so every shared helper is asserted output-identical against the
// exact code it replaced.

// selection-scale.ts (max-outer ordering)
const clampSelectionScale = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
// animation-orchestrator.ts (min-outer ordering)
const clampOrchestrator = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)
// svg-color.ts (min-outer ordering)
const clampSvgColor = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))
// prototype-nested-scroll.ts (two-argument form clamping to [0, limit])
const clampNestedScroll = (value: number, limit: number) => Math.max(0, Math.min(value, limit))

// tailwind-handoff.ts (single-pass map)
const tailwindEscapeMap: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}
const escapeHtmlTailwind = (text: string): string => text.replace(/[&<>"']/g, ch => tailwindEscapeMap[ch] ?? ch)
// print-setup.ts (five sequential replacements)
const escapeHtmlPrintSetup = (text: string): string => text
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;')

// GpuMemoryPanel.tsx (binary IEC units)
function formatBytesGpuMemory(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '—'
  if (value < 1024) return `${value} B`
  const units = ['KiB', 'MiB', 'GiB']
  let scaled = value
  let unit = 'B'
  for (const next of units) {
    if (scaled < 1024) break
    scaled /= 1024
    unit = next
  }
  return `${scaled >= 100 ? scaled.toFixed(0) : scaled.toFixed(1)} ${unit}`
}
// sketch-image-commands.ts (decimal-style labels; the unused locale parameter is dropped)
function formatBytesSketchImage(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

describe('clamp equivalence with pre-consolidation implementations', () => {
  // Bounds pairs are restricted to min <= max: that is the precondition every
  // historical call site satisfies (all bounds are ordered literals or
  // non-negative derived limits), and it is documented on the shared helper.
  const boundsPairs: ReadonlyArray<readonly [number, number]> = [
    [0, 1e7],
    [-1e7, 1e7],
    [0, 255],
    [0, 1],
    [0, 100],
    [-1e6, 1e6],
    [0.01, 1e7],
    [0, 0],
    [-5, -2],
    [3, 3],
  ]
  const values = [NaN, Infinity, -Infinity, 0, -0, 1, -1, 0.5, 255, 256, -100, 1e7, 1e7 + 1, -1e7 - 1, 123.456, Number.EPSILON]

  for (const [min, max] of boundsPairs) {
    for (const value of values) {
      it(`clamp(${value}, ${min}, ${max}) matches all four previous implementations`, () => {
        const shared = clamp(value, min, max)
        expect(shared).toBe(clampSelectionScale(value, min, max))
        expect(shared).toBe(clampOrchestrator(value, min, max))
        expect(shared).toBe(clampSvgColor(value, min, max))
        // The nested-scroll two-argument form equals the three-argument clamp
        // against [0, limit] for every limit >= 0 (its callers only produce
        // non-negative limits; [0,0] and [-5,-2] here exercise limit=0 and are
        // compared through the pair loop only for the three-argument forms).
        if (min === 0 && max >= 0) expect(clamp(value, 0, max)).toBe(clampNestedScroll(value, max))
      })
    }
  }
})

describe('clamp contract', () => {
  it('keeps in-range values untouched and pins out-of-range values to the bounds', () => {
    expect(clamp(0.25, 0, 1)).toBe(0.25)
    expect(clamp(-3, 0, 1)).toBe(0)
    expect(clamp(4, 0, 1)).toBe(1)
    expect(clamp(2, 0, 0)).toBe(0)
    expect(clamp(-3, -5, -2)).toBe(-3)
    expect(clamp(3, 3, 3)).toBe(3)
  })
  it('propagates NaN and clamps ±Infinity', () => {
    expect(Number.isNaN(clamp(NaN, 0, 1))).toBe(true)
    expect(clamp(Infinity, 0, 1)).toBe(1)
    expect(clamp(-Infinity, 0, 1)).toBe(0)
    expect(clamp(Infinity, -5, -2)).toBe(-2)
    expect(clamp(-Infinity, -5, -2)).toBe(-5)
  })
})

describe('escapeHtml equivalence with pre-consolidation implementations', () => {
  const samples = [
    '',
    '&',
    '<',
    '>',
    '"',
    "'",
    '&<>"\'',
    'plain text without specials',
    '设计 & <节点> "名称" \'别名\'',
    'already escaped &amp; &lt; &gt; &quot; &#39;',
    'a&b<c>d"e\'f&&g<<h>>',
    "name-with-'quote",
    'брönen&<stack>',
    '🎯&<>',
    '</script><script>alert(1)</script>',
    "attr='value' double=\"quoted\"",
  ]
  for (const text of samples) {
    it(`escapeHtml(${JSON.stringify(text)}) matches both previous implementations`, () => {
      const shared = escapeHtml(text)
      expect(shared).toBe(escapeHtmlTailwind(text))
      expect(shared).toBe(escapeHtmlPrintSetup(text))
    })
  }
  it('escapes each of the five significant characters to its entity', () => {
    expect(escapeHtml('&<>"\'')).toBe('&amp;&lt;&gt;&quot;&#39;')
  })
})

describe('formatBytesBinary equivalence and contract', () => {
  const samples = [undefined, NaN, Infinity, -Infinity, -0, 0, 1, 512, 1023, 1024, 1025, 1536, 10240,
    1024 * 1024 - 1, 1024 * 1024, 1024 * 1024 + 512, 104857600, 100 * 1024 * 1024, 1024 ** 3 - 1,
    1024 ** 3, 2 * 1024 ** 3, 1024 ** 4, 5 * 1024 ** 4, 123456789, -2048]
  for (const value of samples) {
    it(`formatBytesBinary(${value === undefined ? 'undefined' : value}) matches the GpuMemoryPanel implementation`, () => {
      expect(formatBytesBinary(value)).toBe(formatBytesGpuMemory(value))
    })
  }
  it('renders placeholders and IEC units at the documented boundaries', () => {
    expect(formatBytesBinary(undefined)).toBe('—')
    expect(formatBytesBinary(NaN)).toBe('—')
    expect(formatBytesBinary(1023)).toBe('1023 B')
    expect(formatBytesBinary(1024)).toBe('1.0 KiB')
    expect(formatBytesBinary(1024 * 1024)).toBe('1.0 MiB')
    expect(formatBytesBinary(1024 ** 3)).toBe('1.0 GiB')
    expect(formatBytesBinary(100 * 1024)).toBe('100 KiB')
    expect(formatBytesBinary(1024 ** 4)).toBe('1024 GiB')
  })
})

describe('formatBytesDecimal equivalence and contract', () => {
  const samples = [0, -0, 1, 512, 1023, 1024, 1025, 1536, 10240, 1024 * 1024 - 1, 1024 * 1024,
    1024 * 1024 + 1, 104857600, 123456789, -2048]
  for (const bytes of samples) {
    it(`formatBytesDecimal(${bytes}) matches the sketch-image-commands implementation`, () => {
      expect(formatBytesDecimal(bytes)).toBe(formatBytesSketchImage(bytes))
    })
  }
  it('uses the documented B/KB/MB boundaries', () => {
    expect(formatBytesDecimal(1023)).toBe('1023 B')
    expect(formatBytesDecimal(1024)).toBe('1.0 KB')
    expect(formatBytesDecimal(1024 * 1024)).toBe('1.00 MB')
    expect(formatBytesDecimal(123456789)).toBe('117.74 MB')
  })
})
