import { afterEach, describe, expect, test } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { emptySystem } from '../design-system'
import { Editor } from '../engine'
import { blank, node, paint, validateDocument } from '../model'
import { isWellFormedText } from '../shared/text'
import { assistantLabel, assistantStatus, snapshotContext } from './agent-client'
import { AGENT_TASK_GROUPS, agentTaskInput, pageSummaryCard, summarizePage } from './agent-tasks'
import { createFirstDraft } from './first-draft'
import {
  appendSpeechTranscript,
  createLocalSpeechController,
  localSpeechPolicyMessage,
  resolveLocalSpeechPolicy,
  type SpeechRecognitionLike,
} from './local-speech'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

class MockSpeechRecognizer implements SpeechRecognitionLike {
  static instances: MockSpeechRecognizer[] = []
  lang = ''
  continuous = false
  interimResults = false
  maxAlternatives = 1
  processLocally?: boolean
  onresult: SpeechRecognitionLike['onresult'] = null
  onerror: SpeechRecognitionLike['onerror'] = null
  onend: SpeechRecognitionLike['onend'] = null
  starts = 0
  stops = 0
  aborts = 0
  startThrows?: Error

  constructor() {
    MockSpeechRecognizer.instances.push(this)
  }

  start() {
    this.starts += 1
    if (this.startThrows) throw this.startThrows
  }

  stop() {
    this.stops += 1
  }

  abort() {
    this.aborts += 1
  }
}

describe('Issue #7983: local-speech async races, revision deltas, error sanitization, and surrogate safety', () => {
  test('dispose during pending policy never starts recognizer and leaves disposed && !listening', async () => {
    MockSpeechRecognizer.instances = []
    let resolvePolicy!: (value: { status: 'ok'; enabled: boolean; available: boolean; engine: string }) => void
    const desktop = {
      speechToText: {
        status: () => new Promise(resolve => { resolvePolicy = resolve }),
      },
    } as unknown as DesktopBridge

    const controller = createLocalSpeechController({
      desktop,
      locale: 'en',
      createRecognizer: () => new MockSpeechRecognizer(),
    })

    const pending = controller.start()
    controller.dispose()
    resolvePolicy({ status: 'ok', enabled: true, available: true, engine: 'system-dictation' })
    const outcome = await pending

    expect(outcome.ok).toBe(false)
    expect(controller.isDisposed()).toBe(true)
    expect(controller.isListening()).toBe(false)
    expect(MockSpeechRecognizer.instances).toHaveLength(0)
  })

  test('stop during pending policy cancels in-flight start without creating a recognizer', async () => {
    MockSpeechRecognizer.instances = []
    let resolvePolicy!: (value: { status: 'ok'; enabled: boolean; available: boolean; engine: string }) => void
    const desktop = {
      speechToText: {
        status: () => new Promise(resolve => { resolvePolicy = resolve }),
      },
    } as unknown as DesktopBridge

    const controller = createLocalSpeechController({
      desktop,
      locale: 'en',
      createRecognizer: () => new MockSpeechRecognizer(),
    })

    const pending = controller.start()
    controller.stop()
    resolvePolicy({ status: 'ok', enabled: true, available: true, engine: 'system-dictation' })
    const outcome = await pending

    expect(outcome.ok).toBe(false)
    expect(controller.isListening()).toBe(false)
    expect(MockSpeechRecognizer.instances).toHaveLength(0)
  })

  test('concurrent start() calls create at most one recognizer and dispose cleanly releases it', async () => {
    MockSpeechRecognizer.instances = []
    let resolvePolicy!: (value: { status: 'ok'; enabled: boolean; available: boolean; engine: string }) => void
    let statusCalls = 0
    const desktop = {
      speechToText: {
        status: () => {
          statusCalls += 1
          return new Promise(resolve => { resolvePolicy = resolve })
        },
      },
    } as unknown as DesktopBridge

    const controller = createLocalSpeechController({
      desktop,
      locale: 'en',
      createRecognizer: () => new MockSpeechRecognizer(),
    })

    const first = controller.start()
    const second = controller.start()
    expect(statusCalls).toBe(1)

    resolvePolicy({ status: 'ok', enabled: true, available: true, engine: 'system-dictation' })
    const [r1, r2] = await Promise.all([first, second])

    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(false)
    expect(MockSpeechRecognizer.instances).toHaveLength(1)
    expect(MockSpeechRecognizer.instances[0].starts).toBe(1)

    controller.dispose()
    expect(MockSpeechRecognizer.instances[0].aborts + MockSpeechRecognizer.instances[0].stops).toBeGreaterThanOrEqual(1)
    expect(controller.isListening()).toBe(false)
  })

  test('punctuation and casing revision of an earlier final result does not swallow subsequent speech', async () => {
    MockSpeechRecognizer.instances = []
    const desktop = {
      speechToText: {
        status: async () => ({ status: 'ok' as const, enabled: true, available: true, engine: 'system-dictation' }),
      },
    } as unknown as DesktopBridge

    // Single-slot cumulative revision: 'hello' -> 'Hello, world.'
    const deliveredSingle: string[] = []
    const ctrlSingle = createLocalSpeechController({
      desktop,
      locale: 'en',
      createRecognizer: () => new MockSpeechRecognizer(),
      onTranscript: text => deliveredSingle.push(text),
    })
    expect((await ctrlSingle.start()).ok).toBe(true)
    const recSingle = MockSpeechRecognizer.instances[0]
    recSingle.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'hello' } }] })
    recSingle.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'Hello, world.' } }] })
    expect(deliveredSingle).toEqual(['hello', 'world.'])
    ctrlSingle.dispose()

    // Multi-slot revision with resultIndex advancing: result[0] revised + result[1] added
    const deliveredMulti: string[] = []
    const ctrlMulti = createLocalSpeechController({
      desktop,
      locale: 'en',
      createRecognizer: () => new MockSpeechRecognizer(),
      onTranscript: text => deliveredMulti.push(text),
    })
    expect((await ctrlMulti.start()).ok).toBe(true)
    const recMulti = MockSpeechRecognizer.instances[1]
    recMulti.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'hello' } }] })
    recMulti.onresult?.({
      resultIndex: 1,
      results: [
        { isFinal: true, 0: { transcript: 'Hello,' } },
        { isFinal: true, 0: { transcript: 'world.' } },
      ],
    })
    expect(deliveredMulti).toEqual(['hello', 'world.'])
    ctrlMulti.dispose()
  })

  test('never leaks raw host error paths and keeps appendSpeechTranscript UTF-16 well-formed', async () => {
    const secretPath = '/Users/alice/secret/policy.json'
    const rejectingDesktop = {
      speechToText: {
        status: async () => { throw new Error(`EACCES: ${secretPath}`) },
      },
    } as unknown as DesktopBridge
    const rejectedPolicy = await resolveLocalSpeechPolicy(rejectingDesktop, true)
    expect(rejectedPolicy.error).toBeUndefined()
    expect(localSpeechPolicyMessage(rejectedPolicy, 'en')).not.toContain(secretPath)
    expect(localSpeechPolicyMessage(rejectedPolicy, 'zh-CN')).not.toContain(secretPath)

    const errorStatusDesktop = {
      speechToText: {
        status: async () => ({ status: 'error' as const, message: `failed reading ${secretPath}` }),
      },
    } as unknown as DesktopBridge
    const erroredPolicy = await resolveLocalSpeechPolicy(errorStatusDesktop, true)
    expect(erroredPolicy.error).toBeUndefined()
    expect(localSpeechPolicyMessage(erroredPolicy, 'en')).not.toContain(secretPath)

    const okDesktop = {
      speechToText: {
        status: async () => ({ status: 'ok' as const, enabled: true, available: true, engine: 'system-dictation' }),
      },
    } as unknown as DesktopBridge
    const errors: string[] = []
    const failingRec = new MockSpeechRecognizer()
    failingRec.startThrows = new Error(`driver crashed at ${secretPath}`)
    const controller = createLocalSpeechController({
      desktop: okDesktop,
      locale: 'en',
      createRecognizer: () => failingRec,
      onError: message => errors.push(message),
    })
    const outcome = await controller.start()
    expect(outcome.ok).toBe(false)
    expect(outcome.error).not.toContain(secretPath)
    expect(errors[0]).not.toContain(secretPath)
    controller.dispose()

    const boundary = appendSpeechTranscript('a'.repeat(3998), '😀')
    expect(boundary.length).toBeLessThanOrEqual(4000)
    expect(isWellFormedText(boundary)).toBe(true)

    const standalone = appendSpeechTranscript('', `${'a'.repeat(3999)}😀`)
    expect(standalone.length).toBe(3999)
    expect(isWellFormedText(standalone)).toBe(true)
  })
})

describe('Issue #7983: first-draft surrogate boundary and hidden library color exclusion', () => {
  test('createFirstDraft succeeds when subject has an emoji crossing the 120-code-unit boundary', () => {
    const editor = new Editor(blank('First Draft Surrogate'))
    editors.push(editor)
    const subject = `${'a'.repeat(119)}😀`
    const frameId = createFirstDraft(editor, { subject, screen: 'landing', theme: 'clean', libraryId: 'local-basic' }, 'en')
    expect(frameId).toBeTruthy()
    const frame = editor.state.doc.nodes[frameId as string]
    expect(isWellFormedText(frame.name)).toBe(true)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('firstSolidColor ignores hidden library layers and hidden fills when picking draft accent color', () => {
    const doc = blank('Hidden Library Accent')
    const hiddenComp = node('frame', 0, 0, 100, 100)
    hiddenComp.name = 'HiddenComp'
    hiddenComp.visible = false
    hiddenComp.fills = [paint('#123456')]
    hiddenComp.fills[0].visible = false

    const visibleComp = node('frame', 120, 0, 100, 100)
    visibleComp.name = 'VisibleComp'
    const hiddenFill = paint('#654321')
    hiddenFill.visible = false
    const visibleFill = paint('#0ea5e9')
    visibleComp.fills = [hiddenFill, visibleFill]

    doc.nodes[hiddenComp.id] = hiddenComp
    doc.nodes[visibleComp.id] = visibleComp
    doc.pages[0].children.push(hiddenComp.id, visibleComp.id)
    doc.schemaVersion = 4
    doc.designSystem = {
      ...emptySystem(),
      libraries: {
        kit1: { name: 'Kit 1', version: 1, digest: 'd1', componentIds: [hiddenComp.id, visibleComp.id], nodeMap: {} },
      },
    }

    const editor = new Editor(doc)
    editors.push(editor)
    const frameId = createFirstDraft(editor, { subject: 'Launch', screen: 'landing', theme: 'clean', libraryId: 'library:kit1' }, 'en')
    expect(frameId).toBeTruthy()
    const cta = Object.values(editor.state.doc.nodes).find(item => item.name === 'Primary button')
    expect(cta?.fills[0]?.color).toBe('#0ea5e9')
    expect(JSON.stringify(editor.state.doc.nodes[frameId as string])).not.toContain('#123456')
    expect(JSON.stringify(editor.state.doc.nodes[frameId as string])).not.toContain('#654321')
  })
})

describe('Issue #7983: agent-tasks & agent-client hidden layer isolation, accurate counts, and English copy', () => {
  test('summarizePage and pageSummaryCard omit hidden layers, avoid surrogate splits, and report true top-level layer count', () => {
    const doc = blank('Summary Page')
    for (let i = 0; i < 17; i += 1) {
      const rect = node('rectangle', i * 10, 0, 20, 20)
      rect.name = `Rect ${i + 1}`
      doc.nodes[rect.id] = rect
      doc.pages[0].children.push(rect.id)
    }
    const hiddenText = node('text', 0, 50, 200, 24)
    hiddenText.name = 'SecretNote'
    hiddenText.text = 'CONFIDENTIAL_HIDDEN_TEXT'
    hiddenText.visible = false
    doc.nodes[hiddenText.id] = hiddenText
    doc.pages[0].children.push(hiddenText.id)

    const emojiText = node('text', 0, 80, 200, 24)
    emojiText.name = 'EmojiNote'
    emojiText.text = `${'x'.repeat(39)}😀tail`
    doc.nodes[emojiText.id] = emojiText
    doc.pages[0].children.push(emojiText.id)

    const summary = summarizePage(doc, doc.pages[0].id)
    expect(summary.textPreview.join(' ')).not.toContain('CONFIDENTIAL_HIDDEN_TEXT')
    expect(summary.textPreview).toHaveLength(1)
    expect(isWellFormedText(summary.textPreview[0])).toBe(true)
    expect(summary.topLevelCount).toBe(18)
    expect(summary.topLevel).toHaveLength(12)

    const enCard = pageSummaryCard(summary, 'en')
    expect(enCard.metrics[0]).toEqual({ label: 'Top-level layers', value: '18' })
    const zhCard = pageSummaryCard(summary, 'zh')
    expect(zhCard.metrics[0]).toEqual({ label: '顶层图层', value: '18' })
  })

  test('AGENT_TASK_GROUPS provides English prompt inputs for all prompt tasks', () => {
    const promptTasks = AGENT_TASK_GROUPS.flatMap(group => group.tasks).filter(task => task.run.kind === 'prompt')
    expect(promptTasks.length).toBe(3)
    for (const task of promptTasks) {
      const enInput = agentTaskInput(task, 'en')
      expect(enInput.length).toBeGreaterThan(10)
      expect(enInput).not.toMatch(/[\u3400-\u9fff]/)
      expect(agentTaskInput(task, 'zh-CN')).toMatch(/[\u3400-\u9fff]/)
    }
  })

  test('snapshotContext omits hidden layers and filters invalid/foreign selection IDs; assistant labels localize', () => {
    const doc = blank('Context Isolation')
    const visibleText = node('text', 0, 0, 120, 24)
    visibleText.name = 'Public'
    visibleText.text = 'PUBLIC_TEXT'
    const hiddenFrame = node('frame', 0, 40, 120, 60)
    hiddenFrame.name = 'HiddenFrame'
    hiddenFrame.visible = false
    const hiddenChild = node('text', 0, 0, 100, 20)
    hiddenChild.name = 'SecretChild'
    hiddenChild.text = 'CONFIDENTIAL_HIDDEN_TEXT'
    hiddenFrame.children = [hiddenChild.id]

    const otherPage = { id: 'page-other', name: 'Other', children: [] as string[], background: '#ffffff' }
    const foreignNode = node('rectangle', 0, 0, 40, 40)
    foreignNode.name = 'Foreign'
    otherPage.children.push(foreignNode.id)

    for (const item of [visibleText, hiddenFrame, hiddenChild, foreignNode]) doc.nodes[item.id] = item
    doc.pages[0].children.push(visibleText.id, hiddenFrame.id)
    doc.pages.push(otherPage)

    const editor = new Editor(doc)
    editors.push(editor)

    const ctx = snapshotContext(
      editor,
      doc.pages[0].id,
      'inspect page',
      [visibleText.id, hiddenChild.id, foreignNode.id, 'nonexistent-foreign-id'],
    )
    expect(ctx.nodes.some(item => item.id === hiddenFrame.id || item.id === hiddenChild.id)).toBe(false)
    expect(JSON.stringify(ctx.nodes)).not.toContain('CONFIDENTIAL_HIDDEN_TEXT')
    expect(ctx.selection).toEqual([visibleText.id])

    expect(assistantLabel('local-rules', 'en')).not.toMatch(/[\u3400-\u9fff]/)
    expect(assistantStatus('local-rules', null, 'en')).not.toMatch(/[\u3400-\u9fff]/)
    expect(assistantStatus('api', { code: 'err', message: 'fail' }, 'en')).not.toMatch(/[\u3400-\u9fff]/)
    expect(assistantLabel('local-rules', 'zh-CN')).toBe('本机规则模板')
    expect(assistantStatus('local-rules', null, 'zh-CN')).toContain('本机规则模板')
  })
})
