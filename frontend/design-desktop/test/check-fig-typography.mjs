// Direct imports in the Sketch workspace, followed by the desktop File
// menu and its real FIG export worker. All written files are disposable.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { withGhentWindow } from './ghent-window.mjs'

const original = fileURLToPath(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url))
const native = fileURLToPath(new URL('../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig', import.meta.url))
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
await withGhentWindow(async ({ client, page, app, expect, scratch, canvas }) => {
  const { unzipSync, inflateSync, deflateSync, zipSync } = client('fflate')
  const { decodeBinarySchema, compileSchema } = client('kiwi-schema')
  function schema(bytes) {
    const canvas = bytes[0] === 80 ? unzipSync(bytes)['canvas.fig'] : bytes
    const end = 16 + new DataView(canvas.buffer, canvas.byteOffset, canvas.byteLength).getUint32(12, true)
    const part = canvas.slice(16, end)
    return { codec: compileSchema(decodeBinarySchema(inflateSync(part))), header: canvas.slice(0, end),
      message: canvas.slice(end + 4) }
  }
  async function check(file, name) {
    await page.locator('input[type=file][accept*=".fd"]').setInputFiles(file)
    await expect(page.getByRole('treeitem', { name, exact: true })).toBeVisible({ timeout: 120000 })
    await expect(page.locator('.document-transition')).toHaveCount(0, { timeout: 120000 })
    const notice = page.getByRole('button', { name: /关闭导入提示|Dismiss import/ })
    if (await notice.isVisible()) await notice.click()
    await expect(canvas.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 120000 })
    const out = path.join(scratch.root, name + '-result.fig')
    await app.evaluate(({ BrowserWindow }, file) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents
      globalThis.figResult = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('No FIG download')), 60000)
        contents.session.once('will-download', (event, item, owner) => {
          if (owner !== contents || !item.getFilename().endsWith('.fig')) {
            clearTimeout(timer); event.preventDefault(); reject(Error('Unexpected download'))
            return
          }
          item.setSavePath(file)
          item.once('done', (_, state) => {
            clearTimeout(timer)
            if (state === 'completed') resolve()
            else reject(Error('FIG download ' + state))
          })
        })
      })
      void globalThis.figResult.catch(() => {})
    }, out)
    await page.locator('.editor-header button.brand').click()
    await page.getByRole('button', { name: /导出 Figma（原生 .fig）|Export Figma \(native .fig\)/ }).click()
    await app.evaluate(async () => { await globalThis.figResult; delete globalThis.figResult })
    const result = await readFile(out)
    const { codec, message } = schema(result)
    const layers = codec.decodeMessage(inflateSync(message)).nodeChanges.filter(n => n.type === 'TEXT')
    console.log('FIG download', name, result.length, digest(result), layers.length, 'text layers')
    return layers
  }
  const input = await readFile(original)
  const files = unzipSync(input)
  const sheet = JSON.parse(Buffer.from(files[Object.keys(files).find(k => k.startsWith('pages/') && k.endsWith('.json'))]))
  const strings = list => list.flatMap(n => n._class === 'text' ? [n.attributedString.string] : strings(n.layers ?? []))
  const expected = strings(sheet.layers).sort()
  assert.equal(expected.length, 106)
  const layers = await check(original, '117')
  assert.deepEqual(layers.map(n => n.textData.characters).sort(), expected)
  assert.equal(digest(await readFile(original)), digest(input))

  // Encode an independent control with the schema from a native document.
  const { header, codec } = schema(await readFile(native))
  const guid = localID => ({ sessionID: 1, localID })
  const typed = { textWrapStyle: 'BALANCE', textTruncation: 'ENDING', listSpacing: 6.5,
    fontVariations: [{ axisTag: 0x77647468, axisName: 'wdth', value: 90 }] }
  const message = deflateSync(codec.encodeMessage({ blobs: [], nodeChanges: [
    { guid: guid(1), type: 'DOCUMENT', name: 'Example', documentColorProfile: 'SRGB' },
    { guid: guid(2), type: 'CANVAS', name: 'Page', parentIndex: { guid: guid(1), position: 'a' } },
    { guid: guid(3), type: 'TEXT', name: 'Caption', parentIndex: { guid: guid(2), position: 'a' },
      size: { x: 160, y: 56 }, textData: { characters: 'Balance across lines' }, fontSize: 21, ...typed },
  ] }))
  const length = Buffer.alloc(4); length.writeUInt32LE(message.length)
  const sample = path.join(scratch.root, 'Source.fig')
  await writeFile(sample, zipSync({ 'canvas.fig': Buffer.concat([header, length, message]) }))
  const [text] = await check(sample, 'Caption')
  assert.equal(text.maxLines, undefined)
  for (const [key, value] of Object.entries(typed)) assert.deepEqual(text[key], value)
  console.log('PASS 117 original strings and native typography via the Sketch file menu')
})
