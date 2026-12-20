// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { vi } from 'vitest'

export const DESIGN_ORIGIN = 'https://design.invalid/'
export const EMPTY_DOCUMENT = '<!doctype html><html><body></body></html>'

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
