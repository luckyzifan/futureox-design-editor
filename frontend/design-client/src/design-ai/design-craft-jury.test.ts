import { describe, expect, it } from 'vitest'
import { blank, defaultLayout, node, paint } from '../model'
import { emptySystem } from '../design-system'
import {
  CRAFT_SECTION_SLUGS,
  composeCraftPrompt,
  isCraftSectionSlug,
  resolveCraftSections,
} from './craft-rules'
import {
  lintDesignDocument,
  parseCssColor,
  wcagContrastRatio,
} from './design-linter'
import {
  CRITIQUE_WEIGHTS,
  computeWeightedComposite,
  createCritiqueRatchet,
  parsePanelistTags,
  seedCritiqueFromLinter,
} from './critique-ratchet'
import { resolveSlashCommand } from './slash-commands'

describe('craft-rules (4th-axis universal craft catalog)', () => {
  it('composes only declared craft sections and deduplicates in order', () => {
    expect(CRAFT_SECTION_SLUGS).toContain('typography')
    expect(CRAFT_SECTION_SLUGS).toContain('anti-ai-slop')
    expect(isCraftSectionSlug('layout-rhythm')).toBe(true)
    expect(isCraftSectionSlug('nonexistent')).toBe(false)

    const resolved = resolveCraftSections(['color', 'typography', 'color'])
    expect(resolved.map(s => s.slug)).toEqual(['color', 'typography'])

    const prompt = composeCraftPrompt(['typography', 'anti-ai-slop'])
    expect(prompt).toContain('Typography & Scale')
    expect(prompt).toContain('Anti-AI-Slop Discipline')
    expect(prompt).not.toContain('Interactive State Coverage')
    expect(composeCraftPrompt([])).toBe('')
  })

  it('fails closed on unknown or non-array craft slugs', () => {
    expect(() => resolveCraftSections(['typography', 'typo-slug'])).toThrow(/Unknown craft section slug/)
    expect(() => resolveCraftSections('typography' as unknown as string[])).toThrow(TypeError)
  })
})

describe('design-linter (deterministic offline WCAG & craft checks)', () => {
  it('computes accurate WCAG 2.1 contrast ratios', () => {
    const black = parseCssColor('#000000')!
    const white = parseCssColor('#ffffff')!
    expect(wcagContrastRatio(black, white)).toBeCloseTo(21, 1)
    expect(wcagContrastRatio(white, white)).toBeCloseTo(1, 3)

    const faintGray = parseCssColor('#cccccc')!
    expect(wcagContrastRatio(faintGray, white)).toBeLessThan(2.0)
  })

  it('flags contrast, tiny text, cramped buttons, off-grid layout, unbound tokens, and AI slop', () => {
    const doc = blank('Audit Fixture')
    const page = doc.pages[0]
    page.background = '#ffffff'

    const ds = emptySystem()
    ds.collections.brand = { name: 'Brand', modes: ['light'], defaultMode: 'light' }
    ds.variables['var-primary'] = {
      name: 'primary',
      collection: 'brand',
      kind: 'color',
      values: { light: '#1d4ed8' },
    }
    doc.designSystem = ds

    const card = node('frame', 0, 0, 400, 300)
    card.name = 'Hero Card'
    card.fills = [paint('#ffffff')]
    card.layout = { ...defaultLayout(), mode: 'vertical', gap: 13, padding: [15, 16, 16, 16] }
    doc.nodes[card.id] = card
    page.children.push(card.id)

    // Low-contrast tiny text + placeholder copy.
    const badText = node('text', 0, 0, 200, 20)
    badText.name = 'Subtitle'
    badText.text = 'Lorem ipsum dolor sit amet'
    badText.fontSize = 9
    badText.fills = [paint('#dddddd')]
    doc.nodes[badText.id] = badText
    card.children.push(badText.id)

    // Cramped interactive button.
    const btn = node('frame', 0, 40, 120, 22)
    btn.name = 'Primary Button'
    btn.fills = [paint('#111827')]
    doc.nodes[btn.id] = btn
    card.children.push(btn.id)

    // Generic AI-slop Tailwind indigo-to-purple gradient.
    const slop = node('rectangle', 0, 80, 200, 80)
    slop.name = 'AI Banner'
    const grad = paint('#6366f1', 'linear')
    grad.stops = [
      { offset: 0, color: '#6366f1' },
      { offset: 1, color: '#a855f7' },
    ]
    slop.fills = [grad]
    doc.nodes[slop.id] = slop
    card.children.push(slop.id)

    // 3 emoji labels.
    for (let i = 0; i < 3; i++) {
      const e = node('text', 0, 170 + i * 24, 160, 20)
      e.name = `Badge ${i}`
      e.text = `🚀 Fast Feature ${i}`
      e.fontSize = 14
      e.fills = [paint('#111111')]
      doc.nodes[e.id] = e
      card.children.push(e.id)
    }

    const report = lintDesignDocument(doc, { pageId: page.id })
    const rules = new Set(report.findings.map(f => f.rule))
    expect(rules.has('wcag-contrast')).toBe(true)
    expect(rules.has('min-font-size')).toBe(true)
    expect(rules.has('anti-ai-slop-copy')).toBe(true)
    expect(rules.has('hit-target-size')).toBe(true)
    expect(rules.has('layout-rhythm')).toBe(true)
    expect(rules.has('unbound-color-token')).toBe(true)
    expect(rules.has('anti-ai-slop-palette')).toBe(true)
    expect(rules.has('anti-ai-slop-emoji')).toBe(true)
    expect(report.counts.p0).toBeGreaterThanOrEqual(2)
    expect(report.score).toBeLessThan(8.0)

    // Seeded Design Jury rubric is complete and inherits axis scores.
    const seeded = seedCritiqueFromLinter(report)
    expect(seeded.complete).toBe(true)
    expect(seeded.scores.accessibility).toBe(report.byAxis.accessibility)
  })

  it('scores a clean accessible layout at 10.0', () => {
    const doc = blank('Clean')
    const page = doc.pages[0]
    page.background = '#ffffff'

    const frame = node('frame', 0, 0, 400, 200)
    frame.name = 'Clean Card'
    frame.fills = [paint('#ffffff')]
    frame.layout = { ...defaultLayout(), mode: 'vertical', gap: 16, padding: [24, 24, 24, 24] }
    doc.nodes[frame.id] = frame
    page.children.push(frame.id)

    const heading = node('text', 0, 0, 320, 32)
    heading.name = 'Title'
    heading.text = 'Monthly Revenue'
    heading.fontSize = 24
    heading.fills = [paint('#111827')]
    doc.nodes[heading.id] = heading
    frame.children.push(heading.id)

    const cta = node('frame', 0, 48, 140, 40)
    cta.name = 'Export Button'
    cta.fills = [paint('#111827')]
    doc.nodes[cta.id] = cta
    frame.children.push(cta.id)

    const report = lintDesignDocument(doc)
    expect(report.findings).toEqual([])
    expect(report.score).toBe(10)
  })
})

describe('critique-ratchet (same-session Design Jury)', () => {
  it('parses PANELIST tags, computes exact weighted composites, and ratchets to ship / ship_best', () => {
    expect(CRITIQUE_WEIGHTS.designer).toBe(0)
    expect(computeWeightedComposite({ critic: 8, brand: 8, accessibility: 8, copy: 8 })).toBe(8)
    expect(computeWeightedComposite({ critic: 9, brand: 7, accessibility: 8, copy: 6 })).toBe(7.8)

    const ratchet = createCritiqueRatchet<string>({ threshold: 8.0, maxRounds: 2 })

    const round1Text = `
      <PANELIST role="designer">Built hero layout with balanced 24px spacing.</PANELIST>
      <PANELIST role="critic">{"score": 7.5, "summary": "Good hierarchy, tight footer.", "issues": ["Increase footer spacing"]}</PANELIST>
      <PANELIST role="brand">score: 8.0\n- Matches neutral surface system</PANELIST>
      <PANELIST role="accessibility">{"score": 7.0, "summary": "Muted caption contrast borderline."}</PANELIST>
      <PANELIST role="copy">{"score": 8.0, "summary": "Clear product voice."}</PANELIST>
    `
    const parsed1 = parsePanelistTags(round1Text)
    expect(parsed1.complete).toBe(true)
    const d1 = ratchet.recordRound(parsed1, 'snapshot-r1')
    expect(d1.status).toBe('iterate')
    expect(d1.composite).toBe(7.6)

    // Round 2 dips slightly -> maxRounds reached -> ships highest-scoring round 1 snapshot.
    const parsed2 = parsePanelistTags(`
      <PANELIST role="critic">{"score": 7.0}</PANELIST>
      <PANELIST role="brand">{"score": 7.5}</PANELIST>
      <PANELIST role="accessibility">{"score": 7.5}</PANELIST>
      <PANELIST role="copy">{"score": 7.0}</PANELIST>
    `)
    const d2 = ratchet.recordRound(parsed2, 'snapshot-r2')
    expect(d2.status).toBe('ship_best')
    expect(d2.bestRound?.snapshot).toBe('snapshot-r1')
    expect(d2.bestRound?.composite).toBe(7.6)
  })

  it('fails closed as degraded when required panelist scores are missing or malformed', () => {
    const ratchet = createCritiqueRatchet({ threshold: 8.0, maxRounds: 3 })
    const incomplete = parsePanelistTags(`
      <PANELIST role="critic">{"score": 9.5}</PANELIST>
      <PANELIST role="accessibility">{"score": "not-a-number"}</PANELIST>
    `)
    expect(incomplete.complete).toBe(false)
    expect(incomplete.missingRoles).toEqual(['brand', 'accessibility', 'copy'])
    expect(incomplete.malformedRoles).toEqual(['accessibility'])

    const decision = ratchet.recordRound(incomplete)
    expect(decision.status).toBe('degraded')
    expect(decision.composite).toBeNull()
  })

  it('registers /lint and /jury slash commands and aliases', () => {
    expect(resolveSlashCommand('lint')?.name).toBe('lint')
    expect(resolveSlashCommand('audit')?.name).toBe('lint')
    expect(resolveSlashCommand('jury')?.name).toBe('jury')
    expect(resolveSlashCommand('critique')?.name).toBe('jury')
  })
})
