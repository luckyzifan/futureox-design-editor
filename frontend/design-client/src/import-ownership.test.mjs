import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { ImportOwner, importStep } from './import-ownership.ts'
import { recordLocalError, localDiagnostics } from './local-diagnostics.ts'
import { isPreparedDocument } from './prepared-document.ts'

function deferred() {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const editor = () => ({ sessionGeneration: 1, state: { doc: { id: 'same-document' } } })
test('completed same-canvas imports detach their subscription without aborting the next import', () => {
  const current = editor(), listeners = new Set()
  current.subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener) }
  const owner = new ImportOwner(), first = owner.begin(current)
  first.finish(); assert.equal(listeners.size, 0)
  const next = owner.begin(current)
  first.finish(); assert.equal(next.signal.aborted, false); assert.equal(listeners.size, 1)
  next.finish(); assert.equal(listeners.size, 0)
})

for (const stage of ['file read', 'font digest', 'library verification']) {
  test(`same-ID reopening fences a delayed ${stage}`, async () => {
    const current = editor(), owner = new ImportOwner(), request = owner.begin(current), response = deferred()
    const result = importStep(request, () => response.promise)
    current.sessionGeneration++
    response.resolve('old result')
    await assert.rejects(result, /导入请求已过期/)
    assert.equal(request.isCurrent(), false)
  })
}

test('the latest import invocation wins even when an older read completes first', async () => {
  const current = editor(), owner = new ImportOwner(), a = deferred(), b = deferred()
  const first = importStep(owner.begin(current), () => a.promise)
  const next = importStep(owner.begin(current), () => b.promise)
  a.resolve('A')
  await assert.rejects(first, /导入请求已过期/)
  b.resolve('B')
  assert.equal(await next, 'B')
})

test('cancel, another document choice, and unmount retire pending import work', async () => {
  for (const end of [owner => owner.invalidate(), owner => owner.dispose()]) {
    const current = editor(), owner = new ImportOwner(), request = owner.begin(current), response = deferred()
    const result = importStep(request, () => response.promise)
    end(owner)
    assert.equal(request.signal.aborted, true)
    response.resolve('retired')
    await assert.rejects(result, /导入请求已过期/)
    let calls = 0
    await assert.rejects(importStep(request, async () => { calls++; return 'never' }), /导入请求已过期/)
    assert.equal(calls, 0)
    owner.activate()
    assert.equal(request.isLatest(), false)
    assert.equal(await importStep(owner.begin(current), async () => 'new'), 'new')
  }
})

test('the final synchronous mutation fence covers replacement after an awaited helper result', async () => {
  const current = editor(), owner = new ImportOwner(), request = owner.begin(current)
  assert.equal(await importStep(request, async () => 'ready'), 'ready')
  current.sessionGeneration++
  assert.throws(() => request.assertCurrent(), /导入请求已过期/)
})

test('own adoption advances the session but only current request may publish its compatibility report', () => {
  const current = editor(), owner = new ImportOwner(), request = owner.begin(current)
  current.sessionGeneration++
  current.state.doc.id = 'imported-unique-id'
  assert.equal(request.isCurrent(), false)
  assert.equal(request.isLatest(), true)
  owner.invalidate()
  assert.equal(request.isLatest(), false)
})

test('direct workspace navigation aborts owned work while preserving report-generation fencing', () => {
  const current = editor(), listeners = new Set()
  current.subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener) }
  const owner = new ImportOwner(), request = owner.begin(current)
  for (const listener of listeners) listener()
  assert.equal(request.signal.aborted, false)
  current.sessionGeneration++
  for (const listener of listeners) listener()
  assert.equal(request.signal.aborted, true)
  assert.equal(request.isCurrent(), false)
  assert.equal(request.isLatest(), true)
  assert.equal(listeners.size, 0)
})

test('production imports capture ownership before read/hash/verify and wire cancellation', () => {
  const read = file => readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  const font = read('./TextStylePanel.tsx'), fontImport = read('./font-file-import.ts'), library = read('./SketchLibrariesManager.tsx'), operations = read('./sketch-library-operations.ts'), app = read('./App.tsx')
  assert.match(font, /const request = imports\.begin\(editor\)/)
  assert.match(fontImport, /importStep\(request, \(\) => file\.arrayBuffer\(\)\)/)
  assert.match(fontImport, /importStep\(request, \(\) => crypto\.subtle\.digest/)
  const fontHandler = font.slice(font.indexOf('  const importFontFiles = async'), font.indexOf('  const hint = (text: string)'))
  const parseCall = fontHandler.indexOf('await parseImportedFontFiles(list, request, locale)')
  const fence = fontHandler.indexOf('request.assertCurrent()')
  const mutation = fontHandler.indexOf('installAndApplyImportedFonts(editor, ids, faces,')
  assert.ok(parseCall >= 0 && fence > parseCall && mutation > fence, 'font import must fence its final helper mutation after parsing/digest')
  assert.doesNotMatch(fontHandler.slice(fence, mutation), /\bawait\b/, 'font mutation must follow its ownership fence synchronously')
  assert.match(fontImport, /applySelectionFont\(\s*editor,\s*ids,\s*primary\.id,\s*\{\s*matchSourceFonts:\s*true,\s*detachSharedStyle:\s*options\.detachSharedStyle/)
  assert.match(library, /const request = imports\.begin\(editor\)[\s\S]*importSketchLibraryFile\(editor, file, locale, request,/)
  assert.match(operations, /importStep\(activeRequest, \(\) => file\.text\(\)\)/)
  assert.match(operations, /importStep\(activeRequest, \(\) => verifyLibrary\(JSON\.parse\(source\)\)\)/)
  assert.match(operations, /activeRequest\.assertCurrent\(\)\s+const result\s*=\s*editor\.change\('安装组件库'/)
  assert.match(operations, /activeRequest\.isCurrent\(\) &&\s+editor\.authoredDocument\.designSystem\?\.libraries\[pkg\.id\]\?\.digest === pkg\.digest\) \{\s*registerLibrarySource/)
  for (const source of [font, library]) {
    assert.match(source, /return \(\) => imports\.dispose\(\)/)
    assert.match(source, /input\?\.addEventListener\('cancel', onCancel\)/)
    assert.match(source, /input\?\.removeEventListener\('cancel', onCancel\)/)
  }
  const input = app.slice(app.indexOf('  async function importDesignFile('), app.indexOf('  const switchLifetime'))
  assert.ok(input.indexOf('const request = fileImports.begin(editor)') < input.indexOf('readDesignFile(f, request.signal, diagnostic)'))
  // The accept list is a template literal: the fixed suffixes come first and
  // the raster formats are appended from RASTER_FILE_ACCEPT.
  const accepted = app.match(/accept={`([^`]*\.sketch[^`]*)\$\{RASTER_FILE_ACCEPT\}`}/)
  assert.ok(accepted, 'design input must advertise Sketch and other import formats')
  for (const format of ['.fd', '.json', '.svg', '.fig', '.sketch', '.pdf']) assert.ok(accepted[1].split(',').includes(format), format)
  assert.match(input, /switchDocument\(document, undefined, true, request, showImportedCanvas\)/)
  assert.match(input, /request\.isLatest\(\) && editor\.state\.doc\.id === document\.id/)
  // A prepared document is adopted before its first frame; the home view only
  // leaves while that adoption is still the latest request.
  assert.match(app, /desktopSession\.replace\(input, adoption\.isCurrent, isPreparedDocument\(input\) \? \(\) => \{\s+if \(adoption\.isLatest\(\) && editor\.state\.doc\.id === input\.id\) \{[\s\S]*?onAdopted\?\.\(\)\s+setShowHome\(false\)\s+\}\s+\} : undefined\)/)
  // A tab close has its own branch; a window close retires the owned import
  // unless a large document or a source copy keeps the editor busy.
  const closeHandler = app.slice(app.indexOf('desktop?.onCloseRequested(({ requestId, intent }) => {'))
  const closeGuard = closeHandler.indexOf('if (largeDocument || source) return')
  assert.ok(closeGuard >= 0 && closeHandler.indexOf('fileImports.invalidate()') > closeGuard, 'a close request must keep the owned import while a large document or a source copy is open, and retire it otherwise')
  assert.match(app, /switchLifetime\.current\+\+\s+switchGate\.current = null\s+fileImports\.dispose\(\)/)
  assert.match(app, /fileImports\.invalidate\(\); setMenu\(false\); setShowCatalog\(true\)/)
  assert.match(app, /fileImports\.invalidate\(\); setShowCatalog\(false\)/)
})

// Execute the production switch and cleanup callbacks, without importing App/React,
// WASM, a DOM or renderer. Storage doubles expose only the asynchronous boundaries.
function switchHarness() {
  const source = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  const header = '  async function switchDocument(\n    input: DesignDocument | PreparedDocument,\n    record?: LocalRecord,\n    preserveCurrent = true,\n    request?: ImportRequest,\n    onAdopted?: () => void,\n  ) {'
  const end = '\n  async function trashLocalFile('
  assert.equal(source.split(header).length, 2, 'switchDocument signature changed; review extraction')
  assert.equal(source.split(end).length, 2, 'switchDocument boundary changed; review extraction')
  const start = source.indexOf(header), stop = source.indexOf(end, start)
  assert.ok(stop > start)
  const callback = source.slice(start, stop).replace(header, 'async function switchDocument(input, record, preserveCurrent = true, request, onAdopted) {')
  const lifecycle = source.match(/  useEffect\(\(\) => \{\n    switchLifetime\.current\+\+[\s\S]*?\n  \}, \[fileImports\]\)/g)
  assert.equal(lifecycle?.length, 1, 'import lifecycle callback missing or ambiguous')
  const current = editor(), fileImports = new ImportOwner(), changes = [], notices = [], diagnostics = []
  current.state.version = 0
  current.settleOwnedPropertyPreview = reason => { assert.equal(reason, 'navigation'); return true }
  current.notify = message => notices.push(message)
  current.load = prepared => { current.state = { doc: prepared.snapshot(), version: 0 }; current.sessionGeneration++; return true }
  let cleanup
  const context = vm.createContext({
    editor: current, fileImports, desktopSession: undefined, source: undefined, ready: true,
    // The production guard decides between an authored and a prepared document.
    isPreparedDocument,
    beginEditorAction: () => ({ result() {}, finish() {} }),
    CanvasAction: { import: 'import' }, ActionSource: { lifecycle: 'lifecycle' },
    ActionOutcome: { cancelled: 'cancelled', observed: 'observed', rejected: 'rejected' },
    ActionReason: { unobserved: 'unobserved', validation: 'validation' },
    recordLocalError: (...args) => {
      diagnostics.push(args)
      return recordLocalError(...args)
    },
    switchLifetime: { current: 0 }, switchGate: { current: null }, enteredCanvas: { current: false },
    useEffect: setup => { cleanup = setup() },
    commitPendingEdits: () => true, cancelPendingOperations: () => {}, hasPendingEdits: () => false,
    initializePicking: async () => {}, ensureKernelLayoutEngine: async () => {}, localOpen: async () => null,
    prepareDocument: document => ({ snapshot: () => document }),
    localSave: async document => ({ document, revision: 1 }), localSelect: async () => {},
    saver: { save: async () => {}, open: () => {} },
    uid: () => 'backup-id', copyName: name => name,
    ...Object.fromEntries(['setSwitching', 'setRemoteId', 'setRevision', 'setMenu', 'setLocalFiles', 'setShowHome', 'setHomeOpenedSession', 'setReady']
      .map(name => [name, value => changes.push([name, value])])),
  })
  const setup = () => vm.runInContext(lifecycle[0], context)
  setup()
  const switchDocument = vm.runInContext(`${callback}\nswitchDocument`, context)
  return { context, current, fileImports, changes, notices, diagnostics, switchDocument, setup, cleanup: () => cleanup() }
}

test('rejected preview settlement leaves the existing request and document untouched', async () => {
  const h = switchHarness(), currentDocument = h.current.state.doc
  const existing = h.fileImports.begin(h.current), calls = []
  h.current.settleOwnedPropertyPreview = reason => { calls.push(['settle', reason]); return false }
  for (const name of ['commitPendingEdits', 'cancelPendingOperations', 'initializePicking', 'ensureKernelLayoutEngine', 'localOpen', 'prepareDocument', 'localSave', 'localSelect'])
    h.context[name] = () => { assert.fail(`${name} must not run after rejected settlement`) }
  h.current.load = () => { assert.fail('adoption must not run after rejected settlement') }
  assert.equal(await h.switchDocument({ id: 'rejected' }, undefined, false), false)
  assert.deepEqual(calls, [['settle', 'navigation']])
  assert.equal(existing.isCurrent(), true, 'failed settlement must not begin another import')
  assert.equal(h.current.state.doc, currentDocument)
  assert.equal(h.current.sessionGeneration, 1)
  assert.equal(h.context.switchGate.current, null)
  assert.deepEqual(h.changes, [])
  assert.deepEqual(h.notices, [])
  assert.deepEqual(h.diagnostics, [])
})

for (const invalidate of ['new selection', 'same-ID reopening']) {
  test(`settlement reentry fences an import retired by ${invalidate} before preparation or storage`, async () => {
    const h = switchHarness(), currentDocument = h.current.state.doc
    const request = h.fileImports.begin(h.current), calls = []
    h.current.settleOwnedPropertyPreview = reason => {
      calls.push(['settle', reason])
      if (invalidate === 'new selection') h.fileImports.invalidate()
      else h.current.sessionGeneration++
      return true
    }
    for (const name of ['cancelPendingOperations', 'initializePicking', 'ensureKernelLayoutEngine', 'localOpen', 'prepareDocument', 'localSave', 'localSelect'])
      h.context[name] = () => { assert.fail(`${name} must not run after settlement retires ownership`) }
    h.current.load = () => { assert.fail('adoption must not run after settlement retires ownership') }
    assert.equal(await h.switchDocument({ id: 'retired' }, undefined, false, request), false)
    assert.deepEqual(calls, [['settle', 'navigation']])
    assert.equal(request.isCurrent(), false)
    assert.equal(h.current.state.doc, currentDocument)
    assert.equal(h.context.switchGate.current, null)
    assert.deepEqual(h.changes, [])
    assert.deepEqual(h.notices, [])
    assert.deepEqual(h.diagnostics, [])
  })
}

test('an already retired import cannot settle a preview owned by the current session', async () => {
  const h = switchHarness(), request = h.fileImports.begin(h.current)
  h.fileImports.invalidate()
  h.current.settleOwnedPropertyPreview = () => { assert.fail('a retired request must not settle the current preview') }
  assert.equal(await h.switchDocument({ id: 'retired' }, undefined, false, request), false)
  assert.deepEqual(h.changes, [])
  assert.deepEqual(h.diagnostics, [])
})

for (const invalidate of ['new selection', 'same-ID reopening']) {
  test(`the actual switch catch suppresses an old storage failure after ${invalidate}`, async () => {
    const h = switchHarness(), entered = deferred(), storage = deferred()
    h.context.localSave = () => { entered.resolve(); return storage.promise }
    const request = h.fileImports.begin(h.current)
    const pending = h.switchDocument({ id: 'imported' }, undefined, false, request)
    await Promise.race([entered.promise, pending.then(() => { throw new Error('switch callback returned before expected storage boundary') })])
    if (invalidate === 'new selection') h.fileImports.invalidate()
    else h.current.sessionGeneration++
    const failure = new Error('old storage failure')
    storage.reject(failure)
    assert.equal(await pending, false)
    assert.deepEqual(h.diagnostics, [['workspace', failure, 'STORAGE_ERROR']])
    assert.equal(localDiagnostics.snapshot().records.at(-1).code, 'STORAGE_ERROR')
    assert.deepEqual(h.notices, [])
    assert.equal(h.current.state.doc.id, 'same-document')
    assert.equal(h.context.switchGate.current, null)
    assert.deepEqual(h.changes.at(-1), ['setSwitching', false])
  })
}

test('the actual switch catch still reports a current post-adoption localSelect failure', async () => {
  const h = switchHarness()
  const failure = new Error('current selection write failed')
  h.context.localSelect = async () => { throw failure }
  assert.equal(await h.switchDocument({ id: 'imported' }, undefined, false, h.fileImports.begin(h.current)), false)
  assert.equal(h.current.state.doc.id, 'imported')
  assert.deepEqual(h.notices, ['Error: current selection write failed'])
  assert.deepEqual(h.diagnostics, [['workspace', failure, 'STORAGE_ERROR']])
  assert.equal(localDiagnostics.snapshot().records.at(-1).component, 'workspace')
})

test('actual cleanup fences old finally and catch from a remounted replacement operation', async () => {
  const h = switchHarness(), enteredA = deferred(), enteredB = deferred(), storageA = deferred(), storageB = deferred()
  h.context.localSave = document => {
    if (document.id === 'A') { enteredA.resolve(); return storageA.promise }
    enteredB.resolve(); return storageB.promise
  }
  const a = h.switchDocument({ id: 'A' }, undefined, false, h.fileImports.begin(h.current))
  await Promise.race([enteredA.promise, a.then(() => { throw new Error('first switch returned before expected storage boundary') })])
  h.cleanup()
  h.setup()
  const b = h.switchDocument({ id: 'B' }, undefined, false, h.fileImports.begin(h.current))
  await Promise.race([enteredB.promise, b.then(() => { throw new Error('new switch returned before expected storage boundary') })])
  const operationB = h.context.switchGate.current
  const failure = new Error('unmounted storage failure')
  storageA.reject(failure)
  assert.equal(await a, false)
  assert.deepEqual(h.diagnostics, [['workspace', failure, 'STORAGE_ERROR']])
  assert.equal(h.context.switchGate.current, operationB)
  assert.deepEqual(h.notices, [])
  assert.deepEqual(h.changes, [['setSwitching', true], ['setSwitching', true]])
  storageB.resolve({ document: { id: 'B' }, revision: 1 })
  assert.equal(await b, true)
  assert.equal(h.current.state.doc.id, 'B')
  assert.equal(h.context.switchGate.current, null)
  assert.deepEqual(h.changes.at(-1), ['setSwitching', false])
})

test('a busy rejected direct switch does not retire the already accepted request', async () => {
  const h = switchHarness(), entered = deferred(), storage = deferred()
  h.context.localSave = () => { entered.resolve(); return storage.promise }
  const first = h.switchDocument({ id: 'accepted' }, undefined, false)
  await Promise.race([entered.promise, first.then(() => { throw new Error('switch returned before expected storage boundary') })])
  assert.equal(await h.switchDocument({ id: 'rejected' }, undefined, false), false)
  storage.resolve({ document: { id: 'accepted' }, revision: 1 })
  assert.equal(await first, true)
  assert.equal(h.current.state.doc.id, 'accepted')
})

test('actual native cancel effects invalidate ownership and detach from replaced input refs', () => {
  for (const name of ['App.tsx', 'TextStylePanel.tsx', 'SketchLibrariesManager.tsx']) {
    const source = readFileSync(new URL(name, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    const match = source.match(/  useEffect\(\(\) => \{\n    const input = (?:file|picker)\.current\n    const onCancel = \(\) => (?:\{ )?(?:fileImports|imports)\.invalidate\(\)[\s\S]*?\n  \}(?:, \[imports\])?\)/g)
    assert.equal(match?.length, 1, `${name} native cancel effect changed`)
    const owner = new ImportOwner(), current = editor(), inputA = new EventTarget(), inputB = new EventTarget()
    const file = { current: inputA }
    let cleanup
    const context = vm.createContext({ file, picker: file, setBusy: () => {}, imports: owner, fileImports: owner, useEffect: setup => { cleanup = setup() } })
    vm.runInContext(match[0], context)
    const first = owner.begin(current)
    inputA.dispatchEvent(new Event('cancel'))
    assert.equal(first.isCurrent(), false)
    cleanup()
    file.current = inputB
    vm.runInContext(match[0], context)
    const next = owner.begin(current)
    inputA.dispatchEvent(new Event('cancel'))
    assert.equal(next.isCurrent(), true)
    inputB.dispatchEvent(new Event('cancel'))
    assert.equal(next.isCurrent(), false)
    cleanup()
  }
})
