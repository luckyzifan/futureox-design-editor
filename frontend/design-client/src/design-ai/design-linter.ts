/**
 * Pure deterministic offline Craft & Accessibility Linter for `DesignDocument`.
 *
 * Runs locally in zero LLM tokens to catch objective design quality defects
 * (WCAG 2.1 contrast failures, sub-12px text, cramped hit targets, off-grid
 * auto-layout spacing, unbound color tokens, and AI-slop clichés) and produce
 * structured findings plus 0..10 rubric scores that can seed the Design Jury.
 */

import type { DesignDocument, DesignNode, Paint } from '../model'

export type LintSeverity = 'P0' | 'P1' | 'P2'

export type LintRuleId =
  | 'wcag-contrast'
  | 'min-font-size'
  | 'hit-target-size'
  | 'layout-rhythm'
  | 'unbound-color-token'
  | 'anti-ai-slop-palette'
  | 'anti-ai-slop-copy'
  | 'anti-ai-slop-emoji'

export interface DesignLintFinding {
  readonly rule: LintRuleId
  readonly severity: LintSeverity
  readonly nodeId: string
  readonly nodeName: string
  readonly message: string
  readonly suggestion: string
}

export interface DesignLintReport {
  readonly scannedNodes: number
  readonly maxScannedNodes: number
  readonly score: number
  readonly counts: { readonly p0: number; readonly p1: number; readonly p2: number }
  readonly byAxis: {
    readonly accessibility: number
    readonly brand: number
    readonly critic: number
    readonly copy: number
  }
  readonly findings: readonly DesignLintFinding[]
  readonly truncated: boolean
  readonly truncatedReason?: 'findings' | 'nodes' | 'time'
}

export interface LintDesignOptions {
  readonly pageId?: string
  readonly nodeIds?: readonly string[]
  readonly maxFindings?: number
  /** Bounded node scan budget (caller may narrow downward only; clamped to host ceiling). */
  readonly maxScannedNodes?: number
  /** Optional wall-clock scan time budget in ms (clamped to host ceiling). */
  readonly maxDurationMs?: number
}

export const MAX_LINT_FINDINGS = 200
export const DEFAULT_MAX_SCANNED_NODES = 2_000
export const MAX_SCANNED_NODES_CEILING = 5_000
export const DEFAULT_MAX_LINT_DURATION_MS = 250
export const MAX_LINT_DURATION_MS_CEILING = 1_000

interface Rgba {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
}

const DEFAULT_CANVAS_BG: Rgba = { r: 245, g: 245, b: 245, a: 1 }

const INTERACTIVE_NAME_RE = /\b(btn|button|cta|input|field|tab|chip|switch|toggle|checkbox|radio|select)\b|按钮|输入框|开关|选项卡/i
const PLACEHOLDER_COPY_RE = /\b(lorem\s+ipsum|dolor\s+sit\s+amet|acme\s+corp|john\s+doe|foo\s+bar)\b/i
const SLOP_INDIGO_HEXES = new Set(['#6366f1', '#4f46e5', '#818cf8'])
const SLOP_PURPLE_HEXES = new Set(['#a855f7', '#9333ea', '#8b5cf6', '#7c3aed', '#ec4899', '#06b6d4'])
const EMOJI_RE = /\p{Extended_Pictographic}/gu

/** Parse CSS hex (`#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`) or `rgb()/rgba()`. */
export function parseCssColor(raw: string | undefined): Rgba | null {
  if (!raw || typeof raw !== 'string') return null
  const s = raw.trim().toLowerCase()
  if (s.startsWith('#')) {
    const hex = s.slice(1)
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt(hex[0] + hex[0], 16)
      const g = Number.parseInt(hex[1] + hex[1], 16)
      const b = Number.parseInt(hex[2] + hex[2], 16)
      const a = hex.length === 4 ? Number.parseInt(hex[3] + hex[3], 16) / 255 : 1
      if ([r, g, b, a].some(Number.isNaN)) return null
      return { r, g, b, a }
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16)
      const g = Number.parseInt(hex.slice(2, 4), 16)
      const b = Number.parseInt(hex.slice(4, 6), 16)
      const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1
      if ([r, g, b, a].some(Number.isNaN)) return null
      return { r, g, b, a }
    }
    return null
  }
  const m = /^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(s)
  if (!m) return null
  const r = Math.max(0, Math.min(255, Number(m[1])))
  const g = Math.max(0, Math.min(255, Number(m[2])))
  const b = Math.max(0, Math.min(255, Number(m[3])))
  let a = 1
  if (m[4] !== undefined) {
    a = m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4])
  }
  if (![r, g, b, a].every(Number.isFinite)) return null
  return { r, g, b, a: Math.max(0, Math.min(1, a)) }
}

function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const a = Math.max(0, Math.min(1, fg.a))
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  }
}

function linearizeChannel(channel8: number): number {
  const s = Math.max(0, Math.min(1, channel8 / 255))
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

/** WCAG 2.1 relative luminance in `[0, 1]`. */
export function relativeLuminance(rgb: { r: number; g: number; b: number }): number {
  return (
    0.2126 * linearizeChannel(rgb.r) +
    0.7152 * linearizeChannel(rgb.g) +
    0.0722 * linearizeChannel(rgb.b)
  )
}

/** WCAG 2.1 contrast ratio in `[1, 21]`. */
export function wcagContrastRatio(fg: Rgba, bg: Rgba): number {
  const opaqueBg = bg.a < 1 ? compositeOver(bg, DEFAULT_CANVAS_BG) : bg
  const effectiveFg = fg.a < 1 ? compositeOver(fg, opaqueBg) : fg
  const l1 = relativeLuminance(effectiveFg)
  const l2 = relativeLuminance(opaqueBg)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

function normalizeHex6(raw: string | undefined): string | null {
  const parsed = parseCssColor(raw)
  if (!parsed) return null
  const hex = (n: number) => Math.round(n).toString(16).padStart(2, '0')
  return `#${hex(parsed.r)}${hex(parsed.g)}${hex(parsed.b)}`
}

function topVisibleSolidFill(fills: readonly Paint[] | undefined, nodeOpacity: number): Rgba | null {
  if (!Array.isArray(fills) || fills.length === 0) return null
  for (let i = fills.length - 1; i >= 0; i--) {
    const p = fills[i]
    if (!p || !p.visible || p.kind !== 'solid') continue
    const base = parseCssColor(p.color)
    if (!base) continue
    const alpha = Math.max(0, Math.min(1, base.a * (p.opacity ?? 1) * nodeOpacity))
    if (alpha <= 0.01) continue
    return { r: base.r, g: base.g, b: base.b, a: alpha }
  }
  return null
}

function isMultipleOf4(value: number): boolean {
  if (!Number.isFinite(value) || value === 0) return true
  const rem = Math.abs(value % 4)
  return rem < 1e-4 || Math.abs(rem - 4) < 1e-4
}

function hasColorTokens(doc: DesignDocument): boolean {
  const vars = doc.designSystem?.variables
  if (!vars) return false
  return Object.values(vars).some(v => v?.kind === 'color')
}

function clampScore(value: number): number {
  return Math.round(Math.max(0, Math.min(10, value)) * 10) / 10
}

const SEVERITY_ORDER: Record<LintSeverity, number> = { P0: 0, P1: 1, P2: 2 }

/**
 * Deterministically lint a `DesignDocument` (or a single page / node subset).
 */
export function lintDesignDocument(
  doc: DesignDocument,
  options: LintDesignOptions = {},
): DesignLintReport {
  const cap = Math.max(1, Math.min(MAX_LINT_FINDINGS, options.maxFindings ?? MAX_LINT_FINDINGS))
  const rawNodeBudget = options.maxScannedNodes ?? DEFAULT_MAX_SCANNED_NODES
  const maxScannedNodes = Number.isFinite(rawNodeBudget)
    ? Math.max(1, Math.min(MAX_SCANNED_NODES_CEILING, Math.floor(rawNodeBudget)))
    : DEFAULT_MAX_SCANNED_NODES
  const rawTimeBudget = options.maxDurationMs ?? DEFAULT_MAX_LINT_DURATION_MS
  const maxDurationMs = Number.isFinite(rawTimeBudget)
    ? Math.max(1, Math.min(MAX_LINT_DURATION_MS_CEILING, Math.floor(rawTimeBudget)))
    : DEFAULT_MAX_LINT_DURATION_MS
  const startedAt = Date.now()

  const findings: DesignLintFinding[] = []
  let truncated = false
  let truncatedReason: DesignLintReport['truncatedReason']
  let budgetExhausted = false
  let scannedNodes = 0
  let visitedCount = 0
  let unboundColorReports = 0
  let emojiTextNodes = 0
  let firstEmojiNode: DesignNode | null = null
  const docHasColorTokens = hasColorTokens(doc)

  const markTruncated = (reason: 'findings' | 'nodes' | 'time') => {
    truncated = true
    if (!truncatedReason || reason !== 'findings') truncatedReason = reason
    if (reason === 'nodes' || reason === 'time') budgetExhausted = true
  }

  const push = (finding: DesignLintFinding) => {
    if (findings.length >= cap) {
      markTruncated('findings')
      return
    }
    findings.push(finding)
  }

  const targetPages = options.pageId
    ? doc.pages.filter(p => p.id === options.pageId)
    : doc.pages

  const filterSet = options.nodeIds && options.nodeIds.length > 0 ? new Set(options.nodeIds) : null
  const visited = new Set<string>()

  function inspectNode(node: DesignNode, inheritedBg: Rgba, inScope: boolean): void {
    if (budgetExhausted || !node || !node.visible || visited.has(node.id)) return
    visitedCount += 1
    if ((visitedCount & 63) === 0 && Date.now() - startedAt >= maxDurationMs) {
      markTruncated('time')
      return
    }
    visited.add(node.id)

    const active = inScope || (filterSet ? filterSet.has(node.id) : true)
    const ownSolid = topVisibleSolidFill(node.fills, node.opacity ?? 1)
    const surfaceBg = ownSolid && node.kind !== 'text' ? compositeOver(ownSolid, inheritedBg) : inheritedBg

    if (active) {
      if (scannedNodes >= maxScannedNodes) {
        markTruncated('nodes')
        return
      }
      scannedNodes += 1

      // 1. Text typography, contrast, placeholder copy, and emoji overuse.
      if (node.kind === 'text') {
        const fontSize = Number.isFinite(node.fontSize) ? node.fontSize : 14
        const weight = node.textStyle?.weight ?? 400
        if (fontSize < 12) {
          push({
            rule: 'min-font-size',
            severity: fontSize < 10 ? 'P0' : 'P1',
            nodeId: node.id,
            nodeName: node.name,
            message: `Text size ${fontSize}px is below the 12px readability floor.`,
            suggestion: 'Increase fontSize to at least 12px for captions or 14px for body copy.',
          })
        }

        if (ownSolid) {
          const isLarge = fontSize >= 18 || (fontSize >= 14 && weight >= 700)
          const minRatio = isLarge ? 3.0 : 4.5
          const ratio = wcagContrastRatio(ownSolid, inheritedBg)
          if (ratio < minRatio) {
            const severity: LintSeverity = ratio < (isLarge ? 2.5 : 3.0) ? 'P0' : 'P1'
            push({
              rule: 'wcag-contrast',
              severity,
              nodeId: node.id,
              nodeName: node.name,
              message: `Contrast ratio ${ratio.toFixed(2)}:1 fails WCAG AA (${minRatio.toFixed(1)}:1 required).`,
              suggestion: 'Darken the text fill or increase background contrast to meet WCAG AA.',
            })
          }
        }

        const text = (node.text || '').trim()
        if (text && PLACEHOLDER_COPY_RE.test(text)) {
          push({
            rule: 'anti-ai-slop-copy',
            severity: 'P1',
            nodeId: node.id,
            nodeName: node.name,
            message: `Placeholder copy detected ("${text.slice(0, 48)}").`,
            suggestion: 'Replace filler text with realistic domain copy.',
          })
        }
        if (text) {
          const emojiMatches = text.match(EMOJI_RE)
          if (emojiMatches && emojiMatches.length > 0 && text.length <= 48) {
            emojiTextNodes += 1
            if (!firstEmojiNode) firstEmojiNode = node
          }
        }
      }

      // 2. Interactive hit target height check.
      if (
        (node.kind === 'frame' || node.kind === 'rectangle' || node.kind === 'group') &&
        INTERACTIVE_NAME_RE.test(node.name || '') &&
        Number.isFinite(node.height) &&
        node.height > 0 &&
        node.height < 28
      ) {
        push({
          rule: 'hit-target-size',
          severity: 'P1',
          nodeId: node.id,
          nodeName: node.name,
          message: `Interactive control height ${Math.round(node.height)}px is below 28px minimum.`,
          suggestion: 'Increase control height to >= 32px on desktop or >= 44px on mobile.',
        })
      }

      // 3. Auto-layout 4px rhythm grid check.
      if (node.layout && node.layout.mode !== 'none') {
        const offValues: string[] = []
        if (!isMultipleOf4(node.layout.gap)) offValues.push(`gap=${node.layout.gap}`)
        if (!isMultipleOf4(node.layout.lineGap)) offValues.push(`lineGap=${node.layout.lineGap}`)
        if (Array.isArray(node.layout.padding)) {
          node.layout.padding.forEach((p, idx) => {
            if (!isMultipleOf4(p)) offValues.push(`padding[${idx}]=${p}`)
          })
        }
        if (offValues.length > 0) {
          push({
            rule: 'layout-rhythm',
            severity: 'P2',
            nodeId: node.id,
            nodeName: node.name,
            message: `Auto Layout spacing is off the 4px rhythm grid (${offValues.join(', ')}).`,
            suggestion: 'Snap gap and padding values to multiples of 4px (e.g., 8, 12, 16, 24).',
          })
        }
      }

      // 4. Unbound hardcoded solid fill when document defines color variables.
      if (docHasColorTokens && ownSolid && unboundColorReports < 20) {
        const hasFillBinding =
          Boolean(node.styleRefs?.fills) ||
          Boolean(node.bindings && Object.keys(node.bindings).some(k => k.startsWith('fills')))
        if (!hasFillBinding) {
          unboundColorReports += 1
          push({
            rule: 'unbound-color-token',
            severity: 'P2',
            nodeId: node.id,
            nodeName: node.name,
            message: 'Hardcoded solid fill is not bound to any document color variable or style.',
            suggestion: 'Bind fills to an existing semantic color variable from the design system.',
          })
        }
      }

      // 5. Anti-AI-slop default Tailwind indigo/purple gradient check.
      for (const fill of node.fills || []) {
        if (!fill || !fill.visible) continue
        if (fill.kind === 'linear' && Array.isArray(fill.stops) && fill.stops.length >= 2) {
          const stopHexes = fill.stops.map(s => normalizeHex6(s.color)).filter((h): h is string => !!h)
          const hasIndigo = stopHexes.some(h => SLOP_INDIGO_HEXES.has(h))
          const hasPurpleCyan = stopHexes.some(h => SLOP_PURPLE_HEXES.has(h))
          if (hasIndigo && hasPurpleCyan) {
            push({
              rule: 'anti-ai-slop-palette',
              severity: 'P2',
              nodeId: node.id,
              nodeName: node.name,
              message: 'Generic Tailwind indigo-to-purple/cyan AI cliché gradient detected.',
              suggestion: 'Replace with an intentional brand surface palette or restrained neutral depth.',
            })
            break
          }
        }
      }
    }

    for (const childId of node.children || []) {
      if (budgetExhausted) break
      const child = doc.nodes[childId]
      if (child) inspectNode(child, surfaceBg, active)
    }
  }

  for (const page of targetPages) {
    if (budgetExhausted) break
    const pageBg = parseCssColor(page.background) ?? DEFAULT_CANVAS_BG
    for (const rootId of page.children || []) {
      if (budgetExhausted) break
      const root = doc.nodes[rootId]
      if (root) inspectNode(root, pageBg, filterSet === null)
    }
  }

  if (emojiTextNodes >= 3 && firstEmojiNode) {
    const n: DesignNode = firstEmojiNode
    push({
      rule: 'anti-ai-slop-emoji',
      severity: 'P2',
      nodeId: n.id,
      nodeName: n.name,
      message: `Emoji used as UI iconography across ${emojiTextNodes} short labels.`,
      suggestion: 'Replace decorative emoji icons with crisp vector icons matching stroke weight.',
    })
  }

  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])

  let p0 = 0
  let p1 = 0
  let p2 = 0
  let a11yPenalty = 0
  let brandPenalty = 0
  let criticPenalty = 0
  let copyPenalty = 0

  for (const f of findings) {
    if (f.severity === 'P0') p0 += 1
    else if (f.severity === 'P1') p1 += 1
    else p2 += 1

    const weight = f.severity === 'P0' ? 2.5 : f.severity === 'P1' ? 1.2 : 0.45
    if (f.rule === 'wcag-contrast' || f.rule === 'min-font-size' || f.rule === 'hit-target-size') {
      a11yPenalty += weight
    } else if (f.rule === 'unbound-color-token' || f.rule === 'anti-ai-slop-palette') {
      brandPenalty += weight
    } else if (f.rule === 'anti-ai-slop-copy') {
      copyPenalty += weight
    } else {
      criticPenalty += weight
    }
  }

  const byAxis = {
    accessibility: clampScore(10 - a11yPenalty),
    brand: clampScore(10 - brandPenalty),
    critic: clampScore(10 - criticPenalty - a11yPenalty * 0.25),
    copy: clampScore(10 - copyPenalty),
  }

  // Weighted composite matching Design Jury weights (0.4 critic + 0.2 brand + 0.2 a11y + 0.2 copy).
  const score = clampScore(
    byAxis.critic * 0.4 +
    byAxis.brand * 0.2 +
    byAxis.accessibility * 0.2 +
    byAxis.copy * 0.2,
  )

  return {
    scannedNodes,
    maxScannedNodes,
    score,
    counts: { p0, p1, p2 },
    byAxis,
    findings,
    truncated,
    ...(truncatedReason ? { truncatedReason } : {}),
  }
}
