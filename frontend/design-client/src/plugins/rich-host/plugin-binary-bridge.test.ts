import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { openPlugin, parsePluginManifest, type PluginBundle } from './index'

const editors: Editor[] = []
function makeEditor() {
  const ed = new Editor(blank('Plugin binary bridge'))
  editors.push(ed)
  return ed
}
function makeBundle(name: string, main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name,
      id: `local.test.${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
    }),
    main,
    ui: null,
  }
}

describe('plugin host binary bridge', () => {
  afterEach(() => {
    for (const ed of editors.splice(0)) ed.dispose()
  })

  it('encodes, decodes, posts and creates images from multi-megabyte guest bytes without local loops', async () => {
    const current = makeEditor()
    const received: unknown[] = []
    // 1x1 PNG prefix; the guest pads it to a valid 2 MiB PNG with a tEXt chunk.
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
    const run = await openPlugin(current, makeBundle('Binary Bridge', `
      (async function () {
        if (figma.base64Encode(new Uint8Array(0)) !== '') throw new Error('empty encode')
        if (figma.base64Decode('').length !== 0) throw new Error('empty decode')
        let badBase64 = ''
        try { figma.base64Decode('A===') } catch (error) { badBase64 = error.message }
        if (badBase64 !== 'invalid_value: base64Decode expects base64 text') throw new Error('bad base64 error: ' + badBase64)
        let badImage = ''
        try { figma.createImage(new Uint8Array([1, 2, 3])) } catch (error) { badImage = error.message }
        if (!badImage.startsWith('unsupported_api:') || !badImage.includes('PNG, JPEG, or WebP')) throw new Error('bad image error: ' + badImage)
        const size = 4 * 1024 * 1024
        const data = new Uint8Array(size)
        for (let i = 0; i < size; i++) data[i] = (i * 17 + (i >>> 6)) & 255
        const encoded = figma.base64Encode(data)
        if (encoded.length !== Math.ceil(size / 3) * 4) throw new Error('encoded length ' + encoded.length)
        const decoded = figma.base64Decode(encoded)
        if (decoded.length !== data.length) throw new Error('decoded length ' + decoded.length)
        for (let i = 0; i < data.length; i += 4096) if (decoded[i] !== data[i]) throw new Error('roundtrip mismatch ' + i)
        if (figma.base64Decode('AA=A')[1] !== 0) throw new Error('legacy padding parity')
        figma.ui.postMessage({ payload: data.subarray(0, 1024 * 1024) })

        const base = figma.base64Decode('${Buffer.from(basePng).toString('base64')}')
        const target = 2 * 1024 * 1024
        const png = new Uint8Array(target)
        const body = base.length - 12
        png.set(base.subarray(0, body), 0)
        const offset = body
        const payloadLen = target - base.length - 12
        const view = new DataView(png.buffer)
        view.setUint32(offset, payloadLen, false)
        png[offset + 4] = 0x74; png[offset + 5] = 0x45; png[offset + 6] = 0x58; png[offset + 7] = 0x74
        png.fill(0x41, offset + 8, offset + 8 + payloadLen)
        png.set(base.subarray(base.length - 12), offset + 12 + payloadLen)
        const image = figma.createImage(png)
        if (!image || typeof image.hash !== 'string' || image.hash.length !== 40) throw new Error('bad image hash')
        const sizeInfo = await image.getSizeAsync()
        if (sizeInfo.width !== 1 || sizeInfo.height !== 1) throw new Error('bad image size')
        figma.closePlugin(image.hash)
      })()
    `), { onPostMessage: message => received.push(message) })

    expect(run.closeMessage).toMatch(/^[0-9a-f]{40}$/)
    expect(received).toHaveLength(1)
    const message = received[0] as { payload: Uint8Array }
    expect(message.payload).toBeInstanceOf(Uint8Array)
    expect(message.payload.length).toBe(1024 * 1024)
    expect(message.payload[0]).toBe(0)
    expect(message.payload[1]).toBe(17)
    expect(message.payload[4096]).toBe((4096 * 17 + 64) & 255)
    run.close()
  }, 30_000)
})
