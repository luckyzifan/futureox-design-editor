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
 const original=Buffer.from([137,80,78,71,1,2,3]),native=Buffer.from([137,80,78,71,9,9,9])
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
