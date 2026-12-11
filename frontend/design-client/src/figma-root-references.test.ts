import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import {
  evaluateFigmaRootReferences,
  ROOT_FIGMA_REFERENCE_BUDGETS,
} from '../scripts/check-figma-root-references'

const fidelitySource = fileURLToPath(new URL('../public/fidelity', import.meta.url))

async function copyRootFidelityPack(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'figma-root-references-'))
  const casesJson = await readFile(join(fidelitySource, 'cases.json'))
  await writeFile(join(dir, 'cases.json'), casesJson)
  for (const id of Object.keys(ROOT_FIGMA_REFERENCE_BUDGETS)) {
    await cp(join(fidelitySource, `${id}.png`), join(dir, `${id}.png`))
  }
  return dir
}

describe('Figma 20 root reference CPU pixel gate (#1265)', () => {
  test('enforces exact 0-diff baselines, #1265 1-3 code ceilings, and explicit open-issue tags', async () => {
    const report = await evaluateFigmaRootReferences()
    expect(report.passed).toBe(true)
    expect(report.counts).toEqual({
      pass: 20,
      exactZeroDiff: 12,
      boundedRounding: 4,
      stochasticDitherBounded: 2,
      trackedOpenIssue: 2,
      budgetExceeded: 0,
      missing: 0,
      invalid: 0,
      renderError: 0,
    })

    const byId = new Map(report.rows.map(row => [row.id, row]))
    for (const exactId of [
      'rectangle',
      'pass-through',
      'rotated-curve',
      'alpha-curve',
      'coverage-overlap',
      'coverage-overlap-2x',
      'curve',
      'isolated-opacity',
      'large-nested',
      'mask-outside',
      'mask-overlap',
      'pass-through-opacity',
    ]) {
      const row = byId.get(exactId)!
      expect(row.category).toBe('exact')
      expect(row.differentPixels).toBe(0)
      expect(row.maxChannelDelta).toBe(0)
    }

    for (const [id, maxChannel] of [
      ['group-blur', 2],
      ['group-inner-shadow', 1],
      ['group-shadow', 2],
      ['pass-through-blur', 2],
    ] as const) {
      const row = byId.get(id)!
      expect(row.category).toBe('bounded-rounding')
      expect(row.issue).toBe('#1265')
      expect(row.differentPixels).toBeGreaterThan(0)
      expect(row.differentPixels!).toBeLessThanOrEqual(ROOT_FIGMA_REFERENCE_BUDGETS[id].maxDifferentPixels)
      expect(row.maxChannelDelta).toBe(maxChannel)
    }

    // Preserve stochastic dither bounds and multi-radius/backdrop ceilings without claiming exact 0-diff parity.
    expect(byId.get('layer-blur')).toMatchObject({
      category: 'stochastic-dither-bounded',
      issue: '#282',
      differentPixels: 860,
      maxChannelDelta: 1,
    })
    expect(byId.get('shadow')).toMatchObject({
      category: 'stochastic-dither-bounded',
      issue: '#284',
      differentPixels: 307,
      maxChannelDelta: 1,
    })
    expect(byId.get('backdrop-blur')).toMatchObject({
      category: 'tracked-open-issue',
      issue: '#179',
      differentPixels: 1028,
      maxChannelDelta: 2,
    })
    expect(byId.get('blur-radii')).toMatchObject({
      category: 'tracked-open-issue',
      issue: '#282',
      differentPixels: 2663,
      maxChannelDelta: 2,
    })
  }, 30_000)

  test('fails explicitly when a root reference PNG is missing', async () => {
    const dir = await copyRootFidelityPack()
    try {
      await rm(join(dir, 'group-blur.png'))
      const missingReport = await evaluateFigmaRootReferences({ fidelityDir: dir })
      expect(missingReport.passed).toBe(false)
      expect(missingReport.counts.missing).toBe(1)
      expect(missingReport.rows.find(row => row.id === 'group-blur')?.status).toBe('missing')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 30_000)

  test('fails explicitly when a root reference exceeds a tightened tolerance', async () => {
    const dir = await copyRootFidelityPack()
    try {
      const stricter = {
        ...ROOT_FIGMA_REFERENCE_BUDGETS,
        'group-shadow': { ...ROOT_FIGMA_REFERENCE_BUDGETS['group-shadow'], maxChannelDelta: 1 },
      }
      const exceededReport = await evaluateFigmaRootReferences({ fidelityDir: dir, budgets: stricter })
      expect(exceededReport.passed).toBe(false)
      expect(exceededReport.counts.budgetExceeded).toBe(1)
      expect(exceededReport.rows.find(row => row.id === 'group-shadow')?.status).toBe('budget-exceeded')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 30_000)
})
