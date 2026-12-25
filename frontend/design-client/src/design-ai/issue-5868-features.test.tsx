// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, node, paint, type DesignDocument } from '../model'
import { emptySystem } from '../design-system'
import type { DesktopBridge } from '../desktop'
import DesignAgentPanel from './DesignAgentPanel'
import { DesignChangesPanel } from './DesignChangesPanel'
import { TemplatesSection } from './SettingsSections'
import { AiCheckpointHistoryList } from './AiCheckpointViews'
import {
  AI_CHECKPOINTS_KEY,
  clearAiCheckpoints,
  listAiCheckpoints,
  recordAiTurnCheckpoint,
  restoreAiCheckpoint,
  setAiCheckpointFavorite,
} from './ai-checkpoints'
import { captureCanvasSnapshot, diffCanvasSnapshots } from './design-changes'
import {
  WORKFLOW_TEMPLATES_KEY,
  applyWorkflowTemplate,
  captureWorkflowTemplate,
  deleteWorkflowTemplate,
  listWorkflowTemplates,
} from './workflow-templates'
import { takePendingAgentTemplate } from './design-agent-dock'
import {
  createLocalSpeechController,
  resolveLocalSpeechPolicy,
  type SpeechRecognitionLike,
} from './local-speech'
import { SpeechInputButton } from './SpeechInputButton'

let root: Root | undefined
const editors: Editor[] = []

function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return act(async () => { root?.render(element) })
}

async function unmount() {
  if (root) await act(async () => { root?.unmount() })
  root = undefined
  document.body.innerHTML = ''
  editors.splice(0).forEach(editor => editor.dispose())
  clearAiCheckpoints()
  for (const template of listWorkflowTemplates()) deleteWorkflowTemplate(template.id)
  window.localStorage.clear()
  takePendingAgentTemplate()
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: class { observe() {} unobserve() {} disconnect() {} },
    })
  }
  window.localStorage.clear()
})

afterEach(async () => {
  await unmount()
})

function makeEditor(doc: DesignDocument = blank('AI Checkpoint')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function titledEditor() {
  const doc = blank('QA')
  doc.pages[0].name = 'Target QA'
  const frame = node('frame', 0, 0, 220, 120)
  frame.name = '画板'
  frame.fills = [paint('#ffffff')]
  const title = node('text', 12, 12, 160, 32)
  title.name = '标题'
  title.text = 'QA_ORIGINAL'
  title.fills = [paint('#111827')]
  frame.children = [title.id]
  doc.nodes[frame.id] = frame
  doc.nodes[title.id] = title
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)
  return { editor, doc, titleId: title.id, frameId: frame.id }
}

function localHost(onTurn: (body: Record<string, unknown>) => unknown) {
  return {
    designAgent: {
      async status() { return { status: 'ok' as const, providers: [] } },
      async turn(body: unknown) {
        const record = body as Record<string, unknown>
        return { status: 'ok' as const, turn: onTurn(record) }
      },
      async upsert() { return { status: 'ok' as const } },
      async activate() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async cancel() { return { status: 'ok' as const } },
      async getConfig() { return { status: 'ok' as const, config: { autoFallback: true, fallbackOrder: [], cooldownSecs: 60, defaultPermissionMode: 'auto', autoCompactTokens: 32_000, privacy: { enabled: true, strictEntropy: false, restoreOnReturn: true, skipLocalhost: true, kindActions: {}, customSecretCount: 0, allowlistCount: 0 }, cooldowns: [] } } },
    },
  } as unknown as DesktopBridge
}

async function typeInto(selector: string, value: string) {
  const field = document.querySelector(selector) as HTMLTextAreaElement | HTMLInputElement
  await act(async () => {
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('#5868 AI conversation version checkpoints', () => {
  test('records a persistent per-turn checkpoint with preview, favorite and exact snapshot rollback', () => {
    const { editor, doc, titleId } = titledEditor()
    const before = captureCanvasSnapshot(editor)
    editor.change('AI change', draft => { draft.nodes[titleId].text = 'AI_NEW_TITLE' })
    const changes = diffCanvasSnapshots(before, captureCanvasSnapshot(editor), 'design_batch_apply')
    const checkpoint = recordAiTurnCheckpoint({
      documentId: doc.id,
      sessionId: 'session-1',
      turnId: 'row-1',
      prompt: '把标题改成 AI_NEW_TITLE',
      toolName: 'design_batch_apply',
      before,
      after: captureCanvasSnapshot(editor, false),
      changes,
      snapshot: JSON.parse(JSON.stringify(editor.state.doc)) as DesignDocument,
    })
    expect(checkpoint.summary).toMatchObject({ added: 0, modified: 1, deleted: 0, total: 1 })
    expect(checkpoint.preview[0]).toMatchObject({ nodeId: titleId, changeType: 'modified' })
    expect(listAiCheckpoints(doc.id)).toHaveLength(1)
    expect(JSON.parse(window.localStorage.getItem(AI_CHECKPOINTS_KEY) || '[]')).toHaveLength(1)

    expect(setAiCheckpointFavorite(checkpoint.id, true)?.favorite).toBe(true)
    expect(listAiCheckpoints(doc.id)[0].favorite).toBe(true)

    editor.change('Later edit', draft => { draft.nodes[titleId].text = 'LATER_TURN' })
    expect(restoreAiCheckpoint(editor, checkpoint).ok).toBe(true)
    expect(editor.state.doc.nodes[titleId].text).toBe('AI_NEW_TITLE')
    expect(listAiCheckpoints(doc.id)[0].restoredAt).toBeTypeOf('number')
  })

  test('DesignAgentPanel auto-records a local-rules AI turn and exposes preview, favorite and rollback', async () => {
    const { editor, doc, titleId } = titledEditor()
    const desktop = localHost(body => ({
      sessionId: body.session_id,
      skills: ['detail-adjust'],
      assistant: 'api',
      summary: '标题改为 AI_PANEL_TITLE',
      mutationId: 'agent-checkpoint',
      targetPageId: (body.context as { target_page_id: string }).target_page_id,
      operations: [{
        method: 'text.replaceRange',
        params: { nodeId: titleId, start: 0, end: 'QA_ORIGINAL'.length, text: 'AI_PANEL_TITLE', expectedText: 'QA_ORIGINAL' },
      }],
      items: [
        { type: 'UserMessage', id: 'user-1', text: body.message },
        { type: 'AgentMessage', id: 'agent-1', text: '标题已修改', phase: 'Final' },
      ],
    }))
    await mount(<DesignAgentPanel editor={editor} desktop={desktop} onClose={() => {}} />)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    await typeInto('.design-agent-composer textarea', '细节调整：把标题改成 AI_PANEL_TITLE')
    await act(async () => {
      const send = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '发送')
      send?.click()
    })
    await vi.waitFor(() => expect(document.querySelector('.nomi-checkpoint-card')).toBeTruthy())
    expect(document.querySelector('.nomi-checkpoint-thumb')).toBeTruthy()
    expect(editor.state.doc.nodes[titleId].text).toBe('AI_PANEL_TITLE')
    expect(listAiCheckpoints(doc.id)).toHaveLength(1)

    await act(async () => { document.querySelector<HTMLButtonElement>('[data-checkpoint-diff-btn]')?.click() })
    expect(document.querySelector('[data-checkpoint-diff]')?.textContent).toContain('文本')
    expect(document.querySelector('[data-checkpoint-diff]')?.textContent).toContain('AI_PANEL_TITLE')

    await act(async () => { document.querySelector<HTMLButtonElement>('[data-checkpoint-favorite-btn]')?.click() })
    expect(listAiCheckpoints(doc.id)[0].favorite).toBe(true)
    await act(async () => { editor.change('后续手动修改', draft => { draft.nodes[titleId].text = 'LATER_MANUAL_TITLE' }) })
    expect(editor.state.doc.nodes[titleId].text).toBe('LATER_MANUAL_TITLE')

    await act(async () => { document.querySelector<HTMLButtonElement>('[data-checkpoint-rollback-btn]')?.click() })
    await vi.waitFor(() => expect(editor.state.doc.nodes[titleId].text).toBe('AI_PANEL_TITLE'))
    expect(listAiCheckpoints(doc.id)[0].restoredAt).toBeTypeOf('number')
  })

  test('DesignChangesPanel history drawer and shared checkpoint list expose the per-turn record', async () => {
    const { editor, doc, titleId } = titledEditor()
    const before = captureCanvasSnapshot(editor)
    editor.change('AI change', draft => { draft.nodes[titleId].text = 'DRAWER_TITLE' })
    const changes = diffCanvasSnapshots(before, captureCanvasSnapshot(editor), 'local-rules')
    recordAiTurnCheckpoint({
      documentId: doc.id,
      sessionId: 's',
      turnId: 't',
      prompt: 'drawer turn',
      before,
      after: captureCanvasSnapshot(editor, false),
      changes,
      snapshot: JSON.parse(JSON.stringify(editor.state.doc)) as DesignDocument,
    })
    await mount(
      <DesignChangesPanel
        changes={changes}
        editor={editor}
        onSelectNode={() => {}}
        onUndo={() => {}}
        onClear={() => {}}
        onClose={() => {}}
      />,
    )
    expect(document.querySelector('[data-testid="ai-checkpoint-history"]')).toBeTruthy()
    expect(document.querySelectorAll('.nomi-checkpoint-card')).toHaveLength(1)
    expect(document.body.textContent).toContain('drawer turn')
  })
})

describe('#5868 reusable local workflow templates', () => {
  test('captures prompt blueprint, Make Kit skill, library binding and starting skeleton, then applies it locally', () => {
    const { editor, doc, frameId } = titledEditor()
    doc.schemaVersion = 4
    doc.designSystem = {
      ...emptySystem(),
      libraries: { 'brand-kit': { name: 'Brand Kit', version: 1, digest: 'digest', componentIds: [], nodeMap: {} } },
    }
    editor.select([frameId])
    const template = captureWorkflowTemplate(editor, {
      name: 'Product launch page',
      description: 'Repeatable landing workflow',
      promptBlueprint: '一键出图：产品发布落地页',
      skillName: 'landing-page-craft',
      libraryIds: ['brand-kit'],
      includeSkeleton: true,
    })
    expect(template.makeKit.skillName).toBe('landing-page-craft')
    expect(template.makeKit.libraries).toEqual([{ id: 'brand-kit', name: 'Brand Kit' }])
    expect(template.skeleton?.roots).toHaveLength(1)
    expect(Object.keys(template.skeleton?.nodes ?? {}).length).toBeGreaterThanOrEqual(2)
    expect(listWorkflowTemplates()).toHaveLength(1)
    expect(JSON.parse(window.localStorage.getItem(WORKFLOW_TEMPLATES_KEY) || '[]')).toHaveLength(1)

    const target = makeEditor(blank('Target'))
    const applied = applyWorkflowTemplate(target, template)
    expect(applied.ok).toBe(true)
    expect(applied.insertedRootIds).toHaveLength(1)
    expect(target.state.doc.nodes[applied.insertedRootIds[0]]?.name).toBe('画板')
    expect(applied.missingLibraries).toEqual(['Brand Kit'])
    expect(applied.promptBlueprint).toContain('产品发布落地页')
    expect(applied.skillName).toBe('landing-page-craft')
    const updated = listWorkflowTemplates()[0]
    expect(updated.useCount).toBe(1)
  })

  test('Settings Templates section saves, one-click applies and deletes a template locally', async () => {
    const { editor, frameId } = titledEditor()
    editor.select([frameId])
    await mount(<TemplatesSection editor={editor} skills={[{ name: 'landing-page-craft', title: 'Landing page craft', description: '', builtin: true, enabled: true }]} onNotify={() => {}} />)
    await typeInto('input[aria-label="模板名称"]', 'Reusable flow')
    await typeInto('textarea[aria-label="提示词蓝图"]', '沿用上次成功的落地页流程')
    await typeInto('input[aria-label="绑定 Make Kit 或设计技能"]', 'landing-page-craft')
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="settings-save-template"]')?.click() })
    expect(listWorkflowTemplates()).toHaveLength(1)
    expect(document.body.textContent).toContain('Reusable flow')
    const countBefore = Object.keys(editor.state.doc.nodes).length
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-apply-template]')?.click() })
    expect(Object.keys(editor.state.doc.nodes).length).toBeGreaterThan(countBefore)
    expect(takePendingAgentTemplate()).toMatchObject({ prompt: '沿用上次成功的落地页流程', skillName: 'landing-page-craft' })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-delete-template]')?.click() })
    expect(listWorkflowTemplates()).toHaveLength(0)
  })
})

describe('#5868 local speech-to-text input', () => {
  class FakeRecognition implements SpeechRecognitionLike {
    static instances: FakeRecognition[] = []
    lang = ''
    continuous = false
    interimResults = false
    maxAlternatives = 1
    onresult: SpeechRecognitionLike['onresult'] = null
    onerror: SpeechRecognitionLike['onerror'] = null
    onend: SpeechRecognitionLike['onend'] = null
    starts = 0
    stops = 0
    aborts = 0
    constructor() { FakeRecognition.instances.push(this) }
    start() { this.starts += 1 }
    stop() { this.stops += 1 }
    abort() { this.aborts += 1 }
  }

  const policyDesktop = (enabled: boolean, available = true) => ({
    speechToText: {
      async status() {
        return enabled
          ? { status: 'ok' as const, enabled: true, available, engine: 'system-dictation' }
          : { status: 'ok' as const, enabled: false, available: false, engine: 'system-dictation', reason: 'HOST_POLICY_DISABLED' }
      },
    },
  } as unknown as DesktopBridge)

  test('host policy is fail-closed by default and dictation only starts on explicit start()', async () => {
    expect((await resolveLocalSpeechPolicy(undefined)).enabled).toBe(false)
    const disabled = await resolveLocalSpeechPolicy(policyDesktop(false))
    expect(disabled).toMatchObject({ enabled: false, available: false })
    const denied = createLocalSpeechController({
      desktop: policyDesktop(false),
      locale: 'zh-CN',
      createRecognizer: () => new FakeRecognition(),
    })
    const refused = await denied.start()
    expect(refused.ok).toBe(false)
    expect(FakeRecognition.instances).toHaveLength(0)

    const allowed = await resolveLocalSpeechPolicy(policyDesktop(true))
    expect(allowed).toMatchObject({ enabled: true, available: true, engine: 'system-dictation' })
    const transcripts: string[] = []
    const controller = createLocalSpeechController({
      desktop: policyDesktop(true),
      locale: 'zh-CN',
      createRecognizer: () => new FakeRecognition(),
      onTranscript: text => transcripts.push(text),
      onInterim: () => {},
      onStateChange: () => {},
      onError: () => {},
    })
    expect(FakeRecognition.instances).toHaveLength(0)
    const started = await controller.start()
    expect(started.ok).toBe(true)
    const recognition = FakeRecognition.instances[0]
    expect(recognition.starts).toBe(1)
    recognition.onresult?.({ results: [{ 0: { transcript: '把标题改成红色' }, isFinal: true }] })
    expect(transcripts).toEqual(['把标题改成红色'])
    controller.stop()
    expect(recognition.stops).toBe(1)
    controller.dispose()
    expect(recognition.aborts).toBe(1)
  })

  test('composer voice button stays disabled under host policy and inserts transcript only after a click', async () => {
    FakeRecognition.instances = []
    Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: FakeRecognition })
    try {
      const onTranscript = vi.fn()
      await mount(<SpeechInputButton desktop={policyDesktop(false)} locale="zh-CN" onTranscript={onTranscript} />)
      await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-testid="agent-voice-input"]')?.disabled).toBe(true))
      expect(FakeRecognition.instances).toHaveLength(0)

      await act(async () => { await unmount() })
      await mount(<SpeechInputButton desktop={policyDesktop(true)} locale="zh-CN" onTranscript={onTranscript} />)
      await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-testid="agent-voice-input"]')?.disabled).toBe(false))
      expect(FakeRecognition.instances).toHaveLength(0)
      await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="agent-voice-input"]')?.click() })
      await vi.waitFor(() => expect(FakeRecognition.instances).toHaveLength(1))
      expect(FakeRecognition.instances[0].starts).toBe(1)
      await act(async () => {
        FakeRecognition.instances[0].onresult?.({ results: [{ 0: { transcript: '生成一个落地页' }, isFinal: true }] })
      })
      expect(onTranscript).toHaveBeenCalledWith('生成一个落地页')
      expect(document.querySelector<HTMLButtonElement>('[data-testid="agent-voice-input"]')?.getAttribute('aria-pressed')).toBe('true')
    } finally {
      Reflect.deleteProperty(window, 'SpeechRecognition')
    }
  })
})

describe('#5868 checkpoint history presentation', () => {
  test('shared checkpoint history list renders favorite filter and rollback callback', async () => {
    const { editor, doc, titleId } = titledEditor()
    const before = captureCanvasSnapshot(editor)
    editor.change('AI change', draft => { draft.nodes[titleId].text = 'HISTORY_TITLE' })
    const changes = diffCanvasSnapshots(before, captureCanvasSnapshot(editor), 'local-rules')
    const checkpoint = recordAiTurnCheckpoint({
      documentId: doc.id,
      sessionId: 's',
      turnId: 't',
      prompt: 'history prompt',
      before,
      after: captureCanvasSnapshot(editor, false),
      changes,
      snapshot: JSON.parse(JSON.stringify(editor.state.doc)) as DesignDocument,
    })
    const onRestore = vi.fn(async () => ({ ok: true }))
    await mount(<AiCheckpointHistoryList documentId={doc.id} onRestore={onRestore} />)
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-checkpoint-favorite-btn]')?.click() })
    expect(listAiCheckpoints(doc.id)[0].favorite).toBe(true)
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-checkpoint-filter-favorites]')?.click() })
    expect(document.querySelectorAll('.nomi-checkpoint-card')).toHaveLength(1)
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-checkpoint-rollback-btn]')?.click() })
    expect(onRestore).toHaveBeenCalledWith(expect.objectContaining({ id: checkpoint.id }))
  })
})
