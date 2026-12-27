// #131 G7: an actual lost render device must not carry one document's pixels into another.
import { writeFile } from 'node:fs/promises'
import { matrixBuildIdentity, withMatrixPage } from './render-matrix-browser.mjs'

const result = await withMatrixPage(
  async (page, browser) => {
    const measurements = await page.evaluate(async () => {
      const { KernelClient, gpuColdStartPrograms } = await import('/src/kernel/client.ts')
      const { Editor } = await import('/src/engine.ts')
      const { initializePicking } = await import('/src/kernel/picking.ts')
      const { blank, node, paint } = await import('/src/model.ts')
      await initializePicking()
      const width = 64,
        height = 40,
        w = 12,
        h = 16
      const makeDocument = (title, x, y, color) => {
        const doc = blank(title)
        const mark = node('rectangle', x, y, w, h)
        mark.fills = [paint(color)]
        doc.nodes[mark.id] = mark
        doc.pages[0].children.push(mark.id)
        return { doc, mark }
      }
      function verifyPixels(bytes, x, y, rgb, stage) {
        if (bytes.length !== width * height * 4) throw Error(stage + ': RGBA dimensions differ')
        for (let row = 0; row < height; row++)
          for (let col = 0; col < width; col++) {
            const index = (row * width + col) * 4
            const inside = col >= x && row >= y && col < x + w && row < y + h
            const expected = inside ? rgb : [0, 0, 0, 0]
            for (let ch = 0; ch < 4; ch++)
              if (bytes[index + ch] !== expected[ch])
                throw Error(
                  stage +
                    ': pixel differs at ' +
                    [col, row, ch] +
                    ', got ' +
                    bytes[index + ch] +
                    ', expected ' +
                    expected[ch],
                )
          }
      }
      const before = makeDocument('Before loss', 4, 6, '#ff0000')
      const next = makeDocument('After loss', 37, 11, '#00ff00')
      const adapter = await navigator.gpu?.requestAdapter()
      const backends = []
      for (const backend of ['webgpu', 'webgl2']) {
        const client = new KernelClient()
        const editor = new Editor(next.doc)
        try {
          const view = (doc) => ({
            pageId: doc.pages[0].id,
            width,
            height,
            view: { x: 0, y: 0, zoom: 1 },
            transparent: true,
            grid: false,
          })
          async function frame(doc, x, y, color, stage) {
            const image = await client.render(doc, view(doc), false, backend, true)
            try {
              if (image.backend !== backend) throw Error(stage + ': unexpected backend ' + image.backend)
              verifyPixels(image.bytes, x, y, color, stage)
            } finally {
              image.bitmap?.close()
            }
          }
          const red = [255, 0, 0, 255],
            green = [0, 255, 0, 255],
            blue = [0, 0, 255, 255]
          await frame(before.doc, 4, 6, red, 'first document')
          const tiles = Array.from({ length: 4 }, (_, i) => ({
            key: 'cancel-' + i,
            x: i * 16,
            y: 0,
            width: 16,
            height: 16,
            zoom: 1,
          }))
          const tileView = { ...view(before.doc), tileViewport: tiles }
          const cancelled = async (operation) => {
            try {
              await operation()
            } catch (error) {
              if (String(error).includes('PREVIEW_CANCELLED')) return
              throw error
            }
            throw Error('Obsolete tile request completed')
          }
          const alreadyStopped = new AbortController()
          alreadyStopped.abort()
          let earlyDeliveries = 0
          await cancelled(() =>
            client.render(
              before.doc,
              { ...tileView, renderIntent: 'preview' },
              false,
              backend,
              false,
              false,
              undefined,
              (tile) => {
                tile.bitmap?.close()
                earlyDeliveries++
              },
              alreadyStopped.signal,
            ),
          )
          let laterDeliveries = 0
          await cancelled(() =>
            client.render(
              before.doc,
              tileView,
              false,
              backend,
              true,
              false,
              { disableExactTileCache: true },
              (tile) => {
                tile.bitmap?.close()
                laterDeliveries++
                client.cancelTileFill()
              },
            ),
          )
          if (earlyDeliveries || laterDeliveries !== 1)
            throw Error('Unexpected tile count on cancellation: ' + [earlyDeliveries, laterDeliveries])
          await client.loseDeviceForTesting()
          const lost = await client.gpuMemorySnapshot()
          if (!lost.deviceLost) throw Error(backend + ': lost state was not reported')
          await frame(editor.state.doc, 37, 11, green, 'second document after device loss')
          const recovered = await client.gpuMemorySnapshot()
          if (recovered.deviceLost || recovered.backend !== backend)
            throw Error(backend + ': replacement device was not active')
          editor.change('Recolor after device recovery', (draft) => {
            draft.nodes[next.mark.id].fills = [paint('#0000ff')]
          })
          await frame(editor.state.doc, 37, 11, blue, 'edit')
          editor.undo()
          await frame(editor.state.doc, 37, 11, green, 'undo')
          editor.redo()
          await frame(editor.state.doc, 37, 11, blue, 'redo')
          const png = await client.render(editor.state.doc, view(editor.state.doc), true, 'cpu')
          if (png.backend !== 'cpu') throw Error('PNG export did not use the CPU')
          const bitmap = await createImageBitmap(new Blob([png.bytes], { type: 'image/png' }))
          try {
            if (bitmap.width !== width || bitmap.height !== height) throw Error('Export size changed')
            const ctx = new OffscreenCanvas(width, height).getContext('2d')
            ctx.drawImage(bitmap, 0, 0)
            verifyPixels(ctx.getImageData(0, 0, width, height).data, 37, 11, blue, 'reopened exported PNG')
          } finally {
            bitmap.close()
          }
          backends.push({
            backend,
            lost: lost.deviceLost,
            recovered: !recovered.deviceLost,
            frames: 5,
            earlyDeliveries,
            laterDeliveries,
            exportedPixels: width * height,
            pngBytes: png.bytes.length,
          })
        } finally {
          editor.dispose()
          client.dispose()
        }
      }
      return {
        backends, gpuColdStartPrograms,
        adapter: adapter && {
          vendor: adapter.info.vendor,
          architecture: adapter.info.architecture,
          description: adapter.info.description,
          fallback: adapter.info.isFallbackAdapter,
        },
      }
    })
    if (process.platform === 'win32' && !measurements.gpuColdStartPrograms)
      throw Error('Windows device recovery requires the desktop cold-start policy')
    return { ...matrixBuildIdentity(), browser, ...measurements }
  },
  { headless: false, channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL, windowsPrograms: true },
)
if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(result, null, 2) + '\n', { flag: 'wx' })
console.log(JSON.stringify(result))
