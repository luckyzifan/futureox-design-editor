/**
 * Universal 4th-axis Craft rules catalog for Futureox Design Agent skills.
 *
 * Adapted from the composable Craft-axis architecture:
 * - Universal UI craftsmanship (typography, color, layout rhythm, accessibility,
 *   interaction states, anti-AI-slop) lives in one authoritative catalog rather
 *   than being duplicated across every skill prompt.
 * - Skills explicitly declare `craft: [...]` frontmatter slugs; only declared
 *   sections are composed into prompts so unused rules never bloat context.
 * - Fail-closed: unknown or malformed craft slugs throw immediately.
 */

export const CRAFT_SECTION_SLUGS = Object.freeze([
  'typography',
  'color',
  'layout-rhythm',
  'accessibility-baseline',
  'state-coverage',
  'anti-ai-slop',
] as const)

export type CraftSectionSlug = (typeof CRAFT_SECTION_SLUGS)[number]

export interface CraftSection {
  readonly slug: CraftSectionSlug
  readonly title: string
  readonly summary: string
  readonly rules: readonly string[]
}

export const CRAFT_SECTIONS: Readonly<Record<CraftSectionSlug, CraftSection>> = Object.freeze({
  typography: Object.freeze({
    slug: 'typography',
    title: 'Typography & Scale',
    summary: 'Clear visual hierarchy, readable floors, and optical line rhythm.',
    rules: Object.freeze([
      'Establish at most 4–5 intentional type steps (display, section title, card title, body, caption) with >= 1.25× ratio between adjacent levels.',
      'Keep body copy >= 14px (line-height 1.45–1.6) and captions/metadata >= 12px; never drop readable UI text below 12px.',
      'Tighten display tracking slightly (-0.02em to -0.04em) and constrain long-form body columns to 55–72 characters.',
      'Align numeric KPIs, prices, and table columns with tabular figures and consistent decimal precision.',
    ]),
  }),
  color: Object.freeze({
    slug: 'color',
    title: 'Color Architecture & Tokens',
    summary: 'Semantic surface layering and restrained accent discipline.',
    rules: Object.freeze([
      'Bind fills and strokes to existing document color variables/styles whenever the design system already defines tokens.',
      'Use a 3-tier neutral surface ladder (canvas, elevated surface, subtle fill) with at most one primary accent and clear semantic status colors.',
      'Avoid muddy mid-opacity gray text over tinted surfaces; tint neutrals slightly toward the brand hue instead of raw #808080.',
    ]),
  }),
  'layout-rhythm': Object.freeze({
    slug: 'layout-rhythm',
    title: 'Layout Rhythm & Spatial Hierarchy',
    summary: 'Consistent 4px/8px grid cadence and intentional negative space.',
    rules: Object.freeze([
      'Snap Auto Layout gaps, padding, and radii to the 4px base grid (4, 8, 12, 16, 20, 24, 32, 48, 64).',
      'Enforce inner <= outer spacing: padding inside a card must be smaller than or equal to spacing separating sibling cards or sections.',
      'Give every frame explicit Auto Layout direction, alignment, and hug/fill sizing so content never clips or overlaps on resize.',
    ]),
  }),
  'accessibility-baseline': Object.freeze({
    slug: 'accessibility-baseline',
    title: 'WCAG Accessibility Baseline',
    summary: 'Objective contrast floors and operable hit targets.',
    rules: Object.freeze([
      'Meet WCAG 2.1 AA contrast: >= 4.5:1 for normal text and >= 3.0:1 for large text (>= 18px regular or >= 14px bold) and key UI boundaries.',
      'Keep desktop interactive controls >= 28px tall (recommended 32–40px) and mobile touch targets >= 44×44px.',
      'Never encode status by color alone; pair color with label, icon, or shape cues.',
    ]),
  }),
  'state-coverage': Object.freeze({
    slug: 'state-coverage',
    title: 'Interactive State Coverage',
    summary: 'Complete real-world component and data states.',
    rules: Object.freeze([
      'Design explicit Default, Hover, Active/Pressed, Focus-Visible, and Disabled states for interactive components.',
      'Account for empty, loading, error, and long-text truncation states instead of only ideal happy-path copy.',
    ]),
  }),
  'anti-ai-slop': Object.freeze({
    slug: 'anti-ai-slop',
    title: 'Anti-AI-Slop Discipline',
    summary: 'Avoid generic AI visual clichés and placeholder filler.',
    rules: Object.freeze([
      'Do not default to generic Tailwind indigo (#6366F1 / #4F46E5) paired with purple-cyan hero gradients unless the brand specifically calls for it.',
      'Use crisp vector icons instead of raw emoji as primary UI iconography.',
      'Write domain-authentic copy and realistic numbers; never ship Lorem Ipsum, Acme Corp, or meaningless placeholder strings.',
      'Avoid uniform bento-card repetition without a clear focal hero or primary action.',
    ]),
  }),
})

const SLUG_SET = new Set<string>(CRAFT_SECTION_SLUGS)

export function isCraftSectionSlug(value: unknown): value is CraftSectionSlug {
  return typeof value === 'string' && SLUG_SET.has(value)
}

/**
 * Resolve an explicit list of craft slugs into unique CraftSection objects.
 * Fails closed on any unknown or non-string slug.
 */
export function resolveCraftSections(slugs: readonly unknown[]): readonly CraftSection[] {
  if (!Array.isArray(slugs)) {
    throw new TypeError('craft slugs must be an array')
  }
  const seen = new Set<CraftSectionSlug>()
  const out: CraftSection[] = []
  for (const raw of slugs) {
    if (!isCraftSectionSlug(raw)) {
      throw new Error(`Unknown craft section slug: ${String(raw)}`)
    }
    if (seen.has(raw)) continue
    seen.add(raw)
    out.push(CRAFT_SECTIONS[raw])
  }
  return out
}

/**
 * Compose a concise Markdown block containing only the declared craft sections.
 * Returns empty string when no craft sections are requested (zero token bloat).
 */
export function composeCraftPrompt(slugs: readonly CraftSectionSlug[]): string {
  const sections = resolveCraftSections(slugs)
  if (sections.length === 0) return ''
  const parts = ['## Craft Guidelines']
  for (const section of sections) {
    parts.push(`### ${section.title} (${section.slug})`)
    for (const rule of section.rules) {
      parts.push(`- ${rule}`)
    }
  }
  return parts.join('\n')
}
