import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { ghentUIFixture, layerId as id } from './ghent-ui-fixture.mjs'
import { withGhentWindow } from './ghent-window.mjs'
import { exportSketch } from './sketch-overlay-drag.mjs'

const { unzipSync, zipSync, strToU8 } = createRequire(new URL('../../design-client/package.json', import.meta.url))('fflate')
const tool = process.env.SKETCHTOOL || '/Applications/Sketch.app/Contents/MacOS/sketchtool'
const run = (...args) => execFileSync(tool, args, { timeout: 60000, encoding: 'utf8' })
assert.match(run('--version'), /2026\.4\.1 \(238420\)/)
const read = (zip, name) => JSON.parse(Buffer.from(zip[name]))
const font = 'MSAttributedStringFontAttribute', ink = 'MSAttributedStringColorAttribute'
async function fixture() {
  const zip = unzipSync(await ghentUIFixture()), book = read(zip, 'document.json')
  const key = book.pages[0]._ref + '.json', page = read(zip, key)
  const black = { _class:'color', red:0, green:0, blue:0, alpha:1 }
  const caption = { [font]: { _class:'fontDescriptor', attributes:{name:'Skia-Regular',size:20,
    variation:{'2003265652':1.5, '2003072104':.9}} }, [ink]:black,
    paragraphStyle:{_class:'paragraphStyle',alignment:0,minimumLineHeight:28,maximumLineHeight:28,paragraphSpacing:2} }
  const style = { _class:'style', textStyle:{_class:'textStyle',encodedAttributes:caption} }
  book.layerTextStyles.objects.push({ _class:'sharedStyle', do_objectID:id(40), name:'Caption', userDescription:'Heading', value: style })
  const card = page.layers.find(n => n.name === 'Art')
  const panel = card.layers[0]
  book.layerStyles.objects.push({ _class:'sharedStyle', do_objectID:id(41), name:'Surface', value:panel.style })
  panel.sharedStyleID = id(41)
  card.layers.push({ _class:'text', do_objectID:id(42), name:'Title', horizontalSizing:0, verticalSizing:0,
    frame:{_class:'rect',x:36,y:150,width:160,height:58}, style, sharedStyleID:id(40),
    attributedString:{_class:'attributedString',string:'Atlas',attributes:[
      {_class:'stringAttribute', location:0, length:5, attributes:caption},
    ]},
  })
  zip[key] = strToU8(JSON.stringify(page))
  zip['document.json'] = strToU8(JSON.stringify(book))
  return zipSync(zip)
}

await withGhentWindow(async ({ page, app, scratch, expect, press, shot }) => {
  const assets = page.locator('.sketch-components-view')
  const card = name => assets.locator('.asset-select').and(assets.getByRole('button', {name, exact:true}))
  const inspector = assets.locator('.sketch-asset-inspector')
  const field = name => inspector.getByLabel(name, {exact:true})
  const button = name => inspector.getByRole('button', {name, exact:true})
  const key = key => page.keyboard.press(key)
  const edit = async (name, value) => {
    const input = field(name)
    await input.fill(value); await input.press('Enter')
  }
  async function checkInk(asset, expected) {
    await expect.poll(async () => {
      const img = asset.locator('img')
      if (!(await img.count())) return false
      return img.evaluate(async (image, expected) => {
        await image.decode()
        const w = image.naturalWidth, h = image.naturalHeight
        const canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext('2d')
        ctx.drawImage(image, 0, 0)
        const pixels = ctx.getImageData(0, 0, w, h).data
        for (let i=0;i<pixels.length;i+=4)
          if (pixels[i+3] === 255 && expected.every((n,c) => Math.abs(pixels[i+c]-n) <= 1)) return true
        return false
      }, expected)
    }, { timeout:60000 }).toBe(true)
  }
  await press('Control+2')
  await key('Meta+2')
  await card('Caption').click()
  await expect(field('资源关键词')).toHaveValue('Heading')
  await expect(field('字号')).toHaveValue('20')
  await checkInk(card('Caption'), [0,0,0])
  await edit('字号','24')
  await edit('字重','2')
  await edit('行距','34')
  await edit('段距','6')
  await edit('文字颜色','#1876ba')
  await checkInk(card('Caption'), [24,118,186])
  await key('Meta+z')
  await checkInk(card('Caption'), [0,0,0])
  await key('Meta+Shift+z')
  await checkInk(card('Caption'), [24,118,186])
  await shot('assets-typography')
  await key('Meta+3')
  await card('Surface').click()
  await edit('填充颜色','#61e054')
  await button('添加边框').click()
  await edit('宽度','6')
  await button('添加效果').click()
  await edit('半径','8')
  await checkInk(card('Surface'), [97,224,84])
  await shot('assets-paints')
  await key('Control+1')
  await expect(assets).toHaveCount(0)
  const output = path.join(scratch.root, 'Styles.sketch')
  await exportSketch(app, page, output)
  run('migrate', output)
  const file = unzipSync(await readFile(output)), document = read(file,'document.json')
  const style = document.layerTextStyles.objects.find(s=>s.name === 'Caption')
  const caption = style.value.textStyle.encodedAttributes
  const rgb = color => ['red','green','blue'].map(k => Math.round(color[k]*255))
  const text = props => {
    assert.equal(props[font].attributes.size, 24)
    assert.equal(props[font].attributes.name, 'Skia-Regular')
    assert.deepEqual(props[font].attributes.variation, {'2003072104':.9,'2003265652':2})
    assert.equal(props.paragraphStyle.minimumLineHeight, 34)
    assert.equal(props.paragraphStyle.paragraphSpacing, 6)
    assert.deepEqual(rgb(props[ink]), [24,118,186])
  }
  text(caption)
  assert.equal(style.userDescription,'Heading')
  const style2 = document.layerStyles.objects.find(s=>s.name==='Surface')
  const paints = value => {
    assert.deepEqual(rgb(value.fills[0].color), [97,224,84])
    assert.equal(value.borders[0].thickness,6)
    assert.equal(value.shadows[0].blurRadius,8)
  }
  paints(style2.value)
  const art = read(file, document.pages[0]._ref+'.json').layers.find(n=>n.name==='Art')
  const title = art.layers.find(n=>n.name==='Title'), panel = art.layers.find(n=>n.name==='Panel')
  assert.equal(title.sharedStyleID,style.do_objectID)
  text(title.attributedString.attributes[0].attributes)
  assert.equal(panel.sharedStyleID,style2.do_objectID)
  paints(panel.style)
  await press('Meta+Alt+Shift+f')
  await expect(page.locator('[data-ui-mode=figma]').first()).toBeVisible()
  await expect(assets).toHaveCount(0)
  console.log('PASS text and paint style editing, live preview pixels, linked layers, undo, redo and native reopen')
}, { fixture })
