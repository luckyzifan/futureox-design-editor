// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { FrameRateHud } from './FrameRateHud'
import { publishFrameHudWindow } from './kernel/frame-hud'

let container: HTMLElement
let root: Root
const mount = async () => act(async () => root.render(<FrameRateHud />))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  delete (window as unknown as Record<string, unknown>).coreDesktop
  vi.unstubAllGlobals()
})

test('renders nothing by default and with the host switch off', async () => {
  await mount()
  expect(container.innerHTML).toBe('')
  ;(window as unknown as { coreDesktop: unknown }).coreDesktop = { version: 1, renderDiagnostics: false }
  await act(async () => root.render(<FrameRateHud key="off" />))
  expect(container.innerHTML).toBe('')
})

test('shows only bounded cadence numbers when the host diagnostics switch is on', async () => {
  ;(window as unknown as { coreDesktop: unknown }).coreDesktop = { version: 1, renderDiagnostics: true }
  await mount()
  await act(async () => publishFrameHudWindow({
    uiFps: 59.44, uiIntervalP95Ms: 16.7, inputPresentCount: 2, inputPresentP95Ms: 21.34,
    documentId: 777123, nodeName: 'hidden-layer',
  } as unknown as Record<string, number>))
  const hud = container.querySelector('[data-frame-hud="1"]')
  expect(hud).not.toBeNull()
  expect(hud!.textContent).toContain('59 fps')
  expect(hud!.textContent).toContain('16.7 ms')
  expect(hud!.textContent).toContain('21.3 ms')
  // Software cadence is named honestly: never presented as the physical
  // display refresh rate, and no document/node identity is rendered.
  expect(hud!.textContent).not.toMatch(/hidden|777123|display/i)
})