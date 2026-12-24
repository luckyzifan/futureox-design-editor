import { afterEach, describe, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank } from '../model'
import type { DesktopAutomationTransport } from './bridge'
import { attachDesktopAutomation } from './bridge'
import { localDiagnostics } from '../local-diagnostics'

const cleanups: Array<() => void> = []
afterEach(() => { cleanups.splice(0).reverse().forEach(fn => fn()); vi.restoreAllMocks() })

describe('automation bridge failure logging', () => {
  test('registration and edit-history failures stay traceable locally without default console output', async () => {
    await localDiagnostics.ready
    const editor = new Editor(blank('Automation failures'))
    cleanups.push(() => editor.dispose())
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const transport = {
      register: vi.fn(async () => { throw new Error('register failed') }),
      respond: vi.fn(async () => ({ accepted: true })),
      recordEdit: vi.fn(async () => { throw new Error('edit history failed /Volumes/alice/secret.fd') }),
      onRequest: () => () => {},
      onCancel: () => () => {},
    } as unknown as DesktopAutomationTransport
    const before = localDiagnostics.snapshot().records.length
    cleanups.push(attachDesktopAutomation(editor, transport))
    await Promise.resolve()
    await Promise.resolve()
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    expect(localDiagnostics.snapshot().records.length).toBe(before + 1)
    expect(localDiagnostics.snapshot().records.at(-1)?.component).toBe('automation')

    editor.load(blank('Second document'))
    await Promise.resolve()
    await Promise.resolve()
    editor.change('Edit', draft => { draft.name = 'Edited' })
    await Promise.resolve()
    await Promise.resolve()
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    expect(localDiagnostics.snapshot().records.length).toBe(before + 2)
    expect(localDiagnostics.snapshot().records.slice(-2).every(row => row.component === 'automation')).toBe(true)
    expect(JSON.stringify(localDiagnostics.snapshot().records)).not.toContain('secret')
    expect(JSON.stringify(localDiagnostics.snapshot().records)).not.toContain('/Volumes/')
  })
})
