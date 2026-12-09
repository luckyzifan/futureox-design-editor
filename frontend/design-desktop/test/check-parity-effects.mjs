// Check the exported bytes in the actual sandboxed host. The reference is a
// Sketch layer PNG; Sketch's own SVG writer drops progressive opacity.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import * as builds from '../scripts/build-inputs.mjs'

const desktop = electronAppDirectory(import.meta.url)
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { zipSync, strToU8 } = client('fflate')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const id = n => '55000000-0000-4000-8000-' + String(n).padStart(12, '0')
const box = (x, y, width, height) => ({ _class: 'rect', x, y, width, height })
const color = (red, green, blue, alpha = 1) => ({ _class: 'color', red, green, blue, alpha })
const rectangle = (n, frame, ink) => ({
  _class: 'rectangle', do_objectID: id(n), name: 'Shape' + n, frame,
  points: ['{0, 0}', '{1, 0}', '{1, 1}', '{0, 1}'].map(point => ({ _class: 'curvePoint', point, curveMode: 1, cornerRadius: 0 })),
  style: { _class:'style', fills: [{_class:'fill', isEnabled: true, fillType: 0, color: ink}] },
})
const fade = radial => ({
  _class: 'graphicsContextSettings', opacity: 1, blendMode: 0, isProgressive: true,
  gradient: { _class: 'gradient', gradientType: radial ? 1 : 0, from: radial ? '{0.5, 0.5}' : '{0, 0.5}',
    to: '{1, 0.5}', elipseLength: radial ? 0.7 : 0,
    stops: [[0, 1], [0.25, 0.9], [1, 0.1]].map(([position, a]) => ({
      _class:'gradientStop', position, color: color(1,1,1,a),
    })),
  },
})
const ramps = process.argv.includes('--ramps')
const blends = process.argv.includes('--blends')
const opaque = process.argv.includes('--opaque')
const parentRotation = process.argv.includes('--parent-rotation')
const rotated = opaque || parentRotation || process.argv.includes('--rotated')
assert.ok(!rotated || (!ramps && !blends), '--rotated uses the original Nested fixture')
assert.ok(!ramps || !blends, 'Choose one fixture')
const extraSets = ['--contrast', '--channels'].filter(option => process.argv.includes(option))
assert.ok(!extraSets.length || (blends && extraSets.length === 1), 'Use --blends with just one extra set')
const blendExamples = process.argv.includes('--contrast')
  ? { Darken: 1, Lighten: 4, HardLight: 9, Difference: 10 }
  : process.argv.includes('--channels')
    ? { Exclusion: 11, Hue: 12, Saturation: 13, Luminosity: 15 }
    : { Multiply: 2, Screen: 5, Overlay: 7, Color: 14 }
const names = blends ? Object.keys(blendExamples) : ramps ? ['Linear','Radial','ColorMask','ConstantMask'] : ['Shape', 'Alpha', 'Nested', 'Hidden']
const p3 = process.argv.includes('--p3')
const colorSpace = p3 ? 'display-p3' : 'srgb'

function fixture(inherited = parentRotation) {
  const layers = names.map((name, i) => {
    const n = i * 10 + 10
    const outline = rectangle(n+1, box(8,8,48,48), color(1,0,0, i === 1 ? 0.65 : 1))
    outline.hasClippingMask = true
    outline.clippingMaskMode = i === 1 ? 1 : 0
    outline.isVisible = i !== 3
    outline.style.contextSettings = fade(i === 1)
    if (i !== 1) outline.style.contextSettings.opacity = 0.6
    const overlay = rectangle(n+2, box(0,12,64,24), color(0,0,1,i === 1 ? 1 : 0.5))
    const end = rectangle(n+3, box(0,40,64,2), color(0,1,0))
    end.shouldBreakMaskChain = true
    const contents = [outline,overlay,end]
    if (i === 2 && !ramps && !blends) {
      const mask = rectangle(n+4,box(0,0,64,48),color(0,0,0,0.75))
      mask.hasClippingMask = true
      mask.clippingMaskMode = 1
      mask.style.contextSettings = fade(true)
      contents[1] = { _class:'group', name:'Inner', do_objectID:id(n+5),
        frame:box(0,0,64,64), groupBehavior:1, clippingBehavior:1,
        style:{_class:'style'}, layers:[mask,overlay] }
      for (const corner of outline.points) corner.cornerRadius = 6
      outline.rotation = 21
      if (opaque) {
        contents[1] = overlay
        overlay.style.fills[0].color.alpha = 1
      }
      if (inherited) {
        // Keep the page-space appearance while moving rotation off the mask.
        const place = (key, name, rotation, layers) => ({
          _class:'group', name, do_objectID:id(key), frame:box(0,0,64,64), rotation,
          groupBehavior:1, clippingBehavior:1, style:{_class:'style'}, layers,
        })
        outline.rotation = 0
        const counter = place(n+7,'Sibling placement',-21,[contents[1]])
        contents.splice(0,2,place(n+6,'Mask placement',21,[outline,counter]))
      }
    }
    if (blends) {
      const background = rectangle(n+4,box(0,0,64,64),color(0.24,0.73,0.37,0.8))
      contents.unshift(background)
      outline.isVisible = true
      outline.hasClippingMask = i !== 0
      outline.clippingMaskMode = i === 2 ? 1 : 0
      outline.style.fills[0].color = color(0.78,0.34,0.61,0.73)
      overlay.style.fills[0].color = color(0.24,0.07,0.98,0.49)
      outline.style.contextSettings = {...fade(false), opacity:0.6, blendMode:i === 3 ? 0 : blendExamples[name]}
      if (i === 3) overlay.style.contextSettings = {_class:'graphicsContextSettings', opacity:1, blendMode:blendExamples[name]}
    }
    if (ramps) {
      const gradient = {...fade(i === 1).gradient, colorInterpolation:0,
        stops:[color(1,0,0,0),color(0,1,0,1),color(0,0,1,0.5)].map((color, i)=>({
          _class:'gradientStop',position:i/2,color,
        })),
      }
      if (i === 3) for (const stop of gradient.stops)
        Object.assign(stop.color, { red:0,green:0,blue:0 })
      outline.isVisible = true
      outline.style.fills = [{_class:'fill',isEnabled:true,fillType:1,gradient}]
      if (i < 2) {
        outline.hasClippingMask = false
        delete outline.style.contextSettings
        contents.splice(1,1)
      } else outline.clippingMaskMode = i === 3 ? 1 : 0
    }
    return { _class:'group', name, do_objectID:id(n), frame:box(i*80,0,64,64), layers:contents,
      groupBehavior:1, clippingBehavior:1, style:{_class:'style'},
      exportOptions:{_class:'exportOptions', shouldTrim:false, exportFormats:[{
        _class:'exportFormat', fileFormat:'svg', name:'', scale:1,
        absoluteSize:0, visibleScaleType:0, namingScheme:0,
      }]},
    }
  })
  const page = 'pages/' + id(2)
  const entries = {
    'meta.json': { version:197, compatibilityVersion:99, appVersion:'2026.4.1' },
    'user.json': {},
    'document.json': { _class:'document', do_objectID:id(1), colorSpace:p3 ? 2 : 1, pages:[
      {_class:'MSJSONFileReference', _ref_class:'MSImmutablePage', _ref:page},
    ]},
    [page+'.json']: { _class:'page', name:'Studio', do_objectID:id(2), layers },
  }
  return zipSync(Object.fromEntries(Object.entries(entries).map(([key,value])=>[key,strToU8(JSON.stringify(value))])),
    { mtime:new Date(2026,0,1) })
}

async function reference(file, dir) {
  const tool = process.env.SKETCHTOOL
  assert.ok(tool, 'Set SKETCHTOOL to the signed Sketch 2026.4.1 executable')
  const run = (...args) => execFileSync(tool,args,{ timeout:60000, encoding:'utf8' })
  const version = run('--version').trim()
  assert.match(version,/2026\.4\.1 \(238420\)/)
  await mkdir(dir)
  run('export','layers',file,'--items=' + names.map((_,i)=>id(i*10+10)).join(','),'--formats=png,pdf,svg','--output='+dir)
  if (rotated) run('export','layers',file,'--items='+id(30),'--formats=png','--scales=2,4','--output='+dir)
  const layers = []
  for (const name of names) {
    const png = await readFile(path.join(dir,name+'.png'))
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [64,64])
    const svg = await readFile(path.join(dir,name+'.svg'),'utf8')
    const pdf = await readFile(path.join(dir,name+'.pdf'),'latin1')
    layers.push({name, png:digest(png), svgOpacityStops:svg.includes('stop-opacity'), pdfHasImage:pdf.includes('/Subtype /Image')})
  }
  return {version,layers}
}

let app
async function checkHost(file, scratch) {
  const manifest = await readFile(path.join(desktop,'dist/build-manifest.json'))
  if (builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
  else assert.deepEqual(JSON.parse(manifest).sources, await builds.buildInputs(path.resolve(desktop,'../..')))
  const { _electron, expect: assertions } = client('@playwright/test')
  const expect = assertions.configure({ timeout: 30000 })
  app = await _electron.launch({
    executablePath:createRequire(path.join(desktop,'package.json'))('electron'),
    cwd:desktop, args:[desktop,'--desktop-isolated-profile'], env:scratch.environment(),
    chromiumSandbox:true, timeout:60000,
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setContentSize(1280,840)
    window.webContents.setBackgroundThrottling(false)
    window.showInactive()
  })
  await expect(page.locator('.app-shell')).toHaveAttribute('data-editor-ready','true',{timeout:60000})
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(file)
  const row = n => page.getByTestId('layer-' + id(n))
  await expect(row(10)).toBeVisible({ timeout:60000 })
  await expect(page.locator('.document-transition')).toHaveCount(0,{ timeout:60000 })
  const notice = page.getByRole('button',{ name:'关闭导入提示', exact:true })
  if (await notice.isVisible()) await notice.click()
  await page.locator('.ui-mode-switch').getByRole('button',{ name:'Sketch', exact:true }).click()
  const panel = page.getByRole('region',{ name:'图层导出设置' })
  const format = panel.getByLabel('导出格式 1',{ exact:true })

  async function download(name) {
    const destination = path.join(scratch.root, name)
    await panel.getByRole('button',{ name:'预览并导出此图层', exact:true }).click()
    await expect(panel.getByRole('status')).toHaveText('已生成 1 个文件')
    await app.evaluate(({ BrowserWindow }, args) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents
      globalThis.parityDownload = new Promise((resolve,reject) => {
        const timer = setTimeout(()=>reject(Error('Export download timed out')),20000)
        contents.session.once('will-download',(event,item,owner) => {
          if (owner !== contents || item.getFilename() !== args.name || !item.getURL().startsWith('blob:design-app:')) {
            clearTimeout(timer)
            event.preventDefault()
            reject(Error('Unexpected download'))
            return
          }
          item.setSavePath(args.destination)
          item.once('done',(_,state) => {
            clearTimeout(timer)
            if (state === 'completed') resolve()
            else reject(Error('Download ' + state))
          })
        })
      })
      void globalThis.parityDownload.catch(()=>{})
    },{ name,destination })
    await panel.getByRole('link',{ name,exact:true }).click()
    await app.evaluate(async ()=>{ await globalThis.parityDownload; delete globalThis.parityDownload })
    return destination
  }

  // Image.decode applies the embedded profile. Quartz may deliver Display P3
  // PNG bytes on a P3 display. Compare in the actual document space.
  async function pixels(file,size=64) {
    return page.evaluate(async ({bytes,type,colorSpace,size}) => {
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type}))
      try {
        const im = new Image()
        im.src = url
        await im.decode()
        if (im.width !== size || im.height !== size) throw Error('Unexpected viewport')
        const ctx = new OffscreenCanvas(size,size).getContext('2d',{colorSpace})
        if (ctx.getContextAttributes().colorSpace !== colorSpace) throw Error('Color space unavailable')
        ctx.drawImage(im,0,0)
        return Array.from(ctx.getImageData(0,0,size,size,{colorSpace}).data)
      } finally { URL.revokeObjectURL(url) }
    },{bytes:Array.from(await readFile(file)),colorSpace,size,type:file.endsWith('.svg')?'image/svg+xml':'image/png'})
  }

  const reader=path.join(scratch.root,'pdf-compare')
  execFileSync('/usr/bin/swiftc', [fileURLToPath(new URL('./ghent-pdf-compare.swift',import.meta.url)),
    '-o',reader],{timeout:90000})
  const outputs = []
  for (const [i,name] of names.entries()) {
    if (rotated && name !== 'Nested') continue
    await row(i*10+10).click()
    const control = await pixels(path.join(scratch.root,'native',name+'.png'))
    if (parentRotation) {
      // Independent positive control for each scale, including transparent
      // pixels. The directly rotated archive remains the existing fixture.
      const file = path.join(scratch.root,'direct.sketch')
      const dir = path.join(scratch.root,'direct')
      await writeFile(file,fixture(false))
      await reference(file,dir)
      for (const scale of [1,2,4]) {
        const filename = name + (scale === 1 ? '' : `@${scale}x`) + '.png'
        const inherited = await pixels(path.join(scratch.root,'native',filename),scale*64)
        const direct = await pixels(path.join(dir,filename),scale*64)
        assert.equal(digest(Buffer.from(inherited)),digest(Buffer.from(direct)))
      }
    }
    await expect(format).toHaveValue('svg')
    const comparisons = []
    if (p3) {
      // Do not bypass the user's encoding choice or rely on sRGB display
      // conversion. Saturated P3 green detects erroneous cinema P3 tags.
      const encoding = panel.getByLabel('图层导出输出编码',{ exact:true })
      await encoding.selectOption('srgb')
      await expect(format.locator('option[value=pdf-vector]')).toBeDisabled()
      await expect(panel.getByText('导出 SVG 请选择 Display P3。')).toBeVisible()
      await encoding.selectOption('display-p3')
      await format.selectOption('png')
      comparisons.push(['png', await download(name+'.png')])
      assert.deepEqual(control.slice(40*64*4,40*64*4+4), [0,255,0,255])
    } else {
      const svg = await download(name+'.svg')
      const source = await readFile(svg,'utf8')
      assert.ok(!source.includes('<image'))
      if (!ramps || i >= 2) assert.ok(source.includes('<mask'))
      assert.equal(source.includes('stop-opacity'),name !== 'Hidden')
      comparisons.push(['svg',svg])
      if (rotated) {
        await format.selectOption('png')
        comparisons.push(['png', await download(name+'.png')])
      }
    }
    await expect(format.locator('option[value=pdf-vector]')).toBeEnabled()
    await format.selectOption('pdf-vector')
    await expect(format).toHaveValue('pdf-vector')
    const pdf = await download(name+'.pdf')
    const pdfBytes = await readFile(pdf,'latin1')
    assert.match(pdfBytes,/\/MediaBox \[0 0 64 64\]/)
    assert.ok(!pdfBytes.includes('/Subtype /Image'))
    if (name !== 'Hidden') assert.ok(pdfBytes.includes('/SMask') && pdfBytes.includes('/ShadingType'))
    if (blends) assert.ok(pdfBytes.includes('/BM /' + name + ' /SMask'))
    comparisons.push(['pdf',pdf])
    for (const [kind,actual] of comparisons) {
      // Read premultiplied PDF channels in the document's named CGColorSpace
      // instead of introducing the machine's current display ICC transform.
      const observed = kind === 'pdf' ? Array.from(execFileSync(reader,[actual,colorSpace],{timeout:30000})) : await pixels(actual)
      assert.equal(observed.length,64*64*4)
      let max = 0, interior = 0, sum = 0, flat = 0, overTen = 0
      const angle = 21*Math.PI/180, c21 = Math.cos(angle), s21 = Math.sin(angle)
      for (let y=0; y<64; y++) for (let x=0; x<64; x++) {
        const start = 4*(64*y+x)
        const premul = (p,i) => i === 3 ? p[start+3] : Math.round(p[start+i]*p[start+3]/255)
        let worst = 0
        for (let c=0; c<4; c++) {
          const diff = Math.abs((kind==='pdf'?observed[start+c]:premul(observed,c))-premul(control,c))
          sum += diff
          max = Math.max(max,diff)
          worst = Math.max(worst,diff)
          // Rotated rounded edges have renderer-specific coverage. Measure
          // them over the full image and check interior/chain-break pixels.
          if (name !== 'Nested' || (x>=18 && x<=45 && y>=18 && y<=45) || y===40 || y===41)
            interior = Math.max(interior,diff)
        }
        if (name === 'Nested') {
          if (worst > 10) overTen++
          const u = (x-31.5)*c21 - (y-31.5)*s21
          const v = (x-31.5)*s21 + (y-31.5)*c21
          if (Math.abs(u) <= 17.5 || Math.abs(v) <= 17.5) flat = Math.max(flat,worst)
        }
      }
      const result = {name,kind,interior,max,mean:sum/control.length, green:observed.slice(40*64*4,40*64*4+4)}
      if (name === 'Nested') {
        if (opaque) {
          // At a partially covered edge an opaque blue sibling must
          // completely hide the red mask paint, even at subpixel coverage.
          const edge = 4*(27*64+4)
          assert.ok(observed[edge] <= 2 && observed[edge+2] > 75 && observed[edge+3] < 160)
        }
        Object.assign(result, {flat,overTen})
        // In addition to the interior and full-image mean, bound the
        // worst edge pixel and the number of significant deviations.
        const [edgeLimit,flatLimit,countLimit] = kind === 'svg' ? [42,8,12]
          : kind === 'pdf' ? [28,5,11] : [5,5,0]
        assert.ok(max <= edgeLimit && flat <= flatLimit && overTen <= countLimit, JSON.stringify(result))
      }
      if (kind === 'svg' && ramps && i < 2) {
        // Both SVGs use the same stop and endpoint geometry. Compare
        // them in one rasterizer separately from the native Quartz PNG.
        const official = await pixels(path.join(scratch.root,'native',name+'.svg'))
        result.svgDifference = observed.reduce((max, byte, i) => Math.max(max,Math.abs(byte-official[i])),0)
        assert.ok(result.svgDifference <= 1, JSON.stringify(result))
      }
      // Quartz takes coarser radial samples at 1x. For the linear PDF
      // and radial SVG the measured maxima were 8 and 14 respectively.
      const limit = ramps && name === 'Radial' && kind !== 'pdf' ? 15
        : ramps && kind === 'pdf' ? 9 : 6
      assert.ok(interior <= limit && result.mean <= 2, JSON.stringify(result))
      outputs.push(result)
    }
    if (rotated) {
      await format.selectOption('png')
      const field = panel.getByRole('spinbutton',{name:'导出倍率 1',exact:true})
      for (const scale of [2,4]) {
        await field.fill(scale+'x')
        await field.press('Enter')
        const filename = name+'@'+scale+'x.png'
        const image = await download(filename)
        if (p3) {
          const bytes = await readFile(image)
          assert.equal(bytes[24],16)
          assert.ok(bytes.includes('iCCP') && bytes.includes(Buffer.from('634943500c0d0001','hex')))
        }
        const actual = await pixels(image,scale*64)
        const expected = await pixels(path.join(scratch.root,'native',filename),scale*64)
        let max = 0, sum = 0
        for (let i=0;i<expected.length;i++) {
          const a = i | 3
          const channel = p => i === a ? p[i] : Math.round(p[i]*p[a]/255)
          const delta = Math.abs(channel(actual)-channel(expected))
          max = Math.max(max,delta)
          sum += delta
        }
        const result = {name,kind:'png',scale,max,mean:sum/expected.length}
        assert.ok(max <= 5 && result.mean <= 0.25, JSON.stringify(result))
        outputs.push(result)
      }
    }
  }
  assert.deepEqual(errors,[])
  return {manifest:digest(manifest),outputs}
}

const scratch = await createTestScratch('ghent-parity-')
try {
  const source = fixture(), file = path.join(scratch.root,'Studio.sketch')
  await writeFile(file, source)
  const native = await reference(file,path.join(scratch.root,'native'))
  const electron = process.argv.includes('--native-only') ? 'not run' : await checkHost(file,scratch)
  assert.equal(digest(await readFile(file)),digest(source))
  console.log(JSON.stringify({source:digest(source),colorSpace,native,electron}))
} finally { await closeTestElectron(scratch,app,app?.process()) }
