// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM, VirtualConsole } from 'jsdom'
import { vi } from 'vitest'

export { VirtualConsole }
export const DESIGN_ORIGIN = 'https://design.invalid/'
export const EMPTY_DOCUMENT = '<!doctype html><html><body></body></html>'

export type TestDom = InstanceType<typeof JSDOM>

/**
 * Builds an isolated JSDOM instance without registering globals on `globalThis`.
 */
export function createTestDom(html: string = EMPTY_DOCUMENT, options: Record<string, unknown> = { url: DESIGN_ORIGIN }): TestDom {
  return new JSDOM(html, options)
}

/**
 * Builds a DOM for the current test file and installs `globals` from its
 * window, `window` itself included, on the global object. The stubs are
 * Vitest's, so `vi.unstubAllGlobals()` in `afterEach` removes them, and the
 * caller closes the window.
 */
export function installTestGlobals(overrides: Record<string, unknown>) {
  for (const [name, value] of Object.entries(overrides)) vi.stubGlobal(name, value)
}

export function installDom(globals: readonly string[], html: string = EMPTY_DOCUMENT, url: string = DESIGN_ORIGIN) {
  const dom = new JSDOM(html, { url })
  const window = dom.window as unknown as Record<string, unknown>
  installTestGlobals(Object.fromEntries(globals.map(name => [name, name === 'window' ? dom.window : window[name]])))
  return dom
}
