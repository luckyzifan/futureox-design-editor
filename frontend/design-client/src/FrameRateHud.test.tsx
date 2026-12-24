// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { FrameRateHud } from './FrameRateHud'
import { clearFrameHud, publishFrameHudWindow } from './kernel/frame-hud'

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
    uiFrames: 59, uiRafHz: 59.44, uiIntervalCount: 58, uiIntervalP95Ms: 16.67,
    inputToSubmitCount: 2, inputToSubmitP95Ms: 21.34,
    documentId: 777123, nodeName: 'hidden-layer',
  } as unknown as Record<string, number>))
  const hud = container.querySelector('[data-frame-hud="1"]')
  expect(hud).not.toBeNull()
  expect(hud!.textContent).toContain('59 Hz')
  expect(hud!.textContent).toContain('≤16.67 ms')
  expect(hud!.textContent).toContain('≤21.34 ms')
  expect(hud!.textContent).toMatch(/input→submit|输入→提交/)
  // Software cadence is named honestly: never presented as the physical
  // display refresh rate, and no document/node identity is rendered.
  expect(hud!.textContent).not.toMatch(/hidden|777123|display|present|呈现|fps/i)
  await act(async () => publishFrameHudWindow({
    uiFrames: 0, uiRafHz: 0, uiIntervalCount: 0, uiIntervalP95Ms: 0, inputToSubmitCount: 0,
  }))
  expect(hud!.textContent).toMatch(/input→submit P95 —|输入→提交 P95 —/)
  expect(hud!.textContent).not.toMatch(/0 ms|0 Hz/)
  await act(async () => publishFrameHudWindow({ uiFrames: 59, uiRafHz: 59.44, uiIntervalCount: 58, uiIntervalP95Ms: 16.67 }))
  expect(hud!.textContent).toContain('59 Hz')
  await act(async () => clearFrameHud())
  expect(hud!.textContent).not.toContain('59 Hz')
  expect(hud!.textContent).toMatch(/UI rAF —|界面 rAF —/)
})
