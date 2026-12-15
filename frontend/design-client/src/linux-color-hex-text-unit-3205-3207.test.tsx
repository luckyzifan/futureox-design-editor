import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator']) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  return dom
})
bootstrap.window.close()
import { InlineColorDialog } from './ColorPickerPopover'
import { interfacePreference } from './interface-preference'

const srcDir = path.dirname(fileURLToPath(import.meta.url))
const readCss = (name: string) => readFileSync(path.join(srcDir, name), 'utf8')

describe('Linux UI regressions (#3205, #3207, #3208)', () => {
  let dom: any
  let mount: HTMLDivElement
  let root: Root

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
    for (const name of [
      'window', 'document', 'navigator', 'Element', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
      'HTMLSelectElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage', 'DOMRect',
    ]) {
      vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
    }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    interfacePreference.reset()
    mount = document.createElement('div')
    document.body.append(mount)
    root = createRoot(mount)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    interfacePreference.reset()
    vi.restoreAllMocks()
    dom.window.close()
    vi.unstubAllGlobals()
  })

  test('#3205 ColorPicker Hex input displays 8-bit color(srgb ...) as masked 6-digit hex (0081FF) in both Figma and Sketch while preserving P3 raw syntax', async () => {
    function Harness({ color }: { color: string }) {
      const btn = useRef<HTMLButtonElement>(null)
      return (
        <>
          <button ref={btn} type="button">swatch</button>
          <InlineColorDialog trigger={btn} color={color} onCommit={() => {}} onCancel={() => {}} onSample={() => {}} />
        </>
      )
    }

    for (const uiMode of ['figma', 'sketch'] as const) {
      interfacePreference.set({ uiMode, locale: 'zh-CN' })
      await act(async () => {
        root.render(<Harness color="color(srgb 0 0.50588235 1)" />)
      })
      const hexInput = document.querySelector<HTMLInputElement>('.property-color-popover input[aria-label="填充颜色值"]')!
      expect(hexInput).not.toBeNull()
      expect(hexInput.value.toLowerCase()).toBe('#0081ff')
      expect(hexInput.getAttribute('data-hex-mask')).toBe('true')
    }

    // Wide-gamut Display P3 retains its full raw CSS color() value without 8-bit clipping.
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    await act(async () => {
      root.render(<Harness key="p3" color="color(display-p3 0.961 0.123 0.082)" />)
    })
    const p3Input = document.querySelector<HTMLInputElement>('.property-color-popover input[aria-label="填充颜色值"]')!
    expect(p3Input.value).toBe('color(display-p3 0.961 0.123 0.082)')
    expect(p3Input.getAttribute('data-hex-mask')).toBeNull()
  })

  test('#3207 Sketch text inspector gives letter-spacing metrics full width and non-shrinking unit select so px is never clipped to p', () => {
    const sketchCss = readCss('sketch-workspace.css')
    expect(sketchCss).toContain('.inspector .field-grid.figma-type-metrics')
    expect(sketchCss).toContain('.properties-content .inspector .letter-spacing-field-group > select')
    expect(sketchCss).toMatch(/\.letter-spacing-field-group > select\s*\{[^}]*min-width:\s*48px/)
  })

  test('#3208 frameless preview window header exposes drag region with no-drag interactive controls', () => {
    const protoCss = readCss('sketch-prototyping.css')
    expect(protoCss).toMatch(/\.prototype-native \.prototype-player > header\s*\{[^}]*-webkit-app-region:\s*drag/)
    expect(protoCss).toMatch(/\.prototype-native \.prototype-player > header :is\([^)]*button[^)]*\)\s*\{[^}]*-webkit-app-region:\s*no-drag/)
  })
})
