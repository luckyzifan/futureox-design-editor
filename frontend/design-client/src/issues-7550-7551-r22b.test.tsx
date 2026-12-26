// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { diffDocuments } from './document-diff'
import { Editor } from './engine'
import { setFigmaDevMode } from './figma-dev-mode'
import { isProtectedPage } from './fig-document'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node, validateDocument, type DesignDocument, type DesignNode } from './model'
import { MultiSelectionExportPanel } from './MultiSelectionExportPanel'
import { SettingsDialog } from './SettingsDialog'
import {
  applySketchListOptions,
  requestSketchListOptionsDialog,
  sketchListOptionsValueFromStyle,
} from './sketch-list-options'
import { SketchListOptionsDialog } from './SketchListOptionsDialog'
import { applyTextLinkToNodes, requestTextLinkDialog, TextLinkDialog } from './TextLinkDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const roots: Root[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function mount(element: ReactElement) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => { root.render(element) })
  return { container, root }
}

function setFieldValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function addProtectedLibraryPage(doc: DesignDocument, nodesOnPage: DesignNode[]) {
  const libPageId = '11111111-1111-4111-8111-111111111111'
  doc.schemaVersion = Math.max(doc.schemaVersion, 10) as DesignDocument['schemaVersion']
  doc.designSystem = doc.designSystem ?? emptySystem()
  doc.designSystem.libraries['ext-lib-1'] = {
    name: 'External Read-Only Library',
    version: 1,
    digest: 'sha256:0123456789abcdef',
    pageId: libPageId,
    componentIds: [],
    nodeMap: {},
  }
  doc.pages.push({
    id: libPageId,
    name: 'External Library Components',
    children: nodesOnPage.map(item => item.id),
    background: '#ffffff',
  })
  for (const item of nodesOnPage) doc.nodes[item.id] = item
  expect(isProtectedPage(doc, libPageId)).toBe(true)
  return libPageId
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  setFigmaDevMode(false)
  document.body.replaceChildren()
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => { root.unmount() })
  }
  for (const editor of editors.splice(0)) {
    editor.dispose()
  }
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  setFigmaDevMode(false)
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('#7550: TextLinkDialog atomic lock, protected page, empty text, and document-switch guards', () => {
  test('applyTextLinkToNodes and requestTextLinkDialog fail closed atomically on mixed direct-lock and ancestor-lock selections', async () => {
    const doc = blank('Mixed Lock Text Link')
    const unlockedText = node('text', 0, 0, 160, 40)
    unlockedText.text = 'Unlocked Link'
    const lockedText = node('text', 0, 60, 160, 40)
    lockedText.text = 'Locked Link'
    lockedText.locked = true
    const lockedFrame = node('frame', 0, 120, 200, 80)
    lockedFrame.locked = true
    const childText = node('text', 10, 10, 140, 30)
    childText.text = 'Ancestor Locked'
    lockedFrame.children = [childText.id]
    doc.nodes = {
      [unlockedText.id]: unlockedText,
      [lockedText.id]: lockedText,
      [lockedFrame.id]: lockedFrame,
      [childText.id]: childText,
    }
    doc.pages[0].children = [unlockedText.id, lockedText.id, lockedFrame.id]

    const editor = makeEditor(doc)
    await mount(<TextLinkDialog editor={editor} />)
    const versionBefore = editor.state.version

    // Mixed [unlocked, directly locked]: atomic reject, unlockedText must remain untouched.
    expect(applyTextLinkToNodes(editor, [unlockedText.id, lockedText.id], 'https://example.com')).toBe(false)
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.state.doc.nodes[unlockedText.id].textRuns).toBeUndefined()
    expect(editor.state.doc.nodes[lockedText.id].textRuns).toBeUndefined()

    await act(async () => { requestTextLinkDialog(editor, [unlockedText.id, lockedText.id], '') })
    expect(document.querySelector('.text-link-dialog')).toBeNull()

    // Mixed [unlocked, ancestor-locked]: atomic reject, unlockedText must remain untouched.
    expect(applyTextLinkToNodes(editor, [unlockedText.id, childText.id], 'https://example.com')).toBe(false)
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.state.doc.nodes[unlockedText.id].textRuns).toBeUndefined()

    await act(async () => { requestTextLinkDialog(editor, [unlockedText.id, childText.id], '') })
    expect(document.querySelector('.text-link-dialog')).toBeNull()

    // Pure unlocked target still succeeds.
    expect(applyTextLinkToNodes(editor, [unlockedText.id], 'https://example.com')).toBe(true)
    expect(editor.state.doc.nodes[unlockedText.id].textRuns?.[0]?.link).toBe('https://example.com')
  })

  test('requestTextLinkDialog and applyTextLinkToNodes block external read-only library, internal hidden, and auxiliary pages', async () => {
    const doc = blank('Protected Pages Text Link')
    const normalText = node('text', 0, 0, 160, 40)
    normalText.text = 'Normal Text'
    doc.nodes[normalText.id] = normalText
    doc.pages[0].children = [normalText.id]

    const libText = node('text', 0, 0, 160, 40)
    libText.text = 'Library Text'
    addProtectedLibraryPage(doc, [libText])

    const internalPageId = '22222222-2222-4222-8222-222222222222'
    const internalText = node('text', 0, 0, 160, 40)
    internalText.text = 'Internal Hidden Text'
    doc.nodes[internalText.id] = internalText
    doc.pages.push({ id: internalPageId, name: 'Internal', children: [internalText.id], background: '#ffffff' })

    const auxPageId = '33333333-3333-4333-8333-333333333333'
    const auxText = node('text', 0, 0, 160, 40)
    auxText.text = 'Auxiliary Text'
    doc.nodes[auxText.id] = auxText
    doc.pages.push({ id: auxPageId, name: 'Symbols Aux', children: [auxText.id], background: '#ffffff' })
    doc.designSystem!.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [internalPageId] },
      sketchAuxiliaryPages: { [auxPageId]: { source: 'symbols' } },
    }
    expect(isProtectedPage(doc, internalPageId)).toBe(true)
    expect(isProtectedPage(doc, auxPageId)).toBe(true)

    const editor = makeEditor(doc)
    await mount(<TextLinkDialog editor={editor} />)
    const versionBefore = editor.state.version

    for (const protectedId of [libText.id, internalText.id, auxText.id]) {
      expect(applyTextLinkToNodes(editor, [protectedId], 'https://evil.example.com')).toBe(false)
      expect(editor.state.doc.nodes[protectedId].textRuns).toBeUndefined()
      await act(async () => { requestTextLinkDialog(editor, [protectedId], '') })
      expect(document.querySelector('.text-link-dialog')).toBeNull()
    }

    // Mixed [normal, protected]: atomic fail-closed, normalText untouched.
    expect(applyTextLinkToNodes(editor, [normalText.id, libText.id], 'https://evil.example.com')).toBe(false)
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.state.doc.nodes[normalText.id].textRuns).toBeUndefined()
  })

  test('empty text layers fail closed with localized alert instead of silent false success', async () => {
    const doc = blank('Empty Text Link')
    const emptyText = node('text', 0, 0, 160, 40)
    emptyText.text = ''
    const filledText = node('text', 0, 60, 160, 40)
    filledText.text = 'Filled'
    doc.nodes = { [emptyText.id]: emptyText, [filledText.id]: filledText }
    doc.pages[0].children = [emptyText.id, filledText.id]

    const editor = makeEditor(doc)
    await mount(<TextLinkDialog editor={editor} />)
    const versionBefore = editor.state.version

    expect(applyTextLinkToNodes(editor, [emptyText.id], 'https://example.com')).toBe(false)
    expect(applyTextLinkToNodes(editor, [filledText.id, emptyText.id], 'https://example.com')).toBe(false)
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.state.doc.nodes[filledText.id].textRuns).toBeUndefined()

    // In dialog UI: stays open and displays localized empty-text error.
    await act(async () => { requestTextLinkDialog(editor, [emptyText.id], '') })
    const input = document.querySelector<HTMLInputElement>('.text-link-dialog input')
    expect(input).not.toBeNull()
    await act(async () => { setFieldValue(input as HTMLInputElement, 'https://example.com') })
    const submit = document.querySelector<HTMLButtonElement>('.text-link-dialog button[type="submit"]')
    await act(async () => { submit?.click() })

    expect(document.querySelector('.text-link-dialog')).not.toBeNull()
    expect(document.querySelector('.text-link-dialog [role="alert"]')?.textContent).toContain('空文本')
    expect(editor.state.version).toBe(versionBefore)
  })

  test('loading another document immediately dismisses an open TextLinkDialog', async () => {
    const doc1 = blank('Document One')
    const t1 = node('text', 0, 0, 160, 40)
    t1.text = 'Doc 1 Link'
    doc1.nodes[t1.id] = t1
    doc1.pages[0].children = [t1.id]

    const doc2 = blank('Document Two')
    const t2 = node('text', 0, 0, 160, 40)
    t2.text = 'Doc 2 Text'
    doc2.nodes[t2.id] = t2
    doc2.pages[0].children = [t2.id]

    const editor = makeEditor(doc1)
    await mount(<TextLinkDialog editor={editor} />)

    await act(async () => { requestTextLinkDialog(editor, [t1.id], '') })
    expect(document.querySelector('.text-link-dialog')).not.toBeNull()

    await act(async () => { editor.load(doc2) })
    expect(document.querySelector('.text-link-dialog')).toBeNull()
  })
})

describe('#7550: SketchListOptionsDialog read-only, protected page, and checklist preservation', () => {
  test('read-only blocks requestSketchListOptionsDialog and keeps dialog open with alert when restriction activates mid-dialog', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const doc = blank('List ReadOnly')
    doc.schemaVersion = 38
    const text = node('text', 0, 0, 220, 60)
    text.text = 'Alpha\nBeta'
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]

    const editor = makeEditor(doc)
    editor.select([text.id])
    await mount(<SketchListOptionsDialog editor={editor} />)

    // Already read-only: requestSketchListOptionsDialog returns false and dialog never opens.
    editor.setMutationRestriction('Read-only')
    await act(async () => { expect(requestSketchListOptionsDialog(editor)).toBe(false) })
    expect(document.querySelector('[data-testid="sketch-list-options-dialog"]')).toBeNull()
    expect(() => applySketchListOptions(editor, [text.id], {
      kind: 'ordered', level: 0, start: 1, prefix: '', suffix: '', bullet: '', numberStyle: 'decimal',
    })).toThrow(/Read-only/)
    expect(editor.state.doc.nodes[text.id].textStyle?.list).toBeUndefined()

    // Open while writable, then become read-only before clicking Apply -> dialog MUST stay open and show alert!
    editor.setMutationRestriction(undefined)
    await act(async () => { expect(requestSketchListOptionsDialog(editor)).toBe(true) })
    const dialog = document.querySelector<HTMLElement>('[data-testid="sketch-list-options-dialog"]')
    expect(dialog).not.toBeNull()

    const kindTrigger = dialog?.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-kind"]')
    await act(async () => { kindTrigger?.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="bullet"]')?.click()
    })

    editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
    await act(async () => {
      dialog?.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-apply"]')?.click()
    })

    expect(document.querySelector('[data-testid="sketch-list-options-dialog"]')).not.toBeNull()
    const alert = document.querySelector('[data-testid="sketch-list-options-dialog"] [role="alert"]')
    expect(alert?.textContent).toContain('只读')
    expect(editor.state.doc.nodes[text.id].textStyle?.list).toBeUndefined()
  })

  test('applySketchListOptions and requestSketchListOptionsDialog reject protected external library pages atomically', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const doc = blank('List Protected Page')
    doc.schemaVersion = 38
    const normalText = node('text', 0, 0, 200, 60)
    normalText.text = 'Normal'
    doc.nodes[normalText.id] = normalText
    doc.pages[0].children = [normalText.id]

    const libText = node('text', 0, 0, 200, 60)
    libText.text = 'Library Item'
    const libPageId = addProtectedLibraryPage(doc, [libText])

    const editor = makeEditor(doc)
    await mount(<SketchListOptionsDialog editor={editor} />)
    const versionBefore = editor.state.version

    expect(() => applySketchListOptions(editor, [libText.id], {
      kind: 'ordered', level: 0, start: 3, prefix: '', suffix: '', bullet: '', numberStyle: 'alpha-upper',
    })).toThrow(/受保护/)
    expect(() => applySketchListOptions(editor, [normalText.id, libText.id], {
      kind: 'ordered', level: 0, start: 3, prefix: '', suffix: '', bullet: '', numberStyle: 'alpha-upper',
    })).toThrow(/受保护/)
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.state.doc.nodes[libText.id].textStyle?.list).toBeUndefined()
    expect(editor.state.doc.nodes[normalText.id].textStyle?.list).toBeUndefined()

    editor.set({ page: libPageId, selection: [libText.id] })
    await act(async () => { expect(requestSketchListOptionsDialog(editor)).toBe(false) })
    expect(document.querySelector('[data-testid="sketch-list-options-dialog"]')).toBeNull()
  })

  test('checklist list style and checklistChecked are preserved through sketchListOptionsValueFromStyle and SketchListOptionsDialog', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const doc = blank('Checklist Preserve')
    doc.schemaVersion = 38
    const checklistText = node('text', 0, 0, 260, 60)
    checklistText.text = 'Ship Release v1'
    checklistText.textStyle = {
      ...defaultTextStyle(),
      list: 'checklist',
      checklistChecked: true,
    }
    doc.nodes[checklistText.id] = checklistText
    doc.pages[0].children = [checklistText.id]

    const initial = sketchListOptionsValueFromStyle(checklistText.textStyle)
    expect(initial.kind).toBe('checklist')
    expect(initial.checklistChecked).toBe(true)

    const editor = makeEditor(doc)
    editor.select([checklistText.id])
    await mount(<SketchListOptionsDialog editor={editor} />)

    // Open and click Apply without changing anything -> checklist and checklistChecked MUST survive intact!
    const versionBefore = editor.state.version
    await act(async () => { expect(requestSketchListOptionsDialog(editor)).toBe(true) })
    const dialog = document.querySelector<HTMLElement>('[data-testid="sketch-list-options-dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.querySelector('[data-testid="sketch-list-options-kind"]')?.textContent).toContain('检查清单')
    expect(dialog?.querySelector<HTMLInputElement>('[data-testid="sketch-list-options-checked"]')?.checked).toBe(true)

    await act(async () => {
      dialog?.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-apply"]')?.click()
    })
    expect(document.querySelector('[data-testid="sketch-list-options-dialog"]')).toBeNull()
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.state.doc.nodes[checklistText.id].textStyle?.list).toBe('checklist')
    expect(editor.state.doc.nodes[checklistText.id].textStyle?.checklistChecked).toBe(true)

    // Adjusting level directly without specifying checklistChecked preserves checked state.
    expect(applySketchListOptions(editor, [checklistText.id], {
      kind: 'checklist', level: 1, start: 1, prefix: '', suffix: '', bullet: '', numberStyle: '',
    })).toBe(true)
    expect(editor.state.doc.nodes[checklistText.id].textStyle?.list).toBe('checklist')
    expect(editor.state.doc.nodes[checklistText.id].textStyle?.listLevel).toBe(1)
    expect(editor.state.doc.nodes[checklistText.id].textStyle?.checklistChecked).toBe(true)
    expect(validateDocument(editor.authoredDocument)).toBeTruthy()

    // Explicitly switching to bullet clears checklistChecked as intended.
    await act(async () => { expect(requestSketchListOptionsDialog(editor)).toBe(true) })
    const reopened = document.querySelector<HTMLElement>('[data-testid="sketch-list-options-dialog"]')
    await act(async () => {
      reopened?.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-kind"]')?.click()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="bullet"]')?.click()
    })
    await act(async () => {
      reopened?.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-apply"]')?.click()
    })
    expect(editor.state.doc.nodes[checklistText.id].textStyle?.list).toBe('bullet')
    expect(editor.state.doc.nodes[checklistText.id].textStyle?.checklistChecked).toBeUndefined()
  })
})

describe('#7551: SettingsDialog Sketch plugin isolation & read-only dataset removal', () => {
  test('Sketch Data Plugins excludes Figma-only and disabled plugins while keeping enabled Sketch/native plugins', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const plugins = [
      {
        grant: '11111111-1111-4111-8111-111111117551',
        id: 'com.figma.only',
        name: 'Figma Only Plugin',
        displayName: 'Figma Only Plugin',
        manifestText: JSON.stringify({
          name: 'Figma Only Plugin',
          id: 'com.figma.only',
          api: '1.0.0',
          main: 'code.js',
          editorType: ['figma'],
        }),
      },
      {
        grant: '22222222-2222-4222-8222-222222227551',
        id: 'com.sketch.enabled',
        name: 'Sketch Enabled Plugin',
        displayName: 'Sketch Enabled Plugin',
        manifestPath: 'Enabled.sketchplugin/Contents/Sketch/manifest.json',
        manifestText: JSON.stringify({
          name: 'Sketch Enabled Plugin',
          identifier: 'com.sketch.enabled',
          version: '1.0.0',
          commands: [{ name: 'Supply', identifier: 'supply', script: 'supply.js' }],
        }),
      },
      {
        grant: '33333333-3333-4333-8333-333333337551',
        disabled: true as const,
        id: 'com.sketch.disabled',
        name: 'Sketch Disabled Plugin',
        displayName: 'Sketch Disabled Plugin',
        manifestPath: 'Disabled.sketchplugin/Contents/Sketch/manifest.json',
        manifestText: JSON.stringify({
          name: 'Sketch Disabled Plugin',
          identifier: 'com.sketch.disabled',
          version: '1.0.0',
          commands: [{ name: 'Disabled', identifier: 'disabled', script: 'disabled.js' }],
        }),
      },
      {
        grant: '44444444-4444-4444-8444-444444447551',
        id: 'com.native.enabled',
        name: 'Native Data Plugin',
        displayName: 'Native Data Plugin',
        native: true as const,
        manifestText: JSON.stringify({
          schema: 'futureox.native-plugin@1',
          id: 'com.native.enabled',
          name: 'Native Data Plugin',
          version: '1.0.0',
          protocol: 2,
          executables: { [`${process.platform}-${process.arch}`]: 'bin/data' },
          permissions: ['notify'],
        }),
      },
    ]

    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      value: {
        version: 1,
        plugins: {
          list: vi.fn(async () => ({ status: 'ok' as const, plugins })),
          onChanged: () => () => {},
        },
      },
    })

    const editor = makeEditor(blank('Sketch Data Plugins Isolation'))
    await mount(<SettingsDialog editor={editor} onClose={() => {}} initialSection="data" desktop />)

    await vi.waitFor(() => {
      const text = document.querySelector('[data-testid="sketch-data-plugins"]')?.textContent ?? ''
      expect(text).toContain('Sketch Enabled Plugin')
    })

    const dataPluginsText = document.querySelector('[data-testid="sketch-data-plugins"]')?.textContent ?? ''
    expect(dataPluginsText).toContain('Sketch Enabled Plugin')
    expect(dataPluginsText).toContain('Native Data Plugin')
    expect(dataPluginsText).not.toContain('Figma Only Plugin')
    expect(dataPluginsText).not.toContain('Sketch Disabled Plugin')
  })

  test('Remove Document Dataset button disables under read-only and never throws uncaught errors on late read-only click', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('ReadOnly Document Dataset')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.sketchDatasets = {
      'ds-doc-1': {
        id: 'ds-doc-1',
        name: 'Document Users',
        kind: 'text',
        items: ['Ada', 'Grace'],
      },
    }

    const editor = makeEditor(doc)
    editor.setMutationRestriction('Read-only')

    const { root } = await mount(<SettingsDialog editor={editor} onClose={() => {}} initialSection="data" desktop />)
    const removeDisabledBtn = document.querySelector<HTMLButtonElement>('[data-testid="sketch-data-remove-ds-doc-1"]')
    expect(removeDisabledBtn).not.toBeNull()
    expect(removeDisabledBtn?.disabled).toBe(true)

    // Now test race: mounted writable, then editor becomes read-only right before click.
    editor.setMutationRestriction(undefined)
    await act(async () => {
      root.render(<SettingsDialog editor={editor} onClose={() => {}} initialSection="data" desktop />)
    })
    const removeBtn = document.querySelector<HTMLButtonElement>('[data-testid="sketch-data-remove-ds-doc-1"]')
    expect(removeBtn?.disabled).toBe(false)

    const uncaught: unknown[] = []
    const onError = (event: ErrorEvent) => { uncaught.push(event.error ?? event.message) }
    window.addEventListener('error', onError)
    try {
      editor.setMutationRestriction('Read-only')
      await act(async () => { removeBtn?.click() })
      expect(uncaught).toEqual([])
      expect(document.querySelector('[data-testid="sketch-data-settings-panel"] [role="alert"]')?.textContent).toContain('Read-only')
      expect(editor.state.doc.designSystem?.sketchDatasets?.['ds-doc-1']).toBeDefined()
    } finally {
      window.removeEventListener('error', onError)
    }
  })
})

describe('#7551: MultiSelectionExportPanel read-only and protected external library guards', () => {
  test('read-only and Figma Dev Mode disable all write controls while keeping export action usable', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('Multi Export ReadOnly')
    doc.schemaVersion = 10
    const a = node('rectangle', 0, 0, 60, 40)
    a.name = 'ExportA'
    a.exportSettings = [{ id: 'exp-a', format: 'png', scale: 1, suffix: '' }]
    const b = node('rectangle', 80, 0, 60, 40)
    b.name = 'ExportB'
    b.exportSettings = [{ id: 'exp-b', format: 'png', scale: 1, suffix: '' }]
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]

    const editor = makeEditor(doc)
    editor.select([a.id, b.id])
    editor.setMutationRestriction('Read-only')

    await mount(<MultiSelectionExportPanel editor={editor} nodes={[a, b]} sketch removeStacks={false} />)

    expect(document.querySelector<HTMLButtonElement>('[data-testid="multi-export-presets"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-testid="multi-export-scale"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="Add export setting to selection"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLInputElement>('[data-testid="multi-export-suffix-0"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-testid="multi-export-format-0"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="Remove export setting 1"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Trim transparent pixels"]')?.disabled).toBe(true)
    // Exporting remains allowed in read-only mode.
    expect(document.querySelector<HTMLButtonElement>('[data-testid="multi-export-run"]')?.disabled).toBe(false)

    // Figma Dev Mode toggled on an already-mounted panel also disables edit controls reactively.
    editor.setMutationRestriction(undefined)
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const figmaMount = await mount(<MultiSelectionExportPanel editor={editor} nodes={[a, b]} sketch={false} removeStacks={false} />)
    expect(figmaMount.container.querySelector<HTMLButtonElement>('[data-testid="multi-export-presets"]')?.disabled).toBe(false)
    await act(async () => { setFigmaDevMode(true) })
    expect(figmaMount.container.querySelector<HTMLButtonElement>('[data-testid="multi-export-presets"]')?.disabled).toBe(true)
    expect(figmaMount.container.querySelector<HTMLButtonElement>('button[aria-label="Add export setting to selection"]')?.disabled).toBe(true)
  })

  test('external read-only library page selection disables all write controls and fails closed without mutating exportSettings', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('Multi Export Protected Library')
    doc.schemaVersion = 10
    const libA = node('rectangle', 0, 0, 50, 50)
    libA.name = 'LibA'
    libA.exportSettings = [{ id: 'lib-exp-a', format: 'png', scale: 1, suffix: '' }]
    const libB = node('rectangle', 70, 0, 50, 50)
    libB.name = 'LibB'
    libB.exportSettings = [{ id: 'lib-exp-b', format: 'png', scale: 1, suffix: '' }]
    addProtectedLibraryPage(doc, [libA, libB])

    const editor = makeEditor(doc)
    const versionBefore = editor.state.version
    await mount(<MultiSelectionExportPanel editor={editor} nodes={[libA, libB]} sketch removeStacks={false} />)

    const addBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Add export setting to selection"]')
    expect(addBtn?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-testid="multi-export-presets"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-testid="multi-export-scale"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLInputElement>('[data-testid="multi-export-suffix-0"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-testid="multi-export-format-0"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="Remove export setting 1"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Trim transparent pixels"]')?.disabled).toBe(true)

    await act(async () => { addBtn?.click() })
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.state.doc.nodes[libA.id].exportSettings).toHaveLength(1)
    expect(editor.state.doc.nodes[libB.id].exportSettings).toHaveLength(1)
  })
})

describe('#7551: document-diff transformChanges full 2D affine decomposition', () => {
  function diffTransform(beforeMatrix: [number, number, number, number, number, number], afterMatrix: [number, number, number, number, number, number]) {
    const before = blank('Transform Diff')
    const rect = node('rectangle', 0, 0, 100, 60)
    rect.transform = [...beforeMatrix]
    before.nodes[rect.id] = rect
    before.pages[0].children = [rect.id]
    const after = structuredClone(before)
    after.nodes[rect.id].transform = [...afterMatrix]
    return diffDocuments(before, after)
  }

  test('vertical flip + translation reports both X translation and vertical flip without raw array indices', () => {
    const changes = diffTransform([1, 0, 0, 1, 0, 0], [1, 0, 0, -1, 10, 0])
    expect(changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'move', field: '位置 / 变换.X', before: '0', after: '10' }),
      expect.objectContaining({ kind: 'move', field: '位置 / 变换.翻转', before: '无', after: '垂直' }),
    ]))
    expect(changes.some(change => /位置 \/ 变换\.\d/.test(change.field))).toBe(false)
  })

  test('unit-column shear + translation reports both translation and ~36.87 deg skew without swallowing shear', () => {
    const changes = diffTransform([1, 0, 0, 1, 0, 0], [1, 0, 0.6, 0.8, 10, 0])
    expect(changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'move', field: '位置 / 变换.X', before: '0', after: '10' }),
      expect.objectContaining({ kind: 'move', field: '位置 / 变换.错切', before: '0', after: '36.8699' }),
      expect.objectContaining({ kind: 'move', field: '位置 / 变换.缩放.Y', before: '1', after: '0.8' }),
    ]))
    expect(changes.some(change => /位置 \/ 变换\.\d/.test(change.field))).toBe(false)
  })

  test('in-place vertical and horizontal flips emit semantic flip diffs instead of raw matrix indices', () => {
    const vertical = diffTransform([1, 0, 0, 1, 0, 0], [1, 0, 0, -1, 0, 0])
    expect(vertical).toEqual([
      expect.objectContaining({ kind: 'move', field: '位置 / 变换.翻转', before: '无', after: '垂直' }),
    ])
    expect(vertical.some(change => /位置 \/ 变换\.\d/.test(change.field))).toBe(false)

    const horizontal = diffTransform([1, 0, 0, 1, 0, 0], [-1, 0, 0, 1, 0, 0])
    expect(horizontal).toEqual([
      expect.objectContaining({ kind: 'move', field: '位置 / 变换.翻转', before: '无', after: '水平' }),
    ])
    expect(horizontal.some(change => /位置 \/ 变换\.\d/.test(change.field))).toBe(false)
  })

  test('pure 180 deg rotation is not misclassified as a flip and pure CSS skewX reports only skew', () => {
    const rot180 = diffTransform([1, 0, 0, 1, 0, 0], [-1, 0, 0, -1, 0, 0])
    expect(rot180).toEqual([
      expect.objectContaining({ kind: 'move', field: '位置 / 变换.旋转', before: '0', after: '180' }),
    ])

    const pureSkew = diffTransform([1, 0, 0, 1, 0, 0], [1, 0, Math.tan(Math.PI / 6), 1, 0, 0])
    expect(pureSkew).toEqual([
      expect.objectContaining({ kind: 'move', field: '位置 / 变换.错切', before: '0', after: '30' }),
    ])

    // Compound flip + shear + translation reports all semantic parts cleanly.
    const compound = diffTransform([1, 0, 0, 1, 0, 0], [1, 0, 0.6, -0.8, 12, -4])
    expect(compound).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'move', field: '位置 / 变换.X', before: '0', after: '12' }),
      expect.objectContaining({ kind: 'move', field: '位置 / 变换.Y', before: '0', after: '-4' }),
      expect.objectContaining({ kind: 'move', field: '位置 / 变换.翻转', before: '无', after: '垂直' }),
      expect.objectContaining({ kind: 'move', field: '位置 / 变换.错切', before: '0', after: '-36.8699' }),
      expect.objectContaining({ kind: 'move', field: '位置 / 变换.缩放.Y', before: '1', after: '0.8' }),
    ]))
    expect(compound.some(change => /位置 \/ 变换\.\d/.test(change.field))).toBe(false)
  })
})
