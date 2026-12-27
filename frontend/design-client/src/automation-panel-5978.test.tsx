import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AutomationDialog } from './AutomationPanel'
import { Editor } from './engine'
import { blank } from './model'
import type { DesktopBridge } from './desktop'

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  const dom = installDom(['window', 'document', 'navigator'], '<!doctype html><html><body></body></html>', 'about:blank')
  return dom
})
bootstrap.window.close()

let dom: any, root: Root, element: HTMLDivElement, editor: Editor
beforeEach(() => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement',
    'HTMLSelectElement', 'Element', 'Node', 'Event', 'InputEvent', 'MouseEvent', 'KeyboardEvent', 'localStorage'],
    '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  element = document.createElement('div'); document.body.appendChild(element); root = createRoot(element)
  editor = new Editor(blank('Retention DOM'))
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const click = async (label: string) => {
  await act(async () => {
    const button = [...document.body.querySelectorAll('button')].find(candidate => candidate.textContent === label)
    if (!button) throw Error(`Missing ${label}`)
    button.click()
  })
}
const setInput = async (input: HTMLInputElement, value: string, commit = false) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    if (commit) input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

describe('#5978 AutomationPanel retention validation and IPC error sanitization', () => {
  it('bounds retention to 1–90 with NumberField and replaces raw Electron IPC errors with localized copy', async () => {
    const config = { auditEnabled: false, retentionDays: 30, maxAuditEntries: 1000, preferredScope: 'read' as const, updatedAt: 0 }
    const configure = vi.fn(async () => config)
    configure.mockRejectedValueOnce(Error("Error invoking remote method 'design-desktop:automation-configure': Error: Invalid automation preferences"))
    const automation = { status: async () => ({ enabled: false, connectedClients: 0, pendingRequests: 0, journal: [] }), onStatus: () => () => {}, config: vi.fn(async () => config), configure }
    await act(async () => root.render(<AutomationDialog editor={editor} desktop={{ automation } as unknown as DesktopBridge} onClose={() => {}} />))
    await click('读取记录设置')
    expect(document.body.querySelector('input[type=number]')).toBeNull()
    const input = document.body.querySelector<HTMLInputElement>('input[role=spinbutton][aria-label="保留天数"]')!
    expect(input.getAttribute('aria-valuemax')).toBe('90'); expect(input.getAttribute('aria-valuemin')).toBe('1')
    await setInput(input, '180', true)
    expect(configure).not.toHaveBeenCalled()
    await setInput(input, '30', true)
    await click('保存记录设置')
    expect(configure).toHaveBeenCalledWith({ auditEnabled: false, retentionDays: 30 })
    const alert = document.body.querySelector('[role=alert]')?.textContent ?? ''
    expect(alert).toContain('1–90')
    expect(alert).not.toContain('Error invoking remote method')
    expect(alert).not.toContain('Invalid automation preferences')
    configure.mockResolvedValueOnce({ ...config, retentionDays: 45 })
    await setInput(input, '45', true)
    await click('保存记录设置')
    expect(document.body.querySelector<HTMLInputElement>('input[role=spinbutton][aria-label="保留天数"]')!.value).toBe('45')
    expect(document.body.querySelector('[role=alert]')).toBeNull()
  })
})
