import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { desktopText } from '../src/native-locale.mjs'
import {
  exportDialogName,
  HTML_ZIP_BYTE_LIMIT,
  MAX_ASSET_ZIP_ENTRIES,
  MAX_PDF_SET_FILES,
  normalizeExportChoice,
  publishPdfSet,
  publishAssetExportFolder,
  publishAssetsDirectory,
  publishProductExport,
  readAssetExportFolder,
  syncExportDirectory,
  validateProductExport,
  validatePdfSet,
} from '../src/product-export.mjs'
import { PNG, makeFd, makeZip, productEntries, productZip } from './product-export-fixtures.mjs'

const reason = (fn) => {
  try { fn() }
  catch (error) { return error.reason }
  assert.fail('expected rejection')
}

test('folder export keeps previous files when another chosen destination is unavailable', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-asset-collision-'))
  try {
    const existing = path.join(root, 'Existing.png')
    await writeFile(existing, 'previous export')
    await mkdir(path.join(root, 'Occupied.png'))
    await assert.rejects(
      publishAssetsDirectory(root, [
        { path: 'Existing.png', bytes: PNG },
        { path: 'hdpi/New.png', bytes: PNG },
        { path: 'Occupied.png', bytes: PNG },
      ]),
      { code: 'PRODUCT_EXPORT_REJECTED' },
    )
    assert.equal(await readFile(existing, 'utf8'), 'previous export')
    assert.deepEqual((await readdir(root)).sort(), ['Existing.png', 'Occupied.png'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('folder export publishes all requested files and cleans up its temporary copies', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-asset-folder-'))
  try {
    await mkdir(path.join(root, 'mdpi'))
    await writeFile(path.join(root, 'mdpi/Icon.png'), 'previous export')
    const result = await publishAssetsDirectory(root, [
      { path: 'mdpi/Icon.png', bytes: PNG },
      { path: 'xhdpi/Icon.png', bytes: PNG },
    ])
    assert.equal(result.count, 2)
    for (const folder of ['mdpi', 'xhdpi']) {
      assert.deepEqual(await readdir(path.join(root, folder)), ['Icon.png'])
      assert.deepEqual(await readFile(path.join(root, folder, 'Icon.png')), Buffer.from(PNG))
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('FD admission accepts a version-2 checksum and rejects every other container', () => {
  const bytes = makeFd('panel')
  assert.deepEqual(validateProductExport('fd', bytes), bytes)
  assert.deepEqual(validateProductExport('fd', Uint8Array.from(bytes)), bytes)
  const tampered = Buffer.from(bytes)
  tampered[tampered.length - 1] ^= 1
  assert.equal(reason(() => validateProductExport('fd', tampered)), 'checksum')
  assert.equal(reason(() => validateProductExport('fd', Buffer.alloc(16, 1))), 'magic')
  const version = Buffer.from(bytes)
  version.writeUInt16LE(1, 4)
  assert.equal(reason(() => validateProductExport('fd', version)), 'version')
  assert.equal(reason(() => validateProductExport('fd', PNG)), 'magic')
  assert.equal(reason(() => validateProductExport('fd', bytes, 8)), 'size')
  assert.equal(reason(() => validateProductExport('sketch', bytes)), 'kind')
})

test('HTML ZIP admission accepts only the fixed design bundle', () => {
  const zip = productZip()
  assert.deepEqual(validateProductExport('html-zip', zip), zip)
  assert.deepEqual(validateProductExport('html-zip', makeZip(productEntries({ asset: false }), { method: 0 })), makeZip(productEntries({ asset: false }), { method: 0 }))
  assert.deepEqual(validateProductExport('html-zip', makeZip(productEntries(), { flags: 0x800 })), makeZip(productEntries(), { flags: 0x800 }))
  assert.equal(reason(() => validateProductExport('html-zip', makeFd('panel'))), 'eocd')
  assert.equal(reason(() => validateProductExport('html-zip', productZip({ extra: [['payload.exe', Buffer.from('MZ')]] }))), 'entries')
  assert.equal(reason(() => validateProductExport('html-zip', makeZip(productEntries(), { external: 1 }))), 'attributes')
  assert.equal(reason(() => validateProductExport('html-zip', productZip({ extra: [['../secret.png', PNG]] }))), 'name')
  assert.equal(reason(() => validateProductExport('html-zip', productZip({ extra: [['assets/payload.html', Buffer.from('<html>')]] }))), 'entries')
  assert.equal(reason(() => validateProductExport('html-zip', productZip({ extra: [['assets/fake.png', Buffer.from('not-a-png')]] }))), 'bundle')
  assert.equal(reason(() => validateProductExport('html-zip', productZip({ html: '<!doctype html><script>bad()</script>' }))), 'bundle')
  assert.equal(reason(() => validateProductExport('html-zip', productZip({ css: '.design-scene{} @import "https://evil.example/a.css";' }))), 'bundle')
  const bomb = makeZip(productEntries(), { declaredSize: new Map([['index.html', HTML_ZIP_BYTE_LIMIT + 1]]) })
  assert.equal(reason(() => validateProductExport('html-zip', bomb)), 'size')
  assert.equal(reason(() => validateProductExport('html-zip', Buffer.concat([Buffer.from([0]), productZip()]))), 'layout')
  assert.equal(reason(() => validateProductExport('html-zip', Buffer.concat([productZip(), Buffer.from([0])]))), 'eocd')
})

test('Tailwind ZIP admission accepts only the fixed two-entry handoff bundle', () => {
  const html = '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8" />\n  <title>Demo</title>\n</head>\n<body class="m-0 antialiased">\n<main class="relative min-h-screen">\n  <section class="w-[80px] h-[40px]"></section>\n</main>\n</body>\n</html>'
  const manifest = { nodeCount: 1, truncated: false, classesByNode: { n1: 'w-[80px] h-[40px]' } }
  const tailwindZip = ({ html: page = html, manifest: data = manifest, extra = [] } = {}) => makeZip([
    ['index.html', Buffer.from(page)],
    ['tailwind-classes.json', Buffer.from(JSON.stringify(data))],
    ...extra,
  ])
  const zip = tailwindZip()
  assert.deepEqual(validateProductExport('tailwind-zip', zip), zip)
  assert.equal(reason(() => validateProductExport('html-zip', zip)), 'entries')
  assert.equal(reason(() => validateProductExport('tailwind-zip', productZip())), 'entries')
  assert.equal(reason(() => validateProductExport('tailwind-zip', tailwindZip({ extra: [['styles.css', Buffer.from('.x{}')]] }))), 'entries')
  assert.equal(reason(() => validateProductExport('tailwind-zip', makeZip([['index.html', Buffer.from(html)]]))), 'entries')
  assert.equal(reason(() => validateProductExport('tailwind-zip', tailwindZip({ html: '<!doctype html><main class="relative"><script>bad()</script></main></html>' }))), 'bundle')
  assert.equal(reason(() => validateProductExport('tailwind-zip', tailwindZip({ html: '<!doctype html><main class="relative"><img src=x></main></html>' }))), 'bundle')
  assert.equal(reason(() => validateProductExport('tailwind-zip', tailwindZip({ html: '<!doctype html><main class="other"></main></html>' }))), 'bundle')
  assert.equal(reason(() => validateProductExport('tailwind-zip', tailwindZip({ manifest: { ...manifest, nodeCount: -1 } }))), 'bundle')
  assert.equal(reason(() => validateProductExport('tailwind-zip', tailwindZip({ manifest: { ...manifest, extra: true } }))), 'bundle')
  assert.equal(reason(() => validateProductExport('tailwind-zip', tailwindZip({ manifest: { ...manifest, classesByNode: { n1: '<script>' } } }))), 'bundle')
  assert.equal(reason(() => validateProductExport('tailwind-zip', tailwindZip({ manifest: { ...manifest, classesByNode: { a: 'x', b: 'y' }, nodeCount: 1 } }))), 'bundle')
  assert.equal(exportDialogName('tailwind-zip', '../outside.zip'), 'design-tailwind.zip')
  for (const locale of ['zh-CN', 'en']) {
    assert.match(desktopText[locale].productExportRejected('tailwind-zip'), /Tailwind|tailwind/)
  }
})

test('Tailwind ZIP admission accepts generated rich text, inline vectors, and bounded data-image classes (#5907)', () => {
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Rich</title></head>
<body class="m-0 antialiased">
<main class="relative min-h-screen">
  <p class="text-[16px]"><span class="underline text-[#112233]">Hello</span> <a class="text-[#0000ff]" href="https://example.com/a?x=1&amp;y=2" rel="noopener noreferrer">link</a></p>
  <div class="relative w-[100px] h-[100px]"><svg class="absolute inset-0 h-full w-full overflow-visible vector-shape" viewBox="-4 -4 128 8" preserveAspectRatio="none" aria-hidden="true" focusable="false" fill="none" stroke="#ff0000" stroke-width="4"><path d="M0 0 L120 0" /></svg></div>
</main>
</body>
</html>`
  const longImage = `bg-[url('data:image/png;base64,${'A'.repeat(5000)}')] bg-cover`
  const manifest = { nodeCount: 2, truncated: false, classesByNode: { n1: 'w-[80px] h-[40px]', n2: longImage } }
  const tailwindZip = ({ page = html, data = manifest } = {}) => makeZip([
    ['index.html', Buffer.from(page)],
    ['tailwind-classes.json', Buffer.from(JSON.stringify(data))],
  ])
  const zip = tailwindZip()
  assert.deepEqual(validateProductExport('tailwind-zip', zip), zip)
  for (const page of [
    html.replace('href="https://example.com', 'href="javascript:alert(1)'),
    html.replace('<span ', '<span onclick="bad()" '),
    html.replace('<svg ', '<svg onload="bad()" '),
    html.replace('<path d="M0 0 L120 0" />', '<path d="M0 0" fill="url(https://example.invalid)" />'),
    html.replace('<svg ', '<svg style="bad" '),
    html.replace('fill="none"', 'fill="url(https://example.invalid)"'),
  ]) assert.equal(reason(() => validateProductExport('tailwind-zip', tailwindZip({ page }))), 'bundle')
  assert.equal(reason(() => validateProductExport('tailwind-zip', tailwindZip({ data: { ...manifest, classesByNode: { n1: 'A'.repeat(4097) } } }))), 'bundle')
  assert.equal(reason(() => validateProductExport('tailwind-zip', tailwindZip({ data: { ...manifest, classesByNode: { n1: `bg-[url('data:image/svg+xml;base64,${'A'.repeat(5000)}')]` } } }))), 'bundle')
})

test('asset ZIP admission binds the manifest to the delivered entries', () => {
  const item = { path: 'Layer..v2.png', format: 'png', status: 'delivered', bytes: PNG.length,
    sha256: createHash('sha256').update(PNG).digest('hex') }
  const manifest = items => Buffer.from(JSON.stringify({ kind: 'futureox-all-assets', version: 1, items }))
  const zip = makeZip([['manifest.json', manifest([item])], [item.path, PNG]], { method: 0 })
  assert.deepEqual(validateProductExport('assets-zip', zip), zip)
  assert.equal(reason(() => validateProductExport('html-zip', zip)), 'entries')
  const extra = makeZip([['manifest.json', manifest([item])], [item.path, PNG], ['payload.sh', Buffer.from('unsafe')]], { method: 0 })
  assert.equal(reason(() => validateProductExport('assets-zip', extra)), 'entries')
  const forged = makeZip([['manifest.json', manifest([{ ...item, sha256: '0'.repeat(64) }])], [item.path, PNG]], { method: 0 })
  assert.equal(reason(() => validateProductExport('assets-zip', forged)), 'bundle')
  assert.equal(exportDialogName('assets-zip', 'Export-assets.zip'), 'Export-assets.zip')
})

test('nested asset archives and native folders preserve distinct paths and existing siblings', async () => {
  const sha256 = createHash('sha256').update(PNG).digest('hex')
  const bundle = names => {
    const items = names.map(path => ({ path, format: 'png', status: 'delivered', bytes: PNG.length, sha256 }))
    const manifest = Buffer.from(JSON.stringify({ kind: 'futureox-all-assets', version: 1, items }))
    return makeZip([['manifest.json', manifest], ...names.map(name => [name, PNG])], { method: 0 })
  }
  const nested = bundle(['图标/arrow.png', '图标_arrow.png'])
  assert.deepEqual(validateProductExport('assets-zip', nested), nested)
  for (const name of ['../arrow.png', 'icons/../arrow.png', 'icons/NUL.png', 'icons /arrow.png', 'C:/icons.png', 'manifest.json/arrow.png']) {
    assert.equal(reason(() => readAssetExportFolder(bundle([name]))), 'name')
  }
  assert.equal(reason(() => readAssetExportFolder(bundle(['icons.png', 'ICONS.PNG/arrow.png']))), 'entries')
  assert.equal(reason(() => readAssetExportFolder(bundle(['Icons/a.png', 'icons/A.png']))), 'entries')
  // Different filenames under case-variant folders do not collide (#2660).
  const mixedCaseDirs = bundle(['Icons/home.png', 'icons/settings.png'])
  assert.deepEqual(validateProductExport('assets-zip', mixedCaseDirs), mixedCaseDirs)
  // The host-derived asset cap admits the legacy 503/2001 batches; an over-limit
  // manifest fails closed without materializing that many archive entries.
  const batch503 = bundle(Array.from({ length: 503 }, (_, index) => `icons/item-${index}.png`))
  assert.deepEqual(validateProductExport('assets-zip', batch503), batch503)
  const batch2001 = bundle(Array.from({ length: 2001 }, (_, index) => `icons/item-${index}.png`))
  assert.deepEqual(validateProductExport('assets-zip', batch2001), batch2001)
  const tooManyItems = Array.from({ length: MAX_ASSET_ZIP_ENTRIES }, (_, index) => ({
    path: `icons/item-${index}.png`, format: 'png', status: 'delivered', bytes: PNG.length, sha256,
  }))
  const overManifest = makeZip([
    ['manifest.json', Buffer.from(JSON.stringify({ kind: 'futureox-all-assets', version: 1, items: tooManyItems }))],
    ['icons/item-0.png', PNG],
  ], { method: 0 })
  assert.equal(reason(() => validateProductExport('assets-zip', overManifest)), 'bundle')
  const root = await mkdtemp(path.join(tmpdir(), 'product-asset-folder-'))
  try {
    const sibling = path.join(root, 'sentinel.txt')
    await writeFile(sibling, 'preserved')
    const files = readAssetExportFolder(nested)
    const name = await publishAssetExportFolder(root, 'Review-assets.zip', files)
    for (const [entry, bytes] of files) assert.deepEqual(await readFile(path.join(root, name, entry)), bytes)
    assert.deepEqual((await readdir(root)).sort(), [name, 'sentinel.txt'].sort())
    assert.equal(await readFile(sibling, 'utf8'), 'preserved')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('dialog names and destinations stay inside the chosen file and extension', async () => {
  assert.equal(exportDialogName('fd', '../outside.fd'), 'design.fd')
  assert.equal(exportDialogName('html-zip', 'https://evil.example/design-html.zip'), 'design-html.zip')
  assert.equal(exportDialogName('fd', '设计.fd'), '设计.fd')
  assert.equal(exportDialogName('html-zip', 'design.fd'), 'design-html.zip')
  assert.throws(() => normalizeExportChoice('fd', 'relative.fd'), error => error.reason === 'path')
  assert.throws(() => normalizeExportChoice('fd', '/tmp/notes.txt'), error => error.actual === '.txt' && error.reason === 'extension')
  const appended = normalizeExportChoice('html-zip', '/tmp/bundle')
  assert.equal(appended.appended, true)
  assert.equal(appended.basename, 'bundle.zip')
  for (const locale of ['zh-CN', 'en']) {
    assert.equal(desktopText[locale].rejectedDownload('.zip').includes('.fd'), false)
    assert.match(desktopText[locale].rejectedDownload('.zip'), /\.zip/)
    assert.match(desktopText[locale].rejectedDownload('.fd'), /\.fd/)
    assert.equal(desktopText[locale].rejectedDownload('.sh').includes('.fd'), false)
    assert.equal(desktopText[locale].productExportRejected('html-zip').includes('.fd'), false)
    assert.match(desktopText[locale].productExportRejected('fd'), /\.fd/)
  }
})

test('directory durability never turns a completed export into a failure', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'product-export-sync-'))
  const unreachable = (code) => async () => { throw Object.assign(new Error(code), { code }) }
  try {
    // Opening the directory is refused (network shares, restricted volumes).
    await syncExportDirectory(root, unreachable('EACCES'))
    // The handle opens but cannot be flushed or closed.
    await syncExportDirectory(root, async () => ({
      sync: async () => { throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' }) },
      close: async () => { throw Object.assign(new Error('EBADF'), { code: 'EBADF' }) },
    }))
    // A real directory still resolves without a handle leak.
    await syncExportDirectory(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('frame PDF sets validate every name, container, and entry before publishing one new folder', async () => {
  const body = '%PDF-1.7\n%test\n1 0 obj\n<< /Type /Catalog >>\nendobj\n'
  const pdf = Buffer.from(`${body}xref\n0 2\n0000000000 65535 f \n0000000015 00000 n \ntrailer\n<< /Root 1 0 R /Size 2 >>\nstartxref\n${body.length}\n%%EOF\n`)
  const entry = (filename, bytes = pdf) => ({ filename, bytes })
  assert.equal(reason(() => validateProductExport('pdf', PNG)), 'container')
  assert.equal(reason(() => validateProductExport('pdf', pdf, 20)), 'size')
  assert.equal(reason(() => validateProductExport('pdf', pdf.subarray(0, pdf.length - 6))), 'container')
  assert.equal(reason(() => validatePdfSet([entry('one.pdf'), entry('ONE.pdf')])), 'name')
  assert.equal(reason(() => validatePdfSet([entry('../one.pdf')])), 'name')
  assert.equal(reason(() => validatePdfSet([entry('NUL.pdf')])), 'name')
  assert.equal(reason(() => validatePdfSet([entry('one.pdf'), entry('two.pdf', PNG)])), 'container')
  assert.equal(reason(() => validatePdfSet(Array(MAX_PDF_SET_FILES + 1).fill(entry('one.pdf')))), 'entries')
  assert.equal(reason(() => validatePdfSet(Array(1))), 'name')
  const root = await mkdtemp(path.join(tmpdir(), 'product-pdf-set-'))
  try {
    const files = validatePdfSet([entry('设计.pdf'), entry('Design.pdf')])
    const first = await publishPdfSet(root, 'Review.pdf', files)
    const second = await publishPdfSet(root, 'Review.pdf', files)
    assert.notEqual(first, second)
    assert.deepEqual((await readdir(root)).sort(), [first, second].sort())
    for (const folder of [first, second]) {
      assert.deepEqual((await readdir(path.join(root, folder))).map(name => name.normalize('NFC')).sort(),
        ['Design.pdf', '设计.pdf'])
      for (const file of files) assert.deepEqual(await readFile(path.join(root, folder, file.filename)), pdf)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('frame PDF validator accepts a legal 9-digit startxref offset (>=100 MB)', () => {
  const offset = 100_000_000
  const tail = Buffer.from(`xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 1 >>\nstartxref\n${offset}\n%%EOF\n`)
  const bytes = Buffer.alloc(offset + tail.length, 0x20)
  bytes.write('%PDF-1.7\n', 0, 'latin1')
  tail.copy(bytes, offset)
  assert.deepEqual(validateProductExport('pdf', bytes), bytes)
})

test('publish writes the admitted bytes and refuses symlink or silent appended replacement', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'product-export-'))
  try {
    const bytes = makeFd('written')
    const target = await publishProductExport({ directory: root, basename: '设计.fd', appended: false }, bytes)
    assert.equal(target, path.join(await realpath(root), '设计.fd'))
    assert.deepEqual(await readFile(target), bytes)
    assert.deepEqual((await readdir(root)).filter(name => name.startsWith('.futureox-export-')), [])
    const replaced = makeFd('replaced')
    await publishProductExport({ directory: root, basename: '设计.fd', appended: false }, replaced)
    assert.deepEqual(await readFile(target), replaced)
    await assert.rejects(publishProductExport({ directory: root, basename: '设计.fd', appended: true }, bytes), error => error.reason === 'exists')
    assert.deepEqual(await readFile(target), replaced)
    const kept = path.join(root, 'kept.txt')
    await writeFile(kept, 'keep')
    await symlink(kept, path.join(root, 'link.fd'))
    await assert.rejects(publishProductExport({ directory: root, basename: 'link.fd', appended: false }, bytes), error => error.reason === 'path')
    assert.equal(await readFile(kept, 'utf8'), 'keep')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})


test('HTML ZIP admits fixed local vector paths and rejects unknown SVG content (#3216)', () => {
  const template = productEntries().find(([name]) => name === 'index.html')[1].toString()
  const wrap = markup => productZip({ html: template.replace('</main>', markup + '</main>') })
  const start = '<svg class="design-vector" viewBox="0 0 180 130" width="180" height="130" preserveAspectRatio="none" aria-hidden="true" focusable="false">'
  const path = '<path d="M0 0 L180 0 L180 130 Z" fill-rule="nonzero" fill="color(srgb 0 0.5 1)"/>'
  const vector = start + path + '</svg>'
  const gradient = start + '<defs><linearGradient id="shape-fill" color-interpolation="sRGB"><stop offset="0" stop-color="#111"/></linearGradient></defs>' +
    '<path d="M0 0 L20 0 Z" fill="url(#shape-fill)"/></svg>'
  const repeated = start + '<defs><linearGradient id="shape-fill" spreadMethod="repeat" color-interpolation="sRGB"><stop offset="0" stop-color="#111"/></linearGradient></defs>' +
    '<path d="M0 0 L20 0 Z" fill="url(#shape-fill)"/></svg>'
  for (const markup of [vector, gradient, repeated, start + '<image href="assets/image-1.png" x="0" y="0"/></svg>']) {
    const zip = wrap(markup)
    assert.deepEqual(validateProductExport('html-zip', zip), zip)
  }
  for (const markup of [
    vector.replace('design-vector', 'another-class'),
    vector.replace('focusable="false"', 'onload="invalid"'),
    vector.replace('<path', '<path style="invalid"'),
    vector.replace('fill-rule', 'fill'),
    start + '<foreignObject/></svg>',
    start + '<image href="https://example.invalid/picture.png"/></svg>',
    start + '<image href="assets/missing.png"/></svg>',
    start + '<path d="M0 0" fill="url(https://example.invalid)"/></svg>',
    repeated.replace('spreadMethod="repeat"', 'spreadMethod="arbitrary"'),
    repeated.replace('spreadMethod="repeat"', 'spreadMethod="repeat" onload="bad"'),
    start + vector + '</svg>', start + path, vector + '</svg>',
  ]) assert.equal(reason(() => validateProductExport('html-zip', wrap(markup))), 'bundle')
})

test('#4681 motion export product kinds validate GIF, APNG, SVG SMIL, and PNG sequence ZIP containers', () => {
  const gif = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;')
  assert.deepEqual(validateProductExport('motion-gif', gif), gif)
  assert.equal(reason(() => validateProductExport('motion-gif', Buffer.from('not-a-gif'))), 'container')

  assert.deepEqual(validateProductExport('motion-apng', PNG), PNG)
  assert.equal(reason(() => validateProductExport('motion-apng', Buffer.from('not-a-png'))), 'container')

  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="10" height="10"/></svg>')
  assert.deepEqual(validateProductExport('motion-svg', svg), svg)
  assert.equal(reason(() => validateProductExport('motion-svg', Buffer.from('<svg><script>alert(1)</script></svg>'))), 'container')
  assert.equal(reason(() => validateProductExport('motion-svg', Buffer.from('<!DOCTYPE svg><svg></svg>'))), 'container')

  const manifest = Buffer.from(JSON.stringify({ name: 'Demo', fps: 24, frameCount: 2, durationMs: 83 }))
  const validPngZip = makeZip([
    ['frame_0001.png', PNG],
    ['frame_0002.png', PNG],
    ['manifest.json', manifest],
  ])
  assert.deepEqual(validateProductExport('motion-png-zip', validPngZip), validPngZip)

  const badZipExtra = makeZip([
    ['frame_0001.png', PNG],
    ['payload.exe', Buffer.from('MZ')],
    ['manifest.json', manifest],
  ])
  assert.equal(reason(() => validateProductExport('motion-png-zip', badZipExtra)), 'entries')

  const badZipCount = makeZip([
    ['frame_0001.png', PNG],
    ['manifest.json', manifest],
  ])
  assert.equal(reason(() => validateProductExport('motion-png-zip', badZipCount)), 'entries')

  for (const locale of ['en', 'zh-CN']) {
    for (const kind of ['motion-gif', 'motion-apng', 'motion-svg', 'motion-png-zip']) {
      assert.ok(desktopText[locale].productExportRejected(kind).length > 5)
    }
  }
})
