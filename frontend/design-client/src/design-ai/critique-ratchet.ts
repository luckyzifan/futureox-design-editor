/**
 * Same-session Design Jury / Critique Quality Ratchet engine.
 *
 * Adapted from the weighted multi-panelist critique loop:
 * - Panelists (`critic`, `brand`, `accessibility`, `copy`) emit structured
 *   `<PANELIST role="...">...</PANELIST>` tags inside the same LLM session so
 *   zero redundant multi-agent context is duplicated.
 * - Scores combine via fixed host-owned weights (critic 40%, brand 20%,
 *   accessibility 20%, copy 20%; designer has 0 scoring weight).
 * - Fail-closed: malformed or missing required panelist scores yield an
 *   explicit `degraded` decision rather than silently passing.
 * - Preserves the highest-scoring round snapshot so hitting `maxRounds`
 *   cleanly ships the best verified candidate (`ship_best`).
 */

import type { DesignLintReport } from './design-linter'

export type PanelistRole = 'designer' | 'critic' | 'brand' | 'accessibility' | 'copy'
export type ScoringPanelistRole = Exclude<PanelistRole, 'designer'>

export const SCORING_ROLES: readonly ScoringPanelistRole[] = Object.freeze([
  'critic',
  'brand',
  'accessibility',
  'copy',
])

export const CRITIQUE_WEIGHTS: Readonly<Record<PanelistRole, number>> = Object.freeze({
  designer: 0,
  critic: 0.4,
  brand: 0.2,
  accessibility: 0.2,
  copy: 0.2,
})

export const DEFAULT_CRITIQUE_THRESHOLD = 8.0
export const DEFAULT_MAX_CRITIQUE_ROUNDS = 3
const MAX_PARSE_INPUT_CHARS = 256 * 1024

export interface PanelistEntry {
  readonly role: PanelistRole
  readonly score: number | null
  readonly summary: string
  readonly issues: readonly string[]
  readonly raw: string
}

export interface ParsedPanelistOutput {
  readonly entries: readonly PanelistEntry[]
  readonly scores: Partial<Record<ScoringPanelistRole, number>>
  readonly missingRoles: readonly ScoringPanelistRole[]
  readonly malformedRoles: readonly PanelistRole[]
  readonly complete: boolean
}

export type CritiqueStatus =
  | 'ship'
  | 'iterate'
  | 'ship_best'
  | 'degraded'
  | 'interrupted'
  | 'timed_out'

export interface CritiqueRoundRecord<TSnapshot = unknown> {
  readonly round: number
  readonly composite: number | null
  readonly scores: Partial<Record<ScoringPanelistRole, number>>
  readonly missingRoles: readonly ScoringPanelistRole[]
  readonly entries: readonly PanelistEntry[]
  readonly snapshot?: TSnapshot
}

export interface CritiqueDecision<TSnapshot = unknown> {
  readonly status: CritiqueStatus
  readonly round: number
  readonly maxRounds: number
  readonly threshold: number
  readonly composite: number | null
  readonly bestRound: CritiqueRoundRecord<TSnapshot> | null
  readonly missingRoles: readonly ScoringPanelistRole[]
  readonly reason: string
}

const VALID_ROLES = new Set<string>(['designer', 'critic', 'brand', 'accessibility', 'copy'])

function isScoringRole(role: PanelistRole): role is ScoringPanelistRole {
  return role !== 'designer'
}

function validScore(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (value < 0 || value > 10) return null
  return Math.round(value * 100) / 100
}

function parseSinglePanelistBody(body: string): {
  score: number | null
  summary: string
  issues: string[]
} {
  const trimmed = body.trim()
  if (!trimmed) return { score: null, summary: '', issues: [] }

  // Attempt JSON payload first (supports fenced ```json blocks as well).
  const jsonCandidate = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  if (jsonCandidate.startsWith('{') && jsonCandidate.endsWith('}')) {
    try {
      const obj = JSON.parse(jsonCandidate) as Record<string, unknown>
      const rawScore = typeof obj.score === 'string'
        ? (obj.score.trim() === '' ? Number.NaN : Number(obj.score.trim()))
        : obj.score
      const score = validScore(rawScore)
      const summary = typeof obj.summary === 'string' ? obj.summary.trim() : ''
      const issues = Array.isArray(obj.issues)
        ? obj.issues.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map(s => s.trim())
        : []
      return { score, summary, issues }
    } catch {
      // Fall through to plain-text score parser.
    }
  }

  const scoreMatch = /(?:^|\r?\n)\s*(?:score|评分)\s*[:：]\s*([0-9]+(?:\.[0-9]+)?)(?:\s*\/\s*10(?:\.0+)?)?\s*(?:\r?\n|$)/i.exec(trimmed)
  const score = scoreMatch ? validScore(Number(scoreMatch[1])) : null
  const lines = trimmed.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const issues = lines
    .filter(l => /^[-*•]\s+/.test(l))
    .map(l => l.replace(/^[-*•]\s+/, '').trim())
  const summaryLine = lines.find(l => !/^[-*•]\s+/.test(l) && !/^(?:score|评分)\s*[:：]/i.test(l)) ?? ''
  return { score, summary: summaryLine, issues }
}

/**
 * Extract `<PANELIST role="...">...</PANELIST>` tags from model output.
 * Never throws on malformed prose; marks missing or invalid scoring roles explicitly.
 */
export function parsePanelistTags(text: string): ParsedPanelistOutput {
  const bounded = typeof text === 'string' ? text.slice(0, MAX_PARSE_INPUT_CHARS) : ''
  const entries: PanelistEntry[] = []
  const scores: Partial<Record<ScoringPanelistRole, number>> = {}
  const malformedRoles: PanelistRole[] = []

  const tagRe = /<PANELIST\s+role\s*=\s*["']([a-z_-]+)["']\s*>([\s\S]*?)<\/PANELIST>/gi
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(bounded)) !== null) {
    const rawRole = match[1].toLowerCase()
    if (!VALID_ROLES.has(rawRole)) continue
    const role = rawRole as PanelistRole
    const parsed = parseSinglePanelistBody(match[2])
    entries.push({
      role,
      score: parsed.score,
      summary: parsed.summary,
      issues: parsed.issues,
      raw: match[2].trim(),
    })
    if (isScoringRole(role)) {
      if (parsed.score !== null) {
        scores[role] = parsed.score
        const malformedIdx = malformedRoles.indexOf(role)
        if (malformedIdx >= 0) malformedRoles.splice(malformedIdx, 1)
      } else if (scores[role] === undefined && !malformedRoles.includes(role)) {
        malformedRoles.push(role)
      }
    }
  }

  const missingRoles = SCORING_ROLES.filter(role => scores[role] === undefined)
  return {
    entries,
    scores,
    missingRoles,
    malformedRoles,
    complete: missingRoles.length === 0,
  }
}

/**
 * Compute weighted composite score across all 4 required scoring panelists.
 * Throws fail-closed if any required score is missing or out of `[0, 10]`.
 */
export function computeWeightedComposite(
  scores: Readonly<Record<ScoringPanelistRole, number>>,
): number {
  let total = 0
  for (const role of SCORING_ROLES) {
    const v = validScore(scores[role])
    if (v === null) {
      throw new RangeError(`Invalid or missing panelist score for role "${role}"`)
    }
    total += v * CRITIQUE_WEIGHTS[role]
  }
  return Math.round(total * 100) / 100
}

export interface CritiqueRatchet<TSnapshot = unknown> {
  recordRound(parsed: ParsedPanelistOutput, snapshot?: TSnapshot): CritiqueDecision<TSnapshot>
  abort(reason: 'interrupted' | 'timed_out'): CritiqueDecision<TSnapshot>
  rounds(): readonly CritiqueRoundRecord<TSnapshot>[]
  bestRound(): CritiqueRoundRecord<TSnapshot> | null
}

export function createCritiqueRatchet<TSnapshot = unknown>(options: {
  threshold?: number
  maxRounds?: number
} = {}): CritiqueRatchet<TSnapshot> {
  const threshold = options.threshold ?? DEFAULT_CRITIQUE_THRESHOLD
  const maxRounds = options.maxRounds ?? DEFAULT_MAX_CRITIQUE_ROUNDS
  if (!Number.isFinite(threshold) || threshold < 1 || threshold > 10) {
    throw new RangeError(`Invalid critique threshold: ${threshold}`)
  }
  if (!Number.isSafeInteger(maxRounds) || maxRounds < 1 || maxRounds > 10) {
    throw new RangeError(`Invalid critique maxRounds: ${maxRounds}`)
  }

  const history: CritiqueRoundRecord<TSnapshot>[] = []
  let best: CritiqueRoundRecord<TSnapshot> | null = null
  let terminalDecision: CritiqueDecision<TSnapshot> | null = null

  return {
    recordRound(parsed, snapshot) {
      if (terminalDecision) return terminalDecision
      if (history.length >= maxRounds) {
        terminalDecision = best
          ? {
              status: 'ship_best',
              round: history.length,
              maxRounds,
              threshold,
              composite: best.composite,
              bestRound: best,
              missingRoles: [],
              reason: `Reached maxRounds (${maxRounds}); shipping best round #${best.round} (${best.composite?.toFixed(2)}).`,
            }
          : {
              status: 'degraded',
              round: history.length,
              maxRounds,
              threshold,
              composite: null,
              bestRound: null,
              missingRoles: SCORING_ROLES,
              reason: `Reached maxRounds (${maxRounds}) without a valid scoring round.`,
            }
        return terminalDecision
      }
      const round = history.length + 1
      const invalidRoles = SCORING_ROLES.filter(role => validScore(parsed.scores?.[role]) === null)
      if (!parsed.complete || invalidRoles.length > 0) {
        const missingRoles = [...new Set([...(parsed.missingRoles ?? []), ...invalidRoles])]
        const sanitizedScores: Partial<Record<ScoringPanelistRole, number>> = {}
        for (const role of SCORING_ROLES) {
          const valid = validScore(parsed.scores?.[role])
          if (valid !== null) sanitizedScores[role] = valid
        }
        const rec: CritiqueRoundRecord<TSnapshot> = {
          round,
          composite: null,
          scores: sanitizedScores,
          missingRoles,
          entries: parsed.entries,
          snapshot,
        }
        history.push(rec)
        const decision: CritiqueDecision<TSnapshot> = {
          status: 'degraded',
          round,
          maxRounds,
          threshold,
          composite: null,
          bestRound: best,
          missingRoles,
          reason: `Missing or invalid required panelist scores: ${missingRoles.join(', ')}`,
        }
        if (round >= maxRounds) terminalDecision = decision
        return decision
      }

      const composite = computeWeightedComposite(parsed.scores as Record<ScoringPanelistRole, number>)
      const rec: CritiqueRoundRecord<TSnapshot> = {
        round,
        composite,
        scores: parsed.scores,
        missingRoles: [],
        entries: parsed.entries,
        snapshot,
      }
      history.push(rec)
      if (!best || (best.composite ?? -1) < composite) {
        best = rec
      }

      if (composite >= threshold) {
        terminalDecision = {
          status: 'ship',
          round,
          maxRounds,
          threshold,
          composite,
          bestRound: best,
          missingRoles: [],
          reason: `Composite ${composite.toFixed(2)} met ship threshold ${threshold.toFixed(1)}.`,
        }
        return terminalDecision
      }

      if (round >= maxRounds) {
        terminalDecision = {
          status: 'ship_best',
          round,
          maxRounds,
          threshold,
          composite: best.composite,
          bestRound: best,
          missingRoles: [],
          reason: `Reached maxRounds (${maxRounds}); shipping best round #${best.round} (${best.composite?.toFixed(2)}).`,
        }
        return terminalDecision
      }

      return {
        status: 'iterate',
        round,
        maxRounds,
        threshold,
        composite,
        bestRound: best,
        missingRoles: [],
        reason: `Composite ${composite.toFixed(2)} below ${threshold.toFixed(1)}; continue to round ${round + 1}.`,
      }
    },

    abort(reason) {
      if (terminalDecision) return terminalDecision
      terminalDecision = {
        status: reason,
        round: history.length,
        maxRounds,
        threshold,
        composite: best?.composite ?? null,
        bestRound: best,
        missingRoles: [],
        reason: reason === 'timed_out' ? 'Critique loop timed out; keeping best verified round.' : 'Critique loop interrupted by user.',
      }
      return terminalDecision
    },

    rounds: () => history,
    bestRound: () => best,
  }
}

/**
 * Bridge deterministic offline `lintDesignDocument` results into a valid initial
 * Design Jury rubric so automated checks anchor LLM critique in objective facts.
 */
export function seedCritiqueFromLinter(report: DesignLintReport): ParsedPanelistOutput {
  const byRole: Record<ScoringPanelistRole, string[]> = {
    critic: [],
    brand: [],
    accessibility: [],
    copy: [],
  }
  for (const f of report.findings) {
    const line = `[${f.severity}] ${f.nodeName}: ${f.message}`
    if (f.rule === 'wcag-contrast' || f.rule === 'min-font-size' || f.rule === 'hit-target-size') {
      byRole.accessibility.push(line)
    } else if (f.rule === 'unbound-color-token' || f.rule === 'anti-ai-slop-palette') {
      byRole.brand.push(line)
    } else if (f.rule === 'anti-ai-slop-copy') {
      byRole.copy.push(line)
    } else {
      byRole.critic.push(line)
    }
  }

  const scores: Partial<Record<ScoringPanelistRole, number>> = {}
  const missingRoles: ScoringPanelistRole[] = []
  const malformedRoles: PanelistRole[] = []
  const entries: PanelistEntry[] = SCORING_ROLES.map(role => {
    const score = validScore(report.byAxis?.[role])
    if (score !== null) {
      scores[role] = score
    } else {
      missingRoles.push(role)
      malformedRoles.push(role)
    }
    return {
      role,
      score,
      summary: byRole[role].length === 0
        ? `No deterministic ${role} lint issues across ${report.scannedNodes} layers.`
        : `${byRole[role].length} deterministic ${role} issue(s) found.`,
      issues: byRole[role],
      raw: JSON.stringify({ score, issues: byRole[role] }),
    }
  })

  return {
    entries,
    scores,
    missingRoles,
    malformedRoles,
    complete: missingRoles.length === 0,
  }
}
