// @vitest-environment jsdom
// Issue #5866: canvas multi-element AI annotation queue (batch send, atomic
// edit/undo, per-item locate) and editable Plan Mode with one-click approve.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { Editor } from '../engine'
import { blank, node, paint, uid, type DesignDocument } from '../model'
import type { DesktopBridge } from '../desktop'
import { interfacePreference } from '../interface-preference'
import { worldToScreen } from '../canvas-camera'
import { CommandSearch } from '../CommandSearch'
import DesignAgentPanel from './DesignAgentPanel'
import { DesignMcpBridge, DesignToolGate, type TaskPlanState } from './mcp-tool-bridge'
import { TaskPlanCard } from './DesignChangesPanel'
import {
  addAnnotation,
  annotationQueuePrompt,
  annotationQueueSnapshot,
  locateAnnotation,
  openAnnotationQueue,
  removeAnnotation,
  resetAnnotationQueueForTests,
  sendAnnotationQueue,
  updateAnnotation,
} from './annotation-queue'
import { AGENT_TARGET_EVENT, type AgentTargetDetail } from './target-event'
import { getAgentDock, resetAgentDockForTests } from './design-agent-dock'

let root: Root | undefined
const editors: Editor[] = []
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  window.localStorage.clear()
  Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  resetAnnotationQueueForTests()
  resetAgentDockForTests()
  interfacePreference.reset()
  editors.splice(0).forEach(editor => editor.dispose())
})

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

function scriptedDesktop(
  steps: Array<Array<{ id: string; name: string; arguments: Record<string, unknown> }>>,
  captured: Array<Record<string, unknown>> = [],
) {
  const listeners = new Set<(payload: { streamId: string; event: Record<string, unknown> }) => void>()
  let stepIdx = 0
  return {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          mode: 'configured' as const,
          label: 'Mock',
          providers: [
            { id: 'mock', name: 'Mock', kind: 'api', model: 'mock-1', base_url: 'http://127.0.0.1:9/v1', active: true, has_secret: true, models: ['mock-1'] },
          ],
        }
      },
      async getConfig() {
        return { status: 'ok' as const, config: { defaultPermissionMode: 'auto', autoCompactTokens: 32_000 } }
      },
      async turn() { throw new Error('streaming path expected') },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
      async abortStream() { return { status: 'ok' as const } },
      onStreamEvent(callback: (payload: { streamId: string; event: Record<string, unknown> }) => void) {
        listeners.add(callback)
        return () => listeners.delete(callback)
      },
      async stream(body: Record<string, unknown> & { streamId: string }) {
        captured.push(structuredClone(body))
        const calls = steps[stepIdx] || []
        stepIdx += 1
        const emit = (event: Record<string, unknown>) => {
          for (const callback of listeners) callback({ streamId: body.streamId, event })
        }
        emit({ type: 'meta', provider: 'Mock', model: 'mock-1', wire: 'openai_chat', key_index: 0 })
        for (const call of calls) emit({ type: 'tool_call', id: call.id, name: call.name, arguments: call.arguments })
        if (!calls.length) emit({ type: 'delta', text: '完成。' })
        emit({
          type: 'done',
          finish_reason: calls.length ? 'tool_calls' : 'stop',
          text: calls.length ? '' : '完成。',
          tool_calls: calls,
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        })
        return { status: 'ok' as const }
      },
    },
  } as unknown as DesktopBridge
}

function mount(element: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return act(async () => { root?.render(element) })
}

function setFieldValue(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

function queueDoc() {
  const doc = blank('Annotation QA')
  doc.pages[0].name = 'Landing'
  doc.pages.push({ id: uid(), name: 'Pricing', children: [], background: '#ffffff' })
  const hero = node('frame', 100, 100, 200, 120)
  hero.name = 'Hero Card'
  hero.fills = [paint('#ffffff')]
  const title = node('text', 20, 20, 120, 32)
  title.name = 'Headline'
  title.text = 'Hello'
  const price = node('rectangle', 20, 20, 120, 80)
  price.name = 'Plan Card'
  price.fills = [paint('#2563eb')]
  hero.children = [title.id]
  doc.nodes[hero.id] = hero
  doc.nodes[title.id] = title
  doc.nodes[price.id] = price
  doc.pages[0].children = [hero.id]
  doc.pages[1].children = [price.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, heroId: hero.id, titleId: title.id, priceId: price.id, pricingPageId: doc.pages[1].id }
}

function planDoc() {
  const doc = blank('Plan QA')
  doc.pages[0].name = 'Overview'
  const frame = node('frame', 0, 0, 200, 120)
  frame.name = 'Hero Panel'
  frame.fills = [paint('#2563eb')]
  frame.radii = [0, 0, 0, 0]
  const title = node('text', 20, 20, 160, 32)
  title.name = 'Hero Title'
  title.text = 'Original'
  frame.children = [title.id]
  doc.nodes[frame.id] = frame
  doc.nodes[title.id] = title
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, frameId: frame.id, titleId: title.id }
}

function localHost(turn: (body: Record<string, unknown>) => unknown, onCancel: (sessionId: string) => void = () => {}) {
  return {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      async status() { return { status: 'ok' as const, providers: [] } },
      async turn(body: unknown) { return { status: 'ok' as const, turn: turn(body as Record<string, unknown>) } },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel(body: { sessionId: string }) { onCancel(body.sessionId); return { status: 'ok' as const } },
    },
  } as unknown as DesktopBridge
}

async function typeInto(selector: string, value: string) {
  const field = document.querySelector(selector) as HTMLTextAreaElement | HTMLInputElement
  expect(field, selector).toBeTruthy()
  await act(async () => { setFieldValue(field, value) })
}

async function click(selector: string) {
  const button = document.querySelector<HTMLButtonElement>(selector)
  expect(button, selector).toBeTruthy()
  await act(async () => { button!.click() })
  await flush()
}

describe('issue #5866 canvas AI annotation queue', () => {
  test('merges multiple anchored notes across layers and pages into one atomic batch prompt and clears after send', async () => {
    const { editor, heroId, titleId, priceId, pricingPageId } = queueDoc()
    openAnnotationQueue(editor)
    const first = addAnnotation(editor, titleId, 'Set headline to Spring Sale', { x: 12, y: 8 })
    const second = addAnnotation(editor, priceId, 'Change fill to #16a34a')
    expect(first && second).toBeTruthy()
    expect(annotationQueueSnapshot().items).toHaveLength(2)
    updateAnnotation(first!.id, { note: 'Set headline text to Spring Sale' })
    const third = addAnnotation(editor, heroId, 'Add 12px radius')
    removeAnnotation(third!.id)
    const items = annotationQueueSnapshot().items
    expect(items.map(item => item.nodeId)).toEqual([titleId, priceId])

    const zhPrompt = annotationQueuePrompt(editor, items, 'zh-CN')
    expect(zhPrompt).toContain('design_batch_apply')
    expect(zhPrompt).toContain('单步撤销')
    expect(zhPrompt).toContain('Set headline text to Spring Sale')
    expect(zhPrompt).toContain('Change fill to #16a34a')
    expect(zhPrompt).toContain(`layer:${titleId}`)
    expect(zhPrompt).toContain(`layer:${priceId}`)
    expect(zhPrompt).toContain('Landing')
    expect(zhPrompt).toContain('Pricing')
    expect(zhPrompt).not.toContain('12px radius')

    expect(locateAnnotation(editor, items[1])).toBe(true)
    expect(editor.state.page).toBe(pricingPageId)
    expect(editor.state.selection).toEqual([priceId])

    const received: AgentTargetDetail[] = []
    const listener = (event: Event) => received.push((event as CustomEvent<AgentTargetDetail>).detail)
    window.addEventListener(AGENT_TARGET_EVENT, listener)
    try {
      const result = sendAnnotationQueue(editor, 'en')
      expect(result.sent).toBe(true)
      expect(received).toHaveLength(1)
      expect(received[0].send).toBe(true)
      expect(received[0].selection).toEqual([titleId, priceId])
      expect(received[0].prompt).toContain('single atomic design_batch_apply')
      expect(received[0].prompt).toContain('Set headline text to Spring Sale')
      expect(received[0].prompt).toContain('Change fill to #16a34a')
      expect(getAgentDock().open).toBe(true)
      expect(annotationQueueSnapshot().open).toBe(false)
      expect(annotationQueueSnapshot().items).toEqual([])
    } finally {
      window.removeEventListener(AGENT_TARGET_EVENT, listener)
    }

    openAnnotationQueue(editor)
    addAnnotation(editor, titleId, '   ')
    expect(sendAnnotationQueue(editor, 'zh-CN').sent).toBe(false)
    expect(annotationQueueSnapshot().items).toHaveLength(1)
    expect(editor.state.doc.nodes[titleId].kind === 'text' ? editor.state.doc.nodes[titleId].text : '').toBe('Hello')
  })

  test('canvas annotation mode anchors notes by clicking layers and sends the edited queue from the panel', async () => {
    const { editor, heroId, titleId } = queueDoc()
    const canvas = document.createElement('div')
    canvas.dataset.testid = 'canvas'
    canvas.getBoundingClientRect = () => ({
      left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}),
    }) as DOMRect
    document.body.append(canvas)

    await mount(<CommandSearch editor={editor} />)
    await act(async () => { openAnnotationQueue(editor) })
    expect(document.querySelector('[data-testid="ai-annotation-queue"]')).not.toBeNull()

    const view = editor.effectiveView()
    const hitScreen = worldToScreen(view, { x: 250, y: 190 })
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointerdown', {
        bubbles: true, cancelable: true, button: 0, clientX: hitScreen.x, clientY: hitScreen.y,
      }))
    })
    expect(editor.state.selection).toEqual([heroId])
    expect(document.querySelectorAll('[data-testid="ai-annotation-pin"]')).toHaveLength(1)
    const firstNote = document.querySelector<HTMLTextAreaElement>('[data-testid="ai-annotation-note"]')
    expect(firstNote).not.toBeNull()
    await act(async () => { setFieldValue(firstNote!, 'Round the card to 16px') })

    await act(async () => { editor.select([titleId]) })
    await click('[data-testid="ai-annotation-add-selection"]')
    const notes = [...document.querySelectorAll<HTMLTextAreaElement>('[data-testid="ai-annotation-note"]')]
    expect(notes).toHaveLength(2)
    await act(async () => { setFieldValue(notes[1], 'Make the headline bold') })
    expect(annotationQueueSnapshot().items.map(item => item.note)).toEqual(['Round the card to 16px', 'Make the headline bold'])

    // Deleting a single annotation keeps the rest of the queue intact.
    await act(async () => {
      document.querySelectorAll<HTMLButtonElement>('[data-testid="ai-annotation-remove"]')[0].click()
    })
    expect(annotationQueueSnapshot().items).toHaveLength(1)
    expect(annotationQueueSnapshot().items[0].note).toBe('Make the headline bold')

    const received: AgentTargetDetail[] = []
    const listener = (event: Event) => received.push((event as CustomEvent<AgentTargetDetail>).detail)
    window.addEventListener(AGENT_TARGET_EVENT, listener)
    try {
      await click('[data-testid="ai-annotation-send"]')
      expect(received).toHaveLength(1)
      expect(received[0].selection).toEqual([titleId])
      expect(received[0].prompt).toContain('Make the headline bold')
      expect(received[0].prompt).not.toContain('Round the card to 16px')
      expect(document.querySelector('[data-testid="ai-annotation-queue"]')).toBeNull()
    } finally {
      window.removeEventListener(AGENT_TARGET_EVENT, listener)
    }
  })

  test('the assistant panel exposes the annotation queue entry when mounted on its own', async () => {
    const { editor } = queueDoc()
    await mount(<DesignAgentPanel editor={editor} onClose={() => {}} />)
    await click('[data-testid="annotation-queue-toggle"]')
    expect(document.querySelector('[data-testid="ai-annotation-queue"]')).not.toBeNull()
  })
})

describe('issue #5866 editable Plan Mode', () => {
  test('TaskPlanCard edits title, steps and constraints, adds/deletes rows and passes the edited plan to approval', async () => {
    const plan: TaskPlanState = {
      title: 'Hero polish',
      steps: [{ id: 'step-1', title: 'Recolor hero', status: 'pending' }],
      constraints: ['Keep layout'],
      updatedAt: 101,
    }
    const approved: TaskPlanState[] = []
    await mount(<TaskPlanCard plan={plan} onDismiss={() => {}} locale="en" onApprove={next => { approved.push(next) }} />)
    expect(document.querySelector('[data-testid="task-plan-approve"]')?.textContent).toContain('Approve & execute')

    await typeInto('[data-testid="task-plan-title"]', 'Hero polish v2')
    await typeInto('[data-testid="task-plan-step-input"]', 'Recolor hero primary')
    await click('[data-testid="task-plan-add-step"]')
    let stepInputs = [...document.querySelectorAll<HTMLInputElement>('[data-testid="task-plan-step-input"]')]
    expect(stepInputs).toHaveLength(2)
    await act(async () => { setFieldValue(stepInputs[1], 'Increase radius') })
    await act(async () => {
      document.querySelectorAll<HTMLButtonElement>('[data-testid="task-plan-step-remove"]')[1].click()
    })
    expect(document.querySelectorAll('[data-testid="task-plan-step-input"]')).toHaveLength(1)
    await click('[data-testid="task-plan-add-step"]')
    stepInputs = [...document.querySelectorAll<HTMLInputElement>('[data-testid="task-plan-step-input"]')]
    await act(async () => { setFieldValue(stepInputs[1], 'Increase radius') })

    await typeInto('[data-testid="task-plan-constraint-input"]', 'Keep layout & spacing')
    await click('[data-testid="task-plan-add-constraint"]')
    let constraintInputs = [...document.querySelectorAll<HTMLInputElement>('[data-testid="task-plan-constraint-input"]')]
    expect(constraintInputs).toHaveLength(2)
    await act(async () => { setFieldValue(constraintInputs[1], 'Preserve copy') })
    await act(async () => {
      document.querySelectorAll<HTMLButtonElement>('[data-testid="task-plan-constraint-remove"]')[1].click()
    })
    constraintInputs = [...document.querySelectorAll<HTMLInputElement>('[data-testid="task-plan-constraint-input"]')]
    expect(constraintInputs).toHaveLength(1)
    await click('[data-testid="task-plan-add-constraint"]')
    constraintInputs = [...document.querySelectorAll<HTMLInputElement>('[data-testid="task-plan-constraint-input"]')]
    await act(async () => { setFieldValue(constraintInputs[1], 'Preserve copy') })

    await click('[data-testid="task-plan-approve"]')
    expect(approved).toHaveLength(1)
    expect(approved[0].title).toBe('Hero polish v2')
    expect(approved[0].steps.map(step => step.title)).toEqual(['Recolor hero primary', 'Increase radius'])
    expect(approved[0].constraints).toEqual(['Keep layout & spacing', 'Preserve copy'])
  })

  test('local Plan Mode stays read-only until approve, then executes all staged operations in one undoable transaction', async () => {
    const { editor, frameId } = planDoc()
    const operations = [
      { method: 'style.set', params: { ids: [frameId], fills: [paint('#D6452B')] } },
      { method: 'node.patch', params: { ids: [frameId], patch: { radii: { topLeft: 20, topRight: 20, bottomRight: 20, bottomLeft: 20 } } } },
    ]
    const desktop = localHost(body => {
      const context = body.context as { target_page_id?: string }
      return {
        sessionId: body.session_id,
        skills: ['detail-adjust'],
        assistant: 'local-rules',
        summary: '正在修改「Hero Panel」：填充改为 #D6452B，圆角改为 20',
        mutationId: 'plan-batch-mutation',
        targetPageId: context.target_page_id,
        operations,
        items: [
          { type: 'UserMessage', id: 'u1', text: String(body.message || '') },
          { type: 'AgentMessage', id: 'a1', text: '正在修改「Hero Panel」：填充改为 #D6452B，圆角改为 20', phase: 'Final' },
        ],
      }
    })
    await mount(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />)
    const modeButton = () => [...document.querySelectorAll<HTMLButtonElement>('.nomi-composer-left button')]
      .find(button => ['自动', '确认', '规划'].includes((button.textContent || '').trim()))
    expect(modeButton()?.textContent).toBe('自动')
    await act(async () => { modeButton()!.click() })
    await act(async () => { modeButton()!.click() })
    expect(modeButton()?.textContent).toBe('规划')

    await typeInto('textarea[aria-label="设计对话"]', '把 Hero Panel 填充改成 #D6452B，圆角改成 20')
    await act(async () => {
      const send = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '发送')
      send!.click()
    })
    await flush()
    const frame = () => editor.state.doc.nodes[frameId]
    expect(frame().fills[0].color).toBe('#2563eb')
    expect(frame().radii).toEqual([0, 0, 0, 0])
    expect(editor.canUndo).toBe(false)
    expect(document.querySelector('.nomi-plan-box')?.textContent).toContain('规划模式（只读，画布没有写入）')
    expect(document.querySelector('[data-testid="task-plan-approve"]')).not.toBeNull()

    expect(document.querySelectorAll('[data-testid="task-plan-step-input"]')).toHaveLength(2)
    expect(document.querySelectorAll('[data-testid="task-plan-constraint-input"]')).toHaveLength(2)
    await typeInto('[data-testid="task-plan-title"]', 'Hero 调整计划')
    await typeInto('[data-testid="task-plan-step-input"]', '把 Hero Panel 填充改成 #D6452B')
    await click('[data-testid="task-plan-add-step"]')
    const stepInputs = [...document.querySelectorAll<HTMLInputElement>('[data-testid="task-plan-step-input"]')]
    expect(stepInputs).toHaveLength(3)
    await act(async () => { setFieldValue(stepInputs[2], '保持布局不变') })
    await act(async () => {
      document.querySelectorAll<HTMLButtonElement>('[data-testid="task-plan-step-remove"]')[2].click()
    })
    expect(document.querySelectorAll('[data-testid="task-plan-step-input"]')).toHaveLength(2)
    await typeInto('[data-testid="task-plan-constraint-input"]', '仅修改 Hero Panel')
    await click('[data-testid="task-plan-add-constraint"]')
    const constraintInputs = [...document.querySelectorAll<HTMLInputElement>('[data-testid="task-plan-constraint-input"]')]
    expect(constraintInputs).toHaveLength(3)
    await act(async () => { setFieldValue(constraintInputs[2], '保留现有文案') })
    await act(async () => {
      document.querySelectorAll<HTMLButtonElement>('[data-testid="task-plan-constraint-remove"]')[1].click()
    })

    await click('[data-testid="task-plan-approve"]')
    await flush()
    expect(frame().fills[0].color).toBe('#D6452B')
    expect(frame().radii).toEqual([20, 20, 20, 20])
    expect(modeButton()?.textContent).toBe('自动')
    expect(editor.canUndo).toBe(true)
    expect(document.body.textContent).toContain('已批准以下设计计划，请立即执行：Hero 调整计划')

    await act(async () => { editor.undo() })
    expect(frame().fills[0].color).toBe('#2563eb')
    expect(frame().radii).toEqual([0, 0, 0, 0])
    expect(editor.canUndo).toBe(false)
  })

  test('design_task_plan accepts structured constraints for editable plan cards', async () => {
    const { editor } = planDoc()
    const bridge = new DesignMcpBridge(editor)
    const gate = new DesignToolGate()
    const result = await bridge.executeTool('design_task_plan', {
      title: 'Polish',
      steps: [{ id: 's1', title: 'Recolor', status: 'pending' }],
      constraints: [' Keep layout ', '', 'Preserve copy', 12],
    }, gate)
    expect(result.ok).toBe(true)
    const plan = (result.data as { taskPlan: TaskPlanState }).taskPlan
    expect(plan.constraints).toEqual(['Keep layout', 'Preserve copy'])
  })
  test('streaming Plan Mode approval sends the edited plan and switches to write execution in one batch', async () => {
    const { editor, frameId } = planDoc()
    const batchCall = {
      id: 'batch-1',
      name: 'design_batch_apply',
      arguments: {
        params: {
          label: 'Apply approved plan',
          operations: [
            { method: 'style.set', params: { ids: [frameId], fills: [paint('#16a34a')] } },
            { method: 'node.patch', params: { ids: [frameId], patch: { radii: { topLeft: 12, topRight: 12, bottomRight: 12, bottomLeft: 12 } } } },
          ],
        },
      },
    }
    const captured: Array<Record<string, unknown>> = []
    const desktop = scriptedDesktop([
      [{ id: 'plan-1', name: 'design_task_plan', arguments: { title: 'Recolor plan', steps: [{ id: 's1', title: 'Recolor hero', status: 'pending' }], constraints: ['Keep layout'] } }],
      [],
      [batchCall],
      [],
    ], captured)
    await mount(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />)
    const modeButton = () => [...document.querySelectorAll<HTMLButtonElement>('.nomi-composer-left button')]
      .find(button => ['自动', '确认', '规划'].includes((button.textContent || '').trim()))
    await act(async () => { modeButton()!.click() })
    await act(async () => { modeButton()!.click() })
    expect(modeButton()?.textContent).toBe('规划')

    await typeInto('textarea[aria-label="设计对话"]', '先给出修改计划')
    await act(async () => {
      const send = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '发送')
      send!.click()
    })
    await flush()
    await flush()
    expect(document.querySelector('[data-testid="task-plan-approve"]')).not.toBeNull()
    expect(document.querySelector<HTMLInputElement>('[data-testid="task-plan-step-input"]')?.value).toBe('Recolor hero')
    expect(document.querySelector<HTMLInputElement>('[data-testid="task-plan-constraint-input"]')?.value).toBe('Keep layout')
    expect(editor.state.doc.nodes[frameId].fills[0].color).toBe('#2563eb')

    await typeInto('[data-testid="task-plan-step-input"]', 'Recolor hero to green')
    await typeInto('[data-testid="task-plan-constraint-input"]', 'Keep layout and spacing')
    await click('[data-testid="task-plan-approve"]')
    await flush()
    await flush()

    expect(captured.length).toBeGreaterThanOrEqual(3)
    const approvalMessages = JSON.stringify(captured[2]?.messages ?? [])
    expect(approvalMessages).toContain('Recolor hero to green')
    expect(approvalMessages).toContain('Keep layout and spacing')
    expect(approvalMessages).toContain('design_batch_apply')
    expect(editor.state.doc.nodes[frameId].fills[0].color).toBe('#16a34a')
    expect(editor.state.doc.nodes[frameId].radii).toEqual([12, 12, 12, 12])
    expect(modeButton()?.textContent).toBe('自动')
    expect(editor.canUndo).toBe(true)
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[frameId].fills[0].color).toBe('#2563eb')
    expect(editor.state.doc.nodes[frameId].radii).toEqual([0, 0, 0, 0])
    expect(editor.canUndo).toBe(false)
  })

})
