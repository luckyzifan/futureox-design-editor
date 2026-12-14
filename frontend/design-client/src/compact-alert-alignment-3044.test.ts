import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { expect, test } from 'vitest'
import postcss from 'postcss'

// Shared sheets in the order main.tsx loads them: the later sheet wins a tie.
const sheet = postcss.parse(
  ['styles.css', 'modal-system.css']
    .map(name => readFileSync(new FileURL(`./${name}`, import.meta.url), 'utf8'))
    .join('\n'),
)

type ElementSpec = { tag: string; classes: string[] }
const element = (tag: string, classes: string[]): ElementSpec => ({ tag, classes })

type Compound = { tag: string | null; classes: string[]; not: string[] }
type ChainStep = { combinator: ' ' | '>'; compound: Compound }

// The compact-alert contract only needs type/class/:not() compounds and the two
// layout combinators. Anything richer (:is(), :has(), attributes, sibling
// combinators) is skipped instead of guessed at, and media queries are ignored
// because the alert shell rules live at the top level.
function parseCompound(text: string): Compound | null {
  const compound: Compound = { tag: null, classes: [], not: [] }
  let rest = text.trim()
  if (!rest) return null
  const tag = /^[a-z][a-z0-9-]*/i.exec(rest)
  if (tag) {
    compound.tag = tag[0].toLowerCase()
    rest = rest.slice(tag[0].length)
  }
  while (rest) {
    const excluded = /^:not\(\s*\.([\w-]+)\s*\)/.exec(rest)
    if (excluded) {
      compound.not.push(excluded[1])
      rest = rest.slice(excluded[0].length)
      continue
    }
    const className = /^\.([\w-]+)/.exec(rest)
    if (className) {
      compound.classes.push(className[1])
      rest = rest.slice(className[0].length)
      continue
    }
    return null
  }
  return compound.tag || compound.classes.length ? compound : null
}

function parseSelector(selector: string): ChainStep[] | null {
  const parts: string[] = []
  const combinators: (' ' | '>')[] = []
  let current = ''
  let depth = 0
  let pending: ' ' | '>' = ' '
  for (const char of selector) {
    if (char === '(') depth += 1
    if (char === ')') depth -= 1
    if (depth === 0 && (char === ' ' || char === '>' || char === '\n' || char === '\t')) {
      if (current.trim()) {
        parts.push(current)
        combinators.push(pending)
        current = ''
      }
      pending = char === '>' ? '>' : ' '
      continue
    }
    if (depth === 0 && (char === '+' || char === '~' || char === '[' || char === '*')) return null
    current += char
  }
  if (!current.trim()) return null
  parts.push(current)
  combinators.push(' ')
  const steps: ChainStep[] = []
  for (let index = 0; index < parts.length; index += 1) {
    const compound = parseCompound(parts[index])
    if (!compound) return null
    steps.push({ combinator: combinators[index], compound })
  }
  return steps
}

function compoundMatches(compound: Compound, spec: ElementSpec) {
  if (compound.tag && compound.tag !== spec.tag) return false
  if (!compound.classes.every(name => spec.classes.includes(name))) return false
  return !compound.not.some(name => spec.classes.includes(name))
}

function matchesChain(steps: ChainStep[], chain: ElementSpec[]) {
  let index = chain.length - 1
  for (let step = steps.length - 1; step >= 0; step -= 1) {
    if (index < 0 || !compoundMatches(steps[step].compound, chain[index])) return false
    if (step === 0) return true
    if (steps[step].combinator === '>') {
      index -= 1
      continue
    }
    let ancestor = index - 1
    while (ancestor >= 0 && !compoundMatches(steps[step - 1].compound, chain[ancestor])) ancestor -= 1
    if (ancestor < 0) return false
    index = ancestor
  }
  return false
}

function specificity(steps: ChainStep[]): [number, number, number] {
  const total: [number, number, number] = [0, 0, 0]
  for (const { compound } of steps) {
    if (compound.tag) total[2] += 1
    total[1] += compound.classes.length + compound.not.length
  }
  return total
}

function compare(left: [number, number, number], right: [number, number, number]) {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

type Applied = { value: string; selector: string; weight: [number, number, number] }

/** The declaration a browser would apply for `property` on the last element of
 * `chain`: every matching top-level rule, resolved by specificity then order. */
function appliedDeclaration(chain: ElementSpec[], property: string): Applied | null {
  const candidates: Applied[] = []
  sheet.walkRules(rule => {
    if (rule.parent?.type !== 'root') return
    const steps = parseSelector(rule.selector)
    if (!steps || !matchesChain(steps, chain)) return
    const weight = specificity(steps)
    for (const node of rule.nodes) {
      if (node.type !== 'decl' || node.prop !== property) continue
      candidates.push({ value: node.value, selector: rule.selector.replace(/\s+/g, ' ').trim(), weight })
    }
  })
  let winner: Applied | null = null
  for (const candidate of candidates) if (!winner || compare(candidate.weight, winner.weight) >= 0) winner = candidate
  return winner
}

function box(value: string) {
  const parts = value.split(/\s+/)
  const [block, inline = block] = parts
  return { block, inline }
}

const backdrop = element('div', ['modal-backdrop'])
const compactAlert = element('section', ['remote-modal', 'dialog-compact-alert'])
const plainModal = element('section', ['remote-modal'])
const alertChain = [backdrop, compactAlert]
const alertTitleChain = [...alertChain, element('h2', [])]
const plainChain = [backdrop, plainModal]
const plainTitleChain = [...plainChain, element('h2', [])]

test('#3044 .dialog-compact-alert draws its own padding and title margins', () => {
  const padding = appliedDeclaration(alertChain, 'padding')
  expect(padding?.selector).toContain('.dialog-compact-alert')
  expect(box(padding!.value)).toEqual({ block: '18px', inline: '20px' })

  const margin = appliedDeclaration(alertTitleChain, 'margin')
  expect(margin?.selector).toContain('.dialog-compact-alert')
  // Left/right stay at zero: the h2 text starts at the same 20px inset as the body.
  expect(margin?.value.split(/\s+/).slice(0, 2)).toEqual(['0', '0'])
  expect(box(padding!.value).inline).toBe('20px')
})

test('#3044 plain bare modals keep the full-bleed title bar', () => {
  // Negative control: the generic shell still pads the card and pulls a plain
  // .remote-modal title to the card edge.
  expect(appliedDeclaration(plainChain, 'padding')?.value).toBe('16px')
  expect(appliedDeclaration(plainTitleChain, 'margin')?.value).toBe('-16px -16px 12px')
})

test('#3044 no matching rule pulls the compact alert title with a negative inline margin', () => {
  const offenders: string[] = []
  sheet.walkRules(rule => {
    if (rule.parent?.type !== 'root') return
    const steps = parseSelector(rule.selector)
    if (!steps || !matchesChain(steps, alertTitleChain)) return
    for (const node of rule.nodes) {
      if (node.type !== 'decl' || node.prop !== 'margin') continue
      const values = node.value.split(/\s+/)
      const [top, right = top, bottom = top, left = right] = values
      expect([top, right, bottom, left]).toHaveLength(4)
      if (left.startsWith('-') || right.startsWith('-')) offenders.push(`${rule.selector} { margin: ${node.value} }`)
    }
  })
  expect(offenders).toEqual([])
})
