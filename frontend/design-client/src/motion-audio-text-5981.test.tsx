// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, uid, type DesignDocument } from './model'
import type { AnimationClip } from './animation'
import { interfacePreference } from './interface-preference'
import { hasSupportedAudioHeader, importMotionAudio, MAX_MOTION_AUDIO_BYTES } from './motion-audio'
import { MotionAudioControls } from './MotionAudioControls'
import { emptySystem } from './design-system'
import { MotionTextControls } from './MotionTextControls'
import { setTextAnimation } from './motion-tracks'

let root: Root | undefined
let editor: Editor | undefined

const MiB = 1024 * 1024

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
})

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  document.body.innerHTML = ''
  interfacePreference.reset()
})

function motionDoc(): { doc: DesignDocument; textId: string; clip: AnimationClip } {
  const doc = blank('Motion 5981')
  doc.schemaVersion = 40
  const text = node('text', 20, 20, 200, 40)
  text.text = 'Motion'
  const other = node('text', 20, 80, 200, 40)
  other.text = 'Baseline'
  doc.nodes[text.id] = text
  doc.nodes[other.id] = other
  doc.pages[0].children = [text.id, other.id]
  const clip: AnimationClip = {
    id: uid(),
    name: 'Clip 1',
    pageId: doc.pages[0].id,
    durationMs: 1000,
    delayMs: 0,
    repeat: 'once',
    tracks: [],
  }
  doc.animations = [clip]
  setTextAnimation(doc, clip, other.id, [
    { property: 'opacity', unit: 'character', amount: 0, durationMs: 300, staggerMs: 40, reverse: false, exit: false, easing: { kind: 'linear' } },
  ])
  return { doc, textId: text.id, clip }
}

const setNativeValue = (element: HTMLInputElement | HTMLSelectElement, value: string) => {
  const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value)
}

function typeText(input: HTMLInputElement, value: string) {
  act(() => {
    setNativeValue(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function blurInput(input: HTMLInputElement) {
  act(() => {
    input.focus()
    input.blur()
  })
}

function changeSelect(trigger: HTMLButtonElement, value: string) {
  act(() => { trigger.click() })
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .find(item => item.dataset.value === value)
  if (!option) throw new Error(`Missing option ${value}`)
  act(() => { option.click() })
}

function deleteAudioTestGlobals(): void {
  Reflect.deleteProperty(globalThis, 'OfflineAudioContext')
}

type DecodedAudioStub = { duration: number; length: number; numberOfChannels: number }
class DecodeAudioContextStub {
  async decodeAudioData(_buffer: ArrayBuffer): Promise<DecodedAudioStub> {
    return { duration: 1, length: 1, numberOfChannels: 2 }
  }
}

function fakeAudioFile(name: string, size: number, arrayBuffer: () => Promise<ArrayBuffer>): File {
  return { name, size, arrayBuffer } as unknown as File
}

describe('#5981 motion audio headers, budgets and text animation numeric drafts', () => {
  test('accepts tagless MP3/MPA frames, ID3-prefixed frames, zero padding, and rejects reserved header fields', () => {
    const id3 = (payload: number[], frame: number[]) => new Uint8Array([
      0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, payload.length,
      ...payload, ...frame,
    ])
    // MPEG-1 Layer III (ff fb 50 c4), Layer II (ff fd 50 80), MPEG-2 Layer III (ff f3 50 c4).
    expect(hasSupportedAudioHeader('mp3', new Uint8Array([0xff, 0xfb, 0x50, 0xc4]))).toBe(true)
    expect(hasSupportedAudioHeader('mpa', new Uint8Array([0xff, 0xfb, 0x50, 0xc4]))).toBe(true)
    expect(hasSupportedAudioHeader('mpa', new Uint8Array([0xff, 0xfd, 0x50, 0x80]))).toBe(true)
    expect(hasSupportedAudioHeader('mp3', new Uint8Array([0xff, 0xf3, 0x50, 0xc4]))).toBe(true)
    expect(hasSupportedAudioHeader('mp3', new Uint8Array([0x00, 0x00, 0x00, 0x00, 0xff, 0xfb, 0x50, 0xc4]))).toBe(true)
    expect(hasSupportedAudioHeader('mp3', id3([0, 0, 0, 0], [0xff, 0xfb, 0x50, 0xc4]))).toBe(true)
    expect(hasSupportedAudioHeader('mpa', id3([1, 2, 3, 4], [0xff, 0xfd, 0x50, 0x80]))).toBe(true)

    // ADTS AAC uses layer 00 and must stay distinct from MPEG audio layers.
    expect(hasSupportedAudioHeader('aac', new Uint8Array([0xff, 0xf1, 0x50, 0x80]))).toBe(true)
    expect(hasSupportedAudioHeader('mp3', new Uint8Array([0xff, 0xf1, 0x50, 0x80]))).toBe(false)
    expect(hasSupportedAudioHeader('aac', new Uint8Array([0xff, 0xfb, 0x50, 0xc4]))).toBe(false)

    // Reserved version/layer, free/invalid bitrate and reserved sample rate fail closed.
    expect(hasSupportedAudioHeader('mp3', new Uint8Array([0xff, 0xeb, 0x50, 0xc4]))).toBe(false)
    expect(hasSupportedAudioHeader('mp3', new Uint8Array([0xff, 0xf9, 0x50, 0xc4]))).toBe(false)
    expect(hasSupportedAudioHeader('mp3', new Uint8Array([0xff, 0xfb, 0x00, 0xc4]))).toBe(false)
    expect(hasSupportedAudioHeader('mp3', new Uint8Array([0xff, 0xfb, 0xf0, 0xc4]))).toBe(false)
    expect(hasSupportedAudioHeader('mp3', new Uint8Array([0xff, 0xfb, 0x5c, 0xc4]))).toBe(false)
    expect(hasSupportedAudioHeader('mp3', new Uint8Array([0xff, 0xe1, 0x50, 0xc4]))).toBe(false)
    expect(hasSupportedAudioHeader('mp3', new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb, 0x50, 0xc4]))).toBe(false)
    expect(hasSupportedAudioHeader('mp3', id3([0, 0, 0, 0], [0x00, 0x00, 0x12, 0x34]))).toBe(false)
    expect(hasSupportedAudioHeader('mp3', new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x80, 0x00, 0x00, 0x00, 0x04, 0xff, 0xfb, 0x50, 0xc4]))).toBe(false)
  })

  test('imports a tagless MP3, rejects files over 6 MiB before decoding, and keeps the asset budget aligned', async () => {
    expect(MAX_MOTION_AUDIO_BYTES).toBe(6 * MiB)
    const bytes = new Uint8Array([0xff, 0xfb, 0x50, 0xc4, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
    const backing = bytes.buffer.slice(0)
    ;(globalThis as { OfflineAudioContext?: unknown }).OfflineAudioContext = DecodeAudioContextStub
    try {
      const asset = await importMotionAudio(fakeAudioFile('raw-tagless.mp3', bytes.byteLength, async () => backing as ArrayBuffer))
      expect(asset.format).toBe('mp3')
      expect(asset.durationMs).toBe(1000)
    } finally {
      deleteAudioTestGlobals()
    }

    const arrayBuffer = vi.fn(async () => new ArrayBuffer(0))
    await expect(importMotionAudio(fakeAudioFile('too-big.wav', 7 * MiB, arrayBuffer))).rejects.toThrow(/6 MiB/)
    expect(arrayBuffer).not.toHaveBeenCalled()
  })

  test('MotionAudioControls shows a fully localized format mismatch error in Chinese', async () => {
    const { doc } = motionDoc()
    const ed = new Editor(doc)
    editor = ed
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => {
      root!.render(<MotionAudioControls editor={ed} clip={ed.state.doc.animations![0]} time={0} />)
    })
    const input = host.querySelector<HTMLInputElement>('input[type=file]')!
    const invalid = new TextEncoder().encode('not-an-audio-file').buffer
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [fakeAudioFile('bad.mp3', invalid.byteLength, async () => invalid as ArrayBuffer)],
    })
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    const alert = host.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('无法打开音频')
    expect(alert?.textContent).toContain('音频格式与文件内容不匹配')
    expect(alert?.textContent).not.toMatch(/The audio format|Select an AAC|Motion audio/)

    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [fakeAudioFile('too-big.wav', 7 * MiB, async () => new ArrayBuffer(0))],
    })
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    const sizeAlert = host.querySelector('[role="alert"]')
    expect(sizeAlert?.textContent).toContain('6 MiB')
    expect(sizeAlert?.textContent).not.toMatch(/Select an AAC|Motion audio/)
  })

  test('MotionTextControls preserves empty and negative drafts, clamps on commit, and updates through editor.change', () => {
    const { doc, textId } = motionDoc()
    const ed = new Editor(doc)
    editor = ed
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const renderPanel = () => {
      act(() => {
        root!.render(<MotionTextControls editor={ed} clip={ed.state.doc.animations![0]} nodeId={textId} easing={{ kind: 'linear' }} />)
      })
    }
    renderPanel()
    expect(host.querySelector('select[name="motion-text-property"]')).toBeNull()
    const property = host.querySelector<HTMLButtonElement>('button[name="motion-text-property"]')!
    changeSelect(property, 'x')
    const amount = () => host.querySelector<HTMLInputElement>('input[name="motion-text-amount"]')!
    expect(amount().value).toBe('20')

    // Clearing and typing '-' keeps the draft instead of snapping back to 20.
    act(() => { amount().focus() })
    typeText(amount(), '')
    expect(amount().value).toBe('')
    typeText(amount(), '-')
    expect(amount().value).toBe('-')
    for (const key of ['Enter','Escape']) {
      act(() => { amount().dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey:true, bubbles:true, cancelable:true })) })
      expect(amount().value).toBe('-')
      expect(document.activeElement).toBe(amount())
    }
    typeText(amount(), '-1')
    typeText(amount(), '-100')
    expect(amount().value).toBe('-100')
    blurInput(amount())
    expect(amount().value).toBe('-100')

    const add = host.querySelector<HTMLButtonElement>('[data-testid="motion-text-add-effect"]')!
    const changeSpy = vi.spyOn(ed, 'change')
    act(() => { add.click() })
    expect(changeSpy).toHaveBeenCalled()
    const amountOf = () => ed.state.doc.animations![0].motion?.textAnimations?.find(track => track.nodeId === textId)?.effects[0].amount
    expect(amountOf()).toBe(-100)
    renderPanel()

    // Clearing and blurring restores the committed value; out-of-range commits clamp to the allowed range.
    typeText(amount(), '')
    expect(amount().value).toBe('')
    blurInput(amount())
    expect(amount().value).toBe('-100')
    typeText(amount(), '99999')
    blurInput(amount())
    expect(amount().value).toBe('4096')
    typeText(amount(), '-99999')
    blurInput(amount())
    expect(amount().value).toBe('-4096')

    // Updating requires a valid existing edit index and clears it on success.
    const item = host.querySelector<HTMLButtonElement>('.motion-text-effects li button')!
    act(() => { item.click() })
    expect(add.textContent).toMatch(/更新效果|Update effect/)
    typeText(amount(), '-100')
    act(() => { add.click() })
    expect(amountOf()).toBe(-100)
    renderPanel()
    expect(host.querySelector('[data-testid="motion-text-add-effect"]')?.textContent).toMatch(/添加效果|Add effect/)
  })

  test('#7881 existing text effects retain their easing and follow live read-only changes', () => {
    const { doc, textId, clip } = motionDoc()
    const easing = { kind: 'cubic', x1: 0.1, y1: 0.9, x2: 0.2, y2: 1 } as const
    setTextAnimation(doc, clip, textId, [
      { property: 'x', unit: 'character', amount: 20, durationMs: 300, staggerMs: 40, reverse: false, exit: false, easing },
    ])
    doc.designSystem = { ...emptySystem(), motionTextStyles: {
      move: { name: 'Move', effects: clip.motion!.textAnimations![0].effects },
    } }
    const ed = new Editor(doc)
    editor = ed
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => root!.render(<MotionTextControls editor={ed} clip={ed.state.doc.animations![0]} nodeId={textId} easing={{ kind: 'linear' }} />))
    const field = host.querySelector('fieldset')!
    act(() => host.querySelector<HTMLButtonElement>('.motion-text-effects li button')!.click())
    act(() => field.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="motion-text-add-effect"]')!.click())
    const effect = ed.state.doc.animations![0].motion!.textAnimations!.find(track => track.nodeId === textId)!.effects[0]
    expect(effect).toMatchObject({ easing, reverse: true })
    act(() => ed.setMutationRestriction('Read only'))
    expect(field.disabled).toBe(true)
    expect(field.querySelector<HTMLButtonElement>('button[name="motion-text-styles"]')?.disabled).toBe(true)
    act(() => ed.setMutationRestriction(undefined))
    expect(field.disabled).toBe(false)
  })

  test('MotionTextControls clears a stale edit index on Undo and keeps the add/update disabled state current', () => {
    const { doc, textId } = motionDoc()
    setTextAnimation(doc, doc.animations![0], textId, [
      { property: 'x', unit: 'character', amount: 20, durationMs: 300, staggerMs: 40, reverse: false, exit: false, easing: { kind: 'linear' } },
    ])
    const ed = new Editor(doc)
    editor = ed
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const renderPanel = () => {
      act(() => {
        root!.render(<MotionTextControls editor={ed} clip={ed.state.doc.animations![0]} nodeId={textId} easing={{ kind: 'linear' }} />)
      })
    }
    renderPanel()
    const button = () => host.querySelector<HTMLButtonElement>('[data-testid="motion-text-add-effect"]')!
    const item = () => host.querySelector<HTMLButtonElement>('.motion-text-effects li button')!
    act(() => { item().click() })
    expect(button().textContent).toMatch(/更新效果|Update effect/)

    // Undo removes the effect array; the stale edit index must not remain in Update mode.
    act(() => {
      ed.change('Add effect', draft => {
        setTextAnimation(draft, draft.animations![0], textId, [
          { property: 'x', unit: 'character', amount: 20, durationMs: 300, staggerMs: 40, reverse: false, exit: false, easing: { kind: 'linear' } },
          { property: 'y', unit: 'word', amount: 30, durationMs: 300, staggerMs: 40, reverse: false, exit: false, easing: { kind: 'linear' } },
        ])
      })
    })
    renderPanel()
    expect(host.querySelectorAll('.motion-text-effects li')).toHaveLength(2)
    act(() => { host.querySelectorAll<HTMLButtonElement>('.motion-text-effects li')[1]!.querySelector('button')!.click() })
    expect(button().textContent).toMatch(/更新效果|Update effect/)
    act(() => { ed.undo() })
    renderPanel()
    expect(host.querySelectorAll('.motion-text-effects li')).toHaveLength(1)
    expect(button().textContent).toMatch(/添加效果|Add effect/)

    // A stale edit index must not bypass the 8-effect add budget when the array changes externally.
    act(() => {
      ed.change('Fill effects', draft => {
        setTextAnimation(draft, draft.animations![0], textId, Array.from({ length: 8 }, (_, index) => ({
          property: 'x' as const, unit: 'character' as const, amount: index + 1, durationMs: 300, staggerMs: 40,
          reverse: false, exit: false, easing: { kind: 'linear' as const },
        })))
      })
    })
    renderPanel()
    act(() => { host.querySelectorAll<HTMLButtonElement>('.motion-text-effects li')[0]!.querySelector('button')!.click() })
    expect(button().textContent).toMatch(/更新效果|Update effect/)
    act(() => {
      ed.change('Change effects', draft => {
        setTextAnimation(draft, draft.animations![0], textId, Array.from({ length: 8 }, (_, index) => ({
          property: 'y' as const, unit: 'character' as const, amount: index + 10, durationMs: 300, staggerMs: 40,
          reverse: false, exit: false, easing: { kind: 'linear' as const },
        })))
      })
    })
    renderPanel()
    expect(button().textContent).toMatch(/添加效果|Add effect/)
    expect(button().disabled).toBe(true)
  })
})
