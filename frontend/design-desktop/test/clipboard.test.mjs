import test from 'node:test'
import assert from 'node:assert/strict'
import {readDesignClipboard,writeDesignClipboard} from '../src/clipboard.mjs'
class ClipboardItem {
  constructor(values){this.values=values;this.types=Object.keys(values)}
  async getType(type){const value=await this.values[type];if(value===undefined)throw new Error('Missing MIME');return value instanceof Blob?value:new Blob([value])}
}
test('Electron 44 clipboard write waits for atomic commit and propagates an async failure',async()=>{
 let release,finished=false,items
 const clipboard={write: value=>{items=value;return new Promise(resolve=>{release=resolve})}}
 const pending=writeDesignClipboard(clipboard,ClipboardItem,null,{forma:'{"format":"forma-nodes"}',text:'Layer'},1024).then(()=>{finished=true})
 await Promise.resolve();assert.equal(finished,false);assert.equal(items.length,1)
 assert.deepEqual(items[0].types,['text/plain','web application/x-forma-nodes-v1'])
 release();await pending;assert.equal(finished,true)
 await assert.rejects(writeDesignClipboard({write:async()=>{throw new Error('OS clipboard failure')}},ClipboardItem,null,{text:'x'},1024),/OS clipboard failure/)
})
test('clipboard only reads supported MIME data and preserves a private PNG instead of OS-converted pixels',async()=>{
 const original=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64')
 const native=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64')
 const item=new ClipboardItem({'text/uri-list':'file:///private/ignored','image/png':new Blob([native]),'web application/x-forma-png-v1':new Blob([original])})
 assert.deepEqual(await readDesignClipboard({read:async()=>[item]},1024),{image:'data:image/png;base64,'+original.toString('base64'),pngScale:2})
 const external=new ClipboardItem({'image/png':new Blob([original])})
 assert.deepEqual(await readDesignClipboard({read:async()=>[external]},1024),{image:'data:image/png;base64,'+original.toString('base64')})
 let fetched=false
 assert.deepEqual(await readDesignClipboard({read:async()=>[{types:['text/uri-list'],getType:async()=>{fetched=true;throw Error('must not read files')}}]},1024),{})
 assert.equal(fetched,false)
})
test('clipboard rejects an oversized representation before materializing it',async()=>{
 let decoded=false
 await assert.rejects(readDesignClipboard({read:async()=>[{types:['text/plain'],getType:async()=>({size:1025,text:async()=>{decoded=true;return 'x'}})}]},1024),{code:'CLIPBOARD_TOO_LARGE'})
 assert.equal(decoded,false)
 await assert.rejects(readDesignClipboard({read:async()=>{throw new Error('read denied')}},1024),/read denied/)
})

test('#2644 desktop clipboard preserves Figma HTML payloads, inline HTML <svg>, and JPEG/WebP images', async () => {
 const figMeta = Buffer.from(JSON.stringify({ fileKey: 'abc', pasteID: 1, dataType: 'scene' })).toString('base64')
 const figBuf = Buffer.from('fig-kiwi\x0f\x00\x00\x00payload').toString('base64')
 const figmaHtml = `<meta charset='utf-8'><div><span data-metadata="<!--(figmeta)${figMeta}(/figmeta)-->"></span><span data-buffer="<!--(figma)${figBuf}(/figma)-->"></span></div><span>Button Primary</span>`
 const figmaItem = new ClipboardItem({ 'text/html': figmaHtml, 'text/plain': 'Button Primary' })
 assert.deepEqual(await readDesignClipboard({ read: async () => [figmaItem] }, 64 * 1024), { figma: figBuf, figmaMeta: figMeta })

 const escapedFigmaHtml = `<span data-metadata="&lt;!--(figmeta)${figMeta}(/figmeta)--&gt;" data-buffer="&lt;!--(figma)${figBuf}(/figma)--&gt;"></span>`
 assert.deepEqual(await readDesignClipboard({ read: async () => [new ClipboardItem({ 'text/html': escapedFigmaHtml, 'text/plain': 'Escaped' })] }, 64 * 1024), { figma: figBuf, figmaMeta: figMeta })

 const svgHtml = `<div class="icon"><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><svg width="12" height="12"><circle cx="6" cy="6" r="5"/></svg></svg></div>`
 const svgItem = new ClipboardItem({ 'text/html': svgHtml, 'text/plain': 'IconName' })
 assert.deepEqual(await readDesignClipboard({ read: async () => [svgItem] }, 64 * 1024), {
  svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><svg width="12" height="12"><circle cx="6" cy="6" r="5"/></svg></svg>',
 })

 const selfClosing = '<svg aria-label="İkon > simge" width="16" height="16"/>'
 const selfClosingSvg = new ClipboardItem({ 'text/html': '<span>İkon' + selfClosing + '</span>', 'text/plain': 'SelfClosing' })
 assert.deepEqual(await readDesignClipboard({ read: async () => [selfClosingSvg] }, 64 * 1024), { svg: selfClosing })

 const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
 const webp = Buffer.from('RIFF\x10\x00\x00\x00WEBP')
 assert.deepEqual(await readDesignClipboard({ read: async () => [new ClipboardItem({ 'image/jpeg': new Blob([jpeg]) })] }, 64 * 1024), {
  image: 'data:image/jpeg;base64,' + jpeg.toString('base64'),
 })
 assert.deepEqual(await readDesignClipboard({ read: async () => [new ClipboardItem({ 'image/webp': new Blob([webp]) })] }, 64 * 1024), {
  image: 'data:image/webp;base64,' + webp.toString('base64'),
 })
})

test('#2644 Copy as PNG writes only image representations without polluting text/plain', async () => {
 const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
 const nativeImage = { createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }) }) }
 let items
 await writeDesignClipboard({ write: async value => { items = value } }, ClipboardItem, nativeImage, { image: 'data:image/png;base64,' + png.toString('base64') }, 64 * 1024)
 assert.deepEqual(items[0].types, ['web application/x-forma-png-v1', 'image/png'])
 assert.equal(items[0].types.includes('text/plain'), false)
 await assert.rejects(writeDesignClipboard({ write: async () => {} }, ClipboardItem, nativeImage, {}, 64 * 1024), /Invalid clipboard content/)
})

test('#3146 Sketch copy writes forma, SVG, 2x PNG, and text together while internal read still prefers forma', async () => {
 const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
 const nativeImage = { createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }) }) }
 const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#ff0000"/></svg>'
 let written
 const clipboard = {
  write: async value => { written = value },
  read: async () => written,
 }
 await writeDesignClipboard(
  clipboard,
  ClipboardItem,
  nativeImage,
  { forma: '{"format":"forma-nodes","version":1}', text: 'Card', svg, image: 'data:image/png;base64,' + png.toString('base64') },
  64 * 1024,
 )
 assert.equal(written.length, 1)
 assert.ok(written[0].types.includes('web application/x-forma-nodes-v1'))
 assert.ok(written[0].types.includes('image/svg+xml'))
 assert.ok(written[0].types.includes('text/html'))
 assert.ok(written[0].types.includes('image/png'))
 assert.ok(written[0].types.includes('text/plain'))
 const back = await readDesignClipboard(clipboard, 64 * 1024)
 assert.deepEqual(back, { forma: '{"format":"forma-nodes","version":1}', text: 'Card' })
})

test('#4678 readDesignClipboard prefers structured Figma/Forma text/html over fallback image/svg+xml', async () => {
 const figMeta = Buffer.from(JSON.stringify({ fileKey: 'k4678', pasteID: 7, dataType: 'scene' })).toString('base64')
 const figBuf = Buffer.from('fig-kiwi\x0f\x00\x00\x00frame-nodes').toString('base64')
 const figmaHtml = `<meta charset="utf-8"><span data-metadata="<!--(figmeta)${figMeta}(/figmeta)-->"></span><span data-buffer="<!--(figma)${figBuf}(/figma)-->"></span>`
 const fallbackSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"><rect width="100" height="40" fill="#0d99ff"/></svg>'

 // Official Figma clipboard carrying BOTH image/svg+xml and text/html MUST keep structured Figma payload.
 const bothFigmaAndSvg = new ClipboardItem({
  'image/svg+xml': fallbackSvg,
  'text/html': figmaHtml,
  'text/plain': 'Card Frame',
 })
 assert.deepEqual(
  await readDesignClipboard({ read: async () => [bothFigmaAndSvg] }, 64 * 1024),
  { figma: figBuf, figmaMeta: figMeta },
 )

 // Structured data-forma-nodes HTML carrying image/svg+xml MUST keep forma payload.
 const formaPayload = JSON.stringify({ format: 'forma-nodes', version: 1, roots: ['n1'] })
 const formaHtml = `<div data-forma-nodes="${Buffer.from(formaPayload, 'utf8').toString('base64')}">Card</div>`
 const bothFormaAndSvg = new ClipboardItem({
  'image/svg+xml': fallbackSvg,
  'text/html': formaHtml,
 })
 assert.deepEqual(
  await readDesignClipboard({ read: async () => [bothFormaAndSvg] }, 64 * 1024),
  { forma: formaPayload },
 )

 // Plain non-design HTML + image/svg+xml MUST still fall back cleanly to image/svg+xml.
 const plainHtmlAndSvg = new ClipboardItem({
  'text/html': '<div><p>Copied diagram</p></div>',
  'image/svg+xml': fallbackSvg,
 })
 assert.deepEqual(
  await readDesignClipboard({ read: async () => [plainHtmlAndSvg] }, 64 * 1024),
  { svg: fallbackSvg },
 )
})

test('#5261 desktop clipboard carries plain HTML and RTF rich text without dropping them', async () => {
 const html = '<b>Bold</b>', rtf = '{\\rtf1\\b Bold}'
 let written
 await writeDesignClipboard({ write: async value => { written = value } }, ClipboardItem, null, { html, rtf, text: 'Bold' }, 64 * 1024)
 assert.deepEqual(written[0].types, ['text/plain', 'text/html', 'text/rtf'])
 const back = await readDesignClipboard({ read: async () => [new ClipboardItem({ 'text/html': html, 'text/rtf': rtf, 'text/plain': 'Bold' })] }, 64 * 1024)
 assert.deepEqual(back, { html, rtf, text: 'Bold' })
})

test('HTML and SVG coexist and only real Forma attributes can override pasted HTML', async () => {
  let items
  const svg = '<svg><rect/></svg>', html = '<p>Keep me</p>'
  await writeDesignClipboard({ write: value => { items = value } }, ClipboardItem, null, { html, svg }, 512)
  assert.equal(items[0].values['text/html'], html)
  await assert.rejects(writeDesignClipboard({}, ClipboardItem, null, null, 512), /Invalid clipboard content/)
  const read = values => readDesignClipboard({ read: () => [new ClipboardItem(values)] }, 512)
  for (const markup of ['<p>data-forma-nodes="e30="</p>', '<!-- <div data-forma-nodes="e30="> -->',
    '<div title=\' data-forma-nodes="e30=" \'></div>', '<!-- data-forma-png="bm90LWEtcG5n" -->',
    '<div data-forma-png="bm90LWEtcG5n"></div>', '<div><svg/><svg/></div>']) {
    assert.deepEqual(await read({ 'text/html': markup }), { html: markup })
  }
  assert.deepEqual(await read({ 'image/svg+xml': svg, 'text/rtf': 'x'.repeat(513) }), { svg })
  assert.deepEqual(await read({ 'text/html': svg, 'text/rtf': 'x'.repeat(513) }), { svg })
})

test('Forma PNG carriers require both a valid header and decoded dimensions', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  const html = '<div data-forma-png="' + png + '"></div>'
  const clipboard = { read: () => [new ClipboardItem({ 'text/html': html })] }
  const native = width => ({ createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width, height: 1 }) }) })
  assert.deepEqual(await readDesignClipboard(clipboard, 1024, native(2)), { html })
  assert.deepEqual(await readDesignClipboard(clipboard, 1024, native(1)), { image: 'data:image/png;base64,' + png })
})
