// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { createDesignAutomation } from './automation/core'
import { componentFixture } from './component-fixtures'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { setSketchFrameFillIncludedInExport } from './export-metadata'
import { interfacePreference } from './interface-preference'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { kernelSvgPaths } from './kernel/picking'
import { displayedLayerChildren } from './layer-order'
import { LayerVariableModes } from './LayerVariableModes'
import { blank, node, paint, uid, validateDocument, type DesignDocument, type Network } from './model'
import { pathNetwork } from './path-network'
import { layerModeLabel } from './professional-dialog-messages'
import { sketchLayerPreference } from './sketch-layer-preference'
import {
  addVariableMode,
  deleteVariable,
  deleteVariableCollection,
  deleteVariableMode,
  duplicateVariables,
  forceDeleteVariable,
  forceDeleteVariableCollection,
  forceDeleteVariableMode,
  renameVariableMode,
  variableVisibleForBinding,
} from './variable-editing'
import { exportVariableModeTokens, importVariableModeTokens } from './variable-tokens'
import { VariablesPanel } from './VariablesPanel'
import {
  defaultVectorBrush,
  extractBrushSourcePayload,
  isCompoundBrushCandidate,
  validateVectorBrush,
} from './vector-brush'
import { VectorBrushPanel } from './VectorBrushPanel'
import { beginVectorEdgeInsert, previewVectorVertexDrag } from './vector-edit-gestures'
import { editablePointCorner, setEditablePointCorner } from './vector-point-corners'
import type { Drag } from './canvas-types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
let root: Root | undefined
let host: HTMLDivElement | undefined

function track(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  sketchLayerPreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  sketchLayerPreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
})

function openSelectAndChoose(container: HTMLElement, ariaLabel: string, optionValue: string) {
  const trigger = container.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${ariaLabel}"]`)
  expect(trigger).not.toBeNull()
  return { trigger: trigger!, optionValue }
}

describe('#7481 Variable local mode lock guards, DTCG token lifecycle, import validation, Display P3 UI & binding scope parity', () => {
  function variableModeFixture() {
    const doc = blank('Vars 7481')
    doc.schemaVersion = 6
    const sys = (doc.designSystem = emptySystem())
    sys.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.activeModes.theme = 'Light'
    sys.variables.bg = {
      name: 'surface/bg',
      kind: 'color',
      collection: 'theme',
      values: { Light: '#e0f2fe', Dark: '#1e3a8a' },
    }
    const unlocked = node('rectangle', 0, 0, 100, 60)
    unlocked.name = 'UnlockedCard'
    unlocked.fills = [paint('#e0f2fe')]
    unlocked.bindings = { 'fills.0.color': 'bg' }

    const locked = node('rectangle', 120, 0, 100, 60)
    locked.name = 'LockedCard'
    locked.locked = true
    locked.fills = [paint('#e0f2fe')]
    locked.bindings = { 'fills.0.color': 'bg' }

    const lockedFrame = node('frame', 0, 100, 200, 120)
    lockedFrame.name = 'LockedFrame'
    lockedFrame.locked = true
    const childInLocked = node('rectangle', 10, 10, 60, 40)
    childInLocked.name = 'ChildInLocked'
    childInLocked.fills = [paint('#e0f2fe')]
    childInLocked.bindings = { 'fills.0.color': 'bg' }
    lockedFrame.children = [childInLocked.id]

    const libRect = node('rectangle', 0, 0, 50, 50)
    libRect.name = 'LibCard'
    const libPageId = uid()
    sys.libraries.lib1 = {
      name: 'ExternalLib',
      version: 1,
      digest: 'abc',
      componentIds: [],
      nodeMap: { ext: libRect.id },
      pageId: libPageId,
    }
    doc.pages.push({ id: libPageId, name: 'ExternalLib', children: [libRect.id], background: '#ffffff' })

    const internalRect = node('rectangle', 0, 0, 50, 50)
    internalRect.name = 'InternalCard'
    const internalPageId = uid()
    doc.pages.push({ id: internalPageId, name: 'Internal', children: [internalRect.id], background: '#ffffff' })
    sys.sketchContainers = { figDocument: { source: 'figma', internalPages: [internalPageId] } }

    for (const item of [unlocked, locked, lockedFrame, childInLocked, libRect, internalRect]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [unlocked.id, locked.id, lockedFrame.id]
    return { doc, unlocked, locked, lockedFrame, childInLocked, libRect, internalRect, libPageId }
  }

  test('LayerVariableModes disables and blocks locked, ancestor-locked, mixed, read-only, and protected-page layers', async () => {
    const { doc, unlocked, locked, childInLocked, libRect, internalRect } = variableModeFixture()
    const editor = track(doc)
    const label = layerModeLabel('Theme', 'zh-CN')

    const blockedSelections: Array<[string, string[]]> = [
      ['directly locked node', [locked.id]],
      ['child of locked frame', [childInLocked.id]],
      ['mixed unlocked + locked', [unlocked.id, locked.id]],
      ['external library page node', [libRect.id]],
      ['internal hidden page node', [internalRect.id]],
    ]
    for (const [desc, ids] of blockedSelections) {
      await act(async () => {
        root!.render(<LayerVariableModes editor={editor} ids={ids} />)
      })
      const trigger = host!.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)!
      expect(trigger, desc).not.toBeNull()
      expect(trigger.disabled, desc).toBe(true)
      await act(async () => { trigger.click() })
      expect(document.body.querySelector(`[role="listbox"][aria-label="${label}"]`), desc).toBeNull()
      for (const id of ids) {
        expect(editor.state.doc.nodes[id].variableModes, desc).toBeUndefined()
      }
      expect(editor.canUndo, desc).toBe(false)
    }

    // Read-only editor blocks even an unlocked layer on a normal user page.
    const beforeReadOnly = editor.state.doc
    editor.setMutationRestriction('Read-only test', 'file-readonly')
    await act(async () => {
      root!.render(<LayerVariableModes editor={editor} ids={[unlocked.id]} />)
    })
    const roTrigger = host!.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)!
    expect(roTrigger.disabled).toBe(true)
    expect(editor.state.doc).toBe(beforeReadOnly)

    // Re-enabling write access allows changing the unlocked card to Dark.
    editor.setMutationRestriction(undefined, 'file-readonly')
    await act(async () => {
      root!.render(<LayerVariableModes editor={editor} ids={[unlocked.id]} />)
    })
    const okTrigger = host!.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)!
    expect(okTrigger.disabled).toBe(false)
    await act(async () => { okTrigger.click() })
    const menu = document.body.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)!
    await act(async () => { menu.querySelector<HTMLButtonElement>('[data-value="mode:Dark"]')!.click() })
    expect(editor.state.doc.nodes[unlocked.id].variableModes).toEqual({ theme: 'Dark' })
    expect(editor.state.doc.nodes[unlocked.id].fills[0].color).toBe('#1e3a8a')
  })

  test('LayerVariableModes and VariablesPanel negative control: unlocked instanceOrigin sublayer still captures local mode override', async () => {
    const { doc, ids } = componentFixture()
    doc.schemaVersion = 6
    const sys = (doc.designSystem = emptySystem())
    sys.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.activeModes.theme = 'Light'
    const editor = track(doc)
    const sublayerId = editor.state.doc.nodes[ids.a].children[0]
    expect(editor.state.doc.nodes[sublayerId].instanceOrigin).toBeDefined()
    const sublayerKey = editor.state.doc.nodes[sublayerId].instanceOrigin!.key
    const label = layerModeLabel('Theme', 'zh-CN')

    await act(async () => {
      root!.render(<LayerVariableModes editor={editor} ids={[sublayerId]} />)
    })
    const trigger = host!.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)!
    expect(trigger.disabled).toBe(false)
    await act(async () => { trigger.click() })
    const menu = document.body.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)!
    await act(async () => { menu.querySelector<HTMLButtonElement>('[data-value="mode:Dark"]')!.click() })
    expect(editor.state.doc.nodes[ids.a].instance?.overrides[sublayerKey]?.variableModes).toEqual({ theme: 'Dark' })
    expect(editor.state.doc.nodes[sublayerId].variableModes).toEqual({ theme: 'Dark' })

    // Locking the owning instance immediately locks its instanceOrigin sublayer too.
    editor.update([ids.a], { locked: true })
    await act(async () => {
      root!.render(<LayerVariableModes editor={editor} ids={[sublayerId]} />)
    })
    const lockedSubTrigger = host!.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)!
    expect(lockedSubTrigger.disabled).toBe(true)

    // VariablesPanel also blocks locked local modes and protected page modes.
    editor.select([sublayerId])
    await act(async () => {
      root!.render(<VariablesPanel editor={editor} />)
    })
    const panelLocalTrigger = host!.querySelector<HTMLButtonElement>(`.variables-local-modes button[role="combobox"][aria-label="${label}"]`)!
    expect(panelLocalTrigger.disabled).toBe(true)
  })

  test('VariablesPanel blocks locked layers in local-modes and blocks protected page mode changes', async () => {
    const { doc, locked, libPageId } = variableModeFixture()
    const editor = track(doc)
    const label = layerModeLabel('Theme', 'zh-CN')
    editor.select([locked.id])
    await act(async () => {
      root!.render(<VariablesPanel editor={editor} />)
    })
    const localTrigger = host!.querySelector<HTMLButtonElement>(`.variables-local-modes button[role="combobox"][aria-label="${label}"]`)!
    expect(localTrigger).not.toBeNull()
    expect(localTrigger.disabled).toBe(true)

    // Switch editor to protected library page: page mode selector must be disabled.
    await act(async () => {
      editor.set({ page: libPageId })
      root!.render(<VariablesPanel editor={editor} />)
    })
    const pageTrigger = host!.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Theme 当前页模式"]')!
    expect(pageTrigger).not.toBeNull()
    expect(pageTrigger.disabled).toBe(true)
  })

  test('DTCG token metadata survives addVariableMode, renameVariableMode, duplicateVariables and is pruned on delete/forceDelete', () => {
    const doc = blank('DTCG lifecycle')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.base = { name: 'Base', modes: ['Mode 1'], defaultMode: 'Mode 1' }
    sys.collections.brand = {
      name: 'Brand',
      modes: ['Mode 1'],
      defaultMode: 'Mode 1',
      extendsCollectionId: 'base',
    }
    sys.activeModes = { base: 'Mode 1', brand: 'Mode 1' }
    sys.sketchContainers = { figDocument: { source: 'figma' } }

    importVariableModeTokens(
      doc,
      'base',
      JSON.stringify({
        $extensions: { 'com.figma.modeName': 'Mode 1' },
        space: {
          base: { $type: 'dimension', $value: { value: 1, unit: 'rem' } },
          keep: { $type: 'dimension', $value: { value: 2, unit: 'rem' } },
        },
      }),
    )
    importVariableModeTokens(
      doc,
      'brand',
      JSON.stringify({
        $extensions: { 'com.figma.modeName': 'Mode 1' },
        space: {
          base: { $type: 'dimension', $value: { value: 1.5, unit: 'rem' } },
        },
      }),
    )

    const editor = track(doc)
    const baseVarId = Object.entries(editor.state.doc.designSystem!.variables).find(([, v]) => v.name === 'space/base')![0]
    const keepVarId = Object.entries(editor.state.doc.designSystem!.variables).find(([, v]) => v.name === 'space/keep')![0]

    // 1. Copy mode: Compact inherits 1rem on base and 1.5rem on extended brand.
    editor.change('Add Compact mode', draft => addVariableMode(draft, 'base', 'Compact', 'Mode 1'))
    const compactBase = JSON.parse(exportVariableModeTokens(editor.state.doc, 'base', 'Compact').json)
    expect(compactBase.space.base).toMatchObject({ $type: 'dimension', $value: { value: 1, unit: 'rem' } })
    const compactBrand = JSON.parse(exportVariableModeTokens(editor.state.doc, 'brand', 'Compact').json)
    expect(compactBrand.space.base).toMatchObject({ $type: 'dimension', $value: { value: 1.5, unit: 'rem' } })

    // 2. Rename mode: Mode 1 -> Default keeps 1rem / 1.5rem and removes old key 'Mode 1'.
    editor.change('Rename Mode 1 -> Default', draft => renameVariableMode(draft, 'base', 'Mode 1', 'Default'))
    const renamedBase = JSON.parse(exportVariableModeTokens(editor.state.doc, 'base', 'Default').json)
    expect(renamedBase.space.base).toMatchObject({ $type: 'dimension', $value: { value: 1, unit: 'rem' } })
    const renamedBrand = JSON.parse(exportVariableModeTokens(editor.state.doc, 'brand', 'Default').json)
    expect(renamedBrand.space.base).toMatchObject({ $type: 'dimension', $value: { value: 1.5, unit: 'rem' } })
    const baseMetaAfterRename = editor.state.doc.designSystem?.sketchContainers?.['com.futureox.dtcgTokens'] as Record<string, Record<string, unknown>>
    expect(Object.hasOwn(baseMetaAfterRename[baseVarId], 'Mode 1')).toBe(false)
    expect(Object.hasOwn(baseMetaAfterRename[baseVarId], 'Default')).toBe(true)

    // 3. Duplicate variable preserves 1rem metadata.
    let copyVarId = ''
    editor.change('Duplicate variable', draft => {
      copyVarId = duplicateVariables(draft, 'base', [baseVarId])[0]
    })
    const dupExport = JSON.parse(exportVariableModeTokens(editor.state.doc, 'base', 'Default').json)
    expect(dupExport.space['base copy']).toMatchObject({ $type: 'dimension', $value: { value: 1, unit: 'rem' } })

    // 4. Delete mode (unreferenced) prunes Compact from both base & collection metadata tables.
    editor.change('Delete Compact mode', draft => {
      delete draft.designSystem!.collections.brand.overrides![baseVarId].Compact
      deleteVariableMode(draft, 'base', 'Compact')
    })
    const baseMetaAfterDelMode = editor.state.doc.designSystem?.sketchContainers?.['com.futureox.dtcgTokens'] as Record<string, Record<string, unknown>>
    expect(Object.hasOwn(baseMetaAfterDelMode[baseVarId], 'Compact')).toBe(false)

    // 5. Force delete mode also prunes metadata cleanly.
    editor.change('Add and force-delete mode', draft => {
      addVariableMode(draft, 'base', 'Temp', 'Default')
      draft.designSystem!.activeModes.base = 'Temp'
      forceDeleteVariableMode(draft, 'base', 'Temp')
    })
    const metaAfterForceMode = editor.state.doc.designSystem?.sketchContainers?.['com.futureox.dtcgTokens'] as Record<string, Record<string, unknown>>
    expect(Object.hasOwn(metaAfterForceMode[baseVarId], 'Temp')).toBe(false)

    // 6. deleteVariable & forceDeleteVariable prune variable keys from both tables.
    editor.change('Delete duplicated var', draft => deleteVariable(draft, copyVarId))
    editor.change('Force delete base var', draft => forceDeleteVariable(draft, baseVarId))
    const metaAfterDelVar = editor.state.doc.designSystem?.sketchContainers?.['com.futureox.dtcgTokens'] as Record<string, Record<string, unknown>>
    expect(Object.hasOwn(metaAfterDelVar, copyVarId)).toBe(false)
    expect(Object.hasOwn(metaAfterDelVar, baseVarId)).toBe(false)
    expect(Object.hasOwn(metaAfterDelVar, keepVarId)).toBe(true)
    expect(editor.state.doc.designSystem?.sketchContainers?.['com.futureox.dtcgCollectionTokens']).toBeUndefined()

    // 7. forceDeleteVariableCollection cleans up all remaining DTCG tables while preserving unrelated sketchContainers keys.
    editor.change('Force delete base collection', draft => forceDeleteVariableCollection(draft, 'base'))
    expect(editor.state.doc.designSystem?.sketchContainers?.['com.futureox.dtcgTokens']).toBeUndefined()
    expect(editor.state.doc.designSystem?.sketchContainers?.['com.futureox.dtcgCollectionTokens']).toBeUndefined()
    expect(editor.state.doc.designSystem?.sketchContainers?.figDocument).toEqual({ source: 'figma' })

    // 8. Non-force deleteVariableCollection cleans up empty collection metadata too.
    editor.change('Delete brand collection', draft => deleteVariableCollection(draft, 'brand'))
    expect(editor.state.doc.designSystem?.sketchContainers?.['com.futureox.dtcgTokens']).toBeUndefined()

    // Binary persistence + undo sanity.
    editor.undo()
    const roundtripped = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.state.doc)))
    expect(roundtripped.designSystem?.collections.brand).toBeDefined()
  })

  test('importVariableModeTokens validates Tokens Studio descriptions and com.figma.scopes, and rejects circular aliases', () => {
    const doc = blank('Token validation')
    doc.schemaVersion = 6
    const sys = (doc.designSystem = emptySystem())
    sys.collections.c = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.c = 'Default'

    const before = JSON.stringify(doc)
    // Invalid Tokens Studio description with control character (\x00).
    expect(() =>
      importVariableModeTokens(
        doc,
        'c',
        JSON.stringify({ spacing: { type: 'number', value: 12, description: 'bad\u0000control' } }),
      ),
    ).toThrow('变量描述无效')
    expect(JSON.stringify(doc)).toBe(before)

    // Invalid Tokens Studio description exceeding 4096 bytes.
    expect(() =>
      importVariableModeTokens(
        doc,
        'c',
        JSON.stringify({ spacing: { type: 'number', value: 12, description: 'x'.repeat(4097) } }),
      ),
    ).toThrow('变量描述无效')
    expect(JSON.stringify(doc)).toBe(before)

    // Unknown com.figma.scopes rejected cleanly instead of hiding the variable forever.
    expect(() =>
      importVariableModeTokens(
        doc,
        'c',
        JSON.stringify({
          accent: {
            $type: 'color',
            $value: '#2563eb',
            $extensions: { 'com.figma.scopes': ['TOTALLY_FAKE_SCOPE'] },
          },
        }),
      ),
    ).toThrow('变量范围无效')
    expect(JSON.stringify(doc)).toBe(before)

    // Cross-kind scope rejected cleanly (WIDTH_HEIGHT is invalid on color).
    expect(() =>
      importVariableModeTokens(
        doc,
        'c',
        JSON.stringify({
          accent: {
            $type: 'color',
            $value: '#2563eb',
            $extensions: { 'com.figma.scopes': ['WIDTH_HEIGHT'] },
          },
        }),
      ),
    ).toThrow('变量范围无效')
    expect(JSON.stringify(doc)).toBe(before)

    // Non-array com.figma.scopes rejected cleanly.
    expect(() =>
      importVariableModeTokens(
        doc,
        'c',
        JSON.stringify({
          accent: {
            $type: 'color',
            $value: '#2563eb',
            $extensions: { 'com.figma.scopes': 'ALL_FILLS' },
          },
        }),
      ),
    ).toThrow('变量范围无效')
    expect(JSON.stringify(doc)).toBe(before)

    // Negative control: circular aliases still fail closed.
    expect(() =>
      importVariableModeTokens(
        doc,
        'c',
        JSON.stringify({
          a: { $type: 'number', $value: '{b}' },
          b: { $type: 'number', $value: '{a}' },
        }),
      ),
    ).toThrow()
    expect(JSON.stringify(doc)).toBe(before)

    // Valid Tokens Studio description + valid scopes + ALL_SCOPES import cleanly.
    importVariableModeTokens(
      doc,
      'c',
      JSON.stringify({
        spacing: { type: 'number', value: 12, description: 'Line1\r\nLine2' },
        accent: {
          $type: 'color',
          $value: '#2563eb',
          $extensions: { 'com.figma.scopes': ['SHAPE_FILL', 'FRAME_FILL'] },
        },
        openColor: {
          $type: 'color',
          $value: '#10b981',
          $extensions: { 'com.figma.scopes': ['ALL_SCOPES'] },
        },
      }),
    )
    const vars = Object.values(doc.designSystem!.variables)
    expect(vars.find(v => v.name === 'spacing')?.description).toBe('Line1\nLine2')
    expect(vars.find(v => v.name === 'accent')?.scopes).toEqual(['FRAME_FILL', 'SHAPE_FILL'])
    expect(vars.find(v => v.name === 'openColor')?.scopes).toBeUndefined()
  })

  test('VariablesPanel exposes opt-in Display P3 import control (default reject, opt-in enable-document and convert-to-srgb)', async () => {
    const p3Payload = JSON.stringify({
      p3Brand: { $type: 'color', $value: { colorSpace: 'display-p3', components: [1, 0.2, 0.1], alpha: 0.9 } },
    })
    const makeFile = () => ({
      name: 'p3.tokens.json',
      size: p3Payload.length,
      text: async () => p3Payload,
    }) as unknown as File

    const makeEditor = () => {
      const doc = blank('P3 UI import')
      doc.schemaVersion = 6
      const sys = (doc.designSystem = emptySystem())
      sys.collections.c = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
      sys.activeModes.c = 'Default'
      return track(doc)
    }

    const triggerImport = async (container: HTMLElement) => {
      const input = container.querySelector<HTMLInputElement>('input[type="file"][aria-label="导入模式 JSON"]')!
      expect(input).not.toBeNull()
      Object.defineProperty(input, 'files', { configurable: true, value: [makeFile()] })
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }))
        await Promise.resolve()
        await Promise.resolve()
      })
    }

    // 1. Default policy is 'error' (fail closed).
    const ed1 = makeEditor()
    await act(async () => { root!.render(<VariablesPanel editor={ed1} />) })
    const p3Select = host!.querySelector<HTMLButtonElement>('[data-testid="variables-import-display-p3"]')!
    expect(p3Select).not.toBeNull()
    await triggerImport(host!)
    expect(ed1.state.doc.colorManagement).toBeUndefined()
    expect(Object.keys(ed1.state.doc.designSystem!.variables)).toHaveLength(0)
    expect(host!.querySelector('[role="alert"]')?.textContent).toContain('Display P3')

    // 2. Opt in to 'enable-document' imports Display P3 and upgrades document color management.
    await act(async () => { p3Select.click() })
    const menu1 = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="Display P3 导入选项"]')!
    await act(async () => { menu1.querySelector<HTMLButtonElement>('[data-value="enable-document"]')!.click() })
    await triggerImport(host!)
    expect(ed1.state.doc.colorManagement?.documentSpace).toBe('display-p3')
    expect(Object.values(ed1.state.doc.designSystem!.variables).find(v => v.name === 'p3Brand')?.values.Default)
      .toBe('color(display-p3 1 0.2 0.1 / 0.9)')

    // 3. Opt in to 'convert-to-srgb' converts without upgrading document color management.
    const ed2 = makeEditor()
    await act(async () => { root!.render(<VariablesPanel key="ed2" editor={ed2} />) })
    const p3Select2 = host!.querySelector<HTMLButtonElement>('[data-testid="variables-import-display-p3"]')!
    await act(async () => { p3Select2.click() })
    const menu2 = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="Display P3 导入选项"]')!
    await act(async () => { menu2.querySelector<HTMLButtonElement>('[data-value="convert-to-srgb"]')!.click() })
    await triggerImport(host!)
    expect(ed2.state.doc.colorManagement).toBeUndefined()
    const convertedVal = Object.values(ed2.state.doc.designSystem!.variables).find(v => v.name === 'p3Brand')?.values.Default
    expect(String(convertedVal)).toMatch(/^#|^color\(srgb /)
  })

  test('variableVisibleForBinding treats gradient stops identically to solid fills when nodeKind is undefined or concrete', () => {
    const textOnly = { kind: 'color', scopes: ['TEXT_FILL'] }
    const shapeOnly = { kind: 'color', scopes: ['SHAPE_FILL'] }
    const frameOnly = { kind: 'color', scopes: ['FRAME_FILL'] }
    const allFills = { kind: 'color', scopes: ['ALL_FILLS'] }
    const strokeOnly = { kind: 'color', scopes: ['STROKE_COLOR'] }
    const unscoped = { kind: 'color' }

    // Unknown nodeKind: only universal ALL_FILLS (or unscoped) is safe for BOTH solid fills and gradient stops.
    for (const v of [textOnly, shapeOnly, frameOnly, strokeOnly]) {
      expect(variableVisibleForBinding(v, 'fills.0.color')).toBe(false)
      expect(variableVisibleForBinding(v, 'fills.0.stops.0.color')).toBe(false)
    }
    for (const v of [allFills, unscoped]) {
      expect(variableVisibleForBinding(v, 'fills.0.color')).toBe(true)
      expect(variableVisibleForBinding(v, 'fills.0.stops.0.color')).toBe(true)
    }

    // Concrete nodeKind matches layer fill scope identically for solid fills and gradient stops.
    expect(variableVisibleForBinding(shapeOnly, 'fills.0.stops.0.color', 'rectangle')).toBe(true)
    expect(variableVisibleForBinding(textOnly, 'fills.0.stops.0.color', 'rectangle')).toBe(false)
    expect(variableVisibleForBinding(textOnly, 'fills.0.stops.0.color', 'text')).toBe(true)
    expect(variableVisibleForBinding(frameOnly, 'fills.0.stops.0.color', 'frame')).toBe(true)
    expect(variableVisibleForBinding(frameOnly, 'fills.0.stops.0.color', 'rectangle')).toBe(false)

    // Stroke solid color and stroke gradient stops stay aligned on STROKE_COLOR.
    expect(variableVisibleForBinding(strokeOnly, 'strokes.0.paint.color')).toBe(true)
    expect(variableVisibleForBinding(strokeOnly, 'strokes.0.paint.stops.0.color')).toBe(true)
    expect(variableVisibleForBinding(allFills, 'strokes.0.paint.stops.0.color')).toBe(false)
  })
})

describe('#7483 Vector edge insert drag gestures, VectorBrushPanel protected-page filtering, rounded vectorGeometry & frame background extraction', () => {
  test('vector edge insert drag applies Shift 45° snap, Alt/Cmd break latching, and same-orientation mirrored handles', () => {
    const doc = blank('Insert drag 7483')
    const line = node('vector', 0, 0, 100, 20)
    line.network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 100, y: 0 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'nonzero',
    }
    doc.nodes[line.id] = line
    doc.pages[0].children = [line.id]
    const editor = track(doc)
    editor.begin('insert point')

    const insertSetup = beginVectorEdgeInsert(editor.state.doc.nodes[line.id], 'e0', { x: 50, y: 0 }, false)!
    expect(insertSetup).not.toBeNull()
    const makeDrag = (split: Network, vertexId: string): Drag => ({
      pointerId: 1,
      pointerButton: 0,
      session: editor.sessionGeneration,
      page: editor.state.page,
      kind: 'insert',
      start: { x: 50, y: 0 },
      screen: { x: 50, y: 0 },
      view: { ...editor.state.view },
      ids: [line.id],
      originalIds: [line.id],
      sourceDocument: editor.state.doc,
      sourceParents: editor.parentMap(),
      sourceEntries: [],
      parentMatrices: {},
      matrices: {},
      sizes: {
        [line.id]: {
          width: line.width,
          height: line.height,
          transform: [...line.transform],
          sizing: line.sizing,
          network: line.network,
        },
      },
      box: { x: 0, y: 0, width: 100, height: 20 },
      node: structuredClone(editor.state.doc.nodes[line.id]),
      insertSplit: structuredClone(split),
      insertNetwork: structuredClone(split),
      insertVertex: vertexId,
      originSelection: [line.id],
      moved: true,
      lastSpace: false,
    })

    // 1. Shift snaps ~18.4° drag (50,0)->(80,10) to exact 0° horizontal (y === 0).
    const shiftDrag = makeDrag(insertSetup.network, insertSetup.vertexId)
    previewVectorVertexDrag(
      editor,
      shiftDrag,
      { x: 80, y: 10 },
      { x: 80, y: 10 },
      { shiftKey: true, altKey: false, ctrlKey: false, metaKey: false },
      'figma',
    )
    const outEdge = shiftDrag.insertNetwork!.edges.find(e => e.from === insertSetup.vertexId)!
    const inEdge = shiftDrag.insertNetwork!.edges.find(e => e.to === insertSetup.vertexId)!
    const insertedAnchor = shiftDrag.insertNetwork!.vertices.find(v => v.id === insertSetup.vertexId)!
    expect(outEdge.c1!.y).toBeCloseTo(0, 8)
    expect(outEdge.c1!.x).toBeGreaterThan(75)
    expect(inEdge.c2!.y).toBeCloseTo(0, 8)
    expect(inEdge.c2!.x).toBeCloseTo(2 * insertedAnchor.x - outEdge.c1!.x, 8)
    expect(shiftDrag.insertNetwork!.curveModes?.[insertSetup.vertexId]).toBe('mirrored')

    // Shift also snaps ~43° drag (50,0)->(80,28) to exact 45°.
    previewVectorVertexDrag(
      editor,
      shiftDrag,
      { x: 80, y: 28 },
      { x: 80, y: 28 },
      { shiftKey: true, altKey: false, ctrlKey: false, metaKey: false },
      'figma',
    )
    const out45 = shiftDrag.insertNetwork!.edges.find(e => e.from === insertSetup.vertexId)!
    expect(out45.c1!.x - insertedAnchor.x).toBeCloseTo(out45.c1!.y - insertedAnchor.y, 8)

    // 2. Alt/Cmd breaks handle symmetry and latches across modifier release.
    for (const [uiMode, mods] of [
      ['figma', { shiftKey: false, altKey: true, ctrlKey: false, metaKey: false }],
      ['sketch', { shiftKey: false, altKey: false, ctrlKey: false, metaKey: true }],
    ] as const) {
      const altDrag = makeDrag(insertSetup.network, insertSetup.vertexId)
      previewVectorVertexDrag(editor, altDrag, { x: 80, y: 15 }, { x: 80, y: 15 }, mods, uiMode)
      const primary = altDrag.insertNetwork!.edges.find(e => e.from === insertSetup.vertexId)!
      const opposite = altDrag.insertNetwork!.edges.find(e => e.to === insertSetup.vertexId)!
      expect(primary.c1!.x).toBeCloseTo(insertedAnchor.x + 30, 8)
      expect(primary.c1!.y).toBeCloseTo(15, 8)
      expect(opposite.c2).toBeUndefined()
      expect(altDrag.insertNetwork!.curveModes?.[insertSetup.vertexId]).toBe('independent')

      // Releasing Alt/Cmd mid-drag keeps opposite broken (latched).
      previewVectorVertexDrag(
        editor,
        altDrag,
        { x: 90, y: 25 },
        { x: 90, y: 25 },
        { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false },
        uiMode,
      )
      const primaryAfter = altDrag.insertNetwork!.edges.find(e => e.from === insertSetup.vertexId)!
      const oppositeAfter = altDrag.insertNetwork!.edges.find(e => e.to === insertSetup.vertexId)!
      expect(primaryAfter.c1!.x).toBeCloseTo(insertedAnchor.x + 40, 8)
      expect(primaryAfter.c1!.y).toBeCloseTo(25, 8)
      expect(oppositeAfter.c2).toBeUndefined()
      expect(altDrag.insertNetwork!.curveModes?.[insertSetup.vertexId]).toBe('independent')

      // Mid-drag break: pull mirrored handles first, then hold Alt/Cmd to freeze opposite handle.
      const midBreakDrag = makeDrag(insertSetup.network, insertSetup.vertexId)
      previewVectorVertexDrag(
        editor,
        midBreakDrag,
        { x: 80, y: 10 },
        { x: 80, y: 10 },
        { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false },
        uiMode,
      )
      const mirroredBeforeBreak = { ...midBreakDrag.insertNetwork!.edges.find(e => e.to === insertSetup.vertexId)!.c2! }
      previewVectorVertexDrag(editor, midBreakDrag, { x: 90, y: 30 }, { x: 90, y: 30 }, mods, uiMode)
      expect(midBreakDrag.insertNetwork!.edges.find(e => e.to === insertSetup.vertexId)!.c2).toEqual(mirroredBeforeBreak)
      expect(midBreakDrag.insertNetwork!.edges.find(e => e.from === insertSetup.vertexId)!.c1!.y).toBeCloseTo(30, 8)
      expect(midBreakDrag.insertNetwork!.curveModes?.[insertSetup.vertexId]).toBe('independent')
    }

    // 3. Same-orientation incident edges: both edges with `from === vertexId` AND both with `to === vertexId`
    //    must receive opposite mirrored handles (never collapsing into a same-direction cusp).
    const bothOutgoing: Network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'vMid', x: 50, y: 0 },
        { id: 'v1', x: 100, y: 0 },
      ],
      edges: [
        { id: 'ea', from: 'vMid', to: 'v1' },
        { id: 'eb', from: 'vMid', to: 'v0' },
      ],
      fillRule: 'nonzero',
    }
    const outDrag = makeDrag(bothOutgoing, 'vMid')
    previewVectorVertexDrag(
      editor,
      outDrag,
      { x: 80, y: 12 },
      { x: 80, y: 12 },
      { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false },
      'figma',
    )
    const ea = outDrag.insertNetwork!.edges.find(e => e.id === 'ea')!
    const eb = outDrag.insertNetwork!.edges.find(e => e.id === 'eb')!
    expect(ea.c1).toEqual({ x: 80, y: 12 })
    expect(eb.c1).toEqual({ x: 20, y: -12 })
    expect(outDrag.insertNetwork!.curveModes?.vMid).toBe('mirrored')

    const bothIncoming: Network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'vMid', x: 50, y: 0 },
        { id: 'v1', x: 100, y: 0 },
      ],
      edges: [
        { id: 'ec', from: 'v0', to: 'vMid' },
        { id: 'ed', from: 'v1', to: 'vMid' },
      ],
      fillRule: 'nonzero',
    }
    const inDrag = makeDrag(bothIncoming, 'vMid')
    previewVectorVertexDrag(
      editor,
      inDrag,
      { x: 80, y: 12 },
      { x: 80, y: 12 },
      { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false },
      'figma',
    )
    const ec = inDrag.insertNetwork!.edges.find(e => e.id === 'ec')!
    const ed = inDrag.insertNetwork!.edges.find(e => e.id === 'ed')!
    expect(ec.c2).toEqual({ x: 80, y: 12 })
    expect(ed.c2).toEqual({ x: 20, y: -12 })
    expect(inDrag.insertNetwork!.curveModes?.vMid).toBe('mirrored')

    editor.cancel()
  })

  test('VectorBrushPanel excludes external library, Figma internal, and Sketch auxiliary protected pages while keeping editable pages', async () => {
    const doc = blank('Brush protected pages')
    doc.schemaVersion = 6
    const guide = node('vector', 0, 0, 120, 20)
    guide.name = 'Guide'
    guide.network = pathNetwork('M0 10L120 10')
    guide.fills = [paint('#111827')]

    const localStar = node('star', 10, 40, 24, 24)
    localStar.name = 'LocalStar'
    localStar.fills = [paint('#2563eb')]

    const secretLibRect = node('rectangle', 0, 0, 20, 20)
    secretLibRect.name = 'SecretLibRect'
    secretLibRect.fills = [paint('#dc2626')]
    const libPageId = uid()

    const internalRect = node('rectangle', 0, 0, 20, 20)
    internalRect.name = 'InternalHiddenRect'
    internalRect.fills = [paint('#9333ea')]
    const internalPageId = uid()

    const auxRect = node('rectangle', 0, 0, 20, 20)
    auxRect.name = 'SketchAuxRect'
    auxRect.fills = [paint('#ea580c')]
    const auxPageId = uid()

    const page2Star = node('star', 0, 0, 20, 20)
    page2Star.name = 'Page2UserStar'
    page2Star.fills = [paint('#16a34a')]
    const page2Id = uid()

    doc.designSystem = emptySystem()
    doc.designSystem.libraries.lib1 = {
      name: 'External',
      version: 1,
      digest: 'deadbeef',
      componentIds: [],
      nodeMap: { r1: secretLibRect.id },
      pageId: libPageId,
    }
    doc.designSystem.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [internalPageId] },
      sketchAuxiliaryPages: { [auxPageId]: true },
    }

    for (const item of [guide, localStar, secretLibRect, internalRect, auxRect, page2Star]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [guide.id, localStar.id]
    doc.pages.push(
      { id: libPageId, name: 'External Library', children: [secretLibRect.id], background: '#ffffff' },
      { id: internalPageId, name: 'Internal', children: [internalRect.id], background: '#ffffff' },
      { id: auxPageId, name: 'Sketch Aux', children: [auxRect.id], background: '#ffffff' },
      { id: page2Id, name: 'Page 2', children: [page2Star.id], background: '#ffffff' },
    )

    const editor = track(doc)
    await act(async () => {
      root!.render(<VectorBrushPanel editor={editor} node={editor.state.doc.nodes[guide.id]} />)
    })
    const details = host!.querySelector('details')!
    await act(async () => {
      details.open = true
      details.dispatchEvent(new Event('toggle'))
    })
    const { trigger } = openSelectAndChoose(host!, '笔刷源图形', '')
    await act(async () => { trigger.click() })
    const menu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="笔刷源图形"]')!
    const optionValues = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(el => el.dataset.value)
    expect(optionValues).toContain(localStar.id)
    expect(optionValues).toContain(page2Star.id)
    expect(optionValues.indexOf(localStar.id)).toBeLessThan(optionValues.indexOf(page2Star.id))
    expect(optionValues).not.toContain(secretLibRect.id)
    expect(optionValues).not.toContain(internalRect.id)
    expect(optionValues).not.toContain(auxRect.id)
  })

  test('standalone rounded closed vector (vectorGeometry without network) is accepted as brush source and open vectorGeometry is rejected', async () => {
    const doc = blank('Rounded vectorGeometry brush')
    const guide = node('vector', 0, 0, 160, 20)
    guide.name = 'Guide'
    guide.network = pathNetwork('M0 10L160 10')
    guide.fills = [paint('#111827')]

    const rounded = node('vector', 20, 40, 40, 24)
    rounded.name = 'RoundedBadge'
    rounded.network = pathNetwork('M0 0L40 0L40 24L0 24Z')
    rounded.fills = [paint('#3b82f6')]
    const corner = editablePointCorner(rounded, rounded.network, rounded.network.vertices[0].id)!
    expect(corner).toBeDefined()
    setEditablePointCorner(rounded, corner, 8)
    expect(rounded.network).toBeUndefined()
    expect(rounded.vectorGeometry?.fill.length).toBeGreaterThan(0)

    const openGeom = node('vector', 80, 40, 40, 20)
    openGeom.name = 'OpenGeom'
    openGeom.fills = [paint('#ef4444')]
    openGeom.vectorGeometry = {
      fillRule: 'nonzero',
      fill: [{ move: [0, 0] }, { line: [40, 0] }, { line: [40, 20] }],
    }

    for (const item of [guide, rounded, openGeom]) doc.nodes[item.id] = item
    doc.pages[0].children = [guide.id, rounded.id, openGeom.id]

    const editor = track(doc)
    const liveRounded = editor.state.doc.nodes[rounded.id]
    const liveOpen = editor.state.doc.nodes[openGeom.id]

    // Works both without and with kernelSvgPaths.
    expect(isCompoundBrushCandidate(editor.state.doc, liveRounded, guide.id)).toBe(true)
    expect(isCompoundBrushCandidate(editor.state.doc, liveRounded, guide.id, kernelSvgPaths)).toBe(true)
    expect(isCompoundBrushCandidate(editor.state.doc, liveOpen, guide.id)).toBe(false)
    expect(isCompoundBrushCandidate(editor.state.doc, liveOpen, guide.id, kernelSvgPaths)).toBe(false)
    expect(() => extractBrushSourcePayload(editor.state.doc, openGeom.id)).toThrow('矢量笔刷源图形必须为闭合轮廓')

    for (const svgPaths of [undefined, kernelSvgPaths]) {
      const payload = extractBrushSourcePayload(editor.state.doc, rounded.id, svgPaths)
      expect(payload.source.edges.length).toBeGreaterThanOrEqual(4)
      expect(payload.source.edges.some(edge => !!edge.c1 || !!edge.c2)).toBe(true)
      const probe = structuredClone(editor.state.doc.nodes[guide.id])
      probe.vectorBrush = defaultVectorBrush(payload.source)
      expect(() => validateVectorBrush(probe)).not.toThrow()
    }

    // Commits cleanly through real Rust WASM Editor and appears in VectorBrushPanel dropdown.
    const payload = extractBrushSourcePayload(editor.state.doc, rounded.id, kernelSvgPaths)
    const committed = editor.updateProperties(
      [guide.id],
      n => { n.vectorBrush = defaultVectorBrush(payload.source) },
      '应用圆角矢量笔刷',
    )
    expect(committed.status).toBe('committed')
    expect(kernelSvgPaths(editor.state.doc.nodes[guide.id])?.fill.length).toBeGreaterThan(20)

    await act(async () => {
      root!.render(<VectorBrushPanel editor={editor} node={editor.state.doc.nodes[guide.id]} />)
    })
    const { trigger } = openSelectAndChoose(host!, '笔刷源图形', '')
    await act(async () => { trigger.click() })
    const menu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="笔刷源图形"]')!
    expect(menu.querySelector(`[role="option"][data-value="${rounded.id}"]`)).not.toBeNull()
    expect(menu.querySelector(`[role="option"][data-value="${openGeom.id}"]`)).toBeNull()
  })

  test('frame background fill is extracted as the bottommost compound brush layer while respecting sketchOmitFrameFillInExport and visibility', () => {
    const doc = blank('Frame background brush')
    const guide = node('vector', 0, 0, 160, 20)
    guide.network = pathNetwork('M0 10L160 10')
    guide.fills = [paint('#111827')]

    const badge = node('frame', 20, 40, 40, 24)
    badge.name = 'ColoredBadge'
    badge.fills = [paint('#0000ff')]
    const dot = node('ellipse', 14, 6, 12, 12)
    dot.name = 'YellowDot'
    dot.fills = [paint('#ffff00')]
    badge.children = [dot.id]

    const emptyColoredFrame = node('frame', 80, 40, 24, 24)
    emptyColoredFrame.name = 'SolidFrame'
    emptyColoredFrame.fills = [paint('#22c55e')]

    const omittedFrame = node('frame', 120, 40, 40, 24)
    omittedFrame.name = 'OmittedBadge'
    omittedFrame.fills = [paint('#0000ff')]
    const omittedDot = node('ellipse', 14, 6, 12, 12)
    omittedDot.fills = [paint('#ffff00')]
    omittedFrame.children = [omittedDot.id]
    setSketchFrameFillIncludedInExport(doc, omittedFrame, false)

    const emptyHiddenFillFrame = node('frame', 180, 40, 24, 24)
    emptyHiddenFillFrame.fills = [{ ...paint('#ff0000'), visible: false }]

    for (const item of [guide, badge, dot, emptyColoredFrame, omittedFrame, omittedDot, emptyHiddenFillFrame]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [guide.id, badge.id, emptyColoredFrame.id, omittedFrame.id, emptyHiddenFillFrame.id]

    expect(isCompoundBrushCandidate(doc, badge, guide.id)).toBe(true)
    expect(isCompoundBrushCandidate(doc, emptyColoredFrame, guide.id)).toBe(true)
    expect(isCompoundBrushCandidate(doc, emptyHiddenFillFrame, guide.id)).toBe(false)

    const badgePayload = extractBrushSourcePayload(doc, badge.id, kernelSvgPaths)
    expect(badgePayload.layers).toHaveLength(2)
    expect(badgePayload.layers?.map(layer => layer.color)).toEqual(['#0000ff', '#ffff00'])
    expect(badgePayload.sourceBounds).toEqual([0, 0, 40, 24])

    const emptyFramePayload = extractBrushSourcePayload(doc, emptyColoredFrame.id, kernelSvgPaths)
    expect(emptyFramePayload.layers).toHaveLength(1)
    expect(emptyFramePayload.layers?.[0]?.color).toBe('#22c55e')

    // Respects sketchOmitFrameFillInExport: only child yellow dot is extracted.
    const omittedPayload = extractBrushSourcePayload(doc, omittedFrame.id, kernelSvgPaths)
    expect(omittedPayload.layers).toHaveLength(1)
    expect(omittedPayload.layers?.[0]?.color).toBe('#ffff00')

    // Commits cleanly through real Rust WASM Editor and paints both layers in bottom-to-top order.
    const editor = track(doc)
    const committed = editor.updateProperties(
      [guide.id],
      n => {
        n.vectorBrush = {
          ...defaultVectorBrush(badgePayload.source),
          mode: 'stretch',
          layers: badgePayload.layers,
          sourceBounds: badgePayload.sourceBounds,
        }
      },
      '应用画框复合笔刷',
    )
    expect(committed.status).toBe('committed')
    expect(kernelSvgPaths(editor.state.doc.nodes[guide.id])?.layers?.map(layer => layer.color)).toEqual([
      '#0000ff',
      '#ffff00',
    ])
  })
})

describe('#7459 Sketch multi-select duplicate Z-order batches copies above originals while preserving Figma interleaved order', () => {
  function sixLayerFixture() {
    const doc = blank('Duplicate Z-order 7459')
    // Storage order (bottom to top) so Layer List (top to bottom) is:
    // Flag, Card Delta, Card Gamma, Draft Helper, Card Beta, Card Alpha
    const names = ['Card Alpha', 'Card Beta', 'Draft Helper', 'Card Gamma', 'Card Delta', 'Flag']
    const layers = names.map((name, index) => {
      const rect = node('rectangle', 20 + index * 30, 20, 40, 30)
      rect.name = name
      doc.nodes[rect.id] = rect
      return rect
    })
    doc.pages[0].children = layers.map(layer => layer.id)
    return { doc, layers }
  }

  test('Sketch ⌘D places all 6 copies together as one contiguous block above originals (and survives undo, redo, save/reopen)', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { doc, layers } = sixLayerFixture()
    const editor = track(doc)
    const originalIds = layers.map(l => l.id)
    const before = editor.state.doc

    // Select in scrambled order (simulating non-monotonic multi-select) and duplicate.
    const scrambled = [originalIds[5], originalIds[0], originalIds[3], originalIds[1], originalIds[4], originalIds[2]]
    editor.select(scrambled)
    const result = editor.duplicate()
    expect(result?.status).toBe('committed')

    const childrenAfter = editor.state.doc.pages[0].children
    expect(childrenAfter).toHaveLength(12)
    // Bottom 6 are the original block untouched in exact order.
    expect(childrenAfter.slice(0, 6)).toEqual(originalIds)
    // Top 6 are the copy block in the exact same relative order as originals.
    const copyBlockNames = childrenAfter.slice(6).map(id => editor.state.doc.nodes[id].name)
    expect(copyBlockNames).toEqual([
      'Card Alpha Copy',
      'Card Beta Copy',
      'Draft Helper Copy',
      'Card Gamma Copy',
      'Card Delta Copy',
      'Flag Copy',
    ])

    // Displayed Layer List (top-to-bottom) shows 6 copies together above 6 originals together.
    const displayedNames = displayedLayerChildren(undefined, childrenAfter).map(id => editor.state.doc.nodes[id].name)
    expect(displayedNames).toEqual([
      'Flag Copy',
      'Card Delta Copy',
      'Card Gamma Copy',
      'Draft Helper Copy',
      'Card Beta Copy',
      'Card Alpha Copy',
      'Flag',
      'Card Delta',
      'Card Gamma',
      'Draft Helper',
      'Card Beta',
      'Card Alpha',
    ])

    // Undo restores original 6 layers and original selection; redo restores batched Z-order.
    const duplicatedDoc = editor.state.doc
    const copySelection = [...editor.state.selection]
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.state.selection).toEqual(scrambled)
    editor.redo()
    expect(editor.state.doc).toEqual(duplicatedDoc)
    expect(editor.state.selection).toEqual(copySelection)

    // Binary save/reopen retains exact contiguous Z-order.
    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.state.doc)))
    expect(reopened.pages[0].children).toEqual(childrenAfter)
  })

  test('Sketch non-contiguous subset, behindSource, multi-parent, duplicateOffset and automation node.duplicate all batch per parent', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Sketch subset & multi-parent')
    const makeRect = (name: string, x: number) => {
      const r = node('rectangle', x, 10, 20, 20)
      r.name = name
      doc.nodes[r.id] = r
      return r
    }
    const [u0, a, u1, b, u2, c, u3] = ['U0', 'A', 'U1', 'B', 'U2', 'C', 'U3'].map((name, i) => makeRect(name, i * 25))
    const frame = node('frame', 0, 100, 200, 100)
    frame.name = 'Container'
    const [f1, f2] = ['F1', 'F2'].map((name, i) => makeRect(name, i * 25))
    frame.children = [f1.id, f2.id]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [u0.id, a.id, u1.id, b.id, u2.id, c.id, u3.id, frame.id]

    const editor = track(doc)
    // Non-contiguous subset {C, A, B} plus siblings {F2, F1} in another parent.
    editor.select([c.id, a.id, b.id, f2.id, f1.id])
    editor.duplicate()
    const pageNames = editor.state.doc.pages[0].children.map(id => editor.state.doc.nodes[id].name)
    expect(pageNames).toEqual(['U0', 'A', 'U1', 'B', 'U2', 'C', 'A Copy', 'B Copy', 'C Copy', 'U3', 'Container'])
    const frameNames = editor.state.doc.nodes[frame.id].children.map(id => editor.state.doc.nodes[id].name)
    expect(frameNames).toEqual(['F1', 'F2', 'F1 Copy', 'F2 Copy'])

    // behindSource places the contiguous copy batch immediately below the bottommost selected original.
    editor.undo()
    editor.select([c.id, a.id, b.id])
    editor.duplicate(true)
    const behindNames = editor.state.doc.pages[0].children.map(id => editor.state.doc.nodes[id].name)
    expect(behindNames).toEqual(['U0', 'A Copy', 'B Copy', 'C Copy', 'A', 'U1', 'B', 'U2', 'C', 'U3', 'Container'])

    // duplicateOffset=true still batches copies together.
    editor.undo()
    sketchLayerPreference.set({ duplicateOffset: true, renameDuplicates: false })
    editor.select([a.id, c.id])
    editor.duplicate()
    const offsetNames = editor.state.doc.pages[0].children.map(id => editor.state.doc.nodes[id].name)
    expect(offsetNames).toEqual(['U0', 'A', 'U1', 'B', 'U2', 'C', 'A', 'C', 'U3', 'Container'])

    // Automation node.duplicate in Sketch mode matches UI contiguous batching.
    editor.undo()
    sketchLayerPreference.reset()
    const api = createDesignAutomation(editor)
    const response = api.execute({
      method: 'node.duplicate',
      params: { ids: [c.id, a.id, b.id] },
      documentId: editor.state.doc.id,
      session: editor.sessionGeneration,
      expectedRevision: editor.state.version,
    })
    expect(response.ok).toBe(true)
    const mcpNames = editor.state.doc.pages[0].children.map(id => editor.state.doc.nodes[id].name)
    expect(mcpNames).toEqual(['U0', 'A', 'U1', 'B', 'U2', 'C', 'A Copy', 'B Copy', 'C Copy', 'U3', 'Container'])
  })

  test('Figma negative control: multi-select ⌘D preserves per-item interleaved copy/original pairs', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const { doc, layers } = sixLayerFixture()
    const editor = track(doc)
    const originalIds = layers.map(l => l.id)
    editor.select(originalIds)
    const result = editor.duplicate()
    expect(result?.status).toBe('committed')

    const childrenAfter = editor.state.doc.pages[0].children
    expect(childrenAfter).toHaveLength(12)
    // Interleaved pairs: [orig0, copy0, orig1, copy1, ...]
    for (let i = 0; i < 6; i++) {
      expect(childrenAfter[i * 2]).toBe(originalIds[i])
      expect(childrenAfter[i * 2 + 1]).not.toBe(originalIds[i])
      expect(editor.state.doc.nodes[childrenAfter[i * 2 + 1]].name).toBe(layers[i].name)
    }
  })
})
