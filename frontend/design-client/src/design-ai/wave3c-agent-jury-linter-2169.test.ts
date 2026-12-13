import { describe, expect, it, vi } from 'vitest'
import { blank, node, paint } from '../model'
import {
  DEFAULT_MAX_SCANNED_NODES,
  MAX_SCANNED_NODES_CEILING,
  lintDesignDocument,
} from './design-linter'
import { runDesignJuryCritique, type AgentLoopResult } from './agent-loop'
import type { DesignMcpBridge, DesignToolGate } from './mcp-tool-bridge'

function makeLargeDocument(count: number) {
  const doc = blank('Large Audit Doc')
  const page = doc.pages[0]
  page.background = '#ffffff'
  for (let i = 0; i < count; i++) {
    const r = node('rectangle', (i % 50) * 24, Math.floor(i / 50) * 24, 20, 20)
    r.name = `Rect ${i}`
    r.fills = [paint('#334155')]
    doc.nodes[r.id] = r
    page.children.push(r.id)
  }
  return doc
}

function makeTurnResult(text: string): AgentLoopResult {
  return {
    ok: true,
    text,
    reasoning: '',
    tools: [],
    messages: [{ role: 'assistant', content: text }],
    usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
    changes: [],
  }
}

const dummyBridge = {} as DesignMcpBridge
const dummyGate = {} as DesignToolGate

describe('issue #2169: design-linter bounded scan budget', () => {
  it('enforces default maxScannedNodes=2000 and marks report truncated fail-closed', () => {
    const doc = makeLargeDocument(2_400)
    const report = lintDesignDocument(doc, { pageId: doc.pages[0].id })
    expect(report.scannedNodes).toBe(DEFAULT_MAX_SCANNED_NODES)
    expect(report.maxScannedNodes).toBe(DEFAULT_MAX_SCANNED_NODES)
    expect(report.truncated).toBe(true)
    expect(report.truncatedReason).toBe('nodes')
  })

  it('allows narrowing downward and clamps oversized caller budgets to host ceiling', () => {
    const doc = makeLargeDocument(300)
    const narrowed = lintDesignDocument(doc, { pageId: doc.pages[0].id, maxScannedNodes: 50 })
    expect(narrowed.scannedNodes).toBe(50)
    expect(narrowed.maxScannedNodes).toBe(50)
    expect(narrowed.truncated).toBe(true)
    expect(narrowed.truncatedReason).toBe('nodes')

    const clamped = lintDesignDocument(doc, { pageId: doc.pages[0].id, maxScannedNodes: 999_999 })
    expect(clamped.maxScannedNodes).toBe(MAX_SCANNED_NODES_CEILING)
    expect(clamped.scannedNodes).toBe(300)
    expect(clamped.truncated).toBe(false)
  })
})

describe('issue #2169: /jury wired to critique-ratchet.ts in agent-loop.ts', () => {
  it('iterates across rounds using parsePanelistTags + computeWeightedComposite until ship threshold is met', async () => {
    const doc = blank('Jury Target')
    const roundsSeen: Array<{ round: number; status: string; composite: number | null }> = []
    let callCount = 0

    const runTurn = vi.fn(async () => {
      callCount += 1
      if (callCount === 1) {
        return makeTurnResult(`
          <PANELIST role="critic">{"score": 6.5, "summary": "Hierarchy flat", "issues": ["Weak headline scale"]}</PANELIST>
          <PANELIST role="brand">{"score": 7.0, "summary": "Colors okay", "issues": []}</PANELIST>
          <PANELIST role="accessibility">{"score": 7.0, "summary": "Contrast borderline", "issues": ["Button contrast 3.9:1"]}</PANELIST>
          <PANELIST role="copy">{"score": 7.5, "summary": "Clear CTA", "issues": []}</PANELIST>
        `)
      }
      return makeTurnResult(`
        <PANELIST role="critic">{"score": 8.5, "summary": "Strong hierarchy", "issues": []}</PANELIST>
        <PANELIST role="brand">{"score": 8.5, "summary": "Cohesive palette", "issues": []}</PANELIST>
        <PANELIST role="accessibility">{"score": 9.0, "summary": "AA+ passed", "issues": []}</PANELIST>
        <PANELIST role="copy">{"score": 8.0, "summary": "Concise copy", "issues": []}</PANELIST>
      `)
    })

    const result = await runDesignJuryCritique({
      getDocument: () => doc,
      sessionId: 'jury-1',
      targetPageId: doc.pages[0].id,
      priorMessages: [],
      bridge: dummyBridge,
      gate: dummyGate,
      permissionMode: 'plan',
      signal: new AbortController().signal,
      callbacks: {
        onJuryRound: u => roundsSeen.push({ round: u.round, status: u.decision.status, composite: u.decision.composite }),
      },
      runTurn: runTurn as any,
    })

    expect(runTurn).toHaveBeenCalledTimes(2)
    expect(roundsSeen).toEqual([
      { round: 1, status: 'iterate', composite: 6.9 },
      { round: 2, status: 'ship', composite: 8.5 },
    ])
    expect(result.ok).toBe(true)
    expect(result.decision.status).toBe('ship')
    expect(result.decision.composite).toBe(8.5)
    expect(result.usage.totalTokens).toBe(300)
  })

  it('fails closed with degraded status when required panelist tags are missing', async () => {
    const doc = blank('Jury Degraded')
    const runTurn = vi.fn(async () =>
      makeTurnResult('<PANELIST role="critic">{"score": 9.0, "summary": "Looks great"}</PANELIST>'),
    )
    const result = await runDesignJuryCritique({
      getDocument: () => doc,
      sessionId: 'jury-degraded',
      targetPageId: doc.pages[0].id,
      priorMessages: [],
      bridge: dummyBridge,
      gate: dummyGate,
      permissionMode: 'plan',
      signal: new AbortController().signal,
      callbacks: {},
      runTurn: runTurn as any,
    })

    expect(result.ok).toBe(false)
    expect(result.decision.status).toBe('degraded')
    expect(result.decision.missingRoles).toEqual(['brand', 'accessibility', 'copy'])
    expect(runTurn).toHaveBeenCalledTimes(1)
  })

  it('ships best round when maxRounds is exhausted without reaching threshold', async () => {
    const doc = blank('Jury Max Rounds')
    let n = 0
    const runTurn = vi.fn(async () => {
      n += 1
      const s = n === 1 ? 7.5 : 6.5
      return makeTurnResult(`
        <PANELIST role="critic">{"score": ${s}, "summary": "r${n}", "issues": []}</PANELIST>
        <PANELIST role="brand">{"score": ${s}, "summary": "r${n}", "issues": []}</PANELIST>
        <PANELIST role="accessibility">{"score": ${s}, "summary": "r${n}", "issues": []}</PANELIST>
        <PANELIST role="copy">{"score": ${s}, "summary": "r${n}", "issues": []}</PANELIST>
      `)
    })
    const result = await runDesignJuryCritique({
      getDocument: () => doc,
      maxRounds: 2,
      threshold: 8.0,
      sessionId: 'jury-best',
      targetPageId: doc.pages[0].id,
      priorMessages: [],
      bridge: dummyBridge,
      gate: dummyGate,
      permissionMode: 'plan',
      signal: new AbortController().signal,
      callbacks: {},
      runTurn: runTurn as any,
    })

    expect(result.ok).toBe(true)
    expect(result.decision.status).toBe('ship_best')
    expect(result.decision.bestRound?.round).toBe(1)
    expect(result.decision.bestRound?.composite).toBe(7.5)
  })
})
