import { afterEach, expect, test, vi } from 'vitest'
import { DESIGN_ORIGIN, installDom } from './test-dom'

afterEach(() => vi.unstubAllGlobals())

test('installs the window itself and the named window members as globals', () => {
  const dom = installDom(['window', 'document', 'navigator', 'HTMLElement'])
  try {
    expect(globalThis.window).toBe(dom.window)
    expect(globalThis.document).toBe(dom.window.document)
    expect(globalThis.navigator).toBe(dom.window.navigator)
    expect(globalThis.HTMLElement).toBe(dom.window.HTMLElement)
  } finally {
    dom.window.close()
  }
})

test('installs undefined for a member the window does not have', () => {
  const dom = installDom(['NoSuchClass'])
  try {
    expect((globalThis as Record<string, unknown>).NoSuchClass).toBeUndefined()
    expect('NoSuchClass' in dom.window).toBe(false)
  } finally {
    dom.window.close()
  }
})

test('defaults to an empty document at the design origin and accepts another document or origin', () => {
  const byDefault = installDom([])
  const custom = installDom([], '<!doctype html><html><body><button id="outside">Outside</button></body></html>', 'https://font-test.invalid/')
  try {
    expect(byDefault.window.location.href).toBe(DESIGN_ORIGIN)
    expect(byDefault.window.document.body.children).toHaveLength(0)
    expect(custom.window.location.href).toBe('https://font-test.invalid/')
    expect(custom.window.document.getElementById('outside')?.textContent).toBe('Outside')
  } finally {
    byDefault.window.close()
    custom.window.close()
  }
})

test('every global installed by one call is removed by unstubAllGlobals', () => {
  const globals = globalThis as Record<string, unknown>
  const before = { window: globals.window, document: globals.document }
  const dom = installDom(['window', 'document', 'navigator'])
  try {
    expect(globals.document).toBe(dom.window.document)
    vi.unstubAllGlobals()
    expect(globals.window).toBe(before.window)
    expect(globals.document).toBe(before.document)
  } finally {
    dom.window.close()
  }
})
