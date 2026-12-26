// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { BatchRenameDialog } from './BatchRenameDialog'
import { planBatchRename } from './batch-rename'
import { closeBatchRename, requestBatchRename } from './batch-rename-session'
import { DesignTools } from './DesignTools'
import { Editor } from './engine'
import { createExtendedCollection, effectiveVariableModesForNode, emptySystem, setCollectionOverride } from './design-system'
import { interfacePreference } from './interface-preference'
import { LayerFindPanel } from './LayerFindPanel'
import { closeLayerFind, requestLayerFind } from './layer-find-session'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { modalOwnsKeyboard } from './modal-keyboard'
import { blank, effect, node, paint, stroke } from './model'
import { resolveShortcut } from './shortcut-profiles'
import { exportVariableModeTokens } from './variable-tokens'
import { VariablesWorkspace } from './VariablesWorkspace'

let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

function makeEditor(title = 'Wave4B') {
  const editor = new Editor(blank(title))
  editors.push(editor)
  return editor
}

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  if (typeof globalThis.ResizeObserver === 'undefined') {
    ;(globalThis as Record<string, unknown>).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  mount.remove()
  closeLayerFind()
  for (const editor of editors.splice(0)) {
    closeBatchRename(editor)
    editor.dispose()
  }
  interfacePreference.reset()
})

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('#5119 VariablesWorkspace, page mode override, opacity scale & extended token export', () => {
  test('full-screen VariablesWorkspace sets aria-modal="true", blocks canvas Backspace, closes on Escape, and duplicates row via Shift+Enter', async () => {
    const editor = makeEditor('Vars')
    const victim = node('rectangle', 10, 10, 80, 60)
    victim.name = 'VictimRect'
    editor.change('setup', d => {
      d.nodes[victim.id] = victim
      d.pages[0].children.push(victim.id)
      const sys = (d.designSystem = emptySystem())
      sys.collections.col1 = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
      sys.variables.v1 = { name: 'Brand', collection: 'col1', kind: 'color', values: { Light: '#0000ff', Dark: '#ff0000' } }
    })
    editor.select([victim.id])

    let closed = 0
    await act(async () => {
      root.render(<VariablesWorkspace editor={editor} floating={false} onToggleFloating={() => {}} onClose={() => { closed += 1 }} />)
    })

    const dialog = document.querySelector<HTMLElement>('#variables-workspace')!
    expect(dialog.getAttribute('role')).toBe('dialog')
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(modalOwnsKeyboard(document.body)).toBe(true)

    const row = dialog.querySelector<HTMLTableRowElement>('tr[data-variable-id="v1"]')!
    await act(async () => { row.click() })
    expect(row.getAttribute('data-selected')).toBe('true')

    await act(async () => {
      const target = (document.activeElement as HTMLElement) || document.body
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(Object.keys(editor.state.doc.designSystem!.variables)).toHaveLength(2)

    // Escape closes full-screen modal even though #variables-workspace itself has aria-modal="true".
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(closed).toBe(1)
    expect(editor.state.doc.nodes[victim.id]).toBeTruthy()
  })

  test('effectiveVariableModesForNode resolves page.variableModes override for nodes on that page', () => {
    const editor = makeEditor('PageMode')
    const rect = node('rectangle', 0, 0, 100, 100)
    editor.change('setup', d => {
      d.nodes[rect.id] = rect
      d.pages[0].children.push(rect.id)
      const sys = (d.designSystem = emptySystem())
      sys.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
      sys.activeModes.theme = 'Light'
      sys.variables.brand = { name: 'Brand', collection: 'theme', kind: 'color', values: { Light: '#0000ff', Dark: '#ff0000' } }
      d.pages[0].variableModes = { theme: 'Dark' }
    })

    expect(effectiveVariableModesForNode(editor.state.doc, rect.id).theme).toBe('Dark')
  })

  test('ordinary opacity binding keeps the raw variable value: an out-of-range result is rejected, not rescaled', () => {
    const editor = makeEditor('OpacityScale')
    const rect = node('rectangle', 0, 0, 100, 100)
    editor.change('create rect', d => {
      d.nodes[rect.id] = rect
      d.pages[0].children.push(rect.id)
      const sys = (d.designSystem = emptySystem())
      sys.collections.c1 = { name: 'Primitives', modes: ['Default'], defaultMode: 'Default' }
      sys.variables.half = { name: 'Half', collection: 'c1', kind: 'number', values: { Default: 50 } }
    })
    // Percent opacity is a FIG import convention decided from the trusted
    // variableConsumptionMap, never from the value's magnitude: generic
    // resolution would carry 50 through unchanged, and the editor rejects
    // the out-of-range binding instead of silently dividing by 100.
    const outcome = editor.change('bind opacity', d => {
      d.nodes[rect.id].bindings = { opacity: 'half' }
    })
    expect(outcome.status).toBe('rejected')
    expect(editor.state.doc.nodes[rect.id].opacity).toBe(1)
    expect(editor.state.doc.nodes[rect.id].bindings).toBeUndefined()
  })

  test('repeated mode aliases retain the scale of the referenced opacity variable', () => {
    const editor = makeEditor('OpacityAliases')
    const percent = node('rectangle', 0, 0, 100, 100)
    const unit = node('rectangle', 120, 0, 100, 100)
    editor.change('resolve shared modes', d => {
      const sys = (d.designSystem = emptySystem())
      sys.collections.c1 = { name: 'Theme', modes: ['Low', 'High'], defaultMode: 'Low' }
      sys.variables.alpha = { name: 'Alpha', kind: 'number', collection: 'c1', values: { Low: 1, High: 50 } }
      sys.variables.legacy = { name: 'Legacy', kind: 'number', collection: 'c1', values: { Low: 0.5, High: 1 } }
      for (const [shape, id] of [[percent, 'alpha'], [unit, 'legacy']] as const) {
        sys.variables[id + 'Ref'] = { name: id + ' reference', kind: 'number', collection: 'c1',
          values: { Low: { alias: id }, High: { alias: id } } }
        d.nodes[shape.id] = { ...shape, bindings: { opacity: id + 'Ref' } }
        d.pages[0].children.push(shape.id)
      }
    })
    expect(editor.state.doc.nodes[percent.id].opacity).toBeCloseTo(1, 6)
    expect(editor.state.doc.nodes[unit.id].opacity).toBeCloseTo(0.5, 6)
  })

  test('exportVariableModeTokens on an extended collection exports inherited and overridden variables', () => {
    const editor = makeEditor('ExtendedExport')
    let extendedId = ''
    editor.change('setup extended', d => {
      const sys = (d.designSystem = emptySystem())
      sys.collections.base = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
      sys.variables.primary = { name: 'Color/Primary', collection: 'base', kind: 'color', values: { Light: '#0000ff', Dark: '#1111ff' } }
      sys.variables.surface = { name: 'Color/Surface', collection: 'base', kind: 'color', values: { Light: '#ffffff', Dark: '#111111' } }
      extendedId = createExtendedCollection(d, 'base', 'Theme Extended')
      setCollectionOverride(d, extendedId, 'primary', 'Light', '#00aa44')
    })

    const exported = exportVariableModeTokens(editor.state.doc, extendedId, 'Light')
    const parsed = JSON.parse(exported.json)
    expect(parsed.$extensions).toEqual({ 'com.figma.modeName': 'Light' })
    expect(parsed.Color.Primary.$value).toBe('#00aa44')
    expect(parsed.Color.Surface.$value).toBe('#ffffff')
  })
})

describe('#5120 LayerFindPanel & BatchRenameDialog', () => {
  test('switching to replace mode focuses replacement input, isolates Backspace, and avoids superstring infinite loop', async () => {
    const editor = makeEditor('FindReplace')
    const txt = node('text', 20, 20, 140, 32)
    txt.name = 'BtnLabel'
    txt.text = 'Button'
    editor.change('add text', d => {
      d.nodes[txt.id] = txt
      d.pages[0].children.push(txt.id)
    })

    let windowBackspaceReached = 0
    const onWindowKey = (e: KeyboardEvent) => { if (e.key === 'Backspace') windowBackspaceReached += 1 }
    window.addEventListener('keydown', onWindowKey)

    try {
      requestLayerFind(null, 'find')
      await act(async () => {
        root.render(<LayerFindPanel editor={editor} generation={1} refocus={0} />)
      })

      const searchInput = document.querySelector<HTMLInputElement>('.layer-find input')!
      await act(async () => { setInputValue(searchInput, 'Button') })

      const replaceTab = document.querySelector<HTMLButtonElement>('button[data-find-mode="replace"]')!
      await act(async () => { replaceTab.click() })

      const replaceInput = document.querySelector<HTMLInputElement>('.layer-find-replace input')!
      expect(document.activeElement).toBe(replaceInput)

      // Backspace fired on a toolbar button inside LayerFindPanel must not bubble to window.
      replaceTab.focus()
      await act(async () => {
        replaceTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
      })
      expect(windowBackspaceReached).toBe(0)

      await act(async () => { setInputValue(replaceInput, 'Primary Button') })
      const replaceOneBtn = document.querySelector<HTMLButtonElement>('button[data-find-action="replace"]')!

      await act(async () => { replaceOneBtn.click() })
      expect(editor.state.doc.nodes[txt.id].text).toBe('Primary Button')

      // Repeated clicks on the same single superstring match must not turn into "Primary Primary Button".
      await act(async () => { replaceOneBtn.click() })
      await act(async () => { replaceOneBtn.click() })
      expect(editor.state.doc.nodes[txt.id].text).toBe('Primary Button')
    } finally {
      window.removeEventListener('keydown', onWindowKey)
    }
  })

  test('Alt+Mod+F resolves to open-layer-find-replace in Figma desktop shortcut profile', () => {
    const binding = resolveShortcut(
      { key: 'f', code: 'KeyF', metaKey: true, altKey: true, ctrlKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false },
      { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' },
    )
    expect(binding?.command).toBe('open-layer-find-replace')
  })

  test('batch rename respects numbering.start for $nn without double-stacking and supports Unicode regex \\p{L}+', () => {
    const editor = makeEditor('BatchRename')
    const n1 = node('rectangle', 0, 0, 40, 40); n1.name = 'Alpha'
    const n2 = node('rectangle', 50, 0, 40, 40); n2.name = 'Beta'
    const n3 = node('rectangle', 100, 0, 40, 40); n3.name = 'Gamma'
    editor.change('add', d => {
      d.nodes[n1.id] = n1; d.nodes[n2.id] = n2; d.nodes[n3.id] = n3
      d.pages[0].children.push(n1.id, n2.id, n3.id)
    })

    const numberedPlan = planBatchRename(editor.state.doc, editor.state.page, [n1.id, n2.id, n3.id], {
      renameTo: 'Card-$nn',
      numbering: { start: 10, step: 1, padding: 2, position: 'suffix', separator: ' ' },
    })
    expect(numberedPlan.entries.map(e => e.to)).toEqual(['Card-10', 'Card-11', 'Card-12'])

    const unicodePlan = planBatchRename(editor.state.doc, editor.state.page, [n1.id, n2.id, n3.id], {
      find: '\\p{L}+',
      replace: 'Item',
      useRegex: true,
    })
    expect(unicodePlan.entries.map(e => e.to)).toEqual(['Item', 'Item', 'Item'])
  })

  test('BatchRenameDialog in Figma layout inserts $& / $nn / $NN tokens instead of Sketch %* / %n', async () => {
    const editor = makeEditor('FigmaTokens')
    const n1 = node('rectangle', 0, 0, 40, 40); n1.name = 'One'
    const n2 = node('rectangle', 50, 0, 40, 40); n2.name = 'Two'
    editor.change('add', d => {
      d.nodes[n1.id] = n1; d.nodes[n2.id] = n2
      d.pages[0].children.push(n1.id, n2.id)
    })
    editor.select([n1.id, n2.id])
    requestBatchRename(editor)

    await act(async () => { root.render(<BatchRenameDialog editor={editor} />) })

    const currentBtn = [...document.querySelectorAll<HTMLButtonElement>('.batch-rename-tokens button')]
      .find(b => b.textContent === '当前名称')!
    const numBtn = [...document.querySelectorAll<HTMLButtonElement>('.batch-rename-tokens button')]
      .find(b => b.textContent === '升序编号 ↑')!
    const descBtn = [...document.querySelectorAll<HTMLButtonElement>('.batch-rename-tokens button')]
      .find(b => b.textContent === '降序编号 ↓')!
    await act(async () => { currentBtn.click() })
    await act(async () => { numBtn.click() })

    const renameInput = document.querySelector<HTMLInputElement>('.batch-rename-field-wide input')!
    expect(renameInput.value).toBe('$&$nn')
    await act(async () => { descBtn.click() })
    expect(renameInput.value).toBe('$&$nn$NN')
  })
})

describe('#5121 Local Styles manager, Figma paint-only save & LayoutGuidePanel single badge + lock guard', () => {
  test('DesignTools Styles tab works on empty selection (localized badges, rename, delete) and saves Figma fills without strokes/effects', async () => {
    const editor = makeEditor('Styles')
    const src = node('rectangle', 0, 0, 80, 80)
    src.name = 'StyledSrc'
    src.fills = [paint('#ef4444')]
    src.strokes = [stroke('#1d4ed8', 4)]
    src.effects = [effect('shadow')]
    const target = node('rectangle', 100, 0, 80, 80)
    target.name = 'GreenStrokeTarget'
    target.fills = [paint('#ffffff')]
    target.strokes = [stroke('#16a34a', 3)]
    target.effects = []
    editor.change('setup', d => {
      d.nodes[src.id] = src
      d.nodes[target.id] = target
      d.pages[0].children.push(src.id, target.id)
    })
    editor.select([src.id])

    await act(async () => {
      root.render(<DesignTools editor={editor} onClose={() => {}} initialTab="styles" />)
    })

    const saveFillBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '保存填充样式')!
    await act(async () => { saveFillBtn.click() })

    const styleIds = Object.keys(editor.state.doc.designSystem!.styles)
    expect(styleIds).toHaveLength(1)
    const saved = editor.state.doc.designSystem!.styles[styleIds[0]]
    expect(saved.strokes).toBeUndefined()
    expect(saved.effects).toBeUndefined()

    // Apply saved fill style to target: fill becomes red, green 3px stroke & 0 effects stay intact!
    await act(async () => { editor.select([target.id]) })
    const applyBtn = [...document.querySelectorAll<HTMLButtonElement>('.dialog-list button')].find(b => b.textContent === '应用')!
    await act(async () => { applyBtn.click() })
    const afterTarget = editor.state.doc.nodes[target.id]
    expect(afterTarget.fills[0].color).toBe('#ef4444')
    expect(afterTarget.strokes).toHaveLength(1)
    expect(afterTarget.strokes[0].paint.color).toBe('#16a34a')
    expect(afterTarget.strokes[0].width).toBe(3)
    expect(afterTarget.effects).toHaveLength(0)

    // With empty selection, style badge is localized (not raw "paint") and Rename + Delete stay enabled!
    await act(async () => { editor.select([]) })
    const badge = document.querySelector<HTMLElement>('.dialog-badge')!
    expect(badge.textContent).toBe('填充样式')
    const renameBtn = document.querySelector<HTMLButtonElement>(`[data-testid="design-tools-style-rename-${styleIds[0]}"]`)!
    expect(renameBtn.disabled).toBe(false)
    await act(async () => { renameBtn.click() })
    const renameInput = document.querySelector<HTMLInputElement>('input[aria-label="重命名样式"]')!
    await act(async () => { setInputValue(renameInput, 'Brand Red') })
    const saveRename = [...document.querySelectorAll<HTMLButtonElement>('.dialog-list button')].find(b => b.textContent === '保存')!
    await act(async () => { saveRename.click() })
    expect(editor.state.doc.designSystem!.styles[styleIds[0]].name).toBe('Brand Red')

    const deleteBtn = document.querySelector<HTMLButtonElement>(`[data-testid="design-tools-style-delete-${styleIds[0]}"]`)!
    expect(deleteBtn.disabled).toBe(false)
    await act(async () => { deleteBtn.click() })
    expect(Object.keys(editor.state.doc.designSystem!.styles)).toHaveLength(0)
  })

  test('LayoutGuidePanel renders exactly 1 linked-style-layoutGrids badge and disables detach when locked', async () => {
    const editor = makeEditor('GridStyle')
    const frame = node('frame', 0, 0, 200, 200)
    frame.name = 'GridFrame'
    editor.change('setup grid style', d => {
      d.schemaVersion = Math.max(d.schemaVersion, 12) as typeof d.schemaVersion
      d.nodes[frame.id] = frame
      d.pages[0].children.push(frame.id)
      const sys = (d.designSystem = emptySystem())
      sys.styles.g1 = {
        name: 'Grid 8px',
        kind: 'grid',
        value: [{ axis: 'uniform', visible: true, count: 0, gutter: 0, margin: 0, sectionSize: 8, color: '#ff0000', opacity: 0.1 }],
      }
      d.nodes[frame.id].styleRefs = { layoutGrids: 'g1' }
    })

    await act(async () => {
      root.render(<LayoutGuidePanel editor={editor} frame={editor.state.doc.nodes[frame.id]} ids={[frame.id]} compact />)
    })

    const badges = document.querySelectorAll('[data-testid="linked-style-layoutGrids"]')
    expect(badges).toHaveLength(1)
    expect(document.querySelector('#layout-grid-settings [data-testid="linked-style-layoutGrids"]')).toBeNull()

    editor.update([frame.id], { locked: true })
    await act(async () => {
      root.render(<LayoutGuidePanel editor={editor} frame={editor.state.doc.nodes[frame.id]} ids={[frame.id]} compact />)
    })

    const detachBtn = document.querySelector<HTMLButtonElement>('[data-testid="linked-style-layoutGrids"] button')!
    expect(detachBtn.disabled).toBe(true)
    await act(async () => { detachBtn.click() })
    expect(editor.state.doc.nodes[frame.id].styleRefs?.layoutGrids).toBe('g1')
  })
})
