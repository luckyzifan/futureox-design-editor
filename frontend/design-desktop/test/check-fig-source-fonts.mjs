// Compare the desktop File menu's actual FIG and Sketch downloads for a
// synthetic mixed font source. --baseline explicitly checks the old Inter
// fallback. Only synthetic files may be copied out of the temporary profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { withGhentWindow } from './ghent-window.mjs'

const client = createRequire(new URL('../../design-client/package.json', import.meta.url))
const { unzipSync, zipSync, inflateSync, deflateSync } = client('fflate')
const { decodeBinarySchema, compileSchema } = client('kiwi-schema')
const reference = new URL('../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig', import.meta.url)
const real = fileURLToPath(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url))
const tool = process.env.SKETCHTOOL
const evidence = process.env.FIG_SOURCE_EVIDENCE_DIR
// Optional synthetic sample created and saved in the official Desktop app.
const external = process.env.FIG_NATIVE_UNICODE
const baseline = process.argv.includes('--baseline')
// Optional local digest receipt. --baseline creates it at a new path.
// The candidate compares every decompressed byte except type and session.
const envelopeReference = process.env.FIG_117_ENVELOPE_REFERENCE
const oldCanvas = 'c6aaf72cc2b6bbb12ceca3625b2ae68aafe1045b30a385d23f51cad0c260e4c6'
const standaloneCanvas = '838f18f6d5367d5ab7308a38e9e1b8d393be2f5389faa561f82bf8503fe8ea9b'
const hash = data => createHash('sha256').update(data).digest('hex')
assert.ok(tool, 'Provide SKETCHTOOL for Sketch 238420')
assert.match(execFileSync(tool, ['--version'], { encoding:'utf8' }), /2026\.4\.1 \(238420\)/)
if (evidence) {
  assert.ok(path.isAbsolute(evidence))
  await mkdir(evidence, { mode:0o700 })
}
const save = async (name, data) => {
  if (evidence) await writeFile(path.join(evidence, name), data, { flag:'wx', mode:0o600 })
}

// The only input schemas compiled here are the checked-in public control
// and the freshly generated downloads. No archived user layer is copied.
function parts(data) {
  const canvas = Buffer.from(unzipSync(data, {filter:f=>f.name === 'canvas.fig'})['canvas.fig'])
  const end = 16 + canvas.readUInt32LE(12)
  assert.equal(canvas.readUInt32LE(end),canvas.length-end-4)
  const schema = decodeBinarySchema(inflateSync(canvas.subarray(16,end)))
  return { codec:compileSchema(schema), header:canvas.subarray(0,end), data:canvas.subarray(end+4), digest:hash(canvas) }
}
const kefa = {family:'Kefa III', style:'Regular', postscript:'KefaIII-Regular'}
const bold = {...kefa, style:'Bold'}
const times = {family:'Times New Roman', style:'Bold', postscript:'TimesNewRomanPS-BoldMT'}
const weight = value => [{axisTag:0x77676874, axisName:'wght', value}]
const characters = 'One Two Three'
const ids = [0,0,0,0,1,1,1,0,2,2,2,2,2]
const source = await fixture()
async function fixture() {
  const { codec,header } = parts(await readFile(reference))
  const root = {sessionID:0,localID:0}, page = {sessionID:0,localID:1}
  const block = deflateSync(codec.encodeMessage({type:'NODE_CHANGES',sessionID:0,ackID:0,blobs:[],nodeChanges:[
    {guid:root,phase:'CREATED',type:'DOCUMENT',name:'Source fonts',documentColorProfile:'SRGB'},
    {guid:page,phase:'CREATED',type:'CANVAS',name:'Fonts',parentIndex:{guid:root,position:'!'}},
    {guid:{sessionID:1,localID:1},phase:'CREATED',type:'TEXT',name:'Families',parentIndex:{guid:page,position:'!'},
      size:{x:384,y:76},fontSize:36,fontName:kefa,fontVariations:weight(510.25),
      fillPaints:[{type:'SOLID',color:{r:0.1,g:0.25,b:0.7,a:1}}],
      textData:{characters,characterStyleIDs:ids,styleOverrideTable:[
        {styleID:1,fontName:bold,fontVariations:weight(675.5)},
        {styleID:2,fontName:times,fontVariations:[]},
      ]}},
  ]}))
  const size = Buffer.alloc(4)
  size.writeUInt32LE(block.length)
  return zipSync({'canvas.fig':Buffer.concat([header,size,block]),
    'thumbnail.png':await readFile(new URL('../assets/branding/futureox-desgin-32.png',import.meta.url))},
    {level:0,mtime:new Date(2026,0,1)})
}
function textRow(data) {
  const p = parts(data)
  const texts = p.codec.decodeMessage(inflateSync(p.data)).nodeChanges.filter(row=>row.type==='TEXT')
  assert.equal(texts.length,1)
  assert.equal(texts[0].textData.characters,characters)
  return texts[0]
}
const triple = font => [font.family,font.style,font.postscript]
function checkFonts(data, expected) {
  const row = textRow(data), table = row.textData.styleOverrideTable
  assert.deepEqual(row.textData.characterStyleIDs,ids)
  assert.deepEqual(row.fontVariations,weight(510.25))
  assert.deepEqual(table.map(r=>r.fontVariations),[weight(675.5),[]])
  const names = [row,...table].map(r=>triple(r.fontName))
  console.log('FIG source faces', names)
  assert.deepEqual(names, expected)
}

async function check117(data) {
  const p = parts(data)
  const expectedCanvas = baseline ? oldCanvas : process.env.FIG_117_CANVAS_SHA256 ?? standaloneCanvas
  assert.equal(p.digest,expectedCanvas)
  if (!envelopeReference) return p.digest
  assert.ok(path.isAbsolute(envelopeReference))
  const zip=unzipSync(data), raw=Buffer.from(inflateSync(p.data))
  const msg=p.codec.decodeMessage(raw)
  assert.deepEqual([...raw.subarray(0,6)],baseline?[1,0,2,1,3,0]:[1,1,2,0,3,0])
  assert.equal(msg.type,baseline?'JOIN_START':'NODE_CHANGES')
  assert.equal(msg.sessionID,baseline?1:0)
  assert.equal(msg.nodeChanges.filter(n=>n.type==='TEXT').length,106)
  // Compare actual on-wire records without a schema re-encode or model import.
  // Normalize exactly the two changed values, retaining every other byte.
  raw[1]=0
  raw[3]=1
  const {exported_at,...metadata}=JSON.parse(Buffer.from(zip['meta.json']))
  assert.ok(typeof exported_at==='string' && Number.isFinite(Date.parse(exported_at)))
  const entries=Object.keys(zip).sort().filter(k=>!['canvas.fig','meta.json'].includes(k))
  assert.equal(entries.filter(k=>k.startsWith('images/')&&!k.endsWith('/')).length,2)
  const common={header:hash(p.header),message:hash(raw),messageBytes:raw.length,
    nodes:msg.nodeChanges.length,thumbnail:hash(zip['thumbnail.png']),
    resources:hash(JSON.stringify(entries.map(k=>[k,hash(zip[k])]))),
    metadata:hash(JSON.stringify(metadata))}
  if (baseline) {
    await writeFile(envelopeReference,JSON.stringify({canvas:p.digest,exported_at,common})+'\n',{flag:'wx',mode:0o600})
  } else {
    const old=JSON.parse(await readFile(envelopeReference,'utf8'))
    assert.equal(old.canvas,oldCanvas)
    assert.deepEqual(common,old.common)
    console.log('PASS 117 byte comparison except type/session', {from:old.exported_at,to:exported_at,...common})
  }
  return p.digest
}

// Never retain an arbitrary native file. These are the exact two synthetic
// originals made in Desktop. Check exported strings as well, since the
// workstation or a renamed document could supply additional names.
async function saveDesktopControl(digest, data, message) {
  if (!evidence || baseline || ![
    'c588b8ac5a28f9420fbb10094db53eb6923fb698a0d34a2639592dc002b88bef',
    '1af0e78da6b4533bb7c820b04242259331b3d7deed5a3d4e47c60c55bcb1825f',
  ].includes(digest)) return
  const zip=unzipSync(data)
  assert.deepEqual(Object.keys(zip).sort(),['canvas.fig','meta.json','thumbnail.png'])
  assert.deepEqual(Object.keys(message).sort(),['ackID','blobs','nodeChanges','sessionID','type'])
  assert.equal(message.blobs.length,0)
  const meta=JSON.parse(Buffer.from(zip['meta.json']))
  assert.deepEqual(Object.keys(meta).sort(),['exported_at','file_name','thumbnail_source'])
  assert.match(meta.exported_at,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/)
  assert.ok(['first-page','application-icon'].includes(meta.thumbnail_source))
  const titles=['Futureox 1763 Unicode control','Native1763Import','Native1763Resaved']
  assert.ok(titles.includes(meta.file_name), 'Unrecognized document title; refusing to save')
  const allowed=new Set([
    ...titles,'Page 1','Internal Only Canvas','ASCII','BMP','UTF16','Identity',
    'ABCDE','ABe\u0301Z','A🙂e\u0301Z','Bold mix Italic',
    'Inter','Poppins','Roboto','Regular','Bold','Italic','','Inter-Regular','Poppins-Regular','Poppins-Bold','Roboto-Italic',
    'NODE_CHANGES','JOIN_START','CREATED','DOCUMENT','CANVAS','TEXT','SRGB',
    'NORMAL','SOLID','LEFT','TOP','WIDTH_AND_HEIGHT','PERCENT','PIXELS',
  ])
  function inspect(v) {
    if (typeof v==='string') assert.ok(allowed.has(v) || /^p\d{6}$/.test(v),'Unknown string; refusing to save')
    else if (v && typeof v==='object') {
      assert.ok(!ArrayBuffer.isView(v) && !('originFileKey' in v) && !('editInfo' in v))
      for (const value of Object.values(v)) inspect(value)
    }
  }
  inspect(message)
  await save('DesktopControl.fig',data)
}

await withGhentWindow(async ({ app, page, expect, scratch, inspector, canvas, press }) => {
  async function open(filename,name) {
    await page.locator('input[type=file][accept*=".fd"]').setInputFiles(filename)
    await expect(page.getByRole('treeitem',{name,exact:true})).toBeVisible({timeout:120000})
    await expect(page.locator('.document-transition')).toHaveCount(0,{timeout:120000})
    const notice=page.getByRole('button',{name:/关闭导入提示|Dismiss import/})
    if (await notice.isVisible()) await notice.click()
    await expect(canvas.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready','true',{timeout:120000})
    await expect(page.locator('.save-status-label')).toHaveText('已自动保存到工作副本',{timeout:120000})
  }
  async function download(name,keep=true) {
    const out=path.join(scratch.root,name), ext=path.extname(name)
    await app.evaluate(({BrowserWindow}, {out,ext}) => {
      const contents=BrowserWindow.getAllWindows()[0].webContents
      globalThis.downloaded = new Promise((resolve,reject) => {
        const timer=setTimeout(()=>reject(Error('Expected a File menu download')),60000)
        contents.session.once('will-download',(event,item,owner)=>{
          if (owner!==contents || !item.getFilename().endsWith(ext)) {
            clearTimeout(timer); event.preventDefault(); reject(Error('Unexpected download')); return
          }
          item.setSavePath(out)
          item.once('done',(_,status)=>{ clearTimeout(timer);resolve(status) })
        })
      })
      void globalThis.downloaded.catch(()=>{})
    },{out,ext})
    await page.locator('.editor-header button.brand').click()
    await page.getByRole('button',{name:ext==='.fig'?/导出 Figma（原生 .fig）/:/导出 Sketch（兼容格式）/}).click()
    assert.equal(await app.evaluate(async()=>{ const status=await globalThis.downloaded; delete globalThis.downloaded; return status }), 'completed')
    const bytes=await readFile(out)
    if (keep) await save(name,bytes)
    console.log(name,bytes.length,hash(bytes))
    return bytes
  }

  const input = path.join(scratch.root,'MixedSource.fig')
  await writeFile(input,source)
  await save('MixedSource.fig',source)
  await open(input,'Families')
  await page.getByRole('treeitem',{name:'Families',exact:true}).click()
  const family=inspector.getByLabel('文字字体',{exact:true})
  await expect(inspector.getByLabel('字重',{exact:true})).toHaveValue('510.25')
  const current=await family.inputValue()
  const expected=baseline ? [['Inter','Regular',''],['Inter','Bold',''],['Inter','Bold','']] : [kefa,bold,times].map(triple)
  const first = await download('Original.fig')
  checkFonts(first,expected)
  await family.selectOption({label:'Poppins Bold (v4)'})
  await expect(family).not.toHaveValue(current)
  await expect(page.locator('.save-status-label')).toHaveText('已自动保存到工作副本',{timeout:60000})
  const replaced=textRow(await download('Replaced.fig'))
  const used=[replaced,...(replaced.textData.styleOverrideTable??[])].flatMap(r=>r.fontName?[triple(r.fontName)]:[])
  console.log('FIG replacement',used)
  assert.ok(replaced.fontName, 'Replacement must name the actual layer face')
  if (baseline) assert.match(replaced.fontName.family,/^[0-9a-f]{64}-0$/)
  else for (const font of used) assert.deepEqual(font,['Poppins','Bold','Poppins-Bold'])
  await press('Meta+z')
  await expect(family).toHaveValue(current)
  const undone = await download('Undone.fig')
  checkFonts(undone,expected)
  assert.equal(parts(undone).digest,parts(first).digest)

  const native=path.join(scratch.root,'Reopened.sketch')
  await writeFile(native,await download('Mixed.sketch'))
  execFileSync(tool,['migrate',native],{timeout:90000})
  const migrated=await readFile(native)
  await save('Reopened.sketch',migrated)
  const zip=unzipSync(migrated), read=key=>JSON.parse(Buffer.from(zip[key]))
  const text=read(read('document.json').pages[0]._ref+'.json').layers[0].attributedString
  assert.equal(text.string,characters)
  const spans=text.attributes.map(run=> {
    const face=run.attributes.MSAttributedStringFontAttribute.attributes
    return [run.location,run.length,face.name,face.variation?.[0x77676874]??null]
  })
  console.log('Sketch 238420 font attributes',spans)
  assert.deepEqual(spans.map(([start,length,name])=>[start,length,name]),[
    [0,4,kefa.postscript],[4,3,kefa.postscript],[7,1,kefa.postscript],[8,5,times.postscript],
  ])
  assert.deepEqual(spans.slice(0,3).map(span=>span[3]),[510.25,675.5,510.25])

  // Never copy the real fixture or its downloaded archive to the evidence directory.
  const original=hash(await readFile(real))
  assert.equal(original,'d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70')
  await open(real,'117')
  const actual=await check117(await download('117.fig',false))
  assert.equal(hash(await readFile(real)),original)
  console.log('PASS 117 input and canvas SHA-256',original,actual)
  await open(native,'Families')
  checkFonts(await download('AfterSketch.fig'),expected)
  assert.deepEqual(await readFile(input),Buffer.from(source))
  console.log(baseline?'REPRODUCED FIG source fallback':'PASS FIG source names, font replacement, undo and Sketch 238420 reopen')

  if (external) {
    const digest=hash(await readFile(external))
    await open(external,'UTF16')
    const names=page.locator('[data-layer-drop-page] .page-name:visible')
    await expect(names.filter({hasText:'Page 1'})).toBeVisible()
    await expect(names).toHaveCount(1)
    await expect(names.filter({hasText:'Internal Only Canvas'})).toHaveCount(0)
    console.log('PASS Desktop control shows only Page 1 in the page list')
    const saved=await download('DesktopControl.fig',false)
    const p=parts(saved)
    const message=p.codec.decodeMessage(inflateSync(p.data)), rows=message.nodeChanges
    if (!baseline) {
      const canvases = rows.filter(row => row.type === 'CANVAS')
      assert.deepEqual(canvases.filter(row => !row.internalOnly).map(row => row.name), ['Page 1'])
      assert.deepEqual(canvases.filter(row => row.internalOnly).map(row => [row.name, row.visible]), [
        ['Internal Only Canvas', false],
      ])
      console.log('PASS downloaded FIG retains the internal canvas without exposing it')
    }
    const named=name=>rows.find(r=>r.type==='TEXT'&&r.name===name)
    const labels={ ASCII:'ABCDE', BMP:'ABe\u0301Z', UTF16:'A🙂e\u0301Z' }
    for (const [name,text] of Object.entries(labels)) {
      const row=named(name)
      assert.equal(row.textData.characters,text)
      const size=id=>row.textData.styleOverrideTable.find(s=>s.styleID===id)?.fontSize??row.fontSize
      const sizes=row.textData.characterStyleIDs.map(size)
      assert.deepEqual(sizes,baseline&&name==='UTF16'?[32,34,34,36,36,32]:[32,34,36,36,40])
      console.log(name,'FIG sizes',sizes)
    }
    const identity=named('Identity')
    assert.equal(identity.textData.characters,'Bold mix Italic')
    const faces=[identity,...identity.textData.styleOverrideTable].map(row=>triple(row.fontName))
    console.log('Desktop identity faces',faces)
    if (!baseline) assert.deepEqual(faces.map(([family,style])=>[family,style]),[
      ['Poppins','Regular'],['Poppins','Bold'],['Roboto','Italic'],
    ])
    const file=path.join(scratch.root,'DesktopControl.sketch')
    await download('DesktopControl.sketch',false)
    execFileSync(tool,['migrate',file],{timeout:90000})
    const members=unzipSync(await readFile(file)), json=key=>JSON.parse(Buffer.from(members[key]))
    const layers=json('document.json').pages.flatMap(p=>json(p._ref+'.json').layers)
    for (const [name,text] of Object.entries(labels)) {
      const attributed=layers.find(l=>l._class==='text'&&l.name===name).attributedString
      assert.equal(attributed.string,text)
      const sizes=attributed.attributes.flatMap(a=>
        Array(a.length).fill(a.attributes.MSAttributedStringFontAttribute.attributes.size))
      assert.deepEqual(sizes,name==='UTF16'?[32,34,34,36,36,baseline?32:40]:[32,34,36,36,40])
    }
    assert.equal(hash(await readFile(external)),digest)
    await saveDesktopControl(digest,saved,message)
    console.log(baseline?'REPRODUCED missing size after emoji':'PASS Figma Desktop control exported to FIG and reopened in Sketch 238420',digest)
  }
})
