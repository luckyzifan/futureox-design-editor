import { afterEach, describe, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank } from '../model'
import type { DesktopAutomationTransport } from './bridge'
import { attachDesktopAutomation } from './bridge'
import { localDiagnostics } from '../local-diagnostics'

const cleanups: Array<() => void> = []
afterEach(() => { cleanups.splice(0).reverse().forEach(fn => fn()); vi.restoreAllMocks() })

describe('automation bridge failure logging', () => {
  test('registration and edit-history failures emit one bounded line and remain traceable locally', async () => {
    await localDiagnostics.ready
    const editor = new Editor(blank('Automation failures'))
    cleanups.push(() => editor.dispose())
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const transport = {
      register: vi.fn(async () => { throw new Error('register failed') }),
      respond: vi.fn(async () => ({ accepted: true })),
      recordEdit: vi.fn(async () => { throw new Error('edit history failed /Users/alice/secret.fd') }),
      onRequest: () => () => {},
      onCancel: () => () => {},
    } as unknown as DesktopAutomationTransport
    const before = localDiagnostics.snapshot().records.length
    cleanups.push(attachDesktopAutomation(editor, transport))
    await Promise.resolve()
    await Promise.resolve()
    expect(warn).toHaveBeenCalledTimes(1)
    const registrationId = localDiagnostics.snapshot().records.at(-1)?.requestId
    expect(warn.mock.calls[0][0]).toBe(`Local automation registration failed: register failed [${registrationId}]`)

    editor.load(blank('Second document'))
    await Promise.resolve()
    await Promise.resolve()
    editor.change('Edit', draft => { draft.name = 'Edited' })
    await Promise.resolve()
    await Promise.resolve()
    expect(warn).toHaveBeenCalledTimes(2)
    const historyId = localDiagnostics.snapshot().records.at(-1)?.requestId
    expect(warn.mock.calls[1][0]).toBe(`Local edit history could not be saved: edit history failed <path> [${historyId}]`)
    expect(localDiagnostics.snapshot().records.length).toBe(before + 2)
    expect(localDiagnostics.snapshot().records.slice(-2).every(row => row.component === 'automation')).toBe(true)
  })
})
