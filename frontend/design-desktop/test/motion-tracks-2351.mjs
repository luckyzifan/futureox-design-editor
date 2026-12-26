// Run with the current desktop build and FFmpeg on PATH.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { forma_decode_json, forma_encode_json, initSync } from '../../design-client/src/generated/design-kernel/design_kernel.js'
import { certifiedPixels, importLocal, openBuild, samplePixels, withReviewWindow } from './desktop-review/window.mjs'

const run = promisify(execFile)
const root = fileURLToPath(new URL('../../../', import.meta.url))
const build = await openBuild(root)
const files = await mkdtemp(path.join(tmpdir(), 'futureox-motion-2351-'))
const uuid = serial => 'a2351000-0000-4000-a000-' + String(serial).padStart(12, '0')
const shape = (serial, kind, name, x, y, width, height) => ({
  id: uuid(serial), kind, name, width, height, transform: [1, 0, 0, 1, x, y], children: [],
  visible: true, locked: false, opacity: 1, blend: 'normal', fills: [], strokes: [], effects: [],
  radii: [0, 0, 0, 0], smoothing: 0, clip: false, mask: false, points: 5, innerRadius: .45,
  fontSize: 22, text: '',
})
const paint = (serial, color) => ({ id: uuid(serial), kind: 'solid', color, opacity: 1,
  visible: true, angle: 0, stops: [], fit: 'cover', blend: 'normal' })
const stroke = (serial, color) => ({ id: uuid(serial), paint: paint(serial + 100, color),
  width: 4, visible: true, align: 'center', cap: 'butt', join: 'round', dash: '' })
const line = shape(1, 'line', 'Open path', 40, 50, 280, .01)
line.strokes = [stroke(10, '#d3374b')]
const closed = shape(2, 'vector', 'Closed path', 60, 90, 120, 85)
closed.fills = [paint(11, '#1d5077')]
closed.strokes = [stroke(12, '#faba23')]
closed.vectorGeometry = { fillRule: 'nonzero', fill: [
  { move: [0, 0] }, { line: [120, 0] }, { line: [120, 85] }, { line: [0, 85] }, 'close',
] }
const text = shape(3, 'text', 'Text motion source', 42, 196, 280, 95)
text.fills = [paint(13, '#2e2371')]
text.text = 'A é Word\nSecond line\n最后一行'
text.textStyle = { fontId: 'default', fallbacks: [], weight: 400, lineHeight: 1.35, letterSpacing: 0, wrap: true, align: 'start', direction: 'auto' }
const reuse = { ...shape(4, 'text', 'Reuse text style', 42, 310, 280, 68),
  text: 'Reused style', textStyle: { ...text.textStyle }, fills: [paint(14, '#303030')] }
const fixtureDoc = {
  schemaVersion: 39, rasterProfile: 'analytic', id: uuid(0), name: 'Motion review',
  pages: [{ id: uuid(90), name: 'Motion', background: '#ffffff', children: [line.id, closed.id, text.id, reuse.id] }],
  nodes: Object.fromEntries([line, closed, text, reuse].map(node => [node.id, node])),
}

const editorState = canvas => canvas.evaluate(element => {
  let owner = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
  while (owner && !owner.memoizedProps?.editor) owner = owner.return
  return owner.memoizedProps.editor.authoredDocument
})
const firstClip = async canvas => (await editorState(canvas)).animations[0]
const action = (container, name) => container.getByRole('button', { name })

async function choose(page, trigger, value) {
  await trigger.click()
  await page.locator(`[role="option"][data-value="${value}"]`).click()
}

async function saveTo(app, destination) {
  await app.evaluate(({ dialog }, filePath) => {
    const original = dialog.showSaveDialog
    dialog.showSaveDialog = async () => {
      dialog.showSaveDialog = original
      return { canceled: false, filePath }
    }
  }, destination)
}

async function exportVideo({ app, expect }, modal, format) {
  const destination = path.join(files, `motion-with-audio.${format}`)
  await saveTo(app, destination)
  await action(modal, format === 'mp4' ? /Export MP4|导出 MP4/i : /Export WebM|导出 WebM/i).click({ timeout: 25000 })
  await expect.poll(() => stat(destination).then(file => file.size, () => 0), { timeout: 90000 }).toBeGreaterThan(0)
  const probe = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'json', destination])
  const streams = JSON.parse(probe.stdout).streams
  assert.equal(streams.filter(stream => stream.codec_type === 'video').length, 1)
  assert.equal(streams.find(stream => stream.codec_type === 'audio')?.codec_name, format === 'mp4' ? 'aac' : 'opus')
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', destination, '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'],
    { encoding: 'buffer', maxBuffer: 1_048_576 })
  let square = 0
  for (let i = 0; i < stdout.length; i += 4) square += stdout.readFloatLE(i) ** 2
  const rms = Math.sqrt(square / (stdout.length / 4))
  assert.ok(rms > .005 && rms < .09, `Expected a mixed tone at reduced gain, received RMS ${rms}`)
  return rms
}

try {
  initSync({ module: await readFile(path.join(root, 'frontend/design-client/public/kernel/design_kernel_bg.wasm')) })
  const fixture = path.join(files, 'Motion review.fd')
  await writeFile(fixture, new Uint8Array(forma_encode_json(JSON.stringify(fixtureDoc))))
  const sources = await Promise.all([['wav', 'pcm_s16le', 'wav'], ['mp3', 'libmp3lame', 'mp3'],
    ['mpa', 'mp2', 'mp2'], ['aac', 'aac', 'adts']].map(async ([extension, codec, muxer], index) => {
    const destination = path.join(files, `tone-${extension}.${extension}`)
    await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=${440 + index * 80}:sample_rate=48000`,
      '-t', '0.85', '-c:a', codec, '-f', muxer, destination])
    return destination
  }))
  const evidence = await withReviewWindow(build, { timeoutMs: 225_000, closeUnsavedDraft: true }, async window => {
    const { page, app, expect } = window
    const { canvas } = await importLocal(window, fixture, 'Motion review.fd')
    await certifiedPixels(canvas, page)
    const pick = async node => {
      const row = page.getByTestId('layer-' + node.id)
      await row.click()
      await expect(row).toHaveAttribute('aria-selected', 'true')
    }
    await pick(line)
    await page.getByRole('radio', { name: /^(Motion|动效)$/ }).click()
    const timeline = page.locator('.animation-panel')
    await action(timeline, /Create.*selection|从选区创建动画/i).click()
    const pathTools = page.getByTestId('motion-path-trim')
    await action(pathTools, /^(Draw on|绘制路径)$/).click()
    let clip = await firstClip(canvas)
    assert.deepEqual(clip.motion.pathTrims[0].end.map(key => [key.timeMs, key.value]), [[0, 0], [1000, 1]])
    await pick(closed)
    await expect(action(pathTools, /^(Draw on|绘制路径)$/)).toHaveCount(0)
    const recordTime = timeline.locator('.animation-record input[type=number]')
    await recordTime.fill('500')
    await pathTools.locator('[name="motion-trim-start"]').fill('25')
    await action(pathTools, /^(Record start|记录起点)$/).click()
    await pathTools.locator('[name="motion-trim-end"]').fill('65')
    await action(pathTools, /^(Record end|记录终点)$/).click()
    clip = await firstClip(canvas)
    const trim = clip.motion.pathTrims.find(track => track.nodeId === closed.id)
    assert.deepEqual(trim.start.map(key => [key.timeMs, key.value]), [[0, 0], [500, .25]])
    assert.deepEqual(trim.end.map(key => [key.timeMs, key.value]), [[0, 1], [500, .65]])

    await pick(text)
    const textTools = page.getByTestId('motion-text-animation')
    for (const [unit, property] of [['character', 'opacity'], ['word', 'x'], ['line', 'y'], ['paragraph', 'x']]) {
      await choose(page, textTools.locator('[name="motion-text-unit"]'), unit)
      await choose(page, textTools.locator('[name="motion-text-property"]'), property)
      await page.getByTestId('motion-text-add-effect').click()
    }
    await textTools.getByRole('textbox', { name: /^(Text animation style name|文字动画样式名称)$/ }).fill('Composite entrance')
    await action(textTools, /^(Save style|保存样式)$/).click()
    const textStyle = Object.entries((await editorState(canvas)).designSystem.motionTextStyles)[0]
    assert.deepEqual(textStyle[1].effects.map(effect => effect.unit), ['character', 'word', 'line', 'paragraph'])
    await pick(reuse)
    await choose(page, textTools.locator('[name="motion-text-styles"]'), textStyle[0])
    assert.equal((await firstClip(canvas)).motion.textAnimations.find(track => track.nodeId === reuse.id).effects.length, 4)

    const audioTools = page.getByTestId('motion-audio')
    const audioInput = audioTools.locator('input[type=file]')
    for (let i = 0; i < sources.length; i++) {
      await audioInput.setInputFiles(sources[i])
      await expect.poll(async () => (await firstClip(canvas)).motion.audio?.length ?? 0, { timeout: 20000 }).toBe(i + 1)
    }
    const beforeSplit = await firstClip(canvas)
    const wav = beforeSplit.motion.audio[0]
    for (const track of beforeSplit.motion.audio.slice(1)) {
      await audioTools.locator(`[data-motion-audio-track="${track.id}"]`).click()
      await page.getByTestId('motion-audio-mute').click()
    }
    await audioTools.locator(`[data-motion-audio-track="${wav.id}"]`).click()
    await audioTools.locator('[name="motion-audio-volume"]').fill('45')
    await recordTime.fill('400')
    await audioTools.locator(`[data-motion-audio-track="${wav.id}"]`).click()
    await page.keyboard.press('Alt+k')
    await expect.poll(async () => (await firstClip(canvas)).motion.audio.length).toBe(5)
    clip = await firstClip(canvas)
    const parts = clip.motion.audio.filter(track => track.assetId === wav.assetId)
    assert.deepEqual(parts.map(track => [track.startMs, track.offsetMs, track.volume]), [[0, 0, .45], [400, 400, .45]])
    assert.equal(Object.keys(clip.motion.audioAssets).length, 4)
    await audioTools.locator(`[data-motion-audio-track="${parts[1].id}"]`).click({ button: 'right' })
    await page.getByRole('menuitem', { name: /^(Mute audio|静音)$/i }).click()
    assert.equal((await firstClip(canvas)).motion.audio.find(track => track.id === parts[1].id).muted, true)
    await page.getByTestId('motion-audio-mute').click()
    assert.equal((await firstClip(canvas)).motion.audio.find(track => track.id === parts[1].id).muted, false)

    const sourceGeometry = (await editorState(canvas)).nodes
    assert.deepEqual(sourceGeometry[closed.id].vectorGeometry.fill, closed.vectorGeometry.fill)
    assert.equal(sourceGeometry[text.id].text, text.text)
    const initialCanvas = await certifiedPixels(canvas, page)
    const previewButton = action(timeline, /^(Preview animation|预览动画)$/i)
    await previewButton.click()
    const modal = page.locator('.animation-modal')
    const slider = modal.locator('.animation-transport input[type=range]')
    async function sample(timeMs) {
      await slider.fill(String(timeMs))
      const bitmap = modal.locator('canvas.kernel-surface[data-frame-visible="true"]')
      await expect(bitmap).toHaveAttribute('data-animation-time', String(timeMs), { timeout: 25000 })
      await expect(bitmap).toHaveAttribute('data-renderer', 'webgpu')
      return (await samplePixels(modal, '.kernel-surface')).hash
    }
    const start = await sample(0), middle = await sample(500), end = await sample(1000)
    assert.equal(new Set([start, middle, end]).size, 3)
    assert.equal(await sample(500), middle)
    await sample(0)
    await choose(page, modal.locator('.animation-transport [role=combobox]').first(), '0.25')
    await action(modal, /^(Play|播放)$/i).click()
    await expect(action(modal, /^(Pause|暂停)$/i)).toBeVisible()
    await expect(action(modal, /^(Play|播放)$/i)).toBeVisible({ timeout: 15000 })
    await expect(modal.getByRole('alert')).toHaveCount(0)
    const mp4Rms = await exportVideo(window, modal, 'mp4')
    const webmRms = await exportVideo(window, modal, 'webm')
    await action(modal, /^(Close preview|关闭预览)$/i).click()
    await expect.poll(async () => {
      try { return await certifiedPixels(canvas, page) }
      catch (error) {
        if (/No displayed document content|NATIVE_FRAME_NOT_READY/.test(String(error))) return null
        throw error
      }
    }, { timeout: 25000 }).toEqual(initialCanvas)
    const finish = await editorState(canvas)
    const saved = path.join(files, 'saved-motion-review.fd')
    await saveTo(app, saved)
    await canvas.focus()
    // Figma mode reserves Ctrl+Shift+S for component slots. Use the File menu.
    await app.evaluate(({ Menu }) => {
      const walk = menu => {
        for (const item of menu?.items ?? []) {
          if (['Export design copy (.fd)…', '导出设计副本 (.fd)…'].includes(item.label)) return item
          const sub = item.submenu ? walk(item.submenu) : null
          if (sub) return sub
        }
        return null
      }
      const item = walk(Menu.getApplicationMenu())
      if (!item) throw new Error('Save Copy menu item missing')
      item.click()
    })
    await expect.poll(() => stat(saved).then(file => file.size, () => 0), { timeout: 20000 }).toBeGreaterThan(0)
    const roundTrip = JSON.parse(forma_decode_json(await readFile(saved)))
    assert.equal(roundTrip.schemaVersion, finish.schemaVersion)
    assert.deepEqual(roundTrip.animations[0].motion, finish.animations[0].motion)
    assert.deepEqual(roundTrip.designSystem.motionTextStyles, finish.designSystem.motionTextStyles)
    return { pathPreset: true, independentClosedPathBounds: true, authoredGeometryExact: true, deterministicPreview: true,
      textUnits: 4, compositeReuse: true, importedAudioFormats: sources.length, splitAtPlayhead: true,
      muteAndVolume: true, contextMute: true, staticGpuPixelsExact: true, nativeRoundtrip: true, mp4Rms, webmRms }
  })
  if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(evidence, null, 2))
  console.log(JSON.stringify(evidence))
} finally {
  await rm(files, { recursive: true, force: true })
}
