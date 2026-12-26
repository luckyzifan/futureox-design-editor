// @vitest-environment jsdom
// #6774: Applying a color variable to a Sketch drop-shadow (or other non-fill
// target) in a document with shared styles threw a structuredClone error because
// automation/design-system.ts called raw structuredClone on Immer draft style
// values during post-mutation validation, and SketchVariableColorInput ignored
// rejected editor.change() results.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { executeDesignSystemOperation } from './automation/design-system'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, effect, node, paint } from './model'
import { PendingEditContext } from './pending-edit-context'
import { SketchVariableColorInput } from './SketchVariableColorInput'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

function fixtureWithSharedStyles(restriction?: 'locked parent' | 'protected page') {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('117')
  doc.schemaVersion = 12
  const rect = node('rectangle', 487.5, 271.93, 25, 328.07)
  rect.name = '阴影矩形'
  rect.fills = [paint('#334155'), paint('#22c55e')]
  rect.effects = [
    { ...effect('shadow'), color: '#111827', opacity: 0.45, x: 0, y: 4, radius: 12, spread: 0 },
    { ...effect('inner-shadow'), color: '#1e293b', opacity: 0.3, x: 0, y: 1, radius: 4, spread: 0 },
  ]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]

  const system = emptySystem()
  system.collections['col-1'] = { name: 'Collection', modes: ['Default'], defaultMode: 'Default' }
  system.activeModes['col-1'] = 'Default'
  system.variables['var-shadow'] = {
    name: '试颜量',
    collection: 'col-1',
    kind: 'color',
    values: { Default: '#ff3b30' },
  }
  // Shared styles across all 4 kinds (paint, text, effect, grid) are the exact
  // condition that causes validateDesignSystemDocument() to clone draft style
  // payloads inside editor.change().
  system.styles['style-paint'] = {
    name: 'Surface / Card',
    kind: 'paint',
    value: [paint('#ffffff')],
    strokes: [],
    effects: [{ ...effect('shadow'), color: '#000000', opacity: 0.2 }],
  }
  system.styles['style-text'] = {
    name: 'Heading / H1',
    kind: 'text',
    value: { ...defaultTextStyle(), weight: 600 },
  }
  system.styles['style-effect'] = {
    name: 'Elevation / Soft',
    kind: 'effect',
    value: [{ ...effect('shadow'), color: '#0f172a', opacity: 0.25, x: 0, y: 8, radius: 16 }],
  }
  system.styles['style-grid'] = {
    name: 'Columns / 12',
    kind: 'grid',
    value: [{ axis: 'column', count: 12, gutter: 16, margin: 0, color: '#ff0000', visible: true, opacity: 0.1, alignment: 'stretch' }],
  }
  doc.designSystem = system
  if (restriction === 'locked parent') {
    const parent = node('frame', 0, 0, 600, 700)
    parent.locked = true
    parent.children = [rect.id]
    doc.nodes[parent.id] = parent
    doc.pages[0].children = [parent.id]
  }
  if (restriction === 'protected page') {
    system.sketchContainers = { figDocument: { source: 'figma', internalPages: [doc.pages[0].id] } }
  }

  editor = new Editor(doc)
  editor.select([rect.id])
  return { editor, rect }
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

test.each(['read-only', 'locked parent', 'protected page'] as const)('#7667 blocks the Sketch color well on a %s target', async restriction => {
  const { editor: ed, rect } = fixtureWithSharedStyles(restriction === 'read-only' ? undefined : restriction)
  if (restriction === 'read-only') ed.setMutationRestriction('Read only')
  await act(async () => {
    root!.render(<SketchVariableColorInput editor={ed} nodeId={rect.id} variablePath="effects.0.color"
      label="Shadow color" value="#111827" opacity={0.45} onChange={() => { throw new Error('Protected color changed') }} />)
  })
  const trigger = host!.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
  expect(trigger.disabled).toBe(true)
  await act(async () => { trigger.click() })
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
})

test('6774 binding a color variable to drop-shadow in a document with shared styles succeeds without structuredClone errors', async () => {
  const { editor: ed, rect } = fixtureWithSharedStyles()

  const renderControl = async () => {
    const live = ed.state.doc.nodes[rect.id]
    const fx = live.effects[0]
    await act(async () => {
      root!.render(
        <PendingEditContext.Provider value={ed}>
          <SketchVariableColorInput
            editor={ed}
            nodeId={rect.id}
            variablePath="effects.0.color"
            label="阴影颜色"
            value={fx.color}
            opacity={fx.opacity}
            onChange={() => {}}
          />
        </PendingEditContext.Provider>,
      )
    })
  }

  await renderControl()
  const trigger = host!.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
  expect(trigger.dataset.color).toBe('#111827')

  await act(async () => { trigger.click() })
  const varTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"], button')]
    .find(tab => tab.textContent?.includes('变量'))!
  expect(varTab).toBeTruthy()
  await act(async () => { varTab.click() })

  const option = document.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="var-shadow"]')!
  expect(option).toBeTruthy()
  await act(async () => { option.click() })

  expect(ed.state.message).not.toMatch(/structuredClone/i)
  expect(ed.authoredDocument.nodes[rect.id].bindings?.['effects.0.color']).toBe('var-shadow')
  expect(ed.state.doc.nodes[rect.id].effects[0].color.toLowerCase()).toBe('#ff3b30')

  await renderControl()
  expect(host!.querySelector<HTMLButtonElement>('.color-swatch-trigger')?.dataset.color).toBe('#ff3b30')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

test('6774 clicking Apply from the Color Variables tab binds the active variable and unbinding works on shared-style documents', async () => {
  const { editor: ed, rect } = fixtureWithSharedStyles()

  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={ed}>
        <SketchVariableColorInput
          editor={ed}
          nodeId={rect.id}
          variablePath="effects.1.color"
          label="内阴影颜色"
          value={ed.state.doc.nodes[rect.id].effects[1].color}
          opacity={ed.state.doc.nodes[rect.id].effects[1].opacity}
          onChange={() => {}}
        />
      </PendingEditContext.Provider>,
    )
  })

  await act(async () => { host!.querySelector<HTMLButtonElement>('.color-swatch-trigger')!.click() })
  const varTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"], button')]
    .find(tab => tab.textContent?.includes('变量'))!
  await act(async () => { varTab.click() })

  const applyButton = [...document.querySelectorAll<HTMLButtonElement>('.property-color-actions button')]
    .find(button => button.textContent?.trim() === '应用')!
  expect(applyButton).toBeTruthy()
  await act(async () => { applyButton.click() })

  expect(ed.authoredDocument.nodes[rect.id].bindings?.['effects.1.color']).toBe('var-shadow')
  expect(ed.state.doc.nodes[rect.id].effects[1].color.toLowerCase()).toBe('#ff3b30')
  expect(document.querySelector('[role="dialog"]')).toBeNull()

  // Re-render and unbind inside the same shared-style document.
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={ed}>
        <SketchVariableColorInput
          editor={ed}
          nodeId={rect.id}
          variablePath="effects.1.color"
          label="内阴影颜色"
          value={ed.state.doc.nodes[rect.id].effects[1].color}
          opacity={ed.state.doc.nodes[rect.id].effects[1].opacity}
          onChange={() => {}}
        />
      </PendingEditContext.Provider>,
    )
  })
  await act(async () => { host!.querySelector<HTMLButtonElement>('.color-swatch-trigger')!.click() })
  const detachButton = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="color-variable-quick-bar"] button')]
    .find(button => button.textContent?.trim() === '解绑')!
  expect(detachButton).toBeTruthy()
  await act(async () => { detachButton.click() })

  expect(ed.authoredDocument.nodes[rect.id].bindings?.['effects.1.color']).toBeUndefined()
  expect(ed.state.message).not.toMatch(/structuredClone/i)
})

test('6774 executeDesignSystemOperation variable.bind/unbind works inside editor.change draft and SketchVariableColorInput surfaces rejected edits', async () => {
  const { editor: ed, rect } = fixtureWithSharedStyles()

  const bindRes = ed.change('绑定颜色变量', draft => {
    executeDesignSystemOperation(draft, 'variable.bind', {
      nodeId: rect.id,
      path: 'fills.1.color',
      variableId: 'var-shadow',
    }, { pageId: ed.state.page, selection: ed.state.selection })
  })
  expect(bindRes.status).toBe('committed')
  expect(ed.authoredDocument.nodes[rect.id].bindings?.['fills.1.color']).toBe('var-shadow')

  // Invalid binding path (non-existent effect index) rejects cleanly: dialog
  // must stay open and display an inline alert rather than closing silently.
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={ed}>
        <SketchVariableColorInput
          editor={ed}
          nodeId={rect.id}
          variablePath="effects.9.color"
          label="阴影颜色"
          value="#111827"
          opacity={0.4}
          onChange={() => {}}
        />
      </PendingEditContext.Provider>,
    )
  })
  await act(async () => { host!.querySelector<HTMLButtonElement>('.color-swatch-trigger')!.click() })
  const varTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"], button')]
    .find(tab => tab.textContent?.includes('变量'))!
  await act(async () => { varTab.click() })
  const option = document.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="var-shadow"]')!
  await act(async () => { option.click() })

  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(document.querySelector('[role="alert"]')?.textContent).toBeTruthy()
})
