// Direct imports in the Sketch workspace, followed by the desktop File
// menu and its real FIG export worker. All written files are disposable.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { export_sketch_json } from '../../design-client/src/generated/design-kernel/design_kernel.js'
import { layerId } from './ghent-ui-fixture.mjs'
import { withGhentWindow } from './ghent-window.mjs'

const original = fileURLToPath(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url))
const native = fileURLToPath(new URL('../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig', import.meta.url))
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const tool = process.env.SKETCHTOOL
const sketchToggles = process.argv.includes('--sketch-toggles')
const rangeAxes = process.argv.includes('--range-axes')
const weightAxes = process.argv.includes('--weight-axes')
if (weightAxes) assert.ok(tool, 'Supply SKETCHTOOL for native weight descriptors')
if (rangeAxes) assert.ok(tool, 'Supply SKETCHTOOL for the native Sketch range reader')
if (sketchToggles) assert.ok(tool, 'Supply SKETCHTOOL for the native Sketch selector round trip')
if (tool) assert.match(execFileSync(tool, ['--version'], {encoding: 'utf8'}), /2026\.4\.1 \(238420\)/)
await withGhentWindow(async ({ client, page, app, expect, scratch, canvas, inspector, press }) => {
  const { unzipSync, inflateSync, deflateSync, zipSync } = client('fflate')
  const { decodeBinarySchema, compileSchema } = client('kiwi-schema')
  function schema(bytes) {
    const canvas = bytes[0] === 80 ? unzipSync(bytes)['canvas.fig'] : bytes
    const end = 16 + new DataView(canvas.buffer, canvas.byteOffset, canvas.byteLength).getUint32(12, true)
    const part = canvas.slice(16, end)
    const definition = decodeBinarySchema(inflateSync(part))
    return { codec: compileSchema(definition), definition, header: canvas.slice(0, end),
      message: canvas.slice(end + 4) }
  }
  async function open(file, name, warning) {
    await page.locator('input[type=file][accept*=".fd"]').setInputFiles(file)
    await expect(page.getByRole('treeitem', { name, exact: true })).toBeVisible({ timeout: 120000 })
    await expect(page.locator('.document-transition')).toHaveCount(0, { timeout: 120000 })
    if (warning) await expect(page.locator('.import-notice')).toContainText(warning)
    const notice = page.getByRole('button', { name: /关闭导入提示|Dismiss import/ })
    if (await notice.isVisible()) await notice.click()
    await expect(canvas.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 120000 })
    await expect(page.locator('.save-status-label')).toHaveText('已自动保存到工作副本', { timeout: 120000 })
  }
  async function download(name, ext = '.fig') {
    const out = path.join(scratch.root, name + '-result' + ext)
    await app.evaluate(({ BrowserWindow }, { file, ext }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents
      globalThis.figResult = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('No FIG download')), 60000)
        contents.session.once('will-download', (event, item, owner) => {
          if (owner !== contents || !item.getFilename().endsWith(ext)) {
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
    }, { file: out, ext })
    await page.locator('.editor-header button.brand').click()
    const label = ext === '.sketch' ? /导出 Sketch（兼容格式）/ : /导出 Figma（原生 .fig）|Export Figma \(native .fig\)/
    await page.getByRole('button', { name: label }).click()
    await app.evaluate(async () => { await globalThis.figResult; delete globalThis.figResult })
    if (name === 'Weights' && process.env.FIG_WEIGHT_EVIDENCE_DIR)
      await writeFile(path.join(process.env.FIG_WEIGHT_EVIDENCE_DIR, 'Weights' + ext), await readFile(out), {flag:'wx'})
    if (ext === '.sketch') {
      const nativeFile = path.join(scratch.root, name + '-native.sketch')
      await writeFile(nativeFile, await readFile(out))
      return reopenSketch(nativeFile)
    }
    const result = await readFile(out)
    const { codec, message, definition } = schema(result)
    const layers = codec.decodeMessage(inflateSync(message)).nodeChanges.filter(n => n.type === 'TEXT')
    console.log('FIG download', name, result.length, digest(result), layers.length, 'text layers')
    const files = unzipSync(result, {filter(entry) {
      if (entry.name === 'canvas.fig' || entry.name === 'thumbnail.png') assert.equal(entry.compression, 0)
      return !entry.name.startsWith('images/')
    }})
    const canvasHash = digest(files['canvas.fig'])
    const source = JSON.parse(Buffer.from(files['meta.json'])).thumbnail_source
    const preview = await app.evaluate(({nativeImage}, bytes) => {
      const image = nativeImage.createFromBuffer(Buffer.from(bytes))
      const bitmap = image.toBitmap()
      const colors = new Set()
      for (let i = 0; i < bitmap.length; i += 4) colors.add(bitmap.readUint32LE(i))
      return {...image.getSize(), colors: colors.size}
    }, Array.from(files['thumbnail.png']))
    assert.ok(preview.colors > 1 && preview.width <= 128 && preview.height <= 128)
    console.log('Canvas SHA-256 and thumbnail', name, canvasHash, source, preview)
    return { layers, definition, out, canvasHash, source, preview }
  }
  async function converted(archive) {
    const file = archive.out + '.sketch'
    const converter = path.join(path.dirname(tool), 'fig2sketch')
    // The official converter can attempt external font downloads. Deny
    // network access to it and its children, including for repository data.
    execFileSync('/usr/bin/sandbox-exec', ['-p','(version 1)(allow default)(deny network*)',
      converter, archive.out, file], {timeout: 180000})
    return reopenSketch(file)
  }
  async function reopenSketch(file) {
    execFileSync(tool, ['migrate', file], {timeout: 90000})
    const files = unzipSync(await readFile(file))
    const doc = JSON.parse(Buffer.from(files['document.json']))
    const pages = doc.pages.map(p => JSON.parse(Buffer.from(files[p._ref+'.json'])))
    const visit = n => [n, ...(n.layers || []).flatMap(visit)]
    const layers = pages.flatMap(p => p.layers.flatMap(visit))
    const images = Object.keys(files).filter(k => k.startsWith('images/') && !k.endsWith('/')).length
    console.log('Native Sketch reopened', path.basename(file), pages.length, layers.length, images)
    return { layers, images, file }
  }
  const input = await readFile(original)
  const files = unzipSync(input)
  const sheet = JSON.parse(Buffer.from(files[Object.keys(files).find(k => k.startsWith('pages/') && k.endsWith('.json'))]))
  const strings = list => list.flatMap(n => n._class === 'text' ? [n.attributedString.string] : strings(n.layers ?? []))
  const expected = strings(sheet.layers).sort()
  assert.equal(expected.length, 106)
  await open(original, '117')
  const real = await download('117')
  assert.deepEqual(real.layers.map(n => n.textData.characters).sort(), expected)
  assert.equal(real.source, 'first-page')
  if (process.env.FIG_117_CANVAS_SHA256) assert.equal(real.canvasHash, process.env.FIG_117_CANVAS_SHA256)
  assert.equal(digest(await readFile(original)), digest(input))

  // Encode an independent control with the schema from a native document.
  const { header, codec, definition } = schema(await readFile(native))
  const guid = localID => ({ sessionID: 1, localID })
  const typed = { textWrapStyle: 'BALANCE', textTruncation: 'ENDING', listSpacing: 6.5,
    toggledOnOTFeatures: ['PCAP', 'KERN', 'SS20', 'CV99'], toggledOffOTFeatures: ['LIGA', 'SS01'],
    fontVariations: [{ axisTag: 0x77647468, axisName: 'wdth', value: 90 }] }
  const message = deflateSync(codec.encodeMessage({ blobs: [], nodeChanges: [
    { guid: guid(1), type: 'DOCUMENT', name: 'Example', documentColorProfile: 'DISPLAY_P3' },
    { guid: guid(2), type: 'CANVAS', name: 'Page', parentIndex: { guid: guid(1), position: 'a' } },
    { guid: guid(3), type: 'TEXT', name: 'Caption', parentIndex: { guid: guid(2), position: 'a' },
      size: { x: 160, y: 56 }, textData: { characters: 'Balance across lines' }, fontSize: 21, ...typed },
  ] }))
  const length = Buffer.alloc(4); length.writeUInt32LE(message.length)
  const sample = path.join(scratch.root, 'Source.fig')
  await writeFile(sample, zipSync({ 'canvas.fig': Buffer.concat([header, length, message]) }))
  const features = inspector.getByLabel('OpenType 特性', { exact: true })
  const expectFeatures = async (name, value) => {
    await page.getByRole('treeitem', {name, exact: true}).click()
    await expect(features).toHaveValue(value)
  }
  await open(sample, 'Caption')
  await expectFeatures('Caption', 'pcap,kern,ss20,cv99,-liga,-ss01')
  const caption = await download('Caption')
  assert.equal(caption.source, 'application-icon')
  const [text] = caption.layers
  assert.equal(text.maxLines, undefined)
  for (const [key, value] of Object.entries(typed)) assert.deepEqual(text[key], value, key)
  const enumDef = s => s.definitions.find(t => t.name === 'OpenTypeFeature')
  const toggles = s => s.definitions.find(t => t.name === 'NodeChange').fields.filter(f => /OTFeatures$/.test(f.name))
  assert.deepEqual(enumDef(caption.definition), enumDef(definition))
  assert.deepEqual(toggles(caption.definition), toggles(definition))

  // Apply new switches in the actual inspector of an imported Sketch text
  // layer. Use a separate, synthetic document and leave 117 untouched.
  const id = layerId(31)
  const phrase = path.join(scratch.root, 'Phrase.sketch')
  await writeFile(phrase, export_sketch_json(JSON.stringify({ id: layerId(30), name: 'Example', schemaVersion: 38,
    pages: [{id: layerId(32), name: 'Page', children: [id], background: '#ffffff'}],
    nodes: {[id]: {id, name: 'Phrase', kind: 'text', text: 'office', width: 144, height: 36, fontSize: 20,
      fills: [{kind: 'solid', color: '#000000'}]}},
  })))
  if (tool) execFileSync(tool, ['migrate', phrase], {timeout: 60000})
  const before = digest(await readFile(phrase))
  await open(phrase, 'Phrase')
  await expectFeatures('Phrase', '')
  await features.fill('ss01,-liga,-ss02')
  await features.press('Enter')
  await press('Meta+z')
  await expect(features).toHaveValue('')
  await press('Meta+Shift+z')
  await expect(features).toHaveValue('ss01,-liga,-ss02')
  const edited = await download('Phrase')
  assert.equal(edited.source, 'first-page')
  assert.deepEqual(edited.layers[0].toggledOnOTFeatures, ['SS01'])
  assert.deepEqual(edited.layers[0].toggledOffOTFeatures, ['LIGA','SS02'])
  assert.equal(digest(await readFile(phrase)), before)
  await open(caption.out, 'Caption')
  await expectFeatures('Caption', 'pcap,kern,ss20,cv99,-liga,-ss01')
  await open(edited.out, 'Phrase')
  await expectFeatures('Phrase', 'ss01,-liga,-ss02')
  console.log('PASS 117 strings, native OpenType schema, Sketch edit, undo, redo and FIG reimport')
  if (weightAxes) {
    const axis = (tag,value) => ({axisTag:Buffer.from(tag).readUInt32BE(),axisName:tag,value})
    const defaults = [axis('wght',510.25),axis('wdth',97.25)]
    const custom = [axis('GRAD',.25),axis('wght',675.5)]
    const explicit = [axis('wght',700)]
    const face = {family:'Kefa III',style:'Regular',postscript:'KefaIII-Regular'}
    const bold = {...face,style:'Bold'}
    const characters = 'W🙂Xe\u0301ZNN'
    const characterStyleIDs = [0,1,1,1,2,2,3,4,5]
    const block = deflateSync(codec.encodeMessage({blobs:[],nodeChanges:[
      {guid:guid(1),type:'DOCUMENT',name:'Weight settings',documentColorProfile:'SRGB'},
      {guid:guid(2),type:'CANVAS',name:'Page',parentIndex:{guid:guid(1),position:'a'}},
      {guid:guid(3),type:'TEXT',name:'Weights',parentIndex:{guid:guid(2),position:'a'},
        size:{x:384,y:76},fontSize:36,fontName:face,fontVariations:defaults,
        fillPaints:[{type:'SOLID',color:{r:0,g:0,b:0,a:1}}],
        textData:{characters,characterStyleIDs,styleOverrideTable:[
          {styleID:1,fontName:bold,fontVariations:custom}, {styleID:2,fontVariations:[]},
          {styleID:3,fontSize:30}, {styleID:4,fontName:bold}, {styleID:5,fontVariations:explicit},
        ]}},
    ]}))
    const size = Buffer.alloc(4)
    size.writeUInt32LE(block.length)
    const source = path.join(scratch.root,'WeightSource.fig')
    const fixture = zipSync({
      'canvas.fig':Buffer.concat([header,size,block]),
      'thumbnail.png':await readFile(new URL('../assets/branding/futureox-desgin-32.png',import.meta.url)),
    },{level:0})
    await writeFile(source,fixture)
    const evidence = process.env.FIG_WEIGHT_EVIDENCE_DIR
    if(evidence)await writeFile(path.join(evidence,'WeightSource.fig'),fixture,{flag:'wx'})
    await open(source,'Weights')
    await page.getByRole('treeitem',{name:'Weights',exact:true}).click()
    const field=inspector.getByLabel('字重',{exact:true})
    console.log('Layer weight in inspector',await field.inputValue())
    await expect(field).toHaveValue('510.25')
    await field.fill('559.5')
    await field.press('Enter')
    await expect(field).toHaveValue('559.5')
    await press('Meta+z')
    await expect(field).toHaveValue('510.25')
    const check = result => {
      const [row]=result.layers
      assert.deepEqual(row.fontVariations,defaults)
      assert.equal(row.textData.characters,characters)
      assert.deepEqual(row.textData.characterStyleIDs,characterStyleIDs)
      const table=row.textData.styleOverrideTable
      assert.deepEqual(table.map(r=>r.fontVariations),[custom,[],undefined,undefined,explicit])
      assert.equal(table[3].fontName.style,'Bold')
    }
    const result = await download('Weights')
    check(result)
    const opened = await download('Weights','.sketch')
    if(evidence)await writeFile(path.join(evidence,'Reopened.sketch'),await readFile(opened.file),{flag:'wx'})
    const words=opened.layers[0].attributedString
    assert.equal(words.string,characters)
    const spans=words.attributes.map(r=>{
      const f=r.attributes.MSAttributedStringFontAttribute.attributes
      const axes = {...f.variation}
      const weight=axes[0x77676874] ?? 400
      delete axes[0x77676874]
      return [r.location,r.length,f.name,weight,axes]
    })
    console.log('Native Sketch weight ranges',spans)
    const wide = {[0x77647468]:97.25}
    assert.deepEqual(spans,[
      [0,1,face.postscript,510.25,wide], [1,3,face.postscript,675.5,{[0x47524144]:.25}],
      [4,2,face.postscript,400,{}], [6,1,face.postscript,510.25,wide],
      [7,1,face.postscript,700,wide], [8,1,face.postscript,700,{}],
    ])
    await open(caption.out,'Caption')
    await open(result.out,'Weights')
    check(await download('ReadWeights'))
    await open(caption.out,'Caption')
    await open(path.join(scratch.root,'Weights-result.sketch'),'Weights')
    check(await download('SketchWeights'))
    await open(caption.out,'Caption')
    await open(opened.file,'Weights')
    check(await download('NativeSketchWeights'))
    assert.deepEqual(await readFile(source),Buffer.from(fixture))
    console.log('PASS FIG explicit wght, named Bold, mixed axes, clear, inheritance and both Sketch round trips')
  }
  if (rangeAxes) {
    const axis = (tag, value) => ({axisTag:Buffer.from(tag).readUInt32BE(),axisName:tag,value})
    const defaults = [axis('wdth',97.25)]
    const override = [axis('GRAD',.25),axis('slnt',-7.125)]
    const characters = 'A🙂e\u0301Z'
    const characterStyleIDs = [0,1,1,2,2,3]
    const block = deflateSync(codec.encodeMessage({blobs:[],nodeChanges:[
      {guid:guid(1), type:'DOCUMENT',name:'Example',documentColorProfile:'SRGB'},
      {guid:guid(2), type:'CANVAS', name:'Page',parentIndex:{guid:guid(1),position:'a'}},
      {guid:guid(3), type:'TEXT', name:'Axes',parentIndex:{guid:guid(2),position:'a'},
        size:{x:160,y:56},fontSize:16,fontVariations:defaults,
        fillPaints:[{type:'SOLID',color:{r:0,g:0,b:0,a:1}}],
        textData:{characters,characterStyleIDs,styleOverrideTable:[
          {styleID:1,fontVariations:override},{styleID:2,fontVariations:[]},{styleID:3,fontSize:20},
        ]}},
    ]}))
    const size = Buffer.alloc(4)
    size.writeUInt32LE(block.length)
    const input = path.join(scratch.root,'Ranges.fig')
    const fixture = zipSync({'canvas.fig':Buffer.concat([header,size,block])})
    await writeFile(input,fixture)
    await open(input,'Axes')
    await page.getByRole('treeitem',{name:'Axes',exact:true}).click()
    const field = inspector.getByLabel('变体轴数值 1',{exact:true})
    await expect(field).toHaveValue('97.25')
    await field.fill('75')
    await field.press('Enter')
    await press('Meta+z')
    await expect(field).toHaveValue('97.25')
    const out = await download('Ranges')
    const [text] = out.layers
    assert.deepEqual(text.fontVariations,defaults)
    assert.equal(text.textData.characters,characters)
    assert.deepEqual(text.textData.characterStyleIDs,characterStyleIDs)
    const table = text.textData.styleOverrideTable
    assert.deepEqual(table.map(r=>r.fontVariations),[override,[],undefined])
    await open(caption.out,'Caption')
    await open(out.out,'Axes')
    const restored = (await download('Ranges','.sketch')).layers[0].attributedString
    assert.equal(restored.string,characters)
    const spans = restored.attributes.map(r => {
      const axes = {...r.attributes.MSAttributedStringFontAttribute.attributes.variation}
      delete axes[0x77676874] // wght is a separate font-weight control.
      return [r.location,r.length,axes]
    })
    const coords = list => Object.fromEntries(list.map(a=>[a.axisTag,a.value]))
    assert.deepEqual(spans,[[0,1,coords(defaults)],[1,2,coords(override)],[3,2,{}],[5,1,coords(defaults)]])
    assert.deepEqual(await readFile(input),Buffer.from(fixture))
    console.log('PASS FIG range axes, default inheritance, reset, UTF-16, edit/undo and native Sketch descriptors')
  }
  if (tool) {
    const restored = await converted(real)
    assert.equal(restored.layers.length, 752)
    assert.equal(restored.images, 2)
    assert.deepEqual(restored.layers.filter(n => n._class === 'text').map(n => n.attributedString.string).sort(), expected)
    const result = await converted(edited)
    const words = result.layers.find(n => n._class === 'text').attributedString
    assert.equal(words.string, 'office')
    const settings = words.attributes[0].attributes.MSAttributedStringFontAttribute.attributes.featureSettings
    assert.deepEqual(settings.map(s => [s.CTFeatureTypeIdentifier, s.CTFeatureSelectorIdentifier]), [[35,2],[1,3],[35,5]])
    assert.equal(digest(await readFile(original)), digest(input))
    console.log('PASS unmodified downloads converted locally and reopened in Sketch 2026.4.1')
    if (sketchToggles) {
      // The official converter's text has no Futureox textModel receipt.
      const before = digest(await readFile(result.file))
      await open(caption.out, 'Caption')
      await open(result.file, 'Phrase')
      await expectFeatures('Phrase', 'ss01,-liga,-ss02')
      await features.fill('-ss01,liga,ss02')
      await features.press('Enter')
      await press('Meta+z')
      await expect(features).toHaveValue('ss01,-liga,-ss02')
      await press('Meta+Shift+z')
      await expect(features).toHaveValue('-ss01,liga,ss02')
      const updated = (await download('Updated','.sketch')).layers[0]
      const selectors = attrs => attrs.MSAttributedStringFontAttribute.attributes.featureSettings
      for (const attrs of [updated.attributedString.attributes[0].attributes,updated.style.textStyle.encodedAttributes]) {
        assert.deepEqual(selectors(attrs).map(s => [s.CTFeatureTypeIdentifier,s.CTFeatureSelectorIdentifier]),
          [[35,3],[1,2],[35,4]])
      }

      const mixed = path.join(scratch.root,'Mixed.sketch')
      const parts = unzipSync(await readFile(result.file))
      const key = Object.keys(parts).find(k=>k.startsWith('pages/') && k.endsWith('.json'))
      const sheet = JSON.parse(Buffer.from(parts[key]))
      const label = sheet.layers[0]
      label.name = 'Mixed'
      const [first] = label.attributedString.attributes
      first.length = 3
      const last = {...structuredClone(first),location:3}
      selectors(last.attributes)[1].CTFeatureSelectorIdentifier = 2
      label.attributedString.attributes.push(last)
      parts[key] = Buffer.from(JSON.stringify(sheet))
      await writeFile(mixed,zipSync(parts))
      await open(mixed, 'Mixed', '部分 OpenType 特性无法应用')
      await expectFeatures('Mixed','')
      const preserved = (await download('Mixed','.sketch')).layers[0].attributedString.attributes
      const ranges = list => list.map(item => [item.location,item.length,selectors(item.attributes)])
      assert.deepEqual(ranges(preserved),ranges([first,last]))
      assert.equal(digest(await readFile(result.file)),before)
      console.log('PASS Sketch native OpenType edit, history, updated selectors and unchanged mixed ranges')
    }
  }
})
