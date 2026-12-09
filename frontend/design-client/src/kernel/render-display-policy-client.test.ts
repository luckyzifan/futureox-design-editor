import { afterEach, expect, test, vi } from 'vitest'

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules() })

for (const host of ['web', 'electron']) for (const flag of [undefined, '0', 'true', '1'])
  test(`${host} desktop display launch flag ${String(flag)} is default-on, explicitly disableable and pinned`, async () => {
    vi.resetModules()
    vi.stubEnv('VITE_DESIGN_DESKTOP_DISPLAY', flag)
    vi.stubEnv('VITE_DESIGN_HDR', '0')
    vi.stubGlobal('window', host === 'electron' ? { coreDesktop: { version: 1, renderPolicy: { cpuOnly: false } } } : {})
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('localStorage', { getItem: () => null })
    const { renderExecutionPolicy } = await import('./client')
    expect(renderExecutionPolicy.desktopDisplay).toBe(host === 'electron' && flag !== '0')
    expect(renderExecutionPolicy.desktopFullMath).toBe(host === 'electron')
    expect(Object.isFrozen(renderExecutionPolicy)).toBe(true)
    vi.stubEnv('VITE_DESIGN_DESKTOP_DISPLAY', flag === '1' ? '0' : '1')
    expect(renderExecutionPolicy.desktopDisplay).toBe(host === 'electron' && flag !== '0')
  })

test('Electron launch GPU budget is copied once without consulting document or preferences', async () => {
  const host = { version: 1, renderPolicy: { cpuOnly: false, gpuWorkingBudgetMiB: 4096, gpuDisplayBudgetMiB: 1024 } }
  vi.stubGlobal('window', { coreDesktop: host })
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('localStorage', { getItem: () => null })
  const { renderExecutionPolicy } = await import('./client')
  expect(renderExecutionPolicy.gpuWorkingBudgetMiB).toBe(4096)
  expect(renderExecutionPolicy.gpuDisplayBudgetMiB).toBe(1024)
  host.renderPolicy.gpuWorkingBudgetMiB = 256
  host.renderPolicy.gpuDisplayBudgetMiB = 256
  expect(renderExecutionPolicy.gpuWorkingBudgetMiB).toBe(4096)
  expect(renderExecutionPolicy.gpuDisplayBudgetMiB).toBe(1024)
  expect(Object.isFrozen(renderExecutionPolicy)).toBe(true)
})

test('the desktop host launch bit owns HDR float display and beats dev overrides', async () => {
  vi.resetModules()
  vi.stubEnv('VITE_DESIGN_HDR', '1')
  vi.stubGlobal('window', { coreDesktop: { version: 1, renderPolicy: { cpuOnly: false, hdrDisplay: false } } })
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('localStorage', { getItem: () => '1' })
  const disabled = await import('./client')
  expect(disabled.renderExecutionPolicy.hdrCompositing).toBe(false)

  vi.resetModules()
  vi.stubEnv('VITE_DESIGN_HDR', '0')
  vi.stubGlobal('window', { coreDesktop: { version: 1, renderPolicy: { cpuOnly: false, hdrDisplay: true } } })
  const enabled = await import('./client')
  expect(enabled.renderExecutionPolicy.hdrCompositing).toBe(true)
})

test('a web host keeps the dev override chain for HDR float display', async () => {
  vi.resetModules()
  vi.stubEnv('VITE_DESIGN_HDR', '1')
  vi.stubGlobal('window', {})
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('localStorage', { getItem: () => null })
  expect((await import('./client')).renderExecutionPolicy.hdrCompositing).toBe(true)
})
