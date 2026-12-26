// @vitest-environment jsdom
// Issue #6041 Sketch alignment regressions: Document Settings General and
// per-document Libraries tabs, official new Text Style defaults, Set as
// Thumbnail consumption/preview export, File library commands, component
// update Before/After dialog, global Replace Library targets, and Assets View
// creation for styles and templates. jsdom DOM + real Editor/WASM contracts;
// no live Electron window or GPU is exercised here.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { unzipSync, strFromU8 } from 'fflate'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ColorPanel } from './ColorPanel'
import { SketchDocumentLibraries } from './SketchDocumentSettingsPanels'
import { Editor } from './engine'
import { ExportOwner } from './export-ownership'
import { insertInstance } from './components'
import { emptySystem, installLibrary, publishLibrary, type LibraryPackage } from './design-system'
import { blank, defaultTextStyle, node, paint, validateDocument } from './model'
import { interfacePreference } from './interface-preference'
import { addCurrentDocumentAsLibrary, enableCurrentDocumentLibrary } from './sketch-library-operations'
import {
  applyRegisteredSketchLibraries,
  registerSketchLibrary,
  resetSketchLibraryRegistry,
  sketchLibraryRecord,
} from './sketch-library-registry'
import { setSketchDocumentLibraryDisabledInDraft, sketchDocumentType, setSketchDocumentType } from './sketch-document-settings'
import { createSketchTextStyle } from './sketch-text-style'
import { applyAssetTextStyle, type Typography } from './sketch-shared-style'
import { documentThumbnailId, toggleSketchThumbnail } from './sketch-thumbnail'
import { homeArtboardTarget } from './home-artboard-preview'
import { SketchLibrariesManager } from './SketchLibrariesManager'
import { SketchLibraryUpdateDialog } from './SketchLibraryUpdateDialog'
import { SketchLibraryUpdateNotice } from './SketchLibraryUpdateNotice'
import { availableSketchLibraryUpdates, buildSketchLibraryUpdatePackage, sketchLibraryChanges } from './sketch-library-updates'
import { LibraryPreview, SketchLibraryReplacement } from './SketchLibraryReplacement'
import {
  previewLibraryResources,
  replaceLibraryInstances,
  replaceSingleLibraryWithPackage,
} from './sketch-library-replacement'
import { SketchComponentsView } from './SketchComponentsView'
import { buildAppMenuBarModel } from './app-menu-bar'
import { export_sketch_json } from './generated/design-kernel/design_kernel'

const editors: Editor[] = []
let root: Root | undefined
let host: HTMLDivElement | undefined

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  localStorage.clear()
  resetSketchLibraryRegistry()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  const current = root
  if (current) await act(async () => current.unmount())
  root = undefined
  host?.remove()
  host = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  resetSketchLibraryRegistry()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function makeEditor(doc = blank('Issue 6041')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function render(element: React.ReactNode) {
  await act(async () => { root!.render(element) })
  await act(async () => { await Promise.resolve() })
}

async function setValue(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
  await act(async () => {
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

function baseLibraryDoc(name: string, id: string) {
  const doc = blank(name)
  doc.id = id
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  const card = node('frame', 0, 0, 100, 40)
  card.name = 'Card'
  card.component = { variants: {}, properties: {} }
  card.fills = [paint('#ff0000')]
  doc.nodes[card.id] = card
  doc.pages[0].children = [card.id]
  doc.designSystem.styles.body = {
    name: 'Body',
    kind: 'paint',
    value: [paint('#00aa00')],
  }
  return { doc, cardId: card.id }
}

async function makePackage(name: string, id: string, version = 1) {
  const source = baseLibraryDoc(name, id)
  const pkg = await publishLibrary(source.doc, version, true)
  return { ...source, pkg }
}

function pngSignature(bytes: Uint8Array) {
  return bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
}

describe('#6041 Document Settings General and Document Libraries', () => {
  test('Document Settings exposes General and per-document Libraries tabs with rename and document type', async () => {
    const doc = blank('Old Name')
    doc.schemaVersion = 4
    const editor = makeEditor(doc)
    await render(<ColorPanel editor={editor} onClose={() => {}} exports={new ExportOwner()} initialTab="general" />)
    const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].map(tab => tab.textContent)
    expect(tabs).toEqual(['通用', '色彩与 HDR', '字体', '组件库'])
    const nameInput = document.querySelector<HTMLInputElement>('[data-testid="document-settings-name"]')!
    await setValue(nameInput, 'Renamed Document')
    await act(async () => { document.querySelector<HTMLButtonElement>('form button[type="submit"]')!.click() })
    expect(editor.state.doc.name).toBe('Renamed Document')
    expect(editor.canUndo).toBe(true)
    await act(async () => { editor.undo() })
    expect(editor.state.doc.name).toBe('Old Name')

    await act(async () => { document.querySelector<HTMLInputElement>('[data-testid="document-settings-type-template"]')!.click() })
    expect(sketchDocumentType(editor.state.doc)).toBe('template')
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
    await act(async () => { document.querySelector<HTMLInputElement>('[data-testid="document-settings-type-library"]')!.click() })
    expect(sketchDocumentType(editor.state.doc)).toBe('library')
    expect(setSketchDocumentType(editor, 'standard')).toBe(true)
    expect(sketchDocumentType(editor.state.doc)).toBe('standard')

    await render(<ColorPanel key="libraries" editor={editor} onClose={() => {}} exports={new ExportOwner()} initialTab="libraries" />)
    expect(document.querySelector('[data-testid="document-libraries-panel"]')).not.toBeNull()
    expect(document.body.textContent).toContain('添加本地组件库…')
  })

  test('Document Libraries enables and disables a registered library per document and remembers the override', async () => {
    const { pkg } = await makePackage('Doc Kit', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
    registerSketchLibrary({ id: pkg.id, name: pkg.name, version: pkg.version, digest: pkg.digest, package: pkg, enabled: false })
    const editor = makeEditor()
    await render(<SketchDocumentLibraries editor={editor} />)
    const checkbox = host!.querySelector<HTMLInputElement>('input[aria-label*="Doc Kit"]')!
    expect(checkbox.checked).toBe(false)
    await act(async () => { checkbox.click() })
    expect(editor.authoredDocument.designSystem?.libraries[pkg.id]?.digest).toBe(pkg.digest)
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
    const checked = host!.querySelector<HTMLInputElement>('input[aria-label*="Doc Kit"]')!
    expect(checked.checked).toBe(true)
    await act(async () => { checked.click() })
    expect(editor.authoredDocument.designSystem?.libraries[pkg.id]).toBeUndefined()
    // The explicit document-level disable survives global auto-install.
    const reenabled = registerSketchLibrary({ id: pkg.id, name: pkg.name, version: pkg.version, digest: pkg.digest, package: pkg, enabled: true })
    expect(reenabled.enabled).toBe(true)
    expect(applyRegisteredSketchLibraries(editor)).toBe(0)
    expect(editor.authoredDocument.designSystem?.libraries[pkg.id]).toBeUndefined()
  })

  test('File > Add as Library marks the document as a Library and registers its local package', async () => {
    const source = baseLibraryDoc('My Kit', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
    const editor = makeEditor(source.doc)
    await act(async () => { expect(await addCurrentDocumentAsLibrary(editor, 'en')).toBe(true) })
    expect(sketchDocumentType(editor.authoredDocument)).toBe('library')
    const record = sketchLibraryRecord(source.doc.id)
    expect(record).toMatchObject({ id: source.doc.id, name: 'My Kit', enabled: true })
    expect(record?.packageJson).toBeTruthy()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()

    const standard = makeEditor(blank('Regular'))
    await act(async () => { expect(await enableCurrentDocumentLibrary(standard, 'en')).toBe(false) })
    expect(sketchDocumentType(standard.authoredDocument)).toBe('standard')

    const openLibrary = baseLibraryDoc('Open Library', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')
    const openEditor = makeEditor(openLibrary.doc)
    setSketchDocumentType(openEditor, 'library')
    await act(async () => { expect(await enableCurrentDocumentLibrary(openEditor, 'en')).toBe(true) })
    expect(sketchLibraryRecord(openLibrary.doc.id)).toMatchObject({ id: openLibrary.doc.id, enabled: true })
  })
})

describe('#6041 Text Style defaults, thumbnail, menus, updates, replacement, and assets creation', () => {
  test('new Text Styles exclude Color and Alignment by default while existing flags are preserved', async () => {
    const doc = blank('Text defaults')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    const source = node('text', 0, 0, 140, 24)
    source.text = 'Source'
    source.fontSize = 20
    source.textStyle = { ...defaultTextStyle(), align: 'center' }
    source.fills = [paint('#cc2233')]
    doc.nodes[source.id] = source
    doc.pages[0].children = [source.id]
    const editor = makeEditor(doc)
    editor.select([source.id])
    const id = createSketchTextStyle(editor, 'Body')!
    const style = editor.authoredDocument.designSystem!.styles[id].value as Typography
    expect(style.includeColor).toBe(false)
    expect(style.includeAlignment).toBe(false)
    expect(style.color).toBe('#cc2233')
    expect(style.align).toBe('center')

    const target = node('text', 0, 40, 140, 24)
    target.text = 'Target'
    target.fontSize = 12
    target.textStyle = { ...defaultTextStyle(), align: 'end' }
    target.fills = [paint('#1122ff')]
    editor.change('Add target', draft => {
      draft.nodes[target.id] = target
      draft.pages[0].children.push(target.id)
      applyAssetTextStyle(draft, draft.nodes[target.id], id, draft.designSystem!.styles[id].value as Typography)
      draft.nodes[target.id].styleRefs = { textStyle: id }
    })
    expect(editor.authoredDocument.nodes[target.id].fills[0].color).toBe('#1122ff')
    expect(editor.authoredDocument.nodes[target.id].textStyle?.align).toBe('end')
    expect(editor.authoredDocument.nodes[target.id].fontSize).toBe(20)
  })

  test('Set as Thumbnail drives Home target, library previews, and Sketch previews/preview.png export', async () => {
    const doc = blank('Thumbnails')
    doc.schemaVersion = 38
    const first = node('frame', 0, 0, 200, 200)
    first.name = 'First'
    first.fills = [paint('#336699')]
    const secondPage = { id: crypto.randomUUID(), name: 'Page 2', children: [] as string[], background: '#ffffff' }
    const thumb = node('frame', 10, 10, 120, 120)
    thumb.name = 'Thumbnail'
    thumb.fills = [paint('#e11d48')]
    doc.nodes[first.id] = first
    doc.nodes[thumb.id] = thumb
    doc.pages[0].children = [first.id]
    doc.pages.push(secondPage)
    secondPage.children = [thumb.id]
    const editor = makeEditor(doc)
    editor.switchPage(secondPage.id)
    editor.select([thumb.id])
    expect(toggleSketchThumbnail(editor)).toBe(true)
    expect(documentThumbnailId(editor.authoredDocument)).toBe(thumb.id)
    expect(homeArtboardTarget(editor.authoredDocument)).toMatchObject({ pageId: secondPage.id, nodeId: thumb.id, width: 120, height: 120 })
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()

    const pkg = await publishLibrary(editor.authoredDocument, 1, true)
    expect(pkg.document.nodes[thumb.id]).toBeTruthy()
    expect(documentThumbnailId(pkg.document)).toBe(thumb.id)
    registerSketchLibrary({ id: pkg.id, name: pkg.name, version: pkg.version, digest: pkg.digest, package: pkg, enabled: false })
    await render(<SketchLibrariesManager editor={editor} />)
    expect(host!.querySelector(`[data-testid="sketch-library-thumbnail-${pkg.id}"]`)).not.toBeNull()

    const bytes = new Uint8Array(export_sketch_json(JSON.stringify(editor.state.doc)))
    const zip = unzipSync(bytes)
    expect(zip['previews/preview.png']).toBeTruthy()
    expect(pngSignature(zip['previews/preview.png'])).toBe(true)
    const exportedDocument = JSON.parse(strFromU8(zip['document.json']))
    expect(exportedDocument.thumbnailNodeId).toBeUndefined()
    expect(JSON.stringify(exportedDocument)).not.toContain('thumbnailNodeId')
  })

  test('in-app File/Edit menu exposes Add as Library, Enable Library, and Replace Library for Selected Items', () => {
    const model = buildAppMenuBarModel('sketch')
    const file = model.find(menu => menu.id === 'file')!
    const fileCommands = file.items.flatMap(item => item.type === 'command' ? [item.command] : [])
    expect(fileCommands).toContain('sketch-add-as-library')
    expect(fileCommands).toContain('sketch-enable-library')
    const edit = model.find(menu => menu.id === 'edit')!
    const editCommands = edit.items.flatMap(item => item.type === 'command' ? [item.command] : [])
    expect(editCommands).toContain('sketch-replace-selected-library')
    expect(editCommands).toContain('sketch-replace-library')
  })

  test('library update dialog shows per-resource checkboxes with Before/After previews and applies only checked changes', async () => {
    const source = baseLibraryDoc('Update Kit', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')
    const oldPkg = await publishLibrary(source.doc, 1, true)
    const nextDoc = structuredClone(source.doc)
    nextDoc.nodes[source.cardId].fills = [paint('#0000ff')]
    nextDoc.designSystem!.styles.body = { name: 'Body', kind: 'paint', value: [paint('#00ff00')] }
    const badge = node('frame', 0, 120, 80, 24)
    badge.name = 'Badge'
    badge.component = { variants: {}, properties: {} }
    nextDoc.nodes[badge.id] = badge
    nextDoc.pages[0].children.push(badge.id)
    const newPkg = await publishLibrary(nextDoc, 2, true)
    const changes = sketchLibraryChanges(oldPkg.document, newPkg.document)
    expect(changes.map(change => `${change.kind}:${change.name}:${change.status}`)).toEqual(
      expect.arrayContaining(['component:Card:changed', 'component:Badge:added', 'style:Body:changed']),
    )
    const onApply = vi.fn()
    await render(<SketchLibraryUpdateDialog previous={oldPkg.document} next={newPkg} locale="en" onCancel={() => {}} onApply={onApply} />)
    const dialog = document.body.querySelector<HTMLElement>('[data-testid="sketch-library-update-dialog"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.querySelector('[data-testid="library-update-before"]')?.textContent).toContain('Before')
    expect(dialog.querySelector('[data-testid="library-update-after"]')?.textContent).toContain('After')
    const row = dialog.querySelectorAll<HTMLElement>('.sketch-library-update-row')[1]
    await act(async () => { row.querySelector('strong')!.click() })
    expect(row.dataset.active).toBe('true')
    expect(row.querySelector('input')?.checked).toBe(true)
    const cardCheckbox = dialog.querySelector<HTMLInputElement>('input[aria-label="Update Card"]')!
    expect(cardCheckbox.checked).toBe(true)
    await act(async () => { cardCheckbox.click() })
    await act(async () => {
      [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Update Components')!.click()
    })
    await vi.waitFor(() => expect(onApply).toHaveBeenCalledTimes(1))
    const applied = onApply.mock.calls[0][0] as LibraryPackage
    expect(applied.version).toBe(newPkg.version)
    const appliedCardId = Object.keys(applied.document.nodes).find(id => applied.document.nodes[id].name === 'Card')!
    expect(applied.document.nodes[appliedCardId].fills[0].color).toBe('#ff0000')
    expect(Object.values(applied.document.nodes).some(node => node.name === 'Badge')).toBe(true)
    const appliedStyle = Object.values(applied.document.designSystem!.styles).find(style => style.name === 'Body')!
    expect((appliedStyle.value as { color: string }[])[0].color).toBe('#00ff00')
    expect(() => validateDocument(applied.document)).not.toThrow()

    const onlyBadge = await buildSketchLibraryUpdatePackage(oldPkg.document, newPkg, new Set([changes.find(c => c.name === 'Badge')!.key]))
    expect(onlyBadge.document.nodes[source.cardId].fills[0].color).toBe('#ff0000')
    expect((onlyBadge.document.designSystem!.styles.body.value as { color: string }[])[0].color).toBe('#00aa00')
  })

  test('#7670 busy updates own Escape, and a new package cannot submit stale keys', async () => {
    const { doc, pkg, cardId } = await makePackage('Locked', 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd')
    doc.nodes[cardId].fills = [paint('#110011')]
    const changed = await publishLibrary(doc, 2, true)
    const props = { previous: pkg.document, locale: 'en' as const, onCancel: vi.fn(), onApply: vi.fn() }
    await render(<SketchLibraryUpdateDialog {...props} next={changed} busy />)
    const check = () => document.querySelector<HTMLInputElement>('.sketch-library-update-dialog input[type=checkbox]')
    expect(check()?.disabled).toBe(true)
    await act(async () => { check()?.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true})) })
    expect(props.onCancel).not.toHaveBeenCalled()
    const styles = structuredClone(pkg.document)
    styles.designSystem!.styles.body.value = [paint('#112233')]
    const second = await publishLibrary(styles, 3, true)
    await render(<SketchLibraryUpdateDialog {...props} next={second} />)
    expect(check()?.checked).toBe(true)
    await act(async () => {
      document.querySelector('.sketch-library-backdrop')!.dispatchEvent(new MouseEvent('pointerdown', { button: 2, bubbles: true }))
    })
    expect(props.onCancel).not.toHaveBeenCalled()
    await act(async () => check()?.click())
    expect(document.querySelector<HTMLButtonElement>('.sketch-library-update-dialog button.primary')?.disabled).toBe(true)
  })

  test('toolbar update notice opens the update dialog and updates the installed library', async () => {
    const source = baseLibraryDoc('Notice Kit', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd')
    const oldPkg = await publishLibrary(source.doc, 1, true)
    const nextDoc = structuredClone(source.doc)
    nextDoc.nodes[source.cardId].fills = [paint('#101010')]
    const newPkg = await publishLibrary(nextDoc, 2, true)
    const consumer = blank('Consumer')
    consumer.schemaVersion = 38
    installLibrary(consumer, oldPkg)
    const editor = makeEditor(consumer)
    registerSketchLibrary({ id: oldPkg.id, name: oldPkg.name, version: oldPkg.version, digest: oldPkg.digest, package: oldPkg, enabled: true })
    registerSketchLibrary({ id: newPkg.id, name: newPkg.name, version: newPkg.version, digest: newPkg.digest, package: newPkg, enabled: true })
    const disabled = structuredClone(consumer)
    setSketchDocumentLibraryDisabledInDraft(disabled, oldPkg.id, true)
    expect(availableSketchLibraryUpdates(disabled)).toEqual([])
    editor.setMutationRestriction('read only')
    await render(<SketchLibraryUpdateNotice editor={editor} enabled />)
    expect(host?.querySelector('[data-testid="sketch-library-update-notice"]')).toBeNull()
    editor.setMutationRestriction()
    await render(<SketchLibraryUpdateNotice editor={editor} enabled />)
    const notice = host!.querySelector<HTMLButtonElement>('[data-testid="sketch-library-update-notice"]')!
    expect(notice).not.toBeNull()
    await act(async () => { notice.click() })
    const dialog = document.body.querySelector<HTMLElement>('[data-testid="sketch-library-update-dialog"]')!
    expect(dialog).not.toBeNull()
    await act(async () => {
      [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '更新组件')!.click()
    })
    await vi.waitFor(() => expect(editor.authoredDocument.designSystem?.libraries[oldPkg.id]?.digest).toBe(newPkg.digest))
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('Replace Library lists and replaces with a globally registered library even when only one is embedded', async () => {
    const first = await makePackage('First Kit', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')
    const second = await makePackage('Second Kit', 'ffffffff-ffff-4fff-8fff-ffffffffffff')
    const consumer = blank('Consumer')
    consumer.schemaVersion = 38
    installLibrary(consumer, first.pkg)
    const installed = consumer.designSystem!.libraries[first.pkg.id]
    const instanceId = insertInstance(consumer, installed.nodeMap[first.cardId], consumer.pages[0].id, { x: 20, y: 20 })
    const shape = node('rectangle', 0, 80, 40, 40)
    shape.styleRefs = { fills: `${first.pkg.id}/body` }
    consumer.nodes[shape.id] = shape
    consumer.pages[0].children.push(shape.id)
    const editor = makeEditor(consumer)
    registerSketchLibrary({ id: second.pkg.id, name: second.pkg.name, version: second.pkg.version, digest: second.pkg.digest, package: second.pkg, enabled: true })

    const rows = previewLibraryResources(editor.authoredDocument, first.pkg.id, second.pkg.id, 'all', undefined, second.pkg)
    expect(rows.some(row => row.id === instanceId && (row.kind ?? 'symbol') === 'symbol' && row.to)).toBe(true)
    expect(rows.some(row => row.id === shape.id && row.kind === 'layer' && row.to)).toBe(true)
    expect(replaceLibraryInstances(
      editor, editor.authoredDocument, first.pkg.id, second.pkg.id, rows, undefined, true, second.pkg,
    )).toBe(true)
    expect(editor.authoredDocument.designSystem?.libraries[second.pkg.id]?.digest).toBe(second.pkg.digest)
    expect(editor.authoredDocument.nodes[shape.id].styleRefs?.fills).toContain(`${second.pkg.id}/body`)

    await act(async () => { interfacePreference.set({ locale: 'en', uiMode: 'sketch' }) })
    await render(<SketchLibraryReplacement editor={editor} />)
    expect(host!.querySelector('button')?.textContent).toBe('Replace Library Components…')
    await act(async () => { host!.querySelector<HTMLButtonElement>('button')!.click() })
    const dialog = document.body.querySelector<HTMLElement>('[data-testid="sketch-library-replacement-dialog"]')!
    expect(dialog).not.toBeNull()
    const targetSelect = dialog.querySelector<HTMLButtonElement>('button[aria-label="Replacement Library"]')!
    expect(targetSelect).not.toBeNull()
    await act(async () => targetSelect.click())
    const options = document.querySelectorAll<HTMLElement>('[role="listbox"][aria-label="Replacement Library"] [role="option"]')
    expect([...options].some(option => option.textContent?.includes('Second Kit'))).toBe(true)
  })

  test('single-library file fallback honors resource type and selection scope without replacing unrelated resources', async () => {
    const first = await makePackage('First Only', '12121212-1212-4121-8121-121212121212')
    const second = await makePackage('Second Only', '34343434-3434-4343-8343-343434343434')
    const consumer = blank('Consumer single')
    consumer.schemaVersion = 38
    installLibrary(consumer, first.pkg)
    const installed = consumer.designSystem!.libraries[first.pkg.id]
    const instanceId = insertInstance(consumer, installed.nodeMap[first.cardId], consumer.pages[0].id, { x: 0, y: 0 })
    const shape = node('rectangle', 0, 60, 40, 40)
    shape.styleRefs = { fills: `${first.pkg.id}/body` }
    consumer.nodes[shape.id] = shape
    consumer.pages[0].children.push(shape.id)
    const editor = makeEditor(consumer)
    const base = editor.authoredDocument
    expect(replaceSingleLibraryWithPackage(editor, base, first.pkg.id, second.pkg, true, {
      kind: 'symbol',
      selection: [instanceId],
    })).toBe(true)
    expect(editor.authoredDocument.nodes[instanceId].instance?.componentId).toBe(
      editor.authoredDocument.designSystem!.libraries[second.pkg.id].nodeMap[second.cardId],
    )
    expect(editor.authoredDocument.nodes[shape.id].styleRefs?.fills).toBe(`${first.pkg.id}/body`)
    expect(editor.authoredDocument.designSystem?.libraries[first.pkg.id]).toBeTruthy()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()

    const filtered = makeEditor((() => {
      const doc = blank('Filtered preview')
      doc.schemaVersion = 38
      installLibrary(doc, first.pkg)
      return doc
    })())
    const selection = [filtered.state.doc.pages[0].children[0]]
    const close = vi.fn()
    filtered.setMutationRestriction('Read only')
    await render(<LibraryPreview editor={filtered} base={filtered.authoredDocument} selection={selection} scope="selection" close={close} />)
    expect(document.body.querySelector('[data-testid="sketch-library-replacement-dialog"]')).toBeNull()
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const upload = dialog.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
    expect(upload.textContent).toContain('替换组件库文件…')
    expect(upload.disabled).toBe(true)
    expect(dialog.contains(document.activeElement)).toBe(true)
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(close).toHaveBeenCalledOnce()
  })

  test('Assets View creates new Text/Layer styles and Frame/Graphic templates from the plus action', async () => {
    const cases = [
      ['text', 'Heading Style', 'text'],
      ['layer', 'Card Style', 'layer'],
      ['frames', 'Phone Template', 'frames'],
      ['graphics', 'Icon Template', 'graphics'],
    ] as const
    for (const [category, name, kind] of cases) {
      const doc = blank(`Assets ${category}`)
      doc.schemaVersion = 38
      doc.designSystem = emptySystem()
      const editor = makeEditor(doc)
      await act(async () => {
        root!.render(
          <SketchComponentsView
            document={editor.authoredDocument}
            editor={editor}
            category={category}
            onCategory={() => {}}
            searchField={{ current: null }}
            onInsert={() => {}}
          />,
        )
      })
      const plus = host!.querySelector<HTMLButtonElement>('[data-testid="sketch-asset-new"]')!
      expect(plus).not.toBeNull()
      await act(async () => { plus.click() })
      const input = host!.querySelector<HTMLInputElement>('[data-testid="sketch-asset-create-form"] input')!
      await setValue(input, name)
      await act(async () => { host!.querySelector<HTMLButtonElement>('[data-testid="sketch-asset-create-form"] button[type="submit"]')!.click() })
      const current = editor.authoredDocument
      if (kind === 'text' || kind === 'layer') {
        const style = Object.values(current.designSystem?.styles ?? {}).find(style => style.name === name)
        expect(style).toBeTruthy()
        expect(style!.kind).toBe(kind === 'text' ? 'text' : 'paint')
        if (kind === 'text') {
          expect((style!.value as Typography).includeColor).toBe(false)
          expect((style!.value as Typography).includeAlignment).toBe(false)
        }
      } else {
        const template = Object.values(current.nodes).find(item => item.name === name)
        expect(template?.sketchTemplate).toBe(true)
        expect(!!template?.graphic).toBe(kind === 'graphics')
      }
      expect(() => validateDocument(current)).not.toThrow()
      await act(async () => { root!.unmount() })
      host!.remove()
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
    }
  })
})
