import { zlibSync } from 'fflate'
import { afterEach, describe, expect, test } from 'vitest'
import { blank, node, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { epsFromSvg } from './export-eps'
import { decodePsdComposite, encodeRgbaPng, flattenPsdToPngDataUrl } from './psd-flatten'
import { parseClipboardRichText, parseRichTextHtml, parseRichTextRtf, richTextColorManagement, richTextRunPatch } from './rich-text-paste'
import { bytesToDataUrl } from './shared/encoding'
import { importVariableModeTokens } from './variable-tokens'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function buildPsd(opts: {
  width: number
  height: number
  channels: number
  depth: 8 | 16
  colorMode: 1 | 2 | 3 | 4
  compression: 0 | 1 | 2 | 3
  colorModeData?: Uint8Array
  imageData: Uint8Array
}): Uint8Array {
  const colorData = opts.colorModeData ?? new Uint8Array(0)
  const header = new Uint8Array(26)
  const hv = new DataView(header.buffer)
  header.set([0x38, 0x42, 0x50, 0x53], 0) // '8BPS'
  hv.setUint16(4, 1, false)
  hv.setUint16(12, opts.channels, false)
  hv.setUint32(14, opts.height, false)
  hv.setUint32(18, opts.width, false)
  hv.setUint16(22, opts.depth, false)
  hv.setUint16(24, opts.colorMode, false)

  const colorLen = new Uint8Array(4)
  new DataView(colorLen.buffer).setUint32(0, colorData.length, false)
  const emptySection = new Uint8Array(4)
  const compBytes = new Uint8Array(2)
  new DataView(compBytes.buffer).setUint16(0, opts.compression, false)

  const parts = [header, colorLen, colorData, emptySection, emptySection, compBytes, opts.imageData]
  const total = parts.reduce((sum, p) => sum + p.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function pixelAt(rgba: Uint8Array, index: number): [number, number, number, number] {
  const at = index * 4
  return [rgba[at], rgba[at + 1], rgba[at + 2], rgba[at + 3]]
}

function tokenFixture(displayP3 = false) {
  const doc = blank('Token Parity')
  doc.schemaVersion = 42
  if (displayP3) {
    doc.colorManagement = {
      documentSpace: 'display-p3',
      compositingSpace: 'display-p3',
      referenceWhiteNits: 203,
      peakLuminanceNits: 1000,
    }
    doc.rasterProfile = 'figma'
  }
  const system = emptySystem()
  system.collections.c = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
  system.activeModes.c = 'Default'
  doc.designSystem = system
  return { doc, system }
}

function tinyJpegBytes(width: number, height: number): Uint8Array {
  // Minimal valid JFIF header + SOF0 frame header + EOI for EPS /DCTDecode header parsing.
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >>> 8) & 0xff, height & 0xff,
    (width >>> 8) & 0xff, width & 0xff,
    0x03,
    0x01, 0x11, 0x00,
    0x02, 0x11, 0x00,
    0x03, 0x11, 0x00,
    0xff, 0xd9,
  ])
}

describe('#6913 Photoshop .psd decoder (psd-flatten.ts)', () => {
  test('decodes Adobe inverted CMYK channels accurately (white=255,255,255,255 -> RGB 255,255,255)', () => {
    // 2x2 CMYK image: [Red, Green, Blue, White] plus a 5th non-inverted alpha channel.
    // Adobe PSD CMYK encoding: 255 = 0% ink, 0 = 100% ink.
    // Red=(255,0,0,255), Green=(0,255,0,255), Blue=(0,0,255,255), White=(255,255,255,255)
    const cPlane = [255, 0, 0, 255]
    const mPlane = [0, 255, 0, 255]
    const yPlane = [0, 0, 255, 255]
    const kPlane = [255, 255, 255, 255]
    const aPlane = [255, 200, 128, 255]
    const psd = buildPsd({
      width: 2,
      height: 2,
      channels: 5,
      depth: 8,
      colorMode: 4,
      compression: 0,
      imageData: new Uint8Array([...cPlane, ...mPlane, ...yPlane, ...kPlane, ...aPlane]),
    })
    const decoded = decodePsdComposite(psd)
    expect(decoded.width).toBe(2)
    expect(decoded.height).toBe(2)
    expect(pixelAt(decoded.rgba, 0)).toEqual([255, 0, 0, 255])
    expect(pixelAt(decoded.rgba, 1)).toEqual([0, 255, 0, 200])
    expect(pixelAt(decoded.rgba, 2)).toEqual([0, 0, 255, 128])
    expect(pixelAt(decoded.rgba, 3)).toEqual([255, 255, 255, 255])

    // Pure black with 100% K ink (K=0) and 50% gray (C=M=Y=255, K=128)
    const cmykBlackGray = buildPsd({
      width: 2,
      height: 1,
      channels: 4,
      depth: 8,
      colorMode: 4,
      compression: 0,
      imageData: new Uint8Array([
        255, 255, // C
        255, 255, // M
        255, 255, // Y
        0, 128, // K
      ]),
    })
    const bg = decodePsdComposite(cmykBlackGray)
    expect(pixelAt(bg.rgba, 0)).toEqual([0, 0, 0, 255])
    expect(pixelAt(bg.rgba, 1)).toEqual([128, 128, 128, 255])
  })

  test('reads 768-byte non-interleaved planar Indexed color table (256 R, 256 G, 256 B)', () => {
    const palette = new Uint8Array(768)
    // Index 0 = Red (255, 0, 0), 1 = Green (0, 255, 0), 2 = Blue (0, 0, 255), 3 = White (255, 255, 255), 255 = Amber (250, 180, 30)
    palette[0] = 255; palette[256 + 0] = 0; palette[512 + 0] = 0
    palette[1] = 0; palette[256 + 1] = 255; palette[512 + 1] = 0
    palette[2] = 0; palette[256 + 2] = 0; palette[512 + 2] = 255
    palette[3] = 255; palette[256 + 3] = 255; palette[512 + 3] = 255
    palette[255] = 250; palette[256 + 255] = 180; palette[512 + 255] = 30

    const psd = buildPsd({
      width: 5,
      height: 1,
      channels: 1,
      depth: 8,
      colorMode: 2,
      compression: 0,
      colorModeData: palette,
      imageData: new Uint8Array([0, 1, 2, 3, 255]),
    })
    const decoded = decodePsdComposite(psd)
    expect(pixelAt(decoded.rgba, 0)).toEqual([255, 0, 0, 255])
    expect(pixelAt(decoded.rgba, 1)).toEqual([0, 255, 0, 255])
    expect(pixelAt(decoded.rgba, 2)).toEqual([0, 0, 255, 255])
    expect(pixelAt(decoded.rgba, 3)).toEqual([255, 255, 255, 255])
    expect(pixelAt(decoded.rgba, 4)).toEqual([250, 180, 30, 255])

    // Truncated indexed palette (< 768 bytes) fails closed
    const truncated = buildPsd({
      width: 1,
      height: 1,
      channels: 1,
      depth: 8,
      colorMode: 2,
      compression: 0,
      colorModeData: new Uint8Array(12),
      imageData: new Uint8Array([0]),
    })
    expect(() => decodePsdComposite(truncated)).toThrow('PSD 索引调色板缺失')
  })

  test('propagates 16-bit big-endian carry/borrow across ZIP-with-prediction scanlines', () => {
    // 256x1 16-bit grayscale gradient: pixel[0]=0x0000, delta=+0x00FF per pixel -> pixel[255]=0xFE01 (8-bit 254).
    const width = 256
    const predicted = new Uint8Array(width * 2)
    predicted[0] = 0x00
    predicted[1] = 0x00
    for (let x = 1; x < width; x++) {
      predicted[x * 2] = 0x00
      predicted[x * 2 + 1] = 0xff
    }
    const psd = buildPsd({
      width,
      height: 1,
      channels: 1,
      depth: 16,
      colorMode: 1,
      compression: 3,
      imageData: zlibSync(predicted),
    })
    const decoded = decodePsdComposite(psd)
    expect(pixelAt(decoded.rgba, 0)).toEqual([0, 0, 0, 255])
    expect(pixelAt(decoded.rgba, 2)).toEqual([1, 1, 1, 255]) // 0x01FE -> high byte 1
    expect(pixelAt(decoded.rgba, 128)).toEqual([127, 127, 127, 255]) // 128*255 = 0x7F80 -> high byte 127
    expect(pixelAt(decoded.rgba, 255)).toEqual([254, 254, 254, 255]) // 255*255 = 0xFE01 -> high byte 254

    // Descending 16-bit gradient (borrow across low-byte underflow): 0xFE01 -> 0xFD02 -> ... -> 0x0000
    const descending = new Uint8Array(width * 2)
    descending[0] = 0xfe
    descending[1] = 0x01
    // Delta = (-0x00FF) & 0xFFFF = 0xFF01
    for (let x = 1; x < width; x++) {
      descending[x * 2] = 0xff
      descending[x * 2 + 1] = 0x01
    }
    const descPsd = buildPsd({
      width,
      height: 1,
      channels: 1,
      depth: 16,
      colorMode: 1,
      compression: 3,
      imageData: zlibSync(descending),
    })
    const descDecoded = decodePsdComposite(descPsd)
    expect(pixelAt(descDecoded.rgba, 0)).toEqual([254, 254, 254, 255])
    expect(pixelAt(descDecoded.rgba, 255)).toEqual([0, 0, 0, 255])

    // Full PNG data URL flattening succeeds cleanly
    const flattened = flattenPsdToPngDataUrl(psd)
    expect(flattened.width).toBe(256)
    expect(flattened.height).toBe(1)
    expect(flattened.data.startsWith('data:image/png;base64,')).toBe(true)
  })
})

describe('#6912 W3C DTCG 2025.10 & Figma variable tokens import (variable-tokens.ts)', () => {
  test('preserves Display P3 gamut and alpha even when optional hex fallback is present', () => {
    const { doc, system } = tokenFixture(true)
    const editor = new Editor(doc)
    editors.push(editor)

    const payload = {
      p3WithHex: {
        $type: 'color',
        $value: { colorSpace: 'display-p3', components: [1, 0, 0], alpha: 0.5, hex: '#ff0000' },
      },
      p3OpaqueWithHex: {
        $type: 'color',
        $value: { colorSpace: 'display-p3', components: [0, 1, 0], hex: '#00ff00' },
      },
      srgbAlphaWithHex: {
        $type: 'color',
        $value: { colorSpace: 'srgb', components: [0, 0.5, 1], alpha: 0.4, hex: '#0080ff' },
      },
      hexOnlyFallback: {
        $type: 'color',
        $value: { hex: '#112233' },
      },
      hexOnlyAlphaFallback: {
        $type: 'color',
        $value: { hex: '#ff000080' },
      },
      shadowP3: {
        $type: 'shadow',
        $value: {
          color: { colorSpace: 'display-p3', components: [1, 0, 0], alpha: 0.5, hex: '#ff0000' },
          offsetX: '0px',
          offsetY: '4px',
          blur: '8px',
        },
      },
    }

    editor.change('导入 DTCG 颜色', draft => importVariableModeTokens(draft, 'c', JSON.stringify(payload)))
    const vars = new Map(Object.values(editor.state.doc.designSystem?.variables ?? {}).map(v => [v.name, v.values.Default]))
    expect(vars.get('p3WithHex')).toBe('color(display-p3 1 0 0 / 0.5)')
    expect(vars.get('p3OpaqueWithHex')).toBe('color(display-p3 0 1 0 / 1)')
    expect(vars.get('srgbAlphaWithHex')).toBe('color(srgb 0 0.5 1 / 0.4)')
    expect(vars.get('hexOnlyFallback')).toBe('#112233')
    expect(vars.get('hexOnlyAlphaFallback')).toBe('color(srgb 1 0 0 / 0.501961)')

    const shadowStyle = Object.values(editor.state.doc.designSystem?.styles ?? {}).find(s => s.name === 'shadowP3')
    expect(shadowStyle?.kind).toBe('effect')
    const firstShadow = (shadowStyle?.value as Array<{ color: string; opacity: number }>)[0]
    expect(firstShadow.color).toBe('color(display-p3 1 0 0 / 1)')
    expect(firstShadow.opacity).toBe(0.5)

    // In default sRGB document, Display P3 + hex fallback MUST still fail closed instead of silently degrading to hex!
    const srgbDoc = tokenFixture(false).doc
    expect(() =>
      importVariableModeTokens(
        srgbDoc,
        'c',
        JSON.stringify({
          p3WithHex: {
            $type: 'color',
            $value: { colorSpace: 'display-p3', components: [1, 0, 0], alpha: 0.5, hex: '#ff0000' },
          },
        }),
      ),
    ).toThrow(/Display P3/)
    expect(Object.keys(system.variables)).toHaveLength(0)
  })

  test('parses typography percentage/em lineHeight and letterSpacing relative to fontSize', () => {
    const { doc } = tokenFixture(false)
    const editor = new Editor(doc)
    editors.push(editor)

    const payload = {
      heading: {
        $type: 'typography',
        $value: {
          fontFamily: 'Inter',
          fontSize: '16px',
          fontWeight: 700,
          lineHeight: '150%',
          letterSpacing: '5%',
        },
      },
      subhead: {
        $type: 'typography',
        $value: {
          fontFamily: ['Inter', 'sans-serif'],
          fontSize: { value: 20, unit: 'px' },
          fontWeight: 'semi-bold',
          lineHeight: { value: 140, unit: '%' },
          letterSpacing: { value: -2, unit: '%' },
        },
      },
      emRelative: {
        $type: 'typography',
        $value: {
          fontFamily: 'Inter',
          fontSize: '24px',
          fontWeight: 'medium',
          lineHeight: '1.25em',
          letterSpacing: '0.05em',
        },
      },
      pixelExplicit: {
        $type: 'typography',
        $value: {
          fontFamily: 'Inter',
          fontSize: '16px',
          fontWeight: 'bold',
          lineHeight: '24px',
          letterSpacing: '0.5px',
        },
      },
    }

    editor.change('导入 DTCG 排版', draft => importVariableModeTokens(draft, 'c', JSON.stringify(payload)))
    const styles = new Map(Object.values(editor.state.doc.designSystem?.styles ?? {}).map(s => [s.name, s.value as Record<string, unknown>]))

    expect(styles.get('heading')).toMatchObject({
      fontSize: 16,
      weight: 700,
      lineHeight: 1.5,
      letterSpacing: 0.8,
    })
    expect(styles.get('heading')?.lineHeightPixels).toBeUndefined()

    expect(styles.get('subhead')).toMatchObject({
      fontSize: 20,
      weight: 600,
      lineHeight: 1.4,
      letterSpacing: -0.4,
    })
    expect(styles.get('subhead')?.lineHeightPixels).toBeUndefined()

    expect(styles.get('emRelative')).toMatchObject({
      fontSize: 24,
      weight: 500,
      lineHeight: 1.25,
      letterSpacing: 1.2,
    })
    expect(styles.get('emRelative')?.lineHeightPixels).toBeUndefined()

    expect(styles.get('pixelExplicit')).toMatchObject({
      fontSize: 16,
      weight: 700,
      lineHeightPixels: 24,
      lineHeight: 1.5,
      letterSpacing: 0.5,
    })
  })

  test('accepts standard W3C DTCG named fontWeight keywords and string durations, rejecting invalid inputs', () => {
    const { doc } = tokenFixture(false)
    const editor = new Editor(doc)
    editors.push(editor)

    const payload = {
      weights: {
        $type: 'fontWeight',
        thin: { $value: 'thin' },
        extralight: { $value: 'extra-light' },
        light: { $value: 'light' },
        regular: { $value: 'regular' },
        medium: { $value: 'medium' },
        semibold: { $value: 'semi-bold' },
        semiboldNoDash: { $value: 'semibold' },
        bold: { $value: 'bold' },
        extrabold: { $value: 'extra-bold' },
        black: { $value: 'black' },
        extraBlack: { $value: 'ultra-black' },
        aliasBold: { $value: '{weights.bold}' },
      },
      durations: {
        $type: 'duration',
        fastMs: { $value: '200ms' },
        fastSec: { $value: '0.2s' },
        slowSec: { $value: '1.15s' },
        objSec: { $value: { value: 0.5, unit: 's' } },
        aliasFast: { $value: '{durations.fastMs}' },
      },
    }

    editor.change('导入字重与时长', draft => importVariableModeTokens(draft, 'c', JSON.stringify(payload)))
    const vars = new Map(Object.values(editor.state.doc.designSystem?.variables ?? {}).map(v => [v.name, v.values.Default]))

    expect(vars.get('weights/thin')).toBe(100)
    expect(vars.get('weights/extralight')).toBe(200)
    expect(vars.get('weights/light')).toBe(300)
    expect(vars.get('weights/regular')).toBe(400)
    expect(vars.get('weights/medium')).toBe(500)
    expect(vars.get('weights/semibold')).toBe(600)
    expect(vars.get('weights/semiboldNoDash')).toBe(600)
    expect(vars.get('weights/bold')).toBe(700)
    expect(vars.get('weights/extrabold')).toBe(800)
    expect(vars.get('weights/black')).toBe(900)
    expect(vars.get('weights/extraBlack')).toBe(950)
    expect(vars.get('weights/aliasBold')).toEqual({ alias: expect.any(String) })

    expect(vars.get('durations/fastMs')).toBe(200)
    expect(vars.get('durations/fastSec')).toBe(200)
    expect(vars.get('durations/slowSec')).toBe(1150)
    expect(vars.get('durations/objSec')).toBe(500)
    expect(vars.get('durations/aliasFast')).toEqual({ alias: expect.any(String) })

    // Invalid weight and duration units must still fail closed
    const badDoc = tokenFixture(false).doc
    expect(() =>
      importVariableModeTokens(badDoc, 'c', JSON.stringify({ w: { $type: 'fontWeight', $value: 'super-heavy' } })),
    ).toThrow(/值无效/)
    expect(() =>
      importVariableModeTokens(badDoc, 'c', JSON.stringify({ d: { $type: 'duration', $value: '200px' } })),
    ).toThrow(/值无效/)
  })
})

describe('#6876 HTML & RTF rich-text clipboard paste (rich-text-paste.ts)', () => {
  test('HTML paste preserves Display P3, CSS Color 4, named colors, rgba alpha, intermediate weights, and safe links', () => {
    const html =
      '<p>' +
      '<span style="color: color(display-p3 1 0 0); font-weight: 500;">MediumP3</span> ' +
      '<span style="color: rgba(255, 0, 0, 0.25); font-weight: 600;">SemiAlpha</span> ' +
      '<span style="color: rgb(0 128 255 / 0.5); font-size: 12pt;">ModernRGB</span> ' +
      '<a href="https://figma.com" style="color: blue;">FigmaLink</a> ' +
      '<span style="font-weight: 300; color: rebeccapurple;">Light</span> ' +
      '<span style="font-weight: 800; color: #ff000080;">ExtraBold</span>' +
      '</p>'

    const parsed = parseRichTextHtml(html)
    expect(parsed).not.toBeNull()
    expect(parsed?.text).toBe('MediumP3 SemiAlpha ModernRGB FigmaLink Light ExtraBold')

    const runText = (run: { start: number; end: number }) => parsed?.text.slice(run.start, run.end)
    const byText = new Map((parsed?.runs ?? []).map(run => [runText(run), run]))

    expect(byText.get('MediumP3')).toMatchObject({ color: 'color(display-p3 1 0 0)', weight: 500 })
    expect(byText.get('SemiAlpha')).toMatchObject({ color: 'color(srgb 1 0 0 / 0.25)', weight: 600 })
    expect(byText.get('ModernRGB')).toMatchObject({ color: 'color(srgb 0 0.501961 1 / 0.5)', fontSize: 16 })
    expect(byText.get('FigmaLink')).toMatchObject({ color: '#0000ff', link: 'https://figma.com' })
    expect(byText.get('Light')).toMatchObject({ color: '#663399', weight: 300 })
    expect(byText.get('ExtraBold')).toMatchObject({ color: 'color(srgb 1 0 0 / 0.501961)', weight: 800 })

    // Unsafe URL schemes in <a href> fail closed (link dropped, text & safe styles kept)
    const unsafeHtml = '<a href="javascript:alert(1)" style="color: crimson;">Blocked</a> <a href="mailto:design@example.com">Mail</a>'
    const unsafeParsed = parseRichTextHtml(unsafeHtml)
    const unsafeByText = new Map((unsafeParsed?.runs ?? []).map(run => [unsafeParsed?.text.slice(run.start, run.end), run]))
    expect(unsafeByText.get('Blocked')?.link).toBeUndefined()
    expect(unsafeByText.get('Blocked')?.color).toBe('#dc143c')
    expect(unsafeByText.get('Mail')?.link).toBe('mailto:design@example.com')

    // richTextRunPatch forwards link and downgrades Display P3 only for unmanaged documents
    const p3Run = byText.get('MediumP3')
    const linkRun = byText.get('FigmaLink')
    expect(p3Run).toBeDefined()
    expect(linkRun).toBeDefined()
    if (p3Run && linkRun) {
      expect(richTextRunPatch(p3Run, true).color).toBe('color(display-p3 1 0 0)')
      expect(richTextRunPatch(p3Run, false).color).toMatch(/^#|^color\(srgb /)
      expect(richTextRunPatch(linkRun, true).link).toBe('https://figma.com')
    }
    if (parsed) {
      expect(richTextColorManagement(parsed)?.documentSpace).toBe('display-p3')
      // Transfer packet with Display P3 colorManagement validates cleanly in real Editor
      const doc: DesignDocument = blank('P3 Paste Test')
      doc.schemaVersion = 27
      doc.colorManagement = richTextColorManagement(parsed)
      const txt = node('text', 0, 0, 300, 40)
      txt.text = parsed.text
      txt.textRuns = parsed.runs.map(run => ({ start: run.start, end: run.end, ...richTextRunPatch(run, true) }))
      doc.nodes[txt.id] = txt
      doc.pages[0].children = [txt.id]
      const editor = new Editor(doc)
      editors.push(editor)
      expect(editor.state.doc.nodes[txt.id].textRuns?.find(r => r.link === 'https://figma.com')).toBeDefined()
    }
  })

  test('RTF paste maps colortbl accurately with or without leading semicolon and converts \\fsN half-points to px', () => {
    // Word/Windows style: NO leading semicolon -> index 0 is Red, index 1 is Green; \fs24 = 12pt = 16px
    const noLeadingSemi = '{\\rtf1\\ansi{\\colortbl\\red255\\green0\\blue0;\\red0\\green128\\blue0;}\\fs24\\cf0 Red\\cf1 Green}'
    const parsedA = parseRichTextRtf(noLeadingSemi)
    expect(parsedA).toEqual({
      text: 'RedGreen',
      runs: [
        { start: 0, end: 3, color: '#ff0000', fontSize: 16 },
        { start: 3, end: 8, color: '#008000', fontSize: 16 },
      ],
    })

    // macOS TextEdit/Cocoa style: WITH leading semicolon -> index 0 is auto (default), index 1 is Red, index 2 is Green
    const withLeadingSemi = '{\\rtf1\\ansi{\\colortbl;\\red255\\green0\\blue0;\\red0\\green128\\blue0;}\\fs36\\cf1 Red\\cf0 Auto\\cf2 Green}'
    const parsedB = parseRichTextRtf(withLeadingSemi)
    expect(parsedB).toEqual({
      text: 'RedAutoGreen',
      runs: [
        { start: 0, end: 3, color: '#ff0000', fontSize: 24 },
        { start: 3, end: 7, fontSize: 24 },
        { start: 7, end: 12, color: '#008000', fontSize: 24 },
      ],
    })

    // HTML 12pt and RTF \fs24 produce identical fontSize (16px)
    const html12pt = parseClipboardRichText({ html: '<span style="font-size: 12pt;">Same</span>' })
    const rtf12pt = parseClipboardRichText({ rtf: '{\\rtf1\\ansi\\fs24 Same}' })
    expect(html12pt?.runs[0]?.fontSize).toBe(16)
    expect(rtf12pt?.runs[0]?.fontSize).toBe(16)
  })
})

describe('#6875 Sketch EPS vector export fidelity (export-eps.ts)', () => {
  test('preserves >120 char ASCII text, skips hidden layers, resolves currentColor & href gradients, handles mixed tspan, Display P3, opacity, and embedded PNG/JPEG images', () => {
    const longText = 'A'.repeat(115) + '1234567890_TRUNCATED_TAIL_XYZ'
    // 2x1 RGBA PNG: pixel 0 opaque red (255,0,0,255), pixel 1 50% blue (0,0,255,128)
    const pngBytes = encodeRgbaPng(2, 1, new Uint8Array([255, 0, 0, 255, 0, 0, 255, 128]))
    const pngUri = bytesToDataUrl(pngBytes, 'image/png')
    const jpegUri = bytesToDataUrl(tinyJpegBytes(4, 3), 'image/jpeg')

    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="320" viewBox="0 0 400 320">',
      '  <defs>',
      '    <linearGradient id="baseG">',
      '      <stop offset="0%" stop-color="#ff0000" />',
      '      <stop offset="100%" stop-color="#0000ff" />',
      '    </linearGradient>',
      '    <linearGradient id="derivedG" href="#baseG" x1="0" y1="0" x2="1" y2="1" />',
      '  </defs>',
      // 1. Long ASCII text >120 chars
      `  <text x="10" y="24" font-size="12" fill="#000000">${longText}</text>`,
      // 2. Hidden elements that must NOT leak
      '  <rect x="11" y="41" width="33" height="22" display="none" fill="#123456" />',
      '  <rect x="12" y="42" width="34" height="23" style="display: none" fill="#234567" />',
      '  <rect x="13" y="43" width="35" height="24" visibility="hidden" fill="#345678" />',
      '  <g visibility="hidden">',
      '    <rect x="14" y="44" width="36" height="25" fill="#456789" />',
      '    <rect x="15" y="45" width="37" height="26" visibility="visible" fill="#00ff00" />',
      '  </g>',
      // 3. currentColor inheritance
      '  <g color="#2288ee">',
      '    <rect x="20" y="80" width="40" height="20" fill="currentColor" stroke="currentColor" stroke-width="2" />',
      '  </g>',
      // 4. Inherited href gradient
      '  <rect x="80" y="80" width="80" height="40" fill="url(#derivedG)" />',
      // 5. Mixed text + tspan with leading text & per-span independent color/font-size
      '  <text x="10" y="220" font-size="14" fill="#000000">LeadPrefix <tspan fill="#ff0000" font-size="28">RedSpan</tspan> TailEnd</text>',
      // 6. Display P3 wide-gamut color
      '  <rect x="180" y="80" width="40" height="40" fill="color(display-p3 1 0 0)" />',
      // 7. Fractional opacity (0.25) over white matte
      '  <rect x="240" y="80" width="40" height="40" fill="#ff0000" opacity="0.25" />',
      // 8. Embedded PNG and JPEG images
      `  <image x="20" y="250" width="40" height="20" href="${pngUri}" preserveAspectRatio="none" />`,
      `  <image x="80" y="250" width="40" height="30" href="${jpegUri}" preserveAspectRatio="none" />`,
      '</svg>',
    ].join('\n')

    const eps = new TextDecoder().decode(epsFromSvg(svg, 'EpsParityTest'))
    expect(eps).toContain('%!PS-Adobe-3.0 EPSF-3.0')
    expect(eps).toContain('%%LanguageLevel: 3')

    // 1. Long text NOT truncated at 120 chars
    expect(eps).toContain(`(${longText}) show`)
    expect(eps).toContain('1234567890_TRUNCATED_TAIL_XYZ')

    // 2. display:none & visibility:hidden rects excluded; visibility:visible descendant inside hidden <g> preserved
    expect(eps).not.toContain('11 41 moveto')
    expect(eps).not.toContain('12 42 moveto')
    expect(eps).not.toContain('13 43 moveto')
    expect(eps).not.toContain('14 44 moveto')
    expect(eps).toContain('15 45 moveto')

    // 3. currentColor resolved to #2288ee (0.1333 0.5333 0.9333)
    expect(eps).toContain('0.1333 0.5333 0.9333 setrgbcolor')
    expect(eps).toContain('20 80 moveto')

    // 4. href gradient resolved and emitted as PostScript Level 3 axial shading with both stops
    expect(eps).toContain('/ShadingType 2')
    expect(eps).toContain('/C0 [1 0 0]')
    expect(eps).toContain('/C1 [0 0 1]')
    expect(eps).toContain('shfill')

    // 5. Mixed text + tspan preserves LeadPrefix, RedSpan (with red color & 28pt font), and TailEnd
    expect(eps).toContain('[14 0 0 -14 0 0] makefont setfont')
    expect(eps).toContain('10 220 moveto (LeadPrefix ) show')
    expect(eps).toContain('1 0 0 setrgbcolor')
    expect(eps).toContain('[28 0 0 -28 0 0] makefont setfont')
    expect(eps).toContain('(RedSpan) show')
    expect(eps).toContain('( TailEnd) show')

    // 6. Display P3 emitted via CIEBasedABC color space, NOT raw DeviceRGB setrgbcolor
    expect(eps).toContain('/FutureoxDisplayP3 [ /CIEBasedABC')
    expect(eps).toContain('FutureoxDisplayP3 setcolorspace\n1 0 0 setcolor')
    // Ensure the P3 rect at (180, 80) did not emit DeviceRGB 1 0 0 setrgbcolor
    const p3RectIdx = eps.indexOf('180 80 moveto')
    expect(p3RectIdx).toBeGreaterThan(-1)
    const p3Block = eps.slice(Math.max(0, p3RectIdx - 120), p3RectIdx)
    expect(p3Block).toContain('FutureoxDisplayP3 setcolorspace')
    expect(p3Block).not.toContain('setrgbcolor')

    // 7. Fractional opacity=0.25 on #ff0000 flattened over white -> (1, 0.75, 0.75) instead of opaque (1, 0, 0)
    const alphaRectIdx = eps.indexOf('240 80 moveto')
    expect(alphaRectIdx).toBeGreaterThan(-1)
    const alphaBlock = eps.slice(Math.max(0, alphaRectIdx - 80), alphaRectIdx)
    expect(alphaBlock).toContain('1 0.75 0.75 setrgbcolor')

    // 8. Embedded PNG and JPEG encoded into real PostScript image operators
    expect(eps).toContain('/ImageType 1 /Width 2 /Height 1 /BitsPerComponent 8')
    expect(eps).toContain('/DataSource currentfile /ASCIIHexDecode filter >> image')
    // Pixel 0 = ff0000 (red), Pixel 1 = ~7f7fff (50% blue over white: R=127, G=127, B=255)
    expect(eps).toContain('ff00007f7fff>')
    expect(eps).toContain('/ImageType 1 /Width 4 /Height 3 /BitsPerComponent 8')
    expect(eps).toContain('/ASCIIHexDecode filter /DCTDecode filter >> image')
  })

  test('fails closed on unsupported external <image> href instead of silently dropping it', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">' +
      '<image x="0" y="0" width="100" height="100" href="https://example.com/photo.png" />' +
      '</svg>'
    expect(() => epsFromSvg(svg, 'ExternalImage')).toThrow(/EPS 仅支持内嵌 PNG 或 JPEG/)
  })

  test('handles cyclic gradient href chains safely and multi-stop radial gradients cleanly', () => {
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120">',
      '  <defs>',
      '    <linearGradient id="cycleA" href="#cycleB" />',
      '    <linearGradient id="cycleB" href="#cycleA" />',
      '    <radialGradient id="radBase">',
      '      <stop offset="0%" stop-color="#ff0000" />',
      '      <stop offset="50%" stop-color="#00ff00" />',
      '      <stop offset="100%" stop-color="#0000ff" />',
      '    </radialGradient>',
      '    <radialGradient id="radChild" xlink:href="#radBase" xmlns:xlink="http://www.w3.org/1999/xlink" cx="50%" cy="50%" r="50%" />',
      '  </defs>',
      '  <rect x="0" y="0" width="20" height="20" fill="url(#cycleA)" />',
      '  <circle cx="60" cy="60" r="40" fill="url(#radChild)" />',
      '</svg>',
    ].join('\n')

    const eps = new TextDecoder().decode(epsFromSvg(svg, 'RadialAndCycle'))
    expect(eps).toContain('/ShadingType 3')
    expect(eps).toContain('/FunctionType 3')
    expect(eps).toContain('/Bounds [ 0.5 ]')
    expect(eps).toContain('/C0 [1 0 0] /C1 [0 1 0]')
    expect(eps).toContain('/C0 [0 1 0] /C1 [0 0 1]')
    // Cyclic gradient without stops resolves to none (no infinite loop, no shape leaked)
    expect(eps).not.toContain('0 0 moveto\n20 0 lineto')
  })
})
