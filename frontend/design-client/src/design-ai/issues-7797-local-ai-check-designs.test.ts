// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { emptySystem } from '../design-system'
import { blank, node } from '../model'
import { applyDesignCheckFixes, checkDesigns } from './check-designs'
import {
  AI_STORE_CHANGED,
  addDesignMemory,
  getGatewayConfig,
  getProviderQuotas,
  loadProviderQuotas,
  resetUsageLedger,
  saveGatewayConfig,
  searchDesignMemories,
  setDesignMemoryEnabled,
  testPrivacyRedaction,
} from './local-ai-store'

const emptyBridge = {} as DesktopBridge

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  window.localStorage.clear()
  vi.restoreAllMocks()
})

describe('Issue #7797: local-ai-store.ts and check-designs.ts regressions', () => {
  test('#7797.1 loadProviderQuotas clears stale localStorage cache when host returns empty quotas {}', async () => {
    window.localStorage.setItem(
      'futureox.design-agent.quotas.v1',
      JSON.stringify({
        openai: { providerId: 'openai', tokenLimit: 1000, usdLimit: 5, windowLabel: 'monthly' },
      }),
    )
    expect(Object.keys(getProviderQuotas())).toEqual(['openai'])

    const desktop = {
      version: 1 as const,
      designAgent: {
        getConfig: vi.fn(async () => ({ status: 'ok' as const, config: { quotas: {} } })),
      },
    } as unknown as DesktopBridge

    const loaded = await loadProviderQuotas(desktop)
    expect(loaded).toEqual({})
    expect(getProviderQuotas()).toEqual({})
  })

  test('#7797.2 setDesignMemoryEnabled and resetUsageLedger fail closed on host errors without dispatching change events', async () => {
    const changed = vi.fn()
    window.addEventListener(AI_STORE_CHANGED, changed)
    try {
      const desktop = {
        version: 1 as const,
        designMemory: {
          setEnabled: vi.fn(async () => ({ status: 'error' as const, message: 'disk full' })),
        },
        designAgent: {
          resetUsage: vi.fn(async () => ({ status: 'error' as const, message: 'ledger locked' })),
        },
      } as unknown as DesktopBridge

      await expect(setDesignMemoryEnabled(true, desktop)).rejects.toMatchObject({
        code: 'HOST_STORE_ERROR',
        message: 'disk full',
      })
      await expect(resetUsageLedger(desktop)).rejects.toMatchObject({
        code: 'HOST_STORE_ERROR',
        message: 'ledger locked',
      })
      expect(changed).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener(AI_STORE_CHANGED, changed)
    }
  })

  test('#7797.3 searchDesignMemories ignores unrelated pinned entries and clamps negative limits', async () => {
    await addDesignMemory({ content: 'Always use 8pt spacing grid', category: 'layout', pinned: true }, emptyBridge)
    await addDesignMemory({ content: 'Use deep navy for primary buttons', category: 'color', pinned: false }, emptyBridge)
    await addDesignMemory({ content: 'Use 8pt spacing for modal actions', category: 'layout', pinned: false }, emptyBridge)

    // Unrelated query must return 0 hits even with pinned items
    const unrelated = await searchDesignMemories('zzzz_completely_unrelated_999', 8, emptyBridge)
    expect(unrelated).toEqual([])

    // Related query still boosts pinned match ahead of unpinned match
    const related = await searchDesignMemories('8pt spacing', 8, emptyBridge)
    expect(related.length).toBe(2)
    expect(related[0].pinned).toBe(true)

    // Negative and zero limits return [] instead of N - 1 via slice(0, -1)
    expect(await searchDesignMemories('', -1, emptyBridge)).toEqual([])
    expect(await searchDesignMemories('8pt spacing', -1, emptyBridge)).toEqual([])
    expect(await searchDesignMemories('', 0, emptyBridge)).toEqual([])
  })

  test('#7797.4 saveGatewayConfig rejects NaN numeric fields and testPrivacyRedaction never corrupts generated placeholders', async () => {
    const saved = await saveGatewayConfig(
      {
        autoFallback: true,
        fallbackOrder: [],
        cooldownSecs: Number.NaN,
        defaultPermissionMode: 'auto',
        autoCompactTokens: Number.NaN,
        privacy: {
          enabled: true,
          strictEntropy: false,
          restoreOnReturn: true,
          skipLocalhost: true,
          kindActions: {
            API_KEY: 'mask',
            PRIVATE_KEY: 'mask',
            TOKEN: 'mask',
            PASSWORD: 'mask',
            CONNECTION_STRING: 'mask',
            CUSTOM: 'mask',
          },
        },
      },
      null,
    )
    expect(saved.ok).toBe(true)
    if (saved.ok) {
      expect(Number.isFinite(saved.config.cooldownSecs)).toBe(true)
      expect(Number.isFinite(saved.config.autoCompactTokens)).toBe(true)
      expect(saved.config.cooldownSecs).toBe(60)
      expect(saved.config.autoCompactTokens).toBe(32_000)
    }
    const reloaded = await getGatewayConfig(null)
    expect(reloaded.cooldownSecs).toBe(60)
    expect(reloaded.autoCompactTokens).toBe(32_000)

    // Custom secret 'abcd' must NOT corrupt '{{API_KEY_0001abcd}}'
    const redacted = await testPrivacyRedaction('key=sk-proj-1234567890abcdef123456', null, ['abcd'])
    expect(redacted.maskedText).toBe('key={{API_KEY_0001abcd}}')
    expect(redacted.hits).toHaveLength(1)
    expect(redacted.hits[0].kind).toBe('API_KEY')

    // Custom secret 'abcd' STILL masks genuine occurrences outside placeholders
    const mixed = await testPrivacyRedaction('key=sk-proj-1234567890abcdef123456 secret=abcd', null, ['abcd'])
    expect(mixed.maskedText).toBe('key={{API_KEY_0001abcd}} secret={{CUSTOM_0002abcd}}')
    expect(mixed.hits.map(h => h.kind)).toEqual(['API_KEY', 'CUSTOM'])
  })

  test('#7797.5 checkDesigns skips broken variables missing mode values instead of crashing', () => {
    const doc = blank('BrokenVar 7797')
    const box = node('rectangle', 0, 0, 16, 32)
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    const sys = doc.designSystem = emptySystem()
    sys.collections.tokens = { name: 'Tokens', modes: ['light', 'dark'], defaultMode: 'light' }
    sys.activeModes.tokens = 'dark'
    sys.variables.vBroken = { name: 'Broken', collection: 'tokens', kind: 'number', values: { light: 16 } }
    sys.variables.vGood = { name: 'Good16', collection: 'tokens', kind: 'number', values: { light: 16, dark: 16 } }
    sys.variables.vCycleA = { name: 'CycleA', collection: 'tokens', kind: 'color', values: { light: { alias: 'vCycleB' }, dark: { alias: 'vCycleB' } } }
    sys.variables.vCycleB = { name: 'CycleB', collection: 'tokens', kind: 'color', values: { light: { alias: 'vCycleA' }, dark: { alias: 'vCycleA' } } }

    const report = checkDesigns(doc, {
      pageId: doc.pages[0].id,
      nodeIds: [box.id],
      libraries: new Set(),
      contrast: null,
    })
    expect(report.status).toBe('ok')
    if (report.status === 'ok') {
      const widthRow = report.rows.dimensions.find(r => r.field === 'width')
      expect(widthRow?.choices.map(c => c.id)).toEqual(['vGood'])
    }
  })

  test('#7797.6 applyDesignCheckFixes pre-validates all variable fixes atomically without partial draft mutation', () => {
    const doc = blank('AtomicFixes 7797')
    const box = node('rectangle', 0, 0, 16, 32)
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    const sys = doc.designSystem = emptySystem()
    sys.collections.size = { name: 'Size', modes: ['default'], defaultMode: 'default' }
    sys.activeModes.size = 'default'
    sys.variables.v16 = { name: 'Size 16', collection: 'size', kind: 'number', values: { default: 16 } }
    sys.variables.v32 = { name: 'Size 32', collection: 'size', kind: 'number', values: { default: 32 } }

    const report = checkDesigns(doc, {
      pageId: doc.pages[0].id,
      nodeIds: [box.id],
      libraries: new Set(),
      contrast: null,
    })
    expect(report.status).toBe('ok')
    if (report.status !== 'ok') return

    const widthRow = report.rows.dimensions.find(r => r.field === 'width')!
    const heightRow = report.rows.dimensions.find(r => r.field === 'height')!
    const draft = structuredClone(doc)
    // Simulate v32 being deleted before batch apply
    delete draft.designSystem!.variables.v32

    expect(() =>
      applyDesignCheckFixes(draft, [
        { row: widthRow, choice: widthRow.choices[0] },
        { row: heightRow, choice: heightRow.choices[0] },
      ]),
    ).toThrow(/no longer available/)

    // First fix (width -> v16) must NOT have been partially applied!
    expect(draft.nodes[box.id].bindings).toBeUndefined()
  })
})
